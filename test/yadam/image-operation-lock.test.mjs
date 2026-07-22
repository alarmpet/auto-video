import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadImageStackLock } from "../../scripts/lib/yadam/images/model-lock.mjs";

const workspaceRoot = process.cwd();

async function seedLockWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "image-operation-lock-"));
  await mkdir(join(root, "config", "model-locks"), { recursive: true });
  for (const filename of ["ollama-gemma4-12b.json", "yadam-sdxl-ipadapter-v1.json"]) {
    await writeFile(
      join(root, "config", "model-locks", filename),
      await readFile(join(workspaceRoot, "config", "model-locks", filename))
    );
  }
  return root;
}

test("one D1 snapshot is bound to the image hash, host preflight, and vision critic across a D1-D2-D1 ABA window", async () => {
  const root = await seedLockWorkspace();
  const ollamaPath = join(root, "config", "model-locks", "ollama-gemma4-12b.json");
  const d1File = JSON.parse(await readFile(ollamaPath, "utf8"));
  const d2Digest = "f".repeat(64);
  const observations = [];
  let prepareImageOperationLock;
  await assert.doesNotReject(async () => {
    ({ prepareImageOperationLock } = await import("../../scripts/lib/yadam/images/image-operation-lock.mjs"));
  });

  const operation = await prepareImageOperationLock({
    workspaceRoot: root,
    hostConfig: {
      comfyui: { baseUrl: "http://127.0.0.1:8188" },
      ollama: { baseUrl: "http://127.0.0.1:11434" }
    }
  }, {
    async loadImageStackLockImpl() {
      const d1 = await loadImageStackLock(root);
      const d2 = { ...d1File, digest: d2Digest };
      await writeFile(ollamaPath, JSON.stringify(d2));
      observations.push(["loaded", d1.modelLockHash, d1.ollamaModelLockSnapshot.digest]);
      return d1;
    },
    async preflightImageHostImpl({ lockSnapshot }) {
      observations.push(["preflight", lockSnapshot.modelLockHash, lockSnapshot.ollamaModelLockSnapshot.digest]);
      await writeFile(ollamaPath, JSON.stringify(d1File));
      return { ready: true, ollama: { digest: lockSnapshot.ollamaModelLockSnapshot.digest } };
    },
    createOllamaVisionCriticImpl({ lock }) {
      observations.push(["critic", lock.modelLockHash, lock.digest]);
      return Object.freeze({ digest: lock.digest });
    }
  });

  assert.deepEqual(observations.map(entry => entry[2]), [d1File.digest, d1File.digest, d1File.digest]);
  assert.equal(observations[0][1], operation.lockSnapshot.modelLockHash);
  assert.equal(observations[1][1], operation.lockSnapshot.modelLockHash);
  assert.equal(observations[2][1], operation.lockSnapshot.ollamaModelLockSnapshot.modelLockHash);
  assert.equal(operation.preflight.ollama.digest, d1File.digest);
  assert.equal(operation.critic.digest, d1File.digest);
  assert.equal((await loadImageStackLock(root)).modelLockHash, operation.lockSnapshot.modelLockHash);
});

test("operation binding rejects an expected modelLockHash mismatch before downstream consumers", async () => {
  const root = await seedLockWorkspace();
  const { prepareImageOperationLock } = await import("../../scripts/lib/yadam/images/image-operation-lock.mjs");
  let downstreamCalls = 0;
  await assert.rejects(
    prepareImageOperationLock({
      workspaceRoot: root,
      expectedModelLockHash: "f".repeat(64),
      hostConfig: {
        comfyui: { baseUrl: "http://127.0.0.1:8188" },
        ollama: { baseUrl: "http://127.0.0.1:11434" }
      }
    }, {
      async preflightImageHostImpl() { downstreamCalls += 1; },
      createOllamaVisionCriticImpl() { downstreamCalls += 1; }
    }),
    error => error.code === "image_model_lock_snapshot_mismatch"
  );
  assert.equal(downstreamCalls, 0);
});

test("image service routes preview and production consumers through the snapshot binder", async () => {
  const source = await readFile(join(workspaceRoot, "scripts", "lib", "yadam", "image-service.mjs"), "utf8");
  assert.ok((source.match(/prepareImageOperationLock/g) || []).length >= 3);
});
