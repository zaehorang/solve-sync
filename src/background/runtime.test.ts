import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../shared/githubAppConfig", () => ({
  GITHUB_APP_CLIENT_ID: "",
  getGitHubAppInstallationUrl: () => null
}));

import { createExtensionStorage, type StorageAreaAdapter } from "./storage";
import { registerBackgroundRuntime } from "./runtime";
import {
  createGitHubAuthManager,
  createPendingGitHubAuthStorage
} from "./auth";
import type { SyncOrchestrator } from "./sync";
import type { RetryBundle, SyncHistoryEntry } from "../shared/types";
import { STORAGE_SCHEMA_VERSION } from "../shared/storageSchema";

describe("background runtime", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("registers a top-level listener and returns public settings", async () => {
    const chromeMock = installChromeRuntimeMock();
    const storage = createExtensionStorage(createMemoryStorageArea());
    const orchestrator = makeOrchestrator();

    registerBackgroundRuntime({
      storage,
      orchestrator,
      githubClientFactory: () => {
        throw new Error("GitHub client should not be created.");
      }
    });

    const response = await dispatchMessage(chromeMock.listener, {
      type: "settings:read"
    });

    expect(response).toMatchObject({
      ok: true,
      data: {
        isGithubConnected: false,
        githubAccount: null
      }
    });
  });

  it("rejects default Device Flow before a request when the client ID is missing", async () => {
    const chromeMock = installChromeRuntimeMock();
    const storage = createExtensionStorage(createMemoryStorageArea());
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    registerBackgroundRuntime({
      storage,
      orchestrator: makeOrchestrator(),
      githubClientFactory: () => {
        throw new Error("GitHub client should not be created.");
      }
    });

    const response = await dispatchMessage(chromeMock.listener, {
      type: "github:auth:start"
    });

    expect(response).toMatchObject({
      ok: false,
      error: {
        code: "github_app_not_configured",
        retryable: false
      }
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects installation before opening a tab when the App slug is missing", async () => {
    const chromeMock = installChromeRuntimeMock();

    registerBackgroundRuntime({
      storage: createExtensionStorage(createMemoryStorageArea()),
      orchestrator: makeOrchestrator(),
      githubClientFactory: () => {
        throw new Error("GitHub client should not be created.");
      }
    });

    const response = await dispatchMessage(chromeMock.listener, {
      type: "github:installation:open"
    });

    expect(response).toMatchObject({
      ok: false,
      error: {
        code: "github_app_not_configured",
        retryable: false
      }
    });
    expect(chromeMock.tabsCreate).not.toHaveBeenCalled();
  });

  it("keeps repository settings when GitHub is disconnected and reconnected", async () => {
    const chromeMock = installChromeRuntimeMock();
    const storage = createExtensionStorage(createMemoryStorageArea());
    const orchestrator = makeOrchestrator();
    const repository = {
      owner: "octo",
      name: "algorithms",
      fullName: "octo/algorithms",
      defaultBranch: "main",
      private: true,
      htmlUrl: "https://github.com/octo/algorithms"
    };
    const branch = {
      name: "main",
      sha: "branch-sha",
      protected: false
    };
    const authFetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          device_code: "device-code",
          user_code: "ABCD-1234",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          access_token: "new-access-token",
          expires_in: 28_800,
          refresh_token: "new-refresh-token",
          refresh_token_expires_in: 15_552_000,
          token_type: "bearer"
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 2,
          login: "octo-reconnected",
          avatar_url: null
        })
      );
    const authManager = createGitHubAuthManager({
      clientId: "client-id",
      storage,
      pendingStorage: createPendingGitHubAuthStorage(
        createMemoryStorageArea()
      ),
      fetchImpl: authFetch,
      now: () => new Date("2026-01-01T00:00:00.000Z")
    });

    await storage.saveSettings({
      syncRepository: repository,
      syncBranch: branch,
      autoSyncEnabled: true
    });
    await storage.saveGitHubAuth({
      version: STORAGE_SCHEMA_VERSION,
      accessToken: "old-access-token",
      accessTokenExpiresAt: "2026-01-01T08:00:00.000Z",
      refreshToken: "old-refresh-token",
      refreshTokenExpiresAt: "2026-07-01T00:00:00.000Z",
      tokenType: "bearer",
      account: {
        id: 1,
        login: "octo",
        avatarUrl: null
      },
      updatedAt: "2026-01-01T00:00:00.000Z"
    });

    registerBackgroundRuntime({
      storage,
      orchestrator,
      authManager,
      githubClientFactory: () => {
        throw new Error("GitHub client should not be created.");
      }
    });

    await dispatchMessage(chromeMock.listener, {
      type: "github:auth:disconnect"
    });
    expect(await dispatchMessage(chromeMock.listener, {
      type: "settings:read"
    })).toMatchObject({
      ok: true,
      data: {
        isGithubConnected: false,
        syncRepository: repository,
        syncBranch: branch
      }
    });

    await dispatchMessage(chromeMock.listener, {
      type: "github:auth:start"
    });
    await dispatchMessage(chromeMock.listener, {
      type: "github:auth:poll"
    });

    expect(await dispatchMessage(chromeMock.listener, {
      type: "settings:read"
    })).toMatchObject({
      ok: true,
      data: {
        isGithubConnected: true,
        githubAccount: {
          login: "octo-reconnected"
        },
        syncRepository: repository,
        syncBranch: branch
      }
    });
  });

  it("routes accepted detected and retry messages to the orchestrator", async () => {
    const chromeMock = installChromeRuntimeMock();
    const storage = createExtensionStorage(createMemoryStorageArea());
    const orchestrator = makeOrchestrator();

    registerBackgroundRuntime({
      storage,
      orchestrator,
      githubClientFactory: () => {
        throw new Error("GitHub client should not be created.");
      }
    });

    await dispatchMessage(
      chromeMock.listener,
      {
        type: "content:accepted_detected",
        payload: {
          codingPlatform: "leetcode",
          titleSlug: "two-sum",
          pageUrl: "https://leetcode.com/problems/two-sum/",
          detectedAt: "2026-01-01T00:00:00.000Z"
        }
      },
      contentScriptSender(123, "https://leetcode.com/problems/two-sum/")
    );
    await dispatchMessage(
      chromeMock.listener,
      {
        type: "content:accepted_detected",
        payload: {
          codingPlatform: "programmers",
          courseId: "30",
          lessonId: "120804",
          problemTitle: "두 수의 곱 구하기",
          language: "Swift",
          code: "func solution() -> Int { 1 }",
          pageUrl: "https://school.programmers.co.kr/learn/courses/30/lessons/120804",
          detectedAt: "2026-01-01T00:00:00.000Z"
        }
      },
      contentScriptSender(456, "https://school.programmers.co.kr/learn/courses/30/lessons/120804")
    );
    await dispatchMessage(chromeMock.listener, {
      type: "sync:retry",
      payload: {
        retryBundleId: "retry-1"
      }
    });

    expect(orchestrator.handleAcceptedDetected).toHaveBeenCalledWith(
      expect.objectContaining({
        titleSlug: "two-sum"
      }),
      {
        tabId: 123
      }
    );
    expect(orchestrator.handleAcceptedDetected).toHaveBeenCalledWith(
      expect.objectContaining({
        codingPlatform: "programmers",
        lessonId: "120804"
      }),
      {
        tabId: 456
      }
    );
    expect(orchestrator.handleRetry).toHaveBeenCalledWith("retry-1");
  });

  it("routes repository cleanup and returns committed and no-change results", async () => {
    const chromeMock = installChromeRuntimeMock();
    const storage = createExtensionStorage(createMemoryStorageArea());
    const orchestrator = makeOrchestrator();
    const repository = {
      owner: "octo",
      name: "algorithms",
      fullName: "octo/algorithms",
      defaultBranch: "main",
      private: true,
      htmlUrl: "https://github.com/octo/algorithms"
    };
    const branch = { name: "solutions", sha: "branch-sha", protected: false };
    vi.mocked(orchestrator.cleanupRepository)
      .mockResolvedValueOnce({
        kind: "committed",
        commitSha: "cleanup-sha",
        commitUrl: "https://github.com/octo/algorithms/commit/cleanup-sha",
        paths: ["leetcode/README.md"]
      })
      .mockResolvedValueOnce({ kind: "no_changes" });
    registerBackgroundRuntime({ storage, orchestrator });

    const committed = await dispatchMessage(chromeMock.listener, {
      type: "repository:cleanup",
      payload: { repository, branch }
    });
    const noChanges = await dispatchMessage(chromeMock.listener, {
      type: "repository:cleanup",
      payload: { repository, branch }
    });

    expect(orchestrator.cleanupRepository).toHaveBeenCalledWith(repository, branch);
    expect(committed).toMatchObject({ ok: true, data: { kind: "committed" } });
    expect(noChanges).toEqual({ ok: true, data: { kind: "no_changes" } });
  });

  it("normalizes repository cleanup failures at the runtime boundary", async () => {
    const chromeMock = installChromeRuntimeMock();
    const orchestrator = makeOrchestrator();
    vi.mocked(orchestrator.cleanupRepository).mockRejectedValue(
      new Error("cleanup failed")
    );
    registerBackgroundRuntime({
      storage: createExtensionStorage(createMemoryStorageArea()),
      orchestrator
    });

    const response = await dispatchMessage(chromeMock.listener, {
      type: "repository:cleanup",
      payload: {
        repository: {
          owner: "octo",
          name: "algorithms",
          fullName: "octo/algorithms",
          defaultBranch: "main",
          private: true,
          htmlUrl: "https://github.com/octo/algorithms"
        },
        branch: { name: "main", sha: "branch-sha", protected: false }
      }
    });

    expect(response).toMatchObject({
      ok: false,
      error: { code: "github_commit_failed", retryable: true }
    });
  });

  it("routes content toast retry actions through the existing toast action flow", async () => {
    const chromeMock = installChromeRuntimeMock();
    const storage = createExtensionStorage(createMemoryStorageArea());
    const orchestrator = makeOrchestrator();
    await storage.appendSyncHistoryEntry(makeSyncHistoryEntry({ retryBundleId: "retry-1" }));

    registerBackgroundRuntime({
      storage,
      orchestrator,
      githubClientFactory: () => {
        throw new Error("GitHub client should not be created.");
      }
    });

    await dispatchMessage(
      chromeMock.listener,
      {
        type: "content:toast_action",
        payload: {
          action: "retry",
          syncHistoryEntryId: null,
          retryBundleId: "retry-1"
        }
      },
      contentScriptSender(789, "https://leetcode.com/problems/two-sum/")
    );

    expect(orchestrator.handleRetry).toHaveBeenCalledWith("retry-1", {
      tabId: 789
    });
  });

  it("does not retry a toast failure without a retry bundle", async () => {
    const chromeMock = installChromeRuntimeMock();
    const storage = createExtensionStorage(createMemoryStorageArea());
    const orchestrator = makeOrchestrator();
    await storage.appendSyncHistoryEntry(makeSyncHistoryEntry({ retryBundleId: null }));

    registerBackgroundRuntime({
      storage,
      orchestrator,
      githubClientFactory: () => {
        throw new Error("GitHub client should not be created.");
      }
    });

    const response = await dispatchMessage(
      chromeMock.listener,
      {
        type: "content:toast_action",
        payload: {
          action: "retry",
          syncHistoryEntryId: "record-1",
          retryBundleId: null
        }
      },
      contentScriptSender(789, "https://leetcode.com/problems/two-sum/")
    );

    // sender 거부로 통과하지 않도록 응답이 성공인지 함께 본다.
    expect(response).toMatchObject({ ok: true, data: null });
    expect(orchestrator.handleRetry).not.toHaveBeenCalled();
  });

  it("returns retry bundle summaries without exposing stored solution code", async () => {
    const chromeMock = installChromeRuntimeMock();
    const storage = createExtensionStorage(createMemoryStorageArea());
    const orchestrator = makeOrchestrator();
    await storage.saveRetryBundle(makeRetryBundle("retry-1"));

    registerBackgroundRuntime({
      storage,
      orchestrator,
      githubClientFactory: () => {
        throw new Error("GitHub client should not be created.");
      }
    });

    const response = await dispatchMessage(chromeMock.listener, {
      type: "retry-bundles:read"
    });

    expect(response).toMatchObject({
      ok: true,
      data: [
        {
          id: "retry-1",
          attempts: 0,
          expiresAt: "2099-01-08T00:00:00.000Z"
        }
      ]
    });
    expect(JSON.stringify(response)).not.toContain("class Solution");
  });

  it("normalizes legacy retry and read aliases at ingress", async () => {
    const chromeMock = installChromeRuntimeMock();
    const storage = createExtensionStorage(createMemoryStorageArea());
    const orchestrator = makeOrchestrator();
    await storage.saveRetryBundle(makeRetryBundle("retry-1"));

    registerBackgroundRuntime({
      storage,
      orchestrator,
      githubClientFactory: () => {
        throw new Error("GitHub client should not be created.");
      }
    });

    const retryResponse = await dispatchMessage(chromeMock.listener, {
      type: "sync:retry",
      payload: {
        retryPayloadId: "retry-1"
      }
    });
    const retryBundlesResponse = await dispatchMessage(chromeMock.listener, {
      type: "retry-payloads:read"
    });

    expect(retryResponse).toMatchObject({
      ok: true
    });
    expect(orchestrator.handleRetry).toHaveBeenCalledWith("retry-1");
    expect(retryBundlesResponse).toMatchObject({
      ok: true,
      data: [
        {
          id: "retry-1"
        }
      ]
    });
  });
});

describe("background runtime sender check", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function registerWithSpies() {
    const chromeMock = installChromeRuntimeMock();
    const storage = createExtensionStorage(createMemoryStorageArea());
    const orchestrator = makeOrchestrator();

    registerBackgroundRuntime({
      storage,
      orchestrator,
      githubClientFactory: () => {
        throw new Error("GitHub client should not be created.");
      }
    });

    return { chromeMock, storage, orchestrator };
  }

  const LEETCODE_ACCEPTED = {
    type: "content:accepted_detected",
    payload: {
      codingPlatform: "leetcode",
      titleSlug: "two-sum",
      pageUrl: "https://leetcode.com/problems/two-sum/",
      detectedAt: "2026-01-01T00:00:00.000Z"
    }
  };

  it("rejects a settings write from a content script without saving", async () => {
    const { chromeMock, storage } = registerWithSpies();

    const response = await dispatchMessage(
      chromeMock.listener,
      {
        type: "settings:write",
        payload: { update: { autoSyncEnabled: true } }
      },
      contentScriptSender(7, "https://leetcode.com/problems/two-sum/")
    );

    expect(response).toMatchObject({
      ok: false,
      error: { code: "runtime_sender_rejected", retryable: false }
    });
    expect((await storage.getSettings()).autoSyncEnabled).toBe(false);
  });

  it("rejects GitHub write operations from a content script before creating a client", async () => {
    const { chromeMock, orchestrator } = registerWithSpies();
    const sender = contentScriptSender(7, "https://leetcode.com/problems/two-sum/");

    for (const message of [
      { type: "github:auth:start" },
      { type: "github:auth:disconnect" },
      {
        type: "github:branch:create",
        payload: {
          repository: { owner: "octo", name: "algorithms", fullName: "octo/algorithms" },
          branchName: "solve-sync"
        }
      },
      {
        type: "repository:cleanup",
        payload: {
          repository: { owner: "octo", name: "algorithms", fullName: "octo/algorithms" },
          branch: { name: "main", sha: "sha", protected: false }
        }
      },
      { type: "sync:retry", payload: { retryBundleId: "retry-1" } }
    ]) {
      expect(await dispatchMessage(chromeMock.listener, message, sender)).toMatchObject({
        ok: false,
        error: { code: "runtime_sender_rejected" }
      });
    }

    expect(orchestrator.cleanupRepository).not.toHaveBeenCalled();
    expect(orchestrator.handleRetry).not.toHaveBeenCalled();
  });

  it("rejects an Accepted event that does not come from a content script", async () => {
    const { chromeMock, orchestrator } = registerWithSpies();

    const fromOptions = await dispatchMessage(chromeMock.listener, LEETCODE_ACCEPTED);
    const fromPopup = await dispatchMessage(chromeMock.listener, LEETCODE_ACCEPTED, {
      id: EXTENSION_ID,
      url: `chrome-extension://${EXTENSION_ID}/popup/index.html`
    });

    for (const response of [fromOptions, fromPopup]) {
      expect(response).toMatchObject({
        ok: false,
        error: { code: "runtime_sender_rejected" }
      });
    }
    expect(orchestrator.handleAcceptedDetected).not.toHaveBeenCalled();
  });

  it("rejects a sender that is not this extension", async () => {
    const { chromeMock, orchestrator } = registerWithSpies();

    const response = await dispatchMessage(chromeMock.listener, LEETCODE_ACCEPTED, {
      ...contentScriptSender(7, "https://leetcode.com/problems/two-sum/"),
      id: "ponmlkjihgfedcbaponmlkjihgfedcba"
    });
    const withoutId = await dispatchMessage(chromeMock.listener, { type: "settings:read" }, {});

    expect(response).toMatchObject({
      ok: false,
      error: { code: "runtime_sender_rejected" }
    });
    expect(withoutId).toMatchObject({
      ok: false,
      error: { code: "runtime_sender_rejected" }
    });
    expect(orchestrator.handleAcceptedDetected).not.toHaveBeenCalled();
  });

  it("rejects outbound background messages sent back to the background", async () => {
    const { chromeMock } = registerWithSpies();

    const response = await dispatchMessage(chromeMock.listener, {
      type: "sync:status",
      payload: { status: "syncing", syncHistoryEntry: null, error: null }
    });

    expect(response).toMatchObject({
      ok: false,
      error: { code: "runtime_sender_rejected" }
    });
  });

  it("keeps settings readable from content scripts for the toast locale", async () => {
    const { chromeMock } = registerWithSpies();

    const response = await dispatchMessage(
      chromeMock.listener,
      { type: "settings:read" },
      contentScriptSender(7, "https://swexpertacademy.com/main/solvingProblem/solvingProblem.do")
    );

    expect(response).toMatchObject({ ok: true });
  });

  it("does not echo the payload into the rejection message", async () => {
    const { chromeMock } = registerWithSpies();

    const response = (await dispatchMessage(chromeMock.listener, {
      type: "content:accepted_detected",
      payload: {
        codingPlatform: "programmers",
        courseId: "30",
        lessonId: "1",
        problemTitle: "t",
        language: "Swift",
        code: "let secretSolutionCode = 1",
        pageUrl: "https://school.programmers.co.kr/learn/courses/30/lessons/1",
        detectedAt: "2026-01-01T00:00:00.000Z"
      }
    })) as { error: { debugMessage: string | null; userMessage: string } };

    expect(JSON.stringify(response)).not.toContain("secretSolutionCode");
    expect(response.error.debugMessage).toContain("content:accepted_detected");
  });
});

interface ChromeRuntimeMock {
  listener: MessageListener;
  tabsCreate: ReturnType<typeof vi.fn>;
}

type MessageListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void
) => boolean | void;

function installChromeRuntimeMock(): ChromeRuntimeMock {
  let listener: MessageListener | null = null;
  const tabsCreate = vi.fn();
  const chromeMock = {
    runtime: {
      onMessage: {
        addListener: vi.fn((callback: MessageListener) => {
          listener = callback;
        })
      },
      id: EXTENSION_ID,
      sendMessage: vi.fn(),
      openOptionsPage: vi.fn(),
      lastError: undefined
    },
    tabs: {
      sendMessage: vi.fn(),
      create: tabsCreate
    },
    storage: {
      session: createMemoryStorageArea()
    }
  };

  vi.stubGlobal("chrome", chromeMock);

  return {
    tabsCreate,
    get listener() {
      if (listener === null) {
        throw new Error("Runtime listener was not registered.");
      }

      return listener;
    }
  };
}

function makeOrchestrator(): SyncOrchestrator {
  const duplicateOutcome = {
    kind: "duplicate_in_flight" as const,
    syncDeduplicationKey: {
      codingPlatform: "leetcode" as const,
      acceptedSourceId: "123456789",
      titleSlug: "two-sum",
      language: "swift" as const
    }
  };

  return {
    handleAcceptedDetected: vi.fn(async () => duplicateOutcome),
    handleRetry: vi.fn(async () => duplicateOutcome),
    cleanupRepository: vi.fn(async () => ({ kind: "no_changes" as const }))
  };
}

function makeRetryBundle(id: string): RetryBundle {
  return {
    id,
    codingPlatform: "leetcode",
    syncDeduplicationKey: {
      codingPlatform: "leetcode",
      acceptedSourceId: "123456789",
      titleSlug: "two-sum",
      language: "swift"
    },
    syncRepository: {
      owner: "octo",
      name: "algorithms",
      fullName: "octo/algorithms",
      defaultBranch: "main",
      private: true,
      htmlUrl: "https://github.com/octo/algorithms"
    },
    syncBranch: {
      name: "main",
      sha: "branch-sha",
      protected: false
    },
    problem: {
      problemId: "1",
      frontendId: "1",
      title: "Two Sum",
      titleSlug: "two-sum",
      difficulty: "Easy",
      url: "https://leetcode.com/problems/two-sum/"
    },
    submission: {
      acceptedSourceId: "123456789",
      titleSlug: "two-sum",
      language: "Swift",
      code: "class Solution {}",
      acceptedAt: "2099-01-01T00:00:00.000Z"
    },
    solutionPath: "leetcode/swift/0001_two_sum.swift",
    solutionReadmePath: "leetcode/README.md",
    solutionCatalogPath: "leetcode/.leetcode-sync/index.json",
    commitMessage: "solve: leetcode 0001 two sum in swift",
    attempts: 0,
    createdAt: "2099-01-01T00:00:00.000Z",
    expiresAt: "2099-01-08T00:00:00.000Z",
    lastError: null
  };
}

function makeSyncHistoryEntry(overrides: Partial<SyncHistoryEntry> = {}): SyncHistoryEntry {
  return {
    id: "record-1",
    codingPlatform: "leetcode",
    status: "failed",
    titleSlug: "two-sum",
    problemTitle: "Two Sum",
    problemFrontendId: "1",
    language: "Swift",
    supportedLanguage: "swift",
    syncDeduplicationKey: {
      codingPlatform: "leetcode",
      acceptedSourceId: "123456789",
      titleSlug: "two-sum",
      language: "swift"
    },
    syncRepository: {
      owner: "octo",
      name: "algorithms",
      fullName: "octo/algorithms",
      defaultBranch: "main",
      private: true,
      htmlUrl: "https://github.com/octo/algorithms"
    },
    syncBranchName: "main",
    solutionPath: "leetcode/swift/0001_two_sum.swift",
    commitSha: null,
    commitUrl: null,
    fileUrl: null,
    error: null,
    retryBundleId: "retry-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides
  };
}

const EXTENSION_ID = "abcdefghijklmnopabcdefghijklmnop";

/** options page를 tab으로 연 발신자. popup·options가 보내는 message의 기본값이다. */
const OPTIONS_PAGE_SENDER: chrome.runtime.MessageSender = {
  id: EXTENSION_ID,
  url: `chrome-extension://${EXTENSION_ID}/options/index.html`,
  tab: { id: 1 } as chrome.tabs.Tab
};

function contentScriptSender(tabId: number, url: string): chrome.runtime.MessageSender {
  return {
    id: EXTENSION_ID,
    url,
    frameId: 0,
    tab: { id: tabId } as chrome.tabs.Tab
  };
}

async function dispatchMessage(
  listener: MessageListener,
  message: unknown,
  sender: chrome.runtime.MessageSender = OPTIONS_PAGE_SENDER
): Promise<unknown> {
  return new Promise((resolve) => {
    listener(message, sender, resolve);
  });
}

function createMemoryStorageArea(seed: Record<string, unknown> = {}): StorageAreaAdapter {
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
    }
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json"
    }
  });
}

function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function cloneValue<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}
