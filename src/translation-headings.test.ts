import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The README and every wiki page are written in English and carried into
 * Korean in the same pull request, with the same headings in the same order
 * (docs/contributing/writing.md, README and Wiki). This reads each pair's
 * headings and fails where a page has no counterpart or the two languages'
 * heading levels part. It compares levels only, never the text under or in a
 * heading.
 *
 * Accepted risks, as no current page has any: setext headings and `<h1>` to
 * `<h6>` tags are not counted, and a `#` line inside an HTML block or comment
 * counts as a heading.
 */
const ROOT = join(import.meta.dirname, "..");

/** A heading line as the page writes it, and its level. */
interface Heading {
  readonly level: number;
  readonly line: string;
}

/** An open fence: the character its marks repeat, and how many it opened with. */
interface Fence {
  readonly char: string;
  readonly length: number;
}

/** The line that opens front matter on a page's first line and closes it on a later one. */
const FRONT_MATTER_DELIMITER = "---";
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

/**
 * The headings of a Markdown page, in order. Front matter and fenced code are
 * not read; a fence never closed runs to the end of the page.
 */
function headings(text: string): Heading[] {
  const lines = text.split(/\r?\n/);
  let start = 0;
  if (lines[0] === FRONT_MATTER_DELIMITER) {
    const close = lines.indexOf(FRONT_MATTER_DELIMITER, 1);
    if (close !== -1) start = close + 1;
  }
  const found: Heading[] = [];
  let fence: Fence | undefined;
  for (const line of lines.slice(start)) {
    if (fence) {
      if (closesFence(line, fence)) fence = undefined;
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    if (open) {
      const marks = open[1]!;
      fence = { char: marks[0]!, length: marks.length };
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) found.push({ level: heading[1]!.length, line });
  }
  return found;
}

/** A line closes a fence when, after at most three spaces, it holds at least as many of the fence's character and then nothing but spaces. */
function closesFence(line: string, fence: Fence): boolean {
  const match = /^ {0,3}(`+|~+) *$/.exec(line);
  if (!match) return false;
  const marks = match[1]!;
  return marks[0] === fence.char && marks.length >= fence.length;
}

/**
 * Where an English page's heading levels and its Korean counterpart's first
 * differ, said for a failure: the pair's path, the 1-based position, and each
 * language's heading line there or `none` where its sequence has ended.
 * Undefined when the sequences agree.
 */
function headingMismatch(path: string, english: string, korean: string): string | undefined {
  const en = headings(english);
  const ko = headings(korean);
  for (let index = 0; index < Math.max(en.length, ko.length); index++) {
    if (en[index]?.level === ko[index]?.level) continue;
    return `${path}: headings part at ${index + 1}: English ${quoted(en[index])}, Korean ${quoted(ko[index])}`;
  }
  return undefined;
}

/** A heading line in quotes, or `none` where a page's headings have ended. */
function quoted(heading: Heading | undefined): string {
  return heading ? JSON.stringify(heading.line) : "none";
}

/** Every `.md` file under a directory of the repository, by its path relative to that directory. */
function pages(dir: string): string[] {
  const path = join(ROOT, dir);
  return readdirSync(path, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".md") && statSync(join(path, name)).isFile())
    .sort();
}

interface Pair {
  readonly english: string;
  readonly korean: string;
}

const README: Pair = { english: "README.md", korean: "README.ko.md" };

function wikiPairs(): { pairs: Pair[]; unpaired: string[] } {
  const english = pages("wiki/en");
  const korean = pages("wiki/ko");
  const pairs = english
    .filter((page) => korean.includes(page))
    .map((page) => ({ english: `wiki/en/${page}`, korean: `wiki/ko/${page}` }));
  const unpaired = [
    ...english.filter((page) => !korean.includes(page)).map((page) => `wiki/en/${page} has no wiki/ko/${page}`),
    ...korean.filter((page) => !english.includes(page)).map((page) => `wiki/ko/${page} has no wiki/en/${page}`),
  ];
  return { pairs, unpaired };
}

describe("the Korean pages' headings follow their English source", () => {
  const { pairs: wiki, unpaired } = wikiPairs();
  const pairs = [README, ...wiki];

  it("finds the wiki's index among its pairs, so a moved directory cannot make it pass on nothing", () => {
    expect(wiki.some((pair) => pair.english.endsWith("/index.md"))).toBe(true);
  });

  it("finds a counterpart for every page in either language", () => {
    const missing = [README.english, README.korean]
      .filter((page) => !existsSync(join(ROOT, page)))
      .map((page) => `${page} is missing`);
    expect([...missing, ...unpaired]).toEqual([]);
  });

  it.each(pairs.map((pair) => [pair.korean, pair] as const))("%s has its English page's heading levels", (_path, pair) => {
    const english = readFileSync(join(ROOT, pair.english), "utf8");
    const korean = readFileSync(join(ROOT, pair.korean), "utf8");
    expect(headingMismatch(pair.korean, english, korean)).toBeUndefined();
  });
});

describe("reading a page's headings", () => {
  const levels = (text: string) => headings(text).map((heading) => heading.level);

  it("counts a heading at zero and at three leading spaces", () => {
    expect(levels("# One\n   ## Two")).toEqual([1, 2]);
  });

  it("does not count a # line at four leading spaces", () => {
    expect(levels("    # Code\n# Heading")).toEqual([1]);
  });

  it("counts a heading closed by a tab or the end of the line, and not #word", () => {
    expect(levels("#word\n#\tTabbed\n##\n####### Seven")).toEqual([1, 2]);
  });

  it("does not read front matter", () => {
    expect(levels("---\ntitle: x\n# not a heading\n---\n\n# Heading")).toEqual([1]);
  });

  it("reads a --- line that does not open the page as text", () => {
    expect(levels("# One\n---\n## Two\n---\n### Three")).toEqual([1, 2, 3]);
  });

  it("does not read inside a backtick fence", () => {
    expect(levels("# One\n```sh\n# comment\n```\n## Two")).toEqual([1, 2]);
  });

  it("does not read inside a tilde fence", () => {
    expect(levels("# One\n~~~\n# comment\n~~~\n## Two")).toEqual([1, 2]);
  });

  it("keeps a four-backtick fence open past a three-backtick line inside it", () => {
    expect(levels("````md\n```\n# inside\n```\n````\n# Outside")).toEqual([1]);
  });

  it("keeps a backtick fence open past a ~~~ line inside it", () => {
    expect(levels("```\n~~~\n# inside\n~~~\n```\n# Outside")).toEqual([1]);
  });

  it("does not close a fence on a line with more than spaces after its marks", () => {
    expect(levels("```\n``` sh\n# inside\n```   \n# Outside")).toEqual([1]);
  });

  it("runs a fence never closed to the end of the page", () => {
    expect(levels("# One\n```\n# inside\n## still inside")).toEqual([1]);
  });

  it("does not open a fence at four leading spaces", () => {
    expect(levels("    ```\n# Heading")).toEqual([1]);
  });
});

describe("saying where two pages' headings part", () => {
  it("says nothing when the levels agree, whatever the headings say", () => {
    expect(headingMismatch("wiki/ko/a.md", "# One\n## Two", "# 하나\n## 둘")).toBeUndefined();
  });

  it("names the path, the 1-based position and both heading lines", () => {
    expect(headingMismatch("wiki/ko/a.md", "# One\n## Two", "# 하나\n### 둘")).toBe(
      'wiki/ko/a.md: headings part at 2: English "## Two", Korean "### 둘"',
    );
  });

  it("says none where one sequence has ended", () => {
    expect(headingMismatch("README.ko.md", "# One\n## Two", "# 하나")).toBe(
      'README.ko.md: headings part at 2: English "## Two", Korean none',
    );
    expect(headingMismatch("README.ko.md", "# One", "# 하나\n## 둘")).toBe(
      'README.ko.md: headings part at 2: English none, Korean "## 둘"',
    );
  });
});
