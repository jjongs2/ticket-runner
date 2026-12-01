import { resolveBaseBranch } from "./base-branch.js";
import type { Config } from "./config.js";
import { type Credential, credentialRefusal, emptyBilling } from "./credential.js";
import { type HostKind, hostKind } from "./host.js";
import { BaseBranchChecks } from "./failing-base.js";
import { printEachOutputOnce } from "./failure-message.js";
import { Landing } from "./landing.js";
import { type Delay, LiveScreen, LiveStatus, type Repeat, type Screen, foldsOnResize } from "./live-status.js";
import { StandingNotes } from "./notes.js";
import { lockHeldMessage, unreleasedLockMessage } from "./lock.js";
import type { Pipeline, TicketOutcome } from "./orchestrator.js";
import { type AgentPreflight, type AgentRunner, SKILLS_PLUGIN } from "./ports/agent-runner.js";
import type { Tracker } from "./ports/tracker.js";
import type { Workspace } from "./ports/workspace.js";
import { readinessRefusal, unpushedRefusal } from "./readiness.js";
import { LOCAL_STATE_DIR, localStateTickets } from "./resume.js";
import { writeRunVersion } from "./run-log.js";
import { type RunStop, processRun } from "./run.js";
import { isPipelineRepository, targetRepository } from "./self-hosting.js";
import { conventionsWarning, newerVersionLine } from "./staleness.js";
import { type StopSource, StopSignal, listenForStop } from "./stop.js";
import { startupMessages } from "./startup.js";
import { runSummary } from "./templates.js";
import { PLAIN, colourWanted, lineColour, terminalPaint } from "./terminal-colour.js";
import { resolveTranscriptHome } from "./transcript-home.js";

/**
 * Everything between the arguments and the work: the two refusals a Run can
 * meet before it starts, the Run lock, and the summary it ends with.
 *
 * It lives here rather than in the CLI so that a refusal is provable — a test
 * drives a whole `run` against a temporary Target and a fake Tracker and asserts
 * that neither the lock nor the Frontier was ever reached. The CLI is left with
 * the arguments, the Target's root and the three adapters.
 */

/**
 * What this invocation was asked to do, once the arguments are understood.
 *
 * A Run may be told how many Lanes it has, which wins over the Target's config
 * because how many Tickets a Host can carry at once is the Host's business, not
 * the Target's (ADR-0008). It may also be narrowed to the Tickets a human
 * named, ascending and each once; with none it drains the whole Frontier.
 * It runs its Stages on the Host's API key only when it was started with
 * `--api-key`, for the same reason: whose money a Run spends is the Host's
 * business.
 */
export interface Work {
  command: "run";
  lanes?: number;
  tickets?: number[];
  apiKey?: true;
}

export interface StartOptions {
  work: Work;
  repoRoot: string;
  config: Config;
  tracker: Tracker;
  runner: AgentRunner;
  workspace: Workspace;
  runId: string;
  /**
   * The version this Run is, resolved once in the CLI (ADR-0007). Everything
   * the Run stamps takes it from here, so every stamp says the same thing.
   */
  version: string;
  /**
   * The pipeline's own repository, as `owner/name`, which the newer-version
   * notice is looked up against; see {@link import("./staleness.js")}.
   */
  repository?: string | undefined;
  /** The command line the Run lock records, for whoever loses it. */
  command: string;
  log?: (line: string) => void;
  /**
   * Whether `log` writes to a terminal, where every `#N` it is handed becomes a
   * link to that issue on GitHub, and each line takes the colour of what it
   * asks of its reader unless `NO_COLOR` is set to anything. The CLI says
   * whether standard output is one; anywhere else nothing is linked or coloured.
   */
  terminal?: boolean;
  /**
   * The terminal standard output is, where it is one, which the live status is
   * drawn on below the Run's lines. Given one, a Run in a terminal writes its
   * lines and its summary there rather than to `log`; given none, it draws no
   * live status, and prints what it always printed.
   */
  screen?: Screen;
  /** How the live status is redrawn every second: the real clock, unless a test moves it. */
  repeat?: Repeat;
  /** How the live status waits for a resize to settle: the real clock, unless a test moves it. */
  delay?: Delay;
  /** Warnings and refusals, which the CLI puts on stderr as it always has. */
  error?: (line: string) => void;
  /** Where SIGTERM comes from. The process itself, unless a test is watching. */
  signals?: StopSource;
  /**
   * The Host's environment, which says what kind of Host this is and whether it
   * exports a key. The process's own, unless a test says otherwise.
   */
  env?: Record<string, string | undefined>;
  /**
   * The platform the Run runs on, which with the environment says whether the
   * terminal folds its lines when narrowed. The process's own, unless a test
   * says otherwise.
   */
  platform?: NodeJS.Platform;
}

/**
 * Start a Run, and answer with the exit code it earned.
 *
 * Every refusal comes before the lock: an `--api-key` the Host cannot honour,
 * a Host without the plugin the Stages drive, a Target `init` has not set up,
 * one whose remote lacks what `init` wrote, one holding state files an earlier
 * pipeline left in the checkout, and one with nothing to gate a merge. None is a Run that went wrong, so none should
 * leave a lock behind for the next one to reclaim.
 */
export async function startRun(given: StartOptions): Promise<number> {
  // The count a Run was told is folded into the config once, here, so
  // nothing downstream has two Lane counts to choose between.
  const { lanes } = given.work;
  const options =
    lanes === undefined ? given : { ...given, config: { ...given.config, lanes } };
  const { repoRoot, config, tracker, workspace } = options;
  const log = options.log ?? ((line: string) => console.log(line));
  const error = options.error ?? ((line: string) => console.error(line));
  const env = options.env ?? process.env;

  // First, because it asks nothing of the Target: the Host either can or
  // cannot bill the Stages to what the Run was started with.
  const credential: Credential = options.work.apiKey === true ? "api-key" : "subscription";
  const host = hostKind(env);
  const refusedCredential = credentialRefusal(credential, host, env);
  if (refusedCredential !== undefined) {
    error(refusedCredential);
    return 2;
  }

  // Asks nothing of the Target either: every Stage loads the plugin from where
  // the Host keeps it, and nothing else from the Host user's own scope.
  const preflight = await options.runner.preflight();
  if (preflight.pluginDir === undefined) {
    error(missingPluginMessage(preflight));
    return 2;
  }
  const { pluginDir } = preflight;

  const notReady = await readinessRefusal({ repoRoot, labels: config.labels, tracker });
  if (notReady !== undefined) {
    error(notReady);
    return 2;
  }

  // Once per Run, and here rather than with the rest of the Run's setup:
  // readiness asks the remote's copy of this branch for what `init` wrote, and
  // every branch, rebase, pull request and pull of the Run goes to the same one.
  // After readiness's own questions, since the lookup may ask GitHub, which only
  // a `gh` that runs can.
  const baseBranch = await resolveBaseBranch(tracker, config);
  const notPushed = await unpushedRefusal({ workspace, baseBranch });
  if (notPushed !== undefined) {
    error(notPushed);
    return 2;
  }

  const leftBehind = localStateTickets(repoRoot);
  if (leftBehind.length > 0) {
    error(localStateMessage(leftBehind));
    return 2;
  }

  const { refusal, warnings } = startupMessages(config);
  // Which version the document names is a warning and never a refusal, so it
  // joins the config's own: readiness has already refused a copy naming none,
  // and one naming another version is nothing a Run is worse for (ADR-0007).
  const stale = conventionsWarning(repoRoot, options.version);
  for (const warning of [...warnings, ...(stale === undefined ? [] : [stale])]) {
    error(`warning: ${warning}`);
  }
  if (refusal !== undefined) {
    error(refusal);
    return 2;
  }

  // Taken before the first write, so two Runs never both claim a Ticket, and
  // on the Target's remote, so that holds whichever Host each Run is on.
  const claim = {
    pid: process.pid,
    command: options.command,
    runId: options.runId,
    startedAt: new Date().toISOString(),
  };
  const found = await workspace.takeRunLock(claim);
  // A lock whose Run on this Host has gone is taken over: the alternative is a
  // Run ended by Ctrl+C blocking the Target until a human releases a lock they
  // have never heard of. One held from another Host is never abandoned, and
  // waits for that human.
  const lock = found.outcome === "abandoned" ? await workspace.takeOverRunLock(claim) : found;
  if (lock.outcome === "held") {
    error(lockHeldMessage(lock));
    return 2;
  }

  // Listened for only while the lock is held, because the lock is what names
  // the process a human sends SIGTERM to, and only a Run holding Tickets has
  // anything to finish. Stopped again in the same breath as the lock: a signal
  // handler holds the event loop open, so a Run still listening would print its
  // summary and never exit.
  const stopping = new StopSignal();
  const deafen = listenForStop(stopping, options.signals);
  try {
    return await execute(options, { credential, pluginDir, baseBranch, host }, log, stopping);
  } finally {
    // The lock goes first: SIGTERM between the two is a kill again, and a kill
    // that leaves the lock behind costs the next Run a stale holder to reclaim,
    // where one that leaves the Stop unread costs nothing at all.
    try {
      await workspace.releaseRunLock();
    } catch (failure) {
      // Reported, and the Run's own exit code kept: every Ticket it took has
      // already ended, and the lock left behind is the one thing to tell.
      error(unreleasedLockMessage(failure instanceof Error ? failure.message : String(failure)));
    } finally {
      deafen();
    }
  }
}

async function execute(
  options: StartOptions,
  {
    credential,
    pluginDir,
    baseBranch,
    host,
  }: { credential: Credential; pluginDir: string; baseBranch: string; host: HostKind },
  write: (line: string) => void,
  stopping: StopSignal,
): Promise<number> {
  const { work, repoRoot, config, tracker, runner, workspace, runId, version } = options;
  // Before the first Stage, and before the tracker is asked anything: a
  // transcript has to sit beside the pipeline that wrote it, and the Run
  // summary that says the same thing is a terminal these files outlive.
  // Logged and nothing more when it fails — a directory that will not take a
  // one-line file is no reason to take no Ticket at all.
  let versionUnrecorded: string | undefined;
  try {
    writeRunVersion(repoRoot, runId, version);
  } catch (error) {
    versionUnrecorded = `could not record the version beside the transcripts: ${(error as Error).message}`;
  }

  // Read before the first line is printed, since every line of the Run, its
  // opening included, links its numbers to this repository in a terminal.
  const target = await targetRepository(tracker);
  // Beneath everything else that prints, so a line is linked and coloured once
  // it is whole and what the log compares is the plain text. The summary
  // paints its own lines, since only it knows which number a `noted` row cut
  // short and that a row colours its verb alone.
  const paint =
    options.terminal === true
      ? terminalPaint(target, colourWanted(options.env ?? process.env))
      : PLAIN;
  // Drawn below the Run's lines where standard output is a terminal, from the
  // opening on: until then there is nothing to draw it below.
  let live: LiveScreen | undefined;
  const out = (line: string) => (live === undefined ? write(line) : live.print(line));
  const print = (line: string) => out(paint(line, lineColour(line)));
  // The opening and its notices are one block, and a blank line sets the
  // first line after it apart: written with that line, so a Run with nothing
  // to say before its summary has only the summary's own blank line there.
  let setApart = false;
  // Every event of the Run goes through this, and one cause tends to fail
  // several of them with the same output, so each output is printed once. The
  // summary is printed as it is: it is one block, written once. An event's
  // evidence is dim and links no number, as GitHub links none in the fenced
  // Evidence block it is copied into; neither is cut at any width.
  const log = printEachOutputOnce((line, evidence) => {
    if (!setApart) out("");
    setApart = true;
    const painted = paint(line, lineColour(line));
    out(evidence === "" ? painted : `${painted}\n${paint(evidence, "dim", false)}`);
  });

  // Asked once, and said twice: at the top of the log a human watches, and
  // again at the head of the summary they scroll back to hours later.
  const newer = await newerVersionLine({
    tracker,
    version,
    repository: options.repository,
  });

  // Once per Run: only a Target that is the pipeline's own repository
  // has a checkout that is the pipeline, and every Stage is told which it is in.
  const selfHosted = isPipelineRepository(target, options.repository);
  // Once per Run as well: whether the Target is public is read here and no
  // later, so every hand-off of the Run keeps its transcripts in one place.
  const transcriptHome = await resolveTranscriptHome({ config, tracker, host });

  // Taken here, after everything the Run asks before its opening line, so the
  // live status's clock and the summary's count from the same moment.
  const startedAt = Date.now();
  const screen = options.terminal === true ? options.screen : undefined;
  const status = screen === undefined ? undefined : new LiveStatus(config.lanes, Date.now, startedAt);

  const pipeline: Pipeline = {
    tracker,
    runner,
    workspace,
    config,
    repoRoot,
    runId,
    version,
    credential,
    pluginDir,
    billing: emptyBilling(),
    baseBranch,
    // Once per Run as well, and for the same reason: the Tickets of one Run
    // take turns between their rebase and their merge, and a Landing made per
    // Ticket would be a queue of one every time (ADR-0005).
    landing: new Landing(),
    // Once per Run as well: the Notes of every Ticket the night takes land on
    // one issue, and the Run looks it up once however many it writes.
    standingNotes: new StandingNotes(),
    // Once per Run as well: Tickets failing one Check over one broken Base
    // branch run it at their merge-base once between them.
    baseChecks: new BaseBranchChecks(),
    selfHosted,
    transcriptHome: transcriptHome.home,
    log,
    ...(status === undefined ? {} : { status }),
  };

  if (screen !== undefined && status !== undefined) {
    live = new LiveScreen(screen, status, paint, {
      every: options.repeat,
      after: options.delay,
      folds: foldsOnResize(options.env ?? process.env, options.platform ?? process.platform),
    });
  }
  try {
    print(opening(version, runId, work, config.lanes));
    if (newer !== undefined) print(newer);
    if (transcriptHome.said !== undefined) print(transcriptHome.said);
    // Before the first claim, on any Host: a shallow clone refuses every move of
    // its base branch a rebase needs, and would hand off each Ticket there.
    if (await workspace.unshallow()) print("the clone was shallow, so its full history was fetched");
    if (versionUnrecorded !== undefined) print(versionUnrecorded);
    const summary = (outcomes: TicketOutcome[], stop: RunStop) =>
      runSummary({
        version,
        runId,
        durationMs: Date.now() - startedAt,
        credential,
        outcomes,
        billing: pipeline.billing,
        ...(newer === undefined ? {} : { newer }),
        stop,
        paint,
        // Drawn across the terminal the live status was, at its width now.
        width: screen?.columns(),
      });

    const { outcomes, stop } = await processRun(pipeline, stopping, work.tickets);
    const printed = `\n${summary(outcomes, stop)}`;
    if (live === undefined) write(printed);
    else live.end(printed);
    return exitCode(outcomes, work.tickets !== undefined);
  } finally {
    // However the Run ends, the redraws end with it: a summary has taken the
    // live status's place by now, and an error leaves the last one drawn.
    live?.stop();
  }
}

/**
 * Why a Run will not start on a Host whose preflight found no plugin to load,
 * and what the human does about it. A `claude` that cannot be run at all is
 * named as that, since installing the plugin would fail on it too.
 */
function missingPluginMessage(preflight: AgentPreflight): string {
  if (!preflight.runs) {
    return `\`claude\` could not be run: install the Claude Code CLI, then the \`${SKILLS_PLUGIN}\` plugin, and start again.`;
  }
  return (
    `The \`${SKILLS_PLUGIN}\` plugin is not installed: \`claude plugin list --json\` lists no ` +
    `\`${SKILLS_PLUGIN}@…\` entry with an \`installPath\`, and every session loads the plugin from ` +
    "there. Install it with `claude plugin marketplace add anthropics/claude-plugins-official` " +
    `and \`claude plugin install ${SKILLS_PLUGIN}@claude-plugins-official\`, and start again.`
  );
}

/**
 * Why a Run will not start over state files a pipeline before the state branch
 * left in the checkout, and what the human does about it.
 *
 * Each is a Ticket that pipeline could resume and this one cannot see, since
 * resume state lives on the Target's remote now and nothing migrates it
 * (ADR-0004). A Run that went ahead would take a released one from the top, over
 * the branch it left, and never sweep a stranded one at all.
 */
function localStateMessage(tickets: number[]): string {
  const named = tickets.map((ticket) => `#${ticket}`).join(", ");
  return (
    `${LOCAL_STATE_DIR} holds state files for ${named}, which this version no longer reads: ` +
    "an issue's resume state lives on the repository's remote now. Finish those issues with " +
    `the version that wrote the files, or hand them to a human, then delete ${LOCAL_STATE_DIR} ` +
    "and run again."
  );
}

/**
 * The line a Run opens with, and the only place the Lane count is said out loud.
 * It carries the version as the summary's header does, so the log of a Run
 * killed before its summary still says which version ran (ADR-0007).
 *
 * Everything after it that is about a Ticket starts with that Ticket's number,
 * so a transcript of interleaved Lanes can be read one Ticket at a time; the
 * lines about the Run itself — this one, and the summary — carry no number.
 *
 * A narrowed Run names the Tickets it was given after its Lanes, ascending,
 * which is also the order it takes the ones the Frontier offers in.
 */
function opening(version: string, runId: string, work: Work, lanes: number): string {
  const subject = [
    `${lanes} ${lanes === 1 ? "lane" : "lanes"}`,
    ...(work.tickets === undefined ? [] : [work.tickets.map((ticket) => `#${ticket}`).join(" ")]),
  ];
  return `ticket-runner ${version} run ${runId} · ${subject.join(" · ")}`;
}

/**
 * A hand-off is what the exit code reports first, because it is the one outcome
 * that asks a human for something. A released Ticket was taken all the same:
 * the rate limit resets, or the API recovers, and a later Run resumes it.
 *
 * A narrowed Run that took none of the Tickets it was given — every one
 * skipped, blocked, or a mix — took nothing at all, which is the same nothing a
 * lock or a bad argument reports. A Run that was not narrowed and skipped every
 * candidate still exits 0: draining a Frontier of unusable Tickets is the job,
 * not a failure to do it.
 */
function exitCode(outcomes: TicketOutcome[], narrowed: boolean): number {
  if (outcomes.some((outcome) => outcome.outcome === "handed-off")) return 1;
  if (narrowed && outcomes.every((outcome) => outcome.outcome === "skipped")) return 2;
  return 0;
}
