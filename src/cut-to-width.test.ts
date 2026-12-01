import { describe, expect, it } from "vitest";
import { columns, fitted, fittedCutting } from "./cut-to-width.js";
import { terminalPaint } from "./terminal-colour.js";

describe("columns", () => {
  it("counts ASCII as one column each and Hangul syllables as two", () => {
    expect(columns("abc")).toBe(3);
    expect(columns("한국어")).toBe(6);
    expect(columns("a 한")).toBe(4);
  });
});

describe("fitted", () => {
  it("leaves a line that fits, and any line where there is no width, as it is", () => {
    expect(fitted([{ text: "short" }], 10)).toBe("short");
    expect(fitted([{ text: "x".repeat(200) }], undefined)).toBe("x".repeat(200));
  });

  it("cuts at its end with an ellipsis, keeping a space the cut lands after", () => {
    expect(fitted([{ text: "edit an entry" }], 9)).toBe("edit an …");
  });

  it("counts a wide character as two columns, leaving a column short rather than over", () => {
    const cut = fitted([{ text: "가나다라마" }], 6);

    expect(cut).toBe("가나…");
    expect(columns(cut)).toBe(5);
  });

  it("leaves a #N the cut shortens unlinked", () => {
    const paint = terminalPaint("acme/shop", false);

    expect(fitted([{ text: "see #12345 now" }], 8, paint)).toBe("see #12…");
  });
});

describe("fittedCutting", () => {
  const row = (title: string, rest: string) => [{ text: "#5 " }, { text: title }, { text: rest }];

  it("cuts the stretch it is given first, keeping the rest whole", () => {
    expect(fittedCutting(row("a long title here", " · merge · why"), 1, 25)).toBe(
      "#5 a long … · merge · why",
    );
  });

  it("cuts at the end once that stretch is down to the ellipsis", () => {
    const cut = fittedCutting(row("title", " · merge · a reason far too long"), 1, 20);

    expect(cut).toBe("#5 … · merge · a re…");
    expect(columns(cut)).toBe(20);
  });
});
