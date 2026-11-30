/** ego QA 사전 확인. 실패하면 제출하지 않는다.
 *
 * 되돌릴 수 없는 것은 실제 제출뿐이다. 그 앞에서 기계가 볼 수 있는 것을 전부 본다:
 * 대상 저장소가 표식(`.solve-sync-verification.json`)으로 Verification Repository임을 밝히는가, ego에 로드된 확장이 이번 빌드인가. 통과하면
 * run branch와 nonce를 만들고 실행 상태 파일에 적는다. 에이전트는 이 출력의 값만 쓴다.
 *
 * 두 단계다.
 *   1. `--platform <p> --loaded-build-id "<확장 page가 읽은 BUILD_ID>"`
 *      → run branch 생성, 상태 파일 기록, 확장에 넣을 값 출력
 *   1의 `--approval <id>`: 메인 세션이 사용자 승인을 받아 `ego:approve`로 만든 승인. run이 그 예산을 쓴다
 *   2. `--confirm --run <id> [--require-auto-sync]`
 *      → ego 스크립트(`pageOps.observeExtension`)가 확장에서 직접 읽어 상태 파일에 남긴 설정이 지금 저장소
 *        표식과 이번 run branch에 맞는지 확인. 호출자가 값을 넘기지 않는다. Auto Sync를 켜기 전에 한 번,
 *        켠 뒤 `--require-auto-sync`로 한 번. 제출 직전 확인은 `ego:ticket`이 안에서 한다
 *
 * usage: node --import ./e2e/ego/register.mjs e2e/ego/preflight.ts ...
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import {
  isCodingPlatform,
  type CodingPlatform,
  type SyncBranch,
  type SyncRepository
} from "../../src/shared/types";
import {
  createRunBranch,
  deleteRunBranch,
  fetchSyncRepository,
  isRunBranchName,
  listCommitsSince,
  readFileAtRef,
  readVerificationRepositoryConfig,
  sweepStaleRunBranches,
  type VerificationRepositoryConfig
} from "../support/verificationRepository";
import { checkMarker, MARKER_PATH } from "./verificationMarker";
import {
  BUILD_ID_FILE,
  computeSourceFingerprint,
  gitRunnerIn,
  hashDirectory,
  parseBuildId,
  readGitState,
  type GitRunner
} from "./buildId";
import { DEFAULT_TARGET } from "./buildCopy";
import {
  newRunId,
  readRunState,
  writeRunState,
  type RunState
} from "./runState";
import { defaultPaths, readApproval, updateRunState, type StorePaths } from "./stateStore";

export interface PreflightDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly now: () => Date;
  readonly randomHex: (bytes: number) => string;
  readonly repoRoot: string;
  /** ego가 로드하는 dist. */
  readonly egoDist: string;
  readonly stateDir: string;
  readonly approvalDir: string;
  readonly lockPath: string;
  readonly readFile: (path: string) => string | null;
  readonly hashDirectory: (dir: string) => string;
  /** 지금 작업 트리의 빌드 입력 fingerprint. */
  readonly fingerprint: () => string;
  readonly git: GitRunner;
  readonly github: {
    readonly fetchSyncRepository: typeof fetchSyncRepository;
    readonly sweepStaleRunBranches: typeof sweepStaleRunBranches;
    readonly createRunBranch: typeof createRunBranch;
    readonly deleteRunBranch: typeof deleteRunBranch;
    readonly readFileAtRef: typeof readFileAtRef;
    readonly listCommitsSince: typeof listCommitsSince;
  };
}

export type PreflightResult =
  | {
      readonly ok: true;
      readonly runId: string;
      readonly platform: CodingPlatform;
      readonly repository: string;
      readonly branch: string;
      readonly baseSha: string;
      readonly nonce: string;
      readonly buildId: string;
      readonly stateFile: string;
      readonly swept: string[];
      /** 확장의 `settings:write`에 그대로 넣는 값. 공개 메타데이터뿐이다. */
      readonly settingsUpdate: {
        readonly syncRepository: SyncRepository;
        readonly syncBranch: SyncBranch;
      };
    }
  | { readonly ok: false; readonly reason: string };

function fail(reason: string): PreflightResult {
  return { ok: false, reason };
}

/** ego에 로드된 확장이 이번 worktree의 빌드인지. 문제가 있으면 문장을, 없으면 `null`.
 *
 * 다섯 가지를 본다. (1) 확장이 읽은 값이 복사해 둔 `BUILD_ID`와 같은가 — 다르면 reload하지
 * 않았다. (2) 그 commit이 이 worktree의 HEAD이고 dirty 여부가 같은가. (3) 선언한 dist
 * 해시가 이 worktree의 `dist/`와 같은가 — 빌드 뒤 파일이 바뀌었는지. (4) ego dist가 선언한
 * 해시와 같은가 — 복사 뒤 손댔는지. (5) 선언한 빌드 입력 fingerprint가 지금 소스와 같은가 —
 * 빌드 뒤 소스를 고치고 다시 빌드하지 않았는지. 순서는 코드가 정한다. */
export function checkLoadedBuild(deps: PreflightDeps, loadedBuildId: string): string | null {
  const declared = deps.readFile(join(deps.egoDist, BUILD_ID_FILE))?.trim() ?? null;
  const parts = declared === null ? null : parseBuildId(declared);

  if (declared === null || parts === null) {
    return "ego dist에 BUILD_ID가 없거나 형식이 아니다. 빌드 복사(buildCopy)부터 다시 한다.";
  }

  if (loadedBuildId.trim() !== declared) {
    return `확장이 읽은 BUILD_ID(${loadedBuildId.trim()})가 복사한 BUILD_ID(${declared})와 다르다. ego에서 확장을 reload한다.`;
  }

  const git = readGitState(deps.git);

  if (parts.sha !== git.sha || parts.dirty !== git.dirty) {
    return `복사한 빌드(${parts.sha}${parts.dirty ? "+dirty" : ""})가 이 worktree(${git.sha}${git.dirty ? "+dirty" : ""})와 다르다. 빌드 복사를 다시 한다.`;
  }

  if (deps.fingerprint() !== parts.srcFingerprint) {
    return "빌드한 뒤 소스(또는 .env의 VITE_ 변수)가 바뀌었다. 빌드 복사를 다시 한다.";
  }

  if (deps.hashDirectory(join(deps.repoRoot, "dist")) !== parts.distHash) {
    return "복사한 뒤 이 worktree의 dist/가 바뀌었다. 빌드 복사를 다시 한다.";
  }

  if (deps.hashDirectory(deps.egoDist) !== parts.distHash) {
    return "ego dist의 내용이 BUILD_ID가 선언한 것과 다르다. 빌드 복사를 다시 한다.";
  }

  return null;
}

/** 대상이 Verification Repository인지 저장소 쪽 표식으로 확인한다.
 *
 * 설정한 이름과 GitHub이 돌려준 이름이 같은지만으로는 부족하다 — 설정이 실사용 Sync
 * Repository를 가리켜도 둘은 같다. default branch 루트의 표식 파일(`MARKER_PATH`)이 이
 * 저장소를 가리켜야 통과한다. */
async function verifyRepository(
  deps: Pick<PreflightDeps, "github">,
  config: VerificationRepositoryConfig
): Promise<{ repository: SyncRepository } | { reason: string }> {
  let repository: SyncRepository;
  let marker: string | null;

  try {
    repository = await deps.github.fetchSyncRepository(config);
    marker = await deps.github.readFileAtRef(config, MARKER_PATH, repository.defaultBranch);
  } catch (error) {
    return { reason: `Verification Repository를 읽지 못했다: ${error instanceof Error ? error.message : String(error)}` };
  }

  const expected = `${config.owner}/${config.name}`.toLowerCase();

  // 설정이 가리킨 저장소와 GitHub가 돌려준 저장소가 같아야 한다. 저장소 이름 변경이나
  // 이전으로 다른 저장소를 가리키게 된 경우를 걸러낸다.
  if (repository.fullName.toLowerCase() !== expected) {
    return { reason: `설정한 저장소(${expected})와 GitHub이 돌려준 저장소(${repository.fullName})가 다르다.` };
  }

  const markerProblem = checkMarker(marker, repository.fullName);

  return markerProblem === null ? { repository } : { reason: markerProblem };
}

export async function runPreflight(
  deps: PreflightDeps,
  input: { platform: string; loadedBuildId: string; approvalId: string }
): Promise<PreflightResult> {
  if (!isCodingPlatform(input.platform)) {
    return fail(`지원하지 않는 플랫폼이다: ${input.platform}`);
  }

  let approval;

  try {
    approval = readApproval(deps.approvalDir, input.approvalId);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }

  if (approval.platform !== input.platform) {
    return fail(`승인 ${approval.approvalId}의 플랫폼(${approval.platform})이 ${input.platform}이 아니다.`);
  }

  if (approval.closedAt !== undefined) {
    return fail(`승인 ${approval.approvalId}은 ${approval.supersededBy ?? "새 승인"}으로 대체되어 닫혔다. 새 승인의 id를 쓴다.`);
  }

  if (approval.submissions.length >= approval.cap) {
    return fail(`승인 ${approval.approvalId}의 채점 제출 상한(${approval.cap})을 이미 다 썼다. 새 승인이 필요하다.`);
  }

  const config = readVerificationRepositoryConfig(deps.env);

  if (config === null) {
    return fail("E2E_GITHUB_REPOSITORY와 E2E_GITHUB_TOKEN이 .env에 없다(Verification Repository 설정).");
  }

  const buildProblem = checkLoadedBuild(deps, input.loadedBuildId);

  if (buildProblem !== null) {
    return fail(buildProblem);
  }

  const verified = await verifyRepository(deps, config);

  if ("reason" in verified) {
    return fail(verified.reason);
  }

  const repository = verified.repository;

  let swept: string[];
  let branch;

  try {
    swept = await deps.github.sweepStaleRunBranches(config);
    branch = await deps.github.createRunBranch(config, repository);
  } catch (error) {
    return fail(`run branch를 만들지 못했다: ${error instanceof Error ? error.message : String(error)}`);
  }

  const now = deps.now();
  const state: RunState = {
    runId: newRunId(input.platform, now, deps.randomHex(2)),
    platform: input.platform,
    repository: repository.fullName,
    branch: branch.name,
    baseSha: branch.sha,
    nonce: `ego-qa-${deps.randomHex(8)}`,
    startedAt: now.toISOString(),
    buildId: input.loadedBuildId.trim(),
    approvalId: approval.approvalId
  };

  let stateFile: string;

  try {
    stateFile = writeRunState(deps.stateDir, state);
  } catch (error) {
    // 상태 파일 없이 남은 branch는 아무도 지우지 않는다.
    await deps.github.deleteRunBranch(config, branch.name).catch(() => undefined);

    return fail(`실행 상태 파일을 쓰지 못했다: ${error instanceof Error ? error.message : String(error)}`);
  }

  return {
    ok: true,
    runId: state.runId,
    platform: state.platform,
    repository: state.repository,
    branch: state.branch,
    baseSha: state.baseSha,
    nonce: state.nonce,
    buildId: state.buildId,
    stateFile,
    swept,
    settingsUpdate: { syncRepository: repository, syncBranch: branch }
  };
}

export interface ConfirmInput {
  readonly runId: string;
  /** 확장의 `settings:read`가 돌려준 값. 쓴 응답이 아니라 되읽은 값이다. */
  readonly repository: string;
  readonly branch: string;
  readonly githubConnected: boolean;
  readonly autoSync: boolean;
  /** 제출 직전 확인이면 `true`. Auto Sync가 켜져 있어야 통과한다. */
  readonly requireAutoSync: boolean;
  /** 확장 자신의 token으로 대상 저장소에 접근되는지. 확장 page에서 `github:branches:list`와
   * `github:connection:test`를 불러 run branch가 보이고 둘 다 성공했을 때만 `true`다. */
  readonly appAccess: boolean;
}

export type ConfirmResult =
  | { ok: true; autoSync: boolean }
  | { ok: false; reason: string };

/** 확장의 실제 설정이 지금 저장소의 표식과 이번 run branch에 맞는지 확인한다.
 *
 * 기준은 상태 파일이 아니라 **지금 GitHub의 Verification Repository(표식 포함)** 와 확장이
 * 실제로 돌려준 값이다. 상태 파일이 틀려 있거나 저장소가 바뀌었어도 틀린 대상에 제출하지
 * 않는다. 하나라도 어긋나면 실패이고 제출하지 않는다. 같으면 `confirmedAt`을 기록한다. */
export async function confirmSettings(
  deps: Pick<PreflightDeps, "env" | "stateDir" | "approvalDir" | "lockPath" | "now" | "github">,
  input: ConfirmInput
): Promise<ConfirmResult> {
  const state = readRunState(deps.stateDir, input.runId);
  const config = readVerificationRepositoryConfig(deps.env);

  if (config === null) {
    return { ok: false, reason: "E2E_GITHUB_REPOSITORY와 E2E_GITHUB_TOKEN이 .env에 없다." };
  }

  if (`${config.owner}/${config.name}`.toLowerCase() !== state.repository.toLowerCase()) {
    return { ok: false, reason: `이 run의 저장소(${state.repository})가 지금 설정한 저장소와 다르다.` };
  }

  const verified = await verifyRepository(deps, config);

  if ("reason" in verified) {
    return { ok: false, reason: verified.reason };
  }

  if (input.repository.toLowerCase() !== verified.repository.fullName.toLowerCase()) {
    return {
      ok: false,
      reason: `확장의 Sync Repository(${input.repository})가 Verification Repository(${verified.repository.fullName})가 아니다.`
    };
  }

  if (!isRunBranchName(state.branch) || input.branch !== state.branch) {
    return { ok: false, reason: `확장의 Sync Branch(${input.branch})가 이번 run branch(${state.branch})가 아니다.` };
  }

  try {
    // run branch가 지금도 있고 base 위에 있는지. 없으면 throw한다.
    await deps.github.listCommitsSince(config, state.branch, state.baseSha);
  } catch (error) {
    return { ok: false, reason: `run branch를 확인하지 못했다: ${error instanceof Error ? error.message : String(error)}` };
  }

  if (!input.githubConnected) {
    return { ok: false, reason: "확장이 GitHub에 연결돼 있지 않다(isGithubConnected=false)." };
  }

  // 확장은 `.env`의 PAT가 아니라 자기 GitHub App token으로 commit한다. App 설치 범위에 이
  // 저장소가 없으면 제출해도 commit이 실패한다.
  if (!input.appAccess) {
    return {
      ok: false,
      reason: "App 설치 범위에 저장소가 없다 — 사람이 GitHub App 설치에 이 저장소를 추가해야 한다(확장 token으로 저장소·run branch를 읽지 못했다)."
    };
  }

  if (input.requireAutoSync && !input.autoSync) {
    return { ok: false, reason: "Auto Sync가 꺼져 있다. 제출 직전에는 켜져 있어야 한다." };
  }

  // GitHub 응답을 기다리는 동안 다른 프로세스가 허가를 소비했을 수 있다. 잠금 안에서 다시 읽고 두 필드만 바꾼다.
  const confirmedAt = deps.now().toISOString();

  updateRunState(storePaths(deps), state.runId, (current) => ({ ...current, confirmedAt, confirmedAutoSync: input.autoSync }));

  return { ok: true, autoSync: input.autoSync };
}

export function storePaths(deps: Pick<PreflightDeps, "stateDir" | "approvalDir" | "lockPath">): StorePaths {
  return { stateDir: deps.stateDir, approvalDir: deps.approvalDir, lockPath: deps.lockPath };
}

/** 상태 파일의 확장 관찰로 `confirmSettings`를 부른다. 관찰은 방금 것이고 이 run의 빌드여야 한다. */
export async function confirmFromObservation(
  deps: Pick<PreflightDeps, "env" | "stateDir" | "approvalDir" | "lockPath" | "now" | "github">,
  runId: string,
  requireAutoSync: boolean
): Promise<ConfirmResult> {
  const state = readRunState(deps.stateDir, runId);
  const observation = state.observation;

  if (observation === undefined) {
    return { ok: false, reason: "확장 관찰이 없다. ego 스크립트에서 ops.observeExtension(ext, grant)를 먼저 한다." };
  }

  if (deps.now().getTime() - Date.parse(observation.observedAt) > 60_000) {
    return { ok: false, reason: "확장 관찰이 60초보다 오래됐다. observeExtension을 다시 한다." };
  }

  if (observation.buildId !== state.buildId) {
    return { ok: false, reason: `확장이 로드한 빌드(${observation.buildId})가 이 run의 빌드(${state.buildId})가 아니다.` };
  }

  return confirmSettings(deps, {
    runId,
    repository: observation.repository ?? "",
    branch: observation.branch ?? "",
    githubConnected: observation.githubConnected,
    appAccess: observation.appAccess,
    autoSync: observation.autoSync,
    requireAutoSync
  });
}

export function defaultDeps(repoRoot: string, env: NodeJS.ProcessEnv): PreflightDeps {
  const paths = defaultPaths(repoRoot);

  return {
    env,
    now: () => new Date(),
    randomHex: (bytes) => randomBytes(bytes).toString("hex"),
    repoRoot,
    egoDist: DEFAULT_TARGET,
    stateDir: paths.stateDir,
    approvalDir: paths.approvalDir,
    lockPath: paths.lockPath,
    readFile: (path) => (existsSync(path) ? readFileSync(path, "utf8") : null),
    hashDirectory,
    fingerprint: () => computeSourceFingerprint(repoRoot, gitRunnerIn(repoRoot)),
    git: gitRunnerIn(repoRoot),
    github: {
      fetchSyncRepository,
      sweepStaleRunBranches,
      createRunBranch,
      deleteRunBranch,
      readFileAtRef,
      listCommitsSince
    }
  };
}

function emit(json: object, lines: string[], ok: boolean): never {
  console.info(JSON.stringify(json));
  console.error(lines.join("\n"));
  process.exit(ok ? 0 : 1);
}

async function main(): Promise<void> {
  const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const envFile = join(repoRoot, ".env");

  if (existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }

  const { values } = parseArgs({
    options: {
      platform: { type: "string" },
      "loaded-build-id": { type: "string" },
      approval: { type: "string" },
      confirm: { type: "boolean", default: false },
      run: { type: "string" },
      "require-auto-sync": { type: "boolean", default: false }
    }
  });
  const deps = defaultDeps(repoRoot, process.env);

  if (values.confirm) {
    if (!values.run) {
      emit({ ok: false, reason: "인자 부족" }, ["--confirm에는 --run이 필요하다. 확장 설정은 observeExtension이 남긴 관찰에서 읽는다. 제출하지 않는다."], false);
    }

    try {
      const result = await confirmFromObservation(deps, values.run ?? "", values["require-auto-sync"]);

      emit(
        result,
        result.ok
          ? [`확장 설정이 이번 run과 같다. Auto Sync: ${result.autoSync ? "켜짐" : "꺼짐"}.`]
          : [`확인 실패: ${result.reason}`, "제출하지 않는다. Auto Sync를 끄고 설정을 다시 넣는다."],
        result.ok
      );
    } catch (error) {
      emit({ ok: false, reason: String(error) }, [`확인 실패: ${String(error)}`, "제출하지 않는다."], false);
    }
  }

  if (!values.platform || values["loaded-build-id"] === undefined || !values.approval) {
    emit({ ok: false, reason: "인자 부족" }, ["--platform, --loaded-build-id, --approval(메인 세션이 ego:approve로 만든 승인 id)이 필요하다. 제출하지 않는다."], false);
  }

  const result = await runPreflight(deps, {
    platform: values.platform ?? "",
    loadedBuildId: values["loaded-build-id"] ?? "",
    approvalId: values.approval ?? ""
  });

  if (!result.ok) {
    emit(result, [`사전 확인 실패: ${result.reason}`, "제출하지 않는다."], false);
  }

  emit(
    result,
    [
      `사전 확인 통과. run ${result.runId}`,
      `  확장에 넣을 값: Sync Repository ${result.repository}, Sync Branch ${result.branch} (JSON의 settingsUpdate)`,
      `  제출 code에 넣을 nonce: ${result.nonce}`,
      `  상태 파일: ${result.stateFile}`,
      result.swept.length > 0 ? `  끊긴 실행의 branch ${result.swept.length}개를 치웠다.` : "",
      "다음: 확장 설정을 쓰고 되읽어 --confirm으로 확인한다. 통과하기 전에는 Auto Sync를 켜지 않는다."
    ].filter((line) => line !== ""),
    true
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // 예상하지 못한 오류도 stack이 아니라 한 줄 JSON과 사유로 끝낸다.
  await main().catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);

    console.info(JSON.stringify({ ok: false, reason }));
    console.error(`사전 확인을 끝내지 못했다: ${reason}\n제출하지 않는다.`);
    process.exit(1);
  });
}
