# 실제 제출 검증은 Playwright 풀사이클 대신 ego 브라우저 QA로 한다

상태: Accepted. 채점 제출의 조작 주체(에이전트의 화면 조작 → 제출 스크립트)와 승인·제출 허가는 0049에 있다.

결정: [검증 공통 계약](../platforms/README.md#검증-공통-계약)의 D 계층(실제 제출로 Accepted가 실제 commit이 되는지 보는 검증)을 Playwright 풀사이클(`e2e/full-cycle.spec.ts`)에서 ego 브라우저 QA로 옮긴다. 브라우저 조작은 QA 에이전트([`/ego-qa`](../../.claude/skills/ego-qa/SKILL.md))가 하고, 사전 확인·사후 판정은 스크립트가 한다(`npm run ego:build`, `ego:preflight`, `ego:judge`).

- **환경.** ego-browser 0.6.3.17(Chromium 156)의 전용 profile "solve-sync QA"(`Profile 2`)에 `~/.solve-sync-ego/dist`를 unpacked로 설치한다. 확장 ID는 설치 경로에서 정해지므로 코드에 고정하지 않고 설치 경로로 찾는다. 검증할 빌드는 `ego:build`가 그 경로에 복사하고, 빌드 ID(`BUILD_ID`: commit sha, dirty 여부, 빌드 입력 fingerprint, dist 해시)를 같이 둔다. 이전 빌드를 재사용하는 옵션은 두지 않는다. `BUILD_ID`는 저장소 `dist/`와 배포 ZIP에는 넣지 않는다. 확장은 자기 빌드를 `chrome.runtime`으로 읽을 수 없어 이 파일을 확장 page에서 `fetch`로 읽는다.
- **실행 단위는 플랫폼 하나이고 플랫폼 사이는 순차다.** 확장이 하나라 background, storage, Sync Branch를 모든 플랫폼이 공유한다. 병렬로 돌리면 commit과 Sync History 판정이 섞인다. 실행마다 run branch(`e2e/run-{생성 시각 ms}-{uuid}`)와 nonce를 따로 만든다.
- **판정은 스크립트가 한다.** run branch의 commit 수, commit message의 revision, 변경 경로(제품의 README·Catalog 함수로 계산한 기대), nonce, 최신 파일의 줄 수와 내용 hash, Solution Catalog revision을 단계별 기댓값 표와 대조한다. 에이전트는 결과를 옮겨 적는다. 사전 확인이 실패하면 제출하지 않는다.
- **Auto Sync는 확장 설정이 이번 run을 가리키는 것을 되읽어 확인한 뒤에 켜고, 판정 뒤에 끈다.** 확인 전에 켜면 틀린 대상에 제출 결과가 써진다.
- **실제 제출은 사용자가 실행 단위를 승인한 뒤에만 한다.** 승인 내용은 플랫폼, 문제, 채점 제출 상한(실행당 6회), SWEA의 현재 제출횟수다. run branch는 승인 항목이 아니다 — 승인 뒤에 사전 확인이 만들고 보고에서 알린다. 서브에이전트는 사용자에게 물을 수 없으므로 메인 세션이 승인을 받아 위임하고, 위임에 없는 제출은 하지 않는다. 판정이 실패해도 다시 제출해 고치지 않는다.
- **Verification Repository는 저장소 쪽 표식 파일로 확인한다.** 환경 변수와 GitHub 응답의 저장소 이름이 같다는 것만으로는 부족하다 — 환경 변수가 실사용 Sync Repository를 가리켜도 둘은 같다. default branch 루트의 `.solve-sync-verification.json`이 그 저장소를 가리켜야 제출 앞의 모든 확인이 통과한다.
- **로그인, CAPTCHA, 2FA는 사람이 한다.** `handOff()`로 넘기고 멈춘다.
- **ego를 쓸 수 없으면 사람이 [수동 검증](../MANUAL_VALIDATION.md)으로 검증 공통 계약을 직접 수행한다.** 판정 스크립트(`ego:judge`)는 브라우저와 무관하므로 사람이 한 실행도 같은 기댓값 표로 판정할 수 있다.

이유: 풀사이클이 실제로 하는 일과 막히는 일이 맞지 않는다.

- 실제 Chrome이 `--load-extension`을 받지 않아 Chromium으로 내려가고, 로그인 프로필을 복사해 써야 했다(2026-08-25 실측, [E2E](../E2E.md)). ego는 설치된 확장이 있는 실제 browser profile이라 둘 다 필요 없다.
- 풀사이클은 PAT를 `chrome.storage`에 심어 Device Flow와 token refresh를 건너뛴다. ego profile은 GitHub App 연결을 사람이 한 번 마친 상태라 확장이 자기 인증 경로로 commit한다.
- 2026-11-29 실측(A0): 확장 reload는 `chrome://extensions` page의 `chrome.developerPrivate.reload`로 탭을 유지한 채 된다. 확장 page에서 `settings:read`·`settings:write`·`sync-history:read`가 된다. 네 플랫폼의 로그인 상태가 유지되고 LeetCode에 Cloudflare 확인이 없었다. Chromium 156에서 `Extensions.loadUnpacked`는 스크립트로 되지 않아 설치는 사람이 한 번 한다.

트레이드오프:

- **ego 버전에 묶인다.** 0.6.3.17에서 실측한 동작(reload, 확장 page 메시징)에 기대므로 ego를 올리면 이 절차를 다시 확인한다. 2026-11-30 ego lite 0.6.4.22에서도 reload와 확장 page 메시징이 됐다. ego가 없는 환경에서는 사람이 수행한다.
- **에이전트의 조작은 selector가 낡으면 깨진다.** 풀사이클은 `e2e/capture/drivers.ts`의 고정 selector를 썼다. 에이전트는 매번 page를 보고 조작하므로 유연하지만 결과가 실행마다 같다고 보장하지 못한다. 그래서 성공 판정을 조작이 아니라 GitHub의 상태에 둔다. 실행에서 쓴 조작은 기록으로 남기고, 안정된 조작은 이후 제출 스크립트로 굳힌다.
- **사전 조건이 하나 늘었다.** 확장의 GitHub App 설치 범위가 Verification Repository를 포함해야 한다. 포함하지 않으면 확장의 commit이 실패한다. 2026-11-29 A0 시점에는 포함하지 않았다. 그래서 제출 전 확인이 확장 자신의 token으로 저장소와 run branch를 읽을 수 있는지(`github:branches:list`, `github:connection:test`)를 강제하고, 못 읽으면 사람이 설치 범위에 추가하도록 멈춘다.
- **순차 실행이라 느리다.** 플랫폼 셋을 한꺼번에 돌릴 수 없다.
- 풀사이클은 이 결정과 같은 PR에서 지우지 않고 다음 PR([#125](https://github.com/zaehorang/solve-sync/issues/125))에서 지운다. 그때까지 두 경로가 공존한다. 2026-11-30 #125로 지웠고 지금은 ego QA만 남았다.
