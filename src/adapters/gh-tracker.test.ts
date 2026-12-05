import { beforeEach, describe, expect, it } from "vitest";
import { execution, failedExecution } from "../testing/executions.js";
import type { HostKind } from "../host.js";
import { failingBaseNote } from "../templates.js";
import { OutsideFault } from "../outside-fault.js";
import { GITHUB_RETRY_DELAYS_MS, GhTracker, type GhTrackerOptions } from "./gh-tracker.js";
import type { ExecOptions, Execution, RunProcess } from "./exec.js";

let calls: string[][];
let responses: Execution[];

/** A `gh` call that succeeded, printing `stdout`. */
function ok(stdout: string, extra: Partial<Execution> = {}): Execution {
  return execution({ stdout, ...extra });
}

/** One issue as the REST API reports it, with whatever the test sets over it. */
function restIssue(overrides: Record<string, unknown> = {}) {
  return {
    number: 2,
    title: "Skeleton",
    html_url: "https://github.com/acme/repo/issues/2",
    body: "- [ ] it works",
    state: "open",
    labels: [],
    assignees: [],
    sub_issues_summary: { total: 0, completed: 0, percent_completed: 0 },
    ...overrides,
  };
}

/** What REST answers an assignment with: the issue, wearing `login`. */
function assigned(login: string): string {
  return JSON.stringify(restIssue({ assignees: [{ login }] }));
}

function tracker(...queued: Execution[]) {
  return trackerWith({}, ...queued);
}

/** A tracker whose clock is whatever the test hands it; grace is off unless asked for. */
function trackerWith(options: GhTrackerOptions, ...queued: Execution[]) {
  return ghTracker({ checksGraceMs: 0, ...options }, ...queued);
}

/**
 * A tracker whose `gh` calls are recorded and answered from `queued` in order.
 * Nothing but those stubs is set, so the adapter's own defaults stand — which is
 * what a test of the grace default wants, and why `trackerWith` turns it off.
 */
function ghTracker(options: GhTrackerOptions, ...queued: Execution[]) {
  responses = [...queued];
  return new GhTracker({
    run: async (_command: string, args: string[], _options: ExecOptions) => {
      calls.push(args);
      return responses.shift() ?? ok("");
    },
    sleep: async () => {},
    pollIntervalMs: 0,
    ...options,
  });
}

/** A wait for CI on a pull request a workflow can run on, which is given its grace. */
const CAN_RUN = { workflowsCanRun: true };

beforeEach(() => {
  calls = [];
});

describe("reading", () => {
  it("reads authentication off asking REST for the current user", async () => {
    expect(await tracker(ok("octocat\n")).authentication()).toBe("authenticated");
    expect(calls[0]).toEqual(["api", "user", "--jq", ".login"]);
  });

  it("answers that gh is not authenticated rather than throwing", async () => {
    const gh = tracker(failedExecution("gh: Bad credentials (HTTP 401)"));

    expect(await gh.authentication()).toBe("unauthenticated");
  });

  it("answers that gh is not installed when gh itself cannot be run", async () => {
    const gh = trackerWith({
      run: async () => {
        throw new Error("spawn gh ENOENT");
      },
    });

    expect(await gh.authentication()).toBe("not-installed");
  });

  it("asks REST for the highest published Release of a named repository", async () => {
    const gh = tracker(
      ok(
        JSON.stringify([
          { tag_name: "v0.3.0", draft: false, prerelease: false },
          { tag_name: "v0.10.0", draft: false, prerelease: false },
          { tag_name: "v0.9.0", draft: false, prerelease: false },
        ]),
      ),
    );

    expect(await gh.latestVersionTag("acme/repo")).toBe("v0.10.0");
    expect(calls[0]).toEqual([
      "api",
      "--method",
      "GET",
      "repos/acme/repo/releases",
      "-F",
      "per_page=100",
    ]);
  });

  it("counts no draft and no pre-release as a published version", async () => {
    const gh = tracker(
      ok(
        JSON.stringify([
          { tag_name: "v0.6.0", draft: true, prerelease: false },
          { tag_name: "v0.5.0", draft: false, prerelease: true },
          { tag_name: "v0.4.0", draft: false, prerelease: false },
        ]),
      ),
    );

    expect(await gh.latestVersionTag("acme/repo")).toBe("v0.4.0");
  });

  it("ignores a Release tagged as anything but a version", async () => {
    const gh = tracker(
      ok(JSON.stringify([{ tag_name: "nightly", draft: false, prerelease: false }])),
    );

    expect(await gh.latestVersionTag("acme/repo")).toBeUndefined();
  });

  it("answers with nothing for a repository that has published none", async () => {
    expect(await tracker(ok("[]")).latestVersionTag("acme/repo")).toBeUndefined();
  });

  /**
   * Nothing the caller does with this may stop a Run, so every way of failing
   * is the same answer: no answer.
   */
  it("answers with nothing rather than throwing when gh fails", async () => {
    expect(await tracker(failedExecution("HTTP 404")).latestVersionTag("acme/repo")).toBeUndefined();
  });

  it("answers with nothing when gh itself cannot be run", async () => {
    const gh = trackerWith({
      run: async () => {
        throw new Error("spawn gh ENOENT");
      },
    });

    expect(await gh.latestVersionTag("acme/repo")).toBeUndefined();
  });

  it("answers with nothing when gh prints something that is not JSON", async () => {
    expect(await tracker(ok("not json")).latestVersionTag("acme/repo")).toBeUndefined();
  });

  it("asks gh who the current user is", async () => {
    expect(await tracker(ok("octocat\n")).currentUser()).toBe("octocat");
    expect(calls[0]).toEqual(["api", "user", "--jq", ".login"]);
  });

  it("reads what GitHub calls the Target's default branch through REST", async () => {
    expect(await tracker(ok("master\n")).defaultBranch()).toBe("master");
    expect(calls[0]).toEqual(["api", "repos/{owner}/{repo}", "--jq", ".default_branch"]);
  });

  it("refuses an empty answer rather than branching from nothing", async () => {
    await expect(tracker(ok("\n")).defaultBranch()).rejects.toThrow(/no default branch/);
  });

  it("reads the Target's repository as owner/name through REST", async () => {
    expect(await tracker(ok("acme/repo\n")).repository()).toBe("acme/repo");
    expect(calls[0]).toEqual(["api", "repos/{owner}/{repo}", "--jq", ".full_name"]);
  });

  /** A Target this cannot name is treated as any other, so no way of failing throws. */
  it("answers with no repository rather than throwing when gh fails", async () => {
    expect(await tracker(failedExecution("HTTP 404")).repository()).toBeUndefined();
    expect(await tracker(ok("\n")).repository()).toBeUndefined();
  });

  it("answers with no repository when gh itself cannot be run", async () => {
    const gh = trackerWith({
      run: async () => {
        throw new Error("spawn gh ENOENT");
      },
    });

    expect(await gh.repository()).toBeUndefined();
  });

  it.each([
    ["public", "public"],
    ["private", "private"],
    ["internal", "private"],
  ] as const)("reads a %s Target's visibility through REST as %s", async (said, answer) => {
    expect(await tracker(ok(`${said}\n`)).visibility()).toBe(answer);
    expect(calls[0]).toEqual(["api", "repos/{owner}/{repo}", "--jq", ".visibility"]);
  });

  /** A Target whose visibility cannot be read counts as public, which the caller decides. */
  it("answers with no visibility rather than throwing when gh fails or says something else", async () => {
    expect(await tracker(failedExecution("HTTP 404")).visibility()).toBeUndefined();
    expect(await tracker(ok("\n")).visibility()).toBeUndefined();
    expect(await tracker(ok("secret\n")).visibility()).toBeUndefined();
    const gh = trackerWith({
      run: async () => {
        throw new Error("spawn gh ENOENT");
      },
    });
    expect(await gh.visibility()).toBeUndefined();
  });

  it("lists label names through REST, every page of them", async () => {
    const labels = await tracker(ok('[{"name":"needs-triage"},{"name":"wontfix"}]')).listLabels();

    expect(labels).toEqual(["needs-triage", "wontfix"]);
    expect(calls[0]).toEqual([
      "api",
      "--paginate",
      "--method",
      "GET",
      "repos/{owner}/{repo}/labels",
      "-F",
      "per_page=100",
    ]);
  });

  it("flattens an issue into labels, assignees, comment bodies and relations", async () => {
    const issue = await tracker(
      ok(JSON.stringify(restIssue({ labels: [{ name: "ready-for-agent" }], assignees: [{ login: "octocat" }] }))),
      ok(JSON.stringify([{ id: 5714903734, body: "extra criteria" }])),
      ok(JSON.stringify([restIssue({ number: 3 }), restIssue({ number: 7, state: "closed" })])),
    ).getIssue(2);

    expect(issue).toEqual({
      number: 2,
      title: "Skeleton",
      url: "https://github.com/acme/repo/issues/2",
      body: "- [ ] it works",
      closed: false,
      labels: ["ready-for-agent"],
      assignees: ["octocat"],
      comments: [{ id: "5714903734", body: "extra criteria" }],
      subIssues: 0,
      blockedBy: [3, 7],
    });
  });

  it("reads an issue, its comments and its blockers through REST alone", async () => {
    await tracker(ok(JSON.stringify(restIssue())), ok("[]"), ok("[]")).getIssue(2);

    expect(calls).toEqual([
      ["api", "repos/{owner}/{repo}/issues/2"],
      ["api", "--paginate", "--method", "GET", "repos/{owner}/{repo}/issues/2/comments", "-F", "per_page=100"],
      [
        "api",
        "--paginate",
        "--method",
        "GET",
        "repos/{owner}/{repo}/issues/2/dependencies/blocked_by",
        "-F",
        "per_page=100",
      ],
    ]);
  });

  it("reports an issue GitHub calls closed as closed", async () => {
    const issue = await tracker(
      ok(JSON.stringify(restIssue({ state: "closed" }))),
      ok("[]"),
      ok("[]"),
    ).getIssue(2);

    expect(issue.closed).toBe(true);
  });

  it("reads an issue with no body as an empty one", async () => {
    const issue = await tracker(
      ok(JSON.stringify(restIssue({ body: null }))),
      ok(JSON.stringify([{ id: 99, body: null }])),
      ok("[]"),
    ).getIssue(2);

    expect(issue.body).toBe("");
    expect(issue.comments).toEqual([{ id: "99", body: "" }]);
  });

  it("reads an issue whose comment came back with no id, since the bodies still grade it", async () => {
    const issue = await tracker(
      ok(JSON.stringify(restIssue())),
      ok(JSON.stringify([{ body: "- [ ] it works" }])),
      ok("[]"),
    ).getIssue(2);

    expect(issue.comments).toEqual([{ body: "- [ ] it works" }]);
  });

  it("reads who wrote the body and each comment, and whether REST calls them a Bot", async () => {
    const issue = await tracker(
      ok(JSON.stringify(restIssue({ user: { login: "maintainer", type: "User" } }))),
      ok(
        JSON.stringify([
          { id: 1, body: "a", user: { login: "dependabot[bot]", type: "Bot" } },
          { id: 2, body: "b", user: null },
          { id: 3, body: "c", user: { login: "ghost", type: "User" } },
        ]),
      ),
      ok("[]"),
    ).getIssue(2);

    expect(issue.author).toEqual({ login: "maintainer", bot: false });
    expect(issue.comments).toEqual([
      { id: "1", author: { login: "dependabot[bot]", bot: true }, body: "a" },
      { id: "2", body: "b" },
      { id: "3", author: { login: "ghost", bot: false }, body: "c" },
    ]);
  });

  it("reads a Spec off its sub-issue count", async () => {
    const issue = await tracker(
      ok(JSON.stringify(restIssue({ sub_issues_summary: { total: 3, completed: 0 } }))),
      ok("[]"),
      ok("[]"),
    ).getIssue(2);

    expect(issue.subIssues).toBe(3);
  });

  it("refuses to read a missing sub-issue summary as a Ticket with no sub-issues", async () => {
    // Guessing zero here would offer every Spec to an implement Stage.
    const issue = tracker(
      ok(JSON.stringify(restIssue({ sub_issues_summary: undefined }))),
      ok("[]"),
      ok("[]"),
    ).getIssue(2);

    await expect(issue).rejects.toThrow(/without sub_issues_summary.total/);
  });

  it("refuses to read an issue whose blockers GitHub would not list", async () => {
    // A 404 from a GitHub without dependencies is no answer, not an empty list.
    const issue = tracker(
      ok(JSON.stringify(restIssue())),
      ok("[]"),
      failedExecution("gh: Not Found (HTTP 404)"),
    ).getIssue(2);

    await expect(issue).rejects.toThrow(/HTTP 404/);
  });

  it("asks the collaborator-permission endpoint for a login's permission, as it answers it", async () => {
    expect(await tracker(ok("write\n")).permission("dependabot[bot]")).toBe("write");
    expect(calls[0]).toEqual([
      "api",
      "repos/{owner}/{repo}/collaborators/dependabot%5Bbot%5D/permission",
      "--jq",
      ".permission",
    ]);
  });

  it("answers nothing for a login GitHub answers with a 404", async () => {
    expect(await tracker(failedExecution("gh: Not Found (HTTP 404)")).permission("ghost")).toBeUndefined();
  });

  it("throws any other failure of the lookup rather than reading the login as untrusted", async () => {
    const permission = tracker(failedExecution("gh: Bad credentials (HTTP 401)")).permission("octocat");

    await expect(permission).rejects.toThrow(/HTTP 401/);
  });

  it("throws an answer that names no permission as GitHub's fault", async () => {
    const permission = tracker(ok("\n")).permission("octocat");

    await expect(permission).rejects.toBeInstanceOf(OutsideFault);
    await expect(permission).rejects.toThrow(/no permission for octocat/);
  });

  it("reads a number as an issue off REST's own issue", async () => {
    expect(await tracker(ok("false\n")).numberKind(2)).toBe("issue");
    expect(calls[0]).toEqual(["api", "repos/{owner}/{repo}/issues/2", "--jq", ".pull_request != null"]);
  });

  it("reads a number as a pull request where REST says it is one", async () => {
    expect(await tracker(ok("true\n")).numberKind(7)).toBe("pull-request");
  });

  it.each(["gh: Not Found (HTTP 404)", "gh: This issue was deleted (HTTP 410)"])(
    "reads a number as nothing where GitHub answers `%s`",
    async (answer) => {
      expect(await tracker(failedExecution(answer)).numberKind(99)).toBe("nothing");
    },
  );

  it("throws any other failure rather than calling the number nothing", async () => {
    const kind = tracker(failedExecution("gh: Bad credentials (HTTP 401)")).numberKind(2);

    await expect(kind).rejects.toThrow(/HTTP 401/);
  });

  it("reads candidates, their assignees and their open native blockers", async () => {
    const candidates = await tracker(
      ok(
        JSON.stringify([
          restIssue({ number: 4, title: "Planning guards", assignees: [{ login: "octocat" }] }),
          restIssue({ number: 5, title: "Fix Stage" }),
        ]),
      ),
      ok(JSON.stringify([restIssue({ number: 1 }), restIssue({ number: 2, state: "closed" })])),
      ok(JSON.stringify([restIssue({ number: 3, state: "closed" })])),
    ).listCandidates("ready-for-agent");

    expect(candidates).toEqual([
      { number: 4, title: "Planning guards", assignees: ["octocat"], openBlockers: 1 },
      { number: 5, title: "Fix Stage", assignees: [], openBlockers: 0 },
    ]);
  });

  it("counts blockers off each candidate's dependency list, not its summary counts", async () => {
    // The summary lags the list: a blocker added a moment ago is in the list
    // while the summary still counts none.
    const candidates = await tracker(
      ok(
        JSON.stringify([
          restIssue({
            number: 5,
            issue_dependencies_summary: { blocked_by: 0, total_blocked_by: 0 },
          }),
        ]),
      ),
      ok(JSON.stringify([restIssue({ number: 3 })])),
    ).listCandidates("ready-for-agent");

    expect(candidates[0]?.openBlockers).toBe(1);
    expect(calls[1]).toContain("repos/{owner}/{repo}/issues/5/dependencies/blocked_by");
  });

  it("counts a blocker whose state did not come back as open", async () => {
    // Reading it as closed would put a blocked Ticket on the Frontier (ADR-0003).
    const candidates = await tracker(
      ok(JSON.stringify([restIssue({ number: 5 })])),
      ok(JSON.stringify([{ number: 3 }])),
    ).listCandidates("ready-for-agent");

    expect(candidates[0]?.openBlockers).toBe(1);
  });

  it("asks the API for open issues with the label", async () => {
    await tracker(ok("[]")).listCandidates("ready-for-agent");

    expect(calls[0]).toEqual([
      "api",
      "--paginate",
      "--method",
      "GET",
      "repos/{owner}/{repo}/issues",
      "-F",
      "per_page=100",
      "-f",
      "state=open",
      "-f",
      "labels=ready-for-agent",
    ]);
  });

  it("drops the pull requests GitHub returns from the issue list", async () => {
    const candidates = await tracker(
      ok(
        JSON.stringify([
          restIssue({ number: 12, title: "A PR", pull_request: { url: "..." } }),
          restIssue({ number: 5, title: "A Ticket" }),
        ]),
      ),
      ok("[]"),
    ).listCandidates("ready-for-agent");

    expect(candidates.map((candidate) => candidate.number)).toEqual([5]);
    // No pull request's blockers are asked for either.
    expect(calls).toHaveLength(2);
  });

  it("reads every page of the workflow list, unwrapped, as each workflow's state by its path", async () => {
    const gh = tracker(
      ok(
        [
          JSON.stringify({ id: 1, path: ".github/workflows/ci.yml", state: "disabled_manually" }),
          JSON.stringify({ id: 2, path: ".github/workflows/wiki.yml", state: "active" }),
        ].join("\n") + "\n",
      ),
    );

    expect(await gh.workflowStates()).toEqual([
      { path: ".github/workflows/ci.yml", state: "disabled_manually" },
      { path: ".github/workflows/wiki.yml", state: "active" },
    ]);
    expect(calls[0]).toEqual([
      "api",
      "--paginate",
      "--method",
      "GET",
      "repos/{owner}/{repo}/actions/workflows",
      "-F",
      "per_page=100",
      "--jq",
      ".workflows[]",
    ]);
  });

  it("throws when the workflow list cannot be read", async () => {
    await expect(tracker(failedExecution("gh: Not Found (HTTP 404)")).workflowStates()).rejects.toThrow();
  });

  it("reads whether Actions is enabled for the repository", async () => {
    expect(await tracker(ok("false\n")).actionsEnabled()).toBe(false);
    expect(calls[0]).toEqual(["api", "repos/{owner}/{repo}/actions/permissions", "--jq", ".enabled"]);
    expect(await tracker(ok("true\n")).actionsEnabled()).toBe(true);
  });

  it("throws when the Actions permissions cannot be read", async () => {
    await expect(
      tracker(failedExecution("gh: Resource not accessible by integration (HTTP 403)")).actionsEnabled(),
    ).rejects.toThrow();
    await expect(tracker(ok("null\n")).actionsEnabled()).rejects.toThrow();
  });
});

describe("writing", () => {
  it("enables squash merging and names no other merge setting", async () => {
    await tracker(ok("")).enableSquashMerge();

    expect(calls[0]).toEqual([
      "api",
      "--method",
      "PATCH",
      "repos/{owner}/{repo}",
      "-F",
      "allow_squash_merge=true",
    ]);
    expect(calls[0]?.join(" ")).not.toMatch(/merge_commit|rebase_merge|delete_branch/);
  });

  it("switches on deleting a merged branch and names no other setting", async () => {
    await tracker(ok("")).enableDeleteBranchOnMerge();

    expect(calls[0]).toEqual([
      "api",
      "--method",
      "PATCH",
      "repos/{owner}/{repo}",
      "-F",
      "delete_branch_on_merge=true",
    ]);
  });

  it("reads whether a merged branch is deleted off the repository through REST", async () => {
    expect(await tracker(ok("true\n")).deletesBranchOnMerge()).toBe(true);
    expect(calls[0]).toEqual(["api", "repos/{owner}/{repo}", "--jq", ".delete_branch_on_merge"]);
  });

  it("reads a repository that keeps merged branches, or would not say, as not deleting them", async () => {
    expect(await tracker(ok("false\n")).deletesBranchOnMerge()).toBe(false);
    expect(await tracker(ok("null\n")).deletesBranchOnMerge()).toBe(false);
  });

  it("creates a label with its colour and description through REST", async () => {
    await tracker(ok("{}")).createLabel({
      name: "in-progress",
      color: "1d76db",
      description: "Claimed by a ticket-runner Run",
    });

    expect(calls[0]).toEqual([
      "api",
      "--method",
      "POST",
      "repos/{owner}/{repo}/labels",
      "-f",
      "name=in-progress",
      "-f",
      "color=1d76db",
      "-f",
      "description=Claimed by a ticket-runner Run",
    ]);
  });

  it("reports a label it made as created", async () => {
    const gh = tracker(ok('{"name":"in-progress"}'));

    expect(await gh.createLabel({ name: "in-progress", color: "1d76db", description: "" })).toBe(
      true,
    );
  });

  it("takes a label GitHub refuses as already there as present, and not created", async () => {
    // GitHub seeds a new repository's default labels a few seconds after it
    // exists, so one can arrive between the listing and the create.
    const gh = tracker(
      failedExecution("gh: Validation Failed (HTTP 422)", {
        stdout:
          '{"message":"Validation Failed","errors":[{"resource":"Label","code":"already_exists","field":"name"}],"documentation_url":"https://docs.github.com/rest/issues/labels#create-a-label","status":"422"}',
      }),
    );

    expect(await gh.createLabel({ name: "wontfix", color: "cfd3d7", description: "" })).toBe(false);
  });

  it("still fails a create GitHub refused as invalid for any other reason", async () => {
    const gh = tracker(
      failedExecution("gh: Validation Failed (HTTP 422)", {
        stdout:
          '{"message":"Validation Failed","errors":[{"resource":"Label","code":"invalid","field":"color"}],"status":"422"}',
      }),
    );

    await expect(
      gh.createLabel({ name: "wontfix", color: "nope", description: "" }),
    ).rejects.toThrow(/Validation Failed/);
  });

  it("still fails a create GitHub refused outright", async () => {
    const gh = tracker(failedExecution("gh: Resource not accessible by integration (HTTP 403)"));

    await expect(
      gh.createLabel({ name: "wontfix", color: "cfd3d7", description: "" }),
    ).rejects.toThrow(/HTTP 403/);
  });

  it("deletes a label through REST, and says it did", async () => {
    const gh = tracker(ok(""));

    expect(await gh.deleteLabel("in progress")).toBe(true);
    expect(calls[0]).toEqual([
      "api",
      "--method",
      "DELETE",
      "repos/{owner}/{repo}/labels/in%20progress",
    ]);
  });

  it("takes a label GitHub does not have as not deleted, rather than failing", async () => {
    const gh = tracker(failedExecution("gh: Not Found (HTTP 404)"));

    expect(await gh.deleteLabel("in-progress")).toBe(false);
  });

  it("still fails a label delete GitHub refused", async () => {
    const gh = tracker(failedExecution("gh: Resource not accessible by integration (HTTP 403)"));

    await expect(gh.deleteLabel("in-progress")).rejects.toThrow(/HTTP 403/);
  });

  it("lists the open pull requests by the branch each would merge", async () => {
    const gh = tracker(ok(JSON.stringify([{ number: 40, head: { ref: "agent/12-x" } }])));

    expect(await gh.openPullRequests()).toEqual([{ number: 40, head: "agent/12-x" }]);
    expect(calls[0]).toEqual([
      "api",
      "--paginate",
      "--method",
      "GET",
      "repos/{owner}/{repo}/pulls",
      "-F",
      "per_page=100",
      "-f",
      "state=open",
    ]);
  });

  it("assigns, unassigns and moves labels through REST", async () => {
    const gh = tracker(ok(assigned("octocat")), ok("{}"), ok("[]"), ok("[]"));
    await gh.assign(2, "octocat");
    await gh.unassign(2, "octocat");
    await gh.addLabel(2, "in-progress");
    await gh.removeLabel(2, "ready-for-agent");

    expect(calls).toEqual([
      ["api", "--method", "POST", "repos/{owner}/{repo}/issues/2/assignees", "-f", "assignees[]=octocat"],
      ["api", "--method", "DELETE", "repos/{owner}/{repo}/issues/2/assignees", "-f", "assignees[]=octocat"],
      ["api", "--method", "POST", "repos/{owner}/{repo}/issues/2/labels", "-f", "labels[]=in-progress"],
      ["api", "--method", "DELETE", "repos/{owner}/{repo}/issues/2/labels/ready-for-agent"],
    ]);
  });

  it("refuses an assignment GitHub answered with success but did not make", async () => {
    // A user who cannot be assigned is dropped without an error by REST.
    const gh = tracker(ok(JSON.stringify(restIssue({ assignees: [] }))));

    await expect(gh.assign(2, "octocat")).rejects.toThrow(/did not assign octocat to #2/);
  });

  it("takes an assignment GitHub reports under the login's own capitals", async () => {
    await expect(tracker(ok(assigned("OctoCat"))).assign(2, "octocat")).resolves.toBeUndefined();
  });

  it("names a label with spaces in the path it removes it by", async () => {
    await tracker(ok("[]")).removeLabel(2, "needs triage");

    expect(calls[0]?.at(-1)).toBe("repos/{owner}/{repo}/issues/2/labels/needs%20triage");
  });

  it("takes a label the issue does not wear as already removed", async () => {
    // `gh issue edit --remove-label` was a no-op there, and a Ticket must not
    // fail over a label somebody took off first.
    const gh = tracker(failedExecution("gh: Label does not exist (HTTP 404)"));

    await expect(gh.removeLabel(2, "ready-for-agent")).resolves.toBeUndefined();
  });

  it("still fails a removal GitHub refused for any other reason", async () => {
    const gh = tracker(failedExecution("gh: Not Found (HTTP 404)"));

    await expect(gh.removeLabel(2, "ready-for-agent")).rejects.toThrow(/Not Found/);
  });

  it("comments through REST with the body as a single field", async () => {
    await tracker(ok('{"id":99}')).comment(2, "<!-- ticket-runner:handoff -->\nline two");

    expect(calls[0]).toEqual([
      "api",
      "--method",
      "POST",
      "repos/{owner}/{repo}/issues/2/comments",
      "-f",
      "body=<!-- ticket-runner:handoff -->\nline two",
    ]);
  });

  it("reports the id of the comment it just posted, for editing later", async () => {
    const posted = await tracker(
      ok(JSON.stringify({ id: 5714903734, body: "<!-- ticket-runner:progress -->" })),
    ).comment(2, "<!-- ticket-runner:progress -->");

    expect(posted).toEqual({ id: "5714903734", body: "<!-- ticket-runner:progress -->" });
  });

  it("reports a comment with no id rather than failing, since an id costs an edit only", async () => {
    expect(await tracker(ok("{}")).comment(2, "body")).toEqual({ body: "body" });
  });

  it("edits a comment in place through the REST endpoint", async () => {
    await tracker(ok("")).updateComment("5714903734", "the table, one row longer");

    expect(calls[0]).toEqual([
      "api",
      "--method",
      "PATCH",
      "repos/{owner}/{repo}/issues/comments/5714903734",
      "-f",
      "body=the table, one row longer",
    ]);
  });

  it("replaces an issue body through REST, which is where the criteria are ticked", async () => {
    await tracker(ok("{}")).updateIssueBody(2, "- [x] it works");

    expect(calls[0]).toEqual([
      "api",
      "--method",
      "PATCH",
      "repos/{owner}/{repo}/issues/2",
      "-f",
      "body=- [x] it works",
    ]);
  });

  it("opens an issue for a Note through REST and reads its number off the answer", async () => {
    const issue = await tracker(
      ok(JSON.stringify({ number: 31, html_url: "https://github.com/acme/repo/issues/31" })),
    ).createIssue({
      title: "Nothing cleans up worktrees",
      body: "From #10 implement\n\nNothing cleans up worktrees.\n",
      labels: ["needs-triage"],
    });

    expect(issue).toEqual({ number: 31, url: "https://github.com/acme/repo/issues/31" });
    expect(calls[0]).toEqual([
      "api",
      "--method",
      "POST",
      "repos/{owner}/{repo}/issues",
      "-f",
      "title=Nothing cleans up worktrees",
      "-f",
      "body=From #10 implement\n\nNothing cleans up worktrees.\n",
      "-f",
      "labels[]=needs-triage",
    ]);
  });

  it("refuses an answer it cannot read an issue number from", async () => {
    await expect(
      tracker(ok(JSON.stringify({ html_url: "https://github.com/acme/repo/issues/31" }))).createIssue({
        title: "t",
        body: "b",
        labels: [],
      }),
    ).rejects.toThrow("could not read an issue number");
  });

  it("runs no gh subcommand that goes through GraphQL for any issue-side call", async () => {
    const gh = tracker(
      ok("octocat\n"),
      ok("[]"),
      ok("{}"),
      ok(JSON.stringify(restIssue())),
      ok("[]"),
      ok("[]"),
      ok(JSON.stringify({ number: 31, html_url: "https://github.com/acme/repo/issues/31" })),
      ok("[]"),
      ok(assigned("octocat")),
      ok("{}"),
      ok("[]"),
      ok("[]"),
      ok('{"id":1}'),
      ok("{}"),
      ok("{}"),
    );
    await gh.authentication();
    await gh.listLabels();
    await gh.createLabel({ name: "x", color: "ffffff", description: "" });
    await gh.getIssue(2);
    await gh.createIssue({ title: "t", body: "b", labels: [] });
    await gh.listCandidates("ready-for-agent");
    await gh.assign(2, "octocat");
    await gh.unassign(2, "octocat");
    await gh.addLabel(2, "x");
    await gh.removeLabel(2, "x");
    await gh.comment(2, "b");
    await gh.updateComment("1", "b");
    await gh.updateIssueBody(2, "b");

    expect(calls.filter((args) => args[0] !== "api" || args.includes("graphql"))).toEqual([]);
  });

  it("runs no gh subcommand that goes through GraphQL for the current user, the default branch or the merge settings", async () => {
    const gh = tracker(ok("octocat\n"), ok("main\n"), ok("{}"), ok("true\n"), ok("{}"));
    await gh.currentUser();
    await gh.defaultBranch();
    await gh.enableSquashMerge();
    await gh.deletesBranchOnMerge();
    await gh.enableDeleteBranchOnMerge();

    expect(calls.filter((args) => args[0] !== "api" || args.includes("graphql"))).toEqual([]);
  });
});

describe("pull requests", () => {
  /** A pull request as REST reports it, with whatever the test sets over it. */
  const restPullRequest = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
      number: 12,
      html_url: "https://github.com/acme/repo/pull/12",
      node_id: "PR_kw12",
      draft: false,
      head: { sha: "abc123" },
      ...overrides,
    });

  const opened = (draft: boolean) =>
    tracker(ok(restPullRequest({ draft }))).createPullRequest({
      base: "main",
      head: "agent/2-skeleton",
      title: "Skeleton (#2)",
      body: "Closes #2",
      draft,
    });

  it("opens a pull request against the base branch it is given through REST and reads its number off the answer", async () => {
    const pr = await opened(false);

    expect(pr).toEqual({ number: 12, url: "https://github.com/acme/repo/pull/12" });
    expect(calls[0]).toEqual([
      "api",
      "--method",
      "POST",
      "repos/{owner}/{repo}/pulls",
      "-f",
      "base=main",
      "-f",
      "head=agent/2-skeleton",
      "-f",
      "title=Skeleton (#2)",
      "-f",
      "body=Closes #2",
      "-F",
      "draft=false",
    ]);
  });

  it("opens a draft pull request when the Ticket is being handed off", async () => {
    await opened(true);

    expect(calls[0]?.slice(-2)).toEqual(["-F", "draft=true"]);
  });

  it("refuses an answer it cannot read a pull request number from", async () => {
    await expect(
      tracker(ok(JSON.stringify({ message: "Validation Failed" }))).createPullRequest({
        base: "main",
        head: "agent/2-skeleton",
        title: "Skeleton (#2)",
        body: "Closes #2",
        draft: false,
      }),
    ).rejects.toThrow("could not read a pull request number");
  });

  it("rewrites the body of a pull request a second pass re-graded through REST", async () => {
    await tracker(ok("{}")).updatePullRequestBody(12, "Closes #2\n\n**Verdict:** 2 met");

    expect(calls[0]).toEqual([
      "api",
      "--method",
      "PATCH",
      "repos/{owner}/{repo}/pulls/12",
      "-f",
      "body=Closes #2\n\n**Verdict:** 2 met",
    ]);
  });

  it("retitles a pull request a later Stage answered a new title for through REST", async () => {
    await tracker(ok("{}")).updatePullRequestTitle(12, "feat(cli): title the branch");

    expect(calls[0]).toEqual([
      "api",
      "--method",
      "PATCH",
      "repos/{owner}/{repo}/pulls/12",
      "-f",
      "title=feat(cli): title the branch",
    ]);
  });

  it("squash-merges through REST with the subject and body the pipeline composed", async () => {
    await tracker(ok("{}")).squashMerge(12, {
      subject: "feat(cli): add a flag",
      body: "Closes #2\n\nVerdict: 1 met · 0 unmet · 0 unverifiable\n",
    });

    expect(calls[0]).toEqual([
      "api",
      "--method",
      "PUT",
      "repos/{owner}/{repo}/pulls/12/merge",
      "-f",
      "merge_method=squash",
      "-f",
      "commit_title=feat(cli): add a flag",
      "-f",
      "commit_message=Closes #2\n\nVerdict: 1 met · 0 unmet · 0 unverifiable\n",
    ]);
  });

  describe("on a workstation", () => {
    const workstation = (...queued: Execution[]) =>
      trackerWith({ host: "workstation" }, ...queued);

    it("reads the pull request's state through REST, then converts it to a draft through GraphQL", async () => {
      await workstation(ok(restPullRequest({ draft: false })), ok("{}")).convertPullRequestToDraft(12);

      expect(calls[0]).toEqual(["api", "repos/{owner}/{repo}/pulls/12"]);
      expect(calls[1]?.slice(0, 2)).toEqual(["api", "graphql"]);
      expect(calls[1]?.join(" ")).toContain("convertPullRequestToDraft");
      expect(calls[1]).toContain("id=PR_kw12");
    });

    it("takes a drafted pull request back out of draft through GraphQL", async () => {
      await workstation(ok(restPullRequest({ draft: true })), ok("{}")).markPullRequestReady(12);

      expect(calls[1]?.slice(0, 2)).toEqual(["api", "graphql"]);
      expect(calls[1]?.join(" ")).toContain("markPullRequestReadyForReview");
      expect(calls[1]).toContain("id=PR_kw12");
    });
  });

  describe("on a cloud Host", () => {
    const cloud = (...queued: Execution[]) => trackerWith({ host: "cloud" }, ...queued);

    it("converts a pull request to a draft through the proxy's own route", async () => {
      await cloud(ok(restPullRequest({ draft: false })), ok("{}")).convertPullRequestToDraft(12);

      expect(calls[1]).toEqual([
        "api",
        "--method",
        "POST",
        "repos/{owner}/{repo}/pulls/12/ccr/convert_to_draft",
      ]);
    });

    it("takes a drafted pull request back out of draft through the proxy's own route", async () => {
      await cloud(ok(restPullRequest({ draft: true })), ok("{}")).markPullRequestReady(12);

      expect(calls[1]).toEqual([
        "api",
        "--method",
        "POST",
        "repos/{owner}/{repo}/pulls/12/ccr/ready_for_review",
      ]);
    });
  });

  it.each<HostKind>(["workstation", "cloud"])(
    "leaves a pull request already in the state asked for as it is, on a %s",
    async (host) => {
      const gh = trackerWith(
        { host },
        ok(restPullRequest({ draft: false })),
        ok(restPullRequest({ draft: true })),
      );

      await gh.markPullRequestReady(12);
      await gh.convertPullRequestToDraft(12);

      expect(calls).toEqual([
        ["api", "repos/{owner}/{repo}/pulls/12"],
        ["api", "repos/{owner}/{repo}/pulls/12"],
      ]);
    },
  );

  it("fails a draft or ready GitHub refused rather than handing off as if it held", async () => {
    await expect(
      trackerWith(
        { host: "cloud" },
        ok(restPullRequest({ draft: false })),
        failedExecution("HTTP 404"),
      ).convertPullRequestToDraft(12),
    ).rejects.toThrow();
  });

  /** Every pull-request call of the port once, and the release list, on `host`. */
  async function everyPullRequestCall(host: HostKind) {
    const gh = trackerWith(
      { host },
      ok(restPullRequest()),
      ok("{}"),
      ok("{}"),
      ok(restPullRequest({ draft: false })),
      ok("{}"),
      ok(restPullRequest({ draft: true })),
      ok("{}"),
      ok(restPullRequest()),
      ok(JSON.stringify({ name: "ci", status: "completed", conclusion: "success" })),
      ok(""),
      ok("{}"),
      ok("[]"),
    );
    await gh.createPullRequest({ base: "main", head: "b", title: "t", body: "b", draft: false });
    await gh.updatePullRequestBody(12, "b");
    await gh.updatePullRequestTitle(12, "t");
    await gh.convertPullRequestToDraft(12);
    await gh.markPullRequestReady(12);
    expect(await gh.waitForCi(12, 60_000, CAN_RUN)).toEqual({ state: "passed" });
    await gh.squashMerge(12, { subject: "s", body: "b" });
    await gh.latestVersionTag("acme/repo");
    expect(calls).toHaveLength(12);
  }

  /** The calls that are not `gh api` REST: another subcommand, or GraphQL. */
  const notRest = () => calls.filter((args) => args[0] !== "api" || args.includes("graphql"));

  it("runs nothing but REST for any pull-request call on a cloud Host", async () => {
    await everyPullRequestCall("cloud");

    expect(notRest()).toEqual([]);
  });

  it("runs GraphQL for draft and ready alone on a workstation", async () => {
    await everyPullRequestCall("workstation");

    expect(notRest().map((args) => args[1])).toEqual(["graphql", "graphql"]);
  });
});

describe("waiting for CI", () => {
  /** The head commit every pull request here points at. */
  const HEAD = "abc123";

  /**
   * One reading: the head commit's check runs and commit statuses, and what
   * the pull request says of merging it, as far as GitHub has worked it out.
   */
  interface Reading {
    runs?: object[];
    statuses?: object[];
    mergeable?: boolean | null;
    mergeable_state?: string;
  }

  /** What `gh --paginate --jq '.key[]'` prints: one entry per line. */
  const lines = (entries: object[]) => entries.map((entry) => JSON.stringify(entry)).join("\n");

  /** An Actions job's check run, in the state a `gh pr checks` bucket names. */
  const run = (bucket: string, i = 0) => {
    const [status, conclusion] = {
      pass: ["completed", "success"],
      fail: ["completed", "failure"],
      cancel: ["completed", "cancelled"],
      skipping: ["completed", "skipped"],
      pending: ["in_progress", null],
    }[bucket] as [string, string | null];
    return {
      name: `check-${i}`,
      status,
      conclusion,
      details_url: `https://github.com/acme/repo/actions/runs/99/job/${100 + i}`,
      html_url: `https://github.com/acme/repo/runs/${100 + i}`,
    };
  };

  const checks = (...buckets: string[]): Reading => ({
    runs: buckets.map((bucket, i) => run(bucket, i)),
  });

  /** GitHub would not answer for the commit's checks. */
  const UNANSWERED = "unanswered" as const;
  /** How it would not: a refusal, which is not GitHub failing on its own side. */
  const REFUSED = "gh: Resource not accessible by integration (HTTP 403)";

  const log = (count: number) =>
    Array.from({ length: count }, (_, i) => `step line ${i + 1}`).join("\n");

  /**
   * A `gh` answered by what each call asks for: the pull request and the head
   * commit's checks — one reading after another, taken as the pull request is
   * read, the last repeating — or a job's log out of `logs`, where a job not
   * named has none.
   */
  function answering(
    readings: (Reading | typeof UNANSWERED)[],
    logs: Record<string, Execution | Error> = {},
  ): RunProcess {
    const queue = [...readings];
    let current: Reading | typeof UNANSWERED = {};
    return async (_command: string, args: string[]) => {
      calls.push(args);
      const path = args.find((arg) => arg.startsWith("repos/")) ?? "";
      if (path === "repos/{owner}/{repo}/pulls/12") {
        current = (queue.length > 1 ? queue.shift() : queue[0]) ?? {};
        const mergeability =
          current === UNANSWERED
            ? {}
            : { mergeable: current.mergeable, mergeable_state: current.mergeable_state };
        return ok(JSON.stringify({ number: 12, draft: false, head: { sha: HEAD }, ...mergeability }));
      }
      if (path.endsWith("/check-runs")) {
        return current === UNANSWERED ? failedExecution(REFUSED) : ok(lines(current.runs ?? []));
      }
      if (path.endsWith("/status")) {
        return current === UNANSWERED
          ? failedExecution(REFUSED)
          : ok(lines(current.statuses ?? []));
      }
      const job = /actions\/jobs\/(\d+)\/logs$/.exec(path)?.[1];
      if (job !== undefined) {
        const answer = logs[job];
        if (answer instanceof Error) throw answer;
        return answer ?? failedExecution("HTTP 404");
      }
      throw new Error(`unexpected gh call: ${args.join(" ")}`);
    };
  }

  /** A tracker over {@link answering}; grace is off unless asked for. */
  function ci(
    options: GhTrackerOptions,
    readings: (Reading | typeof UNANSWERED)[],
    logs: Record<string, Execution | Error> = {},
  ) {
    return new GhTracker({
      run: answering(readings, logs),
      sleep: async () => {},
      pollIntervalMs: 0,
      checksGraceMs: 0,
      ...options,
    });
  }

  /** How many times the head commit's checks were read. */
  const readingsTaken = () => calls.filter((args) => args.some((arg) => arg.endsWith("/check-runs"))).length;

  /** What the fix Stage is told in place of check-0's log. */
  const UNAVAILABLE =
    "(the log was unavailable; the job is at https://github.com/acme/repo/actions/runs/99/job/100)";

  const excerptOf = (outcome: unknown) => (outcome as { excerpt: string }).excerpt;

  it("reads the head commit's check runs and status through REST", async () => {
    await ci({}, [checks("pass")]).waitForCi(12, 60_000, CAN_RUN);

    expect(calls).toEqual([
      ["api", "repos/{owner}/{repo}/pulls/12"],
      [
        "api",
        "--paginate",
        "--method",
        "GET",
        `repos/{owner}/{repo}/commits/${HEAD}/check-runs`,
        "-F",
        "per_page=100",
        "--jq",
        ".check_runs[]",
      ],
      [
        "api",
        "--paginate",
        "--method",
        "GET",
        `repos/{owner}/{repo}/commits/${HEAD}/status`,
        "-F",
        "per_page=100",
        "--jq",
        ".statuses[]",
      ],
    ]);
  });

  it("passes once every check is in the pass bucket", async () => {
    expect(await ci({}, [checks("pass", "skipping")]).waitForCi(12, 60_000, CAN_RUN)).toEqual({
      state: "passed",
    });
  });

  it("counts a neutral check run as skipped, not as pending", async () => {
    const neutral = { ...run("pass"), conclusion: "neutral" };

    expect(await ci({}, [{ runs: [neutral] }]).waitForCi(12, 60_000, CAN_RUN)).toEqual({ state: "passed" });
  });

  it("polls while checks are pending and passes when they finish", async () => {
    const outcome = await ci({}, [checks("pending"), checks("pass")]).waitForCi(12, 60_000, CAN_RUN);

    expect(outcome).toEqual({ state: "passed" });
    expect(readingsTaken()).toBe(2);
  });

  it("asks again of a head commit GitHub would not report, and times out when it never does", async () => {
    let now = 0;
    const gh = new GhTracker({
      run: async (_command: string, args: string[]) => {
        calls.push(args);
        return failedExecution("gh: Not Found (HTTP 404)");
      },
      now: () => now,
      sleep: async (ms) => void (now += ms),
      pollIntervalMs: 60_000,
      checksGraceMs: 0,
    });

    expect(await gh.waitForCi(12, 5 * 60_000, CAN_RUN)).toEqual({ state: "timed-out" });
    expect(calls.length).toBe(6);
  });

  it.each([
    ["timed_out", "failed"],
    ["action_required", "failed"],
    ["startup_failure", "failed"],
    ["cancelled", "cancelled"],
  ])("reports a check run that concluded %s as %s", async (conclusion, word) => {
    const outcome = await ci({}, [{ runs: [{ ...run("fail"), conclusion }] }]).waitForCi(12, 60_000, CAN_RUN);

    expect(outcome).toMatchObject({ state: "failed", summary: `check-0 ${word}` });
  });

  it("counts a commit status as a check, in the same buckets", async () => {
    const status = (state: string) => ({
      context: "ci/legacy",
      state,
      target_url: "https://ci.example.com/build/1",
    });

    expect(await ci({}, [{ statuses: [status("success")] }]).waitForCi(12, 60_000, CAN_RUN)).toEqual({
      state: "passed",
    });
    expect(
      await ci({}, [{ statuses: [status("pending")] }, { statuses: [status("error")] }]).waitForCi(
        12,
        60_000, CAN_RUN,
      ),
    ).toEqual({ state: "failed", summary: "ci/legacy failed", excerpt: "" });
  });

  it("names the failing checks", async () => {
    const outcome = await ci({}, [checks("pass", "fail")], {
      "101": ok("Run tests\n##[error]assertion failed"),
    }).waitForCi(12, 60_000, CAN_RUN);

    expect(outcome).toEqual({
      state: "failed",
      summary: "check-1 failed",
      excerpt: "check-1\nRun tests\n##[error]assertion failed",
    });
  });

  it("fetches the failing check's Actions job log through REST", async () => {
    await ci({}, [checks("pass", "fail")], { "101": ok("boom") }).waitForCi(12, 60_000, CAN_RUN);

    expect(calls.at(-1)).toEqual(["api", "repos/{owner}/{repo}/actions/jobs/101/logs"]);
  });

  it("keeps the log up to the last error, not the cleanup the runner printed after it", async () => {
    const outcome = await ci({}, [checks("fail")], {
      "100": ok(
        [
          "Run npm test",
          "assertion failed",
          "##[error]Process completed with exit code 1.",
          "Post job cleanup.",
          "Cleaning up orphan processes",
        ].join("\n"),
      ),
    }).waitForCi(12, 60_000, CAN_RUN);

    expect(excerptOf(outcome)).toBe(
      "check-0\nRun npm test\nassertion failed\n##[error]Process completed with exit code 1.",
    );
  });

  it("keeps the tail of a long log and says how much it dropped", async () => {
    const outcome = await ci({}, [checks("fail")], { "100": ok(log(60)) }).waitForCi(12, 60_000, CAN_RUN);

    const excerpt = excerptOf(outcome);
    expect(excerpt).toContain("(20 earlier lines omitted)");
    expect(excerpt).toContain("step line 60");
    expect(excerpt).not.toContain("step line 20\n");
    expect(excerpt.split("\n")).toHaveLength(42);
  });

  it("does not say it dropped anything from a log that fits", async () => {
    const outcome = await ci({}, [checks("fail")], { "100": ok(log(3)) }).waitForCi(12, 60_000, CAN_RUN);

    expect(excerptOf(outcome)).toBe(`check-0\n${log(3)}`);
  });

  it("still reports the failure when the check is not an Actions job", async () => {
    const vercel = {
      name: "vercel",
      status: "completed",
      conclusion: "failure",
      details_url: "https://vercel.com/x/y",
    };
    const outcome = await ci({}, [{ runs: [vercel] }]).waitForCi(12, 60_000, CAN_RUN);

    expect(outcome).toEqual({ state: "failed", summary: "vercel failed", excerpt: "" });
    expect(calls.some((args) => args.some((arg) => arg.includes("/logs")))).toBe(false);
  });

  it("carries on without the log when it cannot be fetched, naming where the job is", async () => {
    const outcome = await ci({}, [checks("fail")], {
      "100": failedExecution("HTTP 403: host not allowed"),
    }).waitForCi(12, 60_000, CAN_RUN);

    expect(outcome).toEqual({
      state: "failed",
      summary: "check-0 failed",
      excerpt: `check-0\n${UNAVAILABLE}`,
    });
  });

  it("carries on without the log when fetching it throws", async () => {
    const outcome = await ci({}, [checks("fail")], { "100": new Error("spawn gh ENOENT") }).waitForCi(
      12,
      60_000, CAN_RUN,
    );

    expect(excerptOf(outcome)).toContain("the log was unavailable");
  });

  it("calls an empty log unavailable too", async () => {
    const outcome = await ci({}, [checks("cancel")], { "100": ok("") }).waitForCi(12, 60_000, CAN_RUN);

    expect(outcome).toEqual({
      state: "failed",
      summary: "check-0 cancelled",
      excerpt: `check-0\n${UNAVAILABLE}`,
    });
  });

  it("fetches the Actions job's log past checks that have none", async () => {
    const external = (name: string) => ({
      name,
      status: "completed",
      conclusion: "failure",
      details_url: `https://${name}.example.com/x/y`,
    });
    const outcome = await ci(
      {},
      [
        {
          runs: [
            external("vercel"),
            external("codecov"),
            external("netlify"),
            {
              ...run("fail"),
              name: "build",
              details_url: "https://github.com/acme/repo/actions/runs/99/job/7",
            },
          ],
        },
      ],
      { "7": ok("boom") },
    ).waitForCi(12, 60_000, CAN_RUN);

    expect(excerptOf(outcome)).toBe("build\nboom");
  });

  it("keeps the tail of one line too long to carry whole", async () => {
    const outcome = await ci({}, [checks("fail")], {
      "100": ok(`${"x".repeat(5_000)}assertion failed`),
    }).waitForCi(12, 60_000, CAN_RUN);

    const excerpt = excerptOf(outcome);
    expect(excerpt).toContain("(the start of this line omitted)");
    expect(excerpt).toMatch(/assertion failed$/);
    expect(excerpt.length).toBeLessThan(4_100);
  });

  it.each([
    ["fits both caps", "FAIL src/date.test.ts\n  expected 2026 to be 2025"],
    ["runs past the line cap", log(60)],
    ["runs past the character cap", Array.from({ length: 60 }, (_, i) => `${i} ${"y".repeat(2_100)}`).join("\n")],
    ["is one line too long to carry whole", `${"x".repeat(5_000)}assertion failed`],
    ["starts with a blank line", `\n${log(60)}`],
    ["starts with a newline, as vitest's does", "\n RUN  v3.2.7 /repo\n\n FAIL src/date.test.ts"],
    ["starts indented", "   indented first line\nsecond"],
    ["has cleanup after an Actions error", "Run npm test\n##[error]Process completed with exit code 1.\nPost job cleanup."],
  ])("keeps the tail a failing base branch's Note quotes, for a log that %s", async (_, output) => {
    const outcome = await ci({}, [checks("fail")], { "100": ok(output) }).waitForCi(12, 60_000, CAN_RUN);
    const note = failingBaseNote({
      origin: 6,
      baseBranch: "main",
      branch: "agent/6-x",
      commit: "1a2b3c4d",
      command: "npm test",
      output,
      timedOut: false,
      onBranch: { point: "ci", summary: "check-0 failed", excerpt: "" },
    });

    const excerptTail = excerptOf(outcome).replace(/^check-0\n/, "");
    expect(note).toContain(`\n\`\`\`\n${excerptTail}\n\`\`\`\n`);
  });

  it("caps how many failing jobs it fetches a log for", async () => {
    const outcome = await ci({}, [checks("fail", "fail", "fail", "fail")], {
      "100": ok("first"),
      "101": ok("second"),
      "102": ok("third"),
      "103": ok("fourth"),
    }).waitForCi(12, 60_000, CAN_RUN);

    expect(excerptOf(outcome)).not.toContain("fourth");
    expect(calls.filter((args) => args.some((arg) => arg.endsWith("/logs")))).toHaveLength(3);
  });

  it("never fetches a log while the checks are still pending", async () => {
    await ci({}, [checks("pending"), checks("fail")], { "100": ok("boom") }).waitForCi(12, 60_000, CAN_RUN);

    const logFetches = calls.flatMap((args, i) => (args.some((arg) => arg.endsWith("/logs")) ? [i] : []));
    expect(logFetches).toEqual([calls.length - 1]);
    expect(readingsTaken()).toBe(2);
  });

  it("reports a pull request with no checks rather than treating it as green", async () => {
    expect(await ci({}, [{}]).waitForCi(12, 60_000, CAN_RUN)).toEqual({ state: "none" });
  });

  it("asks again of checks GitHub would not list, as of pending ones, and reads the list once it comes", async () => {
    const outcome = await ci({}, [UNANSWERED, UNANSWERED, {}]).waitForCi(12, 60_000, CAN_RUN);

    expect(outcome).toEqual({ state: "none" });
    expect(readingsTaken()).toBe(3);
  });

  it("times out on checks GitHub never lists rather than reading them as none", async () => {
    const outcome = await ci({ ...waitingClock(), pollIntervalMs: 60_000 }, [UNANSWERED]).waitForCi(
      12,
      5 * 60_000,
      CAN_RUN,
    );

    expect(outcome).toEqual({ state: "timed-out" });
  });

  it("times out on checks GitHub never lists even when no workflow can run", async () => {
    const outcome = await ci({ ...waitingClock(), pollIntervalMs: 60_000 }, [UNANSWERED]).waitForCi(
      12,
      5 * 60_000,
      { workflowsCanRun: false },
    );

    expect(outcome).toEqual({ state: "timed-out" });
  });

  it("asks again of checks GitHub would not list on a pull request it finds conflicting", async () => {
    const outcome = await ci({}, [UNANSWERED, { mergeable: false, mergeable_state: "dirty" }]).waitForCi(
      12,
      60_000,
      CAN_RUN,
    );

    expect(outcome).toEqual({ state: "conflicting" });
    expect(readingsTaken()).toBe(2);
  });

  it("reads checks again that came back unreadable once", async () => {
    const gh = trackerWith(
      {},
      ok(JSON.stringify({ number: 12, head: { sha: HEAD } })),
      ok("not json"),
      ok(lines([run("pass")])),
      ok(""),
    );

    expect(await gh.waitForCi(12, 60_000, CAN_RUN)).toEqual({ state: "passed" });
  });

  it("refuses check output that stays unreadable as GitHub's fault", async () => {
    const gh = trackerWith(
      {},
      ok(JSON.stringify({ number: 12, head: { sha: HEAD } })),
      ...Array.from({ length: GITHUB_RETRY_DELAYS_MS.length + 1 }, () => ok("not json")),
    );

    const waiting = gh.waitForCi(12, 60_000, CAN_RUN);

    await expect(waiting).rejects.toBeInstanceOf(OutsideFault);
    await expect(waiting).rejects.toThrow("not complete JSON");
  });

  it("refuses a head commit GitHub keeps failing to report as GitHub's fault, not as no checks", async () => {
    const gh = trackerWith(
      {},
      ...Array.from({ length: GITHUB_RETRY_DELAYS_MS.length + 1 }, () =>
        failedExecution("gh: Bad Gateway (HTTP 502)"),
      ),
    );

    await expect(gh.waitForCi(12, 60_000, CAN_RUN)).rejects.toMatchObject({
      side: "github",
      line: "gh: Bad Gateway (HTTP 502)",
    });
  });

  /** A clock that advances by `stepMs` every time it is read. */
  const ticking = (stepMs: number) => {
    let t = 0;
    return () => (t += stepMs);
  };

  it("keeps waiting while GitHub has not registered the checks yet", async () => {
    const outcome = await ci({ now: ticking(1_000), checksGraceMs: 120_000 }, [
      {},
      {},
      checks("pass"),
    ]).waitForCi(12, 60_000 * 30, CAN_RUN);

    expect(outcome).toEqual({ state: "passed" });
    expect(readingsTaken()).toBe(3);
  });

  it("reports no checks once the grace period has passed", async () => {
    const outcome = await ci({ now: ticking(50_000), checksGraceMs: 120_000 }, [{}]).waitForCi(
      12,
      60_000 * 30, CAN_RUN,
    );

    expect(outcome).toEqual({ state: "none" });
    expect(readingsTaken()).toBeGreaterThan(1);
    expect(readingsTaken()).toBeLessThan(4);
  });

  it("reports no checks at the first reading when no workflow can run, whatever the grace", async () => {
    const outcome = await ci({ now: ticking(1_000), checksGraceMs: 120_000 }, [
      {},
      checks("pass"),
    ]).waitForCi(12, 60_000 * 30, { workflowsCanRun: false });

    expect(outcome).toEqual({ state: "none" });
    expect(readingsTaken()).toBe(1);
  });

  it("waits for checks already registered at the first reading when no workflow can run", async () => {
    const outcome = await ci({ now: ticking(1_000), checksGraceMs: 120_000 }, [
      checks("pending"),
      checks("pending"),
      checks("pass"),
    ]).waitForCi(12, 60_000 * 30, { workflowsCanRun: false });

    expect(outcome).toEqual({ state: "passed" });
    expect(readingsTaken()).toBe(3);
  });

  it("reports no checks at the first reading when the grace is zero", async () => {
    const outcome = await ci({ now: () => 0, checksGraceMs: 0 }, [{}, checks("pass")]).waitForCi(
      12,
      60_000 * 30, CAN_RUN,
    );

    expect(outcome).toEqual({ state: "none" });
    expect(readingsTaken()).toBe(1);
  });

  /** What GitHub says of a pull request that conflicts with its base. */
  const CONFLICTING = { mergeable: false, mergeable_state: "dirty" } as const;

  /** What GitHub says of a pull request whose mergeability it has not worked out yet. */
  const UNSETTLED = { mergeable: null, mergeable_state: "unknown" } as const;

  it("reports a pull request GitHub finds conflicting without waiting out the grace period", async () => {
    const outcome = await ci({ now: ticking(1_000), checksGraceMs: 120_000 }, [
      CONFLICTING,
    ]).waitForCi(12, 60_000 * 30, CAN_RUN);

    expect(outcome).toEqual({ state: "conflicting" });
    expect(readingsTaken()).toBe(1);
  });

  it("keeps waiting while GitHub has not worked out whether the pull request conflicts", async () => {
    const outcome = await ci({ now: ticking(1_000), checksGraceMs: 120_000 }, [
      UNSETTLED,
      UNSETTLED,
      CONFLICTING,
    ]).waitForCi(12, 60_000 * 30, CAN_RUN);

    expect(outcome).toEqual({ state: "conflicting" });
    expect(readingsTaken()).toBe(3);
  });

  it("reports no checks for a pull request GitHub never settled on, once the grace period has passed", async () => {
    const outcome = await ci({ now: ticking(50_000), checksGraceMs: 120_000 }, [
      UNSETTLED,
    ]).waitForCi(12, 60_000 * 30, CAN_RUN);

    expect(outcome).toEqual({ state: "none" });
  });

  it("reports no checks for a pull request that merges cleanly", async () => {
    const outcome = await ci({ now: ticking(50_000), checksGraceMs: 120_000 }, [
      { mergeable: true, mergeable_state: "clean" },
    ]).waitForCi(12, 60_000 * 30, CAN_RUN);

    expect(outcome).toEqual({ state: "none" });
    expect(readingsTaken()).toBeGreaterThan(1);
  });

  it("reads the checks of a pull request that has them, conflicting or not", async () => {
    expect(await ci({}, [{ ...checks("pass"), ...CONFLICTING }]).waitForCi(12, 60_000, CAN_RUN)).toEqual({
      state: "passed",
    });
  });

  /** A clock that only moves when the wait sleeps, so a test's minutes are the wait's. */
  const waitingClock = () => {
    let elapsedMs = 0;
    return {
      now: () => elapsedMs,
      sleep: async (ms: number) => {
        elapsedMs += ms;
      },
    };
  };

  it("grades a pull request on checks GitHub registers four minutes into the wait", async () => {
    const outcome = await ci(
      { ...waitingClock(), pollIntervalMs: 60_000, checksGraceMs: 5 * 60_000 },
      [{}, {}, {}, {}, checks("pass")],
    ).waitForCi(12, 60_000 * 30, CAN_RUN);

    expect(outcome).toEqual({ state: "passed" });
    expect(readingsTaken()).toBe(5);
  });

  it("falls back to a five-minute grace when the caller sets none", async () => {
    const outcome = await new GhTracker({
      run: answering([{}]),
      ...waitingClock(),
      pollIntervalMs: 120_000,
    }).waitForCi(12, 60_000 * 30, CAN_RUN);

    // The sixth minute is past the grace; the fourth reading is the first to be
    // taken there, so it is the one reported rather than waited out.
    expect(outcome).toEqual({ state: "none" });
    expect(readingsTaken()).toBe(4);
  });

  it("never lets the grace period outlive the CI timeout", async () => {
    const outcome = await ci({ now: ticking(1_000), checksGraceMs: 120_000 }, [{}]).waitForCi(
      12,
      1_500, CAN_RUN,
    );

    expect(outcome).toEqual({ state: "none" });
  });

  it("gives up when the checks stay pending past the timeout", async () => {
    const outcome = await ci({}, [checks("pending")]).waitForCi(12, 0, CAN_RUN);

    expect(outcome).toEqual({ state: "timed-out" });
    expect(readingsTaken()).toBe(1);
  });
});

describe("GitHub failing on its own side", () => {
  const BAD_GATEWAY = "gh: Bad Gateway (HTTP 502)";
  /** Every try a call gets: the first, and one after each wait. */
  const TRIES = GITHUB_RETRY_DELAYS_MS.length + 1;
  const failing = (output: string, count = TRIES) =>
    Array.from({ length: count }, () => failedExecution(output));

  let waits: number[];
  /** A tracker that records how long it was told to wait between tries. */
  const timed = (...queued: Execution[]) => trackerWith({ sleep: async (ms) => void waits.push(ms) }, ...queued);

  beforeEach(() => {
    waits = [];
  });

  it("tries a read again after a 5xx, with backoff, and answers with what came back", async () => {
    const gh = timed(failedExecution(BAD_GATEWAY), failedExecution("gh: Server Error (HTTP 500)"), ok("octocat\n"));

    expect(await gh.currentUser()).toBe("octocat");
    expect(calls).toHaveLength(3);
    expect(waits).toEqual(GITHUB_RETRY_DELAYS_MS.slice(0, 2));
  });

  it("waits about a minute in all before a read counts as failed", () => {
    const total = GITHUB_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);

    expect(total).toBeGreaterThanOrEqual(50_000);
    expect(total).toBeLessThanOrEqual(70_000);
  });

  it("throws a read that fails every try as GitHub's fault, naming the command and its one line", async () => {
    const gh = timed(...failing(BAD_GATEWAY));

    const reading = gh.currentUser();

    await expect(reading).rejects.toBeInstanceOf(OutsideFault);
    await expect(reading).rejects.toMatchObject({
      side: "github",
      command: "gh api user --jq .login",
      line: BAD_GATEWAY,
    });
    expect(calls).toHaveLength(TRIES);
    expect(waits).toEqual(GITHUB_RETRY_DELAYS_MS);
  });

  it("gives a fault whose standard error runs to several lines the command as its one line", async () => {
    const gh = timed(...failing(`${BAD_GATEWAY}\nsecond line`));

    await expect(gh.currentUser()).rejects.toMatchObject({
      side: "github",
      line: "`gh api user --jq .login` exited 1",
    });
  });

  it("tries a read again whose answer is not complete JSON", async () => {
    const gh = timed(
      ok('{"number": 2, "title": "Skel'),
      ok(JSON.stringify(restIssue())),
      ok("[]"),
      ok("[]"),
    );

    expect((await gh.getIssue(2)).title).toBe("Skeleton");
    expect(waits).toHaveLength(1);
  });

  it("throws an answer that is never complete JSON as GitHub's fault, the parse error its one line", async () => {
    const gh = timed(...Array.from({ length: TRIES }, () => ok('{"number": 2')));

    const reading = gh.getIssue(2);

    await expect(reading).rejects.toMatchObject({ side: "github" });
    const fault = (await reading.catch((error: unknown) => error)) as OutsideFault;
    expect(fault.message.split("\n")[0]).toBe(fault.line);
    expect(fault.line).toMatch(/JSON/);
    expect(fault.message.split("\n")[1]).toMatch(
      /^`gh api .*` answered with a response that is not complete JSON$/,
    );
    expect(calls).toHaveLength(TRIES);
  });

  it("tries a read again that gh could not parse itself", async () => {
    const gh = timed(failedExecution("unexpected end of JSON input"), ok("main\n"));

    expect(await gh.defaultBranch()).toBe("main");
  });

  it("does not try a 4xx again, and throws it as no fault of GitHub's", async () => {
    const gh = timed(failedExecution("gh: Not Found (HTTP 404)"));

    const reading = gh.currentUser();

    await expect(reading).rejects.toThrow(/HTTP 404/);
    await expect(reading).rejects.not.toBeInstanceOf(OutsideFault);
    expect(calls).toHaveLength(1);
  });

  it("tries a write that sets a state again", async () => {
    const gh = timed(failedExecution(BAD_GATEWAY), ok(""));

    await gh.addLabel(2, "in-progress");

    expect(calls).toHaveLength(2);
  });

  it("tries an edited comment again", async () => {
    const gh = timed(failedExecution(BAD_GATEWAY), ok(""));

    await gh.updateComment("7", "body");

    expect(calls).toHaveLength(2);
  });

  it("posts a comment once, since a second try could post it twice", async () => {
    const gh = timed(failedExecution(BAD_GATEWAY));

    await expect(gh.comment(2, "body")).rejects.toBeInstanceOf(OutsideFault);
    expect(calls).toHaveLength(1);
  });

  it("opens a pull request again after a 5xx when none is open on the branch", async () => {
    const gh = timed(
      failedExecution(BAD_GATEWAY),
      ok("[]"),
      ok(JSON.stringify({ number: 41, html_url: "https://github.com/acme/repo/pull/41" })),
    );

    const pr = await gh.createPullRequest({
      base: "main",
      head: "agent/2-x",
      title: "feat: x",
      body: "Closes #2",
      draft: false,
    });

    expect(pr).toEqual({ number: 41, url: "https://github.com/acme/repo/pull/41" });
    expect(calls.filter((args) => args.includes("POST"))).toHaveLength(2);
  });

  it("uses the pull request a failed try opened all the same rather than opening a second", async () => {
    const gh = timed(
      failedExecution("unexpected end of JSON input"),
      ok(
        JSON.stringify([
          { number: 9, html_url: "https://github.com/acme/repo/pull/9", head: { ref: "agent/9-y" } },
          { number: 40, html_url: "https://github.com/acme/repo/pull/40", head: { ref: "agent/2-x" } },
        ]),
      ),
    );

    const pr = await gh.createPullRequest({
      base: "main",
      head: "agent/2-x",
      title: "feat: x",
      body: "Closes #2",
      draft: false,
    });

    expect(pr).toEqual({ number: 40, url: "https://github.com/acme/repo/pull/40" });
    expect(calls.filter((args) => args.includes("POST"))).toHaveLength(1);
  });

  describe("a try refused after one GitHub failed, while the lookup between them failed too", () => {
    const EXISTS =
      "gh: Validation Failed (HTTP 422)\n" +
      '{"message":"Validation Failed","errors":[{"message":"A pull request already exists for acme:agent/2-x."}]}';
    const OPEN = JSON.stringify([
      { number: 9, html_url: "https://github.com/acme/repo/pull/9", head: { ref: "agent/9-y" } },
      { number: 40, html_url: "https://github.com/acme/repo/pull/40", head: { ref: "agent/2-x" } },
    ]);
    const create = (gh: ReturnType<typeof timed>) =>
      gh.createPullRequest({ base: "main", head: "agent/2-x", title: "feat: x", body: "Closes #2", draft: false });
    const posts = () => calls.filter((args) => args.includes("POST"));

    it.each([
      ["a 5xx", BAD_GATEWAY],
      ["an answer gh could not parse", "unexpected end of JSON input"],
    ])("uses the pull request the first try opened when the lookup after it met %s", async (_, lookup) => {
      const gh = timed(failedExecution(BAD_GATEWAY), failedExecution(lookup), failedExecution(EXISTS), ok(OPEN));

      expect(await create(gh)).toEqual({ number: 40, url: "https://github.com/acme/repo/pull/40" });
      expect(posts()).toHaveLength(2);
    });

    it("uses it after several failed tries and lookups", async () => {
      const gh = timed(
        failedExecution(BAD_GATEWAY),
        failedExecution(BAD_GATEWAY),
        failedExecution("gh: Gateway Timeout (HTTP 504)"),
        failedExecution(BAD_GATEWAY),
        failedExecution(EXISTS),
        failedExecution(BAD_GATEWAY),
        ok(OPEN),
      );

      expect(await create(gh)).toEqual({ number: 40, url: "https://github.com/acme/repo/pull/40" });
      expect(posts()).toHaveLength(3);
    });

    it("throws GitHub's fault when the lookup after the refusal never answers", async () => {
      const gh = timed(
        failedExecution(BAD_GATEWAY),
        failedExecution(BAD_GATEWAY),
        failedExecution(EXISTS),
        ...failing(BAD_GATEWAY),
      );

      await expect(create(gh)).rejects.toMatchObject({ side: "github", line: BAD_GATEWAY });
      expect(posts()).toHaveLength(2);
    });

    it("throws the refusal when no pull request is open on the branch", async () => {
      const gh = timed(failedExecution(BAD_GATEWAY), failedExecution(BAD_GATEWAY), failedExecution(EXISTS), ok("[]"));

      const creating = create(gh);

      await expect(creating).rejects.toThrow(/HTTP 422/);
      await expect(creating).rejects.not.toBeInstanceOf(OutsideFault);
    });

    it("throws a first try's refusal without asking, as before", async () => {
      const gh = timed(failedExecution(EXISTS));

      await expect(create(gh)).rejects.toThrow(/HTTP 422/);
      expect(calls).toHaveLength(1);
    });

    it("does not merge a second time a pull request the first try merged", async () => {
      const gh = timed(
        failedExecution(BAD_GATEWAY),
        failedExecution(BAD_GATEWAY),
        failedExecution("gh: Pull Request is not mergeable (HTTP 405)"),
        ok(JSON.stringify({ number: 12, draft: false, merged: true, head: { sha: "abc" } })),
      );

      await gh.squashMerge(12, { subject: "feat: x (#12)", body: "Closes #2" });

      expect(calls.filter((args) => args.includes("PUT"))).toHaveLength(2);
    });

    it("throws a refused merge when the pull request has not merged", async () => {
      const gh = timed(
        failedExecution(BAD_GATEWAY),
        failedExecution(BAD_GATEWAY),
        failedExecution("gh: Pull Request is not mergeable (HTTP 405)"),
        ok(JSON.stringify({ number: 12, draft: false, merged: false, head: { sha: "abc" } })),
      );

      await expect(gh.squashMerge(12, { subject: "s", body: "b" })).rejects.toThrow(/HTTP 405/);
    });
  });

  it("does not merge again a pull request the failed try merged", async () => {
    const gh = timed(
      failedExecution(BAD_GATEWAY),
      ok(JSON.stringify({ number: 12, draft: false, merged: true, head: { sha: "abc" } })),
    );

    await gh.squashMerge(12, { subject: "feat: x (#12)", body: "Closes #2" });

    expect(calls.filter((args) => args.includes("PUT"))).toHaveLength(1);
  });

  describe("a merge GitHub is still working through", () => {
    /** What `gh` printed when GitHub refused a merge an earlier try had started. */
    const IN_PROGRESS = failedExecution("gh: Merge already in progress (HTTP 405)", {
      stdout:
        '{"message":"Merge already in progress","documentation_url":"https://docs.github.com/rest/pulls/pulls#merge-a-pull-request","status":"405"}',
    });
    const pullRequest = (merged: boolean) =>
      ok(JSON.stringify({ number: 12, draft: false, merged, head: { sha: "abc" } }));
    const merges = () => calls.filter((args) => args.includes("PUT"));
    const merge = (gh: ReturnType<typeof timed>) =>
      gh.squashMerge(12, { subject: "feat: x (#12)", body: "Closes #2" });

    it("merges again after the schedule's first wait", async () => {
      const gh = timed(IN_PROGRESS, pullRequest(false), ok("{}"));

      await merge(gh);

      expect(merges()).toHaveLength(2);
      expect(waits).toEqual([GITHUB_RETRY_DELAYS_MS[0]]);
    });

    it("counts the merge done when the glance after the wait reads the pull request as merged", async () => {
      const gh = timed(IN_PROGRESS, pullRequest(true));

      await merge(gh);

      expect(merges()).toHaveLength(1);
    });

    it.each([
      ["every try answers it", () => IN_PROGRESS],
      ["the tries answer it and a 5xx in turn", (n: number) => (n % 2 === 0 ? failedExecution(BAD_GATEWAY) : IN_PROGRESS)],
    ])("throws GitHub's fault after every try when %s", async (_, answer) => {
      const queued = Array.from({ length: TRIES }, (_, n) =>
        n === 0 ? [answer(n)] : [pullRequest(false), answer(n)],
      ).flat();
      const gh = timed(...queued);

      const merging = merge(gh);

      await expect(merging).rejects.toBeInstanceOf(OutsideFault);
      await expect(merging).rejects.toMatchObject({ side: "github" });
      expect(merges()).toHaveLength(TRIES);
    });
  });

  it("merges again after a 5xx when the pull request has not merged", async () => {
    const gh = timed(
      failedExecution(BAD_GATEWAY),
      ok(JSON.stringify({ number: 12, draft: false, merged: false, head: { sha: "abc" } })),
      ok(""),
    );

    await gh.squashMerge(12, { subject: "feat: x (#12)", body: "Closes #2" });

    expect(calls.filter((args) => args.includes("PUT"))).toHaveLength(2);
  });
});
