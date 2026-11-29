/** 빌드를 ego가 로드하는 고정 경로로 복사한다.
 *
 * ego의 "solve-sync QA" profile은 `~/.solve-sync-ego/dist`를 unpacked로 로드한다.
 * worktree마다 `dist/`가 달라 확장이 그 경로를 따라갈 수 없으므로, 검증할 빌드를 그
 * 고정 경로에 복사하고 `BUILD_ID`를 남긴다. reload는 ego 쪽 일이다(skill의 스니펫).
 *
 * usage: node --import ./e2e/ego/register.mjs e2e/ego/buildCopy.ts [--skip-build] [--target <경로>]
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import {
  BUILD_ID_FILE,
  formatBuildId,
  gitRunnerIn,
  hashDirectory,
  readGitState,
  type GitRunner
} from "./buildId";

export const DEFAULT_TARGET = join(homedir(), ".solve-sync-ego", "dist");

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** 복사 대상이 `.solve-sync-ego/dist`가 아니면 거절한다.
 *
 * 복사는 대상 안의 낯선 파일을 지운다(`rsync --delete`와 같다). 경로 실수 하나가
 * 홈 디렉터리나 저장소를 비우는 것을 이름 검사로 막는다. 대상이나 그 부모가 symlink면
 * 따라가서 다른 곳을 비울 수 있으므로 거절한다. */
export function assertEgoTarget(target: string): string {
  const resolved = resolve(target);

  if (!resolved.endsWith(`${sep}.solve-sync-ego${sep}dist`)) {
    throw new Error(`복사 대상이 .solve-sync-ego/dist가 아니다: ${resolved}`);
  }

  if (isSymlink(resolved) || isSymlink(dirname(resolved))) {
    throw new Error(`복사 대상이 symlink다. 따라가서 비우지 않는다: ${resolved}`);
  }

  return resolved;
}

/** `dist/`가 지금 소스로 만든 것인지. 소스 중 가장 늦게 바뀐 파일이 dist의 가장 오래된
 * 파일보다 늦으면 낡은 빌드다. 문제가 있으면 문장을, 없으면 `null`.
 *
 * `--skip-build`가 이전 commit의 dist를 지금 commit의 BUILD_ID로 올리는 것을 막는다.
 * `.env`의 `VITE_*`도 빌드에 들어가므로 소스로 센다. */
export function checkDistFresh(input: {
  distFiles: readonly { path: string; mtimeMs: number }[];
  sourceFiles: readonly { path: string; mtimeMs: number }[];
}): string | null {
  if (input.distFiles.length === 0) {
    return "dist/가 비어 있다. --skip-build 없이 빌드한다.";
  }

  const oldestDist = Math.min(...input.distFiles.map((file) => file.mtimeMs));
  const newestSource = input.sourceFiles.reduce<{ path: string; mtimeMs: number } | null>(
    (newest, file) => (newest === null || file.mtimeMs > newest.mtimeMs ? file : newest),
    null
  );

  return newestSource !== null && newestSource.mtimeMs > oldestDist
    ? `dist/가 ${newestSource.path}보다 오래됐다. --skip-build 없이 다시 빌드한다.`
    : null;
}

const SOURCE_PATHS = [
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

function listFiles(root: string, dir: string): { path: string; mtimeMs: number }[] {
  const found: { path: string; mtimeMs: number }[] = [];

  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir === "" ? entry.name : `${dir}/${entry.name}`;

    if (entry.isDirectory()) {
      found.push(...listFiles(root, path));
    } else {
      found.push({ path, mtimeMs: statSync(join(root, path)).mtimeMs });
    }
  }

  return found;
}

/** 저장소에서 `dist/`의 입력이 되는 파일(추적하지 않는 새 파일 포함, gitignore 제외)과 `.env`. */
export function listSourceFiles(repoRoot: string, git: GitRunner): { path: string; mtimeMs: number }[] {
  const tracked = git(["ls-files", "-co", "--exclude-standard", "--", ...SOURCE_PATHS])
    .split("\n")
    .filter((path) => path !== "" && existsSync(join(repoRoot, path)));
  const env = [".env", ".env.local"].filter((path) => existsSync(join(repoRoot, path)));

  return [...tracked, ...env].map((path) => ({ path, mtimeMs: statSync(join(repoRoot, path)).mtimeMs }));
}

/** `source`를 `target`에 그대로 만든다. `target`에만 있는 파일은 지운다. */
export function mirrorDirectory(source: string, target: string): number {
  mkdirSync(target, { recursive: true });

  let copied = 0;
  const wanted = new Set<string>();

  const copy = (relative: string): void => {
    for (const entry of readdirSync(join(source, relative), { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;

      wanted.add(path);

      // 대상에 같은 이름의 symlink가 있으면 따라가서 쓰지 않고 지운 뒤 새로 만든다.
      if (isSymlink(join(target, path))) {
        rmSync(join(target, path), { force: true });
      }

      if (entry.isDirectory()) {
        mkdirSync(join(target, path), { recursive: true });
        copy(path);
      } else {
        copyFileSync(join(source, path), join(target, path));
        copied += 1;
      }
    }
  };

  const prune = (relative: string): void => {
    for (const entry of readdirSync(join(target, relative), { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;

      if (!wanted.has(path)) {
        rmSync(join(target, path), { recursive: true, force: true });
      } else if (entry.isDirectory() && !entry.isSymbolicLink()) {
        prune(path);
      }
    }
  };

  copy("");
  prune("");

  return copied;
}

export interface BuildCopyResult {
  readonly buildId: string;
  readonly files: number;
  readonly target: string;
}

export function copyBuild(input: {
  repoRoot: string;
  target: string;
  git: GitRunner;
  /** `--skip-build`로 부른 경우 `true`. 이때 dist가 지금 소스로 만든 것인지 확인한다. */
  skippedBuild?: boolean;
}): BuildCopyResult {
  const target = assertEgoTarget(input.target);
  const source = join(input.repoRoot, "dist");

  if (!existsSync(source)) {
    throw new Error("dist/가 없다. --skip-build 없이 빌드한다.");
  }

  if (input.skippedBuild === true) {
    const stale = checkDistFresh({
      distFiles: listFiles(source, ""),
      sourceFiles: listSourceFiles(input.repoRoot, input.git)
    });

    if (stale !== null) {
      throw new Error(stale);
    }
  }

  const distHash = hashDirectory(source);
  const files = mirrorDirectory(source, target);
  const buildId = formatBuildId({ ...readGitState(input.git), distHash });

  writeFileSync(join(target, BUILD_ID_FILE), `${buildId}\n`, "utf8");

  return { buildId, files, target };
}

function main(): void {
  const { values } = parseArgs({
    options: {
      "skip-build": { type: "boolean", default: false },
      target: { type: "string", default: DEFAULT_TARGET }
    }
  });
  const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));

  if (!values["skip-build"]) {
    execFileSync("npm", ["run", "build"], { cwd: repoRoot, stdio: ["ignore", "ignore", "inherit"] });
  }

  try {
    const result = copyBuild({
      repoRoot,
      target: values.target,
      git: gitRunnerIn(repoRoot),
      skippedBuild: values["skip-build"]
    });

    console.info(JSON.stringify({ ok: true, ...result }));
    console.error(
      [
        `복사 완료: ${result.files}개 파일 → ${result.target}`,
        `BUILD_ID: ${result.buildId}`,
        "다음: ego에서 확장을 reload한다. chrome://extensions page에서",
        "  chrome.developerPrivate.reload(<확장 ID>, {failQuietly:false})",
        "reload한 뒤 확장 page에서 BUILD_ID를 읽어 preflight의 --loaded-build-id로 넘긴다(.claude/skills/ego-qa)."
      ].join("\n")
    );
  } catch (error) {
    console.info(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
    console.error(`복사하지 못했다: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
