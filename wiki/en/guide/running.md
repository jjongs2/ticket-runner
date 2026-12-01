---
title: Running
description: Starting a Run, giving it Lanes, billing it to an API key, narrowing it to named Tickets, stopping it, reading its summary, exit codes and transcripts, and running it from the Claude app.
---

# Running

A [Run](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md) exists so you can start one command and walk away. It takes every Ticket that is ready, carries each to a merge or to a human, and ends on its own when nothing it may take is left. Everything you might want to know afterwards is in its summary, on the board, and in the transcripts it leaves on disk.

| Command | What it does | Exit codes |
|---|---|---|
| `ticket-runner run` | Drains the Frontier | `0` · `1` a Hand-off · `2` nothing taken |
| `ticket-runner run 3 7` | The same Run, narrowed to #3 and #7 | as above |
| `ticket-runner run --lanes 2` | The same Run, two Tickets at once | as above |
| `ticket-runner run --api-key` | The same Run, billed to the `ANTHROPIC_API_KEY` your shell exports | as above |
| `ticket-runner stop` | Asks the Run in this Target to finish what it holds and take no more | `0` sent · `2` nobody to send it to |
| `ticket-runner -v` | Prints which version this is | `0` |
| `ticket-runner -h` | Prints the usage | `0` (`2` when no command is given) |

`init` and `remove` are on [Install and remove](./installation.md). An unknown command or option, or a bad argument, is refused with the usage and exit code `2`.

## `/implement-spec` or a Run

The plugin's `/implement-spec` also carries a Spec's Tickets to code. It runs in your own session and a Run runs unattended, and the other differences follow from that:

| | `/implement-spec` | A Run |
|---|---|---|
| Who watches | You, in your own session, free to steer it | Nobody; you read the summary and the board afterwards |
| Unit of work | A whole Spec, in one session | A Ticket, with its own branch and pull request |
| Gates | The skill's own steps, then your review | The verify Stage and the pull request's CI, for every Ticket |
| How it ends | When the session is done, with the Spec's work waiting for your review | With each Ticket merged into the base branch or handed to a human |
| Resuming | Nothing on the board records how far it got, so what is left is yours to work out | A [Stranded Ticket](./stopping-and-resuming.md) resumes in the next Run, on any Host |
| Mark on the board | None while it works | `in-progress` and an assignee while a Run holds a Ticket |

The two do not share a Spec: take `ready-for-agent` off its Tickets before you run `/implement-spec` on it ([Labels](./planning.md#labels)). What the skill does step by step, when it opens a pull request and its known rough edges are on its [upstream page](https://www.aihero.dev/skills-implement-spec).

## `run`

`run` drains the [Frontier](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md): the open Tickets labelled `ready-for-agent` that nobody is assigned to and whose native blockers have all closed ([Planning](./planning.md)). Before it takes anything it can be [refused](#refused-before-it-starts), with exit code `2` and nothing left behind.

It then takes Tickets through its [Lanes](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md), one Ticket per Lane, one Lane by default:

```mermaid
flowchart TD
  A["Take the Run lock"] --> B["Sweep the state branch<br>for Stranded Tickets"]
  B --> C{"A Lane free?"}
  C -- yes --> D{"A Stranded Ticket left?"}
  D -- yes --> E["Resume it in the free Lane"] --> C
  D -- no --> N{"A narrowed Run each of whose<br>named Tickets has been in a Lane?"}
  N -- no --> F["List the Frontier again,<br>lowest number first"]
  N -- yes --> H
  F --> G["Claim the next Ticket<br>into the free Lane"] --> C
  C -- "no, or nothing to take" --> H["Wait for any Lane to end,<br>or 5 minutes while one is free,<br>unless a narrowed Run's named Tickets<br>have each been in a Lane"]
  H --> I{"Released, or a Stop arrived?"}
  I -- yes --> J["Fill no more Lanes;<br>the busy ones finish"]
  I -- no --> K{"Any Lane still busy?"}
  J --> K
  K -- yes --> C
  K -- no --> L["Print the summary,<br>release the lock"]
```
<!-- Sources: src/run.ts, src/start.ts, src/stranded.ts, src/frontier.ts -->

- **A shallow clone is made whole first.** Before it claims anything, a Run whose clone of the Target is shallow fetches its full history and logs one line saying so. A shallow clone cannot move its base branch forward, so every rebase would be refused.
- **A Ticket that fails is handed off** and its Lane takes the next one; one bad Ticket does not cost the rest of the night.
- **A free Lane looks at the Frontier again while another Lane is busy**, five minutes after the Run last listed it. A Ticket you label `ready-for-agent`, or whose last blocker you close, mid-Run is taken without waiting for a busy Lane to end. A Run with one Lane never does this, and nor does a [narrowed Run](#a-narrowed-run) each of whose named Tickets has been in a Lane, since nothing else can join it.
- **A [Release](./stopping-and-resuming.md#release-on-a-rate-limit) stops the filling**: the busy Lanes finish, and the next Run is yours or an Operator's to start.
- **The Run ends** when no Lane is busy and nothing is left to take: the Frontier is empty, or everything on it is blocked.
- **Leave the main checkout to the Run.** It pulls the base branch there before each rebase and after each merge. Uncommitted changes the pull would overwrite hand the Ticket off, and commits on a checked-out base branch that the remote lacks are rebased into the next pull request. Work in a worktree of your own meanwhile.

What happens to each Ticket inside a Lane is on [From Ticket to merge](./ticket-to-merge.md). Stranded Tickets and Releases are on [Hand-offs, stopping and resuming](./stopping-and-resuming.md).

### `--lanes`

`--lanes <n>` gives this one Run `n` Lanes, over whatever [`lanes`](./configuration.md#lanes) in `ticket-runner.json` says, because how many Lanes a Host can carry is the Host's business, not the Target's. That page is also where to read what more Lanes speed up and when to keep one. It may go before or after Ticket numbers.

### `--api-key`

Every Stage is a `claude -p` session. Under `-p` an `ANTHROPIC_API_KEY` outranks your Claude login without asking, so a Run starts each Stage without that key, whatever your shell exports, and the Stages run on your plan. `ANTHROPIC_AUTH_TOKEN` is passed on as it is, for a gateway or proxy.

`--api-key` bills every Stage of this one Run to the `ANTHROPIC_API_KEY` your shell exports instead. Whose money a Run spends is the Host's business, so it is a flag and never a field of `ticket-runner.json`. It is how the monthly API credits of a Max or Team plan are spent: they cover `claude -p` only on a key. It is refused before the lock where no key is exported and on a cloud Host ([Refused before it starts](#refused-before-it-starts)). What the Stages are billed to is chosen once, when the Run starts, and held for the whole Run: a Run the plan's limit stops does not switch to the key by itself.

| On an `--api-key` Run | What happens |
|---|---|
| The key's organization is out of credit, or its workspace reached its spend limit | The Ticket is released, and the Run ends `Out of API budget.` |
| A 429 | Released as the API's rate limit, not the plan's: `API rate limit` |

The pipeline keeps no budget of its own. Give the key a workspace of its own in the Console, with a spend limit. The limit is not exact: a Run can spend past it before the API refuses, further with several Lanes at once.

### A narrowed Run

`ticket-runner run 12 13 14` is the same Run in every way (its Lanes, the Landing, the Run lock, a Release, a Stop) except that it takes only #12, #13 and #14, from the Stranded Tickets and the Frontier alike. Every other Ticket is left exactly as it was, stranded ones included.

- The numbers say which Tickets, not the order: stranded ones first, then the rest lowest number first.
- Blockers still hold. A named Ticket blocked by another named Ticket is taken once that one merges in the same Run.
- Once each named Ticket has been in a Lane, resumed or claimed, whatever it ended as there, the Run looks at the Frontier no more: not when a Lane ends, and not five minutes on. While a Lane is free, the [live status](#the-live-status) then says `· nothing to take` with no countdown. While any named Ticket has not been in a Lane, the Run looks every five minutes as any Run does, whatever keeps it out, since you can close a blocker outside the Run or add a missing `ready-for-agent` label mid-Run.

Every named Ticket the Run did not take gets a `skipped` row saying why. Only a guard's reason is also commented on the issue.

| Row | Meaning |
|---|---|
| `blocked` | An open blocker still held it back when the Run ended |
| `claimed` | Somebody else is assigned to it |
| `not-ready` | It is not labelled `ready-for-agent`, or it has closed |
| `no-issue` | No issue has that number |
| `pull-request` | The number is a pull request |
| `spec`, `no-criteria`, `body-only-blockers` | A [guard](./planning.md#guards) refused it |

A named Ticket that a Stop or a Release kept the Run from reaching has no row; the last line of the summary says why the Run stopped.

## `stop`

```bash
ticket-runner stop
```

A Stop asks the Run to finish the Tickets its Lanes hold, to merge or Hand-off, and take no more. `stop` reads the Run lock from GitHub, sends SIGTERM to the process it names, and says which Run it asked:

```text
`ticket-runner run` (run 2026-09-17T09-00-00-000, pid 4321) will stop once the issues it holds are finished. It claims no more.
Ctrl+C in that run's own terminal stops it at once instead, at the cost of killing the sessions it is running and leaving their issues stranded for the next run.
```

It needs nothing of the Target but the lock: no config, no `gh` login, no readiness.

| Finds | Prints | Exit |
|---|---|---|
| a Run on this Host | the two lines above | `0` |
| nobody holds the lock, or its Run on this Host is gone | `No run to stop: …`. A dead lock is left for the next Run to take over. | `2` |
| a Run on another Host, which only that Host can signal | names the Host, the Run and its start; `Nothing was sent.` | `2` |
| the signal could not be delivered | `Could not ask … to stop: <reason>` | `2` |

A second `stop` prints the same, and the Run ignores the second signal. What a Stop and a kill each leave behind: [Stop and kill](./stopping-and-resuming.md#stop-and-kill).

## `-v`

`-v`, or `--version`, prints which version this is, such as `0.5.2`. The same string is stamped on everything a Run writes ([The stamp](./internals.md#the-stamp)).

## Refused before it starts

| Situation | What you see |
|---|---|
| Another Run holds the Target, on this Host | ``Another ticket-runner is running on this machine: `ticket-runner run` as run … Wait for it to finish, or ask it to with `ticket-runner stop`.`` |
| Another Run holds the Target, on another Host | The Host, the Run and when it started, and how to release the lock if that Run is gone |
| The shell belongs to a Stage | ``Refusing to start: TICKET_RUNNER_STAGE is set to `implement`, …`` |
| `--api-key` with no key exported | `` `--api-key` runs every session on the `ANTHROPIC_API_KEY` this shell exports, and it exports none. … `` |
| `--api-key` on a cloud Host | `` `--api-key` needs a workstation: on a cloud machine every session runs on the subscription, … `` |
| The Target is not set up, still holds local state files, or has no Check | See [Target readiness](./installation.md#target-readiness-what-run-refuses) |

One Run at a time per Target, whichever Host it is on. [The Run lock](./stopping-and-resuming.md#the-run-lock) says when a lock is taken over by itself and how to release one another Host left.

## The summary

When a Run ends it prints a blank line, which sets the summary apart from the lines above it, then a rule, the header and one row per Ticket, in the order the Tickets ended, with no blank line among them, then a blank line and one line saying why it stopped:

```text
---
ticket-runner 0.5.2 run 2026-09-17T09-00-00-000 · 1h 24m · subscription
  merged   #4 Planning guards (PR #12)
  noted    #8 comment · from #4 implement · the CLI help drifts
  handed   #5 Fix Stage with a single retry · verify · 1 unmet
  skipped  #7 no-criteria
  skipped  #9 blocked

Frontier blocked.
```

The header says how long the Run ran, in whole minutes cut down rather than rounded: `1h 24m` from an hour, `24m` below it. It ends with what the Stages were billed to: `subscription`, or `API key` on an `--api-key` Run. An `--api-key` Run follows it with its spend, `API key · $12.34`: what that key was billed for the Stages that ran on it, as the CLI prices them, which can differ from the Console's. It ends `+`, `$12.34+`, when a Stage stopped before reporting all of its figure, so the Run spent at least that much. A subscription Run shows no amount, and adds `extra usage` when a Stage ran on the plan's extra usage. A Run that took nothing prints `  nothing to do` in place of the rows.

In a terminal the rule is `─` drawn across the terminal's width, as Claude Code draws its own, where a log file or a pipe has `---`, the line an Operator's watch finds the summary by.

In a terminal that gives a width, every row and line of the summary is cut to fit it, by the rule the [live status](#the-live-status) cuts by: measured in columns, a wide character such as Hangul counting two, ending with `…` and keeping a space the cut lands after, so a cut line fills the width. A Ticket's row cuts its title first and keeps whole what follows it, its Stage and [one line](#a-failures-one-line), its pull request or its cause, and is cut at its end only once its title is down to `…`. A `noted` row and every other line are cut at their end. At 100 columns:

```text
  merged   #4 Show how far a long upload has come while it runs, and let the owner edit an … (PR #8)
  handed   #5 Import each file in a call of … · merge · gh: Pull Request is not mergeable (HTTP 405)
  noted    #31 comment · from #5 implement · The import call has no test for a refusal that names t…
```

A log file, a pipe, and a terminal that gives no width or a width of zero cut nothing in the summary. The rule, the cuts, the links and the colour are the differences between what a terminal shows and what a log holds.

| Row | Meaning |
|---|---|
| `merged` | Merged; the pull request is named |
| `handed` | Handed off to a human: the Stage it stopped at, and why. `merge · left to a human, as this repository merges by hand` is a green Ticket on a Target that [merges by hand](./configuration.md#merge). A row ending `hand-off cut short · GitHub failure` (or `remote unreachable`) is a Hand-off [that fault stopped partway](./stopping-and-resuming.md#release-over-a-github-or-remote-failure): finish it by hand |
| `released` | Released at the named Stage by the `rate limit` (`API rate limit` on an `--api-key` Run), an `API failure`, or `out of API budget`, at `ci` by a `failing base branch`, or at any step by a `GitHub failure` or the `remote unreachable`. Nobody has to do anything about the Ticket |
| `skipped` | Passed over, with the reason ([guards](./planning.md#guards), or the table above) |
| `billed` | A Stage of the Ticket above that said, in its `apiKeySource`, it was billed to something other than what the header names: an `apiKeyHelper` in the Host's settings, say, which no environment variable removes. It ends with that Stage's own amount, `· $4.15`, where it gave one, which the header's leaves out |
| `noted` | A [Note](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md) the row above made, `from #<n> pipeline` when it is the pipeline's own about a failing base branch, and where it went: `comment` on an issue already there, the Notes issue included, or `new` for the one Note that opened the Notes issue. Then the first line of the Note, cut at the terminal's width in a terminal and whole in a log |

| Last line | Why the Run ended |
|---|---|
| `Frontier empty.` | Nothing left to take |
| `Frontier blocked.` | Everything left has an open blocker |
| `Rate limited · resets 2026-09-20 03:40 UTC.` | A Release by the rate limit stopped it. The time is the one the CLI gave for the limit's reset, in UTC; a Run it gave none ends `Rate limited.`. An `--api-key` Run says `API rate limited` |
| `API failure.` | A Release by a transient API failure stopped it, and the rate limit released no Ticket after it: the rate limit outranks an API failure on the last line |
| `Out of API budget.` | A Release by the key's credit or spend limit stopped it. It outranks the rate limit and an API failure, since only it needs you: look at the Console |
| ``Base branch `main` fails `npm test` at 1a2b3c4.`` | A Release over a failing base branch stopped it: the Check, and the merge-base it failed at. Mend it on the base branch; the Note on the standing Notes issue has its output |
| `GitHub failure · gh: Bad Gateway (HTTP 502)` | A Release over [GitHub or the remote failing](./stopping-and-resuming.md#release-over-a-github-or-remote-failure), or a Hand-off the same fault cut short, stopped it: the failure's [one line](#a-failures-one-line). Over SSH's four lines it is ``Remote unreachable · `git pull --ff-only origin main` exited 1``, and the `released at` line above the summary has the key SSH refused. A login or key it names needs you first |
| `Stopped at 22:07 · finishing #4 #9.` | A Stop arrived at that time (UTC), while those Tickets were in its Lanes |

A Run a Stop, a Release or a Hand-off a fault cut short ended prints no `blocked` rows, since it never reached the end of the Frontier.

## Exit codes

| Code | `run` |
|---|---|
| `0` | Nothing was handed off. A Release counts as taken, and so does a Run given no numbers that skipped everything |
| `1` | At least one Ticket was handed off, a green one on a Target that [merges by hand](./configuration.md#merge) included |
| `2` | Nothing was taken: the Run was refused, or it was given numbers and took none of them |

A stopped Run exits with its outcomes' code as usual. The codes of the other commands are in the table at the top of this page, and those of `init` and `remove` on [Install and remove](./installation.md).

## Logs and transcripts

The Run's own lines go to the terminal, every line about a Ticket starting with its number, so interleaved Lanes can be read one Ticket at a time:

```text
ticket-runner 0.5.2 run 2026-09-17T09-00-00-000 · 1 lane

#4 claimed
#4 implemented · agent/4-planning-guards
#4 verified · 3 met · 1 to CI
#4 merged · PR #12
```

The first line names the version as the summary's header does, so the log of a Run killed before its summary still says which version ran. The notices that go with it follow it, such as a newer version being out, and a blank line comes before the first Ticket line. While a Stage runs or CI is awaited, which can take an hour, the [live status](#the-live-status) below these lines shows what each Lane is doing in a terminal; a Stage's whole output is in its `.transcript.jsonl` file below, appended as the session prints it. A narrowed Run's first line adds the Tickets named. A Ticket is claimed on `agent/<n>`, so `claimed` names no branch, and `implemented` names it once the implement Stage has named it ([The worktree and branch](./ticket-to-merge.md#the-worktree-and-branch)); a Ticket whose branch keeps `agent/<n>` says why first, `#4 keeps agent/4 · …`. `verified` reads as the verify row does: the met criteria, then `· <c> to CI` and `· <u> unverifiable` when there are any. A resumed Ticket says `resumed from <state>` in place of `claimed`, with its branch after it when it resumes past the implement Stage. A Stage billed to something other than what the Run bills its Stages to is named as it comes back: `#4 implement ran on apiKeySource apiKeyHelper, not the subscription (none)`. Warnings and refusals go to stderr.

Everything a Stage did goes to disk, under the Target's gitignored `.ticket-runner/`. The run id is the start time in UTC, such as `2026-09-17T09-00-00-000`.

| Path under `.ticket-runner/runs/<runId>/` | Holds |
|---|---|
| `version.txt` | The version that ran, written before the first Stage |
| `<n>/<stage>.command` | The exact command line, environment included, to rerun the Stage by hand in its worktree: `env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_PLUGIN_DIRS …` for a Stage run without the key, `env -u CLAUDE_CODE_PLUGIN_DIRS ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" …` for one run on it, never its value. It reads the prompt from `<stage>.prompt`, ending `< <absolute path of <stage>.prompt>` |
| `<n>/<stage>.prompt` | The prompt exactly as the session read it on standard input, which no argument of the command line carries |
| `<n>/<stage>.transcript.jsonl` | The session's stream-json output as it printed it, appended live, a line that is not JSON included |
| `<n>/<stage>.stderr` | The session's standard error as it printed it, appended live |
| `<n>/<stage>.record-checks` | The recorder an implement or fix Stage runs the Checks through, where the config names any: a shell script naming everything it needs by its absolute path |
| `<n>/<stage>.check-record.json` | The [Check record](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md) that recorder wrote: each Check's exit code, and the tree at `HEAD` and whether the worktree was clean, before the first Check and after the last. Written once its last Check ends, so a run that was interrupted leaves none, and removed when a Stage of the same name starts in the same directory |
| `<n>/retry/` | The fix Stage the fix budget bought and the pass behind it, so the failing pass's files survive beside them |
| `<n>/added-criteria/` | The fix Stage for [criteria added after a Hand-off](./ticket-to-merge.md#criteria-added-after-a-hand-off), which spends no fix budget, and the pass behind it |

The command line and the prompt are written before the Stage starts and output as it arrives, so a Run killed mid-Stage still leaves what it had reached. Wherever a Stage printed the `ANTHROPIC_API_KEY` your shell exports, its files say `<ANTHROPIC_API_KEY>` instead. A handed-off Ticket's command lines, prompts and transcripts are also kept on the Target's remote where [`keepTranscripts`](./configuration.md#keeptranscripts) says so; elsewhere these files are the only copy ([What stays where](./stopping-and-resuming.md#what-stays-where)).

### A failure's one line {#a-failures-one-line}

A git or `gh` command that fails where the pipeline did not expect it has one line wherever its failure is given on one line: the event's line in the log, the summary's `handed` row, the hand-off comment's `Failure:` line, the draft pull request's opening, and after a Release the `released at` line and the Run's last line. Where its standard error holds exactly one line that is not blank, the one line is that line, trimmed. Otherwise it is the command and how it exited. No line is picked from several, and none from standard output; a `gh` call that exits 0 with an answer that is not complete JSON gives the parse error.

| Command | Standard error | One line |
|---|---|---|
| `gh api --method PUT …/pulls/221/merge …` | `gh: Merge already in progress (HTTP 405)` | that line |
| `gh api --method POST …/pulls …` | `unexpected end of JSON input` | that line |
| `git pull --ff-only origin main` over SSH | four lines, from `git@github.com: Permission denied (publickey).` | `` `git pull --ff-only origin main` exited 1 `` |
| `git fetch origin main:main` | `From https://github.com/<owner>/<repo>` and `! [rejected] main -> main (non-fast-forward)` | `` `git fetch origin main:main` exited 1 `` |

What follows the line is its evidence: the command and how it exited, then the output, where the one line is the line of standard error; the output alone where the one line is already the command. Standard output and standard error are kept on lines of their own, so `gh api`'s response body and its own message do not run together. The log prints the evidence under the event's line the first time that output appears in the Run, and the hand-off comment's Evidence block and its draft pull request's carry it whole. A later event whose output is the same, whatever its command, gives its line and `· the same output as above` alone, so its command is then named nowhere in the log:

```text
#5 handed off at merge · gh: Pull Request is not mergeable (HTTP 405)
`gh api --method PUT repos/{owner}/{repo}/pulls/9/merge -f merge_method=squash -f commit_title=feat: x (#9) -f commit_message=Closes #5 …` exited 1
{"message":"Pull Request is not mergeable","documentation_url":"https://docs.github.com/rest/pulls/pulls#merge-a-pull-request","status":"405"}
gh: Pull Request is not mergeable (HTTP 405)
#6 released at rebase · remote unreachable · `git pull --ff-only origin main` exited 1 · agent/6-rebase-conflict-resolution
git@github.com: Permission denied (publickey).
fatal: Could not read from remote repository.
```

On GitHub the one line of standard error is a code span, so `git@github.com: …` is not made a mail link and a `#N` in it links nothing. The log's event lines and their evidence are never cut at any width: they are the Run's record. The risk this takes: a command whose one line of standard error is a warning, with its cause on standard output, shows the warning as its line, with the cause in the evidence.

### Links and colour {#links-and-colour}

In a terminal, each `#4` and `PR #12` on these lines and in the summary is a link to it on GitHub, where your terminal supports links, except a `#N` inside a command quoted in backticks, such as the `(#9)` of a commit title, one in an event's evidence, and one a cut to the width shortens. Each line takes the colour of what it asks of you:

| Colour | What the line asks | Lines |
|---|---|---|
| red | act on this Ticket now | `handed off at`, `failed outside the hand-off path`, `has a state file this version cannot use`, the summary's `handed` |
| green | nothing: it merged | `merged ·`, the summary's `merged` |
| default | read it | every other line: the Stage lines such as `implemented ·` and `verified ·`, `released at`, `stopped the run`, `skipped`, the summary's header, its other rows and its last line |
| dim | skip it: the Run's own bookkeeping | the first line, `claimed`, `resumed from`, `taken from the top`, `keeps agent/`, `noted on`, an event's evidence under its line, the summary's rule and its `noted` rows |

A summary row colours its verb alone, so the titles stay plain, and every linked number is bright blue, in a dim line too. Set `NO_COLOR` to anything to turn colour off and keep the links. A log file or a pipe gets the same text with no links, no colour and no cut in the summary, and standard error is never coloured.

### The live status

In a terminal, the Run draws a live status below its lines and redraws it every second and once a resize of the terminal settles. It has the summary's shape, a blank line then the rule, the header and the rows with no blank line among them, and the summary takes its place when the Run ends:

```text
---
Running · 4/5 lanes · 1h 12m · nothing to take, next look in 4m
  implement  #368  12m 03s · Bash(npm test)
  ci         #371   2m 10s
  waiting    #372      40s · for #371 to land
  verify     #376      12s · TodoWrite
```

The header counts the busy Lanes and says how long the Run has run, written as the summary's header writes it. While a Lane is free and the Run will look at the Frontier again, it adds `· nothing to take, next look in 4m`, in the form the header's duration is written, such as `4m` or `1h 5m`, but in whole minutes rounded up: the duration is time gone, and the countdown time still to come, so `in 2m` means within two minutes, and below a minute it reads `1m` until the Run looks. A [narrowed Run](#a-narrowed-run) each of whose named Tickets has been in a Lane looks no more, and adds `· nothing to take` alone while a Lane is free, as in `Running · 1/2 lanes · 14m · nothing to take`. Once the Run takes no more Tickets, after a Release, a Hand-off a fault cut short, or a Frontier it could not list, it adds `· taking no more` instead, or `· stop asked, taking no more` after a Stop, even in a narrowed Run whose named Tickets have all been in a Lane, since that says what stopped the Run. Each row is a Lane holding a Ticket, and a free Lane has none: the point it is at, as the progress comment names it, or `waiting` while it waits for another Lane's Ticket to leave the [Landing](./ticket-to-merge.md#the-landing), then the Ticket, how long it has been at that point, and, after a ` · `, what it is doing:

| Point | What the row ends with |
|---|---|
| A Stage's: `implement`, `verify`, `fix`, `conflict`, and `pr` while the pr Stage runs | The main session's last tool call, written as Claude Code writes one but under the tool's own name: `Bash(<command>)`, `Read(<path>)`, `Edit(<path>)` or `Write(<path>)` with a path inside the worktree relative to it, `Grep(<pattern>)` or `Glob(<pattern>)`, `Agent(<description>)`, `Skill(<skill name>)`, and any other tool by its name alone, such as `TodoWrite`. Empty until the Stage's first call and again once it has ended, and the row then ends at its time. A subagent's calls are left out |
| `waiting` | `for #<n> to land`, naming the Ticket in the Landing |
| `setup`, `rebase`, `ci`, `merge`, and `pr` while the pull request is published | – |

The columns keep their width for the whole Run, and a line wider than the terminal is cut at its end with `…`, with no `)` when the cut falls inside a call's parentheses.

Where colour is on, a row's time, its ` · ` and what it is doing are dim, and in the header only the countdown's time, `4m`. A clock draws the eye by changing, and what a Stage is doing is there to skim rather than to act on, so neither needs the brightness. The header's duration changes once a minute and stays the terminal's default, as the summary's header does, and so does the point. The rule is dim and the numbers, the Ticket's included, are links in bright blue, as on the Run's lines, inside a dim stretch too; nothing else in it is coloured. The dim is the one the Run's lines use, which follows your terminal's theme. With `NO_COLOR` set, the ` · ` still keeps the time and what the Lane is doing apart.

It costs no call to GitHub and writes no file. A Run killed with Ctrl+C (SIGINT) or SIGKILL, or one that ends in an error, leaves the last live status on screen, which shows where each Ticket was. A log file or a pipe gets none of it, which is also how to turn it off. The rule is `─` across the terminal, as in the summary, and `---` in a terminal that gives no width, or a width of zero.

Narrow the terminal and most terminals fold each line wider than the new width onto two rows or more, the rule always among them. Where the Run can tell your terminal does that, each redraw moves up as many rows as its last lines now take, so the old live status is erased whole. It tells by the variable the terminal sets in the shell it starts:

| Terminal | Told by |
|---|---|
| tmux | `TMUX` |
| GNU screen | `STY` |
| VS Code | `TERM_PROGRAM=vscode`, except where the Run runs on Windows, where VS Code's terminal folds only on some builds |
| Windows Terminal | `WT_SESSION`, which it passes into WSL |
| iTerm2 | `TERM_PROGRAM=iTerm.app` |
| WezTerm | `TERM_PROGRAM=WezTerm` |
| Ghostty | `TERM_PROGRAM=ghostty` |
| GNOME Terminal and other VTE terminals | `VTE_VERSION` of 3600 or more |
| kitty | `KITTY_WINDOW_ID` |
| Alacritty | `ALACRITTY_WINDOW_ID` |
| Konsole | `KONSOLE_VERSION` of 210400 or more |

Anywhere else, a variable set but empty included, it moves up one row per line: a terminal that cuts lines rather than folding them, such as xterm or the Linux console, would otherwise lose the Run's lines above, which a Run in a terminal keeps no log of.

A resize is not redrawn at once: your terminal tells the Run of one only after its screen has taken it, and can move on to another width before the redraw reaches it, as VS Code's does when you move the terminal into a new window. Rows counted at any width but the screen's would erase the Run's lines above or leave stale rows. So the live status waits for the resize to settle: until 500 ms pass with no further resize, it is not redrawn, neither every second nor at the resize. Then, 500 ms after the last resize, it is redrawn once, counting rows at the terminal's width then, so a drag is redrawn at its end rather than at each width it passes through. A line the Run prints, or the summary, before the resize settles moves up one row per line, which can fall short but never erases the Run's lines above.

The risks this leaves: a terminal that cuts lines, started from inside a listed one, inherits its variable and loses the Run's lines above on a narrowing, and so does Konsole with its reflow setting off; a redraw or a Run line written while the terminal is being resized, before the Run hears of it, can leave stale rows; a resize the screen took before the settled redraw reached it, but whose notice came after, can still erase the Run's lines above when it widened what the one before narrowed; a live status taller than the window leaves the rows scrolled off it; and a terminal off the list, macOS Terminal and Warp among them, or one reached over ssh, which passes none of these variables, leaves stale rows on every narrowing, since the rule always folds. The rows a narrowing pushes up into the scrollback stay there, leaving blank rows below the live status until the Run's lines fill them, as with Claude Code's classic renderer. A terminal set to draw East Asian Ambiguous characters two columns wide draws the rule twice as wide as itself and leaves a stale row every second, as Claude Code does in that setting. A line on stderr can leave stale rows behind too.

## From the Claude app

On a workstation, a Run lasts only while the machine stays on: one that sleeps, reboots or is switched off stops the Frontier draining until you are back, and the Run can be watched or stopped only from the terminal that started it. A Run started from the Claude app goes on with your machine off and can be followed from any device, though its VM can still be reclaimed (below): open a Claude Code cloud session on the Target from the app and say "run it". The session's own Claude is the [Operator](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md): it follows the skill `init` wrote into the Target, `.claude/skills/ticket-runner/SKILL.md`, because a cloud session carries nothing over but the repository ([ADR-0008](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0008-a-cloud-host-is-a-claude-code-cloud-session.md)).

Before the first Run from the app:

1. Run `init` on a workstation, and commit and push what it wrote to the base branch. The cloud session sees only the repository.
2. Let the cloud environment reach npm, GitHub, apt and your Target's own package registry, which readying the Host installs from.

`gh` needs nothing: the cloud session authenticates it.

| You say | The Operator |
|---|---|
| "run it" | Readies the Host, then starts `ticket-runner run` detached from its own shell, with no time limit and its output going to a log file it watches |
| "run 12 and 14" | Starts `ticket-runner run 12 14` |
| "three at once" | Passes `--lanes 3`, so the cloud can carry a different count from your workstation |
| "on my API key" | Passes `--api-key` only when you ask, and tells you such a Run needs a workstation: the cloud Host refuses it |
| "stop" | Runs `ticket-runner stop` and keeps reporting until the Run ends |
| "release the lock" | Commits a free `lock.json` to `ticket-runner/lock`, only when no Run of its own is running |
| "put #12 back for a Run" | Swaps the handed-off Ticket's `ready-for-human` for `ready-for-agent`, only while no Run holds the Target |

Readying the Host installs only what the cloud environment's setup script did not:

1. **The pipeline.** A copy the setup script installed is used as it is, whichever version it is. Otherwise the Operator installs the version stamped on the Target's conventions document; with no stamp, it installs nothing and asks you to run `init` from a workstation.
2. **The `mattpocock-skills` plugin**, from the official marketplace.
3. **`gh`**, from apt.
4. **The Target's own dependencies**, in the main checkout, where a Stage running the Checks in any worktree finds them.

It reports each Ticket as the Run ends it, and any refusal or warning, but no progress line. When the Run ends, it gives the summary, what the exit code means and how many Notes the Run posted. If its Run ends without a summary, it offers to start it again rather than asking you to release the lock (below).

While no Run holds the Target, the lock free or naming only the Operator's own Run that has gone, it carries your decision on a handed-off Ticket to the board, but only when you ask, and only in three ways:

- swap its `ready-for-human` for `ready-for-agent`, keeping its other labels;
- post your decision, in words you approved, as a comment with each new criterion as its own `- [ ]` checkbox;
- turn a criterion you name as replaced from `- [ ] X` into `- (superseded) X`, so the verify Stage no longer grades it.

It rewrites no criterion and no body otherwise. Everything else you want of a Ticket still goes through the board by your own hand, and while a Run holds the Target the Operator leaves the board, the main checkout and the worktrees alone.

A cloud Host differs from a workstation in a few ways the pipeline accounts for:

- **Nothing can be deleted on the remote.** That is why `init` switches on deleting a pull request's branch at merge, and why `remove` refuses to run on a cloud Host.
- **Every issue body, comment and pull request body gets a "Generated by Claude Code" line**, which the proxy appends and nobody can turn off. The squash commit is composed by the pipeline, so none of it reaches the base branch, unless the Target [merges by hand](./configuration.md#merge).
- **A reclaimed VM is a kill.** It leaves Stranded Tickets, which the next Run on any Host resumes, and its lock. A Run started again from the same session takes that lock over by itself; only a Run from another session waits for a human to release it, through an Operator or on GitHub.
- **Transcripts go with the VM**, except a handed-off Ticket's where [`keepTranscripts`](./configuration.md#keeptranscripts) keeps them on the state branch.
- **Stages always run on your plan.** A cloud session ignores `ANTHROPIC_API_KEY`, so `--api-key` is refused there rather than accepted and not honoured.

In everything else a cloud Host runs the same Run against the same Target as a workstation. A claim assigns the same `gh` user whichever Host made it, so the assignee does not say where a Run ran.

## Related pages

- [Planning the work](./planning.md): what puts a Ticket on the Frontier.
- [Configuration](./configuration.md): `lanes`, the Checks and the Stage limits a Run uses.
- [From Ticket to merge](./ticket-to-merge.md): what a Lane does with one Ticket.
- [Hand-offs, stopping and resuming](./stopping-and-resuming.md): Stop against kill, Releases, Stranded Tickets, the Run lock.
- [Install and remove](./installation.md): what a Run refuses before it starts.

## References

- [`src/cli.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/cli.ts), [`src/command-line.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/command-line.ts), [`src/start.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/start.ts), [`src/run.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run.ts)
- [`src/credential.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/credential.ts), [`src/adapters/claude-agent-runner.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/claude-agent-runner.ts), [`src/adapters/gh-tracker.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/gh-tracker.ts)
- [`src/stop.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stop.ts), [`src/lock.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/lock.ts), [`src/stage-guard.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stage-guard.ts), [`src/host.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/host.ts)
- [`src/templates.ts` · `runSummary`](https://github.com/jjongs2/ticket-runner/blob/main/src/templates.ts), [`src/run-log.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run-log.ts), [`src/check-record.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/check-record.ts), [`src/adapters/version.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/version.ts), [`src/failure-message.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/failure-message.ts), [`src/cut-to-width.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/cut-to-width.ts), [`src/terminal-links.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/terminal-links.ts), [`src/terminal-colour.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/terminal-colour.ts), [`src/live-status.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/live-status.ts)
- [`docs/templates/run-summary.txt`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/run-summary.txt), [`docs/templates/live-status.txt`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/live-status.txt), [`docs/templates/stop-report.txt`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/stop-report.txt), [`docs/templates/operator-skill.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/operator-skill.md)
- [ADR-0006](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0006-stop-is-a-signal-and-ctrl-c-is-a-kill.md), [ADR-0007](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0007-a-version-is-cut-by-a-human-and-installs-follow-tags.md), [ADR-0008](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0008-a-cloud-host-is-a-claude-code-cloud-session.md)
