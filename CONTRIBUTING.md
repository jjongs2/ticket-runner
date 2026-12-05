# Contributing

Conventions for humans and agents working in this repo. Vocabulary is defined in `GLOSSARY.md`; decisions in `docs/adr/`. What the pipeline requires of any Target, this repository included, is in [`docs/agents/pipeline-conventions.md`](docs/agents/pipeline-conventions.md), which `ticket-runner init` writes; this guide adds what is only ours and points at that document for the rest. Anything a config file or `--help` already answers is left out here on purpose. How work flows from an idea to a version, and why, is in [`docs/process/PROCESS.md`](docs/process/PROCESS.md).

## For outside contributors

- Open an issue from a template; the maintainer triages it and writes its Acceptance Criteria. Only a checkbox by someone with write access to this repository is an Acceptance Criterion, so a `- [ ]` line in your issue is a suggestion to the maintainer, not a criterion; the maintainer adopts the issue by posting its criteria in a comment.
- Pull requests are welcome for a triaged issue, or for a typo or doc fix without one. Title it in the [commit format](docs/contributing/git.md#commits) and start the body with `Closes #<n>` when there is an issue.
- `npm test` and `npm run typecheck` must pass; CI runs both.
- Report vulnerabilities privately, as [`SECURITY.md`](SECURITY.md) says.

The rest of this guide is for the maintainer and the pipeline's agents.

The contributing guide is this page and the pages under `docs/contributing/`; this table says which page holds each of its sections.

| Section | Page |
|---|---|
| Branches | [`docs/contributing/git.md`](docs/contributing/git.md#branches) |
| Commits | [`docs/contributing/git.md`](docs/contributing/git.md#commits) |
| Pull requests | [`docs/contributing/git.md`](docs/contributing/git.md#pull-requests) |
| Worktrees and local state | [`docs/contributing/git.md`](docs/contributing/git.md#worktrees-and-local-state) |
| Versions | [`docs/contributing/versions.md`](docs/contributing/versions.md#versions) |
| Issues | [`docs/contributing/issues.md`](docs/contributing/issues.md#issues) |
| README | [`docs/contributing/writing.md`](docs/contributing/writing.md#readme) |
| Wiki | [`docs/contributing/writing.md`](docs/contributing/writing.md#wiki) |
| Language | [`docs/contributing/writing.md`](docs/contributing/writing.md#language) |
| Code | [`docs/contributing/code.md`](docs/contributing/code.md#code) |
| Templates | [`docs/contributing/code.md`](docs/contributing/code.md#templates) |
