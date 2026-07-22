import { createReadStream } from "node:fs";
import { stat, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { hashCanonical } from "../../pipeline/canonical-json.mjs";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const OLLAMA_LOCK_PATH = "config/model-locks/ollama-gemma4-12b.json";
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

function ollamaModelError(code, message) {
  return Object.assign(new Error(message), { code });
}

export function normalizeOllamaLoopbackOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch (cause) {
    throw Object.assign(
      new Error("Ollama must use a bare loopback HTTP origin"),
      { code: "ollama_non_loopback", cause }
    );
  }
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw ollamaModelError("ollama_non_loopback", "Ollama must use a bare loopback HTTP origin");
  }
  return url.origin;
}

export function isOllamaTextEnabled(hostConfig = {}) {
  return hostConfig.llm?.ollamaTextEnabled === true;
}

export function decideDisabledOllamaTextRoute({ hostConfig, violation }) {
  if (hostConfig?.llm?.ollamaTextEnabled === true) return null;
  if (violation?.severity === "warning") {
    return Object.freeze({ route: "approval", reason: "ollama_text_disabled" });
  }
  if (violation?.severity === "critical" && violation?.failureClass === "semantic") {
    return Object.freeze({ route: "codex", reason: "ollama_text_disabled" });
  }
  throw ollamaModelError("ollama_disabled_route_unsupported", "Disabled Ollama text routing only handles warnings and critical semantic failures");
}

function sameCapabilities(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    [...actual].sort().every((capability, index) => capability === [...expected].sort()[index]);
}

export function validateOllamaModelLock(lock) {
  if (
    !lock || typeof lock !== "object" ||
    lock.schemaVersion !== "1.0.0" ||
    lock.model !== "gemma4:12b" ||
    !DIGEST_PATTERN.test(lock.digest) ||
    !Number.isSafeInteger(lock.sizeBytes) || lock.sizeBytes <= 0 ||
    lock.quantization !== "Q4_K_M" ||
    !sameCapabilities(lock.capabilities, ["completion", "vision", "audio", "tools", "thinking"])
  ) {
    throw ollamaModelError("invalid_ollama_model_lock", "invalid Ollama model lock");
  }
  return deepFreeze({ ...lock });
}

export async function loadOllamaModelLock(workspaceRoot) {
  const path = resolve(workspaceRoot, OLLAMA_LOCK_PATH);
  const lock = validateOllamaModelLock(JSON.parse(await readFile(path, "utf8")));
  return deepFreeze({ ...lock, modelLockHash: hashCanonical(lock) });
}

export function verifyOllamaModelInfo(lock, showResponse) {
  if (showResponse?.name !== lock.model) {
    throw ollamaModelError("ollama_model_name_mismatch", "Ollama model name does not match the lock");
  }
  if (showResponse.digest !== lock.digest) {
    throw ollamaModelError("ollama_model_digest_mismatch", "Ollama model digest does not match the lock");
  }
  if (showResponse.size !== lock.sizeBytes) {
    throw ollamaModelError("ollama_model_size_mismatch", "Ollama model size does not match the lock");
  }
  if (showResponse.details?.quantization_level !== lock.quantization) {
    throw ollamaModelError("ollama_model_quantization_mismatch", "Ollama model quantization does not match the lock");
  }
  if (!sameCapabilities(showResponse.capabilities, lock.capabilities)) {
    throw ollamaModelError("ollama_model_capabilities_mismatch", "Ollama model capabilities do not match the lock");
  }
  return deepFreeze({
    model: lock.model,
    digest: lock.digest,
    sizeBytes: lock.sizeBytes,
    quantization: lock.quantization,
    capabilities: [...lock.capabilities]
  });
}

export async function loadImageStackLock(workspaceRoot) {
  const path = resolve(workspaceRoot, "config/model-locks/yadam-sdxl-ipadapter-v1.json");
  const lock = JSON.parse(await readFile(path, "utf8"));
  if (lock.schemaVersion !== "1.0.0" || lock.stackId !== "yadam-sdxl-ipadapter-v1") {
    throw Object.assign(new Error("invalid image stack lock"), { code: "invalid_image_stack_lock" });
  }
  if (lock.ollamaModelLock !== OLLAMA_LOCK_PATH) {
    throw ollamaModelError(
      "ollama_model_lock_reference_mismatch",
      `image stack Ollama lock reference must equal ${OLLAMA_LOCK_PATH}`
    );
  }
  const ollamaLock = await loadOllamaModelLock(workspaceRoot);
  const ollamaVision = {
    model: ollamaLock.model,
    digest: ollamaLock.digest,
    sizeBytes: ollamaLock.sizeBytes,
    quantization: ollamaLock.quantization,
    capabilities: ollamaLock.capabilities.filter(capability => capability === "vision")
  };
  const standaloneOllamaLock = { ...ollamaLock };
  delete standaloneOllamaLock.modelLockHash;
  const modelLockHash = hashCanonical({ imageStackLock: lock, ollamaModelLock: standaloneOllamaLock });
  return validateImageStackLockSnapshot({
    ...lock,
    ollamaVision,
    ollamaModelLockSnapshot: ollamaLock,
    modelLockHash
  });
}

export function validateImageStackLockSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    throw ollamaModelError("image_model_lock_snapshot_mismatch", "image model lock snapshot is missing");
  }
  const imageStackLock = { ...snapshot };
  delete imageStackLock.ollamaVision;
  delete imageStackLock.ollamaModelLockSnapshot;
  delete imageStackLock.modelLockHash;
  if (
    imageStackLock.schemaVersion !== "1.0.0" ||
    imageStackLock.stackId !== "yadam-sdxl-ipadapter-v1" ||
    imageStackLock.ollamaModelLock !== OLLAMA_LOCK_PATH
  ) {
    throw ollamaModelError("image_model_lock_snapshot_mismatch", "image stack lock snapshot is invalid");
  }

  const ollamaModelLock = validateOllamaModelLock(snapshot.ollamaModelLockSnapshot);
  const standaloneOllamaLock = { ...ollamaModelLock };
  delete standaloneOllamaLock.modelLockHash;
  if (ollamaModelLock.modelLockHash !== hashCanonical(standaloneOllamaLock)) {
    throw ollamaModelError("image_model_lock_snapshot_mismatch", "standalone Ollama snapshot hash does not match its contents");
  }
  const ollamaVision = {
    model: standaloneOllamaLock.model,
    digest: standaloneOllamaLock.digest,
    sizeBytes: standaloneOllamaLock.sizeBytes,
    quantization: standaloneOllamaLock.quantization,
    capabilities: standaloneOllamaLock.capabilities.filter(capability => capability === "vision")
  };
  if (hashCanonical(snapshot.ollamaVision) !== hashCanonical(ollamaVision)) {
    throw ollamaModelError("image_model_lock_snapshot_mismatch", "derived Ollama vision snapshot does not match the standalone lock");
  }
  const expectedHash = hashCanonical({ imageStackLock, ollamaModelLock: standaloneOllamaLock });
  if (snapshot.modelLockHash !== expectedHash) {
    throw ollamaModelError("image_model_lock_snapshot_mismatch", "image model lock hash does not match its snapshot");
  }
  return deepFreeze({
    ...imageStackLock,
    ollamaVision,
    ollamaModelLockSnapshot: ollamaModelLock,
    modelLockHash: expectedHash
  });
}

export async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

export async function verifyLockedFile(filePath, entry) {
  const info = await stat(filePath).catch(() => null);
  if (!info) throw Object.assign(new Error(`missing locked file: ${filePath}`), { code: "locked_file_missing" });
  if (info.size !== entry.sizeBytes) throw Object.assign(new Error(`size mismatch: ${filePath}`), { code: "locked_file_size_mismatch" });
  const actual = await sha256File(filePath);
  if (actual !== entry.sha256) throw Object.assign(new Error(`hash mismatch: ${filePath}`), { code: "locked_file_hash_mismatch", actual });
  return { path: resolve(filePath), sizeBytes: info.size, sha256: actual };
}
