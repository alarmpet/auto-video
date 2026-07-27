#!/usr/bin/env node
/**
 * Sleep Classics Focus TTS Synthesizer.
 * Synthesizes script.json into scene WAV audio files and builds audio-timeline.json.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, rmSync, copyFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { execSync } from "node:child_process";
import {
  splitScriptIntoTtsScenes,
  generateAudioTimeline,
  MAX_TTS_CHAR_LIMIT,
  buildSilenceTrimFilter,
  SENTENCE_SILENCE_SEC,
  CONTINUATION_SILENCE_SEC,
  sceneAudioKey,
  planSceneReuse,
  listStaleSceneFiles
} from "./lib/yadam/sleep-tts-utils.mjs";
import { preflightSupertonicHttp } from "./lib/providers/supertonic-http.mjs";
import { isEngineSupportedVoice, fallbackVoiceFor } from "./lib/yadam/voice-samples.mjs";

/** Sleep preset: matches the voice-audition samples (speed 0.9, 8 diffusion steps). */
const TTS_SPEED = 0.9;
const TTS_TOTAL_STEP = 8;

/**
 * Silence the synthesizer is allowed to pad each clip with. Pacing is owned by the
 * timeline (SENTENCE_SILENCE_SEC / CONTINUATION_SILENCE_SEC), not by the engine — the
 * engine default of 0.3s stacked with its own head/tail padding into minutes of dead air.
 */
const ENGINE_SILENCE_DURATION_SEC = 0.05;

/** Fallback Supertonic install used when host.local.json has no supertonic.cli block. */
const DEFAULT_SUPERTONIC_PY = "C:\\Users\\petbl\\supertonic3-local-tts-20260517-r4\\supertonic3-local-tts\\.venv-win\\Scripts\\python.exe";
const DEFAULT_SUPERTONIC_CLI = "C:\\Users\\petbl\\supertonic3-local-tts-20260517-r4\\supertonic3-local-tts\\src\\supertonic3_cli.py";

function probeDurationSec(wavPath) {
  const out = execSync(
    `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${wavPath}"`,
    { encoding: "utf8" }
  );
  const parsed = parseFloat(out.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Strips the engine's head/tail padding in place. Returns true when the clip was replaced;
 * a failure leaves the untrimmed clip alone so a bad filter can never lose audio.
 */
function trimSilenceInPlace(wavPath) {
  const tmpPath = `${wavPath}.trim.wav`;
  try {
    execSync(`ffmpeg -y -v error -i "${wavPath}" -af "${buildSilenceTrimFilter()}" -c:a pcm_s16le "${tmpPath}"`, { stdio: "pipe" });
    if (!existsSync(tmpPath)) return false;
    // A filter that ate the whole clip means the thresholds are wrong for this voice —
    // keep the original rather than emitting an empty scene.
    if (!(probeDurationSec(tmpPath) > 0)) {
      rmSync(tmpPath, { force: true });
      return false;
    }
    renameSync(tmpPath, wavPath);
    return true;
  } catch {
    rmSync(tmpPath, { force: true });
    return false;
  }
}

function parseArgs() {
  const args = process.argv.slice(2);
  let book = "gutenberg-1342";
  let minutes = 90;
  let part = 1;
  let voice = null;
  let force = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--book" && args[i + 1]) book = args[++i];
    else if (args[i] === "--minutes" && args[i + 1]) minutes = parseInt(args[++i], 10);
    else if (args[i] === "--part" && args[i + 1]) part = parseInt(args[++i], 10);
    else if (args[i] === "--voice" && args[i + 1]) voice = args[++i];
    // Resume is the default; --force re-synthesizes every scene from scratch.
    else if (args[i] === "--force") force = true;
  }

  return { book, minutes, part, voice, force };
}

export async function runSleepClassicsTts({ workspaceRoot = process.cwd(), book, minutes, part, voiceOverride, force = false }) {
  const dirName = `sleep-classics-${book}-${minutes}min-part${part}`;
  const exportDir = join(workspaceRoot, "exports", dirName);
  const scriptJsonPath = join(exportDir, "script.json");

  if (!existsSync(scriptJsonPath)) {
    throw new Error(`script.json not found at ${scriptJsonPath}. Run adaptation script generation first.`);
  }

  // Load host config for the selected voice and the Supertonic install paths.
  let voiceId = voiceOverride || "M1";
  let hostConfig = {};
  const hostConfigPath = join(workspaceRoot, "config/host.local.json");
  if (existsSync(hostConfigPath)) {
    try { hostConfig = JSON.parse(readFileSync(hostConfigPath, "utf8")); } catch {}
  }
  if (!voiceOverride && hostConfig?.sleepClassics?.tts?.voice) {
    voiceId = hostConfig.sleepClassics.tts.voice;
  }

  console.log(`[sc-tts] Starting TTS synthesis for ${dirName} (Narrator Voice: ${voiceId})...`);

  // Load speaker & character voice map if available (Multi-Voice)
  let speakerData = null;
  const speakerMapPath = join(exportDir, "speaker-map.json");
  const charVoiceMapPath = join(exportDir, "character-voice-map.json");
  if (existsSync(speakerMapPath) && existsSync(charVoiceMapPath)) {
    try {
      const sp = JSON.parse(readFileSync(speakerMapPath, "utf8"));
      const cv = JSON.parse(readFileSync(charVoiceMapPath, "utf8"));
      speakerData = { attributions: sp.attributions || [], characters: sp.characters || [], characterVoiceMap: cv };
      console.log(`[sc-tts] Multi-Voice Enabled: ${Object.keys(cv).length} character voice assignments loaded.`);
    } catch {}
  }

  const scriptJson = JSON.parse(readFileSync(scriptJsonPath, "utf8"));
  const scenes = splitScriptIntoTtsScenes(scriptJson, MAX_TTS_CHAR_LIMIT, speakerData);
  const audioDir = join(exportDir, "audio");
  mkdirSync(audioDir, { recursive: true });

  const pyExec = hostConfig?.supertonic?.cli?.pythonExecutable || DEFAULT_SUPERTONIC_PY;
  const pyCli = hostConfig?.supertonic?.cli?.scriptPath || DEFAULT_SUPERTONIC_CLI;
  const baseUrl = hostConfig?.supertonic?.baseUrl || null;

  const processedScenes = [];
  const failedScenes = [];
  let trimmedCount = 0;
  let rawDurationSec = 0;
  let trimmedDurationSec = 0;

  // The engine only knows M1-M5 / F1-F5. Anything else is substituted — never silently:
  // an audiobook narrated by a different voice than the operator picked is worth a warning.
  const warnedVoices = new Set();
  const resolveBaseVoice = (vid) => {
    if (isEngineSupportedVoice(vid)) return vid;
    const fallback = fallbackVoiceFor(vid);
    if (!warnedVoices.has(vid)) {
      warnedVoices.add(vid);
      console.warn(`[sc-tts] ⚠ ${vid}은(는) Supertonic 엔진 미지원 음색 — ${fallback}으로 대체 합성합니다.`);
    }
    return fallback;
  };

  // Prefer the long-running HTTP server: the CLI reloads the ONNX model on every scene,
  // which measured ~6.8s/scene against ~4.65s/scene warm over HTTP (~15 min saved per book).
  let useHttp = false;
  if (baseUrl) {
    try {
      await preflightSupertonicHttp({ baseUrl, timeoutMs: 2000 });
      useHttp = true;
      console.log(`[sc-tts] Supertonic HTTP 서버 사용 (${baseUrl}) — 씬마다 모델을 다시 로드하지 않습니다.`);
    } catch {
      console.log(`[sc-tts] Supertonic HTTP 서버 미기동 — CLI 폴백 (씬당 모델 로드).`);
    }
  }

  async function synthesizeViaHttp({ text, voice, wavPath }) {
    const res = await fetch(new URL("/api/tts", baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text, voice, lang: "ko",
        speed: TTS_SPEED, total_step: TTS_TOTAL_STEP,
        silence_duration: ENGINE_SILENCE_DURATION_SEC
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.path) {
      throw new Error(data.error || `supertonic http returned ${res.status}`);
    }
    // The server writes into its own output dir with a timestamped name; move it into the
    // export and sweep the sidecars it emits so its data dir doesn't fill up per scene.
    copyFileSync(data.path, wavPath);
    for (const sidecar of [data.path, data.script_path, data.srt_path, data.vtt_path, data.input_log_path]) {
      if (sidecar) rmSync(sidecar, { force: true });
    }
  }

  function synthesizeViaCli({ text, voice, wavPath, txtPath }) {
    writeFileSync(txtPath, text, "utf8");
    execSync(
      `"${pyExec}" "${pyCli}" --input "${txtPath}" --output "${wavPath}" --voice "${voice}" ` +
      `--speed ${TTS_SPEED} --total-step ${TTS_TOTAL_STEP} --silence-duration ${ENGINE_SILENCE_DURATION_SEC}`,
      { stdio: "pipe" }
    );
  }

  // Resume: reuse clips from a previous run, but only where the recorded key proves the
  // clip was produced from the exact same text and voice settings.
  const indexPath = join(audioDir, "scene-index.json");
  let sceneIndex = {};
  if (!force && existsSync(indexPath)) {
    try { sceneIndex = JSON.parse(readFileSync(indexPath, "utf8")); } catch {}
  }
  const keyed = scenes.map(sc => ({
    ...sc,
    key: sceneAudioKey({
      text: sc.text,
      voice: resolveBaseVoice(sc.voiceId || voiceId),
      speed: TTS_SPEED,
      totalStep: TTS_TOTAL_STEP
    })
  }));
  const reusePlan = planSceneReuse({
    scenes: keyed,
    index: sceneIndex,
    wavExists: id => existsSync(join(audioDir, `${id}.wav`)),
    force
  });
  const reusable = new Map(reusePlan.reuse.map(r => [r.sceneId, r.durationSec]));
  if (reusable.size > 0) {
    console.log(`[sc-tts] 재개: ${reusable.size}/${keyed.length}씬은 기존 음성을 재사용합니다 (합성 ${reusePlan.synthesize.length}씬).`);
  }

  const nextIndex = {};
  for (let i = 0; i < keyed.length; i++) {
    const sc = keyed[i];
    if (i === 0 || (i + 1) % 10 === 0 || i === keyed.length - 1) {
      const pct = Math.round(((i + 1) / keyed.length) * 100);
      console.log(`[sc-tts] Progress: ${i + 1}/${keyed.length} scenes (${pct}%) - ${sc.sceneId} (${sc.speakerNameKo || '나레이션'})`);
    }
    if (sc.text.length > MAX_TTS_CHAR_LIMIT) {
      console.warn(`[sc-tts] ${sc.sceneId} exceeds MAX_TTS_CHAR_LIMIT (${sc.text.length} chars) — splitter bug, ONNXRuntime crash risk.`);
    }
    const wavPath = join(audioDir, `${sc.sceneId}.wav`);
    const txtPath = join(audioDir, `${sc.sceneId}.txt`);

    if (reusable.has(sc.sceneId)) {
      // Already synthesized and already trimmed by the run that produced it.
      const durationSec = reusable.get(sc.sceneId);
      trimmedDurationSec += durationSec;
      rawDurationSec += durationSec;
      nextIndex[sc.sceneId] = { key: sc.key, durationSec };
      processedScenes.push({ ...sc, durationSec, wavPath });
      continue;
    }

    try {
      const baseVoice = resolveBaseVoice(sc.voiceId || voiceId);
      if (useHttp) {
        try {
          await synthesizeViaHttp({ text: sc.text, voice: baseVoice, wavPath });
        } catch (httpErr) {
          console.warn(`[sc-tts] ${sc.sceneId} HTTP 합성 실패, CLI로 재시도: ${httpErr.message}`);
          synthesizeViaCli({ text: sc.text, voice: baseVoice, wavPath, txtPath });
        }
      } else {
        synthesizeViaCli({ text: sc.text, voice: baseVoice, wavPath, txtPath });
      }

      if (!existsSync(wavPath)) {
        throw new Error("wav output file was not created");
      }

      // Strip the engine's head/tail padding, then measure what is actually left — the
      // timeline owns pacing, so its durations must describe trimmed audio.
      rawDurationSec += probeDurationSec(wavPath) || 0;
      if (trimSilenceInPlace(wavPath)) trimmedCount++;
      const durationSec = probeDurationSec(wavPath) || 4.0;
      trimmedDurationSec += durationSec;

      nextIndex[sc.sceneId] = { key: sc.key, durationSec };
      processedScenes.push({ ...sc, durationSec, wavPath });
    } catch (err) {
      console.error(`[sc-tts] SYNTHESIS FAILED for ${sc.sceneId} ("${sc.text.slice(0, 40)}..."): ${err.message}`);
      failedScenes.push({ sceneId: sc.sceneId, text: sc.text, error: err.message });
      // wavPath: null so downstream assemble can skip this scene instead of concatenating a missing file
      processedScenes.push({ ...sc, durationSec: 0, wavPath: null });
    }
  }

  writeFileSync(indexPath, JSON.stringify(nextIndex, null, 2) + "\n", "utf8");

  // Sweep clips left behind by earlier runs — one export had 2,513 WAVs backing 431 scenes.
  const stale = listStaleSceneFiles({
    existingFiles: readdirSync(audioDir),
    keepSceneIds: keyed.map(s => s.sceneId)
  });
  for (const name of stale) rmSync(join(audioDir, name), { force: true });
  if (stale.length > 0) {
    console.log(`[sc-tts] 이전 실행 잔재 ${stale.length}개 파일 정리 완료.`);
  }

  // Generate audio-timeline.json
  const timeline = generateAudioTimeline({
    scenes: processedScenes,
    silenceSec: SENTENCE_SILENCE_SEC,
    continuationSilenceSec: CONTINUATION_SILENCE_SEC
  });
  const timelinePath = join(exportDir, "audio-timeline.json");
  writeFileSync(timelinePath, JSON.stringify(timeline, null, 2) + "\n", "utf8");

  // Persist a machine-readable run report: failed scenes used to exist only in stdout,
  // and the measured speech rate is what charsPerMinute should be calibrated against.
  // Measured on the same basis as profile.adaptation.charsPerMinute: non-whitespace Korean
  // characters over the *whole* runtime (narration + sleep-pacing gaps), not narration alone.
  const spokenChars = processedScenes.reduce((a, s) => a + (s.wavPath ? s.text.replace(/\s+/g, "").length : 0), 0);
  const timelineSec = timeline.length ? timeline[timeline.length - 1].endMs / 1000 : 0;
  const measuredCharsPerMinute = timelineSec > 0
    ? Math.round((spokenChars / timelineSec) * 60)
    : null;
  const report = {
    book, minutes, part,
    voiceId,
    totalScenes: scenes.length,
    synthesizedScenes: processedScenes.filter(s => s.wavPath).length,
    reusedScenes: reusable.size,
    engine: useHttp ? "supertonic-http" : "supertonic-cli",
    failedScenes,
    trimmedScenes: trimmedCount,
    silenceRemovedSec: Math.round((rawDurationSec - trimmedDurationSec) * 10) / 10,
    narrationSec: Math.round(trimmedDurationSec * 10) / 10,
    timelineSec: Math.round(timelineSec * 10) / 10,
    spokenChars,
    measuredCharsPerMinute,
    charsPerMinuteBasis: "non-whitespace chars / full timeline minutes",
    generatedAt: new Date().toISOString()
  };
  writeFileSync(join(exportDir, "tts-report.json"), JSON.stringify(report, null, 2) + "\n", "utf8");

  console.log(`[sc-tts] 무음 트림: ${trimmedCount}/${processedScenes.length}씬, ${report.silenceRemovedSec}초(${(report.silenceRemovedSec / 60).toFixed(1)}분) 제거`);
  console.log(`[sc-tts] 실측 발화속도 ${measuredCharsPerMinute}자/분 · 낭독 ${(report.narrationSec / 60).toFixed(1)}분 · 타임라인 ${(report.timelineSec / 60).toFixed(1)}분`);
  if (failedScenes.length > 0) {
    console.warn(`[sc-tts] ${failedScenes.length}/${scenes.length} scene(s) failed to synthesize.`);
  } else {
    console.log(`[sc-tts] TTS synthesis complete for ${dirName}. Timeline saved to ${timelinePath}`);
  }
  return { ok: failedScenes.length === 0, exportDir, timelinePath, totalScenes: scenes.length, failedScenes, report };
}

if (process.argv[1] && process.argv[1].endsWith("sleep-classics-tts.mjs")) {
  const args = parseArgs();
  const result = await runSleepClassicsTts({
    workspaceRoot: process.cwd(),
    book: args.book,
    minutes: args.minutes,
    part: args.part,
    voiceOverride: args.voice,
    force: args.force
  });
  if (!result.ok) process.exitCode = 1;
}
