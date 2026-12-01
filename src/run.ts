import { claimBranch } from "./branch.js";
import { selectFrontier } from "./frontier.js";
import { type Refusal, isGuardReason, skipReason } from "./guards.js";
import type { RoutedNote } from "./notes.js";
import { type Pipeline, type TicketOutcome, faultOutcome, processTicket } from "./orchestrator.js";
import { type FaultSide, OutsideFault } from "./outside-fault.js";
import { StopSignal, stopLine } from "./stop.js";
import { holdsClaim, strandedTickets } from "./stranded.js";
import { releaseWords } from "./templates.js";
import { startTimer } from "./timer.js";

/**
 * How long a free Lane waits, after the Run last listed the Frontier, before it
 * looks at the Frontier again while another Lane is busy. Fixed: nothing in the
 * Target's config or on the command line sets it, and nothing turns it off.
 */
export const POLL_MS = 5 * 60_000;

/**
 * What a Run has to show for itself: every Ticket it took, in the order they
 * ended, and why it stopped taking them.
 *
 * The order is completion rather than claim because Lanes run side by side: two
 * Tickets claimed in the same breath finish whenever their own Stages let them,
 * and the summary reads as the night happened rather than as it was planned.
 */
export interface RunResult {
  outcomes: TicketOutcome[];
  stop: RunStop;
}

/**
 * Why a Run ended.
 *
 * A Run that drained the Frontier carries what was left held back; one a
 * Release stopped carries no candidates, because it ended before it could say
 * one was held back all Run, and the rate limit carries when it resets, where a
 * Stage was told, a failing base branch the Check it fails and where, and a
 * fault of GitHub's or the remote's the command and what it printed; one
 * a human stopped carries the moment it was asked and what it still had in
 * hand. That is why this is a choice rather than a flag beside
 * the list: the stops do not report the same things.
 */
export type RunStop =
  | {
      reason: "frontier";
      /**
       * Candidates still held back by an open blocker when the Run ended: of
       * a narrowed Run, only the ones it was given, whatever blocks them.
       */
      blocked: number[];
    }
  | {
      reason: "rate-limited";
      /** When the limit resets, ISO-8601, absent where no Stage was told. */
      resetsAt?: string;
    }
  | { reason: "api-error" }
  | { reason: "out-of-budget" }
  | {
      reason: "failing-base";
      baseBranch: string;
      /** The merge-base the Check failed at, in full. */
      commit: string;
      /** The Check command it failed. */
      command: string;
    }
  | {
      /** GitHub, or the git remote, failing on its own side. */
      reason: FaultSide;
      /** The command that failed, on one line. */
      command: string;
      /** The failure's one line, which the last line gives after the cause's words. */
      line: string;
    }
  | {
      reason: "stopped";
      /** When the Stop reached the Run, ISO-8601. */
      at: string;
      /** The Tickets its Lanes were holding at that moment, ascending. */
      busy: number[];
    };

/**
 * Drain the Frontier through the Lanes the Target's config gives the Run.
 *
 * Every free Lane is filled at once, and a Lane is filled again the moment the
 * Ticket in it ends — merged, handed off or released. The Frontier is recomputed
 * at every refill rather than snapshotted, so a merge that closes a blocker puts
 * the Ticket it unblocked into the same Run, and a Ticket another Lane is still
 * working is still an open blocker. Those edges are the whole of what keeps two
 * Tickets apart: no heuristic here decides which are safe together.
 *
 * A Ticket can also join the Frontier with no Lane ending — a human labels it
 * `ready-for-agent`, or closes its last blocker outside the Run — so while one
 * Lane is free and another busy, the Run looks at the Frontier again
 * {@link POLL_MS} after it last listed it, whatever listed it, and takes what
 * a refill would. A Run with nothing busy has nothing to wait for and ends, as
 * before: it never waits for new Tickets. A look that cannot list is logged
 * and tried again next time, since nothing about the Run depended on it; a
 * refill that cannot list still ends the Run's claiming.
 *
 * A Ticket that fails is handed off and the Lane moves on: one bad Ticket must
 * not cost the rest of the night.
 *
 * A Release stops the Run filling Lanes and nothing more. Nothing was wrong with
 * the Ticket — the subscription or the API key ran out of room, or the API
 * failed on its own side after the CLI had given up retrying it — so the next
 * one would be stopped the same way, and claiming it would spend a claim, a
 * worktree and a doomed Stage to learn what the first one already said. The Lanes still busy finish
 * what they hold, and the Run reports what stopped it once the last of them
 * comes back. It does not wait for the limit to reset: a human or an Operator
 * starts the next Run, and the summary says when the limit resets. A hand-off
 * that GitHub or the remote cut short stops it the same way, for the same
 * reason, though its Ticket is reported handed off.
 *
 * A Stop is the same shape with a different reason: a human asked for no more
 * Tickets rather than the subscription, so the Lanes busy at that moment finish
 * what they hold and the Run takes nothing else — not off the Frontier and not
 * off the Stranded Tickets, which is what makes a stopped Run leave none of its
 * own behind where a killed one leaves all of them (ADR-0006).
 *
 * Before any of that, the Tickets a Run that never came back left claimed are
 * resumed. They are not on the Frontier and never will be — the claim they still
 * wear is what keeps them off it — so this sweep is the only thing that ever
 * picks them up again, and a free Lane takes one before it takes anything the
 * Frontier is offering.
 *
 * A Run given `tickets` is that Run narrowed to them, and nothing else about it
 * changes: the sweep and every refill see only those Tickets, and every other
 * one, stranded or on the Frontier, is left as it was for the next Run. One of
 * them the Run never met — nobody's to take, or no issue at all — is reported
 * as skipped once the Lanes are back, so none of them drops out of the summary.
 * Once each of them has been in a Lane, nothing else can join the Run, so it
 * lists the Frontier no more, neither at a refill nor on the look.
 */
export async function processRun(
  pipeline: Pipeline,
  stopping: StopSignal = new StopSignal(),
  tickets?: readonly number[],
): Promise<RunResult> {
  const { tracker, config, status } = pipeline;
  const named = tickets === undefined ? undefined : new Set(tickets);

  const outcomes: TicketOutcome[] = [];
  // Every Ticket this Run has taken. A Ticket normally leaves the candidate
  // list by being closed or relabelled; this is what stops a Run offering one
  // to a second Lane, whether because that write did not land or because the
  // claim of the Lane holding it has not reached GitHub yet.
  const taken = new Set<number>();
  // The Lanes with a Ticket in them, by Ticket number. A Lane takes itself out
  // of here as its Ticket ends rather than where the Run waits, so a fill pass
  // that several Lanes came back during sees every one of them free.
  const busy = new Map<number, Promise<void>>();
  // What the last Frontier this Run computed held back, which is what a Run
  // that drained the Frontier reports. Replaced at every listing: a candidate a
  // Lane unblocked on the way is not one the Run was still held up by.
  let blocked: number[] = [];
  // Why this Run stopped, which is also what it reports. Set by whichever of
  // the Release and the Stop came first: a Stop that arrives after a Release
  // asked for what was already happening, and a Release afterwards stopped
  // nothing that was not stopped already. Only a later API budget or rate
  // limit overwrites it, and only where `outranks` says so. Undefined is a Run still taking
  // Tickets, which is why it doubles as the guard at every refill.
  let runStop: RunStop | undefined;
  // A Frontier the tracker refused to list, kept until the Lanes still busy are
  // back. A Run must not walk away from a Ticket mid-Stage to report that `gh`
  // went down, so the error waits for them and is thrown where a Run with one
  // Lane threw it: out of the Run, with nothing else left running.
  let listing: unknown;
  // How many Lanes have ended, and how many had when the last pass listed the
  // Frontier, which tells a refill a Lane's ending brought from a look the
  // clock brought: a listing that fails is the Run's to throw only in the
  // first. -1 until the first pass, which is a refill too.
  let ended = 0;
  let endedAtLastPass = -1;

  // Registered before the sweep, because a Stop that arrives during it is a Run
  // that claims nothing at all: the Lanes are empty, so there is nothing to
  // finish and nothing to report but the request itself.
  stopping.watch(({ at }) => {
    const held = [...busy.keys()].sort((first, second) => first - second);
    pipeline.log?.(stopLine(held));
    runStop ??= { reason: "stopped", at, busy: held };
    status?.takingNoMore(runStop.reason === "stopped");
  });

  // Taken off the front as Lanes free, so the sweep is a queue rather than a
  // pass of its own: a stranded Ticket and a Frontier Ticket can be in two
  // Lanes at once, and neither waits for the other's kind to run out.
  const stranded = await strandedTickets({
    tracker,
    workspace: pipeline.workspace,
    inProgress: config.labels.inProgress,
    ...(named === undefined ? {} : { only: named }),
    ...(pipeline.log === undefined ? {} : { log: pipeline.log }),
  });

  /** Whether the Run has a Lane to put a Ticket in right now. */
  function laneFree(): boolean {
    return busy.size < config.lanes;
  }

  /**
   * Put a Ticket in a Lane, and record what came back when it ends.
   *
   * The line about the Run stopping is logged by the Release that stopped it,
   * or by the hand-off a fault outside the Ticket cut short, and by no other,
   * even where a later Release outranks it on the last line. The Ticket's own
   * release is already logged where it happened; this says the Run
   * goes no further, so a transcript shows the Frontier was left alone rather
   * than found empty, and a Release into a Run that an earlier Release or a
   * Stop had stopped already claims to have stopped nothing. It leads with the
   * Ticket's number all the same: a transcript of interleaved Lanes must not
   * lose the line that explains why one Lane was the last to be filled.
   */
  function fillLane(ticket: Taken): void {
    taken.add(ticket.number);
    status?.took(ticket.number);
    if (allNamedTaken()) status?.lookingNoMore();
    busy.set(
      ticket.number,
      take(pipeline, ticket).then((outcome) => {
        busy.delete(ticket.number);
        status?.ended(ticket.number);
        ended += 1;
        outcomes.push(outcome);
        if (outcome.outcome === "handed-off" && outcome.fault !== undefined) {
          // A hand-off the fault cut short stops the Run as a Release over it
          // would, and outranks nothing that stopped it first.
          if (runStop !== undefined) return;
          const { side, command, line } = outcome.fault;
          runStop = { reason: side, command, line };
          status?.takingNoMore(false);
          pipeline.log?.(
            `#${outcome.ticket} stopped the run · ${releaseWords(side, pipeline.credential)}`,
          );
          return;
        }
        if (outcome.outcome !== "released") return;
        if (runStop === undefined) {
          runStop = releaseStop(outcome, pipeline.baseBranch);
          status?.takingNoMore(false);
          pipeline.log?.(
            `#${outcome.ticket} stopped the run · ${releaseWords(outcome.cause, pipeline.credential)}`,
          );
        } else if (outranks(outcome, runStop)) {
          runStop = releaseStop(outcome, pipeline.baseBranch);
        }
      }),
    );
  }

  /**
   * Whether this is a narrowed Run each of whose named Tickets has been in a
   * Lane, whatever it ended as there. Nothing else can join it, so it lists the
   * Frontier no more: every listing would filter everything out. While one has
   * not, whatever keeps it out may be mended by a human mid-Run, so the Run
   * looks as any Run does.
   */
  function allNamedTaken(): boolean {
    return named !== undefined && [...named].every((ticket) => taken.has(ticket));
  }

  /** Fill every free Lane: the stranded Tickets first, the Frontier second. */
  async function fillLanes(): Promise<void> {
    while (laneFree()) {
      const resumable = stranded.shift();
      if (resumable === undefined) break;
      fillLane(resumable);
    }
    // Asked for only when a Lane is still free, so a Run whose Lanes are full of
    // stranded Tickets spends no call on a Frontier it could not take from, and
    // only while the Run has something left to take from it.
    if (!laneFree() || allNamedTaken()) return;

    const candidates = await tracker.listCandidates(config.labels.readyForAgent);
    const selection = selectFrontier(
      named === undefined ? candidates : candidates.filter(({ number }) => named.has(number)),
    );
    blocked = selection.blocked.map((candidate) => candidate.number);
    // Asked again after the listing, because a Lane that came back while it was
    // in flight may have been released, and a Stop may have arrived: the Run
    // fills no Lane after either, and this selection is one it already had no
    // business taking from.
    if (runStop !== undefined) return;

    for (const candidate of selection.frontier) {
      if (!laneFree()) break;
      if (taken.has(candidate.number)) continue;
      fillLane({
        number: candidate.number,
        title: candidate.title,
        branch: claimBranch(candidate.number),
      });
    }
  }

  /**
   * Whether a free Lane should look at the Frontier again before a busy one
   * ends. Only after a pass that listed it, which every pass that leaves a Lane
   * free while the Run is still taking Tickets did: so the wait counts from
   * that listing. Never once a narrowed Run has taken each of its Tickets.
   */
  function polling(): boolean {
    return (
      runStop === undefined &&
      listing === undefined &&
      busy.size > 0 &&
      laneFree() &&
      !allNamedTaken()
    );
  }

  /** Wait for a Lane to end, or for the time to look at the Frontier again. */
  async function nextPass(): Promise<void> {
    const ending = Promise.race(busy.values());
    if (!polling()) return await ending;
    const poll = (pipeline.startTimer ?? startTimer)(POLL_MS);
    status?.nextLook(POLL_MS);
    try {
      await Promise.race([ending, poll.elapsed]);
    } finally {
      poll.cancel();
      status?.nextLook(undefined);
    }
  }

  for (;;) {
    if (runStop === undefined && listing === undefined) {
      const endedBefore = ended;
      const looking = endedBefore === endedAtLastPass;
      try {
        await fillLanes();
        endedAtLastPass = ended;
      } catch (error) {
        if (!looking) {
          listing = error;
          status?.takingNoMore(false);
        } else {
          pipeline.log?.(pollFailure(error));
          // A Lane that ended while the look was listing is still owed its
          // refill, which runs now, and only that one's failure is the Run's.
          if (ended !== endedBefore) continue;
        }
      }
    }
    // Never while a Lane is busy, whatever the Frontier had to offer: that Lane
    // may be about to close the blocker the rest of the Frontier is waiting on.
    if (busy.size === 0) break;
    await nextPass();
  }

  if (listing !== undefined) throw listing;
  const stop = runStop ?? { reason: "frontier", blocked };
  if (named !== undefined) {
    const stillBlocked = stop.reason === "frontier" ? stop.blocked : [];
    for (const ticket of named) {
      if (taken.has(ticket) || stillBlocked.includes(ticket)) continue;
      const skipped = await neverMet(pipeline, ticket);
      if (skipped !== undefined) outcomes.push(skipped);
    }
  }
  return { outcomes, stop };
}

/** The one line a look at the Frontier that could not list it earns. */
function pollFailure(error: unknown): string {
  const minutes = POLL_MS / 60_000;
  return `listing the ready issues failed, trying again in ${minutes} minutes · ${(error as Error).message}`;
}

/**
 * The stop a Release puts on the Run: what released it, when a limit resets,
 * which Check the base branch fails, and what GitHub or the remote failed.
 */
function releaseStop(
  outcome: Extract<TicketOutcome, { outcome: "released" }>,
  baseBranch: string,
): RunStop {
  if (outcome.cause === "api-error") return { reason: "api-error" };
  if (outcome.cause === "out-of-budget") return { reason: "out-of-budget" };
  if ((outcome.cause === "github" || outcome.cause === "remote") && outcome.fault !== undefined) {
    return { reason: outcome.cause, ...outcome.fault };
  }
  if (outcome.failingBase !== undefined) {
    return { reason: "failing-base", baseBranch, ...outcome.failingBase };
  }
  return {
    reason: "rate-limited",
    ...(outcome.limitResetsAt === undefined ? {} : { resetsAt: outcome.limitResetsAt }),
  };
}

/**
 * Whether a Ticket released after `stop` puts its own stop in its place.
 *
 * An API key out of budget outranks the rate limit and an API failure, since
 * it alone needs the human to act: no wait mends it, only the Console. The
 * rate limit outranks an API failure, which says nothing of when the next Run
 * can start, and a limit nobody was told the end of is outranked by one a
 * Stage was told. A failing base branch and a Stop stay whatever comes after
 * them, and so does an API budget, a limit already told when it resets, and a
 * fault of GitHub's or the remote's.
 */
function outranks(
  outcome: Extract<TicketOutcome, { outcome: "released" }>,
  stop: RunStop,
): boolean {
  switch (outcome.cause) {
    case "out-of-budget":
      return stop.reason === "rate-limited" || stop.reason === "api-error";
    case "rate-limited":
      return (
        stop.reason === "api-error" ||
        (stop.reason === "rate-limited" && stop.resetsAt === undefined)
      );
    default:
      return false;
  }
}

/**
 * A Ticket a narrowed Run was given and never met, as the row that says why.
 *
 * Neither source offered it, so it is nobody's to take — somebody else holds
 * it, it was never offered or has closed — or it is no issue at all. It is
 * asked about only now, when the Run is over, and passed over in silence: a
 * warning is for a Planning defect, and a Ticket a guard could have refused was
 * on the Frontier, where the guard already had its say.
 *
 * Nothing comes back for one the Run could still have taken, which a Stop or a
 * Release kept it from, or for one the tracker would not answer about: the Run
 * has no reason to give for either, and the last line says why it stopped.
 */
async function neverMet(pipeline: Pipeline, ticket: number): Promise<Skipped | undefined> {
  let skipped: Skipped | undefined;
  try {
    skipped = await nobodysToTake(pipeline, ticket);
  } catch (error) {
    pipeline.log?.(`#${ticket} was never met, and reading it failed: ${(error as Error).message}`);
    return undefined;
  }
  if (skipped !== undefined) pipeline.log?.(`#${ticket} skipped · ${skipped.reason}`);
  return skipped;
}

/** The row a Ticket passed over earns. */
type Skipped = Extract<TicketOutcome, { outcome: "skipped" }>;

/** `ticket` skipped for why it is nobody's to take, or nothing where it is somebody's. */
async function nobodysToTake(pipeline: Pipeline, ticket: number): Promise<Skipped | undefined> {
  const { tracker, workspace, config } = pipeline;
  const skipped = (reason: Refusal, title?: string): Skipped => ({
    outcome: "skipped",
    ticket,
    ...(title === undefined ? {} : { title }),
    reason,
  });

  const kind = await tracker.numberKind(ticket);
  if (kind === "nothing") return skipped("no-issue");
  if (kind === "pull-request") return skipped("pull-request");

  const issue = await tracker.getIssue(ticket);
  // A closed issue is offered to nobody, whatever labels it kept.
  if (issue.closed) return skipped("not-ready", issue.title);
  // Read as the Run's own guards read it, so a Stranded Ticket the Run never
  // got to is not reported as somebody else's.
  const stranded =
    (await workspace.readState(ticket)) !== undefined &&
    holdsClaim(issue, await tracker.currentUser(), config.labels.inProgress);
  const reason = skipReason(issue, config.labels.readyForAgent, stranded);
  if (reason === undefined || isGuardReason(reason)) return undefined;
  return skipped(reason, issue.title);
}

/**
 * One Ticket, and never an exception.
 *
 * {@link processTicket} hands off everything it can, but its claim and its own
 * hand-off writes are outside that net: a tracker that goes down mid-Ticket
 * would otherwise take the whole Run with it. The Ticket is reported as handed
 * off — which, without the label, is what a human will find on the board.
 *
 * Unless GitHub or the remote failed on its own side, before the claim or in
 * it: that is a fault outside the Ticket, reported released so the Run claims
 * no more, and the Ticket is left as far as the claim got, for the next Run.
 */
async function take(pipeline: Pipeline, ticket: Taken): Promise<TicketOutcome> {
  // Handed to the Ticket rather than read off its outcome, because there is no
  // outcome on this path: a Note already on GitHub has to reach the summary
  // whether or not the Ticket that made it came back.
  const notes: RoutedNote[] = [];
  try {
    return await processTicket(pipeline, ticket.number, notes);
  } catch (error) {
    if (error instanceof OutsideFault) {
      pipeline.log?.(`#${ticket.number} stopped at setup · ${error.message}`);
      return faultOutcome(
        { number: ticket.number, title: ticket.title },
        ticket.branch,
        "setup",
        error,
        notes,
      );
    }
    const failure = (error as Error).message;
    pipeline.log?.(`#${ticket.number} failed outside the hand-off path: ${failure}`);
    return {
      outcome: "handed-off",
      ticket: ticket.number,
      title: ticket.title,
      branch: ticket.branch,
      stage: "setup",
      failure,
      notes,
    };
  }
}

/**
 * One Ticket a Run is about to take, named well enough to report on it when
 * nothing comes back.
 *
 * The branch is carried rather than derived, because the two ways a Run reaches
 * a Ticket know it differently: a candidate off the Frontier is claimed on
 * `agent/<n>`, and a stranded Ticket has the branch its state file names —
 * which is where the work actually is, whatever its implement Stage named it.
 */
interface Taken {
  number: number;
  title: string;
  branch: string;
}
