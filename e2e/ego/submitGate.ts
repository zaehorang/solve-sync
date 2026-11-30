/** 채점 제출 허가(ticket)의 발급과 소비. 순수 함수이고 실행 상태 파일(`RunState`)만 바꾼다.
 *
 * 되돌릴 수 없는 것은 채점 제출뿐이라 문을 여기 하나로 모은다. 제출 함수(`pageOps.ts`의
 * `submitForGrading`)는 소비가 통과해야만 버튼을 누르고, 소비는 발급한 허가가 있어야만 통과한다.
 * 발급(`ego:ticket`)은 다음이 모두 참일 때만 된다.
 *
 * - 방금 `--confirm --require-auto-sync`가 통과했다(확장 설정이 이번 run branch를 가리키고 Auto Sync가 켜져 있다)
 * - 앞 단계가 모두 `ego:judge`를 통과했고, 실패한 판정이 하나도 없다
 * - 이 단계에서 아직 제출하지 않았고, 이번 실행의 제출이 상한(`SUBMIT_CAP`) 미만이다
 * - 제출할 code에 이번 실행의 nonce가 있다. `accepted-repeat`는 첫 Accepted와 같은 code, `wrong`은 다른 code다
 *
 * 그래서 상한을 넘기거나, judge를 건너뛰거나, 판정 실패 뒤 다시 제출해 고치는 경로가 없다.
 *
 * ego-browser의 Node 런타임에서도 import된다. 값 import는 `./stages`, `./submitLogic`뿐이다.
 */
import type { JudgedRecord, RunState, SubmissionRecord, SubmitTicket } from "./runState";
import { EGO_PROBLEMS, STAGE_PLAN, STAGES, SUBMIT_CAP, type Stage } from "./stages";
import { codeHash, lineCount } from "./submitLogic";

/** 발급에서 소비까지 허용하는 시간. 제출 직전 확인이 오래된 확인이 되지 않게 짧게 둔다. */
export const TICKET_TTL_MS = 5 * 60_000;

/** 발급 직전 `--confirm`이 이만큼 안에 통과했어야 한다. 같은 명령 안에서 부르므로 넉넉하다. */
export const CONFIRM_FRESH_MS = 60_000;

export type GateResult<T> = ({ readonly ok: true; readonly state: RunState } & T) | { readonly ok: false; readonly reason: string };

function stageIndex(stage: Stage): number {
  return STAGES.indexOf(stage);
}

function submissionFor(state: RunState, stage: Stage): SubmissionRecord | undefined {
  return state.submissions?.find((record) => record.stage === stage);
}

function judgedFor(state: RunState, stage: Stage): JudgedRecord | undefined {
  return state.judged?.find((record) => record.stage === stage);
}

/** 제출을 막는 공통 사유. 발급과 소비가 둘 다 본다. */
function blocked(state: RunState, stage: Stage): string | null {
  if (state.cleanedAt !== undefined) {
    return "이 run은 이미 정리됐다(cleanedAt).";
  }

  const failed = state.judged?.find((record) => !record.ok);

  if (failed !== undefined) {
    return `${failed.stage} 판정이 실패했다. 판정이 실패하면 다시 제출해 고치지 않고 멈춘다.`;
  }

  if (!STAGE_PLAN[stage].graded) {
    return `${stage}는 채점 제출 단계가 아니다(Run은 채점이 아니다).`;
  }

  for (const previous of STAGES.slice(0, stageIndex(stage))) {
    if (judgedFor(state, previous)?.ok !== true) {
      return `앞 단계 ${previous}가 아직 judge를 통과하지 않았다. 단계는 순서대로, judge를 통과해야 다음으로 간다.`;
    }

    if (STAGE_PLAN[previous].graded && submissionFor(state, previous) === undefined) {
      return `앞 단계 ${previous}의 제출 기록이 없다. 채점 제출은 제출 허가로만 한다.`;
    }
  }

  if (submissionFor(state, stage) !== undefined || judgedFor(state, stage) !== undefined) {
    return `${stage}는 이미 제출했다. 한 단계에 한 번만 제출한다.`;
  }

  const used = state.submissions?.length ?? 0;

  if (used >= SUBMIT_CAP) {
    return `채점 제출 상한(${SUBMIT_CAP})에 닿았다(지금 ${used}).`;
  }

  return null;
}

export interface IssueInput {
  readonly stage: Stage;
  /** 제출할 code 원문. 메모리에서 nonce·hash·줄 수만 보고 상태에는 남기지 않는다. */
  readonly code: string;
  readonly ticketId: string;
  readonly now: Date;
}

export function issueTicket(state: RunState, input: IssueInput): GateResult<{ readonly ticket: SubmitTicket }> {
  const reason = blocked(state, input.stage);

  if (reason !== null) {
    return { ok: false, reason };
  }

  const confirmedAt = state.confirmedAt === undefined ? Number.NaN : Date.parse(state.confirmedAt);

  if (!(input.now.getTime() - confirmedAt <= CONFIRM_FRESH_MS) || state.confirmedAutoSync !== true) {
    return { ok: false, reason: "제출 직전 확인(--confirm --require-auto-sync)이 방금 통과하지 않았다." };
  }

  if (!input.code.includes(state.nonce)) {
    return { ok: false, reason: "제출할 code에 이번 실행의 nonce가 없다." };
  }

  const hash = codeHash(input.code);
  const primary = submissionFor(state, "accepted-primary");

  if (input.stage === "accepted-repeat" && primary?.codeHash !== hash) {
    return { ok: false, reason: "accepted-repeat는 첫 Accepted(accepted-primary)의 code를 그대로 복원해 제출한다. hash가 다르다." };
  }

  if (input.stage === "wrong" && primary?.codeHash === hash) {
    return { ok: false, reason: "wrong 단계의 code가 첫 Accepted의 code와 같다." };
  }

  const plan = STAGE_PLAN[input.stage];
  const ticket: SubmitTicket = {
    id: input.ticketId,
    stage: input.stage,
    codeHash: hash,
    lines: lineCount(input.code),
    language: plan.language,
    problem: plan.problem,
    issuedAt: input.now.toISOString(),
    expiresAt: new Date(input.now.getTime() + TICKET_TTL_MS).toISOString()
  };

  return { ok: true, state: { ...state, ticket }, ticket };
}

export interface ConsumeInput {
  readonly ticketId: string;
  /** 버튼을 누르기 직전 editor를 되읽은 code의 hash. */
  readonly liveHash: string;
  /** 직전 page의 언어 control에서 되읽은 언어. 모르면 `null`. */
  readonly liveLanguage: string | null;
  /** 지금 page가 허가한 문제의 page인가. */
  readonly onProblemPage: boolean;
  readonly now: Date;
}

/** 허가를 소비한다. 통과하면 제출 기록을 단 상태를 돌려준다. 호출자는 이 상태를 **파일에 쓴 뒤에** 누른다. */
export function consumeTicket(state: RunState, input: ConsumeInput): GateResult<{ readonly submission: SubmissionRecord }> {
  const ticket = state.ticket;

  if (ticket === undefined || ticket.id !== input.ticketId) {
    return { ok: false, reason: "이 제출 허가가 실행 상태에 없다. ego:ticket으로 발급받는다." };
  }

  const reason = blocked(state, ticket.stage);

  if (reason !== null) {
    return { ok: false, reason };
  }

  if (input.now.getTime() > Date.parse(ticket.expiresAt)) {
    return { ok: false, reason: "제출 허가가 만료됐다. 확인부터 다시 한다." };
  }

  if (!input.onProblemPage) {
    return { ok: false, reason: `지금 page가 허가한 문제(${ticket.problem})의 page가 아니다.` };
  }

  if (input.liveLanguage !== ticket.language) {
    return { ok: false, reason: `선택된 언어(${input.liveLanguage ?? "알 수 없음"})가 허가한 언어(${ticket.language})가 아니다.` };
  }

  if (input.liveHash !== ticket.codeHash) {
    return { ok: false, reason: `editor의 code(hash ${input.liveHash})가 허가한 code(hash ${ticket.codeHash})와 다르다.` };
  }

  const submission: SubmissionRecord = {
    stage: ticket.stage,
    ticketId: ticket.id,
    codeHash: ticket.codeHash,
    lines: ticket.lines,
    submittedAt: input.now.toISOString()
  };
  const { ticket: _consumed, ...rest } = state;

  return { ok: true, state: { ...rest, submissions: [...(state.submissions ?? []), submission] }, submission };
}

/** judge 결과를 남긴다. 같은 단계를 다시 판정하면 앞 기록을 두고 뒤에 더한다 — 실패는 지워지지 않는다. */
export function recordJudgement(state: RunState, stage: Stage, ok: boolean, now: Date): RunState {
  return { ...state, judged: [...(state.judged ?? []), { stage, ok, at: now.toISOString() }] };
}

/** 그 단계의 `ego:judge` 인자. 문제 id는 `EGO_PROBLEMS`에서, 줄 수·hash는 제출 기록에서 온다. */
export function judgeArgs(state: RunState, stage: Stage): string[] {
  const problems = EGO_PROBLEMS[state.platform];
  const plan = STAGE_PLAN[stage];
  const args = ["--run", state.runId, "--stage", stage, "--problem", problems[plan.problem].judgeId];
  const submission = submissionFor(state, stage);

  if (plan.expect === "accepted" && submission !== undefined) {
    args.push("--lines", String(submission.lines), "--code-hash", submission.codeHash);
  }

  if (plan.problem === "moved") {
    args.push("--primary-problem", problems.primary.judgeId);
  }

  return args;
}
