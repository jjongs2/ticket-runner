import { describe, expect, it } from "vitest";
import { bashCapMs, checkRecordPath, recorderPath, validCheckRecord } from "./check-record.js";

const CHECKS = ["npm test", "npm run typecheck"];
const TIP = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const passed = (command: string) => ({ command, exitCode: 0, timedOut: false });
const VALID = {
  before: { tree: TIP, clean: true },
  checks: [passed("npm test"), passed("npm run typecheck")],
  after: { tree: TIP, clean: true },
};

describe("bashCapMs", () => {
  it("is above the number of Checks times the time limit each runs under", () => {
    expect(bashCapMs(CHECKS, 15)).toBeGreaterThan(2 * 15 * 60_000);
    expect(bashCapMs(["npm test"], 9)).toBeGreaterThan(9 * 60_000);
  });

  it("is nothing where the config names no Check", () => {
    expect(bashCapMs([], 15)).toBeUndefined();
  });
});

describe("the recorder's files", () => {
  it("are named after the code Stage, in its log directory", () => {
    expect(recorderPath("/logs/run-1/2", "implement")).toBe("/logs/run-1/2/implement.record-checks");
    expect(checkRecordPath("/logs/run-1/2/retry", "fix")).toBe("/logs/run-1/2/retry/fix.check-record.json");
  });
});

describe("validCheckRecord", () => {
  const terms = { checks: CHECKS, tree: TIP };

  it("takes a record of every configured Check passing on a clean worktree at the tip", () => {
    expect(validCheckRecord(VALID, terms)).toEqual(VALID);
  });

  it("takes one that also ran a Check the config no longer names", () => {
    const extra = { ...VALID, checks: [...VALID.checks, { command: "npm run lint", exitCode: 1, timedOut: false }] };
    expect(validCheckRecord(extra, terms)).toEqual(extra);
  });

  it.each([
    ["misses a configured Check", { checks: [passed("npm test")] }],
    ["holds a non-zero exit code", { checks: [passed("npm test"), { ...passed("npm run typecheck"), exitCode: 1 }] }],
    [
      "holds a Check the time limit killed",
      { checks: [passed("npm test"), { command: "npm run typecheck", exitCode: null, timedOut: true }] },
    ],
    [
      "holds a later run of a Check that failed",
      { checks: [...VALID.checks, { ...passed("npm test"), exitCode: 1 }] },
    ],
    ["read a dirty worktree before", { before: { tree: TIP, clean: false } }],
    ["read a dirty worktree after", { after: { tree: TIP, clean: false } }],
    ["read another tree before", { before: { tree: "other", clean: true } }],
    ["read another tree after", { after: { tree: "other", clean: true } }],
    ["read no tree", { before: { tree: null, clean: false } }],
  ])("refuses one that %s", (_, broken) => {
    expect(validCheckRecord({ ...VALID, ...broken }, terms)).toBeUndefined();
  });

  it.each([[undefined], [null], ["npm test passed"], [{ checks: [] }]])("refuses %j, which is no record", (raw) => {
    expect(validCheckRecord(raw, terms)).toBeUndefined();
  });

  it("refuses every record where the config names no Check", () => {
    expect(validCheckRecord(VALID, { checks: [], tree: TIP })).toBeUndefined();
  });
});
