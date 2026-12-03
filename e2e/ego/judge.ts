/** ego QA 사후 판정. 에이전트의 눈이 아니라 GitHub의 실제 상태가 판정한다.
 *
 * run branch의 commit 수, 각 commit의 message·변경 경로·nonce, 최신 파일의 줄 수,
 * Solution Catalog의 revision 번호를 단계별 기댓값과 대조한다. 에이전트는 이 출력을
 * 옮겨 적을 뿐이다. code·문제 본문은 읽어도 출력하지 않고 줄 수와 길이만 남긴다.
 *
 * 단계(= `docs/platforms/README.md` 검증 공통 계약의 2~8단계)마다 한 번 부른다.
 * 기댓값은 누적이다 — 각 단계는 앞 단계까지의 commit을 그대로 포함한다.
 *
 *   --run <id> --stage <단계> [--problem <문제 id>] [--primary-problem <문제 id>] [--lines <n>] [--code-hash <hash>]
 *   --run <id> --cleanup
 *
 * usage: node --import ./e2e/ego/register.mjs e2e/ego/judge.ts ...
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { buildGitHubCommitMessage } from "../../src/background/client/github";
import { buildSolutionPath } from "../../src/shared/paths";
import { mergeReadmeManagedBlock, renderManagedReadmeTable } from "../../src/shared/readme";
import { SUPPORTED_LANGUAGE_KEYS } from "../../src/shared/languageRegistry";
import { getPlatformPolicy, PLATFORM_POLICIES } from "../../src/shared/platformPolicy";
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
import { readRunState, type RunState } from "./runState";
import { defaultPaths, updateRunState } from "./stateStore";
import { isStage, STAGES, SWEA_OFFSCREEN_STAGES, type ProblemRole, type Stage } from "./stages";
import { recordJudgement } from "./submitGate";
import { codeHash, offscreenLinesProblem } from "./submitLogic";

export { codeHash, isStage, STAGES, type Stage };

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
  /** 제출 직전 editor를 되읽은 code의 `codeHash`. */
  readonly codeHash?: string;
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

const PLATFORM_LABELS: ReadonlySet<string> = new Set(
  Object.values(PLATFORM_POLICIES).map((policy) => policy.commitPlatformLabel)
);

/** 예상 밖 commit message를 원문 없이 설명한다.
 *
 * run branch에는 사람이나 다른 도구가 쓴 message가 있을 수 있다. 제품 형식이면 형식의 안전한
 * 필드(플랫폼 라벨, 언어, revision)만, 아니면 길이와 hash만 보인다. 문제 제목도 뺀다. */
export function describeCommitMessage(message: string): string {
  const hash = createHash("sha256").update(message).digest("hex").slice(0, 12);
  const product = /^solve: (\S+) \S+ .+ in (\S+) \(rev (\d+)\)$/u.exec(message);

  if (product === null) {
    return `형식 밖(길이 ${message.length}, sha256 ${hash})`;
  }

  // 플랫폼·언어 자리도 message가 정한 값이다. 허용 목록에 있는 값만 보이고, revision 숫자도
  // 원문이라 형식만 확인한다(기대 revision은 check의 expected에 우리 값으로 있다).
  const platform = PLATFORM_LABELS.has(product[1] ?? "") ? product[1] : "허용 목록 밖";
  const language = SUPPORTED_LANGUAGE_KEYS.some((key) => key === product[2]) ? product[2] : "허용 목록 밖";

  return platform === "허용 목록 밖" || language === "허용 목록 밖"
    ? `solve 형식, 플랫폼·언어가 허용 목록 밖(길이 ${message.length}, sha256 ${hash})`
    : `solve 형식(플랫폼 ${platform}, 언어 ${language}, 길이 ${message.length}, sha256 ${hash})`;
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
  const read = (path: string, ref: string): Promise<string | null> => deps.readFileAtRef(deps.config, path, ref);

  checks.push({
    name: "run branch의 commit 수",
    pass: commits.length === expected.length,
    expected: expected.length,
    actual: commits.length
  });

  const catalogText = await read(policy.solutionCatalogPath, state.branch);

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

  // 앞 commit의 저장소 상태. 첫 commit은 base의 상태와 비교한다.
  let previousRef = state.baseSha;
  let previousCatalogText = await read(policy.solutionCatalogPath, previousRef);
  let previousReadme = await read(policy.solutionReadmePath, previousRef);
  // 이번 단계가 만든(= 마지막) commit의 Solution File. 화면 밖 줄 단언이 본다.
  let latestContent: string | null = null;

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
      actual: commit.message === wantMessage ? wantMessage : describeCommitMessage(commit.message)
    });

    const solutionPath = buildSolutionPath(state.platform, problem, want.language);
    const [summary, content, previousContent, nextCatalogText, nextReadme] = await Promise.all([
      deps.fetchCommit(deps.config, commit.sha),
      read(solutionPath, commit.sha),
      read(solutionPath, previousRef),
      read(policy.solutionCatalogPath, commit.sha),
      read(policy.solutionReadmePath, commit.sha)
    ]);

    // 이 commit이 바꿔야 하는 파일을 제품의 함수로 계산한다. 같은 code를 다시 제출하면
    // Solution File과 README 내용은 그대로이고 Catalog만 바뀐다 — 세 파일이 항상 함께
    // 바뀐다고 가정하면 정상 commit을 실패로 읽는다.
    const nextCatalog = nextCatalogText === null ? null : parseSolutionCatalogJson(nextCatalogText);
    const projectedReadme =
      nextCatalog === null
        ? null
        : mergeReadmeManagedBlock(previousReadme, renderManagedReadmeTable(nextCatalog, state.platform), state.platform);

    checks.push({
      name: `${label}: Solution README가 Catalog의 projection`,
      pass: projectedReadme !== null && nextReadme === projectedReadme,
      expected: "projection과 같음",
      actual: nextReadme === null ? "README 없음" : nextReadme === projectedReadme ? "같음" : `다름(길이 ${nextReadme.length})`
    });

    const expectedPaths = [
      ...(nextCatalogText !== previousCatalogText ? [policy.solutionCatalogPath] : []),
      ...(projectedReadme !== null && projectedReadme !== (previousReadme ?? "") ? [policy.solutionReadmePath] : []),
      ...(content !== null && content !== previousContent ? [solutionPath] : [])
    ].sort();
    const actualPaths = [...summary.changedPaths].sort();

    checks.push({
      name: `${label}: 변경 경로`,
      pass: expectedPaths.join("\n") === actualPaths.join("\n"),
      expected: expectedPaths.join(", "),
      actual: actualPaths.join(", ")
    });

    // 같은 code의 재제출이면 첫 Accepted의 code와 같아야 한다. 다른 code면 Solution File이
    // 바뀐 commit도 아래 변경 경로 대조는 통과하므로 따로 본다.
    if (want.revision > 1) {
      checks.push({
        name: `${label}: 첫 Accepted와 같은 code`,
        pass: content !== null && previousContent !== null && codeHash(content) === codeHash(previousContent),
        expected: previousContent === null ? "앞 commit의 파일" : codeHash(previousContent),
        actual: content === null ? "파일 없음" : codeHash(content)
      });
    }

    checks.push({
      name: `${label}: Solution File에 이번 실행의 nonce`,
      pass: content?.includes(state.nonce) === true,
      expected: "포함",
      actual: content === null ? "파일 없음" : content.includes(state.nonce) ? "포함" : "없음"
    });

    if (index === expected.length - 1) {
      latestContent = content;
    }

    if (isAcceptedStage && index === expected.length - 1 && content !== null) {
      // LeetCode의 code는 background가 GraphQL로 가져온 것이라 editor가 넣은 값과 같다고
      // 보장하지 못한다(full-cycle도 LeetCode는 줄 수를 단언하지 않았다). 줄 수는 값만 남긴다.
      // 내용 hash는 공통 계약 6단계(저장된 풀이가 관찰한 시점의 code와 같다)라 모두 단언한다.
      if (input.lines !== undefined) {
        checks.push({
          name: `${label}: 최신 Solution File의 줄 수`,
          pass: lineCount(content) === input.lines,
          expected: input.lines,
          actual: lineCount(content),
          ...(state.platform === "leetcode" ? { advisory: true } : {})
        });
      }

      if (input.codeHash !== undefined) {
        checks.push({
          name: `${label}: 최신 Solution File의 내용 hash`,
          pass: codeHash(content) === input.codeHash,
          expected: input.codeHash,
          actual: codeHash(content)
        });
      }
    }

    previousRef = commit.sha;
    previousCatalogText = nextCatalogText;
    previousReadme = nextReadme;
  }

  // 제출 스크립트로 누른 단계면 그때 소비한 허가의 hash가 남아 있다. 넘긴 hash가 그것과 달라도 실패다.
  const submission = state.submissions?.find((record) => record.stage === input.stage);

  if (isAcceptedStage && submission !== undefined && input.codeHash !== undefined) {
    checks.push({
      name: "제출 허가로 누른 code의 hash",
      pass: submission.codeHash === input.codeHash,
      expected: submission.codeHash,
      actual: input.codeHash
    });
  }

  // SWEA 화면 밖 줄(`docs/platforms/SWEA.md` 가상 스크롤). 렌더 줄 수는 호출자가 넘긴 값이 아니라
  // `submitForGrading`이 누르기 직전에 읽어 제출 기록에 남긴 값만 쓴다. 기록이 없으면 실패다(fail closed).
  if (state.platform === "swea" && SWEA_OFFSCREEN_STAGES.includes(input.stage)) {
    const rendered =
      submission === undefined
        ? "이 단계의 제출 기록이 없다(submitForGrading으로 누른 단계만 화면 밖 줄을 판정한다)"
        : offscreenLinesProblem(submission.renderedLines, submission.lines);

    checks.push({
      name: "SWEA 화면 밖 줄: 제출 직전 렌더 줄 수 < 넣은 줄 수",
      pass: rendered === null,
      expected: submission === undefined ? "제출 기록의 렌더 줄 수" : `1~${submission.lines - 1}`,
      actual: rendered ?? submission?.renderedLines ?? "기록 없음"
    });
    checks.push({
      name: "SWEA 화면 밖 줄: commit된 파일 줄 수 = 넣은 줄 수",
      pass: submission !== undefined && latestContent !== null && lineCount(latestContent) === submission.lines,
      expected: submission?.lines ?? "제출 기록의 줄 수",
      actual: latestContent === null ? "파일 없음" : lineCount(latestContent)
    });
  }

  if (isAcceptedStage && input.lines === undefined) {
    checks.push({ name: "최신 Solution File의 줄 수", pass: false, expected: "--lines", actual: "넘기지 않았다" });
  }

  if (isAcceptedStage && input.codeHash === undefined) {
    checks.push({ name: "최신 Solution File의 내용 hash", pass: false, expected: "--code-hash", actual: "넘기지 않았다" });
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
  deps: { config: VerificationRepositoryConfig; deleteRunBranch: typeof deleteRunBranch; stateDir: string; lockPath: string; now: () => Date },
  state: RunState
): Promise<void> {
  // 상태 파일이 가리키는 저장소가 지금 설정한 저장소와 다르면 다른 저장소의 branch를 지울 수 있다.
  if (`${deps.config.owner}/${deps.config.name}`.toLowerCase() !== state.repository.toLowerCase()) {
    throw new Error(
      `이 run의 저장소(${state.repository})가 지금 설정한 저장소와 다르다. 아무것도 지우지 않는다.`
    );
  }

  await deps.deleteRunBranch(deps.config, state.branch);
  const cleanedAt = deps.now().toISOString();

  updateRunState({ stateDir: deps.stateDir, approvalDir: "", lockPath: deps.lockPath }, state.runId, (current) => ({ ...current, cleanedAt }));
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
      "code-hash": { type: "string" },
      cleanup: { type: "boolean", default: false }
    }
  });
  const paths = defaultPaths(repoRoot);
  const stateDir = paths.stateDir;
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
      await cleanupRun({ config, deleteRunBranch, stateDir, lockPath: paths.lockPath, now: () => new Date() }, state);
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
      codeHash: values["code-hash"],
      ...(lines === undefined || Number.isNaN(lines) ? {} : { lines })
    }
  );
  const result = summarize(checks);

  // 결과를 실행 상태에 남긴다. 제출 허가(ego:ticket)는 앞 단계가 모두 통과해야 나오고,
  // 실패가 하나라도 남아 있으면 더 나오지 않는다.
  const stage = values.stage;

  updateRunState(paths, state.runId, (current) => recordJudgement(current, stage, result.ok, new Date()));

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
