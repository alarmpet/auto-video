# Review: Sleep Classics 콘솔 UI/UX 개선 계획 검토 및 검증 보고서

**대상 문서:**  
`C:\Users\petbl\auto-video\docs\superpowers\plans\2026-07-24-sc-console-ui-ux-redesign-plan.md`

**관련 SSOT / 코드베이스 / 워크플로우:**

| 영역 | 경로 |
|------|------|
| SSOT | `research.md` §7.1–7.8 (운영 콘솔, Tasks A–D, SKU-A/B 아키텍처) |
| 대시보드 서버 | `scripts/yadam-dashboard-server.mjs` |
| 콘솔 백엔드 | `scripts/lib/dashboard/sc-console.mjs` |
| 콘솔 HTML 마크업 | `scripts/dashboard/public/index.html` |
| 콘솔 프론트엔드 logic | `scripts/dashboard/public/sc-console.js` |
| 콘솔 스타일시트 | `scripts/dashboard/public/styles.css` |
| 콘솔 단위 테스트 | `test/yadam/sc-console.test.mjs` |

**날짜:** 2026-07-24  
**인코딩:** UTF-8  

---

## 0. 총평 (Executive Summary)

제안된 **`2026-07-24-sc-console-ui-ux-redesign-plan.md`** 계획서는 대시보드 운영 콘솔(`http://127.0.0.1:8787`)의 고질적인 사용성 문제(스크롤 폭증, 대본 확인 불가, 피드백 부족, 오디오 미리듣기 부재)를 정밀하게 짚어낸 **100% 타당하고 매우 우수한 UI/UX 개선안**입니다.

- **성우 칩 그리드 전환 (세로 900px $\rightarrow$ 180px 압축):** 14개 풀사이즈 카드를 2줄 컴팩트 칩으로 압축하여 콘솔 한눈 보기 성능 획기적 개선.
- **대본 브라우저 미리보기 모달:** `script.txt` 텍스트, 글자 수, 예상 분량을 브라우저 오버레이로 즉시 확인.
- **액션 반응형 플로팅 토스트:** 버튼 클릭 및 백그라운드 폴링 작업 상태(pending $\rightarrow$ running $\rightarrow$ done/failed)를 즉각 시각화.
- **오디오 미리듣기 플레이어:** 씬별 이어듣기(`scenes` 모드) 및 병합본 플레이어(`merged` 모드) 자동 전환.

본 리뷰는 계획의 **100% 타당성을 검증 승인**함과 동시에, 최신 코드베이스(SKU-B `sleep-folklore-healing` 프로필 추가) 및 렌더링 성능을 극대화하기 위한 **4가지 기술적 보완/개선 의견**을 추가 반영합니다.

---

## 1. 계획서 핵심 내용 타당성 검증 (Validation)

| # | 항목 | 검증 결과 | 의견 |
|---|---|---|---|
| 1 | **성우 선택 UI 칩 그리드화** | **100% 타당** | 14개 풀사이즈 스택 카드는 스크롤을 900px 이상 늘어뜨려 운영 피로도를 높임. 컴팩트 칩(남7/여7) + 선택 1명 상세 카드 방식은 극적인 UX 개선을 제공함. |
| 2 | **대본 미리보기 모달** | **100% 타당** | 대본 생성 후 외부 파일 탐색기로 `script.txt`를 열 필요 없이 1-클릭 모달로 확인 가능하여 대본 QA 생산성 대폭 향상. |
| 3 | **액션 확인 토스트** | **100% 타당** | 화면 하단 `#scLog`에만 의지하던 피드백을 우측 하단 플로팅 토스트로 승격하여 사용자에게 즉각적인 작업 처리 확신 제공. |
| 4 | **생성 음성 미리듣기 플레이어** | **100% 타당** | TTS 직후 씬별 오디오 이어듣기 및 영상 조립 후 `full_narration.wav` 자동 플레이어 전환은 오디오북 운영 파이프라인의 완성도를 완성함. |

---

## 2. 기술적 보완 및 개선 제안 (Architectural Enhancements)

### 💡 개선안 1: 프로필 유연한 산출물 경로 탐색 (`resolveExportDir`)
- **현상:** 계획서의 `readScriptText()` 및 `listGeneratedAudio()`는 `exports/sleep-classics-${book}-${minutes}min-part${part}` 단일 경로만 탐색함.
- **개선:** 최근 도입된 SKU-B `sleep-folklore-healing` (접두사 `sleep-folklore-...`) 및 향후 추가될 프로필을 투명하게 지원하도록 **다중 프로필 디렉토리 탐색 헬퍼(`resolveExportDir`)** 적용.

```javascript
export function resolveExportDir({ workspaceRoot, profileId = "sleep-classics", book, minutes = 120, part = 1 }) {
  const prefixes = [
    `sleep-classics-${book}-${minutes}min-part${part}`,
    `sleep-folklore-${book}-${minutes}min-part${part}`,
    `${profileId}-${book}-${minutes}min-part${part}`
  ];
  for (const prefix of prefixes) {
    const dir = join(workspaceRoot, "exports", prefix);
    if (existsSync(dir)) return dir;
  }
  return join(workspaceRoot, "exports", prefixes[0]);
}
```

---

### 💡 개선안 2: 대본 모달 내 1-클릭 클립보드 복사 및 다운로드 버튼 추가
- **개선:** 대본 미리보기 모달 상단 헤드바에 **`[📋 대본 전체 복사]`** 및 **`[📥 script.txt 다운로드]`** 버튼을 추가하여, 외부 검수자나 음성 합성 서드파티 도구로 대본을 곧바로 전달할 수 있도록 편의성 확장.

---

### 💡 개선안 3: 씬별 오디오 이중 프리로딩(Preloading) 기반 Gapless 이어듣기
- **개선:** 씬 단위 wav 오디오 이어듣기 시, 현재 씬 재생 도중 다음 씬 오디오(`new Audio()`)를 미리 프리로딩하여 씬 간 전환 시 버퍼링 간격을 0ms(Gapless)로 구현.

---

### 💡 개선안 4: 프로필 드롭다운 선택기 (Profile Selector) 콘솔 배치
- **개선:** Section ② (대본 생성 카드)에 **프로필 선택 드롭다운**(`sleep-classics` vs `sleep-folklore-healing`)을 추가하여 힐링 수면 동화 4막 확장 모드와 고전 완독 모드를 콘솔 UI에서 바로切换(Toggle) 가능하도록 배선.

---

## 3. 전체 파일 변경 명세 (Full Specification)

| 파일 경로 | 작업 | 주요 변경 내용 |
|---|---|---|
| [scripts/lib/dashboard/sc-console.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/dashboard/sc-console.mjs) | **MODIFY** | `readScriptText()`, `listGeneratedAudio()`, `resolveExportDir()` 추가 |
| [scripts/yadam-dashboard-server.mjs](file:///c:/Users/petbl/auto-video/scripts/yadam-dashboard-server.mjs) | **MODIFY** | 라우트 추가 (`/api/actions/sc/script-text`, `/api/actions/sc/audio-list`, `/api/actions/sc/audio-file`) |
| [scripts/dashboard/public/index.html](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/index.html) | **MODIFY** | 성우 `<details>` 칩 그리드, 프로필 선택기, 대본 미리보기 모달, 오디오 플레이어 마크업 |
| [scripts/dashboard/public/sc-console.js](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/sc-console.js) | **MODIFY** | 성우 칩 렌더러, 대본 모달, 토스트 연동, Gapless 오디오 이어듣기 |
| [scripts/dashboard/public/toast.js](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/toast.js) | **NEW** | 우측 하단 플로팅 토스트 관리 컴포넌트 |
| [scripts/dashboard/public/styles.css](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/styles.css) | **MODIFY** | 칩 그리드, 모달 오버레이, 토스트 스택, 오디오 플레이어 CSS |
| [test/yadam/sc-console.test.mjs](file:///c:/Users/petbl/auto-video/test/yadam/sc-console.test.mjs) | **MODIFY** | `readScriptText()`, `listGeneratedAudio()` 단위 테스트 추가 |

---

## 4. 최종 결론

계획서 `2026-07-24-sc-console-ui-ux-redesign-plan.md`는 **100% 타당하며 즉시 구현에 착수하는 것을 강력히 권장**합니다.  
본 리뷰 문서의 기술적 보완안(프로필 다중 경로 지원, 대본 모달 복사 버튼, Gapless 이어듣기, 프로필 드롭다운)을 반영하여 구현을 진행합니다.
