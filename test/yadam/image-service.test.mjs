import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { hashCanonical, sha256Bytes } from "../../scripts/lib/pipeline/canonical-json.mjs";
import { validateSchema } from "../../scripts/lib/pipeline/schema-registry.mjs";
import { generateProductionImages } from "../../scripts/lib/yadam/image-service.mjs";
import { loadImageStackLock } from "../../scripts/lib/yadam/images/model-lock.mjs";
import { writeProvisionalReferenceSet, loadReferencePointer, promoteApprovedReferenceSet } from "../../scripts/lib/yadam/images/reference-store.mjs";

const workspaceRoot = process.cwd();
const H = "0".repeat(64);
const PASS_SCORES = { contextMatch: 8, focalCharacterMatch: 8, eraWardrobeMatch: 8, colorStyleMatch: 8 };

function passFlags(purpose) {
  const thumbnail = purpose === "thumbnail-background";
  return {
    requiredFocalSubjectPresent: true,
    unexpectedFocalSubject: false,
    readableText: false,
    watermark: false,
    modernObject: false,
    severeAnatomyDefect: false,
    minorSafetyViolation: false,
    reservedTextRectClear: thumbnail ? true : null,
    faceInTextRect: thumbnail ? false : null,
    criticalObjectInTextRect: thumbnail ? false : null,
    subjectPlacementMatch: thumbnail ? true : null
  };
}

async function qaPng(width, height) {
  const channels = 4;
  const data = Buffer.alloc(width * height * channels);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    data[pixel * channels] = 90 + (pixel % 120);
    data[pixel * channels + 1] = 55 + (pixel % 100);
    data[pixel * channels + 2] = 120 + (pixel % 110);
    data[pixel * channels + 3] = 255;
  }
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}

async function seedProductionJob(label) {
  const root = await mkdtemp(join(tmpdir(), `${label}-`));
  const jobId = `job-${label}`;
  const jobDir = join(root, "exports", jobId);
  await mkdir(join(jobDir, "assets", "audio"), { recursive: true });
  await mkdir(join(jobDir, "assets", "character-references"), { recursive: true });
  await mkdir(join(jobDir, "approvals"), { recursive: true });
  await mkdir(join(jobDir, "quarantine"), { recursive: true });
  await mkdir(join(jobDir, "previews"), { recursive: true });
  await mkdir(join(jobDir, "script", "coverage"), { recursive: true });
  await mkdir(join(jobDir, "script"), { recursive: true });

  const approvalPath = "approvals/approval-2-r001.json";
  await writeFile(join(jobDir, "request.json"), JSON.stringify({ jobId, profileId: "yadam" }));
  await writeFile(join(jobDir, "pipeline-state.json"), JSON.stringify({
    schemaVersion: "1.0.0",
    jobId,
    status: "pending",
    durationRepairAttemptsUsed: 0,
    history: []
  }));

  const coveragePath = "script/coverage/visual-r001.json";
  const coverageBytes = Buffer.from(`${JSON.stringify({ schemaVersion: "1.0.0", status: "pass" })}\n`);
  await writeFile(join(jobDir, coveragePath), coverageBytes);
  await writeFile(join(jobDir, "artifact-manifest.json"), JSON.stringify({
    schemaVersion: "1.0.0",
    jobId,
    artifacts: [{
      artifactId: "seed-visual-coverage",
      logicalRole: "yadam.coverage.visual",
      path: coveragePath,
      sha256: sha256Bytes(coverageBytes),
      schemaVersion: "1.0.0",
      producerStage: "test-seed",
      gateStatus: "pass",
      dependencyHashes: {},
      dependencyKinds: {},
      dependencyOwners: {},
      history: []
    }]
  }));

  await writeFile(join(jobDir, "script", "script-scenes.json"), JSON.stringify({ scenes: [] }));
  await writeFile(join(jobDir, "script", "final.txt"), "approved narration");
  await writeFile(join(jobDir, approvalPath), JSON.stringify({
    artifacts: [
      { logicalRole: "yadam.script.scenes", path: "script/script-scenes.json", sha256: H },
      { logicalRole: "yadam.script.final_text", path: "script/final.txt", sha256: H }
    ]
  }));
  await writeFile(join(jobDir, "approvals", "current-approval-2.json"), JSON.stringify({
    status: "valid",
    path: approvalPath,
    approvedArtifactSetHash: H
  }));

  const scene = {
    sceneId: "scene-0001",
    segmentId: "segment-01",
    order: 1,
    sourceHash: H,
    ttsNormalizedHash: "1".repeat(64),
    ttsOptionsHash: "2".repeat(64),
    normalizedWavPath: "assets/audio/normalized/scene-0001.wav",
    normalizedWavHash: "3".repeat(64),
    durationSeconds: 5,
    startSeconds: 0,
    endSeconds: 5
  };
  const segment = { segmentId: "segment-01", plannedDurationSeconds: 5, measuredAudioSeconds: 5, startSeconds: 0, endSeconds: 5 };
  const slot = {
    visualSlotId: "visual-slot-0001",
    visualOrder: 1,
    segmentId: "segment-01",
    sourceSceneIds: ["scene-0001"],
    primarySceneId: "scene-0001",
    startSeconds: 0,
    endSeconds: 5,
    durationSeconds: 5,
    timingBand: "intro",
    extendedHold: false,
    holdReason: null,
    purpose: "intro"
  };
  await writeFile(join(jobDir, "assets", "audio", "audio-manifest.json"), JSON.stringify({
    measuredAudioSeconds: 5,
    acceptedRangeSeconds: { minimum: 4, maximum: 6 }
  }));
  await writeFile(join(jobDir, "assets", "audio", "audio-timeline.json"), JSON.stringify({ scenes: [scene], segments: [segment] }));
  await writeFile(join(jobDir, "render-plan-input.json"), JSON.stringify({ visualSlots: [slot] }));
  await writeFile(join(jobDir, "assets", "character-references", "current-reference-set.json"), JSON.stringify({
    schemaVersion: "1.0.0",
    status: "approved",
    referenceSetPath: "assets/character-references/reference-set-r001.json",
    referenceSetHash: "4".repeat(64),
    approvalRevisionPath: approvalPath,
    approvalRevisionHash: "5".repeat(64)
  }));

  return { root, jobDir };
}

function productionProfile() {
  return {
    visual: {
      legacyUniformBody30s: true,
      maxSlots: 2,
      intro: { endSeconds: 60, minSlotSeconds: 5, targetSlotSeconds: 6, maxSlotSeconds: 7 },
      body: { minSlotSeconds: 20, targetSlotSeconds: 30, maxSlotSeconds: 40 },
      qa: { sourceColorPixelRatioMin: 0.1, contextMin: 7, identityMin: 6, eraWardrobeMin: 7, colorStyleMin: 7 }
    }
  };
}

async function productionOptions(critic) {
  const lockSnapshot = await loadImageStackLock(workspaceRoot);
  return {
    critic,
    provider: "mock",
    profile: productionProfile(),
    hostConfig: { comfyui: { baseUrl: "http://127.0.0.1:8188" }, ollama: { baseUrl: "http://127.0.0.1:11434" } },
    mockPng: await qaPng(1024, 576),
    thumbnailPng: await qaPng(1280, 720),
    prepareImageOperationLockImpl: async () => ({ lockSnapshot, preflight: { ready: true }, critic })
  };
}

test("approval promotes a pointer without changing reference pixels or set hash", async () => {
  const jobDir = await mkdtemp(join(tmpdir(), "reference-set-"));
  await mkdir(join(jobDir, "assets", "character-references"), { recursive: true });
  const primaryPath = join(jobDir, "assets", "character-references", "primary.png");
  await writeFile(primaryPath, Buffer.from("approved-pixels"));
  await writeFile(join(jobDir, "artifact-manifest.json"), JSON.stringify({ schemaVersion: "1.0.0", jobId: "job-001", artifacts: [] }));
  
  const reference = {
    characterId: "char-1",
    variantId: "base",
    appearanceAnchors: ["round face"],
    wardrobeAnchors: ["blue hanbok"],
    primaryPath,
    primarySha256: "a95a889d40c037699a5336e59b3b7df6785a5c33d6ab8c54b1209f23b205a10c", // approved-pixels sha256
    width: 768,
    height: 1024,
    seed: 7,
    checkpointHash: "a".repeat(64),
    workflowHash: "b".repeat(64),
    compiledRequestId: "compiled-image-request-ref-char-1-base-primary",
    compiledRequestHash: "c".repeat(64),
    derived: []
  };

  const semanticHash = hashCanonical([{ characterId: reference.characterId, variantId: reference.variantId, appearanceAnchors: reference.appearanceAnchors, wardrobeAnchors: reference.wardrobeAnchors }]);
  const provisional = await writeProvisionalReferenceSet({
    jobDir,
    jobId: "job-001",
    revision: 1,
    createdAt: "2026-07-16T00:00:00.000Z",
    references: [reference],
    dependencies: {
      storyBibleHash: "d".repeat(64),
      semanticHash,
      referenceWorkflowHash: reference.workflowHash,
      conditionedWorkflowHash: "e".repeat(64),
      checkpointHash: reference.checkpointHash,
      clipVisionHash: "f".repeat(64),
      ipAdapterHash: "1".repeat(64)
    }
  });

  const before = await readFile(primaryPath);
  const approvalRevisionPath = "approvals/approval-2-r001.json";
  const approvalPath = join(jobDir, approvalRevisionPath);
  await mkdir(join(jobDir, "approvals"), { recursive: true });
  
  const mockApproval = {
    revision: 1,
    approvedArtifactSetHash: "0".repeat(64),
    artifacts: [
      { logicalRole: "yadam.character.reference-set", sha256: provisional.referenceSetHash }
    ]
  };
  await writeFile(approvalPath, JSON.stringify(mockApproval));

  const approved = await promoteApprovedReferenceSet({ jobDir, approvalRevisionPath });
  assert.equal(approved.referenceSetHash, provisional.referenceSetHash);
  assert.equal((await loadReferencePointer(jobDir)).status, "approved");
  assert.deepEqual(await readFile(primaryPath), before);
});

test("production image generation routes a bound critic digest change to needs_review without pass evidence", async () => {
  const { jobDir } = await seedProductionJob("production-critic-mismatch");
  const lock = await loadImageStackLock(workspaceRoot);
  let calls = 0;
  const critic = {
    async inspect({ request }) {
      calls += 1;
      if (calls === 1) {
        return {
          status: "provenance_mismatch",
          model: lock.ollamaModelLockSnapshot.model,
          modelDigest: lock.ollamaModelLockSnapshot.digest,
          responseHash: null,
          errorCode: "ollama_model_changed"
        };
      }
      return {
        status: "ok",
        model: lock.ollamaModelLockSnapshot.model,
        modelDigest: lock.ollamaModelLockSnapshot.digest,
        responseHash: "6".repeat(64),
        value: { scores: PASS_SCORES, flags: passFlags(request.purpose) }
      };
    }
  };

  const result = await generateProductionImages({ jobDir }, await productionOptions(critic));
  assert.equal(result.status, "needs_review");
  assert.equal(result.errorCode, "ollama_model_changed");
  assert.equal(calls, 2, "one scene and one thumbnail critic checkpoint");

  const report = JSON.parse(await readFile(join(jobDir, "assets", "visual-qa-report.json"), "utf8"));
  assert.equal(report.status, "needs_review");
  assert.equal(report.modelDigest, lock.ollamaModelLockSnapshot.digest);
  await assert.doesNotReject(validateSchema(join(workspaceRoot, "schemas", "yadam", "visual-qa-report.schema.json"), report));
  const manifest = JSON.parse(await readFile(join(jobDir, "artifact-manifest.json"), "utf8"));
  assert.equal(manifest.artifacts.some(entry => entry.logicalRole === "yadam.image.visual-qa" && entry.gateStatus === "pass"), false);
  assert.equal(manifest.artifacts.some(entry => entry.logicalRole === "yadam.image.asset-manifest" && entry.gateStatus === "pass"), false);
  const state = JSON.parse(await readFile(join(jobDir, "pipeline-state.json"), "utf8"));
  assert.equal(state.status, "needs_review");
  assert.equal(state.history.some(entry => entry.stage === "IMAGES_PASSED" && entry.to === "pass"), false);
});

test("production image generation persists the bound digest in schema-valid passing QA", async () => {
  const { jobDir } = await seedProductionJob("production-critic-pass");
  const lock = await loadImageStackLock(workspaceRoot);
  let calls = 0;
  const critic = {
    async inspect({ request }) {
      calls += 1;
      return {
        status: "ok",
        model: lock.ollamaModelLockSnapshot.model,
        modelDigest: lock.ollamaModelLockSnapshot.digest,
        responseHash: "7".repeat(64),
        value: { scores: PASS_SCORES, flags: passFlags(request.purpose) }
      };
    }
  };

  await generateProductionImages({ jobDir }, await productionOptions(critic));
  assert.equal(calls, 2, "one scene and one thumbnail critic checkpoint");
  const report = JSON.parse(await readFile(join(jobDir, "assets", "visual-qa-report.json"), "utf8"));
  assert.equal(report.status, "pass");
  assert.equal(report.modelDigest, lock.ollamaModelLockSnapshot.digest);
  await assert.doesNotReject(validateSchema(join(workspaceRoot, "schemas", "yadam", "visual-qa-report.schema.json"), report));
  for (const asset of report.assets) {
    const assetQa = JSON.parse(await readFile(join(jobDir, asset.qaPath), "utf8"));
    assert.equal(assetQa.critic.modelDigest, lock.ollamaModelLockSnapshot.digest);
    await assert.doesNotReject(validateSchema(join(workspaceRoot, "schemas", "yadam", "visual-asset-qa.schema.json"), assetQa));
  }
  const manifest = JSON.parse(await readFile(join(jobDir, "artifact-manifest.json"), "utf8"));
  assert.equal(manifest.artifacts.some(entry => entry.logicalRole === "yadam.image.visual-qa" && entry.gateStatus === "pass"), true);
  const state = JSON.parse(await readFile(join(jobDir, "pipeline-state.json"), "utf8"));
  assert.equal(state.history.some(entry => entry.stage === "IMAGES_PASSED" && entry.to === "pass"), true);
});
