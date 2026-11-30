# ego QA의 채점 제출은 승인 파일과 제출 허가를 거친 스크립트만 한다

상태: Accepted.

결정: ego QA([ADR 0048](0048-ego-qa-for-live-submission-verification.md))에서 채점 제출 버튼을 누르는 것은 [`e2e/ego/pageOps.ts`](../../e2e/ego/pageOps.ts)의 `submitForGrading` 하나다. QA 에이전트는 page를 보고 조작하지 않고, ego 스크립트에서 이 파일의 함수와 CLI를 순서대로 부른다. 제출에는 문이 셋 있다.

- **승인 파일.** 메인 세션이 사용자 승인을 받은 뒤 `ego:approve`로 만든다(플랫폼, 상한 6, SWEA는 승인 당시 문제별 `제출횟수 N`). worktree 밖 `~/.solve-sync-ego/approvals/`에 두고, preflight가 run을 승인 하나에 묶는다. 채점 제출 수는 run이 아니라 **승인 단위로 합산**한다.
- **제출 허가(ticket).** `ego:ticket`이 채점 제출 직전마다 발급한다. 발급 조건은 다음과 같다.
  - 스크립트(`observeExtension`)가 확장 page에서 직접 읽은 설정이 60초 안의 것이고 이번 run branch와 빌드를 가리킨다. 그 관찰로 `--confirm --require-auto-sync`가 통과했다.
  - 앞 단계가 모두 judge를 통과했다. `run`·`wrong`은 스크립트가 남긴 관찰(새 Run 결과·새 오답 판정, 새 toast·Sync History 없음)도 있다. 실패한 판정이 없다.
  - 이 단계에서 아직 제출하지 않았고, 이 run과 승인의 제출 수가 상한 미만이다. code에 nonce가 있다.
- **소비.** `submitForGrading`이 누르기 직전에 다음을 다시 확인한다.
  - 확장 설정을 지금 다시 읽은 값, 허가를 낼 때와 같은 확장·TaskSpace
  - 문제 page, 언어, editor hash, SWEA 제출횟수(승인 당시 값 + 승인의 그 문제 제출 수)
  - Programmers는 `textarea#code`, SWEA는 Run 결과(dry-run 전에 editor hash를 먼저 본다)

  소비는 잠금 안에서 상태 파일을 다시 읽어 한 번만 성공한다. 기록은 누르기 **전에** 쓴다. 누르는 순간에는 page 안의 click guard가 editor code·언어·URL을 다시 보고, 다르면 click을 막는다. SWEA의 공용 확인 버튼(`.popup_layer.show .btn_blue`)은 popup text로 자기 popup을 가린 뒤에만 누르고, 채점 확인 popup은 소비한 허가의 제출 경로에서만 누른다.

상태 파일과 승인 파일의 모든 갱신(confirm, 발급, 소비, 관찰, judge, cleanup, 승인 생성)은 프로세스 간 잠금(`~/.solve-sync-ego/ego-qa.lock`, `wx`로 만든 파일) 안에서 다시 읽고 고쳐 쓴다. 잠금은 오래됐고 **주인 pid가 죽은 것이 확인될 때만** 치운다. 주인이 살아 있거나 알 수 없거나 확인·삭제가 실패하면 기다리다 timeout으로 실패한다.

click 직전과 SWEA 채점 확인 직전에는 다음을 다시 본다.

- 확장 설정을 다시 읽는다(Auto Sync, GitHub 연결, 저장소, branch).
- TaskSpace를 읽지 못하면(`null`) 같은 profile이라고 보지 않는다.
- SWEA는 다음을 본다.
  - Run 결과가 올 때까지 editor hash가 허가와 같다.
  - `input#contestProbId`가 허가한 문제다.
  - 소비 뒤 허가가 만료됐으면 채점 확인을 누르지 않는다.
- page 안 guard는 click 순간에 code, 언어, URL을 본다. Programmers는 `textarea#code`, SWEA는 `input#contestProbId`와 popup 종류도 본다.

관찰하지 못한 것은 통과가 아니다.

- Programmers Run이 실행 중에서 멈춘 경우(값이 빈 `실행 결과 〉` 줄이 남았거나, 그 줄이 하나도 없는 경우. 컴파일 오류 출력도 여기에 들어 실패 쪽으로 기운다)
- 앞 결과 modal이 닫히지 않은 경우
- Sync History를 읽지 못한 경우

`ego:approve`는 같은 플랫폼에 아직 다 쓰지 않은 승인이 있으면 `--supersedes` 없이는 새 승인을 만들지 않는다. 예산이 모자라 사용자가 새로 승인하면 메인 세션이 `--supersedes <가장 최근 승인 id> --reason`으로 대체하고, 앞 승인은 닫힌다(`closedAt`·`supersededBy`). 닫힌 승인으로는 preflight·허가 발급·소비가 모두 거부된다(`submitGate.ts` `blocked`, `preflight.ts`). 앞 승인이 있으면 `--supersedes <가장 최근 승인 id>`와 `--reason`을 요구해 승인 파일에 남긴다. 사용자가 실제로 승인했는지는 CLI가 알 수 없으므로 그 확인은 `/ego-qa` skill의 메인 세션 규칙이 맡는다.

**위협 모델.** 이 gate가 막는 것은 **협조적이고 순차로 도는 QA 에이전트의 실수와 page 상태의 변화**다. 예를 들면 이런 것이다.

- 순서를 건너뛴다.
- 판정 실패 뒤 다시 제출한다.
- 같은 명령을 두 번 실행한다.
- 확인한 뒤 editor·popup·확장 설정이 바뀐다.
- 끊긴 실행을 새 run으로 다시 시작한다.

**악의적인 경합은 막지 않는다.** 예를 들면 이런 것이다.

- 상태·승인 파일을 손으로 고친다.
- 잠금 파일을 지운다.
- `ego:approve`를 사용자 승인 없이 부른다.
- 여러 프로세스가 같은 죽은 잠금을 동시에 치우는 경합을 만든다.
- page 스크립트가 guard보다 먼저 capture listener를 단다.
- SWEA Run이 code를 읽은 직후에 editor를 원래 code로 되돌려 dry-run을 통과시킨다(Run이 실제로 무엇을 읽었는지는 page 밖에서 알 수 없다).
- 마지막 확장 설정 조회와 `armGuard` 사이에 Auto Sync를 끈다(그 틈은 page 밖 설정이라 click guard가 볼 수 없다).

이런 것은 skill 규칙과 사람의 승인이 맡는다. 실패 방향은 늘 **멈춤**이다. 확인할 수 없는 것은 통과로 보지 않는다.

이유: 2026-11-30 첫 실행(A2)은 QA 에이전트가 화면을 보고 제출했다. 상한, 순서, 제출 직전 확인은 skill의 글과 에이전트의 기억에 기댔다. 그 조작 기록으로 스크립트를 만들자 리뷰(PR #134)가 글로는 막히지 않는 경로를 재현했다.

- 같은 허가로 겹친 호출이 두 번 누른다.
- GitHub 응답을 기다리던 confirm이 이전 상태를 통째로 써서 소비된 허가를 되살린다.
- 결과 닫기가 SWEA 채점 확인을 누른다.
- 호출자가 복사한 설정 값으로 허가가 나온다.
- 새 run이 같은 승인의 예산을 다시 연다.
- 다른 code로 dry-run하고 바꾼다.
- `run`·`wrong`은 Run이나 오답 제출 없이도 judge를 통과한다. 두 단계의 judge는 첫 Accepted 뒤와 같은 GitHub 상태를 기대하기 때문이다.

모두 되돌릴 수 없는 제출이나 잘못된 판정으로 이어진다. 그래서 문을 코드에 둔다.

트레이드오프:

- **승인이 파일이다.** 메인 세션이 `ego:approve`를 부르지 않으면 QA를 시작할 수 없다. 반대로 파일을 손으로 고치면 예산을 늘릴 수 있다. 막는 것은 실수와 경합이지 악의가 아니다. 규칙(skill)이 상태·승인 파일을 손으로 고치지 않게 한다.
- **닫힘을 모르는 옛 코드는 막지 않는다.** `closedAt`을 모르는 옛 코드의 다른 worktree는 대체된 승인의 남은 예산을 볼 수 있다. 위협 모델 밖이다. QA는 메인 저장소 하나에서 돈다.
- **승인이 worktree 밖에 있다.** 같은 기계의 모든 worktree가 한 승인 디렉터리와 잠금을 공유한다. worktree를 바꿔도 합산되는 대가로, 다른 기계의 실행은 합산하지 못한다.
- **허가를 소비한 뒤의 실패도 제출로 센다.** click이 guard에 막히거나 버튼에 닿지 않았어도 예산을 쓴다. 누른 뒤 죽은 경우를 세지 못하는 것보다 낫다.
- **멈추는 쪽으로 기운다.** 허가를 소비한 뒤 click 직전 확인이 실패해도 예산은 쓴 것으로 센다. 앞 승인이 남아 있으면 명시적 재승인(`--supersedes`) 없이는 새 승인을 만들 수 없으니, 끊긴 실행은 같은 승인으로 이어 간다. 장부가 깨졌으면(읽을 수 없는 승인 파일) 새 승인을 내지 않는다.
- **click guard는 DOM의 capture 단계에 기댄다.** window capture listener가 버튼 안의 click을 먼저 받아 막는다. page가 같은 단계에 먼저 등록한 listener가 있으면 그것이 먼저 돈다. 실제 page에서 guard가 막는 것을 확인하지는 않았다(채점 제출을 해야 확인된다). 통과시키는 것은 2026-11-30 A2.5 LeetCode에서 6회 확인했다.
- **관찰은 스크립트가 본 것이다.** `run`·`wrong`의 통과가 화면 판정과 확장 toast·Sync History 관찰에 기대므로, 결과 문구나 toast 구조가 바뀌면 다음 단계가 열리지 않는다. 멈추는 쪽으로 깨진다.
- 근거의 범위: page 열기·언어 선택·code 넣기·Run은 2026-11-30 LeetCode·Programmers에서 이 함수로 확인했다. LeetCode의 채점 제출 경로(guard 통과, Accepted·Wrong Answer 결과 대기, 관찰)는 2026-11-30 A2.5에서 이 함수로 확인했다. 단 LeetCode의 `dismissVerdict`는 아무 동작도 하지 않아 결과 닫기는 검증되지 않았다. SWEA는 같은 날 채점 제출 없이 page 조작(언어 전환 popup, 코드 쓰기, Run dry-run, 문제 이동, 예제 읽기)을 확인했고, Programmers와 SWEA의 채점 제출 경로 전체(Programmers는 Run까지, SWEA는 위 page 조작까지만 확인), guard가 막는 경우는 A2 조작 기록과 [`docs/platforms/`](../platforms/)의 실측값을 따랐을 뿐 이 함수로는 아직 돌지 않았다. 가짜 page 테스트는 판단과 순서를 검사하며 selector의 근거가 아니다. guard와 popup 판정은 happy-dom에서 실제 `pageScript`를 돌려 검사하지만(`pageScript.dom.test.ts`), 그 DOM 뼈대도 실측을 따라 지은 것이지 실측 자체가 아니다.
