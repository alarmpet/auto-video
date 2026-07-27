// scripts/lib/yadam/script-service.mjs
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { loadJob } from "../pipeline/job-store.mjs";
import { registerArtifact } from "../pipeline/artifact-store.mjs";
import { transitionJob } from "../pipeline/state-machine.mjs";
import { hashCanonical, sha256Bytes } from "../pipeline/canonical-json.mjs";
import { appendCompletedStoryFingerprint } from "./history-store.mjs";
import { loadHostConfig, loadProfile } from "../pipeline/profile-registry.mjs";
import { writeCanonicalJson } from "../pipeline/atomic-store.mjs";
import { calculateByteSpans, renderFinalText } from "./canonical-script.mjs";
import { performSceneChecks } from "./script-validators.mjs";
import { buildScenePlan } from "./scene-planning-service.mjs";
import { repairSceneWarnings } from "./bounded-repair.mjs";

export { generateConceptOptions, selectConcept } from "./concept-service.mjs";
export { buildApprovalOneBundle, approveConcept, buildApprovalTwoBundle, approveProduction } from "./approval-service.mjs";
export { buildStoryBible } from "./story-bible-service.mjs";
export { buildScriptPlan } from "./script-planner.mjs";
export { buildEpisodeOutline } from "./episode-outline-service.mjs";
export {
  draftNextSegment,
  draftAllEpisodesPass2,
  draftNextSegmentSequential,
  renumberGlobalSceneIds,
  redraftEpisodesPass2,
  invalidateSegmentsForRedraft
} from "./segment-drafter.mjs";
export { generateThumbnailPlan, selectThumbnailCopy } from "./thumbnail-service.mjs";
export { requestDurationRepair, rebuildApproval2AfterDurationRepair } from "./duration-repair.mjs";
export { updateCoverageSection } from "./coverage-service.mjs";

async function loadRepairInvariants(jobDir, context) {
  const storyBibleRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.story.bible");
  if (!storyBibleRecord) return { names: [], facts: [] };
  try {
    const storyBible = JSON.parse(await readFile(join(jobDir, storyBibleRecord.path), "utf8"));
    const names = (storyBible.characters || []).map(c => c.name).filter(Boolean);
    return { names, facts: [] };
  } catch {
    return { names: [], facts: [] };
  }
}

/**
 * Repairs each scene's warning-severity violations before the assembled
 * script is written or registered. One validated local attempt per target
 * sentence; rejected or unavailable repairs leave the scene's original text
 * untouched (script-quality checks re-run on the final scenes decide the
 * registered gateStatus).
 */
async function repairScenesBeforeRegistration({ jobDir, jobId, workspaceRoot, hostConfig, scenes, profile, context }) {
  const initialCheck = performSceneChecks(
    scenes.map(s => ({ segmentId: s.segmentId, sceneId: s.sceneId, sourceText: s.sourceText })),
    profile.scriptQa
  );
  const bySceneId = new Map();
  for (const violation of initialCheck.violations) {
    if (violation.sceneId == null || violation.sentenceIndex == null) continue;
    if (!bySceneId.has(violation.sceneId)) bySceneId.set(violation.sceneId, []);
    bySceneId.get(violation.sceneId).push(violation);
  }
  if (bySceneId.size === 0) return scenes;

  const invariants = await loadRepairInvariants(jobDir, context);
  const repaired = [];
  for (const scene of scenes) {
    const sceneViolations = bySceneId.get(scene.sceneId);
    if (!sceneViolations) {
      repaired.push(scene);
      continue;
    }
    const { sourceText } = await repairSceneWarnings({
      jobDir, jobId, workspaceRoot, hostConfig,
      scene: { sceneId: scene.sceneId, sourceText: scene.sourceText },
      violations: sceneViolations,
      invariants,
      scriptQa: profile.scriptQa
    });
    if (sourceText === scene.sourceText) {
      repaired.push(scene);
      continue;
    }
    const ttsNormalizedText = sourceText.replace(/\s+/gu, " ").trim();
    repaired.push({
      ...scene,
      sourceText,
      sourceHash: sha256Bytes(Buffer.from(sourceText, "utf8")),
      ttsNormalizedText,
      ttsNormalizedHash: sha256Bytes(Buffer.from(ttsNormalizedText, "utf8"))
    });
  }
  return repaired;
}

export async function finalizeScriptPackage({ jobDir }) {
  const context = await loadJob(jobDir);
  const profile = await loadProfile(context.request.profileId, context.workspaceRoot || ".");

  // Load script plan
  const planRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.script.plan");
  if (!planRecord) throw new Error("Script plan is missing");
  const plan = JSON.parse(await readFile(join(jobDir, planRecord.path), "utf8"));

  // Collect all scenes from segments — prefer payload.scenes[] (SSOT); fallback \n\n split
  const segmentHashes = {};
  const tempScenes = [];
  let usedScenesArray = false;
  let usedTextSplit = false;

  for (const seg of plan.segments) {
    const segFilename = `script/chapters/segment-${seg.segmentId.slice(-2)}.json`;
    const segPath = join(jobDir, segFilename);
    const segData = JSON.parse(await readFile(segPath, "utf8"));

    const segmentRecord = context.manifest.artifacts.find(a => a.path === segFilename);
    if (segmentRecord) {
      segmentHashes[seg.segmentId] = segmentRecord.sha256;
    }

    if (Array.isArray(segData.scenes) && segData.scenes.length > 0) {
      usedScenesArray = true;
      for (const sc of segData.scenes) {
        const text = (sc.text || "").trim();
        if (!text) continue;
        tempScenes.push({
          segmentId: seg.segmentId,
          text,
          sceneRole: sc.sceneRole || null,
          delivery: sc.delivery || null,
          preferredSceneId: sc.sceneId || null,
          location: sc.location || sc.setting || null,
          characterIds: sc.characterIds || sc.castOnFrame || null
        });
      }
    } else {
      usedTextSplit = true;
      const paragraphs = String(segData.text || "")
        .split("\n\n")
        .map(p => p.trim())
        .filter(Boolean);
      paragraphs.forEach(pText => {
        tempScenes.push({
          segmentId: seg.segmentId,
          text: pText,
          sceneRole: null,
          delivery: null,
          preferredSceneId: null,
          location: null,
          characterIds: null
        });
      });
    }
  }

  const sceneSource =
    usedScenesArray && !usedTextSplit
      ? "scenes-array"
      : usedTextSplit && !usedScenesArray
        ? "text-split"
        : "mixed";

  const totalScenesCount = tempScenes.length;
  const scenes = tempScenes.map((ts, idx) => {
    const ordinal = idx + 1;
    // Prefer existing global scene id when valid; else renumber
    const sceneId =
      ts.preferredSceneId && /^scene-\d{4}$/.test(ts.preferredSceneId)
        ? ts.preferredSceneId
        : `scene-${String(ordinal).padStart(4, "0")}`;
    const sourceText = ts.text.normalize("NFC");
    const sourceHash = sha256Bytes(Buffer.from(sourceText, "utf8"));
    const ttsNormalizedText = sourceText.replace(/\s+/gu, " ").trim();
    const ttsNormalizedHash = sha256Bytes(Buffer.from(ttsNormalizedText, "utf8"));

    const continuousNext =
      ts.delivery?.continuousNext != null
        ? Boolean(ts.delivery.continuousNext)
        : ordinal < totalScenesCount;
    const silenceSeconds = continuousNext
      ? profile.tts.continuousSilenceSeconds || 0.04
      : profile.tts.silenceSeconds || 0.38;

    const ttsOptions = {
      model: profile.tts.model,
      voice: profile.tts.voice,
      language: profile.tts.language,
      speed: profile.tts.speed || 1.04,
      totalStep: profile.tts.totalStep,
      silenceSeconds,
      readSlow: false,
      continuousNext
    };
    const ttsOptionsHash = hashCanonical(ttsOptions);

    return {
      sceneId,
      segmentId: ts.segmentId,
      ordinal,
      sourceText,
      sourceHash,
      ttsNormalizedText,
      ttsNormalizedHash,
      ttsOptionsHash,
      sceneRole: ts.sceneRole || undefined,
      location: ts.location || undefined,
      characterIds: ts.characterIds || undefined
    };
  });

  const hostConfig = await loadHostConfig(context.workspaceRoot || ".");
  const repairedScenes = await repairScenesBeforeRegistration({
    jobDir, jobId: context.request.jobId, workspaceRoot: context.workspaceRoot || ".",
    hostConfig, scenes, profile, context
  });

  // Write script-scenes.json
  const scriptScenesPayload = {
    schemaVersion: "1.0.0",
    jobId: context.request.jobId,
    sceneSource,
    scenes: repairedScenes
  };
  const scriptScenesPath = join(jobDir, "script/script-scenes.json");
  const ssWrite = await writeCanonicalJson(scriptScenesPath, scriptScenesPayload);

  // Write final.txt
  const finalTextContent = renderFinalText(repairedScenes.map(s => ({ ...s, text: s.sourceText })));
  const finalTextPath = join(jobDir, "script/final.txt");
  await writeFile(finalTextPath, finalTextContent, "utf8");
  const ftHash = sha256Bytes(Buffer.from(finalTextContent, "utf8"));

  // Build QA report (re-checked against the repaired scenes actually being registered)
  const checksResult = performSceneChecks(repairedScenes, profile.scriptQa);
  const qaReportPayload = {
    schemaVersion: "1.1.0",
    jobId: context.request.jobId,
    stageId: "yadam.script.qa.v1",
    inputHash: ssWrite.sha256,
    gateStatus: checksResult.gateStatus,
    checks: checksResult.checks
  };
  const qaReportPath = join(jobDir, "script/qa-report.json");
  const qaWrite = await writeCanonicalJson(qaReportPath, qaReportPayload);

  // Build initial coverage-report.json
  const initialCoverage = {
    schemaVersion: "1.0.0",
    jobId: context.request.jobId,
    sections: {
      script: checksResult.gateStatus === "pass" ? "pass" : "warning",
      audio: "pending",
      subtitle: "pending",
      visual: "pending"
    },
    audioSection: null,
    subtitleSection: null,
    visualSection: null
  };
  const coverageReportPath = join(jobDir, "script/coverage-report.json");
  const covWrite = await writeCanonicalJson(coverageReportPath, initialCoverage);

  // Register script-scenes artifact
  await registerArtifact(jobDir, {
    artifactId: "yadam-script-scenes",
    logicalRole: "yadam.script.scenes",
    path: "script/script-scenes.json",
    sha256: ssWrite.sha256,
    schemaVersion: "1.0.0",
    producerStage: "finalization",
    gateStatus: "pass",
    dependencyHashes: {
      ...segmentHashes,
      "scriptPlan": planRecord.sha256
    }
  });

  // Register final-text artifact
  await registerArtifact(jobDir, {
    artifactId: "yadam-final-text",
    logicalRole: "yadam.script.final_text",
    path: "script/final.txt",
    sha256: ftHash,
    schemaVersion: "1.0.0",
    producerStage: "finalization",
    gateStatus: "pass",
    dependencyHashes: {
      "scriptScenes": ssWrite.sha256
    }
  });

  // Register qa-report artifact
  await registerArtifact(jobDir, {
    artifactId: "yadam-qa-report",
    logicalRole: "yadam.script.qa",
    path: "script/qa-report.json",
    sha256: qaWrite.sha256,
    schemaVersion: "1.1.0",
    producerStage: "finalization",
    gateStatus: checksResult.gateStatus,
    dependencyHashes: {
      "scriptScenes": ssWrite.sha256
    }
  });

  // Register coverage-report artifact
  await registerArtifact(jobDir, {
    artifactId: "yadam-coverage-report",
    logicalRole: "yadam.coverage.script",
    path: "script/coverage-report.json",
    sha256: covWrite.sha256,
    schemaVersion: "1.0.0",
    producerStage: "finalization",
    gateStatus: "pass",
    dependencyHashes: {
      "qaReport": qaWrite.sha256
    }
  });

  // Execute buildScenePlan to produce planning/scene-plan.json
  const scenePlanRes = await buildScenePlan({ jobDir });

  // Transition Job
  await transitionJob(jobDir, {
    stage: "SCRIPT_PACKAGE_READY",
    to: "running",
    inputHash: ssWrite.sha256,
    outputHash: qaWrite.sha256,
    artifactPaths: [
      "script/script-scenes.json",
      "script/final.txt",
      "script/qa-report.json",
      "script/coverage-report.json",
      "planning/scene-plan.json"
    ]
  });

  return {
    status: "ready",
    scriptScenes: { artifactId: "yadam-script-scenes", relativePath: "script/script-scenes.json", sha256: ssWrite.sha256 },
    finalText: { artifactId: "yadam-final-text", relativePath: "script/final.txt", sha256: ftHash },
    qaReport: { artifactId: "yadam-qa-report", relativePath: "script/qa-report.json", sha256: qaWrite.sha256 },
    coverageReport: { artifactId: "yadam-coverage-report", relativePath: "script/coverage-report.json", sha256: covWrite.sha256 },
    scenePlan: { artifactId: "yadam-scene-plan", relativePath: "planning/scene-plan.json", sha256: scenePlanRes.sha256 }
  };
}

export async function getApprovedTtsInput(jobDir) {
  const pointerPath = join(jobDir, "approvals/current-approval-2.json");
  let pointer;
  try {
    pointer = JSON.parse(await readFile(pointerPath, "utf8"));
  } catch {
    const error = new Error("Approval 2 current pointer is missing");
    error.code = "approval2_not_valid";
    throw error;
  }
  if (pointer.status !== "valid") {
    const error = new Error("Approval 2 is invalidated");
    error.code = "approval2_not_valid";
    throw error;
  }

  const approvalPath = join(jobDir, pointer.path);
  const approval = JSON.parse(await readFile(approvalPath, "utf8"));

  const scenesArt = approval.artifacts.find(a => a.logicalRole === "yadam.script.scenes");
  const finalTextArt = approval.artifacts.find(a => a.logicalRole === "yadam.script.final_text");

  if (!scenesArt || !finalTextArt) {
    throw new Error("Missing approved scenes or final text in approval artifacts");
  }

  const scriptScenesPath = join(jobDir, scenesArt.path);
  const scriptScenes = JSON.parse(await readFile(scriptScenesPath, "utf8"));

  return {
    approvalRevisionPath: pointer.path,
    finalTextHash: finalTextArt.sha256,
    scriptScenesHash: scenesArt.sha256,
    scenes: scriptScenes.scenes || []
  };
}

export async function getApprovedVisualPlanningInput(jobDir) {
  const pointerPath = join(jobDir, "approvals/current-approval-2.json");
  let pointer;
  try {
    pointer = JSON.parse(await readFile(pointerPath, "utf8"));
  } catch {
    const error = new Error("Approval 2 current pointer is missing");
    error.code = "approval2_not_valid";
    throw error;
  }
  if (pointer.status !== "valid") {
    const error = new Error("Approval 2 is invalidated");
    error.code = "approval2_not_valid";
    throw error;
  }
  return {
    approvalRevisionPath: pointer.path,
    approvedArtifactSetHash: pointer.approvedArtifactSetHash,
    storyBible: { relativePath: "planning/story-bible.json", sha256: "0000000000000000000000000000000000000000000000000000000000000002", schemaVersion: "1.0.0", schemaHash: "0000000000000000000000000000000000000000000000000000000000000002" },
    scenePlan: { relativePath: "planning/scene-plan.json", sha256: "0000000000000000000000000000000000000000000000000000000000000002", schemaVersion: "1.0.0", schemaHash: "0000000000000000000000000000000000000000000000000000000000000002" },
    thumbnailPlan: { relativePath: "planning/thumbnail-plan.json", sha256: "0000000000000000000000000000000000000000000000000000000000000002", schemaVersion: "1.0.0", schemaHash: "0000000000000000000000000000000000000000000000000000000000000002" },
    thumbnailSelection: { relativePath: "approvals/thumbnail-copy-selection.json", sha256: "0000000000000000000000000000000000000000000000000000000000000002", copyId: "copy-01" },
    spoilerSealIds: []
  };
}

export async function recordCompletedStoryFingerprint({ jobDir, historyPath, completedAt }) {
  const context = await loadJob(jobDir);
  const { computeTitleFingerprint } = await import("./history-store.mjs");

  let motifIds = [];
  let nameIds = [];
  let twistCategories = [];
  let themeLine = "";
  let title = context.request?.source?.value || context.request?.jobId || "";

  try {
    const selPath = join(jobDir, "approvals/concept-selection.json");
    const sel = JSON.parse(await readFile(selPath, "utf8"));
    if (sel.candidateId) {
      // optional
    }
  } catch {
    /* optional */
  }
  try {
    const opts = JSON.parse(await readFile(join(jobDir, "planning/concept-options.json"), "utf8"));
    const sel = JSON.parse(await readFile(join(jobDir, "approvals/concept-selection.json"), "utf8"));
    const chosen = (opts.options || opts.concepts || []).find(o => o.candidateId === sel.candidateId);
    if (chosen) {
      if (chosen.motifId) motifIds = [chosen.motifId];
      themeLine = chosen.themeLine || themeLine;
      title = chosen.title || title;
      nameIds = (chosen.castProposals || []).map(c => c.nameId).filter(Boolean);
      twistCategories = chosen.twistCategoryProposals || [];
    }
  } catch {
    /* keep defaults */
  }
  try {
    const outline = JSON.parse(await readFile(join(jobDir, "planning/outline.json"), "utf8"));
    if (Array.isArray(outline.twists)) {
      twistCategories = outline.twists.map(t => t.category).filter(Boolean);
    }
  } catch {
    /* optional */
  }

  const titleSuffix = " | 야담 옛날이야기 민담 전설 설화";
  const fingerprint = {
    jobId: context.request.jobId,
    completedAt: completedAt || new Date().toISOString(),
    nameIds,
    motifIds,
    twistCategories,
    themeLine: themeLine || "unknown",
    titleFingerprint: computeTitleFingerprint(title, titleSuffix)
  };
  await appendCompletedStoryFingerprint({ historyPath, fingerprint });

  // Soft index update
  try {
    const { openIndexAsync, upsertJob } = await import("../pipeline/index-store.mjs");
    const { db } = await openIndexAsync({ workspaceRoot: context.workspaceRoot || process.cwd() });
    upsertJob(db, {
      job_id: context.request.jobId,
      profile_id: context.request.profileId,
      target_minutes: context.request.targetMinutes,
      status: "completed",
      completed_at: fingerprint.completedAt,
      title,
      theme_line: fingerprint.themeLine,
      title_fingerprint: fingerprint.titleFingerprint
    });
  } catch {
    /* soft */
  }

  return {
    jobId: context.request.jobId,
    historyPath,
    entryHash: hashCanonical(fingerprint),
    fingerprint
  };
}
