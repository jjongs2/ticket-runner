Closes #<n>

**Handed off at <stage>.** <failure>

See the hand-off comment on #<n> for the branch, worktree and evidence.

Run `<runId>` · transcripts in `ticket-<n>/<runId>/` on the `ticket-runner/state` branch

The last line names the Run, and where the hand-off kept its Stages'
transcripts: the place the hand-off comment's `Transcripts:` line names, in the
same words. Kept off the remote, which the Target's `keepTranscripts` setting
decides, it reads on a workstation and on a cloud Host:

```
Run `<runId>` · transcripts in `.ticket-runner/runs/<runId>/<n>/` on the Host, kept off the remote
Run `<runId>` · transcripts kept off the remote, on the cloud Host, so they go with its VM
```

A workstation's directory is relative to the checkout, so a public body does
not publish the Host's home path.

The body is the hand-off's whether the hand-off opened the pull request or made
one that was already open a draft: that one's body is what an earlier pass or
Run published, describing a branch nothing is merging yet. A draft is opened
before the transcripts are kept, because the state records it, so its body is
written again once they are, wherever the Run keeps them.

The one hand-off that writes no such body is that of a green Ticket on a Target
whose config sets `merge` to `false`: its pull request is no draft and keeps the
body publishing gave it, which is what the human merging it reads.

## When the failure was unexpected

````
Closes #<n>

**Handed off at <stage>.** `<the one line of standard error>`

<details><summary>Evidence</summary>

```
`<command>` exited <code>
<what the command printed>
```

</details>

See the hand-off comment on #<n> for the branch, worktree and evidence.
...
````

A failure the pipeline did not expect gives its opening line as the hand-off
comment's `Failure:` line does: the one line its standard error held, as a code
span, where it held exactly one that is not blank, and otherwise the command and
how it exited, `` `<command>` exited <code> ``. Its evidence follows in the same
fenced Evidence block the comment carries, whole: the command and how it
exited, then what the command printed, or, where the opening line is already
the command, what it printed alone. A failure the pipeline expected has its
evidence in the comment only, and the body has no such block.

## When nothing was kept

```
...
See the hand-off comment on #<n> for the branch, worktree and evidence.

Run `<runId>`
```

The transcripts clause is dropped in exactly the cases the hand-off comment's
`Transcripts:` line is: a hand-off that removes the state keeps no transcripts
either, a Run that ran no Stage of the Ticket has none, and a remote that
refused the write has none to point at. A Run that keeps them on the remote
never names a place on the Host instead, since that Host may be gone by the
time a human looks.
