import { describe, expect, it } from "vitest";

import type { ExtensionObservation, RunState } from "./runState";
import { STAGES, SUBMIT_CAP, type Stage } from "./stages";
import type { Approval } from "./stateStore";
import { consumeTicket, issueTicket, judgeArgs, recordJudgement, recordObservation, TICKET_TTL_MS, type ConsumeInput } from "./submitGate";
import { codeHash } from "./submitLogic";

const NONCE = "ego-qa-0123456789abcdef";
const T0 = new Date("2026-11-30T12:00:00.000Z");
const BRANCH = "e2e/run-1800000000000-123e4567-e89b-12d3-a456-426614174000";
const BUILD = "abc1234 src=0 dist=0";
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const PRIMARY = `primary\n# ${NONCE}\n`;
const codeFor = (stage: Stage): string => (stage === "accepted-primary" || stage === "accepted-repeat" ? PRIMARY : `${stage}\n# ${NONCE}\n`);

const extensionAt = (now: Date, patch: Partial<ExtensionObservation> = {}): ExtensionObservation => ({
  repository: "o/r",
  branch: BRANCH,
  autoSync: true,
  githubConnected: true,
  appAccess: true,
  extensionId: "ext",
  buildId: BUILD,
  spaceId: 14,
  observedAt: now.toISOString(),
  ...patch
});

function baseState(): RunState {
  return {
    runId: "leetcode-202611301200-ab12",
    platform: "leetcode",
    repository: "o/r",
    branch: BRANCH,
    baseSha: "base",
    nonce: NONCE,
    startedAt: T0.toISOString(),
    buildId: BUILD,
    approvalId: "ap-leetcode-202611301200-ab12",
    observation: extensionAt(T0),
    confirmedAt: T0.toISOString(),
    confirmedAutoSync: true
  };
}

function baseApproval(): Approval {
  return { approvalId: "ap-leetcode-202611301200-ab12", platform: "leetcode", cap: SUBMIT_CAP, createdAt: T0.toISOString(), submissions: [] };
}

/** 제출 직전: 스크립트가 확장을 다시 읽고 확인이 통과한 상태. */
const freshlyConfirmed = (state: RunState, now: Date): RunState => ({
  ...state,
  observation: extensionAt(now),
  confirmedAt: now.toISOString(),
  confirmedAutoSync: true
});

const consumeInput = (state: RunState, approval: Approval | null, now: Date, patch: Partial<ConsumeInput> = {}): ConsumeInput => ({
  ticketId: state.ticket?.id ?? "",
  liveHash: state.ticket?.codeHash ?? "",
  liveLanguage: state.ticket?.language ?? null,
  onProblemPage: true,
  pageSpaceId: 14,
  extension: extensionAt(now),
  sweaCount: null,
  approval,
  now,
  ...patch
});

interface World {
  state: RunState;
  approval: Approval;
}

/** 한 단계를 스크립트 경로대로 끝까지: 관찰·확인 → 발급 → 소비(누름) → 관찰 기록 → judge 통과. */
function completeStage(world: World, stage: Stage, now: Date): World {
  if (stage === "run") {
    const observed = recordObservation(world.state, { stage, ran: true, sampleMatches: null, newToasts: [], newHistory: [], at: now.toISOString() });

    return { ...world, state: recordJudgement(observed, stage, true, now) };
  }

  const issued = issueTicket(freshlyConfirmed(world.state, now), { stage, code: codeFor(stage), ticketId: `t-${stage}`, now, approval: world.approval });

  if (!issued.ok) {
    throw new Error(issued.reason);
  }

  const consumed = consumeTicket(issued.state, consumeInput(issued.state, world.approval, now));

  if (!consumed.ok) {
    throw new Error(consumed.reason);
  }

  const observed = recordObservation(consumed.state, {
    stage,
    verdict: stage === "wrong" ? "rejected" : "accepted",
    newToasts: stage === "wrong" ? [] : ["syncing", "synced"],
    newHistory: stage === "wrong" ? [] : ["leetcode:synced"],
    at: now.toISOString()
  });

  return { state: recordJudgement(observed, stage, true, now), approval: consumed.approval };
}

function worldBefore(stage: Stage): World {
  let world: World = { state: baseState(), approval: baseApproval() };

  for (const previous of STAGES.slice(0, STAGES.indexOf(stage))) {
    world = completeStage(world, previous, T0);
  }

  return world;
}

const issue = (world: World, stage: Stage, code = codeFor(stage), now = T0) =>
  issueTicket(freshlyConfirmed(world.state, now), { stage, code, ticketId: "t", now, approval: world.approval });

describe("issueTicket", () => {
  it("일곱 단계를 순서대로 돌면 채점 제출은 정확히 상한만큼이고 승인에도 같은 수가 남는다", () => {
    let world: World = { state: baseState(), approval: baseApproval() };

    for (const stage of STAGES) {
      world = completeStage(world, stage, T0);
    }

    expect(world.state.submissions).toHaveLength(SUBMIT_CAP);
    expect(world.approval.submissions.map((record) => record.stage)).toEqual(STAGES.filter((stage) => stage !== "run"));
    expect(world.approval.submissions.every((record) => record.runId === world.state.runId)).toBe(true);
  });

  it("앞 단계 judge를 건너뛰면 발급하지 않는다", () => {
    const result = issue({ state: baseState(), approval: baseApproval() }, "wrong");

    expect(result.ok ? "" : result.reason).toContain("accepted-primary");
  });

  it("판정이 한 번이라도 실패하면 다시 통과해도 더 발급하지 않는다", () => {
    const world = worldBefore("accepted-java");
    const failed = { ...world, state: recordJudgement(recordJudgement(world.state, "accepted-java", false, T0), "accepted-java", true, at(1000)) };
    const result = issue(failed, "accepted-cpp", codeFor("accepted-cpp"), at(1000));

    expect(result.ok ? "" : result.reason).toContain("판정이 실패");
  });

  it("같은 단계를 두 번 발급하지 않는다", () => {
    const done = completeStage(worldBefore("accepted-java"), "accepted-java", T0);

    expect(issue(done, "accepted-java").ok).toBe(false);
  });

  it("run은 채점 제출 단계가 아니다", () => {
    expect(issue(worldBefore("run"), "run").ok).toBe(false);
  });

  it("확장 관찰이 오래됐거나, 확인이 그 관찰보다 앞이거나, Auto Sync를 확인하지 않았으면 발급하지 않는다", () => {
    const world = { state: baseState(), approval: baseApproval() };
    const input = { stage: "accepted-primary" as const, code: PRIMARY, ticketId: "t", approval: world.approval };

    expect(issueTicket(world.state, { ...input, now: at(61_000) }).ok).toBe(false);
    expect(issueTicket({ ...world.state, confirmedAt: at(-1000).toISOString() }, { ...input, now: T0 }).ok).toBe(false);
    expect(issueTicket({ ...world.state, confirmedAutoSync: false }, { ...input, now: T0 }).ok).toBe(false);
    expect(issueTicket({ ...world.state, observation: extensionAt(T0, { autoSync: false }) }, { ...input, now: T0 }).ok).toBe(false);
    expect(issueTicket({ ...world.state, observation: extensionAt(T0, { buildId: "other" }) }, { ...input, now: T0 }).ok).toBe(false);
    expect(issueTicket({ ...world.state, observation: extensionAt(T0, { branch: "main" }) }, { ...input, now: T0 }).ok).toBe(false);
    expect(issueTicket(world.state, { ...input, now: T0 }).ok).toBe(true);
  });

  it("nonce가 없는 code는 발급하지 않는다", () => {
    expect(issue({ state: baseState(), approval: baseApproval() }, "accepted-primary", "print(1)\n").ok).toBe(false);
  });

  it("accepted-repeat는 첫 Accepted와 같은 code만, wrong은 다른 code만", () => {
    const repeat = worldBefore("accepted-repeat");

    expect(issue(repeat, "accepted-repeat", `other\n# ${NONCE}\n`).ok).toBe(false);
    expect(issue(repeat, "accepted-repeat", PRIMARY).ok).toBe(true);
    expect(issue(worldBefore("wrong"), "wrong", PRIMARY).ok).toBe(false);
  });

  it("정리된 run과 다른 플랫폼의 승인에는 발급하지 않는다", () => {
    const world = { state: baseState(), approval: baseApproval() };

    expect(issue({ ...world, state: { ...world.state, cleanedAt: T0.toISOString() } }, "accepted-primary").ok).toBe(false);
    expect(issue({ ...world, approval: { ...world.approval, platform: "swea" } }, "accepted-primary").ok).toBe(false);
    expect(issue({ ...world, approval: { ...world.approval, approvalId: "ap-other-202611301200-ab12" } }, "accepted-primary").ok).toBe(false);
  });

  it("run·wrong 관찰에 새 toast나 Sync History가 있으면 그 뒤를 발급하지 않는다", () => {
    const world = worldBefore("wrong");
    const dirty = { ...world, state: recordObservation(world.state, { stage: "run", ran: true, newToasts: ["syncing"], newHistory: [], at: T0.toISOString() }) };

    expect(issue(dirty, "wrong").ok ? "" : (issue(dirty, "wrong") as { reason: string }).reason).toContain("새 toast");
  });
});

describe("consumeTicket", () => {
  const world = { state: baseState(), approval: baseApproval() };
  const issued = (() => {
    const result = issue(world, "accepted-primary");

    if (!result.ok) throw new Error(result.reason);

    return result;
  })();

  it("맞으면 허가를 지우고 run과 승인에 제출 기록을 단다", () => {
    const result = consumeTicket(issued.state, consumeInput(issued.state, world.approval, at(1000)));

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    expect(result.state.ticket).toBeUndefined();
    expect(result.state.submissions).toEqual([
      { stage: "accepted-primary", problem: "primary", ticketId: "t", codeHash: codeHash(PRIMARY), lines: 3, submittedAt: at(1000).toISOString() }
    ]);
    expect(result.approval.submissions).toEqual([{ ...result.state.submissions![0], runId: issued.state.runId, problemId: "1" }]);
    // 같은 허가로 두 번 누르지 못한다.
    expect(consumeTicket(result.state, consumeInput(issued.state, result.approval, at(1000))).ok).toBe(false);
  });

  it.each<[string, unknown, number | null]>([
    ["양의 정수", 26, 26],
    ["null", null, null],
    ["0", 0, null],
    ["소수", 1.5, null],
    ["문자열", "26", null]
  ])("렌더 줄 수는 양의 정수만 기록한다(%s)", (_name, rendered, recorded) => {
    const result = consumeTicket(issued.state, consumeInput(issued.state, world.approval, at(1000), { renderedLines: rendered as number }));

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    expect(result.state.submissions![0]!.renderedLines).toBe(recorded);
  });

  it.each<[string, Partial<ConsumeInput>]>([
    ["다른 허가 id", { ticketId: "t2" }],
    ["editor code가 다르다", { liveHash: "000000000000" }],
    ["언어가 다르다", { liveLanguage: "java" }],
    ["언어를 모른다", { liveLanguage: null }],
    ["다른 문제의 page", { onProblemPage: false }],
    ["만료", { now: at(TICKET_TTL_MS + 1) }],
    ["확장의 Auto Sync가 꺼졌다", { extension: extensionAt(at(1000), { autoSync: false }) }],
    ["확장의 GitHub 연결이 끊겼다", { extension: extensionAt(at(1000), { githubConnected: false }) }],
    ["확장의 Sync Branch가 바뀌었다", { extension: extensionAt(at(1000), { branch: "main" }) }],
    ["다른 확장", { extension: extensionAt(at(1000), { extensionId: "other" }) }],
    ["확장이 다른 TaskSpace", { extension: extensionAt(at(1000), { spaceId: 99 }) }],
    ["문제 page가 다른 TaskSpace", { pageSpaceId: 99 }],
    ["승인이 없다", { approval: null }]
  ])("%s면 누르지 않는다", (_name, patch) => {
    expect(consumeTicket(issued.state, consumeInput(issued.state, world.approval, at(1000), patch)).ok).toBe(false);
  });

  it("발급 뒤 판정 실패가 기록되거나 승인 예산이 다른 run으로 다 쓰였으면 소비하지 않는다", () => {
    expect(consumeTicket(recordJudgement(issued.state, "accepted-primary", false, T0), consumeInput(issued.state, world.approval, at(1000))).ok).toBe(false);

    const spent: Approval = {
      ...world.approval,
      submissions: Array.from({ length: SUBMIT_CAP }, (_, index) => ({
        runId: "leetcode-202611301100-aa11", problemId: "1", stage: "accepted-primary" as const, problem: "primary" as const,
        ticketId: `x${index}`, codeHash: "h", lines: 1, submittedAt: T0.toISOString()
      }))
    };

    expect(consumeTicket(issued.state, consumeInput(issued.state, spent, at(1000))).ok).toBe(false);
  });

  it("SWEA는 page의 제출횟수가 승인 당시 값 + 이 승인의 그 문제 제출 수일 때만 소비한다", () => {
    const state: RunState = { ...baseState(), runId: "swea-202611301200-ab12", platform: "swea", approvalId: "ap-swea-202611301200-ab12" };
    const approval: Approval = {
      approvalId: "ap-swea-202611301200-ab12",
      platform: "swea",
      cap: SUBMIT_CAP,
      createdAt: T0.toISOString(),
      sweaCounts: { AV134DPqAA8CFAYh: 20, AV5QSEhaA5sDFAUq: 0 },
      submissions: []
    };
    const swea = issueTicket(freshlyConfirmed(state, T0), { stage: "accepted-primary", code: PRIMARY, ticketId: "s1", now: T0, approval });

    if (!swea.ok) throw new Error(swea.reason);

    const input = (count: { used: number; max: number } | null) => consumeInput(swea.state, approval, at(1000), { sweaCount: count });

    expect(consumeTicket(swea.state, input(null)).ok).toBe(false);
    expect(consumeTicket(swea.state, input({ used: 21, max: 99 })).ok).toBe(false);
    expect(consumeTicket(swea.state, input({ used: 20, max: 20 })).ok).toBe(false);

    const ok = consumeTicket(swea.state, input({ used: 20, max: 99 }));

    expect(ok.ok && ok.approval.submissions[0]?.problemId).toBe("AV134DPqAA8CFAYh");
  });
});

describe("judgeArgs", () => {
  it("문제 id와 제출 기록의 줄 수·hash로 judge 인자를 만든다", () => {
    const done = completeStage(worldBefore("accepted-moved"), "accepted-moved", T0).state;
    const hash = codeHash(codeFor("accepted-moved"));

    expect(judgeArgs(done, "accepted-moved")).toEqual([
      "--run", done.runId, "--stage", "accepted-moved", "--problem", "2235", "--lines", "3", "--code-hash", hash, "--primary-problem", "1"
    ]);
    expect(judgeArgs(done, "run")).toEqual(["--run", done.runId, "--stage", "run", "--problem", "1"]);
    expect(judgeArgs(done, "wrong")).toEqual(["--run", done.runId, "--stage", "wrong", "--problem", "1"]);
  });
});

describe("리뷰 blocker 재현", () => {
  it("3: 스크립트가 확장에서 직접 읽은 관찰이 없으면 발급하지 않는다", () => {
    // confirmedAt·confirmedAutoSync는 호출자가 넘긴 문자열로도 생긴다.
    const { observation: _none, ...state } = baseState();
    const result = issueTicket(state, { stage: "accepted-primary", code: PRIMARY, ticketId: "t", now: T0, approval: baseApproval() });

    expect(result.ok).toBe(false);
  });

  it("4: 같은 승인의 새 run은 앞 run이 쓴 제출을 합산한다", () => {
    const used = Array.from({ length: SUBMIT_CAP }, (_, index) => ({
      runId: "leetcode-202611301100-aa11",
      problemId: "1",
      stage: "accepted-primary" as const,
      problem: "primary" as const,
      ticketId: `x${index}`,
      codeHash: "h",
      lines: 1,
      submittedAt: T0.toISOString()
    }));
    const approval = { ...baseApproval(), submissions: used };
    const result = issueTicket(baseState(), { stage: "accepted-primary", code: PRIMARY, ticketId: "t", now: T0, approval });

    expect(result.ok).toBe(false);
  });

  it("6: run·wrong은 judge만으로는 통과로 치지 않는다 — 관찰 기록이 있어야 다음을 발급한다", () => {
    const world = worldBefore("accepted-repeat");
    const withoutObservations = { ...world, state: { ...world.state, observations: [] } };

    expect(issue(withoutObservations, "accepted-repeat", PRIMARY).ok).toBe(false);

    // 오답 제출이 timeout으로 끝났으면 judge가 통과해도 다음을 열지 않는다.
    const timedOut = {
      ...world,
      state: {
        ...world.state,
        observations: world.state.observations?.map((observation) => (observation.stage === "wrong" ? { ...observation, verdict: "timeout" } : observation))
      }
    };

    expect(issue(timedOut, "accepted-repeat", PRIMARY).ok).toBe(false);
    expect(issue(world, "accepted-repeat", PRIMARY).ok).toBe(true);
  });
});

describe("닫힌(대체된) 승인", () => {
  const closedApproval = (): Approval => ({ ...baseApproval(), closedAt: T0.toISOString(), supersededBy: "ap-leetcode-202611301300-cd34" });

  it("닫힌 승인으로는 허가를 내지 않는다", () => {
    const now = new Date(T0.getTime() + 1000);
    const issued = issueTicket(freshlyConfirmed(baseState(), now), { stage: "accepted-primary", code: codeFor("accepted-primary"), ticketId: "t", now, approval: closedApproval() });

    expect(issued.ok).toBe(false);
  });

  it("허가를 낸 뒤 승인이 닫히면 소비도 거부한다", () => {
    const world = worldBefore("accepted-primary");
    const issued = issue(world, "accepted-primary");

    expect(issued.ok).toBe(true);

    if (!issued.ok) {
      return;
    }

    const consumed = consumeTicket(issued.state, consumeInput(issued.state, closedApproval(), T0));

    expect(consumed.ok).toBe(false);
  });
});
