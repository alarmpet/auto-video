# [Plan] Sleep Classics Max 6-Hour Duration Cap & Night-Complete Strategy (Revised)

## Overview
This revised document specifies the technical design, policy update, market strategy, and dual-mode adaptation architecture (`night-complete`) to enforce a **Hard Upper Cap of Max 6 Hours Total Duration (Max 360 Minutes per Book)** for all Sleep Classics audiobook productions.

Based on industry research of high-performing YouTube audiobook channels and the operator review (`2026-07-24-sleep-classics-6hr-max-duration-plan-review.md`), the channel's primary product format is **"하룻밤에 한 번에 듣는 완결 오디오북 (Single-Night Complete Experience)"**. Entry-level single uploads target **90–120 minutes (CTR Golden Window: 60–180 min)**, with full single-video book compilations capped at **360 minutes (6 hours max)**.

---

## User Review & Technical Architecture Update

> [!IMPORTANT]
> **Key Architecture Decisions (Incorporating Review & Technical Calibrations):**
> 1. **Primary Product SKU (`night-complete`):** Single video per book (default 120 min, max 360 min). No 12-part series.
> 2. **NO Compression Ratio Squishing:** We preserve `sourceCompressionRatio: 0.39` (reading speed `cpm: 270`) so that narrated sentences maintain a relaxing, unhurried sleep ASMR pacing. We DO NOT force squishing `ratio` down to 0.13!
> 3. **Dual Adaptation Modes:**
>    * **A. `faithful-single` (짧은 고전, e.g. 노인과 바다형):** If $estFaithfulMinutes \le 180$, translate/adapt 100% of chapters into a single 60~180 min video.
>    * **B. `abridged-night` (장편 고전, e.g. 오만과 편견형):** If $estFaithfulMinutes > 180$, apply **Beat-Budget Keep-set Selection** (keep key plot spine scenes, e.g., 34% coverage for 360 min) and narrate selected scenes with unhurried sleep pacing. Includes explicit abridgement disclosure notice in description & intro.

---

## Dual-Mode Pipeline Architecture

```text
[Book Selection: e.g. gutenberg-1342 (오만과 편견)]
                        │
                        ▼
   [planNightComplete() Check: estFaithfulMinutes vs targetMinutes]
                        │
        ┌───────────────┴───────────────┐
        ▼                               ▼
 [Mode A: faithful-single]     [Mode B: abridged-night]
 (est <= 180 min)             (est > 180 min)
 • Coverage: 100%             • Beat Budget / Keep-Set Selection
 • Ratio: 0.39                • Coverage: targetMinutes / estFaithful
 • Single 60~180 min video    • Ratio: 0.39 (Keep unhurried sleep pacing)
                              • Single <= 360 min video + Disclosure Notice
```

---

## Technical Specifications & Parameters

| 항목 | 기존 (Series 중심) | 개정 `night-complete` (주력 SKU) | 비고 |
|---|---|---|---|
| **채널 포맷** | 12부작 18~24시간 충실 시리즈 | **단일 영상 1~3시간 (최대 6시간 완결)** | "하룻밤에 한 번에 듣는 고전" |
| **CTR 골든 타임** | 미반영 | **60분 ~ 180분 (기본 120분)** | 입문 시청자 및 야간 수면 최적화 |
| **최대 총 분량** | 420분 (7시간) | **360분 (6시간 하드 캡)** | `maxMinutes: 360`, `maxVideosPerBook: 1` |
| **낭독 속도 (cpm)** | 300 | **270 자/분** | 수면 낭독 표준 Pacing 통일 |
| **압축률 (`ratio`)** | 0.39 고정 | **0.39 고정 (Ratio squishing 금지)** | 장면 내 낭독 호흡은 항상 여유 유지 |
| **장편 처리 방식** | 12부 전 챕터 순차 직렬화 | **Beat/Chapter Keep-set (커버리지 축약)** | 핵심 서사 축 중심 선정 + 축약 고지 표기 |

---

## Detailed File Changes

### 1. Profile Policy (`config/profiles/sleep-classics.json`)

#### [MODIFY] [sleep-classics.json](file:///c:/Users/petbl/auto-video/config/profiles/sleep-classics.json)
```json
{
  "scriptMode": "adaptation",
  "adaptation": {
    "lengthPolicy": "night-complete",
    "floorMinutes": 60,
    "defaultTargetMinutes": 120,
    "maxMinutes": 360,
    "maxVideosPerBook": 1,
    "charsPerMinute": 270,
    "sourceCompressionRatio": 0.39,
    "sourceCompressionBounds": { "min": 0.32, "max": 0.48 },
    "faithfulSingleThresholdMinutes": 180,
    "abridged": {
      "enabled": true,
      "requireDisclosure": true
    }
  }
}
```

---

### 2. Planner & Chapterizer Logic (`chapterizer.mjs`)

#### [MODIFY] [chapterizer.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/corpus/chapterizer.mjs)
- Add `planNightComplete({ sourceChars, targetMinutes = 120, cpm = 270, faithfulRatio = 0.39 })`:
  ```js
  export function planNightComplete({ sourceChars, targetMinutes = 120, cpm = 270, faithfulRatio = 0.39 }) {
    const estFaithfulMin = (sourceChars * faithfulRatio) / cpm;
    if (estFaithfulMin <= 180) {
      return { mode: "faithful-single", sourceCompressionRatio: faithfulRatio, targetCoverage: 1.0 };
    }
    const targetCoverage = Math.min(1.0, (targetMinutes * cpm) / (sourceChars * faithfulRatio));
    return {
      mode: "abridged-night",
      sourceCompressionRatio: faithfulRatio,
      targetCoverage,
      targetTotalKoreanChars: Math.round(targetMinutes * cpm)
    };
  }
  ```

---

### 3. SEO & Disclosure Integration

#### [MODIFY] [seo-prompt-template.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/seo-prompt-template.mjs)
- For `abridged-night` mode, automatically inject explicit disclosure notice:
  `"본 영상은 하룻밤 사이에 편안히 감상하실 수 있도록 핵심 줄거리를 부드럽게 각색·압축한 수면 오디오북입니다."`

---

## Verification Plan

### Automated Tests
1. **`planNightComplete` Test:** `test/yadam/night-complete-planner.test.mjs`
   ```bash
   node --test test/yadam/night-complete-planner.test.mjs
   ```
   - Verifies short books yield `faithful-single` (coverage 1.0, ratio 0.39).
   - Verifies long books yield `abridged-night` with targetCoverage calculation and ratio $\ge$ 0.32.

### Manual Verification
1. **Console Check:**
   - Select `gutenberg-1342` in `http://127.0.0.1:8787`.
   - Verify plan outputs `abridged-night` with 120 min target and explicit disclosure notice.
