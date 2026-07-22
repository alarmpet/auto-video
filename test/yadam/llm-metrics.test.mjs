import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordLlmAttempt, summarizeLlmMetrics } from "../../scripts/lib/pipeline/llm-metrics.mjs";

test("metrics preserve unavailable tokens as null and append one row", async () => {
  const jobDir = await mkdtemp(join(tmpdir(), "llm-metrics-"));
  try {
    await recordLlmAttempt(jobDir, {
      jobId: "job-1", stageId: "segment_drafts.segment-01", attempt: 1,
      engineId: "codex-cli", model: "gpt-5.6-sol", reasoningEffort: "medium",
      policyTier: "standard", inputChars: 100, outputChars: 30,
      durationMs: 20, outcome: "pass", executionKey: "x"
    });
    const rows = (await readFile(join(jobDir, "logs", "llm-metrics.jsonl"), "utf8"))
      .trim().split("\n").map(JSON.parse);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].inputTokens, null);
    assert.equal(rows[0].outputTokens, null);
    assert.equal(rows[0].tokenCountSource, "unavailable");
    assert.deepEqual(summarizeLlmMetrics(rows), {
      attempts: 1, cacheHits: 0, inputChars: 100, outputChars: 30,
      inputTokens: null, outputTokens: null, durationMs: 20, failures: 0
    });
  } finally {
    await rm(jobDir, { recursive: true, force: true });
  }
});

test("metrics reject duplicate attempt identity", async () => {
  const jobDir = await mkdtemp(join(tmpdir(), "llm-metrics-dupe-"));
  const row = { jobId: "j", stageId: "s", attempt: 1, engineId: "codex-cli", model: "m",
    reasoningEffort: "low", policyTier: "economy", inputChars: 1, outputChars: 1,
    durationMs: 1, outcome: "pass", executionKey: "x" };
  try {
    await recordLlmAttempt(jobDir, row);
    await assert.rejects(recordLlmAttempt(jobDir, row), err => err.code === "llm_metric_duplicate");
  } finally {
    await rm(jobDir, { recursive: true, force: true });
  }
});

test("metric identity is (jobId, stageId, targetId, attempt) — different targets never collide", async () => {
  const jobDir = await mkdtemp(join(tmpdir(), "llm-metrics-target-"));
  const base = { jobId: "j", stageId: "segment_repair", attempt: 1, engineId: "ollama-text", model: "gemma4:12b",
    reasoningEffort: "medium", policyTier: "standard", inputChars: 1, outputChars: 1,
    durationMs: 1, outcome: "pass", executionKey: "x" };
  try {
    await recordLlmAttempt(jobDir, { ...base, targetId: "seg-001" });
    await recordLlmAttempt(jobDir, { ...base, targetId: "seg-002" });
    await assert.rejects(recordLlmAttempt(jobDir, { ...base, targetId: "seg-001" }), err => err.code === "llm_metric_duplicate");

    const rows = (await readFile(join(jobDir, "logs", "llm-metrics.jsonl"), "utf8"))
      .trim().split("\n").map(JSON.parse);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(r => r.targetId), ["seg-001", "seg-002"]);
  } finally {
    await rm(jobDir, { recursive: true, force: true });
  }
});

test("metrics record route, modelDigest, promotionOutcome, and rejectedBy, defaulting to null", async () => {
  const jobDir = await mkdtemp(join(tmpdir(), "llm-metrics-route-"));
  try {
    const withoutFields = await recordLlmAttempt(jobDir, {
      jobId: "j", stageId: "s", targetId: "t1", attempt: 1, engineId: "ollama-text", model: "m",
      reasoningEffort: "medium", policyTier: "standard", inputChars: 1, outputChars: 1,
      durationMs: 1, outcome: "pass", executionKey: "x"
    });
    assert.equal(withoutFields.route, null);
    assert.equal(withoutFields.modelDigest, null);
    assert.equal(withoutFields.promotionOutcome, null);
    assert.equal(withoutFields.rejectedBy, null);

    const withFields = await recordLlmAttempt(jobDir, {
      jobId: "j", stageId: "s", targetId: "t2", attempt: 1, engineId: "ollama-text", model: "m",
      reasoningEffort: "medium", policyTier: "standard", inputChars: 1, outputChars: 1,
      durationMs: 1, outcome: "fail", executionKey: "y",
      route: "ollama_repair", modelDigest: "d".repeat(64), promotionOutcome: "rejected", rejectedBy: "scope_violation"
    });
    assert.equal(withFields.route, "ollama_repair");
    assert.equal(withFields.modelDigest, "d".repeat(64));
    assert.equal(withFields.promotionOutcome, "rejected");
    assert.equal(withFields.rejectedBy, "scope_violation");
  } finally {
    await rm(jobDir, { recursive: true, force: true });
  }
});
