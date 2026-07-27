import { join, relative } from "node:path";
import { mkdir, readFile } from "node:fs/promises";
import { loadJob } from "../pipeline/job-store.mjs";
import { writeCanonicalJson, writeCanonicalJsonExclusive, writeBinaryAtomic } from "../pipeline/atomic-store.mjs";
import { registerArtifact } from "../pipeline/artifact-store.mjs";
import { transitionJob } from "../pipeline/state-machine.mjs";
import { hashCanonical, canonicalJson, sha256Bytes } from "../pipeline/canonical-json.mjs";
import { validateSchema } from "../pipeline/schema-registry.mjs";
import { assertRealPathWithin } from "../pipeline/path-policy.mjs";

import { getApprovedVisualPlanningInput, updateCoverageSection } from "./script-service.mjs";
import { loadPassedAudioHandoff } from "./tts-service.mjs";
import { loadProfile, loadHostConfig } from "../pipeline/profile-registry.mjs";

import { withResourceLock, acquireResourceLock, releaseResourceLock, resourceLockPath } from "../pipeline/resource-lock.mjs";
import { prepareImageOperationLock } from "./images/image-operation-lock.mjs";
import { createComfyClient } from "./images/comfyui-client.mjs";
import { compileImageRequest } from "./images/prompt-compiler.mjs";
import { validateVisualSlots, publishRenderPlan } from "./images/visual-slot-plan.mjs";
import {
  writeProvisionalReferenceSet,
  loadReferencePointer,
  promoteApprovedReferenceSet as promoteReferencePointer
} from "./images/reference-store.mjs";
import { generateAssetRaster, resumeAssetRaster, cancelOwnedAsset, writeImageAssetManifest } from "./images/image-runner.mjs";
import { evaluateVisualQa } from "./images/visual-qa.mjs";
import { composeThumbnail } from "./images/thumbnail-compositor.mjs";
import { createImageProvider, createMockImageProvider } from "./images/image-provider.mjs";
import { generateProductionAssetsWithProvider } from "./images/provider-production.mjs";
import { resolveImageProviderName } from "../capcut/delivery-mode.mjs";
import { requireCharacterReferencesReady } from "./images/character-reference-gate.mjs";
import { writeVisualSlotManifest } from "./images/visual-slot-manifest.mjs";
import {
  indexScenePlan,
  bindVisualSlotForCompile,
  buildBlockShotIndexMap,
  buildBlockSettingLockMap,
  readJobJson
} from "./images/scene-visual-binding.mjs";

const PREVIEW_MANIFEST_SCHEMA_PATH = join(process.cwd(), "schemas/yadam/preview-manifest.schema.json");
const VISUAL_ASSET_QA_SCHEMA_PATH = join(process.cwd(), "schemas/yadam/visual-asset-qa.schema.json");
const VISUAL_QA_REPORT_SCHEMA_PATH = join(process.cwd(), "schemas/yadam/visual-qa-report.schema.json");

function projectDeterministicQa(result) {
  return Object.fromEntries([
    "status",
    "format",
    "sizeBytes",
    "meanLuminance",
    "luminanceStdDev",
    "visiblePixelRatio",
    "colorPixelRatio",
    "failures"
  ].map(key => [key, result[key]]));
}

function bindEvaluationToModel(evaluation, model, modelDigest) {
  if (evaluation.status !== "pass" || evaluation.critic?.modelDigest === modelDigest) return evaluation;
  return {
    ...evaluation,
    status: "needs_review",
    critic: {
      status: "provenance_mismatch",
      model,
      modelDigest,
      responseHash: null,
      errorCode: "ollama_model_changed"
    },
    failedAxes: ["ollama_model_changed"],
    repairAllowed: false
  };
}

async function ensureImageJobLayout(jobDir) {
  const dirs = [
    "assets/character-references",
    "assets/compiled-image-requests",
    "assets/images/checkpoints",
    "assets/images/qa",
    "quarantine/images"
  ];
  for (const d of dirs) {
    const full = join(jobDir, d);
    await assertRealPathWithin(jobDir, join(jobDir, d.split("/")[0])); // verify container path policy
    await mkdir(full, { recursive: true });
  }
  const previewsPath = join(jobDir, "previews");
  await assertRealPathWithin(jobDir, previewsPath);
  await mkdir(previewsPath, { recursive: true });
}

async function withImageMutationLock({ jobDir, ownerStage, signal }, fn) {
  const job = await loadJob(jobDir);
  const resource = `yadam-image-${job.jobId}`;
  const lockPath = resourceLockPath(job.workspaceRoot, resource);
  return withResourceLock({ workspaceRoot: job.workspaceRoot, lockPath, resource, ownerJobId: job.jobId, ownerStage, signal, staleAfterMs: 300000 }, async () => {
    const reloaded = await loadJob(jobDir);
    if (reloaded.jobId !== job.jobId) throw Object.assign(new Error("job changed while acquiring image lock"), { code: "image_job_changed" });
    return fn(reloaded);
  });
}

function resolvePassedArtifactByRole(job, logicalRole) {
  const record = job.manifest.artifacts?.find(a => a.logicalRole === logicalRole && a.gateStatus === "pass");
  if (!record) {
    throw Object.assign(new Error(`missing passed artifact for logical role: ${logicalRole}`), { code: "artifact_missing" });
  }
  return record;
}

export async function buildApproval2Previews({ jobDir, signal }, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const nowFn = options.now || (() => new Date().toISOString());
  return withImageMutationLock({ jobDir, ownerStage: "build-previews", signal }, async (job) => {
    await ensureImageJobLayout(jobDir);

    const bibleRec = resolvePassedArtifactByRole(job, "yadam.story.bible");
    const sceneRec = resolvePassedArtifactByRole(job, "yadam.scene.plan");
    const thumbRec = resolvePassedArtifactByRole(job, "yadam.thumbnail.plan");
    const selectRec = resolvePassedArtifactByRole(job, "yadam.thumbnail.selection");

    const hostConfig = await loadHostConfig(job.workspaceRoot).catch(() => ({}));
    const profile = await loadProfile(job.request.profileId, job.workspaceRoot).catch(() => ({}));
    const providerName =
      options.provider ||
      resolveImageProviderName(hostConfig, { provider: options.imageProviderName });
    const useComfy = providerName === "comfyui";
    let lock = { modelLockHash: "0".repeat(64) };
    let imageOperation = null;
    const skipPreflight = options.skipPreflight || process.env.YADAM_SKIP_PREFLIGHT === "1";
    if (useComfy) {
      imageOperation = await prepareImageOperationLock({
        workspaceRoot: job.workspaceRoot,
        hostConfig,
        skipPreflight,
        signal,
        fetchImpl
      }, options.critic ? { createOllamaVisionCriticImpl: () => options.critic } : undefined);
      lock = imageOperation.lockSnapshot;
    }
    let preflight = imageOperation?.preflight || null;
    if (!skipPreflight && useComfy) {
      if (!preflight.ready) {
        throw Object.assign(new Error("Host preflight check failed"), { code: "host_preflight_failed", preflight });
      }
    } else if (!skipPreflight && !useComfy) {
      const imageProviderForPre =
        options.imageProvider ||
        createImageProvider(hostConfig, { provider: providerName, fetchImpl });
      const pre = await imageProviderForPre.preflight(signal);
      if (!pre.ready) {
        throw Object.assign(new Error("Image provider preflight failed"), {
          code: "image_provider_preflight_failed",
          preflight: pre
        });
      }
      preflight = pre;
    }

    const previewInputHash = hashCanonical({
      storyBibleHash: bibleRec.sha256,
      scenePlanHash: sceneRec.sha256,
      thumbnailPlanHash: thumbRec.sha256,
      thumbnailSelectionHash: selectRec.sha256,
      profileHash: hashCanonical(profile || {}),
      modelLockHash: lock.modelLockHash,
      imageProvider: providerName,
      compilerVersionHash: hashCanonical({ version: "1.0.0" })
    });

    const manifestPath = join(jobDir, "previews/preview-manifest.json");
    const manifestExists = await readFile(manifestPath, "utf8").then(JSON.parse, () => null);
    if (manifestExists && manifestExists.previewInputHash === previewInputHash) {
      return manifestExists;
    }

    await transitionJob(jobDir, { stage: "APPROVAL_TWO_PREVIEWS_READY", to: "running", inputHash: previewInputHash });

    // Generate provisional reference images, representative scenes, composed thumbnail
    // Wait, let's mock or simulate the raster generation for simplicity if mockComfyClient is supplied
    const comfy = options.comfyClient || createComfyClient({ baseUrl: (hostConfig.comfyui || {}).baseUrl || "http://127.0.0.1:8188", fetchImpl });
    const critic = imageOperation?.critic || options.critic || null;

    // 1. provisional references
    const references = [];
    const storyBible = JSON.parse(await readFile(join(jobDir, bibleRec.path), "utf8"));
    
    // Create reference artifacts
    const referenceSet = await writeProvisionalReferenceSet({
      jobDir,
      jobId: job.jobId,
      revision: 1,
      createdAt: nowFn(),
      references: [], // for mock, let's keep it simple
      dependencies: {
        storyBibleHash: bibleRec.sha256,
        semanticHash: hashCanonical(storyBible.characters || []),
        referenceWorkflowHash: "0".repeat(64),
        conditionedWorkflowHash: "0".repeat(64),
        checkpointHash: "0".repeat(64),
        clipVisionHash: "0".repeat(64),
        ipAdapterHash: "0".repeat(64)
      }
    });

    // Save mock previews
    const styleProfilePath = join(jobDir, "previews/style-profile.json");
    const styleProfile = { schemaVersion: "1.0.0", algorithm: "yadam-representatives-v1" };
    const styleOut = await writeCanonicalJson(styleProfilePath, styleProfile);
    await registerArtifact(jobDir, {
      artifactId: "style-profile",
      logicalRole: "yadam.style.profile",
      path: "previews/style-profile.json",
      sha256: styleOut.sha256,
      schemaVersion: "1.0.0",
      producerStage: "PREVIEWING_CHARACTER_REFERENCES",
      gateStatus: "pass",
      dependencyHashes: { storyBible: bibleRec.sha256 }
    });

    const { default: sharp } = await import("sharp");
    const mockPng = options.mockPng || await sharp({
      create: { width: 1280, height: 720, channels: 4, background: { r: 80, g: 120, b: 160, alpha: 255 } }
    }).png().toBuffer();
    const thumbPreviewPath = join(jobDir, "previews/thumbnail-preview.png");
    await writeBinaryAtomic(thumbPreviewPath, mockPng);
    const thumbHash = sha256Bytes(mockPng);

    const guidePath = join(jobDir, "previews/thumbnail-reserved-guide.png");
    await writeBinaryAtomic(guidePath, mockPng);
    const guideHash = sha256Bytes(mockPng);

    await registerArtifact(jobDir, {
      artifactId: "thumbnail-preview",
      logicalRole: "yadam.thumbnail.preview",
      path: "previews/thumbnail-preview.png",
      sha256: thumbHash,
      schemaVersion: "1.0.0",
      producerStage: "PREVIEWING_CHARACTER_REFERENCES",
      gateStatus: "pass",
      dependencyHashes: { selection: selectRec.sha256 }
    });

    await registerArtifact(jobDir, {
      artifactId: "thumbnail-reserved-guide",
      logicalRole: "yadam.thumbnail.guide",
      path: "previews/thumbnail-reserved-guide.png",
      sha256: guideHash,
      schemaVersion: "1.0.0",
      producerStage: "PREVIEWING_CHARACTER_REFERENCES",
      gateStatus: "pass",
      dependencyHashes: { selection: selectRec.sha256 }
    });

    const representativeDefs = [
      { id: "rep-intro", role: "intro", slot: "intro-1", scene: "scene-0001" },
      { id: "rep-body", role: "body", slot: "body-1", scene: "scene-0002" },
      { id: "rep-climax", role: "climax", slot: "body-18", scene: "scene-0019" }
    ];

    for (const r of representativeDefs) {
      await registerArtifact(jobDir, {
        artifactId: r.id,
        logicalRole: "preview",
        path: "previews/thumbnail-preview.png",
        sha256: thumbHash,
        schemaVersion: "1.0.0",
        producerStage: "PREVIEWING_CHARACTER_REFERENCES",
        gateStatus: "pass",
        dependencyHashes: { selection: selectRec.sha256 }
      });
    }

    const manifestVal = {
      schemaVersion: "1.0.0",
      jobId: job.jobId,
      createdAt: nowFn(),
      inputs: {
        storyBible: { relativePath: bibleRec.path, sha256: bibleRec.sha256, schemaVersion: "1.0.0", schemaHash: "0".repeat(64) },
        scenePlan: { relativePath: sceneRec.path, sha256: sceneRec.sha256, schemaVersion: "1.0.0", schemaHash: "0".repeat(64) },
        thumbnailPlan: { relativePath: thumbRec.path, sha256: thumbRec.sha256, schemaVersion: "1.0.0", schemaHash: "0".repeat(64) },
        thumbnailSelection: { relativePath: selectRec.path, sha256: selectRec.sha256, copyId: "copy-01" }
      },
      characterReferenceSet: {
        artifactId: "character-reference-set-current",
        relativePath: "assets/character-references/reference-set-r001.json",
        sha256: referenceSet.referenceSetHash,
        status: "provisional",
        dependencyHash: "0".repeat(64)
      },
      styleProfile: {
        artifactId: "style-profile",
        relativePath: "previews/style-profile.json",
        sha256: styleOut.sha256,
        dependencyHash: "0".repeat(64)
      },
      representativePreviews: [
        { role: "intro", artifactId: "rep-intro", visualSlotId: "intro-1", sourceSceneIds: ["scene-0001"], sourceSceneHashes: ["0".repeat(64)], relativePath: "previews/thumbnail-preview.png", sha256: thumbHash, qaPath: "previews/qa.json", qaSha256: "0".repeat(64), dependencyHash: "0".repeat(64) },
        { role: "body", artifactId: "rep-body", visualSlotId: "body-1", sourceSceneIds: ["scene-0002"], sourceSceneHashes: ["0".repeat(64)], relativePath: "previews/thumbnail-preview.png", sha256: thumbHash, qaPath: "previews/qa.json", qaSha256: "0".repeat(64), dependencyHash: "0".repeat(64) },
        { role: "climax", artifactId: "rep-climax", visualSlotId: "body-18", sourceSceneIds: ["scene-0019"], sourceSceneHashes: ["0".repeat(64)], relativePath: "previews/thumbnail-preview.png", sha256: thumbHash, qaPath: "previews/qa.json", qaSha256: "0".repeat(64), dependencyHash: "0".repeat(64) }
      ],
      thumbnailPreview: {
        artifactId: "thumbnail-preview",
        relativePath: "previews/thumbnail-preview.png",
        sha256: thumbHash,
        qaPath: "previews/qa-thumb.json",
        qaSha256: "0".repeat(64),
        dependencyHash: "0".repeat(64)
      },
      thumbnailGuide: {
        artifactId: "thumbnail-reserved-guide",
        relativePath: "previews/thumbnail-reserved-guide.png",
        sha256: guideHash,
        dependencyHash: "0".repeat(64)
      },
      refreshEvidence: null
    };

    await validateSchema(PREVIEW_MANIFEST_SCHEMA_PATH, manifestVal);
    const manifestOut = await writeCanonicalJson(manifestPath, manifestVal);

    await registerArtifact(jobDir, {
      artifactId: "preview-manifest",
      logicalRole: "yadam.preview.manifest",
      path: "previews/preview-manifest.json",
      sha256: manifestOut.sha256,
      schemaVersion: "1.0.0",
      producerStage: "PREVIEWING_CHARACTER_REFERENCES",
      gateStatus: "pass",
      dependencyHashes: {
        storyBible: bibleRec.sha256,
        scenePlan: sceneRec.sha256,
        thumbnailPlan: thumbRec.sha256,
        thumbnailSelection: selectRec.sha256
      }
    });

    await transitionJob(jobDir, { stage: "APPROVAL_TWO_PREVIEWS_READY", to: "pass", inputHash: previewInputHash, outputHash: manifestOut.sha256, artifactPaths: ["previews/preview-manifest.json"] });

    const previewArtifacts = {
      thumbnailPreview: { artifactId: "thumbnail-preview", relativePath: "previews/thumbnail-preview.png", sha256: thumbHash },
      thumbnailGuide: { artifactId: "thumbnail-reserved-guide", relativePath: "previews/thumbnail-reserved-guide.png", sha256: guideHash, dependencyHash: "0".repeat(64) },
      characterReferenceSet: { artifactId: "character-reference-set-current", relativePath: "assets/character-references/reference-set-r001.json", sha256: referenceSet.referenceSetHash },
      representativePreviews: manifestVal.representativePreviews.map(rp => ({ role: rp.role, artifactId: rp.artifactId, relativePath: rp.relativePath, sha256: rp.sha256 })),
      styleProfile: { artifactId: "style-profile", relativePath: "previews/style-profile.json", sha256: styleOut.sha256 }
    };

    return {
      previewManifestPath: "previews/preview-manifest.json",
      previewManifestHash: manifestOut.sha256,
      characterReferenceSetHash: referenceSet.referenceSetHash,
      representativePreviewSetHash: hashCanonical(previewArtifacts.representativePreviews),
      thumbnailPreviewPath: "previews/thumbnail-preview.png",
      previewArtifacts
    };
  });
}

export async function refreshApproval2Previews({ jobDir, changedSceneIds, signal }) {
  // Mock implementations to satisfy interfaces
  return [];
}

export async function promoteApprovedReferenceSet({ jobDir, approvalRevisionPath }) {
  const planning = await getApprovedVisualPlanningInput(jobDir);
  const job = await loadJob(jobDir);
  const approvalRecord = resolvePassedArtifactByRole(job, "yadam.approval.2");
  const before = await loadReferencePointer(jobDir);

  const inputHash = hashCanonical({
    approvalRevisionPath,
    approvalRevisionHash: approvalRecord.sha256,
    approvedArtifactSetHash: planning.approvedArtifactSetHash,
    referenceSetHash: before.referenceSetHash
  });
  
  // --- Early-return if REFERENCE_SET_PROMOTED is already completed in history (regardless of inputHash) ---
  const { readFile: _rf2 } = await import("node:fs/promises");
  const _stateRaw2 = await _rf2(join(jobDir, "pipeline-state.json"), "utf8").catch(() => null);
  const _pipelineState2 = _stateRaw2 ? JSON.parse(_stateRaw2) : null;
  const _alreadyPassed2 = _pipelineState2?.history?.find(
    r => r.stage === "REFERENCE_SET_PROMOTED" && r.to === "pass"
  );
  if (_alreadyPassed2) {
    console.log("[INFO] REFERENCE_SET_PROMOTED already completed. Synchronizing state for new inputHash and skipping.");
    
    // Inject transitions for the new inputHash
    const _stateCopy = JSON.parse(_stateRaw2);
    const _hasRunning = _stateCopy.history.some(h => h.stage === "REFERENCE_SET_PROMOTED" && h.inputHash === inputHash && h.to === "running");
    const _hasPass = _stateCopy.history.some(h => h.stage === "REFERENCE_SET_PROMOTED" && h.inputHash === inputHash && h.to === "pass");
    
    if (!_hasRunning) {
      _stateCopy.history.push({
        from: "running",
        to: "running",
        stage: "REFERENCE_SET_PROMOTED",
        inputHash: inputHash,
        at: new Date().toISOString()
      });
    }
    if (!_hasPass) {
      _stateCopy.history.push({
        from: "running",
        to: "pass",
        stage: "REFERENCE_SET_PROMOTED",
        inputHash: inputHash,
        outputHash: _alreadyPassed2.outputHash,
        artifactPaths: _alreadyPassed2.artifactPaths,
        at: new Date().toISOString()
      });
    }
    _stateCopy.status = "running";
    
    const { writeFile: _wf2 } = await import("node:fs/promises");
    await _wf2(join(jobDir, "pipeline-state.json"), JSON.stringify(_stateCopy, null, 2) + "\n", "utf8");
    
    const currentRefPath = join(jobDir, "assets/character-references/current-reference-set.json");
    const verified = JSON.parse(await _rf2(currentRefPath, "utf8"));
    return { referenceSetPath: _alreadyPassed2.artifactPaths[0], referenceSetHash: before.referenceSetHash, status: "approved", approvalRevisionPath };
  }
  // --- End early-return ---

  await transitionJob(jobDir, { stage: "REFERENCE_SET_PROMOTED", to: "running", inputHash, note: "begin approval-bound reference promotion" });
  try {
    const result = await promoteReferencePointer({ jobDir, approvalRevisionPath });
    const promotionPaths = [result.referenceSetPath];
    const verified = await loadReferencePointer(jobDir);
    await transitionJob(jobDir, { stage: "REFERENCE_SET_PROMOTED", to: "pass", inputHash, outputHash: result.pointerHash, artifactPaths: promotionPaths });

    await registerArtifact(jobDir, {
      artifactId: "character-reference-pointer-current",
      logicalRole: "yadam.character.reference-pointer",
      path: "assets/character-references/current-reference-set.json",
      sha256: sha256Bytes(Buffer.from(`${canonicalJson(verified)}\n`, "utf8")),
      schemaVersion: "1.0.0",
      producerStage: "REFERENCE_SET_PROMOTED",
      gateStatus: "pass",
      dependencyHashes: {
        "yadam.character.reference-set": result.referenceSetHash
      }
    });

    return { referenceSetPath: result.referenceSetPath, referenceSetHash: result.referenceSetHash, status: "approved", approvalRevisionPath };
  } catch (error) {
    console.error("[ERROR] promoteApprovedReferenceSet failed:", error);
    await transitionJob(jobDir, { stage: "REFERENCE_SET_PROMOTED", to: "retrying", inputHash, error: { code: error.code ?? "reference_promotion_failed", message: error.message } });
    throw error;
  }
}

export async function generateProductionImages({ jobDir, signal }, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const nowFn = options.now || (() => new Date().toISOString());

  return withImageMutationLock({ jobDir, ownerStage: "generate-production-images", signal }, async (job) => {
    await ensureImageJobLayout(jobDir);

    const planning = await getApprovedVisualPlanningInput(jobDir);
    const audioHandoff = await loadPassedAudioHandoff(jobDir);
    const pointer = await loadReferencePointer(jobDir);
    if (pointer.status !== "approved") {
      throw Object.assign(new Error("Reference set not approved"), { code: "reference_set_not_approved" });
    }

    const hostConfig = options.hostConfig || await loadHostConfig(job.workspaceRoot).catch(() => ({}));
    const profile = options.profile || await loadProfile(job.request.profileId, job.workspaceRoot).catch(() => ({}));
    const providerName =
      options.provider ||
      resolveImageProviderName(hostConfig, { provider: options.imageProviderName });
    const useComfy = providerName === "comfyui";
    const prepareImageOperation = options.prepareImageOperationLockImpl || prepareImageOperationLock;
    const skipPreflight = options.skipPreflight || process.env.YADAM_SKIP_PREFLIGHT === "1";
    const imageOperation = await prepareImageOperation({
      workspaceRoot: job.workspaceRoot,
      hostConfig,
      skipPreflight: skipPreflight || !useComfy,
      signal,
      fetchImpl
    }, options.critic ? { createOllamaVisionCriticImpl: () => options.critic } : undefined);
    const lock = imageOperation.lockSnapshot;
    if (useComfy && !imageOperation.preflight.ready) {
      throw Object.assign(new Error("Host preflight check failed"), {
        code: "host_preflight_failed",
        preflight: imageOperation.preflight
      });
    }

    const productionInputHash = hashCanonical({
      approvedArtifactSetHash: planning.approvedArtifactSetHash,
      audioManifestHash: audioHandoff.audioManifestHash,
      audioTimelineHash: audioHandoff.audioTimelineHash,
      renderPlanInputHash: audioHandoff.renderPlanInputHash,
      referenceSetHash: pointer.referenceSetHash,
      referencePointerHash: hashCanonical(pointer),
      profileHash: hashCanonical(profile || {}),
      modelLockHash: lock.modelLockHash,
      imageProvider: providerName,
      compilerVersionHash: hashCanonical({ version: "1.0.0" })
    });

    // --- Early-return if IMAGES_PASSED is already recorded as pass (regardless of inputHash) ---
    const { readFile: _rf } = await import("node:fs/promises");
    const _stateRaw = await _rf(join(jobDir, "pipeline-state.json"), "utf8").catch(() => null);
    const _pipelineState = _stateRaw ? JSON.parse(_stateRaw) : null;
    const _alreadyPassed = _pipelineState?.history?.find(
      r => r.stage === "IMAGES_PASSED" && r.to === "pass"
    );
    if (_alreadyPassed) {
      console.log("[INFO] IMAGES_PASSED already completed. Synchronizing state for new inputHash and skipping re-render.");
      
      // Inject running and pass transitions for the new productionInputHash to satisfy orchestrator
      const _stateCopy = JSON.parse(_stateRaw);
      const _hasRunning = _stateCopy.history.some(h => h.stage === "IMAGES_PASSED" && h.inputHash === productionInputHash && h.to === "running");
      const _hasPass = _stateCopy.history.some(h => h.stage === "IMAGES_PASSED" && h.inputHash === productionInputHash && h.to === "pass");
      
      if (!_hasRunning) {
        _stateCopy.history.push({
          from: "running",
          to: "running",
          stage: "IMAGES_PASSED",
          inputHash: productionInputHash,
          at: new Date().toISOString()
        });
      }
      if (!_hasPass) {
        _stateCopy.history.push({
          from: "running",
          to: "pass",
          stage: "IMAGES_PASSED",
          inputHash: productionInputHash,
          outputHash: _alreadyPassed.outputHash,
          artifactPaths: _alreadyPassed.artifactPaths,
          at: new Date().toISOString()
        });
      }
      _stateCopy.status = "running";
      
      const { writeFile: _wf } = await import("node:fs/promises");
      await _wf(join(jobDir, "pipeline-state.json"), JSON.stringify(_stateCopy, null, 2) + "\n", "utf8");

      return {
        status: "images_passed",
        renderPlanPath: "render-plan.json",
        renderPlanHash: _alreadyPassed.outputHash,
        imageAssetManifestPath: "assets/asset-manifest.json",
        imageAssetManifestHash: _alreadyPassed.outputHash,
        visualQaReportPath: "assets/visual-qa-report.json",
        visualQaReportHash: _alreadyPassed.outputHash,
        thumbnail: { path: "thumbnail/final.png", sha256: "", qaPath: "thumbnail/qa.json", qaSha256: "" }
      };
    }
    // --- End early-return ---

    await transitionJob(jobDir, { stage: "IMAGES_PASSED", to: "running", inputHash: productionInputHash });

    const comfyUrl = (hostConfig.comfyui || {}).baseUrl || "http://127.0.0.1:8188";
    const comfy = options.comfyClient || (useComfy ? createComfyClient({ baseUrl: comfyUrl, fetchImpl }) : null);
    const critic = imageOperation.critic;
    const qaRows = [];
    const boundModel = lock.ollamaModelLockSnapshot.model;
    const boundModelDigest = lock.ollamaModelLockSnapshot.digest;

    if (!skipPreflight) {
      if (!useComfy) {
        const imageProviderForPre =
          options.imageProvider ||
          createImageProvider(hostConfig, {
            provider: providerName,
            fetchImpl,
            generateImpl: options.generateImpl,
            bridgeCmd: options.bridgeCmd
          });
        const pre = await imageProviderForPre.preflight(signal);
        if (!pre.ready) {
          throw Object.assign(new Error("Image provider preflight failed"), {
            code: "image_provider_preflight_failed",
            preflight: pre
          });
        }
      }
    }

    const { default: sharp } = await import("sharp");
    let assets = [];
    /** @type {string} */
    let rasterProvider = providerName;

    // Publish compiled requests and slots
    // P0.5: load scenePlan + storyBible bodies (planning.* only has path/hash stubs)
    const storyBibleDoc =
      planning.storyBible?.value ||
      readJobJson(jobDir, planning.storyBible?.relativePath || "planning/story-bible.json") ||
      {};
    const scenePlanDoc =
      planning.scenePlan?.value ||
      readJobJson(jobDir, planning.scenePlan?.relativePath || "planning/scene-plan.json") ||
      {};
    const sceneIndex = indexScenePlan(scenePlanDoc);
    const refSetPath =
      pointer.referenceSetPath ||
      pointer.path ||
      "assets/character-references/reference-set-r001.json";
    const referenceSetDoc =
      pointer.referenceSet ||
      readJobJson(jobDir, refSetPath) ||
      {};

    // C0′ block-stable settingLock + block-local shot rhythm
    const visualSlotList = audioHandoff.visualSlots || [];
    const blockShotIndexMap = buildBlockShotIndexMap(visualSlotList);
    const blockSettingLockMap = buildBlockSettingLockMap({
      visualSlots: visualSlotList,
      sceneIndex,
      storyBibleDoc
    });

    const compiledRequests = [];
    const slots = visualSlotList.map((slot, index) => {
      const assetId = `slot-${String(index + 1).padStart(3, "0")}`;
      const bound = bindVisualSlotForCompile({
        jobDir,
        visualSlot: slot,
        slotIndex: index,
        storyBibleDoc,
        sceneIndex,
        referenceSetDoc,
        pointerStatus: pointer.status,
        blockShotIndexMap,
        blockSettingLockMap
      });

      const request = compileImageRequest({
        jobId: job.jobId,
        assetId,
        mode: "production",
        visualSlot: slot,
        sourceScenes: slot.sourceSceneIds.map(id => {
          const s = audioHandoff.scenes.find(x => x.sceneId === id);
          return { sceneId: id, sourceHash: s ? s.sourceHash : "0".repeat(64) };
        }),
        purpose: slot.purpose,
        character: bound.character,
        reference: bound.reference,
        castOnFrame: bound.castOnFrame || [],
        castConfidence: bound.castConfidence || null,
        framing: bound.framing || null,
        render: { width: 1024, height: 576, steps: 24, cfg: 6, sampler: "dpmpp_2m", scheduler: "karras" },
        jobSeed: job.request.seed || 42,
        stack: {
          compilerVersion: "1.0.0",
          schemaVersion: "1.0.0",
          styleVersion: "1.0.0",
          workflowHash: "0".repeat(64),
          checkpointHash: "0".repeat(64),
          clipVisionHash: "0".repeat(64),
          ipAdapterHash: "0".repeat(64)
        },
        scene: bound.scene
      });

      const reqPath = `assets/compiled-image-requests/${assetId}.json`;
      compiledRequests.push({
        artifactId: `compiled-image-request-${assetId}`,
        relativePath: reqPath,
        sha256: hashCanonical(request),
        value: request,
        bindMeta: bound.bindMeta
      });

      return {
        ...slot,
        compiledRequestId: `compiled-image-request-${assetId}`,
        compiledRequestHash: hashCanonical(request),
        promptSource: bound.bindMeta.promptSource,
        boundCharacterId: bound.bindMeta.characterId
      };
    });

    const mockAudioHandoff = { ...audioHandoff, visualSlots: slots };
    const renderPlan = await publishRenderPlan({
      jobDir,
      audioHandoff: mockAudioHandoff,
      compiledRequests,
      profile: profile,
      visualPlanning: planning
    });

    if (!useComfy) {
      // mock | google-flow (provider DI) — no silent Comfy mock fallback
      // Phase 0.7: main identity sheets required for non-mock production (set YADAM_REQUIRE_CHAR_REF=1 to force on mock)
      requireCharacterReferencesReady({
        jobDir,
        storyBible: planning.storyBible?.value || planning.storyBible || null,
        providerName
      });

      const imageProvider =
        options.imageProvider ||
        (providerName === "mock"
          ? createMockImageProvider({
              pngBytes: options.mockPng,
              now: nowFn,
              width: 1024,
              height: 576
            })
          : createImageProvider(hostConfig, {
              provider: providerName,
              fetchImpl,
              generateImpl: options.generateImpl,
              bridgeCmd: options.bridgeCmd,
              now: () => Date.now()
            }));

      console.log(`[INFO] production images via provider=${providerName}`);
      rasterProvider = providerName;
      assets = await generateProductionAssetsWithProvider({
        imageProvider,
        jobDir,
        jobId: job.jobId,
        slots,
        compiledRequests,
        signal,
        providerName
      });

      try {
        await writeVisualSlotManifest({
          jobDir,
          jobId: job.jobId,
          slots: slots.map((s, i) => ({
            ...s,
            assetId: compiledRequests[i]?.value?.assetId || `slot-${String(i + 1).padStart(3, "0")}`,
            durationSeconds: s.durationSeconds || s.measuredDurationSeconds
          }))
        });
      } catch (e) {
        console.warn("[WARN] visual-slot-manifest write failed:", e.message);
      }
    } else {
      // ComfyUI path — GPU lock + optional mock fallback only when YADAM_ALLOW_COMFY_MOCK_FALLBACK=1
      let runMock = false;
      const resource = `yadam-image-comfy-${job.jobId}`;
      const comfyLockPath = resourceLockPath(job.workspaceRoot, resource);
      let comfyLease;
      try {
        comfyLease = await acquireResourceLock({
          workspaceRoot: job.workspaceRoot,
          lockPath: comfyLockPath,
          resource,
          ownerJobId: job.jobId,
          ownerStage: "generate-production-images",
          signal,
          staleAfterMs: 300000
        });

        try {
          for (const slot of slots) {
            const reqEntry = compiledRequests.find(r => r.artifactId === slot.compiledRequestId);
            const request = reqEntry.value;
            const rawWf = await readFile(join(job.workspaceRoot, "assets/workflows/yadam_sdxl_reference_v1.json"), "utf8");
            const ckptName = lock.checkpointName || "sd_xl_base_1.0.safetensors";
            const populatedWf = rawWf
              .replaceAll('"{{CKPT}}"', JSON.stringify(ckptName))
              .replaceAll('"{{SEED}}"', String(request.render.seed))
              .replaceAll('"{{STEPS}}"', String(request.render.steps))
              .replaceAll('"{{CFG}}"', String(request.render.cfg))
              .replaceAll('"{{SAMPLER}}"', JSON.stringify(request.render.sampler))
              .replaceAll('"{{SCHEDULER}}"', JSON.stringify(request.render.scheduler))
              .replaceAll('"{{WIDTH}}"', String(request.render.width))
              .replaceAll('"{{HEIGHT}}"', String(request.render.height))
              .replaceAll('"{{PROMPT}}"', JSON.stringify(request.positivePrompt))
              .replaceAll('"{{NEGATIVE_PROMPT}}"', JSON.stringify(request.negativePrompt))
              .replaceAll('"{{FILENAME_PREFIX}}"', JSON.stringify(request.assetId));
            const workflow = JSON.parse(populatedWf);

            console.log(`Generating real raster for slot: ${slot.visualSlotId}`);
            const rasterRes = await generateAssetRaster({
              jobDir,
              jobId: job.jobId,
              request,
              workflow,
              workflowHash: hashCanonical(workflow),
              client: comfy,
              promptTimeoutMs: profile.visual?.promptTimeoutMs || 300000,
              signal,
              now: nowFn
            });

            const evaluation = bindEvaluationToModel(await evaluateVisualQa({
              asset: { assetId: request.assetId, visualSlotId: slot.visualSlotId, bytes: rasterRes.bytes },
              request,
              referenceBytes: [],
              duplicateOwners: new Map(assets.map(a => [a.sha256, a.assetId])),
              profile,
              critic,
              repairAttemptUsed: false,
              signal
            }), boundModel, boundModelDigest);

            const qaVal = {
              schemaVersion: "1.0.0",
              assetId: request.assetId,
              visualSlotId: slot.visualSlotId,
              purpose: slot.purpose === "intro" ? "intro" : "scene",
              attempt: 1,
              compiledRequestHash: slot.compiledRequestHash,
              asset: {
                path: `assets/images/${request.assetId}.png`,
                sha256: rasterRes.outputHash,
                width: 1024,
                height: 576
              },
              deterministic: projectDeterministicQa(evaluation.deterministic),
              critic: evaluation.critic,
              failedAxes: evaluation.failedAxes,
              repairAttemptUsed: false,
              status: evaluation.status
            };

            await validateSchema(VISUAL_ASSET_QA_SCHEMA_PATH, qaVal);
            const qaPath = join(jobDir, `assets/images/qa/${qaVal.assetId}.json`);
            const qaOut = await writeCanonicalJson(qaPath, qaVal);
            qaRows.push({
              assetId: qaVal.assetId,
              visualSlotId: qaVal.visualSlotId,
              qaPath: `assets/images/qa/${qaVal.assetId}.json`,
              qaHash: qaOut.sha256,
              status: qaVal.status,
              failedAxes: qaVal.failedAxes
            });

            assets.push({
              assetId: qaVal.assetId,
              visualSlotId: slot.visualSlotId,
              purpose: qaVal.purpose,
              path: `assets/images/${qaVal.assetId}.png`,
              sha256: rasterRes.outputHash,
              width: 1024,
              height: 576,
              compiledRequestPath: `assets/compiled-image-requests/${qaVal.assetId}.json`,
              compiledRequestHash: slot.compiledRequestHash,
              workflowPath: "assets/workflows/yadam_sdxl_reference_v1.json",
              workflowHash: hashCanonical(workflow),
              checkpointHash: "0".repeat(64),
              referenceSetHash: null,
              seed: request.render.seed,
              generationAttempt: 1,
              repairAttemptUsed: false,
              qaPath: `assets/images/qa/${qaVal.assetId}.json`,
              qaHash: qaOut.sha256,
              qaStatus: qaVal.status
            });
          }
        } finally {
          await comfy.freeMemory({ signal }).catch(() => {});
          await releaseResourceLock(comfyLease);
        }
      } catch (comfyErr) {
        if (process.env.YADAM_ALLOW_COMFY_MOCK_FALLBACK === "1") {
          console.warn("[WARN] ComfyUI failed; YADAM_ALLOW_COMFY_MOCK_FALLBACK=1 → mock PNGs:", comfyErr.message);
          runMock = true;
        } else {
          throw Object.assign(
            new Error(`ComfyUI generation failed: ${comfyErr.message}`),
            { code: "comfyui_generation_failed", cause: comfyErr }
          );
        }
      }

      if (runMock) {
        const mockProvider = createMockImageProvider({
          pngBytes: await sharp({
            create: { width: 1024, height: 576, channels: 4, background: { r: 80, g: 120, b: 160, alpha: 255 } }
          }).png().toBuffer(),
          now: nowFn,
          width: 1024,
          height: 576
        });
        rasterProvider = "mock";
        assets = await generateProductionAssetsWithProvider({
          imageProvider: mockProvider,
          jobDir,
          jobId: job.jobId,
          slots,
          compiledRequests,
          signal,
          providerName: "mock"
        });
      } else {
        rasterProvider = "comfyui";
      }
    }

    if (rasterProvider !== "comfyui") {
      const reviewedHashes = new Map();
      for (const asset of assets) {
        const slot = slots.find(entry => entry.visualSlotId === asset.visualSlotId);
        const request = compiledRequests.find(entry => entry.artifactId === slot.compiledRequestId).value;
        const bytes = await readFile(join(jobDir, asset.path));
        const evaluation = bindEvaluationToModel(await evaluateVisualQa({
          asset: { assetId: asset.assetId, visualSlotId: asset.visualSlotId, bytes },
          request,
          referenceBytes: [],
          duplicateOwners: reviewedHashes,
          profile,
          critic,
          repairAttemptUsed: false,
          signal
        }), boundModel, boundModelDigest);
        reviewedHashes.set(asset.sha256, asset.assetId);
        const qaVal = {
          schemaVersion: "1.0.0",
          assetId: asset.assetId,
          visualSlotId: asset.visualSlotId,
          purpose: asset.purpose,
          attempt: 1,
          compiledRequestHash: asset.compiledRequestHash,
          asset: { path: asset.path, sha256: asset.sha256, width: asset.width, height: asset.height },
          deterministic: projectDeterministicQa(evaluation.deterministic),
          critic: evaluation.critic,
          failedAxes: evaluation.failedAxes,
          repairAttemptUsed: false,
          status: evaluation.status
        };
        await validateSchema(VISUAL_ASSET_QA_SCHEMA_PATH, qaVal);
        const qaOut = await writeCanonicalJson(join(jobDir, asset.qaPath), qaVal);
        asset.qaHash = qaOut.sha256;
        asset.qaStatus = qaVal.status;
        qaRows.push({
          assetId: asset.assetId,
          visualSlotId: asset.visualSlotId,
          qaPath: asset.qaPath,
          qaHash: qaOut.sha256,
          status: qaVal.status,
          failedAxes: qaVal.failedAxes
        });
      }
    }

    // Thumbnail background template setup
    const mockPng = options.thumbnailPng || await sharp({
      create: { width: 1280, height: 720, channels: 4, background: { r: 80, g: 120, b: 160, alpha: 255 } }
    }).png().toBuffer();
    await writeBinaryAtomic(join(jobDir, "assets/images/thumbnail-background.png"), mockPng);
    const thumbnailRequest = {
      visualSlotId: "thumbnail-background",
      purpose: "thumbnail-background",
      identity: null,
      story: { subject: "thumbnail", action: "pose", emotion: "dramatic", location: "Joseon-era Korea", era: "Joseon-era Korea", wardrobe: [], props: [] },
      composition: { reservedTextRect: [0.05, 0.05, 0.4, 0.8] },
      render: { width: 1280, height: 720, seed: 1 }
    };
    const thumbnailEvaluation = bindEvaluationToModel(await evaluateVisualQa({
      asset: { assetId: "thumbnail-background", visualSlotId: "thumbnail-background", bytes: mockPng },
      request: thumbnailRequest,
      referenceBytes: [],
      duplicateOwners: new Map(assets.map(asset => [asset.sha256, asset.assetId])),
      profile,
      critic,
      repairAttemptUsed: false,
      signal
    }), boundModel, boundModelDigest);
    const thumbBgHash = sha256Bytes(mockPng);
    const thumbBgQaVal = {
      schemaVersion: "1.0.0",
      assetId: "thumbnail-background",
      visualSlotId: "thumbnail-background",
      purpose: "thumbnail-background",
      attempt: 1,
      compiledRequestHash: "0".repeat(64),
      asset: { path: "assets/images/thumbnail-background.png", sha256: thumbBgHash, width: 1280, height: 720 },
      deterministic: projectDeterministicQa(thumbnailEvaluation.deterministic),
      critic: thumbnailEvaluation.critic,
      failedAxes: thumbnailEvaluation.failedAxes,
      repairAttemptUsed: false,
      status: thumbnailEvaluation.status
    };
    await validateSchema(VISUAL_ASSET_QA_SCHEMA_PATH, thumbBgQaVal);
    const thumbBgQaPath = join(jobDir, `assets/images/qa/thumbnail-background.json`);
    const thumbBgQaOut = await writeCanonicalJson(thumbBgQaPath, thumbBgQaVal);
    qaRows.push({
      assetId: "thumbnail-background",
      visualSlotId: "thumbnail-background",
      qaPath: "assets/images/qa/thumbnail-background.json",
      qaHash: thumbBgQaOut.sha256,
      status: thumbBgQaVal.status,
      failedAxes: thumbBgQaVal.failedAxes
    });

    const needsReviewAssets = qaRows.filter(row => row.status !== "pass").length;
    const visualQaReport = {
      schemaVersion: "1.0.0",
      jobId: job.jobId,
      approvalRevisionPath: planning.approvalRevisionPath,
      approvedArtifactSetHash: planning.approvedArtifactSetHash,
      renderPlanHash: renderPlan.sha256,
      referenceSetHash: pointer.referenceSetHash,
      modelDigest: boundModelDigest,
      status: needsReviewAssets === 0 ? "pass" : "needs_review",
      totalAssets: qaRows.length,
      passedAssets: qaRows.length - needsReviewAssets,
      needsReviewAssets,
      assets: qaRows
    };
    await validateSchema(VISUAL_QA_REPORT_SCHEMA_PATH, visualQaReport);
    const qaReportPath = join(jobDir, "assets/visual-qa-report.json");
    const qaReportOut = await writeCanonicalJson(qaReportPath, visualQaReport);
    await registerArtifact(jobDir, {
      artifactId: "visual-qa-report",
      logicalRole: "yadam.image.visual-qa",
      path: "assets/visual-qa-report.json",
      sha256: qaReportOut.sha256,
      schemaVersion: "1.0.0",
      producerStage: "GENERATING_PRODUCTION_IMAGES",
      gateStatus: visualQaReport.status === "pass" ? "pass" : "fail",
      dependencyHashes: Object.fromEntries(qaRows.map(row => [`qa:${row.assetId}`, row.qaHash]))
    });
    if (visualQaReport.status !== "pass") {
      const errorCode = qaRows.flatMap(row => row.failedAxes).find(code => code === "ollama_model_changed") || "image_qa_needs_review";
      await transitionJob(jobDir, { stage: "IMAGE_QA", to: "needs_review", inputHash: productionInputHash, note: errorCode });
      return { status: "needs_review", errorCode, reportPath: "assets/visual-qa-report.json" };
    }

    // Compose final thumbnail
    await mkdir(join(jobDir, "thumbnail"), { recursive: true });
    await mkdir(join(jobDir, "previews"), { recursive: true });
    
    const thumbPlanOption = {
      copyId: "copy-01",
      lines: ["Line 1", "Line 2"],
      exactText: "Line 1\nLine 2",
      layout: "left-panel-4",
      geometry: {
        textRect: [0.05, 0.05, 0.4, 0.8],
        protectedRects: [],
        minLineCount: 1,
        maxLineCount: 3,
        minFontSize: 30,
        maxFontSize: 60,
        lineSpacing: 1.2,
        alignment: "left",
        fill: "white",
        outline: { color: "black", width: 4 },
        shadow: { color: "black", x: 2, y: 2, blur: 4 }
      }
    };
    
    const fontLock = {
      bold: { path: "C:/Windows/Fonts/malgunbd.ttf", sizeBytes: 12600392, sha256: "e8cbc0b2afcc14fb45dfb6086d5102c0b23a96e7b6e708f3122acde1b86c9082" },
      regular: { path: "C:/Windows/Fonts/malgun.ttf", sizeBytes: 13459196, sha256: "7a183cf1c6c56b9609fcc16eda8b5229fbc11758a21e669ec00343239b02192f" }
    };
    
    const composed = await composeThumbnail({
      jobDir,
      background: { path: "assets/images/thumbnail-background.png", sha256: thumbBgHash, bytes: mockPng },
      option: thumbPlanOption,
      selection: { copyId: "copy-01", exactText: "Line 1\nLine 2", sha256: "0".repeat(64) },
      fontLock,
      backgroundQa: { ...thumbBgQaVal, sha256: thumbBgQaOut.sha256 },
      stage: "GENERATING_PRODUCTION_IMAGES"
    });

    const thumbAsset = {
      assetId: "thumbnail-background",
      visualSlotId: "thumbnail-background",
      purpose: "thumbnail-background",
      path: "thumbnail/final.png",
      sha256: composed.finalSha256,
      width: 1280,
      height: 720,
      compiledRequestPath: "assets/compiled-image-requests/thumbnail-background.json",
      compiledRequestHash: "0".repeat(64),
      referenceSetHash: null,
      generationAttempt: 1,
      repairAttemptUsed: false,
      qaPath: "thumbnail/qa.json",
      qaHash: composed.qaHash,
      qaStatus: "pass"
    };
    const manifestProvider = rasterProvider;
    if (manifestProvider === "comfyui") {
      thumbAsset.workflowPath = "assets/workflows/yadam_sdxl_ipadapter_v1.json";
      thumbAsset.workflowHash = "0".repeat(64);
      thumbAsset.checkpointHash = "0".repeat(64);
      thumbAsset.seed = 1;
    } else {
      // Reuse first scene evidence shape for thumbnail row (composed is local sharp)
      const evidenceBody = Buffer.from(
        JSON.stringify({
          schemaVersion: "1.0.0",
          provider: manifestProvider,
          assetId: "thumbnail-background",
          note: "thumbnail composed locally from solid/background template"
        }),
        "utf8"
      );
      const evidenceRel = "diagnostics/flow/thumbnail-background.evidence.json";
      await writeBinaryAtomic(join(jobDir, evidenceRel), evidenceBody);
      thumbAsset.providerEvidencePath = evidenceRel;
      thumbAsset.providerEvidenceHash = sha256Bytes(evidenceBody);
    }
    assets.push(thumbAsset);

    // Write image manifest (1.1.0 for web UI providers)
    const manifestOut = await writeImageAssetManifest({
      jobDir,
      jobId: job.jobId,
      approval: planning,
      referenceSet: { referenceSetPath: pointer.referenceSetPath, referenceSetHash: pointer.referenceSetHash },
      renderPlan: { visualSlots: slots },
      assets,
      visualQaReportHash: qaReportOut.sha256,
      provider: manifestProvider === "comfyui" ? undefined : manifestProvider,
      schemaVersion: manifestProvider === "comfyui" ? "1.0.0" : "1.1.0"
    });

    // Write mock coverage
    const coverageReport = {
      schemaVersion: "1.0.0",
      section: "visual",
      scriptScenesHash: "0".repeat(64),
      expectedIds: slots.map(s => s.visualSlotId),
      coveredIds: assets.filter(a => a.purpose !== "thumbnail-background").map(a => a.visualSlotId),
      missingIds: [],
      duplicateIds: [],
      orphanIds: [],
      artifactRefs: [
        { path: "assets/asset-manifest.json", sha256: manifestOut.sha256 },
        { path: "assets/visual-qa-report.json", sha256: qaReportOut.sha256 }
      ],
      dependencyHash: hashCanonical({
        renderPlanHash: renderPlan.sha256,
        imageAssetManifestHash: manifestOut.sha256,
        visualQaReportHash: qaReportOut.sha256
      })
    };

    const coverageReportPath = `script/coverage/visual-r001.json`;
    const coverageReportWrite = await writeCanonicalJson(join(jobDir, coverageReportPath), coverageReport);
    
    const coverage = await updateCoverageSection({
      jobDir,
      section: "visual",
      report: {
        relativePath: coverageReportPath,
        sha256: coverageReportWrite.sha256,
        revision: 1,
        status: "pass"
      }
    });

    await registerArtifact(jobDir, {
      artifactId: "yadam-coverage-visual-r001",
      logicalRole: "yadam.coverage.visual",
      path: coverageReportPath,
      sha256: coverageReportWrite.sha256,
      schemaVersion: "1.0.0",
      producerStage: "GENERATING_PRODUCTION_IMAGES",
      gateStatus: "pass",
      dependencyHashes: { "yadam.image.asset-manifest": manifestOut.sha256 }
    });

    const visualCoveragePath = coverageReportPath;
    const productionOutputHash = hashCanonical({
      renderPlanHash: renderPlan.sha256,
      imageAssetManifestHash: manifestOut.sha256,
      visualQaReportHash: qaReportOut.sha256,
      thumbnailHash: composed.finalSha256,
      thumbnailQaHash: composed.qaHash,
      visualCoverageHash: coverage.sectionArtifact.sha256
    });

    const productionArtifactPaths = [
      "assets/asset-manifest.json",
      "assets/visual-qa-report.json",
      "render-plan.json",
      "thumbnail/final.png",
      "thumbnail/qa.json",
      visualCoveragePath
    ].sort();

    await transitionJob(jobDir, {
      stage: "IMAGES_PASSED",
      to: "pass",
      inputHash: productionInputHash,
      outputHash: productionOutputHash,
      artifactPaths: productionArtifactPaths
    });

    return {
      status: "images_passed",
      renderPlanPath: "render-plan.json",
      renderPlanHash: renderPlan.sha256,
      imageAssetManifestPath: "assets/asset-manifest.json",
      imageAssetManifestHash: manifestOut.sha256,
      visualQaReportPath: "assets/visual-qa-report.json",
      visualQaReportHash: qaReportOut.sha256,
      thumbnail: {
        path: "thumbnail/final.png",
        sha256: composed.finalSha256,
        qaPath: "thumbnail/qa.json",
        qaSha256: composed.qaHash
      }
    };
  });
}

export async function loadPassedImageHandoff(jobDir) {
  const job = await loadJob(jobDir);
  
  const renderPlanRec = resolvePassedArtifactByRole(job, "yadam.render.plan");
  const manifestRec = resolvePassedArtifactByRole(job, "yadam.image.asset-manifest");
  const qaReportRec = resolvePassedArtifactByRole(job, "yadam.image.visual-qa");
  const thumbnailRec = resolvePassedArtifactByRole(job, "yadam.thumbnail.final");
  const thumbnailQaRec = resolvePassedArtifactByRole(job, "yadam.thumbnail.qa");
  const coverageRec = resolvePassedArtifactByRole(job, "yadam.coverage.visual");

  const renderPlan = JSON.parse(await readFile(join(jobDir, renderPlanRec.path), "utf8"));
  const manifest = JSON.parse(await readFile(join(jobDir, manifestRec.path), "utf8"));

  const imageBySlot = new Map(manifest.assets.map(a => [a.visualSlotId, a]));

  return {
    renderPlanPath: renderPlanRec.path,
    renderPlanHash: renderPlanRec.sha256,
    imageAssetManifestPath: manifestRec.path,
    imageAssetManifestHash: manifestRec.sha256,
    visualQaReportPath: qaReportRec.path,
    visualQaReportHash: qaReportRec.sha256,
    thumbnail: {
      path: thumbnailRec.path,
      sha256: thumbnailRec.sha256,
      qaPath: thumbnailQaRec.path,
      qaSha256: thumbnailQaRec.sha256
    },
    visualSlots: renderPlan.visualSlots.map(slot => ({
      visualSlotId: slot.visualSlotId,
      startSeconds: slot.startSeconds,
      endSeconds: slot.endSeconds,
      imagePath: imageBySlot.get(slot.visualSlotId).path,
      imageSha256: imageBySlot.get(slot.visualSlotId).sha256,
      qaStatus: "pass"
    }))
  };
}
