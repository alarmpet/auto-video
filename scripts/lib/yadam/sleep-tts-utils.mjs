/**
 * Sleep Classics TTS Utilities.
 * Deterministic scene splitting and audio timeline generation for sleep audiobooks.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export function splitScriptIntoTtsScenes(scriptJson) {
  if (!Array.isArray(scriptJson)) return [];
  const scenes = [];
  let sceneIndex = 1;

  for (const item of scriptJson) {
    const text = item.text || "";
    // Split on sentence boundaries (. ! ?) while keeping reasonable scene lengths
    const sentences = text
      .split(/(?<=[.!?])\s+/)
      .map(s => s.trim())
      .filter(Boolean);

    if (sentences.length === 0) continue;

    for (const sent of sentences) {
      const sceneId = `scene-${String(sceneIndex).padStart(4, "0")}`;
      scenes.push({
        sceneId,
        segmentId: item.segmentId || "chunk",
        chunkId: item.chunkId || "chunk",
        text: sent
      });
      sceneIndex++;
    }
  }

  return scenes;
}

export function generateAudioTimeline({ scenes, silenceSec = 0.6 }) {
  if (!Array.isArray(scenes)) return [];
  let currentMs = 0;
  const silenceMs = Math.round(silenceSec * 1000);

  return scenes.map((sc, idx) => {
    const durMs = Math.round((sc.durationSec || 3.0) * 1000);
    const startMs = currentMs;
    const endMs = startMs + durMs;
    currentMs = endMs + (idx < scenes.length - 1 ? silenceMs : 0);

    return {
      sceneId: sc.sceneId,
      segmentId: sc.segmentId,
      chunkId: sc.chunkId,
      text: sc.text,
      startMs,
      endMs,
      durationMs: durMs,
      wavPath: sc.wavPath || null
    };
  });
}
