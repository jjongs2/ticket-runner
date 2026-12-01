import { describe, expect, it } from "vitest";
import {
  type Delay,
  LiveScreen,
  LiveStatus,
  RESIZE_SETTLE_MS,
  type Screen,
  countdown,
  delay,
  describeToolCall,
  foldedRows,
  foldsOnResize,
  laneTime,
} from "./live-status.js";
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
  it("draws the example: a blank line, then the rule, the header and one row per busy Lane with no blank line among them", () => {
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
      "Running · 4/4 lanes · 1h 12m",
      "  implement  #368  12m 03s · Bash(npm test)",
      "  ci         #371   2m 10s",
      "  waiting    #372      40s · for #371 to land",
      "  fix        #375   1h 05m · Edit(src/landing.ts)",
    ]);
  });

  it("says lane for a Run of one, and draws no row for a free Lane", () => {
    const status = new LiveStatus(1, () => 0);

    expect(shown(status)).toEqual(["", "---", "Running · 0/1 lane · 0m"]);
  });

  it("keeps a Ticket's row where it was while the Lanes around it come and go", () => {
    const status = new LiveStatus(3, () => 0);
    status.took(4);
    status.took(5);
    status.took(6);
    status.ended(5);

    expect(shown(status).slice(3).map((row) => row.slice(13, 15))).toEqual(["#4", "#6"]);

    // The free Lane takes the next Ticket, and its row goes where that Lane's was.
    status.took(7);

    expect(shown(status).slice(3).map((row) => row.slice(13, 15))).toEqual(["#4", "#7", "#6"]);
  });

  it("starts a Lane at setup, and its clock again only where its point changes", () => {
    const { time, now } = clock();
    const status = new LiveStatus(1, now);
    status.took(4);
    time.now = 30 * SECOND;
    status.at(4, "setup");

    expect(shown(status)[3]).toBe("  setup      #4      30s");

    status.at(4, "verify");
    time.now = 40 * SECOND;

    expect(shown(status)[3]).toBe("  verify     #4      10s");
  });

  it("shows what a Stage is doing until its next call, and nothing once it has ended", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.at(4, "implement");

    expect(shown(status)[3]).toBe("  implement  #4       0s");

    status.doing(4, "Read(src/run.ts)");
    status.doing(4, "Bash(npm test)");

    expect(shown(status)[3]).toBe("  implement  #4       0s · Bash(npm test)");

    status.doing(4, undefined);

    expect(shown(status)[3]).toBe("  implement  #4       0s");
  });

  it("forgets what a Stage was doing once the Lane moves on", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.at(4, "verify");
    status.doing(4, "Bash(npm test)");
    status.at(4, "rebase");

    expect(shown(status)[3]).toBe("  rebase     #4       0s");
  });

  it("names the Ticket in the Landing as it is at each redraw", () => {
    let holder: number | undefined = 5;
    const status = new LiveStatus(3, () => 0);
    status.took(4);
    status.waiting(4, () => holder);

    expect(shown(status)[3]).toBe("  waiting    #4       0s · for #5 to land");

    holder = 6;

    expect(shown(status)[3]).toBe("  waiting    #4       0s · for #6 to land");
  });

  it("ignores what it is told about a Ticket no Lane holds", () => {
    const status = new LiveStatus(1, () => 0);
    status.at(4, "verify");
    status.doing(4, "Bash(ls)");
    status.waiting(4, () => 5);
    status.ended(4);

    expect(shown(status)).toEqual(["", "---", "Running · 0/1 lane · 0m"]);
  });
});

describe("the header", () => {
  it("counts down to the next look while a Lane is free, in whole minutes rounded up, never below 0m", () => {
    const { time, now } = clock();
    const status = new LiveStatus(2, now);
    status.took(4);
    status.nextLook(5 * MINUTE);
    time.now = 25 * SECOND;

    expect(shown(status)[2]).toBe("Running · 1/2 lanes · 0m · nothing to take, next look in 5m");

    time.now = 4 * MINUTE + 30 * SECOND;

    expect(shown(status)[2]).toBe("Running · 1/2 lanes · 4m · nothing to take, next look in 1m");

    time.now = 6 * MINUTE;

    expect(shown(status)[2]).toBe("Running · 1/2 lanes · 6m · nothing to take, next look in 0m");

    status.nextLook(undefined);

    expect(shown(status)[2]).toBe("Running · 1/2 lanes · 6m");
  });

  it("says nothing of a look while every Lane is busy", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.nextLook(5 * MINUTE);

    expect(shown(status)[2]).toBe("Running · 1/1 lane · 0m");
  });

  it("says the Run takes no more, and that a Stop is why where it is, in place of the look", () => {
    const released = new LiveStatus(2, () => 0);
    released.nextLook(5 * MINUTE);
    released.takingNoMore(false);
    // A Stop after a Release asked for what was already happening.
    released.takingNoMore(true);

    expect(shown(released)[2]).toBe("Running · 0/2 lanes · 0m · taking no more");

    const stopped = new LiveStatus(2, () => 0);
    stopped.takingNoMore(true);

    expect(shown(stopped)[2]).toBe("Running · 0/2 lanes · 0m · stop asked, taking no more");
  });

  it("says there is nothing to take, with no countdown, while a Lane is free once the Run looks no more", () => {
    const { time, now } = clock();
    const status = new LiveStatus(2, now);
    status.took(4);
    status.lookingNoMore();
    time.now = 14 * MINUTE;

    expect(shown(status)[2]).toBe("Running · 1/2 lanes · 14m · nothing to take");

    status.took(5);

    expect(shown(status)[2]).toBe("Running · 2/2 lanes · 14m");

    status.ended(4);
    status.ended(5);

    expect(shown(status)[2]).toBe("Running · 0/2 lanes · 14m · nothing to take");
  });

  it("says the Run takes no more over there being nothing to take, whichever came first", () => {
    const looked = new LiveStatus(2, () => 0);
    looked.took(4);
    looked.lookingNoMore();
    looked.takingNoMore(false);

    expect(shown(looked)[2]).toBe("Running · 1/2 lanes · 0m · taking no more");

    const stopped = new LiveStatus(2, () => 0);
    stopped.took(4);
    stopped.takingNoMore(true);
    stopped.lookingNoMore();

    expect(shown(stopped)[2]).toBe("Running · 1/2 lanes · 0m · stop asked, taking no more");
  });

  it("writes how long the Run has run in whole minutes cut down, hours from an hour", () => {
    const { time, now } = clock();
    const status = new LiveStatus(1, now);
    time.now = 59 * MINUTE + 59 * SECOND;

    expect(shown(status)[2]).toBe("Running · 0/1 lane · 59m");

    time.now = 84 * MINUTE + 59 * SECOND;

    expect(shown(status)[2]).toBe("Running · 0/1 lane · 1h 24m");
  });
});

describe("the countdown to the next look", () => {
  it.each([
    [0, "0m"],
    [-SECOND, "0m"],
    [200, "1m"],
    [MINUTE, "1m"],
    [MINUTE + SECOND, "2m"],
    [4 * MINUTE + 35 * SECOND, "5m"],
    [59 * MINUTE, "59m"],
    [59 * MINUTE + 30 * SECOND, "1h 0m"],
    [HOUR + 4 * MINUTE + SECOND, "1h 5m"],
  ])("writes %i ms as %s: whole minutes rounded up, hours from an hour", (ms, written) => {
    expect(countdown(ms)).toBe(written);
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

    expect(shown(status)[3]).toBe("  setup      #4  12m 03s");

    time.now = 40 * SECOND;

    expect(shown(status)[3]).toBe("  setup      #4      40s");
  });
});

describe("the columns", () => {
  it("widen the Ticket column to the largest number shown so far, and never narrow it", () => {
    const status = new LiveStatus(2, () => 0);
    status.took(9);

    expect(shown(status)[3]).toBe("  setup      #9       0s");

    status.took(1234);

    expect(shown(status).slice(3)).toEqual([
      "  setup      #9          0s",
      "  setup      #1234       0s",
    ]);

    status.ended(1234);

    expect(shown(status)[3]).toBe("  setup      #9          0s");
  });

  it("cut a line wider than the terminal at its end with an ellipsis", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.at(4, "implement");
    status.doing(4, "Bash(npm test -- --reporter verbose)");

    const rows = shown(status, 30);

    expect(rows[3]).toBe("  implement  #4       0s · Ba…");
    expect(rows[2]).toBe("Running · 1/1 lane · 0m");
    // As wide as the terminal and no wider.
    expect(rows[3]).toHaveLength(30);
  });

  it("end a call cut inside its parentheses with the ellipsis and no closing parenthesis", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.at(4, "implement");
    status.doing(4, "Bash(npm test)");

    // The whole row is 41 columns: one fewer cuts the `)` and the `t` before it.
    expect(shown(status, 41)[3]).toBe("  implement  #4       0s · Bash(npm test)");
    expect(shown(status, 40)[3]).toBe("  implement  #4       0s · Bash(npm tes…");
  });

  it("count a wide character such as Hangul as two columns when they cut", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);
    status.at(4, "implement");
    status.doing(4, "Bash(echo 한국어)");

    // `  implement  #4       0s · Bash(echo ` is 37 columns, and each syllable two.
    expect(shown(status, 40)[3]).toBe("  implement  #4       0s · Bash(echo 한…");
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
    status.nextLook(65 * MINUTE);
    time.now = 25 * SECOND;
    return status;
  }

  it("dims each row's time and what its Lane is doing, and in the header only the countdown's time", () => {
    expect(busyLanes().lines(undefined, paint)).toEqual([
      "",
      dim("---"),
      `${COUNTDOWN_HEAD}${dim("1h 5m")}`,
      `  implement  ${link(4)}  ${dim("    25s · Bash(npm test)")}`,
      `  ci         ${link(5)}  ${dim("    25s")}`,
      // The linked number keeps the link colour at full intensity inside the dim stretch.
      `  waiting    ${link(6)}  ${dim("    25s · for ")}${link(5)}${dim(" to land")}`,
    ]);
  });

  it("leaves the Ticket at the terminal's default where GitHub named no repository to link it to", () => {
    const status = new LiveStatus(1, () => 0);
    status.took(4);

    expect(status.lines(undefined, terminalPaint(undefined, true))[3]).toBe(`  setup      #4  ${dim("     0s")}`);
  });

  it("leaves unlinked a number the cut shortens, in the colour of the text around it", () => {
    const status = new LiveStatus(2, () => 0);
    status.took(4);
    status.waiting(4, () => 12834);

    // `  waiting    #4       0s · for #1` and the ellipsis.
    expect(status.lines(34, paint)[3]).toBe(`  waiting    ${link(4)}  ${dim("     0s · for ")}${dim("#1…")}`);
  });

  it("gives the ellipsis the colour of the text it stands in for", () => {
    const lines = (width: number) => busyLanes().lines(width, paint);

    // Cut inside the countdown, and at its first character.
    expect(lines(COUNTDOWN_HEAD.length + 4)[2]).toBe(`${COUNTDOWN_HEAD}${dim("1h …")}`);
    expect(lines(COUNTDOWN_HEAD.length + 1)[2]).toBe(`${COUNTDOWN_HEAD}${dim("…")}`);
    // Cut before the countdown, and inside a row's point.
    expect(lines(COUNTDOWN_HEAD.length)[2]).toBe(`${COUNTDOWN_HEAD.slice(0, -1)}…`);
    expect(lines(8)[3]).toBe("  imple…");
  });

  it("draws, without its colour codes, what it draws where NO_COLOR is set, at every width", () => {
    const coloured = terminalPaint("acme/shop", true);
    const uncoloured = terminalPaint("acme/shop", false);
    for (const width of [undefined, ...Array.from({ length: 80 }, (_, index) => index + 1)]) {
      const plain = busyLanes().lines(width, uncoloured);

      expect(busyLanes().lines(width, coloured).map(withoutColour)).toEqual(plain);
    }
    const plain = busyLanes().lines(undefined, uncoloured);
    expect(plain[2]).toBe(`${COUNTDOWN_HEAD}1h 5m`);
    expect(plain[3]).toBe(`  implement  ${withoutColour(link(4))}      25s · Bash(npm test)`);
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

/** The wait for a resize to settle, on a clock that moves only when the test moves it. */
function timers() {
  const clock = { now: 0 };
  const pending = new Set<{ at: number; done: () => void }>();
  const after: Delay = (ms, done) => {
    const timer = { at: clock.now + ms, done };
    pending.add(timer);
    return () => {
      pending.delete(timer);
    };
  };
  /** Move the clock on by `ms`, calling each wait that ends by then. */
  const advance = (ms: number) => {
    clock.now += ms;
    for (const timer of [...pending].sort((a, b) => a.at - b.at)) {
      if (timer.at <= clock.now && pending.delete(timer)) timer.done();
    }
  };
  return { after, advance, pending };
}

describe("the live status on a terminal", () => {
  const BLOCK = "\n---\nRunning · 0/1 lane · 0m\n";

  it("prints each line above the status and draws the status below it, in one write", () => {
    const { writes, screen } = terminal();
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, { every: ticks().every });

    live.print("ticket-runner 1.0.0 run r1 · 1 lane");
    live.print("#4 claimed");

    expect(writes).toEqual([
      `ticket-runner 1.0.0 run r1 · 1 lane\n${BLOCK}`,
      // Back up the three lines drawn, clear from there down, then the line and the status.
      `\r\x1b[3A\x1b[J#4 claimed\n${BLOCK}`,
    ]);
  });

  it("redraws every second, and never hides the cursor", () => {
    const { writes, screen } = terminal();
    const { state, every } = ticks();
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, { every });
    live.print("opening");
    state.tick?.();

    expect(state.every).toBe(1000);
    expect(writes[1]).toBe(`\r\x1b[3A\x1b[J${BLOCK}`);
    expect(writes.join("")).not.toContain("\x1b[?25l");
  });

  it("prints the summary where the status stood, and stops redrawing", () => {
    const { writes, screen } = terminal();
    const { state, every } = ticks();
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, { every });
    live.print("opening");

    live.end("\n---\nticket-runner 1.0.0 run r1 · 0m · subscription\n");
    state.tick?.();

    expect(state.stopped).toBe(true);
    expect(writes.slice(1)).toEqual([
      "\r\x1b[3A\x1b[J\n---\nticket-runner 1.0.0 run r1 · 0m · subscription\n\n",
    ]);
  });

  it("draws no status again after the summary, below a line printed after it", () => {
    const { writes, screen } = terminal();
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, { every: ticks().every });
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
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, { every });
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
    const live = new LiveScreen(screen, new LiveStatus(1, () => 0), (text) => text, { every: ticks().every });

    live.print("opening");
    width = undefined;
    live.redraw();

    expect(writes[0]).toBe(`opening\n\n${"─".repeat(10)}\nRunning ·…\n`);
    expect(writes[1]).toBe(`\r\x1b[3A\x1b[J${BLOCK}`);
  });
});

describe("the rule", () => {
  const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;

  it("is ─ across the terminal's width, dim where colour is on and plain where it is off", () => {
    const status = new LiveStatus(1, () => 0);

    expect(status.lines(1)[1]).toBe("─");
    expect(status.lines(72)[1]).toBe("─".repeat(72));
    expect(status.lines(72, terminalPaint("acme/shop", true))[1]).toBe(dim("─".repeat(72)));
    expect(status.lines(72, terminalPaint("acme/shop", false))[1]).toBe("─".repeat(72));
  });

  it("is --- where the terminal gives no width, or a width of zero", () => {
    const status = new LiveStatus(1, () => 0);

    expect(status.lines(undefined)[1]).toBe("---");
    expect(status.lines(0)[1]).toBe("---");
    expect(status.lines(0, terminalPaint("acme/shop", true))[1]).toBe(dim("---"));
  });
});

describe("the rows a line takes once folded", () => {
  it.each([
    ["", 10, 1],
    ["abcde", 5, 1],
    ["abcdef", 5, 2],
    // The wide character that does not fit at the end of a row starts the next.
    ["abcd한", 5, 2],
    ["abc한", 5, 1],
    ["한국어", 4, 2],
    // Colour and link codes take no column.
    ["\x1b[2mab\x1b[0m\x1b[94m\x1b]8;;https://github.com/acme/shop/issues/4\x1b\\#4\x1b]8;;\x1b\\\x1b[0m", 4, 1],
  ])("lays %j out on %i columns in %i rows", (line, width, rows) => {
    expect(foldedRows(line, width)).toBe(rows);
  });
});

describe("a terminal that folds its lines when narrowed", () => {
  const LINUX: NodeJS.Platform = "linux";

  it.each<[string, Record<string, string>, NodeJS.Platform]>([
    ["tmux", { TMUX: "/tmp/tmux-1000/default,4242,0" }, LINUX],
    ["GNU screen", { STY: "4242.pts-0.host" }, LINUX],
    ["VS Code", { TERM_PROGRAM: "vscode" }, LINUX],
    ["VS Code on macOS", { TERM_PROGRAM: "vscode" }, "darwin"],
    ["Windows Terminal", { WT_SESSION: "8c1b5f9e-0c6e-4c4e-9f3e-1a2b3c4d5e6f" }, LINUX],
    ["iTerm2", { TERM_PROGRAM: "iTerm.app" }, "darwin"],
    ["WezTerm", { TERM_PROGRAM: "WezTerm" }, LINUX],
    ["Ghostty", { TERM_PROGRAM: "ghostty" }, LINUX],
    ["VTE 0.36", { VTE_VERSION: "3600" }, LINUX],
    ["VTE 0.76", { VTE_VERSION: "7600" }, LINUX],
    ["kitty", { KITTY_WINDOW_ID: "1" }, LINUX],
    ["Alacritty", { ALACRITTY_WINDOW_ID: "1" }, LINUX],
    ["Konsole 21.04", { KONSOLE_VERSION: "210400" }, LINUX],
    ["Konsole 24.02", { KONSOLE_VERSION: "240202" }, LINUX],
  ])("is told by %s's variable", (_, env, platform) => {
    expect(foldsOnResize(env, platform)).toBe(true);
  });

  it.each<[string, Record<string, string>, NodeJS.Platform]>([
    ["no variable", {}, LINUX],
    ["VTE before 0.36", { VTE_VERSION: "3599" }, LINUX],
    ["Konsole before 21.04", { KONSOLE_VERSION: "210399" }, LINUX],
    ["an empty TMUX", { TMUX: "" }, LINUX],
    ["empty values everywhere", { STY: "", WT_SESSION: "", KITTY_WINDOW_ID: "", ALACRITTY_WINDOW_ID: "", VTE_VERSION: "", KONSOLE_VERSION: "" }, LINUX],
    ["VS Code on Windows", { TERM_PROGRAM: "vscode" }, "win32"],
    ["macOS Terminal", { TERM_PROGRAM: "Apple_Terminal" }, "darwin"],
    ["Warp", { TERM_PROGRAM: "WarpTerminal" }, "darwin"],
    ["TERM alone", { TERM: "tmux-256color" }, LINUX],
    ["a VTE_VERSION that is no number", { VTE_VERSION: "x3600" }, LINUX],
  ])("is not told by %s", (_, env, platform) => {
    expect(foldsOnResize(env, platform)).toBe(false);
  });
});

describe("the erase on a narrowed terminal", () => {
  const paint = terminalPaint("acme/shop", true);

  /**
   * Two Lanes drawn with links and colour on: one whose call holds Hangul and
   * is cut at 60 columns, and one waiting behind the other's Ticket.
   */
  function drawnAt60(env: Record<string, string>, platform: NodeJS.Platform = "linux") {
    let width: number | undefined = 60;
    const writes: string[] = [];
    const resized: (() => void)[] = [];
    const screen: Screen = {
      write: (text) => writes.push(text),
      columns: () => width,
      onResize: (listener) => {
        resized.push(listener);
        return () => resized.splice(resized.indexOf(listener), 1);
      },
    };
    const status = new LiveStatus(2, () => 0);
    status.took(4);
    status.at(4, "implement");
    status.doing(4, "Bash(echo 가나다라마바사아자차카타)");
    status.took(5);
    status.waiting(5, () => 4);
    const { after, advance } = timers();
    const live = new LiveScreen(screen, status, paint, {
      every: ticks().every,
      after,
      folds: foldsOnResize(env, platform),
    });
    live.print("opening");
    return {
      writes,
      live,
      resized,
      /**
       * The terminal narrows to `to` columns, and where `announced` says so
       * and the resize is left to settle.
       */
      narrow: (to: number | undefined, announced = true) => {
        width = to;
        if (!announced) return;
        for (const listener of [...resized]) listener();
        advance(RESIZE_SETTLE_MS);
      },
    };
  }

  /** How many rows the erase that opens `write` moves up. */
  function movedUp(write: string | undefined): number | undefined {
    const erase = /^\r\x1b\[(\d+)A\x1b\[J/.exec(write ?? "");
    return erase === null ? undefined : Number(erase[1]);
  }

  // At 20 columns, the blank line takes one row; the 60-column rule three; the
  // header, `Running · 2/2 lanes · 0m`, two; the Hangul row, 37 columns of
  // ASCII, eleven syllables and the `…`, four, since `나` does not fit in the
  // one column `가` leaves on its second row; and the waiting row, 41 columns,
  // three.
  const FOLDED_ROWS = 1 + 3 + 2 + 4 + 3;

  it("draws the rows the test counts on", () => {
    const { writes } = drawnAt60({});
    const drawn = withoutColour(writes[0] ?? "").replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, "").split("\n");

    expect(drawn).toEqual([
      "opening",
      "",
      "─".repeat(60),
      "Running · 2/2 lanes · 0m",
      "  implement  #4       0s · Bash(echo 가나다라마바사아자차카…",
      "  waiting    #5       0s · for #4 to land",
      "",
    ]);
  });

  it.each<[string, Record<string, string>, NodeJS.Platform?]>([
    ["TMUX", { TMUX: "/tmp/tmux-1000/default,4242,0" }],
    ["STY", { STY: "4242.pts-0.host" }],
    ["TERM_PROGRAM=vscode", { TERM_PROGRAM: "vscode" }],
    ["WT_SESSION", { WT_SESSION: "8c1b5f9e-0c6e-4c4e-9f3e-1a2b3c4d5e6f" }],
    ["TERM_PROGRAM=iTerm.app", { TERM_PROGRAM: "iTerm.app" }, "darwin"],
    ["TERM_PROGRAM=WezTerm", { TERM_PROGRAM: "WezTerm" }],
    ["TERM_PROGRAM=ghostty", { TERM_PROGRAM: "ghostty" }],
    ["VTE_VERSION=3600", { VTE_VERSION: "3600" }],
    ["KITTY_WINDOW_ID", { KITTY_WINDOW_ID: "1" }],
    ["ALACRITTY_WINDOW_ID", { ALACRITTY_WINDOW_ID: "1" }],
    ["KONSOLE_VERSION=210400", { KONSOLE_VERSION: "210400" }],
  ])("moves up the rows the lines folded into, with %s", (_, env, platform) => {
    const { writes, narrow } = drawnAt60(env, platform);

    narrow(20);

    expect(movedUp(writes[1])).toBe(FOLDED_ROWS);

    // The next erase counts what that redraw drew, each line cut to 20
    // columns, at the width it is now: every line but the blank one is two
    // rows at 10.
    narrow(10);

    expect(movedUp(writes[2])).toBe(1 + 2 + 2 + 2 + 2);
  });

  it.each<[string, Record<string, string>, NodeJS.Platform?]>([
    ["no variable", {}],
    ["VTE_VERSION=3599", { VTE_VERSION: "3599" }],
    ["KONSOLE_VERSION=210399", { KONSOLE_VERSION: "210399" }],
    ["an empty TMUX", { TMUX: "" }],
    ["TERM_PROGRAM=vscode on Windows", { TERM_PROGRAM: "vscode" }, "win32"],
  ])("moves up one row per line, with %s", (_, env, platform) => {
    const { writes, narrow } = drawnAt60(env, platform);

    narrow(20);

    expect(movedUp(writes[1])).toBe(5);
  });

  it.each([
    ["a width of zero", 0],
    ["no width", undefined],
  ])("moves up one row per line where the terminal gives %s", (_, to) => {
    const { writes, narrow } = drawnAt60({ TMUX: "/tmp/tmux-1000/default,4242,0" });
    narrow(to);

    expect(movedUp(writes[1])).toBe(5);
  });

  it("counts the folded rows before a printed line and before the summary too", () => {
    const { writes, live, narrow } = drawnAt60({ TMUX: "/tmp/tmux-1000/default,4242,0" });

    narrow(20, false);
    live.print("#4 implemented");
    narrow(10, false);
    live.end("summary");

    expect(movedUp(writes[1])).toBe(FOLDED_ROWS);
    expect(movedUp(writes[2])).toBe(1 + 2 + 2 + 2 + 2);
  });
});

describe("a resized terminal", () => {
  /**
   * A terminal that folds, whose width and resizes the test makes, and which
   * counts who listens to them. It holds two Lanes drawn at `drawnAt` columns:
   * one whose call is cut at the terminal's edge, and one waiting.
   */
  function resizable(drawnAt = 102) {
    let width: number | undefined = drawnAt;
    const writes: string[] = [];
    const listeners = new Set<() => void>();
    const screen: Screen = {
      write: (text) => writes.push(text),
      columns: () => width,
      onResize: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const status = new LiveStatus(2, () => 0);
    status.took(4);
    status.at(4, "implement");
    status.doing(4, `Bash(${"x".repeat(200)})`);
    status.took(5);
    status.waiting(5, () => 4);
    const { state, every } = ticks();
    const { after, advance, pending } = timers();
    const live = new LiveScreen(screen, status, (text) => text, { every, after, folds: true });
    live.print("opening");
    /** The terminal takes `to` columns, and tells of it. */
    const resize = (to: number | undefined) => {
      width = to;
      for (const listener of [...listeners]) listener();
    };
    return { writes, live, listeners, resize, advance, pending, tick: () => state.tick?.() };
  }

  /** How many rows the erase that opens `write` moves up. */
  function movedUp(write: string | undefined): number | undefined {
    const erase = /^\r\x1b\[(\d+)A\x1b\[J/.exec(write ?? "");
    return erase === null ? undefined : Number(erase[1]);
  }

  // Drawn at 102 columns: a blank line, the 102-column rule, the header, a row
  // cut at 102 and a short waiting row. At 110 columns each takes one row; at
  // 100 the rule and the cut row take two each.
  const AT_110 = 5;
  const AT_100 = 7;
  /** The lines the status draws, which an erase of one row per line moves up. */
  const LINES = 5;

  it("draws the rows the test counts on", () => {
    const { writes } = resizable();

    expect(writes[0]?.split("\n").map((line) => line.length)).toEqual([7, 0, 102, 24, 102, 41, 0]);
  });

  it("redraws once, 500 ms after the last of two notices in one millisecond, counting rows at the width then", () => {
    const { writes, resize, advance } = resizable();

    resize(100);
    resize(110);
    advance(RESIZE_SETTLE_MS - 1);

    expect(writes).toHaveLength(1);

    advance(1);

    expect(writes).toHaveLength(2);
    expect(movedUp(writes[1])).toBe(AT_110);
    expect(writes.slice(1).map(movedUp)).not.toContain(AT_100);

    advance(10 * RESIZE_SETTLE_MS);

    expect(writes).toHaveLength(2);
  });

  it("puts the redraw off again at a notice 499 ms after another", () => {
    const { writes, resize, advance } = resizable();

    resize(100);
    advance(RESIZE_SETTLE_MS - 1);
    resize(110);
    advance(RESIZE_SETTLE_MS - 1);

    expect(writes).toHaveLength(1);

    advance(1);

    expect(writes).toHaveLength(2);
    expect(movedUp(writes[1])).toBe(AT_110);
  });

  it("writes nothing at the redraw every second before the resize settles, and redraws at it again after", () => {
    const { writes, resize, advance, tick } = resizable();

    resize(110);
    tick();
    advance(RESIZE_SETTLE_MS - 1);
    tick();

    expect(writes).toHaveLength(1);

    advance(1);
    tick();

    expect(writes).toHaveLength(3);
    // It counts what the settled redraw drew at 110 columns, a row a line.
    expect(movedUp(writes[2])).toBe(LINES);
  });

  it("moves up one row per line before a printed line while the resize has not settled", () => {
    const { writes, live, resize, advance } = resizable();

    resize(100);
    live.print("#4 implemented");

    expect(movedUp(writes[1])).toBe(LINES);

    // The status the line drew under, cut at 100 columns, is erased once it settles.
    advance(RESIZE_SETTLE_MS);

    expect(writes).toHaveLength(3);
  });

  it("moves up one row per line before the summary while the resize has not settled", () => {
    const { writes, live, resize, advance } = resizable();

    resize(100);
    live.end("summary");

    expect(movedUp(writes[1])).toBe(LINES);

    advance(RESIZE_SETTLE_MS);

    expect(writes).toHaveLength(2);
  });

  it("counts the rows the lines fold into before a printed line once the resize has settled", () => {
    const { writes, live, resize, advance } = resizable();

    resize(100);
    advance(RESIZE_SETTLE_MS);
    live.print("#4 implemented");

    // The settled redraw counts the lines drawn at 102 at 100 columns; the
    // printed line counts those it drew at 100, which take a row each.
    expect(movedUp(writes[1])).toBe(AT_100);
    expect(movedUp(writes[2])).toBe(LINES);
  });

  it("stops listening, and stops waiting for a resize to settle, when the redraws stop, by the summary or without one", () => {
    for (const ending of ["end", "stop"] as const) {
      const { writes, live, listeners, resize, advance, pending } = resizable();

      expect(listeners.size).toBe(1);

      resize(110);
      if (ending === "end") live.end("summary");
      else live.stop();
      const written = writes.length;
      resize(100);
      advance(RESIZE_SETTLE_MS);

      expect(listeners.size).toBe(0);
      expect(pending.size).toBe(0);
      expect(writes).toHaveLength(written);
    }
  });
});

describe("the wait for a resize to settle", () => {
  /** How many timers hold the process open now. */
  function heldOpen(): number {
    return process.getActiveResourcesInfo().filter((resource) => resource === "Timeout").length;
  }

  it("holds no process open, and calls nothing once stopped", async () => {
    const before = heldOpen();
    let called = 0;

    const stop = delay(5, () => {
      called += 1;
    });

    expect(heldOpen()).toBe(before);

    stop();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(called).toBe(0);
  });

  it("calls once when it ends", async () => {
    let called = 0;
    delay(5, () => {
      called += 1;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(called).toBe(1);
  });
});
