import { describe, expect, it } from "vitest";
import { TICKED_BOX, UNCHECKED_BOX, listCriteria } from "./acceptance-criteria.js";
import { tickCriteria, tickMetCriteria } from "./criteria.js";
import { guardReason } from "./guards.js";
import type { Issue } from "./ports/tracker.js";
import { FakeTracker } from "./testing/fakes.js";
import { noteComment } from "./templates.js";

const READY = "ready-for-agent";
const TICKET = 37;

/** A Ticket whose only interesting part is the text its criteria are written in. */
function ticket(body: string): Issue {
  return {
    number: TICKET,
    title: "The shape of an Acceptance Criterion",
    url: `https://github.com/acme/repo/issues/${TICKET}`,
    body,
    closed: false,
    labels: [READY],
    assignees: [],
    subIssues: 0,
    blockedBy: [],
    comments: [],
  };
}

/** What the `no-criteria` guard makes of a text: the reader the others follow. */
function guardCountsCriteria(text: string): boolean {
  return guardReason(ticket(text), [text]) !== "no-criteria";
}

/**
 * What the merge makes of a Ticket written in `text`: the body it leaves and
 * every line it logged. The reader under test is the count of ticked boxes,
 * which only speaks up when it disagrees with what was ticked.
 */
async function tickedByMerge(text: string): Promise<{ body: string; lines: string[] }> {
  const tracker = new FakeTracker();
  tracker.addIssue({ number: TICKET, body: text });
  const lines: string[] = [];

  await tickMetCriteria(
    tracker,
    TICKET,
    {
      criteria: listCriteria([text]).map((criterion) => ({
        ...criterion,
        status: "met" as const,
        evidence: "npm test is green",
      })),
      defects: [],
    },
    tracker.user,
    (line) => lines.push(line),
  );
  return { body: tracker.issue(TICKET).body, lines };
}

/** A Note whose evidence is `text`, as the escaper leaves it for a human to read. */
function posted(text: string): string {
  return noteComment({
    origin: 10,
    stage: "implement",
    note: { summary: "found", evidence: text },
  });
}

/**
 * Every shape the readers have to agree on, and one they must all refuse. The
 * criterion text is the same throughout so a disagreement is about the head of
 * the line, which is the part {@link UNCHECKED_BOX} and {@link TICKED_BOX}
 * share.
 */
const CRITERIA = [
  "- [ ] it works",
  "* [ ] it works",
  "+ [ ] it works",
  "  - [ ] it works",
  "\t- [ ] it works",
  "prose above\n- [ ] it works\nprose below",
];
const NOT_CRITERIA = ["- [x] it works", "-[ ] it works", "a - [ ] it works", "[ ] it works"];

describe("the shape the guard, the list, the ticker and the Note escaper share", () => {
  it.each(CRITERIA)("is counted by the guard in %j", (text) => {
    expect(guardCountsCriteria(text)).toBe(true);
  });

  it.each(CRITERIA)("is listed for verify in %j", (text) => {
    expect(listCriteria([text]).map((criterion) => criterion.text)).toEqual(["it works"]);
  });

  it.each(CRITERIA)("is ticked by the merge in %j", (text) => {
    expect(tickCriteria([text], listCriteria([text])).texts).toEqual([
      expect.stringContaining("[x] it works"),
    ]);
  });

  it.each(CRITERIA)("is counted as ticked by the merge in %j", async (text) => {
    const { body, lines } = await tickedByMerge(text);

    expect(body).toContain("[x] it works");
    expect(lines).toEqual([]);
  });

  it.each(CRITERIA)("is defused by a Note in %j", (text) => {
    expect(posted(text)).toContain("\\[ \\] it works");
    expect(guardCountsCriteria(posted(text))).toBe(false);
  });

  it.each(NOT_CRITERIA)("is not read into %j by the guard, the list, the ticker or a Note", (text) => {
    expect(guardCountsCriteria(text)).toBe(false);
    expect(listCriteria([text])).toEqual([]);
    expect(tickCriteria([text], [{ number: 1, line: text }]).texts).toEqual([text]);
    expect(posted(text)).toContain(text);
  });
});

describe("the definition itself", () => {
  it("anchors to the head of a line, so a box in prose is prose", () => {
    expect(new RegExp(UNCHECKED_BOX, "m").test("the box - [ ] is mid-sentence")).toBe(false);
  });

  it("gives the ticked twin the same head, so a count cannot drift from a tick", () => {
    expect(TICKED_BOX).toBe(UNCHECKED_BOX.replace(String.raw`\[ \]`, String.raw`\[x\]`));
  });

  it("captures the indent and bullet, which a rewrite puts back untouched", () => {
    expect("  * [ ] it works".match(new RegExp(UNCHECKED_BOX, "m"))?.[1]).toBe("  * ");
  });
});
