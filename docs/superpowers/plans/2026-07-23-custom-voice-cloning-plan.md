# [Plan] Custom User Voice Cloning & Recording Narration Integration Plan

## Overview
This document presents a comprehensive research and implementation plan for integrating the **USER's recorded voice** into the `auto-video` / `sleep-classics` audiobook generation pipeline. 

Based on technical research of open-source TTS engines and Supertonic 3 architecture, we propose a **3-Tier Custom Voice System**:
1. **Tier 1 (Native Supertonic JSON Embedding):** Convert 3~10s user voice WAV into a `.json` voice style profile, loaded directly by Supertonic 3 ONNX engine (**0 token cost, ultra-fast**).
2. **Tier 2 (RVC Local Timbre Conversion):** Synthesize base narration with Supertonic 3, then run through a local RVC (Retrieval-based Voice Conversion) model trained on the user's voice (**100% local, high timbre match**).
3. **Tier 3 (GPT-SoVITS / F5-TTS Zero-Shot Engine):** Local zero-shot TTS adapter using 5~10s reference audio.

---

## User Review Required

> [!IMPORTANT]
> **Recommended Approach (Tier 1 + Console UI Upload):**
> * **Zero Cloud Tokens & Fast Integration:** Supertonic 3 ONNX engine supports loading custom `.json` voice style files natively (`tts.get_voice_style_from_path("user-voice.json")`).
> * **User Workflow:**
>   1. User records a 10-second sample reading a standard prompt (e.g. `"조용한 밤하늘 아래..."`).
>   2. Uploads `my-voice.wav` via Sleep Classics Console UI (`http://127.0.0.1:8787`).
>   3. System generates `my-voice.json` embedding profile and adds `[🎙️ 내 목소리 (Custom Voice)]` card to the voice audition panel.
>   4. User clicks `[메인 성우 선택]` to use their own voice as the audiobook narrator!

---

## Technical Feasibility & Architecture Options

### Option 1: Supertonic Custom Voice JSON Profile (Recommended Phase 1)

```
[User 10s Voice Recording (.wav)]
              │
              ▼
    [Voice Style Extractor]
(Supertonic Voice Builder / Local Embedding Generator)
              │
              ▼
[data/sleep-classics/custom-voices/user-narrator.json]
              │
              ▼
 [scripts/lib/yadam/voice-samples.mjs]
(Add "CUSTOM_USER" to VOICE_WHITELIST & getVoiceCatalog)
              │
              ▼
   [Sleep Classics Console UI]
 (Display 🎙️ 내 목소리 Card with Audition Player)
              │
              ▼
   [Supertonic HTTP TTS Pipeline]
 (Load voice_style=user-narrator.json)
```

- **Pros:** Extremely fast synthesis, zero extra VRAM required, perfect integration with existing `supertonic-http.mjs` adapter.
- **Requirements:** 10-second clean WAV recording file (`sample-rate: 44.1kHz` or `24kHz`).

---

### Option 2: RVC (Retrieval-based Voice Conversion) Local Post-Processor (Phase 2)

```
[Supertonic 3 Base Audio (M1/F1)] ──► [Local RVC Engine (user_voice.pth)] ──► [Cloned User Narration]
```

- **Pros:** 100% offline, exact vocal timbre matching of user's voice characteristics.
- **Requirements:** Local RVC PyTorch model (`.pth` + `.index`) trained on ~5-10 minutes of user audio recordings.

---

### Option 3: F5-TTS / GPT-SoVITS Local Zero-Shot Connector (Phase 3)

```
[User 5s Reference WAV + Transcript] ──► [Local F5-TTS Docker/Python HTTP Server (Port 9880)] ──► [Narration]
```

- **Pros:** No training required, highly expressive zero-shot voice cloning.
- **Requirements:** NVIDIA GPU with 8GB+ VRAM.

---

## Proposed Changes (Phase 1: Supertonic Custom Voice Integration)

### 1. Custom Voice Storage & Service

#### [NEW] [data/sleep-classics/custom-voices/](file:///c:/Users/petbl/auto-video/data/sleep-classics/custom-voices/)
- Directory to store user custom voice WAV samples (`user_sample.wav`) and JSON style profiles (`user_voice.json`).

#### [MODIFY] [voice-samples.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/voice-samples.mjs)
- Extend `VOICE_WHITELIST` to support `CUSTOM_USER_1`, `CUSTOM_USER_2`.
- Add `loadCustomVoices({ workspaceRoot })`: Scans `data/sleep-classics/custom-voices/*.json` and appends custom user voice cards to `getVoiceCatalog`.

#### [NEW] [import-user-voice.mjs](file:///c:/Users/petbl/auto-video/scripts/import-user-voice.mjs)
- CLI utility script to register user recorded WAV file, generate style embedding JSON, and verify audio quality.

---

### 2. Operating Console UI Extension

#### [MODIFY] [index.html](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/index.html)
- Add **🎙️ 내 목소리 (Custom Voice) 등록 & 오디션** section:
  - `<input type="file" id="scUserVoiceFile" accept="audio/wav,audio/mp3,audio/m4a">` file upload control.
  - `[🎙️ 내 목소리 등록]` button.
  - Custom voice audition card in the 14-voice grid.

#### [MODIFY] [sc-console.js](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/sc-console.js)
- Handle custom voice file upload, trigger backend registration endpoint, and refresh voice audition cards.

---

## Verification Plan

### Automated Tests
1. **Custom Voice Service Unit Test:** `test/yadam/custom-voice-import.test.mjs`
   ```bash
   node --test test/yadam/custom-voice-import.test.mjs
   ```
   - Verifies scanning custom voice JSON profiles from `data/sleep-classics/custom-voices/`.
   - Verifies custom voice whitelist validation and host.local persistence.

### Manual Verification
1. **User Voice Audition Verification:**
   - Upload 10-second user voice sample (`my_voice.wav`) on `http://127.0.0.1:8787`.
   - Play audition preview audio.
   - Click `[메인 성우로 선택]` and verify that `sleepClassics.tts.voice` updates to `CUSTOM_USER_1`.
