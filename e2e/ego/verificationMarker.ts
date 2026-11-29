/** Verification Repository의 표식.
 *
 * 환경 변수와 GitHub 응답의 저장소 이름이 같다는 것만으로는 그 저장소가 검증 전용인지 알 수
 * 없다. 환경 변수가 실사용 Sync Repository를 가리켜도 둘은 같다. 그래서 저장소 쪽에 표식
 * 파일을 두고, default branch 루트에 그것이 있을 때만 Verification Repository로 받아들인다.
 * 표식은 저장소 이름을 담아, 다른 저장소로 복사하거나 이름을 바꾼 저장소를 걸러낸다.
 *
 * 저장소 이름을 코드 기본값으로 고정하지 않는다(ADR 0020). 이 파일은 어느 저장소가
 * Verification Repository인지를 저장소가 스스로 말하게 할 뿐이다.
 */

export const MARKER_PATH = ".solve-sync-verification.json";

const PURPOSE = "solve-sync-verification-repository";

export function markerContent(fullName: string): string {
  return `${JSON.stringify({ purpose: PURPOSE, version: 1, repository: fullName })}\n`;
}

/** 문제가 있으면 문장을, 표식이 맞으면 `null`. */
export function checkMarker(text: string | null, fullName: string): string | null {
  if (text === null) {
    return `${fullName}의 default branch 루트에 ${MARKER_PATH}가 없다. Verification Repository가 아닐 수 있다.`;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return `${MARKER_PATH}가 JSON이 아니다.`;
  }

  const marker = parsed as { purpose?: unknown; version?: unknown; repository?: unknown } | null;

  if (marker === null || typeof marker !== "object" || marker.purpose !== PURPOSE || marker.version !== 1) {
    return `${MARKER_PATH}의 내용이 Verification Repository 표식이 아니다.`;
  }

  if (typeof marker.repository !== "string" || marker.repository.toLowerCase() !== fullName.toLowerCase()) {
    // 표식에 든 값은 출력하지 않는다. 저장소가 쓴 임의 문자열이라 일치 여부만 말한다.
    return `${MARKER_PATH}가 이 저장소(${fullName})를 가리키지 않는다.`;
  }

  return null;
}
