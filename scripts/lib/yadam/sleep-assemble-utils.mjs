/**
 * Sleep Classics Video Assembly Utilities.
 * Formats SRT captions and manages video rendering workflows.
 */

export function formatSrtTimestamp(ms) {
  const totalMs = Math.max(0, Math.floor(ms));
  const hrs = Math.floor(totalMs / 3600000);
  const mins = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const millis = totalMs % 1000;

  const hh = String(hrs).padStart(2, "0");
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  const mmm = String(millis).padStart(3, "0");

  return `${hh}:${mm}:${ss},${mmm}`;
}

export function generateSrtFromTimeline(timeline) {
  if (!Array.isArray(timeline)) return "";
  const blocks = [];

  for (let i = 0; i < timeline.length; i++) {
    const item = timeline[i];
    const index = i + 1;
    const startStr = formatSrtTimestamp(item.startMs || 0);
    const endStr = formatSrtTimestamp(item.endMs || (item.startMs + 3000));
    const rawText = (item.text || "").trim();
    // Multi-voice scenes get a speaker prefix so the caption shows who's talking;
    // the plain narrator track is left unprefixed to match the existing single-voice look.
    const speakerName = item.speakerNameKo;
    const text = speakerName && speakerName !== "나레이션" ? `[${speakerName}] ${rawText}` : rawText;

    blocks.push(`${index}\n${startStr} --> ${endStr}\n${text}`);
  }

  return blocks.join("\n\n") + "\n";
}

/**
 * Builds the ordered concat plan for the merged narration track.
 *
 * `audio-timeline.json` reserves a silence gap between consecutive scenes (0.6s at a
 * sentence boundary, 0.15s inside a forced-split sentence), and the burned-in captions
 * are timed against it. Splicing the scene WAVs edge-to-edge therefore renders audio
 * that is shorter than the timeline by the sum of every gap, and the captions run ahead
 * of the narration. This returns the gaps as explicit silence entries so the rendered
 * track is exactly `expectedDurationMs` long.
 *
 * Gaps are read back off the timeline itself (`next.startMs - current.endMs`) rather
 * than recomputed, so the plan stays faithful to whatever the synthesizer decided.
 * A scene whose WAV is missing is dropped along with the gap that followed it, and the
 * remaining scenes are retimed (`retimed: true`) so captions still line up.
 */
export function buildAudioConcatPlan(timeline, { fileExists = () => true } = {}) {
  const items = Array.isArray(timeline) ? timeline : [];
  const gapAfter = items.map((item, i) => {
    const next = items[i + 1];
    if (!next) return 0;
    return Math.max(0, (next.startMs || 0) - (item.endMs || 0));
  });

  const kept = [];
  const droppedSceneIds = [];
  items.forEach((item, i) => {
    if (item.wavPath && fileExists(item.wavPath)) kept.push({ item, index: i });
    else droppedSceneIds.push(item.sceneId);
  });

  const entries = [];
  const retimedTimeline = [];
  let cursorMs = 0;

  kept.forEach(({ item, index }, k) => {
    if (k > 0) {
      const gapMs = gapAfter[kept[k - 1].index];
      if (gapMs > 0) {
        entries.push({ kind: "silence", durationMs: gapMs });
        cursorMs += gapMs;
      }
    }
    const durationMs = Math.max(0, Math.round(item.durationMs || 0));
    entries.push({ kind: "scene", sceneId: item.sceneId, path: item.wavPath, durationMs });
    retimedTimeline.push({ ...item, startMs: cursorMs, endMs: cursorMs + durationMs });
    cursorMs += durationMs;
  });

  const retimed = retimedTimeline.some((t, i) => {
    const original = kept[i].item;
    return t.startMs !== original.startMs || t.endMs !== original.endMs;
  });

  return {
    entries,
    timeline: retimedTimeline,
    expectedDurationMs: cursorMs,
    droppedSceneIds,
    retimed: droppedSceneIds.length > 0 || retimed
  };
}

/** Escapes a filesystem path for use inside ffmpeg's `subtitles=` filter argument. */
export function escapeSrtPathForFfmpeg(srtPath) {
  return String(srtPath).replace(/\\/g, "/").replace(/:/g, "\\:");
}
