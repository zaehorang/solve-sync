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
