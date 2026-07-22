import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertRepairAllowed, repairSceneWarnings } from "../../scripts/lib/yadam/bounded-repair.mjs";

const SENTENCES = [
  "첫째 사건이 있었습니다.",
  "둘째 사건도 있었습니다.",
  "셋째 사건도 있었습니다.",
  "넷째 사건은 달랐지요."
];
const SOURCE_TEXT = SENTENCES.join(" ");
const TARGET_VIOLATION = { sceneId: "ep01-s001", sentenceIndex: 2, checkId: "ending_repeat", severity: "warning", message: "ending repeated" };

function scene() {
  return { sceneId: "ep01-s001", sourceText: SOURCE_TEXT };
}

async function tempJobDir() {
  return mkdtemp(join(tmpdir(), "bounded-repair-"));
}

function stubEngine(generateJsonImpl) {
  return () => ({ generateJson: generateJsonImpl });
}

test("a scene with no target violations is left untouched with no engine call", async () => {
  const jobDir = await tempJobDir();
  let calls = 0;
  const result = await repairSceneWarnings({
    jobDir, jobId: "job-a", hostConfig: { llm: { ollamaTextEnabled: true } },
    scene: scene(), violations: [], createTextEngineImpl: stubEngine(async () => { calls += 1; })
  });
  assert.equal(result.sourceText, SOURCE_TEXT);
  assert.deepEqual(result.repairs, []);
  assert.equal(calls, 0);
});

test("a disabled host kill switch routes to approval with zero engine calls", async () => {
  const jobDir = await tempJobDir();
  let calls = 0;
  const result = await repairSceneWarnings({
    jobDir, jobId: "job-a", hostConfig: { llm: { ollamaTextEnabled: false } },
    scene: scene(), violations: [TARGET_VIOLATION], createTextEngineImpl: stubEngine(async () => { calls += 1; })
  });
  assert.equal(result.sourceText, SOURCE_TEXT);
  assert.equal(result.repairs.length, 1);
  assert.equal(result.repairs[0].applied, false);
  assert.equal(result.repairs[0].route, "approval");
  assert.equal(calls, 0);
});

test("an accepted candidate is applied and recorded exactly once", async () => {
  const jobDir = await tempJobDir();
  let calls = 0;
  const repaired = [...SENTENCES];
  repaired[2] = "셋째 사건은 달랐네요.";
  const result = await repairSceneWarnings({
    jobDir, jobId: "job-a", hostConfig: { llm: { ollamaTextEnabled: true } },
    scene: scene(), violations: [TARGET_VIOLATION],
    createTextEngineImpl: stubEngine(async () => {
      calls += 1;
      return { value: { repairedText: repaired.join(" ") }, model: "gemma4:12b", modelDigest: "d".repeat(64), durations: { totalMs: 5 } };
    })
  });
  assert.equal(calls, 1);
  assert.equal(result.sourceText, repaired.join(" "));
  assert.equal(result.repairs[0].applied, true);
  assert.equal(result.repairs[0].route, "ollama_repair");

  const rows = (await readFile(join(jobDir, "logs", "llm-metrics.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].targetId, "ep01-s001:2");
  assert.equal(rows[0].outcome, "pass");
  assert.equal(rows[0].promotionOutcome, "accepted");
  assert.equal(rows[0].rejectedBy, null);
  assert.equal(rows[0].modelDigest, "d".repeat(64));
});

test("a rejected candidate keeps the byte-identical original with no local retry", async () => {
  const jobDir = await tempJobDir();
  let calls = 0;
  const outOfScope = [...SENTENCES];
  outOfScope[0] = "완전히 다른 첫째 사건이에요.";
  const result = await repairSceneWarnings({
    jobDir, jobId: "job-a", hostConfig: { llm: { ollamaTextEnabled: true } },
    scene: scene(), violations: [TARGET_VIOLATION],
    createTextEngineImpl: stubEngine(async () => {
      calls += 1;
      return { value: { repairedText: outOfScope.join(" ") }, model: "gemma4:12b", modelDigest: "d".repeat(64), durations: { totalMs: 5 } };
    })
  });
  assert.equal(calls, 1, "no local retry after a rejected candidate");
  assert.equal(result.sourceText, SOURCE_TEXT);
  assert.equal(result.repairs[0].applied, false);
  assert.equal(result.repairs[0].rejectedBy, "scope_violation");

  const rows = (await readFile(join(jobDir, "logs", "llm-metrics.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(rows[0].outcome, "fail");
  assert.equal(rows[0].promotionOutcome, "rejected");
  assert.equal(rows[0].rejectedBy, "scope_violation");
});

test("an engine failure keeps the original text, is classified, and is not retried locally", async () => {
  const jobDir = await tempJobDir();
  let calls = 0;
  const result = await repairSceneWarnings({
    jobDir, jobId: "job-a", hostConfig: { llm: { ollamaTextEnabled: true } },
    scene: scene(), violations: [TARGET_VIOLATION],
    createTextEngineImpl: stubEngine(async () => {
      calls += 1;
      throw Object.assign(new Error("ollama unavailable"), { code: "ollama_text_unavailable" });
    })
  });
  assert.equal(calls, 1);
  assert.equal(result.sourceText, SOURCE_TEXT);
  assert.equal(result.repairs[0].applied, false);
  assert.equal(result.repairs[0].rejectedBy, "ollama_text_unavailable");

  const rows = (await readFile(join(jobDir, "logs", "llm-metrics.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(rows[0].outcome, "fail");
  assert.equal(rows[0].rejectedBy, "ollama_text_unavailable");
});

test("multiple distinct targets in one scene each get exactly one attempt with distinct metric identities", async () => {
  const jobDir = await tempJobDir();
  const calls = [];
  const secondViolation = { sceneId: "ep01-s001", sentenceIndex: 0, checkId: "meta", severity: "warning", message: "meta" };
  const repairedOnce = [...SENTENCES];
  repairedOnce[2] = "셋째 사건은 달랐네요.";
  const result = await repairSceneWarnings({
    jobDir, jobId: "job-a", hostConfig: { llm: { ollamaTextEnabled: true } },
    scene: scene(), violations: [TARGET_VIOLATION, secondViolation],
    createTextEngineImpl: stubEngine(async ({ targetId }) => {
      calls.push(targetId);
      if (targetId === "ep01-s001:2") {
        return { value: { repairedText: repairedOnce.join(" ") }, model: "m", modelDigest: "d".repeat(64), durations: { totalMs: 1 } };
      }
      throw Object.assign(new Error("boom"), { code: "boom" });
    })
  });
  assert.deepEqual(calls.sort(), ["ep01-s001:0", "ep01-s001:2"]);
  assert.equal(result.repairs.length, 2);

  const rows = (await readFile(join(jobDir, "logs", "llm-metrics.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(r => r.targetId).sort(), ["ep01-s001:0", "ep01-s001:2"]);
});

test("assertRepairAllowed passes when no manifest exists yet", async () => {
  const jobDir = await tempJobDir();
  await assert.doesNotReject(assertRepairAllowed({ jobDir }));
});

test("assertRepairAllowed rejects once approval 2 has been granted", async () => {
  const jobDir = await tempJobDir();
  await writeFile(join(jobDir, "artifact-manifest.json"), JSON.stringify({
    artifacts: [{ logicalRole: "yadam.approval.2", gateStatus: "pass" }]
  }));
  await assert.rejects(assertRepairAllowed({ jobDir }), error => error.code === "repair_after_approval_forbidden");
});

test("repairSceneWarnings itself refuses to run after approval 2, before any engine call", async () => {
  const jobDir = await tempJobDir();
  await writeFile(join(jobDir, "artifact-manifest.json"), JSON.stringify({
    artifacts: [{ logicalRole: "yadam.approval.2", gateStatus: "pass" }]
  }));
  let calls = 0;
  await assert.rejects(
    repairSceneWarnings({
      jobDir, jobId: "job-a", hostConfig: { llm: { ollamaTextEnabled: true } },
      scene: scene(), violations: [TARGET_VIOLATION],
      createTextEngineImpl: stubEngine(async () => { calls += 1; })
    }),
    error => error.code === "repair_after_approval_forbidden"
  );
  assert.equal(calls, 0);
});
