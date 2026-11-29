import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hashDirectory, parseBuildId } from "./buildId";
import { assertEgoTarget, checkDistFresh, copyBuild, mirrorDirectory } from "./buildCopy";

describe("buildCopy", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ego-qa-copy-"));
    mkdirSync(join(root, "repo", "dist", "background"), { recursive: true });
    writeFileSync(join(root, "repo", "dist", "manifest.json"), "{}");
    writeFileSync(join(root, "repo", "dist", "background", "index.js"), "new");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it(".solve-sync-ego/dist가 아닌 대상은 거절한다", () => {
    expect(() => assertEgoTarget("/")).toThrow(/\.solve-sync-ego\/dist/u);
    expect(() => assertEgoTarget(join(root, "repo"))).toThrow(/\.solve-sync-ego\/dist/u);
    expect(() => assertEgoTarget(join(root, ".solve-sync-ego"))).toThrow(/\.solve-sync-ego\/dist/u);
    expect(assertEgoTarget(join(root, ".solve-sync-ego", "dist"))).toBe(
      join(root, ".solve-sync-ego", "dist")
    );
  });

  it("복사하고 대상에만 있던 파일은 지운다", () => {
    const target = join(root, ".solve-sync-ego", "dist");

    mkdirSync(join(target, "stale"), { recursive: true });
    writeFileSync(join(target, "stale", "old.js"), "old");
    writeFileSync(join(target, "manifest.json"), "outdated");

    const copied = mirrorDirectory(join(root, "repo", "dist"), target);

    expect(copied).toBe(2);
    expect(readFileSync(join(target, "manifest.json"), "utf8")).toBe("{}");
    expect(readFileSync(join(target, "background", "index.js"), "utf8")).toBe("new");
    expect(existsSync(join(target, "stale"))).toBe(false);
  });

  it("BUILD_ID를 대상에만 쓰고 저장소 dist에는 쓰지 않는다", () => {
    const target = join(root, ".solve-sync-ego", "dist");
    const result = copyBuild({
      repoRoot: join(root, "repo"),
      target,
      git: (args) => (args[0] === "rev-parse" ? "6db7ef0\n" : " M a.ts\n")
    });

    const written = readFileSync(join(target, "BUILD_ID"), "utf8").trim();

    expect(written).toBe(result.buildId);
    expect(parseBuildId(written)).toEqual({
      sha: "6db7ef0",
      dirty: true,
      distHash: hashDirectory(join(root, "repo", "dist"))
    });
    expect(existsSync(join(root, "repo", "dist", "BUILD_ID"))).toBe(false);
  });

  it("두 번째 복사도 BUILD_ID를 지우지 않고 같은 해시를 낸다", () => {
    const target = join(root, ".solve-sync-ego", "dist");
    const git = (args: string[]) => (args[0] === "rev-parse" ? "6db7ef0\n" : "\n");
    const first = copyBuild({ repoRoot: join(root, "repo"), target, git });
    const second = copyBuild({ repoRoot: join(root, "repo"), target, git });

    expect(second.buildId).toBe(first.buildId);
    expect(hashDirectory(target)).toBe(hashDirectory(join(root, "repo", "dist")));
  });

  it("대상이나 그 부모가 symlink면 따라가지 않고 거절한다", () => {
    const real = join(root, "elsewhere");

    mkdirSync(join(real, "dist"), { recursive: true });
    symlinkSync(real, join(root, ".solve-sync-ego"));

    expect(() => assertEgoTarget(join(root, ".solve-sync-ego", "dist"))).toThrow(/symlink/u);

    const parent = join(root, "p", ".solve-sync-ego");

    mkdirSync(parent, { recursive: true });
    symlinkSync(real, join(parent, "dist"));

    expect(() => assertEgoTarget(join(parent, "dist"))).toThrow(/symlink/u);
  });

  it("대상 안의 symlink를 따라가서 쓰거나 지우지 않는다", () => {
    const target = join(root, ".solve-sync-ego", "dist");
    const outside = join(root, "outside");

    mkdirSync(target, { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    writeFileSync(join(outside, "manifest.json"), "outside-manifest");
    // 같은 이름의 symlink(파일, 디렉터리)와 소스에 없는 symlink
    symlinkSync(join(outside, "manifest.json"), join(target, "manifest.json"));
    symlinkSync(outside, join(target, "background"));
    symlinkSync(outside, join(target, "stale-link"));

    mirrorDirectory(join(root, "repo", "dist"), target);

    expect(readFileSync(join(outside, "manifest.json"), "utf8")).toBe("outside-manifest");
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
    expect(existsSync(join(outside, "index.js"))).toBe(false);
    expect(readFileSync(join(target, "manifest.json"), "utf8")).toBe("{}");
    expect(existsSync(join(target, "stale-link"))).toBe(false);
  });

  describe("--skip-build의 신선도", () => {
    const file = (path: string, mtimeMs: number) => ({ path, mtimeMs });

    it("소스가 dist보다 늦게 바뀌었으면 낡은 빌드다", () => {
      expect(checkDistFresh({ distFiles: [file("a.js", 100), file("b.js", 200)], sourceFiles: [file("src/x.ts", 150)] })).toContain(
        "src/x.ts"
      );
    });

    it("dist가 모든 소스보다 늦으면 통과한다", () => {
      expect(checkDistFresh({ distFiles: [file("a.js", 300)], sourceFiles: [file("src/x.ts", 150)] })).toBeNull();
    });

    it("비어 있는 dist는 거절한다", () => {
      expect(checkDistFresh({ distFiles: [], sourceFiles: [] })).toContain("비어");
    });

    it("copyBuild: 빌드 뒤 소스를 고쳤으면 복사하지 않고 거절한다", () => {
      const repo = join(root, "repo");
      const target = join(root, ".solve-sync-ego", "dist");
      const old = new Date("2026-01-01T00:00:00Z");
      const recent = new Date("2026-02-01T00:00:00Z");

      mkdirSync(join(repo, "src"), { recursive: true });
      writeFileSync(join(repo, "src", "index.ts"), "x");
      for (const path of ["manifest.json", "background/index.js"]) {
        utimesSync(join(repo, "dist", path), old, old);
      }
      utimesSync(join(repo, "src", "index.ts"), recent, recent);

      const git = (args: string[]) => (args[0] === "rev-parse" ? "6db7ef0\n" : args[0] === "ls-files" ? "src/index.ts\n" : "\n");

      expect(() => copyBuild({ repoRoot: repo, target, git, skippedBuild: true })).toThrow(/src\/index\.ts/u);
      expect(existsSync(target)).toBe(false);
      // 빌드를 건너뛰지 않았다면(방금 빌드했다면) 이 검사를 타지 않는다.
      expect(copyBuild({ repoRoot: repo, target, git }).files).toBe(2);
    });
  });
});
