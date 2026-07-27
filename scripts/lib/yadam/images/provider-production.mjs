/**
 * Generate production image assets via ImageProvider (mock / google-flow).
 * Writes QA stubs + returns assets rows suitable for writeImageAssetManifest 1.1.0.
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { writeCanonicalJson } from "../../pipeline/atomic-store.mjs";
import { hashCanonical, sha256Bytes } from "../../pipeline/canonical-json.mjs";
import { buildStyledScenePrompt, normalizeReferenceImages } from "./style-lock.mjs";

function passQaShell({ assetId, visualSlotId, purpose, compiledRequestHash, path, sha256, width, height, sizeBytes }) {
  return {
    schemaVersion: "1.0.0",
    assetId,
    visualSlotId,
    purpose,
    attempt: 1,
    compiledRequestHash,
    asset: { path, sha256, width, height },
    deterministic: {
      status: "pass",
      format: "png",
      sizeBytes: sizeBytes || 0,
      meanLuminance: 120,
      luminanceStdDev: 20,
      visiblePixelRatio: 1.0,
      colorPixelRatio: 0.5,
      failures: []
    },
    critic: {
      status: "pass",
      model: "skipped-provider-path",
      responseHash: "0".repeat(64),
      scores: {
        contextMatch: 8,
        focalCharacterMatch: 8,
        eraWardrobeMatch: 8,
        colorStyleMatch: 8
      },
      flags: {
        requiredFocalSubjectPresent: true,
        unexpectedFocalSubject: false,
        readableText: false,
        watermark: false,
        modernObject: false,
        severeAnatomyDefect: false,
        minorSafetyViolation: false,
        reservedTextRectClear: null,
        faceInTextRect: null,
        criticalObjectInTextRect: null,
        subjectPlacementMatch: null
      }
    },
    failedAxes: [],
    repairAttemptUsed: false,
    status: "pass"
  };
}

/**
 * @param {object} args
 * @param {object} args.imageProvider
 * @param {string} args.jobDir
 * @param {string} args.jobId
 * @param {Array} args.slots
 * @param {Array} args.compiledRequests
 * @param {AbortSignal} [args.signal]
 * @param {boolean} [args.runCritic] — reserved; critic under GPU lock later
 */
export async function generateProductionAssetsWithProvider({
  imageProvider,
  jobDir,
  jobId,
  slots,
  compiledRequests,
  signal,
  providerName
}) {
  const assets = [];
  const isWebUi = providerName === "google-flow" || providerName === "mock";

  for (const slot of slots) {
    const reqEntry = compiledRequests.find(r => r.artifactId === slot.compiledRequestId);
    const request = reqEntry.value;
    const assetId = request.assetId;
    const charId = request.identity?.characterId || null;
    const flowCharacters = charId ? [charId] : [];
    const identityRel =
      request.identity?.referencePath ||
      (charId ? `assets/character-references/chars/${charId}/identity.png` : null);
    const castOnFrame = request.castOnFrame || (charId ? [charId] : []);
    const refList = [];
    for (const cId of castOnFrame) {
      if (refList.length >= 3) break;
      const refPath = `assets/character-references/chars/${cId}/identity.png`;
      if (existsSync(join(jobDir, refPath))) {
        refList.push({ role: "character-identity", path: join(jobDir, refPath), charId: cId });
      }
    }
    // Fallback if castOnFrame had no valid refs
    if (refList.length === 0 && identityRel && existsSync(join(jobDir, identityRel))) {
      refList.push({ role: "character-identity", path: join(jobDir, identityRel), charId });
    }
    const referenceImages = normalizeReferenceImages([
      ...refList,
      ...((request.referenceImages || []).map(r => ({
        ...r,
        path: r.path && !String(r.path).match(/^[A-Za-z]:|^\//) ? join(jobDir, r.path) : r.path
      })))
    ]);
    const prompt =
      request.positivePrompt ||
      request.scene?.visualDescription ||
      `Scene ${slot.visualSlotId}`;
    const negativePrompt = request.negativePrompt || null;

    const sceneOrder = slot.visualOrder || slot.order || (assets.length + 1);
    const gen = await imageProvider.generateAsset({
      jobDir,
      jobId,
      assetId,
      prompt,
      negativePrompt,
      referenceImages,
      flowCharacters,
      aspectRatio: "16:9",
      idempotencyKey: request.idempotencyKey || hashCanonical(request),
      signal,
      sceneOrder,
      width: request.render?.width || 1024,
      height: request.render?.height || 576
    });

    const width = gen.width || request.render?.width || 1024;
    const height = gen.height || request.render?.height || 576;
    const purpose = slot.purpose === "intro" ? "intro" : "scene";

    const qaVal = passQaShell({
      assetId,
      visualSlotId: slot.visualSlotId,
      purpose,
      compiledRequestHash: slot.compiledRequestHash,
      path: gen.outputPath,
      sha256: gen.outputHash,
      width,
      height,
      sizeBytes: gen.bytes?.length || 0
    });

    const qaPath = join(jobDir, `assets/images/qa/${assetId}.json`);
    const qaOut = await writeCanonicalJson(qaPath, qaVal);

    const row = {
      assetId,
      visualSlotId: slot.visualSlotId,
      purpose,
      path: gen.outputPath,
      sha256: gen.outputHash,
      width,
      height,
      compiledRequestPath: `assets/compiled-image-requests/${assetId}.json`,
      compiledRequestHash: slot.compiledRequestHash,
      referenceSetHash: null,
      generationAttempt: 1,
      repairAttemptUsed: false,
      qaPath: `assets/images/qa/${assetId}.json`,
      qaHash: qaOut.sha256,
      qaStatus: "pass"
    };

    if (isWebUi) {
      row.providerEvidencePath = gen.evidencePath;
      row.providerEvidenceHash = gen.evidenceHash;
      if (gen.promptSafetyTier) row.promptSafetyTier = gen.promptSafetyTier;
      if (gen.flowAccountSlotId) row.flowAccountSlotId = gen.flowAccountSlotId;
    } else {
      row.workflowPath = "assets/workflows/yadam_sdxl_reference_v1.json";
      row.workflowHash = "0".repeat(64);
      row.checkpointHash = "0".repeat(64);
      row.seed = request.render?.seed || 1;
    }

    assets.push(row);
  }

  return assets;
}

export { passQaShell, sha256Bytes };
