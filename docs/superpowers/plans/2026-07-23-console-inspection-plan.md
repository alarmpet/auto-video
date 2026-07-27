# 콘솔(CLI) 및 웹 대시보드 통합 인스펙터 개정 계획서 (Rev 2)

> **IMPORTANT GUIDELINE:**
> 본 계획서는 [research.md](file:///c:/Users/petbl/auto-video/research.md) 및 [2026-07-23-console-inspection-plan-review.md](file:///c:/Users/petbl/auto-video/docs/superpowers/reviews/2026-07-23-console-inspection-plan-review.md) 리뷰 검증 결과를 완전 수렴하여 개정(Rev 2)된 단일 이행 계획서입니다.
> **아키텍처 변경, 신규 기능 추가, 리팩토링 또는 주요 코드 변경 작업 수행 시에는 반드시 본 문서를 업데이트하고 이를 우선적으로 참조하십시오.**

---

## 1. 리뷰 타당성 검증 및 반영 결과 (Review Audit Summary)

`2026-07-23-console-inspection-plan-review.md` 지적 사항 12개 항목을 코드베이스 대조 및 아키텍처 관점에서 정밀 검증하였으며, **12개 항목 전체가 100% 타당함을 확인하고 개정 계획서에 전면 반영**하였습니다.

```
┌────┬─────────┬─────────────────────────────────────────────────────────────────────────────┬────────────────────────────────────────────────────────┐
│ #  │ 심각도  │ 검증 항목 (Review Finding)                                                 │ 조치 및 개정 계획 반영 사항                             │
├────┼─────────┼─────────────────────────────────────────────────────────────────────────────┼────────────────────────────────────────────────────────┤
│ 1  │ **높음**│ API 경로 `/api/jobs/inspect` 충돌 (`jobId="inspect"` 파싱 404 오류)         │ `GET /api/jobs/:jobId/inspect?target=` RESTful 경로 변경│
│ 2  │ **높음**│ UI 필드 매핑 불일치 (`englishName`, `over-shoulder`, anchor 위치 등)        │ 아티팩트 스키마(SSOT) 대조 표 확정 및 읽기전용 정규화  │
│ 3  │ **높음**│ 부분 완료 잡(Partial Job) 처리 부재 (`undefined.length` 브라우저 오류)      │ 공통 Inspect Envelope (`stageHints`, `missing`) 도입  │
│ 4  │ 중간    │ 대용량 프롬프트 일괄 로드 지연 (수 MB 페이로드 브라우저 멈춤)                │ `target=summary` 기본값 + 웹 탭 전환 시 Lazy Load 적용 │
│ 5  │ 중간    │ 이미지 서빙 경로 부재 (브라우저 `file://` 접근 불가)                        │ `GET /api/jobs/:jobId/file` 보안 샌드박스 API 추가     │
│ 6  │ 중간    │ 기존 audit 도구 및 P0 QA 신호(`unrepairedWarnings`, `AUDIO_FAILED` 등) 미통합│ audit JSON 읽기 + 요약 탭 품질 스트립(Quality Strip)   │
│ 7  │ 중간    │ 탭 명칭/IA 불일치                                                          │ `[요약] [대본] [캐릭터] [장면 프롬프트] [운영]` 확정    │
│ 8  │ 중간    │ CLI definitions 명세 부족 (`target`, `format`, `full`, `strict`)           │ `cli-args.mjs` 표준 호환 인스펙터 명세 정의            │
│ 9  │ 낮음    │ 단일 거대 변경 위험                                                         │ Phase 0(CLI) → Phase 1(웹 탭) → Phase 2(이미지/진단) 분할│
│ 10 │ 낮음    │ 읽기/쓰기 바운더리 모호                                                     │ **Global Constraint**: "읽기 전용 관측 계층, 쓰기 없음" │
└────┴─────────┴─────────────────────────────────────────────────────────────────────────────┴────────────────────────────────────────────────────────┘
```

---

## 2. 핵심 원칙 및 아티팩트 데이터 출처 표 (SSOT Data Mapping)

### 2.1 대시보드 탭 IA 구조
```text
[📊 요약]  [📜 대본]  [👥 캐릭터]  [🎬 장면 프롬프트]  [⚙️ 운영]
```
- **[📊 요약]:** 진행 스테이지 힌트(`stageHints`), 품질 스트립, 누락 아티팩트 목록(`missingArtifacts`).
- **[📜 대본]:** `script/final.txt` 전문, 씬별 자막 테이블, QA 검수 결과. (대화 구분은 표시용 라벨 휴리스틱으로만 처리).
- **[👥 캐릭터]:** `planning/story-bible.json` (`name`, `englishName`) + `current-reference-set.json` (`appearanceAnchors`, `wardrobeAnchors`) + Pairwise QA 배지 + 썸네일.
- **[🎬 장면 프롬프트]:** Visual Slot별 타임라인, 한글 씬 텍스트 ↔ 영문 `positivePrompt` 대조, `castOnFrame` 매핑 현황.
- **[⚙️ 운영]:** 기존 잡 상태, CapCut 폴더 액션, 승인 폼(`select-concept`, `approve-production` 등), history 테이블.

### 2.2 데이터 출처 매핑 (SSOT)

| 탭 / 영역 | 화면 표시 항목 | 실제 아티팩트 파일 경로 | 비고 / 정규화 규칙 |
|---|---|---|---|
| 대본 | 대본 전문 | `script/final.txt` | 없으면 `null` |
| 대본 | 씬별 자막 | `script/script-scenes.json` | `sourceText`, `ttsNormalizedText` |
| 대본 | 씬 듀레이션 | `render-plan.json` 또는 `audio-timeline.json` | 오디오 합성 이전 잡은 "—" 표시 |
| 대본 | QA 리포트 | `script/qa-report.json` | gateStatus + raw checks 배열 |
| 캐릭터 | 한글/영문 이름 | `planning/story-bible.json` | `name`, `englishName` (`roman` 필드 사용 안 함) |
| 캐릭터 | 프롬프트 앵커 | `assets/character-references/current-reference-set.json` | `appearanceAnchors`, `wardrobeAnchors` |
| 캐릭터 | Pairwise QA | `assets/character-references/identity-distinctness-report.json` | `status`, `flaggedPairs` |
| 캐릭터 | 썸네일 이미지 | `assets/character-references/chars/<id>/identity.png` | `GET /api/jobs/:jobId/file` 통해 서빙 |
| 장면 | 컴파일 프롬프트 | `assets/compiled-image-requests/<assetId>.json` | 통과본 우선, 없으면 `.authored.json` |
| 장면 | Visual Slot 시간 | `render-plan.json` 또는 `audio-handoff` | `startSeconds`, `endSeconds` |
| 장면 | 샷 리듬 | `compiled-image-request` | enum: `close-up`, `wide`, `over-shoulder` |

---

## 3. 공통 응답 봉투 및 보안 API 명세 (Envelope & Security Spec)

### 3.1 공통 Inspect Envelope (Partial Job 안전)
`GET /api/jobs/:jobId/inspect?target=summary|script|characters|scenes|all` 및 CLI JSON 공통 응답:

```json
{
  "ok": true,
  "command": "inspect",
  "result": {
    "jobId": "job-20260723-143000-a1b2c3d4",
    "jobDir": "c:/Users/petbl/auto-video/exports/job-20260723-143000-a1b2c3d4",
    "stageHints": {
      "hasScript": true,
      "hasStoryBible": true,
      "hasReferenceSet": false,
      "hasCompiledPrompts": false
    },
    "missingArtifacts": [
      "assets/character-references/current-reference-set.json",
      "render-plan.json"
    ],
    "target": "summary",
    "summary": { ... },
    "script": null,
    "characters": null,
    "scenes": null,
    "warnings": ["characters: reference set not published yet"]
  }
}
```

### 3.2 이미지 파일 서빙 API 명세 (`GET /api/jobs/:jobId/file`)
- **경로:** `GET /api/jobs/:jobId/file?path=assets/character-references/chars/char-01/identity.png`
- **보안 검증 (Path Confinement):**
  - `resolveJobDirSafe(exportsRoot, jobId)`를 거쳐 지정된 잡 디렉토리 내부 경로임을 `assertRealPathWithin`으로 검증.
  - 상위 디렉터리 접근(`..`), 절대 경로, 샌드박스 이탈 시 즉시 HTTP 400/403 반환.
  - 확장자 허용 목록: `.png`, `.jpg`, `.jpeg`, `.webp` (이미지 외 파일 접근 불가).

---

## 4. CLI 인터페이스 명세 (`cli-args.mjs` 통합)

```javascript
// scripts/auto-video-pipeline.mjs definitions
inspect: {
  job: { type: "string", required: true },
  target: { type: "string", required: false, enum: ["summary", "script", "characters", "scenes", "all"] },
  format: { type: "string", required: false, enum: ["text", "json"] },
  full: { type: "boolean", required: false },    // 프롬프트 자르기(truncate) 해제
  strict: { type: "boolean", required: false }   // 아티팩트 미존재 시 non-zero exit
}
```

- **실행 예시:**
  ```bash
  # 요약 대시보드
  node scripts/auto-video-pipeline.mjs inspect --job exports/job-20260723-xxxx

  # 대본 상세 조회
  node scripts/auto-video-pipeline.mjs inspect --job exports/job-20260723-xxxx --target script

  # 파이프 연동용 JSON
  node scripts/auto-video-pipeline.mjs inspect --job exports/job-20260723-xxxx --target characters --format json
  ```

---

## 5. 단계별 이행 페이즈 (Phased Implementation Plan)

### 📌 Phase 0: 읽기 전용 인스펙터 코어 서비스 & CLI (`inspect-service.mjs`)
- **목표:** 웹 UI 없이도 CLI 터미널에서 즉시 대본/캐릭터/프롬프트를 검사할 수 있는 핵심 파서 모듈 구축.
- **작업 내용:**
  - `scripts/lib/yadam/inspect-service.mjs` 구현 (SSOT 파일 파싱, 공통 Envelope 생성, Pretty-text 터미널 서식 변환).
  - `scripts/auto-video-pipeline.mjs`에 `inspect` 커맨드 연동.
  - Unit Fixture 기반 `test/yadam/inspect.test.mjs` 검증 수트 작성 (Partial job, path traversal, target filtering).

### 📌 Phase 1: 서버 RESTful API & 대시보드 [요약], [대본], [운영] 탭
- **목표:** 브라우저 대시보드(`http://127.0.0.1:8787/`)에 REST API 연결 및 기본 탭 UI 확장.
- **작업 내용:**
  - `scripts/yadam-dashboard-server.mjs`에 `GET /api/jobs/:jobId/inspect` 라우팅 추가 (기존 generic `/api/jobs/` 선행 분기 처리).
  - `index.html`, `app.js`, `styles.css`에 탭 IA 구성 및 `[요약]`, `[대본]`, `[운영]` 탭 렌더링 연동.

### 📌 Phase 2: 이미지 파일 서빙 API & [캐릭터], [장면 프롬프트] 탭
- **목표:** 캐릭터 시트 썸네일 서빙 및 컴파일 프롬프트 대조 뷰어 완성.
- **작업 내용:**
  - `scripts/yadam-dashboard-server.mjs`에 `GET /api/jobs/:jobId/file` 샌드박스 API 구축.
  - `[캐릭터]` 탭 (프로필 카드 + 앵커 태그 + 레퍼런스 썸네일) 및 `[장면 프롬프트]` 탭 (Visual Slot 아코디언 + 컴파일 positivePrompt 대조) 구현.

### 📌 Phase 3: 기존 Audit JSON 및 P0 품질 신호 스트립 통합
- **목표:** 파이프라인 품질 신호 가시화 완성.
- **작업 내용:**
  - `unrepairedWarnings`, `AUDIO_FAILED` 인시던트, `identity-distinctness-report`를 요약 탭의 **품질 신호 스트립(Quality Strip)**으로 시각화.

---

## 6. 검증 및 테스트 수트 계획 (Verification Plan)

### 6.1 자동화 테스트 (`test/yadam/inspect.test.mjs`)
- `test/yadam/fixtures/inspect-job/` 미니 픽스처 환경 구축.
- **테스트 케이스:**
  1. `inspectJobSummary`: 모든 아티팩트가 존재하는 완전 잡 정상 파싱 검증.
  2. `inspectPartialJob`: 스크립트만 존재하는 부분 완료 잡에서 HTTP 200 + `stageHints` + `missingArtifacts` 검증.
  3. `inspectFieldNormalization`: `englishName`, `appearanceAnchors`, `over-shoulder` 등 SSOT 필드 명칭 정상 파싱 검증.
  4. `inspectApiRoute`: `GET /api/jobs/:jobId/inspect` 호출 시 generic job detail로 새지 않고 인스펙터 데이터를 반환하는지 검증 (회귀 방지).
  5. `inspectFileSecurity`: `GET /api/jobs/:jobId/file?path=../../etc/passwd` 상위 경로 탈출 시도 시 400/403 차단 검증.

### 6.2 CLI & 웹 수동 실행 검증
```bash
# 1. CLI 터미널 출력 확인
node scripts/auto-video-pipeline.mjs inspect --job exports/job-sample
node scripts/auto-video-pipeline.mjs inspect --job exports/job-sample --target script

# 2. 웹 대시보드 브라우저 테스트
npm run yadam:dashboard
# http://127.0.0.1:8787 접속 후 요약/대본/캐릭터/장면 탭 클릭 동작 확인
```
