# auto-video 파이프라인 종합 워크플로우 분석 및 피드백 반영 개선 계획서 (Rev 2)

> **IMPORTANT GUIDELINE:**
> 본 계획서는 [research.md](file:///c:/Users/petbl/auto-video/research.md) 및 `auto-video` (Yadam Video Pipeline) 사의 19개 스테이지 파이프라인 분석과 사용자 피드백(User Review & Evaluation)을 수렴하여 개선 우선순위와 아키텍처 수정을 정의한 이행 계획서입니다.
> **아키텍처 변경, 신규 기능 추가, 리팩토링 또는 주요 코드 변경 작업 수행 시에는 반드시 본 문서를 업데이트하고 이를 우선적으로 참조하십시오.**

---

## 1. 총평 및 검증 결과 (Diagnostic & User Review Analysis)

사용자 피드백 심사에 따라 파이프라인의 실운영 병목(재생성 비용, 승인 루프, 락 안전성, 데이터 무결성)을 해결하기 위해 **우선순위(P0~P2)를 명확히 구조화**하고, §1 진단 대비 미반영 항목을 **명시적 이행/유예(Deferred) 목록으로 통합 관리**합니다.

```
┌───────────┬────────────────────────────────────────────────────────────────────────┐
│ 우선순위  │ 대상 영역 및 핵심 개선 목표                                           │
├───────────┼────────────────────────────────────────────────────────────────────────┤
│ P0 (긴급) │ • Ollama 수리 불가/비활성 시 unrepaired warning의 승인 차단 및 노출   │
│           │ • TTS 국소 수리가 approval_2를 불필요하게 invalidate하지 않도록 재정의 │
├───────────┼────────────────────────────────────────────────────────────────────────┤
│ P1 (중요) │ • scene-plan → audio scenes 바인딩에 location/cast 데이터 보존 계약    │
│           │ • audio normalizer 실패 시 AUDIO_FAILED 리포팅 + 0-byte 격리 가시화    │
│           │ • Flow 엘리먼트 타임아웃 분류 및 계정 순환/로테이션 정책 수립          │
├───────────┼────────────────────────────────────────────────────────────────────────┤
│ P2 (안정) │ • reference-set 버전 ↔ identity distinctness 리포트 해시 연동 무결성    │
│           │ • master-orchestrator stale lock 해제Heartbeat 및 강제 해제 로그 표준화│
└───────────┴────────────────────────────────────────────────────────────────────────┘
```

---

## 2. 세부 실행 계획 (Detailed Improvement Tasks)

### Task 1: [P0] Ollama 수리 불가/비활성 시 Unrepaired Warning 승인 차단 및 명시 - [x] COMPLETE
- **Files:**
  - `scripts/lib/pipeline/master-orchestrator.mjs`
  - `scripts/lib/yadam/approval-service.mjs`
  - `schemas/yadam/approval.schema.json`
- **Specification:**
  - `ollamaTextEnabled: false` 이거나 수리 실패 후 `unrepairedWarnings`가 남아 있는 경우, `gateStatus` 승격을 차단하거나 Approval 2 번들 내 `unrepairedWarnings` 항목을 필수로 수집하여 승인 시 운영자가 명시적으로 인지할 수 있도록 보장.

### Task 2: [P0] TTS 국소 수리 시 Approval 2 무효화(Invalidation) 범위 최소화 - [x] COMPLETE
- **Files:**
  - `scripts/lib/pipeline/stage-registry.mjs`
  - `scripts/lib/yadam/tts-service-core.mjs`
- **Specification:**
  - TTS 부분 재생성(partial repair/speed trim) 시 대본 텍스트 변경이 없는 단순 음성 교정은 Approval 2 전체 무효화 대신 `yadam.audio.manifest` 국소 갱신 패스로 승인 유지 연동.

### Task 3: [P1] Scene-Plan → Audio Scenes 간 Location/Cast 데이터 보존 계약 - [x] COMPLETE
- **Files:**
  - `scripts/lib/yadam/script-service.mjs`
  - `scripts/lib/yadam/images/visual-density-planner.mjs`
- **Specification:**
  - `scene-plan` 바인딩 시 `location` 및 `characterIds` 데이터를 `audio.scenes` 및 `visualSlots`에 유실 없이 전달하여 `visual-density-planner.mjs`의 `location_shift` (+3.0) 및 `focal_change` (+1.5) 점수 보정이 실제로 100% 작동하도록 연동.

### Task 4: [P1] Audio Normalizer 실패 시 AUDIO_FAILED 리포팅 & 0-byte 격리 가시화 - [x] COMPLETE
- **Files:**
  - `scripts/lib/yadam/audio-normalizer.mjs`
  - `scripts/lib/yadam/tts-service-core.mjs`
- **Specification:**
  - ffmpeg 정규화 실패 또는 0바이트 처리 시 조용히 멈추는 대신 `quarantine/audio`로 격리 후 대시보드 및 리포트에 `AUDIO_FAILED` 이벤트 및 명확한 에러 코드 전송.

### Task 5: [P1] Flow 타임아웃 분류 및 계정 로테이션 정책 강화 - [x] COMPLETE
- **Files:**
  - `scripts/lib/providers/google-flow/flow-live.mjs`
  - `scripts/lib/providers/google-flow/account-router.mjs`
- **Specification:**
  - Playwright 엘리먼트 타임아웃 발생 시 스크린샷 진단 저장과 동시에 당해 계정을 일시 쿨다운하고 다른 계정 슬롯으로 자동 로테이션 재시도하는 정책 도입.

### Task 6: [P2] Character Reference-Set ↔ Identity Report 버전 무결성 연동 - [x] COMPLETE
- **Files:**
  - `scripts/lib/yadam/images/reference-store.mjs`
  - `scripts/lib/yadam/images/identity-distinctness.mjs`
- **Specification:**
  - 캐릭터 시트 승격 시 `reference-set-r00N.json` 내에 `identity-distinctness-report.json`의 SHA-256 해시를 필수 매핑하여 캐릭터 일관성 회귀 방지.

### Task 7: [P2] Master Orchestrator Stale Lock Heartbeat 및 로그 표준화 - [x] COMPLETE
- **Files:**
  - `scripts/lib/pipeline/state-machine.mjs`
  - `scripts/lib/pipeline/master-orchestrator.mjs`
- **Specification:**
  - 300초 stale lock 격리 해제 시 소유자 PID, Heartbeat 타임스탬프 및 강제 해제 로그 사유를 표준화하여 간헐적 블록 현상 완전 방지.

---

## 3. 검증 계획 (Verification Plan)

### 3.1 자동화 테스트 (Automated Tests)
- `node --test test/yadam/differentiation-allocator.test.mjs`
- `node --test test/yadam/identity-distinctness.test.mjs`
- `node --test test/yadam/visual-gloss.test.mjs`
- `node --test test/yadam/script-validators.test.mjs`
- `node --test test/yadam/e2e-mock.test.mjs`

### 3.2 E2E 스모크 검증
- `npm run yadam:full-smoke` 및 대시보드 인터페이스를 통해 파이프라인 풀 수명주기 동작 검증.

