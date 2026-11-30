import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { midSentence, midSentenceWords } from "./testing/dropped-words.js";
import { INTERPOLATION, stringLiterals } from "./testing/string-literals.js";

/**
 * What a `ticket-runner` command prints is in plain words, as `--help` is: a
 * glossary term is said in ordinary words or written in lowercase, and never
 * capitalised mid-sentence (CONTRIBUTING.md's Language section). What the
 * pipeline writes on GitHub and what a Stage reads keep the glossary's terms
 * capitalised, so a string that goes only there, in a module that also
 * prints, is on {@link ONLY_GITHUB_OR_A_STAGE}.
 *
 * Mid-sentence is read as the helper for the words the glossary dropped reads
 * it: after a lowercase letter, a digit, a comma, a semicolon or a closing
 * parenthesis and a space. A literal that opens with a space carries on a
 * sentence another literal began, so its first word is read mid-sentence too.
 * Ticket titles, Note summaries, command output and an adapter's errors are
 * printed as they come and are not read.
 */
const ROOT = join(import.meta.dirname, "..");

/** Every glossary headword, in its singular, plural and possessive forms. */
const HEADWORDS = midSentence(
  [
    "Planning",
    "Specs?",
    "Tickets?",
    "Acceptance Criteri(?:a|on)",
    "Targets?",
    "Hosts?",
    "Operators?",
    "Runs?",
    "Lanes?",
    "Frontiers?",
    "Stages?",
    "Checks?",
    "Landings?",
    "Notes?",
    "Hand-offs?",
    "Releases?",
    "Stops?",
    "Stranded Tickets?",
  ]
    .map((word) => `${word}(?:'s|s')?`)
    .join("|"),
);

/**
 * The modules whose strings reach standard output or standard error: the
 * Run's lines, its summary and live status, what a Run prints before it starts,
 * the reports and refusals of `init`, `stop` and `remove`, and the complaints
 * about the command line.
 */
const PRINTING = [
  "cli",
  "command-line",
  "credential",
  "criteria",
  "failing-base",
  "failure-message",
  "guards",
  "handoff",
  "host",
  "init",
  "live-status",
  "lock",
  "notes",
  "orchestrator",
  "outside-fault",
  "progress",
  "readiness",
  "remove",
  "run",
  "staleness",
  "start",
  "startup",
  "stop",
  "stranded",
  "templates",
  "transcript-home",
].map((name) => `src/${name}.ts`);

/**
 * The strings of those modules that go only to GitHub or to a Stage, each by
 * its module and the words it opens with.
 */
const ONLY_GITHUB_OR_A_STAGE: readonly (readonly [module: string, opening: string])[] = [
  // The lock's commit message on the remote.
  ["src/host.ts", "the cloud Host of session "],
  // The Note comment's provenance line; the terminal prints `has sub-issues`.
  ["src/notes.ts", "is a Spec"],
  // A hand-off comment's evidence, which a fix Stage is given too.
  ["src/orchestrator.ts", "The verify Stage was given criteria 1 to "],
  // A Stage's failure as GitHub says it; the terminal prints `the x stage`.
  ["src/orchestrator.ts", `the ${INTERPOLATION} Stage ${INTERPOLATION}`],
  // A `.gitignore` comment `init` writes, which `remove` finds by its words.
  ["src/readiness.ts", "# Pipeline worktrees, one per Ticket."],
  // The guard warning on a Spec.
  ["src/templates.ts", "This issue has sub-issues, so it is a Spec, not a Ticket"],
  ["src/templates.ts", "was removed. Its Tickets are picked up individually."],
  ["src/templates.ts", "the verify Stage can grade, then re-run."],
  // Where a hand-off comment and a draft pull request body say the transcripts are.
  ["src/templates.ts", `\`${INTERPOLATION}\` on the Host, kept off the remote`],
  ["src/templates.ts", "kept off the remote, on the cloud Host, so they go with its VM"],
  // The comment on a green Ticket a Target merges by hand.
  ["src/templates.ts", "**Handed off.** PR #"],
  // The hand-off comment.
  ["src/templates.ts", `**The ${INTERPOLATION} Stage said:**`],
  ["src/templates.ts", "_Taken again by a later Run; this hand-off is history._"],
  // The Note about a failing base branch.
  ["src/templates.ts", "**Impact**: every Ticket whose branch inherits "],
  ["src/templates.ts", "**Next**: mend "],
  // The standing Notes issue's body.
  ["src/templates.ts", "**Notes from the pipeline.** Every finding a Stage could not post on a "],
  ["src/templates.ts", "Ticket arrives here as a comment: one that named no Ticket, one whose "],
  ["src/templates.ts", "Ticket would have buried it, and one whose Ticket refused the comment. "],
  ["src/templates.ts", "So does the pipeline's own Note about a base branch that fails a Check. "],
  ["src/templates.ts", "Each comment says which Ticket and Stage, or the pipeline, found it."],
  ["src/templates.ts", "Triage empties this issue by hand: promote what deserves a Ticket, record "],
  ["src/templates.ts", "for every comment. The next Note after that opens a fresh one, so only "],
];

/** The words a literal reads as, a leading space read as the sentence it carries on. */
function read(text: string): string {
  return text.startsWith(" ") ? `${INTERPOLATION}${text}` : text;
}

function onlyGithubOrAStage(module: string, text: string): boolean {
  return ONLY_GITHUB_OR_A_STAGE.some(([name, opening]) => name === module && text.startsWith(opening));
}

describe("what the CLI prints", () => {
  const literals = PRINTING.flatMap((module) =>
    stringLiterals(readFileSync(join(ROOT, module), "utf8")).map((literal) => ({ module, ...literal })),
  );

  it("reads the literals of every printing module, so a moved file cannot make it pass on nothing", () => {
    for (const module of PRINTING) {
      expect(literals.some((literal) => literal.module === module), module).toBe(true);
    }
    expect(literals.map(({ text }) => text)).toContain("Frontier empty.");
  });

  it("capitalises no glossary term mid-sentence", () => {
    const found = literals
      .filter(({ module, text }) => !onlyGithubOrAStage(module, text))
      .flatMap(({ module, line, text }) =>
        midSentenceWords(read(text), HEADWORDS).map((hit) => `${module}:${line}: ${hit}`),
      );
    expect(found).toEqual([]);
  });

  it("reads the words a printing module prints across concatenated literals", () => {
    const stop = literals.filter(({ module }) => module === "src/stop.ts").map(({ text }) => text);
    expect(stop).toContain(" run on this machine that left it there is gone. A lock like that is the next run's to");
  });

  it("lists on the allowlist only strings a printing module still holds", () => {
    const stale = ONLY_GITHUB_OR_A_STAGE.filter(
      ([module, opening]) => !literals.some((literal) => literal.module === module && literal.text.startsWith(opening)),
    );
    expect(stale).toEqual([]);
  });
});

/** The templates of what a command prints to a terminal. */
const TERMINAL_TEMPLATES = ["run-summary.txt", "init-report.txt", "stop-report.txt", "remove-report.txt"].map(
  (name) => `docs/templates/${name}`,
);

/**
 * How a paragraph of printed output opens, where the prose about it opens
 * otherwise: the shapes the Run, `init`, `stop` and `remove` print. An
 * indented paragraph is printed output too, except the colour key the Run
 * summary's prose lays out as a table.
 */
const PRINTED =
  /^(?:---$|ticket-runner |#\d+ |`ticket-runner run|  (?!red \(SGR)|(?:Frontier|Rate limited|API|Out of API|Base branch|Remote unreachable|GitHub failure|Stopped at|A newer version is out|Wrote|GitHub|Checked|Removed|Left for you|About to remove|Not ready|Ready|Done|Not done|Nothing was removed|Nothing to remove|Remove all|Refusing|No run to stop|Could not ask)\b)/;

/** The lines of a template's examples of printed output, its prose left out. */
function examples(template: string): string[] {
  return template
    .split(/\n\s*\n/)
    .filter((paragraph) => PRINTED.test(paragraph))
    .flatMap((paragraph) => paragraph.split("\n"));
}

/**
 * A summary row with the data an example fills in, a Ticket title or a Note's
 * summary, read as a word: they are printed as they come.
 */
function withoutData(line: string): string {
  return line
    .replace(/^( {2}(?:merged|handed|released) +#\d+ ).*?(?= \(PR #| · |$)/, `$1${INTERPOLATION}`)
    .replace(/^( {2}noted +#\d+ \S+ · from #\d+ \S+ · ).*$/, `$1${INTERPOLATION}`);
}

describe("the examples of printed output in the terminal templates", () => {
  const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

  it("are read apart from the prose about them", () => {
    const summary = examples(read("docs/templates/run-summary.txt"));
    expect(summary).toContain("Frontier empty.");
    expect(summary).toContain("  merged   #3 Run: drain the Frontier (PR #12)");
    expect(summary.some((line) => line.startsWith("The verb is padded"))).toBe(false);
    expect(summary.some((line) => line.includes("SGR 31"))).toBe(false);
    expect(examples(read("docs/templates/remove-report.txt"))).toContain(
      "Done: the pipeline has gone from this repository.",
    );
    expect(examples(read("docs/templates/stop-report.txt")).length).toBeGreaterThan(3);
    expect(examples(read("docs/templates/init-report.txt"))).toContain("Wrote:");
  });

  it("reads a summary row's title and a Note's summary as data", () => {
    expect(withoutData("  handed   #5 Fix Stage with a single retry · verify · 1 unmet")).toBe(
      "  handed   #5 x · verify · 1 unmet",
    );
    expect(withoutData("  merged   #3 Run: drain the Frontier (PR #12)")).toBe("  merged   #3 x (PR #12)");
    expect(withoutData("  noted    #31 comment · from #6 pipeline · The base branch `main` fails `npm test`.")).toBe(
      "  noted    #31 comment · from #6 pipeline · x",
    );
  });

  it.each(TERMINAL_TEMPLATES)("capitalise no glossary term mid-sentence: %s", (path) => {
    const found = examples(read(path)).flatMap((line) => midSentenceWords(withoutData(line), HEADWORDS));
    expect(found).toEqual([]);
  });
});

describe("reading a literal mid-sentence", () => {
  const hits = (text: string) => midSentenceWords(read(text), HEADWORDS).map((hit) => hit.split(":")[0]);

  it.each([
    ["#4 stopped the Run · rate limit", ["Run"]],
    ["This Target is not set up", ["Target"]],
    ["No Run to stop: nothing holds the Run lock", ["Run", "Run"]],
    ["the next Run's to reclaim", ["Run's"]],
    ["every Ticket's worktree, and its Tickets' branches", ["Ticket's", "Tickets"]],
    ["so it is a Stranded Ticket", ["Stranded Ticket"]],
    ["the unmet Acceptance Criterion", ["Acceptance Criterion"]],
    [" Host has gone", ["Host"]],
    ["the x Stage left no new commits", ["Stage"]],
  ])("finds a capitalised term in %j", (text, words) => {
    expect(hits(text)).toEqual(words);
  });

  it.each([
    "Frontier empty.",
    "No run to stop: nothing holds the run lock",
    "Refusing to remove: Stranded issues stay",
    "#4 handed off at verify · the verify stage did not return a usable verdict",
    "Run `ticket-runner init` here and start again;",
    "GitHub failure · `gh api` · gh: Bad Gateway",
  ])("lets %j be", (text) => {
    expect(hits(text)).toEqual([]);
  });
});

describe("stringLiterals", () => {
  const texts = (source: string) => stringLiterals(source).map(({ text }) => text);

  it("reads quoted strings and templates, an interpolation as a word", () => {
    expect(texts("const a = 'one'; const b = \"two\\n\"; const c = `the ${stage} Stage`;")).toEqual([
      "one",
      "two\n",
      "the x Stage",
    ]);
  });

  it("reads the literals inside an interpolation too", () => {
    expect(texts("`a ${f(\"inner\")} b`")).toEqual(["inner", "a x b"]);
  });

  it("skips comments and regular expressions, quotes in them included", () => {
    expect(texts("// it's\n/* \"no\" */ const r = /\"`'/g; return /a/.test(x) ? 'Run' : x / 2;")).toEqual([
      "Run",
    ]);
  });

  it("gives the line a literal starts on", () => {
    expect(stringLiterals("\n\nconst a = 'one';")).toEqual([{ text: "one", line: 3 }]);
  });
});
