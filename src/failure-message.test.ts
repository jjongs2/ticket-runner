import { describe, expect, it } from "vitest";
import { throwOnFailure } from "./adapters/exec.js";
import {
  codeSpan,
  commandFailure,
  endSentence,
  printEachOutputOnce,
  splitMessage,
  unreadableAnswer,
} from "./failure-message.js";
import { OutsideFault } from "./outside-fault.js";
import { execution } from "./testing/executions.js";

/** The output of the `git pull` #288's Hand-off failed on, as SSH printed it. */
const SSH_OUTPUT = [
  "git@github.com: Permission denied (publickey).",
  "fatal: Could not read from remote repository.",
  "",
  "Please make sure you have the correct access rights",
  "and the repository exists.",
].join("\n");

/**
 * The message `throwOnFailure` builds for a `gh api` call that opens a pull
 * request and fails: the body is an argument with newlines in it, one of them
 * ending as a failed command's line does.
 */
function failedPullRequest(): string {
  const args = [
    "api",
    "--method",
    "POST",
    "repos/{owner}/{repo}/pulls",
    "-f",
    "base=main",
    "-f",
    "head=agent/5-x",
    "-f",
    "title=feat: x",
    "-f",
    "body=Closes #5\n\nWhat it does.\n\n- ❓ CLI works — No browser: `npx playwright install` exited 1\n",
    "-F",
    "draft=false",
  ];
  const result = { exitCode: 1, stdout: "", stderr: GH_OUTPUT_TWO_LINES, output: GH_OUTPUT_TWO_LINES, timedOut: false };
  try {
    throwOnFailure("gh", args, result);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("throwOnFailure did not throw");
}

/** What `gh` printed for it, on two lines, so its one line is the command. */
const GH_OUTPUT_TWO_LINES = "HTTP 502: Bad Gateway (https://api.github.com/repos/o/r/pulls)\nretry later";

/** The one line it is shown as: the command, with the body by its first line. */
const PR_FAILED =
  "`gh api --method POST repos/{owner}/{repo}/pulls -f base=main -f head=agent/5-x " +
  "-f title=feat: x -f body=Closes #5 … -F draft=false` exited 1";

const PULL = "`git pull --ff-only origin main` exited 1";
const PUSH = "`git push -u origin agent/288-count-a-zombie-as-gone-in-the-tests` exited 128";

/** The error `throwOnFailure` throws for `command` and `args` failing with `stdout` and `stderr`. */
function failure(command: string, args: string[], stdout: string, stderr: string): Error {
  try {
    throwOnFailure(command, args, execution({ exitCode: 1, stdout, stderr }));
  } catch (error) {
    return error as Error;
  }
  throw new Error("throwOnFailure did not throw");
}

const MERGE_ARGS = [
  "api",
  "--method",
  "PUT",
  "repos/{owner}/{repo}/pulls/221/merge",
  "-f",
  "merge_method=squash",
  "-f",
  "commit_title=feat: x (#221)",
  "-f",
  "commit_message=Closes #215\n\nWhat it does.",
];
const MERGE_BODY =
  '{"message":"Merge already in progress","documentation_url":"https://docs.github.com/rest/pulls/pulls#merge-a-pull-request","status":"405"}';
const MERGE_SHOWN =
  "`gh api --method PUT repos/{owner}/{repo}/pulls/221/merge -f merge_method=squash -f commit_title=feat: x (#221) -f commit_message=Closes #215 …` exited 1";

const REJECTED = ["From https://github.com/acme/repo", " ! [rejected]        main       -> main  (non-fast-forward)"].join("\n");

describe("a failed command's one line", () => {
  it("is the one line standard error holds, for a merge GitHub is still working through", () => {
    const error = failure("gh", MERGE_ARGS, MERGE_BODY, "gh: Merge already in progress (HTTP 405)\n");

    expect(error).toBeInstanceOf(OutsideFault);
    expect((error as OutsideFault).line).toBe("gh: Merge already in progress (HTTP 405)");
    expect(splitMessage(error.message)).toEqual({
      line: "gh: Merge already in progress (HTTP 405)",
      evidence: `${MERGE_SHOWN}\n${MERGE_BODY}\ngh: Merge already in progress (HTTP 405)`,
      output: `${MERGE_BODY}\ngh: Merge already in progress (HTTP 405)`,
      said: true,
    });
  });

  it("is the one line standard error holds, for an answer gh could not read", () => {
    const error = failure("gh", ["api", "--method", "POST", "repos/{owner}/{repo}/pulls"], "", "unexpected end of JSON input");

    expect((error as OutsideFault).line).toBe("unexpected end of JSON input");
    expect(splitMessage(error.message).line).toBe("unexpected end of JSON input");
  });

  it("is the command and how it exited where SSH printed four lines", () => {
    const error = failure("git", ["pull", "--ff-only", "origin", "main"], "", SSH_OUTPUT);

    expect((error as OutsideFault).line).toBe(PULL);
    expect(splitMessage(error.message)).toEqual({
      line: PULL,
      evidence: SSH_OUTPUT,
      output: SSH_OUTPUT,
      said: false,
    });
  });

  it("is the command and how it exited where a fetch printed where from and what it rejected", () => {
    const error = failure("git", ["fetch", "origin", "main:main"], "", REJECTED);

    expect(error).not.toBeInstanceOf(OutsideFault);
    expect(splitMessage(error.message)).toMatchObject({
      line: "`git fetch origin main:main` exited 1",
      evidence: REJECTED.trim(),
    });
  });

  it("picks no line from several, and none from standard output", () => {
    expect(commandFailure("git push", 1, { stderr: "", output: "a line on stdout\n" }).line).toBe(
      "`git push` exited 1",
    );
    expect(commandFailure("git push", 1, { stderr: "\n  \n", output: "" })).toEqual({
      line: "`git push` exited 1",
      message: "`git push` exited 1",
    });
  });

  it("is trimmed, blank lines around it ignored", () => {
    expect(commandFailure("gh x", 1, { stderr: "\n  gh: Bad Gateway (HTTP 502)  \r\n\n", output: "x" }).line).toBe(
      "gh: Bad Gateway (HTTP 502)",
    );
  });

  it("is the parse error of a gh call that exited 0 with no complete JSON, the command its evidence", () => {
    const { line, message } = unreadableAnswer("gh api user", "Unexpected end of JSON input");

    expect(line).toBe("Unexpected end of JSON input");
    expect(splitMessage(message)).toEqual({
      line,
      evidence: "`gh api user` answered with a response that is not complete JSON",
      output: "",
      said: true,
    });
  });
});

describe("splitMessage", () => {
  it("gives the command and how it exited as the line, and the rest as the evidence", () => {
    expect(splitMessage(`${PULL}\n${SSH_OUTPUT}`)).toEqual({
      line: PULL,
      evidence: SSH_OUTPUT,
      output: SSH_OUTPUT,
      said: false,
    });
  });

  it("gives a one-line message no evidence", () => {
    expect(splitMessage("gh: connection reset")).toEqual({
      line: "gh: connection reset",
      evidence: "",
      output: "",
      said: false,
    });
  });

  it("gives a command with an argument of several lines one line, and only its output", () => {
    expect(splitMessage(failedPullRequest())).toMatchObject({
      line: PR_FAILED,
      evidence: GH_OUTPUT_TWO_LINES,
    });
  });

  it("takes a later line that says how a command exited as no part of a one-line message", () => {
    const message = `${PULL}\n\`npm test\` exited 1`;
    expect(splitMessage(message)).toMatchObject({ line: PULL, output: "`npm test` exited 1" });
  });

  it("drops the carriage return SSH ends its lines with from the line", () => {
    expect(splitMessage(`${PULL}\r\n${SSH_OUTPUT}`).line).toBe(PULL);
  });
});

describe("codeSpan", () => {
  it("fences a line with one backtick", () => {
    expect(codeSpan("git@github.com: Permission denied (publickey).")).toBe(
      "`git@github.com: Permission denied (publickey).`",
    );
  });

  it("fences a line by one backtick more than its longest run of them", () => {
    expect(codeSpan("flag `--x` in ``y")).toBe("```flag `--x` in ``y```");
  });

  it("pads a line that starts or ends with a backtick, so the fence stays whole", () => {
    expect(codeSpan("unknown flag `--x`")).toBe("`` unknown flag `--x` ``");
  });
});

/** The output of a `gh api` merge GitHub would not take, as the exec adapter joins it. */
const NOT_MERGEABLE = [
  '{"message":"Pull Request is not mergeable","status":"405"}',
  "gh: Pull Request is not mergeable (HTTP 405)",
].join("\n");

describe("printEachOutputOnce", () => {
  /** What reaches `print`: each line, and its evidence beneath it where there is any. */
  function logged(): { printed: string[]; log: (text: string) => void } {
    const printed: string[] = [];
    const log = printEachOutputOnce((line, evidence) =>
      printed.push(evidence === "" ? line : `${line}\n${evidence}`),
    );
    return { printed, log };
  }

  it("prints a failure's output in full the first time, and says it is the same after", () => {
    const { printed, log } = logged();

    log(`#288 could not push: ${PUSH}\n${SSH_OUTPUT}`);
    log(`#288 could not open a draft pull request: ${PUSH}\n${SSH_OUTPUT}`);
    log(`#288 verified · 6 met`);
    log(`#288 handed off at rebase · ${PULL}\n${SSH_OUTPUT}`);
    log(`#290 could not push: ${PUSH}\n${SSH_OUTPUT}`);

    expect(printed).toEqual([
      `#288 could not push: ${PUSH}\n${SSH_OUTPUT}`,
      `#288 could not open a draft pull request: ${PUSH} · the same output as above`,
      "#288 verified · 6 met",
      `#288 handed off at rebase · ${PULL} · the same output as above`,
      `#290 could not push: ${PUSH} · the same output as above`,
    ]);
  });

  it("prints a different output in full", () => {
    const { printed, log } = logged();

    log(`#288 handed off at rebase · ${PULL}\n${SSH_OUTPUT}`);
    log(`#290 handed off at rebase · ${PULL}\nfatal: Not possible to fast-forward, aborting.`);

    expect(printed).toEqual([
      `#288 handed off at rebase · ${PULL}\n${SSH_OUTPUT}`,
      `#290 handed off at rebase · ${PULL}\nfatal: Not possible to fast-forward, aborting.`,
    ]);
  });

  it("hands each event's line and its evidence to print apart", () => {
    const calls: [string, string][] = [];
    const log = printEachOutputOnce((line, evidence) => calls.push([line, evidence]));
    const merge = "`gh api --method PUT repos/{owner}/{repo}/pulls/9/merge` exited 1";

    log(`#5 handed off at merge · gh: Pull Request is not mergeable (HTTP 405)\n${merge}\n${NOT_MERGEABLE}`);
    log("#5 verified · 6 met");

    expect(calls).toEqual([
      ["#5 handed off at merge · gh: Pull Request is not mergeable (HTTP 405)", `${merge}\n${NOT_MERGEABLE}`],
      ["#5 verified · 6 met", ""],
    ]);
  });

  it("compares events by the command's output, not its command", () => {
    const { printed, log } = logged();
    const merge = "`gh api --method PUT repos/{owner}/{repo}/pulls/9/merge` exited 1";
    const draft = "`gh pr ready 9 --undo` exited 1";
    const said = "gh: Pull Request is not mergeable (HTTP 405)";

    log(`#5 could not merge: ${said}\n${merge}\n${NOT_MERGEABLE}`);
    log(`#5 handed off at merge · ${said}\n${draft}\n${NOT_MERGEABLE}`);

    expect(printed).toEqual([
      `#5 could not merge: ${said}\n${merge}\n${NOT_MERGEABLE}`,
      `#5 handed off at merge · ${said} · the same output as above`,
    ]);
  });
});

describe("endSentence", () => {
  it("adds no second full stop to an output that ends with its own", () => {
    expect(endSentence(`${PULL}\n${SSH_OUTPUT}`)).toBe(`${PULL}\n${SSH_OUTPUT}`);
  });

  it("ends a message with no full stop with one", () => {
    expect(endSentence("gh: connection reset")).toBe("gh: connection reset.");
  });
});
