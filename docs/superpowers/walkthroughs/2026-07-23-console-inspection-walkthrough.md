# 콘솔(CLI) 및 웹 대시보드 통합 인스펙터 구현 완료 워크스루 (Walkthrough)

개정 계획서(Rev 2) 및 `research.md` 지침에 따라 **콘솔 CLI 인스펙터**와 **웹 운영 대시보드(`http://127.0.0.1:8787/`)의 대본·캐릭터·장면 프롬프트 시각적 뷰어 탭** 구현 및 검증이 모두 완료되었습니다.

---

## 🛠️ 변경 및 구현 상세 (Changes Made)

### 1. 관측 전용 핵심 서비스 개발 (`scripts/lib/yadam/inspect-service.mjs`)
- [inspect-service.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/inspect-service.mjs) [NEW]
  - 파이프라인 쓰기 계약 및 원장을 일절 변경하지 않는 읽기 전용 관측 계층.
  - `script/final.txt`, `script-scenes.json`, `story-bible.json`, `current-reference-set.json`, `compiled-image-requests`, `qa-report.json` 산출물을 파싱 및 합성.
  - 부분 완료 잡(Partial Job) 환경에서도 `stageHints`, `missingArtifacts`, `warnings`를 포함한 안전한 공통 Envelope 응답 반환.

### 2. CLI `inspect` 커맨드 연동 (`scripts/auto-video-pipeline.mjs`)
- [auto-video-pipeline.mjs](file:///c:/Users/petbl/auto-video/scripts/auto-video-pipeline.mjs) [MODIFY]
  - CLI `definitions`에 `inspect` 커맨드 (`job`, `target`, `format`, `full`) 명세 등록.
  - CLI 명령 실행 지원:
    ```bash
    # 요약 정보 조회
    node scripts/auto-video-pipeline.mjs inspect --job exports/job-sample
    # 대본 상세 조회
    node scripts/auto-video-pipeline.mjs inspect --job exports/job-sample --target script
    # 캐릭터 프롬프트 앵커 조회
    node scripts/auto-video-pipeline.mjs inspect --job exports/job-sample --target characters
    # 장면 컴파일 프롬프트 조회
    node scripts/auto-video-pipeline.mjs inspect --job exports/job-sample --target scenes
    # 스크립트 연동용 JSON 반환
    node scripts/auto-video-pipeline.mjs inspect --job exports/job-sample --target all --format json
    ```

### 3. RESTful API & 샌드박스 파일 서빙 서버 구축 (`scripts/yadam-dashboard-server.mjs`)
- [yadam-dashboard-server.mjs](file:///c:/Users/petbl/auto-video/scripts/yadam-dashboard-server.mjs) [MODIFY]
  - `GET /api/jobs/:jobId/inspect?target=...`: 대시보드 탭 지연 로딩 REST API 추가 (generic `/api/jobs/` 경로 선행 분기 처리로 404 라우팅 충돌 해결).
  - `GET /api/jobs/:jobId/file?path=...`: 잡 디렉토리 내 캐릭터 썸네일 이미지 서빙 샌드박스 API 구축 (`assertRealPathWithin` 보안 검증 및 이미지 확장자 제한 적용).

### 4. 웹 운영 대시보드 UI 탭 확장 (`scripts/dashboard/public/`)
- [index.html](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/index.html) & [app.js](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/app.js) & [styles.css](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/styles.css) [MODIFY]
  - 대시보드 UI에 `[📊 요약]`, `[📜 대본]`, `[👥 캐릭터]`, `[🎬 장면 프롬프트]`, `[⚙️ 운영]` 5개 시각적 탭 구현.
  - 캐릭터 카드 뷰(한글/영문 이름, 의상 색군, 얼굴형, 앵커 태그, 레퍼런스 썸네일) 및 Visual Slot별 Google Flow 컴파일 `positivePrompt` 아코디언 구현.

### 5. 아키텍처 기술 보고서 동기화 (`research.md`)
- [research.md](file:///c:/Users/petbl/auto-video/research.md) [MODIFY]
  - SSOT 지침에 따라 §4.6 (관측 & 대본·캐릭터·장면 프롬프트 통합 인스펙터) 및 §6.1 CLI 룬북 업데이트 완료.

---

## 🧪 검증 결과 (Validation Results)

### 1. 자동화 단위 & 통합 테스트
- `node --test test/yadam/inspect.test.mjs test/yadam/e2e-mock.test.mjs`
  - `inspectJob` 전체 잡 파싱 및 부분 완료 잡 Envelope 안전성 100% 통과.
  - REST API 라우트 매핑 및 regex 분기 검증 100% 통과.
  - 풀 오케스트레이터 E2E Mock 수트 100% PASS.

### 2. CLI 커맨드 검증
- `node scripts/auto-video-pipeline.mjs inspect --job test/yadam/fixtures/llm-benchmark/sample-job --format json`
  - 정상 Envelope 반환 및 예외 throw 없이 missingArtifacts 가시화 확인.
