import { describe, expect, it } from "vitest";

import { RUNTIME_MESSAGE_TYPES, type RuntimeMessageType } from "../shared/messages";
import {
  RUNTIME_MESSAGE_SENDER_POLICY,
  authorizeRuntimeMessageType,
  classifyRuntimeSender
} from "./runtimeSender";

const EXTENSION_ID = "abcdefghijklmnopabcdefghijklmnop";
const OTHER_EXTENSION_ID = "ponmlkjihgfedcbaponmlkjihgfedcba";

const CONTENT_SENDER: chrome.runtime.MessageSender = {
  id: EXTENSION_ID,
  url: "https://leetcode.com/problems/two-sum/",
  origin: "https://leetcode.com",
  frameId: 0,
  tab: { id: 7 } as chrome.tabs.Tab
};

const OPTIONS_SENDER: chrome.runtime.MessageSender = {
  id: EXTENSION_ID,
  url: `chrome-extension://${EXTENSION_ID}/options/index.html`,
  origin: `chrome-extension://${EXTENSION_ID}`,
  frameId: 0,
  tab: { id: 8 } as chrome.tabs.Tab
};

const POPUP_SENDER: chrome.runtime.MessageSender = {
  id: EXTENSION_ID,
  url: `chrome-extension://${EXTENSION_ID}/popup/index.html`,
  origin: `chrome-extension://${EXTENSION_ID}`
};

describe("classifyRuntimeSender", () => {
  it("classifies a content script in a Coding Platform tab", () => {
    expect(classifyRuntimeSender(CONTENT_SENDER, EXTENSION_ID)).toBe("content_script");
  });

  it("classifies options opened in a tab and the popup as extension pages", () => {
    expect(classifyRuntimeSender(OPTIONS_SENDER, EXTENSION_ID)).toBe("extension_page");
    expect(classifyRuntimeSender(POPUP_SENDER, EXTENSION_ID)).toBe("extension_page");
  });

  it("rejects a sender whose id is another extension or missing", () => {
    expect(
      classifyRuntimeSender({ ...CONTENT_SENDER, id: OTHER_EXTENSION_ID }, EXTENSION_ID)
    ).toBeNull();
    expect(classifyRuntimeSender({ ...OPTIONS_SENDER, id: undefined }, EXTENSION_ID)).toBeNull();
    expect(classifyRuntimeSender({}, EXTENSION_ID)).toBeNull();
  });

  it("rejects a page of another extension even when the sender id matches", () => {
    expect(
      classifyRuntimeSender(
        {
          ...POPUP_SENDER,
          url: `chrome-extension://${OTHER_EXTENSION_ID}/popup/index.html`
        },
        EXTENSION_ID
      )
    ).toBeNull();
  });

  it("rejects a web page sender without a tab or without a url", () => {
    expect(classifyRuntimeSender({ ...CONTENT_SENDER, tab: undefined }, EXTENSION_ID)).toBeNull();
    expect(classifyRuntimeSender({ ...CONTENT_SENDER, url: undefined }, EXTENSION_ID)).toBeNull();
    expect(
      classifyRuntimeSender({ ...CONTENT_SENDER, url: "not a url" }, EXTENSION_ID)
    ).toBeNull();
  });

  it("rejects an empty own extension id instead of matching every sender", () => {
    expect(classifyRuntimeSender({ ...OPTIONS_SENDER, id: "" }, "")).toBeNull();
  });
});

describe("authorizeRuntimeMessageType", () => {
  const CONTENT_ONLY: RuntimeMessageType[] = [
    "scaffold:ready",
    "content:accepted_detected",
    "content:toast_action"
  ];
  const EXTENSION_PAGE_ONLY: RuntimeMessageType[] = [
    "settings:write",
    "github:auth:start",
    "github:auth:read",
    "github:auth:poll",
    "github:auth:disconnect",
    "github:installation:open",
    "github:repositories:list",
    "github:branches:list",
    "github:branch:create",
    "github:connection:test",
    "repository:cleanup",
    "sync:retry",
    "sync-history:read",
    "retry-bundles:read"
  ];
  const BACKGROUND_OUTBOUND_ONLY: RuntimeMessageType[] = [
    "sync:status",
    "sync-history:updated"
  ];

  it.each(CONTENT_ONLY)("allows %s only from a content script", (type) => {
    expect(authorizeRuntimeMessageType(type, "content_script")).toBe(true);
    expect(authorizeRuntimeMessageType(type, "extension_page")).toBe(false);
  });

  it.each(EXTENSION_PAGE_ONLY)("allows %s only from an extension page", (type) => {
    expect(authorizeRuntimeMessageType(type, "extension_page")).toBe(true);
    expect(authorizeRuntimeMessageType(type, "content_script")).toBe(false);
  });

  it("allows settings:read from content scripts and extension pages", () => {
    expect(authorizeRuntimeMessageType("settings:read", "content_script")).toBe(true);
    expect(authorizeRuntimeMessageType("settings:read", "extension_page")).toBe(true);
  });

  it.each(BACKGROUND_OUTBOUND_ONLY)("never accepts outbound %s as inbound", (type) => {
    expect(authorizeRuntimeMessageType(type, "content_script")).toBe(false);
    expect(authorizeRuntimeMessageType(type, "extension_page")).toBe(false);
  });

  it("has a policy row for every runtime message type and nothing else", () => {
    // 이 표가 message type 전체를 덮는지 본다. 새 type을 더하면 여기서 실패한다.
    expect(Object.keys(RUNTIME_MESSAGE_SENDER_POLICY).sort()).toEqual(
      [...RUNTIME_MESSAGE_TYPES].sort()
    );
    expect(
      [...CONTENT_ONLY, ...EXTENSION_PAGE_ONLY, ...BACKGROUND_OUTBOUND_ONLY, "settings:read"].sort()
    ).toEqual([...RUNTIME_MESSAGE_TYPES].sort());
  });
});
