/** 채점 제출 허가 발급. 채점 제출 직전마다 부른다.
 *
 * 안에서 `--confirm --require-auto-sync`와 같은 확인을 먼저 한다. 확인에 쓰는 확장 설정은 호출자가 넘기지
 * 않는다 — ego 스크립트의 `ops.observeExtension`이 확장 page에서 직접 읽어 상태 파일에 남긴 관찰(60초
 * 안, 이 run의 빌드)만 쓴다. 통과하면 잠금 안에서 실행 상태와 승인을 다시 읽어 `submitGate.ts`의 규칙으로
 * 허가 하나를 적는다. 제출 함수(`pageOps.ts`의 `submitForGrading`)는 이 허가 id 없이는 누르지 않는다.
 *
 *   --run <id> --stage <단계> --code-file <.local/ego-qa/<run>-code/ 아래 파일>
 *
 * code 원문은 출력하지 않는다. 줄 수와 hash만 낸다.
 *
 * usage: node --import ./e2e/ego/register.mjs e2e/ego/ticket.ts ...
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { confirmFromObservation, defaultDeps } from "./preflight";
import { DEFAULT_STATE_DIR, type SubmitTicket } from "./runState";
import { defaultPaths, updateRunAndApproval } from "./stateStore";
import { isStage, STAGES } from "./stages";
import { issueTicket } from "./submitGate";

/** 제출 code는 `.local/ego-qa/<runId>-code/` 아래에만 둔다(`/ego-qa` 규칙 9). 다른 경로면 `null`. */
export function codeFileInRunDir(repoRoot: string, runId: string, file: string): string | null {
  const dir = join(repoRoot, DEFAULT_STATE_DIR, `${runId}-code`);

  if (!existsSync(dir) || !existsSync(file)) {
    return null;
  }

  const real = realpathSync(file);
  const rel = relative(realpathSync(dir), real);

  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) ? real : null;
}

function emit(json: object, lines: string[], ok: boolean): never {
  console.info(JSON.stringify(json));
  console.error(lines.join("\n"));
  process.exit(ok ? 0 : 1);
}

async function main(): Promise<void> {
  const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const envFile = join(repoRoot, ".env");

  if (existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }

  const { values } = parseArgs({
    options: {
      run: { type: "string" },
      stage: { type: "string" },
      "code-file": { type: "string" }
    }
  });
  const stop = (reason: string): never =>
    emit({ ok: false, reason }, [`제출 허가 없음: ${reason}`, "제출하지 않는다."], false);

  const runId = values.run ?? "";
  const stage = values.stage ?? "";

  if (runId === "" || !isStage(stage)) {
    stop(`--run과 --stage(${STAGES.join(" | ")})가 필요하다.`);
  }

  const codeFile = values["code-file"] === undefined ? null : codeFileInRunDir(repoRoot, runId, resolve(values["code-file"]));

  if (codeFile === null) {
    stop(`--code-file은 ${DEFAULT_STATE_DIR}/${runId}-code/ 아래의 있는 파일이어야 한다.`);
  }

  const deps = defaultDeps(repoRoot, process.env);
  const confirmed = await confirmFromObservation(deps, runId, true);

  if (!confirmed.ok) {
    return stop(`확인 실패: ${confirmed.reason}`);
  }

  const code = readFileSync(codeFile ?? "", "utf8");
  type Issued =
    | { readonly ok: true; readonly ticket: SubmitTicket; readonly used: number; readonly approvalUsed: number; readonly cap: number }
    | { readonly ok: false; readonly reason: string };
  const issued = updateRunAndApproval<Issued>(defaultPaths(repoRoot), runId, (state, approval) => {
    const result = issueTicket(state, {
      stage: stage as (typeof STAGES)[number],
      code,
      ticketId: randomBytes(8).toString("hex"),
      now: new Date(),
      approval
    });

    return result.ok
      ? { state: result.state, result: { ok: true, ticket: result.ticket, used: state.submissions?.length ?? 0, approvalUsed: approval?.submissions.length ?? 0, cap: approval?.cap ?? 0 } }
      : { result: { ok: false, reason: result.reason } };
  });

  if (!issued.ok) {
    return stop(issued.reason);
  }

  const ticket: SubmitTicket = issued.ticket;
  const used = issued.used;

  emit(
    { ok: true, runId, ticket: ticket.id, stage: ticket.stage, language: ticket.language, problem: ticket.problem, lines: ticket.lines, codeHash: ticket.codeHash, expiresAt: ticket.expiresAt, submissionsBefore: used, approvalId: ticket.approvalId, approvalUsed: issued.approvalUsed, approvalCap: issued.cap },
    [
      `제출 허가 ${ticket.id}: ${ticket.stage} (${ticket.language}, ${ticket.problem}, ${ticket.lines}줄, hash ${ticket.codeHash}). 이 run의 채점 제출 ${used}회, 승인 ${ticket.approvalId} 합계 ${issued.approvalUsed}/${issued.cap}.`,
      `  만료 ${ticket.expiresAt}. ego 스크립트에서 submitForGrading(page, ext, { repoRoot, runId, ticket })에 넘긴다.`,
      "  judge 인자는 submitForGrading이 돌려주는 judgeArgs를 쓴다."
    ],
    true
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);

    console.info(JSON.stringify({ ok: false, reason }));
    console.error(`제출 허가를 내지 못했다: ${reason}\n제출하지 않는다.`);
    process.exit(1);
  });
}
