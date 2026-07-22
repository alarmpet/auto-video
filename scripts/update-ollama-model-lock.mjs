import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { writeCanonicalJson } from "./lib/pipeline/atomic-store.mjs";
import { hashCanonical } from "./lib/pipeline/canonical-json.mjs";
import { withResourceLock } from "./lib/pipeline/resource-lock.mjs";
import { loadOllamaModelLock, normalizeOllamaLoopbackOrigin, verifyOllamaModelInfo } from "./lib/yadam/images/model-lock.mjs";

const LOCK_PATH = "config/model-locks/ollama-gemma4-12b.json";
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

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
  return tag;
}

async function readTags({ base, model, fetchImpl }) {
  const response = await fetchImpl(`${base}/api/tags`);
  if (!response.ok) throw reLockError("ollama_tags_failed", `Ollama tags request failed: ${response.status}`);
  return findTag(await response.json(), model);
}

export async function inspectOllamaModel({ model, acceptedNewDigest, baseUrl = "http://127.0.0.1:11434", fetchImpl = fetch }) {
  if (acceptedNewDigest !== undefined) {
    assertDigest(acceptedNewDigest, "ollama_relock_confirmation_mismatch");
  }
  const base = normalizeOllamaLoopbackOrigin(baseUrl);
  const tagBefore = await readTags({ base, model, fetchImpl });
  const showResponse = await fetchImpl(`${base}/api/show`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model })
  });
  if (!showResponse.ok) throw reLockError("ollama_show_failed", `Ollama show request failed: ${showResponse.status}`);
  const show = await showResponse.json();
  const tagAfter = await readTags({ base, model, fetchImpl });
  if (tagAfter.digest !== tagBefore.digest) {
    throw reLockError("ollama_model_tag_changed", "Ollama model tag digest changed during inspection");
  }
  if (acceptedNewDigest !== undefined && tagAfter.digest !== acceptedNewDigest) {
    throw reLockError("ollama_relock_confirmation_mismatch", "Observed digest does not match the explicitly accepted new digest");
  }
  if (show.digest && show.digest !== tagAfter.digest) {
    throw reLockError("ollama_model_digest_mismatch", "Ollama tags and show digests disagree");
  }
  return { ...show, name: tagAfter.name, digest: tagAfter.digest, size: tagAfter.size };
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
    const nextLock = { ...currentLock, digest: observedDigest };
    delete nextLock.modelLockHash;
    if (observedInfo) verifyOllamaModelInfo(nextLock, observedInfo);
    const result = { oldHash: currentLock.modelLockHash, newHash: hashCanonical(nextLock), lock: nextLock, written: false };
    if (!observedInfo || !write) return result;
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
  const proposedLock = { ...currentLock, digest: observedInfo.digest };
  delete proposedLock.modelLockHash;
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
