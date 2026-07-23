# [Plan] Adult Bedtime Fairy Tales & Folklore: Modern Comfort Reinterpretation Engine Plan

## Overview
This document specifies the technical design, prompt strategies, pacing profiles, and script adaptation pipeline for **expanding short fairy tales, fables, and folklore (민담/동화) into single-story 45~90 minute adult bedtime audiobooks** (`sleep-folklore-healing` profile).

Rather than compiling 10 short 5-minute stories into a hurried list, this strategy takes a single iconic tale (e.g., 《콩쥐팥쥐》, 《흥부놀부》, 《선녀와 나무꾼》, 《이솝우화》) and enriches it with:
1. **Sensory & Atmospheric Expansion (감각적 풍경 & 앰비언트 묘사):** Night winds, warm lamplight, forest whispers, and starlight.
2. **Inner World & Healing Empathy (내면 심리 & 따뜻한 위로):** Adult struggles, solitude, healing, and gentle hope.
3. **Pacing Expansion (45~90 min Single Video):** Expanding 1,500-word short stories into ~10,000~18,000 word immersive bedtime scripts at relaxing pacing (`cpm: 240`).

---

## User Review Required

> [!IMPORTANT]
> **Key Strategic Principles (어른을 위한 수면 동화 각색 원칙):**
> 1. **Target Duration:** Single story **45~90 minutes** (Golden Sleep Window).
> 2. **Tone & Emotion:** Warm, empathetic, comforting, non-violent, soothing ("지친 하루의 끝, 마음을 안아주는 이야기").
> 3. **Sensory Scene Expansion Ratio:** Original text x 3.0~4.0 expansion factor through rich scene description, inner monologue, and peaceful ambient setting.

---

## Proposed Pipeline & Architecture

```text
               ┌────────────────────────────────────────────────────────┐
               │  Short Folklore Source Text (e.g., 콩쥐팥쥐 1,500자)   │
               └───────────────────┬────────────────────────────────────┘
                                   │
                                   ▼
        [Modern Comfort Reinterpretation Engine (chapterizer.mjs)]
       - Expands scenes into 4 Atmospheric Acts (입문-심화-위로-완결)
       - Infuses Sensory Ambient Description (달빛, 바람, 나뭇잎)
       - Emphasizes Inner Psychology & Healing Empathy
                                   │
                                   ▼
            [Pacing Regulator: cpm 240 / 45~90 Min Single Video]
                                   │
                                   ▼
              [YouTube SEO & Marketing Generator (sc/seo)]
     - Title: "🌙 [수면동화] 지친 당신의 밤을 안아주는 콩쥐 이야기 (45분)"
     - Thumbnail: "오늘 밤은 편히 쉬세요 · 어른을 위한 동화"
                                   │
                                   ▼
              [Supertonic Bedtime Voice (Speed 0.88, Soft)]
```

---

## Detailed Component Specifications

### 1. New Profile Config

#### [NEW] [config/profiles/sleep-folklore-healing.json](file:///c:/Users/petbl/auto-video/config/profiles/sleep-folklore-healing.json)
- Profile tailored for adult bedtime fairy tale adaptation:
  - `lengthPolicy`: `"healing-expansion"`
  - `floorMinutes`: `45`
  - `defaultTargetMinutes`: `60`
  - `maxMinutes`: `90`
  - `charsPerMinute`: `240` (Slow, gentle reading speed)
  - `adaptation`:
    - `sensoryExpansionRatio`: `3.5`
    - `emotionalTone`: `"comfort_empathy_healing"`
    - `prohibitedElements`: `["gratuitous_violence", "abrupt_screams", "harsh_villainy"]`

---

### 2. Adaptation Prompt Template

#### [NEW] [prompts/sleep-classics/folklore-healing-prompt.md](file:///c:/Users/petbl/auto-video/prompts/sleep-classics/folklore-healing-prompt.md)
Prompt guidelines for LLM engine to expand short folklore:
- **Act 1: 서막 (Warm Evening Setting):** Describe the village, twilight sky, and calm mood.
- **Act 2: 시련과 고독 (Empathy with Struggle):** Deepen the protagonist's inner feelings with gentle empathy.
- **Act 3: 조용한 조력과 위로 (Quiet Comfort & Solace):** Nature's help, quiet moments of relief.
- **Act 4: 평온한 완결 (Peaceful Conclusion & Goodnight Wish):** Closing with a serene, relaxing blessing.

---

### 3. SEO Prompt & Console Integration

#### [MODIFY] [scripts/lib/yadam/seo-prompt-template.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/seo-prompt-template.mjs)
- Add adult bedtime fairy tale title generators:
  - *"🌙 [어른을 위한 수면동화] 지친 마음에 전하는 콩쥐 이야기 (60분 수면 낭독)"*
  - *"🕯️ 생각이 많은 밤, 마음이 편안해지는 흥부전 이야기"*

#### [MODIFY] [scripts/dashboard/public/index.html](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/index.html)
- Add profile dropdown selection: `수면 클래식 ( Sleep Classics )` vs `어른을 위한 힐링 동화 ( Sleep Folklore Healing )`.

---

## Verification Plan

### Automated Tests
1. **Folklore Expansion Planner Test:** `test/yadam/sleep-folklore-healing.test.mjs`
   ```bash
   node --test test/yadam/sleep-folklore-healing.test.mjs
   ```
   - Verifies 3.5x sensory expansion calculation for short text.
   - Verifies target duration constraints (45~90 minutes).

### Manual Verification
1. **Run Adaptation Test:**
   - Execute `node scripts/sleep-classics-adapt.mjs --book ko-봄봄 --profile sleep-folklore-healing --minutes 60`.
   - Verify script is enriched with warm sensory descriptions and inner monologues.
2. **Console UI Verification:**
   - Select `ko-봄봄` or `ko-운수-좋은-날` in SC Console, click **`🚀 YouTube SEO 메타데이터 생성`**.
   - Verify generated titles display adult bedtime comfort branding!
