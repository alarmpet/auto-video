import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadOllamaModelLock, verifyOllamaModelInfo } from "../../scripts/lib/yadam/images/model-lock.mjs";
import { updateOllamaLock } from "../../scripts/update-ollama-model-lock.mjs";
import { createOllamaVisionCritic } from "../../scripts/lib/yadam/images/ollama-vision-critic.mjs";
import { createOllamaPromptAuthor, isOllamaTextEnabled } from "../../scripts/lib/yadam/images/ollama-prompt-author.mjs";

const workspaceRoot = process.cwd();
const DIGEST = "4eb23ef187e2c5462566d6a1d3bbbc2f1346d0b4327cbb66d58fffbcc9b2b05c";

test("text and vision consumers read the same locked model", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  assert.equal(lock.model, "gemma4:12b");
  assert.equal(lock.digest, DIGEST);
  assert.equal(lock.quantization, "Q4_K_M");
});

test("Ollama model information must match every locked field", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  assert.deepEqual(
    verifyOllamaModelInfo(lock, {
      name: lock.model,
      digest: lock.digest,
      size: lock.sizeBytes,
      details: { quantization_level: lock.quantization },
      capabilities: lock.capabilities
    }),
    { model: lock.model, digest: lock.digest, sizeBytes: lock.sizeBytes, quantization: lock.quantization, capabilities: lock.capabilities }
  );
  assert.throws(
    () => verifyOllamaModelInfo(lock, { name: lock.model, digest: lock.digest, size: lock.sizeBytes, details: { quantization_level: "Q8_0" }, capabilities: lock.capabilities }),
    error => error.code === "ollama_model_quantization_mismatch"
  );
});

test("re-lock rejects an unconfirmed digest change", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  await assert.rejects(
    updateOllamaLock({ expectedCurrentDigest: lock.digest, acceptedNewDigest: "f".repeat(64), observedDigest: "e".repeat(64) }),
    error => error.code === "ollama_relock_confirmation_mismatch"
  );
});

test("Ollama consumers reject a caller-supplied model that differs from the validated lock", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  assert.throws(
    () => createOllamaVisionCritic({ baseUrl: "http://127.0.0.1:11434", lock, model: "other:model" }),
    error => error.code === "vision_model_not_locked"
  );
  assert.throws(
    () => createOllamaPromptAuthor({ baseUrl: "http://127.0.0.1:11434", lock, model: "other:model" }),
    error => error.code === "prompt_author_model_not_locked"
  );
});

test("existing Ollama consumer call shapes load the shared lock internally", async () => {
  const requests = [];
  const critic = createOllamaVisionCritic({
    baseUrl: "http://127.0.0.1:11434",
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return new Response("", { status: 503 });
    }
  });
  const result = await critic.inspect({
    imageBytes: Buffer.from("image"),
    request: { render: { seed: 1 }, identity: {}, story: {}, composition: {}, purpose: "scene" }
  });
  assert.equal(result.model, "gemma4:12b");
  assert.equal(requests[0].model, result.model);
});

test("the checked-in host example disables local Ollama text by default", async () => {
  const hostExample = JSON.parse(await readFile("config/host.local.example.json", "utf8"));
  assert.equal(hostExample.llm?.ollamaTextEnabled, false);
});

test("the Ollama text kill switch defaults safely and makes no request when disabled", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  let calls = 0;
  const author = createOllamaPromptAuthor({
    baseUrl: "http://127.0.0.1:11434",
    lock,
    hostConfig: { llm: { ollamaTextEnabled: false } },
    fetchImpl: async () => { calls += 1; throw new Error("must not call Ollama"); }
  });
  assert.equal(isOllamaTextEnabled({}), false);
  assert.equal(isOllamaTextEnabled({ llm: { ollamaTextEnabled: true } }), true);
  assert.deepEqual(
    await author.authorSlotVisualFields({ visualSlotId: "slot-1", narrativeText: "장면" }),
    { ok: false, errorCode: "ollama_text_disabled", model: lock.model }
  );
  assert.equal(calls, 0);
});
