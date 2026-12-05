/**
 * The version plumbing of this repository, as its two workflows call it.
 *
 * `.github/workflows/ci.yml` runs `check` on every pull request and
 * `.github/workflows/version-tag.yml` runs `notes` on the push that cuts a
 * version. All this does is read — two package files, the tags, the changelog
 * — and hand what it read to the pure functions in `src/version-pr.ts`, which
 * is where the judgement is and where the tests are. Nothing here is published:
 * `scripts/` is outside the package's `files`, so an installed pipeline carries
 * none of it.
 *
 * `mark` is the one command a human runs rather than a workflow, and the one
 * that writes: this repository is a Target of its own pipeline, so the copy of
 * the conventions document checked in here bears the version that wrote it, and
 * raising the number leaves that copy a version behind until it is rewritten
 * (ADR-0007).
 *
 * `span`, `findings` and `specs` are what `/release-pr` runs to draft a release
 * PR, each given the last version's tag, and hand what they read to
 * `src/version-span.ts`. They ask GitHub only through `gh api` on REST paths,
 * because a cloud Host refuses GraphQL, which `gh issue` and `gh pr` use
 * (ADR-0008).
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { CONVENTIONS_PATH, conventionsDoc } from "../src/conventions.js";
import { headBranch, versionNotes, versionPrRefusals } from "../src/version-pr.js";
import {
  closedInSpan,
  issuesFromRest,
  issuesNoCommitCloses,
  pagesWithoutKoreanCopy,
  type SpanIssue,
  specRows,
  specsToRead,
} from "../src/version-span.js";

/** The branch a pull request is judged against; the workflow passes it. */
const BASE_REF = process.env.BASE_REF ?? "main";

const [command, lastTag] = process.argv.slice(2);
switch (command) {
  case "notes":
    printNotes();
    break;
  case "check":
    printRefusals();
    break;
  case "mark":
    markConventionsDoc();
    break;
  case "span":
    printSpan(spanSince(lastTag));
    break;
  case "findings":
    printFindings(spanSince(lastTag));
    break;
  case "specs":
    printSpecs(spanSince(lastTag));
    break;
  default:
    fail(
      `Usage: version.ts notes|check|mark, or span|findings|specs <last tag> (given \`${command ?? ""}\`)`,
    );
}

/**
 * Rewrite this repository's own copy of the conventions document with the
 * number this checkout now carries, which is what `init` would write here.
 */
function markConventionsDoc(): void {
  const number = thisNumber();
  writeFileSync(CONVENTIONS_PATH, conventionsDoc(number));
  console.log(`\`${CONVENTIONS_PATH}\` is marked \`${number}\`.`);
}

/**
 * Every reason this pull request may not merge, one per line, and exit code 1
 * with any — which is how the check fails the pull request. The head branch is
 * the one GitHub Actions sets on a pull request, `GITHUB_HEAD_REF`.
 */
function printRefusals(): void {
  const head = headBranch(process.env);
  if ("unknown" in head) fail(head.unknown);
  const number = thisNumber();
  const refusals = versionPrRefusals({
    headBranch: head.headBranch,
    number,
    baseNumber: packageNumber(baseFile("package.json")),
    lockNumber: lockNumber(number),
    tags: git(["tag", "--list"]).split("\n").filter(Boolean),
    changelog: thisChangelog(),
  });
  if (refusals.length === 0) {
    console.log(`\`${number}\` may merge.`);
    return;
  }
  for (const refusal of refusals) console.error(refusal);
  process.exitCode = 1;
}

/**
 * The release notes this checkout's number has, and nothing at all where the
 * changelog has no section for it: the tag workflow reads empty output as its
 * cue to publish GitHub's generated notes instead.
 */
function printNotes(): void {
  const notes = versionNotes(thisChangelog(), thisNumber());
  if (notes !== undefined) console.log(notes);
}

/**
 * The span a release PR is drafted from: what landed on the base branch since
 * `tag`, the last version's tag, and the second that tag's commit was made.
 */
interface Span {
  tag: string;
  /** The second since the epoch the tag's commit was made, which the span starts after. */
  cutSecond: number;
  /** The commits that landed since, as git reads a range. */
  range: string;
}

/** The span since the tag a command was given, which it needs to be told. */
function spanSince(tag: string | undefined): Span {
  if (tag === undefined || tag === "") {
    fail("Name the last version's tag: `version.ts span|findings|specs <tag>`.");
  }
  let cutSecond: number;
  try {
    cutSecond = Number(git(["log", "-1", "--format=%ct", tag, "--"]));
  } catch {
    fail(`\`${tag}\` is not a tag here; fetch the tags first.`);
  }
  return { tag, cutSecond, range: `${tag}..origin/${BASE_REF}` };
}

/**
 * Every commit subject that landed in the span, then every issue that closed
 * in it with how it closed: what the notes are drafted from.
 */
function printSpan(span: Span): void {
  const subjects = git(["log", "--format=%s", span.range]).split("\n").filter(Boolean);
  const issues = closedInSpan(span.cutSecond, closedSince(span.cutSecond));
  printCut(span);
  console.log(`Commits that landed (${subjects.length}):`);
  for (const subject of subjects) console.log(`- ${subject}`);
  console.log("");
  console.log(`Issues closed (${issues.length}):`);
  for (const issue of issues) {
    console.log(`- #${issue.number} ${issue.stateReason ?? "closed"} ${issue.closedAt} ${issue.title}`);
  }
}

/**
 * What no tool keeps in step, checked over the span as `docs/process/PROCESS.md`
 * asks of every cut: the issues closed as completed that no landed commit
 * closes, and the English pages changed without their Korean copy. Each is a
 * finding to put in front of the maintainer, not a refusal.
 */
function printFindings(span: Span): void {
  const issues = closedInSpan(span.cutSecond, closedSince(span.cutSecond));
  const messages = git(["log", "--format=%B%x00", span.range]).split("\0");
  const pages = ["--", "README.md", "README.ko.md", "wiki/en", "wiki/ko"];
  const changed = git(["diff", "--name-only", span.range, ...pages]).split("\n");
  const unclosed = issuesNoCommitCloses(issues, messages);
  const untranslated = pagesWithoutKoreanCopy(changed.filter(Boolean));
  printCut(span);
  console.log("Issues closed as completed that no landed commit closes:");
  for (const issue of unclosed) console.log(`- #${issue.number} ${issue.title}`);
  if (unclosed.length === 0) console.log("- none");
  console.log("");
  console.log("English pages changed without their Korean copy:");
  for (const path of untranslated) console.log(`- ${path}`);
  if (untranslated.length === 0) console.log("- none");
  // How much each page changed, for the copy that changed too little to be a
  // translation of what its source did, which no list of names can show.
  const stat = execFileSync("git", ["diff", "--stat", span.range, ...pages], {
    encoding: "utf8",
  }).trimEnd();
  if (stat !== "") {
    console.log("");
    console.log("Pages changed, in both languages:");
    console.log(stat);
  }
}

/**
 * The table the number is proposed beside: each Spec that closed in the span
 * or has a Ticket that closed in it, and how many of its Tickets closed in the
 * span, before it, and not yet.
 */
function printSpecs(span: Span): void {
  const specs = specsToRead(closedSince(span.cutSecond)).map((number) => {
    const [spec] = issuesFromRest([restGet(`repos/{owner}/{repo}/issues/${number}`)]);
    const tickets = issuesFromRest(restList(`repos/{owner}/{repo}/issues/${number}/sub_issues`));
    return { number, closedAt: spec?.closedAt ?? null, tickets };
  });
  printCut(span);
  console.log("| Spec | Closed | Tickets in the span | Before it | Not yet |");
  console.log("|---|---|---|---|---|");
  for (const row of specRows(span.cutSecond, specs)) {
    console.log(`| #${row.spec} | ${row.closed} | ${row.inSpan} | ${row.before} | ${row.notYet} |`);
  }
}

/**
 * Every issue closed and updated since the cut. REST filters by when an issue
 * was last updated, not when it closed, so this is more than the span: an issue
 * closing after the cut updated it then, and the span is cut from this list by
 * `src/version-span.ts`.
 */
function closedSince(cutSecond: number): SpanIssue[] {
  return issuesFromRest(
    restList("repos/{owner}/{repo}/issues", ["state=closed", `since=${isoSecond(cutSecond)}`]),
  );
}

/** The line each command that reads GitHub opens with: which span it read. */
function printCut(span: Span): void {
  console.log(`Since ${span.tag}, cut ${isoSecond(span.cutSecond)}`);
  console.log("");
}

/** A second since the epoch as GitHub writes a time: `2026-12-01T10:00:00Z`. */
function isoSecond(second: number): string {
  return new Date(second * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Every page of a REST list, each entry one line as `--jq` prints it.
 * `--method GET` is spelled out because fields would otherwise make it a POST.
 */
function restList(path: string, fields: string[] = []): unknown[] {
  const args = ["api", "--paginate", "--method", "GET", path, "-F", "per_page=100"];
  for (const field of fields) args.push("-f", field);
  return gh([...args, "--jq", ".[]"])
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as unknown);
}

/** One REST object. */
function restGet(path: string): unknown {
  return JSON.parse(gh(["api", path])) as unknown;
}

/**
 * What `gh` answered. Only `gh api` on REST paths comes through here: a cloud
 * Host refuses GraphQL, which `gh issue` and `gh pr` go through (ADR-0008). A
 * call that fails stops the command, since a span read in part would miscount.
 */
function gh(args: string[]): string {
  try {
    return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  } catch {
    return fail(`\`gh ${args.join(" ")}\` failed.`);
  }
}

/** The number this checkout carries, which every command here is about. */
function thisNumber(): string {
  return packageNumber(read("package.json"));
}

/** The changelog this checkout carries, empty where it has none. */
function thisChangelog(): string {
  return readIfPresent("CHANGELOG.md") ?? "";
}

/** The `version` of a `package.json`, whichever revision it was read from. */
function packageNumber(text: string): string {
  const number: unknown = JSON.parse(text).version;
  if (typeof number !== "string" || number === "") fail("`package.json` carries no `version`.");
  return number;
}

/**
 * What the lock file says this package is. npm keeps the number in two places,
 * so the one reported is whichever disagrees with `package.json`: a lock file
 * half raised is as wrong as one not raised at all.
 */
function lockNumber(number: string): string {
  const lock = JSON.parse(read("package-lock.json"));
  const numbers = [lock.version, lock.packages?.[""]?.version].filter(
    (found: unknown): found is string => typeof found === "string",
  );
  if (numbers.length === 0) fail("`package-lock.json` carries no number.");
  return numbers.find((found) => found !== number) ?? number;
}

/** A file of this checkout, which every command needs to exist. */
function read(path: string): string {
  const text = readIfPresent(path);
  if (text === undefined) fail(`This checkout has no \`${path}\`.`);
  return text;
}

/** A file of this checkout, or undefined where it has none. */
function readIfPresent(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * A file as the base branch has it, under either name a checkout gives that
 * branch. A read that fails is reported rather than guessed at, because a check
 * that judged a pull request against a number it invented would refuse every
 * pull request in the repository.
 */
function baseFile(path: string): string {
  for (const branch of [`origin/${BASE_REF}`, BASE_REF]) {
    try {
      return git(["show", `${branch}:${path}`]);
    } catch {
      continue;
    }
  }
  return fail(`\`${path}\` could not be read on \`${BASE_REF}\`.`);
}

/** What git said, trimmed. Throws where git failed. */
function git(args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

/** Say what went wrong and stop: nothing here judges on a guess. */
function fail(reason: string): never {
  console.error(reason);
  process.exit(2);
}
