import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildGitHubCommitMessage } from "../../src/background/client/github";
import { buildSolutionPath } from "../../src/shared/paths";
import { getPlatformPolicy } from "../../src/shared/platformPolicy";
import {
  createEmptySolutionCatalog,
  mergeSolutionCatalogEntryWithResult,
  type SolutionCatalog
} from "../../src/shared/solutionCatalog";
import type { CodingPlatform, SupportedLanguage } from "../../src/shared/types";
import { cleanupRun, EXPECTED_COMMITS, judgeStage, STAGES, summarize, type JudgeDeps } from "./judge";
import { readRunState, writeRunState, type RunState } from "./runState";

const nonce = "ego-qa-test";
const config = { token: "test-token", owner: "o", name: "r" };

const problems = {
  primary: { problemId: "1", frontendId: "1", title: "Two Sum", titleSlug: "two-sum", difficulty: "Easy", url: "https://example.test/1" },
  moved: { problemId: "2235", frontendId: "2235", title: "Add Two Integers", titleSlug: "add-two-integers", difficulty: "Easy", url: "https://example.test/2235" }
} as const;

interface Step {
  readonly problem: "primary" | "moved";
  readonly language: SupportedLanguage;
  readonly code?: string;
}

/** 제품이 commit을 쌓은 것처럼 branch를 흉내 낸다. 파일은 commit 시점의 것을 남긴다. */
function simulate(platform: CodingPlatform, steps: readonly Step[]) {
  const policy = getPlatformPolicy(platform);
  let catalog: SolutionCatalog = createEmptySolutionCatalog();
  const commits: { sha: string; message: string; paths: string[]; files: Map<string, string> }[] = [];

  for (const [index, step] of steps.entries()) {
    const problem = problems[step.problem];
    const path = buildSolutionPath(platform, problem, step.language);
    const merged = mergeSolutionCatalogEntryWithResult(
      catalog,
      { ...problem, acceptedSourceId: `src-${index}`, language: step.language },
      path,
      "2026-11-29T12:00:00.000Z",
      "2026-11-29"
    );

    catalog = merged.catalog;
    commits.push({
      sha: `sha${index}`,
      message: buildGitHubCommitMessage({
        codingPlatform: platform,
        frontendId: problem.frontendId,
        title: problem.title,
        language: step.language,
        solutionRevisionNumber: merged.solutionRevisionNumber
      }),
      paths: [path, policy.solutionReadmePath, policy.solutionCatalogPath],
      files: new Map([[path, step.code ?? `print(1)\n# ${nonce}\n`]])
    });
  }

  const deps: JudgeDeps = {
    config,
    listCommitsSince: vi.fn(async () => commits.map(({ sha, message }) => ({ sha, message }))),
    fetchCommit: vi.fn(async (_config, sha: string) => {
      const commit = commits.find((candidate) => candidate.sha === sha);

      return { sha, message: commit?.message ?? "", changedPaths: commit?.paths ?? [] };
    }),
    readFileAtRef: vi.fn(async (_config, path: string, ref: string) => {
      if (path === policy.solutionCatalogPath) {
        return JSON.stringify(catalog);
      }

      return commits.find((candidate) => candidate.sha === ref)?.files.get(path) ?? null;
    })
  };

  return { deps, commits };
}

const STEPS: Record<string, Step> = {
  primary: { problem: "primary", language: "python3" },
  repeat: { problem: "primary", language: "python3" },
  java: { problem: "primary", language: "java" },
  cpp: { problem: "primary", language: "cpp" },
  moved: { problem: "moved", language: "python3" }
};

const stageSteps: Record<(typeof STAGES)[number], Step[]> = {
  "accepted-primary": [STEPS.primary!],
  run: [STEPS.primary!],
  wrong: [STEPS.primary!],
  "accepted-repeat": [STEPS.primary!, STEPS.repeat!],
  "accepted-java": [STEPS.primary!, STEPS.repeat!, STEPS.java!],
  "accepted-cpp": [STEPS.primary!, STEPS.repeat!, STEPS.java!, STEPS.cpp!],
  "accepted-moved": [STEPS.primary!, STEPS.repeat!, STEPS.java!, STEPS.cpp!, STEPS.moved!]
};

function stateFor(platform: CodingPlatform): RunState {
  return {
    runId: `${platform}-202611291200-ab12`,
    platform,
    repository: "o/r",
    branch: "e2e/uuid",
    baseSha: "base",
    nonce,
    startedAt: "2026-11-29T12:00:00.000Z",
    buildId: "6db7ef0 dist=0123456789ab"
  };
}

const LINES = 3; // "print(1)\n# nonce\n".split("\n").length

function inputFor(stage: (typeof STAGES)[number]) {
  return {
    stage,
    problem: stage === "accepted-moved" ? "2235" : "1",
    primaryProblem: "1",
    lines: LINES
  };
}

describe("judgeStage", () => {
  it("기댓값 표는 단계마다 앞 단계를 포함한다", () => {
    expect(EXPECTED_COMMITS["accepted-repeat"].map((commit) => commit.revision)).toEqual([1, 2]);
    expect(EXPECTED_COMMITS.run).toEqual(EXPECTED_COMMITS["accepted-primary"]);
    expect(EXPECTED_COMMITS["accepted-java"].at(-1)).toMatchObject({ language: "java", revision: 1 });
    expect(EXPECTED_COMMITS["accepted-moved"].at(-1)).toMatchObject({ problem: "moved", revision: 1 });
  });

  for (const platform of ["leetcode", "programmers", "swea"] as const) {
    for (const stage of STAGES) {
      it(`${platform} ${stage}: 제품이 기대대로 쌓았으면 통과한다`, async () => {
        const { deps } = simulate(platform, stageSteps[stage]);
        const checks = await judgeStage(deps, stateFor(platform), inputFor(stage));

        expect(checks.filter((check) => !check.pass)).toEqual([]);
        expect(summarize(checks).ok).toBe(true);
      });
    }
  }

  it("Run이 commit을 만들었으면 실패한다", async () => {
    const { deps } = simulate("swea", [STEPS.primary!, STEPS.repeat!]);
    const checks = await judgeStage(deps, stateFor("swea"), { stage: "run" });

    expect(checks.find((check) => check.name === "run branch의 commit 수")).toMatchObject({
      pass: false,
      expected: 1,
      actual: 2
    });
    expect(summarize(checks).ok).toBe(false);
  });

  it("두 번째 Accepted가 commit을 만들지 못했으면 실패한다", async () => {
    const { deps } = simulate("swea", [STEPS.primary!]);
    const checks = await judgeStage(deps, stateFor("swea"), inputFor("accepted-repeat"));

    expect(checks.find((check) => check.name === "run branch의 commit 수")?.pass).toBe(false);
  });

  it("revision이 올라가지 않으면 message와 Catalog 둘 다에서 잡는다", async () => {
    // 두 번째 Accepted가 다른 문제·언어로 기록된 것처럼 revision이 1에 머문다.
    const { deps } = simulate("swea", [STEPS.primary!, { problem: "primary", language: "java" }]);
    const failed = (await judgeStage(deps, stateFor("swea"), inputFor("accepted-repeat"))).filter(
      (check) => !check.pass
    );

    expect(failed.map((check) => check.name)).toEqual(
      expect.arrayContaining([expect.stringContaining("commit message"), expect.stringContaining("Catalog revision")])
    );
  });

  it("Solution File에 이번 실행의 nonce가 없으면 실패한다", async () => {
    const { deps } = simulate("swea", [{ problem: "primary", language: "python3", code: "print(1)\n# 다른 실행\n" }]);
    const checks = await judgeStage(deps, stateFor("swea"), inputFor("accepted-primary"));

    expect(checks.find((check) => check.name.includes("nonce"))?.pass).toBe(false);
  });

  it("줄 수가 다르면 Programmers·SWEA는 실패하고 LeetCode는 참고로만 남긴다", async () => {
    const truncated: Step = { problem: "primary", language: "python3", code: `# ${nonce}\n` };

    for (const [platform, ok] of [["swea", false], ["programmers", false], ["leetcode", true]] as const) {
      const { deps } = simulate(platform, [truncated]);
      const checks = await judgeStage(deps, stateFor(platform), inputFor("accepted-primary"));
      const lines = checks.find((check) => check.name.includes("줄 수"));

      expect(lines).toMatchObject({ pass: false, expected: LINES, actual: 2 });
      expect(summarize(checks)).toMatchObject({ ok, advisory: ok ? 1 : 0 });
    }
  });

  it("Accepted 단계에서 --lines를 빼먹으면 실패한다", async () => {
    const { deps } = simulate("swea", stageSteps["accepted-primary"]);
    const checks = await judgeStage(deps, stateFor("swea"), { stage: "accepted-primary", problem: "1" });

    expect(summarize(checks).ok).toBe(false);
  });

  it("commit이 Solution README나 Catalog를 빼먹으면 실패한다", async () => {
    const { deps, commits } = simulate("swea", stageSteps["accepted-primary"]);

    commits[0]!.paths = commits[0]!.paths.slice(0, 1);

    const checks = await judgeStage(deps, stateFor("swea"), inputFor("accepted-primary"));

    expect(checks.find((check) => check.name.includes("함께 변경"))?.pass).toBe(false);
  });

  it("이동한 문제가 처음 문제와 같으면 실패한다", async () => {
    const same: Step[] = [...stageSteps["accepted-cpp"], { problem: "primary", language: "python3" }];
    const { deps } = simulate("swea", same);
    const checks = await judgeStage(deps, stateFor("swea"), { ...inputFor("accepted-moved"), problem: "1" });

    expect(summarize(checks).ok).toBe(false);
  });

  it("처음 문제를 catalog에서 찾지 못하면 이유를 남기고 멈춘다", async () => {
    const { deps } = simulate("swea", stageSteps["accepted-primary"]);
    const checks = await judgeStage(deps, stateFor("swea"), { ...inputFor("accepted-primary"), problem: "9999" });

    expect(checks.at(-1)).toMatchObject({ pass: false, actual: "catalog에 없다" });
  });

  it("Catalog 파일이 없으면 실패한다", async () => {
    const { deps } = simulate("swea", []);
    const noCatalog: JudgeDeps = { ...deps, readFileAtRef: vi.fn(async () => null) };
    const checks = await judgeStage(noCatalog, stateFor("swea"), inputFor("accepted-primary"));

    expect(summarize(checks).ok).toBe(false);
  });

  it("출력에 code 원문을 싣지 않는다", async () => {
    const secret = "SECRET_BODY_LINE_XYZ";
    const { deps } = simulate("swea", [{ problem: "primary", language: "python3", code: `${secret}\n# ${nonce}\n` }]);
    const checks = await judgeStage(deps, stateFor("swea"), inputFor("accepted-primary"));

    expect(JSON.stringify(checks)).not.toContain(secret);
  });
});

describe("cleanupRun", () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "ego-qa-judge-"));
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
  });

  it("run branch를 지우고 정리한 시각을 남긴다", async () => {
    const state = stateFor("swea");
    const deleteRunBranch = vi.fn(async () => undefined);

    writeRunState(stateDir, state);
    await cleanupRun({ config, deleteRunBranch, stateDir, now: () => new Date("2026-11-29T13:00:00Z") }, state);

    expect(deleteRunBranch).toHaveBeenCalledWith(config, "e2e/uuid");
    expect(readRunState(stateDir, state.runId).cleanedAt).toBe("2026-11-29T13:00:00.000Z");
  });
});
