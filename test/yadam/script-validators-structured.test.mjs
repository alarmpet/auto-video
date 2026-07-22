import assert from "node:assert/strict";
import test from "node:test";
import { performSceneChecks } from "../../scripts/lib/yadam/script-validators.mjs";

const SCRIPT_QA = {
  dialogueRatioMin: 0.35,
  endingRepeatLimit: 3,
  endings: ["."],
  derogatoryMax: 2,
  longSentenceChars: 25,
  longSentenceRatioMax: 0.2,
  narrationBlockMax: 500,
  timeRedundancyWindowChars: 200
};

test("ending repeat violations identify the exact scene and sentence", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "First. Second. Third." }
  ], SCRIPT_QA);
  const violation = result.violations.find(row => row.checkId === "ending_repeat");

  assert.deepEqual({ ...violation, message: undefined }, {
    checkId: "ending_repeat",
    segmentId: "segment-01",
    sceneId: "ep01-s001",
    sentenceIndex: 2,
    severity: "warning",
    message: undefined
  });
  assert.match(violation.message, /repeated 3 times/);
});

test("dialogue ratio is script-scoped and never a local text target", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "Narration only." }
  ], SCRIPT_QA);
  const violation = result.violations.find(row => row.checkId === "dialogue_ratio");

  assert.equal(violation.segmentId, null);
  assert.equal(violation.sceneId, null);
  assert.equal(violation.sentenceIndex, null);
  assert.equal(violation.severity, "warning");
});
