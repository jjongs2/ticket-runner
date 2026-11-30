import { describe, expect, it } from "vitest";
import { stringLiterals } from "./string-literals.js";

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
