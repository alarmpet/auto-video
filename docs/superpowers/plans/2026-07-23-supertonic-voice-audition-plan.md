# [Plan] Supertonic TTS Manual Research & 10-Voice Audiobook Audition Console (5 Male / 5 Female)

## Overview
This plan establishes a **Supertonic TTS Voice Manual & 10-Voice Audiobook Audition Subsystem** for the `sleep-classics` profile. Grounded in technical specifications of Supertone, Inc.'s Supertonic 3 engine (ONNX local neural TTS, 0 cloud tokens), this plan provides a **curated 10-voice palette (5 Male: M1–M5, 5 Female: F1–F5)** tailored for sleep audiobooks, accompanied by an interactive **10-second sample audio audition & preview panel** on the Sleep Classics operating console UI (`http://127.0.0.1:8787`).

---

## User Review Required

> [!IMPORTANT]
> **Supertonic Engine Technical Specifications:**
> 1. **Engine:** Supertone, Inc. Supertonic 3 (Local ONNX Runtime, 0 cloud API tokens).
> 2. **Sleep Audiobook Preset:** Speed `0.9` (relaxing storytelling pace), `totalStep: 8` (optimal high-fidelity output), language `ko`.
> 3. **Voice Memory Caching:** Generated 10-second sample audio files are cached in `data/sleep-classics/samples/voice-sample-<voice>.wav` on local disk so subsequent preview clicks play instantly with 0 latency.

> [!TIP]
> **Voice Palette Selection Strategy:**
> - **Male Narrators (M1 ~ M5):**
>   - **M1 (수면 낭독 - 중저음 베이스):** Deep, resonant, warm bass tone (Default for classic novels).
>   - **M2 (지적인 아카데믹 톤):** Clear, calm, articulate tone (Suited for essays & philosophy).
>   - **M3 (포근한 이야기꾼 톤):** Gentle, friendly storytelling tone (Suited for fairy tales & folklore).
>   - **M4 (나이트 라디오 DJ 톤):** Soft, mid-low, soothing radio voice (Suited for late-night listening).
>   - **M5 (클래식 서사 낭독 톤):** Elegant, structured narration voice (Suited for epic sagas).
> - **Female Narrators (F1 ~ F5):**
>   - **F1 (수면 낭독 - 온화한 톤):** Deep, warm, comforting tone (Default female voice).
>   - **F2 (차분한 아나운서 톤):** Clear, calm, precise diction (Suited for essays & prose).
>   - **F3 (감성 동화 낭독 톤):** Soft, expressive, gentle voice (Suited for fairy tales).
>   - **F4 (잔잔한 밤 라디오 톤):** Mid-low, velvety, relaxed voice (Suited for night audiobooks).
>   - **F5 (자연스러운 서사 낭독 톤):** Balanced, fluent, modern narration tone (Suited for classic novels).

---

## Key Design & Architecture

```
                    [Supertonic 3 Engine (Local ONNX)]
                                  │
                                  ▼
                     [10-Second Sleep Sample Text]
   "조용한 밤하늘 아래, 나뭇잎이 바람에 부드럽게 흔들립니다.
    편안하게 숨을 쉬며, 이제 따뜻하고 깊은 이야기 속으로 빠져듭니다."
                                  │
                                  ▼
                 [scripts/lib/providers/supertonic-http.mjs]
           (POST /api/tts-job -> Synthesize 10s audio per voice)
                                  │
                                  ▼
           [Cached: data/sleep-classics/samples/voice-sample-<voice>.wav]
                                  │
                                  ▼
              [Dashboard Endpoint: GET /api/actions/sc/voice-sample]
                                  │
                                  ▼
           [Web UI (http://127.0.0.1:8787) Voice Audition Panel]
     - Male 5 Cards (M1-M5) & Female 5 Cards (F1-F5)
     - Audio Player: [▶ 10초 샘플 듣기]
     - Selector: [남성/여성 메인 성우로 선택]
```

---

## Proposed Changes

### 1. Voice Catalog & Sample Generator

#### [NEW] [voice-catalog.json](file:///c:/Users/petbl/auto-video/data/sleep-classics/voice-catalog.json)
- JSON schema and metadata for the 10 audiobook voice candidates:
  - `voiceId`: `M1`, `M2`, `M3`, `M4`, `M5`, `F1`, `F2`, `F3`, `F4`, `F5`
  - `gender`: `male` | `female`
  - `titleKo`: Korean title (e.g., `M1 - 수면 낭독 중저음 베이스`)
  - `description`: Detailed tone characteristics and best-suited book categories
  - `sampleText`: 10-second sleep sample text
  - `samplePath`: `data/sleep-classics/samples/voice-sample-<voiceId>.wav`

#### [NEW] [generate-voice-samples.mjs](file:///c:/Users/petbl/auto-video/scripts/corpus/generate-voice-samples.mjs)
- CLI utility script to pre-generate 10-second sample audio files for all 10 voices via Supertonic HTTP server:
  - Synthesizes 10-second sample audio for M1–M5 and F1–F5.
  - Stores outputs in `data/sleep-classics/samples/`.

---

### 2. Operating Console Backend Extension

#### [MODIFY] [sc-console.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/dashboard/sc-console.mjs)
- Add `getVoices()`: Returns the 10-voice candidate list with cached sample status.
- Add `playVoiceSample({ voiceId })`: Synthesizes or retrieves cached 10-second audio stream.
- Add `selectVoice({ gender, voiceId, scope = "global" })`: Persists chosen male/female narrators in `sleep-classics.json` config.

#### [MODIFY] [yadam-dashboard-server.mjs](file:///c:/Users/petbl/auto-video/scripts/yadam-dashboard-server.mjs)
- Expose endpoints:
  - `GET /api/actions/sc/voices`: Lists 10 voices with audio sample URLs.
  - `GET /api/actions/sc/voice-sample?voice=<voiceId>`: Serves sample WAV file.
  - `POST /api/actions/sc/select-voice`: Updates profile default voice configuration.

---

### 3. Dashboard Web UI Improvements

#### [MODIFY] [index.html](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/index.html)
- Add dedicated **🎤 오디오북 보컬 청취 콘솔 (Voice Audition Panel)** under SC Console:
  - Two-column grid layout: **남성 성우 5선 (M1~M5)** and **여성 성우 5선 (F1~F5)**.
  - Each card includes: Tone badge, description, inline HTML5 `<audio>` player, `[▶ 10초 샘플 듣기]` trigger, and `[메인 성우 선택]` button.

#### [MODIFY] [sc-console.js](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/sc-console.js)
- Load voices on init, render audio cards, handle preview playback and voice selection binding.

---

## Verification Plan

### Automated Tests
1. **Voice Catalog & Server Test:** `test/yadam/supertonic-voice-audition.test.mjs`
   ```bash
   node --test test/yadam/supertonic-voice-audition.test.mjs
   ```
   - Verifies all 10 voices (M1–M5, F1–F5) exist in `voice-catalog.json`.
   - Tests sample payload generation and endpoint resolution.

### Manual Verification
1. **Chrome DevTools Audio Verification:**
   - Launch `npm run yadam:dashboard`.
   - Open `http://127.0.0.1:8787` in Chrome.
   - Click `[▶ 10초 샘플 듣기]` on M1, M2, F1, F3 cards.
   - Confirm clear 10-second audio playback.
   - Click `[메인 성우 선택]` and verify selection persistence in `config/profiles/sleep-classics.json`.
