/**
 * The live status: what each Lane of a Run is doing, drawn below the Run's
 * lines where standard output is a terminal and redrawn every second, in the
 * shape of the Run summary so that the summary takes its place when the Run
 * ends.
 *
 * It is drawn only in a terminal, and nothing of it reaches a log file or a
 * pipe, so what an Operator's watch reads is what it always read. It costs no
 * call to GitHub and writes no file: everything it shows is what the Run
 * already holds in memory, a Stage's tool calls included, which are read off
 * its output as it arrives.
 *
 * `docs/templates/live-status.txt` is the source of truth for the shape.
 */

import { isAbsolute, relative } from "node:path";
import type { ToolCall } from "./ports/agent-runner.js";
import type { ProgressPoint } from "./progress.js";
import { characterColumns, columns, rule, runDuration, terminalWidth } from "./templates.js";
import { type Colour, PLAIN, type Paint, withoutColour } from "./terminal-colour.js";

/**
 * The point a Lane is at: the progress comment's, or `waiting` while its
 * Ticket waits for another Lane's to leave the Landing.
 */
export type LanePoint = ProgressPoint | "waiting";

/**
 * What a Run tells the live status as it works. Every call is about what the
 * Run is doing anyway, and none of them asks anything back, so a Run that draws
 * nothing makes the same calls of everything else as one that does.
 */
export interface LiveReport {
  /** A Lane took `ticket`: it is at `setup` until it says otherwise. */
  took(ticket: number): void;
  /**
   * `ticket` is at `point`. Its clock starts again, and what it was doing is
   * forgotten, only where the point changed.
   */
  at(ticket: number, point: ProgressPoint): void;
  /** What `ticket`'s Stage is doing now, or nothing once the Stage has ended. */
  doing(ticket: number, activity: string | undefined): void;
  /**
   * `ticket` waits for the Landing, which `holder` names the Ticket in: asked
   * at every redraw, since the Ticket it waits behind can change while it waits.
   */
  waiting(ticket: number, holder: () => number | undefined): void;
  /** `ticket` ended, and its Lane is free. */
  ended(ticket: number): void;
  /**
   * The Run will look at the Frontier again in `inMs`, or nothing where no look
   * is coming.
   */
  nextLook(inMs: number | undefined): void;
  /**
   * The Run looks at the Frontier no more: a narrowed Run each of whose named
   * Tickets has been in a Lane, which nothing else can join.
   */
  lookingNoMore(): void;
  /** The Run takes no more Tickets, a Stop being why where `stopAsked`. */
  takingNoMore(stopAsked: boolean): void;
}

/** One Lane holding a Ticket. */
interface Lane {
  ticket: number;
  point: LanePoint;
  /** When the Lane reached its point, on the status's clock. */
  since: number;
  activity?: string;
  /** Names the Ticket in the Landing, for a Lane at `waiting`. */
  holder?: () => number | undefined;
}

/** How wide the point column is: as wide as its widest point, `implement`. */
const POINT_WIDTH = "implement".length;

/** How wide the time column is, which a time is right-aligned in. */
const TIME_WIDTH = 7;

/** What a line cut at the terminal's edge ends with. */
const ELLIPSIS = "…";

/** A minute in milliseconds, the unit the countdown rounds up to. */
const MINUTE_MS = 60_000;

/**
 * A stretch of a line in one colour, the terminal's default where it has none.
 * What changes every second and what a Stage is doing are dim: a clock draws
 * the eye by changing, and what a Stage is doing is there to skim.
 */
interface Stretch {
  text: string;
  colour?: Colour | undefined;
}

/**
 * What the live status knows of a Run: each Lane's Ticket, the point it is at
 * and since when, what its Stage is doing, and whether the Run will take more.
 */
export class LiveStatus implements LiveReport {
  private readonly startedAt: number;
  /** One place per Lane, so a Ticket keeps its row while the others come and go. */
  private readonly lanes: (Lane | undefined)[];
  /** When the Run looks at the Frontier next, where it will. */
  private nextLookAt: number | undefined;
  /** Whether the Run looks at the Frontier no more, having nothing left that could join it. */
  private looksNoMore = false;
  /** Why the Run takes no more Tickets, where it takes no more. */
  private noMore: { stopAsked: boolean } | undefined;
  /** How wide the Ticket column has been at its widest, which it never narrows from. */
  private ticketWidth = 0;

  constructor(
    lanes: number,
    private readonly now: () => number = Date.now,
    /** When the Run started, on the same clock, which the summary counts from too. */
    startedAt: number = now(),
  ) {
    this.startedAt = startedAt;
    this.lanes = Array.from({ length: lanes }, () => undefined);
  }

  took(ticket: number): void {
    const lane: Lane = { ticket, point: "setup", since: this.now() };
    const free = this.lanes.indexOf(undefined);
    if (free === -1) this.lanes.push(lane);
    else this.lanes[free] = lane;
  }

  at(ticket: number, point: ProgressPoint): void {
    if (this.lane(ticket)?.point === point) return;
    this.replace(ticket, { ticket, point, since: this.now() });
  }

  doing(ticket: number, activity: string | undefined): void {
    const lane = this.lane(ticket);
    if (lane === undefined) return;
    if (activity === undefined) delete lane.activity;
    else lane.activity = activity;
  }

  waiting(ticket: number, holder: () => number | undefined): void {
    this.replace(ticket, { ticket, point: "waiting", since: this.now(), holder });
  }

  ended(ticket: number): void {
    this.replace(ticket, undefined);
  }

  nextLook(inMs: number | undefined): void {
    this.nextLookAt = inMs === undefined ? undefined : this.now() + inMs;
  }

  lookingNoMore(): void {
    this.looksNoMore = true;
  }

  takingNoMore(stopAsked: boolean): void {
    this.noMore ??= { stopAsked };
  }

  /**
   * The live status as it is drawn now: a blank line, then the rule, the header
   * and one row per Lane holding a Ticket as one section, each line cut to
   * `width` where it is wider, and handed through `paint`. The rule is drawn
   * across `width`, and is `---` where there is no width of a column or more.
   */
  lines(width: number | undefined, paint: Paint = PLAIN): string[] {
    const usable = terminalWidth(width);
    const now = this.now();
    const held = this.lanes.filter((lane) => lane !== undefined);
    for (const { ticket } of held) {
      this.ticketWidth = Math.max(this.ticketWidth, `#${ticket}`.length);
    }
    return [
      "",
      paint(rule(usable), "dim"),
      fitted(this.header(held.length, now), usable, paint),
      ...held.map((lane) => fitted(this.row(lane, now), usable, paint)),
    ];
  }

  /**
   * The header, with the countdown's time dim: the Run's duration changes once
   * a minute, and stays the default as the summary's header does. That the Run
   * takes no more outranks the rest, since it says what stopped the Run; a Run
   * that looks no more says there is nothing to take, with no countdown.
   */
  private header(busy: number, now: number): Stretch[] {
    const lanes = this.lanes.length;
    const head = `Running · ${busy}/${lanes} ${lanes === 1 ? "lane" : "lanes"} · ${runDuration(now - this.startedAt)}`;
    if (this.noMore !== undefined) {
      return [{ text: `${head} · ${this.noMore.stopAsked ? "stop asked, " : ""}taking no more` }];
    }
    if (this.nextLookAt !== undefined && busy < lanes) {
      return [
        { text: `${head} · nothing to take, next look in ` },
        { text: countdown(this.nextLookAt - now), colour: "dim" },
      ];
    }
    if (this.looksNoMore && busy < lanes) return [{ text: `${head} · nothing to take` }];
    return [{ text: head }];
  }

  /** A row: the point and the Ticket at the default, then the time and what the Lane is doing dim. */
  private row(lane: Lane, now: number): Stretch[] {
    const activity = lane.point === "waiting" ? landingWait(lane.holder?.()) : (lane.activity ?? "");
    const time = laneTime(now - lane.since).padStart(TIME_WIDTH);
    return [
      { text: `  ${lane.point.padEnd(POINT_WIDTH)}  ${`#${lane.ticket}`.padEnd(this.ticketWidth)}  ` },
      { text: activity === "" ? time : `${time} · ${activity}`, colour: "dim" },
    ];
  }

  private lane(ticket: number): Lane | undefined {
    return this.lanes.find((lane) => lane?.ticket === ticket);
  }

  /** Put `next` in the place of the Lane holding `ticket`, where one holds it. */
  private replace(ticket: number, next: Lane | undefined): void {
    const place = this.lanes.findIndex((lane) => lane?.ticket === ticket);
    if (place !== -1) this.lanes[place] = next;
  }
}

/** What a Lane at `waiting` is doing: waiting for the Ticket in the Landing to land. */
function landingWait(holder: number | undefined): string {
  return holder === undefined ? "" : `for #${holder} to land`;
}

/**
 * How long until the next look at the Frontier, in the form the header's
 * duration is written but in whole minutes rounded up, since time still to
 * come cut down would say less than is left: `in 2m` means within two minutes.
 * No seconds, which change every redraw and no decision. Never below `0m`.
 */
export function countdown(ms: number): string {
  return runDuration(Math.max(0, Math.ceil(ms / MINUTE_MS)) * MINUTE_MS);
}

/**
 * How long a Lane has been at its point: the first unit as it is and the rest
 * two digits, in whole seconds cut down, `40s`, `2m 10s`, `12m 03s`, `1h 05m`.
 */
export function laneTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${twoDigits(minutes)}m`;
  if (minutes > 0) return `${minutes}m ${twoDigits(seconds)}s`;
  return `${seconds}s`;
}

function twoDigits(count: number): string {
  return String(count).padStart(2, "0");
}

/**
 * `line`, each stretch handed through `paint` in its colour, cut at its end
 * with `…` where it is wider than `width`, as the summary measures a row's
 * width: a wide character such as Hangul counting two. The `…` takes the colour
 * of the text it stands in for. A `#N` the cut shortens is left unlinked, in
 * the colour of the text around it, since `#1283…` may have been `#12834` and a
 * link would open another issue.
 */
function fitted(line: Stretch[], width: number | undefined, paint: Paint): string {
  const text = line.map((stretch) => stretch.text).join("");
  if (width === undefined || columns(text) <= width) return painted(line, paint);
  let kept = "";
  for (const character of text) {
    if (columns(kept + character) + columns(ELLIPSIS) > width) break;
    kept += character;
  }
  const ellipsis: Stretch = { text: ELLIPSIS, colour: colourAt(line, kept.length) };
  const cut = /#\d*$/.exec(kept);
  if (cut === null || !/\d/.test(text.charAt(kept.length))) {
    return painted(joined([...slice(line, 0, kept.length), ellipsis]), paint);
  }
  return [
    painted(slice(line, 0, cut.index), paint),
    painted(joined([...slice(line, cut.index, kept.length), ellipsis]), paint, false),
  ].join("");
}

/** `line`'s stretches each handed through `paint`, its numbers linked unless `linked` is false. */
function painted(line: Stretch[], paint: Paint, linked = true): string {
  return line.map(({ text, colour }) => paint(text, colour, linked)).join("");
}

/** `line` with each run of stretches in one colour made one stretch. */
function joined(line: Stretch[]): Stretch[] {
  const runs: Stretch[] = [];
  for (const stretch of line) {
    const last = runs.at(-1);
    if (last !== undefined && last.colour === stretch.colour) last.text += stretch.text;
    else runs.push({ ...stretch });
  }
  return runs;
}

/** The part of `line` from index `start` of its text up to `end`, each stretch keeping its colour. */
function slice(line: Stretch[], start: number, end: number): Stretch[] {
  const sliced: Stretch[] = [];
  let at = 0;
  for (const stretch of line) {
    const from = Math.max(start - at, 0);
    const to = Math.min(end - at, stretch.text.length);
    if (from < to) sliced.push({ ...stretch, text: stretch.text.slice(from, to) });
    at += stretch.text.length;
  }
  return sliced;
}

/** The colour of the stretch holding index `at` of `line`'s text. */
function colourAt(line: Stretch[], at: number): Colour | undefined {
  let end = 0;
  for (const stretch of line) {
    end += stretch.text.length;
    if (at < end) return stretch.colour;
  }
  return line.at(-1)?.colour;
}

/**
 * The argument each listed tool is shown by, as the CLI names its input field,
 * and whether it is a path, shown relative to the worktree where it is inside it.
 */
const SHOWN_ARGUMENT: Partial<Record<string, { field: string; path?: true }>> = {
  Bash: { field: "command" },
  Read: { field: "file_path", path: true },
  Edit: { field: "file_path", path: true },
  Write: { field: "file_path", path: true },
  Grep: { field: "pattern" },
  Glob: { field: "pattern" },
  Agent: { field: "description" },
  Skill: { field: "skill" },
};

/**
 * What a Stage's tool call shows as in the live status: the tool's name and its
 * main argument in parentheses, on one line, as Claude Code writes a call, but
 * under the tool's own name. A path inside the worktree is shown relative to
 * it, any other as it is. A tool the table does not list, or a listed one whose
 * input lacks the field, shows by its name alone, which is all a tool the CLI
 * renames costs. So does an argument that is empty once folded.
 */
export function describeToolCall({ name, input }: ToolCall, worktree: string): string {
  const shown = SHOWN_ARGUMENT[name];
  const value =
    shown === undefined || typeof input !== "object" || input === null
      ? undefined
      : (input as Record<string, unknown>)[shown.field];
  if (shown === undefined || typeof value !== "string") return name;
  const argument = oneLine(shown.path === true ? shownPath(value, worktree) : value);
  return argument === "" ? name : `${name}(${argument})`;
}

/** `path` relative to `worktree` where it is inside it, and as it is anywhere else. */
function shownPath(path: string, worktree: string): string {
  if (!isAbsolute(path)) return path;
  const inside = relative(worktree, path);
  if (inside === "") return ".";
  return inside.startsWith("..") || isAbsolute(inside) ? path : inside;
}

/**
 * `text` on one line: each line break, and the space around it, folded into one
 * space, and every other control character a space too, so a call can neither
 * break the live status across lines nor send the terminal an escape code.
 */
function oneLine(text: string): string {
  return text
    .replace(/\s*[\r\n]+\s*/g, " ")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    .trim();
}

/** Where the live status is drawn: a terminal, as standard output is one. */
export interface Screen {
  /** Write `text` as it is, in one write. */
  write(text: string): void;
  /** How many columns wide the terminal is now, where it says. */
  columns(): number | undefined;
  /**
   * Call `resized` each time the terminal changes size, until the returned
   * function is called. A screen that cannot say is redrawn every second only.
   */
  onResize?(resized: () => void): () => void;
}

/**
 * Call `tick` every `ms` until the returned function is called. The real one
 * holds no process open, so a Run whose summary is printed exits however its
 * redraws were left.
 */
export type Repeat = (ms: number, tick: () => void) => () => void;

export const repeat: Repeat = (ms, tick) => {
  const handle = setInterval(tick, ms);
  handle.unref();
  return () => clearInterval(handle);
};

/** How often the live status is drawn again. */
export const REDRAW_MS = 1000;

/**
 * Call `done` once, `ms` from now, unless the returned function is called
 * first. The real one holds no process open, as {@link repeat} does not.
 */
export type Delay = (ms: number, done: () => void) => () => void;

export const delay: Delay = (ms, done) => {
  const handle = setTimeout(done, ms);
  handle.unref();
  return () => clearTimeout(handle);
};

/**
 * How long a resize has to go without another before the live status is drawn
 * again: twice the longest gap measured between the notices of one slow drag
 * in VS Code's terminal, so a drag is redrawn once, at its end, rather than at
 * each width it passes through.
 */
export const RESIZE_SETTLE_MS = 500;

/** A variable's value as a whole number, where it is one. */
function wholeNumber(value: string | undefined): number | undefined {
  return value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;
}

/** Whether `value` is set to something, which an empty value is not. */
function nonEmpty(value: string | undefined): boolean {
  return value !== undefined && value !== "";
}

/** The `TERM_PROGRAM` of the terminals that fold, on every platform they run on. */
const FOLDING_PROGRAMS = new Set(["iTerm.app", "WezTerm", "ghostty"]);

/**
 * Whether the environment names a terminal that folds its lines onto the rows
 * below when it is narrowed, by the variable that terminal sets in the shell
 * it starts. Only the terminals each checked to fold are named; any other, one
 * reached over ssh included, is taken to cut its lines instead, as xterm and
 * the Linux console do, where counting folded rows would erase the Run's lines
 * above. `TERM` says nothing of this, and is not read.
 */
export function foldsOnResize(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
): boolean {
  const program = env["TERM_PROGRAM"];
  return (
    nonEmpty(env["TMUX"]) ||
    nonEmpty(env["STY"]) ||
    // VS Code's terminal folds on only some Windows builds.
    (program === "vscode" && platform !== "win32") ||
    nonEmpty(env["WT_SESSION"]) ||
    (program !== undefined && FOLDING_PROGRAMS.has(program)) ||
    // VTE 0.36 began folding.
    (wholeNumber(env["VTE_VERSION"]) ?? 0) >= 3600 ||
    nonEmpty(env["KITTY_WINDOW_ID"]) ||
    nonEmpty(env["ALACRITTY_WINDOW_ID"]) ||
    // Konsole 21.04 began folding by default.
    (wholeNumber(env["KONSOLE_VERSION"]) ?? 0) >= 210400
  );
}

/** An OSC 8 link's opening or closing half, which takes no column. */
const LINK_HALF = /\x1b\]8;;[^\x1b]*\x1b\\/g;

/**
 * How many rows `line` takes in a terminal `width` columns wide that folds it:
 * its text without its colour and link codes laid out a character at a time,
 * a wide character taking two columns and starting the next row where it does
 * not fit at the end of one, and at least one row.
 */
export function foldedRows(line: string, width: number): number {
  let rows = 1;
  let column = 0;
  for (const character of withoutColour(line).replace(LINK_HALF, "")) {
    const taken = characterColumns(character);
    if (column > 0 && column + taken > width) {
      rows += 1;
      column = 0;
    }
    column += taken;
  }
  return rows;
}

/** How the live status is redrawn, and how the terminal it is drawn on behaves. */
export interface LiveScreenOptions {
  /** How it is redrawn every second: the real clock, unless a test moves it. */
  every?: Repeat | undefined;
  /** How it waits for a resize to settle: the real clock, unless a test moves it. */
  after?: Delay | undefined;
  /**
   * Whether the terminal folds a line onto the rows below when it is narrowed
   * ({@link foldsOnResize}), so an erase counts the rows each line now takes.
   */
  folds?: boolean | undefined;
}

/**
 * The live status on a terminal: every line of the Run printed above it, the
 * status drawn again below them every second and once a resize of the terminal
 * settles, and, when the Run ends with its summary, the summary printed where
 * it stood.
 *
 * A resize settles {@link RESIZE_SETTLE_MS} after its last notice. Until then
 * the status is not redrawn: the terminal tells of a resize only once its
 * screen has taken it, and may have moved on to another width before the
 * redraw reaches it, so rows counted at any width but the last could erase the
 * Run's lines above. A line printed, or the summary, before it settles erases
 * one row per line, which can fall short but never erases too much.
 *
 * Each draw goes out in one write, the old status erased and the new one drawn
 * after whatever line goes above it, and leaves the cursor at the start of the
 * line below the status, never hidden: a Run killed between two draws leaves
 * the shell's prompt below its last row.
 */
export class LiveScreen {
  /** The lines the status took when it was last drawn, as they were written. */
  private drawn: string[] = [];
  private stopTicking: (() => void) | undefined;
  private stopListening: (() => void) | undefined;
  /** Stops the wait for a resize to settle, while the terminal has not settled. */
  private stopSettling: (() => void) | undefined;
  /** Whether the summary has taken the status's place, after which it is never drawn again. */
  private ended = false;
  private readonly folds: boolean;
  /** How it waits for a resize to settle. */
  private readonly after: Delay;

  constructor(
    private readonly screen: Screen,
    private readonly status: LiveStatus,
    private readonly paint: Paint,
    { every = repeat, after = delay, folds = false }: LiveScreenOptions = {},
  ) {
    this.folds = folds;
    this.after = after;
    this.stopTicking = every(REDRAW_MS, () => this.redraw());
    this.stopListening = screen.onResize?.(() => this.resized());
  }

  /**
   * Print one of the Run's lines above the status, and draw the status below
   * it. A line printed after the summary, such as a Stop that arrived while the
   * lock was being released, goes below the summary with no status after it.
   */
  print(line: string): void {
    if (this.ended) {
      this.screen.write(`${line}\n`);
      return;
    }
    this.screen.write(`${this.erase()}${line}\n${this.draw()}`);
  }

  /**
   * Draw the status again where it stands, unless the redraws have stopped or
   * a resize has not settled.
   */
  redraw(): void {
    if (this.stopTicking === undefined || this.settling) return;
    this.screen.write(`${this.erase()}${this.draw()}`);
  }

  /** Stop the redraws, and print `summary` where the status stood. */
  end(summary: string): void {
    // Taken before the redraws stop, which ends the wait for a resize to settle.
    const erase = this.erase();
    this.stop();
    this.screen.write(`${erase}${summary}\n`);
    this.drawn = [];
    this.ended = true;
  }

  /** Stop the redraws, and leave the status on the screen as it was last drawn. */
  stop(): void {
    this.stopTicking?.();
    this.stopTicking = undefined;
    this.stopListening?.();
    this.stopListening = undefined;
    this.stopSettling?.();
    this.stopSettling = undefined;
  }

  /** Whether the terminal has resized and not yet gone {@link RESIZE_SETTLE_MS} without another resize. */
  private get settling(): boolean {
    return this.stopSettling !== undefined;
  }

  /** The terminal resized: wait for it to settle again, from now, and redraw once it has. */
  private resized(): void {
    this.stopSettling?.();
    this.stopSettling = this.after(RESIZE_SETTLE_MS, () => {
      this.stopSettling = undefined;
      this.redraw();
    });
  }

  /**
   * Up to the status's first line, and everything from there down cleared. In
   * a terminal that folds and has settled, that is as many rows as the lines
   * last drawn take at its width now, which a narrowing makes more than the
   * lines; in any other, one that gives no width, or one whose resize has not
   * settled, one row per line.
   */
  private erase(): string {
    if (this.drawn.length === 0) return "";
    const width = terminalWidth(this.screen.columns());
    const rows =
      !this.folds || width === undefined || this.settling
        ? this.drawn.length
        : this.drawn.reduce((sum, line) => sum + foldedRows(line, width), 0);
    return `\r\x1b[${rows}A\x1b[J`;
  }

  private draw(): string {
    this.drawn = this.status.lines(this.screen.columns(), this.paint);
    return `${this.drawn.join("\n")}\n`;
  }
}
