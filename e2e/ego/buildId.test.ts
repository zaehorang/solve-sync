import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { formatBuildId, hashDirectory, parseBuildId, readGitState } from "./buildId";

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
    const parts = { sha: "6db7ef0", dirty: true, distHash: "0123456789ab" };

    expect(formatBuildId(parts)).toBe("6db7ef0+dirty dist=0123456789ab");
    expect(parseBuildId(formatBuildId(parts))).toEqual(parts);
    expect(parseBuildId("6db7ef0")).toBeNull();
  });

  it("git 출력에서 sha와 dirty를 읽는다", () => {
    const clean = readGitState((args) => (args[0] === "rev-parse" ? "6db7ef0\n" : "\n"));
    const dirty = readGitState((args) => (args[0] === "rev-parse" ? "6db7ef0\n" : " M a.ts\n"));

    expect(clean).toEqual({ sha: "6db7ef0", dirty: false });
    expect(dirty.dirty).toBe(true);
  });
});
