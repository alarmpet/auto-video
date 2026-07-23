import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import {
  performAllChecks,
  performSceneChecks,
  checkCrossSegmentNgramBoundary,
  tokenizeForNgram,
  ngramSet
} from "../../scripts/lib/yadam/script-validators.mjs";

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

test("local violations retain the sentence where they occur", () => {
  const result = performSceneChecks([
    {
      segmentId: "segment-01",
      sceneId: "ep01-s001",
      sourceText: "첫 문장입니다. 둘째 문장입니다.\n[메타]\n\"셋째 문장입니다. 넷째 문장입니다."
    }
  ], SCRIPT_QA);

  assert.equal(result.violations.find(row => row.checkId === "meta")?.sentenceIndex, 2);
  assert.equal(result.violations.find(row => row.checkId === "quote_pair")?.sentenceIndex, 3);
});

test("quote pair violations locate their own unmatched quote types across sentences", () => {
  const result = performSceneChecks([
    {
      segmentId: "segment-01",
      sceneId: "ep01-s001",
      sourceText: "\u201cAn unmatched smart opening is here. A separate standard quote is \"unmatched."
    }
  ], SCRIPT_QA);
  const violations = result.violations.filter(row => row.checkId === "quote_pair");

  assert.deepEqual(violations.map(({ sentenceIndex, message }) => ({ sentenceIndex, message })), [
    { sentenceIndex: 0, message: "Smart quotes mismatch: open 1 vs close 0" },
    { sentenceIndex: 1, message: "Standard quotes are odd: 1" }
  ]);
});

test("smart quote closing imbalances locate the first unmatched closing quote", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "\u201dAn unmatched closing quote. \u201cA matched quote.\u201d" }
  ], SCRIPT_QA);
  const violation = result.violations.find(row => row.checkId === "quote_pair");

  assert.equal(violation.sentenceIndex, 0);
  assert.equal(violation.message, "Smart quotes mismatch: open 1 vs close 2");
});

test("smart quote opening imbalances locate the last unmatched opening regardless of encounter order", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "\u201dClosing appears first." },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: "\u201cFirst opening." },
    { segmentId: "segment-03", sceneId: "ep01-s003", sourceText: "\u201cLast unmatched opening." }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0 });
  const violation = result.violations.find(row => row.checkId === "quote_pair");

  assert.deepEqual({ ...violation, message: undefined }, {
    checkId: "quote_pair",
    segmentId: "segment-03",
    sceneId: "ep01-s003",
    sentenceIndex: 0,
    severity: "warning",
    message: undefined
  });
  assert.equal(violation.message, "Smart quotes mismatch: open 2 vs close 1");
});

test("CRLF meta lines use their actual delimiter widths when locating repeated sentences", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "A.\r\nA.\r\nA.\r\n[meta]" }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0 });
  const violation = result.violations.find(row => row.checkId === "meta");

  assert.equal(violation.sentenceIndex, 3);
  assert.match(violation.message, /Line 4/u);
});

test("sentence locations preserve unpunctuated newline lines and legacy punctuation splitting", () => {
  const result = performSceneChecks([
    {
      segmentId: "segment-01",
      sceneId: "ep01-s001",
      sourceText: "甲\n둘째.漢字? 셋째!"
    }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0 });
  const violations = result.violations.filter(row => row.checkId === "hanja");

  assert.deepEqual(violations.map(({ sentenceIndex, message }) => ({ sentenceIndex, message })), [
    { sentenceIndex: 0, message: "Hanja character: 甲" },
    { sentenceIndex: 1, message: "Hanja character: 漢" },
    { sentenceIndex: 1, message: "Hanja character: 字" }
  ]);
});

test("newline-delimited narration without punctuation retains indexes for affected checks", () => {
  const result = performSceneChecks([
    {
      segmentId: "segment-01",
      sceneId: "ep01-s001",
      sourceText: "첫째습니다\n둘째습니다\n셋째습니다"
    }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0, endings: ["습니다"] });

  assert.equal(result.violations.find(row => row.checkId === "seumnida_3")?.sentenceIndex, 2);
  assert.equal(result.violations.find(row => row.checkId === "ending_repeat")?.sentenceIndex, 2);
});

test("quote pairs may open and close across canonical scene boundaries", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "“Smart begins.\n\"Standard begins." },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: "Smart ends”\nStandard ends.\"" }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0 });

  assert.equal(result.violations.some(row => row.checkId === "quote_pair"), false);
});

test("unmatched rendered quote types map to their actual scene and legacy sentence", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "First sentence. “Smart opening continues" },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: "Second sentence. Standard trailing.\"" }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0 });
  const violations = result.violations.filter(row => row.checkId === "quote_pair");

  assert.deepEqual(violations.map(({ segmentId, sceneId, sentenceIndex, message }) => ({ segmentId, sceneId, sentenceIndex, message })), [
    {
      segmentId: "segment-01",
      sceneId: "ep01-s001",
      sentenceIndex: 1,
      message: "Smart quotes mismatch: open 1 vs close 0"
    },
    {
      segmentId: "segment-02",
      sceneId: "ep01-s002",
      sentenceIndex: 1,
      message: "Standard quotes are odd: 1"
    }
  ]);
});

test("a later narration block identifies its exact legacy-split sentence", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: '첫째. "대사입니다." 둘째 문장입니다.' }
  ], { ...SCRIPT_QA, narrationBlockMax: 5 });
  const violation = result.violations.find(row => row.checkId === "narration_block");

  assert.equal(violation.sentenceIndex, 1);
});

test("time redundancy detects a rendered cross-scene match and localizes the later occurrence", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "첫 장면 끝의 삼 년" },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: "3년이 시작하는 다음 장면." }
  ], SCRIPT_QA);
  const violation = result.violations.find(row => row.checkId === "time_redundancy");

  assert.deepEqual({ ...violation, message: undefined }, {
    checkId: "time_redundancy",
    segmentId: "segment-02",
    sceneId: "ep01-s002",
    sentenceIndex: 0,
    severity: "warning",
    message: undefined
  });
  assert.match(violation.message, /within 200 chars/u);
});

test("time redundancy excludes rendered cross-scene matches beyond its configured window", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "삼 년" },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: `${"가".repeat(200)} 3년.` }
  ], SCRIPT_QA);

  assert.equal(result.violations.some(row => row.checkId === "time_redundancy"), false);
});

test("a narration block spanning scenes is reported on the later scene", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "Alpha." },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: "Bravo." }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0, narrationBlockMax: 10 });

  const violation = result.violations.find(row => row.checkId === "narration_block");
  assert.deepEqual({ ...violation, message: undefined }, {
    checkId: "narration_block",
    segmentId: "segment-02",
    sceneId: "ep01-s002",
    sentenceIndex: 0,
    severity: "warning",
    message: undefined
  });
});

test("narration overflow on a canonical separator resolves to the next scene", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "AAAAA" },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: "B" }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0, narrationBlockMax: 5 });

  const violation = result.violations.find(row => row.checkId === "narration_block");
  assert.deepEqual({ ...violation, message: undefined }, {
    checkId: "narration_block",
    segmentId: "segment-02",
    sceneId: "ep01-s002",
    sentenceIndex: 0,
    severity: "warning",
    message: undefined
  });
});

test("a spanning narration block localizes the first excess character in the middle scene", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "AAAA" },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: "One. Two." },
    { segmentId: "segment-03", sceneId: "ep01-s003", sourceText: "CCCC" }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0, narrationBlockMax: 11 });

  const violation = result.violations.find(row => row.checkId === "narration_block");
  assert.deepEqual({ ...violation, message: undefined }, {
    checkId: "narration_block",
    segmentId: "segment-02",
    sceneId: "ep01-s002",
    sentenceIndex: 1,
    severity: "warning",
    message: undefined
  });
});

test("adjacent repeated dialogue spanning scenes is reported on the later dialogue", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: '"Same."' },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: '"Same."' }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0 });

  const violation = result.violations.find(row => row.checkId === "adjacent_same_dialogue");
  assert.deepEqual({ ...violation, message: undefined }, {
    checkId: "adjacent_same_dialogue",
    segmentId: "segment-02",
    sceneId: "ep01-s002",
    sentenceIndex: 0,
    severity: "warning",
    message: undefined
  });
});

test("different dialogue across scenes remains valid", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: '"First."' },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: '"Second."' }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0 });

  assert.equal(result.violations.some(row => row.checkId === "adjacent_same_dialogue"), false);
});

test("three narration sentences ending in seumnida across scenes are reported on the third sentence", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "\uCCAB \uBB38\uC7A5 \uC2B5\uB2C8\uB2E4." },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: "\uB450 \uBC88\uC9F8 \uBB38\uC7A5 \uC2B5\uB2C8\uB2E4. \uC138 \uBC88\uC9F8 \uBB38\uC7A5 \uC2B5\uB2C8\uB2E4." }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0 });

  const violation = result.violations.find(row => row.checkId === "seumnida_3");
  assert.deepEqual({ ...violation, message: undefined }, {
    checkId: "seumnida_3",
    segmentId: "segment-02",
    sceneId: "ep01-s002",
    sentenceIndex: 1,
    severity: "warning",
    message: undefined
  });
});

test("time redundancy uses NFC-trimmed rendered scenes for distance and location", () => {
  const result = performSceneChecks([
    { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: "  e\u0301\uC0BC \uB144   " },
    { segmentId: "segment-02", sceneId: "ep01-s002", sourceText: "3\uB144." }
  ], { ...SCRIPT_QA, dialogueRatioMin: 0, timeRedundancyWindowChars: 6 });

  const violation = result.violations.find(row => row.checkId === "time_redundancy");
  assert.deepEqual({ ...violation, message: undefined }, {
    checkId: "time_redundancy",
    segmentId: "segment-02",
    sceneId: "ep01-s002",
    sentenceIndex: 0,
    severity: "warning",
    message: undefined
  });
});

test("legacy wrapper preserves the original check order and dialogue exclusion", () => {
  const result = performAllChecks('"같은 대사입니다."\n"같은 대사입니다."\n문장입니다.');

  assert.deepEqual(result.checks.map(check => check.name), [
    "Hanja check", "Meta info check", "Smart quotes check", "Adjacent same dialogue check",
    "습니다 3연속 check", "Ending repeat check", "Derogatory terms limit check",
    "Dialogue ratio check", "Narration 500 chars limit check", "Double conjunction check",
    "Time redundancy check", "Long sentences check"
  ]);
  assert.deepEqual(result.checks.find(check => check.name === "Ending repeat check").violations, []);
  assert.deepEqual(result.checks.find(check => check.name === "Adjacent same dialogue check").violations, [
    'Adjacent same dialogue: "같은 대사입니다."'
  ]);
});

test("legacy wrapper delegates to scene checks and retains representative legacy strings", async () => {
  const text = '"same dialogue."\n"same dialogue."\nNarration only.';
  const result = performAllChecks(text);
  const source = await readFile(new URL("../../scripts/lib/yadam/script-validators.mjs", import.meta.url), "utf8");

  assert.match(source, /export function performAllChecks\(text\)\s*\{\s*const result = performSceneChecks\(\[\{ segmentId: null, sceneId: null, sourceText: text \}\], LEGACY_SCRIPT_QA\);/u);
  assert.deepEqual(result, {
    gateStatus: "warning",
    checks: [
      { name: "Hanja check", passed: true, violations: [] },
      { name: "Meta info check", passed: true, violations: [] },
      { name: "Smart quotes check", passed: true, violations: [] },
      { name: "Adjacent same dialogue check", passed: false, violations: ['Adjacent same dialogue: "same dialogue."'] },
      { name: "습니다 3연속 check", passed: true, violations: [] },
      { name: "Ending repeat check", passed: true, violations: [] },
      { name: "Derogatory terms limit check", passed: true, violations: [] },
      { name: "Dialogue ratio check", passed: true, violations: [] },
      { name: "Narration 500 chars limit check", passed: true, violations: [] },
      { name: "Double conjunction check", passed: true, violations: [] },
      { name: "Time redundancy check", passed: true, violations: [] },
      { name: "Long sentences check", passed: true, violations: [] }
    ]
  });
});

test("legacy structured defaults preserve the original ending repeat list", () => {
  const source = readFile(new URL("../../scripts/lib/yadam/script-validators.mjs", import.meta.url), "utf8");

  return source.then(contents => {
    const legacyConfig = contents.match(/const LEGACY_SCRIPT_QA = \{[\s\S]*?\n\};/u)?.[0] || "";
    assert.match(legacyConfig, /endings: \["지요", "어요", "을까요", "군요", "네요", "습니다"\]/u);
    assert.doesNotMatch(legacyConfig, /"니까요"/u);
  });
});

test("tokenizeForNgram and ngramSet build stable 5-grams", () => {
  const tokens = tokenizeForNgram("첫째 사건이 있었고 둘째 사건도 있었고 셋째 사건도 있었다");
  assert.ok(tokens.length >= 5);
  const grams = ngramSet(tokens, 5);
  assert.ok(grams.size >= 1);
});

test("checkCrossSegmentNgramBoundary flags shared 5-grams at segment edges", () => {
  const sharedTail =
    "그날 밤 마을 사람들이 모두 모여서 큰 결정을 내렸고 그 결정은 모두를 바꾸었다";
  const scenes = [
    {
      segmentId: "segment-01",
      sceneId: "ep01-s001",
      sourceText: `앞부분 이야기는 달랐습니다. ${sharedTail}`
    },
    {
      segmentId: "segment-02",
      sceneId: "ep01-s010",
      sourceText: `${sharedTail} 그리고 다음 날 아침이 밝았습니다.`
    }
  ];
  const hits = checkCrossSegmentNgramBoundary(scenes, { n: 5, boundaryTokens: 80 });
  assert.ok(hits.length >= 1, "expected at least one cross-segment n-gram hit");
  assert.equal(hits[0].checkId, "cross_segment_ngram");
  assert.equal(hits[0].segmentId, "segment-02");
  assert.match(hits[0].message, /Cross-segment 5-gram echo/);
});

test("performSceneChecks includes cross_segment_ngram check for multi-segment input", () => {
  const shared =
    "그날 밤 마을 사람들이 모두 모여서 큰 결정을 내렸고 그 결정은 모두를 바꾸었다";
  const result = performSceneChecks(
    [
      { segmentId: "segment-01", sceneId: "ep01-s001", sourceText: `도입부입니다. ${shared}` },
      { segmentId: "segment-02", sceneId: "ep01-s010", sourceText: `${shared} 이어서 결말이 옵니다.` }
    ],
    SCRIPT_QA
  );
  const check = result.checks.find(c => c.name === "Cross-segment n-gram boundary check");
  assert.ok(check, "cross-segment check must be present");
  assert.equal(check.passed, false);
  assert.ok(result.violations.some(v => v.checkId === "cross_segment_ngram"));
});

test("production QA reports use structured schema 1.1.0 while other artifacts stay 1.0.0", async () => {
  const source = await readFile(new URL("../../scripts/lib/yadam/script-service.mjs", import.meta.url), "utf8");

  assert.match(source, /const qaReportPayload = \{\s*schemaVersion: "1\.1\.0"/u);
  assert.match(source, /artifactId: "yadam-qa-report",[\s\S]*?schemaVersion: "1\.1\.0"/u);
  assert.match(source, /logicalRole: "yadam\.script\.final_text",[\s\S]*?schemaVersion: "1\.0\.0"/u);
  assert.match(source, /artifactId: "yadam-coverage-report",[\s\S]*?schemaVersion: "1\.0\.0"/u);
});

test("the schema accepts the structured production QA payload", async () => {
  const schema = JSON.parse(await readFile(new URL("../../schemas/yadam/qa-report.schema.json", import.meta.url), "utf8"));
  const result = performSceneChecks([{ segmentId: "segment-01", sceneId: "scene-01", sourceText: "Narration only." }], SCRIPT_QA);
  const validate = new Ajv2020({ strict: false }).compile(schema);

  assert.equal(validate({ schemaVersion: "1.1.0", jobId: "job-01", stageId: "yadam.script.qa.v1", inputHash: "a".repeat(64), gateStatus: result.gateStatus, checks: result.checks }), true, JSON.stringify(validate.errors));
});
