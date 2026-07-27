# Yadam Video Pipeline: Operator Runbook

This runbook outlines the operational procedures, CLI commands, user gates, and execution phases for the Yadam local video pipeline.

---

## 1. Prerequisites & One-time Setup

Before running the pipeline, ensure that the ComfyUI portable environment and model checkpoints are correctly configured.

### IP-Adapter Checkpoints Setup
The ComfyUI visual generation stage utilizes SDXL and IP-Adapter. Ensure the following files exist in your ComfyUI model paths:
- SDXL base model: `checkpoints/sd_xl_base_1.0.safetensors`
- IP-Adapter weights: `ipadapter/ip-adapter-plus-face_sdxl_vit-h.bin`
- ViT-H CLIP Vision model: `clip_vision/CLIP-docs-vit-h.safetensors`

Ensure the local API endpoints for Codex, Supertonic TTS, ComfyUI, and Ollama are configured correctly in `config/host.local.json`.

---

## 1.1 Local Web Dashboard

Operator-facing local UI (no cloud, binds to `127.0.0.1` only):

```bash
npm run yadam:dashboard
```

Open **http://127.0.0.1:8787/**

What it shows / does:
- Job list from `exports/` with status, delivery mode, CapCut handoff/draft
- Job detail: history, artifacts flags, CapCut draft path
- Actions: preflight, CapCut smoke (dry/live), open CapCut, reveal folders in Explorer

Optional env:
- `YADAM_DASHBOARD_PORT` (default `8787`)

Dashboard actions:
- CapCut smoke / live draft
- Full mock smoke (images → CapCut → needs_review)
- Pipeline: `run` / `resume` / `cancel` / `status`
- Gates: select-concept, approve-concept, select-thumbnail-copy, approve-production (needs artifact-set-hash)

### Google Flow bridge (local images without labs.google UI)

`config/host.local.json` can set:

```json
"googleFlow": {
  "bridgeCmd": "node C:/Users/petbl/auto-video/scripts/yadam-flow-bridge.mjs"
}
```

Default bridge mode is **mock PNG** for E2E. Real labs.google automation is still not ported.

```bash
npm run yadam:full-smoke
# with flow provider + bridge:
# set YADAM_IMAGE_PROVIDER=google-flow
```

### CapCut duration gate

Default max **600 seconds (10m)** for CapCut delivery (`delivery.capcut.maxDurationSeconds` or `YADAM_CAPCUT_MAX_SECONDS`). Longer jobs fail closed until revalidated.

---

## 2. Pipeline CLI Commands Reference

All commands are run using Node.js from the project root.

### Job Lifecycle Commands

#### Create a New Job
Creates a new pipeline run from a reference title or genre.
```bash
node scripts/auto-video-pipeline.mjs new --profile yadam --mode reference --source "우주를 날아가는 고양이" --minutes 10 --seed 42 --instructions "신비로운 연출"

### LLM engines (Codex / Claude / Antigravity / Grok)

YADAM JSON stages (`runYadamJsonStage`) can use any installed subscription CLI:

| Engine id | CLI | Notes |
|-----------|-----|--------|
| `codex-cli` | Codex | Profile model/reasoning pins (existing) |
| `claude-cli` | Claude Code | `--output-format json` + schema |
| `antigravity-cli` | `agy` | `--print` structured JSON extract |
| `grok-build-cli` | Grok Build | `--json-schema` structured |
| `auto` | first available | default order: claude → codex → agy → grok |

```bash
# Status / which binary is selected
node scripts/yadam-llm-status.mjs

# Pin for one shell session
set YADAM_LLM_ENGINE=claude-cli
set YADAM_LLM_ENGINE=codex-cli
set YADAM_LLM_ENGINE=antigravity-cli
set YADAM_LLM_ENGINE=grok-build-cli
set YADAM_LLM_ENGINE=auto
```

Config: `config/host.local.json` → `llm.defaultEngine`, `llm.fallbackOrder`, `llm.engines.*.executable`.
Connection paths follow the same layout as `coupang-story-shorts-lab` (`%USERPROFILE%\.local\bin\claude.exe`, `%LOCALAPPDATA%\agy\bin\agy.exe`, `%USERPROFILE%\.grok\bin\grok.exe`, OpenAI Codex bin).

### Adaptive LLM policy rollout

The checked-in profile remains in `baseline` mode until benchmark acceptance passes. Inspect configured capabilities before any live comparison:

```bash
node scripts/yadam-llm-status.mjs
```

Compare already captured reports without making an LLM call:

```bash
node scripts/yadam-llm-benchmark.mjs compare exports/baseline.json exports/candidate.json
```

Generate the minimum live-call schedule before running a benchmark:

```bash
node scripts/yadam-llm-benchmark.mjs schedule test/yadam/fixtures/llm-benchmark/manifest.json exports/benchmark-evidence.json exports/baseline.json
```

If the baseline evidence hashes match, this schedules only three adaptive calls. Without reusable evidence it schedules three baseline plus three adaptive calls. Repeat a fixture only when a measured acceptance value is within 5% of its threshold; never run a fixed 3× repetition by default.

Enable adaptive routing for an explicitly controlled run only:

```powershell
$env:YADAM_LLM_POLICY = "adaptive"
```

Do not promote adaptive mode when any quality, attempt, duration, schema, identity, or approval gate fails. Token fields remain `null` when a subscription CLI does not report usage; input/output character counts are the fallback comparison metric.

### Ollama local-repair rollout gate

`config/host.local.json`'s `llm.ollamaTextEnabled` stays `false` (matching the checked-in `config/host.local.example.json`) until every gate below passes. `node scripts/yadam-llm-status.mjs` prints an `ollama-text (local)` line showing whether the engine is enabled and, if so, its locked model and digest.

**Per-rule gate** — each script-validators checkId that routes to `ollama_repair` needs its own decision from `evaluateLocalRule` (`scripts/yadam-llm-benchmark.mjs`):

- at least 20 eligible deterministic fixture cases
- an acceptance rate of at least 30% (`accepted / eligible`)
- zero scope violations, zero identity violations, zero critical violations — any single violation fails the rule regardless of how high its acceptance rate is

`evaluateLocalRollout({ [ruleId]: report, ... })` aggregates every rule's decision into `{ pass, gates, disabledRuleIds }`. A failing rule is *disabled* (routed to approval instead of `ollama_repair`), not a blanket rollout blocker — only enable `ollamaTextEnabled` once `disabledRuleIds` is empty for every rule you intend to rely on.

**Script-only live canary** — `buildScriptCanaryPlan` (`scripts/yadam-llm-benchmark.mjs`) produces a plan that stops right before `approval_2_previews` (i.e. after `thumbnail_copy_selection`) and never touches `images`/`tts`/`capcut` stages. Run it with three fixed seeds (`1701`, `1702`, `1703`) and confirm no approval-2 bundle, production images, TTS manifest, or CapCut handoff exist afterward — this exercises the real script pipeline (including local repair) without spending render/TTS resources.

**Enabling locally**: set `config/host.local.json` → `llm.ollamaTextEnabled: true` yourself once every gate above passes. Never print or commit that file; `config/host.local.example.json` stays `false`.

#### Check Job Status
Prints the current status, cursor, and history transitions in JSON format.
```bash
node scripts/auto-video-pipeline.mjs status --job exports/job-YYYYMMDD-HHMMSS-NNNNNNNN
```

#### Run/Resume Job Orchestration
Starts or resumes sequential execution of the pipeline from the current cursor until it is blocked by a user gate.
```bash
node scripts/auto-video-pipeline.mjs run --job exports/job-YYYYMMDD-HHMMSS-NNNNNNNN
node scripts/auto-video-pipeline.mjs resume --job exports/job-YYYYMMDD-HHMMSS-NNNNNNNN
```

#### Cancel Job
Safely stops execution and transitions the state to `cancelled`, scanning and moving any temporary `.tmp`/`.part` files into `quarantine/cancelled-temp/` to prevent corruption.
```bash
node scripts/auto-video-pipeline.mjs cancel --job exports/job-YYYYMMDD-HHMMSS-NNNNNNNN
```

---

## 3. Human Review & Approval Gates

The pipeline pauses at four logical user gates. To resolve each gate, run the corresponding CLI selection/approval command.

### Pause 1: Concept Selection
- **Description**: Inspect generated concepts under `planning/concept-options.json` and select one.
- **Resolution Command**:
  ```bash
  node scripts/auto-video-pipeline.mjs select-concept --job exports/job-DIR --option concept-c01 --note "Let's proceed with option 1"
  ```

### Pause 2: Approval 1 (Story/Outline Approval)
- **Description**: Review the outline bundle in `reviews/approval-1-rNNN.md` and approve it.
- **Resolution Command**:
  ```bash
  node scripts/auto-video-pipeline.mjs approve-concept --job exports/job-DIR --artifact-set-hash <hash_from_manifest> --note "Outline approved"
  ```

### Pause 3: Thumbnail Copy Selection
- **Description**: Review thumbnail text layout proposals and select one.
- **Resolution Command**:
  ```bash
  node scripts/auto-video-pipeline.mjs select-thumbnail-copy --job exports/job-DIR --copy copy-01
  ```

### Pause 4: Approval 2 (Production Approval)
- **Description**: Review visual contact sheets, scene previews, and audio tracks in `reviews/approval-2-rNNN.md` and approve for final rendering.
- **Resolution Command**:
  ```bash
  node scripts/auto-video-pipeline.mjs approve-production --job exports/job-DIR --artifact-set-hash <hash_from_manifest> --note "Production approved"
  ```

---

## 4. Operational Guardrails

### Target Duration Repair & Reapproval
If the generated TTS audio duration exceeds target tolerances (Plan 03):
1. The pipeline automatically triggers a **Duration Repair** attempt, modifying the script beats to shrink or expand the length.
2. **CRITICAL**: Because the script text has changed, any existing Approval 2 bundle is invalidated. The operator **MUST** perform reapproval at Approval 2 after duration repair finishes.

### Preflight Verification
To check if the local environment is ready (verifies Codex CLI, Supertonic TTS server, ComfyUI, Ollama, and FFmpeg):
```bash
node scripts/auto-video-pipeline.mjs preflight --provider codex
```

### Scale Dry-run Check
To perform a dry-run planning check for scale durations without invoking external AI providers:
```bash
node scripts/run-yadam-scale-dry-run.mjs --minutes 20,60,120
```

### Live Acceptance Check
To run a real candidate run, the confirmation token is strictly required:
```bash
node scripts/run-yadam-live-acceptance.mjs --minutes 10 --confirm-live YADAM_LOCAL_10_MIN_ACCEPTANCE
```

---

## 5. Output Locations

Upon pipeline completion, the final deliverables are located under the job directory:
- **Final Master Video**: `final/final-full.mp4`
- **Subtitles (SRT)**: `final/final-full.srt`
- **Thumbnail Image**: `planning/thumbnail-final.png`
- **Final QA Report**: `final/final-qa-report.json` (contains `qualityOk: true` and `finalVerdict: "pass"`)
