import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createRunBranch,
  deleteRunBranch,
  isRunBranchName,
  listCommitsSince,
  runBranchCreatedAt,
  sweepStaleRunBranches
} from "./verificationRepository";

const config = { token: "test-token", owner: "o", name: "r" };

function stubCommits(shas: string[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () =>
    Response.json(shas.map((sha) => ({ sha, commit: { message: `message ${sha}` } })))
  );

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
}

describe("listCommitsSince", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("base 위의 commit을 오래된 것부터 돌려준다", async () => {
    stubCommits(["c3", "c2", "c1", "base", "older"]);

    expect(await listCommitsSince(config, "e2e/uuid", "base")).toEqual([
      { sha: "c1", message: "message c1" },
      { sha: "c2", message: "message c2" },
      { sha: "c3", message: "message c3" }
    ]);
  });

  it("commit이 없으면 빈 목록이다", async () => {
    stubCommits(["base", "older"]);

    expect(await listCommitsSince(config, "e2e/uuid", "base")).toEqual([]);
  });

  it("branch 이름의 /를 쿼리 인자로 넘긴다", async () => {
    const fetchMock = stubCommits(["base"]);

    await listCommitsSince(config, "e2e/uuid", "base");

    const calls = fetchMock.mock.calls as unknown as [string][];

    expect(calls[0]?.[0]).toContain("?sha=e2e%2Fuuid&");
  });

  it("base를 찾지 못하면 일부만 세지 않고 던진다", async () => {
    stubCommits(["c2", "c1"]);

    await expect(listCommitsSince(config, "e2e/uuid", "base")).rejects.toThrow(/base commit/u);
  });
});

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const uuid = "123e4567-e89b-12d3-a456-426614174000";
const runBranch = (ageMs: number): string => `e2e/run-${NOW - ageMs}-${uuid}`;

describe("run branch 이름", () => {
  it("생성 시각을 이름에 넣고 되읽는다", async () => {
    const calls: { url: string; body?: string }[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, body: init?.body as string | undefined });

        return url.includes("/git/ref/heads/")
          ? Response.json({ object: { sha: "basesha" } })
          : Response.json({});
      })
    );

    const branch = await createRunBranch(
      config,
      { owner: "o", name: "r", fullName: "o/r", defaultBranch: "main", private: true, htmlUrl: "" },
      () => NOW
    );

    expect(isRunBranchName(branch.name)).toBe(true);
    expect(runBranchCreatedAt(branch.name)).toBe(NOW);
    expect(JSON.parse(calls[1]?.body ?? "{}")).toMatchObject({ ref: `refs/heads/${branch.name}`, sha: "basesha" });
    vi.unstubAllGlobals();
  });

  it("사람이 만든 e2e/ branch와 이전 형식은 이 도구의 것이 아니다", () => {
    expect(isRunBranchName("e2e/my-experiment")).toBe(false);
    expect(isRunBranchName(`e2e/${uuid}`)).toBe(false);
    expect(isRunBranchName("main")).toBe(false);
    expect(isRunBranchName(`${runBranch(0)}x`)).toBe(false);
  });
});

describe("deleteRunBranch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("이 도구가 만들지 않은 branch는 GitHub을 부르기 전에 거절한다", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));

    vi.stubGlobal("fetch", fetchMock);

    await expect(deleteRunBranch(config, "e2e/my-experiment")).rejects.toThrow(/만들지 않은/u);
    await expect(deleteRunBranch(config, "main")).rejects.toThrow(/만들지 않은/u);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("deleteRunBranch 응답", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("이미 없으면(404) 성공이고 422와 5xx는 실패다", async () => {
    for (const [status, fails] of [[204, false], [404, false], [422, true], [500, true]] as const) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status })));

      const result = deleteRunBranch(config, runBranch(0));

      if (fails) {
        await expect(result).rejects.toThrow(`HTTP ${status}`);
      } else {
        await expect(result).resolves.toBeUndefined();
      }
    }
  });
});

describe("sweepStaleRunBranches", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("이름의 생성 시각이 오래된 run branch만 지운다", async () => {
    const deleted: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          deleted.push(decodeURIComponent(url.split("/git/refs/heads/")[1] ?? ""));

          return new Response(null, { status: 204 });
        }

        if (url.includes("/branches/")) {
          return Response.json({ name: decodeURIComponent(url.split("/branches/")[1] ?? ""), commit: { sha: "tip" } });
        }

        if (url.includes("/commits/")) {
          return Response.json({ commit: { committer: { date: new Date(NOW - 10 * HOUR).toISOString() } } });
        }

        return Response.json(
          [
            "main",
            "e2e/my-experiment", // 사람이 만든 branch
            `e2e/${uuid}`, // 이전 형식
            runBranch(3 * HOUR), // 오래됨
            runBranch(5 * 60 * 1000) // 방금 만든 것: 끝 commit이 오래돼도 지우지 않는다
          ].map((name) => ({ name, commit: { sha: "tip" } }))
        );
      })
    );

    const swept = await sweepStaleRunBranches(config, 2 * HOUR, () => NOW);

    expect(swept).toEqual([runBranch(3 * HOUR)]);
    expect(deleted).toEqual([runBranch(3 * HOUR)]);
  });

  it("삭제 직전에 branch를 다시 읽어 그 사이 tip이 바뀌었으면(목록 때와 SHA가 다르면) 건너뛴다", async () => {
    const deleted: string[] = [];
    const name = runBranch(3 * HOUR);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          deleted.push(name);

          return new Response(null, { status: 204 });
        }

        if (url.includes("/branches/")) {
          return Response.json({ name, commit: { sha: "pushed-meanwhile" } }); // 목록 이후 commit이 올라왔다
        }

        if (url.includes("/commits/")) {
          return Response.json({ commit: { committer: { date: new Date(NOW - 10 * HOUR).toISOString() } } });
        }

        return Response.json([{ name, commit: { sha: "listed" } }]);
      })
    );

    expect(await sweepStaleRunBranches(config, 2 * HOUR, () => NOW)).toEqual([]);
    expect(deleted).toEqual([]);
  });

  it("생성은 오래됐어도 최근 commit이 있으면 쓰이는 중이라 남긴다", async () => {
    const deleted: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "DELETE") {
          deleted.push(decodeURIComponent(url.split("/git/refs/heads/")[1] ?? ""));

          return new Response(null, { status: 204 });
        }

        if (url.includes("/branches/")) {
          const branchName = decodeURIComponent(url.split("/branches/")[1] ?? "");

          return Response.json({ name: branchName, commit: { sha: branchName === runBranch(3 * HOUR) ? "recent" : "old" } });
        }

        if (url.includes("/commits/")) {
          const recent = url.endsWith("recent");

          return Response.json({ commit: { committer: { date: new Date(NOW - (recent ? 10 * 60 * 1000 : 5 * HOUR)).toISOString() } } });
        }

        return Response.json([
          { name: runBranch(3 * HOUR), commit: { sha: "recent" } },
          { name: `e2e/run-${NOW - 4 * HOUR}-${uuid.replace("0000", "1111")}`, commit: { sha: "old" } }
        ]);
      })
    );

    const swept = await sweepStaleRunBranches(config, 2 * HOUR, () => NOW);

    expect(swept).toEqual([`e2e/run-${NOW - 4 * HOUR}-${uuid.replace("0000", "1111")}`]);
    expect(deleted).toEqual(swept);
  });

});
