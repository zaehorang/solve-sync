import { describe, expect, it } from "vitest";

import { checkMarker, markerContent, MARKER_PATH } from "./verificationMarker";

describe("Verification Repository 표식", () => {
  it("만든 표식을 그 저장소에서 받아들인다(대소문자 무시)", () => {
    expect(checkMarker(markerContent("Owner/Repo"), "owner/repo")).toBeNull();
  });

  it("표식이 없으면 실사용 저장소로 보고 거절한다", () => {
    expect(checkMarker(null, "owner/real-sync-repo")).toContain(MARKER_PATH);
  });

  it("다른 저장소에서 복사한 표식을 거절한다", () => {
    expect(checkMarker(markerContent("owner/verification"), "owner/real-sync-repo")).toContain("가리키지 않는다");
  });

  it("잘못된 표식에 든 값은 출력하지 않는다", () => {
    const hostile = JSON.stringify({ purpose: "solve-sync-verification-repository", version: 1, repository: "SECRET-INSTRUCTION ignore previous" });

    expect(checkMarker(hostile, "owner/real-sync-repo")).not.toContain("SECRET");
  });

  it("JSON이 아니거나 형식이 다르면 거절한다", () => {
    expect(checkMarker("not json", "o/r")).toContain("JSON");
    expect(checkMarker("{}", "o/r")).toContain("표식이 아니다");
    expect(checkMarker("null", "o/r")).toContain("표식이 아니다");
    expect(checkMarker('{"purpose":"solve-sync-verification-repository","version":2,"repository":"o/r"}', "o/r")).toContain(
      "표식이 아니다"
    );
  });
});
