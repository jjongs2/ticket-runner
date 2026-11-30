/**
 * The words the glossary once listed and no longer does, found where a text
 * still capitalises one mid-sentence, and every bare `PR` that prose should have
 * called a pull request.
 *
 * A dropped word is an ordinary word, so it is lowercase wherever English
 * would write any word in lowercase. A word that opens a sentence, a line or a
 * label keeps its capital, so only a word following a lowercase letter, a digit,
 * a comma, a semicolon or a closing parenthesis and a space is read as
 * mid-sentence: a check that cannot tell a
 * heading from prose would refuse the one and miss nothing in the other.
 */

/** What a word follows to stand mid-sentence, as the comment above reads it. */
const MID_SENTENCE = "(?<=[a-z0-9,;)] )";

const DROPPED = midSentence(
  "Executions?|Candidates?|Claims?|Base branch(?:es)?|Credentials?|Spend|Run Locks?|Stage Marks?|Session [Mm]arks?|Target Readiness|Progress|Guards?|Verify|Conflict|Verdicts?|Fix [Bb]udgets?|States?|Versions?",
);

/** A bare `PR` that is neither a `PR #<n>` reference nor the set phrase release PR. */
const PR = /(?<!release )\bPRs?\b(?! #)/g;

/** A pattern for any of `words`, an alternation, standing mid-sentence as a whole word. */
export function midSentence(words: string): RegExp {
  return new RegExp(`${MID_SENTENCE}(?:${words})\\b`, "g");
}

/** Each match of `pattern` in `text`, a {@link midSentence} one, with the line it is on. */
export function midSentenceWords(text: string, pattern: RegExp): string[] {
  return text
    .split("\n")
    .flatMap((line) => [...line.matchAll(pattern)].map((match) => `${match[0]}: ${line.trim()}`));
}

/** Each mid-sentence capitalised dropped word in `text`, with the line it is on. */
export function capitalisedDroppedWords(text: string): string[] {
  return midSentenceWords(text, DROPPED);
}

/** Each bare `PR` in `text` that prose should call a pull request, with the line it is on. */
export function bareAcronymPRs(text: string): string[] {
  return text
    .split("\n")
    .flatMap((line) => [...line.matchAll(PR)].map((match) => `${match[0]}: ${line.trim()}`));
}
