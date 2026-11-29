import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkLoadedBuild, confirmSettings, runPreflight, type PreflightDeps } from "./preflight";
import { readRunState } from "./runState";

const BUILD_ID = "6db7ef0 dist=0123456789ab";
const repository = {
  owner: "owner",
  name: "verification",
  fullName: "owner/verification",
  defaultBranch: "main",
  private: true,
  htmlUrl: "https://github.com/owner/verification"
};

describe("preflight", () => {
  let stateDir: string;
  let deps: PreflightDeps;
  let github: {
    fetchSyncRepository: ReturnType<typeof vi.fn>;
    sweepStaleRunBranches: ReturnType<typeof vi.fn>;
    createRunBranch: ReturnType<typeof vi.fn>;
    deleteRunBranch: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "ego-qa-preflight-"));
    github = {
      fetchSyncRepository: vi.fn(async () => repository),
      sweepStaleRunBranches: vi.fn(async () => []),
      createRunBranch: vi.fn(async () => ({ name: "e2e/uuid-1", sha: "basesha", protected: false })),
      deleteRunBranch: vi.fn(async () => undefined)
    };
    deps = {
      env: { E2E_GITHUB_REPOSITORY: "owner/verification", E2E_GITHUB_TOKEN: "test-token" },
      now: () => new Date("2026-11-29T12:34:00Z"),
      randomHex: (bytes) => "ab".repeat(bytes),
      repoRoot: "/repo",
      egoDist: "/ego/dist",
      stateDir,
      readFile: (path) => (path === "/ego/dist/BUILD_ID" ? `${BUILD_ID}\n` : null),
      hashDirectory: () => "0123456789ab",
      git: (args) => (args[0] === "rev-parse" ? "6db7ef0\n" : "\n"),
      github: github as unknown as PreflightDeps["github"]
    };
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
  });

  it("전부 맞으면 run branch를 만들고 상태 파일을 쓴다", async () => {
    const result = await runPreflight(deps, { platform: "swea", loadedBuildId: BUILD_ID });

    expect(result).toMatchObject({
      ok: true,
      platform: "swea",
      repository: "owner/verification",
      branch: "e2e/uuid-1",
      baseSha: "basesha"
    });

    if (!result.ok) {
      return;
    }

    expect(readRunState(stateDir, result.runId)).toMatchObject({
      branch: "e2e/uuid-1",
      nonce: result.nonce,
      buildId: BUILD_ID
    });
    expect(result.settingsUpdate).toEqual({
      syncRepository: repository,
      syncBranch: { name: "e2e/uuid-1", sha: "basesha", protected: false }
    });
    expect(github.sweepStaleRunBranches).toHaveBeenCalledTimes(1);
  });

  it("Verification Repository 설정이 없으면 GitHub을 부르지 않고 멈춘다", async () => {
    const result = await runPreflight({ ...deps, env: {} }, { platform: "swea", loadedBuildId: BUILD_ID });

    expect(result).toMatchObject({ ok: false });
    expect(github.fetchSyncRepository).not.toHaveBeenCalled();
    expect(github.createRunBranch).not.toHaveBeenCalled();
  });

  it("지원하지 않는 플랫폼은 거절한다", async () => {
    expect(await runPreflight(deps, { platform: "boj", loadedBuildId: BUILD_ID })).toMatchObject({ ok: false });
    expect(github.createRunBranch).not.toHaveBeenCalled();
  });

  it("GitHub이 돌려준 저장소가 설정과 다르면 branch를 만들지 않는다", async () => {
    github.fetchSyncRepository.mockResolvedValue({ ...repository, fullName: "owner/real-sync-repo" });

    const result = await runPreflight(deps, { platform: "leetcode", loadedBuildId: BUILD_ID });

    expect(result).toMatchObject({ ok: false });
    expect(github.createRunBranch).not.toHaveBeenCalled();
  });

  it("저장소 조회와 branch 생성 실패는 사유와 함께 실패로 돌려준다", async () => {
    github.createRunBranch.mockRejectedValue(new Error("실행 branch 생성 실패: HTTP 403"));

    const result = await runPreflight(deps, { platform: "leetcode", loadedBuildId: BUILD_ID });

    expect(result).toEqual({ ok: false, reason: expect.stringContaining("HTTP 403") });
  });

  it("상태 파일을 쓰지 못하면 만든 branch를 지운다", async () => {
    const result = await runPreflight(
      { ...deps, stateDir: "/dev/null/cannot-create" },
      { platform: "leetcode", loadedBuildId: BUILD_ID }
    );

    expect(result).toMatchObject({ ok: false });
    expect(github.deleteRunBranch).toHaveBeenCalledWith(expect.anything(), "e2e/uuid-1");
  });

  describe("checkLoadedBuild", () => {
    it("맞으면 null", () => {
      expect(checkLoadedBuild(deps, BUILD_ID)).toBeNull();
    });

    it("확장이 읽은 값이 복사본과 다르면 reload를 안내한다", () => {
      expect(checkLoadedBuild(deps, "1111111 dist=0123456789ab")).toMatch(/reload/u);
    });

    it("BUILD_ID가 없으면 복사부터 다시 하라고 한다", () => {
      expect(checkLoadedBuild({ ...deps, readFile: () => null }, BUILD_ID)).toMatch(/BUILD_ID/u);
    });

    it("복사한 commit이 이 worktree와 다르면 거절한다", () => {
      expect(checkLoadedBuild({ ...deps, git: (a) => (a[0] === "rev-parse" ? "9999999\n" : "\n") }, BUILD_ID)).toMatch(
        /worktree/u
      );
    });

    it("복사한 뒤 worktree가 dirty가 되면 거절한다", () => {
      expect(checkLoadedBuild({ ...deps, git: (a) => (a[0] === "rev-parse" ? "6db7ef0\n" : " M a.ts\n") }, BUILD_ID)).toMatch(
        /dirty/u
      );
    });

    it("복사한 뒤 dist/가 바뀌면 거절한다", () => {
      expect(
        checkLoadedBuild({ ...deps, hashDirectory: (dir) => (dir === "/repo/dist" ? "ffffffffffff" : "0123456789ab") }, BUILD_ID)
      ).toMatch(/dist\/가 바뀌었다/u);
    });

    it("ego dist를 손댔으면 거절한다", () => {
      expect(
        checkLoadedBuild({ ...deps, hashDirectory: (dir) => (dir === "/ego/dist" ? "ffffffffffff" : "0123456789ab") }, BUILD_ID)
      ).toMatch(/ego dist/u);
    });
  });

  describe("confirmSettings", () => {
    async function start(): Promise<string> {
      const result = await runPreflight(deps, { platform: "swea", loadedBuildId: BUILD_ID });

      if (!result.ok) {
        throw new Error("setup");
      }

      return result.runId;
    }

    it("저장소와 branch가 같으면 confirmedAt을 남긴다", async () => {
      const runId = await start();

      expect(
        confirmSettings(deps, { runId, repository: "Owner/Verification", branch: "e2e/uuid-1", autoSync: false })
      ).toEqual({ ok: true, autoSync: false });
      expect(readRunState(stateDir, runId).confirmedAt).toBe("2026-11-29T12:34:00.000Z");
    });

    it("실사용 Sync Repository가 들어 있으면 거절하고 confirmedAt을 남기지 않는다", async () => {
      const runId = await start();

      expect(
        confirmSettings(deps, { runId, repository: "owner/real-sync-repo", branch: "e2e/uuid-1", autoSync: false })
      ).toMatchObject({ ok: false });
      expect(readRunState(stateDir, runId).confirmedAt).toBeUndefined();
    });

    it("branch가 다르면 거절한다", async () => {
      const runId = await start();

      expect(
        confirmSettings(deps, { runId, repository: "owner/verification", branch: "main", autoSync: false })
      ).toMatchObject({ ok: false });
    });
  });
});
