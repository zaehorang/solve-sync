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

for (const driver of DRIVERS) {
  test(`${driver.platform} content script는 설정을 읽을 수만 있고 바꿀 수 없다`, async () => {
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
