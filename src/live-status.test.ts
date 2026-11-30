import { describe, expect, it } from "vitest";
import { LiveScreen, LiveStatus, type Screen, describeToolCall, laneTime } from "./live-status.js";
import { terminalPaint, withoutColour } from "./terminal-colour.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** A clock that moves only when the test moves it. */
function clock() {
  const time = { now: 0 };
  return { time, now: () => time.now };
}

/** The status's lines, plain and as wide as they like. */
function shown(status: LiveStatus, width?: number): string[] {
  return status.lines(width);
}

describe("the live status's shape", () => {
  it("draws the example: a blank line, the rule, the header and one row per busy Lane", () => {
    const { time, now } = clock();
    const status = new LiveStatus(4, now);
    for (const ticket of [368, 371, 372, 375]) status.took(ticket);
    time.now = 7 * MINUTE;
    status.at(375, "fix");
    status.doing(375, "Edit(src/landing.ts)");
    time.now = 59 * MINUTE + 57 * SECOND;
    status.at(368, "implement");
    status.doing(368, "Bash(npm test)");
    time.now = 69 * MINUTE + 50 * SECOND;
    status.at(371, "ci");
    time.now = 71 * MINUTE + 20 * SECOND;
    status.waiting(372, () => 371);
    time.now = 72 * MINUTE;

    expect(shown(status)).toEqual([
      "",
      "---",
      "",
      "Running · 4/4 lanes · 1h 12m",
      "",
      "  implement  #368  12m 03s · Bash(npm test)",
      "  ci         #371   2m 10s",
      "  waiting    #372      40s · for #371 to land",
      "  fix        #375   1h 05m · Edit(src/landing.ts)",
    ]);
  });

  it("says lane for a Run of one, and draws no row for a free Lane", () => {
    const status = new LiveStatus(1, () => 0);

    expect(shown(status)).toEqual(["", "---", "", "Running · 0/1 lane · 0m", ""]);
  });

  it("keeps a Ticket's row where it was while the Lanes around it come and go", () => {
    const status = new LiveStatus(3, () => 0);
    status.took(4);
    status.took(5);
    status.took(6);
    status.ended(5);

    expect(shown(status).slice(5).map((row) => row.slice(13, 15))).toEqual(["#4", "#6"]);

    // The free Lane takes the next Ticket, and its row goes where that Lane's was.
    status.took(7);

    expect(shown(status).slice(5).map((row) => row.slice(13, 15))).toEqual(["#4", "#7", "#6"]);
  });

  it("starts a Lane at setup, and its clock again only where its point changes", () => {
    const { time, now } = clock();
    const status = new LiveStatus(1, now);
    status.took(4);
    time.now = 30 * SECOND;
    status.at(4, "setup");

    expect(shown(status)[5]).toBe("  setup      #4      30s");

    status.at(4, "verify");
    time.now = 40 * SECOND;

    expect(shown(status)[5]).toBe("  verify     #4      10s");
  });

  it("shows what a Stage is doing until its next call, and nothing once it has ended", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.at(4, "implement");

    expect(shown(status)[5]).toBe("  implement  #4       0s");

    status.doing(4, "Read(src/run.ts)");
    status.doing(4, "Bash(npm test)");

    expect(shown(status)[5]).toBe("  implement  #4       0s · Bash(npm test)");

    status.doing(4, undefined);

    expect(shown(status)[5]).toBe("  implement  #4       0s");
  });

  it("forgets what a Stage was doing once the Lane moves on", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.at(4, "verify");
    status.doing(4, "Bash(npm test)");
    status.at(4, "rebase");

    expect(shown(status)[5]).toBe("  rebase     #4       0s");
  });

  it("names the Ticket in the Landing as it is at each redraw", () => {
    let holder: number | undefined = 5;
    const status = new LiveStatus(3, () => 0);
    status.took(4);
    status.waiting(4, () => holder);

    expect(shown(status)[5]).toBe("  waiting    #4       0s · for #5 to land");

    holder = 6;

    expect(shown(status)[5]).toBe("  waiting    #4       0s · for #6 to land");
  });

  it("ignores what it is told about a Ticket no Lane holds", () => {
    const status = new LiveStatus(1, () => 0);
    status.at(4, "verify");
    status.doing(4, "Bash(ls)");
    status.waiting(4, () => 5);
    status.ended(4);

    expect(shown(status)).toEqual(["", "---", "", "Running · 0/1 lane · 0m", ""]);
  });
});

describe("the header", () => {
  it("counts down to the next look while a Lane is free, never below 0s", () => {
    const { time, now } = clock();
    const status = new LiveStatus(2, now);
    status.took(4);
    status.nextLook(5 * MINUTE);
    time.now = 25 * SECOND;

    expect(shown(status)[3]).toBe("Running · 1/2 lanes · 0m · nothing to take, next look in 4m 35s");

    time.now = 6 * MINUTE;

    expect(shown(status)[3]).toBe("Running · 1/2 lanes · 6m · nothing to take, next look in 0s");

    status.nextLook(undefined);

    expect(shown(status)[3]).toBe("Running · 1/2 lanes · 6m");
  });

  it("says nothing of a look while every Lane is busy", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.nextLook(5 * MINUTE);

    expect(shown(status)[3]).toBe("Running · 1/1 lane · 0m");
  });

  it("says the Run takes no more, and that a Stop is why where it is, in place of the look", () => {
    const released = new LiveStatus(2, () => 0);
    released.nextLook(5 * MINUTE);
    released.takingNoMore(false);
    // A Stop after a Release asked for what was already happening.
    released.takingNoMore(true);

    expect(shown(released)[3]).toBe("Running · 0/2 lanes · 0m · taking no more");

    const stopped = new LiveStatus(2, () => 0);
    stopped.takingNoMore(true);

    expect(shown(stopped)[3]).toBe("Running · 0/2 lanes · 0m · stop asked, taking no more");
  });

  it("writes how long the Run has run in whole minutes cut down, hours from an hour", () => {
    const { time, now } = clock();
    const status = new LiveStatus(1, now);
    time.now = 59 * MINUTE + 59 * SECOND;

    expect(shown(status)[3]).toBe("Running · 0/1 lane · 59m");

    time.now = 84 * MINUTE + 59 * SECOND;

    expect(shown(status)[3]).toBe("Running · 0/1 lane · 1h 24m");
  });
});

describe("a Lane's time", () => {
  it.each([
    [0, "0s"],
    [40 * SECOND + 999, "40s"],
    [2 * MINUTE + 10 * SECOND, "2m 10s"],
    [12 * MINUTE + 3 * SECOND, "12m 03s"],
    [HOUR + 5 * MINUTE + 59 * SECOND, "1h 05m"],
    [-SECOND, "0s"],
  ])("writes %i ms as %s", (ms, written) => {
    expect(laneTime(ms)).toBe(written);
  });

  it("is right-aligned in seven columns", () => {
    const { time, now } = clock();
    const status = new LiveStatus(1, now);
    status.took(4);
    time.now = 12 * MINUTE + 3 * SECOND;

    expect(shown(status)[5]).toBe("  setup      #4  12m 03s");

    time.now = 40 * SECOND;

    expect(shown(status)[5]).toBe("  setup      #4      40s");
  });
});

describe("the columns", () => {
  it("widen the Ticket column to the largest number shown so far, and never narrow it", () => {
    const status = new LiveStatus(2, () => 0);
    status.took(9);

    expect(shown(status)[5]).toBe("  setup      #9       0s");

    status.took(1234);

    expect(shown(status).slice(5)).toEqual([
      "  setup      #9          0s",
      "  setup      #1234       0s",
    ]);

    status.ended(1234);

    expect(shown(status)[5]).toBe("  setup      #9          0s");
  });

  it("cut a line wider than the terminal at its end with an ellipsis", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.at(4, "implement");
    status.doing(4, "Bash(npm test -- --reporter verbose)");

    const rows = shown(status, 30);

    expect(rows[5]).toBe("  implement  #4       0s · Ba…");
    expect(rows[3]).toBe("Running · 1/1 lane · 0m");
    // As wide as the terminal and no wider.
    expect(rows[5]).toHaveLength(30);
  });

  it("end a call cut inside its parentheses with the ellipsis and no closing parenthesis", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.at(4, "implement");
    status.doing(4, "Bash(npm test)");

    // The whole row is 41 columns: one fewer cuts the `)` and the `t` before it.
    expect(shown(status, 41)[5]).toBe("  implement  #4       0s · Bash(npm test)");
    expect(shown(status, 40)[5]).toBe("  implement  #4       0s · Bash(npm tes…");
  });

  it("count a wide character such as Hangul as two columns when they cut", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.at(4, "implement");
    status.doing(4, "Bash(echo 한국어)");

    // `  implement  #4       0s · Bash(echo ` is 37 columns, and each syllable two.
    expect(shown(status, 40)[5]).toBe("  implement  #4       0s · Bash(echo 한…");
  });
});

describe("colour and links", () => {
  const paint = terminalPaint("acme/shop", true);
  const link = (number: number) =>
    `\x1b[94m\x1b]8;;https://github.com/acme/shop/issues/${number}\x1b\\#${number}\x1b]8;;\x1b\\\x1b[0m`;
  const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;
  const COUNTDOWN_HEAD = "Running · 3/4 lanes · 0m · nothing to take, next look in ";

  /** Four Lanes: one at a Stage's point with a tool call, one at `ci`, one `waiting`, one free. */
  function busyLanes(): LiveStatus {
    const { time, now } = clock();
    const status = new LiveStatus(4, now);
    status.took(4);
    status.at(4, "implement");
    status.doing(4, "Bash(npm test)");
    status.took(5);
    status.at(5, "ci");
    status.took(6);
    status.waiting(6, () => 5);
    status.nextLook(5 * MINUTE);
    time.now = 25 * SECOND;
    return status;
  }

  it("dims each row's time and what its Lane is doing, and in the header only the countdown's time", () => {
    expect(busyLanes().lines(undefined, paint)).toEqual([
      "",
      dim("---"),
      "",
      `${COUNTDOWN_HEAD}${dim("4m 35s")}`,
      "",
      `  implement  ${link(4)}  ${dim("    25s · Bash(npm test)")}`,
      `  ci         ${link(5)}  ${dim("    25s")}`,
      // The linked number keeps the link colour at full intensity inside the dim stretch.
      `  waiting    ${link(6)}  ${dim("    25s · for ")}${link(5)}${dim(" to land")}`,
    ]);
  });

  it("leaves the Ticket at the terminal's default where GitHub named no repository to link it to", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);

    expect(status.lines(undefined, terminalPaint(undefined, true))[5]).toBe(`  setup      #4  ${dim("     0s")}`);
  });

  it("leaves unlinked a number the cut shortens, in the colour of the text around it", () => {
    const status = new LiveStatus(2, () => 0);
    status.took(4);
    status.waiting(4, () => 12834);

    // `  waiting    #4       0s · for #1` and the ellipsis.
    expect(status.lines(34, paint)[5]).toBe(`  waiting    ${link(4)}  ${dim("     0s · for ")}${dim("#1…")}`);
  });

  it("gives the ellipsis the colour of the text it stands in for", () => {
    const lines = (width: number) => busyLanes().lines(width, paint);

    // Cut inside the countdown, and at its first character.
    expect(lines(COUNTDOWN_HEAD.length + 5)[3]).toBe(`${COUNTDOWN_HEAD}${dim("4m 3…")}`);
    expect(lines(COUNTDOWN_HEAD.length + 1)[3]).toBe(`${COUNTDOWN_HEAD}${dim("…")}`);
    // Cut before the countdown, and inside a row's point.
    expect(lines(COUNTDOWN_HEAD.length)[3]).toBe(`${COUNTDOWN_HEAD.slice(0, -1)}…`);
    expect(lines(8)[5]).toBe("  imple…");
  });

  it("draws, without its colour codes, what it draws where NO_COLOR is set, at every width", () => {
    const coloured = terminalPaint("acme/shop", true);
    const uncoloured = terminalPaint("acme/shop", false);
    for (const width of [undefined, ...Array.from({ length: 80 }, (_, index) => index + 1)]) {
      const plain = busyLanes().lines(width, uncoloured);

      expect(busyLanes().lines(width, coloured).map(withoutColour)).toEqual(plain);
    }
    const plain = busyLanes().lines(undefined, uncoloured);
    expect(plain[3]).toBe(`${COUNTDOWN_HEAD}4m 35s`);
    expect(plain[5]).toBe(`  implement  ${withoutColour(link(4))}      25s · Bash(npm test)`);
  });
});

describe("what a Stage's call shows as", () => {
  const WORKTREE = "/repo/.worktrees/ticket-4";

  it.each([
    [{ name: "Bash", input: { command: "npm test" } }, "Bash(npm test)"],
    [{ name: "Read", input: { file_path: `${WORKTREE}/src/run.ts` } }, "Read(src/run.ts)"],
    [{ name: "Edit", input: { file_path: `${WORKTREE}/src/run.ts` } }, "Edit(src/run.ts)"],
    [{ name: "Write", input: { file_path: "/tmp/notes.md" } }, "Write(/tmp/notes.md)"],
    [{ name: "Read", input: { file_path: "/repo/.worktrees/ticket-40/a.ts" } }, "Read(/repo/.worktrees/ticket-40/a.ts)"],
    [{ name: "Grep", input: { pattern: "LiveStatus" } }, "Grep(LiveStatus)"],
    [{ name: "Glob", input: { pattern: "src/**/*.ts" } }, "Glob(src/**/*.ts)"],
    [{ name: "Agent", input: { description: "Review the diff" } }, "Agent(Review the diff)"],
    [{ name: "Skill", input: { skill: "mattpocock-skills:tdd" } }, "Skill(mattpocock-skills:tdd)"],
    [{ name: "TodoWrite", input: { todos: [] } }, "TodoWrite"],
    [{ name: "Bash", input: { cmd: "renamed" } }, "Bash"],
    [{ name: "Bash", input: "npm test" }, "Bash"],
    [{ name: "Bash", input: null }, "Bash"],
    [{ name: "Bash", input: { command: " \n\t " } }, "Bash"],
    [{ name: "Read", input: { file_path: "" } }, "Read"],
    [{ name: "Bash", input: { command: "\x07\n\x1b\u0085" } }, "Bash"],
    [{ name: "Bash", input: { command: "ls\x00" } }, "Bash(ls)"],
  ])("shows %j as %s", (call, written) => {
    expect(describeToolCall(call, WORKTREE)).toBe(written);
  });

  it("folds line breaks into one space, and keeps escape codes off the terminal", () => {
    const call = { name: "Bash", input: { command: "git commit -m 'one'  \n\n  -m 'two'\r\nprintf '\x1b[2J'" } };

    expect(describeToolCall(call, WORKTREE)).toBe("Bash(git commit -m 'one' -m 'two' printf ' [2J')");
  });
});

/** A terminal that keeps every write, and says it is as wide as it is told. */
function terminal(columns?: number) {
  const writes: string[] = [];
  const screen: Screen = { write: (text) => writes.push(text), columns: () => columns };
  return { writes, screen };
}

/** A redraw the test fires itself, and whether it was stopped. */
function ticks() {
  const state = { tick: undefined as (() => void) | undefined, stopped: false, every: 0 };
  const every = (ms: number, tick: () => void) => {
    state.every = ms;
    state.tick = tick;
    return () => {
      state.stopped = true;
    };
  };
  return { state, every };
}

describe("the live status on a terminal", () => {
  const BLOCK = "\n---\n\nRunning · 0/1 lane · 0m\n\n";

  it("prints each line above the status and draws the status below it, in one write", () => {
    const { writes, screen } = terminal();
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, ticks().every);

    live.print("ticket-runner 1.0.0 run r1 · 1 lane");
    live.print("#4 claimed");

    expect(writes).toEqual([
      `ticket-runner 1.0.0 run r1 · 1 lane\n${BLOCK}`,
      // Back up the five lines drawn, clear from there down, then the line and the status.
      `\r\x1b[5A\x1b[J#4 claimed\n${BLOCK}`,
    ]);
  });

  it("redraws every second, and never hides the cursor", () => {
    const { writes, screen } = terminal();
    const { state, every } = ticks();
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, every);
    live.print("opening");
    state.tick?.();

    expect(state.every).toBe(1000);
    expect(writes[1]).toBe(`\r\x1b[5A\x1b[J${BLOCK}`);
    expect(writes.join("")).not.toContain("\x1b[?25l");
  });

  it("prints the summary where the status stood, and stops redrawing", () => {
    const { writes, screen } = terminal();
    const { state, every } = ticks();
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, every);
    live.print("opening");

    live.end("\n---\n\nticket-runner 1.0.0 run r1 · 0m · subscription\n");
    state.tick?.();

    expect(state.stopped).toBe(true);
    expect(writes.slice(1)).toEqual([
      "\r\x1b[5A\x1b[J\n---\n\nticket-runner 1.0.0 run r1 · 0m · subscription\n\n",
    ]);
  });

  it("draws no status again after the summary, below a line printed after it", () => {
    const { writes, screen } = terminal();
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, ticks().every);
    live.print("opening");
    live.end("summary");

    // A Stop that arrived while the lock was being released.
    live.print("stop asked");
    live.redraw();

    expect(writes.slice(2)).toEqual(["stop asked\n"]);
  });

  it("leaves the last status drawn where the redraws stop without a summary", () => {
    const { writes, screen } = terminal();
    const { state, every } = ticks();
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, every);
    live.print("opening");

    live.stop();
    state.tick?.();

    expect(state.stopped).toBe(true);
    expect(writes).toEqual([`opening\n${BLOCK}`]);
  });

  it("cuts each line to the terminal's width at that redraw", () => {
    let width: number | undefined = 10;
    const writes: string[] = [];
    const screen: Screen = { write: (text) => writes.push(text), columns: () => width };
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, ticks().every);

    live.print("opening");
    width = undefined;
    live.redraw();

    expect(writes[0]).toBe("opening\n\n---\n\nRunning ·…\n\n");
    expect(writes[1]).toBe(`\r\x1b[5A\x1b[J${BLOCK}`);
  });
});
