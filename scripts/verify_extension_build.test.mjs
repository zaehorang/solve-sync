// verify_extension_build.mjs의 순수 검사마다 실패해야 하는 입력과 통과해야 하는 입력을 둔다.

import { describe, expect, it } from "vitest";
import { contentScriptBundles, githubApiInContentBundles } from "./verify_extension_build.mjs";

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
