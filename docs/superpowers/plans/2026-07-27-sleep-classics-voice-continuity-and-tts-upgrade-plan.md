# Sleep Classics 음성 계획서 — 나레이션·화자 연결 자연스러움 · 화자별 보이스 매칭 · TTS 엔진 업그레이드

- **작성일:** 2026-07-27
- **개정:** 2026-07-27 (r2) — [리뷰 문서](../reviews/2026-07-27-sleep-classics-voice-continuity-and-tts-upgrade-plan-review.md) 검증 후 반영. 채택/기각 내역은 §5.
- **상태:** 조사 완료 / 미이행 (P0는 재조립 전에 넣을 수 있음)
- **실측 표본:** `exports/sleep-classics-gutenberg-103-120min-part1` (80일간의 세계 일주, 561씬 / 나레이션 257씬 · 대사 304씬 / 98.3분, F3 나레이터 버전 = `exports/_backups/sleep-classics-gutenberg-103-120min-part1-voice-F3`)
- **조사 코드:** `scripts/sleep-classics-{adapt,tts,assemble,backfill}.mjs`, `scripts/lib/yadam/{sleep-tts-utils,sleep-assemble-utils,dialogue-extractor,character-voice-assigner,voice-samples}.mjs`
- **측정 도구:** ffmpeg `ebur128`, `audio-timeline.json` 구간 추출

---

## 0. 한 줄 요약

화자 분리 **로직 자체는 정상 동작**한다(대사 304씬 중 나레이터가 잘못 읽는 건 5씬뿐). 그러나 **캐스팅 결과가 엔진에서 무너져 있다**: 8명 중 3명이 실제로는 다른 배우의 목소리로 나온다(존 설리번·수에즈 영사 46씬이 스튜어트와 동일한 M4, 크로마티 5씬이 포그와 동일한 M1). 그리고 "AI 같다"는 체감의 주범은 음색이 아니라 **씬 단위 독립 합성**(문맥 없는 411회 화자 전환 · 전환 간격이 전부 0.6초로 동일 · 보이스별 최대 2.7 LU 음량 편차)이다. 엔진 교체 없이 P0~P1만으로 상당 부분 회복 가능하고, 근본 개선은 문맥 유지형(zero-shot cloning) 엔진 전환이다.

**엔진 교체 전에, 맵을 진실로 만들고(재배정 + 공존 제약 + hard fail) 전환 간격과 음량만 바로잡는다.** zero-shot 엔진은 그 뒤 A/B 측정이 실패할 때만 연다.

---

## 1. 실측 결과

### 1.1 화자별 보이스 매칭 — 3명 붕괴 (P0, 치명)

`character-voice-map.json`(디스크에 저장된 것):

| 캐릭터 | 지정 보이스 | **실제 들리는 소리** | 씬 수 |
|---|---|---|---|
| 필리어스 포그 | M1 | M1 | 72 |
| 파스파르투 | M2 | M2 | 74 |
| 픽스 | M3 | M3 | 67 |
| 스튜어트 | M4 | M4 | 29 |
| 랠프 | M5 | M5 | 11 |
| **존 설리번** | **M6** | **M4 (= 스튜어트)** | 16 |
| **수에즈 영사** | **M7** | **M4 (= 스튜어트)** | 30 |
| **크로마티 경** | **M1** | **M1 (= 포그)** | 5 |

원인:
- Supertonic 엔진이 합성할 수 있는 프리셋은 `M1~M5 / F1~F5` 10종뿐이다(`GET /api/voices`로 재확인함). `voice-samples.mjs:26`의 `ENGINE_VOICES`와 일치.
- `sleep-classics-tts.mjs:144 resolveBaseVoice()`가 M6/M7을 **M4로 대체**한다. 경고는 찍지만 결과물은 그대로 나간다 — 조용한 품질 사고.
- `character-voice-assigner.mjs:17`은 이미 5종 풀만 쓰도록 고쳐져 있고 테스트도 이를 고정한다(`only hands out voices the engine can synthesize`). 즉 **디스크의 맵이 수정 이전 버전의 산출물**이고, 재생성되지 않은 채 재사용되고 있다.
- 크로마티 M1은 assigner가 5명을 넘어가면 풀을 순환(`index % pool.length`)하기 때문. 나레이터가 F5(여성)라 남성 풀이 5칸인데 남성 캐릭터가 8명이므로 **구조적으로 3명은 중복될 수밖에 없다**.
- 배정 기준은 **성별 + LLM이 준 `characters[]` 배열 순서**뿐이다. 대사 빈도도, 같은 장면 동시 등장 여부도 보지 않는다. (`research.md:328`은 "성별/대사량에 따라 14인 카탈로그에 1:1 매핑"이라고 적고 있으나 **두 가지 모두 사실과 다르다** — §4 참조.)

**검증 근거(음향):** M4/M6/M7 구간 실측 라우드니스가 -25.7 ~ -26.7 LUFS로 한 덩어리에 뭉쳐 있고, M1~M3·M5와는 분리된다. 매핑 표가 아니라 소리로도 세 개가 같은 배우다.

**재생성 경로 현황(코드 확인):**
```
adapt.mjs    → runMultiVoice 진입 시 assignVoicesToCharacters 실행 → 맵 재기록
               (LLM 호출은 adaptCached 전부 캐시 히트 = cost 0, 그러나 script.json/qa-report도 함께 재기록)
backfill.mjs → speaker-map.json이 있으면 L107에서 즉시 return — 맵만 고치는 것이 불가능
tts.mjs      → 디스크 맵 로드만, 재배정 없음
```
즉 "재배정 경로가 아예 없다"는 것은 아니다(adapt 재실행이면 토큰 0으로 재생성된다). 다만 그 경로는 **대본 산출물까지 함께 덮어쓰므로**, 어떤 캐시가 하나라도 미스나면 적응 텍스트가 바뀌어 **TTS 씬 캐시 561개가 통째로 무효화**될 수 있다. 맵만 고치는 전용 경로가 필요한 진짜 이유는 이것이다.

### 1.2 나레이션 ↔ 대사 연결 (P0/P1)

- **오귀속:** 대사 304씬 중 **5씬**만 나레이터가 읽는다. `speaker-map.json`의 `attributions` 300개 중 `unknown` 11개(1.6%)가 원인. 예: `"랄프, 그 도난 사건은 어떻게 됐나?"`(스튜어트), `"그렇습니다, 나리."`(파스파르투). 비율은 낮지만 대화 한복판에서 배우가 바뀌므로 체감 손상은 크다.
- **간격이 전부 동일:** `sleep-tts-utils.mjs:214`의 `SENTENCE_SILENCE_SEC = 0.6`이 **나레이션 문장 사이든, 나레이션→대사 전환이든, 화자 A→화자 B 전환이든 똑같이** 적용된다. 강제 분할 이어짐만 0.05초. 이 책은 화자 전환이 **411회**라, 전환마다 붙는 균일한 정적이 "대사를 한 줄씩 낭독하는" 인상을 만든다.
  - 업계 관행은 반대다: Alexandria(Qwen3-TTS 기반)는 `pause_between_speakers_ms=500` / `pause_same_speaker_ms=250`으로 **화자 전환을 같은 화자보다 2배 길게** 둔다. 다만 수면 채널이므로 **숫자를 그대로 베끼지 않는다** — 절대값은 길게, 비율만 차용한다.
- **음량 계단:** 보이스별 실측 통합 라우드니스 — 픽스(M3) -24.0, 파스파르투(M2) -24.8, 나레이션 -24.9, 포그(M1) -25.6, 스튜어트/설리번/영사(M4) -26.2. **최대 2.7 LU 편차**가 화자가 바뀔 때마다 계단으로 들린다. 현재 병합은 `ffmpeg concat -c copy`뿐이고 정규화가 전혀 없다.
- **전체 레벨:** 병합본 통합 -25 LUFS / true peak -3.2 dBFS. ACX 기준(RMS -23~-18 dBFS, peak < -3 dB)보다 **조용한 쪽**이다. 수면 콘텐츠라 의도된 면이 있으므로 ACX는 참고치로만 쓰고, 타깃은 채널 정책 노브로 둔다.
- **문맥 없음(근본):** 561씬이 각각 독립 합성된다. 앞 문장의 억양·호흡을 전혀 물려받지 않으므로 문장마다 피치가 리셋된다. 장문 TTS 연구에서 "prosodic drift / sentence boundary artifact"로 정리된 바로 그 현상이며, 순진한 chunk 이어붙이기의 본질적 한계다.

### 1.3 캐스팅 설계 자체의 한계 (P1)

- `speaker-map.json`의 `characters[].tone`("차분하고 절제된 기계처럼 정확한 영국 신사", "쾌활하고 수다스러운 프랑스인 하인")은 **한 글자도 쓰이지 않는다.** `VOICE_DEFINITIONS`에 각 프리셋의 성격 설명(`description`, `bestFor`)이 있는데도 매칭에 사용되지 않는다.
- 파트1에 여성 캐릭터가 0명이라 F 풀 4칸이 통째로 놀고 있다.
- **파트 간 캐스팅이 보장되지 않는다.** 귀속 캐시 키는 `speaker-attribution-part${partIndex}`(파트마다 독립 LLM 호출)이고 보이스 맵도 파트 export 디렉터리 로컬이다. 파트2에서 아우다 부인이 합류하면 **포그·파스파르투가 다른 M#으로 재배정될 수 있다.** 시리즈 연속 청취에서 이건 캐스팅 붕괴만큼 치명적이다.
- 캐릭터 8명 > 가용 남성 프리셋 5개. **Supertonic에 머무는 한 중복은 불가피**하다 — 중복을 없앨 수 없다면 **어디에 두느냐**를 알고리즘으로 정해야 한다.

---

## 2. 조치 계획

### P0 — 지금 재조립 전에 (엔진 교체 불필요, 토큰 0)

**P0-a. 엔진 미지원 보이스 hard fail**
- `resolveBaseVoice()`를 **경고 후 대체**에서 **프로세스 중단(exit ≠ 0)** 으로 바꾼다. `--allow-voice-fallback`를 명시했을 때만 현행 동작 허용.
- 맵 로드 시점에 `assignments.voiceId ⊆ ENGINE_VOICES`와 나레이터 보이스를 함께 검증(fail closed).

**P0-b. 빈도 + 공존 그래프 기반 배정** (그래프 컬러링)
수작업 예외("이 표본에서는 영사/크로마티 쪽으로")는 다음 책에서 재발한다. 결정론 알고리즘으로 승격:
1. 캐릭터별 대사 수 `freq` 계산.
2. **공존 그래프** 구축 — 같은 세그먼트 안에 등장하는 화자 쌍, 가능하면 ±1 인용 창까지.
   - ⚠ 구현 주의: `speaker-map.json`의 `attributions`에는 `segmentId`가 없다(adapt가 `quote`/`fullQuoteText`만 남긴다). 공존 그래프는 **`splitScriptIntoTtsScenes()`의 씬 목록**(`segmentId` + `speaker` 보유)에서 뽑거나, adapt가 `extractDialogueFragments()`의 `segmentId`를 attribution에 실어 보내도록 한 줄 고쳐야 한다. 후자가 정석.
3. 성별 풀(나레이터 제외 4~5칸)을 색으로 두고 빈도 높은 순 greedy coloring. 색이 부족하면 **빈도 낮은 쪽만** 기존 색 재사용하되, 공존 엣지가 있는 쌍은 금지.
4. 불가피한 공유는 `sharedWith` + `casting-report.json`의 `forcedShare` 경고로 기록.
5. 고정 테스트: `stuart`–`sullivan` 공존 → 동일 voice 금지 / 빈도 1회 minor는 major와 공유 허용.

**P0-c. 맵 전용 재생성 CLI + 스키마 승격**
- `node scripts/sleep-classics-remap-voices.mjs --book … --part …` — 입력 `speaker-map.json` + 현재 나레이터 보이스, 출력 새 맵 + `casting-report.json`. **LLM 0회, 대본 산출물 무변경**(§1.1에서 확인한 adapt 재실행의 캐시 무효화 리스크를 피하는 것이 이 CLI의 존재 이유).
- backfill의 조기 return을 분리: `speaker-map` 재사용 ≠ `voice-map` 재사용. `--remap-voices` 플래그 또는 스키마 버전 불일치 시 자동 재배정.
- 맵 스키마 v1.1 (구형 flat 맵도 읽되 경고):
```json
{
  "schemaVersion": "1.1",
  "engine": "supertonic",
  "narratorVoiceId": "F5",
  "assignerVersion": "cooccur-v1",
  "assignments": {
    "fogg":     { "voiceId": "M1", "sharedWith": null,       "rationale": "lead-male / freq 72" },
    "sullivan": { "voiceId": "M5", "sharedWith": "cromarty", "rationale": "rare-end + no co-occur" }
  }
}
```
- 재생성 후 **영향받는 51씬만 재합성**된다(캐시 키에 voice가 들어가므로 자동 부분 재생성). 이 수치는 재맵 결과에 따라 달라지므로 실행 후 리포트로 확인한다.

**P0-d. 갭 taxonomy (화자 전환 간격 분리)**
`generateAudioTimeline()`만 고치면 된다 — `buildAudioConcatPlan`은 타임라인 갭을 재사용하므로 조립 계약은 유지된다.

| gapKind | 조건 | 권장 초안(수면) |
|---|---|---|
| `continuation` | `isContinuation` | 0.05 |
| `same_speaker` | 동일 voiceId | 0.55~0.65 (현행 유지) |
| `turn_take` | 대사↔대사 화자 변경 | 0.85~1.0 |
| `into_dialogue` | 나레이션→대사 | 0.75 |
| `back_to_narration` | 대사→나레이션 | 0.65~0.75 |

- **분량 예산 공개:** 화자 전환 +0.3s × 411회 ≈ **+2.1분**. 120분 타겟, `charsPerMinute` 캘리브레이션, 챕터 이미지 슬롯(150s hold), 자막 drift 게이트(`DRIFT_TOLERANCE_MS = 500`)가 모두 밀린다. **적용 후 1회 재측정**을 수용 기준에 포함.
- 테스트: `sleep-classics-tts.test.mjs:106`의 `assert.equal(SENTENCE_SILENCE_SEC, 0.6)` 하드코딩을 **갭 종류별 상수 + 종류별 단위 테스트**로 교체.

**P0-e. 라우드니스 정렬 — concat 시점 적용**
- **씬 WAV는 트림만 유지한다.** `sceneAudioKey`는 `text|voice|speed|totalStep`만 해시하므로, 게인을 씬 파일에 구우면 "같은 키인데 다른 레벨" 또는 재합성 시 이중 게인이 발생한다.
- 보이스별 LUFS 1회 측정 → `voice-gain-table.json` (`{ "M1": +1.2, "M3": -0.5, … }`) → **병합 시점에 적용**.
  - ⚠ 비용 주의: 현재 병합은 `ffmpeg concat -c copy`(스트림 복사)다. `volume` 필터를 걸면 **재인코딩이 발생**한다. 씬 WAV는 동일 PCM 포맷이므로 재인코딩 자체는 무손실(pcm_s16le → pcm_s16le)이고 98분 기준 수십 초 수준이지만, "concat은 copy"라는 현행 계약이 깨지므로 조립 로그·테스트를 함께 갱신한다.
- 마스터 타깃은 프로필 노브: `sleepClassics.tts.targetIntegratedLufs` — 기본 `-23`(수면), `-21`(또렷함 실험). ACX(-23~-18 dBFS RMS)는 **참고치**이며 수면 채널 정책이 우선한다. true peak -3 dBFS 리미터는 마스터 1회만.

**P0.5 — 책 단위 캐스트 로스터** (파트 간 일관성)
- `data/sleep-classics/cast/<bookId>.json`에 확정 로스터 저장.
- 파트 N 배정 시 기존 `characterId → voiceId`를 **고정 상속**하고, 신규 캐릭터만 잔여 풀에서 배정.
- 나레이터 보이스가 바뀌면 로스터 재검증(충돌 시 나레이터 제외 풀 재계산).
- 파트2 착수 **전에** 넣어야 한다. 이미 파트1 산출물이 있으므로 지금이 가장 싸다.

### P1 — 다음 사이클

**P1-a. 귀속 2차 검수 — 임계 기반 축소판**
Alexandria의 Review Script 5종을 매 책 전량 돌리면 토큰·실패 면이 커진다. 트리거를 둔다:

| 조건 | 동작 |
|---|---|
| `unknown` ≥ 3% 또는 ≥ 8건 | LLM 1회 review pass — **잔여 unknown만** 대상 |
| 그 미만 | 규칙 기반만 (직전/직후 화자 휴리스틱) |
| 캐릭터 별칭 | **항상** 결정론(자모 정규화·편집거리), LLM 불필요 |

- 본 표본은 11건 → 임계 초과 → review pass 대상.
- 별칭은 **본 표본에서는 실제 충돌이 관측되지 않았다**(characterId 8개 모두 고유). 본문 표기 흔들림("랄프"/"랠프")은 귀속이 아니라 대본 텍스트 층의 문제이므로 별도 취급 — 예방적 가드로만 둔다.
- ⚠ 2차 패스가 attribution을 **재작성**하면, 현행 매칭 계약(`fullQuoteText` 완전 일치 + 문서 순서 커서 소비, `sleep-tts-utils.mjs:101`)으로 반드시 재검증해야 한다. 텍스트가 한 글자라도 달라지면 그 대사는 조용히 나레이터로 떨어진다.

**P1-b. 결정론 tone 캐스팅 (LLM 캐스팅 대체)**
`assignVoicesToCharacters`는 SSOT상 **Tier C / 0 토큰**으로 정의된 계층이다. LLM 캐스팅은 재실행마다 배정이 흔들릴 수 있으므로 기본 경로로 삼지 않는다.

```
score(char, voice) =
  + gender match
  + bestFor ∩ bookTags
  + description 키워드 ∩ char.tone 토큰
  − 이미 배정된 voice 페널티
  − 나레이터 근접 음색 페널티(선택)
  ⊗ 공존 제약 (P0-b, hard constraint)
```
- 어휘 매칭 자산은 이미 있다: `data/sleep-classics/tone-lexicon.json`(현재는 QA 스크린 용도) 확장, `VOICE_DEFINITIONS.description/bestFor`.
- 결정론 스코어가 동점이거나 캐릭터가 풀보다 많아 강제 공유가 발생할 때에 한해, **선택적 LLM 1회**를 플래그로 허용한다. 그 결과는 **캐스트 로스터에 동결**되므로 이후 재실행에서 흔들리지 않는다 — 비결정성 우려는 로스터가 흡수한다.
- 수면 채널에서는 "연기 연출"보다 **구분 가능성(distinctness)** 이 우선 지표다.

**P1-c. 문맥 팩킹 — 기대치 조정**
이미 구현되어 있다: 인용 우선 분할 → 동일 speaker·voice 연속 atomic을 `maxChars`까지 pack → `isContinuation` 0.05s 갭.
- 한계: `MAX_TTS_CHAR_LIMIT = 200`(ONNX 텐서 오버플로 방지, 별도 계획·회귀 존재)이고, 나레이션/대사가 문장 단위로 교차하는 대화 장면(이 책 304 대사 씬)에서는 pack 여지 자체가 없다.
- 따라서 **초판의 "561→350씬" 목표는 근거 없음 — 철회한다.** KPI를 `same_speaker 평균 글자 수` + 경계 아티팩트 청취 지표로 교체한다.
- `MAX_TTS_CHAR_LIMIT` 상향은 소수 씬 stress 실험을 통과한 뒤에만.

### P2 — 엔진 전환 (설계 메모 / 조건부 착수)

Supertonic은 프리셋 10종 고정 = **캐스팅 상한이 곧 품질 상한**이다. 다만 **P0 A/B 청취 결과가 나오기 전에는 이행 과제로 승격하지 않는다.**

| 엔진 | 한국어 | 라이선스 | 강점 | 타임라인 친화도 |
|---|---|---|---|---|
| **Qwen3-TTS** (2026-01, Apache 2.0) | 10개 언어 중 공식 지원 | 로컬 가능 | 3초 zero-shot 클로닝, VoiceDesign(텍스트로 음색 설계), 프리셋 스타일 제어 | 중 |
| **IndexTTS-2** | zero-shot | 오픈소스 | 화자 유사도·감정 충실도 SOTA, **길이(duration) 정밀 제어** | **높음** — Timeline-Is-Truth·SRT 비례 배분 계약에 직접 유리 |
| **CosyVoice2 / Fun-CosyVoice3-0.5B** | 9개 언어에 한국어 포함 | 오픈소스 | 스트리밍 150ms, 감정 제어 | 중 (배치 작업이라 스트리밍 강점 미활용) |
| **F5-TTS** | 다국어(한국어는 커뮤니티 파인튜닝 의존) | 오픈소스 | 오디오북 품질 평 좋음(`nfe_step=64`) | 중 |

**평가 축은 순수 음질 SOTA가 아니라 ① 타임라인 친화(duration 제어) ② 한국어 네이티브 ③ VRAM/배치 처리량 순이다.**

착수 조건 체크리스트:
1. **GPU 락 스케줄 분리** — `gpuLockPath`를 ComfyUI/Flow 이미지 생성과 공유 중. 1번 조건.
2. **A/B rubric 미달** — 구분성 / 전환 자연스러움 / 청취 피로도 3축 5점 척도에서 2개 이상 미달일 때만.
3. **전량 재합성 비용 수용** — `sceneAudioKey` 무효화로 561씬 전부 재합성.
4. **투자 회수 평가** — 오디션 콘솔·HTTP 서버 경로·10보이스 캐시·sleep preset(speed 0.9/step 8)이 Supertonic에 묶여 있다. 전면 교체 전에 **하이브리드**(주연 3~4명만 zero-shot 클로닝 + 나레이터·조연은 Supertonic 유지)를 먼저 검토한다.
5. **PoC 범위** — 1챕터 × 3보이스, GPU 격리 상태에서 spike. 전량 전환은 그 뒤 결정.

전환 시 함께 가져올 설계:
- **레퍼런스 로스터 고정** — 캐릭터별 5~15초 레퍼런스. 시드 경로는 이미 존재하는 `data/sleep-classics/custom-voices/`(현재 `CUSTOM_USER_1.wav` 등 보유).
- **씬별 연기 지시(`instruct`)** — Alexandria의 `{speaker, text, instruct}` 스키마. 물리적 동작이 아니라 발성 지시여야 한다("문 쪽으로 걸어가며" ✕ / "낮고 급하게, 문장 끝을 흐리며" ○).
- **문맥 이월** — 청크 간 캐릭터 로스터 + 직전 3개 항목 전달.
- **화자별 시드 고정** — 재현성 확보(현행 캐시 키 전략과 궁합이 좋다).
- **CLI 폴백 표** — VRAM·배치 처리량·실패 시 폴백 경로를 계획 승격 시 표로 채운다.

---

## 3. 실행 순서

```
1. 진행 중인 F5 나레이터 재합성 완료          ← 음색 기준선 확보
2. P0-a hard fail + P0-b 공존 배정 + P0-c remap CLI  → 영향 씬만 재합성
3. P0-d 갭 taxonomy + P0-e concat 게인/마스터
4. P0.5 캐스트 로스터 (파트2 착수 전 필수)
5. 조립 → F3 백업본과 A/B 청취
6. P1-a 임계 review + P1-b 결정론 tone 캐스팅
7. 그래도 미달이면 → P2 spike (1챕터·3보이스, GPU 격리)
```

---

## 4. 수용 기준 (Definition of Done)

P0 완료 판정:
1. 엔진 미지원 voice ID가 맵 또는 나레이터에 있으면 **exit ≠ 0** (`--allow-voice-fallback` 명시 시에만 예외).
2. 재맵 후 gutenberg-103 part1에서 **스튜어트·설리번·영사가 동일 엔진 보이스로 들리지 않음** — 맵 단위 자동 검사 + ebur128 클러스터 확인.
3. `tts-report.json`에 `fallbackVoiceEvents`, `uniqueEngineVoices`, `speakerChangeCount`, `unknownAttributionCount`, `forcedShares` 기록.
4. 타임라인 갭: 동일 화자 평균 vs 화자 전환 평균 차이 **≥ 0.2s**.
5. 보이스 간 통합 라우드니스 분산 **≤ 1.0 LU** (마스터 전).
6. 총 러닝타임 변화가 리포트에 명시되고, 이미지 슬롯 배치와 자막 drift 게이트(500ms)를 통과.
7. **`research.md` 갱신 동반** — `research.md:328`의 "등장인물 성별/**대사량**에 따라 **14인** 성우 카탈로그(M1..M5, F1..F5)에 1:1 매핑"은 두 군데가 사실과 다르다: 대사량은 쓰이지 않고, 카탈로그는 엔진 기준 **10종**이며(문장 자체가 10개를 나열하면서 14인이라 적고 있다), 8명 > 5칸이면 1:1이 아니라 **풀 순환 공유**가 된다. §7.9를 "엔진 10종 + 빈도·공존 기반 배정 + 공유 정책"으로, §7.10에 speaker-change gap · voice gain · cast-roster 계약을 추가한다.
8. 단위 테스트: unsupported map hard-fail / 공존 쌍 동일 voice 금지 / gap kinds / concat 시점 게인 적용.

콘솔(`sc-console.mjs`)에는 현재 `voiceMode`와 나레이터 `select-voice`만 있다. **"캐스팅 리포트 보기 / 맵 재생성(토큰 0)"** 액션을 추가한다.

P2 착수 조건: 위 1~8 충족 + §2 P2 체크리스트 5항.

---

## 5. 리뷰 반영 내역 (r2)

[리뷰 문서](../reviews/2026-07-27-sleep-classics-voice-continuity-and-tts-upgrade-plan-review.md)의 지적 10건을 코드로 검증한 결과.

**전면 채택 (7건)** — 코드 확인으로 사실 확인됨
| 지적 | 검증 결과 | 반영 위치 |
|---|---|---|
| 공존 그래프 배정 부재 | assigner는 `index % pool.length` 순환뿐, 빈도·공존 개념 없음 | P0-b |
| 갭 변경의 분량·cpm·이미지 슬롯 연쇄 영향 미기재 | `DRIFT_TOLERANCE_MS=500` 게이트 실재, +2.1분은 산술 확인 | P0-d |
| 파트 간 캐스트 로스터 부재 | 귀속 캐시 키 `speaker-attribution-part${N}` 확인, 맵도 파트 로컬 | P0.5 |
| 게인을 씬 WAV에 구우면 캐시 오염 | `sceneAudioKey`는 text\|voice\|speed\|step만 해시 — 이중 게인 위험 실재 | P0-e |
| "561→350씬"은 200자 한도에 막힘 | `MAX_TTS_CHAR_LIMIT = 200` 확인, 팩킹은 이미 구현됨 | P1-c (목표 철회) |
| P2를 "최우선"으로 단정한 것은 성급 | GPU 락 공유·전량 재합성·Supertonic 투자 실재 | P2 (설계 메모로 격하) |
| SSOT·리포트·테스트·콘솔 공백 | `research.md:328` 오류 2건 실재, 콘솔에 remap 액션 없음 | §4 |

**수정 채택 (2건)**
- **"재배정 워크플로 부재 = 치명"** → **과장.** adapt 재실행이면 캐시 히트로 토큰 0에 맵이 재생성된다(코드 확인). 다만 대본 산출물까지 덮어써 TTS 씬 캐시 전체가 무효화될 위험이 있으므로, 전용 CLI는 **"경로가 없어서"가 아니라 "안전하지 않아서"** 필요하다. 이 근거로 P0-c 채택.
- **"tone LLM 캐스팅은 0-토큰 철학 위반, 결정론으로 전면 대체"** → **부분 채택.** 결정론 스코어를 기본 경로로 삼는 데 동의(SSOT가 Tier C/0토큰으로 규정). 다만 자유 서술형 `tone` 문자열을 키워드 매칭만으로 처리하는 것은 취약하므로, **동점·강제 공유 시에만 선택적 LLM 1회 + 결과를 캐스트 로스터에 동결**하는 절충으로 반영. 로스터 동결이 리뷰가 우려한 "재실행 시 흔들림"을 구조적으로 제거한다.

**리뷰가 놓친 것 (계획서에 추가)**
- **공존 그래프의 입력 데이터가 없다.** `speaker-map.json`의 attribution에는 `segmentId`가 없어(adapt가 `quote`/`fullQuoteText`만 남김) 리뷰가 제안한 "segmentId 단위 공존" 을 그대로 구현할 수 없다. adapt가 `extractDialogueFragments()`의 `segmentId`를 실어 보내도록 고치는 것이 선행 작업이다. → P0-b에 명시.
- **concat 시점 게인은 `-c copy`를 포기해야 한다.** 리뷰는 "캐시 무효화 0"만 보고 재인코딩 비용을 언급하지 않았다. 무손실이지만 조립 계약·테스트가 바뀐다. → P0-e에 명시.
- **별칭(랄프/랠프) 문제는 이 표본에 실재하지 않는다.** characterId 8개는 모두 고유하며, 표기 흔들림은 대본 텍스트 층의 문제다. 리뷰의 "항상 결정론 별칭 해소"는 유지하되 **예방적 가드로 격하**. → P1-a.

---

## 6. 참고 자료

- [prakharsr/audiobook-creator](https://github.com/prakharsr/audiobook-creator) — 캐릭터 발견 → 라인별 귀속 2단계 LLM 구조, 성별 스코어 기반 캐스팅
- [Finrandojin/alexandria-audiobook](https://github.com/Finrandojin/alexandria-audiobook) — `{speaker,text,instruct}` 스키마, Review Script 5종 오류 교정, 화자 전환/동일 화자 간격 분리(500/250ms), 별칭 전이 해소
- [timoncool/HiggsAudio-Studio](https://github.com/timoncool/HiggsAudio-Studio) — 지속 로스터(같은 캐릭터 = 같은 목소리), 장문 timbre carry-over, 화자 간 라우드니스 레벨링
- [Qwen3-TTS Technical Report](https://arxiv.org/html/2601.15621v1) — 한국어 포함 10개 언어, 3초 zero-shot, VoiceDesign
- [MagpieTTS-LF: Inference-Time Long-Form Speech Generation](https://arxiv.org/html/2606.18485) — 청크 간 상태 유지로 prosodic drift·경계 아티팩트 해소
- [audiobook-cc: Controllable Long-context Speech Generation](https://arxiv.org/html/2509.17516) — 장문 오디오북 문맥 모델링
- [Best Open-Source Voice Cloning Models 2026](https://rarebuildsoftware.com/blog/best-open-source-voice-cloning-2026) / [F5-TTS Setup Guide 2026](https://localaimaster.com/blog/f5-tts-setup-guide) — F5-TTS `nfe_step=64` 등 실사용 파라미터
- [ACX Audio Requirements 2026](https://www.trevorohare.com/blog/understanding-the-acx-submission-requirements-for-audio) / [Audiobook Mastering Guide: RMS, LUFS & ACX](https://narrationbox.com/blog/audiobook-mastering-rms-lufs-noise-floor-acx-guide) — RMS -23~-18 dBFS, peak < -3 dB, noise floor < -60 dB
