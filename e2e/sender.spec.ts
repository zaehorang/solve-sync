/** background runtime message의 sender 검증을 실제 Chrome이 주는 sender로 본다.
 *
 * Vitest는 `chrome.runtime.MessageSender`를 손으로 만든다. 실제 Chrome이 options
 * page와 content script에 어떤 `id`·`url`·`tab`을 붙이는지는 여기서만 확인된다.
 * 분류가 어긋나면 정상 흐름이 모두 `runtime_sender_rejected`로 막히거나, 막아야
 * 할 조합이 통과한다(ADR 0050).
 *
 * secret이 필요 없다. 빈 page 하나만 가로채고 GitHub에 닿는 message는 보내지 않는다.
 */
import { expect, test } from "@playwright/test";

import { DRIVERS } from "./drivers";
import { openContentScriptWorld } from "./support/contentScriptWorld";
import { loadExtension } from "./support/extension";
import { openExtensionPage, sendRuntimeMessage } from "./support/extensionPage";
import { TOOLBAR_POPUP_ARGS, openToolbarPopup } from "./support/toolbarPopup";

const REJECTED = { ok: false, error: { code: "runtime_sender_rejected" } };

test("options page가 보낸 Accepted event는 거부되고 Sync History에 남지 않는다", async () => {
  const driver = DRIVERS.find((candidate) => candidate.syntheticPayload !== undefined);

  if (driver?.syntheticPayload === undefined) {
    throw new Error("합성 payload를 가진 드라이버가 없다.");
  }

  const extension = await loadExtension();

  try {
    const page = await openExtensionPage(extension);
    const response = await sendRuntimeMessage(page, {
      type: "content:accepted_detected",
      payload: driver.syntheticPayload()
    });

    expect(response).toMatchObject(REJECTED);

    // options page의 정상 message는 그대로 통과한다.
    expect(await sendRuntimeMessage(page, { type: "sync-history:read", payload: { limit: 10 } }))
      .toEqual({ ok: true, data: [] });
  } finally {
    await extension.close();
  }
});

test("tab이 없는 toolbar popup의 정상 message는 통과한다", async () => {
  // options page는 tab으로 열려 `sender.tab`이 붙는다. popup은 tab이 없어 분류 경로가 다르다.
  const extension = await loadExtension({ extraArgs: TOOLBAR_POPUP_ARGS });

  try {
    const popup = await openToolbarPopup(extension);

    try {
      const observed = await popup.evaluate<{
        hasTab: boolean;
        replies: Array<{ ok: boolean; error?: { code: string } }>;
      }>(`(async () => {
        const tab = await chrome.tabs.getCurrent();
        const replies = [];
        for (const message of [
          { type: "settings:read" },
          { type: "sync-history:read", payload: { limit: 10 } },
          { type: "retry-bundles:read" }
        ]) {
          replies.push(await chrome.runtime.sendMessage(message));
        }
        return { hasTab: tab !== undefined, replies };
      })()`);

      // tab이 붙어 있으면 options와 같은 경로를 본 것이라 이 test의 의미가 없다.
      expect(observed.hasTab).toBe(false);
      expect(observed.replies.map((reply) => reply.ok)).toEqual([true, true, true]);

      expect(
        await popup.evaluate(`chrome.runtime.sendMessage({
          type: "content:toast_action",
          payload: { action: "dismiss", syncHistoryEntryId: null, retryBundleId: null }
        })`)
      ).toMatchObject(REJECTED);
    } finally {
      popup.close();
    }
  } finally {
    await extension.close();
  }
});

test("content script는 chrome.storage.local을 직접 읽고 쓸 수 없다", async () => {
  // background가 시작할 때 local storage를 trusted context로 제한한다(ADR 0050).
  // 막히지 않으면 content script를 장악한 쪽이 GitHub token을 읽고 설정을 바꾼다.
  const driver = DRIVERS[0];

  if (driver === undefined) {
    throw new Error("드라이버가 없다.");
  }

  const extension = await loadExtension();

  try {
    const page = await openExtensionPage(extension);

    // 확장 page의 정상 storage 사용은 그대로다.
    await page.evaluate(() =>
      (globalThis as unknown as {
        chrome: { storage: { local: { set(items: object): Promise<void> } } };
      }).chrome.storage.local.set({ senderSpecProbe: "seeded-by-extension-page" })
    );

    const contentScript = await openContentScriptWorld(extension, driver.fixture().url);
    const observed = await contentScript.evaluate<{
      read: string;
      write: string;
    }>(`(async () => {
      const attempt = async (operation) => {
        try {
          const value = await operation();
          return "allowed:" + JSON.stringify(value ?? null);
        } catch (error) {
          return "rejected";
        }
      };
      return {
        read: await attempt(() => chrome.storage.local.get("senderSpecProbe")),
        write: await attempt(() =>
          chrome.storage.local.set({ senderSpecProbe: "written-by-content-script" })
        )
      };
    })()`);

    expect(observed).toEqual({ read: "rejected", write: "rejected" });

    const stored = await page.evaluate(async () =>
      (
        await (globalThis as unknown as {
          chrome: { storage: { local: { get(key: string): Promise<Record<string, unknown>> } } };
        }).chrome.storage.local.get("senderSpecProbe")
      ).senderSpecProbe
    );

    expect(stored).toBe("seeded-by-extension-page");
  } finally {
    await extension.close();
  }
});

for (const driver of DRIVERS) {
  test(`${driver.platform} content script의 settings:read는 통과하고 settings:write는 거부된다`, async () => {
    const extension = await loadExtension();

    try {
      const contentScript = await openContentScriptWorld(extension, driver.fixture().url);

      // toast 언어를 정하려고 읽는 정상 경로다.
      expect(await contentScript.send({ type: "settings:read" })).toMatchObject({
        ok: true,
        data: { autoSyncEnabled: false }
      });

      expect(
        await contentScript.send({
          type: "settings:write",
          payload: { update: { autoSyncEnabled: true } }
        })
      ).toMatchObject(REJECTED);

      expect(await contentScript.send({ type: "settings:read" })).toMatchObject({
        ok: true,
        data: { autoSyncEnabled: false }
      });
    } finally {
      await extension.close();
    }
  });
}
