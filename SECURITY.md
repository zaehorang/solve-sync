# Security Policy

solve-sync 보안 문제는 GitHub Issue 또는 maintainer contact 경로로 제보할 수 있습니다. 공개 issue에 민감한 정보를 포함하지 마세요.

## 취약점 제보에 포함하면 좋은 내용

- 영향을 받는 solve-sync version 또는 commit
- 재현 가능한 단계
- 예상 동작과 실제 동작
- 관련 화면 또는 로그의 민감 정보 제거본

## 포함하지 말아야 할 내용

Issue, screenshot, logs, sample payload에 다음 값을 포함하지 마세요.

- GitHub access token
- GitHub refresh token
- Device Flow device code
- cookie
- 지원 Coding Platform(LeetCode, Programmers, SWEA) session 값
- private repository URL
- private solution code

실제 secret 값이 필요한 검토는 지원하지 않습니다. 제보자는 secret을 폐기하거나 재발급한 뒤 민감 정보가 제거된 재현 정보를 공유해야 합니다.

## Support Boundary

지원하는 내용:

- bug report
- docs/install question
- 공개 문서와 실제 동작이 다른 부분의 보고
- secret 없이 재현 가능한 보안 문제

지원하지 않는 내용:

- 개인 GitHub 계정 설정 대행
- GitHub token 값 검토
- private repository와 Coding Platform session 문제의 대리 디버깅
- 실제 token, cookie, session 값을 사용한 분석

## Security Notes

- solve-sync는 별도 backend server를 운영하지 않습니다.
- GitHub access/refresh token과 Retry Bundle code는 Chrome extension local storage에 저장될 수 있습니다. Device Flow pending state는 session storage에 저장됩니다. session storage는 Chrome 기본값으로 확장 page와 service worker만 읽을 수 있습니다. local storage는 Chrome 기본값으로 content script에도 열려 있어, background가 시작할 때 `setAccessLevel`로 trusted context에 제한합니다. API가 없거나 호출이 거부되면 오류를 기록하고 계속 동작하며, 그때와 첫 설치·업데이트 직후 제한이 적용되기 전에는 Coding Platform page에서 도는 content script가 local storage를 직접 읽고 쓸 수 있습니다.
- GitHub write는 사용자가 선택한 Sync Repository와 Sync Branch로 제한됩니다.
- Content script는 GitHub API를 직접 호출하지 않습니다.
- 지원 Coding Platform의 문제 설명 전문은 저장하지 않습니다.
- SWEA editor code를 읽는 MAIN world bridge는 code string만 전달합니다. bridge는 요청한 nonce에 한 번만 응답하고, 수신 측은 window origin과 nonce가 모두 맞을 때만 값을 사용합니다.
