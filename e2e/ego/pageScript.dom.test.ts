// @vitest-environment happy-dom
/** 실제 `pageScript`를 가짜 DOM(happy-dom)에서 돌린다. 가짜 page(`pageOps.test.ts`)는 `op`에 답할 뿐이라
 * page 안 guard·popup 판정의 실패를 놓친다. 여기서는 click이 진짜 DOM 이벤트로 퍼지고, guard는 window
 * capture 단계에서 그것을 막는다. page의 반응(popup이 뜨고, Run 출력이 쌓이는 것)은 DOM listener로 흉내 낸다.
 *
 * 이것도 selector의 근거는 아니다. DOM 뼈대는 `docs/platforms/`와 A2 조작 기록의 실측을 따라 짓는다. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CodingPlatform } from "../../src/shared/types";
import { dismissVerdict, openProblem, pageScript, runStage, submitForGrading, waitForVerdict, type EgoPage, type ExtOp } from "./pageOps";
import { readRunState, writeRunState, type RunState, type StageObservation } from "./runState";
import type { Stage } from "./stages";
import { writeApproval, type Approval, type StorePaths } from "./stateStore";
import { issueTicket, stageObservationProblem } from "./submitGate";
import { codeHash } from "./submitLogic";

const NONCE = "ego-qa-0123456789abcdef";
const CODE = `print(1)\n# ${NONCE}\n`;
const WRONG = `print(2)\n# ${NONCE}\n`;
const OTHER = `print(9)\n# ${NONCE}\n`;
const BRANCH = "e2e/run-1800000000000-123e4567-e89b-12d3-a456-426614174000";
const BUILD = "abc1234 src=0 dist=0";
const SPACE = 14;
const SWEA_URL = "https://swexpertacademy.com/main/solvingProblem/solvingProblem.do?contestProbId=AV134DPqAA8CFAYh";
const PG_URL = "https://school.programmers.co.kr/learn/courses/30/lessons/120804?language=python3";
const SUBMIT_CONFIRM = "제출 가능 횟수가 1회 감소합니다. 정말로 제출하시겠습니까?";
const PASS = "축하합니다. Pass입니다.제출이 완료되었습니다.";

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** 지금 document를 그대로 쓰는 page. click은 진짜 click 이벤트를 보낸다. */
class DomPage implements EgoPage {
  spaceId: number | undefined = SPACE;
  readonly clicks: string[] = [];
  beforeClick: ((css: string) => void) | null = null;
  afterFill: (() => void) | null = null;
  onTick: (() => void) | null = null;
  onEvaluate: ((arg: unknown) => void) | null = null;

  async goto(url: string): Promise<void> {
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
  }
  async url(): Promise<string> {
    return location.href;
  }
  /** 이 op의 evaluate는 page 안 오류처럼 reject한다. */
  failOps = new Set<string>();
  async evaluate<A, R>(fn: (arg: A) => R, arg: A): Promise<Awaited<R>> {
    if (this.failOps.has((arg as { op?: string }).op ?? "")) {
      throw new Error(`evaluate 실패: ${(arg as { op: string }).op}`);
    }

    const result = (await fn(arg)) as Awaited<R>;

    this.onEvaluate?.(arg);

    return result;
  }
  async click(selector: string): Promise<void> {
    const css = selector.replace(/^loc=css:/u, "");
    const element = document.querySelector(css);

    if (element === null) {
      throw new Error(`없음: ${css}`);
    }

    this.clicks.push(css);
    this.beforeClick?.(css);
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }
  async fill(selector: string, value: string): Promise<void> {
    (document.querySelector(selector) as HTMLInputElement).value = value;
    this.afterFill?.();
  }
  async selectOption(selector: string, value: string): Promise<void> {
    (document.querySelector(selector) as HTMLSelectElement).value = value;
  }
  async waitForSelector(selector: string): Promise<void> {
    if (document.querySelector(selector) === null) {
      throw new Error(`없음: ${selector}`);
    }
  }
  async waitForFunction<A>(fn: (arg: A) => unknown, arg: A): Promise<void> {
    for (let i = 0; i < 50; i += 1) {
      if (await fn(arg)) {
        return;
      }

      await this.waitForTimeout();
    }

    throw new Error("waitForFunction timeout");
  }
  async waitForTimeout(): Promise<void> {
    this.onTick?.();
    await tick();
  }
}

class FakeExt implements EgoPage {
  readonly spaceId: number | undefined = SPACE;
  settings = { autoSyncEnabled: true, isGithubConnected: true, syncRepository: { fullName: "o/r" }, syncBranch: { name: BRANCH } };
  historyOk = true;
  onMessage: ((type: string) => void) | null = null;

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
      return { id: "ext", buildId: BUILD } as Awaited<R>;
    }

    const type = (op.message as { type: string }).type;
    const reply =
      type === "settings:read"
        ? { ok: true, data: structuredClone(this.settings) }
        : type === "sync-history:read"
          ? this.historyOk
            ? { ok: true, data: [] }
            : { ok: false, error: { code: "storage_failed" } }
          : type === "github:branches:list"
            ? { ok: true, data: [{ name: BRANCH }] }
            : { ok: true };

    this.onMessage?.(type);

    return reply as Awaited<R>;
  }
}

/** 실제로 채점이 시작된 click(SWEA 채점 확인, Programmers 제출)의 그때 editor code. */
let graded: string[];
let editor: { value: string };
let repoRoot: string;
let paths: StorePaths;

function attachCodeMirror(): void {
  (document.querySelector(".CodeMirror") as unknown as { CodeMirror: object }).CodeMirror = {
    getValue: () => editor.value,
    setValue: (value: string) => {
      editor.value = value;
    }
  };
}

/** 첫(또는 `index`번째) `.CodeMirror` host가 지금 DOM에 그린 줄을 `n`개로 바꾼다. 가상 스크롤이 줄을 더 그린 것을 흉내 낸다. */
function renderLines(n: number, index = 0): void {
  const host = document.querySelectorAll(".CodeMirror")[index]!;

  host.innerHTML = `<div class="CodeMirror-code">${'<pre class="CodeMirror-line"></pre>'.repeat(n)}</div>`;
}

/** SWEA 풀이 page 뼈대(`docs/platforms/SWEA.md`, A2 조작 기록). */
function buildSwea(): void {
  document.body.innerHTML = `
    <div class="CodeMirror"><div class="CodeMirror-code"><pre class="CodeMirror-line"></pre><pre class="CodeMirror-line"></pre></div></div>
    <select id="sel_lang"><option value="Y">Python</option><option value="J">Java</option></select>
    <input id="contestProbId" value="AV134DPqAA8CFAYh">
    <textarea id="scs_input"></textarea><ul id="scs_output"></ul>
    <a href="#" id="run">Run</a>
    <a id="btnf_proposal">제출</a>
    <p>제출횟수 25 / 99</p>`;
  attachCodeMirror();
  (document.querySelector("#sel_lang") as HTMLSelectElement).value = "Y";
  document.querySelector("#btnf_proposal")!.addEventListener("click", () => showPopup(SUBMIT_CONFIRM, "confirm"));
}

function showPopup(text: string, role: "confirm" | "verdict" | "language"): HTMLElement {
  const popup = document.createElement("div");

  popup.className = "popup_layer show";
  popup.innerHTML = `<div class="txt">${text}</div><a class="btn_blue">확인</a>`;
  popup.querySelector(".btn_blue")!.addEventListener("click", () => {
    // page는 click 순간의 popup 내용대로 움직인다.
    if ((popup.querySelector(".txt")?.textContent ?? "").includes("제출 가능 횟수가 1회 감소")) {
      graded.push(editor.value);
      popup.remove();
      showPopup(PASS, "verdict");
    } else {
      popup.remove();
    }
  });
  document.body.append(popup);
  void role;

  return popup;
}

/** Run을 누르면 `ticks`번 기다린 뒤 출력과 완료 로그가 쌓인다. */
function sweaRunProduces(page: DomPage, printed: string, ticks = 3, onDone?: () => void): void {
  document.querySelector("#run")!.addEventListener("click", () => {
    let left = ticks;

    page.onTick = () => {
      left -= 1;

      if (left === 0) {
        document.querySelector("#scs_output")!.innerHTML = `<li class="print_msg"><span class="text">${printed}</span></li><li class="message">실행이 완료되었습니다.</li>`;
        page.onTick = null;
        onDone?.();
      }
    };
  });
}

/** Programmers 풀이 page 뼈대. */
function buildProgrammers(): void {
  document.body.innerHTML = `
    <div class="CodeMirror"></div><textarea id="code"></textarea>
    <a data-language="python3" class="active">Python3</a>
    <button id="run-code">코드 실행</button><div id="output">실행 결과가 여기에 표시됩니다.</div>
    <button id="submit-code">제출 후 채점하기</button>
    <div id="modal-dialog" class="modal fade"><div class="modal-dialog"><h4 class="modal-title"></h4><button class="close">x</button></div></div>`;
  attachCodeMirror();
  document.querySelector("#submit-code")!.addEventListener("click", () => {
    graded.push((document.querySelector("textarea#code") as HTMLTextAreaElement).value);
  });
}

beforeEach(() => {
  graded = [];
  editor = { value: CODE };
  repoRoot = mkdtempSync(join(tmpdir(), "ego-dom-"));
  paths = { stateDir: join(repoRoot, ".local/ego-qa"), approvalDir: join(repoRoot, "approvals"), lockPath: join(repoRoot, "ego-qa.lock") };
  mkdirSync(join(repoRoot, "e2e/fixtures/solutions"), { recursive: true });
  writeFileSync(join(repoRoot, "e2e/fixtures/solutions/swea.sample.txt"), "1\n");
  writeFileSync(join(repoRoot, "e2e/fixtures/solutions/swea.sample.out"), "#1 3\n");
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(repoRoot, { recursive: true, force: true });
});

/** 승인·관찰·확인이 끝난 run에 `stage` 허가를 발급한 상태. `wrong`이면 앞 두 단계를 끝낸 기록을 넣는다. */
function seed(platform: CodingPlatform, stage: Stage = "accepted-primary") {
  const runId = `${platform}-202611301200-ab12`;
  const approvalId = `ap-${platform}-202611301200-ab12`;
  const now = new Date();
  const primary = { stage: "accepted-primary" as const, problem: "primary" as const, ticketId: "t0", codeHash: codeHash(CODE), lines: 3, submittedAt: now.toISOString() };
  const earlier = stage === "wrong";
  const approval: Approval = {
    approvalId,
    platform,
    cap: 6,
    createdAt: now.toISOString(),
    submissions: earlier ? [{ ...primary, runId, problemId: platform === "swea" ? "AV134DPqAA8CFAYh" : "120804" }] : [],
    ...(platform === "swea" ? { sweaCounts: { AV134DPqAA8CFAYh: earlier ? 24 : 25, AV5QSEhaA5sDFAUq: 1 } } : {})
  };
  const runObservation: StageObservation = { stage: "run", ran: true, sampleMatches: platform === "swea" ? true : null, newToasts: [], newHistory: [], at: now.toISOString() };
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
    observation: { repository: "o/r", branch: BRANCH, autoSync: true, githubConnected: true, appAccess: true, extensionId: "ext", buildId: BUILD, spaceId: SPACE, observedAt: now.toISOString() },
    confirmedAt: now.toISOString(),
    confirmedAutoSync: true,
    ...(earlier
      ? {
          submissions: [primary],
          judged: [{ stage: "accepted-primary" as const, ok: true, at: now.toISOString() }, { stage: "run" as const, ok: true, at: now.toISOString() }],
          observations: [runObservation]
        }
      : {})
  };
  const issued = issueTicket(state, { stage, code: earlier ? WRONG : CODE, ticketId: "t1", now, approval });

  if (!issued.ok) {
    throw new Error(issued.reason);
  }

  writeApproval(paths.approvalDir, approval);
  writeRunState(paths.stateDir, issued.state);

  return { runId, grant: { repoRoot, runId, ticket: "t1", paths } };
}

describe("blocker 2: SWEA popup은 click 순간의 종류로 판정한다", () => {
  it("결과 닫기에 표식을 단 뒤 그 popup이 채점 확인으로 바뀌면 누르지 않는다", async () => {
    buildSwea();

    const page = new DomPage();
    const popup = showPopup(PASS, "verdict");

    page.beforeClick = () => {
      popup.querySelector(".txt")!.textContent = SUBMIT_CONFIRM;
    };
    await page.goto(SWEA_URL);
    await dismissVerdict(page, "swea");
    expect(graded).toEqual([]);
  });

  it("언어 변경 popup도 click 순간 채점 확인이면 누르지 않는다", async () => {
    buildSwea();

    const page = new DomPage();

    await page.goto(SWEA_URL);
    page.beforeClick = (css) => {
      if (css.includes("language-change")) {
        document.querySelector(".popup_layer.show .txt")!.textContent = SUBMIT_CONFIRM;
      }
    };
    (document.querySelector("#sel_lang") as HTMLSelectElement).addEventListener("change", () => undefined);
    showPopup("언어 변경 시 작성 중인 코드가 지워집니다. 변경하시겠습니까?", "language");
    await openProblem(page, "swea", "primary", "java").catch(() => undefined);
    expect(graded).toEqual([]);
  });
});

describe("blocker 3: click 직전에 확장 설정을 다시 읽는다", () => {
  it("확장 확인의 GitHub 요청 사이에 Auto Sync가 꺼지면 누르지 않는다", async () => {
    buildProgrammers();

    const page = new DomPage();
    const ext = new FakeExt();
    const { grant } = seed("programmers");

    await page.goto(PG_URL);
    (document.querySelector("textarea#code") as HTMLTextAreaElement).value = CODE;
    ext.onMessage = (type) => {
      if (type === "github:connection:test") {
        ext.settings.autoSyncEnabled = false;
      }
    };

    await expect(submitForGrading(page, ext, grant)).rejects.toThrow("Auto Sync");
    expect(graded).toEqual([]);
  });

  it("SWEA 채점 확인 전에 Auto Sync가 꺼지면 확인을 누르지 않는다", async () => {
    buildSwea();

    const page = new DomPage();
    const ext = new FakeExt();
    const { grant } = seed("swea");

    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");
    document.querySelector("#btnf_proposal")!.addEventListener("click", () => {
      ext.settings.autoSyncEnabled = false;
    });

    await expect(submitForGrading(page, ext, grant)).rejects.toThrow("Auto Sync");
    expect(graded).toEqual([]);
  });

  it("두 page의 TaskSpace를 읽지 못하면(null끼리) 발급도 소비도 하지 않는다", async () => {
    buildProgrammers();

    const { runId, grant } = seed("programmers");
    const state = readRunState(paths.stateDir, runId);
    const { ticket: _old, ...rest } = state;
    const approval: Approval = { approvalId: state.approvalId!, platform: "programmers", cap: 6, createdAt: "", submissions: [] };

    // 발급: 확장 관찰의 TaskSpace가 null이면 허가가 나오지 않는다.
    expect(issueTicket({ ...rest, observation: { ...state.observation!, spaceId: null } }, { stage: "accepted-primary", code: CODE, ticketId: "t2", now: new Date(), approval }).ok).toBe(false);

    // 소비: 문제 page와 확장 page 둘 다 TaskSpace를 못 읽으면 누르지 않는다.
    const page = new DomPage();
    const ext = Object.assign(new FakeExt(), { spaceId: undefined });

    page.spaceId = undefined;
    await page.goto(PG_URL);
    (document.querySelector("textarea#code") as HTMLTextAreaElement).value = CODE;
    await expect(submitForGrading(page, ext, grant)).rejects.toThrow("TaskSpace");
    expect(graded).toEqual([]);
  });
});

describe("blocker 5: 검증한 입력이 click까지 유지돼야 한다", () => {
  it("SWEA: 입력을 채운 뒤 editor가 바뀌었다가 Run 결과 직전에 돌아와도 누르지 않는다", async () => {
    buildSwea();

    const page = new DomPage();
    const { grant } = seed("swea");

    await page.goto(SWEA_URL);
    page.afterFill = () => {
      editor.value = OTHER;
    };
    sweaRunProduces(page, "#1 3", 3, () => {
      editor.value = CODE;
    });

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("dry-run 동안");
    expect(graded).toEqual([]);
  });

  it("SWEA: input#contestProbId가 URL의 문제와 다르면 누르지 않는다", async () => {
    buildSwea();

    const page = new DomPage();
    const { grant } = seed("swea");

    await page.goto(SWEA_URL);
    (document.querySelector("#contestProbId") as HTMLInputElement).value = "AV5QSEhaA5sDFAUq";
    sweaRunProduces(page, "#1 3");

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("contestProbId");
    expect(graded).toEqual([]);
  });

  it("SWEA: 소비 뒤 허가가 만료되면 채점 확인을 누르지 않는다", async () => {
    buildSwea();

    const page = new DomPage();
    const { grant } = seed("swea");

    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");
    document.querySelector("#btnf_proposal")!.addEventListener("click", () => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6 * 60_000 });
    });

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("만료");
    vi.useRealTimers();
    expect(graded).toEqual([]);
  });

  it("Programmers: click 직전 textarea#code만 바뀌어도 guard가 막는다", async () => {
    buildProgrammers();

    const page = new DomPage();
    const { grant } = seed("programmers");

    await page.goto(PG_URL);
    (document.querySelector("textarea#code") as HTMLTextAreaElement).value = CODE;
    page.beforeClick = (css) => {
      if (css === "#submit-code") {
        (document.querySelector("textarea#code") as HTMLTextAreaElement).value = OTHER;
      }
    };

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("blocked(textarea)");
    expect(graded).toEqual([]);
  });
});

describe("재리뷰 2 재현", () => {
  it("SWEA: 채점 확인 guard를 다는 사이 허가가 만료되면 확인을 누르지 않는다", async () => {
    buildSwea();

    const page = new DomPage();
    const { grant } = seed("swea");

    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");
    page.onEvaluate = (arg) => {
      const op = arg as { op?: string; popup?: unknown };

      if (op.op === "armGuard" && op.popup !== undefined) {
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6 * 60_000 });
      }
    };

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("만료");
    vi.useRealTimers();
    expect(graded).toEqual([]);
  });

  it("Programmers: #output이 '실행 중' 문구로만 바뀌고 결과가 없으면 ran이 아니다", async () => {
    buildProgrammers();

    const page = new DomPage();
    const { runId, grant } = seed("programmers");

    await page.goto(PG_URL);
    document.querySelector("#run-code")!.addEventListener("click", () => {
      document.querySelector("#output")!.textContent = "실행 중...";
    });

    await runStage(page, new FakeExt(), grant);
    expect(readRunState(paths.stateDir, runId).observations?.at(-1)?.ran).toBe(false);
    expect(stageObservationProblem(readRunState(paths.stateDir, runId), "run")).not.toBeNull();
  });
});

describe("blocker 6: 실제 결과가 없으면 관찰 실패다", () => {
  it("Programmers Run 출력이 실행 중(빈 실행 결과 줄)에서 멈추면 ran이 아니다", async () => {
    buildProgrammers();

    const page = new DomPage();
    const { runId, grant } = seed("programmers");

    await page.goto(PG_URL);
    document.querySelector("#run-code")!.addEventListener("click", () => {
      document.querySelector("#output")!.innerHTML = "<p>테스트 1</p><p>입력값 〉 2, 3</p><p>기댓값 〉 6</p><p>실행 결과 〉</p>";
    });

    await runStage(page, new FakeExt(), grant);
    expect(stageObservationProblem(readRunState(paths.stateDir, runId), "run")).not.toBeNull();
  });

  it("Programmers: 앞 오답 modal이 닫히지 않으면 wrong 제출을 누르지 않는다", async () => {
    buildProgrammers();

    const page = new DomPage();
    const { grant } = seed("programmers", "wrong");

    await page.goto(PG_URL);
    editor.value = WRONG;
    (document.querySelector("textarea#code") as HTMLTextAreaElement).value = WRONG;
    const modal = document.querySelector("#modal-dialog")!;

    modal.classList.add("show");
    modal.querySelector(".modal-title")!.textContent = "틀렸습니다!";

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("닫히지 않았다");
    expect(graded).toEqual([]);
  });

  it("Sync History를 읽지 못하면 run 관찰은 통과가 아니다", async () => {
    buildSwea();

    const page = new DomPage();
    const ext = new FakeExt();
    const { runId, grant } = seed("swea");

    ext.historyOk = false;
    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");

    await runStage(page, ext, grant).catch(() => undefined);
    expect(stageObservationProblem(readRunState(paths.stateDir, runId), "run")).not.toBeNull();
  });
});

describe("PR #141 리뷰 재현: SWEA 화면 밖 줄", () => {
  const submissionsOf = (runId: string) => readRunState(paths.stateDir, runId).submissions ?? [];

  it("P1: 렌더 줄 수를 읽은 뒤 확장 확인(GitHub 요청) 사이에 전부 렌더되면 허가를 쓰지 않고 누르지 않는다", async () => {
    buildSwea();

    const page = new DomPage();
    const ext = new FakeExt();
    const { runId, grant } = seed("swea");

    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");
    ext.onMessage = (type) => {
      if (type === "github:branches:list") {
        renderLines(3);
      }
    };

    await expect(submitForGrading(page, ext, grant)).rejects.toThrow("화면 밖 줄이 없다");
    expect(graded).toEqual([]);
    expect(submissionsOf(runId)).toEqual([]);
  });

  it("P1: 소비 뒤 채점 확인 click 순간에 전부 렌더돼 있으면 guard가 막는다(허가는 쓴 것으로 센다, ADR 0049)", async () => {
    buildSwea();

    const page = new DomPage();
    const { runId, grant } = seed("swea");

    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");
    document.querySelector("#btnf_proposal")!.addEventListener("click", () => renderLines(3));

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("guard");
    expect(graded).toEqual([]);
    expect(submissionsOf(runId)).toHaveLength(1);
  });

  it("P2: 첫 .CodeMirror에 instance가 없어도 제품 bridge처럼 code가 있는 editor를 쓴다", async () => {
    buildSwea();
    document.body.insertAdjacentHTML("afterbegin", '<div class="CodeMirror"><div class="CodeMirror-code"><pre class="CodeMirror-line"></pre></div></div>');

    const page = new DomPage();
    const { grant } = seed("swea");

    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");

    const receipt = await submitForGrading(page, new FakeExt(), grant);

    expect(graded).toEqual([CODE]);
    expect(receipt.renderedLines).toBe(2);
  });

  it("P2: code를 가진 editor가 둘이면 어느 쪽 렌더 줄 수인지 정할 수 없어 허가를 쓰지 않고 누르지 않는다", async () => {
    buildSwea();
    document.body.insertAdjacentHTML("beforeend", '<div class="CodeMirror"></div>');
    renderLines(3, 1);
    (document.querySelectorAll(".CodeMirror")[1] as unknown as { CodeMirror: object }).CodeMirror = { getValue: () => editor.value, setValue: () => undefined };

    const page = new DomPage();
    const { runId, grant } = seed("swea");

    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("제출하지 않는다");
    expect(graded).toEqual([]);
    expect(submissionsOf(runId)).toEqual([]);
  });

  it("P2: 허가의 줄 수와 editor의 실제 줄 수가 다르면(끝 개행) hash가 같아도 허가를 쓰지 않고 누르지 않는다", async () => {
    buildSwea();

    const page = new DomPage();
    const { runId, grant } = seed("swea");

    // 허가는 끝 개행이 있는 3줄 code로, editor는 개행 없는 2줄을 전부 렌더한 상태다. codeHash는 끝 개행을 무시한다.
    editor.value = CODE.trimEnd();
    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("줄 수");
    expect(graded).toEqual([]);
    expect(submissionsOf(runId)).toEqual([]);
  });

  it("재리뷰 P1: 채점 확인 직전 editor 읽기가 throw하면 click guard는 막는다(fail closed)", async () => {
    buildSwea();

    const page = new DomPage();
    const { runId, grant } = seed("swea");

    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");
    page.beforeClick = (css) => {
      if (css.includes("submit-confirm")) {
        const broken = document.createElement("div");

        broken.className = "CodeMirror";
        (broken as unknown as { CodeMirror: object }).CodeMirror = {
          getValue: () => {
            throw new Error("editor 읽기 실패");
          }
        };
        document.body.append(broken);
      }
    };

    await expect(submitForGrading(page, new FakeExt(), grant)).rejects.toThrow("guard");
    expect(graded).toEqual([]);
    expect(submissionsOf(runId)).toHaveLength(1);
  });

  it("재리뷰 P2: 확장 확인 사이 editor 줄 수가 허가와 달라지면(끝 개행 삭제) 허가를 쓰지 않고 누르지 않는다", async () => {
    buildSwea();

    const page = new DomPage();
    const ext = new FakeExt();
    const { runId, grant } = seed("swea");

    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");
    ext.onMessage = (type) => {
      if (type === "github:branches:list") {
        editor.value = CODE.trimEnd();
      }
    };

    await expect(submitForGrading(page, ext, grant)).rejects.toThrow("줄 수");
    expect(graded).toEqual([]);
    expect(submissionsOf(runId)).toEqual([]);
  });

  it("P3: 기준 단계 밖(wrong)은 렌더 줄 수 관찰이 실패해도 제출을 막지 않고 null로 남긴다", async () => {
    buildSwea();

    const page = new DomPage();
    const { runId, grant } = seed("swea", "wrong");

    editor.value = WRONG;
    page.failOps.add("renderedLines");
    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 4");

    await submitForGrading(page, new FakeExt(), grant).catch(() => undefined);
    expect(graded).toEqual([WRONG]);
    expect(submissionsOf(runId).find((record) => record.stage === "wrong")?.renderedLines ?? null).toBeNull();
  });
});

describe("pageScript 자체", () => {
  it("정상 경로: SWEA는 Run → 제출 → 채점 확인을 누르고 채점 code는 허가한 code다", async () => {
    buildSwea();

    const page = new DomPage();
    const { grant } = seed("swea");

    await page.goto(SWEA_URL);
    sweaRunProduces(page, "#1 3");

    const receipt = await submitForGrading(page, new FakeExt(), grant);

    expect(graded).toEqual([CODE]);
    expect(receipt.verdict).toBe("accepted");
  });

  it("SWEA 렌더 줄 수는 첫 editor host 안의 .CodeMirror-line만 센다", () => {
    buildSwea();
    document.body.insertAdjacentHTML("beforeend", '<div class="other"><pre class="CodeMirror-line"></pre></div>');
    expect(pageScript({ op: "renderedLines" })).toBe(2);

    document.body.innerHTML = "";
    expect(pageScript({ op: "renderedLines" })).toBeNull();
  });

  it("guard는 runtime에 이벤트 listener를 남기지 않는다", () => {
    buildSwea();
    expect(pageScript({ op: "guardResult" })).toBeNull();
  });
});

describe("LeetCode 결과 대기: 앞 제출의 결과 h3", () => {
  const RESULT_URL = "https://leetcode.com/problems/two-sum/submissions/2206190881/";

  it("표식을 단 앞 오답 h3는 후보가 아니고, 새 Judging 중에는 기다린다", async () => {
    document.body.innerHTML = '<h3>Wrong Answer0 / 66 testcases passed</h3>';
    const page = new DomPage();

    pageScript({ op: "markLeetcodeResult" });
    await page.goto(RESULT_URL);
    // 새 제출이 Judging인 동안 앞 오답이 남아 있다.
    document.body.insertAdjacentHTML("beforeend", "<h3>Judging...</h3>");
    expect(await waitForVerdict(page, "leetcode", { baselineSubmissionId: "1" }, 1000)).toEqual({ verdict: "timeout" });

    // 새 결과가 새 node로 그려지면 그것만 읽는다.
    document.body.insertAdjacentHTML("beforeend", "<h3>Accepted66 / 66 testcases passed</h3>");
    document.querySelectorAll("h3:not([data-ego-before])").forEach((node) => {
      if (node.textContent === "Judging...") node.remove();
    });
    expect(await waitForVerdict(page, "leetcode", { baselineSubmissionId: "1" }, 1000)).toEqual({ verdict: "accepted" });
  });
});
