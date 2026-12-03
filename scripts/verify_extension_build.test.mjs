// verify_extension_build.mjs의 검사마다 실패해야 하는 입력과 통과해야 하는 입력을 둔다.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contentScriptBundles, githubApiInContentBundles, verifyDist } from "./verify_extension_build.mjs";

const manifest = {
  background: { service_worker: "background/index.js", type: "module" },
  content_scripts: [
    { matches: ["https://leetcode.com/problems/*"], js: ["content/index.js"] },
    { matches: ["https://swexpertacademy.com/*"], js: ["content/sweaEditorBridge.js"], world: "MAIN" }
  ]
};

describe("content script bundle의 GitHub API", () => {
  it("manifest content_scripts가 가리키는 bundle을 빠짐없이 모은다", () => {
    expect(contentScriptBundles(manifest)).toEqual(["content/index.js", "content/sweaEditorBridge.js"]);
  });

  it("한 선언의 JS 여러 개를 모두 모으고, 중복 경로와 CSS만 있는 선언은 더하지 않는다", () => {
    const wider = {
      content_scripts: [
        { js: ["content/index.js", "content/extra.js"] },
        { css: ["content/style.css"] },
        { js: ["content/index.js", "content/sweaEditorBridge.js"] }
      ]
    };
    expect(contentScriptBundles(wider)).toEqual(["content/index.js", "content/extra.js", "content/sweaEditorBridge.js"]);
    const read = (bundle) => (bundle === "content/extra.js" ? "https://api.github.com" : "");
    expect(githubApiInContentBundles(wider, read)).toEqual([expect.stringContaining("content/extra.js")]);
  });

  it("content entry에 api.github.com이 있으면 잡는다", () => {
    const bundles = { "content/index.js": 'fetch("https://api.github.com/repos")', "content/sweaEditorBridge.js": "" };
    expect(githubApiInContentBundles(manifest, (b) => bundles[b])).toEqual([expect.stringContaining("content/index.js")]);
  });

  it("SWEA MAIN world bridge도 본다. 대소문자는 가리지 않는다", () => {
    const bundles = { "content/index.js": "", "content/sweaEditorBridge.js": "const h='API.GitHub.com'" };
    expect(githubApiInContentBundles(manifest, (b) => bundles[b])).toEqual([
      expect.stringContaining("content/sweaEditorBridge.js")
    ]);
  });

  it("background bundle과 github.com 링크는 대상이 아니다", () => {
    const bundles = {
      "background/index.js": "https://api.github.com",
      "content/index.js": "https://github.com/settings",
      "content/sweaEditorBridge.js": ""
    };
    expect(githubApiInContentBundles(manifest, (b) => bundles[b])).toEqual([]);
  });
});

describe("verifyDist", () => {
  const roots = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  // 다른 검사는 모두 통과하고 manifest에 세 번째 content bundle이 있는 dist/를 만든다.
  function dist(extraSource) {
    const root = mkdtempSync(join(tmpdir(), "verify-extension-build-"));
    roots.push(root);
    const files = {
      "manifest.json": JSON.stringify({
        content_scripts: [...manifest.content_scripts, { js: ["content/extra.js"] }]
      }),
      "_locales/en/messages.json": "{}",
      "_locales/ko/messages.json": "{}",
      "content/index.js": "",
      "content/sweaEditorBridge.js": "",
      "content/extra.js": extraSource
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, "dist", path)), { recursive: true });
      writeFileSync(join(root, "dist", path), text);
    }
    return root;
  }

  it("GitHub API 검사를 호출해 manifest의 모든 content bundle을 본다", () => {
    expect(() => verifyDist(dist(""))).not.toThrow();
    expect(() => verifyDist(dist('fetch("https://api.github.com")'))).toThrow("content/extra.js에 api.github.com");
  });
});
