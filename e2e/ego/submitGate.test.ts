import { describe, expect, it } from "vitest";

import type { RunState } from "./runState";
import { STAGES, SUBMIT_CAP, type Stage } from "./stages";
import { consumeTicket, issueTicket, judgeArgs, recordJudgement, TICKET_TTL_MS } from "./submitGate";
import { codeHash } from "./submitLogic";

const NONCE = "ego-qa-0123456789abcdef";
const T0 = new Date("2026-11-30T12:00:00.000Z");
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const codeFor = (stage: Stage): string =>
  stage === "accepted-repeat" ? `primary\n# ${NONCE}\n` : `${stage}\n# ${NONCE}\n`;

function baseState(): RunState {
  return {
    runId: "leetcode-202611301200-ab12",
    platform: "leetcode",
    repository: "o/r",
    branch: "e2e/run-1800000000000-123e4567-e89b-12d3-a456-426614174000",
    baseSha: "base",
    nonce: NONCE,
    startedAt: T0.toISOString(),
    buildId: "abc1234 src=0 dist=0",
    confirmedAt: T0.toISOString(),
    confirmedAutoSync: true
  };
}

const confirmedNow = (state: RunState, now: Date): RunState => ({ ...state, confirmedAt: now.toISOString(), confirmedAutoSync: true });

/** 한 단계를 스크립트 경로대로 끝까지: 확인 → 발급 → 소비(누름) → judge 통과. */
function completeStage(state: RunState, stage: Stage, now: Date): RunState {
  if (stage === "run") {
    return recordJudgement(state, stage, true, now);
  }

  const code = stage === "accepted-primary" ? `primary\n# ${NONCE}\n` : codeFor(stage);
  const issued = issueTicket(confirmedNow(state, now), { stage, code, ticketId: `t-${stage}`, now });

  if (!issued.ok) {
    throw new Error(issued.reason);
  }

  const consumed = consumeTicket(issued.state, {
    ticketId: `t-${stage}`,
    liveHash: issued.ticket.codeHash,
    liveLanguage: issued.ticket.language,
    onProblemPage: true,
    now
  });

  if (!consumed.ok) {
    throw new Error(consumed.reason);
  }

  return recordJudgement(consumed.state, stage, true, now);
}

function stateBefore(stage: Stage): RunState {
  let state = baseState();

  for (const previous of STAGES.slice(0, STAGES.indexOf(stage))) {
    state = completeStage(state, previous, T0);
  }

  return state;
}

describe("issueTicket", () => {
  it("일곱 단계를 순서대로 돌면 채점 제출은 정확히 상한만큼이다", () => {
    let state = baseState();

    for (const stage of STAGES) {
      state = completeStage(state, stage, T0);
    }

    expect(state.submissions).toHaveLength(SUBMIT_CAP);
    expect(state.submissions?.map((record) => record.stage)).toEqual(STAGES.filter((stage) => stage !== "run"));
  });

  it("앞 단계 judge를 건너뛰면 발급하지 않는다", () => {
    const state = baseState();
    const result = issueTicket(state, { stage: "wrong", code: codeFor("wrong"), ticketId: "t", now: T0 });

    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? "" : result.reason).toContain("accepted-primary");
  });

  it("제출은 했지만 judge를 부르지 않았으면 다음 단계를 발급하지 않는다", () => {
    const issued = issueTicket(baseState(), { stage: "accepted-primary", code: codeFor("accepted-primary"), ticketId: "t1", now: T0 });

    if (!issued.ok) throw new Error(issued.reason);

    const consumed = consumeTicket(issued.state, { ticketId: "t1", liveHash: issued.ticket.codeHash, liveLanguage: "python3", onProblemPage: true, now: T0 });

    if (!consumed.ok) throw new Error(consumed.reason);

    const run = recordJudgement(consumed.state, "run", true, T0);

    expect(issueTicket(run, { stage: "wrong", code: codeFor("wrong"), ticketId: "t2", now: T0 }).ok).toBe(false);
  });

  it("판정이 한 번이라도 실패하면 다시 통과해도 더 발급하지 않는다", () => {
    let state = stateBefore("accepted-java");

    state = recordJudgement(state, "accepted-java", false, T0);

    expect(issueTicket(state, { stage: "accepted-cpp", code: codeFor("accepted-cpp"), ticketId: "t", now: T0 })).toMatchObject({ ok: false });

    state = recordJudgement(state, "accepted-java", true, at(1000));

    const again = issueTicket(confirmedNow(state, at(1000)), { stage: "accepted-cpp", code: codeFor("accepted-cpp"), ticketId: "t", now: at(1000) });

    expect(again.ok ? "" : again.reason).toContain("판정이 실패");
  });

  it("같은 단계를 두 번 발급하지 않는다", () => {
    const state = stateBefore("accepted-java");
    const done = completeStage(state, "accepted-java", T0);

    expect(issueTicket(done, { stage: "accepted-java", code: codeFor("accepted-java"), ticketId: "t", now: T0 })).toMatchObject({ ok: false });
  });

  it("상한에 닿으면 발급하지 않는다", () => {
    const state: RunState = {
      ...stateBefore("accepted-moved"),
      submissions: Array.from({ length: SUBMIT_CAP }, (_, index) => ({
        stage: STAGES.filter((stage) => stage !== "run")[Math.min(index, 4)]!,
        ticketId: `x${index}`,
        codeHash: "h",
        lines: 1,
        submittedAt: T0.toISOString()
      }))
    };
    const result = issueTicket(state, { stage: "accepted-moved", code: codeFor("accepted-moved"), ticketId: "t", now: T0 });

    expect(result.ok ? "" : result.reason).toContain("상한");
  });

  it("run은 채점 제출 단계가 아니다", () => {
    expect(issueTicket(stateBefore("run"), { stage: "run", code: codeFor("run"), ticketId: "t", now: T0 })).toMatchObject({ ok: false });
  });

  it("확인이 오래됐거나 Auto Sync를 확인하지 않았으면 발급하지 않는다", () => {
    const state = baseState();

    expect(issueTicket(state, { stage: "accepted-primary", code: codeFor("accepted-primary"), ticketId: "t", now: at(61_000) }).ok).toBe(false);
    expect(issueTicket({ ...state, confirmedAutoSync: false }, { stage: "accepted-primary", code: codeFor("accepted-primary"), ticketId: "t", now: T0 }).ok).toBe(false);
    expect(issueTicket({ ...state, confirmedAt: undefined }, { stage: "accepted-primary", code: codeFor("accepted-primary"), ticketId: "t", now: T0 }).ok).toBe(false);
  });

  it("nonce가 없는 code는 발급하지 않는다", () => {
    expect(issueTicket(baseState(), { stage: "accepted-primary", code: "print(1)\n", ticketId: "t", now: T0 })).toMatchObject({ ok: false });
  });

  it("accepted-repeat는 첫 Accepted와 같은 code만, wrong은 다른 code만", () => {
    const repeat = stateBefore("accepted-repeat");

    expect(issueTicket(repeat, { stage: "accepted-repeat", code: `other\n# ${NONCE}\n`, ticketId: "t", now: T0 }).ok).toBe(false);
    expect(issueTicket(repeat, { stage: "accepted-repeat", code: `primary\n# ${NONCE}\n`, ticketId: "t", now: T0 }).ok).toBe(true);
    expect(issueTicket(stateBefore("wrong"), { stage: "wrong", code: `primary\n# ${NONCE}\n`, ticketId: "t", now: T0 }).ok).toBe(false);
  });

  it("정리된 run에는 발급하지 않는다", () => {
    expect(issueTicket({ ...baseState(), cleanedAt: T0.toISOString() }, { stage: "accepted-primary", code: codeFor("accepted-primary"), ticketId: "t", now: T0 }).ok).toBe(false);
  });
});

describe("consumeTicket", () => {
  const issued = (() => {
    const result = issueTicket(baseState(), { stage: "accepted-primary", code: codeFor("accepted-primary"), ticketId: "t1", now: T0 });

    if (!result.ok) throw new Error(result.reason);

    return result;
  })();
  const good = { ticketId: "t1", liveHash: issued.ticket.codeHash, liveLanguage: "python3", onProblemPage: true, now: at(1000) };

  it("맞으면 허가를 지우고 제출 기록을 단다", () => {
    const result = consumeTicket(issued.state, good);

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    expect(result.state.ticket).toBeUndefined();
    expect(result.state.submissions).toEqual([
      { stage: "accepted-primary", ticketId: "t1", codeHash: codeHash(codeFor("accepted-primary")), lines: 3, submittedAt: at(1000).toISOString() }
    ]);
    // 같은 허가로 두 번 누르지 못한다.
    expect(consumeTicket(result.state, good).ok).toBe(false);
  });

  it.each([
    ["다른 허가 id", { ticketId: "t2" }],
    ["editor code가 다르다", { liveHash: "000000000000" }],
    ["언어가 다르다", { liveLanguage: "java" }],
    ["언어를 모른다", { liveLanguage: null }],
    ["다른 문제의 page", { onProblemPage: false }],
    ["만료", { now: at(TICKET_TTL_MS + 1) }]
  ])("%s면 누르지 않는다", (_name, patch) => {
    expect(consumeTicket(issued.state, { ...good, ...patch }).ok).toBe(false);
  });

  it("발급 뒤 판정 실패가 기록되면 소비하지 않는다", () => {
    expect(consumeTicket(recordJudgement(issued.state, "accepted-primary", false, T0), good).ok).toBe(false);
  });
});

describe("judgeArgs", () => {
  it("문제 id와 제출 기록의 줄 수·hash로 judge 인자를 만든다", () => {
    const state = stateBefore("accepted-moved");
    const done = completeStage(state, "accepted-moved", T0);
    const hash = codeHash(codeFor("accepted-moved"));

    expect(judgeArgs(done, "accepted-moved")).toEqual([
      "--run", done.runId, "--stage", "accepted-moved", "--problem", "2235", "--lines", "3", "--code-hash", hash, "--primary-problem", "1"
    ]);
    expect(judgeArgs(done, "run")).toEqual(["--run", done.runId, "--stage", "run", "--problem", "1"]);
    expect(judgeArgs(done, "wrong")).toEqual(["--run", done.runId, "--stage", "wrong", "--problem", "1"]);
  });
});
