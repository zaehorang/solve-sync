import { describe, expect, it } from "vitest";

import {
  PROCESSED_SYNC_DEDUPLICATION_KEY_LIMIT,
  PROCESSED_SYNC_DEDUPLICATION_KEY_TTL_MS,
  SYNC_DEDUPLICATION_KEY_LOCK_TTL_MS,
  RETRY_BUNDLE_LIMIT,
  RETRY_BUNDLE_TTL_MS,
  SYNC_HISTORY_LIMIT,
  createExtensionStorage,
  type StorageAreaAdapter,
  restrictStorageToTrustedContexts
} from "./storage";
import {
  DEFAULT_SETTINGS_STATE,
  LEGACY_STORAGE_KEYS,
  STORAGE_KEYS,
  STORAGE_SCHEMA_VERSION,
  type GitHubAuthSession,
  type SyncDeduplicationKeyLocksState
} from "../shared/storageSchema";
import type {
  ProblemMetadata,
  RetryBundle,
  SyncBranch,
  SyncDeduplicationKey,
  SyncHistoryEntry,
  SyncRepository
} from "../shared/types";

describe("background extension storage", () => {
  it("reads and writes settings while preserving the storage version", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());

    const initial = await storage.getSettings();
    expect(initial.version).toBe(STORAGE_SCHEMA_VERSION);
    expect(initial.autoSyncEnabled).toBe(false);

    const saved = await storage.saveSettings(
      {
        autoSyncEnabled: true
      },
      "2026-01-01T00:00:00.000Z"
    );

    expect(saved.version).toBe(STORAGE_SCHEMA_VERSION);
    expect(saved.autoSyncEnabled).toBe(true);
    expect(saved.updatedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("migrates legacy PAT settings without retaining the PAT value", async () => {
    const area = createMemoryStorageArea({
      [STORAGE_KEYS.settings]: {
        ...DEFAULT_SETTINGS_STATE,
        version: 4,
        githubPat: "legacy-secret-that-must-be-removed"
      }
    });
    const storage = createExtensionStorage(area);

    await expect(storage.getSettings()).resolves.toMatchObject({
      version: STORAGE_SCHEMA_VERSION,
      connectionStatus: {
        code: "login_required"
      }
    });
    expect(JSON.stringify(area.dump())).not.toContain(
      "legacy-secret-that-must-be-removed"
    );
    expect(JSON.stringify(area.dump())).not.toContain("githubPat");
  });

  it("checks duplicate processed Sync Deduplication Keys without adding duplicate entries", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());
    const syncDeduplicationKey = makeSyncDeduplicationKey("source-1");

    expect(await storage.hasProcessedSyncDeduplicationKey(syncDeduplicationKey)).toBe(false);

    await storage.markSyncDeduplicationKeyProcessed(
      syncDeduplicationKey,
      {
        commitSha: "commit-sha-1",
        solutionPath: "leetcode/swift/0001_two_sum.swift"
      },
      "2026-01-01T00:00:00.000Z"
    );
    await storage.markSyncDeduplicationKeyProcessed(
      syncDeduplicationKey,
      {
        commitSha: "commit-sha-1",
        solutionPath: "leetcode/swift/0001_two_sum.swift"
      },
      "2026-01-01T00:00:01.000Z"
    );

    expect(
      await storage.hasProcessedSyncDeduplicationKey(syncDeduplicationKey)
    ).toBe(true);
    await expect(
      storage.pruneProcessedSyncDeduplicationKeys("2026-01-01T00:00:02.000Z")
    ).resolves.toMatchObject({ entries: [expect.anything()] });
  });

  it("drops processed Sync Deduplication Keys past their TTL", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());
    const processedAt = "2026-01-01T00:00:00.000Z";
    const syncDeduplicationKey = makeSyncDeduplicationKey("source-1");

    await storage.markSyncDeduplicationKeyProcessed(
      syncDeduplicationKey,
      {
        commitSha: "commit-sha-1",
        solutionPath: "leetcode/swift/0001_two_sum.swift"
      },
      processedAt
    );

    await storage.pruneProcessedSyncDeduplicationKeys(
      addMs(processedAt, PROCESSED_SYNC_DEDUPLICATION_KEY_TTL_MS - 1)
    );
    expect(await storage.hasProcessedSyncDeduplicationKey(syncDeduplicationKey)).toBe(true);

    await storage.pruneProcessedSyncDeduplicationKeys(
      addMs(processedAt, PROCESSED_SYNC_DEDUPLICATION_KEY_TTL_MS)
    );
    expect(await storage.hasProcessedSyncDeduplicationKey(syncDeduplicationKey)).toBe(false);
  });

  it("keeps only the newest processed Sync Deduplication Keys at the limit", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());
    const processedAt = "2026-01-01T00:00:00.000Z";

    for (let index = 0; index < PROCESSED_SYNC_DEDUPLICATION_KEY_LIMIT + 5; index += 1) {
      await storage.markSyncDeduplicationKeyProcessed(
        makeSyncDeduplicationKey(`source-${index}`),
        {
          commitSha: `commit-sha-${index}`,
          solutionPath: "leetcode/swift/0001_two_sum.swift"
        },
        addMs(processedAt, index * 1000)
      );
    }

    expect(await storage.hasProcessedSyncDeduplicationKey(makeSyncDeduplicationKey("source-0"))).toBe(
      false
    );
    expect(
      await storage.hasProcessedSyncDeduplicationKey(
        makeSyncDeduplicationKey(`source-${PROCESSED_SYNC_DEDUPLICATION_KEY_LIMIT + 4}`)
      )
    ).toBe(true);
  });

  /** 상한을 넘긴 상태가 이미 저장돼 있는 경우다. 기록 경로가 매번 상한을 적용하므로
   * 저장된 값을 직접 심지 않으면 이 경로를 지나갈 수 없다. */
  it("caps an already oversized processed Sync Deduplication Key list on prune", async () => {
    const processedAt = "2026-01-01T00:00:00.000Z";
    const area = createMemoryStorageArea({
      [STORAGE_KEYS.processedSyncDeduplicationKeys]: {
        version: STORAGE_SCHEMA_VERSION,
        entries: Array.from(
          { length: PROCESSED_SYNC_DEDUPLICATION_KEY_LIMIT + 5 },
          (_unused, index) => ({
            syncDeduplicationKey: makeSyncDeduplicationKey(`source-${index}`),
            processedAt: addMs(processedAt, index * 1000),
            commitSha: `commit-sha-${index}`,
            solutionPath: "leetcode/swift/0001_two_sum.swift"
          })
        )
      }
    });
    const storage = createExtensionStorage(area);

    const state = await storage.pruneProcessedSyncDeduplicationKeys(processedAt);

    expect(state.entries).toHaveLength(PROCESSED_SYNC_DEDUPLICATION_KEY_LIMIT);
    expect(await storage.hasProcessedSyncDeduplicationKey(makeSyncDeduplicationKey("source-0"))).toBe(
      false
    );
  });

  /** commit은 성공했는데 중복 방지 기록만 사라지는 상태를 만들지 않는다. 시계가 뒤로
   * 움직이면 정렬만으로는 방금 기록한 항목이 잘려나간다. */
  it("keeps the newly processed Sync Deduplication Key even when the clock moves backwards", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());
    const processedAt = "2026-01-01T00:00:00.000Z";

    for (let index = 0; index < PROCESSED_SYNC_DEDUPLICATION_KEY_LIMIT; index += 1) {
      await storage.markSyncDeduplicationKeyProcessed(
        makeSyncDeduplicationKey(`source-${index}`),
        {
          commitSha: `commit-sha-${index}`,
          solutionPath: "leetcode/swift/0001_two_sum.swift"
        },
        addMs(processedAt, index * 1000)
      );
    }

    const rewound = makeSyncDeduplicationKey("source-rewound");
    await storage.markSyncDeduplicationKeyProcessed(
      rewound,
      {
        commitSha: "commit-sha-rewound",
        solutionPath: "leetcode/swift/0001_two_sum.swift"
      },
      addMs(processedAt, -60 * 1000)
    );

    expect(await storage.hasProcessedSyncDeduplicationKey(rewound)).toBe(true);
  });

  it("migrates legacy processed identities before duplicate checks", async () => {
    const area = createMemoryStorageArea({
      [LEGACY_STORAGE_KEYS.processedSubmissions]: {
        version: 1,
        entries: [
          {
            identity: {
              submissionId: "submission-1",
              titleSlug: "two-sum",
              language: "swift"
            },
            processedAt: "2026-01-01T00:00:00.000Z",
            commitSha: "commit-sha-1",
            solutionPath: "leetcode/swift/0001_two_sum.swift"
          }
        ]
      }
    });
    const storage = createExtensionStorage(area);

    expect(
      await storage.hasProcessedSyncDeduplicationKey(
        makeSyncDeduplicationKey("submission-1")
      )
    ).toBe(true);
    await expect(
      storage.pruneProcessedSyncDeduplicationKeys("2026-01-01T00:00:01.000Z")
    ).resolves.toMatchObject({
      entries: [
        {
          syncDeduplicationKey: makeSyncDeduplicationKey("submission-1"),
          processedAt: "2026-01-01T00:00:00.000Z",
          commitSha: "commit-sha-1",
          solutionPath: "leetcode/swift/0001_two_sum.swift"
        }
      ]
    });
  });

  it("keeps only the latest 20 sync history entries", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());

    for (let index = 0; index < SYNC_HISTORY_LIMIT + 5; index += 1) {
      await storage.appendSyncHistoryEntry(makeSyncHistoryEntry(index));
    }

    const history = await storage.listSyncHistoryEntries();

    expect(history).toHaveLength(SYNC_HISTORY_LIMIT);
    expect(history[0]?.id).toBe("record-24");
    expect(history.at(-1)?.id).toBe("record-5");
  });

  it("keeps only the latest 20 retry bundles", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());

    for (let index = 0; index < RETRY_BUNDLE_LIMIT + 5; index += 1) {
      const createdAt = addMs("2026-01-01T00:00:00.000Z", index * 1000);
      await storage.saveRetryBundle(makeRetryBundle(`retry-${index}`, createdAt));
    }

    const bundles = await storage.listRetryBundles();

    expect(bundles).toHaveLength(RETRY_BUNDLE_LIMIT);
    expect(bundles[0]?.id).toBe("retry-24");
    expect(bundles.at(-1)?.id).toBe("retry-5");
  });

  it("prunes retry bundles after the 7 day TTL", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());

    await storage.saveRetryBundle(
      makeRetryBundle("expired", "2026-01-01T00:00:00.000Z")
    );
    await storage.saveRetryBundle(
      makeRetryBundle("active", "2026-01-07T00:00:00.000Z")
    );

    const pruned = await storage.pruneRetryBundles("2026-01-09T00:00:00.000Z");

    expect(pruned.bundles.map((bundle) => bundle.id)).toEqual(["active"]);
  });

  it("removes every retry bundle that has the same Sync Deduplication Key", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());
    const createdAt = "2026-01-01T00:00:00.000Z";

    await storage.saveRetryBundle(makeRetryBundle("source-1", createdAt));
    await storage.saveRetryBundle({
      ...makeRetryBundle("source-1", createdAt),
      id: "retry-source-1-again"
    });
    await storage.saveRetryBundle(makeRetryBundle("source-2", createdAt));

    const next = await storage.removeRetryBundlesBySyncDeduplicationKey(
      makeSyncDeduplicationKey("source-1")
    );

    expect(next.bundles.map((bundle) => bundle.id)).toEqual(["source-2"]);
    expect((await storage.listRetryBundles()).map((bundle) => bundle.id)).toEqual(["source-2"]);
  });

  it("caps retry bundle expiry to 7 days from creation", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());

    await storage.saveRetryBundle({
      ...makeRetryBundle("long-expiry", "2026-01-01T00:00:00.000Z"),
      expiresAt: "2026-02-01T00:00:00.000Z"
    });

    const bundle = await storage.getRetryBundle("long-expiry");

    expect(bundle?.expiresAt).toBe(
      addMs("2026-01-01T00:00:00.000Z", RETRY_BUNDLE_TTL_MS)
    );
  });

  it("acquires and releases Sync Deduplication Key locks", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());
    const syncDeduplicationKey = makeSyncDeduplicationKey("source-1");

    await expect(
      storage.acquireSyncDeduplicationKeyLock(syncDeduplicationKey, "2026-01-01T00:00:00.000Z")
    ).resolves.toBe(true);
    await expect(
      storage.acquireSyncDeduplicationKeyLock(syncDeduplicationKey, "2026-01-01T00:00:01.000Z")
    ).resolves.toBe(false);

    const released = await storage.releaseSyncDeduplicationKeyLock(syncDeduplicationKey);

    expect(released.locks).toHaveLength(0);
    await expect(
      storage.acquireSyncDeduplicationKeyLock(syncDeduplicationKey, "2026-01-01T00:00:02.000Z")
    ).resolves.toBe(true);
  });

  it("cleans up stale Sync Deduplication Key locks before acquiring a new lock", async () => {
    const area = createMemoryStorageArea();
    const storage = createExtensionStorage(area);
    const syncDeduplicationKey = makeSyncDeduplicationKey("source-1");
    const lockedAt = "2026-01-01T00:00:00.000Z";

    await storage.acquireSyncDeduplicationKeyLock(syncDeduplicationKey, lockedAt);

    await expect(
      storage.acquireSyncDeduplicationKeyLock(
        syncDeduplicationKey,
        addMs(lockedAt, SYNC_DEDUPLICATION_KEY_LOCK_TTL_MS + 1)
      )
    ).resolves.toBe(true);

    const state = area.dump()[STORAGE_KEYS.syncDeduplicationKeyLocks] as SyncDeduplicationKeyLocksState;
    expect(state.locks).toHaveLength(1);
    expect(state.locks[0]?.lockedAt).toBe(addMs(lockedAt, SYNC_DEDUPLICATION_KEY_LOCK_TTL_MS + 1));
  });

  it("keeps both Sync History entries appended at the same time", async () => {
    const storage = createExtensionStorage(createSlowMemoryStorageArea());

    await Promise.all([
      storage.appendSyncHistoryEntry(makeSyncHistoryEntry(1)),
      storage.appendSyncHistoryEntry(makeSyncHistoryEntry(2))
    ]);

    const entries = await storage.listSyncHistoryEntries();
    expect(entries.map((entry) => entry.id).sort()).toEqual(["record-1", "record-2"]);
  });

  it("grants a Sync Deduplication Key lock to only one concurrent caller", async () => {
    const storage = createExtensionStorage(createSlowMemoryStorageArea());
    const syncDeduplicationKey = makeSyncDeduplicationKey("source-concurrent");
    const now = "2026-01-01T00:00:00.000Z";

    const results = await Promise.all([
      storage.acquireSyncDeduplicationKeyLock(syncDeduplicationKey, now),
      storage.acquireSyncDeduplicationKeyLock(syncDeduplicationKey, now)
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("keeps both Retry Bundles saved at the same time", async () => {
    const storage = createExtensionStorage(createSlowMemoryStorageArea());
    const createdAt = "2026-01-01T00:00:00.000Z";

    await Promise.all([
      storage.saveRetryBundle(makeRetryBundle("retry-1", createdAt), createdAt),
      storage.saveRetryBundle(makeRetryBundle("retry-2", createdAt), createdAt)
    ]);

    const bundles = await storage.listRetryBundles();
    expect(bundles.map((bundle) => bundle.id).sort()).toEqual(["retry-1", "retry-2"]);
  });

  it("does not serialize different storage keys against each other", async () => {
    const area = createSlowMemoryStorageArea();
    const storage = createExtensionStorage(area);

    await Promise.all([
      storage.appendSyncHistoryEntry(makeSyncHistoryEntry(1)),
      storage.saveRetryBundle(
        makeRetryBundle("retry-1", "2026-01-01T00:00:00.000Z"),
        "2026-01-01T00:00:00.000Z"
      )
    ]);

    expect(await storage.listSyncHistoryEntries()).toHaveLength(1);
    expect(await storage.listRetryBundles()).toHaveLength(1);
  });

  it("lets the last GitHub auth write win even when set is slower than remove", async () => {
    // set이 remove보다 느린 area. 직렬화가 없으면 나중에 부른 clear가 먼저
    // 끝나고 앞선 save가 뒤늦게 착지해 로그아웃이 되돌려진다.
    const area = createMemoryStorageArea();
    const skewedArea: MemoryStorageArea = {
      ...area,
      async set(items) {
        await yieldTurns(3);
        return area.set(items);
      },
      async remove(keys) {
        await yieldTurns(1);
        return area.remove(keys);
      }
    };
    const storage = createExtensionStorage(skewedArea);

    await Promise.all([
      storage.saveGitHubAuth(makeGitHubAuthSession()),
      storage.clearGitHubAuth()
    ]);

    expect(await storage.getGitHubAuth()).toBeNull();
  });

  it("does not let a legacy settings migration write overwrite a concurrent save", async () => {
    // legacy settings가 남아 있으면 getSettings가 migration write를 한다.
    // 그 write가 queue 밖에 있으면 나중 save를 덮어 사용자 변경이 사라진다.
    const area = createMemoryStorageArea({
      [STORAGE_KEYS.settings]: {
        ...DEFAULT_SETTINGS_STATE,
        version: 4,
        githubPat: "legacy-secret-that-must-be-removed"
      }
    });
    // 첫 write(= getSettings의 migration write)만 느리다. 직렬화가 없으면 이
    // write가 뒤늦게 착지해 그 사이 저장된 사용자 변경을 되돌린다.
    let pendingSlowSet = true;
    const skewedArea: MemoryStorageArea = {
      ...area,
      async set(items) {
        if (pendingSlowSet) {
          pendingSlowSet = false;
          await yieldTurns(5);
        }

        return area.set(items);
      }
    };
    const storage = createExtensionStorage(skewedArea);

    await Promise.all([
      storage.getSettings(),
      storage.saveSettings({ autoSyncEnabled: true }, "2026-01-01T00:00:00.000Z")
    ]);

    await expect(storage.getSettings()).resolves.toMatchObject({
      autoSyncEnabled: true
    });
  });

  it("replaces the GitHub auth session only while the refresh token is unchanged", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());
    const session = makeGitHubAuthSession();
    await storage.saveGitHubAuth(session);

    const rotated = {
      ...session,
      accessToken: "next-access-token",
      refreshToken: "next-refresh-token",
      updatedAt: "2026-01-01T01:00:00.000Z"
    };

    await expect(
      storage.replaceGitHubAuthIfUnchanged(session.refreshToken, rotated)
    ).resolves.toMatchObject({ refreshToken: "next-refresh-token" });

    // 이미 rotate된 뒤에는 같은 요청이 다시 통과하면 안 된다.
    await expect(
      storage.replaceGitHubAuthIfUnchanged(session.refreshToken, rotated)
    ).resolves.toBeNull();
  });

  it("does not restore a cleared GitHub auth session", async () => {
    const storage = createExtensionStorage(createMemoryStorageArea());
    const session = makeGitHubAuthSession();
    await storage.saveGitHubAuth(session);
    await storage.clearGitHubAuth();

    await expect(
      storage.replaceGitHubAuthIfUnchanged(session.refreshToken, {
        ...session,
        accessToken: "next-access-token",
        refreshToken: "next-refresh-token"
      })
    ).resolves.toBeNull();
    await expect(storage.getGitHubAuth()).resolves.toBeNull();
  });

  it("keeps serving later writes after one of them throws", async () => {
    const area = createSlowMemoryStorageArea();
    let failNextSet = true;
    const failingArea: MemoryStorageArea = {
      ...area,
      async set(items) {
        if (failNextSet) {
          failNextSet = false;
          throw new Error("storage set failed");
        }

        return area.set(items);
      }
    };
    const storage = createExtensionStorage(failingArea);

    const [first, second] = await Promise.allSettled([
      storage.appendSyncHistoryEntry(makeSyncHistoryEntry(1)),
      storage.appendSyncHistoryEntry(makeSyncHistoryEntry(2))
    ]);

    expect(first?.status).toBe("rejected");
    expect(second?.status).toBe("fulfilled");
    expect(await storage.listSyncHistoryEntries()).toHaveLength(1);
  });
});

interface MemoryStorageArea extends StorageAreaAdapter {
  dump(): Record<string, unknown>;
}

function yieldTurns(count: number): Promise<void> {
  return Array.from({ length: count }).reduce<Promise<void>>(
    (chain) =>
      chain.then(
        () =>
          new Promise((resolve) => {
            setTimeout(resolve, 0);
          })
      ),
    Promise.resolve()
  );
}

function makeGitHubAuthSession(): GitHubAuthSession {
  return {
    version: STORAGE_SCHEMA_VERSION,
    accessToken: "access-token-value",
    accessTokenExpiresAt: "2026-01-01T08:00:00.000Z",
    refreshToken: "refresh-token-value",
    refreshTokenExpiresAt: "2026-06-01T00:00:00.000Z",
    tokenType: "bearer",
    account: {
      id: 1,
      login: "octo",
      avatarUrl: null
    },
    updatedAt: "2026-01-01T00:00:00.000Z"
  };
}

/** 모든 호출 사이에 실제 turn을 끼워 read-modify-write 구간이 겹치게 만든다.
 * 직렬화가 없으면 나중 write가 앞선 write를 덮는다. */
function createSlowMemoryStorageArea(
  seed: Record<string, unknown> = {}
): MemoryStorageArea {
  const area = createMemoryStorageArea(seed);
  const yieldTurn = (): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

  return {
    async get(keys) {
      await yieldTurn();
      return area.get(keys);
    },
    async set(items) {
      await yieldTurn();
      return area.set(items);
    },
    async remove(keys) {
      await yieldTurn();
      return area.remove(keys);
    },
    dump: area.dump
  };
}

function createMemoryStorageArea(seed: Record<string, unknown> = {}): MemoryStorageArea {
  let data = cloneRecord(seed);

  return {
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (keys === null || keys === undefined) {
        return cloneRecord(data);
      }

      if (typeof keys === "string") {
        return { [keys]: cloneValue(data[keys]) };
      }

      if (Array.isArray(keys)) {
        return Object.fromEntries(keys.map((key) => [key, cloneValue(data[key])]));
      }

      return {
        ...cloneRecord(keys),
        ...Object.fromEntries(
          Object.keys(keys)
            .filter((key) => key in data)
            .map((key) => [key, cloneValue(data[key])])
        )
      };
    },
    async set(items: Record<string, unknown>) {
      data = {
        ...data,
        ...cloneRecord(items)
      };
    },
    async remove(keys: string | string[]) {
      const keysToRemove = Array.isArray(keys) ? keys : [keys];

      for (const key of keysToRemove) {
        delete data[key];
      }
    },
    dump() {
      return cloneRecord(data);
    }
  };
}

const repository: SyncRepository = {
  owner: "octo",
  name: "algorithms",
  fullName: "octo/algorithms",
  defaultBranch: "main",
  private: true,
  htmlUrl: "https://github.com/octo/algorithms"
};

const branch: SyncBranch = {
  name: "main",
  sha: "base-sha",
  protected: false
};

const problem: ProblemMetadata = {
  problemId: "1",
  frontendId: "1",
  title: "Two Sum",
  titleSlug: "two-sum",
  difficulty: "Easy",
  url: "https://leetcode.com/problems/two-sum/"
};

function makeSyncDeduplicationKey(acceptedSourceId: string): SyncDeduplicationKey {
  return {
    codingPlatform: "leetcode",
    acceptedSourceId,
    titleSlug: "two-sum",
    language: "swift"
  };
}

function makeSyncHistoryEntry(index: number): SyncHistoryEntry {
  const createdAt = addMs("2026-01-01T00:00:00.000Z", index * 1000);

  return {
    id: `record-${index}`,
    codingPlatform: "leetcode",
    status: "synced",
    titleSlug: "two-sum",
    problemTitle: "Two Sum",
    problemFrontendId: "1",
    language: "Swift",
    supportedLanguage: "swift",
    syncDeduplicationKey: makeSyncDeduplicationKey(`source-${index}`),
    syncRepository: repository,
    syncBranchName: "main",
    solutionPath: "leetcode/swift/0001_two_sum.swift",
    commitSha: `commit-sha-${index}`,
    commitUrl: `https://github.com/octo/algorithms/commit/commit-sha-${index}`,
    fileUrl: "https://github.com/octo/algorithms/blob/main/leetcode/swift/0001_two_sum.swift",
    error: null,
    retryBundleId: null,
    createdAt,
    updatedAt: createdAt
  };
}

function makeRetryBundle(id: string, createdAt: string): RetryBundle {
  return {
    id,
    codingPlatform: "leetcode",
    syncDeduplicationKey: makeSyncDeduplicationKey(id),
    syncRepository: repository,
    syncBranch: branch,
    problem,
    submission: {
      acceptedSourceId: id,
      titleSlug: "two-sum",
      language: "Swift",
      code: "class Solution {}",
      acceptedAt: createdAt
    },
    solutionPath: "leetcode/swift/0001_two_sum.swift",
    solutionReadmePath: "leetcode/README.md",
    solutionCatalogPath: "leetcode/.leetcode-sync/index.json",
    commitMessage: "solve: leetcode 0001 two sum in swift",
    attempts: 0,
    createdAt,
    expiresAt: addMs(createdAt, RETRY_BUNDLE_TTL_MS),
    lastError: null
  };
}

function addMs(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}

function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  return cloneValue(value) as Record<string, unknown>;
}

function cloneValue<T>(value: T): T {
  if (value === undefined) {
    return value;
  }

  return JSON.parse(JSON.stringify(value)) as T;
}

describe("restrictStorageToTrustedContexts", () => {
  it("restricts the storage area to trusted contexts", async () => {
    const calls: unknown[] = [];
    const errors: unknown[] = [];

    const restricted = await restrictStorageToTrustedContexts(
      {
        setAccessLevel: async (options) => {
          calls.push(options);
        }
      },
      (message, error) => errors.push([message, error])
    );

    expect(restricted).toBe(true);
    expect(calls).toEqual([{ accessLevel: "TRUSTED_CONTEXTS" }]);
    expect(errors).toEqual([]);
  });

  it("reports a rejected access level change without throwing", async () => {
    const errors: unknown[] = [];

    const restricted = await restrictStorageToTrustedContexts(
      {
        setAccessLevel: async () => {
          throw new Error("Access level change failed.");
        }
      },
      (message, error) => errors.push([message, error])
    );

    expect(restricted).toBe(false);
    expect(errors).toHaveLength(1);
  });

  it("reports a browser without setAccessLevel without throwing", async () => {
    const errors: unknown[] = [];

    const restricted = await restrictStorageToTrustedContexts({}, (message, error) =>
      errors.push([message, error])
    );

    expect(restricted).toBe(false);
    expect(errors).toHaveLength(1);
  });
});
