import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { generateProductionAssetsWithProvider } from "../../scripts/lib/yadam/images/provider-production.mjs";
import { K_WEBTOON_STYLE_BLOCK_SLIM } from "../../scripts/lib/yadam/images/style-lock.mjs";

test("provider-production uses exact request.positivePrompt without double-building style", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "test-provider-prod-"));
  try {
    const jobDir = join(tmpDir, "job-1");
    mkdirSync(join(jobDir, "assets/character-references/chars/char1"), { recursive: true });
    writeFileSync(join(jobDir, "assets/character-references/chars/char1/identity.png"), "fake png");

    const positivePrompt = `${K_WEBTOON_STYLE_BLOCK_SLIM}, @char1, front view, standing near wooden gate`;

    const compiledRequests = [
      {
        artifactId: "req-1",
        value: {
          assetId: "slot-1",
          positivePrompt,
          negativePrompt: "text, watermark",
          identity: {
            characterId: "char1",
            referencePath: "assets/character-references/chars/char1/identity.png"
          },
          castOnFrame: ["char1"]
        }
      }
    ];

    const slots = [
      { visualSlotId: "slot-1", compiledRequestId: "req-1", visualOrder: 1 }
    ];

    let capturedGenArgs = null;
    const mockProvider = {
      generateAsset: async (args) => {
        capturedGenArgs = args;
        return {
          ok: true,
          assetId: args.assetId,
          imagePath: "assets/visual-slots/slot-1/generated.png",
          model: "mock-model"
        };
      }
    };

    const res = await generateProductionAssetsWithProvider({
      imageProvider: mockProvider,
      jobDir,
      jobId: "job-1",
      slots,
      compiledRequests,
      providerName: "mock"
    });

    assert.equal(Array.isArray(res) && res.length === 1, true);
    assert.equal(capturedGenArgs.prompt, positivePrompt, "Must pass positivePrompt directly without re-wrapping");

    // Check style count (must be exactly 1)
    const matches = capturedGenArgs.prompt.match(/Korean color webtoon manhwa/g) || [];
    assert.equal(matches.length, 1, "Style block must appear exactly once");

  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("provider-production uploads full castOnFrame references (up to 3)", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "test-provider-cast-"));
  try {
    const jobDir = join(tmpDir, "job-2");
    mkdirSync(join(jobDir, "assets/character-references/chars/char1"), { recursive: true });
    mkdirSync(join(jobDir, "assets/character-references/chars/char2"), { recursive: true });
    writeFileSync(join(jobDir, "assets/character-references/chars/char1/identity.png"), "fake png 1");
    writeFileSync(join(jobDir, "assets/character-references/chars/char2/identity.png"), "fake png 2");

    const compiledRequests = [
      {
        artifactId: "req-2",
        value: {
          assetId: "slot-2",
          positivePrompt: "Image 1 is char1. Image 2 is char2. Two men talking.",
          negativePrompt: "text",
          castOnFrame: ["char1", "char2"]
        }
      }
    ];

    const slots = [
      { visualSlotId: "slot-2", compiledRequestId: "req-2", visualOrder: 1 }
    ];

    let capturedGenArgs = null;
    const mockProvider = {
      generateAsset: async (args) => {
        capturedGenArgs = args;
        return {
          ok: true,
          assetId: args.assetId,
          imagePath: "assets/visual-slots/slot-2/generated.png",
          model: "mock-model"
        };
      }
    };

    await generateProductionAssetsWithProvider({
      imageProvider: mockProvider,
      jobDir,
      jobId: "job-2",
      slots,
      compiledRequests,
      providerName: "mock"
    });

    assert.equal(capturedGenArgs.referenceImages.length, 2, "Must upload 2 reference images for 2 castOnFrame characters");
    assert.equal(capturedGenArgs.referenceImages[0].charId, "char1");
    assert.equal(capturedGenArgs.referenceImages[1].charId, "char2");

  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
