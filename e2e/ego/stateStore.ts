/** ego QA 상태 파일의 프로세스 간 잠금과 승인 파일.
 *
 * 실행 상태(`.local/ego-qa/<runId>.json`)와 승인(`~/.solve-sync-ego/approvals/<id>.json`)은 여러
 * 프로세스가 고친다: `ego:preflight --confirm`, `ego:ticket`, `ego:judge`, ego 스크립트의 제출 함수.
 * 읽고 고쳐 쓰는 사이에 다른 프로세스가 쓰면 소비한 허가가 되살아나거나 제출 기록이 사라진다. 그래서
 * 모든 갱신은 잠금 하나(`lockPath`) 안에서 **다시 읽고** 고쳐 쓴다. 잠금 안의 일은 동기 함수라 짧다.
 *
 * 승인은 worktree 밖(`~/.solve-sync-ego/`)에 둔다. worktree를 바꾸거나 새 run을 만들어도 같은 승인의
 * 제출을 합산해야 하기 때문이다.
 *
 * ego-browser의 Node 런타임에서도 import된다. 값 import는 Node 내장 모듈과 `./runState`뿐이다.
 */
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { CodingPlatform } from "../../src/shared/types";
import { DEFAULT_STATE_DIR, readRunState, writeRunState, type RunState, type SubmissionRecord } from "./runState";

export interface StorePaths {
  readonly stateDir: string;
  readonly approvalDir: string;
  readonly lockPath: string;
}

export const EGO_HOME = join(homedir(), ".solve-sync-ego");

export function defaultPaths(repoRoot: string): StorePaths {
  return {
    stateDir: join(repoRoot, DEFAULT_STATE_DIR),
    approvalDir: join(EGO_HOME, "approvals"),
    lockPath: join(EGO_HOME, "ego-qa.lock")
  };
}

const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** 잠금을 잡고 `fn`을 부른다. 잠금 파일은 `wx`로 만들어 한 프로세스만 성공한다.
 *
 * 잠금 안의 일은 밀리초 단위다. `staleMs`보다 오래된 잠금은 죽은 프로세스가 남긴 것으로 보고 지운다. */
export function withLock<T>(lockPath: string, fn: () => T, options: { timeoutMs?: number; staleMs?: number } = {}): T {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const staleMs = options.staleMs ?? 30_000;
  const deadline = Date.now() + timeoutMs;

  mkdirSync(dirname(lockPath), { recursive: true });

  for (;;) {
    try {
      const fd = openSync(lockPath, "wx");

      writeSync(fd, `${process.pid} ${new Date().toISOString()}\n`);
      closeSync(fd);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }

      try {
        if (Date.now() - statSync(lockPath).mtimeMs > staleMs) {
          rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }

      if (Date.now() > deadline) {
        throw new Error(`ego QA 상태 잠금(${lockPath})을 ${timeoutMs}ms 안에 얻지 못했다.`);
      }

      sleep(20);
    }
  }

  try {
    return fn();
  } finally {
    rmSync(lockPath, { force: true });
  }
}

/** 잠금 안에서 실행 상태를 다시 읽고 고쳐 쓴다. */
export function updateRunState(paths: StorePaths, runId: string, fn: (state: RunState) => RunState): RunState {
  return withLock(paths.lockPath, () => {
    const next = fn(readRunState(paths.stateDir, runId));

    writeRunState(paths.stateDir, next);

    return next;
  });
}

/** 승인 하나. 사용자가 승인한 범위가 정본이고, 같은 승인에 속한 모든 run의 채점 제출이 여기 합산된다. */
export interface Approval {
  readonly approvalId: string;
  readonly platform: CodingPlatform;
  /** 이 승인으로 할 수 있는 채점 제출 수. */
  readonly cap: number;
  /** SWEA만: 승인 당시 page의 `제출횟수 N/99`의 N. key는 contestProbId. */
  readonly sweaCounts?: Readonly<Record<string, number>>;
  readonly createdAt: string;
  readonly submissions: readonly ApprovalSubmission[];
}

export interface ApprovalSubmission extends SubmissionRecord {
  readonly runId: string;
  /** judge의 `--problem` 값. SWEA 제출횟수 대조에 쓴다. */
  readonly problemId: string;
}

const APPROVAL_ID_PATTERN = /^ap-[a-z0-9][a-z0-9-]{2,63}$/u;

function approvalPath(dir: string, approvalId: string): string {
  if (!APPROVAL_ID_PATTERN.test(approvalId)) {
    throw new Error(`승인 id 형식이 아니다: ${approvalId}`);
  }

  return join(dir, `${approvalId}.json`);
}

export function readApproval(dir: string, approvalId: string): Approval {
  let raw: string;

  try {
    raw = readFileSync(approvalPath(dir, approvalId), "utf8");
  } catch {
    throw new Error(`승인 파일이 없다: ${approvalId}. 메인 세션이 사용자 승인을 받고 ego:approve로 만든다.`);
  }

  const parsed = JSON.parse(raw) as Partial<Approval>;

  if (parsed.approvalId !== approvalId || typeof parsed.platform !== "string" || typeof parsed.cap !== "number" || !Array.isArray(parsed.submissions)) {
    throw new Error(`승인 파일이 깨졌다: ${approvalId}`);
  }

  return parsed as Approval;
}

export function writeApproval(dir: string, approval: Approval): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(approvalPath(dir, approval.approvalId), `${JSON.stringify(approval, null, 2)}\n`, "utf8");
}

/** 잠금 안에서 실행 상태와 그 run의 승인을 함께 다시 읽고 고쳐 쓴다. `fn`이 `null`을 돌려주면 아무것도 쓰지 않는다. */
export function updateRunAndApproval<T>(
  paths: StorePaths,
  runId: string,
  fn: (state: RunState, approval: Approval | null) => { state: RunState; approval?: Approval; result: T } | { result: T }
): T {
  return withLock(paths.lockPath, () => {
    const state = readRunState(paths.stateDir, runId);
    const approval = state.approvalId === undefined ? null : readApproval(paths.approvalDir, state.approvalId);
    const out = fn(state, approval);

    if ("state" in out) {
      if (out.approval !== undefined) {
        writeApproval(paths.approvalDir, out.approval);
      }

      writeRunState(paths.stateDir, out.state);
    }

    return out.result;
  });
}
