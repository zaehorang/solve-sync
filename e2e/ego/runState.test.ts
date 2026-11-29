import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { newRunId, readRunState, writeRunState, type RunState } from "./runState";

const state: RunState = {
  runId: "swea-202611291200-ab12",
  platform: "swea",
  repository: "owner/repo",
  branch: "e2e/uuid",
  baseSha: "abc123",
  nonce: "nonce-1",
  startedAt: "2026-11-29T12:00:00.000Z",
  buildId: "6db7ef0 dist=aabbccddeeff"
};

describe("runState", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ego-qa-state-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("쓴 상태를 그대로 읽는다", () => {
    writeRunState(dir, state);

    expect(readRunState(dir, state.runId)).toEqual(state);
  });

  it("상태 파일이 없으면 preflight부터 다시 하라고 말한다", () => {
    expect(() => readRunState(dir, "swea-202611291200-zzzz")).toThrow(/preflight/u);
  });

  it("경로 문자가 든 runId는 파일을 열기 전에 거절한다", () => {
    expect(() => readRunState(dir, "../../etc/passwd")).toThrow(/형식/u);
    expect(() => writeRunState(dir, { ...state, runId: "a/b" })).toThrow(/형식/u);
  });

  it("필수 값이 빈 상태 파일은 거절한다", () => {
    writeRunState(dir, { ...state, branch: "" });

    expect(() => readRunState(dir, state.runId)).toThrow(/branch/u);
  });

  it("runId에 플랫폼과 UTC 분 단위 시각을 넣는다", () => {
    expect(newRunId("leetcode", new Date("2026-11-29T12:34:56Z"), "ab12")).toBe(
      "leetcode-202611291234-ab12"
    );
  });
});
