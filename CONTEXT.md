# solve-sync

solve-sync는 LeetCode, Programmers와 SWEA에서 Accepted 된 풀이를 사용자가 선택한 GitHub 저장소로 동기화하는 개인용 Chrome extension이다. 이 컨텍스트는 문제 풀이 제출, 동기화 대상, GitHub 반영 결과를 다루는 언어를 정의한다.

## 언어

**Coding Platform**:
사용자가 문제를 풀고 제출하는 외부 코딩 문제 서비스. solve-sync의 Coding Platform은 LeetCode, Programmers와 SW Expert Academy(SWEA)다.
_Avoid_: Problem platform, site, judge, provider

**Accepted Submission**:
Coding Platform에서 Accepted 판정을 받은 사용자의 제출. solve-sync에서는 GitHub 동기화 후보가 되는 제출을 뜻하며, 문제 자체를 푼 상태나 현재 editor 상태와는 구분한다.
_Avoid_: Solved problem, accepted problem, result

**Accepted Editor Snapshot**:
Programmers와 SWEA에서 Accepted 직후 현재 문제 페이지의 editor code와 화면 메타데이터에서 얻은 동기화 source. 제출 상세 기록이나 화면 캡처가 아니라 사용자가 Accepted를 받은 순간 solve-sync가 관찰한 editor 상태다.
_Avoid_: Accepted snapshot, submission detail, official submission, screenshot, cached code

**Sync Deduplication Key**:
하나의 Accepted를 두 번 commit하지 않기 위해 사용하는 기준값. **Accepted Signal 하나를 식별하며 풀이 code를 식별하지 않는다.** 같은 code를 다시 제출하면 다른 Accepted Signal이므로 commit이 생긴다. LeetCode만 예외로 플랫폼이 준 제출 번호를 쓰므로 Signal이 아니라 제출 레코드를 가리킨다. 같은 문제와 언어의 최신 풀이를 같은 파일로 덮어쓰는 기준과는 별개의 개념이다.
_Avoid_: Sync identity, submission identity, problem identity, file identity

**Sync Repository**:
사용자가 solve-sync Options에서 선택한 GitHub 저장소. solve-sync가 Solution File, Solution Catalog, Solution README를 반영하는 목적지다.
_Avoid_: Target repository, default repository, validation repository, local repository

**Sync Branch**:
Sync Repository 안에서 solve-sync가 commit을 반영하는 사용자가 선택한 branch. 존재하지 않는 branch는 자동 목적지가 아니다.
_Avoid_: Target branch, default branch, generated branch

**Solution File**:
Accepted Submission의 풀이 코드가 Sync Repository에 저장된 파일. 같은 문제와 언어의 새 Accepted Submission은 기존 Solution File을 최신 풀이로 갱신한다.
_Avoid_: Submission file, source file

**Solution Revision Number**:
같은 Coding Platform, problem, supported language의 Solution File이 Sync Branch에 실제 반영된 revision 번호. GitHub commit 성공으로 Sync Branch에 반영된 경우에만 증가한다.
_Avoid_: Attempt number, retry count, submission count

**Solution Catalog**:
Sync Repository 안에서 Coding Platform별로 동기화된 Solution File 목록과 풀이 진행 정보를 기록하는 기준 장부. Solution README는 이 장부에서 생성되며, 중복 처리, Sync History, Retry 상태의 기준 장부는 아니다.
_Avoid_: Platform solution catalog, README table, progress table, retry state

**Solution README**:
Coding Platform별 풀이 진행 상황을 보여주는 README. 사용자 작성 영역을 보존하면서 Solution Catalog에서 생성된 내용을 포함한다.
_Avoid_: Platform README, catalog, source of truth

**Sync History**:
Popup에 표시되는 최근 동기화 시도와 결과의 목록. GitHub에 반영된 정답 목록의 원천은 아니며, 사용자가 최근 상태를 이해하기 위한 기록이다.
_Avoid_: Sync record, platform catalog, processed submission

**Retry Bundle**:
GitHub commit 실패를 다시 시도하기 위해 로컬에 임시 보관되는 동기화 데이터 묶음. Retry 가능한 실패에만 존재하며 solution code가 포함될 수 있다.
_Avoid_: Retry payload, backup, sync history, permanent cache

**Coding Platform Adapter**:
한 Coding Platform의 관찰과 해석만 담당하는 구현체. Content에서는 route 확정, fresh Accepted 전이 판정과 Accepted event payload 조립을 담당하고, Background에서는 source 조회와 `acceptedSourceId` 생성을 담당한다. 공통 orchestration(억제 창, route lifecycle, GitHub commit)은 Adapter 밖에 있다.
_Avoid_: Platform handler, detector, plugin, strategy

**Accepted Signal**:
Coding Platform Adapter가 fresh Accepted 전이를 확정한 그 시점에 한 번 캡처한 불변 snapshot. Accepted event payload를 조립하는 유일한 입력이며, 조립 단계에서 DOM을 다시 읽지 않는다는 계약을 이 값이 대신한다.
_Avoid_: Detection result, accepted state, snapshot

**Sealed E2E**:
빌드된 확장을 실제 Chrome에 로드하되 Coding Platform 페이지 요청을 캡처 기반 로컬 fixture로 가로채 수행하는 자동 검증. 네트워크를 타지 않고 자격증명이 필요 없어 매 Pull Request에서 실행한다. 검증하는 것은 배선이지 플랫폼의 현재 DOM이 아니다.
_Avoid_: Mock e2e, offline test, integration test

**Live E2E**:
실제 Coding Platform 페이지를 열어 수행하는 검증. Contract Check와 실제 제출을 하는 ego QA, 그리고 ego QA가 대체하는 풀사이클이 여기 속한다. 로그인 세션이 필요하므로 CI에 배선하지 않는다.
_Avoid_: Real test, production test, smoke test

**Contract Check**:
제출하지 않고 실제 문제 페이지에서 Coding Platform Adapter가 의존하는 DOM 도달 가능성만 확인하는 Live E2E. 제출 상한과 계정 기록을 쓰지 않아 자주 실행할 수 있다. Accepted 결과 DOM은 제출이 있어야 나타나므로 이 검증의 범위 밖이다.
_Avoid_: Selector test, health check, monitoring

**GitHub write**:
확장 Options page에서 합성 Accepted event를 보내 플랫폼 페이지 없이 background orchestration을 태우고, Verification Repository에 실제로 생긴 commit을 GitHub API로 밖에서 확인하는 검증. 로컬은 `.env`, CI는 secret `E2E_GITHUB_TOKEN`과 var `E2E_GITHUB_REPOSITORY`로 돌며, 자격증명이 없으면 건너뛴다.
_Avoid_: GitHub smoke test, write test

**풀사이클**:
실제 계정으로 실제 채점 제출을 해서 Accepted 감지부터 Verification Repository의 commit까지 전 구간을 태우는 Playwright 기반 Live E2E. 제출은 되돌릴 수 없어 릴리스 전에 사람이 실행한다. ego QA로 대체되며 다음 PR에서 지운다([ADR 0048](docs/adr/0048-ego-qa-for-live-submission-verification.md)).
_Avoid_: Full e2e, live submit test

**ego QA**:
ego 브라우저의 전용 profile "solve-sync QA"에서 QA 에이전트가 실제 제출 검증(검증 공통 계약의 단계들)을 수행하는 Live E2E. 브라우저 조작은 에이전트가, 사전 확인과 사후 판정은 스크립트가 맡는다. Verification Profile이 아니라 ego의 profile을 쓴다. 실제 제출은 사용자가 플랫폼 하나 단위로 승인한 뒤에만 하며 플랫폼 사이는 순차로 실행한다.
_Avoid_: 에이전트 e2e, 브라우저 QA

**Run branch**:
검증 실행마다 하네스가 Verification Repository에 만드는 `e2e/run-{생성 시각 ms}-{uuid}` branch. 실행이 끝나면 지운다. 제품이 만드는 branch가 아니라 하네스가 만들므로 자동 생성 금지 규칙과 무관하다. ego QA에서는 확장의 Sync Branch로 설정된다.
_Avoid_: Test branch, temp branch

**Platform E2E Driver**:
검증 하네스 쪽의 플랫폼별 구현체. fixture, 기준 문제 URL, Contract Check 단언, 제출 조작을 제공한다. 제품 번들에 포함되지 않으며 제출 버튼처럼 제품이 쓰지 않는 selector는 여기에만 존재한다.
_Avoid_: Test adapter, platform helper, page object

**Verification Repository**:
검증이 commit을 만드는 전용 GitHub 저장소. 사용자의 Sync Repository와 분리된 별개 저장소이며 검증 외의 용도로 쓰지 않는다.
_Avoid_: Test repository, sync repository, sandbox

**Verification Profile**:
Live E2E가 사용하는 전용 Chrome user data directory. 사용자의 상시 프로필과 분리하며, 그 분리가 검증용 로그인 세션과 확장 상태를 실사용 브라우저에서 떼어 놓는다. 검증용 제출이 실사용 Sync Repository에 commit되는 것은 이 분리가 아니라 대상 저장소 확인이 막는다.
_Avoid_: Test profile, browser profile, headless profile
