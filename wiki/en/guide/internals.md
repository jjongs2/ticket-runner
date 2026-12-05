---
title: Internals
description: The three ports and their adapters, a map of the modules in src/, how versions are stamped, the ADRs in brief, and running the pipeline from a checkout.
---

# Internals

The pipeline touches three things outside itself: GitHub, Claude and git. Each is reached through a port, an interface the orchestrator depends on, so the whole unattended flow can be tested in memory, with no subscription spent and nothing written to GitHub. The adapters behind the ports are kept thin. They build arguments and parse output; decisions live in the modules above them.

This page is for anyone curious how the pipeline works inside, and links the modules it names. To use the pipeline, start at [Install and remove](./installation.md).

## At a glance

| Port | The effect it isolates | Adapter · fake for tests |
|---|---|---|
| `Tracker` | GitHub: issues, labels, comments, pull requests, CI, merges | `GhTracker` · `FakeTracker` |
| `AgentRunner` | Claude: one Stage session | `ClaudeAgentRunner` · `FakeAgentRunner` |
| `Workspace` | git: worktrees, Checks at a merge-base, rebase, push, the state and the Run lock | `GitWorkspace` · `FakeWorkspace` |

```mermaid
flowchart LR
    subgraph Entry
        CLI["cli.ts"] --> START["start.ts: readiness, lock, summary"]
    end
    subgraph Core["Run and Ticket logic"]
        RUN["run.ts: Lanes, sweep, Frontier"] --> ORCH["orchestrator.ts: one Ticket"]
    end
    subgraph Ports
        T["Tracker"]
        A["AgentRunner"]
        W["Workspace"]
    end
    START --> RUN
    ORCH --> T
    ORCH --> A
    ORCH --> W
    T -.-> GH["GhTracker → gh api → GitHub"]
    A -.-> CL["ClaudeAgentRunner → claude -p"]
    W -.-> GIT["GitWorkspace → git, origin"]
```
<!-- Sources: src/cli.ts, src/start.ts, src/run.ts, src/orchestrator.ts, src/ports/tracker.ts, src/ports/agent-runner.ts, src/ports/workspace.ts -->

The CLI is the only place that constructs adapters. Everything under `start.ts` receives them as interfaces.

## The adapters

### `GhTracker`

[`GhTracker`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/gh-tracker.ts) makes every GitHub call, through `gh api`.

- It speaks REST on every Host, because a cloud Host refuses GraphQL outright.
- The one exception is moving a pull request into or out of draft, which REST cannot do. A workstation uses the GraphQL mutation; a cloud Host uses the proxy's `/pulls/{n}/ccr/convert_to_draft` and `/ready_for_review` routes.
- It polls CI every 15 seconds.

### `ClaudeAgentRunner`

[`ClaudeAgentRunner`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/claude-agent-runner.ts) runs one Stage as one child process, with `--json-schema` only where the Stage answers one:

```text
claude --print --output-format stream-json --verbose \
  --permission-prompts none --permission-mode … \
  --strict-mcp-config \
  --setting-sources project,local \
  --settings '{"claudeMdExcludes":["<home>/.claude/CLAUDE.md"]}' \
  --plugin-dir <installPath of mattpocock-skills> \
  --disallowedTools CronCreate CronDelete RemoteTrigger PushNotification ScheduleWakeup Workflow \
  --model … --effort … [--json-schema …] \
  < <prompt>
```

- Nothing follows `--print`: the prompt goes on standard input, written whole and then closed, and `claude --print` reads it from there, a `/plugin:skill` at its start still expanded. No argument carries it, so a `pkill -f` or `pgrep -f` aimed at a Check command, a Ticket's URL or the guidance the prompt quotes does not match every Stage on the Host.
- `--strict-mcp-config` leaves the session no MCP server, the claude.ai connectors of the Host user's account included. `--disallowedTools` takes away the tools that act beyond the worktree and the session.
- The session loads nothing from the Host user's own scope. The Target's own settings, skills, hooks and `CLAUDE.md` still load, and so do the CLI's built-in plugins.

  | Flag | Leaves out | Loads back |
  |---|---|---|
  | `--setting-sources project,local` | The Host user's settings and hooks, their reply `language`, their skills, their `CLAUDE.md` and every plugin installed at user scope | – |
  | `--settings` with `claudeMdExcludes` | The Host user's `CLAUDE.md`, which the CLI would still read as the `.claude/CLAUDE.md` above a Target checked out under their home | the Bash cap in its `env`, where the config names any Check, so the Target's own settings cannot set a smaller one over it |
  | `--plugin-dir` | – | `mattpocock-skills`, from the `installPath` that `claude plugin list --json` gives on the Host before the Run takes its lock |

  A Host that configures Claude Code through its user settings, such as an `apiKeyHelper` or provider variables in `env`, must export that configuration into the Run's environment instead: no Stage reads those settings.
- It sets the child's environment:

  | Variable | Value | Why |
  |---|---|---|
  | `ANTHROPIC_API_KEY` | removed, unless the Run was started with `--api-key` | under `-p` a key outranks the Claude login without asking, so a stray one would be billed |
  | `CLAUDE_CODE_PLUGIN_DIRS` | removed | a Run started from a Claude Code session inherits it from the user settings' `env`, and it would load the Host user's own plugins |
  | `TICKET_RUNNER_STAGE` | the Stage | the Stage mark, which makes the CLI refuse inside a Stage |
  | `TICKET_RUNNER_SESSION` | a UUID per Stage session | the session mark the [kill at `maxMinutes`](#smaller-adapters) looks for |
  | `CLAUDE_CODE_DISABLE_AUTO_MEMORY` | `1` | the Host user's memory is about their projects, not the Target |
  | `CLAUDE_CODE_SHELL` | `/bin/bash`, only where it exists | a zsh shell aborts a command on a glob that matches nothing |
  | `BASH_MAX_TIMEOUT_MS` | the number of Check commands times `checkTimeoutMinutes`, plus a minute, only where the config names any Check; the larger cap where the Host's environment or the Target's settings already set one | the CLI caps a single Bash call at ten minutes, and one Bash call runs every Check through the recorder; `BASH_DEFAULT_TIMEOUT_MS` is left as it is, so any other command that hangs still ends at the CLI's default |
  `ANTHROPIC_AUTH_TOKEN` and every other variable are inherited as they are.
- Every process a Stage starts inherits both marks. The Stage mark is a tripwire against an honest mistake, not a sandbox: a session that unsets it gets through, and keeping two Runs off one Target is the Run lock's job. The session mark is kept apart from it because two Lanes in the same Stage share the Stage mark.
- It writes a code Stage's recorder into the Stage's log directory before the session starts, where the config names any Check, and reads the [Check record](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md) the recorder left there once the session has ended. The recorder is a shell script that names this Node, the package's recorder program and the Checks by their absolute paths and values, so it needs no variable set and runs as it is from any directory. It runs every Check in order in the worktree, kills one still running at `checkTimeoutMinutes` with everything it started, and writes the record once, at the end, so a run that was interrupted leaves none. A record an earlier Stage of the same name left in the directory is removed first.
- It writes the [Stage's files](./running.md#logs-and-transcripts) from the moment the Stage starts, never with the key's value in them: command files can reach the Target's remote with a Hand-off ([`keepTranscripts`](./configuration.md#keeptranscripts)).
- It reads the `apiKeySource` of the session's `system/init` event, which the orchestrator sets against what the Run's Stages are billed to.
- It kills the child at `maxMinutes`, with everything it started, and classifies a failure as `rate-limited`, `api-error`, `out-of-budget`, `timed-out`, `nonzero-exit` or `invalid-result`. A session that succeeds is never any of the first three, and they are read off a failed one like this:

  | Failure | Read off |
  |---|---|
  | `out-of-budget` | `api_error_status: 400` with a message naming `credit balance is too low` or `workspace API usage limits`; the spend limit's message also names a usage limit, but it is the budget |
  | `rate-limited` | `api_error_status: 429`, a `rate_limit_event` whose status is `rejected` (a warning-only one is not a stop), or, read last because its wording has changed before, `usage limit`, `session limit`, `rate limit` or `rate_limit` in the result or stderr |
  | `api-error` | `terminal_reason: "api_error"` with a 5xx `api_error_status` or none |

### `GitWorkspace`

[`GitWorkspace`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/git-workspace.ts) keeps the worktrees under `.worktrees/`, a Ticket's and the detached one at a merge-base the Checks run in when CI is red, runs the Checks there, rebases and pushes, and keeps the `ticket-runner/state` and `ticket-runner/lock` branches ([Hand-offs, stopping and resuming](./stopping-and-resuming.md)).

- Commands in the main checkout run one at a time, because git fails on a held ref or index lock rather than waiting. Commands inside a worktree stay parallel.
- The state branch is rewritten as one snapshot commit with no parent, built from git objects and a scratch index so the main checkout's tree is never touched. It is pushed unsigned, with `--no-verify` and `--force-with-lease` on the tip it read, and an edit a newer snapshot beat is reapplied, up to three tries. Within one Run, changes take turns, so two Lanes never push snapshots that each miss the other's Ticket.
- The lock is taken by compare-and-swap: each take and release is a commit on the tip it read, pushed with a lease on that tip.

```mermaid
sequenceDiagram
    autonumber
    participant A as Run on Host A
    participant R as ticket-runner/lock on GitHub
    participant B as Run on Host B
    A->>R: fetch tip T (reads "free")
    B->>R: fetch tip T (reads "free")
    A->>R: push "held by A" on T, lease on T
    R-->>A: accepted
    B->>R: push "held by B" on T, lease on T
    R-->>B: refused: tip is no longer T
    B->>R: fetch again
    R-->>B: held by A on another Host
    Note over B: exits 2, naming Host A, its Run and start
    A->>R: when its Lanes are back, push "free" on top
```
<!-- Sources: src/adapters/git-workspace.ts, src/lock.ts, src/start.ts -->

### Smaller adapters

- [`check-recorder.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/check-recorder.ts) is the recorder program a code Stage's recorder runs, started by [`bin/record-checks.js`](https://github.com/jjongs2/ticket-runner/blob/main/bin/record-checks.js): it runs the Checks, passes on what they print, and writes the Check record from their exit codes, so a pipe that hides the output or stops reading it changes nothing it records.
- [`exec.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/exec.ts) spawns a child with a timeout and streaming sinks. It reports `timedOut` separately, because a command may exit 124 on its own.
- [`process-tree.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/process-tree.ts) kills a command at its time limit together with its descendants and the process groups they lead: SIGTERM, then SIGKILL after 5 seconds. The command's own group would not do, since a Stage shares the Run's ([ADR-0006](#adr-0006)) and Claude Code runs each Bash command in a session of its own. A background process whose shell has exited descends from nothing the Stage holds, so the kill also takes every process carrying the Stage's session mark.
- [`repo-root.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/repo-root.ts) finds the main checkout, even from inside a worktree, so the lock, `.worktrees/` and the logs land in one place per clone.
- [`version.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/version.ts) reads which [version](#versions) this copy is.

## A map of `src/`

Tests sit beside each module as `*.test.ts`.

**Entry**

| Module | One line |
|---|---|
| [`cli.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/cli.ts) | reads the version, dispatches `init`, `run`, `stop`, `remove`, `-v`; builds the adapters |
| [`command-line.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/command-line.ts) | parses arguments and holds the usage text, before anything is looked at |
| [`stage-guard.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stage-guard.ts) | refuses every command inside a Stage's shell (the Stage mark) |
| [`start.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/start.ts) | refusals, the Run lock, the Stop listener, the summary and the exit code |
| [`startup.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/startup.ts) | refuses a Run with no Check command named or inferable; warns about `"checks": []` |

**Run and Ticket**

| Module | One line |
|---|---|
| [`run.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run.ts) | fills Lanes from the Stranded Tickets, then the Frontier; stops claiming on a Release or Stop |
| [`orchestrator.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/orchestrator.ts) | one Ticket from guards to merge, Hand-off or Release, with the fix budget |
| [`frontier.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/frontier.ts) | splits candidates into the Frontier and the blocked |
| [`guards.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/guards.ts) | why a candidate is skipped: the guards and the refusals |
| [`landing.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/landing.ts) | the Landing: one Lane between rebase and pull at a time, in arrival order |
| [`lifecycle.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/lifecycle.ts) | where a Ticket failed, and which failures a fix Stage may mend |
| [`failing-base.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/failing-base.ts) | runs the Checks at the merge-base when CI is red, once per Run per commit, and its Note once |
| [`workflows.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/workflows.ts) | whether any workflow on a pull request's branch can run on it, by its file and by what GitHub reports, which decides the CI grace |
| [`base-branch.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/base-branch.ts) | resolves the base branch once per Run |
| [`branch.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/branch.ts) | `agent/<n>`, the `agent/<n>-<slug>` the implement Stage's slug names, `.worktrees/ticket-<n>` and `.worktrees/base-<commit>` |
| [`stranded.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stranded.ts) | the sweep for Stranded Tickets |
| [`resume.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/resume.ts) | the state file's shape and name |
| [`handoff.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/handoff.ts) | marks old hand-off comments as history when a Ticket is taken again |
| [`stop.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stop.ts) | `ticket-runner stop`, and the Run's end of SIGTERM |
| [`lock.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/lock.ts) | what the Run lock file says, and whether its holder is alive |
| [`host.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/host.ts) | workstation or cloud, and which one |
| [`credential.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/credential.ts) | the subscription or the API key, what each Stage should report, and when `--api-key` is refused |

**What Stages are told and what they answer**

| Module | One line |
|---|---|
| [`prompts.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/prompts.ts) | each Stage's prompt, which expands `/mattpocock-skills:<skill>` |
| [`self-hosting.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/self-hosting.ts) | whether the Target is the pipeline's own repository, which decides what a Stage is told about its checkout |
| [`verdict.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/verdict.ts) | the verdict schema, with or without the `ci` status, and whether it passes |
| [`check-record.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/check-record.ts) | the Check record's shape, where the recorder and its record go, the Bash cap, and when a record counts |
| [`title.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/title.ts) | the pull request title from the Stages' answers, then the commits, then the Ticket |
| [`note-schema.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/note-schema.ts), [`notes.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/notes.ts) | Notes: how a Stage declares them and where they are routed |
| [`acceptance-criteria.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/acceptance-criteria.ts), [`criteria.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/criteria.ts) | what a criterion looks like and the numbered list verify grades; ticking the `met` ones after a merge |
| [`progress.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/progress.ts) | the one progress comment per Ticket, edited in place |
| [`templates.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/templates.ts) | every shape written to GitHub, and the Run summary; `docs/templates/` is the source of truth |
| [`log-tail.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/log-tail.ts) | the end of a log, under 40 lines and 4,000 characters, that a CI excerpt and a failing base branch's Note both quote |
| [`run-log.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run-log.ts) | `.ticket-runner/runs/<runId>/` and what a Hand-off keeps of it |
| [`transcript-home.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/transcript-home.ts) | once per Run, whether a handed-off Ticket's transcripts go to the remote or stay on the Host |

**Target setup**

| Module | One line |
|---|---|
| [`init.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/init.ts) | `ticket-runner init`: writes, sets up GitHub, reports the rest |
| [`readiness.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/readiness.ts) | Target readiness, which `init` provides and `run` checks |
| [`conventions.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/conventions.ts) | the conventions document's text and its version mark |
| [`operator-skill.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/operator-skill.ts) | the Operator's skill `init` writes into a Target |
| [`labels.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/labels.ts) | the six triage labels and their colours |
| [`config.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/config.ts) | `ticket-runner.json`: schema and defaults |
| [`remove.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/remove.ts) | `ticket-runner remove` |

**Versions**

| Module | One line |
|---|---|
| [`version-number.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-number.ts) | number comparison, shared by every version question |
| [`staleness.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/staleness.ts) | the newer-version line and the conventions-document warning |
| [`version-pr.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-pr.ts) | what a release PR must get right; the notes a Release publishes |
| [`version-span.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-span.ts) | what a release PR is drafted from: the span since the last version, the consistency check over it, the Spec table |

**Tests only**: [`testing/`](https://github.com/jjongs2/ticket-runner/blob/main/src/testing/fakes.ts) holds the in-memory fakes of the three ports that the tests reach the orchestrator through; how each layer is tested is in [`docs/contributing/code.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/contributing/code.md#code).

## Versions

A version is a number that `main` carries as a tag `v<x.y.z>`, published to npm and with a GitHub Release. An installed copy reports it. Machines install a version, never `main`, so two machines that report `0.5.2` run the same code. The one exception, a clone installed globally to run a commit merged after the latest version, reports that commit beside the number, as any [development checkout](#the-stamp) does ([ADR-0007](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0007-a-version-is-cut-by-a-human-and-installs-follow-tags.md)).

A human cuts one by merging a release PR, which [`/release-pr`](https://github.com/jjongs2/ticket-runner/blob/main/.claude/skills/release-pr/SKILL.md) drafts; the steps and the checks on it are in [`docs/contributing/versions.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/contributing/versions.md#versions). The pull request raises the number and carries the release notes. The agent running the skill proposes the number by the rule `docs/contributing/versions.md` gives and drafts the notes, and the human's review and merge are the decision, because when to cut a version is a Planning decision, never inferred from what merged.

The release notes say what changed since the last version, grouped for a reader rather than listed per pull request, and what a Target or its human has to do after upgrading. They are kept in `CHANGELOG.md`, one section per version, and published as the body of that version's GitHub Release.

### The stamp

The version is resolved once, in the CLI, and handed down. Every stamp one Run writes is therefore the same string.

| `-v` prints | When |
|---|---|
| `0.5.2` | a copy installed from npm: the number is the whole of it |
| `0.5.2+331d79c` | a development checkout, clean |
| `0.5.2+331d79c.dirty` | a development checkout with uncommitted changes |
| `unknown` | no readable `package.json` |

A development checkout adds the commit because between two versions the number alone says nothing.

The same string is stamped on:

| Where | So that |
|---|---|
| the Run's opening line, the Run summary's header, the `init` report's first line | a terminal, and the log of a Run killed before its summary, say which pipeline ran |
| each Run's section of a progress comment | the board says which pipeline wrote it |
| each state file's `version` | an unreadable file can still name what wrote it |
| `version.txt` in the Run's directory | a transcript sits beside the pipeline that wrote it |
| the conventions document's first line (the number only) | `init` and a Run can tell which side is behind |
| the refusal of a config key the install does not know | a stale install is told apart from a wrong config |

The conventions document's stamp is also the version an Operator installs on a cloud Host whose own setup installed none. A Host whose setup did install one runs that one, whatever the stamp says.

### The newer-version check

A Run and `init` each look up the highest published version of the pipeline's own repository. They read it from `package.json`'s `repository` field, so a fork asks about itself. The lookup reads GitHub Releases rather than tags, skipping drafts and prereleases. The tag workflow makes a Release only once npm has the version, so a Release names one the upgrade can install. Only numbers are compared, so a checkout running past the latest version is not stale.

What it prints is on [Install](./installation.md#install).

## The ADRs in brief

The full records are in [`docs/adr/`](https://github.com/jjongs2/ticket-runner/tree/main/docs/adr). Several have amendments; this is where they stand now.

### [ADR-0001: Humans plan, the pipeline executes](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0001-humans-plan-the-pipeline-executes.md) {#adr-0001}

- **Decision**: Humans plan; only execution is unattended.
- **Why**: A wrong answer to a grilling question hardens into a Spec, Tickets and merged code with no gate left.
- **Cost**: Planning quality is a human's job; the pipeline only guards against known defects.

### [ADR-0002: One `claude -p` child process per Stage](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0002-claude-p-child-process-per-stage.md) {#adr-0002}

- **Decision**: Each Stage is its own `claude -p` child process.
- **Why**: Only headless mode expands a user-invoked `/plugin:skill`. A process also gives per-Stage limits, `--json-schema`, and a command line to replay.
- **Cost**: One to two seconds of startup per Stage. No shared context, so each Stage reads the Ticket and the branch.
- **Amendment**: A Stage is bounded by its `maxMinutes` alone, and nothing caps its turns. A turn is one request to the API, short or long, and the cap on them only ever stopped Stages well inside their minutes, while the wall-clock limit bounds the same runaway Stage. The progress comment shows each Stage's context in place of its turns. A Stage looping on short turns now runs until its wall-clock limit.

### [ADR-0003: Trust only GitHub-native issue relations](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0003-github-native-relations-only.md) {#adr-0003}

- **Decision**: Only GitHub-native blockers and sub-issues count.
- **Why**: Two sources of truth would let a stale body silently block or unblock work.
- **Cost**: Humans must create the native edges; blockers named only in a body are skipped with a warning.

### [ADR-0004: Resume state lives on the Target's remote, not in a tracker comment](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0004-resume-state-lives-on-the-targets-remote.md) {#adr-0004}

- **Decision**: Resume state is a state file kept off the board, now on the Target's remote. A Hand-off keeps it too, with its transcripts beside it unless [`keepTranscripts`](./configuration.md#keeptranscripts) keeps them on the Host, which is the default on a public Target.
- **Why**: The board is for humans. A cloud Host is discarded, so the state must outlive it. A relabel should resume a Ticket. A transcript pushed to a public Target cannot be taken back, which outweighs a Host that may be gone.
- **Cost**: No migration of old local state; the state branch goes through `Workspace`. A public Target's Hand-offs on a cloud Host keep no transcripts beyond the Operator. A Ticket handed off with no hand-off comment carries on in the progress comment the human read when taken back.
- **Amendment**: A verdict that leaves unmet a criterion a comment added after the Ticket's last hand-off comment sends a fix Stage that spends no fix budget, once each time the Ticket is handed back, since the first verify after a hand-back grades criteria no Stage has worked on. verify still runs first, because a human may have implemented them already. The state file records that this fix was spent, so a Release does not buy it twice: it records a fix the Ticket has had, as it records the budget, while who held the Ticket stays the board's. It costs at most one more fix Stage per hand-back.
- **Amendment**: A Hand-off records the branch's head in the state file, unless one no pr Stage has answered for is already there, and the Run that takes the Ticket back compares it before any Stage runs: a head a human moved owes a pr Stage, which revises the title, body, problem and solution once verify passes and before the Landing, since no Stage answered for the human's commits and each publish rewrites the pull request from the state file. The head says where the branch was, not who held the Ticket, so it is not the Hand-off mark declined above, and the rule for criteria added after a Hand-off does not use it. A Stage revises the prose, starting from the recorded body and the commits since that head, because appended commit subjects would sit outside the body's shape, and the earlier session lives only on the Host that ran it and never saw those commits. It costs at most one more Stage per hand-back.

### [ADR-0005: Landing is a serialized section, not a merge queue](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0005-landing-is-a-serialized-section.md) {#adr-0005}

- **Decision**: The Landing is a section one Lane is in at a time, not a merge queue.
- **Why**: What CI graded is exactly what lands, without paying for CI twice. GitHub's merge queue would have made a repository setting part of Target readiness.
- **Cost**: One slow CI or conflict Stage holds every other Lane's Landing.
- **Amendment**: A Target that [merges by hand](./configuration.md#merge) hands each green Ticket off and leaves the Landing without a merge, since holding it until a human merges would stop every Lane for hours. There, what lands is what CI graded only when the Target requires a branch to be up to date before merging. Later, the pipeline stopped running Checks on a Ticket's branch, so the loop is verify, rebase, pull request, CI and merge: the code Stage already runs the suite and the Target's CI runs the same commands, and a Target without CI now merges code nothing ran.
- **Amendment**: Where the config names any Check, each code Stage is given the recorder, which runs every Check, kills one still running at [`checkTimeoutMinutes`](./configuration.md#checks), and leaves a Check record of each exit code and of the tree before and after, whatever its output was piped through; every Stage runs with a Bash cap above the Checks' combined limit. Before verify, the pipeline judges whether a workflow can run on the pull request as the wait for CI does. Where none can, verify is offered no `ci` status and is given the record when it is valid for the branch tip, and grades a criterion that asks for nothing but some commands to pass on it, running any command the record does not hold. The pipeline records rather than runs the Checks because the merge's gate is the Target owner's and the code Stage runs them anyway, and the record saves verify a second full run. A hook would rest on the CLI's internal tool results, and the transcript hides the exit code behind the pipes. verify, not the pipeline, matches a criterion to the record, because the Checks and CI need not run the same commands. Left: the record covers the tree before the rebase, and sits where a Stage can write to it, so a Target without CI still merges code nothing ran.

### [ADR-0006: Stop is a signal, and Ctrl+C stays a kill](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0006-stop-is-a-signal-and-ctrl-c-is-a-kill.md) {#adr-0006}

- **Decision**: A Stop is SIGTERM and nothing else, sent only from the Run's own Host; Ctrl+C stays a kill.
- **Why**: A signal arrives at once and leaves nothing to clean up. The Stages share the Run's process group, so Ctrl+C reaches every `claude` session too, and making it graceful would mean detaching the Stages into their own group.
- **Cost**: A Stop cannot be taken back, and a Run on another Host cannot be stopped from here.

### [ADR-0007: A version is cut by a human, and installs follow tags](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0007-a-version-is-cut-by-a-human-and-installs-follow-tags.md) {#adr-0007}

- **Decision**: A human cuts a version by merging a release PR; the tag workflow publishes it to npm, and installs come from there. An unreleased commit runs from a clone installed globally, which reports its commit; nothing installs from GitHub.
- **Why**: When to cut is a Planning decision. A number is only a useful stamp if two machines with it run the same code, and a copy installed from GitHub reports a published number for code that version does not have; npm 12 refuses such an install anyway.
- **Cost**: Release notes are written by hand, with an agent's help.
- **Amendment**: The wiki is deployed when a version is cut, built from its tag with its links into this repository pinned to that tag, so the site describes what npm installs; a manual dispatch redeploys the latest tag, never `main`. A development branch was turned down because a closing keyword works only on a pull request into the default branch, a preview of `main` because it doubles every route, and a redeploy on every push for its build and deploy per merge. A wiki fix waits for a cut, or for a patch that costs every Target an `init`, and a failed deploy is healed by hand.

### [ADR-0008: A cloud Host is a Claude Code cloud session, and the Run lock lives on GitHub](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0008-a-cloud-host-is-a-claude-code-cloud-session.md) {#adr-0008}

- **Decision**: A cloud Host is a Claude Code cloud session with an Operator; the Run lock lives on GitHub. The Operator starts the Run detached, and while no Run holds the Target it may relabel a handed-off Ticket, post the human's decision and mark a replaced criterion, when the human asks.
- **Why**: No Actions minutes, and a Run steered from the app. Every Host must see the lock. A lease that expires unless renewed was rejected: a live Run would lose its Target to one missed heartbeat.
- **Cost**: REST only. Nothing on the remote may depend on deleting a ref. A lock from a vanished Host needs a human to release it, unless the next Run starts from the same session.

### [ADR-0009: Acceptance Criteria come from authors with write access](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0009-acceptance-criteria-come-from-authors-with-write-access.md) {#adr-0009}

- **Decision**: A checkbox counts only in the body of an issue opened by someone with write access to the Target, or in a comment one posted, as GitHub's collaborator permission answers `admin` or `write`. The Run's own account is trusted, and a Bot or a missing user is not, without asking.
- **Why**: On a public Target anyone can comment, and a stranger's checkbox would widen a Ticket a Run then merges. Author association was turned down: an organization member or a read-only collaborator has one without being able to write.
- **Cost**: One lookup per other author at the claim and at the tick. An outsider's prose still reaches the Stages, and criteria a Bot or a deleted account wrote are dropped until a maintainer posts them again.

## Working on the pipeline itself

To change the pipeline, run it from a checkout. `bin/ticket-runner.js` loads the TypeScript through `tsx`, so there is no build step:

```bash
git clone https://github.com/jjongs2/ticket-runner && cd ticket-runner
npm install
npm run ticket-runner -- run         # drain this repository's Frontier
npm run ticket-runner -- run 3 7     # a Run narrowed to #3 and #7
npm test                             # vitest
npm run typecheck                    # tsc --noEmit
```

A checkout reports its commit beside the number (see [the stamp](#the-stamp)). CI runs `npm run typecheck` and `npm test` on every pull request, and the `Release PR` check beside them.

This repository is a Target of its own pipeline. Its conventions are in [`CONTRIBUTING.md`](https://github.com/jjongs2/ticket-runner/blob/main/CONTRIBUTING.md).

## Related pages

- [Hand-offs, stopping and resuming](./stopping-and-resuming.md): the state branch and the Run lock that `GitWorkspace` keeps
- [From Ticket to merge](./ticket-to-merge.md): the lifecycle `orchestrator.ts` drives
- [Running](./running.md): the commands `cli.ts` dispatches, and `-v`
- [Installation](./installation.md): installing a version, `init`, and `remove`

## References

- [`src/ports/`](https://github.com/jjongs2/ticket-runner/tree/main/src/ports), [`src/adapters/`](https://github.com/jjongs2/ticket-runner/tree/main/src/adapters), [`src/testing/`](https://github.com/jjongs2/ticket-runner/tree/main/src/testing)
- [`src/cli.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/cli.ts), [`src/start.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/start.ts), [`src/run.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run.ts), [`src/orchestrator.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/orchestrator.ts)
- [`src/adapters/version.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/version.ts), [`src/version-number.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-number.ts), [`src/version-pr.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-pr.ts), [`src/version-span.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-span.ts), [`src/staleness.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/staleness.ts)
- [`scripts/version.ts`](https://github.com/jjongs2/ticket-runner/blob/main/scripts/version.ts), [`.github/workflows/`](https://github.com/jjongs2/ticket-runner/tree/main/.github/workflows), [`.claude/skills/release-pr/`](https://github.com/jjongs2/ticket-runner/blob/main/.claude/skills/release-pr/SKILL.md), [`docs/templates/version-notes.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/version-notes.md)
- [`src/stage-guard.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stage-guard.ts), [`docs/templates/operator-skill.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/operator-skill.md)
- [`CONTRIBUTING.md`](https://github.com/jjongs2/ticket-runner/blob/main/CONTRIBUTING.md), [`docs/contributing/code.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/contributing/code.md), [`docs/contributing/versions.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/contributing/versions.md), [`CHANGELOG.md`](https://github.com/jjongs2/ticket-runner/blob/main/CHANGELOG.md)
- [ADR-0001](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0001-humans-plan-the-pipeline-executes.md) to [ADR-0009](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0009-acceptance-criteria-come-from-authors-with-write-access.md)
