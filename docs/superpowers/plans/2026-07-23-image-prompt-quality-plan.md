# Image Prompt Quality Plan — 캐릭터 이름 이원화(한글 음성/영문 시트)와 외형 차별화

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 자막·TTS는 지금처럼 한글 캐릭터명을 그대로 쓰되, 캐릭터 시트·장면 시트(이미지 프롬프트)는 로마자 영문명을 일관되게 쓰고, 등장 캐릭터들의 외형이 스토리마다 자동으로 확실히 차별화되도록 이미지 프롬프트 파이프라인을 고친다. 코드베이스 정밀 조사 중 발견된 스타일 오염 버그, 프롬프트 이중 조립 버그, 조연 레퍼런스 미업로드 버그를 함께 해결한다.

**Architecture:** 결정적 코드가 차별화 축(Axis)과 이름 매핑(Gloss & Romanization)을 소유하고, 로컬 Ollama(토큰 0, `gemma4:12b` 잠긴 digest)는 그 축 안에서 상세 묘사(Visual detail)만 채운다. 외부 구독 CLI 토큰은 쓰지 않는다. 자막/TTS 경로(`script-scenes.json`의 `sourceText` → TTS/자막)는 이 계획에서 한 줄도 건드리지 않는다 — 한글 이름 유지는 "아무것도 안 바꾸는 것"으로 달성된다.

**Tech Stack:** Node.js ESM, `node:test`, 기존 `name-bank`, `story-bible`, `prompt-compiler`, `scene-visual-binding`, `ollama-prompt-author`, `provider-production` 모듈, Google Flow live 이미지 경로.

---

## 코드베이스 & 워크플로우 정밀 진단 (2026-07-23 조사 결과)

### A. 이름 처리 — 반은 되어 있고, 반은 구멍

| # | 발견 | 위치 | 판정 |
|---|---|---|---|
| A1 | **한글 완전 제거는 작동함:** `sanitizeVisualPromptText`가 한글 런을 전부 삭제하고, `compileImageRequest` 마지막에 한 번 더 제거. 자막/TTS는 `sourceText`를 그대로 쓰므로 한글 유지됨 | [prompt-compiler.mjs:53-68](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/prompt-compiler.mjs#L53-L68) | ✅ 유지 |
| A2 | **영문명 필드 및 핸들 부재:** story-bible 캐릭터 스키마에 한글 `name`만 존재하며 로마자 필드가 없음. 시트/프롬프트는 사람이 읽기 힘든 `charId`(`name-commoner-male-003`)나 특정 한글 하드코딩 핸들을 `@멘션` 및 디렉토리명으로 사용 | [story-bible.schema.json](file:///c:/Users/petbl/auto-video/schemas/yadam/story-bible.schema.json), [yadam-author-identity-prompts.mjs:123](file:///c:/Users/petbl/auto-video/scripts/yadam-author-identity-prompts.mjs#L123) | ❌ 구조 개선 필요 |
| A3 | **한글 치환 순서 부재로 인한 문장 파괴:** 한글 이름을 **영어 치환 없이 삭제**만 수행하므로, 내러티브/액션 텍스트가 `"석주가 판술을 노려본다"` → `" glares at "` 식으로 주어·목적어가 소실된 채 프롬프트에 유입됨 | [prompt-compiler.mjs:64](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/prompt-compiler.mjs#L64), [scene-visual-binding.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/scene-visual-binding.mjs) | ❌ 주요 디펜스 부재 |
| A4 | **하드코딩 매핑 맵:** 유일한 한글→로마자 매핑(`pansul/seokju/yeonhwa/okbun/yunjae/myeonggyu`)이 **특정 스토리 6명에 하드코딩**되어 일반화되지 않음 | [yadam-lock-identity-differentiation.mjs:210](file:///c:/Users/petbl/auto-video/scripts/yadam-lock-identity-differentiation.mjs#L210) | ❌ 일반화 필요 |
| A5 | **Name Bank 로마자 부재:** name-bank 267개 항목에 `roman` (로마자) 필드가 없음 (`id/spokenForm/gender/classId`만 존재) | [name-bank.v1.json](file:///c:/Users/petbl/auto-video/data/yadam/reference/name-bank.v1.json) | ❌ 데이터 확충 필요 |

### B. 캐릭터 외형 차별화 — 수동 땜질만 있고 자동화 없음

| # | 발견 | 위치 | 판정 |
|---|---|---|---|
| B1 | **캐릭터 고립 작성으로 인한 대비 불능:** `authorIdentityFields(c)`가 캐릭터를 1명씩 고립 호출. 프롬프트 시스템 지침에는 대비가 강조되지만 LLM이 타 캐릭터 정보를 받지 못해 실제 차별화를 보장할 수 없음 | [yadam-author-identity-prompts.mjs:84](file:///c:/Users/petbl/auto-video/scripts/yadam-author-identity-prompts.mjs#L84), [ollama-prompt-author.mjs:126](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/ollama-prompt-author.mjs#L126) | ❌ 구조 결함 |
| B2 | **차별화 스펙 하드코딩:** 나이대/체형/얼굴/머리/의상색/소품/대비노트 스펙(`DIFF_SPECS`)이 특정 스토리 6명 charId에만 지정되어, 신규 잡 캐릭터는 `no_spec`으로 폴백됨 | [yadam-lock-identity-differentiation.mjs:22-99](file:///c:/Users/petbl/auto-video/scripts/yadam-lock-identity-differentiation.mjs#L22-L99) | ❌ 일반화 안 됨 |
| B3 | **결정적 차별화 축 할당기 부재:** 서로 겹치지 않는 나이대·체격·의상 색군을 자동으로 배정하는 결정적 파이프라인 레이어가 없음 | (부재) | ❌ 신규 구축 |
| B4 | **캐릭터 시트간 유사도 QA 부재:** `assessIdentityImage`는 규격/용량/워터마크만 검사하고, 비전 크리틱은 후보-자기참조만 판정하여 **시트간 비교 QA가 아예 없음** | [slot-image-quality.mjs:157](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/slot-image-quality.mjs#L157), [ollama-vision-critic.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/ollama-vision-critic.mjs) | ❌ QA 공백 |
| B5 | **장면 생성 시 조연 레퍼런스 미업로드 (핵심 버그):** `compileImageRequest`는 `castOnFrame` (최대 3명)에 맞춰 `"Image 1/2/3 is ... ref photo N"` 라벨을 프롬프트에 형성하지만, [provider-production.mjs:87-100](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/provider-production.mjs#L87-L100)은 **focal 1명의 identity.png만 업로드**함. 라벨이 존재하지 않는 참조를 가리켜 조연 정체성 파괴 및 인물간 상호 닮음 버그 발생 | [prompt-compiler.mjs:352-359](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/prompt-compiler.mjs#L352-L359) vs [provider-production.mjs:87-100](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/provider-production.mjs#L87-L100) | ❌ 핵심 파이프라인 버그 |
| B6 | **Story Bible 외형 요구 지침 부재:** story-bible 작성 프롬프트에 말투 규칙은 포함되었으나 캐릭터 외형 차별화 요구가 없어 description이 단순해지기 쉬움 | [story-bible.md](file:///c:/Users/petbl/auto-video/prompts/yadam/story-bible.md) | △ 수정 필요 |

### C. 프롬프트 파이프라인 일반 버그 (조사 중 발견)

| # | 발견 | 위치 | 판정 |
|---|---|---|---|
| C1 | **"biblical history style" 오염:** `autofixStyle`이 `/biblical\|scripture\|historical\|illustrative/` 미포함 프롬프트에 `"Warm illustrative biblical history style"`을 자동 첨부. 프로덕션 SLIM 스타일 블록(`K_WEBTOON_STYLE_BLOCK_SLIM`)에 이 4단어가 없어 **모든 Flow 장면 프롬프트에 성경 풍 스타일 문구가 오염 유입**되고 있음 | [prompt-safety.mjs:22-24](file:///c:/Users/petbl/auto-video/scripts/lib/providers/google-flow/prompt-safety.mjs#L22-L24), [style-lock.mjs:17-18](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/style-lock.mjs#L17-L18) | ❌ 즉시 수정 |
| C2 | **프롬프트 이중 조립:** `compileImageRequest`가 정밀 조립·검증 완료한 `positivePrompt`를 [provider-production.mjs:105](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/provider-production.mjs#L105)에서 `buildStyledScenePrompt`로 다시 감쌈. 스타일 블록 중복, appearanceAnchors 중복, `@charId` 멘션 중복 및 길이 제한/금지어 검증 우회 발생 | [provider-production.mjs:101-109](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/provider-production.mjs#L101-L109) | ❌ 구조 수정 |
| C3 | **Provider 경로 QA 위조 셸 확인:** provider 실행 경로에서 크리틱 점수를 `model: "skipped-provider-path"`로 8점 "pass" 위조 기록하는 부분의 승격 동작 검증 | [provider-production.mjs:12-59](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/provider-production.mjs#L12-L59) | ⚠️ 검증 필요 |

---

## Global Constraints

- **자막·TTS 경로는 수정 금지:** 한글 이름 이원화의 "한글 쪽"은 현행 유지(`sourceText` 건드리지 않음)로 달성한다.
- **외부 구독 CLI 토큰 사용 금지:** LLM 작업은 전부 로컬 Ollama(`gemma4:12b`, 잠긴 digest, 토큰 0)로 수행하고, 차별화 축·이름 매핑·검증은 결정적 코드가 소유한다.
- **기존 인프라 준수:** `remaining-work-plan`의 산출물(라우트 정책, GPU lease, 체크포인트)을 재사용하며 새 동시성 프리미티브를 추가하지 않는다.
- **하드코딩의 안전한 강등:** 기존 하드코딩(`DIFF_SPECS`, `KO_VISUAL_GLOSS`, handle 맵 등)은 **삭제하지 않고 일반화 계층의 시드/오버라이드로 강등**하여 실행 중인 잡과의 호환성을 보존한다.
- **개발 규칙:** Task당 RED/GREEN 1회, 커밋 1회. dirty 파일과 겹칠 경우 index-only 스테이징 적용.

---

### Task 1: "biblical history" 스타일 오염 제거 (C1)

**Files:**
- Modify: `scripts/lib/providers/google-flow/prompt-safety.mjs`
- Test: `test/yadam/prompt-safety.test.mjs` (create)

**Steps:**

- [x] **Step 1 (RED):** `autofixStyle(K_WEBTOON_STYLE_BLOCK_SLIM + ", setting: village lane")` 결과에 `biblical` 문구가 포함되지 않는지 검증하는 테스트 작성; `prepareFlowPrompt` 기본 tier 경유 테스트 및 compact-safe/ultra-safe 동작 유지 테스트 포함.
- [x] **Step 2 (GREEN):** 스타일 인지 regex를 `/biblical|scripture|historical|illustrative|webtoon|manhwa|illustration/i`로 확장하고, 스타일 미검출 시 자동 첨부 문구를 프로필 중립적 표현(`"figurative illustration style, non-photorealistic"`)으로 교체. `compact-safe` retry 문구도 동일하게 정리.
- [x] **Step 3:** `node --test test/yadam/prompt-safety.test.mjs` 실행 후 커밋: `fix: remove biblical style contamination from flow prompts`.

---

### Task 2: 프롬프트 단일 권위 + 전체 캐스트 레퍼런스 업로드 (C2 + B5)

**Files:**
- Modify: `scripts/lib/yadam/images/provider-production.mjs`
- Test: `test/yadam/provider-production.test.mjs` (create or extend)

**Interfaces:**
- `compileImageRequest`에서 생성한 `positivePrompt`가 **재조립 없이 그대로** Flow에 전달된다. 스타일·길이·금지어 게이트가 실제 전송 프롬프트를 완벽히 통제하게 된다.
- `referenceImages`는 `request.castOnFrame` 순서에 따라 **최대 3장**까지 구성: `castOnFrame[i]` → 업로드 순서 i → 프롬프트의 `"Image {i+1}"` 라벨과 1:1 정확히 일치. focal-only 폴백은 `castOnFrame`이 비어있을 때만 적용.

**Steps:**

- [x] **Step 1 (RED):**
  - 전달 프롬프트에 스타일 블록이 정확히 1회 등장하고 `request.positivePrompt`와 일치함을 단언.
  - castOnFrame 2명인 요청에서 `generateAsset`에 전달된 `referenceImages.length === 2`이고 순서가 `castOnFrame`과 동일함을 단언(mock provider 사용).
  - 참조 파일이 디스크에 없는 조연은 프롬프트 라벨과 업로드 대상에서 **동시에 탈락**함을 단언 (라벨만 남는 불일치 방지).
- [x] **Step 2 (GREEN):** `provider-production.mjs` 내 `buildStyledScenePrompt` 재조립 호출을 제거하고, `castOnFrame` 기반의 `referenceImages` 구성 및 누락 참조 시 라벨 정합성 로직을 적용.
- [x] **Step 3:** C3 검증 — provider 경로의 `passQaShell` 가짜 크리틱 기록이 이후 `image-service`의 실제 `evaluateVisualQa` 결과로 정당하게 **대체되는지** 확인 및 코드 내 정명 주석 기록.
- [x] **Step 4:** focused 테스트 + `image-service.test.mjs` 회귀 검증 후 커밋: `fix: single prompt authority and full cast references`.

---

### Task 3: 영문명 레지스트리 — 한글은 음성/자막에, 로마자는 시트에 (A2~A5)

**Files:**
- Modify: `data/yadam/reference/name-bank.v1.json` (267개 항목에 `roman` 필드 추가)
- Create: `scripts/lib/yadam/name-romanizer.mjs`
- Modify: `scripts/lib/yadam/story-bible-service.mjs` (캐릭터 생성 시 `englishName` 파생·저장)
- Modify: `schemas/yadam/story-bible.schema.json` (`englishName` optional 추가)
- Modify: `scripts/lib/yadam/images/prompt-compiler.mjs` (`sanitizeVisualPromptText` 내 이름 치환 단계 반영)
- Modify: `scripts/lib/yadam/images/scene-visual-binding.mjs` (액션/힌트 생성 시 이름 치환 적용)
- Test: `test/yadam/name-romanizer.test.mjs` (create)

**Interfaces:**
- `romanizeKoreanName(hangul)` — 개정 로마자 표기법(Revised Romanization) 기반 결정적 음절 변환기. `name-bank`의 `roman` 필드가 존재하면 해당 값 사용(수동 교정), 없으면 자동 변환.
- `buildNameGloss(characters)` → `[["석주","Seokju"],["판술","Pansul"],...]` — 성명(`fullIntroName`)과 이름(`regularSpokenForm`)을 긴 키 우선순위로 구성.
- `sanitizeVisualPromptText(raw, { nameGloss })` — **한글 제거(strip) 이전에** `nameGloss` 치환을 먼저 수행. 치환 후 남은 한글만 삭제.
- `@멘션`/`flowCharacterName`은 `charId` 대신 `englishName` 소문자 핸들(`pansul`)을 사용하며, 파일 경로(`chars/<charId>/`)는 기존 `charId` 구조를 유지하여 스토리지 호환성 확보.

**Steps:**

- [x] **Step 1 (RED):** 로마자 변환기 골든 테스트(판술→Pansul, 석주→Seokju, 막덕→Makdeok, 옥분→Okbun 등 15개 이상); nameGloss 치환이 한글 삭제보다 먼저 실행되어 `"석주가 판술을 노려본다"` → `"Seokju glares at Pansul"`과 같이 문맥 주어가 보존됨을 단언; 자막/TTS 경로(`script-scenes.json` sourceText)에는 영문명이 유입되지 않음을 단언.
- [x] **Step 2 (GREEN):** 변환기 모듈 구현, `name-bank` 267개 항목 `roman` 필드 일괄 부여, story-bible 서비스에서 `englishName` 자동 산출 및 프롬프트 컴파일러 치환 연동.
- [x] **Step 3:** `yadam-lock-identity-differentiation.mjs:210`의 하드코딩 handle 맵을 `englishName` 기반 참조로 교체(기존 맵은 폴백으로 강등).
- [x] **Step 4:** focused + `e2e-mock` 회귀 테스트 실행 후 커밋: `feat: english name registry for visual sheets`.

---

### Task 4: 결정적 차별화 축 할당기 + 캐스트 인지 정체성 작성 (B1~B3, B6)

**Files:**
- Create: `scripts/lib/yadam/images/differentiation-allocator.mjs`
- Create: `schemas/yadam/character-differentiation.schema.json`
- Modify: `scripts/yadam-author-identity-prompts.mjs`
- Modify: `scripts/lib/yadam/images/ollama-prompt-author.mjs` (`authorIdentityFields`에 `contrastContext` 입력 추가)
- Modify: `prompts/yadam/story-bible.md` (craft 규칙에 외형 차별화 지침 추가)
- Test: `test/yadam/differentiation-allocator.test.mjs` (create)

**Interfaces:**
- `allocateDifferentiationAxes({ characters, seed })` → 캐릭터별 `{ ageBand, build, faceShape, hairStyle, wardrobeColorFamily, silhouetteNote }` 반환. **결정적 보장:** 동일 성별·유사 비중 캐릭터 쌍은 `wardrobeColorFamily`와 `faceShape`가 절대로 중복되지 않음.
- 신분(class) 연동: `nobleman`은 silk/gat 계열 색군, `slave`는 worn earth-tone 계열 등으로 세분화.
- `authorIdentityFields(char, { contrastContext })` — 로컬 Ollama 호출 시 배정된 축(불변)과 타 캐릭터 축 요약을 함께 제공. LLM이 축 키워드를 누락할 경우 코드가 축 텍스트를 앵커로 강제 보존 (원문 유지 및 수리 원칙).
- `DIFF_SPECS`는 `charId` 일치 시 최우선 오버라이드로 강등.

**Steps:**

- [x] **Step 1 (RED):** 6인 캐릭터 픽스처 테스트: 모든 쌍의 `wardrobeColorFamily` 상이함·동일 성별 쌍의 `faceShape` 상이함·seed 고정 시 결정성·seed 변경 시 배정 변화 단언. LLM 키워드 누락 시 축 텍스트 폴백 단언.
- [x] **Step 2 (GREEN):** 할당기 모듈, 스키마, 작성기 구현 및 `identity-prompts-batch.json` 내 `differentiation` 블록 기록 연동.
- [x] **Step 3:** `prompts/yadam/story-bible.md` craft 규칙 섹션에 "주요 인물의 description은 나이대·체격·인상이 서로 뚜렷이 다르게 묘사한다" 지침 1줄 추가.
- [x] **Step 4:** focused 테스트 실행 후 커밋: `feat: deterministic character differentiation axes`.

---

### Task 5: 시트 간 유사도 QA 게이트 (B4)

**Files:**
- Create: `scripts/lib/yadam/images/identity-distinctness.mjs`
- Modify: `scripts/yadam-flow-live-identities.mjs` (require-all 종료 직전 게이트 호출)
- Create: `schemas/yadam/identity-distinctness-report.schema.json`
- Test: `test/yadam/identity-distinctness.test.mjs` (create)

**Interfaces:**
- `assessIdentityDistinctness({ jobDir, batch, critic })` — 생성된 identity.png 이미지들을 **쌍별(pairwise) 비교**하여 로컬 비전 크리틱(`gemma4:12b`)으로 동일인 여부(`samePerson: boolean`)를 판정. `samePerson=true` 발생 시 해당 캐릭터들을 `needsRegen: true`로 설정하고 `needs_review` 반환.
- 호출 최적화: 동일 성별 쌍만 비교하여 최대 28회 이내 로컬 호출 수행 (GPU lease 공유, 토큰 0).
- 결정적 사전 필터: 배정된 `wardrobeColorFamily`가 동일한 경우 크리틱 호출 없이 즉시 실패 처리.

**Steps:**

- [x] **Step 1 (RED):** mock 크리틱 기반 pairwise samePerson 검출 시 needsRegen 마킹·리포트 스키마 검증·통과 시 승격 단언. provenance 불일치 시 fail-closed 단언.
- [x] **Step 2 (GREEN):** pairwise QA 게이트 모듈 및 `yadam-flow-live-identities.mjs` 연동 구현.
- [x] **Step 3:** focused 테스트 실행 후 커밋: `feat: pairwise identity distinctness gate`.

---

### Task 6: 잡별 시각 글로서리 일반화 (A3 잔여, 하드코딩 지도 일반화)

**Files:**
- Create: `scripts/lib/yadam/images/visual-gloss-service.mjs`
- Create: `schemas/yadam/visual-gloss.schema.json`
- Modify: `scripts/lib/yadam/images/scene-visual-binding.mjs` (잡별 글로서리 우선 조회)
- Modify: `scripts/lib/yadam/images/prompt-compiler.mjs` (동일)
- Test: `test/yadam/visual-gloss.test.mjs` (create)

**Interfaces:**
- story-bible 확정 후 1회, 로컬 Ollama를 사용해 해당 잡의 고유 지명/소품/모티프 한글을 영문 시각 구절로 번역한 `planning/visual-gloss.json` 생성 (체크포인트 적용으로 재실행 시 0회 호출). 실패 시 기존 `KO_VISUAL_GLOSS` 폴백 유지.
- 조회 우선순위: 잡별 visual-gloss → 기존 `KO_VISUAL_GLOSS`(시드로 강등) → 일반 strip 폴백.

**Steps:**

- [x] **Step 1 (RED):** 잡별 글로서리가 작성된 환경에서 신규 고유 지명("달빛 나루터")이 영문 시각 구절로 치환됨을 단언; 글로서리가 없거나 스키마 미달시 기존 `KO_VISUAL_GLOSS` 폴백 단언.
- [x] **Step 2 (GREEN):** 서비스 + 스키마 + 조회 연결 구현(체크포인트는 `llm-checkpoint.mjs` 재사용).
- [x] **Step 3:** focused + `e2e-mock` 회귀 테스트 실행 후 커밋: `feat: per-job visual glossary`.

---

## Final Acceptance Criteria

- [x] 자막·TTS 산출물(`script-scenes.json`, 오디오 매니페스트 등)에 영문 로마자 이름이 유입되지 않고 한글 이름이 100% 유지된다.
- [x] 컴파일 및 Flow에 전송되는 이미지 프롬프트에 한글이 0자이며, 삭제로 인한 빈 공백 대신 로마자 영문명이 자연스럽게 배치된다.
- [x] 신규 스토리(픽스처)에서 모든 동일 성별 캐릭터 쌍이 겹치지 않는 의상 색군 및 얼굴형을 배정받고, Pairwise 비전 크리틱 게이트를 통과해야만 레퍼런스가 최종 승격된다.
- [x] Flow 전송 프롬프트에 스타일 블록이 정확히 1회만 포함되며, `"biblical"` 오염 단어가 0개이다.
- [x] 장면 생성 시 `castOnFrame` 라벨 수와 실제 업로드되는 참조 이미지 수가 1:1로 완전 일치한다.
- [x] 하드코딩 스펙/지도(`DIFF_SPECS`, `KO_VISUAL_GLOSS`, handle 맵)는 시드/오버라이드로 호환 유지된다.
- [x] 신규 LLM 작업은 모두 로컬 Ollama(토큰 0)이며 외부 CLI 토큰 추가 소비가 없다.

---

## Deferred / Out of Scope

- `provider-production.mjs` 가짜 pass QA 셸(C3) 대체 경로 정밀 조사 후 필요시 별도 이슈로 관리.
- 임베딩 기반 얼굴 수치화 유사도 계산은 비전 크리틱 쌍별 검사가 불충분하다고 판단될 때 추가 도입.
- 자막 렌더링에 영문 병기 등의 추가 기능은 수행하지 않는다.
