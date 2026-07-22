import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decideDisabledOllamaTextRoute,
  loadOllamaModelLock,
  normalizeOllamaLoopbackOrigin,
  verifyOllamaModelInfo
} from "../../scripts/lib/yadam/images/model-lock.mjs";
import { inspectOllamaModel, updateOllamaLock } from "../../scripts/update-ollama-model-lock.mjs";
import { createOllamaVisionCritic } from "../../scripts/lib/yadam/images/ollama-vision-critic.mjs";
import { preflightImageHost } from "../../scripts/lib/yadam/images/host-preflight.mjs";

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

test("the disabled Ollama text switch sends warnings to approval and critical semantic failures to Codex without a request", () => {
  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { calls += 1; throw new Error("must not request"); };
  try {
    assert.deepEqual(
      decideDisabledOllamaTextRoute({
        hostConfig: { llm: { ollamaTextEnabled: false } },
        violation: { severity: "warning", failureClass: "style" }
      }),
      { route: "approval", reason: "ollama_text_disabled" }
    );
    assert.deepEqual(
      decideDisabledOllamaTextRoute({
        hostConfig: { llm: { ollamaTextEnabled: false } },
        violation: { severity: "critical", failureClass: "semantic" }
      }),
      { route: "codex", reason: "ollama_text_disabled" }
    );
    assert.equal(decideDisabledOllamaTextRoute({ hostConfig: {}, violation: { severity: "warning" } }).route, "approval");
    assert.equal(decideDisabledOllamaTextRoute({ hostConfig: { llm: { ollamaTextEnabled: true } }, violation: { severity: "warning" } }), null);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("every Ollama entry point rejects non-bare-loopback origins before any request", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error("must not request"); };
  const unsafeOrigin = "http://127.0.0.1:11434/proxy";

  assert.equal(normalizeOllamaLoopbackOrigin("http://127.0.0.1:11434"), "http://127.0.0.1:11434");
  assert.equal(normalizeOllamaLoopbackOrigin("http://localhost:11434"), "http://localhost:11434");
  assert.equal(normalizeOllamaLoopbackOrigin("http://[::1]:11434"), "http://[::1]:11434");
  for (const value of [
    "http://192.168.1.10:11434",
    "https://127.0.0.1:11434",
    "http://user:pass@127.0.0.1:11434",
    unsafeOrigin,
    "http://127.0.0.1:11434?proxy=1",
    "http://127.0.0.1:11434#proxy"
  ]) {
    assert.throws(
      () => normalizeOllamaLoopbackOrigin(value),
      error => error.code === "ollama_non_loopback"
    );
  }
  assert.throws(
    () => createOllamaVisionCritic({ baseUrl: unsafeOrigin, lock, fetchImpl }),
    error => error.code === "ollama_non_loopback"
  );
  await assert.rejects(
    inspectOllamaModel({ model: lock.model, baseUrl: unsafeOrigin, fetchImpl }),
    error => error.code === "ollama_non_loopback"
  );
  await assert.rejects(
    preflightImageHost({
      workspaceRoot,
      hostConfig: { comfyui: { baseUrl: "http://127.0.0.1:8188" }, ollama: { baseUrl: unsafeOrigin } },
      fetchImpl
    }),
    error => error.code === "ollama_non_loopback"
  );
  assert.equal(calls, 0);
});

test("host preflight reports one specific model mismatch", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "ollama-preflight-"));
  await mkdir(join(tempRoot, "config", "model-locks"), { recursive: true });
  const standaloneLock = await readFile(join(workspaceRoot, "config", "model-locks", "ollama-gemma4-12b.json"), "utf8");
  await writeFile(join(tempRoot, "config", "model-locks", "ollama-gemma4-12b.json"), standaloneLock);
  await writeFile(join(tempRoot, "config", "model-locks", "yadam-sdxl-ipadapter-v1.json"), JSON.stringify({
    schemaVersion: "1.0.0",
    stackId: "yadam-sdxl-ipadapter-v1",
    ollamaModelLock: "config/model-locks/ollama-gemma4-12b.json",
    customNode: { targetPath: join(tempRoot, "missing-node"), commit: "0".repeat(40) },
    checkpoint: { path: join(tempRoot, "missing-checkpoint"), sizeBytes: 1, sha256: "0".repeat(64) },
    models: {
      clipVision: { targetPath: join(tempRoot, "missing-clip"), sizeBytes: 1, sha256: "0".repeat(64) },
      ipAdapter: { targetPath: join(tempRoot, "missing-ipadapter"), sizeBytes: 1, sha256: "0".repeat(64) }
    },
    fonts: {
      bold: { path: join(tempRoot, "missing-bold"), sizeBytes: 1, sha256: "0".repeat(64) },
      regular: { path: join(tempRoot, "missing-regular"), sizeBytes: 1, sha256: "0".repeat(64) }
    }
  }));
  const lock = await loadOllamaModelLock(tempRoot);
  const fetchImpl = async url => {
    if (url.endsWith("/system_stats")) return Response.json({});
    if (url.endsWith("/queue")) return Response.json({ queue_running: [], queue_pending: [] });
    if (url.endsWith("/object_info")) return Response.json({});
    if (url.endsWith("/api/tags")) return Response.json({ models: [{ name: lock.model, digest: "f".repeat(64), size: lock.sizeBytes }] });
    if (url.endsWith("/api/show")) return Response.json({ details: { quantization_level: lock.quantization, families: ["mllm"] }, capabilities: lock.capabilities });
    throw new Error(`unexpected URL: ${url}`);
  };
  const spawnImpl = () => ({
    stdout: { on(event, callback) { if (event === "data") callback(Buffer.from("0".repeat(40))); } },
    stderr: { on() {} },
    once(event, callback) { if (event === "exit") callback(0); }
  });

  const result = await preflightImageHost({
    workspaceRoot: tempRoot,
    hostConfig: {
      comfyui: { baseUrl: "http://127.0.0.1:8188", autoStart: false },
      ollama: { baseUrl: "http://127.0.0.1:11434" }
    },
    fetchImpl,
    spawnImpl
  });
  const modelFailures = result.failures.filter(failure => failure.code.startsWith("ollama_model_"));
  assert.deepEqual(modelFailures.map(failure => failure.code), ["ollama_model_digest_mismatch"]);
});
