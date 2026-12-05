# Code and templates

This page belongs to the contributing guide, which starts at [`CONTRIBUTING.md`](../../CONTRIBUTING.md).

## Code

- TypeScript, strict, ESM. Tests are vitest files named `*.test.ts` beside the code they test.
- The orchestrator depends on the three ports (`Tracker`, `AgentRunner`, `Workspace`) as interfaces. Adapters are thin: argument building and output parsing.
- Tests reach the orchestrator through in-memory fakes of the ports. The git-backed `Workspace` is tested against a real temporary repository. Tests never spawn `gh` or `claude`.
- Every external effect goes through a port, the pipeline's own state included: the Run lock and a Ticket's state go through `Workspace` like every other external effect (ADR-0004), so the tests that reach them use the in-memory fake rather than a temporary repo root.
- `scripts/` is this repository's own plumbing, what a workflow runs and no install carries. It stays thin: the judgement it needs is a module in `src/`, where the tests are.
- Name things in code with the glossary where a term fits; what the CLI prints says the terms in plain words, as the [Language](writing.md#language) section sets out. A capitalised term is coined, renamed or redefined only in Planning, and a Stage edits `GLOSSARY.md` only where an Acceptance Criterion gives the wording. Which words are terms follows the `domain-modeling` skill, applied strictly: a word that reads right in lowercase is not one.

## Templates

- `docs/templates/` holds the exact shapes the pipeline writes: progress and hand-off comments, guard warnings, [Note comments](../templates/note-comment.md) and the [standing issue Notes are gathered on](../templates/notes-issue.md), pull request bodies, the Run summary, and the [Operator's skill](../templates/operator-skill.md) `init` writes into a Target, the one shape the package carries as a file rather than embedding. It also holds the one shape no code writes, the [release notes](../templates/version-notes.md) a release PR carries. Change a shape there before changing the code that writes it.
