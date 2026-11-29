/** ego QA 사전 확인. 실패하면 제출하지 않는다.
 *
 * 되돌릴 수 없는 것은 실제 제출뿐이다. 그 앞에서 기계가 볼 수 있는 것을 전부 본다:
 * 대상 저장소가 Verification Repository인가, ego에 로드된 확장이 이번 빌드인가. 통과하면
 * run branch와 nonce를 만들고 실행 상태 파일에 적는다. 에이전트는 이 출력의 값만 쓴다.
 *
 * 두 단계다.
 *   1. `--platform <p> --loaded-build-id "<확장 page가 읽은 BUILD_ID>"`
 *      → run branch 생성, 상태 파일 기록, 확장에 넣을 값 출력
 *   2. `--confirm --run <id> --repository o/n --branch b --auto-sync true|false`
 *      → 에이전트가 확장 설정을 되읽은 값이 상태 파일과 같은지 확인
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
  readVerificationRepositoryConfig,
  sweepStaleRunBranches
} from "../support/verificationRepository";
import {
  BUILD_ID_FILE,
  gitRunnerIn,
  hashDirectory,
  parseBuildId,
  readGitState,
  type GitRunner
} from "./buildId";
import { DEFAULT_TARGET } from "./buildCopy";
import {
  DEFAULT_STATE_DIR,
  newRunId,
  readRunState,
  writeRunState,
  type RunState
} from "./runState";

export interface PreflightDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly now: () => Date;
  readonly randomHex: (bytes: number) => string;
  readonly repoRoot: string;
  /** ego가 로드하는 dist. */
  readonly egoDist: string;
  readonly stateDir: string;
  readonly readFile: (path: string) => string | null;
  readonly hashDirectory: (dir: string) => string;
  readonly git: GitRunner;
  readonly github: {
    readonly fetchSyncRepository: typeof fetchSyncRepository;
    readonly sweepStaleRunBranches: typeof sweepStaleRunBranches;
    readonly createRunBranch: typeof createRunBranch;
    readonly deleteRunBranch: typeof deleteRunBranch;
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
 * 네 가지를 본다. (1) 확장이 읽은 값이 복사해 둔 `BUILD_ID`와 같은가 — 다르면 reload하지
 * 않았다. (2) 그 commit이 이 worktree의 HEAD이고 dirty 여부가 같은가. (3) 선언한 dist
 * 해시가 이 worktree의 `dist/`와 같은가 — 빌드 뒤 파일이 바뀌었는지. (4) ego dist가 선언한
 * 해시와 같은가 — 복사 뒤 손댔는지. */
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

  if (deps.hashDirectory(join(deps.repoRoot, "dist")) !== parts.distHash) {
    return "복사한 뒤 이 worktree의 dist/가 바뀌었다. 빌드 복사를 다시 한다.";
  }

  if (deps.hashDirectory(deps.egoDist) !== parts.distHash) {
    return "ego dist의 내용이 BUILD_ID가 선언한 것과 다르다. 빌드 복사를 다시 한다.";
  }

  return null;
}

export async function runPreflight(
  deps: PreflightDeps,
  input: { platform: string; loadedBuildId: string }
): Promise<PreflightResult> {
  if (!isCodingPlatform(input.platform)) {
    return fail(`지원하지 않는 플랫폼이다: ${input.platform}`);
  }

  const config = readVerificationRepositoryConfig(deps.env);

  if (config === null) {
    return fail("E2E_GITHUB_REPOSITORY와 E2E_GITHUB_TOKEN이 .env에 없다(Verification Repository 설정).");
  }

  const buildProblem = checkLoadedBuild(deps, input.loadedBuildId);

  if (buildProblem !== null) {
    return fail(buildProblem);
  }

  let repository;

  try {
    repository = await deps.github.fetchSyncRepository(config);
  } catch (error) {
    return fail(`Verification Repository를 읽지 못했다: ${error instanceof Error ? error.message : String(error)}`);
  }

  const expected = `${config.owner}/${config.name}`.toLowerCase();

  // 설정이 가리킨 저장소와 GitHub가 돌려준 저장소가 같아야 한다. 저장소 이름 변경이나
  // 이전으로 다른 저장소를 가리키게 된 경우를 걸러낸다.
  if (repository.fullName.toLowerCase() !== expected) {
    return fail(`설정한 저장소(${expected})와 GitHub이 돌려준 저장소(${repository.fullName})가 다르다.`);
  }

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
    buildId: input.loadedBuildId.trim()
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
  readonly repository: string;
  readonly branch: string;
  readonly autoSync: boolean;
}

/** 확장 설정을 되읽은 값이 상태 파일과 같은지. 같으면 `confirmedAt`을 기록한다.
 *
 * 설정을 쓴 응답이 아니라 `settings:read`로 되읽은 값을 넘겨야 한다. 이 확인이 통과하기
 * 전에는 Auto Sync를 켜지 않고 제출하지 않는다 — 틀린 대상에 쓰는 실수는 되돌릴 수 없다. */
export function confirmSettings(
  deps: Pick<PreflightDeps, "stateDir" | "now">,
  input: ConfirmInput
): { ok: true; autoSync: boolean } | { ok: false; reason: string } {
  const state = readRunState(deps.stateDir, input.runId);

  if (input.repository.toLowerCase() !== state.repository.toLowerCase()) {
    return { ok: false, reason: `확장의 Sync Repository(${input.repository})가 Verification Repository(${state.repository})가 아니다.` };
  }

  if (input.branch !== state.branch) {
    return { ok: false, reason: `확장의 Sync Branch(${input.branch})가 이번 run branch(${state.branch})가 아니다.` };
  }

  writeRunState(deps.stateDir, { ...state, confirmedAt: deps.now().toISOString() });

  return { ok: true, autoSync: input.autoSync };
}

function defaultDeps(repoRoot: string, env: NodeJS.ProcessEnv): PreflightDeps {
  return {
    env,
    now: () => new Date(),
    randomHex: (bytes) => randomBytes(bytes).toString("hex"),
    repoRoot,
    egoDist: env.EGO_QA_DIST ?? DEFAULT_TARGET,
    stateDir: join(repoRoot, DEFAULT_STATE_DIR),
    readFile: (path) => (existsSync(path) ? readFileSync(path, "utf8") : null),
    hashDirectory,
    git: gitRunnerIn(repoRoot),
    github: { fetchSyncRepository, sweepStaleRunBranches, createRunBranch, deleteRunBranch }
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
      confirm: { type: "boolean", default: false },
      run: { type: "string" },
      repository: { type: "string" },
      branch: { type: "string" },
      "auto-sync": { type: "string" }
    }
  });
  const deps = defaultDeps(repoRoot, process.env);

  if (values.confirm) {
    if (!values.run || !values.repository || !values.branch || !values["auto-sync"]) {
      emit({ ok: false, reason: "인자 부족" }, ["--confirm에는 --run --repository --branch --auto-sync가 필요하다. 제출하지 않는다."], false);
    }

    try {
      const result = confirmSettings(deps, {
        runId: values.run ?? "",
        repository: values.repository ?? "",
        branch: values.branch ?? "",
        autoSync: values["auto-sync"] === "true"
      });

      emit(
        result,
        result.ok
          ? ["확장 설정이 이번 run과 같다. Auto Sync를 켜도 된다."]
          : [`확인 실패: ${result.reason}`, "제출하지 않는다. Auto Sync를 끄고 설정을 다시 넣는다."],
        result.ok
      );
    } catch (error) {
      emit({ ok: false, reason: String(error) }, [`확인 실패: ${String(error)}`, "제출하지 않는다."], false);
    }
  }

  if (!values.platform || values["loaded-build-id"] === undefined) {
    emit({ ok: false, reason: "인자 부족" }, ["--platform과 --loaded-build-id가 필요하다. 제출하지 않는다."], false);
  }

  const result = await runPreflight(deps, {
    platform: values.platform ?? "",
    loadedBuildId: values["loaded-build-id"] ?? ""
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
