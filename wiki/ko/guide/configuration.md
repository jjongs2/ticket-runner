---
title: 설정
description: ticket-runner.json의 모든 필드, 기본값, 그리고 각 필드가 Run에서 바꾸는 것
---

# 설정

Target은 설정 없이도 돌아가야 하므로 모든 필드는 선택이고, `init`은 파일을 `{}`로 만듭니다. 이 파일은 Target만 아는 것을 적는 곳입니다. 어떤 명령이 코드가 제대로 돈다는 걸 증명하는지, CI가 얼마나 걸리는지, Check가 한 머신을 함께 써도 되는지, 라벨을 뭐라고 부르는지 같은 것들이죠. Target이 아니라 Host에 속하는 것은 `run`의 플래그입니다. [`--lanes`](./running.md#lanes)는 `lanes`를 덮어쓰고, [`--api-key`](./running.md#api-key)는 Stage 비용을 어디로 청구할지 고릅니다. 이건 어떤 필드로도 정하지 않습니다.

파일은 Target 루트의 `ticket-runner.json`입니다. 평범한 JSON이라 주석을 넣을 수 없습니다. Run은 시작할 때 main checkout의 working tree에서 이 파일을 한 번 읽으니, 고친 내용은 다음 Run부터 적용됩니다.

| 필드 | 기본값 | 바꾸는 것 |
|---|---|---|
| [`baseBranch`](#basebranch) | GitHub의 기본 branch | Ticket을 따 오고, rebase하고, merge하는 branch |
| [`lanes`](#lanes) | `1` | Run이 동시에 맡는 Ticket 수 |
| [`checks`](#checks) | `package.json`에서 추론 | Stage 프롬프트에 이름이 오르고, CI가 실패했을 때 merge-base에서 판정에 쓰는 명령 |
| [`checkTimeoutMinutes`](#checks) | `15` | merge-base에서, 또는 recorder가 돌리는 Check 명령 하나당 wall-clock 한도 |
| [`merge`](#merge) | `true` | CI가 초록인 Ticket을 Run이 merge할지, merge를 사람에게 맡길지 |
| [`stages`](#stages) | 아래 참고 | Stage별 모델, effort, 한도, 추가 지시 |
| [`permissionMode`](#permissionmode) | `"auto"` | 모든 Stage 세션이 묻지 않고 할 수 있는 일 |
| [`ciTimeoutMinutes`](#ci) | `30` | pull request의 CI를 기다리는 시간 |
| [`ciGraceMinutes`](#ci) | `5` | "아직 등록된 check 없음"을 대기 중으로 봐 주는 시간 |
| [`keepTranscripts`](#keeptranscripts) | 비공개 Target은 `true`, 공개 Target은 `false` | Hand-off된 Ticket의 transcript를 Target의 remote에 남길지 |
| [`labels`](#labels) | 기본 이름 여섯 개 | 파이프라인이 읽고 쓰는 라벨 이름 |

여러 필드를 설정한 예:

```json
{
  "baseBranch": "develop",
  "lanes": 2,
  "checks": ["npm test", "npm run typecheck", "npm run lint"],
  "checkTimeoutMinutes": 20,
  "stages": {
    "implement": { "maxMinutes": 80, "extraPrompt": "Run `npm run lint -- --fix` before committing." },
    "verify": { "effort": "max" }
  },
  "ciTimeoutMinutes": 45,
  "labels": { "readyForAgent": "agent-ready" }
}
```

## 읽히지 않는 파일 {#a-file-that-will-not-load}

스키마는 엄격합니다. 모르는 키, 잘못된 타입, 범위를 벗어난 값은 이름을 짚어 거절하고, JSON이 아닌 파일도 마찬가지입니다. 파일을 읽는 명령(`init`, `run`, `remove`)은 이런 파일을 만나면 모두 종료 코드 `2`로 끝납니다. `stop`은 파일을 아예 읽지 않습니다.

```text
Invalid ticket-runner.json: stages: Unrecognized key: "implment". Refused by ticket-runner 0.5.2, so the key may be newer than this install or one it no longer takes.
```

두 번째 문장은 모르는 키일 때만 붙습니다. 설치가 오래된 머신에서는 새 버전이 추가한 키와 오타가 똑같아 보이고, 이 버전이 없앤 키도 같은 식으로 거절됩니다. 철자를 확인하고, 그다음 버전 노트를 보세요.

## `baseBranch` {#basebranch}

- `baseBranch`: 문자열

base branch는 모든 Ticket이 출발하고 merge되어 들어가는 branch입니다. Run은 Ticket을 이 branch 위로 rebase하고, Ticket의 pull request도 이 branch를 대상으로 열며, Ticket이 merge되면 main checkout을 이 branch로 pull합니다. 이 필드가 없으면 GitHub가 저장소의 기본 branch라고 부르는 것을 쓰니, `master`를 쓰는 Target도 따로 설정할 필요가 없습니다. Run이 시작할 때 한 번 정합니다.

## `lanes` {#lanes}

- `lanes`: 1 이상의 정수

Run이 동시에 맡는 Ticket 수입니다. [Lane](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md) 하나에 Ticket 하나. `run --lanes <n>`이 한 Run에 한해 덮어씁니다. Lane들의 Stage는 각자의 worktree에서 동시에 Check를 돌리니, 포트나 데이터베이스처럼 Check끼리 겹쳐 쓰게 되는 것이 있는 Target은 `1`로 두세요. Landing(rebase부터 merge까지)에는 한 번에 Lane 하나만 들어가므로, Lane을 늘리면 implement와 verify가 빨라질 뿐 merge가 빨라지지는 않습니다([ADR-0005](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0005-landing-is-a-serialized-section.md)).

## `checks` {#checks}

- `checks`: 문자열 배열
- `checkTimeoutMinutes`: 0보다 큰 수

[Check](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)는 Target이 이름 댄 명령이고, 파이프라인은 Ticket의 branch에서 이 명령을 돌리지 않습니다. 이 명령은 두 가지에 쓰입니다. 하나는 Stage 프롬프트가 이름을 대는 것입니다. implement와 fix Stage는 작업하는 동안에는 바꾼 부분에 닿는 테스트만, commit한 뒤에는 전체 Check를 파이프라인의 recorder를 거쳐 한 번 돌리라는 지시를 받습니다. recorder는 각 Check의 종료 코드를 담은 [Check record](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)를 남기고, pull request에서 돌 수 있는 workflow가 없으면 verify가 그것으로 판정합니다([코드 Stage가 Check를 돌린다](./ticket-to-merge.md#the-code-stages-run-the-checks)). 그리고 conflict Stage는 type checker와 해결한 파일에 닿는 테스트를 돌리라는 지시를 받습니다. 다른 하나는 pull request의 CI가 실패했을 때, 파이프라인이 branch와 base branch의 merge-base에서 이 명령을 직접 돌려 branch가 물려받은 실패인지 들여온 실패인지 가리는 것입니다([base branch도 함께 실패할 때](./ticket-to-merge.md#a-failure-the-base-branch-shares)). 그러니 CI가 돌리는 명령과 같은 것을 적어 두세요. merge를 막는 것은 Target이 설정해 둔 pull request의 [CI](#ci)입니다.

이 필드가 없으면 `package.json`에 `test`, `typecheck` 스크립트 중 정의된 것을 보고 `npm test`와 `npm run typecheck`를 추론합니다. 둘 다 없으면 Run은 이렇게 시작을 거절합니다.

```text
No check commands are configured and none could be inferred from package.json. The stage prompts name them, and a red CI is graded with them at the branch's merge-base with the base branch. Add them to `checks` in ticket-runner.json, add `test` and `typecheck` scripts to package.json, or write `"checks": []` in ticket-runner.json to run with no check command.
```

Check 명령이 없는 Target은 `"checks": []`를 적습니다. 그러면 Run은 경고와 함께 시작하고, Stage 프롬프트는 아무 명령도 이름 대지 않고, 어느 Stage도 recorder를 받지 않으며, CI가 실패하면 merge-base에서 아무것도 돌리지 않고 branch에 물립니다.

`checkTimeoutMinutes`는 merge-base에서 돌리는 모든 명령과 recorder가 돌리는 각 Check에 하나로 적용되는 한도이고, 명령마다 이 시간을 통째로 받습니다. 한도에서 kill된 명령은 base branch가 실패한 명령으로 치고, recorder가 한도에서 죽인 Check는 실패로 기록됩니다. 모든 Stage는 Check 명령 수에 이 한도를 곱한 것보다 큰 Bash 상한으로 돌아, Bash 호출 한 번으로 recorder를 거쳐 모든 Check를 돌릴 수 있습니다. Host의 환경 변수나 Target의 설정이 이미 더 큰 상한을 정했으면 그 값을 씁니다.

## `merge` {#merge}

- `merge`: 불리언

기본값인 `true`이면 Run은 CI가 초록인 Ticket마다 squash-merge합니다. 사람이 모든 pull request를 리뷰하고 merge하는 Target은 `false`로 두세요. GitHub에서 승인을 필수로 걸어도 같은 효과는 나지 않습니다. 파이프라인은 여러분의 계정으로 움직이고, 이 계정은 자기 pull request를 승인할 수 없으니 여러분이 직접 하는 merge까지 막힙니다.

`false`이면 CI가 초록인 Ticket은 merge되지 않고 [Hand-off됩니다](./stopping-and-resuming.md#when-nothing-failed). pull request는 Run이 게시한 제목과 본문 그대로 리뷰를 기다리는 ready 상태로 남고, verify가 확인하지 못한 기준이 있으면 Hand-off 코멘트에 근거와 함께 적힙니다. 그런 기준이 없으면 코멘트를 달지 않습니다. 이렇게 Ticket을 넘긴 Run은 종료 코드 `1`로 끝납니다.

이때 파이프라인이 직접 merge하면서 보장하던 두 가지가 Target에 달리게 됩니다.

- **CI가 판정한 그대로 merge되는 것은 Target이 merge 전에 branch를 최신 상태로 맞추도록 요구할 때뿐입니다.** branch protection rule이나 ruleset에서 설정합니다. Run은 merge 없이 [Landing](./ticket-to-merge.md#the-landing)을 나오므로, 뒤이은 Ticket들은 아직 merge되지 않은 Ticket이 빠진 base branch 위로 rebase되며, merge는 어떤 순서로 해도 됩니다([ADR-0005](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0005-landing-is-a-serialized-section.md)).
- **merge 메시지는 파이프라인이 조립하는 [squash commit](./ticket-to-merge.md#squash-merge-and-its-commit)이 아니라 Target의 기본값입니다.** 그 기본값이 pull request 본문이라면, 클라우드 Host가 본문에 붙이는 "Generated by Claude Code" 줄도 base branch에 들어갑니다([ADR-0008](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0008-a-cloud-host-is-a-claude-code-cloud-session.md)).

## `stages` {#stages}

- `stages`: 객체

Stage 하나는 `claude -p` 세션 하나입니다. `stages`는 Stage마다 객체를 받고, 안의 키는 모두 선택입니다.

| Stage | 하는 일 | `maxMinutes` |
|---|---|---|
| `implement` | Ticket에 `/mattpocock-skills:implement`를 돌림 | `60` |
| `verify` | Acceptance Criteria가 충족되지 않았음을 증명하려 하고, 판정을 돌려줌 | `30` |
| `fix` | fix 기회를 쓰게 만든 실패 하나를 고침 | `40` |
| `conflict` | rebase가 멈춘 자리에서 충돌을 해결함 | `30` |
| `pr` | Hand-off 뒤에 commit이 생긴 채 되돌아온 Ticket의 pull request 제목, 본문, problem, solution을 고쳐 씀 | `20` |

| 키 | 타입 | 기본값 | 넘기는 방식 |
|---|---|---|---|
| `model` | 문자열. `sonnet`처럼 `claude --model`이 받는 값이면 무엇이든 | `"opus"` | `--model` |
| `effort` | `"low"`, `"medium"`, `"high"`, `"xhigh"`, `"max"` | `"high"` | `--effort` |
| `maxMinutes` | 0보다 큰 수 | 위의 Stage별 값 | 세션을 kill하는 wall-clock 한도. Stage의 유일한 한도 |
| `extraPrompt` | 문자열 | `""` | Stage 프롬프트의 마지막 섹션으로 덧붙임 |

`pr` Stage는 Hand-off 뒤에 어떤 Stage도 설명하지 않은 commit이 생긴 채 되돌아온 Ticket에서만 돕니다([pr Stage](./ticket-to-merge.md#the-pr-stage)). 그 밖의 pull request는 implement와 fix Stage가 글을 씁니다.

모델과 effort는 언제나 넘기므로, 머신에 있는 `claude`의 기본값은 쓰이지 않습니다. `opus`는 그 머신의 `claude`가 아는 가장 새로운 Opus를 가리키는 별칭이라, `claude`를 업데이트하면 Stage도 새 Opus로 옮겨 갑니다. 한 모델에 머물려면 `claude-opus-5-6`처럼 이름을 모두 적으세요. 실제로 어떤 모델이 실행됐는지는 transcript의 `init` 이벤트에 있습니다. 시간을 다 쓴 Stage가 Ticket에 무엇을 치르게 하는지는 [Ticket 하나가 merge되기까지](./ticket-to-merge.md)에 있습니다.

## `permissionMode` {#permissionmode}

- `permissionMode`: `"auto"`, `"acceptEdits"`, `"bypassPermissions"`

모든 Stage에 `--permission-mode`로 넘깁니다. 모든 Stage는 `--permission-prompts none`으로도 실행됩니다. 지켜보는 사람이 없으니, 물어봐야 할 일은 묻는 대신 거부됩니다.

## CI {#ci}

- `ciTimeoutMinutes`: 0보다 큰 수
- `ciGraceMinutes`: 0 이상인 수

Landing이 pull request를 연 뒤, Run은 최대 `ciTimeoutMinutes` 동안 check를 기다립니다. 시간 안에 끝나지 않는 CI는 fix 기회를 쓰지 않는 Hand-off입니다.

기다림이 끝났을 때 check가 하나도 없는 pull request는 merge하고, ci 줄에 `⚠️ no checks`를 남깁니다. 파이프라인은 branch에서 Check를 돌리지 않으므로, 이런 pull request는 아무것도 돌려 보지 않은 코드를 merge합니다. CI가 도는지는 Target이 아니라 pull request마다 다른 사실이기 때문입니다. `paths` 필터가 있는 워크플로는 코드 변경에서는 돌고 문서만 바꾼 변경은 건너뛰는데, 그런 변경은 merge만 하면 됩니다. merge마다 CI가 꼭 필요한 Target은 GitHub에서 그렇게 설정합니다([아래](#requiring-ci-before-a-merge)).

`ciGraceMinutes`는 GitHub가 check run을 등록하기 전의 틈을 메웁니다. 이 틈이 3분을 넘긴 적도 있습니다. 이 시간이 지나기 전까지는 check가 아직 없는 pull request를 "없음"이 아니라 대기 중으로 봅니다. `ciTimeoutMinutes`보다 길어지지는 않습니다. Actions가 늦게 등록되는 Target이라면 늘리세요. `0`이면 늦게 등록되는 check run을 기다리지 않고 pull request를 merge합니다.

pull request의 branch에 있는 워크플로 파일과, 어떤 워크플로가 꺼져 있고 Actions가 켜져 있는지에 대해 GitHub가 알려 주는 상태를 읽어 그 pull request에서 돌 수 있는 워크플로가 없으면 `ciGraceMinutes`를 건너뜁니다. 그래서 CI가 없는 Target은 따로 설정할 것이 없습니다. 첫 확인에서 check가 없는 pull request는 곧바로 merge하고 `⚠️ no workflow runs` 줄을 남깁니다. 어떤 워크플로를 돌 수 없다고 보는지, GitHub가 상태를 알려 주지 않으면 어떻게 되는지는 [Ticket에서 merge까지](./ticket-to-merge.md#ci-wait-and-grace-period)에 있습니다.

### merge 전에 CI 요구하기 {#requiring-ci-before-a-merge}

merge마다 CI나 외부 앱이 보고하는 status가 꼭 필요한 Target은 base branch에 required status check를 설정합니다. 그러면 GitHub가 그 check 없이는 merge를 거절하고, Ticket은 검사 없이 merge되는 대신 `merge`에서 Hand-off됩니다. 이 규칙은 Run이 merge할 때 쓰는 계정, 곧 여러분의 계정에도 걸려야 합니다. 그 계정에 bypass를 주지 않은 ruleset을 쓰거나, branch protection에서 "Do not allow bypassing the above settings"를 켜세요. branch protection은 기본적으로 admin이 required check를 건너뛰고 merge하게 둡니다.

이때 `paths` 필터가 있는 워크플로는 필터를 워크플로의 job 안으로 옮깁니다. 건너뛸 변경이면 job을 일찍 끝내는 step 같은 식입니다. 필터 때문에 워크플로가 건너뛰어지면 GitHub는 required check를 영원히 대기 중으로 두어, pull request가 끝내 merge되지 않습니다.

## `keepTranscripts` {#keeptranscripts}

- `keepTranscripts`: boolean

Hand-off된 Ticket의 transcript를 Target의 remote, 곧 `ticket-runner/state` branch에 남길지 정합니다. remote에 남기면 Host가 사라진 뒤에도 사람이 읽을 수 있습니다([무엇이 어디에 남나](./stopping-and-resuming.md#what-stays-where)). transcript에는 Stage가 읽은 것과 도구가 출력한 것이 글자 그대로 담기니, 일부러 저장소 밖에 둔 파일이나 명령이 출력한 토큰처럼 Host가 볼 수 있던 것은 무엇이든 들어갈 수 있습니다.

| 설정 | Hand-off된 Ticket의 transcript |
|---|---|
| 지정 안 함, 비공개 Target | remote에 남김 |
| 지정 안 함, 공개 Target | Host에 남김 |
| `true` | 공개 Target이어도 remote에 남김 |
| `false` | 비공개 Target이어도 Host에 남김 |

지정하지 않으면 Run이 시작할 때 Target의 공개 여부를 한 번 읽고, `internal` 저장소는 비공개로 봅니다. 공개 여부를 읽지 못한 Target은 공개로 보고, Run이 그렇다고 한 줄로 알립니다. Host에 남길 때 워크스테이션에서는 `.ticket-runner/runs/<runId>/<n>/`에 남고, 클라우드 Host에서는 VM과 함께 사라집니다.

공개 Target에서는 push한 commit이 branch가 옮겨 간 뒤에도 SHA로 닿을 수 있고, GitHub의 공개 이벤트 피드는 push마다 그 SHA를 보여 줍니다. 그래서 state branch와, state branch가 더는 가리키지 않는 commit에는 Target이 공개되기 전에 남긴 transcript가 있을 수 있습니다. 이를 지워 주는 것은 없습니다.

## `labels` {#labels}

- `labels`: 문자열 객체

Target이 이미 다른 라벨 이름을 쓰고 있다면 triage 어휘의 이름을 바꾸세요. 준 키만 바뀝니다.

| 키 | 기본값 |
|---|---|
| `needsTriage` | `needs-triage` |
| `needsInfo` | `needs-info` |
| `readyForAgent` | `ready-for-agent` |
| `readyForHuman` | `ready-for-human` |
| `wontfix` | `wontfix` |
| `inProgress` | `in-progress` |

`init`은 이 이름으로 라벨을 만들고, 하나라도 없는 Target은 Run이 거절합니다. 각 라벨이 파이프라인에 어떤 뜻인지는 [일 계획하기](./planning.md#labels)에 있습니다.

## 관련 페이지 {#related-pages}

- [실행하기](./running.md): `--lanes`, 그리고 이 파일을 읽는 Run
- [Ticket 하나가 merge되기까지](./ticket-to-merge.md): 각 Stage와 게이트가 Ticket의 생명 주기 어디에 있는지, Check는 어디서 도는지
- [일 계획하기](./planning.md): 라벨과 그 뜻
- [설치와 제거](./installation.md): `init`이 빈 파일을 만들고, `remove`가 맨 마지막에 지움

## 참고 자료 {#references}

- [`src/config.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/config.ts), [`src/transcript-home.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/transcript-home.ts), [`src/ports/agent-runner.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/ports/agent-runner.ts), [`src/startup.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/startup.ts), [`src/base-branch.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/base-branch.ts)
- [`src/orchestrator.ts` · `requireGreenCi`, `handOff`](https://github.com/jjongs2/ticket-runner/blob/main/src/orchestrator.ts), [`src/failing-base.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/failing-base.ts), [`src/check-record.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/check-record.ts), [`src/adapters/check-recorder.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/check-recorder.ts), [`src/prompts.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/prompts.ts), [`src/adapters/claude-agent-runner.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/claude-agent-runner.ts), [`src/adapters/gh-tracker.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/gh-tracker.ts), [`src/adapters/git-workspace.ts` · `runCheck`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/git-workspace.ts)
- [ADR-0002](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0002-claude-p-child-process-per-stage.md), [ADR-0004](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0004-resume-state-lives-on-the-targets-remote.md), [ADR-0005](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0005-landing-is-a-serialized-section.md), [ADR-0007](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0007-a-version-is-cut-by-a-human-and-installs-follow-tags.md), [ADR-0008](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0008-a-cloud-host-is-a-claude-code-cloud-session.md)
