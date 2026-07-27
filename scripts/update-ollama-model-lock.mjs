import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { writeCanonicalJson } from "./lib/pipeline/atomic-store.mjs";
import { hashCanonical } from "./lib/pipeline/canonical-json.mjs";
import { withResourceLock } from "./lib/pipeline/resource-lock.mjs";
import { loadOllamaModelLock, normalizeOllamaLoopbackOrigin, validateOllamaModelLock, verifyOllamaModelInfo } from "./lib/yadam/images/model-lock.mjs";

const LOCK_PATH = "config/model-locks/ollama-gemma4-12b.json";
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const DEFAULT_METADATA_TIMEOUT_MS = 15000;
const DEFAULT_METADATA_BYTE_LIMIT = 1024 * 1024;

function reLockError(code, message) {
  return Object.assign(new Error(message), { code });
}

function assertDigest(value, code) {
  if (typeof value !== "string" || !DIGEST_PATTERN.test(value)) {
    throw reLockError(code, "Ollama digest must be a lowercase SHA-256 hex value");
  }
}

function findTag(tags, model) {
  const tag = tags?.models?.find(entry => entry?.name === model);
  if (!tag || typeof tag.digest !== "string" || !DIGEST_PATTERN.test(tag.digest)) {
    throw reLockError("ollama_model_missing", `Ollama model tag is missing or invalid: ${model}`);
  }
  if (!Number.isSafeInteger(tag.size) || tag.size <= 0) {
    throw reLockError("ollama_model_size_mismatch", `Ollama model tag size is missing or invalid: ${model}`);
  }
  return tag;
}

function requestDeadline({ code, timeoutMs, signal, setTimeoutImpl, clearTimeoutImpl }) {
  const controller = new AbortController();
  let timeoutId;
  let rejectDeadline;
  const promise = new Promise((_, reject) => { rejectDeadline = reject; });
  const abort = error => {
    rejectDeadline(error);
    controller.abort(error);
  };
  const onAbort = () => abort(signal.reason || reLockError("cancelled", "Ollama metadata request cancelled"));
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  timeoutId = setTimeoutImpl(
    () => abort(reLockError(`${code}_timeout`, `Ollama ${code.slice("ollama_".length)} request timed out`)),
    timeoutMs
  );
  return {
    signal: controller.signal,
    promise,
    cleanup() {
      clearTimeoutImpl(timeoutId);
      signal?.removeEventListener("abort", onAbort);
    }
  };
}

async function boundedMetadataJson(response, { code, byteLimit }) {
  const declaredHeader = response.headers?.get?.("content-length");
  const declared = declaredHeader === null || declaredHeader === undefined ? null : Number(declaredHeader);
  if (Number.isFinite(declared) && declared > byteLimit) {
    throw reLockError(`${code}_oversized`, `Ollama ${code.slice("ollama_".length)} response exceeds ${byteLimit} bytes`);
  }
  if (!response.body?.getReader) {
    throw reLockError(`${code}_body_missing`, `Ollama ${code.slice("ollama_".length)} response body is missing`);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > byteLimit) {
      await reader.cancel().catch(() => {});
      throw reLockError(`${code}_oversized`, `Ollama ${code.slice("ollama_".length)} response exceeds ${byteLimit} bytes`);
    }
    chunks.push(Buffer.from(value));
  }
  try {
    return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
  } catch {
    throw reLockError(`${code}_invalid_json`, `Ollama ${code.slice("ollama_".length)} response is not valid JSON`);
  }
}

async function requestMetadataJson({
  url,
  options,
  code,
  fetchImpl,
  signal,
  requestTimeoutMs,
  responseByteLimit,
  setTimeoutImpl,
  clearTimeoutImpl
}) {
  const deadline = requestDeadline({ code, timeoutMs: requestTimeoutMs, signal, setTimeoutImpl, clearTimeoutImpl });
  const operation = (async () => {
    const response = await fetchImpl(url, { ...options, signal: deadline.signal });
    if (!response.ok) {
      throw reLockError(`${code}_failed`, `Ollama ${code.slice("ollama_".length)} request failed: ${response.status}`);
    }
    return boundedMetadataJson(response, { code, byteLimit: responseByteLimit });
  })();
  try {
    return await Promise.race([operation, deadline.promise]);
  } finally {
    deadline.cleanup();
  }
}

async function readTags(options) {
  const tags = await requestMetadataJson({ ...options, url: `${options.base}/api/tags`, code: "ollama_tags" });
  return findTag(tags, options.model);
}

export async function inspectOllamaModel({
  model,
  acceptedNewDigest,
  baseUrl = "http://127.0.0.1:11434",
  fetchImpl = fetch,
  signal,
  requestTimeoutMs = DEFAULT_METADATA_TIMEOUT_MS,
  responseByteLimit = DEFAULT_METADATA_BYTE_LIMIT,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout
}) {
  if (acceptedNewDigest !== undefined) {
    assertDigest(acceptedNewDigest, "ollama_relock_confirmation_mismatch");
  }
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0) {
    throw reLockError("ollama_metadata_timeout_invalid", "Ollama metadata timeout must be a positive integer");
  }
  if (!Number.isSafeInteger(responseByteLimit) || responseByteLimit <= 0) {
    throw reLockError("ollama_metadata_limit_invalid", "Ollama metadata byte limit must be a positive integer");
  }
  const base = normalizeOllamaLoopbackOrigin(baseUrl);
  const requestOptions = { base, model, fetchImpl, signal, requestTimeoutMs, responseByteLimit, setTimeoutImpl, clearTimeoutImpl };
  const tagBefore = await readTags(requestOptions);
  const show = await requestMetadataJson({
    ...requestOptions,
    url: `${base}/api/show`,
    code: "ollama_show",
    options: {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model })
    }
  });
  const tagAfter = await readTags(requestOptions);
  if (tagAfter.digest !== tagBefore.digest) {
    throw reLockError("ollama_model_tag_changed", "Ollama model tag digest changed during inspection");
  }
  if (tagAfter.size !== tagBefore.size) {
    throw reLockError("ollama_model_size_mismatch", "Ollama model tag size changed during inspection");
  }
  if (acceptedNewDigest !== undefined && tagAfter.digest !== acceptedNewDigest) {
    throw reLockError("ollama_relock_confirmation_mismatch", "Observed digest does not match the explicitly accepted new digest");
  }
  for (const identityField of ["name", "model"]) {
    if (show[identityField] !== undefined && show[identityField] !== model) {
      throw reLockError("ollama_model_name_mismatch", `Ollama show ${identityField} disagrees with the inspected tag`);
    }
  }
  if (show.digest !== undefined && show.digest !== tagAfter.digest) {
    throw reLockError("ollama_model_digest_mismatch", "Ollama tags and show digests disagree");
  }
  if (show.size !== undefined && show.size !== tagAfter.size) {
    throw reLockError("ollama_model_size_mismatch", "Ollama tags and show sizes disagree");
  }
  return {
    ...show,
    name: tagAfter.name,
    digest: tagAfter.digest,
    size: tagAfter.size,
    tagDigestBefore: tagBefore.digest,
    tagDigestAfter: tagAfter.digest
  };
}

export async function updateOllamaLock({
  workspaceRoot = process.cwd(),
  expectedCurrentDigest,
  acceptedNewDigest,
  observedDigest,
  observedInfo,
  write = true
}) {
  assertDigest(expectedCurrentDigest, "ollama_relock_current_digest_mismatch");
  assertDigest(acceptedNewDigest, "ollama_relock_confirmation_mismatch");
  assertDigest(observedDigest, "ollama_relock_confirmation_mismatch");
  if (acceptedNewDigest !== observedDigest) {
    throw reLockError("ollama_relock_confirmation_mismatch", "Observed digest does not match the explicitly accepted new digest");
  }
  const lockPath = resolve(workspaceRoot, "exports", ".locks", "ollama-model-lock.lock");
  return withResourceLock({
    workspaceRoot,
    lockPath,
    resource: "ollama-model-lock",
    ownerJobId: "ollama-model-lock",
    ownerStage: "relock",
    staleAfterMs: 300000
  }, async () => {
    const currentLock = await loadOllamaModelLock(workspaceRoot);
    if (expectedCurrentDigest !== currentLock.digest) {
      throw reLockError("ollama_relock_current_digest_mismatch", "Current lock digest changed before the locked compare-and-swap");
    }
    if (!observedInfo) {
      throw reLockError("ollama_relock_confirmation_mismatch", "Stable Ollama inspection evidence is required before constructing a re-lock");
    }
    if (
      observedInfo.name !== currentLock.model ||
      (observedInfo.model !== undefined && observedInfo.model !== observedInfo.name)
    ) {
      throw reLockError("ollama_model_name_mismatch", "Observed Ollama model identity does not match the locked model");
    }
    const digestEvidence = [
      acceptedNewDigest,
      observedDigest,
      observedInfo.digest,
      observedInfo.tagDigestBefore,
      observedInfo.tagDigestAfter
    ];
    for (const digest of digestEvidence) assertDigest(digest, "ollama_relock_confirmation_mismatch");
    if (digestEvidence.some(digest => digest !== acceptedNewDigest)) {
      throw reLockError("ollama_relock_confirmation_mismatch", "Accepted, observed, show, and tag digests must all match exactly");
    }
    const nextLock = {
      schemaVersion: currentLock.schemaVersion,
      model: observedInfo.name,
      digest: observedInfo.digest,
      sizeBytes: observedInfo.size,
      quantization: observedInfo.details?.quantization_level,
      capabilities: Array.isArray(observedInfo.capabilities) ? [...observedInfo.capabilities] : observedInfo.capabilities
    };
    delete nextLock.modelLockHash;
    // Reuse the lock validator through the public loader policy: model,
    // quantization and capabilities remain fixed while inspected size may
    // legitimately change with an explicitly accepted digest.
    validateOllamaModelLock(nextLock);
    verifyOllamaModelInfo(nextLock, observedInfo);
    const result = { oldHash: currentLock.modelLockHash, newHash: hashCanonical(nextLock), lock: nextLock, written: false };
    if (!write) return result;
    await writeCanonicalJson(resolve(workspaceRoot, LOCK_PATH), nextLock);
    return { ...result, written: true };
  });
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--inspect") { values.inspect = true; continue; }
    if (!["--model", "--expected-current", "--accept-new"].includes(arg) || !argv[index + 1]) {
      throw reLockError("ollama_relock_usage", "Usage: --model gemma4:12b --inspect | --expected-current <digest> --accept-new <digest>");
    }
    values[arg.slice(2).replaceAll("-", "_")] = argv[index + 1];
    index += 1;
  }
  return values;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const currentLock = await loadOllamaModelLock(process.cwd());
  if (args.model !== currentLock.model) throw reLockError("ollama_model_name_mismatch", "The requested model does not match the locked model");
  if (!args.inspect) {
    assertDigest(args.expected_current, "ollama_relock_current_digest_mismatch");
    assertDigest(args.accept_new, "ollama_relock_confirmation_mismatch");
  }
  const observedInfo = await inspectOllamaModel({
    model: currentLock.model,
    acceptedNewDigest: args.inspect ? undefined : args.accept_new,
    baseUrl: process.env.OLLAMA_HOST || "http://127.0.0.1:11434"
  });
  const proposedLock = {
    schemaVersion: currentLock.schemaVersion,
    model: observedInfo.name,
    digest: observedInfo.digest,
    sizeBytes: observedInfo.size,
    quantization: observedInfo.details?.quantization_level,
    capabilities: Array.isArray(observedInfo.capabilities) ? [...observedInfo.capabilities] : observedInfo.capabilities
  };
  validateOllamaModelLock(proposedLock);
  const verified = verifyOllamaModelInfo(proposedLock, observedInfo);
  if (args.inspect) {
    process.stdout.write(`${JSON.stringify(verified)}\n`);
    return;
  }
  const result = await updateOllamaLock({
    expectedCurrentDigest: args.expected_current,
    acceptedNewDigest: args.accept_new,
    observedDigest: observedInfo.digest,
    observedInfo
  });
  process.stdout.write(`${JSON.stringify({ oldCanonicalHash: result.oldHash, newCanonicalHash: result.newHash })}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    process.stderr.write(`${error.code || "ollama_relock_failed"}: ${error.message}\n`);
    process.exitCode = 1;
  });
}
