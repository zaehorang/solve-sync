/** 승인 파일 만들기. **메인 세션이 사용자의 명시적 승인을 받은 뒤에만** 부른다.
 *
 * 승인은 플랫폼 하나, 채점 제출 상한(`SUBMIT_CAP`), SWEA는 승인 당시 문제별 `제출횟수 N`을 담는다. preflight가
 * run을 이 승인에 묶고, 같은 승인으로 만든 모든 run의 채점 제출이 승인 파일에 합산된다. 새 run을 만들어도
 * 예산이 다시 열리지 않는다.
 *
 *   --platform <p> [--swea-count <contestProbId>=<N> ...]
 *
 * usage: node --import ./e2e/ego/register.mjs e2e/ego/approve.ts ...
 */
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { isCodingPlatform, type CodingPlatform } from "../../src/shared/types";
import { EGO_PROBLEMS, SUBMIT_CAP } from "./stages";
import { defaultPaths, withLock, writeApproval, type Approval } from "./stateStore";

export function createApproval(
  platform: string,
  sweaCounts: readonly string[],
  now: Date,
  suffix: string
): { ok: true; approval: Approval } | { ok: false; reason: string } {
  if (!isCodingPlatform(platform)) {
    return { ok: false, reason: `지원하지 않는 플랫폼이다: ${platform}` };
  }

  const stamp = now.toISOString().replace(/\D/gu, "").slice(0, 12);
  const base = { approvalId: `ap-${platform}-${stamp}-${suffix}`, platform: platform as CodingPlatform, cap: SUBMIT_CAP, createdAt: now.toISOString(), submissions: [] };

  if (platform !== "swea") {
    return sweaCounts.length === 0 ? { ok: true, approval: base } : { ok: false, reason: "--swea-count는 SWEA 승인에만 쓴다." };
  }

  const counts: Record<string, number> = {};

  for (const entry of sweaCounts) {
    const match = /^([A-Za-z0-9]+)=(\d+)$/u.exec(entry);

    if (match === null) {
      return { ok: false, reason: `--swea-count 형식은 <contestProbId>=<N>이다: ${entry}` };
    }

    counts[match[1]!] = Number(match[2]);
  }

  const needed = [EGO_PROBLEMS.swea.primary.judgeId, EGO_PROBLEMS.swea.moved.judgeId];
  const missing = needed.filter((id) => counts[id] === undefined);

  if (missing.length > 0 || Object.keys(counts).length !== needed.length) {
    return { ok: false, reason: `SWEA 승인은 두 문제(${needed.join(", ")})의 승인 당시 제출횟수를 모두, 그것만 담는다.` };
  }

  return { ok: true, approval: { ...base, sweaCounts: counts } };
}

function main(): void {
  const { values } = parseArgs({
    options: { platform: { type: "string" }, "swea-count": { type: "string", multiple: true } }
  });
  const result = createApproval(values.platform ?? "", values["swea-count"] ?? [], new Date(), randomBytes(2).toString("hex"));

  if (!result.ok) {
    console.info(JSON.stringify(result));
    console.error(`승인을 만들지 않았다: ${result.reason}`);
    process.exit(1);
  }

  const paths = defaultPaths(resolve(fileURLToPath(new URL("../..", import.meta.url))));

  withLock(paths.lockPath, () => writeApproval(paths.approvalDir, result.approval));
  console.info(JSON.stringify({ ok: true, approvalId: result.approval.approvalId, platform: result.approval.platform, cap: result.approval.cap, sweaCounts: result.approval.sweaCounts ?? null }));
  console.error(`승인 ${result.approval.approvalId}: ${result.approval.platform}, 채점 제출 상한 ${result.approval.cap}. QA 위임 프롬프트에 이 id를 적는다.`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
