---
title: Install and remove
description: What a machine and a repository need, how to install ticket-runner, how init sets a Target up, what a Run refuses, and how to take it all out again.
---

# Install and remove

A Run works unattended, so anything missing has to be caught before it starts, not halfway through a Ticket. `init` sets a [Target](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md) (the repository you start it in) up, `run` refuses one that is not, and `remove` takes out both what `init` wrote and what Runs left, so trying the pipeline on a repository of your own is safe.

| Step | Command | What it does |
|---|---|---|
| Install | `npm install -g ticket-runner` | Puts the `ticket-runner` command on the machine |
| Set a Target up | `ticket-runner init` | Writes the pipeline's files, sets up GitHub, reports the rest |
| Start work | `ticket-runner run` | Refuses a Target that is not set up; see [Running](./running.md) |
| Take it out | `ticket-runner remove` | Removes what `init` wrote and what Runs left |
| Uninstall | `npm uninstall -g ticket-runner` | Removes the command from the machine |

## Requirements

| Requirement | Why | Checked by |
|---|---|---|
| Node 22 or newer | The package's `engines` field | npm, at install |
| `git` | Every Ticket gets its own worktree and branch | – |
| [`gh`](https://cli.github.com/), authenticated for the Target | Every GitHub call goes through `gh api` | `init` reports it; `run` refuses a Host without `gh` |
| `claude`, with the `mattpocock-skills` plugin, version 1.3.0 or later | Each Stage is a `claude -p` session, the implement Stage drives the plugin's skills, and the implement, fix and pr Stages write the pull request body with its `pr` skill, which 1.3.0 added ([ADR-0002](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0002-claude-p-child-process-per-stage.md)) | `init` reports both; `run` refuses a Host where `claude plugin list --json` gives the plugin no `installPath`. Neither checks its version |
| `claude` logged in with your Claude plan | A Stage runs on that login and never sees the `ANTHROPIC_API_KEY` your shell exports, unless the Run is started with [`--api-key`](./running.md#api-key) | – |
| A GitHub repository with Tickets planned for it | The board is where Tickets come from; see [Planning](./planning.md) | – |
| `/setup-matt-pocock-skills`, run once in the repository with GitHub Issues as the tracker | The planning skills file Specs and Tickets as GitHub issues because of it. It asks before it writes `docs/agents/issue-tracker.md` and an `## Agent skills` block in `CLAUDE.md`, which show it ran | – |
| A Check command: `test` and `typecheck` scripts in `package.json`, or commands in [`checks`](./configuration.md#checks), or `"checks": []` for none | The Stage prompts name the commands, and the pipeline runs them at a branch's merge-base with the base branch to tell a red CI the branch inherited from one it brought | `init` reports it; `run` refuses without one |
| CI on the Target's pull requests | The pipeline runs no Check on a Ticket's branch: the pull request's CI, which you set up, is what gates the merge, and a pull request with none merges code nothing ran | – |
| The Target's own dependencies, installed in the main checkout | A Ticket's worktree finds them there, and nothing installs them for it. Without them a Stage cannot run the Checks, and every Check fails at the merge-base, so a red CI ends the Run on a [failing base branch](./stopping-and-resuming.md#release-over-a-failing-base-branch) | – |

A merge only pulls the base branch into the main checkout, so after a Ticket that adds a dependency, install again there before the next Run.

The plugin comes from Anthropic's official marketplace, on a workstation as an [Operator](./running.md#from-the-claude-app) installs it on a cloud Host. `claude plugin list` shows the version installed:

```bash
claude plugin marketplace add anthropics/claude-plugins-official
claude plugin install mattpocock-skills@claude-plugins-official
```

## Install

```bash
npm install -g ticket-runner
```

The same line upgrades it. Then read **After upgrading** in the [Release](https://github.com/jjongs2/ticket-runner/releases) of each version newer than the one you had: it says what your Targets need, such as running `init` again.

`init` and `run` both look up the newest version published as a GitHub Release. When it is above the number this copy reports, they print one line, and refuse nothing:

```text
A newer version is out: 0.5.0, and this is 0.4.0 — upgrade with `npm install -g ticket-runner`.
```

Nothing is printed when this copy is the latest or ahead of it, or when GitHub could not be asked at all (no network, no `gh`).

### Try it without installing

`npx` runs the package from npm's cache, so nothing is installed globally. Start it in the Target, and type `npx ticket-runner` wherever these pages, or the pipeline's own messages, say `ticket-runner`:

```bash
cd ~/code/acme
npx ticket-runner init
git add .gitignore CLAUDE.md ticket-runner.json docs/agents .claude/skills/ticket-runner
git commit -m "chore: set up ticket-runner" && git push
npx ticket-runner run
npx ticket-runner remove   # when you are done with it
```

| To | Type |
|---|---|
| Take the newest version rather than one npm cached earlier | `npx ticket-runner@latest …` |
| Keep one version between commands | `npx ticket-runner@<version> …` |
| Clear what `npx` left behind | delete `~/.npm/_npx` |

### Run an unreleased commit

A commit merged after the latest version runs from a clone of the pipeline's repository, kept for the purpose and installed globally from its path. npm links that install to the clone rather than copying it, so the copy reports its commit beside the number, as a [development checkout](./internals.md#the-stamp) does. The link does not install the clone's dependencies, so `npm ci` comes first; `npm install` may rewrite the lock file on another npm, and every stamp would then read `dirty`.

```bash
git clone https://github.com/jjongs2/ticket-runner ~/ticket-runner
cd ~/ticket-runner
npm ci
npm install -g .
ticket-runner --version   # 0.5.2+331d79c
```

| To | Do |
|---|---|
| Take newer commits | `git pull` in the clone, then `npm ci` again when `package-lock.json` changed |
| Go back to a published version | `npm install -g ticket-runner` |

Not straight from GitHub (`npm install -g github:jjongs2/ticket-runner`): npm records no commit for that copy, so it reports the number of the published version while running code that version does not have ([ADR-0007](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0007-a-version-is-cut-by-a-human-and-installs-follow-tags.md)).

`init` from a clone stamps the conventions document with the last version's number over text that version may not have, and an `init` from that published version rewrites it back, saying only that the copy here said something else.

## Set a Target up with `init`

```bash
cd ~/code/acme
ticket-runner init
```

It commits nothing. Commit what it wrote and push it to the base branch before the first Run: a Ticket's worktree is branched from the remote, so a Stage reads the conventions document only once the base branch carries it, and a cloud Host sees only what is pushed. It takes no [Run lock](./stopping-and-resuming.md#the-run-lock), because it claims no Ticket.

### What it writes

| Item | Where | On a later `init` |
|---|---|---|
| Two ignore lines | `.gitignore`: `.worktrees/`, `.ticket-runner/` | Added unless already ignored, in any spelling |
| An empty config file | `ticket-runner.json`, containing `{}` | Never touched once it exists |
| The conventions document, stamped with its version | `docs/agents/pipeline-conventions.md` | Rewritten when its text differs |
| A section pointing at that document | `CLAUDE.md`, created if missing | Added unless `CLAUDE.md` already names the document |
| The Operator's skill | `.claude/skills/ticket-runner/SKILL.md` | Rewritten when its text differs |

The conventions document and the skill are the pipeline's own text, so an edit there does not survive the next `init`, with one exception. The document's first line carries a hidden `<!-- ticket-runner:version <number> -->` mark. When that mark names a *newer* version than the one running, `init` leaves the document and the skill exactly as they are and says to upgrade instead, because rewriting them would take the Target backwards.

### What it does on GitHub

| Setting | What `init` does |
|---|---|
| The six triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`, `in-progress`) | Creates the missing ones, named as [`labels`](./configuration.md#labels) says; leaves the rest |
| Squash merging | Turns it on; no other merge method is touched |
| Deleting a pull request's branch when it merges | Switches it on, since a cloud Host cannot delete a branch itself ([ADR-0008](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0008-a-cloud-host-is-a-claude-code-cloud-session.md)) |

When `gh` is not authenticated, nothing on GitHub is done and the report says so. Changing these settings takes a `gh` user allowed to change the repository's settings. GitHub tells only such a user whether branches are deleted on merge, so a Run started by anyone else is refused as if that setting were off.

### What it only reports

```text
ticket-runner 0.5.2 init · /home/me/code/acme

Wrote:
  nothing to write

GitHub:
  labels: every triage label is already there
  merges: squash merging is on, and no other merge method was touched
  branches: a pull request's branch is already deleted when it merges

Checked:
  ✓ `gh` is authenticated
  ✓ `claude` runs
  ✓ the `mattpocock-skills` plugin is installed
  ✗ no check is configured or inferable — the stage prompts name the check commands and a red CI is graded with them at a merge-base; name one in `checks` in ticket-runner.json, or add `test` and `typecheck` scripts to package.json

Not ready: 1 item is yours to put right.
```

A config that names `"checks": []` passes the Check line: that Target runs with no Check command on purpose.

| Exit code | Meaning |
|---|---|
| `0` | Every reported item passed |
| `1` | At least one reported item is yours to fix |
| `2` | Refused: the shell belongs to a Stage, or `ticket-runner.json` is invalid |

So `ticket-runner init && ticket-runner run` stops before a Run that could not work.

## Target readiness: what `run` refuses

`run` repairs nothing. It asks for each item `init` would have put there, in this order, and refuses on the first one missing, with exit code `2`. It asks the same of every Host, so a Target a workstation's Run accepts is one an Operator can run from the Claude app too.

| Order | Refused when |
|---|---|
| 1 | `.gitignore` does not ignore `.worktrees/` or `.ticket-runner/` |
| 2 | `docs/agents/pipeline-conventions.md` is missing, or carries no version mark |
| 3 | `CLAUDE.md` does not mention that document's path |
| 4 | The Operator's skill is missing |
| 5 | `gh` is not installed; the refusal names the install before `init` |
| 6 | A triage label is missing, as `labels` spells it |
| 7 | The repository keeps a pull request's branch after it merges |
| 8 | The remote's base branch, such as `origin/main`, misses item 2, 3 or 4. Every worktree is made from it, so the refusal says to commit and push what `init` wrote, not to run `init` |

```text
$ ticket-runner run
This repository is not set up: `.gitignore` does not ignore `.worktrees/`. Run `ticket-runner init` here and start again; a run puts nothing in place itself.
```

Readiness asks for presence and the version mark, never content. A conventions document another version wrote is only a warning, and the Run goes on:

```text
warning: This repository's `docs/agents/pipeline-conventions.md` was left by 0.4.0, and this run is 0.5.2 — run `ticket-runner init` here to bring it up to date.
```

Two refusals come before readiness:

- [`--api-key`](./running.md#api-key) on a cloud Host, or with no `ANTHROPIC_API_KEY` exported.
- **No plugin to load.** Every Stage loads `mattpocock-skills` from the `installPath` that `claude plugin list --json` gives it, so a Run refuses when that lists no `mattpocock-skills@…` entry with one, and names the two commands that install it. A `claude` that cannot be run at all is refused as that.

Two more come after it:

- **State files in the checkout.** An early pipeline kept a Ticket's resume state under `.ticket-runner/state/`; it now lives on the Target's remote, and nothing migrates it. A Run refuses while that directory holds state files and names their Tickets. Finish those Tickets with the version that wrote them, or hand them to a human, then delete the directory.
- **No Check.** With no Check command configured or inferable, a Run refuses: the Stage prompts name the Check commands, and a red CI is graded with them at a merge-base. A Target with none writes [`"checks": []`](./configuration.md#checks), and the Run starts with a warning.

## Take it out with `remove`

```bash
cd ~/code/acme
ticket-runner remove        # lists what it will remove, then asks
ticket-runner remove --yes  # the same, without asking
```

`remove` takes out only what it can prove the pipeline put there. It commits nothing, so you review the changes with `git status` and commit them yourself. It takes the Run lock while it works, so no Run starts on a Target being taken apart.

```mermaid
flowchart TD
  A["ticket-runner remove"] --> B{"Stage shell, cloud Host,<br>gh not authenticated, or<br>set up by a newer version?"}
  B -- yes --> R["Refused, exit 2<br>nothing changed"]
  B -- no --> C{"Anything of the<br>pipeline's here?"}
  C -- no --> N["Nothing to remove, exit 0"]
  C -- yes --> D{"--yes given, or a<br>terminal to ask?"}
  D -- no --> R
  D -- yes --> E["Take the Run lock"]
  E -- "held by a Run" --> R
  E --> F{"An issue labelled in-progress,<br>or a worktree with<br>unpushed or uncommitted work?"}
  F -- yes --> RL["Release the lock"] --> R
  F -- no --> Q{"Asked, and answered y?"}
  Q -- no --> RL
  Q -- "yes, or --yes" --> G["Remove files, worktrees, branches,<br>ignore lines, the label, the state branch"]
  G --> H{"Every removal worked?"}
  H -- yes --> I["Delete ticket-runner.json<br>and the lock branch, exit 0"]
  H -- no --> J["Keep ticket-runner.json,<br>release the lock, exit 1"]
```
<!-- Sources: src/remove.ts, src/lock.ts, src/host.ts -->

Every refusal names what to do next. The lock is refused whoever holds it, even a Run on this Host whose process has gone: `remove` takes over no lock, so start `ticket-runner run` to finish what it held, or release it by hand ([Hand-offs, stopping and resuming](./stopping-and-resuming.md)). A cloud Host is refused because it cannot delete a branch on the remote; run `remove` from a workstation.

### What goes and what stays

Removed:

- `docs/agents/pipeline-conventions.md`, the Operator's skill, and any directory that leaves empty.
- The `CLAUDE.md` section `init` wrote, or the whole file when that section is all it holds.
- `.gitignore` lines still under the comment `init` wrote, or the whole file when they are all it holds.
- `.ticket-runner/`: Run logs and transcripts.
- Every `.worktrees/ticket-<n>` worktree and its branch, other local `agent/` branches, and `.worktrees/` once empty.
- The `in-progress` label, from every issue that wore it.
- The `ticket-runner/state` branch. The report names every Ticket that can no longer be resumed.
- `ticket-runner.json`, last, and only if every removal above worked.
- The `ticket-runner/lock` branch, last. It is released rather than deleted if a removal failed.

Left:

- The five triage labels other than `in-progress`: Planning uses them too.
- A `CLAUDE.md` section you reworded: it may be yours now.
- An ignore line under a comment of your own.
- `.worktrees/` when it holds anything else, and its ignore line with it.
- Squash merging and branch deletion on merge: the repository may have had them before `init`.
- `agent/` branches on GitHub, and any pull requests open on them.
- The standing Notes issue, and every comment a Run wrote: they are addressed to humans.

A removal that fails is reported and the rest carry on. Running `remove` again is a first run over what is left.

| Exit code | Meaning |
|---|---|
| `0` | Everything is gone, or there was nothing to remove |
| `1` | At least one removal failed |
| `2` | Refused before anything changed |

## Uninstall

```bash
npm uninstall -g ticket-runner
```

Run `ticket-runner remove` in each Target first; the uninstalled command cannot do it afterwards.

## Related pages

- [Planning the work](./planning.md): what makes an issue a Ticket the pipeline will take.
- [Running](./running.md): starting, narrowing and stopping a Run.
- [Configuration](./configuration.md): the fields of `ticket-runner.json`, the labels among them.
- [Hand-offs, stopping and resuming](./stopping-and-resuming.md): the Run lock and the state branch `remove` deletes.

## References

- [`src/init.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/init.ts), [`src/labels.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/labels.ts), [`src/conventions.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/conventions.ts), [`src/operator-skill.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/operator-skill.ts)
- [`src/readiness.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/readiness.ts), [`src/start.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/start.ts), [`src/adapters/claude-agent-runner.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/claude-agent-runner.ts), [`src/startup.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/startup.ts), [`src/staleness.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/staleness.ts), [`.github/workflows/version-tag.yml`](https://github.com/jjongs2/ticket-runner/blob/main/.github/workflows/version-tag.yml)
- [`src/remove.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/remove.ts), [`src/command-line.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/command-line.ts), [`src/cli.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/cli.ts)
- [`docs/templates/init-report.txt`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/init-report.txt), [`docs/templates/remove-report.txt`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/remove-report.txt)
- [ADR-0002](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0002-claude-p-child-process-per-stage.md), [ADR-0007](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0007-a-version-is-cut-by-a-human-and-installs-follow-tags.md), [ADR-0008](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0008-a-cloud-host-is-a-claude-code-cloud-session.md)
