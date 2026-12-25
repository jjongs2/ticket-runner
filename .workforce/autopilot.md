# Autopilot rules for this repository

The `autopilot` skill of the `workforce` plugin reads this file beside its own common rules. Only what is particular to this repository is here. Only a human merges a change to this file.

Everything here and on GitHub is in English, as [Language](../docs/contributing/writing.md#language) says. The plugin's rules are in Korean, so where they use a name on the left, use the one on the right. This table wins over the plugin, and it is the only place the Korean names appear.

| In the plugin | Here |
|---|---|
| Product Owner | the maintainer, `jjongs2` |
| label `할 일` | `autopilot-ready` |
| label `먼저` | `autopilot-first` |
| label `진행 중` | `autopilot-in-progress` |
| label `막힘` | `autopilot-blocked` |
| label `제안` | `autopilot-proposed` |
| label `기록` | `autopilot-log` |
| comment `시작:` | `Started:` |
| comment `기다림:` | `Waiting:` |
| comment `막힘:` | `Blocked:` |
| comment `고르기: <time>, 고른 것 <n>개` | `Selection: <time>, <n> chosen` |
| comment `불편:`, `불편(반복):` | `Friction:`, `Friction (again):` |
| comment or issue title `회고:` | `Retrospective:` |
| section `진행 세션이 더 볼 것` | [For the dispatcher](#for-the-dispatcher) |
| section `병합한 뒤 확인할 것` | [After a merge](#after-a-merge) |

When counting comments, count both forms.

## What is delegated

Prepared 2026-12-24. Delegated: choosing and building new experimental features, and merging them into the `autopilot` branch. Merging into `main`, cutting a version and publishing are not.

Work only on an issue labelled `autopilot-ready`: one a session chose under [`selection.md`](selection.md), or one the maintainer labelled. Every other issue and pull request is out of bounds, except the autopilot's own proposals and log. Do not build, comment on, label, close or push to it.

## Experiments

- An experiment is off unless the user names it: `--experimental <name>` on the command it belongs to, repeated for more than one. The first experiment adds the flag. An unknown name is refused, with the list of known ones.
- `--help` lists each experiment in one line and says it may change or go. The README, the wiki and `CHANGELOG.md` do not mention it until the maintainer keeps it.
- Its issue says the bet, how to try it, and what would show that it does not work. Its pull request says the same under `## Summary`.
- Removing one takes out its modules, its tests and its name.

## The `autopilot` branch

All work lands on `autopilot`, never on `main`. Work reaches `main` only when the maintainer merges a pull request from `autopilot`.

- These rules, `selection.md` and `brief.md` are read from `main`. Everywhere else the common rules say the default branch, read `autopilot`: cut a work branch from it, merge it into the work branch before pushing, compare with it, and open the pull request with `autopilot` as its base.
- One exception: where they forbid a push to the default branch, that is still `main`. The maintainer delegates `autopilot` to the sessions, for the push described next and nothing else.
- Never push to `main`, and never open a work pull request against it.
- Before starting an issue, bring `autopilot` up to date. This is the only push a session makes to `autopilot` itself, and it is never a force-push.
  - The branch is not on the remote: create it with `git push origin origin/main:refs/heads/autopilot`. GitHub deletes it each time its pull request into `main` merges.
  - `main` has commits `autopilot` lacks: merge `origin/main` into it, run everything under [Tests](#tests) with `BASE_REF=main` in place of `BASE_REF=autopilot`, since a version cut on `main` changes the number, and push. On a conflict that is not plain, a failing test or a refused push, hand the issue over as `autopilot-blocked`.
- When the branch is deleted, GitHub moves an open work pull request's base to `main`. Create the branch again, then set the base back with `gh api -X PATCH repos/jjongs2/ticket-runner/pulls/<number> -f base=autopilot`.

### A pull request the maintainer merged

GitHub closes an issue only from `main`, and the merge workflow closes only what it merged itself. So:

- Before choosing an issue, look at each open `autopilot-ready` issue, `autopilot-blocked` ones included, for a pull request already merged into `autopilot`. Close the issue and take off `autopilot-in-progress` and `autopilot-blocked`.
- A `Blocked:` comment that asks the maintainer to merge a pull request also asks them to close the issue after it.

### Taking `autopilot` to `main`

Only when the maintainer asks for it, and only while no work pull request is open except drafts, which wait for an answer and get their base back as above.

- First bring `autopilot` up to date with `main`, as above. Otherwise a version cut since fails the `version` check.
- Open a pull request from `autopilot` into `main`, titled in the commit format. The body has a `Closes #<n>` line for each issue it carries, then the sections [Conventions](#conventions) names.
- The maintainer squash-merges it. This repository leaves the squash message blank, so give them the `Closes` lines and the `Co-Authored-By` trailers to paste into it: the release check reads the commit.
- What the merge workflow merges into `autopilot` while that pull request is open starts no CI on it. Turn it into a draft and back to run CI again.
- An issue closes when its work reaches `autopilot`, so a release PR drafted before that work reaches `main` lists it as closed without a commit. Take `autopilot` to `main` before cutting a version, or leave those issues out of the notes.

## Runs are the maintainer's

Existing Tickets stay with the maintainer and their Runs. A Run works on `main`, so it may go on beside the autopilot.

- Do not start, stop or release a Run, and do not run `ticket-runner init`, `run` or `remove` against any GitHub repository.
- Do not touch the `ticket-runner/lock`, `ticket-runner/state`, `agent/*`, `version/*` and `dependabot/*` branches, and do not add `ready-for-agent` or `in-progress` to an issue. `autopilot-ready` is the autopilot's label, and a Run does not look for it.
- An issue with both `autopilot-ready` and `ready-for-agent` is not the autopilot's. Leave it alone.

## Whose words count

Runs and planning skills write under the maintainer's account, often without the Claude footer. Besides the footer, treat text as Claude's own, not as the maintainer's word, when it has a `<!-- ticket-runner:` or `<!-- agent-pipeline:` marker, or says it was generated by AI.

## Tests

All of these must pass before a push:

```sh
npm ci
npm run typecheck
npm test
BASE_REF=autopilot npx tsx scripts/version.ts check
```

When anything under `wiki/` changes, these too, in `wiki/`:

```sh
npm ci
npm run build
WIKI_TAG=v0.0.0 npm run build
```

Tests reach GitHub and Claude Code through fakes. A real Run against GitHub cannot be tried here, so say in the pull request when a change depends on how `gh` or `claude` really behaves.

## Conventions

`CONTRIBUTING.md` and `CLAUDE.md` hold, except where this file differs:

- A work branch is `<feat|fix|chore|docs>/<n>-<slug>`, as the merge workflow requires, and is updated by merging `autopilot`, not by rebasing.
- Acceptance Criteria and `autopilot-ready` may come from a session, under [`selection.md`](selection.md).
- Issues, comments, commits and pull requests are in English, short and in plain words. Say the result first.
- A commit keeps its `Co-Authored-By` trailer and carries no session link, and neither does a pull request body.
- Where the `/mattpocock-skills:pr` skill is not installed, write the body by hand in the shape earlier pull requests have (#413 is a short one): `Closes #<n>`, then `## Summary` with a diff sketch where it helps, `## Evidence` with **Before** and **After** and what was not checked, and `## Merge Danger` with **Door** and **Blast Radius**.
- Change a manual copy with its source: `README.ko.md`, `wiki/ko/`, and the rest that `docs/process/PROCESS.md` lists.

## Deployment

Merging into `autopilot` deploys and publishes nothing. npm and the wiki change only when the maintainer cuts a version from `main`. Never change the version number.

### After a merge

Nothing to check. No workflow runs on `autopilot` itself, and a pull request merges only when it holds the latest `autopilot`, so what CI tested is what landed.

## What needs the full process

Besides what the common rules list:

- the Run lock, a Ticket's state and resuming
- rebasing, merging and deleting branches or worktrees in a Target
- whose Acceptance Criteria and comments the pipeline trusts
- credentials, and anything that starts a Stage with more permission

Every other change to code gets `code-reviewer` once.

## What to keep

- The merge workflow leaves these to the maintainer, besides the files the common rules list: `ticket-runner.json`, every `package.json` and `package-lock.json`, and a new file in `docs/adr/`. Say so in a `Blocked:` comment and leave the pull request open as a draft.
- Do not skip, delete or loosen a test to pass. Only the tests of an experiment being removed go with it.
- A `CHANGELOG.md` section is written only in a release PR.

## For the dispatcher

- Work sessions may also push to `autopilot`, only as [The `autopilot` branch](#the-autopilot-branch) says.
- Do not open a session while a pull request from `autopilot` into `main` is open.
- Tell the maintainer, once until the next merge into `main`, when `autopilot` holds five or more commits `main` lacks, counted with `git rev-list --count --first-parent --no-merges origin/main..origin/autopilot`: small batches are easier to review.
