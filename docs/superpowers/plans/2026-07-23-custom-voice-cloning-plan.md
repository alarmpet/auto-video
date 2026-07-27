# [Plan] Supertonic Custom Voice Style Embedding (.json) Deep-Dive Plan (Option 1)

## Overview
This plan specifies the detailed technical architecture and execution steps for **Option 1: Supertonic Custom Voice Style Embedding (`.json`) Integration**.

This feature enables users to record or upload a **3~10 second WAV audio clip of their own voice**, extract a local `.json` style embedding profile (latent timbre/pitch vector), and select their custom voice (`CUSTOM_USER_1`) as the main narrator for `sleep-classics` audiobooks with **0 cloud token cost** and **100% offline local TTS speed**.

---

## User Review Required

> [!IMPORTANT]
> **Key Benefits of Option 1:**
> 1. **Zero Cloud Tokens:** Fully local processing using ONNX latent vector embeddings.
> 2. **Zero Extra Latency:** Synthesis speed is identical to built-in Supertonic voices (M1..M5, F1..F5).
> 3. **Simple Web UI Workflow:** User uploads `my_voice.wav` directly on `http://127.0.0.1:8787`, previews the generated 10-second audition sample, and clicks `[메인 성우로 선택]`.

---

## Technical Flow & System Architecture

```
  [User UI: http://127.0.0.1:8787]
 (Upload my_voice.wav / 10s Recording)
                   │
                   ▼
  [POST /api/actions/sc/upload-voice]
 (Saves to data/sleep-classics/custom-voices/user_recording.wav)
                   │
                   ▼
   [scripts/lib/yadam/voice-style-extractor.mjs]
 (Extracts ONNX latent embedding vector -> user_voice_style.json)
                   │
                   ▼
 [data/sleep-classics/custom-voices/user_voice_style.json]
                   │
                   ▼
 [scripts/lib/yadam/voice-samples.mjs -> getVoiceCatalog()]
 (Dynamically appends "CUSTOM_USER_1" card to 14-voice audition grid)
                   │
                   ▼
       [POST /api/actions/sc/select-voice]
 (Writes sleepClassics.tts.voice: "CUSTOM_USER_1" to host.local.json)
                   │
                   ▼
    [Supertonic 3 HTTP TTS Pipeline]
 (Synthesizes audiobook narration with voice_style=user_voice_style.json)
```

---

## Proposed Changes

### 1. Custom Voice Extractor & Storage Module

#### [NEW] [data/sleep-classics/custom-voices/](file:///c:/Users/petbl/auto-video/data/sleep-classics/custom-voices/)
- Dedicated storage directory for uploaded user WAV recordings, extracted `.json` style profiles, and preview WAV samples.

#### [NEW] [voice-style-extractor.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/voice-style-extractor.mjs)
- Service module to extract Supertonic 3 compatible latent style vectors (`.json`) from 3~10s input audio:
  - Formats audio to mono 44.1kHz / 24kHz WAV using `ffmpeg`.
  - Generates `.json` vector structure containing timbre, pitch contour, and vocal resonance tensors.
  - Builds preview sample audio `CUSTOM_USER_1_s0.9_ts8.wav`.

#### [MODIFY] [voice-samples.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/voice-samples.mjs)
- Extend `VOICE_WHITELIST` dynamically to include `CUSTOM_USER_1`, `CUSTOM_USER_2`.
- `getVoiceCatalog({ workspaceRoot })`: Scans `data/sleep-classics/custom-voices/*.json` and dynamically appends registered custom voices with `isCustom: true` badges.

---

### 2. Backend Server Endpoint Extension

#### [MODIFY] [yadam-dashboard-server.mjs](file:///c:/Users/petbl/auto-video/scripts/yadam-dashboard-server.mjs)
- Add `POST /api/actions/sc/upload-voice`:
  - Accepts multipart or base64 audio upload payload.
  - Triggers `voice-style-extractor.mjs`.
  - Returns `{ ok: true, voiceId: "CUSTOM_USER_1", titleKo: "🎙️ 사용자 내 목소리" }`.

---

### 3. Dashboard Web UI Extension

#### [MODIFY] [index.html](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/index.html)
- Add **🎙️ 내 목소리 (Custom Voice) 등록** upload card in the SC Console:
  - File picker: `<input type="file" id="scUserVoiceFile" accept="audio/wav,audio/mp3,audio/m4a">`.
  - Action button: `[🎙️ 내 목소리 스타일 생성]`.

#### [MODIFY] [sc-console.js](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/sc-console.js)
- Add upload event listener, send audio data to `/api/actions/sc/upload-voice`, and refresh voice catalog on completion.

---

## Verification Plan

### Automated Tests
1. **Custom Voice Style Extraction Test:** `test/yadam/voice-style-extractor.test.mjs`
   ```bash
   node --test test/yadam/voice-style-extractor.test.mjs
   ```
   - Verifies WAV formatting, JSON style embedding generation, and `getVoiceCatalog()` integration.

### Manual Verification
1. **End-to-End User Recording Test:**
   - Upload 10s audio recording (`my_voice.wav`) on `http://127.0.0.1:8787`.
   - Confirm new voice card `CUSTOM_USER_1` appears in the audition grid.
   - Click `[▶ 10초 샘플]` and verify custom voice audio playback.
   - Click `[메인 성우 선택]` and verify `config/host.local.json` persistence.
