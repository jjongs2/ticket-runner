import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { Config } from "./config.js";
import { type Credential, emptyBilling } from "./credential.js";
import { BaseBranchChecks } from "./failing-base.js";
import { Landing } from "./landing.js";
import { LiveStatus } from "./live-status.js";
import { StandingNotes } from "./notes.js";
import type { Pipeline } from "./orchestrator.js";
import { OutsideFault } from "./outside-fault.js";
import type { TicketState } from "./ports/workspace.js";
import { type RunResult, processRun } from "./run.js";
import { StopSignal } from "./stop.js";
import { lineColour } from "./terminal-colour.js";
import { FakeClock } from "./testing/clock.js";
import {
  FAKE_PLUGIN_DIR,
  FakeAgentRunner,
  FakeTracker,
  FakeWorkspace,
  stageResult,
} from "./testing/fakes.js";
import { Hold } from "./testing/hold.js";
import { settle } from "./testing/settle.js";

/** CI that went red on a Ticket's pull request, which is what fails a branch now. */
const RED_CI = { state: "failed", summary: "test failed", excerpt: "test\n1 test failed" } as const;

/**
 * Park one Ticket's verify Stage, and only that one, until the test lets go,
 * then answer it with `result`: the other Lanes' verify Stages run as usual.
 */
function verifyOf(ticket: number, result: ReturnType<typeof stageResult>): Hold {
  const hold = new Hold();
  const run = runner.run.bind(runner);
  runner.run = async (request) => {
    if (request.stage !== "verify" || !request.cwd.endsWith(`ticket-${ticket}`)) return run(request);
    runner.requests.push(request);
    await hold.reached();
    return result;
  };
  return hold;
}

function config(): Config {
  return {
    lanes: 1,
    checks: ["npm test"],
    merge: true,
    checksNamed: false,
    stages: {
      implement: {
        model: "claude-opus-5-5",
        effort: "high",
        maxMinutes: 60,
        extraPrompt: "",
      },
      verify: {
        model: "claude-opus-5-5",
        effort: "high",
        maxMinutes: 20,
        extraPrompt: "",
      },
      fix: {
        model: "claude-opus-5-5",
        effort: "high",
        maxMinutes: 40,
        extraPrompt: "",
      },
      conflict: {
        model: "claude-opus-5-5",
        effort: "high",
        maxMinutes: 30,
        extraPrompt: "",
      },
      pr: {
        model: "claude-opus-5-5",
        effort: "high",
        maxMinutes: 20,
        extraPrompt: "",
      },
    },
    permissionMode: "auto",
    ciTimeoutMinutes: 30,
    ciGraceMinutes: 5,
    checkTimeoutMinutes: 15,
    labels: {
      needsTriage: "needs-triage",
      needsInfo: "needs-info",
      readyForAgent: "ready-for-agent",
      readyForHuman: "ready-for-human",
      wontfix: "wontfix",
      inProgress: "in-progress",
    },
  };
}

/** The version this Run is, as the CLI resolves it once and hands it down. */
const VERSION = "0.4.0+331d79c";

const PASSING_VERDICT = {
  criteria: [{ number: 1, status: "met", evidence: "npm test is green" }],
  pass: true,
};

let tracker: FakeTracker;
let runner: FakeAgentRunner;
let workspace: FakeWorkspace;
let logged: string[];
/** The repo root the Run is given; nothing under it is read or written. */
const repoRoot = "/repo";

beforeEach(() => {
  tracker = new FakeTracker();
  runner = new FakeAgentRunner({ verify: stageResult({ result: PASSING_VERDICT }) });
  workspace = new FakeWorkspace();
  logged = [];
});

/**
 * A Run with `lanes` Lanes, which is one unless the test is about the others,
 * on the subscription unless the test is about the API key.
 */
function pipeline(lanes = 1, credential: Credential = "subscription"): Pipeline {
  return {
    tracker,
    runner,
    workspace,
    config: { ...config(), lanes },
    repoRoot,
    runId: "run-1",
    version: VERSION,
    credential,
    pluginDir: FAKE_PLUGIN_DIR,
    billing: emptyBilling(),
    baseBranch: "main",
    landing: new Landing(),
    standingNotes: new StandingNotes(),
    baseChecks: new BaseBranchChecks(),
    selfHosted: false,
    transcriptHome: "remote",
    log: (line) => logged.push(line),
  };
}

/** The Tickets a Run took, in the order it took them. */
function processed(): number[] {
  return tracker.calls
    .filter((call) => call.startsWith("assign:"))
    .map((call) => Number.parseInt(call.split(":")[1] as string, 10));
}

/** How many times the Run listed the Frontier. */
function listings(): number {
  return tracker.calls.filter((call) => call === "listCandidates:ready-for-agent").length;
}

/** Where this Ticket's worktree is, under the repo root the Run was given. */
function worktreeOf(ticket: number): string {
  return join(repoRoot, ".worktrees", `ticket-${ticket}`);
}

/** Exactly what a killed Run leaves: the claim, the worktree, the state file. */
function stranded(ticket: number, overrides: Partial<TicketState> = {}): void {
  const state: TicketState = {
    ticket,
    branch: `agent/${ticket}`,
    state: "implemented",
    fixUsed: false,
    runId: "run-0",
    updatedAt: "2026-09-17T09:00:00.000Z",
    ...overrides,
  };
  tracker.addIssue({ number: ticket, assignees: ["pipeline-user"], labels: ["in-progress"] });
  workspace.worktrees.set(worktreeOf(ticket), state.branch);
  workspace.recordState(state);
}

describe("draining the Frontier", () => {
  it("takes every unclaimed ready-for-agent Ticket, lowest number first", async () => {
    for (const number of [7, 4, 5]) tracker.addIssue({ number });

    const result = await processRun(pipeline());

    expect(processed()).toEqual([4, 5, 7]);
    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual([
      "merged",
      "merged",
      "merged",
    ]);
  });

  it("leaves an issue without the ready-for-agent label alone", async () => {
    tracker.addIssue({ number: 4, labels: ["needs-triage"] });
    tracker.addIssue({ number: 5 });

    await processRun(pipeline());

    expect(processed()).toEqual([5]);
  });

  it("leaves a Ticket somebody else has already claimed alone", async () => {
    tracker.addIssue({ number: 4, assignees: ["octocat"] });
    tracker.addIssue({ number: 5 });

    await processRun(pipeline());

    expect(processed()).toEqual([5]);
  });

  it("does nothing when the Frontier is empty", async () => {
    const result = await processRun(pipeline());

    expect(result).toEqual({ outcomes: [], stop: { reason: "frontier", blocked: [] } });
    expect(runner.requests).toEqual([]);
  });

  it("processes one Ticket at a time, finishing each before claiming the next", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });

    await processRun(pipeline());

    expect(workspace.calls.filter((call) => call.startsWith("createWorktree"))).toEqual([
      "createWorktree:agent/4",
      "createWorktree:agent/5",
    ]);
    expect(tracker.calls.indexOf("squashMerge:100")).toBeLessThan(
      tracker.calls.indexOf("assign:5:pipeline-user"),
    );
  });

  it("runs each Ticket through the same claim-to-merge flow", async () => {
    tracker.addIssue({ number: 4 });

    await processRun(pipeline());

    expect(runner.stages()).toEqual(["implement", "verify"]);
    expect(tracker.calls).toContain("addLabel:4:in-progress");
    expect(tracker.calls).toContain("removeLabel:4:ready-for-agent");
    expect(tracker.pullRequest(100).merged).toBe(true);
  });
});

describe("blocked candidates", () => {
  it("excludes a Ticket with at least one open native blocker", async () => {
    tracker.addIssue({ number: 4 });
    tracker.openBlockers.set(4, 1);
    tracker.addIssue({ number: 5 });

    const result = await processRun(pipeline());

    expect(processed()).toEqual([5]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [4] });
  });

  it("includes a Ticket whose native blockers have all closed", async () => {
    tracker.addIssue({ number: 4 });
    tracker.openBlockers.set(4, 0);

    const result = await processRun(pipeline());

    expect(processed()).toEqual([4]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [] });
  });

  it("ends the Run when every remaining candidate is blocked", async () => {
    for (const number of [4, 6]) {
      tracker.addIssue({ number });
      tracker.openBlockers.set(number, 1);
    }

    const result = await processRun(pipeline());

    expect(processed()).toEqual([]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [4, 6] });
    expect(runner.requests).toEqual([]);
  });
});

describe("candidates a guard rejected", () => {
  it("passes one over and takes the next Ticket", async () => {
    tracker.addIssue({ number: 4, body: "no criteria here" });
    tracker.addIssue({ number: 5 });

    const result = await processRun(pipeline());

    expect(processed()).toEqual([5]);
    expect(result.outcomes[0]).toEqual({
      outcome: "skipped",
      ticket: 4,
      title: "Ticket 4",
      reason: "no-criteria",
    });
  });

  it("does not meet the same rejected candidate twice in one Run", async () => {
    // Only the Spec loses its label, so the rest stay on the Frontier all Run.
    tracker.addIssue({ number: 4, body: "no criteria here" });

    const result = await processRun(pipeline());

    expect(result.outcomes).toHaveLength(1);
    expect(tracker.comments).toHaveLength(1);
  });

  it("reports every rejected candidate with its reason", async () => {
    tracker.addIssue({ number: 4, subIssues: 2 });
    tracker.addIssue({ number: 5, body: "- [ ] it works\n\nBlocked by: #99\n" });
    tracker.addIssue({ number: 6 });

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([
      { outcome: "skipped", ticket: 4, title: "Ticket 4", reason: "spec" },
      { outcome: "skipped", ticket: 5, title: "Ticket 5", reason: "body-only-blockers" },
      expect.objectContaining({ outcome: "merged", ticket: 6 }),
    ]);
    expect(logged).toContain("#4 skipped · spec");
  });

  it("ends the Run when every candidate was rejected", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number, body: "no criteria here" });

    const result = await processRun(pipeline());

    expect(processed()).toEqual([]);
    expect(runner.requests).toEqual([]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [] });
  });
});

describe("a Ticket that fails", () => {
  beforeEach(() => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    tracker.ci = RED_CI;
  });

  it("does not stop the Run", async () => {
    const result = await processRun(pipeline());

    expect(processed()).toEqual([4, 5]);
    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual([
      "handed-off",
      "handed-off",
    ]);
  });

  it("is never picked up again, even when the relabel did not land", async () => {
    // A hand-off leaves the Ticket unassigned, so only the relabel keeps it off
    // the next Frontier. A Run must not spin on one when that write is lost.
    tracker.removeLabel = async () => {};

    const result = await processRun(pipeline());

    expect(processed()).toEqual([4, 5]);
    expect(result.outcomes).toHaveLength(2);
  });
});

/**
 * A Ticket a Run on one Host left, taken up by a Run on another: the state and
 * the branch are on the remote, and this Host has no worktree of it at all.
 */
describe("a Ticket another Host left", () => {
  /** Carry on as a Run on another Host, which shares only the remote with this one. */
  function moveToAnotherHost(): void {
    workspace = workspace.anotherHost();
  }

  it("is swept up when stranded there, and resumed from its branch on the remote", async () => {
    stranded(4);
    workspace.remoteBranches.add("agent/4");
    moveToAnotherHost();

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([expect.objectContaining({ outcome: "merged", ticket: 4 })]);
    expect(runner.stages()).toEqual(["verify"]);
    expect(workspace.calls).toContain("worktreeFromRemote:agent/4");
    expect(workspace.calls).not.toContain("createWorktree:agent/4");
  });

  it("is resumed through the Frontier from what it reached when released there", async () => {
    tracker.addIssue({ number: 4 });
    runner.queue("verify", { ok: false, failure: "rate-limited" });
    expect((await processRun(pipeline())).outcomes).toEqual([
      expect.objectContaining({ outcome: "released", ticket: 4 }),
    ]);
    moveToAnotherHost();

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([expect.objectContaining({ outcome: "merged", ticket: 4 })]);
    // One implement Stage across both Hosts, which is the whole of what the
    // state on the remote saves.
    expect(runner.stages()).toEqual(["implement", "verify", "verify"]);
    expect(workspace.calls).not.toContain("createWorktree:agent/4");
    expect(workspace.states.has(4)).toBe(false);
  });

  it("is resumed through the Frontier from what it reached when handed off there and handed back", async () => {
    tracker.addIssue({ number: 4 });
    tracker.queueCi(RED_CI);
    expect((await processRun(pipeline())).outcomes).toEqual([
      expect.objectContaining({ outcome: "handed-off", ticket: 4 }),
    ]);
    tracker.issue(4).labels = ["ready-for-agent"];
    moveToAnotherHost();

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([
      expect.objectContaining({ outcome: "merged", ticket: 4, pullRequest: 100 }),
    ]);
    expect(runner.stages()).toEqual(["implement", "verify", "fix", "verify"]);
    expect(workspace.calls).not.toContain("createWorktree:agent/4");
  });
});

describe("the time a rate-limited Run says the limit resets", () => {
  const RESETS_AT = "2026-09-19T17:40:00.000Z";

  it("is the one the Stage the limit stopped was told", async () => {
    tracker.addIssue({ number: 4 });
    runner.queue("implement", { ok: false, failure: "rate-limited", limitResetsAt: RESETS_AT });

    const result = await processRun(pipeline());

    expect(result.stop).toEqual({ reason: "rate-limited", resetsAt: RESETS_AT });
  });

  it("is taken from a later Lane the limit stopped when the first was told none", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "rate-limited" });
    runner.queue("implement", { ok: false, failure: "rate-limited", limitResetsAt: RESETS_AT });

    const result = await processRun(pipeline(2));

    expect(result.stop).toEqual({ reason: "rate-limited", resetsAt: RESETS_AT });
    expect(logged.filter((line) => line.includes("stopped the run"))).toHaveLength(1);
  });
});

describe("which Release a Run ends on when its Releases differ", () => {
  const RESETS_AT = "2026-09-19T17:40:00.000Z";

  /** Each released Ticket's number with the cause its own row carries. */
  function causes(outcomes: RunResult["outcomes"]) {
    return outcomes.map((outcome) => [
      outcome.ticket,
      outcome.outcome === "released" ? outcome.cause : outcome.outcome,
    ]);
  }

  it("ends on the rate limit and when it resets, each Ticket keeping its own cause", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "api-error" });
    runner.queue("implement", { ok: false, failure: "rate-limited", limitResetsAt: RESETS_AT });

    const result = await processRun(pipeline(2));

    expect(result.stop).toEqual({ reason: "rate-limited", resetsAt: RESETS_AT });
    expect(causes(result.outcomes)).toEqual([
      [4, "api-error"],
      [5, "rate-limited"],
    ]);
    // The line stays with the Release that first stopped the Run.
    expect(logged.filter((line) => line.includes("stopped the run"))).toEqual([
      "#4 stopped the run · API failure",
    ]);
  });

  it("ends on the rate limit with no reset time where the Stage was told none", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "api-error" });
    runner.queue("implement", { ok: false, failure: "rate-limited" });

    const result = await processRun(pipeline(2));

    expect(result.stop).toEqual({ reason: "rate-limited" });
  });

  it("takes the reset time from a still later Lane the limit stopped", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "api-error" });
    runner.queue("implement", { ok: false, failure: "rate-limited" });
    runner.queue("implement", { ok: false, failure: "rate-limited", limitResetsAt: RESETS_AT });

    const result = await processRun(pipeline(3));

    expect(causes(result.outcomes)).toEqual([
      [4, "api-error"],
      [5, "rate-limited"],
      [6, "rate-limited"],
    ]);
    expect(result.stop).toEqual({ reason: "rate-limited", resetsAt: RESETS_AT });
  });

  it("stays on the rate limit when the API failure came second", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "rate-limited", limitResetsAt: RESETS_AT });
    runner.queue("implement", { ok: false, failure: "api-error" });

    const result = await processRun(pipeline(2));

    expect(causes(result.outcomes)).toEqual([
      [4, "rate-limited"],
      [5, "api-error"],
    ]);
    expect(result.stop).toEqual({ reason: "rate-limited", resetsAt: RESETS_AT });
  });

  it("stays on a failing base branch when the rate limit came second", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    // #4's CI goes red and its merge-base fails the Check; #5 waits at verify
    // until #4 has stopped the Run, and the rate limit stops it there.
    tracker.queueCi(RED_CI);
    workspace.failBaseCheck("npm test", "FAIL src/date.test.ts");
    const verifying = verifyOf(5, stageResult({ ok: false, failure: "rate-limited", limitResetsAt: RESETS_AT }));

    const run = processRun(pipeline(2));
    await verifying.started();
    await settle();
    verifying.release();
    const result = await run;

    expect(causes(result.outcomes)).toEqual([
      [4, "failing-base"],
      [5, "rate-limited"],
    ]);
    expect(result.stop).toEqual({
      reason: "failing-base",
      baseBranch: "main",
      commit: workspace.mergeBaseCommit,
      command: "npm test",
    });
  });
});

describe("a Ticket a transient API failure released", () => {
  beforeEach(() => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "api-error" });
  });

  it("ends the Run, which claims no further Ticket", async () => {
    const result = await processRun(pipeline());

    expect(processed()).toEqual([4]);
    expect(result.outcomes).toEqual([
      expect.objectContaining({ outcome: "released", ticket: 4, cause: "api-error" }),
    ]);
    expect(workspace.calls).not.toContain("createWorktree:agent/5");
  });

  it("says an API failure ended the Run, not the rate limit", async () => {
    const result = await processRun(pipeline());

    expect(result.stop).toEqual({ reason: "api-error" });
    expect(logged).toContain("#4 stopped the run · API failure");
    expect(lineColour("#4 stopped the run · API failure")).toBeUndefined();
  });
});

describe("a Ticket whose API key ran out of budget", () => {
  const RESETS_AT = "2026-09-19T17:40:00.000Z";

  /** Each Ticket's number with the cause its own row carries. */
  function causes(outcomes: RunResult["outcomes"]) {
    return outcomes.map((outcome) => [
      outcome.ticket,
      outcome.outcome === "released" ? outcome.cause : outcome.outcome,
    ]);
  }

  it("ends the Run, which claims no further Ticket", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "out-of-budget" });

    const result = await processRun(pipeline(1, "api-key"));

    expect(processed()).toEqual([4]);
    expect(result.stop).toEqual({ reason: "out-of-budget" });
    expect(logged).toContain("#4 stopped the run · out of API budget");
  });

  it.each([
    ["the rate limit", { failure: "rate-limited", limitResetsAt: RESETS_AT }],
    ["an API failure", { failure: "api-error" }],
  ] as const)("outranks %s that came first", async (_, first) => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, ...first });
    runner.queue("implement", { ok: false, failure: "out-of-budget" });

    const result = await processRun(pipeline(2, "api-key"));

    expect(causes(result.outcomes)).toEqual([
      [4, first.failure],
      [5, "out-of-budget"],
    ]);
    expect(result.stop).toEqual({ reason: "out-of-budget" });
  });

  it("is not outranked by a rate limit that came second, even one told when it resets", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "out-of-budget" });
    runner.queue("implement", { ok: false, failure: "rate-limited", limitResetsAt: RESETS_AT });

    const result = await processRun(pipeline(2, "api-key"));

    expect(result.stop).toEqual({ reason: "out-of-budget" });
  });

  it("leaves a failing base branch that came first where it is", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    tracker.queueCi(RED_CI);
    workspace.failBaseCheck("npm test", "FAIL src/date.test.ts");
    const verifying = verifyOf(5, stageResult({ ok: false, failure: "out-of-budget" }));

    const run = processRun(pipeline(2, "api-key"));
    await verifying.started();
    await settle();
    verifying.release();
    const result = await run;

    expect(causes(result.outcomes)).toEqual([
      [4, "failing-base"],
      [5, "out-of-budget"],
    ]);
    expect(result.stop).toMatchObject({ reason: "failing-base" });
  });
});

describe("a Ticket the rate limit released on a Run on the API key", () => {
  it("says the API's rate limit stopped the Run", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "rate-limited" });

    await processRun(pipeline(1, "api-key"));

    expect(logged).toContain("#4 stopped the run · API rate limit");
  });
});

describe("a Ticket released over a failing base branch", () => {
  beforeEach(() => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    tracker.ci = RED_CI;
    workspace.failBaseCheck("npm test", "FAIL src/date.test.ts");
  });

  it("ends the Run, which claims no further Ticket", async () => {
    const result = await processRun(pipeline());

    expect(processed()).toEqual([4]);
    expect(result.outcomes).toEqual([
      expect.objectContaining({ outcome: "released", ticket: 4, cause: "failing-base" }),
    ]);
    expect(workspace.calls).not.toContain("createWorktree:agent/5");
  });

  it("says the base branch, the Check and the merge-base ended the Run", async () => {
    const result = await processRun(pipeline());

    expect(result.stop).toEqual({
      reason: "failing-base",
      baseBranch: "main",
      commit: workspace.mergeBaseCommit,
      command: "npm test",
    });
    expect(logged).toContain("#4 stopped the run · failing base branch");
  });
});

describe("a Ticket the rate limit released", () => {
  beforeEach(() => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    // Only the first implement Stage is stopped. Nothing else has to be: the
    // limit that stopped it would stop #5 too, so the Run never reaches it.
    runner.queue("implement", { ok: false, failure: "rate-limited" });
  });

  it("ends the Run, which claims no further Ticket", async () => {
    const result = await processRun(pipeline());

    expect(processed()).toEqual([4]);
    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual(["released"]);
    expect(workspace.calls).not.toContain("createWorktree:agent/5");
    expect(runner.stages()).toEqual(["implement"]);
  });

  it("says the limit ended the Run, not the Frontier", async () => {
    const result = await processRun(pipeline());

    expect(result.stop).toEqual({ reason: "rate-limited" });
    expect(logged).toContain("#4 stopped the run · rate limit");
    // Every line a Run logs about a Ticket leads with that Ticket's number,
    // this one included, so interleaved Lanes stay readable one at a time.
    for (const line of logged) expect(line).toMatch(/^#\d+ /);
  });

  it("says nothing about a candidate a blocker held back as it stopped", async () => {
    tracker.addIssue({ number: 6 });
    tracker.openBlockers.set(6, 1);

    const result = await processRun(pipeline());

    // #6 is never judged, so the Run cannot say a blocker held it back all Run:
    // the stop it reports carries no candidates for the summary to skip.
    expect(result.stop).toEqual({ reason: "rate-limited" });
  });

  it("hands nothing over, which is the whole of what the exit code reads", async () => {
    const result = await processRun(pipeline());

    expect(result.outcomes.some((outcome) => outcome.outcome === "handed-off")).toBe(false);
  });

  it("leaves both Tickets to the Run started once the limit has reset", async () => {
    await processRun(pipeline());

    expect(tracker.issue(4).labels).toEqual(["ready-for-agent"]);
    expect(tracker.issue(5).labels).toEqual(["ready-for-agent"]);
    expect(tracker.issue(5).assignees).toEqual([]);
  });
});

describe("a Ticket that throws", () => {
  it("still reports the Notes it had already routed", async () => {
    tracker.addIssue({ number: 4 });
    runner.queue("implement", stageResult({ result: { notes: [{ summary: "no cleanup" }] } }));
    // The Notes are routed first; the Ticket then fails, and the hand-off's own
    // writes are outside processTicket's net, so the tracker going down there
    // throws past the outcome the Notes would otherwise have ridden out on.
    // Only #4 refuses comments: the standing Notes issue has to take the Note
    // for there to be a routed one left to report.
    runner.queue("verify", stageResult({ ok: false, failure: "nonzero-exit" }));
    const comment = tracker.comment.bind(tracker);
    tracker.comment = async (number, body) => {
      if (number === 4) throw new Error("gh: connection reset");
      return await comment(number, body);
    };

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([
      {
        outcome: "handed-off",
        ticket: 4,
        title: "Ticket 4",
        branch: "agent/4",
        // `take` catches what processTicket could not, so it can only blame setup.
        stage: "setup",
        failure: "gh: connection reset",
        notes: [
          { origin: 4, stage: "implement", issue: 200, opened: true, summary: "no cleanup" },
        ],
      },
    ]);
  });

  it("is reported as handed off and the Run carries on", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    // The claim is outside processTicket's own hand-off net, so a tracker that
    // goes down there throws all the way out.
    const assign = tracker.assign.bind(tracker);
    tracker.assign = async (number, user) => {
      if (number === 4) throw new Error("gh: connection reset");
      return assign(number, user);
    };

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([
      {
        outcome: "handed-off",
        ticket: 4,
        title: "Ticket 4",
        branch: "agent/4",
        stage: "setup",
        failure: "gh: connection reset",
        notes: [],
      },
      expect.objectContaining({ outcome: "merged", ticket: 5 }),
    ]);
    expect(logged).toContain("#4 failed outside the hand-off path: gh: connection reset");
  });

  it("is never retried in the same Run", async () => {
    tracker.addIssue({ number: 4 });
    tracker.assign = async () => {
      throw new Error("gh: connection reset");
    };

    const result = await processRun(pipeline());

    expect(result.outcomes).toHaveLength(1);
  });
});

describe("recomputing the Frontier", () => {
  it("picks up a Ticket the previous merge unblocked", async () => {
    tracker.addIssue({ number: 4 });
    tracker.addIssue({ number: 6 });
    tracker.openBlockers.set(6, 1);
    // #6's blocker closes the moment #4 merges.
    tracker.onSquashMerge = () => tracker.openBlockers.set(6, 0);

    const result = await processRun(pipeline());

    expect(processed()).toEqual([4, 6]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [] });
  });

  it("pulls the base branch before the next Ticket's worktree is created", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });

    await processRun(pipeline());

    const pull = workspace.calls.indexOf("pullBase");
    expect(pull).toBeGreaterThan(-1);
    expect(pull).toBeLessThan(workspace.calls.indexOf("createWorktree:agent/5"));
  });
});

/**
 * The sweep a Run does before it touches the Frontier: the Tickets a Run that
 * never came back left claimed, which nothing else would ever pick up.
 */
describe("stranded Tickets", () => {
  it("resumes one the Frontier could never have offered", async () => {
    stranded(4);

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([expect.objectContaining({ outcome: "merged", ticket: 4 })]);
    expect(runner.stages()).toEqual(["verify"]);
    expect(workspace.calls).not.toContain("createWorktree:agent/4");
  });

  it("resumes every one of them, in ascending number, before computing the Frontier", async () => {
    stranded(9);
    stranded(4);
    tracker.addIssue({ number: 6 });

    const result = await processRun(pipeline());

    expect(result.outcomes.map((outcome) => outcome.ticket)).toEqual([4, 9, 6]);
    // The Frontier is not even asked for until the sweep is done.
    expect(tracker.calls.indexOf("listCandidates:ready-for-agent")).toBeGreaterThan(
      tracker.calls.indexOf("squashMerge:101"),
    );
  });

  it("works on the branch each state file names, not one derived from the title", async () => {
    stranded(4, { branch: "agent/4-what-it-was-called-then" });

    await processRun(pipeline());

    expect(workspace.pushes.map((push) => push.branch)).toEqual([
      "agent/4-what-it-was-called-then",
    ]);
  });

  it("keeps the claim each one already has", async () => {
    stranded(4);

    await processRun(pipeline());

    expect(tracker.calls).not.toContain("assign:4:pipeline-user");
    expect(tracker.calls).not.toContain("addLabel:4:in-progress");
  });

  it("ends the Run when one it resumed is released, before the Frontier is computed", async () => {
    stranded(4);
    stranded(9);
    tracker.addIssue({ number: 6 });
    runner.queue("verify", { ok: false, failure: "rate-limited" });

    const result = await processRun(pipeline());

    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual(["released"]);
    expect(result.stop).toEqual({ reason: "rate-limited" });
    expect(tracker.issue(4).labels).toEqual(["ready-for-agent"]);
    // #9 keeps the claim that makes it stranded, and its state keeps the work,
    // so the next Run sweeps it up exactly as this one found it.
    expect(tracker.issue(9).assignees).toEqual(["pipeline-user"]);
    expect(workspace.states.has(9)).toBe(true);
    // No candidate is listed, let alone taken.
    expect(tracker.calls).not.toContain("listCandidates:ready-for-agent");
    expect(processed()).toEqual([]);
  });

  it("carries on into the Frontier when a resumed Ticket is handed off", async () => {
    stranded(4);
    tracker.ci = RED_CI;
    tracker.addIssue({ number: 6 });

    const result = await processRun(pipeline());

    expect(result.outcomes.map((outcome) => [outcome.ticket, outcome.outcome])).toEqual([
      [4, "handed-off"],
      [6, "handed-off"],
    ]);
  });

  it("forgets one whose Ticket has closed rather than resuming it", async () => {
    tracker.addIssue({ number: 4, closed: true, assignees: ["pipeline-user"] });
    workspace.recordState({
      ticket: 4,
      branch: "agent/4",
      state: "implemented",
      fixUsed: false,
      runId: "run-0",
      updatedAt: "2026-09-17T09:00:00.000Z",
    });

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([]);
    expect(workspace.states.has(4)).toBe(false);
    expect(logged).toContain("#4 has closed, so the state it left is gone");
  });

  it("carries on into the Frontier when the remote will not take a closed Ticket's removal", async () => {
    tracker.addIssue({ number: 4, closed: true, assignees: ["pipeline-user"] });
    workspace.recordState({
      ticket: 4,
      branch: "agent/4",
      state: "implemented",
      fixUsed: false,
      runId: "run-0",
      updatedAt: "2026-09-17T09:00:00.000Z",
    });
    workspace.removeState = async () => {
      throw new Error("git push: connection reset");
    };
    tracker.addIssue({ number: 6 });

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([expect.objectContaining({ outcome: "merged", ticket: 6 })]);
    expect(logged).toContain(
      "#4 has closed, but removing its state failed: git push: connection reset",
    );
  });

  it("leaves one somebody else now holds in place, and says so", async () => {
    stranded(4);
    tracker.issue(4).assignees = ["octocat"];

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([]);
    expect(workspace.states.has(4)).toBe(true);
    expect(logged).toContain("#4 is resumable, but octocat holds it now");
  });

  it("leaves a released Ticket to the Frontier, which claims it the usual way", async () => {
    tracker.addIssue({ number: 4 });
    workspace.recordState({
      ticket: 4,
      branch: "agent/4",
      state: "implemented",
      fixUsed: false,
      runId: "run-0",
      updatedAt: "2026-09-17T09:00:00.000Z",
    });
    workspace.worktrees.set(worktreeOf(4), "agent/4");

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([expect.objectContaining({ outcome: "merged", ticket: 4 })]);
    expect(processed()).toEqual([4]);
  });

  it("ends the Run when one resumed off the Frontier is released", async () => {
    // No claim, so the Frontier offers #4 and the Run resumes it from its state.
    tracker.addIssue({ number: 4 });
    workspace.recordState({
      ticket: 4,
      branch: "agent/4",
      state: "implemented",
      fixUsed: false,
      runId: "run-0",
      updatedAt: "2026-09-17T09:00:00.000Z",
    });
    workspace.worktrees.set(worktreeOf(4), "agent/4");
    tracker.addIssue({ number: 6 });
    runner.queue("verify", { ok: false, failure: "rate-limited" });

    const result = await processRun(pipeline());

    expect(result.outcomes.map((outcome) => [outcome.ticket, outcome.outcome])).toEqual([
      [4, "released"],
    ]);
    expect(result.stop).toEqual({ reason: "rate-limited" });
    expect(processed()).toEqual([4]);
  });

  it("takes one whose worktree is gone from the top, in place", async () => {
    stranded(4);
    workspace.worktrees.delete(worktreeOf(4));

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([expect.objectContaining({ outcome: "merged", ticket: 4 })]);
    expect(workspace.calls).toContain("createWorktree:agent/4");
    expect(runner.stages()).toEqual(["implement", "verify"]);
  });

  it("reports a resumed Ticket that throws with the branch its state named", async () => {
    stranded(4, { branch: "agent/4-what-it-was-called-then" });
    tracker.comment = async () => {
      throw new Error("gh: connection reset");
    };
    runner.queue("verify", stageResult({ ok: false, failure: "nonzero-exit" }));

    const result = await processRun(pipeline());

    expect(result.outcomes).toEqual([
      {
        outcome: "handed-off",
        ticket: 4,
        title: "Ticket 4",
        branch: "agent/4-what-it-was-called-then",
        stage: "setup",
        failure: "gh: connection reset",
        notes: [],
      },
    ]);
  });

  it("changes nothing for a Run on a checkout that has nothing recorded", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });

    const result = await processRun(pipeline());

    expect(processed()).toEqual([4, 5]);
    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual(["merged", "merged"]);
  });
});

/**
 * A Run with more than one Lane. Everything above holds a Run to the one Lane a
 * Target gets by default, which is what says the Lane count changed nothing for
 * the Targets that never asked for it; these say what the other Lanes do.
 */
describe("Lanes", () => {
  it("starts a Ticket in every Lane before any of them ends", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    const implementing = runner.holds("implement");

    const run = processRun(pipeline(3));
    await implementing.started();
    await settle();

    expect(runner.stages()).toEqual(["implement", "implement", "implement"]);
    expect(processed()).toEqual([4, 5, 6]);

    implementing.release();
    const result = await run;

    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual([
      "merged",
      "merged",
      "merged",
    ]);
  });

  it("holds no more Tickets at once than it has Lanes", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    const implementing = runner.holds("implement");

    const run = processRun(pipeline(2));
    await implementing.started();
    await settle();

    expect(processed()).toEqual([4, 5]);

    implementing.release();
    const result = await run;

    expect(result.outcomes).toHaveLength(3);
  });

  it("refills a Lane the moment its Ticket ends, whatever the others are doing", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    // #4 is handed off at its implement Stage, so its Lane frees while #5 is
    // still parked in a Stage of its own.
    runner.queue("implement", { ok: false, failure: "nonzero-exit" });
    const verifying = runner.holds("verify");

    const run = processRun(pipeline(2));
    await verifying.started();
    await settle();

    expect(processed()).toEqual([4, 5, 6]);

    verifying.release();
    const result = await run;

    expect(result.outcomes.map((outcome) => [outcome.ticket, outcome.outcome])).toEqual([
      [4, "handed-off"],
      [5, "merged"],
      [6, "merged"],
    ]);
  });

  it("takes a Ticket a busy Lane's Ticket blocks only once that Lane has merged", async () => {
    tracker.addIssue({ number: 4 });
    tracker.addIssue({ number: 6 });
    tracker.openBlockers.set(6, 1);
    tracker.onSquashMerge = () => tracker.openBlockers.set(6, 0);
    // #4 parked with its pull request open, which is as far as a Lane gets
    // without merging: two free Lanes, and #6 blocked by what is in this one.
    const ci = tracker.holdsCi();

    const run = processRun(pipeline(3));
    await ci.started();
    await settle();

    expect(processed()).toEqual([4]);

    ci.release();
    const result = await run;

    expect(processed()).toEqual([4, 6]);
    expect(tracker.calls.indexOf("assign:6:pipeline-user")).toBeGreaterThan(
      tracker.calls.indexOf("squashMerge:100"),
    );
    // The last Frontier the Run computed is the one the summary reports, and by
    // then nothing was held back.
    expect(result.stop).toEqual({ reason: "frontier", blocked: [] });
  });

  it("fills every Lane that came back in the same pass", async () => {
    for (const number of [4, 5, 6, 7]) tracker.addIssue({ number });
    // Every Ticket is handed off at its implement Stage, so the two Lanes of a
    // pair come back together rather than one merge apart.
    for (let i = 0; i < 4; i += 1) {
      runner.queue("implement", { ok: false, failure: "nonzero-exit" });
    }

    const result = await processRun(pipeline(2));

    expect(result.outcomes.map((outcome) => outcome.ticket)).toEqual([4, 5, 6, 7]);
    // Three Frontiers and no more: the one that filled both Lanes, the one that
    // refilled both, and the one that found nothing left to take.
    expect(tracker.calls.filter((call) => call === "listCandidates:ready-for-agent")).toHaveLength(
      3,
    );
  });

  it("fills its Lanes from the stranded Tickets before it asks for the Frontier", async () => {
    stranded(4);
    stranded(9);
    tracker.addIssue({ number: 6 });
    const verifying = runner.holds("verify");

    const run = processRun(pipeline(2));
    await verifying.started();
    await settle();

    expect(tracker.calls).not.toContain("listCandidates:ready-for-agent");
    expect(processed()).toEqual([]);

    verifying.release();
    const result = await run;

    expect(result.outcomes.map((outcome) => outcome.ticket)).toEqual([4, 9, 6]);
  });

  it("starts a Frontier Ticket in one Lane while a stranded Ticket holds another", async () => {
    stranded(4);
    tracker.addIssue({ number: 6 });
    const verifying = runner.holds("verify");

    const run = processRun(pipeline(2));
    await verifying.started();
    await settle();

    expect(processed()).toEqual([6]);

    verifying.release();
    const result = await run;

    expect(result.outcomes.map((outcome) => outcome.ticket)).toEqual([4, 6]);
  });

  it("offers a Ticket it has already taken to no second Lane", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    tracker.ci = RED_CI;
    // A hand-off leaves the Ticket unassigned, so only the relabel keeps it off
    // the next Frontier — and with Lanes there is a Frontier per refill.
    tracker.removeLabel = async () => {};

    const result = await processRun(pipeline(3));

    expect(processed()).toEqual([4, 5]);
    expect(result.outcomes).toHaveLength(2);
  });

  it("fills no Lane after a Release, and waits for the ones still busy", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "rate-limited" });
    const verifying = runner.holds("verify");

    let ended = false;
    const run = processRun(pipeline(2)).then((result) => {
      ended = true;
      return result;
    });
    await verifying.started();
    await settle();

    // The Release has happened and its Lane is free, and #6 is left where it is.
    expect(processed()).toEqual([4, 5]);
    expect(workspace.calls).not.toContain("createWorktree:agent/6");
    expect(ended).toBe(false);

    verifying.release();
    const result = await run;

    expect(result.outcomes.map((outcome) => [outcome.ticket, outcome.outcome])).toEqual([
      [4, "released"],
      [5, "merged"],
    ]);
    expect(result.stop).toEqual({ reason: "rate-limited" });
    expect(logged).toContain("#4 stopped the run · rate limit");
  });

  it("says the limit stopped the Run once, however many Lanes were released", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "rate-limited" });
    runner.queue("implement", { ok: false, failure: "rate-limited" });

    const result = await processRun(pipeline(2));

    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual([
      "released",
      "released",
    ]);
    expect(logged.filter((line) => line.endsWith("stopped the run · rate limit"))).toEqual([
      "#4 stopped the run · rate limit",
    ]);
  });

  it("waits for a busy Lane rather than ending on an empty Frontier", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    // #4's implement Stage passes and parks at verify; #5's fails, so its Lane
    // frees while the Frontier the refill computes has nothing left on it.
    runner.queue("implement", {});
    runner.queue("implement", { ok: false, failure: "nonzero-exit" });
    const verifying = runner.holds("verify");

    let ended = false;
    const run = processRun(pipeline(2)).then((result) => {
      ended = true;
      return result;
    });
    await verifying.started();
    await settle();

    expect(ended).toBe(false);

    verifying.release();
    const result = await run;

    // Completion order, not the order the Lanes were filled in.
    expect(result.outcomes.map((outcome) => [outcome.ticket, outcome.outcome])).toEqual([
      [5, "handed-off"],
      [4, "merged"],
    ]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [] });
  });

  it("reports the candidates the last Frontier it computed held back", async () => {
    tracker.addIssue({ number: 4 });
    for (const number of [7, 9]) {
      tracker.addIssue({ number });
      tracker.openBlockers.set(number, 1);
    }
    // #7's blocker closes with #4, so the first Frontier this Run computed held
    // back two candidates and the last held back one.
    tracker.onSquashMerge = (pullRequest) => {
      if (pullRequest === 100) tracker.openBlockers.set(7, 0);
    };

    const result = await processRun(pipeline(3));

    expect(processed()).toEqual([4, 7]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [9] });
  });

  it("waits for the busy Lanes before it throws a Frontier it could not list", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    const listed = tracker.listCandidates.bind(tracker);
    let listings = 0;
    tracker.listCandidates = async (label) => {
      listings += 1;
      if (listings > 1) throw new Error("gh: connection reset");
      return await listed(label);
    };

    await expect(processRun(pipeline(2))).rejects.toThrow("gh: connection reset");

    // Both Lanes were filled from the one Frontier that listed, and neither was
    // abandoned mid-Ticket to report that `gh` had gone down.
    expect(tracker.pullRequest(100).merged).toBe(true);
    expect(tracker.pullRequest(101).merged).toBe(true);
  });
});

/**
 * A free Lane while another is busy. A Ticket can join the Frontier with no
 * Lane ending — a human labels it, or closes its last blocker outside the Run —
 * so the free Lane looks at the Frontier again on its own, five minutes after
 * the Run last listed it, rather than waiting for the busy Lane to end.
 */
describe("a free Lane while another is busy", () => {
  const MINUTE = 60_000;
  let clock: FakeClock;

  beforeEach(() => {
    clock = new FakeClock();
  });

  /** A Run with `lanes` Lanes, whose waits elapse only as the test moves the clock. */
  function onFakeClock(lanes = 2): Pipeline {
    return { ...pipeline(lanes), startTimer: clock.start };
  }

  /**
   * Make the listings of the Frontier `fails` picks throw, counting from one,
   * and say how many have been asked for.
   */
  function failListings(fails: (attempt: number) => Promise<boolean> | boolean): () => number {
    const listed = tracker.listCandidates.bind(tracker);
    let attempts = 0;
    tracker.listCandidates = async (label) => {
      // The standing Notes issue is looked up off the same call, by another label.
      if (label !== "ready-for-agent") return await listed(label);
      attempts += 1;
      if (await fails(attempts)) throw new Error("gh: connection reset");
      return await listed(label);
    };
    return () => attempts;
  }

  it("takes a Ticket that joined the Frontier five minutes after the last listing, while the busy Lane is still busy", async () => {
    tracker.addIssue({ number: 4 });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock());
    await verifying.started();
    await settle();
    tracker.addIssue({ number: 5 });

    await clock.advance(5 * MINUTE - 1);
    expect(processed()).toEqual([4]);

    await clock.advance(1);
    expect(processed()).toEqual([4, 5]);
    // #4 is still parked in its verify Stage: nothing ended to make room for #5.
    expect(runner.stages()).toEqual(["implement", "verify", "implement", "verify"]);

    verifying.release();
    const result = await run;

    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual(["merged", "merged"]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [] });
    // Nothing is left counting down to hold the process open.
    expect(clock.pending).toBe(0);
  });

  it("counts the five minutes again from a refill when a Lane's Ticket ends", async () => {
    tracker.addIssue({ number: 4 });
    // #4 parks in its wait for CI, and #5, which a poll takes, in its verify
    // Stage, so #4's Lane can end while #5's is still busy.
    const ci = tracker.holdsCi();

    const run = processRun(onFakeClock(3));
    await ci.started();
    await settle();
    const verifying = runner.holds("verify");
    tracker.addIssue({ number: 5 });

    await clock.advance(5 * MINUTE);
    expect(processed()).toEqual([4, 5]);
    expect(listings()).toBe(2);

    await clock.advance(4 * MINUTE);
    ci.release();
    await settle();
    expect(tracker.pullRequest(100).merged).toBe(true);
    expect(listings()).toBe(3);

    // Ten minutes in, which is five after the poll: no listing, because the
    // refill a minute ago was one.
    await clock.advance(2 * MINUTE);
    expect(listings()).toBe(3);

    await clock.advance(3 * MINUTE);
    expect(listings()).toBe(4);

    verifying.release();
    await run;
    expect(clock.pending).toBe(0);
  });

  it("lists nothing while every Lane is busy", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock());
    await verifying.started();
    await settle();
    tracker.addIssue({ number: 6 });
    await clock.advance(10 * MINUTE);

    expect(listings()).toBe(1);
    expect(processed()).toEqual([4, 5]);
    expect(clock.started).toBe(0);

    verifying.release();
    await run;
  });

  it("never looks at the Frontier on its own in a Run with one Lane", async () => {
    tracker.addIssue({ number: 4 });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(1));
    await verifying.started();
    await settle();
    tracker.addIssue({ number: 5 });
    await clock.advance(10 * MINUTE);

    expect(listings()).toBe(1);
    expect(processed()).toEqual([4]);
    expect(clock.started).toBe(0);

    verifying.release();
    await run;
    // #5 is taken the usual way, by the refill once #4 has ended.
    expect(processed()).toEqual([4, 5]);
  });

  it("lists nothing once a Stop has reached the Run", async () => {
    tracker.addIssue({ number: 4 });
    const verifying = runner.holds("verify");
    const stopping = new StopSignal();

    const run = processRun(onFakeClock(), stopping);
    await verifying.started();
    await settle();
    stopping.request(new Date("2026-09-20T22:07:13.000Z"));
    tracker.addIssue({ number: 5 });
    await clock.advance(10 * MINUTE);

    expect(listings()).toBe(1);
    expect(processed()).toEqual([4]);

    verifying.release();
    const result = await run;

    expect(result.stop.reason).toBe("stopped");
    expect(clock.pending).toBe(0);
  });

  it("lists nothing once a Release has reached the Run", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "rate-limited" });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(3));
    await verifying.started();
    await settle();
    tracker.addIssue({ number: 6 });
    await clock.advance(10 * MINUTE);

    expect(listings()).toBe(1);
    expect(processed()).toEqual([4, 5]);

    verifying.release();
    const result = await run;

    expect(result.stop).toEqual({ reason: "rate-limited" });
    expect(clock.pending).toBe(0);
  });

  it("takes only the Tickets a narrowed Run was given", async () => {
    tracker.addIssue({ number: 4 });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(), undefined, [4, 6]);
    await verifying.started();
    await settle();
    for (const number of [5, 6]) tracker.addIssue({ number });
    await clock.advance(5 * MINUTE);

    expect(processed()).toEqual([4, 6]);

    verifying.release();
    await run;
    expect(processed()).toEqual([4, 6]);
  });

  it("does not sweep for Stranded Tickets again", async () => {
    tracker.addIssue({ number: 4 });
    const readAll = workspace.readAllStates.bind(workspace);
    let sweeps = 0;
    workspace.readAllStates = async () => {
      sweeps += 1;
      return await readAll();
    };
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock());
    await verifying.started();
    await settle();
    // Left the way a Run that never came back would have left it.
    stranded(9);
    await clock.advance(5 * MINUTE);

    expect(listings()).toBe(2);
    expect(sweeps).toBe(1);

    verifying.release();
    const result = await run;
    expect(result.outcomes.map((outcome) => outcome.ticket)).toEqual([4]);
  });

  it("logs one line for a listing that failed, carries on, and looks again five minutes later", async () => {
    tracker.addIssue({ number: 4 });
    const attempts = failListings((attempt) => attempt === 2);
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock());
    await verifying.started();
    await settle();
    const before = logged.length;
    await clock.advance(5 * MINUTE);

    expect(attempts()).toBe(2);
    expect(logged.slice(before)).toEqual([
      "listing the ready issues failed, trying again in 5 minutes · gh: connection reset",
    ]);
    expect(logged.slice(before).map(lineColour)).toEqual([undefined]);

    tracker.addIssue({ number: 5 });
    await clock.advance(5 * MINUTE - 1);
    expect(processed()).toEqual([4]);
    await clock.advance(1);
    expect(processed()).toEqual([4, 5]);

    verifying.release();
    const result = await run;

    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual(["merged", "merged"]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [] });
  });

  it("still refills a Lane that ended while a failing look was listing, and carries on", async () => {
    tracker.addIssue({ number: 4 });
    const ci = tracker.holdsCi();
    // The look five minutes in fails, and #4's Lane ends while it is listing.
    const attempts = failListings(async (attempt) => {
      if (attempt !== 2) return false;
      tracker.addIssue({ number: 5 });
      ci.release();
      await settle();
      return true;
    });

    const run = processRun(onFakeClock());
    await ci.started();
    await settle();
    await clock.advance(5 * MINUTE);
    const result = await run;

    expect(attempts()).toBeGreaterThanOrEqual(3);
    expect(logged.filter((line) => line.includes("gh: connection reset"))).toEqual([
      "listing the ready issues failed, trying again in 5 minutes · gh: connection reset",
    ]);
    expect(result.outcomes.map((outcome) => [outcome.ticket, outcome.outcome])).toEqual([
      [4, "merged"],
      [5, "merged"],
    ]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [] });
  });

  it("looks no further after a refill whose listing failed, and throws it once the Lanes are back", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    // #4 is handed off at its implement Stage, so its Lane ends while #5 is
    // parked in verify, and the refill that follows cannot list.
    runner.queue("implement", { ok: false, failure: "nonzero-exit" });
    const attempts = failListings((attempt) => attempt > 1);
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(3));
    // Caught now, so the rejection is not unhandled while the test moves the clock.
    const thrown = run.catch((error: unknown) => error);
    await verifying.started();
    await settle();
    expect(attempts()).toBe(2);

    await clock.advance(10 * MINUTE);
    expect(attempts()).toBe(2);
    expect(logged.some((line) => line.includes("gh: connection reset"))).toBe(false);

    verifying.release();
    expect(await thrown).toEqual(new Error("gh: connection reset"));
    expect(clock.pending).toBe(0);
  });

  it("logs nothing for a look that takes no Ticket, and only what a refill logs for one that does", async () => {
    tracker.addIssue({ number: 4 });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock());
    await verifying.started();
    await settle();
    const before = logged.length;
    await clock.advance(5 * MINUTE);

    expect(listings()).toBe(2);
    expect(logged.length).toBe(before);

    tracker.addIssue({ number: 5 });
    await clock.advance(5 * MINUTE);

    expect(processed()).toEqual([4, 5]);
    for (const line of logged.slice(before)) expect(line).toMatch(/^#5 /);

    verifying.release();
    await run;
  });
});

/**
 * A narrowed Run each of whose Tickets has been in a Lane, whatever it ended as
 * there. Nothing can join such a Run, so it looks at the Frontier no more, and
 * its header says there is nothing to take without counting down to a look
 * that is not coming. While one of them has not been in a Lane, it looks and
 * counts down as any Run does: a human can mend what keeps that one out.
 */
describe("a narrowed Run each of whose Tickets has been in a Lane", () => {
  const MINUTE = 60_000;
  const BAD_GATEWAY = "gh: Bad Gateway (HTTP 502)";
  let clock: FakeClock;
  let status: LiveStatus;

  beforeEach(() => {
    clock = new FakeClock();
  });

  /** A Run with `lanes` Lanes on a clock the test moves, drawing its live status there. */
  function onFakeClock(lanes: number): Pipeline {
    status = new LiveStatus(lanes, () => clock.now);
    return { ...pipeline(lanes), startTimer: clock.start, status };
  }

  /** The live status's header as it would be drawn now. */
  function header(): string | undefined {
    return status.lines(undefined)[2];
  }

  it("never lists the Frontier when every one of them was resumed from the Stranded Tickets", async () => {
    for (const ticket of [3, 4]) stranded(ticket);
    tracker.addIssue({ number: 5 });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(3), undefined, [3, 4]);
    await verifying.started();
    await settle();

    expect(header()).toBe("Running · 2/3 lanes · 0m · nothing to take");

    await clock.advance(10 * MINUTE);

    expect(header()).toBe("Running · 2/3 lanes · 10m · nothing to take");
    expect(clock.started).toBe(0);

    verifying.release();
    const result = await run;

    expect(listings()).toBe(0);
    expect(result.outcomes.map((outcome) => outcome.ticket).sort()).toEqual([3, 4]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [] });
    expect(processed()).not.toContain(5);
  });

  it("lists the Frontier no more after the pass that took the last of them: neither on the look nor when a Lane ends", async () => {
    stranded(9);
    tracker.addIssue({ number: 4 });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(3), undefined, [4, 9]);
    await verifying.started();
    await settle();

    expect(listings()).toBe(1);
    expect(header()).toBe("Running · 2/3 lanes · 0m · nothing to take");

    tracker.addIssue({ number: 5 });
    await clock.advance(10 * MINUTE);

    expect(listings()).toBe(1);
    expect(clock.started).toBe(0);

    verifying.release();
    const result = await run;

    expect(listings()).toBe(1);
    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual(["merged", "merged"]);
    expect(processed()).not.toContain(5);
  });

  it("counts one a guard skipped as having been in a Lane", async () => {
    tracker.addIssue({ number: 4, body: "no criteria here" });
    tracker.addIssue({ number: 5 });

    const result = await processRun(onFakeClock(1), undefined, [4]);

    expect(result.outcomes).toEqual([
      { outcome: "skipped", ticket: 4, title: "Ticket 4", reason: "no-criteria" },
    ]);
    // The pass that took #4, and none when its Lane ended.
    expect(listings()).toBe(1);
  });

  it("reads as it always did with every Lane busy", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(2), undefined, [4, 5]);
    await verifying.started();
    await settle();
    await clock.advance(14 * MINUTE);

    expect(header()).toBe("Running · 2/2 lanes · 14m");

    verifying.release();
    await run;
  });

  it("still reads taking no more after a Release", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "rate-limited" });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(3), undefined, [4, 5]);
    await verifying.started();
    await settle();

    expect(processed()).toEqual([4, 5]);
    expect(header()).toBe("Running · 1/3 lanes · 0m · taking no more");

    verifying.release();
    expect((await run).stop).toEqual({ reason: "rate-limited" });
  });

  it("still reads taking no more after a Hand-off a fault cut short", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    // A branch a human holds, so #4 is handed off at setup, and its comment fails.
    workspace.branches.add("agent/4");
    const comment = tracker.comment.bind(tracker);
    tracker.comment = async (number, body) => {
      if (number === 4) {
        throw new OutsideFault("github", "gh api --method POST comments", BAD_GATEWAY, BAD_GATEWAY);
      }
      return await comment(number, body);
    };
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(3), undefined, [4, 5]);
    await verifying.started();
    await settle();

    expect(header()).toBe("Running · 1/3 lanes · 0m · taking no more");

    verifying.release();
    expect((await run).stop).toMatchObject({ reason: "github" });
  });

  /** An unnarrowed Run, and a narrowed one with #6 still out. */
  const notAllTaken: [string, number[] | undefined][] = [
    ["not narrowed", undefined],
    ["narrowed with one of them still out", [4, 5, 6]],
  ];

  it.each(notAllTaken)("still reads taking no more after a Release, %s", async (_, named) => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "rate-limited" });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(3), undefined, named);
    await verifying.started();
    await settle();

    expect(header()).toBe("Running · 1/3 lanes · 0m · taking no more");

    verifying.release();
    await run;
  });

  it.each(notAllTaken)("still reads taking no more after a Frontier it could not list, %s", async (_, named) => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    // #4 is handed off at its implement Stage while #5 is parked in verify,
    // and the refill that follows cannot list.
    runner.queue("implement", { ok: false, failure: "nonzero-exit" });
    const listed = tracker.listCandidates.bind(tracker);
    let attempts = 0;
    tracker.listCandidates = async (label) => {
      // The standing Notes issue is looked up off the same call, by another label.
      if (label !== "ready-for-agent") return await listed(label);
      attempts += 1;
      if (attempts > 1) throw new Error("gh: connection reset");
      return await listed(label);
    };
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(3), undefined, named);
    // Caught now, so the rejection is not unhandled while the test looks.
    const thrown = run.catch((error: unknown) => error);
    await verifying.started();
    await settle();

    expect(attempts).toBe(2);
    expect(header()).toBe("Running · 1/3 lanes · 0m · taking no more");

    verifying.release();
    expect(await thrown).toEqual(new Error("gh: connection reset"));
  });

  it("still reads stop asked, taking no more after a Stop with one of them still out", async () => {
    tracker.addIssue({ number: 4 });
    const verifying = runner.holds("verify");
    const stopping = new StopSignal();

    const run = processRun(onFakeClock(2), stopping, [4, 5]);
    await verifying.started();
    await settle();

    expect(header()).toBe("Running · 1/2 lanes · 0m · nothing to take, next look in 5m");

    stopping.request(new Date("2026-09-20T22:07:13.000Z"));

    expect(header()).toBe("Running · 1/2 lanes · 0m · stop asked, taking no more");

    verifying.release();
    expect((await run).stop.reason).toBe("stopped");
  });

  it("still reads stop asked, taking no more after a Stop", async () => {
    tracker.addIssue({ number: 4 });
    const verifying = runner.holds("verify");
    const stopping = new StopSignal();

    const run = processRun(onFakeClock(2), stopping, [4]);
    await verifying.started();
    await settle();

    expect(header()).toBe("Running · 1/2 lanes · 0m · nothing to take");

    stopping.request(new Date("2026-09-20T22:07:13.000Z"));

    expect(header()).toBe("Running · 1/2 lanes · 0m · stop asked, taking no more");

    verifying.release();
    expect((await run).stop.reason).toBe("stopped");
  });

  /** What keeps #5 out of the Run, each of which a human can mend but the last two. */
  const keptOut: [string, () => void][] = [
    ["an open blocker", () => {
      tracker.addIssue({ number: 5 });
      tracker.openBlockers.set(5, 1);
    }],
    ["another assignee", () => tracker.addIssue({ number: 5, assignees: ["octocat"] })],
    ["a missing ready-for-agent label", () => tracker.addIssue({ number: 5, labels: [] })],
    ["a closed issue", () => tracker.addIssue({ number: 5, closed: true })],
    ["a pull request's number", () =>
      tracker.pullRequests.push({
        number: 5,
        base: "main",
        head: "feature",
        title: "A pull request",
        body: "",
        draft: false,
        merged: false,
      })],
    ["no issue at all", () => undefined],
  ];

  it.each(keptOut)("looks and counts down as it always did while one of them is kept out by %s", async (_, keep) => {
    tracker.addIssue({ number: 4 });
    keep();
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(2), undefined, [4, 5]);
    await verifying.started();
    await settle();

    expect(listings()).toBe(1);
    expect(header()).toBe("Running · 1/2 lanes · 0m · nothing to take, next look in 5m");

    await clock.advance(5 * MINUTE);

    expect(listings()).toBe(2);
    expect(header()).toBe("Running · 1/2 lanes · 5m · nothing to take, next look in 5m");

    verifying.release();
    await run;
  });

  it("looks and counts down as it always did when not narrowed", async () => {
    tracker.addIssue({ number: 4 });
    const verifying = runner.holds("verify");

    const run = processRun(onFakeClock(2));
    await verifying.started();
    await settle();

    expect(header()).toBe("Running · 1/2 lanes · 0m · nothing to take, next look in 5m");

    await clock.advance(5 * MINUTE);

    expect(listings()).toBe(2);

    verifying.release();
    await run;
  });
});

/**
 * A Run a human stopped. A Release already stops a Run filling Lanes, so what
 * these say is the part a Stop does differently: it can arrive with no Lane
 * busy at all, it holds the Stranded Tickets back as well as the Frontier, and
 * it leaves the board untouched.
 */
describe("a Run a human stopped", () => {
  const AT = new Date("2026-09-20T22:07:13.000Z");

  /** The lines a Stop is answered with, which should never be more than one. */
  function stopLines(): string[] {
    return logged.filter((line) => line.endsWith("· stopped"));
  }

  it("lets the busy Lane finish its Ticket and claims nothing after it", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    const implementing = runner.holds("implement");
    const stopping = new StopSignal();

    const run = processRun(pipeline(), stopping);
    await implementing.started();
    await settle();
    stopping.request(AT);
    implementing.release();
    const result = await run;

    expect(processed()).toEqual([4]);
    expect(result.outcomes).toEqual([expect.objectContaining({ outcome: "merged", ticket: 4 })]);
    expect(result.stop).toEqual({
      reason: "stopped",
      at: "2026-09-20T22:07:13.000Z",
      busy: [4],
    });
  });

  it("logs one line leading with the Tickets its Lanes held at that moment", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    const implementing = runner.holds("implement");
    const stopping = new StopSignal();

    const run = processRun(pipeline(2), stopping);
    await implementing.started();
    await settle();
    stopping.request(AT);
    implementing.release();
    await run;

    expect(stopLines()).toEqual(["#4 #5 left to finish · stopped"]);
  });

  it("answers a second SIGTERM with nothing, and goes on finishing", async () => {
    tracker.addIssue({ number: 4 });
    const implementing = runner.holds("implement");
    const stopping = new StopSignal();

    const run = processRun(pipeline(), stopping);
    await implementing.started();
    await settle();
    stopping.request(AT);
    stopping.request(new Date("2026-09-20T22:09:00.000Z"));
    implementing.release();
    const result = await run;

    expect(stopLines()).toEqual(["#4 left to finish · stopped"]);
    expect(result.outcomes).toEqual([expect.objectContaining({ outcome: "merged", ticket: 4 })]);
    // The Stop the Run reports is the first one, not the impatient second.
    expect(result.stop).toEqual({
      reason: "stopped",
      at: "2026-09-20T22:07:13.000Z",
      busy: [4],
    });
  });

  it("ends without claiming anything when no Lane is busy", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    const stopping = new StopSignal();
    stopping.request(AT);

    const result = await processRun(pipeline(), stopping);

    expect(result.outcomes).toEqual([]);
    expect(result.stop).toEqual({ reason: "stopped", at: "2026-09-20T22:07:13.000Z", busy: [] });
    expect(stopLines()).toEqual(["nothing left to finish · stopped"]);
    expect(runner.requests).toEqual([]);
    // No candidate listed, and nothing written on GitHub either: a Stop is not
    // news any Ticket has to be told.
    expect(tracker.calls).toEqual([]);
    expect(tracker.comments).toEqual([]);
  });

  it("fills no Lane from a Frontier that was listed as the Stop arrived", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    const stopping = new StopSignal();
    const listed = tracker.listCandidates.bind(tracker);
    tracker.listCandidates = async (label) => {
      const candidates = await listed(label);
      // The one moment the Run has already committed to filling a Lane from
      // what comes back, and the Frontier in its hand is one it may not take.
      stopping.request(AT);
      return candidates;
    };

    const result = await processRun(pipeline(2), stopping);

    expect(processed()).toEqual([]);
    expect(runner.requests).toEqual([]);
    expect(result.stop).toEqual({ reason: "stopped", at: "2026-09-20T22:07:13.000Z", busy: [] });
  });

  it("takes no Stranded Ticket either, and leaves every one of them as it is", async () => {
    stranded(4);
    stranded(9);
    const stopping = new StopSignal();
    stopping.request(AT);

    const result = await processRun(pipeline(2), stopping);

    expect(result.outcomes).toEqual([]);
    expect(runner.requests).toEqual([]);
    expect(tracker.issue(4).assignees).toEqual(["pipeline-user"]);
    expect(workspace.states.has(4)).toBe(true);
    expect(workspace.states.has(9)).toBe(true);
  });

  it("leaves the Ticket it was finishing on the board exactly as a merge does", async () => {
    tracker.addIssue({ number: 4 });
    const implementing = runner.holds("implement");
    const stopping = new StopSignal();

    const run = processRun(pipeline(), stopping);
    await implementing.started();
    await settle();
    stopping.request(AT);
    implementing.release();
    await run;

    expect(tracker.pullRequest(100).merged).toBe(true);
    expect(workspace.states.has(4)).toBe(false);
    expect(tracker.calls).not.toContain("addLabel:4:ready-for-human");
  });

  it("hands nothing over, so the exit code is the one the outcomes earned", async () => {
    tracker.addIssue({ number: 4 });
    const stopping = new StopSignal();
    stopping.request(AT);

    const result = await processRun(pipeline(), stopping);

    expect(result.outcomes.some((outcome) => outcome.outcome === "handed-off")).toBe(false);
  });

  it("keeps the rate limit as the reason when a Release stopped the Run first", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    runner.queue("implement", { ok: false, failure: "rate-limited" });
    const verifying = runner.holds("verify");
    const stopping = new StopSignal();

    const run = processRun(pipeline(2), stopping);
    await verifying.started();
    await settle();
    stopping.request(AT);
    verifying.release();
    const result = await run;

    // The Release is what stopped the Run; the Stop asked for what was already
    // happening, and is answered all the same.
    expect(result.stop).toEqual({ reason: "rate-limited" });
    expect(logged).toContain("#4 stopped the run · rate limit");
    expect(stopLines()).toEqual(["#5 left to finish · stopped"]);
  });

  it("keeps the Stop as the reason when a Lane is released afterwards", async () => {
    tracker.addIssue({ number: 4 });
    runner.queue("verify", { ok: false, failure: "rate-limited" });
    const implementing = runner.holds("implement");
    const stopping = new StopSignal();

    const run = processRun(pipeline(), stopping);
    await implementing.started();
    await settle();
    stopping.request(AT);
    implementing.release();
    const result = await run;

    expect(result.outcomes).toEqual([expect.objectContaining({ outcome: "released", ticket: 4 })]);
    expect(result.stop).toEqual({
      reason: "stopped",
      at: "2026-09-20T22:07:13.000Z",
      busy: [4],
    });
    // The Release stopped nothing that the Stop had not stopped already.
    expect(logged).not.toContain("#4 stopped the run · rate limit");
  });
});

/**
 * A Run given Ticket numbers: the same Run in every way, except that it takes
 * only the Tickets it was given and leaves every other one as it found it.
 */
describe("a Run narrowed to the Tickets it was given", () => {
  /** Every tracker write that names `ticket`, which a Ticket left alone has none of. */
  function writesTo(ticket: number): string[] {
    return tracker.calls.filter((call) => call.split(":")[1] === String(ticket));
  }

  it("takes only those Tickets, and leaves the Frontier and the Stranded Tickets it was not given alone", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    stranded(3);
    const left = structuredClone(workspace.state(3));

    const result = await processRun(pipeline(), undefined, [4, 6]);

    expect(processed()).toEqual([4, 6]);
    expect(result.outcomes.map((outcome) => outcome.ticket)).toEqual([4, 6]);
    for (const untouched of [3, 5]) expect(writesTo(untouched)).toEqual([]);
    expect(tracker.issue(5).labels).toEqual(["ready-for-agent"]);
    expect(tracker.issue(3)).toMatchObject({ assignees: ["pipeline-user"], labels: ["in-progress"] });
    expect(workspace.state(3)).toEqual(left);
    expect(workspace.state(5)).toBeUndefined();
    expect(runner.stages()).toEqual(["implement", "verify", "implement", "verify"]);
  });

  it("resumes a Stranded Ticket it was given", async () => {
    stranded(4);
    tracker.addIssue({ number: 6 });

    const result = await processRun(pipeline(), undefined, [4]);

    expect(result.outcomes).toEqual([expect.objectContaining({ outcome: "merged", ticket: 4 })]);
    expect(runner.stages()).toEqual(["verify"]);
    expect(writesTo(6)).toEqual([]);
  });

  it("asks nothing about a closed Ticket's state it was not given, and leaves the state there", async () => {
    tracker.addIssue({ number: 3, closed: true, assignees: ["pipeline-user"] });
    workspace.recordState({
      ticket: 3,
      branch: "agent/3",
      state: "implemented",
      fixUsed: false,
      runId: "run-0",
      updatedAt: "2026-09-17T09:00:00.000Z",
    });
    tracker.addIssue({ number: 4 });

    await processRun(pipeline(), undefined, [4]);

    expect(workspace.states.has(3)).toBe(true);
    expect(logged.filter((line) => line.startsWith("#3"))).toEqual([]);
  });

  it("takes the Stranded Tickets it was given first, then the rest lowest number first", async () => {
    for (const number of [7, 4, 5]) tracker.addIssue({ number });
    stranded(9);

    const result = await processRun(pipeline(), undefined, [4, 5, 7, 9]);

    expect(result.outcomes.map((outcome) => outcome.ticket)).toEqual([9, 4, 5, 7]);
  });

  it("takes a Ticket another given Ticket blocks once that one has merged", async () => {
    tracker.addIssue({ number: 12 });
    tracker.addIssue({ number: 13 });
    tracker.openBlockers.set(13, 1);
    tracker.onSquashMerge = () => tracker.openBlockers.set(13, 0);

    const result = await processRun(pipeline(2), undefined, [12, 13]);

    expect(processed()).toEqual([12, 13]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [] });
  });

  it("reports a given Ticket still blocked at the end, and no blocked Ticket it was not given", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    tracker.openBlockers.set(5, 1);
    tracker.openBlockers.set(6, 1);

    const result = await processRun(pipeline(), undefined, [4, 5]);

    expect(processed()).toEqual([4]);
    expect(result.stop).toEqual({ reason: "frontier", blocked: [5] });
    expect(result.outcomes.map((outcome) => outcome.ticket)).toEqual([4]);
  });

  it("skips a given Ticket somebody else holds as claimed, and takes the rest", async () => {
    tracker.addIssue({ number: 4, assignees: ["octocat"] });
    tracker.addIssue({ number: 5 });

    const result = await processRun(pipeline(), undefined, [4, 5]);

    expect(processed()).toEqual([5]);
    expect(result.outcomes).toEqual([
      expect.objectContaining({ outcome: "merged", ticket: 5 }),
      { outcome: "skipped", ticket: 4, title: "Ticket 4", reason: "claimed" },
    ]);
    expect(writesTo(4)).toEqual([]);
    expect(logged).toContain("#4 skipped · claimed");
  });

  it("skips a given Ticket that is not ready, or closed, as not-ready, and comments on neither", async () => {
    tracker.addIssue({ number: 4, labels: ["ready-for-human"] });
    tracker.addIssue({ number: 5, closed: true });

    const result = await processRun(pipeline(), undefined, [4, 5]);

    expect(result.outcomes).toEqual([
      { outcome: "skipped", ticket: 4, title: "Ticket 4", reason: "not-ready" },
      { outcome: "skipped", ticket: 5, title: "Ticket 5", reason: "not-ready" },
    ]);
    expect(tracker.comments).toEqual([]);
    expect(writesTo(4)).toEqual([]);
    expect(writesTo(5)).toEqual([]);
  });

  it("skips a given Ticket a guard rejects with the guard's reason, warning about it once", async () => {
    tracker.addIssue({ number: 4, body: "no criteria here" });

    const first = await processRun(pipeline(), undefined, [4]);
    const second = await processRun(pipeline(), undefined, [4]);

    for (const result of [first, second]) {
      expect(result.outcomes).toEqual([
        { outcome: "skipped", ticket: 4, title: "Ticket 4", reason: "no-criteria" },
      ]);
    }
    expect(tracker.comments.filter((comment) => comment.issue === 4)).toHaveLength(1);
  });

  it("skips a number with no issue behind it, and a pull request's, saying which", async () => {
    tracker.addIssue({ number: 4 });
    tracker.pullRequests.push({
      number: 57,
      base: "main",
      head: "feature",
      title: "A pull request",
      body: "",
      draft: false,
      merged: false,
    });

    const result = await processRun(pipeline(), undefined, [4, 57, 99]);

    expect(result.outcomes).toEqual([
      expect.objectContaining({ outcome: "merged", ticket: 4 }),
      { outcome: "skipped", ticket: 57, reason: "pull-request" },
      { outcome: "skipped", ticket: 99, reason: "no-issue" },
    ]);
    expect(writesTo(57)).toEqual([]);
    expect(writesTo(99)).toEqual([]);
  });

  it("gives a Lane nothing when it has more Lanes than Tickets", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });

    const result = await processRun(pipeline(3), undefined, [5]);

    expect(processed()).toEqual([5]);
    expect(result).toEqual({
      outcomes: [expect.objectContaining({ outcome: "merged", ticket: 5 })],
      stop: { reason: "frontier", blocked: [] },
    });
  });

  it("finishes what its Lanes hold when stopped, and takes no more of the Tickets it was given", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    const implementing = runner.holds("implement");
    const stopping = new StopSignal();

    const run = processRun(pipeline(), stopping, [4, 5]);
    await implementing.started();
    await settle();
    stopping.request(new Date("2026-09-20T22:07:13.000Z"));
    implementing.release();
    const result = await run;

    expect(processed()).toEqual([4]);
    expect(result).toEqual({
      outcomes: [expect.objectContaining({ outcome: "merged", ticket: 4 })],
      stop: { reason: "stopped", at: "2026-09-20T22:07:13.000Z", busy: [4] },
    });
  });
});

describe("a Ticket GitHub or the remote failed on its own side", () => {
  const PUBLICKEY = "git@github.com: Permission denied (publickey).";
  const unreachable = () =>
    new OutsideFault("remote", "git pull --ff-only origin main", PUBLICKEY, `\`git pull --ff-only origin main\` exited 128\n${PUBLICKEY}`);

  it("ends the Run's claiming, naming the command and the first line it printed", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    workspace.pullBaseFailure = unreachable();

    const result = await processRun(pipeline());

    expect(processed()).toEqual([4]);
    expect(result.outcomes).toMatchObject([{ outcome: "released", ticket: 4, cause: "remote", stage: "rebase" }]);
    expect(result.stop).toEqual({
      reason: "remote",
      command: "git pull --ff-only origin main",
      line: PUBLICKEY,
    });
    expect(logged).toContain("#4 stopped the run · remote unreachable");
  });

  it("ends it over a fault met before the claim too, leaving the Ticket as it was", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    const getIssue = tracker.getIssue.bind(tracker);
    tracker.getIssue = async (number) => {
      if (number === 4) {
        throw new OutsideFault("github", "gh api repos/{owner}/{repo}/issues/4", "gh: Bad Gateway (HTTP 502)", "x");
      }
      return await getIssue(number);
    };

    const result = await processRun(pipeline());

    expect(result.outcomes).toMatchObject([{ outcome: "released", ticket: 4, cause: "github", stage: "setup" }]);
    expect(result.stop).toMatchObject({ reason: "github", line: "gh: Bad Gateway (HTTP 502)" });
    expect(tracker.issue(5).assignees).toEqual([]);
    expect(tracker.issue(4).labels).toEqual(["ready-for-agent"]);
  });

  it("ends it over a fault met asking who wrote the criteria, as over one reading the issue", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number, author: { login: "maintainer", bot: false } });
    const lookup = "gh api repos/{owner}/{repo}/collaborators/maintainer/permission";
    tracker.permissions.set(
      "maintainer",
      new OutsideFault("github", lookup, "gh: Bad Gateway (HTTP 502)", "x"),
    );

    const result = await processRun(pipeline());

    expect(result.outcomes).toMatchObject([{ outcome: "released", ticket: 4, cause: "github", stage: "setup" }]);
    expect(result.stop).toMatchObject({ reason: "github", line: "gh: Bad Gateway (HTTP 502)" });
    expect(tracker.issue(4).assignees).toEqual([]);
    expect(tracker.issue(4).labels).toEqual(["ready-for-agent"]);
    expect(tracker.comments).toEqual([]);
  });

  it("leaves a Ticket whose claim GitHub cut short for the next Run to take up", async () => {
    tracker.addIssue({ number: 4 });
    const assign = tracker.assign.bind(tracker);
    let failing = true;
    tracker.assign = async (number, user) => {
      if (failing) {
        throw new OutsideFault("github", "gh api --method POST assignees", "gh: Bad Gateway (HTTP 502)", "x");
      }
      await assign(number, user);
    };

    expect((await processRun(pipeline())).outcomes).toMatchObject([
      { outcome: "released", ticket: 4, stage: "setup", cause: "github" },
    ]);
    failing = false;

    expect((await processRun(pipeline())).outcomes).toMatchObject([{ outcome: "merged", ticket: 4 }]);
  });

  it("is resumed by the next Run as any released Ticket is", async () => {
    tracker.addIssue({ number: 4 });
    workspace.pullBaseFailure = unreachable();
    await processRun(pipeline());
    workspace.pullBaseFailure = undefined;

    const result = await processRun(pipeline());

    expect(result.outcomes).toMatchObject([{ outcome: "merged", ticket: 4 }]);
    expect(runner.stages()).toEqual(["implement", "verify", "verify"]);
  });

  const BAD_GATEWAY = "gh: Bad Gateway (HTTP 502)";
  const commentFault = () =>
    new OutsideFault("github", "gh api --method POST comments", BAD_GATEWAY, `\`gh api --method POST comments\` exited 1\n${BAD_GATEWAY}`);

  it("ends it over a hand-off the fault cut short, reporting the Ticket handed off", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    // A branch a human holds, so the hand-off keeps no state, and its comment fails.
    workspace.branches.add("agent/4");
    tracker.comment = async () => {
      throw commentFault();
    };

    const result = await processRun(pipeline());

    expect(processed()).toEqual([4]);
    expect(result.outcomes).toMatchObject([
      { outcome: "handed-off", ticket: 4, stage: "setup", fault: { side: "github" } },
    ]);
    expect(result.stop).toEqual({
      reason: "github",
      command: "gh api --method POST comments",
      line: BAD_GATEWAY,
    });
    expect(logged).toContain("#4 stopped the run · GitHub failure");
    expect(tracker.issue(5).assignees).toEqual([]);
  });

  it("keeps the stop of whichever came first, a cut-short hand-off or a Release", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    // #5 is handed off at setup, its comment failing, while #4 is still in its
    // implement Stage; #4 is then released over the remote.
    workspace.pullBaseFailure = unreachable();
    workspace.branches.add("agent/5");
    tracker.comment = async () => {
      throw commentFault();
    };

    const result = await processRun(pipeline(2));

    expect(result.outcomes).toMatchObject([
      { outcome: "handed-off", ticket: 5, fault: { side: "github" } },
      { outcome: "released", ticket: 4, cause: "remote" },
    ]);
    expect(result.stop).toMatchObject({ reason: "github", command: "gh api --method POST comments" });
    expect(logged).toContain("#5 stopped the run · GitHub failure");
    expect(logged).not.toContain("#4 stopped the run · remote unreachable");
  });

  it("is resumed by the next Run as stranded when the hand-off kept its state and claim", async () => {
    tracker.addIssue({ number: 4 });
    runner.queue("implement", { ok: false, failure: "nonzero-exit" });
    const comment = tracker.comment.bind(tracker);
    tracker.comment = async (number, body) => {
      if (body.includes("ticket-runner:handoff")) throw commentFault();
      return await comment(number, body);
    };

    expect((await processRun(pipeline())).outcomes).toMatchObject([
      { outcome: "released", ticket: 4, stage: "implement", cause: "github" },
    ]);
    tracker.comment = comment;

    expect((await processRun(pipeline())).outcomes).toMatchObject([{ outcome: "merged", ticket: 4 }]);
  });

  // An outage that starts at the Release's first, second or third board write
  // and outlasts it, whether it leaves the claim on or only in-progress.
  it.each([0, 1, 2])(
    "is resumed by the next Run when GitHub fails from the Release's board write %i on",
    async (from) => {
      tracker.addIssue({ number: 4 });
      workspace.pullBaseFailure = unreachable();
      const original = {
        addLabel: tracker.addLabel,
        removeLabel: tracker.removeLabel,
        assign: tracker.assign,
        unassign: tracker.unassign,
      };
      let writes = 0;
      const failingFrom = (write: (number: number, value: string) => Promise<void>) =>
        async (number: number, value: string) => {
          // The claim's three writes go through; the Release's fail from `from` on.
          if (writes++ >= 3 + from) {
            throw new OutsideFault("github", "gh api --method POST labels", "gh: Bad Gateway (HTTP 502)", "x");
          }
          await write(number, value);
        };
      tracker.addLabel = failingFrom(original.addLabel.bind(tracker));
      tracker.removeLabel = failingFrom(original.removeLabel.bind(tracker));
      tracker.assign = failingFrom(original.assign.bind(tracker));
      tracker.unassign = failingFrom(original.unassign.bind(tracker));

      expect((await processRun(pipeline())).outcomes).toMatchObject([
        { outcome: "released", ticket: 4, stage: "rebase", cause: "remote" },
      ]);
      Object.assign(tracker, original);
      workspace.pullBaseFailure = undefined;

      expect((await processRun(pipeline())).outcomes).toMatchObject([{ outcome: "merged", ticket: 4 }]);
      expect(runner.stages()).toEqual(["implement", "verify", "verify"]);
    },
  );
});
