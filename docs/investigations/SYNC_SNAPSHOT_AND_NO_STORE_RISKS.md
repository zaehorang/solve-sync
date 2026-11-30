# Sync snapshot와 `no-store` 변경(#132)의 남은 위험 조사 메모

> **상태**: 세 항목 모두 실제 환경에서 재현·측정되지 않았다. 1번은 코드 경로만 읽은 추론이고, 2번은 측정하지 않았고, 3번은 가설이다.
>
> **용도**: #132(`fix: 같은 branch에 60초 안에 연속으로 sync하면 github_conflict_failed로 끝난다`)가 바꾼 GitHub 읽기 경로에서 아래 증상이 제보되거나 측정할 기회가 생길 때 먼저 확인한다. 제품 계약도 확정된 Known Issue도 아니다.

#132가 한 일은 둘이다. `GitHubClient`의 모든 요청에 `cache: "no-store"`를 걸었고, `readBranchSnapshot`으로 ref·commit·tree를 한 번 읽어 파일 읽기와 commit parent를 같은 snapshot에 묶었다. 현재 규칙은 [ARCHITECTURE](../ARCHITECTURE.md)의 GitHub 연동 절과 [ADR 0042](../adr/0042-skip-commit-for-accepted-already-in-solution-catalog.md)에 있다. 이 메모는 그 변경이 확인하지 못했거나 남겨 둔 것만 다룬다.

## 1. snapshot을 읽은 뒤 Sync Branch를 되감으면 지운 commit이 돌아오는가

### 찾기 위한 증상 표현

- Accepted의 sync가 진행 중일 때(branch HEAD를 읽은 뒤 ref update 전) 사용자가 Sync Branch를 `git push --force` 등으로 이전 commit까지 되감았는데, 되감으며 지운 풀이나 README 내용이 Sync Branch에 다시 나타났다. 되감기를 끝낸 뒤에 시작한 sync는 해당하지 않는다.
- 지웠던 commit의 SHA가 새 commit의 조상으로 다시 보인다.
- Sync History는 정상적인 `synced`다. 오류는 없다.

### 의심하는 경계 상황 (코드 경로로 본 추론)

일반 sync는 [`readBranchSnapshot`](../../src/background/client/github.ts#L287)으로 branch head `S`와 그 tree를 읽고, 그 tree에서 Catalog·README를 읽어 payload를 계산한 뒤, 같은 snapshot을 [`commitFiles`의 `base`로 넘긴다](../../src/background/sync.ts#L740). [`commitFilesOnBase`](../../src/background/client/github.ts#L492)는 blob·tree·commit을 차례로 만들고(`S`를 parent로) 마지막에 [`PATCH /git/refs/heads/<branch>`를 `force: false`로 보낸다](../../src/background/client/github.ts#L598). 이 PATCH가 새 SHA와 `force: false`만 보내고 예상 이전 SHA를 비교하는 조건을 담지 않는 것은 코드에서 확인했다.

이 사이에 사용자가 branch를 `S`의 조상 `R`로 되감았다고 하자. 새 commit `N`의 parent는 `S`이고 `R`은 `S`의 조상이므로 `N`은 현재 ref(`R`)의 자손이다. 그러면 `force: false` ref update는 fast-forward로 성립해 성공할 수 있다. `R`과 `S` 사이의 commit이 `N`의 조상으로 branch에 다시 붙는다. non-fast-forward 거절이 없으므로 `onConflict` 재시도 경로도 타지 않는다.

이 경합은 #132 이전에도 있었다(ref 조회와 PATCH 사이). snapshot을 일찍 읽게 되면서 snapshot과 PATCH 사이 창이 길어졌다. 창에는 blob 생성(파일 수만큼)·tree 생성·commit 생성 요청이 들어간다. Retry Bundle 재시도도 같은 경로를 쓴다. [ARCHITECTURE](../ARCHITECTURE.md)는 "PATCH가 성공할 수 있다"까지만 적고 있다.

**확인하지 못한 것**: 실제 GitHub에서 되감기와 sync를 맞물려 재현한 적이 없다. 되감긴 뒤 `S` commit object를 parent로 새 commit을 만드는 요청이 GitHub에서 받아들여지는지는 확인하지 않았다. 도달 불가능해진 commit은 GitHub가 한동안 SHA로 조회하게 두는 것으로 알고 있으나 측정하지 않았다. 이 항목은 코드를 읽은 추론이며 재현된 현상이 아니다.

### 구분할 것

- branch가 **앞으로** 전진한 경우(다른 writer의 commit)는 이 문제가 아니다. `force: false` ref update가 non-fast-forward로 거절하고 `onConflict`가 최신 상태로 다시 계산한다(#132 테스트가 덮는다).
- 되감기가 **sync 시작 전에** 끝났다면 snapshot이 되감긴 head를 읽으므로 이 문제가 아니다. 문제가 되는 것은 snapshot을 읽은 뒤 PATCH 전에 되감기가 끝나는 경우다. 그 창은 좁다고 추정하지만 측정하지 않았다.
- 사용자가 직접 `git revert`처럼 **앞으로 가는** commit으로 되돌린 경우도 이 문제가 아니다.

### 재현 시 수집할 근거

- 되감기 전후와 sync commit의 SHA(`S`, `R`, `N`)와 각각의 시각
- `N`의 parent가 `S`인지, `git merge-base --is-ancestor R N` 결과
- 되감기를 한 방법(force-push, GitHub UI의 branch 복원 등)
- 되감은 commit에 있던 파일 경로. **파일 내용은 남기지 않는다.**

### 재현되면 검토할 변경

1. `commitFiles`가 PATCH 직전에 ref가 여전히 `base.baseCommitSha`인지 확인한다. 이 경합 자체를 없애지는 못하고 창을 줄일 뿐이다(ref 확인과 PATCH 사이는 남는다).
2. ref update에 예상 이전 SHA를 비교하는 조건이 있는지 GitHub 문서로 확인한다(확인하지 않았다). 경합을 완전히 막을 방법이 없다면 창을 줄이는 선에서 받아들일지 [ADR](../adr/README.md)로 결정한다.
3. 재현 테스트는 `sync.test.ts`의 인메모리 GitHub 시나리오를 확장해 snapshot 뒤 ref를 조상으로 되돌리는 단계를 넣는다.

## 2. `no-store`의 rate limit·지연 비용은 측정하지 않았다

### 찾기 위한 증상 표현

- sync가 눈에 띄게 오래 걸린다.
- 연속 sync나 Options의 repository·branch 목록 조회가 `github_rate_limited`로 끝난다.

### 의심하는 비용 (미측정)

#132 이전에는 브라우저 HTTP cache가 GitHub GET 응답을 재사용할 수 있었다. 이제 `GitHubClient`의 모든 요청이 `cache: "no-store"`라서 cache hit과 자동 조건부 재검증(`304`)이 없다. SHA로 조회하는 commit·tree·blob도 읽을 때마다 요청이 나간다. 코드로 센 요청 수는 다음과 같다.

- Catalog와 README가 모두 있는 Accepted의 첫 commit 시도: ref·commit·tree 각 1회와 blob 2회로 **GET 5회**. 여기에 blob·tree·commit 생성 POST와 ref PATCH가 더해진다.
- conflict 재시도는 ref·commit·tree를 다시 읽고 Catalog·README blob을 다시 읽는다.

각 요청이 quota에서 얼마를 차지하는지(`304`가 quota에 어떻게 잡히는지 포함)와 요청 한 건당 지연은 **측정하지 않았다**. 위 GET 수도 코드를 읽어 센 값이지 응답 헤더로 확인한 값이 아니다.

### 구분할 것

- Run·제출 자체의 rate limit(LeetCode의 "You are submitting too frequently")은 GitHub와 무관하다([LEETCODE](../platforms/LEETCODE.md)).
- GitHub App installation token 발급이나 `auth.ts`의 요청은 `no-store` 범위 밖이다.

### 재현 시 수집할 근거

- 실패한 요청의 normalized error code와 HTTP status, 응답 헤더의 `x-ratelimit-remaining`·`x-ratelimit-reset`
- sync 한 번에 나간 요청 수와 각 요청의 소요 시간(DevTools Network, secret은 가린다)
- 그 시점의 연속 sync 횟수와 간격

### 재현되면 검토할 변경

1. 측정값으로 `cache: "no-store"` 범위를 다시 정한다. #132 본문이 검토 후 택하지 않은 대안이 있다: GET만 고르는 방법, ETag 조건부 요청. 상태 판단에 쓰는 읽기(branch ref, 목록)와 SHA로 고정된 읽기(commit·tree·blob은 내용이 불변이다)를 나누는 방법도 측정 뒤에 비교한다.
2. 정책이 바뀌면 [ARCHITECTURE](../ARCHITECTURE.md)의 GitHub 연동 절을 먼저 고친다.

## 3. #132의 원인이 HTTP cache(`max-age=60`)라는 것은 가설이다

### 무엇이 사실이고 무엇이 아닌가

사실로 관찰된 것:

- 2026-11-30 ego 실제 제출 QA(LeetCode, run `leetcode-202611300149-133d`)에서 Java commit 약 45초 뒤의 C++ Accepted가 ref update에서 `Update is not a fast forward`(422)로 `github_conflict_failed`가 됐다.
- 같은 날 `github:branches:list`가 약 60초 동안 지운 branch를 보여 줬다.
- `no-store`를 건 뒤 같은 날 A2.5 재실행(run `leetcode-202611300512-1d71`)에서 Accepted 5회가 모두 `synced`였고 non-fast-forward는 재발하지 않았다. 그중 3회는 앞 Accepted의 synced를 관찰한 뒤 21~24초 만에(제출 시각끼리 약 32~34초) 이어서 냈다.
- 코드와 stub 재현: HTTP cache(max-age=60)를 흉내 낸 [fetch stub](../../src/background/client/github.test.ts#L357)에서 head가 바뀐 뒤 commit하면 고치기 전 같은 오류가 났다. 이 stub은 head를 바꾸는 쪽이 누구든 같은 422를 만들고, `no-store`는 그 뒤 재시도가 최신 head를 읽게 할 뿐이다. 그래서 이 테스트는 "cache가 원인이다"가 아니라 "cache가 있으면 재시도도 실패한다"를 보인다.

사실로 확인하지 못한 것:

- **실제 GitHub 응답 헤더가 `Cache-Control: private, max-age=60`인지, DevTools의 `(disk cache)` 출처가 있었는지 측정하지 않았다.**
- **`no-store` 없는 비교군이 없다.** 수정 뒤 5회 성공은 수정 덕분이라고도, 이번에는 우연히 안 걸렸다고도 읽을 수 있다. 원래 실패 한 건도 재현해 본 적이 없다.
- 반대 근거가 있다. 47초 간격의 Java commit은 성공했다(첫 시도 성공인지 conflict 재시도 성공인지 모른다).
- 다른 원인도 배제하지 못했다. 그 실패 시점에 다른 writer가 branch를 움직였거나 GitHub 쪽 ref 전파 지연이 있었다면 같은 증상이 난다. 이 경우 #132의 수정은 증상과 무관하다.

따라서 `no-store`가 이 증상을 고쳤다고 쓰지 않는다. "수정 뒤 같은 실행 조건에서 재발하지 않았다"까지가 사실이다.

### 찾기 위한 증상 표현

- 같은 Sync Branch에 짧은 간격(대략 1분 안)으로 연속 Accepted를 sync했는데 `github_conflict_failed`(`Update is not a fast forward`)로 끝났다. 이 오류만으로는 원인을 가르지 못한다. 다른 writer가 head를 움직여도 첫 PATCH가 같은 422로 거절된다. 그 뒤 재시도의 base 읽기가 낡은 ref를 받는지는 `no-store` 여부에 달리지만, 재시도가 성공하는지는 그 이후 ref가 또 움직였는지에도 달린다.
- Options에서 branch를 지웠는데 목록에 계속 보인다.

### 재현 시 수집할 근거

- **판정 기준**: 실패한 ref update(PATCH)의 base를 만든 **ref GET**이 (a) 어디서 응답했는가(DevTools의 `(disk cache)` 여부, `Age`·`Cache-Control`·`ETag` 헤더), (b) 어떤 SHA를 돌려줬는가, (c) 그 GET 시점과 PATCH 시점에 GitHub의 실제 branch HEAD가 각각 무엇이었는가(commit 시각이 아니라 ref 변경 기록으로 확인한다)를 대조한다. 반환 SHA를 두 시점의 HEAD 모두와 비교한다. GET이 cache에서 나왔고 돌려준 SHA가 당시 실제 HEAD와 다르면 cache 가설이 선다. GET이 네트워크에서 응답했는데 SHA가 실제 HEAD와 같았다면 그 뒤 다른 writer가 움직인 것이고 cache는 원인이 아니다. GET이 네트워크 응답인데 SHA가 GET 시점의 실제 HEAD보다 낡았다면 GitHub 쪽 지연 가능성이 생기지만, 낡은 SHA만으로 전파 지연을 확정하지는 못한다. 요청 시각과 ref 변경 기록의 시각 오차, 다른 경로의 cache 같은 설명을 따로 배제해야 한다.
- 위 대조에 쓴 SHA들, 그 사이 다른 writer의 commit 유무, 각 요청의 시각. **token은 가린다.**
- `no-store`를 뺀 빌드로 연속 제출을 반복해 422가 나는지 보는 비교는 보조 근거일 뿐이다. 422가 났다는 것만으로 cache를 확정하지 못하고, `no-store` 빌드에서 422가 나왔다는 것만으로 cache를 반증하지도 못한다(다른 writer의 첫 PATCH 거절은 `no-store`와 무관하게 난다). 이 비교는 실제 채점 제출이 필요하므로 ego QA 승인 절차를 거친다([E2E](../E2E.md)).

### 재현되면 검토할 변경

- 가설이 확정되면 이 항목을 지우고 [ARCHITECTURE](../ARCHITECTURE.md)·[E2E](../E2E.md)·[LEETCODE](../platforms/LEETCODE.md)의 "가설" 문장을 확정 사실로 고친다.
- 틀렸다면 `no-store`를 유지할 이유(항목 2의 비용)를 다시 따지고 실제 원인을 새 note로 옮긴다.
