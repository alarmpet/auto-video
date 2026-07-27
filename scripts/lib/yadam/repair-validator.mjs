/**
 * Bounds and validates one local style-repair candidate for a single scene.
 *
 * The repair envelope exposes only the failed sentence and its immediate
 * neighbors (context only, never rewritable). Acceptance requires: identical
 * sentence count, every sentence outside `allowedReplacements` byte-for-byte
 * unchanged, every immutable name/fact still present, zero new non-target
 * violations, and a strict decrease in target violations. Any failure keeps
 * the byte-identical original text.
 */

import { performSceneChecks } from "./script-validators.mjs";

const SENTENCE_DELIMITER = /(?<=[.!?])\s+|\n+/u;

function splitSentences(text) {
  return String(text || "")
    .split(SENTENCE_DELIMITER)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * All current script-validators.mjs checks emit `severity: "warning"` with
 * no failureClass — every one of them is a style-class rule (ending
 * repetition, quote pairing, dialogue ratio, etc.). This maps that shape
 * into the { severity, failureClass, targetId } the route policy expects.
 */
export function classifyViolation(violation) {
  const severity = violation?.severity === "critical" ? "critical" : "warning";
  const targetId =
    violation?.sceneId != null && Number.isInteger(violation?.sentenceIndex)
      ? `${violation.sceneId}:${violation.sentenceIndex}`
      : null;
  return Object.freeze({ severity, failureClass: "style", targetId });
}

/**
 * @param {object} args
 * @param {{ sceneId: string, sourceText: string }} args.segment
 * @param {Array<{ sceneId: string, sentenceIndex: number }>} args.violations Violations local to this scene.
 * @param {object} [args.invariants] Passed through unchanged for the caller's prompt payload.
 */
export function buildRepairEnvelope({ segment, violations, invariants }) {
  const sentences = splitSentences(segment.sourceText);
  const targets = [...new Set(
    (violations || [])
      .filter(v => v.sceneId === segment.sceneId && Number.isInteger(v.sentenceIndex) && v.sentenceIndex < sentences.length)
      .map(v => v.sentenceIndex)
  )].sort((a, b) => a - b);

  const exposed = new Set();
  for (const index of targets) {
    if (index > 0) exposed.add(index - 1);
    exposed.add(index);
    if (index < sentences.length - 1) exposed.add(index + 1);
  }
  const sortedExposed = [...exposed].sort((a, b) => a - b);

  return Object.freeze({
    sceneId: segment.sceneId,
    sentences: Object.freeze(sortedExposed.map(sentenceIndex => Object.freeze({ sentenceIndex, text: sentences[sentenceIndex] }))),
    allowedReplacements: Object.freeze(targets.map(sentenceIndex => Object.freeze({ sceneId: segment.sceneId, sentenceIndex }))),
    invariants: invariants || {}
  });
}

function rejected(rejectedBy, originalText) {
  return Object.freeze({ accepted: false, text: originalText, rejectedBy });
}

/**
 * @param {object} args
 * @param {{ sceneId: string, sourceText: string }} args.segment Original scene before repair.
 * @param {ReturnType<typeof buildRepairEnvelope>} args.envelope
 * @param {string} args.candidateText Full candidate scene text returned by the repair model.
 * @param {{ names?: string[], facts?: string[] }} [args.invariants]
 * @param {object} [args.scriptQa] Passed through to performSceneChecks for the quality-delta check.
 */
export function validateRepairCandidate({ segment, envelope, candidateText, invariants, scriptQa }) {
  const originalText = segment.sourceText;
  const originalSentences = splitSentences(originalText);
  const candidateSentences = splitSentences(candidateText);
  const allowedIndexes = new Set(envelope.allowedReplacements.map(r => r.sentenceIndex));

  if (candidateSentences.length !== originalSentences.length) {
    return rejected("scope_violation", originalText);
  }
  for (let index = 0; index < originalSentences.length; index += 1) {
    if (!allowedIndexes.has(index) && candidateSentences[index] !== originalSentences[index]) {
      return rejected("scope_violation", originalText);
    }
  }

  const requiredStrings = [...(invariants?.names || []), ...(invariants?.facts || [])].filter(Boolean);
  for (const required of requiredStrings) {
    if (!candidateText.includes(required)) {
      return rejected("identity_violation", originalText);
    }
  }

  const originalCheck = performSceneChecks([{ segmentId: null, sceneId: envelope.sceneId, sourceText: originalText }], scriptQa);
  const candidateCheck = performSceneChecks([{ segmentId: null, sceneId: envelope.sceneId, sourceText: candidateText }], scriptQa);

  const nonTargetOriginal = originalCheck.violations.filter(v => !allowedIndexes.has(v.sentenceIndex)).length;
  const nonTargetCandidate = candidateCheck.violations.filter(v => !allowedIndexes.has(v.sentenceIndex)).length;
  if (nonTargetCandidate > nonTargetOriginal) {
    return rejected("new_violation", originalText);
  }

  const targetOriginal = originalCheck.violations.filter(v => allowedIndexes.has(v.sentenceIndex)).length;
  const targetCandidate = candidateCheck.violations.filter(v => allowedIndexes.has(v.sentenceIndex)).length;
  if (targetCandidate >= targetOriginal) {
    return rejected("no_improvement", originalText);
  }

  return Object.freeze({ accepted: true, text: candidateText, rejectedBy: null });
}
