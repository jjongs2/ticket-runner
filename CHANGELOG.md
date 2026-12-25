# Changelog

One section per Version, newest first, written in the Version PR that cut it and
published as the body of that Version's GitHub Release (ADR-0007). The shape is
`docs/templates/version-notes.md`.

## 0.6.9 (2026-12-25)

Only checkboxes by people with write access count as Acceptance Criteria, and a Stage runs the newest Opus unless its Target names a model.

### Stages

- A Stage runs the newest Opus the Host's `claude` knows, Opus 5.6 today, unless its Target names a model ([#428])
- The implement and fix Stages get the same numbered criteria verify grades ([#405])
- Stages are told where the contributing guide is and which of its links to read ([#408])

### Runs

- A checkbox is an Acceptance Criterion only when its author has write access ([#410])
- A merge GitHub calls already in progress is tried again, not handed off ([#390])
- A Run given issue numbers stops looking for work once each has had a Lane ([#392])

### Terminal

- A failed command's one line says why it failed, not which command ran ([#394])
- The Run summary is cut to the terminal's width ([#394])

### Versions

- A version reaches npm only from its release PR, once the maintainer approves ([#406])

### After upgrading

1. Where a bot or someone without write access wrote a Ticket's checkboxes, post its criteria in a comment of your own: a Run passes over a Ticket with no others
2. To stay on one model, name it as the `model` of each Stage in the Target's `ticket-runner.json`, such as `claude-opus-5-5`. An organization with zero data retention needs this, since Opus 5.6 keeps data for 30 days
3. Run `ticket-runner init` in each Target, then commit and push what it writes: the conventions document now says whose checkboxes count and where Stages look for the contributing guide

[#390]: https://github.com/jjongs2/ticket-runner/pull/390
[#392]: https://github.com/jjongs2/ticket-runner/pull/392
[#394]: https://github.com/jjongs2/ticket-runner/pull/394
[#405]: https://github.com/jjongs2/ticket-runner/pull/405
[#406]: https://github.com/jjongs2/ticket-runner/pull/406
[#408]: https://github.com/jjongs2/ticket-runner/pull/408
[#410]: https://github.com/jjongs2/ticket-runner/pull/410
[#428]: https://github.com/jjongs2/ticket-runner/pull/428

## 0.6.8 (2026-11-30)

A Run runs no Check on a Ticket's branch and leaves the merge to the pull request's CI, and in a terminal it shows what each Lane is doing.

### Stages

- A Stage has no turn limit, and the progress comment shows its context ([#359])
- Code Stages run the Checks once through a recorder, and verify grades on its record when no workflow can run ([#369], [#384])
- verify answers `ci` for a criterion that asks only for CI or some commands to pass ([#352])
- A fix Stage mends the promise a failure breaks, wherever the branch's changes break it ([#361])
- A fix for criteria added after a Hand-off spends no fix budget ([#355])
- A `pr` Stage revises a handed-back Ticket's pull request prose ([#357])
- A Stage's prompt goes in on stdin, so `pkill -f` on a Check's command ends no Stage ([#364])

### Runs

- No Check runs on a Ticket's branch; the pull request's CI gates the merge ([#352])
- The branch is renamed `agent/<n>-<slug>` once the implement Stage has committed ([#349])
- The wait for CI is skipped for a workflow GitHub has disabled ([#365])
- A Hand-off with no commit beyond the base pushes nothing and opens no draft ([#364])
- A Stage's output is written once, live, as its transcript ([#353])

### Terminal

- A Run in a terminal shows what each Lane is doing in a live status ([#373])
- The live status sets apart what ticks, redraws once a resize settles, and counts down in whole minutes ([#376], [#380], [#383])
- A Run's lines sit tighter under a full-width rule and survive a narrowed terminal ([#378])
- A Run's lines are coloured by what they ask ([#349])
- What the CLI prints says the glossary's terms in plain words ([#374])

### Docs

- The wiki is deployed from a version's tag when that version is cut ([#367])

### After upgrading

1. In each Target's `ticket-runner.json`, delete `maxTurns` from every Stage under `stages`: a Run refuses to start while it is there
2. In each Target, make CI run the `checks` commands on a pull request: a Run no longer runs them on a branch, and a Target with no CI merges code nothing ran
3. Run `ticket-runner init` in each Target, then commit and push what it writes: the conventions document and the Operator's skill now describe the renamed branch, the recorded Checks, no Check run on a branch and the `pr` Stage

[#349]: https://github.com/jjongs2/ticket-runner/pull/349
[#352]: https://github.com/jjongs2/ticket-runner/pull/352
[#353]: https://github.com/jjongs2/ticket-runner/pull/353
[#355]: https://github.com/jjongs2/ticket-runner/pull/355
[#357]: https://github.com/jjongs2/ticket-runner/pull/357
[#359]: https://github.com/jjongs2/ticket-runner/pull/359
[#361]: https://github.com/jjongs2/ticket-runner/pull/361
[#364]: https://github.com/jjongs2/ticket-runner/pull/364
[#365]: https://github.com/jjongs2/ticket-runner/pull/365
[#367]: https://github.com/jjongs2/ticket-runner/pull/367
[#369]: https://github.com/jjongs2/ticket-runner/pull/369
[#373]: https://github.com/jjongs2/ticket-runner/pull/373
[#374]: https://github.com/jjongs2/ticket-runner/pull/374
[#376]: https://github.com/jjongs2/ticket-runner/pull/376
[#378]: https://github.com/jjongs2/ticket-runner/pull/378
[#380]: https://github.com/jjongs2/ticket-runner/pull/380
[#383]: https://github.com/jjongs2/ticket-runner/pull/383
[#384]: https://github.com/jjongs2/ticket-runner/pull/384

## 0.6.7 (2026-11-22)

A pull request with no checks merges instead of being handed off, and a Stage loads nothing from the Host user's scope but the plugin.

### Stages

- A Stage loads the Target's own settings and `mattpocock-skills`, nothing else of the Host user's ([#345])
- Code Stages follow the Target's own title and commit rules, the scope optional ([#336])
- A fix Stage keeps the pull request title unless its fix changes what it says ([#336])

### Runs

- A pull request with no checks merges, its ci row reading `⚠️ no checks` ([#343])
- The wait for CI is skipped when no workflow can run on the pull request ([#343])
- The `gates` config key is gone; `"checks": []` runs a Target with no Check command ([#343])
- A Run refuses to start unless `mattpocock-skills` is installed with an install path ([#345])
- In a terminal, the Ticket and pull request numbers a Run prints link to GitHub ([#342])
- A green Ticket left to a human with every criterion met gets no hand-off comment ([#337])

### Docs

- The install page runs an unreleased commit from a clone, and no longer installs from GitHub's tags ([#339])

### After upgrading

1. In each Target's `ticket-runner.json`, delete `gates`, and write `"checks": []` where `gates.checks` was `false`: a Run refuses to start while `gates` is there. A `ciGraceMinutes` of `0` set only for want of CI can go too
2. In a Target that needs CI before a merge, set required status checks on GitHub that bind the account the Run merges as: a pull request with no checks now merges. A workflow with a `paths` filter then filters inside its job
3. On a Host that sets up Claude Code through its user settings (an `apiKeyHelper`, provider variables in `env`, hooks), export that setup into the Run's environment: a Stage no longer reads the user settings
4. Run `ticket-runner init` in each Target, then commit and push what it writes: the conventions document now marks the scope of a commit subject optional

[#336]: https://github.com/jjongs2/ticket-runner/pull/336
[#337]: https://github.com/jjongs2/ticket-runner/pull/337
[#339]: https://github.com/jjongs2/ticket-runner/pull/339
[#342]: https://github.com/jjongs2/ticket-runner/pull/342
[#343]: https://github.com/jjongs2/ticket-runner/pull/343
[#345]: https://github.com/jjongs2/ticket-runner/pull/345

## 0.6.6 (2026-11-15)

A Target can leave the merge to a human, a public Target's hand-off transcripts stay off its remote, and a Run releases a Ticket that GitHub or the remote failed.

### Stages

- Code Stages write the pull request body and the squash commit's problem and solution, with the verdict left out ([#321])
- Verify answers each criterion by its number, and fails a defect the branch made ([#324])

### Runs

- A Host, GitHub or remote fault releases the Ticket, after GitHub's 5xx errors are retried ([#325])
- A shallow clone is fetched in full at Run start ([#325])
- A Hand-off a fault cut short reads `handed`, unless the next Run resumes the Ticket ([#330])
- A hand-off names its worktree relative to the checkout, not by absolute path ([#330])
- `merge: false` leaves a green Ticket's merge to a human ([#328])
- A public Target's hand-off transcripts stay off its remote unless `keepTranscripts` is `true` ([#326])
- The progress comment gives durations to the second ([#332])

### Operator

- The Operator starts the Run detached, reports only Ticket endings, and may relabel a handed-off Ticket ([#327])

### After upgrading

1. Update the `mattpocock-skills` plugin to 1.3.0 or later: a code Stage invokes its `pr` skill, which older versions lack
2. Run `ticket-runner init` in each Target, then commit and push what it writes: the conventions document and the Operator's skill describe the new pull request body, verify's grading and the Operator's Run

[#321]: https://github.com/jjongs2/ticket-runner/pull/321
[#324]: https://github.com/jjongs2/ticket-runner/pull/324
[#325]: https://github.com/jjongs2/ticket-runner/pull/325
[#326]: https://github.com/jjongs2/ticket-runner/pull/326
[#327]: https://github.com/jjongs2/ticket-runner/pull/327
[#328]: https://github.com/jjongs2/ticket-runner/pull/328
[#330]: https://github.com/jjongs2/ticket-runner/pull/330
[#332]: https://github.com/jjongs2/ticket-runner/pull/332

## 0.6.5 (2026-11-05)

The conventions document `init` writes is cut to what the Stage prompts do not say, and a code Stage that commits nothing now says why in its Hand-off.

### Stages

- The verify Stage's evidence proposes no fix; the fix Stage treats one as a lead ([#310])
- A code Stage that commits nothing has its reason quoted in the Hand-off ([#312])
- A timed-out Stage's kill counts a zombie process as gone ([#295])

### Runs

- A Hand-off gives an unexpected failure one `Failure:` line, with its output printed once ([#302])
- The failing-base Note quotes the branch's own failure ([#298])
- A met criterion that matches no checkbox line gets a second chance to be ticked ([#297])
- State and lock commits no longer mention `#<n>`, so GitHub stops linking them to its issue ([#296])

### Conventions

- The conventions document is cut to what the Stage prompts do not say ([#309])
- The pipeline's text and the two documents `init` writes lowercase the words the glossary dropped ([#300])

### Wiki

- The wiki opens in the reader's language and system colour scheme, and a not-found page reloads a stale URL ([#301], [#308], [#311])

### Docs

- The glossary is cut to 18 terms, and a word it does not list is an ordinary word ([#287], [#293], [#304], [#314])
- The hand-written pull request template is dropped ([#294])

### After upgrading

Run `ticket-runner init` in each Target, then commit and push what it writes: the conventions document is shorter, and it and the Operator's skill now gloss the glossary's terms and write the words it dropped in lowercase.

[#287]: https://github.com/jjongs2/ticket-runner/pull/287
[#293]: https://github.com/jjongs2/ticket-runner/pull/293
[#294]: https://github.com/jjongs2/ticket-runner/pull/294
[#295]: https://github.com/jjongs2/ticket-runner/pull/295
[#296]: https://github.com/jjongs2/ticket-runner/pull/296
[#297]: https://github.com/jjongs2/ticket-runner/pull/297
[#298]: https://github.com/jjongs2/ticket-runner/pull/298
[#300]: https://github.com/jjongs2/ticket-runner/pull/300
[#301]: https://github.com/jjongs2/ticket-runner/pull/301
[#302]: https://github.com/jjongs2/ticket-runner/pull/302
[#304]: https://github.com/jjongs2/ticket-runner/pull/304
[#308]: https://github.com/jjongs2/ticket-runner/pull/308
[#309]: https://github.com/jjongs2/ticket-runner/pull/309
[#310]: https://github.com/jjongs2/ticket-runner/pull/310
[#311]: https://github.com/jjongs2/ticket-runner/pull/311
[#312]: https://github.com/jjongs2/ticket-runner/pull/312
[#314]: https://github.com/jjongs2/ticket-runner/pull/314

## 0.6.4 (2026-11-03)

A free Lane now takes a Ticket that joins the Frontier mid-Run, and the Run summary says what an API-key Run spent.

### Runs

- A free Lane looks at the Frontier every five minutes while another Lane is busy ([#282])
- The Run summary shows an API-key Run's spend, and a subscription Run's use of extra usage ([#276])
- A checks row no Check command ran reads `⚠️ no checks`, not `✅ passed` ([#273])
- `ciGraceMinutes` accepts `0`, for a Target with no CI ([#273])

### Conventions

- A commit subject is asked for its shape, `<type>(<scope>): <summary>`, not the Ticket number ([#280])
- The implement Stage passes the Ticket's URL to code-review as the spec ([#280])

### Docs

- `/cut-a-version` takes its notes from the span's issues, and shows the Specs behind the number ([#278])

### After upgrading

1. Run `ticket-runner init` in each Target, then commit and push what it writes: the conventions document no longer asks a commit subject to end with the Ticket number
2. A Target whose humans want each commit traced to its Ticket adds that rule to its own contributing guide

[#273]: https://github.com/jjongs2/ticket-runner/pull/273
[#276]: https://github.com/jjongs2/ticket-runner/pull/276
[#278]: https://github.com/jjongs2/ticket-runner/pull/278
[#280]: https://github.com/jjongs2/ticket-runner/pull/280
[#282]: https://github.com/jjongs2/ticket-runner/pull/282

## 0.6.3 (2026-10-24)

Stages run on the subscription unless a Run starts with `--api-key`.

### Runs

- A Stage runs on the subscription, not the Host's API key, unless the Run starts with `--api-key` ([#263])
- A Stage out of API credit or past its spend limit releases its Ticket ([#263])
- The Run summary names what the Run was billed to ([#263])
- A Run is refused when the remote Base branch lacks what `init` wrote ([#269])

### Docs

- The wiki tells each fact once, and says what to do where a reader is stuck ([#268])
- Switching language in the wiki keeps the section being read ([#265], [#266])

### After upgrading

Run `ticket-runner init` in each Target, then commit and push what it writes: the Operator's skill gained `--api-key`.

[#263]: https://github.com/jjongs2/ticket-runner/pull/263
[#265]: https://github.com/jjongs2/ticket-runner/pull/265
[#266]: https://github.com/jjongs2/ticket-runner/pull/266
[#268]: https://github.com/jjongs2/ticket-runner/pull/268
[#269]: https://github.com/jjongs2/ticket-runner/pull/269

## 0.6.2 (2026-10-22)

Stages run leaner, with the Checks left to the pipeline, and a Run releases a Ticket when the Base branch or the API failed it, not the Ticket's own work.

### Stages

- A Stage starts without the account's connectors, scheduling tools or memory ([#231])
- A Stage leaves the Checks to the pipeline, and a design conflict goes to a human ([#232])
- A timed-out Stage's background processes are killed, even when their shell has exited ([#231], [#240])
- The verify Stage's default limit is 130 turns and 30 minutes, up from 80 and 20 ([#233])

### Runs

- A Ticket whose failing Check the Base branch fails too is released, with a Note on the Notes issue ([#235], [#244])
- A transient API failure releases the Ticket, and a rate-limited Run says when the limit resets ([#233])
- A Run ends on the rate limit even when an API failure released a Ticket first ([#241])
- A hand-off's draft pull request carries the branch's title ([#234])

### Docs

- The glossary is `GLOSSARY.md`, as `mattpocock-skills` 1.3.1 names it ([#224])
- The Korean wiki keeps literal strings untranslated ([#243])

### After upgrading

Run `ticket-runner init` in each Target: the conventions document gained the Base-branch Checks rule, and carries this Version.

[#224]: https://github.com/jjongs2/ticket-runner/pull/224
[#231]: https://github.com/jjongs2/ticket-runner/pull/231
[#232]: https://github.com/jjongs2/ticket-runner/pull/232
[#233]: https://github.com/jjongs2/ticket-runner/pull/233
[#234]: https://github.com/jjongs2/ticket-runner/pull/234
[#235]: https://github.com/jjongs2/ticket-runner/pull/235
[#240]: https://github.com/jjongs2/ticket-runner/pull/240
[#241]: https://github.com/jjongs2/ticket-runner/pull/241
[#243]: https://github.com/jjongs2/ticket-runner/pull/243
[#244]: https://github.com/jjongs2/ticket-runner/pull/244

## 0.6.1 (2026-10-06)

Each Version now reaches npm and installs with `npm install -g ticket-runner`, and the conflict Stage works with `mattpocock-skills` 1.3.1.

### npm

- Each cut Version is published to npm, and the pipeline names `npm install -g ticket-runner` ([#216])
- The package's npm page carries keywords and a homepage ([#219])

### Fixes

- The conflict Stage runs without a skill, so `mattpocock-skills` 1.3.1 no longer breaks it ([#222])

### Docs

- The README shows the npm Version and the licence as badges ([#217])
- The wiki's diagrams read in the light theme ([#218])
- The Running page compares `/implement-spec` with a Run ([#222])
- Version notes open with a summary, and the Install page points upgrades at them ([#220])

### After upgrading

Run `ticket-runner init` in each Target to refresh the Operator's skill, which now installs from npm. The GitHub tag install keeps working.

[#216]: https://github.com/jjongs2/ticket-runner/pull/216
[#217]: https://github.com/jjongs2/ticket-runner/pull/217
[#218]: https://github.com/jjongs2/ticket-runner/pull/218
[#219]: https://github.com/jjongs2/ticket-runner/pull/219
[#220]: https://github.com/jjongs2/ticket-runner/pull/220
[#222]: https://github.com/jjongs2/ticket-runner/pull/222

## 0.6.0 (2026-09-29)

### ticket-runner

- The pipeline is `ticket-runner` in its package, command, branches, files and markers, under MIT ([#202])
- `ticket-runner remove` takes the pipeline out of a Target, refusing while work is in flight ([#204])
- The package leaves out the tests and their fakes ([#214])

### Runs

- `ticket-runner run 12 13` works only the Tickets it names ([#205])
- A Note is posted as a bold summary, then its Evidence, Impact and Next ([#195])

### Fixes

- A pull request takes the title its Stages answer, not its first commit's subject ([#206])
- A Stage is told it runs in the pipeline's checkout only in the pipeline's own repository ([#213])

### Docs

- A wiki at <https://jjongs2.github.io/ticket-runner/>, and a README rewritten for newcomers ([#207])
- ADR-0004, -0006 and -0008 read as decisions in force ([#211])

### After upgrading

Nothing reads the old name, so move each Target by hand, while no Run holds it and no Ticket is `in-progress`:

1. `npm uninstall -g agent-pipeline`, then `npm install -g "github:jjongs2/ticket-runner#semver:*"`
2. Rename `agent-pipeline.json` to `ticket-runner.json`, and `.agent-pipeline/` to `.ticket-runner/` in the directory and its `.gitignore` line
3. Delete `.claude/skills/agent-pipeline/`, and write `ticket-runner` for `agent-pipeline` in the `CLAUDE.md` section that points at the conventions document
4. Copy the State branch, when there is one, then delete both old branches: `git push origin origin/agent-pipeline/state:refs/heads/ticket-runner/state` and `git push origin --delete agent-pipeline/state agent-pipeline/lock`
5. Run `ticket-runner init`

[#195]: https://github.com/jjongs2/ticket-runner/pull/195
[#202]: https://github.com/jjongs2/ticket-runner/pull/202
[#204]: https://github.com/jjongs2/ticket-runner/pull/204
[#205]: https://github.com/jjongs2/ticket-runner/pull/205
[#206]: https://github.com/jjongs2/ticket-runner/pull/206
[#207]: https://github.com/jjongs2/ticket-runner/pull/207
[#211]: https://github.com/jjongs2/ticket-runner/pull/211
[#213]: https://github.com/jjongs2/ticket-runner/pull/213
[#214]: https://github.com/jjongs2/ticket-runner/pull/214

## 0.5.2 (2026-09-25)

### Progress comments

- A Ticket's Progress comment keeps each Run's own section, and drops another Run's footer from an earlier one ([#185], [#192])

### Fixes

- A Host without `gh` installed is told so, instead of being asked to log in ([#190])
- A Stage installs the Target's dependencies and keeps them past its clean-worktree check ([#191])
- A conflicting pull request hands off as a conflict, without waiting out the grace period ([#183])
- `init` counts a label GitHub already has as present, instead of failing ([#182])
- A pull request body names only the transcripts that outlive the Host ([#181])

### Versions

- `/cut-a-version` confirms the number and the notes with the maintainer before opening the Version PR ([#184])
- Attended work too small for a Ticket opens a pull request on `human/<slug>`, without one ([#184])

### After upgrading

- Run `agent-pipeline init` again in every Target: the Operator's skill's `gh` wording and its dependency-install line both changed.

[#181]: https://github.com/jjongs2/ticket-runner/pull/181
[#182]: https://github.com/jjongs2/ticket-runner/pull/182
[#183]: https://github.com/jjongs2/ticket-runner/pull/183
[#184]: https://github.com/jjongs2/ticket-runner/pull/184
[#185]: https://github.com/jjongs2/ticket-runner/pull/185
[#190]: https://github.com/jjongs2/ticket-runner/pull/190
[#191]: https://github.com/jjongs2/ticket-runner/pull/191
[#192]: https://github.com/jjongs2/ticket-runner/pull/192

## 0.5.1 (2026-09-25)

### Fixes

- A Ticket branches from, and rebases onto, the remote's Base branch, not the checkout's ([#177])

### After upgrading

- Run `agent-pipeline init` again in every Target, so a cloud Host installs this Version rather than the one stamped before.

[#177]: https://github.com/jjongs2/ticket-runner/pull/177

## 0.5.0 (2026-09-25)

### Cloud Host

- ADR-0008 records the cloud Host as a Claude Code cloud session; CONTEXT.md defines Host and Operator ([#145])
- The Tracker reads and writes issues, pull requests and the default branch over REST ([#158], [#159], [#170])
- The Operator's skill starts a Run or a Ticket in the background and installs `gh` when missing ([#166], [#172])

### Run lock and resume state

- The Run lock and a Ticket's resume state move to GitHub, behind a new Workspace port ([#160], [#164], [#162])
- A Ticket's branch pushes after every committing Stage and resumes from the remote, transcripts included ([#161], [#163])

### After upgrading

- Run `agent-pipeline init` again in every Target; readiness now refuses one missing branch deletion, a Version stamp, or the Operator's skill.

[#145]: https://github.com/jjongs2/ticket-runner/pull/145
[#158]: https://github.com/jjongs2/ticket-runner/pull/158
[#159]: https://github.com/jjongs2/ticket-runner/pull/159
[#160]: https://github.com/jjongs2/ticket-runner/pull/160
[#161]: https://github.com/jjongs2/ticket-runner/pull/161
[#162]: https://github.com/jjongs2/ticket-runner/pull/162
[#163]: https://github.com/jjongs2/ticket-runner/pull/163
[#164]: https://github.com/jjongs2/ticket-runner/pull/164
[#166]: https://github.com/jjongs2/ticket-runner/pull/166
[#170]: https://github.com/jjongs2/ticket-runner/pull/170
[#172]: https://github.com/jjongs2/ticket-runner/pull/172

## 0.4.5 (2026-09-23)

### Fixes

- The Checks now catch uncommitted work left in the worktree and spend the fix budget on it ([#143])
- The implement Stage's review now lands before it answers, and a later answer keeps every earlier Note ([#141])

### After upgrading

- nothing

[#141]: https://github.com/jjongs2/ticket-runner/pull/141
[#143]: https://github.com/jjongs2/ticket-runner/pull/143

## 0.4.4 (2026-09-23)

### Stages

- A Stage runs `claude-opus-5-5` by default, and a Target can set its effort ([#136])

### Hand-off

- A handed-off Ticket resumes from where it stopped, not from the start ([#135])
- The conventions document now says a handed-off Ticket keeps its State file too ([#138])

### After upgrading

- Run `agent-pipeline init` again in every Target; the conventions document's State file line now covers a handed-off Ticket too.

[#135]: https://github.com/jjongs2/ticket-runner/pull/135
[#136]: https://github.com/jjongs2/ticket-runner/pull/136
[#138]: https://github.com/jjongs2/ticket-runner/pull/138

## 0.4.3 (2026-09-22)

### Notes

- A Stage is told the bar a Note must clear before writing one, and the verify Stage holds itself to the same evidence standard ([#129])

### After upgrading

- nothing

[#129]: https://github.com/jjongs2/ticket-runner/pull/129

## 0.4.2 (2026-09-22)

### Notes

- A Note that reaches triage becomes a comment on one standing issue instead of opening a new one ([#124])
- The verify Stage can put what it finds outside the Acceptance Criteria in a Note ([#125])

### Fixes

- The Run lock checks a recycled pid against the holder's recorded start time ([#126])

### After upgrading

- nothing

[#124]: https://github.com/jjongs2/ticket-runner/pull/124
[#125]: https://github.com/jjongs2/ticket-runner/pull/125
[#126]: https://github.com/jjongs2/ticket-runner/pull/126

## 0.4.1 (2026-09-21)

### Fixes

- A pull request whose checks GitHub registers late waits out a grace instead of a hand-off ([#120])
- A hand-off comment left by an earlier Run is marked history when the Ticket is claimed again ([#118])
- An unknown option answers with the usage, not a stack trace ([#115])
- The usage explains the pipeline in plain words, and `-v` says the Version ([#117])

### Repository

- A `node_modules` symlink is ignored like the directory, and the broken one on `main` is gone ([#112])
- Version notes carry a link definition for every pull request they name ([#110])

### After upgrading

- Nothing is required; a Target whose Actions queue registers checks slowly can raise `ciGraceMinutes`, which defaults to 5.

[#110]: https://github.com/jjongs2/ticket-runner/pull/110
[#112]: https://github.com/jjongs2/ticket-runner/pull/112
[#115]: https://github.com/jjongs2/ticket-runner/pull/115
[#117]: https://github.com/jjongs2/ticket-runner/pull/117
[#118]: https://github.com/jjongs2/ticket-runner/pull/118
[#120]: https://github.com/jjongs2/ticket-runner/pull/120

## 0.4.0 (2026-09-20)

### Versions

- A Version is cut by merging a Version PR; the push to `main` tags it and publishes the Release; ADR-0007 ([#94], [#95], [#102], [#106])
- `agent-pipeline --version` says which Version this is, and the Run summary, Progress comments, `init` report and State files carry it ([#100])
- An install follows the highest tag rather than `main`, so the install line changed ([#102])
- A Run and `init` say when a newer Version is out, or the Target's conventions document is from another one, and refuse nothing over it ([#104])

### Fixes

- A Stage is told a Note's first sentence becomes its issue title ([#107])

### After upgrading

- Reinstall with the new line, which follows tags: `npm install -g "github:jjongs2/agent-pipeline#semver:*"`.
- Run `agent-pipeline init` again in every Target; the conventions document now carries the Version that wrote it, and a Run warns until it does.

[#94]: https://github.com/jjongs2/ticket-runner/pull/94
[#95]: https://github.com/jjongs2/ticket-runner/pull/95
[#100]: https://github.com/jjongs2/ticket-runner/pull/100
[#102]: https://github.com/jjongs2/ticket-runner/pull/102
[#104]: https://github.com/jjongs2/ticket-runner/pull/104
[#106]: https://github.com/jjongs2/ticket-runner/pull/106
[#107]: https://github.com/jjongs2/ticket-runner/pull/107

## 0.3.1 (2026-09-20)

### Stop

- `agent-pipeline stop` finishes the Lanes' Tickets and takes no more; Ctrl+C stays a kill; ADR-0006 ([#88], [#91], [#93])

### Fixes

- A Note stays off a claimed, closed or Spec issue ([#85])
- A rate limit is read off the 429, not the wording ([#87])

### After upgrading

- nothing

[#85]: https://github.com/jjongs2/ticket-runner/pull/85
[#87]: https://github.com/jjongs2/ticket-runner/pull/87
[#88]: https://github.com/jjongs2/ticket-runner/pull/88
[#91]: https://github.com/jjongs2/ticket-runner/pull/91
[#93]: https://github.com/jjongs2/ticket-runner/pull/93

## 0.3.0 (2026-09-19)

### Lanes

- A Run takes `lanes` Tickets at once, default one ([#82], [#83])
- One Lane at a time is in the Landing, rebase to post-merge pull; ADR-0005 ([#77], [#81])
- A Release stops the Run filling Lanes; busy Lanes finish ([#83])
- Ticket log lines start with `#<n>` ([#82])

### After upgrading

- Run `agent-pipeline init` again in every Target; the conventions document gained the Checks-in-parallel line. Keep `lanes` at one where Checks share a port or database.

[#77]: https://github.com/jjongs2/ticket-runner/pull/77
[#81]: https://github.com/jjongs2/ticket-runner/pull/81
[#82]: https://github.com/jjongs2/ticket-runner/pull/82
[#83]: https://github.com/jjongs2/ticket-runner/pull/83

## 0.2.0 (2026-09-18)

### Any Target

- `init` sets a Target up and reports what only a human can ([#71])
- A Run refuses a Target `init` has not set up ([#72])
- A Run works against the Target's Base branch; `baseBranch` overrides ([#70])

### After upgrading

- Run `agent-pipeline init` once in every Target; a Run now refuses one without it.

[#70]: https://github.com/jjongs2/ticket-runner/pull/70
[#71]: https://github.com/jjongs2/ticket-runner/pull/71
[#72]: https://github.com/jjongs2/ticket-runner/pull/72

## 0.1.1 (2026-09-18)

### Resuming

- A killed Run leaves Stranded Tickets; the next Run sweeps and resumes them ([#42])
- A branch that outlived its worktree is handed off, not reused ([#45])
- A setup hand-off names no missing worktree and pushes no branch ([#56], [#64])

### Fixes

- A killed Stage settles without waiting on descendants' pipes ([#41], [#54])
- A Check past `checkTimeoutMinutes` is killed and fails ([#58])
- A timed-out Stage is read from the kill, not exit code 124 ([#67])
- A Stage is read from every result event ([#51])
- A fix Stage that commits nothing ends the Ticket ([#48])
- CI evidence carries the failing job's log excerpt ([#46])
- Numbers are read only from issue or PR URLs ([#43])
- A Run ends at its first Release ([#49])

### After upgrading

- nothing

[#41]: https://github.com/jjongs2/ticket-runner/pull/41
[#42]: https://github.com/jjongs2/ticket-runner/pull/42
[#43]: https://github.com/jjongs2/ticket-runner/pull/43
[#45]: https://github.com/jjongs2/ticket-runner/pull/45
[#46]: https://github.com/jjongs2/ticket-runner/pull/46
[#48]: https://github.com/jjongs2/ticket-runner/pull/48
[#49]: https://github.com/jjongs2/ticket-runner/pull/49
[#51]: https://github.com/jjongs2/ticket-runner/pull/51
[#54]: https://github.com/jjongs2/ticket-runner/pull/54
[#56]: https://github.com/jjongs2/ticket-runner/pull/56
[#58]: https://github.com/jjongs2/ticket-runner/pull/58
[#64]: https://github.com/jjongs2/ticket-runner/pull/64
[#67]: https://github.com/jjongs2/ticket-runner/pull/67

## 0.1.0 (2026-09-17)

### Tickets

- `ticket <n>` takes a Ticket from Claim to squash merge: worktree, implement, Checks, Verify, rebase, PR, CI ([#9])
- One fix Stage per Ticket; a second failure hands off with a draft PR ([#27])
- A rebase conflict goes to a Conflict Stage ([#28])
- Squash commits keep the PR number, `Closes`, the Verdict and co-authors ([#20], [#24])

### Runs

- `run` drains the Frontier, lowest number first ([#14])
- Guards reject a Spec, missing Acceptance Criteria or body-only blockers, and warn once ([#25])
- A rate-limited Ticket is released, not handed off, and resumes from a State file ([#34], [#36])
- A Stage's Note goes to the Ticket it belongs to, or opens a `needs-triage` issue ([#39])
- One Progress comment per Ticket, edited in place ([#30])

### Fixes

- A Stage cannot start a nested Run ([#16])
- Stage logs are written while the Stage runs ([#22])
- The CI wait no longer gives up before checks register ([#18])

### After upgrading

- First Version. A Target needs the triage labels, `.worktrees/` and `.agent-pipeline/` gitignored, and Tickets with `- [ ]` criteria, native `blocked by` edges and `ready-for-agent`.

[#9]: https://github.com/jjongs2/ticket-runner/pull/9
[#14]: https://github.com/jjongs2/ticket-runner/pull/14
[#16]: https://github.com/jjongs2/ticket-runner/pull/16
[#18]: https://github.com/jjongs2/ticket-runner/pull/18
[#20]: https://github.com/jjongs2/ticket-runner/pull/20
[#22]: https://github.com/jjongs2/ticket-runner/pull/22
[#24]: https://github.com/jjongs2/ticket-runner/pull/24
[#25]: https://github.com/jjongs2/ticket-runner/pull/25
[#27]: https://github.com/jjongs2/ticket-runner/pull/27
[#28]: https://github.com/jjongs2/ticket-runner/pull/28
[#30]: https://github.com/jjongs2/ticket-runner/pull/30
[#34]: https://github.com/jjongs2/ticket-runner/pull/34
[#36]: https://github.com/jjongs2/ticket-runner/pull/36
[#39]: https://github.com/jjongs2/ticket-runner/pull/39
