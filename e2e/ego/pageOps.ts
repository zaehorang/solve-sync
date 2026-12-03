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
 * **채점 제출 버튼과 SWEA 채점 확인 popup은 `submitForGrading`만 누른다.** `ego:ticket`이 발급한 허가를
 * 잠금 안에서 한 번 소비해야 누르고, 소비 기록을 상태 파일에 쓴 뒤에 누른다. 누르는 순간에는 page 안의
 * click guard가 editor code·언어·URL을 다시 보고 다르면 click을 막는다. 반환값과 오류 메시지에 code
 * 원문·문제 본문을 담지 않는다(줄 수·hash만).
 *
 * 근거의 범위: page 열기·언어 선택·code 넣기·Run은 2026-11-30 LeetCode·Programmers에서 이 함수로 확인했다.
 * 채점 클릭 이후(`submitForGrading`의 click·`waitForVerdict`·`dismissVerdict`)와 SWEA 전 구간은 A2 조작
 * 기록과 `docs/platforms/`의 실측값을 따랐을 뿐 이 함수로는 아직 돌지 않았다. 가짜 page 테스트(`pageOps.test.ts`)는
 * `pageScript`를 실행하지 않으므로 selector의 근거가 아니다.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { CodingPlatform } from "../../src/shared/types";
import { readRunState, type ExtensionObservation, type RunState, type StageObservation } from "./runState";
import { EGO_PROBLEMS, STAGE_PLAN, SWEA_OFFSCREEN_STAGES, type ProblemRole, type Stage } from "./stages";
import { defaultPaths, updateRunAndApproval, updateRunState, type StorePaths } from "./stateStore";
import { consumeTicket, judgeArgs, recordObservation, settingsProblem, type ExtensionSettings } from "./submitGate";
import {
  SWEA_POPUP_RULES,
  classifySweaPopup,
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
  offscreenLinesProblem,
  positiveLineCount,
  answerShape,
  pageMatcher,
  parseSubmitCount,
  programmersRunFinished,
  problemUrl,
  type PageMatcher,
  type PopupRule,
  type SweaPopup,
  type GradedLanguage,
  type Verdict
} from "./submitLogic";

/** 이 층이 쓰는 ego Page API. ego는 Playwright가 아니므로 여기 적은 것만 쓴다(`ego-browser skill`). */
export interface EgoPage {
  /** 이 page가 속한 ego TaskSpace. TaskSpace는 만들 때 profile이 정해진다. */
  readonly spaceId?: number;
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
  | { readonly op: "toast" }
  | {
      readonly op: "armGuard";
      readonly platform: CodingPlatform;
      /** guard가 지킬 버튼의 CSS selector. */
      readonly selector: string;
      /** 있으면 click 순간 editor code·언어·URL이 이 값이어야 한다. */
      readonly code?: string;
      readonly language?: string;
      readonly matcher?: PageMatcher;
      /** Programmers: click 순간 `textarea#code`(확장이 읽는 값)도 이 code여야 한다. */
      readonly textarea?: boolean;
      /** SWEA: click 순간 `input#contestProbId`가 이 값이어야 한다. */
      readonly contestProbId?: string;
      /** SWEA popup: click 순간 버튼이 속한 popup의 종류가 이것이어야 한다. */
      readonly popup?: { readonly kind: string; readonly rules: readonly PopupRule[] };
      /** SWEA 화면 밖 줄 단계: click 순간 code를 가진 editor가 하나이고, 그 editor가 이 줄 수이며, 렌더 줄 수가
       * 1 이상 이 값 미만이어야 한다. */
      readonly offscreenLines?: number;
    }
  | { readonly op: "sweaContestProbId" }
  | { readonly op: "renderedLines" }
  | { readonly op: "editorLines" }
  | { readonly op: "markModalTitle" }
  | { readonly op: "markLeetcodeResult" }
  | { readonly op: "guardResult" }
  | { readonly op: "exists"; readonly selector: string }
  | { readonly op: "markPopup"; readonly index: number; readonly text: string; readonly kind: SweaPopup };

// page 전역(monaco, CodeMirror)은 타입이 없어 `any`로 읽는다.
export function pageScript(arg: PageOp): unknown {
  const doc = document;
  const solutionModel = (): any => {
    const editors: any[] = (window as any).monaco?.editor.getEditors() ?? [];
    // LeetCode page에는 Monaco가 둘 있다. 풀이 editor는 language가 plaintext가 아닌 쪽이다(2026-08-25 실측).
    const solution = editors.filter((e) => e.getModel().getLanguageId() !== "plaintext");

    return (solution.length > 0 ? solution : editors)[0]?.getModel() ?? null;
  };
  // CodeMirror instance가 붙은 host만 editor로 본다. 첫 `.CodeMirror`에 instance가 없어도 뒤의 editor를 찾는다.
  const editorHosts = (): Element[] =>
    [...doc.querySelectorAll(".CodeMirror")].filter((host) => typeof (host as any).CodeMirror?.getValue === "function");
  const codeMirror = (): any => (editorHosts()[0] as any)?.CodeMirror ?? null;
  // SWEA는 제품 bridge(`src/content/sweaEditorBridge.ts` `readSweaEditorCode`)와 같은 규칙으로 읽는다:
  // 문서 순서로 첫 비어 있지 않은 instance. guard·hash가 확장이 commit할 바로 그 값을 본다.
  const sweaCodeHosts = (): Element[] =>
    editorHosts().filter((host) => {
      const value = (host as any).CodeMirror.getValue();

      return typeof value === "string" && value.length > 0;
    });
  // 화면 밖 줄 관찰: code를 가진 editor가 정확히 하나일 때만 그 host 안의 `.CodeMirror-line`을 센다. 둘 이상이면
  // 어느 쪽이 제출 editor인지 page 밖에서 정할 수 없으므로 `null`(관찰 실패)이다.
  const sweaRendered = (): { rendered: number; lines: number } | null => {
    const hosts = sweaCodeHosts();

    if (hosts.length !== 1) {
      return null;
    }

    const value = String((hosts[0] as any).CodeMirror.getValue());

    return { rendered: hosts[0]!.querySelectorAll(".CodeMirror-line").length, lines: value.split("\n").length };
  };
  const text = (node: Element | null | undefined): string | null => (node as HTMLElement | null | undefined)?.innerText ?? null;
  const codeOf = (platform: CodingPlatform): string | null =>
    platform === "leetcode"
      ? (solutionModel()?.getValue() ?? null)
      : platform === "swea"
        ? ((sweaCodeHosts()[0] as any)?.CodeMirror.getValue() ?? null)
        : (codeMirror()?.getValue() ?? null);
  const languageOf = (platform: CodingPlatform): string | null => {
    if (platform === "leetcode") {
      return solutionModel()?.getLanguageId() ?? null;
    }

    if (platform === "programmers") {
      return doc.querySelector("[data-language].active")?.getAttribute("data-language") ?? null;
    }

    return (doc.querySelector("select#sel_lang") as HTMLSelectElement | null)?.value ?? null;
  };
  // Run을 연달아 누르면 결과 대신 이 문구가 뜬다(2026-11-30 실측). 채점 제출에도 같은 제한이 있을 수 있다.
  const rateLimitLeaves = (): Element[] =>
    [...doc.querySelectorAll("div, span, p")].filter(
      (node) => node.children.length === 0 && node.textContent?.includes("You are submitting too frequently") === true
    );

  switch (arg.op) {
    case "readCode":
      return codeOf(arg.platform);
    case "writeCode": {
      const target = arg.platform === "leetcode" ? solutionModel() : codeMirror();

      if (target === null) {
        return false;
      }

      target.setValue(arg.code);

      return true;
    }
    case "readLanguage":
      return languageOf(arg.platform);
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
      // 관찰(2026-11-30): Accepted는 `[data-e2e-locator="submission-result"]`가 있었고, 0/66 오답은 그것이 없어 판정 코드가
      // `h3`를 읽는다(결과 탭 제목에도 같은 판정이 표시된다). 그 오답의 h3 text는 `Wrong Answer0 / 66 testcases passed`였다.
      // 현재 제출의 결과 패널을 가리키는 selector는 실측 근거가 없어 쓰지 않고 모든 `h3`를 후보로 돌려준다.
      // 한계: 다른 제출의 결과 h3가 함께 남아 있어도 후보를 걸러내지 못한다. `waitForVerdict`가 후보 판정이 서로
      // 다르면 결정하지 않고 기다리는 것으로만 막는다(전부 같은 판정이면 그 판정으로 본다).
      // 채점 click 직전에 단 표식(`markLeetcodeResult`)이 있는 node는 앞 제출의 결과라 후보에서 뺀다.
      // 남은 위험: 대기 중 앞 오답이 새 node로 다시 그려지면 그것을 이번 결과로 읽을 수 있다. 이번 제출이 실제로 Accepted였다면
      // 확장 toast·Sync History가 생겨 `wrong` 관찰이 실패하고 judge도 commit 수로 잡으므로 다음 제출 허가는 열리지 않는다.
      return [
        text(doc.querySelector('[data-e2e-locator="submission-result"]:not([data-ego-before])')),
        ...[...doc.querySelectorAll("h3:not([data-ego-before])")].map(text)
      ].filter((value): value is string => value !== null);
    case "programmersModal": {
      const root = doc.querySelector("#modal-dialog");
      const title = root?.querySelector(".modal-title");

      return { shown: root?.classList.contains("show") === true, title: text(title), fresh: title !== null && title !== undefined && !title.hasAttribute("data-ego-before") };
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
    case "armGuard": {
      // 누르는 순간 page가 허가한 상태인지 본다. window capture 단계에서 버튼 안의 click을 먼저 받고,
      // 다르면 기본 동작과 전파를 막는다. 검증과 click 사이에 editor·언어·route가 바뀌는 틈을 없앤다.
      const w = window as any;

      if (doc.querySelector(arg.selector) === null) {
        return false;
      }

      if (w.__egoGuardHandler !== undefined) {
        window.removeEventListener("click", w.__egoGuardHandler, true);
      }

      const handler = (event: Event): void => {
        const button = doc.querySelector(arg.selector);

        if (button === null || !(event.target instanceof Node) || !button.contains(event.target)) {
          return;
        }

        window.removeEventListener("click", handler, true);
        w.__egoGuardHandler = undefined;

        const normalize = (value: string | null | undefined): string | null => (value ?? null) === null ? null : (value as string).replace(/\r\n/gu, "\n").trimEnd();
        const urlOk = (): boolean => {
          const m = arg.matcher;

          if (m === undefined) {
            return true;
          }

          const url = new URL(location.href);

          return (
            url.hostname === m.hostname &&
            (m.pathname === undefined || url.pathname === m.pathname) &&
            (m.pathnamePrefix === undefined || url.pathname.startsWith(m.pathnamePrefix)) &&
            (m.query === undefined || url.searchParams.get(m.query.name) === m.query.value)
          );
        };
        const offscreenOk = (lines: number): boolean => {
          const seen = sweaRendered();

          return seen !== null && seen.lines === lines && seen.rendered >= 1 && seen.rendered < lines;
        };
        const popupKind = (): string => {
          const value = (text(button.closest(".popup_layer")) ?? "").replace(/\u00a0/gu, " ").trim();
          const rule = arg.popup?.rules.find(
            (candidate) => candidate.startsWith.some((prefix) => value.startsWith(prefix)) || candidate.includes.some((part) => value.includes(part))
          );

          return rule?.kind ?? "other";
        };
        // 관찰 중 예외(editor getValue가 throw 등)는 통과가 아니라 차단이다. 예외가 handler를 끊으면
        // preventDefault 없이 click이 page로 간다(fail-open).
        const reasonOf = (): string | null => {
          return arg.popup !== undefined && popupKind() !== arg.popup.kind
            ? "popup"
            : arg.code !== undefined && codeOf(arg.platform) !== arg.code
              ? "code"
              : arg.language !== undefined && languageOf(arg.platform) !== arg.language
                ? "language"
                : !urlOk()
                  ? "url"
                  : arg.textarea === true && normalize((doc.querySelector("textarea#code") as HTMLTextAreaElement | null)?.value) !== normalize(arg.code)
                    ? "textarea"
                    : arg.contestProbId !== undefined && (doc.querySelector("input#contestProbId") as HTMLInputElement | null)?.value !== arg.contestProbId
                      ? "contestProbId"
                      : arg.offscreenLines !== undefined && !offscreenOk(arg.offscreenLines)
                        ? "offscreen"
                        : null;
        };
        let reason: string | null;

        try {
          reason = reasonOf();
        } catch {
          reason = "observe-error";
        }

        w.__egoGuard = reason === null ? { result: "passed" } : { result: "blocked", reason };

        if (reason !== null) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      };

      w.__egoGuard = { result: "armed" };
      w.__egoGuardHandler = handler;
      window.addEventListener("click", handler, true);

      return true;
    }
    case "exists":
      return doc.querySelector(arg.selector) !== null;
    case "renderedLines":
      // CodeMirror는 화면에 보이는 줄(과 약간의 여유)만 DOM에 그린다. code를 가진 editor 하나의 host 안만 센다(`sweaRendered`).
      // 2026-08-26 풀사이클은 document 전체의 `.CodeMirror-line`을 셌고 123줄 중 29줄이었다.
      return sweaRendered()?.rendered ?? null;
    case "editorLines":
      // 화면 밖 줄 관찰과 같은 editor(code를 가진 editor 하나)의 줄 수. 하나가 아니면 `null`.
      return sweaRendered()?.lines ?? null;
    case "sweaContestProbId":
      // SWEA 풀이 page의 문제 식별자는 이 hidden input에만 있다(docs/platforms/SWEA.md).
      return (doc.querySelector("input#contestProbId") as HTMLInputElement | null)?.value ?? null;
    case "markLeetcodeResult":
      // 채점 click 직전에 앞 제출의 결과 node에 표식을 단다. 판정은 표식 없는(이후 새로 그려진) node만 본다.
      // LeetCode 결과 h3는 두 번째 결과에서 새 node다(docs/platforms/LEETCODE.md, #78 실측).
      doc.querySelectorAll('[data-e2e-locator="submission-result"], h3').forEach((node) => node.setAttribute("data-ego-before", ""));

      return true;
    case "markModalTitle":
      // 앞 결과의 title에 표식을 단다. 결과 대기는 표식 없는(새로 그려진) title만 본다.
      doc.querySelectorAll("#modal-dialog .modal-title").forEach((node) => node.setAttribute("data-ego-before", ""));

      return true;
    case "guardResult": {
      const w = window as any;

      if (w.__egoGuardHandler !== undefined) {
        window.removeEventListener("click", w.__egoGuardHandler, true);
        w.__egoGuardHandler = undefined;
      }

      const result = w.__egoGuard ?? null;

      w.__egoGuard = undefined;

      return result;
    }
    case "markPopup": {
      const node = [...doc.querySelectorAll(".popup_layer.show")][arg.index];

      // 읽은 뒤 popup이 바뀌었으면 표식을 달지 않는다.
      if (node === undefined || text(node) !== arg.text) {
        return false;
      }

      doc.querySelectorAll(`[data-ego-popup="${arg.kind}"]`).forEach((other) => other.removeAttribute("data-ego-popup"));
      node.setAttribute("data-ego-popup", arg.kind);

      return true;
    }
  }
}

const run = <R>(page: EgoPage, arg: PageOp): Promise<R> => page.evaluate(pageScript, arg) as Promise<R>;

/** `read`가 값을 낼 때까지 `intervalMs`마다 부른다. 횟수로 센다(가짜 page의 대기가 즉시 끝나도 같은 횟수다). */
async function pollUntil<T>(page: EgoPage, read: () => Promise<T | null>, timeoutMs: number, intervalMs = 500): Promise<T | null> {
  const attempts = Math.max(1, Math.ceil(timeoutMs / intervalMs));

  for (let attempt = 1; ; attempt += 1) {
    const value = await read();

    if (value !== null || attempt >= attempts) {
      return value;
    }

    await page.waitForTimeout(intervalMs);
  }
}

/** SWEA popup 가운데 `kind`인 것 하나에 표식을 달고 그 확인 버튼을 누른다. 다른 popup은 누르지 않는다.
 * 채점 확인(`submit-confirm`)은 여기서 누르지 않는다 — `submitForGrading`만 guard와 함께 누른다. */
async function clickSweaPopup(page: EgoPage, kind: Exclude<SweaPopup, "submit-confirm" | "other">, timeoutMs: number): Promise<boolean> {
  const marked = await pollUntil(
    page,
    async () => {
      const texts = await run<string[]>(page, { op: "popupTexts" });
      const index = texts.findIndex((value) => classifySweaPopup(value) === kind);

      return index >= 0 && (await run<boolean>(page, { op: "markPopup", index, text: texts[index]!, kind })) ? true : null;
    },
    timeoutMs
  );

  if (marked === null) {
    return false;
  }

  const selector = `.popup_layer.show[data-ego-popup="${kind}"] .btn_blue`;

  // 표식을 단 뒤 같은 node가 다른 popup(특히 채점 확인)으로 바뀔 수 있다. click 순간 page 안에서 종류를 다시 본다.
  if (!(await run<boolean>(page, { op: "armGuard", platform: "swea", selector, popup: { kind, rules: SWEA_POPUP_RULES } }))) {
    return false;
  }

  return (await guardedClick(page, selector, `confirm ${kind}`)) === "passed";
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

    // 언어를 바꾸면 "작성 중인 코드가 지워집니다" popup이 뜬다. 그 popup만 확인을 누른 뒤 code를 넣는다(2026-11-30 실측).
    await clickSweaPopup(page, "language-change", 5000);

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
  // SWEA의 문제 식별자는 URL이 아니라 `input#contestProbId`다. 둘 다 그 문제여야 한다.
  const onProblemPage =
    isProblemPage(platform, problem, await page.url()) &&
    (platform !== "swea" || (await run<string | null>(page, { op: "sweaContestProbId" })) === problem.pageKey);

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

/** SWEA editor가 지금 DOM에 렌더한 줄 수(양의 정수). code를 가진 editor가 하나가 아니거나 값이 양의 정수가 아니면
 * `null`. 원문은 읽지 않는다. */
export async function readRenderedLines(page: EgoPage): Promise<number | null> {
  return positiveLineCount(await run<unknown>(page, { op: "renderedLines" }));
}

/** SWEA 화면 밖 줄을 관찰하는 editor의 지금 줄 수(양의 정수). 관찰할 editor가 하나가 아니면 `null`. 원문은 읽지 않는다. */
export async function readEditorLines(page: EgoPage): Promise<number | null> {
  return positiveLineCount(await run<unknown>(page, { op: "editorLines" }));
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

/** SWEA Run. `expectCode`를 주면 입력을 채운 뒤부터 Run 결과가 올 때까지 매번 editor가 그 code인지 본다.
 * 다른 code로 Run하고 결과 직전에 되돌려 놓는 경로를 막는다. */
async function sweaRunOutput(page: EgoPage, input: string, expectCode?: string): Promise<string> {
  const assertEditor = async (): Promise<void> => {
    if (expectCode !== undefined) {
      const now = await readCode(page, "swea");

      if (now === null || codeHash(now) !== codeHash(expectCode)) {
        throw new Error("제출하지 않는다: dry-run 동안 editor가 허가한 code가 아니었다.");
      }
    }
  };

  await page.fill("#scs_input", input);
  await assertEditor();

  const runs = await run<number>(page, { op: "sweaPrepareRun" });

  if (runs !== 1) {
    throw new Error(`SWEA Run 버튼(text가 Run인 a)이 ${runs}개다. 하나여야 한다.`);
  }

  await page.click("a[data-qa-run]", { label: "run sample" });

  // 끝은 오류가 떴거나 완료 로그가 떴는지로 본다. 비어 있지 않은지만 보면 "실행을 시작합니다"에 먼저 걸린다.
  const done = await pollUntil(
    page,
    async () => {
      await assertEditor();

      return (await run<boolean>(page, { op: "sweaRunDone" })) ? true : null;
    },
    60_000
  );

  if (done === null) {
    throw new Error("SWEA Run 결과가 60초 안에 오지 않았다.");
  }

  await assertEditor();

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

        // 실행 중에는 값이 빈 `실행 결과 〉` 줄이 있다. 그것이 남아 있으면 끝나지 않았다.
        return changed && steady >= 4 && now.trim() !== "" && programmersRunFinished(now) ? now : null;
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

  const closed = await pollUntil(page, async () => ((await run<{ shown: boolean }>(page, { op: "programmersModal" })).shown ? null : true), 10_000);

  // 앞 결과가 화면에 남으면 다음 결과를 그것과 구분할 수 없다. 진행하지 않는다.
  if (closed === null) {
    throw new Error("제출하지 않는다: 앞 결과 modal이 닫히지 않았다.");
  }
}

export interface SubmitGrant {
  /** 저장소(worktree) 루트의 절대 경로. 실행 상태 파일과 fixture를 여기서 읽는다. */
  readonly repoRoot: string;
  readonly runId: string;
  /** `ego:ticket`이 낸 허가 id. `runStage`에는 없다. */
  readonly ticket?: string;
  /** 테스트용. 없으면 `defaultPaths(repoRoot)`. */
  readonly paths?: StorePaths;
}

const pathsOf = (grant: SubmitGrant): StorePaths => grant.paths ?? defaultPaths(grant.repoRoot);

export interface SubmitReceipt {
  readonly stage: Stage;
  /** 이번 run에서 몇 번째 채점 제출인가. */
  readonly submissionNumber: number;
  /** 승인 전체에서 몇 번째 채점 제출인가. */
  readonly approvalSubmissionNumber: number;
  readonly lines: number;
  /** SWEA만: 누르기 직전 editor가 렌더한 `.CodeMirror-line` 수. 다른 플랫폼은 `null`. */
  readonly renderedLines: number | null;
  readonly codeHash: string;
  /** `npm run -s ego:judge -- <이 값>`. */
  readonly judgeArgs: string;
  readonly verdict: Verdict | "rate-limited" | "timeout";
  readonly observation: StageObservation;
  readonly dryRun: { readonly matches: boolean } | null;
}

/** 누르기 직전 page의 code·언어·URL. guard에 그대로 넘긴다. */
async function snapshotPage(page: EgoPage, platform: CodingPlatform): Promise<{ code: string | null; language: string | null; url: string }> {
  return { code: await readCode(page, platform), language: (await readLanguage(page, platform)).raw, url: await page.url() };
}

/** guard를 단 버튼을 누르고 guard의 판정을 돌려준다. `passed`가 아니면 그 click은 page에 닿지 않았다. */
async function guardedClick(page: EgoPage, clickSelector: string, label: string): Promise<string> {
  await page.click(clickSelector, { label });

  const result = await run<{ result: string; reason?: string } | null>(page, { op: "guardResult" });

  return result?.result === "passed" ? "passed" : result?.result === "blocked" ? `blocked(${result.reason ?? "?"})` : "click이 버튼에 닿지 않았다";
}

const SUBMIT_BUTTON: Record<CodingPlatform, { click: string; css: string }> = {
  // LeetCode는 id가 없다. 접근성 이름으로 잡는다.
  leetcode: { click: 'loc=css:button[aria-label="Submit"]', css: 'button[aria-label="Submit"]' },
  // 확인 popup이 없다(2026-11-30 실측).
  programmers: { click: "#submit-code", css: "#submit-code" },
  // 누르면 page가 그리는 채점 확인 popup이 뜬다. 채점은 그 확인을 눌러야 시작한다.
  swea: { click: "#btnf_proposal", css: "#btnf_proposal" }
};

const SWEA_CONFIRM_CSS = '.popup_layer.show[data-ego-popup="submit-confirm"] .btn_blue';

/** 채점 제출 한 단계: 확인 → 허가 소비 → guard click → 결과 대기 → 관찰 기록 → 결과 닫기.
 *
 * 누르기 전에 다시 본다: 확장 설정(지금 다시 읽은 값), 같은 확장·TaskSpace, 문제 page, 언어, editor hash,
 * Programmers `textarea#code`, SWEA는 dry-run(시작 전에 editor hash를 먼저 본다)과 제출횟수, 기준 Python 단계의
 * 화면 밖 줄(editor 줄 수 = 허가의 줄 수, 소비 직전 렌더 줄 수 < 넣은 줄 수, `SWEA_OFFSCREEN_STAGES`). 하나라도
 * 어긋나면 누르지 않고 throw한다. 소비는 잠금 안에서 상태 파일을 다시 읽어 한 번만 성공한다. 소비 기록은
 * 누르기 **전에** 상태 파일과 승인 파일에 쓴다 — 누른 뒤 죽어도 제출 수에 센다.
 *
 * 누른 뒤에는 결과 화면의 판정과 기준 뒤 새 toast·Sync History를 관찰해 상태 파일에 남긴다. `wrong` 단계는
 * 이 관찰(새 오답 판정, 새 toast·항목 없음)이 있어야 다음 허가가 나온다. */
export async function submitForGrading(page: EgoPage, ext: EgoPage, grant: SubmitGrant): Promise<SubmitReceipt> {
  const paths = pathsOf(grant);
  const state = readRunState(paths.stateDir, grant.runId);
  const ticket = state.ticket;

  if (grant.ticket === undefined || ticket === undefined || ticket.id !== grant.ticket) {
    throw new Error("제출하지 않는다: 이 제출 허가가 실행 상태에 없다. ego:ticket으로 발급받는다.");
  }

  const platform = state.platform;
  const plan = STAGE_PLAN[ticket.stage];
  const matcher = pageMatcher(platform, EGO_PROBLEMS[platform][ticket.problem]);
  const expectedLanguage = LANGUAGE_VALUE[platform][ticket.language as GradedLanguage];
  let dryRun: { matches: boolean } | null = null;

  // 관찰의 기준은 누르기 전에 잡는다.
  const seen = new Set((await syncHistory(ext)).map((entry) => entry.id));
  const baselineToast = await toastProbe(page);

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

    // SWEA의 문제 식별자는 `input#contestProbId`다. URL이 맞아도 그것이 다르면 다른 문제다.
    if ((await run<string | null>(page, { op: "sweaContestProbId" })) !== EGO_PROBLEMS.swea[ticket.problem].pageKey) {
      throw new Error("제출하지 않는다: input#contestProbId가 허가한 문제가 아니다.");
    }

    // dry-run 전에, 그리고 Run 결과가 올 때까지 매번 editor가 허가한 code인지 본다.
    const before = await readCode(page, platform);

    if (before === null || codeHash(before) !== ticket.codeHash) {
      throw new Error("제출하지 않는다: dry-run 전 editor가 허가한 code가 아니다.");
    }

    const sample = await readSweaSample(page, grant.repoRoot, ticket.problem);
    const verdict = dryRunVerdict(plan.expect === "rejected" ? "rejected" : "accepted", await sweaRunOutput(page, sample.input, before), sample.expected);

    if (!verdict.submit) {
      throw new Error(`제출하지 않는다: ${verdict.reason}`);
    }

    dryRun = { matches: verdict.matches };
  }

  const live = await snapshotPage(page, platform);

  if (live.code === null || codeHash(live.code) !== ticket.codeHash) {
    throw new Error("제출하지 않는다: editor가 허가한 code가 아니다.");
  }

  const offscreenStage = platform === "swea" && SWEA_OFFSCREEN_STAGES.includes(ticket.stage);

  // codeHash는 끝 개행·공백을 무시하므로 hash가 같아도 줄 수는 다를 수 있다. 화면 밖 줄 단계는 commit 줄 수를
  // 허가의 줄 수로 판정하므로, editor의 실제 줄 수가 다르면 judge가 뒤늦게 실패할 제출이다. 허가를 쓰기 전에 멈춘다.
  if (offscreenStage && lineCount(live.code) !== ticket.lines) {
    throw new Error(`제출하지 않는다: editor 줄 수(${lineCount(live.code)})가 허가의 줄 수(${ticket.lines})와 다르다. code 파일 그대로 다시 넣는다.`);
  }

  if (platform === "programmers") {
    // CodeMirror `setValue` 뒤 `textarea#code`는 바로 따라오지 않고 `코드 실행`을 누르면 맞춰진다(2026-11-30 실측).
    // 확장은 textarea를 읽으므로, 그것이 허가한 code가 아니면 누르지 않는다.
    const textarea = await run<string | null>(page, { op: "programmersTextarea" });

    if (textarea === null || codeHash(textarea) !== ticket.codeHash) {
      throw new Error("제출하지 않는다: textarea#code(확장이 읽는 값)가 허가한 code와 다르다. runCode로 Run한 뒤 다시 확인한다.");
    }
  }

  if (platform === "leetcode") {
    await run(page, { op: "markLeetcodeResult" });
  }

  if (platform === "programmers") {
    // 앞 결과의 title에 표식을 단다. 결과 대기는 새로 그려진 title만 이번 결과로 읽는다.
    await run(page, { op: "markModalTitle" });
  }

  const extension = await readExtension(ext);
  const sweaCount = platform === "swea" ? await readSubmitCount(page) : null;

  if (!(await run<boolean>(page, { op: "exists", selector: SUBMIT_BUTTON[platform].css }))) {
    throw new Error(`제출하지 않는다: 제출 버튼(${SUBMIT_BUTTON[platform].css})이 없다.`);
  }

  // SWEA 화면 밖 줄: 소비 직전(확장 확인의 GitHub 요청 뒤, 마지막 await)에 렌더 줄 수를 읽어 제출 기록에 남긴다.
  // 기준 Python 단계에서 화면 밖 줄이 없으면 judge가 실패할 제출이라 허가를 쓰지 않고 멈춘다(SWEA는 횟수 상한이 있다).
  // 그 밖의 SWEA 단계는 기록만 하므로 관찰이 실패해도 `null`로 남기고 제출을 막지 않는다.
  // 이 값과 click 사이의 틈은 page 안 click guard(`offscreenLines`)가 click 순간 다시 본다.
  const renderedLines = platform !== "swea" ? null : offscreenStage ? await readRenderedLines(page) : await readRenderedLines(page).catch(() => null);

  if (offscreenStage) {
    // 앞의 줄 수 확인 뒤 확장 확인(GitHub 요청)을 기다리는 사이 editor가 바뀌었을 수 있다(끝 개행 삭제는 hash로 안 보인다).
    // 렌더 줄 수와 같은 시점에 다시 보고, 다르면 허가를 쓰기 전에 멈춘다.
    const editorLines = await readEditorLines(page);

    if (editorLines !== ticket.lines) {
      throw new Error(`제출하지 않는다: 소비 직전 editor 줄 수(${editorLines ?? "읽지 못함"})가 허가의 줄 수(${ticket.lines})와 다르다.`);
    }

    const problem = offscreenLinesProblem(renderedLines, ticket.lines);

    if (problem !== null) {
      throw new Error(`제출하지 않는다: ${problem}`);
    }
  }

  const consumed = updateRunAndApproval<ReturnType<typeof consumeTicket>>(paths, grant.runId, (current, approval) => {
    const result = consumeTicket(current, {
      ticketId: grant.ticket ?? "",
      liveHash: codeHash(live.code ?? ""),
      liveLanguage: languageFromControl(platform, live.language),
      onProblemPage: isProblemPage(platform, EGO_PROBLEMS[platform][ticket.problem], live.url),
      pageSpaceId: page.spaceId ?? null,
      extension,
      sweaCount,
      ...(platform === "swea" ? { renderedLines } : {}),
      approval,
      now: new Date()
    });

    return result.ok
      ? { state: { ...result.state, observation: extension }, approval: result.approval, result }
      : { result };
  });

  if (!consumed.ok) {
    throw new Error(`제출하지 않는다: ${consumed.reason}`);
  }

  // 확장 확인(GitHub 요청 둘)을 기다리는 사이 설정이 바뀌었을 수 있다. 누르기 직전에 설정만 다시 읽는다.
  await assertSettingsStill(ext, consumed.state);

  const guard = {
    platform,
    code: live.code,
    language: expectedLanguage,
    matcher,
    textarea: platform === "programmers",
    ...(platform === "swea" ? { contestProbId: EGO_PROBLEMS.swea[ticket.problem].pageKey } : {}),
    ...(offscreenStage ? { offscreenLines: ticket.lines } : {})
  };

  // guard는 소비에 성공한 호출만 단다. 같은 허가로 겹친 다른 호출이 page의 guard를 건드리지 못한다.
  if (!(await run<boolean>(page, { op: "armGuard", selector: SUBMIT_BUTTON[platform].css, ...guard }))) {
    throw new Error("제출 버튼이 사라져 guard를 달지 못했다. 허가는 소비됐고 누르지 않았다. 멈추고 보고한다.");
  }

  const clicked = await guardedClick(page, SUBMIT_BUTTON[platform].click, "submit for grading");

  if (clicked !== "passed") {
    throw new Error(`채점 제출 click이 guard에 막혔거나 닿지 않았다(${clicked}). 허가는 소비됐고 제출 기록은 남는다. 멈추고 보고한다.`);
  }

  if (platform === "swea") {
    // 채점 확인 popup만 고른다. 누르는 순간 guard가 editor·언어·URL을 다시 본다.
    const index = await pollUntil(
      page,
      async () => {
        const texts = await run<string[]>(page, { op: "popupTexts" });
        const found = texts.findIndex((value) => classifySweaPopup(value) === "submit-confirm");

        return found >= 0 && (await run<boolean>(page, { op: "markPopup", index: found, text: texts[found]!, kind: "submit-confirm" })) ? found : null;
      },
      10_000
    );

    if (index === null) {
      throw new Error("SWEA 채점 확인 popup을 찾지 못했다. 채점은 시작되지 않았을 수 있지만 허가는 소비됐다. 멈추고 보고한다.");
    }

    // 채점은 이 확인에서 시작한다. 확장 설정이 바뀌었거나 허가가 만료됐으면 누르지 않는다.
    await assertSettingsStill(ext, consumed.state);

    if (!(await run<boolean>(page, { op: "armGuard", selector: SWEA_CONFIRM_CSS, ...guard, popup: { kind: "submit-confirm", rules: SWEA_POPUP_RULES } }))) {
      throw new Error("SWEA 채점 확인 버튼이 사라졌다. 누르지 않았다. 허가는 소비됐다. 멈추고 보고한다.");
    }

    // 만료는 click 직전, 마지막 await 뒤에 본다. 앞의 확인들을 기다리는 사이 만료될 수 있다.
    if (Date.now() > Date.parse(ticket.expiresAt)) {
      await run(page, { op: "guardResult" });
      throw new Error("SWEA 채점 확인 전에 제출 허가가 만료됐다. 확인을 누르지 않았다. 허가는 소비됐다. 멈추고 보고한다.");
    }

    const confirmed = await guardedClick(page, SWEA_CONFIRM_CSS, "confirm submission");

    if (confirmed !== "passed") {
      throw new Error(`SWEA 채점 확인 click이 guard에 막혔거나 닿지 않았다(${confirmed}). 멈추고 보고한다.`);
    }
  }

  const { verdict } = await waitForVerdict(page, platform, { baselineSubmissionId: leetcodeSubmissionId(live.url) });
  const observed = await observeAfter(page, ext, platform, seen, baselineToast, verdict === "accepted" ? "accepted" : "quiet");
  const observation: StageObservation = { stage: ticket.stage, verdict, ...observed, at: new Date().toISOString() };
  const after = updateRunState(paths, grant.runId, (current) => recordObservation(current, observation));

  await dismissVerdict(page, platform);

  return {
    stage: ticket.stage,
    submissionNumber: consumed.state.submissions?.length ?? 0,
    approvalSubmissionNumber: consumed.approval.submissions.length,
    lines: consumed.submission.lines,
    renderedLines: consumed.submission.renderedLines ?? null,
    codeHash: consumed.submission.codeHash,
    judgeArgs: judgeArgs(after, ticket.stage).join(" "),
    verdict,
    observation,
    dryRun
  };
}

/** `run` 단계: 같은 문제에서 Run(채점 없음)하고, 새 Run 결과와 새 toast·Sync History 없음을 관찰해 남긴다.
 * 이 관찰이 있어야 `wrong` 허가가 나온다. 허가가 필요 없다(채점이 아니다). */
export async function runStage(page: EgoPage, ext: EgoPage, grant: SubmitGrant): Promise<StageObservation> {
  const paths = pathsOf(grant);
  const state = readRunState(paths.stateDir, grant.runId);
  const platform = state.platform;

  if (!isProblemPage(platform, EGO_PROBLEMS[platform].primary, await page.url())) {
    throw new Error("run 단계는 기준 문제 page에서 한다.");
  }

  const seen = new Set((await syncHistory(ext)).map((entry) => entry.id));
  const baselineToast = await toastProbe(page);
  const result = await runCode(page, platform, platform === "swea" ? await readSweaSample(page, grant.repoRoot, "primary") : undefined);
  const observed = await observeAfter(page, ext, platform, seen, baselineToast, "quiet");
  const observation: StageObservation = {
    stage: "run",
    ran: result.fresh,
    sampleMatches: result.sample?.matches ?? null,
    ...observed,
    at: new Date().toISOString()
  };

  updateRunState(paths, grant.runId, (current) => recordObservation(current, observation));

  return observation;
}

/** 기준 뒤 새 toast와 Sync History 항목을 모은다. `accepted`는 이 플랫폼의 새 항목이 `syncing`을 벗어날
 * 때까지(최대 3분), `quiet`는 30초 동안 본다. */
async function observeAfter(
  page: EgoPage,
  ext: EgoPage,
  platform: CodingPlatform,
  seen: ReadonlySet<string>,
  baselineToast: { id: number } | null,
  mode: "accepted" | "quiet"
): Promise<{ newToasts: string[]; newHistory: string[]; error?: string }> {
  const toasts = new Map<number, string>();
  let history: { status: string; platform: string }[] = [];
  let error: string | undefined;

  await pollUntil(
    page,
    async () => {
      try {
        const toast = await toastProbe(page);

        if (toast !== null && toast.id !== baselineToast?.id) {
          toasts.set(toast.id, toast.state ?? "unknown");
        }

        history = (await syncHistory(ext)).filter((entry) => !seen.has(entry.id));
      } catch (failure) {
        // 읽지 못한 것은 "변화 없음"이 아니다. 관찰 실패로 남기고 멈춘다.
        error = failure instanceof Error ? failure.message : String(failure);

        return true;
      }

      return mode === "accepted" && history.some((entry) => entry.platform === platform && entry.status !== "syncing") ? true : null;
    },
    mode === "accepted" ? 180_000 : 30_000
  );

  return { newToasts: [...toasts.values()], newHistory: history.map((entry) => `${entry.platform}:${entry.status}`), ...(error === undefined ? {} : { error }) };
}

/** 채점 결과가 화면에 올 때까지 기다린다. 판정은 judge가 하고, 이것은 다음 조작의 시점을 정한다. */
export async function waitForVerdict(
  page: EgoPage,
  platform: CodingPlatform,
  receipt: { readonly baselineSubmissionId: string | null },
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

      // 채점 중 문구(`Pending`·`Judging`)가 보이면 결과가 아직 아니다. 다른 후보가 있어도 정하지 않고 기다린다.
      if (texts.some((value) => /^(Pending|Judging)/u.test(value.replace(/\u00a0/gu, " ").trim()))) {
        return null;
      }

      // 후보 판정이 충돌하면(결과 패널을 가리지 못하는 한계) 어느 쪽이 이번 제출인지 모르니 정하지 않고 기다린다.
      const verdicts = new Set(texts.map((value) => classifyVerdict("leetcode", value)).filter((verdict) => verdict !== "other"));

      return verdicts.size === 1 ? [...verdicts][0]! : null;
    }

    if (platform === "programmers") {
      const modal = await run<{ shown: boolean; title: string | null; fresh: boolean }>(page, { op: "programmersModal" });

      // 표식 없는(제출 뒤 새로 그려진) title만 이번 결과다.
      return modal.shown && modal.fresh && modal.title !== null && classifyVerdict("programmers", modal.title) !== "other"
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
  } else if (platform === "swea" && (await clickSweaPopup(page, "verdict", 500))) {
    // 결과 layer만 닫는다. 채점 확인 popup이 떠 있어도 누르지 않는다.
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

export type ExtOp = { readonly op: "send"; readonly message: object } | { readonly op: "identity" };

/** 확장 page 안에서 도는 조작. `pageScript`와 같은 이유로 하나의 자족 함수다. */
export async function extScript(arg: ExtOp): Promise<unknown> {
  const chromeApi = (globalThis as unknown as {
    chrome: { runtime: { id: string; sendMessage(value: object): Promise<unknown>; getURL(path: string): string } };
  }).chrome;

  if (arg.op === "send") {
    return chromeApi.runtime.sendMessage(arg.message);
  }

  // 확장은 자기 빌드를 chrome.runtime으로 읽을 수 없어 BUILD_ID를 fetch로 읽는다(ADR 0048).
  const buildId = (await (await fetch(chromeApi.runtime.getURL("BUILD_ID"))).text()).trim();

  return { id: chromeApi.runtime.id, buildId };
}

export async function sendToExtension(ext: EgoPage, message: object): Promise<ExtensionReply> {
  return ext.evaluate(extScript, { op: "send", message } as ExtOp) as Promise<ExtensionReply>;
}

interface RawSettings {
  syncRepository?: { fullName?: string } | null;
  syncBranch?: { name?: string } | null;
  autoSyncEnabled?: boolean;
  isGithubConnected?: boolean;
}

/** `settings:read`. 읽지 못하면 throw한다(읽지 못한 설정은 통과가 아니다). */
async function readSettings(ext: EgoPage): Promise<{ raw: RawSettings; settings: ExtensionSettings }> {
  const reply = await sendToExtension(ext, { type: "settings:read" });

  if (reply.ok !== true || reply.data === null || typeof reply.data !== "object") {
    throw new Error(`확장 설정을 읽지 못했다(${reply.error?.code ?? "unknown"}).`);
  }

  const raw = reply.data as RawSettings;

  return {
    raw,
    settings: {
      repository: raw.syncRepository?.fullName ?? null,
      branch: raw.syncBranch?.name ?? null,
      autoSync: raw.autoSyncEnabled === true,
      githubConnected: raw.isGithubConnected === true
    }
  };
}

/** click 직전 확장 설정을 다시 읽어 이번 run·Auto Sync·연결을 확인한다. 어긋나면 누르지 않는다. */
async function assertSettingsStill(ext: EgoPage, state: RunState): Promise<void> {
  const problem = settingsProblem(state, (await readSettings(ext)).settings);

  if (problem !== null) {
    throw new Error(`누르지 않았다(허가는 소비됐다): click 직전 확장 설정이 바뀌었다 — ${problem}`);
  }
}

/** 확장 설정을 확장 page에서 직접 읽는다. 쓴 응답이 아니라 읽은 값이다. 실패한 호출의 문구는 담지 않는다. */
async function readExtension(ext: EgoPage): Promise<ExtensionObservation> {
  const first = await readSettings(ext);
  const repository = first.raw.syncRepository ?? null;
  const branch = first.raw.syncBranch?.name ?? null;
  let appAccess = false;

  // 확장은 `.env`의 PAT가 아니라 자기 GitHub App token으로 commit한다. 설정된 저장소·branch를 그 token으로
  // 읽을 수 있어야 한다(둘 다 commit을 만들지 않는다).
  if (repository !== null && branch !== null) {
    const list = await sendToExtension(ext, { type: "github:branches:list", payload: { repository } });
    const test = await sendToExtension(ext, { type: "github:connection:test", payload: { repository, branchName: branch } });
    const branches = Array.isArray(list.data) ? (list.data as { name?: string }[]) : [];

    appAccess = list.ok === true && test.ok === true && branches.some((entry) => entry.name === branch);
  }

  const identity = (await ext.evaluate(extScript, { op: "identity" } as ExtOp)) as { id: string; buildId: string };
  // GitHub 요청을 기다리는 동안 설정이 바뀌었을 수 있다. 끝에 다시 읽은 값을 쓰고, 대상이 바뀌었으면 접근 확인은 무효다.
  const last = (await readSettings(ext)).settings;
  const sameTarget = last.repository === first.settings.repository && last.branch === first.settings.branch;

  return {
    repository: last.repository,
    branch: last.branch,
    autoSync: last.autoSync && first.settings.autoSync,
    githubConnected: last.githubConnected && first.settings.githubConnected,
    appAccess: appAccess && sameTarget,
    extensionId: identity.id,
    buildId: identity.buildId,
    spaceId: ext.spaceId ?? null,
    observedAt: new Date().toISOString()
  };
}

/** 확장 설정을 직접 읽어 실행 상태에 남긴다. `ego:preflight --confirm`과 `ego:ticket`은 이 관찰만 쓴다(60초 안). */
export async function observeExtension(ext: EgoPage, grant: SubmitGrant): Promise<ExtensionObservation> {
  const observation = await readExtension(ext);

  updateRunState(pathsOf(grant), grant.runId, (state) => ({ ...state, observation }));

  return observation;
}

/** Sync History의 요약. 제출·Run 전 id를 기준으로 잡고, 뒤에 새 항목만 본다. */
export async function syncHistory(ext: EgoPage): Promise<{ id: string; status: string; platform: string; error: string | null }[]> {
  const reply = await sendToExtension(ext, { type: "sync-history:read", payload: { limit: 50 } });

  // 읽지 못한 목록을 빈 목록으로 보지 않는다. 빈 목록은 "새 항목 없음"이라는 통과 근거가 된다.
  if (reply.ok !== true || !Array.isArray(reply.data)) {
    throw new Error(`Sync History를 읽지 못했다(${reply.error?.code ?? "unknown"}).`);
  }

  const entries = reply.data as {
    id: string;
    status: string;
    codingPlatform: string;
    error?: { code?: string } | null;
  }[];

  return entries.map((entry) => ({ id: entry.id, status: entry.status, platform: entry.codingPlatform, error: entry.error?.code ?? null }));
}
