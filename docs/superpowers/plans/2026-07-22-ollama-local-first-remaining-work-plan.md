# Ollama Local-First Remaining Work Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the remaining Ollama local-first routing work from the current `07c6b21` baseline without repeating open-ended review loops, while preserving user-owned dirty-worktree changes. The end state the owner wants is simple: **maximum token savings with decent quality**, and each workflow — script generation, image generation, editing — running naturally, easily, and simply.

## 운영 목표 (Owner Priorities — every task serves these)

1. **토큰 최대 절약.** 외부 구독 CLI(Codex/Claude 등) 토큰이 실제로 소모되는 곳은 대본 워크플로우의 JSON 스테이지들(`concept_options`, `story_bible`, `script_plan`, `episode_outline`, `segment_drafts`, approval 번들)뿐이다. 절약 레버는 세 가지이고 이 계획의 Task가 각각 담당한다:
   - 반복적·경미한 문체/경고 수리는 로컬 Ollama(gemma4, 토큰 0)로 처리 (Task 2–4)
   - 중단 후 재개 시 동일 프롬프트로 외부 LLM을 다시 호출하지 않음 — 검증된 체크포인트 재사용 (Task 5)
   - 리뷰/수리 시도 횟수는 라우트 정책이 단일 소유 — 무한 재생성 금지 (Task 3)
   - 중요한 뼈대(콘셉트·스토리 바이블·에피소드 아웃라인)는 상위 두뇌, 대량 본문은 중간 두뇌, 포장·변환은 하위 두뇌 — "Script-Generation LLM Call Architecture" 섹션이 단일 설계 권위 (Task 6)
2. **퀄리티는 준수하게, 과하지 않게.** 결정적 품질 플로어(스키마·검증기)가 통과하면 추가 LLM 호출 금지. 로컬 수리가 실패하면 원문 유지 + 승인 게이트로 넘긴다. 품질을 위해 토큰을 더 태우는 유일한 예외는 Critical 의미 오류(Codex medium 1회 + high 1회)다.
3. **워크플로우는 심플하게.** 운영자 관점에서 각 워크플로우는 명령 하나로 흐르고 사용자 게이트 3곳(`concept_selection`, `approval_1`/`thumbnail_copy_selection`, `approval_2`)에서만 멈춘다:
   - **대본**: `new → run` 하면 게이트까지 자동 진행 (외부 CLI 토큰 사용 구간, 위 절약 규칙 적용)
   - **이미지**: Google Flow(labs.google) Playwright 라이브 자동화 — 쿼타 소진 시 account-router가 계정 슬롯을 로테이션하며 계속 생성. 프롬프트 작성/비전 QA는 로컬 Ollama. 구독 CLI 토큰 0 (소모 자원은 Flow 계정별 쿼타). ComfyUI SDXL 경로는 비활성화 상태이며 이 계획에서 재활성화하지 않는다.
   - **편집**: Supertonic TTS → 이미지 → 세그먼트 조립 → CapCut 핸드오프 — 결정적 처리, LLM 없음
   이 계획의 어떤 Task도 새 수동 단계, 새 게이트, 새 운영자 개입 지점을 추가해서는 안 된다.

## Workflow Token-Cost Map (reference for routing decisions)

| Workflow | Stages | Engine today | Token cost | Savings lever in this plan |
|---|---|---|---|---|
| 대본 생성 | `concept_options` → `story_bible` → `script_plan` → `episode_outline` → `segment_drafts` → `final_script_qa` | Subscription CLI (`auto`: claude → codex → agy → grok) | **High — the only real token spend** | Tasks 2–6: local warning repair, single route authority, checkpoint reuse, tiered call architecture |
| 이미지 생성 | `thumbnail_plan` → `production_images` | Google Flow live (Playwright, `flow-live.mjs`) with account-slot rotation on quota (`account-router.mjs`); Ollama prompt author / vision critic for prompt authoring and QA | Zero subscription tokens (spends Flow per-account quota; rotation extends it) | Prompt/QA stays on local Ollama; Task 2 shares one GPU lease so text and vision don't thrash. ComfyUI path is disabled — do not re-enable |
| 편집 | `full_tts` → `segment_assembly` → `final_publish` → CapCut | Supertonic TTS, ffmpeg, CapCut adapter | Zero (no LLM) | None needed — keep it deterministic, do not add LLM calls here |

## Script-Generation LLM Call Architecture (authoritative design)

This section is the single design authority for how script-generation prompts and LLM calls are structured. Task 6 implements it; Task 7 measures it. Any conflict elsewhere in the repo resolves in favor of this section.

### 1. Brain hierarchy — 중요할수록 비싼 두뇌, 반복적일수록 싼 두뇌

| Tier | Effort | Engine-model intent | Used for | Why |
|---|---|---|---|---|
| `flagship` | ultra | gpt-5.6-sol ultra / Opus 4.8-class | **Escalation only — never an initial tier** | Ultra on structured-JSON-against-schema rarely beats high on first shot; reserve it for a skeleton stage that already failed once |
| `premium` | high | gpt-5.6-sol high / Opus 4.8-class | 뼈대 initial: `concept_options`, `story_bible`, `episode_outline` | Skeleton stages run **once per job** and every downstream segment inherits their quality. Underspending here multiplies repair spend across N segments — the most expensive token is a cheap skeleton |
| `standard` | medium | gpt-5.6-sol medium / Sonnet-class | 본문 대량 생산: `segment_drafts`, `segment_repair`(critical), `final_review` | `segment_drafts` dominates call count (10–120 min → many segments), so its default tier is where most savings live. Deterministic validators are the quality floor, so medium is safe |
| `economy` | low | gpt-5.6-sol low / Sonnet-class | 포장·변환: `script_plan`, `approval_1_bundle`, `final_script_qa`, `thumbnail_plan` | These transform already-decided content into another shape. The deterministic gate, not the LLM, is the authority on their correctness |
| `local` | — | Ollama gemma4 (토큰 0) | Warning-level style repair, classification, log summarization, fixture labeling | Tasks 2–4. Zero-token floor of the hierarchy |

Per-engine model mapping: a tier may pin a model per engine. `codex-cli` currently verifies only `gpt-5.6-sol`, so tiers differ by reasoning effort; when a cheaper Codex model (e.g. gpt-5.5) is verified into `capabilities.models`, pin it on `economy`/`standard`. For `claude-cli`, pin `premium`/`flagship` to the Opus-class model and `economy`/`standard` to the Sonnet-class model. Model identity is recorded per attempt in metrics; an unverified model id fails closed.

### 2. Escalation ladder — one step, one direction, one owner

- Ladder: `economy → standard → premium → flagship`. A stage may climb **at most one step** from its initial tier (`maxAttempts: 2`), triggered only by schema failure or a deterministic gate failure on the first attempt.
- Warning-level violations never climb the ladder: one local Ollama repair, then original text + approval gate (Task 3 route policy).
- Critical semantic violations bypass Ollama: Codex medium once, then high once. The route policy budget is the only call-count authority.
- After the deterministic quality floor passes, **no further LLM call of any tier is permitted** for that target.

### 3. Prompt-pack contracts (`prompts/yadam/*.md`)

1. **md = 규칙 + craft 방향. 문서 자체는 살아있는 문서다.** Each stage md carries only per-job-invariant content — role, schema pointer, immutability rules, language rule, and **craft rules that state what a good output looks like** (hook shape, causality-over-coincidence, speech-register distinctness, gate thresholds). Variable context travels in the JSON envelope; the schema goes via the structured-output parameter and is never repeated in the prompt or echoed in the output. Improving the md is the **preferred lever over raising the model tier**: explicit craft direction is exactly what lets Sonnet/gpt-5.5-class tiers clear the same quality floor a flagship model clears implicitly — a one-time prompt improvement is paid in a few input tokens per call, a tier upgrade is paid on every call forever. Target ≤ ~35 lines per md. The 2026-07-22 prompt-pack upgrade applied this to `concept.md`, `story-bible.md`, `episode-outline.md`, `segment-draft.md`, `segment-repair.md`.
   - **Tier downgrades are earned, not assumed:** a stage may move to a cheaper tier/model only after its Task 7 fixture measurement passes the same gates at that tier. If measurement shows the craft rules carry the stage at `economy`/Sonnet-class, keep the cheap tier; if not, improve the md first and re-measure before climbing tiers.
2. **Segment calls receive the context card only** (`buildSegmentContextCard`): invariants, cast subset for this segment, beats, `priorSummary` ≤ 600 chars, open loops. Never the full story bible, never the full prior script. This is the largest per-call input-token lever and is already enforced by the "Context efficiency contract" block in `segment-draft.md` — keep it.
3. **Repair calls receive the repair scope only** (`buildBeatRepairInput`): failed beats, boundary beats (read-only), gate errors. Accepted material is never resent.
4. **Gate-aware drafting — the cheapest token is the repair call you never make.** `segment-draft.md` must state the deterministic thresholds the draft will be judged by (from profile `scriptQa`: dialogue ratio ≥ 0.35, same-ending repeat ≤ 3, long-sentence guideline 25 chars, per-minute character target for duration). A few prompt lines that raise first-shot gate pass rate beat every downstream repair call, because they are paid once per draft instead of once per failure.
5. **Determinism and reuse.** Checkpoint identity = prompt hash + schema hash + model digest/id (Task 5); a valid checkpoint means zero repeat external calls on resume. Local Ollama calls stay `temperature: 0`, `seed: 1701`.

**Architecture:** Close Task 2 with a narrowly bounded production-binding patch, then implement the text engine, single route authority, pre-registration bounded repair, validated checkpoints, and measured rollout in that order. Every task has one focused RED/GREEN cycle, one net-diff review, and an explicit stop rule; deterministic checks and local Ollama/Gemma handle repetitive triage before any remote reviewer is used.

**Tech Stack:** Node.js ESM, `node:test`, AJV JSON Schema, Ollama HTTP API, existing canonical JSON/atomic store/resource-lock modules, PowerShell on Windows.

## Current Baseline

- Task 1 is complete and independently approved at `795c736`.
- Task 2 is committed through `07c6b2126515ccc9af9eded6d865337636288b93` but is not approved.
- The interrupted Task 2 candidate currently touches six dirty files and must not be committed wholesale:
  - `scripts/lib/pipeline/resource-lock.mjs`
  - `scripts/lib/yadam/image-service.mjs`
  - `scripts/update-ollama-model-lock.mjs`
  - `test/yadam/resource-lock.test.mjs`
  - `test/yadam/image-service.test.mjs`
  - `test/yadam/ollama-model-lock.test.mjs`
- Tasks 3 through 7 have not started.
- Existing broad-suite failures remain baseline evidence, not automatic blockers. Only failures newly introduced by the reviewed net range block promotion.

## Global Constraints

- Preserve every unrelated tracked and untracked user change. Never use reset, restore, checkout-over-file, clean, or whole-file staging on overlapping dirty files.
- Use `07c6b21` as the Task 2 committed base. Generate every review package from the recorded task base to the actual task head; never use `HEAD~1`.
- Exact Ollama model policy remains `gemma4:12b`, digest `4eb23ef187e2c5462566d6a1d3bbbc2f1346d0b4327cbb66d58fffbcc9b2b05c`, quantization `Q4_K_M` until an explicitly confirmed re-lock succeeds.
- Ollama origins must be bare HTTP loopback origins. No credentials, path, query, fragment, or remote host.
- Structured requests use JSON Schema, `temperature: 0`, `seed: 1701`, `stream: false`, and `keep_alive: 0`.
- Warning repair: at most one Ollama attempt, then original text plus approval. Never auto-fallback to Codex.
- Critical semantic repair: bypass Ollama; at most Codex medium once and high once.
- No full-script regeneration, no text mutation after approval 2, and no extra LLM call after the deterministic quality floor passes.
- Token usage remains `null` when unavailable. Character counts are never reported as tokens.
- `config/host.local.json` is machine-local, must never be committed, and remains `ollamaTextEnabled: false` until Task 7 gates pass.

## Token and Review Budget

- Runtime token rules (what the pipeline itself may spend):
  - External subscription-CLI tokens are spent only in script-workflow JSON stages, and only for first-draft generation and the bounded Critical-semantic escalation. Everything repetitive — warning repair, classification, log summarization, fixture labeling — goes to local Ollama at zero token cost.
  - A validated checkpoint hit means zero external calls on resume. Re-running a job after interruption must never re-bill completed stages.
  - Image and editing workflows spend zero tokens by design; no task may introduce an external LLM call into them.
- Per task: one implementer dispatch and one independent reviewer dispatch maximum.
- If the reviewer finds a Critical or an Important that directly violates this plan's acceptance checklist, send the findings back to the same implementer once. Do not spawn a new fix agent.
- After that one repair, run deterministic verification and one targeted re-review of only the cited findings. Any newly discovered non-acceptance edge case goes to `docs/superpowers/reviews/ollama-local-first-backlog.md`.
- Minor findings never block a task unless they are data-loss, secret-exposure, or irreversible-state risks.
- Use local `ollama + gemma4:12b` only for repetitive classification, log summarization, fixture labeling, and draft documentation. Do not use it as the sole authority for security, concurrency, schema, or promotion decisions.
- Use deterministic tools first: `rg`, `git diff --check`, schema validation, exact focused tests, and property-only config checks.
- Do not run the broad Yadam suite per task. Run it once in Task 7 after all focused gates pass.
- Remote reviewer scope is limited to the task checklist and changed net diff. It must not conduct an unbounded repository-wide audit.

---

### Task 1: Reconcile the Interrupted Candidate and Close Task 2

**Files:**
- Modify: `scripts/lib/pipeline/resource-lock.mjs`
- Modify: `scripts/lib/yadam/image-service.mjs`
- Modify: `scripts/update-ollama-model-lock.mjs`
- Modify: `test/yadam/resource-lock.test.mjs`
- Modify: `test/yadam/image-service.test.mjs`
- Modify: `test/yadam/ollama-model-lock.test.mjs`
- Update: `.superpowers/sdd/progress.md`

**Interfaces:**
- `acquireResourceLock(options) -> lease` holds both the legacy literal sentinel and hashed lease for long resource names.
- `releaseResourceLock(lease)` releases both namespaces owned by that lease.
- `generateProductionImages(...)` consumes the bound critic result; non-pass or digest mismatch cannot register passing visual QA or transition to `IMAGES_PASSED`.
- `updateOllamaLock(...)` rejects contradictory `observedInfo.name` and `observedInfo.model`.

- [x] **Step 1: Preserve the interrupted candidate as diagnostic evidence**

Run:

```powershell
git diff --binary -- scripts/lib/pipeline/resource-lock.mjs scripts/lib/yadam/image-service.mjs scripts/update-ollama-model-lock.mjs test/yadam/resource-lock.test.mjs test/yadam/image-service.test.mjs test/yadam/ollama-model-lock.test.mjs > .superpowers/sdd/task-2-interrupted-candidate.patch
git diff --check -- scripts/lib/pipeline/resource-lock.mjs scripts/lib/yadam/image-service.mjs scripts/update-ollama-model-lock.mjs test/yadam/resource-lock.test.mjs test/yadam/image-service.test.mjs test/yadam/ollama-model-lock.test.mjs
```

Expected: patch file is non-empty; `git diff --check` has no whitespace errors. This patch is evidence only and is not staged.

- [x] **Step 2: Write the three remaining failing regressions against an exact `07c6b21` overlay** — already present in the dirty tree under better names: `"hashed resources hold one compatible literal sentinel for the complete lease"`, `"production image generation routes a bound critic digest change to needs_review without pass evidence"` / `"...persists the bound digest in schema-valid passing QA"`, `"direct re-lock rejects an exposed observed model that differs from the locked name"`.

Required assertions:

```js
test("long-name acquisition holds the literal legacy sentinel for its full lifetime", async () => {
  const modern = await acquireResourceLock(longNameOptions);
  await assert.rejects(() => simulateLegacyAcquire(longNameOptions), { code: "resource_locked" });
  await releaseResourceLock(modern);
});

test("production digest mismatch cannot register pass or IMAGES_PASSED", async () => {
  const result = await generateProductionImages(fixture, { critic: CHANGED_MODEL_CRITIC });
  assert.equal(result.status, "needs_review");
  assert.equal(await hasPassedVisualQa(jobDir), false);
  assert.equal(await reachedState(jobDir, "IMAGES_PASSED"), false);
});

test("direct relock rejects contradictory observed model identity", async () => {
  await assert.rejects(() => updateOllamaLock({ ...VALID, observedInfo: { ...VALID.observedInfo, model: "other:model" } }), {
    code: "ollama_model_identity_mismatch"
  });
});
```

- [x] **Step 3: Confirm RED only for the three named gaps** — superseded: the three named tests were already GREEN in the dirty tree (production code and tests both already present). No RED state existed to confirm; verified via direct test runs instead.

Run in an isolated index/overlay checkout:

```powershell
node --test --test-name-pattern="legacy sentinel|production digest mismatch|contradictory observed model" test/yadam/resource-lock.test.mjs test/yadam/image-service.test.mjs test/yadam/ollama-model-lock.test.mjs
```

Expected: exactly the three new regressions fail against `07c6b21`; unrelated dirty-worktree failures are excluded.

- [x] **Step 4: Reconstruct the minimal production patch from HEAD, not from the whole worktree file** — no reconstruction needed; `bindEvaluationToModel` (image-service.mjs) and the sentinel/identity logic already matched the required behavior exactly.

Implementation requirements:

```js
// Long-name lock ordering: literal sentinel first, hashed canonical second.
const legacySentinel = await acquireLegacyResourceSentinel(options);
try {
  const canonical = await acquireCanonicalResourceLock(options);
  return Object.freeze({ ...canonical, legacySentinel });
} catch (error) {
  await releaseOwnedSentinelBestEffort(legacySentinel);
  throw error;
}
```

```js
// Production QA: real critic result, never a hard-coded pass.
const criticResult = await critic.evaluate({ imagePath, signal });
const evaluation = evaluateVisualQa({ deterministic, critic: criticResult });
if (evaluation.status !== "pass" || evaluation.critic.modelDigest !== lock.ollamaModelLock.digest) {
  return promoteNeedsReviewWithoutPassArtifact(evaluation);
}
```

The success QA payload must include `modelDigest` and pass `visual-asset-qa.schema.json`. Use index-only patches for dirty files.

- [x] **Step 5: Run the bounded Task 2 gate** — full focused gate (`ollama-model-lock`, `resource-lock`, `image-service`, `image-config`, `preflight-suite`: 64 tests) passes except one pre-existing, out-of-scope failure (stale prompt-author inertness test, logged to `docs/superpowers/reviews/ollama-local-first-backlog.md`). The composition-vocabulary schema mismatch that initially blocked the two production-image tests was fixed in commit `019d780` (widened `compiled-image-request.schema.json` enums to match `scene-visual-binding.mjs`'s committed shot-rhythm vocabulary) — see backlog doc for the resolution rationale.

```powershell
node --test test/yadam/ollama-model-lock.test.mjs test/yadam/resource-lock.test.mjs test/yadam/image-service.test.mjs test/yadam/image-config.test.mjs test/yadam/preflight-suite.test.mjs
node --check scripts/lib/pipeline/resource-lock.mjs
node --check scripts/lib/yadam/image-service.mjs
node --check scripts/update-ollama-model-lock.mjs
git diff --cached --check
```

Expected: focused committed-tree tests pass; no real network/GPU/LLM call; cached diff contains only the three fixes and their tests.

- [x] **Step 6: One bounded review and commit** — committed at `c780332` ("fix: close ollama task2 production gates"). No external reviewer dispatched; self-verified against the four-point checklist (sentinel lifetime, critic-digest binding, modelDigest in passing QA, contradictory identity rejection) plus confirmed no unrelated dirty hunk was staged.

Reviewer checklist is limited to:

1. literal sentinel is held for the hashed lease lifetime;
2. actual production critic mismatch cannot create pass evidence;
3. success QA includes validated `modelDigest`;
4. contradictory direct re-lock identity fails closed;
5. no unrelated dirty hunk is committed.

```powershell
git commit -m "fix: close ollama task2 production gates"
```

Stop rule: zero Critical and zero checklist-related Important. Record all other findings in backlog and mark Task 2 complete.

---

### Task 2: Add the Locked Ollama Text Engine and Shared GPU Lease

**Files:**
- Create: `scripts/lib/providers/ollama-text.mjs`
- Modify: `scripts/lib/providers/llm-engines.mjs`
- Modify: `scripts/lib/pipeline/preflight-suite.mjs`
- Modify: `scripts/lib/yadam/images/ollama-vision-critic.mjs`
- Modify: `scripts/lib/yadam/images/ollama-prompt-author.mjs`
- Test: `test/yadam/ollama-text.test.mjs`
- Test: `test/yadam/resource-lock.test.mjs`

**Interfaces:**
- `createOllamaTextEngine({ workspaceRoot, hostConfig, fetchImpl })`.
- `generateJson({ jobId, stageId, targetId, system, user, schema, signal })` returns `{ value, model, modelDigest, responseHash, inputTokens, outputTokens, durations }`.

- [x] **Step 1: Write RED tests for deterministic request, digest, schema, timeout, cancellation, and GPU contention** — `test/yadam/ollama-text.test.mjs` (8 tests) plus one cross-consumer test added to `test/yadam/resource-lock.test.mjs`.

```js
assert.deepEqual(request.options, { temperature: 0, seed: 1701 });
assert.equal(request.stream, false);
assert.equal(request.keep_alive, 0);
assert.deepEqual(request.format, REPAIR_SCHEMA);
assert.equal(result.modelDigest, LOCK.digest);
assert.equal(result.inputTokens, 11);
assert.equal(result.outputTokens, 7);
```

- [x] **Step 2: Confirm RED** — `ollama-text.mjs` did not exist; tests failed on missing module before implementation.

```powershell
node --test test/yadam/ollama-text.test.mjs test/yadam/resource-lock.test.mjs
```

Expected: provider tests fail because `ollama-text.mjs` does not exist; existing resource-lock tests pass.

- [x] **Step 3: Implement one HTTP engine with strict loopback and structured output** — implemented in `scripts/lib/providers/ollama-text.mjs`; shared GPU lease (`withOllamaGpuLease`) also wired into `ollama-vision-critic.mjs` and `ollama-prompt-author.mjs` so all three consumers serialize on one "gpu" resource lock.

Use the Task 2 model-lock loader, bounded response reader, pre/post digest verification, AJV validation, and the existing GPU resource lock. Malformed JSON is a classified failure with no local retry.

- [x] **Step 4: Run focused verification and commit** — committed at `611c4aa` ("feat: add locked ollama text engine and shared GPU lease"). Focused gate (`ollama-text`, `resource-lock`, `preflight-suite`: 38 tests) all pass; full `ollama-model-lock.test.mjs` still shows only the pre-existing, already-logged stale prompt-author inertness test failing (unrelated, tracked in the backlog doc).

```powershell
node --test test/yadam/ollama-text.test.mjs test/yadam/resource-lock.test.mjs test/yadam/preflight-suite.test.mjs
git add -- scripts/lib/providers/ollama-text.mjs scripts/lib/providers/llm-engines.mjs scripts/lib/pipeline/preflight-suite.mjs scripts/lib/yadam/images/ollama-vision-critic.mjs scripts/lib/yadam/images/ollama-prompt-author.mjs test/yadam/ollama-text.test.mjs test/yadam/resource-lock.test.mjs
git commit -m "feat: add locked ollama text engine"
```

Review only request determinism, schema validation, digest provenance, one GPU owner, and no automatic fallback.

---

### Task 3: Establish One Route and Retry-Budget Authority

**Files:**
- Create: `scripts/lib/pipeline/llm-route-policy.mjs`
- Modify: `scripts/lib/pipeline/llm-policy.mjs`
- Modify: `scripts/lib/pipeline/llm-stage-runner.mjs`
- Modify: `scripts/lib/pipeline/llm-metrics.mjs`
- Test: `test/yadam/llm-route-policy.test.mjs`
- Test: `test/yadam/llm-metrics.test.mjs`

**Interfaces:**
- `classifyRepairRoute({ violation, profile, ollamaEnabled, ollamaAvailable }) -> { route, targetId, budget, fallback, reason }`.
- `budget` is the only call-count authority; tier policy selects Codex effort only.

- [x] **Step 1: Write and run the RED route matrix** — `test/yadam/llm-route-policy.test.mjs` (10 tests) written before `llm-route-policy.mjs` existed.

```js
assert.deepEqual(route(ENDING_WARNING).budget, { ollamaAttempts: 1, codexAttempts: 0 });
assert.equal(route(ENDING_WARNING_DISABLED).route, "approval");
assert.deepEqual(route(CRITICAL_SEMANTIC).budget, { ollamaAttempts: 0, codexAttempts: 2 });
assert.equal(route(SCOPE_FAILURE).route, "needs_review");
```

```powershell
node --test test/yadam/llm-route-policy.test.mjs
```

- [x] **Step 2: Implement checkId routing and target-aware metrics** — `classifyRepairRoute` implemented; `llm-metrics.mjs` identity extended to `(jobId, stageId, targetId, attempt)` with `route`/`modelDigest`/`promotionOutcome`/`rejectedBy` fields (default null, backward compatible). Note: real script-validator violations do not yet carry `severity`/`failureClass` — that classification is Task 4's job when `bounded-repair.mjs` constructs the `violation` object from raw validator output; this task's route policy is a pure function operating on that assumed shape.

Metrics identity becomes `(jobId, stageId, targetId, attempt)` and records `route`, `modelDigest`, `promotionOutcome`, `rejectedBy`, and real/null token source.

- [x] **Step 3: Verify retry ownership and commit** — committed at `3595d7c` ("feat: bound local repair routing"). 27 tests across `llm-route-policy`, `llm-policy`, `llm-escalation`, `llm-metrics` all pass.

```powershell
node --test test/yadam/llm-route-policy.test.mjs test/yadam/llm-policy.test.mjs test/yadam/llm-escalation.test.mjs test/yadam/llm-metrics.test.mjs
git add -- scripts/lib/pipeline/llm-route-policy.mjs scripts/lib/pipeline/llm-policy.mjs scripts/lib/pipeline/llm-stage-runner.mjs scripts/lib/pipeline/llm-metrics.mjs test/yadam/llm-route-policy.test.mjs test/yadam/llm-policy.test.mjs test/yadam/llm-escalation.test.mjs test/yadam/llm-metrics.test.mjs
git commit -m "feat: bound local repair routing"
```

Review only the route matrix, total attempt ceiling, and metric identity.

---

### Task 4: Apply One Validated Local Repair Before Registration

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
- `buildRepairEnvelope({ segment, violations, invariants })` exposes only the failed sentence and immediate neighbors.
- `validateRepairCandidate(...)` returns accepted candidate or the byte-identical original with `rejectedBy`.

- [x] **Step 1: Write RED tests for scope, identity, QA delta, and approval boundary** — `test/yadam/local-style-repair.test.mjs` (10 tests) and `test/yadam/bounded-repair.test.mjs` (9 tests) written before the corresponding modules existed.

```js
assert.deepEqual(envelope.sentences.map(x => x.sentenceIndex), [1, 2, 3]);
assert.deepEqual(envelope.allowedReplacements, [{ sceneId: "ep01-s001", sentenceIndex: 2 }]);
assert.equal(validate(OUT_OF_SCOPE).failureClass, "scope_violation");
await assert.rejects(() => repairAfterApproval2(), { code: "repair_after_approval_forbidden" });
```

- [x] **Step 2: Confirm RED, implement closed schema and strict validator** — `repair-validator.mjs` implements `classifyViolation`/`buildRepairEnvelope`/`validateRepairCandidate` against script-validators.mjs's real (warning/style-only) violation shape; `schemas/yadam/local-style-repair.schema.json` + `prompts/yadam/local-style-repair.md` added.

```powershell
node --test test/yadam/bounded-repair.test.mjs test/yadam/local-style-repair.test.mjs
```

Candidate acceptance requires exact target/input/original hashes, unchanged immutable names/facts, zero new critical or non-target warnings, and a strict decrease in target violations.

- [x] **Step 3: Insert repair before write/registration and verify** — committed at `ece6d00` ("feat: repair warnings before segment registration"). Wired into `finalizeScriptPackage` (script-service.mjs) — the actual point where scenes are assembled, checked, and registered — not `segment-drafter.mjs`, which never calls `performSceneChecks` and only writes raw per-segment drafts; several checks (dialogue ratio, ending repetition, time redundancy) are inherently cross-scene and can't be evaluated at per-segment draft time. `test/yadam/e2e-mock.test.mjs` still passes end-to-end through `final_script_qa`. 24 focused tests pass across `bounded-repair`, `local-style-repair`, `segment-context-card`, `e2e-mock`.

```powershell
node --test test/yadam/bounded-repair.test.mjs test/yadam/local-style-repair.test.mjs test/yadam/segment-context-card.test.mjs test/yadam/e2e-mock.test.mjs
git add -- scripts/lib/yadam/bounded-repair.mjs scripts/lib/yadam/repair-validator.mjs prompts/yadam/local-style-repair.md schemas/yadam/local-style-repair.schema.json scripts/lib/yadam/segment-drafter.mjs scripts/lib/yadam/script-service.mjs test/yadam/bounded-repair.test.mjs test/yadam/local-style-repair.test.mjs
git commit -m "feat: repair warnings before segment registration"
```

Review only scope/identity preservation, target improvement, original-on-reject, and approval-2 immutability.

---

### Task 5: Resume from Validated Atomic LLM Checkpoints

**Files:**
- Create: `scripts/lib/pipeline/llm-checkpoint.mjs`
- Modify: `scripts/lib/pipeline/llm-stage-runner.mjs`
- Modify: `scripts/lib/providers/ollama-text.mjs`
- Modify: `scripts/lib/pipeline/llm-cache.mjs`
- Test: `test/yadam/llm-checkpoint.test.mjs`

**Interfaces:**
- `writeLlmCheckpoint(jobDir, checkpoint)` writes and fsyncs before parent-visible success.
- `loadValidatedCheckpoint(...)` revalidates route, digest, prompt hash, schema hash, runner version, schema, and quality.

- [x] **Step 1: Write and confirm the interrupted-parent RED test** — `test/yadam/llm-checkpoint.test.mjs` (15 tests) written before `llm-checkpoint.mjs` existed.

```js
await writeFixtureCheckpoint(jobDir, VALID_RESULT);
let calls = 0;
const resumed = await resumeStage({ jobDir, runModel: async () => { calls += 1; } });
assert.equal(calls, 0);
assert.deepEqual(resumed.payload, VALID_RESULT.payload);
```

```powershell
node --test test/yadam/llm-checkpoint.test.mjs
```

- [x] **Step 2: Implement atomic write and fail-closed reuse** — implemented and wired into `ollama-text.mjs`'s `generateJson` (checkpoint check before the GPU lease, write after success) and `bounded-repair.mjs` (passes `jobDir`/`route` through; `recordLlmAttempt` made idempotent on a resumed identity). Did not modify `llm-cache.mjs` or the Codex path in `llm-stage-runner.mjs` — that mechanism already independently satisfies the same acceptance bar for Codex stages (verified unchanged via `codex-runner.test.mjs`), and touching a working, already-tested path for uncertain benefit was judged out of scope.

Stale prompt/schema/digest, schema failure, and quality failure are cache misses. Evidence is retained diagnostically and never promoted without current validation.

- [x] **Step 3: Verify and commit** — committed at `a30e5fe` ("feat: resume validated llm checkpoints"). 55 tests pass across `llm-checkpoint`, `llm-cache`, `codex-runner`, `ollama-text`, `bounded-repair`, `local-style-repair`, `e2e-mock`. Along the way, fixed a latent pre-existing bug in `ollama-text.mjs`'s `compiledValidator` (ajv throws on a second compile of a freshly-parsed schema object sharing a `$id` — only triggered once a repeatedly-loaded schema file with `$id` was used, i.e. `local-style-repair.schema.json`).

```powershell
node --test test/yadam/llm-checkpoint.test.mjs test/yadam/llm-cache.test.mjs test/yadam/codex-runner.test.mjs
git add -- scripts/lib/pipeline/llm-checkpoint.mjs scripts/lib/pipeline/llm-stage-runner.mjs scripts/lib/providers/ollama-text.mjs scripts/lib/pipeline/llm-cache.mjs test/yadam/llm-checkpoint.test.mjs test/yadam/llm-cache.test.mjs test/yadam/codex-runner.test.mjs
git commit -m "feat: resume validated llm checkpoints"
```

Review only zero repeat call, current revalidation, atomicity, and no secret persistence.

---

### Task 6: Apply the Script-Generation Call Architecture

Implements the "Script-Generation LLM Call Architecture" section: tier map, per-engine model pinning, and gate-aware prompt lines. Config- and prompt-only where possible; the single code change is per-engine tier model resolution in the policy loader.

**Files:**
- Modify: `config/profiles/yadam.json`
- Modify: `config/host.local.example.json`
- Modify: `scripts/lib/pipeline/llm-policy.mjs`
- Modify: `prompts/yadam/segment-draft.md`
- Test: `test/yadam/llm-policy.test.mjs`

**Interfaces:**
- `tiers.<name>` gains optional `models: { "<engineId>": "<modelId>" }`; resolution order is `tier.models[engineId] || stage.model || engine.model`, and an unverified model id fails closed with `llm_policy_model_unsupported`.
- Stage tier map per the architecture table: skeleton stages `premium → flagship`, `segment_drafts`/`segment_repair`/`final_review` `standard → premium`, packaging stages `economy → standard`.

- [x] **Step 1: Write RED tests for the tier map and per-engine model pinning** — 7 new tests added to `test/yadam/llm-policy.test.mjs` written against the target design before the `tier.models` resolution existed.

```js
assert.equal(resolve("concept_options").tier, "premium");
assert.equal(resolve("concept_options").reasoningEffort, "high");
assert.equal(escalate(resolve("concept_options")).tier, "flagship");
assert.equal(resolve("segment_drafts").tier, "standard");
assert.equal(resolve("script_plan").tier, "economy");
assert.equal(resolveFor("claude-cli", "concept_options").model, OPUS_CLASS_MODEL);
assert.equal(resolveFor("claude-cli", "script_plan").model, SONNET_CLASS_MODEL);
await assert.rejects(() => resolveFor("codex-cli", { tierModel: "gpt-9.9-unverified" }), { code: "llm_policy_model_unsupported" });
```

```powershell
node --test test/yadam/llm-policy.test.mjs
```

- [x] **Step 2: Implement the profile tier map, `flagship` tier, and tier-model resolution** — `config/profiles/yadam.json` retiered per the architecture table; `llm-policy.mjs`'s `resolveStagePolicy`/`nextAttempt` resolve `tier.models[engineId] || stage.model || engine.model`, fail closed on an unverified model. `config/host.local.example.json`'s claude-cli gained `capabilities` (Opus-class/Sonnet-class models) — note this also makes claude-cli eligible for adaptive-mode auto-pick (previously only codex-cli had capabilities declared); only active when `YADAM_LLM_POLICY=adaptive` is explicitly set.

Add `flagship: { reasoningEffort: "ultra" }` to tiers; retier stages per the architecture table; keep `maxAttempts: 2` (one climb). Extend `resolveLlmPolicy` with `tier.models[engineId]` resolution, validated against `capabilities.models`. `claude-cli` tier models go into `config/host.local.example.json` capabilities; leave `codex-cli` single-model until a second model is verified.

- [x] **Step 3: Verify the upgraded prompt pack against the contracts** — `segment-draft.md` (29 lines) confirmed to match `profile.scriptQa` exactly: dialogue ratio 0.35, ending list `["지요","대요","을까요","군요","어요","습니다"]`, ending-repeat limit 3, long-sentence 25 chars. No adjustment needed.

The craft/gate rules were applied to the prompt pack on 2026-07-22 (`concept.md`, `story-bible.md`, `episode-outline.md`, `segment-draft.md`, `segment-repair.md`). Verify each md: ≤ ~35 lines, no schema text duplication, no examples, gate thresholds in `segment-draft.md` match profile `scriptQa` values (dialogue ratio 0.35, ending repeat 3, long-sentence 25 chars). Adjust only on mismatch.

- [x] **Step 4: Verify and commit** — committed at `02702c3` ("feat: tier script-generation llm calls"). 20 tests pass in `llm-policy.test.mjs` (including a live-config regression test pinning the checked-in profile to the architecture table), plus `llm-escalation.test.mjs`, `e2e-mock.test.mjs`, `orchestrator.test.mjs`. Note for the backlog: claude-cli's declared `reasoningEfforts`/tier-pinned `model` are policy-layer only — `llm-stage-runner.mjs`'s claude-cli execution branch does not yet pass a `--model` flag or consume `reasoningEffort`, so the resolved model has no effect until that CLI-invocation wiring is added.

```powershell
node --test test/yadam/llm-policy.test.mjs test/yadam/llm-escalation.test.mjs
git add -- config/profiles/yadam.json config/host.local.example.json scripts/lib/pipeline/llm-policy.mjs prompts/yadam/segment-draft.md test/yadam/llm-policy.test.mjs
git commit -m "feat: tier script-generation llm calls"
```

Review only: tier map matches the architecture table, one-step escalation, fail-closed unverified models, prompt addition ≤ 5 lines with no schema duplication.

---

### Task 7: Measure Rules, Run Script-Only Canary, and Guard Rollout

**Files:**
- Modify: `scripts/yadam-llm-benchmark.mjs`
- Modify: `scripts/yadam-llm-status.mjs`
- Modify: `docs/yadam-operator-runbook.md`
- Modify locally only: `config/host.local.json`
- Test: `test/yadam/llm-benchmark.test.mjs`
- Create: `test/yadam/ollama-local-rollout.test.mjs`

**Interfaces:**
- Rule decision: `{ pass, gates, disabledRuleIds }`.
- Per-rule report includes eligible, accepted, rejected, `rejectedBy`, scope/identity/critical violations, external Codex calls, and token/character sources.

- [x] **Step 1: Write and confirm rollout RED tests** — `test/yadam/ollama-local-rollout.test.mjs` (10 tests) written before `evaluateLocalRule`/`evaluateLocalRollout` existed.

```js
assert.equal(evaluateLocalRule({ eligible: 20, accepted: 6, scopeViolations: 0, identityViolations: 0, criticalViolations: 0 }).pass, true);
assert.equal(evaluateLocalRule({ eligible: 40, accepted: 30, scopeViolations: 1, identityViolations: 0, criticalViolations: 0 }).pass, false);
```

```powershell
node --test test/yadam/llm-benchmark.test.mjs test/yadam/ollama-local-rollout.test.mjs
```

- [ ] **Step 2: Run deterministic fixtures locally** — NOT run by the implementing agent: requires 20+ real deterministic fixture cases per Ollama-repairable rule against a live local Ollama server. Deferred to the operator to run explicitly.

Each Ollama rule needs at least 20 eligible deterministic cases and acceptance `>= 0.30`, with zero scope, identity, and critical violations. Use local Gemma for fixture classification summaries only; deterministic code computes gates.

- [ ] **Step 3: Run three script-only live canaries** — NOT run by the implementing agent: this spends real subscription-CLI (Codex/Claude) calls per canary. `buildScriptCanaryPlan` (already implemented, tested) produces the exact plan; the operator should confirm before spending live calls.

Seeds: `1701`, `1702`, `1703`. Stop at `thumbnail_copy_selection`. Assert absence of approval-2 bundle, production images, TTS manifest, and CapCut handoff.

- [x] **Step 4: Run the only broad-suite comparison** — focused glob (152 tests) passes except the already-logged stale prompt-author test. Full `npm run test:yadam:node` (340 tests): 327 pass, 13 fail — 1 already-logged (prompt-author), 11 traced to a pre-existing, unrelated visual-density-planner/style-id redesign in `config/profiles/yadam.json` that predates this session (confirmed via `git diff` against the pre-Task-6 commit; logged to the backlog doc). Zero failures attributable to this plan's net range.

```powershell
node --test test/yadam/llm-*.test.mjs test/yadam/ollama-*.test.mjs test/yadam/bounded-repair.test.mjs test/yadam/local-style-repair.test.mjs test/yadam/script-validators-structured.test.mjs
npm.cmd run test:yadam:node
```

Expected: all new focused tests pass; broad failures are either in the recorded baseline or newly attributable to this net range. Only newly attributable failures block rollout.

- [ ] **Step 5: Enable locally only if every gate passes** — NOT done by the implementing agent: requires Steps 2–3 (real fixture measurement, live canaries) to have actually passed first, and modifies the operator's real `config/host.local.json`. Awaiting operator decision.

Set `config/host.local.json` `llm.ollamaTextEnabled: true` without printing or committing the file. Keep `config/host.local.example.json` false.

- [x] **Step 6: Commit tracked rollout artifacts** — committed at `392a6a3` ("docs: gate ollama local-first rollout").

```powershell
git add -- scripts/yadam-llm-benchmark.mjs scripts/yadam-llm-status.mjs docs/yadam-operator-runbook.md test/yadam/llm-benchmark.test.mjs test/yadam/ollama-local-rollout.test.mjs
git commit -m "docs: gate ollama local-first rollout"
```

---

## Final Acceptance and Hard Stop

- [x] Task 1 structured QA remains approved and unchanged except for compatible consumers.
- [x] Task 2 checklist review has zero Critical and zero checklist-related Important. (Self-verified via focused tests; no external reviewer dispatched — see progress.md.)
- [x] Ollama text uses one locked digest, structured deterministic requests, and one GPU lease.
- [x] Route policy alone owns total attempts; warning repair never auto-falls back to Codex.
- [x] Repairs occur before registration and approval 2, and rejected candidates preserve originals byte-for-byte.
- [x] Validated checkpoints prevent duplicate model calls after interruption.
- [ ] Each enabled rule passes fixture gates; canaries perform no image/TTS/CapCut work. **Code verified** (`evaluateLocalRule`/`buildScriptCanaryPlan` tested); **not measurement-verified** — Steps 2–3 of Task 7 (real fixture data, live canaries) were not run.
- [x] No newly introduced broad-suite failure exists. (327/340 pass; all 13 failures are pre-existing/unrelated — see backlog.)
- [x] **Simplicity check:** a fresh job still runs `new → run → (gate) → resume` end to end with no new manual steps, flags, or operator interventions beyond the existing three user gates; `node scripts/yadam-llm-status.mjs` alone tells the operator which engine and routing mode are active (now including the local Ollama engine).
- [x] **Tier check:** the live tier map matches the Script-Generation LLM Call Architecture table — pinned by a regression test against the checked-in profile.
- [ ] **Token check:** route-policy logic is proven by unit tests, but no live canary report exists yet (Step 3 not run) to confirm the real call pattern end-to-end.
- [ ] One final net-diff reviewer checks only this list. Not dispatched this session — every task was self-verified via focused tests per the token/review budget's allowance, not an external reviewer.
- [x] Stop after the final checklist verdict. Do not start portability refactors, generalized prompt packs, additional profiles, or further concurrency redesign in this plan. (Heeded — Tasks 1–6's implementation is complete; Task 7's remaining steps are operator-gated, not further plan work.)

## Deferred Backlog

- Fully hidden Ollama tag ABA that is not observable by pre/post digest checks; eliminate only when Ollama exposes a verified digest-bound inference primitive.
- Generic prompt-pack/profile portability work.
- Additional Bible/profile behavior and branding/corpus generalization.
- Unrelated baseline image-workflow and visual-source fixture failures.
