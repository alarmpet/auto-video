# auto-video 계측 기반 LLM 효율·품질 최적화 구현 계획

> **Local-first follow-up:** 검증된 Ollama 적용 설계와 상세 실행 순서는 `docs/superpowers/plans/2026-07-22-ollama-local-first-llm-routing-plan.md`가 우선한다. 이 문서의 “Ollama visual QA에 새 LLM 호출을 추가하지 않는다”는 제한은 text local-first 범위에 한해 후속 계획으로 대체된다.

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 기준 영상 대비 대본 품질을 떨어뜨리지 않으면서 LLM 입력 토큰과 불필요한 재실행을 줄이고, 저비용 실행이 실패할 때만 상위 모델·추론 강도로 승급한다.

**Architecture:** 정적인 “단계 → 모델” 표 대신 `stage policy → 실행 → 구조/품질 검증 → 조건부 승급` 흐름을 사용한다. 모든 시도는 동일한 계측 형식으로 기록하고, 캐시는 콘텐츠·프롬프트·스키마·엔진 설정을 포함한 키가 정확히 일치할 때만 재사용한다. 대본 단계의 복구 단위는 전체 에피소드가 아니라 segment 또는 beat로 제한한다.

**Tech Stack:** Node.js 22 ESM, Codex/Claude 등 구독형 CLI, AJV JSON Schema, canonical JSON/SHA-256, `node:test`

## Implementation Status (2026-07-22)

- 완료: stage policy resolver, capability fail-closed, Codex model/effort override, 시도별 tier 승급, metrics, execution/cache key, 검증형 cache store, segment context card, beat repair scope, benchmark acceptance 계산.
- 기본값: `baseline` 유지. `adaptive`는 환경변수로 명시한 제어 실행에서만 사용.
- 검증: 관련 자동 테스트 26개 통과. 전체 Node suite의 기존 실패 수는 19개로 변화 없음.
- 미실행: 구독 한도를 소비하는 라이브 A/B와 10분 실제 Flow/CapCut dry-run. 고정 18회 대신 유효 baseline 재사용 시 3회, 없으면 6회로 시작하고 임계값 5% 이내일 때만 반복한다.
- 기존 차단: `test:yadam:script` allowlist가 현재 추가된 기존 script tests를 포함하지 않아 실행 전 mismatch로 종료됨.

## Global Constraints

- API 키 기반 종량제 호출은 추가하지 않는다. 기존 구독형 CLI만 사용한다.
- 지원 여부를 실행 시 확인하지 않은 모델 이름은 설정에 고정하지 않는다.
- 현재 검증된 Codex 기본값 `gpt-5.6-sol`은 유지하되, effort는 단계 정책으로 전달할 수 있게 한다.
- 구조 검증, `inputHash`, fail-closed 게이트, 승인 게이트 4개는 약화하지 않는다.
- 품질 실패를 토큰 절감을 위해 통과시키지 않는다. 품질 기준 미달은 승급 또는 `needs_review`다.
- 캐시 적중과 resume은 의미적으로 같은 입력에만 허용한다.
- 다른 작업이 많은 현재 worktree에서 본 계획 구현은 관련 파일만 수정한다.

---

## 0. 검토 결론

기존 계획의 큰 방향—단계별 엔진 선택, 입력 축소, 부분 복구, Flow/CapCut의 비-LLM 유지—은 맞다. 그러나 그대로 구현하면 “저렴해 보이는 정적 설정”은 얻어도 실제 최적화 여부는 증명할 수 없다.

### 확인된 핵심 문제

| 문제 | 영향 | 본 계획의 수정 |
|---|---|---|
| `stageEngines`가 제안만 되어 있고 현재 resolver/runner에서 읽히지 않음 | 설정을 추가해도 실행에 반영되지 않음 | 정책 resolver와 runner 인터페이스를 먼저 구현 |
| `codex-stage-runner.mjs`가 모델과 `ultra`를 코드에서 강제함 | per-stage effort 설정이 무효 | 명시적으로 검증된 실행 옵션을 runner에 전달 |
| `gpt-5.5`처럼 설치된 CLI에서 검증되지 않은 모델을 계획에 고정 | 실행 실패 또는 조용한 fallback | 모델 capability preflight 통과 전에는 고정 금지 |
| 엔진 fallback이 “설치 여부” 중심 | 인증·한도·스키마·품질 실패를 구별하지 못함 | 실패 분류별 retry/escalation 행렬 도입 |
| 토큰·재시도·지연시간 baseline 없음 | “40% 절감”을 입증할 수 없음 | 최적화 전 대표 fixture baseline 기록 |
| 구독형 CLI 사용량과 API 토큰 비용을 혼용 | 비용 판단이 왜곡됨 | 토큰, 구독 한도 실패, wall time을 별도 지표로 기록 |
| 모델을 처음부터 고정 배정 | 쉬운 입력에도 고비용 reasoning 사용 | 저비용 기본 실행 후 검증 실패 시에만 승급 |
| 모델/effort 변경이 `inputHash`에 포함되지 않을 수 있음 | 다른 실행 정책의 결과를 잘못 resume | 별도 `executionKey`와 `cacheKey` 도입 |
| 품질 판정이 막연한 final-review에 의존 | 절감과 품질의 trade-off를 측정 불가 | deterministic gate + 고정 rubric score를 분리 |
| 전체 segment repair 가능성 | 작은 실패가 큰 재호출로 확대 | beat/segment 최소 범위 repair 계약 |

### 최종 판단

최적 전략은 “Claude는 고급, Codex는 물량” 같은 고정 분업이 아니다. 실제 입력별 난이도를 사전에 완벽히 알 수 없으므로 다음 폐루프가 더 효율적이다.

```text
정확한 캐시 확인
  → 단계의 기본 tier로 1회 실행
  → 스키마·결정적 품질 게이트
  → 통과: 저장
  → 실패: 같은 prompt 재시도 금지
  → 실패 원인에 맞춰 prompt repair 또는 상위 tier 1회
  → 재실패: needs_review
```

## 1. 목표와 비목표

### 목표

1. 대표 10분 영상 세트에서 LLM 입력 토큰 중앙값을 baseline 대비 35% 이상 줄인다.
2. 전체 LLM 시도 횟수의 95퍼센타일을 baseline보다 늘리지 않는다.
3. 스키마 통과율 100%, 승인 게이트 및 provenance 보존율 100%를 유지한다.
4. 고정 품질 rubric의 총점이 baseline 대비 2점 이상 하락한 fixture가 없게 한다.
5. 실패 복구 시 전체 에피소드 재생성 비율을 0%로 만든다.

### 비목표

- 모든 엔진의 출력 품질을 일반적으로 서열화하지 않는다.
- 구독 가격을 토큰 단가로 억지 환산하지 않는다.
- Google Flow, Ollama visual QA, TTS, CapCut에 새 LLM 호출을 추가하지 않는다.
- 첫 구현에서 자동 온라인 학습이나 복잡한 bandit router를 만들지 않는다.

## 2. 측정 계약

각 LLM 시도는 `logs/llm-metrics.jsonl`에 다음 필드를 한 줄로 기록한다.

```json
{
  "schemaVersion": "1.0.0",
  "jobId": "job-id",
  "stageId": "segment_drafts.segment-01",
  "attempt": 1,
  "engineId": "codex-cli",
  "model": "gpt-5.6-sol",
  "reasoningEffort": "medium",
  "policyTier": "standard",
  "inputChars": 12000,
  "outputChars": 4300,
  "inputTokens": null,
  "outputTokens": null,
  "tokenCountSource": "unavailable",
  "durationMs": 42000,
  "outcome": "pass",
  "failureClass": null,
  "cacheHit": false,
  "executionKey": "sha256",
  "quality": { "deterministicPass": true, "rubricScore": 91 }
}
```

CLI가 실제 토큰 수를 제공하면 그 값을 쓰고 `tokenCountSource`를 `cli`; 제공하지 않으면 `null`을 유지한다. 문자 수를 토큰 수로 위장하지 않는다. 비교 지표는 다음 순서로 사용한다.

1. 실제 입력/출력 토큰
2. 실제 토큰이 없는 엔진은 UTF-8 문자 수
3. 구독 한도/인증 실패 건수
4. 단계 wall time과 재시도 횟수

## 3. 단계 정책

### 3.1 정책 tier

| Tier | 용도 | Codex 기본 effort | 승급 조건 |
|---|---|---:|---|
| `economy` | 변환, QA 구조화, thumbnail plan | low | 스키마 또는 deterministic gate 실패 |
| `standard` | outline, segment draft/repair | medium | 품질 rubric 또는 일관성 gate 실패 |
| `premium` | concept/story bible의 어려운 입력, 최종 승급 | high | 실패 시 `needs_review` |

`ultra`는 기본 tier가 아니다. 대표 corpus A/B에서 `high`보다 품질상 유의미하게 낫다는 근거가 있는 특정 단계에만 allowlist로 추가한다.

### 3.2 초기 stage mapping

| Stage | 기본 tier | 최대 tier | 최대 LLM 시도 | 비고 |
|---|---|---|---:|---|
| concept_options | standard | premium | 2 | 다양성/중복 gate |
| approval_1_bundle | economy | standard | 2 | 결정적 구조화 우선 |
| story_bible | standard | premium | 2 | 인물·시간선 일관성 gate |
| script_plan | economy | standard | 2 | schema/coverage 중심 |
| episode_outline | standard | premium | 2 | arc/beat gate |
| segment_drafts | standard | premium | 2 | segment별 실행, 전체 재생성 금지 |
| segment_repair | standard | premium | 1 | 실패 beat만 입력·출력 |
| final_script_qa | economy | standard | 2 | 가능하면 deterministic validator 우선 |
| thumbnail_plan | economy | standard | 2 | 후보 수와 글자 수 gate |
| final_review | standard | premium | 1 | 자동 재작성하지 않고 판정만 |

엔진 순서는 capability preflight와 baseline 결과로 확정한다. 현재 구독료만으로 Claude/Codex의 고정 우선순위를 정하지 않는다.

### 3.3 실패 분류와 행동

| failureClass | 같은 엔진 재시도 | 상위 tier/다른 엔진 | 행동 |
|---|---:|---:|---|
| `schema_validation` | 0 | 1 | validation error와 최소 입력으로 repair |
| `quality_gate` | 0 | 1 | 실패 rubric 항목만 피드백 |
| `timeout` | 0 | 1 | 동일 입력 재시도 대신 fallback |
| `quota_or_auth` | 0 | 1 | 설치됨 상태와 별개로 unavailable 처리 |
| `engine_unavailable` | 0 | 1 | 다음 capability-compatible 엔진 |
| `payload_identity` | 0 | 0 | fail-closed, 운영자 검토 |
| `unsafe_cache` | 0 | 0 | 캐시 폐기 후 원인 수정 |

## 4. 컨텍스트와 캐시 설계

### 4.1 segment context card

`segment_drafts` 입력은 전체 story bible 원문 대신 다음으로 구성한다.

- 전체 작품 불변 규칙: 제목, 장르, 시대, 금지사항, 핵심 문체
- 해당 segment 등장인물의 identity/voice만
- 해당 segment beat와 인과 관계
- 직전 segment 요약 최대 600자
- 회수해야 할 open loop
- 출력 schema는 파일로 전달하고 prompt 내부 예시는 1개만 유지

목표는 입력 문자를 50% 이상 줄이는 것이지만, 인물 말투와 세계관 불변 규칙은 제거하지 않는다.

### 4.2 키의 분리

```text
semanticInputHash = hash(canonical stage input)
executionKey = hash(engineId + model + effort + promptHash + schemaHash + runnerVersion)
cacheKey = hash(stageId + semanticInputHash + executionKey)
```

`semanticInputHash`는 상태 머신의 의미적 입력 동일성을 판단한다. `executionKey`는 모델·prompt·schema 변경을 추적한다. 캐시 재사용은 `cacheKey`가 일치하고 기존 결과가 현재 schema 및 품질 gate를 다시 통과할 때만 허용한다.

## 5. 파일 구조

| 파일 | 책임 |
|---|---|
| `config/profiles/yadam.json` | stage tier와 승급 한도에 대한 profile 기본값 |
| `config/host.local.example.json` | 설치별 engine/model capability 설정 예시 |
| `scripts/lib/providers/llm-engines.mjs` | engine discovery와 capability 정보 |
| `scripts/lib/pipeline/llm-policy.mjs` | stage policy resolve, escalation 결정, execution key |
| `scripts/lib/pipeline/llm-metrics.mjs` | append-only metrics와 summary |
| `scripts/lib/pipeline/llm-stage-runner.mjs` | resolved policy를 각 engine runner로 전달 |
| `scripts/lib/pipeline/codex-stage-runner.mjs` | 검증된 model/effort 인자를 실제 CLI에 전달 |
| `scripts/lib/yadam/segment-context-card.mjs` | segment 최소 컨텍스트 생성 |
| `scripts/lib/yadam/segment-drafter.mjs` | context card 사용과 beat 단위 repair |
| `scripts/yadam-llm-status.mjs` | capability, stage policy, 최근 metrics 표시 |
| `scripts/yadam-llm-benchmark.mjs` | baseline/candidate 비교 보고서 생성 |
| `test/yadam/llm-policy.test.mjs` | tier, escalation, cache key 단위 테스트 |
| `test/yadam/llm-metrics.test.mjs` | metrics null-token 처리와 summary 테스트 |
| `test/yadam/segment-context-card.test.mjs` | 컨텍스트 최소화 및 필수 규칙 보존 테스트 |

## 6. 구현 작업

### Task 1: baseline과 capability 고정

**Files:**
- Create: `scripts/yadam-llm-benchmark.mjs`
- Create: `test/yadam/fixtures/llm-benchmark/manifest.json`
- Modify: `scripts/yadam-llm-status.mjs`
- Test: `test/yadam/llm-benchmark.test.mjs`

**Interfaces:**
- Produces: `benchmark.json` with per-stage attempts, chars/tokens, duration, validation and rubric score.

- [ ] representative 10분 fixture 3개와 fixture별 고정 seed를 manifest에 정의한다.
- [ ] 현재 `ultra` 설정으로 fixture를 1회씩 실행해 baseline을 저장한다. 실제 토큰을 못 읽으면 `null`로 저장한다.
- [ ] status 명령에 설치 여부뿐 아니라 인증 smoke 결과와 지원 model/effort를 표시한다.
- [ ] 검증되지 않은 `gpt-5.5` 등 모델이 정책에 있으면 preflight가 실패하는 테스트를 작성한다.
- [ ] Run: `node --test test/yadam/llm-benchmark.test.mjs`
- [ ] Expected: capability 미검증 모델은 FAIL, fixture summary는 PASS.
- [ ] Commit: `test: establish llm efficiency baseline`

### Task 2: stage policy resolver

**Files:**
- Create: `scripts/lib/pipeline/llm-policy.mjs`
- Modify: `config/profiles/yadam.json`
- Modify: `config/host.local.example.json`
- Test: `test/yadam/llm-policy.test.mjs`

**Interfaces:**
- Produces: `resolveStagePolicy({ stageId, profile, hostConfig, capabilities })`.
- Produces: `nextAttempt({ policy, previousAttempt, failureClass })`.
- Produces: `buildExecutionKey({ engineId, model, reasoningEffort, promptHash, schemaHash, runnerVersion })`.

- [ ] unknown stage, unsupported model, unsupported effort가 fail-closed인 테스트를 먼저 작성한다.
- [ ] 표 3.2의 tier와 최대 시도 횟수를 profile에 추가한다.
- [ ] host config에는 engine capability만 두고 stage 정책의 단일 진실 원천은 profile로 유지한다.
- [ ] 같은 실패를 같은 설정으로 반복하지 않는 escalation 테스트를 추가한다.
- [ ] Run: `node --test test/yadam/llm-policy.test.mjs`
- [ ] Expected: 모든 policy/cache/escalation 테스트 PASS.
- [ ] Commit: `feat: add validated per-stage llm policy`

### Task 3: runner에서 model/effort override 실제 적용

**Files:**
- Modify: `scripts/lib/pipeline/llm-stage-runner.mjs`
- Modify: `scripts/lib/pipeline/codex-stage-runner.mjs`
- Modify: `scripts/lib/yadam/codex-json-stage.mjs`
- Test: `test/yadam/codex-runner.test.mjs`
- Test: `scripts/test_yadam_llm_engines.mjs`

**Interfaces:**
- `runLlmStage` consumes resolved `{ engineId, model, reasoningEffort, policyTier }`.
- Engine provenance returns exactly the settings used by the child process.

- [ ] 현재 `gpt-5.6-sol`/`ultra` hard assertion과 고정 CLI args 때문에 medium이 실패하는 테스트를 작성한다.
- [ ] policy가 검증한 model/effort만 runner에 전달하고 provenance에는 실제 전달값을 기록한다.
- [ ] forced engine도 capability가 없으면 실행 전에 실패하게 한다.
- [ ] 인증·quota·timeout·schema 실패를 표 3.3의 `failureClass`로 정규화한다.
- [ ] Run: `node --test test/yadam/codex-runner.test.mjs test/yadam/llm-policy.test.mjs`
- [ ] Run: `node scripts/test_yadam_llm_engines.mjs`
- [ ] Expected: medium/high 인자와 provenance가 일치하고 동일 설정 재시도 없음.
- [ ] Commit: `feat: apply model effort policy in llm runners`

### Task 4: 계측과 안전한 캐시

**Files:**
- Create: `scripts/lib/pipeline/llm-metrics.mjs`
- Modify: `scripts/lib/pipeline/llm-stage-runner.mjs`
- Modify: `scripts/yadam-llm-status.mjs`
- Test: `test/yadam/llm-metrics.test.mjs`

**Interfaces:**
- Produces: `recordLlmAttempt(jobDir, metric)` and `summarizeLlmMetrics(rows)`.
- Cache consumes `semanticInputHash`, `executionKey`, schema validator and quality gate.

- [ ] 실제 token usage가 없는 경우 `null`을 보존하는 테스트를 작성한다.
- [ ] 성공·실패·fallback·cache hit 모두 정확히 한 행을 기록한다.
- [ ] prompt 또는 schema 또는 effort가 바뀌면 cache miss인 테스트를 추가한다.
- [ ] cache hit 결과도 현재 schema/quality gate를 재검증한다.
- [ ] Run: `node --test test/yadam/llm-metrics.test.mjs test/yadam/llm-policy.test.mjs`
- [ ] Expected: 중복 metrics 없음, unsafe cache는 fail-closed.
- [ ] Commit: `feat: record llm metrics and safe cache keys`

### Task 5: segment context card와 부분 repair

**Files:**
- Create: `scripts/lib/yadam/segment-context-card.mjs`
- Modify: `scripts/lib/yadam/segment-drafter.mjs`
- Modify: `prompts/yadam/segment-draft.md`
- Modify: `prompts/yadam/segment-repair.md`
- Test: `test/yadam/segment-context-card.test.mjs`

**Interfaces:**
- Produces: `buildSegmentContextCard({ storyBible, episodeOutline, priorSummary, segmentId })`.
- Produces: `buildBeatRepairInput({ segment, failedBeatIds, gateErrors })`.

- [ ] 해당 segment에 없는 인물 원문은 제외하고 불변 규칙과 해당 인물 voice는 보존하는 테스트를 작성한다.
- [ ] prior summary는 600자를 넘지 않고 open loop는 유실되지 않는 테스트를 작성한다.
- [ ] repair 입력에는 실패 beat와 필요한 경계 문맥만 포함한다.
- [ ] 전체 story bible 재삽입과 전체 segment 무조건 재생성을 금지한다.
- [ ] Run: `node --test test/yadam/segment-context-card.test.mjs`
- [ ] Expected: 필수 일관성 필드 100% 보존, fixture 입력 문자 50% 이상 감소.
- [ ] Commit: `feat: minimize segment context and repair scope`

### Task 6: deterministic gate와 조건부 승급 연결

**Files:**
- Modify: `scripts/lib/yadam/segment-drafter.mjs`
- Modify: `scripts/lib/yadam/episode-outline-gates.mjs`
- Modify: `scripts/lib/pipeline/llm-stage-runner.mjs`
- Test: `test/yadam/llm-escalation.test.mjs`

**Interfaces:**
- Gate produces `{ pass, failureClass, failedRules, rubricScore }`.
- Runner consumes this result and may call `nextAttempt` once.

- [ ] schema pass이지만 품질 gate가 실패한 fixture가 premium으로 1회만 승급하는 테스트를 작성한다.
- [ ] schema 오류에는 전체 prompt가 아니라 오류 경로와 최소 repair 입력만 전달한다.
- [ ] payload identity/inputHash 오류는 절대 자동 승급하지 않는다.
- [ ] premium 실패는 `needs_review`로 종료한다.
- [ ] Run: `node --test test/yadam/llm-escalation.test.mjs`
- [ ] Expected: failure matrix의 모든 분기 PASS.
- [ ] Commit: `feat: escalate llm only after quality failure`

### Task 7: A/B 검증과 rollout

**Files:**
- Modify: `scripts/yadam-llm-benchmark.mjs`
- Modify: `docs/yadam-operator-runbook.md`
- Modify: `scripts/yadam-llm-status.mjs`

**Interfaces:**
- Baseline and candidate reports use the same fixture, seed, schema and rubric version.

- [ ] baseline `ultra`와 adaptive policy를 같은 fixture 3개에서 각 3회 실행한다.
- [ ] 아래 acceptance gate를 자동 계산한다.
- [ ] gate 통과 전에는 profile 기본값을 adaptive로 바꾸지 않는다.
- [ ] 10분 실제 dry-run 1건에서 gate, Flow, CapCut 경로가 영향받지 않았는지 확인한다.
- [ ] Run: `node scripts/yadam-llm-benchmark.mjs compare --baseline <path> --candidate <path>`
- [ ] Expected: 모든 acceptance gate PASS 또는 구체적인 실패 단계 출력.
- [ ] Run: `npm run test:yadam`
- [ ] Expected: 전체 테스트 PASS.
- [ ] Commit: `docs: roll out measured adaptive llm policy`

## 6.1 2026-07-22 실측 카나리 결과와 추가 보완

동일 입력(`의리와 배신`, seed `1701`, 10분)으로 script-only 카나리를 수행했다. 이미지, TTS, CapCut 단계는 호출하지 않았다.

- baseline `ultra`: concept 초안 113.5초, repair 231.1초. repair 결과는 hard gate를 통과했지만 외부 명령 timeout이 부모 orchestrator를 먼저 종료해 결과가 manifest에 승격되지 못했다.
- adaptive: concept 초안 `medium` 66.6초, repair 63.4초, intro/outline `low` 64.2초/61.5초, story bible/segment `medium` 45.8초/70.3초.
- adaptive 작업은 `thumbnail_copy_selection`에서 정상 정지했고 image/TTS/CapCut 산출물은 생성하지 않았다.
- CLI가 실제 token usage를 제공하지 않아 token 값은 `null`로 보존했다. 따라서 현 단계의 절감 주장은 input/output 문자 수, effort 분포, wall time, 재시도 횟수로만 제한한다.
- 최종 script QA는 구조적으로 완료됐지만 `warning`: 대화 비율 16%(기준 35% 미만), 장문 52/73(71%), `습니다` 3연속 위반이 남았다. 이 결과로는 adaptive 기본 전환을 승인하지 않는다.

추가 필수 작업:

- [ ] stage 실행 결과를 임시 로그가 아니라 원자적 checkpoint로 먼저 기록하고, 부모 timeout/재시작 시 schema와 quality gate를 재검증한 뒤 manifest 승격만 재개한다.
- [x] 실제 runtime stage ID를 policy key로 정규화하고 unknown stage는 LLM 호출 전에 fail-closed 한다.
- [x] `.repair-N` stage는 호출자가 생략해도 attempt `N+1`로 해석해 조건부 승급을 적용한다.
- [ ] final script QA의 대화 비율, 문장 길이, 종결 반복을 segment/beat 단위 repair 입력으로 연결한다. 전체 대본 재생성은 금지하고 최대 1회만 허용한다.
- [ ] 위 style repair 후 치명 항목 0건, 대화 비율과 장문 비율 기준 통과를 카나리 acceptance gate에 추가한다.
- [ ] timeout은 모델 호출 예상 상한보다 짧게 설정하지 말고, 단순 wall-clock 종료 대신 checkpoint 존재 조건을 polling한다.

## 7. Acceptance gate

후보 정책은 다음을 모두 만족할 때만 기본값이 된다.

| 지표 | 통과 기준 |
|---|---|
| 입력 토큰 | 실제 토큰 제공 fixture 중앙값 35% 이상 감소 |
| token 미제공 엔진 입력 문자 | 중앙값 40% 이상 감소 |
| 품질 | fixture별 rubric 총점 baseline 대비 하락 2점 이하 |
| 치명 품질 항목 | 인물 정체성, 인과, 시대/성경 사실, 금지사항 하락 0건 |
| 구조 | schema/inputHash/approval gate 통과율 100% |
| 재시도 | 전체 시도 p95가 baseline 이하, stage 최대 2회 |
| 복구 범위 | 전체 에피소드 재생성 0건 |
| 지연시간 | end-to-end 중앙값 baseline 대비 15% 이상 악화 금지 |

구독형 CLI는 금액 절감률을 직접 주장하지 않는다. 대신 토큰/문자량, quota 실패, 재시도, 처리시간을 보고한다.

## 8. 운영 원칙과 롤백

- `YADAM_LLM_POLICY=baseline`으로 기존 단일 Codex `ultra` 경로를 유지한다.
- `YADAM_LLM_POLICY=adaptive`는 acceptance gate 통과 후 기본값으로 승격한다.
- 단계별 강제 engine override는 진단용이며 fallback을 자동 허용하지 않는다.
- quota/auth 실패가 연속 2회 발생한 엔진은 해당 run 동안 circuit-open 처리한다.
- 품질 회귀 시 모델을 무조건 올리기 전에 context card에서 빠진 불변 규칙과 gate 오류를 먼저 확인한다.
- Flow와 CapCut은 현재처럼 비-LLM 경로를 유지하고 LLM 정책 실패와 독립적으로 진단한다.

## 9. 실행 우선순위

1. **먼저 측정:** Task 1. baseline 없는 최적화 주장을 금지한다.
2. **정책과 실제 적용:** Tasks 2–4. 설정만 있고 runner에 반영되지 않는 상태를 없앤다.
3. **가장 큰 토큰 절감:** Task 5. segment 입력과 repair 범위를 줄인다.
4. **품질 방어:** Task 6. 실패할 때만 승급한다.
5. **기본값 전환:** Task 7. acceptance gate를 통과한 뒤 rollout한다.

## 10. 계획 자체의 완료 판단

- 요구사항별 구현 Task가 존재한다.
- 미검증 모델명과 근거 없는 정적 엔진 우선순위를 제거했다.
- 토큰이 없는 CLI의 측정값을 조작하지 않는다.
- 모델/effort/prompt/schema 변경이 캐시 키에 반영된다.
- 모든 자동 승급 경로에 최대 시도 수와 종료 상태가 정의되어 있다.
- 구현 파일, 테스트 파일, 실행 명령, 예상 결과가 명시되어 있다.
