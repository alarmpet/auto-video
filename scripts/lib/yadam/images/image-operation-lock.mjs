import {
  loadImageStackLock,
  validateImageStackLockSnapshot
} from "./model-lock.mjs";
import { preflightImageHost } from "./host-preflight.mjs";
import { createOllamaVisionCritic } from "./ollama-vision-critic.mjs";

function snapshotMismatch(message) {
  return Object.assign(new Error(message), { code: "image_model_lock_snapshot_mismatch" });
}

export async function prepareImageOperationLock({
  workspaceRoot = process.cwd(),
  hostConfig,
  expectedModelLockHash,
  skipPreflight = false,
  autoStart = false,
  signal,
  fetchImpl = fetch,
  requestTimeoutMs
}, {
  loadImageStackLockImpl = loadImageStackLock,
  preflightImageHostImpl = preflightImageHost,
  createOllamaVisionCriticImpl = createOllamaVisionCritic
} = {}) {
  const lockSnapshot = validateImageStackLockSnapshot(
    await loadImageStackLockImpl(workspaceRoot)
  );
  if (
    expectedModelLockHash !== undefined &&
    expectedModelLockHash !== lockSnapshot.modelLockHash
  ) {
    throw snapshotMismatch("image operation modelLockHash does not match the loaded snapshot");
  }

  const preflight = skipPreflight
    ? Object.freeze({ ready: true, skipped: true, reason: "explicit_test_override" })
    : await preflightImageHostImpl({
        workspaceRoot,
        hostConfig,
        lockSnapshot,
        autoStart,
        signal,
        fetchImpl
      });
  const critic = createOllamaVisionCriticImpl({
    baseUrl: hostConfig.ollama.baseUrl,
    lock: lockSnapshot.ollamaModelLockSnapshot,
    fetchImpl,
    requestTimeoutMs
  });
  return Object.freeze({ lockSnapshot, preflight, critic });
}
