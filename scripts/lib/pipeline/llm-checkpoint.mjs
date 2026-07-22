/**
 * Atomic, validated LLM checkpoints so a job interrupted mid-run resumes
 * without repeating a completed model call. A checkpoint is identified by
 * every field that determines whether reusing it is safe: (jobId, stageId,
 * targetId, route, modelDigest, promptHash, schemaHash, runnerVersion). Any
 * mismatch — including a stale digest, prompt, schema, or runner version —
 * is a cache miss, not an error; the evidence file is left on disk for
 * diagnostics and simply not promoted.
 */

import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeCanonicalJson } from "./atomic-store.mjs";
import { hashCanonical } from "./canonical-json.mjs";

function checkpointError(code, message) {
  return Object.assign(new Error(message), { code });
}

function identityFields(value) {
  return {
    jobId: value.jobId ?? null,
    stageId: value.stageId ?? null,
    targetId: value.targetId ?? null,
    route: value.route ?? null,
    modelDigest: value.modelDigest ?? null,
    promptHash: value.promptHash ?? null,
    schemaHash: value.schemaHash ?? null,
    runnerVersion: value.runnerVersion ?? null
  };
}

export function buildCheckpointKey(identity) {
  return hashCanonical(identityFields(identity));
}

function checkpointPath(jobDir, checkpointKey) {
  if (!/^[a-f0-9]{64}$/.test(String(checkpointKey))) {
    throw checkpointError("llm_checkpoint_key_invalid", "LLM checkpoint key must be a lowercase SHA-256 hex string");
  }
  return join(jobDir, "logs", "llm-checkpoints", `${checkpointKey}.json`);
}

/**
 * @param {string} jobDir
 * @param {object} checkpoint Identity fields plus `payload` (the object to resume with).
 */
export async function writeLlmCheckpoint(jobDir, checkpoint) {
  if (!checkpoint || typeof checkpoint.payload !== "object" || checkpoint.payload === null) {
    throw checkpointError("llm_checkpoint_value_invalid", "LLM checkpoint requires an object payload");
  }
  const identity = identityFields(checkpoint);
  const checkpointKey = buildCheckpointKey(identity);
  const path = checkpointPath(jobDir, checkpointKey);
  await mkdir(dirname(path), { recursive: true });
  // writeCanonicalJson fsyncs the temp file before the atomic rename, so a
  // crash mid-write can never leave a partially-written checkpoint visible.
  await writeCanonicalJson(path, { schemaVersion: "1.0.0", checkpointKey, ...identity, payload: checkpoint.payload });
  return { path, checkpointKey };
}

/**
 * @param {string} jobDir
 * @param {object} identity `{ jobId, stageId, targetId, route, modelDigest, promptHash, schemaHash, runnerVersion }` — the identity the caller is about to run under.
 * @param {object} [validators]
 * @param {(payload: object) => boolean|Promise<boolean>} [validators.validateSchema]
 * @param {(payload: object) => { pass: boolean }|Promise<{ pass: boolean }>} [validators.validateQuality]
 */
export async function loadValidatedCheckpoint(jobDir, identity, { validateSchema, validateQuality } = {}) {
  const wanted = identityFields(identity);
  const checkpointKey = buildCheckpointKey(wanted);
  const path = checkpointPath(jobDir, checkpointKey);
  let row;
  try {
    row = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw checkpointError("llm_checkpoint_unreadable", `Unreadable LLM checkpoint: ${error.message}`);
  }
  const current = identityFields(row);
  const identityMatches = row.checkpointKey === checkpointKey &&
    Object.keys(wanted).every(key => current[key] === wanted[key]);
  if (!identityMatches || !row.payload) {
    return null;
  }
  if (typeof validateSchema === "function" && !(await validateSchema(row.payload))) {
    return null;
  }
  if (typeof validateQuality === "function") {
    const quality = await validateQuality(row.payload);
    if (!quality?.pass) return null;
  }
  return { ...row, cacheHit: true };
}
