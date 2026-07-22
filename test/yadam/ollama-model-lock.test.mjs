import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decideDisabledOllamaTextRoute,
  loadImageStackLock,
  loadOllamaModelLock,
  normalizeOllamaLoopbackOrigin,
  validateImageStackLockSnapshot,
  verifyOllamaModelInfo
} from "../../scripts/lib/yadam/images/model-lock.mjs";
import { inspectOllamaModel, updateOllamaLock } from "../../scripts/update-ollama-model-lock.mjs";
import { createOllamaVisionCritic } from "../../scripts/lib/yadam/images/ollama-vision-critic.mjs";
import { preflightImageHost } from "../../scripts/lib/yadam/images/host-preflight.mjs";
import { runPreflightSuite } from "../../scripts/lib/pipeline/preflight-suite.mjs";
import { acquireResourceLock, releaseResourceLock } from "../../scripts/lib/pipeline/resource-lock.mjs";
import { hashCanonical } from "../../scripts/lib/pipeline/canonical-json.mjs";
import {
  createOllamaPromptAuthor,
  isOllamaTextEnabled
} from "../../scripts/lib/yadam/images/ollama-prompt-author.mjs";

const workspaceRoot = process.cwd();
const DIGEST = "4eb23ef187e2c5462566d6a1d3bbbc2f1346d0b4327cbb66d58fffbcc9b2b05c";

function deferred() {
  let resolve;
  const promise = new Promise(resolvePromise => { resolve = resolvePromise; });
  return { promise, resolve };
}

const VALID_CRITIC_VALUE = {
  scores: { contextMatch: 8, focalCharacterMatch: 8, eraWardrobeMatch: 8, colorStyleMatch: 8 },
  flags: {
    requiredFocalSubjectPresent: true,
    unexpectedFocalSubject: false,
    readableText: false,
    watermark: false,
    modernObject: false,
    severeAnatomyDefect: false,
    minorSafetyViolation: false,
    reservedTextRectClear: null,
    faceInTextRect: null,
    criticalObjectInTextRect: null,
    subjectPlacementMatch: null
  }
};

const CRITIC_REQUEST = {
  render: { seed: 1701 },
  identity: {},
  story: {},
  composition: {},
  purpose: "scene"
};

async function seedLockWorkspace(prefix = "ollama-lock-") {
  const root = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(root, "config", "model-locks"), { recursive: true });
  for (const filename of ["ollama-gemma4-12b.json", "yadam-sdxl-ipadapter-v1.json"]) {
    await writeFile(
      join(root, "config", "model-locks", filename),
      await readFile(join(workspaceRoot, "config", "model-locks", filename))
    );
  }
  return root;
}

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

test("re-lock rebuilds mutable size metadata from the accepted stable inspection", async () => {
  const root = await seedLockWorkspace("ollama-relock-metadata-");
  const current = await loadOllamaModelLock(root);
  const nextDigest = "f".repeat(64);
  const nextSize = current.sizeBytes + 4096;
  const result = await updateOllamaLock({
    workspaceRoot: root,
    expectedCurrentDigest: current.digest,
    acceptedNewDigest: nextDigest,
    observedDigest: nextDigest,
    observedInfo: {
      name: current.model,
      digest: nextDigest,
      tagDigestBefore: nextDigest,
      tagDigestAfter: nextDigest,
      size: nextSize,
      details: { quantization_level: current.quantization },
      capabilities: current.capabilities
    },
    write: false
  });

  assert.equal(result.lock.digest, nextDigest);
  assert.equal(result.lock.sizeBytes, nextSize);
  assert.equal(result.lock.quantization, current.quantization);
  assert.deepEqual(result.lock.capabilities, current.capabilities);

  await assert.rejects(
    updateOllamaLock({
      workspaceRoot: root,
      expectedCurrentDigest: current.digest,
      acceptedNewDigest: nextDigest,
      observedDigest: nextDigest,
      observedInfo: {
        name: current.model,
        digest: nextDigest,
        tagDigestBefore: nextDigest,
        tagDigestAfter: nextDigest,
        size: nextSize,
        details: { quantization_level: "Q8_0" },
        capabilities: current.capabilities
      },
      write: false
    }),
    error => error.code === "invalid_ollama_model_lock"
  );
  await assert.rejects(
    updateOllamaLock({
      workspaceRoot: root,
      expectedCurrentDigest: current.digest,
      acceptedNewDigest: nextDigest,
      observedDigest: nextDigest,
      observedInfo: {
        name: current.model,
        digest: nextDigest,
        tagDigestBefore: nextDigest,
        tagDigestAfter: nextDigest,
        size: nextSize,
        details: { quantization_level: current.quantization },
        capabilities: current.capabilities.filter(capability => capability !== "vision")
      },
      write: false
    }),
    error => error.code === "invalid_ollama_model_lock"
  );
});

test("direct re-lock callers cannot forge any member of the accepted digest evidence", async () => {
  const accepted = "f".repeat(64);
  const other = "e".repeat(64);
  const mismatches = [
    { label: "observed info", patch: { digest: other } },
    { label: "tag before", patch: { tagDigestBefore: other } },
    { label: "tag after", patch: { tagDigestAfter: other } },
    { label: "missing tag before", patch: { tagDigestBefore: undefined } },
    { label: "missing tag after", patch: { tagDigestAfter: undefined } }
  ];

  for (const { label, patch } of mismatches) {
    const root = await seedLockWorkspace(`ollama-relock-direct-${label.replaceAll(" ", "-")}-`);
    const current = await loadOllamaModelLock(root);
    const observedInfo = {
      name: current.model,
      digest: accepted,
      tagDigestBefore: accepted,
      tagDigestAfter: accepted,
      size: current.sizeBytes + 1,
      details: { quantization_level: current.quantization },
      capabilities: current.capabilities,
      ...patch
    };
    await assert.rejects(
      updateOllamaLock({
        workspaceRoot: root,
        expectedCurrentDigest: current.digest,
        acceptedNewDigest: accepted,
        observedDigest: accepted,
        observedInfo
      }),
      error => error.code === "ollama_relock_confirmation_mismatch",
      label
    );
    assert.equal((await loadOllamaModelLock(root)).digest, current.digest, label);
  }
});

test("direct re-lock rejects an exposed observed model that differs from the locked name", async () => {
  const root = await seedLockWorkspace("ollama-relock-direct-model-");
  const current = await loadOllamaModelLock(root);
  const accepted = "f".repeat(64);
  await assert.rejects(
    updateOllamaLock({
      workspaceRoot: root,
      expectedCurrentDigest: current.digest,
      acceptedNewDigest: accepted,
      observedDigest: accepted,
      observedInfo: {
        name: current.model,
        model: "other:model",
        digest: accepted,
        tagDigestBefore: accepted,
        tagDigestAfter: accepted,
        size: current.sizeBytes + 1,
        details: { quantization_level: current.quantization },
        capabilities: current.capabilities
      }
    }),
    error => error.code === "ollama_model_name_mismatch"
  );
  assert.equal((await loadOllamaModelLock(root)).digest, current.digest);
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
    fetchImpl: async (url, options = {}) => {
      if (String(url).endsWith("/api/tags")) {
        return Response.json({ models: [{ name: "gemma4:12b", digest: DIGEST, size: 7556508396 }] });
      }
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

test("vision critic proves the locked digest before and after one inference and returns it as provenance", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  const requests = [];
  const critic = createOllamaVisionCritic({
    baseUrl: "http://127.0.0.1:11434",
    lock,
    fetchImpl: async (url, options = {}) => {
      requests.push({ url: String(url), body: options.body ? JSON.parse(options.body) : null });
      if (String(url).endsWith("/api/tags")) {
        return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
      }
      return Response.json({ message: { content: JSON.stringify(VALID_CRITIC_VALUE) } });
    }
  });
  const result = await critic.inspect({ imageBytes: Buffer.from("image"), request: CRITIC_REQUEST });

  assert.equal(result.status, "ok");
  assert.equal(result.modelDigest, lock.digest);
  assert.deepEqual(requests.map(entry => new URL(entry.url).pathname), ["/api/tags", "/api/chat", "/api/tags"]);
  assert.equal(requests.filter(entry => entry.url.endsWith("/api/chat")).length, 1);
  assert.equal(requests[1].body.model, lock.model);
  assert.equal(requests[1].body.model.includes("@sha256:"), false);
});

test("vision critic rejects D1-D2 and D1-D2-D1 external tag races around the actual inference", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  const d2 = "f".repeat(64);
  for (const aba of [false, true]) {
    let currentDigest = lock.digest;
    let tagReads = 0;
    let inferenceCalls = 0;
    const inferenceStarted = deferred();
    const allowInferenceResponse = deferred();
    const critic = createOllamaVisionCritic({
      baseUrl: "http://127.0.0.1:11434",
      lock,
      fetchImpl: async url => {
        if (String(url).endsWith("/api/tags")) {
          tagReads += 1;
          const observedDigest = currentDigest;
          if (aba && tagReads === 2) currentDigest = lock.digest;
          return Response.json({ models: [{ name: lock.model, digest: observedDigest, size: lock.sizeBytes }] });
        }
        inferenceCalls += 1;
        inferenceStarted.resolve();
        await allowInferenceResponse.promise;
        return Response.json({ message: { content: JSON.stringify(VALID_CRITIC_VALUE) } });
      }
    });

    const pending = critic.inspect({ imageBytes: Buffer.from("image"), request: CRITIC_REQUEST });
    await inferenceStarted.promise;
    currentDigest = d2;
    allowInferenceResponse.resolve();
    const result = await pending;

    assert.equal(result.status, "provenance_mismatch", aba ? "D1-D2-D1" : "D1-D2");
    assert.equal(result.errorCode, "vision_model_digest_mismatch");
    assert.equal(result.modelDigest, lock.digest);
    assert.equal("value" in result, false);
    assert.equal("responseHash" in result, false);
    assert.equal(inferenceCalls, 1);
    assert.equal(tagReads, 2);
    assert.equal(currentDigest, aba ? lock.digest : d2);
  }
});

test("vision critic bounds tag provenance responses before inference", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  let inferenceCalls = 0;
  const critic = createOllamaVisionCritic({
    baseUrl: "http://127.0.0.1:11434",
    lock,
    responseByteLimit: 128,
    fetchImpl: async url => {
      if (String(url).endsWith("/api/chat")) inferenceCalls += 1;
      return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes, padding: "x".repeat(512) }] });
    }
  });
  const result = await critic.inspect({ imageBytes: Buffer.from("image"), request: CRITIC_REQUEST });
  assert.equal(result.status, "provenance_unavailable");
  assert.equal(result.errorCode, "vision_tags_oversized");
  assert.equal(inferenceCalls, 0);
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

test("the clean prompt-author consumer is inert, lock-bound, and default-off", async () => {
  const source = await readFile(join(workspaceRoot, "scripts", "lib", "yadam", "images", "ollama-prompt-author.mjs"), "utf8");
  for (const forbidden of ["fetch", "/api/chat", "/api/generate", "IDENTITY_AUTHOR_FORMAT", "SLOT_AUTHOR_FORMAT", "authorIdentityFields", "authorSlotVisualFields"]) {
    assert.equal(source.includes(forbidden), false, `Task 2 consumer must not contain ${forbidden}`);
  }
  assert.equal(isOllamaTextEnabled(), false);

  let requests = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { requests += 1; throw new Error("must not request"); };
  try {
    const consumer = await createOllamaPromptAuthor({
      workspaceRoot,
      baseUrl: "http://127.0.0.1:11434",
      hostConfig: {}
    });
    assert.equal(consumer.enabled, false);
    assert.equal(consumer.model, "gemma4:12b");
    assert.deepEqual(consumer.routeDisabled({ severity: "warning", failureClass: "style" }), { route: "approval", reason: "ollama_text_disabled" });
    assert.deepEqual(consumer.routeDisabled({ severity: "critical", failureClass: "semantic" }), { route: "codex", reason: "ollama_text_disabled" });
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }

  await assert.rejects(
    createOllamaPromptAuthor({ workspaceRoot, baseUrl: "http://127.0.0.1:11434", model: "other:model" }),
    error => error.code === "prompt_author_model_not_locked"
  );
  await assert.rejects(
    createOllamaPromptAuthor({ workspaceRoot, baseUrl: "http://192.168.1.10:11434" }),
    error => error.code === "ollama_non_loopback"
  );
});

test("every Ollama entry point rejects non-bare-loopback origins before any request", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error("must not request"); };
  const unsafeOrigins = [
    "http://192.168.1.10:11434",
    "http://user:pass@127.0.0.1:11434",
    "http://127.0.0.1:11434/proxy",
    "http://127.0.0.1:11434?proxy=1",
    "http://127.0.0.1:11434#proxy"
  ];

  assert.equal(normalizeOllamaLoopbackOrigin("http://127.0.0.1:11434"), "http://127.0.0.1:11434");
  assert.equal(normalizeOllamaLoopbackOrigin("http://localhost:11434"), "http://localhost:11434");
  assert.equal(normalizeOllamaLoopbackOrigin("http://[::1]:11434"), "http://[::1]:11434");
  for (const value of [...unsafeOrigins, "https://127.0.0.1:11434"]) {
    assert.throws(
      () => normalizeOllamaLoopbackOrigin(value),
      error => error.code === "ollama_non_loopback"
    );
  }
  for (const unsafeOrigin of unsafeOrigins) {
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
  }
  assert.equal(calls, 0);
});

test("pipeline preflight rejects unsafe Ollama origins without requesting them", async () => {
  const root = await mkdtemp(join(tmpdir(), "ollama-suite-origin-"));
  await mkdir(join(root, "config", "profiles"), { recursive: true });
  await writeFile(join(root, "config", "profiles", "yadam.json"), JSON.stringify({ schemaVersion: "1.0.0", profileId: "yadam" }));
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async url => {
    requests.push(String(url));
    return new Response("", { status: 200 });
  };
  try {
    for (const unsafeOrigin of [
      "http://192.168.1.10:11434",
      "http://user:pass@127.0.0.1:11434",
      "http://127.0.0.1:11434/proxy",
      "http://127.0.0.1:11434?proxy=1",
      "http://127.0.0.1:11434#proxy"
    ]) {
      await writeFile(join(root, "config", "host.local.json"), JSON.stringify({
        schemaVersion: "1.0.0",
        image: { provider: "mock", comfyuiEnabled: false, ollamaVisionEnabled: true },
        delivery: { mode: "ffmpeg-legacy" },
        codex: { executable: "missing-codex.exe" },
        ffmpeg: { executable: "missing-ffmpeg.exe", ffprobeExecutable: "missing-ffprobe.exe" },
        supertonic: { baseUrl: "http://127.0.0.1:3093" },
        comfyui: { baseUrl: "http://127.0.0.1:8188" },
        ollama: { baseUrl: unsafeOrigin }
      }));
      const before = requests.length;
      const result = await runPreflightSuite({ workspaceRoot: root });
      assert.equal(result.results.find(entry => entry.name === "ollama").ok, false);
      assert.ok(requests.slice(before).includes("http://127.0.0.1:3093"));
      assert.equal(requests.slice(before).includes(unsafeOrigin), false);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("re-lock inspection requires a stable tag digest before and after show", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  const newDigest = "f".repeat(64);
  let tagReads = 0;
  const stableFetch = async url => {
    if (url.endsWith("/api/tags")) {
      tagReads += 1;
      return Response.json({ models: [{ name: lock.model, digest: newDigest, size: lock.sizeBytes }] });
    }
    return Response.json({ name: lock.model, digest: newDigest, size: lock.sizeBytes, details: { quantization_level: lock.quantization }, capabilities: lock.capabilities });
  };
  const observed = await inspectOllamaModel({ model: lock.model, acceptedNewDigest: newDigest, fetchImpl: stableFetch });
  assert.equal(observed.digest, newDigest);
  assert.equal(observed.tagDigestBefore, newDigest);
  assert.equal(observed.tagDigestAfter, newDigest);
  assert.equal(tagReads, 2);

  let changingReads = 0;
  await assert.rejects(
    inspectOllamaModel({
      model: lock.model,
      acceptedNewDigest: newDigest,
      fetchImpl: async url => {
        if (url.endsWith("/api/show")) return Response.json({ details: { quantization_level: lock.quantization }, capabilities: lock.capabilities });
        changingReads += 1;
        return Response.json({ models: [{ name: lock.model, digest: changingReads === 1 ? newDigest : "e".repeat(64), size: lock.sizeBytes }] });
      }
    }),
    error => error.code === "ollama_model_tag_changed"
  );

  let missingReads = 0;
  await assert.rejects(
    inspectOllamaModel({
      model: lock.model,
      acceptedNewDigest: newDigest,
      fetchImpl: async url => {
        if (url.endsWith("/api/show")) return Response.json({ details: { quantization_level: lock.quantization }, capabilities: lock.capabilities });
        missingReads += 1;
        return Response.json({ models: missingReads === 1 ? [{ name: lock.model, digest: newDigest, size: lock.sizeBytes }] : [] });
      }
    }),
    error => error.code === "ollama_model_missing"
  );
});

test("re-lock inspection rejects stable-digest metadata identity and size disagreement", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  const digest = "f".repeat(64);
  for (const [label, showPatch, expectedCode] of [
    ["show name", { name: "other:model" }, "ollama_model_name_mismatch"],
    ["show model", { model: "other:model" }, "ollama_model_name_mismatch"],
    ["show size", { size: lock.sizeBytes + 1 }, "ollama_model_size_mismatch"]
  ]) {
    await assert.rejects(
      inspectOllamaModel({
        model: lock.model,
        acceptedNewDigest: digest,
        fetchImpl: async url => url.endsWith("/api/tags")
          ? Response.json({ models: [{ name: lock.model, digest, size: lock.sizeBytes }] })
          : Response.json({
              name: lock.model,
              model: lock.model,
              digest,
              size: lock.sizeBytes,
              details: { quantization_level: lock.quantization },
              capabilities: lock.capabilities,
              ...showPatch
            })
      }),
      error => error.code === expectedCode,
      label
    );
  }

  let tagReads = 0;
  await assert.rejects(
    inspectOllamaModel({
      model: lock.model,
      acceptedNewDigest: digest,
      fetchImpl: async url => {
        if (url.endsWith("/api/show")) {
          return Response.json({ digest, details: { quantization_level: lock.quantization }, capabilities: lock.capabilities });
        }
        tagReads += 1;
        return Response.json({ models: [{ name: lock.model, digest, size: lock.sizeBytes + tagReads - 1 }] });
      }
    }),
    error => error.code === "ollama_model_size_mismatch"
  );
});

test("re-lock metadata tags and show requests fail closed at their deadlines", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  const immediateTimer = callback => {
    queueMicrotask(callback);
    return 1;
  };
  const never = () => new Promise(() => {});
  const captureBeforeImmediate = promise => Promise.race([
    promise.then(
      () => ({ status: "fulfilled" }),
      error => ({ status: "rejected", code: error.code })
    ),
    new Promise(resolve => setImmediate(() => resolve({ status: "hung" })))
  ]);
  assert.deepEqual(
    await captureBeforeImmediate(inspectOllamaModel({
      model: lock.model,
      fetchImpl: never,
      requestTimeoutMs: 25,
      setTimeoutImpl: immediateTimer,
      clearTimeoutImpl: () => {}
    })),
    { status: "rejected", code: "ollama_tags_timeout" }
  );

  let calls = 0;
  let timers = 0;
  assert.deepEqual(
    await captureBeforeImmediate(inspectOllamaModel({
      model: lock.model,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
        return never();
      },
      requestTimeoutMs: 25,
      setTimeoutImpl: callback => {
        timers += 1;
        if (timers === 2) queueMicrotask(callback);
        return timers;
      },
      clearTimeoutImpl: () => {}
    })),
    { status: "rejected", code: "ollama_show_timeout" }
  );
});

test("re-lock metadata tags and show responses enforce a byte limit", async () => {
  const lock = await loadOllamaModelLock(workspaceRoot);
  await assert.rejects(
    inspectOllamaModel({
      model: lock.model,
      responseByteLimit: 64,
      fetchImpl: async () => Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes, padding: "x".repeat(128) }] })
    }),
    error => error.code === "ollama_tags_oversized"
  );

  let calls = 0;
  await assert.rejects(
    inspectOllamaModel({
      model: lock.model,
      responseByteLimit: 256,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) return Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });
        return Response.json({ digest: lock.digest, details: { quantization_level: lock.quantization }, capabilities: lock.capabilities, padding: "x".repeat(512) });
      }
    }),
    error => error.code === "ollama_show_oversized"
  );
});

test("re-lock writer lock rejects concurrent writers and stale CAS", async () => {
  const root = await seedLockWorkspace("ollama-cas-");
  const lock = await loadOllamaModelLock(root);
  const lockPath = join(root, "exports", ".locks", "ollama-model-lock.lock");
  const lease = await acquireResourceLock({
    workspaceRoot: root,
    lockPath,
    resource: "ollama-model-lock",
    ownerJobId: "test-writer",
    ownerStage: "relock"
  });
  try {
    await assert.rejects(
      updateOllamaLock({ workspaceRoot: root, expectedCurrentDigest: lock.digest, acceptedNewDigest: "f".repeat(64), observedDigest: "f".repeat(64) }),
      error => error.code === "resource_locked"
    );
  } finally {
    await releaseResourceLock(lease);
  }

  const changed = JSON.parse(await readFile(join(root, "config", "model-locks", "ollama-gemma4-12b.json"), "utf8"));
  changed.digest = "e".repeat(64);
  await writeFile(join(root, "config", "model-locks", "ollama-gemma4-12b.json"), JSON.stringify(changed));
  await assert.rejects(
    updateOllamaLock({ workspaceRoot: root, expectedCurrentDigest: lock.digest, acceptedNewDigest: "f".repeat(64), observedDigest: "f".repeat(64) }),
    error => error.code === "ollama_relock_current_digest_mismatch"
  );
  assert.equal((await loadOllamaModelLock(root)).digest, "e".repeat(64));
});

test("image modelLockHash includes the canonical standalone Ollama lock", async () => {
  const root = await seedLockWorkspace("ollama-hash-");
  const imagePath = join(root, "config", "model-locks", "yadam-sdxl-ipadapter-v1.json");
  const ollamaPath = join(root, "config", "model-locks", "ollama-gemma4-12b.json");
  const imageLock = JSON.parse(await readFile(imagePath, "utf8"));
  const ollamaLock = JSON.parse(await readFile(ollamaPath, "utf8"));
  const before = await loadImageStackLock(root);
  assert.equal(before.modelLockHash, hashCanonical({ imageStackLock: imageLock, ollamaModelLock: ollamaLock }));
  assert.equal(before.ollamaModelLockSnapshot.digest, ollamaLock.digest);
  assert.equal(before.ollamaModelLockSnapshot.modelLockHash, hashCanonical(ollamaLock));

  ollamaLock.digest = "f".repeat(64);
  await writeFile(ollamaPath, JSON.stringify(ollamaLock));
  const after = await loadImageStackLock(root);
  assert.equal(after.modelLockHash, hashCanonical({ imageStackLock: imageLock, ollamaModelLock: ollamaLock }));
  assert.notEqual(after.modelLockHash, before.modelLockHash);
});

test("image stack lock rejects a divergent standalone Ollama lock reference", async () => {
  const root = await seedLockWorkspace("ollama-reference-");
  const imagePath = join(root, "config", "model-locks", "yadam-sdxl-ipadapter-v1.json");
  const imageLock = JSON.parse(await readFile(imagePath, "utf8"));
  imageLock.ollamaModelLock = "config/model-locks/a-different-ollama-lock.json";
  await writeFile(imagePath, JSON.stringify(imageLock));

  await assert.rejects(
    loadImageStackLock(root),
    error => error.code === "ollama_model_lock_reference_mismatch"
  );
});

test("image operation snapshot rejects hash and standalone-lock mismatches", async () => {
  const root = await seedLockWorkspace("ollama-snapshot-mismatch-");
  const snapshot = await loadImageStackLock(root);
  assert.throws(
    () => validateImageStackLockSnapshot({ ...snapshot, modelLockHash: "f".repeat(64) }),
    error => error.code === "image_model_lock_snapshot_mismatch"
  );
  assert.throws(
    () => validateImageStackLockSnapshot({
      ...snapshot,
      ollamaModelLockSnapshot: { ...snapshot.ollamaModelLockSnapshot, digest: "f".repeat(64) }
    }),
    error => error.code === "image_model_lock_snapshot_mismatch"
  );
});

test("host preflight uses the supplied D1 snapshot after the lock file is re-locked to D2", async () => {
  const root = await seedLockWorkspace("ollama-preflight-snapshot-");
  const imagePath = join(root, "config", "model-locks", "yadam-sdxl-ipadapter-v1.json");
  const imageLock = JSON.parse(await readFile(imagePath, "utf8"));
  Object.assign(imageLock, {
    customNode: { targetPath: join(root, "missing-node"), commit: "0".repeat(40) },
    checkpoint: { path: join(root, "missing-checkpoint"), filename: "missing.safetensors", sizeBytes: 1, sha256: "0".repeat(64) },
    models: {
      clipVision: { targetPath: join(root, "missing-clip"), sizeBytes: 1, sha256: "0".repeat(64) },
      ipAdapter: { targetPath: join(root, "missing-ipadapter"), sizeBytes: 1, sha256: "0".repeat(64) }
    },
    fonts: {
      bold: { path: join(root, "missing-bold"), sizeBytes: 1, sha256: "0".repeat(64) },
      regular: { path: join(root, "missing-regular"), sizeBytes: 1, sha256: "0".repeat(64) }
    }
  });
  await writeFile(imagePath, JSON.stringify(imageLock));
  const d1 = await loadImageStackLock(root);
  const ollamaPath = join(root, "config", "model-locks", "ollama-gemma4-12b.json");
  const d2 = JSON.parse(await readFile(ollamaPath, "utf8"));
  d2.digest = "f".repeat(64);
  await writeFile(ollamaPath, JSON.stringify(d2));

  const fetchImpl = async url => {
    if (url.endsWith("/system_stats")) return Response.json({});
    if (url.endsWith("/queue")) return Response.json({ queue_running: [], queue_pending: [] });
    if (url.endsWith("/object_info")) return Response.json({});
    if (url.endsWith("/api/tags")) return Response.json({ models: [{ name: d1.ollamaModelLockSnapshot.model, digest: d1.ollamaModelLockSnapshot.digest, size: d1.ollamaModelLockSnapshot.sizeBytes }] });
    if (url.endsWith("/api/show")) return Response.json({ details: { quantization_level: d1.ollamaModelLockSnapshot.quantization, families: ["mllm"] }, capabilities: d1.ollamaModelLockSnapshot.capabilities });
    throw new Error(`unexpected URL: ${url}`);
  };
  const spawnImpl = () => ({
    stdout: { on(event, callback) { if (event === "data") callback(Buffer.from("0".repeat(40))); } },
    stderr: { on() {} },
    once(event, callback) { if (event === "exit") callback(0); }
  });
  const result = await preflightImageHost({
    workspaceRoot: root,
    lockSnapshot: d1,
    hostConfig: {
      comfyui: { baseUrl: "http://127.0.0.1:8188", autoStart: false },
      ollama: { baseUrl: "http://127.0.0.1:11434" }
    },
    fetchImpl,
    spawnImpl
  });

  assert.equal(result.ollama.digest, d1.ollamaModelLockSnapshot.digest);
  assert.equal(result.failures.some(failure => failure.code.startsWith("ollama_model_")), false);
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
