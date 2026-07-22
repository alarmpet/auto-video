/**
 * Locked local Ollama text engine for bounded JSON generation (script-workflow
 * warning repair, classification, and other zero-token local calls).
 *
 * Deterministic by construction: temperature 0, seed 1701, stream false,
 * keep_alive 0 (unload after each call so vision/text share one GPU cleanly).
 * Every call proves the locked model digest before and after inference and
 * shares one GPU lease with the vision critic and prompt author so only one
 * Ollama request runs at a time.
 */

import Ajv2020 from "ajv/dist/2020.js";
import { createHash } from "node:crypto";
import { isOllamaTextEnabled, loadOllamaModelLock, normalizeOllamaLoopbackOrigin } from "../yadam/images/model-lock.mjs";
import { resourceLockPath, acquireResourceLock, releaseResourceLock } from "../pipeline/resource-lock.mjs";
import { hashCanonical } from "../pipeline/canonical-json.mjs";
import { loadValidatedCheckpoint, writeLlmCheckpoint } from "../pipeline/llm-checkpoint.mjs";

// Bump when generateJson's result shape or validation semantics change in a
// way that would make an old checkpoint's payload unsafe to resume from.
const OLLAMA_TEXT_RUNNER_VERSION = "1.0.0";

const ajv = new Ajv2020({ allErrors: true, strict: false });
const compiledSchemaCache = new WeakMap();

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function ollamaTextError(code, message, extra) {
  return Object.assign(new Error(message), { code, ...extra });
}

/**
 * Serializes one function call behind the shared "gpu" resource lock so the
 * text engine, vision critic, and prompt author never call Ollama at once.
 */
export async function withOllamaGpuLease({ workspaceRoot, ownerJobId, ownerStage, signal }, fn) {
  const lockPath = resourceLockPath(workspaceRoot, "gpu");
  const lease = await acquireResourceLock({ workspaceRoot, lockPath, resource: "gpu", ownerJobId, ownerStage, signal });
  try {
    return await fn();
  } finally {
    await releaseResourceLock(lease);
  }
}

async function boundedJson(response, code, byteLimit) {
  if (!response.ok) return { errorStatus: response.status };
  if (!response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    throw ollamaTextError(`${code}_content_type`, "Ollama JSON content type required");
  }
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > byteLimit) {
    throw ollamaTextError(`${code}_oversized`, "Ollama response exceeds the byte limit");
  }
  if (!response.body) throw ollamaTextError(`${code}_body_missing`, "Ollama response body missing");
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > byteLimit) {
      await reader.cancel();
      throw ollamaTextError(`${code}_oversized`, "Ollama response exceeds the byte limit");
    }
    chunks.push(Buffer.from(value));
  }
  try {
    return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
  } catch {
    throw ollamaTextError(`${code}_invalid_json`, "Ollama response JSON invalid");
  }
}

function requestDeadline({ code, requestTimeoutMs, signal, setTimeoutImpl, clearTimeoutImpl }) {
  const controller = new AbortController();
  let rejectDeadline;
  const promise = new Promise((_, reject) => { rejectDeadline = reject; });
  const abort = error => {
    rejectDeadline(error);
    controller.abort(error);
  };
  const onAbort = () => abort(signal.reason || ollamaTextError("cancelled", "ollama text request cancelled"));
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  const timeoutId = setTimeoutImpl(
    () => abort(ollamaTextError(`${code}_timeout`, `${code} timed out`)),
    requestTimeoutMs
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

async function requestOllamaJson({ url, options, code, fetchImpl, signal, requestTimeoutMs, responseByteLimit, setTimeoutImpl, clearTimeoutImpl }) {
  const deadline = requestDeadline({ code, requestTimeoutMs, signal, setTimeoutImpl, clearTimeoutImpl });
  const operation = (async () => {
    const response = await fetchImpl(url, { ...options, signal: deadline.signal });
    return boundedJson(response, code, responseByteLimit);
  })();
  try {
    return await Promise.race([operation, deadline.promise]);
  } finally {
    deadline.cleanup();
  }
}

function findLockedTag(tags, locked) {
  const tag = tags?.models?.find(entry => entry?.name === locked.model);
  if (!tag || !/^[0-9a-f]{64}$/.test(tag.digest) || !Number.isSafeInteger(tag.size) || tag.size <= 0) {
    throw ollamaTextError("ollama_text_tags_invalid", "locked Ollama tag metadata is missing or invalid");
  }
  return tag;
}

function compiledValidator(schema) {
  let validate = compiledSchemaCache.get(schema);
  if (validate) return validate;
  // A schema with $id registers globally in the shared ajv instance; a
  // second, differently-referenced object with the same $id (e.g. the same
  // schema file re-read from disk) must reuse that registration rather than
  // re-compile, or ajv throws "schema ... already exists".
  validate = (schema?.$id && ajv.getSchema(schema.$id)) || ajv.compile(schema);
  compiledSchemaCache.set(schema, validate);
  return validate;
}

function nsToMs(value) {
  return Number.isFinite(value) ? value / 1e6 : null;
}

/**
 * @param {object} args
 * @param {string} [args.workspaceRoot]
 * @param {object} [args.hostConfig]
 * @param {typeof fetch} [args.fetchImpl]
 * @param {number} [args.requestTimeoutMs]
 * @param {number} [args.responseByteLimit]
 */
export function createOllamaTextEngine({
  workspaceRoot = process.cwd(),
  hostConfig = {},
  fetchImpl = fetch,
  requestTimeoutMs = 180000,
  responseByteLimit = 1024 * 1024,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout
} = {}) {
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0 || !Number.isSafeInteger(responseByteLimit) || responseByteLimit <= 0) {
    throw ollamaTextError("ollama_text_request_bounds_invalid", "ollama text request bounds must be positive integers");
  }
  const lockPromise = loadOllamaModelLock(workspaceRoot);
  const base = normalizeOllamaLoopbackOrigin(hostConfig.ollama?.baseUrl || "http://127.0.0.1:11434");

  async function observeTag(locked, signal) {
    const tags = await requestOllamaJson({
      url: `${base}/api/tags`,
      code: "ollama_text_tags",
      fetchImpl,
      signal,
      requestTimeoutMs,
      responseByteLimit,
      setTimeoutImpl,
      clearTimeoutImpl
    });
    if (tags.errorStatus !== undefined) {
      throw ollamaTextError(`ollama_text_tags_http_${tags.errorStatus}`, `Ollama tags HTTP ${tags.errorStatus}`);
    }
    return findLockedTag(tags, locked);
  }

  return Object.freeze({
    /**
     * @param {object} args
     * @param {string} args.jobId
     * @param {string} args.stageId
     * @param {string} args.targetId
     * @param {string} args.system
     * @param {string} args.user
     * @param {object} args.schema JSON Schema used as both the Ollama `format` and local response validation.
     * @param {AbortSignal} [args.signal]
     * @param {string} [args.jobDir] When supplied, a validated checkpoint under this identity skips the call entirely; a fresh result is checkpointed after success.
     * @param {string} [args.route] Route-policy route this call was dispatched under (checkpoint identity only).
     * @param {(payload: object) => { pass: boolean }|Promise<{ pass: boolean }>} [args.validateQuality] Extra caller-owned quality gate a resumed checkpoint must still pass.
     */
    async generateJson({ jobId, stageId, targetId, system, user, schema, signal, jobDir, route = null, validateQuality }) {
      if (!isOllamaTextEnabled(hostConfig)) {
        throw ollamaTextError("ollama_text_disabled", "Ollama text generation is disabled");
      }
      const locked = await lockPromise;

      const checkpointIdentity = {
        jobId, stageId, targetId, route, modelDigest: locked.digest,
        promptHash: hashCanonical({ system, user }), schemaHash: hashCanonical(schema),
        runnerVersion: OLLAMA_TEXT_RUNNER_VERSION
      };
      if (jobDir) {
        const resumed = await loadValidatedCheckpoint(jobDir, checkpointIdentity, {
          validateSchema: payload => compiledValidator(schema)(payload.value),
          validateQuality
        });
        if (resumed) return resumed.payload;
      }

      const result = await withOllamaGpuLease({ workspaceRoot, ownerJobId: jobId, ownerStage: stageId, signal }, async () => {
        const tagBefore = await observeTag(locked, signal);
        if (tagBefore.digest !== locked.digest || tagBefore.size !== locked.sizeBytes) {
          throw ollamaTextError(
            tagBefore.digest !== locked.digest ? "ollama_text_digest_mismatch" : "ollama_text_size_mismatch",
            "Ollama model changed before inference",
            { jobId, stageId, targetId }
          );
        }

        const body = {
          model: locked.model,
          stream: false,
          format: schema,
          keep_alive: 0,
          options: { temperature: 0, seed: 1701 },
          messages: [
            { role: "system", content: system },
            { role: "user", content: user }
          ]
        };

        const response = await requestOllamaJson({
          url: `${base}/api/chat`,
          options: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
          code: "ollama_text_response",
          fetchImpl,
          signal,
          requestTimeoutMs,
          responseByteLimit,
          setTimeoutImpl,
          clearTimeoutImpl
        });
        if (response.errorStatus !== undefined) {
          throw ollamaTextError(`ollama_text_http_${response.errorStatus}`, `Ollama chat HTTP ${response.errorStatus}`);
        }

        const tagAfter = await observeTag(locked, signal);
        if (tagAfter.digest !== locked.digest || tagAfter.size !== locked.sizeBytes) {
          throw ollamaTextError(
            tagAfter.digest !== locked.digest ? "ollama_text_digest_mismatch" : "ollama_text_size_mismatch",
            "Ollama model changed during inference",
            { jobId, stageId, targetId }
          );
        }

        const content = response?.message?.content;
        if (typeof content !== "string") {
          throw ollamaTextError("ollama_text_content_missing", "Ollama chat response content missing");
        }
        const responseHash = sha256(Buffer.from(content, "utf8"));
        let value;
        try {
          value = JSON.parse(content);
        } catch {
          throw ollamaTextError("ollama_text_json_invalid", "Ollama chat response is not valid JSON", { responseHash });
        }
        const validate = compiledValidator(schema);
        if (!validate(value)) {
          throw ollamaTextError("ollama_text_schema_invalid", "Ollama chat response failed schema validation", {
            responseHash,
            errors: validate.errors
          });
        }

        return {
          value,
          model: locked.model,
          modelDigest: locked.digest,
          responseHash,
          inputTokens: Number.isSafeInteger(response.prompt_eval_count) ? response.prompt_eval_count : null,
          outputTokens: Number.isSafeInteger(response.eval_count) ? response.eval_count : null,
          durations: {
            totalMs: nsToMs(response.total_duration),
            loadMs: nsToMs(response.load_duration),
            promptEvalMs: nsToMs(response.prompt_eval_duration),
            evalMs: nsToMs(response.eval_duration)
          }
        };
      });

      if (jobDir) {
        await writeLlmCheckpoint(jobDir, { ...checkpointIdentity, payload: result });
      }
      return result;
    }
  });
}
