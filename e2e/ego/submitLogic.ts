/** ego 제출 스크립트의 순수 로직. 브라우저 없이 테스트한다.
 *
 * 문자열과 selector 값은 전부 2026-11-30 A2 실행의 조작 기록(`.local/ego-qa/*-ops.md`)과
 * `docs/platforms/`의 실측값이다. 추측한 값을 넣지 않는다. 기록에 없는 결과 문구는 `other`로
 * 남기고 판정하지 않는다.
 *
 * ego-browser의 Node 런타임에서도 import된다. 값 import는 Node 내장 모듈만 둔다.
 */
import { createHash } from "node:crypto";

import type { CodingPlatform, SupportedLanguage } from "../../src/shared/types";
import type { EgoProblem } from "./stages";

/** code의 비교용 hash(sha256 앞 12자). 줄 끝 형식(CRLF)과 끝 공백을 무시한다.
 *
 * editor를 되읽은 값, 제출 허가에 묶은 값, 저장소에 commit된 값을 원문 없이 비교한다. */
export function codeHash(text: string): string {
  return createHash("sha256").update(text.replace(/\r\n/gu, "\n").trimEnd()).digest("hex").slice(0, 12);
}

/** judge의 `--lines`와 같은 셈. */
export function lineCount(text: string): number {
  return text.split("\n").length;
}

/** 렌더 줄 수로 받을 수 있는 값(양의 정수)이면 그 값, 아니면 `null`. page 관찰, 제출 기록, judge가 함께 쓴다.
 *
 * 0도 `null`이다 — selector(`.CodeMirror-line`)가 낡으면 늘 0이 나온다. 문자열·소수·NaN은 page나 상태 파일이
 * 숫자가 아닌 값을 준 것이라, 비교가 모두 거짓이 되어 단언이 조용히 참이 되는 것을 막는다. */
export function positiveLineCount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

/** SWEA 화면 밖 줄 단언(1): 제출 직전 editor가 렌더한 줄 수가 넣은 줄 수보다 적은가. 아니면 그 사유.
 *
 * 전부 렌더되면 MAIN world bridge가 화면 밖 줄까지 읽는다는 전제가 검증되지 않은 채 통과한다. 0줄이나 숫자가
 * 아닌 값도 통과가 아니다(`positiveLineCount`). */
export function offscreenLinesProblem(renderedLines: unknown, lines: number): string | null {
  if (renderedLines === undefined || renderedLines === null) {
    return "제출 직전 editor의 렌더 줄 수 기록이 없다(.CodeMirror-line을 읽지 못했거나 code를 가진 editor가 하나가 아니다)";
  }

  const rendered = positiveLineCount(renderedLines);

  if (rendered === null) {
    const shown = typeof renderedLines === "number" ? String(renderedLines) : typeof renderedLines;

    return `제출 직전 렌더 줄 수가 양의 정수가 아니다(${shown}). .CodeMirror-line selector가 낡았을 수 있다`;
  }

  if (rendered >= lines) {
    return `editor가 전체 ${lines}줄 중 ${rendered}줄을 렌더해 화면 밖 줄이 없다. 검증용 풀이(e2e/fixtures/solutions/swea.accepted.py)가 짧아 화면 밖 줄을 검증하지 못한다 — 풀이를 늘린다`;
  }

  return null;
}

/** 실행 결과를 비교 가능한 형태로 맞춘다.
 *
 * page에서 읽어 온 출력에는 non-breaking space와 줄 끝 공백이 섞인다(2026-08-25 실측).
 * 정답 판정은 값을 보자는 것이지 공백 표현을 보자는 것이 아니다. */
export function normalizeOutput(text: string): string {
  return text
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    // `\s`는 non-breaking space(U+00A0)까지 잡지만 zero-width는 빠져 있다.
    .map((line) => line.replace(/[\s\u200b\ufeff]+/gu, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

/** 숫자를 지운 출력 형태. 값이 아니라 모양만 비교할 때 쓴다. */
export function answerShape(text: string): string {
  return normalizeOutput(text).replace(/-?\d+/gu, "N");
}

export type DryRunVerdict =
  | { readonly submit: true; readonly matches: boolean }
  | { readonly submit: false; readonly matches: boolean; readonly reason: string };

/** SWEA 채점 제출 전 Run 결과로 제출해도 되는지 정한다. `runCapture.ts`의 `gateWithDryRun`과 같은 기준이다.
 *
 * - 정답 단계: 출력이 예제 정답과 같을 때만.
 * - 오답 단계: 출력이 정상 형태(숫자를 지운 형태가 예제와 같다 — 실행 오류가 아니다)이면서 값이
 *   다를 때만. 오답 code가 정답을 내거나 실행이 죽으면 오답 화면이 아닌 것을 제출하게 된다. */
export function dryRunVerdict(expect: "accepted" | "rejected", actual: string, expected: string): DryRunVerdict {
  const matches = normalizeOutput(actual) === normalizeOutput(expected);

  if (expect === "accepted") {
    return matches ? { submit: true, matches } : { submit: false, matches, reason: "Run 출력이 예제 정답과 다르다." };
  }

  if (matches) {
    return { submit: false, matches, reason: "오답 단계인데 Run 출력이 예제 정답과 같다." };
  }

  if (answerShape(actual) !== answerShape(expected)) {
    return { submit: false, matches, reason: "오답 단계인데 Run 출력 형태가 예제와 다르다(실행 오류일 수 있다)." };
  }

  return { submit: true, matches };
}

/** SWEA 문제 page 예제 상자(`span.title1`의 부모 `div.box5`)의 innerText에서 예제만 남긴다.
 *
 * 상자에는 제목(`입력`·`출력`)과 다운로드 링크 text(`input.txt`·`output.txt`·`다운로드`)가 섞인다.
 * 그대로 비교하면 정답 code도 불일치가 된다(2026-11-30 2072 실측). 그 줄들을 뺀다. */
export function cleanSampleBox(text: string): string {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  const isNoise = (line: string): boolean => {
    const rest = line
      .replace(/\u00a0/gu, " ")
      .replace(/(?:input|output)\.txt|다운로드/gu, "")
      .trim();

    return rest === "";
  };
  const kept = lines.filter((line) => !isNoise(line));

  if (kept.length > 0 && /^(?:입력|출력)$/u.test(kept[0]!.replace(/\u00a0/gu, " ").trim())) {
    kept.shift();
  }

  return kept.join("\n");
}

/** SWEA 문제 page의 `제출횟수 N / 99`. 제출 직후에는 갱신되지 않고 page를 다시 열어야 바뀐다. */
export function parseSubmitCount(bodyText: string): { readonly used: number; readonly max: number } | null {
  const match = /제출횟수\s*(\d+)\s*\/\s*(\d+)/u.exec(bodyText);

  return match === null ? null : { used: Number(match[1]), max: Number(match[2]) };
}

export type GradedLanguage = Extract<SupportedLanguage, "python3" | "java" | "cpp">;

export function isGradedLanguage(value: SupportedLanguage): value is GradedLanguage {
  return value === "python3" || value === "java" || value === "cpp";
}

/** 언어 control의 값. 모두 2026-11-30 실측이다. page에서 되읽은 값도 같은 값이다.
 *
 * - leetcode: 풀이 Monaco model의 language id(Python3는 `python`이 아니라 `python3`)
 * - programmers: URL의 `?language=`와 `[data-language].active`의 `data-language`
 * - swea: `select#sel_lang`의 option value(Y=Python 3.7 PyPy, J=JAVA OpenJDK 8, P=C++14 gcc-10.5) */
export const LANGUAGE_VALUE: Record<CodingPlatform, Record<GradedLanguage, string>> = {
  leetcode: { python3: "python3", java: "java", cpp: "cpp" },
  programmers: { python3: "python3", java: "java", cpp: "cpp" },
  swea: { python3: "Y", java: "J", cpp: "P" }
};

/** LeetCode 언어 dialog(`[role="dialog"]`)에서 누르는 exact text. */
export const LEETCODE_MENU_TEXT: Record<GradedLanguage, string> = { python3: "Python3", java: "Java", cpp: "C++" };

/** page의 언어 control 값을 언어로 되돌린다. 모르는 값이면 `null`. */
export function languageFromControl(platform: CodingPlatform, value: string | null): GradedLanguage | null {
  const entry = Object.entries(LANGUAGE_VALUE[platform]).find(([, known]) => known === value);

  return entry === undefined ? null : (entry[0] as GradedLanguage);
}

export function problemUrl(platform: CodingPlatform, problem: EgoProblem, language: GradedLanguage): string {
  switch (platform) {
    case "leetcode":
      return `https://leetcode.com/problems/${problem.pageKey}/`;
    case "programmers":
      // 언어 전환도 이 URL 재방문(full navigation)으로 한다(2026-11-30 실측).
      return `https://school.programmers.co.kr/learn/courses/30/lessons/${problem.pageKey}?language=${LANGUAGE_VALUE.programmers[language]}`;
    case "swea":
      return `https://swexpertacademy.com/main/solvingProblem/solvingProblem.do?contestProbId=${problem.pageKey}`;
  }
}

/** 문제 page를 알아보는 조건. page 안의 click guard도 같은 값으로 검사하므로 JSON으로 넘길 수 있는 모양이다.
 *
 * LeetCode는 열면 `/description/`, 제출하면 `/submissions/<id>/`가 뒤에 붙는다(2026-11-30 실측). */
export interface PageMatcher {
  readonly hostname: string;
  readonly pathname?: string;
  readonly pathnamePrefix?: string;
  readonly query?: { readonly name: string; readonly value: string };
}

export function pageMatcher(platform: CodingPlatform, problem: EgoProblem): PageMatcher {
  switch (platform) {
    case "leetcode":
      return { hostname: "leetcode.com", pathnamePrefix: `/problems/${problem.pageKey}/` };
    case "programmers":
      return { hostname: "school.programmers.co.kr", pathname: `/learn/courses/30/lessons/${problem.pageKey}` };
    case "swea":
      return {
        hostname: "swexpertacademy.com",
        pathname: "/main/solvingProblem/solvingProblem.do",
        query: { name: "contestProbId", value: problem.pageKey }
      };
  }
}

export function matchesPage(matcher: PageMatcher, url: string): boolean {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  return (
    parsed.hostname === matcher.hostname &&
    (matcher.pathname === undefined || parsed.pathname === matcher.pathname) &&
    (matcher.pathnamePrefix === undefined || parsed.pathname.startsWith(matcher.pathnamePrefix)) &&
    (matcher.query === undefined || parsed.searchParams.get(matcher.query.name) === matcher.query.value)
  );
}

/** 지금 page가 그 문제의 page인가. 제출 직전에 본다 — 승인하지 않은 문제에 제출하지 않는다. */
export function isProblemPage(platform: CodingPlatform, problem: EgoProblem, url: string): boolean {
  return matchesPage(pageMatcher(platform, problem), url);
}

/** SWEA page가 그리는 popup(`.popup_layer.show`)의 종류. 모두 같은 `.btn_blue` 확인 버튼을 가지므로 누르기
 * 전에 자기 popup인지 text로 가린다. click 순간에도 page 안 guard가 `SWEA_POPUP_RULES`로 다시 가린다.
 *
 * - `submit-confirm`: "제출 가능 횟수가 1회 감소합니다. 정말로 제출하시겠습니까?"(2026-08-25 실측, `docs/platforms/SWEA.md`). 이것을
 *   누르면 채점 제출이 된다. 소비한 허가의 제출 경로만 누른다
 * - `language-change`: "언어 변경 시 작성 중인 코드가 지워집니다…"(2026-11-30 실측)
 * - `verdict`: 결과 layer(`classifyVerdict`가 accepted·rejected로 읽는 것) */
export type SweaPopup = "submit-confirm" | "language-change" | "verdict" | "other";

export interface PopupRule {
  readonly kind: Exclude<SweaPopup, "other">;
  readonly startsWith: readonly string[];
  readonly includes: readonly string[];
}

/** 순서대로 처음 맞는 규칙이 popup의 종류다. page 안 click guard도 이 값을 받아 click 순간에 같은 판정을 한다. */
export const SWEA_POPUP_RULES: readonly PopupRule[] = [
  { kind: "verdict", startsWith: ["축하합니다. Pass입니다."], includes: ["fail 입니다"] },
  { kind: "submit-confirm", startsWith: [], includes: ["제출 가능 횟수가 1회 감소"] },
  { kind: "language-change", startsWith: [], includes: ["언어 변경 시 작성 중인 코드가 지워집니다"] }
];

export function classifySweaPopup(text: string): SweaPopup {
  const value = text.replace(/\u00a0/gu, " ").trim();
  const rule = SWEA_POPUP_RULES.find(
    (candidate) => candidate.startsWith.some((prefix) => value.startsWith(prefix)) || candidate.includes.some((part) => value.includes(part))
  );

  return rule?.kind ?? "other";
}

/** Programmers `#output`의 Run이 결과까지 끝났는가. 실행 중에는 테스트마다 값이 빈 `실행 결과 〉` 줄이 있고,
 * 끝나면 값이 채워진다(2026-11-30 실측). **`실행 결과 〉` 줄이 하나도 없으면 끝난 것으로 보지 않는다** — "실행 중"
 * 같은 문구만 있는 출력과 구분할 수 없기 때문이다. 컴파일 오류 출력도 그 줄이 없어 `false`가 된다(실패 쪽으로 기운다). */
export function programmersRunFinished(text: string): boolean {
  const results = text
    .replace(/\u00a0/gu, " ")
    .split("\n")
    .map((line) => /^\s*실행 결과\s*〉(.*)$/u.exec(line))
    .filter((match): match is RegExpExecArray => match !== null);

  return results.length > 0 && results.every((match) => match[1]!.trim() !== "");
}

export type Verdict = "accepted" | "rejected" | "other";

/** LeetCode 결과 문구. 결과 `h3`는 판정 뒤에 testcase 수가 공백 없이 붙은 적이 있다(`Wrong Answer0 / 66 testcases
 * passed`, 2026-11-30 0/66 오답 1회 관찰). 판정 단독이거나, 그 뒤가 `N / M testcases passed` 꼴이면서 통과 수가
 * 판정과 맞을 때만 그 판정으로 본다: Accepted는 N=M>0, Wrong Answer는 0≤N<M. 모순이면 `other`다.
 * 문제 page의 `Accepted 23,208,748/40M` 같은 통계 문구나 `Wrong Answers` 같은 다른 단어는 걸리지 않는다. */
function leetcodeVerdict(value: string): Verdict {
  const match = /^(Accepted|Wrong Answer)(?:\s*(\d+)\s*\/\s*(\d+)\s*testcases passed)?$/u.exec(value);

  if (match === null) {
    return "other";
  }

  const accepted = match[1] === "Accepted";

  if (match[2] !== undefined && match[3] !== undefined) {
    const passed = Number(match[2]);
    const total = Number(match[3]);

    if (accepted ? !(total > 0 && passed === total) : !(passed < total)) {
      return "other";
    }
  }

  return accepted ? "accepted" : "rejected";
}

/** 채점 결과 text를 판정한다. 기록된 문구만 판정하고 나머지는 `other`다.
 *
 * - leetcode: `[data-e2e-locator="submission-result"]` 또는 결과 `h3`의 text. 문제 page에도
 *   `Accepted 23,208,748/40M` 같은 문구가 있어 **판정 단독이거나 testcase 수 꼴이 붙을 때만** 본다
 * - programmers: `#modal-dialog .modal-title`의 `정답입니다!`·`틀렸습니다!`
 * - swea: 결과 layer(`.popup_layer.show`) text가 `축하합니다. Pass입니다.`로 시작하거나 `fail 입니다`를 담는다.
 *   제출 확인 popup도 같은 `.popup_layer.show`라 둘 다 아니면 `other`다 */
export function classifyVerdict(platform: CodingPlatform, text: string): Verdict {
  const value = text.replace(/\u00a0/gu, " ").trim();

  switch (platform) {
    case "leetcode":
      return leetcodeVerdict(value);
    case "programmers":
      return value === "정답입니다!" ? "accepted" : value === "틀렸습니다!" ? "rejected" : "other";
    case "swea":
      return value.startsWith("축하합니다. Pass입니다.") ? "accepted" : value.includes("fail 입니다") ? "rejected" : "other";
  }
}

/** LeetCode 제출 결과 URL의 submission id. 결과가 새로 왔는지를 이것으로 본다. */
export function leetcodeSubmissionId(url: string): string | null {
  return /\/submissions\/(\d+)\/?/u.exec(url)?.[1] ?? null;
}
