/**
 * Applies at most one validated local style repair per warning-severity
 * violation target, before the repaired scene is written or registered.
 *
 * Routing and the call-count budget are owned entirely by
 * llm-route-policy.mjs (warnings get exactly one Ollama attempt, then fall
 * back to approval — never Codex). Acceptance is owned entirely by
 * repair-validator.mjs. This module only wires the two together: it never
 * retries a rejected candidate and never mutates text after approval 2.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isOllamaTextEnabled } from "../yadam/images/model-lock.mjs";
import { createOllamaTextEngine } from "../providers/ollama-text.mjs";
import { classifyRepairRoute } from "../pipeline/llm-route-policy.mjs";
import { recordLlmAttempt } from "../pipeline/llm-metrics.mjs";
import { buildRepairEnvelope, classifyViolation, validateRepairCandidate } from "./repair-validator.mjs";
import { readJson } from "../pipeline/atomic-store.mjs";

const SCHEMA_PATH = fileURLToPath(new URL("../../../schemas/yadam/local-style-repair.schema.json", import.meta.url));
const PROMPT_PATH = fileURLToPath(new URL("../../../prompts/yadam/local-style-repair.md", import.meta.url));

/**
 * A checkpoint-resumed generateJson call already has its metric row from the
 * attempt that created the checkpoint (or, after a true crash/resume, this is
 * the first write for that identity). Either way, `llm_metric_duplicate`
 * here means "this exact attempt is already recorded" — a no-op, not an
 * error — so a resumed repair never appears as a second, phantom attempt.
 */
async function recordLlmAttemptOnce(jobDir, metric) {
  try {
    await recordLlmAttempt(jobDir, metric);
  } catch (error) {
    if (error.code !== "llm_metric_duplicate") throw error;
  }
}

function repairError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Fails closed if approval 2 has already been granted for this job. Style
 * repair only ever runs before script registration/approval; a caller
 * invoking it afterward (e.g. a mistaken re-run) must not mutate approved
 * text.
 */
export async function assertRepairAllowed({ jobDir, manifestPath = "artifact-manifest.json" }) {
  let manifest;
  try {
    manifest = await readJson(join(jobDir, manifestPath));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const approved = (manifest?.artifacts || []).some(
    entry => entry.logicalRole === "yadam.approval.2" && entry.gateStatus === "pass"
  );
  if (approved) {
    throw repairError("repair_after_approval_forbidden", "Script repair is forbidden after approval 2 has been granted");
  }
}

/**
 * Repairs the warning-severity violations local to one scene, applying at
 * most one accepted candidate per distinct target sentence.
 *
 * @param {object} args
 * @param {string} args.jobDir
 * @param {string} args.jobId
 * @param {string} args.workspaceRoot
 * @param {object} args.hostConfig
 * @param {{ sceneId: string, sourceText: string }} args.scene
 * @param {Array<object>} args.violations Localized violations for this scene (script-validators shape).
 * @param {object} [args.invariants] `{ names?: string[], facts?: string[] }` immutable content the repair must preserve.
 * @param {object} [args.scriptQa] Profile scriptQa config passed through to the quality-delta check.
 * @param {(opts: object) => object} [args.createTextEngineImpl]
 */
export async function repairSceneWarnings({
  jobDir,
  jobId,
  workspaceRoot = process.cwd(),
  hostConfig = {},
  scene,
  violations,
  invariants = {},
  scriptQa,
  createTextEngineImpl = createOllamaTextEngine
}) {
  await assertRepairAllowed({ jobDir });

  const sceneViolations = (violations || []).filter(v => v.sceneId === scene.sceneId);
  const targetIndexes = [...new Set(sceneViolations.map(v => v.sentenceIndex).filter(Number.isInteger))].sort((a, b) => a - b);
  if (targetIndexes.length === 0) {
    return Object.freeze({ sourceText: scene.sourceText, repairs: Object.freeze([]) });
  }

  const ollamaEnabled = isOllamaTextEnabled(hostConfig);
  const [schema, systemPrompt] = await Promise.all([
    readFile(SCHEMA_PATH, "utf8").then(JSON.parse),
    readFile(PROMPT_PATH, "utf8")
  ]);
  const engine = ollamaEnabled ? createTextEngineImpl({ workspaceRoot, hostConfig }) : null;

  let currentText = scene.sourceText;
  const repairs = [];

  for (const sentenceIndex of targetIndexes) {
    const violation = sceneViolations.find(v => v.sentenceIndex === sentenceIndex);
    const classified = classifyViolation(violation);
    const targetId = classified.targetId;
    const routeDecision = classifyRepairRoute({
      violation: classified,
      profile: null,
      ollamaEnabled,
      ollamaAvailable: ollamaEnabled
    });

    if (routeDecision.route !== "ollama_repair") {
      repairs.push(Object.freeze({ sentenceIndex, applied: false, route: routeDecision.route, reason: routeDecision.reason }));
      continue;
    }

    const envelope = buildRepairEnvelope({
      segment: { sceneId: scene.sceneId, sourceText: currentText },
      violations: sceneViolations,
      invariants
    });

    const startedAt = Date.now();
    let generated;
    try {
      generated = await engine.generateJson({
        jobId,
        stageId: "segment_repair",
        targetId,
        system: systemPrompt,
        user: JSON.stringify({ sceneId: envelope.sceneId, sentences: envelope.sentences, allowedReplacements: envelope.allowedReplacements, invariants: envelope.invariants, violation: violation.message }),
        schema,
        jobDir,
        route: routeDecision.route
      });
    } catch (error) {
      await recordLlmAttemptOnce(jobDir, {
        jobId, stageId: "segment_repair", targetId, attempt: 1,
        engineId: "ollama-text", model: null, reasoningEffort: null, policyTier: "local",
        inputChars: systemPrompt.length, outputChars: 0, durationMs: Date.now() - startedAt,
        outcome: "fail", route: routeDecision.route, promotionOutcome: "rejected", rejectedBy: error.code
      });
      repairs.push(Object.freeze({ sentenceIndex, applied: false, route: routeDecision.route, rejectedBy: error.code }));
      continue;
    }

    const validation = validateRepairCandidate({
      segment: { sceneId: scene.sceneId, sourceText: currentText },
      envelope,
      candidateText: generated.value.repairedText,
      invariants,
      scriptQa
    });

    await recordLlmAttemptOnce(jobDir, {
      jobId, stageId: "segment_repair", targetId, attempt: 1,
      engineId: "ollama-text", model: generated.model, modelDigest: generated.modelDigest,
      reasoningEffort: null, policyTier: "local",
      inputChars: systemPrompt.length, outputChars: generated.value.repairedText.length,
      durationMs: generated.durations?.totalMs ?? (Date.now() - startedAt),
      outcome: validation.accepted ? "pass" : "fail",
      route: routeDecision.route,
      promotionOutcome: validation.accepted ? "accepted" : "rejected",
      rejectedBy: validation.rejectedBy
    });

    if (validation.accepted) {
      currentText = validation.text;
      repairs.push(Object.freeze({ sentenceIndex, applied: true, route: routeDecision.route }));
    } else {
      repairs.push(Object.freeze({ sentenceIndex, applied: false, route: routeDecision.route, rejectedBy: validation.rejectedBy }));
    }
  }

  return Object.freeze({ sourceText: currentText, repairs: Object.freeze(repairs) });
}
