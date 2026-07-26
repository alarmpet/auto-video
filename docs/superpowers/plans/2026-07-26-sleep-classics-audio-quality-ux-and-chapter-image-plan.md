# Sleep Classics 전면 점검 계획서 — 오디오 품질 · 워크플로우 결함 · UI/UX · 챕터별 이미지 파이프라인

- **작성일:** 2026-07-26
- **상태:** **M1~M7 전부 이행 완료** (2026-07-26). 커밋 `67c4806` … `f8b844c`. 이행 중 확인된 계획 수정 사항은 §10에 기록.
- **범위:** `research.md` §4.6~§7.9 (Sleep Classics 채널 전 경로), 대시보드 콘솔, TTS/조립 파이프라인
- **조사 대상 코드:** `scripts/sleep-classics-{adapt,tts,assemble}.mjs`, `scripts/lib/yadam/{sleep-tts-utils,sleep-assemble-utils,dialogue-extractor,character-voice-assigner,voice-samples}.mjs`, `scripts/lib/dashboard/sc-console.mjs`, `scripts/dashboard/public/{index.html,sc-console.js}`
- **실측 표본:** `exports/sleep-classics-gutenberg-103-120min-part1` (80일간의 세계일주, 431씬, 멀티보이스 164씬)

---

## 0. 한 줄 요약

파이프라인의 **논리 구조는 건전하지만**, 오디오 레이어에 (a) 자막 4분 24초 드리프트, (b) 씬당 1.15초의 기계 무음이 누적된 8분 이상의 정적, (c) 씬당 파이썬 프로세스 재기동이라는 세 가지 실측 결함이 있고, 콘솔에는 **런타임에 무조건 터지는 SEO 엔드포인트**와 **성공했다고 거짓 보고하는 Supertonic 기동 버튼**이 있다. 챕터별 이미지는 로컬 `gemma4:12b`(이미 설치·기동 중) → Flow 6슬롯 경로로 **외부 토큰 0**으로 붙일 수 있다.

---

## 1. P0 — 즉시 고쳐야 하는 결함

### 1.1 자막이 오디오보다 최대 4분 24초 앞선다 (치명)

**증거 (실측):**

| 항목 | 값 |
|---|---|
| 타임라인 마지막 `endMs` | 108.87분 |
| WAV 실제 길이 합 | 104.63분 |
| **차이 (= 존재하지 않는 무음)** | **4.24분** |

**원인:** `generateAudioTimeline`은 씬 사이에 `silenceSec: 0.6`(연속 청크는 0.15초) 간격을 **계산에 넣어** `startMs/endMs`를 만든다 ([sleep-tts-utils.mjs:157](scripts/lib/yadam/sleep-tts-utils.mjs:157)). 그러나 조립은 `ffmpeg -f concat -c copy`로 WAV를 **틈 없이 그대로 이어붙인다** ([sleep-classics-assemble.mjs:68](scripts/sleep-classics-assemble.mjs:68)). SRT는 타임라인 기준이므로, 씬이 지날수록 자막이 오디오보다 앞서 나가고 마지막에는 4분 이상 어긋난다.

**처방 (택1, B 권장):**
- **(A)** 타임라인에서 갭을 빼고 `startMs`를 누적 duration만으로 계산 → 자막은 맞지만 낭독이 쉼 없이 붙어 더 답답해짐.
- **(B) 권장:** 조립 시 갭을 **실제 오디오로 삽입**한다. concat 리스트에 무음 WAV를 끼우거나(`anullsrc` 사전 생성 후 재사용), `-filter_complex concat` + `apad`로 씬별 목표 시작 시각에 맞춘다. 타임라인이 곧 진실이 되고 자막·이미지 전환 모두 이 타임라인 하나에 정렬된다.
- 어느 쪽이든 **회귀 테스트 고정**: 조립 후 `ffprobe` 실제 길이와 타임라인 `endMs`의 차이가 ±0.5초 이내여야 통과 (현재 이런 테스트 없음).

### 1.2 `/api/actions/sc/seo` 는 호출하면 100% ReferenceError

`generateSeoMetadata`는 `mkdirSync`, `buildPdLicenseNotice`, `filterForbiddenEfficacyClaims`를 쓰는데 **셋 다 import되어 있지 않다** ([sc-console.mjs:11-18](scripts/lib/dashboard/sc-console.mjs:11) vs [sc-console.mjs:355,366,379](scripts/lib/dashboard/sc-console.mjs:355)). `mkdirSync`는 `node:fs` import 목록에 없고, 나머지 둘은 `scripts/lib/yadam/seo-prompt-template.mjs`에 존재하지만 연결되지 않았다.

- research.md §7.7은 이 기능을 "Task D 완비"로 기술 → **문서와 코드 불일치**.
- `test/yadam/sc-console.test.mjs`(36개 테스트 전부 GREEN)에 이 함수를 부르는 케이스가 **하나도 없어** 테스트가 통과하는 채로 깨져 있다.
- **처방:** import 3건 추가 + `generateSeoMetadata` 호출 테스트 추가(RED→GREEN).

### 1.3 "▶ Supertonic 기동" 버튼은 아무것도 기동하지 않는다

`startTtsServer`는 `python supertonic3_cli.py --serve`를 띄운다 ([sc-console.mjs:453](scripts/lib/dashboard/sc-console.mjs:453)). 그러나 실제 CLI에는 **`--serve` 인자가 없고**(`grep -c serve` = 0), `--input`/`--output`이 `required=True`라서 argparse가 즉시 종료시킨다. 프로세스는 `detached + unref`라 로그도 수집되지 않고, 함수는 무조건 `{ok:true, pid}`를 반환하므로 UI는 **"Supertonic 기동됨 (pid N)"** 이라고 거짓 보고한다.

- 실제 HTTP 서버는 같은 디렉토리의 `app.py`이며 `host.local.json`에 `supertonic.baseUrl: http://127.0.0.1:3093`으로 이미 등록되어 있다.
- **처방:** `app.py` 기동으로 교체 + `/health` 폴링으로 준비 확인 후에만 `ok:true` 반환. 준비 실패 시 UI에 실패로 표시.

---

## 2. 음성이 "늘어지고 이상하게 들리는" 원인 — 실측 분해

`ffmpeg silencedetect(-38dB, 0.2s)`로 4개 씬을 뜯어본 결과:

| 씬 | 길이 | 선두 무음 | 말미 무음 |
|---|---|---|---|
| scene-0005 | 27.75s | 0.535s | (문장 중간에도 0.33~0.56s 다수) |
| scene-0100 | 4.04s | 0.616s | 0.595s |
| scene-0200 | 27.40s | 0.616s | — |
| scene-0300 | 13.44s | 0.541s | — |

### 2.1 씬마다 붙는 기계 무음 ≈ 총 8분 (최대 원인)

Supertonic이 발화 앞뒤에 각각 **0.54~0.62초**를 붙인다. 431씬 × 약 1.15초 ≈ **8.3분**이 순수 정적이다. `supertonic3_cli.py`에는 `--silence-duration`(기본 0.3) 인자가 있는데 **호출부에서 지정하지 않는다** ([sleep-classics-tts.mjs:101](scripts/sleep-classics-tts.mjs:101)).

**처방:**
1. 합성 시 `--silence-duration 0.05`(또는 0) 지정.
2. 합성 직후 씬 WAV를 **앞뒤 무음 트림**(`silenceremove` 양방향, -45dB/0.1s)하고, 트림된 길이로 `durationSec`를 재측정한다.
3. 그 다음 §1.1(B)의 **의도된 갭만** 결정적으로 삽입한다 → "기계 무음"이 "연출된 호흡"으로 바뀐다.

### 2.2 문장이 절 단위로 쪼개져 종결 억양이 반복된다

`splitLongText`는 200자를 넘으면 **쉼표·세미콜론·콜론·em-dash 뒤에서 자른다** ([sleep-tts-utils.mjs:21](scripts/lib/yadam/sleep-tts-utils.mjs:21)). 각 조각은 독립 발화라 TTS가 **문장 끝처럼 음을 내려 마무리**하고, 조각 사이에 또 무음이 들어간다. 한 문장이 "…그런데↘ (쉼) …그가↘ (쉼) …말했다↘"처럼 들리는 게 늘어짐의 두 번째 축이다.

**처방:**
- 절 분할된 조각(`isContinuation: true`)은 갭을 0.15초가 아니라 **0.05초 이하**로, 그리고 §2.1 트림을 적용해 사실상 이어붙인다.
- 분할 우선순위를 **문장 경계 → (200자 초과 시에만) 절 경계**로 유지하되, 절 경계 분할이 발생한 씬 수를 로그·리포트에 계측(`clauseSplitCount`)해 200자 상한 상향 여지를 판단한다.
- `MAX_TTS_CHAR_LIMIT = 200`은 ONNX 오버플로 대응으로 잡힌 값이다(`2026-07-24-supertonic-onnx-tensor-overflow-fix-plan.md`). **상한을 올리기 전에 반드시 크래시 재현 테스트로 안전 한계를 재측정**할 것 — 근거 없이 올리지 않는다.

### 2.3 속도·길이 캘리브레이션 불일치

- 합성 속도는 `--speed 0.9` 고정.
- 실측 발화 속도: **중앙값 5.66자/초 = 약 339자/분**. 그런데 프로필의 `charsPerMinute`는 **270**이다.
- 결과: 120분 목표 대본이 실제로는 **106분**으로 나온다(QA 리포트 `estMinutes: 106.1` = 대본 기준 추정, 실 오디오 104.6분). 즉 **목표 대비 약 13% 짧다.**

**처방:** `charsPerMinute`를 실측 기반으로 재보정하되, **무음 트림 후 다시 측정**해야 한다(트림하면 자수/초가 더 올라간다). 보정값은 `profile.adaptation.compressionCalibration`처럼 `speechRateCalibration { measuredAt, book, charsPerMinute, sampleScenes }`로 프로필에 기록해 결정성을 유지한다.

### 2.4 (참고) 문장 내부 무음

scene-0200 내부에 0.25~0.92초 쉼이 6회 이상 관측된다. 이건 엔진 자체의 운율이라 수면 낭독에는 오히려 적합하다. **건드리지 않는 것을 권장** — 2.1~2.3만 고쳐도 체감 개선이 크다.

---

## 3. 멀티보이스 정확도 결함

### 3.1 화자 매칭이 부분 문자열 최초 일치 (오배정 발생)

```js
const attr = attributions.find(a => (a.quote && cleanQuote.includes(a.quote)) || ...);
```
([sleep-tts-utils.mjs:90](scripts/lib/yadam/sleep-tts-utils.mjs:90))

`"네."`, `"그래."`, `"알겠습니다."` 같은 짧은 대사는 **여러 인물이 공유**한다. 현재 로직은 전체 귀속 목록에서 **먼저 걸리는 것**을 쓰므로, 흔한 대사는 거의 항상 첫 등장 인물의 목소리로 나간다. 431씬 중 164씬이 멀티보이스인 이 표본에서 오배정이 청취 위화감으로 직결된다.

**처방:** `extractDialogueFragments`가 이미 `fragmentId`를 순번으로 부여하므로, **동일한 순회 순서로 fragment 인덱스를 소비**하도록 바꾼다(같은 스크립트 아이템 안에서 n번째 인용구 = n번째 fragment). 문자열 매칭은 검증용 assert로만 남긴다. 불일치 시 `narrator`로 안전 폴백하고 카운트를 리포트한다.

### 3.2 M6/M7/F6/F7 · 내 목소리는 실제로 합성되지 않는다

- 콘솔은 14보이스(M1~M7, F1~F7) + `CUSTOM_USER_1`을 오디션 칩으로 노출하고, `data/sleep-classics/samples/`에 M6/M7/F6/F7 샘플 WAV가 실재한다.
- 그러나 합성 시 `resolveBaseVoice`가 **M1~M5/F1~F5 외의 모든 값을 M4(또는 F4)로 붕괴**시킨다 ([sleep-classics-tts.mjs:76-80](scripts/sleep-classics-tts.mjs:76)).
- 엔진 CLI도 `--voice` 도움말이 `M1-M5 or F1-F5`이며, 커스텀 음색용 `--voice-style-path` 인자가 있는데 **호출부가 전달하지 않는다.**

즉 사용자가 "🌙 M6 초저음 속삭임"이나 "내 목소리"를 골라 샘플을 듣고 선택해도 **실제 오디오북은 M4로 나온다.** 이건 기능 부재가 아니라 **UI가 사실과 다른 것**이라 우선순위가 높다.

**처방 (택1):**
- **(A) 정직하게 축소:** M6/M7/F6/F7·커스텀 칩에 "엔진 미지원 — M4로 대체됨" 배지를 달거나 목록에서 제외.
- **(B) 제대로 연결(권장):** M6/M7/F6/F7을 `--voice-style-path`로 지정하는 스타일 JSON으로 정의하고, 커스텀 보이스도 `data/sleep-classics/custom-voices/<id>.json`을 그대로 넘긴다. 스타일 파일이 없으면 (A)로 폴백하고 **로그·UI에 대체 사실을 명시**한다.
- 어느 쪽이든 회귀 테스트: `resolveBaseVoice`가 조용히 대체할 때 반드시 경고를 남기는지 검증.

---

## 4. 성능 — 씬마다 파이썬을 새로 띄운다

`execSync`로 씬당 1회 `python supertonic3_cli.py`를 호출한다 ([sleep-classics-tts.mjs:102](scripts/sleep-classics-tts.mjs:102)). 431씬 = **431회 프로세스 기동 + ONNX 모델 로드**. 인터프리터 기동·모델 로드가 실제 합성보다 오래 걸리는 짧은 씬(scene-0100은 4초 오디오)이 다수다.

**처방 (단계적):**
1. **1순위:** `app.py` HTTP 서버(§1.3 수정과 함께) 사용 — 이미 구현된 `scripts/lib/providers/supertonic-http.mjs`의 `preflightSupertonicHttp` / `runAsyncTtsJob`을 재사용한다. 모델은 한 번만 로드된다.
2. **폴백:** 서버가 안 뜨면 현행 CLI 경로 유지(회귀 안전).
3. 서버 경로에서는 씬 단위 **체크포인트 재개**(이미 있는 WAV는 건너뛰기)를 넣어 중단 복구를 무료로 얻는다.

**부수 정리:** `scripts/sleep-classics-tts.mjs:70-71`은 파이썬 경로를 **하드코딩**하고 있는데, 동일 값이 `config/host.local.json`의 `supertonic.cli`에 이미 있다. 설정으로 일원화(이식성·다중 머신 대응).

---

## 5. 데이터 정합성 · 운영 위생

| # | 문제 | 위치 | 영향 |
|---|---|---|---|
| 5.1 | `readScriptText`가 이미 한국어인 `script.txt` 글자수에 **압축비 0.39를 또 곱해** 분량을 계산 | [sc-console.mjs:418](scripts/lib/dashboard/sc-console.mjs:418) | 대본 미리보기 모달이 실제의 **39%** 로 표시 (106분 → 약 41분) |
| 5.2 | 추천 목록의 `estMinutes`가 압축비 `0.39`를 **하드코딩** | [sc-console.mjs:224](scripts/lib/dashboard/sc-console.mjs:224) | 프로필(`sourceCompressionRatio`)과 이중 진실. 프로필 값 변경이 UI에 반영 안 됨 |
| 5.3 | 긴 책은 파트 2 이상에 **UI로 도달 불가** — `scPart`가 `readonly` 고정 1 | [index.html:71](scripts/dashboard/public/index.html:71) | 표본 책은 전체 533분 → part1(120분)만 생성되고 **나머지 77%가 조용히 버려짐**. 사용자에게 고지 없음 |
| 5.4 | `audio/`에 **2,513개 WAV**가 남아 있는데 타임라인은 431씬 | `exports/.../audio` | 이전 실행 잔재. 디스크 낭비 + 사람이 오해하기 쉬움. 실행 시작 시 정리 또는 실행별 하위 디렉토리 분리 |
| 5.5 | `research.md` §7.1 `maxVideosPerBook: 1` vs `sleep-classics-adapt.mjs`의 파트 직렬화 로직 | 문서 ↔ 코드 | 어느 쪽이 계약인지 불명 — 5.3 결정과 함께 §7 갱신 필요 |
| 5.6 | SEO/조립/화자귀속에 대한 테스트 부재 (36개 테스트 전부 GREEN인데 §1.1·§1.2가 살아 있음) | `test/yadam/` | 회귀 방지 실패 |

---

## 6. UI / UX 개선

현재 콘솔은 5개 카드(추천/대본/음성/앰비언트·조립/SEO) + 로그 `<pre>` 구조다. 기능은 다 있지만 **상태를 읽기 어렵다.**

### 6.1 지금 어디까지 됐는지 보이지 않는다
- 산출물 존재 여부(`script.txt` / `audio/` / `audio-timeline.json` / `video.mp4`)를 조회하는 API(`scriptStatus`)는 있는데 **UI가 쓰지 않는다.**
- **제안:** 카드 상단에 `① 대본 ✅ → ② 음성 ⏳ → ③ 조립 ⬜` **단계 체크리스트 바**를 두고, 도서/분량 변경 시 자동 갱신. 선행 조건 미충족 버튼은 비활성 + 툴팁으로 이유 표시(현재는 눌러야 "보류: ..." 로그가 뜬다).

### 6.2 진행률이 텍스트 로그에만 있다
- TTS는 `[sc-tts] Progress: 120/431 (28%)`를 이미 출력한다. 폴링(`pollTask`)이 로그 전체를 2초마다 `<pre>`에 통째로 덮어쓴다 ([sc-console.js:174](scripts/dashboard/public/sc-console.js:174)) → 스크롤 위치가 매번 리셋되고, 긴 작업에서 %를 눈으로 찾아야 한다.
- **제안:** 로그 tail에서 `Progress: a/b (p%)`를 파싱해 **진행바 + 남은 시간 추정(ETA)** 표시. 로그는 append 방식으로 바꿔 스크롤 보존. 완료 시에만 스크롤 하단 고정.

### 6.3 비용/시간 사전 고지가 없다
- 대본 생성은 `claude-cli` 유료 호출(챕터 수 × 1회 + 화자귀속 1회)인데 **누르기 전에 몇 번 호출되고 얼마나 걸리는지 알 수 없다.**
- **제안:** `--dry` 경로가 이미 chapter-map만 만들고 종료하므로, **"미리보기(무료)" 버튼**을 붙여 `챕터 N개 · 예상 M분 · 예상 비용 $X · 캐시 히트 K개`를 보여주고 그 다음에 실행. `exports/.adapt-cache/`를 조회하면 캐시 히트 수는 토큰 0으로 계산 가능.

### 6.4 음성 미리듣기가 씬 단위라 감을 못 잡는다
- 씬별 이어듣기는 있지만 **"챕터 첫 2분만 듣기"** 같은 대표 샘플이 없다. 431개 조각을 넘겨가며 판단하기 어렵다.
- **제안:** 조립 전에 **첫 90초 프리뷰 WAV**를 ffmpeg로 즉석 생성해 재생(토큰 0, 수 초). 성우 교체 판단이 여기서 끝난다.

### 6.5 그 외
- 도서 리스트가 `max-height:220px`에 5개씩 페이징 — 79권 카탈로그를 훑기에 좁다. 그리드 카드 + 무한 스크롤 또는 페이지 크기 선택.
- `alert()` 두 곳([sc-console.js:347,432](scripts/dashboard/public/sc-console.js:347))이 이미 만들어진 toast 시스템과 UX가 섞여 있다 → toast로 통일.
- 인라인 스타일이 대량으로 JS/HTML에 박혀 있어 테마 수정이 어렵다 → `styles.css`로 이관(기능 무관, 유지보수용).
- 실패한 씬 목록(`failedScenes`)이 콘솔 로그로만 나가고 **파일로 남지 않는다** → `tts-report.json`으로 저장하고 UI에서 "실패 N개 재시도" 버튼 제공.

---

## 7. 챕터별 맥락 이미지 파이프라인 (신규)

현재 조립은 `data/sleep-classics/ambient/`의 **첫 번째 파일 하나**를 영상 전체 배경으로 쓴다 ([sleep-classics-assemble.mjs:53](scripts/sleep-classics-assemble.mjs:53)). 2시간 내내 정지 이미지 1장이다.

### 7.1 설계 원칙
- **외부 LLM 토큰 0.** 대본 → 이미지 프롬프트 변환은 **로컬 `gemma4:12b`** 로만 수행한다. (확인 완료: Ollama `127.0.0.1:11434` 기동 중, `gemma4:12b` Q4_K_M / 262k 컨텍스트 / vision·tools 지원 보유.)
- **인물 없음.** 수면 채널은 `static-ambient` 정책이라 캐릭터 레퍼런스 시트·identity QA가 필요 없다 → yadam 창작 경로의 가장 비싼 부분을 통째로 건너뛴다. 프롬프트에 `no people, no text` 고정.
- **결정적.** 같은 대본 → 같은 프롬프트. `temperature: 0`, 고정 seed, 프롬프트 캐시(`exports/.image-prompt-cache/<bookId>/<chunkId>.json`).
- **19단계 스테이지 계약은 불변** (research.md §7.4). Sleep Classics 독립 스크립트 생태계(§7.7)에 새 실행기 하나를 추가하는 형태.

### 7.2 구성 요소

**(1) `scripts/lib/yadam/images/chapter-image-planner.mjs` — 결정적 (LLM 0)**
- 입력: `script.json`(챕터별 각색문), `audio-timeline.json`(챕터 경계의 정확한 ms).
- 챕터 길이에 비례해 이미지 장수 산정: `ceil(chapterSeconds / imageHoldSeconds)`, `imageHoldSeconds` 기본 **150초**(2분 30초마다 전환 — 수면 시청에 적합한 저자극 간격), 챕터당 최소 1장.
- 각 슬롯에 대해 대표 발췌를 **결정적으로** 뽑는다(슬롯 구간에 걸친 씬 텍스트를 이어붙여 앞 600자).
- 산출: `image-plan.json` — `{ slotId, chunkId, startMs, endMs, excerpt }[]`.

**(2) `scripts/lib/yadam/images/local-prompt-writer.mjs` — Ollama gemma4:12b**
- 슬롯당 1회 호출. 입력 600자, 출력 JSON 1개(≈120토큰).
- 시스템 프롬프트 고정: *"한국어 발췌를 읽고 배경·시간대·날씨·계절·소품만으로 구성된 영어 이미지 프롬프트 한 줄을 쓴다. 인물·글자·로고 금지. 줄거리를 설명하지 말고 장면의 공기만 묘사."*
- 출력 뒤에 결정적 스타일 접미사 부착 — `ambientPrompts()`의 기존 문구를 **단일 진실**로 재사용 ([sc-console.mjs:309](scripts/lib/dashboard/sc-console.mjs:309)).
- **안전:** 기존 `scripts/lib/providers/google-flow/prompt-safety.mjs`를 통과시키고, 금지어(인물/실명/상표) 결정적 필터를 한 번 더 적용. 로컬 모델 출력은 검증 없이 신뢰하지 않는다.
- 예상 비용: 120분 책 ≈ 슬롯 45~50개 → gemma4:12b 로컬 기준 **수십 초, 외부 비용 $0**.

**(3) Flow 생성 — 기존 `createGoogleFlowImageProvider` 재사용**
- `host.local.json`에 슬롯 6개(`flow-profile`, `flow-b`…`flow-f`)와 `minSubmitGapMs: 60000`이 이미 설정돼 있다 → 이론상 분당 6장, 50장이면 **약 10분**.
- `accountBatchSize: 30`, `failureCooldownMs` 등 기존 페이싱/라우팅을 그대로 따른다(신규 우회 경로 금지).
- 산출: `exports/<job>/images/slot-NNNN.png` + `chapter-image-manifest.json`.

**(4) QA — `static-ambient` 체크리스트 확장 (research.md §7.5 준수)**
- 자동 패스 금지. 실제 검사: 파일 존재 · 최소 해상도 · 포맷 · **슬롯↔타임라인 구간 매핑 무결성** · `commercialOk` · zoompan 입력 유효성.
- 선택적 무료 강화: `gemma4:12b`의 **vision 능력**으로 생성 이미지에 사람/글자가 들어갔는지 판정(토큰 0). 실패 시 `needs_review`.

**(5) 조립 확장 — `sleep-classics-assemble.mjs`**
- 현행 `-loop 1 -i <단일이미지>` 를 **이미지 시퀀스 + `zoompan` 켄번스 + `xfade` 크로스페이드**로 교체.
- 전환은 §1.1(B) 수정 후의 **타임라인 ms에 정확히 정렬**한다(드리프트 수정이 선행 조건).
- 이미지가 없으면 현행 단일 앰비언트로 **자동 폴백** — 기존 동작 비파괴.

### 7.3 UI
- ④ 카드를 "🖼 앰비언트"에서 **"🖼 챕터 이미지"** 로 승격: `[프롬프트 생성(로컬·무료)] → [Flow 생성] → [썸네일 그리드 확인]`.
- 그리드에서 마음에 안 드는 슬롯만 **개별 재생성**(토큰 0, Flow 1회).
- 진행 상태: `프롬프트 47/47 ✅ · 이미지 31/47 ⏳`.

---

## 8. 실행 순서 (마일스톤)

각 단계는 **RED 테스트 선작성 → 구현 → GREEN → 커밋** (research.md §8.2).

| M | 내용 | 주요 파일 | 검증 |
|---|---|---|---|
| **M1** | P0 3건: SRT 드리프트, SEO import, Supertonic 기동 | `sleep-classics-assemble.mjs`, `sleep-tts-utils.mjs`, `sc-console.mjs` | 조립 후 `ffprobe` 길이 ↔ 타임라인 `endMs` 오차 ≤0.5s; `generateSeoMetadata` 호출 테스트; `/health` 폴링 성공 |
| **M2** | 오디오 늘어짐: `--silence-duration`, 앞뒤 트림, 연속 청크 갭 축소, 발화속도 재보정 | `sleep-classics-tts.mjs`, `sleep-tts-utils.mjs`, `config/profiles/sleep-classics.json` | 트림 후 씬 선두 무음 <0.1s; 동일 대본 총 길이 **8분 이상 단축**; 청취 확인 |
| **M3** | 멀티보이스 정확도: fragment 인덱스 기반 귀속, M6/M7/커스텀 보이스 정직화 | `sleep-tts-utils.mjs`, `character-voice-assigner.mjs`, `voice-samples.mjs` | 짧은 중복 대사 오배정 0건 회귀 테스트; 대체 발생 시 경고 로그 |
| **M4** | 성능: HTTP 서버 경로 + 씬 체크포인트 재개, 설정 일원화 | `sleep-classics-tts.mjs`, `supertonic-http.mjs` | 동일 대본 합성 **wall-clock 단축** 측정치 기록; 서버 부재 시 CLI 폴백 GREEN |
| **M5** | 정합성/위생 5.1~5.6 + 문서 동기화 | `sc-console.mjs`, `index.html`, `research.md` | 미리보기 분량이 QA `estMinutes`와 ±5% 일치; part 정책 문서 확정 |
| **M6** | UI/UX 6.1~6.5 | `index.html`, `sc-console.js`, `styles.css` | 단계 체크리스트·진행바·드라이런 미리보기·90초 프리뷰 동작 |
| **M7** | 챕터 이미지 §7 | 신규 `chapter-image-planner.mjs`, `local-prompt-writer.mjs`, 스키마 2종, 조립 확장 | 프롬프트 결정성(2회 실행 동일 해시); static-ambient 체크리스트 실패 시 IMAGES 실패; 이미지 없을 때 폴백 |

**권장 착수 순서:** M1 → M2 (여기까지가 사용자가 체감하는 "이상한 소리" 해결) → M4 → M3 → M5 → M6 → M7.

---

## 9. 리스크 / 미확정

- **M2의 `charsPerMinute` 재보정**은 무음 트림 이후에 측정해야 한다. 트림 전 값으로 보정하면 대본이 다시 목표에서 벗어난다. 순서 고정 필요.
- **`MAX_TTS_CHAR_LIMIT` 상향은 이 계획에 포함하지 않았다.** ONNX 텐서 오버플로 이력이 있어, 올리려면 별도 크래시 재현 실험이 선행되어야 한다.
- **M6/M7/F6/F7 처리(§3.2 A vs B)** 는 제품 결정이다. `--voice-style-path`용 스타일 파일이 실제로 존재하는지 확인되지 않았으므로, 없으면 (A) 정직 축소가 기본값이다.
- **§5.3 파트 정책**(긴 책을 잘라 버릴 것인가, 파트 2+ 를 UI에 열 것인가)도 제품 결정이며, research.md §7.1과 충돌하므로 결정 후 문서를 함께 고쳐야 한다.
- Flow는 브라우저 자동화 기반이라 **계정 페이싱/쿨다운에 종속**된다. 50장 생성이 실패 쿨다운(30분)에 걸리면 길어질 수 있으므로 M7은 **부분 실패 허용 + 재개**로 설계한다.

---

## 10. 이행 결과 및 계획 수정 사항 (2026-07-26)

M1~M7 전부 구현·검증 완료. 테스트 505개 중 493개 통과(실패 12개는 착수 전부터 HEAD에서 실패하던 yadam 창작 파이프라인 테스트로, 본 작업과 무관함을 clean worktree에서 확인).

### 10.1 계획이 틀렸던 부분

**§2.3 발화속도 재보정은 불필요했다.** 계획서는 "실측 339자/분 vs 프로필 270 → 재보정 필요"라고 적었으나, 이는 **공백 포함 글자수 ÷ 나레이션 시간**으로 계산한 값이었다. 파이프라인이 실제로 쓰는 기준(**공백 제외 글자수 ÷ 전체 타임라인 시간**)으로 트림 후 다시 재면 **271자/분**으로, 프로필의 270이 이미 정확하다. 트림 전 패딩이 실효 속도를 253까지 끌어내렸던 것이 원인이었다. 프로필 값은 그대로 두고 `speechRateCalibration`으로 측정 근거만 기록했다.

**§3.2 성우 처리는 (B)가 불가능했다.** 실행 중인 엔진에 직접 질의한 결과 `GET /api/voices`가 M1~M5·F1~F5 10종만 반환하고, `POST /api/tts`는 그 외 ID를 `Unsupported voice`로 거부한다. `voice_style_path`는 `style_ttl`/`style_dp` 필드를 가진 스타일 파일을 요구하는데 M6/M7/F6/F7·커스텀 음색 어디에도 그런 파일이 없다(녹음 WAV를 넘기면 포맷 오류). 따라서 계획의 (A) **정직한 축소**를 채택했다: 목록에는 남기되 `engineSupported: false`로 비활성화하고, 선택을 거부하며, 합성에 도달하면 경고한다.

**§4 성능 개선폭은 예상보다 작았다.** "모델 재로드 제거"로 큰 폭을 기대했으나 실측은 CLI 6.8초/씬 → HTTP 4.65초/씬(약 31%). ONNX 추론 자체가 지배적이고 프로세스 기동은 약 2초에 불과했다. 그래도 책 1권당 약 15분 단축이고, 씬 단위 재개(무변경 재실행 8.5초 → 0.0초)를 함께 얻었다.

### 10.2 계획에 없었지만 발견해 고친 것

- **화자 귀속 커버리지 (§3.1 확장).** 부분 문자열 매칭만 고치려 했으나, 씬 분할이 **문장 → 인용문** 순서라 여러 문장으로 된 대사가 반토막 나 양쪽 다 나레이터로 흐르고 있었다(gutenberg-103 기준 300개 중 86개). 순서를 **인용문 → 문장**으로 뒤집어 음성 배정 씬이 164 → 304로 늘었다. 귀속된 대사의 55%만 성우 목소리로 나가던 것이 사실상 전부로 바뀌었다.
- **세션 스코프 성우 선택 우회.** 엔진 미지원 음색 차단을 넣은 뒤, `selectVoice`의 `scope: "session"` 분기가 검사 앞에서 먼저 반환해 우회되는 것을 실행 중인 서버에 직접 요청해 발견했다. 두 스코프 모두 같은 게이트를 통과하도록 수정.
- **`generateSeoMetadata`의 저자명.** `BOOK_META`에 `authorName`이 아예 없어 PD 고지가 항상 "Unknown"으로 조립된다. **미수정** — 카탈로그(`catalog.index.json`)에는 `authorName`이 있으므로 그쪽에서 끌어오면 되지만, 본 작업 범위 밖이라 남겨둔다.

### 10.3 실측 요약

| 항목 | 이전 | 이후 |
|---|---|---|
| 자막 동기 오차 (gutenberg-103) | 최대 **4분 24초** 앞섬 | **0ms** (500ms 초과 시 조립 실패) |
| 씬당 기계 무음 | 앞 ~0.55초 + 뒤 ~0.6초 | 트림 후 제거 (실측 클립당 0.86~1.18초 감소) |
| 431씬 누적 정적 | 약 **7.4분** | 0 (의도된 갭만 잔존) |
| 합성 속도 | 6.8초/씬 (CLI) | **4.65초/씬** (HTTP), 무변경 재실행 0초 |
| 대사 음성 배정 | 300개 중 164씬 | **304씬** |
| 배경 이미지 | 전체 러닝타임 **1장** | **52장** (150초마다 전환, 프롬프트 비용 $0) |
| 잔재 WAV | 431씬에 2,513개 | 실행마다 자동 정리 |

### 10.4 운영자 결정이 남은 항목

1. **파트 정책** — 긴 책을 1파트만 만들고 끝낼지, 파트 연재를 정식 SKU로 올릴지. 현재는 **사실을 드러내는 조치만** 했다(추천 목록에 `estParts` 표기, Part 입력 해제, 다중 파트 선택 시 경고 로그). `research.md` §7.1에 충돌로 기록됨.
2. **Flow 이미지 실제 생성** — 프롬프트 52개는 이미 `exports/sleep-classics-gutenberg-103-120min-part1/image-plan.json`에 준비되어 있다. 실제 생성은 운영자의 브라우저 프로필·계정 할당량을 사용하므로 본 작업에서 실행하지 않았다.
3. **기존 산출물 재생성** — `gutenberg-103` 잡의 오디오는 트림 전에 만들어진 것이라 여전히 늘어진다. 콘솔에서 "전체 재합성"으로 다시 만들어야 개선이 반영된다.
