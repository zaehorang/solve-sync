/** 빌드를 ego가 로드하는 고정 경로로 복사한다.
 *
 * ego의 "solve-sync QA" profile은 `~/.solve-sync-ego/dist`를 unpacked로 로드한다.
 * worktree마다 `dist/`가 달라 확장이 그 경로를 따라갈 수 없으므로, 검증할 빌드를 그
 * 고정 경로에 복사하고 `BUILD_ID`를 남긴다. reload는 ego 쪽 일이다(skill의 스니펫).
 *
 * 항상 빌드한 뒤 복사한다. 이전 빌드를 재사용하는 옵션은 없다 — 낡은 산출물을 현재 commit의
 * BUILD_ID로 올리는 사고를 구조로 막는다.
 *
 * usage: node --import ./e2e/ego/register.mjs e2e/ego/buildCopy.ts
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BUILD_ID_FILE,
  computeSourceFingerprint,
  formatBuildId,
  gitRunnerIn,
  hashDirectory,
  readGitState,
  type GitRunner
} from "./buildId";

const EGO_DIR = ".solve-sync-ego";

export const DEFAULT_TARGET = join(homedir(), EGO_DIR, "dist");

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** 복사 대상이 `{home}/.solve-sync-ego/dist` 하나뿐이도록 확인한다.
 *
 * 복사는 대상 안의 낯선 파일을 지운다(`rsync --delete`와 같다). 경로 실수나 symlink 하나가
 * 다른 곳을 비우는 것을 막는다. 경로가 정확히 그 자리여야 하고, `.solve-sync-ego`와 `dist`가
 * symlink면 안 되며, 대상이 이미 있으면 `realpath`가 `realpath(home)/.solve-sync-ego/dist`와
 * 같아야 한다(중간 구성요소가 symlink인 경우를 모두 잡는다). `home`은 테스트가 바꾼다. */
export function assertEgoTarget(target: string, home: string = homedir()): string {
  const resolved = resolve(target);
  const expected = resolve(join(home, EGO_DIR, "dist"));

  if (resolved !== expected) {
    throw new Error(`복사 대상이 ${expected}가 아니다: ${resolved}`);
  }

  if (isSymlink(join(home, EGO_DIR)) || isSymlink(resolved)) {
    throw new Error(`복사 대상이 symlink다. 따라가서 비우지 않는다: ${resolved}`);
  }

  if (existsSync(resolved) && realpathSync(resolved) !== join(realpathSync(home), EGO_DIR, "dist")) {
    throw new Error(`복사 대상의 실제 경로가 ${join(realpathSync(home), EGO_DIR, "dist")}가 아니다. 상위 경로에 symlink가 있다.`);
  }

  return resolved;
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
  home?: string;
}): BuildCopyResult {
  const target = assertEgoTarget(input.target, input.home);
  const source = join(input.repoRoot, "dist");

  if (!existsSync(source)) {
    throw new Error("dist/가 없다. 빌드부터 한다.");
  }

  const distHash = hashDirectory(source);
  const files = mirrorDirectory(source, target);
  const buildId = formatBuildId({
    ...readGitState(input.git),
    srcFingerprint: computeSourceFingerprint(input.repoRoot, input.git),
    distHash
  });

  writeFileSync(join(target, BUILD_ID_FILE), `${buildId}\n`, "utf8");

  return { buildId, files, target };
}

function main(): void {
  const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));

  execFileSync("npm", ["run", "build"], { cwd: repoRoot, stdio: ["ignore", "ignore", "inherit"] });

  try {
    const result = copyBuild({ repoRoot, target: DEFAULT_TARGET, git: gitRunnerIn(repoRoot) });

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
