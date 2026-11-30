/** ego 제출 스크립트의 브라우저 조작 층. ego-browser `nodejs` 스크립트가 import해서 쓴다.
 *
 * ```js
 * await import("<repo>/e2e/ego/register.mjs");               // 확장자 없는 import를 푼다
 * const ops = await import("<repo>/e2e/ego/pageOps.ts");
 * ```
 *
 * ego 스크립트는 별도 Node 런타임에서 돌고 환경 변수가 없으며 절대 경로가 필요하다. 그래서 이
 * 파일과 이 파일이 import하는 것(`runState`, `stages`, `submitGate`, `submitLogic`)은 Node 내장
 * 모듈 말고는 값 import를 두지 않는다. 판단(제출해도 되는가)은 `submitGate.ts`와
 * `submitLogic.ts`의 순수 함수가 하고, 여기는 page를 읽고 누르는 일만 한다.
 *
 * selector와 editor API는 전부 2026-11-30 A2 실행의 조작 기록에서 실제로 된 것이다. 추측한
 * selector를 넣지 않는다. 바꿀 때는 실제 page에서 다시 확인한다.
 *
 * **채점 제출 버튼은 `submitForGrading`만 누른다.** `ego:ticket`이 발급한 허가를 소비해야 누르고,
 * 소비 기록을 실행 상태 파일에 쓴 뒤에 누른다. 반환값과 오류 메시지에 code 원문·문제 본문을 담지
 * 않는다(줄 수·hash만).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { CodingPlatform } from "../../src/shared/types";
import { DEFAULT_STATE_DIR, readRunState, writeRunState } from "./runState";
import { EGO_PROBLEMS, STAGE_PLAN, type ProblemRole, type Stage } from "./stages";
import { consumeTicket, judgeArgs } from "./submitGate";
import {
  classifyVerdict,
  cleanSampleBox,
  codeHash,
  dryRunVerdict,
  isProblemPage,
  LANGUAGE_VALUE,
  languageFromControl,
  LEETCODE_MENU_TEXT,
  leetcodeSubmissionId,
  lineCount,
  normalizeOutput,
  answerShape,
  parseSubmitCount,
  problemUrl,
  type GradedLanguage,
  type Verdict
} from "./submitLogic";

/** 이 층이 쓰는 ego Page API. ego는 Playwright가 아니므로 여기 적은 것만 쓴다(`ego-browser skill`). */
export interface EgoPage {
  goto(url: string, options?: { timeout?: number }): Promise<unknown>;
  url(): Promise<string>;
  waitForSelector(selector: string, options?: { state?: "attached" | "detached" | "visible" | "hidden"; timeout?: number }): Promise<unknown>;
  waitForFunction<A>(fn: (arg: A) => unknown, arg: A, options?: { timeout?: number }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<unknown>;
  evaluate<A, R>(fn: (arg: A) => R, arg: A): Promise<Awaited<R>>;
  click(selector: string, options?: { label?: string; timeout?: number }): Promise<unknown>;
  fill(selector: string, value: string): Promise<unknown>;
  selectOption(selector: string, value: string): Promise<unknown>;
}

/** page 안에서 도는 조작. `evaluate`·`waitForFunction` 콜백은 바깥 변수를 못 보므로 하나의
 * 자족 함수에 모으고 `op`로 고른다. 테스트의 가짜 page도 `op`로 응답한다. */
export type PageOp =
  | { readonly op: "readCode"; readonly platform: CodingPlatform }
  | { readonly op: "writeCode"; readonly platform: CodingPlatform; readonly code: string }
  | { readonly op: "readLanguage"; readonly platform: CodingPlatform }
  | { readonly op: "loggedIn"; readonly platform: CodingPlatform }
  | { readonly op: "hasTour" }
  | { readonly op: "markConsole" }
  | { readonly op: "freshConsole" }
  | { readonly op: "leetcodeRateLimit" }
  | { readonly op: "programmersOutput" }
  | { readonly op: "programmersTextarea" }
  | { readonly op: "sweaPrepareRun" }
  | { readonly op: "sweaRunDone" }
  | { readonly op: "sweaRunOutput" }
  | { readonly op: "sweaSample" }
  | { readonly op: "bodyText" }
  | { readonly op: "leetcodeVerdictTexts" }
  | { readonly op: "programmersModal" }
  | { readonly op: "popupTexts" }
  | { readonly op: "toast" };

// page 전역(monaco, CodeMirror)은 타입이 없어 `any`로 읽는다.
export function pageScript(arg: PageOp): unknown {
  const doc = document;
  const solutionModel = (): any => {
    const editors: any[] = (window as any).monaco?.editor.getEditors() ?? [];
    // LeetCode page에는 Monaco가 둘 있다. 풀이 editor는 language가 plaintext가 아닌 쪽이다(2026-08-25 실측).
    const solution = editors.filter((e) => e.getModel().getLanguageId() !== "plaintext");

    return (solution.length > 0 ? solution : editors)[0]?.getModel() ?? null;
  };
  const codeMirror = (): any => (doc.querySelector(".CodeMirror") as any)?.CodeMirror ?? null;
  const text = (node: Element | null | undefined): string | null => (node as HTMLElement | null | undefined)?.innerText ?? null;
  // Run을 연달아 누르면 결과 대신 이 문구가 뜬다(2026-11-30 실측). 채점 제출에도 같은 제한이 있을 수 있다.
  const rateLimitLeaves = (): Element[] =>
    [...doc.querySelectorAll("div, span, p")].filter(
      (node) => node.children.length === 0 && node.textContent?.includes("You are submitting too frequently") === true
    );

  switch (arg.op) {
    case "readCode":
      return arg.platform === "leetcode" ? (solutionModel()?.getValue() ?? null) : (codeMirror()?.getValue() ?? null);
    case "writeCode": {
      const target = arg.platform === "leetcode" ? solutionModel() : codeMirror();

      if (target === null) {
        return false;
      }

      target.setValue(arg.code);

      return true;
    }
    case "readLanguage":
      if (arg.platform === "leetcode") {
        return solutionModel()?.getLanguageId() ?? null;
      }

      if (arg.platform === "programmers") {
        return doc.querySelector("[data-language].active")?.getAttribute("data-language") ?? null;
      }

      return (doc.querySelector("select#sel_lang") as HTMLSelectElement | null)?.value ?? null;
    case "loggedIn":
      if (arg.platform === "leetcode") {
        return doc.querySelector('button[aria-label="User Menu"]') !== null;
      }

      if (arg.platform === "programmers") {
        return doc.querySelector("[data-user-id], meta[name=current-user]") !== null;
      }

      // 비로그인이면 문제 page가 로그인 page로 튕긴다(2026-08-25 실측).
      return location.pathname === "/main/solvingProblem/solvingProblem.do" && doc.querySelector(".CodeMirror") !== null;
    case "hasTour":
      return doc.querySelector('#step-0 svg[data-role="end"]') !== null;
    case "markConsole":
      // Run 결과 node는 Run마다 지워지고 새로 생긴다. 앞 결과와 앞 rate limit 문구에 표식을 달아 새것만 본다.
      doc.querySelectorAll('[data-e2e-locator="console-result"]').forEach((node) => node.setAttribute("data-ego-before", ""));
      rateLimitLeaves().forEach((node) => node.setAttribute("data-ego-before", ""));

      return true;
    case "freshConsole": {
      const node = doc.querySelector('[data-e2e-locator="console-result"]:not([data-ego-before])');
      const value = text(node)?.trim() ?? "";

      return value === "" ? null : value;
    }
    case "leetcodeRateLimit":
      return {
        fresh: rateLimitLeaves().some((node) => !node.hasAttribute("data-ego-before")),
        // 실행 중에는 Run 버튼에 `cursor-not-allowed`가 붙는다(2026-11-30 실측).
        running: doc.querySelector('button[aria-label="Run"]')?.classList.contains("cursor-not-allowed") === true
      };
    case "programmersOutput":
      return text(doc.querySelector("#output")) ?? "";
    case "programmersTextarea":
      // 확장이 Accepted 때 commit할 code를 읽는 곳(`src/content/platforms/programmers.ts`).
      return (doc.querySelector("textarea#code") as HTMLTextAreaElement | null)?.value ?? null;
    case "sweaPrepareRun": {
      doc.querySelector("#scs_output")?.replaceChildren();
      // Run에는 id가 없다. text가 정확히 `Run`인 `a`가 하나다(2026-11-30 실측).
      const runs = [...doc.querySelectorAll("a")].filter((node) => node.textContent?.trim() === "Run");

      runs.forEach((node) => node.setAttribute("data-qa-run", ""));

      return runs.length;
    }
    case "sweaRunDone":
      return (
        doc.querySelector("#scs_output li.error_msg") !== null ||
        [...doc.querySelectorAll("#scs_output li.message")].some((node) => node.textContent?.includes("실행이 완료") === true)
      );
    case "sweaRunOutput":
      return {
        errors: [...doc.querySelectorAll("#scs_output li.error_msg")].map((node) => text(node) ?? ""),
        // 줄바꿈이 `<br>`이라 innerText여야 한다. 목록은 최신이 위로 쌓인다.
        printed: [...doc.querySelectorAll("#scs_output li.print_msg span.text")].map((node) => text(node) ?? "")
      };
    case "sweaSample": {
      const box = (title: string): string | null => {
        const heading = [...doc.querySelectorAll("span.title1")].find((node) => node.textContent?.trim() === title);

        return text(heading?.parentElement);
      };

      return { input: box("입력"), output: box("출력") };
    }
    case "bodyText":
      return doc.body.innerText;
    case "leetcodeVerdictTexts":
      // Accepted는 `[data-e2e-locator="submission-result"]`, Wrong Answer는 그것이 없고 `h3`에만 있다(2026-11-30 실측).
      return [text(doc.querySelector('[data-e2e-locator="submission-result"]')), ...[...doc.querySelectorAll("h3")].map(text)].filter(
        (value): value is string => value !== null
      );
    case "programmersModal": {
      const root = doc.querySelector("#modal-dialog");

      return { shown: root?.classList.contains("show") === true, title: text(root?.querySelector(".modal-title")) };
    }
    case "popupTexts":
      return [...doc.querySelectorAll(".popup_layer.show")].map((node) => text(node) ?? "");
    case "toast": {
      // 확장 toast. 렌더링마다 새 node라 node마다 번호를 매겨 "같은 상태의 새 toast"도 잡는다.
      const node = doc.querySelector("#solve-sync-toast-root")?.shadowRoot?.querySelector("section.toast") as HTMLElement | null | undefined;

      if (node === null || node === undefined) {
        return null;
      }

      const ids = ((window as any).__egoToastIds ??= { map: new WeakMap(), next: 1 });

      if (!ids.map.has(node)) {
        ids.map.set(node, ids.next++);
      }

      return { id: ids.map.get(node) as number, state: node.dataset.state ?? null };
    }
  }
}

const run = <R>(page: EgoPage, arg: PageOp): Promise<R> => page.evaluate(pageScript, arg) as Promise<R>;

async function pollUntil<T>(page: EgoPage, read: () => Promise<T | null>, timeoutMs: number, intervalMs = 500): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const value = await read();

    if (value !== null) {
      return value;
    }

    if (Date.now() >= deadline) {
      return null;
    }

    await page.waitForTimeout(intervalMs);
  }
}

const EDITOR_SELECTOR: Record<CodingPlatform, string> = {
  leetcode: ".monaco-editor",
  programmers: ".CodeMirror",
  swea: ".CodeMirror"
};

/** editor가 뜬 뒤 page가 저장된 풀이를 복원하는 시간. 실측 대기 2~3초. */
const SETTLE_MS: Record<CodingPlatform, number> = { leetcode: 3000, programmers: 2000, swea: 3000 };

/** editor 값이 되돌아가는지 보는 간격. LeetCode는 page가 뜬 뒤에도 저장된 풀이를 복원한다(2026-08-25 실측). */
const READBACK_MS = 1500;

export interface EditorSummary {
  readonly lines: number;
  readonly hash: string;
  /** 언어 control에서 되읽은 값. 모르는 값이면 `null`. */
  readonly language: GradedLanguage | null;
  readonly rawLanguage: string | null;
}

async function readCode(page: EgoPage, platform: CodingPlatform): Promise<string | null> {
  return run<string | null>(page, { op: "readCode", platform });
}

export async function readLanguage(page: EgoPage, platform: CodingPlatform): Promise<{ language: GradedLanguage | null; raw: string | null }> {
  const raw = await run<string | null>(page, { op: "readLanguage", platform });

  return { language: languageFromControl(platform, raw), raw };
}

/** editor를 되읽는다. 원문은 돌려주지 않는다. */
export async function inspectEditor(page: EgoPage, platform: CodingPlatform): Promise<EditorSummary | null> {
  const code = await readCode(page, platform);

  if (code === null) {
    return null;
  }

  const { language, raw } = await readLanguage(page, platform);

  return { lines: lineCount(code), hash: codeHash(code), language, rawLanguage: raw };
}

export interface WriteResult extends EditorSummary {
  /** 되읽은 code의 hash가 넣으려던 code의 hash와 같은가. `false`면 제출하지 않는다. */
  readonly same: boolean;
  readonly attempts: number;
  readonly localLines: number;
  readonly localHash: string;
}

/** editor 내용을 통째로 바꾸고 되읽는다. 값이 유지될 때까지 최대 3회.
 *
 * `keyboard.type`·`insertText`를 쓰지 않는다. Monaco는 auto-indent로 code를 부풀린다(2026-08-24 실측).
 * Monaco model과 CodeMirror 인스턴스에 `setValue`한다. */
export async function writeCode(page: EgoPage, platform: CodingPlatform, code: string): Promise<WriteResult> {
  const localHash = codeHash(code);
  let attempts = 0;
  let summary: EditorSummary | null = null;

  while (attempts < 3) {
    attempts += 1;

    if (!(await run<boolean>(page, { op: "writeCode", platform, code }))) {
      throw new Error(`${platform} editor를 찾지 못했다(${EDITOR_SELECTOR[platform]}의 editor API).`);
    }

    await page.waitForTimeout(READBACK_MS);
    summary = await inspectEditor(page, platform);

    if (summary?.hash === localHash) {
      break;
    }
  }

  if (summary === null) {
    throw new Error(`${platform} editor를 되읽지 못했다.`);
  }

  return { ...summary, same: summary.hash === localHash, attempts, localLines: lineCount(code), localHash };
}

async function gotoWithRetry(page: EgoPage, url: string): Promise<void> {
  try {
    await page.goto(url, { timeout: 60_000 });
  } catch {
    // SWEA: 결과 popup의 확인을 누른 직후 goto하면 page 자체 재로드와 겹쳐 `net::ERR_ABORTED`가 난다.
    // 다시 goto하면 됐다(2026-11-30 실측).
    await page.waitForTimeout(2000);
    await page.goto(url, { timeout: 60_000 });
  }
}

async function selectLanguage(page: EgoPage, platform: CodingPlatform, language: GradedLanguage): Promise<void> {
  if ((await readLanguage(page, platform)).language === language) {
    return;
  }

  if (platform === "leetcode") {
    await page.click('loc=css:[data-e2e-locator="lang-selector-button"]', { label: "open language menu" });
    await page.waitForSelector('[role="dialog"]', { state: "visible", timeout: 10_000 });
    // ego는 `[role=dialog] >> text=...` 형식을 거부한다. dialog 안 exact text로 누른다(2026-11-30 실측).
    await page.click(`text="${LEETCODE_MENU_TEXT[language]}"`, { label: `choose ${LEETCODE_MENU_TEXT[language]}` });
    await page.waitForFunction(
      (want: string) => {
        const editors: { getModel(): { getLanguageId(): string } }[] =
          (window as unknown as { monaco?: { editor: { getEditors(): { getModel(): { getLanguageId(): string } }[] } } }).monaco?.editor.getEditors() ?? [];

        return editors.some((editor) => editor.getModel().getLanguageId() === want);
      },
      LANGUAGE_VALUE.leetcode[language],
      { timeout: 15_000 }
    );
    await page.waitForTimeout(READBACK_MS);

    return;
  }

  if (platform === "swea") {
    await page.selectOption("select#sel_lang", LANGUAGE_VALUE.swea[language]);

    // 언어를 바꾸면 "작성 중인 코드가 지워집니다" popup이 뜬다. 확인을 누른 뒤 code를 넣는다(2026-11-30 실측).
    const popup = await page.waitForSelector(".popup_layer.show .btn_blue", { state: "visible", timeout: 5000 }).then(
      () => true,
      () => false
    );

    if (popup) {
      await page.click(".popup_layer.show .btn_blue", { label: "confirm language change" });
    }

    await page.waitForTimeout(READBACK_MS);
  }

  // programmers는 언어를 URL(`?language=`)로 정한다. 여기까지 왔으면 openProblem이 연 page가 다른 언어다.
}

export interface OpenResult {
  /** editor가 뜨고 로그인 상태다. `false`면 사람에게 넘긴다(`task.handOff()`). */
  readonly ready: boolean;
  readonly loggedIn: boolean;
  readonly onProblemPage: boolean;
  readonly language: GradedLanguage | null;
  /** SWEA `제출횟수 N / 99`. 제출 직후에는 갱신되지 않아 다시 열어야 바뀐다. 다른 플랫폼은 `null`. */
  readonly submitCount: { readonly used: number; readonly max: number } | null;
}

/** 문제 page를 열고(첫 방문 popover 처리) 언어를 고른다. 언어를 바꿀 때도 이것을 다시 부른다. */
export async function openProblem(page: EgoPage, platform: CodingPlatform, role: ProblemRole, language: GradedLanguage): Promise<OpenResult> {
  const problem = EGO_PROBLEMS[platform][role];

  await gotoWithRetry(page, problemUrl(platform, problem, language));

  const editorReady = await page.waitForSelector(EDITOR_SELECTOR[platform], { state: "visible", timeout: 60_000 }).then(
    () => true,
    () => false
  );

  if (editorReady) {
    await page.waitForTimeout(SETTLE_MS[platform]);
  }

  const loggedIn = await run<boolean>(page, { op: "loggedIn", platform });
  const onProblemPage = isProblemPage(platform, problem, await page.url());

  if (!editorReady || !loggedIn || !onProblemPage) {
    return { ready: false, loggedIn, onProblemPage, language: null, submitCount: null };
  }

  // Programmers 첫 방문의 bootstrap tour(`#step-0`)가 click을 막는다. 닫기는 `svg[data-role="end"]`.
  if (platform === "programmers" && (await run<boolean>(page, { op: "hasTour" }))) {
    await page.click('#step-0 svg[data-role="end"]', { label: "close tour" });
  }

  await selectLanguage(page, platform, language);

  return {
    ready: true,
    loggedIn,
    onProblemPage,
    language: (await readLanguage(page, platform)).language,
    submitCount: platform === "swea" ? await readSubmitCount(page) : null
  };
}

export async function readSubmitCount(page: EgoPage): Promise<{ used: number; max: number } | null> {
  return parseSubmitCount(await run<string>(page, { op: "bodyText" }));
}

export interface Sample {
  readonly input: string;
  readonly expected: string;
}

/** SWEA dry-run의 예제. 기준 문제는 fixture(`e2e/fixtures/solutions/swea.sample.*`), 이동 문제는 page의
 * 예제 상자를 읽어 다운로드 링크 text를 뺀다. 원문은 출력하지 않는다. */
export async function readSweaSample(page: EgoPage, repoRoot: string, role: ProblemRole): Promise<Sample> {
  if (role === "primary") {
    const base = join(repoRoot, "e2e/fixtures/solutions/swea");

    return { input: readFileSync(`${base}.sample.txt`, "utf8"), expected: readFileSync(`${base}.sample.out`, "utf8").trim() };
  }

  const box = await run<{ input: string | null; output: string | null }>(page, { op: "sweaSample" });

  if (box.input === null || box.output === null) {
    throw new Error("SWEA 문제 page에서 예제 상자(span.title1 입력·출력)를 찾지 못했다.");
  }

  return { input: `${cleanSampleBox(box.input).trim()}\n`, expected: cleanSampleBox(box.output).trim() };
}

async function sweaRunOutput(page: EgoPage, input: string): Promise<string> {
  await page.fill("#scs_input", input);

  const runs = await run<number>(page, { op: "sweaPrepareRun" });

  if (runs !== 1) {
    throw new Error(`SWEA Run 버튼(text가 Run인 a)이 ${runs}개다. 하나여야 한다.`);
  }

  await page.click("a[data-qa-run]", { label: "run sample" });
  // 끝은 오류가 떴거나 완료 로그가 떴는지로 본다. 비어 있지 않은지만 보면 "실행을 시작합니다"에 먼저 걸린다.
  await page.waitForFunction(pageScript, { op: "sweaRunDone" } as PageOp, { timeout: 60_000 });

  const output = await run<{ errors: string[]; printed: string[] }>(page, { op: "sweaRunOutput" });

  return output.errors.length > 0 ? output.errors.join("\n").trim() : [...output.printed].reverse().join("").trim();
}

export interface RunResult {
  /** Run 결과가 새로 나타났는가. `false`면 시간 안에 새 결과를 보지 못했다(Run은 눌렀다). */
  readonly fresh: boolean;
  /** LeetCode가 결과 대신 "You are submitting too frequently"를 띄웠다. 시간을 두고 다시 한다. */
  readonly rateLimited: boolean;
  /** LeetCode console 결과의 판정. 기록된 문구만 판정한다. */
  readonly verdict: Verdict | null;
  /** SWEA: 예제와 같은가, 숫자를 지운 형태가 같은가. */
  readonly sample: { readonly matches: boolean; readonly shapeMatches: boolean } | null;
}

/** 채점 없이 실행한다(Run). 세 플랫폼 모두 제출 횟수를 쓰지 않는다 — SWEA는 A2에서 Run을 여러 번
 * 하고도 제출횟수가 제출 수만큼만 늘었다(1206 20→25, 2072 0→1). 출력 원문은 돌려주지 않는다. */
export async function runCode(page: EgoPage, platform: CodingPlatform, sample?: Sample): Promise<RunResult> {
  if (platform === "leetcode") {
    await run(page, { op: "markConsole" });
    await page.click('loc=css:button[aria-label="Run"]', { label: "run code" });

    const value = await pollUntil(
      page,
      async (): Promise<{ result: string } | { rateLimited: true } | null> => {
        const result = await run<string | null>(page, { op: "freshConsole" });

        if (result !== null) {
          return { result };
        }

        const limit = await run<{ fresh: boolean; running: boolean }>(page, { op: "leetcodeRateLimit" });

        return limit.fresh && !limit.running ? { rateLimited: true } : null;
      },
      60_000
    );

    return value !== null && "result" in value
      ? { fresh: true, rateLimited: false, verdict: classifyVerdict("leetcode", value.result), sample: null }
      : { fresh: false, rateLimited: value !== null, verdict: null, sample: null };
  }

  if (platform === "programmers") {
    await closeProgrammersModal(page);

    const before = await run<string>(page, { op: "programmersOutput" });

    // Run은 modal을 띄우지 않고 `#output`에 결과를 쓴다. 같은 node에서 text만 바뀐다: 안내 문구 → 실행 중
    // 문구 → 결과(2026-11-30 실측). 같은 code를 다시 Run하면 결과가 앞과 같으므로, 한 번이라도 바뀐 뒤
    // 1초간 그대로면 끝난 것으로 본다. `#output`을 비우면 결과가 다시 그려지지 않는다(실측) — 비우지 않는다.
    await page.click("#run-code", { label: "run code" });

    let changed = false;
    let last: string | null = null;
    let steady = 0;
    const settled = await pollUntil(
      page,
      async () => {
        const now = await run<string>(page, { op: "programmersOutput" });

        changed ||= now !== before;
        steady = now === last ? steady + 1 : 0;
        last = now;

        return changed && steady >= 4 && now.trim() !== "" ? now : null;
      },
      60_000,
      250
    );

    return { fresh: settled !== null, rateLimited: false, verdict: null, sample: null };
  }

  if (sample === undefined) {
    throw new Error("SWEA Run에는 예제(readSweaSample)가 필요하다.");
  }

  const actual = await sweaRunOutput(page, sample.input);

  return {
    fresh: true,
    rateLimited: false,
    verdict: null,
    sample: {
      matches: normalizeOutput(actual) === normalizeOutput(sample.expected),
      shapeMatches: answerShape(actual) === answerShape(sample.expected)
    }
  };
}

async function closeProgrammersModal(page: EgoPage): Promise<void> {
  const modal = await run<{ shown: boolean }>(page, { op: "programmersModal" });

  if (!modal.shown) {
    return;
  }

  await page.click("#modal-dialog button.close", { label: "close result" });
  await pollUntil(page, async () => ((await run<{ shown: boolean }>(page, { op: "programmersModal" })).shown ? null : true), 10_000);
}

export interface SubmitGrant {
  /** 저장소(worktree) 루트의 절대 경로. 실행 상태 파일과 fixture를 여기서 읽는다. */
  readonly repoRoot: string;
  readonly runId: string;
  /** `ego:ticket`이 낸 허가 id. */
  readonly ticket: string;
}

export interface SubmitReceipt {
  readonly stage: Stage;
  /** 이번 실행에서 몇 번째 채점 제출인가. */
  readonly submissionNumber: number;
  readonly lines: number;
  readonly codeHash: string;
  /** `npm run -s ego:judge -- <이 값>`. */
  readonly judgeArgs: string;
  /** LeetCode: 누르기 전 URL의 submission id. 결과가 새로 왔는지 이것과 비교한다. */
  readonly baselineSubmissionId: string | null;
  readonly dryRun: { readonly matches: boolean } | null;
}

/** 채점 제출. 허가를 소비해야만 누른다.
 *
 * 누르기 전에 다시 본다: page가 허가한 문제인가, 선택된 언어가 허가한 언어인가, editor의 code가
 * 허가한 code(hash)인가. SWEA는 여기서 Run으로 예제와 대조하고(정답 단계는 일치, 오답 단계는 형태만
 * 같고 값이 달라야) 통과해야 누른다. 하나라도 어긋나면 누르지 않고 throw한다. 소비 기록은 누르기
 * **전에** 실행 상태 파일에 쓴다 — 누른 뒤 죽어도 제출 수에 센다. */
export async function submitForGrading(page: EgoPage, grant: SubmitGrant): Promise<SubmitReceipt> {
  const stateDir = join(grant.repoRoot, DEFAULT_STATE_DIR);
  const state = readRunState(stateDir, grant.runId);
  const ticket = state.ticket;

  if (ticket === undefined || ticket.id !== grant.ticket) {
    throw new Error("제출하지 않는다: 이 제출 허가가 실행 상태에 없다. ego:ticket으로 발급받는다.");
  }

  const platform = state.platform;
  const plan = STAGE_PLAN[ticket.stage];
  let dryRun: { matches: boolean } | null = null;

  if (platform === "programmers") {
    await closeProgrammersModal(page);
  }

  if (platform === "leetcode") {
    const limit = await run<{ fresh: boolean; running: boolean }>(page, { op: "leetcodeRateLimit" });

    // 표식 없는 rate limit 문구는 아직 화면에 남은 것이다. 실행 중이면 끝나지 않았다.
    if (limit.fresh || limit.running) {
      throw new Error("제출하지 않는다: LeetCode가 실행 중이거나 rate limit 문구를 띄우고 있다. 시간을 두고 page를 다시 연다.");
    }
  }

  if (platform === "swea") {
    if ((await run<string[]>(page, { op: "popupTexts" })).length > 0) {
      throw new Error("제출하지 않는다: SWEA page에 이미 popup이 떠 있다. 닫고 다시 확인한다.");
    }

    const sample = await readSweaSample(page, grant.repoRoot, ticket.problem);
    const verdict = dryRunVerdict(plan.expect === "rejected" ? "rejected" : "accepted", await sweaRunOutput(page, sample.input), sample.expected);

    if (!verdict.submit) {
      throw new Error(`제출하지 않는다: ${verdict.reason}`);
    }

    dryRun = { matches: verdict.matches };
  }

  const code = await readCode(page, platform);

  if (platform === "programmers") {
    // CodeMirror `setValue` 뒤 `textarea#code`는 바로 따라오지 않고 `코드 실행`을 누르면 맞춰진다(2026-11-30 실측).
    // 확장은 textarea를 읽으므로, 그것이 허가한 code가 아니면 누르지 않는다.
    const textarea = await run<string | null>(page, { op: "programmersTextarea" });

    if (textarea === null || codeHash(textarea) !== ticket.codeHash) {
      throw new Error("제출하지 않는다: textarea#code(확장이 읽는 값)가 허가한 code와 다르다. runCode로 Run한 뒤 다시 확인한다.");
    }
  }

  const consumed = consumeTicket(readRunState(stateDir, grant.runId), {
    ticketId: grant.ticket,
    liveHash: code === null ? "editor 없음" : codeHash(code),
    liveLanguage: (await readLanguage(page, platform)).language,
    onProblemPage: isProblemPage(platform, EGO_PROBLEMS[platform][ticket.problem], await page.url()),
    now: new Date()
  });

  if (!consumed.ok) {
    throw new Error(`제출하지 않는다: ${consumed.reason}`);
  }

  // 누르기 전에 적는다.
  writeRunState(stateDir, consumed.state);

  const baselineSubmissionId = platform === "leetcode" ? leetcodeSubmissionId(await page.url()) : null;

  if (platform === "leetcode") {
    // id가 없다. 접근성 이름으로 잡는다.
    await page.click('loc=css:button[aria-label="Submit"]', { label: "submit for grading" });
  } else if (platform === "programmers") {
    // 확인 popup이 없다(2026-11-30 실측).
    await page.click("#submit-code", { label: "submit for grading" });
  } else {
    await page.click("#btnf_proposal", { label: "submit for grading" });
    // 네이티브 confirm이 아니라 page가 그리는 popup("제출 가능 횟수가 1회 감소합니다…")이다. 확인을 직접 누른다.
    await page.waitForSelector(".popup_layer.show .btn_blue", { state: "visible", timeout: 10_000 });
    await page.click(".popup_layer.show .btn_blue", { label: "confirm submission" });
  }

  return {
    stage: ticket.stage,
    submissionNumber: consumed.state.submissions?.length ?? 0,
    lines: consumed.submission.lines,
    codeHash: consumed.submission.codeHash,
    judgeArgs: judgeArgs(consumed.state, ticket.stage).join(" "),
    baselineSubmissionId,
    dryRun
  };
}

/** 채점 결과가 화면에 올 때까지 기다린다. 판정은 judge가 하고, 이것은 다음 조작의 시점을 정한다. */
export async function waitForVerdict(
  page: EgoPage,
  platform: CodingPlatform,
  receipt: Pick<SubmitReceipt, "baselineSubmissionId">,
  timeoutMs = 120_000
): Promise<{ verdict: Verdict | "rate-limited" | "timeout" }> {
  const read = async (): Promise<Verdict | "rate-limited" | null> => {
    if (platform === "leetcode") {
      // 결과가 오면 URL이 새 `/submissions/<id>/`가 된다. 앞 결과의 h3를 이번 결과로 읽지 않는다.
      const id = leetcodeSubmissionId(await page.url());

      if (id === null || id === receipt.baselineSubmissionId) {
        const limit = await run<{ fresh: boolean; running: boolean }>(page, { op: "leetcodeRateLimit" });

        return limit.fresh && !limit.running ? "rate-limited" : null;
      }

      const texts = await run<string[]>(page, { op: "leetcodeVerdictTexts" });

      return texts.map((value) => classifyVerdict("leetcode", value)).find((verdict) => verdict !== "other") ?? null;
    }

    if (platform === "programmers") {
      const modal = await run<{ shown: boolean; title: string | null }>(page, { op: "programmersModal" });

      return modal.shown && modal.title !== null && classifyVerdict("programmers", modal.title) !== "other"
        ? classifyVerdict("programmers", modal.title)
        : null;
    }

    const texts = await run<string[]>(page, { op: "popupTexts" });

    return texts.map((value) => classifyVerdict("swea", value)).find((verdict) => verdict !== "other") ?? null;
  };

  return { verdict: (await pollUntil(page, read, timeoutMs)) ?? "timeout" };
}

/** 결과 modal·popup을 닫는다. 다음 Run·제출 전에 부른다. */
export async function dismissVerdict(page: EgoPage, platform: CodingPlatform): Promise<void> {
  if (platform === "programmers") {
    await closeProgrammersModal(page);
  } else if (platform === "swea" && (await run<string[]>(page, { op: "popupTexts" })).length > 0) {
    await page.click(".popup_layer.show .btn_blue", { label: "close result" });
    // 확인 뒤 page가 스스로 다시 읽는다. 곧바로 goto하면 ERR_ABORTED가 난다(2026-11-30 실측).
    await page.waitForTimeout(3000);
  }
}

/** 확장 toast의 지금 node. `run`·`wrong` 단계는 기준과 다른 node가 생기면 실패다. 문구는 읽지 않는다. */
export async function toastProbe(page: EgoPage): Promise<{ id: number; state: string | null } | null> {
  return run(page, { op: "toast" });
}

// ── 확장 page(`chrome-extension://<id>/options/index.html`) ──

interface ExtensionReply {
  readonly ok?: boolean;
  readonly data?: unknown;
  readonly error?: { readonly code?: string };
}

export async function sendToExtension(ext: EgoPage, message: object): Promise<ExtensionReply> {
  return ext.evaluate(
    (m: object) =>
      (globalThis as unknown as { chrome: { runtime: { sendMessage(value: object): Promise<ExtensionReply> } } }).chrome.runtime.sendMessage(m),
    message
  );
}

export interface ConfirmInputs {
  readonly repository: string | null;
  readonly branch: string | null;
  readonly githubConnected: boolean;
  readonly autoSync: boolean;
  /** 확장 자신의 token으로 대상 저장소와 run branch를 읽었는가. */
  readonly appAccess: boolean;
  /** 실패한 호출의 error code. 문구는 담지 않는다. */
  readonly errors: readonly string[];
}

/** `--confirm`·`ego:ticket`에 넘길 값을 확장에서 **되읽는다**. 쓴 응답이 아니라 읽은 값이다. */
export async function readConfirmInputs(
  ext: EgoPage,
  update: { readonly syncRepository: object; readonly syncBranch: { readonly name: string } }
): Promise<ConfirmInputs> {
  const settings = (await sendToExtension(ext, { type: "settings:read" })).data as {
    syncRepository?: { fullName?: string } | null;
    syncBranch?: { name?: string } | null;
    autoSyncEnabled?: boolean;
    isGithubConnected?: boolean;
  };
  const list = await sendToExtension(ext, { type: "github:branches:list", payload: { repository: update.syncRepository } });
  const test = await sendToExtension(ext, {
    type: "github:connection:test",
    payload: { repository: update.syncRepository, branchName: update.syncBranch.name }
  });
  const branches = Array.isArray(list.data) ? (list.data as { name?: string }[]) : [];

  return {
    repository: settings.syncRepository?.fullName ?? null,
    branch: settings.syncBranch?.name ?? null,
    githubConnected: settings.isGithubConnected === true,
    autoSync: settings.autoSyncEnabled === true,
    appAccess: list.ok === true && test.ok === true && branches.some((branch) => branch.name === update.syncBranch.name),
    errors: [list, test].filter((reply) => reply.ok !== true).map((reply) => reply.error?.code ?? "unknown")
  };
}

/** `ConfirmInputs`를 CLI 인자로. `ego:preflight --confirm`과 `ego:ticket`이 같은 인자를 받는다. */
export function confirmArgs(inputs: ConfirmInputs): string {
  return [
    "--repository", inputs.repository ?? "",
    "--branch", inputs.branch ?? "",
    "--github-connected", String(inputs.githubConnected),
    "--app-access", String(inputs.appAccess),
    "--auto-sync", String(inputs.autoSync)
  ].join(" ");
}

/** Sync History의 요약. 제출·Run 전 id를 기준으로 잡고, 뒤에 새 항목만 본다. */
export async function syncHistory(ext: EgoPage): Promise<{ id: string; status: string; platform: string; error: string | null }[]> {
  const entries = ((await sendToExtension(ext, { type: "sync-history:read", payload: { limit: 50 } })).data ?? []) as {
    id: string;
    status: string;
    codingPlatform: string;
    error?: { code?: string } | null;
  }[];

  return entries.map((entry) => ({ id: entry.id, status: entry.status, platform: entry.codingPlatform, error: entry.error?.code ?? null }));
}
