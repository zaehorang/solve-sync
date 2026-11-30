import { describe, expect, it } from "vitest";

import { EGO_PROBLEMS } from "./stages";
import {
  classifyVerdict,
  cleanSampleBox,
  codeHash,
  dryRunVerdict,
  isProblemPage,
  languageFromControl,
  leetcodeSubmissionId,
  parseSubmitCount,
  problemUrl
} from "./submitLogic";

describe("codeHash", () => {
  it("CRLF와 끝 공백을 무시한다", () => {
    expect(codeHash("a\r\nb\n\n")).toBe(codeHash("a\nb"));
    expect(codeHash("a\nb")).not.toBe(codeHash("a\n b"));
  });
});

describe("dryRunVerdict", () => {
  const expected = "#1 3\n#2 5";

  it("정답 단계는 예제와 같을 때만 제출한다(NBSP·줄 끝 공백 무시)", () => {
    expect(dryRunVerdict("accepted", "#1\u00a03 \n#2 5\n", expected)).toEqual({ submit: true, matches: true });
    expect(dryRunVerdict("accepted", "#1 3\n#2 6", expected).submit).toBe(false);
  });

  it("오답 단계는 형태가 같고 값만 다를 때만 제출한다", () => {
    expect(dryRunVerdict("rejected", "#1 4\n#2 6", expected)).toEqual({ submit: true, matches: false });
    expect(dryRunVerdict("rejected", expected, expected).submit).toBe(false);
    // 실행 오류는 오답이 아니다.
    expect(dryRunVerdict("rejected", "Traceback (most recent call last):", expected).submit).toBe(false);
  });
});

describe("cleanSampleBox", () => {
  it("제목 줄과 다운로드 링크 줄을 뺀다(2072 예제 상자)", () => {
    expect(cleanSampleBox("입력\ninput.txt\n다운로드\n3\n1 2 3")).toBe("3\n1 2 3");
    expect(cleanSampleBox("출력\noutput.txt 다운로드\n#1 6")).toBe("#1 6");
    expect(cleanSampleBox("출력\u00a0\n#1 6")).toBe("#1 6");
  });

  it("예제 값 안의 같은 글자는 지우지 않는다", () => {
    expect(cleanSampleBox("입력\n2 input.txt")).toBe("2 input.txt");
  });
});

describe("parseSubmitCount", () => {
  it("제출횟수 N / 99를 읽는다", () => {
    expect(parseSubmitCount("…제출횟수 20 / 99…")).toEqual({ used: 20, max: 99 });
    expect(parseSubmitCount("제출횟수\n0/99")).toEqual({ used: 0, max: 99 });
    expect(parseSubmitCount("없음")).toBeNull();
  });
});

describe("classifyVerdict", () => {
  it("기록된 문구만 판정한다", () => {
    expect(classifyVerdict("leetcode", " Accepted ")).toBe("accepted");
    expect(classifyVerdict("leetcode", "Wrong Answer")).toBe("rejected");
    // 문제 page의 통계 문구는 결과가 아니다.
    expect(classifyVerdict("leetcode", "Accepted 23,208,748/40M")).toBe("other");
    expect(classifyVerdict("leetcode", "Runtime Error")).toBe("other");
    // 결과 h3는 testcase 수가 공백 없이 붙는다(2026-11-30 실측). 공백·줄바꿈 변형도 같다.
    expect(classifyVerdict("leetcode", "Wrong Answer0 / 66 testcases passed")).toBe("rejected");
    expect(classifyVerdict("leetcode", "Wrong Answer 0 / 66 testcases passed")).toBe("rejected");
    expect(classifyVerdict("leetcode", "Wrong Answer\n12/66 testcases passed")).toBe("rejected");
    expect(classifyVerdict("leetcode", "Accepted66 / 66 testcases passed")).toBe("accepted");
    // 경계: testcase 수 꼴이 아니면 앞부분이 같아도 판정하지 않는다.
    expect(classifyVerdict("leetcode", "Wrong Answers")).toBe("other");
    expect(classifyVerdict("leetcode", "Wrong Answer123")).toBe("other");
    expect(classifyVerdict("leetcode", "Accepted 23,208,748/40M testcases passed")).toBe("other");
    expect(classifyVerdict("leetcode", "Runtime Error0 / 66 testcases passed")).toBe("other");
    // 통과 수가 판정과 모순이면 판정하지 않는다: Accepted는 N=M>0, Wrong Answer는 0≤N<M.
    expect(classifyVerdict("leetcode", "Wrong Answer67 / 66 testcases passed")).toBe("other");
    expect(classifyVerdict("leetcode", "Wrong Answer66 / 66 testcases passed")).toBe("other");
    expect(classifyVerdict("leetcode", "Accepted65 / 66 testcases passed")).toBe("other");
    expect(classifyVerdict("leetcode", "Accepted0 / 0 testcases passed")).toBe("other");
    expect(classifyVerdict("leetcode", "Wrong Answer65 / 66 testcases passed")).toBe("rejected");
    expect(classifyVerdict("programmers", "정답입니다!")).toBe("accepted");
    expect(classifyVerdict("programmers", "틀렸습니다!")).toBe("rejected");
    expect(classifyVerdict("swea", "축하합니다. Pass입니다.제출이 완료되었습니다.확인닫기")).toBe("accepted");
    expect(classifyVerdict("swea", "오답채점용 input 파일로 채점한 결과 fail 입니다.(오답 : …)확인닫기")).toBe("rejected");
    // 제출 확인 popup은 결과가 아니다.
    expect(classifyVerdict("swea", "제출 가능 횟수가 1회 감소합니다. 정말로 제출하시겠습니까?확인취소")).toBe("other");
  });
});

describe("언어 control", () => {
  it("page 값을 언어로 되돌린다", () => {
    expect(languageFromControl("leetcode", "python3")).toBe("python3");
    // `python`은 LeetCode Python3의 language id가 아니다(2026-11-30 실측).
    expect(languageFromControl("leetcode", "python")).toBeNull();
    expect(languageFromControl("swea", "J")).toBe("java");
    expect(languageFromControl("programmers", "cpp")).toBe("cpp");
    expect(languageFromControl("programmers", null)).toBeNull();
  });
});

describe("문제 page", () => {
  it("URL을 만들고 그 문제의 page인지 본다", () => {
    const lc = EGO_PROBLEMS.leetcode.primary;

    expect(problemUrl("leetcode", lc, "python3")).toBe("https://leetcode.com/problems/two-sum/");
    expect(isProblemPage("leetcode", lc, "https://leetcode.com/problems/two-sum/description/")).toBe(true);
    expect(isProblemPage("leetcode", lc, "https://leetcode.com/problems/two-sum/submissions/123/")).toBe(true);
    expect(isProblemPage("leetcode", lc, "https://leetcode.com/problems/two-sum-ii/")).toBe(false);

    const pg = EGO_PROBLEMS.programmers.moved;

    expect(problemUrl("programmers", pg, "java")).toBe("https://school.programmers.co.kr/learn/courses/30/lessons/120803?language=java");
    expect(isProblemPage("programmers", pg, "https://school.programmers.co.kr/learn/courses/30/lessons/120803?language=java")).toBe(true);
    expect(isProblemPage("programmers", pg, "https://school.programmers.co.kr/learn/courses/30/lessons/120804")).toBe(false);

    const sw = EGO_PROBLEMS.swea.primary;

    expect(isProblemPage("swea", sw, problemUrl("swea", sw, "python3"))).toBe(true);
    expect(isProblemPage("swea", sw, problemUrl("swea", EGO_PROBLEMS.swea.moved, "python3"))).toBe(false);
    expect(isProblemPage("swea", sw, "not a url")).toBe(false);
  });

  it("LeetCode 결과 URL의 submission id", () => {
    expect(leetcodeSubmissionId("https://leetcode.com/problems/two-sum/submissions/1834/")).toBe("1834");
    expect(leetcodeSubmissionId("https://leetcode.com/problems/two-sum/description/")).toBeNull();
  });
});

describe("classifySweaPopup", () => {
  it("세 popup을 text로 가르고 모르는 것은 other다", async () => {
    const { classifySweaPopup } = await import("./submitLogic");

    expect(classifySweaPopup("제출 가능 횟수가 1회 감소합니다. 정말로 제출하시겠습니까?확인취소")).toBe("submit-confirm");
    expect(classifySweaPopup("언어 변경 시 작성 중인 코드가 지워집니다. 변경하시겠습니까?")).toBe("language-change");
    expect(classifySweaPopup("축하합니다. Pass입니다.제출이 완료되었습니다.확인닫기")).toBe("verdict");
    expect(classifySweaPopup("오답채점용 input 파일로 채점한 결과 fail 입니다.확인닫기")).toBe("verdict");
    expect(classifySweaPopup("로그인이 필요합니다.")).toBe("other");
  });
});

describe("matchesPage", () => {
  it("page 안 guard와 같은 조건으로 URL을 본다", async () => {
    const { matchesPage, pageMatcher } = await import("./submitLogic");
    const matcher = pageMatcher("swea", EGO_PROBLEMS.swea.moved);

    expect(matcher).toEqual({ hostname: "swexpertacademy.com", pathname: "/main/solvingProblem/solvingProblem.do", query: { name: "contestProbId", value: "AV5QSEhaA5sDFAUq" } });
    expect(matchesPage(matcher, "https://swexpertacademy.com/main/solvingProblem/solvingProblem.do?contestProbId=AV5QSEhaA5sDFAUq&x=1")).toBe(true);
    expect(matchesPage(matcher, "https://swexpertacademy.com/main/identity/anonymous/loginPage.do")).toBe(false);
  });
});

describe("programmersRunFinished", () => {
  it("값이 채워진 실행 결과 줄이 있을 때만 끝난 것이다", async () => {
    const { programmersRunFinished } = await import("./submitLogic");

    expect(programmersRunFinished("테스트 1\n입력값 〉 2, 3\n기댓값 〉 6\n실행 결과 〉 테스트를 통과하였습니다.")).toBe(true);
    expect(programmersRunFinished("테스트 1\n입력값 〉 2, 3\n기댓값 〉 6\n실행 결과 〉")).toBe(false);
    expect(programmersRunFinished("실행 중...")).toBe(false);
    expect(programmersRunFinished("")).toBe(false);
  });
});
