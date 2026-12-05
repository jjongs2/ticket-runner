---
title: 내부 구조
description: 세 port와 그 adapter, src/ 모듈 구성, 버전을 찍는 방식, ADR 요약, 그리고 checkout에서 파이프라인을 돌리는 방법
---

# 내부 구조

파이프라인이 바깥에서 건드리는 것은 셋입니다. GitHub, Claude, git. 셋 모두 orchestrator가 의존하는 인터페이스인 port를 거쳐서 닿습니다. 덕분에 무인으로 도는 흐름 전체를 메모리 안에서 테스트할 수 있습니다. 요금제 한도를 쓰지도, GitHub에 무언가를 쓰지도 않고요. port 뒤의 adapter는 얇게 유지합니다. 인자를 만들고 출력을 해석할 뿐이고, 판단은 그 위의 모듈이 맡습니다.

이 페이지는 파이프라인이 안에서 어떻게 도는지 궁금한 분을 위한 것이고, 이름을 대는 모듈마다 링크를 겁니다. 파이프라인을 쓰기만 하려면 [설치와 제거](./installation.md)부터 보세요.

## 한눈에 보기 {#at-a-glance}

| port | 격리하는 부수 효과 | adapter · 테스트용 fake |
|---|---|---|
| `Tracker` | GitHub: 이슈, 라벨, 코멘트, pull request, CI, merge | `GhTracker` · `FakeTracker` |
| `AgentRunner` | Claude: Stage 세션 하나 | `ClaudeAgentRunner` · `FakeAgentRunner` |
| `Workspace` | git: worktree, merge-base에서의 Check, rebase, push, state와 Run lock | `GitWorkspace` · `FakeWorkspace` |

```mermaid
flowchart LR
    subgraph Entry["진입점"]
        CLI["cli.ts"] --> START["start.ts: 준비 상태, lock, 요약"]
    end
    subgraph Core["Run과 Ticket 로직"]
        RUN["run.ts: Lane, sweep, Frontier"] --> ORCH["orchestrator.ts: Ticket 하나"]
    end
    subgraph Ports
        T["Tracker"]
        A["AgentRunner"]
        W["Workspace"]
    end
    START --> RUN
    ORCH --> T
    ORCH --> A
    ORCH --> W
    T -.-> GH["GhTracker → gh api → GitHub"]
    A -.-> CL["ClaudeAgentRunner → claude -p"]
    W -.-> GIT["GitWorkspace → git, origin"]
```
<!-- Sources: src/cli.ts, src/start.ts, src/run.ts, src/orchestrator.ts, src/ports/tracker.ts, src/ports/agent-runner.ts, src/ports/workspace.ts -->

adapter를 만드는 곳은 CLI 하나뿐입니다. `start.ts`부터 아래는 모두 인터페이스로 받습니다.

## adapter {#the-adapters}

### `GhTracker` {#ghtracker}

[`GhTracker`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/gh-tracker.ts)는 GitHub 호출을 전부 `gh api`로 합니다.

- 클라우드 Host가 GraphQL을 아예 막으니, 모든 Host에서 REST를 씁니다.
- 예외는 pull request를 draft로 넣고 빼는 일 하나입니다. REST로는 할 수 없어서, 워크스테이션은 GraphQL mutation을, 클라우드 Host는 프록시의 `/pulls/{n}/ccr/convert_to_draft`와 `/ready_for_review` 경로를 씁니다.
- CI는 15초마다 확인합니다.

### `ClaudeAgentRunner` {#claudeagentrunner}

[`ClaudeAgentRunner`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/claude-agent-runner.ts)는 Stage 하나를 자식 프로세스 하나로 실행합니다. `--json-schema`는 답할 스키마가 있는 Stage에만 붙습니다.

```text
claude --print --output-format stream-json --verbose \
  --permission-prompts none --permission-mode … \
  --strict-mcp-config \
  --setting-sources project,local \
  --settings '{"claudeMdExcludes":["<home>/.claude/CLAUDE.md"]}' \
  --plugin-dir <installPath of mattpocock-skills> \
  --disallowedTools CronCreate CronDelete RemoteTrigger PushNotification ScheduleWakeup Workflow \
  --model … --effort … [--json-schema …] \
  < <prompt>
```

- `--print` 뒤에는 아무것도 오지 않습니다. prompt는 표준 입력으로 끝까지 쓴 뒤 닫고, `claude --print`는 거기서 prompt를 읽으며, 맨 앞의 `/plugin:skill`도 그대로 펼칩니다. 어느 인자도 prompt를 싣지 않으므로, prompt가 인용하는 Check 명령이나 Ticket URL, 지침을 겨냥한 `pkill -f`나 `pgrep -f`가 Host의 모든 Stage에 걸리지 않습니다.
- `--strict-mcp-config`로 세션에 MCP 서버를 하나도 주지 않습니다. Host 사용자 계정의 claude.ai connector도 빠집니다. `--disallowedTools`는 worktree와 세션 밖에서 일하는 도구를 막습니다.
- 세션은 Host 사용자 자신의 scope에서 아무것도 불러오지 않습니다. Target 자체의 설정, 스킬, hook, `CLAUDE.md`와 CLI에 내장된 플러그인은 그대로 불러옵니다.

  | 플래그 | 빼는 것 | 다시 불러오는 것 |
  |---|---|---|
  | `--setting-sources project,local` | Host 사용자의 설정과 hook, 응답 `language`, 스킬, `CLAUDE.md`, user scope에 설치된 모든 플러그인 | – |
  | `claudeMdExcludes`를 담은 `--settings` | Host 사용자의 `CLAUDE.md`. Target을 그 사람의 홈 아래에 checkout했다면, CLI가 위쪽 디렉터리의 `.claude/CLAUDE.md`로 여전히 읽어 들임 | config가 Check를 하나라도 지정하면 `env`에 Bash 상한. Target 자신의 설정이 그 위에 더 작은 값을 덮어쓰지 못하게 함 |
  | `--plugin-dir` | – | `mattpocock-skills`. Run이 lock을 잡기 전에 Host에서 `claude plugin list --json`이 알려 준 `installPath`에서 불러옴 |

  Claude Code를 user 설정으로 구성하는 Host, 예컨대 `apiKeyHelper`나 `env`의 provider 변수를 쓰는 Host는 그 구성을 Run의 환경 변수로 export해야 합니다. 그 설정은 어느 Stage도 읽지 않습니다.
- 자식의 환경을 이렇게 설정합니다.

  | 변수 | 값 | 이유 |
  |---|---|---|
  | `ANTHROPIC_API_KEY` | Run을 `--api-key`로 시작하지 않았으면 뺌 | `-p`에서는 키가 묻지도 않고 Claude 로그인보다 앞서니, 남은 키가 그대로 과금됨 |
  | `CLAUDE_CODE_PLUGIN_DIRS` | 뺌 | Claude Code 세션에서 시작한 Run은 user 설정의 `env`에서 이 변수를 물려받고, 그대로 두면 Host 사용자의 플러그인을 불러옴 |
  | `TICKET_RUNNER_STAGE` | Stage 이름 | Stage 표시. Stage 안에서는 CLI가 거절하게 함 |
  | `TICKET_RUNNER_SESSION` | Stage 세션마다 다른 UUID | [`maxMinutes`의 kill](#smaller-adapters)이 찾는 session 표시 |
  | `CLAUDE_CODE_DISABLE_AUTO_MEMORY` | `1` | Host 사용자의 memory는 Target이 아닌 그 사람의 프로젝트에 관한 것 |
  | `CLAUDE_CODE_SHELL` | `/bin/bash`, 있을 때만 | zsh는 아무것도 맞지 않는 glob 하나에 명령 전체를 멈춤 |
  | `BASH_MAX_TIMEOUT_MS` | Check 명령 수에 `checkTimeoutMinutes`를 곱하고 1분을 더한 값, config가 Check를 하나라도 지정할 때만. Host의 환경 변수나 Target의 설정이 이미 더 큰 상한을 정했으면 그 값 | CLI는 Bash 호출 한 번을 10분으로 묶는데, Bash 호출 한 번으로 recorder를 거쳐 모든 Check를 돌림. `BASH_DEFAULT_TIMEOUT_MS`는 그대로 두므로, 다른 명령이 멈추면 여전히 CLI 기본값에서 끝남 |
  `ANTHROPIC_AUTH_TOKEN`을 비롯한 다른 변수는 그대로 물려받습니다.
- Stage가 띄우는 프로세스는 모두 두 표시를 물려받습니다. Stage 표시는 실수를 막는 장치일 뿐 sandbox가 아닙니다. 변수를 지운 세션은 그대로 통과하고, 한 Target에 Run 둘이 붙지 못하게 하는 것은 Run lock의 몫입니다. session 표시를 따로 두는 것은 같은 Stage에 있는 두 Lane이 Stage 표시를 같이 쓰기 때문입니다.
- config가 Check를 하나라도 지정하면, 세션이 시작되기 전에 코드 Stage의 recorder를 Stage의 로그 디렉터리에 쓰고, 세션이 끝나면 recorder가 거기 남긴 [Check record](https://github.com/jjongs2/ticket-runner/blob/main/GLOSSARY.md)를 읽습니다. recorder는 지금의 Node, 패키지의 recorder 프로그램, Check들을 절대 경로와 값 그대로 적어 둔 shell script라서, 따로 설정할 변수가 없고 어느 디렉터리에서든 그대로 돌아갑니다. worktree에서 모든 Check를 순서대로 돌리고, `checkTimeoutMinutes`가 지나도 돌고 있는 Check는 그것이 띄운 것까지 모두 죽이며, record는 끝에 한 번만 쓰므로 중간에 끊긴 실행은 record를 남기지 않습니다. 같은 이름의 앞선 Stage가 디렉터리에 남긴 record는 먼저 지웁니다.
- Stage가 시작되는 순간부터 [Stage의 파일](./running.md#logs-and-transcripts)을 쓰고, 거기에 키 값은 절대 적지 않습니다. 명령 파일은 Hand-off 때 Target의 remote로 갈 수 있기 때문입니다([`keepTranscripts`](./configuration.md#keeptranscripts)).
- 세션의 `system/init` 이벤트에서 `apiKeySource`를 읽고, orchestrator가 이를 Run의 Stage가 과금되는 곳과 맞춰 봅니다.
- `maxMinutes`가 지나면 자식과 자식이 띄운 프로세스를 모두 죽이고, 실패를 `rate-limited`, `api-error`, `out-of-budget`, `timed-out`, `nonzero-exit`, `invalid-result`로 분류합니다. 성공한 세션은 앞의 셋 중 어느 것도 아니고, 셋은 실패한 세션에서 이렇게 읽습니다.

  | 실패 | 읽는 곳 |
  |---|---|
  | `out-of-budget` | `api_error_status: 400`이고 메시지가 `credit balance is too low`나 `workspace API usage limits`를 말함. 지출 한도 메시지도 usage limit이라는 말을 담지만, 이것은 예산으로 읽음 |
  | `rate-limited` | `api_error_status: 429`, 상태가 `rejected`인 `rate_limit_event`(경고만 하는 이벤트는 멈춤이 아님), 또는 result나 stderr의 `usage limit`, `session limit`, `rate limit`, `rate_limit`. 이 문구는 바뀐 적이 있어서 마지막에 읽음 |
  | `api-error` | `terminal_reason: "api_error"`이고 `api_error_status`가 5xx이거나 없음 |

### `GitWorkspace` {#gitworkspace}

[`GitWorkspace`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/git-workspace.ts)는 `.worktrees/` 아래의 worktree(Ticket의 것과, CI가 실패했을 때 merge-base에서 Check를 돌리는 detached worktree)를 맡고, 거기서 Check를 돌리고, rebase와 push를 하고, `ticket-runner/state`와 `ticket-runner/lock` branch를 관리합니다([Hand-off, 멈추고 이어 하기](./stopping-and-resuming.md)).

- git은 ref나 index lock이 잡혀 있으면 기다리지 않고 실패하므로, main checkout에서의 명령은 한 번에 하나씩 돌립니다. worktree 안의 명령은 병렬로 둡니다.
- state branch는 부모 없는 snapshot commit 하나로 다시 씁니다. git object와 임시 index만으로 만들기 때문에 main checkout의 tree는 건드리지 않습니다. 서명 없이, `--no-verify`와 읽어 온 tip에 대한 `--force-with-lease`로 push하고, 더 새 snapshot에 밀린 변경은 다시 얹습니다. 최대 세 번 시도합니다. 한 Run 안에서는 변경이 차례를 지키니, 두 Lane이 서로의 Ticket을 빠뜨린 snapshot을 올리는 일이 없습니다.
- lock은 compare-and-swap으로 잡습니다. 잡을 때도 풀 때도 읽어 온 tip 위에 commit하고, 그 tip에 lease를 걸어 push합니다.

```mermaid
sequenceDiagram
    autonumber
    participant A as Host A의 Run
    participant R as GitHub의 ticket-runner/lock
    participant B as Host B의 Run
    A->>R: tip T를 fetch ("free")
    B->>R: tip T를 fetch ("free")
    A->>R: T 위에 "held by A" push, T에 lease
    R-->>A: 받아들임
    B->>R: T 위에 "held by B" push, T에 lease
    R-->>B: 거절: tip이 더는 T가 아님
    B->>R: 다시 fetch
    R-->>B: 다른 Host의 A가 잡고 있음
    Note over B: Host A, 그 Run, 시작 시각을 알리고 2로 끝남
    A->>R: Lane이 다 돌아오면 그 위에 "free" push
```
<!-- Sources: src/adapters/git-workspace.ts, src/lock.ts, src/start.ts -->

### 작은 adapter들 {#smaller-adapters}

- [`check-recorder.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/check-recorder.ts)는 코드 Stage의 recorder가 돌리는 recorder 프로그램이고, [`bin/record-checks.js`](https://github.com/jjongs2/ticket-runner/blob/main/bin/record-checks.js)가 띄웁니다. Check를 돌리고, 그것이 출력한 것을 그대로 넘기며, Check record는 종료 코드로 씁니다. 그래서 출력을 감추거나 도중에 읽기를 그만두는 pipe가 있어도 record는 달라지지 않습니다.
- [`exec.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/exec.ts)는 시간 제한과 스트리밍 sink를 붙여 자식 프로세스를 띄웁니다. 명령이 스스로 124로 끝날 수도 있으니 `timedOut`을 따로 알려 줍니다.
- [`process-tree.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/process-tree.ts)는 시간 한도에 걸린 명령을 하위 프로세스 전부, 그리고 이들이 리더인 프로세스 그룹과 함께 죽입니다. 먼저 SIGTERM을 보내고, 5초 뒤에도 남은 것은 SIGKILL로 끝냅니다. 명령 자신의 그룹만 죽여서는 부족합니다. Stage는 Run의 그룹을 같이 쓰고([ADR-0006](#adr-0006)), Claude Code는 Bash 명령마다 세션을 따로 만듭니다. 셸이 이미 끝난 백그라운드 프로세스는 부모를 따라가도 Stage에 닿지 않으므로, Stage의 session 표시를 가진 프로세스도 모두 함께 죽입니다.
- [`repo-root.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/repo-root.ts)는 worktree 안에서 실행해도 main checkout을 찾습니다. 그래서 lock, `.worktrees/`, 로그가 clone마다 한 곳에 모입니다.
- [`version.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/version.ts)는 이 사본이 어느 [버전](#versions)인지 읽습니다.

## `src/` 모듈 구성 {#a-map-of-src}

테스트는 각 모듈 옆에 `*.test.ts`로 있습니다.

**진입점**

| 모듈 | 한 줄 |
|---|---|
| [`cli.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/cli.ts) | 버전을 읽고 `init`, `run`, `stop`, `remove`, `-v`로 나눔. adapter를 만듦 |
| [`command-line.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/command-line.ts) | 아무것도 보기 전에 인자를 해석함. 사용법 문구도 여기 있음 |
| [`stage-guard.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stage-guard.ts) | Stage의 셸 안에서는 모든 명령을 거절(Stage 표시) |
| [`start.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/start.ts) | 거절, Run lock, Stop 수신, 요약과 종료 코드 |
| [`startup.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/startup.ts) | 설정하거나 추론한 Check 명령이 없는 Run을 거절하고, `"checks": []`를 경고 |

**Run과 Ticket**

| 모듈 | 한 줄 |
|---|---|
| [`run.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run.ts) | Stranded Ticket, 그다음 Frontier로 Lane을 채움. Release나 Stop이면 claim을 멈춤 |
| [`orchestrator.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/orchestrator.ts) | Ticket 하나를 guard부터 merge, Hand-off, Release까지. fix 기회 포함 |
| [`frontier.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/frontier.ts) | 후보를 Frontier와 막힌 것으로 나눔 |
| [`guards.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/guards.ts) | 후보를 건너뛰는 이유: guard와 거절 |
| [`landing.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/landing.ts) | Landing: rebase부터 pull까지 한 번에 한 Lane, 도착 순서대로 |
| [`lifecycle.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/lifecycle.ts) | Ticket이 어디서 실패했는지, fix Stage가 고칠 수 있는 실패는 무엇인지 |
| [`failing-base.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/failing-base.ts) | CI가 실패하면 merge-base에서 Check를 Run마다 commit마다 한 번 돌리고, 그 Note를 한 번 올림 |
| [`workflows.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/workflows.ts) | pull request의 branch에 있는 워크플로 중 그 pull request에서 돌 수 있는 것이 있는지를 파일과 GitHub가 알려 주는 상태로 판단. CI 유예 시간을 정함 |
| [`base-branch.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/base-branch.ts) | Run마다 한 번 base branch를 정함 |
| [`branch.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/branch.ts) | `agent/<n>`, implement Stage의 slug로 이름 붙인 `agent/<n>-<slug>`, `.worktrees/ticket-<n>`, `.worktrees/base-<commit>` |
| [`stranded.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stranded.ts) | Stranded Ticket을 찾는 sweep |
| [`resume.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/resume.ts) | state file의 모양과 이름 |
| [`handoff.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/handoff.ts) | Ticket을 다시 가져갈 때 예전 hand-off 코멘트를 지난 일로 표시 |
| [`stop.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stop.ts) | `ticket-runner stop`, 그리고 Run 쪽에서 받는 SIGTERM |
| [`lock.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/lock.ts) | Run lock 파일의 내용, 잡은 쪽이 살아 있는지 |
| [`host.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/host.ts) | 워크스테이션인지 클라우드인지, 어느 것인지 |
| [`credential.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/credential.ts) | 요금제인지 API 키인지, Stage마다 보고해야 할 것, `--api-key`를 거절하는 경우 |

**Stage에 주는 것과 Stage가 답하는 것**

| 모듈 | 한 줄 |
|---|---|
| [`prompts.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/prompts.ts) | 각 Stage의 프롬프트. `/mattpocock-skills:<skill>`을 펼침 |
| [`self-hosting.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/self-hosting.ts) | Target이 파이프라인 자신의 저장소인지. Stage가 checkout에 대해 무엇을 듣는지 정함 |
| [`verdict.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/verdict.ts) | `ci` 상태가 있거나 없는 판정 스키마와 통과 여부 |
| [`check-record.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/check-record.ts) | Check record의 모양, recorder와 record가 놓이는 곳, Bash 상한, record가 인정되는 조건 |
| [`title.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/title.ts) | pull request 제목: Stage의 답, 그다음 commit, 그다음 Ticket |
| [`note-schema.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/note-schema.ts), [`notes.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/notes.ts) | Note: Stage가 적는 방식과 보내지는 곳 |
| [`acceptance-criteria.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/acceptance-criteria.ts), [`criteria.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/criteria.ts) | 기준의 모양과 verify가 판정하는 번호 매긴 목록, merge 뒤 `met`인 것에 체크 |
| [`progress.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/progress.ts) | Ticket마다 하나인 진행 상황 코멘트를 제자리에서 고침 |
| [`templates.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/templates.ts) | GitHub에 쓰는 모든 모양과 Run 요약. 원본은 `docs/templates/` |
| [`log-tail.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/log-tail.ts) | CI 발췌와 실패한 base branch의 Note가 함께 인용하는 로그 끝부분. 40줄, 4,000자 이내 |
| [`run-log.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run-log.ts) | `.ticket-runner/runs/<runId>/`와, Hand-off가 그중 무엇을 남기는지 |
| [`transcript-home.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/transcript-home.ts) | Run마다 한 번, Hand-off된 Ticket의 transcript를 remote에 올릴지 Host에 둘지 정함 |

**Target 준비**

| 모듈 | 한 줄 |
|---|---|
| [`init.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/init.ts) | `ticket-runner init`: 파일을 쓰고, GitHub를 설정하고, 나머지를 보고 |
| [`readiness.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/readiness.ts) | Target 준비 상태. `init`이 갖추고 `run`이 확인 |
| [`conventions.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/conventions.ts) | conventions 문서의 본문과 버전 표시 |
| [`operator-skill.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/operator-skill.ts) | `init`이 Target에 써 넣는 Operator의 스킬 |
| [`labels.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/labels.ts) | triage 라벨 여섯 개와 그 색 |
| [`config.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/config.ts) | `ticket-runner.json`: 스키마와 기본값 |
| [`remove.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/remove.ts) | `ticket-runner remove` |

**버전**

| 모듈 | 한 줄 |
|---|---|
| [`version-number.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-number.ts) | 번호 비교. 모든 버전 질문이 함께 씀 |
| [`staleness.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/staleness.ts) | 새 버전 안내 줄과 conventions 문서 경고 |
| [`version-pr.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-pr.ts) | 릴리스 PR이 지켜야 할 것, GitHub Release에 올릴 릴리스 노트 |
| [`version-span.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-span.ts) | 릴리스 PR 초안의 바탕: 지난 버전 이후 들어온 것, 그 일관성 점검, Spec 표 |

**테스트 전용**: [`testing/`](https://github.com/jjongs2/ticket-runner/blob/main/src/testing/fakes.ts)에는 테스트가 orchestrator에 닿을 때 거치는 세 port의 메모리 fake가 있습니다. 층마다 어떻게 테스트하는지는 [`docs/contributing/code.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/contributing/code.md#code)에 있습니다.

## 버전 {#versions}

버전은 `main`이 `v<x.y.z>` tag로 달고, npm에 올리고, GitHub Release로 공개하는 번호입니다. 설치된 사본이 이 번호를 알려 줍니다. 머신에는 `main`이 아니라 버전을 설치하니, `0.5.2`라고 말하는 두 머신은 같은 코드를 돌립니다. 마지막 버전 뒤에 merge된 commit을 돌리려고 clone을 전역으로 설치했을 때만 예외로, 이 사본은 [개발 checkout](#the-stamp)처럼 번호 옆에 그 commit을 알려 줍니다([ADR-0007](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0007-a-version-is-cut-by-a-human-and-installs-follow-tags.md)).

버전은 사람이 릴리스 PR을 merge해서 끊고, 그 pull request의 초안은 [`/release-pr`](https://github.com/jjongs2/ticket-runner/blob/main/.claude/skills/release-pr/SKILL.md)이 만듭니다. 단계와 거기 붙는 검사는 [`docs/contributing/versions.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/contributing/versions.md#versions)에 있습니다. 이 pull request가 번호를 올리고 릴리스 노트를 싣습니다. 스킬을 돌리는 agent가 `docs/contributing/versions.md`의 규칙대로 번호를 제안하고 노트 초안을 쓰지만, 결정은 사람의 리뷰와 merge입니다. 언제 버전을 끊을지는 Planning의 결정이고, 무엇이 merge됐는지를 보고 짐작할 일이 아니기 때문입니다.

릴리스 노트에는 지난 버전 이후 무엇이 바뀌었는지를 pull request별로 늘어놓지 않고 읽는 사람에게 맞게 묶어 적고, 업그레이드한 뒤 Target이나 그 사람이 해야 할 일을 적습니다. 노트는 `CHANGELOG.md`에 버전마다 섹션 하나로 남고, 그 버전의 GitHub Release 본문으로 공개됩니다.

### 찍히는 번호 {#the-stamp}

버전은 CLI에서 한 번 정해서 아래로 넘깁니다. 그래서 한 Run이 찍는 번호는 모두 같은 문자열입니다.

| `-v` 출력 | 언제 |
|---|---|
| `0.5.2` | npm에서 설치한 사본. 번호가 전부 |
| `0.5.2+331d79c` | 깨끗한 개발 checkout |
| `0.5.2+331d79c.dirty` | commit하지 않은 변경이 있는 개발 checkout |
| `unknown` | 읽을 수 있는 `package.json`이 없음 |

개발 checkout이 commit을 덧붙이는 것은 두 버전 사이에서는 번호만으로 아무것도 알 수 없기 때문입니다.

같은 문자열이 찍히는 곳:

| 어디 | 왜 |
|---|---|
| Run의 첫 줄, Run 요약의 머리, `init` 보고의 첫 줄 | 어떤 파이프라인이 돌았는지 터미널과, 요약 전에 kill된 Run의 로그가 말하도록 |
| 진행 상황 코멘트의 Run별 섹션 | 누가 썼는지 보드가 말하도록 |
| 각 state file의 `version` | 읽지 못하는 파일도 누가 썼는지 알 수 있도록 |
| Run 디렉터리의 `version.txt` | transcript가 그걸 쓴 파이프라인 곁에 있도록 |
| conventions 문서의 첫 줄(번호만) | `init`과 Run이 어느 쪽이 뒤처졌는지 알 수 있도록 |
| 설치본이 모르는 설정 키를 거절하는 문구 | 낡은 설치본과 잘못된 설정을 구별할 수 있도록 |

conventions 문서에 찍힌 번호는 Host의 자체 설정이 아무 버전도 설치하지 않은 cloud Host에 Operator가 설치하는 버전이기도 합니다. 자체 설정이 버전을 설치한 Host는 찍힌 번호와 상관없이 그 버전을 돌립니다.

### 새 버전 확인 {#the-newer-version-check}

Run과 `init`은 파이프라인 자신의 저장소에서 공개된 가장 높은 버전을 찾아봅니다. 저장소는 `package.json`의 `repository` 필드에서 읽으니, fork는 자기 자신을 묻습니다. 조회는 tag가 아니라 GitHub Release를 읽되 draft와 prerelease는 뺍니다. tag 워크플로는 npm에 버전이 올라간 뒤에야 Release를 만드니, Release가 있는 버전은 업그레이드로 설치할 수 있습니다. 번호만 비교하므로, 최신 버전보다 앞선 commit을 돌리는 checkout도 낡은 것으로 보지 않습니다.

무엇을 출력하는지는 [설치](./installation.md#install)에 있습니다.

## ADR 요약 {#the-adrs-in-brief}

전문은 [`docs/adr/`](https://github.com/jjongs2/ticket-runner/tree/main/docs/adr)에 있습니다. 여러 ADR에 개정 내용이 붙어 있고, 아래는 지금 기준의 정리입니다.

### [ADR-0001: Humans plan, the pipeline executes](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0001-humans-plan-the-pipeline-executes.md) {#adr-0001}

- **결정**: 사람이 계획하고, 무인으로 도는 것은 실행뿐입니다.
- **이유**: grilling 질문에 잘못 답하면, 걸러 줄 게이트 없이 Spec, Ticket, merge된 코드로 굳어 버립니다.
- **비용**: Planning의 품질은 사람 몫입니다. 파이프라인은 알려진 결함만 막습니다.

### [ADR-0002: One `claude -p` child process per Stage](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0002-claude-p-child-process-per-stage.md) {#adr-0002}

- **결정**: Stage마다 `claude -p` 자식 프로세스를 하나씩 둡니다.
- **이유**: 사용자 호출 전용 `/plugin:skill`을 펼쳐 주는 건 헤드리스 모드뿐입니다. 프로세스로 나누면 Stage별 한도, `--json-schema`, 다시 돌려 볼 명령줄도 얻습니다.
- **비용**: Stage마다 1–2초의 시작 비용이 듭니다. 공유하는 문맥이 없으니 Stage마다 Ticket과 branch를 읽습니다.
- **개정**: Stage는 `maxMinutes` 하나로만 묶이고, 턴 수에는 상한이 없습니다. 턴은 짧든 길든 API 요청 하나라서, 턴 수 상한은 분 한도가 한참 남은 Stage를 멈춘 적밖에 없고, 같은 폭주 Stage는 wall-clock 한도가 묶어 둡니다. 진행 상황 코멘트는 턴 수 대신 Stage마다 context를 보여 줍니다. 짧은 턴을 되풀이하는 Stage는 이제 wall-clock 한도까지 돕니다.

### [ADR-0003: Trust only GitHub-native issue relations](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0003-github-native-relations-only.md) {#adr-0003}

- **결정**: GitHub 네이티브 blocker와 sub-issue만 인정합니다.
- **이유**: 진실의 원천이 둘이면, 낡은 본문이 몰래 일을 막거나 풀 수 있습니다.
- **비용**: 사람이 네이티브 연결을 만들어야 합니다. 본문에만 적힌 blocker는 경고와 함께 건너뜁니다.

### [ADR-0004: Resume state lives on the Target's remote, not in a tracker comment](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0004-resume-state-lives-on-the-targets-remote.md) {#adr-0004}

- **결정**: 이어받기 상태는 보드 밖의 state file로 두고, 지금은 Target의 remote에 있습니다. Hand-off도 이를 남기고, transcript도 그 옆에 남깁니다. 다만 [`keepTranscripts`](./configuration.md#keeptranscripts)가 Host에 두게 하면 그러지 않고, 공개 Target은 기본이 그렇습니다.
- **이유**: 보드는 사람을 위한 곳입니다. 클라우드 Host는 버려지니 상태가 Host보다 오래 살아야 합니다. 라벨 한 번 바꿔서 이어받을 수 있어야 합니다. 공개 Target에 push한 transcript는 되돌릴 수 없고, 이는 Host가 사라질 수 있다는 점보다 무겁습니다.
- **비용**: 예전 로컬 state는 옮겨 주지 않습니다. state branch는 `Workspace`를 거칩니다. 공개 Target의 클라우드 Host Hand-off는 Operator 말고는 transcript를 남기지 않습니다. hand-off 코멘트 없이 Hand-off된 Ticket은 되찾아 올 때 사람이 읽은 진행 상황 코멘트에서 이어 갑니다.
- **개정**: Ticket의 마지막 hand-off 코멘트 뒤에 올라온 코멘트가 더한 기준을 충족하지 못했다는 판정은 fix 기회를 쓰지 않는 fix Stage를 보냅니다. Ticket을 돌려받을 때마다 한 번입니다. 돌려받은 뒤 첫 verify는 어떤 Stage도 손대지 않은 기준을 채점하기 때문입니다. 그래도 verify가 먼저 돕니다. 사람이 이미 그 기준을 구현했을 수 있기 때문입니다. state file은 이 fix를 썼다고 기록해서 Release가 두 번 사지 않게 합니다. fix 기회를 기록하듯 Ticket이 받은 fix를 기록할 뿐, 누가 Ticket을 쥐었는지는 여전히 보드가 말합니다. 비용은 돌려받을 때마다 fix Stage가 많아야 하나 더 드는 것입니다.
- **개정**: Hand-off는 branch의 head를 state file에 기록합니다. 아직 어떤 pr Stage도 답하지 않은 head가 이미 있으면 그것을 둡니다. Ticket을 돌려받은 Run은 어떤 Stage도 돌리기 전에 이를 비교합니다. 사람이 head를 움직였으면 pr Stage를 돌려야 하고, 이 Stage는 verify를 통과한 뒤 Landing에 들어가기 전에 제목, 본문, problem, solution을 고쳐 씁니다. 사람의 commit에 답한 Stage가 없고, 게시할 때마다 state file로 pull request를 다시 쓰기 때문입니다. head는 누가 Ticket을 쥐었는지가 아니라 branch가 어디 있었는지를 말하니 위에서 거절한 Hand-off 표시가 아니고, Hand-off 뒤 더해진 기준의 규칙은 이것을 쓰지 않습니다. 기록된 본문과 그 head 이후의 commit에서 시작해 Stage가 글을 고쳐 쓰는 것은, commit 제목을 덧붙이면 본문의 형식 밖에 놓이고, 앞선 세션은 그것을 돌린 Host에만 있으며 그 commit을 본 적도 없기 때문입니다. 비용은 돌려받을 때마다 Stage가 많아야 하나 더 드는 것입니다.

### [ADR-0005: Landing is a serialized section, not a merge queue](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0005-landing-is-a-serialized-section.md) {#adr-0005}

- **결정**: Landing은 merge queue가 아니라, 한 번에 Lane 하나만 들어가는 구간입니다.
- **이유**: CI를 두 번 치르지 않고도 CI가 판정한 그대로 merge됩니다. GitHub merge queue는 저장소 설정 하나를 Target 준비 상태의 일부로 만들었을 것입니다.
- **비용**: 느린 CI나 conflict Stage 하나가 다른 모든 Lane의 Landing을 붙잡습니다.
- **개정**: [사람이 직접 merge하는](./configuration.md#merge) Target은 CI가 초록인 Ticket을 Hand-off하고, merge 없이 Landing을 나옵니다. 사람이 merge할 때까지 Landing을 붙잡고 있으면 모든 Lane이 몇 시간씩 멈추기 때문입니다. 거기서는 Target이 merge 전에 branch를 최신 상태로 맞추도록 요구할 때만 CI가 판정한 그대로 merge됩니다. 나중에 파이프라인은 Ticket의 branch에서 Check를 돌리지 않게 되어, 흐름은 verify, rebase, pull request, CI, merge가 되었습니다. 코드 Stage가 이미 전체 테스트를 돌리고 Target의 CI가 같은 명령을 돌리기 때문이고, 그 대가로 CI가 없는 Target은 이제 아무것도 돌려 보지 않은 코드를 merge합니다.
- **개정**: config가 Check를 하나라도 지정하면 코드 Stage마다 recorder를 줍니다. recorder는 모든 Check를 돌리고, [`checkTimeoutMinutes`](./configuration.md#checks)가 지나도 돌고 있는 Check를 죽이며, 출력을 무엇으로 pipe했든 각 종료 코드와 앞뒤의 tree를 담은 Check record를 남깁니다. 모든 Stage는 Check들의 제한 시간을 합친 것보다 큰 Bash 상한으로 돕니다. verify 전에, 파이프라인은 CI 대기와 같은 방식으로 pull request에서 workflow가 돌 수 있는지 판단합니다. 돌 수 있는 workflow가 없으면 verify에게 `ci` 상태를 주지 않고, record가 branch 끝에 대해 유효하면 그것을 넘깁니다. verify는 몇몇 명령이 통과하기만을 요구하는 기준을 그 record로 판정하고, record에 없는 명령은 직접 돌립니다. 파이프라인이 Check를 직접 돌리지 않고 기록만 하는 것은 merge의 관문이 Target 주인의 몫이고 코드 Stage가 어차피 Check를 돌리기 때문이며, record는 verify가 전체 테스트를 한 번 더 돌리지 않게 해 줍니다. hook은 CLI 내부의 도구 결과에 기대야 하고, transcript는 pipe 뒤에 종료 코드를 감춥니다. 기준을 record에 맞춰 보는 것이 파이프라인이 아니라 verify인 까닭은 Check와 CI가 같은 명령을 돌린다는 보장이 없기 때문입니다. 남은 위험: record는 rebase 전의 tree를 다루고, Stage가 쓸 수 있는 곳에 있으므로, CI가 없는 Target은 여전히 아무것도 돌려 보지 않은 코드를 merge합니다.

### [ADR-0006: Stop is a signal, and Ctrl+C stays a kill](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0006-stop-is-a-signal-and-ctrl-c-is-a-kill.md) {#adr-0006}

- **결정**: Stop은 SIGTERM뿐이고, Run이 도는 Host에서만 보낼 수 있습니다. Ctrl+C는 kill로 둡니다.
- **이유**: 신호는 바로 닿고 치울 것을 남기지 않습니다. Stage는 Run의 프로세스 그룹을 같이 쓰니 Ctrl+C는 모든 `claude` 세션에도 닿고, 이를 부드럽게 만들려면 Stage를 별도 그룹으로 떼어 내야 합니다.
- **비용**: Stop은 되돌릴 수 없고, 다른 Host의 Run은 여기서 멈출 수 없습니다.

### [ADR-0007: A version is cut by a human, and installs follow tags](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0007-a-version-is-cut-by-a-human-and-installs-follow-tags.md) {#adr-0007}

- **결정**: 버전은 사람이 릴리스 PR을 merge해서 끊고, tag 워크플로가 npm에 올리며, 설치는 npm에서 합니다. 릴리스 전 commit은 전역으로 설치한 clone으로 돌리며, 이 clone은 commit을 알려 줍니다. GitHub에서는 설치하지 않습니다.
- **이유**: 언제 끊을지는 Planning의 결정입니다. 같은 번호의 두 머신이 같은 코드를 돌려야 번호가 쓸모 있는 표시가 되는데, GitHub에서 설치한 사본은 그 버전에 없는 코드에 공개된 번호를 붙입니다. 게다가 npm 12는 그런 설치를 거절합니다.
- **비용**: 릴리스 노트는 에이전트의 도움을 받아 손으로 씁니다.
- **개정**: 위키는 버전을 끊을 때 그 tag에서 빌드해 배포하고, 이 저장소로 가는 링크도 그 tag에 고정하니, 사이트는 npm이 설치하는 것을 설명합니다. 수동 실행은 가장 최근 tag를 다시 배포하고, `main`은 배포하지 않습니다. 개발용 branch는 닫는 키워드가 기본 branch로 가는 pull request에서만 듣기 때문에, `main` 미리보기는 모든 경로를 두 벌로 만들기 때문에, push마다 다시 배포하는 방식은 merge마다 빌드와 배포를 한 번씩 치르기 때문에 채택하지 않았습니다. 위키 수정은 다음 버전을 기다리거나, 모든 Target에 `init`을 치르게 하는 패치를 기다리고, 실패한 배포는 사람이 고칩니다.

### [ADR-0008: A cloud Host is a Claude Code cloud session, and the Run lock lives on GitHub](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0008-a-cloud-host-is-a-claude-code-cloud-session.md) {#adr-0008}

- **결정**: 클라우드 Host는 Operator가 있는 Claude Code 클라우드 세션이고, Run lock은 GitHub에 둡니다. Operator는 Run을 자기 셸에서 떼어 시작하고, Target을 잡은 Run이 없을 때는 사람이 요청하면 Hand-off된 Ticket의 label을 바꾸고, 사람의 결정을 코멘트로 남기고, 대체된 기준을 표시할 수 있습니다.
- **이유**: Actions 시간 비용이 없고, 앱에서 Run을 조종할 수 있습니다. 모든 Host가 lock을 봐야 합니다. 갱신하지 않으면 만료되는 lease 방식은 채택하지 않았습니다. 살아 있는 Run이 heartbeat 한 번 놓쳤다고 Target을 빼앗기게 되니까요.
- **비용**: REST만 씁니다. remote에 둔 어떤 것도 ref 삭제에 기대면 안 됩니다. 사라진 Host의 lock은 다음 Run을 같은 세션에서 시작하지 않는 한 사람이 풀어야 합니다.

### [ADR-0009: Acceptance Criteria come from authors with write access](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0009-acceptance-criteria-come-from-authors-with-write-access.md) {#adr-0009}

- **결정**: 체크박스는 Target에 쓰기 권한이 있는 사람이 연 이슈의 본문이나, 그런 사람이 단 코멘트에 있을 때만 셉니다. 쓰기 권한은 GitHub의 collaborator 권한이 `admin`이나 `write`로 답하는 것입니다. Run 자신의 계정은 묻지 않고 믿고, Bot이나 사용자가 없는 작성자는 묻지 않고 믿지 않습니다.
- **이유**: 공개 Target에는 누구나 코멘트를 달 수 있어서, 모르는 사람의 체크박스가 Run이 merge할 Ticket을 넓힐 수 있습니다. author association은 채택하지 않았습니다. 조직 구성원이나 읽기 권한만 있는 collaborator도 쓰기 권한 없이 그 값을 가지니까요.
- **비용**: claim과 체크 때 다른 작성자마다 조회가 한 번씩 듭니다. 외부 사람의 산문은 여전히 Stage에 닿고, Bot이나 삭제된 계정이 적은 기준은 maintainer가 다시 올릴 때까지 빠집니다.

## 파이프라인 자체를 고치려면 {#working-on-the-pipeline-itself}

파이프라인을 고치려면 checkout에서 돌리면 됩니다. `bin/ticket-runner.js`가 `tsx`로 TypeScript를 바로 읽으니 빌드 단계가 없습니다.

```bash
git clone https://github.com/jjongs2/ticket-runner && cd ticket-runner
npm install
npm run ticket-runner -- run         # 이 저장소의 Frontier 비우기
npm run ticket-runner -- run 3 7     # #3과 #7로 좁힌 Run
npm test                             # vitest
npm run typecheck                    # tsc --noEmit
```

checkout은 번호 옆에 commit도 함께 알려 줍니다([찍히는 번호](#the-stamp) 참고). CI는 pull request마다 `npm run typecheck`와 `npm test`를 돌리고, 그 옆에서 `Release PR` 검사도 돌립니다.

이 저장소는 자기 파이프라인의 Target이기도 합니다. 이 저장소의 규칙은 [`CONTRIBUTING.md`](https://github.com/jjongs2/ticket-runner/blob/main/CONTRIBUTING.md)에 있습니다.

## 관련 페이지 {#related-pages}

- [Hand-off, 멈추고 이어 하기](./stopping-and-resuming.md): `GitWorkspace`가 맡는 state branch와 Run lock
- [Ticket 하나가 merge되기까지](./ticket-to-merge.md): `orchestrator.ts`가 이끄는 Ticket의 생명 주기
- [실행하기](./running.md): `cli.ts`가 나눠 주는 명령들과 `-v`
- [설치](./installation.md): 버전 설치, `init`, `remove`

## 참고 자료 {#references}

- [`src/ports/`](https://github.com/jjongs2/ticket-runner/tree/main/src/ports), [`src/adapters/`](https://github.com/jjongs2/ticket-runner/tree/main/src/adapters), [`src/testing/`](https://github.com/jjongs2/ticket-runner/tree/main/src/testing)
- [`src/cli.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/cli.ts), [`src/start.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/start.ts), [`src/run.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/run.ts), [`src/orchestrator.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/orchestrator.ts)
- [`src/adapters/version.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/adapters/version.ts), [`src/version-number.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-number.ts), [`src/version-pr.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-pr.ts), [`src/version-span.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/version-span.ts), [`src/staleness.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/staleness.ts)
- [`scripts/version.ts`](https://github.com/jjongs2/ticket-runner/blob/main/scripts/version.ts), [`.github/workflows/`](https://github.com/jjongs2/ticket-runner/tree/main/.github/workflows), [`.claude/skills/release-pr/`](https://github.com/jjongs2/ticket-runner/blob/main/.claude/skills/release-pr/SKILL.md), [`docs/templates/version-notes.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/version-notes.md)
- [`src/stage-guard.ts`](https://github.com/jjongs2/ticket-runner/blob/main/src/stage-guard.ts), [`docs/templates/operator-skill.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/templates/operator-skill.md)
- [`CONTRIBUTING.md`](https://github.com/jjongs2/ticket-runner/blob/main/CONTRIBUTING.md), [`docs/contributing/code.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/contributing/code.md), [`docs/contributing/versions.md`](https://github.com/jjongs2/ticket-runner/blob/main/docs/contributing/versions.md), [`CHANGELOG.md`](https://github.com/jjongs2/ticket-runner/blob/main/CHANGELOG.md)
- [ADR-0001](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0001-humans-plan-the-pipeline-executes.md)부터 [ADR-0009](https://github.com/jjongs2/ticket-runner/blob/main/docs/adr/0009-acceptance-criteria-come-from-authors-with-write-access.md)까지
