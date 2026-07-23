#!/usr/bin/env node
/**
 * Generates custom pitch-tuned ultra-low whisper audio samples for M6, M7, F6, F7.
 * Uses ffmpeg pitch shifting, low-pass smoothing, and warm bass EQ boost.
 */

import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";

const ENGINE_SAMPLE_DIR = "C:\\Users\\petbl\\supertonic3-local-tts-20260517-r4\\supertonic3-local-tts\\public\\voice-samples";
const OUT_DIR = join(process.cwd(), "data/sleep-classics/samples");

const TUNINGS = [
  {
    voiceId: "M6",
    baseId: "M4",
    // Moderate low-pitch whisper (-1.1 semitones, 4.5kHz lowpass filter)
    filter: "asetrate=44100*0.94,atempo=1.0,equalizer=f=140:width_type=h:width=100:g=2.5,lowpass=f=4500"
  },
  {
    voiceId: "M7",
    baseId: "M1",
    // Ultra-deep low ASMR whisper (-2.4 semitones, deep bass boost, 3.5kHz soft lowpass)
    filter: "asetrate=44100*0.87,atempo=1.0,equalizer=f=110:width_type=h:width=100:g=5,lowpass=f=3500"
  },
  {
    voiceId: "F6",
    baseId: "F4",
    // Soft moonlight whisper (-0.9 semitones, 5.0kHz lowpass filter)
    filter: "asetrate=44100*0.95,atempo=1.0,equalizer=f=200:width_type=h:width=100:g=2,lowpass=f=5000"
  },
  {
    voiceId: "F7",
    baseId: "F1",
    // Deep warm lullaby whisper (-2.0 semitones, warm 170Hz boost, 3.8kHz soft lowpass)
    filter: "asetrate=44100*0.89,atempo=1.0,equalizer=f=170:width_type=h:width=120:g=4,lowpass=f=3800"
  }
];

export function buildWhisperSamples() {
  mkdirSync(OUT_DIR, { recursive: true });
  console.log(`[whisper-samples] Building custom pitch-tuned audio samples in ${OUT_DIR}...`);

  for (const t of TUNINGS) {
    const srcFile = join(ENGINE_SAMPLE_DIR, `${t.baseId}.wav`);
    const dstFile = join(OUT_DIR, `${t.voiceId}_s0.9_ts8.wav`);

    if (!existsSync(srcFile)) {
      console.warn(`[whisper-samples] Base file missing: ${srcFile}. Skipping ${t.voiceId}.`);
      continue;
    }

    const cmd = `ffmpeg -y -i "${srcFile}" -af "${t.filter}" -c:a pcm_s16le "${dstFile}"`;
    console.log(`[whisper-samples] Processing ${t.voiceId} (base: ${t.baseId})...`);
    execSync(cmd, { stdio: "inherit" });
    console.log(`[whisper-samples] Done -> ${dstFile}`);
  }

  console.log("[whisper-samples] All whisper voice samples generated successfully.");
}

if (process.argv[1] && process.argv[1].endsWith("build-whisper-samples.mjs")) {
  buildWhisperSamples();
}
