// AGENTS.md "강제 규칙" 표의 저장소 구조 규칙을 검사한다. `npm test`가 돌린다.
//
// 글로 적은 규칙은 에이전트가 그 줄을 읽어야만 지켜진다. 여기 있는 규칙은 완성된
// 파일 트리만 보고 판정할 수 있으므로 기계가 대신 본다. 실패 메시지에는 무엇을
// 대신 해야 하는지를 쓴다. 에이전트는 규칙을 어기는 순간 이 메시지를 읽는다.
//
// usage: node scripts/verify_repo_rules.mjs [저장소 루트]   (기본: 이 파일의 상위)
// 규칙별 실패 입력: scripts/verify_repo_rules.test.mjs

import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// 규칙이 적용되는 경로만 돈다. `.local/`, `node_modules/`, `.agents/`, `.claude/worktrees/`처럼
// 추적하지 않거나 다른 checkout인 곳은 읽지 않는다.
const SCANNED_DIRS = ["src", "e2e", "scripts", "docs"];

// symlink는 따라가지 않고 이름만 센다. 끊어진 symlink도 이름은 센다(markdown 검사가 본다).
// 다만 대상이 없으므로 broken에 모아 "있는 파일"(fileSet)에서는 뺀다. 그래야 sibling test나
// module 문서가 끊어진 symlink일 때 있다고 판정하지 않는다.
function walk(root, dir, broken) {
  const found = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...walk(root, path, broken));
      continue;
    }
    found.push(path);
    if (entry.isSymbolicLink() && !existsSync(join(root, path))) broken.add(path);
  }
  return found;
}

// 최상위 검사 경로도 실제 디렉터리일 때만 돈다. symlink면 따라가지 않는다.
function isRealDirectory(path) {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

// --- 코드 폴더 안에는 markdown을 두지 않는다 ----------------------------------

const CODE_DIRS = ["src/", "e2e/", "scripts/"];

// 예외는 사유와 함께 여기 한 곳에만 둔다.
const MARKDOWN_IN_CODE_ALLOWED = new Map([
  // AGENTS.md와 docs/README.md가 자동 검증의 정본으로 가리킨다. 이 규칙이 생긴
  // #120 이전부터 있었다. docs/로 옮길지는 사용자가 정한다.
  ["e2e/README.md", "#120 이전부터 있던 자동 검증 정본"]
]);

function markdownInCodeFolders({ files }) {
  return files
    .filter((file) => /\.(md|markdown)$/i.test(file))
    .filter((file) => CODE_DIRS.some((dir) => file.startsWith(dir)))
    .filter((file) => !MARKDOWN_IN_CODE_ALLOWED.has(file))
    .map(
      (file) =>
        `${file}: 코드 폴더(${CODE_DIRS.join(", ")}) 안에 markdown을 두지 않는다. ` +
        "폴더 설명은 docs/modules/<폴더>.md에, 그 밖의 문서는 docs/README.md에서 종류별 자리를 찾아 둔다."
    );
}

// --- src/shared·src/background 로직 파일 옆에 <모듈>.test.ts --------------------

function logicWithoutSiblingTest({ files, fileSet }) {
  return files
    .filter((file) => /^src\/(shared|background)\/.+\.ts$/.test(file))
    .filter((file) => !file.endsWith(".test.ts") && !file.endsWith(".d.ts"))
    .filter((file) => !fileSet.has(file.replace(/\.ts$/, ".test.ts")))
    .map(
      (file) =>
        `${file}: 같은 디렉터리에 ${file.replace(/^.*\//, "").replace(/\.ts$/, ".test.ts")}를 만든다. ` +
        "다른 파일의 테스트에 끼워 넣지 않는다."
    );
}

// --- 코드 폴더마다 docs/modules/ 문서와 표의 행 --------------------------------

// markdown 표 행을 칸 목록으로 나눈다. 칸 앞뒤 공백은 무시한다. fenced code block
// (``` 또는 ~~~) 안의 줄은 표가 아니라 예시라서 건너뛴다. `\|`는 칸 구분자가 아니라
// 칸 안의 글자 `|`다.
function tableRows(text) {
  const rows = [];
  let fence = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    // CommonMark: fence는 0~3칸만 들여쓴다. 4칸 이상 들여쓴 ```는 fence가 아니다.
    const fenceable = raw.length - raw.trimStart().length <= 3;
    if (fence) {
      // 닫는 fence는 여는 것과 같은 글자로, 같거나 더 길게, info string 없이 쓴다.
      if (fenceable && line.startsWith(fence) && /^[`~]+$/.test(line)) fence = null;
      continue;
    }
    const opening = fenceable && line.match(/^(`{3,}|~{3,})/);
    if (opening) {
      fence = opening[1];
      continue;
    }
    if (!line.startsWith("|")) continue;
    const inner = line.replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
    rows.push(inner.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|")));
  }
  return rows;
}

function codeFoldersWithoutModuleDoc({ files, fileSet, read }) {
  // docs/modules/README.md 표와 같은 범위: src/ 바로 아래 폴더와 e2e.
  const srcFolders = new Set(files.filter((file) => /^src\/[^/]+\//.test(file)).map((file) => file.split("/")[1]));
  const entries = [...srcFolders].map((name) => [`src/${name}`, name]);
  if (files.some((file) => file.startsWith("e2e/"))) entries.push(["e2e", "e2e"]);
  const rows = fileSet.has("docs/modules/README.md") ? tableRows(read("docs/modules/README.md")) : [];
  const problems = [];
  for (const [folder, name] of entries) {
    if (!fileSet.has(`docs/modules/${name}.md`)) {
      problems.push(`${folder}: docs/modules/${name}.md가 없다. 다른 module 문서와 같은 Owns, Common changes, Non-obvious, Dependencies 절로 만든다.`);
    }
    if (!rows.some(([path, doc = ""]) => path === `\`${folder}\`` && doc.endsWith(`](${name}.md)`))) {
      problems.push(`${folder}: docs/modules/README.md 표에 행을 더한다: | \`${folder}\` | [${name}.md](${name}.md) | <한 줄 설명> |`);
    }
  }
  return problems;
}

const CHECKS = [
  ["코드 폴더 안의 markdown", markdownInCodeFolders],
  ["sibling test", logicWithoutSiblingTest],
  ["module 문서", codeFoldersWithoutModuleDoc]
];

export function findViolations(root) {
  const broken = new Set();
  const files = SCANNED_DIRS.filter((dir) => isRealDirectory(join(root, dir))).flatMap((dir) => walk(root, dir, broken));
  const context = {
    files,
    fileSet: new Set(files.filter((file) => !broken.has(file))),
    // CRLF로 저장한 파일도 같은 결과가 나오게 줄 끝을 LF로 바꿔 읽는다.
    read: (file) => readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n")
  };
  return CHECKS.flatMap(([name, check]) => check(context).map((message) => `[${name}] ${message}`));
}

// 직접 실행했을 때만 검사하고 종료 코드를 낸다. 테스트는 findViolations만 import한다.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)));
  const failures = findViolations(root);
  if (failures.length > 0) {
    console.error(`저장소 규칙 위반 ${failures.length}건 (AGENTS.md "강제 규칙"):\n${failures.map((f) => `  ${f}`).join("\n")}`);
    process.exit(1);
  }
  console.info(`저장소 규칙 검증 완료 — ${CHECKS.length}개 규칙`);
}
