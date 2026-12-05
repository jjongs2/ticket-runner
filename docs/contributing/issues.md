# Specs and Tickets

This page belongs to the contributing guide, which starts at [`CONTRIBUTING.md`](../../CONTRIBUTING.md).

## Issues

Two kinds of issue exist, and the difference matters to the pipeline:

- A **Spec** (from `/to-spec`) describes a whole feature. It carries no state label. Tell `/to-spec` to skip `ready-for-agent`, or remove the label right after `/to-tickets` runs.
- A **Ticket** (from `/to-tickets` or `/triage`) is one agent session of work. It has `- [ ]` Acceptance Criteria in the body of an issue someone with write access opened, or in a comment one posted (ADR-0009), so an outside issue is adopted by posting its criteria in a comment. It is a native sub-issue of its Spec when it has one, and declares blockers with native `blocked by` edges (`gh issue create --parent <spec> --blocked-by <n,n>`). The body's `Blocked by` section is a human-readable copy, never the source of truth (ADR-0003).

Labels are the triage state machine in `docs/agents/triage-labels.md`: one state label per issue at a time. `in-progress` is set only by a Run. Tickets from `/to-tickets` skip triage; they arrive `ready-for-agent`.

Write issue titles in the glossary's words and keep them short. Describe behaviour, never file paths.
