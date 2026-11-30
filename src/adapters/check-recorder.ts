import { randomUUID } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import type { CheckRecord, CheckRun, WorktreeReading } from "../check-record.js";
import { exec } from "./exec.js";
import { headTreeAt, uncommittedPathsAt } from "./git-workspace.js";

/**
 * The Check recorder: the command a code Stage runs the Checks through. It
 * runs every configured Check in order in the Stage's worktree, killing one
 * still running at the Checks' time limit, and writes a Check record of each
 * exit code with the tree at `HEAD` and whether the worktree was clean, read
 * before the first Check and after the last.
 *
 * What the Checks print passes through to whatever reads the recorder's
 * output, and only there: the record is written from the exit codes, so piping
 * the output through `tail`, or into something that stops reading, changes
 * nothing it records. The record is written once, at the end, so a run that
 * was interrupted leaves none.
 */

/** What one run of the recorder is told, by the pipeline that wrote it. */
export interface RecorderSpec {
  /** The worktree the Checks run in, wherever the Stage runs the recorder from. */
  cwd: string;
  /** Where the record is written. */
  record: string;
  /** The configured Checks, in order. */
  commands: string[];
  /** How long each Check may run before it is killed. */
  checkTimeoutMs: number;
}

/** Where the recorder's output goes; standard output and error, outside tests. */
export interface RecorderOutput {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
  /** How long a Check killed at its limit has between SIGTERM and SIGKILL, shorter in tests. */
  killGraceMs?: number;
}

/** The variable each Check carries, at a value of its own, so a kill takes what it started. */
const CHECK_MARK_VAR = "TICKET_RUNNER_CHECK";

/**
 * Run every Check and write the record. The exit code is 0 when every Check
 * passed and 1 otherwise, so a Stage reading only the exit code still learns
 * whether the Checks failed.
 */
export async function recordChecks(spec: RecorderSpec, out: RecorderOutput): Promise<number> {
  const before = await readWorktree(spec.cwd);
  const checks: CheckRun[] = [];
  for (const command of spec.commands) {
    out.stderr(`ticket-runner: running \`${command}\`\n`);
    const execution = await exec(command, [], {
      cwd: spec.cwd,
      shell: true,
      timeoutMs: spec.checkTimeoutMs,
      ...(out.killGraceMs === undefined ? {} : { killGraceMs: out.killGraceMs }),
      mark: { name: CHECK_MARK_VAR, value: randomUUID() },
      onStdout: out.stdout,
      onStderr: out.stderr,
    });
    checks.push({
      command,
      exitCode: execution.timedOut ? null : execution.exitCode,
      timedOut: execution.timedOut,
    });
  }
  const after = await readWorktree(spec.cwd);
  const record: CheckRecord = { before, checks, after };
  writeAtomically(spec.record, `${JSON.stringify(record, null, 2)}\n`);

  out.stderr(`ticket-runner: recorded ${checks.map(describeRun).join(", ")}\n`);
  return checks.every((run) => run.exitCode === 0) ? 0 : 1;
}

/** One Check as the recorder's last line names it. */
function describeRun(run: CheckRun): string {
  const ended = run.timedOut ? "killed at the time limit" : `exit ${run.exitCode}`;
  return `\`${run.command}\` ${ended}`;
}

/**
 * The tree at `HEAD`, and whether the worktree holds nothing a commit does not
 * carry, by the rule the pipeline reads it with. A reading git cannot give is
 * a tree of nothing and a worktree that is not clean, which no record is
 * valid with; the Checks still run.
 */
async function readWorktree(cwd: string): Promise<WorktreeReading> {
  try {
    const [tree, uncommitted] = await Promise.all([headTreeAt(cwd), uncommittedPathsAt(cwd)]);
    return { tree, clean: uncommitted.length === 0 };
  } catch {
    return { tree: null, clean: false };
  }
}

/** Written beside its final name and moved there, so no reader meets half a record. */
function writeAtomically(path: string, contents: string): void {
  const scratch = `${path}.${process.pid}.tmp`;
  writeFileSync(scratch, contents);
  renameSync(scratch, path);
}

/**
 * The recorder as a program: the spec is its one argument, as JSON. Output
 * that nobody reads any more, as when a pipe's reader has exited, is dropped
 * rather than ending the run before the record is written.
 */
export async function main(argv: readonly string[]): Promise<number> {
  const [json] = argv;
  if (json === undefined) {
    process.stderr.write("ticket-runner: the Check recorder takes the spec the pipeline wrote it with\n");
    return 2;
  }
  const spec = JSON.parse(json) as RecorderSpec;
  let stdoutOpen = true;
  let stderrOpen = true;
  process.stdout.on("error", () => {
    stdoutOpen = false;
  });
  process.stderr.on("error", () => {
    stderrOpen = false;
  });
  return await recordChecks(spec, {
    stdout: (chunk) => {
      if (stdoutOpen) process.stdout.write(chunk);
    },
    stderr: (chunk) => {
      if (stderrOpen) process.stderr.write(chunk);
    },
  });
}
