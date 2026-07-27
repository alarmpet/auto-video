# [Plan] Supertonic TTS 10-Voice Audiobook Audition Console & Preset Engine (Rev 2)

## Overview
This plan establishes a **Supertonic TTS 10-Voice Audition & Selection Engine** for the `sleep-classics` profile. Incorporating all findings from `2026-07-23-supertonic-voice-audition-plan-review.md`, this architecture generates **sleep-preset aligned audio samples (`speed: 0.9`, `totalStep: 8`)** for 10 built-in Supertonic voices (**5 Male: M1–M5, 5 Female: F1–F5**), provides zero-latency preview playback on the Sleep Classics operating console (`http://127.0.0.1:8787`), and safely persists selected narrators in `config/host.local.json` or session memory **without polluting git-tracked profile files**.

---

## User Review Required

> [!IMPORTANT]
> **Key Architecture Fixes (Review Findings #1 ~ #4):**
> 1. **Sleep Audiobook Preset Alignment:** Sample audio is generated using exact production audiobook settings (`speed: 0.9`, `totalStep: 8`, `lang: ko`) so preview audio exactly matches the final production narration tone and pace.
> 2. **Git-Clean Selection Persistence:** Selecting a narrator writes to `config/host.local.json` (`sleepClassics.tts.voice`) or in-memory session. `config/profiles/sleep-classics.json` remains strictly unmutated in git.
> 3. **Single Main Narrator Model:** The console presents 10 voice candidates (5 Male, 5 Female) and allows selecting **1 main narrator voice ID** per audiobook.
> 4. **Production Pipeline Binding:** The selected voice automatically binds to `startScript` and SC TTS jobs.

---

## Voice Palette (10 Candidates)

| Voice ID | Gender | Title & Tone Description | Best Suited Categories |
|---|---|---|---|
| **M1** | Male | **수면 낭독 - 중저음 베이스** (Deep, warm bass tone) | Classic Novels (Default Male) |
| **M2** | Male | **지적인 아카데믹 톤** (Clear, calm, articulate tone) | Essays & Philosophy |
| **M3** | Male | **포근한 이야기꾼 톤** (Gentle, friendly storytelling tone) | Fairy Tales & Folklore |
| **M4** | Male | **나이트 라디오 DJ 톤** (Soft, mid-low, soothing radio voice) | Late-night Audiobooks |
| **M5** | Male | **클래식 서사 낭독 톤** (Elegant, structured narration voice) | Epic Sagas & History |
| **F1** | Female | **수면 낭독 - 온화한 톤** (Deep, warm, comforting tone) | Classic Novels (Default Female) |
| **F2** | Female | **차분한 아나운서 톤** (Clear, calm, precise diction) | Essays & Prose |
| **F3** | Female | **감성 동화 낭독 톤** (Soft, expressive, gentle voice) | Fairy Tales & Children's Stories |
| **F4** | Female | **잔잔한 밤 라디오 톤** (Mid-low, velvety, relaxed voice) | Night Audiobooks |
| **F5** | Female | **자연스러운 서사 낭독 톤** (Balanced, fluent, modern narration) | Modern Classics & Fiction |

---

## Architecture & System Flow

```
                      [Supertonic 3 Engine]
                     (Local ONNX, PORT 8000/8080)
                                │
                                ▼
         [scripts/generate-sleep-voice-samples.mjs]
  Synthesizes 10s audio with sleep preset (speed=0.9, step=8, ko)
                                │
                                ▼
         [data/sleep-classics/samples/voice-sample-<ID>_s0.9_ts8.wav]
           (Local disk cache + manifest.json + .gitignore)
                                │
                                ▼
              [GET /api/actions/sc/voice-sample?voice=M1]
               (Path-sandboxed audio/wav stream endpoint)
                                │
                                ▼
         [Web UI (http://127.0.0.1:8787) SC Voice Console]
     - 10 Voice Cards (M1~M5 Male, F1~F5 Female)
     - HTML5 Audio Player: [▶ 10초 샘플 듣기]
     - Button: [메인 성우로 선택]
                                │
                                ▼
         [POST /api/actions/sc/select-voice { voiceId, scope }]
     - Writes to session or config/host.local.json
     - Binds to subsequent startScript / sc/tts jobs!
```

---

## Proposed Changes

### 1. Sample Generator & Voice Service Module

#### [NEW] [voice-samples.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/voice-samples.mjs)
- Core service module for managing 10-voice audiobook audition candidates:
  - Validates `voiceId` against whitelist `["M1", "M2", "M3", "M4", "M5", "F1", "F2", "F3", "F4", "F5"]`.
  - Computes cache key path: `data/sleep-classics/samples/<voiceId>_s0.9_ts8.wav`.
  - `ensureVoiceSample({ workspaceRoot, voiceId })`: Synthesizes missing 10s sample using `supertonic-http.mjs` with sleep preset (`speed: 0.9`, `totalStep: 8`).

#### [NEW] [generate-sleep-voice-samples.mjs](file:///c:/Users/petbl/auto-video/scripts/generate-sleep-voice-samples.mjs)
- CLI utility script to batch generate/warm all 10 voice samples for sleep audiobooks.

#### [NEW] [.gitignore entry](file:///c:/Users/petbl/auto-video/.gitignore)
- Ignore `data/sleep-classics/samples/*.wav` binary cache files.

---

### 2. Operating Console Backend Extension

#### [MODIFY] [sc-console.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/dashboard/sc-console.mjs)
- Add `getVoices({ workspaceRoot })`: Returns 10 voice candidate metadata and currently selected narrator voice.
- Add `selectVoice({ workspaceRoot, voiceId, scope = "global" })`:
  - `global`: Updates `sleepClassics.tts.voice` in `config/host.local.json`.
  - `session`: Updates in-memory `sessionVoice` variable in `sc-console.mjs`.

#### [MODIFY] [yadam-dashboard-server.mjs](file:///c:/Users/petbl/auto-video/scripts/yadam-dashboard-server.mjs)
- Add API endpoints:
  - `GET /api/actions/sc/voices`: Returns voice catalog with selected state.
  - `GET /api/actions/sc/voice-sample?voice=<voiceId>`: Serves sample WAV file with sandbox check.
  - `POST /api/actions/sc/select-voice`: Handles voice selection and host.local update.

---

### 3. Dashboard Web UI Improvements

#### [MODIFY] [index.html](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/index.html)
- Add **🎤 성우 선택 및 오디션** card under SC Console:
  - Two-column card grid: **남성 성우 (M1~M5)** and **여성 성우 (F1~F5)**.
  - Controls: Badge, title, description, `<audio controls>` player, `[▶ 10초 샘플]`, `[메인 성우 선택]`.

#### [MODIFY] [sc-console.js](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/sc-console.js)
- Load voices on init, handle preview playback, highlight selected voice card.

---

## Milestones & Phased Execution

| Milestone | Deliverables | Verification |
|---|---|---|
| **V0: Voice Catalog & Service Module** | `voice-samples.mjs` service & whitelist validation | `node --test test/yadam/supertonic-voice-audition.test.mjs` |
| **V1: Backend Endpoints & Host Persistence** | `sc-console.mjs` extension & `yadam-dashboard-server.mjs` routes | `node --test test/yadam/sc-console.test.mjs` |
| **V2: UI Audition Console & DevTools Verification** | `index.html` & `sc-console.js` 10-voice audition panel | Chrome DevTools inspection on `http://127.0.0.1:8787` |

---

## Verification Plan

### Automated Tests
1. **Voice Audition & Persistence Unit Test:** `test/yadam/supertonic-voice-audition.test.mjs`
   ```bash
   node --test test/yadam/supertonic-voice-audition.test.mjs
   ```
   - Verifies 10-voice whitelist validation (`M1..M5`, `F1..F5`).
   - Verifies `selectVoice` updates `host.local.json` without modifying `config/profiles/sleep-classics.json`.
   - Tests sample cache key generation.

### Manual Verification
1. **Chrome DevTools Audio Verification:**
   - Launch `npm run yadam:dashboard`.
   - Open `http://127.0.0.1:8787` in Chrome.
   - Play audio samples for M1, M2, F1, F3 cards.
   - Click `[메인 성우 선택]` for F1 and confirm selection status.
