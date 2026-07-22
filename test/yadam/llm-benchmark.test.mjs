import test from "node:test";
import assert from "node:assert/strict";
import { buildBenchmarkEvidence, buildScriptCanaryPlan, compareBenchmarks, planBenchmarkRuns, validateBenchmarkManifest } from "../../scripts/yadam-llm-benchmark.mjs";

test("benchmark manifest requires three unique fixed-seed fixtures", () => {
  assert.throws(() => validateBenchmarkManifest({ fixtures: [{ id: "a", seed: 1 }] }),
    err => err.code === "llm_benchmark_manifest_invalid");
  assert.doesNotThrow(() => validateBenchmarkManifest({ fixtures: [
    { id: "a", seed: 11, targetMinutes: 10 },
    { id: "b", seed: 22, targetMinutes: 10 },
    { id: "c", seed: 33, targetMinutes: 10 }
  ] }));
});

test("benchmark comparison enforces quality and efficiency gates", () => {
  const baseline = { runs: [{ id: "a", inputChars: 1000, inputTokens: 1000, rubricScore: 90, criticalScore: 40, attempts: 2, durationMs: 100, structuralPass: true, fullRegenerations: 0 }] };
  const candidate = { runs: [{ id: "a", inputChars: 700, inputTokens: 600, rubricScore: 89, criticalScore: 40, attempts: 2, durationMs: 110, structuralPass: true, fullRegenerations: 0 }] };
  const result = compareBenchmarks(baseline, candidate);
  assert.equal(result.pass, true);
  assert.equal(result.gates.inputReduction.pass, true);
  assert.equal(result.gates.inputReduction.source, "tokens");
  assert.equal(result.gates.quality.pass, true);
});

test("benchmark rejects critical quality drops and structural failures", () => {
  const baseline = { runs: [{ id: "a", inputChars: 1000, inputTokens: null, rubricScore: 90, criticalScore: 40, attempts: 1, durationMs: 100, structuralPass: true, fullRegenerations: 0 }] };
  const candidate = { runs: [{ id: "a", inputChars: 500, inputTokens: null, rubricScore: 90, criticalScore: 39, attempts: 1, durationMs: 100, structuralPass: false, fullRegenerations: 1 }] };
  const result = compareBenchmarks(baseline, candidate);
  assert.equal(result.pass, false);
  assert.equal(result.gates.criticalQuality.pass, false);
  assert.equal(result.gates.structural.pass, false);
  assert.equal(result.gates.partialRepair.pass, false);
});

test("benchmark schedule reuses valid baseline and starts with one candidate run per fixture", () => {
  const manifest = { fixtures: [
    { id: "a", seed: 1, targetMinutes: 10 },
    { id: "b", seed: 2, targetMinutes: 10 },
    { id: "c", seed: 3, targetMinutes: 10 }
  ] };
  const baseline = { policy: "baseline", runnerVersion: "v2", promptHash: "p", schemaHash: "s", runs: [
    { id: "a" }, { id: "b" }, { id: "c" }
  ] };
  const schedule = planBenchmarkRuns({ manifest, baseline, evidence: { runnerVersion: "v2", promptHash: "p", schemaHash: "s" } });
  assert.equal(schedule.reuseBaseline, true);
  assert.equal(schedule.runs.length, 3);
  assert.ok(schedule.runs.every(row => row.policy === "adaptive" && row.repetition === 1));
});

test("benchmark schedule invalidates stale baseline evidence", () => {
  const manifest = { fixtures: [
    { id: "a", seed: 1, targetMinutes: 10 },
    { id: "b", seed: 2, targetMinutes: 10 },
    { id: "c", seed: 3, targetMinutes: 10 }
  ] };
  const baseline = { runnerVersion: "old", promptHash: "p", schemaHash: "s", runs: [{ id: "a" }, { id: "b" }, { id: "c" }] };
  const schedule = planBenchmarkRuns({ manifest, baseline, evidence: { runnerVersion: "v2", promptHash: "p", schemaHash: "s" } });
  assert.equal(schedule.reuseBaseline, false);
  assert.equal(schedule.runs.filter(row => row.policy === "baseline").length, 3);
  assert.equal(schedule.runs.filter(row => row.policy === "adaptive").length, 3);
});

test("benchmark evidence changes when prompt schema or runner changes", () => {
  const base = buildBenchmarkEvidence({
    runnerVersion: "v2", prompts: { "a.md": "prompt" }, schemas: { "a.json": "schema" }
  });
  assert.notEqual(base.promptHash, buildBenchmarkEvidence({
    runnerVersion: "v2", prompts: { "a.md": "changed" }, schemas: { "a.json": "schema" }
  }).promptHash);
  assert.notEqual(base.schemaHash, buildBenchmarkEvidence({
    runnerVersion: "v2", prompts: { "a.md": "prompt" }, schemas: { "a.json": "changed" }
  }).schemaHash);
  assert.equal(base.runnerVersion, "v2");
});

test("script canary plan stops before image tts and capcut stages", () => {
  const manifest = { fixtures: [
    { id: "a", inputMode: "genre", source: "의리와 배신", seed: 1, targetMinutes: 10 },
    { id: "b", inputMode: "genre", source: "가족 갈등", seed: 2, targetMinutes: 10 },
    { id: "c", inputMode: "genre", source: "용서", seed: 3, targetMinutes: 10 }
  ] };
  const plan = buildScriptCanaryPlan({ manifest, policies: ["baseline", "adaptive"] });
  assert.equal(plan.length, 6);
  assert.deepEqual(plan[0].stages, ["new", "concept", "approval_1", "script", "thumbnail_plan"]);
  assert.equal(plan.some(row => row.stages.includes("images") || row.stages.includes("tts") || row.stages.includes("capcut")), false);
  assert.equal(plan[3].environment.YADAM_LLM_POLICY, "adaptive");
});
