import { APP_NAME } from "../shared";
import { registerBackgroundRuntime } from "./runtime";
import { restrictStorageToTrustedContexts } from "./storage";

// content script가 chrome.storage.local에 직접 닿지 못하게 한다(ADR 0050).
// top level이라 service worker가 깨어날 때마다 다시 적용된다. 실패는 보고만 한다.
void restrictStorageToTrustedContexts(chrome.storage.local);

// 브라우저가 시작될 때 service worker를 깨워 위 제한이 먼저 적용되게 한다.
chrome.runtime.onStartup.addListener(() => {
  void restrictStorageToTrustedContexts(chrome.storage.local);
});

chrome.runtime.onInstalled.addListener(() => {
  console.info(`${APP_NAME} background service worker installed`);
});

registerBackgroundRuntime();
