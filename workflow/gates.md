# gates

CI에서 커밋에 secret이 들어갔는지 검사하는 gate 코드다. 코드는 [`gates/`](gates/)에 있다. 로컬 git hook과 Claude Code hook은 두지 않는다. secret만 남긴 이유는 공개 저장소에 한 번 올라가면 회수되지 않기 때문이다. 그 밖의 실수(산출물 commit, branch 이름)는 되돌리면 된다.

## Owns
- [`gates/policy.py`](gates/policy.py)의 부수효과 없는 판정 규칙. token 패턴과 `.env*` 경로
- [`gates/ci_gate.py`](gates/ci_gate.py)의 CI adapter. base 이후 commit을 하나씩 검사한다

## Common changes
- 판정 규칙 변경 → `gates/policy.py`와 [`gates/tests/test_policy.py`](gates/tests/test_policy.py)를 같은 commit에서 수정한다.
- CI git 출력 해석 변경 → `gates/ci_gate.py`와 [`gates/tests/test_ci_gate.py`](gates/tests/test_ci_gate.py)의 임시 저장소 회귀 test를 갱신한다.
- 배선 변경 → [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)을 함께 확인한다.

```bash
python3 -m unittest discover -s workflow/gates/tests -t workflow/gates
```

## Non-obvious
- 주의: commit을 하나씩 검사한다. 한 commit에서 넣고 다음 commit에서 지운 secret도 history에 남으므로 잡는다.
- 주의: 추가된 줄만 본다. base에 이미 있던 secret을 지우는 commit은 막지 않는다.
- 주의: CI에서만 돌므로 push한 뒤에 알게 된다. 막히면 값을 회수(token 폐기)하고 history에서 지운다. commit을 되돌리는 것만으로는 부족하다.
- 주의: 차단 사유는 지시문으로 쓴다. 무엇이 잘못됐는지가 아니라 대신 무엇을 하라고 적는다.

## Dependencies
- imports: Python standard library만 사용
- imported by: GitHub Actions CI
- 계약 문서: [git-workflow](git-workflow.md)
