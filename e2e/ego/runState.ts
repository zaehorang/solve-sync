/** ego QA 실행 상태 파일.
 *
 * 사전 확인이 만들고 사후 판정이 읽는다. 에이전트의 기억이 아니라 파일이 실행의
 * 정본이다. token은 넣지 않는다 — run branch 이름, nonce, base sha처럼 저장소가
 * 이미 아는 값만 담는다. 위치는 `.local/`(추적하지 않는다).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { CodingPlatform, SupportedLanguage } from "../../src/shared/types";
import type { ProblemRole, Stage } from "./stages";

/** 채점 제출 한 번의 허가. `ego:ticket`이 확장 설정을 확인한 직후 발급하고, 제출 함수가 누르기
 * 직전에 소비한다. code 원문은 담지 않고 hash와 줄 수만 담는다. */
export interface SubmitTicket {
  readonly id: string;
  readonly stage: Stage;
  readonly codeHash: string;
  readonly lines: number;
  readonly language: SupportedLanguage;
  readonly problem: ProblemRole;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

/** 실제로 누른 채점 제출. 버튼을 누르기 **전에** 적는다 — 누른 뒤 죽어도 센다. */
export interface SubmissionRecord {
  readonly stage: Stage;
  readonly ticketId: string;
  readonly codeHash: string;
  readonly lines: number;
  readonly submittedAt: string;
}

export interface JudgedRecord {
  readonly stage: Stage;
  readonly ok: boolean;
  readonly at: string;
}

export interface RunState {
  readonly runId: string;
  readonly platform: CodingPlatform;
  /** `owner/name`. */
  readonly repository: string;
  readonly branch: string;
  readonly baseSha: string;
  readonly nonce: string;
  readonly startedAt: string;
  readonly buildId: string;
  /** `--confirm`이 통과한 시각. 확장 설정을 되읽어 대상이 맞는 것을 본 뒤다. */
  readonly confirmedAt?: string;
  /** 마지막 `--confirm`이 Auto Sync가 켜진 것을 확인했는가. 제출 허가는 이것이 `true`일 때만 나온다. */
  readonly confirmedAutoSync?: boolean;
  /** 발급했지만 아직 쓰지 않은 제출 허가. 하나뿐이다. */
  readonly ticket?: SubmitTicket;
  readonly submissions?: readonly SubmissionRecord[];
  /** `ego:judge`가 단계마다 남긴 결과. 실패가 하나라도 있으면 더 제출하지 않는다. */
  readonly judged?: readonly JudgedRecord[];
  readonly cleanedAt?: string;
}

export const DEFAULT_STATE_DIR = ".local/ego-qa";

/** runId는 파일 이름이 되므로 경로 문자를 허용하지 않는다. */
const RUN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{2,63}$/u;

function statePath(stateDir: string, runId: string): string {
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error(`runId 형식이 아니다: ${runId}`);
  }

  return join(stateDir, `${runId}.json`);
}

export function writeRunState(stateDir: string, state: RunState): string {
  const path = statePath(stateDir, state.runId);

  mkdirSync(stateDir, { recursive: true });
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, "utf8");

  return path;
}

export function readRunState(stateDir: string, runId: string): RunState {
  const path = statePath(stateDir, runId);
  let raw: string;

  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new Error(`실행 상태 파일이 없다: ${runId}. 사전 확인(preflight)부터 다시 한다.`);
  }

  const parsed = JSON.parse(raw) as Partial<RunState>;
  const required = ["runId", "platform", "repository", "branch", "baseSha", "nonce", "startedAt", "buildId"] as const;

  for (const key of required) {
    if (typeof parsed[key] !== "string" || parsed[key] === "") {
      throw new Error(`실행 상태 파일이 깨졌다: ${key}`);
    }
  }

  return parsed as RunState;
}

export function newRunId(platform: CodingPlatform, now: Date, suffix: string): string {
  const stamp = now.toISOString().replace(/\D/gu, "").slice(0, 12);

  return `${platform}-${stamp}-${suffix}`;
}
