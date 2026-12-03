/** 실제 toolbar popup을 열고 그 안에서 식을 평가한다.
 *
 * options page를 tab으로 열면 `sender.tab`이 붙는다. toolbar popup은 tab이 없는
 * 확장 page라서 background의 sender 분류(ADR 0050)에서 다른 경로를 탄다. 그 경로를
 * 실제 Chrome sender로 보려면 진짜 popup이 필요하다.
 *
 * `chrome.action.openPopup()`이 연 popup은 Playwright가 page로 잡지 않는다
 * (2026-12-03 실측: `context.pages()`에 나타나지 않는다). DevTools HTTP endpoint의
 * target 목록에는 `page`로 나오므로 그 WebSocket에 CDP `Runtime.evaluate`를 보낸다.
 * 그래서 확장은 `TOOLBAR_POPUP_ARGS`를 붙여 띄워야 한다.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { LoadedExtension } from "./extension";

/** port 0은 Chrome이 빈 port를 고르고 프로필의 `DevToolsActivePort`에 적게 한다. */
export const TOOLBAR_POPUP_ARGS = ["--remote-debugging-port=0"] as const;

const POPUP_PATH = "/popup/index.html";
const POPUP_TARGET_TIMEOUT_MS = 5_000;

export interface ToolbarPopup {
  /** popup 문서에서 식을 평가하고 결과를 값으로 돌려준다. Promise면 기다린다. */
  evaluate<T>(expression: string): Promise<T>;
  close(): void;
}

interface DevToolsTarget {
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export async function openToolbarPopup(extension: LoadedExtension): Promise<ToolbarPopup> {
  const worker = await extension.serviceWorker();

  // popup은 활성 browser window에 붙는다. headless에서도 page가 하나는 있어야 한다.
  const anchor = await extension.context.newPage();
  await anchor.goto("about:blank");

  const opened = await worker.evaluate(async () => {
    try {
      await (globalThis as unknown as { chrome: { action: { openPopup(): Promise<void> } } })
        .chrome.action.openPopup();
      return null;
    } catch (error) {
      return String(error);
    }
  });

  if (opened !== null) {
    throw new Error(`toolbar popup을 열지 못했다: ${opened}`);
  }

  const port = await readDevToolsPort(extension.userDataDir);
  const target = await waitForPopupTarget(port);
  const socket = new WebSocket(target);

  await new Promise<void>((resolveOpen, rejectOpen) => {
    socket.addEventListener("open", () => resolveOpen(), { once: true });
    socket.addEventListener("error", () => rejectOpen(new Error("popup target에 연결하지 못했다.")), {
      once: true
    });
  });

  let nextId = 0;

  return {
    async evaluate<T>(expression: string): Promise<T> {
      const id = ++nextId;
      const reply = await new Promise<{
        result?: { result?: { value?: unknown }; exceptionDetails?: { text: string } };
        error?: { message: string };
      }>((resolveReply) => {
        const onMessage = (event: MessageEvent): void => {
          const message = JSON.parse(String(event.data)) as { id?: number };

          if (message.id === id) {
            socket.removeEventListener("message", onMessage);
            resolveReply(message as never);
          }
        };

        socket.addEventListener("message", onMessage);
        socket.send(
          JSON.stringify({
            id,
            method: "Runtime.evaluate",
            params: { expression, awaitPromise: true, returnByValue: true }
          })
        );
      });

      if (reply.error !== undefined || reply.result?.exceptionDetails !== undefined) {
        throw new Error(
          `popup에서 평가하지 못했다: ${
            reply.error?.message ?? reply.result?.exceptionDetails?.text ?? "unknown"
          }`
        );
      }

      return reply.result?.result?.value as T;
    },
    close() {
      socket.close();
    }
  };
}

async function readDevToolsPort(userDataDir: string): Promise<string> {
  const content = await readFile(join(userDataDir, "DevToolsActivePort"), "utf8").catch(() => {
    throw new Error(
      "DevToolsActivePort가 없다. 확장을 TOOLBAR_POPUP_ARGS와 함께 띄웠는지 확인한다."
    );
  });

  return content.split("\n")[0]?.trim() ?? "";
}

async function waitForPopupTarget(port: string): Promise<string> {
  const deadline = Date.now() + POPUP_TARGET_TIMEOUT_MS;
  let targets: DevToolsTarget[] = [];

  while (Date.now() < deadline) {
    targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as DevToolsTarget[];

    const popup = targets.find(
      (target) =>
        target.type === "page" &&
        target.url.startsWith("chrome-extension://") &&
        new URL(target.url).pathname === POPUP_PATH &&
        target.webSocketDebuggerUrl !== undefined
    );

    if (popup?.webSocketDebuggerUrl !== undefined) {
      return popup.webSocketDebuggerUrl;
    }

    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }

  throw new Error(
    `toolbar popup target이 나타나지 않았다. 본 target: ${JSON.stringify(
      targets.map((target) => ({ type: target.type, url: target.url }))
    )}`
  );
}
