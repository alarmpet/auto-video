# Ollama Local-First Backlog

Findings discovered during plan execution that are out of scope for the task in progress. Not automatic blockers; each needs a deliberate owner decision before it is picked up.

---

## 2026-07-22 — Task 1 (remaining-work-plan): composition vocabulary mismatch blocks production image generation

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

---

## 2026-07-22 — Stale Task 2 inertness test conflicts with further-along prompt-author work

**Discovered while:** running the Task 1 focused gate (`test/yadam/ollama-model-lock.test.mjs`).

**Symptom:** `"the clean prompt-author consumer is inert, lock-bound, and default-off"` (line 381) fails: it asserts `scripts/lib/yadam/images/ollama-prompt-author.mjs` contains no `fetch`, no `/api/chat`, no `IDENTITY_AUTHOR_FORMAT`/`SLOT_AUTHOR_FORMAT`, no `authorIdentityFields`/`authorSlotVisualFields`. The file already contains a real `fetchImpl`-based implementation calling `/api/chat`.

**Root cause:** this file is the user's own separate, further-along work (already implementing real Ollama prompt-authoring), not part of Task 1's six files. The test still encodes an earlier milestone's expectation (module must be an inert stub until the text-engine task lands).

**Why this is out of scope here:** neither the test's target file nor its milestone contract belongs to Task 1. Deciding whether to update the test's contract (to validate real behavior instead of inertness) or hold the implementation behind a flag requires the owner's input on where this work actually stands relative to Task 2/3 of the routing plan.

**Impact:** one focused-gate test fails; does not affect the three items Task 1 closes.
