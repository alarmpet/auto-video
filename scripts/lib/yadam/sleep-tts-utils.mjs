/**
 * Sleep Classics TTS Utilities.
 * Deterministic scene splitting and audio timeline generation for sleep audiobooks.
 */

import { existsSync } from "node:fs";
import { createHash } from "node:crypto";

export const MAX_TTS_CHAR_LIMIT = 200;

/** Recursively splits text into chunks <= maxChars, preferring natural boundaries. */
function splitLongText(text, maxChars) {
  if (text.length <= maxChars) return [text];

  // 1) newline boundaries
  const lines = text.split(/\n+/).map(s => s.trim()).filter(Boolean);
  if (lines.length > 1) {
    return lines.flatMap(line => splitLongText(line, maxChars));
  }

  // 2) clause punctuation (comma, semicolon, colon, em-dash)
  const clauses = text.split(/(?<=[,;:—])\s*/).map(s => s.trim()).filter(Boolean);
  if (clauses.length > 1) {
    return clauses.flatMap(c => splitLongText(c, maxChars));
  }

  // 3) word-boundary greedy wrap (pack words up to maxChars instead of one word per chunk)
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    const chunks = [];
    let current = "";
    for (const w of words) {
      const candidate = current ? `${current} ${w}` : w;
      if (candidate.length > maxChars && current) {
        chunks.push(current);
        current = w;
      } else {
        current = candidate;
      }
    }
    if (current) chunks.push(current);
    return chunks.flatMap(c => (c.length > maxChars ? splitLongText(c, maxChars) : [c]));
  }

  // 4) last resort: no spaces/punctuation at all (e.g. long URL/token) — hard slice
  const out = [];
  for (let i = 0; i < text.length; i += maxChars) out.push(text.slice(i, i + maxChars));
  return out;
}

export function splitScriptIntoTtsScenes(scriptJson, maxChars = MAX_TTS_CHAR_LIMIT, speakerData = null) {
  if (!Array.isArray(scriptJson)) return [];
  const scenes = [];
  let sceneIndex = 1;

  const attributions = speakerData?.attributions || [];
  const characters = speakerData?.characters || [];
  const characterVoiceMap = speakerData?.characterVoiceMap || {};

  const getCharName = (charId) => {
    if (!charId || charId === "narrator") return "나레이션";
    const c = characters.find(x => x.characterId === charId);
    return c?.nameKo || charId;
  };

  /**
   * Attributions are consumed in document order, matched on the exact quote text.
   *
   * Searching the whole list for a substring match assigned every shared short line
   * ("네.", "그래.") to whichever character appeared first. The extractor numbers its
   * fragments in document order (d0001, d0002, …), so restoring that order — the model
   * returns them as an unordered JSON array — and walking a cursor gives each quote its
   * own attribution. A quote with no exact match ahead of the cursor stays with the
   * narrator rather than borrowing someone else's voice.
   */
  const orderedAttributions = attributions
    .filter(a => a && a.fullQuoteText)
    .map(a => ({ ...a, order: Number(String(a.id || "").replace(/\D/g, "")) || 0 }))
    .sort((a, b) => a.order - b.order);
  let attributionCursor = 0;

  const takeAttributionFor = (quoteText) => {
    for (let i = attributionCursor; i < orderedAttributions.length; i++) {
      if (orderedAttributions[i].fullQuoteText === quoteText) {
        attributionCursor = i + 1;
        return orderedAttributions[i];
      }
    }
    return null;
  };

  for (const item of scriptJson) {
    const text = item.text || "";
    if (!text.trim()) continue;

    // 1) Quotes first, sentences second. A quote is one utterance no matter how many
    //    sentences it contains, so splitting on sentence punctuation first used to tear
    //    multi-sentence dialogue apart and drop both halves back onto the narrator.
    const quoteRegex = /([“"「『][^“”"」』]+[”"」』])/g;
    const segments = text.split(quoteRegex).filter(Boolean);

    const atomicParts = [];
    for (const segment of segments) {
      const trimmedSegment = segment.trim();
      if (!trimmedSegment) continue;

      const isQuote = /^[“"「『][\s\S]+[”"」』]$/.test(trimmedSegment);
      // Narration is still broken at sentence boundaries so packing has something to work
      // with; a quote stays whole and is only split if it exceeds the char limit.
      const units = isQuote
        ? [trimmedSegment]
        : trimmedSegment.split(/(?<=[.!?…。！？])\s+/).map(s => s.trim()).filter(Boolean);

      for (const unit of units) {
        if (!unit.replace(/[“"「『”"」』\s]/g, "")) continue;

        let speaker = "narrator";
        if (isQuote && orderedAttributions.length > 0) {
          const attr = takeAttributionFor(trimmedSegment);
          if (attr && attr.characterId && attr.characterId !== "unknown") {
            speaker = attr.characterId;
          }
        }

        const voiceId = (speaker !== "narrator" && characterVoiceMap[speaker]) ? characterVoiceMap[speaker] : null;

        // Split oversized units if any exceeds maxChars
        const subChunks = splitLongText(unit, maxChars);
        subChunks.forEach((chunk, subIdx) => {
          const cleanChunk = chunk.trim();
          if (!cleanChunk || !cleanChunk.replace(/[“"「『”"」』\s]/g, "")) return;
          atomicParts.push({ text: cleanChunk, speaker, voiceId, isContinuation: subIdx > 0 });
        });
      }
    }

    // Pack consecutive atomic parts belonging to the same speaker up to maxChars
    let currentPack = null;

    for (const atomic of atomicParts) {
      if (!currentPack) {
        currentPack = { ...atomic };
      } else if (
        currentPack.speaker === atomic.speaker &&
        currentPack.voiceId === atomic.voiceId &&
        (currentPack.text.length + 1 + atomic.text.length) <= maxChars &&
        !atomic.isContinuation
      ) {
        currentPack.text += " " + atomic.text;
      } else {
        const sceneId = `scene-${String(sceneIndex).padStart(4, "0")}`;
        scenes.push({
          sceneId,
          segmentId: item.segmentId || "chunk",
          chunkId: item.chunkId || "chunk",
          text: currentPack.text,
          speaker: currentPack.speaker,
          speakerNameKo: getCharName(currentPack.speaker),
          voiceId: currentPack.voiceId,
          isContinuation: currentPack.isContinuation || false
        });
        sceneIndex++;
        currentPack = { ...atomic };
      }
    }

    if (currentPack) {
      const sceneId = `scene-${String(sceneIndex).padStart(4, "0")}`;
      scenes.push({
        sceneId,
        segmentId: item.segmentId || "chunk",
        chunkId: item.chunkId || "chunk",
        text: currentPack.text,
        speaker: currentPack.speaker,
        speakerNameKo: getCharName(currentPack.speaker),
        voiceId: currentPack.voiceId,
        isContinuation: currentPack.isContinuation || false
      });
      sceneIndex++;
    }
  }

  return scenes;
}

/**
 * Sleep-pacing gaps between scenes, in seconds.
 *
 * These are the *only* silences in the merged narration: the synthesizer is told to add
 * almost none of its own and each scene WAV is trimmed (see buildSilenceTrimFilter), so
 * what is planned here is exactly what the listener hears. Before trimming, Supertonic
 * padded every scene with ~0.55s of head and ~0.6s of tail silence, which stacked into
 * roughly 8 minutes of dead air across a 431-scene book and made the reading drag.
 *
 * A forced-split continuation is the middle of one sentence, so it gets a near-zero gap;
 * a real sentence boundary gets the slow, deliberate pause the format is built around.
 */
export const SENTENCE_SILENCE_SEC = 0.6;
export const CONTINUATION_SILENCE_SEC = 0.05;

/** dB floor treated as silence when trimming. The measured noise floor sits below -38 dB. */
export const SILENCE_TRIM_THRESHOLD_DB = -45;
/** Head/tail silence deliberately preserved so consonant onsets are never clipped. */
export const SILENCE_TRIM_KEEP_MS = 30;

/**
 * ffmpeg filter that strips leading and trailing silence from a synthesized scene.
 * `silenceremove` only trims the head, so the clip is reversed and run through a second
 * time to reach the tail, then reversed back.
 */
export function buildSilenceTrimFilter({
  thresholdDb = SILENCE_TRIM_THRESHOLD_DB,
  keepMs = SILENCE_TRIM_KEEP_MS
} = {}) {
  const keepSec = (keepMs / 1000).toFixed(3);
  const pass = `silenceremove=start_periods=1:start_duration=0:start_threshold=${thresholdDb}dB:start_silence=${keepSec}:detection=peak`;
  return `${pass},areverse,${pass},areverse`;
}

export function generateAudioTimeline({
  scenes,
  silenceSec = SENTENCE_SILENCE_SEC,
  continuationSilenceSec = CONTINUATION_SILENCE_SEC
}) {
  if (!Array.isArray(scenes)) return [];
  const validScenes = scenes.filter(s => s.wavPath !== null && (s.durationSec === undefined || s.durationSec > 0));
  let currentMs = 0;

  return validScenes.map((sc, idx) => {
    const durMs = Math.round((sc.durationSec || 3.0) * 1000);
    const startMs = currentMs;
    const endMs = startMs + durMs;
    const isLast = idx === validScenes.length - 1;
    const nextIsContinuation = !isLast && validScenes[idx + 1].isContinuation === true;
    const gapSec = nextIsContinuation ? continuationSilenceSec : silenceSec;
    currentMs = endMs + (isLast ? 0 : Math.round(gapSec * 1000));

    return {
      sceneId: sc.sceneId,
      segmentId: sc.segmentId,
      chunkId: sc.chunkId,
      text: sc.text,
      speaker: sc.speaker || "narrator",
      speakerNameKo: sc.speakerNameKo || "나레이션",
      voiceId: sc.voiceId || null,
      startMs,
      endMs,
      durationMs: durMs,
      wavPath: sc.wavPath || null
    };
  });
}

/** Matches the `scene-NNNN` clips this synthesizer owns, and only those. */
const SCENE_FILE_RE = /^(scene-\d{4})\.(wav|txt)$/;

/**
 * Identity of a synthesized clip: same key means the exact same audio would be produced.
 * Used to decide whether a WAV left on disk by an earlier run may be reused.
 */
export function sceneAudioKey({ text, voice, speed, totalStep }) {
  return createHash("sha256")
    .update(JSON.stringify([String(text), String(voice), Number(speed), Number(totalStep)]), "utf8")
    .digest("hex")
    .slice(0, 16);
}

/**
 * Splits scenes into "already on disk and still current" vs "must be synthesized".
 * A clip is only reused when its recorded key matches AND the WAV is actually there, so an
 * edited script or a half-finished run can never silently ship the previous take.
 */
export function planSceneReuse({ scenes, index = {}, wavExists = () => false, force = false }) {
  const reuse = [];
  const synthesize = [];
  for (const scene of scenes) {
    const entry = index[scene.sceneId];
    if (!force && entry && entry.key === scene.key && wavExists(scene.sceneId)) {
      reuse.push({ sceneId: scene.sceneId, durationSec: entry.durationSec });
    } else {
      synthesize.push(scene.sceneId);
    }
  }
  return { reuse, synthesize };
}

/**
 * Scene clips in the audio directory that the current script no longer references.
 * Re-runs used to just leave them there — one export had 2,513 WAVs backing 431 scenes.
 * Only `scene-NNNN.wav|txt` is ever swept; bookkeeping files are left alone.
 */
export function listStaleSceneFiles({ existingFiles, keepSceneIds }) {
  const keep = new Set(keepSceneIds);
  return existingFiles.filter(name => {
    const m = SCENE_FILE_RE.exec(name);
    return Boolean(m) && !keep.has(m[1]);
  });
}
