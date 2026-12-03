// `npm run build`의 마지막 단계. dist/가 Chrome에 올릴 수 있는 모양인지 검사한다.
//
// usage: node scripts/verify_extension_build.mjs   (dist/를 본다)
// 검사의 실패 입력: scripts/verify_extension_build.test.mjs

import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// manifest `content_scripts`가 가리키는 bundle 전부. SWEA MAIN world bridge도 포함한다.
export function contentScriptBundles(manifest) {
  return [...new Set(manifest.content_scripts?.flatMap((item) => item.js ?? []) ?? [])];
}

// ADR 0011: 외부 write는 background service worker가 맡는다. content script bundle에
// GitHub API host가 들어 있으면 content에서 GitHub API를 부르는 코드가 생긴 것이다.
// background bundle은 GitHub API client를 담는 자리라 보지 않는다.
export function githubApiInContentBundles(manifest, readBundle) {
  return contentScriptBundles(manifest)
    .filter((bundle) => /api\.github\.com/i.test(readBundle(bundle)))
    .map(
      (bundle) =>
        `${bundle}에 api.github.com이 들어 있다. content script는 GitHub API를 직접 부르지 않는다(ADR 0011). ` +
        "GitHub 호출은 src/background/client에 두고 content에서는 background 메시지로 요청한다."
    );
}

export function verifyDist(root) {
  const manifestPath = resolve(root, "dist/manifest.json");
  const distDirectory = resolve(root, "dist");

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

  const requiredLocaleFiles = [
    "_locales/en/messages.json",
    "_locales/ko/messages.json"
  ];

  for (const localeFile of requiredLocaleFiles) {
    if (!existsSync(resolve(distDirectory, localeFile))) {
      throw new Error(`Extension build is missing ${localeFile}`);
    }
  }

  const allowedRootEntries = new Set([
    "_locales",
    "assets",
    "background",
    "content",
    "icons",
    "manifest.json",
    "options",
    "popup"
  ]);

  for (const entry of readdirSync(distDirectory)) {
    if (!allowedRootEntries.has(entry)) {
      throw new Error(`Extension build contains unsupported path: ${entry}`);
    }
  }

  const declaredContentScripts = contentScriptBundles(manifest);
  const readBundle = (bundle) => readFileSync(resolve(distDirectory, bundle), "utf8");

  // content/index.js는 isolated world, content/sweaEditorBridge.js는 MAIN world
  // bridge(ADR 0035)다. 둘 다 classic script라 static ESM import가 남으면 안 된다.
  const requiredBundles = ["content/index.js", "content/sweaEditorBridge.js"];

  for (const bundle of requiredBundles) {
    if (!declaredContentScripts.includes(bundle)) {
      throw new Error(`manifest.json does not declare ${bundle}`);
    }

    if (/^\s*import\s/m.test(readBundle(bundle))) {
      throw new Error(`${bundle} must not contain static ESM imports`);
    }
  }

  const githubApiProblems = githubApiInContentBundles(manifest, readBundle);
  if (githubApiProblems.length > 0) {
    throw new Error(githubApiProblems.join("\n"));
  }

  const bridgeDeclaration = manifest.content_scripts?.find((item) =>
    item.js?.includes("content/sweaEditorBridge.js")
  );

  if (bridgeDeclaration?.world !== "MAIN") {
    throw new Error("content/sweaEditorBridge.js must be declared with world MAIN");
  }
}

// 직접 실행했을 때만 dist/를 검사한다. 테스트는 함수만 import한다.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyDist(fileURLToPath(new URL("..", import.meta.url)));
  console.info("Extension build verified");
}
