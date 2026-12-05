import type {
  Author,
  Authentication,
  Candidate,
  CiOutcome,
  CiWait,
  CreateIssue,
  CreatePullRequest,
  Issue,
  IssueComment,
  IssueRef,
  LabelSpec,
  NumberKind,
  OpenPullRequest,
  PullRequestRef,
  SquashCommit,
  Tracker,
  Visibility,
} from "../ports/tracker.js";
import { DEFAULT_CI_GRACE_MINUTES } from "../config.js";
import { type HostKind, hostKind } from "../host.js";
import { MAX_TAIL_LINES, logTail } from "../log-tail.js";
import { highestVersion } from "../version-number.js";
import { OutsideFault, isGitHubFault } from "../outside-fault.js";
import { codeSpan, unreadableAnswer } from "../failure-message.js";
import type { WorkflowState } from "../workflows.js";
import { type Execution, type RunProcess, exec, shownCommand, throwOnFailure } from "./exec.js";

export interface GhTrackerOptions {
  run?: RunProcess;
  cwd?: string;
  pollIntervalMs?: number;
  /**
   * How long "no checks yet" counts as pending after the wait starts. The
   * Target's `ciGraceMinutes`, in the unit the poll works in.
   */
  checksGraceMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /**
   * The Host the Run is on, which only draft and ready depend on. Whatever the
   * environment says unless a test says otherwise.
   */
  host?: HostKind;
}

/**
 * How long each try again of a `gh` call GitHub failed on its own side waits,
 * in turn: doubling, and about a minute in all. A gateway down for seconds
 * costs seconds, and one still down after the last is a fault of GitHub's,
 * which the caller is told as an {@link OutsideFault}.
 */
export const GITHUB_RETRY_DELAYS_MS: readonly number[] = [2_000, 4_000, 8_000, 16_000, 30_000];

/** What a call's stdout has to parse as: one JSON document, or one per line as `--jq` prints them. */
type Json = "document" | "lines";

/** How one `gh` call is run, and what of its failure the caller takes as an answer. */
interface GhOptions {
  /** A failure comes back rather than throwing, once GitHub's own faults have had their tries. */
  allowFailure?: boolean;
  /** The one failure a caller takes as an answer: it comes back instead of throwing. */
  tolerate?: RegExp;
  /** What stdout must parse as. A response that does not is GitHub's fault, and tried again. */
  json?: Json;
  /**
   * Tried once whatever fails: a write that creates something, which a second
   * try after a failure that had in fact landed would create twice.
   */
  once?: boolean;
  /**
   * Whether what the call does has already happened, as a pull request a 502
   * opened all the same has. Yes ends the tries, and the call answers with the
   * failure it last met.
   *
   * Asked after each wait, before trying again, as a glance: once, and a
   * failure to answer is a no. Asked again when GitHub refuses the call, since
   * a refusal can be GitHub declining to do twice what an earlier try did while
   * the glance between them failed. That ask is `patient`: tried again like any
   * read, and a fault of GitHub's that outlasts the tries is thrown.
   */
  landed?: (patient: boolean) => Promise<boolean>;
}

/**
 * One issue as the REST API reports it, in the fields the pipeline reads. The
 * issue list, the dependency list and a single issue all answer in this shape.
 */
interface RawIssue {
  number: number;
  title: string;
  html_url: string;
  body: string | null;
  /** `open` or `closed`. */
  state?: string;
  labels: { name: string }[];
  assignees: { login: string }[] | null;
  /** Present on pull requests only; GitHub lists them as issues too. */
  pull_request?: unknown;
  sub_issues_summary?: { total?: number };
  /** Who opened it; `null` where GitHub reports no user. */
  user?: RawUser | null;
}

/** One entry of an issue's REST comment list. */
interface RawComment {
  id?: number;
  body: string | null;
  /** Who posted it; `null` where GitHub reports no user. */
  user?: RawUser | null;
}

/** An account as REST reports one, in the fields an {@link Author} needs. */
interface RawUser {
  login?: string;
  /** `User`, `Organization` or `Bot`. */
  type?: string;
}

/** One issue GitHub records as blocking another, and whether it still does. */
interface Blocker {
  number: number;
  open: boolean;
}

/** One entry of the REST release list, in the three fields a version needs. */
interface RawRelease {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
}

/** A pull request as REST reports it, in the fields the pipeline reads. */
interface RawPullRequest {
  number: number;
  html_url: string;
  /** The GraphQL id, which a workstation's draft and ready mutations take. */
  node_id: string;
  draft: boolean;
  /** Whether it has merged, which a merge GitHub failed to answer may have. */
  merged?: boolean;
  head: { sha: string };
  /**
   * Whether GitHub can merge the pull request into its base: `false` when the
   * two conflict. GitHub works it out lazily and answers `null` until it has.
   */
  mergeable?: boolean | null;
}

/** One check run on a commit, as the REST check-runs list reports it. */
interface RawCheckRun {
  name: string;
  /** `queued`, `in_progress`, `completed` and the like; only `completed` has a conclusion. */
  status: string;
  conclusion: string | null;
  /** Where the check reports; for an Actions job, the job's own page. */
  details_url?: string | null;
  html_url?: string | null;
}

/** One commit status, as the REST combined status reports it: the latest per context. */
interface RawStatus {
  context: string;
  /** `success`, `failure`, `error` or `pending`. */
  state: string;
  target_url?: string | null;
}

/**
 * The bucket `gh pr checks` sorted a check into, which is still the vocabulary
 * a reading is made of now that the checks come from REST.
 */
type Bucket = "pass" | "fail" | "cancel" | "skipping" | "pending";

/** One check on a pull request's head commit, a check run or a commit status alike. */
interface CiCheck {
  name: string;
  bucket: Bucket;
  /** Where the check reports; an Actions job's is the only one a log is behind. */
  link?: string;
}

/**
 * One look at a pull request: its head commit's checks, or nothing when GitHub
 * would not report them, and whether GitHub has found it conflicting with its
 * base.
 */
interface CiSnapshot {
  checks: CiCheck[] | undefined;
  conflicting: boolean;
}

/**
 * What one reading of the head commit's checks settled on, before any log is
 * fetched.
 *
 * A failed reading keeps the checks themselves rather than only their names,
 * because the log fetch happens once, after the polling loop is over, and it
 * needs the links.
 */
type CiReading =
  | { state: "passed" }
  | { state: "none" }
  | { state: "conflicting" }
  | { state: "failed"; summary: string; failed: CiCheck[] };

/**
 * The GitHub-backed {@link Tracker}, spoken through the `gh` CLI so it reuses
 * the repo's own auth and conventions.
 *
 * Argument building and output parsing, plus the one piece of waiting the port
 * owns: polling a pull request's CI until it settles or the caller's timeout
 * runs out. What that outcome means is the orchestrator's decision.
 */
export class GhTracker implements Tracker {
  private readonly runProcess: RunProcess;
  private readonly cwd: string | undefined;
  private readonly pollIntervalMs: number;
  private readonly checksGraceMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly host: HostKind;

  constructor(options: GhTrackerOptions = {}) {
    this.runProcess = options.run ?? exec;
    this.cwd = options.cwd;
    this.pollIntervalMs = options.pollIntervalMs ?? 15_000;
    this.checksGraceMs = options.checksGraceMs ?? DEFAULT_CI_GRACE_MINUTES * 60_000;
    this.sleep =
      options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    this.host = options.host ?? hostKind(process.env);
  }

  /**
   * Whether `gh` can reach GitHub as somebody, which is whether REST will say
   * who the current user is.
   *
   * Not `gh auth status`: on a cloud Host it calls the proxy's placeholder
   * token invalid while every REST call a Run makes works (ADR-0008).
   *
   * The failure is the answer here, so this is the one call that does not
   * throw on one: `init` reports it as a line rather than as a crash.
   */
  async authentication(): Promise<Authentication> {
    let exitCode: number;
    try {
      ({ exitCode } = await this.gh(["api", "user", "--jq", ".login"], {
        allowFailure: true,
      }));
    } catch {
      // A failed exit comes back as an exit code, so a throw is the spawn
      // itself failing: `gh` is not on the PATH, and no login would help.
      return "not-installed";
    }
    return exitCode === 0 ? "authenticated" : "unauthenticated";
  }

  async currentUser(): Promise<string> {
    const { stdout } = await this.gh(["api", "user", "--jq", ".login"]);
    return stdout.trim();
  }

  /**
   * Whatever the Target's `HEAD` points at, read off the repository through
   * REST: `gh repo view` asks GraphQL, which a cloud Host refuses (ADR-0008).
   */
  async defaultBranch(): Promise<string> {
    const { stdout } = await this.gh(["api", "repos/{owner}/{repo}", "--jq", ".default_branch"]);
    const branch = stdout.trim();
    if (branch === "") throw new Error("gh reported no default branch for this repository");
    return branch;
  }

  /**
   * The Target's `owner/name`, read through REST like {@link defaultBranch}.
   * Every failure is no answer, because a Target this cannot name is only a
   * Target that is not the pipeline's own.
   */
  async repository(): Promise<string | undefined> {
    try {
      const { exitCode, stdout } = await this.gh(
        ["api", "repos/{owner}/{repo}", "--jq", ".full_name"],
        { allowFailure: true },
      );
      const name = stdout.trim();
      return exitCode === 0 && name !== "" ? name : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether the Target is public, read through REST like {@link repository}.
   * Every failure, and a visibility GitHub may add later, is no answer, which
   * the caller counts as public.
   */
  async visibility(): Promise<Visibility | undefined> {
    try {
      const { exitCode, stdout } = await this.gh(
        ["api", "repos/{owner}/{repo}", "--jq", ".visibility"],
        { allowFailure: true },
      );
      if (exitCode !== 0) return undefined;
      const said = stdout.trim();
      if (said === "public") return "public";
      return said === "private" || said === "internal" ? "private" : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The tag of the highest version published on `repository` as a Release.
   *
   * Every failure is the same answer — no answer — because nothing the caller
   * does with it may stop a Run: a rate limit, a repository nobody can see, a
   * `gh` that is not installed. The list is asked for rather than GitHub's own
   * `latest`, which is the newest by date: a patch cut on an old branch after a
   * minor would otherwise be reported as the version to upgrade to. A hundred
   * of them is every version this tool is likely to have, and they arrive
   * newest first, so the highest is among them wherever the count lands: one
   * page, never every page.
   */
  async latestVersionTag(repository: string): Promise<string | undefined> {
    try {
      const { exitCode, stdout } = await this.gh(
        ["api", "--method", "GET", `repos/${repository}/releases`, "-F", "per_page=100"],
        { allowFailure: true, json: "document" },
      );
      if (exitCode !== 0) return undefined;
      const releases = JSON.parse(stdout) as RawRelease[];
      return highestVersion(
        releases
          .filter((release) => !release.draft && !release.prerelease)
          .map((release) => release.tag_name),
      )?.tag;
    } catch {
      return undefined;
    }
  }

  async listLabels(): Promise<string[]> {
    const labels = await this.list<{ name: string }>("repos/{owner}/{repo}/labels");
    return labels.map((label) => label.name);
  }

  /**
   * GitHub refuses a name it already has with a 422 whose error code is
   * `already_exists`. Every other failure, another 422 included, still throws.
   */
  async createLabel(label: LabelSpec): Promise<boolean> {
    const result = await this.rest(
      "POST",
      "repos/{owner}/{repo}/labels",
      [`name=${label.name}`, `color=${label.color}`, `description=${label.description}`],
      { tolerate: /"code"\s*:\s*"already_exists"/ },
    );
    return result.exitCode === 0;
  }

  /**
   * GitHub answers a label it does not have with a 404, which is the one
   * failure taken as an answer: whatever the reason, the label is not there.
   */
  async deleteLabel(name: string): Promise<boolean> {
    const result = await this.rest(
      "DELETE",
      `repos/{owner}/{repo}/labels/${encodeURIComponent(name)}`,
      [],
      { tolerate: /HTTP 404/ },
    );
    return result.exitCode === 0;
  }

  /**
   * Turn squash merging on, naming that one field and no other.
   *
   * The repository's own PATCH endpoint takes each merge method separately, so
   * a repository that also allows merge commits keeps allowing them.
   */
  async enableSquashMerge(): Promise<void> {
    await this.rest("PATCH", "repos/{owner}/{repo}", [], { typed: ["allow_squash_merge=true"] });
  }

  /**
   * Read off the repository itself. GitHub leaves the field out for a caller
   * who may not change it, which is read as off: a Run cannot count on it.
   */
  async deletesBranchOnMerge(): Promise<boolean> {
    const { stdout } = await this.gh(["api", "repos/{owner}/{repo}", "--jq", ".delete_branch_on_merge"]);
    return stdout.trim() === "true";
  }

  async enableDeleteBranchOnMerge(): Promise<void> {
    await this.rest("PATCH", "repos/{owner}/{repo}", [], { typed: ["delete_branch_on_merge=true"] });
  }

  /**
   * One issue, with its comments and the two native relations the guards read:
   * how many sub-issues it has, and what GitHub says blocks it.
   *
   * Three REST calls, because the issue itself carries neither its comments nor
   * its blockers, only a count of each.
   */
  async getIssue(number: number): Promise<Issue> {
    const { stdout } = await this.gh(["api", `repos/{owner}/{repo}/issues/${number}`], {
      json: "document",
    });
    const raw = JSON.parse(stdout) as RawIssue;
    const comments = await this.list<RawComment>(`repos/{owner}/{repo}/issues/${number}/comments`);
    const blockers = await this.blockers(number);
    return {
      number: raw.number,
      title: raw.title,
      url: raw.html_url,
      ...authorOf(raw.user),
      body: raw.body ?? "",
      closed: raw.state === "closed",
      labels: raw.labels.map((label) => label.name),
      assignees: (raw.assignees ?? []).map((assignee) => assignee.login),
      comments: comments.map((comment) => ({
        ...withCommentId(comment),
        ...authorOf(comment.user),
        body: comment.body ?? "",
      })),
      subIssues: subIssues(raw),
      blockedBy: blockers.map((blocker) => blocker.number),
    };
  }

  /**
   * `GET /repos/{owner}/{repo}/collaborators/{login}/permission`, whose
   * `permission` field folds `maintain` into `write` and `triage` into `read`.
   * GitHub answers a 404 for a login it knows nothing it will say about, which
   * is the one failure taken as an answer.
   */
  async permission(login: string): Promise<string | undefined> {
    const path = `repos/{owner}/{repo}/collaborators/${encodeURIComponent(login)}/permission`;
    const args = ["api", path, "--jq", ".permission"];
    const result = await this.gh(args, { tolerate: /HTTP 404/ });
    if (result.exitCode !== 0) return undefined;
    const permission = result.stdout.trim();
    if (permission === "") {
      // An answer naming no permission is GitHub's fault, as any answer the
      // pipeline cannot read is, and never an author read as untrusted.
      const shown = shownCommand("gh", args);
      const line = `GitHub answered no permission for ${login}`;
      const message = `${line}\n${codeSpan(shown)} answered with nothing`;
      throw new OutsideFault("github", shown, line, message);
    }
    return permission;
  }

  /**
   * GitHub serves a pull request at its issue URL too, marked by the field
   * only a pull request has. A 404 is a number it never gave out, and a 410 one
   * whose issue was deleted: neither has anything behind it to take.
   */
  async numberKind(number: number): Promise<NumberKind> {
    const args = ["api", `repos/{owner}/{repo}/issues/${number}`, "--jq", ".pull_request != null"];
    const result = await this.gh(args, { allowFailure: true });
    if (result.exitCode !== 0 && /HTTP 4(04|10)\b/.test(result.output)) return "nothing";
    const { stdout } = throwOnFailure("gh", args, result);
    return stdout.trim() === "true" ? "pull-request" : "issue";
  }

  /**
   * Open an issue, and read its number back out of what REST answers with.
   *
   * GitHub creates a label the Target does not have rather than refusing the
   * issue, so a missing label is `init`'s to catch, not this call's.
   */
  async createIssue(issue: CreateIssue): Promise<IssueRef> {
    // Once: a 502 can follow an issue GitHub did open, and a second try would
    // open a second.
    const { stdout } = await this.rest(
      "POST",
      "repos/{owner}/{repo}/issues",
      [
        `title=${issue.title}`,
        `body=${issue.body}`,
        ...issue.labels.map((label) => `labels[]=${label}`),
      ],
      { once: true, json: "document" },
    );
    const created = JSON.parse(stdout) as Partial<RawIssue>;
    if (typeof created.number !== "number" || typeof created.html_url !== "string") {
      throw new Error(`could not read an issue number from gh output: ${stdout}`);
    }
    return { number: created.number, url: created.html_url };
  }

  /**
   * The open issues carrying `label`, straight from the REST issue list, each
   * with its open blockers counted off its own dependency list.
   *
   * Not off the list's `issue_dependencies_summary`: the summary lags the list,
   * so a blocker added a moment ago would be missed and its Ticket merged ahead
   * of it. That costs a call per candidate, and native dependencies are the
   * only blocker source the pipeline trusts (ADR-0003).
   */
  async listCandidates(label: string): Promise<Candidate[]> {
    const issues = await this.list<RawIssue>("repos/{owner}/{repo}/issues", [
      "-f",
      "state=open",
      "-f",
      `labels=${label}`,
    ]);

    const candidates: Candidate[] = [];
    for (const issue of issues.filter((issue) => issue.pull_request === undefined)) {
      const blockers = await this.blockers(issue.number);
      candidates.push({
        number: issue.number,
        title: issue.title,
        assignees: (issue.assignees ?? []).map((assignee) => assignee.login),
        openBlockers: blockers.filter((blocker) => blocker.open).length,
      });
    }
    return candidates;
  }

  /**
   * Assign `user`, and refuse an assignment GitHub did not make.
   *
   * REST answers a user it cannot assign with the issue as it was and a
   * success, where `gh issue edit --add-assignee` failed. A claim nobody can
   * see is worse than one that fails, so the answer is read back.
   */
  async assign(number: number, user: string): Promise<void> {
    const { stdout } = await this.rest(
      "POST",
      `repos/{owner}/{repo}/issues/${number}/assignees`,
      [`assignees[]=${user}`],
      { json: "document" },
    );
    const assignees = (JSON.parse(stdout) as Partial<RawIssue>).assignees ?? [];
    if (!assignees.some((assignee) => assignee.login.toLowerCase() === user.toLowerCase())) {
      throw new Error(`GitHub did not assign ${user} to #${number}`);
    }
  }

  async unassign(number: number, user: string): Promise<void> {
    await this.rest("DELETE", `repos/{owner}/{repo}/issues/${number}/assignees`, [
      `assignees[]=${user}`,
    ]);
  }

  async addLabel(number: number, label: string): Promise<void> {
    await this.rest("POST", `repos/{owner}/{repo}/issues/${number}/labels`, [
      `labels[]=${label}`,
    ]);
  }

  /**
   * Take a label off an issue, and take one it does not wear as already off.
   *
   * REST answers that with a 404 where `gh issue edit --remove-label` did
   * nothing, and a Ticket must not fail over a label somebody removed first.
   * Every other failure, a missing issue's 404 included, still throws.
   */
  async removeLabel(number: number, label: string): Promise<void> {
    const path = `repos/{owner}/{repo}/issues/${number}/labels/${encodeURIComponent(label)}`;
    await this.rest("DELETE", path, [], { tolerate: /Label does not exist/ });
  }

  /**
   * REST answers with the new comment, whose id is what it is edited by later.
   * Posted once, as an issue is opened once: a second try after a 502 that had
   * posted it would post it twice, and notify twice.
   */
  async comment(number: number, body: string): Promise<IssueComment> {
    const { stdout } = await this.rest(
      "POST",
      `repos/{owner}/{repo}/issues/${number}/comments`,
      [`body=${body}`],
      { once: true, json: "document" },
    );
    return { ...withCommentId(JSON.parse(stdout) as RawComment), body };
  }

  /** Edit a comment in place, by the numeric id REST reported it with. */
  async updateComment(id: string, body: string): Promise<void> {
    await this.rest("PATCH", `repos/{owner}/{repo}/issues/comments/${id}`, [`body=${body}`]);
  }

  async updateIssueBody(number: number, body: string): Promise<void> {
    await this.rest("PATCH", `repos/{owner}/{repo}/issues/${number}`, [`body=${body}`]);
  }

  /**
   * Open a pull request through REST, and read its number back out of the
   * answer rather than off anything printed.
   *
   * Tried again after a fault of GitHub's like any write, but only once no
   * pull request is open on the branch: one the failed try opened all the
   * same is the answer. A try GitHub refuses, as it refuses a second pull
   * request on one branch, is asked about the same way, so one opened while
   * the lookup between tries failed is still the answer.
   */
  async createPullRequest(pr: CreatePullRequest): Promise<PullRequestRef> {
    let opened: PullRequestRef | undefined;
    const { stdout } = await this.rest(
      "POST",
      "repos/{owner}/{repo}/pulls",
      [`base=${pr.base}`, `head=${pr.head}`, `title=${pr.title}`, `body=${pr.body}`],
      {
        typed: [`draft=${pr.draft}`],
        json: "document",
        landed: async (patient) => {
          opened = await this.openPullRequestOn(pr.head, patient);
          return opened !== undefined;
        },
      },
    );
    if (opened !== undefined) return opened;
    const created = JSON.parse(stdout) as Partial<RawPullRequest>;
    if (typeof created.number !== "number" || typeof created.html_url !== "string") {
      throw new Error(`could not read a pull request number from gh output: ${stdout}`);
    }
    return { number: created.number, url: created.html_url };
  }

  async openPullRequests(): Promise<OpenPullRequest[]> {
    const pulls = await this.list<{ number: number; head: { ref: string } }>(
      "repos/{owner}/{repo}/pulls",
      ["-f", "state=open"],
    );
    return pulls.map((pull) => ({ number: pull.number, head: pull.head.ref }));
  }

  /**
   * The open pull request from `head`, or nothing where there is none.
   *
   * Between the tries of a create it is asked once, and GitHub not saying is
   * nothing too: the next try then asks GitHub to open one, as it would have
   * anyway. After a refusal it is asked `patient`ly, and a GitHub that still
   * will not say is a fault of GitHub's, thrown as any read's is.
   */
  private async openPullRequestOn(head: string, patient: boolean): Promise<PullRequestRef | undefined> {
    try {
      const pulls = await this.list<{ number: number; html_url: string; head: { ref: string } }>(
        "repos/{owner}/{repo}/pulls",
        ["-f", "state=open"],
        patient ? {} : { once: true },
      );
      const pull = pulls.find((candidate) => candidate.head.ref === head);
      return pull === undefined ? undefined : { number: pull.number, url: pull.html_url };
    } catch (error) {
      if (patient) throw error;
      return undefined;
    }
  }

  async convertPullRequestToDraft(number: number): Promise<void> {
    await this.setDraft(number, true);
  }

  /**
   * The draft direction reversed.
   *
   * A pull request already out of draft is left as it is, as `gh pr ready` left
   * it, so the second pass a fix Stage buys asks this of a ready pull request
   * for nothing rather than failing the Ticket at `pr`.
   */
  async markPullRequestReady(number: number): Promise<void> {
    await this.setDraft(number, false);
  }

  async updatePullRequestBody(number: number, body: string): Promise<void> {
    await this.rest("PATCH", `repos/{owner}/{repo}/pulls/${number}`, [`body=${body}`]);
  }

  async updatePullRequestTitle(number: number, title: string): Promise<void> {
    await this.rest("PATCH", `repos/{owner}/{repo}/pulls/${number}`, [`title=${title}`]);
  }

  /**
   * Every page of `GET /repos/{owner}/{repo}/actions/workflows`, which wraps
   * its list under `workflows`. Any failure throws: the caller keeps the grace.
   */
  async workflowStates(): Promise<WorkflowState[]> {
    const listed = await this.wrappedList("repos/{owner}/{repo}/actions/workflows", "workflows");
    if (listed === undefined) throw new Error("gh could not list the repository's workflows");
    return (listed as { path?: unknown; state?: unknown }[]).flatMap((workflow) =>
      typeof workflow.path === "string" && typeof workflow.state === "string"
        ? [{ path: workflow.path, state: workflow.state }]
        : [],
    );
  }

  /**
   * `enabled` from `GET /repos/{owner}/{repo}/actions/permissions`, which needs
   * Administration read. Any failure, or an answer that is not a boolean, throws.
   */
  async actionsEnabled(): Promise<boolean> {
    const { stdout } = await this.gh(["api", "repos/{owner}/{repo}/actions/permissions", "--jq", ".enabled"]);
    const said = stdout.trim();
    if (said === "true") return true;
    if (said === "false") return false;
    throw new Error(`gh reported Actions as neither enabled nor disabled: ${said}`);
  }

  /**
   * Poll the pull request's CI until it settles or the timeout runs out. A
   * pull request with no checks is reported as such, never as a pass.
   *
   * The checks are the head commit's check runs and commit statuses, which is
   * everything `gh pr checks` read through GraphQL.
   *
   * Right after a pull request opens, GitHub answers "no checks" for a while
   * before the workflow's check run exists, so "no checks" only counts once the
   * grace period has passed. A pull request no workflow can run on has no
   * check run coming, so it gets no grace, and a pull request GitHub finds
   * conflicting with its base has none coming either: GitHub runs no
   * `pull_request` workflow for it, and the wait ends as soon as the conflict
   * is seen.
   */
  async waitForCi(number: number, timeoutMs: number, { workflowsCanRun }: CiWait): Promise<CiOutcome> {
    const startedAt = this.now();
    const deadline = startedAt + timeoutMs;
    const graceUntil = workflowsCanRun ? startedAt + Math.min(this.checksGraceMs, timeoutMs) : startedAt;

    for (;;) {
      const reading = readCi(await this.ciSnapshot(number));
      const stillRegistering = reading !== "pending" && reading.state === "none" && this.now() < graceUntil;
      if (reading !== "pending" && !stillRegistering) return this.withEvidence(reading);
      // Checks that never appeared are "none", not a timeout: nothing was ever pending.
      if (this.now() >= deadline) {
        return reading === "pending" ? { state: "timed-out" } : this.withEvidence(reading);
      }
      await this.sleep(this.pollIntervalMs);
    }
  }

  /**
   * The reading the poll stopped on, turned into the outcome the caller gets.
   *
   * The one place a job log is fetched, so it happens once per wait and never
   * while a check is still pending.
   */
  private async withEvidence(reading: CiReading): Promise<CiOutcome> {
    if (reading.state !== "failed") return reading;
    return {
      state: "failed",
      summary: reading.summary,
      excerpt: await this.failedJobLogs(reading.failed),
    };
  }

  /**
   * The tail of each failing Actions job's log, or a line saying it could not
   * be had and where the job is.
   *
   * Evidence is worth a few extra calls and nothing more: a Ticket whose CI
   * really is red has a failure to report whether or not a log came back, so
   * every way the fetch can go wrong — a `gh` that fails or is not there, a
   * proxy that will not follow the log's redirect, an empty log — is reported
   * to the fix Stage as a log it has to go and look at rather than as an error.
   * A check that is not an Actions job has no log to fetch and yields nothing.
   *
   * The cap counts the jobs a log could be fetched for, not the red checks: a
   * pull request whose external checks went red alongside one Actions job
   * still gets the one log there is. What it keeps out of a prompt is a whole
   * matrix failing a leg at a time, each leg with the same log.
   */
  private async failedJobLogs(failed: CiCheck[]): Promise<string> {
    const jobs = failed.flatMap((check) => {
      const job = actionsJobId(check.link);
      return job === undefined || check.link === undefined
        ? []
        : [{ name: check.name, job, link: check.link }];
    });

    const logs: string[] = [];
    for (const { name, job, link } of jobs.slice(0, MAX_LOG_JOBS)) {
      const log = await this.jobLog(job);
      const tail = log === undefined ? "" : logTail(log);
      logs.push(
        tail === ""
          ? `${name}\n(the log was unavailable; the job is at ${link})`
          : `${name}\n${tail}`,
      );
    }
    return logs.join("\n\n");
  }

  /**
   * One Actions job's whole log through REST, or nothing when there is no log
   * to be had.
   *
   * REST gives the whole job where `gh run view --log-failed` gave the failed
   * steps, so {@link logTail} cuts what the post-job cleanup printed after the
   * failure.
   */
  private async jobLog(job: string): Promise<string | undefined> {
    try {
      const result = await this.gh(["api", `repos/{owner}/{repo}/actions/jobs/${job}/logs`], {
        allowFailure: true,
      });
      return result.exitCode === 0 ? result.stdout : undefined;
    } catch {
      // `gh` itself could not be run. The failure still stands; the log does not.
      return undefined;
    }
  }

  /**
   * Squash-merge through REST, with the subject and body the pipeline composed
   * as the commit's title and message.
   *
   * Tried again after a fault of GitHub's, but only while the pull request has
   * not merged: a merge the failed try made is done. A try GitHub refuses, as
   * it refuses to merge a pull request already merged, is asked about the same
   * way, so a merge made while the lookup between tries failed is still done.
   */
  async squashMerge(number: number, commit: SquashCommit): Promise<void> {
    await this.rest(
      "PUT",
      `repos/{owner}/{repo}/pulls/${number}/merge`,
      ["merge_method=squash", `commit_title=${commit.subject}`, `commit_message=${commit.body}`],
      {
        landed: async (patient) => {
          try {
            return (await this.pullRequest(number, patient ? {} : { once: true })).merged === true;
          } catch (error) {
            if (patient) throw error;
            return false;
          }
        },
      },
    );
  }

  /** One pull request, read through REST. */
  private async pullRequest(number: number, options: GhOptions = {}): Promise<RawPullRequest> {
    const { stdout } = await this.gh(["api", `repos/{owner}/{repo}/pulls/${number}`], {
      ...options,
      json: "document",
    });
    return JSON.parse(stdout) as RawPullRequest;
  }

  /**
   * Put a pull request into draft or take it out, and leave one already there
   * as it is.
   *
   * The one call that depends on the Host: GitHub's REST API has no form of it,
   * so a workstation uses the GraphQL mutation `gh pr ready` used, and a cloud
   * Host, where GraphQL is refused, the proxy's own routes (ADR-0008). The
   * state is read first on either, which is also where GraphQL's id comes from.
   */
  private async setDraft(number: number, draft: boolean): Promise<void> {
    const pr = await this.pullRequest(number);
    if (pr.draft === draft) return;

    if (this.host === "cloud") {
      const route = draft ? "convert_to_draft" : "ready_for_review";
      await this.rest("POST", `repos/{owner}/{repo}/pulls/${number}/ccr/${route}`, []);
      return;
    }

    const mutation = draft ? "convertPullRequestToDraft" : "markPullRequestReadyForReview";
    await this.gh([
      "api",
      "graphql",
      "-f",
      `query=mutation($id: ID!) { ${mutation}(input: {pullRequestId: $id}) { pullRequest { isDraft } } }`,
      "-f",
      `id=${pr.node_id}`,
    ]);
  }

  /**
   * Every check on a pull request's head commit — its check runs and its
   * commit statuses — or nothing when GitHub would not say, which is asked
   * again; and whether GitHub has found the pull request conflicting.
   *
   * The head is read afresh each time, as `gh pr checks` read it, so a failed
   * read costs one reading rather than the wait. Check runs come from the
   * `latest` filter REST applies by default, so a job re-run after failing
   * counts as its re-run, as `gh pr checks` counted it.
   */
  private async ciSnapshot(number: number): Promise<CiSnapshot> {
    const args = ["api", `repos/{owner}/{repo}/pulls/${number}`];
    const pr = await this.gh(args, { allowFailure: true, json: "document" });
    if (pr.exitCode !== 0) {
      // GitHub failing on its own side after every try is no reading at all,
      // where any other refusal is a reading that lists nothing, and is asked
      // again.
      if (isGitHubFault(pr.output)) throwOnFailure("gh", args, pr);
      return { checks: undefined, conflicting: false };
    }
    const { head, mergeable } = JSON.parse(pr.stdout) as RawPullRequest;
    // `null` is GitHub still working it out, which is no conflict yet.
    const conflicting = mergeable === false;
    const commit = `repos/{owner}/{repo}/commits/${head.sha}`;
    const runs = await this.wrappedList(`${commit}/check-runs`, "check_runs");
    const statuses = await this.wrappedList(`${commit}/status`, "statuses");
    if (runs === undefined || statuses === undefined) return { checks: undefined, conflicting };
    const checks = [
      ...(runs as RawCheckRun[]).map((run) => ({
        name: run.name,
        bucket: checkRunBucket(run),
        ...linked(run.details_url ?? run.html_url),
      })),
      ...(statuses as RawStatus[]).map((status) => ({
        name: status.context,
        bucket: statusBucket(status.state),
        ...linked(status.target_url),
      })),
    ];
    return { checks, conflicting };
  }

  /**
   * Every page of a list REST wraps in an object under `key`, one entry per
   * line as `--jq` prints them, or nothing when the call failed: `--paginate`
   * joins arrays, not the objects around them.
   */
  private async wrappedList(path: string, key: string): Promise<unknown[] | undefined> {
    const args = [...pagedGet(path), "--jq", `.${key}[]`];
    const result = await this.gh(args, { allowFailure: true, json: "lines" });
    if (result.exitCode !== 0) {
      if (isGitHubFault(result.output)) throwOnFailure("gh", args, result);
      return undefined;
    }
    try {
      return result.stdout
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as unknown);
    } catch {
      throw new Error(`could not read the ${key} gh listed: ${result.output.trim()}`);
    }
  }

  /**
   * The issues GitHub records as blocking `number`, open or closed, from the
   * issue's own dependency list.
   *
   * A blocker whose state did not come back counts as open: reading it as
   * closed would put a blocked Ticket on the Frontier (ADR-0003). A GitHub that
   * cannot list dependencies at all fails the call, which is no answer rather
   * than an empty one.
   */
  private async blockers(number: number): Promise<Blocker[]> {
    const blockers = await this.list<RawIssue>(
      `repos/{owner}/{repo}/issues/${number}/dependencies/blocked_by`,
    );
    return blockers.map((blocker) => ({
      number: blocker.number,
      open: blocker.state !== "closed",
    }));
  }

  /**
   * One REST write, every field raw with `-f`, so a body is never read as a
   * file or a number whatever it starts with. The `typed` ones are the few
   * that must reach GitHub as a boolean, and go with `-F`.
   *
   * `tolerate` names the one failure a caller takes as an answer rather than
   * an error: a run that failed with output matching it comes back instead of
   * throwing, and every other failure still throws.
   */
  private async rest(
    method: "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    fields: string[],
    options: GhOptions & { typed?: string[] } = {},
  ): Promise<Execution> {
    const { typed = [], ...rest } = options;
    const args = [
      "api",
      "--method",
      method,
      path,
      ...fields.flatMap((field) => ["-f", field]),
      ...typed.flatMap((field) => ["-F", field]),
    ];
    return await this.gh(args, rest);
  }

  /**
   * Every page of a REST list, as one array: `gh --paginate` joins the pages.
   * `--method GET` is spelled out because fields would otherwise make it a POST.
   */
  private async list<T>(path: string, fields: string[] = [], options: GhOptions = {}): Promise<T[]> {
    const { stdout } = await this.gh([...pagedGet(path), ...fields], { ...options, json: "document" });
    return JSON.parse(stdout) as T[];
  }

  /**
   * One `gh` call, tried again while GitHub fails on its own side.
   *
   * A 5xx, a merge answered with `Merge already in progress`, or an answer
   * that is not the complete JSON the caller reads, is GitHub's: the call
   * waits and tries again, {@link GITHUB_RETRY_DELAYS_MS} apart, and one that
   * still fails after the last is an {@link OutsideFault}
   * — or, for a caller that takes failures as answers, the failure it met.
   * Every other failure is the caller's at once, as it always was, unless the
   * call can tell it has landed: a refusal that follows a try GitHub failed may
   * be GitHub declining to do again what that try did after all.
   */
  private async gh(args: string[], options: GhOptions = {}): Promise<Execution> {
    for (let tried = 0; ; tried++) {
      const result = await this.runProcess("gh", args, {
        ...(this.cwd === undefined ? {} : { cwd: this.cwd }),
      });
      const fault = githubFaultIn(result, options);
      const delay = options.once === true ? undefined : GITHUB_RETRY_DELAYS_MS[tried];
      if (fault === undefined || delay === undefined) {
        if (tried > 0 && refused(result, fault, options) && (await options.landed?.(true))) {
          return result;
        }
        return finalAnswer(args, result, fault, options);
      }
      await this.sleep(delay);
      if (await options.landed?.(false)) return result;
    }
  }
}

/**
 * A fault of GitHub's a call met: one `gh` reported as it failed, whose one
 * line its error gives ({@link throwOnFailure}), or an answer that exited 0 but
 * is not the JSON the caller reads, with the parse error that is its one line.
 */
type GitHubFault = { reported: true } | { unreadable: string };

/**
 * The fault of GitHub's a call met, or nothing where it met none: a 5xx, an
 * unreadable answer or a merge still in progress `gh` reported, or an answer
 * that is not the JSON the caller asked for. A failure the caller tolerates is
 * its answer, whatever it says.
 */
function githubFaultIn(result: Execution, options: GhOptions): GitHubFault | undefined {
  if (result.exitCode !== 0) {
    if (options.tolerate?.test(result.output)) return undefined;
    return isGitHubFault(result.output) ? { reported: true } : undefined;
  }
  if (options.json === undefined) return undefined;
  const unreadable = incompleteJson(result.stdout, options.json);
  return unreadable === undefined ? undefined : { unreadable };
}

/**
 * Whether GitHub turned the call down, as a 4xx: a failure that is no fault of
 * GitHub's and that the caller does not take as an answer.
 */
function refused(result: Execution, fault: GitHubFault | undefined, options: GhOptions): boolean {
  if (result.exitCode === 0 || fault !== undefined || options.allowFailure) return false;
  return options.tolerate?.test(result.output) !== true;
}

/** Why `stdout` is not the JSON a caller reads, or nothing when it is. */
function incompleteJson(stdout: string, json: Json): string | undefined {
  try {
    if (json === "document") JSON.parse(stdout);
    else for (const line of stdout.split("\n")) if (line.trim() !== "") JSON.parse(line);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

/** A call's last answer, as its caller takes it: the result, or the error it is. */
function finalAnswer(
  args: string[],
  result: Execution,
  fault: GitHubFault | undefined,
  options: GhOptions,
): Execution {
  if (result.exitCode !== 0) {
    if (options.allowFailure || options.tolerate?.test(result.output)) return result;
    return throwOnFailure("gh", args, result);
  }
  if (fault !== undefined && "unreadable" in fault) {
    const shown = shownCommand("gh", args);
    const { line, message } = unreadableAnswer(shown, fault.unreadable);
    throw new OutsideFault("github", shown, line, message);
  }
  return result;
}

/**
 * Every page of a REST list, a hundred at a time. `--method GET` is spelled
 * out because fields would otherwise make it a POST.
 */
function pagedGet(path: string): string[] {
  return ["api", "--paginate", "--method", "GET", path, "-F", "per_page=100"];
}

/** The Actions job a check's link points at: `.../actions/runs/<run>/job/<job>`. */
const ACTIONS_JOB_URL = /\/actions\/runs\/\d+\/job\/(\d+)(?:[?#]|$)/;

/**
 * How many failing Actions jobs a single wait fetches a log for.
 *
 * A matrix build fails a leg at a time with the same log each time, and the
 * prompt and the hand-off comment both have to stay readable, so the excerpt
 * is bounded by this times {@link MAX_TAIL_LINES} rather than by the build.
 */
const MAX_LOG_JOBS = 3;

/**
 * A comment's id, as the string {@link Tracker.updateComment} takes, or nothing
 * when REST reported none.
 *
 * Unlike the native relations this adapter refuses to guess, a missing id
 * decides nothing: it costs an edit, never a Ticket. So it is reported as
 * missing rather than thrown, and the one caller that needs to edit posts a
 * fresh comment instead.
 */
function withCommentId(comment: RawComment): { id?: string } {
  return typeof comment.id === "number" ? { id: String(comment.id) } : {};
}

/** Who REST says wrote a body or a comment, or nothing where it reports no user. */
function authorOf(user: RawUser | null | undefined): { author?: Author } {
  if (typeof user?.login !== "string") return {};
  return { author: { login: user.login, bot: user.type === "Bot" } };
}

/**
 * How many native sub-issues an issue has, and it may not be guessed.
 *
 * Reading a missing summary as zero would hand every Spec to an implement
 * Stage (ADR-0003), so no answer is an error.
 */
function subIssues(issue: RawIssue): number {
  const total = issue.sub_issues_summary?.total;
  if (typeof total !== "number") {
    throw new Error(
      `#${issue.number} came back without sub_issues_summary.total, so whether ` +
        "it is a Spec cannot be read; ticket-runner trusts GitHub's native " +
        "relations only (ADR-0003)",
    );
  }
  return total;
}

/**
 * `pending` means "ask again"; everything else is an answer. Checks GitHub
 * would not list are asked again as a pending one is, since no checks merges
 * and a list that never came cannot say there are none. No checks on a pull
 * request GitHub finds conflicting is the conflict, since that is why there
 * are none; checks it does have are read as they are.
 */
function readCi({ checks, conflicting }: CiSnapshot): CiReading | "pending" {
  if (checks === undefined) return "pending";
  if (checks.length === 0) return conflicting ? { state: "conflicting" } : { state: "none" };

  const failed = checks.filter((check) => check.bucket === "fail" || check.bucket === "cancel");
  if (failed.length > 0) {
    return {
      state: "failed",
      summary: failed
        .map((check) => `${check.name} ${check.bucket === "cancel" ? "cancelled" : "failed"}`)
        .join(", "),
      failed,
    };
  }
  if (checks.some((check) => check.bucket === "pending")) return "pending";
  return { state: "passed" };
}

/**
 * A check run's bucket, as `gh pr checks` sorted it: by conclusion once it has
 * completed, and pending until then. A conclusion GitHub adds later is pending
 * too, which the timeout bounds, rather than a pass nobody saw.
 *
 * One departure: `startup_failure`, which `gh` left pending, is a failure. A
 * workflow that could not start never will, and waiting it out only turns a
 * red check into a timeout.
 */
function checkRunBucket(run: RawCheckRun): Bucket {
  if (run.status !== "completed") return "pending";
  switch (run.conclusion) {
    case "success":
      return "pass";
    case "skipped":
    case "neutral":
      return "skipping";
    case "cancelled":
      return "cancel";
    case "failure":
    case "timed_out":
    case "action_required":
    case "startup_failure":
      return "fail";
    default:
      return "pending";
  }
}

/** A commit status's bucket: `error` and `failure` are red, and `pending` is pending. */
function statusBucket(state: string): Bucket {
  if (state === "success") return "pass";
  if (state === "failure" || state === "error") return "fail";
  return "pending";
}

/** A check's link, left out rather than empty when GitHub reported none. */
function linked(url: string | null | undefined): { link?: string } {
  return url ? { link: url } : {};
}

/**
 * The Actions job id behind a check's link, or nothing when the check does not
 * report from one. An external app's check has a link of its own shape and no
 * log REST can give, which is a reason to skip it and never a reason to fail.
 */
function actionsJobId(link: string | undefined): string | undefined {
  const match = link === undefined ? null : ACTIONS_JOB_URL.exec(link);
  return match ? (match[1] as string) : undefined;
}
