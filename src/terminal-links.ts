/**
 * Ticket and pull request numbers a human can open from the terminal.
 *
 * A Run whose standard output is a terminal hands it each `#N` as an OSC 8
 * hyperlink to that issue on the Target. GitHub redirects an issue URL to the
 * pull request when the number is one, so one URL serves every number. The
 * visible text stays `#N`, so a terminal that ignores OSC 8, as ECMA-48 asks,
 * shows what it would show without it. Anywhere else, the log file an Operator
 * reads line by line included, nothing is linked. A number inside backticks is
 * never linked, since it is part of what the Run quotes.
 */

/**
 * A `#N` to link: not straight after a letter, a digit or a `/`, which is
 * another repository's number (`owner/repo#12`) or no number at all. A number
 * a cut to the terminal's width shortens looks whole here, so the cut leaves
 * that one out itself, being the only writer that knows where it cut.
 */
const LINKABLE_NUMBER = /(?<![\p{L}\p{N}/])#(\d+)(?!\d)/gu;

/** OSC 8's opening and closing halves, each ended by the string terminator. */
const OSC8 = "\x1b]8;;";
const ST = "\x1b\\";

/**
 * `line` with every `#N` in it a link to `https://github.com/<repository>/issues/N`,
 * or `line` as it is where GitHub could not name the Target's repository.
 */
export function linkNumbers(line: string, repository: string | undefined): string {
  if (repository === undefined) return line;
  let linked = "";
  let from = 0;
  for (const quote of line.matchAll(QUOTED)) {
    linked += linkOutside(line.slice(from, quote.index), repository) + quote[0];
    from = quote.index + quote[0].length;
  }
  return linked + linkOutside(line.slice(from), repository);
}

function linkOutside(text: string, repository: string): string {
  return text.replace(
    LINKABLE_NUMBER,
    (number, digits: string) =>
      `${OSC8}https://github.com/${repository}/issues/${digits}${ST}${number}${OSC8}${ST}`,
  );
}

/**
 * Text quoted in backticks, such as a command the Run quotes, whose `#N` is
 * part of what the command was given (`(#221)` in a commit title, `Closes #215`
 * in a message) and no Ticket the Run points at. A quote opened by a run of
 * backticks ends at the next run of as many on its line, as a Markdown code
 * span does, so a command fenced by two quotes the one backtick it holds. One
 * with no such run after it quotes the rest of its line, as a cut leaves a
 * quote open.
 */
const QUOTED = /(`+)(?:[^\n]*?(?<!`)\1(?!`)|[^\n]*)/g;
