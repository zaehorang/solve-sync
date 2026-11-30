import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GitHubClient,
  buildGitHubCommitMessage,
  type GitHubFetch
} from "./github";
import type { GitTreeFile } from "../../shared/githubTree";

const ACCESS_TOKEN = "test-access-token-placeholder";
const syncRepositoryFixture = {
  owner: "octo",
  name: "algorithms",
  fullName: "octo/algorithms",
  defaultBranch: "main",
  private: true,
  htmlUrl: "https://github.com/octo/algorithms"
};

describe("GitHub background client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loads repositories across GitHub pagination", async () => {
    const fetchImpl = mockFetch(
      jsonResponse(
        [repoResponse("octo/alpha", "main")],
        200,
        {
          Link:
            '<https://api.github.com/user/repos?per_page=100&page=2>; rel="next"'
        }
      ),
      jsonResponse([repoResponse("octo/beta", "trunk")])
    );
    const client = makeClient(fetchImpl);

    const repositories = await client.listRepositories();

    expect(repositories.map((repository) => repository.fullName)).toEqual([
      "octo/alpha",
      "octo/beta"
    ]);
    expect(requestUrls(fetchImpl)).toEqual([
      "https://api.github.com/user/repos?affiliation=owner&sort=full_name&direction=asc&per_page=100&page=1",
      "https://api.github.com/user/repos?affiliation=owner&sort=full_name&direction=asc&per_page=100&page=2"
    ]);
  });

  it("uses the default fetch wrapper with the global fetch receiver", async () => {
    const fetchImpl = vi.fn(function (
      this: typeof globalThis,
      input: RequestInfo | URL
    ) {
      expect(this).toBe(globalThis);
      expect(String(input)).toBe(
        "https://api.github.test/user/repos?affiliation=owner&sort=full_name&direction=asc&per_page=100&page=1"
      );

      return Promise.resolve(jsonResponse([]));
    }) as unknown as GitHubFetch;
    vi.stubGlobal("fetch", fetchImpl);

    const client = new GitHubClient({
      credentialProvider: staticCredentialProvider(),
      apiBaseUrl: "https://api.github.test"
    });

    await expect(client.listRepositories()).resolves.toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("refreshes once after a 401 and retries with the rotated token", async () => {
    const fetchImpl = mockFetch(
      jsonResponse({ message: "Bad credentials" }, 401),
      jsonResponse([])
    );
    const credentialProvider = {
      getAccessToken: vi
        .fn()
        .mockResolvedValueOnce("expired-access")
        .mockResolvedValueOnce("rotated-access")
    };
    const client = new GitHubClient({
      credentialProvider,
      fetchImpl
    });

    await expect(client.listRepositories()).resolves.toEqual([]);
    expect(credentialProvider.getAccessToken).toHaveBeenNthCalledWith(1);
    expect(credentialProvider.getAccessToken).toHaveBeenNthCalledWith(2, true);
    expect(
      new Headers(fetchCalls(fetchImpl)[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer expired-access");
    expect(
      new Headers(fetchCalls(fetchImpl)[1]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer rotated-access");
  });

  it("creates a branch from the repository default branch HEAD", async () => {
    const fetchImpl = mockFetch(
      jsonResponse(repoResponse("octo/algorithms", "main")),
      jsonResponse(refResponse("refs/heads/main", "default-sha")),
      jsonResponse(refResponse("refs/heads/leetcode-sync-test", "default-sha"), 201)
    );
    const client = makeClient(fetchImpl);

    const branch = await client.createBranch({
      owner: "octo",
      name: "algorithms",
      branchName: "leetcode-sync-test"
    });

    expect(branch).toMatchObject({
      name: "leetcode-sync-test",
      sha: "default-sha"
    });
    expect(requestMethods(fetchImpl)).toEqual(["GET", "GET", "POST"]);
    expect(requestBody(fetchImpl, 2)).toEqual({
      ref: "refs/heads/leetcode-sync-test",
      sha: "default-sha"
    });
  });

  it("runs connection test with read-only Git data requests", async () => {
    const fetchImpl = mockFetch(
      jsonResponse(repoResponse("octo/algorithms", "main")),
      jsonResponse(refResponse("refs/heads/main", "base-sha")),
      jsonResponse(commitResponse("base-sha", "base-tree-sha")),
      jsonResponse(treeResponse("base-tree-sha"))
    );
    const client = makeClient(fetchImpl);

    const result = await client.testConnection({
      owner: "octo",
      name: "algorithms",
      branchName: "main"
    });

    expect(result).toMatchObject({
      baseCommitSha: "base-sha",
      baseTreeSha: "base-tree-sha"
    });
    expect(requestMethods(fetchImpl)).toEqual(["GET", "GET", "GET", "GET"]);
  });

  it("uses Git Data API request order for a single commit", async () => {
    const fetchImpl = mockFetch(
      jsonResponse(refResponse("refs/heads/main", "base-sha")),
      jsonResponse(commitResponse("base-sha", "base-tree-sha")),
      jsonResponse(treeResponse("base-tree-sha")),
      jsonResponse({ sha: "solution-blob-sha" }, 201),
      jsonResponse({ sha: "readme-blob-sha" }, 201),
      jsonResponse({ sha: "index-blob-sha" }, 201),
      jsonResponse({ sha: "new-tree-sha" }, 201),
      jsonResponse(commitResponse("new-commit-sha", "new-tree-sha"), 201),
      jsonResponse(refResponse("refs/heads/main", "new-commit-sha"))
    );
    const client = makeClient(fetchImpl);

    const result = await client.commitFiles({
      owner: "octo",
      name: "algorithms",
      branchName: "main",
      message: "solve: leetcode 0001 two sum in swift",
      files: makeTreeFiles()
    });

    expect(result.commitSha).toBe("new-commit-sha");
    expect(requestMethods(fetchImpl)).toEqual([
      "GET",
      "GET",
      "GET",
      "POST",
      "POST",
      "POST",
      "POST",
      "POST",
      "PATCH"
    ]);
    expect(requestPaths(fetchImpl)).toEqual([
      "/repos/octo/algorithms/git/ref/heads/main",
      "/repos/octo/algorithms/git/commits/base-sha",
      "/repos/octo/algorithms/git/trees/base-tree-sha?recursive=1",
      "/repos/octo/algorithms/git/blobs",
      "/repos/octo/algorithms/git/blobs",
      "/repos/octo/algorithms/git/blobs",
      "/repos/octo/algorithms/git/trees",
      "/repos/octo/algorithms/git/commits",
      "/repos/octo/algorithms/git/refs/heads/main"
    ]);
    expect(requestBody(fetchImpl, 6)).toEqual({
      base_tree: "base-tree-sha",
      tree: [
        {
          path: "leetcode/swift/0001_two_sum.swift",
          mode: "100644",
          type: "blob",
          sha: "solution-blob-sha"
        },
        {
          path: "leetcode/README.md",
          mode: "100644",
          type: "blob",
          sha: "readme-blob-sha"
        },
        {
          path: "leetcode/.leetcode-sync/index.json",
          mode: "100644",
          type: "blob",
          sha: "index-blob-sha"
        }
      ]
    });
    expect(requestBody(fetchImpl, 7)).toEqual({
      message: "solve: leetcode 0001 two sum in swift",
      tree: "new-tree-sha",
      parents: ["base-sha"]
    });
  });

  it("retries a ref update conflict at most once with refreshed files and message", async () => {
    const onConflict = vi.fn(() => ({
      files: [
        {
          path: "leetcode/README.md",
          content: "# updated\n"
        }
      ],
      message: "solve: leetcode 0001 two sum in swift (rev 2)"
    }));
    const fetchImpl = mockFetch(
      jsonResponse(refResponse("refs/heads/main", "base-sha")),
      jsonResponse(commitResponse("base-sha", "base-tree-sha")),
      jsonResponse(treeResponse("base-tree-sha")),
      jsonResponse({ sha: "first-blob-sha" }, 201),
      jsonResponse({ sha: "first-tree-sha" }, 201),
      jsonResponse(commitResponse("first-commit-sha", "first-tree-sha"), 201),
      jsonResponse({ message: "Reference update failed" }, 409),
      jsonResponse(refResponse("refs/heads/main", "latest-sha")),
      jsonResponse(commitResponse("latest-sha", "latest-tree-sha")),
      jsonResponse(treeResponse("latest-tree-sha")),
      jsonResponse({ sha: "retry-blob-sha" }, 201),
      jsonResponse({ sha: "retry-tree-sha" }, 201),
      jsonResponse(commitResponse("retry-commit-sha", "retry-tree-sha"), 201),
      jsonResponse({ message: "Reference update failed again" }, 409)
    );
    const client = makeClient(fetchImpl);

    await expect(
      client.commitFiles({
        owner: "octo",
        name: "algorithms",
        branchName: "main",
        message: "solve: leetcode 0001 two sum in swift (rev 1)",
        files: [
          {
            path: "leetcode/README.md",
            content: "# old\n"
          }
        ],
        onConflict
      })
    ).rejects.toMatchObject({
      code: "github_conflict_failed"
    });

    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(
      requestMethods(fetchImpl).filter((method) => method === "PATCH")
    ).toHaveLength(2);
    expect(requestBody(fetchImpl, 5)).toMatchObject({
      message: "solve: leetcode 0001 two sum in swift (rev 1)",
      tree: "first-tree-sha",
      parents: ["base-sha"]
    });
    expect(requestBody(fetchImpl, 12)).toMatchObject({
      message: "solve: leetcode 0001 two sum in swift (rev 2)",
      tree: "retry-tree-sha",
      parents: ["latest-sha"]
    });
  });

  it("does not commit after a conflict when onConflict reports the change already applied", async () => {
    const onConflict = vi.fn(() => null);
    const fetchImpl = mockFetch(
      jsonResponse(refResponse("refs/heads/main", "base-sha")),
      jsonResponse(commitResponse("base-sha", "base-tree-sha")),
      jsonResponse(treeResponse("base-tree-sha")),
      jsonResponse({ sha: "first-blob-sha" }, 201),
      jsonResponse({ sha: "first-tree-sha" }, 201),
      jsonResponse(commitResponse("first-commit-sha", "first-tree-sha"), 201),
      jsonResponse({ message: "Reference update failed" }, 409),
      jsonResponse(refResponse("refs/heads/main", "latest-sha")),
      jsonResponse(commitResponse("latest-sha", "latest-tree-sha")),
      jsonResponse(treeResponse("latest-tree-sha"))
    );
    const client = makeClient(fetchImpl);

    const result = await client.commitFiles({
      owner: "octo",
      name: "algorithms",
      branchName: "main",
      message: "solve: leetcode 0001 two sum in swift (rev 1)",
      files: [{ path: "leetcode/README.md", content: "# old\n" }],
      onConflict
    });

    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      branch: { name: "main", sha: "latest-sha" },
      commitSha: null,
      commitUrl: null,
      fileUrls: {}
    });
    // 다시 읽은 base 뒤로 blob, tree, commit, ref 요청이 없다.
    expect(requestMethods(fetchImpl)).toHaveLength(10);
    expect(requestMethods(fetchImpl).filter((method) => method === "PATCH")).toHaveLength(1);
  });

  it("reads only the branch ref for the Sync Branch head", async () => {
    const fetchImpl = mockFetch(jsonResponse(refResponse("refs/heads/main", "head-sha")));
    const client = makeClient(fetchImpl);

    const branch = await client.readBranchHead({
      owner: "octo",
      name: "algorithms",
      branchName: "main"
    });

    expect(branch).toMatchObject({ name: "main", sha: "head-sha" });
    expect(requestPaths(fetchImpl)).toEqual(["/repos/octo/algorithms/git/ref/heads/main"]);
  });

  it("bypasses the browser HTTP cache on every GitHub request", async () => {
    const fetchImpl = mockFetch(
      jsonResponse(refResponse("refs/heads/main", "base-sha")),
      jsonResponse(commitResponse("base-sha", "base-tree-sha")),
      jsonResponse(treeResponse("base-tree-sha")),
      jsonResponse({ sha: "blob-sha" }, 201),
      jsonResponse({ sha: "tree-sha" }, 201),
      jsonResponse(commitResponse("commit-sha", "tree-sha"), 201),
      jsonResponse(refResponse("refs/heads/main", "commit-sha")),
      jsonResponse([repoResponse("octo/alpha", "main")])
    );
    const client = makeClient(fetchImpl);

    await client.commitFiles({
      owner: "octo",
      name: "algorithms",
      branchName: "main",
      message: "solve: leetcode 0001 two sum in swift",
      files: [{ path: "leetcode/README.md", content: "# README\n" }]
    });
    await client.listRepositories();

    const inits = fetchCalls(fetchImpl).map(([, init]) => init);
    expect(inits).toHaveLength(8);
    expect(inits.map((init) => init?.cache)).toEqual(Array(8).fill("no-store"));
  });

  it("re-reads the new head on a conflict retry even when GitHub allows caching the ref for 60 seconds", async () => {
    // GitHub GET 응답의 `Cache-Control: private, max-age=60`을 지키는 브라우저 HTTP cache 모사.
    // `cache: "no-store"` 요청만 cache를 건너뛴다.
    const cache = new Map<string, string>();
    let currentHead = "head-1";
    const patchedParents: string[][] = [];
    let patchCount = 0;
    let latestBaseSeenByRetry = "";
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const cacheable = method === "GET" && init?.cache !== "no-store";
      const cached = cache.get(url.pathname);

      if (cacheable && cached !== undefined) {
        return new Response(cached, { status: 200 });
      }

      let body: unknown;
      let status = 200;

      if (method === "GET" && url.pathname.endsWith("/git/ref/heads/main")) {
        body = refResponse("refs/heads/main", currentHead);
      } else if (method === "GET" && url.pathname.includes("/git/commits/")) {
        const sha = url.pathname.split("/").pop() ?? "";
        body = commitResponse(sha, `${sha}-tree`);
      } else if (method === "GET" && url.pathname.includes("/git/trees/")) {
        body = treeResponse(url.pathname.split("/").pop() ?? "");
      } else if (method === "POST" && url.pathname.endsWith("/git/blobs")) {
        body = { sha: "blob-sha" };
        status = 201;
      } else if (method === "POST" && url.pathname.endsWith("/git/trees")) {
        body = { sha: "new-tree-sha" };
        status = 201;
      } else if (method === "POST" && url.pathname.endsWith("/git/commits")) {
        const parents = (JSON.parse(String(init?.body)) as { parents: string[] }).parents;
        patchedParents.push(parents);
        body = commitResponse("new-commit-sha", "new-tree-sha");
        status = 201;
      } else if (method === "PATCH") {
        patchCount += 1;
        const parents = patchedParents[patchedParents.length - 1] ?? [];

        if (parents[0] !== currentHead) {
          return new Response(JSON.stringify({ message: "Update is not a fast forward" }), {
            status: 422
          });
        }

        currentHead = "new-commit-sha";
        body = refResponse("refs/heads/main", currentHead);
      } else {
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }

      const text = JSON.stringify(body);

      if (method === "GET" && init?.cache !== "no-store") {
        cache.set(url.pathname, text);
      }

      return new Response(text, { status });
    }) as unknown as GitHubFetch;
    const client = makeClient(fetchImpl);

    // 첫 Sync가 head-1을 읽어 cache에 남긴다. 그 사이 다른 writer가 head를 옮겼다.
    const snapshot = await client.readBranchSnapshot({
      owner: "octo",
      name: "algorithms",
      repository: syncRepositoryFixture,
      branchName: "main"
    });
    currentHead = "head-2";
    const onConflict = vi.fn(async (context: { baseCommitSha: string }) => {
      latestBaseSeenByRetry = context.baseCommitSha;

      return { files: [{ path: "leetcode/README.md", content: "# retried\n" }], message: "retry" };
    });

    const result = await client.commitFiles({
      owner: "octo",
      name: "algorithms",
      branchName: "main",
      message: "solve: leetcode 0001 two sum in cpp",
      files: [{ path: "leetcode/README.md", content: "# README\n" }],
      base: snapshot,
      onConflict
    });

    // 첫 PATCH는 snapshot의 head-1을 parent로 써서 422가 되고, 재시도는 새 head를 parent로 쓴다.
    expect(patchedParents).toEqual([["head-1"], ["head-2"]]);
    expect(patchCount).toBe(2);
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(latestBaseSeenByRetry).toBe("head-2");
    expect(result.branch.sha).toBe("new-commit-sha");
  });

  it("uses the snapshot commit as the parent without reading the branch again", async () => {
    const fetchImpl = mockFetch(
      jsonResponse(refResponse("refs/heads/main", "head-1")),
      jsonResponse(commitResponse("head-1", "head-1-tree")),
      jsonResponse(treeResponse("head-1-tree")),
      jsonResponse({ sha: "blob-sha" }, 201),
      jsonResponse({ sha: "tree-sha" }, 201),
      jsonResponse(commitResponse("commit-sha", "tree-sha"), 201),
      jsonResponse(refResponse("refs/heads/main", "commit-sha"))
    );
    const client = makeClient(fetchImpl);
    const snapshot = await client.readBranchSnapshot({
      owner: "octo",
      name: "algorithms",
      repository: syncRepositoryFixture,
      branchName: "main"
    });

    await client.commitFiles({
      owner: "octo",
      name: "algorithms",
      branchName: "main",
      message: "solve: leetcode 0001 two sum in cpp",
      files: [{ path: "leetcode/README.md", content: "# README\n" }],
      base: snapshot
    });

    expect(requestPaths(fetchImpl).filter((path) => path.includes("/git/ref/"))).toHaveLength(1);
    expect(requestBody(fetchImpl, 5)).toMatchObject({ parents: ["head-1"], tree: "tree-sha" });
    expect(requestBody(fetchImpl, 4)).toMatchObject({ base_tree: "head-1-tree" });
  });

  it("normalizes branch protected, rate limited, and auth failures", async () => {
    await expectProtectedBranchFailure();
    await expectRateLimitedFailure();
    await expectAuthFailure();
  });

  it("keeps the HTTP status in debug details when GitHub returns an empty error body", async () => {
    const fetchImpl = mockFetch(new Response("", { status: 500 }));
    const client = makeClient(fetchImpl);

    await expect(client.listRepositories()).rejects.toMatchObject({
      code: "github_commit_failed",
      debugMessage:
        "GET /user/repos?affiliation=owner&sort=full_name&direction=asc&per_page=100&page=1: GitHub request failed with status 500."
    });
  });

  it("builds the required solve commit message", () => {
    expect(
      buildGitHubCommitMessage({
        frontendId: "1",
        title: "Two Sum",
        language: "swift",
        solutionRevisionNumber: 1
      })
    ).toBe("solve: leetcode 1 Two Sum in swift (rev 1)");

    expect(
      buildGitHubCommitMessage({
        codingPlatform: "programmers",
        frontendId: "120804",
        title: "두 수의 곱 구하기",
        language: "swift",
        solutionRevisionNumber: 3
      })
    ).toBe("solve: programmers 120804 두 수의 곱 구하기 in swift (rev 3)");
  });

  it("never puts a bare #n in the commit message", () => {
    // `#n`은 GitHub이 같은 저장소의 issue/PR 참조로 해석한다. Sync Repository에
    // issue가 생기면 과거 commit이 무관한 issue에 달라붙고 되돌리려면 history
    // rewrite가 필요하다. 제목에 `#`가 들어와도 revision suffix로 새지 않는지 함께 본다.
    for (const title of ["Two Sum", "Design HashMap #1"]) {
      expect(
        buildGitHubCommitMessage({
          frontendId: "1",
          title,
          language: "swift",
          solutionRevisionNumber: 2
        })
      ).not.toMatch(/#\d+$/u);
    }
  });

  it("keeps the original problem number and title casing", () => {
    // 경로는 정렬 때문에 0001로 zero-pad하고 소문자 slug를 쓰지만, commit
    // message는 사람이 읽는 줄이라 원문을 보여준다. 두 규칙이 붙어 있었다.
    expect(
      buildGitHubCommitMessage({
        frontendId: "26",
        title: "Remove Duplicates from Sorted Array",
        language: "swift",
        solutionRevisionNumber: 1
      })
    ).toBe("solve: leetcode 26 Remove Duplicates from Sorted Array in swift (rev 1)");
  });

  it("keeps punctuation that the path slug would drop", () => {
    expect(
      buildGitHubCommitMessage({
        frontendId: "0167",
        title: "Two Sum II - Input Array Is Sorted",
        language: "python3",
        solutionRevisionNumber: 2
      })
    ).toBe("solve: leetcode 167 Two Sum II - Input Array Is Sorted in python3 (rev 2)");
  });

  it("falls back to platform formatting for non-numeric problem ids", () => {
    expect(
      buildGitHubCommitMessage({
        frontendId: "daily-challenge",
        title: "Daily Challenge",
        language: "swift",
        solutionRevisionNumber: 1
      })
    ).toBe("solve: leetcode daily_challenge Daily Challenge in swift (rev 1)");
  });

  it("rejects invalid Solution Revision Numbers in solve commit messages", () => {
    for (const solutionRevisionNumber of [0, -1, 1.5, Number.NaN]) {
      expect(() =>
        buildGitHubCommitMessage({
          frontendId: "1",
          title: "Two Sum",
          language: "swift",
          solutionRevisionNumber
        })
      ).toThrow("Solution Revision Number must be a positive integer.");
    }
  });
});

async function expectProtectedBranchFailure(): Promise<void> {
  const fetchImpl = mockFetch(
    jsonResponse(refResponse("refs/heads/main", "base-sha")),
    jsonResponse(commitResponse("base-sha", "base-tree-sha")),
    jsonResponse(treeResponse("base-tree-sha")),
    jsonResponse({ sha: "blob-sha" }, 201),
    jsonResponse({ sha: "tree-sha" }, 201),
    jsonResponse(commitResponse("commit-sha", "tree-sha"), 201),
    jsonResponse({ message: "Protected branch update failed" }, 403)
  );
  const client = makeClient(fetchImpl);

  await expect(
    client.commitFiles({
      owner: "octo",
      name: "algorithms",
      branchName: "main",
      message: "solve: leetcode 0001 two sum in swift",
      files: [
        {
          path: "leetcode/README.md",
          content: "# README\n"
        }
      ]
    })
  ).rejects.toMatchObject({
    code: "github_branch_protected",
    retryable: false
  });
}

async function expectRateLimitedFailure(): Promise<void> {
  const fetchImpl = mockFetch(
    jsonResponse(
      {
        message: "API rate limit exceeded"
      },
      403,
      {
        "X-RateLimit-Remaining": "0"
      }
    )
  );
  const client = makeClient(fetchImpl);

  await expect(client.listRepositories()).rejects.toMatchObject({
    code: "github_rate_limited",
    retryable: true
  });
}

async function expectAuthFailure(): Promise<void> {
  const fetchImpl = mockFetch(
    jsonResponse({ message: "Bad credentials" }, 401),
    jsonResponse({ message: "Bad credentials" }, 401)
  );
  const client = makeClient(fetchImpl);

  await expect(
    client.listBranches({
      owner: "octo",
      name: "algorithms"
    })
  ).rejects.toMatchObject({
    code: "github_auth_failed",
    retryable: false
  });
}

function makeClient(fetchImpl: GitHubFetch): GitHubClient {
  return new GitHubClient({
    credentialProvider: staticCredentialProvider(),
    fetchImpl
  });
}

function staticCredentialProvider() {
  return {
    async getAccessToken() {
      return ACCESS_TOKEN;
    }
  };
}

function makeTreeFiles(): GitTreeFile[] {
  return [
    {
      path: "leetcode/swift/0001_two_sum.swift",
      content: "class Solution {}"
    },
    {
      path: "leetcode/README.md",
      content: "# README\n"
    },
    {
      path: "leetcode/.leetcode-sync/index.json",
      content: "{}\n"
    }
  ];
}

function mockFetch(...responses: Response[]): GitHubFetch {
  const fetchImpl = vi.fn(async () => {
    const response = responses.shift();

    if (response === undefined) {
      throw new Error("Unexpected fetch call.");
    }

    return response;
  });

  return fetchImpl as unknown as GitHubFetch;
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers
    }
  });
}

function repoResponse(fullName: string, defaultBranch: string): unknown {
  const [owner, name] = fullName.split("/");

  return {
    owner: {
      login: owner
    },
    name,
    full_name: fullName,
    default_branch: defaultBranch,
    private: true,
    html_url: `https://github.com/${fullName}`
  };
}

function refResponse(ref: string, sha: string): unknown {
  return {
    ref,
    object: {
      sha,
      type: "commit"
    }
  };
}

function commitResponse(sha: string, treeSha: string): unknown {
  return {
    sha,
    html_url: `https://github.com/octo/algorithms/commit/${sha}`,
    tree: {
      sha: treeSha
    }
  };
}

function treeResponse(sha: string): unknown {
  return {
    sha,
    tree: []
  };
}

function requestUrls(fetchImpl: GitHubFetch): string[] {
  return fetchCalls(fetchImpl).map(([url]) => String(url));
}

function requestPaths(fetchImpl: GitHubFetch): string[] {
  return requestUrls(fetchImpl).map((url) => {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  });
}

function requestMethods(fetchImpl: GitHubFetch): string[] {
  return fetchCalls(fetchImpl).map(([, init]) => init?.method ?? "GET");
}

function requestBody(fetchImpl: GitHubFetch, callIndex: number): unknown {
  const init = fetchCalls(fetchImpl)[callIndex]?.[1];

  if (typeof init?.body !== "string") {
    return null;
  }

  return JSON.parse(init.body) as unknown;
}

function fetchCalls(fetchImpl: GitHubFetch): Array<[RequestInfo | URL, RequestInit | undefined]> {
  return vi.mocked(fetchImpl).mock.calls as Array<
    [RequestInfo | URL, RequestInit | undefined]
  >;
}
