import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { alive, goneSoon } from "../testing/liveness.js";
import { execution } from "../testing/executions.js";
import { type Execution, exec, joinStreams, throwOnFailure } from "./exec.js";

/** Printing one variable is enough to see what the child actually inherited. */
function printEnv(name: string): [string, string[]] {
  return ["node", ["-e", `process.stdout.write(String(process.env.${name}))`]];
}

/**
 * A child that prints on one stream and hands that same stream to a descendant,
 * the way a session that starts a background process does. The descendant
 * outlives the test that spawns it.
 */
function leaveDescendantHolding(stream: "stdout" | "stderr"): string {
  const stdio =
    stream === "stdout"
      ? ["ignore", "inherit", "ignore"]
      : ["ignore", "ignore", "inherit"];
  return `
    const { spawn } = require("node:child_process");
    const descendant = spawn("/bin/sh", ["-c", "sleep 5"], { stdio: ${JSON.stringify(stdio)} });
    process.${stream}.write("early");
  `;
}

describe("the child environment", () => {
  it("inherits this process's environment when no extra variables are given", async () => {
    const result = await exec(...printEnv("PATH"));

    expect(result.stdout).toBe(process.env.PATH);
  });

  it("adds the extra variables the caller asked for", async () => {
    const [command, args] = printEnv("TICKET_RUNNER_STAGE");

    const result = await exec(command, args, {
      extraEnv: { TICKET_RUNNER_STAGE: "implement" },
    });

    expect(result.stdout).toBe("implement");
  });

  it("keeps the inherited environment underneath them", async () => {
    const [command, args] = printEnv("PATH");

    const result = await exec(command, args, {
      extraEnv: { TICKET_RUNNER_STAGE: "implement" },
    });

    expect(result.stdout).toBe(process.env.PATH);
  });

  it("leaves this process's own environment alone", async () => {
    const before = { ...process.env };
    const [command, args] = printEnv("TICKET_RUNNER_STAGE");

    await exec(command, args, { extraEnv: { TICKET_RUNNER_STAGE: "implement" } });

    expect({ ...process.env }).toEqual(before);
  });

  it("keeps a variable it was told to unset from the child, and only that one", async () => {
    process.env.TICKET_RUNNER_TEST_KEY = "secret";
    try {
      const [command, args] = printEnv("TICKET_RUNNER_TEST_KEY");
      const unset = await exec(command, args, { unsetEnv: ["TICKET_RUNNER_TEST_KEY"] });
      const kept = await exec(...printEnv("PATH"), { unsetEnv: ["TICKET_RUNNER_TEST_KEY"] });

      expect(unset.stdout).toBe("undefined");
      expect(kept.stdout).toBe(process.env.PATH);
      expect(process.env.TICKET_RUNNER_TEST_KEY).toBe("secret");
    } finally {
      delete process.env.TICKET_RUNNER_TEST_KEY;
    }
  });
});

describe("streaming the child's output", () => {
  /** Prints on one stream, then stays alive long enough to prove the point. */
  function printThenLinger(stream: "stdout" | "stderr"): [string, string[]] {
    return [
      "node",
      ["-e", `process.${stream}.write("early"); setTimeout(() => {}, 300);`],
    ];
  }

  it("hands a stdout chunk to the caller while the child is still running", async () => {
    let arrived!: (chunk: string) => void;
    const chunk = new Promise<string>((resolve) => {
      arrived = resolve;
    });

    const running = exec(...printThenLinger("stdout"), { onStdout: arrived });

    await expect(Promise.race([chunk, running.then(() => "exited")])).resolves.toBe("early");
    await running;
  });

  it("hands a stderr chunk over the same way", async () => {
    let arrived!: (chunk: string) => void;
    const chunk = new Promise<string>((resolve) => {
      arrived = resolve;
    });

    const running = exec(...printThenLinger("stderr"), { onStderr: arrived });

    await expect(Promise.race([chunk, running.then(() => "exited")])).resolves.toBe("early");
    await running;
  });

  it("still returns the whole output the chunks add up to", async () => {
    const seen: string[] = [];
    const script = `process.stdout.write("one"); process.stdout.write("two");`;

    const result = await exec("node", ["-e", script], {
      onStdout: (chunk) => seen.push(chunk),
    });

    expect(seen.join("")).toBe("onetwo");
    expect(result.stdout).toBe("onetwo");
  });
});

/** The body `gh api` printed for a pull request GitHub would not merge, with no newline at its end. */
const NOT_MERGEABLE_BODY =
  '{"message":"Pull Request is not mergeable","documentation_url":"https://docs.github.com/rest/pulls/pulls#merge-a-pull-request","status":"405"}';
const NOT_MERGEABLE_LINE = "gh: Pull Request is not mergeable (HTTP 405)";

describe("the combined output", () => {
  it("puts a newline between a chunk with none at its end and a chunk of the other stream", async () => {
    const script = `
      process.stdout.write(${JSON.stringify(NOT_MERGEABLE_BODY)});
      setTimeout(() => process.stderr.write(${JSON.stringify(`${NOT_MERGEABLE_LINE}
`)}), 100);
    `;

    const result = await exec("node", ["-e", script]);

    expect(result.output).toBe(`${NOT_MERGEABLE_BODY}\n${NOT_MERGEABLE_LINE}\n`);
    expect(result.stdout).toBe(NOT_MERGEABLE_BODY);
  });

  it("adds nothing between chunks of one stream, nor after a chunk that ended a line", () => {
    expect(joinStreams("a\n", "b")).toBe("a\nb");
    expect(joinStreams("", "b")).toBe("b");
    expect(joinStreams("a", "")).toBe("a");
    expect(joinStreams("a", "b")).toBe("a\nb");
  });

  it("is built the same way by the helper that records a run", () => {
    const recorded = execution({ stdout: NOT_MERGEABLE_BODY, stderr: NOT_MERGEABLE_LINE });

    expect(recorded.output).toBe(`${NOT_MERGEABLE_BODY}\n${NOT_MERGEABLE_LINE}`);
  });
});

describe("the wall-clock limit", () => {
  it("settles once the child is dead, with what it printed before the kill", async () => {
    const script = `${leaveDescendantHolding("stdout")} setTimeout(() => {}, 5_000);`;
    const startedAt = Date.now();

    const result = await exec("node", ["-e", script], { timeoutMs: 200 });

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(result.exitCode).toBe(124);
    expect(result.timedOut).toBe(true);
    expect(result.stdout).toBe("early");
    expect(result.output).toBe("early");
  });

  it("reports the child's own exit code when it beat the limit on its own", async () => {
    const script = `${leaveDescendantHolding("stdout")} descendant.unref(); process.exitCode = 3;`;
    const startedAt = Date.now();

    const result = await exec("node", ["-e", script], { timeoutMs: 1_000 });

    expect(Date.now() - startedAt).toBeLessThan(3_000);
    expect(result.exitCode).toBe(3);
    expect(result.timedOut).toBe(false);
    expect(result.stdout).toBe("early");
  });
});

describe("the kill at the wall-clock limit", () => {
  /** The pid a child printed, the way each script below names its background process. */
  function backgroundPid(stdout: string): number {
    return Number(stdout.trim().split("\n")[0]);
  }

  it("takes a process the command started in the background with it", async () => {
    const result = await exec("sleep 30 & echo $!; wait", [], { shell: true, timeoutMs: 300 });
    const pid = backgroundPid(result.stdout);

    expect(result.timedOut).toBe(true);
    expect(await goneSoon(pid)).toBe(true);
  });

  // Claude Code starts each Bash tool command in a session of its own, so a
  // Stage's test suite is in no process group the Stage itself is in.
  it("takes a background process that left for a process group of its own", async () => {
    const script = `
      const { spawn } = require("node:child_process");
      const shell = spawn("/bin/sh", ["-c", "sleep 30"], { detached: true, stdio: "ignore" });
      process.stdout.write(shell.pid + "\\n");
      setTimeout(() => {}, 30_000);
    `;

    const result = await exec("node", ["-e", script], { timeoutMs: 500 });
    const pid = backgroundPid(result.stdout);

    expect(result.timedOut).toBe(true);
    expect(await goneSoon(pid)).toBe(true);
  });

  /**
   * Prints its own pid, then starts a shell detached the way Claude Code starts
   * a Bash command, which puts `sleep` in the background, prints its pid and
   * exits at once: `sleep` is left with neither a parent nor a group leader in
   * the command's tree.
   */
  const ORPHAN_SLEEP = `
    const { spawn } = require("node:child_process");
    process.stdout.write(process.pid + "\\n");
    const shell = spawn("/bin/sh", ["-c", "sleep 30 & echo $!"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    shell.stdout.on("data", (chunk) => process.stdout.write(chunk));
    setTimeout(() => {}, 30_000);
  `;

  /** The command's own pid and its orphaned `sleep`'s. */
  interface OrphanPids {
    command: number;
    sleep: number;
  }

  /** The pids `ORPHAN_SLEEP` prints, once both are printed. */
  function pidsOf(stdout: string): OrphanPids | undefined {
    const [command, sleep] = stdout.trim().split("\n").map(Number);
    if (command === undefined || sleep === undefined || Number.isNaN(sleep)) return undefined;
    return { command, sleep };
  }

  it("takes a marked background process whose shell has already exited", async () => {
    const result = await exec("node", ["-e", ORPHAN_SLEEP], {
      timeoutMs: 500,
      mark: { name: "TEST_MARK", value: `killed-${process.pid}` },
    });
    const pids = pidsOf(result.stdout);

    expect(result.timedOut).toBe(true);
    expect(pids).toBeDefined();
    expect(await goneSoon(pids?.sleep ?? 0)).toBe(true);
  });

  it("leaves a command carrying another mark, and what it started, alone", async () => {
    let printed = "";
    let started!: (pids: OrphanPids) => void;
    const otherPids = new Promise<OrphanPids>((resolve) => {
      started = resolve;
    });
    const other = exec("node", ["-e", ORPHAN_SLEEP], {
      timeoutMs: 30_000,
      mark: { name: "TEST_MARK", value: `kept-${process.pid}` },
      onStdout: (chunk) => {
        printed += chunk;
        const pids = pidsOf(printed);
        if (pids !== undefined) started(pids);
      },
    });
    const kept = await otherPids;

    const killed = await exec("node", ["-e", ORPHAN_SLEEP], {
      timeoutMs: 500,
      mark: { name: "TEST_MARK", value: `killed-${process.pid}` },
    });

    expect(killed.timedOut).toBe(true);
    expect(await goneSoon(pidsOf(killed.stdout)?.sleep ?? 0)).toBe(true);
    expect(alive(kept.command)).toBe(true);
    expect(alive(kept.sleep)).toBe(true);

    process.kill(kept.sleep, "SIGKILL");
    process.kill(kept.command, "SIGKILL");
    await other;
  });

  it("takes a marked process started during the grace by one that then ended", async () => {
    // The command answers SIGTERM by leaving a detached shell behind, which
    // backgrounds a `sleep` and exits, then exits itself.
    const script = `
      const { spawn } = require("node:child_process");
      process.on("SIGTERM", () => {
        spawn("/bin/sh", ["-c", "sleep 30 & echo $!"], { detached: true, stdio: ["ignore", "inherit", "ignore"] });
        setTimeout(() => process.exit(0), 200);
      });
      setTimeout(() => {}, 30_000);
    `;

    const result = await exec("node", ["-e", script], {
      timeoutMs: 300,
      mark: { name: "TEST_MARK", value: `grace-${process.pid}` },
    });
    const pid = backgroundPid(result.stdout);

    expect(result.timedOut).toBe(true);
    expect(pid).toBeGreaterThan(0);
    expect(await goneSoon(pid)).toBe(true);
  });

  it("never signals a process that carries no mark and was not started by the command", async () => {
    const bystander = spawn(
      "node",
      ["-e", `process.on("SIGTERM", () => process.stdout.write("signalled")); setTimeout(() => {}, 30_000);`],
      { detached: true, stdio: ["ignore", "pipe", "ignore"] },
    );
    let heard = "";
    bystander.stdout.on("data", (chunk: Buffer) => {
      heard += chunk.toString();
    });

    const killed = await exec("node", ["-e", ORPHAN_SLEEP], {
      timeoutMs: 500,
      killGraceMs: 300,
      mark: { name: "TEST_MARK", value: `killed-${process.pid}` },
    });

    expect(killed.timedOut).toBe(true);
    expect(await goneSoon(pidsOf(killed.stdout)?.sleep ?? 0)).toBe(true);
    expect(heard).toBe("");
    expect(alive(bystander.pid ?? 0)).toBe(true);
    bystander.kill("SIGKILL");
  });

  it("kills what ignores SIGTERM once the grace is over", async () => {
    const result = await exec("trap '' TERM; sleep 30 & echo $!; wait", [], {
      shell: true,
      timeoutMs: 300,
      killGraceMs: 300,
    });
    const pid = backgroundPid(result.stdout);

    expect(result.timedOut).toBe(true);
    expect(await goneSoon(pid)).toBe(true);
  });

  it("asks with SIGTERM first, so a command can tidy up before it goes", async () => {
    const script = `
      process.on("SIGTERM", () => { process.stdout.write("tidied"); process.exit(0); });
      setTimeout(() => {}, 30_000);
    `;

    const result = await exec("node", ["-e", script], { timeoutMs: 500 });

    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(124);
    expect(result.stdout).toBe("tidied");
  });
});

describe("a child that exits on its own", () => {
  it("settles without waiting for a descendant holding stdout", async () => {
    const script = `${leaveDescendantHolding("stdout")} descendant.unref(); process.exitCode = 3;`;
    const startedAt = Date.now();

    const result = await exec("node", ["-e", script]);

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(result.exitCode).toBe(3);
    expect(result.stdout).toBe("early");
    expect(result.output).toBe("early");
  });

  it("settles without waiting for a descendant holding stderr", async () => {
    const script = `${leaveDescendantHolding("stderr")} descendant.unref(); process.exitCode = 3;`;
    const startedAt = Date.now();

    const result = await exec("node", ["-e", script]);

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(result.exitCode).toBe(3);
    expect(result.stderr).toBe("early");
    expect(result.output).toBe("early");
  });

  it("returns the whole output of a child that leaves no descendants", async () => {
    const script = `process.stdout.write("one"); process.stdout.write("last"); process.exitCode = 3;`;

    const result = await exec("node", ["-e", script]);

    expect(result.exitCode).toBe(3);
    expect(result.stdout).toBe("onelast");
    expect(result.output).toBe("onelast");
  });
});

describe("standard input", () => {
  /** A child that prints how much it read, and that it reached end of input. */
  const COUNT_INPUT = `
    let read = 0;
    process.stdin.on("data", (chunk) => { read += chunk.length; });
    process.stdin.on("end", () => process.stdout.write(\`\${read} end\`));
  `;

  it("writes the whole input to the child, more than a pipe holds, and closes it", async () => {
    const input = "x".repeat(1024 * 1024);

    const result = await exec("node", ["-e", "process.stdin.pipe(process.stdout)"], { input });

    expect(result.exitCode).toBe(0);
    expect(result.stdout.length).toBe(input.length);
    expect(result.stdout).toBe(input);
  });

  it("lets the child see end of input once it is written", async () => {
    const result = await exec("node", ["-e", COUNT_INPUT], { input: "abc" });

    expect(result.stdout).toBe("3 end");
  });

  it("settles with the exit code of a child that exits without reading it", async () => {
    const unhandled: unknown[] = [];
    const record = (error: unknown) => unhandled.push(error);
    process.on("uncaughtException", record);
    process.on("unhandledRejection", record);
    try {
      const result = await exec("node", ["-e", "process.exit(3)"], {
        input: "x".repeat(1024 * 1024),
      });
      // Long enough for a stray EPIPE to surface, were it left unhandled.
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(result.exitCode).toBe(3);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("uncaughtException", record);
      process.off("unhandledRejection", record);
    }
  });

  it("gives a child given no input end of input at once", async () => {
    const result = await exec("node", ["-e", COUNT_INPUT], { timeoutMs: 10_000 });

    expect(result.timedOut).toBe(false);
    expect(result.stdout).toBe("0 end");
  });
});

describe("throwOnFailure", () => {
  const failed: Execution = {
    exitCode: 1,
    stdout: "",
    stderr: "HTTP 502: Bad Gateway",
    output: "HTTP 502: Bad Gateway",
    timedOut: false,
  };

  /** The message `throwOnFailure` throws for a failed run of this command. */
  function messageFor(command: string, args: string[]): string {
    try {
      throwOnFailure(command, args, failed);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("throwOnFailure did not throw");
  }

  it("gives the one line standard error holds first, then the command and how it exited, then the output", () => {
    expect(messageFor("git", ["pull", "--ff-only", "origin", "main"])).toBe(
      "HTTP 502: Bad Gateway\n`git pull --ff-only origin main` exited 1\nHTTP 502: Bad Gateway",
    );
  });

  it("names the command and how it exited first where standard error holds no one line", () => {
    const twoLines = "warning: one\nerror: two";
    const result = { ...failed, stderr: twoLines, output: twoLines };

    expect(() => throwOnFailure("git", ["fetch"], result)).toThrow(
      new Error(`\`git fetch\` exited 1\n${twoLines}`),
    );
  });

  it("shows an argument with a newline in it by its first line alone", () => {
    const body = "Closes `#5\r\n\n- ❓ CLI works — No browser: `npx playwright install` exited 1\n";

    const message = messageFor("gh", ["api", "-f", `body=${body}`, "-F", "draft=false"]);

    // Fenced by two backticks, since the argument holds one.
    expect(message.split("\n")[1]).toBe("``gh api -f body=Closes `#5 … -F draft=false`` exited 1");
  });

  it("returns a run that succeeded as it is", () => {
    const succeeded = { ...failed, exitCode: 0 };

    expect(throwOnFailure("git", ["status"], succeeded)).toBe(succeeded);
  });
});
