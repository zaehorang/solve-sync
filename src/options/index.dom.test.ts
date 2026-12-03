// @vitest-environment happy-dom
/** 실제 Options entry를 가짜 DOM(happy-dom)에서 띄워, 상태가 바뀐 뒤 다시 그릴 때의 문구를 본다.
 *
 * view model 단위 테스트는 "어느 locale로 번역하는가"만 본다. 오류를 받은 뒤 언어를 바꾸면
 * 이미 번역된 문자열이 상태에 남아 있는지는 entry를 돌려야 드러난다. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeError } from "../shared/errorNormalize";
import { DEFAULT_SETTINGS_STATE, toPublicSettingsState } from "../shared/storageSchema";

const OPTIONS_HTML = readFileSync(resolve(__dirname, "index.html"), "utf8");

describe("Options entry", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    document.body.innerHTML = "";
  });

  it("re-translates a GitHub auth error when the language changes after the error", async () => {
    const settings = {
      ...toPublicSettingsState(DEFAULT_SETTINGS_STATE, null),
      uiLanguage: "en" as const
    };
    const rejected = normalizeError({ code: "runtime_sender_rejected" });
    const responses: Record<string, unknown> = {
      "settings:read": { ok: true, data: settings },
      "github:auth:read": { ok: true, data: null },
      "github:auth:start": { ok: false, error: rejected }
    };

    vi.stubGlobal("chrome", {
      runtime: {
        lastError: undefined,
        sendMessage: vi.fn(
          (message: { type: string }, callback: (response: unknown) => void) => {
            callback(responses[message.type] ?? { ok: true, data: null });
          }
        )
      }
    });
    document.body.innerHTML = new DOMParser().parseFromString(withoutExternalResources(OPTIONS_HTML), "text/html").body.innerHTML;

    await import("./index");
    await flush();

    document.getElementById("github-auth-start")?.click();
    await flush();

    const authStatus = document.getElementById("github-auth-status");
    expect(authStatus?.textContent).toBe(
      "This extension request came from a page that is not allowed to send it."
    );

    document.querySelector<HTMLButtonElement>('[data-language-option="ko"]')?.click();

    expect(document.documentElement.lang).toBe("ko");
    expect(authStatus?.textContent).toBe(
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
