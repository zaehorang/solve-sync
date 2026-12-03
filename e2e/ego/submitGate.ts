/** 채점 제출 허가(ticket)의 발급과 소비. 순수 함수이고 실행 상태와 승인만 바꾼다. 파일 쓰기와 잠금은
 * 호출자(`ticket.ts`, `pageOps.ts`)가 `stateStore.ts`로 한다.
 *
 * 되돌릴 수 없는 것은 채점 제출뿐이라 문을 여기 하나로 모은다. 제출 함수(`pageOps.ts`의
 * `submitForGrading`)는 소비가 통과해야만 버튼을 누르고, 소비는 발급한 허가가 있어야만 통과한다.
 *
 * 발급(`ego:ticket`)이 보는 것:
 * - 스크립트가 확장 page에서 직접 읽은 설정(`observation`)이 방금 것이고 이번 run branch·빌드를 가리키며
 *   Auto Sync·GitHub 연결·App 접근이 참이다. 그 관찰로 `--confirm --require-auto-sync`가 방금 통과했다
 * - 앞 단계가 모두 judge를 통과했고 실패한 판정이 없다. `run`·`wrong`은 스크립트의 관찰 기록도 통과했다
 * - 이 단계에서 아직 제출하지 않았고, 이 run과 **승인 전체**의 제출이 상한 미만이다
 * - code에 nonce가 있다. `accepted-repeat`는 첫 Accepted와 같은 code, `wrong`은 다른 code다
 *
 * 소비(`submitForGrading`, 누르기 직전)가 다시 보는 것: 위의 상태 조건, 만료, 확장 설정을 지금 다시
 * 읽은 값, 같은 확장·TaskSpace, 문제 page, 언어, editor hash, SWEA 제출횟수가 승인 당시 값 + 승인의 제출 수.
 *
 * ego-browser의 Node 런타임에서도 import된다. 값 import는 `./stages`, `./submitLogic`뿐이다.
 */
import type { ExtensionObservation, JudgedRecord, RunState, StageObservation, SubmissionRecord, SubmitTicket } from "./runState";
import type { Approval, ApprovalSubmission } from "./stateStore";
import { EGO_PROBLEMS, STAGE_PLAN, STAGES, SUBMIT_CAP, type Stage } from "./stages";
import { codeHash, lineCount, positiveLineCount } from "./submitLogic";

/** 발급에서 소비까지 허용하는 시간. 제출 직전 확인이 오래된 확인이 되지 않게 짧게 둔다. */
export const TICKET_TTL_MS = 5 * 60_000;

/** 발급에 쓰는 확장 관찰과 `--confirm`이 이만큼 안의 것이어야 한다. */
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

/** `run`·`wrong` 단계의 관찰이 공통 계약을 만족하는가. 아니면 사유.
 *
 * 두 단계의 judge는 첫 Accepted 뒤와 같은 GitHub 상태를 기대하므로, Run을 안 했거나 오답 제출이 실패해도
 * 통과한다. 그래서 스크립트가 본 것으로 단계 통과를 정한다: `run`은 새 Run 결과(SWEA는 예제와 일치),
 * `wrong`은 새 오답 판정. 둘 다 새 toast·Sync History 항목이 없어야 하고, 한 번이라도 생겼으면 실패다. */
export function stageObservationProblem(state: RunState, stage: Stage): string | null {
  if (stage !== "run" && stage !== "wrong") {
    return null;
  }

  const list = (state.observations ?? []).filter((observation) => observation.stage === stage);

  if (list.some((observation) => observation.error !== undefined)) {
    return `${stage} 관찰이 실패했다(${list.find((observation) => observation.error !== undefined)?.error}). 관찰하지 못한 것은 통과가 아니다.`;
  }

  if (list.some((observation) => observation.newToasts.length > 0 || observation.newHistory.length > 0)) {
    return `${stage}에서 새 toast나 Sync History 항목이 생겼다. 공통 계약 위반이라 멈춘다.`;
  }

  const ok = (observation: StageObservation): boolean =>
    stage === "run"
      ? observation.ran === true && (state.platform !== "swea" || observation.sampleMatches === true)
      : observation.verdict === "rejected";

  return list.some(ok) ? null : `${stage}의 관찰 기록(${stage === "run" ? "새 Run 결과" : "새 오답 판정"})이 없다. 스크립트로 그 단계를 다시 관찰한다.`;
}

/** 제출을 막는 공통 사유. 발급과 소비가 둘 다 본다. */
function blocked(state: RunState, stage: Stage, approval: Approval | null): string | null {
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

    const observed = stageObservationProblem(state, previous);

    if (observed !== null) {
      return observed;
    }
  }

  if (submissionFor(state, stage) !== undefined || judgedFor(state, stage) !== undefined) {
    return `${stage}는 이미 제출했다. 한 단계에 한 번만 제출한다.`;
  }

  const used = state.submissions?.length ?? 0;

  if (used >= SUBMIT_CAP) {
    return `이 run의 채점 제출 상한(${SUBMIT_CAP})에 닿았다(지금 ${used}).`;
  }

  if (approval === null || state.approvalId === undefined || approval.approvalId !== state.approvalId) {
    return "이 run에 연결된 승인이 없다. 메인 세션이 받은 승인(ego:approve)으로 preflight를 다시 한다.";
  }

  if (approval.platform !== state.platform) {
    return `승인의 플랫폼(${approval.platform})이 이 run(${state.platform})과 다르다.`;
  }

  if (approval.closedAt !== undefined) {
    return `승인 ${approval.approvalId}은 ${approval.supersededBy ?? "새 승인"}으로 대체되어 닫혔다. 새 승인으로 preflight를 다시 한다.`;
  }

  if (approval.submissions.length >= approval.cap) {
    return `승인 ${approval.approvalId}의 채점 제출 상한(${approval.cap})에 닿았다(모든 run 합계 ${approval.submissions.length}). 새 승인이 필요하다.`;
  }

  return null;
}

export type ExtensionSettings = Pick<ExtensionObservation, "repository" | "branch" | "autoSync" | "githubConnected">;

/** 확장 설정(`settings:read`만으로 읽는 값)이 이번 run을 가리키고 제출해도 되는 상태인가. click 직전 다시 읽은 값을 본다. */
export function settingsProblem(state: RunState, settings: ExtensionSettings): string | null {
  if (settings.repository?.toLowerCase() !== state.repository.toLowerCase() || settings.branch !== state.branch) {
    return "확장의 Sync Repository·Sync Branch가 이번 run이 아니다.";
  }

  if (!settings.githubConnected) {
    return "확장이 GitHub에 연결돼 있지 않다.";
  }

  if (!settings.autoSync) {
    return "Auto Sync가 꺼져 있다. 제출 직전에는 켜져 있어야 한다.";
  }

  return null;
}

/** 스크립트가 읽은 확장 관찰이 이번 run을 가리키고 제출해도 되는 상태인가. 아니면 사유. */
export function extensionProblem(state: RunState, observation: ExtensionObservation | undefined): string | null {
  if (observation === undefined) {
    return "스크립트가 확장에서 직접 읽은 설정(observeExtension)이 없다.";
  }

  if (observation.buildId !== state.buildId) {
    return `확장이 로드한 빌드(${observation.buildId})가 이 run의 빌드(${state.buildId})가 아니다.`;
  }

  // TaskSpace를 읽지 못하면 문제 page가 같은 profile인지 알 수 없다. null끼리 같다고 보지 않는다.
  if (observation.spaceId === null) {
    return "확장 page의 TaskSpace를 읽지 못했다.";
  }

  const settings = settingsProblem(state, observation);

  if (settings !== null) {
    return settings;
  }

  if (!observation.appAccess) {
    return "확장 자신의 token으로 저장소·run branch를 읽지 못했다(App 설치 범위).";
  }

  return null;
}

export interface IssueInput {
  readonly stage: Stage;
  /** 제출할 code 원문. 메모리에서 nonce·hash·줄 수만 보고 상태에는 남기지 않는다. */
  readonly code: string;
  readonly ticketId: string;
  readonly now: Date;
  /** 이 run의 승인. 잠금 안에서 다시 읽은 것이다. */
  readonly approval: Approval | null;
}

export function issueTicket(state: RunState, input: IssueInput): GateResult<{ readonly ticket: SubmitTicket }> {
  const reason = blocked(state, input.stage, input.approval);

  if (reason !== null) {
    return { ok: false, reason };
  }

  const observation = state.observation;
  const extension = extensionProblem(state, observation);

  if (extension !== null || observation === undefined) {
    return { ok: false, reason: extension ?? "확장 관찰이 없다." };
  }

  const observedAt = Date.parse(observation.observedAt);
  const confirmedAt = state.confirmedAt === undefined ? Number.NaN : Date.parse(state.confirmedAt);

  if (!(input.now.getTime() - observedAt <= CONFIRM_FRESH_MS)) {
    return { ok: false, reason: "확장 관찰이 오래됐다. 제출 직전에 observeExtension을 다시 한다." };
  }

  if (!(confirmedAt >= observedAt && input.now.getTime() - confirmedAt <= CONFIRM_FRESH_MS) || state.confirmedAutoSync !== true) {
    return { ok: false, reason: "제출 직전 확인(--confirm --require-auto-sync)이 그 관찰로 방금 통과하지 않았다." };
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
    expiresAt: new Date(input.now.getTime() + TICKET_TTL_MS).toISOString(),
    approvalId: input.approval?.approvalId ?? "",
    extensionId: observation.extensionId,
    spaceId: observation.spaceId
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
  /** 문제 page가 속한 ego TaskSpace. */
  readonly pageSpaceId: number | null;
  /** 누르기 직전에 확장 page에서 다시 읽은 설정. */
  readonly extension: ExtensionObservation;
  /** SWEA만: 지금 page의 `제출횟수 N/99`. */
  readonly sweaCount: { readonly used: number; readonly max: number } | null;
  /** SWEA만: 소비 직전 editor가 렌더한 `.CodeMirror-line` 수. 양의 정수만 기록하고 그 밖은 `null`로 남긴다. */
  readonly renderedLines?: unknown;
  readonly approval: Approval | null;
  readonly now: Date;
}

/** 허가를 소비한다. 통과하면 제출 기록을 단 상태와 승인을 돌려준다. 호출자는 잠금 안에서 둘을 쓴 **뒤에** 누른다. */
export function consumeTicket(
  state: RunState,
  input: ConsumeInput
): GateResult<{ readonly approval: Approval; readonly submission: SubmissionRecord }> {
  const ticket = state.ticket;

  if (ticket === undefined || ticket.id !== input.ticketId) {
    return { ok: false, reason: "이 제출 허가가 실행 상태에 없다(이미 썼거나 발급하지 않았다). ego:ticket으로 발급받는다." };
  }

  const reason = blocked(state, ticket.stage, input.approval);

  if (reason !== null || input.approval === null) {
    return { ok: false, reason: reason ?? "승인이 없다." };
  }

  const approval = input.approval;

  if (input.now.getTime() > Date.parse(ticket.expiresAt)) {
    return { ok: false, reason: "제출 허가가 만료됐다. 확인부터 다시 한다." };
  }

  if (ticket.approvalId !== approval.approvalId) {
    return { ok: false, reason: "허가가 다른 승인으로 발급됐다." };
  }

  const extension = extensionProblem(state, input.extension);

  if (extension !== null) {
    return { ok: false, reason: `발급 뒤 확장 설정이 바뀌었다: ${extension}` };
  }

  if (
    ticket.spaceId === null ||
    input.pageSpaceId === null ||
    input.extension.extensionId !== ticket.extensionId ||
    input.extension.spaceId !== ticket.spaceId ||
    input.pageSpaceId !== ticket.spaceId
  ) {
    return { ok: false, reason: "허가를 발급할 때와 다른 확장·TaskSpace다. 문제 page와 확장 page는 같은 TaskSpace(QA profile)여야 한다." };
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

  const problemId = EGO_PROBLEMS[state.platform][ticket.problem].judgeId;

  if (state.platform === "swea") {
    const approved = approval.sweaCounts?.[problemId];
    const expected = approved === undefined ? undefined : approved + approval.submissions.filter((record) => record.problemId === problemId).length;

    if (input.sweaCount === null || expected === undefined || input.sweaCount.used !== expected || input.sweaCount.used >= input.sweaCount.max) {
      return {
        ok: false,
        reason: `SWEA 제출횟수가 승인과 맞지 않는다(page ${input.sweaCount === null ? "읽지 못함" : `${input.sweaCount.used}/${input.sweaCount.max}`}, 승인 기준 ${expected ?? "없음"}). page를 다시 열어 읽는다. 맞지 않으면 새 승인이 필요하다.`
      };
    }
  }

  const submission: SubmissionRecord = {
    stage: ticket.stage,
    problem: ticket.problem,
    ticketId: ticket.id,
    codeHash: ticket.codeHash,
    lines: ticket.lines,
    ...(input.renderedLines === undefined ? {} : { renderedLines: positiveLineCount(input.renderedLines) }),
    submittedAt: input.now.toISOString()
  };
  const approvalSubmission: ApprovalSubmission = { ...submission, runId: state.runId, problemId };
  const { ticket: _consumed, ...rest } = state;

  return {
    ok: true,
    state: { ...rest, submissions: [...(state.submissions ?? []), submission] },
    approval: { ...approval, submissions: [...approval.submissions, approvalSubmission] },
    submission
  };
}

/** judge 결과를 남긴다. 같은 단계를 다시 판정하면 앞 기록을 두고 뒤에 더한다 — 실패는 지워지지 않는다. */
export function recordJudgement(state: RunState, stage: Stage, ok: boolean, now: Date): RunState {
  return { ...state, judged: [...(state.judged ?? []), { stage, ok, at: now.toISOString() }] };
}

export function recordObservation(state: RunState, observation: StageObservation): RunState {
  return { ...state, observations: [...(state.observations ?? []), observation] };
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
