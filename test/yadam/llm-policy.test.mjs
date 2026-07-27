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

const OPUS_CLASS_MODEL = "claude-opus-4-8";
const SONNET_CLASS_MODEL = "claude-sonnet-5";

const tieredProfile = {
  llmPolicy: {
    mode: "adaptive",
    tiers: {
      economy: { reasoningEffort: "low", models: { "claude-cli": SONNET_CLASS_MODEL } },
      standard: { reasoningEffort: "medium", models: { "claude-cli": SONNET_CLASS_MODEL } },
      premium: { reasoningEffort: "high", models: { "claude-cli": OPUS_CLASS_MODEL } },
      flagship: { reasoningEffort: "ultra", models: { "claude-cli": OPUS_CLASS_MODEL } }
    },
    stages: {
      concept_options: { initialTier: "premium", maxTier: "flagship", maxAttempts: 2 },
      segment_drafts: { initialTier: "standard", maxTier: "premium", maxAttempts: 2 },
      script_plan: { initialTier: "economy", maxTier: "standard", maxAttempts: 2 }
    }
  }
};

function tieredHostConfig(engineId) {
  return {
    llm: {
      fallbackOrder: [engineId],
      engines: {
        "codex-cli": {
          model: "gpt-5.6-sol",
          capabilities: { models: ["gpt-5.6-sol"], reasoningEfforts: ["low", "medium", "high", "ultra"] }
        },
        "claude-cli": {
          model: null,
          capabilities: { models: [OPUS_CLASS_MODEL, SONNET_CLASS_MODEL], reasoningEfforts: ["low", "medium", "high", "ultra"] }
        }
      }
    }
  };
}

function resolve(stageId, engineId = "codex-cli") {
  return resolveStagePolicy({ stageId, profile: tieredProfile, hostConfig: tieredHostConfig(engineId) });
}

test("the architecture tier map: skeleton stages start premium, segment_drafts starts standard, packaging starts economy", () => {
  assert.equal(resolve("concept_options").tier, "premium");
  assert.equal(resolve("concept_options").reasoningEffort, "high");
  assert.equal(resolve("segment_drafts").tier, "standard");
  assert.equal(resolve("script_plan").tier, "economy");
});

test("flagship is reachable only by escalating one step from premium, never as an initial tier", () => {
  const policy = resolve("concept_options");
  const escalated = nextAttempt({ policy, previousAttempt: { attempt: 1, tier: "premium", engineId: policy.engineId }, failureClass: "quality_gate" });
  assert.equal(escalated.tier, "flagship");
  assert.equal(escalated.reasoningEffort, "ultra");
});

test("per-engine tier model resolution: claude-cli gets Opus-class for premium, Sonnet-class for economy", () => {
  assert.equal(resolve("concept_options", "claude-cli").model, OPUS_CLASS_MODEL);
  assert.equal(resolve("script_plan", "claude-cli").model, SONNET_CLASS_MODEL);
});

test("an escalation re-resolves the model for the new tier, not just the reasoning effort", () => {
  const mixedTiers = structuredClone(tieredProfile);
  mixedTiers.llmPolicy.tiers.flagship.models["claude-cli"] = "claude-opus-4-9-preview";
  const policy = resolveStagePolicy({ stageId: "concept_options", profile: mixedTiers, hostConfig: tieredHostConfig("claude-cli") });
  const escalated = nextAttempt({ policy, previousAttempt: { attempt: 1, tier: "premium", engineId: policy.engineId }, failureClass: "quality_gate" });
  assert.equal(policy.model, OPUS_CLASS_MODEL);
  assert.equal(escalated.model, "claude-opus-4-9-preview");
});

test("tier.models takes priority over a stage-level model override and the engine default", () => {
  // premium's tier.models["claude-cli"] is OPUS_CLASS_MODEL; a conflicting
  // stage-level override must be ignored entirely, not merely a fallback.
  const withStageModel = structuredClone(tieredProfile);
  withStageModel.llmPolicy.stages.concept_options.model = SONNET_CLASS_MODEL;
  const policy = resolveStagePolicy({ stageId: "concept_options", profile: withStageModel, hostConfig: tieredHostConfig("claude-cli") });
  assert.equal(policy.model, OPUS_CLASS_MODEL);

  // Remove the tier pin: the stage-level override should now take effect.
  const withoutTierPin = structuredClone(withStageModel);
  delete withoutTierPin.llmPolicy.tiers.premium.models["claude-cli"];
  const fallenBack = resolveStagePolicy({ stageId: "concept_options", profile: withoutTierPin, hostConfig: tieredHostConfig("claude-cli") });
  assert.equal(fallenBack.model, SONNET_CLASS_MODEL);
});

test("an unverified tier-pinned model fails closed rather than silently falling back", () => {
  const unverified = structuredClone(tieredProfile);
  unverified.llmPolicy.tiers.premium.models["claude-cli"] = "claude-9.9-unverified";
  assert.throws(
    () => resolveStagePolicy({ stageId: "concept_options", profile: unverified, hostConfig: tieredHostConfig("claude-cli") }),
    err => err.code === "llm_policy_model_unsupported"
  );
});

test("the checked-in yadam profile matches the Script-Generation LLM Call Architecture table", async () => {
  const { readFile } = await import("node:fs/promises");
  const realProfile = JSON.parse(await readFile("config/profiles/yadam.json", "utf8"));
  const stages = realProfile.llmPolicy.stages;

  assert.ok("flagship" in realProfile.llmPolicy.tiers, "flagship tier must exist for skeleton-stage escalation");
  assert.equal(realProfile.llmPolicy.tiers.flagship.reasoningEffort, "ultra");

  for (const skeletonStage of ["concept_options", "story_bible", "episode_outline"]) {
    assert.equal(stages[skeletonStage].initialTier, "premium", `${skeletonStage} must start premium`);
    assert.equal(stages[skeletonStage].maxTier, "flagship", `${skeletonStage} may escalate to flagship`);
  }
  for (const bulkStage of ["segment_drafts", "segment_repair", "final_review"]) {
    assert.equal(stages[bulkStage].initialTier, "standard", `${bulkStage} must start standard`);
    assert.equal(stages[bulkStage].maxTier, "premium", `${bulkStage} may escalate to premium`);
    assert.equal(stages[bulkStage].maxAttempts, 2, `${bulkStage} must allow exactly one escalation step`);
  }
  for (const packagingStage of ["script_plan", "approval_1_bundle", "final_script_qa", "thumbnail_plan"]) {
    assert.equal(stages[packagingStage].initialTier, "economy", `${packagingStage} must start economy`);
    assert.equal(stages[packagingStage].maxTier, "standard", `${packagingStage} may escalate to standard`);
  }

  // No stage may start at flagship — it is reachable only by escalation.
  for (const stageConfig of Object.values(stages)) {
    assert.notEqual(stageConfig.initialTier, "flagship", "flagship must never be an initial tier");
  }
});
