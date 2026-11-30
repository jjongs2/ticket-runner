/**
 * What a Run and `init` say when something around them is from another version,
 * and the one thing neither ever does about it.
 *
 * Two questions, both answered in one line and neither ever a refusal
 * (ADR-0007): is a newer version published than the one running, and is the
 * Target's conventions document from another version than the one reading it.
 * Nothing here is a gate. A pipeline that refused to work while a newer version
 * existed would strand a Target on the night its maintainer was asleep, and
 * Target readiness already says what a Target is refused over: the document's
 * absence or a missing version stamp, never what it says or which version.
 *
 * A number against a number, always. A development checkout runs a commit past
 * the version it reports, so comparing anything finer would call every checkout
 * stale the moment its version was cut.
 */

import { join } from "node:path";
import { CONVENTIONS_PATH, conventionsMark } from "./conventions.js";
import type { Tracker } from "./ports/tracker.js";
import { readTargetFile } from "./readiness.js";
import { isHigher, tagNumber, versionNumber } from "./version-number.js";

/**
 * How any copy is upgraded, whatever repository it asks about: every version
 * is on npm before it has a GitHub Release (ADR-0007).
 */
export const UPGRADE_COMMAND = "npm install -g ticket-runner";

export interface StalenessQuestion {
  tracker: Tracker;
  /** The version this copy is, as the CLI resolved it once and handed it down. */
  version: string;
  /**
   * The pipeline's own repository, as `owner/name`. Undefined where the package
   * names none, which asks nothing of the tracker at all: the lookup has no
   * repository to be about, and a Run is owed silence rather than a guess.
   */
  repository?: string | undefined;
}

/**
 * One line naming the version that is out and the version running, and nothing
 * at all where this copy is the latest, is ahead of it, or could not ask.
 *
 * What has been published as a GitHub Release is the question rather than the
 * highest tag, because a tag a workflow has not finished publishing is not a
 * version anybody can install yet. The tag workflow makes the GitHub Release
 * only once npm has the version, so the answer names one the upgrade finds.
 */
export async function newerVersionLine({
  tracker,
  version,
  repository,
}: StalenessQuestion): Promise<string | undefined> {
  const own = versionNumber(version);
  if (own === undefined || repository === undefined) return undefined;

  const latest = await publishedVersionTag(tracker, repository);
  const published = latest === undefined ? undefined : tagNumber(latest);
  if (published === undefined || !isHigher(published, own)) return undefined;

  return `A newer version is out: ${published}, and this is ${own} — upgrade with \`${UPGRADE_COMMAND}\`.`;
}

/**
 * Asking, where asking is possible, and nothing where it is not.
 *
 * The port answers with nothing when it could not reach GitHub, and this
 * catches what it could not answer at all — a `gh` that is not installed, a
 * tracker that threw. Both are the same answer here, because the one thing this
 * may not do is stop a Run.
 */
async function publishedVersionTag(
  tracker: Tracker,
  repository: string,
): Promise<string | undefined> {
  try {
    return await tracker.latestVersionTag(repository);
  } catch {
    return undefined;
  }
}

/**
 * The one warning a Run prints about the conventions document in `repoRoot`,
 * and nothing where the document is this version's own.
 *
 * Worded for whichever side is behind, because only one of them can be put
 * right from here: a document an older pipeline left is `init`'s to rewrite,
 * and a document a newer one left is the install's to catch up with. A copy
 * carrying no mark at all is not this function's: readiness refuses it before a
 * Run gets this far.
 */
export function conventionsWarning(repoRoot: string, version: string): string | undefined {
  const own = versionNumber(version);
  if (own === undefined) return undefined;

  const document = readTargetFile(join(repoRoot, CONVENTIONS_PATH));
  const mark = conventionsMark(document);
  if (mark === undefined || mark === own) return undefined;

  const subject = `This repository's \`${CONVENTIONS_PATH}\``;
  if (isHigher(mark, own)) {
    return `${subject} was left by ${mark}, and this run is ${own} — upgrade \`ticket-runner\`.`;
  }
  return `${subject} was left by ${mark}, and this run is ${own} — run \`ticket-runner init\` here to bring it up to date.`;
}
