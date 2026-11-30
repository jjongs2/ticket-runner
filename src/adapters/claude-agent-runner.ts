import { randomUUID } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRecordPath, isCodeStage, recorderPath } from "../check-record.js";
import type { RecorderSpec } from "./check-recorder.js";
import { API_KEY_ENV_VAR, type Credential } from "../credential.js";
import {
  type AgentPreflight,
  type AgentRunner,
  SKILLS_PLUGIN,
  type StageContext,
  type StageFailure,
  type StageRequest,
  type StageResult,
  type ToolCall,
} from "../ports/agent-runner.js";
import { STAGE_ENV_VAR } from "../stage-guard.js";
import { type Execution, type RunProcess, exec } from "./exec.js";
import type { Mark } from "./process-tree.js";

export interface ClaudeAgentRunnerOptions {
  binary?: string;
  run?: RunProcess;
  /** Whether a file is on the Host, asked of the Stage's shell. */
  exists?: (path: string) => boolean;
  /** The Host user's home directory, whose `CLAUDE.md` no Stage reads. */
  home?: string;
}

/**
 * The shell a Stage's commands run in. The Host user's own may be zsh, which
 * aborts the whole command line on a glob that matches nothing or a word that
 * starts with `=`, so the session would spend turns finding out why.
 */
const STAGE_SHELL = "/bin/bash";

/**
 * The session mark: a variable every Stage carries at a value no other Stage
 * session shares, and every process it starts inherits. A Stage killed at its
 * time limit is killed with every process still carrying its value, whoever
 * their parent is by then.
 */
const SESSION_ENV_VAR = "TICKET_RUNNER_SESSION";

/**
 * The tools that act beyond a Stage's worktree and its session: a cloud
 * routine, a scheduled prompt, a notification, a wakeup after the Stage has
 * ended, a workflow of further agents. Nothing a Stage is asked to do needs one.
 */
const DISALLOWED_TOOLS = [
  "CronCreate",
  "CronDelete",
  "RemoteTrigger",
  "PushNotification",
  "ScheduleWakeup",
  "Workflow",
];

/**
 * The variable that names plugin directories the CLI loads on top of the ones
 * installed. A Run started from a Claude Code session inherits it from that
 * session's settings, so a Stage would load the Host user's own plugins.
 */
const PLUGIN_DIRS_ENV_VAR = "CLAUDE_CODE_PLUGIN_DIRS";

/**
 * The variable the CLI caps a single Bash call with, in milliseconds. Its
 * default Bash timeout, `BASH_DEFAULT_TIMEOUT_MS`, is left as it is, so any
 * other command that hangs still ends where it always did.
 */
const BASH_CAP_ENV_VAR = "BASH_MAX_TIMEOUT_MS";

/**
 * The settings files of the Target's own that a Stage loads, under its
 * worktree, whose `env` may already raise the Bash cap.
 */
const TARGET_SETTINGS = [".claude/settings.json", ".claude/settings.local.json"];

/** The recorder program a code Stage's recorder runs, in this package. */
const RECORDER_PROGRAM = fileURLToPath(new URL("../../bin/record-checks.js", import.meta.url));

/**
 * How long one preflight question may take. Generous for a CLI printing its
 * own version, and short enough that `init` cannot hang on a binary that never
 * answers.
 */
const PREFLIGHT_TIMEOUT_MS = 60_000;

/** The final `result` event of a stream-json run, as far as we rely on it. */
interface ResultEvent {
  type: "result";
  subtype?: string;
  is_error?: boolean;
  /**
   * What the CLI priced the whole session at so far, in dollars: the session's
   * on every waking, not the waking's.
   */
  total_cost_usd?: unknown;
  result?: unknown;
  structured_output?: unknown;
  /**
   * Why the session's loop stopped. `api_error` is a request the API answered
   * with an error, or never answered, after the CLI's own retries ran out.
   */
  terminal_reason?: string;
  /**
   * The HTTP status of the API error that ended the session, when one did. The
   * CLI prints `null` for a request that never got an answer.
   */
  api_error_status?: number | null;
}

/**
 * The `system/init` event a stream-json run opens with, as far as we rely on
 * it: what the session says it is billed to.
 */
interface InitEvent {
  type: "system";
  subtype?: string;
  apiKeySource?: unknown;
}

/**
 * An `assistant` event of a stream-json run, as far as we rely on it: the
 * context its request carried, and whose session it was. A subagent's events
 * name the tool use that started it; the main session's name none.
 */
interface AssistantEvent {
  type: "assistant";
  parent_tool_use_id?: unknown;
  message?: {
    /** The blocks of the message, a `tool_use` block among them for each tool call. */
    content?: unknown;
    usage?: {
      input_tokens?: unknown;
      cache_creation_input_tokens?: unknown;
      cache_read_input_tokens?: unknown;
    };
  };
}

/**
 * A `rate_limit_event` of a stream-json run: the CLI's own word on where the
 * subscription stands, printed as each request's answer comes back.
 */
interface RateLimitEvent {
  type: "rate_limit_event";
  /**
   * `resetsAt` is when the limit resets, in seconds since the epoch, and
   * `isUsingOverage` whether the request ran on the plan's extra usage.
   */
  rate_limit_info?: { status?: string; resetsAt?: number; isUsingOverage?: unknown };
}

/**
 * One `claude -p` child process per Stage (ADR-0002).
 *
 * Thin on purpose: it builds the command line, saves everything the session
 * produced, and classifies how the session ended. It makes no decisions.
 */
export class ClaudeAgentRunner implements AgentRunner {
  private readonly binary: string;
  private readonly runProcess: RunProcess;
  private readonly exists: (path: string) => boolean;
  private readonly home: string;

  constructor(options: ClaudeAgentRunnerOptions = {}) {
    this.binary = options.binary ?? "claude";
    this.runProcess = options.run ?? exec;
    this.exists = options.exists ?? existsSync;
    this.home = options.home ?? homedir();
  }

  /**
   * What `claude` says about itself: that it can be run at all, and where the
   * plugin the Stages drive is installed.
   *
   * Every failure is an answer rather than an error — no binary, a CLI too old
   * to list its plugins as JSON, a non-zero exit — because the whole point of
   * asking is to tell the human who has to fix it, in the `init` report or in
   * a Run's refusal.
   */
  async preflight(): Promise<AgentPreflight> {
    const version = await this.ask(["--version"]);
    if (version?.exitCode !== 0) return { runs: false };

    const plugins = await this.ask(["plugin", "list", "--json"]);
    const pluginDir = plugins?.exitCode === 0 ? pluginInstallPath(plugins.stdout) : undefined;
    return pluginDir === undefined ? { runs: true } : { runs: true, pluginDir };
  }

  /** One preflight question, or nothing when `claude` could not be started. */
  private async ask(args: string[]): Promise<Execution | undefined> {
    try {
      return await this.runProcess(this.binary, args, { timeoutMs: PREFLIGHT_TIMEOUT_MS });
    } catch {
      return undefined;
    }
  }

  private async spawn(
    request: StageRequest,
    args: string[],
    env: Record<string, string>,
    session: Mark,
    log: StageLog,
    readToolCalls: ((chunk: string) => void) | undefined,
  ): Promise<Execution> {
    try {
      return await this.runProcess(this.binary, args, {
        cwd: request.cwd,
        timeoutMs: request.maxMinutes * 60_000,
        extraEnv: env,
        unsetEnv: unsetEnv(request.credential),
        mark: session,
        // On standard input rather than as an argument, so the Check commands,
        // the Ticket's URL and the guidance it quotes are not on the session's
        // command line, where a pattern kill aimed at any of them on the Host
        // would find every Stage.
        input: request.prompt,
        onStdout:
          readToolCalls === undefined
            ? log.appendStdout
            : (chunk) => {
                log.appendStdout(chunk);
                readToolCalls(chunk);
              },
        onStderr: log.appendStderr,
      });
    } catch (error) {
      return spawnFailure(error);
    }
  }

  async run(request: StageRequest): Promise<StageResult> {
    const cap = bashCap(request);
    const args = buildArgs(request, join(this.home, ".claude", "CLAUDE.md"), cap);
    const session = { name: SESSION_ENV_VAR, value: randomUUID() };
    const env = this.stageEnv(request, session, cap);
    const promptPath = stagePromptPath(request);
    const commandLine = quoteCommand(request.credential, env, this.binary, args, promptPath);
    const startedAt = Date.now();

    // Started before the child, so a Run killed mid-Stage still leaves the
    // command line, its prompt and everything printed so far behind.
    const key = process.env[API_KEY_ENV_VAR];
    const log = startStageLog(request, commandLine, promptPath, key);
    const record = writeRecorder(request);
    const readToolCalls =
      request.onToolCall === undefined ? undefined : toolCallReader(request.onToolCall, key);
    const execution = await this.spawn(request, args, env, session, log, readToolCalls);

    log.close(execution);
    const checkRecord = record === undefined ? undefined : readCheckRecord(record);
    const events = parseEvents(execution.stdout);

    const results = events.filter(isResultEvent);
    const failure = classify(request, execution, events);
    const structured = request.jsonSchema === undefined ? undefined : structuredOutput(results);
    const context = stageContext(events);
    const resetsAt = failure === "rate-limited" ? limitResetsAt(events) : undefined;
    const apiKeySource = keySource(events);
    const cost = sessionCost(execution, events);

    return {
      ok: failure === undefined,
      ...(failure === undefined ? {} : { failure }),
      ...(structured === undefined ? {} : { result: structured }),
      commandLine,
      transcriptPath: log.transcriptPath,
      ...(context === undefined ? {} : { context }),
      ...(resetsAt === undefined ? {} : { limitResetsAt: resetsAt }),
      ...(apiKeySource === undefined ? {} : { apiKeySource }),
      ...(checkRecord === undefined ? {} : { checkRecord }),
      ...cost,
      ...(events.some(usedExtraUsage) ? { extraUsage: true } : {}),
      // The clock is the runner's own. A session that woke for a background
      // agent reports one `duration_ms` per waking, and the time it spent
      // waiting for that agent belongs to none of them.
      durationMs: Date.now() - startedAt,
    };
  }

  /** What a Stage's environment carries beyond the one it inherits. */
  private stageEnv(
    request: StageRequest,
    session: Mark,
    cap: number | undefined,
  ): Record<string, string> {
    return {
      // The Stage mark the CLI refuses on, so the session cannot nest a Run.
      [STAGE_ENV_VAR]: request.stage,
      // Two Lanes in the same Stage share the Stage mark, never this one.
      [session.name]: session.value,
      // The Host user's memory is about their own projects, not the Target.
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      // Where the Host has no bash, its own shell is still better than none.
      ...(this.exists(STAGE_SHELL) ? { CLAUDE_CODE_SHELL: STAGE_SHELL } : {}),
      // So one Bash call can run every Check through the recorder.
      ...(cap === undefined ? {} : { [BASH_CAP_ENV_VAR]: String(cap) }),
    };
  }
}

/**
 * The Bash cap the Stage runs with: the one the pipeline asks for, or the
 * larger one the Host's environment or the Target's settings already set.
 * Nothing where the pipeline asks for none, which leaves the CLI's own.
 */
function bashCap(request: StageRequest): number | undefined {
  if (request.bashTimeoutMs === undefined) return undefined;
  const set = [
    process.env[BASH_CAP_ENV_VAR],
    ...TARGET_SETTINGS.map((path) => settingsEnv(join(request.cwd, path), BASH_CAP_ENV_VAR)),
  ].map(milliseconds);
  return Math.max(request.bashTimeoutMs, ...set.filter((value) => value !== undefined));
}

/** A variable a settings file's `env` sets, or nothing where the file sets none or cannot be read. */
function settingsEnv(path: string, name: string): unknown {
  try {
    const settings: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof settings !== "object" || settings === null) return undefined;
    const env = (settings as { env?: unknown }).env;
    return typeof env === "object" && env !== null ? (env as Record<string, unknown>)[name] : undefined;
  } catch {
    return undefined;
  }
}

/** A cap as the CLI reads one, a positive whole number of milliseconds, or nothing. */
function milliseconds(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : NaN;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/**
 * Write the recorder a code Stage is given, where it is given one, and clear
 * any record a Stage of that name left in the same directory before, so the
 * record read after the session is this session's or none.
 *
 * The recorder is a shell script naming everything it needs by its absolute
 * path, this Node and this package's recorder program among them, so it runs
 * as it is from any directory, with nothing set in the Stage's environment.
 * Answers where the recorder writes its record.
 */
function writeRecorder(request: StageRequest): string | undefined {
  const { recorder } = request;
  if (recorder === undefined || !isCodeStage(request.stage)) return undefined;
  const path = resolve(recorderPath(request.logDir, request.stage));
  const record = resolve(checkRecordPath(request.logDir, request.stage));
  rmSync(record, { force: true });
  const spec: RecorderSpec = {
    cwd: resolve(request.cwd),
    record,
    commands: [...recorder.commands],
    checkTimeoutMs: recorder.checkTimeoutMs,
  };
  const words = [process.execPath, RECORDER_PROGRAM, JSON.stringify(spec)].map(alwaysQuoted);
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      `# ticket-runner's Check recorder for this ${request.stage} Stage: it runs every Check in order and records each exit code.`,
      `exec ${words.join(" ")}`,
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return record;
}

/** The record at `path` as it was written, or nothing where there is none or it is not JSON. */
function readCheckRecord(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/** One word of a shell script, single-quoted whatever it holds. */
function alwaysQuoted(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/**
 * The main session's context when the Stage ended: the tokens its last request
 * carried, read from its last `assistant` event whose usage sums above zero.
 * The CLI prints its own rate-limit and API-error messages as main-session
 * `assistant` events with all-zero usage, and a Stage can end on one. The last
 * figure is right with or without a compaction, after which the peak is only
 * where the CLI compacted. Read from the events alone, so a Stage the
 * wall-clock limit stopped, or that crashed, still has one.
 */
function stageContext(events: unknown[]): StageContext | undefined {
  let tokens: number | undefined;
  for (const event of events.toReversed()) {
    if (!isAssistantEvent(event) || !ofMainSession(event)) continue;
    const sum = contextTokens(event);
    if (sum > 0) {
      tokens = sum;
      break;
    }
  }
  if (tokens === undefined) return undefined;
  return events.some(isMainCompaction) ? { tokens, compacted: true } : { tokens };
}

/** The input, cache-creation and cache-read tokens of one request, summed. */
function contextTokens(event: AssistantEvent): number {
  const usage = event.message?.usage;
  const count = (value: unknown) => (isAmount(value) && value > 0 ? value : 0);
  return (
    count(usage?.input_tokens) +
    count(usage?.cache_creation_input_tokens) +
    count(usage?.cache_read_input_tokens)
  );
}

/** An event of the main session rather than of a subagent it started. */
function ofMainSession(event: { parent_tool_use_id?: unknown }): boolean {
  return event.parent_tool_use_id === undefined || event.parent_tool_use_id === null;
}

/** The `system/compact_boundary` event the CLI prints when the main session compacts. */
function isMainCompaction(event: unknown): boolean {
  return (
    isEvent(event, "system") &&
    (event as { subtype?: unknown }).subtype === "compact_boundary" &&
    ofMainSession(event as { parent_tool_use_id?: unknown })
  );
}

/**
 * What the CLI priced the session at: the latest figure a `result` event gave.
 * Every waking repeats the session's running total, so the last one is the
 * whole session and summing them would count the early turns again.
 *
 * The figure is only part of the session's where the session did not end on
 * the event that gave it: anything printed after it, a later `result` event
 * without a figure included, or a kill at the wall-clock limit, which can land
 * while a background agent runs and prints nothing.
 */
function sessionCost(
  execution: Execution,
  events: unknown[],
): { costUsd?: number; costIncomplete?: true } {
  const priced = events.findLastIndex(
    (event) => isResultEvent(event) && isAmount(event.total_cost_usd),
  );
  if (priced === -1) return {};
  const costUsd = (events[priced] as ResultEvent).total_cost_usd as number;
  const incomplete = execution.timedOut || priced < events.length - 1;
  return incomplete ? { costUsd, costIncomplete: true } : { costUsd };
}

/** A figure a `result` event can be read for: a finite number. */
function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** A `rate_limit_event` saying the request ran on the plan's extra usage. */
function usedExtraUsage(event: unknown): boolean {
  return isRateLimitEvent(event) && event.rate_limit_info?.isUsingOverage === true;
}

/** A session that could not even start still has to leave a trace behind. */
async function spawnFailure(error: unknown): Promise<Execution> {
  const message = `ticket-runner could not start the Stage: ${(error as Error).message}\n`;
  return { exitCode: 1, stdout: "", stderr: message, output: message, timedOut: false };
}

/**
 * Where {@link SKILLS_PLUGIN} is installed, as `claude plugin list --json`
 * gives it: the `installPath` of the entry whose `id` is the plugin's at some
 * marketplace. Nothing for output that is not that list, or lists no such
 * entry with a path.
 */
function pluginInstallPath(stdout: string): string | undefined {
  let listed: unknown;
  try {
    listed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!Array.isArray(listed)) return undefined;
  for (const entry of listed) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, installPath: path } = entry as { id?: unknown; installPath?: unknown };
    if (typeof id !== "string" || !id.startsWith(`${SKILLS_PLUGIN}@`)) continue;
    if (typeof path === "string" && path !== "") return path;
  }
  return undefined;
}

/**
 * What a Stage's environment drops from the Run's: the plugin directories
 * always, and the Host's key unless the Stage is billed to it.
 */
function unsetEnv(credential: Credential): string[] {
  return credential === "subscription"
    ? [API_KEY_ENV_VAR, PLUGIN_DIRS_ENV_VAR]
    : [PLUGIN_DIRS_ENV_VAR];
}

/**
 * Where a Stage's prompt is written, by its absolute path: the command line
 * reads it from there, and is pasted in the Stage's worktree, not its log's.
 */
function stagePromptPath(request: StageRequest): string {
  return resolve(request.logDir, `${request.stage}.prompt`);
}

/**
 * The Stage's arguments, the prompt not among them: `claude --print` given
 * none reads it from standard input, and still expands a `/plugin:skill` it
 * starts with.
 */
function buildArgs(
  request: StageRequest,
  /** The Host user's own `CLAUDE.md`, by its absolute path. */
  userClaudeMd: string,
  /** The Bash cap, where the Stage runs with one. */
  cap: number | undefined,
): string[] {
  const args = [
    "--print",
    "--output-format",
    "stream-json",
    "--verbose",
    // Nobody is watching, so anything that would prompt is denied instead.
    "--permission-prompts",
    "none",
    "--permission-mode",
    request.permissionMode,
    // Without `--mcp-config`, this leaves the session no MCP server at all,
    // the claude.ai connectors of the Host user's account included.
    "--strict-mcp-config",
    // Nothing from the Host user's own scope: their settings, hooks, skills,
    // `CLAUDE.md` and plugins are about their own projects, not the Target, and
    // their reply language outranks what the prompt asks a Stage to write in.
    "--setting-sources",
    "project,local",
    // The CLI also reads a `.claude/CLAUDE.md` in every directory above the
    // worktree, which on a Target under the Host user's home is theirs again.
    "--settings",
    JSON.stringify({
      claudeMdExcludes: [userClaudeMd],
      // Here as well as in the environment: these settings outrank the
      // Target's own, whose `env` would otherwise set a smaller cap over it.
      ...(cap === undefined ? {} : { env: { [BASH_CAP_ENV_VAR]: String(cap) } }),
    }),
    // The one plugin from that scope a Stage needs, loaded back by its path.
    "--plugin-dir",
    request.pluginDir,
    "--disallowedTools",
    ...DISALLOWED_TOOLS,
    "--model",
    request.model,
    // Always passed, like the model: a Stage's logged command line is what a
    // human pastes back, so neither may be left to the host's own default.
    "--effort",
    request.effort,
  ];
  if (request.jsonSchema !== undefined) {
    args.push("--json-schema", JSON.stringify(request.jsonSchema));
  }
  return args;
}

/** The Stage's files, written from the moment the Stage starts. */
interface StageLog {
  transcriptPath: string;
  appendStdout: (chunk: string) => void;
  appendStderr: (chunk: string) => void;
  /** Reconcile the output files with the finished child. */
  close: (execution: Execution) => void;
}

/**
 * What stands in a Stage's files for the Host's API key, wherever the session
 * printed it: an `--api-key` Stage that runs `env` would otherwise put the key
 * in a transcript, which a hand-off may keep on the Target's remote.
 */
const REDACTED_KEY = `<${API_KEY_ENV_VAR}>`;

/**
 * Put the Stage's command line and its prompt on disk and empty its output
 * files, before anything is spawned. The prompt is written exactly, as the
 * session reads it, so the command line rerun from a terminal reads the same.
 * Chunks are appended as they arrive rather than saved at the end, so the
 * files hold what the session printed even when nobody is left alive to write
 * them (#12). Standard output goes to the transcript, once and
 * as printed: the CLI's own escapes, a line that is not JSON and a line cut off
 * mid-way all stay as they were.
 */
function startStageLog(
  request: StageRequest,
  commandLine: string,
  /** Where the prompt goes, the path the command line reads it from. */
  promptPath: string,
  /** The Host's API key, whose value no file of the Stage may carry. */
  key: string | undefined,
): StageLog {
  mkdirSync(request.logDir, { recursive: true });
  const path = (suffix: string) => join(request.logDir, `${request.stage}.${suffix}`);
  // Each stream's file: standard output is written as the transcript.
  const files = { stdout: path("transcript.jsonl"), stderr: path("stderr") };
  const redact = (text: string) => redacted(text, key);

  writeFileSync(path("command"), `${commandLine}\n`);
  writeFileSync(promptPath, request.prompt);
  // Emptied up front, so a Stage never appends to output from an earlier one.
  writeFileSync(files.stdout, "");
  writeFileSync(files.stderr, "");

  const appended = { stdout: 0, stderr: 0 };
  // The tail of each stream that may be the start of a key the next chunk
  // finishes. It stays off disk until that chunk shows it is not, so a Run
  // killed between the two chunks leaves no part of the key behind.
  const heldBack = { stdout: "", stderr: "" };
  // Appending happens inside the child's stream handler, where a throw would
  // take the whole Run down. A write that fails is left to `close` to redo.
  const append = (stream: "stdout" | "stderr") => (chunk: string) => {
    try {
      const text = redact(heldBack[stream] + chunk);
      const held = keyPrefixAtEnd(text, key);
      heldBack[stream] = text.slice(text.length - held);
      appendFileSync(files[stream], text.slice(0, text.length - held));
      appended[stream] += chunk.length;
    } catch {
      // Nothing is lost: the chunk is still part of the execution.
    }
  };

  return {
    transcriptPath: files.stdout,
    appendStdout: append("stdout"),
    appendStderr: append("stderr"),
    close: (execution) => {
      // Whatever the appends missed — a failed write, or a process runner that
      // delivered no chunks at all — is written back whole here, so a Stage
      // that ran to the end always has its full output on disk. Where the
      // Host has a key, both are written back whole whatever was appended,
      // which also puts the tail held back from the last chunk on disk.
      const keyed = key !== undefined && key !== "";
      for (const stream of ["stdout", "stderr"] as const) {
        if (keyed || appended[stream] !== execution[stream].length) {
          writeFileSync(files[stream], redact(execution[stream]));
        }
      }
    },
  };
}

/** `text` with every copy of the Host's API key in it named rather than given. */
function redacted(text: string, key: string | undefined): string {
  return key === undefined || key === "" ? text : text.replaceAll(key, REDACTED_KEY);
}

/**
 * How many characters at the end of `text` could be the start of `key`, so a
 * key split across two chunks is redacted once the second arrives.
 */
function keyPrefixAtEnd(text: string, key: string | undefined): number {
  if (key === undefined || key === "") return 0;
  for (let length = Math.min(key.length - 1, text.length); length > 0; length--) {
    if (text.endsWith(key.slice(0, length))) return length;
  }
  return 0;
}

/**
 * What reads a Stage's standard output for the main session's tool calls as it
 * arrives, chunk by chunk, and hands each one to `onToolCall` once the line
 * carrying it is whole. It runs inside the child's stream handler, where a
 * throw would take the whole Run down, so nothing it meets is let out.
 */
function toolCallReader(
  onToolCall: (call: ToolCall) => void,
  /** The Host's API key, which no call handed on may carry, as no file of the Stage may. */
  key: string | undefined,
): (chunk: string) => void {
  let partial = "";
  return (chunk) => {
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) {
      try {
        for (const call of toolCallsOf(line, key)) onToolCall(call);
      } catch {
        // A call the live status could not take is one it does not show.
      }
    }
  };
}

/** The tool calls one line of a Stage's output makes, where it is the main session's. */
function toolCallsOf(line: string, key: string | undefined): ToolCall[] {
  let event: unknown;
  try {
    event = JSON.parse(redacted(line, key).trim());
  } catch {
    return [];
  }
  if (!isAssistantEvent(event) || !ofMainSession(event)) return [];
  const content = event.message?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block: unknown) => {
    if (typeof block !== "object" || block === null) return [];
    const { type, name, input } = block as { type?: unknown; name?: unknown; input?: unknown };
    return type === "tool_use" && typeof name === "string" ? [{ name, input }] : [];
  });
}

function parseEvents(stdout: string): unknown[] {
  const events: unknown[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // Anything the CLI printed outside the stream stays in the transcript.
    }
  }
  return events;
}

function isResultEvent(event: unknown): event is ResultEvent {
  return isEvent(event, "result");
}

function isAssistantEvent(event: unknown): event is AssistantEvent {
  return isEvent(event, "assistant");
}

function isInitEvent(event: unknown): event is InitEvent {
  return isEvent(event, "system") && (event as InitEvent).subtype === "init";
}

/**
 * What the session said it was billed to: the first init event's word on it.
 * A waking for a background agent is the same session, billed to the same.
 */
function keySource(events: unknown[]): string | undefined {
  const source = events.find(isInitEvent)?.apiKeySource;
  return typeof source === "string" ? source : undefined;
}

function isRateLimitEvent(event: unknown): event is RateLimitEvent {
  return isEvent(event, "rate_limit_event");
}

function isEvent(event: unknown, type: string): boolean {
  return (
    typeof event === "object" && event !== null && (event as { type?: unknown }).type === type
  );
}

function classify(
  request: StageRequest,
  execution: Execution,
  events: unknown[],
): StageFailure | undefined {
  const results = events.filter(isResultEvent);
  // How the session ended is what its last event says; see `structuredOutput`
  // for why the last event is not where the rest of the answer is.
  const result = results.at(-1);

  if (execution.timedOut) return "timed-out";

  // A session's failure is read from how it ended, never from what it talked
  // about: a Ticket about rate limits mentions them hundreds of times and
  // still succeeds.
  const failed = execution.exitCode !== 0 || result?.is_error === true || result === undefined;
  if (failed) {
    // Before the rate limit, whose wording the spend limit's message matches.
    if (outOfBudget(result)) return "out-of-budget";
    if (rateLimited(execution, events, result)) return "rate-limited";
    if (transientApiFailure(result)) return "api-error";
    return "nonzero-exit";
  }
  // A schema the Stage answered with nothing is only a failure where the
  // structured output was the point of the Stage; see `resultRequired`.
  if (
    request.jsonSchema !== undefined &&
    request.resultRequired !== false &&
    structuredOutput(results) === undefined
  ) {
    return "invalid-result";
  }
  return undefined;
}

/**
 * Whether a session that failed was refused because its API key's organization
 * is out of credit, or its workspace reached the spend limit set in the
 * Console. Both are a 400, as a malformed request is, and the spend limit's
 * `error` is `unknown`, so the message is what tells them apart: either
 * wording of the credit balance, or the workspace's usage limits.
 */
function outOfBudget(result: ResultEvent | undefined): boolean {
  if (result?.api_error_status !== 400) return false;
  return /credit balance is too low|workspace API usage limits/i.test(String(result.result ?? ""));
}

/**
 * Whether a session that failed was stopped by the rate limit: the
 * subscription's, or the API's on a Stage run on a key.
 *
 * The CLI says so in three places, and any one of them is enough: the `result`
 * event carries the API's 429, a `rate_limit_event` reports the request
 * `rejected`, or the message it printed names the limit. The message is read
 * last because it is the least stable of the three: its wording has already
 * moved from "usage limit" to "session limit" once, and a Run that only knew
 * the old wording handed off every Ticket it reached instead of releasing the
 * first. A `rate_limit_event` that merely warns is not a stop: a session near
 * the limit prints those and finishes.
 */
function rateLimited(
  execution: Execution,
  events: unknown[],
  result: ResultEvent | undefined,
): boolean {
  if (result?.api_error_status === 429) return true;
  if (events.some(rejected)) return true;
  const text = [result?.subtype ?? "", String(result?.result ?? ""), execution.stderr].join(" ");
  return /usage limit|session limit|rate limit|rate_limit/i.test(text);
}

/** A `rate_limit_event` that says the request was refused, not merely warned about. */
function rejected(event: unknown): event is RateLimitEvent {
  return isRateLimitEvent(event) && event.rate_limit_info?.status === "rejected";
}

/**
 * When the limit that stopped a session resets, ISO-8601: the last rejecting
 * event's word on it, or nothing when no rejecting event carried one.
 */
function limitResetsAt(events: unknown[]): string | undefined {
  const resetsAt = events.filter(rejected).at(-1)?.rate_limit_info?.resetsAt;
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt)) return undefined;
  return new Date(resetsAt * 1000).toISOString();
}

/**
 * Whether a session that failed, and was not rate-limited, was stopped by the
 * API failing on its own side: an overloaded or broken server, a 5xx, or a
 * request that never got an answer at all, which the CLI reports without a
 * status. Asked only after {@link rateLimited}, because a 429 ends the session
 * with the same `terminal_reason`. The CLI has already retried each of these by
 * the time it gives up, so the session is not worth retrying in place either.
 * Any other status — a prompt the API refused, say — is the session's own.
 */
function transientApiFailure(result: ResultEvent | undefined): boolean {
  if (result?.terminal_reason !== "api_error") return false;
  const status = result.api_error_status;
  return status === undefined || status === null || (status >= 500 && status <= 599);
}

/**
 * The Stage's structured output, from the last `result` event that carries one.
 *
 * The session answers the schema when its main turn ends, and may answer it
 * again from a waking for a background agent, once a review it spawned has
 * come back. The later answer is the one it stands by: sessions repeat every
 * Note they keep and add the ones the review turned up, so keeping the first
 * would drop those. A waking that answers nothing ends with an event that
 * carries no structured output, and that erases no earlier answer, which is why
 * reading only the last event would not do either.
 */
function structuredOutput(results: ResultEvent[]): unknown {
  for (const result of results.toReversed()) {
    const output = structuredOutputOf(result);
    if (output !== undefined) return output;
  }
  return undefined;
}

/**
 * One event's structured output: the dedicated field when the CLI provides it,
 * otherwise whatever JSON the session left in `result`.
 */
function structuredOutputOf(result: ResultEvent): unknown {
  if (result.structured_output !== undefined && result.structured_output !== null) {
    return result.structured_output;
  }
  if (typeof result.result === "object" && result.result !== null) return result.result;
  if (typeof result.result !== "string") return undefined;

  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(result.result);
  const candidate = (fenced?.[1] ?? result.result).trim();
  if (!candidate.startsWith("{") && !candidate.startsWith("[")) return undefined;
  try {
    return JSON.parse(candidate);
  } catch {
    return undefined;
  }
}

/**
 * Shell-quote the command so a human can paste it back into a terminal, with
 * the Stage's environment in front of it so the reproduction is exact, and
 * standard input redirected from the Stage's prompt file, which is how the
 * session was given its prompt.
 *
 * How the environment differed from the Host's leads it: `env -u` removes
 * again what the Stage ran without, the plugin directories always and the
 * Host's key on a subscription Stage, and an API-key Stage ran on that key,
 * which is named and left for the shell to fill in. Its value is never
 * written: a hand-off may keep command files on the Target's remote.
 */
function quoteCommand(
  credential: Credential,
  extraEnv: Record<string, string>,
  binary: string,
  args: string[],
  /** The Stage's prompt file, by its absolute path. */
  promptPath: string,
): string {
  const assignments = Object.entries(extraEnv).map(([name, value]) => `${name}=${value}`);
  const removed = unsetEnv(credential).map((name) => `-u ${name}`);
  const kept = credential === "api-key" ? [`${API_KEY_ENV_VAR}="$${API_KEY_ENV_VAR}"`] : [];
  const differed = ["env", ...removed, ...kept].join(" ");
  const quoted = [...assignments, binary, ...args].map(shellQuoted).join(" ");
  // A redirect, outside the quoting: quoted, `<` would be one more argument.
  return `${differed} ${quoted} < ${shellQuoted(promptPath)}`;
}

/** One word of a command line, quoted for the shell where it needs to be. */
function shellQuoted(part: string): string {
  return /^[\w./:=-]+$/.test(part) ? part : `'${part.replaceAll("'", `'\\''`)}'`;
}
