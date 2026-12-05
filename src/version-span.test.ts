import { describe, expect, it } from "vitest";
import {
  closedInSpan,
  closingNumbers,
  issuesFromRest,
  issuesNoCommitCloses,
  pagesWithoutKoreanCopy,
  type SpanIssue,
  specRows,
  specsToRead,
} from "./version-span.js";

/** The second the last version's commit was made: 2026-12-01T10:00:00Z. */
const CUT_SECOND = Date.parse("2026-12-01T10:00:00Z") / 1000;

/** An ISO time `seconds` away from the cut, as GitHub writes `closed_at`. */
function at(seconds: number): string {
  return new Date((CUT_SECOND + seconds) * 1000).toISOString().replace(".000Z", "Z");
}

/** An issue closed as completed, a Ticket unless it is given sub-issues. */
function issue(number: number, fields: Partial<SpanIssue> = {}): SpanIssue {
  return {
    number,
    title: `Issue ${number}`,
    closedAt: at(60),
    stateReason: "completed",
    subIssues: 0,
    ...fields,
  };
}

describe("the issues the REST list returns", () => {
  it("reads each issue's fields and leaves out the pull requests GitHub lists beside them", () => {
    const listed = [
      {
        number: 12,
        title: "A Ticket",
        closed_at: "2026-12-02T08:00:00Z",
        state_reason: "completed",
        parent_issue_url: "https://api.github.com/repos/o/r/issues/7",
        sub_issues_summary: { total: 0, completed: 0, percent_completed: 0 },
      },
      {
        number: 7,
        title: "A Spec",
        closed_at: null,
        state_reason: null,
        parent_issue_url: null,
        sub_issues_summary: { total: 3, completed: 1, percent_completed: 33 },
      },
      {
        number: 13,
        title: "A pull request",
        closed_at: "2026-12-02T09:00:00Z",
        state_reason: null,
        parent_issue_url: null,
        sub_issues_summary: null,
        pull_request: { url: "https://api.github.com/repos/o/r/pulls/13" },
      },
    ];
    expect(issuesFromRest(listed)).toEqual([
      {
        number: 12,
        title: "A Ticket",
        closedAt: "2026-12-02T08:00:00Z",
        stateReason: "completed",
        parent: 7,
        subIssues: 0,
      },
      { number: 7, title: "A Spec", closedAt: null, stateReason: null, subIssues: 3 },
    ]);
  });

  it("refuses an entry that is not an issue rather than guessing at it", () => {
    expect(() => issuesFromRest([{ title: "no number" }])).toThrow(/number/);
  });
});

describe("the issues closed in the span", () => {
  it("keeps only those closed strictly after the cut's second", () => {
    const issues = [
      issue(1, { closedAt: at(-1) }),
      issue(2, { closedAt: at(0) }),
      issue(3, { closedAt: at(1) }),
      issue(4, { closedAt: null }),
    ];
    expect(closedInSpan(CUT_SECOND, issues).map(({ number }) => number)).toEqual([3]);
  });
});

describe("the numbers a commit message closes", () => {
  it("reads every keyword GitHub closes an issue with, in any case", () => {
    expect(closingNumbers("feat: a thing (#20)\n\nCloses #1\nfixes: #2, RESOLVED #3")).toEqual([
      1, 2, 3,
    ]);
  });

  it("reads neither a bare reference nor a keyword inside another word", () => {
    expect(closingNumbers("feat: refs #1, see #2, prefix #3, unfixed #4 (#5)")).toEqual([]);
  });
});

describe("the issues no landed commit closes", () => {
  it("returns only the issue no commit names, whichever keyword the others are closed with", () => {
    const keywords = [
      "close",
      "Closes",
      "CLOSED",
      "fix",
      "Fixes",
      "fiXed",
      "resolve",
      "RESOLVES",
      "Resolved",
    ];
    const messages = keywords.map(
      (keyword, index) => `feat: change ${index} (#${100 + index})\n\n${keyword} #${index + 1}`,
    );
    const issues = [...keywords.map((_, index) => issue(index + 1)), issue(10)];
    expect(issuesNoCommitCloses(issues, messages)).toEqual([issue(10)]);
  });

  it("counts an issue a commit only mentions as one no commit closes", () => {
    const messages = ["fix: a thing (#30)\n\nCloses #11\n\nFollows up #12."];
    expect(issuesNoCommitCloses([issue(11), issue(12)], messages)).toEqual([issue(12)]);
  });

  it("does not take #1 for #12", () => {
    expect(issuesNoCommitCloses([issue(1)], ["fix: a thing\n\nCloses #12"])).toEqual([issue(1)]);
  });

  it("leaves out an issue closed as anything but completed", () => {
    const issues = [issue(5, { stateReason: "not_planned" }), issue(6, { stateReason: "duplicate" })];
    expect(issuesNoCommitCloses(issues, [])).toEqual([]);
  });
});

describe("the English pages changed without their Korean copy", () => {
  it("names an English page whose Korean copy did not change", () => {
    expect(
      pagesWithoutKoreanCopy([
        "README.md",
        "wiki/en/guide/internals.md",
        "wiki/en/guide/setup.md",
        "wiki/ko/guide/setup.md",
      ]),
    ).toEqual(["README.md", "wiki/en/guide/internals.md"]);
  });

  it("names nothing when each English page changed beside its Korean copy", () => {
    expect(
      pagesWithoutKoreanCopy(["README.ko.md", "README.md", "wiki/en/index.md", "wiki/ko/index.md"]),
    ).toEqual([]);
  });

  it("names nothing for a Korean page changed on its own", () => {
    expect(pagesWithoutKoreanCopy(["README.ko.md", "wiki/ko/index.md"])).toEqual([]);
  });
});

describe("the Specs the table reads", () => {
  it("reads every Spec on the list and every parent of an issue on it", () => {
    const issues = [
      issue(20, { subIssues: 2 }),
      issue(21, { parent: 30 }),
      issue(22, { parent: 20 }),
      issue(23),
    ];
    expect(specsToRead(issues)).toEqual([20, 30]);
  });
});

describe("the Spec table", () => {
  it("counts a Ticket in the span only when it closed strictly after the cut's second", () => {
    const spec = {
      number: 40,
      closedAt: null,
      tickets: [
        { closedAt: at(-3600) },
        { closedAt: at(0) },
        { closedAt: at(1) },
        { closedAt: at(86_400) },
        { closedAt: null },
      ],
    };
    expect(specRows(CUT_SECOND, [spec])).toEqual([
      { spec: 40, closed: "open", inSpan: 2, before: 2, notYet: 1 },
    ]);
  });

  it("has a row for a Spec closed by hand in the span with no Ticket in it", () => {
    const spec = { number: 41, closedAt: at(7200), tickets: [{ closedAt: at(-60) }] };
    expect(specRows(CUT_SECOND, [spec])).toEqual([
      { spec: 41, closed: at(7200), inSpan: 0, before: 1, notYet: 0 },
    ]);
  });

  it("has no row for a Spec that neither closed in the span nor had a Ticket close in it", () => {
    const specs = [
      { number: 42, closedAt: at(0), tickets: [{ closedAt: at(-60) }] },
      { number: 43, closedAt: null, tickets: [{ closedAt: at(0) }, { closedAt: null }] },
    ];
    expect(specRows(CUT_SECOND, specs)).toEqual([]);
  });

  it("lists the rows by Spec number", () => {
    const specs = [
      { number: 51, closedAt: at(5), tickets: [] },
      { number: 50, closedAt: at(5), tickets: [] },
    ];
    expect(specRows(CUT_SECOND, specs).map(({ spec }) => spec)).toEqual([50, 51]);
  });
});
