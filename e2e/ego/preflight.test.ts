import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkLoadedBuild, confirmSettings, runPreflight, type ConfirmInput, type PreflightDeps } from "./preflight";
import { readRunState } from "./runState";
import { markerContent } from "./verificationMarker";

const BUILD_ID = "6db7ef0 src=aaaaaaaaaaaa dist=0123456789ab";
const BRANCH = "e2e/run-1800000000000-123e4567-e89b-12d3-a456-426614174000";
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
    readFileAtRef: ReturnType<typeof vi.fn>;
    listCommitsSince: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "ego-qa-preflight-"));
    github = {
      fetchSyncRepository: vi.fn(async () => repository),
      sweepStaleRunBranches: vi.fn(async () => []),
      createRunBranch: vi.fn(async () => ({ name: BRANCH, sha: "basesha", protected: false })),
      deleteRunBranch: vi.fn(async () => undefined),
      readFileAtRef: vi.fn(async () => markerContent("owner/verification")),
      listCommitsSince: vi.fn(async () => [])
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
      fingerprint: () => "aaaaaaaaaaaa",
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
      branch: BRANCH,
      baseSha: "basesha"
    });

    if (!result.ok) {
      return;
    }

    expect(readRunState(stateDir, result.runId)).toMatchObject({
      branch: BRANCH,
      nonce: result.nonce,
      buildId: BUILD_ID
    });
    expect(result.settingsUpdate).toEqual({
      syncRepository: repository,
      syncBranch: { name: BRANCH, sha: "basesha", protected: false }
    });
    expect(github.sweepStaleRunBranches).toHaveBeenCalledTimes(1);
  });

  it("Verification Repository 설정이 없으면 GitHub을 부르지 않고 멈춘다", async () => {
    const result = await runPreflight({ ...deps, env: {} }, { platform: "swea", loadedBuildId: BUILD_ID });

    expect(result).toMatchObject({ ok: false });
    expect(github.fetchSyncRepository).not.toHaveBeenCalled();
    expect(github.createRunBranch).not.toHaveBeenCalled();
  });

  it("표식이 없는 저장소는 이름이 설정과 같아도 branch를 만들지 않는다", async () => {
    // 환경 변수가 실사용 Sync Repository를 가리키는 경우: 이름은 같지만 표식이 없다.
    github.readFileAtRef.mockResolvedValue(null);

    const result = await runPreflight(deps, { platform: "swea", loadedBuildId: BUILD_ID });

    expect(result).toEqual({ ok: false, reason: expect.stringContaining(".solve-sync-verification.json") });
    expect(github.sweepStaleRunBranches).not.toHaveBeenCalled();
    expect(github.createRunBranch).not.toHaveBeenCalled();
  });

  it("다른 저장소를 가리키는 표식은 거절한다", async () => {
    github.readFileAtRef.mockResolvedValue(markerContent("owner/another"));

    expect(await runPreflight(deps, { platform: "swea", loadedBuildId: BUILD_ID })).toMatchObject({ ok: false });
    expect(github.createRunBranch).not.toHaveBeenCalled();
  });

  it("표식은 default branch에서 읽는다", async () => {
    await runPreflight(deps, { platform: "swea", loadedBuildId: BUILD_ID });

    expect(github.readFileAtRef).toHaveBeenCalledWith(expect.anything(), ".solve-sync-verification.json", "main");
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
    expect(github.deleteRunBranch).toHaveBeenCalledWith(expect.anything(), BRANCH);
  });

  describe("checkLoadedBuild", () => {
    it("맞으면 null", () => {
      expect(checkLoadedBuild(deps, BUILD_ID)).toBeNull();
    });

    it("확장이 읽은 값이 복사본과 다르면 reload를 안내한다", () => {
      expect(checkLoadedBuild(deps, "1111111 src=aaaaaaaaaaaa dist=0123456789ab")).toMatch(/reload/u);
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

    it("빌드 뒤 소스를 고치고 다시 빌드하지 않았으면 거절한다(--skip-build 같은 낡은 산출물)", () => {
      expect(checkLoadedBuild({ ...deps, fingerprint: () => "bbbbbbbbbbbb" }, BUILD_ID)).toMatch(/소스/u);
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

    const readback = (runId: string, patch: Partial<ConfirmInput> = {}): ConfirmInput => ({
      runId,
      repository: "Owner/Verification",
      branch: BRANCH,
      githubConnected: true,
      appAccess: true,
      autoSync: false,
      requireAutoSync: false,
      ...patch
    });

    it("확장의 실제 값이 표식 있는 저장소와 run branch에 맞으면 confirmedAt을 남긴다", async () => {
      const runId = await start();

      expect(await confirmSettings(deps, readback(runId))).toEqual({ ok: true, autoSync: false });
      expect(readRunState(stateDir, runId).confirmedAt).toBe("2026-11-29T12:34:00.000Z");
      expect(github.listCommitsSince).toHaveBeenCalled();
    });

    it("실사용 Sync Repository가 들어 있으면 거절하고 confirmedAt을 남기지 않는다", async () => {
      const runId = await start();

      expect(await confirmSettings(deps, readback(runId, { repository: "owner/real-sync-repo" }))).toMatchObject({ ok: false });
      expect(readRunState(stateDir, runId).confirmedAt).toBeUndefined();
    });

    it("상태 파일이 아니라 지금 저장소의 표식을 기준으로 한다 — 표식이 사라졌으면 거절한다", async () => {
      const runId = await start();

      github.readFileAtRef.mockResolvedValue(null);

      expect(await confirmSettings(deps, readback(runId))).toMatchObject({ ok: false, reason: expect.stringContaining(".solve-sync-verification.json") });
    });

    it("상태 파일의 저장소가 지금 설정과 다르면 거절한다", async () => {
      const runId = await start();
      const other = { ...deps, env: { E2E_GITHUB_REPOSITORY: "owner/another", E2E_GITHUB_TOKEN: "t" } };

      expect(await confirmSettings(other, readback(runId))).toMatchObject({ ok: false });
      expect(github.fetchSyncRepository).toHaveBeenCalledTimes(1); // preflight의 한 번뿐
    });

    it("branch가 다르면 거절한다", async () => {
      const runId = await start();

      expect(await confirmSettings(deps, readback(runId, { branch: "main" }))).toMatchObject({ ok: false });
    });

    it("run branch가 사라졌으면 거절한다", async () => {
      const runId = await start();

      github.listCommitsSince.mockRejectedValue(new Error("branch에서 base commit을 찾지 못했다"));

      expect(await confirmSettings(deps, readback(runId))).toMatchObject({ ok: false, reason: expect.stringContaining("run branch") });
    });

    it("GitHub에 연결돼 있지 않으면 거절한다", async () => {
      const runId = await start();

      expect(await confirmSettings(deps, readback(runId, { githubConnected: false }))).toMatchObject({ ok: false });
    });

    it("확장의 App token으로 저장소에 접근하지 못하면 사람이 설치 범위에 추가하도록 알리고 멈춘다", async () => {
      const runId = await start();
      const result = await confirmSettings(deps, readback(runId, { appAccess: false }));

      expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("App 설치 범위에 저장소가 없다") });
      expect(readRunState(stateDir, runId).confirmedAt).toBeUndefined();
    });

    it("제출 직전 확인은 Auto Sync가 실제로 켜져 있어야 통과한다", async () => {
      const runId = await start();

      expect(await confirmSettings(deps, readback(runId, { autoSync: false, requireAutoSync: true }))).toMatchObject({ ok: false });
      expect(await confirmSettings(deps, readback(runId, { autoSync: true, requireAutoSync: true }))).toEqual({ ok: true, autoSync: true });
    });
  });
});
