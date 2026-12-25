# What to choose in this repository

The common criteria are in the `autopilot` skill of the `workforce` plugin. Only what fits this product is here. Only a human merges a change to this file.

- **Users**: the maintainer, who runs the pipeline on their own repositories, this one included, from a workstation and from Claude Code cloud sessions. Up to three Lanes at once; the last Run was on 2026-12-05. Outside users are few and have opened no issue. Score frequency and harm for the maintainer.
- **The core job**: a Run takes a ready Ticket to a merged pull request that meets its Acceptance Criteria, and hands off what it cannot finish without losing the work.
- **Mature tools to learn from**: `gh`, Dependabot, and the merge queue of GitHub for how a tool reports and retries unattended work.
- **Where to look first**: the Notes in #372, then #415. A Note is a Stage's finding, not the maintainer's word: reproduce it at the latest `autopilot` before choosing it.
- **Ask, never decide alone**:
  - adding, removing or upgrading a dependency
  - `.github/workflows/`, `ticket-runner.json`, `CLAUDE.md`, `.claude/skills/release-pr/`
  - adding an ADR, or going against one that stands. ADR-0001 is why the product does not plan for its user
  - a command, flag or setting added, renamed or removed, and any change that needs an existing Target to run `init` again
  - a new host the pipeline contacts, or a new thing it writes to a Target or to GitHub
  - a term coined, renamed or redefined in `GLOSSARY.md`
  - removing tests
