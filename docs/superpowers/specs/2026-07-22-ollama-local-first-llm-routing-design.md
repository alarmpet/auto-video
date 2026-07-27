# Ollama Local-First LLM Routing Design

## Goal

속도는 최적화 대상에서 제외하고, 외부 LLM 토큰 사용량을 최소화하면서 기존 품질 하한을 유지한다. 단순하고 반복적이며 수정 범위를 검증할 수 있는 작업은 로컬 `Ollama + gemma4:12b`에 우선 배정하고, 창작·인과관계·정체성·복합 일관성 판단만 Codex에 맡긴다.

## Decision priorities

1. 치명 품질 항목 0건을 유지한다.
2. 품질 하한을 충족하는 범위에서 외부 토큰 사용량을 최소화한다.
3. 처리 속도와 로컬 GPU 시간은 측정하지만 acceptance gate로 사용하지 않는다.
4. 품질 하한을 이미 충족한 산출물에 추가 LLM 호출을 금지한다.

## Architecture

```text
deterministic QA
  ├─ pass ────────────────────────────────> approval gate
  ├─ bounded, low-risk warning
  │    └─ Ollama gemma4:12b, one attempt
  │         ├─ validation pass ──────────> atomic promotion
  │         └─ validation fail ──────────> preserve original
  └─ critical or semantic failure
       └─ Codex medium, bounded scope
            ├─ pass ─────────────────────> atomic promotion
            └─ fail ──> Codex high once ─> needs_review on failure
```

Ollama는 검증 가능한 저위험 작업의 실행기다. Ollama 결과는 신뢰하지 않고 schema, identity, scope, invariant, quality delta를 모두 재검증한다. Codex fallback은 엔진 오류로 자동 발동하지 않으며 route policy가 작업 중요도와 실패 종류를 근거로 명시적으로 결정한다.

## Routing classes

### Deterministic only

- schema와 필수 필드 검사
- 입력·출력 hash 및 artifact identity 검사
- 금지 문자열, 한자, smart quote, 중복 접속사 탐지
- 문장 길이, 종결 반복, 대화 비율 계산
- 경로 containment와 승인 artifact 검증
- QA 전후 위반 수 비교

이 작업에는 LLM을 호출하지 않는다.

### Ollama-first

- 반복 종결어미 완화
- 긴 문장의 국소 분할
- 중복 접속사와 중복 시간 표현 제거
- 지정된 필드의 짧은 요약과 정규화
- QA 오류의 제한된 분류
- schema에 맞춘 단순 JSON 복구
- 이미지 프롬프트 필드 정리
- 기존 `gemma4:12b` 이미지 비전 QA
- beat 경계, 사건, 인물 관계를 바꾸지 않는 국소 문장 교정

### Codex-only or escalated

- 새로운 개념, 반전, 장면, 대화 창작
- 대화 비율을 높이기 위한 새 대화 작성
- 인과관계, 복선, 회수 문제
- 캐릭터 정체성, 관계, 동기 변경
- 역사·시대·금지사항 충돌
- 여러 segment에 걸친 일관성 수리
- Ollama 수리 후에도 남은 치명 오류

## Automatic promotion contract

Ollama 결과는 다음 조건을 모두 충족해야 자동 반영한다.

- 요청과 결과의 target ID 및 `inputHash`가 일치한다.
- 수정된 JSON pointer, 문장 ID 또는 beat ID가 allowlist 안에 있다.
- 인물명, 관계, 사건 순서, 고유명사와 불변 사실 집합이 동일하다.
- 현재 schema validation을 통과한다.
- 치명 QA 위반이 0건이다.
- 목표 경고 수가 감소하고 새로운 경고가 생기지 않는다.
- 결과 길이가 stage별 허용 범위 안에 있다.
- 같은 target에는 Ollama 수리를 한 번만 실행한다.
- 검증과 artifact 기록이 성공한 뒤에만 원자적으로 승격한다.

검증 실패 시 원본을 유지하고 후보 결과는 진단 로그로만 보존한다.

## Failure handling

| Failure | Action |
|---|---|
| Ollama unavailable or model missing | 원본 유지. 저위험 경고는 승인 게이트로 보내고 치명 오류만 Codex로 승급 |
| Wrong model digest | fail-closed, Ollama 호출 금지 |
| Timeout | 반복 호출 없이 원본 유지; 치명 오류만 Codex route 평가 |
| Malformed JSON | 결정론적 JSON 추출을 한 번 시도하고 재검증; Ollama 재호출 금지 |
| Scope or identity violation | 후보 폐기, `scope_violation` 기록, 자동 Codex fallback 금지 |
| No quality improvement | 후보 폐기, 원본 유지 |
| Critical semantic failure | 실패 범위만 Codex `medium`에 전달 |
| Codex medium failure | 동일 범위를 `high`로 한 번만 승급 |
| Codex high failure | `needs_review` |

전체 대본 자동 재생성은 모든 경로에서 금지한다.

## Components and interfaces

### Local Ollama client

`scripts/lib/providers/ollama-text.mjs`

- loopback HTTP origin만 허용한다.
- 모델은 `gemma4:12b`와 잠긴 digest만 허용한다.
- 구조화 출력, timeout, cancellation, response hash를 제공한다.
- 이미지 모듈의 보안 패턴을 재사용하되 text 책임은 분리한다.

### Route policy

`scripts/lib/pipeline/llm-route-policy.mjs`

- `classifyRepairRoute({ stageId, failures, scope, profile })`를 제공한다.
- 결과는 `deterministic`, `ollama`, `codex`, `needs_review` 중 하나다.
- route별 최대 시도, 모델, effort, fallback 가능 여부를 명시한다.

### Bounded repair

`scripts/lib/yadam/bounded-repair.mjs`

- 실패 문장·beat·필드와 필요한 인접 경계만 입력으로 만든다.
- 전체 story bible, 전체 episode, 전체 segment 원문 전달을 금지한다.
- 수정 가능 pointer와 불변 사실을 명시한 repair envelope를 생성한다.

### Repair validator

`scripts/lib/yadam/repair-validator.mjs`

- schema, target identity, scope, invariant, quality delta를 검사한다.
- `{ pass, failureClass, failedRules, before, after }`를 반환한다.
- pass 결과만 artifact store로 전달한다.

### Pipeline integration

- `scripts/lib/pipeline/llm-stage-runner.mjs`는 Ollama text engine을 정식 실행기로 지원한다.
- `scripts/lib/yadam/script-service.mjs`는 최종 QA 결과를 route policy로 분류한다.
- 종결 반복, 장문, 중복 표현은 Ollama 대상이다.
- 대화 비율 부족은 새 창작이 필요하므로 자동 수리하지 않고 승인 게이트에 표시한다.
- 치명 오류는 segment 또는 beat 단위 Codex repair로 전달한다.

## Metrics and cache

각 시도는 다음 값을 기록한다.

- `route`: `deterministic`, `ollama`, `codex`
- engine ID, model, Ollama model digest
- 입력·출력 문자 수
- 외부 token usage 또는 `null`
- 수정 target과 변경 문장 수
- QA 위반 전후 수
- 자동 반영, 폐기, 승급 결과
- duration, cache hit, failure class

캐시 키에는 semantic input, prompt, schema, route, model digest, runner version을 포함한다. 캐시 결과도 현재 schema와 quality gate를 다시 통과해야 재사용한다.

## Checkpoint recovery

모델 결과는 장기 실행 부모 프로세스보다 먼저 원자적 checkpoint에 기록한다. 재시작 시 checkpoint의 schema, identity, scope, quality를 다시 검증하고 manifest 승격만 재개한다. 완료된 로컬 또는 외부 호출을 timeout 때문에 다시 실행하지 않는다.

## Testing

- 가짜 loopback Ollama HTTP 서버로 정상·timeout·malformed JSON을 검증한다.
- 외부 주소와 잠기지 않은 model digest를 거부한다.
- 범위 밖 수정, 인물명 변경, 사건 순서 변경 결과를 폐기한다.
- 경고가 감소하지 않으면 원본을 유지한다.
- 동일 target의 두 번째 Ollama 호출을 금지한다.
- 저위험 경고는 Codex로 자동 fallback하지 않는다.
- 치명 오류만 `medium`, 실패 시 `high` 한 번으로 승급한다.
- Ollama가 없어도 원본 보존 또는 `needs_review`로 안전하게 종료한다.
- 고정 seed fixture 3개로 local-first와 Codex baseline을 비교한다.
- 기존 실패와 신규 회귀를 별도로 보고한다.

## Rollout

1. Ollama text client와 model lock을 추가한다.
2. 결정론적 route policy와 bounded repair envelope를 추가한다.
3. 종결 반복, 장문, 중복 표현에 local repair를 연결한다.
4. 기존 이미지 prompt author와 vision QA를 동일 route/metrics 체계에 통합한다.
5. 검증 캐시와 atomic checkpoint recovery를 연결한다.
6. 고정 fixture 3개로 카나리를 수행한다.
7. 치명 품질 항목 0건과 외부 호출 감소를 모두 확인한 뒤 local-first를 기본값으로 전환한다.

## Acceptance gates

- 치명 품질 위반 0건
- schema, identity, inputHash, approval gate 통과율 100%
- 전체 대본 자동 재생성 0건
- 동일 target Ollama 수리 최대 1회
- Codex `high` 승급 최대 1회
- 품질 하한을 통과한 산출물의 추가 LLM 호출 0건
- baseline 대비 외부 Codex 호출 수와 Codex 입력 문자 중앙값 감소
- 실제 token usage가 없으면 `null`로 보고하고 대체 지표를 token으로 오인하지 않음
- 처리 속도는 보고하되 합격·불합격 기준으로 사용하지 않음

## Non-goals

- 모든 창작 단계를 Ollama로 대체하지 않는다.
- 경고를 없애기 위해 의미가 달라지는 자동 재작성은 하지 않는다.
- 로컬 호출이 무료라는 이유로 무제한 반복하지 않는다.
- 검증되지 않은 Ollama 결과를 production artifact로 승격하지 않는다.
