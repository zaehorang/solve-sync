import { defineConfig } from "@playwright/test";

import baseConfig from "./playwright.config";
import { LIVE_SUBMIT_SPECS } from "./e2e/support/liveSubmitSpecs";

/** 캡처 전용 설정. 실제 채점 제출을 하는 spec만 돈다.
 *
 * `npm run e2e:capture`·`npm run e2e:capture:swea`만 이 설정을 쓴다. 기본
 * 설정은 이 spec들을 목록에서 빼므로 남은 env만으로는 제출이 일어나지 않는다.
 */
export default defineConfig({
  ...baseConfig,
  testMatch: [...LIVE_SUBMIT_SPECS],
  testIgnore: []
});
