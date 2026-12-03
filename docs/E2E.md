# 검증 하네스

> **Description**: Sealed E2E, GitHub write, Contract Check, ego QA를 실행하는 하네스다. 계층의 정의와 각 계층이 잡지 못하는 것은 [Coding Platform 연동 계약](platforms/README.md#검증-공통-계약)을 따른다.

## 왜 `src/` 밖인가

vite 진입점에 걸리지 않아 **확장 번들에 절대 포함되지 않는다.** 제출 버튼처럼 제품이 쓰지 않는 selector가 여기에만 존재할 수 있고, 그것이 프로덕션에 실릴 걱정을 구조가 대신 막는다. 별도 구획 분리나 build 검사가 필요 없는 이유다.

타입은 `e2e/tsconfig.json`으로 따로 검사한다. root `tsconfig.json`은 `types: ["chrome", "vitest/globals"]`라 Playwright 타입과 한 program에 섞을 수 없다.

## 구조

```text
e2e/
├── capture/     # 캡처 도구. 플랫폼별 제출 driver, recorder, redaction
├── drivers/     # Platform E2E Driver. 플랫폼별 fixture, 기준 문제, 제출 조작
├── ego/         # ego QA 도구. 빌드 복사, 사전 확인, 사후 판정(Node CLI)
├── fixtures/    # 실제 page에서 캡처한 sanitized DOM과 검증용 풀이
└── support/     # 확장 로드, route 가로채기, 확장 page·toolbar popup·content script world 메시징,
                 # Verification Profile, Verification Repository, 자격증명
```

드라이버는 [`drivers/index.ts`](../e2e/drivers/index.ts)에 등록한 것만 spec이 돈다. 새 플랫폼은 드라이버 파일 하나와 거기 한 줄로 붙는다.

## 실행

```bash
npm run build   # dist/를 그대로 로드하므로 최신 빌드가 필요하다
npm run e2e
```

`/e2e` skill([`.claude/skills/e2e/SKILL.md`](../.claude/skills/e2e/SKILL.md))이 아래 계층을 고르고 준비물을 챙겨 실행한다. 테스트 없이 환경만 보려면 `npm run e2e:check`다.

실행 전 사전 점검이 필요한 준비물을 `준비됨`·`누락`·`확인 실패`로 출력한다.
기본 E2E에서 GitHub 설정이 없거나 확인에 실패해도 경고만 남기고 진행한다. 그래서
fork PR도 Sealed E2E를 실행할 수 있다. Playwright 사전 점검은 어느 실행도 멈추지
않는다. 실제 제출 앞의 확인은 ego QA의 사전 확인(`ego:preflight`)이 맡는다.

`dist/manifest.json`이 없으면 모든 실행에서 `npm run build` 안내를 남긴다. Contract
Check처럼 확장을 로드하지 않는 계층도 있으므로, 사전 점검 자체는 이를 실패로
바꾸지 않는다.

GitHub 확인은 `GET /repos/{owner}/{name}` 한 번이다. 읽기 권한만 있어도 성공하므로
**쓰기 권한은 확인하지 못하며** 실제 GitHub write 계층에서 드러난다. Verification
Profile도 디렉터리 존재만 확인한다. 쿠키 유효성은 실제 page를 열어야 알 수 있고,
만료되면 기존처럼 수동 로그인을 기다린다.
GitHub 확인은 최대 5초만 기다리며 timeout도 확인 실패로 안내한다.

## 캡처

Sealed E2E의 입력이 되는 실제 DOM을 만든다. 플랫폼당 성공 1회 + 실패 1회가 필요하며, **두 신호가 겹치지 않는 것을 실측해야** "실패는 event 0회"가 진짜 검증이 된다.

```bash
# 1회: Verification Profile에 LeetCode·Programmers 로그인
npm run e2e:login

# 캡처
CAPTURE_PLATFORM=leetcode CAPTURE_OUTCOME=accepted npm run e2e:capture
npm run e2e:capture:swea   # SWEA는 로그인과 정답·오답 캡처를 한 세션에서 끝낸다
```

**캡처는 실제 채점 제출을 한다. 그래서 캡처 전용 설정으로만 돈다.** 제출하는 spec(`capture.spec.ts`, `captureSweaSession.spec.ts`)은 [`support/liveSubmitSpecs.ts`](../e2e/support/liveSubmitSpecs.ts)에 모여 있다. 기본 설정 `playwright.config.ts`는 이 spec들을 `testIgnore`로 목록에서 뺀다. 이 spec들을 고르는 것은 `playwright.capture.config.ts` 하나이고, 두 `e2e:capture` 명령만 그것을 쓴다. 그래서 셸이나 `.env`에 `CAPTURE_PLATFORM`이나 `E2E_CAPTURE_SWEA`가 남아 있어도 `npm run e2e`와 CI는 제출하지 않는다. spec의 env guard는 둘째 문으로 남는다. [`liveSubmitSpecs.test.ts`](../e2e/support/liveSubmitSpecs.test.ts)가 env를 남긴 채 두 설정의 `playwright test --list`를 뽑는다. 기본 목록에 제출 spec이 없는지, 캡처 목록에는 그것만 있는지 본다. `runCapture`를 쓰는 spec이 목록에서 빠졌는지도 본다.

### 로그인은 SWEA만 자동이다

편의의 문제가 아니라 사이트마다 사정이 다르다. 세 줄로 정리하면 이렇다.

| | 세션이 사는 곳 | 자동 로그인 | 이유 |
| --- | --- | --- | --- |
| LeetCode | Verification Profile의 쿠키 | **하지 않는다** | Cloudflare Turnstile이 붙어 있어 자동 입력 자체가 bot 판정 위험이다. 한 번 걸리면 그 계정으로 도는 캡처·Contract Check가 전부 막힌다 |
| Programmers | Verification Profile의 쿠키 | **하지 않는다** | 검증 계정이 Google 로그인이다. 자동화하려면 Google의 인증 흐름을 타야 하고 거기서 2단계 인증과 bot 판정에 걸린다 |
| SW Expert Academy | 브라우저 프로세스 안에만 | **한다** | `SESSION` 쿠키가 만료 기한 없이 발급되는 진짜 session cookie라 브라우저가 꺼지면 사라진다. 실행마다 로그인이 필요해 선택지가 없었다 |

**쿠키로 사는 둘은 그 쿠키가 만료되면 실행을 실패시키지 않고 사람을 기다린다.** 창을 띄운 채 최대 5분 멈추고, 로그인하면 그대로 이어서 진행한다. 실패시키면 사람이 로그인하고 명령을 다시 치는 두 단계가 된다. 구현은 [`support/manualLogin.ts`](../e2e/support/manualLogin.ts)에 있고 Contract Check와 SWEA 로그인([`capture/sweaLogin.ts`](../e2e/capture/sweaLogin.ts))이 함께 쓴다.

**실패 trace에 로그인 흐름이 남는다.** `playwright.config.ts`가 `trace: "retain-on-failure"`라, 사람이 로그인하는 동안의 navigation과 화면 snapshot이 실패 시 trace에 보존된다. Programmers는 Google 로그인이라 여기에 인가 코드가 query로 실린 callback URL이 들어갈 수 있다. `.env`의 자격증명 자체는 새지 않지만(대기 경로는 platform 이름만 찍는다) **실패한 실행의 `test-results/`를 공유하거나 issue에 첨부하지 않는다.** 실패 메시지에는 URL 전체 대신 origin만 남긴다.

기다리는 동안 page를 건드리지 않는다. Google 로그인처럼 다른 host로 나갔다 오는 흐름이 있어, 중간에 문제 page로 되돌리면 로그인 흐름이 끊긴다. **원래 host로 돌아왔고 더 이상 로그인을 요구하지 않을 때**를 완료로 보고, 그 뒤 호출한 쪽이 문제 page를 다시 연다.

`npm run e2e:login`은 탭을 띄운다. 로그인을 마치고 브라우저를 **종료하면** 세션이 `.verification-profile/`에 남는다. macOS에서는 창만 닫으면 Chrome 프로세스가 남아 명령이 끝나지 않는다 — ⌘Q로 앱을 종료한다(2026-10-04 실측). 평소 쓰는 Chrome과는 별도 프로필로 뜬 별개 프로세스라 그쪽은 끄지 않아도 된다. SWEA는 `/main/identity/anonymous/loginPage.do`로 연다 — `/main/login.do`도 200을 주지만 본문이 비어 있어 빈 화면만 뜬다.

**SWEA 세션만 디스크에 남지 않는다.** `SESSION` 쿠키가 만료 기한 없이 발급되는 진짜 session cookie라 브라우저 프로세스가 끝나면 사라진다(2026-08-25 실측). 그래서 SWEA는 "미리 로그인해 두고 나중에 캡처"가 통하지 않고, 전용 spec이 로그인과 캡처를 한 프로세스 안에서 잇는다. `.env`에 `E2E_SWEA_ID`/`E2E_SWEA_PASSWORD`가 있으면 로그인까지 자동이고, 없으면 사람이 로그인할 때까지 최대 5분 기다린다. `.env`는 `.gitignore`에 있고 견본은 `.env.example`이다.

결과는 `e2e/fixtures/{platform}/{outcome}.json`에 저장된다. 언제 끝났다고 볼지는 플랫폼마다 다르다 — Programmers·SWEA는 변화가 멎는 것으로 보고, **LeetCode는 침묵이 오지 않아** 대기 text가 판정으로 바뀌는 전이를 신호로 쓴다.

**확장 없이 뜬다.** 확장이 켜진 채로 실제 제출을 하면 진짜 sync가 돌아 실사용 Sync Repository에 캡처용 제출이 그대로 commit된다. 사람이 푼 것과 구분되지 않는 기록이 남고, 지우려면 저장소를 직접 고쳐야 한다.

**제출은 자동화돼 있다.** selector는 전부 실제 page를 열어 확인한 것이고 [`capture/drivers.ts`](../e2e/capture/drivers.ts)에 근거와 함께 적혀 있다. 추측한 selector를 코드에 박는 것이 이 계층이 없애려는 문제 그 자체이므로, 그 값을 바꿀 때는 반드시 실제 page에서 다시 확인한다.

**제출 앞에 문이 둘 있다.** 제출은 되돌릴 수 없고 SWEA는 횟수 상한까지 있다.

- editor가 넣으려던 code를 실제로 들고 있는지 확인한다. editor는 입력을 조용히 바꾸고(auto-indent), page가 저장된 풀이로 덮어쓰기도 한다.
- SWEA는 채점 제출 없이 먼저 실행해 예제 입출력과 대조한다. 정답본이 어긋나거나 오답본이 정답을 내면 제출하지 않는다.

둘 다 실제로 잘못된 제출을 여러 번 막았다. 우회하지 않는다.

### 남기지 않는 것

redaction은 회수 경로에 박혀 있고 저장 직전에 한 번 더 검사한다. 새면 저장하지 않고 멈춘다. 규칙은 [`capture/redact.ts`](../e2e/capture/redact.ts)에 있고 [`capture/redact.test.ts`](../e2e/capture/redact.test.ts)가 고정한다.

**solution code는 세 경로로 샜었다**(2026-08-25에 찾아 막았다). 어느 것도 `<textarea>` 비우기로는 잡히지 않는다.

- Monaco와 CodeMirror는 code를 `<textarea>`가 아니라 DOM span으로 그린다.
- LeetCode 제출 결과 panel이 방금 제출한 source를 줄 번호와 함께 다시 렌더한다. 하필 판정 text가 오는 바로 그 node다.
- hydration `<script>`에 직전 제출 code가 JSON으로 들어 있다. 화면에 보이지도 않는다.

그래서 editor·`<script>`·`<style>` 안의 mutation은 기록하지 않고, 그것들을 품은 바깥 wrapper가 직렬화될 때는 복제본에서 해당 subtree를 비우며, 제출한 code의 특징적인 줄은 redaction 대상으로 등록한다. **새 플랫폼을 추가하면 이 세 경로를 다시 확인한다.** 저장 직전 검사가 마지막 문이지만, 그것에만 기대지 않는다.

## Sealed E2E

**쉽게 말하면:** 예전에 실제로 제출해 캡처한 결과 문구를, 실제 사이트 주소처럼 보이는 최소한의 페이지 위에 다시 나타나게 해서, 배포용 확장이 정답을 알아보는지 본다. 실제 사이트에 접속하거나 제출하지 않는다.

구체적으로는 실제 도메인 URL로 **최소 뼈대** page(제목·editor 자리 같은 틀만 있는 빈 page)를 띄우고 캡처에서 온 판정 text를 그대로 나타나게 한 뒤, 프로덕션 content script가 그것을 Accepted로 읽어 background까지 보내는지 본다. 관측점은 Sync History다 — `onMessage`를 후킹하면 service worker가 잠들 때 날아가고, storage에 남는 것은 "도달했다"보다 강한 것을 본다.

**GitHub를 설정하지 않고 돌린다.** `setup_required` entry가 남고 거기에 platform·problem이 들어 있다. 네트워크를 타지 않아 secret 없이 fork PR에서도 돈다.

[`swea-bridge.spec.ts`](../e2e/swea-bridge.spec.ts)가 같은 뼈대를 한 번 더 쓴다. **SWEA bridge가 code를 읽지 못할 때 `swea_extract_failed`로 끝나는지**를 보는데, 그러려면 `setup_required` 앞을 지나야 해서 auth와 settings를 심는다. token은 아무 값이어도 된다 — `resolveSweaSource`가 GitHub 호출 앞에서 끝난다. 재생 전에 MAIN world bridge가 실제로 응답하는 것을 먼저 확인한다. 그 확인이 없으면 bridge bundle이 통째로 빠져도 같은 결과가 나와 아무것도 구분하지 못한다.

### 왜 뼈대는 짓고 text는 짓지 않는가

캡처는 DOM 전체를 찍은 snapshot이 아니라 **mutation 기록**(제출 뒤 화면이 어떻게 바뀌었는지를 변경 단위로 적은 것)이고, mutation의 `target`에 node 경로가 없어(`{kind, name}`뿐) 기록을 그대로 되감을 수 없다. 그래서 뼈대는 드라이버가 최소한으로 짓는다.

그 자유도가 판정 text까지 번지면 **우리가 상상한 DOM으로 우리 adapter를 검증하는 순환**이 되어 통과해도 아무것도 보장하지 않는다. 그래서 판정 text는 드라이버에 상수로 두되 [`support/capturedResult.ts`](../e2e/support/capturedResult.ts)가 그 값이 캡처에 실재하는지 재생 전에 확인한다. 플랫폼이 문구를 바꿔 새 캡처가 들어오면 이 확인이 먼저 깨진다.

## ego QA

**실제 계정으로 실제 채점 제출을 한다.** D 계층이다([ADR 0048](adr/0048-ego-qa-for-live-submission-verification.md)). 사전 확인·제출 허가·사후 판정은 CLI가, page 조작은 [`pageOps.ts`](../e2e/ego/pageOps.ts)의 함수가 하고, QA 에이전트는 ego 스크립트에서 그 함수와 CLI를 순서대로 부른다. 절차는 `/ego-qa` skill([`.claude/skills/ego-qa/SKILL.md`](../.claude/skills/ego-qa/SKILL.md))이 정한다. **사용자가 플랫폼 하나 단위로 승인한 실행만 제출한다.**

**첫 실제 제출 실행(2026-11-30, ego lite 0.6.4.22).** Programmers·SWEA는 7단계 모두 통과했다. LeetCode는 `accepted-cpp`에서 `github_conflict_failed`(ref update non-fast-forward)로 멈춰 `accepted-moved`를 실행하지 못했다. 이 실패를 막으려고 PR #132가 GitHub 요청을 `no-store`로 바꿨지만, 원인이 HTTP cache라는 것은 가설이고 실제 응답 헤더는 측정하지 않았다([ARCHITECTURE](ARCHITECTURE.md), `GitHubClient` 요청의 cache 규칙). A2.5 재실행(2026-11-30, run `leetcode-202611300512-1d71`)에서 LeetCode도 7단계 모두 통과했다. Java·C++·이동 문제 Accepted 3회는 앞 Accepted의 synced를 관찰한 뒤 21~24초 만에(제출 시각끼리는 약 32~34초 간격) 이어서 제출했고, 그 3회를 포함한 Accepted 5회가 모두 synced였다. 나머지 둘은 Run·오답 제출을 거쳐 간격이 길었다(두 번째 Accepted는 앞 synced 관찰 뒤 124.9초). non-fast-forward는 재발하지 않았다. `no-store` 없는 비교군이 없어 원인 확정은 아니다(가설 그대로). Programmers·SWEA는 앞 Accepted가 synced된 뒤 65초 이상 간격을 두고 돌렸고 간격 없는 비교군은 없다.

| 명령 | 하는 일 |
|---|---|
| `npm run -s ego:approve -- --platform <p> [--swea-count <contestProbId>=<N> ...] [--supersedes <id> --reason "<…>"]` | **메인 세션이 사용자 승인을 받은 뒤에만**(사용자 승인 확인은 skill의 메인 세션 규칙이 맡는다. CLI는 알 수 없다). 승인 파일(`~/.solve-sync-ego/approvals/`, worktree 밖)을 만든다. 상한 6, SWEA는 승인 당시 두 문제의 `제출횟수 N`. 이 승인으로 만든 모든 run의 채점 제출이 여기 합산된다. 같은 플랫폼에 다 쓰지 않은 승인이 있으면 `--supersedes` 없이는 거부하고(대체하면 앞 승인은 닫힌다), 앞 승인이 있으면 `--supersedes`(가장 최근 승인)와 `--reason`을 요구해 장부에 남긴다 |
| `npm run -s ego:build` | **항상 build한 뒤** `~/.solve-sync-ego/dist`로 mirror → `BUILD_ID` 기록. 대상은 이 경로 하나뿐이고 symlink는 거부한다. 이전 빌드를 재사용하는 옵션은 없다 |
| `npm run -s ego:preflight -- --platform <p> --loaded-build-id "<확장이 읽은 값>" --approval <id>` | 승인(플랫폼·남은 예산), Verification Repository(표식 파일 포함), 로드된 빌드 확인 → run branch·nonce·상태 파일 생성. 실패하면 "제출하지 않는다" |
| `npm run -s ego:preflight -- --confirm --run <id> [--require-auto-sync]` | ego 스크립트의 `observeExtension`이 확장에서 직접 읽어 상태 파일에 남긴 설정(60초 안, 이 run의 빌드)이 **지금 저장소의 표식**과 이번 run branch에 맞는지, 확장 자신의 token으로 저장소에 접근되는지 확인. 호출자는 값을 넘기지 않는다 |
| `npm run -s ego:ticket -- --run <id> --stage <단계> --code-file <.local/ego-qa/<id>-code/ 아래 파일>` | 채점 제출 직전마다. 안에서 그 관찰로 `--confirm --require-auto-sync`를 하고, 잠금 안에서 상태와 승인을 다시 읽어 아래 조건이 모두 맞을 때만 제출 허가 하나를 적는다 |
| `npm run -s ego:judge -- --run <id> --stage <단계> --problem <id> --lines <n> --code-hash <h>` | run branch의 실제 상태를 단계별 기댓값과 대조. 결과를 상태 파일에 남기고, 실패가 남으면 더 허가가 나오지 않는다 |
| `npm run -s ego:judge -- --run <id> --cleanup` | run branch 삭제. 상태 파일의 저장소가 지금 설정과 다르면 멈춘다 |

출력은 stdout의 JSON 한 줄(기계용)과 stderr의 요약(사람용)이다. code·문제 본문·token은 출력하지 않고 줄 수와 길이만 남긴다. 실행 상태는 `.local/ego-qa/<runId>.json`(추적하지 않는다)에 적힌다. 소스는 [`e2e/ego/`](../e2e/ego/)이고 Node가 `.ts`를 바로 돌린다([`register.mjs`](../e2e/ego/register.mjs)).

### 제출 스크립트

결정은 [ADR 0049](adr/0049-ego-qa-submissions-through-approval-and-ticket.md)다. page 조작(문제 page 열기, 언어 선택, code 넣기와 되읽기, Run, 채점 제출, 결과 대기, 문제 이동)은 [`pageOps.ts`](../e2e/ego/pageOps.ts)가 2026-11-30 첫 실행의 조작 기록으로 굳힌 함수다. ego-browser의 `nodejs` 스크립트는 별도 Node 런타임이라 환경 변수가 없고 working directory가 다르므로, worktree의 절대 경로로 `register.mjs`를 먼저 import한 뒤 `pageOps.ts`를 import한다(ego lite 0.6.4.22, Node 26에서 확인). 판단은 브라우저 없이 테스트하는 순수 모듈에 있다.

- [`submitLogic.ts`](../e2e/ego/submitLogic.ts): 결과 문구, SWEA popup 종류, 예제 대조, 언어 값, 문제 URL
- [`stages.ts`](../e2e/ego/stages.ts): 단계, 문제, 상한
- [`submitGate.ts`](../e2e/ego/submitGate.ts): 제출 허가

상태 파일과 승인 파일의 갱신은 [`stateStore.ts`](../e2e/ego/stateStore.ts)의 프로세스 간 잠금 안에서 다시 읽고 고쳐 쓴다.

채점 제출 버튼과 SWEA 채점 확인 popup은 `submitForGrading` 하나만 누르고, 이 함수는 `ego:ticket`이 낸 허가를 소비해야 누른다. 허가와 소비가 보는 것:

| 어디서 | 막는 것 |
|---|---|
| 발급(`ego:ticket`) | 스크립트의 확장 관찰이 없음·60초보다 오래됨·다른 빌드·run branch가 아님·Auto Sync·GitHub 연결·App 접근 중 하나가 거짓, 그 관찰로 한 `--confirm --require-auto-sync`가 방금 통과하지 않음, 앞 단계 중 judge를 통과하지 않은 것, `run`·`wrong`의 관찰 기록 없음(새 Run 결과·새 오답 판정) 또는 새 toast·Sync History가 생김, 실패한 judge가 하나라도 있음, 이 단계를 이미 제출함, 이 run 또는 **승인 전체**의 제출이 상한(6)에 닿음, code에 nonce가 없음, `accepted-repeat` code가 첫 Accepted와 다름, `wrong` code가 첫 Accepted와 같음 |
| 소비(`submitForGrading`, 누르기 직전) | 허가 id가 다르거나 이미 씀(잠금 안에서 다시 읽어 한 번만 성공), 만료(5분), 지금 다시 읽은 확장 설정이 위 조건에 어긋남, 허가 때와 다른 확장·TaskSpace(문제 page도 같은 TaskSpace여야 한다), 다른 문제의 page, 언어가 다름, editor code의 hash가 허가와 다름, Programmers `textarea#code`(확장이 읽는 값)가 허가와 다름, SWEA는 dry-run 전 editor hash·dry-run 결과·page 제출횟수(승인 당시 값 + 승인의 그 문제 제출 수), LeetCode rate limit 문구가 떠 있음 |
| click 직전 | 확장 설정을 다시 읽어 Auto Sync·GitHub 연결·저장소·branch가 어긋남(확장 확인의 GitHub 요청을 기다리는 사이 바뀐 것), SWEA 채점 확인 전에는 허가 만료와 같은 설정 확인도 한다 |
| click 순간(page 안 guard) | editor code·언어·URL이 소비 때 본 값과 다름, Programmers `textarea#code`가 다름, SWEA `input#contestProbId`가 허가한 문제가 아님, SWEA popup 버튼이면 click 순간 그 popup의 종류가 다름. window capture 단계에서 click을 막는다 |
| 관찰 | Programmers Run이 결과까지 끝나지 않음(값이 빈 `실행 결과 〉` 줄이 남았거나 그 줄이 없음), 앞 결과 modal이 닫히지 않음(제출하지 않는다), 결과 title이 새로 그려지지 않음, Sync History를 읽지 못함. 모두 통과가 아니다 |

위협 모델은 ADR 0049에 있다. 이 gate는 협조적이고 순차로 도는 QA 에이전트의 실수와 page 상태 변화를 막는다. 악의적인 경합은 막지 않는다. 소비 기록은 누르기 **전에** 상태 파일과 승인 파일에 쓴다. 누른 뒤 스크립트가 죽어도 그 제출은 센다. 판정이 실패한 뒤 다시 judge해 통과해도 실패 기록은 지워지지 않는다 — 판정이 실패하면 멈추는 것이 규칙이기 때문이다. SWEA의 세 popup(채점 확인, 언어 변경, 결과)은 같은 확인 버튼을 가지므로 함수마다 text로 자기 popup을 가린 뒤에만 누른다.

**근거의 범위.**

- 2026-11-30 LeetCode·Programmers에서 이 함수로 확인했다: page 열기, 언어 선택, code 넣기·되읽기, Run(채점 제출 없이).
- LeetCode의 채점 제출 경로(guard 통과, Accepted·Wrong Answer 결과 대기, 관찰)는 2026-11-30 A2.5에서 이 함수로 확인했다(채점 6회: Accepted 5, Wrong Answer 1). 다만 LeetCode의 `dismissVerdict`는 아무 동작도 하지 않아(다음 `openProblem`이 page를 다시 연다) 결과 닫기는 검증 범위 밖이다. Wrong Answer 판정은 첫 재현에서 h3 text 불일치로 timeout이 나 #135로 고친 뒤 통과했다. SWEA는 2026-11-30 채점 제출 0회로 page 조작만 확인했다: 언어 전환 popup(그 popup의 확인만 누름), `writeCode`(121줄 hash 일치), `runCode` dry-run 2회(예제 일치, Run은 1206 제출횟수 25/99를 올리지 않음), 2072 이동 뒤 contestProbId 일치, `readSweaSample`(다운로드 링크 줄 제거). 아직 이 함수로 돌지 않은 것: guard가 막는 경우, Programmers와 SWEA의 채점 제출 경로 전체(클릭 전 확인·클릭·결과 대기·결과 닫기·관찰. Programmers는 Run까지만, SWEA는 위 page 조작까지만 확인했다), 실제 결과 닫기.
- 가짜 page 테스트(`pageOps.test.ts`)는 판단과 순서를 검사한다. `pageScript`를 실행하지 않으므로 selector의 근거가 아니다.
- page 안 guard와 SWEA popup 판정은 happy-dom에서 실제 `pageScript`를 돌려 검사한다(`pageScript.dom.test.ts`). DOM 뼈대는 실측을 따라 지었지만 실측은 아니다.

### 단계별 기댓값

판정은 단계마다 누적이다. 각 단계는 앞 단계의 commit을 그대로 포함한다. 표는 [`judge.ts`](../e2e/ego/judge.ts)의 `EXPECTED_COMMITS`가 정본이다.

| 단계 | 공통 계약 | run branch의 commit | Solution Catalog revision |
|---|---|---|---|
| `accepted-primary` | 2 | 1 | Python 3 `#1` |
| `run` | 3 | 1 (Run은 commit을 만들지 않는다) | 그대로 |
| `wrong` | 4 | 1 (실패 제출은 commit을 만들지 않는다) | 그대로 |
| `accepted-repeat` | 5 | 2 | Python 3 `#2` (같은 code를 다시 제출해도 새 Accepted다) |
| `accepted-java` | 2, 6 | 3 | Java `#1`. 언어가 다르면 파일이 따로 생긴다 |
| `accepted-cpp` | 2, 6 | 4 | C++ `#1` |
| `accepted-moved` | 8 | 5 | 이동한 문제의 Python 3 `#1` |

모든 commit에서 확인하는 것:

- message가 `buildGitHubCommitMessage`의 결과와 같다(revision 번호 포함).
- **commit이 바꾼 파일이 기대와 같다(7).** 두 번째 Accepted는 code가 첫 Accepted와 같아야 하며(5) 다른 code면 실패한다. 기대는 제품의 함수(`mergeReadmeManagedBlock`, `renderManagedReadmeTable`)로 계산한다. 첫 Accepted는 Solution File·Solution README·Solution Catalog가 모두 바뀐다. **같은 code의 두 번째 Accepted는 Catalog만 바뀐다** — Solution File과 README 내용이 그대로라 GitHub의 변경 목록에 없다. 세 파일이 항상 함께 바뀐다고 가정하지 않는다.
- Solution README가 Catalog의 projection과 같다.
- Solution File에 이번 실행의 nonce가 있다.
- 최신 Solution File의 내용 hash가 제출 직전 editor를 되읽은 code의 hash와 같다(6). 줄 수도 비교한다. LeetCode는 code가 background의 GraphQL 조회에서 와서 풀사이클도 줄 수를 단언하지 않았으므로 줄 수만 값을 남기고 판정은 깨지 않는다(`~`로 표시). hash는 모든 플랫폼에서 단언한다. 첫 LeetCode 실행에서 정상 제출이 hash로 실패하면 그 원인(정규화 밖의 차이)을 이 절에 적는다.

SWEA의 기준 문제 Python 단계(`accepted-primary`·`accepted-repeat`, [`stages.ts`](../e2e/ego/stages.ts)의 `SWEA_OFFSCREEN_STAGES`)에서는 화면 밖 줄도 판정한다. 렌더 줄 수는 세 시점에 본다.

1. **소비 직전**(확장 확인의 GitHub 요청이 끝난 뒤, 허가를 소비하기 바로 전): `submitForGrading`이 editor 줄 수가 허가의 줄 수와 같은지(앞의 hash 확인 때와 렌더 줄 수를 읽는 지금, 두 번), 렌더된 `.CodeMirror-line` 수가 1 이상이고 넣은 줄 수보다 적은지 본다. 하나라도 어긋나면 허가를 쓰지 않고 누르지 않는다. 통과한 렌더 줄 수를 넣은 줄 수와 함께 제출 기록에 남긴다.
2. **click 순간**: 제출 버튼과 채점 확인 popup의 page 안 click guard가 같은 조건(editor 줄 수 = 허가의 줄 수, 1 ≤ 렌더 줄 수 < 넣은 줄 수)을 다시 본다. guard 안에서 관찰이 예외로 끝나면(editor `getValue`가 throw 등) 통과가 아니라 차단이다. 소비 뒤라 막혀도 허가는 쓴 것으로 센다([ADR 0049](adr/0049-ego-qa-submissions-through-approval-and-ticket.md)의 "멈추는 쪽으로 기운다"). click 순간의 값은 기록하지 않는다. 기록은 1의 값이고, guard는 그 조건이 click까지 유지됐음을 보장한다.
3. **judge**: 제출 기록으로 다음 둘을 본다.
   - 기록된 렌더 줄 수가 양의 정수이고 넣은 줄 수보다 적다. 기록이 없거나(제출 스크립트로 누르지 않은 단계 포함) 양의 정수가 아니면 실패다.
   - commit된 Solution File의 줄 수가 제출 기록의 넣은 줄 수와 같다.

editor는 제품 bridge(`src/content/sweaEditorBridge.ts`)와 같은 규칙으로 고른다. CodeMirror instance가 붙은 `.CodeMirror` host 가운데 문서 순서로 첫 비어 있지 않은 값이다. 렌더 줄 수는 그 host 안만 센다. code를 가진 editor가 둘 이상이면 어느 쪽이 제출 editor인지 정할 수 없어 관찰 실패(`null`)다.

1에서 멈추면 제출 기록이 없으므로, 그 단계를 judge에 돌리면 기록 없음(과 commit 없음)으로 실패한다. Java·C++·이동 문제와 `wrong`의 풀이는 실행마다 짧게 쓰므로 렌더 줄 수를 기록만 하고 판정하지 않는다. 이 단계들은 관찰이 실패해도 `null`로 남기고 제출을 막지 않는다.

예상 밖 commit message는 원문이 아니라 형식과 길이·hash로만 출력한다.

### 승인과 순차

제출은 되돌릴 수 없고 SWEA는 문제당 99회 상한이 있다. 서브에이전트는 사용자에게 물을 수 없으므로 메인 세션이 플랫폼, 문제, 채점 제출 상한(실행당 6회), SWEA의 현재 제출횟수를 보여 주고 승인을 받아 위임한다. 승인 항목은 이 넷이고 run branch는 승인 뒤에 사전 확인이 만든다. 메인 세션은 승인을 받은 뒤 `ego:approve`로 승인 파일을 만들어 그 id를 위임 프롬프트에 적는다. 채점 제출 수는 run이 아니라 이 승인 단위로 합산되므로, 실행이 끊겨 새 run을 만들어도 예산이 다시 열리지 않는다. 확장이 하나라 background, storage, Sync Branch를 공유하므로 플랫폼 사이는 순차다. 자세한 규칙은 skill에 있다.

### 전제

- ego-browser 0.6.3.17의 "solve-sync QA" profile에 `~/.solve-sync-ego/dist`가 unpacked로 설치돼 있고(설치는 사람이 한 번 한다), 네 플랫폼에 로그인돼 있고, GitHub App 연결이 돼 있다.
- 확장의 GitHub App 설치 범위가 Verification Repository를 포함한다. 확장은 자기 App token으로 commit하므로 `.env`의 token과 별개다. 사전 확인이 `.env`의 token으로 읽을 수 있다는 것은 이를 보장하지 않으므로, ego 스크립트의 `observeExtension`이 확장 page에서 `github:branches:list`와 `github:connection:test`를 불러 그 결과(`appAccess`)를 상태 파일에 남기고 `--confirm`·`ego:ticket`이 그것을 본다. 접근하지 못하면 "App 설치 범위에 저장소가 없다"로 멈추고 사람이 설치 범위에 저장소를 추가한다. 쓰기 권한은 따로 확인하지 않는다: App 권한은 저장소별이 아니라 App 설정이라 설치 범위 안의 저장소면 쓰기도 된다고 보며, 이 전제가 깨져 읽기만 되고 쓰기가 403이면 첫 `accepted-primary` 단계의 judge가 commit 0으로 잡는다.
- `BUILD_ID`는 `<sha7>[+dirty] src=<빌드 입력 fingerprint> dist=<산출물 해시>`다. fingerprint는 HEAD, 추적 파일의 dirty diff, 추적하지 않는 새 소스, `.env*`의 `VITE_*` 줄의 해시이고 사전 확인이 지금 값과 대조한다. 빌드 뒤 소스를 고치고 다시 빌드하지 않았다면 실패한다.
- 스크립트는 `.env`의 `E2E_GITHUB_REPOSITORY`·`E2E_GITHUB_TOKEN`을 쓴다.
- **Verification Repository는 저장소 쪽 표식으로 확인한다.** `.env`의 이름과 GitHub이 돌려준 이름이 같다는 것만으로는 실사용 Sync Repository와 구분되지 않는다. default branch 루트에 표식 파일 `.solve-sync-verification.json`이 있고 그 안의 `repository`가 이 저장소 이름과 같을 때만 통과한다. 표식이 없으면 사전 확인과 `--confirm`이 non-zero로 멈춘다. 이 저장소 이름은 코드에 고정하지 않는다([ADR 0020](adr/0020-user-selected-sync-repository-and-branch.md)). 표식은 Verification Repository에 한 번 만든다.

  ```bash
  gh api -X PUT repos/OWNER/NAME/contents/.solve-sync-verification.json \
    -f message='chore: mark as solve-sync Verification Repository' -f branch=main \
    -f content="$(printf '%s\n' '{"purpose":"solve-sync-verification-repository","version":1,"repository":"OWNER/NAME"}' | base64)"
  ```

  형식은 [`verificationMarker.ts`](../e2e/ego/verificationMarker.ts)가 정한다.
- run branch 이름은 `e2e/run-{생성 시각 ms}-{uuid}`다. 끊긴 실행이 남긴 branch는 다음 사전 확인이 쓸어내는데, **이 형식의 branch만, 이름의 생성 시각과 끝 commit 시각이 모두 2시간 넘은 것만** 지운다(commit이 없는 새 branch의 끝 commit 시각은 default branch의 것이라 오래돼 보이므로 생성 시각이 먼저 막고, 오래전에 만든 branch라도 최근 commit이 있으면 쓰이는 중이다). 삭제 응답이 404(이미 없음)가 아니면서 실패(422 등)면 실패로 끝난다. 사람이 만든 `e2e/...` branch와 이전 형식(`e2e/{uuid}`)은 건드리지 않는다. 이전 형식이 남아 있으면 사람이 지운다. Playwright의 GitHub write 계층도 같은 함수를 쓴다.

## 지운 풀사이클

ego QA 전의 D 계층은 Playwright 풀사이클(`e2e/full-cycle.spec.ts`)이었고 [#125](https://github.com/zaehorang/solve-sync/issues/125)에서 지웠다([ADR 0048](adr/0048-ego-qa-for-live-submission-verification.md)). 그 계층에서 잰 사실 중 다른 문서가 가리키는 것만 남긴다.

- 실제 Chrome은 `--load-extension`을 더 이상 받지 않는다(2026-08-25 실측: service worker가 기동하지 않는다). 그래서 풀사이클은 Chromium으로 내려가 Verification Profile의 복사본을 썼다. 한 프로필을 Chrome과 Chromium이 번갈아 열면 상해서 사람이 다시 로그인해야 했기 때문이다. 지금 Verification Profile은 확장 없이 실제 Chrome으로만 연다.
- 풀사이클은 제출 뒤 commit된 줄 수가 넣은 코드와 같은지 단언했고, SWEA(2026-08-26)와 Programmers(2026-10-04)에서 통과했다.

## Contract Check

실제 page를 열어 **Adapter가 의존하는 것이 아직 거기 있는지**만 본다. 제출하지 않으므로 되돌릴 것이 없고 자주 돌릴 수 있다.

```bash
npm run e2e:contract
```

- **CI에 배선하지 않는다.** 실제 네트워크를 타고, 플랫폼이 느린 날 매 PR이 빨개지면 아무도 안 보게 된다.
- **headed로 돈다.** headless로는 LeetCode의 Cloudflare가 `Just a moment...` 확인 화면만 내주고 실제 page가 오지 않는다(2026-08-25 실측). 사람의 기계에서 도는 계층이다.
- **확장을 켜지 않는다.** 확장이 켜진 채로 실제 page를 열면 진짜 sync가 돌 수 있다.
- `assertContract`가 없는 플랫폼은 건너뛴다. 로그인 세션이 있어야 문제 page가 열려 아직 실제 page를 재지 못한 곳들이다.

### LeetCode가 확인하는 것

이 플랫폼의 Adapter에는 **selector가 하나도 없다.** route는 URL에서, 판정은 mutation 안의 text에서, code는 background GraphQL에서 온다. 그래서 확인할 것도 selector 도달이 아니라 **판정 규칙이 실제 page의 문구와 아직 맞물려 있는가**다.

1. route가 실제 URL에서 확정되는가 (SPA가 `/description/`을 덧붙인다)
2. page가 진짜로 떴는가 — 아니면 아래 단언들이 전부 공허하게 통과한다
3. `Acceptance Rate` copy가 아직 있고, 여전히 결과가 아닌 것으로 분류되는가
4. 제출 전 page에 결과 형식 text가 없는가

2번 guard는 이미 값을 했다. 개발 중 headless로 돌던 동안 **차단 화면을 실제 page로 착각하는 대신** 무엇을 봤는지 제목과 함께 실패로 알려줬다.

## GitHub write 계층

빈 Coding Platform page에 붙은 프로덕션 content script의 world에서 합성 `content:accepted_detected`를 보내 **플랫폼 DOM과 Accepted 감지 없이** orchestration 전 구간을 태우고, Verification Repository에 실제로 생긴 commit을 GitHub API로 밖에서 확인한다. 여기서 실패하면 원인이 GitHub 경로 하나로 좁혀진다.

설정은 캡처용 자격증명과 같은 자리, `.env`에 둔다. `playwright.config.ts`가 읽고 견본은 [`.env.example`](../.env.example)에 있다. **`.env`는 worktree 안에 있어야 한다** — 주 디렉터리에 두면 조용히 무시된다.

```bash
E2E_GITHUB_REPOSITORY=owner/verification-repository
E2E_GITHUB_TOKEN=...
```

- 합성 payload가 없는 플랫폼은 이 계층을 돌지 않는다. **LeetCode가 그렇다** — source 조회가 플랫폼 세션을 요구해 합성 event로는 GitHub까지 닿지 못한다. 그 경로는 ego QA(D 계층)가 실증한다.
- 환경 변수가 없으면 **spec이 스스로 건너뛴다.** fork PR에는 secret이 없어 자동으로 그렇게 되고, Sealed 계층만 남아 그대로 통과한다.
- 대상은 전용 **Verification Repository**다. 기본값을 두지 않아 설정 실수로 실사용 Sync Repository를 쓸 경로 자체가 없다.
- token은 그 저장소 한 곳에만 쓰기 권한을 가진 fine-grained token이다.
- 실행마다 `e2e/run-{생성 시각 ms}-{uuid}` branch를 하네스가 만들고 끝나면 지운다. 동시 PR이 서로를 밟지 않는다. **제품이 만드는 branch가 아니므로 자동 생성 금지 규칙은 그대로다.**

### 두 가지 전제에 기대고 있다

background는 `content:accepted_detected`를 **content script에서 온 것만 받는다**([ADR 0050](adr/0050-sender-scoped-runtime-messages.md)). options page에서 보내면 `runtime_sender_rejected`로 거부된다. 그래서 이 계층은 실제 도메인 URL을 빈 page로 가로채 content script가 붙게 한 뒤, CDP `Runtime`이 알려주는 그 content script의 isolated world에서 `chrome.runtime.sendMessage`를 부른다([`support/contentScriptWorld.ts`](../e2e/support/contentScriptWorld.ts)). 그 page 요청 하나만 가로챈다. `servePage`처럼 나머지를 막으면 service worker의 GitHub 요청까지 막힐 수 있다. 실제 Chrome이 붙이는 sender로 분류가 맞는지는 secret 없이 도는 [`sender.spec.ts`](../e2e/sender.spec.ts)가 본다. 같은 spec이 content script world에서 `chrome.storage.local`의 읽기·쓰기가 거부되는 것도 본다. tab이 없는 toolbar popup은 `chrome.action.openPopup()`으로 연다. Playwright가 그 popup을 page로 잡지 못해 DevTools HTTP endpoint(`--remote-debugging-port=0`)의 target에 CDP로 붙는다([`support/toolbarPopup.ts`](../e2e/support/toolbarPopup.ts)).

auth session은 `chrome.storage.local`에 직접 심는다. `BackgroundRuntimeOptions.authManager` 주입은 프로덕션이 아닌 번들을 로드하게 되어 이 계층의 전제를 깨기 때문이다. 대가는 **storage schema가 바뀌면 하네스가 조용히 어긋난다**는 것이고, [`auth-seed.spec.ts`](../e2e/auth-seed.spec.ts)가 제품 parser로 그것을 막는다. secret 없이 돈다.

이 계층이 잡지 못하는 것은 **실제 인증 경로**다. 세션을 심어 Device Flow와 token refresh를 건너뛴다. ego QA는 사람이 GitHub App 연결을 한 번 마친 profile에서 확장이 자기 인증 경로로 commit한다([ADR 0048](adr/0048-ego-qa-for-live-submission-verification.md)). Device Flow 승인 자체는 [수동 검증](MANUAL_VALIDATION.md)에서 사람이 한다.

## 상태

하네스 배선, Sealed E2E, GitHub write 계층이 동작한다. 확장이 로드되고, 캡처에서 온 판정 text가 Sync History까지 도달하고, 합성 event가 Verification Repository의 commit이 되는 것까지 확인한다. 세 플랫폼 드라이버가 모두 Sealed를 통과한다.

드라이버 계약은 [`drivers/types.ts`](../e2e/drivers/types.ts)에 있고, 세 플랫폼의 정답·오답 fixture 여섯 개가 `e2e/fixtures/`에 있다. 각 fixture가 담은 판정과 재생할 때 주의할 점은 해당 플랫폼 문서를 따른다.

**네 계층이 모두 세 플랫폼에서 통과한다**(2026-08-26, 2026-10-04 재확인. 이 기록의 D는 Playwright 풀사이클이고 ego QA의 실행 기록이 아니다. ego QA는 이 기록의 D가 아니다. 실행 기록은 위 "ego QA" 절에 있다). CI가 도는 것은 Sealed와 GitHub write 둘이다. Contract Check는 로그인 세션과 headed 브라우저가 필요해 사람이 돌리고, ego QA는 사용자가 승인한 실행만 돌린다.

## Verification Profile은 실제 Chrome으로 띄운다

Playwright 번들 Chromium을 기본 설정으로 띄우면 **LeetCode 로그인이 Cloudflare Turnstile에 막힌다**(Error 600010). 원인은 두 가지 자동화 신호다.

- `--enable-automation` 기본 인자가 `navigator.webdriver`를 켠다.
- 번들 Chromium 자체가 흔한 자동화 지문이다.

그래서 `channel: "chrome"`으로 실제 Chrome을 쓰고 `ignoreDefaultArgs: ["--enable-automation"]`와 `--disable-blink-features=AutomationControlled`를 준다. 이러면 `navigator.webdriver`가 `false`가 되고 로그인 폼이 정상적으로 뜬다.

Sealed E2E는 이 조건이 필요 없다. 실제 플랫폼을 상대하지 않기 때문이며, CI에는 Chrome이 없으므로 [`support/extension.ts`](../e2e/support/extension.ts)는 계속 번들 Chromium을 쓴다.

## headless에서 확장을 로드하려면 채널을 명시해야 한다

Playwright의 `headless: true` 기본값은 `chromium_headless_shell`을 쓰는데 **그 바이너리는 확장을 지원하지 않는다.** service worker가 기동하지 않고 timeout으로만 드러나 원인이 보이지 않는다. `channel: "chromium"`을 명시한다.

## 절대 남기지 않을 것

fixture, log, screenshot 어디에도 두지 않는다.

- solution code 원문 (줄 수·길이·해시로만 남긴다)
- GitHub token, Coding Platform cookie와 session token
- 계정 식별자, 문제 설명 전문

alert layer의 UI 문구는 사용자 데이터가 아니므로 보존한다.
