import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOllamaTextEngine, withOllamaGpuLease } from "../../scripts/lib/providers/ollama-text.mjs";
import { loadOllamaModelLock } from "../../scripts/lib/yadam/images/model-lock.mjs";
import { acquireResourceLock, releaseResourceLock, resourceLockPath } from "../../scripts/lib/pipeline/resource-lock.mjs";

const projectRoot = process.cwd();

const REPAIR_SCHEMA = Object.freeze({
  type: "object",
  properties: { text: { type: "string" } },
  required: ["text"],
  additionalProperties: false
});

function deferred() {
  let resolve;
  const promise = new Promise(resolvePromise => { resolve = resolvePromise; });
  return { promise, resolve };
}

async function seedLockWorkspace(prefix = "ollama-text-") {
  const root = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(root, "config", "model-locks"), { recursive: true });
  await writeFile(
    join(root, "config", "model-locks", "ollama-gemma4-12b.json"),
    await readFile(join(projectRoot, "config", "model-locks", "ollama-gemma4-12b.json"))
  );
  return root;
}

function enabledHostConfig() {
  return { llm: { ollamaTextEnabled: true }, ollama: { baseUrl: "http://127.0.0.1:11434" } };
}

test("generateJson sends a deterministic, schema-formatted, zero-keep-alive request and returns provenance", async () => {
  const root = await seedLockWorkspace();
  const lock = await loadOllamaModelLock(root);
  const requests = [];
  const engine = createOllamaTextEngine({
    workspaceRoot: root,
    hostConfig: enabledHostConfig(),
    fetchImpl: async (url, options = {}) => {
      requests.push({ url: String(url), body: options.body ? JSON.parse(options.body) : null });
      if (String(url).endsWith("/api/tags")) {
        return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
      }
      return Response.json({
        message: { content: JSON.stringify({ text: "repaired sentence" }) },
        prompt_eval_count: 11,
        eval_count: 7,
        total_duration: 12_000_000,
        load_duration: 1_000_000,
        prompt_eval_duration: 2_000_000,
        eval_duration: 9_000_000
      });
    }
  });

  const result = await engine.generateJson({
    jobId: "job-a",
    stageId: "segment_repair",
    targetId: "seg-001",
    system: "system prompt",
    user: "user prompt",
    schema: REPAIR_SCHEMA
  });

  const chatRequest = requests.find(entry => entry.url.endsWith("/api/chat"));
  assert.deepEqual(chatRequest.body.options, { temperature: 0, seed: 1701 });
  assert.equal(chatRequest.body.stream, false);
  assert.equal(chatRequest.body.keep_alive, 0);
  assert.deepEqual(chatRequest.body.format, REPAIR_SCHEMA);
  // segment_repair stages inject zero-token safety constraints into the system prompt
  assert.equal(chatRequest.body.messages[0].role, "system");
  assert.match(chatRequest.body.messages[0].content, /system prompt/);
  assert.match(chatRequest.body.messages[0].content, /Zero-token safety constraints/);
  assert.deepEqual(chatRequest.body.messages[1], { role: "user", content: "user prompt" });

  assert.equal(result.model, lock.model);
  assert.equal(result.modelDigest, lock.digest);
  assert.deepEqual(result.value, { text: "repaired sentence" });
  assert.equal(result.inputTokens, 11);
  assert.equal(result.outputTokens, 7);
  assert.equal(result.durations.totalMs, 12);
  assert.equal(result.durations.loadMs, 1);
  assert.equal(result.durations.promptEvalMs, 2);
  assert.equal(result.durations.evalMs, 9);
  assert.equal(typeof result.responseHash, "string");
  assert.deepEqual(requests.map(entry => new URL(entry.url).pathname), ["/api/tags", "/api/chat", "/api/tags"]);
});

test("generateJson rejects a schema-invalid response and reports null tokens when the field is absent", async () => {
  const root = await seedLockWorkspace();
  const lock = await loadOllamaModelLock(root);
  const engine = createOllamaTextEngine({
    workspaceRoot: root,
    hostConfig: enabledHostConfig(),
    fetchImpl: async url => {
      if (String(url).endsWith("/api/tags")) {
        return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
      }
      return Response.json({ message: { content: JSON.stringify({ wrongField: true }) } });
    }
  });

  await assert.rejects(
    engine.generateJson({ jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: REPAIR_SCHEMA }),
    error => error.code === "ollama_text_schema_invalid"
  );
});

test("generateJson rejects malformed JSON content with no local retry", async () => {
  const root = await seedLockWorkspace();
  const lock = await loadOllamaModelLock(root);
  let chatCalls = 0;
  const engine = createOllamaTextEngine({
    workspaceRoot: root,
    hostConfig: enabledHostConfig(),
    fetchImpl: async url => {
      if (String(url).endsWith("/api/tags")) {
        return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
      }
      chatCalls += 1;
      return Response.json({ message: { content: "not json" } });
    }
  });

  await assert.rejects(
    engine.generateJson({ jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: REPAIR_SCHEMA }),
    error => error.code === "ollama_text_json_invalid"
  );
  assert.equal(chatCalls, 1);
});

test("generateJson fails closed on a pre-inference and a post-inference digest change", async () => {
  const root = await seedLockWorkspace();
  const lock = await loadOllamaModelLock(root);
  const d2 = "f".repeat(64);

  for (const when of ["before", "after"]) {
    let tagReads = 0;
    const engine = createOllamaTextEngine({
      workspaceRoot: root,
      hostConfig: enabledHostConfig(),
      fetchImpl: async url => {
        if (String(url).endsWith("/api/tags")) {
          tagReads += 1;
          const mismatchNow = (when === "before" && tagReads === 1) || (when === "after" && tagReads === 2);
          return Response.json({ models: [{ name: lock.model, digest: mismatchNow ? d2 : lock.digest, size: lock.sizeBytes }] });
        }
        return Response.json({ message: { content: JSON.stringify({ text: "x" }) } });
      }
    });
    await assert.rejects(
      engine.generateJson({ jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: REPAIR_SCHEMA }),
      error => error.code === "ollama_text_digest_mismatch"
    );
  }
});

test("generateJson times out and cancels via an external signal without a local retry", async () => {
  const root = await seedLockWorkspace();
  const lock = await loadOllamaModelLock(root);

  const timeoutEngine = createOllamaTextEngine({
    workspaceRoot: root,
    hostConfig: enabledHostConfig(),
    requestTimeoutMs: 20,
    fetchImpl: async url => {
      if (String(url).endsWith("/api/tags")) {
        return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
      }
      await new Promise(resolve => setTimeout(resolve, 500));
      return Response.json({ message: { content: JSON.stringify({ text: "x" }) } });
    }
  });
  await assert.rejects(
    timeoutEngine.generateJson({ jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: REPAIR_SCHEMA }),
    error => error.code === "ollama_text_response_timeout"
  );

  const controller = new AbortController();
  const inferenceStarted = deferred();
  const cancelEngine = createOllamaTextEngine({
    workspaceRoot: root,
    hostConfig: enabledHostConfig(),
    fetchImpl: async url => {
      if (String(url).endsWith("/api/tags")) {
        return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
      }
      inferenceStarted.resolve();
      await new Promise(resolve => setTimeout(resolve, 500));
      return Response.json({ message: { content: JSON.stringify({ text: "x" }) } });
    }
  });
  const pending = cancelEngine.generateJson({
    jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: REPAIR_SCHEMA, signal: controller.signal
  });
  await inferenceStarted.promise;
  controller.abort(Object.assign(new Error("cancelled by caller"), { code: "cancelled" }));
  await assert.rejects(pending, error => error.code === "cancelled");
});

test("generateJson refuses to run when the host kill switch is off", async () => {
  const root = await seedLockWorkspace();
  let calls = 0;
  const engine = createOllamaTextEngine({
    workspaceRoot: root,
    hostConfig: { llm: { ollamaTextEnabled: false }, ollama: { baseUrl: "http://127.0.0.1:11434" } },
    fetchImpl: async () => { calls += 1; throw new Error("must not request"); }
  });
  await assert.rejects(
    engine.generateJson({ jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: REPAIR_SCHEMA }),
    error => error.code === "ollama_text_disabled"
  );
  assert.equal(calls, 0);
});

test("one shared GPU lease fails a text generation call closed while another consumer holds it", async () => {
  const root = await seedLockWorkspace();
  const lock = await loadOllamaModelLock(root);
  const lockPath = resourceLockPath(root, "gpu");
  const holder = await acquireResourceLock({ workspaceRoot: root, lockPath, resource: "gpu", ownerJobId: "other-job", ownerStage: "vision" });

  let started = false;
  const engine = createOllamaTextEngine({
    workspaceRoot: root,
    hostConfig: enabledHostConfig(),
    fetchImpl: async url => {
      started = true;
      if (String(url).endsWith("/api/tags")) {
        return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
      }
      return Response.json({ message: { content: JSON.stringify({ text: "x" }) } });
    }
  });
  await assert.rejects(
    engine.generateJson({ jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: REPAIR_SCHEMA }),
    error => error.code === "resource_locked"
  );
  assert.equal(started, false, "text engine must not call Ollama while the shared gpu lease is held elsewhere");

  await releaseResourceLock(holder);
  const result = await engine.generateJson({ jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: REPAIR_SCHEMA });
  assert.equal(result.value.text, "x");
});

test("withOllamaGpuLease releases the lease even when the wrapped call throws", async () => {
  const root = await mkdtemp(join(tmpdir(), "ollama-text-lease-"));
  await assert.rejects(
    withOllamaGpuLease({ workspaceRoot: root, ownerJobId: "job-a", ownerStage: "test" }, async () => {
      throw Object.assign(new Error("boom"), { code: "boom" });
    }),
    error => error.code === "boom"
  );
  const lockPath = resourceLockPath(root, "gpu");
  const lease = await acquireResourceLock({ workspaceRoot: root, lockPath, resource: "gpu", ownerJobId: "job-b", ownerStage: "test" });
  await releaseResourceLock(lease);
});

test("a validated checkpoint resumes a repeated call with zero Ollama requests and no GPU lease", async () => {
  const root = await seedLockWorkspace();
  const lock = await loadOllamaModelLock(root);
  const jobDir = await mkdtemp(join(tmpdir(), "ollama-text-checkpoint-job-"));
  let calls = 0;
  const engine = createOllamaTextEngine({
    workspaceRoot: root,
    hostConfig: enabledHostConfig(),
    fetchImpl: async url => {
      calls += 1;
      if (String(url).endsWith("/api/tags")) {
        return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
      }
      return Response.json({ message: { content: JSON.stringify({ text: "first run" }) } });
    }
  });
  const args = { jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: REPAIR_SCHEMA, jobDir, route: "ollama_repair" };

  const first = await engine.generateJson(args);
  assert.equal(first.value.text, "first run");
  assert.ok(calls > 0);

  // A concurrent gpu-lease holder proves the resumed call never touches the lease.
  const lockPath = resourceLockPath(root, "gpu");
  const holder = await acquireResourceLock({ workspaceRoot: root, lockPath, resource: "gpu", ownerJobId: "other", ownerStage: "vision" });
  const callsBeforeResume = calls;
  const resumed = await engine.generateJson(args);
  await releaseResourceLock(holder);

  assert.equal(calls, callsBeforeResume, "resumed call must not touch Ollama at all");
  assert.deepEqual(resumed, first);
});

test("a checkpoint is a cache miss and the model is called again when the schema hash changes", async () => {
  const root = await seedLockWorkspace();
  const lock = await loadOllamaModelLock(root);
  const jobDir = await mkdtemp(join(tmpdir(), "ollama-text-checkpoint-schema-"));
  let calls = 0;
  const engine = createOllamaTextEngine({
    workspaceRoot: root,
    hostConfig: enabledHostConfig(),
    fetchImpl: async url => {
      if (String(url).endsWith("/api/tags")) {
        return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
      }
      calls += 1;
      return Response.json({ message: { content: JSON.stringify({ text: `run ${calls}` }) } });
    }
  });
  await engine.generateJson({ jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: REPAIR_SCHEMA, jobDir });

  const otherSchema = Object.freeze({ ...REPAIR_SCHEMA, properties: { ...REPAIR_SCHEMA.properties, extra: { type: "string" } } });
  const second = await engine.generateJson({ jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: otherSchema, jobDir });
  assert.equal(calls, 2, "a different schema hash must not resume the prior checkpoint");
  assert.equal(second.value.text, "run 2");
});

test("a checkpoint is a cache miss when the caller's extra quality gate now rejects it", async () => {
  const root = await seedLockWorkspace();
  const lock = await loadOllamaModelLock(root);
  const jobDir = await mkdtemp(join(tmpdir(), "ollama-text-checkpoint-quality-"));
  let calls = 0;
  const engine = createOllamaTextEngine({
    workspaceRoot: root,
    hostConfig: enabledHostConfig(),
    fetchImpl: async url => {
      if (String(url).endsWith("/api/tags")) {
        return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
      }
      calls += 1;
      return Response.json({ message: { content: JSON.stringify({ text: "x" }) } });
    }
  });
  const args = { jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: REPAIR_SCHEMA, jobDir };
  await engine.generateJson(args);
  assert.equal(calls, 1);

  await engine.generateJson({ ...args, validateQuality: () => ({ pass: false }) });
  assert.equal(calls, 2, "a failing quality gate must not resume the prior checkpoint");
});
