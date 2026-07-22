# Ollama Local-First LLM Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 검증 가능한 단순·반복·국소 수리를 로컬 `Ollama + gemma4:12b`에서 한 번만 수행하고, 치명적 의미 오류에만 제한된 Codex 호출을 사용하여 품질 하한을 유지하면서 외부 토큰 사용을 최소화한다.

**Architecture:** 결정론적 QA가 위치와 severity를 가진 위반을 생성하고, 단일 route policy가 target별 총 호출 예산을 소유한다. Ollama 수리는 segment artifact 등록 전에 제한된 문장만 변경하며 schema, identity, scope, invariant, QA delta를 다시 검증한 결과만 원자적으로 승격한다. 기존 `llm-policy.mjs`는 Codex가 선택된 뒤 effort tier만 결정한다.

**Tech Stack:** Node.js ESM, Node test runner, AJV JSON Schema, Ollama loopback HTTP API, existing atomic artifact store, existing GPU resource lease, Codex CLI fallback.

## Global Constraints

- 처리 속도는 측정하지만 acceptance gate로 사용하지 않는다.
- 치명 품질 위반, identity 위반, scope 위반은 각각 0건이어야 한다.
- Ollama text 모델은 `gemma4:12b`, digest `4eb23ef187e2c5462566d6a1d3bbbc2f1346d0b4327cbb66d58fffbcc9b2b05c`, quantization `Q4_K_M`만 허용한다.
- Ollama endpoint는 bare loopback origin만 허용한다.
- Ollama 구조화 출력은 JSON schema, `temperature: 0`, `seed: 1701`, `stream: false`, `keep_alive: 0`을 사용한다.
- 저위험 warning target은 Ollama 최대 1회 후 원본 유지 또는 approval gate로 종료하며 Codex로 자동 fallback하지 않는다.
- 치명 semantic target은 Ollama를 거치지 않고 Codex `medium` 1회, 실패 시 같은 범위의 `high` 1회만 허용한다.
- 전체 대본 자동 재생성과 approval-2 이후 텍스트 변경을 금지한다.
- 품질 하한을 이미 통과한 산출물에는 추가 LLM 호출을 금지한다.
- 실제 token usage가 없으면 `null`을 보존하며 문자 수를 token으로 표기하지 않는다.
- 기존 사용자 변경과 기존 테스트 실패는 수정 범위 밖에서 보존한다.

---

## Review adjudication

| Review item | Decision | Plan consequence |
|---|---|---|
| QA 위반에 위치 정보가 없어 bounded write-back 불가 | 채택 | Task 1을 선행 차단 작업으로 배치 |
| 기존 tier policy와 신규 route policy의 retry 중복 | 수정 채택 | route policy가 총 호출 예산, `llm-policy`가 Codex effort만 소유 |
| `gemma4:12b` 모델명·digest 중복과 운영 절차 부재 | 채택 | Task 2에서 단일 model-lock, re-lock CLI, kill switch 추가 |
| 모든 새 warning 0 조건은 과도함 | 수정 채택 | 새 치명 위반과 새 비대상 위반만 0, 대상 warning은 순감소 요구 |
| GPU 경쟁과 unload 정책 누락 | 채택 | Task 3에서 기존 `gpu.lock`과 `keep_alive: 0` 재사용 |
| JSON schema·temperature·seed 미명시 | 채택 | Task 3 요청 계약으로 고정 |
| 범용 promptPack·새 프로필·branding/retrieval 일반화 | 보류 | Ollama local-first 동작에 필요하지 않아 이번 범위에서 제외 |
| profile별 script QA 설정 | 부분 채택 | 안정적인 checkId·route mapping에 필요한 값만 Task 1에 포함 |

## Verified facts

- 2026-07-22 로컬 `/api/tags`와 `/api/show` 확인 결과 `gemma4:12b`가 설치되어 있고 digest, size, quantization은 Global Constraints의 잠금값과 일치했다.
- 로컬 model capabilities는 `completion`, `vision`, `audio`, `tools`, `thinking`을 포함하므로 text와 vision의 단일 lock 사용이 가능하다.
- Ollama 공식 API는 `/api/chat`과 `/api/generate`의 JSON schema `format`, `stream: false`, `keep_alive: 0`, prompt/output token counts와 duration fields를 지원한다.
- 현재 `script-validators.mjs`는 위치 없는 문자열 위반을 반환하고 `script-service.mjs`는 모든 segment를 합친 뒤 QA를 실행한다. 따라서 Task 1과 Task 5 없이는 안전한 bounded write-back이 불가능하다.
- 현재 `llm-engines.mjs`는 CLI executable만 발견·선택하므로 Task 3에서 HTTP engine kind를 명시적으로 추가해야 한다.
- 현재 `resource-lock.mjs`와 `hostConfig.gpuLockPath`가 이미 존재하므로 새 lock 체계를 만들지 않는다.

## File structure

| Path | Responsibility |
|---|---|
| `scripts/lib/yadam/script-validators.mjs` | 위치·severity·checkId가 있는 결정론적 QA |
| `schemas/yadam/qa-report.schema.json` | legacy 1.0과 structured 1.1 QA report 검증 |
| `config/profiles/yadam.json` | script QA thresholds와 checkId별 route class |
| `config/model-locks/ollama-gemma4-12b.json` | text와 vision이 공유하는 Ollama 모델 SSOT |
| `scripts/lib/yadam/images/model-lock.mjs` | 공유 model-lock 로더와 digest 검증 |
| `scripts/update-ollama-model-lock.mjs` | 명시적 digest 확인이 필요한 re-lock CLI |
| `scripts/lib/providers/ollama-text.mjs` | loopback structured text 호출, usage, unload |
| `scripts/lib/providers/llm-engines.mjs` | `ollama-local` HTTP engine discovery |
| `scripts/lib/pipeline/llm-route-policy.mjs` | target별 route와 총 시도 예산 결정 |
| `scripts/lib/yadam/bounded-repair.mjs` | 최소 repair envelope와 candidate 적용 |
| `scripts/lib/yadam/repair-validator.mjs` | scope·identity·invariant·QA delta 검증 |
| `scripts/lib/yadam/segment-drafter.mjs` | segment 등록 전 local repair 실행 |
| `scripts/lib/pipeline/llm-checkpoint.mjs` | 완료된 호출의 원자적 checkpoint와 resume |
| `scripts/lib/pipeline/llm-metrics.mjs` | route, target, digest, promotion 결과 계측 |
| `scripts/yadam-llm-benchmark.mjs` | local-first 품질·외부 호출·rule 수용률 비교 |

### Task 1: Structured QA locations and profile-owned rule configuration

**Files:**
- Modify: `scripts/lib/yadam/script-validators.mjs`
- Modify: `schemas/yadam/qa-report.schema.json`
- Modify: `config/profiles/yadam.json`
- Modify: `scripts/lib/yadam/script-service.mjs`
- Test: `test/yadam/script-validators-structured.test.mjs`
- Test: `scripts/test_yadam_script_validators.mjs`

**Interfaces:**
- Consumes: scene rows `{ segmentId, sceneId, sourceText }`.
- Produces: `performSceneChecks(scenes, scriptQa) -> { gateStatus, checks, violations }`.
- Violation shape: `{ checkId, segmentId, sceneId, sentenceIndex, severity, message }`.
- `performAllChecks(text)` remains as a legacy wrapper until all existing callers migrate.

- [ ] **Step 1: Write failing structured-location tests**

```js
test("ending repeat violations identify the exact scene and sentence", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "비가 왔습니다. 문이 닫혔습니다. 발길이 멎었습니다." }
  ], SCRIPT_QA);
  const violation = result.violations[0];
  assert.deepEqual({ ...violation, message: undefined }, {
    checkId: "ending_repeat",
    segmentId: "segment-01",
    sceneId: "ep01-s001",
    sentenceIndex: 2,
    severity: "warning",
    message: undefined
  });
  assert.match(violation.message, /repeated 3 times/);
});

test("dialogue ratio is script-scoped and never a local text target", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "서술만 이어졌습니다." }
  ], SCRIPT_QA);
  const violation = result.violations.find(row => row.checkId === "dialogue_ratio");
  assert.equal(violation.segmentId, null);
  assert.equal(violation.sceneId, null);
  assert.equal(violation.severity, "warning");
});
```

- [ ] **Step 2: Run the focused tests and confirm RED**

Run: `node --test test/yadam/script-validators-structured.test.mjs`

Expected: FAIL because `performSceneChecks` is not exported and violations are strings.

- [ ] **Step 3: Add exact profile configuration**

Add this object to `config/profiles/yadam.json`:

```json
"scriptQa": {
  "dialogueRatioMin": 0.35,
  "endingRepeatLimit": 3,
  "endings": ["지요", "대요", "을까요", "군요", "어요", "습니다"],
  "derogatoryMax": 2,
  "longSentenceChars": 25,
  "longSentenceRatioMax": 0.20,
  "narrationBlockMax": 500,
  "timeRedundancyWindowChars": 200,
  "ruleRoutes": {
    "ending_repeat": "ollama",
    "long_sentence": "ollama",
    "double_conjunction": "ollama",
    "time_redundancy": "ollama",
    "dialogue_ratio": "approval",
    "hanja": "codex",
    "meta": "codex",
    "quote_pair": "deterministic"
  }
}
```

- [ ] **Step 4: Implement structured checks without changing existing thresholds**

Implement a shared sentence indexer and emit stable check IDs. Global checks use `segmentId: null`, `sceneId: null`, `sentenceIndex: null`; local checks use exact IDs and a zero-based sentence index. `performAllChecks(text)` calls `performSceneChecks([{ segmentId: null, sceneId: null, sourceText: text }], legacyConfig)` and maps violations back to strings for compatibility.

- [ ] **Step 5: Extend QA schema compatibly**

Keep `schemaVersion: "1.0.0"` string violations valid and add `schemaVersion: "1.1.0"` with structured violation objects. `script-service.mjs` writes 1.1 reports and passes `profile.scriptQa` to `performSceneChecks`.

- [ ] **Step 6: Run focused and legacy verification**

Run: `node --test test/yadam/script-validators-structured.test.mjs && node scripts/test_yadam_script_validators.mjs`

Expected: structured tests PASS and legacy script prints its existing success lines.

- [ ] **Step 7: Commit Task 1**

```powershell
git add -- scripts/lib/yadam/script-validators.mjs schemas/yadam/qa-report.schema.json config/profiles/yadam.json scripts/lib/yadam/script-service.mjs test/yadam/script-validators-structured.test.mjs
git commit -m "feat: localize script QA violations"
```

### Task 2: Single Ollama model lock, re-lock workflow, and kill switch

**Files:**
- Create: `config/model-locks/ollama-gemma4-12b.json`
- Modify: `config/model-locks/yadam-sdxl-ipadapter-v1.json`
- Modify: `scripts/lib/yadam/images/model-lock.mjs`
- Modify: `scripts/lib/yadam/images/ollama-vision-critic.mjs`
- Modify: `scripts/lib/yadam/images/ollama-prompt-author.mjs`
- Create: `scripts/update-ollama-model-lock.mjs`
- Modify: `config/host.local.example.json`
- Modify: `config/host.local.json`
- Test: `test/yadam/ollama-model-lock.test.mjs`

**Interfaces:**
- Produces: `loadOllamaModelLock(workspaceRoot)` and `verifyOllamaModelInfo(lock, showResponse)`.
- Host kill switch: `hostConfig.llm.ollamaTextEnabled`.
- Re-lock requires both the currently locked digest and explicitly accepted new digest.

- [ ] **Step 1: Write failing SSOT and kill-switch tests**

```js
test("text and vision consumers read the same locked model", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  assert.equal(lock.model, "gemma4:12b");
  assert.equal(lock.digest, "4eb23ef187e2c5462566d6a1d3bbbc2f1346d0b4327cbb66d58fffbcc9b2b05c");
  assert.equal(lock.quantization, "Q4_K_M");
});

test("re-lock rejects an unconfirmed digest change", async () => {
  await assert.rejects(
    updateOllamaLock({ expectedCurrentDigest: LOCK.digest, acceptedNewDigest: "f".repeat(64), observedDigest: "e".repeat(64) }),
    error => error.code === "ollama_relock_confirmation_mismatch"
  );
});
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `node --test test/yadam/ollama-model-lock.test.mjs`

Expected: FAIL because the standalone lock loader and re-lock function do not exist.

- [ ] **Step 3: Create the standalone SSOT**

```json
{
  "schemaVersion": "1.0.0",
  "model": "gemma4:12b",
  "digest": "4eb23ef187e2c5462566d6a1d3bbbc2f1346d0b4327cbb66d58fffbcc9b2b05c",
  "sizeBytes": 7556508396,
  "quantization": "Q4_K_M",
  "capabilities": ["completion", "vision", "audio", "tools", "thinking"]
}
```

Replace the embedded `ollamaVision` object in `yadam-sdxl-ipadapter-v1.json` with:

```json
"ollamaModelLock": "config/model-locks/ollama-gemma4-12b.json"
```

- [ ] **Step 4: Remove model-name literals from consumers**

Both image Ollama modules receive the validated lock object. They reject a caller-supplied model that differs from `lock.model`; they do not contain `"gemma4:12b"` literals.

- [ ] **Step 5: Implement a confirmation-gated re-lock CLI**

Command contract:

```powershell
$inspection = node scripts/update-ollama-model-lock.mjs --model gemma4:12b --inspect | ConvertFrom-Json
node scripts/update-ollama-model-lock.mjs --model gemma4:12b --expected-current 4eb23ef187e2c5462566d6a1d3bbbc2f1346d0b4327cbb66d58fffbcc9b2b05c --accept-new $inspection.digest
```

The command reads `/api/tags` and `/api/show`, verifies model name, digest, size, quantization and capabilities, writes through `writeCanonicalJson`, and prints the old/new canonical hashes. A missing or mismatched confirmation exits nonzero without writing.

- [ ] **Step 6: Add and test the kill switch**

Set `llm.ollamaTextEnabled: false` in `host.local.example.json` and the current `host.local.json`. A later rollout task changes only the local host value after canary gates pass. Route tests must prove `false` yields `approval` for warnings and `codex` for critical semantic failures.

- [ ] **Step 7: Run Task 2 verification**

Run: `node --test test/yadam/ollama-model-lock.test.mjs test/yadam/image-config.test.mjs`

Expected: all tests PASS with one shared lock source.

- [ ] **Step 8: Commit Task 2**

```powershell
git add -- config/model-locks/ollama-gemma4-12b.json config/model-locks/yadam-sdxl-ipadapter-v1.json scripts/lib/yadam/images/model-lock.mjs scripts/lib/yadam/images/ollama-vision-critic.mjs scripts/lib/yadam/images/ollama-prompt-author.mjs scripts/update-ollama-model-lock.mjs config/host.local.example.json test/yadam/ollama-model-lock.test.mjs test/yadam/image-config.test.mjs
git commit -m "feat: lock ollama model from one source"
```

Do not commit `config/host.local.json`; it is machine-local.

### Task 3: Ollama text engine with structured output and shared GPU lease

**Files:**
- Create: `scripts/lib/providers/ollama-text.mjs`
- Modify: `scripts/lib/providers/llm-engines.mjs`
- Modify: `scripts/lib/pipeline/preflight-suite.mjs`
- Modify: `scripts/lib/yadam/images/ollama-vision-critic.mjs`
- Modify: `scripts/lib/yadam/images/ollama-prompt-author.mjs`
- Test: `test/yadam/ollama-text.test.mjs`
- Test: `test/yadam/resource-lock.test.mjs`

**Interfaces:**
- Produces: `createOllamaTextEngine({ baseUrl, lock, fetchImpl, gpuLockPath, workspaceRoot })`.
- Produces: `engine.generateJson({ jobId, stageId, targetId, system, user, schema, signal })`.
- Successful result includes `{ value, model, modelDigest, responseHash, inputTokens, outputTokens, durations }`.

- [ ] **Step 1: Write failing HTTP, structure, and lease tests**

```js
test("ollama text sends deterministic structured request", async () => {
  const engine = createOllamaTextEngine(FIXTURE);
  const result = await engine.generateJson({
    jobId: "job-1", stageId: "local-style-repair", targetId: "ep01-s001",
    system: "Return replacements only", user: "{}", schema: REPAIR_SCHEMA
  });
  assert.equal(captured.body.stream, false);
  assert.deepEqual(captured.body.format, REPAIR_SCHEMA);
  assert.deepEqual(captured.body.options, { temperature: 0, seed: 1701 });
  assert.equal(captured.body.keep_alive, 0);
  assert.equal(result.modelDigest, LOCK.digest);
  assert.equal(result.inputTokens, 11);
  assert.equal(result.outputTokens, 7);
});
```

Also test non-loopback rejection, digest mismatch, timeout, malformed JSON, cancellation, and two contenders receiving `resource_locked` from the existing lease.

- [ ] **Step 2: Run focused tests and confirm RED**

Run: `node --test test/yadam/ollama-text.test.mjs test/yadam/resource-lock.test.mjs`

Expected: Ollama text tests FAIL because the provider is missing; existing lock tests remain PASS.

- [ ] **Step 3: Implement HTTP discovery in the existing engine registry**

Add `ollama-local` to `ENGINE_IDS` and aliases. `discoverLlmEngines` performs loopback `/api/tags` and `/api/show` checks and returns `{ id, installed, endpoint, model, digest, kind: "http" }`. Update `pickEngine` to accept `engine.executable || engine.endpoint` without changing CLI behavior.

- [ ] **Step 4: Implement structured generation and usage capture**

POST `/api/chat` with JSON schema, temperature 0, seed 1701, stream false and keep_alive 0. Capture `prompt_eval_count` as `inputTokens`, `eval_count` as `outputTokens`, and official duration fields. Parse once and validate with AJV; malformed output is returned as a classified failure and never causes an Ollama retry.

- [ ] **Step 5: Serialize all local GPU consumers**

Wrap text, prompt-author and vision-critic calls with `withResourceLock({ workspaceRoot, lockPath: hostConfig.gpuLockPath, resource: "gpu", ownerJobId, ownerStage, signal })`. Each Ollama request uses `keep_alive: 0`; the existing critic `unload()` remains a best-effort cleanup path after cancellation or an HTTP failure.

- [ ] **Step 6: Run Task 3 verification**

Run: `node --test test/yadam/ollama-text.test.mjs test/yadam/resource-lock.test.mjs test/yadam/preflight-suite.test.mjs`

Expected: all focused tests PASS; only one GPU consumer may hold the lease.

- [ ] **Step 7: Commit Task 3**

```powershell
git add -- scripts/lib/providers/ollama-text.mjs scripts/lib/providers/llm-engines.mjs scripts/lib/pipeline/preflight-suite.mjs scripts/lib/yadam/images/ollama-vision-critic.mjs scripts/lib/yadam/images/ollama-prompt-author.mjs test/yadam/ollama-text.test.mjs test/yadam/resource-lock.test.mjs test/yadam/preflight-suite.test.mjs
git commit -m "feat: add locked ollama text engine"
```

### Task 4: One route owner, bounded budgets, and target-aware metrics

**Files:**
- Create: `scripts/lib/pipeline/llm-route-policy.mjs`
- Modify: `scripts/lib/pipeline/llm-policy.mjs`
- Modify: `scripts/lib/pipeline/llm-stage-runner.mjs`
- Modify: `scripts/lib/pipeline/llm-metrics.mjs`
- Test: `test/yadam/llm-route-policy.test.mjs`
- Test: `test/yadam/llm-metrics.test.mjs`

**Interfaces:**
- Produces: `classifyRepairRoute({ violation, profile, ollamaEnabled, ollamaAvailable })`.
- Route result: `{ route, targetId, budget, fallback, reason }`.
- `budget` is `{ ollamaAttempts, codexAttempts }` and is the only total-call authority.
- Existing `resolveStagePolicy` selects Codex effort after `route === "codex"`; it does not add attempts.

- [ ] **Step 1: Write failing route-matrix tests**

```js
test("warning routes never auto-fallback to codex", () => {
  assert.deepEqual(route(ENDING_WARNING, { enabled: true, available: true }).budget, { ollamaAttempts: 1, codexAttempts: 0 });
  assert.equal(route(ENDING_WARNING, { enabled: false, available: true }).route, "approval");
  assert.equal(route(ENDING_WARNING, { enabled: true, available: false }).route, "approval");
});

test("critical semantic failures bypass ollama and cap codex at two", () => {
  const result = route(CAUSALITY_FAILURE, { enabled: true, available: true });
  assert.equal(result.route, "codex");
  assert.deepEqual(result.budget, { ollamaAttempts: 0, codexAttempts: 2 });
});
```

- [ ] **Step 2: Run route tests and confirm RED**

Run: `node --test test/yadam/llm-route-policy.test.mjs`

Expected: FAIL because the route module is missing.

- [ ] **Step 3: Implement checkId-based route selection**

Use `profile.scriptQa.ruleRoutes[violation.checkId]`; do not hardcode Yadam prose rules in the route module. `severity === "critical"` overrides an Ollama mapping and selects Codex. Scope or identity failures select `needs_review` and never fallback.

- [ ] **Step 4: Make metrics target-aware**

Extend metric rows with `targetId`, `route`, `modelDigest`, `promotionOutcome`, and `rejectedBy`. Change duplicate identity from `(jobId, stageId, attempt)` to `(jobId, stageId, targetId, attempt)`. Ollama usage uses `tokenCountSource: "ollama"`; Codex remains `null` when unavailable.

- [ ] **Step 5: Prove tier policy cannot multiply route budgets**

Add a test where route budget allows two Codex attempts and `resolveAttemptSettings` returns exactly medium then high. Attempt 3 must throw `llm_policy_attempt_exhausted`; no layer may create an additional retry.

- [ ] **Step 6: Run Task 4 verification**

Run: `node --test test/yadam/llm-route-policy.test.mjs test/yadam/llm-policy.test.mjs test/yadam/llm-escalation.test.mjs test/yadam/llm-metrics.test.mjs`

Expected: route matrix, effort sequence and target-aware duplicate tests PASS.

- [ ] **Step 7: Commit Task 4**

```powershell
git add -- scripts/lib/pipeline/llm-route-policy.mjs scripts/lib/pipeline/llm-policy.mjs scripts/lib/pipeline/llm-stage-runner.mjs scripts/lib/pipeline/llm-metrics.mjs test/yadam/llm-route-policy.test.mjs test/yadam/llm-policy.test.mjs test/yadam/llm-escalation.test.mjs test/yadam/llm-metrics.test.mjs
git commit -m "feat: route bounded repairs without retry overlap"
```

### Task 5: Pre-registration bounded local repair and fail-closed promotion

**Files:**
- Create: `scripts/lib/yadam/bounded-repair.mjs`
- Create: `scripts/lib/yadam/repair-validator.mjs`
- Create: `prompts/yadam/local-style-repair.md`
- Create: `schemas/yadam/local-style-repair.schema.json`
- Modify: `scripts/lib/yadam/segment-drafter.mjs`
- Modify: `scripts/lib/yadam/script-service.mjs`
- Test: `test/yadam/bounded-repair.test.mjs`
- Test: `test/yadam/local-style-repair.test.mjs`

**Interfaces:**
- Produces: `buildRepairEnvelope({ segment, violations, invariants })`.
- Ollama output: `{ schemaVersion, targetId, inputHash, replacements[] }`.
- Replacement: `{ sceneId, sentenceIndex, originalHash, replacement }`.
- Produces: `validateRepairCandidate({ original, candidate, envelope, beforeQa, afterQa })`.

- [ ] **Step 1: Write failing minimal-scope tests**

```js
test("repair envelope includes only failed and adjacent sentences", () => {
  const envelope = buildRepairEnvelope({ segment: FIXTURE_SEGMENT, violations: [ENDING_AT_2], invariants: FIXTURE_INVARIANTS });
  assert.deepEqual(envelope.sentences.map(row => row.sentenceIndex), [1, 2, 3]);
  assert.deepEqual(envelope.allowedReplacements, [{ sceneId: "ep01-s001", sentenceIndex: 2 }]);
  assert.equal(JSON.stringify(envelope).includes(FIXTURE_SEGMENT.scenes[1].text), false);
});

test("validator rejects scope and identity changes", () => {
  const result = validateRepairCandidate({ original: ORIGINAL, candidate: OUT_OF_SCOPE, envelope: ENVELOPE, beforeQa: BEFORE, afterQa: AFTER });
  assert.equal(result.pass, false);
  assert.equal(result.failureClass, "scope_violation");
});
```

- [ ] **Step 2: Run bounded repair tests and confirm RED**

Run: `node --test test/yadam/bounded-repair.test.mjs test/yadam/local-style-repair.test.mjs`

Expected: FAIL because envelope and validator modules do not exist.

- [ ] **Step 3: Implement a replacement-only schema and prompt**

The prompt forbids new characters, dialogue, events, facts, scene IDs and sentence indexes. It receives only the failed sentence, immediate neighbors, immutable names/facts, check IDs and requested style change. The output schema is closed with `additionalProperties: false` at every object level.

- [ ] **Step 4: Implement validation semantics**

Require exact target/input hash, allowed replacement coordinates, exact original hashes, unchanged immutable names/facts, no new critical violations, no new violations outside target check IDs, and a strict decrease in target violation count. Unchanged unrelated warnings are allowed. A rejection returns the untouched original plus `rejectedBy: [checkId...]`.

- [ ] **Step 5: Insert repair before segment registration**

In `draftNextSegment`, run structured QA on the in-memory payload after hard gates and before `writeCanonicalJson`/`registerSegmentResult`. Apply at most one Ollama repair per target, validate, then write the accepted payload once. `finalizeScriptPackage` remains a verification gate and never mutates text.

- [ ] **Step 6: Enforce approval boundary**

If `approvals/current-approval-2.json` exists, bounded text repair throws `repair_after_approval_forbidden`. Test that no script, sourceHash, TTS hash or approval dependency is modified.

- [ ] **Step 7: Run Task 5 verification**

Run: `node --test test/yadam/bounded-repair.test.mjs test/yadam/local-style-repair.test.mjs test/yadam/segment-context-card.test.mjs test/yadam/e2e-mock.test.mjs`

Expected: local repairs reduce only target warnings; rejected candidates leave byte-identical originals.

- [ ] **Step 8: Commit Task 5**

```powershell
git add -- scripts/lib/yadam/bounded-repair.mjs scripts/lib/yadam/repair-validator.mjs prompts/yadam/local-style-repair.md schemas/yadam/local-style-repair.schema.json scripts/lib/yadam/segment-drafter.mjs scripts/lib/yadam/script-service.mjs test/yadam/bounded-repair.test.mjs test/yadam/local-style-repair.test.mjs
git commit -m "feat: repair script warnings locally before registration"
```

### Task 6: Atomic LLM checkpoints and validated resume

**Files:**
- Create: `scripts/lib/pipeline/llm-checkpoint.mjs`
- Modify: `scripts/lib/pipeline/llm-stage-runner.mjs`
- Modify: `scripts/lib/providers/ollama-text.mjs`
- Modify: `scripts/lib/pipeline/llm-cache.mjs`
- Test: `test/yadam/llm-checkpoint.test.mjs`

**Interfaces:**
- Produces: `writeLlmCheckpoint(jobDir, checkpoint)`.
- Produces: `loadValidatedCheckpoint({ jobDir, stageId, targetId, executionKey, validateSchema, validateQuality })`.
- Checkpoint identity includes route, model digest, prompt hash, schema hash and runner version.

- [ ] **Step 1: Write failing interrupted-parent recovery test**

```js
test("resume promotes a completed validated checkpoint without rerunning the model", async () => {
  await writeFixtureCheckpoint(jobDir, VALID_RESULT);
  let modelCalls = 0;
  const result = await resumeStage({ jobDir, runModel: async () => { modelCalls += 1; } });
  assert.equal(modelCalls, 0);
  assert.deepEqual(result.payload, VALID_RESULT.payload);
});
```

Also test stale prompt/schema/digest, schema failure and quality failure as cache misses.

- [ ] **Step 2: Run checkpoint tests and confirm RED**

Run: `node --test test/yadam/llm-checkpoint.test.mjs`

Expected: FAIL because checkpoint APIs do not exist.

- [ ] **Step 3: Write checkpoint before parent-visible success**

After parsing a model response, atomically write ``logs/llm-checkpoints/${stageId}/${targetId}/${executionKey}.json`` and fsync it before returning to the orchestrator. Store payload hash and validation evidence, not secrets or full environment data.

- [ ] **Step 4: Revalidate before reuse or promotion**

Use current schema and quality functions exactly like `llm-cache.mjs`. A checkpoint never bypasses validation. Stale or rejected checkpoints remain diagnostic evidence and are not deleted automatically.

- [ ] **Step 5: Run Task 6 verification**

Run: `node --test test/yadam/llm-checkpoint.test.mjs test/yadam/llm-cache.test.mjs test/yadam/codex-runner.test.mjs`

Expected: interrupted-parent fixture performs zero new model calls and stale evidence fails closed.

- [ ] **Step 6: Commit Task 6**

```powershell
git add -- scripts/lib/pipeline/llm-checkpoint.mjs scripts/lib/pipeline/llm-stage-runner.mjs scripts/lib/providers/ollama-text.mjs scripts/lib/pipeline/llm-cache.mjs test/yadam/llm-checkpoint.test.mjs test/yadam/llm-cache.test.mjs test/yadam/codex-runner.test.mjs
git commit -m "feat: resume validated llm checkpoints"
```

### Task 7: Rule acceptance metrics, canary, and guarded rollout

**Files:**
- Modify: `scripts/yadam-llm-benchmark.mjs`
- Modify: `scripts/yadam-llm-status.mjs`
- Modify: `docs/yadam-operator-runbook.md`
- Modify: `config/host.local.json`
- Test: `test/yadam/llm-benchmark.test.mjs`
- Test: `test/yadam/ollama-local-rollout.test.mjs`

**Interfaces:**
- Benchmark groups attempts by `checkId` and reports eligible, accepted, rejected, `rejectedBy`, scope violations, critical violations and external Codex calls.
- Rollout decision returns `{ pass, gates, disabledRuleIds }`.

- [ ] **Step 1: Write failing rollout-gate tests**

```js
test("a local rule needs twenty eligible cases and thirty percent acceptance", () => {
  const decision = evaluateLocalRule({ checkId: "ending_repeat", eligible: 20, accepted: 6, scopeViolations: 0, criticalViolations: 0 });
  assert.equal(decision.pass, true);
});

test("any scope or critical violation blocks rollout", () => {
  assert.equal(evaluateLocalRule({ checkId: "ending_repeat", eligible: 40, accepted: 30, scopeViolations: 1, criticalViolations: 0 }).pass, false);
});
```

- [ ] **Step 2: Run rollout tests and confirm RED**

Run: `node --test test/yadam/llm-benchmark.test.mjs test/yadam/ollama-local-rollout.test.mjs`

Expected: FAIL because local rule evaluation is missing.

- [ ] **Step 3: Build a reproducible fixture schedule**

Use at least 20 eligible cases for each Ollama rule from deterministic text fixtures. Run the three live story canaries with fixed seeds `1701`, `1702`, `1703`. Three live stories are smoke coverage, not statistical proof; per-rule fixture counts own the acceptance threshold.

- [ ] **Step 4: Enforce exact rollout gates**

Each enabled Ollama rule requires `eligible >= 20`, `accepted / eligible >= 0.30`, zero scope violations, zero identity violations and zero critical regressions. Rules below the acceptance threshold are disabled individually, not by disabling the whole local engine. Candidate external Codex calls and input characters must not exceed the Codex-repair baseline.

- [ ] **Step 5: Verify no expensive downstream work**

The canary stops at `thumbnail_copy_selection`. Assert no approval-2 bundle, production image manifest, TTS manifest or CapCut handoff exists.

- [ ] **Step 6: Enable the local kill switch only after gates pass**

Change machine-local `config/host.local.json` to `llm.ollamaTextEnabled: true` only after the benchmark report passes. Keep `config/host.local.example.json` false so a new host starts fail-closed.

- [ ] **Step 7: Run full verification and classify existing failures**

Run:

```powershell
node --test test/yadam/llm-*.test.mjs test/yadam/ollama-*.test.mjs test/yadam/bounded-repair.test.mjs test/yadam/local-style-repair.test.mjs test/yadam/script-validators-structured.test.mjs
npm.cmd run test:yadam:node
```

Expected: all new focused tests PASS. The whole suite must have no failure absent from the pre-change failure inventory; FFmpeg sandbox `EPERM` and pre-existing fixture failures are reported separately.

- [ ] **Step 8: Commit tracked rollout artifacts**

```powershell
git add -- scripts/yadam-llm-benchmark.mjs scripts/yadam-llm-status.mjs docs/yadam-operator-runbook.md test/yadam/llm-benchmark.test.mjs test/yadam/ollama-local-rollout.test.mjs
git commit -m "docs: roll out measured ollama local-first routing"
```

Do not commit `config/host.local.json`.

## Final acceptance checklist

- [ ] QA violations contain stable `checkId`, segment, scene and sentence location where applicable.
- [ ] Local text repair happens before segment artifact registration and before approval-2.
- [ ] `gemma4:12b` identity is read from one model-lock file by text and vision consumers.
- [ ] Re-lock requires explicit old and new digest confirmation.
- [ ] Host kill switch defaults off in the example configuration.
- [ ] All local GPU consumers use the existing workspace GPU lease and unload after the call.
- [ ] Ollama requests use schema, temperature 0, seed 1701, stream false and keep_alive 0.
- [ ] Route policy owns total call budgets; tier policy only selects Codex effort.
- [ ] Warning repair never auto-falls back to Codex.
- [ ] Critical semantic repair never routes through Ollama.
- [ ] Candidate promotion requires scope, identity, invariant and QA-delta validation.
- [ ] Unrelated existing warnings may remain; new critical and new non-target warnings are forbidden.
- [ ] Completed validated checkpoints prevent repeat model calls after parent interruption.
- [ ] Rule-level acceptance metrics and rejection reasons are reported.
- [ ] No full-script automatic regeneration occurs.
- [ ] No image, TTS or CapCut work occurs in script-only canaries.

## Deferred items

The following review suggestions are valid portability improvements but are excluded because they do not reduce tokens or enable safe Ollama repair in the current Yadam pipeline:

- common/style/stage three-layer prompt packs
- removal of every hardcoded `prompts/yadam` path
- new Bible profile prompt and QA behavior
- branding title suffix and corpus keyword generalization
- profile-neutral runtime stage namespaces

They should be planned separately when a second script profile is actively implemented.
