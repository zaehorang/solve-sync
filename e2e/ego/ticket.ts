/** 채점 제출 허가 발급. 채점 제출 직전마다 부른다.
 *
 * 안에서 `--confirm --require-auto-sync`와 같은 확인(`confirmSettings`)을 먼저 하고, 통과하면
 * `submitGate.ts`의 규칙으로 허가 하나를 실행 상태에 적는다. ego 스크립트의 제출 함수
 * (`pageOps.ts`의 `submitForGrading`)는 이 허가 id 없이는 버튼을 누르지 않는다.
 *
 *   --run <id> --stage <단계> --code-file <.local/ego-qa/<run>-code/ 아래 파일>
 *   --repository o/n --branch b --github-connected <bool> --app-access <bool> --auto-sync <bool>
 *
 * 마지막 일곱 값은 확장 page에서 되읽은 실제 값이다(`pageOps.ts`의 `readConfirmInputs`).
 * code 원문은 출력하지 않는다. 줄 수와 hash만 낸다.
 *
 * usage: node --import ./e2e/ego/register.mjs e2e/ego/ticket.ts ...
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { confirmSettings, defaultDeps } from "./preflight";
import { DEFAULT_STATE_DIR, readRunState, writeRunState } from "./runState";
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
      "code-file": { type: "string" },
      repository: { type: "string" },
      branch: { type: "string" },
      "auto-sync": { type: "string" },
      "github-connected": { type: "string" },
      "app-access": { type: "string" }
    }
  });
  const stop = (reason: string): never =>
    emit({ ok: false, reason }, [`제출 허가 없음: ${reason}`, "제출하지 않는다."], false);

  const runId = values.run ?? "";
  const stage = values.stage ?? "";

  if (runId === "" || !isStage(stage)) {
    stop(`--run과 --stage(${STAGES.join(" | ")})가 필요하다.`);
  }

  if (!values.repository || !values.branch || !values["auto-sync"] || !values["github-connected"] || !values["app-access"]) {
    stop("--repository --branch --auto-sync --github-connected --app-access(모두 확장이 되읽은 실제 값)가 필요하다.");
  }

  const codeFile = values["code-file"] === undefined ? null : codeFileInRunDir(repoRoot, runId, resolve(values["code-file"]));

  if (codeFile === null) {
    stop(`--code-file은 ${DEFAULT_STATE_DIR}/${runId}-code/ 아래의 있는 파일이어야 한다.`);
  }

  const deps = defaultDeps(repoRoot, process.env);
  const confirmed = await confirmSettings(deps, {
    runId,
    repository: values.repository ?? "",
    branch: values.branch ?? "",
    githubConnected: values["github-connected"] === "true",
    appAccess: values["app-access"] === "true",
    autoSync: values["auto-sync"] === "true",
    requireAutoSync: true
  });

  if (!confirmed.ok) {
    stop(`확인 실패: ${confirmed.reason}`);
  }

  const stateDir = join(repoRoot, DEFAULT_STATE_DIR);
  const state = readRunState(stateDir, runId);
  const issued = issueTicket(state, {
    stage: stage as (typeof STAGES)[number],
    code: readFileSync(codeFile ?? "", "utf8"),
    ticketId: randomBytes(8).toString("hex"),
    now: new Date()
  });

  if (!issued.ok) {
    return stop(issued.reason);
  }

  writeRunState(stateDir, issued.state);

  const { ticket } = issued;
  const used = state.submissions?.length ?? 0;

  emit(
    { ok: true, runId, ticket: ticket.id, stage: ticket.stage, language: ticket.language, problem: ticket.problem, lines: ticket.lines, codeHash: ticket.codeHash, expiresAt: ticket.expiresAt, submissionsBefore: used },
    [
      `제출 허가 ${ticket.id}: ${ticket.stage} (${ticket.language}, ${ticket.problem}, ${ticket.lines}줄, hash ${ticket.codeHash}). 지금까지 채점 제출 ${used}회.`,
      `  만료 ${ticket.expiresAt}. ego 스크립트에서 submitForGrading(page, { repoRoot, runId, ticket })에 넘긴다.`,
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
