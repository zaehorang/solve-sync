
import {
  buildPreflightItems,
  collectPreflightObservations,
  detectPreflightMode,
  formatPreflight
} from "./support/preflight";

/** 준비물을 출력만 한다. 누락된 계층은 각 spec의 env guard가 스스로 건너뛴다. */
export default async function globalSetup(): Promise<void> {
  const mode = detectPreflightMode(process.env);
  const observations = await collectPreflightObservations();
  const items = buildPreflightItems(mode, observations);

  console.info(formatPreflight(mode, items));
}
