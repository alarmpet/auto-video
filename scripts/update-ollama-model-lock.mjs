import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { writeCanonicalJson } from "./lib/pipeline/atomic-store.mjs";
import { hashCanonical } from "./lib/pipeline/canonical-json.mjs";
import { loadOllamaModelLock, verifyOllamaModelInfo } from "./lib/yadam/images/model-lock.mjs";

const LOCK_PATH = "config/model-locks/ollama-gemma4-12b.json";
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

function reLockError(code, message) {
  return Object.assign(new Error(message), { code });
}

function loopbackBase(value) {
  let url;
  try { url = new URL(value); }
  catch { throw reLockError("ollama_non_loopback", "Ollama must use a bare loopback HTTP origin"); }
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash
  ) throw reLockError("ollama_non_loopback", "Ollama must use a bare loopback HTTP origin");
  return url.origin;
}

function assertDigest(value, code) {
  if (typeof value !== "string" || !DIGEST_PATTERN.test(value)) {
    throw reLockError(code, "Ollama digest must be a lowercase SHA-256 hex value");
  }
}

export async function inspectOllamaModel({ model, baseUrl = "http://127.0.0.1:11434", fetchImpl = fetch }) {
  const base = loopbackBase(baseUrl);
  const tagsResponse = await fetchImpl(`${base}/api/tags`);
  if (!tagsResponse.ok) throw reLockError("ollama_tags_failed", `Ollama tags request failed: ${tagsResponse.status}`);
  const tags = await tagsResponse.json();
  const tag = tags.models?.find(entry => entry?.name === model);
  if (!tag) throw reLockError("ollama_model_missing", `Ollama model is not installed: ${model}`);
  const showResponse = await fetchImpl(`${base}/api/show`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model })
  });
  if (!showResponse.ok) throw reLockError("ollama_show_failed", `Ollama show request failed: ${showResponse.status}`);
  const show = await showResponse.json();
  if (show.digest && show.digest !== tag.digest) {
    throw reLockError("ollama_model_digest_mismatch", "Ollama tags and show digests disagree");
  }
  return { ...show, name: tag.name, digest: tag.digest, size: tag.size };
}

export async function updateOllamaLock({
  workspaceRoot = process.cwd(),
  expectedCurrentDigest,
  acceptedNewDigest,
  observedDigest,
  observedInfo,
  write = true
}) {
  const currentLock = await loadOllamaModelLock(workspaceRoot);
  assertDigest(expectedCurrentDigest, "ollama_relock_current_digest_mismatch");
  assertDigest(acceptedNewDigest, "ollama_relock_confirmation_mismatch");
  assertDigest(observedDigest, "ollama_relock_confirmation_mismatch");
  if (expectedCurrentDigest !== currentLock.digest) {
    throw reLockError("ollama_relock_current_digest_mismatch", "Current lock digest was not explicitly confirmed");
  }
  if (acceptedNewDigest !== observedDigest) {
    throw reLockError("ollama_relock_confirmation_mismatch", "Observed digest does not match the explicitly accepted new digest");
  }
  const nextLock = { ...currentLock, digest: observedDigest };
  delete nextLock.modelLockHash;
  if (observedInfo) verifyOllamaModelInfo(nextLock, observedInfo);
  if (!observedInfo) return { oldHash: currentLock.modelLockHash, newHash: hashCanonical(nextLock), lock: nextLock, written: false };
  if (write) await writeCanonicalJson(resolve(workspaceRoot, LOCK_PATH), nextLock);
  return { oldHash: currentLock.modelLockHash, newHash: hashCanonical(nextLock), lock: nextLock, written: write };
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
  const observedInfo = await inspectOllamaModel({ model: currentLock.model, baseUrl: process.env.OLLAMA_HOST || "http://127.0.0.1:11434" });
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
