import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { withLock } from "./stateStore";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ego-lock-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("withLock", () => {
  it("프로세스 둘이 같은 파일을 읽고 고쳐 써도 갱신을 잃지 않는다", async () => {
    const counter = join(dir, "counter");
    const lock = join(dir, "lock");
    const store = resolve("e2e/ego/stateStore.ts");
    const register = resolve("e2e/ego/register.mjs");
    const script = `
      const { withLock } = await import(${JSON.stringify(store)});
      const fs = await import("node:fs");
      for (let i = 0; i < 40; i += 1) {
        withLock(${JSON.stringify(lock)}, () => {
          const value = Number(fs.readFileSync(${JSON.stringify(counter)}, "utf8"));
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
          fs.writeFileSync(${JSON.stringify(counter)}, String(value + 1));
        });
      }`;
    const run = () => promisify(execFile)(process.execPath, ["--import", register, "--input-type=module", "-e", script]);

    writeFileSync(counter, "0");
    await Promise.all([run(), run()]);

    expect(Number(readFileSync(counter, "utf8"))).toBe(80);
  });

  it("오래된 잠금(죽은 프로세스)은 치우고, 살아 있는 잠금은 기다리다 시간이 지나면 실패한다", () => {
    const lock = join(dir, "lock");

    writeFileSync(lock, "dead");
    expect(withLock(lock, () => "ok", { staleMs: -1 })).toBe("ok");

    writeFileSync(lock, "alive");
    expect(() => withLock(lock, () => "never", { timeoutMs: 50 })).toThrow("잠금");
  });

  it("fn이 throw해도 잠금을 푼다", () => {
    const lock = join(dir, "lock");

    expect(() => withLock(lock, () => {
      throw new Error("boom");
    })).toThrow("boom");
    expect(withLock(lock, () => "again", { timeoutMs: 50 })).toBe("again");
  });
});
