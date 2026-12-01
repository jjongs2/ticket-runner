/**
 * Lines cut to a terminal's width, the one rule the live status and the Run
 * summary share.
 *
 * Width is measured in columns, a wide character such as Hangul counting two.
 * A line wider than the terminal is cut and ends with `…`, keeping a space the
 * cut lands after, so a cut line fills the width. A `#N` a cut shortens is left
 * unlinked, since `#1283…` may have been `#12834` and a link would open another
 * issue. Where there is no width, nothing is cut.
 */

import { type Colour, type Paint, PLAIN } from "./terminal-colour.js";

/** What a line cut at the terminal's edge ends with. */
const ELLIPSIS = "…";

/**
 * A stretch of a line in one colour, the terminal's default where it has none,
 * its numbers linked unless `linked` is false.
 */
export interface Stretch {
  text: string;
  colour?: Colour | undefined;
  linked?: false;
}

/**
 * `line` handed through `paint`, cut at its end where it is wider than `width`.
 * The `…` takes the colour of the text it stands in for, and a `#N` the cut
 * shortens keeps the colour of the text around it.
 */
export function fitted(line: Stretch[], width: number | undefined, paint: Paint = PLAIN): string {
  return painted(cutAtEnd(line, width), paint);
}

/**
 * `line` handed through `paint`, fitted to `width` by cutting the stretch at
 * `index` first, as a Ticket's row cuts its title and keeps what follows it
 * whole. A line still too wide once that stretch is down to `…` alone is cut
 * at its end.
 */
export function fittedCutting(
  line: Stretch[],
  index: number,
  width: number | undefined,
  paint: Paint = PLAIN,
): string {
  if (width === undefined || columns(textOf(line)) <= width) return painted(line, paint);
  const cutting = line[index]!;
  const room = width - columns(textOf(line)) + columns(cutting.text);
  const cut = cutAtEnd([cutting], Math.max(room, columns(ELLIPSIS)));
  return fitted([...line.slice(0, index), ...cut, ...line.slice(index + 1)], width, paint);
}

/** `line`'s stretches each handed through `paint`. */
function painted(line: Stretch[], paint: Paint): string {
  return line.map(({ text, colour, linked }) => paint(text, colour, linked !== false)).join("");
}

/** How many columns a terminal gives `text`: two for a wide character such as Hangul, one for any other. */
export function columns(text: string): number {
  let width = 0;
  for (const character of text) width += characterColumns(character);
  return width;
}

/** How many columns a terminal gives one character: two where it is wide, one otherwise. */
export function characterColumns(character: string): number {
  return isWide(character.codePointAt(0) ?? 0) ? 2 : 1;
}

/** `line` cut at its end to `width` columns with `…`, or as it is where it fits. */
function cutAtEnd(line: Stretch[], width: number | undefined): Stretch[] {
  const text = textOf(line);
  if (width === undefined || columns(text) <= width) return line;
  let kept = "";
  for (const character of text) {
    if (columns(kept + character) + columns(ELLIPSIS) > width) break;
    kept += character;
  }
  const ellipsis: Stretch = { text: ELLIPSIS, colour: colourAt(line, kept.length) };
  const cut = /#\d*$/.exec(kept);
  if (cut === null || !/\d/.test(text.charAt(kept.length))) {
    return joined([...slice(line, 0, kept.length), ellipsis]);
  }
  return [
    ...joined(slice(line, 0, cut.index)),
    ...joined([...slice(line, cut.index, kept.length), ellipsis]).map(
      (stretch): Stretch => ({ ...stretch, linked: false }),
    ),
  ];
}

function textOf(line: Stretch[]): string {
  return line.map((stretch) => stretch.text).join("");
}

/** `line` with each run of stretches in one colour, linked alike, made one stretch. */
function joined(line: Stretch[]): Stretch[] {
  const runs: Stretch[] = [];
  for (const stretch of line) {
    const last = runs.at(-1);
    if (last !== undefined && last.colour === stretch.colour && last.linked === stretch.linked) {
      last.text += stretch.text;
    } else runs.push({ ...stretch });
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

/** East Asian Wide and Fullwidth code points, the ones a terminal draws two columns wide. */
const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], // Hangul Jamo initial consonants
  [0x2e80, 0x303e], // CJK radicals, Kangxi, CJK symbols and punctuation
  [0x3041, 0x33ff], // Hiragana, Katakana, Bopomofo, Hangul compatibility Jamo, CJK compatibility
  [0x3400, 0x4dbf], // CJK unified ideographs extension A
  [0x4e00, 0x9fff], // CJK unified ideographs
  [0xa000, 0xa4cf], // Yi
  [0xa960, 0xa97f], // Hangul Jamo extended A
  [0xac00, 0xd7a3], // Hangul syllables
  [0xf900, 0xfaff], // CJK compatibility ideographs
  [0xfe30, 0xfe4f], // CJK compatibility forms
  [0xff00, 0xff60], // Fullwidth forms
  [0xffe0, 0xffe6], // Fullwidth signs
  [0x1f300, 0x1f64f], // Pictographs and emoticons
  [0x1f680, 0x1f6ff], // Transport and map symbols
  [0x1f900, 0x1f9ff], // Supplemental pictographs
  [0x20000, 0x3fffd], // CJK unified ideographs extensions B onwards
];

function isWide(codePoint: number): boolean {
  return WIDE_RANGES.some(([low, high]) => codePoint >= low && codePoint <= high);
}
