import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RecorderSpec, recordChecks } from "./check-recorder.js";

let repo: string;
let logs: string;
let printed: string;

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "ticket-runner-recorder-"));
  logs = mkdtempSync(join(tmpdir(), "ticket-runner-recorder-logs-"));
  printed = "";
  git("init", "--initial-branch=main", ".");
  git("config", "user.email", "pipeline@example.com");
  git("config", "user.name", "ticket-runner");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git("add", "-A");
  git("commit", "-m", "first");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(logs, { recursive: true, force: true });
});

function spec(commands: string[], checkTimeoutMs = 60_000): RecorderSpec {
  return { cwd: repo, record: join(logs, "implement.check-record.json"), commands, checkTimeoutMs };
}

async function record(commands: string[], checkTimeoutMs?: number): Promise<{ exit: number; record: unknown }> {
  const given = spec(commands, checkTimeoutMs);
  const exit = await recordChecks(given, {
    stdout: (chunk) => (printed += chunk),
    stderr: (chunk) => (printed += chunk),
    killGraceMs: 100,
  });
  return { exit, record: JSON.parse(readFileSync(given.record, "utf8")) };
}

describe("recordChecks", () => {
  it("runs every Check in order in the worktree and records each exit code with the tree around them", async () => {
    const tree = git("rev-parse", "HEAD^{tree}");

    const { exit, record: written } = await record(["echo one; pwd", "exit 3", "echo three"]);

    expect(exit).toBe(1);
    expect(written).toEqual({
      before: { tree, clean: true },
      checks: [
        { command: "echo one; pwd", exitCode: 0, timedOut: false },
        { command: "exit 3", exitCode: 3, timedOut: false },
        { command: "echo three", exitCode: 0, timedOut: false },
      ],
      after: { tree, clean: true },
    });
    // What the Checks print passes through, the worktree as where they ran.
    expect(printed).toMatch(/one\n.*ticket-runner-recorder-[^/\n]*\n[\s\S]*three/);
  });

  it("exits 0 only when every Check passed", async () => {
    expect((await record(["true", "true"])).exit).toBe(0);
  });

  it("kills a Check still running at the time limit and records it as failed", async () => {
    const started = Date.now();

    const { exit, record: written } = await record(["sleep 30", "true"], 300);

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(exit).toBe(1);
    expect(written).toMatchObject({
      checks: [
        { command: "sleep 30", exitCode: null, timedOut: true },
        { command: "true", exitCode: 0, timedOut: false },
      ],
    });
  });

  it("reads the worktree again after the last Check, so one a Check dirtied or a commit moved says so", async () => {
    const before = git("rev-parse", "HEAD^{tree}");

    const { record: written } = await record([
      "echo b > b.txt && git add b.txt && git -c user.email=a@b -c user.name=a commit -qm second && echo c > c.txt",
    ]);

    expect(written).toMatchObject({
      before: { tree: before, clean: true },
      after: { tree: git("rev-parse", "HEAD^{tree}"), clean: false },
    });
    expect((written as { after: { tree: string } }).after.tree).not.toBe(before);
  });

  it("reads a worktree holding uncommitted changes as not clean", async () => {
    writeFileSync(join(repo, "a.txt"), "changed\n");

    const { record: written } = await record(["true"]);

    expect(written).toMatchObject({ before: { clean: false }, after: { clean: false } });
  });

  it("records no tree where git cannot read one, and still runs the Checks", async () => {
    rmSync(join(repo, ".git"), { recursive: true, force: true });

    const { record: written } = await record(["true"]);

    expect(written).toEqual({
      before: { tree: null, clean: false },
      checks: [{ command: "true", exitCode: 0, timedOut: false }],
      after: { tree: null, clean: false },
    });
  });
});
