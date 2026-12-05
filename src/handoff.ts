/**
 * The hand-off comments a Ticket is already carrying when it is claimed.
 *
 * A hand-off is current for exactly as long as a human holds the Ticket. Once
 * the Ticket is relabelled and a Run takes it again, the comment still reads as
 * the last word on it — and on a Ticket that then merges it is the last thing
 * on a closed issue, because the progress comment is edited in place above it
 * and the merge writes nothing below. So the claim marks every hand-off comment
 * on the Ticket as history on its way past.
 *
 * Marked, not removed: the failure, the location and the evidence are worth
 * reading afterwards, and an edit notifies nobody, which is what makes this
 * cheap enough to do to every one of them. `docs/templates/handoff-comment.md`
 * is the source of truth for the shape.
 */

import { listCriteria } from "./acceptance-criteria.js";
import type { IssueComment, Tracker } from "./ports/tracker.js";
import { HANDOFF_MARKER, findMarkedComments, handoffTakenComment } from "./templates.js";

/**
 * Every hand-off comment the Ticket is still carrying as current, each with the
 * body that would mark it as history.
 *
 * One question, asked twice: it is what the claim edits, and it is also what
 * says a human has been holding the Ticket since the last Run put it down —
 * except a human holding one handed off with no comment, a green Ticket on a
 * Target that merges by hand whose every criterion was met, which nothing here
 * tells apart from a released one.
 */
function unmarkedHandoffs(
  comments: IssueComment[],
): { comment: IssueComment; marked: string }[] {
  return findMarkedComments(comments, HANDOFF_MARKER).flatMap((comment) => {
    const marked = handoffTakenComment(comment.body);
    return marked === undefined ? [] : [{ comment, marked }];
  });
}

/**
 * Whether a human has been holding the Ticket since the last Run put it down,
 * as far as a hand-off comment says so: one handed off with no comment reads
 * `false`.
 *
 * Asked of the comments as they were when the Ticket was claimed, so the Run
 * marking them now still sees the hand-off it is answering.
 */
export function carriesCurrentHandoff(comments: IssueComment[]): boolean {
  return unmarkedHandoffs(comments).length > 0;
}

export interface HandoffOptions {
  tracker: Tracker;
  ticket: number;
  /** The Ticket's comments as they were when it was claimed. */
  comments: IssueComment[];
  log?: (line: string) => void;
}

/**
 * Mark every hand-off comment on a Ticket as history, the Ticket having just
 * been taken again.
 *
 * Nothing here throws. This is a courtesy to whoever reads the Ticket next, not
 * part of how it is decided, and a Ticket must not be handed off or ended
 * because GitHub would not take an edit. A comment already marked costs no
 * tracker call, so claiming a Ticket twice does not stack the line; one the
 * tracker gave no id for cannot be edited at all and is passed over, exactly as
 * the progress comment treats one.
 */
export async function markHandoffsTaken({
  tracker,
  ticket,
  comments,
  log,
}: HandoffOptions): Promise<void> {
  for (const { comment, marked } of unmarkedHandoffs(comments)) {
    if (comment.id === undefined) continue;

    try {
      await tracker.updateComment(comment.id, marked);
    } catch (error) {
      log?.(
        `#${ticket} could not mark a hand-off comment as history: ${(error as Error).message}`,
      );
    }
  }
}

/**
 * The numbers of the Acceptance Criteria a comment posted after the Ticket's
 * last hand-off comment lists, as {@link listCriteria} numbers them over
 * `texts`: empty on a Ticket never handed off with a comment.
 *
 * `texts` are the body and then each of `comments`, as
 * {@link import("./trusted-criteria.js").criteriaTexts} reads them, so only
 * trusted criteria are counted, on either side of the hand-off comment, and
 * only a hand-off comment a trusted author posted is one: anyone can post a
 * comment wearing the marker.
 *
 * A human handing a Ticket back often adds criteria in a decision comment
 * first, and the first verify then grades criteria no Stage has worked on yet.
 * Only a comment's place below the hand-off comment tells when it was added: a
 * criterion edited into the body, or into an earlier comment, is not told
 * apart from one that was always there. The hand-off comment counted is the
 * last one whether or not a claim has marked it as history since, so a Run
 * resuming after a Release reads the same numbers the Run it resumes read.
 */
export function criteriaAddedSinceHandoff(
  comments: IssueComment[],
  texts: readonly string[],
): ReadonlySet<number> {
  // The body is the first text, so each comment is one place further on.
  const trusted = comments.filter((comment, index) => texts[index + 1] === comment.body);
  const last = findMarkedComments(trusted, HANDOFF_MARKER).at(-1);
  if (last === undefined) return new Set();
  const handedOffAt = comments.indexOf(last) + 1;
  const before = listCriteria(texts.slice(0, handedOffAt + 1));
  const all = listCriteria(texts);
  return new Set(all.slice(before.length).map((criterion) => criterion.number));
}
