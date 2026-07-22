import test from "node:test";
import assert from "node:assert/strict";
import { evaluateLocalRollout, evaluateLocalRule } from "../../scripts/yadam-llm-benchmark.mjs";

test("a rule with the minimum eligible sample and exactly threshold acceptance passes", () => {
  const result = evaluateLocalRule({ eligible: 20, accepted: 6, scopeViolations: 0, identityViolations: 0, criticalViolations: 0 });
  assert.equal(result.pass, true);
  assert.equal(result.gates.eligibleSampleSize.pass, true);
  assert.equal(result.gates.acceptance.value, 0.30);
});

test("a single scope violation fails the rule regardless of a high acceptance rate", () => {
  const result = evaluateLocalRule({ eligible: 40, accepted: 30, scopeViolations: 1, identityViolations: 0, criticalViolations: 0 });
  assert.equal(result.pass, false);
  assert.equal(result.gates.acceptance.pass, true, "acceptance rate itself is fine");
  assert.equal(result.gates.scopeViolations.pass, false);
});

test("an identity violation fails the rule even with zero scope and critical violations", () => {
  const result = evaluateLocalRule({ eligible: 25, accepted: 10, identityViolations: 1 });
  assert.equal(result.pass, false);
  assert.equal(result.gates.identityViolations.pass, false);
});

test("a critical violation fails the rule even with zero scope and identity violations", () => {
  const result = evaluateLocalRule({ eligible: 25, accepted: 10, criticalViolations: 1 });
  assert.equal(result.pass, false);
  assert.equal(result.gates.criticalViolations.pass, false);
});

test("fewer than 20 eligible cases fails the rule even at a perfect acceptance rate", () => {
  const result = evaluateLocalRule({ eligible: 19, accepted: 19 });
  assert.equal(result.pass, false);
  assert.equal(result.gates.eligibleSampleSize.pass, false);
});

test("an acceptance rate below 30% fails the rule even with a large eligible sample and zero violations", () => {
  const result = evaluateLocalRule({ eligible: 100, accepted: 29 });
  assert.equal(result.pass, false);
  assert.equal(result.gates.acceptance.pass, false);
});

test("zero eligible cases never divides by zero and fails closed", () => {
  const result = evaluateLocalRule({ eligible: 0, accepted: 0 });
  assert.equal(result.pass, false);
  assert.equal(result.gates.acceptance.value, 0);
});

test("evaluateLocalRollout disables only the rules that fail their own gate", () => {
  const rollout = evaluateLocalRollout({
    ending_repeat: { eligible: 20, accepted: 6, scopeViolations: 0, identityViolations: 0, criticalViolations: 0 },
    hanja: { eligible: 40, accepted: 30, scopeViolations: 1, identityViolations: 0, criticalViolations: 0 },
    dialogue_ratio: { eligible: 5, accepted: 5 }
  });
  assert.equal(rollout.pass, false);
  assert.deepEqual(rollout.disabledRuleIds.sort(), ["dialogue_ratio", "hanja"]);
  assert.equal(rollout.gates.ending_repeat.pass, true);
});

test("evaluateLocalRollout passes only when every rule passes", () => {
  const rollout = evaluateLocalRollout({
    ending_repeat: { eligible: 20, accepted: 6 },
    quote_pair: { eligible: 22, accepted: 8 }
  });
  assert.equal(rollout.pass, true);
  assert.deepEqual(rollout.disabledRuleIds, []);
});

test("evaluateLocalRollout with no rules reported passes vacuously", () => {
  const rollout = evaluateLocalRollout({});
  assert.equal(rollout.pass, true);
  assert.deepEqual(rollout.disabledRuleIds, []);
});
