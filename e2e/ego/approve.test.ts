import { describe, expect, it } from "vitest";

import { createApproval } from "./approve";

const NOW = new Date("2026-11-30T12:00:00.000Z");

describe("createApproval", () => {
  it("플랫폼 하나와 상한 6을 담는다", () => {
    expect(createApproval("leetcode", [], NOW, "ab12")).toEqual({
      ok: true,
      approval: { approvalId: "ap-leetcode-202611301200-ab12", platform: "leetcode", cap: 6, createdAt: NOW.toISOString(), submissions: [] }
    });
  });

  it("SWEA는 두 문제의 승인 당시 제출횟수를 모두, 그것만 받는다", () => {
    expect(createApproval("swea", ["AV134DPqAA8CFAYh=25", "AV5QSEhaA5sDFAUq=1"], NOW, "ab12")).toMatchObject({
      ok: true,
      approval: { sweaCounts: { AV134DPqAA8CFAYh: 25, AV5QSEhaA5sDFAUq: 1 } }
    });
    expect(createApproval("swea", ["AV134DPqAA8CFAYh=25"], NOW, "ab12").ok).toBe(false);
    expect(createApproval("swea", ["AV134DPqAA8CFAYh=25", "AV5QSEhaA5sDFAUq=1", "OTHER=3"], NOW, "ab12").ok).toBe(false);
    expect(createApproval("swea", ["AV134DPqAA8CFAYh=x"], NOW, "ab12").ok).toBe(false);
    expect(createApproval("leetcode", ["AV134DPqAA8CFAYh=25"], NOW, "ab12").ok).toBe(false);
    expect(createApproval("boj", [], NOW, "ab12").ok).toBe(false);
  });
});

describe("리뷰 blocker 4 재현", () => {
  const open = { approvalId: "ap-leetcode-202611301100-aa11", platform: "leetcode" as const, cap: 6, createdAt: NOW.toISOString(), submissions: [] };
  const spent = {
    ...open,
    submissions: Array.from({ length: 6 }, (_, index) => ({
      runId: "leetcode-202611301100-aa11", problemId: "1", stage: "accepted-primary" as const, problem: "primary" as const,
      ticketId: `t${index}`, codeHash: "h", lines: 1, submittedAt: NOW.toISOString()
    }))
  };

  it("같은 플랫폼에 열린 승인이 있으면 새 승인을 만들지 않는다", () => {
    expect(createApproval("leetcode", [], NOW, "ab12", { existing: [open], supersedes: open.approvalId, reason: "다시" }).ok).toBe(false);
  });

  it("앞 승인이 있으면 --supersedes(가장 최근 승인)와 --reason이 있어야 한다", () => {
    expect(createApproval("leetcode", [], NOW, "ab12", { existing: [spent] }).ok).toBe(false);
    expect(createApproval("leetcode", [], NOW, "ab12", { existing: [spent], supersedes: spent.approvalId }).ok).toBe(false);
    expect(createApproval("leetcode", [], NOW, "ab12", { existing: [spent], supersedes: "ap-leetcode-000000000000-0000", reason: "x" }).ok).toBe(false);
    expect(createApproval("leetcode", [], NOW, "ab12", { existing: [spent], supersedes: spent.approvalId, reason: "사용자가 재실행을 승인(2026-11-30)" })).toMatchObject({
      ok: true,
      approval: { supersedes: spent.approvalId, reason: "사용자가 재실행을 승인(2026-11-30)" }
    });
  });

  it("다른 플랫폼의 승인은 상관없다", () => {
    expect(createApproval("swea", ["AV134DPqAA8CFAYh=25", "AV5QSEhaA5sDFAUq=1"], NOW, "ab12", { existing: [open] }).ok).toBe(true);
  });
});
