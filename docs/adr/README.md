# Architecture Decision Records

설계 결정과 tradeoff의 source of truth다. 새 ADR은 [TEMPLATE.md](TEMPLATE.md)에서 시작한다. 모든 ADR은 제목 다음에 `상태:` 줄을 갖는다. 구현이 ADR과 어긋나면 어느 쪽이 맞는지 먼저 판단하고, 결정이 바뀐 것이면 새 ADR을 쓴다. 기존 ADR을 조용히 고쳐 과거 결정을 덮어쓰지 않는다. 새 ADR을 쓰면 옛 것의 상태를 `Superseded by NNNN`으로 바꾸고, 아래 목록과 다음 번호를 같은 commit에서 갱신한다. 번호는 재사용하지 않는다. 재사용하면 과거 commit, PR, 코드 주석의 참조가 다른 문서를 가리킨다. 목록·구멍·다음 번호가 파일과 어긋나면 `npm test`(`scripts/verify_repo_rules.mjs`)가 실패한다. 트레이드오프가 없으면 결정이 아니라 관례이므로 ADR로 쓰지 않는다.

**다음에 쓸 번호는 0051이다.** 아래 "번호 구멍"을 참고한다.

## 목록

| # | 결정 | 상태 |
|---|---|---|
| 0001 | [Standalone extension 저장소](0001-standalone-extension-repository.md) | Accepted |
| 0002 | [Chrome Manifest V3](0002-chrome-manifest-v3.md) | Accepted |
| 0003 | [TypeScript, Vite, npm, Vitest](0003-typescript-vite-npm-vitest.md) | Accepted |
| 0004 | [Vanilla DOM UI](0004-vanilla-dom-ui.md) | Accepted |
| 0005 | [DOM 감지와 Coding Platform별 source 조회 결합](0005-dom-detection-platform-source-lookup.md) | Accepted |
| 0006 | [v1은 OAuth 대신 fine-grained PAT 사용](0006-fine-grained-pat-for-v1.md) | Superseded by 0029 |
| 0007 | [단일 commit을 위해 GitHub Git Data API 사용](0007-github-git-data-api-for-single-commit.md) | Accepted |
| 0008 | [Solution Catalog를 README source of truth로 사용](0008-solution-catalog-as-readme-source-of-truth.md) | Accepted |
| 0009 | [Swift solution은 Xcode build folder 밖에 저장](0009-swift-solutions-outside-xcode-build-folder.md) | Accepted |
| 0010 | [Chrome Web Store 배포는 v2로 연기](0010-defer-chrome-web-store-to-v2.md) | Superseded by 0038, 이어 0045 |
| 0011 | [외부 API client는 background에 둔다](0011-external-api-clients-in-background.md) | Accepted |
| 0012 | [LeetCode 조회는 GraphQL 우선으로 격리한다](0012-leetcode-graphql-first-lookup.md) | Accepted |
| 0013 | [README는 v1에서 항상 갱신한다](0013-always-update-readme-in-v1.md) | Accepted |
| 0014 | [Sync Repository는 Coding Platform 기준 폴더를 우선한다](0014-coding-platform-first-repository-layout.md) | Accepted |
| 0015 | [같은 문제/언어는 최신 풀이로 덮어쓴다](0015-overwrite-latest-solution-for-same-problem-language.md) | Accepted |
| 0016 | [processed marking은 commit 성공 후에만 한다](0016-processed-after-commit-success-only.md) | Accepted (일부는 0042) |
| 0017 | [Storage schema는 version을 포함한다](0017-versioned-storage-schema.md) | Accepted |
| 0018 | [Runtime message는 typed union으로 관리한다](0018-typed-runtime-message-union.md) | Accepted |
| 0019 | [최소 host permission만 요청한다](0019-minimal-host-permissions.md) | Accepted |
| 0020 | [Sync Repository와 Sync Branch는 사용자가 선택한다](0020-user-selected-sync-repository-and-branch.md) | Accepted |
| 0021 | [Branch 생성은 명시적 사용자 action으로만 수행한다](0021-explicit-branch-creation-only.md) | Accepted |
| 0022 | [Accepted 감지는 mutation 범위의 bounded text traversal을 사용한다](0022-bounded-mutation-text-traversal-for-accepted-detection.md) | Accepted |
| 0023 | [Content script는 별도 IIFE bundle로 빌드한다](0023-separate-iife-content-script-bundle.md) | Accepted |
| 0024 | [Coding Platform adapter와 shared sync core를 분리한다](0024-coding-platform-adapters-and-shared-sync-core.md) | Accepted |
| 0026 | [Domain naming을 storage v4와 Catalog v2에 함께 반영한다](0026-domain-naming-v4-storage-runtime-and-catalog-migration.md) | Accepted |
| 0027 | [Solution Revision Number를 commit message에 포함한다](0027-solution-revision-numbered-commit-message.md) | Accepted |
| 0028 | [Programmers DOM Snapshot의 residual risk를 수용한다](0028-programmers-dom-snapshot-risk-acceptance.md) | Accepted |
| 0029 | [Public GitHub App Device Flow와 local token refresh 사용](0029-public-github-app-device-flow-with-local-token-refresh.md) | Accepted |
| 0030 | [중앙 language registry와 단일 README Languages column 사용](0030-central-language-registry-and-single-readme-languages-column.md) | Accepted (지원 언어 목록은 0043) |
| 0034 | [Fresh Accepted transition은 route-bound immutable event로 캡처한다](0034-fresh-accepted-transition-and-immutable-event.md) | Accepted (일부는 0037) |
| 0035 | [SWEA editor code는 MAIN world bridge로 읽는다](0035-main-world-editor-bridge-for-swea.md) | Accepted |
| 0036 | [Content route key는 adapter가 확정한다](0036-adapter-resolved-content-route-key.md) | Accepted |
| 0037 | [Accepted event는 감지 즉시 전달하고 window는 억제에만 쓴다](0037-immediate-accepted-delivery-with-suppression-window.md) | Accepted |
| 0038 | [Chrome Web Store Public 배포를 진행한다](0038-chrome-web-store-public-release.md) | Superseded by 0045 |
| 0039 | [Solution Revision Number는 `#n` 대신 `(rev n)`으로 표기한다](0039-revision-suffix-avoids-issue-autolink.md) | Accepted |
| 0040 | [Solution Catalog v5에서 읽지 않는 activity를 지운다](0040-drop-unread-activity-from-solution-catalog.md) | Accepted |
| 0041 | [Sync Deduplication Key는 code가 아니라 Accepted Signal을 식별한다](0041-sync-deduplication-key-identifies-accepted-event.md) | Accepted (일부는 0042) |
| 0042 | [Solution Catalog에 이미 있는 Accepted는 commit하지 않는다](0042-skip-commit-for-accepted-already-in-solution-catalog.md) | Accepted |
| 0043 | [SQL 방언을 방언별 별도 supported language로 추가한다](0043-sql-dialects-as-separate-supported-languages.md) | Accepted |
| 0044 | [같은 날 푼 README 행은 최근 동기화한 것이 위에 오게 한다](0044-same-day-readme-rows-ordered-by-latest-sync.md) | Accepted |
| 0045 | [Chrome Web Store에 배포하지 않고 GitHub Release ZIP만 쓴다](0045-github-release-zip-only-distribution.md) | Superseded by 0046 |
| 0046 | [Chrome Web Store에 배포하고 GitHub Release ZIP도 유지한다](0046-chrome-web-store-alongside-release-zip.md) | Accepted |
| 0047 | [제품과 저장소 이름을 solve-sync로 통일한다](0047-solve-sync-brand-and-repository-rename.md) | Accepted |
| 0048 | [실제 제출 검증은 Playwright 풀사이클 대신 ego 브라우저 QA로 한다](0048-ego-qa-for-live-submission-verification.md) | Accepted (일부는 0049) |
| 0049 | [ego QA의 채점 제출은 승인 파일과 제출 허가를 거친 스크립트만 한다](0049-ego-qa-submissions-through-approval-and-ticket.md) | Accepted |
| 0050 | [background는 runtime message를 발신 context별로 받아 주고 storage를 trusted context로 제한한다](0050-sender-scoped-runtime-messages.md) | Accepted |

## 번호 구멍

번호를 재사용하지 않는다. 재사용하면 과거 commit, PR, 코드 주석의 ADR 참조가 다른 문서를 가리키게 된다.

**0025 — 하네스 전용 결정이었고 하네스 자동화와 함께 제거됐다.**
harness validation과 dirty recovery 정책을 다뤘다. 자동화 orchestration을 걷어내면서(#26) 대상이 사라졌다.

**0031, 0032, 0033 — 제안됐으나 구현되지 않았고 branch째 폐기됐다.**
`agent/preview-distribution-hardening` branch에만 존재했고 그 branch는 origin에서 삭제됐다.

| # | 제목 | 현재 상태 |
|---|---|---|
| 0031 | trusted storage and sender-scoped runtime ingress | 새 번호 0050으로 다시 정해 구현했다(sender 검증, `chrome.storage.local` trusted context 제한) |
| 0032 | alarm-backed retry retention and explicit local deletion | 미구현. `chrome.alarms` 사용처가 없다 |
| 0033 | reproducible GitHub preview release pipeline | 미구현 |

세 결정 모두 **여전히 유효한 문제 제기다.** 다시 다루기로 하면 새 번호로 쓴다. 0031은 0050이 다시 정했다.
