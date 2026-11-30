/** 실제 채점 제출을 하는 Playwright spec.
 *
 * 기본 실행(`npm run e2e`, CI)은 이 spec들을 목록에서 뺀다. 각 spec의 env
 * guard(`CAPTURE_PLATFORM`, `E2E_CAPTURE_SWEA`)만으로는 셸이나 `.env`에 값이
 * 남아 있을 때 기본 실행이 확인 없이 제출한다. 이 spec들은 캡처 전용 설정
 * (`playwright.capture.config.ts`, `npm run e2e:capture`)으로만 돈다.
 *
 * 제출하는 spec을 새로 만들면 여기에 더한다. `liveSubmitSpecs.test.ts`가
 * `runCapture`를 쓰는 spec이 빠졌는지 본다.
 */
export const LIVE_SUBMIT_SPECS = [
  "**/e2e/capture/capture.spec.ts",
  "**/e2e/capture/captureSweaSession.spec.ts"
] as const;
