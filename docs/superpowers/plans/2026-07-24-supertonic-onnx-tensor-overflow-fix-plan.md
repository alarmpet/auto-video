# [Plan] Supertonic ONNX Runtime Tensor Overflow Prevention & Safe TTS Scene Chunking Plan

## Overview
This document specifies the technical design, root cause analysis, and code changes to resolve the Supertonic TTS crash:
`ONNXRuntimeError: Non-zero status code returned while running Mul node ... BroadcastIterator::Append axis == 1 || axis == largest was false. Attempting to broadcast an axis by a dimension other than 1. 1000 by 2607`.

---

## Root Cause Analysis

1. **Supertonic ONNX Tensor Dimension Cap (1,000 Steps):**
   - The Supertonic3 local TTS ONNX model has a hard internal positional vector estimator array limit of **1,000 steps** (~300–400 characters).
2. **Unbroken Paragraph / Table of Contents Segments:**
   - In `script.json` for 《80일간의 세계일주》 (`gutenberg-103`), `scene-0009` contained the entire 39-line Table of Contents (차례) without sentence-ending punctuation (`.`, `!`, `?`).
   - `splitScriptIntoTtsScenes` previously split ONLY on `[.!?]`, causing the entire 3,218-character block to be passed to Supertonic Python CLI in a single file (`scene-0009.txt`).
   - ONNXRuntime crashed due to array dimension overflow (`1000 by 2607`).

---

## User Review Required

> [!IMPORTANT]
> **Root Cause & Fix Summary:**
> - **Failure Symptom:** Supertonic TTS synthesis crashed on `scene-0009.txt` (3,218 characters) with `ONNXRuntimeError` broadcast dimension mismatch (`1000 by 2607`).
> - **Solution:** Enhance `splitScriptIntoTtsScenes()` in `scripts/lib/yadam/sleep-tts-utils.mjs` to enforce a **strict maximum chunk limit per TTS scene (`MAX_TTS_CHAR_LIMIT = 200` characters)**. Any text block without punctuation will be safely split on newlines `\n`, commas `,`, semicolons `;`, or spaces, guaranteeing every TTS scene text is strictly $\le 200$ characters!

---

## Proposed System Changes

### 1. Safe TTS Scene Splitter with Hard Character Limit

#### [MODIFY] [sleep-tts-utils.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/sleep-tts-utils.mjs)
- Update `splitScriptIntoTtsScenes(scriptJson, maxChars = 200)`:
  - First, split by sentence endings (`.!?`).
  - Next, for any sentence or line exceeding `maxChars` (200 characters), split recursively by:
    1. Newlines `\n`
    2. Punctuation & clauses `,`, `;`, `—`, `:`
    3. Spaces / word boundaries
  - Guarantees every single scene text passed to Supertonic CLI is $\le 200$ characters.

---

### 2. Supertonic TTS Synthesizer Safe Fallback

#### [MODIFY] [sleep-classics-tts.mjs](file:///c:/Users/petbl/auto-video/scripts/sleep-classics-tts.mjs)
- Pre-validate `sc.text.length <= 250` before invoking python CLI.
- If any individual text somehow exceeds 250 chars, split it dynamically before passing to Supertonic.

---

## Verification Plan

### Automated Tests
1. **TTS Safe Splitter Test:** `test/yadam/sleep-tts-utils-chunking.test.mjs`
   ```bash
   node --test test/yadam/sleep-tts-utils-chunking.test.mjs
   ```
   - Tests 3,218-character Table of Contents text chunking into sub-200 character scenes.
   - Verifies all chunks pass `sc.text.length <= 200`.

### Manual Verification
1. **Re-run TTS Synthesis:**
   - Execute `node scripts/sleep-classics-tts.mjs --book gutenberg-103 --minutes 120 --part 1`.
   - Verify `scene-0009` and all subsequent scenes synthesize 100% cleanly without ONNXRuntime error!
