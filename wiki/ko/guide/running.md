---
title: 실행하기
description: Run 시작하기, Lane 주기, API 키로 과금하기, 지정한 Ticket으로 좁히기, 멈추기, 요약과 종료 코드와 transcript 읽기, 그리고 Claude 앱에서 실행하기
---

# 실행하기

[Run](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)은 명령 하나 걸어 두고 자리를 떠도 되게 하려고 있습니다. 준비된 Ticket을 모두 가져가 하나씩 merge하거나 사람에게 넘기고, 가져갈 게 더 없으면 알아서 끝납니다. 나중에 궁금할 만한 것은 요약과 보드, 그리고 디스크에 남긴 transcript에 다 있습니다.

| 명령 | 하는 일 | 종료 코드 |
|---|---|---|
| `ticket-runner run` | Frontier를 비움 | `0` · `1` Hand-off 있음 · `2` 가져간 것 없음 |
| `ticket-runner run 3 7` | 같은 Run을 #3과 #7로 좁힘 | 위와 같음 |
| `ticket-runner run --lanes 2` | 같은 Run을 Ticket 두 개씩 동시에 | 위와 같음 |
| `ticket-runner run --api-key` | 같은 Run을 셸이 export한 `ANTHROPIC_API_KEY`로 과금 | 위와 같음 |
| `ticket-runner stop` | 이 Target의 Run에게 맡은 것만 마치고 더 가져가지 말라고 요청 | `0` 보냄 · `2` 보낼 상대 없음 |
| `ticket-runner -v` | 이 사본의 버전을 출력 | `0` |
| `ticket-runner -h` | 사용법을 출력 | `0` (명령 없이 실행하면 `2`) |

`init`과 `remove`는 [설치와 제거](./installation.md)에 있습니다. 모르는 명령이나 옵션, 잘못된 인자는 사용법과 함께 종료 코드 `2`로 거절합니다.

## `/implement-spec`과 Run {#implement-spec-or-a-run}

플러그인의 `/implement-spec`도 Spec의 Ticket들을 코드로 옮깁니다. `/implement-spec`은 내 세션에서 돌고 Run은 무인으로 돌며, 나머지 차이는 모두 여기서 나옵니다.

| | `/implement-spec` | Run |
|---|---|---|
| 지켜보는 사람 | 나. 내 세션에서 보면서 방향을 틀 수 있음 | 없음. 끝난 뒤 요약과 보드를 읽음 |
| 일의 단위 | Spec 하나 전체를 세션 하나에서 | Ticket 하나. branch와 pull request가 Ticket마다 따로 |
| 게이트 | 스킬이 밟는 단계, 그다음 나의 검토 | Ticket마다 verify Stage와 pull request의 CI |
| 끝나는 모습 | 세션이 끝나면 Spec의 작업이 내 검토를 기다림 | Ticket마다 base branch에 merge되거나 사람에게 넘어감 |
| 이어 하기 | 어디까지 했는지 보드에 남는 기록이 없어 남은 일은 내가 가려내야 함 | [Stranded Ticket](./stopping-and-resuming.md)을 다음 Run이 어느 Host에서든 이어 감 |
| 보드에 남는 표시 | 작업하는 동안 없음 | Run이 맡은 동안 `in-progress`와 담당자 |

둘이 한 Spec을 나눠 맡지는 않습니다. Spec에 `/implement-spec`을 돌리기 전에 그 Ticket들에서 `ready-for-agent`를 떼세요([라벨](./planning.md#labels)). 스킬이 단계마다 하는 일, pull request를 여는 조건, 알려진 약점은 [upstream 페이지](https://www.aihero.dev/skills-implement-spec)에 있습니다.

## `run` {#run}

`run`은 [Frontier](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)를 비웁니다. Frontier는 `ready-for-agent` 라벨이 붙은 열린 Ticket 중 담당자가 없고 네이티브 blocker가 모두 닫힌 것들입니다([Planning](./planning.md)). 무언가를 가져가기 전에 [거절될](#refused-before-it-starts) 수 있고, 그때는 종료 코드 `2`로 끝나며 아무것도 남기지 않습니다.

그다음 [Lane](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)으로 Ticket을 가져갑니다. Lane 하나에 Ticket 하나, 기본은 Lane 하나입니다.

```mermaid
flowchart TD
  A["Run lock 잡기"] --> B["state branch에서<br>Stranded Ticket 훑기"]
  B --> C{"빈 Lane이 있나?"}
  C -- 예 --> D{"남은 Stranded Ticket이 있나?"}
  D -- 예 --> E["빈 Lane에서 재개"] --> C
  D -- 아니오 --> N{"지정한 Ticket이 모두 한 번씩<br>Lane에 들어간 좁힌 Run인가?"}
  N -- 아니오 --> F["Frontier를 다시 조회,<br>낮은 번호부터"]
  N -- 예 --> H
  F --> G["다음 Ticket을<br>빈 Lane에 claim"] --> C
  C -- "없음, 또는 가져갈 게 없음" --> H["Lane 하나가 끝날 때까지 대기,<br>빈 Lane이 있으면 5분까지만,<br>단 지정한 Ticket이 모두 한 번씩<br>Lane에 들어간 좁힌 Run은 제외"]
  H --> I{"Release됐거나 Stop이 왔나?"}
  I -- 예 --> J["더는 Lane을 채우지 않음,<br>바쁜 Lane은 마저 끝냄"]
  I -- 아니오 --> K{"아직 바쁜 Lane이 있나?"}
  J --> K
  K -- 예 --> C
  K -- 아니오 --> L["요약 출력,<br>lock 풀기"]
```
<!-- Sources: src/run.ts, src/start.ts, src/stranded.ts, src/frontier.ts -->

- **shallow clone은 먼저 온전하게 만듭니다.** Target의 clone이 shallow인 Run은 무엇이든 claim하기 전에 전체 history를 fetch하고, 그렇게 했다고 한 줄 남깁니다. shallow clone은 base branch를 앞으로 옮길 수 없어서 rebase마다 거부되기 때문입니다.
- **실패한 Ticket은 Hand-off되고** 그 Lane은 다음 Ticket을 가져갑니다. 나쁜 Ticket 하나 때문에 밤 전체를 잃지는 않습니다.
- **다른 Lane이 바쁜 동안 빈 Lane은 Frontier를 다시 봅니다.** Run이 마지막으로 조회한 지 5분이 지나면 봅니다. Run 도중 `ready-for-agent`를 붙이거나 마지막 blocker를 닫은 Ticket은 바쁜 Lane이 끝나기를 기다리지 않고 들어갑니다. Lane이 하나인 Run은 이렇게 하지 않고, 지정한 Ticket이 모두 한 번씩 Lane에 들어간 [좁힌 Run](#a-narrowed-run)도 더는 들어올 Ticket이 없으니 하지 않습니다.
- **[Release](./stopping-and-resuming.md#release-on-a-rate-limit)가 일어나면 채우기를 멈춥니다.** 바쁜 Lane은 마저 끝내고, 다음 Run은 사람이나 Operator가 시작합니다.
- **Run이 끝나는 때**는 바쁜 Lane이 없고 가져갈 것도 남지 않았을 때입니다. Frontier가 비었거나, 남은 것이 모두 막혀 있을 때죠.
- **main checkout은 Run에게 맡겨 두세요.** Run은 rebase하기 전과 merge한 뒤마다 거기로 base branch를 pull합니다. commit하지 않은 변경을 pull이 덮어쓰게 되면 Ticket이 Hand-off되고, checkout된 base branch에 remote에 없는 commit이 있으면 다음 pull request에 rebase되어 들어갑니다. 그동안 작업은 따로 만든 worktree에서 하세요.

Lane 안에서 Ticket 하나에 일어나는 일은 [Ticket 하나가 merge되기까지](./ticket-to-merge.md)에 있습니다. Stranded Ticket과 Release는 [Hand-off, 멈추고 이어 하기](./stopping-and-resuming.md)에 있습니다.

### `--lanes` {#lanes}

`--lanes <n>`은 이번 Run에만 Lane `n`개를 주고, `ticket-runner.json`의 [`lanes`](./configuration.md#lanes)보다 우선합니다. Host가 Lane을 몇 개나 감당할 수 있는지는 Target이 아니라 Host가 정할 일이기 때문입니다. Lane을 늘리면 무엇이 빨라지는지, 언제 하나로 둘지도 거기에 있습니다. Ticket 번호 앞에 둬도 뒤에 둬도 됩니다.

### `--api-key` {#api-key}

Stage는 모두 `claude -p` 세션입니다. `-p`에서는 `ANTHROPIC_API_KEY`가 묻지도 않고 Claude 로그인보다 앞서기 때문에, Run은 셸이 무엇을 export하든 그 키를 빼고 Stage를 시작합니다. 그래서 Stage는 요금제로 돌아갑니다. `ANTHROPIC_AUTH_TOKEN`은 게이트웨이나 프록시를 위해 그대로 넘깁니다.

`--api-key`를 주면 이 Run의 모든 Stage를 대신 셸이 export한 `ANTHROPIC_API_KEY`로 과금합니다. 누구의 돈을 쓸지는 Host가 정할 일이라, `ticket-runner.json`의 필드가 아니라 플래그로만 받습니다. Max나 Team 요금제에 딸린 월간 API 크레딧은 키로 돌린 `claude -p`에만 쓰이니, 그 크레딧을 쓰는 방법이 이것입니다. 키를 export하지 않았거나 클라우드 Host라면 lock을 잡기 전에 거절합니다([시작 전에 거절되는 경우](#refused-before-it-starts)). Stage를 무엇으로 과금할지는 Run이 시작할 때 한 번 정하고 Run 내내 그대로 둡니다. 요금제 한도로 멈춘 Run이 알아서 키로 넘어가지는 않습니다.

| `--api-key` Run에서 | 일어나는 일 |
|---|---|
| 키의 조직에 크레딧이 없거나, 워크스페이스가 지출 한도에 닿음 | Ticket이 Release되고, Run은 `Out of API budget.`으로 끝남 |
| 429 | 요금제가 아니라 API의 rate limit으로 Release됨: `API rate limit` |

파이프라인은 예산을 따로 관리하지 않습니다. Console에서 키에 전용 워크스페이스를 주고 지출 한도를 거세요. 한도는 정확하지 않습니다. API가 거절하기 전에 Run이 한도를 넘겨 쓸 수 있고, Lane이 여럿이면 더 넘깁니다.

### 좁힌 Run {#a-narrowed-run}

`ticket-runner run 12 13 14`는 모든 면에서 같은 Run입니다(Lane, Landing, Run lock, Release, Stop 모두). 다만 Stranded Ticket에서든 Frontier에서든 #12, #13, #14만 가져갑니다. 다른 Ticket은 Stranded Ticket까지 포함해 있던 그대로 둡니다.

- 번호는 어떤 Ticket인지를 말할 뿐 순서를 정하지 않습니다. Stranded Ticket이 먼저, 나머지는 낮은 번호부터입니다.
- blocker는 그대로 유효합니다. 지정한 Ticket이 지정한 다른 Ticket에 막혀 있으면, 그 Ticket이 같은 Run에서 merge된 뒤에 가져갑니다.
- 지정한 Ticket이 재개로든 claim으로든 모두 한 번씩 Lane에 들어가고 나면, 거기서 어떻게 끝났든 Run은 Frontier를 더 보지 않습니다. Lane이 끝날 때도, 5분이 지나도 보지 않습니다. 그동안 빈 Lane이 있으면 [실시간 상태](#the-live-status)는 남은 시간 없이 `· nothing to take`라고만 적습니다. 지정한 Ticket 중 하나라도 아직 Lane에 들어가지 않았으면, 무엇이 막고 있든 Run은 여느 Run처럼 5분마다 봅니다. Run 밖의 blocker를 닫거나 빠진 `ready-for-agent`를 붙이는 일은 Run 도중에도 할 수 있기 때문입니다.

지정했는데 Run이 가져가지 않은 Ticket에는 이유를 적은 `skipped` 줄이 붙습니다. 이슈에 코멘트까지 다는 것은 guard의 이유뿐입니다.

| 줄 | 뜻 |
|---|---|
| `blocked` | Run이 끝날 때까지 열린 blocker가 막고 있었음 |
| `claimed` | 다른 누군가가 담당자로 지정되어 있음 |
| `not-ready` | `ready-for-agent` 라벨이 없거나 이미 닫힘 |
| `no-issue` | 그 번호의 이슈가 없음 |
| `pull-request` | 그 번호는 pull request |
| `spec`, `no-criteria`, `body-only-blockers` | [guard](./planning.md#guards)가 거절함 |

Stop이나 Release 때문에 Run이 손대지 못한 지정 Ticket에는 줄이 없습니다. Run이 왜 멈췄는지는 요약의 마지막 줄이 말해 줍니다.

## `stop` {#stop}

```bash
ticket-runner stop
```

Stop은 Run에게 Lane이 맡고 있는 Ticket만 merge나 Hand-off까지 마치고 더는 가져가지 말라고 하는 요청입니다. `stop`은 GitHub에서 Run lock을 읽어 거기 적힌 프로세스에 SIGTERM을 보내고, 어느 Run에게 요청했는지 알려 줍니다.

```text
`ticket-runner run` (run 2026-09-17T09-00-00-000, pid 4321) will stop once the issues it holds are finished. It claims no more.
Ctrl+C in that run's own terminal stops it at once instead, at the cost of killing the sessions it is running and leaving their issues stranded for the next run.
```

Target에서는 lock 말고 아무것도 필요 없습니다. 설정도, `gh` 로그인도, 준비 상태 확인도요.

| 찾은 것 | 출력 | 종료 코드 |
|---|---|---|
| 이 Host의 Run | 위의 두 줄 | `0` |
| lock을 잡은 Run이 없거나, 이 Host에서 lock이 가리키는 Run이 사라짐 | `No run to stop: …`. 죽은 lock은 다음 Run이 넘겨받도록 그대로 둠 | `2` |
| 다른 Host의 Run. 그 Host만 신호를 보낼 수 있음 | 그 Host, Run, 시작 시각을 알려 주고 `Nothing was sent.` | `2` |
| 신호를 전달하지 못함 | `Could not ask … to stop: <reason>` | `2` |

`stop`을 두 번 해도 같은 내용을 출력하고, Run은 두 번째 신호를 무시합니다. Stop과 kill이 각각 남기는 것은 [Stop과 kill](./stopping-and-resuming.md#stop-and-kill)에 있습니다.

## `-v` {#v}

`-v` 또는 `--version`은 `0.5.2`처럼 이 사본의 버전을 출력합니다. Run이 쓰는 모든 것에 같은 문자열이 찍힙니다([찍히는 번호](./internals.md#the-stamp)).

## 시작 전에 거절되는 경우 {#refused-before-it-starts}

| 상황 | 보게 되는 것 |
|---|---|
| 이 Host의 다른 Run이 Target을 잡고 있음 | ``Another ticket-runner is running on this machine: `ticket-runner run` as run … Wait for it to finish, or ask it to with `ticket-runner stop`.`` |
| 다른 Host의 Run이 Target을 잡고 있음 | 그 Host, Run, 시작 시각, 그리고 그 Run이 사라졌을 때 lock을 푸는 방법 |
| 셸이 Stage의 것임 | ``Refusing to start: TICKET_RUNNER_STAGE is set to `implement`, …`` |
| 키를 export하지 않고 `--api-key` | `` `--api-key` runs every session on the `ANTHROPIC_API_KEY` this shell exports, and it exports none. … `` |
| 클라우드 Host에서 `--api-key` | `` `--api-key` needs a workstation: on a cloud machine every session runs on the subscription, … `` |
| Target이 준비되지 않았거나, 로컬 state file이 아직 있거나, Check가 없음 | [Target 준비 상태](./installation.md#target-readiness-what-run-refuses) 참고 |

Target 하나에는 한 번에 Run 하나뿐입니다. 어느 Host에서 돌든 마찬가지입니다. lock을 언제 알아서 넘겨받는지, 다른 Host가 남긴 lock은 어떻게 푸는지는 [Run lock](./stopping-and-resuming.md#the-run-lock)에 있습니다.

## 요약 {#the-summary}

Run이 끝나면 위의 줄들과 요약을 가르는 빈 줄을 출력하고, 가로줄, 머리 줄, Ticket마다 한 줄씩을 Ticket이 끝난 순서대로 사이에 빈 줄 없이 출력한 뒤, 빈 줄 하나를 두고 왜 멈췄는지 한 줄로 마무리합니다.

```text
---
ticket-runner 0.5.2 run 2026-09-17T09-00-00-000 · 1h 24m · subscription
  merged   #4 Planning guards (PR #12)
  noted    #8 comment · from #4 implement · the CLI help drifts
  handed   #5 Fix Stage with a single retry · verify · 1 unmet
  skipped  #7 no-criteria
  skipped  #9 blocked

Frontier blocked.
```

머리 줄은 Run이 얼마나 돌았는지를 반올림하지 않고 분 단위로 버려서 적습니다. 한 시간부터는 `1h 24m`, 그 아래로는 `24m`입니다. 머리 줄 끝은 Stage를 무엇으로 과금했는지입니다. `subscription`, 또는 `--api-key` Run이면 `API key`. `--api-key` Run은 그 뒤에 사용 금액을 붙입니다(`API key · $12.34`). 그 키로 실행한 Stage에 청구된 금액을 CLI가 직접 매긴 값이라 Console의 금액과 다를 수 있습니다. 금액을 다 알리기 전에 멈춘 Stage가 있으면 `$12.34+`처럼 `+`로 끝나며, 적어도 그만큼 썼다는 뜻입니다. subscription Run은 금액을 보여 주지 않고, Stage가 요금제의 extra usage를 썼으면 `extra usage`를 붙입니다. 아무것도 가져가지 않은 Run은 줄 대신 `  nothing to do`를 출력합니다.

터미널에서는 가로줄이 Claude Code가 자기 가로줄을 그리듯 터미널 너비만큼 이어진 `─`이고, 로그 파일이나 파이프에서는 Operator의 지켜보기가 요약을 찾는 줄인 `---`입니다.

너비를 알려 주는 터미널에서는 요약의 모든 줄을 그 너비에 맞춰 자릅니다. 규칙은 [실시간 상태](#the-live-status)가 자르는 것과 같습니다. 너비는 칸으로 재고 한글 같은 넓은 글자는 두 칸으로 치며, 자른 자리는 `…`로 끝내고 잘린 자리 앞의 공백은 남겨 둬서, 잘린 줄이 너비를 꽉 채웁니다. Ticket의 줄은 제목부터 자르고 그 뒤에 오는 Stage와 [한 줄](#a-failures-one-line), pull request, 원인은 그대로 둡니다. 제목이 `…`만 남은 뒤에도 넓으면 그때 줄 끝을 자릅니다. `noted` 줄과 그 밖의 줄은 끝을 자릅니다. 100칸에서는 이렇습니다.

```text
  merged   #4 Show how far a long upload has come while it runs, and let the owner edit an … (PR #8)
  handed   #5 Import each file in a call of … · merge · gh: Pull Request is not mergeable (HTTP 405)
  noted    #31 comment · from #5 implement · The import call has no test for a refusal that names t…
```

로그 파일, 파이프, 너비를 알려 주지 않거나 너비가 0인 터미널에서는 요약의 어느 것도 자르지 않습니다. 가로줄, 자르기, 링크, 색이 터미널에 보이는 것과 로그에 남는 것의 차이입니다.

| 줄 | 뜻 |
|---|---|
| `merged` | merge됨. pull request 번호가 붙음 |
| `handed` | 사람에게 Hand-off됨. 멈춘 Stage와 이유가 붙음. `merge · left to a human, as this repository merges by hand`는 [사람이 직접 merge하는](./configuration.md#merge) Target에서 CI가 초록인 Ticket. 줄 끝이 `hand-off cut short · GitHub failure`(또는 `remote unreachable`)라면 [그 장애로 중간에 끊긴](./stopping-and-resuming.md#release-over-a-github-or-remote-failure) Hand-off이니 손으로 마무리해야 함 |
| `released` | 해당 Stage에서 `rate limit`(`--api-key` Run이면 `API rate limit`), `API failure`, `out of API budget`으로, `ci`에서 `failing base branch`로, 또는 어느 단계에서든 `GitHub failure`나 `remote unreachable`로 Release됨. 그 Ticket을 두고 사람이 할 일은 없음 |
| `skipped` | 이유와 함께 넘어감([guard](./planning.md#guards), 또는 위의 표) |
| `billed` | 위 Ticket의 Stage가 `apiKeySource`로 알린 과금처가 머리 줄과 다름. 예를 들어 Host 설정의 `apiKeyHelper`가 준 키인데, 이것은 환경 변수로 뺄 수 없음. 그 Stage가 금액을 알렸으면 `· $4.15`처럼 끝에 붙고, 머리 줄의 금액에는 들어가지 않음 |
| `noted` | 바로 윗줄이 남긴 [Note](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)와 간 곳. base branch 실패에 대한 파이프라인 자신의 Note면 `from #<n> pipeline`. 이미 있는 이슈(열려 있던 Notes 이슈 포함)면 `comment`, Notes 이슈를 새로 연 Note 하나만 `new`. 그 뒤에 Note의 첫 줄이 오며, 터미널에서는 너비에 맞춰 잘리고 로그에서는 그대로 남음 |

| 마지막 줄 | Run이 끝난 이유 |
|---|---|
| `Frontier empty.` | 가져갈 것이 남지 않음 |
| `Frontier blocked.` | 남은 것에 모두 열린 blocker가 있음 |
| `Rate limited · resets 2026-09-20 03:40 UTC.` | rate limit으로 Release되어 멈춤. 시각은 CLI가 알려 준, 한도가 풀리는 시각(UTC)이고, 알려 주지 않았으면 `Rate limited.`로 끝남. `--api-key` Run이면 `API rate limited` |
| `API failure.` | 일시적인 API 장애로 Release되어 멈췄고, 그 뒤 rate limit으로 Release된 Ticket이 없음. 마지막 줄에서는 rate limit이 API 장애보다 앞섬 |
| `Out of API budget.` | 키의 크레딧이나 지출 한도로 Release되어 멈춤. 사람이 손써야 하는 것은 이것뿐이라 rate limit과 API 장애보다 앞섬. Console을 확인하세요. |
| ``Base branch `main` fails `npm test` at 1a2b3c4.`` | base branch 실패로 Release되어 멈춤. 실패한 Check와 merge-base를 알려 줌. base branch에서 고치면 되고, 출력은 상설 Notes 이슈의 Note에 있음 |
| `GitHub failure · gh: Bad Gateway (HTTP 502)` | [GitHub나 remote 장애](./stopping-and-resuming.md#release-over-a-github-or-remote-failure)로 Release되거나, 같은 장애로 Hand-off가 중간에 끊겨 멈춤. 실패의 [한 줄](#a-failures-one-line)을 알려 줌. SSH가 네 줄을 출력했다면 ``Remote unreachable · `git pull --ff-only origin main` exited 1``이고, SSH가 거부한 키는 요약 위의 `released at` 줄에 있음. 로그인이나 키 문제라면 먼저 손봐야 함 |
| `Stopped at 22:07 · finishing #4 #9.` | 그 시각(UTC)에 Stop이 왔고, 그때 그 Ticket들이 Lane에 있었음 |

Stop이나 Release, 또는 장애로 끊긴 Hand-off로 끝난 Run은 Frontier 끝까지 가 보지 못했으니 `blocked` 줄을 출력하지 않습니다.

## 종료 코드 {#exit-codes}

| 코드 | `run` |
|---|---|
| `0` | Hand-off된 것이 없음. Release도 가져간 것으로 치고, 번호 없이 시작해 모두 건너뛴 Run도 마찬가지 |
| `1` | Hand-off된 Ticket이 하나 이상. [사람이 직접 merge하는](./configuration.md#merge) Target에서 CI가 초록인 채 넘겨진 Ticket도 포함 |
| `2` | 아무것도 가져가지 않음: Run이 거절됐거나, 번호를 받았는데 하나도 가져가지 않음 |

멈춘 Run도 평소처럼 결과에 따른 코드로 끝납니다. 다른 명령의 종료 코드는 이 페이지 맨 위의 표에, `init`과 `remove`의 것은 [설치와 제거](./installation.md)에 있습니다.

## 로그와 transcript {#logs-and-transcripts}

Run 자신의 출력은 터미널로 갑니다. Ticket에 관한 줄은 모두 그 번호로 시작하니, Lane들의 출력이 섞여 있어도 Ticket 하나씩 따라 읽을 수 있습니다.

```text
ticket-runner 0.5.2 run 2026-09-17T09-00-00-000 · 1 lane

#4 claimed
#4 implemented · agent/4-planning-guards
#4 verified · 3 met · 1 to CI
#4 merged · PR #12
```

첫 줄은 요약의 머리처럼 버전을 적습니다. 그래서 요약을 내기 전에 kill된 Run의 로그도 어느 버전이 돌았는지 말해 줍니다. 새 버전이 나왔다는 알림처럼 첫 줄에 딸린 알림은 그 바로 뒤에 오고, 첫 Ticket 줄 앞에는 빈 줄이 하나 옵니다. Stage가 도는 동안이나 CI를 기다리는 동안, 이 시간은 한 시간이 될 수도 있는데, 터미널에서는 이 줄들 아래의 [실시간 상태](#the-live-status)가 Lane마다 무엇을 하고 있는지 보여 줍니다. Stage의 출력 전체는 아래의 `.transcript.jsonl` 파일에 세션이 출력하는 대로 덧붙습니다. 좁힌 Run이면 첫 줄에 지정한 Ticket이 덧붙습니다. Ticket은 `agent/<n>`에서 claim되므로 `claimed`는 branch를 적지 않고, implement Stage가 branch 이름을 지은 뒤 `implemented`가 그 이름을 적습니다([worktree와 branch](./ticket-to-merge.md#the-worktree-and-branch)). branch가 `agent/<n>`로 남는 Ticket은 그 앞에 이유를 적습니다. `#4 keeps agent/4 · …`. `verified`는 verify 줄과 같이 읽습니다. 충족된 기준 수, 그리고 있으면 `· <c> to CI`와 `· <u> unverifiable`입니다. 재개한 Ticket은 `claimed` 대신 `resumed from <state>`라고 출력하고, implement Stage 뒤에서 재개하면 그 뒤에 branch를 적습니다. Run과 다른 곳에 과금된 Stage는 끝나는 즉시 알려 줍니다. `#4 implement ran on apiKeySource apiKeyHelper, not the subscription (none)`. 경고와 거절은 stderr로 갑니다.

Stage가 한 일은 모두 Target의 gitignore된 `.ticket-runner/` 아래 디스크에 남습니다. run id는 `2026-09-17T09-00-00-000`처럼 UTC 시작 시각입니다.

| `.ticket-runner/runs/<runId>/` 아래 경로 | 담는 것 |
|---|---|
| `version.txt` | 돌린 버전. 첫 Stage 전에 씀 |
| `<n>/<stage>.command` | 환경 변수까지 포함한 정확한 명령줄. Stage의 worktree에서 그대로 붙여 넣으면 Stage를 다시 돌릴 수 있음. 키 없이 실행한 Stage는 `env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_PLUGIN_DIRS …`, 키로 실행한 Stage는 `env -u CLAUDE_CODE_PLUGIN_DIRS ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" …`로 시작하고, 키 값은 적지 않음. prompt는 `<stage>.prompt`에서 읽으며, 명령줄은 `< <stage>.prompt의 절대 경로>`로 끝남 |
| `<n>/<stage>.prompt` | 세션이 표준 입력으로 읽은 그대로의 prompt. 명령줄의 어느 인자에도 들어 있지 않음 |
| `<n>/<stage>.transcript.jsonl` | 세션이 출력한 그대로의 stream-json 출력, JSON이 아닌 줄까지 실시간으로 덧붙인 것 |
| `<n>/<stage>.stderr` | 세션이 출력한 그대로의 stderr, 실시간으로 덧붙인 것 |
| `<n>/<stage>.record-checks` | config가 Check를 하나라도 지정할 때 implement나 fix Stage가 Check를 돌리는 recorder. 필요한 것을 모두 절대 경로로 적어 둔 shell script |
| `<n>/<stage>.check-record.json` | 그 recorder가 쓴 [Check record](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md). 각 Check의 종료 코드, 그리고 첫 Check 전과 마지막 Check 뒤의 `HEAD` tree와 worktree가 깨끗했는지. 마지막 Check가 끝나야 쓰므로 중간에 끊긴 실행은 남기지 않고, 같은 디렉터리에서 같은 이름의 Stage가 시작되면 지움 |
| `<n>/retry/` | fix 기회를 쓴 fix Stage와, 그 덕에 한 번 더 도는 시도. 실패한 시도의 파일은 옆에 그대로 남음 |
| `<n>/added-criteria/` | [Hand-off 뒤 더해진 기준](./ticket-to-merge.md#criteria-added-after-a-hand-off)을 위한, fix 기회를 쓰지 않는 fix Stage와 그 뒤의 시도 |

명령줄과 prompt는 Stage가 시작되기 전에, 출력은 나오는 대로 쓰니, Stage 도중에 kill된 Run도 거기까지 한 것은 남깁니다. Stage가 셸이 export한 `ANTHROPIC_API_KEY`를 출력한 곳에서는 파일에 그 값 대신 `<ANTHROPIC_API_KEY>`가 적힙니다. Hand-off된 Ticket의 명령줄, prompt, transcript는 [`keepTranscripts`](./configuration.md#keeptranscripts)가 그러라고 할 때 Target의 remote에도 남고, 그 밖에는 이 파일이 유일한 사본입니다([무엇이 어디에 남나](./stopping-and-resuming.md#what-stays-where)).

### 실패의 한 줄 {#a-failures-one-line}

파이프라인이 예상하지 못한 곳에서 git이나 `gh` 명령이 실패하면, 그 실패를 한 줄로 적는 곳마다 같은 한 줄을 씁니다. 로그의 사건 줄, 요약의 `handed` 줄, Hand-off 코멘트의 `Failure:` 줄, draft pull request의 첫 줄, 그리고 Release 뒤의 `released at` 줄과 Run의 마지막 줄입니다. stderr에 비어 있지 않은 줄이 정확히 하나면 그 줄을 다듬은 것이 한 줄이고, 아니면 명령과 그 종료 방식이 한 줄입니다. 여러 줄 가운데 하나를 고르지 않고, stdout에서도 고르지 않습니다. 0으로 끝났지만 완전한 JSON이 아닌 답을 받은 `gh` 호출은 파싱 오류가 한 줄입니다.

| 명령 | stderr | 한 줄 |
|---|---|---|
| `gh api --method PUT …/pulls/221/merge …` | `gh: Merge already in progress (HTTP 405)` | 그 줄 |
| `gh api --method POST …/pulls …` | `unexpected end of JSON input` | 그 줄 |
| SSH로 접속한 `git pull --ff-only origin main` | `git@github.com: Permission denied (publickey).`로 시작하는 네 줄 | `` `git pull --ff-only origin main` exited 1 `` |
| `git fetch origin main:main` | `From https://github.com/<owner>/<repo>`와 `! [rejected] main -> main (non-fast-forward)` | `` `git fetch origin main:main` exited 1 `` |

한 줄 뒤에 오는 것은 증거입니다. 한 줄이 stderr의 줄이면 명령과 그 종료 방식, 그다음 출력이고, 한 줄이 이미 명령이면 출력만입니다. stdout과 stderr는 각자의 줄에 남으므로 `gh api`의 응답 본문과 `gh` 자신의 메시지가 한 줄로 붙지 않습니다. 로그는 그 출력이 Run에서 처음 나올 때 사건의 줄 아래에 증거를 출력하고, Hand-off 코멘트와 draft pull request의 Evidence 블록에는 증거가 통째로 들어갑니다. 명령이 무엇이든 출력이 같은 나중 사건은 자기 줄과 `· the same output as above`만 적으므로, 그 사건의 명령은 로그 어디에도 남지 않습니다.

```text
#5 handed off at merge · gh: Pull Request is not mergeable (HTTP 405)
`gh api --method PUT repos/{owner}/{repo}/pulls/9/merge -f merge_method=squash -f commit_title=feat: x (#9) -f commit_message=Closes #5 …` exited 1
{"message":"Pull Request is not mergeable","documentation_url":"https://docs.github.com/rest/pulls/pulls#merge-a-pull-request","status":"405"}
gh: Pull Request is not mergeable (HTTP 405)
#6 released at rebase · remote unreachable · `git pull --ff-only origin main` exited 1 · agent/6-rebase-conflict-resolution
git@github.com: Permission denied (publickey).
fatal: Could not read from remote repository.
```

GitHub에서는 stderr의 한 줄을 코드 스팬으로 적으므로 `git@github.com: …`이 메일 링크가 되지 않고, 그 안의 `#N`도 링크가 되지 않습니다. 로그의 사건 줄과 그 증거는 어떤 너비로도 자르지 않습니다. Run의 기록이기 때문입니다. 감수하는 위험은 이것입니다. stderr의 한 줄이 경고이고 원인이 stdout에 있는 명령은 그 경고를 한 줄로 보여 주고, 원인은 증거에 있습니다.

### 링크와 색 {#links-and-colour}

터미널에서는 이 줄들과 요약의 `#4`, `PR #12`가 GitHub의 해당 이슈나 pull request로 가는 링크가 됩니다. 링크를 지원하는 터미널에서만 그렇습니다. 다만 commit 제목의 `(#9)`처럼 백틱으로 인용한 명령 안의 `#N`, 사건의 증거 안의 `#N`, 너비에 맞춰 자르다 짧아진 `#N`은 링크가 되지 않습니다. 그리고 줄마다 읽는 사람에게 바라는 바에 따라 색이 붙습니다.

| 색 | 줄이 바라는 것 | 줄 |
|---|---|---|
| 빨강 | 지금 이 Ticket을 처리할 것 | `handed off at`, `failed outside the hand-off path`, `has a state file this version cannot use`, 요약의 `handed` |
| 초록 | 아무것도 없음, merge됨 | `merged ·`, 요약의 `merged` |
| 기본색 | 읽을 것 | 그 밖의 모든 줄. `implemented ·`, `verified ·` 같은 Stage 줄, `released at`, `stopped the run`, `skipped`, 요약의 머리, 나머지 줄과 마지막 줄 |
| 흐리게 | 건너뛰어도 됨, Run 자신의 기록 | 첫 줄, `claimed`, `resumed from`, `taken from the top`, `keeps agent/`, `noted on`, 사건의 줄 아래에 붙는 증거, 요약의 가로줄과 `noted` 줄 |

요약의 줄은 동사에만 색을 칠해 제목은 그대로 두고, 링크가 걸린 번호는 흐린 줄에서도 모두 밝은 파랑입니다. `NO_COLOR`를 아무 값으로나 설정하면 색은 꺼지고 링크는 남습니다. 로그 파일이나 파이프에는 링크도 색도 없고 요약도 자르지 않은 같은 텍스트가 가고, stderr에는 색을 칠하지 않습니다.

### 실시간 상태 {#the-live-status}

터미널에서 Run은 자기 줄들 아래에 실시간 상태를 그리고 1초마다, 그리고 터미널 크기 변경이 가라앉으면 한 번 다시 그립니다. 빈 줄 하나 뒤에 가로줄, 머리 줄, 줄들이 사이에 빈 줄 없이 오는 요약과 같은 모양이라, Run이 끝나면 요약이 그 자리를 차지합니다.

```text
---
Running · 4/5 lanes · 1h 12m · nothing to take, next look in 4m
  implement  #368  12m 03s · Bash(npm test)
  ci         #371   2m 10s
  waiting    #372      40s · for #371 to land
  verify     #376      12s · TodoWrite
```

머리 줄은 일하는 Lane의 수와 Run이 얼마나 돌았는지를 요약의 머리 줄과 같은 꼴로 적습니다. 빈 Lane이 있고 Run이 Frontier를 다시 볼 예정이면 `· nothing to take, next look in 4m`을 붙입니다. 꼴은 머리 줄의 Run 시간과 같아 `4m`이나 `1h 5m`이지만, 분 단위로 올려서 적습니다. Run 시간은 이미 지난 시간이고 이것은 앞으로 남은 시간이라서, `in 2m`은 2분 안에 본다는 뜻이고, 1분 아래로는 Run이 볼 때까지 `1m`으로 적습니다. 지정한 Ticket이 모두 한 번씩 Lane에 들어간 [좁힌 Run](#a-narrowed-run)은 더 보지 않으므로, 빈 Lane이 있는 동안 `Running · 1/2 lanes · 14m · nothing to take`처럼 `· nothing to take`만 붙입니다. Release, 장애로 중간에 끊긴 Hand-off, 조회하지 못한 Frontier 때문에 Run이 더는 Ticket을 가져가지 않게 되면 그 대신 `· taking no more`를, Stop 때문이면 `· stop asked, taking no more`를 붙입니다. 지정한 Ticket이 모두 Lane에 들어간 좁힌 Run에서도 이쪽이 앞섭니다. 무엇이 Run을 멈췄는지 알려 주기 때문입니다. 줄마다 Ticket을 쥔 Lane 하나이고, 빈 Lane에는 줄이 없습니다. 진행 상황 코멘트가 부르는 이름으로 그 Lane이 있는 단계, 또는 다른 Lane의 Ticket이 [Landing](./ticket-to-merge.md#the-landing)을 떠나기를 기다리는 동안이면 `waiting`, 그다음 Ticket, 그 단계에 머문 시간, 그리고 ` · ` 뒤에 하고 있는 일이 옵니다.

| 단계 | 줄 끝에 오는 것 |
|---|---|
| Stage의 단계: `implement`, `verify`, `fix`, `conflict`, pr Stage가 도는 동안의 `pr` | 메인 세션의 마지막 도구 호출. Claude Code가 적는 꼴을 따르되 도구의 원래 이름으로 적음. `Bash(<command>)`, `Read(<path>)`, `Edit(<path>)`, `Write(<path>)`(worktree 안의 경로는 worktree 기준 상대 경로), `Grep(<pattern>)`, `Glob(<pattern>)`, `Agent(<description>)`, `Skill(<skill name>)`, 그 밖의 도구는 `TodoWrite`처럼 이름만. Stage의 첫 호출 전과 Stage가 끝난 뒤에는 비어 있고, 그때 줄은 시간에서 끝남. subagent의 호출은 빠짐 |
| `waiting` | `for #<n> to land`, Landing에 있는 Ticket |
| `setup`, `rebase`, `ci`, `merge`, pull request를 게시하는 동안의 `pr` | – |

열 너비는 Run 내내 그대로이고, 터미널보다 넓은 줄은 끝을 잘라 `…`로 맺습니다. 호출의 괄호 안에서 잘리면 `)` 없이 `…`로 끝납니다.

색이 켜져 있으면 줄의 시간, 그 뒤의 ` · `, 하고 있는 일이 흐리게 나오고, 머리 줄에서는 다음에 볼 때까지 남은 시간 `4m`만 흐리게 나옵니다. 시계는 바뀌는 것만으로 눈길을 끌고, Stage가 하고 있는 일은 훑어볼 것이지 처리할 것이 아니니, 둘 다 밝을 필요가 없습니다. 머리 줄의 Run 시간은 1분에 한 번 바뀌므로 요약의 머리 줄처럼 터미널 기본색으로 두고, 단계도 기본색입니다. 가로줄은 흐리게, Ticket을 포함한 번호는 Run의 줄들처럼 밝은 파랑 링크가 되고 흐린 부분 안에서도 그러하며, 그 밖에는 색을 칠하지 않습니다. 이 흐림은 Run의 줄들과 같은 흐림이라 터미널 테마를 따릅니다. `NO_COLOR`를 설정해도 ` · `가 시간과 Lane이 하는 일을 갈라 놓습니다.

GitHub를 한 번도 부르지 않고 파일도 쓰지 않습니다. Ctrl+C(SIGINT)나 SIGKILL로 kill된 Run, 또는 오류로 끝난 Run은 마지막 실시간 상태를 화면에 남기니, 각 Ticket이 어디에 있었는지 보입니다. 로그 파일이나 파이프에는 전혀 가지 않으니, 끄는 방법도 출력을 돌리는 것입니다. 가로줄은 요약처럼 터미널 너비만큼의 `─`이고, 너비를 알려 주지 않거나 너비가 0인 터미널에서는 `---`입니다.

터미널을 좁히면 대부분의 터미널은 새 너비보다 넓은 줄을 두 행 이상으로 접고, 가로줄은 늘 그중 하나입니다. 터미널이 그렇게 접는다는 것을 Run이 알 수 있으면, 다시 그릴 때마다 마지막에 그린 줄들이 지금 차지하는 행 수만큼 올라가서 이전 실시간 상태를 통째로 지웁니다. 터미널이 자기가 띄운 셸에 설정하는 변수로 알아봅니다.

| 터미널 | 알아보는 변수 |
|---|---|
| tmux | `TMUX` |
| GNU screen | `STY` |
| VS Code | `TERM_PROGRAM=vscode`. 단 Run이 Windows에서 돌면 제외. 거기서는 VS Code 터미널이 일부 빌드에서만 접음 |
| Windows Terminal | `WT_SESSION`. WSL 안으로도 넘겨 줌 |
| iTerm2 | `TERM_PROGRAM=iTerm.app` |
| WezTerm | `TERM_PROGRAM=WezTerm` |
| Ghostty | `TERM_PROGRAM=ghostty` |
| GNOME Terminal과 그 밖의 VTE 터미널 | 3600 이상인 `VTE_VERSION` |
| kitty | `KITTY_WINDOW_ID` |
| Alacritty | `ALACRITTY_WINDOW_ID` |
| Konsole | 210400 이상인 `KONSOLE_VERSION` |

그 밖의 경우, 설정은 됐지만 값이 빈 변수도 포함해, 줄 하나에 한 행씩 올라갑니다. xterm이나 Linux 콘솔처럼 줄을 접지 않고 자르는 터미널에서는 그렇지 않으면 위에 있는 Run의 줄들이 지워지는데, 터미널에서 돈 Run은 그 줄들의 로그를 따로 남기지 않습니다.

크기가 바뀌어도 곧바로 다시 그리지 않습니다. 터미널은 화면이 크기를 바꾼 뒤에야 Run에 알리고, 다시 그린 출력이 닿기 전에 화면이 또 다른 너비로 넘어갈 수 있습니다. VS Code에서 터미널을 새 창으로 옮길 때가 그렇습니다. 화면과 다른 너비로 행을 세면 위의 Run 줄들을 지우거나 낡은 줄을 남깁니다. 그래서 실시간 상태는 크기 변경이 가라앉기를 기다립니다. 크기 변경 없이 500 ms가 지날 때까지는 1초마다도, 크기가 바뀔 때도 다시 그리지 않습니다. 마지막 크기 변경에서 500 ms가 지나면 한 번 다시 그리며, 그때의 터미널 너비로 행을 셉니다. 그래서 창을 끌어 크기를 바꾸면 지나가는 너비마다가 아니라 끝에서 한 번 다시 그립니다. 가라앉기 전에 Run이 찍는 줄이나 요약은 줄 하나에 한 행씩 올라가는데, 덜 지울 수는 있어도 위의 Run 줄들을 지우지는 않습니다.

이렇게 해서 남는 위험은 이렇습니다. 목록에 있는 터미널 안에서 띄운, 줄을 자르는 터미널은 그 변수를 물려받아 좁힐 때 위의 Run 줄들을 잃고, reflow 설정을 끈 Konsole도 마찬가지입니다. 터미널 크기가 바뀌는 동안 Run이 알기 전에 쓴 다시 그리기나 Run 줄은 낡은 줄을 남길 수 있습니다. 가라앉은 뒤의 다시 그리기가 닿기 전에 화면이 받았지만 알림은 그 뒤에 온 크기 변경이, 앞선 변경이 좁힌 것을 넓혔다면 여전히 위의 Run 줄들을 지울 수 있습니다. 창보다 키가 큰 실시간 상태는 창 밖으로 밀려난 줄들을 남깁니다. macOS Terminal과 Warp를 포함해 목록에 없는 터미널이나, 이 변수들을 하나도 넘겨 주지 않는 ssh로 연결한 터미널은 가로줄이 늘 접히니 좁힐 때마다 낡은 줄을 남깁니다. 좁힐 때 스크롤백으로 밀려 올라간 행들은 거기 남아서, Run의 줄들이 채울 때까지 실시간 상태 아래에 빈 행을 남기는데, Claude Code의 classic 렌더러도 그렇습니다. East Asian Ambiguous 문자를 두 칸으로 그리게 설정한 터미널은 가로줄을 터미널의 두 배 너비로 그려서 1초마다 낡은 줄을 하나씩 남기는데, 그 설정에서는 Claude Code도 똑같이 깨집니다. stderr에 찍힌 줄도 낡은 줄을 남길 수 있습니다.

## Claude 앱에서 실행하기 {#from-the-claude-app}

워크스테이션에서는 Run이 그 머신이 켜져 있는 동안만 돌아갑니다. 머신이 잠들거나, 재부팅되거나, 꺼지면 다시 돌아올 때까지 Frontier가 줄지 않고, Run을 들여다보거나 멈추는 것도 시작한 터미널에서만 할 수 있습니다. Claude 앱에서 시작한 Run은 내 머신이 꺼져 있어도 계속 돌고, 어느 기기에서든 따라볼 수 있습니다. 다만 VM이 회수될 수는 있습니다(아래 참고). 앱에서 Target으로 Claude Code 클라우드 세션을 열고 "run it"이라고 말하면 됩니다. 그 세션의 Claude가 [Operator](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)입니다. 클라우드 세션은 저장소 말고는 아무것도 가져오지 않으니, Operator는 `init`이 Target에 써 둔 스킬 `.claude/skills/ticket-runner/SKILL.md`를 따릅니다([ADR-0008](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0008-a-cloud-host-is-a-claude-code-cloud-session.md)).

앱에서 첫 Run을 하기 전에:

1. 워크스테이션에서 `init`을 실행하고, 쓴 내용을 commit해서 base branch에 push하세요. 클라우드 세션은 저장소만 봅니다.
2. 클라우드 환경이 npm, GitHub, apt, 그리고 Target 자체의 패키지 레지스트리에 닿을 수 있게 하세요. Host를 준비할 때 거기서 설치합니다.

`gh`는 따로 할 게 없습니다. 클라우드 세션이 인증해 줍니다.

| 이렇게 말하면 | Operator는 |
|---|---|
| "run it" | Host를 준비한 뒤 `ticket-runner run`을 자기 셸에서 떼어 시작. 시간 제한 없이 돌고, 출력은 Operator가 지켜보는 로그 파일로 감 |
| "12번이랑 14번 돌려 줘" | `ticket-runner run 12 14`를 시작 |
| "세 개씩 동시에" | `--lanes 3`을 넘김. 그래서 클라우드에서는 워크스테이션과 다른 Lane 수를 쓸 수 있음 |
| "API 키로 돌려 줘" | 요청할 때만 `--api-key`를 넘기고, 그런 Run에는 워크스테이션이 필요하다고 알려 줌. 클라우드 Host는 거절함 |
| "멈춰" | `ticket-runner stop`을 실행하고, Run이 끝날 때까지 계속 보고 |
| "lock 풀어 줘" | 자기 Run이 돌고 있지 않을 때만, `ticket-runner/lock`에 빈 `lock.json`을 commit |
| "12번 다시 Run에 맡겨 줘" | Target을 잡은 Run이 없을 때만, Hand-off된 Ticket의 `ready-for-human`을 `ready-for-agent`로 바꿈 |

Host 준비는 클라우드 환경의 setup 스크립트가 설치하지 않은 것만 채웁니다.

1. **파이프라인.** setup 스크립트가 설치한 사본이 있으면 버전과 상관없이 그대로 씁니다. 없으면 Target의 conventions 문서에 찍힌 버전을 설치합니다. 찍힌 버전이 없으면 아무것도 설치하지 않고, 워크스테이션에서 `init`을 실행해 달라고 합니다.
2. **`mattpocock-skills` 플러그인**, 공식 마켓플레이스에서
3. **`gh`**, apt에서
4. **Target 자체의 의존성**, main checkout에. 어느 worktree에서든 Check를 돌리는 Stage가 거기서 찾아 씁니다.

Run이 Ticket을 끝낼 때마다, 그리고 거절이나 경고가 나올 때마다 보고하고, 진행 상황 줄은 전하지 않습니다. Run이 끝나면 요약, 종료 코드의 뜻, Run이 남긴 Note 수를 전합니다. Run이 요약 없이 끝나면 lock을 풀어 달라고 하지 않고 다시 시작하자고 제안합니다(아래 참고).

Target을 잡은 Run이 없을 때, 곧 lock이 비어 있거나 Operator 자신의, 이미 사라진 Run만 가리킬 때는 Hand-off된 Ticket에 대한 내 결정을 보드에 옮겨 줍니다. 단, 내가 요청할 때만, 이 세 가지로만 합니다.

- `ready-for-human`을 `ready-for-agent`로 바꾸고, 다른 label은 그대로 둡니다.
- 내가 승인한 문구로 결정을 코멘트로 남기고, 새 기준은 하나씩 `- [ ]` 체크박스로 씁니다.
- 대체됐다고 내가 짚은 기준을 `- [ ] X`에서 `- (superseded) X`로 바꿔, verify Stage가 더는 채점하지 않게 합니다.

그 밖에는 기준도 본문도 고쳐 쓰지 않습니다. Ticket에 바라는 다른 일은 여전히 내가 직접 보드에서 합니다. Run이 Target을 잡고 있는 동안 Operator는 보드, main checkout, worktree에 손대지 않습니다.

클라우드 Host는 몇 가지가 워크스테이션과 다르고, 파이프라인은 그것을 감안합니다.

- **remote에서 아무것도 지울 수 없습니다.** 그래서 `init`이 merge 때 pull request branch를 지우는 설정을 켜고, `remove`는 클라우드 Host에서 실행을 거절합니다.
- **이슈 본문, 코멘트, pull request 본문마다 "Generated by Claude Code" 줄이 붙습니다.** 프록시가 덧붙이는 것이라 끌 수 없습니다. squash commit은 파이프라인이 직접 작성하니 base branch에는 들어가지 않습니다. 단, [사람이 직접 merge하는](./configuration.md#merge) Target이라면 예외입니다.
- **회수된 VM은 kill입니다.** Stranded Ticket과 lock을 남기고, Stranded Ticket은 다음 Run이 어느 Host에서든 재개합니다. 같은 세션에서 다시 시작한 Run은 그 lock을 알아서 넘겨받습니다. 다른 세션의 Run만 사람이 lock을 풀어 주길 기다립니다. Operator를 통해서든 GitHub에서든요.
- **transcript는 VM과 함께 사라집니다.** Hand-off된 Ticket의 것만 [`keepTranscripts`](./configuration.md#keeptranscripts)가 state branch에 남기게 할 때 거기 남습니다.
- **Stage는 늘 요금제로 돌아갑니다.** 클라우드 세션은 `ANTHROPIC_API_KEY`를 무시하니, `--api-key`를 받아 놓고 지키지 못하는 대신 거절합니다.

그 밖에는 클라우드 Host도 워크스테이션과 같은 Target에 같은 Run을 돌립니다. claim은 어느 Host에서 하든 같은 `gh` 사용자를 담당자로 지정하니, 담당자만 봐서는 Run이 어디서 돌았는지 알 수 없습니다.

## 관련 페이지 {#related-pages}

- [일 계획하기](./planning.md): Ticket이 Frontier에 오르려면
- [설정](./configuration.md): Run이 쓰는 `lanes`, Check, Stage 한도
- [Ticket 하나가 merge되기까지](./ticket-to-merge.md): Lane이 Ticket 하나로 하는 일
- [Hand-off, 멈추고 이어 하기](./stopping-and-resuming.md): Stop과 kill, Release, Stranded Ticket, Run lock
- [설치와 제거](./installation.md): 시작하기 전에 Run이 거절하는 것

## 참고 자료 {#references}

- [`src/cli.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/cli.ts), [`src/command-line.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/command-line.ts), [`src/start.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/start.ts), [`src/run.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run.ts)
- [`src/credential.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/credential.ts), [`src/adapters/claude-agent-runner.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/claude-agent-runner.ts), [`src/adapters/gh-tracker.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/gh-tracker.ts)
- [`src/stop.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stop.ts), [`src/lock.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/lock.ts), [`src/stage-guard.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stage-guard.ts), [`src/host.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/host.ts)
- [`src/templates.ts` · `runSummary`](https://github.com/jjongs2/ticket-runner/blob/main/src/templates.ts), [`src/run-log.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run-log.ts), [`src/check-record.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/check-record.ts), [`src/adapters/version.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/version.ts), [`src/failure-message.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/failure-message.ts), [`src/cut-to-width.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/cut-to-width.ts), [`src/terminal-links.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/terminal-links.ts), [`src/terminal-colour.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/terminal-colour.ts), [`src/live-status.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/live-status.ts)
- [`docs/templates/run-summary.txt`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/run-summary.txt), [`docs/templates/live-status.txt`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/live-status.txt), [`docs/templates/stop-report.txt`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/stop-report.txt), [`docs/templates/operator-skill.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/operator-skill.md)
- [ADR-0006](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0006-stop-is-a-signal-and-ctrl-c-is-a-kill.md), [ADR-0007](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0007-a-version-is-cut-by-a-human-and-installs-follow-tags.md), [ADR-0008](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0008-a-cloud-host-is-a-claude-code-cloud-session.md)
