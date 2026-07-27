# Review: Sleep Classics 음성 연속성 · 화자 보이스 매칭 · TTS 업그레이드 계획

**대상 문서:**  
`C:\Users\petbl\auto-video\docs\superpowers\plans\2026-07-27-sleep-classics-voice-continuity-and-tts-upgrade-plan.md`

**관련 SSOT / 코드베이스 / 워크플로우:**

| 영역 | 경로 |
|------|------|
| SSOT | `research.md` §4.4, §4.7, §7.9 Multi-Voice, §7.10 오디오 계약 |
| 선행 계획 | `docs/superpowers/plans/2026-07-24-sleep-classics-multi-voice-audiobook-plan.md` |
| 선행 리뷰 | `docs/superpowers/reviews/2026-07-24-sleep-classics-multi-voice-audiobook-plan-review.md` |
| TTS 합성 | `scripts/sleep-classics-tts.mjs` |
| 타임라인·씬 분할 | `scripts/lib/yadam/sleep-tts-utils.mjs` |
| 성우 배정 | `scripts/lib/yadam/character-voice-assigner.mjs` |
| 성우 카탈로그 | `scripts/lib/yadam/voice-samples.mjs` (`ENGINE_VOICES` 10종) |
| 대본·귀속 | `scripts/sleep-classics-adapt.mjs`, `dialogue-extractor.mjs` |
| 백필 | `scripts/sleep-classics-backfill.mjs` |
| 조립 | `scripts/sleep-classics-assemble.mjs`, `sleep-assemble-utils.mjs` |
| 콘솔 | `scripts/lib/dashboard/sc-console.mjs` |
| 테스트 | `test/yadam/{character-voice-assigner,sleep-classics-tts,dialogue-extractor}.test.mjs` |
| 실측 표본 | `exports/sleep-classics-gutenberg-103-120min-part1` |

**날짜:** 2026-07-27  
**인코딩:** UTF-8  

---

## 0. 총평 (Executive Summary)

이 계획서는 **진단 품질이 매우 높다.** gutenberg-103 part1에 대한 실측(화자 304씬, M6/M7→M4 붕괴, ebur128 라우드니스 뭉침, 0.6초 균일 간격, 411회 전환)이 코드 계약과 **1:1로 재현 가능**하고, “로직은 정상인데 캐스팅·연결·문맥이 무너진다”는 문제 분리는 운영 의사결정에 바로 쓸 수 있다.

P0(맵 재생성·하드 실패·간격 분리·라우드니스 정렬) → P1(귀속 검수·tone 캐스팅·문맥 팩킹) → P2(엔진 전환) 순서도 **엔진 교체 전에 체감 품질을 회수**한다는 점에서 올바르다. 다만 계획서를 그대로 구현하면 아래 공백 때문에 **같은 클래스의 버그가 재발**하거나, **Timeline-Is-Truth / 파트 간 캐스팅 / 토큰 0 철학**과 충돌한다.

| # | 심각도 | 요약 |
|---|---|---|
| 1 | **치명** | 스태일 `character-voice-map.json` 재생성 경로가 운영 워크플로에 없음 — backfill은 speaker-map 있으면 조기 return |
| 2 | **치명** | 배정기가 **대사 빈도·동시 등장(co-occurrence)** 을 보지 않음 — P0 “엔드 캐릭터 병합 정책”이 알고리즘으로 미정의 |
| 3 | **높음** | P0-2 간격 변경은 `research.md` §7.10.1 시계 계약·분량·이미지 슬롯·cpm에 연쇄 영향 — 예산 미기재 |
| 4 | **높음** | 파트 간 캐스트 로스터 부재(part별 귀속) — 아우다 부인·주연 재배정 리스크가 P2보다 시급 |
| 5 | **높음** | P1-2 tone LLM 캐스팅은 다중성우 계획의 **0-토큰 Tier C** 철학과 충돌 — 결정론 스코어로 충분 |
| 6 | **중간** | P0-3 게인을 씬 WAV에 구우면 캐시 순수성 훼손 — **concat 시점 적용**이 안전 |
| 7 | **중간** | P1-3 “561→350씬”은 `MAX_TTS_CHAR_LIMIT=200` ONNX 한도에 막힘 — 팩킹은 이미 존재 |
| 8 | **중간** | P2 엔진 전환은 GPU 락·VRAM·전량 재합성·Supertonic 투자 회수 평가 없이 “최우선”으로 단정됨 |
| 9 | **중간** | SSOT `research.md` §7.9 “14인 카탈로그” 등 구식 서술과 계획 실측이 불일치 — 갱신 태스크 누락 |
| 10 | **낮음** | QA 리포트·자동 검증(ebur128 클러스터링)·콘솔 액션이 계획에 없음 |

**결론:**  
**승인 후 착수 가치 있음(조건부).** P0는 재조립 전에 넣는 방향이 맞고, 아래 **보완 권고를 반영한 뒤** 구현하는 것이 안전하다. P2는 P0 A/B 청취 결과와 GPU/스케줄 설계가 나오기 전까지 **설계 메모 수준으로 격하**하는 것을 권한다.

---

## 1. 계획서 핵심 주장 — 코드/SSOT 교차 검증

| 계획 주장 | 검증 | 근거 |
|---|---|---|
| Supertonic 합성 가능 보이스는 M1–M5/F1–F5 10종 | ✅ 일치 | `voice-samples.mjs` `ENGINE_VOICES`; research §4.4 |
| M6/M7은 경고 후 M4 대체 | ✅ 일치 | `sleep-classics-tts.mjs` `resolveBaseVoice` + `fallbackVoiceFor` |
| assigner는 이미 5종 풀만 사용 | ✅ 일치 | `character-voice-assigner.mjs` L17–18, 테스트 “only hands out engine voices” |
| 디스크 맵이 구버전 산출물일 수 있음 | ✅ 타당 | TTS는 맵을 **읽기만** 함; adapt 캐시/`speaker-map` 존재 시 재배정 안 함 |
| 성별 순 순환 → 8 male > 5 slot 중복 불가피 | ✅ 일치 | `index % pool.length`; 테스트가 순환 재사용을 **의도된 동작**으로 고정 |
| 균일 `SENTENCE_SILENCE_SEC=0.6` | ✅ 일치 | `generateAudioTimeline`이 voice/speaker 전환을 보지 않음 |
| 병합 시 정규화 없음 | ✅ 일치 | assemble은 `ffmpeg concat -c copy`만 수행 |
| 같은 화자 연속 팩킹 존재 | ⚠️ 부분 | `splitScriptIntoTtsScenes`가 이미 same-speaker pack (≤200자). P1-3의 “신규” 상당 부분은 이미 구현 |
| multi-voice 계획이 “대사 많은 순 배정” | ❌ 미구현 | assigner는 LLM `characters[]` 순서 그대로 — 빈도 정렬 없음 |
| research “14인 카탈로그 1:1 매핑” | ⚠️ 구식 | §7.9 문구 vs §4.4 엔진 10종 — SSOT 내부 모순 |

실측 방법(ebur128, timeline 구간 추출)은 재현 가능하고, “맵 표가 아니라 소리로 검증”한 점은 이 레포의 Timeline-Is-Truth 철학과 잘 맞는다.

---

## 2. 문제점 상세 및 개선 방향

### 2.1 [치명] 스태일 맵의 진짜 원인 = **재배정 워크플로 부재**

계획 P0-1은 “현행 assigner로 `character-voice-map.json` 재생성”을 요구하지만, **누가·언제·어느 커맨드로** 하는지가 없다.

현재 경로:

```
adapt.mjs  → (캐시 miss 시) assignVoices → character-voice-map.json 기록
backfill   → speaker-map 있으면 즉시 return  (맵만 고칠 수 없음)
tts.mjs    → 디스크 맵 로드만, 재배정 없음
```

**권고:**

1. **LLM 없이** 맵만 재작성하는 순수 함수/CLI를 분리한다.  
   예: `node scripts/sleep-classics-remap-voices.mjs --book … --part …`  
   입력: `speaker-map.json` + 현재 narrator voice  
   출력: 새 `character-voice-map.json` (+ casting report)
2. backfill의 조기 return 조건을 쪼갠다:  
   `speaker-map` 재사용 ≠ `voice-map` 재사용. `--remap-voices` 플래그 또는 voice-map 스키마 버전 불일치 시 자동 재배정.
3. 맵 파일 스키마를 단순 `Record<id,voice>` 에서 다음으로 승격 (하위 호환 래핑 가능):

```json
{
  "schemaVersion": "1.1",
  "engine": "supertonic",
  "narratorVoiceId": "F5",
  "assignerVersion": "cooccur-v1",
  "assignments": {
    "fogg": { "voiceId": "M1", "sharedWith": null, "rationale": "lead-male" },
    "sullivan": { "voiceId": "M5", "sharedWith": "cromarty", "rationale": "rare-end + no co-occur" }
  }
}
```

TTS 로더는 구형 flat 맵도 읽되, **engine-unsupported voice가 하나라도 있으면 hard fail**(P0-1과 정합).

---

### 2.2 [치명] 엔드 캐릭터 병합 = **그래프 컬러링 문제** (휴리스틱 문서만으로는 불충분)

계획: “등장 5회 미만·같은 씬 비동시만 공유, 설리번↔스튜어트 금지”.

코드에는 co-occurrence 개념이 없다. 수동 예외(“이 표본에서는 영사/크로마티 쪽으로”)는 **다음 책에서 재발**한다.

**권고 알고리즘 (토큰 0, 결정론):**

1. `speaker-map.attributions`로 캐릭터별 대사 수 `freq` 계산.
2. 인접 인용/같은 세그먼트 내 화자 쌍으로 **공존 그래프** 구축 (최소한 segmentId 단위, 가능하면 ±1 인용 창).
3. 성별 풀(화자 제외 4~5칸)을 색으로 두고:
   - 빈도 높은 캐릭터부터 greedy coloring
   - 색이 부족하면 **빈도 낮은 쪽**만 기존 색 재사용, 단 공존 엣지가 있는 쌍은 금지
   - 불가피하면 `sharedWith` 기록 + `casting-report.json`에 `forcedShare` 경고
4. 테스트 고정 케이스:  
   `stuart`–`sullivan` 공존 → 동일 voice 금지; 빈도 1회 minor → major와 공유 허용.

이 로직이 들어가면 계획의 “설리번·영사·크로마티 수작업 배치”는 **표본 일화가 아니라 일반 정책**이 된다.

---

### 2.3 [높음] P0-2 간격 분리 — 방향 옳음, **시계 예산과 갭 분류 부족**

| 현재 | 계획 |
|---|---|
| 문장 경계 0.6s / 연속 분할 0.05s | same-speaker 0.6 / speaker-change 0.9~1.0 / 대사→나레이션 0.7 |

**동의:** 411회 전환에 동일 0.6초 정적이 “한 줄씩 낭독” 인상을 만든다는 진단은 타당. 수면 콘텐츠라 Alexandria(500/250ms)보다 **길게** 가는 것도 맞다 — 숫자를 그대로 베끼면 안 된다.

**보완:**

1. **갭 taxonomy**를 타임라인 생성 단계에서 명시:

| gapKind | 조건 | 권장 초안(수면) |
|---|---|---|
| `continuation` | `isContinuation` | 0.05 |
| `same_speaker` | 동일 voiceId | 0.55~0.65 |
| `turn_take` | 대사↔대사 화자 변경 | 0.85~1.0 |
| `into_dialogue` | 나레이션→대사 | 0.75 |
| `back_to_narration` | 대사→나레이션 | 0.65~0.75 |

2. **분량 영향 명시:** 화자 전환 간격이 +0.3s × 411 ≈ **+2.1분**.  
   night-complete / 120분 타겟·`charsPerMinute` 캘리브레이션·챕터 이미지 슬롯(150s hold)이 모두 밀린다. P0 적용 후 **한 번 재측정**을 acceptance에 넣는다.
3. `buildAudioConcatPlan`은 timeline gap을 재사용하므로 구현 위치는 `generateAudioTimeline`만 바꿔도 조립 계약은 유지된다 — **§7.10.1과 정합**.
4. 테스트: `sleep-classics-tts.test.mjs`의 `SENTENCE_SILENCE_SEC === 0.6` 하드코딩을 **갭 종류별 상수 + 단위 테스트**로 교체.

---

### 2.4 [높음] 파트 간 캐스팅 일관성 — P1 tone보다 우선

계획 §1.3이 아우다 부인(파트2+)을 언급만 하고 조치 목록에는 약하다.

현실은:

- 귀속 캐시 키: `speaker-attribution-part${partIndex}` → **파트마다 독립 LLM 호출**
- 보이스 맵도 파트 export 디렉터리 로컬
- 주연(포그·파스파르투)이 파트2에서 다른 M#을 받을 수 있음

**권고 (P0.5 / P1 최상단):**

- 책 단위 `exports/sleep-classics-<book>-…/../cast-roster.json` 또는  
  `data/sleep-classics/cast/<bookId>.json` 에 **확정 로스터** 저장
- part N 배정 시: 기존 characterId → voiceId **고정 상속**, 신규 캐릭터만 잔여 풀에서 배정
- 나레이터 voice 변경 시 로스터 재검증(충돌 시 narrator 제외 풀 재계산)

이건 엔진 교체 없이도 “시리즈 연속 청취” 품질을 지킨다.

---

### 2.5 [높음] P1-2 tone LLM 캐스팅 — **과한 비용·비결정성**

다중성우 계획의 핵심 가치는 **책 1회 LLM + Tier C 토큰 0**이었다. tone 매칭을 위해 8×10 LLM을 추가하면:

- 재실행마다 배정이 흔들릴 수 있음 (시드/모델 드리프트)
- `VOICE_DEFINITIONS.description/bestFor`는 이미 구조화되어 있어 **키워드/장르 태그 스코어로 충분**
- 수면 채널에서 “연기 연출”보다 **구분 가능성(distinctness)** 이 우선

**권고 (대체 P1-2):**

```
score(char, voice) =
  + gender match
  + bestFor ∩ bookTags
  + description 키워드 ∩ char.tone 토큰
  − 이미 배정된 voice 페널티
  − 나레이터 근접 음색 페널티(선택)
```

LLM은 **unknown 귀속 복구(P1-1)** 에만 쓰고, 캐스팅은 결정론 유지.

---

### 2.6 [중간] P0-3 라우드니스 — 방향 옳음, **적용 계층**을 바꿔라

계획: 씬 WAV에 보이스별 정적 게인 → 병합 후 마스터 -21 LUFS.

**문제:**

- `sceneAudioKey`는 text|voice|speed|totalStep만 해시 — 게인이 씬 파일에 구워지면 “같은 키인데 다른 레벨” 또는 재합성 시 이중 게인 위험
- yadam `audio-normalizer.mjs`는 job 파이프라인용이며 SC 경로와 분리되어 있음(재사용 시 계약 주의)

**권고:**

1. **합성 산출물(raw scene WAV)은 트림만** 유지 (현재 §7.10.2).
2. 보이스별 LUFS 1회 측정 → `voice-gain-table.json` (`{ "M1": +1.2, "M3": -0.5, … }`).
3. **concat 직전** 또는 concat filter에서 `volume=XdB` 적용 (캐시 무효화 0).
4. 마스터 타깃은 프로필 노브:  
   `sleepClassics.tts.targetIntegratedLufs: -23` (수면 기본) / `-21` (또렷함 실험).  
   ACX(-23~-18 RMS) 인용은 참고만 — **수면 채널 정책이 우선**.
5. true peak -3 dBFS 리미터는 마스터 1회만.

---

### 2.7 [중간] P1-1 귀속 2차 검수 — 범위 축소

11/300 unknown(1.6%)은 체감 손상이 크다는 진단에 동의. 다만 Alexandria 5종 전부를 매 책 돌리면 토큰·실패 면이 커진다.

**권고 트리거:**

| 조건 | 동작 |
|---|---|
| `unknown` ≥ 3% 또는 ≥ 8건 | Review pass (LLM 1회, 잔여 unknown + 별칭만) |
| 그 미만 | 규칙 기반만: 별칭 정규화, 직전/직후 화자 휴리스틱 |
| 별칭(랄프/랠프) | **항상** 결정론(자모 정규화·편집거리) — LLM 불필요 |

또한 현재 매칭은 `fullQuoteText` 완전 일치 + 커서 소비(§7.9 개정)라, 2차 패스가 attribution **재작성** 시 반드시 동일 계약으로 재검증해야 한다.

---

### 2.8 [중간] P1-3 문맥 팩킹 — 기대치 조정

이미 구현:

- 인용 우선 분할
- 동일 speaker·voice 연속 atomic을 `maxChars`까지 pack
- `isContinuation` 0.05s 갭

한계:

- `MAX_TTS_CHAR_LIMIT = 200` — ONNX 텐서 오버플로 방지(별도 계획/회귀 있음)
- 나레이션/대사가 한 문장 단위로 교차하면 pack 여지가 없음 (이 책이 304 대사 씬)

**권고:**

- “561→350” 절대 목표 대신 **same-speaker 평균 글자 수 / 경계 아티팩트 청취 지표**를 KPI로
- limit 상향은 별도 안전 실험(소수 씬 stress) 후에만
- 엔진 한도 내 개선 여지는 **gap taxonomy + loudness** 쪽이 체감 대비 비용이 큼

---

### 2.9 [중간] P2 엔진 전환 — 시기·범위 재정의

계획의 Qwen3-TTS / IndexTTS-2 / F5-TTS 표는 조사 품질이 좋다. 그러나:

1. **게이트 부재:** “P0 후에도 AI 같다” 주관 기준만 있음 → A/B  rubrics 필요 (구분성, 전환 자연스러움, 피로도 3축 5점)
2. **운영 리스크 과소:** `supertonic-tts` vs `comfyui`/Flow GPU 락 — 스케줄 분리는 “선행 조건”이 아니라 **P2 착수 조건 체크리스트 1번**
3. **계약 호환:** SC는 Timeline-Is-Truth·SRT 비례 배분·scene cache에 의존. duration 제어(IndexTTS-2)가 있으면 **동기 계약에 유리** — 순수 음질 SOTA보다 **타임라인 친화**를 1순위 평가 축에 넣어야 함
4. **투자 회수:** 오디션 콘솔, HTTP 경로, 10보이스 캐시, sleep preset(0.9/step8)이 Supertonic에 묶여 있음. 전면 교체 vs **주연 3~4명만 zero-shot 클로닝 + 나레이터/조연 Supertonic** 하이브리드를 먼저 검토
5. **커스텀 샘플 자산:** `data/sleep-classics/custom-voices/` 가 이미 존재 — P2 레퍼런스 로스터의 시드 경로로 명시
6. research 로컬 우선 철학상 **VRAM·배치 처리량·실패 시 CLI 폴백** 표가 계획에 없음

**권고 실행 순서 수정:**

```
P0 (맵+갭+게인) → A/B 청취
  → P0.5 cast-roster 파트 일관성
  → P1 축소판 (unknown 임계 + 결정론 tone)
  → 그래도 부족 시 P2 spike (1챕터·3보이스 PoC, GPU 격리)
  → 전량 전환 결정
```

---

### 2.10 [중간] SSOT / 테스트 / 콘솔 공백

계획에 빠진 완료 조건:

| 항목 | 내용 |
|---|---|
| `research.md` | §7.9 “14인 1:1” → “엔진 10종 + 풀 순환/공유 정책”; §7.10에 speaker-change gap·voice gain·cast-roster 계약 추가 |
| `tts-report.json` | `fallbackVoiceEvents`, `uniqueEngineVoices`, `speakerChangeCount`, `unknownAttributionCount`, `forcedShares` |
| 자동 검증 | 보이스별 LUFS 분산 ≤ 1.0 LU; 맵의 voiceId ⊆ ENGINE_VOICES; 공존 쌍 동일 voice = fail |
| 콘솔 | “캐스팅 리포트 보기 / 맵 재생성(토큰 0)” 버튼 — 현재 voiceMode·select-voice만 존재 |
| 테스트 | assigner co-occur, timeline gap kinds, unsupported map hard-fail, gain-at-concat |

---

## 3. 계획서 P0–P2 재정렬 권고

| 우선순위 | 항목 | 엔진 교체 | 토큰 | 비고 |
|---|---|---|---|---|
| **P0-a** | unsupported voice **hard fail** + 마이그레이션 remap CLI | 불필요 | 0 | 조용한 품질 사고 차단 |
| **P0-b** | **빈도+공존 그래프** 배정 + `sharedWith` 스키마 | 불필요 | 0 | 순환 중복의 구조 해결 |
| **P0-c** | 스태일 맵 재생성 → 영향 씬만 재합성 | 불필요 | 0 | 51씬 주장 검증 가능 |
| **P0-d** | gap taxonomy (화자 전환 분리) | 불필요 | 0 | 분량 +2분대 예산 공개 |
| **P0-e** | 보이스 게인 **concat 시점** + 마스터 LUFS 프로필 노브 | 불필요 | 0 | 씬 캐시 보존 |
| **P0.5** | **book-level cast-roster** 파트 상속 | 불필요 | 0 | 연재/다파트 필수 |
| **P1-a** | unknown 임계 시 귀속 review (축소) | 불필요 | 소량 | 별칭은 규칙 |
| **P1-b** | 결정론 tone/태그 스코어 캐스팅 | 불필요 | 0 | LLM 캐스팅 대체 |
| **P1-c** | 팩킹 KPI·limit 실험 (선택) | 불필요 | 0 | 기대치 하향 |
| **P2** | zero-shot 엔진 spike → 조건부 전환 | 필요 | 0(로컬) | A/B·GPU 격리 후 |

계획 원문의 실행 순서(§3) 1–4는 대체로 유지하되, **2단계에 remap+그래프 배정을 묶고**, 파트 로스터를 조립 전에 넣도록 수정하는 편이 안전하다.

---

## 4. 워크플로 관점 (콘솔 → adapt → tts → assemble)

```
[SC 콘솔]
  voiceMode auto|single|multi  →  adapt --voice-mode
  select-voice (나레이터)      →  host.local.json
  (부재) cast remap / casting report
       ↓
[adapt] script + speaker-map + character-voice-map
       ↓  ⚠ 맵 스키마/ assignerVersion 검사 없음
[tts]   resolveBaseVoice 경고 폴백  →  품질 사고 삼킴
       generateAudioTimeline 단일 silence
       ↓
[assemble] concat -c copy, 드리프트 500ms 게이트
           라우드니스/게인 없음
```

**개선 후 이상 흐름:**

```
adapt → speaker-map
     → assign(cooccur) → character-voice-map v1.1 + casting-report
tts  → validate map ⊆ ENGINE_VOICES (fail closed)
     → synth (캐시)
     → timeline with gapKind
assemble → apply voice-gain table → concat → master loudnorm(profile)
         → 기존 drift gate 유지
```

---

## 5. 수용 기준 (Definition of Done) 제안

P0 완료로 간주하려면 최소:

1. **엔진 미지원 voice ID가 맵/나레이터에 있으면 프로세스 exit ≠ 0** (`--allow-voice-fallback` 명시 시에만 예외).
2. gutenberg-103 part1 재맵 후: **스튜어트·설리번·영사가 동일 엔진 보이스로 들리지 않음**(공존 제약 충족) — ebur128 클러스터 또는 맵 단위 자동 검사.
3. `tts-report`에 `speakerChangeCount`, `forcedShares`, `uniqueEngineVoices` 기록.
4. 타임라인 갭: 동일 화자 vs 전환 평균 차이가 **≥ 0.2s**.
5. 보이스 간 통합 라우드니스 분산 **≤ 1.0 LU** (마스터 전).
6. 총 러닝타임 변화가 리포트에 명시되고, 이미지 슬롯/자막 drift gate 통과.
7. `research.md` §7.9–7.10 갱신 PR(또는 동일 커밋) 포함.
8. 단위 테스트: hard-fail, co-occur share 금지, gap kinds, (선택) gain table 적용.

P2는 위 1–8 충족 + 운영자 A/B “구분성·전환·피로” 중 2개 이상 미달일 때만 착수.

---

## 6. 잘된 점 (유지할 것)

- **실측 우선 진단** — 추측성 리라이트가 아님.
- **문제 분리** (귀속 로직 vs 캐스팅 붕괴 vs 연결 정적 vs 문맥 없는 합성)가 정확.
- P0를 엔진 교체 없이 두는 전략 — 로컬 우선·토큰 절약 철학과 정합.
- Alexandria/Higgs/Qwen 등 외부 레퍼런스 정리가 이후 spike에 유용.
- “경고 후 성공”이 품질 사고를 숨긴다는 지적 — 이 레포의 fail-closed 문화와 일치.

---

## 7. 최종 판정

| 판정 | 내용 |
|---|---|
| **타당성** | 진단·P0 방향 **승인** |
| **구현 준비도** | P0-1/2/3은 코드 접점이 명확하나 **재배정 CLI·공존 알고리즘·갭 예산·게인 계층** 보완 필요 |
| **P1** | review pass·팩킹은 축소/재정의, tone LLM은 **결정론 스코어로 교체 권고** |
| **P2** | 조사 메모로 가치 있음, **즉시 이행 과제로 승격하지 말 것** |
| **SSOT** | 구현과 동시에 `research.md` 갱신 필수 |

**한 줄 권고:**  
“엔진을 바꾸기 전에, **맵을 진실로 만들고(재배정+공존 제약+hard fail), 전환 간격과 음량만 바로잡으면** 이 표본의 체감 손상의 대부분을 회수할 수 있다. 파트 로스터와 결정론 캐스팅을 그 다음 층에 두고, zero-shot 엔진은 측정 실패 시에만 연다.”

---

## 8. 문서 경로

**본 리뷰 문서 전체 경로:**

`C:\Users\petbl\auto-video\docs\superpowers\reviews\2026-07-27-sleep-classics-voice-continuity-and-tts-upgrade-plan-review.md`

**대상 계획 문서:**

`C:\Users\petbl\auto-video\docs\superpowers\plans\2026-07-27-sleep-classics-voice-continuity-and-tts-upgrade-plan.md`
