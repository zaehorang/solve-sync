import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readApproval, withLock, writeNewApproval } from "./stateStore";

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

  it("오래되지 않은 잠금은 기다리다 시간이 지나면 실패한다", () => {
    const lock = join(dir, "lock");

    writeFileSync(lock, `${process.pid} 2026-11-30T00:00:00.000Z\n`);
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

describe("리뷰 blocker 1 재현", () => {
  it("살아 있는 프로세스의 잠금은 오래돼도 빼앗지 않는다", () => {
    const lock = join(dir, "lock");

    writeFileSync(lock, `${process.pid} 2026-11-30T00:00:00.000Z\n`);
    expect(() => withLock(lock, () => "stolen", { staleMs: -1, timeoutMs: 100 })).toThrow("잠금");
  });

  it("주인을 알 수 없는 잠금(형식 밖)은 빼앗지 않고 timeout으로 실패한다", () => {
    const lock = join(dir, "lock");

    writeFileSync(lock, "garbage\n");
    expect(() => withLock(lock, () => "stolen", { staleMs: -1, timeoutMs: 100 })).toThrow("잠금");
  });

  it("죽은 프로세스의 오래된 잠금은 치운다", async () => {
    const lock = join(dir, "lock");
    const child = await promisify(execFile)(process.execPath, ["-e", "console.log(process.pid)"]);

    writeFileSync(lock, `${child.stdout.trim()} 2026-11-30T00:00:00.000Z\n`);
    expect(withLock(lock, () => "ok", { staleMs: -1 })).toBe("ok");
  });

  it("잠금을 지우지 못하는 상태가 반복돼도 timeout으로 실패하고 진행하지 않는다", async () => {
    // 잠금 경로가 디렉터리면 열기는 EEXIST, 지우기는 실패한다. 예전 구현은 timeout 검사를 건너뛰어 끝나지 않았다.
    const lock = join(dir, "lockdir");
    const store = resolve("e2e/ego/stateStore.ts");
    const register = resolve("e2e/ego/register.mjs");
    const script = `
      const { withLock } = await import(${JSON.stringify(store)});
      try { withLock(${JSON.stringify(lock)}, () => console.log("RAN"), { staleMs: -1, timeoutMs: 200 }); }
      catch (error) { console.log("FAILED", error.message.includes("잠금")); }`;

    mkdirSync(lock);

    const result = await promisify(execFile)(process.execPath, ["--import", register, "--input-type=module", "-e", script], { timeout: 8000 }).catch((error: { killed?: boolean }) => ({ stdout: error.killed ? "KILLED" : "ERROR" }));

    expect(result.stdout.trim()).toBe("FAILED true");
  }, 15_000);
});

describe("writeNewApproval", () => {
  it("같은 id의 승인이 이미 있으면 덮어쓰지 않고 실패한다", () => {
    const approvals = join(dir, "approvals");
    const first = { approvalId: "ap-leetcode-202611301200-ab12", platform: "leetcode" as const, cap: 6, createdAt: "2026-11-30T12:00:00Z", closedAt: "2026-11-30T13:00:00Z", submissions: [] };

    writeNewApproval(approvals, first);
    expect(() => writeNewApproval(approvals, { ...first, closedAt: undefined })).toThrow();
    expect(readApproval(approvals, first.approvalId).closedAt).toBe("2026-11-30T13:00:00Z");
  });
});
