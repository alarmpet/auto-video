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
