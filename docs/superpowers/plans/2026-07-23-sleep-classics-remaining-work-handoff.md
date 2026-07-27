# Sleep Classics — 남은 작업 실행 계획서 (LLM 핸드오프)

> **이 문서의 목적:** 다른 LLM 세션(컨텍스트 없음)이 이 문서만 읽고 남은 작업을 실행할 수 있도록 하는 **자족적 작업 지시서**다. 모든 경로·계약·검증 명령·수용 기준을 포함한다.
> **작성일:** 2026-07-23 · **인코딩:** UTF-8 · **플랫폼:** Windows 11 / PowerShell + Git Bash

---

## 0. 실행 LLM을 위한 사용법

1. **먼저 읽을 것:** 본 문서 → `research.md` §7 (SSOT 정책) → `docs/superpowers/plans/2026-07-23-sleep-classics-audiobook-profile.md` (전체 설계).
2. **작업 순서:** Task A → B → C → D → E (A·B가 "실제 오디오북 완성"의 핵심). 각 Task는 독립적이며 수용 기준(Acceptance)을 만족해야 완료.
3. **규칙:** §3의 공통 규칙(RED/GREEN, 결정성, 엔진 라우팅, 함정)을 반드시 준수. 기존 창작 파이프라인(`yadam`/`gguljam-bible` 프로필)을 절대 깨뜨리지 말 것 — 모든 분기는 `scriptMode: "adaptation"` 가드로.
4. **완료 시:** 변경사항을 `research.md`와 본 문서에 반영(문서 동기화 의무).

---

## 1. 프로젝트 컨텍스트

`auto-video`는 로컬 우선 결정적 비디오 파이프라인이다. 신규 채널 **Sleep Classics**는 퍼블릭 도메인(PD) 고전 원서를 **현대 한국어로 재번역·각색**해 수면·힐링 오디오북 영상을 만든다.

- **프로필:** `sleep-classics` (`config/profiles/sleep-classics.json`), `scriptMode: "adaptation"`.
- **생산 경로:** 무거운 19단계 오케스트레이터 대신, **focused 제너레이터**([scripts/sleep-classics-adapt.mjs](../../../scripts/sleep-classics-adapt.mjs))가 대본까지 생성. 운영은 **콘솔**(`http://127.0.0.1:8787`)에서 버튼으로.
- **길이 정책 (sleep-longform):** floor 80분 · 기본 120분 · 최대 420분(7시간, 옵션). 자르는 기준은 원작 구조 경계(챕터). runt 파트(<80분)는 직전 파트로 병합. **개연성은 길이와 무관**(챕터별 고정 압축률 충실 각색).
- **엔진:** codex/claude/grok/antigravity 구독 CLI. 현재 기본 `claude-cli`(codex 토큰 소진). 콘솔에서 전환 가능.

---

## 2. 실행 환경 & 런타임 의존성

- **작업 루트:** `C:\Users\petbl\auto-video`
- **호스트 설정:** `config/host.local.json` (모든 실행 경로의 출처)
- **claude-cli:** `C:/Users/petbl/.local/bin/claude.exe` (v2.1.198, 검증됨)
- **Supertonic TTS:** `http://127.0.0.1:3093` — **기본 다운 상태.** 기동: 콘솔 `▶ Supertonic 기동` 버튼 또는 host `supertonic.cli`(pythonExecutable + scriptPath). Task A는 이 서버가 필요.
- **Ollama:** `http://127.0.0.1:11434` (로컬 QA·톤 체크, 토큰 0) — 가동 중.
- **ffmpeg/ffprobe:** `config/host.local.json` `ffmpeg.executable` / `ffprobeExecutable` (Gyan build, 존재 확인됨).
- **코퍼스:** `data/yadam/corpus/raw/{books.gutenberg,github.corpus-repos}/<bookId>/source.txt` + `license_evidence.json`. 검증된 도서: `gutenberg-1342`(오만과 편견, Austen d.1817/pub.1813).
- **테스트:** `node --test test/yadam/<name>.test.mjs`

---

## 3. 공통 규칙 (필수 준수)

1. **RED/GREEN:** 코드 변경 전 실패 테스트 작성 → 구현 → GREEN 확인. 기존 테스트 무회귀.
2. **결정성:** LLM 없이 되는 것(챕터 분할·SRT·조립·길이 게이트)은 LLM에 시키지 말 것. `hashCanonical`로 결정성 검증.
3. **엔진 라우팅:** LLM 호출은 [scripts/lib/providers/subscription-call.mjs](../../../scripts/lib/providers/subscription-call.mjs) `callEngineJson({engineId, executable, prompt, schema, model})` 사용. **지원 엔진: claude-cli / grok-build-cli / antigravity-cli만.** codex-cli는 one-shot 미지원(throw). ollama는 미지원(추가하려면 분기 작성).
4. **분기 가드:** adaptation 관련 모든 분기는 `profile.scriptMode === "adaptation"`로만. `profileId` 문자열 분기 금지.
5. **정책 상속:** 카피·메타 생성 시 `profile.intro.forbid`(효능·치료 단정 금지 등)를 하드 주입 + 결정적 후처리 필터. PD 고지문은 **LLM 생성 금지 → clearance 원장에서 결정적 조립**.
6. **Windows 함정:**
   - sqlite 핸들은 `rm` 전에 `db.close()` (EBUSY 방지).
   - 캐시 파일명의 콜론(`:`) → `_`로 치환(`chunkId`가 `gutenberg-1342:ch0000` 형태).
   - 서버 프로세스 종료는 PowerShell `Get-CimInstance Win32_Process`로 CommandLine 매칭.
7. **토큰 절약:** 청크 캐시(`exports/.adapt-cache/`), SEO/피치 영구 캐시. 자동 연쇄 금지(콘솔 버튼은 각 1단계만).

---

## 4. 현재까지 완료된 것 (재작업 금지) + 검증

| 영역 | 상태 | 파일 |
|---|---|---|
| PD clearance 게이트 | ✅ | `scripts/lib/yadam/corpus/pd-license-gate.mjs` |
| Gutenberg 헤더 스트립 + 한역 스크리닝 | ✅ | `scripts/lib/yadam/corpus/adaptation-source-utils.mjs` |
| 결정적 챕터라이저 + 직렬화 | ✅ | `scripts/lib/yadam/corpus/chapterizer.mjs` |
| 각색 QA(커버리지·길이floor·인트로·오염·수면톤) | ✅ | `scripts/lib/yadam/corpus/adaptation-qa.mjs` |
| 프롬프트 팩 5종 | ✅ | `prompts/sleep-classics/*.md` |
| focused 대본 제너레이터(claude-cli, 청크캐시, 엔진인식) | ✅ | `scripts/sleep-classics-adapt.mjs` |
| 오케스트레이터 결정적 스테이지 배선(script_plan/episode_outline) | ✅ | `scripts/lib/yadam/script-planner.mjs` + `corpus/adaptation-plan-runner.mjs` |
| 운영 콘솔(엔진바·도서추천·대본·tts-server·ambient·assemble 버튼) | ✅ | `scripts/lib/dashboard/sc-console.mjs` + `scripts/dashboard/public/{index.html,sc-console.js}` |
| 길이 정책(floor80/기본120/max420) | ✅ | 프로필 + generator + qa |

**검증 명령(전부 GREEN이어야 함):**
```bash
node --test test/yadam/pd-clearance-gate.test.mjs test/yadam/adaptation-source-utils.test.mjs \
  test/yadam/allowed-use-isolation.test.mjs test/yadam/chapterizer.test.mjs \
  test/yadam/adaptation-qa.test.mjs test/yadam/adaptation-script-plan.test.mjs test/yadam/sc-console.test.mjs
```
**실증 산출물:** `exports/sleep-classics-gutenberg-1342-90min-part1/{script.txt,script.json,qa-report.json,chapter-map.json}` (오만과 편견 Part1, QA pass) — 이미 존재.

**대본 산출물 포맷(`script.json`)** — Task A/B의 입력:
```json
[
  { "segmentId": "intro", "chunkId": "intro", "text": "<인트로 한국어>" },
  { "segmentId": "gutenberg-1342:ch0000", "chunkId": "gutenberg-1342:ch0000", "text": "<챕터 각색 한국어>" }
]
```
출력 디렉터리 규칙: `exports/sleep-classics-<bookId>-<minutes>min-part<N>/`

---

| Task | 내용 | 런타임 필요 | 상태 |
|---|---|---|---|
| **A** | TTS 오디오 생성 (Supertonic) | Supertonic | ✅ 완료 (`scripts/sleep-classics-tts.mjs`) |
| **B** | 자막(SRT) + 영상 조립 (ffmpeg) | ffmpeg | ✅ 완료 (`scripts/sleep-classics-assemble.mjs`) |
| **C** | Volume(권) 경계 자동 인식 (chapterizer) | 없음 | ✅ 완료 (`chapterizer.mjs` VOLUME 매칭) |
| **D** | YouTube SEO 메타데이터 생성기 (리뷰 반영) | LLM | ✅ 완료 (`seo-prompt-template.mjs` + `/api/actions/sc/seo`) |
| **E** | 오케스트레이터 LLM 스테이지 배선 (M2c) | LLM | ★ (선택) |

---

## 6. 작업 상세

### Task A — TTS 오디오 생성

**목표:** `script.json`을 씬별 나레이션 WAV + 타임라인으로 합성. 신규 `scripts/sleep-classics-tts.mjs` + 콘솔 `/api/actions/sc/tts` 실배선.

**재사용 모듈(직접 만들지 말 것):**
- `scripts/lib/providers/supertonic-http.mjs`: `preflightSupertonicHttp`, `runAsyncTtsJob({baseUrl, request, ...})`, `toSupertonicPayload`.
- `scripts/lib/providers/supertonic-cli.mjs`: `selectTtsTransport`, `runSupertonicCli` (HTTP 불가 시 폴백).
- `scripts/lib/yadam/audio-timeline.mjs`, `audio-normalizer.mjs` (RMS/LUFS 정규화).
- TTS 파라미터는 프로필 `tts`(preset `sleep-calm`, speed 0.9, sceneSilenceSeconds 0.6).

**구현:**
1. 입력: `--book --minutes --part`로 `exports/sleep-classics-<...>-part<N>/script.json` 로드.
2. **씬 분할:** 각 세그먼트 text를 문장/문단 단위로 나눠 TTS 씬 배열 생성(자막 타이밍 단위). 씬은 너무 길지 않게(수면 톤, 문장 경계).
3. `preflightSupertonicHttp({baseUrl})`로 서버 확인 → 다운이면 명확한 에러(`Supertonic 서버 기동 필요`).
4. 씬별 `runAsyncTtsJob`로 WAV 생성 → `<part>/audio/scene-NNNN.wav`. 실패 씬 재시도 정책은 host `supertonic.transientAttempts`.
5. `audio-timeline.mjs`로 씬별 duration 측정 → `<part>/audio-timeline.json`(씬 id·text·startMs·endMs·wavPath). 무음/클리핑은 `audio-needs-review.mjs`로 검증.
6. 콘솔 `/api/actions/sc/tts`(현재 health 체크만)를 이 스크립트를 백그라운드 task로 실행하도록 배선(`startTask` 패턴, `sc-console.mjs` 참조).

**Acceptance:**
- Supertonic 가동 상태에서 `node scripts/sleep-classics-tts.mjs --book gutenberg-1342 --minutes 90 --part 1` → `audio/scene-*.wav` + `audio-timeline.json` 생성, 총 duration이 script 길이와 정합(±10%).
- 서버 다운 시 명확한 에러(크래시 아님).
- 테스트 `test/yadam/sleep-classics-tts.test.mjs`: 씬 분할 결정성 + 타임라인 스키마(모듈 함수 단위, Supertonic mock).

---

### Task B — 자막(SRT) + 영상 조립 (ffmpeg)

**목표:** `audio-timeline.json` + 앰비언트 이미지로 SRT 자막 + mp4 생성. 신규 `scripts/sleep-classics-assemble.mjs` + 콘솔 `/api/actions/sc/assemble` 실배선.

**재사용:** `scripts/lib/yadam/subtitle-service.mjs`(SRT 빌더), `video-service.mjs`/`concat-service.mjs`(ffmpeg 조립), ffmpeg 경로는 host config.

**구현:**
1. 선행조건: `audio-timeline.json`(Task A) + 앰비언트 이미지(`data/sleep-classics/ambient/*.png|jpg`). 이미지 없으면 **임시 배경**(ffmpeg `color=c=0x0a0a1a:s=1920x1080` 또는 단색 그라데이션)으로 폴백 가능.
2. **SRT:** `audio-timeline.json` startMs/endMs로 `<part>/captions.srt`(UTF-8, `HH:MM:SS,mmm`). LLM 금지 — 타임라인에서 결정적 생성.
3. **비주얼:** 앰비언트 이미지에 켄번즈(ffmpeg `zoompan`, 완만·플래시가드 — 광과민 주의). 세그먼트별 앰비언트 로테이션.
4. **조립:** 나레이션 오디오(씬 WAV concat 또는 통합 wav) + 비주얼 + 자막(소프트섭 우선) → `<part>/video.mp4` (host video 설정: 1920x1080, h264, yuv420p, aac 48k).
5. **길이 상한:** CapCut 배정은 세그먼트 600초 상한 → 장편은 세그먼트별 처리 후 `ffmpeg concat`. 90분+ 단일 CapCut 드래프트 금지.
6. 콘솔 `/api/actions/sc/assemble` 실배선.

**Acceptance:**
- `node scripts/sleep-classics-assemble.mjs --book gutenberg-1342 --minutes 90 --part 1` → `captions.srt` + `video.mp4` 생성, ffprobe로 duration이 오디오와 일치.
- 앰비언트 없을 때 임시 배경으로 완주.
- 테스트: SRT 타임코드 포맷·결정성.

---

### Task C — Volume(권) 경계 자동 인식 (chapterizer 개선)

**목표:** 장편 소설을 시간이 아니라 **권/막 경계**로 나눠 개연성 강화.

**구현(`scripts/lib/yadam/corpus/chapterizer.mjs`):**
1. `VOLUME`/`BOOK`/`PART` 헤딩 정규식 감지(예: `/^\s*(VOLUME|BOOK|PART)\s+(?:[IVXLC]+|\d+|ONE|TWO|...)/im`).
2. 직렬화(`buildChapterMap` 또는 generator 직렬화)에서 **파트 경계를 target에 가장 가까운 권 경계에 스냅**(권 경계가 있으면 우선, 없으면 현행 챕터 경계).
3. 짧은 작품(권 경계 없음·전체<floor)은 현행대로 컬렉션 번들.
4. 결정성 유지(`mapHash`).

**Acceptance:**
- 오만과 편견(3권)에서 권 경계 감지 → 파트가 권 단위에 근접 정렬.
- 권 경계 없는 텍스트는 현행 동작 유지(무회귀).
- `test/yadam/chapterizer.test.mjs`에 권 감지·스냅·폴백 케이스 추가.

---

### Task D — YouTube SEO 메타데이터 생성기

**반드시 먼저 읽을 것:** `docs/superpowers/reviews/2026-07-23-youtube-seo-metadata-generator-review.md` (리뷰의 수정사항을 그대로 반영). 원안 계획은 그대로 쓰지 말 것.

**핵심 수정(리뷰 반영):**
1. **정책 준수:** 효능 단정("꿀잠 보장/N분 안에/치료") **금지 필터**(결정적 후처리). `profile.intro.forbid` 하드 주입.
2. **저작권 고지 = 결정적 조립**(LLM 생성 금지): `pd-license-gate.mjs` clearance 원장에서 `작품명·저자·(사망/초판)·에디션 sha256·관할`을 조립. "Project Gutenberg" 상표 미표기.
3. **파트 단위** 생성(도서 단위 아님): 입력 `{bookId, minutes, part, engine}`. 제목에 "N부", 타임스탬프는 `audio-timeline.json`에서 결정적 조립(오디오 없으면 플레이스홀더).
4. **엔진:** `callEngineJson`(claude/grok/antigravity). **ollama 분기 추가 권장**(토큰 0, SEO 카피에 최적).
5. **캐싱:** `exports/.seo-cache/<bookId>-part<N>.json`, `?force=1`만 재생성.
6. **중복 제거:** 썸네일 카피는 기존 `prompts/sleep-classics/thumbnail-copy.md` 재사용.
7. **스키마:** `schemas/yadam/seo-metadata.schema.json` 신규(titles[3]·description·tags≤500자·hashtags≤5). 후처리로 상한 강제.
8. **엔드포인트 이름 통일:** `POST /api/actions/sc/seo`.

**파일:** `scripts/lib/yadam/seo-prompt-template.mjs`(신규), `sc-console.mjs`에 `generateSeoMetadata`, 서버 라우트, UI 패널 + 복사 버튼.

**Acceptance:** 리뷰 §11 테스트 4종(정책 게이트·고지 결정성·캐시·프롬프트). 효능 단정 카피가 필터로 제거됨을 검증.

---

### Task E — 오케스트레이터 LLM 스테이지 배선 (M2c, 선택)

**참조:** `docs/superpowers/plans/2026-07-23-sleep-classics-m2b-wiring-spec.md` (seam B/C/D 정확 명세).
- story_bible → 경량 브리프(`book-brief.md`), 비주얼 필드 `status:"not_applicable"`.
- segment_drafts → 인트로 훅(premium) + 챕터 각색(economy), 연속성 앵커 200자.
- final_script_qa → `runAdaptationQa` 연결(HPSL 비활성).
- 업스트림: concept_selection에서 코퍼스 소스를 `corpus/source.txt` + `yadam.corpus.source` 아티팩트로 주입.

**주의:** focused 제너레이터가 이미 대본을 생산하므로 E는 **오케스트레이터 통합이 필요할 때만**. LLM 스테이지 6개를 한꺼번에 수정하지 말고 seam별 가드+회귀 테스트로. 실제 스모크는 claude-cli/Ollama 런타임 필요.

---

## 7. 함정 체크리스트 (반드시 확인)

- [ ] adaptation 분기는 `scriptMode==="adaptation"` 가드로만 — 창작 경로 무회귀(`e2e-mock.test.mjs`, `allowed-use-isolation.test.mjs` 통과).
- [ ] sqlite 핸들 `db.close()` 후 `rm` (EBUSY).
- [ ] 캐시 파일명 콜론 치환.
- [ ] claude-cli 플래그: `-p --output-format json --json-schema <json> --permission-mode plan --tools "" --max-turns 1` (stdin 프롬프트). 결과는 envelope `.structured_output` 또는 `.result`.
- [ ] Supertonic 다운 시 명확한 에러(크래시 금지).
- [ ] PD 고지·타임스탬프·상한은 결정적 코드(LLM 금지).
- [ ] 효능 단정 금지 필터(수면 채널 정책).
- [ ] 문서 동기화: 완료 후 `research.md` §7 + 본 문서 갱신.

---

## 8. 참조 문서

- `research.md` §7 — SSOT 정책(프로필 매트릭스·allowedUse 격리·PD·static-ambient·길이).
- `docs/superpowers/plans/2026-07-23-sleep-classics-audiobook-profile.md` — 전체 설계(v2).
- `docs/superpowers/plans/2026-07-23-sleep-classics-m2b-wiring-spec.md` — 오케스트레이터 배선(Task E).
- `docs/superpowers/plans/2026-07-23-sleep-classics-operating-console.md` — 콘솔 설계.
- `docs/superpowers/reviews/2026-07-23-youtube-seo-metadata-generator-review.md` — SEO(Task D) 필수.
- `docs/superpowers/reviews/2026-07-23-sleep-classics-audiobook-profile-review.md` — 초기 리뷰(법률·정책 근거).
