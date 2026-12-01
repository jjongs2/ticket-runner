/**
 * An error message as the pipeline shows it.
 *
 * A failure the pipeline did not expect reaches it as an error whose message
 * is its one line, on its first line, and then its evidence: the command and
 * how it exited, and whatever the command printed. {@link commandFailure}
 * builds it so, for `throwOnFailure` in `adapters/exec.ts`, giving an argument
 * with a newline in it by its first line alone. Wherever one line is expected
 * — a hand-off's `Failure:` line, a draft pull request's opening, a Run
 * summary's row, a console log line — the first line goes, and the evidence
 * goes where the whole of it can be read.
 *
 * The command is quoted as a code span fenced by one backtick more than any run
 * of them it holds, so a commit title with a backtick in it ends no quote early.
 *
 * The one line says why where the command said it in one line: standard error
 * holding exactly one line that is not blank. Anywhere else it is the command
 * and how it exited, and the command is then not repeated in the evidence. No
 * line is picked from several: a rule that picked one would name the wrong
 * cause on an output nobody has seen yet, and the output is never dropped.
 */

/** How a failed command says it ended, after the command quoted in backticks. */
const ENDINGS = "exited -?\\d+|answered with a response that is not complete JSON";

/** A line that is a command quoted in backticks and how it ended, and nothing else. */
const COMMAND_LINE = new RegExp(`^\`.+\` (?:${ENDINGS})$`);

/** A line that holds a command quoted in backticks and how it ended. */
const NAMES_COMMAND = new RegExp(`\`[^\\n]*\` (?:${ENDINGS})`);

/** A failed command's one line, and the message its error carries. */
export interface CommandFailure {
  /** Standard error's one line, or the command and how it exited. */
  line: string;
  /** The one line, then the evidence. */
  message: string;
}

/**
 * A command that exited non-zero, as the pipeline shows it.
 *
 * `shown` is the command on one line; `stderr` decides the one line and
 * `output`, both streams as they came, is the evidence.
 */
export function commandFailure(
  shown: string,
  exitCode: number,
  { stderr, output }: { stderr: string; output: string },
): CommandFailure {
  const exited = `${codeSpan(shown)} exited ${exitCode}`;
  const said = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const line = said.length === 1 ? said[0]! : exited;
  const evidence = [line === exited ? "" : exited, output.trim()].filter((part) => part !== "");
  return { line, message: [line, ...evidence].join("\n") };
}

/**
 * A `gh` call that exited 0 with an answer that is not the complete JSON its
 * caller reads: the parse error is its one line, and the command its evidence.
 */
export function unreadableAnswer(shown: string, parseError: string): CommandFailure {
  const line = parseError.trim();
  return {
    line,
    message: `${line}\n${codeSpan(shown)} answered with a response that is not complete JSON`,
  };
}

/** A message's one line, and the evidence that followed it. */
export interface SplitMessage {
  /** The first line that says anything. */
  line: string;
  /** Everything after it, trimmed; empty when the message is one line. */
  evidence: string;
  /**
   * What the command printed: the evidence without the command and how it
   * exited, where the one line is not already that. What two events are
   * compared by, whichever command each ran.
   */
  output: string;
  /**
   * Whether the line is what a failed command said, rather than the command
   * itself or the pipeline's own words: GitHub shows such a line as a code
   * span, so nothing in it renders as Markdown or links.
   */
  said: boolean;
}

export function splitMessage(message: string): SplitMessage {
  const lines = message.split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first === -1) return { line: "", evidence: "", output: "", said: false };
  const line = lines[first]!.trim();
  const evidence = lines
    .slice(first + 1)
    .join("\n")
    .trim();
  const [command = "", ...rest] = evidence.split("\n");
  if (NAMES_COMMAND.test(line) || !COMMAND_LINE.test(command.trim())) {
    return { line, evidence, output: evidence, said: false };
  }
  return { line, evidence, output: rest.join("\n").trim(), said: true };
}

/**
 * `text` as a Markdown code span: fenced by one backtick more than its longest
 * run of them, and padded with a space where it starts or ends with one, so it
 * renders as written.
 */
export function codeSpan(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * What a log line whose output was already printed in this Run says in place
 * of printing it again.
 */
const SAME_OUTPUT = "the same output as above";

/**
 * The Run's console log, printing each failure's output once.
 *
 * One cause tends to fail several steps of a Ticket in turn — a remote that
 * refuses SSH fails the push, the draft pull request, the transcripts and the
 * pull the rebase starts with — and each event logs the same output. Printed
 * nine times it buries the lines that matter, so a line whose output this log
 * has already printed gives its one line and says the output is the same,
 * whichever command printed it. Each event reaches `print` as its line and its
 * evidence apart, empty where there is none to print.
 */
export function printEachOutputOnce(
  print: (line: string, evidence: string) => void,
): (text: string) => void {
  const printed = new Set<string>();
  return (text) => {
    const { line, evidence, output } = splitMessage(text);
    if (evidence === "") return print(text, "");
    if (output !== "" && printed.has(output)) return print(`${line} · ${SAME_OUTPUT}`, "");
    if (output !== "") printed.add(output);
    print(line, evidence);
  };
}

/**
 * A quoted message ended as a sentence, so that a sentence can follow it.
 *
 * A command's output often ends with its own full stop, and one appended after
 * it reads as a typo: "…and the repository exists.. It still names this Run".
 */
export function endSentence(message: string): string {
  const trimmed = message.trimEnd();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
