import type { RuntimeMessageType } from "../shared/messages";

/** background가 runtime message를 받아 주는 발신 context. 정책은 ADR 0050이 정한다.
 *
 * - `content_script`: Coding Platform tab에서 도는 이 확장의 content script.
 *   웹 page renderer 안에서 돌므로 확장 page보다 덜 신뢰한다.
 * - `extension_page`: 이 확장의 origin에서 열린 page(popup, options).
 *   popup과 options는 같은 origin과 같은 권한(`chrome.storage` 직접 접근)을 가지므로
 *   서로 구분하지 않는다.
 *
 * SWEA MAIN world bridge는 extension API가 없어 background로 직접 보내지 못한다.
 * bridge가 읽은 code는 content script가 `content:accepted_detected`로 보낸다. */
export type RuntimeSenderContext = "content_script" | "extension_page";

const CONTENT: readonly RuntimeSenderContext[] = ["content_script"];
const EXTENSION_PAGE: readonly RuntimeSenderContext[] = ["extension_page"];
const CONTENT_OR_EXTENSION_PAGE: readonly RuntimeSenderContext[] = [
  "content_script",
  "extension_page"
];
const NONE: readonly RuntimeSenderContext[] = [];

/** message type별로 background가 받아 주는 발신 context.
 *
 * `Record`라서 `RUNTIME_MESSAGE_TYPES`에 type을 더하면 이 표부터 typecheck가 실패한다.
 * 실제 발신 위치와 다르게 넓히지 않는다. */
export const RUNTIME_MESSAGE_SENDER_POLICY: Readonly<
  Record<RuntimeMessageType, readonly RuntimeSenderContext[]>
> = {
  "scaffold:ready": CONTENT,
  "content:accepted_detected": CONTENT,
  "content:toast_action": CONTENT,
  // content script는 toast 언어를 정하려고 읽는다.
  "settings:read": CONTENT_OR_EXTENSION_PAGE,
  "settings:write": EXTENSION_PAGE,
  "github:auth:start": EXTENSION_PAGE,
  "github:auth:read": EXTENSION_PAGE,
  "github:auth:poll": EXTENSION_PAGE,
  "github:auth:disconnect": EXTENSION_PAGE,
  "github:installation:open": EXTENSION_PAGE,
  "github:repositories:list": EXTENSION_PAGE,
  "github:branches:list": EXTENSION_PAGE,
  "github:branch:create": EXTENSION_PAGE,
  "github:connection:test": EXTENSION_PAGE,
  "repository:cleanup": EXTENSION_PAGE,
  "sync:retry": EXTENSION_PAGE,
  "sync-history:read": EXTENSION_PAGE,
  "retry-bundles:read": EXTENSION_PAGE,
  // background가 내보내기만 하는 message다. 받아 줄 발신자가 없다.
  "sync:status": NONE,
  "sync-history:updated": NONE
};

/** 발신자를 context로 분류한다. 이 확장이 아니거나 분류할 수 없으면 `null`이다.
 *
 * content script 여부는 host로 다시 확인하지 않는다. Chrome은 manifest의
 * `content_scripts` match에만 content script를 넣고, 웹 page에서 이 확장의
 * `sender.id`를 가진 발신자는 그 content script뿐이다. */
export function classifyRuntimeSender(
  sender: chrome.runtime.MessageSender,
  extensionId: string
): RuntimeSenderContext | null {
  if (extensionId.length === 0 || sender.id !== extensionId) {
    return null;
  }

  const url = parseUrl(sender.url);

  if (url === null) {
    return null;
  }

  if (url.protocol === "chrome-extension:") {
    return url.host === extensionId ? "extension_page" : null;
  }

  if (sender.tab?.id === undefined) {
    return null;
  }

  return "content_script";
}

export function authorizeRuntimeMessageType(
  type: RuntimeMessageType,
  context: RuntimeSenderContext
): boolean {
  return RUNTIME_MESSAGE_SENDER_POLICY[type].includes(context);
}

function parseUrl(value: string | undefined): URL | null {
  if (value === undefined) {
    return null;
  }

  try {
    return new URL(value);
  } catch {
    return null;
  }
}
