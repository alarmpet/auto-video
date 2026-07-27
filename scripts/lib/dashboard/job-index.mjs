/**
 * Scan exports/ for YADAM jobs and summarize pipeline + CapCut state.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, basename } from "node:path";
import { resolveDraftsDir, findCapCutExe, preflightCapcutRuntime } from "../capcut/runtime.mjs";
import { loadHostConfig } from "../pipeline/profile-registry.mjs";

function safeReadJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function isJobDir(dir) {
  return (
    existsSync(join(dir, "pipeline-state.json")) ||
    existsSync(join(dir, "request.json")) ||
    existsSync(join(dir, "artifact-manifest.json"))
  );
}

/**
 * @param {string} exportsRoot
 * @returns {string[]} absolute job dirs, newest first
 */
export function listJobDirs(exportsRoot) {
  if (!existsSync(exportsRoot)) return [];
  const entries = readdirSync(exportsRoot, { withFileTypes: true });
  const jobs = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const name = ent.name;
    if (name.startsWith(".") || name.startsWith("__") || name === "target-grounded") continue;
    const abs = join(exportsRoot, name);
    if (!isJobDir(abs)) continue;
    let mtime = 0;
    try {
      mtime = statSync(join(abs, "pipeline-state.json")).mtimeMs;
    } catch {
      try {
        mtime = statSync(abs).mtimeMs;
      } catch {
        mtime = 0;
      }
    }
    jobs.push({ abs, name, mtime });
  }
  jobs.sort((a, b) => b.mtime - a.mtime);
  return jobs.map(j => j.abs);
}

/**
 * @param {string} jobDir
 */
export function summarizeJob(jobDir) {
  const jobId = basename(jobDir);
  const state = safeReadJson(join(jobDir, "pipeline-state.json"));
  const request = safeReadJson(join(jobDir, "request.json"));
  const delivery = safeReadJson(join(jobDir, "delivery-mode.json"));
  const handoff = safeReadJson(join(jobDir, "capcut-handoff", "handoff-manifest.json"));
  const promote = safeReadJson(join(jobDir, "capcut-handoff", "reports", "draft-promote.json"));
  const segmentManifest = safeReadJson(join(jobDir, "segment-manifest.json"));
  const finalQa = safeReadJson(join(jobDir, "final", "final-qa-report.json"));

  const history = Array.isArray(state?.history) ? state.history : [];
  const last = history.length ? history[history.length - 1] : null;

  const editPlanPath = join(jobDir, "capcut-handoff", "edit-plan.json");
  const hasCapcutHandoff = existsSync(editPlanPath);
  const draftName = promote?.draftName || handoff?.draftName || null;
  const finalDraftDir = promote?.finalDraftDir || null;
  const draftExists = finalDraftDir ? existsSync(finalDraftDir) : false;

  const artifactRoles = [];
  const manifest = safeReadJson(join(jobDir, "artifact-manifest.json"));
  if (manifest?.artifacts) {
    for (const a of manifest.artifacts) {
      if (a.gateStatus === "pass") artifactRoles.push(a.logicalRole);
    }
  }

  return {
    jobId,
    jobDir: resolve(jobDir),
    status: state?.status || "unknown",
    lastStage: last?.stage || null,
    lastTo: last?.to || null,
    lastAt: last?.at || null,
    historyCount: history.length,
    profileId: request?.profileId || null,
    targetMinutes: request?.targetMinutes ?? request?.minutes ?? null,
    source: request?.source?.value || request?.source || null,
    deliveryMode:
      delivery?.deliveryMode ||
      segmentManifest?.deliveryMode ||
      request?.options?.deliveryMode ||
      null,
    isSmokeJob: Boolean(
      jobId.startsWith("job-capcut-smoke") ||
      jobId.startsWith("job-full-mock") ||
      request?.source === "capcut smoke" ||
      (typeof request?.source === "object" && request?.source?.value === "capcut smoke")
    ),
    capcut: {
      hasHandoff: hasCapcutHandoff,
      draftName,
      finalDraftDir,
      draftExists,
      durationSeconds: handoff?.durationSeconds ?? finalQa?.measuredDurationSeconds ?? null,
      clipCount: handoff?.clipCount ?? null
    },
    final: {
      hasFinalMp4: existsSync(join(jobDir, "final", "final-full.mp4")),
      hasQa: existsSync(join(jobDir, "final", "final-qa-report.json")),
      hasThumbnail: existsSync(join(jobDir, "final", "thumbnail.png")),
      hasUploadSrt: existsSync(join(jobDir, "final", "upload-subtitles", "final-full.upload.srt"))
    },
    gates: {
      hasApproval1: artifactRoles.includes("yadam.approval.1"),
      hasApproval2: artifactRoles.includes("yadam.approval.2"),
      hasSegmentManifest: artifactRoles.includes("yadam.segment.manifest") || existsSync(join(jobDir, "segment-manifest.json")),
      hasImages: artifactRoles.includes("yadam.image.asset-manifest")
    },
    mtimeMs: (() => {
      try {
        return statSync(join(jobDir, "pipeline-state.json")).mtimeMs;
      } catch {
        return 0;
      }
    })()
  };
}

export function getJobDetail(jobDir) {
  const summary = summarizeJob(jobDir);
  const state = safeReadJson(join(jobDir, "pipeline-state.json"));
  const request = safeReadJson(join(jobDir, "request.json"));
  const history = Array.isArray(state?.history) ? state.history.slice(-30) : [];
  const files = {
    editPlan: existsSync(join(jobDir, "capcut-handoff/edit-plan.json")),
    captions: existsSync(join(jobDir, "capcut-handoff/captions.srt")),
    handoffManifest: existsSync(join(jobDir, "capcut-handoff/handoff-manifest.json")),
    segmentManifest: existsSync(join(jobDir, "segment-manifest.json")),
    deliveryMode: existsSync(join(jobDir, "delivery-mode.json")),
    draftBuild: existsSync(join(jobDir, "capcut-handoff/reports/draft-build.json")),
    draftPromote: existsSync(join(jobDir, "capcut-handoff/reports/draft-promote.json"))
  };
  // Approval artifact-set hashes from current pointers / bundles when present
  const approval1 = safeReadJson(join(jobDir, "approvals/current-approval-1.json"));
  const approval2 = safeReadJson(join(jobDir, "approvals/current-approval-2.json"));
  const conceptOptions = safeReadJson(join(jobDir, "planning/concept-options.json"));
  const thumbPlan = safeReadJson(join(jobDir, "planning/thumbnail-plan.json"))
    || safeReadJson(join(jobDir, "thumbnail/thumbnail-plan.json"));

  return {
    ...summary,
    request,
    recentHistory: history,
    files,
    promote: safeReadJson(join(jobDir, "capcut-handoff/reports/draft-promote.json")),
    validation: safeReadJson(join(jobDir, "capcut-handoff/reports/plan-validation.json")),
    approvals: {
      approval1,
      approval2,
      conceptOptionIds: Array.isArray(conceptOptions?.options)
        ? conceptOptions.options.map(o => o.candidateId || o.id || o.optionId).filter(Boolean)
        : [],
      thumbnailCopyIds: Array.isArray(thumbPlan?.options)
        ? thumbPlan.options.map(o => o.copyId || o.id).filter(Boolean)
        : [],
      approval1ArtifactSetHash:
        approval1?.approvedArtifactSetHash || approval1?.artifactSetHash || null,
      approval2ArtifactSetHash:
        approval2?.approvedArtifactSetHash || approval2?.artifactSetHash || null
    }
  };
}

export async function getDashboardBootstrap(workspaceRoot) {
  const hostConfig = await loadHostConfig(workspaceRoot).catch(() => ({}));
  const exportsRoot = hostConfig.exportsRoot || join(workspaceRoot, "exports");
  const jobDirs = listJobDirs(exportsRoot);
  const jobs = jobDirs.slice(0, 80).map(summarizeJob);
  const capcut = preflightCapcutRuntime(hostConfig, workspaceRoot);
  return {
    workspaceRoot: resolve(workspaceRoot),
    exportsRoot: resolve(exportsRoot),
    imageProvider: hostConfig.image?.provider || null,
    deliveryMode: hostConfig.delivery?.mode || null,
    comfyuiEnabled: hostConfig.image?.comfyuiEnabled ?? null,
    capcutRuntime: {
      ok: capcut.ok,
      skipped: capcut.skipped || false,
      python: capcut.details?.python || null,
      draftsDir: capcut.details?.draftsDir || resolveDraftsDir(hostConfig),
      capcutExe: capcut.details?.capcutExe || findCapCutExe()
    },
    jobCount: jobs.length,
    jobs
  };
}

export function resolveJobDirSafe(exportsRoot, jobId) {
  if (!jobId || typeof jobId !== "string") return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}$/.test(jobId)) return null;
  const root = resolve(exportsRoot);
  const abs = resolve(root, jobId);
  const rootNorm = root.replace(/[\\/]+$/, "").toLowerCase();
  const absNorm = abs.toLowerCase();
  if (absNorm !== rootNorm && !absNorm.startsWith(rootNorm + "\\") && !absNorm.startsWith(rootNorm + "/")) {
    return null;
  }
  if (!existsSync(abs) || !isJobDir(abs)) return null;
  return abs;
}
