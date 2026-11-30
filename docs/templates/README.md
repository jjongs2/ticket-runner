# Pipeline output templates

The exact shapes written to GitHub and the terminal: the pipeline's own, which the orchestrator embeds, the Operator's skill, which `init` copies into a Target as it is, and the one a release PR carries. This folder is the source of truth for every shape, so change it here first. Angle-bracket fields are filled in; everything else is literal.

Humans read all of these, so each stays short: one line of status, details folded away. A Stage's reason for committing nothing is the one detail `handoff-comment.md` leaves unfolded, since it is what the human acts on.

`pr-body.md` and `squash-commit.txt` carry what a Stage answered rather than what the pipeline found: the implement or fix Stage, or the pr Stage, which revises the answers on a Ticket handed back with commits made since its hand-off. The pull request body is `Closes #<n>` and the body the Stage answered. The squash commit's first line is the pull request title, and the rest is the merge body: `Closes #<n>`, the problem and the solution the Stage answered, each line of them wider than 72 columns broken at its spaces (a wide character such as Hangul counts as two), and an `Unverified:` paragraph only when a criterion was unverifiable, or left to CI by the verify Stage when no CI ran on the pull request, whose evidence then ends ` (left to CI, which ran no check on the pull request)`, the criterion as its checkbox line on the Ticket reads after the box and its evidence joined into one line. `git log` renders no HTML, so nothing in it is folded. Where no Stage answered a solution, the branch's commit subjects stand in for it as `- <subject>` lines, after the problem when there is one; nothing is made up for a missing answer. `notes-issue.md` is written the same way: its first line is the issue title.

| Template | Written when | Marker |
|---|---|---|
| `progress-comment.md` | first Stage of a Ticket; edited in place afterwards | `<!-- ticket-runner:progress -->` |
| `handoff-comment.md` | a Ticket is handed to a human, except a green one on a Target that merges by hand whose every criterion was met; marked as history when the Ticket is claimed again | `<!-- ticket-runner:handoff -->` |
| `guard-comment.md` | a candidate is skipped by a guard | `<!-- ticket-runner:guard:<reason> -->` |
| `note-comment.md` | a Stage makes a Note, wherever it is routed, or a Ticket is released over a failing base branch | `<!-- ticket-runner:note -->` |
| `notes-issue.md` | a Note cannot reach a Ticket and no standing Notes issue is open | `<!-- ticket-runner:notes-issue -->` (issue body) |
| `pr-body.md` | the pull request is opened, and rewritten each time it is updated | none (PR body) |
| `draft-pr-body.md` | a hand-off opens the pull request as a draft, or makes an open one a draft; written again once the transcripts are kept. Never on a Target that merges by hand, whose green Ticket's pull request keeps the body `pr-body.md` gave it | none (PR body) |
| `squash-commit.txt` | the pull request is squash-merged | none (commit message) |
| `run-summary.txt` | a Run ends (terminal) | none |
| `live-status.txt` | a Run whose standard output is a terminal runs, redrawn every second below its lines until the summary takes its place (terminal only) | none |
| `init-report.txt` | `ticket-runner init` finishes (terminal) | none |
| `remove-report.txt` | `ticket-runner remove` takes the pipeline out of a Target, asks first, or says why it did not (terminal) | none |
| `stop-report.txt` | `ticket-runner stop` asks a Run to stop, or says why it did not (terminal) | none |
| `operator-skill.md` | `ticket-runner init` writes it into the Target as `.claude/skills/ticket-runner/SKILL.md` | none (a project skill) |
| `version-notes.md` | a release PR is opened, by the `cut-a-version` skill | none (a `CHANGELOG.md` section) |

`handoff-comment.md` and `draft-pr-body.md` name where a hand-off kept the Stages' transcripts, in the same words. Where depends on the Target's `keepTranscripts` setting: on the remote, `` `ticket-<n>/<runId>/` on the `ticket-runner/state` branch ``; kept off it on a workstation, `` `.ticket-runner/runs/<runId>/<n>/` on the Host, kept off the remote ``, relative to the checkout so a public comment does not publish the Host's home path; kept off it on a cloud Host, `kept off the remote, on the cloud Host, so they go with its VM`. A hand-off with no transcripts names none.

`version-notes.md` is the one shape nothing in the pipeline writes. A human cuts a version, the `cut-a-version` skill drafts that version's section of `CHANGELOG.md` in this shape, and the tag workflow publishes the section as the body of that version's GitHub Release (ADR-0007). It is kept here because the check on a release PR reads the same shape, and a shape two readers share belongs where every other one does.

`operator-skill.md` is the one shape the pipeline reads from this folder rather than embedding: it is long prose with no field to fill, so the package carries the file itself and `init` copies it into a Target verbatim, frontmatter and all. It is what an Operator, the Claude session a human opens on a cloud Host, follows, and a cloud session carries nothing over but the repository, so it has to be in the Target (ADR-0008). It names no version: the Operator reads the one to install off the conventions document's mark.

The conventions document `init` writes carries a marker of its own, `<!-- ticket-runner:version <number> -->`, and is the one that is *on* a first line rather than *being* one: it ends the document's heading, so no reader of the document meets it. It also changes, because what it carries is the version that wrote the copy — which is what lets `init` leave a Target a newer pipeline set up alone, and a Run warn about a copy from another version without touching it (ADR-0007). It is not in this folder because no template writes it: `src/conventions.ts` is the document's only shape.

Markers are how the pipeline finds its own writing again. A marker is the first line of the comment and never changes. A Ticket can carry more than one comment under the same marker: a hand-off that writes one writes a comment of its own each time, and the claim marks every one of them as history rather than only the newest. `note-comment.md` carries one without ever looking it up: nothing about a Note is edited or posted twice, but a human meeting it on an unrelated Ticket can tell what wrote it.

`notes-issue.md` is the one marker that is not on a comment at all: it is the first line of an issue body, and the only thing that identifies the standing Notes issue. A title can be renamed and a comment can be deleted; a body the pipeline wrote and never rewrites is what survives both. Its marker is deliberately not `note-comment.md`'s — one marks the issue, the other marks the Notes on it.

`note-comment.md` and `handoff-comment.md` are the templates that quote an agent's prose back to GitHub: a Note, and the reason a Stage gave for committing nothing. Both escape a leading `- [ ]` to `- \[ \]`. A Ticket's checkboxes are its Acceptance Criteria to every part of the pipeline that reads them, and neither is asking for any.
