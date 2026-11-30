import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CodingPlatform } from "../../src/shared/types";
import { submitForGrading, writeCode, type EgoPage, type PageOp } from "./pageOps";
import { DEFAULT_STATE_DIR, readRunState, writeRunState, type RunState } from "./runState";
import { issueTicket } from "./submitGate";

const NONCE = "ego-qa-0123456789abcdef";
const CODE = `print(1)\n# ${NONCE}\n`;
const NOW = new Date();

/** 가짜 page. `pageScript`의 `op`에 응답하고 누른 selector를 기록한다. 누르는 순간의 실행 상태도 남긴다. */
class FakePage implements EgoPage {
  readonly clicks: string[] = [];
  readonly stateAtClick: (RunState | null)[] = [];
  editorCode: string;
  language: string;
  location: string;
  /** setValue가 되돌아가는 횟수(page의 저장된 풀이 복원 흉내). */
  revertWrites = 0;
  sweaOutput = { errors: [] as string[], printed: [] as string[] };
  popups: string[] = [];
  rateLimit = { fresh: false, running: false };
  textarea: string | null = null;

  constructor(
    readonly platform: CodingPlatform,
    init: { code: string; language: string; url: string },
    readonly stateFile: () => RunState | null
  ) {
    this.editorCode = init.code;
    this.language = init.language;
    this.location = init.url;
  }

  async goto(url: string): Promise<void> {
    this.location = url;
  }
  async url(): Promise<string> {
    return this.location;
  }
  async waitForSelector(): Promise<void> {}
  async waitForFunction(): Promise<void> {}
  async waitForTimeout(): Promise<void> {}
  async fill(): Promise<void> {}
  async selectOption(): Promise<void> {}
  async click(selector: string): Promise<void> {
    this.clicks.push(selector);
    this.stateAtClick.push(this.stateFile());

    if (selector === "#btnf_proposal") {
      this.popups = ["제출 가능 횟수가 1회 감소합니다. 정말로 제출하시겠습니까?확인취소"];
    }
  }
  async evaluate<A, R>(_fn: (arg: A) => R, arg: A): Promise<Awaited<R>> {
    return this.answer(arg as unknown as PageOp) as Awaited<R>;
  }

  private answer(op: PageOp): unknown {
    switch (op.op) {
      case "readCode":
        return this.editorCode;
      case "writeCode":
        if (this.revertWrites > 0) {
          this.revertWrites -= 1;
        } else {
          this.editorCode = op.code;
        }

        return true;
      case "readLanguage":
        return this.language;
      case "programmersModal":
        return { shown: false, title: null };
      case "popupTexts":
        return this.popups;
      case "sweaPrepareRun":
        return 1;
      case "sweaRunOutput":
        return this.sweaOutput;
      case "leetcodeRateLimit":
        return this.rateLimit;
      case "programmersTextarea":
        return this.textarea;
      default:
        throw new Error(`테스트가 모르는 op: ${op.op}`);
    }
  }
}

let repoRoot: string;
let stateDir: string;

beforeEach(() => {
  repoRoot = mkdtempSync(join(tmpdir(), "ego-pageops-"));
  stateDir = join(repoRoot, DEFAULT_STATE_DIR);
});

afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

function seed(platform: CodingPlatform, withTicket = true): { runId: string; ticket: string } {
  const runId = `${platform}-202611301200-ab12`;
  const state: RunState = {
    runId,
    platform,
    repository: "o/r",
    branch: "e2e/run-1800000000000-123e4567-e89b-12d3-a456-426614174000",
    baseSha: "base",
    nonce: NONCE,
    startedAt: NOW.toISOString(),
    buildId: "abc1234 src=0 dist=0",
    confirmedAt: NOW.toISOString(),
    confirmedAutoSync: true
  };
  const issued = issueTicket(state, { stage: "accepted-primary", code: CODE, ticketId: "t1", now: NOW });

  if (!issued.ok) {
    throw new Error(issued.reason);
  }

  writeRunState(stateDir, withTicket ? issued.state : state);

  return { runId, ticket: "t1" };
}

const read = (runId: string) => (): RunState | null => readRunState(stateDir, runId);

describe("submitForGrading", () => {
  it("허가가 맞으면 기록을 쓴 **뒤에** Submit을 한 번 누른다", async () => {
    const { runId, ticket } = seed("leetcode");
    const page = new FakePage("leetcode", { code: CODE, language: "python3", url: "https://leetcode.com/problems/two-sum/description/" }, read(runId));
    const receipt = await submitForGrading(page, { repoRoot, runId, ticket });

    expect(page.clicks).toEqual(['loc=css:button[aria-label="Submit"]']);
    expect(page.stateAtClick[0]?.submissions?.map((record) => record.stage)).toEqual(["accepted-primary"]);
    expect(page.stateAtClick[0]?.ticket).toBeUndefined();
    expect(receipt).toMatchObject({ stage: "accepted-primary", submissionNumber: 1, lines: 3 });
    expect(receipt.judgeArgs).toBe(`--run ${runId} --stage accepted-primary --problem 1 --lines 3 --code-hash ${receipt.codeHash}`);

    // 같은 허가로 다시 누르지 못한다.
    await expect(submitForGrading(page, { repoRoot, runId, ticket })).rejects.toThrow("제출하지 않는다");
    expect(page.clicks).toHaveLength(1);
  });

  it.each([
    ["허가가 없다", { ticket: "missing" }, {}],
    ["editor가 다른 code를 들고 있다", {}, { code: `print(2)\n# ${NONCE}\n` }],
    ["언어가 다르다", {}, { language: "java" }],
    ["다른 문제의 page다", {}, { url: "https://leetcode.com/problems/add-two-integers/" }]
  ])("%s면 누르지 않는다", async (_name, grantPatch, pagePatch) => {
    const { runId, ticket } = seed("leetcode");
    const page = new FakePage(
      "leetcode",
      { code: CODE, language: "python3", url: "https://leetcode.com/problems/two-sum/", ...pagePatch },
      read(runId)
    );

    await expect(submitForGrading(page, { repoRoot, runId, ticket, ...grantPatch })).rejects.toThrow("제출하지 않는다");
    expect(page.clicks).toEqual([]);
    expect(readRunState(stateDir, runId).submissions).toBeUndefined();
  });

  it("LeetCode가 rate limit 문구를 띄우고 있으면 누르지 않고 허가도 쓰지 않는다", async () => {
    const { runId, ticket } = seed("leetcode");
    const page = new FakePage("leetcode", { code: CODE, language: "python3", url: "https://leetcode.com/problems/two-sum/" }, read(runId));

    page.rateLimit = { fresh: true, running: false };

    await expect(submitForGrading(page, { repoRoot, runId, ticket })).rejects.toThrow("rate limit");
    expect(page.clicks).toEqual([]);
    expect(readRunState(stateDir, runId).ticket?.id).toBe(ticket);
  });

  it("Programmers는 textarea#code가 허가한 code를 따라오기 전에는 누르지 않는다", async () => {
    const { runId, ticket } = seed("programmers");
    const page = new FakePage(
      "programmers",
      { code: CODE, language: "python3", url: "https://school.programmers.co.kr/learn/courses/30/lessons/120804?language=python3" },
      read(runId)
    );

    page.textarea = "print(0)\n";
    await expect(submitForGrading(page, { repoRoot, runId, ticket })).rejects.toThrow("textarea#code");
    expect(page.clicks).toEqual([]);

    page.textarea = CODE;
    await submitForGrading(page, { repoRoot, runId, ticket });
    expect(page.clicks).toEqual(["#submit-code"]);
  });

  it("SWEA는 Run이 예제와 다르면 제출 버튼을 누르지 않는다", async () => {
    const { runId, ticket } = seed("swea");
    const page = new FakePage(
      "swea",
      { code: CODE, language: "Y", url: "https://swexpertacademy.com/main/solvingProblem/solvingProblem.do?contestProbId=AV134DPqAA8CFAYh" },
      read(runId)
    );

    // 기준 문제는 저장소 fixture의 예제를 쓴다. 이 테스트의 repoRoot에는 없으므로 만든다.
    const { mkdirSync, writeFileSync } = await import("node:fs");

    mkdirSync(join(repoRoot, "e2e/fixtures/solutions"), { recursive: true });
    writeFileSync(join(repoRoot, "e2e/fixtures/solutions/swea.sample.txt"), "1\n");
    writeFileSync(join(repoRoot, "e2e/fixtures/solutions/swea.sample.out"), "#1 3\n");
    page.sweaOutput = { errors: [], printed: ["#1 4"] };

    await expect(submitForGrading(page, { repoRoot, runId, ticket })).rejects.toThrow("Run 출력이 예제 정답과 다르다");
    expect(page.clicks).toEqual(["a[data-qa-run]"]);

    // 예제와 같으면 Run → 제출 → 확인 popup 순서로 누른다.
    page.sweaOutput = { errors: [], printed: ["#1 3"] };

    const receipt = await submitForGrading(page, { repoRoot, runId, ticket });

    expect(page.clicks).toEqual(["a[data-qa-run]", "a[data-qa-run]", "#btnf_proposal", ".popup_layer.show .btn_blue"]);
    expect(receipt.dryRun).toEqual({ matches: true });
  });
});

describe("writeCode", () => {
  it("page가 저장된 풀이로 되돌리면 다시 쓰고, 원문 없이 줄 수·hash로 보고한다", async () => {
    const page = new FakePage("programmers", { code: "old", language: "python3", url: "https://school.programmers.co.kr/" }, () => null);

    page.revertWrites = 1;

    const result = await writeCode(page, "programmers", CODE);

    expect(result).toMatchObject({ same: true, attempts: 2, lines: 3, localLines: 3, language: "python3" });
    expect(JSON.stringify(result)).not.toContain("print");
  });

  it("세 번 모두 되돌아가면 same이 false다", async () => {
    const page = new FakePage("swea", { code: "old", language: "Y", url: "https://swexpertacademy.com/" }, () => null);

    page.revertWrites = 3;

    expect(await writeCode(page, "swea", CODE)).toMatchObject({ same: false, attempts: 3 });
  });
});
