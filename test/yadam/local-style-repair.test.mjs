import test from "node:test";
import assert from "node:assert/strict";
import { buildRepairEnvelope, classifyViolation, validateRepairCandidate } from "../../scripts/lib/yadam/repair-validator.mjs";

const SENTENCES = [
  "첫째 사건이 있었습니다.",
  "둘째 사건도 있었습니다.",
  "셋째 사건도 있었습니다.",
  "넷째 사건은 달랐지요.",
  "다섯째 춘향 이야기였지요."
];
const SOURCE_TEXT = SENTENCES.join(" ");
const SCENE = { sceneId: "ep01-s001", sourceText: SOURCE_TEXT };
const TARGET_VIOLATION = { sceneId: "ep01-s001", sentenceIndex: 2, checkId: "ending_repeat", severity: "warning", message: "ending repeated" };

test("classifyViolation maps a script-validators violation into severity/failureClass/targetId", () => {
  const classified = classifyViolation(TARGET_VIOLATION);
  assert.equal(classified.severity, "warning");
  assert.equal(classified.failureClass, "style");
  assert.equal(classified.targetId, "ep01-s001:2");
});

test("classifyViolation preserves a critical severity while still classifying style violations", () => {
  assert.equal(classifyViolation({ ...TARGET_VIOLATION, severity: "critical" }).severity, "critical");
  assert.equal(classifyViolation({ sceneId: null, sentenceIndex: null, severity: "warning" }).targetId, null);
});

test("buildRepairEnvelope exposes only the failed sentence and its immediate neighbors", () => {
  const envelope = buildRepairEnvelope({ segment: SCENE, violations: [TARGET_VIOLATION], invariants: {} });
  assert.deepEqual(envelope.sentences.map(x => x.sentenceIndex), [1, 2, 3]);
  assert.deepEqual(envelope.allowedReplacements, [{ sceneId: "ep01-s001", sentenceIndex: 2 }]);
  assert.equal(envelope.sentences.find(x => x.sentenceIndex === 2).text, SENTENCES[2]);
});

test("buildRepairEnvelope clamps neighbor exposure at the scene boundaries", () => {
  const envelope = buildRepairEnvelope({
    segment: SCENE,
    violations: [{ sceneId: "ep01-s001", sentenceIndex: 0 }],
    invariants: {}
  });
  assert.deepEqual(envelope.sentences.map(x => x.sentenceIndex), [0, 1]);
  assert.deepEqual(envelope.allowedReplacements, [{ sceneId: "ep01-s001", sentenceIndex: 0 }]);
});

test("buildRepairEnvelope merges neighbor windows across multiple targets in the same scene", () => {
  const envelope = buildRepairEnvelope({
    segment: SCENE,
    violations: [
      { sceneId: "ep01-s001", sentenceIndex: 0 },
      { sceneId: "ep01-s001", sentenceIndex: 4 }
    ],
    invariants: {}
  });
  assert.deepEqual(envelope.sentences.map(x => x.sentenceIndex), [0, 1, 3, 4]);
  assert.deepEqual(envelope.allowedReplacements, [
    { sceneId: "ep01-s001", sentenceIndex: 0 },
    { sceneId: "ep01-s001", sentenceIndex: 4 }
  ]);
});

test("a candidate that edits an out-of-scope sentence is rejected as scope_violation", () => {
  const envelope = buildRepairEnvelope({ segment: SCENE, violations: [TARGET_VIOLATION], invariants: {} });
  const candidateSentences = [...SENTENCES];
  candidateSentences[0] = "완전히 다른 첫째 사건이에요.";
  candidateSentences[2] = "셋째 사건은 달랐네요.";
  const result = validateRepairCandidate({ segment: SCENE, envelope, candidateText: candidateSentences.join(" ") });
  assert.equal(result.accepted, false);
  assert.equal(result.rejectedBy, "scope_violation");
  assert.equal(result.text, SOURCE_TEXT);
});

test("a candidate with a different sentence count is rejected as scope_violation", () => {
  const envelope = buildRepairEnvelope({ segment: SCENE, violations: [TARGET_VIOLATION], invariants: {} });
  const candidateSentences = [...SENTENCES];
  candidateSentences.splice(2, 1, "셋째 문장 A.", "셋째 문장 B.");
  const result = validateRepairCandidate({ segment: SCENE, envelope, candidateText: candidateSentences.join(" ") });
  assert.equal(result.accepted, false);
  assert.equal(result.rejectedBy, "scope_violation");
  assert.equal(result.text, SOURCE_TEXT);
});

test("a candidate that drops a locked name or fact is rejected as identity_violation", () => {
  const envelope = buildRepairEnvelope({ segment: SCENE, violations: [{ sceneId: "ep01-s001", sentenceIndex: 4 }], invariants: {} });
  const candidateSentences = [...SENTENCES];
  candidateSentences[4] = "다섯째 이야기였지요.";
  const result = validateRepairCandidate({
    segment: SCENE, envelope, candidateText: candidateSentences.join(" "),
    invariants: { names: ["춘향"] }
  });
  assert.equal(result.accepted, false);
  assert.equal(result.rejectedBy, "identity_violation");
  assert.equal(result.text, SOURCE_TEXT);
});

test("a candidate that does not clear the target violation is rejected as no_improvement", () => {
  const envelope = buildRepairEnvelope({ segment: SCENE, violations: [TARGET_VIOLATION], invariants: {} });
  const candidateSentences = [...SENTENCES];
  candidateSentences[2] = "셋째 사건은 몹시 컸습니다.";
  const result = validateRepairCandidate({ segment: SCENE, envelope, candidateText: candidateSentences.join(" ") });
  assert.equal(result.accepted, false);
  assert.equal(result.rejectedBy, "no_improvement");
  assert.equal(result.text, SOURCE_TEXT);
});

test("a candidate that clears the target violation without new non-target violations is accepted", () => {
  const envelope = buildRepairEnvelope({ segment: SCENE, violations: [TARGET_VIOLATION], invariants: {} });
  const candidateSentences = [...SENTENCES];
  candidateSentences[2] = "셋째 사건은 달랐네요.";
  const candidateText = candidateSentences.join(" ");
  const result = validateRepairCandidate({ segment: SCENE, envelope, candidateText });
  assert.equal(result.accepted, true);
  assert.equal(result.rejectedBy, null);
  assert.equal(result.text, candidateText);
});
