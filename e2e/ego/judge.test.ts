import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildGitHubCommitMessage } from "../../src/background/client/github";
import { buildSolutionPath } from "../../src/shared/paths";
import { mergeReadmeManagedBlock, renderManagedReadmeTable } from "../../src/shared/readme";
import { getPlatformPolicy } from "../../src/shared/platformPolicy";
import {
  createEmptySolutionCatalog,
  mergeSolutionCatalogEntryWithResult,
  type SolutionCatalog
} from "../../src/shared/solutionCatalog";
import type { CodingPlatform, SupportedLanguage } from "../../src/shared/types";
import { cleanupRun, codeHash, describeCommitMessage, EXPECTED_COMMITS, judgeStage, STAGES, summarize, type JudgeDeps } from "./judge";
import { readRunState, writeRunState, type RunState, type SubmissionRecord } from "./runState";

const nonce = "ego-qa-test";
const BRANCH = "e2e/run-1800000000000-123e4567-e89b-12d3-a456-426614174000";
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

const DEFAULT_CODE = `print(1)\n# ${nonce}\n`;

/** 제품이 commit을 쌓은 것처럼 branch를 흉내 낸다.
 *
 * commit마다 저장소 전체 snapshot(Solution File, README, Catalog)을 남기고 변경 경로는
 * snapshot 차이로 계산한다. GitHub의 commit 변경 파일 목록과 같다 — 내용이 그대로인
 * 파일은 목록에 없다. README와 Catalog는 제품의 함수로 만든다. */
function simulate(platform: CodingPlatform, steps: readonly Step[]) {
  const policy = getPlatformPolicy(platform);
  let catalog: SolutionCatalog = createEmptySolutionCatalog();
  let files = new Map<string, string>();
  const commits: { sha: string; message: string; paths: string[]; files: Map<string, string> }[] = [];

  for (const [index, step] of steps.entries()) {
    const problem = problems[step.problem];
    const path = buildSolutionPath(platform, problem, step.language);
    const merged = mergeSolutionCatalogEntryWithResult(
      catalog,
      { ...problem, acceptedSourceId: `src-${index}`, language: step.language },
      path,
      `2026-11-29T12:00:0${index}.000Z`,
      "2026-11-29"
    );

    catalog = merged.catalog;

    const next = new Map(files);

    next.set(path, step.code ?? DEFAULT_CODE);
    next.set(policy.solutionCatalogPath, JSON.stringify(catalog));
    next.set(
      policy.solutionReadmePath,
      mergeReadmeManagedBlock(files.get(policy.solutionReadmePath) ?? null, renderManagedReadmeTable(catalog, platform), platform)
    );

    const changed = [...next.keys()].filter((key) => next.get(key) !== files.get(key));

    commits.push({
      sha: `sha${index}`,
      message: buildGitHubCommitMessage({
        codingPlatform: platform,
        frontendId: problem.frontendId,
        title: problem.title,
        language: step.language,
        solutionRevisionNumber: merged.solutionRevisionNumber
      }),
      paths: changed,
      files: next
    });
    files = next;
  }

  const snapshotAt = (ref: string): Map<string, string> =>
    ref === "base" ? new Map() : (commits.find((candidate) => candidate.sha === ref)?.files ?? commits.at(-1)?.files ?? new Map());

  const deps: JudgeDeps = {
    config,
    listCommitsSince: vi.fn(async () => commits.map(({ sha, message }) => ({ sha, message }))),
    fetchCommit: vi.fn(async (_config, sha: string) => {
      const commit = commits.find((candidate) => candidate.sha === sha);

      return { sha, message: commit?.message ?? "", changedPaths: commit?.paths ?? [] };
    }),
    readFileAtRef: vi.fn(async (_config, path: string, ref: string) => snapshotAt(ref).get(path) ?? null)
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
    branch: BRANCH,
    baseSha: "base",
    nonce,
    startedAt: "2026-11-29T12:00:00.000Z",
    buildId: "6db7ef0 dist=0123456789ab"
  };
}

const LINES = 3; // DEFAULT_CODE.split("\n").length
const HASH = codeHash(DEFAULT_CODE);

/** `submitForGrading`이 그 단계를 누를 때 남긴 제출 기록이 있는 상태. SWEA는 렌더 줄 수도 남긴다. */
function submittedState(
  platform: CodingPlatform,
  stage: (typeof STAGES)[number],
  patch: Partial<SubmissionRecord> = {}
): RunState {
  return {
    ...stateFor(platform),
    submissions: [
      {
        stage,
        problem: stage === "accepted-moved" ? "moved" : "primary",
        ticketId: "t1",
        codeHash: HASH,
        lines: LINES,
        ...(platform === "swea" ? { renderedLines: LINES - 1 } : {}),
        submittedAt: "2026-11-30T12:00:00.000Z",
        ...patch
      }
    ]
  };
}

function inputFor(stage: (typeof STAGES)[number]) {
  return {
    stage,
    problem: stage === "accepted-moved" ? "2235" : "1",
    primaryProblem: "1",
    lines: LINES,
    codeHash: HASH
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
        const checks = await judgeStage(deps, submittedState(platform, stage), inputFor(stage));

        expect(checks.filter((check) => !check.pass)).toEqual([]);
        expect(summarize(checks).ok).toBe(true);
      });
    }
  }

  it("제출 허가로 누른 단계면 넘긴 hash가 그때의 hash와 같아야 한다", async () => {
    const { deps } = simulate("programmers", stageSteps["accepted-primary"]);
    const submitted = (codeHashValue: string): RunState => ({
      ...stateFor("programmers"),
      submissions: [{ stage: "accepted-primary", problem: "primary", ticketId: "t1", codeHash: codeHashValue, lines: LINES, submittedAt: "2026-11-30T12:00:00.000Z" }]
    });
    const name = "제출 허가로 누른 code의 hash";

    expect((await judgeStage(deps, submitted(HASH), inputFor("accepted-primary"))).find((check) => check.name === name)?.pass).toBe(true);
    expect((await judgeStage(deps, submitted("000000000000"), inputFor("accepted-primary"))).find((check) => check.name === name)).toMatchObject({
      pass: false,
      expected: "000000000000",
      actual: HASH
    });
  });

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

  it("잘린 풀이는 모든 플랫폼에서 hash로 실패하고, 줄 수는 LeetCode만 참고로 남긴다", async () => {
    const truncated: Step = { problem: "primary", language: "python3", code: `# ${nonce}\n` };

    for (const platform of ["swea", "programmers", "leetcode"] as const) {
      const { deps } = simulate(platform, [truncated]);
      const checks = await judgeStage(deps, stateFor(platform), inputFor("accepted-primary"));

      expect(checks.find((check) => check.name.includes("줄 수"))).toMatchObject({
        pass: false,
        expected: LINES,
        actual: 2,
        ...(platform === "leetcode" ? { advisory: true } : {})
      });
      expect(checks.find((check) => check.name.includes("hash"))).toMatchObject({ pass: false });
      expect(summarize(checks).ok).toBe(false);
    }
  });

  it("Accepted 단계에서 --lines를 빼먹으면 실패한다", async () => {
    const { deps } = simulate("swea", stageSteps["accepted-primary"]);
    const checks = await judgeStage(deps, stateFor("swea"), { stage: "accepted-primary", problem: "1" });

    expect(summarize(checks).ok).toBe(false);
  });

  it("첫 Accepted commit이 Solution README나 Catalog를 빼먹으면 실패한다", async () => {
    const { deps, commits } = simulate("swea", stageSteps["accepted-primary"]);

    commits[0]!.paths = commits[0]!.paths.slice(0, 1);

    const checks = await judgeStage(deps, stateFor("swea"), inputFor("accepted-primary"));

    expect(checks.find((check) => check.name.includes("변경 경로"))?.pass).toBe(false);
  });

  it("같은 code의 두 번째 Accepted는 Catalog만 바뀐다 — 그 diff를 정상으로 판정한다", async () => {
    const { deps, commits } = simulate("swea", stageSteps["accepted-repeat"]);
    const policy = getPlatformPolicy("swea");

    // 실제 GitHub diff와 같다: Solution File 내용이 그대로라 목록에 없다.
    expect(commits[1]!.paths).not.toContain(buildSolutionPath("swea", problems.primary, "python3"));
    expect(commits[1]!.paths).toContain(policy.solutionCatalogPath);

    const checks = await judgeStage(deps, submittedState("swea", "accepted-repeat"), inputFor("accepted-repeat"));

    expect(checks.filter((check) => !check.pass)).toEqual([]);
  });

  it("같은 code인데 Solution File이 바뀌었다고 나오면 실패한다", async () => {
    const { deps, commits } = simulate("swea", stageSteps["accepted-repeat"]);

    commits[1]!.paths.push(buildSolutionPath("swea", problems.primary, "python3"));

    const checks = await judgeStage(deps, stateFor("swea"), inputFor("accepted-repeat"));

    expect(checks.find((check) => check.name.startsWith("#2") && check.name.includes("변경 경로"))?.pass).toBe(false);
  });

  it("예상하지 못한 파일을 바꾼 commit은 실패한다", async () => {
    const { deps, commits } = simulate("swea", stageSteps["accepted-primary"]);

    commits[0]!.paths.push(".github/workflows/ci.yml");

    const checks = await judgeStage(deps, stateFor("swea"), inputFor("accepted-primary"));

    expect(checks.find((check) => check.name.includes("변경 경로"))).toMatchObject({ pass: false });
  });

  it("README가 Catalog의 projection과 다르면 실패한다", async () => {
    const { deps, commits } = simulate("swea", stageSteps["accepted-primary"]);
    const policy = getPlatformPolicy("swea");

    commits[0]!.files.set(policy.solutionReadmePath, "# 손으로 쓴 README\n");

    const checks = await judgeStage(deps, stateFor("swea"), inputFor("accepted-primary"));

    expect(checks.find((check) => check.name.includes("README"))?.pass).toBe(false);
  });

  it("저장된 풀이가 제출한 code와 다르면 실패한다(공통 계약 6단계)", async () => {
    const { deps } = simulate("swea", stageSteps["accepted-primary"]);
    const checks = await judgeStage(deps, stateFor("swea"), { ...inputFor("accepted-primary"), codeHash: codeHash("다른 code\n") });

    expect(checks.find((check) => check.name.includes("hash"))).toMatchObject({ pass: false });
    expect(summarize(checks).ok).toBe(false);
  });

  it("줄 수는 같고 내용만 다른 풀이도 hash가 잡는다", async () => {
    const { deps } = simulate("swea", [{ problem: "primary", language: "python3", code: `print(2)\n# ${nonce}\n` }]);
    const checks = await judgeStage(deps, stateFor("swea"), inputFor("accepted-primary"));

    expect(checks.find((check) => check.name.includes("줄 수"))?.pass).toBe(true);
    expect(checks.find((check) => check.name.includes("hash"))?.pass).toBe(false);
  });

  it("hash는 줄 끝 형식과 끝 공백 차이를 무시한다", () => {
    expect(codeHash("a\r\nb\r\n")).toBe(codeHash("a\nb"));
    expect(codeHash("a\nb")).not.toBe(codeHash("a\nc"));
  });

  it("Accepted 단계에서 --code-hash를 빼먹으면 실패한다", async () => {
    const { deps } = simulate("swea", stageSteps["accepted-primary"]);
    const checks = await judgeStage(deps, stateFor("swea"), { stage: "accepted-primary", problem: "1", lines: LINES });

    expect(summarize(checks).ok).toBe(false);
  });

  it("두 번째 Accepted의 code가 첫 Accepted와 다르면 실패한다", async () => {
    const changed = `print(2)\n# ${nonce}\n`;
    const { deps } = simulate("swea", [STEPS.primary!, { problem: "primary", language: "python3", code: changed }]);
    const checks = await judgeStage(deps, stateFor("swea"), { ...inputFor("accepted-repeat"), codeHash: codeHash(changed) });

    expect(checks.find((check) => check.name.includes("첫 Accepted와 같은 code"))).toMatchObject({ pass: false });
    expect(summarize(checks).ok).toBe(false);
  });

  it("두 번째 Accepted가 첫 Accepted와 같은 code면 그 check가 통과한다", async () => {
    const { deps } = simulate("swea", stageSteps["accepted-repeat"]);
    const checks = await judgeStage(deps, stateFor("swea"), inputFor("accepted-repeat"));

    expect(checks.find((check) => check.name.includes("첫 Accepted와 같은 code"))).toMatchObject({ pass: true });
  });

  it("commit message의 플랫폼·언어 자리도 허용 목록 값이 아니면 가린다", () => {
    expect(describeCommitMessage("solve: leetcode 1 Two Sum in python3 (rev 2)")).toContain("플랫폼 leetcode, 언어 python3");
    // 숫자 자리도 message가 정한 값이다. 형식만 보이고 값은 보이지 않는다.
    expect(describeCommitMessage("solve: leetcode 1 Two Sum in python3 (rev 987654321)")).not.toContain("987654321");
    expect(describeCommitMessage("solve: SECRET_TOKEN_XYZ 1 title in SECRET_LANG (rev 2)")).not.toMatch(/SECRET/u);
    expect(describeCommitMessage("solve: SECRET_TOKEN_XYZ 1 title in SECRET_LANG (rev 2)")).toMatch(/허용 목록 밖/u);
  });

  it("예상 밖 commit message는 원문이 아니라 길이와 hash로만 보여 준다", async () => {
    const { deps, commits } = simulate("swea", stageSteps["accepted-primary"]);

    commits[0]!.message = "개인 메모: 비밀번호는 hunter2";

    const checks = await judgeStage(deps, stateFor("swea"), inputFor("accepted-primary"));
    const message = checks.find((check) => check.name.includes("commit message"));

    expect(message?.pass).toBe(false);
    expect(JSON.stringify(checks)).not.toContain("hunter2");
    expect(String(message?.actual)).toMatch(/형식 밖.*길이/u);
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

describe("judgeStage: SWEA 화면 밖 줄", () => {
  const OFFSCREEN = "SWEA 화면 밖 줄";
  const offscreen = (checks: readonly { name: string; pass: boolean }[]) => checks.filter((check) => check.name.startsWith(OFFSCREEN));

  for (const stage of ["accepted-primary", "accepted-repeat"] as const) {
    it(`${stage}: 렌더 줄 수가 넣은 줄 수보다 적고 commit 줄 수가 넣은 줄 수와 같으면 두 check가 통과한다`, async () => {
      const { deps } = simulate("swea", stageSteps[stage]);
      const checks = await judgeStage(deps, submittedState("swea", stage), inputFor(stage));

      expect(offscreen(checks)).toHaveLength(2);
      expect(offscreen(checks).every((check) => check.pass)).toBe(true);
    });
  }

  it("렌더 줄 수 기록이 없으면 실패한다(fail closed)", async () => {
    const { deps } = simulate("swea", stageSteps["accepted-primary"]);
    const { renderedLines: _omit, ...withoutRendered } = submittedState("swea", "accepted-primary").submissions![0]!;

    for (const state of [stateFor("swea"), { ...stateFor("swea"), submissions: [withoutRendered] }]) {
      const checks = await judgeStage(deps, state, inputFor("accepted-primary"));
      const rendered = checks.find((check) => check.name === `${OFFSCREEN}: 제출 직전 렌더 줄 수 < 넣은 줄 수`);

      expect(rendered).toMatchObject({ pass: false });
      expect(String(rendered?.actual)).toContain("없다");
      expect(summarize(checks).ok).toBe(false);
    }
  });

  it("풀이가 짧아 전부 렌더됐으면 화면 밖 줄이 없다는 이유로 실패한다", async () => {
    const { deps } = simulate("swea", stageSteps["accepted-primary"]);
    const checks = await judgeStage(deps, submittedState("swea", "accepted-primary", { renderedLines: LINES }), inputFor("accepted-primary"));
    const rendered = checks.find((check) => check.name === `${OFFSCREEN}: 제출 직전 렌더 줄 수 < 넣은 줄 수`);

    expect(rendered).toMatchObject({ pass: false });
    expect(String(rendered?.actual)).toContain("화면 밖 줄이 없다");
    expect(summarize(checks).ok).toBe(false);
  });

  it.each<[string, unknown]>([
    ["문자열", "unknown"],
    ["숫자 문자열", "2"],
    ["소수", 1.5],
    ["음수", -1]
  ])("렌더 줄 수 기록이 양의 정수가 아니면(%s) 통과가 아니다", async (_name, rendered) => {
    const { deps } = simulate("swea", stageSteps["accepted-primary"]);
    const checks = await judgeStage(
      deps,
      submittedState("swea", "accepted-primary", { renderedLines: rendered as number }),
      inputFor("accepted-primary")
    );

    expect(checks.find((check) => check.name === `${OFFSCREEN}: 제출 직전 렌더 줄 수 < 넣은 줄 수`)).toMatchObject({ pass: false });
    expect(summarize(checks).ok).toBe(false);
  });

  it("렌더 줄 수가 0이면(selector가 낡았을 수 있다) 통과가 아니다", async () => {
    const { deps } = simulate("swea", stageSteps["accepted-primary"]);
    const checks = await judgeStage(deps, submittedState("swea", "accepted-primary", { renderedLines: 0 }), inputFor("accepted-primary"));

    expect(checks.find((check) => check.name === `${OFFSCREEN}: 제출 직전 렌더 줄 수 < 넣은 줄 수`)).toMatchObject({ pass: false });
  });

  it("commit된 파일 줄 수가 제출 기록의 줄 수와 다르면 실패한다", async () => {
    const { deps } = simulate("swea", stageSteps["accepted-primary"]);
    const checks = await judgeStage(
      deps,
      submittedState("swea", "accepted-primary", { lines: LINES + 100, renderedLines: 26 }),
      inputFor("accepted-primary")
    );

    expect(checks.find((check) => check.name === `${OFFSCREEN}: commit된 파일 줄 수 = 넣은 줄 수`)).toMatchObject({
      pass: false,
      expected: LINES + 100,
      actual: LINES
    });
  });

  it("Java·C++·이동 문제 단계와 다른 플랫폼은 렌더 줄 수를 보지 않는다", async () => {
    for (const stage of ["accepted-java", "accepted-cpp", "accepted-moved"] as const) {
      const { deps } = simulate("swea", stageSteps[stage]);

      expect(offscreen(await judgeStage(deps, stateFor("swea"), inputFor(stage)))).toEqual([]);
    }

    const { deps } = simulate("programmers", stageSteps["accepted-primary"]);

    expect(offscreen(await judgeStage(deps, stateFor("programmers"), inputFor("accepted-primary")))).toEqual([]);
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
    await cleanupRun({ config, deleteRunBranch, stateDir, lockPath: join(stateDir, "ego-qa.lock"), now: () => new Date("2026-11-29T13:00:00Z") }, state);

    expect(deleteRunBranch).toHaveBeenCalledWith(config, BRANCH);
    expect(readRunState(stateDir, state.runId).cleanedAt).toBe("2026-11-29T13:00:00.000Z");
  });

  it("상태 파일의 저장소가 지금 설정한 저장소와 다르면 아무것도 지우지 않고 멈춘다", async () => {
    const state = { ...stateFor("swea"), repository: "owner/another-repo" };
    const deleteRunBranch = vi.fn(async () => undefined);

    writeRunState(stateDir, state);

    await expect(
      cleanupRun({ config, deleteRunBranch, stateDir, lockPath: join(stateDir, "ego-qa.lock"), now: () => new Date() }, state)
    ).rejects.toThrow(/저장소/u);
    expect(deleteRunBranch).not.toHaveBeenCalled();
    expect(readRunState(stateDir, state.runId).cleanedAt).toBeUndefined();
  });
});
