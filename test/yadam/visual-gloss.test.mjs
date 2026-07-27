import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getJobVisualGloss, resolveJobVisualGlossMap } from "../../scripts/lib/yadam/images/visual-gloss-service.mjs";
import { sanitizeVisualPromptText } from "../../scripts/lib/yadam/images/prompt-compiler.mjs";

test("resolveJobVisualGlossMap prioritizes per-job visual-gloss.json over fallback KO_VISUAL_GLOSS", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "test-visual-gloss-"));
  try {
    const jobDir = join(tmpDir, "job-gloss");
    mkdirSync(join(jobDir, "planning"), { recursive: true });

    const jobGloss = {
      schemaVersion: "1.0.0",
      entries: [
        ["달빛 나루터", "moonlit river ferry dock"],
        ["은장도", "ornate silver dagger"]
      ]
    };
    writeFileSync(join(jobDir, "planning/visual-gloss.json"), JSON.stringify(jobGloss, null, 2));

    const map = await resolveJobVisualGlossMap(jobDir);
    assert.equal(map.find(([k]) => k === "달빛 나루터")[1], "moonlit river ferry dock");

    const raw = "달빛 나루터에서 은장도를 들고 세워진 마당";
    const sanitized = sanitizeVisualPromptText(raw, { jobVisualGloss: map });

    assert.equal(sanitized.includes("moonlit river ferry dock"), true);
    assert.equal(sanitized.includes("ornate silver dagger"), true);

  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("resolveJobVisualGlossMap falls back cleanly when visual-gloss.json does not exist", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "test-visual-gloss-empty-"));
  try {
    const jobDir = join(tmpDir, "job-empty");
    const map = await resolveJobVisualGlossMap(jobDir);
    assert.equal(Array.isArray(map), true);
    assert.equal(map.length > 0, true, "Must return fallback KO_VISUAL_GLOSS");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("resolveSettingLock uses job visual-gloss for unregistered location names", async () => {
  const { resolveSettingLock } = await import("../../scripts/lib/yadam/images/scene-visual-binding.mjs");
  const jobGloss = [
    ["달빛 나루터", "moonlit river ferry dock with wooden pier"],
    ["은장도", "ornate silver dagger"]
  ];
  const lock = resolveSettingLock({
    narrativeText: "달빛 나루터에서 배가 도착했다.",
    locations: [{ locationId: "location:dabbit", name: "달빛 나루터" }],
    blockId: "block-gloss-1",
    jobVisualGloss: jobGloss
  });
  assert.equal(lock.locationSource, "visual_gloss");
  assert.match(lock.location, /moonlit river ferry dock/i);
  assert.equal(lock.locationName, "달빛 나루터");
});

test("resolveSettingLock still uses hard LOCATION_ENGLISH_GLOSS when present", async () => {
  const { resolveSettingLock } = await import("../../scripts/lib/yadam/images/scene-visual-binding.mjs");
  const lock = resolveSettingLock({
    narrativeText: "산아래마을 골목으로 들어섰다.",
    locations: [{ locationId: "location:village", name: "산아래마을" }],
    blockId: "block-hard-1",
    jobVisualGloss: [["산아래마을", "should not win over hard gloss"]]
  });
  assert.equal(lock.locationSource, "bible");
  assert.match(lock.location, /foothill village/i);
});
