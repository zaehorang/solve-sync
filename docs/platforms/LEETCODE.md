# LeetCode 연동 계약

> **Description**: LeetCode 전용 route, Accepted 감지, source 조회, 오류와 검증 계약을 정의한다. 공통 계약은 [Coding Platform 연동 계약](README.md)을 따른다.

이 문서는 **구현 계약**이다. 같은 연동을 그 기술을 모르는 사람이 검수할 수 있게 사용자 관점 동작으로 다시 쓴 명세가 따로 있고, 둘이 어긋나면 이 문서가 맞다. [정답 감지](../specs/leetcode/accepted-detection.md), [풀이 확보](../specs/leetcode/solution-source.md), [풀이를 확보하지 못했을 때](../specs/leetcode/source-failure.md), [저장 실패 다시 시도](../specs/leetcode/retry.md) 넷이고, 저장소 배치와 중복 방지는 세 사이트 공통이라 [저장 위치와 목록](../specs/common/repository-layout.md)과 [같은 풀이 중복 방지](../specs/common/duplicate-prevention.md)에 함께 있다.

## Route와 Accepted 감지

> **관찰 강도: 실증 2026-08-25.** 기준 문제로 정답·오답을 실제 제출해 캡처했다. 근거는 [`e2e/fixtures/leetcode/`](../../e2e/fixtures/leetcode/)의 `accepted.json`·`rejected.json`이다. 이 캡처는 정답·오답 각 1회씩이라 결과 panel이 두 번째 제출에서 재사용되는지는 보지 못했다. **2026-11-30 ego QA(run `leetcode-202611300149-133d`)가 오답 결과에서 두 번째 Accepted로 넘어갈 때 확인했다(첫 Accepted → 오답 → 두 번째 Accepted 순서이고, 첫 Accepted를 닫고 곧바로 다시 Accepted를 만드는 경우는 보지 않았다).** 결과 `h3` node는 새로 만들어지고, 그 바깥 panel container와 결과 탭 제목 node는 재사용된다(탭 제목 text가 제자리에서 바뀐다). 이 상태에서도 확장은 두 번째 Accepted를 감지했다. Wrong Answer 화면에는 `data-e2e-locator="submission-result"`가 없고 결과는 `h3`와 탭 제목에만 있다. **2026-11-30 ego QA(run `leetcode-202611300442-322f`)에서 0/66 통과 Wrong Answer의 결과 `h3` textContent는 `Wrong Answer0 / 66 testcases passed`였다**(testcase 수 node가 공백 없이 붙는다). `h3` text가 판정 단독이라고 가정하지 않는다.

### 실증된 판정 전이

**판정은 대기 text가 제자리에서 바뀌며 온다. node 추가가 아니다.** 두 캡처 모두 `characterData` mutation 하나로 왔다.

| 캡처 | 전이 | mutation |
| --- | --- | --- |
| 정답 | `Judging...` → `Accepted` | `characterData` |
| 오답 | `Pending...` → `Wrong Answer` | `characterData` |

대기 text는 `Pending...`과 `Judging...` 두 가지이고 둘 사이를 오간 뒤 판정으로 바뀐다. 정답 캡처는 `Judging...`에서, 오답 캡처는 `Pending...`에서 넘어갔다. 어느 쪽에서 넘어올지 고정으로 보지 않는다.

**이 page는 조용해지지 않는다.** 제출과 무관하게 `<head>`에 style tag가 계속 삽입돼 idle 상태에서도 초당 약 30개의 mutation이 발생한다. 침묵 기반으로 채점 완료를 판정할 수 없다. 채점 중간에 몇 초씩 조용해지는 polling 간격도 있어 침묵을 완료로 착각하기 쉽다.

**결과 text를 문자열 검색으로 찾으면 안 된다.** 문제 page에는 `Accepted 23,208,748/40M` 같은 통계 copy가 있어 제출 전부터 `Accepted`가 DOM에 들어 있다. 실제로 이 방식으로 캡처했을 때 판정이 오기 전에 신호가 걸려 `Judging...` 상태에서 멈춘 fixture가 만들어졌다. 위 표의 **전이**를 봐야 한다. 이 판정 방식은 캡처 도구([`e2e/capture/runCapture.ts`](../../e2e/capture/runCapture.ts)의 `verdictArrived`)에 그대로 들어 있다.

**page에 Monaco editor가 둘 있다.** `monaco.editor.getEditors()`가 2개를 돌려주고 순서는 보장되지 않는다(실측 2026-08-25). `[0]`을 풀이 editor로 가정하면 엉뚱한 editor에 코드가 들어가 이전 내용이 그대로 제출된다 — 컴파일되는 풀이가 `Compile Error`로 돌아온 캡처가 실제로 나왔다. **크기로 고르는 것도 안 된다.** page 로드 직후에는 아직 배치되지 않아 두 editor가 25px과 0px로 나온다. 구분자는 model의 language다 — 풀이 editor는 선택한 언어(`cpp`)이고 다른 하나는 테스트케이스 입력이라 `plaintext`다. 제품 content script는 LeetCode에서 code를 읽지 않으므로(GraphQL이 source of truth) 이 문제는 캡처 자동화에만 해당한다.

**제출 결과 panel은 제출한 code를 다시 그린다.** 판정 text가 오는 바로 그 node 안에 `Code` section이 있고 거기에 방금 제출한 source가 줄 번호와 함께 렌더된다. 그 panel을 통째로 버리면 판정도 함께 사라지므로, 캡처는 제출한 code의 줄을 redaction 대상으로 등록해 UI 문구는 남기고 code만 지운다. page의 hydration `<script>`에도 직전 제출 code가 JSON으로 들어 있어 함께 버린다.

**editor에 쓴 값이 나중에 덮어써진다.** page가 뜬 뒤에도 저장해 둔 직전 풀이를 editor에 복원하는데, 그 복원이 우리가 쓴 값보다 늦게 오면 editor가 조용히 예전 code로 돌아간다. 써 넣고 되읽어 값이 유지되는지 확인해야 한다.

이것은 adapter가 결과 text 후보를 한 번 더 선별하는 이유이기도 하다. 아래 규칙이 그 선별이다.

- 지원 route는 `/problems/{titleSlug}`다. Accepted 후보마다 현재 URL에서 `titleSlug`를 다시 추출한다.
- 짧은 결과 text인 `Accepted`와 `Accepted {passed} / {total} testcases passed`를 Accepted 신호로 사용한다. 세 플랫폼 중 유일하게 **결과 text 후보인지 선별하는 단계가 하나 더 있다.** 문제 page에 `Acceptance Rate` 같은 일반 copy가 많아 단어 일치만으로는 결과와 구분되지 않기 때문이다.
- `Wrong Answer`, `Runtime Error`, `Compile Error`, `Time Limit Exceeded`, `Memory Limit Exceeded`, `Pending`, `Judging`, `Not Accepted`가 포함된 결과는 제외한다.
- `Accepted Submissions`, `Accepted Solutions`, `Acceptance Rate` 같은 일반 page copy는 제외한다.
- DOM은 Accepted event 감지에만 사용하고 solution code나 problem metadata의 source of truth로 사용하지 않는다.
- Non-Accepted 경로에서는 GraphQL source 조회 자체를 시작하지 않는다.

## 검증 기준 문제

`https://leetcode.com/problems/two-sum/`.

`acceptedSourceId`가 플랫폼 공식 submission ID라 같은 code를 다시 제출해도 새 값이 나온다. 다만 그 값이 가리키는 것은 Accepted Signal이 아니라 **제출 레코드**이므로, 목록 반영이 늦어 직전 제출을 집어 들면 이미 처리한 값이 나온다([ADR 0041](../adr/0041-sync-deduplication-key-identifies-accepted-event.md)). 나머지 두 플랫폼은 감지 시각을 쓰므로 이 갈림이 없다. Page 구조는 셋 중 가장 안정적이다.

바꾸면 이전 캡처와의 비교가 끊기므로 [`e2e/capture/baseProblems.ts`](../../e2e/capture/baseProblems.ts)와 함께 고친다.

## Accepted Submission source

- Background는 content event의 `titleSlug`를 기준으로 현재 브라우저 로그인 session을 사용해 problem metadata와 최신 Accepted Submission detail을 조회한다.
- GraphQL API를 우선 사용하며 query와 response parsing은 LeetCode client 모듈에 중앙화한다.
- Solution code와 language는 조회된 Accepted Submission을 source of truth로 사용한다.
- Accepted Submission code를 가져오지 못하면 GitHub commit을 만들지 않는다.
- **조회한 제출이 방금 그 제출이라는 보장은 없다.** **Accepted만 걸러진 최근 제출 목록**을 최대 20건 받아 pending이 아닌 첫 항목을 고르며, content event의 detection time과 대조하지 않는다. 대개 방금 것이 맨 앞이지만, 목록 반영이 늦으면 직전 Accepted가 올라간다.
- **language도 그 제출에서 온다.** 화면에서 고른 language가 아니므로 둘이 다를 수 있고, 그때 Solution File은 조회된 제출의 language 폴더에 생긴다.
- `acceptedSourceId`는 LeetCode submission ID를 사용한다. 플랫폼이 공식 ID를 노출하는 유일한 경우라 감지 시각으로 이벤트를 구분하지 않는다.

`content:accepted_detected` payload는 `codingPlatform: "leetcode"`, `titleSlug`, `pageUrl`, `detectedAt`을 포함한다. 이 값들은 같은 route-bound fresh Accepted event에서 확정한다.

## Database 문제와 SQL 방언

[ADR 0043](../adr/0043-sql-dialects-as-separate-supported-languages.md)에 따라 `mysql`, `oracle`, `postgresql`, `mssql`을 지원한다.

**실측 (2026-09-29, 제출하지 않음).** GraphQL `languageList`가 돌려주는 SQL 관련 항목은 다음과 같다.

| `name` | `verboseName` | supported language |
| --- | --- | --- |
| `mysql` | `MySQL` | `mysql` |
| `oraclesql` | `Oracle` | `oracle` |
| `postgresql` | `PostgreSQL` | `postgresql` |
| `mssql` | `MS SQL Server` | `mssql` |
| `pythondata` | `Pandas` | 지원하지 않음. `unsupported_language` |

LeetCode client는 `lang.verboseName`, `lang.name`, `langName` 순서로 읽는다. alias 정규화가 공백을 지우므로 `MS SQL Server`는 `mssqlserver`가 되어 `mssql`과 별개 alias로 등록했다. 양쪽 표기는 `languageRegistry.test.ts`와 `client/leetcode.test.ts`가 검증한다.

**실제 제출로 확인 (2026-09-29, MySQL 한 방언).** 새 빌드에서 175 Combine Two Tables를 MySQL로 제출해 Accepted(8/8)를 받았고(submission id 2156862594) solve-sync toast가 `GitHub에 동기화됨 · Combine Two Tables, MySQL`을 표시했다. Database 문제도 일반 문제와 같은 Accepted 감지와 제출 상세 조회 흐름으로 sync된다. 저장 경로는 toast link가 closed shadow DOM이라 직접 읽지 못했다. 경로를 실측한 것이 아니며, 경로 형식은 단위 테스트가 고정한다.

**alias만 실측에 근거한다.** Oracle, PostgreSQL, MS SQL Server는 제출하지 않았고 language list 실측(위 표)에 근거한 alias만 있다. 이 방언들의 Accepted sync는 확인되지 않았다.

## 오류 계약

- 로그인 만료나 browser session 문제는 `leetcode_auth_required`로 normalize한다.
- 네트워크 자체가 끊긴 실패는 `leetcode_fetch_failed`가 아니라 공통 코드 `network_failed`로 normalize한다. 사용자에게는 세 번째 문구가 보인다.
- Problem metadata 또는 Accepted Submission 조회 실패는 `leetcode_fetch_failed`로 normalize한다. 오류 표에서 `retryable: true`지만 **사용자가 다시 시도할 수는 없다.** 이 실패는 Retry Bundle이 만들어지기 전 단계라 popup에 retry action이 나타나지 않고, 대신 Retry Bundle이 없다는 안내가 붙는다. 다시 올리려면 문제를 다시 제출해야 한다.
- Run이나 Wrong Answer 뒤 stale Accepted를 재사용해 위 오류가 발생하지 않아야 한다.

## 자동 검증

Vitest에서 다음을 검증한다.

- 지원/비지원 route와 `titleSlug` parsing
- `src/content/platforms/leetcode.test.ts`가 route와 Accepted 결과 text 판정을 덮고, `src/content/platforms/contract.test.ts`가 세 Adapter 공통 계약을 덮는다.
- Accepted 결과 text와 제외 pattern
- `childList.addedNodes`와 non-Accepted → Accepted `characterData` transition
- stale Accepted target에 Run, Wrong Answer, panel close 또는 unrelated node가 추가돼도 event 0회
- hidden Accepted 후보와 removed Accepted node 제외
- traversal depth, text length와 candidate count cap
- 같은 render burst는 first event 하나만 전달
- route 변경 시 억제 창 초기화, 새 route event에는 현재 `titleSlug`와 URL 사용. 이미 전달한 event는 회수하지 않는다([ADR 0037](../adr/0037-immediate-accepted-delivery-with-suppression-window.md))
- GraphQL metadata/Accepted Submission parsing과 submission ID 기반 deduplication
- auth/fetch 실패 normalization

`e2e/sealed.spec.ts` + `e2e/drivers/leetcode.ts`가 프로덕션 빌드 산출물을 실제 Chrome에 로드해 캡처에서 온 `Judging... → Accepted` 제자리 교체가 Sync History까지 도달하는지 본다. 뼈대 page에 `Acceptance Rate`·`Accepted 23,208,748/40M` 같은 일반 copy를 함께 두어 그것이 판정으로 걸리지 않는 것도 같은 실행에서 본다.

`e2e/contract.spec.ts`는 실제 `/problems/two-sum/`을 열어 판정 규칙이 실제 page 문구와 아직 맞물리는지 본다. 이 플랫폼은 공개 route라 로그인이 필요 없어 셋 중 가장 싸게 자주 돌릴 수 있다. **headed로만 된다** — headless는 Cloudflare가 막는다(2026-08-25 실측).

실제 제출 → GraphQL source 조회 → 실제 commit은 D 계층인 ego QA([E2E](../E2E.md#ego-qa))가 실증한다. 2026-08-26에는 지금은 지운 Playwright 풀사이클로 실증했다. commit된 code에 실행마다 붙는 nonce가 들어 있어 stale Accepted 재사용이면 그 자리에서 드러난다.

**GitHub write 계층은 이 플랫폼을 돌지 않는다.** code도 제목도 background가 GraphQL로 조회하고 그 조회에는 플랫폼 로그인 세션과 실제 제출 기록이 필요해, 합성 payload로는 `leetcode_fetch_failed`로 끝난다(2026-08-25 실측). 그 경로는 ego QA(D 계층)가 실증한다.

**ego QA 실측(2026-11-30, run `leetcode-202611300149-133d`, BUILD_ID `a7ef1d5 src=c6055ce486bc`): 부분 실증이었다.** 실제 제출 → GraphQL source 조회 → 확장의 GitHub App token commit이 Python3 rev 1·rev 2와 Java rev 1에서 통과했다(nonce·hash·줄 수 일치). 이어서 Java commit 약 45초 뒤의 C++ Accepted는 감지됐지만 ref update가 non-fast-forward로 거절돼 `github_conflict_failed`가 됐고 commit되지 않았다. 원인으로 의심한 branch ref 응답의 브라우저 HTTP cache는 [ARCHITECTURE](../ARCHITECTURE.md)의 `no-store` 규칙으로 막았지만 가설이다. 그 수정 뒤 2026-11-30 A2.5 재실행(run `leetcode-202611300512-1d71`, BUILD_ID `aeffa83 src=e3c6fba27806`)은 7단계 모두 통과했다. Accepted 5회가 모두 synced였고 non-fast-forward는 재발하지 않았다. 그중 Java·C++·이동 문제 3회는 앞 Accepted의 synced를 관찰한 뒤 21~24초 만에(제출 시각끼리 약 32~34초) 이어서 냈다. `no-store` 없는 비교군이 없어 원인이 HTTP cache였다는 것은 확정이 아니다.

**Run을 연달아 누르면 결과 대신 rate limit 문구가 뜬다(2026-11-30 실측, ego "solve-sync QA" profile).** Run 결과 node(`[data-e2e-locator="console-result"]`)는 Run마다 지워지고 새로 생기며, 실행 중에는 Run 버튼에 `cursor-not-allowed`가 붙는다. Run이 끝난 직후 다시 누르자 새 결과 node 없이 "You are submitting too frequently. Please try again later" 문구가 떴다. 30초 쉰 뒤 연속 두 번은 둘 다 결과가 왔다. A2.5 재실행(2026-11-30, run `leetcode-202611300512-1d71`)에서는 실행 내내 이 문구가 뜨지 않았다(Accepted 9초 뒤 Run, 앞 synced 관찰 뒤 21~24초에 낸 연속 제출 3회 포함). 문구가 뜬 실측 조건은 Run 직후 Run뿐이다. ego 제출 스크립트(`e2e/ego/pageOps.ts`)는 이 문구가 떠 있으면 채점 제출을 누르지 않는다.

## 수동 검증

[공통 수동 검증 골격](README.md#검증-공통-계약)을 먼저 실행하고 다음을 추가로 확인한다.

1. `/problems/{titleSlug}` 문제를 열고 실제로 선택 가능한 지원 언어로 Accepted를 만든다.
2. Test branch에 `leetcode/README.md`와 `leetcode/.leetcode-sync/index.json`이 solution file과 같은 commit에 포함됐는지 확인한다.
3. Wrong Answer 제출에서 sync가 없을 뿐 아니라 **source 조회 오류 toast도 나타나지 않는지** 확인한다. LeetCode만 실패 시 GraphQL 조회 경로가 있어 stale Accepted를 재사용하면 여기서 드러난다.
4. SPA navigation으로 다른 문제에 이동해 Accepted를 만들고 현재 `titleSlug`와 path만 사용되는지 확인한다.
5. **SQL.** MySQL은 2026-09-29에 175 Combine Two Tables로 확인했다(위 "Database 문제와 SQL 방언" 절). 남은 항목은 저장소의 `leetcode/mysql/0175_combine_two_tables.sql` 경로 확인과 Oracle·PostgreSQL·MS SQL Server 제출이다. 결과는 같은 절에 반영한다.
