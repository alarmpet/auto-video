/**
 * Sleep Classics Video Assembly Utilities.
 * Formats SRT captions and manages video rendering workflows.
 */

import { splitTextIntoCues } from "./subtitle-service.mjs";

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

function graphemeCount(text) {
  return Array.from(new Intl.Segmenter("ko", { granularity: "grapheme" }).segment(text)).length;
}

/**
 * Collapses a scene's text into one caption line's worth of whitespace.
 *
 * A blank line terminates a cue in SRT. Chapter headings in the adapted script carry a
 * trailing `\n\n`, which used to ride into the caption and truncate it — the text after
 * the blank line became an orphan block with no index or timestamp.
 */
function normalizeCueText(text) {
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\s*\n\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Derives readable caption cues from the audio timeline.
 *
 * Captions used to be one per TTS scene, but scene size is set by the synthesizer's
 * tensor limit (200 chars), not by what anyone can read — a single caption could run 200
 * characters across five full-width lines for 33 seconds. Cues are re-derived from the
 * text with `splitTextIntoCues` (the same 26-grapheme rule the yadam pipeline uses) and
 * given a share of their scene's span proportional to their length, so they tile the
 * scene exactly: no gaps, no overlap, nothing outside it.
 *
 * The speaker label goes on the first cue of a scene only — repeating it on every cue of
 * one line of dialogue reads as stuttering.
 */
export function buildCaptionCues(timeline) {
  const items = Array.isArray(timeline) ? timeline : [];
  const cues = [];

  for (const item of items) {
    const text = normalizeCueText(item.text);
    if (!text) continue;

    const startMs = item.startMs || 0;
    const endMs = item.endMs != null ? item.endMs : startMs + 3000;
    const spanMs = Math.max(0, endMs - startMs);

    const parts = splitTextIntoCues(text).map(s => s.trim()).filter(Boolean);
    if (parts.length === 0) continue;

    const speakerName = item.speakerNameKo;
    if (speakerName && speakerName !== "나레이션") {
      parts[0] = `[${speakerName}] ${parts[0]}`;
    }

    const weights = parts.map(p => Math.max(1, graphemeCount(p)));
    const totalWeight = weights.reduce((a, b) => a + b, 0);

    let cursor = startMs;
    parts.forEach((part, i) => {
      const isLast = i === parts.length - 1;
      const cueEnd = isLast ? endMs : cursor + Math.round((weights[i] / totalWeight) * spanMs);
      cues.push({
        sceneId: item.sceneId,
        startMs: cursor,
        endMs: Math.max(cursor, cueEnd),
        text: part
      });
      cursor = cueEnd;
    });
  }

  return cues;
}

export function generateSrtFromTimeline(timeline) {
  const cues = buildCaptionCues(timeline);
  if (cues.length === 0) return "";

  return cues
    .map((cue, i) => `${i + 1}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}\n${cue.text}`)
    .join("\n\n") + "\n";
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

/**
 * Turns a chapter-image manifest into the ordered video segments to render.
 *
 * Each slot becomes one segment held for exactly the stretch of narration it was planned
 * against, so the picture changes on the same clock the captions and audio use. The final
 * segment is stretched to the full narration length so the screen never goes black if the
 * audio runs a beat past the last slot.
 *
 * Returns `{ ok: false }` — never a partial track — when the manifest cannot cover the
 * video; the caller then falls back to the single ambient still.
 */
export function buildImageTrackPlan({ slots, totalDurationMs, minSegmentMs = 500 }) {
  const list = Array.isArray(slots) ? slots : [];
  if (list.length === 0) {
    return { ok: false, error: "이미지 슬롯이 없습니다." };
  }

  const missing = list.find(s => !s.imagePath);
  if (missing) {
    return { ok: false, error: `${missing.slotId} 슬롯에 이미지가 없습니다.` };
  }

  const ordered = [...list].sort((a, b) => (a.startMs || 0) - (b.startMs || 0));
  const usable = ordered.filter(s => (s.endMs || 0) - (s.startMs || 0) >= minSegmentMs);
  if (usable.length === 0) {
    return { ok: false, error: "길이가 있는 이미지 슬롯이 없습니다." };
  }

  const totalMs = Math.max(totalDurationMs || 0, usable[usable.length - 1].endMs || 0);
  const segments = usable.map((slot, i) => {
    const startMs = slot.startMs || 0;
    const endMs = i === usable.length - 1 ? totalMs : (usable[i + 1].startMs || slot.endMs);
    return {
      slotId: slot.slotId,
      imagePath: slot.imagePath,
      startMs,
      durationSec: Math.round(((endMs - startMs) / 1000) * 1000) / 1000
    };
  });

  return {
    ok: true,
    segments,
    totalDurationSec: Math.round((totalMs / 1000) * 1000) / 1000
  };
}

/**
 * Decides what CapCut handoff this job can honestly claim.
 *
 * Assembly used to write a small JSON into the export directory and tell the operator to
 * open it from CapCut's project list. A CapCut project is `draft_content.json` +
 * `draft_meta_info.json` inside CapCut's own drafts folder, so there was never anything
 * to open — the instruction sent people looking for a project that did not exist.
 *
 * A real draft needs a picture track to cut against and a CapCut install to write into.
 * Without both, this reports `manual-import` and says so plainly.
 */
export function buildCapCutHandoff({
  narrationWavPath,
  narrationDurationSec,
  srtPath,
  videoSegments = [],
  draftsDirExists = false
}) {
  const canBuildDraft = Boolean(draftsDirExists) && videoSegments.length > 0 && narrationDurationSec > 0;

  const files = {
    narration: narrationWavPath || null,
    captions: srtPath || null,
    segmentCount: videoSegments.length
  };

  // Nothing here builds a draft — assembly only writes this manifest. Saying a draft
  // "will appear in CapCut's project list" was the original defect and reporting
  // capability as if it were a result reintroduced it. `canBuildDraft` describes what the
  // pieces would allow; `draftBuilt` describes what actually happened.
  const readyNote = "CapCut 드래프트 자동 생성은 아직 연결되지 않았습니다. 아래 파일을 CapCut에서 직접 가져오세요 (나레이션 오디오 + 자막 SRT + video-segments/).";
  const blockedReason = !draftsDirExists
    ? "CapCut 드래프트 폴더를 찾을 수 없습니다"
    : "배경 이미지 트랙이 없어 편집할 영상 트랙을 만들 수 없습니다";

  return {
    mode: "manual-import",
    canBuildDraft,
    draftBuilt: false,
    files,
    note: canBuildDraft
      ? readyNote
      : `${blockedReason}. 아래 파일을 CapCut에서 수동으로 가져오세요 — 나레이션 오디오와 자막(SRT) 경로입니다.`
  };
}
