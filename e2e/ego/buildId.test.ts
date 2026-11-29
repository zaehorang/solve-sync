import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { computeSourceFingerprint, formatBuildId, hashDirectory, parseBuildId, readGitState } from "./buildId";

describe("buildId", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ego-qa-hash-"));
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "a.js"), "aaa");
    writeFileSync(join(dir, "sub", "b.js"), "bbb");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("같은 내용이면 같은 해시, 한 바이트만 달라도 다른 해시다", () => {
    const before = hashDirectory(dir);

    expect(hashDirectory(dir)).toBe(before);

    writeFileSync(join(dir, "sub", "b.js"), "bbc");

    expect(hashDirectory(dir)).not.toBe(before);
  });

  it("파일 이름이 바뀌어도 해시가 바뀐다", () => {
    const before = hashDirectory(dir);

    rmSync(join(dir, "a.js"));
    writeFileSync(join(dir, "c.js"), "aaa");

    expect(hashDirectory(dir)).not.toBe(before);
  });

  it("BUILD_ID 파일은 해시에 넣지 않는다", () => {
    const before = hashDirectory(dir);

    writeFileSync(join(dir, "BUILD_ID"), "anything");

    expect(hashDirectory(dir)).toBe(before);
  });

  it("형식을 만들고 되읽는다", () => {
    const parts = { sha: "6db7ef0", dirty: true, srcFingerprint: "abcdefabcdef", distHash: "0123456789ab" };

    expect(formatBuildId(parts)).toBe("6db7ef0+dirty src=abcdefabcdef dist=0123456789ab");
    expect(parseBuildId(formatBuildId(parts))).toEqual(parts);
    expect(parseBuildId("6db7ef0")).toBeNull();
  });

  it("git 출력에서 sha와 dirty를 읽는다", () => {
    const clean = readGitState((args) => (args[0] === "rev-parse" ? "6db7ef0\n" : "\n"));
    const dirty = readGitState((args) => (args[0] === "rev-parse" ? "6db7ef0\n" : " M a.ts\n"));

    expect(clean).toEqual({ sha: "6db7ef0", dirty: false });
    expect(dirty.dirty).toBe(true);
  });

  describe("computeSourceFingerprint", () => {
    const fakeGit = (diff: string, untracked: string) => (args: string[]) =>
      args[0] === "rev-parse" ? "headsha\n" : args[0] === "diff" ? diff : args[0] === "ls-files" ? untracked : "";

    it("같은 입력이면 같고, dirty diff·새 소스·VITE_ 변수가 바뀌면 달라진다", () => {
      const base = computeSourceFingerprint(dir, fakeGit("", ""));

      expect(computeSourceFingerprint(dir, fakeGit("", ""))).toBe(base);
      expect(computeSourceFingerprint(dir, fakeGit("diff --git a/src/x.ts", ""))).not.toBe(base);
      expect(computeSourceFingerprint(dir, (args) => (args[0] === "rev-parse" ? "other\n" : ""))).not.toBe(base);

      writeFileSync(join(dir, "new.ts"), "v1");
      const withNew = computeSourceFingerprint(dir, fakeGit("", "new.ts\n"));

      expect(withNew).not.toBe(base);

      writeFileSync(join(dir, "new.ts"), "v2");

      expect(computeSourceFingerprint(dir, fakeGit("", "new.ts\n"))).not.toBe(withNew);
    });

    it(".env의 중복 키 순서가 바뀌면 달라진다(뒤의 값이 이긴다)", () => {
      writeFileSync(join(dir, ".env"), "VITE_A=1\nVITE_A=2\n");
      const first = computeSourceFingerprint(dir, fakeGit("", ""));

      writeFileSync(join(dir, ".env"), "VITE_A=2\nVITE_A=1\n");

      expect(computeSourceFingerprint(dir, fakeGit("", ""))).not.toBe(first);
    });

    it(".env의 VITE_ 줄만 입력으로 센다", () => {
      const base = computeSourceFingerprint(dir, fakeGit("", ""));

      writeFileSync(join(dir, ".env"), "E2E_GITHUB_TOKEN=secret-one\n");

      expect(computeSourceFingerprint(dir, fakeGit("", ""))).not.toBe(base); // 파일이 생기면 빈 목록으로 기록된다
      const withoutVite = computeSourceFingerprint(dir, fakeGit("", ""));

      writeFileSync(join(dir, ".env"), "E2E_GITHUB_TOKEN=secret-two\n");

      expect(computeSourceFingerprint(dir, fakeGit("", ""))).toBe(withoutVite);

      writeFileSync(join(dir, ".env"), "E2E_GITHUB_TOKEN=secret-two\nVITE_GITHUB_APP_CLIENT_ID=abc\n");

      expect(computeSourceFingerprint(dir, fakeGit("", ""))).not.toBe(withoutVite);
    });
  });
});
