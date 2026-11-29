/** ego에 복사한 빌드의 식별자.
 *
 * 확장은 `chrome.runtime`으로 자기 빌드의 commit을 읽을 방법이 없다(2026-11-29 실측).
 * 그래서 복사 단계가 `BUILD_ID` 파일을 dist 옆에 넣고, 확장 page가
 * `fetch(chrome.runtime.getURL("BUILD_ID"))`로 읽는다. 저장소의 `dist/`와 배포 ZIP에는
 * 넣지 않는다.
 *
 * 형식: `<sha7>[+dirty] src=<12자> dist=<12자>`. `dist`는 복사한 산출물의 해시, `src`는 그
 * 산출물을 만든 **빌드 입력**(추적 소스, 추적하지 않는 새 소스, dirty diff, `.env*`의 빌드
 * 변수)의 fingerprint다. 빌드 뒤에 소스를 고쳤는데 다시 빌드하지 않았다면 `src`가 어긋난다.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const BUILD_ID_FILE = "BUILD_ID";

export interface BuildIdParts {
  readonly sha: string;
  readonly dirty: boolean;
  readonly srcFingerprint: string;
  readonly distHash: string;
}

/** 상대 경로와 내용을 정렬해 묶은 해시. `BUILD_ID` 자신은 뺀다. */
export function hashDirectory(dir: string): string {
  const hash = createHash("sha256");

  const walk = (relative: string): void => {
    const entries = readdirSync(join(dir, relative), { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    );

    for (const entry of entries) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;

      if (entry.isDirectory()) {
        walk(path);
      } else if (path !== BUILD_ID_FILE) {
        hash.update(`${path}\0`);
        hash.update(readFileSync(join(dir, path)));
        hash.update("\0");
      }
    }
  };

  walk("");

  return hash.digest("hex").slice(0, 12);
}

export function formatBuildId(parts: BuildIdParts): string {
  return `${parts.sha}${parts.dirty ? "+dirty" : ""} src=${parts.srcFingerprint} dist=${parts.distHash}`;
}

export function parseBuildId(text: string): BuildIdParts | null {
  const match = /^([0-9a-f]{7,40})(\+dirty)? src=([0-9a-f]{12}) dist=([0-9a-f]{12})$/u.exec(text.trim());

  return match === null
    ? null
    : {
        sha: match[1] ?? "",
        dirty: match[2] !== undefined,
        srcFingerprint: match[3] ?? "",
        distHash: match[4] ?? ""
      };
}

export type GitRunner = (args: string[]) => string;

export function gitRunnerIn(cwd: string): GitRunner {
  // diff 출력이 기본 buffer(1MB)를 넘을 수 있다.
  return (args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

/** 지금 작업 트리의 commit과 dirty 여부. `dist/`와 `.local/`은 gitignore라 dirty로 세지 않는다. */
export function readGitState(git: GitRunner): { sha: string; dirty: boolean } {
  return {
    sha: git(["rev-parse", "--short=7", "HEAD"]).trim(),
    dirty: git(["status", "--porcelain"]).trim().length > 0
  };
}

/** `dist/`의 입력이 되는 경로. 확장 빌드에 들어가는 것만이다. */
export const BUILD_INPUT_PATHS = [
  "src",
  "_locales",
  "icons",
  "assets",
  "manifest.json",
  "package.json",
  "package-lock.json",
  "vite.config.ts",
  "vite.content.config.ts",
  "vite.swea-bridge.config.ts"
];

/** Vite가 빌드에 싣는 환경 변수 파일. `VITE_*` 줄만 입력으로 센다. */
const ENV_FILES = [".env", ".env.local", ".env.production", ".env.production.local"];

/** 빌드 입력의 fingerprint(sha256 앞 12자).
 *
 * 입력은 HEAD commit, 추적 파일의 dirty diff, 추적하지 않는 새 소스 파일의 내용, `.env*`의
 * `VITE_*` 줄이다. 다른 `.env` 줄(검증 token 등)은 빌드에 들어가지 않으므로 세지 않는다.
 * 출력은 해시뿐이라 값이 새지 않는다. */
export function computeSourceFingerprint(repoRoot: string, git: GitRunner): string {
  const hash = createHash("sha256");

  hash.update(git(["rev-parse", "HEAD"]));
  hash.update("\0diff\0");
  hash.update(git(["diff", "HEAD", "--binary", "--no-color", "--no-ext-diff", "--", ...BUILD_INPUT_PATHS]));

  const untracked = git(["ls-files", "-o", "--exclude-standard", "--", ...BUILD_INPUT_PATHS])
    .split("\n")
    .filter((path) => path !== "")
    .sort();

  for (const path of untracked) {
    hash.update(`\0new ${path}\0`);
    hash.update(readFileSync(join(repoRoot, path)));
  }

  for (const file of ENV_FILES) {
    if (!existsSync(join(repoRoot, file))) {
      continue;
    }

    const lines = readFileSync(join(repoRoot, file), "utf8")
      .split(/\r?\n/u)
      // 정렬하지 않는다. 같은 키가 두 번 있으면 뒤의 값이 이기므로 순서가 입력이다.
      .filter((line) => /^\s*(export\s+)?VITE_/u.test(line));

    hash.update(`\0env ${file}\0${lines.join("\n")}`);
  }

  return hash.digest("hex").slice(0, 12);
}
