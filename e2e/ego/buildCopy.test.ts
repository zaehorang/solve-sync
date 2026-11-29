import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { computeSourceFingerprint, hashDirectory, parseBuildId } from "./buildId";
import { assertEgoTarget, copyBuild, mirrorDirectory } from "./buildCopy";

const git = (args: string[]): string => (args[0] === "rev-parse" ? "6db7ef0\n" : "\n");

describe("buildCopy", () => {
  let root: string;
  let home: string;

  beforeEach(() => {
    // macOS의 tmpdir은 /var → /private/var symlink 아래에 있다. 정상 경로로 통과해야 한다.
    root = mkdtempSync(join(tmpdir(), "ego-qa-copy-"));
    home = join(root, "home");
    mkdirSync(home);
    mkdirSync(join(root, "repo", "dist", "background"), { recursive: true });
    writeFileSync(join(root, "repo", "dist", "manifest.json"), "{}");
    writeFileSync(join(root, "repo", "dist", "background", "index.js"), "new");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("{home}/.solve-sync-ego/dist 하나만 대상으로 받는다", () => {
    expect(() => assertEgoTarget("/", home)).toThrow(/가 아니다/u);
    expect(() => assertEgoTarget(join(root, "repo"), home)).toThrow(/가 아니다/u);
    expect(() => assertEgoTarget(join(home, ".solve-sync-ego"), home)).toThrow(/가 아니다/u);
    expect(() => assertEgoTarget(join(root, "other", ".solve-sync-ego", "dist"), home)).toThrow(/가 아니다/u);
    expect(assertEgoTarget(join(home, ".solve-sync-ego", "dist"), home)).toBe(join(home, ".solve-sync-ego", "dist"));
  });

  it(".solve-sync-ego나 dist가 symlink면 거절한다", () => {
    const real = join(root, "elsewhere");

    mkdirSync(join(real, "dist"), { recursive: true });
    symlinkSync(real, join(home, ".solve-sync-ego"));

    expect(() => assertEgoTarget(join(home, ".solve-sync-ego", "dist"), home)).toThrow(/symlink/u);

    rmSync(join(home, ".solve-sync-ego"));
    mkdirSync(join(home, ".solve-sync-ego"));
    symlinkSync(join(real, "dist"), join(home, ".solve-sync-ego", "dist"));

    expect(() => assertEgoTarget(join(home, ".solve-sync-ego", "dist"), home)).toThrow(/symlink/u);
  });

  it("home 아래가 아닌 경로는 symlink를 거치지 않았어도 거절한다(상위 경로 우회)", () => {
    const real = join(root, "elsewhere");

    mkdirSync(join(real, ".solve-sync-ego", "dist"), { recursive: true });
    symlinkSync(real, join(root, "link"));

    expect(() => assertEgoTarget(join(root, "link", ".solve-sync-ego", "dist"), home)).toThrow(/가 아니다/u);
  });

  it("home 자체가 symlink 아래에 있어도 그 realpath 기준이면 통과한다", () => {
    const linkedHome = join(root, "linked-home");

    symlinkSync(home, linkedHome);
    mkdirSync(join(home, ".solve-sync-ego", "dist"), { recursive: true });

    expect(assertEgoTarget(join(linkedHome, ".solve-sync-ego", "dist"), linkedHome)).toBe(
      join(linkedHome, ".solve-sync-ego", "dist")
    );
  });

  it("복사하고 대상에만 있던 파일은 지운다", () => {
    const target = join(home, ".solve-sync-ego", "dist");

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
    const target = join(home, ".solve-sync-ego", "dist");
    const result = copyBuild({
      repoRoot: join(root, "repo"),
      target,
      home,
      git: (args) => (args[0] === "rev-parse" ? "6db7ef0\n" : args[0] === "status" ? " M a.ts\n" : "\n")
    });

    const written = readFileSync(join(target, "BUILD_ID"), "utf8").trim();

    expect(written).toBe(result.buildId);
    expect(parseBuildId(written)).toEqual({
      sha: "6db7ef0",
      dirty: true,
      srcFingerprint: computeSourceFingerprint(join(root, "repo"), git),
      distHash: hashDirectory(join(root, "repo", "dist"))
    });
    expect(existsSync(join(root, "repo", "dist", "BUILD_ID"))).toBe(false);
  });

  it("두 번째 복사도 같은 BUILD_ID를 낸다", () => {
    const target = join(home, ".solve-sync-ego", "dist");
    const first = copyBuild({ repoRoot: join(root, "repo"), target, home, git });
    const second = copyBuild({ repoRoot: join(root, "repo"), target, home, git });

    expect(second.buildId).toBe(first.buildId);
    expect(hashDirectory(target)).toBe(hashDirectory(join(root, "repo", "dist")));
  });

  it("dist/가 없으면 복사하지 않는다", () => {
    rmSync(join(root, "repo", "dist"), { recursive: true });

    expect(() => copyBuild({ repoRoot: join(root, "repo"), target: join(home, ".solve-sync-ego", "dist"), home, git })).toThrow(
      /dist\//u
    );
  });

  it("대상 안의 symlink를 따라가서 쓰거나 지우지 않는다", () => {
    const target = join(home, ".solve-sync-ego", "dist");
    const outside = join(root, "outside");

    mkdirSync(target, { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    writeFileSync(join(outside, "manifest.json"), "outside-manifest");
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
});
