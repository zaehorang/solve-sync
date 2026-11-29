import { afterEach, describe, expect, it, vi } from "vitest";

import { listCommitsSince } from "./verificationRepository";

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
