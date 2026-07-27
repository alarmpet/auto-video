import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function detectCapCutTools() {
  const tools = { capcutCli: false, pyCapCut: false };
  try {
    execFileSync("npx.cmd", ["-y", "capcut-cli", "--help"], { stdio: "ignore", timeout: 20000 });
    tools.capcutCli = true;
  } catch {
    try {
      execFileSync("npx", ["-y", "capcut-cli", "--help"], { stdio: "ignore", timeout: 20000 });
      tools.capcutCli = true;
    } catch {}
  }
  try {
    execFileSync("python", ["-c", "import pycapcut; print('ok')"], { stdio: "ignore", timeout: 10000 });
    tools.pyCapCut = true;
  } catch {
    try {
      execFileSync("py", ["-c", "import pycapcut; print('ok')"], { stdio: "ignore", timeout: 10000 });
      tools.pyCapCut = true;
    } catch {}
  }
  return tools;
}

/**
 * Legacy QA helper only — requires segment MP4 paths from ffmpeg-legacy delivery.
 * Native CapCut drafts use scripts/lib/capcut/* (not this module).
 * @param {{ exportDir: string, outputDir: string, deliveryMode?: string }} args
 */
export function buildCapCutQaManifest({ exportDir, outputDir, deliveryMode }) {
  const mode = (deliveryMode || process.env.YADAM_DELIVERY_MODE || "ffmpeg-legacy").toLowerCase();
  if (mode === "capcut-editable" || mode === "capcut") {
    throw Object.assign(
      new Error(
        "capcut-draft-adapter is ffmpeg-legacy only; use scripts/lib/capcut/* for native drafts"
      ),
      { code: "capcut_qa_adapter_legacy_only" }
    );
  }

  const segmentManifest = JSON.parse(readFileSync(join(exportDir, "segment-manifest.json"), "utf8"));
  if (segmentManifest.deliveryMode === "capcut-editable") {
    throw Object.assign(
      new Error("segment-manifest is capcut-editable; refuse QA-only adapter"),
      { code: "capcut_qa_adapter_legacy_only" }
    );
  }
  const finalSrtPath = join(exportDir, "final", "final-full.srt");
  const segments = (segmentManifest.segments || []).map((segment) => ({
    id: segment.id || segment.segmentId,
    finalPath: segment.finalPath || join(segment.dir, "manual-assembly", "final.mp4"),
    srtPath: join(segment.dir, "manual-assembly", "subtitles.srt"),
    timelinePath: join(segment.dir, "visual-timeline.json"),
    durationSeconds: segment.durationSeconds ?? segment.finalDurationSeconds,
  }));
  mkdirSync(outputDir, { recursive: true });
  const manifest = {
    format: "auto-video-capcut-qa-manifest-only-v1",
    sourceExportDir: exportDir,
    finalSrtPath: existsSync(finalSrtPath) ? finalSrtPath : null,
    segments,
    notes: [
      "This package does not create draft_content.json.",
      "Import MP4/SRT files into CapCut manually for QA.",
      "FFmpeg output remains the canonical automated render for deliveryMode=ffmpeg-legacy.",
      "Native CapCut drafts: scripts/lib/capcut/* (not this adapter).",
    ],
  };
  const manifestPath = join(outputDir, "capcut-draft-manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  writeFileSync(join(outputDir, "README-capcut-import.md"), buildImportGuide(manifest), "utf8");
  return { manifestPath, manifest };
}

function buildImportGuide(manifest) {
  return [
    "# CapCut Manual QA Import",
    "",
    "This is a manifest-only QA package, not a native CapCut draft_content.json.",
    "",
    "1. Open CapCut desktop.",
    "2. Create a 16:9 project.",
    "3. Import segment MP4 files in order.",
    "4. Import final-full.srt when available, or each segment subtitles.srt.",
    "5. Check repeated narration, pacing changes, and long still-image stretches.",
    "",
    "## Segments",
    ...manifest.segments.map((segment) => `- ${segment.id}: ${segment.finalPath}`),
    "",
  ].join("\n");
}
