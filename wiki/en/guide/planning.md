---
title: Planning the work
description: "What makes a GitHub issue a Ticket the pipeline will take: Specs and Tickets, Acceptance Criteria, native blockers, the labels, and the guards that refuse what Planning left unusable."
---

# Planning the work

The pipeline does not plan. Planning stays with humans, and the pipeline only takes what Planning hands it and carries it, unattended, from picking a Ticket to merging it ([ADR-0001](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0001-humans-plan-the-pipeline-executes.md)). Because it trusts what it is handed, it reads only a few things off an issue, reads them strictly, and refuses an issue that gets one of them wrong rather than guess.

| A Ticket needs | Why |
|---|---|
| The `ready-for-agent` label | It is how a Run finds the Ticket |
| No assignee | Anyone assigned has claimed it |
| Acceptance Criteria: `- [ ]` lines in the body or any comment, [from an author who counts](#acceptance-criteria) | The verify Stage grades them one by one, beside any defect the branch made |
| Blockers as native `blocked by` links, all closed | They decide which Tickets may run, and in what order |
| No native sub-issues | An issue with sub-issues is a Spec, not a Ticket |

The same list, written for the agents that plan, is the conventions document `init` puts in every Target: [`docs/agents/pipeline-conventions.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/agents/pipeline-conventions.md).

## Specs and Tickets

Planning is a chain of skills from the `mattpocock-skills` plugin, run in your own sessions:

| Skill | Produces |
|---|---|
| `grilling` | A plan whose questions you, not an agent, have answered |
| `to-spec` | A **Spec**: one parent issue describing a whole feature |
| `to-tickets` | **Tickets**: native sub-issues of the Spec, each one agent session of work, labelled `ready-for-agent` |
| `triage` | Tickets from issues that arrived some other way, with the brief (and its criteria) posted as a comment |

A [Spec](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md) is only ever implemented through its Tickets. A [Ticket](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md) should be small enough for one implement Stage, which by default has 60 minutes ([Configuration](./configuration.md#stages)).

After `to-tickets`, check what a guard would otherwise refuse:

- each Ticket has `- [ ]` criteria and the `ready-for-agent` label
- every issue a body names under `Blocked by` is a native link too ([Blockers](#blockers))
- the Spec carries no `ready-for-agent`: `to-spec` puts it on, and the Spec is skipped as `no-criteria` until its Tickets exist, when the `spec` guard takes it off

To file one by hand with its parent and blockers in place:

```bash
gh issue create --title "Drain the Frontier" --parent 12 --blocked-by 14,15 --label ready-for-agent
```

## Acceptance Criteria

One criterion is an unticked task list item at the head of a line: optional indent, a `-`, `*` or `+` bullet, one space, then `[ ]`. Nothing else is one, however much it reads like a promise.

```markdown
- [ ] `run 3 7` takes only #3 and #7            ← a criterion
  * [ ] a nested item counts too                ← a criterion
- [x] already ticked                            ← not: nothing left to grade
The command must refuse bad input.              ← not: prose
1. [ ] a numbered item                          ← not: no bullet
```

The pipeline numbers the unticked boxes, the body's first and then each comment's, and the verify Stage grades each one by its number as `met`, `unmet`, `unverifiable` or `ci` ([From Ticket to merge](./ticket-to-merge.md#the-verify-stage-and-its-verdict)). The indented lines under a box that are not boxes themselves belong to it, so a sub-list or a code block can say what the line means; a nested box is a criterion of its own.

A checkbox counts only where someone with write access to the Target wrote it: in the body of an issue they opened, or in a comment they posted. Anyone else's, a Bot's included, is not a criterion, is listed to no Stage and takes no number, and the merge never edits it. So an issue someone outside opened is adopted by posting its criteria in a comment of your own. Write access is what GitHub answers as `admin` or `write` for the author, asked when the Ticket is claimed and again when the merge ticks its criteria; the Run's own account is trusted without asking ([ADR-0009](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0009-acceptance-criteria-come-from-authors-with-write-access.md)).

Write criteria that a session can check by running or reading code. A criterion that needs a human's eyes (a screenshot, a feel) comes back `unverifiable`. One that asks for nothing but CI or some commands to pass, such as "The checks pass.", comes back `ci` when a workflow on the pull request runs those commands, and the merge ticks it once CI passes; with no such workflow, the session runs them itself. Where no workflow can run on the pull request at all, as when GitHub reports it disabled, the pipeline says so before verify starts: such a criterion then comes back `met` on the [Check record](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md) a code Stage left when it ran the Checks after its last commit, where every Check it asks for passed, and the session runs any command it names that the record does not hold ([From Ticket to merge](./ticket-to-merge.md#the-verify-stage-and-its-verdict)). A criterion that names no command, such as "The existing tests pass.", asks for the configured Checks the session judges it to mean, and every one when in doubt, so naming the commands bounds it.

Bound a criterion over inputs. The verify Stage tries to prove each criterion unmet, and after a fix it grades the whole branch again from the top. A criterion over inputs or forms the Ticket does not list, such as "flags none of …" over a pattern, "never loses an edit, however often" or "appears nowhere", can fail on a new counterexample at every verify, since each fix answers the one it was given. Three ways bound it: name the forms it covers, name the risk it leaves, or say which way a doubtful case goes.

## Blockers

Only GitHub's native `blocked by` links count ([ADR-0003](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0003-github-native-relations-only.md)), so what a Run takes is what GitHub's own UI shows as unblocked.

```bash
gh issue edit 23 --add-blocked-by 14,15      # add links to an existing issue
gh issue edit 23 --remove-blocked-by 15      # take one off
```

A Ticket waits while any of its blockers is open. A blocker that another Lane of the same Run is still working on is open too, and that is the whole of what keeps two Tickets out of each other's way: nothing else decides which Tickets are safe to run side by side. The moment a blocker merges, the Ticket it held back can be taken in the same Run. So link a blocker between Tickets that change the same code: the second is then built on the first, where without one they run side by side and the later one's rebase goes to the [conflict Stage](./ticket-to-merge.md#the-conflict-stage).

A `Blocked by` section in the body is fine as a human-readable copy, as long as every issue it names has a native link as well. When it names one without, the `body-only-blockers` guard refuses the Ticket. The guard reads only the section itself, so issue references elsewhere in the body are prose:

| Written as | Where the section ends |
|---|---|
| `Blocked by: #14, #15` on one line | At the end of that line |
| A `## Blocked by` heading followed by a list | At the end of the first list under it |

A reference to another repository (`other/repo#12`) is never read as a blocker.

## Labels

The labels are the triage state machine: one state label per issue at a time. `init` creates all six; [`labels`](./configuration.md#labels) renames them.

| Label | Put on by | What the pipeline does with it |
|---|---|---|
| `needs-triage` | Humans; the pipeline on its standing Notes issue | Nothing, except opening the Notes issue with it |
| `needs-info` | Humans | Nothing |
| `ready-for-agent` | Planning; a Release; a human handing a Ticket back | Takes the issue as a candidate. Removed at the claim |
| `in-progress` | Only a Run, at the claim | Marks a Ticket a Run holds. Removed at merge, Hand-off and Release |
| `ready-for-human` | A Hand-off | Leaves the Ticket alone until a human relabels it |
| `wontfix` | Humans | Nothing |

To keep the pipeline off a Ticket, take `ready-for-agent` off it, or assign someone: a candidate with any assignee is treated as claimed and passed over in silence. Do this before running the plugin's `/implement-spec` on a Spec in your own session: it leaves no mark on the Tickets it works, so a Run would take them too and do the same work again on other branches.

## Guards

Planning goes wrong in a few known ways. A guard passes such a candidate over before it is claimed and says once why, but never repairs the issue itself, so you fix the Planning output and run again. Every open `ready-for-agent` issue a Run looks at is a candidate, and the Frontier is the candidates left once the claimed and the blocked ones are dropped:

```mermaid
flowchart TD
  A["Open issue labelled ready-for-agent"] --> B{"Anyone assigned?"}
  B -- yes --> Z["Passed over in silence"]
  B -- no --> C{"Any native blocker open?"}
  C -- yes --> W["Waits, and is reported as blocked"]
  C -- no --> F["On the Frontier, lowest number first"]
  F --> G1{"Has sub-issues?"}
  G1 -- yes --> S["spec: warn, remove ready-for-agent"]
  G1 -- no --> G2{"Any - [ ] criterion?"}
  G2 -- no --> N["no-criteria: warn, keep label"]
  G2 -- yes --> G3{"Body names a blocker<br>with no native link?"}
  G3 -- yes --> O["body-only-blockers: warn, keep label"]
  G3 -- no --> CL["Claimed"]
```
<!-- Sources: src/frontier.ts, src/guards.ts, src/orchestrator.ts -->

| Reason | What the candidate did | What the pipeline does |
|---|---|---|
| `spec` | It has native sub-issues, so it is a Spec | Skips it and removes `ready-for-agent`: its Tickets are picked up one by one |
| `no-criteria` | No `- [ ]` line by someone with write access in its body or comments, so verify has nothing to grade | Skips it and keeps the label, since a comment can still add criteria. The warning asks for criteria the verify Stage can grade, posted in a comment; when the Ticket has ticked boxes and no unticked one, it says instead how many are ticked and asks to untick those not yet done |
| `body-only-blockers` | Its `Blocked by` section names an issue with no native link | Skips it and keeps the label; the body line is never read as a blocker |

Each skip posts one warning comment saying what to fix, at most once per reason, and appears in the Run summary as `skipped  #<n> <reason>`. Fix the issue and the next Run takes it.

## Related pages

- [Running](./running.md): the Frontier a Run drains, and a Run narrowed to named Tickets.
- [From Ticket to merge](./ticket-to-merge.md): what happens once a Ticket is claimed, and how verify grades the criteria.
- [Configuration](./configuration.md): renaming the labels.
- [Install and remove](./installation.md): `init` creates the labels and the conventions document.

## References

- [`src/guards.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/guards.ts), [`src/frontier.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/frontier.ts), [`src/acceptance-criteria.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/acceptance-criteria.ts), [`src/criteria.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/criteria.ts), [`src/trusted-criteria.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/trusted-criteria.ts), [`src/check-record.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/check-record.ts)
- [`src/orchestrator.ts` · `passOver`](https://github.com/jjongs2/ticket-runner/blob/main/src/orchestrator.ts), [`src/labels.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/labels.ts), [`src/adapters/gh-tracker.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/gh-tracker.ts)
- [`docs/agents/pipeline-conventions.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/agents/pipeline-conventions.md), [`docs/agents/triage-labels.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/agents/triage-labels.md), [`docs/templates/guard-comment.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/guard-comment.md), [`CONTRIBUTING.md`](https://github.com/jjongs2/ticket-runner/blob/main/CONTRIBUTING.md), [`docs/contributing/issues.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/contributing/issues.md)
- [ADR-0001](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0001-humans-plan-the-pipeline-executes.md), [ADR-0003](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0003-github-native-relations-only.md), [ADR-0009](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0009-acceptance-criteria-come-from-authors-with-write-access.md)
