import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateSchema } from "../../pipeline/schema-registry.mjs";
import { loadOllamaModelLock, normalizeOllamaLoopbackOrigin, validateOllamaModelLock } from "./model-lock.mjs";
import { withOllamaGpuLease } from "../../providers/ollama-text.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

const CRITIC_SCHEMA_PATH = fileURLToPath(new URL("../../../../schemas/yadam/vision-critic-response.schema.json", import.meta.url));

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

export const CRITIC_FORMAT = deepFreeze(JSON.parse(readFileSync(CRITIC_SCHEMA_PATH, "utf8")));

async function boundedJson(response, code, byteLimit) {
  if (!response.ok) return { errorStatus: response.status };
  if (!response.headers.get("content-type")?.toLowerCase().includes("application/json")) throw Object.assign(new Error("Ollama JSON content type required"), { code: `${code}_content_type` });
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > byteLimit) throw Object.assign(new Error("Ollama response exceeds the byte limit"), { code: `${code}_oversized` });
  if (!response.body) throw Object.assign(new Error("Ollama response body missing"), { code: `${code}_body_missing` });
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > byteLimit) { await reader.cancel(); throw Object.assign(new Error("Ollama response exceeds the byte limit"), { code: `${code}_oversized` }); }
    chunks.push(Buffer.from(value));
  }
  try { return JSON.parse(Buffer.concat(chunks, total).toString("utf8")); } catch { throw Object.assign(new Error("Ollama response JSON invalid"), { code: `${code}_invalid_json` }); }
}

function requestDeadline({ code, requestTimeoutMs, signal, setTimeoutImpl, clearTimeoutImpl }) {
  const controller = new AbortController();
  let rejectDeadline;
  const promise = new Promise((_, reject) => { rejectDeadline = reject; });
  const abort = error => {
    rejectDeadline(error);
    controller.abort(error);
  };
  const onAbort = () => abort(signal.reason || Object.assign(new Error("vision request cancelled"), { code: "cancelled" }));
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  const timeoutId = setTimeoutImpl(
    () => abort(Object.assign(new Error(`${code} timed out`), { code: `${code}_timeout` })),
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
    throw Object.assign(new Error("locked Ollama tag metadata is missing or invalid"), { code: "vision_tags_invalid" });
  }
  return tag;
}

function provenanceResult(status, locked, errorCode) {
  return { status, model: locked.model, modelDigest: locked.digest, errorCode };
}

export function createOllamaVisionCritic({
  baseUrl,
  lock,
  workspaceRoot = process.cwd(),
  model,
  fetchImpl = fetch,
  format = CRITIC_FORMAT,
  requestTimeoutMs = 180000,
  responseByteLimit = 1024 * 1024,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout
}) {
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0 || !Number.isSafeInteger(responseByteLimit) || responseByteLimit <= 0) {
    throw Object.assign(new Error("vision request bounds must be positive integers"), { code: "vision_request_bounds_invalid" });
  }
  const suppliedLock = lock ? validateOllamaModelLock(lock) : null;
  if (suppliedLock && model !== undefined && model !== suppliedLock.model) throw Object.assign(new Error("unlocked vision model"), { code: "vision_model_not_locked" });
  const lockPromise = suppliedLock ? Promise.resolve(suppliedLock) : loadOllamaModelLock(workspaceRoot);
  async function getLockedModel() {
    const resolvedLock = await lockPromise;
    if (model !== undefined && model !== resolvedLock.model) throw Object.assign(new Error("unlocked vision model"), { code: "vision_model_not_locked" });
    return resolvedLock;
  }
  const base = normalizeOllamaLoopbackOrigin(baseUrl);
  async function observeTag(locked, signal) {
    const tags = await requestOllamaJson({
      url: `${base}/api/tags`,
      code: "vision_tags",
      fetchImpl,
      signal,
      requestTimeoutMs,
      responseByteLimit,
      setTimeoutImpl,
      clearTimeoutImpl
    });
    if (tags.errorStatus !== undefined) {
      throw Object.assign(new Error(`Ollama tags HTTP ${tags.errorStatus}`), { code: `vision_tags_http_${tags.errorStatus}` });
    }
    return findLockedTag(tags, locked);
  }
  async function inspectLocked(locked, { imageBytes, referenceBytes, request, signal }) {
      const lockedModel = locked.model;
      let tagBefore;
      try {
        tagBefore = await observeTag(locked, signal);
      } catch (error) {
        if (signal?.aborted) throw error;
        return provenanceResult("provenance_unavailable", locked, error.code ?? "vision_tags_unavailable");
      }
      if (tagBefore.digest !== locked.digest || tagBefore.size !== locked.sizeBytes) {
        const errorCode = tagBefore.digest !== locked.digest ? "vision_model_digest_mismatch" : "vision_model_size_mismatch";
        return provenanceResult("provenance_mismatch", locked, errorCode);
      }
      const refs = Array.isArray(referenceBytes) ? referenceBytes : [];
      const referenceImageIndexes = refs.map((_, index) => index);
      const body = {
        model: lockedModel,
        stream: false,
        format,
        options: { temperature: 0, seed: request.render.seed },
        messages: [{ role: "user", content: JSON.stringify({ task: "Evaluate only the declared yadam axes; return one JSON object", imageOrder: { referenceImageIndexes, candidateImageIndex: refs.length }, identity: request.identity, story: request.story, composition: request.composition, purpose: request.purpose, reservedTextRect: request.composition.reservedTextRect ?? null }), images: [...refs, imageBytes].map(value => value.toString("base64")) }]
      };
      let response;
      try {
        response = await requestOllamaJson({
          url: `${base}/api/chat`,
          options: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
          code: "vision_response",
          fetchImpl,
          signal,
          requestTimeoutMs,
          responseByteLimit,
          setTimeoutImpl,
          clearTimeoutImpl
        });
      } catch (cause) {
        if (signal?.aborted) throw cause;
        if (cause?.code === "vision_response_timeout" || cause?.name === "TimeoutError") return provenanceResult("unavailable", locked, "vision_timeout");
        return provenanceResult("unavailable", locked, "vision_unavailable");
      }
      let tagAfter;
      try {
        tagAfter = await observeTag(locked, signal);
      } catch (error) {
        if (signal?.aborted) throw error;
        return provenanceResult("provenance_unavailable", locked, error.code ?? "vision_tags_unavailable");
      }
      if (tagAfter.digest !== locked.digest || tagAfter.size !== locked.sizeBytes) {
        const errorCode = tagAfter.digest !== locked.digest ? "vision_model_digest_mismatch" : "vision_model_size_mismatch";
        return provenanceResult("provenance_mismatch", locked, errorCode);
      }
      if (response.errorStatus !== undefined) return { ...provenanceResult("unavailable", locked, `vision_http_${response.errorStatus}`) };
      const envelope = response;
      const content = envelope?.message?.content;
      if (typeof content !== "string") return provenanceResult("parse_error", locked, "vision_content_missing");
      const responseHash = sha256(Buffer.from(content, "utf8"));
      let value;
      try {
        value = JSON.parse(content);
      } catch {
        return { ...provenanceResult("parse_error", locked, "vision_json_invalid"), responseHash };
      }
      try { await validateSchema(CRITIC_SCHEMA_PATH, value); }
      catch { return { ...provenanceResult("parse_error", locked, "vision_schema_invalid"), responseHash }; }
      return { status: "ok", model: lockedModel, modelDigest: locked.digest, responseHash, value };
  }
  return Object.freeze({
    async inspect({ imageBytes, referenceBytes, request, signal }) {
      const locked = await getLockedModel();
      return withOllamaGpuLease(
        { workspaceRoot, ownerJobId: "ollama-vision", ownerStage: "inspect", signal },
        () => inspectLocked(locked, { imageBytes, referenceBytes, request, signal })
      );
    },
    async unload({ signal } = {}) {
      const lockedModel = (await getLockedModel()).model;
      try {
        const response = await requestOllamaJson({
          url: `${base}/api/generate`,
          options: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: lockedModel, stream: false, keep_alive: 0 }) },
          code: "vision_unload_response",
          fetchImpl,
          signal,
          requestTimeoutMs,
          responseByteLimit,
          setTimeoutImpl,
          clearTimeoutImpl
        });
        if (response.errorStatus !== undefined) throw Object.assign(new Error(`Ollama unload HTTP ${response.errorStatus}`), { code: "vision_unload_failed" });
      } catch (cause) {
        if (signal?.aborted) throw cause;
        const code = cause?.code === "vision_unload_response_timeout" || cause?.name === "TimeoutError" ? "vision_unload_timeout" : cause.code ?? "vision_unload_failed";
        throw Object.assign(new Error(code), { code, cause });
      }
    }
  });
}
