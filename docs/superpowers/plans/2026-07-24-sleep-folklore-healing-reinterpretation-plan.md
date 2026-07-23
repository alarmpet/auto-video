# [Plan] Adult Bedtime Fairy Tales & Folklore: Modern Comfort Reinterpretation Engine Plan (Revised)

## Overview
This revised document specifies the technical design, prompt strategies, pacing profiles, and script adaptation pipeline for **SKU-B: Adult Bedtime Fairy Tales & Folklore Healing Retelling (`sleep-folklore-healing`)**.

This SKU complements the main `Sleep Classics` channel line (SKU-A) by taking iconic short fairy tales, fables, and folklore (e.g. 《콩쥐팥쥐》, 《흥부놀부》, 《선녀와 나무꾼》, 《이솝우화》) and enriching them into **45~90 minute single-story adult bedtime audiobooks** through:
1. **4-Act Beat Expansion Planner (`beat-expansion-planner.mjs`):** 서막 (18%), 시련·공감 (32%), 조용한 위로 (30%), 평온한 완결 (20%).
2. **Sensory & Atmospheric Description (감각적 풍경 & 앰비언트 묘사):** Night winds, warm lamplight, forest whispers, and starlight.
3. **Inner World & Healing Empathy (내면 심리 & 따뜻한 위로):** Solitude, empathy, gentle hope, and non-violent softening (`sanitizePolicy`).
4. **Retelling Disclosure & Safety Guardrails:** Clear attribution notice (*"전통 민담 모티프 기반 수면 힐링 재해석 낭독"*) and zero medical/therapeutic claims.

---

## User Review & Architecture Integration

> [!IMPORTANT]
> **Key Strategic & Engineering Principles (Incorporating Review Feedback):**
> 1. **SKU Separation:** SKU-A (`sleep-classics`, faithful 60~180 min, max 360 min) vs **SKU-B (`sleep-folklore-healing`, 45~90 min retelling)**.
> 2. **Dedicated Beat Expansion Planner (DO NOT Reuse `chapterizer`):** Expansion is handled by a dedicated 4-Act Beat Planner (`beat-expansion-planner.mjs`) rather than modifying the deterministic compression `chapterizer.mjs`.
> 3. **Dynamic Expansion Calculation:** `targetChars = targetMinutes * charsPerMinute` (at `cpm: 240`). Minimum source size requirement: `minSourceChars: 2,500` to ensure deep, meaningful story substance.
> 4. **Dedicated Prompt Pack:** `prompts/sleep-folklore-healing/` (Existing `prompts/sleep-classics/chapter-adapt.md` remains untouched).
> 5. **Healing QA & Medical Guardrails:** Strict filter for medical/therapeutic claims (`filterForbiddenEfficacyClaims`), ensuring warm, relaxing sleep-friendly language.

---

## Proposed Pipeline & Architecture

```text
               ┌────────────────────────────────────────────────────────┐
               │  Short Folklore Source Text (minSourceChars: 2,500자)   │
               └───────────────────┬────────────────────────────────────┘
                                   │
                                   ▼
               [Healing Suitability & Sanitize Gate]
       - Filters violence/abrupt screams -> Softens into gentle themes
                                   │
                                   ▼
            [4-Act Beat Expansion Planner (beat-planner.mjs)]
       - Act 1: 서막 (Warm Evening & Ambient Setting - 18%)
       - Act 2: 시련과 고독 (Empathy & Solitude - 32%)
       - Act 3: 조용한 조력과 위로 (Solace & Nature's Relief - 30%)
       - Act 4: 평온한 완결 (Peaceful Conclusion & Goodnight Wish - 20%)
                                   │
                                   ▼
        [Pacing Regulator: targetChars = targetMin * 240 cpm]
                                   │
                                   ▼
               [Dedicated Healing QA (runHealingQa)]
       - Checks beat coverage, sleep tone, zero medical claims
                                   │
                                   ▼
            [Retelling Disclosure & YouTube SEO Generator]
     - Title: "🌙 [수면동화] 지친 당신의 밤을 안아주는 콩쥐 이야기 (60분)"
     - Notice: "본 영상은 전통 민담 모티프를 바탕으로 한 수면 힐링 재해석 오디오북입니다."
```

---

## Phased Implementation Milestones

| Phase | Component | Key Deliverables |
|---|---|---|
| **M0** | Profile & Disclosure Spec | `config/profiles/sleep-folklore-healing.json` + `buildRetellingDisclosureNotice` |
| **M1** | 4-Act Beat Expansion Planner | `scripts/lib/yadam/corpus/beat-expansion-planner.mjs` + unit tests |
| **M2** | Dedicated Prompt Pack & Healing QA | `prompts/sleep-folklore-healing/` + `runHealingQa()` |
| **M3** | CLI `--profile` & Strategy Wiring | `sleep-classics-adapt.mjs` `--profile` strategy pattern support |
| **M4** | Console Dropdown & SEO Generator | SC Console UI profile toggle + SEO metadata retelling pack |

---

## Detailed Component Specifications

### 1. New Profile Config

#### [NEW] [config/profiles/sleep-folklore-healing.json](file:///c:/Users/petbl/auto-video/config/profiles/sleep-folklore-healing.json)
```json
{
  "profileId": "sleep-folklore-healing",
  "scriptMode": "adaptation",
  "adaptation": {
    "lengthPolicy": "healing-expansion",
    "bodyStyle": "motif-faithful-healing-expansion",
    "floorMinutes": 45,
    "defaultTargetMinutes": 60,
    "maxMinutes": 90,
    "charsPerMinute": 240,
    "minSourceChars": 2500,
    "maxAllowedExpansion": 12.0,
    "actWeights": [0.18, 0.32, 0.30, 0.20],
    "prohibitedElements": ["gratuitous_violence", "abrupt_screams", "harsh_villainy", "medical_claim"],
    "requireBeatCoverage": true,
    "requireChapterCoverage": false,
    "disclosure": "retelling"
  },
  "codex": { "promptPack": "prompts/sleep-folklore-healing" },
  "scriptQa": { "profile": "healing-expansion" }
}
```

---

### 2. 4-Act Beat Expansion Planner

#### [NEW] [scripts/lib/yadam/corpus/beat-expansion-planner.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/corpus/beat-expansion-planner.mjs)
- Calculates target character budgets for 4 acts:
  `targetChars = targetMinutes * charsPerMinute`
  - Act 1 (서막): `targetChars * 0.18`
  - Act 2 (시련과 고독): `targetChars * 0.32`
  - Act 3 (조용한 조력과 위로): `targetChars * 0.30`
  - Act 4 (평온한 완결): `targetChars * 0.20`

---

### 3. Retelling Disclosure & SEO Template

#### [MODIFY] [scripts/lib/yadam/seo-prompt-template.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/seo-prompt-template.mjs)
- Add `buildRetellingDisclosureNotice()`:
  > *"본 영상은 전래 동화·민담 모티프를 바탕으로 지친 하루 끝에 따뜻한 위로와 편안한 수면을 드릴 수 있도록 감성적으로 재해석한 힐링 오디오북입니다."*

---

## Verification Plan

### Automated Tests
1. **Beat Expansion Planner Test:** `test/yadam/beat-expansion-planner.test.mjs`
   ```bash
   node --test test/yadam/beat-expansion-planner.test.mjs
   ```
   - Verifies 4-act character budget allocation at 240 cpm.
   - Verifies `minSourceChars` validation.

### Manual Verification
1. **Adaptation Dry-Run:**
   - Execute `node scripts/sleep-classics-adapt.mjs --book ko-봄봄 --profile sleep-folklore-healing --minutes 60 --dry`.
   - Verify 4-act beat structure and retelling disclosure.
