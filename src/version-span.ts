/**
 * What a release PR is drafted from: the span since the last version, the
 * findings of the consistency check over it, and the Specs that propose its
 * number.
 *
 * `/release-pr` reads all three through `scripts/version.ts`, which fetches the
 * commits from git and the issues from GitHub's REST API and hands them here.
 * The judgement is here because it was once shell the agent copied, and a
 * search by date or a pattern copied wrong miscounts in silence: the span is
 * what closed strictly after the last version's commit, to the second, so an
 * issue closed earlier that day is not in it.
 *
 * Every function is pure: what it judges comes in as arguments, so the tests
 * need neither git nor GitHub.
 */

/** One issue as the release PR reads it, from GitHub's REST issue list. */
export interface SpanIssue {
  number: number;
  title: string;
  /** When it closed, as GitHub writes it, or null while it is open. */
  closedAt: string | null;
  /** `completed`, `not_planned`, `duplicate`, or null while it is open. */
  stateReason: string | null;
  /** The Spec it is a sub-issue of, where it is one. */
  parent?: number;
  /** How many sub-issues it has; above zero makes it a Spec. */
  subIssues: number;
}

/**
 * The issues among a REST issue list, read into the fields the release PR
 * needs. The list carries pull requests too, which are left out: a pull request
 * is not an issue a commit closes or a Ticket a Spec counts.
 *
 * An entry with no number is refused rather than skipped, because an issue the
 * span silently lost is a finding nobody would see.
 */
export function issuesFromRest(listed: unknown[]): SpanIssue[] {
  const issues: SpanIssue[] = [];
  for (const entry of listed) {
    const raw = entry as RestIssue;
    if (typeof raw?.number !== "number") {
      throw new Error(`GitHub listed an issue without a number: ${JSON.stringify(entry)}`);
    }
    if (raw.pull_request != null) continue;
    const parent = /\/issues\/(\d+)$/.exec(raw.parent_issue_url ?? "")?.[1];
    issues.push({
      number: raw.number,
      title: raw.title ?? "",
      closedAt: raw.closed_at ?? null,
      stateReason: raw.state_reason ?? null,
      ...(parent === undefined ? {} : { parent: Number(parent) }),
      subIssues: raw.sub_issues_summary?.total ?? 0,
    });
  }
  return issues;
}

/** An issue as GitHub's REST API answers it, in the fields read here. */
interface RestIssue {
  number?: unknown;
  title?: string;
  closed_at?: string | null;
  state_reason?: string | null;
  parent_issue_url?: string | null;
  sub_issues_summary?: { total?: number } | null;
  /** Present on pull requests only. */
  pull_request?: unknown;
}

/**
 * Whether something closed in the span: strictly after `cutSecond`, the second
 * since the epoch the last version's commit was made. One closed in that very second is counted
 * before it, since the commit cannot tell which came first.
 */
function closedAfter(cutSecond: number, closedAt: string | null): boolean {
  return closedAt !== null && Math.floor(Date.parse(closedAt) / 1000) > cutSecond;
}

/** The issues that closed in the span, strictly after `cutSecond`. */
export function closedInSpan(cutSecond: number, issues: SpanIssue[]): SpanIssue[] {
  return issues.filter((issue) => closedAfter(cutSecond, issue.closedAt));
}

/**
 * A keyword GitHub closes an issue with, then `#<n>`: close, closes, closed,
 * fix, fixes, fixed, resolve, resolves, resolved, in any case, with or without
 * a colon. The keyword starts a word, so `prefix #3` closes nothing.
 */
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)\b/gi;

/** The issue numbers a commit message closes, in the order it names them. */
export function closingNumbers(message: string): number[] {
  return [...message.matchAll(CLOSING)].map((match) => Number(match[1]));
}

/**
 * The issues closed as completed that no landed commit closes: the first
 * finding the consistency check puts in front of the maintainer. Each is work
 * GitHub calls done that no pull request in the span says it did.
 */
export function issuesNoCommitCloses(issues: SpanIssue[], messages: string[]): SpanIssue[] {
  const closed = new Set(messages.flatMap(closingNumbers));
  return issues.filter((issue) => issue.stateReason === "completed" && !closed.has(issue.number));
}

/**
 * The Korean copy of an English page, or undefined for a path that is not one:
 * `README.md` is translated in `README.ko.md`, and `wiki/en/` in `wiki/ko/`.
 */
function koreanCopy(path: string): string | undefined {
  if (path === "README.md") return "README.ko.md";
  if (path.startsWith("wiki/en/")) return `wiki/ko/${path.slice("wiki/en/".length)}`;
  return undefined;
}

/**
 * The English pages among `changed` whose Korean copy is not among them: the
 * second finding, since a change lands in both languages in one pull request.
 */
export function pagesWithoutKoreanCopy(changed: string[]): string[] {
  const paths = new Set(changed);
  return changed.filter((path) => {
    const copy = koreanCopy(path);
    return copy !== undefined && !paths.has(copy);
  });
}

/**
 * Every Spec the table may need, from a list of issues that covers the span:
 * each issue with sub-issues, and each issue's parent, in number order.
 *
 * More than the table shows, on purpose. The list GitHub can give is issues
 * updated since a time, not closed since it, and which Specs earn a row is
 * {@link specRows}'s to judge once their Tickets are read.
 */
export function specsToRead(issues: SpanIssue[]): number[] {
  const specs = new Set<number>();
  for (const issue of issues) {
    if (issue.subIssues > 0) specs.add(issue.number);
    if (issue.parent !== undefined) specs.add(issue.parent);
  }
  return [...specs].sort((a, b) => a - b);
}

/** A Spec as the table reads it: when it closed, and when each Ticket did. */
export interface Spec {
  number: number;
  closedAt: string | null;
  tickets: { closedAt: string | null }[];
}

/** One row of the table a release PR's number is proposed beside. */
export interface SpecRow {
  spec: number;
  /** When the Spec closed, or `open`. */
  closed: string;
  /** Tickets closed strictly after the cut's second. */
  inSpan: number;
  /** Tickets closed at or before it. */
  before: number;
  /** Tickets still open. */
  notYet: number;
}

/**
 * The table's rows: every Spec that closed in the span or has a Ticket that
 * did, in number order. A Spec closed by hand after its last Ticket has a row
 * with none in the span, because its closing is what makes the version minor.
 */
export function specRows(cutSecond: number, specs: Spec[]): SpecRow[] {
  const rows: SpecRow[] = [];
  for (const spec of specs) {
    let inSpan = 0;
    let before = 0;
    let notYet = 0;
    for (const { closedAt } of spec.tickets) {
      if (closedAt === null) notYet++;
      else if (closedAfter(cutSecond, closedAt)) inSpan++;
      else before++;
    }
    if (inSpan === 0 && !closedAfter(cutSecond, spec.closedAt)) continue;
    rows.push({ spec: spec.number, closed: spec.closedAt ?? "open", inSpan, before, notYet });
  }
  return rows.sort((a, b) => a.spec - b.spec);
}
