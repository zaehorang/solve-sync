// verify_repo_rules.mjs의 규칙마다 실패해야 하는 입력과 통과해야 하는 입력을 둔다.
// 임시 폴더에 작은 저장소를 만들어 findViolations로 판정한다.

import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findViolations } from "./verify_repo_rules.mjs";

const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), "verify-repo-rules-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function violations(root, rule) {
  return findViolations(root).filter((message) => message.startsWith(`[${rule}] `));
}

describe("코드 폴더 안의 markdown", () => {
  const rule = "코드 폴더 안의 markdown";

  it("대문자 확장자와 .markdown도 잡는다", () => {
    const root = repo({ "src/a/notes.md": "", "src/b/NOTES.MD": "", "e2e/guide.markdown": "", "scripts/x/README.Md": "" });
    expect(violations(root, rule)).toHaveLength(4);
  });

  it("docs/와 예외인 e2e/README.md는 통과한다", () => {
    expect(violations(repo({ "docs/a.md": "", "e2e/README.md": "" }), rule)).toEqual([]);
  });

  it("규칙이 적용되지 않는 경로는 읽지 않는다", () => {
    const root = repo({ ".local/plan.md": "", ".claude/worktrees/w/src/a/notes.md": "", "src/a/x.ts": "" });
    // 이전 순회는 저장소 루트 전체를 돌아 읽을 수 없는 .local/ 폴더에서 EACCES로 죽었다.
    const locked = join(root, ".local/locked");
    mkdirSync(locked);
    chmodSync(locked, 0o000);
    try {
      expect(violations(root, rule)).toEqual([]);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it("최상위 검사 경로가 symlink면 따라가지 않는다", () => {
    const outside = repo({ "notes.md": "" });
    const root = repo({});
    symlinkSync(outside, join(root, "src"));
    // 이전에는 src symlink를 따라가 바깥 폴더의 notes.md를 src/notes.md로 잡았다.
    expect(violations(root, rule)).toEqual([]);
  });

  it("끊어진 symlink인 markdown도 잡는다", () => {
    const root = repo({ "src/a/x.ts": "" });
    symlinkSync("missing.md", join(root, "src/a/notes.md"));
    expect(violations(root, rule)).toEqual([expect.stringContaining("src/a/notes.md")]);
  });
});

describe("sibling test", () => {
  it("같은 디렉터리에 <모듈>.test.ts가 없는 로직 파일만 잡는다", () => {
    const root = repo({ "src/shared/a.ts": "", "src/shared/a.test.ts": "", "src/shared/c.d.ts": "", "src/background/b.ts": "" });
    expect(violations(root, "sibling test")).toEqual([expect.stringContaining("src/background/b.ts")]);
  });

  it("sibling test가 끊어진 symlink면 없다고 본다", () => {
    const root = repo({ "src/shared/a.ts": "" });
    symlinkSync("missing.test.ts", join(root, "src/shared/a.test.ts"));
    expect(violations(root, "sibling test")).toEqual([expect.stringContaining("src/shared/a.ts")]);
  });
});
