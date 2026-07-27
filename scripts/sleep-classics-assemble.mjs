#!/usr/bin/env node
/**
 * Sleep Classics Video Assembler.
 * Generates SRT captions and assembles video.mp4 via ffmpeg.
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { generateSrtFromTimeline, escapeSrtPathForFfmpeg, buildAudioConcatPlan, buildImageTrackPlan, buildCapCutHandoff } from "./lib/yadam/sleep-assemble-utils.mjs";

/** Max tolerated difference between the rendered narration and the timeline it was planned from. */
const DRIFT_TOLERANCE_MS = 500;

function probeDurationMs(path) {
  const out = execSync(
    `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${path}"`,
    { encoding: "utf8" }
  );
  return Math.round(parseFloat(out.trim()) * 1000);
}

/** Reads the PCM layout of a reference scene WAV so generated silence concats bit-for-bit. */
function probeWavFormat(path) {
  const out = execSync(
    `ffprobe -v error -select_streams a:0 -show_entries stream=sample_rate,channels -of default=noprint_wrappers=1:nokey=1 "${path}"`,
    { encoding: "utf8" }
  );
  const [sampleRate, channels] = out.trim().split(/\s+/).map(Number);
  return { sampleRate: sampleRate || 44100, channels: channels || 1 };
}

/** Video geometry for the rendered image track. */
const VIDEO_WIDTH = 1920;
const VIDEO_HEIGHT = 1080;
const VIDEO_FPS = 25;
/** Soft dip between images. Sleep viewing wants a gentle change, not a hard cut. */
const IMAGE_FADE_SEC = 1.0;

/**
 * Renders one silent video per image slot and concatenates them into the picture track.
 *
 * Rendering per segment and concatenating with `-c copy` keeps the filter graph tiny —
 * a 50-image, two-hour book would otherwise need a 50-input filter_complex. Each image is
 * held still (no ken burns) with a slow fade in and out: lowest possible stimulus, which
 * is the point of the format, and far cheaper to encode than zoompan over hours.
 */
function renderImageTrack({ segments, workDir }) {
  mkdirSync(workDir, { recursive: true });
  const parts = [];

  segments.forEach((seg, i) => {
    const out = join(workDir, `seg-${String(i + 1).padStart(4, "0")}.mp4`);
    const dur = seg.durationSec;
    const fade = Math.min(IMAGE_FADE_SEC, dur / 4);
    const filters = [
      `scale=${VIDEO_WIDTH}:${VIDEO_HEIGHT}:force_original_aspect_ratio=increase`,
      `crop=${VIDEO_WIDTH}:${VIDEO_HEIGHT}`,
      `fade=t=in:st=0:d=${fade.toFixed(2)}`,
      `fade=t=out:st=${Math.max(0, dur - fade).toFixed(2)}:d=${fade.toFixed(2)}`,
      `setsar=1`
    ].join(",");

    execSync(
      `ffmpeg -y -v error -loop 1 -i "${seg.imagePath}" -t ${dur.toFixed(3)} -vf "${filters}" ` +
      `-c:v libx264 -tune stillimage -pix_fmt yuv420p -r ${VIDEO_FPS} "${out}"`,
      { stdio: "pipe" }
    );
    parts.push(out);
  });

  const listPath = join(workDir, "concat.txt");
  writeFileSync(listPath, parts.map(p => `file '${p.replace(/\\/g, "/")}'`).join("\n") + "\n", "utf8");
  const trackPath = join(workDir, "visual-track.mp4");
  execSync(`ffmpeg -y -v error -f concat -safe 0 -i "${listPath}" -c copy "${trackPath}"`, { stdio: "pipe" });
  return trackPath;
}

/**
 * Materialises one silence WAV per distinct gap length. The timeline reserves these gaps
 * and the captions are timed against them, so they have to exist as real audio — see
 * buildAudioConcatPlan.
 */
function renderSilenceFiles({ entries, gapsDir, format }) {
  mkdirSync(gapsDir, { recursive: true });
  const paths = new Map();
  for (const durationMs of new Set(entries.filter(e => e.kind === "silence").map(e => e.durationMs))) {
    const path = join(gapsDir, `gap-${durationMs}ms.wav`);
    if (!existsSync(path)) {
      execSync(
        `ffmpeg -y -f lavfi -i anullsrc=r=${format.sampleRate}:cl=${format.channels === 1 ? "mono" : "stereo"} ` +
        `-t ${(durationMs / 1000).toFixed(3)} -c:a pcm_s16le "${path}"`,
        { stdio: "pipe" }
      );
    }
    paths.set(durationMs, path);
  }
  return paths;
}

function parseArgs() {
  const args = process.argv.slice(2);
  let book = "gutenberg-1342";
  let minutes = 90;
  let part = 1;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--book" && args[i + 1]) book = args[++i];
    else if (args[i] === "--minutes" && args[i + 1]) minutes = parseInt(args[++i], 10);
    else if (args[i] === "--part" && args[i + 1]) part = parseInt(args[++i], 10);
  }

  return { book, minutes, part };
}

export function runSleepClassicsAssemble({ workspaceRoot = process.cwd(), book, minutes, part }) {
  const dirName = `sleep-classics-${book}-${minutes}min-part${part}`;
  const exportDir = join(workspaceRoot, "exports", dirName);
  const timelinePath = join(exportDir, "audio-timeline.json");

  if (!existsSync(timelinePath)) {
    throw new Error(`audio-timeline.json not found at ${timelinePath}. Run TTS synthesis first.`);
  }

  console.log(`[sc-assemble] Assembling video for ${dirName}...`);

  const rawTimeline = JSON.parse(readFileSync(timelinePath, "utf8"));
  const audioDir = join(exportDir, "audio");
  const hostConfigPath = join(workspaceRoot, "config/host.local.json");
  const hostConfig = existsSync(hostConfigPath)
    ? (() => { try { return JSON.parse(readFileSync(hostConfigPath, "utf8")); } catch { return {}; } })()
    : {};

  // 1. Plan the merged narration. The timeline's inter-scene gaps must be rendered as real
  //    silence, otherwise the audio ends up shorter than the timeline and the burned-in
  //    captions drift ahead of the narration.
  const plan = buildAudioConcatPlan(rawTimeline, { fileExists: existsSync });
  if (plan.entries.length === 0) {
    throw new Error(`no scene audio found for ${dirName}. Run TTS synthesis first.`);
  }
  if (plan.droppedSceneIds.length > 0) {
    console.warn(`[sc-assemble] ${plan.droppedSceneIds.length} scene(s) had no audio and were dropped: ${plan.droppedSceneIds.slice(0, 5).join(", ")}${plan.droppedSceneIds.length > 5 ? "…" : ""}`);
  }
  const timeline = plan.timeline;
  if (plan.retimed) {
    writeFileSync(timelinePath, JSON.stringify(timeline, null, 2) + "\n", "utf8");
    console.log(`[sc-assemble] audio-timeline.json retimed to match the scenes that actually exist.`);
  }

  // 2. Generate captions.srt from the same timeline the audio is built from.
  const srtContent = generateSrtFromTimeline(timeline);
  const srtPath = join(exportDir, "captions.srt");
  writeFileSync(srtPath, srtContent, "utf8");
  console.log(`[sc-assemble] Captions saved to ${srtPath}`);

  // 3. Prefer the per-chapter image track; fall back to a single ambient still.
  const imageManifest = (() => {
    const p = join(exportDir, "chapter-image-manifest.json");
    if (!existsSync(p)) return null;
    try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; }
  })();

  // Planned here (not at render time) so the CapCut handoff below can tell whether there
  // is a picture track to cut against.
  let imageTrackSegments = [];
  let imageTrackError = null;
  if (imageManifest) {
    if (imageManifest.qaOk === false) {
      imageTrackError = "챕터 이미지 QA 실패 상태";
    } else {
      const trackPlan = buildImageTrackPlan({ slots: imageManifest.slots, totalDurationMs: 0 });
      if (trackPlan.ok) imageTrackSegments = trackPlan.segments;
      else imageTrackError = trackPlan.error;
    }
  }

  const ambientDir = join(workspaceRoot, "data/sleep-classics/ambient");
  let bgImagePath = null;
  if (existsSync(ambientDir)) {
    try {
      const files = readdirSync(ambientDir).filter(f => /\.(png|jpg|jpeg|webp)$/i.test(f));
      if (files.length > 0) {
        bgImagePath = join(ambientDir, files[0]);
      }
    } catch {}
  }

  // 4. Concat scene WAVs with the timeline's gaps rendered as real silence.
  const concatListPath = join(audioDir, "concat.txt");
  const format = probeWavFormat(plan.entries.find(e => e.kind === "scene").path);
  const silencePaths = renderSilenceFiles({ entries: plan.entries, gapsDir: join(audioDir, ".gaps"), format });

  const concatLines = plan.entries.map(e => {
    const p = e.kind === "scene" ? e.path : silencePaths.get(e.durationMs);
    return `file '${p.replace(/\\/g, "/")}'`;
  });
  writeFileSync(concatListPath, concatLines.join("\n") + "\n", "utf8");

  const fullAudioWav = join(exportDir, "full_narration.wav");
  execSync(`ffmpeg -y -f concat -safe 0 -i "${concatListPath}" -c copy "${fullAudioWav}"`, { stdio: "pipe" });

  // Fail loudly rather than shipping a video whose captions are out of sync.
  const renderedMs = probeDurationMs(fullAudioWav);
  const driftMs = renderedMs - plan.expectedDurationMs;
  if (Math.abs(driftMs) > DRIFT_TOLERANCE_MS) {
    throw new Error(
      `narration/timeline drift ${(driftMs / 1000).toFixed(2)}s exceeds ${DRIFT_TOLERANCE_MS}ms ` +
      `(rendered ${(renderedMs / 1000).toFixed(2)}s vs timeline ${(plan.expectedDurationMs / 1000).toFixed(2)}s)`
    );
  }
  console.log(`[sc-assemble] 나레이션 병합 완료: ${(renderedMs / 60000).toFixed(2)}분 (자막 동기 오차 ${driftMs}ms)`);

  // 5. Build CapCut PC Draft Project
  const capcutDraftDir = join(exportDir, "capcut-draft");
  mkdirSync(capcutDraftDir, { recursive: true });

  // What this job can honestly offer CapCut. Never claim a draft that does not exist.
  const capcutDraftsDir = hostConfig?.delivery?.capcut?.draftsDir || null;
  const handoff = buildCapCutHandoff({
    narrationWavPath: fullAudioWav,
    narrationDurationSec: renderedMs / 1000,
    srtPath,
    videoSegments: imageTrackSegments,
    draftsDirExists: Boolean(capcutDraftsDir && existsSync(capcutDraftsDir))
  });

  writeFileSync(
    join(capcutDraftDir, "handoff.json"),
    JSON.stringify({
      format: "sleep-classics-capcut-handoff-v2",
      book, minutes, part,
      mode: handoff.mode,
      canBuildDraft: handoff.canBuildDraft,
      draftBuilt: handoff.draftBuilt,
      totalScenes: timeline.length,
      files: handoff.files,
      srtPath,
      fullAudioWav,
      ambientImagePath: bgImagePath,
      capcutDraftsDir,
      note: handoff.note
    }, null, 2) + "\n",
    "utf8"
  );
  console.log(`[sc-assemble] CapCut 핸드오프 [${handoff.mode}]: ${handoff.note}`);

  // 6. Assemble local video.mp4 via ffmpeg (Quick preview fallback), captions burned in
  const videoMp4Path = join(exportDir, "video.mp4");
  const escapedSrtPath = escapeSrtPathForFfmpeg(srtPath);
  // Margins keep the caption inside the title-safe area. libass measures these in script
  // coordinates (~384 wide), not video pixels, so the values look small: measured on a
  // 1920x1080 render, MarginV=20 leaves an 86px bottom margin. Captions are now short
  // enough (<=36 chars) that they never wrap, so the side margins are only a guard rail.
  const subtitleStyle = [
    "FontName=Malgun Gothic",
    "FontSize=22",
    "PrimaryColour=&HFFFFFF",
    "OutlineColour=&H000000",
    "BorderStyle=1",
    "Outline=1",
    "MarginL=32",
    "MarginR=32",
    "MarginV=20"
  ].join(",");
  const subtitleFilter = `subtitles='${escapedSrtPath}':force_style='${subtitleStyle}'`;

  let visualMode = "ambient-still";
  try {
    let videoTrackPath = null;

    // Per-chapter images: only used when the manifest passed the static-ambient
    // checklist and every planned slot has a real file. Anything less falls back to the
    // single still rather than shipping a video with black stretches.
    if (imageManifest) {
      const trackPlan = imageTrackSegments.length > 0
        ? buildImageTrackPlan({ slots: imageManifest.slots, totalDurationMs: plan.expectedDurationMs })
        : { ok: false, error: imageTrackError || "이미지 트랙 없음" };
      if (!trackPlan.ok) {
        console.warn(`[sc-assemble] 챕터 이미지 트랙 사용 불가 (${trackPlan.error}) — 단일 앰비언트 이미지로 대체합니다.`);
      } else {
        videoTrackPath = renderImageTrack({ segments: trackPlan.segments, workDir: join(exportDir, "video-segments") });
        visualMode = "chapter-images";
        console.log(`[sc-assemble] 챕터 이미지 트랙 렌더 완료: ${trackPlan.segments.length}장 · ${(trackPlan.totalDurationSec / 60).toFixed(1)}분`);
      }
    }

    let cmd = "";
    if (videoTrackPath) {
      cmd = `ffmpeg -y -i "${videoTrackPath}" -i "${fullAudioWav}" -vf "${subtitleFilter}" -c:v libx264 -c:a aac -b:a 192500 -pix_fmt yuv420p -shortest "${videoMp4Path}"`;
    } else if (bgImagePath && existsSync(bgImagePath)) {
      cmd = `ffmpeg -y -loop 1 -i "${bgImagePath}" -i "${fullAudioWav}" -vf "${subtitleFilter}" -c:v libx264 -tune stillimage -c:a aac -b:a 192500 -pix_fmt yuv420p -shortest "${videoMp4Path}"`;
    } else {
      visualMode = "solid-colour";
      cmd = `ffmpeg -y -f lavfi -i color=c=0x0a0a1a:s=1920x1080:r=25 -i "${fullAudioWav}" -vf "${subtitleFilter}" -c:v libx264 -c:a aac -b:a 192500 -pix_fmt yuv420p -shortest "${videoMp4Path}"`;
    }
    execSync(cmd, { stdio: "pipe" });
    console.log(`[sc-assemble] ffmpeg 미리보기 영상(자막 포함) 조립 완료 [${visualMode}]: ${videoMp4Path}`);
  } catch (err) {
    console.warn(`[sc-assemble] Video render fallback: ${err.message}`);
  }

  return { ok: true, exportDir, srtPath, capcutDraftDir, videoMp4Path, visualMode };
}

if (process.argv[1] && process.argv[1].endsWith("sleep-classics-assemble.mjs")) {
  const args = parseArgs();
  runSleepClassicsAssemble({
    workspaceRoot: process.cwd(),
    book: args.book,
    minutes: args.minutes,
    part: args.part
  });
}
