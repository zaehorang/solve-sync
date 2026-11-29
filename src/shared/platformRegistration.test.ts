// 짝이 되는 로직 파일이 없는 저장소 수준 검사다. 새 Coding Platform을 추가할 때
// 문서를 읽고도 놓친 자리를 잡는 안전망이며, 갱신할 곳의 목록은
// docs/platforms/README.md의 "새 Coding Platform을 추가할 때 갱신할 곳"이다.
//
// 아래 메타데이터는 `satisfies Record<CodingPlatform, ...>`라서 CODING_PLATFORMS에
// 플랫폼을 추가하면 이 파일부터 typecheck가 실패한다.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { CODING_PLATFORMS, type CodingPlatform } from "./types";

const ROOT = resolve(__dirname, "../..");

const PLATFORM_META = {
  leetcode: {
    displayName: "LeetCode",
    docFile: "LEETCODE.md",
    hostPermission: "https://leetcode.com/",
    contentMatch: "https://leetcode.com/"
  },
  programmers: {
    displayName: "Programmers",
    docFile: "PROGRAMMERS.md",
    hostPermission: "https://school.programmers.co.kr/",
    contentMatch: "https://school.programmers.co.kr/"
  },
  swea: {
    displayName: "SWEA",
    docFile: "SWEA.md",
    hostPermission: "https://swexpertacademy.com/",
    contentMatch: "https://swexpertacademy.com/"
  }
} satisfies Record<
  CodingPlatform,
  { displayName: string; docFile: string; hostPermission: string; contentMatch: string }
>;

// 통째로 빠진 경우만 잡는다. 표시 이름이 한 번이라도 나오면 통과한다.
const PROSE_DOCS = [
  "docs/PRD.md",
  "docs/ARCHITECTURE.md",
  "docs/UI_GUIDE.md",
  "README.md",
  "PRIVACY.md",
  "SECURITY.md",
  "CONTEXT.md"
];

function read(path: string): string {
  return readFileSync(resolve(ROOT, path), "utf8");
}

interface Manifest {
  host_permissions: string[];
  content_scripts: Array<{ matches: string[]; js: string[] }>;
}

const manifest = JSON.parse(read("manifest.json")) as Manifest;

function tableRowsStartingWith(markdown: string, header: string): string[] {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.startsWith(header));
  if (start === -1) {
    return [];
  }
  const rows: string[] = [];
  for (const line of lines.slice(start)) {
    if (!line.startsWith("|")) {
      break;
    }
    rows.push(line);
  }
  return rows;
}

describe.each(CODING_PLATFORMS.map((platform) => [platform] as const))(
  "platform registration: %s",
  (platform) => {
    const meta = PLATFORM_META[platform];

    it("manifest.json의 host_permissions에 있다", () => {
      expect(
        manifest.host_permissions.some((host) => host.startsWith(meta.hostPermission)),
        `manifest.json host_permissions에 ${meta.hostPermission}* 가 없다`
      ).toBe(true);
    });

    it("manifest.json의 content_scripts matches에 있다", () => {
      // MAIN world bridge 항목(sweaEditorBridge.js)의 match로 통과하지 않도록
      // content/index.js 항목만 본다.
      const matches = manifest.content_scripts
        .filter((script) => script.js.includes("content/index.js"))
        .flatMap((script) => script.matches);
      expect(
        matches.some((match) => match.startsWith(meta.contentMatch)),
        `manifest.json의 content/index.js 항목 matches에 ${meta.contentMatch}... 가 없다`
      ).toBe(true);
    });

    it("docs/platforms/{X}.md가 있다", () => {
      expect(
        existsSync(resolve(ROOT, "docs/platforms", meta.docFile)),
        `docs/platforms/${meta.docFile} 파일이 없다`
      ).toBe(true);
    });

    it("docs/platforms/README.md의 플랫폼 목록 표에 있다", () => {
      const rows = tableRowsStartingWith(read("docs/platforms/README.md"), "| 플랫폼 | 문서 |");
      expect(
        rows.some(
          (row) => row.includes(`| ${meta.displayName} |`) && row.includes(`(${meta.docFile})`)
        ),
        `docs/platforms/README.md 플랫폼 목록 표에 ${meta.displayName} → ${meta.docFile} 행이 없다`
      ).toBe(true);
    });

    it("docs/platforms/README.md의 차이 표에 열이 있다", () => {
      const header = tableRowsStartingWith(read("docs/platforms/README.md"), "| 항목 |")[0] ?? "";
      const columns = header.split("|").map((cell) => cell.trim());
      expect(
        columns,
        `docs/platforms/README.md 차이 표 헤더(| 항목 | ... |)에 ${meta.displayName} 열이 없다`
      ).toContain(meta.displayName);
    });

    it("docs/MANUAL_VALIDATION.md 5절에 자동·수동 검증 링크가 있다", () => {
      const text = read("docs/MANUAL_VALIDATION.md");
      const start = text.indexOf("## 5. Coding Platform 검증");
      const end = text.indexOf("\n## ", start + 1);
      const section = text.slice(start, end === -1 ? undefined : end);
      expect(start, "docs/MANUAL_VALIDATION.md에 5절이 없다").toBeGreaterThanOrEqual(0);
      for (const anchor of ["자동-검증", "수동-검증"]) {
        expect(
          section.includes(`platforms/${meta.docFile}#${anchor}`),
          `docs/MANUAL_VALIDATION.md 5절에 platforms/${meta.docFile}#${anchor} 링크가 없다`
        ).toBe(true);
      }
    });

    it.each(PROSE_DOCS.map((doc) => [doc] as const))("%s에 표시 이름이 나온다", (doc) => {
      expect(
        read(doc).includes(meta.displayName),
        `${doc}에 ${meta.displayName}이(가) 한 번도 나오지 않는다`
      ).toBe(true);
    });
  }
);
