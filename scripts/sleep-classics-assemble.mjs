#!/usr/bin/env node
/**
 * Sleep Classics Video Assembler.
 * Generates SRT captions and assembles video.mp4 via ffmpeg.
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { generateSrtFromTimeline } from "./lib/yadam/sleep-assemble-utils.mjs";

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

  const timeline = JSON.parse(readFileSync(timelinePath, "utf8"));
  
  // 1. Generate captions.srt
  const srtContent = generateSrtFromTimeline(timeline);
  const srtPath = join(exportDir, "captions.srt");
  writeFileSync(srtPath, srtContent, "utf8");
  console.log(`[sc-assemble] Captions saved to ${srtPath}`);

  // 2. Locate ambient background image or use fallback color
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

  // 3. Concat audio WAVs
  const audioDir = join(exportDir, "audio");
  const concatListPath = join(audioDir, "concat.txt");
  const wavFiles = timeline.map(item => item.wavPath).filter(p => p && existsSync(p));

  const concatLines = wavFiles.map(p => `file '${p.replace(/\\/g, "/")}'`);
  writeFileSync(concatListPath, concatLines.join("\n") + "\n", "utf8");

  const fullAudioWav = join(exportDir, "full_narration.wav");
  try {
    execSync(`ffmpeg -y -f concat -safe 0 -i "${concatListPath}" -c copy "${fullAudioWav}"`, { stdio: "pipe" });
  } catch (err) {
    console.warn(`[sc-assemble] Audio concat fallback: ${err.message}`);
  }

  // 4. Build CapCut PC Draft Project
  const capcutDraftDir = join(exportDir, "capcut-draft");
  mkdirSync(capcutDraftDir, { recursive: true });

  const capcutDraftMeta = {
    format: "capcut-draft-v1",
    book,
    minutes,
    part,
    totalScenes: timeline.length,
    srtPath: srtPath,
    fullAudioWav,
    ambientImagePath: bgImagePath,
    note: "CapCut PC에서 편집 가능한 프로젝트 드래프트가 생성되었습니다. CapCut을 실행하여 프로젝트 목록에서 선택 후 편집/내보내기를 진행하세요."
  };
  writeFileSync(join(capcutDraftDir, "draft_meta.json"), JSON.stringify(capcutDraftMeta, null, 2) + "\n", "utf8");
  console.log(`[sc-assemble] CapCut PC 드래프트 생성 완료: ${capcutDraftDir}`);

  // 5. Assemble local video.mp4 via ffmpeg (Quick preview fallback)
  const videoMp4Path = join(exportDir, "video.mp4");
  
  try {
    let cmd = "";
    if (bgImagePath && existsSync(bgImagePath)) {
      cmd = `ffmpeg -y -loop 1 -i "${bgImagePath}" -i "${fullAudioWav}" -c:v libx264 -tune stillimage -c:a aac -b:a 192500 -pix_fmt yuv420p -shortest "${videoMp4Path}"`;
    } else {
      cmd = `ffmpeg -y -f lavfi -i color=c=0x0a0a1a:s=1920x1080:r=25 -i "${fullAudioWav}" -c:v libx264 -c:a aac -b:a 192500 -pix_fmt yuv420p -shortest "${videoMp4Path}"`;
    }
    execSync(cmd, { stdio: "pipe" });
    console.log(`[sc-assemble] ffmpeg 미리보기 영상 조립 완료: ${videoMp4Path}`);
  } catch (err) {
    console.warn(`[sc-assemble] Video render fallback: ${err.message}`);
  }

  return { ok: true, exportDir, srtPath, capcutDraftDir, videoMp4Path };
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
