import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspectJob, formatInspectReport } from "../../scripts/lib/yadam/inspect-service.mjs";

test("inspectJob parses full job correctly for all targets", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "test-inspect-full-"));
  try {
    const jobDir = join(tmpDir, "job-full");
    mkdirSync(join(jobDir, "script"), { recursive: true });
    mkdirSync(join(jobDir, "planning"), { recursive: true });
    mkdirSync(join(jobDir, "assets/character-references/chars/char-01"), { recursive: true });
    mkdirSync(join(jobDir, "assets/compiled-image-requests"), { recursive: true });

    writeFileSync(join(jobDir, "pipeline-state.json"), JSON.stringify({
      schemaVersion: "1.0.0",
      jobId: "job-full-123",
      status: "pass",
      history: [{ stage: "FINAL_QA_PASSED", to: "completed", at: "2026-07-23T12:00:00Z" }]
    }));

    writeFileSync(join(jobDir, "request.json"), JSON.stringify({
      schemaVersion: "1.0.0",
      jobId: "job-full-123",
      profileId: "yadam",
      targetMinutes: 10,
      source: { kind: "script", value: "테스트 주제" }
    }));

    writeFileSync(join(jobDir, "script/final.txt"), "석주가 나루터에 섰다.\n명규가 장부방을 나선다.");
    writeFileSync(join(jobDir, "script/script-scenes.json"), JSON.stringify({
      schemaVersion: "1.0.0",
      scenes: [
        { sceneId: "scene-0001", sourceText: "석주가 나루터에 섰다.", ttsNormalizedText: "석주가 나루터에 섰다." },
        { sceneId: "scene-0002", sourceText: "명규가 장부방을 나선다.", ttsNormalizedText: "명규가 장부방을 나선다." }
      ]
    }));

    writeFileSync(join(jobDir, "script/qa-report.json"), JSON.stringify({
      schemaVersion: "1.0.0",
      gateStatus: "pass",
      checks: [{ name: "dialogue_ratio", passed: true, details: "dialogue ratio 40%" }]
    }));

    writeFileSync(join(jobDir, "planning/story-bible.json"), JSON.stringify({
      schemaVersion: "1.0.0",
      characters: [
        { id: "char-01", name: "석주", englishName: "Seokju", gender: "male", description: "Joseon commoner" }
      ]
    }));

    writeFileSync(join(jobDir, "assets/character-references/current-reference-set.json"), JSON.stringify({
      schemaVersion: "1.0.0",
      jobId: "job-full-123",
      revision: 1,
      references: [
        {
          characterId: "char-01",
          variantId: "default",
          appearanceAnchors: ["30s Korean man", "sharp jawline"],
          wardrobeAnchors: ["deep navy blue robe"],
          primaryPath: "assets/character-references/chars/char-01/identity.png",
          primarySha256: "0".repeat(64),
          width: 1024, height: 1024, seed: 42,
          checkpointHash: "0".repeat(64), workflowHash: "0".repeat(64), compiledRequestHash: "0".repeat(64),
          derived: []
        }
      ]
    }));

    writeFileSync(join(jobDir, "assets/compiled-image-requests/slot-0001.json"), JSON.stringify({
      schemaVersion: "1.0.0",
      assetId: "slot-0001",
      positivePrompt: "Joseon foothill village, Seokju standing still",
      negativePrompt: "low quality, bad anatomy",
      castOnFrame: [{ characterId: "char-01", label: "Image 1" }],
      composition: { shotSize: "establishing", cameraAngle: "eye-level" }
    }));

    writeFileSync(join(jobDir, "render-plan.json"), JSON.stringify({
      schemaVersion: "1.0.0",
      visualSlots: [
        { visualSlotId: "slot-0001", primarySceneId: "scene-0001", startSeconds: 0, endSeconds: 15, durationSeconds: 15 }
      ]
    }));

    const result = await inspectJob(jobDir, { target: "all" });

    assert.equal(result.ok, true);
    assert.equal(result.jobId, "job-full-123");
    assert.equal(result.stageHints.hasScript, true);
    assert.equal(result.stageHints.hasStoryBible, true);
    assert.equal(result.stageHints.hasReferenceSet, true);

    assert.equal(result.script.finalText.includes("석주가 나루터에 섰다"), true);
    assert.equal(result.script.scenes.length, 2);

    assert.equal(result.characters.list.length, 1);
    assert.equal(result.characters.list[0].englishName, "Seokju");
    assert.equal(result.characters.list[0].appearanceAnchors.includes("sharp jawline"), true);

    assert.equal(result.scenes.slots.length, 1);
    assert.equal(result.scenes.slots[0].positivePrompt.includes("Seokju standing still"), true);

    const prettyText = formatInspectReport({ result, target: "summary", format: "text" });
    assert.equal(typeof prettyText, "string");
    assert.equal(prettyText.includes("job-full-123"), true);

  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("inspectJob handles partial job without throwing", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "test-inspect-partial-"));
  try {
    const jobDir = join(tmpDir, "job-partial");
    mkdirSync(jobDir, { recursive: true });

    writeFileSync(join(jobDir, "pipeline-state.json"), JSON.stringify({
      schemaVersion: "1.0.0",
      jobId: "job-partial-456",
      status: "running",
      history: []
    }));

    const result = await inspectJob(jobDir, { target: "summary" });
    assert.equal(result.ok, true);
    assert.equal(result.jobId, "job-partial-456");
    assert.equal(result.stageHints.hasScript, false);
    assert.equal(result.stageHints.hasReferenceSet, false);
    assert.equal(result.missingArtifacts.length > 0, true);
    assert.equal(result.script, null);
    assert.equal(result.characters, null);
    assert.equal(result.scenes, null);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("route pattern matching correctly distinguishes inspect from generic jobId", () => {
  const inspectPattern = /^\/api\/jobs\/([^\/]+)\/inspect$/;
  const filePattern = /^\/api\/jobs\/([^\/]+)\/file$/;

  const m1 = "/api/jobs/job-123/inspect".match(inspectPattern);
  assert.notEqual(m1, null);
  assert.equal(m1[1], "job-123");

  const m2 = "/api/jobs/job-123/file".match(filePattern);
  assert.notEqual(m2, null);
  assert.equal(m2[1], "job-123");

  const m3 = "/api/jobs/inspect".match(inspectPattern);
  assert.equal(m3, null); // Does not match generic jobId route
});
