import { relative, resolve } from "node:path";
import { type ListedCriterion, listCriteria } from "./acceptance-criteria.js";
import { claimBranch, namedBranch, parseBranchSlug, worktreePath } from "./branch.js";
import {
  type CodeStage,
  type GivenCheckRecord,
  bashCapMs,
  isCodeStage,
  recorderPath,
  validCheckRecord,
} from "./check-record.js";
import type { Config } from "./config.js";
import {
  type Billing,
  CREDENTIAL_WORDS,
  type Credential,
  expectedKeySource,
  recordStage,
} from "./credential.js";
import { tickMetCriteria } from "./criteria.js";
import type { BaseBranchChecks, FailingBase } from "./failing-base.js";
import { type SkipReason, guardReason, isGuardReason, refusal, tickedBoxes } from "./guards.js";
import { criteriaAddedSinceHandoff, markHandoffsTaken } from "./handoff.js";
import { criteriaTexts } from "./trusted-criteria.js";
import type { Landing, LandingTurn } from "./landing.js";
import { type LiveReport, describeToolCall } from "./live-status.js";
import type { FailureKind, FailurePoint } from "./lifecycle.js";
import {
  type NotingStage,
  type RoutedNote,
  type StandingNotes,
  type StandingNotesLookup,
  type WrittenNote,
  parseNotes,
  routeNotes,
} from "./notes.js";
import type {
  AgentRunner,
  RecorderRequest,
  StageFailure,
  StageName,
  StageResult,
  ToolCall,
} from "./ports/agent-runner.js";
import type { Issue, Tracker } from "./ports/tracker.js";
import type {
  ReachedState,
  RebaseOutcome,
  TicketState,
  Workspace,
  WorktreeFromRemote,
} from "./ports/workspace.js";
import { Progress, type ProgressPoint, type ProgressRow } from "./progress.js";
import {
  type CheckRecorder,
  type CiJudgement,
  type FixAllowance,
  type FixFailure,
  conflictPrompt,
  fixPrompt,
  implementPrompt,
  prPrompt,
  verifyPrompt,
} from "./prompts.js";
import { addedCriteriaLogDir, retryLogDir, stageLogDir } from "./run-log.js";
import { splitMessage } from "./failure-message.js";
import { type FaultSide, OutsideFault } from "./outside-fault.js";
import { holdsClaim } from "./stranded.js";
import {
  type BranchFailure,
  RELEASE_WORDS,
  releaseWords,
  draftPullRequestBody,
  failingBaseNote,
  failingBaseSummary,
  guardComment,
  handoffComment,
  hasGuardWarning,
  LEFT_TO_HUMAN,
  mergeByHandComment,
  pullRequestBody,
  squashCommit,
  type TranscriptsPlace,
} from "./templates.js";
import type { StartTimer } from "./timer.js";
import type { TranscriptHome } from "./transcript-home.js";
import {
  BRANCH_PROSE_FIELDS,
  type BranchAnswers,
  type BranchProse,
  CODE_STAGE_JSON_SCHEMA,
  IMPLEMENT_STAGE_JSON_SCHEMA,
  PR_STAGE_JSON_SCHEMA,
  parseBranchProse,
  parseNoCommitReason,
  parseTitle,
  pullRequestTitle,
} from "./title.js";
import {
  type AnsweredVerdict,
  type Defect,
  type GradedCriterion,
  type Misnumbered,
  type Verdict,
  verdictJsonSchema,
  countStatuses,
  gradeVerdict,
  isMisnumbered,
  parseVerdict,
  passes,
  settleCiCriteria,
  unmetCriteria,
  verifiedSummary,
} from "./verdict.js";
import { anyWorkflowCanRun } from "./workflows.js";

export type TicketOutcome =
  | {
      outcome: "merged";
      ticket: number;
      /** Carried so a Run summary can name the Ticket without asking again. */
      title: string;
      branch: string;
      pullRequest: number;
      /** Every Note this Ticket's Stages routed, in the order they were routed. */
      notes: RoutedNote[];
    }
  | {
      outcome: "handed-off";
      ticket: number;
      title: string;
      branch: string;
      stage: FailurePoint;
      failure: string;
      pullRequest?: number;
      /**
       * The fault outside the Ticket that cut the hand-off short, where one
       * did and left the Ticket no longer claimed: whose side it was on, the
       * command, and the failure's one line. The Run claims no more after
       * it, as after a Release over the same fault.
       */
      fault?: OutsideFaultSeen & { side: FaultSide };
      notes: RoutedNote[];
    }
  | {
      outcome: "released";
      ticket: number;
      title: string;
      branch: string;
      /** Where the Stage was stopped, which is most of what the summary says about it. */
      stage: FailurePoint;
      /** What stopped it, which is the rest. */
      cause: ReleaseCause;
      /**
       * When the rate limit resets, ISO-8601, where the Stage it stopped was
       * told. Absent for an API failure, which says nothing of when it ends.
       */
      limitResetsAt?: string;
      /** The Check the base branch fails, and where, for a Release over it. */
      failingBase?: { commit: string; command: string };
      /**
       * The command GitHub or the remote failed, and the failure's one line,
       * for a Release over a fault outside the Ticket.
       */
      fault?: OutsideFaultSeen;
      notes: RoutedNote[];
    }
  | {
      outcome: "skipped";
      ticket: number;
      /** Absent where the number has no issue behind it to take a title from. */
      title?: string;
      /** The guard that passed it over, in the guard's own word for it. */
      reason: SkipReason;
    };

export interface Pipeline {
  tracker: Tracker;
  runner: AgentRunner;
  workspace: Workspace;
  config: Config;
  repoRoot: string;
  runId: string;
  /**
   * The version this Run is, resolved once in the CLI and stamped on everything
   * the Run writes (ADR-0007). A string, never a lookup: nothing here reads
   * `package.json` or runs git, so every stamp of one Run is the same string.
   */
  version: string;
  /**
   * What every Stage of this Run is billed to, chosen once when it started:
   * the subscription, or the Host's API key for a Run started with `--api-key`.
   */
  credential: Credential;
  /**
   * Where the Host keeps the plugin every Stage of this Run loads, as the
   * Run's preflight found it before it started.
   */
  pluginDir: string;
  /**
   * What every Stage of this Run said it was billed, shared by every Ticket so
   * the Run summary can name each Stage that ran on something other than
   * {@link credential}, and say what the Run spent.
   */
  billing: Billing;
  /**
   * The branch every Ticket of this Run branches from, rebases onto, merges
   * into and pulls, resolved once before the Run started
   * ({@link import("./base-branch.js").resolveBaseBranch}).
   */
  baseBranch: string;
  /**
   * The Run's Landing, made once before the first Ticket and shared by every
   * Ticket it drives: only one of them is between its rebase and the pull of
   * the base branch after its merge at a time (ADR-0005).
   */
  landing: Landing;
  /**
   * The Run's standing Notes issue, resolved once and shared by every Ticket:
   * the Notes of a whole night land on one issue, and the Stages that write
   * them are told which one it is.
   */
  standingNotes: StandingNotes;
  /**
   * The Checks the Run ran at merge-bases with the base branch, made once and
   * shared by every Ticket: the Tickets that fail together over one broken
   * base branch run the Check there once between them, and post one Note.
   */
  baseChecks: BaseBranchChecks;
  /**
   * Whether the Target is the pipeline's own repository, decided once before
   * the Run started ({@link import("./self-hosting.js").isPipelineRepository}).
   * Only there is the checkout a Stage stands in the pipeline itself, so only
   * there is a Stage told to exercise it through its tests and fakes.
   */
  selfHosted: boolean;
  /**
   * Where a handed-off Ticket's transcripts are kept, decided once before the
   * Run started ({@link import("./transcript-home.js").resolveTranscriptHome}):
   * on the Target's remote, or kept off it on this Host.
   */
  transcriptHome: TranscriptHome;
  /**
   * How the Run waits between its looks at the Frontier while a Lane is free
   * and another busy: the real clock, unless a test hands it one it moves
   * itself. Never the interval, which is fixed.
   */
  startTimer?: StartTimer;
  log?: (line: string) => void;
  /**
   * What the live status is told as each Ticket moves, where the Run draws one:
   * the point it is at, what its Stage is doing, and which Ticket it waits
   * behind at the Landing. Absent where nothing is drawn, and then nothing
   * about a Stage's output is read for it.
   */
  status?: LiveReport;
}

/**
 * A failure that ends the Ticket, unless the fix budget can still buy it a
 * second try. `kind` is set on exactly the failures a fix Stage is given:
 * everything else is a hand-off the moment it is thrown.
 *
 * `reason` is set on exactly one failure of each code Stage: the Stage
 * finished and left no new commit, and it said why. The hand-off quotes it, and
 * since it lives on this failure alone, no other hand-off of the Ticket can.
 *
 * `summary` is what GitHub is told, in the glossary's terms, and the fix
 * Stage with it; `line` is what the terminal prints, in plain words. They
 * differ only where `summary` names a term.
 */
class TicketFailure extends Error {
  readonly summary: string;
  readonly line: string;

  constructor(
    readonly point: FailurePoint,
    said: Said,
    readonly evidence: string = "",
    readonly kind?: FailureKind,
    readonly reason?: string,
  ) {
    const { comment, line } = typeof said === "string" ? { comment: said, line: said } : said;
    super(comment);
    this.summary = comment;
    this.line = line;
  }
}

/**
 * A message said both on GitHub and in the terminal: one string where the two
 * read the same, and otherwise the comment's words beside the line's, which
 * say the glossary's terms in plain words.
 */
type Said = string | { comment: string; line: string };

/**
 * A verdict that failed, with the numbers of the criteria it left unmet, which
 * decide whether the fix Stage it sends spends the fix budget
 * ({@link criteriaAddedSinceHandoff}).
 */
class UnmetCriteria extends TicketFailure {
  constructor(
    summary: string,
    evidence: string,
    readonly unmet: readonly number[],
  ) {
    super("verify", summary, evidence, "unmet-criteria");
  }
}

/**
 * Which allowance pays for a fix Stage: the fix budget, or the one fix a
 * Ticket handed back gets for criteria added in a comment since its hand-off.
 */
type FixFunding = "budget" | "added-criteria";

/**
 * A Ticket that passed every gate on a Target that merges by hand (`merge`
 * off). Nothing failed: it ends in a hand-off only because a human merges here,
 * so the hand-off leaves its pull request as published and keeps no
 * transcripts, and its comment lists what the squash commit would have carried,
 * posted only when that is anything.
 */
class LeftToHuman extends TicketFailure {
  constructor(readonly verdict: Verdict) {
    super("merge", LEFT_TO_HUMAN);
  }
}

/**
 * What stops a Ticket that says nothing about it: the rate limit, a transient
 * API failure — the API overloaded, broken or silent on its own side after the
 * CLI had already retried it — the API key of an `--api-key` Run out of credit
 * or past its workspace's spend limit, a base branch that fails a Check at the
 * merge-base when CI on the Ticket's pull request goes red, and GitHub or the
 * git remote failing on its own side
 * ({@link OutsideFault}).
 */
export type ReleaseCause = StageReleaseCause | "failing-base" | FaultSide;

/** A fault outside the Ticket as a Release reports it: the command, and the failure's one line. */
export interface OutsideFaultSeen {
  command: string;
  line: string;
}

/** The Stage failures among them. */
type StageReleaseCause = Extract<StageFailure, "rate-limited" | "api-error" | "out-of-budget">;

function releaseCause(result: StageResult): StageReleaseCause | undefined {
  return result.failure === "rate-limited" ||
    result.failure === "api-error" ||
    result.failure === "out-of-budget"
    ? result.failure
    : undefined;
}

/**
 * A Stage something other than the Ticket stopped, on its way to a Release.
 *
 * The Stage failures that say nothing about the Ticket are the ones that
 * neither end it nor spend its fix budget: the claim is released and a state
 * file is left for the next Run to resume from (ADR-0004). It is not a
 * {@link TicketFailure} because every path that handles one of those would
 * either hand the Ticket off or buy it a fix Stage, and this is neither.
 */
class Releasing extends Error {
  constructor(
    readonly point: FailurePoint,
    /** The state the Ticket reached, which is where a later Run picks it up. */
    readonly state: ReachedState,
    readonly reason: ReleaseCause,
    readonly limitResetsAt?: string,
    /** The Check the base branch fails too, for a Release over it. */
    readonly failingBase?: InheritedFailure,
    /**
     * What GitHub or the remote failed, for a Release over a fault outside the
     * Ticket, with the evidence its event line prints under it.
     */
    readonly fault?: OutsideFaultSeen & { evidence: string },
  ) {
    super(`the ${point} stage was stopped · ${RELEASE_WORDS[reason]}`);
  }
}

/**
 * The Release a fault outside the Ticket earns at `point`, with the row that
 * says so: the Ticket is left at the state it had reached, as over a failing
 * base branch, and nothing it did is charged for it.
 */
async function faultRelease(
  fault: OutsideFault,
  point: FailurePoint,
  record: ResumeRecord,
  progress: Progress,
): Promise<Releasing> {
  await progress.record({ point, outcome: `⏸ ${RELEASE_WORDS[fault.side]}` });
  return new Releasing(point, record.state, fault.side, undefined, undefined, {
    command: fault.command,
    line: fault.line,
    evidence: splitMessage(fault.message).evidence,
  });
}

/**
 * A Check the base branch fails, and how the branch itself failed, which the
 * Note about it quotes beside the merge-base's output: only the command is
 * compared, so the two need not be the same failure.
 */
type InheritedFailure = FailingBase & { onBranch: BranchFailure };

/** An error the pipeline did not raise itself, blamed on the step it was on. */
function asTicketFailure(error: unknown, point: FailurePoint): TicketFailure {
  return error instanceof TicketFailure
    ? error
    : new TicketFailure(point, (error as Error).message);
}

/**
 * Take one Ticket from claimed to merged, hand it to a human, or pass it over.
 *
 * The happy path is: guards → claim → worktree and branch → implement Stage →
 * verify Stage → rebase → pull request → CI → squash merge → cleanup. The
 * pipeline runs no Check on the branch: the pull request's CI, which the Target
 * sets up, is what grades the code before it merges. Work left uncommitted, an
 * unmet criterion, a red CI or a rebase conflict the conflict Stage could not
 * resolve spends the Ticket's fix budget and starts again at verify; every other
 * failure, and every second failure, ends in a hand-off. The one exception is
 * a Ticket handed back after a hand-off: a verdict leaving unmet a criterion a
 * comment added since buys a fix Stage that spends no budget, once each time
 * the Ticket is handed back. Nothing ends in a merge that has not been through
 * a green pass of the whole gauntlet.
 *
 * A Stage the subscription rate limit or a transient API failure stopped ends
 * none of that: the Ticket is released, and a Run started once the limit has
 * reset, or the API recovered, resumes it from the state it had reached rather
 * than from the top. So is a Ticket GitHub or the git remote failed on its own
 * side, wherever it was ({@link OutsideFault}). A hand-off keeps that state too, so a
 * human who relabels the Ticket `ready-for-agent` hands it back and the next Run
 * carries on from what it reached rather than paying for the implement Stage a
 * second time.
 *
 * The guards come before the claim, so an issue the pipeline will not take is
 * never marked as taken. A Run has already dropped the claimed and the
 * untriaged from its Frontier, but the Ticket may have changed hands since the
 * listing, so the guards ask again.
 *
 * From the pull of the base branch before the rebase to the pull after the
 * merge the Ticket holds the Run's Landing, so no other Ticket of the same Run
 * moves the base branch underneath the branch CI is grading (ADR-0005).
 */
export async function processTicket(
  pipeline: Pipeline,
  ticket: number,
  /**
   * Where the Notes are collected, so a caller that has to catch an exception
   * this function could not turn into a hand-off still knows what was routed.
   * The returned outcome carries the same array.
   */
  notes: RoutedNote[] = [],
): Promise<TicketOutcome> {
  // Made here rather than where it is first entered, so that however the Ticket
  // ends — including on a path nobody wrote a hand-off for — the Landing is
  // given back. Every path that leaves it early says so where it happens; this
  // is only the backstop behind them.
  const turn = pipeline.landing.turn(ticket);
  try {
    return await takeTicket(pipeline, ticket, turn, notes);
  } finally {
    turn.leave();
  }
}

/** `point`, which `ticket` has reached, as the live status is told where there is one. */
function reach(pipeline: Pipeline, ticket: number, point: FailurePoint): FailurePoint {
  pipeline.status?.at(ticket, point);
  return point;
}

/**
 * What a Ticket entering the Landing at its rebase tells the live status, where
 * there is one, while it waits: which Ticket it waits behind. Called by the
 * Landing, so a Run that draws the status awaits the Landing exactly as often
 * as one that does not, and interleaves its Lanes the same way.
 */
function waitingAtLanding(pipeline: Pipeline, ticket: number): () => void {
  return () => pipeline.status?.waiting(ticket, () => pipeline.landing.holder);
}

/** One Ticket, holding the turn at the Landing its caller owes the Run. */
async function takeTicket(
  pipeline: Pipeline,
  ticket: number,
  landing: LandingTurn,
  notes: RoutedNote[],
): Promise<TicketOutcome> {
  const { tracker, workspace, config, repoRoot, runId, baseBranch } = pipeline;
  const log = pipeline.log ?? (() => {});

  const issue = await tracker.getIssue(ticket);
  const user = await tracker.currentUser();

  // What an earlier Run left behind, read before the guards because it decides
  // one of them: a Ticket this pipeline still holds with state recorded for it is
  // stranded — the claim on it is this pipeline's own, left by a Run that never
  // came back — and the refusals must not read it as somebody else's.
  const recorded = await workspace.readState(ticket);
  const stranded = recorded !== undefined && holdsClaim(issue, user, config.labels.inProgress);
  const refused = refusal(issue, config.labels.readyForAgent, stranded);
  if (refused !== undefined) return await passOver(pipeline, issue, refused, []);
  // Where the Ticket writes its criteria, a place no trusted author wrote read
  // as empty: the guards, the criteria every Stage is given and the fix for
  // those added since a hand-off are all read from these, and nothing else.
  const texts = await criteriaTexts(tracker, issue, user);
  const guard = guardReason(issue, texts);
  if (guard !== undefined) return await passOver(pipeline, issue, guard, texts);

  const worktree = worktreePath(repoRoot, ticket);
  // Whether the work that state names is still there, on this Host or the
  // remote. Its branch is the one the work is on, whatever name it was given.
  // A Ticket taken afresh is claimed on `agent/<n>`, which the implement Stage
  // names once it has finished with commits, before the branch is first pushed.
  const found = await resumable(pipeline, ticket, worktree, recorded);
  const resume = found?.state;
  let branch = resume?.branch ?? claimBranch(ticket);
  // Built from the comments the Ticket already has, so a Run that comes back to
  // a Ticket an earlier Run reported on adds its section to that comment rather
  // than opening a second one. Nothing is written until the first Stage finishes.
  const progress = new Progress({
    tracker,
    ticket,
    version: pipeline.version,
    runId,
    branch,
    comments: issue.comments,
    log,
  });

  // The state file, written as part of the claim and kept current from here on,
  // so a Run that is killed mid-Ticket — or a human handed the Ticket — still
  // leaves the next Run something to resume. A resumed Ticket carries on from
  // what it had already reached.
  //
  // First of the two, because a claim no state file names is the one thing this
  // has to rule out: a crash between the writes then leaves a Ticket nobody has
  // claimed with state beside it, which is a released Ticket and resumes itself.
  const record = await ResumeRecord.claim(pipeline, {
    ticket,
    branch,
    state: resume?.state ?? "claimed",
    fixUsed: resume?.fixUsed ?? false,
    ...(resume?.addedCriteriaFixUsed === true ? { addedCriteriaFixUsed: true } : {}),
    ...(resume?.pullRequest === undefined ? {} : { pullRequest: resume.pullRequest }),
    ...(resume?.title === undefined ? {} : { title: resume.title }),
    ...(resume === undefined ? {} : recordedProse(resume)),
    ...(resume?.rebaseFirst === true ? { rebaseFirst: true } : {}),
    ...(resume?.handoffHead === undefined ? {} : { handoffHead: resume.handoffHead }),
    ...(resume?.prStageOwed === true ? { prStageOwed: true } : {}),
  });

  // The claim is the first write on the board: it shows what the pipeline holds
  // before anything else can go wrong. A stranded Ticket is resumed in place,
  // wearing the claim it never gave up — re-writing what is already there would
  // only risk the Ticket on three tracker calls that change nothing.
  //
  if (!stranded) await writeClaim(pipeline, ticket, user);
  log(`#${ticket} ${howItWasTaken(resume, stranded)}`);

  // Whatever hand-off left this Ticket to a human is no longer the last word on
  // it. Marked here because the comments are already in hand, and because one
  // place covers both endings: the Ticket that merges from here, and the one
  // that is handed off a second time below a hand-off that has been defused.
  await markHandoffsTaken({ tracker, ticket, comments: issue.comments, log });

  // A pull request an earlier Run had already opened: without it this Run would
  // try to open a second one for the same branch.
  let pullRequest: number | undefined = resume?.pullRequest;
  // Where an unexpected error would have happened, so the hand-off comment
  // names the step the human has to look at rather than guessing.
  let point: FailurePoint = "setup";
  // The worktree a hand-off can send a human to, once there is one, and whether
  // this Run may push out of it. A Ticket that failed before `createWorktree`
  // ran has none; a resumed Ticket is resumed into the one this Host kept, or
  // made from its remote branch.
  let worktreeOnDisk: HandOffWorktree | undefined =
    resume === undefined ? undefined : { path: worktree, pushable: true };
  // The fix budget, which is one per Ticket and spent by the first failure a
  // fix Stage is offered, bar the one fix below for criteria added since a
  // hand-off. Once it is gone the next failure of any kind — even a kind the
  // fix Stage never touched — is a hand-off. A resumed Ticket keeps the
  // budget recorded when it stopped: resuming buys no second chances.
  let fixUsed = resume?.fixUsed ?? false;
  // The one fix Stage beside the budget, bought by a verdict that leaves unmet
  // a criterion a comment added since the Ticket's last hand-off: the first
  // verify after a hand-back grades criteria no Stage has worked on yet, and
  // the budget is for what the work then gets wrong. verify still runs first,
  // since a human may have implemented them already. Once each time the
  // Ticket is handed back, a Release and resume in between included.
  let addedCriteriaFixUsed = resume?.addedCriteriaFixUsed ?? false;
  // Which of the two pays for the fix Stage running now, if one is.
  let fixing: FixFunding | undefined;
  // The pass behind a fix Stage logs beside the first one rather than over it,
  // in a directory of its own for each allowance that can pay for one.
  let logDir = stageLogDir(repoRoot, runId, ticket);
  // The unmet criteria the fix Stage was sent in for, and their evidence, which
  // the verify behind it is held to. Only this Run's: the state file keeps no
  // verdict, so a retry a later Run resumes is graded without them.
  let unmetBefore: string | undefined;
  // The Notes this Ticket's code Stages write in this Run, which every verify
  // behind them grades for a defect of the branch.
  const written: WrittenNote[] = [];
  // The Check record the Ticket's last code Stage in this Run left, which a
  // verify no workflow can run behind may be given. A resumed Ticket has none
  // until a code Stage of this Run runs.
  let checkRecord: LeftRecord | undefined;
  // The criteria verify grades and the code Stages build, numbered once from
  // the Ticket as it was claimed, so a verify behind a fix answers the same
  // numbers as the first.
  const criteria = listCriteria(texts);
  // Those of them a comment posted after the last hand-off comment lists.
  const addedSinceHandoff = criteriaAddedSinceHandoff(issue.comments, texts);

  // Declared out here because ticking the Acceptance Criteria it proved happens
  // after the merge, where a failure may no longer hand the Ticket off.
  let verdict: Verdict;

  try {
    // A resumed Ticket's worktree is ready by now, and the Stages that already
    // succeeded on its branch are not paid for twice.
    if (found?.refusal !== undefined) {
      // Nothing is pushed out of a worktree this Run cannot resume in, since
      // what the remote holds may be another Host's newer work.
      worktreeOnDisk =
        found.checkedOutAt === undefined
          ? undefined
          : { path: found.checkedOutAt, pushable: false };
      throw new TicketFailure("setup", found.refusal);
    }
    if (resume === undefined) {
      // The branch is asked about before it is branched: `createWorktree`
      // branches fresh from the base branch and fails on a name that is taken,
      // and a branch nobody can account for is not reused (ADR-0004). Refusing
      // here is what turns git's `fatal: a branch named ... already exists`
      // into a hand-off that says whose branch it is and what to do with it.
      if (await workspace.hasBranch(branch)) {
        // Where the branch is decides what the human is asked to do about it:
        // a branch that is checked out cannot simply be deleted, so the human
        // is sent to the worktree holding it instead. Nothing the pipeline left
        // is here — a Ticket it handed off keeps its state file and resumes
        // without ever reaching this — so the branch is a human's either way.
        const checkedOutAt = (await workspace.hasWorktree({ path: worktree, branch }))
          ? worktree
          : undefined;
        // Not this Run's worktree, but the one holding the branch it was told
        // to use: the hand-off names a directory a human can open either way,
        // and pushes nothing out of work no Stage of this Run produced.
        worktreeOnDisk =
          checkedOutAt === undefined ? undefined : { path: checkedOutAt, pushable: false };
        throw new TicketFailure(
          "setup",
          describeBranchInTheWay(
            branch,
            checkedOutAt === undefined ? undefined : inCheckout(repoRoot, checkedOutAt),
            config.labels.readyForAgent,
          ),
        );
      }
      await workspace.createWorktree({ path: worktree, branch }, baseBranch);
      worktreeOnDisk = { path: worktree, pushable: true };
    } else {
      // A Run that was killed mid-rebase left git stopped in the worktree, with
      // conflict markers in files verify is about to grade. Back to the branch
      // tip first, then: a no-op on a worktree nothing stopped, so every resume
      // rebases from the same clean start a released Ticket does.
      await workspace.abortRebase(worktree);
    }
    // Whether the pr Stage is owed, settled before any Stage of this Run runs,
    // so none of the Run's own commits is ever read as a human's.
    let prStageOwed = await owesPrStage(pipeline, resume, branch, record);
    // Work no commit carries, which the first pass below fails on before
    // anything grades the branch: the fix budget answers for it there, as it
    // does for every other failure of the branch's.
    let owed: TicketFailure | undefined;
    if (resume === undefined || resume.state === "claimed") {
      point = reach(pipeline, ticket, "implement");
      const implemented = await implement(
        pipeline,
        issue,
        worktree,
        branch,
        logDir,
        progress,
        { notes, written },
        record,
        criteria,
      );
      branch = implemented.branch;
      owed = implemented.uncommitted;
      checkRecord = implemented.checkRecord;
      // The branch now carries work no later Run should pay for again.
      await record.advance({ state: "implemented" });
    } else {
      // Whatever Stage a Release or a kill stopped may have left the worktree
      // dirty, and none of them is here to say so: the row is setup's.
      owed = await uncommittedWork(pipeline, worktree, "setup");
      if (owed !== undefined) await progress.record({ point: "setup", outcome: UNCOMMITTED_CELL });
    }

    let commits: string[];
    let coAuthors: string[];
    let title: string;
    // Owed once, by a Ticket released over a failing base branch, and inside
    // the passes rather than before them: a conflict it meets spends the fix
    // budget as one at the Landing does.
    let rebaseOwed = resume?.rebaseFirst === true;

    // verify through CI, run again from the top when the fix budget buys a
    // second pass: a fix earns no shortcut, so every gate grades it afresh.
    for (;;) {
      try {
        // Before anything grades the worktree, and so before verify discards
        // what a Stage left uncommitted.
        if (owed !== undefined) {
          const failure = owed;
          owed = undefined;
          throw failure;
        }
        if (rebaseOwed) {
          rebaseOwed = false;
          point = reach(pipeline, ticket, "rebase");
          await rebaseFirst(pipeline, issue, worktree, branch, logDir, landing, progress);
          await record.advance({ rebaseFirst: false });
        }
        point = reach(pipeline, ticket, "verify");
        verdict = await verify(pipeline, issue, worktree, logDir, progress, notes, {
          criteria,
          written,
          unmetBefore,
          ci: await judgeCi(pipeline, worktree, branch, checkRecord),
        });
        // Once verify has passed, so the verdict its Evidence reads is one the
        // branch earned, and before the Landing, which no other Lane should
        // wait a session behind.
        if (prStageOwed) {
          point = reach(pipeline, ticket, "pr");
          await revise(pipeline, { issue, worktree, branch, logDir, verdict, progress, record });
          prStageOwed = false;
        }

        point = reach(pipeline, ticket, "rebase");
        // The Landing, from here until the base branch has been pulled: the
        // Ticket waits its turn, and the base branch it rebases onto is then
        // the one its merge will land on.
        await landing.enter(waitingAtLanding(pipeline, ticket));
        // Back at the rebase, where a wait for the Landing took it off it.
        pipeline.status?.at(ticket, "rebase");
        // Up to the remote first: a base branch the checkout holds behind it
        // is a rebase that changes nothing and a pull request that conflicts,
        // which GitHub then runs no CI for. One that cannot be brought up is a
        // failure here, since rebasing onto it would be the same mistake.
        await workspace.pullBase(baseBranch);
        const rebase = await workspace.rebase(worktree, baseBranch);
        if (!rebase.ok) {
          // Once per conflict, not once per Ticket: a pass the fix budget
          // bought meets a branch the fix Stage has changed, so the conflict it
          // rebases into is a new one.
          // The resolution is graded by CI on the pull request next. The
          // verdict is not asked for again, because the conflict Stage is told
          // to change no behaviour the Acceptance Criteria are about.
          await resolveConflict(
            pipeline,
            issue,
            worktree,
            branch,
            logDir,
            rebase.conflict,
            progress,
          );
        }

        point = reach(pipeline, ticket, "pr");
        // Read after the rebase, because these are the commits that land on
        // the base branch.
        commits = await workspace.commitSubjects(branch, baseBranch);
        coAuthors = await workspace.coAuthors(branch, baseBranch);
        // The latest title a Stage answered, in this Run or the one it resumes,
        // before anything read off the commits.
        title = pullRequestTitle(record.title, commits, issue.title);
        pullRequest = await publishPullRequest(
          pipeline,
          { issue, branch, worktree, title, body: record.prose.body },
          pullRequest,
        );
        await record.advance({ pullRequest });
        point = reach(pipeline, ticket, "ci");
        const ciPassed = await requireGreenCi(
          pipeline,
          { worktree, branch, pullRequest },
          progress,
          landing,
        );
        // The criteria left to CI are met once it passes, and have nothing to
        // show for them when no CI ran: a Ticket left with no met criterion
        // then has no evidence to merge on.
        verdict = settleCiCriteria(verdict, ciPassed);
        if (countStatuses(verdict).met === 0) {
          throw new TicketFailure(
            "ci",
            "no CI ran on the pull request, so the criteria left to it are unverified and no criterion has evidence to merge on",
            verdict.criteria.map(criterionLine).join("\n"),
          );
        }
        break;
      } catch (error) {
        // A rate limit, an API failure or a fault of GitHub's or the remote's
        // is nobody's defect, so the fix budget does not answer for it: the
        // Ticket is released, whole, further up.
        if (error instanceof Releasing || error instanceof OutsideFault) throw error;
        const failure = asTicketFailure(error, point);
        if (failure.kind === undefined) throw failure;
        const funding: FixFunding =
          !addedCriteriaFixUsed &&
          failure instanceof UnmetCriteria &&
          failure.unmet.some((number) => addedSinceHandoff.has(number))
            ? "added-criteria"
            : "budget";
        if (funding === "budget" && fixUsed) throw failure;
        if (funding === "budget") fixUsed = true;
        else addedCriteriaFixUsed = true;
        fixing = funding;
        point = reach(pipeline, ticket, "fix");
        // A fix Stage is a session nobody else is waiting on, so the Landing
        // goes back: another Ticket lands while it runs, and this one rejoins
        // the queue at the back when it reaches the rebase again.
        landing.leave();
        logDir = (funding === "budget" ? retryLogDir : addedCriteriaLogDir)(
          repoRoot,
          runId,
          ticket,
        );
        if (failure.kind === "unmet-criteria") unmetBefore = failure.evidence;
        // What a failure after this fix buys, read off the same rule as above,
        // so the Stage is told which allowance it spent and what is left.
        const allowance: FixAllowance = {
          paidBy: funding,
          next: !fixUsed
            ? "budget"
            : !addedCriteriaFixUsed && addedSinceHandoff.size > 0
              ? "added-criteria"
              : "hand-off",
        };
        // No record of an earlier code Stage counts once a fix Stage runs,
        // whatever becomes of it.
        checkRecord = undefined;
        const fixed = await fix(
          pipeline,
          issue,
          worktree,
          branch,
          logDir,
          {
            kind: failure.kind,
            summary: failure.summary,
            evidence: failure.evidence,
            line: failure.line,
          },
          allowance,
          progress,
          { notes, written },
          record,
          criteria,
        );
        owed = fixed.uncommitted;
        checkRecord = fixed.checkRecord;
        // Recorded once the Stage has come back, not when the budget was
        // committed: a fix Stage the rate limit or an API failure stopped
        // before it ran spends nothing, and the release below says so.
        fixing = undefined;
        await record.advance(
          funding === "budget" ? { fixUsed: true } : { addedCriteriaFixUsed: true },
        );
      }
    }

    point = reach(pipeline, ticket, "merge");
    if (!config.merge) {
      // A Target that merges by hand. The Ticket leaves the Landing below
      // without the pull, since nothing was merged: the next Ticket rebases
      // onto a base branch without this one, as a human may merge in any order.
      await progress.record({ point: "merge", outcome: "👤 left to a human" });
      throw new LeftToHuman(verdict);
    }
    await tracker.squashMerge(
      pullRequest,
      squashCommit({
        ticket,
        pullRequest,
        title,
        ...record.prose,
        verdict,
        commits,
        coAuthors,
      }),
    );
    await progress.record({ point: "merge", outcome: `✅ #${pullRequest}` });
    await progress.settle();
  } catch (error) {
    // Out of the Landing before either ending is written: a hand-off's draft
    // pull request and a Release's labels are nothing for the next Ticket to
    // wait behind, and a Ticket that never reached the rebase gives up nothing.
    landing.leave();
    const stopped =
      error instanceof OutsideFault
        ? await faultRelease(error, point, record, progress)
        : error;
    if (stopped instanceof Releasing) {
      return release(pipeline, {
        issue,
        user,
        branch,
        stopped,
        record,
        // A fix Stage stopped before it ran spends nothing: whichever paid
        // for it is still there for the Run that resumes the Ticket.
        fixUsed: fixUsed && !(stopped.point === "fix" && fixing === "budget"),
        addedCriteriaFixUsed:
          addedCriteriaFixUsed && !(stopped.point === "fix" && fixing === "added-criteria"),
        progress,
        notes,
      });
    }
    const failure = asTicketFailure(error, point);
    return await handOff(pipeline, {
      issue,
      user,
      branch,
      ...(worktreeOnDisk === undefined ? {} : { worktree: worktreeOnDisk }),
      // A resume refused at setup keeps it too: the work is the pipeline's,
      // and whichever side a human keeps is one a later Run resumes from.
      keepsState: found?.refusal !== undefined || worktreeOnDisk?.pushable === true,
      pullRequest,
      failure,
      fixUsed,
      record,
      progress,
      notes,
    });
  }

  // The Ticket is merged from here on, so nothing below may hand it off, and
  // it is still in the Landing: the pull below is the last of it.
  // The state file goes first: a merged Ticket must not look resumable to the
  // next Run, whatever else below fails — which is worth the Landing staying
  // shut for three writes nobody else is waiting on.
  try {
    await workspace.removeState(ticket);
  } catch (error) {
    log(`#${ticket} merged, but clearing its state file failed: ${(error as Error).message}`);
  }
  try {
    await tickMetCriteria(tracker, ticket, verdict, user, log);
  } catch (error) {
    log(`#${ticket} merged, but ticking its criteria failed: ${(error as Error).message}`);
  }
  // The merge closes the issue; the label would otherwise outlive the work.
  try {
    await tracker.removeLabel(ticket, config.labels.inProgress);
  } catch (error) {
    log(`#${ticket} merged, but clearing in-progress failed: ${(error as Error).message}`);
  }
  try {
    await workspace.pullBase(baseBranch);
    // The pull ends the Landing: the next Ticket now rebases onto a base branch
    // that already carries this one, and the cleanup below holds nobody up.
    landing.leave();
    await workspace.removeWorktree({ path: worktree, branch });
    await workspace.deleteRemoteBranch(branch);
  } catch (error) {
    log(`#${ticket} merged, but cleaning up failed: ${(error as Error).message}`);
  }
  log(`#${ticket} merged · PR #${pullRequest}`);

  return { outcome: "merged", ticket, title: issue.title, branch, pullRequest, notes };
}

/**
 * What the human is told about a branch nothing can be branched over.
 *
 * One line, because that is what the hand-off comment, the Run summary and the
 * Run log each carry. It names the branch twice on purpose: once as the thing
 * that is in the way, and once inside the command that clears it.
 *
 * `checkedOutAt` is the worktree the branch is in, when it is in one, relative
 * to the Target's checkout ({@link inCheckout}): a branch git will not let go
 * of is not one `git branch -D` can delete, so being told to run that would
 * send the human round a second failure.
 *
 * The terminal calls the Ticket an issue, as everything it prints says the
 * glossary's terms in plain words.
 */
function describeBranchInTheWay(
  branch: string,
  checkedOutAt: string | undefined,
  readyForAgent: string,
): Said {
  const said = (ticket: string): string => {
    const relabel = `then relabel the ${ticket} ${readyForAgent}`;
    if (checkedOutAt !== undefined) {
      return (
        `the branch ${branch} already exists and is checked out at ${checkedOutAt}; ` +
        `finish the work there by hand, or throw it away with ` +
        `\`git worktree remove ${checkedOutAt} && git branch -D ${branch}\`, ${relabel}`
      );
    }
    return (
      `the branch ${branch} already exists but no worktree of this repo is on it; ` +
      `delete it with \`git branch -D ${branch}\` if the work on it is abandoned, ` +
      `or finish it by hand, ${relabel}`
    );
  };
  return { comment: said("Ticket"), line: said("issue") };
}

/** A Ticket a Run can resume, and whether it can carry on in its worktree. */
interface Resumable {
  state: TicketState;
  /**
   * Why it cannot, when it cannot: this Host's copy of the branch has parted
   * from the remote one, or the worktree could not be made ready at all.
   * Either is a hand-off at setup, and the state stays.
   */
  refusal?: Said;
  /** The worktree the branch is checked out in, for a refusal to send a human to. */
  checkedOutAt?: string;
}

/**
 * The state an earlier Run left for this Ticket, if a Run can still resume it,
 * with the worktree it resumes in made ready.
 *
 * The state file only names where the work is; where the work actually is, is
 * the Workspace's answer, and the branch on the remote is what it answers from
 * (ADR-0004). Any Host's Run pushes it each time a Stage commits, so a Host
 * with no worktree of the Ticket makes one from it, and one that still has a
 * worktree keeps it only when it sits on top of the remote branch.
 *
 * Taken from the top, and the file with it, only when the branch is on neither
 * this Host nor the remote: there is no work left to resume, released or
 * stranded alike. That is not free: the branch may still be here without its
 * worktree, and then the Ticket is handed over at setup with a failure naming
 * it. Better that than resuming into a worktree that is not there.
 */
async function resumable(
  pipeline: Pipeline,
  ticket: number,
  worktree: string,
  state: TicketState | undefined,
): Promise<Resumable | undefined> {
  if (state === undefined) return undefined;
  const ref = { path: worktree, branch: state.branch };
  // Caught here, because nothing is claimed yet: the refusal is raised once the
  // claim is made, as a hand-off a human can see on the board.
  let found: WorktreeFromRemote;
  let checkedOut: boolean;
  try {
    found = await pipeline.workspace.worktreeFromRemote(ref);
    checkedOut = found === "parted" && (await pipeline.workspace.hasWorktree(ref));
  } catch (error) {
    // Nothing is claimed yet, so a remote that cannot be reached leaves the
    // Ticket as it was for the next Run, rather than handing it off.
    if (error instanceof OutsideFault) throw error;
    return {
      state,
      refusal: `the worktree of ${state.branch} could not be made ready to resume in: ${(error as Error).message}`,
    };
  }
  if (found === "made" || found === "kept") return { state };
  if (found === "parted") {
    const checkedOutAt = checkedOut ? worktree : undefined;
    return {
      state,
      refusal: describeParted(
        state.branch,
        checkedOutAt === undefined ? undefined : inCheckout(pipeline.repoRoot, checkedOutAt),
        pipeline.config.labels.readyForAgent,
      ),
      ...(checkedOutAt === undefined ? {} : { checkedOutAt }),
    };
  }

  pipeline.log?.(
    `#${ticket} was resumable, but ${state.branch} is neither in ${worktree} nor on the remote`,
  );
  // Logged and nothing more when it fails: the claim writes this Ticket's state
  // over it in a moment, from the top.
  try {
    await pipeline.workspace.removeState(ticket);
  } catch (error) {
    pipeline.log?.(`#${ticket} could not forget its state: ${(error as Error).message}`);
  }
  return undefined;
}

/**
 * Whether this Run owes the Ticket a pr Stage, settled before any of its
 * Stages runs and recorded, so a Run resuming after a Release or a kill reads
 * the same answer rather than taking the Run's own commits for a human's.
 *
 * Owed by a Ticket handed back with commits made while a human held it: its
 * branch's head is not the one its last hand-off recorded, and the answers the
 * pull request and the squash commit are written from describe the branch as
 * it stood then. Not by one never handed off, which recorded no head, nor by
 * one whose implement Stage runs in this Run, which answers them afresh. A
 * head that cannot be read counts as moved: the cost of being wrong that way
 * is a Stage, and of the other an undescribed branch merged.
 *
 * A head that did not move is forgotten at once, so a later hand-off records
 * its own.
 */
async function owesPrStage(
  pipeline: Pipeline,
  resume: TicketState | undefined,
  branch: string,
  record: ResumeRecord,
): Promise<boolean> {
  if (resume === undefined) return false;
  // Settled by the Run this one resumes, after a Release or a kill.
  if (resume.prStageOwed === true) return true;
  const recorded = resume.handoffHead;
  if (recorded === undefined) return false;

  let moved = true;
  try {
    moved = (await pipeline.workspace.branchHead(branch)) !== recorded;
  } catch (error) {
    pipeline.log?.(
      `#${resume.ticket} could not read the head of ${branch}, so counts it moved: ${(error as Error).message}`,
    );
  }
  if (resume.state === "implemented" && moved) {
    await record.advance({ prStageOwed: true });
    pipeline.log?.(`#${resume.ticket} owes a pr stage · ${branch} moved since its hand-off`);
    return true;
  }
  await record.forgetHandoffHead();
  return false;
}

/**
 * The head a hand-off records, or nothing when it cannot be read, which is
 * logged: the hand-off is what a human is waiting for, and a Ticket that comes
 * back with no head recorded owes no pr Stage, as before the head was kept.
 */
async function headAtHandoff(
  pipeline: Pipeline,
  ticket: number,
  branch: string,
): Promise<string | undefined> {
  try {
    return await pipeline.workspace.branchHead(branch);
  } catch (error) {
    pipeline.log?.(`#${ticket} could not record the head of ${branch}: ${(error as Error).message}`);
    return undefined;
  }
}

/**
 * What the human is told about a branch whose copy here has parted from the
 * one on the remote: which two copies, and the two ways to make them one.
 *
 * One line, as for {@link describeBranchInTheWay}. `checkedOutAt` is the
 * worktree the branch is in, when it is in one, relative to the Target's
 * checkout.
 */
function describeParted(
  branch: string,
  checkedOutAt: string | undefined,
  readyForAgent: string,
): Said {
  const discard =
    checkedOutAt === undefined
      ? `\`git branch -D ${branch}\``
      : `\`git worktree remove ${checkedOutAt} && git branch -D ${branch}\``;
  const said = (host: string, ticket: string): string => {
    const here =
      checkedOutAt === undefined
        ? `the branch ${branch} on this ${host}`
        : `the worktree at ${checkedOutAt}`;
    return (
      `${here} and the branch ${branch} on the remote have parted, each holding commits ` +
      `the other lacks; keep the remote's by throwing this ${host}'s away with ${discard}, ` +
      `or force-push this ${host}'s over it by hand, then relabel the ${ticket} ${readyForAgent}`
    );
  };
  return { comment: said("Host", "Ticket"), line: said("machine", "issue") };
}

/**
 * A worktree as a hand-off names it: relative to the Target's checkout, such
 * as `.worktrees/ticket-<n>`, on every Target whatever its visibility. A
 * comment on a public Target would otherwise publish the Host's home path, and
 * the commands a refusal gives work from the checkout's root as they stand.
 */
function inCheckout(repoRoot: string, path: string): string {
  return relative(repoRoot, path);
}

/**
 * How this Run came by the Ticket, for the one line it logs about it: resumed
 * from a recorded state, taken from the top, or claimed outright. A stranded
 * Ticket with nothing left to resume into is the middle one — it is started
 * again, but the claim it is started under is the one it already had.
 *
 * Only a Ticket resumed past its implement Stage names its branch, the one
 * its state file recorded: anywhere else the branch is still `agent/<n>`, and
 * the line the implement Stage earns names it once it has its name.
 */
function howItWasTaken(resume: TicketState | undefined, stranded: boolean): string {
  if (resume !== undefined) {
    return resume.state === "implemented"
      ? `resumed from ${resume.state} · ${resume.branch}`
      : `resumed from ${resume.state}`;
  }
  return stranded ? "taken from the top, still claimed" : "claimed";
}

/** What the Ticket itself has reached, which is all a resume needs to be told. */
type Reached = Omit<TicketState, "runId" | "updatedAt">;

/** What one write moves that on by. */
type Advance = Partial<
  Pick<
    Reached,
    | "branch"
    | "state"
    | "fixUsed"
    | "addedCriteriaFixUsed"
    | "pullRequest"
    | "title"
    | "body"
    | "problem"
    | "solution"
    | "rebaseFirst"
    | "handoffHead"
    | "prStageOwed"
  >
>;

/**
 * The state file a Ticket keeps, and the one place a Ticket writes it.
 *
 * A Ticket is resumable for as long as its branch carries work worth resuming,
 * so the file is written as part of the claim and rewritten whenever the Ticket
 * reaches something a later Run should not pay for again. The release is one
 * more such write rather than the only one, which is what makes a Run that was
 * killed recoverable too, and the hand-off is another.
 *
 * A write that does not land is logged and nothing more. What the remote holds
 * is then an earlier state of the same Ticket, and resuming from further back
 * costs a Stage rather than being wrong — where failing the Ticket over its
 * bookkeeping would throw away the work the Stages have already done.
 */
class ResumeRecord {
  /** What the Ticket has; the Run and the time are what each write adds to it. */
  private readonly reached: Reached;

  private constructor(
    private readonly pipeline: Pipeline,
    reached: Reached,
  ) {
    this.reached = { ...reached };
  }

  /**
   * Record what the claim is about to make true, and hand back the record that
   * keeps it current.
   *
   * The one write that is allowed to fail the Ticket. It runs before the claim,
   * so a remote that will not take the file costs nothing at all: the Ticket ends
   * at setup with nothing claimed, where carrying on would put a claim on the
   * board that no later Run could ever resume — which is the state this record
   * exists to rule out.
   */
  static async claim(pipeline: Pipeline, reached: Reached): Promise<ResumeRecord> {
    const record = new ResumeRecord(pipeline, reached);
    await pipeline.workspace.writeState(record.file());
    return record;
  }

  /** The state the Ticket has reached, which is where a later Run picks it up. */
  get state(): ReachedState {
    return this.reached.state;
  }

  /** The latest title a Stage answered for the branch, in this Run or an earlier one. */
  get title(): string | undefined {
    return this.reached.title;
  }

  /** The latest body, problem and solution a Stage answered for the branch, in this Run or an earlier one. */
  get prose(): BranchProse {
    return recordedProse(this.reached);
  }

  /** The head the last hand-off recorded, where no pr Stage has answered for the branch since. */
  get handoffHead(): string | undefined {
    return this.reached.handoffHead;
  }

  /**
   * Forget the head the last hand-off recorded, and that a pr Stage is owed:
   * the branch did not move while a human held the Ticket, or the pr Stage has
   * run. Either way the next hand-off records the head afresh.
   */
  async forgetHandoffHead(): Promise<void> {
    delete this.reached.handoffHead;
    delete this.reached.prStageOwed;
    await this.advance({});
  }

  /** The latest title beside the latest body, problem and solution, as a fix Stage is handed them. */
  get answers(): BranchAnswers {
    const { title } = this;
    return { ...(title === undefined ? {} : { title }), ...this.prose };
  }

  /**
   * Record the name the branch is about to be given, before it is given it,
   * and fail where the write does not land.
   *
   * The one write after the claim that is allowed to fail anything, and what
   * it fails is the rename alone: a state file naming `agent/<n>` beside a
   * branch renamed away from it would send the next Run looking for work under
   * a name nothing has, where one naming the new name beside a branch a dying
   * Host never renamed leaves that Host's next Run a branch in the way, which
   * hands the Ticket to a human with the worktree it is in.
   */
  async recordBranch(branch: string): Promise<void> {
    const before = this.reached.branch;
    this.reached.branch = branch;
    try {
      await this.pipeline.workspace.writeState(this.file());
    } catch (error) {
      this.reached.branch = before;
      throw error;
    }
  }

  /**
   * Move the record on, and put it where the next Run will look for it.
   *
   * A write that does not land here is logged and nothing more: what the remote
   * holds is an earlier state of the same Ticket, so resuming from further back
   * costs a Stage rather than being wrong — where failing a Ticket mid-flight
   * over its bookkeeping would throw away the Stages that have already succeeded.
   */
  async advance(reached: Advance): Promise<void> {
    Object.assign(this.reached, reached);
    try {
      await this.pipeline.workspace.writeState(this.file());
    } catch (error) {
      this.pipeline.log?.(
        `#${this.reached.ticket} could not record its state: ${(error as Error).message}`,
      );
    }
  }

  /**
   * The Run, the version and the time belong to the write, not to what the
   * Ticket reached: they say which pipeline left the file, so a Run that cannot
   * read one can still name what wrote it (ADR-0007).
   */
  private file(): TicketState {
    // Written only while it is owed, so a state file says nothing of a rebase
    // nobody has to do.
    // The fix for criteria added since the hand-off likewise, only once spent,
    // and the pr Stage only while it is owed.
    const { rebaseFirst, addedCriteriaFixUsed, prStageOwed, ...reached } = this.reached;
    return {
      ...reached,
      ...(addedCriteriaFixUsed === true ? { addedCriteriaFixUsed } : {}),
      ...(prStageOwed === true ? { prStageOwed } : {}),
      ...(rebaseFirst === true ? { rebaseFirst } : {}),
      runId: this.pipeline.runId,
      version: this.pipeline.version,
      updatedAt: new Date().toISOString(),
    };
  }
}

/**
 * Pass a candidate over, and warn about it once.
 *
 * The warning is a Planning defect a human has to fix, so it is posted at most
 * once per reason: a Run that meets the same issue again — and, for everything
 * but a Spec, the label is still there, so it will — says nothing a second
 * time. An issue that was never offered to the pipeline is refused in silence.
 */
async function passOver(
  pipeline: Pipeline,
  issue: Issue,
  reason: SkipReason,
  /** Where the issue writes its criteria, as the guards read them; empty for a refusal. */
  texts: readonly string[],
): Promise<TicketOutcome> {
  const { tracker, config } = pipeline;

  if (isGuardReason(reason)) {
    if (!hasGuardWarning(issue.comments, reason)) {
      await tracker.comment(issue.number, guardComment(reason, tickedBoxes(texts)));
    }
    // A Spec is not a Ticket and no edit will make it one; the other two are
    // fixable in place, so their candidates keep the label and stay visible.
    if (reason === "spec") {
      await tracker.removeLabel(issue.number, config.labels.readyForAgent);
    }
  }

  pipeline.log?.(`#${issue.number} skipped · ${reason}`);
  return { outcome: "skipped", ticket: issue.number, title: issue.title, reason };
}

/**
 * Start one Stage under the model, effort and wall-clock limit its own config
 * names. Everything a Stage differs in is the prompt, where it runs and
 * where it logs; the settings come from one place so no Stage can quietly skip them.
 *
 * What the Stages are billed to is the Run's too, and what the Stage says it
 * actually ran on is checked here for the same reason: a Stage billed somewhere the Run did not
 * choose is named whichever Stage it was.
 */
async function runStage(
  pipeline: Pipeline,
  stage: StageName,
  request: {
    ticket: number;
    prompt: string;
    cwd: string;
    logDir: string;
    jsonSchema?: unknown;
    resultRequired?: boolean;
  },
): Promise<StageResult> {
  // The Stage's point, and what it is doing, for the live status: nothing until
  // its first call, and nothing again once it has ended, however it ended.
  const { status } = pipeline;
  status?.at(request.ticket, stage);
  const onToolCall =
    status === undefined
      ? undefined
      : (call: ToolCall) => status.doing(request.ticket, describeToolCall(call, request.cwd));
  let result: StageResult;
  try {
    result = await runStageSession(pipeline, stage, request, onToolCall);
  } finally {
    status?.doing(request.ticket, undefined);
  }
  noteBilling(pipeline, request.ticket, stage, result);
  return result;
}

/**
 * {@link runStage}'s session, under the settings its Stage's config names: the
 * runner's own promise, so a Run that draws a live status awaits a Stage as
 * often as one that does not.
 */
function runStageSession(
  pipeline: Pipeline,
  stage: StageName,
  request: { prompt: string; cwd: string; logDir: string; jsonSchema?: unknown; resultRequired?: boolean },
  onToolCall: ((call: ToolCall) => void) | undefined,
): Promise<StageResult> {
  const limits = pipeline.config.stages[stage];
  const { checks, checkTimeoutMinutes } = pipeline.config;
  const cap = bashCapMs(checks, checkTimeoutMinutes);
  // Every code Stage is given the recorder where the config names any Check.
  const recorder: RecorderRequest | undefined =
    cap === undefined || !isCodeStage(stage)
      ? undefined
      : { commands: checks, checkTimeoutMs: checkTimeoutMinutes * 60_000 };
  return pipeline.runner.run({
    stage,
    prompt: request.prompt,
    cwd: request.cwd,
    logDir: request.logDir,
    permissionMode: pipeline.config.permissionMode,
    credential: pipeline.credential,
    pluginDir: pipeline.pluginDir,
    model: limits.model,
    effort: limits.effort,
    maxMinutes: limits.maxMinutes,
    ...(cap === undefined ? {} : { bashTimeoutMs: cap }),
    ...(recorder === undefined ? {} : { recorder }),
    ...(request.jsonSchema === undefined ? {} : { jsonSchema: request.jsonSchema }),
    ...(request.resultRequired === undefined
      ? {}
      : { resultRequired: request.resultRequired }),
    ...(onToolCall === undefined ? {} : { onToolCall }),
  });
}

/**
 * The recorder a code Stage's prompt names, by its absolute path, with the
 * Bash timeout to run it under; nothing where the config names no Check, and
 * so where {@link runStage} gives the Stage no recorder.
 */
function recorderFor(pipeline: Pipeline, logDir: string, stage: CodeStage): CheckRecorder | undefined {
  const { checks, checkTimeoutMinutes } = pipeline.config;
  const cap = bashCapMs(checks, checkTimeoutMinutes);
  if (cap === undefined) return undefined;
  return { path: resolve(recorderPath(logDir, stage)), bashTimeoutMs: cap, checkTimeoutMinutes };
}

/**
 * The Check record a code Stage left, as it was read, and which Stage left
 * it. Kept for the Ticket's last code Stage in this Run only: each code Stage
 * replaces the one before it, with nothing where it left none, and a Run that
 * resumes a Ticket starts with none.
 */
interface LeftRecord {
  stage: CodeStage;
  raw: unknown;
}

/** What a code Stage left of a Check record, where it left one. */
function leftRecord(stage: CodeStage, result: StageResult): LeftRecord | undefined {
  return result.checkRecord === undefined ? undefined : { stage, raw: result.checkRecord };
}

/**
 * Add a Stage to what the Run was billed, and name it in the log now when its
 * `system/init` event reported another `apiKeySource` than the Run's
 * subscription or API key expects; the summary names it again at the end. A Stage that reported none,
 * one that never started, is not named: there is nothing it said to set
 * against the Run's choice. The log line carries no amount: the summary is the
 * only place one is printed.
 */
function noteBilling(
  pipeline: Pipeline,
  ticket: number,
  stage: StageName,
  result: StageResult,
): void {
  const stray = recordStage(pipeline.billing, pipeline.credential, ticket, stage, result);
  if (stray === undefined) return;
  pipeline.log?.(
    `#${ticket} ${stage} ran on apiKeySource ${stray.apiKeySource}, ` +
      `not the ${CREDENTIAL_WORDS[pipeline.credential]} (${expectedKeySource(pipeline.credential)})`,
  );
}

/**
 * Report a Stage the rate limit or an API failure stopped, and raise the
 * Ticket's release.
 *
 * The one place the pause is composed, because the conflict Stage reaches it by
 * another road: the row reads as a pause rather than a cross, and the error
 * carries the state a later Run resumes the Ticket from. Only the implement
 * Stage can leave a Ticket short of `implemented`; every other Stage runs on
 * work that is already on the branch.
 */
async function releasedStage(
  pipeline: Pipeline,
  progress: Progress,
  stage: StageName,
  point: FailurePoint,
  result: StageResult,
  cause: StageReleaseCause,
): Promise<Releasing> {
  await progress.record(
    stageRow(stage, result, `⏸ ${stageFailureCell(result, pipeline.credential)}`),
  );
  return new Releasing(
    point,
    stage === "implement" ? "claimed" : "implemented",
    cause,
    result.limitResetsAt,
  );
}

/**
 * Report a Stage that did not come back, and say what it costs the Ticket.
 *
 * The rate limit and a transient API failure are the Stage failures the Ticket
 * did nothing to earn, so they release the Ticket instead of ending it. Every
 * other failure is the Stage's own, and its caller decides whether the fix
 * budget can buy another.
 */
async function stageDidNotFinish(
  pipeline: Pipeline,
  progress: Progress,
  stage: "implement" | "verify" | "fix",
  result: StageResult,
): Promise<TicketFailure | Releasing> {
  const cause = releaseCause(result);
  if (cause !== undefined) {
    return await releasedStage(pipeline, progress, stage, stage, result, cause);
  }

  await progress.record(
    stageRow(stage, result, `❌ ${stageFailureCell(result, pipeline.credential)}`),
  );
  return new TicketFailure(
    stage,
    describeStageFailure(stage, pipeline.config.stages[stage], result, pipeline.credential),
  );
}

/**
 * Put a Stage's Notes where they belong, before its own outcome is judged.
 *
 * Before, because a Stage that ran out of time still noticed whatever it
 * noticed, and the Ticket it noticed it on has no idea a Run is even happening.
 * Losing the Notes would be a second cost for the same failure.
 */
async function collectNotes(
  pipeline: Pipeline,
  ticket: number,
  stage: NotingStage,
  result: StageResult,
  notes: RoutedNote[],
  /** Where a code Stage's Notes are kept for the verify Stage behind it, whether they reach GitHub or not. */
  written?: WrittenNote[],
): Promise<void> {
  if (written !== undefined && stage !== "verify") {
    written.push(...parseNotes(result.result).map((note) => ({ stage, note })));
  }
  notes.push(
    ...(await routeNotes(
      {
        ...standingNotesLookup(pipeline),
        origin: ticket,
        stage,
        inProgress: pipeline.config.labels.inProgress,
        standing: pipeline.standingNotes,
      },
      result.result,
    )),
  );
}

/**
 * Record the title, the body, the problem and the solution a code Stage
 * answered for the whole branch, each one it answered with something that
 * counts, so they write the pull request and the squash commit and outlive
 * this Run.
 *
 * One that does not count, or one answered blank, costs that answer alone, as
 * a malformed Note costs that Note: the one an earlier Stage answered stands,
 * and for the title, the first commit subject after it.
 */
async function recordAnswers(result: StageResult, record: ResumeRecord): Promise<void> {
  const title = parseTitle(result.result);
  const answered: Advance = {
    ...(title === undefined ? {} : { title }),
    ...parseBranchProse(result.result),
  };
  if (Object.keys(answered).length > 0) await record.advance(answered);
}

/** The body, the problem and the solution a state names, without the keys it holds none for. */
function recordedProse(state: BranchProse): BranchProse {
  const prose: BranchProse = {};
  for (const field of BRANCH_PROSE_FIELDS) {
    const answer = state[field];
    if (answer !== undefined) prose[field] = answer;
  }
  return prose;
}

/** What the Run's standing Notes issue is found — and opened — with. */
function standingNotesLookup(pipeline: Pipeline): StandingNotesLookup {
  return {
    tracker: pipeline.tracker,
    needsTriage: pipeline.config.labels.needsTriage,
    ...(pipeline.log === undefined ? {} : { log: pipeline.log }),
  };
}

/**
 * The standing Notes issue's number for a Stage's prompt, or nothing when none
 * is open yet.
 *
 * Asked before the Stage rather than after it, because what it buys is a Stage
 * that reads what has already been reported before it writes a Note of its own.
 * Nothing is opened for it: an issue is opened when a Note needs one.
 */
async function standingNotesNumber(pipeline: Pipeline): Promise<number | undefined> {
  return await pipeline.standingNotes.current(standingNotesLookup(pipeline));
}

/**
 * How many commits the branch carries that the base branch does not, which is
 * how both code Stages are asked whether they committed anything.
 */
async function commitCount(pipeline: Pipeline, branch: string): Promise<number> {
  const subjects = await pipeline.workspace.commitSubjects(branch, pipeline.baseBranch);
  return subjects.length;
}

/**
 * Push the branch a Stage has just committed on, so the work outlives the Host
 * it was done on and a Run on any Host resumes from it (ADR-0004).
 *
 * A push that does not land is logged and nothing more, as a state write that
 * does not land is: the remote then holds an earlier tip of the same work, and
 * resuming from further back costs a Stage rather than being wrong. The push
 * the pull request needs is a different one, and fails the Ticket where it is.
 */
async function pushCommitted(
  pipeline: Pipeline,
  ticket: number,
  worktree: string,
  branch: string,
): Promise<void> {
  try {
    await pipeline.workspace.push(worktree, branch);
  } catch (error) {
    pipeline.log?.(`#${ticket} could not push ${branch}: ${(error as Error).message}`);
  }
}

/**
 * The failure of a code Stage that finished with no new commit, carrying the
 * reason it gave, if any, for the hand-off to quote. Never one a fix Stage is
 * bought for: the implement Stage's has nothing to grade, and the fix Stage's
 * leaves the branch no better placed for a second session than it was for
 * that one, whether that fix spent the budget or was the one for criteria
 * added since a hand-off, which spends none.
 */
function leftNoCommits(
  stage: "implement" | "fix",
  evidence: string,
  result: StageResult,
): TicketFailure {
  return new TicketFailure(
    stage,
    stageSaid(stage, "left no new commits on the branch"),
    evidence,
    undefined,
    parseNoCommitReason(result.result),
  );
}

/**
 * Where a code Stage's Notes go: the Run's list of those that reached GitHub,
 * and the Ticket's own list of what its code Stages wrote, for verify.
 */
interface CodeStageNotes {
  notes: RoutedNote[];
  written: WrittenNote[];
}

/**
 * What the implement Stage left: the branch's name once it has finished with
 * commits, the branch it was claimed on or the one its slug names, which is
 * what every write after it names; and the failure owed when it left work no
 * commit carries, which the first pass charges to the fix budget.
 */
interface Implemented {
  branch: string;
  uncommitted?: TicketFailure;
  /** The Check record the Stage left, where it left one. */
  checkRecord?: LeftRecord;
}

/** The implement Stage. */
async function implement(
  pipeline: Pipeline,
  issue: Issue,
  worktree: string,
  branch: string,
  logDir: string,
  progress: Progress,
  { notes, written }: CodeStageNotes,
  record: ResumeRecord,
  /** The criteria verify grades, so the Stage builds those and no other checkbox. */
  criteria: readonly ListedCriterion[],
): Promise<Implemented> {
  const stage = pipeline.config.stages.implement;
  const result = await runStage(pipeline, "implement", {
    ticket: issue.number,
    prompt: implementPrompt(
      issue.url,
      pipeline.baseBranch,
      stage.extraPrompt,
      pipeline.selfHosted,
      pipeline.config.checks,
      await standingNotesNumber(pipeline),
      recorderFor(pipeline, logDir, "implement"),
      criteria,
    ),
    cwd: worktree,
    logDir,
    jsonSchema: IMPLEMENT_STAGE_JSON_SCHEMA,
    // The title, the branch, the Notes and the reason for no commit are side
    // channels, not the Stage's product: a session that emitted none of them
    // has implemented the Ticket exactly as it always did.
    resultRequired: false,
  });
  await collectNotes(pipeline, issue.number, "implement", result, notes, written);
  await recordAnswers(result, record);

  const commits = await commitCount(pipeline, branch);
  if (!result.ok) {
    // Pushed whatever became of the Stage, like its Notes: a session that
    // committed and then was stopped by the rate limit or an API failure still
    // committed, and the Host that resumes the Ticket may be another one. Under
    // the name it was claimed on, since only a Stage that finished names it.
    if (commits > 0) await pushCommitted(pipeline, issue.number, worktree, branch);
    throw await stageDidNotFinish(pipeline, progress, "implement", result);
  }

  // An agent that gave up silently leaves a clean branch behind. That is a
  // failure, not something to verify. A resumed Ticket's branch is not clean —
  // it carries what the Stage a Release stopped had committed — so this
  // asks the same question there: is there anything at all to grade. Whether it
  // is enough is the verdict's business, not this guard's. The hand-off quotes
  // why, where the Stage said.
  if (commits === 0) {
    await progress.record(stageRow("implement", result, "❌ no commits"));
    throw leftNoCommits("implement", "", result);
  }

  const named = await nameBranch(pipeline, issue.number, worktree, branch, result, record);
  await pushCommitted(pipeline, issue.number, worktree, named);
  progress.followBranch(named);
  const uncommitted = await uncommittedWork(pipeline, worktree, "implement");
  await progress.record(
    stageRow("implement", result, uncommitted === undefined ? "✅ committed" : UNCOMMITTED_CELL),
  );
  pipeline.log?.(`#${issue.number} implemented · ${named}`);
  const checkRecord = leftRecord("implement", result);
  return {
    branch: named,
    ...(uncommitted === undefined ? {} : { uncommitted }),
    ...(checkRecord === undefined ? {} : { checkRecord }),
  };
}

/**
 * Name the branch from the slug the implement Stage answered, before the
 * branch is first pushed: the state file first, then the branch, so the remote
 * never holds `agent/<n>` for a Ticket that was renamed.
 *
 * The branch keeps its name, and the Run says why, where the slug is out of
 * shape, where the name is taken here or on the remote, where `agent/<n>`
 * already reached the remote, which an implement Stage that did not finish
 * pushed, and where the state file or the rename does not take the new name.
 * Renaming a pushed branch would leave the work under two names, and a taken
 * name is somebody's. An empty slug says nothing, so it keeps the name in
 * silence, and a branch a state file already named something other than
 * `agent/<n>` is past naming: renamed already, or named by an earlier version.
 */
async function nameBranch(
  pipeline: Pipeline,
  ticket: number,
  worktree: string,
  branch: string,
  result: StageResult,
  record: ResumeRecord,
): Promise<string> {
  const { workspace } = pipeline;
  if (branch !== claimBranch(ticket)) return branch;
  const answer = parseBranchSlug(result.result);
  if (answer.kind === "empty") return branch;

  const keep = (why: string): string => {
    pipeline.log?.(`#${ticket} keeps ${branch} · ${why}`);
    return branch;
  };
  if (answer.kind === "out-of-shape") {
    return keep(`the slug \`${answer.answered}\` is out of shape`);
  }

  const named = namedBranch(ticket, answer.slug);
  try {
    if (await workspace.hasRemoteBranch(branch)) return keep(`${branch} is already on the remote`);
    if (await workspace.hasBranch(named)) return keep(`${named} is already on this machine`);
    if (await workspace.hasRemoteBranch(named)) return keep(`${named} is already on the remote`);
  } catch (error) {
    return keep(`asking where ${named} is failed: ${(error as Error).message}`);
  }

  try {
    await record.recordBranch(named);
  } catch (error) {
    return keep(`the state file could not record ${named}: ${(error as Error).message}`);
  }
  try {
    await workspace.renameBranch(worktree, branch, named);
  } catch (error) {
    // Back to the name the branch still has, so the next Run looks for it there.
    await record.advance({ branch });
    return keep(`renaming it to ${named} failed: ${(error as Error).message}`);
  }
  return named;
}

/**
 * Bring a Ticket released over a failing base branch up to the base branch
 * before anything grades it again, so a fix a human has landed there meanwhile
 * reaches the branch. Without it the Ticket would meet the same failure with
 * its budget unspent, and spend it.
 *
 * The pull and the rebase go through the Landing, which is where the base
 * branch is brought up to the remote's and rebased onto (ADR-0005), and out of
 * it again at once: nothing is merged behind them. A conflict goes to the
 * conflict Stage as one at the Landing does, outside it, since the rebase
 * there runs again before the pull request anyway. Left unresolved, the
 * branch would keep the merge-base that fails and be released again by every
 * Run that took it up.
 */
async function rebaseFirst(
  pipeline: Pipeline,
  issue: Issue,
  worktree: string,
  branch: string,
  logDir: string,
  landing: LandingTurn,
  progress: Progress,
): Promise<void> {
  const { workspace, baseBranch } = pipeline;
  await landing.enter(waitingAtLanding(pipeline, issue.number));
  pipeline.status?.at(issue.number, "rebase");
  let rebase: RebaseOutcome;
  try {
    await workspace.pullBase(baseBranch);
    rebase = await workspace.rebase(worktree, baseBranch);
  } finally {
    landing.leave();
  }
  if (!rebase.ok) {
    await resolveConflict(pipeline, issue, worktree, branch, logDir, rebase.conflict, progress);
    return;
  }
  await pushCommitted(pipeline, issue.number, worktree, branch);
  pipeline.log?.(`#${issue.number} rebased onto ${baseBranch} first`);
}

/** The cell of the row behind which a worktree held changes no commit carries. */
const UNCOMMITTED_CELL = "❌ uncommitted work";

/**
 * The failure a worktree holding changes no commit carries earns, naming every
 * path, or nothing when it holds none. The caller writes the row, which is the
 * row of whatever left the changes.
 *
 * Nothing is discarded here: a fix Stage sent in for it decides what belongs
 * to the Ticket, and a hand-off leaves the changes where a human can find them.
 * The summary names no Stage, because a resumed Ticket cannot say which one
 * left them: a fix Stage a Release stopped spent no budget.
 */
async function uncommittedWork(
  pipeline: Pipeline,
  worktree: string,
  point: FailurePoint,
): Promise<TicketFailure | undefined> {
  const paths = await pipeline.workspace.uncommittedPaths(worktree);
  if (paths.length === 0) return undefined;
  return new TicketFailure(
    point,
    "the worktree holds changes no commit carries",
    paths.join("\n"),
    "uncommitted-work",
  );
}

/**
 * The first of `commands` the base branch fails, at the commit the branch at
 * `worktree` inherited from it, or nothing when it passes them all.
 *
 * Nothing, too, when the merge-base could not be graded at all: the Ticket is
 * then charged for the failure as it always was, which costs a fix Stage at
 * worst, where releasing on a guess would leave a Ticket's own defect unmended
 * and stop the Run.
 */
async function inheritedFailure(
  pipeline: Pipeline,
  worktree: string,
  commands: readonly string[],
): Promise<FailingBase | undefined> {
  try {
    const commit = await pipeline.workspace.mergeBase(worktree, pipeline.baseBranch);
    return await pipeline.baseChecks.firstFailing(
      {
        workspace: pipeline.workspace,
        repoRoot: pipeline.repoRoot,
        timeoutMs: pipeline.config.checkTimeoutMinutes * 60_000,
        ...(pipeline.log === undefined ? {} : { log: pipeline.log }),
      },
      commit,
      commands,
    );
  } catch (error) {
    // A remote that cannot be reached is a fault of its own, which releases
    // the Ticket rather than charging it for a failure nobody could grade.
    if (error instanceof OutsideFault) throw error;
    pipeline.log?.(
      `could not run the checks at the merge-base with ${pipeline.baseBranch}: ${(error as Error).message}`,
    );
    return undefined;
  }
}

/**
 * Release the Ticket when the base branch fails one of `commands` too, with the
 * row that says so; return when it does not, for the caller to charge the
 * failure to the Ticket as it always did.
 *
 * Only a Ticket whose pull request CI went red gets here, so the implement
 * Stage's work is always on its branch.
 */
async function releaseIfTheBaseFails(
  pipeline: Pipeline,
  {
    onBranch,
    worktree,
    commands,
    progress,
    durationMs,
  }: {
    /** How the branch failed: CI on its pull request. */
    onBranch: BranchFailure;
    worktree: string;
    commands: readonly string[];
    progress: Progress;
    /** How long the failure took on the branch, which the row reports. */
    durationMs: number;
  },
): Promise<void> {
  const inherited = await inheritedFailure(pipeline, worktree, commands);
  if (inherited === undefined) return;
  await progress.record({
    point: onBranch.point,
    outcome: `⏸ \`${inherited.command}\` fails on the base branch`,
    durationMs,
  });
  throw new Releasing(onBranch.point, "implemented", "failing-base", undefined, {
    ...inherited,
    onBranch,
  });
}

async function verify(
  pipeline: Pipeline,
  issue: Issue,
  worktree: string,
  logDir: string,
  progress: Progress,
  notes: RoutedNote[],
  {
    criteria,
    written,
    unmetBefore,
    ci,
  }: {
    /** The Ticket's criteria, numbered, which the verdict answers by number. */
    criteria: readonly ListedCriterion[];
    /** The Notes this Ticket's code Stages wrote in this Run. */
    written: readonly WrittenNote[];
    /** The unmet criteria, defects and evidence of the verdict a fix Stage was sent in for. */
    unmetBefore: string | undefined;
    /** Whether a workflow can run on the pull request, and the Check record where none can. */
    ci: CiJudgement;
  },
): Promise<Verdict> {
  const stage = pipeline.config.stages.verify;
  const result = await runStage(pipeline, "verify", {
    ticket: issue.number,
    prompt: verifyPrompt(
      issue.url,
      stage.extraPrompt,
      pipeline.selfHosted,
      pipeline.config.checks,
      await standingNotesNumber(pipeline),
      unmetBefore,
      { criteria, written, ci },
    ),
    cwd: worktree,
    logDir,
    jsonSchema: verdictJsonSchema(ci.workflowsCanRun),
  });

  // Before anything else is done with the Stage at all, as the code Stages do
  // it: a session that ran out of time, or came back with a verdict nothing
  // can be made of, still noticed whatever it noticed. The scratch work it
  // noticed it in is about to be discarded, so its Notes are all that is left —
  // and a worktree that will not discard them is no reason to lose them too.
  await collectNotes(pipeline, issue.number, "verify", result, notes);

  // verify is allowed to write throwaway tests; none of them reach the pull
  // request.
  await pipeline.workspace.discardChanges(worktree);

  if (!result.ok) throw await stageDidNotFinish(pipeline, progress, "verify", result);

  let answered: AnsweredVerdict;
  try {
    answered = parseVerdict(result.result);
  } catch (error) {
    await progress.record(stageRow("verify", result, "❌ no verdict"));
    throw new TicketFailure(
      "verify",
      stageSaid("verify", "did not return a usable verdict"),
      (error as Error).message,
    );
  }

  // A verdict that left a listed criterion out, or graded one nobody listed,
  // has not graded this Ticket, whatever it says of the rest: it is no
  // evidence to merge on, and no fix Stage can mend a session's arithmetic.
  const graded = gradeVerdict(answered, criteria);
  if (isMisnumbered(graded)) {
    await progress.record(stageRow("verify", result, "❌ misnumbered"));
    throw new TicketFailure(
      "verify",
      "the verdict's numbers are not the criteria it was given, so it graded nothing to merge on",
      misnumberedEvidence(graded, criteria.length),
    );
  }
  const verdict = graded;

  // The agent's own `pass` is advisory; this is the decision that counts.
  if (!passes(verdict)) {
    const unmet = unmetCriteria(verdict);
    const { defects } = verdict;
    if (unmet.length === 0 && defects.length === 0) {
      await progress.record(stageRow("verify", result, "❌ no evidence"));
      throw new TicketFailure(
        "verify",
        "every criterion came back unverifiable, so there is no evidence to merge on",
        verdict.criteria.map(criterionLine).join("\n"),
      );
    }
    const cell = [
      ...(unmet.length === 0 ? [] : [`${unmet.length} unmet`]),
      ...(defects.length === 0 ? [] : [defectCount(defects.length)]),
    ].join(" · ");
    const summary = [
      ...(unmet.length === 0 ? [] : [`${unmet.length} of ${verdict.criteria.length} criteria unmet`]),
      ...(defects.length === 0 ? [] : [`the branch made ${defectCount(defects.length)}`]),
    ].join(", and ");
    await progress.record(stageRow("verify", result, `❌ ${cell}`));
    throw new UnmetCriteria(
      summary,
      [...unmet.map(criterionLine), ...defects.map(defectLine)].join("\n"),
      unmet.map((criterion) => criterion.number),
    );
  }

  const summary = verifiedSummary(verdict);
  await progress.record(stageRow("verify", result, `✅ ${summary}`));
  pipeline.log?.(`#${issue.number} verified · ${summary}`);
  return verdict;
}

/**
 * A criterion as a hand-off, a fix Stage and the verify behind it read it: its
 * number, its checkbox line as the Ticket writes it, and the verdict's evidence.
 */
function criterionLine(criterion: GradedCriterion): string {
  return `- ${criterion.number}. ${criterion.text} — ${criterion.evidence}`;
}

/** A criterion of a passing verdict as the pr Stage reads it: its line, its status and its evidence. */
function verdictLine(criterion: GradedCriterion): string {
  return `- ${criterion.number}. ${criterion.text} — ${criterion.status}: ${criterion.evidence}`;
}

/** A defect of the branch, beside the criteria in the same evidence. */
function defectLine(defect: Defect): string {
  return `- Defect: ${defect.summary} — ${defect.evidence}`;
}

function defectCount(count: number): string {
  return `${count} ${count === 1 ? "defect" : "defects"}`;
}

/** Which numbers a verdict answered wrong, against the list it was given. */
function misnumberedEvidence({ missing, unlisted, repeated }: Misnumbered, listed: number): string {
  return [
    `The verify Stage was given criteria 1 to ${listed}.`,
    ...(missing.length === 0 ? [] : [`Not answered: ${missing.join(", ")}`]),
    ...(unlisted.length === 0 ? [] : [`Answered but not listed: ${unlisted.join(", ")}`]),
    ...(repeated.length === 0 ? [] : [`Answered more than once: ${repeated.join(", ")}`]),
  ].join("\n");
}

/**
 * What the fix budget buys: a fresh session on the same branch in the same
 * worktree, handed the failure and its evidence and nothing else to do.
 *
 * It drives no plugin skill but the `pr` skill, for a body its fix changes.
 * The implement skill would re-read the Ticket and start over, where what is
 * wanted here is one concrete defect mended.
 *
 * It is handed the body, the problem and the solution answered so far, so a
 * fix that changes what one says revises it for the whole branch rather than
 * describing only itself, and one that does not leaves it standing.
 */
async function fix(
  pipeline: Pipeline,
  issue: Issue,
  worktree: string,
  branch: string,
  logDir: string,
  /** What the fix Stage is told, and the `line` the terminal prints of it. */
  failure: FixFailure & { line: string },
  allowance: FixAllowance,
  progress: Progress,
  { notes, written }: CodeStageNotes,
  record: ResumeRecord,
  /** The criteria verify grades, so the fix builds those and no other checkbox. */
  criteria: readonly ListedCriterion[],
): Promise<Fixed> {
  const stage = pipeline.config.stages.fix;
  pipeline.log?.(`#${issue.number} fixing · ${failure.line}`);

  // Read before the Stage runs, because the implement Stage's work is already
  // on the branch: what this asks afterwards is whether the branch grew, not
  // whether it has anything on it at all.
  const commitsBefore = await commitCount(pipeline, branch);

  const result = await runStage(pipeline, "fix", {
    ticket: issue.number,
    prompt: fixPrompt(
      issue.url,
      failure,
      pipeline.baseBranch,
      stage.extraPrompt,
      pipeline.selfHosted,
      pipeline.config.checks,
      await standingNotesNumber(pipeline),
      record.answers,
      allowance,
      recorderFor(pipeline, logDir, "fix"),
      criteria,
    ),
    cwd: worktree,
    logDir,
    jsonSchema: CODE_STAGE_JSON_SCHEMA,
    resultRequired: false,
  });
  await collectNotes(pipeline, issue.number, "fix", result, notes, written);
  await recordAnswers(result, record);

  // Pushed whatever became of the Stage, as the implement Stage's work is.
  const grew = (await commitCount(pipeline, branch)) > commitsBefore;
  if (grew) await pushCommitted(pipeline, issue.number, worktree, branch);
  if (!result.ok) throw await stageDidNotFinish(pipeline, progress, "fix", result);

  // A session that came back clean mended nothing, whatever it says. Believing
  // it costs the Ticket a whole second pass of the verdict and CI
  // over a branch nobody touched, which can only fail the way it just did — and
  // a progress row claiming the Stage committed. So this ends the Ticket
  // rather than buying another try, whether the Stage spent the fix budget or
  // was the fix for criteria added since a hand-off, which spends none: the
  // branch is no better placed for a second session than it was for this one.
  //
  // A branch that grew is the whole signal, which is not the same as one that
  // changed: a session that squashed the branch shorter, or amended in place,
  // is read here as having committed nothing.
  //
  // The hand-off carries the evidence the Stage was sent in with, and the
  // reason the Stage gave for committing nothing where it gave one. Committing
  // nothing is also how a fix Stage hands back an unmet criterion only a human
  // can settle, and that reason is the one place it says which, and why: the
  // evidence it was sent in with need not ask the question at all.
  if (!grew) {
    await progress.record(stageRow("fix", result, "❌ no commits"));
    throw leftNoCommits("fix", failure.evidence, result);
  }

  // What the Stage left uncommitted is owed to the loop, which throws it before
  // anything grades the branch, so the allowance rule decides what it buys:
  // a Hand-off after the fix budget's Stage, and the budget's own Stage after
  // the fix for criteria added since a hand-off, which spent none of it.
  const uncommitted = await uncommittedWork(pipeline, worktree, "fix");
  await progress.record(
    stageRow("fix", result, uncommitted === undefined ? "✅ committed" : UNCOMMITTED_CELL),
  );
  return { uncommitted, checkRecord: leftRecord("fix", result) };
}

/**
 * What a fix Stage that committed left: the failure owed when it left work no
 * commit carries, and the Check record it left, where it left one.
 */
interface Fixed {
  uncommitted: TicketFailure | undefined;
  checkRecord: LeftRecord | undefined;
}

/** What the pr Stage is given and works in. */
interface RevisionSubject {
  issue: Issue;
  worktree: string;
  branch: string;
  logDir: string;
  /** The verdict the branch just passed, which the Evidence a body gives reads. */
  verdict: Verdict;
  progress: Progress;
  record: ResumeRecord;
}

/** The cell of a pr Stage that left a commit or uncommitted changes behind. */
const LEFT_CHANGES_CELL = "⚠️ left changes";

/**
 * The pr Stage: a fresh session that revises the title, body, problem and
 * solution recorded for a branch a human handed back with commits since its
 * hand-off, which no Stage answered for. Given the recorded answers, the head
 * the hand-off recorded, or nothing where that head is no longer an ancestor
 * of the branch or not in the repository at all, the base branch and the
 * passing verdict; it reads the commits and their diff itself.
 *
 * It commits nothing. Whatever it leaves, a commit or uncommitted changes, is
 * reset to the head it started on, and its answers are dropped, since they may
 * describe what was discarded. One that does not finish leaves the recorded
 * answers standing and the Ticket goes on: a missing answer is no reason for a
 * hand-off. A rate limit, an API failure or the API budget stopping it
 * releases the Ticket as in any Stage, and the Stage stays owed to the Run that
 * resumes it. Otherwise it has run, owed or not, and the recorded head goes.
 */
async function revise(
  pipeline: Pipeline,
  { issue, worktree, branch, logDir, verdict, progress, record }: RevisionSubject,
): Promise<void> {
  const { workspace } = pipeline;
  const stage = pipeline.config.stages.pr;
  const started = await workspace.branchHead(branch);
  if (started === undefined) throw new Error(`the branch ${branch} is not in this repository`);
  const recorded = record.handoffHead;
  const since =
    recorded !== undefined && (await workspace.isAncestor(recorded, branch)) ? recorded : undefined;

  const result = await runStage(pipeline, "pr", {
    ticket: issue.number,
    prompt: prPrompt(
      issue.url,
      pipeline.baseBranch,
      stage.extraPrompt,
      pipeline.selfHosted,
      record.answers,
      since,
      verdict.criteria.map(verdictLine).join("\n"),
    ),
    cwd: worktree,
    logDir,
    jsonSchema: PR_STAGE_JSON_SCHEMA,
  });

  // Before anything else, a Release included: the worktree a resuming Run
  // finds must be the branch verify passed, or it would charge the Ticket's
  // fix budget for what this Stage left.
  // The worktree is asked as well as the branch: a Stage that detached HEAD or
  // switched to another branch and committed there leaves the branch where it
  // was, and the worktree on a commit verify never passed.
  const left =
    (await workspace.branchHead(branch)) !== started ||
    !(await workspace.hasWorktree({ path: worktree, branch })) ||
    (await workspace.uncommittedPaths(worktree)).length > 0;
  if (left) await workspace.resetTo({ path: worktree, branch }, started);

  const cause = releaseCause(result);
  if (cause !== undefined) throw await releasedStage(pipeline, progress, "pr", "pr", result, cause);

  let cell: string;
  if (left) {
    cell = LEFT_CHANGES_CELL;
  } else if (!result.ok) {
    cell = `⚠️ ${stageFailureCell(result, pipeline.credential)}`;
  } else {
    // A blank answer keeps the recorded one, as a fix Stage's does.
    await recordAnswers(result, record);
    cell = "✅ revised";
  }
  await progress.record(stageRow("pr", result, cell));
  await record.forgetHandoffHead();
  pipeline.log?.(`#${issue.number} pr stage · ${cell}`);
}

/**
 * Send one session into the stopped rebase to resolve it.
 *
 * It is not what the fix budget buys and it does not spend it: a conflict is
 * the base branch moving on underneath a branch, not a defect in the branch,
 * and a Ticket that hits one has done nothing wrong yet. The budget covers what
 * is left if this fails.
 *
 * The tree decides whether it worked, not the session's exit status. A Stage
 * that finished the rebase and then ran out of time has done the job; one that
 * came back clean because it quietly abandoned the rebase has not, and only the
 * worktree can tell the difference.
 *
 * A Stage the rate limit or an API failure stopped is read the same way, and
 * only then released: one that had already finished the rebase leaves nothing
 * that needs an agent session, so the Ticket carries on to the pull request and
 * CI. One that finished it and left work no commit carries goes no further:
 * that spends the fix budget, as it does after a code Stage.
 */
async function resolveConflict(
  pipeline: Pipeline,
  issue: Issue,
  worktree: string,
  branch: string,
  logDir: string,
  conflict: string,
  progress: Progress,
): Promise<void> {
  pipeline.log?.(`#${issue.number} resolving a rebase conflict`);

  const failure = await conflictStage(
    pipeline,
    issue,
    worktree,
    branch,
    logDir,
    conflict,
    progress,
  );
  if (failure === undefined) return;

  // Nothing may leave this function with a rebase still in the worktree, least
  // of all the fix Stage the budget may still buy: it has to have a branch to
  // commit on, and the hand-off behind it has to have one it can push.
  await pipeline.workspace.abortRebase(worktree);
  throw failure;
}

/**
 * The Stage, and what is left of the conflict once it has finished: `undefined`
 * when the worktree came back rebased.
 *
 * It returns its failure rather than throwing it so that nothing — not a Stage
 * that fell over, not git itself — can skip the abort its caller owes the
 * worktree.
 */
async function conflictStage(
  pipeline: Pipeline,
  issue: Issue,
  worktree: string,
  branch: string,
  logDir: string,
  conflict: string,
  progress: Progress,
): Promise<TicketFailure | Releasing | undefined> {
  const stage = pipeline.config.stages.conflict;
  try {
    const result = await runStage(pipeline, "conflict", {
      ticket: issue.number,
      prompt: conflictPrompt(
        issue.url,
        conflict,
        pipeline.baseBranch,
        stage.extraPrompt,
        pipeline.selfHosted,
        pipeline.config.checks,
      ),
      cwd: worktree,
      logDir,
    });
    // Back at the rebase once the Stage is done: what is left of it, the check
    // and the push, is the rebase's, not the conflict Stage's.
    pipeline.status?.at(issue.number, "rebase");

    const state = await pipeline.workspace.rebaseState(worktree, pipeline.baseBranch);
    if (state.resolved) {
      // The worktree decides the row, as it decides the outcome: a Stage that
      // ran out of time, or into the rate limit or an API failure, after
      // finishing the rebase did the job it was sent to do.
      const uncommitted = await uncommittedWork(pipeline, worktree, "rebase");
      await progress.record(
        stageRow("conflict", result, uncommitted === undefined ? "✅ rebased" : UNCOMMITTED_CELL),
      );
      // The rebase rewrote the branch, and the resolution is a commit of the
      // Stage's like any other.
      await pushCommitted(pipeline, issue.number, worktree, branch);
      return uncommitted;
    }

    // A rate limit or an API failure left the conflict exactly as it found it:
    // nothing for a fix Stage to mend and nothing to blame the Ticket for. The
    // caller still owes the worktree its abort, so the branch the resumed Run
    // rebases is clean.
    const cause = releaseCause(result);
    if (cause !== undefined) {
      return await releasedStage(pipeline, progress, "conflict", "rebase", result, cause);
    }

    await progress.record(stageRow("conflict", result, "❌ unresolved"));
    return new TicketFailure(
      "rebase",
      result.ok
        ? stageSaid("conflict", `did not finish the rebase onto ${pipeline.baseBranch}`)
        : describeStageFailure("conflict", stage, result, pipeline.credential),
      [conflict, state.unresolved].join("\n\n"),
      "unresolved-conflict",
    );
  } catch (error) {
    // The Stage never ran, or git could not be asked what it left behind.
    // Neither is a defect in the branch, so no fix Stage is offered for it.
    // Nothing read the worktree, so nothing here knows what the Stage left.
    await progress.record({ point: "conflict", outcome: "❌ unknown" });
    return asTicketFailure(error, "rebase");
  }
}

interface PullRequestSubject {
  issue: Issue;
  branch: string;
  worktree: string;
  title: string;
  /** The latest body a Stage answered for the branch, when one has. */
  body: string | undefined;
}

/**
 * Push the branch, then open the pull request or bring the open one up to date.
 *
 * A second pass comes back to a pull request that already exists: the push is
 * what GitHub re-runs its checks on, and the title and body are rewritten
 * from the latest a Stage answered, so a fix Stage's revision is the one a
 * human reads there.
 *
 * One that already exists is also taken out of draft, because a Ticket resumed
 * after a hand-off comes back to the pull request the hand-off drafted and a
 * draft cannot be merged.
 *
 * One the Ticket has not recorded may still be open on its branch: an attempt
 * GitHub failed to answer may have opened it all the same, in this Run or the
 * one released over the failure. It is the Ticket's, and used as one it had
 * recorded, rather than refused a second beside it. Here rather than at the merge: a draft pull request
 * often runs no workflows at all, so the wait for CI below would read it as
 * "no checks" and ask GitHub to merge a draft, which it refuses.
 */
async function publishPullRequest(
  pipeline: Pipeline,
  { issue, branch, worktree, title, body: answered }: PullRequestSubject,
  existing: number | undefined,
): Promise<number> {
  await pipeline.workspace.push(worktree, branch);
  const body = pullRequestBody({
    ticket: issue.number,
    ...(answered === undefined ? {} : { body: answered }),
  });

  existing ??= await openPullRequestOn(pipeline, branch);
  if (existing !== undefined) {
    // Retitled as well, so a title a fix Stage answered after the pull request
    // opened is the one it shows, as it is the subject that lands.
    await pipeline.tracker.updatePullRequestTitle(existing, title);
    await pipeline.tracker.updatePullRequestBody(existing, body);
    await pipeline.tracker.markPullRequestReady(existing);
    return existing;
  }

  const pr = await pipeline.tracker.createPullRequest({
    base: pipeline.baseBranch,
    head: branch,
    title,
    body,
    draft: false,
  });
  return pr.number;
}

/** The open pull request from `branch`, if there is one. */
async function openPullRequestOn(pipeline: Pipeline, branch: string): Promise<number | undefined> {
  const open = await pipeline.tracker.openPullRequests();
  return open.find((pull) => pull.head === branch)?.number;
}

/** The pull request the wait for CI is on, and the worktree its branch is checked out in. */
interface CiSubject {
  worktree: string;
  branch: string;
  pullRequest: number;
}

/**
 * A red, unfinished or conflicting pull request is a failure. One with no
 * checks at all merges: a Target that needs CI before a merge says so with
 * required status checks, and GitHub then refuses the merge. True when CI ran
 * and passed, false when none ran.
 */
async function requireGreenCi(
  pipeline: Pipeline,
  { worktree, branch, pullRequest }: CiSubject,
  progress: Progress,
  landing: LandingTurn,
): Promise<boolean> {
  const startedAt = Date.now();
  const workflowsCanRun = await workflowsCanRunOn(pipeline, worktree, branch);
  const outcome = await pipeline.tracker.waitForCi(
    pullRequest,
    pipeline.config.ciTimeoutMinutes * 60_000,
    { workflowsCanRun },
  );
  // A row is timed unless no CI ran at all.
  const record = (cell: string, timed = true) =>
    progress.record({
      point: "ci",
      outcome: cell,
      ...(timed ? { durationMs: Date.now() - startedAt } : {}),
    });

  switch (outcome.state) {
    case "passed":
      await record("✅ passed");
      return true;
    case "failed": {
      // Out of the Landing first: whether the Ticket is released or sent to a
      // fix Stage, it leaves, and the Checks at the merge-base below take
      // minutes nobody else should wait behind.
      landing.leave();
      // CI's own runs on the base branch cannot say whether it fails there: a
      // workflow that runs only on pull requests leaves a squash commit with
      // none, and a failure the clock brings starts after its last green run.
      // So the merge-base is graded with the Check commands, which the
      // pipeline runs nowhere else.
      await releaseIfTheBaseFails(pipeline, {
        onBranch: { point: "ci", summary: outcome.summary, excerpt: outcome.excerpt },
        worktree,
        commands: pipeline.config.checks,
        progress,
        durationMs: Date.now() - startedAt,
      });
      await record("❌ failed");
      // The names are the line a human reads; the log excerpt is what a fix
      // Stage works from, and it is empty whenever none could be fetched.
      throw new TicketFailure("ci", outcome.summary, outcome.excerpt, "failed-ci");
    }
    case "timed-out":
      await record("❌ timed out");
      throw new TicketFailure(
        "ci",
        `the pull request checks did not finish within ${pipeline.config.ciTimeoutMinutes} minutes`,
      );
    case "conflicting":
      // The Landing keeps the Run's own Tickets from moving the base branch
      // under a pull request, but not a human merging on GitHub meanwhile. A
      // fix Stage has nothing to act on, so no fix kind: a human takes it.
      await record("❌ conflicting");
      throw new TicketFailure(
        "ci",
        `the pull request conflicts with \`${pipeline.baseBranch}\`, so GitHub will neither run its checks nor merge it`,
      );
    case "none":
      // Worth a row of its own: nothing ran the Ticket's code before it
      // merges, and the row says whether a check was ever coming. With none
      // coming there was no wait, so no duration: only the grace waited for a
      // check that never came is one.
      if (workflowsCanRun) await record("⚠️ no checks");
      else await record("⚠️ no workflow runs", false);
      return false;
  }
}

/**
 * What verify is told of the pull request's CI, judged before it starts as the
 * wait for CI judges it: whether a workflow can run on it, and where none can,
 * the Check record the Ticket's last code Stage in this Run left, when it is
 * valid for the branch tip verify grades. A workflow that can run leaves
 * verify's brief as it always was, whatever record there is.
 */
async function judgeCi(
  pipeline: Pipeline,
  worktree: string,
  branch: string,
  left: LeftRecord | undefined,
): Promise<CiJudgement> {
  if (await workflowsCanRunOn(pipeline, worktree, branch)) return { workflowsCanRun: true };
  const record = await givenRecord(pipeline, worktree, left);
  return record === undefined ? { workflowsCanRun: false } : { workflowsCanRun: false, record };
}

/**
 * The Check record as verify is given it, where it holds an exit code of 0
 * for every configured Check and both its readings are a clean worktree at the
 * branch tip's tree; nothing otherwise, and nothing when the tip's tree cannot
 * be read, since a record nothing could hold to the tip is not evidence.
 */
async function givenRecord(
  pipeline: Pipeline,
  worktree: string,
  left: LeftRecord | undefined,
): Promise<GivenCheckRecord | undefined> {
  if (left === undefined) return undefined;
  let tree: string;
  try {
    tree = await pipeline.workspace.headTree(worktree);
  } catch {
    return undefined;
  }
  const { checks } = pipeline.config;
  const valid = validCheckRecord(left.raw, { checks, tree });
  if (valid === undefined) return undefined;
  return {
    stage: left.stage,
    tree,
    checks: valid.checks.filter((run) => checks.includes(run.command)),
  };
}

/**
 * Whether any of the Target's workflows can run on the pull request from
 * `branch`, as the workflow files on the branch say and as GitHub reports
 * which workflows are disabled and whether Actions is on; the "From Ticket to
 * merge" guide's section on the CI wait explains both. Yes when the files
 * cannot be read: being wrong that way costs the grace, and being wrong the
 * other way merges a pull request before its CI registers. A report GitHub
 * does not give, a fault of its own included, rules nothing out, and fails
 * nothing either: the two reads stand apart, so one failing keeps the other.
 */
async function workflowsCanRunOn(pipeline: Pipeline, worktree: string, branch: string): Promise<boolean> {
  const [states, enabled] = await Promise.all([
    pipeline.tracker
      .workflowStates()
      .then((listed) => new Map(listed.map(({ path, state }) => [path, state])))
      .catch(() => undefined),
    pipeline.tracker.actionsEnabled().catch(() => undefined),
  ]);
  try {
    const [workflows, changed] = await Promise.all([
      pipeline.workspace.workflowFiles(worktree),
      pipeline.workspace.changedPaths(worktree, pipeline.baseBranch),
    ]);
    return anyWorkflowCanRun(workflows, { base: pipeline.baseBranch, head: branch, changed }, { states, enabled });
  } catch {
    return true;
  }
}

interface Release {
  issue: Issue;
  user: string;
  branch: string;
  stopped: Releasing;
  /** The Ticket's state file, which the release brings up to date and leaves. */
  record: ResumeRecord;
  /** Whether the fix budget was spent by a failure of the Ticket's own. */
  fixUsed: boolean;
  /** Whether the fix for criteria added since the last hand-off was spent. */
  addedCriteriaFixUsed: boolean;
  /** The progress comment, written once more if its last write failed. */
  progress: Progress;
  notes: RoutedNote[];
}

/**
 * Release the Ticket: undo the claim and leave a state file behind.
 *
 * The opposite of a hand-off, and deliberately quiet. Nothing about the Ticket
 * failed, nobody has to look at it, and the work already on its branch is worth
 * keeping — so the branch and the worktree stay, no comment is posted, no draft
 * pull request is opened, and the Ticket goes back on the Frontier for a Run
 * started after the limit has reset.
 *
 * Never thrown out of: a Release is what stops the Run claiming, and a claim
 * GitHub would not take off — over the very fault that released the Ticket,
 * say — leaves the Ticket claimed, which a later Run resumes as stranded.
 */
async function release(
  pipeline: Pipeline,
  { issue, user, branch, stopped, record, fixUsed, addedCriteriaFixUsed, progress, notes }: Release,
): Promise<TicketOutcome> {
  const { tracker, config } = pipeline;
  const ticket = issue.number;

  // Brought up to date before the claim comes off: a Ticket back on the Frontier
  // whose state is out of date is one the next Run would redo Stages for. One
  // released over a failing base branch is rebased first when it comes back,
  // or it would meet the same failure.
  await record.advance({
    state: stopped.state,
    fixUsed,
    addedCriteriaFixUsed,
    ...(stopped.failingBase === undefined ? {} : { rebaseFirst: true }),
  });
  if (stopped.failingBase !== undefined) {
    await noteFailingBase(pipeline, { issue, branch, failing: stopped.failingBase, notes });
  }

  await progress.settle();

  // The assignee — which is what another Run reads to tell a taken Ticket from
  // a free one — comes off last.
  await undoClaim(pipeline, ticket, user);
  // A fault outside the Ticket names its one line, and its evidence goes under
  // the line, since a Ticket released partway says it nowhere else.
  const fault = stopped.fault;
  pipeline.log?.(
    [
      `#${ticket} released at ${stopped.point} · ${releaseWords(stopped.reason, pipeline.credential)}`,
      ...(fault === undefined ? [] : [fault.line]),
      branch,
    ].join(" · ") + (fault === undefined || fault.evidence === "" ? "" : `\n${fault.evidence}`),
  );

  return {
    outcome: "released",
    ticket,
    title: issue.title,
    branch,
    stage: stopped.point,
    cause: stopped.reason,
    ...(stopped.limitResetsAt === undefined ? {} : { limitResetsAt: stopped.limitResetsAt }),
    ...(stopped.failingBase === undefined
      ? {}
      : {
          failingBase: { commit: stopped.failingBase.commit, command: stopped.failingBase.command },
        }),
    ...(fault === undefined ? {} : { fault: { command: fault.command, line: fault.line } }),
    notes,
  };
}

/**
 * Claim a Ticket on the board.
 *
 * In an order that leaves the Ticket free or stranded wherever a write fails,
 * as one GitHub keeps failing does: `in-progress` with no assignee is still on
 * the Frontier, and an assignee wearing `in-progress` is the claim. An
 * assignee alone would be neither, and no Run would take it up again.
 */
async function writeClaim(pipeline: Pipeline, ticket: number, user: string): Promise<void> {
  const { tracker, config } = pipeline;
  await tracker.addLabel(ticket, config.labels.inProgress);
  await tracker.assign(ticket, user);
  await tracker.removeLabel(ticket, config.labels.readyForAgent);
}

/**
 * Take the claim off a released Ticket, or leave it on whole.
 *
 * In an order that leaves the Ticket claimed or free wherever a write fails:
 * the assignee comes off before `in-progress`, since a Ticket left assigned
 * without it would be neither free for the Frontier nor stranded for the
 * sweep, and no Run would take it up again. One that stays claimed is resumed
 * by the next Run as a Stranded Ticket, and one left wearing only
 * `ready-for-agent` and `in-progress` is taken from the Frontier and resumed
 * from its state, as any released Ticket is.
 *
 * A write that fails stops the rest, and the claim is written back whole, in
 * the claim's own order, so the Ticket stays claimed as the Release asks
 * wherever GitHub lets it. Logged and nothing more, since the Release stands
 * either way.
 */
async function undoClaim(pipeline: Pipeline, ticket: number, user: string): Promise<void> {
  const { tracker, config } = pipeline;
  let touched = false;
  try {
    await tracker.addLabel(ticket, config.labels.readyForAgent);
    touched = true;
    await tracker.unassign(ticket, user);
    await tracker.removeLabel(ticket, config.labels.inProgress);
  } catch (error) {
    pipeline.log?.(
      `#${ticket} stays claimed for the next run to resume, as the claim could not come off: ${(error as Error).message}`,
    );
    if (!touched) return;
    try {
      await writeClaim(pipeline, ticket, user);
    } catch (again) {
      pipeline.log?.(
        `#${ticket} could not be claimed whole again, and is resumed from where the claim stopped: ${(again as Error).message}`,
      );
    }
  }
}

/**
 * The outcome of a Ticket a fault outside it stopped where nothing more could
 * be written about it: before the claim or in it, or in a hand-off that kept
 * the state file and the claim. Free, or still claimed, which a later Run
 * resumes it from as a Stranded Ticket. The Run reports it released all the
 * same, since what the Run does next is what a Release asks of it: claim
 * nothing more.
 */
export function faultOutcome(
  issue: { number: number; title: string },
  branch: string,
  stage: FailurePoint,
  fault: OutsideFault,
  notes: RoutedNote[],
): TicketOutcome {
  return {
    outcome: "released",
    ticket: issue.number,
    title: issue.title,
    branch,
    stage,
    cause: fault.side,
    fault: { command: fault.command, line: fault.line },
    notes,
  };
}

/**
 * Tell triage the base branch fails a Check, once this Run per merge-base
 * commit however many Tickets it releases: the pipeline's own Note, on the
 * standing Notes issue, since the defect is the base branch's and no Ticket's.
 *
 * Logged and nothing more when it cannot be posted, as a Stage's Note is: the
 * Release is what the Ticket is owed, and the next Ticket released over the
 * same commit tries the Note again.
 */
async function noteFailingBase(
  pipeline: Pipeline,
  {
    issue,
    branch,
    failing,
    notes,
  }: {
    issue: Issue;
    branch: string;
    failing: InheritedFailure;
    notes: RoutedNote[];
  },
): Promise<void> {
  const origin = issue.number;
  try {
    const note = await pipeline.baseChecks.noteOnce(failing.commit, async () => {
      const { number, opened } = await pipeline.standingNotes.resolve(
        standingNotesLookup(pipeline),
      );
      await pipeline.tracker.comment(
        number,
        failingBaseNote({
          origin,
          baseBranch: pipeline.baseBranch,
          branch,
          ...failing,
        }),
      );
      pipeline.log?.(`#${origin} noted on #${number} that ${pipeline.baseBranch} fails \`${failing.command}\``);
      return {
        origin,
        stage: "pipeline",
        issue: number,
        opened,
        summary: failingBaseSummary(pipeline.baseBranch, failing.command),
      };
    });
    if (note !== undefined) notes.push(note);
  } catch (error) {
    pipeline.log?.(
      `#${origin} could not note that ${pipeline.baseBranch} fails a check: ${(error as Error).message}`,
    );
  }
}

/** The worktree a hand-off has to hand, which is not always one of this Run's. */
interface HandOffWorktree {
  /** Where the branch is checked out, which is where a human is sent. */
  path: string;
  /**
   * Whether this Run may push out of it: true for a worktree it created or was
   * resumed into, where a Stage of it could have left work. A worktree the
   * pipeline only found the branch checked out in holds a human's work.
   */
  pushable: boolean;
}

interface HandOff {
  issue: Issue;
  user: string;
  branch: string;
  /** Where the work is, absent when the Ticket failed before it had a worktree. */
  worktree?: HandOffWorktree;
  /**
   * Whether the state stays for a later Run to resume from: what the branch
   * carries is the pipeline's, whether or not this Run may push it.
   */
  keepsState: boolean;
  pullRequest: number | undefined;
  failure: TicketFailure;
  /** Whether the Ticket's fix budget had already been spent when this failure came. */
  fixUsed: boolean;
  /** The Ticket's state file, which the hand-off either leaves current or removes. */
  record: ResumeRecord;
  /** The progress comment, written once more if its last write failed. */
  progress: Progress;
  notes: RoutedNote[];
}

/**
 * Hand the Ticket to a human: a draft pull request to review, a comment naming
 * where the work is, and the labels a human filters on. A green Ticket on a
 * Target that merges by hand keeps its pull request ready for review, and gets
 * the comment only when a criterion was unverifiable. The branch, the
 * worktree and the state file stay put, so a human who relabels the Ticket
 * `ready-for-agent` hands it back and the next Run carries on from what it
 * reached. The Stages' command lines, prompts and transcripts go up beside the
 * state, since the Host they were written on may be gone by the time a human
 * looks, unless the Run keeps them off the remote, where they stay on this
 * Host; the comment says where they and the branch are. The draft pull
 * request's body says where they are too, once they are kept: a draft is
 * opened first, because the state records it, and one that was already open
 * is rewritten, since its body is an earlier Run's.
 *
 * A Ticket handed over before its worktree was created has none: nothing was
 * branched, so there is no directory to name and nothing to push a draft pull
 * request out of. Both are left out rather than written as a path that is not
 * there and a push that fails. Nor is a branch with no commit of its own
 * beyond the remote's base branch pushed: GitHub would open no draft pull
 * request for it, and a copy of it on the remote would say the Ticket pushed
 * something it never committed.
 *
 * Where a human is sent and what the pipeline pushes are two different facts. A
 * Ticket refused at setup over a branch still checked out somewhere names that
 * worktree and stops there: the work in it is a human's, and pushing it or
 * opening a pull request that says `Closes #<n>` over it would claim it for
 * this Run.
 *
 * The same fact mostly decides the state file. A worktree this Run may push out
 * of is one a Stage of it worked in, and what it left is the pipeline's to
 * resume; a branch in the way at setup leaves nothing of the pipeline's behind,
 * and a file kept over it would let a later Run resume into a human's work and
 * run an implement Stage over it — which is what refusing at setup exists to
 * prevent. The one worktree this Run may not push out of whose state stays is
 * one parted from the remote branch: both copies are the pipeline's, and
 * pushing either over the other is the choice the human is handed.
 *
 * A fault outside the Ticket that meets one of the hand-off's writes cuts it
 * short where it stands, and the Run claims no more, as over any fault of the
 * kind ({@link cutShort}). Never thrown out of: the Ticket's ending is what
 * the summary reports, whichever it turns out to be.
 */
async function handOff(
  pipeline: Pipeline,
  {
    issue,
    user,
    branch,
    worktree,
    keepsState,
    pullRequest,
    failure,
    fixUsed,
    record,
    progress,
    notes,
  }: HandOff,
): Promise<TicketOutcome> {
  const { tracker, workspace, config } = pipeline;
  const ticket = issue.number;
  await progress.settle();
  // A green Ticket on a Target that merges by hand: its pull request is the
  // one a human reviews and merges, so it stays as published, and nothing
  // failed, so no transcripts are kept.
  const byHand = failure instanceof LeftToHuman ? failure : undefined;

  // Nothing of this Run's is on the branch, so nothing may leave the Ticket
  // looking resumable: the next Run must not implement over what a human holds.
  // Wrapped because the hand-off itself — the draft pull request, the comment,
  // the labels — is what a human is waiting for, and no file is worth losing it
  // over.
  if (!keepsState) {
    try {
      await workspace.removeState(ticket);
    } catch (error) {
      pipeline.log?.(
        `#${ticket} handed off, but clearing its state file failed: ${(error as Error).message}`,
      );
    }
  }

  const draftBody = {
    ticket,
    stage: failure.point,
    failure: failure.summary,
    runId: pipeline.runId,
  };
  // Whether the draft's body is one this hand-off wrote, naming no transcripts.
  // One it only converted still says what its Run said, which is not this.
  let drafted = false;
  // Whether the Ticket still wears its claim, `in-progress` and its assignee,
  // which is what decides how a fault met below is reported.
  let claimed = true;
  try {
    if (byHand !== undefined) {
      // Nothing to do: ready for review, its title and body as publishing wrote them.
    } else if (pullRequest !== undefined) {
      await tracker.convertPullRequestToDraft(pullRequest);
    } else if (worktree?.pushable === true && (await hasOwnCommits(pipeline, ticket, branch))) {
      // A draft pull request is worth trying for, but never worth losing the
      // relabel over, unless GitHub or the remote is failing on its own side:
      // then the relabel would meet the same fault, so the hand-off stops here.
      try {
        await workspace.push(worktree.path, branch);
        const pr = await tracker.createPullRequest({
          base: pipeline.baseBranch,
          head: branch,
          // A human can still merge the draft, and its squash commit takes this
          // title, so it is the one a Stage answered for the branch where there is
          // one. Without it, the Ticket title rather than a commit subject: the
          // pipeline merges nothing here, so it derives nothing for a merge.
          title: record.title ?? issue.title,
          body: draftPullRequestBody(draftBody),
          draft: true,
        });
        pullRequest = pr.number;
        drafted = true;
      } catch (error) {
        if (error instanceof OutsideFault) throw error;
        pipeline.log?.(`#${ticket} could not open a draft pull request: ${(error as Error).message}`);
      }
    }

    if (keepsState) {
      // Written after the draft pull request, because that pull request is part of
      // what a resuming Run must not open a second one beside.
      //
      // The fix budget goes back unspent: the Ticket only comes back through a
      // human's hands, and whatever they did to it is what the fresh budget is
      // for. Nothing is lost by it — the hand-off comment says the budget was
      // spent, and the claim only marks that comment as history.
      //
      // The branch's head goes with it, so the Run that takes the Ticket back
      // can tell whether a human committed while they held it, unless the file
      // already holds a head no pr Stage has answered for since: the commits
      // after that one are still undescribed. Whether the Stage is owed is
      // that Run's to settle again.
      const head = record.handoffHead ?? (await headAtHandoff(pipeline, ticket, branch));
      await record.advance({
        fixUsed: false,
        addedCriteriaFixUsed: false,
        prStageOwed: false,
        ...(head === undefined ? {} : { handoffHead: head }),
        ...(pullRequest === undefined ? {} : { pullRequest }),
      });
    }
    // Only beside a state that stays, because on the remote they go when it
    // does, and after it, so the state they sit beside is the one a resuming Run
    // reads. A hand-off that leaves no state ran no Stage, so it has none anyway.
    const transcripts =
      keepsState && byHand === undefined ? await keepTranscripts(pipeline, ticket) : undefined;
    // A draft this hand-off opened went up before anything was kept, and one it
    // converted still carries an earlier body, so either learns where only now.
    if (byHand === undefined && pullRequest !== undefined && !(drafted && transcripts === undefined)) {
      try {
        await tracker.updatePullRequestBody(
          pullRequest,
          draftPullRequestBody({
            ...draftBody,
            ...(transcripts === undefined ? {} : { transcripts }),
          }),
        );
      } catch (error) {
        pipeline.log?.(
          `#${ticket} could not rewrite the body of PR #${pullRequest}: ${(error as Error).message}`,
        );
      }
    }
    const onRemote = await branchOnRemote(pipeline, ticket, branch);
    const shownWorktree =
      worktree === undefined ? undefined : inCheckout(pipeline.repoRoot, worktree.path);

    // A green Ticket whose every criterion was met gets no comment at all:
    // nothing in one would be news beside its label, its progress comment and
    // its pull request (`mergeByHandComment`).
    const comment =
      byHand !== undefined && pullRequest !== undefined
        ? mergeByHandComment({
            branch,
            onRemote,
            ...(shownWorktree === undefined ? {} : { worktree: shownWorktree }),
            pullRequest,
            verdict: byHand.verdict,
          })
        : handoffComment({
            stage: failure.point,
            failure: failure.summary,
            branch,
            onRemote,
            ...(shownWorktree === undefined ? {} : { worktree: shownWorktree }),
            ...(transcripts === undefined ? {} : { transcripts }),
            evidence: failure.evidence,
            ...(failure.reason === undefined ? {} : { reason: failure.reason }),
            fixUsed,
            ...(pullRequest === undefined ? {} : { pullRequest }),
          });
    if (comment !== undefined) await tracker.comment(ticket, comment);
    await tracker.removeLabel(ticket, config.labels.inProgress);
    claimed = false;
    await tracker.addLabel(ticket, config.labels.readyForHuman);
    await tracker.unassign(ticket, user);
  } catch (error) {
    if (!(error instanceof OutsideFault)) throw error;
    return cutShort(pipeline, {
      issue,
      branch,
      failure,
      pullRequest,
      notes,
      fault: error,
      resumable: keepsState && claimed,
    });
  }
  pipeline.log?.(`#${ticket} handed off at ${failure.point} · ${failure.line}`);

  return {
    outcome: "handed-off",
    ticket,
    title: issue.title,
    branch,
    stage: failure.point,
    failure: failure.line,
    notes,
    ...(pullRequest === undefined ? {} : { pullRequest }),
  };
}

/**
 * Whether the branch a hand-off would push has a commit of its own, counted
 * against the remote's base branch. One with none has nothing to push and
 * nothing GitHub would open a draft pull request for, so the hand-off leaves
 * the remote as it is: a copy already there stays, and none is made.
 *
 * A fault outside the Ticket is thrown, cutting the hand-off short as one
 * during the push would. Any other failure to ask answers yes, so the
 * hand-off tries the push and the draft as it would have without asking.
 */
async function hasOwnCommits(pipeline: Pipeline, ticket: number, branch: string): Promise<boolean> {
  try {
    return (await commitCount(pipeline, branch)) > 0;
  } catch (error) {
    if (error instanceof OutsideFault) throw error;
    pipeline.log?.(
      `#${ticket} could not count the commits of ${branch}, so the hand-off pushes it anyway: ${(error as Error).message}`,
    );
    return true;
  }
}

/**
 * The ending of a hand-off a fault outside the Ticket cut short.
 *
 * Reported released only where the next Run picks the Ticket up by itself: the
 * hand-off kept the state file and the Ticket still wears its claim, so it is
 * resumed as a Stranded Ticket. Anywhere else nothing sweeps it: one whose
 * state file went before the writes, or one left assigned once `in-progress`
 * came off, waits for a human, so it is reported handed off, with the fault
 * beside the failure it was being handed off for. Either way the Run claims
 * no more, as over any fault of the kind.
 */
function cutShort(
  pipeline: Pipeline,
  {
    issue,
    branch,
    failure,
    pullRequest,
    notes,
    fault,
    resumable,
  }: {
    issue: Issue;
    branch: string;
    failure: TicketFailure;
    pullRequest: number | undefined;
    notes: RoutedNote[];
    fault: OutsideFault;
    resumable: boolean;
  },
): TicketOutcome {
  const ticket = issue.number;
  if (resumable) {
    pipeline.log?.(`#${ticket} could not be handed off at ${failure.point} · ${fault.message}`);
    return faultOutcome(issue, branch, failure.point, fault, notes);
  }
  pipeline.log?.(
    `#${ticket} handed off at ${failure.point}, but the hand-off was cut short · ${fault.message}`,
  );
  return {
    outcome: "handed-off",
    ticket,
    title: issue.title,
    branch,
    stage: failure.point,
    failure: failure.line,
    ...(pullRequest === undefined ? {} : { pullRequest }),
    fault: { side: fault.side, command: fault.command, line: fault.line },
    notes,
  };
}

/**
 * Keep the transcripts of the Stages this Run ran for a handed-off Ticket where
 * the Run keeps them, and say where: on the remote, where a human can still
 * read them once this Host is gone, or off it, on this Host, for a Run whose
 * Target would publish them (ADR-0004).
 *
 * Nothing when the Run wrote none for the Ticket, and nothing when keeping
 * them fails, the failure logged: the hand-off is what a human is waiting for,
 * and the transcripts are still on this Host for as long as it lasts.
 */
async function keepTranscripts(
  pipeline: Pipeline,
  ticket: number,
): Promise<TranscriptsPlace | undefined> {
  const { transcriptHome, workspace, runId } = pipeline;
  try {
    if (transcriptHome === "remote") {
      const kept = await workspace.keepTranscripts(ticket, runId);
      return kept === undefined ? undefined : { on: "remote", ...kept };
    }
    const path = await workspace.transcriptsOnHost(ticket, runId);
    if (path === undefined) return undefined;
    return transcriptHome === "cloud" ? { on: "cloud" } : { on: "workstation", path };
  } catch (error) {
    pipeline.log?.(
      `#${ticket} handed off, but keeping its transcripts failed: ${(error as Error).message}`,
    );
    return undefined;
  }
}

/**
 * Whether the remote has the branch, for a hand-off comment that says so only
 * when it does. A remote that cannot be asked counts as no: saying less than
 * is so sends nobody looking for a branch that is not there.
 */
async function branchOnRemote(pipeline: Pipeline, ticket: number, branch: string): Promise<boolean> {
  try {
    return await pipeline.workspace.hasRemoteBranch(branch);
  } catch (error) {
    pipeline.log?.(`#${ticket} could not ask the remote for ${branch}: ${(error as Error).message}`);
    return false;
  }
}

/**
 * One Stage's row, with the context and wall-clock the runner reported.
 *
 * A Stage the runner could not put a context figure on gets none rather than a
 * zero: nothing ran is not the same as nothing was needed.
 */
function stageRow(
  stage: ProgressPoint,
  result: StageResult,
  outcome: string,
): ProgressRow {
  return {
    point: stage,
    outcome,
    ...(result.context === undefined ? {} : { context: result.context }),
    durationMs: result.durationMs,
  };
}

/** The limits a Stage was given, which are half of what its failure means. */
interface StageLimits {
  maxMinutes: number;
}

/**
 * Why a Stage did not finish, said twice: the words a hand-off comment reads in
 * and the two the progress table has room for. Kept in one entry per failure so
 * a new one cannot be given a sentence and left without a cell.
 */
const STAGE_FAILURES: Record<
  StageFailure,
  { cell: string; sentence: (limits: StageLimits) => string }
> = {
  "rate-limited": {
    cell: "rate limited",
    // The cell is all any path reads today: a rate-limited Stage releases the
    // Ticket rather than ending it, so no hand-off comment is written about one.
    // The sentence is kept true rather than dropped, because the table is one
    // entry per failure and the next path to need it must not have to invent it.
    sentence: () => "hit the subscription rate limit",
  },
  // Released like the rate limit, so its sentence is kept for the same reason.
  "api-error": {
    cell: "API failure",
    sentence: () => "was stopped by an API failure the CLI had given up retrying",
  },
  // And so is this one.
  "out-of-budget": {
    cell: "out of API budget",
    sentence: () => "ran out of API budget: the key's credit or its workspace's spend limit",
  },
  "timed-out": {
    cell: "timed out",
    sentence: (limits) => `ran past its ${limits.maxMinutes} minute limit`,
  },
  "nonzero-exit": { cell: "exited non-zero", sentence: () => "exited non-zero" },
  "invalid-result": {
    cell: "invalid result",
    sentence: () => "returned output its schema rejected",
  },
};

/** A Stage that came back without saying why gets the one word that is true. */
const UNEXPLAINED = { cell: "failed", sentence: () => "failed" } as const;

/**
 * The rate limit of an `--api-key` Run, which is the API's own rather than the
 * subscription's, and is named so wherever the subscription's would be.
 */
const API_RATE_LIMIT = { cell: "API rate limited", sentence: () => "hit the API rate limit" } as const;

function stageFailure(result: StageResult, credential: Credential) {
  if (result.failure === "rate-limited" && credential === "api-key") return API_RATE_LIMIT;
  return result.failure ? STAGE_FAILURES[result.failure] : UNEXPLAINED;
}

function describeStageFailure(
  stage: string,
  limits: StageLimits,
  result: StageResult,
  credential: Credential,
): Said {
  return stageSaid(stage, stageFailure(result, credential).sentence(limits));
}

/**
 * What a Stage did, said of it by name: `the verify Stage …` on GitHub and
 * `the verify stage …` in the terminal.
 */
function stageSaid(stage: string, did: string): Said {
  return { comment: `the ${stage} Stage ${did}`, line: `the ${stage} stage ${did}` };
}

/** The same failure, short enough for a table cell. */
function stageFailureCell(result: StageResult, credential: Credential): string {
  return stageFailure(result, credential).cell;
}
