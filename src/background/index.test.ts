import { afterEach, describe, expect, it, vi } from "vitest";

import type { StorageAreaAdapter } from "./storage";

describe("background entry", () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("registers service worker lifecycle and runtime listeners at module top level", async () => {
    const onInstalledAddListener = vi.fn();
    const onStartupAddListener = vi.fn();
    const onMessageAddListener = vi.fn();
    const setAccessLevel = vi.fn(async () => undefined);
    vi.stubGlobal("chrome", {
      runtime: {
        onInstalled: {
          addListener: onInstalledAddListener
        },
        onStartup: {
          addListener: onStartupAddListener
        },
        onMessage: {
          addListener: onMessageAddListener
        },
        sendMessage: vi.fn(),
        openOptionsPage: vi.fn(),
        lastError: undefined
      },
      storage: {
        local: { ...createMemoryStorageArea(), setAccessLevel }
      },
      tabs: {
        sendMessage: vi.fn(),
        create: vi.fn()
      }
    });

    await import("./index");

    expect(onInstalledAddListener).toHaveBeenCalledTimes(1);
    expect(onMessageAddListener).toHaveBeenCalledTimes(1);
  });

  it("restricts chrome.storage.local to trusted contexts on every service worker start", async () => {
    const setAccessLevel = vi.fn(async () => undefined);
    const onStartupAddListener = vi.fn();
    stubChrome({ setAccessLevel, onStartupAddListener });

    await import("./index");

    // top level에서 부르므로 service worker가 깨어날 때마다 다시 적용된다.
    expect(setAccessLevel).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
    // 브라우저 시작 때 service worker를 깨워 content script보다 먼저 적용되게 한다.
    expect(onStartupAddListener).toHaveBeenCalledTimes(1);
  });

  it("keeps registering the runtime listener when the access level change fails", async () => {
    const onMessageAddListener = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubChrome({
      setAccessLevel: vi.fn(async () => {
        throw new Error("Access level change failed.");
      }),
      onMessageAddListener
    });

    await import("./index");
    await Promise.resolve();
    await Promise.resolve();

    expect(onMessageAddListener).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});

function stubChrome(options: {
  setAccessLevel: () => Promise<undefined>;
  onStartupAddListener?: ReturnType<typeof vi.fn>;
  onMessageAddListener?: ReturnType<typeof vi.fn>;
}): void {
  vi.stubGlobal("chrome", {
    runtime: {
      onInstalled: { addListener: vi.fn() },
      onStartup: { addListener: options.onStartupAddListener ?? vi.fn() },
      onMessage: { addListener: options.onMessageAddListener ?? vi.fn() },
      sendMessage: vi.fn(),
      openOptionsPage: vi.fn(),
      lastError: undefined
    },
    storage: {
      local: { ...createMemoryStorageArea(), setAccessLevel: options.setAccessLevel },
      session: createMemoryStorageArea()
    },
    tabs: {
      sendMessage: vi.fn(),
      create: vi.fn()
    }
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

function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function cloneValue<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}
