> **IMPORTANT GUIDELINE:**
> 본 문서는 `auto-video` (Yadam Video Pipeline) 사의 전체 시스템 구조, 파이프라인, 모듈 간 계약, 데이터 흐름, 품질 게이트 및 CLI 동작 원리를 총망라한 **단일 진실 원천(Single Source of Truth) 보고서**입니다.
> **아키텍처 변경, 신규 기능 추가, 리팩토링 또는 주요 코드 변경 작업 수행 시에는 반드시 작업 전후로 본 문서(`research.md`)를 최신 변경사항에 맞게 업데이트해야 합니다.** 모든 서브에이전트 및 작업자는 작업을 진행할 때 본 문서를 우선적으로 참조하십시오.

---

# Yadam Video Pipeline (auto-video) 종합 아키텍처 및 세부 기술 보고서

## 1. 개요 (System Overview)

`auto-video` 프로젝트는 꿀잠성경(Yadam) 채널 및 수면/위로형 장편/단편 스토리 비디오를 자동 생성하는 **로컬 우선(Local-First) 결정적 비디오 파이프라인**입니다.

### 1.1 핵심 포지셔닝 및 설계 철학
- **로컬 전용 무비용 LLM 실행:** 외부 API 토큰 소비 없이 로컬 Ollama (`gemma4:12b`, `llama3:8b` 등 잠긴 digest) 및 구독형 CLI (`claude-cli`, `codex-cli`, `antigravity-cli`, `grok-build-cli`)를 활용합니다.
- **결정적 안전성 (Determinism & Reproducibility):** 모든 스테이지는 canonical JSON hashing (`sha256Bytes`, `hashCanonical`)으로 인풋/아웃풋 무결성을 검증하며, 임의 상태 변경을 엄격히 금지합니다.
- **무결성 파이프라인 원칙:** 가짜 QA 패스(Pass Shell)의 상위 승격을 금지하며, 원문 유지 및 수리 원칙(Repair Policy)을 통해 불완전 산출물 유입 시 자동 복구 및 검증을 거칩니다.
- **다중 배포 모드:** CapCut 렌더링 배포(`delivery.mode: capcut`), Google Flow live 이미지 생성, Supertonic 음성 합성, Ffmpeg 파이프라인 결합을 통합 지원합니다.

---

## 2. 시스템 아키텍처 및 상태 머신 (Architecture & State Machine)

### 2.1 파이프라인 19단계 스테이지 계약 (`YADAM_STAGES`)
마스터 오케스트레이터([scripts/lib/pipeline/master-orchestrator.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/pipeline/master-orchestrator.mjs)) 및 스테이지 레지스트리([scripts/lib/pipeline/stage-registry.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/pipeline/stage-registry.mjs))에 정의된 19개 순차 스테이지입니다.

```mermaid
flowchart TD
    A[concept_options] -->|userGate: concept_selection| B[concept_selection]
    B --> C[approval_1_bundle]
    C -->|userGate: approval_1| D[approval_1]
    D --> E[story_bible]
    E --> F[script_plan]
    F --> G[episode_outline]
    G --> H[segment_drafts]
    H --> I[final_script_qa]
    I --> J[thumbnail_plan]
    J -->|userGate: thumbnail_copy_selection| K[thumbnail_copy_selection]
    K --> L[approval_2_previews]
    L --> M[approval_2_bundle]
    M -->|userGate: approval_2| N[approval_2]
    N --> O[reference_promotion]
    O --> P[full_tts]
    P --> Q[production_images]
    Q --> R[segment_assembly]
    R --> S[final_publish]
```

#### 스테이지 상세 명세표
| # | Stage ID | Service Method | Required Artifact Roles | Success Event | User Gate |
|---|---|---|---|---|---|
| 1 | `concept_options` | `generateConceptOptions` | `pipeline.request` | `CONCEPT_OPTIONS_READY` | - |
| 2 | `concept_selection` | - | `yadam.concept.options` | `CONCEPT_SELECTED` | `concept_selection` |
| 3 | `approval_1_bundle` | `buildApprovalOneBundle` | `yadam.concept.options`, `yadam.concept.selection` | `APPROVAL_ONE_BUNDLE_READY` | - |
| 4 | `approval_1` | - | `yadam.approval.1.bundle`, `yadam.concept.selection`, `yadam.hook.brief`, `yadam.outline` | `APPROVAL_ONE_GRANTED` | `approval_1` |
| 5 | `story_bible` | `buildStoryBible` | `yadam.approval.1` | `STORY_BIBLE_READY` | - |
| 6 | `script_plan` | `buildScriptPlan` | `yadam.story.bible`, `yadam.outline` | `SCRIPT_PLAN_READY` | - |
| 7 | `episode_outline` | `buildEpisodeOutline` | `yadam.script.plan`, `yadam.story.bible` | `EPISODE_OUTLINE_READY` | - |
| 8 | `segment_drafts` | `draftNextSegment` | `yadam.script.plan`, `yadam.story.bible`, `yadam.episode.outline` | `SEGMENT_DRAFTED` | - |
| 9 | `final_script_qa` | `finalizeScriptPackage` | `yadam.script.plan`, `yadam.script.segment` | `SCRIPT_PACKAGE_READY` | - |
| 10 | `thumbnail_plan` | `generateThumbnailPlan` | `yadam.script.scenes`, `yadam.story.bible`, `yadam.scene.plan` | `THUMBNAIL_OPTIONS_READY` | - |
| 11 | `thumbnail_copy_selection` | - | `yadam.thumbnail.plan` | `THUMBNAIL_COPY_SELECTED` | `thumbnail_copy_selection` |
| 12 | `approval_2_previews` | `buildApproval2Previews` | `yadam.scene.plan`, `yadam.thumbnail.plan`, `yadam.thumbnail.selection`, `yadam.story.bible` | `APPROVAL_TWO_PREVIEWS_READY` | - |
| 13 | `approval_2_bundle` | `buildApprovalTwoBundle` | `yadam.script.final_text`, `yadam.script.scenes`, `yadam.script.qa`, `yadam.coverage.script`, `yadam.thumbnail.selection`, `yadam.thumbnail.guide`, `yadam.preview.manifest` | `APPROVAL_TWO_BUNDLE_READY` | - |
| 14 | `approval_2` | - | `yadam.approval.2.bundle`, `yadam.script.final_text`, `yadam.script.scenes`, `yadam.scene.plan` | `APPROVAL_TWO_GRANTED` | `approval_2` |
| 15 | `reference_promotion` | `promoteApprovedReferenceSet` | `yadam.approval.2` | `REFERENCE_SET_PROMOTED` | - |
| 16 | `full_tts` | `runFullTts` | `yadam.approval.2`, `yadam.script.scenes`, `yadam.scene.plan` | `AUDIO_PASSED` | - |
| 17 | `production_images` | `generateProductionImages` | `yadam.audio.manifest`, `yadam.audio.timeline`, `yadam.render_plan_input`, `yadam.approval.2`, `yadam.character.reference-set`, `yadam.character.reference-pointer` | `IMAGES_PASSED` | - |
| 18 | `segment_assembly` | `assembleAllSegments` | `yadam.approval.2`, `yadam.script.final_text`, `yadam.script.scenes`, `yadam.audio.manifest`, `yadam.audio.timeline`, `yadam.render_plan_input`, `yadam.render.plan`, `yadam.image.asset-manifest`, `yadam.image.visual-qa`, `yadam.thumbnail.final`, `yadam.thumbnail.qa`, `yadam.coverage.audio`, `yadam.coverage.visual` | `SEGMENTS_PASSED` | - |
| 19 | `final_publish` | `publishFinalVideo` | `yadam.segment.manifest` | `FINAL_QA_PASSED` | - |

### 2.2 파이프라인 동시성 및 리소스 잠금 (Resource Locking)
- **작업 단위 프로세스 락 (`acquireLock`):** `jobDir/pipeline.lock`을 생성하여 프로세스 PID 및 Lease ID를 기록. PID 생존 검사 및 300초 타임아웃 격리(quarantine) 지원.
- **리소스 단위 원자적 락 (`resource-lock.mjs`):** `exports/.locks/<resource>.lock` 디렉토리에 원자적 락 파일 배치. `yadam-image-<jobId>`, `comfyui`, `supertonic-tts` 등 공유 가공 자원에 대한 경쟁 방지.

---

## 3. 디렉토리 구조 및 핵심 모듈 역할 (Directory Map)

```
c:\Users\petbl\auto-video\
├── config/                     # 호스트 및 프로필 설정 (host.local.json, profiles/)
├── data/yadam/
│   ├── reference/              # 레퍼런스 데이터뱅크 (name-bank.v1.json, arc-structure.v2.json 등)
│   └── corpus/                 # 공공도서/성경 코퍼스 데이터
├── docs/                       # 운영 룬북, 손보유 계약 및 실행 플랜
│   ├── superpowers/plans/      # 태스크별 기술 이행 계획서
│   ├── yadam-operator-runbook.md
│   └── agent-handoff-contract.md
├── exports/                    # 잡 실행별 산출물 스토리지 (<slug>/ 및 .locks/)
├── prompts/yadam/              # LLM 스테이지 프롬프트 템플릿 (.md)
├── schemas/yadam/              # 48개 JSON Schema 검증 명세 (.schema.json)
├── scripts/
│   ├── auto-video-pipeline.mjs # CLI 통합 메인 엔트리포인트
│   ├── yadam-dashboard-server.mjs # 127.0.0.1:8787 로컬 웹 대시보드 서버
│   └── lib/
│       ├── pipeline/           # 오케스트레이터, 상태 머신, 스토어, 캐시, 리소스 락
│       ├── providers/          # 외부/로컬 실행기 (google-flow, supertonic, codex, ollama)
│       ├── capcut/             # CapCut 드래프트 어댑터 및 전달 모듈
│       └── yadam/              # 비즈니스 로직 서비스 (script, image, tts, video, approval 등)
└── test/yadam/                 # node:test 기반 통합/유닛 테스트 수트 (58개 테스트 파일)
```

---

## 4. 모듈별 상세 서브시스템 (Subsystem Deep Dive)

### 4.1 스크립트 & 내러티브 서비스 (`script-service`, `segment-drafter`)
- **장편 HPSL 파이프라인:** 60분 이상 장편 콘텐츠의 경우 `episode_outline` -> `segment_drafts` (세그먼트 단위) 점진 작성 후 `final_script_qa`에서 단일 대본 패키지로 합성.
- **HPSL (Hook - Problem - Story - Lesson) 구조 검증:** 세그먼트별 단락 중복, 불필요 반복문, 글자 수 한도, 문체 감정 곡선 준수 여부를 `script-validators.mjs`로 엄격히 체크.
- **대본 품질 게이트 (`script-quality`):** 어휘 반복도, 어미 중복, 원문 인용 규칙 및 비기독교인 위로 톤 6단계 우선순위 검증.

### 4.2 영문명 레지스트리 및 캐릭터 차별화 (`name-romanizer`, `differentiation-allocator`)
- **이름 이원화 (Korean Spoken vs Roman Sheet):**
  - 자막/TTS (`script-scenes.json` sourceText): 한글 이름 100% 보존.
  - 비주얼 시트/이미지 프롬프트: 개정 로마자 표기법([name-romanizer.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/name-romanizer.mjs)) 및 `name-bank.v1.json`의 `roman` 필드를 이용해 `Seokju`, `Pansul` 등의 로마자 표기 사용.
  - 한글 삭제(Strip) 전 `nameGloss` 치환을 먼저 실행하여 내러티브 내 `"석주가 판술을 노려본다"` → `"Seokju glares at Pansul"`과 같이 주어/목적어가 소실되는 버그 방지.
- **데이터 보존 계약 (Scene-Plan → Audio Scenes):**
  - `script-service.mjs`에서 `scene-plan` 바인딩 시 `location` 및 `characterIds` 정보를 `audio.scenes` 및 `visualSlots`에 손실 없이 전달하여 `visual-density-planner.mjs`의 `location_shift` (+3.0) 및 `focal_change` (+1.5) 점수 보정이 정확하게 발동하도록 계약 보장.
- **결정적 차별화 축 할당기 ([differentiation-allocator.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/differentiation-allocator.mjs)):**
  - 동일 성별·유사 역할 캐릭터 쌍에 대해 `wardrobeColorFamily` (의상 색군) 및 `faceShape` (얼굴형)이 절대로 중복되지 않는 disjoint pool에서 seed 기반으로 결정적 배정.
  - LLM 작성 결과물에서 축 키워드가 누락될 경우 앵커로 자동 보존.

### 4.3 이미지 프롬프트 파이프라인 및 Google Flow 어댑터 (`prompt-compiler`, `provider-production`, `google-flow`)
- **Single Authority Positive Prompt:** `compileImageRequest`가 정밀 조립 및 검증한 `positivePrompt`를 생성 후, `provider-production.mjs`에서 중복 재조립 없이 그대로 Flow 엔진으로 전달.
- **전체 캐스트 레퍼런스 정합성:** 프롬프트의 `castOnFrame` (최대 3명) 라벨(`"Image 1 is...", "Image 2 is..."`)과 업로드되는 레퍼런스 이미지 파일 개수를 1:1로 완전 일치시켜 조연 정체성 파괴 버그 방지.
- **스타일 오염 차단 ([prompt-safety.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/providers/google-flow/prompt-safety.mjs)):** Hermes 성경 프로젝트 잔재 문구(`biblical history style`)를 완전히 제거하고 프로필 중립 문구(`figurative illustration style`) 적용.
- **Pairwise Distinctness QA Gate ([identity-distinctness.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/images/identity-distinctness.mjs)):** 캐릭터 레퍼런스 시트 생성 직후 로컬 비전 크리틱(`gemma4:12b`)으로 캐릭터 쌍별 동일인 여부(`samePerson`)를 판정하여 `needs_review` 제어.

### 4.4 음성 합성 & 오디오 타임라인 (`tts-service-core`, `audio-timeline`)
- **Supertonic TTS 엔진:** `supertonic-http` 또는 `supertonic-cli`를 통해 씬별 오디오 파일 생성.
- **지원 음색은 10종 고정 (M1~M5 / F1~F5):** 엔진 `/api/voices`가 반환하는 값이 계약이며, 그 외 ID는 `POST /api/tts`가 `Unsupported voice`로 거부한다. 카탈로그에 존재하는 M6/M7/F6/F7 및 사용자 녹음 음색은 재현 가능한 스타일 파일(`style_ttl`/`style_dp`)이 없어 **`engineSupported: false`로 표기하고 선택을 거부**한다 (§7.10).
- **음성 정규화 (Audio Normalization):** ffmpeg/ffprobe 기반으로 RMS/LUFS 수치 규격화 및 트림 처리.
- **정확한 타임라인 매핑:** `audio-timeline.mjs`에서 씬별 정확한 듀레이션 및 자막 타임코드를 생성하고, `audio-needs-review.mjs`로 무음/잘림 현상 검증.

### 4.5 CapCut 드래프트 렌더링 & 전달 모듈 (`capcut-draft-adapter`, `delivery-mode`)
- **CapCut Draft Exporter:** `scripts/lib/capcut/` 모듈을 통해 CapCut 프로젝트 구조(draft_content.json, draft_meta.info) 생성.
- **듀레이션 상한 게이트:** CapCut 배정 기본 최대 600초 (10분) 제한을 두어 안전성을 보장하며, 초과 시 안전 조치 실행.

### 4.6 관측 & 대본·캐릭터·장면 프롬프트 통합 인스펙터 (`inspect-service.mjs`, `yadam-dashboard-server.mjs`)
- **Read-Only 관측 계층 (Observation Layer):** 파이프라인 쓰기 경로 및 원장 스키마를 전혀 변경하지 않고, 잡 디렉토리 내 산출물(`script/final.txt`, `script-scenes.json`, `story-bible.json`, `current-reference-set.json`, `compiled-image-requests`, `qa-report.json`)을 안전하게 읽어 추출·합성하는 관측 전용 계층.
- **공통 Envelope & Partial Job 보호:** 진행 중인 잡에서 산출물이 비어 있더라도 `stageHints`, `missingArtifacts`, `warnings`를 포함한 Envelope로 HTTP 200 반환 (예외 throw 방지).
- **RESTful API & 파일 서빙 샌드박스:**
  - `GET /api/jobs/:jobId/inspect?target=summary|script|characters|scenes|all`: 대시보드 웹 탭용 지연 로딩 API.
  - `GET /api/jobs/:jobId/file?path=...`: 잡 디렉토리 내 이미지(`.png`, `.jpg`, `.webp`) 서빙 샌드박스 (`assertRealPathWithin` 보안 검증).
- **웹 대시보드 UI 탭 (`http://127.0.0.1:8787`):** `[📊 요약]`, `[📜 대본]`, `[👥 캐릭터]`, `[🎬 장면 프롬프트]`, `[⚙️ 운영]` 5개 시각적 탭 및 상단 **🌙 Sleep Classics 콘솔 패널** 제공.

### 4.7 Sleep Classics 운영 콘솔 백엔드 (`scripts/lib/dashboard/sc-console.mjs`)
- **4엔진 자동 감지 및 선택 (Global & Session):** `codex-cli`, `claude-cli`, `grok-build-cli`, `antigravity-cli` 4개 LLM 엔진의 설치 상태/버전을 감지. `전역` 선택 시 `config/host.local.json`의 `llm.defaultEngine` 및 `fallbackOrder`를 영속 업데이트하고, `세션` 선택 시 메모리 상에서 주입.
- **메타데이터-퍼스트 PD 카탈로그 인덱스 (`scripts/corpus/build-sc-catalog.mjs`):** 빌드 타임에 `data/sleep-classics/catalog-pack.json` 79권 사전 검증 시드 목록에 대해 `evaluatePdClearance`를 동적 실행하여 `data/sleep-classics/catalog.index.json` 구축. 이중 관할권 게이트 (US 출판년 $\le$ 1931 ∧ KR 사후 $\le$ 1955 ∧ 비번역) 100% 검증.
- **Supertonic 10보이스 오디션 및 선택 엔진 (`scripts/lib/yadam/voice-samples.mjs`):** 수면 프리셋 파라미터(`speed: 0.9`, `totalStep: 8`, `lang: ko`)로 남성 5종(M1~M5) 및 여성 5종(F1~F5) 10초 샘플 WAV 청취 지원. `selectVoice` 실행 시 프로필 파일 오염 없이 `config/host.local.json` (`sleepClassics.tts.voice`) 및 세션 메모리에 영속화.
- **토큰 절약 계약 (Token-saving contract):** 자동 연쇄(Auto-cascade) 없이 개별 버튼 독립 실행.
  - `POST /api/actions/sc/recommend`: `offset`, `limit`, `category`, `query` 기반 0-토큰 페이지네이션 및 순간 필터링 반환.
  - `GET /api/actions/sc/voices`: 10보이스 목록 및 현재 선택된 나레이터 상태 반환.
  - `GET /api/actions/sc/voice-sample?voice=<voiceId>`: 보안 샌드박스 검증된 샘플 WAV 오디오 스트리밍.
  - `POST /api/actions/sc/select-voice`: 나레이터 성우 ID 선택 및 영속화.
  - `POST /api/actions/sc/script`: `scripts/sleep-classics-adapt.mjs` 백그라운드 태스크 스폰 및 실시간 로그 수집 (1-based Part 디렉토리 정렬).
  - `POST /api/actions/sc/tts-server`: Supertonic Python 프로세스 분리 스폰.
  - `POST /api/actions/sc/ambient`: 수면 무드 8종 프롬프트 반환 (토큰 0).
  - `POST /api/actions/sc/assemble`: 오디오 및 대본 선행 조건 검증 후 ffmpeg 조립 게이트 제어.

---

## 5. 데이터 스키마 및 원장 (Data Schemas & Ledger)

모든 데이터 구조는 `schemas/yadam/*.schema.json`에 정의된 48개의 Strict JSON Schema에 따라 무결성이 검증됩니다.

주요 스키마:
- `story-bible.schema.json`: 캐릭터(`englishName` 포함), 장소, 소품, 스포일러 인장 명세.
- `compiled-image-request.schema.json`: 컴파일된 positive/negative 프롬프트, identity 앵커, castOnFrame 구조.
- `character-differentiation.schema.json`: 나이대, 체격, 얼굴형, 머리모양, 의상 색군 차별화 축.
- `identity-distinctness-report.schema.json`: 시트간 Pairwise QA 검사 보고서.
- `visual-gloss.schema.json`: 잡별 고유 한/영 시각 용어집.

---

## 6. CLI 및 운영 룬북 (CLI Commands & Operation Runbook)

### 6.1 메인 CLI 엔트리포인트 (`scripts/auto-video-pipeline.mjs`)
```bash
# 1. 신규 잡 생성
node scripts/auto-video-pipeline.mjs new --profile yadam --mode reference --source "우주를 날아가는 고양이" --minutes 10 --seed 42 --instructions "신비로운 연출"

# 2. 파이프라인 진행상태 확인
node scripts/auto-video-pipeline.mjs status --job exports/<job-slug>

# 3. 대본·캐릭터·장면 프롬프트 통합 콘솔 조회 (Console Inspector)
node scripts/auto-video-pipeline.mjs inspect --job exports/<job-slug> [--target summary|script|characters|scenes|all] [--format text|json] [--full]

# 3. 파이프라인 실행 / 재개 / 취소
node scripts/auto-video-pipeline.mjs run --job exports/<job-slug>
node scripts/auto-video-pipeline.mjs resume --job exports/<job-slug>
node scripts/auto-video-pipeline.mjs cancel --job exports/<job-slug>

# 4. 사용자 승인 게이트 명령
node scripts/auto-video-pipeline.mjs select-concept --job exports/<job-slug> --option concept-c01
node scripts/auto-video-pipeline.mjs approve-concept --job exports/<job-slug> --artifact-set-hash <hash>
node scripts/auto-video-pipeline.mjs select-thumbnail-copy --job exports/<job-slug> --copy copy-01
node scripts/auto-video-pipeline.mjs approve-production --job exports/<job-slug> --artifact-set-hash <hash>
```

### 6.2 대시보드 서버
```bash
# 로컬 전용 UI (http://127.0.0.1:8787/)
npm run yadam:dashboard
```

---

## 7. 프로필 매트릭스 및 각색(Adaptation) 파이프라인 정책 (Sleep Classics)

> **상태:** M0 정책 확정. `sleep-classics` 프로필 코드 착수(M1~) 전, 본 절이 계약의 단일 진실 원천이다. 세부 이행 계획은 [docs/superpowers/plans/2026-07-23-sleep-classics-audiobook-profile.md](docs/superpowers/plans/2026-07-23-sleep-classics-audiobook-profile.md) 참조. **모든 서브에이전트는 코퍼스 접근·QA 판정 시 본 절을 우선 준수한다.**

### 7.1 프로필 매트릭스 (창작 vs 각색)

파이프라인은 두 가지 성격의 프로필을 지원한다. 분기는 **`profileId` 문자열이 아니라 프로필의 정책 키(`scriptMode`, `visualPolicy.mode`, `corpusAccess.allowedUse`)로 판정**한다.

| 축 | `yadam` / `gguljam-bible` (창작) | `sleep-classics` (각색) |
|---|---|---|
| `scriptMode` | (미설정 = `creative` 기본) | `adaptation` |
| 소재 | 컨셉 창작 → 스토리 바이블 | PD 이중판정 통과 원어 원문 |
| 코퍼스 이용등급 | `paraphrase_seed_only` (구조/모티프 시드) | `full_text_adaptation` (전문 각색) |
| 대본 스테이지 | premium/flagship 다단계 창작 | 결정적 챕터 분할 + economy 재번역·각색 |
| 길이 정책 | 프로필별 target(10~120분) | **night-complete: 하룻밤 한 번에 듣기 (기본 120분 · CTR 골든 60~180분 · 최대 360분 캡)** |
| 비주얼 | Flow 캐릭터 시트 + 씬 이미지 + identity QA | `static-ambient` (Flow 0회 + 대체 체크리스트 QA) |

**길이 정책 (night-complete, 2026-07-24 개정):** `sleep-classics` 채널의 주력 SKU는 **"하룻밤에 한 번에 들으며 스토리가 한 호흡에 닫히는 완결 오디오북 (Single-Night Complete Experience)"**이다. 입문 단일 업로드는 **90~120분(CTR 골든 윈도우 60~180분)**을 타겟팅하며, 총 도서 분량 상한은 **최대 360분(6시간 하드 캡)**으로 제한한다 (`maxMinutes: 360`, `maxVideosPerBook: 1`).
- **Short Books ($estFaithfulMinutes \le 180$):** `faithful-single` 모드로 원문 100% 완독 각색 (60~180분 단일 영상).
- **Long Books ($estFaithfulMinutes > 180$):** `abridged-night` 모드로 Beat-Budget Keep-set 커버리지 축약 적용 (`sourceCompressionRatio: 0.39` 수면 Pacing 유지 + 부드러운 축약 고지 표기).

> **미해결 계약 충돌 (2026-07-26):** `maxVideosPerBook: 1`은 채널 편성 정책이지만, `sleep-classics-adapt.mjs`는 목표 분량을 넘는 책을 `--part`로 **직렬화**한다. 콘솔이 Part를 1로 고정하고 있어, 예컨대 전체 533분인 gutenberg-103을 120분 목표로 돌리면 **나머지 77%가 아무 고지 없이 버려졌다.** 현재는 (a) 추천 목록이 `estParts`를 표기하고 (b) Part 입력을 해제하여 **사실을 드러내는 방향**으로만 조치했다. "한 책 = 한 영상"을 강제할지, 파트 연재를 정식 SKU로 승격할지는 **운영자 결정 사항이며, 결정 후 본 절과 프로필을 함께 갱신해야 한다.**
| 대본 QA | HPSL·창작 twist 밸리데이터 | 각색 밸리데이터(커버리지·길이·수면톤·한역오염) |

### 7.2 코퍼스 이용등급(`allowedUse`)과 다중 출처 탐색기 (Multi-Root Source Resolver) (**치명 계약**)

`corpus-license-evidence.schema.json` / `retrieval-packet.schema.json`의 `allowedUse` enum에 **additive**로 `full_text_adaptation`을 추가한다(기존 값 비파괴). 기존 리트리벌은 `verbatimCopyForbidden: true`를 유지하며, 전문 각색은 sleep-classics 전용 조회 경로에서만 허용된다.

| `allowedUse` | 의미 | 접근 가능 프로필 |
|---|---|---|
| `paraphrase_seed_only` | 구조/모티프 시드(≤400자 preview) | 창작 전 프로필 |
| `setting_meta_only` | 배경·메타만 (CC-BY-SA 등) | 창작 전 프로필 |
| `full_text_adaptation` | 전문 각색 원본 (Gutenberg, Wikisource ko/en, Gongu 등) | **`sleep-classics`만** |
| `none` | 사용 불가 | 없음 |

**다중 출처 원문 탐색기 (Multi-Root Source Resolver):**
- 대본 각색기(`sleep-classics-adapt.mjs`) 및 대시보드 추천(`sc-console.mjs`)은 기존 `books.gutenberg` 외에도 `github.corpus-repos`, `manual`, `gongu`, `wikisource.ko`, `wikisource.en` 등 다중 코퍼스 리포지토리를 투명하게 탐색한다.
- 한국어 근대 작품(`language: "ko"`)은 현대 재번역본 침해 차단을 위해 콘솔 **`REVIEW 큐`**로 안전 수집되며, 운영자의 1-클릭 승인(Operator Clearance)으로 승격된다.

**하드필터 (회귀 테스트 `allowed-use-isolation.test.mjs`로 고정):**
- 창작(`scriptMode != adaptation`) 조회는 `full_text_adaptation` 원문을 **절대 리트리벌하지 못한다.**
- 각색 조회는 `allowedUse === full_text_adaptation` + PD clearance `ACCEPT` 원문만.
- `cc_by`/`cc_by_sa`는 전문 각색 **기본 거부**(귀속·동일조건 전파 미반영 시 위반 소지).

### 7.3 다축 PD Clearance (단일 사망연 게이트 폐기)

`sleep-classics` 잡 생성은 `pd-clearance.schema.json` 기반 **다축 판정**을 통과해야 한다. `license-gate.mjs`(클래스 분류)와 별개 계층인 `pd-license-gate.mjs`가 담당.
- **자동 ACCEPT:** `us=pd` AND `kr=pd` AND `licenseClass ∈ {public_domain, cc0}` AND `allowedUse=full_text_adaptation` AND `translationOf=null` AND 원어 원문.
- **REVIEW 큐:** 한 관할 불명, 유작·사후출판, 앤솔로지, 민담 채록본, `modernEditionRisk != low`.
- **REJECT:** 현대 번역본, 주석본 중심, CC-BY-SA 전문각색, 증빙 부재.
- 현대 한국어 번역본은 번역자 2차저작권으로 **입력·참조 전면 금지** — 언어 게이트 + 소스 화이트리스트 + n-gram 스크리닝 + **인간 샘플 대조(최종 안전장치)**.
- Gutenberg 헤더/라이선스 블록은 정규화 단계에서 스트립하며, "Project Gutenberg" 명칭·로고는 채널 브랜딩에 사용하지 않는다.

### 7.4 adaptation 스테이지별 LLM/결정적 분기

19단계 스테이지 계약(§2.1)은 **불변**이다. `scriptMode: "adaptation"`일 때 서비스 내부에서 분기하며, `episode_outline`의 shortform "skip-artifact 후 advance" 선례를 확장한다.

| 스테이지 | adaptation 동작 | LLM 티어 |
|---|---|---|
| `script_plan`, `episode_outline` | `chapterizer` 결정적 산출 | **LLM 0** |
| `segment_drafts` | 세그먼트1=인트로 훅, 2~N=챕터 각색 | premium 1 + economy N-1 |
| `production_images` 등 비주얼 | static-ambient 우회 (§7.5) | LLM/Flow 0 |
| `story_bible` 등 비주얼 필드 | `visuals.status: "not_applicable"` (문자열 마커 금지, additive 상태값) | economy |

각색 QA는 HPSL·창작 twist·성경 톤 규칙을 **비활성**하고, 원문 챕터 커버리지·수면 톤·인트로 스포일러·인명 일관성·한역 오염을 검사한다.

### 7.5b 인물 표현 정책 — 원경 실루엣 허용 (2026-07-27 개정)

기존 `static-ambient`는 **인물 완전 배제**였다. 운영자 결정으로 **원경 실루엣**을 허용하되 다음을 계약으로 고정한다.

- **허용:** 뒷모습·원경·화면에서 작게. **금지:** 얼굴, 클로즈업, 정면 인물, 군중.
- **일관성 유지 방식 — 고정 윤곽 어휘(레퍼런스 이미지 아님):** 실루엣이 담는 정보는 *윤곽*뿐이므로(키·외투 길이·모자·소지품) 텍스트 앵커로 충분하다. `assignSilhouetteProfiles`가 `characterId` 해시로 **겹치지 않는 풀**에서 윤곽을 결정적으로 배정하고(성별 반영), 등장 슬롯 프롬프트에 주입하며, 모델이 빠뜨리면 `enforceSilhouetteAnchors`가 **재주입**한다. `differentiation-allocator`의 축 강제 패턴과 동일하되 의상 풀은 시대 중립이다(그쪽은 한복 전용).
- Flow 캐릭터 레퍼런스(`referenceImages`/`flowCharacters`)는 **사용하지 않는다.** 얼굴을 렌더링하지 않으므로 불필요하고, 생성 시간·할당량만 늘어난다. 얼굴 일관성이 필요해지면 그때 승격한다.
- **어느 슬롯에 누가 나오는지**는 `charactersInSlot`이 `audio-timeline`의 화자 귀속에서 산출한다. 실측(gutenberg-103): 45슬롯 중 **30개 인물 등장 / 15개 순수 풍경** — 자연스러운 리듬이 생긴다.
- 정제기는 실루엣 모드에서 인물 어휘를 살리되 **얼굴 관련 절은 통째로 제거**한다(`FACE_TERMS`).
- **스케일은 인물을 소개하는 자리에서 먼저 말한다 (필수).** 윤곽 설명이 상세하면 모델이 그것을 *주인공*으로 읽는다. 실측: 스타일 접미사 끝에만 "small in frame"을 두었더니 케이프 인물이 화면 중앙을 가득 채웠다. 시스템 프롬프트에 "장소가 주인공, 인물은 작은 배경 요소"를 명시하고, 인물 절을 `Tiny distant background figures…`로 시작한다.
- **`enforceSilhouetteAnchors`는 스케일을 항상 보장한다.** 모델이 윤곽을 스스로 쓰면 "누락"이 없어 재주입이 걸리지 않는데, 30개 중 5개가 그렇게 스케일 제약 없이 나갔고 그것이 정확히 인물이 커지는 케이스였다. 윤곽 존재 여부와 무관하게 스케일 문구를 검사·주입한다.
- 기본값은 `config/host.local.json`의 `sleepClassics.images.silhouettes`이며, `--silhouettes` / `--no-silhouettes`로 실행 단위 재정의 가능.

### 7.5 static-ambient의 QA 의미 (**Pass Shell 아님**)

이미지를 생성하지 않는 프로필이라도 `visual-qa`를 **자동 패스시키지 않는다**(§1.1 무결성 원칙 준수). `generationMode: "static-ambient"`일 때 visual-qa는 스킵이 아니라 **대체 체크리스트**를 실제 수행한다: 파일 존재, 해상도 min, 포맷, 라이선스 필드(`commercialOk`), 세그먼트 슬롯 매핑, kenburns 입력 유효성. 리포트에 `gateType: "static-ambient-checklist"`, `passedChecks[]`, `skippedChecks[]`를 명시하고, **체크리스트 실패 시 `IMAGES` 실패**로 처리한다.

### 7.6 대시보드 쓰기 경계 (관측 계층 Read-Only 유지)

§4.6 관측 계층(`inspect-service`)은 **Read-Only를 유지**한다. sleep-classics 콘솔 기능의 쓰기(잡 생성, `book-history.jsonl` append, `ambient-manifest.json` 갱신)는 **명시된 원장에 한해 `/api/actions/sleep-classics/*` actions 네임스페이스로만** 수행한다. inspect 경로에는 원장 쓰기를 금지한다.

### 7.7 Sleep Classics 실행 파이프라인 및 완성 산출물 (Tasks A~D 완료)

Sleep Classics 채널의 독립 실행 및 오디오북 영상 제작 파이프라인(Tasks A, B, C, D)이 완비되었다.

1. **독립 스크립트 기반 생태계 (Focused Generators):**
   - 대본 생성: `scripts/sleep-classics-adapt.mjs` $\rightarrow$ `exports/sleep-classics-<book>-<min>min-part<N>/script.txt` & `script.json`
   - TTS 음성 합성 (Task A): `scripts/sleep-classics-tts.mjs` $\rightarrow$ Supertonic 씬별 WAV (`audio/scene-NNNN.wav`) + `audio-timeline.json`
   - 캡컷 드래프트 & 영상 조립 (Task B): `scripts/sleep-classics-assemble.mjs` $\rightarrow$ 타임라인 기반 `captions.srt` 자막 + **CapCut PC 프로젝트 드래프트 (`capcut-draft/draft_meta.json`)** + 로컬 미리보기 `video.mp4`
   - Volume(권) 경계 자동 스냅 (Task C): `scripts/lib/yadam/corpus/chapterizer.mjs` (Volume / Book / Part 헤딩 인식)
   - 유튜브 SEO & 마케팅 패널 (Task D): `scripts/lib/yadam/seo-prompt-template.mjs` $\rightarrow$ `POST /api/actions/sc/seo` (효능 단정 표현 결정적 필터링 + PD 저작권 고지 결정적 조립)
   - 참고(2026-07-26): 본 엔드포인트는 임포트 누락으로 호출 시마다 ReferenceError를 던지고 있었고, 이를 호출하는 테스트가 없어 전 스위트가 GREEN인 채로 방치되었다. 이후 회귀 테스트를 추가했다.
   - **메타데이터 출처 계약 (2026-07-27):** 제목·저자·사망년·초판은 **`data/sleep-classics/catalog.index.json`(78권)** 에서 조회하며, 코드 내 `BOOK_META`(8권)는 폴백 전용이다. 카탈로그를 보지 않던 시절 `gutenberg-103`은 제목이 책 ID로, 저작권 고지의 저자가 `Unknown`(실제 Jules Verne)으로 발행됐고, 태그에는 다른 책 이름(`오만과편견`)이 전 영상에 하드코딩돼 있었다. **태그는 해당 도서에서 파생한다.**

2. **디스크 영속성 및 독립 재합성 (Re-synthesis Guarantee):**
   - 대본(`script.txt`)과 성우 설정(`config/host.local.json`)은 브라우저 세션과 상관없이 디스크에 영구 보관된다.
   - 성우 변경 시 LLM 대본 생성을 다시 호출하지 않고, 기존 `script.txt`에서 선택한 성우로 음성만 즉시 재합성한다.

### 7.8 SKU-B: 어른을 위한 힐링 수면 동화 재해석 엔진 (`sleep-folklore-healing`)

주력 고전 완독 SKU-A (`sleep-classics`) 외에, 짧은 민담·동화를 성인용 수면 힐링 경험으로 확장하는 **2차 SKU-B (`sleep-folklore-healing`)**를 지원한다.

- **길이 및 호흡:** 45~90분 단일 완결 (`floorMinutes: 45`, `defaultTargetMinutes: 60`, `maxMinutes: 90`, `cpm: 240`).
- **4막 비트 확장 플래너 (`beat-expansion-planner.mjs`):** `chapterizer` 압축기와 분리되어 4막 비트 예산(18%-32%-30%-20%)을 동적으로 할당한다 (`targetChars = targetMinutes * 240`).
- **안전 및 고지:** 최소 원문 요구자수(`minSourceChars: 2,500`), 전용 프롬프트 팩(`prompts/sleep-folklore-healing/`), 의료/치료 단정 클레임 필터링, 전통 민담 모티프 힐링 재해석 고지문(`buildRetellingDisclosureNotice`) 결합.

### 7.9 Multi-Voice (다중 성우) 오디오북 파이프라인

단일 내레이터 낭독의 지루함을 개선하고 몰입감을 극대화하는 **저비용 다중 성우(멀티보이스) 파이프라인**을 제공한다.

- **3단계 계층 설계 (Tiered Architecture):**
  - **Tier A (무료 정규식 추출):** `dialogue-extractor.mjs`가 인용구(`"..."`, `“...”`, `「...」`) 및 60자 문맥을 정규식으로 추출 (0 LLM 토큰).
  - **Tier B (책 1권당 1회 LLM 귀속):** `speaker-attribution.md` 프롬프트로 대사 리스트만 모아 1회 호출 (`+$0.05~$0.15` 내외 극저비용). `speaker-map.json` 보관.
  - **Tier C (결정론적 성우 배정):** `character-voice-assigner.mjs`가 등장인물 성별/대사량에 따라 14인 성우 카탈로그(`M1..M5`, `F1..F5`)에 1:1 매핑 (0 LLM 토큰). `character-voice-map.json` 보관.
- **인용구 경계 씬 세분화 & 음성 동적 교체:** `splitScriptIntoTtsScenes`가 나레이션과 등장인물 대사를 씬 단위로 깔끔히 분리하고, `runSleepClassicsTts`가 씬별 `sc.voiceId` 매개변수에 맞추어 Supertonic TTS 음색을 실시간 전환.
- **3단 유저 토글:** 콘솔 UI에서 `auto` (대사 비중 8% 이상 시 추천), `single` (단일 내레이터 고정), `multi` (강제 멀티보이스) 지원.
- **화자 귀속 계약 (2026-07-26 개정):** 대사→인물 매칭은 **문서 순서 커서 + 인용문 완전 일치**로 수행한다. 부분 문자열 검색(최초 일치 승) 방식은 `"네."`처럼 여러 인물이 공유하는 짧은 대사를 항상 첫 인물에게 배정했다. 귀속 목록은 LLM이 순서 보장 없는 배열로 반환하므로 `fragmentId` 숫자값으로 정렬해 문서 순서를 복원하며, 하나의 귀속은 **두 번 소비되지 않고**, 일치하는 귀속이 없는 인용문은 나레이터로 남는다.
- **인용문 우선 분할:** 씬 분할은 **인용문 → 문장** 순서로 수행한다. 문장부터 자르면 여러 문장으로 이루어진 대사가 반토막 나 양쪽 모두 나레이터로 흘렀다 (gutenberg-103 기준 300개 중 86개가 다문장 대사; 음성 배정 씬 164 → 304).

---

## 7.10 Sleep Classics 오디오 파이프라인 계약 (2026-07-26 개정)

`sleep-classics-tts.mjs` → `sleep-classics-assemble.mjs` 경로의 **불변 계약**이다.

### 7.10.1 타임라인이 곧 오디오다 (Timeline-Is-Truth)

`audio-timeline.json`의 `startMs`/`endMs`는 **실제 렌더링된 나레이션과 일치해야 한다.**
- 씬 사이 간격은 **문장 경계 0.6초 / 강제 분할 연속 청크 0.05초**이며, 이 간격은 조립 시 **실제 무음 오디오로 삽입**된다 (`buildAudioConcatPlan`).
- 조립은 병합 결과를 `ffprobe`로 재측정하여 타임라인과의 오차가 **500ms를 초과하면 실패**시킨다. 자막이 어긋난 영상을 산출하는 것보다 실패가 낫다.
- 과거 회귀: 갭을 타임라인에만 반영하고 `-c copy`로 WAV를 붙여, 108.87분 타임라인 대비 실제 오디오가 104.63분이 되어 자막이 최대 **4분 24초** 앞섰다.

### 7.10.2 무음은 엔진이 아니라 타임라인이 소유한다

- 합성 호출에 `--silence-duration 0.05`를 지정하고, 생성된 씬 WAV는 앞뒤 무음을 **양방향 `silenceremove`로 트림**한 뒤 duration을 재측정한다 (30ms 온셋 가드 유지).
- 트림 실패 또는 결과가 빈 클립이면 원본을 보존한다(오디오 유실 금지).
- 과거 회귀: 씬당 앞 ~0.55초 + 뒤 ~0.6초 패딩이 431씬에 누적되어 약 7.4분의 정적을 만들었고, 낭독이 늘어지는 주된 원인이었다.

### 7.10.3 발화속도 캘리브레이션

`charsPerMinute`는 **공백 제외 한국어 글자수 ÷ 전체 타임라인 분(나레이션 + 간격)** 기준이다. 트림 후 실측 271자/분으로 프로필의 **270이 정확함을 확인**했다(`speechRateCalibration`). 트림 전에는 패딩 때문에 253으로 관측되므로 **반드시 트림 이후에 측정**한다.

### 7.10.3b 자막은 TTS 씬과 분리한다 (2026-07-27 신설)

**자막 큐는 씬 경계와 무관하게 재산출한다.** TTS 씬 크기(`MAX_TTS_CHAR_LIMIT = 200`)는 ONNX 텐서 한계이지 가독 한계가 아니다. 씬 1개 = 자막 1개로 두면 200자 자막이 5줄로 33초간 화면 좌우 끝까지 깔린다(실측).

- `buildCaptionCues`가 `subtitle-service.mjs`의 `splitTextIntoCues`(26 grapheme 규칙)로 큐를 재분할하고, 각 큐에 씬 구간을 **길이 비례로 배분**한다. 큐는 씬을 빈틈·겹침 없이 타일링한다.
- **개행 정규화 필수:** SRT에서 빈 줄은 큐의 끝이다. 각색 대본의 챕터 제목 뒤 `

`이 그대로 실려 561씬 중 9개 자막이 본문을 잃고 고아 블록을 만들었다.
- 화자 접두사(`[파스파르투]`)는 **씬의 첫 큐에만** 붙인다.
- **버닝 마진은 libass 스크립트 좌표(약 384폭) 기준**이며 픽셀이 아니다. 1920×1080 렌더 실측으로 `MarginL/R=32`, `MarginV=20`(하단 86px)을 사용한다.
- 실측 (gutenberg-103, 561씬): 큐 **1,923개**, 중앙값 22자/3.3초, 최대 36자/5.5초, 80자 초과 0, 7초 초과 0, SRT 형식 위반 0.

### 7.10.4 합성 경로 · 재개 · 잔재 정리

- **HTTP 우선:** `supertonic.baseUrl`의 `/health`가 응답하면 `POST /api/tts`를 사용한다 (실측 4.65초/씬). 미기동 시 CLI 폴백 (6.8초/씬 — 씬마다 ONNX 모델 재로드).
- **재개(기본값):** `audio/scene-index.json`이 `sha256(text|voice|speed|totalStep)` 키로 클립의 신원을 기록한다. 키가 일치하고 WAV가 존재할 때만 재사용하며, 대본이 수정되면 자동으로 재합성한다. `--force`로 전량 재합성.
- **잔재 정리:** 현재 대본이 참조하지 않는 `scene-NNNN.wav|txt`는 실행 끝에 삭제한다 (과거 한 잡에 431씬 대비 2,513개 WAV가 잔류).
- **실행 리포트:** `tts-report.json` (실패 씬, 제거된 무음, 실측 발화속도, 사용 엔진, 재사용 씬 수).

---

### 7.10.5 CapCut 핸드오프는 사실만 표기한다 (2026-07-27)

`buildCapCutHandoff`는 **영상 트랙과 CapCut 설치가 둘 다 있을 때만** `mode: "capcut-draft"`를 표방한다. 그 외에는 `mode: "manual-import"`로 "수동으로 가져오세요"를 명시한다. 과거에는 export 디렉토리에 573바이트 JSON을 쓰고 "CapCut 프로젝트 목록에서 선택하세요"라고 안내했는데, CapCut 프로젝트는 `draft_content.json` + `draft_meta_info.json`이 **CapCut 자신의 드래프트 폴더**에 있어야 하므로 찾을 수 있는 것이 애초에 없었다.

> 실제 어댑터(`capcut/assemble-capcut.mjs` → `build_editable_draft.py`)와 venv·드래프트 폴더·캡션 스타일은 모두 존재한다. 연결은 미이행 상태이며, 연결 전까지 표기를 사실에 맞춘 것이다.

---

## 7.11 챕터별 맥락 이미지 파이프라인 (2026-07-26 신설)

`sleep-classics` 영상은 단일 앰비언트 정지 이미지 1장을 전체 러닝타임에 반복 사용했다. 이를 **챕터 맥락에 맞는 이미지 트랙**으로 대체한다. §7.5 `static-ambient` 원칙(인물 없음 · QA 자동 패스 금지)은 그대로 유지된다.

### 7.11.1 2단계 분리 (토큰 계약)

| 단계 | 스크립트 | 비용 |
|---|---|---|
| ① 슬롯 계획 + 프롬프트 작성 | `scripts/sleep-classics-images.mjs --prompts` | **외부 토큰 0** (로컬 `gemma4:12b`) |
| ② Flow 이미지 생성 + QA | `scripts/sleep-classics-images.mjs --generate` | Flow 계정 페이싱 종속 |

자동 연쇄 없음 — 콘솔에서 각각 별도 버튼이다.

### 7.11.2 결정적 슬롯 계획 (`chapter-image-planner.mjs`)

- `audio-timeline.json`을 챕터(`chunkId`) 단위로 묶고, 챕터마다 `ceil(챕터길이 / imageHoldSeconds)`장을 배정한다 (`imageHoldSeconds` 기본 **150초** — 저자극 수면 시청 페이싱).
- **하나의 이미지는 두 챕터에 걸치지 않으며**, 슬롯은 챕터 내부를 빈틈없이 타일링한다. 조립기가 이미지 전환을 자막·오디오와 **동일한 시계**에 정렬할 수 있어야 하기 때문이다.
- 각 슬롯은 그 구간에 실제로 낭독되는 텍스트(최대 600자)를 발췌로 보유한다. 동일 타임라인 → 항상 동일 계획.
- 실측: gutenberg-103 (108.9분) → **52슬롯**.

### 7.11.3 로컬 프롬프트 변환 (외부 토큰 0)

- `ollama.baseUrl`의 `visionModel`(기본 `gemma4:12b`)에 `temperature: 0`, 고정 seed로 슬롯당 1회 호출. 실측 **52슬롯 207초**, 재실행 시 발췌 해시가 같으면 **0초 재사용**.
- 시스템 프롬프트는 **배경만** 묘사하도록 강제한다: 장소·시간대·날씨·계절·광원·소품. 줄거리 요약 금지, **인물·글자·로고 금지**.
- `sanitizeImagePrompt`가 모델 출력을 신뢰하지 않고 후처리한다: 잡담 접두/접미 제거, 따옴표 제거, **인물 명사 제거**, 길이 상한, 공용 스타일 접미사 1회 부착. 살릴 수 없으면 `null`을 반환해 해당 슬롯을 실패로 남긴다(가짜 프롬프트 금지).

### 7.11.4 static-ambient 체크리스트 (§7.5 준수 — 자동 패스 아님)

`runStaticAmbientChecklist`가 실제로 검사한다: `slots_present` · `file_exists` · `format` · `min_resolution`(1280×720 이상) · `timeline_coverage`(전 구간 커버, 허용 오차 1초). 리포트는 `image-qa-report.json`에 `gateType: "static-ambient-checklist"`, `passedChecks[]`, `failedChecks[]`, `failures[]`로 기록되며, **실패 시 IMAGES 실패**로 처리한다.

### 7.11.5 조립 (`sleep-classics-assemble.mjs`)

- `chapter-image-manifest.json`이 있고 QA를 통과했으며 모든 슬롯에 파일이 있을 때만 이미지 트랙을 사용한다. 하나라도 어긋나면 **기존 단일 앰비언트 이미지로 폴백**한다(검은 화면 구간이 생기는 영상을 내보내는 것보다 낫다). 결과는 `visualMode: "chapter-images" | "ambient-still" | "solid-colour"`으로 보고된다.
- 슬롯마다 무음 세그먼트를 개별 렌더링한 뒤 `-c copy`로 이어붙인다. 50장짜리 2시간 영상을 단일 `filter_complex`로 처리하지 않기 위함이다.
- 켄번스(zoompan)는 **사용하지 않는다.** 정지 이미지 + 1초 페이드 인/아웃이 저자극 수면 포맷에 더 적합하고, 수 시간 분량에서 인코딩 비용도 훨씬 낮다.

### 7.11.5b Flow 제출 페이싱 계약 (**되먹임 주의**)

- `minSubmitGapMs`(기본 60초)는 **슬롯별** 로컬 스로틀이고, `failureCooldownMs`(기본 30분)는 **Flow가 실제로 거부**했을 때의 백오프다. **이 둘을 섞으면 안 된다.**
- 과거 회귀: 러너가 간격보다 빨리 제출 → 페이서가 자기 스로틀로 `FLOW_RATE_LIMITED`를 던짐 → 프로바이더가 이를 Flow 거부로 오인해 **30분 벌칙** 적용 → 몇 초 만에 6계정 전부 잠김 → 52장 중 **49장 즉시 실패**. 실측 확인: 6슬롯이 21~29분 쿨다운(`source: "rate-limit-detected"`).
- 계약: 페이서의 자체 거부는 `localPacing: true`로 표시하며, **프로바이더는 이 경우 장기 쿨다운을 적용하지 않는다.**
- 러너는 **`minSubmitGapMs / 슬롯수` 간격으로 선제 제출**하여 애초에 스로틀을 건드리지 않는다. 실패 시에는 다른 슬롯으로 회전하고, 전 슬롯 소진 시 **가장 먼저 풀리는 슬롯**까지만 대기한다.
- 프로바이더의 `outputPath`는 **잡 디렉토리 상대경로**다. 그대로 저장하면 이후 모든 `existsSync`가 실패하므로 반드시 `resolveGeneratedImagePath`로 고정한다.

### 7.11.5c 프롬프트 캐시 키는 **레시피까지** 포함한다

프롬프트 재사용 판정 해시에 발췌·챕터 제목·도서명·윤곽만 넣으면, **프롬프트 템플릿 자체를 고쳐도 캐시가 그대로 적중**해 변경이 조용히 무시된다. 실측: 인물 스케일 문구를 강화한 뒤 45개가 전부 "재사용"으로 나왔다.

`PROMPT_RECIPE_VERSION`(시스템 프롬프트·인물 절·스타일 접미사·앵커 강제 로직을 아우르는 식별자)을 `buildPromptCacheKey`에 포함한다. **프롬프트를 만들어내는 코드를 고치면 반드시 이 상수를 올린다.**

### 7.11.6 산출물

`image-plan.json` (슬롯 + 프롬프트 + 발췌 해시) · `images/<slotId>.png` · `chapter-image-manifest.json` · `image-qa-report.json` · `video-segments/`.

---

## 8. 개발자/에이전트 지침 및 변경 가이드 (Maintainer Instructions)

1. **문서 동기화 의무 (Mandatory Document Update):**
   - 시스템 파이프라인 스테이지 변경, 스키마 수정, 주요 락 또는 프로비저닝 로직 수정 시 **반드시 본 문서(`research.md`)를 즉시 수정**해야 합니다.
2. **테스트 주도 변경 (RED/GREEN Workflow):**
   - 코드 변경 시 먼저 `test/yadam/` 내에 실패하는 테스트(RED)를 작성하고, 구현 후 성공(GREEN)을 확인한 뒤 커밋하십시오.
3. **결정성 및 Provenance 유지:**
   - LLM 결과물 수리(Repair) 시 앵커 텍스트 원문을 유지해야 하며, 위조된 QA 상태(Pass Shell)를 승격시키지 마십시오.
