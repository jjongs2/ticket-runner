---
title: Ticket 하나가 merge되기까지
description: Ticket 하나가 Run 안에서 claim부터 Stage, 판정, fix 기회를 거쳐 Landing까지 가는 길과, 그동안 보드에 남기는 기록을 정리했습니다.
---

# Ticket 하나가 merge되기까지

Run은 아무도 지켜보지 않으니, 세션 하나의 말만 믿고 merge할 수는 없습니다. 그래서 모든 [Ticket](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)은 같은 게이트를 같은 순서로 지납니다. 작업이 틀렸음을 증명하려 드는 두 번째 세션, 그리고 Target이 설정해 둔 pull request의 CI입니다. 파이프라인이 branch에서 직접 Check를 돌리지는 않습니다. 새 세션이 고칠 수 있는 실패라면 fix Stage를 딱 한 번 얻고, 그 밖의 실패는 사람에게 넘어갑니다. 한 Run의 Ticket들은 나란히 구현되지만 merge는 하나씩 하므로, CI가 판정한 코드가 그대로 base branch에 들어갑니다. [사람이 직접 merge하는](./configuration.md#merge) Target에서는 CI가 초록인 Ticket이 대신 Hand-off되고, 사람이 merge합니다.

이 페이지는 Ticket 하나를 claim부터 merge까지 따라갑니다. Hand-off, Release, Stop, 돌아오지 못한 Run처럼 중간에 멈추는 경우는 [Hand-off, 멈추고 이어 하기](./stopping-and-resuming.md)에서 다룹니다.

| 단계 | 하는 일 | 판단 주체 |
|---|---|---|
| claim | guard, state file, 담당자 지정, `ready-for-agent` → `in-progress` | 파이프라인 |
| worktree | `.worktrees/ticket-<n>`에 `agent/<n>`, implement Stage 뒤에 `agent/<n>-<slug>`로 이름이 붙음 | git, 그리고 implement Stage의 slug |
| implement Stage | worktree에서 `/mattpocock-skills:implement` 실행, 그다음 commit 안 된 변경이 없는지 확인 | 에이전트 |
| verify Stage | Acceptance Criteria와 branch가 만든 결함을 적대적으로 판정 | 판정을 읽은 파이프라인 |
| fix Stage | 실패 내용을 받은 새 세션, Ticket당 한 번, [Hand-off 뒤 더해진 기준](#criteria-added-after-a-hand-off)에는 한 번 더 | fix 기회 |
| pr Stage | Hand-off 뒤에 commit이 생긴 채 돌아온 Ticket에서만, verify를 통과한 뒤 새 세션 하나가 pull request의 제목, 본문, problem, solution을 고쳐 씀 | 에이전트, 돌려받을 때마다 한 번 |
| Landing | rebase, conflict Stage, pull request, CI, squash merge | 한 번에 Lane 하나 |
| merge 이후 | 충족된 기준에 체크, 정리 | 파이프라인 |

```mermaid
flowchart TD
    G["guard"] -->|통과| C["claim"]
    G -->|거절| S["건너뜀"]
    C --> W["worktree와 branch"]
    W --> I["implement Stage"]
    I --> V["verify Stage"]
    V --> R["rebase"]
    V -->|"Hand-off 뒤 commit이 생긴 채 돌아옴"| PS["pr Stage"]
    PS -->|"고쳐 썼든 아니든 계속 진행"| R
    R -->|충돌| X["conflict Stage"]
    R -->|깨끗함| P["pull request"]
    X -->|rebase 완료| P
    P --> CI["CI 대기"]
    CI -->|통과| M["squash merge"]
    CI -->|"통과, merge 끔"| H
    I -->|"commit 안 된 변경, fix 기회 남음"| F["fix Stage"]
    V -->|"고칠 수 있음, fix 기회 남음"| F
    X -->|"충돌 또는 commit 안 된 변경 남음, fix 기회 남음"| F
    CI -->|"실패, fix 기회 남음"| F
    F -->|commit함| V
    F -->|commit 없음| H["Hand-off"]
    O["그 밖의 실패, 또는 두 번째 실패"] --> H
```
<!-- Sources: src/orchestrator.ts, src/lifecycle.ts -->

fix Stage로 가는 화살표는 Ticket당 한 번만 탈 수 있습니다. 종류와 상관없이 두 번째 실패, 또는 fix Stage가 손쓸 수 없는 실패는 Hand-off입니다. 다만 [Hand-off 뒤 더해진 기준](#criteria-added-after-a-hand-off)을 충족하지 못한 판정은 fix 기회를 쓰지 않는 fix Stage로 갑니다. [pr Stage](#the-pr-stage)는 Ticket을 끝내지 않습니다. 끝까지 가지 못한 pr Stage는 이미 기록된 답변으로 계속 진행합니다. rate limit, API 장애, API 예산으로 멈춘 Stage, base branch도 똑같이 겪는 실패([아래](#a-failure-the-base-branch-shares)), 그리고 어느 단계에서든 [GitHub나 git remote가 장애를 일으킨 경우](./stopping-and-resuming.md#release-over-a-github-or-remote-failure)는 이 그림을 아예 벗어나 Ticket을 [Release](./stopping-and-resuming.md#release-on-a-rate-limit)합니다.

[Hand-off](./stopping-and-resuming.md#hand-off)는 claim을 풀고, `ready-for-human`을 달고, 실패와 작업이 있는 곳을 코멘트로 남기고, 열린 pull request를 draft로 되돌립니다. branch와 state file은 Target의 remote에 남습니다. 사람이 볼 즈음에는 작업한 Host가 없어졌을 수도 있기 때문입니다. 넘겨진 Stage들의 transcript는 [`keepTranscripts`](./configuration.md#keeptranscripts)에 따라 그 옆이나 Host에 남고, hand-off 코멘트가 그 위치를 알려 줍니다. 사람이 Ticket의 라벨을 `ready-for-agent`로 바꾸면 Ticket이 파이프라인으로 돌아가고, implement Stage를 다시 돌리지 않고 도달한 지점부터 이어 갑니다. [사람이 직접 merge하는](./configuration.md#merge) Target에서는 CI가 초록인 Ticket이 실패한 것 없이 [`merge`에서 Hand-off됩니다](./stopping-and-resuming.md#when-nothing-failed). state file은 파이프라인의 작업이 남지 않는 [setup에서의 Hand-off](./stopping-and-resuming.md#when-a-hand-off-does-less)에서 지워집니다. 새로 시작한 Ticket이 worktree가 생기기 전에 실패했거나, Run이 덮어쓰지 않으려 한 branch가 이미 있던 경우입니다. 거기서는 이 Run의 Stage가 하나도 돌지 않았으니 파이프라인이 이어 갈 것이 없습니다.

## claim {#the-claim}

claim은 Ticket에 '가져감' 표시를 해서 다른 Run이 가져가지 않게 합니다. Frontier는 담당자가 있는 Ticket을 모두 뺍니다. 아무것도 쓰기 전에 [guard](./planning.md)부터 실행됩니다. 파이프라인이 맡지 않을 이슈에 '가져감' 표시가 남는 일은 없습니다.

그다음 이 순서로 진행합니다.

1. **state file**을 씁니다. Ticket의 branch, 도달한 상태(`claimed`), fix 기회를 썼는지가 담깁니다.
2. `gh` 사용자를 Ticket의 담당자로 지정하고, `in-progress`를 붙이고 `ready-for-agent`를 뗍니다. Stranded Ticket은 이미 이 claim을 달고 있으니 다시 쓰지 않습니다.
3. Ticket에 아직 유효한 hand-off 코멘트가 있으면 지난 일로 표시합니다([Ticket 돌려주기](./stopping-and-resuming.md#handing-a-ticket-back)).

## worktree와 branch {#the-worktree-and-branch}

| | 값 |
|---|---|
| branch | claim할 때는 `agent/<n>`. implement Stage가 commit을 남기고 끝나면 Stage가 답한 slug로 `agent/<n>-<slug>` |
| worktree | Target 루트 아래 `.worktrees/ticket-<n>`, gitignore됨 |
| 분기 기준 | 방금 fetch한 remote의 base branch, upstream은 설정하지 않음 |

같은 이름의 branch가 이미 있으면 절대 재사용하지 않습니다. Ticket은 `setup`에서 Hand-off되고, 코멘트에 누구의 branch인지와 치우는 명령이 적힙니다. 재개되는 Ticket은 state file에 적힌 branch에서 이어 갑니다. 자세한 내용은 [Hand-off, 멈추고 이어 하기](./stopping-and-resuming.md)를 보세요.

Ticket 제목에서는 아무것도 잘라 내지 않습니다. 영어로 쓰지 않은 제목은 branch 이름에서 아무 뜻도 남기지 못하기 때문입니다. 대신 Ticket을 읽은 implement Stage가 `branch` slug를 답합니다. `^[a-z0-9]+(-[a-z0-9]+)*$`에 맞는 40자 이내의 slug로, Target이 어떤 언어로 쓰든 Ticket이 하는 일을 영어 단어로 말합니다. Stage가 commit을 남기고 끝나면, branch를 처음 push하기 전에 Run은 state file에 `agent/<n>-<slug>`를 기록하고, branch 이름을 바꾸고, 그 이름으로 push합니다. 그래서 remote에는 그 Ticket의 `agent/<n>`가 남지 않습니다. 이후에 쓰는 것은 모두 새 branch를 적습니다. 진행 상황 코멘트, pull request, Hand-off가 그렇습니다.

slug가 비어 있으면 branch는 아무 말 없이 `agent/<n>`로 남습니다. slug가 형식에 맞지 않을 때, state file 쓰기가 실패할 때, 새 이름의 branch가 Host나 remote에 이미 있을 때, `agent/<n>`가 이미 remote에 올라가 있을 때(끝까지 가지 못한 implement Stage가 push한 경우)도 `agent/<n>`로 남고, 이때는 `#<n> keeps agent/<n> · <why>`를 기록합니다. state file이 이미 다른 branch를 적고 있는 Ticket은 그 branch를 그대로 씁니다. state file을 쓰고 이름을 바꾸기 전에 Host가 죽으면, 그 Host의 다음 Run에는 길을 막는 branch가 남아 Ticket은 그 branch가 있는 worktree와 함께 `setup`에서 Hand-off됩니다. 다른 Host의 Run은 아무것도 push되지 않았으니 Ticket을 처음부터 다시 가져갑니다.

## Stage가 도는 방식 {#how-a-stage-runs}

[Stage](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)는 일 하나만 맡는 `claude -p` 자식 프로세스입니다([ADR-0002](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0002-claude-p-child-process-per-stage.md)).

모든 Stage는 Ticket의 worktree에서 `--permission-prompts none`, 설정된 `permissionMode`, 그리고 Stage별 `model`, `effort`, `maxMinutes`로 실행됩니다([설정](./configuration.md) 참고). 시간 한도는 프로세스와 그 프로세스가 띄운 것을 모두 kill해서 지킵니다.

**Stage가 보는 것.** branch의 파일들이고, Target의 `CLAUDE.md`도 그중 하나입니다. 그래서 `init`이 쓴 것은 base branch에 들어간 뒤에야 Stage에 닿습니다. MCP 서버는 claude.ai connector까지 포함해 하나도 없고, auto memory도, 예약처럼 세션 밖에서 작동하는 도구도 없습니다. MCP 서버가 필요한 일은 Stage가 할 수 없습니다.

| Stage | 프롬프트 첫머리 | 구조화된 답변 |
|---|---|---|
| implement | `/mattpocock-skills:implement <issue URL>`, 이어서 번호를 매긴 기준 | 선택 항목 `title`, `body`, `problem`, `solution`, [`notes`](#notes), `noCommitReason` |
| verify | `Ticket: <issue URL>`과 번호를 매긴 기준, 스킬 없음 | 판정, 선택 항목 `notes` |
| fix | `Ticket: <issue URL>`과 번호를 매긴 기준, `/mattpocock-skills:pr` 말고는 스킬 없음 | 선택 항목 `title`, `body`, `problem`, `solution`, `notes`, `noCommitReason` |
| conflict | `Ticket: <issue URL>`, 스킬 없음 | 없음 |
| pr | `Ticket: <issue URL>`, `/mattpocock-skills:pr` 말고는 스킬 없음 | `title`, `body`, `problem`, `solution`. 기록된 것을 유지하려면 각각 빈 문자열 |

프롬프트 마지막에는 Stage별 [`extraPrompt`](./configuration.md#stages)가 붙습니다.

**Stage가 쓰는 글과 그 언어.** `title`은 [pull request](#pull-request)와 squash commit의 제목이고, `body`는 `Closes #<n>` 아래에 들어가는 pull request 본문이고, `problem`과 `solution`은 [squash commit](#squash-merge-and-its-commit) 본문의 첫머리가 됩니다. Target이 정한 형식이 먼저입니다.

| 답변 | 형식 |
|---|---|
| `title`, commit 제목 | `<type>[(<scope>)]: <summary>`. 기여 가이드가 commit 제목이나 pull request 제목에 정한 type, scope, 표현을 따르고, 정한 것이 없으면 형식만 따름. fix Stage는 자기 수정이 제목의 내용을 바꾸지 않으면, pr Stage는 branch가 제목에서 벗어나지 않았으면 `title`을 빈 문자열로 답해 앞의 제목을 유지 |
| `body` | Target의 기여 가이드나 `.github/PULL_REQUEST_TEMPLATE.md`가 `Closes` 줄 밖에 정한 형식. 둘 다 정하지 않았으면 `/mattpocock-skills:pr`를 실행해 씀 |
| `problem`, `solution` | 기여 가이드가 commit 본문에 정한 형식. 정하지 않았으면 바뀌기 전 상태와 그 영향, 그리고 변경이 하는 일과 그 이유를 각각 두 문장 이내로, Ticket을 열지 않아도 읽히게 |

기여 가이드는 Stage가 `.github/`, 루트, `docs/` 순서로 찾아 처음 나오는 `CONTRIBUTING.md`입니다. Stage는 표가 기여 가이드에 맡긴 것을 쓰기 전에 이 파일을 엽니다. 기여 가이드의 링크는 같은 저장소 안의 파일로 가는 것만, 찾는 규칙에 대해 기여 가이드가 그 파일을 가리킬 때만, 한 번만 따라가고 링크된 파일에서 더 나아가지 않습니다. 위키를 포함해 저장소 밖의 URL은 따라가지 않습니다. 그런 파일이 없는 Target에는 기여 가이드가 없고, 각 답변은 표가 그 경우에 정한 형식을 따릅니다.

`body`, `problem`, `solution` 어느 것에도 제목, 이슈 참조 앞의 closing keyword, 스크린샷, 로컬 경로는 넣지 않습니다. 답하는 Stage는 모두 Note, 판정의 근거, 이 답변들을 Target의 기여 가이드가 이슈와 commit에 정한 언어로 쓰고, 정한 언어가 없으면 Ticket이 쓰인 언어로 씁니다. 기준의 문구는 Ticket에 적힌 그대로 둡니다. 진행 상황 표처럼 파이프라인이 직접 쓰는 줄은 영어 그대로입니다.

**Stage가 과금되는 곳.** Stage는 Host의 `ANTHROPIC_API_KEY`를 환경에서 뺀 채 Claude 로그인으로 돌아갑니다. Run을 [`--api-key`](./running.md#api-key)로 시작했으면 그 키로 돌아갑니다. 세션의 `apiKeySource`가 다른 곳을 말하면 Run의 로그와 요약이 그 Stage를 짚습니다.

Stage마다 디스크에 무엇을 남기는지는 [로그와 transcript](./running.md#logs-and-transcripts)에 있습니다.

**Stage가 끝나는 방식.** runner는 세션이 무슨 말을 했는지가 아니라 마지막 `result` 이벤트를 읽습니다.

| 실패 | 진행 상황 칸 | 뜻 |
|---|---|---|
| `timed-out` | `❌ timed out` | `maxMinutes`에서 kill됨 |
| `out-of-budget` | `⏸ out of API budget` | API 키의 크레딧이나 지출 한도. `--api-key` Run에서만 겪음. Ticket을 Release함 |
| `rate-limited` | `⏸ rate limited`, `--api-key` Run이면 `⏸ API rate limited` | 요금제의 rate limit, `--api-key` Run이면 API의 rate limit. Ticket을 Release함 |
| `api-error` | `⏸ API failure` | CLI가 재시도를 포기한 일시적인 API 장애. Ticket을 Release함 |
| `nonzero-exit` | `❌ exited non-zero` | 그 밖에 실패한 세션 |
| `invalid-result` | `❌ invalid result` | verify Stage가 판정을 아예 내놓지 않음 |

[pr Stage](#the-pr-stage)에서는 Release하지 않는 실패가 `❌` 대신 `⚠️`로 적힙니다(`⚠️ timed out` 등). Ticket은 계속 진행합니다.

## implement Stage {#the-implement-stage}

implement 스킬이 Ticket을 읽고, 만들고, 리뷰합니다. 리뷰에서 나온 수정까지 commit한 뒤 Stage는 branch 전체에 대해 `title`, `body`, `problem`, `solution`을 답하고, `branch` slug도 답합니다([위](#the-worktree-and-branch)). Stage는 push하지 말라는 지시를 받습니다.

**받는 기준.** 파이프라인은 Ticket을 claim할 때 체크되지 않은 기준에, 본문의 것부터 각 코멘트의 것 순으로 번호를 매기고, 박스 아래 들여 쓴 줄을 함께 붙입니다([작업 계획하기](./planning.md#acceptance-criteria)). implement, verify, fix Stage는 모두 이 목록 하나를 받습니다. 각 Stage는 이 목록이 전부라는 말을 듣습니다. claim 뒤에 더해진 것처럼 목록에 없는 Ticket의 체크박스는 Acceptance Criterion이 아니며, 만들지도 판정하지도 않습니다. 리뷰는 Ticket을 직접 읽으므로, implement Stage는 리뷰에도 이를 알리라는 지시를 받습니다.

세션이 끝나면 파이프라인은 [Note](#notes)를 보내고, 비어 있지 않은 답변을 state file에 기록합니다. 그다음은 이렇습니다.

- 끝까지 가지 못한 Stage는 commit이 있으면 `agent/<n>`로 push해 다른 Host의 Run도 거기서 이어 갈 수 있게 하고, `implement`에서 Hand-off됩니다. 이름은 바꾸지 않습니다.
- base branch보다 commit이 하나도 늘지 않은 branch도 Hand-off됩니다. 조용히 포기한 에이전트는 판정할 거리를 남기지 않기 때문입니다. Stage가 `noCommitReason`에 이유를 답했다면 hand-off 코멘트가 그 이유를 인용합니다.
- 그 외에는 branch에 이름을 붙여 push하고, Run이 `#<n> implemented · <branch>`를 출력하고, state file이 `implemented`로 넘어가, 이후 어떤 Run도 이 Stage 비용을 다시 치르지 않습니다.

## commit 안 된 변경 없음 {#nothing-uncommitted}

implement나 fix Stage가 끝난 뒤 어떤 commit에도 없는 변경이 worktree에 있으면 실패이고, 해당 경로를 전부 알려 주며, 무엇이 branch를 판정하기도 전에 fix 기회를 씁니다. 그 Stage의 줄은 `✅ committed` 대신 `❌ uncommitted work`가 됩니다. 설치한 의존성 같은 gitignore 파일은 세지 않습니다. 이어 하는 Ticket의 worktree에도 같은 guard가 `setup` 줄로 돌고, conflict Stage 뒤에도 pull request 전에 돕니다.

## 코드 Stage가 Check를 돌린다 {#the-code-stages-run-the-checks}

파이프라인은 Stage 뒤에도, Run이 Ticket을 이어 할 때도 branch에서 [Check](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)를 띄우지 않습니다. 코드 Stage의 작업이 push되면 곧바로 verify가 시작됩니다. implement와 fix Stage는 작업하는 동안에는 바꾼 부분에 닿는 테스트만, commit한 뒤에는 전체 Check를 파이프라인의 recorder를 거쳐 한 번 돌리라는 지시를 받습니다. 프롬프트는 recorder를 절대 경로로, 넘길 Bash `timeout`과 함께 알려 줍니다. implement는 자기가 띄우는 리뷰 sub-agent마다 그 지시문에 Check는 recorder의 몫이라고 적으라는 지시도 받습니다. 전체 Check는 리뷰의 수정이 commit된 뒤 한 번 돌므로 Check가 통과하기를 요구하는 기준은 리뷰가 확인할 것이 아니고, sub-agent는 설정된 Check 명령을 그대로 돌리지도, 테스트 러너로 모든 테스트를 돌리지도 않는다는 것입니다. 테스트 파일을 통째로 돌리는 것을 포함해, 그보다 좁은 실행은 sub-agent가 정합니다. recorder는 모든 Check를 순서대로 돌리고, [`checkTimeoutMinutes`](./configuration.md#checks)가 지나도 돌고 있는 Check는 죽여 실패로 치며, Stage의 로그 디렉터리에 [Check record](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)를 남깁니다. 각 Check의 종료 코드, 그리고 첫 Check 전과 마지막 Check 뒤에 읽은 `HEAD`의 tree와 worktree가 깨끗했는지입니다. 출력을 `tail`이든 무엇이든으로 pipe해도 기록되는 것은 달라지지 않습니다. Bash 호출 한 번으로 모든 Check를 돌릴 수 있도록, 모든 Stage는 Check 명령 수에 `checkTimeoutMinutes`를 곱한 것보다 큰 Bash 상한으로 돕니다. Host의 환경 변수나 Target의 설정이 이미 더 큰 상한을 정했으면 그 값을 씁니다.

Check record는 설정된 모든 Check의 종료 코드가 0이고, 두 번 읽을 때 모두 worktree가 깨끗했고, 두 번 읽은 tree가 모두 verify가 판정하는 branch 끝의 tree이고, 이 Run에서 Ticket의 마지막 코드 Stage가 썼을 때만 인정됩니다. 그 뒤에 commit이 더 생기기 전의 record, 앞선 코드 Stage의 record, 이어 하는 Ticket처럼 앞선 Run의 record는 인정되지 않고, 세션이 중간에 끊은 실행은 record를 남기지 않습니다. verify는 pull request에서 돌 수 있는 workflow가 없을 때만 record로 판정합니다([아래](#the-verify-stage-and-its-verdict)). 그 밖에는 Check로 branch를 판정하는 것이 없습니다. merge를 막는 것은 Target의 주인이 설정해 둔 pull request의 [CI](#ci-wait-and-grace-period)입니다. 명령인 [`checks`](./configuration.md#checks)는 Stage 프롬프트에 이름이 오르고, CI가 실패했을 때 branch의 merge-base에서 그 실패를 가리는 데 쓰입니다([아래](#a-failure-the-base-branch-shares)). CI가 없는 Target은 `ci` 줄이 `⚠️ no checks`나 `⚠️ no workflow runs`인 채로 merge하므로, 아무것도 돌려 보지 않은 코드가 merge됩니다.

## verify Stage와 판정 {#the-verify-stage-and-its-verdict}

merge 전에 코드를 리뷰하는 사람이 없고, 코드를 쓴 세션은 그 코드가 제대로 도는지 물어보기에 가장 믿기 어려운 상대입니다. 그래서 플러그인 스킬 없이 새로 띄운 세션이 각 Acceptance Criterion이 충족되지 **않았음**을 증명하려고 합니다. 세션은 implement Stage가 받은 것과 같은, 번호를 매긴 [기준](#the-implement-stage)을 받습니다. 세션은 코드를 돌려 보고, 버릴 테스트를 써도 되지만 commit은 하면 안 됩니다. Check 명령이 설정돼 있으면, 파이프라인은 그 명령을 돌리지 않으니 branch를 판정하려고 돌리지 말고 대상을 좁힌 테스트와 탐색에, Check record를 받았으면 버릴 테스트와 탐색에 턴을 쓰라는 말도 듣습니다. 세션이 시작되기 전에, 파이프라인은 [CI 대기](#ci-wait-and-grace-period)와 같은 방식으로 branch의 워크플로 파일, branch가 바꾸는 경로, GitHub가 비활성으로 알리는 워크플로, Actions가 켜져 있는지를 보고 pull request에서 워크플로가 돌 수 있는지 판단합니다. 돌 수 있는 워크플로가 없으면 verify는 그 사실을 듣고, 프롬프트에서도 판정의 스키마에서도 `ci` 상태를 받지 않으며, 인정되는 [Check record](#the-code-stages-run-the-checks)가 있으면 그 명령, 종료 코드, tree를 받습니다. record를 받으면, record에 남은 Check가 돌리는 테스트는 모두 판정하는 tree에서 통과했다는 말을 듣습니다. 그래서 어느 기준을 위해서든 그 테스트를 그대로 다시 돌리지 않고, 테스트가 무엇을 확인하는지 읽은 뒤 버릴 테스트와 탐색을 대신 씁니다. Check가 빼놓은 suite의 테스트처럼, record에 남은 Check가 돌리는지 알 수 없는 테스트는 돌려도 됩니다. 그러면 명령이 통과하기를 요구하는 기준이 이름 댄 명령 가운데 record에 없는 것은 직접 돌려도 됩니다. 문서로 남은 결정이나 다른 기준을 뒤집지 않고는 충족할 수 없는 기준은 `unmet`으로 두고, 근거에 사람의 결정이 필요하다고 적습니다. `unmet` 기준의 근거에는 실패가 어디에 있는지, 무엇을 돌리거나 읽었는지, 무엇을 기대했고 무엇이 나왔는지, 그리고 반례를 적습니다. 고칠 방법은 제안하지 않습니다. 다만 Ticket, 문서로 남은 결정, 다른 기준이 정한 한계는 출처를 밝혀 인용할 수 있습니다. 임시 파일은 끝난 뒤 버리므로 pull request에 섞이지 않습니다.

이 세션은 branch 자체도 판정합니다. branch가 들여온 결함이나 branch가 더한 코드 안의 결함을 `unmet` 기준에 필요한 만큼의 근거로 보이면, Note가 아니라 판정의 `defects`에 적습니다. Ticket이 범위 밖으로 둔 것이거나 문서로 남은 결정이 받아들인 것은 예외입니다. 세션은 이 Run에서 이 Ticket의 implement와 fix Stage가 쓴 Note도 받으므로, 그 가운데 branch의 결함이 있으면 그것도 판정합니다. 그 밖에 찾은 것은 [Note](#notes)로 세션을 나갑니다.

**판정**은 기준마다 번호로 `met`, `unmet`, `unverifiable`, `ci` 중 하나를 근거와 함께 매기고, branch의 결함을 적습니다. 에이전트 자신의 통과 여부 판단은 참고일 뿐이고, 파이프라인이 직접 판단합니다. 통과 조건은 **`unmet`이 하나도 없고, branch의 결함이 없고, `met`이나 `ci`가 하나 이상**인 것입니다. 그 뒤로 기준을 보여 주는 곳(fix와 재판정 verify의 프롬프트, hand-off, squash commit)은 모두 판정이 옮겨 적은 문구가 아니라 Ticket의 체크박스 줄을 그대로 씁니다.

| 판정 | 진행 상황 칸 | 결과 |
|---|---|---|
| 통과 | `✅ <k> met`, 있으면 뒤에 `· <c> to CI`와 `· <u> unverifiable` | Landing으로 |
| `unmet`이 있음 | `❌ <u> unmet` | fix 기회를 씀. 단, 그중 하나가 [Hand-off 뒤 코멘트로 더해진 기준](#criteria-added-after-a-hand-off)이면 쓰지 않음. fix Stage는 충족되지 않은 기준과 그 근거를 받음 |
| branch가 만든 결함 | `❌ <d> defects` 또는 `❌ <u> unmet · <d> defects` | `unmet`과 같음. fix 기회를 쓰고, fix Stage는 결함마다 그 근거를 받음 |
| 받은 번호를 빠뜨리거나, 두 번 답하거나, 받지 않은 번호에 답함 | `❌ misnumbered` | Hand-off. Ticket을 판정하지 않은 것 |
| 전부 `unverifiable` | `❌ no evidence` | Hand-off. merge할 근거가 없음 |
| 없거나 형식이 틀림 | `❌ no verdict` | Hand-off |

**CI에 맡기는 기준.** pull request의 CI나 몇몇 명령이 통과하기만을 요구하는 기준("The checks pass." 같은 것)은, `.github/workflows/`의 워크플로가 이 pull request에서 돌고(트리거와 `paths` 필터가 branch의 변경을 받아들이고) 기준이 이름 댄 명령을 모두 돌린다면(통째로든 job 여럿에 나눠서든) `ci`로 답합니다. 근거에는 그 워크플로와 step을 적습니다. GitHub는 건너뛴 job을 통과로 치므로, `paths` 필터가 branch를 건너뛰는 워크플로는 그 명령을 돌리는 워크플로가 아닙니다. 그렇지 않으면 세션이 기준이 이름 댄 명령을 직접 돌려 판정합니다. `ci` 기준은 CI가 통과하면 체크됩니다. CI 대기가 `⚠️ no checks`나 `⚠️ no workflow runs`로 끝나면 체크되지 않고 `unverifiable` 기준이 나오는 곳마다 함께 이름이 오르며, 그때 `met` 기준이 하나도 없는 Ticket은 merge할 근거가 있는 기준이 없으니 Hand-off됩니다. pull request에서 돌 수 있는 워크플로가 아예 없으면, 아래 표처럼 verify는 `ci`를 받지 않고 그런 기준을 Check record로 판정합니다.

verify가 무엇을 듣고 그런 기준이 무엇으로 돌아오는지는 verify가 시작되기 전에 파이프라인이 무엇을 찾았는지에 달려 있습니다.

| 파이프라인이 찾은 것 | verify가 듣는 것 | 몇몇 명령이나 CI가 통과하기만을 요구하는 기준 |
|---|---|---|
| 돌 수 있는 워크플로가 있음 | 위와 같음 | `ci`, CI가 통과하면 체크됨 |
| 돌 수 있는 워크플로가 없음 | 그 사실, 답할 `ci` 상태가 없다는 것, 인정되는 Check record가 있으면 그 명령, 종료 코드, tree | 기준이 요구하는 Check가 Check record에서 모두 통과했으면 `met`. 기준이 이름 댄 명령 가운데 record에 없는 것은 verify가 직접 돌리고, 인정되는 record가 없으면 모두 돌림 |
| 돌 수 있는 워크플로가 있었는데, verify가 `ci`로 답한 뒤 CI가 돌지 않음 | – | `unverifiable` |

Check와 Target의 CI가 같은 명령을 돌린다는 보장은 없습니다. CI는 다른 인터프리터 버전으로 돌 수도 있고, Check가 빼놓은 테스트를 돌릴 수도 있습니다. 그래서 파이프라인이 Check record를 곧바로 충족된 기준으로 바꾸지 않고, verify가 워크플로의 step에 맞춰 보듯 기준마다 그것이 요구하는 Check에 맞춰 봅니다. "The existing tests pass."나 "CI passes."처럼 명령을 이름 대지 않는 기준은 verify가 그 뜻으로 판단한 설정된 Check를 요구하는 것이고, 애매하면 설정된 모든 Check를 요구하는 것입니다. `ci` 줄과 진행 상황 코멘트는 record가 없을 때와 똑같이 읽힙니다.

`unmet` 기준이나 결함 때문에 fix를 거친 뒤의 verify는 첫 판정의 `unmet` 기준과 결함을 그 근거와 함께 받습니다. 그 반례가 사라지고 기준 전체가 성립해야만 충족이라는 말도 함께 듣습니다. 이 verify가 fix의 코드에서 찾은 결함은 다른 두 번째 실패처럼 Hand-off이므로, 이 게이트가 되풀이되지는 않습니다. 하나뿐인 예외는 [Hand-off 뒤 코멘트로 기준이 더해진](#criteria-added-after-a-hand-off) 채 돌아온 Ticket입니다. 이 Ticket은 돌려받을 때마다 한 번 fix를 더 받습니다.

## fix Stage와 fix 기회 {#the-fix-stage-and-the-fix-budget}

fix 기회는 Ticket당 fix Stage 한 번이고, 그 뒤에도 실패하면 사람에게 넘어갑니다. [Hand-off 뒤 더해진 기준](#criteria-added-after-a-hand-off)이 따로 받는 fix 하나는 예외입니다. fix Stage는 같은 branch에서 `/mattpocock-skills:pr` 말고는 플러그인 스킬 없이 새로 띄운 세션이고, 실패와 그 근거, 번호를 매긴 [기준](#the-implement-stage)을 받습니다. branch에 대해 마지막으로 답한 `title`, `body`, `problem`, `solution`도 함께 받습니다. 수정으로 내용이 달라지는 답변은 branch 전체에 맞게 고쳐 다시 답하고, 그대로 맞는 답변은 비워 답해 앞의 것을 남깁니다. `unmet` 기준이나 branch의 결함 때문에 불려 왔는데 그중 하나라도 문서로 남은 결정이나 다른 기준을 뒤집어야만 충족되거나 고쳐진다면, 아무것도 commit하지 말고 `noCommitReason`에 이유를 밝히라고 합니다. 그러면 Ticket이 사람에게 넘어갑니다. 그렇지 않다면 근거에 적힌 수정안은 답이 아니라 실마리로만 보고, 원인은 직접 찾습니다. 원인은 근거가 가리키는 자리가 아니라 그 실패가 어기는 약속이나 규칙입니다. branch가 보여 주는 문장, 문서로 남은 동작, 기준 같은 것입니다. 더 좁은 수정에 만족하기 전에 Ticket의 범위 안에서 그 원인을 고칠 방법을 찾고, 그 수정은 base branch에 대한 branch 자신의 변경 가운데 그 약속이 닿는 모든 자리가 약속을 지키게 합니다. 그런 자리는 약속의 문장이나 근거가 가리키는 자리가 아니라 약속이 말하는 대상으로 찾습니다. 근거가 가리키는 자리와 같은 것을 만들거나 저장하거나 보여 주는 자리 하나하나입니다. commit하기 전에는 받은 반례만이 아니라 그 원인에서 만든 입력으로도 수정을 시험하고, 회귀 테스트는 고친 자리를 하나하나 다룹니다. 실패한 CI 같은 다른 일로 불려 온 fix Stage는 이런 말을 듣지 않습니다.

새 세션이 고칠 수 있는 결함만 fix 기회를 씁니다.

| 실패 | 위치 | fix 기회를 쓰나? |
|---|---|---|
| 어떤 commit에도 없는 변경 | implement, fix, conflict Stage 뒤의 rebase, 이어 하는 Ticket의 setup | 예 |
| `unmet` 기준 | verify | 예 |
| 마지막 hand-off 코멘트 뒤의 코멘트가 더한 `unmet` 기준, Ticket을 돌려받은 뒤 그런 판정이 처음일 때 | verify | 아니요, 따로 fix Stage 한 번([아래](#criteria-added-after-a-hand-off)) |
| branch가 만든 결함 | verify | 예 |
| conflict Stage가 rebase를 끝내지 못함 | rebase | 예 |
| pull request check 실패 | ci | 예 |
| pull request check 실패, merge-base도 Check에 실패 | ci | 아니요, Release |
| 끝까지 가지 못한 Stage(시간 초과, 0이 아닌 종료 코드, 잘못된 결과) | 해당 Stage | 아니요, Hand-off |
| implement가 commit을 남기지 않음 | implement | 아니요, Hand-off |
| 근거가 없는 판정, 또는 판정 없음 | verify | 아니요, Hand-off |
| 받은 번호를 빠뜨리거나 받지 않은 번호를 더한 판정 | verify | 아니요, Hand-off |
| conflict Stage를 띄우지 못했거나 git에 상태를 물을 수 없음 | rebase | 아니요, Hand-off |
| base branch를 pull하지 못함 | rebase | 아니요, Hand-off |
| pr Stage가 끝까지 가지 못했거나 변경을 남김 | pr | 아니요, Hand-off도 아님. 이미 기록된 답변으로 계속 진행 |
| push나 pull request 열기가 실패 | pr | 아니요, Hand-off |
| CI 시간 초과, 충돌 | ci | 아니요, Hand-off |
| pull request에서 check가 하나도 돌지 않았고, `met` 기준이 없음 | ci | 아니요, Hand-off |
| merge 실패 | merge | 아니요, Hand-off |
| 어디서든 rate limit, 일시적인 API 장애, API 키의 예산 소진 | 어디든 | 아니요, Release |
| 어디서든 GitHub 쪽 장애, 또는 git이 remote에 닿거나 로그인하지 못함 | 어디든 | 아니요, [Release](./stopping-and-resuming.md#release-over-a-github-or-remote-failure) |

fix Stage가 끝나면 Ticket은 verify부터 다시 시작합니다. 모든 게이트가 수정본을 다시 판정하므로, 수정본도 처음 구현과 같은 기준을 통과해야 합니다. fix Stage 후 branch가 자라지 않았다면 곧바로 Hand-off입니다. 아무도 건드리지 않은 branch를 다시 판정해 봐야 똑같이 실패할 뿐이기 때문입니다. squash하거나 amend한 branch도 자라지 않은 것으로 봅니다. 이때 hand-off 코멘트에는 fix Stage가 받았던 근거가 실리고, 무엇 때문에 불려 왔든 Stage가 `noCommitReason`에 답한 commit하지 않은 이유도 인용됩니다.

rate limit, API 장애, API 예산으로 멈춘 fix Stage는 fix 기회를 쓰지 않습니다. fix 기회는 파이프라인이 Ticket을 맡을 때마다 fix Stage 한 번입니다. Release는 Ticket에 대해 아무것도 바꾸지 않았으니 이미 쓴 fix 기회를 다음 Run에 그대로 넘깁니다. Hand-off는 fix 기회를 되돌려 줍니다. Ticket은 사람의 손을 거쳐야만 돌아오고, 새 fix 기회는 그 사람이 손본 것을 위한 것이기 때문입니다. 코멘트로 기준이 더해진 채 돌아온 Ticket은 fix 기회를 쓰지 않는 fix를 하나 더 받습니다([아래](#criteria-added-after-a-hand-off)). 자세한 것은 [Ticket 돌려주기](./stopping-and-resuming.md#handing-a-ticket-back)에 있습니다.

### Hand-off 뒤 더해진 기준 {#criteria-added-after-a-hand-off}

Ticket을 돌려주는 사람은 코드를 쓰지 않고 결정 코멘트로 기준을 먼저 더하거나 바꾸는 일이 많고, 그 코멘트의 기준은 작성자에게 [쓰기 권한](./planning.md#acceptance-criteria)이 있을 때 셉니다. 그러면 첫 verify는 어떤 Stage도 손대지 않은 기준을 채점합니다. 그래서 Ticket의 마지막 hand-off 코멘트 뒤에 올라온 코멘트에서 나온 기준을 충족하지 못했다는 판정은 fix 기회를 쓰지 않는 fix Stage를 보내고, Ticket이 돌아올 때 가진 fix 기회는 다음 실패를 위해 그대로 남습니다. Ticket을 돌려받을 때마다 한 번입니다. 같은 기준을 또 충족하지 못한 다음 판정은 여느 실패처럼 fix 기회를 씁니다.

그래도 verify가 먼저 돕니다. 사람이 이미 새 기준을 구현했을 수 있기 때문입니다. 본문을 고쳐 넣은 기준은 예외가 아닙니다. 기준이 언제 더해졌는지는 hand-off 코멘트 아래 놓인 코멘트의 자리만 말해 주기 때문입니다. 충족하지 못한 기준이 모두 본문이나 그 hand-off 코멘트 앞 코멘트의 것이거나, 결함만으로 실패한 판정은 평소처럼 fix 기회를 씁니다. Release를 거쳐도 이 fix를 두 번 사지는 않습니다. state file이 썼다고 기록하고, Release가 멈춘 이 fix Stage는 Ticket을 이어받는 Run이 여전히 받습니다. 이 fix Stage도 아무것도 commit하지 않으면 다른 fix Stage처럼 Hand-off됩니다.

## pr Stage {#the-pr-stage}

Ticket을 돌려주는 사람은 그 전에 branch에 commit할 수 있습니다. 그 commit에 답하는 Stage는 없으니, state file의 제목, 본문, problem, solution은 여전히 Hand-off 때의 branch를 설명합니다. 그리고 게시할 때마다 pull request를 그 답변으로 다시 쓰므로, 사람이 pull request를 직접 고쳐도 남지 않습니다. 그래서 pr Stage가 이 답변들을 고쳐 씁니다.

**돌아야 하는지.** state file을 남기는 Hand-off는 branch의 head를 거기 기록합니다. 다만 아직 어떤 pr Stage도 답하지 않은 head가 이미 있으면 그것을 둡니다. 그 뒤의 commit은 여전히 설명되지 않았기 때문입니다. Ticket을 돌려받은 Run은 어떤 Stage도 돌리기 전에 그 head를 branch의 head와 비교합니다. head가 움직였으면 pr Stage를 돌려야 하고, 움직이지 않았으면 기록을 지웁니다. 이것을 먼저 정해 두므로 Run 자신의 fix commit이 사람의 commit으로 읽히는 일은 없고, state file이 그 답을 기록하므로 Release나 kill 뒤에 이어 하는 Run도 같은 답을 따릅니다. Hand-off된 적 없는 Ticket, branch가 Hand-off 때 그대로인 Ticket, 돌려받은 Run에서 implement Stage가 도는 Ticket에서는 pr Stage가 돌지 않습니다. implement Stage가 모든 답변을 새로 쓰기 때문입니다.

**받는 것.** verify를 통과한 뒤, [Landing](#the-landing)에 들어가기 전에, Ticket을 돌려받을 때마다 많아야 한 번 돕니다. `/mattpocock-skills:pr` 말고는 플러그인 스킬 없이 새로 띄운 세션이고, 기록된 제목, 본문, problem, solution과 기록된 head, base branch, 통과한 판정을 받습니다. 그 head 이후의 commit과 diff는 직접 읽고, 본문까지 [위](#how-a-stage-runs)의 규칙대로 답하며, 빈 답변은 기록된 것을 남깁니다. 기록된 head가 rebase, squash, amend로 더는 branch의 조상이 아니거나 저장소에 아예 없으면, 대신 base branch에 대한 branch 전체를 받습니다. 아무것도 commit하지 않고 Note도 답하지 않습니다.

| Stage가 한 일 | 진행 상황 칸 | 결과 |
|---|---|---|
| 스키마가 받아들이는 답변으로 끝남, 빈 답변 포함 | `✅ revised` | 코드를 쓰는 Stage의 답변처럼 기록된 답변을 대신하고, pull request와 squash commit이 이를 싣고, 기록된 head는 지움 |
| commit이나 commit 안 된 변경을 남김 | `⚠️ left changes` | worktree를 Stage가 시작한 head로 되돌리고, 버려진 것을 설명할 수 있으니 답변도 버림. Ticket은 계속 진행 |
| 끝까지 가지 못함 | `⚠️ <Stage가 끝나지 못한 이유>` | 기록된 답변이 그대로 남고 Ticket은 계속 진행. 답변이 없다는 것은 Hand-off할 이유가 아님 |
| rate limit, API 장애, API 예산으로 멈춤 | `⏸ rate limited`, `⏸ API rate limited`, `⏸ API failure`, `⏸ out of API budget` | Release. Ticket을 이어 하는 Run이 여전히 이 Stage를 돌림 |

왜 Stage가 글을 고쳐 쓰는지, 왜 Ticket의 이 지점에서인지는 [ADR-0004](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0004-resume-state-lives-on-the-targets-remote.md)에 있습니다.

## Lane과 Frontier 다시 채우기 {#lanes-and-the-frontier-refill}

Run은 [Lane](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md) 하나에 Ticket 하나를 맡고, Lane의 Ticket이 끝나는 즉시 다시 채웁니다. 다른 Lane이 바쁜 동안에는 빈 Lane이 틈틈이 Frontier를 다시 보므로, Run 도중 Frontier에 들어온 Ticket이 바쁜 Lane이 끝나기를 기다리지 않습니다. 어떤 순서로 채우는지는 [실행하기](./running.md#run)에, Lane을 늘리면 언제 도움이 되는지는 [`lanes`](./configuration.md#lanes)에, 두 Ticket이 서로 방해하지 않게 하는 것은 [blocker](./planning.md#blockers)에 있습니다.

## Landing {#the-landing}

rebase 직전의 base branch pull부터 merge 직후의 pull까지인 [Landing](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)에는 한 번에 Ticket 하나만, 도착한 순서대로 들어갑니다. 그래서 Ticket의 rebase와 merge 사이에 base branch가 움직일 수 없고, CI가 판정한 그대로 merge됩니다([ADR-0005](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0005-landing-is-a-serialized-section.md)). 시간이 많이 드는 implement와 verify는 계속 병렬로 돌아갑니다. 대신 한 Lane의 conflict Stage나 느린 CI가 다른 Lane의 Landing을 붙잡아 둡니다. [사람이 직접 merge하는](./configuration.md#merge) Target은 merge 없이 Landing을 나오므로, 거기서는 이 보장이 설정 페이지에 적힌 만큼만 성립합니다.

```mermaid
sequenceDiagram
    autonumber
    participant A as Lane 1 · Ticket 4
    participant L as Landing
    participant B as Lane 2 · Ticket 7
    participant GH as GitHub
    A->>L: 진입 (비어 있어 바로 들어감)
    B->>L: 진입 (대기)
    A->>GH: base branch pull, rebase, push, pull request 열기
    GH-->>A: CI 통과
    A->>GH: squash merge
    A->>GH: base branch pull
    A->>L: 나감
    L-->>B: 차례 넘김
    B->>GH: Ticket 4가 들어간 base branch pull, 그리고 rebase
    Note over B: 여기서 CI가 실패하면 fix Stage를 위해 Landing을 나가고 줄 맨 뒤로 돌아옴
```
<!-- Sources: src/landing.ts, src/orchestrator.ts -->

Ticket은 fix Stage, Hand-off, Release 때도 Landing을 나가므로, 누구도 세션 하나를 기다리며 서 있지 않습니다. fix Stage에서 돌아온 Ticket은 맨 뒤에 다시 줄을 섭니다. [base branch가 함께 실패해서 Release된](#a-failure-the-base-branch-shares) Ticket은 다음 Run이 맡을 때 무엇보다 먼저 pull과 rebase만 하러 Landing을 한 번 지나고, 그 뒤로 merge할 것이 없으니 곧바로 나옵니다.

### rebase {#rebase}

먼저 base branch를 remote에 맞추고, 그다음 worktree에서 `git rebase <base>`를 실행합니다. 깨끗하게 끝나면 바로 pull request로 갑니다. 충돌이 나면 git이 멈춘 그 자리에 그대로 두고 conflict Stage에 넘깁니다.

### conflict Stage {#the-conflict-stage}

충돌은 branch의 결함이 아닙니다. 그 아래에서 base branch가 앞으로 나간 것뿐입니다. 그래서 멈춘 rebase 안에서 conflict Stage 하나가 플러그인 스킬 없이 git 출력을 받아 돌고, **fix 기회는 쓰지 않습니다.** 이 Stage에는 rebase를 끝까지 마치고 절대 abort하지 말 것, 양쪽이 양립하면 두 의도를 모두 살리고 아니면 Ticket 쪽을 따를 것, 충돌하지 않은 파일은 바뀐 이름이나 옮겨진 필드처럼 merge가 망가뜨린 것을 고칠 때만 손댈 것을 요청합니다. 새로 구현하는 것은 없고, 기준이 다루는 동작도 바꾸지 않습니다.

**판단은 세션의 종료 상태가 아니라 worktree가 합니다.** rebase가 끝났고, branch가 base branch 위에 있으며 둘 사이에 merge commit이 없고, unmerged 경로도 충돌 마커도 남지 않았을 때만 rebase가 해결된 것으로 봅니다.

| worktree 상태 | 결과 |
|---|---|
| 해결됨, 세션이 어떻게 끝났든(rate limit이나 API 장애여도) | `✅ rebased`. push한 뒤 pull request로 |
| 해결됐지만 어떤 commit에도 없는 변경이 있음 | `❌ uncommitted work`. fix 기회를 씀 |
| 해결 안 됨, 세션이 rate limit, API 장애, API 예산으로 멈춤 | rebase를 abort하고 Release |
| 그 밖의 이유로 해결 안 됨 | `❌ unresolved`. rebase를 abort하고 fix 기회를 씀 |
| Stage를 띄우지 못했거나 git에 물을 수 없음 | `❌ unknown`. rebase를 abort하고 Hand-off |

파이프라인은 해결 내용에 Check를 돌리지 않습니다. 이 Stage는 전체 테스트가 아니라 type checker와 해결한 파일에 닿는 테스트를 돌리라는 지시를 받고, 그다음은 pull request의 CI가 판정합니다. verify는 다시 하지 않습니다. 이 Stage는 기준이 다루는 동작을 바꾸지 않도록 지시받기 때문입니다. 해결하지 못한 rebase는 충돌 내용과 남은 문제를 근거로 fix Stage에 넘깁니다. abort는 항상 실행되므로, fix Stage나 사람이 반쯤 끝난 rebase를 물려받는 일은 없습니다.

### pull request {#pull-request}

rebase로 branch가 다시 쓰였으니 `--force-with-lease`로 push합니다. base branch를 향한 ready(draft 아님) pull request를 새로 열거나, 이미 있는 것을 갱신합니다. 갱신할 때는 제목과 본문을 새로 쓰고 draft에서 꺼냅니다. draft에서는 워크플로가 아예 돌지 않는 경우가 많아서, Hand-off 때 남은 draft를 그대로 두면 "no checks"로 읽히기 때문입니다. branch에 이미 열려 있는 pull request도 갖고 있던 것으로 칩니다. GitHub가 응답하지 못한 시도가 실제로는 열어 두었을 수 있기 때문입니다.

**제목**은 아래 후보 가운데 commit 컨벤션 형식(`<type>[(<scope>)]: <summary>`, 한 줄)에 맞는 첫 번째 것입니다. 끝의 `(#<n>)`는 떼어 냅니다.

1. implement, fix, pr Stage가 branch 전체에 대해 마지막으로 답한 `title`. 이번 Run의 것이든, 이전 Run이 state file에 기록한 것이든 상관없습니다.
2. branch의 첫 commit 제목
3. Ticket 제목 그대로

**본문**은 `Closes #<n>`, 빈 줄, 그리고 이번 Run에서든 앞선 Run이 state file에 기록한 것이든 implement, fix, pr Stage가 마지막으로 답한 `body`입니다. 답한 것이 없으면 `Closes #<n>`만 씁니다. 파이프라인이 덧붙이는 것은 없습니다. 판정은 진행 상황 코멘트의 verify 줄에 있고, met 기준은 merge할 때 체크됩니다. [Hand-off](./stopping-and-resuming.md#hand-off)가 남긴 draft pull request는 Run이 다시 게시할 때까지 자기 본문을 유지합니다.

### CI 대기와 유예 시간 {#ci-wait-and-grace-period}

파이프라인은 head commit의 check run과 commit status를 계속 확인합니다. 결과가 정해지거나 [`ciTimeoutMinutes`](./configuration.md#ci)가 다 될 때까지입니다.

| GitHub 상태 | 진행 상황 칸 | 결과 |
|---|---|---|
| 모든 check가 통과하거나 건너뜀 | `✅ passed` | merge. [사람이 직접 merge하는](./configuration.md#merge) Target이면 `merge` 줄이 `👤 left to a human`인 Hand-off |
| check가 실패, 취소, 시간 초과, 조치 필요, 시작 실패 중 하나 | `❌ failed` | fix 기회를 씀 |
| 위와 같고, merge-base도 Check 명령에 실패 | ``⏸ `<command>` fails on the base branch`` | Release([아래](#a-failure-the-base-branch-shares) 참고) |
| 1분가량 다시 시도해도 GitHub 쪽 장애가 이어짐 | `⏸ GitHub failure` | [Release](./stopping-and-resuming.md#release-over-a-github-or-remote-failure) |
| 시간 초과 시점에 check가 아직 대기 중이거나, 끝내 목록을 받지 못함 | `❌ timed out` | Hand-off |
| check가 없고 GitHub가 pull request를 충돌로 판단 | `❌ conflicting` | 곧바로 Hand-off |
| 유예 시간이 지나도 check 없음 | `⚠️ no checks` | 경고 행과 함께 merge |
| 첫 확인에서 check가 없고, pull request에서 돌 수 있는 워크플로도 없음 | `⚠️ no workflow runs` | 경고 행과 함께 곧바로 merge |

check가 실패하면 실패한 Actions job들의 로그 끝부분을 근거로 fix Stage에 넘깁니다. 충돌 난 pull request는 기다리지 않고 바로 Hand-off합니다. GitHub는 이런 pull request에 check를 돌리지 않기 때문입니다. 이런 충돌은 그사이 사람이 merge했을 때만 생깁니다. GitHub가 check run이나 status 목록을 주지 않은 확인은 답이 아니므로, 대기 중일 때처럼 다시 묻습니다.

check가 없는 pull request는 merge합니다. CI가 도는지는 pull request마다 다른 사실이고(`paths` 필터가 건너뛰는 문서만 바꾼 변경처럼), merge 전에 CI가 꼭 필요한 Target은 GitHub에서 그렇게 설정합니다([merge 전에 CI 요구하기](./configuration.md#requiring-ci-before-a-merge)). 파이프라인은 branch에서 Check를 돌리지 않으므로, 이런 pull request는 아무것도 돌려 보지 않은 코드를 merge합니다.

**유예 시간.** pull request가 막 열린 직후에는 GitHub가 한동안 check가 없다고 답합니다. 그래서 "no checks"는 [`ciGraceMinutes`](./configuration.md#ci)가 지난 뒤에야 인정합니다. `ciGraceMinutes: 0`이면 늦게 등록되는 check run을 기다리지 않고 pull request를 merge합니다.

**돌 수 있는 워크플로가 없으면 유예 시간도 없습니다.** 기다리기 전에 Run은 pull request의 branch에 있는 `.github/workflows/`의 워크플로 파일과 그 옆에서 GitHub가 알려 주는 상태를 읽고, 그중 어느 것도 이 pull request에서 돌 수 없으면 `ciGraceMinutes`를 건너뜁니다. 첫 확인에 이미 등록된 check는 그대로 기다립니다. 워크플로 파일이 없는 Target은 돌 수 있는 워크플로가 없는 Target입니다. 워크플로의 이벤트가 모두 아래 중 하나이면 그 워크플로는 돌 수 없습니다.

| 이벤트 | pull request에서 돌 수 없는 경우 |
|---|---|
| `schedule`, `workflow_dispatch`, `repository_dispatch`, `workflow_call` | 언제나 |
| `pull_request` | `branches`나 `branches-ignore`가 base branch를 제외하거나, `paths`나 `paths-ignore`가 바뀐 파일을 모두 제외할 때. 이름이 바뀐 파일은 옛 경로와 새 경로를 모두 셈 |
| `push` | `branches`나 `branches-ignore`가 pull request의 branch를 제외할 때 |

GitHub가 알려 주는 상태도 이벤트와 상관없이 워크플로를 제외합니다. GitHub가 꺼져 있다고(`disabled_manually`, `disabled_inactivity`, `disabled_fork`) 알려 주는 워크플로, 그리고 저장소에서 Actions가 꺼져 있을 때의 모든 워크플로가 그렇습니다. 꺼진 워크플로는 파일은 남아 있어도 어떤 이벤트에서도 돌지 않습니다. `active`나 `deleted` 같은 그 밖의 상태, 그리고 branch가 새로 더한 파일처럼 GitHub가 워크플로를 알려 주지 않는 파일은 파일 자체로 판단합니다. Run이 읽지 못한 상태는 읽지 못한 파일처럼 유예 시간을 남깁니다. GitHub가 워크플로 목록을 주지 않으면 모든 파일을 그 자체로 판단하고, Administration 읽기 권한이 있는 토큰이 있어야 알 수 있는 Actions가 켜져 있는지를 GitHub가 알려 주지 않으면 Actions는 켜져 있다고 보고 워크플로 상태는 그대로 씁니다. 여기서 실패한 읽기는 다른 어떤 것도 실패시키지 않습니다.

패턴은 셸 glob이 아니라 GitHub의 filter pattern cheat sheet대로 읽습니다. `**.js`는 `src/js/app.js`와 맞습니다. 확실히 제외할 수 없는 것은 모두 돌 수 있는 워크플로로 치고 유예 시간을 줍니다. 파싱되지 않는 파일, 그 밖의 이벤트, 읽지 않는 필터(`types`, `push`의 `paths`, `tags`)가 있는데 읽는 필터가 이벤트를 제외하지 않을 때, `?`, `+`, `[]`, 맨 앞의 `!`가 든 패턴, `/`나 `./`로 시작하거나 `/`로 끝나는 경로, `.`으로 시작하는 이름에 맞아야 하는 wildcard가 그렇습니다. 이쪽으로 틀리면 유예 시간만 쓰지만, 반대로 틀리면 CI가 등록되기 전에 pull request가 merge되기 때문입니다.

### base branch도 함께 실패할 때 {#a-failure-the-base-branch-shares}

base branch의 테스트 하나가 실패하기 시작하면(현재 시각을 읽는 테스트가 그런 예입니다), 모든 branch에서 한꺼번에 실패합니다. 이를 Ticket마다 물리면 모두가 fix 기회를 잃고, fix Stage마다 자기 pull request에서 제각각 고칩니다. 그래서 CI 실패를 물리기 전에, branch가 들여온 실패인지 물려받은 실패인지 확인합니다. branch와 base branch의 merge-base에서 모든 Check 명령을 돌리고, 처음 실패하는 데서 멈춥니다.

remote에 있는 그대로의 merge-base를 깨끗하게 checkout하고, 같은 `checkTimeoutMinutes`로 거기서 명령을 돌립니다. 몇 개의 Lane이 거기서 실패하든 Run마다 한 번만 돌립니다. 거기에는 아무것도 설치하지 않습니다. 명령은 Ticket의 worktree처럼 main checkout에서 의존성을 찾으므로, 자기만의 설치나 빌드 단계가 필요한 명령은 거기서도 실패하고, 그 이유는 Note의 출력에 드러납니다.

| merge-base 결과 | 진행 상황 칸 | 결과 |
|---|---|---|
| 통과 | `❌ failed` | fix 기회를 씀 |
| 함께 실패 | ``⏸ `<command>` fails on the base branch`` | Release. fix 기회는 썼든 안 썼든 그대로이고, Run은 Ticket을 더 맡지 않음 |
| checkout하거나 돌리지 못함 | 통과한 것으로 봄 | fix 기회를 쓰고, 이유는 Run 로그에 남김 |

Release는 상설 Notes 이슈에 파이프라인 자신의 Note를 올리고, 거기에 명령 이름과 출력의 끝부분을 담습니다. Release되는 Ticket이 몇 개든 Run 하나에서 merge-base commit 하나당 한 번만 올립니다. 두 실패를 비교하지 않으므로 CI가 다른 이유로 실패했어도 똑같이 Release되고, 그래서 Note는 merge-base의 출력 옆에 branch 자신의 실패를 branch의 것이라고 밝혀 함께 담습니다. fix Stage가 받았을 실패한 job들의 로그입니다. Note를 올린 Ticket의 실패이며, 같은 commit에서 나중에 Release되는 Ticket은 아무것도 보태지 않습니다. 다음에 할 일은 [base branch가 실패할 때의 Release](./stopping-and-resuming.md#release-over-a-failing-base-branch)에 있습니다.

### squash merge와 commit 메시지 {#squash-merge-and-its-commit}

파이프라인은 GitHub REST API로 squash merge하며, commit 메시지는 직접 조립합니다.

```text
<title> (#<pr>)

Closes #<n>

<problem>

<solution>

Unverified:
- <criterion> — <evidence>

Co-authored-by: <name> <email>
```

제목은 pull request 제목입니다. `<problem>`과 `<solution>`은 implement, fix, pr Stage가 마지막으로 답한 것이고, 72칸이 넘는 줄은 공백에서 끊습니다. 한글 같은 전각 문자는 두 칸으로 셉니다. Stage가 쓴 줄은 그대로 두므로 목록은 목록으로 남습니다. `solution`을 답한 것이 없으면 branch의 commit 제목들이 `- <subject>` 줄로 그 자리를 대신하고, `problem`이 있으면 그 뒤에 옵니다. 빠진 답변을 지어내지는 않습니다. `Unverified:`는 `unverifiable` 기준이나, pull request에서 check가 하나도 돌지 않은 `ci` 기준이 있을 때만 붙고, 기준마다 근거를 한 줄로 이어 씁니다. 그 이유를 남기는 곳이 여기 말고는 없기 때문입니다. commit 제목들과 `Co-authored-by` trailer는 rebase 이후에 읽습니다. rebase한 뒤의 commit이 실제로 들어가기 때문입니다. [사람이 직접 merge하는](./configuration.md#merge) Target에서는 이 메시지를 조립하지 않습니다. merge하는 사람은 Target의 기본 메시지를 받습니다.

### merge 이후 {#after-the-merge}

Ticket은 이미 merge됐으니 여기서부터는 Hand-off될 수 없습니다. 단계마다 실패하면 로그만 남기고 다음 단계로 넘어갑니다.

1. state file을 지웁니다. Ticket이 다시는 재개 가능해 보이지 않게 하려는 것입니다.
2. 충족된 기준에, 그리고 CI가 통과했다면 CI에 맡긴 기준에도 체크합니다(아래 참고).
3. `in-progress`를 뗍니다. 이슈는 merge로 이미 닫혔습니다.
4. base branch를 pull합니다. 여기서 Landing이 끝나고, 다음 Lane의 Ticket은 이 Ticket이 들어간 base branch 위로 rebase합니다.
5. worktree와 로컬 branch를 지우고, GitHub가 아직 지우지 않았으면 remote branch도 지웁니다.

## 보드에 남기는 기록 {#what-the-board-is-told}

**진행 상황 코멘트.** Ticket마다 진행 상황 코멘트가 하나 있습니다. 숨은 표식으로 다시 찾아 단계가 끝날 때마다 제자리에서 고쳐 쓰므로, 알림은 첫 작성 때만 갑니다. 첫 행이 기록될 때 처음 올라갑니다. Ticket을 다룬 Run마다 섹션이 하나씩 생겨 이전 Run의 섹션 아래에 붙고, 섹션 머리글에는 버전, Run id, branch가 적힙니다.

```text
**ticket-runner** `0.4.0` · run `2026-09-17T09-00-00-000` · `agent/4-planning-guards`

| Stage | Outcome | Context | Duration |
|---|---|---|---|
| implement | ✅ committed | 107.6K | 21m 14s |
| verify | ❌ 1 unmet | 64.2K | 5m 3s |
| fix | ✅ committed | 88.9K · compacted | 6m 2s |
| verify | ✅ 5 met · 1 to CI · 1 unverifiable | 59K | 4m 31s |
| ci | ✅ passed | – | 2m 40s |
| merge | ✅ #31 | – | – |
```

Stage의 Context 칸은 Stage가 끝날 때 main session이 쥐고 있던 context의 양을 Claude Code 앱의 Context 카드처럼 token 수로 적고, 그 main session이 compact했으면 뒤에 `· compacted`를 붙입니다. `ci`, `merge`처럼 세션이 알려 준 것이 없는 행은 `–`입니다. 클라우드 Host의 transcript는 VM과 함께 사라지므로, 클라우드 Host의 Run이 merge하거나 Release한 Ticket에서는 이것이 각 Stage가 context를 얼마나 썼는지 남은 유일한 기록입니다.

행에는 몇 단어만 적습니다. 사람이 행동해야 하는 것은 알림을 받을 가치가 있으니 따로 코멘트로 올립니다. Hand-off, guard 경고, Note가 그렇습니다. 예외는 [실패한 것 없이 Hand-off된](./stopping-and-resuming.md#when-nothing-failed) 초록 Ticket 가운데 확인할 수 없었던 기준도 없는 경우로, 코멘트를 달지 않습니다.

**충족된 기준에 체크.** merge 뒤에는 판정이 `met`으로 판정한 기준마다, 그리고 CI가 통과했다면 `ci`로 답한 기준마다 그 번호로, 그것이 적힌 곳이 본문이든 코멘트든(예: triage가 브리프를 올린 코멘트) 찾아서 체크합니다(`- [ ]` → `- [x]`). 체크하는 박스는 본문과 모든 코멘트를 통틀어, verify가 목록을 받을 때 그 번호가 가리키던 줄과 지금도 똑같이 읽히는 체크되지 않은 줄입니다. 그사이 Ticket이 고쳐져서 그런 줄이 없거나 둘 이상이면 아무것도 체크하지 않고, Run 로그에 그 기준을 남깁니다. 엉뚱한 박스에 체크하는 것보다 비워 두는 편이 안전하기 때문입니다. `unverifiable` 기준은 아무도 근거를 모으지 않았으니 체크하지 않고, pull request에서 check가 하나도 돌지 않았다면 `ci` 기준도 마찬가지입니다.

## Note {#notes}

Stage는 자기 Ticket과 상관없는 결함을 자주 만납니다. 고치면 verify가 판정하는 범위를 넘어 Ticket이 넓어지고, 무시하면 transcript 속에 묻혀 버립니다. 그래서 implement, verify, fix Stage는 [Note](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md) 목록을 남기며 끝나고, 파이프라인은 각 Note를 사람이 볼 만한 곳에 올립니다. Note는 잘못 동작하거나 망가지는 Ticket 밖의 결함입니다. 취향이나 리팩터링, 있으면 좋을 테스트는 Note가 아니고, 그 Ticket 안에서는 손대지 않습니다. Ticket이 요구한 보고 섹션처럼 Ticket의 결과물이 이미 기록하는 것도 Note가 아닙니다. branch 스스로 만든 결함, 즉 base branch에서는 제대로 돌고 branch에서는 잘못 도는 결함이나 branch가 더한 코드 안의 결함은 그 Ticket의 몫입니다. implement와 fix Stage는 Note로 남기지 않고 고치고, 아무것도 고치지 않는 verify는 판정에 적어 [그 판정을 실패시킵니다](#the-verify-stage-and-its-verdict). Note는 Stage 자체의 결과를 판정하기 전에 보내므로, 시간이 바닥난 Stage도 알아챈 것은 전합니다.

| Note가 가리키는 곳 | 가는 곳 |
|---|---|
| 열려 있고, claim되지 않았고, Spec이 아닌 Ticket | 그 Ticket의 코멘트 |
| Ticket 없음, 또는 Stage 자신의 Ticket(곧 닫힐 것) | 상설 Notes 이슈 |
| 닫혔거나, claim됐거나(`in-progress`), Spec인 이슈 | 상설 Notes 이슈. 원래 어느 Ticket 몫이었고 왜 그쪽으로 가지 않았는지 함께 적음 |
| 코멘트를 받지 않는 번호(지어낸 번호, 잠긴 이슈) | 상설 Notes 이슈. 원래 가려던 번호와 함께 |

**상설 Notes 이슈**는 Note를 코멘트로 모으는, 열린 `needs-triage` 이슈 하나입니다. 제목은 "Notes from the pipeline"입니다. 제목이 아니라 본문의 마커로 찾으므로, 이름을 바꿔도 두 번째 이슈가 생기지 않습니다. 필요한 첫 Note가 열고, Run의 모든 Lane이 함께 씁니다. triage하듯 처리하세요. 할 만한 Note는 Ticket으로 만들거나 기존 Ticket에 코멘트로 옮긴 다음, 이슈를 닫습니다. 다음 Note가 새로 엽니다. 열려 있는 동안에는 Note를 쓰는 Stage의 프롬프트에 그 번호가 들어갑니다. 그래서 Stage는 이미 보고된 내용을 읽고, 독자가 할 일을 바꿀 만한 것만 덧붙일 수 있습니다.

Note 안의 줄 머리 `- [ ]`는 escape되므로, Note가 Acceptance Criteria로 읽히는 일은 없습니다. Run 요약에는 각 Note가 그것을 만든 Ticket 아래 `noted` 행으로 나옵니다.

## 관련 페이지 {#related-pages}

- [일 계획하기](./planning.md): claim 전에 도는 guard, verify가 판정할 수 있는 Acceptance Criteria 쓰는 법
- [실행하기](./running.md): Run 시작, `--lanes`, `--api-key`, 범위를 좁힌 Run, 요약, 종료 코드, transcript
- [설정](./configuration.md): `checks`, Stage 한도, `ciTimeoutMinutes`, `ciGraceMinutes`, merge 전에 CI 요구하기
- [Hand-off, 멈추고 이어 하기](./stopping-and-resuming.md): Hand-off, Release, Stop, Stranded Ticket, Ticket 돌려주기
- [내부 구조](./internals.md): 각 단계 뒤의 port와 adapter

## 참고 자료 {#references}

- [`src/branch.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/branch.ts)
- [`src/orchestrator.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/orchestrator.ts): `processTicket`, `takeTicket`, `nameBranch`, `verify`, `fix`, `owesPrStage`, `revise`, `resolveConflict`, `judgeCi`, `requireGreenCi`
- [`src/failing-base.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/failing-base.ts): merge-base에서 Run마다 한 번 돌리는 Check
- [`src/check-record.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/check-record.ts), [`src/adapters/check-recorder.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/check-recorder.ts): Check record, recorder, record가 인정되는 조건
- [`src/workflows.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/workflows.ts): pull request에서 돌 수 있는 워크플로가 있는지
- [`src/run.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run.ts), [`src/frontier.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/frontier.ts), [`src/landing.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/landing.ts)
- [`src/prompts.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/prompts.ts), [`src/self-hosting.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/self-hosting.ts), [`src/verdict.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/verdict.ts), [`src/title.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/title.ts), [`src/note-schema.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/note-schema.ts), [`src/lifecycle.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/lifecycle.ts)
- [`src/progress.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/progress.ts), [`src/acceptance-criteria.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/acceptance-criteria.ts), [`src/criteria.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/criteria.ts), [`src/notes.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/notes.ts), [`src/templates.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/templates.ts), [`src/handoff.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/handoff.ts)
- [`src/stage-guard.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stage-guard.ts), [`src/run-log.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run-log.ts), [`src/startup.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/startup.ts), [`src/config.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/config.ts)
- [`src/adapters/claude-agent-runner.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/claude-agent-runner.ts), [`src/adapters/git-workspace.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/git-workspace.ts), [`src/adapters/gh-tracker.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/gh-tracker.ts), [`src/adapters/process-tree.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/process-tree.ts)
- [ADR-0002](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0002-claude-p-child-process-per-stage.md): Stage마다 `claude -p` 자식 프로세스 하나
- [ADR-0005](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0005-landing-is-a-serialized-section.md): Landing은 직렬화된 구간
- [`docs/templates/`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/README.md): 진행 상황 코멘트, pull request 본문, squash commit, Note 코멘트의 정확한 모양
