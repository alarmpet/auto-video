import { hashCanonical } from "./canonical-json.mjs";

const RETRYABLE = new Set(["schema_validation", "quality_gate", "timeout", "quota_or_auth", "engine_unavailable"]);
const TIERS = ["economy", "standard", "premium", "flagship"];

function policyError(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, details);
  return error;
}

function baseStageId(stageId) {
  return String(stageId).split(".")[0].replace(/\.repair-\d+$/, "");
}

const RUNTIME_STAGE_POLICIES = Object.freeze([
  [/^yadam\.concept\.options\.v\d+(?:\.repair-\d+)?$/, "concept_options"],
  [/^yadam\.(?:story\.intro|outline)\.v\d+(?:\.repair-\d+)?$/, "approval_1_bundle"],
  [/^yadam\.story\.bible\.v\d+(?:\.repair-\d+)?$/, "story_bible"],
  [/^yadam\.episode\.outline\.v\d+(?:\.repair-\d+)?$/, "episode_outline"],
  [/^yadam\.script\.qa\.v\d+(?:\.repair-\d+)?$/, "final_script_qa"],
  [/^yadam\.thumbnail\.plan\.v\d+(?:\.repair-\d+)?$/, "thumbnail_plan"]
]);

export function normalizePolicyStageId(stageId) {
  const value = String(stageId);
  if (/^yadam\.script\.segment-[^.]+\.v\d+\.repair-\d+$/.test(value)) return "segment_repair";
  if (/^yadam\.script\.segment-[^.]+\.v\d+$/.test(value)) return "segment_drafts";
  const runtimePolicy = RUNTIME_STAGE_POLICIES.find(([pattern]) => pattern.test(value));
  if (runtimePolicy) return runtimePolicy[1];
  return baseStageId(value);
}

export function resolveStagePolicy({ stageId, profile, hostConfig }) {
  const config = profile?.llmPolicy;
  const stageKey = normalizePolicyStageId(stageId);
  const stage = config?.stages?.[stageKey];
  if (!stage) throw policyError("llm_policy_stage_unknown", `No LLM policy for stage: ${stageKey}`);

  const tier = config.tiers?.[stage.initialTier];
  const engines = hostConfig?.llm?.engines || {};
  const engineId = stage.engineId || (hostConfig?.llm?.fallbackOrder || []).find(id => engines[id]?.capabilities) || Object.keys(engines).find(id => engines[id]?.capabilities);
  const engine = engines[engineId];
  if (!tier || !engine) throw policyError("llm_policy_invalid", `Incomplete LLM policy for ${stageKey}`);

  // Resolution order: the tier's per-engine pin, then a stage-level override,
  // then the engine's own default model.
  const model = tier.models?.[engineId] || stage.model || engine.model;
  const efforts = engine.capabilities?.reasoningEfforts || [];
  const models = engine.capabilities?.models || [];
  if (!model || !models.includes(model)) {
    throw policyError("llm_policy_model_unsupported", `Unsupported model ${model || "<none>"} for ${engineId}`);
  }
  if (!efforts.includes(tier.reasoningEffort)) {
    throw policyError("llm_policy_effort_unsupported", `Unsupported effort ${tier.reasoningEffort} for ${engineId}`);
  }
  return {
    stageId: stageKey,
    mode: config.mode || "baseline",
    engineId,
    model,
    tier: stage.initialTier,
    maxTier: stage.maxTier,
    maxAttempts: stage.maxAttempts,
    reasoningEffort: tier.reasoningEffort,
    tiers: config.tiers,
    capabilities: engine.capabilities
  };
}

export function nextAttempt({ policy, previousAttempt, failureClass }) {
  if (!RETRYABLE.has(failureClass) || previousAttempt.attempt >= policy.maxAttempts) return null;
  const current = TIERS.indexOf(previousAttempt.tier);
  const maximum = TIERS.indexOf(policy.maxTier);
  if (current < 0 || maximum < 0 || current >= maximum) return null;
  const tier = TIERS[current + 1];
  const tierConfig = policy.tiers[tier];
  const reasoningEffort = tierConfig?.reasoningEffort;
  if (!policy.capabilities.reasoningEfforts.includes(reasoningEffort)) return null;
  // Escalating a tier only changes reasoning effort; re-resolve the engine's
  // model too in case the new tier pins a different one for this engine.
  const model = tierConfig?.models?.[policy.engineId] || policy.model;
  return { attempt: previousAttempt.attempt + 1, tier, engineId: policy.engineId, model, reasoningEffort };
}

export function resolveAttemptSettings(policy, attemptCount = 1) {
  const initial = {
    attempt: 1,
    tier: policy.tier,
    engineId: policy.engineId,
    model: policy.model,
    reasoningEffort: policy.reasoningEffort
  };
  if (attemptCount === 1) return initial;
  let current = initial;
  while (current && current.attempt < attemptCount) {
    current = nextAttempt({ policy, previousAttempt: current, failureClass: "quality_gate" });
  }
  if (!current || current.attempt !== attemptCount) {
    throw policyError("llm_policy_attempt_exhausted", `Attempt ${attemptCount} exceeds policy for ${policy.stageId}`);
  }
  return current;
}

export function buildExecutionKey(value) {
  return hashCanonical({
    engineId: value.engineId, model: value.model, reasoningEffort: value.reasoningEffort,
    promptHash: value.promptHash, schemaHash: value.schemaHash, runnerVersion: value.runnerVersion
  });
}

export function buildCacheKey(value) {
  return hashCanonical({ stageId: value.stageId, semanticInputHash: value.semanticInputHash, executionKey: value.executionKey });
}

/**
 * Reasoning effort for the Nth Codex attempt of a route-policy-budgeted
 * repair (1-indexed). The route policy's `budget.codexAttempts` is the only
 * call-count authority; this only selects effort for each budgeted attempt —
 * medium once, then high once, matching "Codex medium once and high once".
 */
export function codexRepairEffort(attemptIndex) {
  if (attemptIndex === 1) return "medium";
  if (attemptIndex === 2) return "high";
  throw policyError("llm_policy_repair_attempt_invalid", `Repair routing budgets at most 2 Codex attempts, got attempt ${attemptIndex}`);
}

export function classifyLlmFailure(error = {}) {
  const code = String(error.code || "").toLowerCase();
  if (code.includes("payload") || code.includes("identity") || code.includes("input_hash")) return "payload_identity";
  if (code.includes("schema") || code.includes("malformed_json")) return "schema_validation";
  if (code.includes("timeout") || code.includes("timed_out")) return "timeout";
  if (code.includes("quota") || code.includes("auth") || code.includes("rate_limit")) return "quota_or_auth";
  if (code.includes("unavailable") || code.includes("not_found")) return "engine_unavailable";
  if (code.includes("quality") || code.includes("gate")) return "quality_gate";
  return "engine_failure";
}
