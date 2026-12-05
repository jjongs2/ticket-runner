/**
 * Whose checkboxes are Acceptance Criteria.
 *
 * On a public Target anyone can comment, and a checkbox is read by its shape
 * alone, so without this a stranger's `- [ ]` would widen a `ready-for-agent`
 * Ticket that a Run then implements, grades and merges. A checkbox counts only
 * when the body it is in was written by someone with write access to the
 * Target, or the comment it is in was posted by one.
 *
 * Trust is asked of GitHub only where criteria are read — at the claim, and at
 * the tick after the merge — and is decided here rather than in the adapter,
 * which only reports the permission GitHub answers.
 */

import type { Author, Issue, Tracker } from "./ports/tracker.js";

/**
 * The permissions the collaborator-permission endpoint answers that trust an
 * author with criteria. `maintain` reads as `write` there, and `triage` as
 * `read`, so these two are the whole of write access.
 */
const WRITE_ACCESS: ReadonlySet<string> = new Set(["admin", "write"]);

/**
 * Every place `issue` writes its criteria — its body, then each comment in
 * order — with a place whose author is not trusted read as empty.
 *
 * Empty rather than left out, so the places line up with the issue's own
 * body and comments: an untrusted checkbox lists no criterion and takes no
 * number, the trusted ones keep the numbers they would have without it, and a
 * caller writing a tick back knows which comment each text is.
 *
 * The Run's own `runLogin` is trusted without asking, whatever kind of account it
 * is; any other Bot, or a place with no user, is untrusted without asking.
 * Every other distinct login is asked once. A lookup that fails other than
 * with GitHub's 404 throws, as a failed read of the issue would, rather than
 * reading the author as untrusted.
 */
export async function criteriaTexts(
  tracker: Tracker,
  issue: Issue,
  runLogin: string,
): Promise<string[]> {
  const places = [{ author: issue.author, body: issue.body }, ...issue.comments];
  const trusted = await trustedLogins(
    tracker,
    places.map((place) => place.author),
    runLogin,
  );
  return places.map(({ author, body }) =>
    author !== undefined && trusted.has(author.login) ? body : "",
  );
}

/** The logins among `authors` trusted with criteria, each asked of GitHub at most once. */
async function trustedLogins(
  tracker: Tracker,
  authors: readonly (Author | undefined)[],
  runLogin: string,
): Promise<ReadonlySet<string>> {
  const trusted = new Set<string>([runLogin]);
  const asked = new Set<string>([runLogin]);
  for (const author of authors) {
    if (author === undefined || author.bot || asked.has(author.login)) continue;
    asked.add(author.login);
    const permission = await tracker.permission(author.login);
    if (permission !== undefined && WRITE_ACCESS.has(permission)) trusted.add(author.login);
  }
  return trusted;
}
