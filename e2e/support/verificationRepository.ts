/** Verification Repository를 상대하는 하네스 쪽 GitHub 호출.
 *
 * 제품 코드가 아니라 하네스가 쓰는 경로다. 제품이 만든 commit을 **밖에서**
 * 확인해야 검증이 성립하므로 같은 client를 재사용하지 않는다.
 *
 * 대상은 전용 Verification Repository다. 사용자 Sync Repository를 쓰지 않는다.
 * 실행마다 고유 branch를 만들고 끝나면 지워 동시 PR이 서로를 밟지 않는다.
 * 제품이 branch를 만드는 것이 아니므로 자동 생성 금지 규칙은 그대로다.
 */
import { randomUUID } from "node:crypto";

import type { SyncBranch, SyncRepository } from "../../src/shared/types";

const API_ROOT = "https://api.github.com";

/** 하네스가 만드는 run branch의 이름 형식: `e2e/run-{생성 시각 ms}-{uuid}`.
 *
 * 접두사 `e2e/`만 보면 사람이 만든 `e2e/...` branch도 지운다. 형식 전체가 맞아야 이 도구가
 * 만든 것으로 본다. 생성 시각을 이름에 넣는 이유는 나이를 끝 commit 시각이 아니라 생성
 * 시각으로 재기 위해서다 — commit이 없는 새 branch는 default branch 끝의 오래된 시각을
 * 물려받아 방금 만든 것이 오래된 것으로 보인다. */
const RUN_BRANCH_PATTERN = /^e2e\/run-(\d{13})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** 이 도구가 만든 run branch인가. */
export function isRunBranchName(name: string): boolean {
  return RUN_BRANCH_PATTERN.test(name);
}

/** run branch 이름에서 생성 시각(epoch ms). 형식이 아니면 `null`. */
export function runBranchCreatedAt(name: string): number | null {
  const match = RUN_BRANCH_PATTERN.exec(name);

  return match === null ? null : Number(match[1]);
}

export interface VerificationRepositoryConfig {
  readonly token: string;
  readonly owner: string;
  readonly name: string;
}

/** 환경 변수가 없으면 `null`. 그때 GitHub write 계층은 통째로 건너뛴다.
 *
 * 기본값을 두지 않는다. 실수로 실사용 저장소를 대상으로 삼을 경로 자체를
 * 없애는 것이 이 계층의 전제다. */
export function readVerificationRepositoryConfig(
  env: NodeJS.ProcessEnv = process.env
): VerificationRepositoryConfig | null {
  const token = env.E2E_GITHUB_TOKEN?.trim() ?? "";
  const repository = env.E2E_GITHUB_REPOSITORY?.trim() ?? "";
  const [owner, name, ...rest] = repository.split("/");

  if (token.length === 0 || owner === undefined || name === undefined || rest.length > 0) {
    return null;
  }

  if (owner.length === 0 || name.length === 0) {
    return null;
  }

  return { token, owner, name };
}

async function callGitHub(
  config: VerificationRepositoryConfig,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  return fetch(`${API_ROOT}${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${config.token}`,
      "x-github-api-version": "2022-11-28",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...init.headers
    }
  });
}

/** 실패 본문에 token이 섞일 일은 없지만, 던지는 쪽에서 경로와 상태만 남긴다. */
async function requireOk(response: Response, what: string): Promise<unknown> {
  if (!response.ok) {
    throw new Error(`${what} 실패: HTTP ${response.status}`);
  }

  return response.json();
}

export async function fetchSyncRepository(
  config: VerificationRepositoryConfig
): Promise<SyncRepository> {
  const body = (await requireOk(
    await callGitHub(config, `/repos/${config.owner}/${config.name}`),
    "Verification Repository 조회"
  )) as {
    owner: { login: string };
    name: string;
    full_name: string;
    default_branch: string;
    private: boolean;
    html_url: string;
  };

  return {
    owner: body.owner.login,
    name: body.name,
    fullName: body.full_name,
    defaultBranch: body.default_branch,
    private: body.private,
    htmlUrl: body.html_url
  };
}

/** 실행마다 고유 branch를 default branch 끝에서 딴다. */
export async function createRunBranch(
  config: VerificationRepositoryConfig,
  repository: SyncRepository,
  now: () => number = Date.now
): Promise<SyncBranch> {
  const head = (await requireOk(
    await callGitHub(
      config,
      `/repos/${config.owner}/${config.name}/git/ref/heads/${encodeURIComponent(repository.defaultBranch)}`
    ),
    "default branch ref 조회"
  )) as { object: { sha: string } };

  const name = `e2e/run-${now()}-${randomUUID()}`;

  await requireOk(
    await callGitHub(config, `/repos/${config.owner}/${config.name}/git/refs`, {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${name}`, sha: head.object.sha })
    }),
    "실행 branch 생성"
  );

  return { name, sha: head.object.sha, protected: false };
}

/** 하네스가 만든 run branch만 지운다.
 *
 * 이름 형식 검사는 형식이 아니라 안전장치다. 여기에 default branch 이름이나 사람이 만든
 * branch 이름이 흘러 들어오는 경로가 생기면 저장소가 통째로 날아간다. */
export async function deleteRunBranch(
  config: VerificationRepositoryConfig,
  branchName: string
): Promise<void> {
  if (!isRunBranchName(branchName)) {
    throw new Error(
      `하네스가 만들지 않은 branch는 지우지 않는다: ${branchName}`
    );
  }

  const response = await callGitHub(
    config,
    `/repos/${config.owner}/${config.name}/git/refs/heads/${encodeURIComponent(branchName)}`,
    { method: "DELETE" }
  );

  // 이미 없으면(404) 그것으로 목적은 달성됐다. 422 같은 나머지 실패는 branch가 남아 있다는
  // 뜻이므로 성공으로 읽지 않는다.
  if (!response.ok && response.status !== 404) {
    throw new Error(`실행 branch 삭제 실패: HTTP ${response.status}`);
  }
}

/** 파일 내용을 읽는다. 없으면 `null`. */
export async function readFileAtRef(
  config: VerificationRepositoryConfig,
  path: string,
  ref: string
): Promise<string | null> {
  const response = await callGitHub(
    config,
    `/repos/${config.owner}/${config.name}/contents/${path
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/")}?ref=${encodeURIComponent(ref)}`
  );

  if (response.status === 404) {
    return null;
  }

  const body = (await requireOk(response, `파일 조회 (${path})`)) as {
    content?: string;
    encoding?: string;
  };

  if (typeof body.content !== "string" || body.encoding !== "base64") {
    throw new Error(`파일 내용을 읽을 수 없다: ${path}`);
  }

  return Buffer.from(body.content, "base64").toString("utf8");
}

export interface CommitSummary {
  readonly sha: string;
  readonly message: string;
  readonly changedPaths: string[];
}

export async function fetchCommit(
  config: VerificationRepositoryConfig,
  sha: string
): Promise<CommitSummary> {
  const body = (await requireOk(
    await callGitHub(
      config,
      `/repos/${config.owner}/${config.name}/commits/${encodeURIComponent(sha)}`
    ),
    "commit 조회"
  )) as {
    sha: string;
    commit: { message: string };
    files?: { filename: string }[];
  };

  return {
    sha: body.sha,
    message: body.commit.message,
    changedPaths: (body.files ?? []).map((file) => file.filename)
  };
}

export interface BranchCommit {
  readonly sha: string;
  readonly message: string;
}

/** `baseSha` 위에 쌓인 commit을 오래된 것부터 돌려준다. 읽기 전용.
 *
 * ego QA의 사후 판정이 "제출이 commit을 몇 개 만들었나"를 센다. branch 이름은 쿼리
 * 인자로 넘긴다 — `e2e/run-...`의 `/`가 경로에 들어가면 해석이 갈린다. `baseSha`를
 * 100개 안에 찾지 못하면 던진다. 일부만 세고 통과시키지 않는다. */
export async function listCommitsSince(
  config: VerificationRepositoryConfig,
  branchName: string,
  baseSha: string
): Promise<BranchCommit[]> {
  const body = (await requireOk(
    await callGitHub(
      config,
      `/repos/${config.owner}/${config.name}/commits?sha=${encodeURIComponent(branchName)}&per_page=100`
    ),
    "branch commit 목록 조회"
  )) as { sha: string; commit: { message: string } }[];

  const base = body.findIndex((commit) => commit.sha === baseSha);

  if (base === -1) {
    throw new Error(`branch에서 base commit을 찾지 못했다: ${baseSha.slice(0, 7)}`);
  }

  return body
    .slice(0, base)
    .reverse()
    .map((commit) => ({ sha: commit.sha, message: commit.commit.message }));
}

/** 실행이 강제로 끊겨 남은 run branch를 치운다.
 *
 * 정리는 `finally`에 있지만 test timeout이나 프로세스 강제 종료는 그것을
 * 건너뛴다(2026-08-26 실측: 그렇게 4개가 남아 있었다). 그래서 시작할 때 한 번
 * 쓸어낸다.
 *
 * **이 도구가 만든 이름 형식의 branch만, 이름에 든 생성 시각과 끝 commit 시각이 모두
 * `olderThanMs`보다 오래된 것만 지운다.** 지금 도는 다른 실행의 branch를 지우면 그 실행이
 * 조용히 깨진다. 로컬과 CI가 같은 저장소를 쓰므로 실제로 겹칠 수 있다. commit이 없는 새
 * branch의 끝 commit 시각은 default branch의 것이라 오래돼 보이므로 생성 시각이 먼저 막고,
 * 오래전에 만든 branch라도 최근 commit이 있으면 쓰이는 중이라 남긴다. 이전 형식
 * (`e2e/{uuid}`)과 사람이 만든 branch는 건드리지 않는다. 삭제가 실패하면 던진다. */
export async function sweepStaleRunBranches(
  config: VerificationRepositoryConfig,
  olderThanMs = 2 * 60 * 60 * 1000,
  now: () => number = Date.now
): Promise<string[]> {
  const branches = (await requireOk(
    await callGitHub(config, `/repos/${config.owner}/${config.name}/branches?per_page=100`),
    "branch 목록 조회"
  )) as { name: string; commit: { sha: string } }[];

  const deadline = now() - olderThanMs;
  const swept: string[] = [];

  for (const branch of branches) {
    const createdAt = runBranchCreatedAt(branch.name);

    if (createdAt === null || createdAt > deadline) {
      continue;
    }

    const tip = (await requireOk(
      await callGitHub(config, `/repos/${config.owner}/${config.name}/commits/${branch.commit.sha}`),
      "branch 끝 commit 조회"
    )) as { commit: { committer: { date: string } } };

    if (Date.parse(tip.commit.committer.date) > deadline) {
      continue;
    }

    // 목록을 읽은 뒤 commit이 올라왔을 수 있다. 삭제 직전에 현재 tip을 다시 읽어 목록 때와
    // 다르면 쓰이는 중이므로 건너뛴다. 나이도 방금 읽은 것이 아니라 목록 때의 tip으로 쟀으니,
    // tip이 같을 때만 그 판정이 유효하다.
    const current = (await requireOk(
      await callGitHub(config, `/repos/${config.owner}/${config.name}/branches/${encodeURIComponent(branch.name)}`),
      "branch 현재 tip 조회"
    )) as { commit: { sha: string } };

    if (current.commit.sha !== branch.commit.sha) {
      continue;
    }

    await deleteRunBranch(config, branch.name);
    swept.push(branch.name);
  }

  return swept;
}
