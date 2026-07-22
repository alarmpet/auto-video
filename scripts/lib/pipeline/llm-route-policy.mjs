/**
 * Single authority for where a script-quality violation's repair goes and how
 * many attempts it may spend. `budget` is the only call-count authority —
 * tier policy (llm-policy.mjs) only selects which reasoning effort each
 * budgeted Codex attempt uses.
 *
 * Fixed routing rules (never overridable by config):
 * - scope-class violations never get an automated repair attempt.
 * - warning-severity violations get at most one local Ollama attempt, then
 *   fall back to approval. They never escalate to Codex.
 * - critical semantic violations bypass Ollama entirely: at most Codex
 *   medium once and high once (two attempts total).
 */

function routeError(code, message, extra) {
  return Object.assign(new Error(message), { code, ...extra });
}

const NO_BUDGET = Object.freeze({ ollamaAttempts: 0, codexAttempts: 0 });

function warningRoute({ violation, ollamaEnabled, ollamaAvailable }) {
  if (!ollamaEnabled) {
    return Object.freeze({
      route: "approval",
      targetId: violation.targetId ?? null,
      budget: NO_BUDGET,
      fallback: null,
      reason: "ollama_text_disabled"
    });
  }
  if (!ollamaAvailable) {
    return Object.freeze({
      route: "approval",
      targetId: violation.targetId ?? null,
      budget: NO_BUDGET,
      fallback: null,
      reason: "ollama_unavailable"
    });
  }
  return Object.freeze({
    route: "ollama_repair",
    targetId: violation.targetId ?? null,
    budget: Object.freeze({ ollamaAttempts: 1, codexAttempts: 0 }),
    fallback: "approval",
    reason: "warning_local_repair"
  });
}

function criticalSemanticRoute(violation) {
  return Object.freeze({
    route: "codex_repair",
    targetId: violation.targetId ?? null,
    budget: Object.freeze({ ollamaAttempts: 0, codexAttempts: 2 }),
    fallback: "needs_review",
    reason: "critical_semantic_repair"
  });
}

function scopeRoute(violation) {
  return Object.freeze({
    route: "needs_review",
    targetId: violation.targetId ?? null,
    budget: NO_BUDGET,
    fallback: null,
    reason: "scope_failure"
  });
}

/**
 * @param {object} args
 * @param {object} args.violation `{ severity: "warning"|"critical", failureClass: "style"|"semantic"|"scope", targetId?: string }`
 * @param {object} [args.profile] Reserved for future stage-scoped overrides; not consulted for the fixed rules above.
 * @param {boolean} args.ollamaEnabled Host kill switch (`hostConfig.llm.ollamaTextEnabled`).
 * @param {boolean} args.ollamaAvailable Runtime preflight/availability signal.
 * @returns {{ route: string, targetId: string|null, budget: { ollamaAttempts: number, codexAttempts: number }, fallback: string|null, reason: string }}
 */
export function classifyRepairRoute({ violation, profile, ollamaEnabled, ollamaAvailable }) {
  if (!violation || typeof violation !== "object") {
    throw routeError("llm_route_violation_invalid", "violation must be an object");
  }
  const { severity, failureClass } = violation;

  if (failureClass === "scope") {
    return scopeRoute(violation);
  }
  if (severity === "critical" && failureClass === "semantic") {
    return criticalSemanticRoute(violation);
  }
  if (severity === "warning") {
    return warningRoute({ violation, ollamaEnabled, ollamaAvailable });
  }
  throw routeError(
    "llm_route_unsupported",
    `Repair routing only handles warning severity and critical semantic/scope failures (got severity=${severity}, failureClass=${failureClass})`,
    { severity, failureClass }
  );
}
