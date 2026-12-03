# background는 runtime message를 발신 context별로 받아 주고 storage를 trusted context로 제한한다

상태: Accepted.

결정: background의 `chrome.runtime.onMessage` listener는 message를 처리하기 전에 발신자를 확인한다. 구현은 [`src/background/runtimeSender.ts`](../../src/background/runtimeSender.ts)다.

1. `sender.id`가 이 확장의 id(`chrome.runtime.id`)가 아니면 payload를 해석하기 전에 거부한다.
2. 발신자를 두 context 중 하나로 나눈다. 어느 쪽도 아니면 거부한다.
   - **extension page**: `sender.url`이 이 확장의 origin(`chrome-extension://<자기 id>/`)이다. popup과 options(tab으로 연 것 포함)가 여기 든다.
   - **content script**: `sender.url`이 확장 origin이 아니고 `sender.tab.id`가 있다.
3. message type별 허용 context를 표로 정하고, 표에 없는 조합은 거부한다. 표는 `RUNTIME_MESSAGE_SENDER_POLICY`이며 `RuntimeMessageType` 전체를 key로 가진다. legacy alias는 정규화한 뒤의 type으로 본다.

| 허용 context | message type |
|---|---|
| content script만 | `content:accepted_detected`, `content:toast_action`, `scaffold:ready` |
| content script와 extension page | `settings:read` (content script는 toast 언어를 정하려고 읽는다) |
| extension page만 | `settings:write`, `github:auth:start`·`read`·`poll`·`disconnect`, `github:installation:open`, `github:repositories:list`, `github:branches:list`, `github:branch:create`, `github:connection:test`, `repository:cleanup`, `sync:retry`, `sync-history:read`, `retry-bundles:read` |
| 없음 | `sync:status`, `sync-history:updated` (background가 내보내기만 한다) |

4. background는 시작할 때 `chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })`를 불러 content script가 local storage를 직접 읽고 쓰지 못하게 한다. 구현은 [`src/background/storage.ts`](../../src/background/storage.ts)의 `restrictStorageToTrustedContexts`, 호출은 [`src/background/index.ts`](../../src/background/index.ts)다.
   - service worker module의 top level에서 부르므로 service worker가 깨어날 때마다 다시 부른다. `runtime.onStartup`에서도 불러 브라우저 시작 때 service worker를 깨운다. 적용된 제한은 Chromium이 확장 환경설정에 저장하므로 service worker가 다시 시작돼도 유지된다(리뷰에서 Chromium 소스로 확인).
   - 실패(method가 없는 Chrome, 호출 거부)는 `console.error`로 보고하고 throw하지 않는다. listener 등록과 sync는 그대로 진행한다.
   - content script는 storage를 직접 쓰지 않는다. 설정은 `settings:read` message로만 읽는다. extension page(popup, options)와 service worker는 trusted context라 그대로 쓴다. `chrome.storage.session`은 Chrome 기본값이 이미 trusted context 전용이다.

거부는 조용히 버리지 않고 `{ ok: false, error }`로 즉시 응답한다. error는 normalized error `runtime_sender_rejected`(retryable 아님)다. debug message에는 message type과 context만 담고 payload는 담지 않는다. payload에는 solution code가 있을 수 있다.

SWEA MAIN world bridge는 extension API가 없어 background로 직접 보내지 않는다. bridge가 읽은 code는 isolated world content script가 `content:accepted_detected`로 보내므로 content script 행에 든다([ADR 0035](0035-main-world-editor-bridge-for-swea.md)).

이유: content script는 Coding Platform 웹 page의 renderer 안에서 돈다. Chrome은 renderer가 침해될 수 있다고 보고, 확장 page보다 content script의 message를 덜 신뢰하라고 권한다. 이 검사가 없으면 content script를 장악한 쪽이 `settings:write`로 Sync Repository를 바꾸거나 `repository:cleanup`·`github:branch:create`로 GitHub에 write를 일으킬 수 있었다. 반대로 extension page가 `content:accepted_detected`를 보내면 Accepted 감지를 거치지 않은 payload가 commit된다. 확장 밖의 발신자는 두 경계가 따로 막는다. 웹 page는 manifest에 `externally_connectable`이 없어 이 확장에 연결할 수 없다. 다른 확장은 `externally_connectable`이 없어도 기본으로 보낼 수 있지만, Chrome은 그 message를 `runtime.onMessageExternal`로 전달하고 background는 `runtime.onMessage`만 등록한다. 그리고 message 검사만으로는 부족했다. Chrome은 `chrome.storage.local`을 기본으로 content script에도 열어 두므로, content script를 장악한 쪽은 message 없이 storage에서 GitHub access/refresh token을 읽고 Sync Repository 설정을 바꿀 수 있었다. 4번이 그 길을 막는다. `sender.id` 확인은 이 두 경계 중 하나가 바뀌어(예: `onMessageExternal`을 같은 handler에 연결) 다른 발신자가 이 listener에 닿아도 남는 방어다.

트레이드오프:
- popup과 options를 구분하지 않는다. 둘은 같은 origin에서 `chrome.storage`를 직접 읽고 쓸 수 있어, background가 둘을 나눠도 막을 수 있는 권한이 없다. 대신 ego QA처럼 options page에서 `sync-history:read`를 보내는 검증 도구가 그대로 돈다.
- content script의 host를 manifest match와 다시 대조하지 않는다. Chrome이 match에만 content script를 넣으므로 같은 목록을 background에 한 벌 더 두면 어긋날 자리만 생긴다. 같은 이유로 LeetCode tab의 content script가 다른 Coding Platform payload를 보내는 것도 막지 않는다.
- GitHub write e2e 계층은 options page에서 합성 Accepted event를 보낼 수 없게 됐다. 이제 빈 Coding Platform page에 붙은 프로덕션 content script의 isolated world에서 CDP로 보낸다([`e2e/support/contentScriptWorld.ts`](../../e2e/support/contentScriptWorld.ts)). Chromium의 CDP 동작에 기대는 하네스 코드가 하나 늘었다.
- storage 제한이 실패해도 background를 멈추지 않는다(fail open). 멈추면 정상 sync까지 잃기 때문이다. 대신 그 동안은 content script가 storage에 직접 닿을 수 있고, 실패는 service worker console에만 남는다.
- 확인하지 못한 점: 첫 설치와 첫 업데이트처럼 아직 제한값이 저장되지 않은 동안, 제한이 content script의 첫 storage 접근보다 먼저 적용된다는 근거는 없다. `setAccessLevel`은 비동기이고, e2e는 Options를 연 뒤에야 content script에서 접근을 검사한다. 그 구간에는 `chrome.storage.local`이 Chrome 기본값대로 content script에 열려 있을 수 있다.
- message type을 새로 더하면 이 표에도 행을 더해야 한다. `Record` 타입과 `runtimeSender.test.ts`가 빠뜨림을 잡는다.

이 결정은 폐기된 번호 0031(trusted storage and sender-scoped runtime ingress)을 새 번호로 다시 정한 것이다. 0031이 다룬 sender 검증과 storage 접근 제한을 모두 담는다.
