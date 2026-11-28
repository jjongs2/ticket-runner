import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deployTag, pinLinks, pinTree } from "./pin.js";

const repo = "https://github.com/jjongs2/ticket-runner";

describe("the rewrite a deploy build applies for a tag", () => {
  it("points a page link at the tag", () => {
    expect(pinLinks(`<a href="${repo}/blob/main/src/orchestrator.ts">`, "v0.7.0")).toBe(
      `<a href="${repo}/blob/v0.7.0/src/orchestrator.ts">`,
    );
  });

  it("points a directory link at the tag", () => {
    expect(pinLinks(`[ADRs](${repo}/tree/main/docs/adr)`, "v0.7.0")).toBe(`[ADRs](${repo}/tree/v0.7.0/docs/adr)`);
  });

  it("points the GLOSSARY link at the tag", () => {
    expect(pinLinks(`{"text":"Glossary","link":"${repo}/blob/main/GLOSSARY.md"}`, "v0.7.0")).toBe(
      `{"text":"Glossary","link":"${repo}/blob/v0.7.0/GLOSSARY.md"}`,
    );
  });

  it("rewrites every link in the text, an anchor kept", () => {
    const text = `${repo}/blob/main/a.md#x ${repo}/tree/main/docs ${repo}/blob/main/b.md`;
    expect(pinLinks(text, "v1.2.3")).toBe(`${repo}/blob/v1.2.3/a.md#x ${repo}/tree/v1.2.3/docs ${repo}/blob/v1.2.3/b.md`);
  });

  it("leaves an edit link on main", () => {
    const edit = `${repo}/edit/main/wiki/en/guide/running.md`;
    expect(pinLinks(edit, "v0.7.0")).toBe(edit);
  });

  it("leaves a URL of another repository as it is", () => {
    const others = [
      "https://github.com/jjongs2/other/blob/main/README.md",
      "https://github.com/jjongs2/ticket-runner-wiki/blob/main/README.md",
      "https://github.com/someone/ticket-runner/tree/main/src",
      "https://github.com/mattpocock/skills/blob/main/README.md",
    ];
    for (const url of others) expect(pinLinks(url, "v0.7.0")).toBe(url);
  });

  it("leaves a branch whose name only starts with main as it is", () => {
    const url = `${repo}/blob/main-old/README.md`;
    expect(pinLinks(url, "v0.7.0")).toBe(url);
  });
});

describe("the tag a build pins to", () => {
  it("is none for a build WIKI_TAG does not name one for, which keeps its links on main", () => {
    expect(deployTag({})).toBeUndefined();
    expect(deployTag({ WIKI_TAG: "" })).toBeUndefined();
  });

  it("is the version's tag WIKI_TAG names", () => {
    expect(deployTag({ WIKI_TAG: "v0.7.0" })).toBe("v0.7.0");
    expect(deployTag({ WIKI_TAG: "v1.0.0-rc.1" })).toBe("v1.0.0-rc.1");
  });

  it("fails the build for a value that is no version's tag", () => {
    for (const value of ["main", "0.7.0", "v0.7", "v0.7.0/../x"]) expect(() => deployTag({ WIKI_TAG: value })).toThrow(/WIKI_TAG/);
  });
});

describe("pinning a build's output", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("rewrites the HTML, the page chunks and the site data in every directory", () => {
    dir = mkdtempSync(join(tmpdir(), "wiki-pin-"));
    mkdirSync(join(dir, "en/guide"), { recursive: true });
    mkdirSync(join(dir, "assets"), { recursive: true });
    const files = {
      "en/guide/running.html": `<a href="${repo}/blob/main/GLOSSARY.md">Glossary</a><script>window.__VP_SITE_DATA__=JSON.parse("{\\"link\\":\\"${repo}/blob/main/GLOSSARY.md\\"}")</script>`,
      "assets/en_guide_running.md.Bx1.js": `const a='<a href="${repo}/tree/main/docs/adr">';`,
      "assets/en_guide_running.md.Bx1.lean.js": `const a="${repo}/blob/main/src/cli.ts";`,
      "hashmap.json": `{"en_guide_running.md":"Bx1"}`,
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);

    pinTree(dir, "v0.7.0");

    const read = (name: string) => readFileSync(join(dir, name), "utf8");
    for (const name of Object.keys(files)) {
      expect(read(name)).not.toContain(`${repo}/blob/main/`);
      expect(read(name)).not.toContain(`${repo}/tree/main/`);
    }
    expect(read("en/guide/running.html")).toContain(`${repo}/blob/v0.7.0/GLOSSARY.md`);
    expect(read("assets/en_guide_running.md.Bx1.js")).toContain(`${repo}/tree/v0.7.0/docs/adr`);
    expect(read("assets/en_guide_running.md.Bx1.lean.js")).toContain(`${repo}/blob/v0.7.0/src/cli.ts`);
    expect(read("hashmap.json")).toBe(files["hashmap.json"]);
  });

  it("leaves a file that links nothing in this repository untouched", () => {
    dir = mkdtempSync(join(tmpdir(), "wiki-pin-"));
    const font = join(dir, "font.woff2");
    writeFileSync(font, Buffer.from([0, 159, 146, 150, 255]));
    const before = statSync(font).mtimeMs;
    pinTree(dir, "v0.7.0");
    expect(readFileSync(font)).toEqual(Buffer.from([0, 159, 146, 150, 255]));
    expect(statSync(font).mtimeMs).toBe(before);
  });
});
