/** 프로덕션 content script의 isolated world에서 background로 메시지를 보낸다.
 *
 * background는 `content:accepted_detected`를 content script에서 온 것만 받는다
 * (ADR 0050). 그래서 GitHub write 계층은 options page가 아니라 Coding Platform
 * tab의 content script가 보낸 것으로 합성 event를 보내야 한다.
 *
 * Playwright는 확장 content script의 isolated world에 evaluate하는 API가 없다.
 * CDP `Runtime`이 그 world를 execution context로 알려주므로 거기서 직접
 * `chrome.runtime.sendMessage`를 부른다. page DOM과 Accepted 감지는 타지 않는다.
 * 감지까지 태우는 것은 Sealed E2E의 일이다.
 */
import type { CDPSession, Page } from "@playwright/test";

import type { LoadedExtension } from "./extension";
import type { RuntimeResponse } from "./extensionPage";

/** 판정 화면도 editor도 없는 빈 page. content script가 붙기만 하면 된다. */
const BLANK_PLATFORM_HTML =
  "<!doctype html><html><head><title>solve-sync e2e</title></head><body></body></html>";

export interface ContentScriptWorld {
  readonly page: Page;
  send<T>(message: unknown): Promise<RuntimeResponse<T>>;
  /** content script world에서 식을 평가한다. Promise면 기다리고 값으로 돌려준다. */
  evaluate<T>(expression: string): Promise<T>;
}

/** `url`의 Coding Platform page를 빈 page로 띄우고 content script world를 잡는다.
 *
 * `url`은 manifest `content_scripts` match에 걸리는 실제 도메인이어야 한다.
 * 그 page 요청 하나만 가로챈다. `servePage`처럼 나머지를 모두 막지 않는 이유는
 * 이 계층이 service worker에서 GitHub API를 실제로 부르기 때문이다. */
export async function openContentScriptWorld(
  extension: LoadedExtension,
  url: string
): Promise<ContentScriptWorld> {
  const extensionId = await extension.extensionId();

  await extension.context.route(url, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: BLANK_PLATFORM_HTML
    });
  });

  const page = await extension.context.newPage();
  const contentScriptLoaded = page.waitForEvent("console", {
    predicate: (message) => message.text().includes("content script loaded"),
    timeout: 10_000
  });

  await page.goto(url);
  await contentScriptLoaded;

  const cdp = await extension.context.newCDPSession(page);
  const contextId = await findExtensionIsolatedWorld(cdp, extensionId);

  const evaluate = async <T>(expression: string): Promise<T> => {
    const result = await cdp.send("Runtime.evaluate", {
      expression,
      contextId,
      awaitPromise: true,
      returnByValue: true
    });

    if (result.exceptionDetails !== undefined) {
      throw new Error(
        `content script world에서 평가하지 못했다: ${
          result.exceptionDetails.exception?.description ?? result.exceptionDetails.text
        }`
      );
    }

    return result.result.value as T;
  };

  return {
    page,
    evaluate,
    send: <T>(message: unknown) =>
      evaluate<RuntimeResponse<T>>(`chrome.runtime.sendMessage(${JSON.stringify(message)})`)
  };
}

/** 이 확장의 content script가 도는 isolated world의 execution context id.
 *
 * `Runtime.enable`은 이미 있는 context를 `executionContextCreated`로 다시 알려준다.
 * 같은 page의 SWEA MAIN world bridge는 page의 main world라 여기 걸리지 않는다. */
async function findExtensionIsolatedWorld(
  cdp: CDPSession,
  extensionId: string
): Promise<number> {
  const origin = `chrome-extension://${extensionId}`;
  const seen: Array<{ id: number; origin: string; type: unknown }> = [];
  let found: number | null = null;

  cdp.on("Runtime.executionContextCreated", ({ context }) => {
    const auxData = context.auxData as { type?: unknown; isDefault?: unknown } | undefined;

    seen.push({ id: context.id, origin: context.origin, type: auxData?.type });

    if (found === null && auxData?.type === "isolated" && context.origin === origin) {
      found = context.id;
    }
  });

  await cdp.send("Runtime.enable");

  if (found === null) {
    throw new Error(
      `content script isolated world를 찾지 못했다. 본 context: ${JSON.stringify(seen)}`
    );
  }

  return found;
}
