import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StageRequest } from "../ports/agent-runner.js";
import { nestedRunRefusal } from "../stage-guard.js";
import { execution, failedExecution } from "../testing/executions.js";
import { ClaudeAgentRunner } from "./claude-agent-runner.js";
import type { ExecOptions, Execution } from "./exec.js";

let logDir: string;
let calls: { command: string; args: string[]; options: ExecOptions }[];

const WARNING = "a warning\n";

/** One of the Stage's files in the log directory this test was given. */
function stageFile(suffix: string): string {
  return join(logDir, `implement.${suffix}`);
}

function transcript(...events: unknown[]): string {
  return `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
}

const SUCCESS_RESULT = {
  type: "result",
  subtype: "success",
  is_error: false,
  num_turns: 12,
  duration_ms: 4200,
  result: "done",
};

const SUCCESS = transcript(
  { type: "system", subtype: "init", session_id: "abc" },
  { type: "assistant", message: { content: [{ type: "text", text: "working" }] } },
  SUCCESS_RESULT,
);

function runner(
  result: Execution | ((args: string[]) => Execution),
  exists: (path: string) => boolean = () => true,
) {
  return new ClaudeAgentRunner({
    exists,
    home: HOME,
    run: async (command, args, options) => {
      calls.push({ command, args, options });
      const recorded = typeof result === "function" ? result(args) : result;
      // A real child prints its output before it exits, not after.
      if (recorded.stdout !== "") options.onStdout?.(recorded.stdout);
      if (recorded.stderr !== "") options.onStderr?.(recorded.stderr);
      return recorded;
    },
  });
}

/** Where the Host keeps the plugin, as its preflight found it. */
const PLUGIN_DIR = "/home/host/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1";

/** The Host user's home directory, whose own `CLAUDE.md` no Stage reads. */
const HOME = "/home/host";

function request(overrides: Partial<StageRequest> = {}): StageRequest {
  return {
    stage: "implement",
    prompt: "/mattpocock-skills:implement https://example.com/issues/2",
    cwd: "/repo/.worktrees/ticket-2",
    model: "claude-opus-5-5",
    effort: "high",
    maxMinutes: 60,
    permissionMode: "auto",
    credential: "subscription",
    logDir,
    pluginDir: PLUGIN_DIR,
    ...overrides,
  };
}

beforeEach(() => {
  logDir = mkdtempSync(join(tmpdir(), "ticket-runner-logs-"));
  calls = [];
});

describe("the preflight", () => {
  const VERSION = "2.0.31 (Claude Code)\n";
  /** What `claude plugin list --json` prints, in the shape CLI 2.1.330 gives it. */
  const PLUGINS = JSON.stringify([
    {
      id: "other-plugin@somewhere",
      version: "0.1.0",
      scope: "user",
      enabled: true,
      installPath: "/home/host/.claude/plugins/cache/somewhere/other-plugin/0.1.0",
    },
    {
      id: "mattpocock-skills@claude-plugins-official",
      version: "1.3.1",
      scope: "user",
      enabled: true,
      installPath: PLUGIN_DIR,
    },
  ]);

  /** A runner that answers each preflight question with its own output. */
  function asked(version: Execution, plugins: Execution) {
    return runner((args) => (args[0] === "--version" ? version : plugins));
  }

  it("asks claude for its version and then for its plugins as JSON", async () => {
    const preflight = await asked(
      execution({ stdout: VERSION }),
      execution({ stdout: PLUGINS }),
    ).preflight();

    expect(calls.map((call) => call.args)).toEqual([["--version"], ["plugin", "list", "--json"]]);
    expect(calls[0]?.command).toBe("claude");
    expect(preflight).toEqual({ runs: true, pluginDir: PLUGIN_DIR });
  });

  it("takes the plugin from whichever marketplace installed it", async () => {
    const plugins = JSON.stringify([{ id: "mattpocock-skills@a-mirror", installPath: "/opt/skills" }]);

    const preflight = await asked(
      execution({ stdout: VERSION }),
      execution({ stdout: plugins }),
    ).preflight();

    expect(preflight).toEqual({ runs: true, pluginDir: "/opt/skills" });
  });

  it.each([
    ["lists other plugins", JSON.stringify([{ id: "other-plugin@x", installPath: "/opt/other" }])],
    ["lists the plugin without an install path", JSON.stringify([{ id: "mattpocock-skills@x" }])],
    ["lists a plugin whose name only starts with it", JSON.stringify([{ id: "mattpocock-skills-fork@x", installPath: "/opt/fork" }])],
    ["prints the plain list, not JSON", "mattpocock-skills@1.2.3 (enabled)\n"],
    ["prints JSON that is no list", JSON.stringify({ id: "mattpocock-skills@x", installPath: "/opt/skills" })],
  ])("reports the plugin as missing when claude %s", async (_, plugins) => {
    const preflight = await asked(
      execution({ stdout: VERSION }),
      execution({ stdout: plugins }),
    ).preflight();

    expect(preflight).toEqual({ runs: true });
  });

  it("reports the plugin as missing when claude cannot list its plugins", async () => {
    const preflight = await asked(
      execution({ stdout: VERSION }),
      failedExecution("unknown command `plugin`"),
    ).preflight();

    expect(preflight).toEqual({ runs: true });
  });

  it("asks nothing further when claude cannot be run at all", async () => {
    const missing = new ClaudeAgentRunner({
      run: async (command, args, options) => {
        calls.push({ command, args, options });
        throw new Error("spawn claude ENOENT");
      },
    });

    expect(await missing.preflight()).toEqual({ runs: false });
    expect(calls.map((call) => call.args)).toEqual([["--version"]]);
  });

  it("reports claude as unrunnable when it exits non-zero on its own version", async () => {
    const preflight = await asked(
      failedExecution("not installed"),
      execution({ stdout: PLUGINS }),
    ).preflight();

    expect(preflight).toEqual({ runs: false });
  });
});

describe("the command line", () => {
  it("runs headless with the prompt, model, effort, limits and permission settings", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request());
    const args = calls[0]?.args ?? [];

    expect(calls[0]?.command).toBe("claude");
    expect(args).toContain("--print");
    expect(args.join(" ")).toContain("--permission-prompts none");
    expect(args.join(" ")).toContain("--permission-mode auto");
    expect(args.join(" ")).toContain("--model claude-opus-5-5");
    expect(args.join(" ")).toContain("--effort high");
  });

  it("passes the prompt on standard input, and no part of it as an argument", async () => {
    // What a prompt quotes that a pattern kill elsewhere on the Host may aim at.
    const url = "https://example.com/issues/2";
    const check = "npm run typecheck";
    const prompt = `/mattpocock-skills:implement ${url}\n\nThe Checks are \`npm test\`, \`${check}\`.`;

    await runner(execution({ stdout: SUCCESS })).run(request({ prompt }));
    const args = calls[0]?.args ?? [];

    for (const arg of args) {
      expect(arg).not.toContain(url);
      expect(arg).not.toContain(check);
      expect(arg).not.toContain("mattpocock-skills:implement");
    }
    expect(args[args.indexOf("--print") + 1]).toBe("--output-format");
    expect(calls[0]?.options.input).toBe(prompt);
  });

  it("leaves the wall-clock limit the session's only one", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request());

    expect(calls[0]?.args).not.toContain("--max-turns");
    expect(calls[0]?.options.timeoutMs).toBe(60 * 60_000);
  });

  it("passes the effort the Stage was given", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request({ effort: "low" }));

    expect(calls[0]?.args.join(" ")).toContain("--effort low");
  });

  it("asks for a stream-json transcript", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request());

    expect(calls[0]?.args.join(" ")).toContain("--output-format stream-json");
    expect(calls[0]?.args).toContain("--verbose");
  });

  it("runs the Stage in the worktree and stops it at the wall-clock limit", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request({ maxMinutes: 20 }));

    expect(calls[0]?.options.cwd).toBe("/repo/.worktrees/ticket-2");
    expect(calls[0]?.options.timeoutMs).toBe(20 * 60_000);
  });

  it("marks the child environment with the Stage, so it cannot start a nested Run", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request());
    expect(calls[0]?.options.extraEnv?.TICKET_RUNNER_STAGE).toBe("implement");

    await runner(execution({ stdout: SUCCESS })).run(request({ stage: "verify" }));
    expect(calls[1]?.options.extraEnv?.TICKET_RUNNER_STAGE).toBe("verify");
  });

  it("gives the child an environment the CLI refuses in, naming the Stage", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request({ stage: "verify" }));

    expect(nestedRunRefusal(calls[0]?.options.extraEnv ?? {})).toMatch(
      /^Refusing to start: TICKET_RUNNER_STAGE is set to `verify`, so this shell belongs to the verify Stage/,
    );
  });

  it("marks each Stage session with a value of its own, which its kill looks for", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request());
    await runner(execution({ stdout: SUCCESS })).run(request());

    const [first, second] = calls.map((call) => call.options);
    expect(first?.extraEnv?.TICKET_RUNNER_SESSION).toMatch(/^[0-9a-f-]{36}$/);
    expect(first?.mark).toEqual({
      name: "TICKET_RUNNER_SESSION",
      value: first?.extraEnv?.TICKET_RUNNER_SESSION,
    });
    expect(second?.extraEnv?.TICKET_RUNNER_SESSION).not.toBe(first?.extraEnv?.TICKET_RUNNER_SESSION);
    expect(second?.mark?.value).toBe(second?.extraEnv?.TICKET_RUNNER_SESSION);
  });

  it("starts the session with no MCP server, not even the account's connectors", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request());

    expect(calls[0]?.args).toContain("--strict-mcp-config");
    expect(calls[0]?.args).not.toContain("--mcp-config");
  });

  it("loads nothing from the Host user's own scope but the plugin, by its install path", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request());
    const args = calls[0]?.args ?? [];
    const after = (flag: string) => args[args.indexOf(flag) + 1];

    expect(after("--setting-sources")).toBe("project,local");
    expect(JSON.parse(after("--settings") ?? "")).toEqual({
      claudeMdExcludes: ["/home/host/.claude/CLAUDE.md"],
    });
    expect(after("--plugin-dir")).toBe(PLUGIN_DIR);
  });

  it("starts every Stage without the plugin directories the Run inherited", async () => {
    vi.stubEnv("CLAUDE_CODE_PLUGIN_DIRS", "/home/host/plugins/own");
    try {
      for (const credential of ["subscription", "api-key"] as const) {
        await runner(execution({ stdout: SUCCESS })).run(request({ credential }));
      }
    } finally {
      vi.unstubAllEnvs();
    }

    for (const call of calls) {
      expect(call.options.unsetEnv).toContain("CLAUDE_CODE_PLUGIN_DIRS");
      expect(call.options.extraEnv).not.toHaveProperty("CLAUDE_CODE_PLUGIN_DIRS");
    }
  });

  it("denies the tools that act beyond the worktree and the session", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request());

    // The option takes every word up to the next one, so another option has
    // to follow the list, or the next argument would be read as a tool.
    expect(calls[0]?.args.join(" ")).toContain(
      "--disallowedTools CronCreate CronDelete RemoteTrigger PushNotification ScheduleWakeup Workflow --",
    );
  });

  it("turns off the Host user's auto memory", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request());

    expect(calls[0]?.options.extraEnv?.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
  });

  it("gives the session bash for its shell where the Host has it", async () => {
    const asked: string[] = [];
    const hasBash = (path: string) => {
      asked.push(path);
      return true;
    };

    await runner(execution({ stdout: SUCCESS }), hasBash).run(request());

    expect(asked).toEqual(["/bin/bash"]);
    expect(calls[0]?.options.extraEnv?.CLAUDE_CODE_SHELL).toBe("/bin/bash");
  });

  it("leaves the shell as it is where the Host has no bash", async () => {
    await runner(execution({ stdout: SUCCESS }), () => false).run(request());

    expect(calls[0]?.options.extraEnv).not.toHaveProperty("CLAUDE_CODE_SHELL");
  });

  it("passes the JSON schema only when the Stage asks for structured output", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request());
    expect(calls[0]?.args).not.toContain("--json-schema");

    await runner(execution({ stdout: SUCCESS })).run(
      request({ stage: "verify", jsonSchema: { type: "object" } }),
    );
    const args = calls[1]?.args ?? [];
    expect(args[args.indexOf("--json-schema") + 1]).toBe('{"type":"object"}');
  });

  it("reports the exact command line a human could paste", async () => {
    const result = await runner(execution({ stdout: SUCCESS })).run(request());

    expect(result.commandLine).toMatch(
      /^env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_PLUGIN_DIRS TICKET_RUNNER_STAGE=implement TICKET_RUNNER_SESSION=[0-9a-f-]{36} CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 CLAUDE_CODE_SHELL=\/bin\/bash claude --print/,
    );
    expect(result.commandLine).not.toContain("/mattpocock-skills:implement");
    expect(result.commandLine).toMatch(/ < '?[^ ]*\/implement\.prompt'?$/);
    expect(result.commandLine).toContain(
      ` --setting-sources 'project,local' --settings '{"claudeMdExcludes":["/home/host/.claude/CLAUDE.md"]}' --plugin-dir ${PLUGIN_DIR} `,
    );
  });
});

describe("what a Stage is billed to", () => {
  /** What a Host with a key in its profile exports. */
  const KEY = "sk-ant-api03-host-key-value";

  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", KEY);
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "gateway-token");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts a subscription Stage without the Host's key, and with its auth token", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request({ credential: "subscription" }));

    expect(calls[0]?.options.unsetEnv).toEqual(["ANTHROPIC_API_KEY", "CLAUDE_CODE_PLUGIN_DIRS"]);
    expect(calls[0]?.options.extraEnv).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(calls[0]?.options.unsetEnv).not.toContain("ANTHROPIC_AUTH_TOKEN");
    expect(calls[0]?.options.extraEnv).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
  });

  it("starts an API-key Stage on the Host's key, which it inherits rather than is handed", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request({ credential: "api-key" }));

    expect(calls[0]?.options.unsetEnv).not.toContain("ANTHROPIC_API_KEY");
    expect(calls[0]?.options.extraEnv).not.toHaveProperty("ANTHROPIC_API_KEY");
  });

  it("says in a subscription Stage's command file that the key was removed", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request({ credential: "subscription" }));

    const command = readFileSync(stageFile("command"), "utf8");
    expect(command).toMatch(/^env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_PLUGIN_DIRS TICKET_RUNNER_STAGE=implement /);
    expect(command).not.toContain(KEY);
  });

  it("names the key in an API-key Stage's command file, never its value", async () => {
    const result = await runner(execution({ stdout: SUCCESS })).run(
      request({ credential: "api-key" }),
    );

    const command = readFileSync(stageFile("command"), "utf8");
    expect(command).toMatch(
      /^env -u CLAUDE_CODE_PLUGIN_DIRS ANTHROPIC_API_KEY="\$ANTHROPIC_API_KEY" TICKET_RUNNER_STAGE=implement /,
    );
    expect(result.commandLine).toBe(command.trimEnd());
    for (const file of readdirSync(logDir)) {
      expect(readFileSync(join(logDir, file), "utf8")).not.toContain(KEY);
    }
  });

  it("writes no file with the key's value in it, even where the session printed it", async () => {
    // A session that ran `env` in its shell, as an implement Stage may.
    const stdout = transcript(
      { type: "user", message: { content: [{ type: "tool_result", content: `ANTHROPIC_API_KEY=${KEY}` }] } },
      { type: "result", subtype: "success", is_error: false, num_turns: 1, result: `done ${KEY}` },
    );

    const result = await runner(execution({ stdout, stderr: `warning: ${KEY}\n` })).run(
      request({ credential: "api-key" }),
    );

    expect(result.ok).toBe(true);
    for (const file of readdirSync(logDir)) {
      expect(readFileSync(join(logDir, file), "utf8")).not.toContain(KEY);
    }
    expect(readFileSync(stageFile("transcript.jsonl"), "utf8")).toContain(
      "ANTHROPIC_API_KEY=<ANTHROPIC_API_KEY>",
    );
  });

  it("leaves no part of a key split across two chunks on disk between them", async () => {
    const split = Math.floor(KEY.length / 2);
    const stdout = `ANTHROPIC_API_KEY=${KEY}\n${SUCCESS}`;
    const between: string[] = [];
    const printing = new ClaudeAgentRunner({
      run: async (_command, _args, options) => {
        // A Run killed here would leave the disk as it is now.
        options.onStdout?.(`ANTHROPIC_API_KEY=${KEY.slice(0, split)}`);
        between.push(readFileSync(stageFile("transcript.jsonl"), "utf8"));
        options.onStdout?.(`${KEY.slice(split)}\n${SUCCESS}`);
        between.push(readFileSync(stageFile("transcript.jsonl"), "utf8"));
        return execution({ stdout });
      },
    });

    await printing.run(request({ credential: "api-key" }));

    expect(between[0]).toBe("ANTHROPIC_API_KEY=");
    expect(between[1]).toBe(`ANTHROPIC_API_KEY=<ANTHROPIC_API_KEY>\n${SUCCESS}`);
    expect(readFileSync(stageFile("transcript.jsonl"), "utf8")).toBe(between[1]);
  });

  it("reports what the session said it ran on, from its init event", async () => {
    const stdout = transcript(
      { type: "system", subtype: "init", apiKeySource: "apiKeyHelper" },
      { type: "result", subtype: "success", is_error: false, num_turns: 1, result: "done" },
    );

    const result = await runner(execution({ stdout })).run(request());

    expect(result.apiKeySource).toBe("apiKeyHelper");
  });

  it("reports nothing it was not told", async () => {
    const result = await runner(execution({ stdout: SUCCESS })).run(request());

    expect(result).not.toHaveProperty("apiKeySource");
    expect(result).not.toHaveProperty("costUsd");
    expect(result).not.toHaveProperty("extraUsage");
  });

  it("reports the session's cost once, from its last result event, however often it woke", async () => {
    // The implement Stage of #122 in Run 2026-09-21T23-56-11-027: four wakings,
    // each one's own turns, and the session's cost repeated on every one.
    const waking = (turns: number) => ({
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: turns,
      total_cost_usd: 10.53,
      result: "done",
    });
    const stdout = transcript(
      { type: "system", subtype: "init", apiKeySource: "ANTHROPIC_API_KEY" },
      waking(72),
      waking(3),
      waking(3),
      waking(5),
    );

    const result = await runner(execution({ stdout })).run(request({ credential: "api-key" }));

    expect(result.costUsd).toBe(10.53);
  });

  it("reports the latest cost a session gave when its wakings disagree", async () => {
    const stdout = transcript(
      { type: "result", subtype: "success", is_error: false, num_turns: 9, total_cost_usd: 1.2 },
      { type: "result", subtype: "success", is_error: false, num_turns: 2, total_cost_usd: 1.5 },
    );

    const result = await runner(execution({ stdout })).run(request());

    expect(result.costUsd).toBe(1.5);
  });

  it("says the cost is only part of the session's when the session went on past it", async () => {
    const first = {
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 40,
      total_cost_usd: 6.2,
    };
    // A waking that started and never ended: a crash, or a kill, after the
    // first `result` event.
    const crashed = transcript(first, {
      type: "assistant",
      message: { content: [{ type: "text", text: "the agent finished" }] },
    });
    // The last `result` event gave no figure, so only an earlier one is known.
    const unpriced = transcript(first, { type: "result", subtype: "success", num_turns: 2 });

    for (const stdout of [crashed, unpriced]) {
      const result = await runner(execution({ stdout, exitCode: 1 })).run(request());
      expect(result).toMatchObject({ costUsd: 6.2, costIncomplete: true });
    }

    // The wall-clock limit killed it while it waited for a background agent.
    const timedOut = await runner(execution({ stdout: transcript(first), timedOut: true })).run(
      request(),
    );
    expect(timedOut).toMatchObject({ costUsd: 6.2, costIncomplete: true });

    const whole = await runner(execution({ stdout: transcript(first) })).run(request());
    expect(whole).not.toHaveProperty("costIncomplete");
  });

  it("says a Stage used extra usage when a rate_limit_event says so", async () => {
    const info = {
      status: "allowed_warning",
      resetsAt: 1_790_000_000,
      overageStatus: "rejected",
      overageDisabledReason: "out_of_credits",
    };
    const stdout = transcript(
      { type: "system", subtype: "init", apiKeySource: "none" },
      { type: "rate_limit_event", rate_limit_info: { ...info, isUsingOverage: false } },
      { type: "rate_limit_event", rate_limit_info: { ...info, isUsingOverage: true } },
      { type: "result", subtype: "success", is_error: false, num_turns: 1, result: "done" },
    );

    const result = await runner(execution({ stdout })).run(request());

    expect(result.extraUsage).toBe(true);
  });

  it("says nothing of extra usage when every rate_limit_event says it was not used", async () => {
    // The shape of every one of the 182 this repository's transcripts hold.
    const stdout = transcript(
      {
        type: "rate_limit_event",
        rate_limit_info: {
          status: "allowed",
          isUsingOverage: false,
          overageStatus: "rejected",
          overageDisabledReason: "out_of_credits",
        },
      },
      SUCCESS_RESULT,
    );

    const result = await runner(execution({ stdout })).run(request());

    expect(result).not.toHaveProperty("extraUsage");
  });
});

describe("saved logs", () => {
  it("writes the command line, stderr and transcript for the Stage, and no second copy of its output", async () => {
    await runner(execution({ stdout: SUCCESS, stderr: "a warning\n" })).run(request());

    expect(readdirSync(logDir).sort()).toEqual([
      "implement.command",
      "implement.prompt",
      "implement.stderr",
      "implement.transcript.jsonl",
    ]);
    expect(readFileSync(join(logDir, "implement.command"), "utf8")).toContain("claude --print");
    expect(readFileSync(join(logDir, "implement.stderr"), "utf8")).toBe("a warning\n");
    expect(readFileSync(join(logDir, "implement.transcript.jsonl"), "utf8")).toBe(SUCCESS);
  });

  it("keeps the output byte for byte in the transcript, a line that is not JSON included", async () => {
    // The CLI escapes U+2028 as `\u2028`, which parsing and printing again would not.
    const escaped = `{"type":"assistant","message":{"content":[{"type":"text","text":"a\\u2028b"}]}}\n`;
    const printed = `not json\n${escaped}${SUCCESS}{"type":"assistant","mess`;

    const result = await runner(execution({ stdout: printed })).run(request());

    expect(readFileSync(result.transcriptPath, "utf8")).toBe(printed);
  });
});

describe("rerunning a Stage from its command file", () => {
  it("feeds the session the prompt again from the prompt file", async () => {
    // A stand-in for `claude` that prints what it was given on standard input.
    const bin = mkdtempSync(join(tmpdir(), "ticket-runner-bin-"));
    const binary = join(bin, "claude");
    writeFileSync(binary, "#!/bin/sh\ncat\n");
    chmodSync(binary, 0o755);
    const prompt = "/mattpocock-skills:implement https://example.com/issues/2\n\nIt's `npm test` and $HOME.\n";

    try {
      await new ClaudeAgentRunner({ binary, home: HOME, run: async () => execution({ stdout: SUCCESS }) }).run(
        request({ prompt }),
      );
      const rerun = spawnSync("bash", [stageFile("command")], { cwd: bin, encoding: "utf8" });

      expect(rerun.status).toBe(0);
      expect(rerun.stdout).toBe(prompt);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe("logs written while the Stage runs", () => {
  /** Runs a Stage whose child prints, then looks at the disk before it exits. */
  function inspectMidRun(inspect: () => void) {
    const printed = execution({ stdout: SUCCESS, stderr: WARNING });
    return new ClaudeAgentRunner({
      run: async (_command, _args, options) => {
        options.onStdout?.(printed.stdout);
        options.onStderr?.(printed.stderr);
        inspect();
        return printed;
      },
    });
  }

  it("has the command line on disk before the child is spawned", async () => {
    let onDisk: string | undefined;

    await inspectMidRun(() => {
      onDisk = readFileSync(stageFile("command"), "utf8");
    }).run(request());

    expect(onDisk).toContain("claude --print");
  });

  it("has the prompt on disk before the child is spawned, exactly as the Stage was given it", async () => {
    const prompt = "/mattpocock-skills:implement https://example.com/issues/2\n\nIt's `npm test`.\n";
    let onDisk: string | undefined;

    await inspectMidRun(() => {
      onDisk = readFileSync(stageFile("prompt"), "utf8");
    }).run(request({ prompt }));

    expect(onDisk).toBe(prompt);
  });

  it("appends the transcript and stderr as the child prints them, not after it exits", async () => {
    let stdout: string | undefined;
    let stderr: string | undefined;

    await inspectMidRun(() => {
      stdout = readFileSync(stageFile("transcript.jsonl"), "utf8");
      stderr = readFileSync(stageFile("stderr"), "utf8");
    }).run(request());

    expect(stdout).toBe(SUCCESS);
    expect(stderr).toBe(WARNING);
  });

  it("starts each Stage from empty files rather than an earlier Stage's output", async () => {
    await runner(execution({ stdout: SUCCESS, stderr: "first\n" })).run(request());
    await runner(execution({ stdout: SUCCESS, stderr: "second\n" })).run(request());

    expect(readFileSync(stageFile("stderr"), "utf8")).toBe("second\n");
    expect(readFileSync(stageFile("transcript.jsonl"), "utf8")).toBe(SUCCESS);
  });

  it("recovers the whole output when a chunk could not be written", async () => {
    const interrupted = new ClaudeAgentRunner({
      run: async (_command, _args, options) => {
        // Clearing the run directory mid-Stage is enough to break an append.
        rmSync(logDir, { recursive: true, force: true });
        options.onStdout?.(SUCCESS);
        mkdirSync(logDir, { recursive: true });
        return execution({ stdout: SUCCESS });
      },
    });

    const result = await interrupted.run(request());

    expect(result.ok).toBe(true);
    expect(readFileSync(stageFile("transcript.jsonl"), "utf8")).toBe(SUCCESS);
  });
});

/**
 * Where the Run draws a live status, the main session's tool calls are handed
 * on as the session prints them, read off the same chunks the transcript is
 * appended from.
 */
describe("the tool calls a Stage makes", () => {
  const KEY = "sk-ant-api03-host-key-value";

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function toolUse(name: string, input: unknown, parent: string | null = null) {
    return {
      type: "assistant",
      parent_tool_use_id: parent,
      message: { content: [{ type: "text", text: "next" }, { type: "tool_use", id: "t1", name, input }] },
    };
  }

  it("hands on each call of the main session once its line is whole, as the chunks arrive", async () => {
    const printed = transcript(
      { type: "system", subtype: "init", session_id: "abc" },
      toolUse("Bash", { command: "npm test" }),
      toolUse("Read", { file_path: "/repo/a.ts" }, "toolu_agent"),
      toolUse("Edit", { file_path: "/repo/b.ts" }),
      SUCCESS_RESULT,
    );
    const seen: string[][] = [];
    const calls: { name: string; input: unknown }[] = [];
    const streaming = new ClaudeAgentRunner({
      run: async (_command, _args, options) => {
        // Cut mid-line, so a call is handed on only once its line is whole.
        const cut = printed.indexOf("npm test");
        options.onStdout?.(printed.slice(0, cut));
        seen.push(calls.map((call) => call.name));
        options.onStdout?.(printed.slice(cut));
        seen.push(calls.map((call) => call.name));
        return execution({ stdout: printed });
      },
    });

    await streaming.run(request({ onToolCall: (call) => calls.push(call) }));

    expect(seen).toEqual([[], ["Bash", "Edit"]]);
    // A subagent's call is not the main session's, and is left out.
    expect(calls).toEqual([
      { name: "Bash", input: { command: "npm test" } },
      { name: "Edit", input: { file_path: "/repo/b.ts" } },
    ]);
  });

  it("redacts the Host's API key from a call as the transcript does", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", KEY);
    const calls: { name: string; input: unknown }[] = [];

    await runner(
      execution({ stdout: transcript(toolUse("Bash", { command: `echo ${KEY}` }), SUCCESS_RESULT) }),
    ).run(request({ credential: "api-key", onToolCall: (call) => calls.push(call) }));

    expect(calls).toEqual([{ name: "Bash", input: { command: "echo <ANTHROPIC_API_KEY>" } }]);
  });

  it("goes on with the Stage when the listener throws, and still writes the transcript", async () => {
    const stdout = transcript(toolUse("Bash", { command: "ls" }), SUCCESS_RESULT);

    const result = await runner(execution({ stdout })).run(
      request({
        onToolCall: () => {
          throw new Error("the screen went away");
        },
      }),
    );

    expect(result.ok).toBe(true);
    expect(readFileSync(stageFile("transcript.jsonl"), "utf8")).toBe(stdout);
  });
});

/**
 * A session that spawns a background agent ends its main turn with a `result`
 * event, then wakes once per finished agent and ends each waking with another
 * `result` event that counts only its own waking. A waking usually carries no
 * structured output, and carries a fresh answer when the session answers again.
 */
describe("a session that woke for a background agent", () => {
  const mainTurn = {
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: 54,
    duration_ms: 421_549,
    structured_output: { notes: [{ summary: "the glossary drifts" }] },
    result: '{"notes":[{"note":"the glossary drifts"}]}',
  };
  const waking = (text: string) => ({
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: 3,
    duration_ms: 45_172,
    result: text,
  });
  /** A waking that answers the schema again, as a session does after a review. */
  const answer = (notes: unknown[]) => ({
    ...waking(JSON.stringify({ notes })),
    structured_output: { notes },
  });
  const WOKEN_TWICE = transcript(
    mainTurn,
    { type: "assistant", message: { content: [{ type: "text", text: "one review is in" }] } },
    waking("one review is in"),
    { type: "assistant", message: { content: [{ type: "text", text: "both are in" }] } },
    waking("both are in"),
  );

  it("keeps the structured output the main turn returned", async () => {
    const result = await runner(execution({ stdout: WOKEN_TWICE })).run(
      request({ jsonSchema: { type: "object" }, resultRequired: false }),
    );

    expect(result.ok).toBe(true);
    expect(result.result).toEqual({ notes: [{ summary: "the glossary drifts" }] });
  });

  it("keeps a later answer over an earlier one", async () => {
    const stdout = transcript(
      answer([]),
      waking("one review is in"),
      answer([{ summary: "the review found a drift" }]),
    );

    const result = await runner(execution({ stdout })).run(
      request({ jsonSchema: { type: "object" }, resultRequired: false }),
    );

    expect(result.result).toEqual({ notes: [{ summary: "the review found a drift" }] });
  });

  it("keeps the latest answer when the last waking carries none", async () => {
    const stdout = transcript(
      answer([]),
      answer([{ summary: "the review found a drift" }]),
      waking("both are in"),
    );

    const result = await runner(execution({ stdout })).run(
      request({ jsonSchema: { type: "object" }, resultRequired: false }),
    );

    expect(result.result).toEqual({ notes: [{ summary: "the review found a drift" }] });
  });

  it("fails a Stage that needed an answer when no waking gave one", async () => {
    const stdout = transcript(waking("working on it"), waking("one review is in"));

    const result = await runner(execution({ stdout })).run(
      request({ stage: "verify", jsonSchema: { type: "object" } }),
    );

    expect(result).toMatchObject({ ok: false, failure: "invalid-result" });
    expect(result.result).toBeUndefined();
  });
});

describe("reading the outcome", () => {
  it("reports success", async () => {
    const result = await runner(execution({ stdout: SUCCESS })).run(request());

    expect(result.ok).toBe(true);
    expect(result.failure).toBeUndefined();
  });

  it("returns the structured output when a schema was requested", async () => {
    const stdout = transcript({
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 4,
      structured_output: { criteria: [], pass: true },
    });

    const result = await runner(execution({ stdout })).run(
      request({ stage: "verify", jsonSchema: { type: "object" } }),
    );

    expect(result.result).toEqual({ criteria: [], pass: true });
  });

  it("parses structured output the session emitted as a JSON string", async () => {
    const stdout = transcript({
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 4,
      result: '```json\n{"criteria":[],"pass":false}\n```',
    });

    const result = await runner(execution({ stdout })).run(
      request({ stage: "verify", jsonSchema: { type: "object" } }),
    );

    expect(result.result).toEqual({ criteria: [], pass: false });
  });

  it("fails a Stage that promised structured output and returned prose", async () => {
    const stdout = transcript({
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 4,
      result: "I could not decide",
    });

    const result = await runner(execution({ stdout })).run(
      request({ stage: "verify", jsonSchema: { type: "object" } }),
    );

    expect(result).toMatchObject({ ok: false, failure: "invalid-result" });
  });

  it("passes a Stage whose schema was only ever a side channel", async () => {
    const stdout = transcript({
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 4,
      result: "I implemented it and noticed nothing",
    });

    const result = await runner(execution({ stdout })).run(
      request({
        stage: "implement",
        jsonSchema: { type: "object" },
        resultRequired: false,
      }),
    );

    expect(result).toMatchObject({ ok: true });
    expect(result.failure).toBeUndefined();
  });

  it("measures the Stage on its own clock rather than the session's", async () => {
    const stdout = transcript({
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 12,
      duration_ms: 99_000_000,
    });

    const result = await runner(execution({ stdout })).run(request());

    expect(result.durationMs).toBeLessThan(60_000);
  });

  it("classifies a wall-clock kill as a timeout", async () => {
    const result = await runner(execution({ exitCode: 124, timedOut: true })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "timed-out" });
  });

  it("classifies a kill the child beat to its own exit code", async () => {
    const result = await runner(execution({ exitCode: 143, timedOut: true })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "timed-out" });
  });

  it("does not mistake a session that exited 124 on its own for a Stage past its limit", async () => {
    const result = await runner(execution({ exitCode: 124 })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "nonzero-exit" });
  });

  it("classifies a subscription rate limit so the failure is not blamed on the Ticket", async () => {
    const stdout = transcript({
      type: "result",
      subtype: "error",
      is_error: true,
      result: "Claude AI usage limit reached|1748000000",
    });

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "rate-limited" });
  });

  it("classifies the session limit from the 429 on the result event, however it is worded", async () => {
    // What the CLI prints once the subscription's five-hour window is spent:
    // `subtype` still says success, and the message no longer says "usage".
    const stdout = transcript(
      { type: "system", subtype: "init", session_id: "abc" },
      {
        type: "result",
        subtype: "success",
        is_error: true,
        terminal_reason: "api_error",
        api_error_status: 429,
        num_turns: 1,
        result: "You've hit your session limit · resets 2:40am (Asia/Seoul)",
      },
    );

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "rate-limited" });
  });

  it("classifies a rejected rate_limit_event when the result event says nothing of it", async () => {
    const stdout = transcript(
      {
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", resetsAt: 1789839600, rateLimitType: "five_hour" },
      },
      { type: "result", subtype: "error", is_error: true, result: "The request was refused." },
    );

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "rate-limited" });
  });

  it("does not mistake a session that was only warned about the limit for one it stopped", async () => {
    const stdout = transcript(
      {
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed_warning", utilization: 0.9, rateLimitType: "five_hour" },
      },
      { type: "result", subtype: "error", is_error: true, result: "The tests did not compile." },
    );

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "nonzero-exit" });
  });

  it("does not mistake a successful session that talks about rate limits for a rate limit", async () => {
    const stdout = transcript({
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 85,
      result: "Implemented the rate-limited release path; the rate limit is now handled.",
    });

    const result = await runner(execution({ stdout })).run(request());

    expect(result).toMatchObject({ ok: true });
    expect(result.failure).toBeUndefined();
  });

  it("reads the rate limit from stderr when the session died without a result", async () => {
    const result = await runner(failedExecution("Claude AI usage limit reached")).run(
      request(),
    );

    expect(result).toMatchObject({ ok: false, failure: "rate-limited" });
  });

  it("says when the limit resets, from the rate_limit_event that rejected the request", async () => {
    const stdout = transcript(
      {
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed_warning", resetsAt: 1789800000 },
      },
      {
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", resetsAt: 1789839600, rateLimitType: "five_hour" },
      },
      {
        type: "result",
        subtype: "success",
        is_error: true,
        terminal_reason: "api_error",
        api_error_status: 429,
        result: "You've hit your session limit · resets 2:40am (Asia/Seoul)",
      },
    );

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({
      ok: false,
      failure: "rate-limited",
      limitResetsAt: "2026-09-19T17:40:00.000Z",
    });
  });

  it("names no reset time when no rejecting event carried one", async () => {
    const stdout = transcript(
      {
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed_warning", resetsAt: 1789800000 },
      },
      {
        type: "result",
        subtype: "success",
        is_error: true,
        api_error_status: 429,
        result: "You've hit your session limit",
      },
    );

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "rate-limited" });
    expect(result.limitResetsAt).toBeUndefined();
  });

  it("classifies an API error with a 5xx status as a transient API failure", async () => {
    // What the CLI prints once it has given up retrying an overloaded API.
    const stdout = transcript({
      type: "result",
      subtype: "success",
      is_error: true,
      terminal_reason: "api_error",
      api_error_status: 529,
      num_turns: 41,
      result: "API Error: 529 Overloaded. This is a server-side issue, usually temporary.",
    });

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "api-error" });
  });

  it("classifies an API error with no status as a transient API failure", async () => {
    const stdout = transcript({
      type: "result",
      subtype: "success",
      is_error: true,
      terminal_reason: "api_error",
      api_error_status: null,
      result: "API Error: No response from API (waited 3m, then 10m on the retry).",
    });

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "api-error" });
  });

  /** The spend limit's refusal as CLI 2.1.309 printed it, trimmed to what is read. */
  const SPEND_LIMIT = transcript(
    { type: "system", subtype: "init", apiKeySource: "ANTHROPIC_API_KEY" },
    {
      type: "assistant",
      message: {
        model: "<synthetic>",
        content: [
          {
            type: "text",
            text: "API Error: 400 You have reached your specified workspace API usage limits. You will regain access on 2026-11-01 at 00:00 UTC.",
          },
        ],
      },
      error: "unknown",
      is_api_error_message: true,
      api_error_status: 400,
    },
    {
      type: "result",
      subtype: "success",
      is_error: true,
      terminal_reason: "api_error",
      api_error_status: 400,
      result:
        "API Error: 400 You have reached your specified workspace API usage limits. You will regain access on 2026-11-01 at 00:00 UTC.",
      total_cost_usd: 0,
    },
  );

  it("classifies a workspace past its spend limit as out of API budget, not the rate limit", async () => {
    const result = await runner(execution({ exitCode: 1, stdout: SPEND_LIMIT })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "out-of-budget" });
    expect(result).not.toHaveProperty("limitResetsAt");
  });

  it.each([
    "Credit balance is too low",
    "API Error: 400 Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
  ])("classifies an organization out of credit as out of API budget: %s", async (message) => {
    // Assumed to have the spend limit's shape, which no `-p` run has shown yet.
    const stdout = transcript({
      type: "result",
      subtype: "success",
      is_error: true,
      terminal_reason: "api_error",
      api_error_status: 400,
      result: message,
    });

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "out-of-budget" });
  });

  it("does not read the budget's words off an API error with another status", async () => {
    const stdout = transcript({
      type: "result",
      subtype: "success",
      is_error: true,
      terminal_reason: "api_error",
      api_error_status: 500,
      result: "API Error: 500 while the credit balance is too low test ran",
    });

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "api-error" });
  });

  it("leaves an API error with a 4xx status other than 429 a non-zero exit", async () => {
    const stdout = transcript({
      type: "result",
      subtype: "success",
      is_error: true,
      terminal_reason: "api_error",
      api_error_status: 400,
      result: "API Error: 400 The prompt is too long.",
    });

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "nonzero-exit" });
  });

  it("leaves a session that failed for another reason a non-zero exit, whatever its status", async () => {
    const stdout = transcript({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      api_error_status: 503,
      result: "The tests did not compile.",
    });

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "nonzero-exit" });
  });

  it("leaves a trace and fails when the session could not be started at all", async () => {
    const broken = new ClaudeAgentRunner({
      run: async () => {
        throw new Error("spawn claude ENOENT");
      },
    });

    const result = await broken.run(request());

    expect(result).toMatchObject({ ok: false, failure: "nonzero-exit" });
    expect(readFileSync(join(logDir, "implement.stderr"), "utf8")).toContain(
      "spawn claude ENOENT",
    );
    expect(readFileSync(join(logDir, "implement.command"), "utf8")).toContain("claude --print");
  });

  it("falls back to a non-zero exit when nothing more specific is known", async () => {
    const result = await runner(failedExecution("boom", { exitCode: 2 })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "nonzero-exit" });
  });
});

/**
 * The main session's context when the Stage ended, as the progress comment's
 * Context cell shows it.
 */
describe("the main session's context", () => {
  /** An `assistant` event with the usage its request reported. */
  const assistant = (
    usage: { input: number; creation: number; read: number },
    parent: string | null = null,
    model = "claude-opus-5-5",
  ) => ({
    type: "assistant",
    message: {
      model,
      content: [{ type: "text", text: "working" }],
      usage: {
        input_tokens: usage.input,
        cache_creation_input_tokens: usage.creation,
        cache_read_input_tokens: usage.read,
        output_tokens: 400,
      },
    },
    parent_tool_use_id: parent,
  });
  /** The event a probe on Claude Code 2.1.330 printed for a compaction, ids left out. */
  const COMPACT_BOUNDARY = {
    type: "system",
    subtype: "compact_boundary",
    compact_metadata: {
      trigger: "manual",
      pre_tokens: 19512,
      post_tokens: 3790,
      cumulative_dropped_tokens: 15722,
      duration_ms: 5885,
    },
  };

  it("sums the input, cache-creation and cache-read tokens of the main session's last request", async () => {
    const stdout = transcript(
      assistant({ input: 4, creation: 2_000, read: 40_000 }),
      assistant({ input: 6, creation: 1_667, read: 105_927 }),
      SUCCESS_RESULT,
    );

    const result = await runner(execution({ stdout })).run(request());

    expect(result.context).toEqual({ tokens: 107_600 });
  });

  it("counts an event with no parent tool use at all as the main session's", async () => {
    const { parent_tool_use_id: _, ...unparented } = assistant({ input: 1, creation: 0, read: 849 });
    const stdout = transcript(unparented, SUCCESS_RESULT);

    const result = await runner(execution({ stdout })).run(request());

    expect(result.context).toEqual({ tokens: 850 });
  });

  it("keeps the main session's figure when a subagent's event comes after its last", async () => {
    const stdout = transcript(
      assistant({ input: 6, creation: 1_667, read: 105_927 }),
      assistant({ input: 3, creation: 9_000, read: 300_000 }, "toolu_01Review"),
      SUCCESS_RESULT,
    );

    const result = await runner(execution({ stdout })).run(request());

    expect(result.context).toEqual({ tokens: 107_600 });
  });

  it("passes over an event whose usage is all zero, as the CLI's own messages are", async () => {
    const stdout = transcript(
      assistant({ input: 6, creation: 1_667, read: 105_927 }),
      assistant({ input: 0, creation: 0, read: 0 }, null, "<synthetic>"),
      {
        type: "result",
        subtype: "error",
        is_error: true,
        result: "Claude AI usage limit reached|1748000000",
      },
    );

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result.failure).toBe("rate-limited");
    expect(result.context).toEqual({ tokens: 107_600 });
  });

  it("has none for a session with no request of its own to read", async () => {
    const stdout = transcript(
      { type: "system", subtype: "init", session_id: "abc" },
      assistant({ input: 3, creation: 9_000, read: 300_000 }, "toolu_01Review"),
      assistant({ input: 0, creation: 0, read: 0 }, null, "<synthetic>"),
      { type: "assistant", message: { content: [{ type: "text", text: "no usage" }] } },
      SUCCESS_RESULT,
    );

    const result = await runner(execution({ stdout })).run(request());

    expect(result).not.toHaveProperty("context");
  });

  it("says the main session compacted, once however often it did", async () => {
    const stdout = transcript(
      assistant({ input: 6, creation: 1_667, read: 190_000 }),
      COMPACT_BOUNDARY,
      assistant({ input: 6, creation: 1_667, read: 30_000 }),
      COMPACT_BOUNDARY,
      assistant({ input: 6, creation: 1_667, read: 105_927 }),
      SUCCESS_RESULT,
    );

    const result = await runner(execution({ stdout })).run(request());

    expect(result.context).toEqual({ tokens: 107_600, compacted: true });
  });

  it("says nothing of a compaction only a subagent made", async () => {
    const stdout = transcript(
      assistant({ input: 6, creation: 1_667, read: 105_927 }),
      { ...COMPACT_BOUNDARY, parent_tool_use_id: "toolu_01Review" },
      SUCCESS_RESULT,
    );

    const result = await runner(execution({ stdout })).run(request());

    expect(result.context).toEqual({ tokens: 107_600 });
  });

  it("still has a figure for a Stage the wall-clock limit stopped", async () => {
    const stdout = transcript(assistant({ input: 6, creation: 1_667, read: 105_927 }));

    const result = await runner(execution({ exitCode: 143, timedOut: true, stdout })).run(
      request(),
    );

    expect(result).toMatchObject({ ok: false, failure: "timed-out" });
    expect(result.context).toEqual({ tokens: 107_600 });
  });

  it("still has a figure for a Stage that crashed before its result", async () => {
    const stdout = transcript(assistant({ input: 6, creation: 1_667, read: 105_927 }));

    const result = await runner(execution({ exitCode: 1, stdout })).run(request());

    expect(result).toMatchObject({ ok: false, failure: "nonzero-exit" });
    expect(result.context).toEqual({ tokens: 107_600 });
  });
});

describe("the Bash cap", () => {
  const CAP = 1_860_000;
  let target: string;

  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), "ticket-runner-target-"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(target, { recursive: true, force: true });
  });

  /** The cap the session ran with, in its environment and in the settings that outrank the Target's. */
  async function capOf(overrides: Partial<StageRequest> = {}) {
    calls = [];
    await runner(execution({ stdout: SUCCESS })).run(request({ cwd: target, ...overrides }));
    const args = calls[0]?.args ?? [];
    const settings = JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}") as {
      env?: Record<string, string>;
    };
    return { env: calls[0]?.options.extraEnv?.BASH_MAX_TIMEOUT_MS, settings: settings.env?.BASH_MAX_TIMEOUT_MS };
  }

  function targetSettings(file: string, env: Record<string, unknown>): void {
    mkdirSync(join(target, ".claude"), { recursive: true });
    writeFileSync(join(target, ".claude", file), JSON.stringify({ env }));
  }

  it("is the one the Stage asks for, set where the Target's settings cannot set a smaller one over it", async () => {
    targetSettings("settings.json", { BASH_MAX_TIMEOUT_MS: "120000" });

    expect(await capOf({ bashTimeoutMs: CAP })).toEqual({ env: String(CAP), settings: String(CAP) });
  });

  it("leaves the CLI's default Bash timeout as it is", async () => {
    await capOf({ bashTimeoutMs: CAP });

    expect(calls[0]?.options.extraEnv).not.toHaveProperty("BASH_DEFAULT_TIMEOUT_MS");
    expect(calls[0]?.args.join(" ")).not.toContain("BASH_DEFAULT_TIMEOUT_MS");
  });

  it("is the Host's where its environment already sets a larger one", async () => {
    vi.stubEnv("BASH_MAX_TIMEOUT_MS", "7200000");

    expect(await capOf({ bashTimeoutMs: CAP })).toEqual({ env: "7200000", settings: "7200000" });
  });

  it.each(["settings.json", "settings.local.json"])("is the Target's where its %s already sets a larger one", async (file) => {
    targetSettings(file, { BASH_MAX_TIMEOUT_MS: 3_600_000 });

    expect(await capOf({ bashTimeoutMs: CAP })).toEqual({ env: "3600000", settings: "3600000" });
  });

  it("ignores a cap that is not a positive whole number of milliseconds", async () => {
    vi.stubEnv("BASH_MAX_TIMEOUT_MS", "a lot");
    targetSettings("settings.json", { BASH_MAX_TIMEOUT_MS: -1 });

    expect(await capOf({ bashTimeoutMs: CAP })).toEqual({ env: String(CAP), settings: String(CAP) });
  });

  it("is not set where the Stage asks for none", async () => {
    vi.stubEnv("BASH_MAX_TIMEOUT_MS", "7200000");

    expect(await capOf()).toEqual({ env: undefined, settings: undefined });
  });
});

describe("the Check recorder", () => {
  const RECORDER = { commands: ["echo one && echo two", "exit 4"], checkTimeoutMs: 60_000 };
  let target: string;

  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), "ticket-runner-target-"));
    const git = (...args: string[]) => spawnSync("git", args, { cwd: target, encoding: "utf8" });
    git("init", "--initial-branch=main", ".");
    writeFileSync(join(target, "a.txt"), "a\n");
    git("add", "-A");
    git("-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "first");
  });

  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
  });

  /** A session that runs `command` in its worktree, in a shell, as its Bash tool would. */
  function session(command: (recorder: string) => string) {
    return runner(() => {
      const ran = spawnSync("/bin/sh", ["-c", command(join(logDir, "implement.record-checks"))], {
        cwd: target,
        encoding: "utf8",
      });
      if (ran.status !== 0 && ran.status !== 1) throw new Error(`the recorder failed: ${ran.stderr}`);
      return execution({ stdout: SUCCESS });
    });
  }

  it.each([
    ["as it is", (recorder: string) => recorder],
    ["piped through tail", (recorder: string) => `${recorder} 2>&1 | tail -1`],
    ["piped into a reader that stops at once", (recorder: string) => `${recorder} 2>&1 | head -c 1`],
  ])("leaves a code Stage the record its run made %s", async (_, command) => {
    const tree = spawnSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: target, encoding: "utf8" }).stdout.trim();

    const result = await session(command).run(request({ cwd: target, recorder: RECORDER }));

    expect(result.checkRecord).toEqual({
      before: { tree, clean: true },
      checks: [
        { command: "echo one && echo two", exitCode: 0, timedOut: false },
        { command: "exit 4", exitCode: 4, timedOut: false },
      ],
      after: { tree, clean: true },
    });
  }, 30_000);

  it("writes the recorder as a script that runs from any directory, with nothing to pass it", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request({ cwd: target, recorder: RECORDER }));

    const script = readFileSync(join(logDir, "implement.record-checks"), "utf8");
    expect(script).toMatch(/^#!\/bin\/sh\n/);
    expect(script).toContain(process.execPath);
    expect(script).toContain("bin/record-checks.js");
    expect(spawnSync("test", ["-x", join(logDir, "implement.record-checks")]).status).toBe(0);
  });

  it("leaves no record a session did not write, clearing one an earlier Stage of the name left", async () => {
    writeFileSync(join(logDir, "implement.check-record.json"), JSON.stringify({ stale: true }));

    const result = await runner(execution({ stdout: SUCCESS })).run(request({ cwd: target, recorder: RECORDER }));

    expect(result).not.toHaveProperty("checkRecord");
  });

  it("gives no recorder to a Stage that asks for none, or that writes no code", async () => {
    await runner(execution({ stdout: SUCCESS })).run(request({ cwd: target }));
    await runner(execution({ stdout: SUCCESS })).run(
      request({ cwd: target, stage: "verify", recorder: RECORDER }),
    );

    expect(readdirSync(logDir).filter((file) => file.includes("record"))).toEqual([]);
  });
});
