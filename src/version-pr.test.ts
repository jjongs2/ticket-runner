import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { headBranch, versionNotes, versionPrRefusals } from "./version-pr.js";

/** One version's notes, in the shape `docs/templates/version-notes.md` asks for. */
const NOTES = `### Lanes

- A Run takes \`lanes\` Tickets at once, default one ([#82], [#83])

### After upgrading

1. Run \`ticket-runner init\` in each Target, then commit and push what it writes

[#82]: https://github.com/jjongs2/ticket-runner/pull/82
[#83]: https://github.com/jjongs2/ticket-runner/pull/83`;

/** A changelog in the template's shape, carrying a section per number given. */
function changelog(...numbers: string[]): string {
  return ["# Changelog", "", ...numbers.map(section)].join("\n");
}

/** One section, as the release PR writes it into the changelog. */
function section(number: string): string {
  return `## ${number} (2026-09-20)\n\n${NOTES}\n`;
}

/** This repository's own changelog, which the tag workflow publishes from. */
const CHANGELOG = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");

/**
 * The shape `docs/templates/version-notes.md` gives, with its fields filled in.
 * Both functions read that shape, so the template is what the fixtures below
 * are measured against: a heading renamed there and nowhere else fails a test.
 */
function templateSection(number: string): string {
  const template = readFileSync(
    new URL("../docs/templates/version-notes.md", import.meta.url),
    "utf8",
  );
  const shape: string[] = [];
  for (const line of template.split("\n")) {
    // The shape is the headings, the opening sentence, the list items, the
    // numbered steps, the link definitions and the blank lines between them;
    // the prose starts at the first line that is none.
    if (!/^(#{2,3} |<|- |\d+\. |\[# |\[#<|$)/.test(line)) break;
    shape.push(line);
  }
  return shape.join("\n").trim().replace("<number>", number).replace("<yyyy-mm-dd>", "2026-09-20");
}

describe("the notes a version published", () => {
  it("returns a version's section without its number heading", () => {
    expect(versionNotes(changelog("0.4.0", "0.3.1"), "0.4.0")).toBe(NOTES);
  });

  it("returns the oldest section, which no heading follows", () => {
    expect(versionNotes(changelog("0.4.0", "0.3.1", "0.3.0"), "0.3.0")).toBe(NOTES);
  });

  it("keeps the link definitions the section's numbers are written as", () => {
    const notes = versionNotes(changelog("0.4.0", "0.3.1"), "0.4.0") ?? "";
    expect(notes).toContain("[#82]: https://github.com/jjongs2/ticket-runner/pull/82");
    expect(notes.indexOf("[#82]:")).toBeGreaterThan(notes.indexOf("### After upgrading"));
  });

  it("carries a definition for every number every section of this repository's changelog names", () => {
    for (const number of ["0.1.0", "0.1.1", "0.2.0", "0.3.0", "0.3.1", "0.4.0"]) {
      const notes = versionNotes(CHANGELOG, number) ?? "";
      for (const [, pr] of notes.matchAll(/\[#(\d+)\](?!:)/g)) {
        // Sections cut before the rename to ticket-runner link its former name.
        expect(notes).toMatch(
          new RegExp(`^\\[#${pr}\\]: https://github\\.com/jjongs2/[\\w-]+/pull/${pr}$`, "m"),
        );
      }
    }
  });

  it("returns nothing when the changelog has no section for the number", () => {
    expect(versionNotes(changelog("0.4.0", "0.3.1"), "0.5.0")).toBeUndefined();
  });

  it("reads a heading whose number carries no date", () => {
    expect(versionNotes(`# Changelog\n\n## 0.4.0\n\n${NOTES}\n`, "0.4.0")).toBe(NOTES);
  });

  it("tells one number from another it is the head of", () => {
    expect(versionNotes(changelog("0.4.10"), "0.4.1")).toBeUndefined();
  });

  it("returns a section written in the template's shape", () => {
    const template = templateSection("0.4.0");
    expect(versionNotes(`# Changelog\n\n${template}\n`, "0.4.0")).toBe(
      template.split("\n").slice(2).join("\n"),
    );
  });

  it("returns the notes of every version this repository has cut", () => {
    for (const number of ["0.1.0", "0.1.1", "0.2.0", "0.3.0", "0.3.1"]) {
      expect(versionNotes(CHANGELOG, number)).toContain("### After upgrading");
    }
    // The body GitHub published for that version, to the character. It was cut
    // before the rename to ticket-runner, so its words name the pipeline by its
    // former name, read here from the command its After upgrading line gives,
    // while its links point at the repository under the name it has now.
    const notes = versionNotes(CHANGELOG, "0.2.0") ?? "";
    const former = /Run `([\w-]+) init`/.exec(notes)?.[1] ?? "";
    expect(former).not.toBe("");
    expect(notes.replaceAll(former, "<name>")).toBe(`### Any Target

- \`init\` sets a Target up and reports what only a human can ([#71])
- A Run refuses a Target \`init\` has not set up ([#72])
- A Run works against the Target's Base branch; \`baseBranch\` overrides ([#70])

### After upgrading

- Run \`<name> init\` once in every Target; a Run now refuses one without it.

[#70]: https://github.com/jjongs2/ticket-runner/pull/70
[#71]: https://github.com/jjongs2/ticket-runner/pull/71
[#72]: https://github.com/jjongs2/ticket-runner/pull/72`);
  });
});

/** A release PR that cuts `0.4.0`, with everything about it right. */
function versionPr(over: Partial<Parameters<typeof versionPrRefusals>[0]> = {}) {
  return {
    number: "0.4.0",
    baseNumber: "0.3.1",
    lockNumber: "0.4.0",
    tags: ["v0.1.0", "v0.3.1", "v0.3.0"],
    changelog: changelog("0.4.0", "0.3.1"),
    ...over,
  };
}

describe("judging a pull request that changes the number", () => {
  it("lets a pull request that leaves the number alone through", () => {
    expect(
      versionPrRefusals({
        number: "0.3.1",
        baseNumber: "0.3.1",
        lockNumber: "0.1.0",
        tags: ["v0.3.1"],
        changelog: "",
      }),
    ).toEqual([]);
  });

  it("lets a release PR that raises the number, the lock and the changelog through", () => {
    expect(versionPrRefusals(versionPr())).toEqual([]);
  });

  it("refuses a number no higher than the highest tag", () => {
    expect(versionPrRefusals(
        versionPr({ number: "0.3.0", lockNumber: "0.3.0", changelog: changelog("0.3.0") }),
      )).toEqual([
      "`0.3.0` is not higher than every version tag; `v0.3.1` exists.",
    ]);
  });

  it("refuses a number the highest tag already carries", () => {
    expect(
      versionPrRefusals(versionPr({ number: "0.3.1", lockNumber: "0.3.1", baseNumber: "0.3.0" })),
    ).toEqual(["`0.3.1` is not higher than every version tag; `v0.3.1` exists."]);
  });

  it("compares numbers by their parts, not as text", () => {
    const tenth = versionPr({
      number: "0.10.0",
      lockNumber: "0.10.0",
      changelog: changelog("0.10.0"),
    });
    expect(versionPrRefusals(tenth)).toEqual([]);
  });

  it("weighs only tags that name a version", () => {
    const tagged = versionPr({ tags: ["v0.3.1", "a-tag-of-somebody-else's", "v9-rc"] });
    expect(versionPrRefusals(tagged)).toEqual([]);
  });

  it("refuses a lock file that disagrees with the number", () => {
    expect(versionPrRefusals(versionPr({ lockNumber: "0.3.1" }))).toEqual([
      "`package-lock.json` says `0.3.1`, not `0.4.0`.",
    ]);
  });

  it("refuses a number the changelog has no section for", () => {
    expect(versionPrRefusals(versionPr({ changelog: changelog("0.3.1") }))).toEqual([
      "`CHANGELOG.md` has no `## 0.4.0` section.",
    ]);
  });

  it("refuses a section that does not say what to do after upgrading", () => {
    const withoutHeading = changelog("0.4.0").replace("### After upgrading", "### Upgrading");
    expect(versionPrRefusals(versionPr({ changelog: withoutHeading }))).toEqual([
      "The `0.4.0` section of `CHANGELOG.md` has no `### After upgrading` heading.",
    ]);
  });

  it("returns every reason a pull request may not merge at once", () => {
    expect(
      versionPrRefusals(versionPr({ number: "0.2.0", lockNumber: "0.1.0", changelog: "" })),
    ).toEqual([
      "`0.2.0` is not higher than every version tag; `v0.3.1` exists.",
      "`package-lock.json` says `0.1.0`, not `0.2.0`.",
      "`CHANGELOG.md` has no `## 0.2.0` section.",
    ]);
  });

  it("lets a section written in the template's shape through", () => {
    const template = versionPr({ changelog: `# Changelog\n\n${templateSection("0.4.0")}\n` });
    expect(versionPrRefusals(template)).toEqual([]);
  });
});

describe("judging the branch a changed number comes from", () => {
  it("refuses a changed number on a branch other than a release PR's, before any other reason", () => {
    expect(
      versionPrRefusals(versionPr({ headBranch: "agent/1-x", changelog: changelog("0.3.1") })),
    ).toEqual([
      "`agent/1-x` changes the number to `0.4.0`, which may change only on `version/<number>`, here `version/0.4.0`.",
      "`CHANGELOG.md` has no `## 0.4.0` section.",
    ]);
  });

  it("refuses a release PR's branch named for another number, naming both", () => {
    expect(versionPrRefusals(versionPr({ headBranch: "version/0.3.9" }))).toEqual([
      "`version/0.3.9` changes the number to `0.4.0`, which may change only on `version/<number>`, here `version/0.4.0`.",
    ]);
  });

  it("refuses a release PR's branch that names no number", () => {
    expect(versionPrRefusals(versionPr({ headBranch: "version/foo" }))).toEqual([
      "`version/foo` changes the number to `0.4.0`, which may change only on `version/<number>`, here `version/0.4.0`.",
    ]);
  });

  it("judges a release PR on the branch named for its number as it judges one with no branch", () => {
    expect(versionPrRefusals(versionPr({ headBranch: "version/0.4.0" }))).toEqual([]);
    const broken = { lockNumber: "0.3.1", changelog: "" };
    expect(versionPrRefusals(versionPr({ ...broken, headBranch: "version/0.4.0" }))).toEqual(
      versionPrRefusals(versionPr(broken)),
    );
  });

  it("lets a number equal to the base branch's through on any branch", () => {
    for (const branch of ["agent/1-x", "version/foo", "version/0.4.0", "main"]) {
      expect(
        versionPrRefusals(versionPr({ number: "0.3.1", lockNumber: "0.3.1", headBranch: branch })),
      ).toEqual([]);
    }
  });
});

describe("reading the head branch a check runs on", () => {
  it("reads the branch GitHub Actions names for a pull request", () => {
    expect(headBranch({ GITHUB_ACTIONS: "true", GITHUB_HEAD_REF: "version/0.4.0" })).toEqual({
      headBranch: "version/0.4.0",
    });
  });

  it("reads a branch given outside GitHub Actions", () => {
    expect(headBranch({ GITHUB_HEAD_REF: "agent/1-x" })).toEqual({ headBranch: "agent/1-x" });
  });

  it("judges as before where run locally with no branch, unset or empty", () => {
    for (const env of [{}, { GITHUB_HEAD_REF: "" }, { GITHUB_ACTIONS: "false", GITHUB_HEAD_REF: "" }]) {
      const read = headBranch(env);
      expect(read).toStrictEqual({ headBranch: undefined });
      expect(versionPrRefusals(versionPr({ ...read, changelog: "" }))).toEqual(
        versionPrRefusals(versionPr({ changelog: "" })),
      );
    }
  });

  it("stops in GitHub Actions when it cannot tell the head branch", () => {
    for (const env of [{ GITHUB_ACTIONS: "true" }, { GITHUB_ACTIONS: "true", GITHUB_HEAD_REF: "" }]) {
      expect(headBranch(env)).toEqual({
        unknown: "The check could not tell the head branch: GitHub Actions set no `GITHUB_HEAD_REF`.",
      });
    }
  });
});
