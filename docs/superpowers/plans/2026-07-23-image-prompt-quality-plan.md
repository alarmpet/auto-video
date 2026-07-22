# Image Prompt Quality Plan — 캐릭터 이름 이원화(한글 음성/영문 시트)와 외형 차별화

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 자막·TTS는 지금처럼 한글 캐릭터명을 그대로 쓰되, 캐릭터 시트·장면 시트(이미지 프롬프트)는 로마자 영문명을 일관되게 쓰고, 등장 캐릭터들의 외형이 스토리마다 자동으로 확실히 차별화되도록 이미지 프롬프트 파이프라인을 고친다. 조사 중 발견된 스타일 오염 버그와 프롬프트 이중 조립 버그를 함께 잡는다.

**Architecture:** 결정적 코드가 차별화 축과 이름 매핑을 소유하고, 로컬 Ollama(토큰 0)는 그 축 안에서 디테일만 채운다. 외부 구독 CLI 토큰은 쓰지 않는다. 자막/TTS 경로(`script-scenes.json`의 `sourceText` → TTS/자막)는 이 계획에서 한 줄도 건드리지 않는다 — 한글 이름 유지는 "아무것도 안 바꾸는 것"으로 달성된다.

**Tech Stack:** Node.js ESM, `node:test`, 기존 name-bank/story-bible/prompt-compiler/scene-visual-binding/ollama-prompt-author 모듈, Google Flow live 이미지 경로.

---

## 현재 상태 진단 (2026-07-23 조사 결과)

### A. 이름 처리 — 반은 되어 있고, 반은 구멍

| # | 발견 | 위치 | 판정 |
|---|---|---|---|
| A1 | 한글 완전 제거는 작동함: `sanitizeVisualPromptText`가 한글 런을 전부 삭제하고, `compileImageRequest` 마지막에 한 번 더 제거. 자막/TTS는 `sourceText`를 그대로 쓰므로 한글 유지됨 | `prompt-compiler.mjs:53-68, 416` | ✅ 유지 |
| A2 | **영문명이라는 것이 아예 없음.** story-bible 캐릭터 스키마에 한글 `name`뿐, 로마자 필드 없음. 시트/프롬프트는 사람이 못 읽는 `charId`(`name-commoner-male-003`)를 `@멘션`으로 사용 | `story-bible.schema.json`, `yadam-author-identity-prompts.mjs:124` | ❌ |
| A3 | 한글 이름을 **치환이 아니라 삭제**하므로, 내러티브에서 파생된 action 텍스트가 "␣이 ␣을 노려본다" → "␣ glares at ␣" 식으로 주어·목적어가 사라진 채 프롬프트에 들어감 | `prompt-compiler.mjs:64` (strip) ← `scene-visual-binding.mjs` narrativeActionHint | ❌ |
| A4 | 유일한 한글→로마자 매핑(`pansul/seokju/yeonhwa/...`)이 **특정 스토리 6명에 하드코딩** | `yadam-lock-identity-differentiation.mjs:210` | ❌ |
| A5 | name-bank 267개 항목에 로마자 필드 없음 (`id/spokenForm/gender/classId`만) | `data/yadam/reference/name-bank.v1.json` | ❌ |

### B. 캐릭터 외형 차별화 — 수동 땜질만 있고 자동화 없음

| # | 발견 | 위치 | 판정 |
|---|---|---|---|
| B1 | `authorIdentityFields(c)`가 **캐릭터를 한 명씩 고립 호출** — 프롬프트에 "형제도 뚜렷이 달라야 한다"고 써 있지만 LLM이 다른 캐릭터를 본 적이 없어 대비를 보장할 수 없음 | `yadam-author-identity-prompts.mjs:84`, `ollama-prompt-author.mjs:126-139` | ❌ 구조 결함 |
| B2 | 강한 차별화 스펙(`DIFF_SPECS`: 나이대/체형/얼굴/머리/의상색/소품/대비노트)이 존재하지만 **한 스토리 6명 charId에 하드코딩** — 새 잡의 캐릭터는 `no_spec`으로 스킵 | `yadam-lock-identity-differentiation.mjs:22-99` | ❌ 일반화 안 됨 |
| B3 | 외형 차별화를 **결정적으로 보장하는 할당기 없음** — DIFF_SPECS가 수동으로 한 일(서로 겹치지 않는 나이대·체격·의상 색군 배정)을 코드가 자동으로 하는 층이 없음 | (없음) | ❌ |
| B4 | 시트 간 유사도 QA 없음: `assessIdentityImage`는 종횡비/바이트/워터마크만 검사, 비전 크리틱은 후보-자기참조 비교(`focalCharacterMatch`)만 — **시트끼리 비교는 어디에도 없음** | `slot-image-quality.mjs:157`, `ollama-vision-critic.mjs` | ❌ |
| B5 | **장면 생성 시 조연 레퍼런스 미업로드**: `compileImageRequest`는 castOnFrame 최대 3명으로 "Image 1/2/3 is ... ref photo N" 라벨을 만들지만, `provider-production.mjs`는 **focal 1명의 identity.png만 업로드** — Image 2/3 라벨이 존재하지 않는 참조를 가리키고, 조연은 아무 정체성 제약 없이 생성됨 → 장면 속 인물들이 서로 닮는 직접 원인 | `prompt-compiler.mjs:352-359` vs `provider-production.mjs:87-100` | ❌ 핵심 버그 |
| B6 | story-bible 프롬프트에 말투 차별화 규칙은 추가됐지만(2026-07-22 업그레이드) **외형 차별화 요구는 없음** — description 자유텍스트가 "젊은 남자" 수준이면 하위 전부가 빈약해짐 | `prompts/yadam/story-bible.md` | △ |

### C. 프롬프트 파이프라인 일반 버그 (조사 중 발견)

| # | 발견 | 위치 | 판정 |
|---|---|---|---|
| C1 | **"biblical history style" 오염**: `autofixStyle`이 `/biblical\|scripture\|historical\|illustrative/` 미포함 프롬프트에 "Warm illustrative **biblical** history style"을 자동 첨부(Hermes 성경 프로젝트 잔재). 프로덕션 장면은 SLIM 스타일 블록("Korean color webtoon manhwa, ... Joseon-era hanbok, cinematic 16:9")을 쓰는데 이 4단어가 전부 없음 → **모든 프로덕션 Flow 프롬프트에 성경풍 스타일 문구가 붙고 있음** | `prompt-safety.mjs:22-24`, `style-lock.mjs:17-18` | ❌ 즉시 수정 |
| C2 | **프롬프트 이중 조립**: `compileImageRequest`가 스타일·길이·금지어 검증까지 끝낸 `positivePrompt`를 만들었는데, `provider-production.mjs:105`가 그걸 다시 `buildStyledScenePrompt`로 감쌈 → 풀 스타일 블록 + 슬림 스타일 블록 중복, appearanceAnchors 중복, `@charId` 멘션 추가, `POSITIVE_MAX_CHARS`/`prompt_style_duplicate` 게이트 전부 우회 | `provider-production.mjs:101-109` | ❌ |
| C3 | provider 경로가 크리틱 점수를 전부 8점 "pass"로 **위조된 QA 셸**로 기록(`model: "skipped-provider-path"`) — image-service의 실제 크리틱 평가와의 관계 재확인 필요(가짜 pass 증거가 승격되는지) | `provider-production.mjs:12-59` | ⚠️ 검증 필요 |

---

## Global Constraints

- 자막·TTS 경로는 수정 금지. 한글 이름 이원화의 "한글 쪽"은 현행 유지로 달성한다.
- 외부 구독 CLI 토큰 사용 금지. LLM 작업은 전부 로컬 Ollama(`gemma4:12b`, 잠긴 digest, 토큰 0)로 하고, 차별화 축·이름 매핑·검증은 결정적 코드가 소유한다.
- `remaining-work-plan`의 산출물(라우트 정책, GPU lease, 체크포인트)을 재사용한다. 새 동시성 프리미티브 금지.
- 기존 하드코딩(`DIFF_SPECS`, `KO_VISUAL_GLOSS`, `LOCATION_ENGLISH_GLOSS`, `PROP_ENGLISH_GLOSS`, 로마자 handle 맵)은 **삭제하지 않고 일반화 계층의 시드/오버라이드로 강등**한다 — 현재 진행 중인 잡이 깨지면 안 된다.
- Per task: RED/GREEN 1회, 커밋 1회. dirty 파일과 겹치면 index-only 스테이징.

---

### Task 1: "biblical history" 스타일 오염 제거 (C1)

**Files:**
- Modify: `scripts/lib/providers/google-flow/prompt-safety.mjs`
- Test: `test/yadam/prompt-safety.test.mjs` (create)

**Steps:**

- [ ] **Step 1 (RED):** `autofixStyle(K_WEBTOON_STYLE_BLOCK_SLIM + ", setting: village lane")` 결과에 `biblical`이 포함되지 않아야 한다는 테스트; `prepareFlowPrompt` 기본 tier 경유 테스트; 기존 compact-safe/ultra-safe 동작 유지 테스트.
- [ ] **Step 2 (GREEN):** 스타일 인지 regex를 `/biblical|scripture|historical|illustrative|webtoon|manhwa|illustration/i`로 확장하고, 스타일 미검출 시 첨부 문구를 프로필 중립("figurative illustration style, non-photorealistic" — biblical 삭제)으로 교체. `compact-safe` retry 문구도 동일 정리.
- [ ] **Step 3:** `node --test test/yadam/prompt-safety.test.mjs` + 커밋 `fix: remove biblical style contamination from flow prompts`.

---

### Task 2: 프롬프트 단일 권위 + 전체 캐스트 레퍼런스 업로드 (C2 + B5)

**Files:**
- Modify: `scripts/lib/yadam/images/provider-production.mjs`
- Test: `test/yadam/provider-production.test.mjs` (create or extend)

**Interfaces:**
- `compileImageRequest`의 `positivePrompt`가 **그대로** Flow에 전달된다(재조립 금지). 스타일·길이·금지어 게이트가 실제 전송 프롬프트를 검증하게 된다.
- `referenceImages`는 `request.castOnFrame` 순서대로 **최대 3장**: `castOnFrame[i]` → 업로드 순서 i → 프롬프트의 "Image {i+1}" 라벨과 정확히 일치. focal-only 폴백은 castOnFrame이 비었을 때만.

**Steps:**

- [ ] **Step 1 (RED):**
  - 전달 프롬프트에 스타일 블록이 정확히 1회 등장하고 `request.positivePrompt`와 동일함을 단언.
  - castOnFrame 2명인 요청에서 `generateAsset`에 넘어간 `referenceImages.length === 2`이고 순서가 castOnFrame 순서와 같음을 단언(mock provider로 캡처).
  - 참조 파일이 디스크에 없는 조연은 라벨과 업로드가 **함께** 탈락함(라벨만 남는 것 금지)을 단언 — 이 정합성은 compile 단계 castOnFrame과 업로드 단계가 같은 원장을 쓰도록 강제.
- [ ] **Step 2 (GREEN):** `buildStyledScenePrompt` 재조립 제거, castOnFrame 기반 referenceImages 구성, 누락 참조 시 castOnFrame/라벨 정리 로직.
- [ ] **Step 3:** C3 확인 — provider 경로의 `passQaShell` 가짜 크리틱이 이후 image-service의 실제 `evaluateVisualQa` 결과로 **대체되는지** 추적. 대체된다면 주석으로 근거 명시, 대체되지 않는 경로가 있으면 `status: "pending_critic"`으로 바꾸고 백로그 기록.
- [ ] **Step 4:** focused 테스트 + `image-service.test.mjs` 회귀 + 커밋 `fix: single prompt authority and full cast references`.

---

### Task 3: 영문명 레지스트리 — 한글은 음성/자막에, 로마자는 시트에 (A2~A5)

**Files:**
- Modify: `data/yadam/reference/name-bank.v1.json` (267개 항목에 `roman` 필드 추가)
- Create: `scripts/lib/yadam/name-romanizer.mjs`
- Modify: `scripts/lib/yadam/story-bible-service.mjs` (캐릭터에 `englishName` 파생·저장)
- Modify: `schemas/yadam/story-bible.schema.json` (`englishName` optional 추가 — 닫힌 스키마 유지)
- Modify: `scripts/lib/yadam/images/prompt-compiler.mjs` (`sanitizeVisualPromptText`에 이름 치환 단계)
- Modify: `scripts/lib/yadam/images/scene-visual-binding.mjs` (액션/힌트 빌드 시 이름 치환)
- Test: `test/yadam/name-romanizer.test.mjs` (create)

**Interfaces:**
- `romanizeKoreanName(hangul)` — 개정 로마자 표기법(Revised Romanization) 결정적 음절 변환기. name-bank의 `roman` 필드가 있으면 그것이 우선(수동 교정 채널), 없으면 변환기 산출.
- `buildNameGloss(characters)` → `[["석주","Seokju"],["판술","Pansul"],...]` — 성+이름 조합(`fullIntroName`)과 이름 단독(`regularSpokenForm`) 모두 포함, 긴 키 우선.
- `sanitizeVisualPromptText(raw, { nameGloss })` — **한글 제거 전에** nameGloss 치환을 먼저 수행. 치환 후 남은 한글만 삭제(현행 동작은 nameGloss 미전달 시 그대로 유지 — 하위 호환).
- `@멘션`/`flowCharacterName`은 `charId` 대신 `englishName` 소문자 핸들(`pansul`)을 사용하되, 파일 경로(`chars/<charId>/`)는 기존대로 charId 유지(스토리지 호환).

**Steps:**

- [ ] **Step 1 (RED):** 로마자 변환기 골든 테스트(판술→Pansul, 석주→Seokju, 막덕→Makdeok, 옥분→Okbun, 복합 성명 변경석 케이스 등 15개 이상); nameGloss 치환이 삭제보다 먼저 일어나 "석주가 판술을 노려본다" → "Seokju glares at Pansul" 계열의 주어 보존을 단언; 자막/TTS 경로(`script-scenes.json` sourceText)에 로마자가 절대 유입되지 않음을 단언.
- [ ] **Step 2 (GREEN):** 변환기 구현(초성/중성/종성 → RR 표), name-bank `roman` 필드 일괄 생성 스크립트 1회 실행 후 커밋, story-bible 서비스에서 `englishName` 파생(이름 조립 시점 — `assembleCharacterName` 산출과 함께), 시각 경로 치환 연결.
- [ ] **Step 3:** `yadam-lock-identity-differentiation.mjs:210`의 하드코딩 handle 맵을 `englishName` 참조로 교체(기존 맵은 폴백).
- [ ] **Step 4:** focused + `e2e-mock` 회귀 + 커밋 `feat: english name registry for visual sheets`.

---

### Task 4: 결정적 차별화 축 할당기 + 캐스트 인지 정체성 작성 (B1~B3, B6)

**Files:**
- Create: `scripts/lib/yadam/images/differentiation-allocator.mjs`
- Create: `schemas/yadam/character-differentiation.schema.json`
- Modify: `scripts/yadam-author-identity-prompts.mjs`
- Modify: `scripts/lib/yadam/images/ollama-prompt-author.mjs` (`authorIdentityFields`에 `contrastContext` 입력 추가)
- Modify: `prompts/yadam/story-bible.md` (craft 규칙에 외형 차별화 1줄 추가)
- Test: `test/yadam/differentiation-allocator.test.mjs` (create)

**Interfaces:**
- `allocateDifferentiationAxes({ characters, seed })` → 캐릭터별 `{ ageBand, build, faceShape, hairStyle, wardrobeColorFamily, silhouetteNote }`. **결정적 보장:** 같은 성별·비슷한 프롬넌스 캐릭터 쌍은 `wardrobeColorFamily`와 `faceShape`가 절대 겹치지 않는다(disjoint pool에서 seed 기반 배정). 이것이 DIFF_SPECS가 수동으로 하던 일의 일반화.
- 축 풀은 클래스 인지: `nobleman`은 silk/gat 계열, `slave`는 worn earth-tone 계열 등 — 기존 `CLASS_WARDROBE`/`classHint`를 색군으로 세분화.
- `authorIdentityFields(char, { contrastContext })` — 로컬 Ollama 호출 시 **배정된 축(불변) + 다른 캐릭터들의 축 요약**을 함께 전달. LLM은 축 안에서 디테일만 채우고, 결정적 검증기가 산출물이 배정 축(색군 키워드, 나이대 키워드)을 포함하는지 확인 — 미포함이면 축 텍스트를 그대로 앵커로 사용(원문 유지 원칙, remaining-work-plan의 수리 정책과 동형).
- `DIFF_SPECS`는 charId 일치 시 최우선 오버라이드로 강등(삭제 금지).

**Steps:**

- [ ] **Step 1 (RED):** 6명(형제 2, 조연 4) 픽스처에서 모든 쌍의 `wardrobeColorFamily` 상이함·같은 성별 쌍의 `faceShape` 상이함·seed 고정 시 결정성·seed 변경 시 배정 변화를 단언. 검증기: LLM 산출이 축 키워드 누락 시 축 텍스트 폴백을 단언.
- [ ] **Step 2 (GREEN):** 할당기 + 스키마 + 작성기 연결 구현. `identity-prompts-batch.json`에 `differentiation` 블록을 항상 기록(현재 diff-lock 산출 형식과 동일 키).
- [ ] **Step 3:** `story-bible.md` craft 규칙에 "주요 인물의 description은 나이대·체격·인상이 서로 뚜렷이 다르게" 1줄 추가(≤35줄 계약 준수).
- [ ] **Step 4:** focused 테스트 + 커밋 `feat: deterministic character differentiation axes`.

---

### Task 5: 시트 간 유사도 QA 게이트 (B4)

**Files:**
- Create: `scripts/lib/yadam/images/identity-distinctness.mjs`
- Modify: `scripts/yadam-flow-live-identities.mjs` (require-all 종료 전 게이트 호출)
- Modify: `schemas/yadam/visual-qa-report.schema.json` 또는 별도 `identity-distinctness-report` (기존 스키마가 닫혀 있으면 별도 파일)
- Test: `test/yadam/identity-distinctness.test.mjs` (create)

**Interfaces:**
- `assessIdentityDistinctness({ jobDir, batch, critic })` — 생성된 identity.png **쌍별 비교**를 기존 비전 크리틱(잠긴 gemma4, 이미 vision capability 잠금 있음)으로 수행: 두 시트를 함께 보여주고 `{ samePerson: boolean, sharedTraits: string[] }` 구조화 응답. `samePerson=true` 쌍이 하나라도 있으면 해당 캐릭터들 `needsRegen: true`로 마킹하고 `needs_review` 반환 — **자동 pass 위조 금지**(Task 1 remaining-work-plan의 크리틱 바인딩 원칙 동일 적용).
- 호출 수 상한: 캐릭터 n명이면 쌍 n(n-1)/2 — n≤8이므로 최대 28회 로컬 호출, GPU lease 공유, 토큰 0. 같은 성별 쌍만 비교해 절반 이하로 절감.
- 결정적 선행 필터: 두 시트의 배정 `wardrobeColorFamily`가 같으면(오버라이드 등으로) 크리틱 없이 즉시 실패 — 크리틱은 색군이 다른데도 닮은 경우만 판정.

**Steps:**

- [ ] **Step 1 (RED):** mock 크리틱으로 samePerson 쌍 검출 시 needsRegen 마킹·리포트 스키마 검증·통과 시 레퍼런스 승격 진행을 단언. 크리틱 provenance mismatch 시 fail-closed 단언.
- [ ] **Step 2 (GREEN):** 구현 + `yadam-flow-live-identities.mjs`의 require-all 성공 판정 앞에 연결.
- [ ] **Step 3:** focused 테스트 + 커밋 `feat: pairwise identity distinctness gate`.

---

### Task 6: 잡별 시각 글로서리 일반화 (A3 잔여, 하드코딩 지도 3종)

**Files:**
- Create: `scripts/lib/yadam/images/visual-gloss-service.mjs`
- Create: `schemas/yadam/visual-gloss.schema.json`
- Modify: `scripts/lib/yadam/images/scene-visual-binding.mjs` (잡별 글로서리 우선 조회)
- Modify: `scripts/lib/yadam/images/prompt-compiler.mjs` (동일)
- Test: `test/yadam/visual-gloss.test.mjs` (create)

**Interfaces:**
- story-bible 확정 직후 1회, 로컬 Ollama로 해당 잡의 locations/props/모티프 한글 명사를 영어 시각 구절로 번역한 `planning/visual-gloss.json` 생성(스키마 검증, 체크포인트 재사용으로 재실행 시 0회 호출). 실패 시 기존 하드코딩 지도 + 일반 폴백 유지 — 파이프라인은 절대 막히지 않는다.
- 조회 우선순위: 잡별 글로서리 → 기존 하드코딩 지도(시드로 강등) → 일반 폴백. Task 3의 nameGloss와 같은 치환 시점(한글 삭제 전)에 적용.

**Steps:**

- [ ] **Step 1 (RED):** 글로서리 있는 잡에서 새 지명("달빛 나루터")이 영어 구절로 치환됨·글로서리 없는 잡에서 현행 폴백 동작 불변·스키마 위반 글로서리는 무시되고 폴백함을 단언.
- [ ] **Step 2 (GREEN):** 서비스 + 스키마 + 조회 연결 구현(체크포인트는 `llm-checkpoint.mjs` 재사용).
- [ ] **Step 3:** focused + `e2e-mock` 회귀 + 커밋 `feat: per-job visual glossary`.

---

## Final Acceptance

- [ ] 자막·TTS 산출물(`final.txt`, 오디오 매니페스트)에 로마자 이름이 유입되지 않고, 한글 이름이 현행 그대로 유지된다.
- [ ] 컴파일된 이미지 요청·Flow 전송 프롬프트에 한글이 0자이고, 캐릭터 지칭이 삭제 공백이 아니라 로마자 영문명으로 나타난다.
- [ ] 임의의 새 스토리(픽스처)에서: 같은 성별 캐릭터 쌍 전부가 의상 색군·얼굴형이 겹치지 않는 배정을 받고, 시트 쌍별 크리틱 게이트를 통과해야만 레퍼런스가 승격된다.
- [ ] Flow 전송 프롬프트에 스타일 블록이 정확히 1회, "biblical" 0회.
- [ ] castOnFrame 라벨 수 == 업로드 레퍼런스 수 (라벨-참조 정합).
- [ ] 하드코딩 지도/스펙(`DIFF_SPECS`, 글로스 3종, handle 맵)은 오버라이드로 강등됐을 뿐 기존 잡 동작을 깨지 않는다.
- [ ] 신규 LLM 호출은 전부 로컬 Ollama(토큰 0)이고 체크포인트 재사용이 적용된다. 외부 구독 CLI 호출 증가 0.
- [ ] Stop rule: 위 체크리스트 검증 후 정지. 스타일 팩 일반화·타 프로필 이식은 이 계획 범위 밖.

## Deferred / Out of Scope

- `provider-production.mjs`의 가짜 pass QA 셸(C3)이 실제 크리틱으로 대체되지 않는 경로가 발견되면 별도 태스크로 분리(Task 2 Step 3에서 판정만).
- 임베딩 기반 얼굴 유사도(수치화)는 비전 크리틱 쌍별 판정이 부족하다고 측정된 뒤에만 도입.
- 자막 렌더링에 로마자 병기 같은 신규 기능은 하지 않는다.
