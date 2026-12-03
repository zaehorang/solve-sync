# solve-sync Agent Guide

이 파일은 AI coding agent를 위한 입구다. 저장소가 어떻게 나뉘어 있고 무엇을 먼저 읽어야 하는지, 그리고 구현 중 절대 놓치면 안 되는 규칙만 담는다. 제품 명세와 작업 절차는 여기 복제하지 않고 해당 문서를 가리킨다.

규칙 문서는 이 파일 하나와 여기서 가리키는 문서들이다. `CLAUDE.md` 같은 도구별 이름의 사본이나 symlink를 두지 않는다. 규칙을 두 파일로 나누면 반드시 어긋난다. Claude Code는 `AGENTS.md`를 자동으로 읽지 않으므로 작업을 시작할 때 이 파일을 직접 읽는다.

solve-sync는 LeetCode, Programmers와 SWEA에서 Accepted 된 풀이를 사용자가 선택한 GitHub 저장소로 동기화하는 Chrome extension이다. 배포는 Chrome Web Store와 GitHub Release ZIP(Chrome에서 Load unpacked로 설치) 두 경로다([ADR 0046](docs/adr/0046-chrome-web-store-alongside-release-zip.md)).

## 저장소 구조

저장소는 두 묶음으로 나뉜다. 질문이 "무엇을 만드나"면 `docs/`, "코드가 어디 있나"면 나머지다. 작업 절차는 이 파일의 "작업 방식"에 있다.

| 묶음 | 경로 | 담는 것 |
|---|---|---|
| 제품 정본 | [`docs/`](docs/README.md), [`CONTEXT.md`](CONTEXT.md) | PRD, ARCHITECTURE, ADR, 플랫폼 계약, 동작 명세, UI 규칙, 검증 절차, 배포·보안 문서, 코드 폴더별 module 문서(`docs/modules/`), 도메인 용어 |
| 코드 | `src/`, `e2e/`, `scripts/`, `manifest.json`, `vite.*.ts` | 확장 소스, Playwright 검증, 빌드·검증 도구, CI secret gate(`scripts/secret_gate/`) |

도구가 위치를 정하는 것은 그 자리에 둔다. `.claude/`는 Claude Code skill, `.github/`는 CI와 PR·Issue 템플릿이다. 개인 작업 계획과 메모는 `.local/`에 두며 추적하지 않는다. 배포 ZIP은 `dist/`만 담으므로 문서는 어디에 있어도 사용자에게 가지 않는다.

## 무엇을 먼저 읽나

1. 작업을 시작할 때: 이 파일.
2. 코드 폴더를 고치기 전에: [`docs/modules/`](docs/modules/README.md)에서 그 폴더의 문서. `src/background`면 `docs/modules/background.md`다.
3. 제품 동작을 바꾸기 전에: 아래 Source of Truth에서 해당 정본.
4. 문서를 추가할 때: [`docs/README.md`](docs/README.md)에서 종류별 자리를 찾고, 그 폴더 README의 형식을 따른다. ADR은 [`docs/adr/README.md`](docs/adr/README.md), 용어는 `CONTEXT.md`의 기존 항목 형식이다.
5. CI secret gate에 막혔을 때: commit을 되돌리는 것으로는 부족하다. 값을 회수(token 폐기)하고 history에서 지운다. 규칙은 `scripts/secret_gate/policy.py`에 있다.

## Source of Truth
- 제품 범위, 사용자 흐름, 성공 기준은 `docs/PRD.md`를 따른다.
- 설계 결정과 tradeoff는 `docs/adr/`의 ADR 파일을 따른다. 목록과 다음에 쓸 번호는 `docs/adr/README.md`에 있다.
- 런타임 구조, 데이터 흐름, storage, messaging, error model은 `docs/ARCHITECTURE.md`를 따른다.
- 코드 폴더별 소유 책임과 변경 절차는 `docs/modules/`를 따른다. 제품 규칙의 정본은 아니며 위 문서들을 링크한다.
- Options, Popup, Toast UI와 문구/접근성 규칙은 `docs/UI_GUIDE.md`를 따른다.
- 수동 검증 절차는 `docs/MANUAL_VALIDATION.md`, 자동 검증은 `docs/E2E.md`를 따른다.
- Coding Platform별 route 출처, Accepted 감지 방식, solution code source, `acceptedSourceId` 형식, 오류 코드는 `docs/platforms/`를 따른다. 공통 계약과 플랫폼 사이의 차이는 `docs/platforms/README.md`에 있고, 플랫폼 문서는 공통과 다른 것만 적는다.
- 사용자 관점의 관측 가능한 동작 명세는 `docs/specs/`, 구현 계약은 `docs/platforms/`를 따른다. 둘이 어긋나면 구현이 무엇을 하는지는 `docs/platforms/`가 맞고, 그것이 옳은 동작인지는 `docs/specs/`의 열린 질문으로 올린다([규칙](docs/specs/README.md)).
- 도메인 용어의 정의와 표기는 `CONTEXT.md`를 따른다.
- Store 제출 조건과 Release Gate는 `docs/CHROME_WEB_STORE.md`, Listing·Privacy 답변은 `docs/STORE_SUBMISSION.md`, GitHub App 등록은 `docs/GITHUB_APP_SETUP.md`, 수집 데이터와 보안 제보는 `PRIVACY.md`와 `SECURITY.md`를 따른다.
- `docs/README.md`는 문서 지도다. 정본이 아니며 어느 문서를 읽을지만 알려준다.
- `docs/investigations/`는 source of truth가 아니다. 아직 재현되지 않은 증상, 원인 가설과 재현 시 수집할 근거만 기록한다. 가설을 확정된 Known Issue나 제품 계약처럼 쓰지 않는다.
- `.local/`의 계획은 source of truth가 아니다. 계획과 `docs/`가 다르면 `docs/`가 맞다. 계획이 정책 변경을 요구하면 해당 정본을 먼저 고친 뒤 계획을 따른다.
- 이 파일과 `docs/`가 충돌하면 먼저 관련 `docs/`를 확인하고, 실제 정책 변경이 필요하면 해당 문서를 source of truth로 수정한다.

## 강제 규칙

아래 규칙은 장치가 검사한다. 장치의 에러 메시지를 따른다. 장치(`scripts/verify_repo_rules.mjs`)는 `src/`, `e2e/`, `scripts/`, `docs/` 트리와 루트의 `package.json`·`.github/workflows/ci.yml`만 읽는다. 트리 안의 symlink는 따라가지 않는다. 최상위 검사 경로가 symlink여도, symlink로 건 폴더 안도 검사하지 않는다. 두 루트 파일은 경로 요소(`.github`·`workflows` 폴더 포함) 중 하나라도 symlink면 읽지 않고 Node 하한 검사를 실패로 알린다(`package.json`이 아예 없는 트리만 검사를 건너뛴다). 대상이 없는(끊어진) symlink는 sibling test·module 문서 같은 필수 파일로 치지 않지만, markdown 검사에서는 이름으로 잡는다. 규칙마다 실패해야 하는 입력은 `scripts/verify_repo_rules.test.mjs`에 있다. build 결과물을 보는 규칙은 `scripts/verify_extension_build.mjs`가 `npm run build` 마지막 단계에서 검사하고, 실패 입력은 `scripts/verify_extension_build.test.mjs`에 있다.

| 규칙 | 장치 | 증명 |
|---|---|---|
| 코드 폴더(`src/`, `e2e/`, `scripts/`) 안에 markdown(`.md`·`.markdown`, 대소문자 무관)을 두지 않는다. 대신 폴더 설명은 `docs/modules/<폴더>.md`에, 그 밖의 문서는 `docs/README.md`의 자리에 둔다 | `scripts/verify_repo_rules.mjs` · `npm test` | `1c8a7cf`(#119) tree의 `src/*/AGENTS.md`·`e2e/AGENTS.md` 6건에서 실패. 테스트: 대문자 확장자·`.markdown`, 규칙 밖의 읽을 수 없는 폴더 |
| `src/shared`·`src/background`의 로직 파일에 테스트 없이 두지 않는다. 대신 같은 디렉터리에 `<모듈>.test.ts`를 둔다 | `scripts/verify_repo_rules.mjs` · `npm test` | `9ef8d90`(#28) tree의 `languageRegistry.ts`·`githubAppConfig.ts`에서 실패(#30이 메웠다). 테스트: sibling 없는 로직 파일 |
| 코드 폴더(`src/` 바로 아래 폴더, `e2e`)를 module 문서 없이 두지 않는다. 대신 `docs/modules/<폴더>.md`와 `docs/modules/README.md` 표의 행을 같은 PR에서 더한다 | `scripts/verify_repo_rules.mjs` · `npm test` | 재현: #71(`c365716`)이 `e2e/`를 module 문서 없이 더한 상태(HEAD에서 `e2e.md`와 표 행 제거)에서 실패. 테스트: 표 칸 공백 차이 |
| ADR 번호를 재사용하거나 `docs/adr/README.md`의 목록·다음 번호를 빼먹지 않는다. 대신 새 ADR과 같은 commit에서 목록 행(같은 번호의 파일을 한 번만 링크)과 "다음에 쓸 번호"를 갱신하고, 폐기한 번호는 "번호 구멍"에 적는다 | `scripts/verify_repo_rules.mjs` · `npm test`. 재사용은 현재 트리만 본다: 같은 번호의 파일 둘, 지금 "번호 구멍"에 적힌 번호의 파일. 구멍 목록에서 번호를 지우고 다시 쓰거나, 파일과 행을 함께 지운 번호를 다시 쓰면 잡지 못한다 | `9ef8d90`(#28) tree(목록이 없어 #30이 메웠다)에서 실패. 재현: HEAD에 `0048`을 목록 없이, 구멍 번호 `0031`을 재사용해 더하면 4건으로 실패. 테스트: 다른 번호의 파일을 가리키는 행, 중복 행, CRLF README, 구멍 번호 재사용 |
| content script에서 GitHub API를 직접 호출하지 않는다. 대신 GitHub 호출은 background service worker의 client에 두고 content는 background 메시지로 요청한다([ADR 0011](docs/adr/0011-external-api-clients-in-background.md)) | `scripts/verify_extension_build.mjs` · `npm run build`. manifest `content_scripts`가 가리키는 bundle 전부(SWEA MAIN world bridge 포함)에서 `api.github.com` 문자열을 찾는다. 부분 문자열 검사라서 호출이 아닌 로그·링크 문자열이나 `api.github.com.example` 같은 다른 host도 막는다(오탐). background bundle은 보지 않는다. 검사 범위 밖: `content_scripts`에 선언하지 않고 `web_accessible_resources`로 노출해 페이지에 주입하는 JS(지금 manifest에는 없다), `api.github.com`이 아닌 GitHub API host(`uploads.github.com`, GHES의 `/api/v3` 등), 문자열을 나눠 조립한 URL | 재현: `src/content/index.ts`·`src/content/sweaEditorBridge.ts` 끝에 각각 `console.info("https://api.github.com/repos");`를 넣고 `npm run build`하면 해당 bundle 이름으로 실패. 문자열 리터럴만 두면 Vite가 지워 통과하므로 build 뒤에도 남는 입력을 쓴다. 테스트: bridge bundle, 대소문자, background bundle·`github.com` 링크는 통과, 한 선언의 JS 여러 개·중복 경로·CSS만 있는 선언, `verifyDist`가 세 번째 bundle까지 검사 |
| Node 하한을 `package.json` `engines.node`와 `ci.yml` `node-version` 중 한 곳만 바꾸지 않는다. 대신 `engines.node`를 `>=<하한>` 하나로 적고 `ci.yml`의 모든 `actions/setup-node` step의 `with.node-version`을 같은 commit에서 그 값으로 맞춘다 | `scripts/verify_repo_rules.mjs` · `npm test`. YAML 파서 의존성 없이 block style의 `jobs.<id>.steps[]`만 따라가 setup-node step마다 `with.node-version`(따옴표 키 포함)을 본다. 한 step이라도 빠지거나 다르면 실패한다. `-`만 둔 줄이나 `-` 뒤 공백·주석으로 연 step도 `-`의 열로 나눠 본다. 따라가지 못하는 형태(flow style job·steps·step·`with`, alias·anchor, merge key, 중첩 sequence, 같은 줄에 없는 `uses` 값, 어긋난 들여쓰기)는 건너뛰지 않고 실패로 알린다. matrix 표현식은 값을 해석하지 않아 불일치로 알리며, `ci.yml` 밖의 workflow는 보지 않는다 | `81c98d3`(#30) tree(`engines` 없이 `node-version: 24`)에서 실패. 재현: HEAD에서 e2e job(89행)만 `"node-version": 22`로 바꾸거나 그 줄을 지우면 1건, `engines`만 `>=26`으로 바꾸면 2건으로 실패. 테스트: 두 job workflow에서 따옴표 키 불일치·한 job 누락, steps와 같은 열의 sequence, flow style, `-`만 둔 줄·공백 두 칸·주석으로 연 step, 읽지 못하는 형태, `>=` 아닌 range, ci.yml·setup-node 없음, `package.json`·`workflows` symlink |

## 판단 규칙

장치로 판정할 수 없는 규칙. 아래 예시와 같은 실수를 하지 않는다. 장치가 일부만 보거나 장치의 실패 증명을 아직 남기지 않은 규칙도 여기 두고, 이유 칸에 그렇게 적는다. 실제 실패 예시가 `—`인 행은 아직 기록된 실패가 없다.

### 작업 방식

| 규칙 | 장치가 안 되는 이유 | 실제 실패 예시 |
|---|---|---|
| `main`에 직접 commit하지 않는다. `{type}/{slug}` branch에서 작업하고 PR로 전달한다. type은 conventional commit type과 같다(`feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci`). PR 본문은 `.github/PULL_REQUEST_TEMPLATE.md`를 따른다. | branch 이름과 PR 본문이 형식을 따랐는지, 무엇을 담았는지는 판단이 필요하다. main 보호는 저장소 ruleset(이 저장소 밖 설정)이 맡는다 | — |
| worktree는 필수가 아니다. 여러 agent가 병렬로 작업할 때는 같은 디렉터리의 branch를 갈아타면 서로의 작업이 깨지므로 worktree를 나눈다. e2e를 돌릴 worktree에는 `.env`를 복사한다. 주 디렉터리에서 `gh pr merge --delete-branch`를 돌리면 worktree와 그 안의 `.env`·`dist/`까지 함께 지운다. 추적하지 않는(gitignore되지 않은) 파일이 있으면 worktree와 로컬 branch 삭제를 건너뛰므로, 그때는 `git worktree remove` → `git branch -D` 순서로 정리한다(gh 2.101.0, 2026-10-04 실측). | worktree를 나눌지는 병렬 작업 여부에 달린 판단이다. merge 뒤 정리 순서는 작업 중에 실행하는 명령이라 결과물에 흔적이 남지 않는다 | — |
| 계획 승인은 파일 변경 승인이 아니다. commit, push, PR 생성은 사용자가 요청하거나 승인한 범위에서만 한다. | 무엇을 승인받았는지는 대화에만 있다 | — |
| 변경 전에 관련 `docs/`를 먼저 읽고, docs와 구현이 어긋나면 사용자에게 알린다. 플랫폼 page를 조사하기 전에 `docs/platforms/`를 grep한다. 이미 실측된 사실이 있을 수 있다. | 문서를 먼저 읽고 grep했는지는 결과물에 남지 않는다. 어긋남의 판정도 판단이다 | — |
| 산문은 한국어, 식별자와 도메인 용어는 원문이다. 도메인 용어는 `CONTEXT.md`의 표기를 따르고 새 번역어를 만들지 않는다. 사용자에게 보이는 UI 문구는 `docs/UI_GUIDE.md`의 locale 규칙을 따른다. | 언어와 용어 표기가 맞는지는 판단이 필요하다 | — |
| 치환 기반 편집(`sed`, python `str.replace`)은 반영됐는지 확인한다. 조용히 no-op되면 그 뒤 디버깅이 전부 엉뚱한 곳을 판다. | 작업 중 확인 단계라 결과물에 흔적이 남지 않는다 | — |
| diff는 작고 테스트 가능하게 유지한다. 버그 수정은 재현 테스트를 먼저 쓴다. | diff 크기의 적절성은 판단이고, 테스트를 먼저 썼는지는 commit에 남지 않을 수 있다 | — |
| 사용자가 명시적으로 요청하지 않는 한 루트 `README.md`를 수정하지 않는다. | 사용자가 요청했는지는 대화에만 있다 | — |
| 제품/아키텍처 세부 규칙을 이 파일에 복제하지 않는다. 해당 `docs/` 문서를 갱신하고 링크한다. | 복제인지 요약·링크인지는 판단이 필요하다 | — |

### 제품 불변식

코드를 바꿀 때 어느 module에서든 지켜야 하는 것이다. 각 항목의 정본은 괄호의 문서다.

| 규칙 | 장치가 안 되는 이유 | 실제 실패 예시 |
|---|---|---|
| GitHub access/refresh token, Device Flow device code, legacy PAT, LeetCode/Programmers cookie, session token, 실제 사용자 secret을 source, fixture, docs 예시에 넣지 않는다. CI secret gate가 일부 패턴을 막지만 전부는 아니다. | CI secret gate(`scripts/secret_gate/`)는 정해 둔 패턴만 본다. 모든 secret 형태를 패턴으로 정할 수 없다 | — |
| LeetCode/Programmers 문제 설명 전문을 저장하지 않는다(`PRIVACY.md`, `docs/PRD.md`). | 전문인지 짧은 인용인지는 판단이 필요하다 | — |
| 대상 GitHub repository나 branch를 코드 기본값으로 고정하지 않고, branch를 자동 생성하지 않는다. 사용자의 명시적 create action이 있을 때만 생성한다([ADR 0020](docs/adr/0020-user-selected-sync-repository-and-branch.md)). | 명시적인 사용자 action에서 온 생성인지는 호출 맥락을 봐야 한다 | — |
| processed Sync Deduplication Key는 GitHub commit 성공 후에만 기록한다. 예외는 Sync Branch의 Solution Catalog가 그 Accepted를 이미 담고 있어 commit을 건너뛴 경우뿐이다([ADR 0016](docs/adr/0016-processed-after-commit-success-only.md), [ADR 0042](docs/adr/0042-skip-commit-for-accepted-already-in-solution-catalog.md)). | 기록 시점은 실행 순서에 관한 규칙이라 정적 검사로 판정하지 못한다 | — |
| 같은 Sync Deduplication Key는 storage 기반 lock으로 중복 처리를 막는다. Chrome MV3 service worker의 장기 in-memory state를 source of truth로 쓰지 않는다(`docs/ARCHITECTURE.md`). | 무엇을 source of truth로 쓰는지는 설계 판단이다 | — |
| Retry Bundle에는 solution code가 임시 저장될 수 있으므로 UI disclosure와 TTL/cap 정책을 유지한다(`docs/ARCHITECTURE.md`, `docs/UI_GUIDE.md`). | 정책을 유지했는지는 UI와 설계를 함께 봐야 한다 | — |
| Programmers와 SWEA는 공식 제출 상세 API를 전제로 하지 않고 Accepted 직후 Accepted Editor Snapshot을 source로 쓴다. SWEA editor code는 MAIN world bridge에서만 읽을 수 있고 bridge protocol에는 code string만 넣는다(`docs/platforms/`). | source 선택과 bridge protocol의 내용은 설계 판단이다 | — |
| README/index/path 규칙은 `src/shared` pure logic이 소유한다. UI나 API client에 흩뿌리지 않는다. Solution README는 Solution Catalog의 projection이며 managed marker 밖 사용자의 수동 내용은 보존한다([ADR 0008](docs/adr/0008-solution-catalog-as-readme-source-of-truth.md)). | 로직이 UI나 API client로 흩어졌는지는 판단이 필요하다 | — |
| Swift solution은 대상 저장소의 Xcode build source folder 아래에 만들지 않는다([ADR 0009](docs/adr/0009-swift-solutions-outside-xcode-build-folder.md)). | 경로를 정하는 로직의 동작이라 정적 검사로 판정하지 못한다 | — |
| 외부 API error는 사용자에게 보여주기 전에 normalized error로 변환한다(`docs/ARCHITECTURE.md`). | 변환을 거쳤는지는 호출 흐름을 따라가야 한다 | — |
| `content_scripts` bundle은 classic script다. content entry와 SWEA MAIN world bridge build 결과에 static ESM `import`가 남지 않게 한다. `npm run build`가 검사한다. | static `import`는 `npm run build`(`scripts/verify_extension_build.mjs`)가 이미 검사한다. 그 검사의 실패 증명을 아직 남기지 않아 강제 규칙 표로 올리지 않았다 | — |
| `dist/`, `node_modules/`, coverage output, build artifact를 커밋하지 않는다. `.gitignore`가 1차로 막고, gate는 검사하지 않는다. | `.gitignore`가 1차로 막는다. 강제로 add한 경우는 검사하지 않는다 | — |

### When Stuck

| 규칙 | 장치가 안 되는 이유 | 실제 실패 예시 |
|---|---|---|
| 추측으로 큰 rewrite를 하지 말고, 현재 관찰한 사실과 막힌 지점을 짧게 정리한다. | 추측인지는 판단이 필요하다 | — |
| 여러 해석이 가능한 제품 결정은 관련 docs 후보를 제시하고 사용자 확인을 받는다. | 해석이 여러 가지인지는 판단이 필요하다 | — |
| repo 상태가 더러우면 사용자가 만든 변경을 되돌리지 말고, 현재 작업과 충돌하는 경우에만 물어본다. | 누가 만든 변경인지와 충돌 여부는 작업 맥락에 있다 | — |

## Commands
저장소 루트에서 실행한다. CI가 같은 명령을 돌린다. Node 하한은 `package.json`의 `engines`가 정하고 `ci.yml`의 `node-version`은 그 하한과 같아야 한다. 어긋나면 `npm test`(강제 규칙 표의 Node 하한 행)가 실패한다.

```bash
npm run typecheck
npm test
npm run build
npm run verify:docs            # 문서를 옮기거나 링크를 바꿨을 때
npm run build && npm run e2e   # e2e/, content script, manifest.json을 바꿨을 때
python3 -m unittest discover -s scripts/secret_gate/tests -t scripts/secret_gate   # secret gate를 바꿨을 때
```
