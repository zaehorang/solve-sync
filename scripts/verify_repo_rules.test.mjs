// verify_repo_rules.mjs의 규칙마다 실패해야 하는 입력과 통과해야 하는 입력을 둔다.
// 임시 폴더에 작은 저장소를 만들어 findViolations로 판정한다.

import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findViolations } from "./verify_repo_rules.mjs";

const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), "verify-repo-rules-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function violations(root, rule) {
  return findViolations(root).filter((message) => message.startsWith(`[${rule}] `));
}

describe("코드 폴더 안의 markdown", () => {
  const rule = "코드 폴더 안의 markdown";

  it("대문자 확장자와 .markdown도 잡는다", () => {
    const root = repo({ "src/a/notes.md": "", "src/b/NOTES.MD": "", "e2e/guide.markdown": "", "scripts/x/README.Md": "" });
    expect(violations(root, rule)).toHaveLength(4);
  });

  it("예외 없이 e2e/README.md도 잡는다", () => {
    expect(violations(repo({ "e2e/README.md": "" }), rule)).toEqual([expect.stringContaining("e2e/README.md")]);
  });

  it("docs/의 markdown은 통과한다", () => {
    expect(violations(repo({ "docs/a.md": "", "docs/E2E.md": "" }), rule)).toEqual([]);
  });

  it("규칙이 적용되지 않는 경로는 읽지 않는다", () => {
    const root = repo({ ".local/plan.md": "", ".claude/worktrees/w/src/a/notes.md": "", "src/a/x.ts": "" });
    // 이전 순회는 저장소 루트 전체를 돌아 읽을 수 없는 .local/ 폴더에서 EACCES로 죽었다.
    const locked = join(root, ".local/locked");
    mkdirSync(locked);
    chmodSync(locked, 0o000);
    try {
      expect(violations(root, rule)).toEqual([]);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it("최상위 검사 경로가 symlink면 따라가지 않는다", () => {
    const outside = repo({ "notes.md": "" });
    const root = repo({});
    symlinkSync(outside, join(root, "src"));
    // 이전에는 src symlink를 따라가 바깥 폴더의 notes.md를 src/notes.md로 잡았다.
    expect(violations(root, rule)).toEqual([]);
  });

  it("끊어진 symlink인 markdown도 잡는다", () => {
    const root = repo({ "src/a/x.ts": "" });
    symlinkSync("missing.md", join(root, "src/a/notes.md"));
    expect(violations(root, rule)).toEqual([expect.stringContaining("src/a/notes.md")]);
  });
});

describe("sibling test", () => {
  it("같은 디렉터리에 <모듈>.test.ts가 없는 로직 파일만 잡는다", () => {
    const root = repo({ "src/shared/a.ts": "", "src/shared/a.test.ts": "", "src/shared/c.d.ts": "", "src/background/b.ts": "" });
    expect(violations(root, "sibling test")).toEqual([expect.stringContaining("src/background/b.ts")]);
  });

  it("sibling test가 끊어진 symlink면 없다고 본다", () => {
    const root = repo({ "src/shared/a.ts": "" });
    symlinkSync("missing.test.ts", join(root, "src/shared/a.test.ts"));
    expect(violations(root, "sibling test")).toEqual([expect.stringContaining("src/shared/a.ts")]);
  });
});

describe("module 문서", () => {
  const rule = "module 문서";
  const index = (rows) => ["| 폴더 | 문서 | 설명 |", "|---|---|---|", ...rows].join("\n");

  it("문서 파일과 표 행이 없으면 둘 다 잡는다", () => {
    expect(violations(repo({ "src/a/x.ts": "", "docs/modules/README.md": index([]) }), rule)).toHaveLength(2);
  });

  it("표 칸 앞뒤 공백이 달라도 행을 찾는다", () => {
    const root = repo({
      "src/a/x.ts": "",
      "e2e/x.spec.ts": "",
      "docs/modules/a.md": "",
      "docs/modules/e2e.md": "",
      "docs/modules/README.md": index(["|`src/a`|[a.md](a.md)|설명|", "|  `e2e`  |  [e2e.md](e2e.md)  | 설명 |"])
    });
    expect(violations(root, rule)).toEqual([]);
  });

  it("module 문서가 끊어진 symlink면 없다고 본다", () => {
    const root = repo({ "src/a/x.ts": "", "docs/modules/README.md": index(["| `src/a` | [a.md](a.md) | 설명 |"]) });
    symlinkSync("missing.md", join(root, "docs/modules/a.md"));
    expect(violations(root, rule)).toEqual([expect.stringContaining("docs/modules/a.md가 없다")]);
  });

  it("fenced code block 안의 표 줄은 행으로 치지 않는다", () => {
    const readme = ["예시:", "", "```markdown", "| `src/a` | [a.md](a.md) | 설명 |", "```", "", index([])].join("\n");
    const root = repo({ "src/a/x.ts": "", "docs/modules/a.md": "", "docs/modules/README.md": readme });
    expect(violations(root, rule)).toEqual([expect.stringContaining("표에 행을 더한다")]);
  });

  it("4칸 이상 들여쓴 ```는 fence로 치지 않는다", () => {
    const readme = ["    ```", index(["| `src/a` | [a.md](a.md) | 설명 |"])].join("\n");
    const root = repo({ "src/a/x.ts": "", "docs/modules/a.md": "", "docs/modules/README.md": readme });
    expect(violations(root, rule)).toEqual([]);
  });

  it("칸 안의 \\|는 칸 구분자로 쓰지 않는다", () => {
    const root = repo({
      "src/a/x.ts": "",
      "docs/modules/a.md": "",
      "docs/modules/README.md": index(["| `src/a` | [a \\| b](a.md) | 설명 |"])
    });
    expect(violations(root, rule)).toEqual([]);
  });
});

describe("ADR 목록", () => {
  const rule = "ADR 목록";
  const good = [
    ["0001", "0001-a.md"],
    ["0002", "0002-b.md"]
  ];

  function adrRepo({ rows = good, holes = [], next = "0003", eol = "\n" } = {}) {
    const readme = [
      "# ADR",
      "",
      `**다음에 쓸 번호는 ${next}이다.**`,
      "",
      "## 목록",
      "",
      "| # | 결정 | 상태 |",
      "|---|---|---|",
      ...rows.map(([number, file]) => `| ${number} | [제목](${file}) | Accepted |`),
      "",
      "## 번호 구멍",
      "",
      ...holes.map((hole) => `**${hole} — 폐기했다.**`),
      ""
    ].join(eol);
    return repo({ "docs/adr/0001-a.md": "", "docs/adr/0002-b.md": "", "docs/adr/README.md": readme });
  }

  it("목록·구멍·다음 번호가 맞으면 통과한다", () => {
    expect(violations(adrRepo(), rule)).toEqual([]);
  });

  it("CRLF로 저장한 README도 통과한다", () => {
    expect(violations(adrRepo({ eol: "\r\n" }), rule)).toEqual([]);
  });

  it("행이 다른 번호의 파일을 가리키면 잡는다", () => {
    const rows = [
      ["0001", "0001-a.md"],
      ["0002", "0001-a.md"]
    ];
    expect(violations(adrRepo({ rows }), rule)).toEqual([expect.stringContaining("0002 행이 다른 번호의 파일 0001-a.md")]);
  });

  it("같은 번호의 행이 둘이면 잡는다", () => {
    expect(violations(adrRepo({ rows: [...good, ["0002", "0002-b.md"]] }), rule)).toEqual([
      expect.stringContaining("0002 행이 2개다")
    ]);
  });

  it("지금 번호 구멍에 적힌 번호를 다시 쓰면 잡는다", () => {
    expect(violations(adrRepo({ holes: ["0002"] }), rule)).toEqual([expect.stringContaining("\"번호 구멍\"에 적힌 번호")]);
  });
});

describe("Node 하한", () => {
  const rule = "Node 하한";
  // 실제 workflow처럼 jobs.<id>.steps[] 아래에 setup-node를 둔다. job마다 with 줄을 준다.
  // null이면 그 job의 setup-node에서 with를 뺀다.
  const workflow = (...withLines) =>
    [
      "name: CI",
      "on: pull_request",
      "jobs:",
      ...withLines.flatMap((lines, n) => [
        `  job${n + 1}:`,
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@v6",
        "      - name: Node.js 설정",
        "        uses: actions/setup-node@v6",
        ...(lines === null ? [] : ["        with:", ...lines.map((line) => `          ${line}`)]),
        "      - run: npm ci"
      ])
    ].join("\n");
  const nodeRepo = (engines, ciText) =>
    repo({
      "package.json": JSON.stringify(engines === undefined ? {} : { engines: { node: engines } }),
      ...(ciText === undefined ? {} : { ".github/workflows/ci.yml": ciText })
    });

  it("두 job의 setup-node가 모두 하한과 같으면 통과한다. 따옴표 키·값과 주석은 무시한다", () => {
    const ci = workflow(["node-version: 24", "cache: npm"], ['"node-version": \'24\' # 하한', "cache: npm"]);
    expect(violations(nodeRepo(">=24", ci), rule)).toEqual([]);
  });

  it("두 번째 job에 따옴표 키로 다른 버전을 적으면 잡는다", () => {
    const ci = workflow(["node-version: 24"], ['"node-version": 22']);
    expect(violations(nodeRepo(">=24", ci), rule)).toEqual([expect.stringContaining("(job job2)의 node-version은 22인데")]);
  });

  it("한 job의 setup-node에 node-version이 없으면 다른 job이 맞아도 잡는다", () => {
    expect(violations(nodeRepo(">=24", workflow(["node-version: 24"], ["cache: npm"])), rule)).toEqual([
      expect.stringContaining("(job job2)의 actions/setup-node에 with.node-version이 없다")
    ]);
    expect(violations(nodeRepo(">=24", workflow(["node-version: 24"], null)), rule)).toEqual([
      expect.stringContaining("(job job2)의 actions/setup-node에 with.node-version이 없다")
    ]);
  });

  it("sequence를 steps와 같은 열에 써도 step을 찾는다", () => {
    const ci = ["jobs:", "  a:", "    steps:", "    - uses: actions/setup-node@v6", "      with:", "        node-version: 22"].join("\n");
    expect(violations(nodeRepo(">=24", ci), rule)).toEqual([expect.stringContaining("node-version은 22인데")]);
  });

  it("flow style with는 해석하지 않고 잡는다", () => {
    const ci = ["jobs:", "  a:", "    steps:", "      - uses: actions/setup-node@v6", "        with: { node-version: 24 }"].join("\n");
    expect(violations(nodeRepo(">=24", ci), rule)).toEqual([expect.stringContaining("flow style")]);
  });

  it("engines 하한만 올리고 ci.yml을 두면 모든 job을 잡는다", () => {
    expect(violations(nodeRepo(">=26", workflow(["node-version: 24"], ["node-version: 24"])), rule)).toHaveLength(2);
  });

  it("engines가 없거나 >= 하나가 아니면 잡는다", () => {
    const ci = workflow(["node-version: 24"]);
    expect(violations(nodeRepo(undefined, ci), rule)).toEqual([expect.stringContaining("engines.node")]);
    expect(violations(nodeRepo("^24 || ^26", ci), rule)).toEqual([expect.stringContaining("engines.node")]);
  });

  it("ci.yml이 없거나 setup-node step이 없으면 잡는다", () => {
    expect(violations(nodeRepo(">=24"), rule)).toEqual([expect.stringContaining("ci.yml가 없다")]);
    expect(violations(nodeRepo(">=24", "jobs: {}"), rule)).toEqual([expect.stringContaining("setup-node step이 없다")]);
  });

  it("workflows 폴더가 symlink면 ci.yml을 읽지 않는다", () => {
    const outside = repo({ "ci.yml": workflow(["node-version: 24"]) });
    const root = nodeRepo(">=24");
    mkdirSync(join(root, ".github"));
    symlinkSync(outside, join(root, ".github/workflows"));
    expect(violations(root, rule)).toEqual([expect.stringContaining("ci.yml가 없다")]);
  });

  it("package.json이 없는 트리는 검사하지 않는다", () => {
    expect(violations(repo({ "src/a/x.ts": "" }), rule)).toEqual([]);
  });
});
