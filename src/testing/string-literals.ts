/**
 * The string literals of a TypeScript source, as a test that reads what a
 * module may print finds them: quoted strings and template literals, with
 * comments and regular expression literals skipped.
 *
 * A template's `${…}` reads as the lowercase word `x`, a word in the middle of
 * the sentence it stands in, so `the ${stage} Stage` still shows its `Stage`
 * mid-sentence; the literals inside the expression are read too. This is a
 * scanner, not a parser: a `/` opens a regular expression where an operand is
 * expected, after an operator, an opening bracket or a keyword such as
 * `return`, and divides anywhere else, which is how this repository's code
 * reads.
 */

/** One literal: its text, escapes read, and the line it starts on. */
export interface Literal {
  text: string;
  line: number;
}

/** What may stand before a `/` that opens a regular expression. */
const BEFORE_REGEX = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);
const KEYWORDS_BEFORE_REGEX = new Set(["return", "typeof", "case", "of", "in", "delete", "void", "throw", "new", "else", "do", "yield", "await"]);

/** The word an interpolation reads as. */
export const INTERPOLATION = "x";

export function stringLiterals(source: string): Literal[] {
  const found: Literal[] = [];
  const lineAt = (index: number): number => source.slice(0, index).split("\n").length;

  /** The escape at `at`, a backslash, read: its text and the index after it. */
  const escape = (at: number): [string, number] => {
    const next = source.charAt(at + 1);
    const read: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0" };
    if (next === "\n") return ["", at + 2];
    return [read[next] ?? next, at + 2];
  };

  const quoted = (from: number): number => {
    const quote = source.charAt(from);
    let text = "";
    let at = from + 1;
    while (at < source.length && source.charAt(at) !== quote) {
      if (source.charAt(at) === "\\") {
        const [char, after] = escape(at);
        text += char;
        at = after;
      } else {
        text += source.charAt(at);
        at += 1;
      }
    }
    found.push({ text, line: lineAt(from) });
    return at + 1;
  };

  const template = (from: number): number => {
    let text = "";
    let at = from + 1;
    while (at < source.length && source.charAt(at) !== "`") {
      if (source.charAt(at) === "\\") {
        const [char, after] = escape(at);
        text += char;
        at = after;
      } else if (source.startsWith("${", at)) {
        text += INTERPOLATION;
        at = code(at + 2, true);
      } else {
        text += source.charAt(at);
        at += 1;
      }
    }
    found.push({ text, line: lineAt(from) });
    return at + 1;
  };

  const regex = (from: number): number => {
    let at = from + 1;
    let inClass = false;
    while (at < source.length) {
      const char = source.charAt(at);
      if (char === "\\") at += 2;
      else {
        if (char === "[") inClass = true;
        else if (char === "]") inClass = false;
        else if (char === "/" && !inClass) break;
        at += 1;
      }
    }
    at += 1;
    while (/[a-z]/.test(source.charAt(at))) at += 1;
    return at;
  };

  /** Code from `from`, up to the `}` that closes an interpolation when `inner`. */
  function code(from: number, inner: boolean): number {
    let at = from;
    let depth = 0;
    let previous = "";
    while (at < source.length) {
      const char = source.charAt(at);
      if (/\s/.test(char)) {
        at += 1;
      } else if (source.startsWith("//", at)) {
        const end = source.indexOf("\n", at);
        at = end === -1 ? source.length : end;
      } else if (source.startsWith("/*", at)) {
        const end = source.indexOf("*/", at + 2);
        at = end === -1 ? source.length : end + 2;
      } else if (char === '"' || char === "'") {
        at = quoted(at);
        previous = "literal";
      } else if (char === "`") {
        at = template(at);
        previous = "literal";
      } else if (char === "/") {
        if (previous === "" || BEFORE_REGEX.has(previous) || KEYWORDS_BEFORE_REGEX.has(previous)) {
          at = regex(at);
          previous = "literal";
        } else {
          at += 1;
          previous = "/";
        }
      } else if (/[A-Za-z0-9_$]/.test(char)) {
        const word = /^[A-Za-z0-9_$]+/.exec(source.slice(at))?.[0] ?? char;
        at += word.length;
        previous = word;
      } else {
        if (char === "{") depth += 1;
        if (char === "}") {
          if (inner && depth === 0) return at + 1;
          depth -= 1;
        }
        at += 1;
        previous = char;
      }
    }
    return at;
  }

  code(0, false);
  return found;
}
