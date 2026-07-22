import test from "node:test";
import assert from "node:assert/strict";
import { classifyRepairRoute } from "../../scripts/lib/pipeline/llm-route-policy.mjs";

const ENDING_WARNING = { severity: "warning", failureClass: "style", targetId: "seg-001:sentence-3" };
const CRITICAL_SEMANTIC = { severity: "critical", failureClass: "semantic", targetId: "seg-001:sentence-3" };
const SCOPE_FAILURE = { severity: "critical", failureClass: "scope", targetId: "seg-001:sentence-3" };

function route(violation, { ollamaEnabled = true, ollamaAvailable = true } = {}) {
  return classifyRepairRoute({ violation, profile: {}, ollamaEnabled, ollamaAvailable });
}

test("warning-severity violations get exactly one Ollama attempt and never escalate to Codex", () => {
  const result = route(ENDING_WARNING);
  assert.equal(result.route, "ollama_repair");
  assert.deepEqual(result.budget, { ollamaAttempts: 1, codexAttempts: 0 });
  assert.equal(result.fallback, "approval");
  assert.equal(result.targetId, "seg-001:sentence-3");
});

test("a disabled host kill switch routes warnings straight to approval with zero calls", () => {
  const result = route(ENDING_WARNING, { ollamaEnabled: false });
  assert.equal(result.route, "approval");
  assert.deepEqual(result.budget, { ollamaAttempts: 0, codexAttempts: 0 });
  assert.equal(result.reason, "ollama_text_disabled");
});

test("ollama enabled but runtime-unavailable also routes warnings to approval, not Codex", () => {
  const result = route(ENDING_WARNING, { ollamaAvailable: false });
  assert.equal(result.route, "approval");
  assert.deepEqual(result.budget, { ollamaAttempts: 0, codexAttempts: 0 });
  assert.equal(result.reason, "ollama_unavailable");
});

test("critical semantic violations bypass Ollama entirely: Codex medium once, high once", () => {
  const result = route(CRITICAL_SEMANTIC);
  assert.equal(result.route, "codex_repair");
  assert.deepEqual(result.budget, { ollamaAttempts: 0, codexAttempts: 2 });
  assert.equal(result.fallback, "needs_review");
});

test("critical semantic routing bypasses Ollama even when Ollama is disabled or unavailable", () => {
  assert.equal(route(CRITICAL_SEMANTIC, { ollamaEnabled: false }).route, "codex_repair");
  assert.equal(route(CRITICAL_SEMANTIC, { ollamaAvailable: false }).route, "codex_repair");
});

test("scope-class failures never get an automated repair attempt", () => {
  const result = route(SCOPE_FAILURE);
  assert.equal(result.route, "needs_review");
  assert.deepEqual(result.budget, { ollamaAttempts: 0, codexAttempts: 0 });
  assert.equal(result.fallback, null);
});

test("scope-class failures win even under critical severity with any Ollama state", () => {
  assert.equal(route(SCOPE_FAILURE, { ollamaEnabled: false }).route, "needs_review");
  assert.equal(route(SCOPE_FAILURE, { ollamaAvailable: false }).route, "needs_review");
});

test("an unsupported severity/failureClass combination fails closed", () => {
  assert.throws(
    () => route({ severity: "critical", failureClass: "style" }),
    error => error.code === "llm_route_unsupported"
  );
  assert.throws(
    () => route({ severity: "info", failureClass: "style" }),
    error => error.code === "llm_route_unsupported"
  );
});

test("a missing or malformed violation fails closed", () => {
  assert.throws(() => classifyRepairRoute({ violation: null, ollamaEnabled: true, ollamaAvailable: true }), error => error.code === "llm_route_violation_invalid");
  assert.throws(() => classifyRepairRoute({ ollamaEnabled: true, ollamaAvailable: true }), error => error.code === "llm_route_violation_invalid");
});

test("budget is the only call-count authority — same route always yields the same fixed budget", () => {
  const a = route(ENDING_WARNING);
  const b = route({ ...ENDING_WARNING, targetId: "seg-002:sentence-9" });
  assert.deepEqual(a.budget, b.budget);
  const c = route(CRITICAL_SEMANTIC);
  const d = route({ ...CRITICAL_SEMANTIC, targetId: "seg-009:sentence-1" });
  assert.deepEqual(c.budget, d.budget);
});
