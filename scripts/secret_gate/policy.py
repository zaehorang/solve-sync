"""CI secret gate의 판정 규칙.

`ci_gate.py`가 import한다. 표준 라이브러리만 쓰고 부수효과를 두지 않는 순수한
판단 로직이며 scripts/secret_gate/tests/test_policy.py가 검증한다.

secret은 공개 저장소에 한 번 올라가면 회수되지 않는다. 그래서 내용에 든 token과
secret을 담는 `.env*` 파일 경로 둘만 본다.
"""

from __future__ import annotations

import re
from pathlib import PurePosixPath

# --- 경로 --------------------------------------------------------------------

ENV_ALLOWED = (".env.example",)


def normalize(path: str) -> str:
    """저장소 기준 posix 경로. 앞의 ./와 뒤의 /를 제거한다."""
    text = str(path).strip().replace("\\", "/")
    while text.startswith("./"):
        text = text[2:]
    return text.rstrip("/")


def secret_path_reason(path: str) -> str | None:
    """secret을 담는 파일 경로면 차단 사유를 돌려준다."""
    rel = normalize(path)
    base = PurePosixPath(rel).name
    if base.startswith(".env") and base not in ENV_ALLOWED:
        return f"{rel}에는 secret이 들어갈 수 있습니다. 저장소에는 .env.example만 둡니다."
    return None


def check_paths(paths: list[str]) -> list[str]:
    """커밋하면 안 되는 경로들의 차단 사유를 돌려준다."""
    problems = []
    for path in paths:
        reason = secret_path_reason(path)
        if reason:
            problems.append(reason)
    return problems


# --- secret ------------------------------------------------------------------

SECRET_PATTERNS = (
    (re.compile(r"\bghp_[A-Za-z0-9]{20,}"), "GitHub personal access token"),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}"), "GitHub fine-grained PAT"),
    (re.compile(r"\bgh[ousr]_[A-Za-z0-9]{20,}"), "GitHub OAuth/user/server token"),
    # 실제 bearer token은 길고 불투명한 문자열이다. 길이를 요구해야 "`Authorization:
    # Bearer` header를 쓴다" 같은 산문이 걸리지 않는다. 이 저장소의 설계 문서가
    # 실제로 이 오탐에 막혔다.
    (re.compile(r"Authorization:[ \t]*Bearer[ \t]+[A-Za-z0-9._\-]{20,}"), "Authorization header"),
)


def scan_secrets(text: str) -> list[tuple[str, str]]:
    """secret으로 보이는 토큰마다 (분류, 일치한 문자열) 쌍을 돌려준다."""
    found: list[tuple[str, str]] = []
    for pattern, label in SECRET_PATTERNS:
        for match in pattern.finditer(text):
            found.append((label, match.group(0)))
    return found
