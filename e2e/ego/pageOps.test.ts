import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CodingPlatform } from "../../src/shared/types";
import {
  dismissVerdict,
  observeExtension,
  openProblem,
  runStage,
  submitForGrading,
  waitForVerdict,
  writeCode,
  type EgoPage,
  type ExtOp,
  type PageOp
} from "./pageOps";
import { readRunState, writeRunState, type ExtensionObservation, type RunState } from "./runState";
import { readApproval, writeApproval, type StorePaths } from "./stateStore";
import { issueTicket } from "./submitGate";

/* 가짜 page는 `pageScript`를 실행하지 않고 `op`에 답한다. selector의 근거가 아니라, 판단과 순서
 * (무엇을 확인하고 언제 누르는가)를 검사한다. */

const NONCE = "ego-qa-0123456789abcdef";
const CODE = `print(1)\n# ${NONCE}\n`;
const OTHER = `print(9)\n# ${NONCE}\n`;
const BRANCH = "e2e/run-1800000000000-123e4567-e89b-12d3-a456-426614174000";
const BUILD = "abc1234 src=0 dist=0";
const SPACE = 14;
const SUBMIT_SELECTORS = new Set(['loc=css:button[aria-label="Submit"]', "#submit-code", '.popup_layer.show[data-ego-popup="submit-confirm"] .btn_blue']);
const SWEA_URL = "https://swexpertacademy.com/main/solvingProblem/solvingProblem.do?contestProbId=AV134DPqAA8CFAYh";
const LC_URL = "https://leetcode.com/problems/two-sum/";
const PG_URL = "https://school.programmers.co.kr/learn/courses/30/lessons/120804?language=python3";
const SUBMIT_CONFIRM = "제출 가능 횟수가 1회 감소합니다. 정말로 제출하시겠습니까?확인취소";
const LANGUAGE_POPUP = "언어 변경 시 작성 중인 코드가 지워집니다. 변경하시겠습니까?확인취소";

/** 가짜 문제 page. 누른 selector와, 실제 채점이 되는 click에서 editor가 들고 있던 code를 남긴다. */
class FakePage implements EgoPage {
  readonly clicks: string[] = [];
  /** 채점이 된 click(guard를 통과했거나 guard가 없던 채점 click)의 그때 editor code. */
  readonly codeAtSubmit: string[] = [];
  readonly stateAtSubmit: (RunState | null)[] = [];
  spaceId: number = SPACE;
  editorCode: string;
  language: string;
  location: string;
  revertWrites = 0;
  sweaOutput = { errors: [] as string[], printed: [] as string[] };
  popups: string[] = [];
  marked = new Map<string, number>();
  rateLimit = { fresh: false, running: false };
  textarea: string | null = null;
  /** SWEA editor가 DOM에 그린 `.CodeMirror-line` 수. `null`이면 editor host가 없다. */
  renderedLines: unknown = 1;
  verdictText: string | null = null;
  /** 설정하면 `leetcodeVerdictTexts`가 이 목록을 그대로 돌려준다(여러 h3 후보). */
  verdictTexts: string[] | null = null;
  toast: { id: number; state: string } | null = null;
  guard: { selector: string; code: string; language: string } | null = null;
  guardResult: { result: string; reason?: string } | null = null;
  onOp: ((op: PageOp) => void) | null = null;
  readonly platform: CodingPlatform;
  readonly stateFile: () => RunState | null;

  constructor(platform: CodingPlatform, init: { code: string; language: string; url: string }, stateFile: () => RunState | null = () => null) {
    this.platform = platform;
    this.stateFile = stateFile;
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

    if (selector === "#modal-dialog button.close") {
      this.verdictText = null;
    }

    if (selector === "#btnf_proposal" && this.guardPasses(selector)) {
      this.popups = [SUBMIT_CONFIRM];
    }

    if (SUBMIT_SELECTORS.has(selector) && this.guardPasses(selector)) {
      this.codeAtSubmit.push(this.editorCode);
      this.stateAtSubmit.push(this.stateFile());
      this.popups = [];
      this.verdictText = this.platform === "swea" ? "축하합니다. Pass입니다.제출이 완료되었습니다.확인닫기" : "Accepted";

      if (this.platform === "leetcode") {
        this.location = "https://leetcode.com/problems/two-sum/submissions/1/";
      }
    }
  }
  async evaluate<A, R>(_fn: (arg: A) => R, arg: A): Promise<Awaited<R>> {
    return this.answer(arg as unknown as PageOp) as Awaited<R>;
  }

  /** page 안 guard를 흉내 낸다: 버튼을 누르는 순간 code·언어가 guard에 단 값과 같은지. */
  private guardPasses(selector: string): boolean {
    const css = selector.replace(/^loc=css:/u, "");

    if (this.guard === null || this.guard.selector !== css) {
      return this.guard === null;
    }

    const reason = this.editorCode !== this.guard.code ? "code" : this.language !== this.guard.language ? "language" : null;

    this.guardResult = reason === null ? { result: "passed" } : { result: "blocked", reason };
    this.guard = null;

    return reason === null;
  }

  private shownPopups(): string[] {
    return this.verdictText !== null && this.platform === "swea" ? [...this.popups, this.verdictText] : this.popups;
  }

  private answer(op: PageOp): unknown {
    this.onOp?.(op);

    switch (op.op) {
      case "loggedIn":
        return true;
      case "hasTour":
        return false;
      case "bodyText":
        return "제출횟수 25 / 99";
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
        return { shown: this.verdictText !== null && this.platform === "programmers", title: "정답입니다!", fresh: true };
      case "popupTexts":
        return this.shownPopups();
      case "markPopup":
        if (this.shownPopups()[op.index] !== op.text) {
          return false;
        }

        this.marked.set(op.kind, op.index);

        return true;
      case "sweaPrepareRun":
        return 1;
      case "sweaRunDone":
        return true;
      case "sweaRunOutput":
        return this.sweaOutput;
      case "leetcodeRateLimit":
        return this.rateLimit;
      case "programmersTextarea":
        return this.textarea;
      case "renderedLines":
        return this.renderedLines;
      case "editorLines":
        return this.editorCode.split("\n").length;
      case "leetcodeVerdictTexts":
        return this.verdictTexts ?? (this.verdictText === null ? [] : [this.verdictText]);
      case "toast":
        return this.toast;
      case "exists":
        return true;
      case "sweaContestProbId":
        return new URL(this.location).searchParams.get("contestProbId");
      case "markLeetcodeResult":
        return true;
      case "markModalTitle":
        return true;
      case "armGuard":
        this.guard = { selector: op.selector, code: op.code ?? this.editorCode, language: op.language ?? this.language };
        this.guardResult = { result: "armed" };

        return true;
      case "guardResult": {
        const result = this.guardResult;

        this.guard = null;
        this.guardResult = null;

        return result;
      }
      default:
        throw new Error(`테스트가 모르는 op: ${op.op}`);
    }
  }
}

/** 가짜 확장 page. settings·Sync History·identity에 답한다. */
class FakeExt implements EgoPage {
  readonly spaceId: number = SPACE;
  settings = {
    autoSyncEnabled: true,
    isGithubConnected: true,
    syncRepository: { fullName: "o/r" } as object | null,
    syncBranch: { name: BRANCH } as object | null
  };
  history: { id: string; status: string; codingPlatform: string }[] = [];
  appAccess = true;
  buildId = BUILD;

  async goto(): Promise<void> {}
  async url(): Promise<string> {
    return "chrome-extension://ext/options/index.html";
  }
  async waitForSelector(): Promise<void> {}
  async waitForFunction(): Promise<void> {}
  async waitForTimeout(): Promise<void> {}
  async fill(): Promise<void> {}
  async selectOption(): Promise<void> {}
  async click(): Promise<void> {}
  async evaluate<A, R>(_fn: (arg: A) => R, arg: A): Promise<Awaited<R>> {
    const op = arg as unknown as ExtOp;

    if (op.op === "identity") {
      return { id: "ext", buildId: this.buildId } as Awaited<R>;
    }

    const message = op.message as { type: string };
    const reply =
      message.type === "settings:read"
        ? { ok: true, data: this.settings }
        : message.type === "sync-history:read"
          ? { ok: true, data: this.history }
          : message.type === "github:branches:list"
            ? { ok: this.appAccess, data: [{ name: BRANCH }] }
            : { ok: this.appAccess };

    return reply as Awaited<R>;
  }
}

let repoRoot: string;
let paths: StorePaths;

beforeEach(() => {
  repoRoot = mkdtempSync(join(tmpdir(), "ego-pageops-"));
  paths = { stateDir: join(repoRoot, ".local/ego-qa"), approvalDir: join(repoRoot, "approvals"), lockPath: join(repoRoot, "ego-qa.lock") };
  mkdirSync(join(repoRoot, "e2e/fixtures/solutions"), { recursive: true });
  writeFileSync(join(repoRoot, "e2e/fixtures/solutions/swea.sample.txt"), "1\n");
  writeFileSync(join(repoRoot, "e2e/fixtures/solutions/swea.sample.out"), "#1 3\n");
});

afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

const observation = (patch: Partial<ExtensionObservation> = {}): ExtensionObservation => ({
  repository: "o/r",
  branch: BRANCH,
  autoSync: true,
  githubConnected: true,
  appAccess: true,
  extensionId: "ext",
  buildId: BUILD,
  spaceId: SPACE,
  observedAt: new Date().toISOString(),
  ...patch
});

interface Seeded {
  readonly runId: string;
  readonly grant: { repoRoot: string; runId: string; ticket: string; paths: StorePaths };
}

/** 승인·관찰·확인이 끝난 run에 accepted-primary 허가 하나를 발급한 상태. */
function seed(platform: CodingPlatform, sweaUsed = 25): Seeded {
  const runId = `${platform}-202611301200-ab12`;
  const approvalId = `ap-${platform}-202611301200-ab12`;
  const now = new Date();
  const approval = {
    approvalId,
    platform,
    cap: 6,
    createdAt: now.toISOString(),
    submissions: [],
    ...(platform === "swea" ? { sweaCounts: { AV134DPqAA8CFAYh: sweaUsed, AV5QSEhaA5sDFAUq: 1 } } : {})
  };
  const state: RunState = {
    runId,
    platform,
    repository: "o/r",
    branch: BRANCH,
    baseSha: "base",
    nonce: NONCE,
    startedAt: now.toISOString(),
    buildId: BUILD,
    approvalId,
    observation: observation({ observedAt: now.toISOString() }),
    confirmedAt: now.toISOString(),
    confirmedAutoSync: true
  };
  const issued = issueTicket(state, { stage: "accepted-primary", code: CODE, ticketId: "t1", now, approval });

  if (!issued.ok) {
    throw new Error(issued.reason);
  }

  writeApproval(paths.approvalDir, approval);
  writeRunState(paths.stateDir, issued.state);

  return { runId, grant: { repoRoot, runId, ticket: "t1", paths } };
}

const read = (runId: string) => (): RunState | null => readRunState(paths.stateDir, runId);

describe("submitForGrading", () => {
  it("허가가 맞으면 기록을 쓴 **뒤에** Submit을 한 번 누르고, 결과·관찰을 남긴다", async () => {
    const { runId, grant } = seed("leetcode");
    const page = new FakePage("leetcode", { code: CODE, language: "python3", url: LC_URL }, read(runId));
    const ext = new FakeExt();

    page.onOp = (op) => {
      // 제출 뒤 확장이 synced 항목을 남긴다.
      if (op.op === "toast" && page.codeAtSubmit.length > 0) {
        ext.history = [{ id: "h1", status: "synced", codingPlatform: "leetcode" }];
      }
    };

    const receipt = await submitForGrading(page, ext, grant);

    expect(page.clicks).toEqual(['loc=css:button[aria-label="Submit"]']);
    expect(page.stateAtSubmit[0]?.submissions?.map((record) => record.stage)).toEqual(["accepted-primary"]);
    expect(page.stateAtSubmit[0]?.ticket).toBeUndefined();
    expect(receipt).toMatchObject({ stage: "accepted-primary", submissionNumber: 1, approvalSubmissionNumber: 1, lines: 3, verdict: "accepted" });
    expect(receipt.judgeArgs).toBe(`--run ${runId} --stage accepted-primary --problem 1 --lines 3 --code-hash ${receipt.codeHash}`);
    expect(readApproval(paths.approvalDir, "ap-leetcode-202611301200-ab12").submissions).toHaveLength(1);
    expect(readRunState(paths.stateDir, runId).observations?.at(-1)).toMatchObject({
      stage: "accepted-primary",
      verdict: "accepted",
      newHistory: ["leetcode:synced"]
    });

    // 같은 허가로 다시 누르지 못한다.
    await expect(submitForGrading(page, ext, grant)).rejects.toThrow("제출하지 않는다");
    expect(page.codeAtSubmit).toHaveLength(1);
  });

  type ExtPatch = { autoSync?: boolean; branch?: string; github?: boolean; appAccess?: boolean; buildId?: string };

  it.each<[string, { ticket?: string }, { code?: string; language?: string; url?: string }, ExtPatch]>([
    ["허가가 없다", { ticket: "missing" }, {}, {}],
    ["editor가 다른 code를 들고 있다", {}, { code: OTHER }, {}],
    ["언어가 다르다", {}, { language: "java" }, {}],
    ["다른 문제의 page다", {}, { url: "https://leetcode.com/problems/add-two-integers/" }, {}],
    ["확장에서 Auto Sync가 꺼졌다", {}, {}, { autoSync: false }],
    ["확장의 Sync Branch가 바뀌었다", {}, {}, { branch: "main" }],
    ["확장의 GitHub 연결이 끊겼다", {}, {}, { github: false }],
    ["확장 token으로 저장소를 못 읽는다", {}, {}, { appAccess: false }],
    ["확장이 다른 빌드다", {}, {}, { buildId: "other" }]
  ])("%s면 누르지 않는다", async (_name, grantPatch, pagePatch, extPatch) => {
    const { runId, grant } = seed("leetcode");
    const page = new FakePage("leetcode", { code: CODE, language: "python3", url: LC_URL, ...pagePatch }, read(runId));
    const ext = new FakeExt();

    if (extPatch.autoSync !== undefined) ext.settings.autoSyncEnabled = extPatch.autoSync;
    if (extPatch.branch !== undefined) ext.settings.syncBranch = { name: extPatch.branch };
    if (extPatch.github !== undefined) ext.settings.isGithubConnected = extPatch.github;
    if (extPatch.appAccess !== undefined) ext.appAccess = extPatch.appAccess;
    if (extPatch.buildId !== undefined) ext.buildId = extPatch.buildId;

    await expect(submitForGrading(page, ext, { ...grant, ...grantPatch })).rejects.toThrow("제출하지 않는다");
    expect(page.codeAtSubmit).toEqual([]);
    expect(readRunState(paths.stateDir, runId).submissions).toBeUndefined();
  });

  it("문제 page가 확장 page와 다른 TaskSpace(=다른 profile일 수 있다)면 누르지 않는다", async () => {
    const { runId, grant } = seed("leetcode");
    const page = new FakePage("leetcode", { code: CODE, language: "python3", url: LC_URL }, read(runId));

    page.spaceId = 99;

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("TaskSpace");
    expect(page.codeAtSubmit).toEqual([]);
  });

  it("LeetCode가 rate limit 문구를 띄우고 있으면 누르지 않고 허가도 쓰지 않는다", async () => {
    const { runId, grant } = seed("leetcode");
    const page = new FakePage("leetcode", { code: CODE, language: "python3", url: LC_URL }, read(runId));

    page.rateLimit = { fresh: true, running: false };

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("rate limit");
    expect(page.clicks).toEqual([]);
    expect(readRunState(paths.stateDir, runId).ticket?.id).toBe("t1");
  });

  it("Programmers는 textarea#code가 허가한 code를 따라오기 전에는 누르지 않는다", async () => {
    const { runId, grant } = seed("programmers");
    const page = new FakePage("programmers", { code: CODE, language: "python3", url: PG_URL }, read(runId));

    page.textarea = "print(0)\n";
    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("textarea#code");
    expect(page.clicks).toEqual([]);

    page.textarea = CODE;
    await submitForGrading(page, new FakeExt(), grant);
    // 제출 뒤 결과 modal을 닫는다.
    expect(page.clicks).toEqual(["#submit-code", "#modal-dialog button.close"]);
  });

  it("SWEA는 Run이 예제와 다르면 누르지 않고, 같으면 Run → 제출 → 채점 확인 → 결과 닫기 순서로 자기 popup만 누른다", async () => {
    const { runId, grant } = seed("swea");
    const page = new FakePage("swea", { code: CODE, language: "Y", url: SWEA_URL }, read(runId));

    page.sweaOutput = { errors: [], printed: ["#1 4"] };
    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("Run 출력이 예제 정답과 다르다");
    expect(page.clicks).toEqual(["a[data-qa-run]"]);

    page.sweaOutput = { errors: [], printed: ["#1 3"] };

    const receipt = await submitForGrading(page, new FakeExt(), grant);

    expect(page.clicks).toEqual([
      "a[data-qa-run]",
      "a[data-qa-run]",
      "#btnf_proposal",
      '.popup_layer.show[data-ego-popup="submit-confirm"] .btn_blue',
      '.popup_layer.show[data-ego-popup="verdict"] .btn_blue'
    ]);
    expect(receipt.dryRun).toEqual({ matches: true });
    expect(page.codeAtSubmit).toEqual([CODE]);
  });

  it("SWEA는 누르기 전에 제출 직전 렌더 줄 수를 넣은 줄 수와 함께 제출 기록에 남긴다", async () => {
    const { runId, grant } = seed("swea");
    const page = new FakePage("swea", { code: CODE, language: "Y", url: SWEA_URL }, read(runId));

    page.sweaOutput = { errors: [], printed: ["#1 3"] };
    page.renderedLines = 2;

    const receipt = await submitForGrading(page, new FakeExt(), grant);

    expect(page.stateAtSubmit[0]?.submissions?.[0]).toMatchObject({ lines: 3, renderedLines: 2 });
    expect(receipt).toMatchObject({ lines: 3, renderedLines: 2 });
  });

  it("SWEA 기준 Python 단계에서 전부 렌더됐거나 렌더 줄 수를 읽지 못하면 허가를 쓰지 않고 누르지 않는다", async () => {
    // 1.5·"2"·NaN은 page가 숫자 아닌 값을 돌려준 경우다. 양의 정수가 아니면 읽지 못한 것으로 본다.
    for (const rendered of [3, 0, null, 1.5, "2", Number.NaN]) {
      const { runId, grant } = seed("swea");
      const page = new FakePage("swea", { code: CODE, language: "Y", url: SWEA_URL }, read(runId));

      page.sweaOutput = { errors: [], printed: ["#1 3"] };
      page.renderedLines = rendered;

      await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("제출하지 않는다");
      expect(page.codeAtSubmit).toEqual([]);
      expect(readRunState(paths.stateDir, runId).ticket?.id).toBe("t1");
    }
  });

  it("SWEA가 아니면 렌더 줄 수를 기록하지 않는다", async () => {
    const { runId, grant } = seed("programmers");
    const page = new FakePage("programmers", { code: CODE, language: "python3", url: PG_URL }, read(runId));

    page.textarea = CODE;

    const receipt = await submitForGrading(page, new FakeExt(), grant);

    expect(page.stateAtSubmit[0]?.submissions?.[0]).not.toHaveProperty("renderedLines");
    expect(receipt.renderedLines).toBeNull();
  });

  it("SWEA 제출횟수가 승인 당시 값 + 승인의 제출 수와 다르면 누르지 않는다", async () => {
    const { runId, grant } = seed("swea", 24);
    const page = new FakePage("swea", { code: CODE, language: "Y", url: SWEA_URL }, read(runId));

    page.sweaOutput = { errors: [], printed: ["#1 3"] };
    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("SWEA 제출횟수");
    expect(page.codeAtSubmit).toEqual([]);
  });
});

describe("observeExtension", () => {
  it("확장 page에서 직접 읽은 설정을 상태 파일에 남긴다", async () => {
    const { runId, grant } = seed("leetcode");
    const ext = new FakeExt();

    ext.settings.autoSyncEnabled = false;

    const observed = await observeExtension(ext, grant);

    expect(observed).toMatchObject({ repository: "o/r", branch: BRANCH, autoSync: false, appAccess: true, extensionId: "ext", buildId: BUILD, spaceId: SPACE });
    expect(readRunState(paths.stateDir, runId).observation).toEqual(observed);
  });
});

describe("runStage", () => {
  it("Run 결과와 새 toast·Sync History 없음을 관찰로 남긴다", async () => {
    const { runId, grant } = seed("swea");
    const page = new FakePage("swea", { code: CODE, language: "Y", url: SWEA_URL }, read(runId));

    page.sweaOutput = { errors: [], printed: ["#1 3"] };

    expect(await runStage(page, new FakeExt(), grant)).toMatchObject({ stage: "run", ran: true, sampleMatches: true, newToasts: [], newHistory: [] });
    expect(readRunState(paths.stateDir, runId).observations?.at(-1)?.stage).toBe("run");
  });

  it("Run 뒤 새 toast가 생기면 관찰에 남는다", async () => {
    const { grant } = seed("swea");
    const page = new FakePage("swea", { code: CODE, language: "Y", url: SWEA_URL });

    page.sweaOutput = { errors: [], printed: ["#1 3"] };
    page.onOp = (op) => {
      if (op.op === "sweaRunOutput") {
        page.toast = { id: 1, state: "syncing" };
      }
    };

    expect((await runStage(page, new FakeExt(), grant)).newToasts).toEqual(["syncing"]);
  });
});

describe("writeCode", () => {
  it("page가 저장된 풀이로 되돌리면 다시 쓰고, 원문 없이 줄 수·hash로 보고한다", async () => {
    const page = new FakePage("programmers", { code: "old", language: "python3", url: PG_URL });

    page.revertWrites = 1;

    const result = await writeCode(page, "programmers", CODE);

    expect(result).toMatchObject({ same: true, attempts: 2, lines: 3, localLines: 3, language: "python3" });
    expect(JSON.stringify(result)).not.toContain("print");
  });

  it("세 번 모두 되돌아가면 same이 false다", async () => {
    const page = new FakePage("swea", { code: "old", language: "Y", url: SWEA_URL });

    page.revertWrites = 3;

    expect(await writeCode(page, "swea", CODE)).toMatchObject({ same: false, attempts: 3 });
  });
});

describe("리뷰 blocker 재현", () => {
  it("1: 같은 허가로 겹쳐 부르면 한 번만 누른다", async () => {
    const { runId, grant } = seed("leetcode");
    const page = new FakePage("leetcode", { code: CODE, language: "python3", url: LC_URL }, read(runId));
    const results = await Promise.allSettled([submitForGrading(page, new FakeExt(), grant), submitForGrading(page, new FakeExt(), grant)]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(page.codeAtSubmit).toHaveLength(1);
    expect(readRunState(paths.stateDir, runId).submissions).toHaveLength(1);
  });

  it("LeetCode 채점 click 전에 앞 결과 node에 표식을 단다", async () => {
    const { runId, grant } = seed("leetcode");
    const page = new FakePage("leetcode", { code: CODE, language: "python3", url: LC_URL }, read(runId));
    const ops: string[] = [];

    page.onOp = (op) => ops.push(op.op);
    await submitForGrading(page, new FakeExt(), grant);
    expect(ops.indexOf("markLeetcodeResult")).toBeGreaterThanOrEqual(0);
    expect(ops.indexOf("markLeetcodeResult")).toBeLessThan(ops.indexOf("armGuard"));
  });

  it("2: SWEA 결과 닫기는 채점 확인 popup을 누르지 않는다", async () => {
    const page = new FakePage("swea", { code: CODE, language: "Y", url: SWEA_URL });

    page.popups = [SUBMIT_CONFIRM];
    await dismissVerdict(page, "swea");
    expect(page.clicks).toEqual([]);
  });

  it("2: SWEA 언어 변경은 언어 변경 popup이 아닌 popup을 누르지 않는다", async () => {
    const page = new FakePage("swea", { code: CODE, language: "Y", url: SWEA_URL });

    page.popups = [SUBMIT_CONFIRM];
    await openProblem(page, "swea", "primary", "java").catch(() => undefined);
    expect(page.clicks.filter((selector) => selector.includes("btn_blue"))).toEqual([]);

    // 언어 변경 popup이면 그것만 누른다.
    page.popups = [SUBMIT_CONFIRM, LANGUAGE_POPUP];
    await openProblem(page, "swea", "primary", "java").catch(() => undefined);
    expect(page.clicks.filter((selector) => selector.includes("btn_blue"))).toEqual(['.popup_layer.show[data-ego-popup="language-change"] .btn_blue']);
    expect(page.marked.get("language-change")).toBe(1);
  });

  it("5: SWEA는 다른 code로 dry-run한 뒤 허가 code로 바꿔도 누르지 않는다", async () => {
    const { runId, grant } = seed("swea");
    const page = new FakePage("swea", { code: OTHER, language: "Y", url: SWEA_URL }, read(runId));

    page.sweaOutput = { errors: [], printed: ["#1 3"] };
    page.onOp = (op) => {
      if (op.op === "sweaRunOutput") {
        page.editorCode = CODE;
      }
    };

    await submitForGrading(page, new FakeExt(), grant).catch(() => undefined);
    expect(page.codeAtSubmit).toEqual([]);
  });

  it("5: 확인과 click 사이에 editor가 바뀌면 그 code로 제출되지 않는다", async () => {
    const { runId, grant } = seed("leetcode");
    const page = new FakePage("leetcode", { code: CODE, language: "python3", url: LC_URL }, read(runId));

    page.onOp = (op) => {
      if (op.op === "armGuard") {
        page.editorCode = OTHER;
      }
    };

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("guard");
    expect(page.codeAtSubmit.filter((code) => code !== CODE)).toEqual([]);
  });

  it("5: SWEA 채점 확인 popup을 기다리는 사이 editor가 바뀌면 확인을 누르지 않는다", async () => {
    const { runId, grant } = seed("swea");
    const page = new FakePage("swea", { code: CODE, language: "Y", url: SWEA_URL }, read(runId));

    page.sweaOutput = { errors: [], printed: ["#1 3"] };
    page.onOp = (op) => {
      if (op.op === "markPopup" && op.kind === "submit-confirm") {
        page.editorCode = OTHER;
      }
    };

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("guard");
    expect(page.codeAtSubmit).toEqual([]);
  });
});

describe("waitForVerdict (LeetCode)", () => {
  const RESULT_URL = "https://leetcode.com/problems/two-sum/submissions/2206190881/";
  const receipt = { baselineSubmissionId: "1" };

  it("testcase 수가 붙은 실측 문구의 오답을 rejected로 읽는다", async () => {
    const page = new FakePage("leetcode", { code: CODE, language: "python3", url: RESULT_URL });

    page.verdictTexts = ["Wrong Answer0 / 66 testcases passed"];
    expect(await waitForVerdict(page, "leetcode", receipt, 1000)).toEqual({ verdict: "rejected" });
  });

  it("채점 중 문구가 보이면 다른 후보가 있어도 결정하지 않는다", async () => {
    const page = new FakePage("leetcode", { code: CODE, language: "python3", url: RESULT_URL });

    page.verdictTexts = ["Judging...", "Wrong Answer0 / 66 testcases passed"];
    expect(await waitForVerdict(page, "leetcode", receipt, 1000)).toEqual({ verdict: "timeout" });
  });

  it("h3 후보끼리 판정이 충돌하면 결정하지 않고 timeout까지 기다린다(순서와 무관)", async () => {
    for (const texts of [
      ["Wrong Answer0 / 66 testcases passed", "Accepted66 / 66 testcases passed"],
      ["Accepted66 / 66 testcases passed", "Wrong Answer0 / 66 testcases passed"]
    ]) {
      const page = new FakePage("leetcode", { code: CODE, language: "python3", url: RESULT_URL });

      page.verdictTexts = texts;
      expect(await waitForVerdict(page, "leetcode", receipt, 1000)).toEqual({ verdict: "timeout" });
    }
  });
});
