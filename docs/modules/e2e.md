# e2e

빌드된 확장을 실제 Chrome에 로드해 제품 밖에서 검증하는 module이다. 캡처 도구, fixture, Verification Profile, Platform E2E Driver를 소유한다. 계층별 설명과 실행 절차는 [`docs/E2E.md`](../E2E.md), 플랫폼 계약과 실측값은 [`docs/platforms/`](../platforms/)를 따른다. 이 문서는 그 둘에 없는 비직관적 규칙만 담는다.

## Owns
- Platform E2E Driver([`drivers/`](../../e2e/drivers/))와 세 플랫폼이 함께 지키는 계약([`drivers/types.ts`](../../e2e/drivers/types.ts))
- 캡처 도구([`capture/`](../../e2e/capture/)) — 플랫폼별 제출 driver, recorder, redaction
- 실제 page에서 캡처한 sanitized DOM fixture와 검증용 풀이([`fixtures/`](../../e2e/fixtures/))
- ego QA 도구([`ego/`](../../e2e/ego/)) — 빌드 복사, 사전 확인, 제출 허가, 사후 판정 CLI와 ego 제출 스크립트. Playwright가 아니라 Node로 돈다. 판정 기댓값 표의 정본이다. 결정은 [ADR 0048](../adr/0048-ego-qa-for-live-submission-verification.md), 절차는 `/ego-qa` skill
  - [`stages.ts`](../../e2e/ego/stages.ts): 단계 순서, 단계별 언어·문제·기대 결과(`STAGE_PLAN`), 기준·이동 문제(`EGO_PROBLEMS`), 채점 제출 상한(`SUBMIT_CAP`), SWEA 화면 밖 줄을 단언하는 단계(`SWEA_OFFSCREEN_STAGES`)의 정본
  - [`submitGate.ts`](../../e2e/ego/submitGate.ts): 제출 허가의 발급·소비 규칙. 상한(run과 승인)·순서·judge 통과·`run`/`wrong` 관찰·확장 설정을 강제하는 유일한 곳이다. CLI는 [`ticket.ts`](../../e2e/ego/ticket.ts)(`ego:ticket`). 결정은 [ADR 0049](../adr/0049-ego-qa-submissions-through-approval-and-ticket.md)
  - [`stateStore.ts`](../../e2e/ego/stateStore.ts): 상태 파일·승인 파일의 프로세스 간 잠금과 승인 파일 형식. CLI는 [`approve.ts`](../../e2e/ego/approve.ts)(`ego:approve`, 메인 세션 전용)
  - [`submitLogic.ts`](../../e2e/ego/submitLogic.ts): code hash, 예제 대조(`dryRunVerdict`), 예제 상자 정리, 결과 문구 판정, 언어 control 값, 문제 URL. 브라우저 없이 테스트한다
  - [`pageOps.ts`](../../e2e/ego/pageOps.ts): ego `nodejs` 스크립트가 import하는 page 조작 층. 판단은 `submitGate`에 맡기고 page·확장을 읽고 누른다. 채점 제출 버튼과 SWEA 채점 확인은 `submitForGrading`만 누른다
- 확장 로드, route 가로채기, 확장 page 메시징, content script world·toolbar popup 메시징, Verification Profile, Verification Repository, 자격증명([`support/`](../../e2e/support/))

## Common changes
- 새 Coding Platform 추가 → [`drivers/`](../../e2e/drivers/)에 driver 파일 하나를 만들고 [`drivers/index.ts`](../../e2e/drivers/index.ts)에 한 줄로 등록한다. 등록한 것만 spec이 돈다.
- fixture 갱신 → `npm run e2e:capture`로 다시 캡처한다. 손으로 고치지 않는다. 실측이 아닌 fixture는 이 계층이 없애려는 문제 그 자체다.
- 실제 채점 제출을 하는 Playwright spec을 추가 → [`support/liveSubmitSpecs.ts`](../../e2e/support/liveSubmitSpecs.ts)에 더한다. 기본 실행(`npm run e2e`, CI)이 그 spec을 빼고 캡처 설정만 고른다. env guard만으로는 남은 env에 풀린다.
- ego QA의 단계나 기댓값을 바꿈 → [`ego/stages.ts`](../../e2e/ego/stages.ts)의 `STAGE_PLAN`, [`ego/judge.ts`](../../e2e/ego/judge.ts)의 `EXPECTED_COMMITS`와 [`docs/E2E.md`](../E2E.md)의 단계별 기댓값 표, `/ego-qa` skill의 단계 표를 같은 PR에서 맞춘다. 갈라지면 에이전트가 표와 다른 것을 제출한다.
- ego 제출 스크립트의 selector·결과 문구를 바꿈 → 실제 page(ego "solve-sync QA" profile)에서 **채점 제출 없이** 확인한 뒤 [`pageOps.ts`](../../e2e/ego/pageOps.ts)·[`submitLogic.ts`](../../e2e/ego/submitLogic.ts)의 주석에 날짜와 함께 적는다. page 열기·언어 선택·code 넣기·Run은 제출 횟수를 쓰지 않는다.
- 계층을 추가하거나 실행 조건을 바꿈 → [`docs/E2E.md`](../E2E.md)의 해당 절과 CI job 배선을 함께 본다.

```bash
npm run build && npm run e2e
```

`/e2e` skill이 계층 선택, 준비물 점검, 로그인 안내를 묶어 실행한다. 환경만 확인하려면 `npm run e2e:check`다.

`npm run e2e`는 secret 없이 도는 계층만 실행한다. 로그인 세션이나 실제 제출이 필요한 계층은 env guard로 스스로 건너뛰므로, 건너뛴 것을 통과로 읽지 않는다.

## Non-obvious
- 주의: **실제 page의 사실을 추측하지 않는다.** 사용자 Chrome은 세 플랫폼에 로그인돼 있으므로 로그인된 browser automation 도구로 직접 잰다. Playwright 로그인이나 채점 제출을 태우지 않고 selector, DOM 구조, sandbox 제약을 확인할 수 있다. 추측한 selector를 코드에 박는 것이 이 계층이 없애려는 문제 그 자체다.
- 주의: 그런 도구가 raw HTML이나 함수 소스를 돌려주면 안전 분류기가 막을 수 있다. `outerHTML` 대신 tag·id·class·text 같은 구조화된 필드로 뽑는다.
- 주의: 새 worktree에서 Playwright를 돌리기 전에 `npm run build`. `dist/`가 없으면 확장 로드가 test timeout까지 조용히 멈춘다.
- 주의: `.env`는 worktree 안에 있어야 한다. [`playwright.config.ts`](../../playwright.config.ts)가 `import.meta.dirname` 기준으로 읽으므로 주 디렉터리에 두면 조용히 무시된다.
- 주의: Playwright의 click과 wait는 기본적으로 test timeout까지 기다린다. 실제 page 조작에는 제한을 걸거나 상태를 먼저 단언한다 — 로그아웃 상태에서 10분씩 두 번 날렸다.
- 주의: **실패 단언에 그때 실제로 본 값을 담는다.** "제목이 없다"는 bot 차단과 page 구조 변경을 구분하지 못한다. `document.title`을 함께 찍자마자 원인이 드러났다.
- 주의: **제출 앞의 두 guard를 우회하지 않는다.** editor가 넣으려던 code를 실제로 들고 있는지 확인하는 것과, SWEA가 채점 제출 없이 먼저 실행해 예제와 대조하는 것이다. 둘 다 실제로 잘못된 제출을 여러 번 막았다.
- Why: 제출은 되돌릴 수 없고 SWEA는 횟수 상한이 있다. 이 계층에서 되돌릴 수 없는 것은 제출뿐이라 guard도 거기에만 둔다.
- 주의: **solution code는 editor DOM, 제출 결과 panel, hydration `<script>` 세 경로로 샌다.** 어느 것도 `<textarea>` 비우기로는 잡히지 않는다. 새 플랫폼을 추가하면 셋을 다시 확인한다. 저장 직전 검사는 마지막 문이지 첫 문이 아니다.

- 주의: background는 message type별로 발신 context를 가린다([ADR 0050](../adr/0050-sender-scoped-runtime-messages.md)). 확장 page(options)에서는 `content:accepted_detected`·`content:toast_action`을 보낼 수 없다. content script 쪽 message가 필요하면 [`support/contentScriptWorld.ts`](../../e2e/support/contentScriptWorld.ts)로 content script의 isolated world에서 보낸다.

- 주의: `e2e/ego/`의 CLI는 `node --import ./e2e/ego/register.mjs <파일>.ts`로 돈다. Node의 type stripping이 확장자 없는 상대 import를 풀지 못해 [`register.mjs`](../../e2e/ego/register.mjs)가 확장자를 붙인다. enum, namespace, parameter property처럼 type stripping이 지우지 못하는 문법을 이 폴더와 import하는 `src/shared` 파일에 쓰면 실행 때 깨진다(typecheck는 통과한다).
- 주의: run branch 이름(`e2e/run-{생성 시각 ms}-{uuid}`)이 sweep와 삭제의 범위다. `createRunBranch`·`sweepStaleRunBranches`·`deleteRunBranch`는 이 형식만 다루고 나이를 이름의 시각으로 잰다. Playwright 쪽 호출자도 같은 함수를 쓰므로 형식을 바꾸면 둘을 함께 본다. 사람이 만든 `e2e/...` branch를 지우지 않는 것이 이 형식의 목적이다.
- 주의: ego QA의 대상 저장소는 default branch 루트의 표식 파일(`.solve-sync-verification.json`)로 확인한다. 저장소 이름을 코드에 고정하지 않고 저장소가 스스로 말하게 한다.
- 주의: ego `nodejs` 스크립트는 별도 Node 런타임이라 환경 변수가 없고 working directory가 다르다. `pageOps.ts`는 절대 경로로, `register.mjs`를 먼저 import해야 불러진다. 그래서 `pageOps.ts`와 그것이 import하는 파일(`runState`·`stages`·`submitGate`·`submitLogic`)에는 Node 내장 모듈 말고 값 import를 두지 않는다. `src/`의 값을 import하면 ego 런타임에서 확장 코드 전체를 끌고 온다.
- 주의: `pageOps.ts`의 page 쪽 코드는 `pageScript` 하나에 모여 있다. ego의 `evaluate`는 함수 소스를 page로 보내므로 콜백이 바깥 변수를 못 본다. 가짜 page 테스트가 `op`로 응답하므로 새 조작은 `PageOp`에 op를 더한다.
- 주의: 제출 허가는 발급과 소비 두 문이다. 소비 기록은 버튼을 누르기 전에 상태 파일과 승인 파일에 쓴다. 순서를 바꾸면 누른 뒤 스크립트가 죽었을 때 제출을 세지 못해 상한을 넘길 수 있다.
- 주의: 상태 파일과 승인 파일은 `stateStore.ts`의 `updateRunState`·`updateRunAndApproval`로만 고친다. 잠금 안에서 **다시 읽고** 고쳐 쓴다. 함수 앞에서 읽어 둔 상태를 나중에 통째로 쓰면, 그사이 다른 프로세스가 소비한 허가가 되살아난다(PR #134 리뷰가 재현). 잠금 안의 일은 동기 함수로 둔다 — await를 넣으면 잠금을 오래 잡는다.
- 주의: 승인 파일과 잠금은 worktree 밖 `~/.solve-sync-ego/`에 있다. worktree를 바꿔도 같은 승인의 제출이 합산되게 하려는 것이다. 테스트는 `StorePaths`를 넘겨 임시 디렉터리를 쓴다.
- 주의: 잠금은 오래됐고 주인 pid가 죽은 것이 확인될 때만 치운다(`process.kill(pid, 0)`이 ESRCH). 주인을 알 수 없으면 기다리다 timeout으로 실패한다. 같은 기계 안에서만 맞다.
- 주의: page 안 guard·popup 판정을 바꾸면 [`pageScript.dom.test.ts`](../../e2e/ego/pageScript.dom.test.ts)에 회귀를 더한다. 이 파일은 happy-dom에서 실제 `pageScript`를 돌리고 click을 진짜 DOM 이벤트로 보낸다. `pageOps.test.ts`의 가짜 page는 `op`에 답할 뿐이라 page 안 실패를 놓친다.
- 주의: `pageScript`의 SWEA editor는 제품 bridge(`src/content/sweaEditorBridge.ts`의 `readSweaEditorCode`)와 같은 규칙(첫 비어 있지 않은 CodeMirror instance)으로 고른다. 확장이 commit할 값을 guard·hash가 봐야 하기 때문이다. bridge의 선택 규칙을 바꾸면 `pageScript`의 `sweaCodeHosts`도 같은 PR에서 맞춘다. 화면 밖 줄 관찰은 code를 가진 editor가 정확히 하나일 때만 값을 낸다.
- 주의: page 안 click guard(`armGuard`)는 허가 소비에 성공한 호출만 단다. 먼저 달면 같은 허가로 겹친 다른 호출의 정리가 guard를 지워, 이긴 호출의 click이 guard 없이 나간다(가짜 page 테스트가 잡았다).
- 주의: ego QA 스크립트는 code 원문, 문제 본문, token을 출력하지 않는다. 판정 실패 메시지에도 줄 수와 commit message(문제 제목·언어·revision)만 담는다. 출력을 늘릴 때 이 경계를 지킨다.

## Dependencies
- imports: 확장은 `dist/`의 빌드 산출물을 load한다. ego 단위 테스트의 가짜 DOM은 devDependency `happy-dom`이다(ego 런타임은 쓰지 않는다). 검증 보조용으로 `src/shared`의 policy·storage 값과 content의 Adapter helper·bridge protocol을 직접 import하는 곳이 있다. Playwright.
- imported by: 없다. vite 진입점에 걸리지 않아 확장 번들에 절대 포함되지 않으므로, 제품이 쓰지 않는 selector가 여기에만 존재할 수 있다.
- 타입: [`tsconfig.json`](../../e2e/tsconfig.json)으로 따로 검사한다. root `tsconfig.json`은 `types: ["chrome", "vitest/globals"]`라 Playwright 타입과 한 program에 섞을 수 없다.
- 계약 문서: [실행 절차와 계층](../E2E.md), [Coding Platform 공통 계약](../platforms/README.md), [Manual Validation](../MANUAL_VALIDATION.md)
