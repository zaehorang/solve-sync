// AGENTS.md "강제 규칙" 표의 저장소 구조 규칙을 검사한다. `npm test`가 돌린다.
// 파일 트리는 SCANNED_DIRS만 돌고, 루트 파일은 package.json과 .github/workflows/ci.yml만 읽는다.
// 루트 파일은 경로 요소 중 symlink가 하나라도 있으면 읽지 않고 실패로 알린다.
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

function markdownInCodeFolders({ files }) {
  return files
    .filter((file) => /\.(md|markdown)$/i.test(file))
    .filter((file) => CODE_DIRS.some((dir) => file.startsWith(dir)))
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

// --- docs/adr/README.md 목록·번호 구멍·다음 번호가 실제 ADR 파일과 맞다 -----------

function section(text, heading) {
  const start = text.indexOf(`\n## ${heading}\n`);
  if (start === -1) return "";
  const rest = text.slice(start + heading.length + 5);
  const end = rest.indexOf("\n## ");
  return end === -1 ? rest : rest.slice(0, end);
}

// 번호 재사용은 현재 트리만 보고 판정한다: 같은 번호의 ADR 파일이 둘이거나, 지금
// "번호 구멍"에 적힌 번호의 파일이 있으면 실패다. 구멍 목록에서 번호를 지우고 다시
// 쓰거나, 파일과 목록 행을 함께 지운 번호를 다시 쓰면 잡지 못한다(history를 보지 않는다).
function adrIndexMismatches({ files, fileSet, read }) {
  const adrFiles = files.filter((file) => /^docs\/adr\/\d{4}-.+\.md$/.test(file));
  if (adrFiles.length === 0) return [];
  const readmePath = "docs/adr/README.md";
  if (!fileSet.has(readmePath)) return [`${readmePath}가 없다. 목록, 번호 구멍, 다음에 쓸 번호를 적는다.`];

  const readme = read(readmePath);
  const numberOf = (file) => file.slice("docs/adr/".length, "docs/adr/".length + 4);
  const fileNumbers = adrFiles.map(numberOf);
  // "목록" 행: | NNNN | [제목](NNNN-slug.md) | 상태 |
  const rows = tableRows(section(readme, "목록"))
    .filter(([number]) => /^\d{4}$/.test(number))
    .map(([number, title = ""]) => ({ number, target: title.match(/\]\(([^)]+)\)/)?.[1] }));
  const listed = new Set(rows.map((row) => row.number));
  // 구멍은 "**0031, 0032, 0033 — ...**"처럼 굵은 글씨로 시작하는 줄에 적는다.
  const holes = new Set(
    [...section(readme, "번호 구멍").matchAll(/^\*\*(\d{4}(?:, \d{4})*)/gm)].flatMap((m) => m[1].split(", "))
  );
  const problems = [];

  for (const number of new Set(fileNumbers)) {
    const same = adrFiles.filter((file) => numberOf(file) === number);
    if (same.length > 1) problems.push(`ADR ${number}이 ${same.length}개다(${same.join(", ")}). 번호는 재사용하지 않는다. 나중 것을 다음 번호로 옮긴다.`);
    if (holes.has(number)) problems.push(`ADR ${number}은 지금 ${readmePath} "번호 구멍"에 적힌 번호다. 재사용하지 않고 다음 번호를 쓴다.`);
    if (!listed.has(number)) problems.push(`ADR ${number}이 ${readmePath} "목록"에 없다. 같은 commit에서 행을 더한다.`);
  }
  for (const number of listed) {
    if (!fileNumbers.includes(number)) problems.push(`${readmePath} "목록"의 ${number}에 해당하는 docs/adr/${number}-*.md가 없다. 행을 지우거나 "번호 구멍"으로 옮긴다.`);
    const count = rows.filter((row) => row.number === number).length;
    if (count > 1) problems.push(`${readmePath} "목록"에 ${number} 행이 ${count}개다. 하나만 남긴다.`);
  }
  for (const { number, target } of rows) {
    if (!target) problems.push(`${readmePath} "목록"의 ${number} 행에 ADR 파일 링크가 없다. [제목](${number}-<slug>.md)로 쓴다.`);
    else if (!target.startsWith(`${number}-`)) problems.push(`${readmePath} "목록"의 ${number} 행이 다른 번호의 파일 ${target}을 가리킨다. 행 번호와 링크한 파일 번호를 맞춘다.`);
    else if (!fileSet.has(`docs/adr/${target}`)) problems.push(`${readmePath} "목록"의 ${number} 행이 없는 파일 ${target}을 가리킨다.`);
  }

  const used = [...fileNumbers, ...holes].map(Number);
  const expected = String(Math.max(...used) + 1).padStart(4, "0");
  const stated = readme.match(/다음에 쓸 번호는 (\d{4})/)?.[1];
  if (stated !== expected) problems.push(`${readmePath}의 "다음에 쓸 번호는 ${stated ?? "?"}"를 ${expected}로 고친다(쓴 번호와 구멍 중 가장 큰 것 + 1).`);

  return problems;
}

// --- package.json engines.node 하한과 ci.yml의 setup-node node-version이 같다 -------

// CI가 하한보다 높은 Node로만 돌면 하한에서 깨지는 코드가 그대로 통과한다. 두 파일은
// 검사 경로 밖의 루트 파일이라 있을 때만 읽는다. package.json이 없으면 검사하지 않고,
// symlink라서 읽지 않을 때는 실패로 알린다.
//
// YAML 파서가 의존성에 없어서 workflow를 최소한으로 읽는다: block style의
// `jobs.<id>.steps[]`만 따라가고, 키는 따옴표가 있어도 없어도 된다. flow style
// (`with: { node-version: 24 }`), anchor·alias, 여러 줄 scalar 안의 키는 해석하지 않는다.
// jobs 아래에서 따라가지 못하는 형태(flow style job·steps·step·`with`, alias·anchor, merge key,
// 중첩 sequence, 다음 줄이나 block scalar에 쓴 `uses`, 어긋난 들여쓰기)는 건너뛰지 않고
// 실패로 알린다. matrix 표현식(`${{ matrix.node }}`)은 값을 해석하지
// 않으므로 하한과 다르다고 본다. 다른 workflow 파일은 읽지 않는다.

const YAML_KEY = /^(?:"([^"]*)"|'([^']*)'|([^\s"'#-][^:#]*?|-[^\s:#][^:#]*?))\s*:(?:\s+(.*))?$/;

function yamlScalar(raw = "") {
  const value = raw.trim();
  const quoted = value.match(/^(["'])(.*?)\1\s*(?:#.*)?$/);
  if (quoted) return quoted[2];
  return value.replace(/(^|\s+)#.*$/, "").trim();
}

function yamlEntry(text) {
  const match = text.match(YAML_KEY);
  return match ? { key: match[1] ?? match[2] ?? match[3], value: yamlScalar(match[4]) } : null;
}

// 빈 줄·주석 줄을 뺀다. sequence의 `-`는 그 열의 표시 줄(item)로 두고, 같은 줄에 이어
// 쓴 내용은 그 내용 열의 줄로 따로 둔다. `- key: v`, `-  key: v`, `-` 다음 줄의 `key: v`가
// 모두 같은 모양이 된다.
function yamlLines(text) {
  const lines = [];
  text.split("\n").forEach((raw, index) => {
    let body = raw.trim();
    if (!body || body.startsWith("#")) return;
    let indent = raw.length - raw.trimStart().length;
    while (/^-(\s|$)/.test(body)) {
      lines.push({ line: index + 1, indent, item: true, entry: null });
      const rest = body.slice(1);
      indent += 1 + rest.length - rest.trimStart().length;
      body = rest.trimStart();
      if (!body || body.startsWith("#")) return;
    }
    lines.push({ line: index + 1, indent, item: false, entry: yamlEntry(body) });
  });
  return lines;
}

// index 줄이 연 mapping의 직속 자식 줄들: 뒤따르는 더 깊은 줄 중 첫 줄과 같은 열인 것.
function yamlChildren(lines, index) {
  const parent = lines[index].indent;
  const result = [];
  let column;
  for (let i = index + 1; i < lines.length && lines[i].indent > parent; i++) {
    column ??= lines[i].indent;
    if (lines[i].indent === column) result.push(i);
  }
  return result;
}

// 해석하지 않는 key: flow collection, alias, anchor, tag, 복합 key, merge key.
function isPlainKey(entry) {
  return entry !== null && !/^([{[*&!?]|<<$)/.test(entry.key);
}

// `steps:` 줄이 연 sequence를 `-`의 열 기준으로 항목별 줄 번호 묶음으로 나눈다.
// `-`는 `steps`와 같은 열에 써도 된다. sequence로 읽지 못하면 unreadable에 그 줄을 담는다.
function yamlItems(lines, index) {
  const parent = lines[index].indent;
  const first = lines[index + 1];
  if (lines[index].entry.value || !first?.item || first.indent < parent) return { items: [], unreadable: index };
  const items = [];
  let i = index + 1;
  for (; i < lines.length; i++) {
    if (lines[i].item && lines[i].indent === first.indent) items.push([]);
    else if (lines[i].indent > first.indent) items.at(-1).push(i);
    else break;
  }
  // sequence가 끝난 자리는 `steps`와 같거나 얕은 열의 key여야 한다.
  return { items, unreadable: i < lines.length && lines[i].indent > parent ? i : undefined };
}

// ci.yml의 setup-node step과, 따라가지 못해 setup-node가 숨을 수 있는 줄을 모은다.
function setupNodeSteps(ci) {
  const lines = yamlLines(ci);
  const steps = [];
  const unreadable = [];
  const jobs = lines.findIndex((line) => line.indent === 0 && line.entry?.key === "jobs");
  if (jobs === -1) return { steps, unreadable };
  for (const job of yamlChildren(lines, jobs)) {
    const jobId = lines[job].entry?.key;
    const giveUp = (i) => unreadable.push({ job: jobId ?? "?", line: lines[i].line });
    if (!isPlainKey(lines[job].entry) || lines[job].entry.value) {
      giveUp(job);
      continue;
    }
    // `steps`와 같은 열에 쓴 `needs:` 등의 `-`는 job의 key가 아니다.
    const jobKeys = yamlChildren(lines, job).filter((i) => !lines[i].item);
    jobKeys.filter((i) => !isPlainKey(lines[i].entry)).forEach(giveUp);
    const stepsKey = jobKeys.find((i) => lines[i].entry?.key === "steps");
    if (stepsKey === undefined) continue;
    const sequence = yamlItems(lines, stepsKey);
    if (sequence.unreadable !== undefined) giveUp(sequence.unreadable);
    for (const item of sequence.items) {
      // step의 key는 항목의 첫 내용 줄과 같은 열의 줄이다. 더 깊은 줄은 그 key의 값이다.
      const column = lines[item[0]]?.indent;
      const keys = item.filter((i) => lines[i].indent <= column);
      const bad = keys.find((i) => lines[i].item || lines[i].indent < column || !isPlainKey(lines[i].entry));
      if (item.length === 0 || bad !== undefined) {
        giveUp(bad ?? stepsKey);
        continue;
      }
      const find = (name) => keys.find((i) => lines[i].entry.key === name);
      const uses = find("uses");
      if (uses === undefined) continue;
      const action = lines[uses].entry.value;
      if (!action || /^[|>*&!{["']/.test(action)) {
        giveUp(uses);
        continue;
      }
      if (!/^actions\/setup-node(@|$)/i.test(action)) continue;
      const withKey = find("with");
      const step = { job: jobId, line: lines[uses].line };
      if (withKey !== undefined && lines[withKey].entry.value.startsWith("{")) {
        steps.push({ ...step, flow: true, line: lines[withKey].line });
        continue;
      }
      const version =
        withKey === undefined ? undefined : yamlChildren(lines, withKey).find((i) => lines[i].entry?.key === "node-version");
      steps.push(version === undefined ? step : { ...step, line: lines[version].line, value: lines[version].entry.value });
    }
  }
  return { steps, unreadable };
}

function nodeVersionMismatches({ readRoot }) {
  const symlinked = ({ symlink }) =>
    `${symlink}이 symlink라 읽지 않는다. Node 하한을 검사할 수 있게 실제 파일과 폴더로 둔다.`;
  const manifest = readRoot("package.json");
  if (manifest === null) return [];
  if (manifest.symlink) return [symlinked(manifest)];
  const ciPath = ".github/workflows/ci.yml";
  const engines = JSON.parse(manifest.text).engines?.node;
  const lower = typeof engines === "string" ? engines.trim().match(/^>=\s*v?(\d+(?:\.\d+){0,2})$/)?.[1] : undefined;
  if (!lower) return [`package.json engines.node가 "${engines ?? ""}"다. ">=<하한>" 하나로 적는다. ${ciPath}의 node-version이 그 하한과 같아야 한다.`];

  const ci = readRoot(ciPath);
  if (ci === null) return [`${ciPath}가 없다. CI가 package.json engines.node 하한(${lower})으로 돌아야 한다.`];
  if (ci.symlink) return [symlinked(ci)];
  const { steps, unreadable } = setupNodeSteps(ci.text);
  const unread = unreadable.map(
    ({ job, line }) =>
      `${ciPath}:${line}(job ${job})의 형태를 이 검사가 읽지 못한다. jobs.<id>.steps[]를 block style로 쓰고 ` +
      "alias·anchor·merge key 없이 uses 값을 같은 줄에 따옴표를 맞춰 적는다."
  );
  if (steps.length === 0 && unread.length === 0) return [`${ciPath}의 jobs.<id>.steps에 actions/setup-node step이 없다. with.node-version: ${lower}로 추가한다.`];
  const fix = "하한을 바꿀 때는 engines와 ci.yml의 모든 setup-node node-version을 같은 commit에서 함께 바꾼다.";
  return unread.concat(steps.flatMap(({ job, line, value, flow }) => {
    const where = `${ciPath}:${line}(job ${job})`;
    if (flow) return [`${where}의 setup-node with를 flow style로 적었다. 이 검사가 읽도록 block style로 쓰고 node-version: ${lower}를 둔다.`];
    if (value === undefined) return [`${where}의 actions/setup-node에 with.node-version이 없다. node-version: ${lower}를 적는다.`];
    if (value !== lower) return [`${where}의 node-version은 ${value}인데 package.json engines.node 하한은 ${lower}다. ${fix}`];
    return [];
  }));
}

const CHECKS = [
  ["코드 폴더 안의 markdown", markdownInCodeFolders],
  ["sibling test", logicWithoutSiblingTest],
  ["module 문서", codeFoldersWithoutModuleDoc],
  ["ADR 목록", adrIndexMismatches],
  ["Node 하한", nodeVersionMismatches]
];

export function findViolations(root) {
  const broken = new Set();
  const files = SCANNED_DIRS.filter((dir) => isRealDirectory(join(root, dir))).flatMap((dir) => walk(root, dir, broken));
  const context = {
    files,
    fileSet: new Set(files.filter((file) => !broken.has(file))),
    // CRLF로 저장한 파일도 같은 결과가 나오게 줄 끝을 LF로 바꿔 읽는다.
    read: (file) => readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n"),
    // 검사 경로 밖의 루트 파일(package.json, ci.yml). 없으면 null이다. 경로의 어느 요소든
    // (`.github`·`workflows` 폴더 포함) symlink면 읽지 않고 그 경로를 symlink로 돌려준다.
    readRoot: (file) => {
      const parts = file.split("/");
      try {
        for (let i = 1; i <= parts.length; i++) {
          const stat = lstatSync(join(root, ...parts.slice(0, i)));
          if (stat.isSymbolicLink()) return { symlink: parts.slice(0, i).join("/") };
          if (i === parts.length && !stat.isFile()) return null;
        }
      } catch {
        return null;
      }
      return { text: readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n") };
    }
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
