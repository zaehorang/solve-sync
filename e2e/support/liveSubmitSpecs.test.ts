import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { LIVE_SUBMIT_SPECS } from "./liveSubmitSpecs";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const e2eDir = resolve(repoRoot, "e2e");
const playwrightBin = resolve(repoRoot, "node_modules/.bin/playwright");

/** `**\/e2e/...` 패턴을 저장소 기준 경로로 바꾼다. */
const listedPaths = LIVE_SUBMIT_SPECS.map((pattern) => pattern.replace(/^\*\*\//, ""));

function specFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);

    if (entry.isDirectory()) {
      return entry.name === "fixtures" ? [] : specFiles(path);
    }

    return entry.name.endsWith(".spec.ts") ? [path] : [];
  });
}

function toRepoPath(path: string): string {
  return relative(repoRoot, path).split(sep).join("/");
}

/** 남은 env가 있는 상태에서 목록을 뽑는다. `--list`는 test를 실행하지 않는다. */
function listedSpecFiles(args: readonly string[]): string[] {
  const output = execFileSync(playwrightBin, ["test", "--list", "--reporter=json", ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, CAPTURE_PLATFORM: "swea", E2E_CAPTURE_SWEA: "1" }
  });
  const report = JSON.parse(output) as { suites: Array<{ file: string }> };

  return report.suites.map((suite) => `e2e/${suite.file}`).sort();
}

describe("실제 채점 제출 spec 격리", () => {
  it("runCapture로 제출하는 spec은 모두 목록에 있다", () => {
    const submitting = specFiles(e2eDir)
      .filter((path) => /from "\.\/runCapture"/.test(readFileSync(path, "utf8")))
      .map(toRepoPath)
      .sort();

    expect(submitting).toEqual([...listedPaths].sort());
  });

  it("기본 실행 목록에 제출 spec이 없다", () => {
    const files = listedSpecFiles([]);

    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => listedPaths.includes(file))).toEqual([]);
  });

  it("캡처 설정은 제출 spec만 돈다", () => {
    expect(listedSpecFiles(["-c", "playwright.capture.config.ts"])).toEqual(
      [...listedPaths].sort()
    );
  });
});
