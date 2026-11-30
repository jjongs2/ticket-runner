import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { pipelineVersion } from "./adapters/version.js";
import { CLAUDE_SECTION, CONVENTIONS_PATH, conventionsDoc } from "./conventions.js";
import { initTarget } from "./init.js";
import { OPERATOR_SKILL_PATH, operatorSkill } from "./operator-skill.js";
import { STAGE_ENV_VAR } from "./stage-guard.js";
import { FakeAgentRunner, FakeTracker } from "./testing/fakes.js";

let repoRoot: string;
let tracker: FakeTracker;
let runner: FakeAgentRunner;

/** The version this Run is, as the CLI resolves it once and hands it down. */
const VERSION = "0.4.0+331d79c";

/** The six triage labels, in the order {@link initTarget} creates them. */
const ALL_LABELS = [
  "needs-triage",
  "needs-info",
  "ready-for-agent",
  "ready-for-human",
  "wontfix",
  "in-progress",
];

/** A Target that has everything only the human can put there. */
function readyToReport(root: string): void {
  write(root, "package.json", JSON.stringify({ scripts: { test: "vitest run" } }));
  write(root, join(".github", "workflows", "ci.yml"), "on: push\n");
}

function write(root: string, path: string, contents: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), contents);
}

function read(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}

/** Every file under `root`, by path, as a Target's whole visible state. */
function snapshot(root: string, prefix = ""): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) Object.assign(files, snapshot(join(root, entry.name), path));
    else files[path] = readFileSync(join(root, entry.name), "utf8");
  }
  return files;
}

/** One `init`, in a human's shell unless the test says otherwise. */
async function init(
  overrides: {
    root?: string;
    env?: NodeJS.ProcessEnv;
    version?: string;
    repository?: string;
  } = {},
) {
  const root = overrides.root ?? repoRoot;
  const version = overrides.version ?? VERSION;
  const out: string[] = [];
  const err: string[] = [];
  const code = await initTarget({
    repoRoot: root,
    version,
    ...(overrides.repository === undefined ? {} : { repository: overrides.repository }),
    config: loadConfig(root, version),
    tracker,
    runner,
    env: overrides.env ?? {},
    log: (line) => out.push(line),
    error: (line) => err.push(line),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

beforeEach(() => {
  repoRoot = mkdtempSync(join(tmpdir(), "ticket-runner-init-"));
  tracker = new FakeTracker();
  runner = new FakeAgentRunner();
});

afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

describe("what init writes into the Target", () => {
  it("leaves an empty Target with everything a Run expects to find", async () => {
    await init();

    const gitignore = read(repoRoot, ".gitignore");
    expect(gitignore).toContain(".worktrees/");
    expect(gitignore).toContain(".ticket-runner/");
    expect(read(repoRoot, "ticket-runner.json")).toBe("{}\n");
    expect(read(repoRoot, CONVENTIONS_PATH)).toBe(conventionsDoc(VERSION));
    expect(read(repoRoot, "CLAUDE.md")).toContain(CONVENTIONS_PATH);
    expect(read(repoRoot, OPERATOR_SKILL_PATH)).toBe(operatorSkill());
  });

  it("heads the report with the version doing the setting up", async () => {
    const { out } = await init();

    expect(out.split("\n")[0]).toBe(`ticket-runner ${VERSION} init · ${repoRoot}`);
  });

  it("says what it wrote, one line per file", async () => {
    const { out } = await init();

    expect(out).toMatch(/\.gitignore: added/);
    expect(out).toMatch(/ticket-runner\.json: created/);
    expect(out).toMatch(new RegExp(`${CONVENTIONS_PATH}: written`));
    expect(out).toMatch(/CLAUDE\.md: created/);
    expect(out).toContain(`${OPERATOR_SKILL_PATH}: written`);
  });

  it("creates the six triage labels and turns squash merging on", async () => {
    await init();

    expect(tracker.createdLabels.map((label) => label.name)).toEqual(ALL_LABELS);
    // Each carries the colour and the meaning a human reads off the board.
    expect(tracker.createdLabels.every((label) => /^[0-9a-f]{6}$/.test(label.color))).toBe(true);
    expect(tracker.createdLabels.every((label) => label.description !== "")).toBe(true);
    expect(tracker.squashMergeEnabled).toBe(true);
  });

  it("writes nothing and creates nothing the second time", async () => {
    await init();
    const after = snapshot(repoRoot);
    tracker.createdLabels = [];
    tracker.calls = [];

    const { out } = await init();

    expect(out).toContain("nothing to write");
    expect(snapshot(repoRoot)).toEqual(after);
    expect(tracker.createdLabels).toEqual([]);
    // Squash merging is asked for every time and creates nothing: GitHub
    // reports no difference between turning it on and finding it on.
    expect(tracker.calls).toEqual(["enableSquashMerge"]);
  });

  it("names the pipeline's own branches in the conventions document", async () => {
    await init();

    const doc = read(repoRoot, CONVENTIONS_PATH);
    expect(doc).toContain("`agent/<n>-<slug>`");
    expect(doc).toContain("`ticket-runner/lock`");
    expect(doc).toContain("`ticket-runner/state`");
  });

  it("adds only the missing lines to a gitignore that already has its own", async () => {
    write(repoRoot, ".gitignore", "node_modules/\ndist/\n");

    const { out } = await init();

    const gitignore = read(repoRoot, ".gitignore");
    expect(gitignore.startsWith("node_modules/\ndist/\n")).toBe(true);
    expect(gitignore).toContain(".worktrees/");
    expect(gitignore).toContain(".ticket-runner/");
    expect(out).toMatch(/\.gitignore: added `\.worktrees\/` and `\.ticket-runner\/`/);
  });

  it("adds only the one directory a gitignore is missing", async () => {
    write(repoRoot, ".gitignore", "# ours\n.worktrees/\n");

    const { out } = await init();

    expect(out).toMatch(/\.gitignore: added `\.ticket-runner\/`$/m);
    expect(read(repoRoot, ".gitignore")).toBe(
      "# ours\n.worktrees/\n\n# Run logs, transcripts and state.\n.ticket-runner/\n",
    );
  });

  it("adds nothing for a directory the Target ignores under another spelling", async () => {
    write(repoRoot, ".gitignore", "/.worktrees/\n.ticket-runner\n");

    const { out } = await init();

    expect(read(repoRoot, ".gitignore")).toBe("/.worktrees/\n.ticket-runner\n");
    expect(out).not.toMatch(/\.gitignore:/);
  });

  it("appends to a CLAUDE.md that says other things, keeping every line of it", async () => {
    const existing = "# Acme\n\n## House rules\n\nReview your own diff.\n";
    write(repoRoot, "CLAUDE.md", existing);

    await init();

    const claude = read(repoRoot, "CLAUDE.md");
    expect(claude.startsWith(existing)).toBe(true);
    expect(claude).toContain(CLAUDE_SECTION);
  });

  it("leaves a CLAUDE.md that already points at the document alone", async () => {
    const existing = `# Acme\n\nConventions: see \`${CONVENTIONS_PATH}\` first.\n`;
    write(repoRoot, "CLAUDE.md", existing);

    const { out } = await init();

    expect(read(repoRoot, "CLAUDE.md")).toBe(existing);
    expect(out).not.toMatch(/CLAUDE\.md:/);
  });

  it("leaves a config file that exists untouched, whatever it says", async () => {
    const existing = '{\n  "baseBranch": "trunk"\n}\n';
    write(repoRoot, "ticket-runner.json", existing);

    const { out } = await init();

    expect(read(repoRoot, "ticket-runner.json")).toBe(existing);
    expect(out).not.toMatch(/ticket-runner\.json:/);
  });

  it("overwrites a conventions document that says something else, and says it did", async () => {
    write(repoRoot, CONVENTIONS_PATH, "# Conventions\n\nFrom an older pipeline.\n");

    const { out } = await init();

    expect(read(repoRoot, CONVENTIONS_PATH)).toBe(conventionsDoc(VERSION));
    expect(out).toMatch(new RegExp(`${CONVENTIONS_PATH}: overwritten`));
  });

  it("overwrites an Operator's skill that says something else, and says it did", async () => {
    write(repoRoot, OPERATOR_SKILL_PATH, "---\nname: ticket-runner\n---\n\nEdited by hand.\n");

    const { out } = await init();

    expect(read(repoRoot, OPERATOR_SKILL_PATH)).toBe(operatorSkill());
    expect(out).toContain(
      `${OPERATOR_SKILL_PATH}: overwritten, because the copy here said something else`,
    );
  });

  it("writes nothing for an Operator's skill that already says what it would write", async () => {
    write(repoRoot, OPERATOR_SKILL_PATH, operatorSkill());

    const { out } = await init();

    expect(out).not.toContain(`${OPERATOR_SKILL_PATH}:`);
  });

  it("points CLAUDE.md at the document it writes", () => {
    expect(CLAUDE_SECTION).toContain(CONVENTIONS_PATH);
  });
});

describe("what init says about another version", () => {
  /** The pipeline's own repository, as the CLI reads it off the package. */
  const REPOSITORY = "jjongs2/ticket-runner";

  it("prints the newer-version line first, right after the opening line", async () => {
    tracker.publishedVersionTag = "v0.5.0";

    const { out } = await init({ repository: REPOSITORY });

    const [opening, notice] = out.split("\n");
    expect(opening).toContain("init ·");
    expect(notice).toContain("0.5.0");
    expect(notice).toContain("0.4.0");
  });

  it("prints nothing where this copy is the latest version", async () => {
    readyToReport(repoRoot);
    tracker.publishedVersionTag = "v0.4.0";

    const { out, code } = await init({ repository: REPOSITORY });

    expect(out.split("\n")[1]).toBe("");
    expect(code).toBe(0);
  });

  it("prints nothing, and sets the Target up anyway, where the lookup fails", async () => {
    readyToReport(repoRoot);
    tracker.versionTagFails = true;

    const { out, code } = await init({ repository: REPOSITORY });

    expect(out.split("\n")[1]).toBe("");
    expect(read(repoRoot, CONVENTIONS_PATH)).toBe(conventionsDoc(VERSION));
    expect(code).toBe(0);
  });

  it("asks nothing where the package names no repository", async () => {
    tracker.publishedVersionTag = "v0.5.0";

    await init();

    expect(tracker.versionTagLookups).toEqual([]);
  });

  it("leaves a document a newer pipeline wrote alone, and names the upgrade", async () => {
    readyToReport(repoRoot);
    const newer = conventionsDoc("0.5.0");
    write(repoRoot, CONVENTIONS_PATH, newer);

    const { out, code } = await init();

    expect(read(repoRoot, CONVENTIONS_PATH)).toBe(newer);
    expect(out).toMatch(new RegExp(`${CONVENTIONS_PATH}: left alone, because 0.5.0`));
    expect(out).toContain("upgrade `ticket-runner`");
    // Nothing a human has to put right before a Run: the Target is set up.
    expect(code).toBe(0);
  });

  it("leaves the Operator's skill of a Target a newer pipeline set up alone too", async () => {
    write(repoRoot, CONVENTIONS_PATH, conventionsDoc("0.5.0"));
    const newer = "---\nname: ticket-runner\n---\n\nWhat 0.5.0 tells an Operator.\n";
    write(repoRoot, OPERATOR_SKILL_PATH, newer);

    const { out } = await init();

    expect(read(repoRoot, OPERATOR_SKILL_PATH)).toBe(newer);
    expect(out).toContain(`${OPERATOR_SKILL_PATH}: left alone, because 0.5.0 set this repository up`);
  });

  it("still writes the Operator's skill a Target a newer pipeline set up is missing", async () => {
    write(repoRoot, CONVENTIONS_PATH, conventionsDoc("0.5.0"));

    const { out } = await init();

    expect(read(repoRoot, OPERATOR_SKILL_PATH)).toBe(operatorSkill());
    expect(out).toContain(`${OPERATOR_SKILL_PATH}: written`);
  });

  it("rewrites a document an older pipeline wrote, and names that pipeline", async () => {
    write(repoRoot, CONVENTIONS_PATH, conventionsDoc("0.3.0"));

    const { out } = await init();

    expect(read(repoRoot, CONVENTIONS_PATH)).toBe(conventionsDoc(VERSION));
    expect(out).toMatch(
      new RegExp(`${CONVENTIONS_PATH}: overwritten, because the copy here was left by 0.3.0`),
    );
  });

  it("rewrites an unmarked document, and says the copy carried no version", async () => {
    write(repoRoot, CONVENTIONS_PATH, "# ticket-runner conventions\n\nOlder.\n");

    const { out } = await init();

    expect(read(repoRoot, CONVENTIONS_PATH)).toBe(conventionsDoc(VERSION));
    expect(out).toMatch(
      new RegExp(`${CONVENTIONS_PATH}: overwritten, because the copy here carried no version`),
    );
  });

  it("rewrites a hand-edited copy of its own version as saying something else", async () => {
    write(repoRoot, CONVENTIONS_PATH, `${conventionsDoc(VERSION)}\nA line a human added.\n`);

    const { out } = await init();

    expect(read(repoRoot, CONVENTIONS_PATH)).toBe(conventionsDoc(VERSION));
    expect(out).toMatch(
      new RegExp(`${CONVENTIONS_PATH}: overwritten, because the copy here said something else`),
    );
  });

  /**
   * A copy with no number to stamp bears no marker, so the document it writes
   * is the document it compares against: without that, `init` would rewrite it
   * every time it ran.
   */
  it("writes the document once for a copy with no version to stamp", async () => {
    await init({ version: "unknown" });
    const after = read(repoRoot, CONVENTIONS_PATH);

    const { out } = await init({ version: "unknown" });

    expect(read(repoRoot, CONVENTIONS_PATH)).toBe(after);
    expect(out).toContain("nothing to write");
  });

  it("writes nothing for a document its own version already wrote", async () => {
    write(repoRoot, CONVENTIONS_PATH, conventionsDoc("0.4.0"));

    const { out } = await init();

    expect(out).not.toMatch(new RegExp(`${CONVENTIONS_PATH}:`));
  });

  /**
   * A checkout past the version it reports writes the same document as the
   * version itself, so the two are one copy and neither rewrites the other.
   */
  it("reads a development checkout of the marked version as that version", async () => {
    write(repoRoot, CONVENTIONS_PATH, conventionsDoc("0.4.0"));

    const { out } = await init({ version: "0.4.0+9999999.dirty" });

    expect(out).not.toMatch(new RegExp(`${CONVENTIONS_PATH}:`));
  });
});

describe("what init does on GitHub", () => {
  it("creates only the labels the Target is missing", async () => {
    tracker.labels = new Set(["needs-triage", "wontfix"]);

    const { out } = await init();

    expect(tracker.createdLabels.map((label) => label.name)).toEqual([
      "needs-info",
      "ready-for-agent",
      "ready-for-human",
      "in-progress",
    ]);
    expect(out).toMatch(/labels: created needs-info, ready-for-agent/);
  });

  it("carries on past a label GitHub adds between the listing and the create", async () => {
    // A repository made seconds ago: GitHub is still seeding its default labels.
    readyToReport(repoRoot);
    tracker.labelsArriving = new Set(["wontfix"]);

    const { code, out } = await init();

    expect(code).toBe(0);
    expect(tracker.squashMergeEnabled).toBe(true);
    expect(tracker.deleteBranchOnMergeEnabled).toBe(true);
    expect(out).toMatch(
      /labels: created needs-triage, needs-info, ready-for-agent, ready-for-human, in-progress$/m,
    );
    expect(tracker.createdLabels.map((label) => label.name)).not.toContain("wontfix");
  });

  it("switches on deleting a pull request's branch when it merges, and says so", async () => {
    const { out } = await init();

    expect(tracker.deleteBranchOnMergeEnabled).toBe(true);
    expect(out).toMatch(/branches: switched on deleting a pull request's branch when it merges/);
  });

  it("leaves deleting merged branches alone where it is already on, and says so", async () => {
    tracker.deleteBranchOnMergeEnabled = true;

    const { out } = await init();

    expect(tracker.calls).not.toContain("enableDeleteBranchOnMerge");
    expect(out).toMatch(/branches: a pull request's branch is already deleted when it merges/);
  });

  it("creates the labels the config names rather than the default ones", async () => {
    write(repoRoot, "ticket-runner.json", '{"labels":{"readyForAgent":"afk-ready"}}');

    await init();

    expect(tracker.createdLabels.map((label) => label.name)).toContain("afk-ready");
    expect(tracker.createdLabels.map((label) => label.name)).not.toContain("ready-for-agent");
  });

  it("does nothing on GitHub when gh is not authenticated", async () => {
    tracker.authenticationAnswer = "unauthenticated";

    const { out } = await init();

    expect(tracker.createdLabels).toEqual([]);
    expect(tracker.squashMergeEnabled).toBe(false);
    expect(tracker.deleteBranchOnMergeEnabled).toBe(false);
    expect(out).toMatch(/GitHub:\n {2}nothing done: `gh` is not authenticated/);
  });

  it("does nothing on GitHub when gh is not installed, and says so", async () => {
    tracker.authenticationAnswer = "not-installed";

    const { out } = await init();

    expect(tracker.createdLabels).toEqual([]);
    expect(tracker.squashMergeEnabled).toBe(false);
    expect(tracker.deleteBranchOnMergeEnabled).toBe(false);
    expect(out).toMatch(/GitHub:\n {2}nothing done: `gh` is not installed\n/);
  });
});

describe("what init only reports", () => {
  it("passes every item in a Target that has everything, and exits 0", async () => {
    readyToReport(repoRoot);

    const { code, out } = await init();

    expect(marks(out)).toEqual(["✓", "✓", "✓", "✓"]);
    expect(out).toMatch(/✓ `gh` is authenticated/);
    expect(out).toMatch(/✓ `claude` runs/);
    expect(out).toMatch(/✓ the `mattpocock-skills` plugin is installed/);
    expect(out).toMatch(/✓ a check is configured or inferable: npm test/);
    expect(code).toBe(0);
  });

  it("fails the gh line and exits 1 when gh is not authenticated", async () => {
    readyToReport(repoRoot);
    tracker.authenticationAnswer = "unauthenticated";

    const { code, out } = await init();

    expect(out).toMatch(/✗ `gh` is not authenticated — run `gh auth login`/);
    expect(code).toBe(1);
  });

  it("fails the gh line without sending the human to log in when gh is not installed", async () => {
    readyToReport(repoRoot);
    tracker.authenticationAnswer = "not-installed";

    const { code, out } = await init();

    expect(out).toMatch(/✗ `gh` is not installed — install the GitHub CLI from https:\/\/cli\.github\.com/);
    expect(out).not.toContain("gh auth login");
    expect(out).not.toContain("not authenticated");
    expect(code).toBe(1);
  });

  it("fails both agent lines and exits 1 when claude cannot be run", async () => {
    readyToReport(repoRoot);
    runner.preflightAnswer = { runs: false };

    const { code, out } = await init();

    expect(out).toMatch(/✗ `claude` could not be run/);
    expect(out).toMatch(/✗ the `mattpocock-skills` plugin is not installed/);
    expect(code).toBe(1);
  });

  it("fails the plugin line and exits 1 when only the plugin is missing", async () => {
    readyToReport(repoRoot);
    runner.preflightAnswer = { runs: true };

    const { code, out } = await init();

    expect(out).toMatch(/✓ `claude` runs/);
    expect(out).toMatch(/✗ the `mattpocock-skills` plugin is not installed/);
    expect(code).toBe(1);
  });

  it("reports nothing to put right for a Target with no CI workflow", async () => {
    readyToReport(repoRoot);
    rmSync(join(repoRoot, ".github", "workflows", "ci.yml"));

    const { code, out } = await init();

    expect(marks(out)).toEqual(["✓", "✓", "✓", "✓"]);
    expect(out).not.toMatch(/workflow/i);
    expect(code).toBe(0);
  });

  it("passes the Check line for a config that names `\"checks\": []`", async () => {
    readyToReport(repoRoot);
    write(repoRoot, "ticket-runner.json", JSON.stringify({ checks: [] }));

    const { code, out } = await init();

    expect(out).toMatch(/✓ `checks` is `\[\]` in ticket-runner\.json: a run starts with no check command/);
    expect(code).toBe(0);
  });

  it("fails the Check line and exits 1 when nothing could gate a merge", async () => {
    readyToReport(repoRoot);
    write(repoRoot, "package.json", JSON.stringify({ name: "acme" }));

    const { code, out } = await init();

    expect(out).toMatch(/✗ no check is configured or inferable/);
    expect(code).toBe(1);
  });

  it("asks the agent runner once, and never starts a Stage", async () => {
    await init();

    expect(runner.preflights).toBe(1);
    expect(runner.requests).toEqual([]);
  });
});

describe("the Stage boundary", () => {
  it("refuses a Stage's shell before it reads or writes anything", async () => {
    const { code, err } = await init({ env: { [STAGE_ENV_VAR]: "implement" } });

    expect(code).toBe(2);
    expect(err).toMatch(/Refusing to start/);
    expect(snapshot(repoRoot)).toEqual({});
    expect(tracker.calls).toEqual([]);
    expect(runner.preflights).toBe(0);
  });
});

describe("the reference Target", () => {
  /** This checkout: the repository whose own setup `init` has to reproduce. */
  const ownRoot = fileURLToPath(new URL("..", import.meta.url));

  /** What no Target of any kind carries into a copy of itself. */
  const NOT_THE_TARGET = new Set([".git", "node_modules", ".worktrees", ".ticket-runner"]);

  it("changes no file of this repository", async () => {
    const copy = mkdtempSync(join(tmpdir(), "ticket-runner-reference-"));
    try {
      cpSync(ownRoot, copy, {
        recursive: true,
        filter: (source) => !NOT_THE_TARGET.has(basename(source)),
      });
      const before = snapshot(copy);

      const { code } = await init({ root: copy, version: await pipelineVersion() });

      expect(snapshot(copy)).toEqual(before);
      expect(code).toBe(0);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});

/** The pass and fail marks of the report, in the order they were printed. */
function marks(out: string): string[] {
  return [...out.matchAll(/^ {2}([✓✗]) /gm)].map((match) => match[1] as string);
}

describe("colour", () => {
  it("is never printed by init, with NO_COLOR unset", async () => {
    const { out, err } = await init({ env: {} });

    expect(out).toContain("init ·");
    expect(`${out}${err}`).not.toContain("\x1b");
  });
});
