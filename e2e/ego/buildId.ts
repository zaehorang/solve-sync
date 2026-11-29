/** ego에 복사한 빌드의 식별자.
 *
 * 확장은 `chrome.runtime`으로 자기 빌드의 commit을 읽을 방법이 없다(2026-11-29 실측).
 * 그래서 복사 단계가 `BUILD_ID` 파일을 dist 옆에 넣고, 확장 page가
 * `fetch(chrome.runtime.getURL("BUILD_ID"))`로 읽는다. 저장소의 `dist/`와 배포 ZIP에는
 * 넣지 않는다.
 *
 * 형식: `<sha7>[+dirty] dist=<해시 12자>`. 작업 트리가 dirty여도 해시가 dist 내용을
 * 묶으므로, 빌드 뒤 파일이 바뀌면 식별자가 어긋난다.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const BUILD_ID_FILE = "BUILD_ID";

export interface BuildIdParts {
  readonly sha: string;
  readonly dirty: boolean;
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
  return `${parts.sha}${parts.dirty ? "+dirty" : ""} dist=${parts.distHash}`;
}

export function parseBuildId(text: string): BuildIdParts | null {
  const match = /^([0-9a-f]{7,40})(\+dirty)? dist=([0-9a-f]{12})$/u.exec(text.trim());

  return match === null
    ? null
    : { sha: match[1] ?? "", dirty: match[2] !== undefined, distHash: match[3] ?? "" };
}

export type GitRunner = (args: string[]) => string;

export function gitRunnerIn(cwd: string): GitRunner {
  return (args) => execFileSync("git", args, { cwd, encoding: "utf8" });
}

/** 지금 작업 트리의 commit과 dirty 여부. `dist/`와 `.local/`은 gitignore라 dirty로 세지 않는다. */
export function readGitState(git: GitRunner): { sha: string; dirty: boolean } {
  return {
    sha: git(["rev-parse", "--short=7", "HEAD"]).trim(),
    dirty: git(["status", "--porcelain"]).trim().length > 0
  };
}
