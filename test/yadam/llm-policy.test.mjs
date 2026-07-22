import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCacheKey,
  buildExecutionKey,
  classifyLlmFailure,
  codexRepairEffort,
  nextAttempt,
  normalizePolicyStageId,
  resolveAttemptSettings,
  resolveStagePolicy
} from "../../scripts/lib/pipeline/llm-policy.mjs";

const profile = {
  llmPolicy: {
    mode: "adaptive",
    tiers: {
      economy: { reasoningEffort: "low" },
      standard: { reasoningEffort: "medium" },
      premium: { reasoningEffort: "high" }
    },
    stages: {
      segment_drafts: { initialTier: "standard", maxTier: "premium", maxAttempts: 2 }
    }
  }
};

const hostConfig = {
  llm: {
    fallbackOrder: ["codex-cli"],
    engines: {
      "codex-cli": {
        model: "gpt-5.6-sol",
        capabilities: { models: ["gpt-5.6-sol"], reasoningEfforts: ["low", "medium", "high"] }
      }
    }
  }
};

test("resolveStagePolicy fails closed for unknown stage", () => {
  assert.throws(
    () => resolveStagePolicy({ stageId: "unknown", profile, hostConfig }),
    err => err.code === "llm_policy_stage_unknown"
  );
});

test("resolveStagePolicy rejects unsupported model and effort", () => {
  const badModel = structuredClone(hostConfig);
  badModel.llm.engines["codex-cli"].model = "gpt-5.5";
  assert.throws(
    () => resolveStagePolicy({ stageId: "segment_drafts.segment-01", profile, hostConfig: badModel }),
    err => err.code === "llm_policy_model_unsupported"
  );

  const badEffort = structuredClone(profile);
  badEffort.llmPolicy.tiers.standard.reasoningEffort = "ultra";
  assert.throws(
    () => resolveStagePolicy({ stageId: "segment_drafts", profile: badEffort, hostConfig }),
    err => err.code === "llm_policy_effort_unsupported"
  );
});

test("quality failure escalates once without repeating settings", () => {
  const policy = resolveStagePolicy({ stageId: "segment_drafts.segment-01", profile, hostConfig });
  const second = nextAttempt({
    policy,
    previousAttempt: { attempt: 1, tier: "standard", engineId: "codex-cli" },
    failureClass: "quality_gate"
  });
  assert.equal(second.attempt, 2);
  assert.equal(second.tier, "premium");
  assert.equal(second.reasoningEffort, "high");
  assert.equal(nextAttempt({ policy, previousAttempt: second, failureClass: "quality_gate" }), null);
  assert.equal(nextAttempt({ policy, previousAttempt: second, failureClass: "payload_identity" }), null);
});

test("execution and cache keys change with execution inputs", () => {
  const base = {
    engineId: "codex-cli", model: "gpt-5.6-sol", reasoningEffort: "medium",
    promptHash: "p1", schemaHash: "s1", runnerVersion: "r1"
  };
  const a = buildExecutionKey(base);
  const b = buildExecutionKey({ ...base, reasoningEffort: "high" });
  assert.notEqual(a, b);
  assert.notEqual(
    buildCacheKey({ stageId: "segment_drafts", semanticInputHash: "i1", executionKey: a }),
    buildCacheKey({ stageId: "segment_drafts", semanticInputHash: "i1", executionKey: b })
  );
});

test("classifyLlmFailure normalizes retry policy classes", () => {
  assert.equal(classifyLlmFailure({ code: "codex_schema_validation_failed" }), "schema_validation");
  assert.equal(classifyLlmFailure({ code: "codex_timeout" }), "timeout");
  assert.equal(classifyLlmFailure({ code: "codex_payload_mismatch" }), "payload_identity");
  assert.equal(classifyLlmFailure({ code: "auth_failed" }), "quota_or_auth");
});

test("runtime segment stage ids map to draft and repair policies", () => {
  assert.equal(normalizePolicyStageId("yadam.script.segment-01.v1"), "segment_drafts");
  assert.equal(normalizePolicyStageId("yadam.script.segment-01.v1.repair-1"), "segment_repair");
  assert.equal(normalizePolicyStageId("concept_options"), "concept_options");
});

test("runtime non-segment stage ids map to configured policies", () => {
  const cases = [
    ["yadam.concept.options.v1", "concept_options"],
    ["yadam.concept.options.v1.repair-1", "concept_options"],
    ["yadam.story.intro.v1", "approval_1_bundle"],
    ["yadam.outline.v1.repair-1", "approval_1_bundle"],
    ["yadam.story.bible.v1", "story_bible"],
    ["yadam.episode.outline.v1", "episode_outline"],
    ["yadam.script.qa.v1", "final_script_qa"],
    ["yadam.thumbnail.plan.v1", "thumbnail_plan"]
  ];
  for (const [runtimeId, policyId] of cases) {
    assert.equal(normalizePolicyStageId(runtimeId), policyId, runtimeId);
  }
});

test("attempt settings use initial tier then one strict escalation", () => {
  const policy = resolveStagePolicy({ stageId: "segment_drafts", profile, hostConfig });
  assert.deepEqual(resolveAttemptSettings(policy, 1), {
    attempt: 1, tier: "standard", engineId: "codex-cli", model: "gpt-5.6-sol", reasoningEffort: "medium"
  });
  assert.equal(resolveAttemptSettings(policy, 2).reasoningEffort, "high");
  assert.throws(() => resolveAttemptSettings(policy, 3), err => err.code === "llm_policy_attempt_exhausted");
});

test("codexRepairEffort selects medium once then high once for a route-policy-budgeted repair", () => {
  assert.equal(codexRepairEffort(1), "medium");
  assert.equal(codexRepairEffort(2), "high");
  assert.throws(() => codexRepairEffort(3), err => err.code === "llm_policy_repair_attempt_invalid");
  assert.throws(() => codexRepairEffort(0), err => err.code === "llm_policy_repair_attempt_invalid");
});
