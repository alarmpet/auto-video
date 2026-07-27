# Ollama Local-First Backlog

Findings discovered during plan execution that are out of scope for the task in progress. Not automatic blockers; each needs a deliberate owner decision before it is picked up.

---

## 2026-07-22 — Task 7: pre-existing visual-density-planner/style redesign swept into the Task 6 commit, causes 11 broad-suite failures

**Discovered while:** Task 7 Step 4's broad-suite comparison (`npm run test:yadam:node`) — 13 of 340 tests fail; 1 is the already-logged stale prompt-author test, and 11 are new to this report.

**Root cause:** `config/profiles/yadam.json` had substantial pre-existing, uncommitted changes *before* this session touched it: `styleId` renamed from `yadam-color-manhwa-v1` to `yadam-k-webtoon-v1` (with a new `legacyStyleId` field), and the visual slot cadence config rewritten from a uniform 20–40s body/260-slot model to a `narrative-density-v1` planner with absolute budgeting (`minSlots`/`maxSlots` 40–60, `intro.endSeconds` 60→90, `body` 20–40s→60–240s, a new `shortTailMergeBelow`, and `legacyIntro`/`legacyBody`/`legacyMinSlots`/`legacyMaxSlots` fallback fields). Task 6's own edit was isolated to the `llmPolicy` block (confirmed via `git diff a30e5fe 02702c3 -- config/profiles/yadam.json`), but committing via a whole-file `git add` swept this unrelated, apparently mid-migration content into commit `02702c3` alongside it.

**Failing tests (all unrelated to LLM policy/tiering — visual density, style id, and rendering only):**
- `foundation.test.mjs` — "profile loader isolates yadam and legacy-compatibility profiles" (expects the old `yadam-color-manhwa-v1` styleId)
- `concat-service.test.mjs` — "compileFinalConcat concatenates videos and verifies final release QA" (expects `completed`, gets `running`)
- `video-contract.test.mjs` — "M!=N join and render manifest finalization" (fixture missing `approvals/approval-2-r001.json`, likely stale for the new slot-count model)
- `render-manifest`/`visual-density-planner`-adjacent tests: "partitioning: intro and body slots...", "M!=N mapping and primary scene selection", "CTA hold and short-tail hold merges", "ten-minute cadence has 28 continuous slots" (stale for the new 40–60 slot model), "gap and body slot over forty seconds fail"
- `image-service`-adjacent: "production rejects provisional references", "focal character limit violation throws"
- `prompt-compiler`-adjacent: "style clause clash throws"
- `state-machine.test.mjs` — "transitionJob handles locks, attempts, and success evidence conflicts"

**Why this is out of scope here:** none of these touch `llmPolicy`, `llm-policy.mjs`, `llm-stage-runner.mjs`, or anything else in Tasks 1–7's file lists. They are pre-existing, in-progress work on a visual-cadence/style redesign that predates this session and was never finished or reconciled with its own tests.

**Impact:** these 11 tests were already failing before Task 6; committing `config/profiles/yadam.json` whole did not introduce new failures, but it did mean this unrelated, half-migrated config is now on `main` without its own dedicated review. Recommend a separate task to finish reconciling `narrative-density-v1`/`yadam-k-webtoon-v1` with its tests (or revert to the legacy fields) — do not attempt to fix these tests by guessing at the intended final cadence/style values.

---

## 2026-07-22 — Task 6: claude-cli's tier-pinned model and reasoningEffort are policy-layer only

**Discovered while:** implementing Task 6's per-engine tier model resolution (`llm-policy.mjs`'s `resolveStagePolicy`).

**Symptom:** `resolveStagePolicy` correctly resolves `claude-opus-4-8`/`claude-sonnet-5` per tier for `claude-cli` and validates `reasoningEffort` against declared capabilities — but `llm-stage-runner.mjs`'s `claude-cli` execution branch (~line 251) never reads `attemptSettings.model` or `attemptSettings.reasoningEffort`; it invokes `claude.exe` with a fixed arg list (`-p --output-format json --json-schema ...`) that has no `--model` flag and no effort/thinking-budget equivalent. Only the `codex-cli` branch (~line 496) actually consumes the resolved model/effort (`-c model_reasoning_effort="..."`).

**Why this is out of scope here:** Task 6's stated scope is "Config- and prompt-only where possible; the single code change is per-engine tier model resolution in the policy loader" — the policy layer is correctly implemented and tested. Wiring the resolved model into the actual claude-cli (and antigravity-cli/grok-build-cli) invocation is separate work.

**Impact:** none today — `llmPolicy.mode` stays `"baseline"` in the checked-in profile, so `resolveStagePolicy` is never called in production until `YADAM_LLM_POLICY=adaptive` is explicitly set. But even then, tiering only has real effect for `codex-cli`; other engines will silently ignore their resolved model/effort. Also note: adding `capabilities` to claude-cli in `config/host.local.example.json` makes it the first auto-picked engine when adaptive mode is on and `claude-cli` is installed (previously only `codex-cli` had capabilities declared and was auto-picked by fallback), since it is listed first in `fallbackOrder` — a real behavior change gated behind that same env var.

---

## 2026-07-22 — RESOLVED: composition vocabulary mismatch blocked production image generation

**Discovered while:** verifying Task 1 requirement 2 ("production digest mismatch cannot register pass or IMAGES_PASSED") in `scripts/lib/yadam/image-service.mjs`.

**Symptom:** `compileImageRequest` (in `scripts/lib/yadam/images/prompt-compiler.mjs`) throws a schema validation error against `schemas/yadam/compiled-image-request.schema.json` for every production image request, regardless of image provider (mock, google-flow, comfyui — the check runs unconditionally before provider dispatch):

```
/composition: additionalProperties — compositionHint is not defined in the schema
/composition/cameraAngle: enum — value not in ["eye-level","low","high","three-quarter"]
/composition/shotSize: enum — value not in ["close-up","medium","wide","establishing"]
```

**Root cause:** `scripts/lib/yadam/images/scene-visual-binding.mjs` (committed at `07c6b21`, untouched by any current dirty work) emits a rich, descriptive shot-rhythm vocabulary — e.g. `cameraAngle: "eye-level wide"`, `"three-quarter angle"`, `"slight low angle"`, `"profile side view"`; `shotSize: "medium-close"`, `"over-shoulder"` — which doubles as both the literal camera-direction wording appended to the image prompt text (`prompt-compiler.mjs` line ~406-407) and the structured `composition` object validated against the schema. `schemas/yadam/compiled-image-request.schema.json` and `prompt-compiler.mjs` are both currently dirty/uncommitted (43 and 323 changed lines respectively) and were tightened to a small closed enum that does not include this vocabulary, and `compositionFor()` also adds a `compositionHint` field the schema does not define.

**Why this is out of scope here:** `prompt-compiler.mjs` and the schema are not among Task 1's six reconciliation files (`resource-lock.mjs`, `image-service.mjs`, `update-ollama-model-lock.mjs` + their three tests). `scene-visual-binding.mjs` is unrelated, long-committed code. Fixing this requires a real product decision — widen the schema enum to include the descriptive vocabulary, or introduce a normalization/mapping layer that separates literal prompt wording from structured QA classification — not a mechanical reconciliation.

**Impact:** blocks all production image generation right now (not just the two tests below), for any image provider. Should be picked up before any live production-image run is attempted.

**Blocked verification:** `test/yadam/image-service.test.mjs` — `"production image generation routes a bound critic digest change to needs_review without pass evidence"` and `"production image generation persists the bound digest in schema-valid passing QA"`. Both tests are correctly written and exercise the right behavior (`bindEvaluationToModel` in `image-service.mjs` is already implemented and correct); they fail only because they route through `compileImageRequest` before reaching the critic-binding logic under test.

**Resolution (2026-07-22):** widened `schemas/yadam/compiled-image-request.schema.json`'s `composition.shotSize`/`cameraAngle`/`focalPosition` enums to include the exact vocabulary already emitted by `scene-visual-binding.mjs`'s `BLOCK_SHOT_RHYTHM` table (additive only — no existing value removed), and added the missing `composition.compositionHint` nullable-string property. Chose widening the schema over a normalization layer because the same string is consumed two ways downstream — literally appended to the image-generation prompt text (`prompt-compiler.mjs` ~line 406-407, where the descriptive richness matters for output quality) and forwarded verbatim to the vision critic as JSON context for an LLM judge (`ollama-vision-critic.mjs` — no programmatic branching depends on the exact string, so a coarser classification would have added a translation layer for no consumer that needed it). `BLOCK_SHOT_RHYTHM` is a small frozen array (6 entries), so the enum is a closed, exhaustive set, not an open-ended vocabulary problem. Also added `provider: "mock"` to the `productionOptions()` test fixture in `test/yadam/image-service.test.mjs` so these tests exercise the deterministic mock provider instead of hitting a live Google Flow preflight. Verified: both named tests pass, plus the full Task 1 focused gate (`ollama-model-lock`, `resource-lock`, `image-service`, `image-config`, `preflight-suite` — 64 tests) shows no new failures; only the still-open prompt-author item below remains.

---

## 2026-07-22 — Stale Task 2 inertness test conflicts with further-along prompt-author work

**Discovered while:** running the Task 1 focused gate (`test/yadam/ollama-model-lock.test.mjs`).

**Symptom:** `"the clean prompt-author consumer is inert, lock-bound, and default-off"` (line 381) fails: it asserts `scripts/lib/yadam/images/ollama-prompt-author.mjs` contains no `fetch`, no `/api/chat`, no `IDENTITY_AUTHOR_FORMAT`/`SLOT_AUTHOR_FORMAT`, no `authorIdentityFields`/`authorSlotVisualFields`. The file already contains a real `fetchImpl`-based implementation calling `/api/chat`.

**Root cause:** this file is the user's own separate, further-along work (already implementing real Ollama prompt-authoring), not part of Task 1's six files. The test still encodes an earlier milestone's expectation (module must be an inert stub until the text-engine task lands).

**Why this is out of scope here:** neither the test's target file nor its milestone contract belongs to Task 1. Deciding whether to update the test's contract (to validate real behavior instead of inertness) or hold the implementation behind a flag requires the owner's input on where this work actually stands relative to Task 2/3 of the routing plan.

**Impact:** one focused-gate test fails; does not affect the three items Task 1 closes.

**Update (2026-07-22, Task 2):** `ollama-prompt-author.mjs` is now further integrated — it shares the new `withOllamaGpuLease` GPU lease from `scripts/lib/providers/ollama-text.mjs` alongside the vision critic and the new text engine (see commit `611c4aa`). The stale test's contract is now even further behind actual behavior. Recommend updating or removing the inertness test to reflect that this module is intentionally real, shared infrastructure, not a placeholder.
