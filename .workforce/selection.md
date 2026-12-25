# What to choose in this repository

The autopilot builds **new, experimental features** and nothing else. The common criteria in the `autopilot` skill of the `workforce` plugin look for problems the product already has, so this file replaces their gates, kinds and scores. How and when to choose, and who reviews the choice, stay as they are there. Only a human merges a change to this file.

- **Users**: the maintainer, who runs the pipeline on their own repositories, this one included, from a workstation and from Claude Code cloud sessions. Up to three Lanes at once. Outside users are few. Score for the maintainer.
- **The core job**: a Run takes ready Tickets to merged pull requests that meet their Acceptance Criteria, and hands off what it cannot finish without losing the work.
- **Mature tools to learn from**: other unattended coding agents, merge queues, CI systems and Dependabot. An idea may start from one, but copying a feature is no reason to build it.

## What is out

- Work an existing issue, pull request or Note asks for, in full or in part. Read them only to stay clear of them.
- Fixes, refactors, clean-up, documents and tests on their own. A defect found on the way is one `Friction:` comment on the log, not work. A defect an experiment made is fixed as part of that experiment.
- Work for its own sake: a feature nobody can say who would use.

## Gates

One no drops the idea.

1. **It is new.** It lets the user do something the product cannot do today.
2. **It has a bet.** One sentence: who does what better, and what would show that it does not work.
3. **It is off by default.** Without its switch the product behaves exactly as before, and a test proves it.
4. **It can be tried and tested here**, with the fakes the tests use. What only a real Run would show is written down.
5. **It is done in a day**, and is useful by itself. Cut a larger idea to its smallest useful part.
6. **It is easy to remove.** It sits in modules of its own, and touches existing ones only where it plugs in.

## Score

**Score = use + gain + evidence − cost.** Build at 4 or more, with evidence of at least 1. Take the highest, and one at a time: a selection chooses one idea at most.

| | 0 | 1 | 2 | 3 |
|---|---|---|---|---|
| **Use** | once or twice a year | now and then | most Runs | every Run |
| **Gain** | looks nicer | saves a few steps | saves a wait, a check by hand or a wrong turn | a Run does something it could not |
| **Evidence** | an idea only | follows from the code or from past Runs | a rough try showed it, or mature tools do it for the same reason | the maintainer asked for it |
| **Cost** | a few lines | one module and one plug-in point | several plug-in points | touches many parts, or needs care for good |

Choose nothing while three experiments on `autopilot` have not reached `main`: they wait for the maintainer's verdict. Record it as `Selection: <time>, 0 chosen`.

The common rule that every fourth piece of work removes something means an experiment of the autopilot's own that did not pay off.

## Ask, never decide alone

Leave these as `autopilot-proposed`:

- adding, removing or upgrading a dependency
- `.github/workflows/`, `ticket-runner.json`, `CLAUDE.md`, `.claude/skills/release-pr/`
- adding an ADR, or going against one that stands. ADR-0001 is why the product does not plan for its user
- changing or removing an existing command, flag or setting, or anything that needs an existing Target to run `init` again
- a new host the pipeline contacts, a new use of a credential, or a new kind of thing it writes to GitHub
- turning an experiment on by default
- a term coined, renamed or redefined in `GLOSSARY.md`
