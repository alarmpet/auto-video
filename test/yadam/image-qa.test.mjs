import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { inspectPng } from "../../scripts/lib/yadam/images/raster-inspector.mjs";
import { decideCritic, evaluateVisualQa } from "../../scripts/lib/yadam/images/visual-qa.mjs";
import { validateSchema } from "../../scripts/lib/pipeline/schema-registry.mjs";
import sharp from "sharp";

const VALID_RESULT = {
  scores: { contextMatch: 8, focalCharacterMatch: 7, eraWardrobeMatch: 8, colorStyleMatch: 8 },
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
};

async function coloredPng(width = 1024, height = 576) {
  const channels = 4;
  const data = Buffer.alloc(width * height * channels);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    data[pixel * channels] = 128 + (pixel % 120);
    data[pixel * channels + 1] = 64 + (pixel % 120);
    data[pixel * channels + 2] = 96 + (pixel % 120);
    data[pixel * channels + 3] = 255;
  }
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}

test("raster inspector accepts exact colored PNG", async () => {
  const bytes = await coloredPng();
  const result = await inspectPng({ assetId: "slot-001", bytes, expectedWidth: 1024, expectedHeight: 576, colorPixelRatioMin: 0.1, duplicateOwners: new Map() });
  assert.equal(result.status, "pass");
  assert.equal(result.width, 1024);
  assert.equal(result.height, 576);
  assert.equal(result.failures.length, 0);
});

test("another asset cannot reuse identical pixels", async () => {
  const bytes = await coloredPng();
  const first = await inspectPng({ assetId: "slot-001", bytes, expectedWidth: 1024, expectedHeight: 576, colorPixelRatioMin: 0.1, duplicateOwners: new Map() });
  const duplicateOwners = new Map([[first.sha256, "slot-000"]]);
  const result = await inspectPng({ assetId: "slot-001", bytes, expectedWidth: 1024, expectedHeight: 576, colorPixelRatioMin: 0.1, duplicateOwners });
  assert.deepEqual(result.failures, ["duplicate_pixels"]);
});

test("decideCritic checks thresholds and flags correctly", () => {
  const thresholds = { contextMin: 7, identityMin: 6, eraWardrobeMin: 7, colorStyleMin: 7 };
  const mockRequest = { identity: { characterId: "char" }, purpose: "scene" };
  const mockResult = {
    status: "ok",
    value: VALID_RESULT
  };
  const dec = decideCritic({ request: mockRequest, result: mockResult, thresholds });
  assert.equal(dec.status, "pass");
});

test("visual QA preserves critic digest provenance and never accepts a mismatch result", async () => {
  const bytes = await coloredPng();
  const modelDigest = "a".repeat(64);
  const base = {
    asset: { assetId: "slot-001", visualSlotId: "slot-001", bytes },
    request: {
      visualSlotId: "slot-001",
      render: { width: 1024, height: 576 },
      identity: { characterId: "char" },
      purpose: "scene"
    },
    referenceBytes: [],
    duplicateOwners: new Map(),
    profile: {
      visual: {
        qa: {
          sourceColorPixelRatioMin: 0.1,
          contextMin: 7,
          identityMin: 6,
          eraWardrobeMin: 7,
          colorStyleMin: 7
        }
      }
    },
    repairAttemptUsed: false
  };
  const accepted = await evaluateVisualQa({
    ...base,
    critic: { async inspect() { return { status: "ok", model: "gemma4:12b", modelDigest, responseHash: "b".repeat(64), value: VALID_RESULT }; } }
  });
  assert.equal(accepted.status, "pass");
  assert.equal(accepted.critic.modelDigest, modelDigest);

  const rejected = await evaluateVisualQa({
    ...base,
    critic: { async inspect() { return { status: "provenance_mismatch", model: "gemma4:12b", modelDigest, errorCode: "vision_model_digest_mismatch" }; } }
  });
  assert.equal(rejected.status, "needs_review");
  assert.equal(rejected.repairAllowed, false);
  assert.equal(rejected.critic.modelDigest, modelDigest);
  assert.equal(rejected.critic.responseHash, null);

  const qaBase = {
    schemaVersion: "1.0.0",
    assetId: "slot-001",
    visualSlotId: "slot-001",
    purpose: "scene",
    attempt: 1,
    compiledRequestHash: "c".repeat(64),
    asset: { path: "assets/slot-001.png", sha256: "d".repeat(64), width: 1024, height: 576 },
    deterministic: Object.fromEntries([
      "status",
      "format",
      "sizeBytes",
      "meanLuminance",
      "luminanceStdDev",
      "visiblePixelRatio",
      "colorPixelRatio",
      "failures"
    ].map(key => [key, accepted.deterministic[key]])),
    failedAxes: [],
    repairAttemptUsed: false
  };
  const schemaPath = join(process.cwd(), "schemas", "yadam", "visual-asset-qa.schema.json");
  await assert.doesNotReject(validateSchema(schemaPath, { ...qaBase, critic: accepted.critic, status: "pass" }));
  await assert.doesNotReject(validateSchema(schemaPath, {
    ...qaBase,
    critic: rejected.critic,
    failedAxes: rejected.failedAxes,
    status: "needs_review"
  }));
});
