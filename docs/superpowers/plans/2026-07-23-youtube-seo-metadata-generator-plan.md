# [Plan] YouTube SEO Metadata & Marketing Copy Generator Plan

## Overview
This document specifies the technical design, prompt engineering, algorithm research, and UI integration for the **YouTube SEO Metadata & Marketing Copy Generator (유튜브 SEO 및 현대적 재해석 메타데이터 자동 생성기)**.

When a user selects a book in the Sleep Classics Console (`http://127.0.0.1:8787`) and clicks **`[🚀 YouTube SEO 메타데이터 생성]`**, the system uses YouTube 2026 Algorithm & SEO optimization guidelines to generate a complete marketing package (CTR Titles, Video Description, Thumbnail Headlines, Tags, Hashtags, and Public Domain License Statements).

---

## User Review Required

> [!IMPORTANT]
> **Key Value Proposition & Features:**
> 1. **1-Click Generation:** Single click on `[🚀 YouTube SEO 메타데이터 생성]` triggers LLM prompt synthesis based on 2026 YouTube algorithm guidelines.
> 2. **5-Element Marketing Package:**
>    * **Titles (제목 3종):** 감성 수면 유도형 / 현대적 재해석 서사형 / 극저자극 ASMR형.
>    * **Description (영상 설명):** 상단 3줄 핵심 노출 + 현대적 줄거리 요약 + 챕터 타임스탬프 + 저작권 공고.
>    * **Thumbnail Headlines (썸네일 문구 3종):** 클릭률(CTR) 극대화 헤드라인.
>    * **Tags (태그 500자):** 검색어 쉼표 구분 태그.
>    * **Hashtags (해시태그 5개):** 영상 상단 노출용 핵심 해시태그.
> 3. **1-Click Copy:** Each section features a `[📋 복사]` button for seamless pasting directly into YouTube Studio!

---

## YouTube 2026 Algorithm & SEO Research Summary

| SEO 요소 | 유튜브 2026 알고리즘 반영 핵심 가이드라인 | 시스템 구현 반영 |
|---|---|---|
| **제목 (Title)** | 전반부 50자 이내에 핵심 검색 키워드(`[책제목]`, `수면 오디오북`, `꿀잠`) 배치. 과도한 어그로 지양 | 3가지 타겟별(수면유도, 명작재해석, ASMR) 60자 이내 고CTR 제목 조합 생성 |
| **설명란 (Description)** | 상단 3줄(더보기 전)에 핵심 의도 수록, 챕터 타임라인 표기로 시청 지속 시간 향상 | 상단 3줄 훅 + 3줄 현대적 줄거리 요약 + 타임스탬프 틀 + PD 저작권 표기 자동 조합 |
| **썸네일 문구** | 이미지 내 텍스트 가독성 극대화 (메인 문구 + 보조 설명 2줄 구조) | 시각적 편안함을 주는 직관적 썸네일 카피 문구 3세트 추천 |
| **태그 (Tags)** | 검색 기여도 5% 수준이나 오탈자 및 세부 연관 검색어 카테고리 분류에 유용 | 500자 이내 쉼표 구분 검색 키워드 묶음 생성 |
| **해시태그** | 상단 3~5개만 노출. 15개 초과 시 노출 제재 | `#수면오디오북 #오디오북 #수면소설 #꿀잠 #고전문학` 등 5개 엄선 |

---

## Proposed System Architecture & File Structure

```
  [User Action: Click 🚀 YouTube SEO 메타데이터 생성]
                         │
                         ▼
     [POST /api/actions/sc/generate-seo-metadata]
                         │
                         ▼
  [scripts/lib/yadam/seo-prompt-template.mjs]
 (Applies 2026 YouTube SEO prompt template + book metadata)
                         │
                         ▼
   [LLM Engine: codex / claude / grok / antigravity / ollama]
                         │
                         ▼
 [JSON Response Payload: Titles, Description, Thumbnail, Tags, Hashtags]
                         │
                         ▼
    [Dashboard UI: 📋 SEO 메타데이터 결과 패널]
   (Displays structured output with 1-click Copy buttons)
```

---

## Detailed File Changes

### 1. SEO Prompt Template & Prompt Engineering

#### [NEW] [scripts/lib/yadam/seo-prompt-template.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/seo-prompt-template.mjs)
- Contains structured prompt compiler that formats book title, author, category, duration, and target audience into a highly optimized LLM prompt.
- Returns strict JSON schema for robust parsing:
  ```json
  {
    "titles": [
      { "type": "sleep", "title": "잠 안 오는 밤, 마음을 적시는 [책 제목] | 수면 오디오북" },
      { "type": "modern", "title": "[책 제목] - 시대를 뛰어넘는 인생의 지혜 | 고전 오디오북" },
      { "type": "asmr", "title": "스르륵 잠드는 [책 제목] 낭독 | 귓속말 수면 소설" }
    ],
    "description": "...",
    "thumbnailCopies": [
      { "main": "생각이 너무 많은 밤에", "sub": "10분 안에 꿀잠 보장" }
    ],
    "tags": "오디오북, 수면오디오북, ...",
    "hashtags": ["#수면오디오북", "#오디오북", "#수면소설", "#꿀잠", "#고전문학"]
  }
  ```

---

### 2. Backend API Endpoint

#### [MODIFY] [sc-console.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/dashboard/sc-console.mjs)
- Add `generateSeoMetadata({ workspaceRoot, bookId, engine })`:
  - Fetches book metadata from PD catalog.
  - Compiles SEO prompt.
  - Calls selected LLM engine.
  - Returns parsed JSON response payload.

#### [MODIFY] [yadam-dashboard-server.mjs](file:///c:/Users/petbl/auto-video/scripts/yadam-dashboard-server.mjs)
- Expose `POST /api/actions/sc/seo-metadata` route.

---

### 3. Dashboard Web UI Integration

#### [MODIFY] [index.html](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/index.html)
- Add **`[🚀 YouTube SEO 메타데이터 생성]`** button in Section ①/②.
- Add collapsible **📋 YouTube SEO & 마케팅 패널**:
  - Title cards with `[복사]` button.
  - Description textarea with `[복사]` button.
  - Thumbnail copy cards with `[복사]` button.
  - Tags input with `[복사]` button.

#### [MODIFY] [sc-console.js](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/sc-console.js)
- Handle button click, call `/api/actions/sc/seo-metadata`, render formatted cards, and handle 1-click clipboard copying.

---

## Verification Plan

### Automated Tests
1. **SEO Prompt Compiler Test:** `test/yadam/seo-prompt.test.mjs`
   ```bash
   node --test test/yadam/seo-prompt.test.mjs
   ```
   - Verifies prompt generation with various book inputs (`gutenberg-1342`, `aesop-fables`).
   - Verifies JSON output validation.

### Manual Verification
1. **Dashboard Execution:**
   - Select book `gutenberg-1342` (오만과 편견) on `http://127.0.0.1:8787`.
   - Click `[🚀 YouTube SEO 메타데이터 생성]`.
   - Verify generated Titles, Description, Thumbnail copies, Tags, and Hashtags appear.
   - Test clicking `[📋 복사]` and verify clipboard content.
