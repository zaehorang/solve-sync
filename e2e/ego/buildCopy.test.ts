import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hashDirectory, parseBuildId } from "./buildId";
import { assertEgoTarget, copyBuild, mirrorDirectory } from "./buildCopy";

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
});
