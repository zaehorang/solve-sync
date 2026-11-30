/** ego QA의 단계와 문제. 판정(`judge.ts`), 제출 허가(`submitGate.ts`), 브라우저 조작(`pageOps.ts`)이
 * 같은 표를 본다.
 *
 * 이 파일은 ego-browser의 Node 런타임에서도 import된다(`pageOps.ts` 경유). 그래서 값 import를
 * 두지 않는다. type import는 Node의 type stripping이 지운다.
 */
import type { CodingPlatform, SupportedLanguage } from "../../src/shared/types";

/** `docs/platforms/README.md` 검증 공통 계약의 2~8단계. 이 순서대로만 진행한다. */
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

export type ProblemRole = "primary" | "moved";

export function isStage(value: string): value is Stage {
  return STAGES.some((stage) => stage === value);
}

export interface StagePlan {
  /** 채점 제출을 하는 단계인가. `run`만 아니다(Run은 채점이 아니다). */
  readonly graded: boolean;
  /** 화면이 내야 하는 결과. */
  readonly expect: "accepted" | "rejected" | "none";
  readonly language: SupportedLanguage;
  readonly problem: ProblemRole;
}

export const STAGE_PLAN: Record<Stage, StagePlan> = {
  "accepted-primary": { graded: true, expect: "accepted", language: "python3", problem: "primary" },
  run: { graded: false, expect: "none", language: "python3", problem: "primary" },
  wrong: { graded: true, expect: "rejected", language: "python3", problem: "primary" },
  "accepted-repeat": { graded: true, expect: "accepted", language: "python3", problem: "primary" },
  "accepted-java": { graded: true, expect: "accepted", language: "java", problem: "primary" },
  "accepted-cpp": { graded: true, expect: "accepted", language: "cpp", problem: "primary" },
  "accepted-moved": { graded: true, expect: "accepted", language: "python3", problem: "moved" }
};

/** 실행당 채점 제출 상한. Accepted 5 + 실패 제출 1. 승인 항목이며 `STAGE_PLAN`의 graded 단계 수와 같다. */
export const SUBMIT_CAP = 6;

export interface EgoProblem {
  /** judge의 `--problem` 값(Solution Catalog의 frontendId·problemId). */
  readonly judgeId: string;
  /** page URL에 들어가는 값(LeetCode는 titleSlug, 나머지는 judgeId와 같다). */
  readonly pageKey: string;
}

/** 기준 문제와 이동할 문제(2026-11-29 실측). 승인 표(`/ego-qa` skill)와 같아야 한다. */
export const EGO_PROBLEMS: Record<CodingPlatform, Record<ProblemRole, EgoProblem>> = {
  leetcode: {
    primary: { judgeId: "1", pageKey: "two-sum" },
    moved: { judgeId: "2235", pageKey: "add-two-integers" }
  },
  programmers: {
    primary: { judgeId: "120804", pageKey: "120804" },
    moved: { judgeId: "120803", pageKey: "120803" }
  },
  swea: {
    primary: { judgeId: "AV134DPqAA8CFAYh", pageKey: "AV134DPqAA8CFAYh" },
    moved: { judgeId: "AV5QSEhaA5sDFAUq", pageKey: "AV5QSEhaA5sDFAUq" }
  }
};
