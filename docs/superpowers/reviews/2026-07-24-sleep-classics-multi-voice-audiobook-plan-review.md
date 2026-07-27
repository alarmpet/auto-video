# Review: Sleep Classics 다중 성우(멀티보이스) 오디오북 계획 검토 및 검증 보고서

**대상 문서:**  
`C:\Users\petbl\auto-video\docs\superpowers\plans\2026-07-24-sleep-classics-multi-voice-audiobook-plan.md`

**관련 SSOT / 코드베이스 / 워크플로우:**

| 영역 | 경로 |
|------|------|
| SSOT | `research.md` §7.1–7.8 (Sleep Classics 파이프라인 및 TTS 아키텍처) |
| 대본 각색기 | `scripts/sleep-classics-adapt.mjs` |
| TTS 합성기 | `scripts/sleep-classics-tts.mjs` |
| 씬 분할 및 타임라인 | `scripts/lib/yadam/sleep-tts-utils.mjs` |
| 성우 카탈로그 | `scripts/lib/yadam/voice-samples.mjs` |
| 콘솔 대시보드 | `scripts/lib/dashboard/sc-console.mjs` & `sc-console.js` |
| UI/UX 개선 리뷰 | `docs/superpowers/reviews/2026-07-24-sc-console-ui-ux-redesign-plan-review.md` |

**날짜:** 2026-07-24  
**인코딩:** UTF-8  

---

## 0. 총평 (Executive Summary)

제안된 **`2026-07-24-sleep-classics-multi-voice-audiobook-plan.md`** 계획서는 단일 내레이터 낭독의 지루함을 극복하고 성우극 형태의 고품질 오디오북 몰입감을 선사하는 **혁신적이고 획기적인 파이프라인 확장 설계안**입니다.

특히 **"책 1권당 단 1회의 저비용 LLM 호출 + 결정론적(무료) 규칙 기반 배역"** 아키텍처는 추가 LLM 비용을 2~5%(~$0.05~$0.15) 수준으로 극단적으로 억제하면서도, 14인 성우 카탈로그를 활용해 몰입감을 최대화하는 탁월한 비용-품질 효율성을 달성하였습니다.

본 리뷰는 계획의 **100% 타당성을 검증 승인**하며, 씬 분할 시 나레이션-대사 경계 분리 및 음성 이중 할당 방지를 위한 **4가지 기술적 보완/개선 의견**을 반영합니다.

---

## 1. 계획서 핵심 내용 타당성 검증 (Validation)

| # | 항목 | 검증 결과 | 의견 |
|---|---|---|---|
| 1 | **Tier A: 정규식 대사 추출 (무료)** | **100% 타당** | `"..."`, `“...”`, `「...」` 등 인용구와 앞뒤 60자 문맥만 정규식으로 추출하여 LLM 토큰 소모 0자 달성. |
| 2 | **Tier B: 책 1권당 1회 LLM 화자 귀속** | **100% 타당** | 나레이션 본문 전체가 아닌 대사 리스트만 모아 1회 호출하므로, 120분 오디오북 기준 +$0.05~$0.15 내외의 극저비용으로 화자 식별 완료. |
| 3 | **Tier C: 결정론적 성우 자동 배정** | **100% 타당** | 등장인물 성별/대사 비중에 따라 기존 14인 카탈로그(M1~M5, F1~F5)에 규칙 기반 자동 매핑하여 토큰 비용 $0 달성. |
| 4 | **Supertonic 씬별 `--voice` 전환** | **100% 타당** | 기존에도 씬 단위 서브프로세스를 기동하고 있으므로 추가 프로세스 오버헤드 없이 `--voice` 매개변수만 전달하여 다중 음성 합성 구현. |
| 5 | **3단 유저 토글 (자동/단일/다중)** | **100% 타당** | 대사 비중 8% 이상 시 자동 추천 및 운영자 수동 강제 토글을 제공하여 회귀 및 낭비 방지. |

---

## 2. 기술적 보완 및 개선 제안 (Architectural Enhancements)

### 💡 개선안 1: 씬 분할 시 나레이션과 대사의 경계 분리 (`splitScriptIntoTtsScenes`)
- **현상:** 기존 씬 분할기는 문장 마침표(`.!?`) 기준으로 잘라, 한 문장에 나레이션과 대사가 섞여 있을 경우(`나레이션 "대사" 나레이션`) 같은 씬 파일로 묶여 목소리 전환이 어색해질 수 있음.
- **개선:** `splitScriptIntoTtsScenes`에서 큰따옴표/인용구 경계(`“`, `”`, `"`, `「`, `」`)에서도 씬을 분할하여, **나레이션 씬(`speaker: "narrator"`)과 등장인물 대사 씬(`speaker: "fogg"`)이 명확히 다른 씬 파일로 나뉘어 TTS `--voice` 전환이 깨끗하게 이루어지도록 조치**.

```javascript
// 나레이션과 대사가 섞인 문장을 인용구 경계로 세분화 분할
export function splitScriptIntoTtsScenes(scriptJson, speakerMap = {}) {
  // ... 인용구 경계 기반 씬 분할 및 speaker 태깅
}
```

---

### 💡 개선안 2: Supertonic 기본 화이트리스트(`M1~M5`, `F1~F5`) 우선 배정
- **개선:** `assignVoicesToCharacters`에서 주연 캐릭터 배정 시, Native 지원 음색인 `M1~M5`, `F1~F5` 10종을 1순위로 배정하고, `M6/M7/F6/F7` 및 커스텀 보이스는 조연/후순위로 배정하여 음색 폴백 중복 현상을 최소화.

---

### 💡 개선안 3: `audio-timeline.json` 화자 정보 추가 및 콘솔 오디오 플레이어 연동
- **개선:** `audio-timeline.json`에 `speaker`, `speakerNameKo`, `voiceId` 필드를 추가하여, UI/UX 개선안의 [오디오 미리듣기 플레이어](file:///c:/Users/petbl/auto-video/docs/superpowers/reviews/2026-07-24-sc-console-ui-ux-redesign-plan-review.md)에서 현재 재생 중인 화자의 이름과 성우 ID(예: `[M2 - 필리어스 포그]`)를 시각적으로 실시간 표시.

---

### 💡 개선안 4: 인명 표기 일관성 맵(`characterGloss`) 부가 활용
- **개선:** `speaker-map.json`에서 추출된 한국어 인명 리스트(`characters[].nameKo`)를 챕터 각색 프롬프트(`chapter-adapt.md`)의 `characterGloss` 자리에 채워 넣어, 챕터 간 인명 표기 흔들림 현상까지 동시 해결.

---

## 3. 전체 파일 변경 명세 (Full Specification)

| 파일 경로 | 작업 | 주요 변경 내용 |
|---|---|---|
| `scripts/lib/yadam/dialogue-extractor.mjs` | **NEW** | 정규식 기반 대사 및 60자 문맥 추출 모듈 (Tier A) |
| `scripts/lib/yadam/character-voice-assigner.mjs` | **NEW** | 캐릭터 $\rightarrow$ 성우 카탈로그 결정론적 배정 모듈 (Tier C) |
| `prompts/sleep-classics/speaker-attribution.md` | **NEW** | 화자 귀속 및 등장인물 목록 추출 프롬프트 (Tier B) |
| [scripts/sleep-classics-adapt.mjs](file:///c:/Users/petbl/auto-video/scripts/sleep-classics-adapt.mjs) | **MODIFY** | 대본 생성 후 1회 화자 귀속 LLM 호출 및 `speaker-map.json` / `character-voice-map.json` 보관 |
| [scripts/lib/yadam/sleep-tts-utils.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/sleep-tts-utils.mjs) | **MODIFY** | 인용구 경계 기반 씬 분할 및 `speaker` 필드 실시간 태깅 |
| [scripts/sleep-classics-tts.mjs](file:///c:/Users/petbl/auto-video/scripts/sleep-classics-tts.mjs) | **MODIFY** | 씬별 `sc.speaker`에 맞춰 `--voice` 매개변수 동적 교체 |
| [scripts/lib/dashboard/sc-console.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/dashboard/sc-console.mjs) | **MODIFY** | `recommendVoiceMode()` 및 `voiceMode` (`auto`/`single`/`multi`) 처리 |
| [scripts/dashboard/public/index.html](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/index.html) | **MODIFY** | Section ②에 `scVoiceMode` 3단 드롭다운 토글 마크업 추가 |
| `test/yadam/dialogue-extractor.test.mjs` | **NEW** | 대사 추출 정규식 및 문맥 추출 단위 테스트 |
| `test/yadam/character-voice-assigner.test.mjs` | **NEW** | 성우 배정 알고리즘 및 폴백 단위 테스트 |

---

## 4. 최종 결론

계획서 `2026-07-24-sleep-classics-multi-voice-audiobook-plan.md`는 **100% 타당하며 즉시 구현에 착수하는 것을 강력히 추천**합니다.  
본 리뷰 보고서의 기술적 보완안(인용구 씬 경계 분리, Native 음색 우선 배정, 미리듣기 UI 화자 표출)을 반영하여 구현을 진행합니다.
