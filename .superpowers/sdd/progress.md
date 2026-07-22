# Subagent-Driven Development Progress

Plan: `docs/superpowers/plans/2026-07-22-ollama-local-first-llm-routing-plan.md` (superseded from Task 3 onward by `docs/superpowers/plans/2026-07-22-ollama-local-first-remaining-work-plan.md`)

| Task | Status | Base | Head | Review | Notes |
|---|---|---|---|---|---|
| 1. Structured QA locations and profile config | complete | `526efd63ce219bae0da4f77fa58ff1834386aafd` | `795c736` | APPROVED: 0 Critical, 0 Important, 0 Minor | 26 structured tests and legacy validator passed; unrelated dirty hunks preserved. |
| 2. Ollama model lock and kill switch | complete | `795c736` | `019d780` | verified via focused tests (no external reviewer dispatched) | Remaining-work-plan Task 1: legacy sentinel, critic-digest binding, and model-identity rejection were already implemented in the dirty candidate; verified with `test/yadam/resource-lock.test.mjs` + `test/yadam/ollama-model-lock.test.mjs` (`c780332`). Composition-vocabulary/schema mismatch blocking production image generation found and fixed (`019d780`); one unrelated stale prompt-author inertness test left open in `docs/superpowers/reviews/ollama-local-first-backlog.md`. |
| 3. Ollama text engine and GPU lease | complete | `019d780` | `611c4aa` | verified via focused tests (no external reviewer dispatched) | Remaining-work-plan Task 2: `createOllamaTextEngine` (deterministic request, digest provenance, schema validation, timeout/cancellation, no local retry on malformed JSON) plus one shared "gpu" resource lease used by the text engine, vision critic, and prompt author. 8 new tests in `ollama-text.test.mjs` + 1 cross-consumer test in `resource-lock.test.mjs`, all passing; only the already-logged stale prompt-author inertness test remains open. |
| 4. Route owner, budgets, metrics | complete | `611c4aa` | `3595d7c` | verified via focused tests (no external reviewer dispatched) | Remaining-work-plan Task 3: `classifyRepairRoute` (scope→needs_review, warning→one Ollama attempt then approval, critical semantic→Codex medium+high bypassing Ollama) plus target-aware metrics identity. 27 tests passing across `llm-route-policy`, `llm-policy`, `llm-escalation`, `llm-metrics`. Wiring real script-validator violations into `{severity, failureClass}` is deferred to Task 4/5 (bounded-repair.mjs). |
| 5. Bounded repair and validation | pending | — | — | pending | |
| 6. Atomic checkpoints and resume | pending | — | — | pending | |
| 7. Metrics, canary, rollout | pending | — | — | pending | |
| Final broad review | pending | — | — | pending | |
