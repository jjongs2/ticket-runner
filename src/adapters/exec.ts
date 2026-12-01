import { type ChildProcessByStdio, spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { commandFailure } from "../failure-message.js";
import { OutsideFault, faultSide } from "../outside-fault.js";
import { type Mark, killTree } from "./process-tree.js";

export interface Execution {
  exitCode: number;
  stdout: string;
  stderr: string;
  /**
   * stdout and stderr interleaved, as a human would see them in a terminal,
   * but for a newline between a chunk that did not end in one and a chunk of
   * the other stream ({@link joinStreams}).
   */
  output: string;
  /**
   * Whether `timeoutMs` killed the child, which the exit code alone cannot
   * say: 124 is what the kill is reported as, and a command is free to exit
   * 124 on its own. Asking the run is the only honest answer.
   */
  timedOut: boolean;
}

export interface ExecOptions {
  cwd?: string;
  /** Run through the shell, for user-supplied Check commands. */
  shell?: boolean;
  timeoutMs?: number;
  /**
   * How long a command killed at `timeoutMs` has between SIGTERM and SIGKILL.
   * `KILL_GRACE_MS` unless a test needs it shorter.
   */
  killGraceMs?: number;
  /** Variables merged over the environment the child inherits, not replacing it. */
  extraEnv?: Record<string, string>;
  /** Variables the child does not inherit, whatever this process carries. */
  unsetEnv?: string[];
  /**
   * A variable set over `extraEnv`, whose value nothing else on the Host
   * carries. A kill at `timeoutMs` also takes every process still carrying it,
   * which reaches what the child started after its parent has exited.
   */
  mark?: Mark;
  /**
   * Called with each chunk the child prints on that stream, as it arrives, so
   * a caller that saves the output has it before the child exits. A sink runs
   * inside the stream's handler: one that throws takes this process down.
   */
  onStdout?: (chunk: string) => void;
  /** As `onStdout`, for what the child prints on stderr. */
  onStderr?: (chunk: string) => void;
  /**
   * What to write to the child's standard input, which is then closed. Without
   * it the child's standard input is ignored, so it reads end of input at once.
   * A child that exits before reading all of it settles as any exit does.
   */
  input?: string;
}

/**
 * How long a child's pipes are read after the child itself is gone. A
 * descendant that inherited them can hold them open for as long as it likes,
 * so what the child printed has to be collected on a clock rather than waited
 * for. Long enough that a pipe's worth of buffered output always arrives.
 *
 * What the clock gives up: everything the child itself wrote is complete,
 * because its own output is in the pipe buffer by the time it exits, but a
 * descendant's is collected only while the child lives and during this window
 * after it. Later than that it is dropped by design, in exchange for a call
 * that always settles.
 */
const DRAIN_MS = 100;

/**
 * How long a command killed at its time limit, and everything it started, has
 * to end on SIGTERM before SIGKILL. Long enough for a session to write out what
 * it holds, short enough that the Ticket is not held up waiting.
 */
const KILL_GRACE_MS = 5_000;

/**
 * How a child process is run. Adapters take one so tests can hand them
 * recorded output instead of spawning anything.
 */
export type RunProcess = (
  command: string,
  args: string[],
  options: ExecOptions,
) => Promise<Execution>;

/** Run a child process to completion. Never throws on a non-zero exit. */
export function exec(
  command: string,
  args: string[],
  options: ExecOptions = {},
): Promise<Execution> {
  return new Promise((resolve, reject) => {
    const { mark } = options;
    const extraEnv =
      mark === undefined ? options.extraEnv : { ...options.extraEnv, [mark.name]: mark.value };
    const env = childEnv(extraEnv, options.unsetEnv);
    // Cast because spawn's typings only know a fixed `stdio`: standard input
    // here is a pipe or nothing, depending on the call, and the others pipes.
    const child = spawn(command, args, {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(env === undefined ? {} : { env }),
      shell: options.shell ?? false,
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    }) as ChildProcessByStdio<Writable | null, Readable, Readable>;

    if (options.input !== undefined && child.stdin !== null) {
      // A child that exits, or is killed, before it has read everything leaves
      // the write failing with EPIPE. Its exit is what the call reports, so the
      // failed write is dropped rather than thrown or left unhandled.
      child.stdin.on("error", () => {});
      child.stdin.end(options.input);
    }

    let stdout = "";
    let stderr = "";
    let output = "";
    /** The stream the last chunk came on, which a chunk of the other is set apart from. */
    let last: "stdout" | "stderr" | undefined;
    let killed = false;
    let settled = false;
    let limit: NodeJS.Timeout | undefined;
    let drain: NodeJS.Timeout | undefined;
    let killing: Promise<void> | undefined;

    /** The child itself is gone. Only a descendant can still hold its pipes. */
    const hasExited = () =>
      child.exitCode !== null || child.signalCode !== null;

    /** Let go of the clocks, and of read ends nobody may ever close. */
    const stopWaiting = () => {
      settled = true;
      clearTimeout(limit);
      clearTimeout(drain);
      child.stdout.destroy();
      child.stderr.destroy();
    };

    const finish = () => {
      if (settled) return;
      stopWaiting();
      const execution = {
        exitCode: killed ? 124 : (child.exitCode ?? 1),
        stdout,
        stderr,
        output,
        timedOut: killed,
      };
      // A killed command is reported once what it started is gone too, so the
      // caller never works beside what is left of it.
      if (killing === undefined) resolve(execution);
      else void killing.then(() => resolve(execution));
    };

    /** Keep reading for a moment, then stop waiting on the pipes for good. */
    const drainThenFinish = () => {
      drain ??= setTimeout(finish, DRAIN_MS);
    };

    if (options.timeoutMs !== undefined) {
      limit = setTimeout(() => {
        // A child that already exited is past killing: its own exit started
        // the drain, and its own exit code is the honest one to report.
        if (hasExited()) return;
        killed = true;
        if (child.pid === undefined) child.kill("SIGKILL");
        else {
          const graceMs = options.killGraceMs ?? KILL_GRACE_MS;
          killing = killTree(child.pid, graceMs, mark === undefined ? {} : { mark });
        }
      }, options.timeoutMs);
    }

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      output = last === "stderr" ? joinStreams(output, chunk) : output + chunk;
      last = "stdout";
      options.onStdout?.(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
      output = last === "stdout" ? joinStreams(output, chunk) : output + chunk;
      last = "stderr";
      options.onStderr?.(chunk);
    });

    child.on("error", (error) => {
      if (settled) return;
      stopWaiting();
      reject(error);
    });
    // However the child ended, its pipes are read on a clock from here on.
    child.on("exit", drainThenFinish);
    // The usual ending, and the quicker one: nothing outlived the child, so
    // its pipes reach EOF and there is nothing left to wait for.
    child.on("close", finish);
  });
}

/**
 * What one stream printed followed by what the other printed after it, on a
 * line of its own: `gh api` ends the response body it prints on stdout with no
 * newline, and its own message on stderr would otherwise run on from the body.
 */
export function joinStreams(before: string, after: string): string {
  return before === "" || after === "" || before.endsWith("\n")
    ? before + after
    : `${before}\n${after}`;
}

/** Run a child process and throw when it fails. */
export async function execOrThrow(
  command: string,
  args: string[],
  options: ExecOptions = {},
): Promise<Execution> {
  return throwOnFailure(command, args, await exec(command, args, options));
}

/**
 * Turn a non-zero exit into an error giving the failure's one line, then the
 * command, how it exited and its output ({@link commandFailure}).
 *
 * An argument with a newline in it — a pull request's body, a commit message —
 * is shown by its first line and ` …`: the rest is what the pipeline wrote, not
 * what the command printed, and given whole it would carry the command onto
 * lines a reader takes for its output.
 */
export function throwOnFailure(
  command: string,
  args: string[],
  result: Execution,
): Execution {
  if (result.exitCode !== 0) {
    const shown = shownCommand(command, args);
    const { line, message } = commandFailure(shown, result.exitCode, result);
    // The same message either way: what differs is whether the caller can
    // tell GitHub or the remote failed, rather than the Ticket's own work.
    const side = faultSide(command, result.output);
    throw side === undefined ? new Error(message) : new OutsideFault(side, shown, line, message);
  }
  return result;
}

/** A command as a failure names it: on one line, each argument by its first. */
export function shownCommand(command: string, args: string[]): string {
  return [command, ...args.map(firstLineOf)].join(" ");
}

/** An argument as a failed command's message shows it: on one line. */
function firstLineOf(arg: string): string {
  const newline = arg.search(/\r?\n/);
  return newline === -1 ? arg : `${arg.slice(0, newline).trimEnd()} …`;
}

/**
 * The environment a child is given, or nothing where it inherits this
 * process's own untouched.
 */
function childEnv(
  extraEnv: Record<string, string> | undefined,
  unsetEnv: string[] | undefined,
): NodeJS.ProcessEnv | undefined {
  if (extraEnv === undefined && (unsetEnv === undefined || unsetEnv.length === 0)) return undefined;
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
  for (const name of unsetEnv ?? []) delete env[name];
  return env;
}
