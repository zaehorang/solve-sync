// @vitest-environment happy-dom
/** 실제 Popup entry를 가짜 DOM(happy-dom)에서 띄워 초기 load가 일부 실패할 때의 locale을 본다. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeError } from "../shared/errorNormalize";
import { DEFAULT_SETTINGS_STATE, toPublicSettingsState } from "../shared/storageSchema";

const POPUP_HTML = readFileSync(resolve(__dirname, "index.html"), "utf8");

describe("Popup entry", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    document.body.innerHTML = "";
  });

  it("uses the saved Korean language even when Sync History read is rejected", async () => {
    const settings = {
      ...toPublicSettingsState(DEFAULT_SETTINGS_STATE, null),
      uiLanguage: "ko" as const
    };
    const responses: Record<string, unknown> = {
      "settings:read": { ok: true, data: settings },
      "sync-history:read": {
        ok: false,
        error: normalizeError({ code: "runtime_sender_rejected" })
      },
      "retry-bundles:read": { ok: true, data: [] }
    };

    vi.stubGlobal("navigator", { language: "en-US" });
    vi.stubGlobal("chrome", {
      runtime: {
        lastError: undefined,
        onMessage: { addListener: vi.fn() },
        openOptionsPage: vi.fn(),
        sendMessage: vi.fn(
          (message: { type: string }, callback: (response: unknown) => void) => {
            callback(responses[message.type] ?? { ok: true, data: null });
          }
        )
      }
    });
    document.body.innerHTML = new DOMParser().parseFromString(withoutExternalResources(POPUP_HTML), "text/html").body.innerHTML;

    await import("./index");
    await flush();

    expect(document.documentElement.lang).toBe("ko");
    expect(document.getElementById("popup-status")?.textContent).toBe(
      "이 요청은 보낼 수 없는 화면에서 와서 확장 프로그램이 거부했습니다."
    );
  });
});

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  }
}

/** happy-dom이 stylesheet와 module script를 불러오려다 경고하지 않게 뺀다. entry는 직접 import한다. */
function withoutExternalResources(html: string): string {
  return html.replace(/<script[^>]*><\/script>/g, "").replace(/<link[^>]*>/g, "");
}
