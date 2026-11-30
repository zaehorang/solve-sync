/** 승인 파일 만들기. **메인 세션이 사용자의 명시적 승인을 받은 뒤에만** 부른다.
 *
 * 사용자가 실제로 승인했는지는 이 CLI가 알 수 없다. 그 확인은 `/ego-qa` skill의 메인 세션 규칙이 맡는다. 이
 * CLI가 막는 것은 실수로 예산을 다시 여는 경로다.
 * - 같은 플랫폼에 아직 다 쓰지 않은 승인이 있으면 `--supersedes` 없이는 만들지 않는다. 그 승인으로 preflight를 다시 한다.
 *   예산이 모자라 사용자가 새로 승인했다면 `--supersedes`로 대체하고, 앞 승인은 닫힌다(`closedAt`·`supersededBy`)
 * - 앞 승인이 있으면 `--supersedes <가장 최근 승인 id>`와 `--reason`이 있어야 하고, 둘 다 승인 파일(장부)에 남는다
 *
 * 승인은 플랫폼 하나, 채점 제출 상한(`SUBMIT_CAP`), SWEA는 승인 당시 문제별 `제출횟수 N`을 담는다. preflight가
 * run을 이 승인에 묶고, 같은 승인으로 만든 모든 run의 채점 제출이 승인 파일에 합산된다. 새 run을 만들어도
 * 예산이 다시 열리지 않는다.
 *
 *   --platform <p> [--swea-count <contestProbId>=<N> ...] [--supersedes <id> --reason "<왜 새 승인이 필요한가>"]
 *
 * usage: node --import ./e2e/ego/register.mjs e2e/ego/approve.ts ...
 */
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { isCodingPlatform, type CodingPlatform } from "../../src/shared/types";
import { EGO_PROBLEMS, SUBMIT_CAP } from "./stages";
import { defaultPaths, listApprovals, withLock, writeApproval, writeNewApproval, type Approval } from "./stateStore";

export interface ApprovalLedger {
  /** 승인 디렉터리의 지금 승인들. */
  readonly existing?: readonly Approval[];
  readonly supersedes?: string;
  readonly reason?: string;
}

export function createApproval(
  platform: string,
  sweaCounts: readonly string[],
  now: Date,
  suffix: string,
  ledger: ApprovalLedger = {}
): { ok: true; approval: Approval; closed?: Approval } | { ok: false; reason: string } {
  if (!isCodingPlatform(platform)) {
    return { ok: false, reason: `지원하지 않는 플랫폼이다: ${platform}` };
  }

  const previous = (ledger.existing ?? []).filter((approval) => approval.platform === platform);
  const open = previous.find((approval) => approval.closedAt === undefined && approval.submissions.length < approval.cap);
  const latest = [...previous].sort((left, right) => left.createdAt.localeCompare(right.createdAt)).at(-1);

  if (latest === undefined && ledger.supersedes !== undefined) {
    return { ok: false, reason: `${platform}에는 앞 승인이 없다. --supersedes ${ledger.supersedes}를 주지 않는다.` };
  }

  if (open !== undefined && (ledger.supersedes !== open.approvalId || open.approvalId !== latest?.approvalId || (ledger.reason ?? "").trim() === "")) {
    return {
      ok: false,
      reason: `${platform}에 아직 다 쓰지 않은 승인 ${open.approvalId}(${open.submissions.length}/${open.cap})이 있다. 새 승인을 만들지 않고 그 승인으로 preflight를 다시 한다. 예산이 모자라 사용자가 새로 승인했다면 --supersedes ${open.approvalId}와 --reason으로 대체한다(앞 승인은 닫힌다).`
    };
  }

  if (latest !== undefined && (ledger.supersedes !== latest.approvalId || (ledger.reason ?? "").trim() === "")) {
    return {
      ok: false,
      reason: `${platform}의 앞 승인 ${latest.approvalId}가 있다. 새 승인에는 --supersedes ${latest.approvalId}와 --reason(사용자가 새로 승인한 내용)이 필요하다.`
    };
  }

  const stamp = now.toISOString().replace(/\D/gu, "").slice(0, 12);
  const base: Approval = {
    approvalId: `ap-${platform}-${stamp}-${suffix}`,
    platform: platform as CodingPlatform,
    cap: SUBMIT_CAP,
    createdAt: now.toISOString(),
    ...(latest === undefined ? {} : { supersedes: latest.approvalId, reason: (ledger.reason ?? "").trim() }),
    submissions: []
  };

  const closed: { closed?: Approval } =
    open === undefined || latest === undefined ? {} : { closed: { ...latest, closedAt: now.toISOString(), supersededBy: base.approvalId } };

  if (platform !== "swea") {
    return sweaCounts.length === 0 ? { ok: true, approval: base, ...closed } : { ok: false, reason: "--swea-count는 SWEA 승인에만 쓴다." };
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

  return { ok: true, approval: { ...base, sweaCounts: counts }, ...closed };
}

function main(): void {
  const { values } = parseArgs({
    options: {
      platform: { type: "string" },
      "swea-count": { type: "string", multiple: true },
      supersedes: { type: "string" },
      reason: { type: "string" }
    }
  });
  const paths = defaultPaths(resolve(fileURLToPath(new URL("../..", import.meta.url))));
  // 장부를 읽고 쓰는 사이에 다른 승인이 끼지 않게 잠금 안에서 한다.
  const result = withLock(paths.lockPath, () => {
    const created = createApproval(values.platform ?? "", values["swea-count"] ?? [], new Date(), randomBytes(2).toString("hex"), {
      existing: listApprovals(paths.approvalDir),
      ...(values.supersedes === undefined ? {} : { supersedes: values.supersedes }),
      ...(values.reason === undefined ? {} : { reason: values.reason })
    });

    if (created.ok) {
      // 새 승인을 배타 생성으로 먼저 쓴다. 같은 id가 있으면 throw해서 앞 승인을 건드리지 않는다.
      writeNewApproval(paths.approvalDir, created.approval);

      if (created.closed !== undefined) {
        writeApproval(paths.approvalDir, created.closed);
      }
    }

    return created;
  });

  if (!result.ok) {
    console.info(JSON.stringify(result));
    console.error(`승인을 만들지 않았다: ${result.reason}`);
    process.exit(1);
  }

  console.info(JSON.stringify({ ok: true, approvalId: result.approval.approvalId, platform: result.approval.platform, cap: result.approval.cap, sweaCounts: result.approval.sweaCounts ?? null, supersedes: result.approval.supersedes ?? null }));
  console.error(`승인 ${result.approval.approvalId}: ${result.approval.platform}, 채점 제출 상한 ${result.approval.cap}. QA 위임 프롬프트에 이 id를 적는다.`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
