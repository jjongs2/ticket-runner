import { beforeEach, describe, expect, it } from "vitest";
import type { Author } from "./ports/tracker.js";
import { FakeTracker } from "./testing/fakes.js";
import { criteriaTexts } from "./trusted-criteria.js";

const TICKET = 4;
const RUN_LOGIN = "pipeline-user";

const by = (login: string, bot = false): Author => ({ login, bot });

let tracker: FakeTracker;

beforeEach(() => {
  tracker = new FakeTracker();
  tracker.permissions.set("owner", "admin");
  tracker.permissions.set("maintainer", "write");
  tracker.permissions.set("reader", "read");
  tracker.permissions.set("outsider", "none");
});

/** The texts the trust step reads off an issue whose body `body` wrote and whose comments `comments` did. */
async function read(body: Author | undefined, ...comments: (Author | undefined)[]): Promise<string[]> {
  tracker.addIssue({
    number: TICKET,
    ...(body === undefined ? { withoutUser: true } : { author: body }),
    body: "the body",
    comments: comments.map((author, index) => ({
      id: `c${index}`,
      ...(author === undefined ? { withoutUser: true as const } : { author }),
      body: `comment ${index}`,
    })),
  });
  return await criteriaTexts(tracker, await tracker.getIssue(TICKET), RUN_LOGIN);
}

describe("whose texts are read for criteria", () => {
  it("keeps those an admin or a writer wrote, in their places", async () => {
    expect(await read(by("owner"), by("maintainer"))).toEqual(["the body", "comment 0"]);
  });

  it.each(["reader", "outsider", "renamed-since"])("reads %s's as empty, keeping its place", async (login) => {
    expect(await read(by("maintainer"), by(login), by("maintainer"))).toEqual([
      "the body",
      "",
      "comment 1",
    ]);
  });

  it("reads a Bot's and a text with no user as empty, asking about neither", async () => {
    tracker.permissions.set("helper[bot]", "write");

    expect(await read(undefined, by("helper[bot]", true))).toEqual(["", ""]);
    expect(tracker.permissionLookups).toEqual([]);
  });

  it("trusts the Run's own login without asking, whatever kind of account it is", async () => {
    expect(await read(by(RUN_LOGIN), by(RUN_LOGIN, true))).toEqual(["the body", "comment 0"]);
    expect(tracker.permissionLookups).toEqual([]);
  });

  it("asks each other login once, however many texts it wrote", async () => {
    await read(by("maintainer"), by("reader"), by("maintainer"), by("reader"));

    expect(tracker.permissionLookups).toEqual(["maintainer", "reader"]);
  });

  it("throws a lookup that fails, rather than reading its author as untrusted", async () => {
    tracker.permissions.set("maintainer", new Error("gh: Bad credentials (HTTP 401)"));

    await expect(read(by("maintainer"))).rejects.toThrow(/HTTP 401/);
  });
});
