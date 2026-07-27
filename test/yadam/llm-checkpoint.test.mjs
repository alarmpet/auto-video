import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCheckpointKey, loadValidatedCheckpoint, writeLlmCheckpoint } from "../../scripts/lib/pipeline/llm-checkpoint.mjs";

const BASE_IDENTITY = {
  jobId: "job-a", stageId: "segment_repair", targetId: "ep01-s001:2",
  route: "ollama_repair", modelDigest: "d".repeat(64),
  promptHash: "p".repeat(64), schemaHash: "s".repeat(64), runnerVersion: "1.0.0"
};
const VALID_RESULT = { ...BASE_IDENTITY, payload: { value: { repairedText: "text" }, model: "gemma4:12b" } };

async function tempJobDir() {
  return mkdtemp(join(tmpdir(), "llm-checkpoint-"));
}

test("an interrupted parent resumes from a validated checkpoint without repeating the model call", async () => {
  const jobDir = await tempJobDir();
  await writeLlmCheckpoint(jobDir, VALID_RESULT);

  let calls = 0;
  const runModel = async () => { calls += 1; return { payload: { value: { repairedText: "should not run" } } }; };

  const resumed = await loadValidatedCheckpoint(jobDir, BASE_IDENTITY, {
    validateSchema: () => true,
    validateQuality: () => ({ pass: true })
  });
  const result = resumed ? resumed : await runModel();

  assert.equal(calls, 0);
  assert.deepEqual(result.payload, VALID_RESULT.payload);
  assert.equal(result.cacheHit, true);
});

test("writeLlmCheckpoint fsyncs an atomic file that is immediately readable", async () => {
  const jobDir = await tempJobDir();
  const { path, checkpointKey } = await writeLlmCheckpoint(jobDir, VALID_RESULT);
  assert.equal(checkpointKey, buildCheckpointKey(BASE_IDENTITY));
  const row = JSON.parse(await readFile(path, "utf8"));
  assert.equal(row.checkpointKey, checkpointKey);
  assert.deepEqual(row.payload, VALID_RESULT.payload);
});

test("a missing checkpoint is a clean miss, not an error", async () => {
  const jobDir = await tempJobDir();
  const result = await loadValidatedCheckpoint(jobDir, BASE_IDENTITY, { validateSchema: () => true, validateQuality: () => ({ pass: true }) });
  assert.equal(result, null);
});

for (const [label, patch] of [
  ["a stale prompt hash", { promptHash: "x".repeat(64) }],
  ["a stale schema hash", { schemaHash: "x".repeat(64) }],
  ["a stale model digest", { modelDigest: "x".repeat(64) }],
  ["a stale runner version", { runnerVersion: "0.9.0" }],
  ["a stale route", { route: "codex_repair" }],
  ["a different target", { targetId: "ep01-s001:9" }],
  ["a different stage", { stageId: "other_stage" }],
  ["a different job", { jobId: "job-b" }]
]) {
  test(`${label} is a cache miss — evidence stays on disk but is never promoted`, async () => {
    const jobDir = await tempJobDir();
    await writeLlmCheckpoint(jobDir, VALID_RESULT);
    const result = await loadValidatedCheckpoint(jobDir, { ...BASE_IDENTITY, ...patch }, {
      validateSchema: () => true, validateQuality: () => ({ pass: true })
    });
    assert.equal(result, null);
    const rows = (await readFile(join(jobDir, "logs", "llm-checkpoints", `${buildCheckpointKey(BASE_IDENTITY)}.json`), "utf8"));
    assert.ok(rows.length > 0, "original checkpoint evidence remains on disk");
  });
}

test("a checkpoint that fails current schema validation is a cache miss, never promoted", async () => {
  const jobDir = await tempJobDir();
  await writeLlmCheckpoint(jobDir, VALID_RESULT);
  const result = await loadValidatedCheckpoint(jobDir, BASE_IDENTITY, {
    validateSchema: () => false,
    validateQuality: () => ({ pass: true })
  });
  assert.equal(result, null);
});

test("a checkpoint that fails current quality validation is a cache miss, never promoted", async () => {
  const jobDir = await tempJobDir();
  await writeLlmCheckpoint(jobDir, VALID_RESULT);
  const result = await loadValidatedCheckpoint(jobDir, BASE_IDENTITY, {
    validateSchema: () => true,
    validateQuality: () => ({ pass: false })
  });
  assert.equal(result, null);
});

test("writeLlmCheckpoint requires an object payload", async () => {
  const jobDir = await tempJobDir();
  await assert.rejects(writeLlmCheckpoint(jobDir, { ...BASE_IDENTITY, payload: null }), error => error.code === "llm_checkpoint_value_invalid");
  await assert.rejects(writeLlmCheckpoint(jobDir, { ...BASE_IDENTITY }), error => error.code === "llm_checkpoint_value_invalid");
});

test("different identities produce different checkpoint keys and never collide", async () => {
  const jobDir = await tempJobDir();
  await writeLlmCheckpoint(jobDir, VALID_RESULT);
  const other = { ...VALID_RESULT, targetId: "ep01-s001:3", payload: { value: { repairedText: "other" } } };
  await writeLlmCheckpoint(jobDir, other);

  const first = await loadValidatedCheckpoint(jobDir, BASE_IDENTITY, { validateSchema: () => true, validateQuality: () => ({ pass: true }) });
  const second = await loadValidatedCheckpoint(jobDir, { ...BASE_IDENTITY, targetId: "ep01-s001:3" }, { validateSchema: () => true, validateQuality: () => ({ pass: true }) });
  assert.deepEqual(first.payload, VALID_RESULT.payload);
  assert.deepEqual(second.payload, other.payload);
});
