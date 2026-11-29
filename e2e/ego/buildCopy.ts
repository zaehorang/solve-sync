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
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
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

/** 복사 대상이 `.solve-sync-ego/dist`가 아니면 거절한다.
 *
 * 복사는 대상 안의 낯선 파일을 지운다(`rsync --delete`와 같다). 경로 실수 하나가
 * 홈 디렉터리나 저장소를 비우는 것을 이름 검사로 막는다. */
export function assertEgoTarget(target: string): string {
  const resolved = resolve(target);

  if (!resolved.endsWith(`${sep}.solve-sync-ego${sep}dist`)) {
    throw new Error(`복사 대상이 .solve-sync-ego/dist가 아니다: ${resolved}`);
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
      } else if (entry.isDirectory()) {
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
}): BuildCopyResult {
  const target = assertEgoTarget(input.target);
  const source = join(input.repoRoot, "dist");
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
    const result = copyBuild({ repoRoot, target: values.target, git: gitRunnerIn(repoRoot) });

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
