import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_STATE_DIR } from "./runState";
import { codeFileInRunDir } from "./ticket";

let root: string;
const RUN = "swea-202611301200-ab12";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ego-ticket-"));
  mkdirSync(join(root, DEFAULT_STATE_DIR, `${RUN}-code`), { recursive: true });
  writeFileSync(join(root, DEFAULT_STATE_DIR, `${RUN}-code`, "primary.py"), "x");
  writeFileSync(join(root, "outside.py"), "x");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("codeFileInRunDir", () => {
  it("이번 run의 code 디렉터리 안 파일만 받는다", () => {
    const dir = join(root, DEFAULT_STATE_DIR, `${RUN}-code`);

    expect(codeFileInRunDir(root, RUN, join(dir, "primary.py"))).toMatch(/primary\.py$/u);
    expect(codeFileInRunDir(root, RUN, join(dir, "missing.py"))).toBeNull();
    expect(codeFileInRunDir(root, RUN, join(root, "outside.py"))).toBeNull();
    expect(codeFileInRunDir(root, RUN, join(dir, "..", "..", "..", "outside.py"))).toBeNull();
    expect(codeFileInRunDir(root, "other-202611301200-ab12", join(dir, "primary.py"))).toBeNull();

    // 디렉터리 안의 symlink가 밖을 가리키면 받지 않는다.
    symlinkSync(join(root, "outside.py"), join(dir, "link.py"));
    expect(codeFileInRunDir(root, RUN, join(dir, "link.py"))).toBeNull();
  });
});
