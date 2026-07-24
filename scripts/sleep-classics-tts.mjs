#!/usr/bin/env node
/**
 * Sleep Classics Focus TTS Synthesizer.
 * Synthesizes script.json into scene WAV audio files and builds audio-timeline.json.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { execSync } from "node:child_process";
import { splitScriptIntoTtsScenes, generateAudioTimeline, MAX_TTS_CHAR_LIMIT } from "./lib/yadam/sleep-tts-utils.mjs";

function parseArgs() {
  const args = process.argv.slice(2);
  let book = "gutenberg-1342";
  let minutes = 90;
  let part = 1;
  let voice = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--book" && args[i + 1]) book = args[++i];
    else if (args[i] === "--minutes" && args[i + 1]) minutes = parseInt(args[++i], 10);
    else if (args[i] === "--part" && args[i + 1]) part = parseInt(args[++i], 10);
    else if (args[i] === "--voice" && args[i + 1]) voice = args[++i];
  }

  return { book, minutes, part, voice };
}

export function runSleepClassicsTts({ workspaceRoot = process.cwd(), book, minutes, part, voiceOverride }) {
  const dirName = `sleep-classics-${book}-${minutes}min-part${part}`;
  const exportDir = join(workspaceRoot, "exports", dirName);
  const scriptJsonPath = join(exportDir, "script.json");

  if (!existsSync(scriptJsonPath)) {
    throw new Error(`script.json not found at ${scriptJsonPath}. Run adaptation script generation first.`);
  }

  // Load host config for selected voice
  let voiceId = voiceOverride || "M1";
  const hostConfigPath = join(workspaceRoot, "config/host.local.json");
  if (!voiceOverride && existsSync(hostConfigPath)) {
    try {
      const cfg = JSON.parse(readFileSync(hostConfigPath, "utf8"));
      if (cfg?.sleepClassics?.tts?.voice) {
        voiceId = cfg.sleepClassics.tts.voice;
      }
    } catch {}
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

  const pyExec = "C:\\Users\\petbl\\supertonic3-local-tts-20260517-r4\\supertonic3-local-tts\\.venv-win\\Scripts\\python.exe";
  const pyCli = "C:\\Users\\petbl\\supertonic3-local-tts-20260517-r4\\supertonic3-local-tts\\src\\supertonic3_cli.py";

  const processedScenes = [];
  const failedScenes = [];

  const resolveBaseVoice = (vid) => {
    if (["M1", "M2", "M3", "M4", "M5", "F1", "F2", "F3", "F4", "F5"].includes(vid)) return vid;
    if (String(vid).startsWith("F")) return "F4";
    return "M4";
  };

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    if (i === 0 || (i + 1) % 10 === 0 || i === scenes.length - 1) {
      const pct = Math.round(((i + 1) / scenes.length) * 100);
      console.log(`[sc-tts] Progress: ${i + 1}/${scenes.length} scenes (${pct}%) - ${sc.sceneId} (${sc.speakerNameKo || '나레이션'})`);
    }
    if (sc.text.length > MAX_TTS_CHAR_LIMIT) {
      console.warn(`[sc-tts] ${sc.sceneId} exceeds MAX_TTS_CHAR_LIMIT (${sc.text.length} chars) — splitter bug, ONNXRuntime crash risk.`);
    }
    const wavPath = join(audioDir, `${sc.sceneId}.wav`);

    // Write temp txt for python CLI
    const txtPath = join(audioDir, `${sc.sceneId}.txt`);
    writeFileSync(txtPath, sc.text, "utf8");

    try {
      const sceneVoice = sc.voiceId || voiceId;
      const baseVoice = resolveBaseVoice(sceneVoice);

      const cmd = `"${pyExec}" "${pyCli}" --input "${txtPath}" --output "${wavPath}" --voice "${baseVoice}" --speed 0.9 --total-step 8`;
      execSync(cmd, { stdio: "pipe" });

      if (!existsSync(wavPath)) {
        throw new Error("wav output file was not created");
      }

      // Measure duration with ffprobe if available or estimate
      let durationSec = 4.0;
      try {
        const probeOut = execSync(`ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${wavPath}"`, { encoding: "utf8" });
        durationSec = parseFloat(probeOut.trim()) || 4.0;
      } catch {}

      processedScenes.push({ ...sc, durationSec, wavPath });
    } catch (err) {
      console.error(`[sc-tts] SYNTHESIS FAILED for ${sc.sceneId} ("${sc.text.slice(0, 40)}..."): ${err.message}`);
      failedScenes.push({ sceneId: sc.sceneId, text: sc.text, error: err.message });
      // wavPath: null so downstream assemble can skip this scene instead of concatenating a missing file
      processedScenes.push({ ...sc, durationSec: 0, wavPath: null });
    }
  }

  // Generate audio-timeline.json
  const timeline = generateAudioTimeline({ scenes: processedScenes, silenceSec: 0.6 });
  const timelinePath = join(exportDir, "audio-timeline.json");
  writeFileSync(timelinePath, JSON.stringify(timeline, null, 2) + "\n", "utf8");

  if (failedScenes.length > 0) {
    console.warn(`[sc-tts] ${failedScenes.length}/${scenes.length} scene(s) failed to synthesize.`);
  } else {
    console.log(`[sc-tts] TTS synthesis complete for ${dirName}. Timeline saved to ${timelinePath}`);
  }
  return { ok: failedScenes.length === 0, exportDir, timelinePath, totalScenes: scenes.length, failedScenes };
}

if (process.argv[1] && process.argv[1].endsWith("sleep-classics-tts.mjs")) {
  const args = parseArgs();
  const result = runSleepClassicsTts({
    workspaceRoot: process.cwd(),
    book: args.book,
    minutes: args.minutes,
    part: args.part,
    voiceOverride: args.voice
  });
  if (!result.ok) process.exitCode = 1;
}
