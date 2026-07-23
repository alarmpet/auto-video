# [Plan] Sleep Classics Max 6-Hour Duration Cap & YouTube Market Analysis Strategy

## Overview
This document specifies the technical design, policy update, market analysis, and adaptation ratio tuning to enforce a **Hard Upper Cap of Max 6 Hours Total Duration (Max 360 Minutes Total per Book)** for all Sleep Classics audiobook productions.

Based on industry research of high-performing YouTube audiobook channels and viewer retention metrics, long-form content achieves optimal views and click-through rates (CTR) in the **60-min to 180-min single episode window**, with full multi-part book compilations capping out at **360 minutes (6 hours max)**.

---

## User Review Required

> [!IMPORTANT]
> **Key Policy Shift & Rules:**
> 1. **Hard Upper Cap:** Total duration per book across all parts is strictly capped at **Max 360 Minutes (6 Hours Total)**. (Previously up to 24 hours across 12 parts).
> 2. **Part Count:** Each book adaptation will yield **1 to 3 parts maximum** (e.g., 2 parts x 120 min = 4 hrs, or 3 parts x 120 min = 6 hrs).
> 3. **Dynamic Compression Ratio:** `chapterizer.mjs` will dynamically adjust the adaptation compression ratio based on source word count so that voluminous novels (e.g., 60-chapter books) naturally fit within the 6-hour ceiling without losing story coherence.

---

## YouTube Audiobook Competitor & Market Analysis Summary

| 분석 항목 | 유튜브 시장 수치 및 트렌드 | Sleep Classics 파이프라인 반영 |
|---|---|---|
| **골든 분량 (Golden Duration)** | **60분 ~ 180분 (1~3시간)** 영상이 가장 높은 클릭률(CTR)과 입문 시청자 수집 효과 창출 | 기본 파트 길이를 **90분 ~ 120분**으로 설정하여 높은 CTR 유지 |
| **완통본 상한 (Full Edition Cap)** | **4시간 ~ 6시간 (240분~360분)** 통본 영상이 심야 올나잇 시청자 유지의 최대 효과점 | 전체 도서 총 분량을 **최대 6시간(360분, 1~3부작)**으로 제한 |
| **인기 장르 Top 3** | 1. 서정적 힐링 고전 소설 (오만과 편견, 키다리 아저씨)<br>2. 철학적 동화 (어린 왕자, 앨리스)<br>3. 나직한 추리/모험 (셜록 홈즈) | PD 도서 추천 알고리즘(`recommendBooks`)에서 수면 적합도 상위 랭크 |
| **저작권 클리어런스** | 시중 한국어 번역본 낭독 시 100% 저작권 침해. **PD 원문 직접 AI 재번역 필수** | Gutenberg 원어 원문 direct LLM 각색 + `pd-license-gate.mjs` 고지 자동 표기 |

---

## Proposed System Changes & File Map

```
  [Book Selection: e.g. gutenberg-1342 (오만과 편견)]
                         │
                         ▼
   [chapterizer.mjs: Dynamic Compression Ratio Calculation]
   (Calculates Target Compression to ensure Total Minutes <= 360 min)
                         │
                         ▼
   [Part Distribution: 1~3 Parts Maximum (e.g., 2 Parts x 120 min = 240 min)]
                         │
                         ▼
   [sleep-classics-adapt.mjs & Generator]
   (Generates script.json within max 6-hour limit)
```

---

## Detailed Implementation Steps

### 1. Update Profile Policy (`config/profiles/sleep-classics.json`)

#### [MODIFY] [sleep-classics.json](file:///c:/Users/petbl/auto-video/config/profiles/sleep-classics.json)
- Set hard upper bound:
  ```json
  {
    "targetMinutes": {
      "min": 60,
      "default": 120,
      "maxBookTotalMinutes": 360,
      "maxPartsPerBook": 3
    }
  }
  ```

---

### 2. Dynamic Compression Ratio in Chapterizer

#### [MODIFY] [chapterizer.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/corpus/chapterizer.mjs)
- Add `calculateTargetCompressionRatio({ sourceChars, targetTotalMinutes = 360 })`:
  - Dynamically scales source compression ratio so total estimated output characters never exceed 6 hours of audio reading time (`360 min * 300 chars/min = 108,000 chars`).
  - Ensures even 150,000-word classic novels fit within 1 to 3 parts (Max 6 hours total).

---

### 3. Generator & Console Integration

#### [MODIFY] [sleep-classics-adapt.mjs](file:///c:/Users/petbl/auto-video/scripts/sleep-classics-adapt.mjs)
- Enforce `--max-total-minutes 360` parameter limit.

#### [MODIFY] [sc-console.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/dashboard/sc-console.mjs)
- Update console UI options: Part buttons capped at **Part 1, Part 2, Part 3** (Total Max 6h).

---

## Verification Plan

### Automated Tests
1. **Chapterizer Duration Cap Test:** `test/yadam/chapterizer-duration-cap.test.mjs`
   ```bash
   node --test test/yadam/chapterizer-duration-cap.test.mjs
   ```
   - Verifies that large texts (100k+ words) produce chapter maps with total duration $\le$ 360 minutes and total parts $\le$ 3.

### Manual Verification
1. **Console Check:**
   - Select `gutenberg-1342` in `http://127.0.0.1:8787`.
   - Verify that total generated parts are capped at 1~3 parts (Max 6 hours total).
