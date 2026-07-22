import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

function benchmarkError(message) {
  const error = new Error(message);
  error.code = "llm_benchmark_manifest_invalid";
  return error;
}

function stableHash(value) {
  const sorted = Object.fromEntries(Object.entries(value || {}).sort(([a], [b]) => a.localeCompare(b)));
  return createHash("sha256").update(JSON.stringify(sorted), "utf8").digest("hex");
}

export function buildBenchmarkEvidence({ runnerVersion, prompts, schemas }) {
  if (!runnerVersion) throw benchmarkError("runnerVersion is required for benchmark evidence");
  return {
    schemaVersion: "1.0.0",
    runnerVersion,
    promptHash: stableHash(prompts),
    schemaHash: stableHash(schemas)
  };
}

export function validateBenchmarkManifest(manifest) {
  const rows = manifest?.fixtures;
  if (!Array.isArray(rows) || rows.length < 3) throw benchmarkError("At least three fixtures are required");
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw benchmarkError("Fixture ids must be unique");
  for (const row of rows) {
    if (!row.id || !Number.isInteger(row.seed) || row.targetMinutes !== 10) throw benchmarkError("Each fixture needs id, fixed seed and targetMinutes=10");
  }
  return manifest;
}

export function planBenchmarkRuns({ manifest, baseline, evidence }) {
  validateBenchmarkManifest(manifest);
  const fixtureIds = manifest.fixtures.map(row => row.id);
  const baselineIds = baseline?.runs?.map(row => row.id) || [];
  const reuseBaseline = Boolean(
    baseline?.policy === "baseline" &&
    baseline.runnerVersion === evidence?.runnerVersion &&
    baseline.promptHash === evidence?.promptHash &&
    baseline.schemaHash === evidence?.schemaHash &&
    fixtureIds.length === baselineIds.length &&
    fixtureIds.every(id => baselineIds.includes(id))
  );
  const runs = [];
  if (!reuseBaseline) {
    for (const fixture of manifest.fixtures) runs.push({ ...fixture, policy: "baseline", repetition: 1 });
  }
  for (const fixture of manifest.fixtures) runs.push({ ...fixture, policy: "adaptive", repetition: 1 });
  return {
    reuseBaseline,
    runs,
    maxInitialCalls: reuseBaseline ? manifest.fixtures.length : manifest.fixtures.length * 2,
    repeatPolicy: "repeat only when an acceptance metric is within 5% of its threshold"
  };
}

export function buildScriptCanaryPlan({ manifest, policies = ["baseline", "adaptive"] }) {
  validateBenchmarkManifest(manifest);
  return policies.flatMap(policy => manifest.fixtures.map(fixture => ({
    fixtureId: fixture.id,
    policy,
    source: fixture.source,
    inputMode: fixture.inputMode,
    seed: fixture.seed,
    targetMinutes: fixture.targetMinutes,
    environment: { YADAM_LLM_POLICY: policy },
    stages: ["new", "concept", "approval_1", "script", "thumbnail_plan"],
    stopBefore: "approval_2_previews",
    forbiddenStages: ["images", "tts", "capcut"]
  })));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function compareBenchmarks(baseline, candidate) {
  if (!baseline?.runs?.length || baseline.runs.length !== candidate?.runs?.length) throw benchmarkError("Comparable runs are required");
  const hasTokens = baseline.runs.every(row => Number.isFinite(row.inputTokens)) && candidate.runs.every(row => Number.isFinite(row.inputTokens));
  const source = hasTokens ? "tokens" : "chars";
  const baselineInput = median(baseline.runs.map(row => hasTokens ? row.inputTokens : row.inputChars));
  const candidateInput = median(candidate.runs.map(row => hasTokens ? row.inputTokens : row.inputChars));
  const reduction = baselineInput ? (baselineInput - candidateInput) / baselineInput : 0;
  const qualityDrop = Math.max(...baseline.runs.map((row, index) => row.rubricScore - candidate.runs[index].rubricScore));
  const criticalPass = candidate.runs.every((row, index) => (row.criticalScore ?? 0) >= (baseline.runs[index].criticalScore ?? 0));
  const structuralPass = candidate.runs.every(row => row.structuralPass === true);
  const partialRepairPass = candidate.runs.every(row => (row.fullRegenerations || 0) === 0);
  const attemptsPass = candidate.runs.every((row, index) => row.attempts <= baseline.runs[index].attempts && row.attempts <= 2);
  const durationPass = median(candidate.runs.map(row => row.durationMs)) <= median(baseline.runs.map(row => row.durationMs)) * 1.15;
  const gates = {
    inputReduction: { pass: reduction >= (hasTokens ? 0.35 : 0.4), value: reduction, source },
    quality: { pass: qualityDrop <= 2, value: qualityDrop },
    criticalQuality: { pass: criticalPass },
    structural: { pass: structuralPass },
    partialRepair: { pass: partialRepairPass },
    attempts: { pass: attemptsPass },
    duration: { pass: durationPass }
  };
  return { pass: Object.values(gates).every(gate => gate.pass), gates };
}

const LOCAL_RULE_MIN_ELIGIBLE = 20;
const LOCAL_RULE_MIN_ACCEPTANCE = 0.30;

/**
 * Rollout gate for one local-repair rule (one script-validators checkId
 * routed through classifyRepairRoute to ollama_repair): at least 20
 * deterministic eligible cases, an acceptance rate of at least 30%, and zero
 * scope, identity, or critical violations. Any violation fails the rule
 * regardless of how high its acceptance rate is — an accepted-but-unsafe
 * rule is never a rollout candidate.
 */
export function evaluateLocalRule({ eligible, accepted, scopeViolations = 0, identityViolations = 0, criticalViolations = 0 }) {
  const acceptanceRate = eligible > 0 ? accepted / eligible : 0;
  const gates = {
    eligibleSampleSize: { pass: eligible >= LOCAL_RULE_MIN_ELIGIBLE, value: eligible },
    acceptance: { pass: acceptanceRate >= LOCAL_RULE_MIN_ACCEPTANCE, value: acceptanceRate },
    scopeViolations: { pass: scopeViolations === 0, value: scopeViolations },
    identityViolations: { pass: identityViolations === 0, value: identityViolations },
    criticalViolations: { pass: criticalViolations === 0, value: criticalViolations }
  };
  return { pass: Object.values(gates).every(gate => gate.pass), gates };
}

/**
 * Aggregates one evaluateLocalRule decision per rule id into the rollout
 * decision: any rule that fails its gate is disabled (routed to approval
 * instead of ollama_repair) rather than blocking the whole rollout.
 *
 * @param {Record<string, Parameters<typeof evaluateLocalRule>[0]>} ruleReports
 */
export function evaluateLocalRollout(ruleReports) {
  const gates = {};
  const disabledRuleIds = [];
  for (const [ruleId, report] of Object.entries(ruleReports || {})) {
    const evaluation = evaluateLocalRule(report);
    gates[ruleId] = evaluation;
    if (!evaluation.pass) disabledRuleIds.push(ruleId);
  }
  return { pass: disabledRuleIds.length === 0, gates, disabledRuleIds };
}

async function main(args) {
  if (args[0] === "canary-plan" && args[1]) {
    const manifest = JSON.parse(await readFile(args[1], "utf8"));
    console.log(JSON.stringify(buildScriptCanaryPlan({ manifest }), null, 2));
    return;
  }
  if (args[0] === "schedule" && args[1] && args[2]) {
    const manifest = JSON.parse(await readFile(args[1], "utf8"));
    const evidence = JSON.parse(await readFile(args[2], "utf8"));
    let baseline = null;
    if (args[3]) baseline = JSON.parse(await readFile(args[3], "utf8"));
    console.log(JSON.stringify(planBenchmarkRuns({ manifest, baseline, evidence }), null, 2));
    return;
  }
  if (args[0] !== "compare" || !args[1] || !args[2]) {
    console.log("Usage:\n  node scripts/yadam-llm-benchmark.mjs canary-plan <manifest.json>\n  node scripts/yadam-llm-benchmark.mjs schedule <manifest.json> <evidence.json> [baseline.json]\n  node scripts/yadam-llm-benchmark.mjs compare <baseline.json> <candidate.json>");
    return;
  }
  const [baseline, candidate] = await Promise.all(args.slice(1, 3).map(async path => JSON.parse(await readFile(path, "utf8"))));
  const result = compareBenchmarks(baseline, candidate);
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) main(process.argv.slice(2));
