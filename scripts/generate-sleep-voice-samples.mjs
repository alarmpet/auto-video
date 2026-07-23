#!/usr/bin/env node
/**
 * Sleep Classics Supertonic Voice Sample Batch Generator.
 *
 * Pre-generates 10-second sample WAV files for all 10 voice candidates (M1..M5, F1..F5)
 * using sleep audiobook preset (speed: 0.9, totalStep: 8, lang: ko).
 * Output path: data/sleep-classics/samples/<voiceId>_s0.9_ts8.wav
 */

import { mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { VOICE_WHITELIST, SAMPLE_TEXT_KO, resolveSamplePath } from "./lib/yadam/voice-samples.mjs";
import { preflightSupertonicHttp, runAsyncTtsJob } from "./lib/providers/supertonic-http.mjs";

export async function generateSleepVoiceSamples({ workspaceRoot = process.cwd(), baseUrl = "http://127.0.0.1:8000" } = {}) {
  console.log(`[voice-samples] Checking Supertonic HTTP server at ${baseUrl}...`);
  try {
    await preflightSupertonicHttp({ baseUrl });
    console.log(`[voice-samples] Supertonic server is ONLINE at ${baseUrl}.`);
  } catch (err) {
    console.warn(`[voice-samples] Supertonic server unreachable (${err.message}). Skipping batch generation.`);
    return { ok: false, error: err.message };
  }

  const generated = [];
  for (const voiceId of VOICE_WHITELIST) {
    const outPath = resolveSamplePath({ workspaceRoot, voiceId });
    mkdirSync(dirname(outPath), { recursive: true });

    console.log(`[voice-samples] Generating sample for ${voiceId}...`);
    try {
      const request = {
        text: SAMPLE_TEXT_KO,
        model: "supertonic-3",
        voice: voiceId,
        language: "ko",
        speed: 0.9,
        totalStep: 8,
        silenceSeconds: 0.2
      };

      const res = await runAsyncTtsJob({
        baseUrl,
        request,
        onAccepted: async () => {},
        onAmbiguous: async () => {}
      });

      generated.push({ voiceId, outPath, res });
      console.log(`[voice-samples] Done ${voiceId} -> ${outPath}`);
    } catch (err) {
      console.error(`[voice-samples] Failed ${voiceId}: ${err.message}`);
    }
  }

  return { ok: true, count: generated.length, generated };
}

if (process.argv[1] && process.argv[1].endsWith("generate-sleep-voice-samples.mjs")) {
  generateSleepVoiceSamples().catch(err => {
    console.error("[voice-samples] Fatal error:", err);
    process.exit(1);
  });
}
