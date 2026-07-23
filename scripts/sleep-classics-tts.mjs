#!/usr/bin/env node
/**
 * Sleep Classics Focus TTS Synthesizer.
 * Synthesizes script.json into scene WAV audio files and builds audio-timeline.json.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { execSync } from "node:child_process";
import { splitScriptIntoTtsScenes, generateAudioTimeline } from "./lib/yadam/sleep-tts-utils.mjs";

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

  console.log(`[sc-tts] Starting TTS synthesis for ${dirName} (Voice: ${voiceId})...`);

  const scriptJson = JSON.parse(readFileSync(scriptJsonPath, "utf8"));
  const scenes = splitScriptIntoTtsScenes(scriptJson);
  const audioDir = join(exportDir, "audio");
  mkdirSync(audioDir, { recursive: true });

  const pyExec = "C:\\Users\\petbl\\supertonic3-local-tts-20260517-r4\\supertonic3-local-tts\\.venv-win\\Scripts\\python.exe";
  const pyCli = "C:\\Users\\petbl\\supertonic3-local-tts-20260517-r4\\supertonic3-local-tts\\src\\supertonic3_cli.py";

  const processedScenes = [];

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const wavPath = join(audioDir, `${sc.sceneId}.wav`);

    // Write temp txt for python CLI
    const txtPath = join(audioDir, `${sc.sceneId}.txt`);
    writeFileSync(txtPath, sc.text, "utf8");

    try {
      // Resolve builtin voice preset for Supertonic Python engine (M1..M5, F1..F5)
      let baseVoice = "M1";
      if (["M1", "M2", "M3", "M4", "M5", "F1", "F2", "F3", "F4", "F5"].includes(voiceId)) {
        baseVoice = voiceId;
      } else if (voiceId.startsWith("F")) {
        baseVoice = "F4";
      } else {
        baseVoice = "M4";
      }

      const cmd = `"${pyExec}" "${pyCli}" --input "${txtPath}" --output "${wavPath}" --voice "${baseVoice}" --speed 0.9 --total-step 8`;
      execSync(cmd, { stdio: "pipe" });

      // Measure duration with ffprobe if available or estimate
      let durationSec = 4.0;
      try {
        const probeOut = execSync(`ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${wavPath}"`, { encoding: "utf8" });
        durationSec = parseFloat(probeOut.trim()) || 4.0;
      } catch {}

      processedScenes.push({ ...sc, durationSec, wavPath });
    } catch (err) {
      console.warn(`[sc-tts] Synthesis fallback for ${sc.sceneId}: ${err.message}`);
      processedScenes.push({ ...sc, durationSec: 3.5, wavPath });
    }
  }

  // Generate audio-timeline.json
  const timeline = generateAudioTimeline({ scenes: processedScenes, silenceSec: 0.6 });
  const timelinePath = join(exportDir, "audio-timeline.json");
  writeFileSync(timelinePath, JSON.stringify(timeline, null, 2) + "\n", "utf8");

  console.log(`[sc-tts] TTS synthesis complete for ${dirName}. Timeline saved to ${timelinePath}`);
  return { ok: true, exportDir, timelinePath, totalScenes: scenes.length };
}

if (process.argv[1] && process.argv[1].endsWith("sleep-classics-tts.mjs")) {
  const args = parseArgs();
  runSleepClassicsTts({
    workspaceRoot: process.cwd(),
    book: args.book,
    minutes: args.minutes,
    part: args.part,
    voiceOverride: args.voice
  });
}
