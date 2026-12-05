import { describe, expect, it } from "vitest";
import { UNCHECKED_BOX } from "./acceptance-criteria.js";
import { tickCriteria } from "./criteria.js";
import { throwOnFailure } from "./adapters/exec.js";
import { columns } from "./cut-to-width.js";
import { codeSpan } from "./failure-message.js";
import { execution } from "./testing/executions.js";
import { MAX_TAIL_CHARS } from "./log-tail.js";
import { type Billing, emptyBilling } from "./credential.js";
import type { TicketOutcome } from "./orchestrator.js";
import type { RunStop } from "./run.js";
import { type Paint, terminalPaint, withoutColour } from "./terminal-colour.js";
import { linkNumbers } from "./terminal-links.js";
import {
  HANDOFF_MARKER,
  HANDOFF_TAKEN_LINE,
  LEFT_TO_HUMAN,
  NOTES_ISSUE_MARKER,
  NOTES_ISSUE_TITLE,
  NOTE_MARKER,
  draftPullRequestBody,
  failingBaseNote,
  failingBaseSummary,
  findMarkedComment,
  findMarkedComments,
  guardComment,
  guardMarker,
  handoffComment,
  handoffTakenComment,
  isNotesIssue,
  mergeByHandComment,
  noteComment,
  notesIssue,
  pullRequestBody,
  runSummary,
  squashCommit,
  wrapLines,
} from "./templates.js";
import { listCriteria } from "./acceptance-criteria.js";
import type { CriterionStatus, Verdict } from "./verdict.js";

/** A verdict on a Ticket whose checkboxes are `criteria`, graded as each one says. */
function graded(
  criteria: { text: string; status: CriterionStatus; evidence: string }[],
  body = criteria.map(({ text }) => `- [ ] ${text}`).join("\n"),
): Verdict {
  return {
    criteria: listCriteria([body]).map((listed, index) => ({
      ...listed,
      status: criteria[index]?.status ?? "met",
      evidence: criteria[index]?.evidence ?? "",
    })),
    defects: [],
  };
}

const verdict = graded([
  { text: "tests pass", status: "met", evidence: "npm test green" },
  { text: "docs updated", status: "unverifiable", evidence: "no way to tell" },
]);

/** A verdict with every criterion met, which leaves the squash commit no unverified lines. */
const allMet = graded([{ text: "tests pass", status: "met", evidence: "npm test green" }]);

/** The version the Run ran, which its summary is headed with. */
const VERSION = "0.4.0+331d79c";

/** Why most summaries here end: nothing left on the Frontier. */
const FRONTIER_EMPTY: RunStop = { reason: "frontier", blocked: [] };

/** The command #288's Hand-off failed on, and how it exited. */
const PULL_FAILED = "`git pull --ff-only origin main` exited 1";
/** What SSH printed for it. */
const SSH_OUTPUT = [
  "git@github.com: Permission denied (publickey).",
  "fatal: Could not read from remote repository.",
  "",
  "Please make sure you have the correct access rights",
  "and the repository exists.",
].join("\n");
/** The message that reached the hand-off, whole. */
const UNEXPECTED = `${PULL_FAILED}\n${SSH_OUTPUT}`;

/**
 * What `gh` printed when a call to open a pull request failed: two lines of
 * standard error, so its one line is the command and how it exited.
 */
const GH_OUTPUT = "HTTP 502: Bad Gateway\nretry later";

/** A merge GitHub would not take, printed as `gh api` prints it: the body on stdout, its line on stderr. */
const NOT_MERGEABLE_BODY =
  '{"message":"Pull Request is not mergeable","documentation_url":"https://docs.github.com/rest/pulls/pulls#merge-a-pull-request","status":"405"}';
const NOT_MERGEABLE_LINE = "gh: Pull Request is not mergeable (HTTP 405)";
const MERGE_FAILED =
  "`gh api --method PUT repos/{owner}/{repo}/pulls/9/merge -f merge_method=squash -f commit_title=feat: x (#9) -f commit_message=Closes #5 …` exited 1";

/** The message `throwOnFailure` throws for `args` failing with `stdout` and one line of `stderr`. */
function failedWith(command: string, args: string[], stdout: string, stderr: string): string {
  try {
    throwOnFailure(command, args, execution({ exitCode: 1, stdout, stderr }));
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("throwOnFailure did not throw");
}

/** The merge's failure as it reaches a hand-off: its one line, the command, then the output. */
const NOT_MERGEABLE = failedWith(
  "gh",
  [
    "api",
    "--method",
    "PUT",
    "repos/{owner}/{repo}/pulls/9/merge",
    "-f",
    "merge_method=squash",
    "-f",
    "commit_title=feat: x (#9)",
    "-f",
    "commit_message=Closes #5\n\nWhat it does.",
  ],
  NOT_MERGEABLE_BODY,
  `${NOT_MERGEABLE_LINE}\n`,
);

/** A pull that SSH refused with one line of standard error. */
const PERMISSION_DENIED = failedWith(
  "git",
  ["pull", "--ff-only", "origin", "main"],
  "",
  "git@github.com: Permission denied (publickey).",
);

/**
 * The message `throwOnFailure` builds when the `gh api` call that opens a
 * pull request with this body fails.
 */
function failedPullRequest(body: string): string {
  const args = [
    "api",
    "--method",
    "POST",
    "repos/{owner}/{repo}/pulls",
    "-f",
    "base=main",
    "-f",
    "head=agent/5-x",
    "-f",
    "title=feat: x",
    "-f",
    `body=${body}`,
    "-F",
    "draft=false",
  ];
  const result = { exitCode: 1, stdout: "", stderr: GH_OUTPUT, output: GH_OUTPUT, timedOut: false };
  try {
    throwOnFailure("gh", args, result);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("throwOnFailure did not throw");
}

/** The one line such a failure is shown as, for a body whose first line is this. */
function ghFailed(bodyLine: string): string {
  const command =
    "gh api --method POST repos/{owner}/{repo}/pulls -f base=main -f head=agent/5-x " +
    `-f title=feat: x -f body=${bodyLine} … -F draft=false`;
  return `${codeSpan(command)} exited 1`;
}

/**
 * Pull request bodies a failed `gh api` call can carry, each with the first
 * line it is shown by: a plain one; one with a line of its own that ends as a
 * failed command does, as an unverifiable criterion's evidence can; and one
 * whose first line has an odd number of backticks.
 */
const GH_BODIES = [
  { case: "a plain body", body: "Closes #5\n\nWhat it does.\n\nRun `r1`\n", first: "Closes #5" },
  {
    case: "a body with a line that says how another command exited",
    body: "Closes #5\n\nWhat it does.\n\n- ❓ CLI works — No browser: `npx playwright install` exited 1\n",
    first: "Closes #5",
  },
  {
    case: "a body whose first line has an odd number of backticks",
    body: "Closes `#5\n\nWhat it does.\n",
    first: "Closes `#5",
  },
];

/** Its Evidence block: what `gh` printed, and nothing of the body. */
const GH_EVIDENCE = ["<details><summary>Evidence</summary>", "", "```", GH_OUTPUT, "```"].join("\n");

/** The fenced Evidence block a hand-off and its draft pull request both carry. */
const SSH_EVIDENCE = ["<details><summary>Evidence</summary>", "", "```", SSH_OUTPUT, "```"].join("\n");

describe("pullRequestBody", () => {
  it("is Closes #<n>, a blank line, and the body a Stage answered", () => {
    const body = pullRequestBody({ ticket: 2, body: "## Summary\n\nIt adds a flag." });

    expect(body).toBe("Closes #2\n\n## Summary\n\nIt adds a flag.\n");
  });

  it("is Closes #<n> alone when no Stage answered a body", () => {
    expect(pullRequestBody({ ticket: 2 })).toBe("Closes #2\n");
  });
});

describe("draftPullRequestBody", () => {
  const base = {
    ticket: 2,
    stage: "verify",
    failure: "2 criteria unmet",
    runId: "r1",
  } as const;

  it("names where the hand-off kept the transcripts on the remote", () => {
    const body = draftPullRequestBody({
      ...base,
      transcripts: { on: "remote", branch: "ticket-runner/state", path: "ticket-2/r1/" },
    });

    expect(body).toContain(
      "Run `r1` · transcripts in `ticket-2/r1/` on the `ticket-runner/state` branch",
    );
    expect(body).not.toContain(".ticket-runner/runs/");
  });

  it("names the checkout's run directory when the transcripts stay on a workstation", () => {
    const body = draftPullRequestBody({
      ...base,
      transcripts: { on: "workstation", path: ".ticket-runner/runs/r1/2/" },
    });

    expect(body).toContain(
      "Run `r1` · transcripts in `.ticket-runner/runs/r1/2/` on the Host, kept off the remote",
    );
  });

  it("says the transcripts go with the VM when they stay on a cloud Host", () => {
    const body = draftPullRequestBody({ ...base, transcripts: { on: "cloud" } });

    expect(body).toContain(
      "Run `r1` · transcripts kept off the remote, on the cloud Host, so they go with its VM",
    );
  });

  it("names the Run alone when the hand-off kept no transcripts", () => {
    const body = draftPullRequestBody(base);

    expect(body.endsWith("evidence.\n\nRun `r1`\n")).toBe(true);
    expect(body).not.toContain("transcripts");
  });

  it("opens an unexpected failure with the command and how it exited, its output in Evidence", () => {
    const body = draftPullRequestBody({ ...base, stage: "rebase", failure: UNEXPECTED });

    expect(body).toContain(`**Handed off at rebase.** ${PULL_FAILED}\n\n`);
    expect(body).toContain(SSH_EVIDENCE);
  });

  it.each(GH_BODIES)("opens a GitHub failure on $case with its command and how it exited", (gh) => {
    const body = draftPullRequestBody({ ...base, stage: "pr", failure: failedPullRequest(gh.body) });

    expect(body).toContain(`**Handed off at pr.** ${ghFailed(gh.first)}\n\n`);
    expect(body).toContain(GH_EVIDENCE);
    expect(body).not.toContain("What it does.");
  });

  it("opens a failure whose standard error held one line with that line as a code span, the command first in Evidence", () => {
    const body = draftPullRequestBody({ ...base, stage: "merge", failure: NOT_MERGEABLE });

    expect(body).toContain(`**Handed off at merge.** \`${NOT_MERGEABLE_LINE}\`\n\n`);
    expect(body).toContain(
      ["```", MERGE_FAILED, NOT_MERGEABLE_BODY, NOT_MERGEABLE_LINE, "```"].join("\n"),
    );
  });

  it("shows no evidence for a failure the pipeline gave one line", () => {
    expect(draftPullRequestBody(base)).not.toContain("<details>");
  });
});

describe("squashCommit", () => {
  const commit = (prose: { problem?: string; solution?: string } = {}) =>
    squashCommit({
      ticket: 2,
      pullRequest: 100,
      title: "feat(cli): add a flag",
      ...prose,
      verdict,
      commits: ["feat(cli): add a flag (#2)", "docs: write it down (#2)"],
      coAuthors: [],
    });

  it("uses the pull request title as the subject and appends the pull request number as GitHub would", () => {
    expect(commit().subject).toBe("feat(cli): add a flag (#100)");
  });

  it("opens the body with Closes, the problem, the solution, then the unverified criteria", () => {
    expect(commit({ problem: "The CLI had no flag.", solution: "It adds one." }).body).toBe(
      [
        "Closes #2",
        "",
        "The CLI had no flag.",
        "",
        "It adds one.",
        "",
        "Unverified:",
        "- docs updated — no way to tell",
        "",
      ].join("\n"),
    );
  });

  it("carries the branch's co-authors as trailers at the end of the body", () => {
    const body = squashCommit({
      ticket: 2,
      pullRequest: 100,
      title: "feat(cli): add a flag",
      solution: "It adds one.",
      verdict: allMet,
      commits: ["feat(cli): add a flag (#2)"],
      coAuthors: ["Claude Opus 5 <noreply@anthropic.com>", "Pat <pat@example.com>"],
    }).body;

    expect(body).toBe(
      [
        "Closes #2",
        "",
        "It adds one.",
        "",
        "Co-authored-by: Claude Opus 5 <noreply@anthropic.com>",
        "Co-authored-by: Pat <pat@example.com>",
        "",
      ].join("\n"),
    );
  });

  it("lets the branch's commit subjects stand in for a solution no Stage answered, after the problem", () => {
    expect(commit({ problem: "The CLI had no flag." }).body).toContain(
      [
        "The CLI had no flag.",
        "",
        "- feat(cli): add a flag (#2)",
        "- docs: write it down (#2)",
        "",
        "Unverified:",
      ].join("\n"),
    );
    expect(commit().body.startsWith("Closes #2\n\n- feat(cli): add a flag (#2)\n")).toBe(true);
  });

  it("lets a solution stand alone when no Stage answered a problem, and drops the commit subjects", () => {
    const body = commit({ solution: "It adds one." }).body;

    expect(body.startsWith("Closes #2\n\nIt adds one.\n\nUnverified:")).toBe(true);
    expect(body).not.toContain("- feat(cli)");
  });

  it("names no unverified criteria when every criterion was met", () => {
    const body = squashCommit({
      ticket: 2,
      pullRequest: 100,
      title: "feat(cli): add a flag",
      solution: "It adds one.",
      verdict: allMet,
      commits: [],
      coAuthors: [],
    }).body;

    expect(body).toBe("Closes #2\n\nIt adds one.\n");
  });

  it("joins an unverifiable criterion's evidence, and its text, into one line", () => {
    const body = squashCommit({
      ticket: 2,
      pullRequest: 100,
      title: "feat(cli): add a flag",
      solution: "It adds one.",
      verdict: graded([
        {
          text: "the docs say so",
          status: "unverifiable",
          evidence: "No browser here.\n\n  The wiki renders only on GitHub.",
        },
      ]),
      commits: [],
      coAuthors: [],
    }).body;

    expect(body).toContain(
      "Unverified:\n- the docs say so — No browser here. The wiki renders only on GitHub.\n",
    );
  });

  it("names an unverifiable criterion as its checkbox line reads, without the lines under it", () => {
    const body = squashCommit({
      ticket: 2,
      pullRequest: 100,
      title: "feat(cli): add a flag",
      solution: "It adds one.",
      verdict: graded(
        [{ text: "", status: "unverifiable", evidence: "no browser" }],
        "- [ ] the table reads `a \\| b`:\n\n  | a | b |",
      ),
      commits: [],
      coAuthors: [],
    }).body;

    expect(body).toContain("Unverified:\n- the table reads `a \\| b`: — no browser\n");
  });

  it("carries no verdict counts and no Run line", () => {
    const body = commit({ problem: "The CLI had no flag.", solution: "It adds one." }).body;

    expect(body).not.toMatch(/Verdict|met ·|Run `/);
    expect(body).not.toContain("<");
  });

  it("breaks a line of the problem or the solution wider than 72 columns at its spaces", () => {
    const words = "word ".repeat(30).trim();
    const body = commit({ problem: words, solution: words }).body;
    const lines = body.split("\n");

    expect(lines.every((line) => line.length <= 72 || line.startsWith("- "))).toBe(true);
    expect(lines.slice(2, 4)).toEqual(["word ".repeat(14).trim(), "word ".repeat(14).trim()]);
  });

  it("keeps the lines the Stage wrote, so a list stays a list", () => {
    const solution = "It adds:\n- a flag\n- its docs";

    expect(commit({ solution }).body).toContain("\n\nIt adds:\n- a flag\n- its docs\n\n");
  });

  it("counts a wide character such as Hangul as two columns", () => {
    const problem = "가나다 ".repeat(15).trim();
    const lines = commit({ problem }).body.split("\n");

    // Each "가나다 " is seven columns wide, so ten of them fill seventy.
    expect(lines[2]).toBe("가나다 ".repeat(10).trim());
    expect(lines[3]).toBe("가나다 ".repeat(5).trim());
  });

  it("leaves a word wider than 72 columns whole", () => {
    const url = `https://example.com/${"a".repeat(80)}`;
    const lines = commit({ problem: `See ${url} for it.` }).body.split("\n");

    expect(lines.slice(2, 5)).toEqual(["See", url, "for it."]);
  });
});

describe("wrapLines", () => {
  it("leaves a line of exactly 72 columns as it is", () => {
    const line = "a".repeat(72);

    expect(wrapLines(line)).toEqual([line]);
  });

  it("keeps a line's indent on its first part", () => {
    const line = `  ${"word ".repeat(20).trim()}`;
    const [first] = wrapLines(line);

    expect(first?.startsWith("  word")).toBe(true);
  });
});

describe("handoffComment", () => {
  const base = {
    stage: "verify" as const,
    failure: "1 criterion unmet",
    branch: "agent/2-skeleton",
    worktree: "/repo/.worktrees/ticket-2",
    evidence: "docs updated — nothing written",
  };

  it("starts with the marker line so the pipeline finds its own comment", () => {
    expect(handoffComment(base).split("\n")[0]).toBe(HANDOFF_MARKER);
  });

  it("names the stage, failure, branch and worktree", () => {
    const comment = handoffComment(base);

    expect(comment).toContain("Failed at **verify**");
    expect(comment).toContain("- Failure: 1 criterion unmet");
    expect(comment).toContain("Branch `agent/2-skeleton`");
    expect(comment).toContain("worktree `/repo/.worktrees/ticket-2`");
  });

  it("omits the worktree clause when the Ticket failed before it had one", () => {
    const { worktree, ...beforeSetup } = base;

    const comment = handoffComment(beforeSetup);

    expect(comment).toContain("- Branch `agent/2-skeleton`");
    expect(comment).not.toContain(worktree);
    expect(comment).not.toContain("worktree");
  });

  it("names the draft pull request when one was opened", () => {
    expect(handoffComment({ ...base, pullRequest: 12 })).toContain("PR #12 (draft)");
  });

  it("says the branch is on the remote when it is, where it outlives this Host", () => {
    expect(handoffComment({ ...base, onRemote: true })).toContain(
      "- Branch `agent/2-skeleton` on the remote · worktree",
    );
    expect(handoffComment(base)).not.toContain("on the remote");
  });

  it("names where the Stages' transcripts were kept, on its own line", () => {
    const comment = handoffComment({
      ...base,
      transcripts: { on: "remote", branch: "ticket-runner/state", path: "ticket-2/run-1/" },
    });

    expect(comment).toContain(
      "- Transcripts: `ticket-2/run-1/` on the `ticket-runner/state` branch",
    );
    expect(handoffComment(base)).not.toContain("Transcripts");
  });

  it("names the checkout's run directory when the transcripts stay on a workstation", () => {
    const comment = handoffComment({
      ...base,
      transcripts: { on: "workstation", path: ".ticket-runner/runs/run-1/2/" },
    });

    expect(comment).toContain(
      "- Transcripts: `.ticket-runner/runs/run-1/2/` on the Host, kept off the remote\n",
    );
  });

  it("says the transcripts go with the VM when they stay on a cloud Host", () => {
    const comment = handoffComment({ ...base, transcripts: { on: "cloud" } });

    expect(comment).toContain(
      "- Transcripts: kept off the remote, on the cloud Host, so they go with its VM\n",
    );
  });

  it("omits the pull request clause when no pull request exists", () => {
    expect(handoffComment(base)).not.toContain("PR #");
  });

  it("folds the evidence away in a details block", () => {
    const comment = handoffComment(base);

    expect(comment).toContain("<details><summary>Evidence</summary>");
    expect(comment).toContain("docs updated — nothing written");
  });

  it("omits the details block when there is no evidence", () => {
    expect(handoffComment({ ...base, evidence: "" })).not.toContain("<details>");
  });

  it("gives an unexpected failure one line, and its whole output in the Evidence block", () => {
    const comment = handoffComment({ ...base, stage: "rebase", failure: UNEXPECTED, evidence: "" });

    expect(comment).toContain(`- Failure: ${PULL_FAILED}\n- Branch`);
    expect(comment).toContain(SSH_EVIDENCE);
  });

  it.each(GH_BODIES)("gives a GitHub failure on $case its command and how it exited", (gh) => {
    const comment = handoffComment({
      ...base,
      stage: "pr",
      failure: failedPullRequest(gh.body),
      evidence: "",
    });

    expect(comment).toContain(`- Failure: ${ghFailed(gh.first)}\n- Branch`);
    expect(comment).toContain(GH_EVIDENCE);
    expect(comment).not.toContain("What it does.");
    expect(comment).not.toContain("playwright");
  });

  it("gives a failure whose standard error held one line that line as a code span, and the command and output as evidence", () => {
    const comment = handoffComment({ ...base, stage: "merge", failure: NOT_MERGEABLE, evidence: "" });

    expect(comment).toContain(`- Failure: \`${NOT_MERGEABLE_LINE}\`\n- Branch`);
    expect(comment).toContain(
      ["<details><summary>Evidence</summary>", "", "```", MERGE_FAILED, NOT_MERGEABLE_BODY, NOT_MERGEABLE_LINE, "```"].join("\n"),
    );
  });

  it("quotes a line SSH printed as a code span, so it renders as written rather than as a mail link", () => {
    const comment = handoffComment({ ...base, stage: "rebase", failure: PERMISSION_DENIED, evidence: "" });

    expect(comment).toContain("- Failure: `git@github.com: Permission denied (publickey).`\n");
    expect(comment).toContain(
      ["```", PULL_FAILED, "git@github.com: Permission denied (publickey).", "```"].join("\n"),
    );
  });

  it("says so when the Ticket had already spent its fix budget", () => {
    expect(handoffComment({ ...base, fixUsed: true })).toContain(
      "Failed at **verify**, after the fix budget was used.",
    );
  });

  it("says nothing about the budget when no fix Stage ran", () => {
    expect(handoffComment(base)).toContain("Failed at **verify**.");
    expect(handoffComment(base)).not.toMatch(/fix budget/i);
  });

  describe("with the reason a Stage gave for committing nothing", () => {
    const noCommits = {
      ...base,
      stage: "fix" as const,
      failure: "the fix Stage left no new commits on the branch",
      evidence: "- it reads the feed — ADR-0003 forbids the feed",
      fixUsed: true,
      reason: "Criterion 2 needs the feed, and ADR-0003 forbids it. A human has to choose.",
    };

    it("shows it labelled as that Stage's, outside the folded Evidence block", () => {
      const comment = handoffComment(noCommits);

      const said =
        "**The fix Stage said:** Criterion 2 needs the feed, and ADR-0003 forbids it. A human has to choose.";
      expect(comment).toContain(`\n\n${said}\n\n<details>`);
      expect(comment.indexOf(said)).toBeLessThan(comment.indexOf("<details>"));
    });

    it("keeps the failure line and the evidence as they are without it", () => {
      const { reason, ...without } = noCommits;

      const comment = handoffComment(noCommits);

      expect(comment.replace(`**The fix Stage said:** ${reason}\n\n`, "")).toBe(
        handoffComment(without),
      );
      expect(comment).toContain("- Failure: the fix Stage left no new commits on the branch");
      expect(comment).toContain("- it reads the feed — ADR-0003 forbids the feed");
    });

    it("names the implement Stage when the hand-off is that Stage's", () => {
      const comment = handoffComment({
        ...base,
        stage: "implement",
        failure: "the implement Stage left no new commits on the branch",
        evidence: "",
        reason: "The Ticket asks for a file that already exists.",
      });

      expect(comment).toContain(
        "- Failure: the implement Stage left no new commits on the branch",
      );
      expect(comment).toContain(
        "**The implement Stage said:** The Ticket asks for a file that already exists.",
      );
      expect(comment).not.toContain("<details>");
    });

    it("shows nothing when there is no reason, or only a blank one", () => {
      const { reason, ...without } = noCommits;

      expect(handoffComment(without)).not.toContain("Stage said");
      expect(handoffComment({ ...without, reason: " \n " })).toBe(handoffComment(without));
    });

    it("defuses a checkbox at the head of any of its lines, so the Ticket's criteria stay as they were", () => {
      const body = "## Acceptance criteria\n\n- [ ] it reads the feed";
      const reason = "- [ ] it writes the feed\nTwo criteria collide:\n  * [ ] nested too";

      const comment = handoffComment({ ...noCommits, reason });

      expect(comment).toContain("- \\[ \\] it writes the feed");
      expect(comment).toContain("  * \\[ \\] nested too");
      expect(new RegExp(UNCHECKED_BOX, "m").test(comment)).toBe(false);
      // The pipeline lists the body and the comments together for verify: the
      // hand-off adds no criterion to the list, nor a box the merge could tick.
      expect(listCriteria([body, comment]).map(({ text }) => text)).toEqual(["it reads the feed"]);
      expect(
        tickCriteria([body, comment], [
          { number: 2, line: "- [ ] it writes the feed" },
          { number: 3, line: "  * [ ] nested too" },
        ]).texts,
      ).toEqual([body, comment]);
    });
  });
});

describe("mergeByHandComment", () => {
  const verdict = graded([
    { text: "it works", status: "met", evidence: "npm test is green" },
    {
      text: "the docs say so",
      status: "unverifiable",
      evidence: "the docs are not\nreadable from here",
    },
    { text: "the wiki builds", status: "unverifiable", evidence: "no wiki build here" },
  ]);
  const base = {
    branch: "agent/2-skeleton",
    onRemote: true,
    worktree: "/repo/.worktrees/ticket-2",
    pullRequest: 12,
    verdict,
  };
  /** The comment, which a verdict with an unverifiable criterion always gets. */
  function posted(handoff: Parameters<typeof mergeByHandComment>[0]): string {
    const comment = mergeByHandComment(handoff);
    if (comment === undefined) throw new Error("no comment was written");
    return comment;
  }

  it("is a hand-off comment, so a later claim marks it as history", () => {
    const comment = posted(base);

    expect(comment.split("\n")[0]).toBe(HANDOFF_MARKER);
    expect(handoffTakenComment(comment)).toContain(HANDOFF_TAKEN_LINE);
  });

  it("says the pull request passed every gate and waits for a human to merge it", () => {
    expect(posted(base)).toContain(
      "**Handed off.** PR #12 passed every gate and waits for a human to merge it: this Target merges by hand.",
    );
  });

  it("names the branch, the worktree and the pull request, which is no draft", () => {
    const comment = posted(base);

    expect(comment).toContain(
      "- Branch `agent/2-skeleton` on the remote · worktree `/repo/.worktrees/ticket-2` · PR #12\n",
    );
    expect(comment).not.toContain("draft");
  });

  it("has no failure line, no evidence block and no transcripts", () => {
    const comment = posted(base);

    expect(comment).not.toContain("Failure:");
    expect(comment).not.toContain("Failed at");
    expect(comment).not.toContain("<details>");
    expect(comment).not.toContain("Transcripts");
  });

  it("lists each unverifiable criterion with its evidence, one line each", () => {
    const comment = posted(base);

    expect(comment).toContain(
      [
        "**Unverifiable criteria:**",
        "",
        "- the docs say so — the docs are not readable from here",
        "- the wiki builds — no wiki build here",
      ].join("\n"),
    );
    expect(comment).not.toContain("it works");
  });

  it("is nothing when every criterion was met", () => {
    const met = graded([{ text: "it works", status: "met", evidence: "npm test is green" }]);

    expect(mergeByHandComment({ ...base, verdict: met })).toBeUndefined();
  });

  it("adds no criterion to the Ticket, however the evidence is written", () => {
    const body = "- [ ] it reads the feed";
    const boxed = graded(
      [{ text: "it reads the feed", status: "unverifiable", evidence: "- [ ] not here\n- [ ] nor here" }],
      body,
    );

    const comment = posted({ ...base, verdict: boxed });

    expect(new RegExp(UNCHECKED_BOX, "m").test(comment)).toBe(false);
    expect(listCriteria([body, comment]).map(({ text }) => text)).toEqual(["it reads the feed"]);
  });
});

describe("findMarkedComments", () => {
  it("gives every comment wearing the marker, oldest first", () => {
    const comments = [
      { id: "c1", body: `${HANDOFF_MARKER}\nfirst` },
      { id: "c2", body: "a human" },
      { id: "c3", body: `${HANDOFF_MARKER}\nsecond` },
    ];

    expect(findMarkedComments(comments, HANDOFF_MARKER).map(({ id }) => id)).toEqual([
      "c1",
      "c3",
    ]);
  });

  it("gives none when the marker is not the first line of any comment", () => {
    expect(findMarkedComments([{ body: `quoting ${HANDOFF_MARKER}` }], HANDOFF_MARKER)).toEqual(
      [],
    );
  });
});

describe("findMarkedComment", () => {
  it("gives the newest of several, not the oldest", () => {
    const comments = [
      { id: "c1", body: `${HANDOFF_MARKER}\nfirst` },
      { id: "c2", body: "a human" },
      { id: "c3", body: `${HANDOFF_MARKER}\nsecond` },
    ];

    expect(findMarkedComment(comments, HANDOFF_MARKER)?.id).toBe("c3");
  });

  it("gives nothing when no comment wears the marker", () => {
    expect(findMarkedComment([{ id: "c1", body: "a human" }], HANDOFF_MARKER)).toBeUndefined();
  });
});

describe("handoffTakenComment", () => {
  const handoff = handoffComment({
    stage: "verify",
    failure: "1 criterion unmet",
    branch: "agent/2-skeleton",
    evidence: "docs updated — nothing written",
  });

  it("puts the line under the marker, above the failure it qualifies", () => {
    expect(handoffTakenComment(handoff)?.split("\n").slice(0, 3)).toEqual([
      HANDOFF_MARKER,
      HANDOFF_TAKEN_LINE,
      "",
    ]);
  });

  it("changes nothing else about the comment", () => {
    const marked = handoffTakenComment(handoff) ?? "";

    expect(marked.replace(`${HANDOFF_TAKEN_LINE}\n\n`, "")).toBe(handoff);
  });

  it("gives nothing back for a comment that already carries the line", () => {
    expect(handoffTakenComment(handoffTakenComment(handoff) ?? "")).toBeUndefined();
  });

  it("marks a hand-off whose evidence only quotes the line", () => {
    const quoting = handoffComment({
      stage: "ci",
      failure: "`npm test` failed",
      branch: "agent/2-skeleton",
      evidence: `a doc under test reads ${HANDOFF_TAKEN_LINE}`,
    });

    expect(handoffTakenComment(quoting)?.split("\n")[1]).toBe(HANDOFF_TAKEN_LINE);
  });
});

describe("guardComment", () => {
  it("opens with the marker the pipeline finds its own warning by", () => {
    expect(guardComment("spec").split("\n")[0]).toBe("<!-- ticket-runner:guard:spec -->");
  });

  it("gives a marker per reason, so one warning does not silence another", () => {
    expect(guardMarker("no-criteria")).not.toBe(guardMarker("body-only-blockers"));
  });

  it("says a Spec was treated as one and that the label is gone", () => {
    const comment = guardComment("spec");

    expect(comment).toContain("**Skipped by ticket-runner.**");
    expect(comment).toContain("it is a Spec, not a Ticket");
    expect(comment).toContain("`ready-for-agent` was removed");
  });

  it("tells a criteria-less Ticket what verify needs, and whose checkboxes count", () => {
    expect(guardComment("no-criteria")).toContain(
      "No `- [ ]` acceptance criteria by someone with write access found in the body or comments. Add criteria the verify Stage can grade in a comment, then re-run.",
    );
  });

  it("tells a Ticket with no checkbox at all what it always did, whatever it is told about ticked ones", () => {
    expect(guardComment("no-criteria", 0)).toBe(guardComment("no-criteria"));
  });

  it("tells a Ticket whose every checkbox is ticked how many are, and to untick those not done", () => {
    const comment = guardComment("no-criteria", 3);

    expect(comment.split("\n")[0]).toBe("<!-- ticket-runner:guard:no-criteria -->");
    expect(comment).toContain(
      "No `- [ ]` acceptance criteria found: all 3 of its checkboxes are already ticked. Untick each criterion not yet done, then re-run.",
    );
  });

  it("says a Ticket's one ticked checkbox is one", () => {
    expect(guardComment("no-criteria", 1)).toContain("its one checkbox is already ticked");
  });

  it("tells a body-only blocker how to make the edge native", () => {
    expect(guardComment("body-only-blockers")).toContain("--add-blocked-by");
  });
});

describe("runSummary", () => {
  const merged = {
    outcome: "merged" as const,
    ticket: 3,
    title: "Run: drain the Frontier",
    branch: "agent/3-run-drain-the-frontier",
    pullRequest: 12,
    notes: [],
  };
  const handed = {
    outcome: "handed-off" as const,
    ticket: 5,
    title: "Fix Stage with a single retry",
    branch: "agent/5-fix-stage",
    stage: "verify" as const,
    failure: "1 unmet",
    notes: [],
  };
  const released = {
    outcome: "released" as const,
    ticket: 6,
    title: "Rebase conflict resolution",
    branch: "agent/6-rebase-conflict-resolution",
    stage: "implement" as const,
    cause: "rate-limited" as const,
    notes: [],
  };

  it("opens with --- once printed, then the header as it reads with no blank line between", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [merged],
      stop: { reason: "frontier", blocked: [] },
    });

    // The Run prints it after a newline of its own, so a blank line sets it
    // apart from the Run's lines above: the rule, the header and the rows are
    // one section.
    expect(summary.split("\n")).toEqual([
      "---",
      `ticket-runner ${VERSION} run r1 · 0m · subscription`,
      "  merged   #3 Run: drain the Frontier (PR #12)",
      "",
      "Frontier empty.",
      "",
    ]);
  });

  describe("cut to the terminal's width", () => {
    const longTitle =
      "Import each file in a call of the importer, reporting each refusal by the name of the file it refused";
    const longLine = `${NOT_MERGEABLE_LINE} while GitHub was still checking the branch it was asked to merge`;
    const summaryAt = (width: number | undefined, outcomes: TicketOutcome[], stop: RunStop = FRONTIER_EMPTY) =>
      runSummary({
        credential: "subscription",
        version: VERSION,
        runId: "r1",
        durationMs: 0,
        outcomes,
        stop,
        ...(width === undefined ? {} : { width }),
      });

    it("cuts a handed row's title first and keeps what follows it whole, at a width of 80", () => {
      const summary = summaryAt(80, [{ ...handed, title: longTitle, stage: "merge", failure: NOT_MERGEABLE }]);

      const row = summary.split("\n").find((line) => line.includes("handed")) as string;
      expect(row).toBe(`  handed   #5 Import eac\u2026 · merge · ${NOT_MERGEABLE_LINE}`);
      expect(columns(row)).toBe(80);
    });

    it("cuts a handed row at its end once its title is down to the ellipsis, at a width of 80", () => {
      const summary = summaryAt(80, [{ ...handed, title: longTitle, stage: "merge", failure: longLine }]);

      const row = summary.split("\n").find((line) => line.includes("handed")) as string;
      expect(row.startsWith("  handed   #5 \u2026 · merge · gh: Pull Request is not mergeable")).toBe(true);
      expect(row.endsWith("\u2026")).toBe(true);
      expect(columns(row)).toBe(80);
    });

    it("draws the example of a 4xx at a width of 100 as the Ticket gives it", () => {
      const summary = summaryAt(
        100,
        [
          {
            ...merged,
            ticket: 4,
            pullRequest: 8,
            title: "Show how far a long upload has come while it runs, and let the owner edit an upload's name",
          },
          {
            ...handed,
            title: "Import each file in a call of the importer, and report each refusal",
            stage: "merge",
            failure: NOT_MERGEABLE,
          },
        ],
      );

      expect(summary).toContain(
        "  merged   #4 Show how far a long upload has come while it runs, and let the owner edit an \u2026 (PR #8)\n",
      );
      expect(summary).toContain(
        "  handed   #5 Import each file in a call of \u2026 · merge · gh: Pull Request is not mergeable (HTTP 405)\n",
      );
    });

    it("fits every line of the summary to the width, the last line included", () => {
      const summary = summaryAt(
        40,
        [{ ...released, cause: "github", stage: "merge", fault: { command: "gh api", line: longLine } }],
        { reason: "github", command: "gh api", line: longLine },
      );

      for (const line of summary.split("\n")) expect(columns(line)).toBeLessThanOrEqual(40);
      expect(summary.trimEnd().split("\n").at(-1)).toBe("GitHub failure · gh: Pull Request is no\u2026");
    });

    it("cuts nothing where there is no width", () => {
      const summary = summaryAt(undefined, [
        { ...handed, title: longTitle, stage: "merge", failure: NOT_MERGEABLE },
      ]);

      expect(summary).toContain(`  handed   #5 ${longTitle} · merge · ${NOT_MERGEABLE_LINE}\n`);
      expect(summary).not.toContain("\u2026");
    });

    /** `text` with each OSC 8 link written as the text it shows. */
    const withoutLinks = (text: string) => text.replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, "");

    it("leaves a #N the title's cut shortens unlinked", () => {
      const summary = runSummary({
        credential: "subscription",
        version: VERSION,
        runId: "r1",
        durationMs: 0,
        outcomes: [{ ...merged, pullRequest: 99, title: `${"x".repeat(50)} after #12345 lands` }],
        stop: FRONTIER_EMPTY,
        width: 84,
        paint: terminalPaint("acme/shop", false),
      });

      const row = summary.split("\n").find((line) => line.includes("merged")) as string;
      expect(withoutLinks(row)).toBe(`  merged   #3 ${"x".repeat(50)} after #12\u2026 (PR #99)`);
      expect(row).not.toContain("issues/12\x1b");
      expect(row).toContain("issues/3\x1b");
    });

    it("links no #N inside a command quoted in backticks, on a row or the last line", () => {
      const line = "`gh api -f commit_title=feat: x (#9) -f commit_message=Closes #5 …` exited 1";
      const summary = runSummary({
        credential: "subscription",
        version: VERSION,
        runId: "r1",
        durationMs: 0,
        outcomes: [{ ...handed, stage: "merge", failure: `${line}\nsome output` }],
        stop: { reason: "github", command: "gh api", line },
        paint: terminalPaint("acme/shop", false),
      });

      expect(summary).not.toContain("issues/9\x1b");
      expect(summary.match(/issues\/5\x1b/g)).toHaveLength(1);
    });
  });

  describe("in colour", () => {
    const paint = terminalPaint("acme/shop", true);
    const blue = (number: number) =>
      `\x1b[94m\x1b]8;;https://github.com/acme/shop/issues/${number}\x1b\\#${number}\x1b]8;;\x1b\\\x1b[0m`;
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [
        { ...merged, notes: [{ origin: 3, stage: "implement", issue: 8, opened: false, summary: "the help drifts" }] },
        handed,
        released,
      ],
      stop: { reason: "frontier", blocked: [40] },
    });
    const coloured = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [
        { ...merged, notes: [{ origin: 3, stage: "implement", issue: 8, opened: false, summary: "the help drifts" }] },
        handed,
        released,
      ],
      stop: { reason: "frontier", blocked: [40] },
      paint,
    });
    const rows = coloured.split("\n");

    it("dims the --- line and leaves the header and last line in the default colour", () => {
      expect(rows[0]).toBe("\x1b[2m---\x1b[0m");
      expect(rows[1]).toBe(`ticket-runner ${VERSION} run r1 · 0m · subscription`);
      expect(rows.at(-2)).toBe("Frontier blocked.");
    });

    it("colours a row's verb alone, and every #N on it blue", () => {
      expect(rows).toContain(
        `  \x1b[32mmerged\x1b[0m   ${blue(3)} Run: drain the Frontier (PR ${blue(12)})`,
      );
      expect(rows).toContain(`  \x1b[2mnoted\x1b[0m    ${blue(8)} comment · from ${blue(3)} implement · the help drifts`);
      expect(rows).toContain(`  \x1b[31mhanded\x1b[0m   ${blue(5)} Fix Stage with a single retry · verify · 1 unmet`);
      expect(rows).toContain(`  released ${blue(6)} Rebase conflict resolution · rate limit at implement`);
      expect(rows).toContain(`  skipped  ${blue(40)} blocked`);
    });

    it("gives back the summary linked and uncoloured once its colour codes are taken out", () => {
      expect(withoutColour(coloured)).toBe(
        runSummary({
          credential: "subscription",
          version: VERSION,
          runId: "r1",
          durationMs: 0,
          outcomes: [
            { ...merged, notes: [{ origin: 3, stage: "implement", issue: 8, opened: false, summary: "the help drifts" }] },
            handed,
            released,
          ],
          stop: { reason: "frontier", blocked: [40] },
          paint: terminalPaint("acme/shop", false),
        }),
      );
      expect(withoutColour(coloured)).not.toBe(summary);
    });
  });

  it("draws its rule as ─ across a terminal that gives a width, and --- anywhere else", () => {
    const ruleAt = (width: number | undefined, paint?: Paint) =>
      runSummary({
        credential: "subscription",
        version: VERSION,
        runId: "r1",
        durationMs: 0,
        outcomes: [],
        stop: { reason: "frontier", blocked: [] },
        width,
        ...(paint === undefined ? {} : { paint }),
      }).split("\n")[0];

    expect(ruleAt(1)).toBe("─");
    expect(ruleAt(80)).toBe("─".repeat(80));
    expect(ruleAt(80, terminalPaint("acme/shop", true))).toBe(`\x1b[2m${"─".repeat(80)}\x1b[0m`);
    expect(ruleAt(80, terminalPaint("acme/shop", false))).toBe("─".repeat(80));
    expect(ruleAt(undefined)).toBe("---");
    expect(ruleAt(0)).toBe("---");
  });

  it("heads the summary with the version, the Run and how long it took", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 42 * 60_000,
      outcomes: [],
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary.split("\n")[1]).toBe(`ticket-runner ${VERSION} run r1 · 42m · subscription`);
  });

  it.each([
    [0, "0m"],
    [59_999, "0m"],
    [42 * 60_000 + 59_999, "42m"],
    [59 * 60_000 + 59_999, "59m"],
    [60 * 60_000, "1h 0m"],
    [84 * 60_000 + 40_000, "1h 24m"],
    [125 * 60_000, "2h 5m"],
  ])("writes a Run of %i ms as %s, in whole minutes cut down", (durationMs, written) => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs,
      outcomes: [],
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary.split("\n")[1]).toBe(`ticket-runner ${VERSION} run r1 · ${written} · subscription`);
  });

  /**
   * Above the header rather than below it: a Run that has been going all night
   * ends in a summary the human scrolls back to, and the line they most need
   * out of it is the one saying the pipeline they ran is not the current one.
   */
  it("puts the newer-version line at the head, above the header", () => {
    const newer = "A newer version is out: 0.5.0, and this is 0.4.0 — upgrade.";
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [],
      newer,
      stop: { reason: "frontier", blocked: [] },
    });

    const [rule, first, second] = summary.split("\n");
    expect(rule).toBe("---");
    expect(first).toBe(newer);
    expect(second).toBe(`ticket-runner ${VERSION} run r1 · 0m · subscription`);
  });

  it("heads the summary with the Run where no newer version is out", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [],
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary.split("\n")[1]).toBe(`ticket-runner ${VERSION} run r1 · 0m · subscription`);
  });

  it("lists merged, handed-off and skipped Tickets by number", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [merged, handed],
      stop: { reason: "frontier", blocked: [9] },
    });

    expect(summary).toContain("  merged   #3 Run: drain the Frontier (PR #12)");
    expect(summary).toContain("  handed   #5 Fix Stage with a single retry · verify · 1 unmet");
    expect(summary).toContain("  skipped  #9 blocked");
  });

  it("says a green Ticket on a Target that merges by hand is left to a human", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [{ ...handed, stage: "merge", failure: LEFT_TO_HUMAN, pullRequest: 12 }],
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary).toContain(
      "  handed   #5 Fix Stage with a single retry · merge · left to a human, as this repository merges by hand\n",
    );
  });

  it("says a hand-off a fault cut short did not finish, and names the fault", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [
        {
          ...handed,
          fault: {
            side: "github",
            command: "gh api --method POST repos/{owner}/{repo}/issues/5/labels",
            line: "gh: Bad Gateway (HTTP 502)",
          },
        },
      ],
      stop: {
        reason: "github",
        command: "gh api --method POST repos/{owner}/{repo}/issues/5/labels",
        line: "gh: Bad Gateway (HTTP 502)",
      },
    });

    expect(summary).toContain(
      "  handed   #5 Fix Stage with a single retry · verify · 1 unmet · hand-off cut short · GitHub failure\n",
    );
    expect(summary.trimEnd().split("\n").at(-1)).toBe("GitHub failure · gh: Bad Gateway (HTTP 502)");
  });

  it("gives an unexpected failure the command and how it exited, on one line", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [{ ...handed, stage: "rebase", failure: UNEXPECTED }],
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary).toContain(`  handed   #5 Fix Stage with a single retry · rebase · ${PULL_FAILED}\n`);
    expect(summary).not.toContain("Permission denied");
  });

  it.each(GH_BODIES)("gives a GitHub failure on $case its command and how it exited", (gh) => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [{ ...handed, stage: "pr", failure: failedPullRequest(gh.body) }],
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary).toContain(
      `  handed   #5 Fix Stage with a single retry · pr · ${ghFailed(gh.first)}\n`,
    );
    expect(summary).not.toContain("Bad Gateway");
    expect(summary).not.toContain("playwright");
  });

  it("says where the rate limit landed on a released Ticket", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [released],
      stop: { reason: "rate-limited" },
    });

    expect(summary).toContain("  released #6 Rebase conflict resolution · rate limit at implement");
  });

  it("says a transient API failure, not the rate limit, released a Ticket it stopped", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [{ ...released, stage: "verify", cause: "api-error" }],
      stop: { reason: "api-error" },
    });

    expect(summary).toContain("  released #6 Rebase conflict resolution · API failure at verify");
    expect(summary).not.toContain("rate limit");
    expect(summary.trimEnd().split("\n").at(-1)).toBe("API failure.");
  });

  it("says a failing base branch released a Ticket, and names it, the command and the commit last", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [
        {
          ...released,
          stage: "ci",
          cause: "failing-base",
          notes: [
            {
              origin: 6,
              stage: "pipeline",
              issue: 31,
              opened: false,
              summary: "The base branch `main` fails `npm test`.",
            },
          ],
        },
      ],
      stop: {
        reason: "failing-base",
        baseBranch: "main",
        commit: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
        command: "npm test",
      },
    });

    expect(summary.split("\n").slice(2, 4)).toEqual([
      "  released #6 Rebase conflict resolution · failing base branch at ci",
      "  noted    #31 comment · from #6 pipeline · The base branch `main` fails `npm test`.",
    ]);
    expect(summary).not.toContain("rate limit");
    expect(summary.trimEnd().split("\n").at(-1)).toBe(
      "Base branch `main` fails `npm test` at 1a2b3c4.",
    );
  });

  it.each([
    [
      "github",
      "GitHub failure",
      "gh api --method POST repos/{owner}/{repo}/pulls",
      "gh: Bad Gateway (HTTP 502)",
      "GitHub failure · gh: Bad Gateway (HTTP 502)",
    ],
    [
      "remote",
      "remote unreachable",
      "git pull --ff-only origin main",
      "`git pull --ff-only origin main` exited 1",
      "Remote unreachable · `git pull --ff-only origin main` exited 1",
    ],
  ] as const)("says a %s fault released a Ticket, and gives its one line after the cause's words last", (cause, words, command, line, last) => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [{ ...released, stage: "pr", cause, fault: { command, line } }],
      stop: { reason: cause, command, line },
    });

    expect(summary).toContain(`  released #6 Rebase conflict resolution · ${words} at pr`);
    expect(summary.trimEnd().split("\n").at(-1)).toBe(last);
  });

  it("names the guard that passed a candidate over", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [
        { outcome: "skipped", ticket: 7, title: "Progress comment", reason: "no-criteria" },
      ],
      stop: { reason: "frontier", blocked: [9] },
    });

    expect(summary).toContain("  skipped  #7 no-criteria");
    expect(summary).toContain("  skipped  #9 blocked");
  });

  it("says the Frontier is empty when nothing was left blocked", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [merged],
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary.trimEnd().split("\n").at(-1)).toBe("Frontier empty.");
  });

  it("says the Frontier is blocked when candidates were held back", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [],
      stop: { reason: "frontier", blocked: [9] },
    });

    expect(summary.trimEnd().split("\n").at(-1)).toBe("Frontier blocked.");
  });

  it("says the rate limit stopped a Run a Release ended", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [released],
      stop: { reason: "rate-limited" },
    });

    expect(summary.trimEnd().split("\n").at(-1)).toBe("Rate limited.");
  });

  it("says when the limit resets, in UTC to the minute, where the CLI said", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [released],
      stop: { reason: "rate-limited", resetsAt: "2026-09-19T17:40:59.000Z" },
    });

    expect(summary.trimEnd().split("\n").at(-1)).toBe(
      "Rate limited · resets 2026-09-19 17:40 UTC.",
    );
  });

  it("reports nothing but the released Ticket when the rate limit stopped the Run", () => {
    // A Run stopped this way cannot say a candidate was held back all Run, so
    // the stop carries no candidates to skip and the summary skips none.
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [released],
      stop: { reason: "rate-limited" },
    });

    expect(summary).not.toContain("skipped");
  });

  it("says when a Stop arrived and what its Lanes were finishing", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [merged, released],
      stop: { reason: "stopped", at: "2026-09-20T22:07:13.000Z", busy: [3, 6] },
    });

    expect(summary.trimEnd().split("\n").at(-1)).toBe("Stopped at 22:07 · finishing #3 #6.");
  });

  it("says no Lane was busy when the Stop arrived to an idle Run", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [],
      stop: { reason: "stopped", at: "2026-09-20T22:07:13.000Z", busy: [] },
    });

    expect(summary.trimEnd().split("\n").at(-1)).toBe("Stopped at 22:07 · nothing to finish.");
  });

  it("reports nothing but its own Lanes when a Stop ended the Run", () => {
    // Like a Run the limit stopped, it ended before it could say a candidate
    // was held back all Run, so it says nothing about one.
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [merged],
      stop: { reason: "stopped", at: "2026-09-20T22:07:13.000Z", busy: [3] },
    });

    expect(summary).not.toContain("skipped");
  });

  it("says so when a Run found nothing to take", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [],
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary).toContain("  nothing to do");
  });

  it("says why each Ticket a narrowed Run was given and never took was skipped", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [
        merged,
        { outcome: "skipped", ticket: 57, reason: "pull-request" },
        { outcome: "skipped", ticket: 99, reason: "no-issue" },
      ],
      stop: { reason: "frontier", blocked: [13] },
    });

    expect(summary.split("\n").slice(2, 6)).toEqual([
      "  merged   #3 Run: drain the Frontier (PR #12)",
      "  skipped  #57 pull-request",
      "  skipped  #99 no-issue",
      "  skipped  #13 blocked",
    ]);
  });

  describe("of a Run on the API key", () => {
    /** A summary of a Run started with `--api-key`, with nothing in it but what is given. */
    function onTheKey(overrides: Partial<Parameters<typeof runSummary>[0]> = {}): string {
      return runSummary({
        credential: "api-key",
        version: VERSION,
        runId: "r1",
        durationMs: 0,
        outcomes: [],
        stop: { reason: "frontier", blocked: [] },
        ...overrides,
      });
    }

    it("names the API key in its header, and what the Run spent on it", () => {
      const header = (billing: Partial<Billing>) =>
        onTheKey({ billing: { ...emptyBilling(), ...billing } }).split("\n")[1];

      expect(onTheKey().split("\n")[1]).toBe(`ticket-runner ${VERSION} run r1 · 0m · API key · $0.00`);
      expect(header({ spendUsd: 12.3449 })).toBe(
        `ticket-runner ${VERSION} run r1 · 0m · API key · $12.34`,
      );
      expect(header({ spendUsd: 12.34, spendUnreported: true })).toMatch(/ · API key · \$12\.34\+$/);
      expect(header({ spendUnreported: true })).toMatch(/ · API key · \$0\.00\+$/);
    });

    it("never says extra usage, which only a subscription has", () => {
      expect(onTheKey({ billing: { ...emptyBilling(), extraUsage: true } }).split("\n")[1]).toMatch(
        / · API key · \$0\.00$/,
      );
    });

    it("says a Ticket was released out of API budget, and ends on it", () => {
      const summary = onTheKey({
        outcomes: [{ ...released, cause: "out-of-budget" }],
        stop: { reason: "out-of-budget" },
      });

      expect(summary).toContain(
        "  released #6 Rebase conflict resolution · out of API budget at implement",
      );
      expect(summary.trimEnd().split("\n").at(-1)).toBe("Out of API budget.");
    });

    it("puts its rate limit down to the API's", () => {
      const summary = onTheKey({
        outcomes: [released],
        stop: { reason: "rate-limited", resetsAt: "2026-09-20T03:40:00.000Z" },
      });

      expect(summary).toContain("  released #6 Rebase conflict resolution · API rate limit at implement");
      expect(summary.trimEnd().split("\n").at(-1)).toBe(
        "API rate limited · resets 2026-09-20 03:40 UTC.",
      );
      expect(onTheKey({ outcomes: [released], stop: { reason: "rate-limited" } })).toMatch(
        /\nAPI rate limited\.\n$/,
      );
    });
  });

  it("names each Stage that ran on another credential, after its own Ticket's rows", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [merged, handed],
      billing: {
        ...emptyBilling(),
        strays: [
          { ticket: 5, stage: "verify", apiKeySource: "apiKeyHelper" },
          { ticket: 3, stage: "implement", apiKeySource: "ANTHROPIC_API_KEY", costUsd: 4.15 },
        ],
      },
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary.split("\n")[1]).toBe(`ticket-runner ${VERSION} run r1 · 0m · subscription`);
    expect(summary.split("\n").slice(2, 6)).toEqual([
      "  merged   #3 Run: drain the Frontier (PR #12)",
      "  billed   #3 implement · apiKeySource ANTHROPIC_API_KEY · $4.15",
      "  handed   #5 Fix Stage with a single retry · verify · 1 unmet",
      "  billed   #5 verify · apiKeySource apiKeyHelper",
    ]);
  });

  it("gives a stray Stage's figure on its row of an `--api-key` Run, apart from the spend", () => {
    const summary = runSummary({
      credential: "api-key",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [merged],
      billing: {
        ...emptyBilling(),
        spendUsd: 1,
        strays: [{ ticket: 3, stage: "verify", apiKeySource: "apiKeyHelper", costUsd: 0.5 }],
      },
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary.split("\n")[1]).toMatch(/ · API key · \$1\.00$/);
    expect(summary).toContain("  billed   #3 verify · apiKeySource apiKeyHelper · $0.50");
  });

  it("ends a stray Stage's figure `+` where it is only part of the Stage's", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [merged],
      billing: {
        ...emptyBilling(),
        strays: [
          { ticket: 3, stage: "verify", apiKeySource: "apiKeyHelper", costUsd: 0.5, costIncomplete: true },
        ],
      },
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary).toContain("  billed   #3 verify · apiKeySource apiKeyHelper · $0.50+");
  });

  it("says a subscription Run used extra usage, with no amount", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [],
      billing: { ...emptyBilling(), extraUsage: true, spendUsd: 3, spendUnreported: true },
      stop: { reason: "frontier", blocked: [] },
    });

    expect(summary.split("\n")[1]).toBe(
      `ticket-runner ${VERSION} run r1 · 0m · subscription · extra usage`,
    );
  });
});

describe("noteComment", () => {
  const note = {
    summary: "`tool sync --help` prints a dump in place of its help text.",
    evidence:
      "argparse reads the literal `50%` as %-formatting.\nThe string is at src/cli/sync.py:40.",
    impact: "every reader of that help text.",
    next: "write it as `50%%`.",
  };
  const subject = { origin: 12, stage: "verify" as const, note };

  it("opens with the marker, then where the Note came from", () => {
    expect(noteComment(subject).split("\n").slice(0, 2)).toEqual([NOTE_MARKER, "From #12 verify"]);
  });

  it("carries the summary in bold, then each part under a label of its own, in order", () => {
    expect(noteComment(subject)).toBe(
      [
        NOTE_MARKER,
        "From #12 verify",
        "",
        "**`tool sync --help` prints a dump in place of its help text.**",
        "",
        "**Evidence**: argparse reads the literal `50%` as %-formatting.",
        "The string is at src/cli/sync.py:40.",
        "",
        "**Impact**: every reader of that help text.",
        "",
        "**Next**: write it as `50%%`.",
        "",
      ].join("\n"),
    );
  });

  it("leaves out a part the Stage did not write", () => {
    const comment = noteComment({
      ...subject,
      note: { summary: note.summary, impact: note.impact },
    });

    expect(comment).toBe(
      `${NOTE_MARKER}\nFrom #12 verify\n\n**${note.summary}**\n\n**Impact**: ${note.impact}\n`,
    );
  });

  it("leaves out a part the Stage left blank, label and all", () => {
    const comment = noteComment({ ...subject, note: { ...note, evidence: " \n", next: "" } });

    expect(comment).not.toContain("**Evidence**");
    expect(comment).not.toContain("**Next**");
    expect(comment).toContain("**Impact**");
  });

  it("keeps the summary on one line, so its bold holds", () => {
    const comment = noteComment({ ...subject, note: { summary: "  the flag\n\nis wrong \n" } });

    expect(comment).toContain("\n**the flag is wrong**\n");
  });

  it.each(["summary", "evidence", "impact", "next"] as const)(
    "defuses a checkbox in the %s so no guard reads it as Acceptance Criteria",
    (part) => {
      const comment = noteComment({
        ...subject,
        note: { ...note, [part]: "- [ ] rename the flag" },
      });

      expect(comment).toContain("- \\[ \\] rename the flag");
      expect(new RegExp(UNCHECKED_BOX, "m").test(comment)).toBe(false);
    },
  );
});

describe("a Note that fell back to the standing Notes issue", () => {
  const subject = {
    origin: 10,
    stage: "fix" as const,
    note: {
      summary: "Nothing cleans up abandoned worktrees.",
      impact: "A Run leaks one per hand-off.",
    },
  };

  it("names the Ticket it was meant for, and why that Ticket did not get it", () => {
    const comment = noteComment({ ...subject, intended: 7, because: "is claimed" });

    expect(comment.split("\n")[1]).toBe("From #10 fix, meant for #7, which is claimed");
  });

  it("says only that the Ticket refused it when there is no reason to give", () => {
    const comment = noteComment({ ...subject, intended: 404 });

    expect(comment.split("\n")[1]).toBe(
      "From #10 fix, meant for #404, which would not take the comment",
    );
  });

  it("carries the Note under the provenance, checkboxes defused", () => {
    const comment = noteComment({
      ...subject,
      intended: 7,
      note: { ...subject.note, evidence: "todo\n- [ ] one" },
    });

    expect(comment).toContain("- \\[ \\] one");
    expect(new RegExp(UNCHECKED_BOX, "m").test(comment)).toBe(false);
  });
});

describe("failingBaseNote", () => {
  const subject = {
    origin: 6,
    baseBranch: "main",
    branch: "agent/6-x",
    commit: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
    command: "npm test",
    output: "FAIL src/date.test.ts\n  expected 2026 to be 2025\n",
    timedOut: false,
    onBranch: {
      point: "ci" as const,
      summary: "test failed",
      excerpt: "test\nFAIL src/clock.test.ts\n  2246 ms is not below 2000 ms",
    },
  };
  /** The same Note with the failing jobs' logs given. */
  const atCi = (excerpt: string) => ({
    ...subject,
    onBranch: { point: "ci" as const, summary: "test failed, lint cancelled", excerpt },
  });

  it("is the pipeline's Note: the failing Check, where it fails, and the tail of what it printed there and CI's logs on the branch", () => {
    expect(failingBaseNote(subject)).toBe(
      [
        NOTE_MARKER,
        "From the pipeline, releasing #6 at ci",
        "",
        "**The base branch `main` fails `npm test`.**",
        "",
        "**Evidence**: `npm test` failed in a clean worktree at 1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d, the merge-base of `agent/6-x` with `main`. The tail of its output:",
        "",
        "```",
        "FAIL src/date.test.ts",
        "  expected 2026 to be 2025",
        "```",
        "",
        "The branch's own failure, which need not be the same: CI on the pull request from `agent/6-x` reported test failed. The tail of the failing jobs' logs:",
        "",
        "```",
        "test",
        "FAIL src/clock.test.ts",
        "  2246 ms is not below 2000 ms",
        "```",
        "",
        "**Impact**: every Ticket whose branch inherits 1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d fails the same Check. #6 was released with its fix budget as it was, and the Run claimed no more Tickets.",
        "",
        "**Next**: mend `npm test` on `main`. The next Run takes the released Tickets up again from their state files, rebased onto `main` first.",
        "",
      ].join("\n"),
    );
  });

  it("summarises itself in the words its bold line carries", () => {
    expect(failingBaseSummary("main", "npm test")).toBe("The base branch `main` fails `npm test`.");
  });

  it("quotes only the last 40 lines, in a fence no backticks in them can close", () => {
    const lines = Array.from({ length: 50 }, (_, index) => `line ${index + 1}`);
    lines[45] = "```js";
    const note = failingBaseNote({ ...subject, output: lines.join("\n") });

    expect(note).not.toContain("line 10\n");
    expect(note).toContain("````\n… (10 earlier lines omitted)\nline 11\n");
    expect(note).toContain("line 50\n````");
  });

  /** What the Note quotes between its first fences, the merge-base's output. */
  const firstQuote = (note: string) => (/^```\n([\s\S]*?)\n```$/m.exec(note) as RegExpExecArray)[1] as string;

  it("quotes no more characters than the cap, saying what it left out, when the lines are long", () => {
    const error = `src/x.ts(1,1): error TS2322: Type '${"{ a: string; }".repeat(150)}' is not assignable.`;
    const output = Array.from({ length: 60 }, (_, index) => `${index + 1} ${error}`).join("\n");
    const note = failingBaseNote({ ...subject, output });

    const [omission, ...kept] = firstQuote(note).split("\n");
    expect(error.length).toBeGreaterThan(2_000);
    expect(omission).toBe("… (59 earlier lines omitted)");
    expect(kept.join("\n").length).toBeLessThanOrEqual(MAX_TAIL_CHARS);
    expect(kept.join("\n")).toMatch(/^60 src/);
    expect(note.length).toBeLessThan(65_536);
  });

  it("keeps the end of one line too long to quote whole, saying its start was cut", () => {
    const output = `${"x".repeat(5_000)}assertion failed`;
    const note = failingBaseNote({ ...subject, output });

    const [omission, ...kept] = firstQuote(note).split("\n");
    expect(omission).toBe("… (the start of this line omitted)");
    expect(kept.join("\n")).toBe(output.slice(-MAX_TAIL_CHARS));
  });

  it("says a Check the limit killed timed out, and one that printed nothing printed nothing", () => {
    const note = failingBaseNote({ ...atCi(""), output: " \n", timedOut: true });

    expect(note).toContain("`npm test` timed out in a clean worktree");
    expect(note).toContain("`main`. It printed nothing.");
    expect(note).not.toContain("```");
  });

  it("defuses a checkbox in the output it quotes, the merge-base's and CI's", () => {
    const note = failingBaseNote({ ...atCi("test\n* [ ] also"), output: "- [ ] todo\n" });

    expect(new RegExp(UNCHECKED_BOX, "m").test(note)).toBe(false);
  });

  it("names no Check on the branch, which the pipeline runs nowhere but at the merge-base", () => {
    const note = failingBaseNote(subject);

    expect(note).not.toMatch(/at checks|before their Checks|failed on `agent/);
  });

  it("quotes the failing jobs' logs for CI as a fix Stage would be handed them", () => {
    const excerpt = [
      "test",
      ...Array.from({ length: 40 }, (_, index) => `test line ${index + 1}`),
      "",
      "lint",
      "(the log was unavailable; the job is at https://github.com/o/r/actions/runs/1/job/2)",
    ].join("\n");
    const note = failingBaseNote(atCi(excerpt));

    expect(note).toContain(
      "The branch's own failure, which need not be the same: CI on the pull request from `agent/6-x` reported test failed, lint cancelled. The tail of the failing jobs' logs:",
    );
    expect(note).toContain(`\n\`\`\`\n${excerpt}\n\`\`\`\n`);
  });

  it("says CI had no log to quote when no failing check was an Actions job", () => {
    const note = failingBaseNote(atCi(""));

    expect(note).toContain(
      "CI on the pull request from `agent/6-x` reported test failed, lint cancelled. No failing job had a log to quote.",
    );
  });
});

describe("notesIssue", () => {
  it("opens under the one fixed title", () => {
    expect(notesIssue().title).toBe(NOTES_ISSUE_TITLE);
  });

  it("carries the marker it is found again by, on the first line of the body", () => {
    expect(notesIssue().body.split("\n")[0]).toBe(NOTES_ISSUE_MARKER);
  });

  it("is not signed with the Note comments' own marker", () => {
    expect(notesIssue().body).not.toContain(NOTE_MARKER);
  });

  it("tells triage what the issue is and how it is emptied", () => {
    const body = notesIssue().body;

    expect(body).toContain("arrives here as a comment");
    expect(body).toContain("close the issue");
  });

  it("recognises its own body again, and nothing else", () => {
    expect(isNotesIssue(notesIssue().body)).toBe(true);
    expect(isNotesIssue("Notes from the pipeline\n\nsomething a human wrote")).toBe(false);
    expect(isNotesIssue(`${NOTE_MARKER}\nFrom #10 fix\n`)).toBe(false);
  });
});

describe("Notes in a Run summary", () => {
  const merged = {
    outcome: "merged" as const,
    ticket: 3,
    title: "Run: drain the Frontier",
    branch: "agent/3-run-drain-the-frontier",
    pullRequest: 12,
    notes: [],
  };
  const handed = {
    outcome: "handed-off" as const,
    ticket: 5,
    title: "Fix Stage with a single retry",
    branch: "agent/5-fix-stage",
    stage: "verify" as const,
    failure: "1 unmet",
    notes: [],
  };
  const note = {
    origin: 3,
    stage: "implement" as const,
    issue: 8,
    opened: false,
    summary: "the CLI help drifts from the README",
  };

  it("follows the row of the Ticket whose Stage made it", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [{ ...merged, notes: [note] }, handed],
      stop: FRONTIER_EMPTY,
    });

    expect(summary.split("\n").slice(2, 5)).toEqual([
      "  merged   #3 Run: drain the Frontier (PR #12)",
      "  noted    #8 comment · from #3 implement · the CLI help drifts from the README",
      "  handed   #5 Fix Stage with a single retry · verify · 1 unmet",
    ]);
  });

  it("reports a Note the verify Stage made the way it reports the others", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [{ ...merged, notes: [{ ...note, stage: "verify" as const }] }],
      stop: FRONTIER_EMPTY,
    });

    expect(summary).toContain(
      "  noted    #8 comment · from #3 verify · the CLI help drifts from the README",
    );
  });

  it("says when the Note opened an issue of its own", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [
        { ...merged, notes: [{ ...note, issue: 31, opened: true, summary: "no cleanup" }] },
      ],
      stop: FRONTIER_EMPTY,
    });

    expect(summary).toContain("  noted    #31 new · from #3 implement · no cleanup");
  });

  it("leaves a long Note whole where there is no width, and cuts it at no fixed number of characters", () => {
    const long = `worktrees ${"pile ".repeat(40)}up`;
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [{ ...merged, notes: [{ ...note, summary: long }] }],
      stop: FRONTIER_EMPTY,
    });

    expect(summary).toContain(`  noted    #8 comment · from #3 implement · ${long}\n`);
  });

  it("gives a Note of several lines its first line alone", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [{ ...merged, notes: [{ ...note, summary: "first\nsecond" }] }],
      stop: FRONTIER_EMPTY,
    });

    expect(summary).toContain("  noted    #8 comment · from #3 implement · first\n");
    expect(summary).not.toContain("second");
  });

  it("cuts a noted row in Hangul at its end to the width in columns, a wide character counting two", () => {
    const summary = runSummary({
      credential: "subscription",
      version: VERSION,
      runId: "r1",
      durationMs: 0,
      outcomes: [{ ...merged, notes: [{ ...note, summary: "가져오기 호출에 거절을 다루는 테스트가 없고 오류 메시지가 사용자에게 보이지 않습니다" }] }],
      stop: FRONTIER_EMPTY,
      width: 80,
    });

    const row = summary.split("\n").find((line) => line.includes("noted")) as string;
    expect(columns(row)).toBeLessThanOrEqual(80);
    expect(columns(row)).toBeGreaterThanOrEqual(79);
    expect(row.startsWith("  noted    #8 comment · from #3 implement · 가져오기 호출에")).toBe(true);
    expect(row.endsWith("\u2026")).toBe(true);
  });

  describe("with every #N handed through a link", () => {
    /** `#<n>` as a terminal is handed it, a link to that issue on `acme/shop`. */
    function link(number: number): string {
      return `\x1b]8;;https://github.com/acme/shop/issues/${number}\x1b\\#${number}\x1b]8;;\x1b\\`;
    }

    /**
     * The `noted` row a Note with `summary` gets in a linked summary, and in a
     * plain one, in a terminal that leaves the Note forty columns.
     */
    function notedRow(summary: string): { linked: string; plain: string } {
      const rows = [undefined, terminalPaint("acme/shop", false)].map(
        (paint) =>
          runSummary({
            credential: "subscription",
            version: VERSION,
            runId: "r1",
            durationMs: 0,
            outcomes: [{ ...merged, notes: [{ ...note, summary }] }],
            stop: FRONTIER_EMPTY,
            width: 84,
            ...(paint === undefined ? {} : { paint }),
          })
            .split("\n")
            .find((line) => line.includes("noted")) as string,
      );
      return { plain: rows[0] as string, linked: rows[1] as string };
    }

    const prefix = `  noted    ${link(8)} comment · from ${link(3)} implement · `;

    it("links a whole number the ellipsis follows, keeping the space the cut lands after", () => {
      const { linked, plain } = notedRow("the help drifts from READMEs, see #128 and the rest of it");

      expect(plain).toBe("  noted    #8 comment · from #3 implement · the help drifts from READMEs, see #128 \u2026");
      expect(linked).toBe(`${prefix}the help drifts from READMEs, see ${link(128)} \u2026`);
    });

    it("links a whole number the cut ends on", () => {
      const { linked } = notedRow("the help drifts from READMEs, see #1283 and more");

      expect(linked).toBe(`${prefix}the help drifts from READMEs, see ${link(1283)}\u2026`);
    });

    it("leaves a number the ellipsis cuts short plain, since it may be another one", () => {
      const { linked, plain } = notedRow("the help drifts from READMEs, see #12834 too");

      expect(plain.endsWith("see #1283\u2026")).toBe(true);
      expect(linked).toBe(`${prefix}the help drifts from READMEs, see #1283\u2026`);
    });

    it("leaves a # the ellipsis cuts from its number plain", () => {
      const { linked, plain } = notedRow("the help drifts from READMEs, see all #12");

      expect(plain.endsWith("all #\u2026")).toBe(true);
      expect(linked).toBe(`${prefix}the help drifts from READMEs, see all #\u2026`);
    });

    it("links a number a Note quotes with an ellipsis of its own", () => {
      const { linked } = notedRow("see #12\u2026 more");

      expect(linked).toBe(`${prefix}see ${link(12)}\u2026 more`);
    });

    it("links every other line of the summary", () => {
      const summary = runSummary({
        credential: "subscription",
        version: VERSION,
        runId: "r1",
        durationMs: 0,
        outcomes: [merged, handed],
        stop: { ...FRONTIER_EMPTY, blocked: [40] },
        newer: "ticket-runner 9.9.9 is out, see #77",
        paint: (line) => linkNumbers(line, "acme/shop"),
      });

      expect(summary).toContain(`see ${link(77)}\n`);
      expect(summary).toContain(`  merged   ${link(3)} Run: drain the Frontier (PR ${link(12)})\n`);
      expect(summary).toContain(`  handed   ${link(5)} Fix Stage`);
      expect(summary).toContain(`  skipped  ${link(40)} blocked\n`);
    });
  });

  it("says nothing extra for a Ticket whose Stages found nothing", () => {
    const summary = runSummary({ credential: "subscription", version: VERSION, runId: "r1", durationMs: 0, outcomes: [merged], stop: FRONTIER_EMPTY });

    expect(summary).not.toContain("noted");
  });
});
