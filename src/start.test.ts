import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIG_FILENAME, loadConfig } from "./config.js";
import { CLAUDE_SECTION, CONVENTIONS_PATH, conventionsDoc } from "./conventions.js";
import { OPERATOR_SKILL_PATH, operatorSkill } from "./operator-skill.js";
import { SELF_HOSTING_GUIDANCE, STAGE_BOUNDARY_GUIDANCE } from "./prompts.js";
import { type Work, startRun } from "./start.js";
import { type Delay, RESIZE_SETTLE_MS, type Repeat, type Screen } from "./live-status.js";
import { lineColour, withoutColour } from "./terminal-colour.js";
import type { StopSource } from "./stop.js";
import {
  ANOTHER_HOST,
  FakeAgentRunner,
  FakeTracker,
  FakeWorkspace,
  THIS_HOST,
  stageResult,
} from "./testing/fakes.js";
import { settle } from "./testing/settle.js";
import { execution } from "./testing/executions.js";
import { throwOnFailure } from "./adapters/exec.js";

/** The six triage labels, under the names a Target keeps by default. */
const ALL_LABELS = [
  "needs-triage",
  "needs-info",
  "ready-for-agent",
  "ready-for-human",
  "wontfix",
  "in-progress",
];

/** The version this Run is, as the CLI resolves it once and hands it down. */
const VERSION = "0.4.0+331d79c";

const PASSING_VERDICT = {
  criteria: [{ number: 1, status: "met", evidence: "npm test is green" }],
  pass: true,
};

let repoRoot: string;
let tracker: FakeTracker;
let runner: FakeAgentRunner;
let workspace: FakeWorkspace;

beforeEach(() => {
  setUpTarget();
});

/** A fresh Target as `init` leaves it, with fresh fakes beside it. */
function setUpTarget(): void {
  repoRoot = mkdtempSync(join(tmpdir(), "ticket-runner-start-"));
  // A Target as `init` leaves it: its own package.json, the two ignored
  // directories, the conventions document, a `CLAUDE.md` pointing at it and
  // the Operator's skill.
  write("package.json", JSON.stringify({ scripts: { test: "vitest run" } }));
  write(".gitignore", ".worktrees/\n.ticket-runner/\n");
  write(CONVENTIONS_PATH, conventionsDoc(VERSION));
  write("CLAUDE.md", CLAUDE_SECTION);
  write(OPERATOR_SKILL_PATH, operatorSkill());

  tracker = new FakeTracker();
  for (const name of ALL_LABELS) tracker.labels.add(name);
  tracker.deleteBranchOnMergeEnabled = true;
  runner = new FakeAgentRunner({ verify: stageResult({ result: PASSING_VERDICT }) });
  workspace = new FakeWorkspace();
  // And pushed, so every Ticket's worktree has them too.
  pushInitFiles("main");
}

afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

function write(path: string, contents: string): void {
  mkdirSync(dirname(join(repoRoot, path)), { recursive: true });
  writeFileSync(join(repoRoot, path), contents);
}

/** The three files readiness asks of the remote, pushed to `branch` as `init` wrote them. */
function pushInitFiles(branch: string): void {
  workspace.pushFile(branch, CONVENTIONS_PATH, conventionsDoc(VERSION));
  workspace.pushFile(branch, "CLAUDE.md", CLAUDE_SECTION);
  workspace.pushFile(branch, OPERATOR_SKILL_PATH, operatorSkill());
}

/** The pipeline's own repository, as the CLI reads it off the package. */
const REPOSITORY = "jjongs2/ticket-runner";

/** One invocation, as the CLI makes it once the arguments are understood. */
async function start(
  work: Work = { command: "run" },
  signals?: StopSource,
  repository?: string,
  env: Record<string, string | undefined> = {},
  terminal?: boolean,
  drawn?: { screen: Screen; repeat?: Repeat; delay?: Delay },
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await startRun({
    work,
    repoRoot,
    config: loadConfig(repoRoot, VERSION),
    tracker,
    runner,
    workspace,
    runId: "run-1",
    version: VERSION,
    ...(repository === undefined ? {} : { repository }),
    command: "ticket-runner run",
    env,
    log: (line) => out.push(line),
    error: (line) => err.push(line),
    ...(signals === undefined ? {} : { signals }),
    ...(terminal === undefined ? {} : { terminal }),
    ...drawn,
  });
  return { code, out: out.join("\n"), lines: out, err: err.join("\n") };
}

/** Whether the Run lock was ever asked for, which a Run refused before it never is. */
function lockTaken(): boolean {
  return workspace.calls.includes("takeRunLock");
}

describe("a Target init has not set up", () => {
  it("refuses a gitignore missing one of the pipeline's directories", async () => {
    write(".gitignore", "node_modules/\n.ticket-runner/\n");

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain(".worktrees/");
    expect(err).toContain("ticket-runner init");
    expect(lockTaken()).toBe(false);
    // No candidate read, and nothing written on GitHub either.
    expect(tracker.calls).toEqual([]);
  });

  it("refuses a Target missing a triage label, and creates none", async () => {
    tracker.labels.delete("ready-for-human");

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain("ready-for-human");
    expect(err).toContain("ticket-runner init");
    expect(tracker.createdLabels).toEqual([]);
    expect(lockTaken()).toBe(false);
    expect(tracker.calls).toEqual([]);
  });

  it("refuses a Target with no conventions document", async () => {
    rmSync(join(repoRoot, CONVENTIONS_PATH));

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain(CONVENTIONS_PATH);
    expect(err).toContain("ticket-runner init");
    expect(lockTaken()).toBe(false);
    expect(tracker.calls).toEqual([]);
  });

  it("refuses a `CLAUDE.md` that does not point at the conventions document", async () => {
    write("CLAUDE.md", "# acme\n\nNothing about the pipeline here.\n");

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain("CLAUDE.md");
    expect(err).toContain("ticket-runner init");
    expect(lockTaken()).toBe(false);
    expect(tracker.calls).toEqual([]);
  });

  it("refuses a conventions document carrying no version stamp", async () => {
    write(CONVENTIONS_PATH, "# ticket-runner conventions\n\nFrom an older pipeline.\n");

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain(CONVENTIONS_PATH);
    expect(err).toContain("no version");
    expect(err).toContain("ticket-runner init");
    expect(lockTaken()).toBe(false);
    expect(tracker.calls).toEqual([]);
  });

  it("refuses a repository that keeps a pull request's branch after it merges", async () => {
    tracker.deleteBranchOnMergeEnabled = false;

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain("does not delete a pull request's branch");
    expect(err).toContain("ticket-runner init");
    expect(lockTaken()).toBe(false);
    expect(tracker.calls).toEqual([]);
  });

  it("refuses a Host without gh, saying so rather than crashing on the first GitHub call", async () => {
    tracker.authenticationAnswer = "not-installed";

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toBe(
      "This repository is not set up: `gh` is not installed — install the GitHub CLI from https://cli.github.com first. Run `ticket-runner init` here and start again; a run puts nothing in place itself.",
    );
    expect(lockTaken()).toBe(false);
  });

  it("refuses a narrowed Run on a Host without gh too", async () => {
    tracker.addIssue({ number: 4 });
    tracker.authenticationAnswer = "not-installed";

    const { code, err } = await start({ command: "run", tickets: [4] });

    expect(code).toBe(2);
    expect(err).toContain("`gh` is not installed");
    expect(lockTaken()).toBe(false);
  });

  it("asks the Target's own files before whether gh is installed", async () => {
    rmSync(join(repoRoot, OPERATOR_SKILL_PATH));
    tracker.authenticationAnswer = "not-installed";

    const { err } = await start();

    expect(err).toContain(OPERATOR_SKILL_PATH);
    expect(err).not.toContain("`gh`");
  });

  it("refuses a Target without the Operator's skill", async () => {
    rmSync(join(repoRoot, OPERATOR_SKILL_PATH));

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain(OPERATOR_SKILL_PATH);
    expect(err).toContain("ticket-runner init");
    expect(lockTaken()).toBe(false);
    expect(tracker.calls).toEqual([]);
  });

  it("asks only whether the Operator's skill is there, never what it says", async () => {
    write(OPERATOR_SKILL_PATH, "---\nname: ticket-runner\n---\n\nAn older copy.\n");
    tracker.addIssue({ number: 4 });

    const { code } = await start();

    expect(code).toBe(0);
  });

  it("refuses a narrowed Run on a repository that keeps merged branches too", async () => {
    tracker.addIssue({ number: 4 });
    tracker.deleteBranchOnMergeEnabled = false;

    const { code, err } = await start({ command: "run", tickets: [4] });

    expect(code).toBe(2);
    expect(err).toContain("does not delete a pull request's branch");
    expect(lockTaken()).toBe(false);
    expect(tracker.calls).toEqual([]);
  });

  it("asks only whether the conventions document is there and stamped, never what it says", async () => {
    write(
      CONVENTIONS_PATH,
      `${conventionsDoc(VERSION).split("\n")[0]}\n\nA hand-edited copy, saying something else.\n`,
    );
    tracker.addIssue({ number: 4 });

    const { code } = await start();

    expect(code).toBe(0);
    expect(tracker.calls).toContain("listCandidates:ready-for-agent");
  });

  it("refuses the document's absence, and never what version wrote it", async () => {
    write(CONVENTIONS_PATH, conventionsDoc("0.9.0"));
    tracker.addIssue({ number: 4 });

    const { code } = await start();

    expect(code).toBe(0);
    expect(tracker.calls).toContain("listCandidates:ready-for-agent");
  });

  it("takes a gitignore line however the Target punctuated it", async () => {
    write(".gitignore", "/.worktrees\n.ticket-runner\n");
    tracker.addIssue({ number: 4 });

    const { code } = await start();

    expect(code).toBe(0);
  });

  it("refuses a narrowed Run on the same Target as any Run", async () => {
    tracker.addIssue({ number: 4 });
    rmSync(join(repoRoot, CONVENTIONS_PATH));

    const { code, err } = await start({ command: "run", tickets: [4] });

    expect(code).toBe(2);
    expect(err).toContain(CONVENTIONS_PATH);
    expect(err).toContain("ticket-runner init");
    expect(lockTaken()).toBe(false);
    expect(tracker.calls).toEqual([]);
  });

  it("refuses a narrowed Run over a missing label too, and claims nothing", async () => {
    tracker.addIssue({ number: 4 });
    tracker.labels.delete("in-progress");

    const { code, err } = await start({ command: "run", tickets: [4] });

    expect(code).toBe(2);
    expect(err).toContain("in-progress");
    expect(tracker.createdLabels).toEqual([]);
    expect(lockTaken()).toBe(false);
    expect(tracker.calls).toEqual([]);
  });
});

describe("a Target whose remote lacks what init wrote", () => {
  it("refuses a Target that pushed none of it, saying to push rather than to run init", async () => {
    workspace.remoteFiles.clear();

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain(CONVENTIONS_PATH);
    expect(err).toContain("`origin/main`");
    expect(err).toContain("push");
    expect(err).not.toContain("ticket-runner init");
    expect(lockTaken()).toBe(false);
  });

  it.each([
    [CONVENTIONS_PATH, CONVENTIONS_PATH],
    ["CLAUDE.md", "`CLAUDE.md`"],
    [OPERATOR_SKILL_PATH, OPERATOR_SKILL_PATH],
  ])("refuses a remote missing only %s, naming it", async (path, named) => {
    workspace.remoteFiles.get("main")?.delete(path);

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain(named);
    expect(err).toContain("`origin/main`");
    expect(lockTaken()).toBe(false);
  });

  it("refuses a remote whose conventions document carries no version stamp", async () => {
    workspace.pushFile("main", CONVENTIONS_PATH, "# Pipeline conventions\n");

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain(CONVENTIONS_PATH);
    expect(err).toContain("carries no version");
    expect(lockTaken()).toBe(false);
  });

  it("refuses a remote whose `CLAUDE.md` does not point at the conventions document", async () => {
    workspace.pushFile("main", "CLAUDE.md", "# Acme\n");

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain("`CLAUDE.md`");
    expect(err).toContain("`origin/main`");
  });

  it("still names init for a checkout missing an item, whatever the remote holds", async () => {
    rmSync(join(repoRoot, OPERATOR_SKILL_PATH));
    workspace.remoteFiles.clear();

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain(OPERATOR_SKILL_PATH);
    expect(err).toContain("ticket-runner init");
    expect(err).not.toContain("origin/main");
  });

  it("asks nothing of the remote about the gitignore, which only the checkout's copy governs", async () => {
    // Nothing seeded `.gitignore` on the remote, and the Run starts anyway.
    const { code } = await start();

    expect(code).toBe(0);
    expect(lockTaken()).toBe(true);
  });

  it("starts a Run it refused once the three files are pushed", async () => {
    workspace.remoteFiles.clear();
    expect((await start()).code).toBe(2);

    pushInitFiles("main");
    const { code } = await start();

    expect(code).toBe(0);
    expect(lockTaken()).toBe(true);
  });

  it("refuses a remote without the base branch at all as missing the items", async () => {
    tracker.defaultBranchName = "master";

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain(CONVENTIONS_PATH);
    expect(err).toContain("`origin/master`");
    expect(lockTaken()).toBe(false);
  });

  it("asks the base branch the config file names, and works against it", async () => {
    write(CONFIG_FILENAME, JSON.stringify({ baseBranch: "release" }));
    workspace.remoteFiles.clear();
    pushInitFiles("release");
    tracker.addIssue({ number: 4, labels: ["ready-for-agent"] });

    const { code } = await start();

    expect(code).toBe(0);
    expect(workspace.branchedFrom).toEqual(["release"]);
  });

  it("resolves the base branch once, and readiness and the Run use the same one", async () => {
    tracker.defaultBranchName = "master";
    workspace.remoteFiles.clear();
    pushInitFiles("master");
    tracker.addIssue({ number: 4, labels: ["ready-for-agent"] });

    const { code } = await start();

    expect(code).toBe(0);
    expect(tracker.defaultBranchLookups).toBe(1);
    expect(workspace.branchedFrom).toEqual(["master"]);
  });
});

/**
 * A Target an earlier pipeline left state files in, under the run directory:
 * resume state lives on the remote now, and nothing migrates them (ADR-0004).
 */
describe("a Target with state files left in its checkout", () => {
  it("refuses to start, naming the Tickets they belong to, and takes nothing", async () => {
    write(".ticket-runner/state/ticket-9.json", "{}");
    write(".ticket-runner/state/ticket-4.json", "{}");
    tracker.addIssue({ number: 6 });

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain("#4, #9");
    expect(err).toContain(join(".ticket-runner", "state"));
    expect(lockTaken()).toBe(false);
    expect(tracker.calls).toEqual([]);
  });

  it("refuses a narrowed Run too", async () => {
    write(".ticket-runner/state/ticket-4.json", "{}");
    tracker.addIssue({ number: 4 });

    const { code, err } = await start({ command: "run", tickets: [4] });

    expect(code).toBe(2);
    expect(err).toContain("#4");
    expect(lockTaken()).toBe(false);
  });

  it("starts as usual once the directory holds no Ticket's state", async () => {
    write(".ticket-runner/state/notes.txt", "a human's note");
    tracker.addIssue({ number: 6 });

    const { code } = await start();

    expect(code).toBe(0);
    expect(lockTaken()).toBe(true);
  });
});

describe("a Target init has set up", () => {
  it("takes the Frontier and creates no label on the way", async () => {
    tracker.addIssue({ number: 4 });

    const { code, out } = await start();

    expect(code).toBe(0);
    expect(out).toContain("merged   #4");
    expect(tracker.createdLabels).toEqual([]);
    expect(tracker.calls).not.toContain("createLabel:in-progress");
  });

  it("takes a named Ticket and creates no label either", async () => {
    tracker.addIssue({ number: 4 });

    const { code } = await start({ command: "run", tickets: [4] });

    expect(code).toBe(0);
    expect(tracker.createdLabels).toEqual([]);
  });

  it("takes only the Tickets a narrowed Run names, however many Lanes it has", async () => {
    write(CONFIG_FILENAME, JSON.stringify({ lanes: 3 }));
    for (const number of [4, 5, 6]) tracker.addIssue({ number });

    const { code, out } = await start({ command: "run", tickets: [4, 6] });

    expect(code).toBe(0);
    expect(out).toContain("merged   #4");
    expect(out).toContain("merged   #6");
    expect(out).not.toContain("#5");
    expect(tracker.calls).not.toContain("assign:5:pipeline-user");
  });

  it("fills as many Lanes as the Run was started with, whatever the config says", async () => {
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    const implementing = runner.holds("implement");

    const run = start({ command: "run", lanes: 2 });
    await implementing.started();
    await settle();

    // The config names no Lanes, which is one; the Run was told two.
    expect(runner.stages()).toEqual(["implement", "implement"]);

    implementing.release();
    const { code, out } = await run;

    expect(code).toBe(0);
    for (const number of [4, 5, 6]) expect(out).toContain(`merged   #${number}`);
  });

  it("exits 1 when a Lane handed its Ticket off and 0 when none did", async () => {
    write(CONFIG_FILENAME, JSON.stringify({ lanes: 2 }));
    for (const number of [4, 5]) tracker.addIssue({ number });
    // #4 is handed off; #5 merges, in a Lane of its own.
    runner.queue("implement", { ok: false, failure: "nonzero-exit" });

    const { code, out } = await start();

    expect(code).toBe(1);
    expect(out).toContain("handed   #4");
    expect(out).toContain("merged   #5");
  });

  it("fetches the full history of a shallow clone before it claims anything, and says so", async () => {
    tracker.addIssue({ number: 4 });
    workspace.shallow = true;
    let shallowAtClaim: boolean | undefined;
    const assign = tracker.assign.bind(tracker);
    tracker.assign = async (number, user) => {
      shallowAtClaim ??= workspace.shallow;
      await assign(number, user);
    };

    const { lines } = await start();

    expect(shallowAtClaim).toBe(false);
    expect(lines).toContain("the clone was shallow, so its full history was fetched");
  });

  it("says nothing of a clone that is not shallow", async () => {
    const { out } = await start();

    expect(out).not.toContain("shallow");
  });

  it("releases the Run lock it took", async () => {
    tracker.addIssue({ number: 4 });

    await start();

    expect(workspace.lock).toBeUndefined();
  });
});

/**
 * What the exit code reads off a Run: a hand-off first, then, for a narrowed
 * Run alone, whether it took any of the Tickets it was given.
 */
describe("the exit code", () => {
  it("is 1 for a narrowed Run that handed a Ticket off, whatever else it skipped", async () => {
    tracker.addIssue({ number: 4 });
    tracker.addIssue({ number: 5, labels: ["needs-triage"] });
    runner.queue("implement", { ok: false, failure: "nonzero-exit" });

    const { code } = await start({ command: "run", tickets: [4, 5] });

    expect(code).toBe(1);
  });

  it("is 2 for a narrowed Run that took none of its Tickets: skipped, blocked, or both", async () => {
    tracker.addIssue({ number: 4, labels: ["needs-triage"] });
    tracker.addIssue({ number: 5, body: "no criteria here" });
    tracker.addIssue({ number: 6 });
    tracker.openBlockers.set(6, 1);

    const { code, out } = await start({ command: "run", tickets: [4, 5, 6, 99] });

    expect(code).toBe(2);
    expect(out).toContain("skipped  #4 not-ready");
    expect(out).toContain("skipped  #5 no-criteria");
    expect(out).toContain("skipped  #6 blocked");
    expect(out).toContain("skipped  #99 no-issue");
    // Refused nothing: the Run started, took its lock and gave it back.
    expect(lockTaken()).toBe(true);
    expect(workspace.lock).toBeUndefined();
  });

  it("is 0 for a narrowed Run that merged one Ticket and skipped the rest", async () => {
    tracker.addIssue({ number: 4 });
    tracker.addIssue({ number: 5, assignees: ["octocat"] });

    const { code, out } = await start({ command: "run", tickets: [4, 5] });

    expect(code).toBe(0);
    expect(out).toContain("skipped  #5 claimed");
  });

  it("is 0 for a narrowed Run whose only Ticket was released, which counts as taken", async () => {
    tracker.addIssue({ number: 4 });
    runner.queue("implement", { ok: false, failure: "rate-limited" });

    const { code, out } = await start({ command: "run", tickets: [4] });

    expect(code).toBe(0);
    expect(out).toContain("released #4");
  });

  it("is 0 for a Run that was not narrowed and skipped every candidate", async () => {
    tracker.addIssue({ number: 4, body: "no criteria here" });

    const { code, out } = await start();

    expect(code).toBe(0);
    expect(out).toContain("skipped  #4 no-criteria");
  });
});

describe("what a Run's Stages are billed to", () => {
  /** A Host that exports a key, as a shell with one in its profile does. */
  const KEYED = { ANTHROPIC_API_KEY: "sk-ant-host-key" };

  it("is the subscription without `--api-key`, even on a Host that exports a key", async () => {
    tracker.addIssue({ number: 4 });

    const { code, lines } = await start({ command: "run" }, undefined, undefined, KEYED);

    expect(code).toBe(0);
    expect(runner.requests.map((request) => request.credential)).toEqual([
      "subscription",
      "subscription",
    ]);
    expect(lines.at(-1)?.split("\n")[2]).toBe(
      `ticket-runner ${VERSION} run run-1 · 0m · subscription`,
    );
  });

  it("is the Host's key for every Stage of a Run started with `--api-key`", async () => {
    tracker.addIssue({ number: 4 });
    runner.queue("implement", { apiKeySource: "ANTHROPIC_API_KEY", costUsd: 10.53 });

    const { code, lines } = await start(
      { command: "run", apiKey: true },
      undefined,
      undefined,
      KEYED,
    );

    expect(code).toBe(0);
    expect(runner.requests.map((request) => request.credential)).toEqual(["api-key", "api-key"]);
    expect(lines.at(-1)?.split("\n")[2]).toBe(
      `ticket-runner ${VERSION} run run-1 · 0m · API key · $10.53`,
    );
  });

  it.each([{}, { ANTHROPIC_API_KEY: "" }])(
    "refuses `--api-key` on a Host that exports no key, before the lock",
    async (env) => {
      tracker.addIssue({ number: 4 });

      const { code, err } = await start({ command: "run", apiKey: true }, undefined, undefined, env);

      expect(code).toBe(2);
      expect(err).toMatch(/^`--api-key` runs every session on the `ANTHROPIC_API_KEY`/);
      expect(lockTaken()).toBe(false);
      expect(tracker.calls).toEqual([]);
      expect(runner.requests).toEqual([]);
    },
  );

  it("refuses `--api-key` on a cloud Host, key or no key, before the lock", async () => {
    tracker.addIssue({ number: 4 });

    const { code, err } = await start({ command: "run", apiKey: true }, undefined, undefined, {
      ...KEYED,
      CLAUDE_CODE_REMOTE: "true",
    });

    expect(code).toBe(2);
    expect(err).toMatch(/^`--api-key` needs a workstation:/);
    expect(lockTaken()).toBe(false);
    expect(tracker.calls).toEqual([]);
  });

  it("names a Stage billed to something else in the log and the summary", async () => {
    tracker.addIssue({ number: 4 });
    runner.queue("implement", { apiKeySource: "apiKeyHelper", costUsd: 4.15 });

    const { out } = await start();

    expect(out).toContain("#4 implement ran on apiKeySource apiKeyHelper, not the subscription (none)");
    expect(out).toContain("  billed   #4 implement · apiKeySource apiKeyHelper · $4.15");
  });

  it("starts a subscription Run on a cloud Host as before", async () => {
    tracker.addIssue({ number: 4 });

    const { code } = await start({ command: "run" }, undefined, undefined, {
      CLAUDE_CODE_REMOTE: "true",
    });

    expect(code).toBe(0);
  });
});

describe("the plugin the Stages drive", () => {
  it("refuses a Host that lists no install path for it, naming it and its install, before the lock", async () => {
    tracker.addIssue({ number: 4 });
    runner.preflightAnswer = { runs: true };

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toBe(
      "The `mattpocock-skills` plugin is not installed: `claude plugin list --json` lists no `mattpocock-skills@…` entry with an `installPath`, and every session loads the plugin from there. Install it with `claude plugin marketplace add anthropics/claude-plugins-official` and `claude plugin install mattpocock-skills@claude-plugins-official`, and start again.",
    );
    expect(lockTaken()).toBe(false);
    expect(runner.requests).toEqual([]);
    expect(tracker.calls).toEqual([]);
  });

  it("refuses a narrowed Run on that Host too", async () => {
    tracker.addIssue({ number: 4 });
    runner.preflightAnswer = { runs: true };

    const { code, err } = await start({ command: "run", tickets: [4] });

    expect(code).toBe(2);
    expect(err).toContain("The `mattpocock-skills` plugin is not installed");
    expect(lockTaken()).toBe(false);
    expect(runner.requests).toEqual([]);
  });

  it("names a `claude` that cannot be run as that, before the lock", async () => {
    tracker.addIssue({ number: 4 });
    runner.preflightAnswer = { runs: false };

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toBe(
      "`claude` could not be run: install the Claude Code CLI, then the `mattpocock-skills` plugin, and start again.",
    );
    expect(lockTaken()).toBe(false);
    expect(runner.requests).toEqual([]);
  });

  it("asks once per Run, and hands every Stage the install path it found", async () => {
    tracker.addIssue({ number: 4 });
    runner.preflightAnswer = { runs: true, pluginDir: "/opt/plugins/mattpocock-skills" };

    const { code } = await start();

    expect(code).toBe(0);
    expect(runner.preflights).toBe(1);
    expect(runner.requests.map((request) => request.pluginDir)).toEqual([
      "/opt/plugins/mattpocock-skills",
      "/opt/plugins/mattpocock-skills",
    ]);
  });
});

describe("the Run lock", () => {
  const holder = {
    host: THIS_HOST,
    pid: 4321,
    command: "ticket-runner run",
    runId: "run-0",
    startedAt: "2026-09-17T09:00:00.000Z",
  };

  it("refuses a Run while another holds the lock, naming it, and takes nothing", async () => {
    workspace.lock = { holder, running: true };
    tracker.addIssue({ number: 4 });

    const { code, err } = await start();

    expect(code).toBe(2);
    expect(err).toContain("`ticket-runner run`");
    expect(err).toContain("pid 4321");
    expect(workspace.lock).toEqual({ holder, running: true });
    expect(tracker.calls).not.toContain("assign:4:pipeline-user");
  });

  it("takes over a lock whose Run on this Host has gone, and releases it at the end", async () => {
    workspace.lock = { holder, running: false };
    tracker.addIssue({ number: 4 });

    const { code, out } = await start();

    expect(code).toBe(0);
    expect(out).toContain("merged   #4");
    expect(workspace.calls).toContain("takeOverRunLock");
    expect(workspace.lock).toBeUndefined();
  });

  it("records this Host as the holder, with the Run and its command line", async () => {
    tracker.addIssue({ number: 4 });
    let recorded: unknown;
    runner.leaves("implement", () => {
      recorded = workspace.lock?.holder;
    });

    await start();

    expect(recorded).toMatchObject({
      host: THIS_HOST,
      pid: process.pid,
      runId: "run-1",
      command: "ticket-runner run",
    });
  });

  it("keeps the Run's exit code when the lock cannot be released, and says so", async () => {
    tracker.addIssue({ number: 4 });
    workspace.releaseRunLock = async () => {
      throw new Error("could not reach origin");
    };

    const { code, out, err } = await start();

    expect(code).toBe(0);
    expect(out).toContain("merged   #4");
    expect(err).toContain("could not reach origin");
    expect(err).toContain("`ticket-runner/lock`");
  });

  describe("held from another Host", () => {
    const foreign = { ...holder, host: ANOTHER_HOST };

    it("refuses the Run, naming the Host, the Run and when it started", async () => {
      workspace.lock = { holder: foreign, running: true };
      tracker.addIssue({ number: 4 });

      const { code, err } = await start();

      expect(code).toBe(2);
      expect(err).toContain("the cloud machine of session `session_01other`");
      expect(err).toContain("run-0");
      expect(err).toContain("2026-09-17T09:00:00.000Z");
      expect(tracker.calls).not.toContain("assign:4:pipeline-user");
    });

    it("says it is released through an Operator or a free tip on GitHub", async () => {
      workspace.lock = { holder: foreign, running: true };

      const { err } = await start();

      expect(err).toContain("cloud session");
      expect(err).toContain("free tip to the `ticket-runner/lock` branch");
    });

    it("never takes it over, whatever this Host's process table says", async () => {
      // Nothing here can see a process on another Host, so a Run there that
      // is gone looks no different from one that is running.
      workspace.lock = { holder: foreign, running: false };
      tracker.addIssue({ number: 4 });

      const { code } = await start();

      expect(code).toBe(2);
      expect(workspace.lock).toEqual({ holder: foreign, running: false });
      expect(tracker.calls).not.toContain("assign:4:pipeline-user");
    });

    it("refuses a narrowed Run too, since it takes the same lock", async () => {
      workspace.lock = { holder: foreign, running: true };
      tracker.addIssue({ number: 4 });

      const { code, err } = await start({ command: "run", tickets: [4] });

      expect(code).toBe(2);
      expect(err).toContain("the cloud machine of session `session_01other`");
      expect(tracker.calls).not.toContain("assign:4:pipeline-user");
    });
  });
});

describe("the version a Run ran", () => {
  /** What the file beside this Run's transcripts says, if it is there at all. */
  function recorded(): string | undefined {
    const path = join(repoRoot, ".ticket-runner", "runs", "run-1", "version.txt");
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  }

  it("is named at the top of the Run's own transcript directory", async () => {
    tracker.addIssue({ number: 4 });

    await start();

    expect(recorded()).toBe(`${VERSION}\n`);
  });

  it("is there before the first Stage, so a killed Run still left it", async () => {
    tracker.addIssue({ number: 4 });
    let atFirstStage: string | undefined;
    const runStage = runner.run.bind(runner);
    runner.run = async (request) => {
      atFirstStage ??= recorded();
      return runStage(request);
    };

    await start();

    expect(atFirstStage).toBe(`${VERSION}\n`);
  });

  it("heads the summary the Run ends with", async () => {
    const { lines } = await start();

    expect(lines.at(-1)?.split("\n")[2]).toBe(
      `ticket-runner ${VERSION} run run-1 · 0m · subscription`,
    );
  });

  it("is the same string the progress comment on its Ticket carries", async () => {
    tracker.addIssue({ number: 4 });

    await start();

    const progress = tracker.updatedComments.at(-1)?.body ?? "";
    expect(progress.split("\n")[1]).toBe(
      `**ticket-runner** \`${VERSION}\` · run \`run-1\` · \`agent/4\``,
    );
  });
});

describe("the Run log", () => {
  it("opens by naming the Lane count", async () => {
    tracker.addIssue({ number: 4 });

    const { lines } = await start();

    expect(lines[0]).toBe(`ticket-runner ${VERSION} run run-1 · 1 lane`);
  });

  it("names a configured Lane count in the plural", async () => {
    write(CONFIG_FILENAME, JSON.stringify({ lanes: 3 }));
    tracker.addIssue({ number: 4 });

    const { lines } = await start();

    expect(lines[0]).toBe(`ticket-runner ${VERSION} run run-1 · 3 lanes`);
  });

  it("names the Lane count the Run was started with, whatever the config says", async () => {
    write(CONFIG_FILENAME, JSON.stringify({ lanes: 3 }));
    tracker.addIssue({ number: 4 });

    const { lines } = await start({ command: "run", lanes: 2 });

    expect(lines[0]).toBe(`ticket-runner ${VERSION} run run-1 · 2 lanes`);
  });

  it("names the Tickets a narrowed Run was given after its Lane count", async () => {
    write(CONFIG_FILENAME, JSON.stringify({ lanes: 3 }));
    tracker.addIssue({ number: 4 });

    const { lines } = await start({ command: "run", tickets: [4, 12, 13] });

    expect(lines[0]).toBe(`ticket-runner ${VERSION} run run-1 · 3 lanes · #4 #12 #13`);
  });

  it("starts every line between the opening and the summary with a Ticket number", async () => {
    tracker.addIssue({ number: 4 });
    tracker.addIssue({ number: 7 });
    // A Spec offered as a Ticket, so a guard's line is in the log as well.
    tracker.addIssue({ number: 9, subIssues: 2 });

    const { lines } = await start();

    // Split on newlines as well: an entry a Stage logs in two lines is two
    // lines in the transcript, and the second one has to carry the number too.
    // The blank line that sets them apart from the opening comes first.
    expect(lines[1]).toBe("");
    const ticketLines = lines.slice(2, -1).flatMap((entry) => entry.split("\n"));
    // claimed, implemented, verified and merged for each of #4 and #7, and the
    // guard's line for #9. Counted rather than bounded, so a new Ticket line
    // has to be looked at here rather than slipping past an inequality.
    expect(ticketLines).toHaveLength(9);
    for (const line of ticketLines) expect(line).toMatch(/^#\d+ /);
  });

  it("follows its opening with every notice that goes with it, then a blank line before the first Ticket line", async () => {
    tracker.publishedVersionTag = "v0.5.0";
    tracker.targetVisibility = undefined;
    workspace.shallow = true;
    // A file where the Run's transcript directory goes, so the version cannot be recorded there.
    write(join(".ticket-runner", "runs", "run-1"), "in the way");
    tracker.addIssue({ number: 4 });

    const { lines } = await start({ command: "run" }, undefined, REPOSITORY);

    expect(lines[0]).toBe(`ticket-runner ${VERSION} run run-1 · 1 lane`);
    expect(lines[1]).toMatch(/^A newer version is out: 0\.5\.0/);
    expect(lines[2]).toMatch(/^could not read whether the repository is public/);
    expect(lineColour(lines[2] ?? "")).toBeUndefined();
    expect(lines[3]).toBe("the clone was shallow, so its full history was fetched");
    expect(lines[4]).toMatch(/^could not record the version beside the transcripts: /);
    expect(lines[5]).toBe("");
    expect(lines[6]).toBe("#4 claimed");
  });

  it("opens its summary with a blank line and ---, with the header straight below it", async () => {
    tracker.addIssue({ number: 4 });

    const { lines } = await start();

    expect(lines.at(-2)).toBe("#4 merged · PR #100");
    expect(lines.at(-1)?.startsWith(`\n---\nticket-runner ${VERSION} run run-1 · `)).toBe(true);
    expect(lines.at(-1)).toMatch(/ · subscription\n {2}merged {3}#4 [^\n]*\n\nFrontier empty\.\n$/);
  });

  it("separates a Run with no Ticket line from its summary by the summary's blank line alone", async () => {
    const { out } = await start();

    expect(out).toMatch(new RegExp(`^ticket-runner \\S+ run run-1 · 1 lane\n\n---\nticket-runner `));
  });

  it("prints a failure's output once, however many events it fails", async () => {
    // #288's Run: one remote refusing SSH failed every push and the pull the
    // rebase starts with, each event with the same five lines.
    const ssh = [
      "git@github.com: Permission denied (publickey).",
      "fatal: Could not read from remote repository.",
      "",
      "Please make sure you have the correct access rights",
      "and the repository exists.",
    ].join("\n");
    const pull = "`git pull --ff-only origin main` exited 1";
    workspace.push = async (_cwd, branch) => {
      throw new Error(`\`git push -u origin ${branch}\` exited 128\n${ssh}`);
    };
    workspace.pullBaseFailure = new Error(`${pull}\n${ssh}`);
    tracker.addIssue({ number: 4 });

    const { out, lines } = await start();

    expect(out.split(ssh)).toHaveLength(2);
    const repeats = lines.filter((line) => line.endsWith(" · the same output as above"));
    expect(repeats.length).toBeGreaterThan(1);
    for (const line of repeats) expect(line).not.toContain("\n");
    expect(lines).toContain(`#4 handed off at rebase · ${pull} · the same output as above`);
    // The summary's row gives the one line, and its output is the hand-off's.
    expect(out).toContain(`  handed   #4 Ticket 4 · rebase · ${pull}\n`);
  });
});

/**
 * In a terminal, a human opens a Ticket or a pull request from the line that
 * names it, so each `#N` is an OSC 8 link to it on the Target; anywhere else,
 * the log file an Operator reads line by line included, the output is plain.
 */
describe("the numbers a Run prints", () => {
  /** `#<n>` as a terminal is handed it, a link to that issue on `acme/shop`. */
  function link(number: number): string {
    return `\x1b]8;;https://github.com/acme/shop/issues/${number}\x1b\\#${number}\x1b]8;;\x1b\\`;
  }

  /** What the Run printed with every OSC 8 sequence taken out. */
  function unlinked(text: string): string {
    return text.replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, "");
  }

  /**
   * A narrowed Run, from fresh fakes each time: #4 merges with a title quoting
   * other numbers and two Notes, which no width cuts here, #5 is handed off
   * when its fix commits nothing, and #57 has no issue.
   */
  async function narrowedRun(
    terminal: boolean | undefined,
    {
      named = true,
      unreadable = false,
      env = { NO_COLOR: "1" },
    }: { named?: boolean; unreadable?: boolean; env?: Record<string, string | undefined> } = {},
  ) {
    tracker = new FakeTracker();
    for (const name of ALL_LABELS) tracker.labels.add(name);
    tracker.deleteBranchOnMergeEnabled = true;
    tracker.repositoryName = named ? "acme/shop" : undefined;
    tracker.repositoryFails = unreadable;
    runner = new FakeAgentRunner({ verify: stageResult({ result: PASSING_VERDICT }) });
    workspace = new FakeWorkspace();
    pushInitFiles("main");

    tracker.addIssue({ number: 4, title: "Follow up on #2 after acme/other#12" });
    tracker.addIssue({ number: 5 });
    tracker.addIssue({ number: 9 });
    runner.queue(
      "implement",
      stageResult({
        result: {
          notes: [
            { ticket: 9, summary: "the help drifts from READMEs, see #12834 too" },
            { ticket: 9, summary: "the help drifts from READMEs, see #128 and the rest of it" },
          ],
        },
      }),
    );
    const unmet = stageResult({
      result: { criteria: [{ number: 1, status: "unmet", evidence: "red" }], pass: false },
    });
    runner.queue("verify", stageResult({ result: PASSING_VERDICT }));
    runner.queue("verify", unmet);

    return start({ command: "run", tickets: [4, 5, 57] }, undefined, undefined, env, terminal);
  }

  it("links every #N on standard output in a terminal, but one after a letter, digit or slash", async () => {
    const { out, lines } = await narrowedRun(true);

    expect(lines[0]).toBe(
      `ticket-runner ${VERSION} run run-1 · 1 lane · ${link(4)} ${link(5)} ${link(57)}`,
    );
    expect(lines).toContain(`${link(4)} claimed`);
    expect(lines).toContain(`${link(4)} implemented · agent/4`);
    expect(lines.some((line) => line.startsWith(`${link(4)} merged · PR ${link(100)}`))).toBe(true);
    expect(lines.some((line) => line.startsWith(`${link(5)} handed off at `))).toBe(true);
    expect(out).toContain(
      `  merged   ${link(4)} Follow up on ${link(2)} after acme/other#12 (PR ${link(100)})\n`,
    );
    expect(out).toContain(
      `  noted    ${link(9)} comment · from ${link(4)} implement · the help drifts from READMEs, see ${link(12834)} too\n`,
    );
    expect(out).toContain(
      `  noted    ${link(9)} comment · from ${link(4)} implement · the help drifts from READMEs, see ${link(128)} and the rest of it\n`,
    );
    expect(out).toContain(`  handed   ${link(5)} Ticket 5 · `);
    expect(out).toContain(`  skipped  ${link(57)} no-issue`);
    // Every number left plain is one the Run must not link: another
    // repository's.
    const plain = out.replace(/\x1b\]8;;[^\x1b]*\x1b\\#\d+\x1b\]8;;\x1b\\/g, "").match(/.#\d+./g);
    expect(plain).toEqual(["r#12 "]);
  });

  it("prints plain numbers when standard output is not a terminal", async () => {
    const { out, lines } = await narrowedRun(false);

    expect(out).not.toContain("\x1b");
    expect(lines[0]).toBe(`ticket-runner ${VERSION} run run-1 · 1 lane · #4 #5 #57`);
    expect(out).toContain("  merged   #4 Follow up on #2 after acme/other#12 (PR #100)\n");
    expect(out).toContain(
      "  noted    #9 comment · from #4 implement · the help drifts from READMEs, see #12834 too\n",
    );
    expect(out).toContain(
      "  noted    #9 comment · from #4 implement · the help drifts from READMEs, see #128 and the rest of it\n",
    );
    expect(out).toBe((await narrowedRun(undefined)).out);
  });

  it("prints in a terminal, links taken out, exactly what it prints anywhere else", async () => {
    const { out: linked } = await narrowedRun(true);
    const { out: plain } = await narrowedRun(false);

    expect(linked).not.toBe(plain);
    expect(unlinked(linked)).toBe(plain);
  });

  it("colours each line by what it asks of its reader, whole before the summary and the verb alone in a row", async () => {
    const { lines, out } = await narrowedRun(true, { env: {} });
    const blue = (number: number) => `\x1b[94m${link(number)}\x1b[0m`;

    // The opening is the Run's bookkeeping, and its numbers are still blue links.
    expect(lines[0]).toBe(
      `\x1b[2mticket-runner ${VERSION} run run-1 · 1 lane · \x1b[0m${blue(4)}\x1b[2m \x1b[0m${blue(5)}\x1b[2m \x1b[0m${blue(57)}`,
    );
    expect(lines).toContain(`${blue(4)}\x1b[2m claimed\x1b[0m`);
    expect(lines).toContain(`${blue(4)} implemented · agent/4`);
    expect(lines).toContain(`${blue(4)}\x1b[2m noted on \x1b[0m${blue(9)}`);
    expect(lines).toContain(`${blue(4)}\x1b[32m merged · PR \x1b[0m${blue(100)}`);
    expect(lines.some((line) => line.startsWith(`${blue(5)}\x1b[31m handed off at `))).toBe(true);
    expect(lines).toContain(`${blue(5)} fixing · 1 of 1 criteria unmet`);
    expect(lines).toContain(`${blue(57)} skipped · no-issue`);
    expect(out).toContain(`\n\n\x1b[2m---\x1b[0m\nticket-runner ${VERSION} run run-1 · `);
    expect(out).toContain(
      `  \x1b[32mmerged\x1b[0m   ${blue(4)} Follow up on ${blue(2)} after acme/other#12 (PR ${blue(100)})\n`,
    );
    expect(out).toContain(`  \x1b[31mhanded\x1b[0m   ${blue(5)} Ticket 5 · `);
    expect(out).toContain(
      `  \x1b[2mnoted\x1b[0m    ${blue(9)} comment · from ${blue(4)} implement · the help drifts from READMEs, see ${blue(12834)} too\n`,
    );
    expect(out).toContain(`  skipped  ${blue(57)} no-issue`);
  });

  describe("a 4xx whose command's arguments hold #N", () => {
    const BODY = '{"message":"Pull Request is not mergeable","status":"405"}';
    const SAID = "gh: Pull Request is not mergeable (HTTP 405)";
    const COMMAND =
      "`gh api --method PUT repos/{owner}/{repo}/pulls/100/merge -f commit_title=feat: x (#100) -f commit_message=Closes #5 …` exited 1";

    /** A Run in a terminal, colour on, whose one Ticket's merge GitHub refuses, printing `stderr`. */
    async function refusedMerge(stderr: string) {
      tracker = new FakeTracker();
      for (const name of ALL_LABELS) tracker.labels.add(name);
      tracker.deleteBranchOnMergeEnabled = true;
      tracker.repositoryName = "acme/shop";
      runner = new FakeAgentRunner({ verify: stageResult({ result: PASSING_VERDICT }) });
      workspace = new FakeWorkspace();
      pushInitFiles("main");
      tracker.addIssue({ number: 5 });
      tracker.squashMerge = async () => {
        throwOnFailure(
          "gh",
          [
            "api",
            "--method",
            "PUT",
            "repos/{owner}/{repo}/pulls/100/merge",
            "-f",
            "commit_title=feat: x (#100)",
            "-f",
            "commit_message=Closes #5\n\nWhat it does.",
          ],
          execution({ exitCode: 1, stdout: BODY, stderr }),
        );
      };
      return start({ command: "run", tickets: [5] }, undefined, undefined, {}, true);
    }

    const blue = (number: number) => `\x1b[94m${link(number)}\x1b[0m`;
    const dim = (line: string) => `\x1b[2m${line}\x1b[0m`;
    const red = (line: string) => `\x1b[31m${line}\x1b[0m`;

    it("gives standard error's one line on the event line, and the command and output under it, dim and unlinked", async () => {
      const { lines, out } = await refusedMerge(`${SAID}\n`);

      expect(lines).toContain(
        [
          `${blue(5)}${red(` handed off at merge · ${SAID}`)}`,
          dim(COMMAND),
          dim(BODY),
          dim(SAID),
        ].join("\n"),
      );
      expect(out).toContain(`  \x1b[31mhanded\x1b[0m   ${blue(5)} Ticket 5 · merge · ${SAID}\n`);
    });

    it("links no #N in the quoted command where it is the one line, on the event line or the summary row", async () => {
      const { lines, out } = await refusedMerge(`${SAID}\nanother line`);

      expect(lines).toContain(
        [`${blue(5)}${red(` handed off at merge · ${COMMAND}`)}`, dim(BODY), dim(SAID), dim("another line")].join(
          "\n",
        ),
      );
      expect(out).toContain(`  \x1b[31mhanded\x1b[0m   ${blue(5)} Ticket 5 · merge · ${COMMAND}\n`);
    });
  });

  it("prints in colour, colour codes taken out, byte for byte what it prints with NO_COLOR set", async () => {
    const { out: coloured } = await narrowedRun(true, { env: {} });
    const { out: noColour } = await narrowedRun(true, { env: { NO_COLOR: "1" } });

    expect(coloured).not.toBe(noColour);
    expect(noColour).not.toMatch(/\x1b\[[0-9;]*m/);
    expect(withoutColour(coloured)).toBe(noColour);
  });

  it("colours as it would with NO_COLOR unset when NO_COLOR is empty", async () => {
    const { out: empty } = await narrowedRun(true, { env: { NO_COLOR: "" } });

    expect(empty).toBe((await narrowedRun(true, { env: {} })).out);
  });

  it("colours nothing, and links nothing, when standard output is not a terminal", async () => {
    const { out } = await narrowedRun(false, { env: {} });

    expect(out).not.toContain("\x1b");
  });

  it("never colours standard error", async () => {
    write(CONVENTIONS_PATH, conventionsDoc("0.3.0"));
    tracker.addIssue({ number: 4 });

    const { err, out } = await start({ command: "run" }, undefined, undefined, {}, true);

    expect(err).toContain("warning:");
    expect(err).not.toContain("\x1b");
    expect(out).toContain("\x1b[");
  });

  it("leaves every number plain in a terminal where GitHub could not name the Target", async () => {
    const { out: plain } = await narrowedRun(false);

    expect((await narrowedRun(true, { named: false })).out).toBe(plain);
    // And where the tracker could not be asked at all.
    expect((await narrowedRun(true, { unreadable: true })).out).toBe(plain);
  });
});

/**
 * SIGTERM, from the Run lock down: these drive the whole invocation, so what
 * they say is that a signal really does reach the Lanes — the pieces below
 * `startRun` are held to what a Stop is by their own tests.
 */
describe("a Run a human stopped", () => {
  it("finishes the Ticket in flight and claims no other", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    const signals = new EventEmitter();
    const implementing = runner.holds("implement");

    const run = start({ command: "run" }, signals);
    await implementing.started();
    await settle();
    signals.emit("SIGTERM");
    implementing.release();
    const { code, out, lines } = await run;

    expect(lines).toContain("#4 left to finish · stopped");
    expect(tracker.pullRequest(100).merged).toBe(true);
    expect(tracker.calls).not.toContain("assign:5:pipeline-user");
    expect(out.trimEnd().split("\n").at(-1)).toMatch(/^Stopped at \d\d:\d\d · finishing #4\.$/);
    // The Stop is not an outcome, so the exit code is the one #4 earned.
    expect(code).toBe(0);
  });

  it("still exits 1 when the Ticket it was finishing was handed off", async () => {
    tracker.addIssue({ number: 4 });
    tracker.ci = { state: "failed", summary: "test failed", excerpt: "test\n1 test failed" };
    const signals = new EventEmitter();
    const implementing = runner.holds("implement");

    const run = start({ command: "run" }, signals);
    await implementing.started();
    await settle();
    signals.emit("SIGTERM");
    implementing.release();
    const { code } = await run;

    expect(code).toBe(1);
  });

  it("stops a narrowed Run as it stops any Run", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    const signals = new EventEmitter();
    const implementing = runner.holds("implement");

    const run = start({ command: "run", tickets: [4, 5] }, signals);
    await implementing.started();
    await settle();
    signals.emit("SIGTERM");
    implementing.release();
    const { code, out, lines } = await run;

    expect(code).toBe(0);
    expect(lines).toContain("#4 left to finish · stopped");
    expect(tracker.pullRequest(100).merged).toBe(true);
    expect(tracker.calls).not.toContain("assign:5:pipeline-user");
    expect(out.trimEnd().split("\n").at(-1)).toMatch(/^Stopped at \d\d:\d\d · finishing #4\.$/);
  });

  it("exits 2 when a narrowed Run is stopped before it took any of its Tickets", async () => {
    for (const number of [4, 5]) tracker.addIssue({ number });
    const signals = new EventEmitter();
    const listCandidates = tracker.listCandidates.bind(tracker);
    tracker.listCandidates = async (label) => {
      signals.emit("SIGTERM");
      return listCandidates(label);
    };

    const { code, out } = await start({ command: "run", tickets: [4, 5] }, signals);

    expect(tracker.calls).not.toContain("assign:4:pipeline-user");
    expect(out.trimEnd().split("\n").at(-1)).toMatch(/^Stopped at \d\d:\d\d · nothing to finish\.$/);
    expect(code).toBe(2);
  });

  it("stops listening once the Run is over, so the process can exit", async () => {
    tracker.addIssue({ number: 4 });
    const signals = new EventEmitter();

    await start({ command: "run" }, signals);

    expect(signals.listenerCount("SIGTERM")).toBe(0);
  });
});

describe("what a Run says about another version", () => {
  it("names both versions at the top of the log and at the head of the summary", async () => {
    tracker.publishedVersionTag = "v0.5.0";
    tracker.addIssue({ number: 4 });

    const { lines, out } = await start({ command: "run" }, undefined, REPOSITORY);

    // Straight after the opening line, and again above the summary's header.
    expect(lines[0]).toContain(`ticket-runner ${VERSION} run run-1`);
    expect(lines[1]).toContain("0.5.0");
    expect(lines[1]).toContain("0.4.0");
    const summary = (lines.at(-1) ?? "").trim().split("\n");
    expect(summary[0]).toBe("---");
    expect(summary[1]).toBe(lines[1]);
    expect(summary[2]).toContain(`ticket-runner ${VERSION} run run-1`);
  });

  it("says it once to a narrowed Run as well", async () => {
    tracker.publishedVersionTag = "v0.5.0";
    tracker.addIssue({ number: 4 });

    const { lines } = await start({ command: "run", tickets: [4] }, undefined, REPOSITORY);

    expect(lines[1]).toContain("0.5.0");
  });

  it("says nothing where this Run is the latest version", async () => {
    tracker.publishedVersionTag = "v0.4.0";
    tracker.addIssue({ number: 4 });

    const { out, code } = await start({ command: "run" }, undefined, REPOSITORY);

    expect(out).not.toContain("A newer version");
    expect(code).toBe(0);
  });

  it("says nothing and takes the Frontier anyway where the lookup fails", async () => {
    tracker.versionTagFails = true;
    tracker.addIssue({ number: 4 });

    const { out, code } = await start({ command: "run" }, undefined, REPOSITORY);

    expect(out).not.toContain("A newer version");
    expect(out).toContain("merged   #4");
    expect(code).toBe(0);
  });

  it("asks nothing at all where the package names no repository", async () => {
    tracker.publishedVersionTag = "v0.5.0";
    tracker.addIssue({ number: 4 });

    const { out } = await start();

    expect(tracker.versionTagLookups).toEqual([]);
    expect(out).not.toContain("A newer version");
  });
});

describe("what a Run tells its Stages about the checkout they stand in", () => {
  /**
   * One Ticket through all four Stages: verify finds a criterion unmet, so a
   * fix Stage runs, and the rebase before the merge conflicts once, so a
   * conflict Stage runs. Answers with every prompt the Run gave, by Stage.
   */
  async function everyStagePrompt(repository?: string): Promise<string[]> {
    tracker.addIssue({ number: 4 });
    runner.queue(
      "verify",
      stageResult({
        result: {
          criteria: [{ number: 1, status: "unmet", evidence: "npm test is red" }],
          pass: false,
        },
      }),
    );
    workspace.conflictOnce("CONFLICT (content): Merge conflict in src/a.ts");

    // A fix session commits, as the real one does when it mends anything.
    runner.leaves("fix", () => workspace.commits.push("fix(cli): mend the thing (#4)"));

    const { code } = await start({ command: "run" }, undefined, repository);

    expect(code).toBe(0);
    const stages = ["implement", "verify", "fix", "conflict"] as const;
    for (const stage of stages) expect(runner.prompts(stage)).not.toEqual([]);
    return stages.flatMap((stage) => runner.prompts(stage));
  }

  it("tells every Stage in the pipeline's own repository that the checkout is the pipeline", async () => {
    tracker.repositoryName = REPOSITORY;

    for (const prompt of await everyStagePrompt(REPOSITORY)) {
      expect(prompt).toContain(STAGE_BOUNDARY_GUIDANCE);
      expect(prompt).toContain(SELF_HOSTING_GUIDANCE);
    }
  });

  it("tells every Stage in another Target only what holds there", async () => {
    tracker.repositoryName = "acme/shop";

    for (const prompt of await everyStagePrompt(REPOSITORY)) {
      expect(prompt).toContain(STAGE_BOUNDARY_GUIDANCE);
      expect(prompt).not.toContain(SELF_HOSTING_GUIDANCE);
    }
  });

  it("treats a Target whose repository cannot be read as another Target", async () => {
    tracker.repositoryFails = true;

    for (const prompt of await everyStagePrompt(REPOSITORY)) {
      expect(prompt).toContain(STAGE_BOUNDARY_GUIDANCE);
      expect(prompt).not.toContain(SELF_HOSTING_GUIDANCE);
    }
  });

  it("treats a pipeline whose package names no repository as running in another Target", async () => {
    tracker.repositoryName = REPOSITORY;

    for (const prompt of await everyStagePrompt()) {
      expect(prompt).not.toContain(SELF_HOSTING_GUIDANCE);
    }
  });

  it("asks for the Target's repository once per Run, however many Tickets it takes", async () => {
    tracker.repositoryName = REPOSITORY;
    for (const number of [4, 5]) tracker.addIssue({ number });

    await start({ command: "run" }, undefined, REPOSITORY);

    expect(tracker.repositoryLookups).toBe(1);
    expect(runner.prompts("implement")).toHaveLength(2);
  });
});

/**
 * A transcript holds whatever the Host could see, so a Run keeps a handed-off
 * Ticket's off a public Target's remote unless the config says otherwise.
 */
describe("where a Run keeps a handed-off Ticket's transcripts", () => {
  const ON_REMOTE = "- Transcripts: `ticket-4/run-1/` on the `ticket-runner/state` branch";
  const ON_WORKSTATION =
    "- Transcripts: `.ticket-runner/runs/run-1/4/` on the Host, kept off the remote";

  function handOff(numbers: number[] = [4]): void {
    for (const number of numbers) tracker.addIssue({ number });
    tracker.ci = { state: "failed", summary: "test failed", excerpt: "test\n1 test failed" };
  }

  function handoffComments(): string[] {
    return tracker.comments
      .map((comment) => comment.body)
      .filter((body) => body.includes("Handed off"));
  }

  it("keeps them on a private Target's remote, as before, when the config says nothing", async () => {
    tracker.targetVisibility = "private";
    handOff();

    await start();

    expect(workspace.transcripts.get(4)).toEqual(["run-1"]);
    expect(handoffComments()[0]).toContain(ON_REMOTE);
  });

  it("keeps them off a public Target's remote, asking once however many Tickets it hands off", async () => {
    tracker.targetVisibility = "public";
    handOff([4, 5]);

    await start();

    expect(workspace.transcripts.size).toBe(0);
    expect(handoffComments()).toHaveLength(2);
    expect(handoffComments()[0]).toContain(ON_WORKSTATION);
    expect(tracker.pullRequest(100).body).toContain(
      "Run `run-1` · transcripts in `.ticket-runner/runs/run-1/4/` on the Host, kept off the remote",
    );
    expect(tracker.visibilityLookups).toBe(1);
  });

  it("says they go with the VM on a cloud Host", async () => {
    tracker.targetVisibility = "public";
    handOff();

    await start({ command: "run" }, undefined, undefined, { CLAUDE_CODE_REMOTE: "true" });

    expect(workspace.transcripts.size).toBe(0);
    expect(handoffComments()[0]).toContain(
      "- Transcripts: kept off the remote, on the cloud Host, so they go with its VM",
    );
  });

  it("counts a Target whose visibility cannot be read as public, and says so in one line", async () => {
    tracker.targetVisibility = undefined;
    handOff();

    const { lines } = await start();

    expect(workspace.transcripts.size).toBe(0);
    expect(lines.filter((line) => line.includes("counts as public"))).toHaveLength(1);
  });

  it("keeps them on a public Target's remote when the config says true", async () => {
    write(CONFIG_FILENAME, JSON.stringify({ keepTranscripts: true }));
    tracker.targetVisibility = "public";
    handOff();

    await start();

    expect(workspace.transcripts.get(4)).toEqual(["run-1"]);
    expect(handoffComments()[0]).toContain(ON_REMOTE);
    expect(tracker.visibilityLookups).toBe(0);
  });

  it("keeps them off a private Target's remote when the config says false", async () => {
    write(CONFIG_FILENAME, JSON.stringify({ keepTranscripts: false }));
    tracker.targetVisibility = "private";
    handOff();

    await start();

    expect(workspace.transcripts.size).toBe(0);
    expect(handoffComments()[0]).toContain(ON_WORKSTATION);
  });

  it("drops the line from a hand-off whose Run wrote no transcripts", async () => {
    tracker.targetVisibility = "public";
    workspace.noTranscriptsOnHost = true;
    handOff();

    await start();

    expect(handoffComments()[0]).not.toContain("Transcripts");
    expect(tracker.pullRequest(100).body).not.toContain("transcripts");
  });
});

describe("what a Run says about the Target's conventions document", () => {
  it("says nothing about a document its own version wrote", async () => {
    tracker.addIssue({ number: 4 });

    const { err } = await start();

    expect(err).not.toContain(CONVENTIONS_PATH);
  });

  it("warns once and names `init` for a document an older pipeline left", async () => {
    write(CONVENTIONS_PATH, conventionsDoc("0.3.0"));
    tracker.addIssue({ number: 4 });

    const { code, err, out } = await start();

    expect(err).toContain("warning:");
    expect(err).toContain("0.3.0");
    expect(err).toContain("ticket-runner init");
    expect(err.split("\n").filter((line) => line.includes(CONVENTIONS_PATH))).toHaveLength(1);
    // Warned, and then the Run did exactly what it came for.
    expect(out).toContain("merged   #4");
    expect(code).toBe(0);
  });

  it("warns and names the upgrade for a document a newer pipeline left", async () => {
    write(CONVENTIONS_PATH, conventionsDoc("0.5.0"));
    tracker.addIssue({ number: 4 });

    const { code, err, out } = await start();

    expect(err).toContain("0.5.0");
    expect(err).toContain("upgrade");
    expect(err).not.toContain("ticket-runner init");
    expect(out).toContain("merged   #4");
    expect(code).toBe(0);
  });

  it("rewrites nothing it warned about", async () => {
    const older = conventionsDoc("0.3.0");
    write(CONVENTIONS_PATH, older);
    tracker.addIssue({ number: 4 });

    await start();

    expect(readFileSync(join(repoRoot, CONVENTIONS_PATH), "utf8")).toBe(older);
  });
});

/**
 * Where standard output is a terminal, the Run draws the live status below its
 * lines; anywhere else it prints what it always printed. Either way it is the
 * same Run: the live status asks nothing of anything and writes no file.
 */
describe("the live status", () => {
  /** The rule across the terminal {@link screen} gives. */
  const RULE = "─".repeat(120);

  /**
   * A terminal that keeps every write, as wide as a terminal is, and counts
   * who listens for it to resize.
   */
  function screen() {
    const writes: string[] = [];
    const listening = new Set<() => void>();
    const drawn: Screen = {
      write: (text) => writes.push(text),
      columns: () => 120,
      onResize: (resized) => {
        listening.add(resized);
        return () => listening.delete(resized);
      },
    };
    return { writes, drawn, listening };
  }

  /**
   * Redraws the test fires itself, and whether the Run stopped them, and the
   * wait for a resize to settle, which ends when the test moves its clock past
   * it.
   */
  function redraws() {
    const state = { tick: (): void => {}, stopped: false };
    const repeat: Repeat = (_ms, tick) => {
      state.tick = tick;
      return () => {
        state.stopped = true;
      };
    };
    const clock = { now: 0 };
    const waits = new Set<{ at: number; done: () => void }>();
    const delay: Delay = (ms, done) => {
      const wait = { at: clock.now + ms, done };
      waits.add(wait);
      return () => {
        waits.delete(wait);
      };
    };
    /** Move the clock on by `ms`, ending each wait due by then. */
    const advance = (ms: number) => {
      clock.now += ms;
      for (const wait of [...waits]) {
        if (wait.at <= clock.now && waits.delete(wait)) wait.done();
      }
    };
    return { state, repeat, delay, advance, waits };
  }

  /**
   * What a terminal shows once every write has landed: each erase takes back
   * the lines the status drew, and every line printed above it stays.
   */
  function onScreen(writes: string[]): string {
    let lines: string[] = [];
    for (const write of writes) {
      const erase = /^\r\x1b\[(\d+)A\x1b\[J/.exec(write);
      if (erase !== null) lines = lines.slice(0, lines.length - Number(erase[1]));
      lines.push(...write.slice(erase?.[0].length ?? 0).split("\n").slice(0, -1));
    }
    return lines.join("\n");
  }

  /** The status drawn last: the lines from the last rule down. */
  function lastStatus(writes: string[]): string[] {
    const shown = onScreen(writes).split("\n");
    return shown.slice(shown.lastIndexOf(RULE) - 1);
  }

  /**
   * Two Lanes and three Tickets: #4 and #6 merge, #5 is handed off when its
   * implement Stage fails, and every implement Stage makes two tool calls.
   */
  function threeTickets(): void {
    write(CONFIG_FILENAME, JSON.stringify({ lanes: 2 }));
    for (const number of [4, 5, 6]) tracker.addIssue({ number });
    tracker.repositoryName = undefined;
    runner.queue("implement", stageResult());
    runner.queue("implement", { ok: false, failure: "nonzero-exit" });
    runner.makes("implement", [
      { name: "Read", input: { file_path: join(repoRoot, "src/a.ts") } },
      { name: "Bash", input: { command: "npm test" } },
    ]);
  }

  /**
   * `target` with every method it is asked counted in `calls`, reads included,
   * with the arguments it was given, the Target's root and the clock's times
   * named as such, since two Runs share neither.
   */
  function counted<T extends object>(target: T, name: string, calls: string[]): T {
    return new Proxy(target, {
      get(object, key, receiver) {
        const value: unknown = Reflect.get(object, key, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const given = (JSON.stringify(args) ?? "")
            .replaceAll(repoRoot, "<root>")
            .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, "<time>");
          calls.push(`${name}.${String(key)}(${given})`);
          return (value as (...given: unknown[]) => unknown).apply(object, args);
        };
      },
    });
  }

  /** Every file under `.ticket-runner/`, by its path there, with the Target's root named as such. */
  function runFiles(): Record<string, string> {
    const directory = join(repoRoot, ".ticket-runner");
    const files: Record<string, string> = {};
    for (const name of readdirSync(directory, { recursive: true, encoding: "utf8" }).sort()) {
      const path = join(directory, name);
      if (statSync(path).isFile()) {
        files[name] = readFileSync(path, "utf8").replaceAll(repoRoot, "<root>");
      }
    }
    return files;
  }

  it("makes the same calls in the same order, and leaves the same files, in a terminal and out of one", async () => {
    const runs: { calls: string[]; files: Record<string, string>; code: number }[] = [];
    for (const terminal of [true, false]) {
      const firstRoot = repoRoot;
      setUpTarget();
      rmSync(firstRoot, { recursive: true, force: true });
      threeTickets();
      const calls: string[] = [];
      tracker = counted(tracker, "tracker", calls);
      workspace = counted(workspace, "workspace", calls);
      const { drawn } = screen();

      const { code } = await start(
        { command: "run" },
        undefined,
        undefined,
        { NO_COLOR: "1" },
        terminal,
        terminal ? { screen: drawn, repeat: redraws().repeat } : undefined,
      );

      runs.push({ calls, files: runFiles(), code });
    }
    const [inTerminal, elsewhere] = runs;

    expect(inTerminal?.code).toBe(1);
    expect(inTerminal?.calls.length).toBeGreaterThan(50);
    expect(inTerminal?.calls).toContain("tracker.getIssue([4])");
    expect(inTerminal?.calls).toContain("workspace.readState([4])");
    expect(inTerminal?.calls).toEqual(elsewhere?.calls);
    expect(Object.keys(inTerminal?.files ?? {})).toContain("runs/run-1/version.txt");
    expect(inTerminal?.files).toEqual(elsewhere?.files);
  });

  it("prints every line above it in the same words, and the summary in its place, its rule across the terminal", async () => {
    threeTickets();
    const { out: plain } = await start({ command: "run" }, undefined, undefined, { NO_COLOR: "1" });
    setUpTarget();
    threeTickets();
    const { writes, drawn, listening } = screen();
    const { state, repeat } = redraws();

    const { code, lines } = await start(
      { command: "run" },
      undefined,
      undefined,
      { NO_COLOR: "1" },
      true,
      { screen: drawn, repeat },
    );

    expect(code).toBe(1);
    // Nothing went to the log: a terminal is written as a screen.
    expect(lines).toEqual([]);
    expect(writes.length).toBeGreaterThan(5);
    expect(writes.join("")).toContain(`\n${RULE}\nRunning · `);
    // The log's `---` is the one line the terminal draws otherwise.
    expect(plain.split("\n").filter((line) => line === "---")).toHaveLength(1);
    expect(onScreen(writes)).toBe(
      plain
        .split("\n")
        .map((line) => (line === "---" ? RULE : line))
        .join("\n"),
    );
    expect(state.stopped).toBe(true);
    expect(listening.size).toBe(0);
  });

  it("draws each Lane's point, Ticket, time and the Stage's last call while the Run works", async () => {
    threeTickets();
    const implementing = runner.holds("implement");
    const { writes, drawn } = screen();
    const { state, repeat } = redraws();

    const run = start({ command: "run" }, undefined, undefined, { NO_COLOR: "1" }, true, {
      screen: drawn,
      repeat,
    });
    await implementing.started();
    await settle();
    state.tick();

    expect(lastStatus(writes)).toEqual([
      "",
      RULE,
      "Running · 2/2 lanes · 0m",
      "  implement  #4       0s · Bash(npm test)",
      "  implement  #5       0s · Bash(npm test)",
    ]);

    implementing.release();
    await run;
  });

  it.each([
    ["counts the rows its lines fold into in a terminal the environment says folds", { TMUX: "/tmp/tmux-1000/default,1,0" }, 1 + 3 + 1 + 2 + 2],
    ["moves up one row per line in a terminal the environment does not say folds", {}, 5],
  ])("%s, when the terminal narrows", async (_, env, rows) => {
    threeTickets();
    const implementing = runner.holds("implement");
    let width = 120;
    const writes: string[] = [];
    const listening = new Set<() => void>();
    const drawn: Screen = {
      write: (text) => writes.push(text),
      columns: () => width,
      onResize: (resized) => {
        listening.add(resized);
        return () => listening.delete(resized);
      },
    };

    const { state, repeat, delay, advance, waits } = redraws();

    const run = start({ command: "run" }, undefined, undefined, { NO_COLOR: "1", ...env }, true, {
      screen: drawn,
      repeat,
      delay,
    });
    await implementing.started();
    await settle();
    state.tick();
    // The status now: a blank line, the 120-column rule, the header and two
    // rows of 41 columns, `  implement  #4       0s · Bash(npm test)`.
    width = 40;
    for (const resized of listening) resized();
    const written = writes.length;
    advance(RESIZE_SETTLE_MS);

    expect(writes).toHaveLength(written + 1);
    expect(writes.at(-1)?.startsWith(`\r\x1b[${rows}A\x1b[J`)).toBe(true);

    implementing.release();
    await run;
    expect(listening.size).toBe(0);
    expect(waits.size).toBe(0);
  });

  it("names the Ticket in the Landing for a Lane that waits behind it", async () => {
    threeTickets();
    const ci = tracker.holdsCi();
    const { writes, drawn } = screen();
    const { state, repeat } = redraws();

    const run = start({ command: "run" }, undefined, undefined, { NO_COLOR: "1" }, true, {
      screen: drawn,
      repeat,
    });
    // #4 waits for its CI inside the Landing; #5 was handed off, and #6
    // reaches its rebase behind #4.
    await ci.started();
    await settle();
    state.tick();

    expect(lastStatus(writes).slice(3)).toEqual([
      "  ci         #4       0s",
      "  waiting    #6       0s · for #4 to land",
    ]);

    ci.release();
    await run;
  });

  it("leaves the last status drawn, and stops redrawing, when the Run ends in an error", async () => {
    write(CONFIG_FILENAME, JSON.stringify({ lanes: 2 }));
    tracker.addIssue({ number: 4 });
    tracker.repositoryName = undefined;
    const listCandidates = tracker.listCandidates.bind(tracker);
    let listings = 0;
    tracker.listCandidates = async (label) => {
      listings += 1;
      if (listings > 1) throw new Error("gh: HTTP 502");
      return listCandidates(label);
    };
    const { writes, drawn, listening } = screen();
    const { state, repeat } = redraws();

    const started = start({ command: "run" }, undefined, undefined, { NO_COLOR: "1" }, true, {
      screen: drawn,
      repeat,
    });

    await expect(started).rejects.toThrow("gh: HTTP 502");
    expect(state.stopped).toBe(true);
    // The last write drew the status, and nothing erased it: it shows where
    // #4 was when it was last drawn, and the cursor is below it.
    expect(writes.at(-1)).toMatch(new RegExp(`\n${RULE}\nRunning · [^\n]*\n {2}merge {6}#4 {7}0s\n$`));
    expect(lastStatus(writes)[2]).toMatch(/^Running · 1\/2 lanes · 0m/);
    expect(listening.size).toBe(0);
    expect(writes.join("")).not.toContain("Frontier");
  });
});
