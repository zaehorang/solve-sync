/** ego QA 사후 판정. 에이전트의 눈이 아니라 GitHub의 실제 상태가 판정한다.
 *
 * run branch의 commit 수, 각 commit의 message·변경 경로·nonce, 최신 파일의 줄 수,
 * Solution Catalog의 revision 번호를 단계별 기댓값과 대조한다. 에이전트는 이 출력을
 * 옮겨 적을 뿐이다. code·문제 본문은 읽어도 출력하지 않고 줄 수와 길이만 남긴다.
 *
 * 단계(= `docs/platforms/README.md` 검증 공통 계약의 2~8단계)마다 한 번 부른다.
 * 기댓값은 누적이다 — 각 단계는 앞 단계까지의 commit을 그대로 포함한다.
 *
 *   --run <id> --stage <단계> [--problem <문제 id>] [--primary-problem <문제 id>] [--lines <n>]
 *   --run <id> --cleanup
 *
 * usage: node --import ./e2e/ego/register.mjs e2e/ego/judge.ts ...
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { buildGitHubCommitMessage } from "../../src/background/client/github";
import { buildSolutionPath } from "../../src/shared/paths";
import { getPlatformPolicy } from "../../src/shared/platformPolicy";
import {
  parseSolutionCatalogJson,
  type SolutionCatalog,
  type SolutionCatalogProblem
} from "../../src/shared/solutionCatalog";
import type { SupportedLanguage } from "../../src/shared/types";
import {
  deleteRunBranch,
  fetchCommit,
  listCommitsSince,
  readFileAtRef,
  readVerificationRepositoryConfig,
  type BranchCommit,
  type CommitSummary,
  type VerificationRepositoryConfig
} from "../support/verificationRepository";
import { DEFAULT_STATE_DIR, readRunState, writeRunState, type RunState } from "./runState";

export const STAGES = [
  "accepted-primary",
  "run",
  "wrong",
  "accepted-repeat",
  "accepted-java",
  "accepted-cpp",
  "accepted-moved"
] as const;

export type Stage = (typeof STAGES)[number];

type ProblemRole = "primary" | "moved";

interface ExpectedCommit {
  readonly language: SupportedLanguage;
  readonly revision: number;
  readonly problem: ProblemRole;
}

/** 단계가 끝난 뒤 run branch에 있어야 하는 commit. 누적이다.
 *
 * - Run과 실패 제출은 commit을 만들지 않으므로 앞 단계와 같다.
 * - 같은 code의 두 번째 Accepted는 같은 문제·언어의 revision을 올린다.
 * - 언어가 다르면 다른 풀이라 파일이 따로 생기고 revision이 1부터 센다
 *   (`docs/specs/common/duplicate-prevention.md` Edge cases).
 * - 다른 문제는 revision이 1부터다. */
export const EXPECTED_COMMITS: Record<Stage, readonly ExpectedCommit[]> = (() => {
  const primary: ExpectedCommit = { language: "python3", revision: 1, problem: "primary" };
  const repeat: ExpectedCommit = { language: "python3", revision: 2, problem: "primary" };
  const java: ExpectedCommit = { language: "java", revision: 1, problem: "primary" };
  const cpp: ExpectedCommit = { language: "cpp", revision: 1, problem: "primary" };
  const moved: ExpectedCommit = { language: "python3", revision: 1, problem: "moved" };

  return {
    "accepted-primary": [primary],
    run: [primary],
    wrong: [primary],
    "accepted-repeat": [primary, repeat],
    "accepted-java": [primary, repeat, java],
    "accepted-cpp": [primary, repeat, java, cpp],
    "accepted-moved": [primary, repeat, java, cpp, moved]
  };
})();

const ACCEPTED_STAGES: readonly Stage[] = [
  "accepted-primary",
  "accepted-repeat",
  "accepted-java",
  "accepted-cpp",
  "accepted-moved"
];

export interface Check {
  readonly name: string;
  readonly pass: boolean;
  readonly expected: string | number;
  readonly actual: string | number;
  /** `true`면 실패해도 판정을 깨지 않는다. 이유는 `name`에 적는다. */
  readonly advisory?: boolean;
}

export interface JudgeInput {
  readonly stage: Stage;
  /** 이번 단계 문제의 id(frontendId, problemId, titleSlug 중 하나). */
  readonly problem?: string;
  /** `accepted-moved`에서만 필요. 처음 문제의 id. */
  readonly primaryProblem?: string;
  /** 이번 단계에서 제출한 code의 `code.split("\n").length`. */
  readonly lines?: number;
}

export interface JudgeDeps {
  readonly config: VerificationRepositoryConfig;
  readonly listCommitsSince: typeof listCommitsSince;
  readonly fetchCommit: typeof fetchCommit;
  readonly readFileAtRef: typeof readFileAtRef;
}

function lineCount(text: string): number {
  return text.split("\n").length;
}

function findProblem(catalog: SolutionCatalog, id: string): SolutionCatalogProblem | undefined {
  return catalog.problems.find(
    (problem) => problem.frontendId === id || problem.problemId === id || problem.titleSlug === id
  );
}

export function isStage(value: string): value is Stage {
  return STAGES.some((stage) => stage === value);
}

export async function judgeStage(
  deps: JudgeDeps,
  state: RunState,
  input: JudgeInput
): Promise<Check[]> {
  const checks: Check[] = [];
  const expected = EXPECTED_COMMITS[input.stage];
  const policy = getPlatformPolicy(state.platform);
  const isAcceptedStage = ACCEPTED_STAGES.includes(input.stage);
  const commits: BranchCommit[] = await deps.listCommitsSince(deps.config, state.branch, state.baseSha);

  checks.push({
    name: "run branch의 commit 수",
    pass: commits.length === expected.length,
    expected: expected.length,
    actual: commits.length
  });

  const catalogText = await deps.readFileAtRef(deps.config, policy.solutionCatalogPath, state.branch);

  if (catalogText === null) {
    checks.push({ name: "Solution Catalog 존재", pass: false, expected: policy.solutionCatalogPath, actual: "없음" });

    return checks;
  }

  const catalog = parseSolutionCatalogJson(catalogText);
  const primary = findProblem(
    catalog,
    input.stage === "accepted-moved" ? (input.primaryProblem ?? "") : (input.problem ?? "")
  );
  const moved = input.stage === "accepted-moved" ? findProblem(catalog, input.problem ?? "") : undefined;

  if (primary === undefined) {
    checks.push({
      name: "Solution Catalog의 첫 문제",
      pass: false,
      expected: input.stage === "accepted-moved" ? (input.primaryProblem ?? "(--primary-problem 없음)") : (input.problem ?? "(--problem 없음)"),
      actual: "catalog에 없다"
    });

    return checks;
  }

  const problemOf = (role: ProblemRole): SolutionCatalogProblem | undefined =>
    role === "primary" ? primary : moved;

  // revision은 (문제, 언어)마다 센다. 기댓값 목록에서 마지막 값이 최종 revision이다.
  const finalRevisions = new Map<string, number>();

  for (const commit of expected) {
    finalRevisions.set(`${commit.problem}/${commit.language}`, commit.revision);
  }

  for (const [index, want] of expected.entries()) {
    const problem = problemOf(want.problem);
    const label = `#${index + 1} ${want.problem}/${want.language} rev ${want.revision}`;
    const commit = commits[index];

    if (problem === undefined) {
      checks.push({ name: `${label}: catalog의 문제`, pass: false, expected: want.problem, actual: "catalog에 없다" });
      continue;
    }

    if (commit === undefined) {
      checks.push({ name: `${label}: commit`, pass: false, expected: "있음", actual: "없음" });
      continue;
    }

    const wantMessage = buildGitHubCommitMessage({
      codingPlatform: state.platform,
      frontendId: problem.frontendId,
      title: problem.title,
      language: want.language,
      solutionRevisionNumber: want.revision
    });

    checks.push({
      name: `${label}: commit message`,
      pass: commit.message === wantMessage,
      expected: wantMessage,
      actual: commit.message
    });

    const solutionPath = buildSolutionPath(state.platform, problem, want.language);
    const summary: CommitSummary = await deps.fetchCommit(deps.config, commit.sha);
    const missing = [solutionPath, policy.solutionReadmePath, policy.solutionCatalogPath].filter(
      (path) => !summary.changedPaths.includes(path)
    );

    checks.push({
      name: `${label}: Solution File·README·Catalog를 함께 변경`,
      pass: missing.length === 0,
      expected: "3개",
      actual: missing.length === 0 ? "3개" : `빠짐: ${missing.join(", ")}`
    });

    const content = await deps.readFileAtRef(deps.config, solutionPath, commit.sha);

    checks.push({
      name: `${label}: Solution File에 이번 실행의 nonce`,
      pass: content?.includes(state.nonce) === true,
      expected: "포함",
      actual: content === null ? "파일 없음" : content.includes(state.nonce) ? "포함" : "없음"
    });

    if (isAcceptedStage && index === expected.length - 1 && content !== null && input.lines !== undefined) {
      checks.push({
        name: `${label}: 최신 Solution File의 줄 수`,
        pass: lineCount(content) === input.lines,
        expected: input.lines,
        actual: lineCount(content),
        // LeetCode의 code는 background가 GraphQL로 가져온 것이라 editor가 넣은 줄 수와 같다고
        // 보장하지 못한다(full-cycle도 LeetCode는 줄 수를 단언하지 않았다). 값은 남긴다.
        ...(state.platform === "leetcode" ? { advisory: true } : {})
      });
    }
  }

  if (isAcceptedStage && input.lines === undefined) {
    checks.push({ name: "최신 Solution File의 줄 수", pass: false, expected: "--lines", actual: "넘기지 않았다" });
  }

  for (const [key, revision] of finalRevisions) {
    const [role, language] = key.split("/") as [ProblemRole, SupportedLanguage];
    const problem = problemOf(role);
    const entry = problem?.languages[language];

    checks.push({
      name: `Solution Catalog revision ${key}`,
      pass: entry?.solutionRevisionNumber === revision,
      expected: revision,
      actual: entry?.solutionRevisionNumber ?? "항목 없음"
    });

    if (problem !== undefined) {
      checks.push({
        name: `Solution Catalog 경로 ${key}`,
        pass: entry?.solutionPath === buildSolutionPath(state.platform, problem, language),
        expected: buildSolutionPath(state.platform, problem, language),
        actual: entry?.solutionPath ?? "항목 없음"
      });
    }
  }

  if (input.stage === "accepted-moved") {
    checks.push({
      name: "이동한 문제가 처음 문제와 다르다",
      pass: moved !== undefined && moved.problemId !== primary.problemId,
      expected: "다른 문제",
      actual: moved === undefined ? "catalog에 없다" : moved.problemId === primary.problemId ? "같은 문제" : "다른 문제"
    });
  }

  return checks;
}

export function summarize(checks: readonly Check[]): { ok: boolean; failed: number; advisory: number } {
  const failed = checks.filter((check) => !check.pass && check.advisory !== true).length;

  return {
    ok: failed === 0,
    failed,
    advisory: checks.filter((check) => !check.pass && check.advisory === true).length
  };
}

export async function cleanupRun(
  deps: { config: VerificationRepositoryConfig; deleteRunBranch: typeof deleteRunBranch; stateDir: string; now: () => Date },
  state: RunState
): Promise<void> {
  await deps.deleteRunBranch(deps.config, state.branch);
  writeRunState(deps.stateDir, { ...state, cleanedAt: deps.now().toISOString() });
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
      problem: { type: "string" },
      "primary-problem": { type: "string" },
      lines: { type: "string" },
      cleanup: { type: "boolean", default: false }
    }
  });
  const stateDir = join(repoRoot, DEFAULT_STATE_DIR);
  const config = readVerificationRepositoryConfig(process.env);

  const stop = (json: object, message: string): never => {
    console.info(JSON.stringify(json));
    console.error(message);
    process.exit(1);
  };

  if (config === null || !values.run) {
    stop({ ok: false, reason: "설정 또는 --run 없음" }, "E2E_GITHUB_*(.env)와 --run <id>가 필요하다.");
  }

  const state = readRunState(stateDir, values.run ?? "");

  if (values.cleanup) {
    if (config !== null) {
      await cleanupRun({ config, deleteRunBranch, stateDir, now: () => new Date() }, state);
    }

    console.info(JSON.stringify({ ok: true, runId: state.runId, cleaned: state.branch }));
    console.error(`run branch ${state.branch}를 지웠다. ego에서 Auto Sync를 끄고 Sync Branch를 되돌린다.`);

    return;
  }

  if (values.stage === undefined || !isStage(values.stage) || config === null) {
    return stop({ ok: false, reason: "--stage 오류" }, `--stage는 ${STAGES.join(" | ")} 중 하나다.`);
  }

  const lines = values.lines === undefined ? undefined : Number(values.lines);
  const checks = await judgeStage(
    { config, listCommitsSince, fetchCommit, readFileAtRef },
    state,
    {
      stage: values.stage,
      problem: values.problem,
      primaryProblem: values["primary-problem"],
      ...(lines === undefined || Number.isNaN(lines) ? {} : { lines })
    }
  );
  const result = summarize(checks);

  console.info(JSON.stringify({ ...result, runId: state.runId, stage: values.stage, checks }));
  console.error(
    [
      `${result.ok ? "통과" : "실패"}: ${values.stage} (실패 ${result.failed}, 참고 ${result.advisory})`,
      ...checks.map(
        (check) =>
          `  ${check.pass ? "✓" : check.advisory === true ? "~" : "✗"} ${check.name}${check.pass ? "" : ` — 기대 ${check.expected}, 실제 ${check.actual}`}`
      )
    ].join("\n")
  );
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // 예상하지 못한 오류도 stack이 아니라 한 줄 JSON과 사유로 끝낸다.
  await main().catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);

    console.info(JSON.stringify({ ok: false, reason }));
    console.error(`판정하지 못했다: ${reason}`);
    process.exit(1);
  });
}
