/**
 * Local Ollama structured image-prompt field author.
 * Text-only chat — no images. Security patterns mirrored from ollama-vision-critic.
 *
 * Roles:
 *  - authorIdentityFields: bible char → appearanceAnchors + portraitDirection
 *  - authorSlotVisualFields: narrative + scene context → positiveBody / action / setting
 */

import { createHash } from "node:crypto";
import { isOllamaTextEnabled, loadOllamaModelLock, validateOllamaModelLock } from "./model-lock.mjs";
import { withOllamaGpuLease } from "../../providers/ollama-text.mjs";

export { isOllamaTextEnabled };

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function loopbackBase(value) {
  let url;
  try {
    url = new URL(value);
  } catch (cause) {
    throw Object.assign(new Error("Ollama must use a bare loopback HTTP origin"), {
      code: "ollama_non_loopback",
      cause
    });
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
    throw Object.assign(new Error("Ollama must use a bare loopback HTTP origin"), {
      code: "ollama_non_loopback"
    });
  }
  return url.origin;
}

async function boundedJson(response, code) {
  if (!response.ok) return { errorStatus: response.status };
  const ct = response.headers.get("content-type")?.toLowerCase() || "";
  if (!ct.includes("application/json")) {
    throw Object.assign(new Error("Ollama JSON content type required"), {
      code: `${code}_content_type`
    });
  }
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > 1024 * 1024) {
    throw Object.assign(new Error("Ollama response exceeds 1 MiB"), {
      code: `${code}_oversized`
    });
  }
  if (!response.body) {
    throw Object.assign(new Error("Ollama response body missing"), {
      code: `${code}_body_missing`
    });
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 1024 * 1024) {
      await reader.cancel();
      throw Object.assign(new Error("Ollama response exceeds 1 MiB"), {
        code: `${code}_oversized`
      });
    }
    chunks.push(Buffer.from(value));
  }
  try {
    return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Ollama response JSON invalid"), {
      code: `${code}_invalid_json`
    });
  }
}

export const IDENTITY_AUTHOR_FORMAT = Object.freeze({
  type: "object",
  properties: {
    schemaVersion: { type: "string" },
    charId: { type: "string" },
    appearanceAnchors: {
      type: "array",
      items: { type: "string" }
    },
    portraitDirection: { type: "string" },
    wardrobeLocked: { type: "string" },
    doNotChange: {
      type: "array",
      items: { type: "string" }
    },
    language: { type: "string" }
  },
  required: ["appearanceAnchors", "portraitDirection", "wardrobeLocked"]
});

export const SLOT_AUTHOR_FORMAT = Object.freeze({
  type: "object",
  properties: {
    schemaVersion: { type: "string" },
    visualSlotId: { type: "string" },
    shotSize: { type: "string" },
    cameraAngle: { type: "string" },
    setting: { type: "string" },
    action: { type: "string" },
    moodLighting: { type: "string" },
    positiveBody: { type: "string" },
    noText: { type: "boolean" }
  },
  required: ["setting", "action", "positiveBody"]
});

const IDENTITY_SYSTEM = `You write English visual identity fields for Joseon-era Korean webtoon character sheets.
Rules:
- Output ONLY the JSON object matching the schema.
- appearanceAnchors: 5-8 short English phrases that UNIQUELY identify this character:
  MUST include distinct ageBand, body silhouette, face shape, eye look, hair style, expression.
  Avoid generic clones: do NOT reuse only "young adult male + topknot + lean + sharp eyes" for every man.
  Brothers/related characters must still differ clearly in age, bulk, jaw, and clothing darkness.
- wardrobeLocked: one English phrase with CLASS + COLOR + FABRIC (e.g. dusty beige cotton, indigo silk, ash-brown worn cotton).
- portraitDirection: front-facing upper body design sheet, plain light background, single character only.
- Prefer concrete props only if they fit the character role.
- Do NOT invent modern objects, guns, cars, phones, English logos.
- Do NOT write style words like photorealistic, 3d, anime logo, speech bubble.
- Do NOT rewrite global art style; compiler adds style separately.
- language must be "en".`;

const SLOT_SYSTEM = `You write English visual scene fields for Joseon-era Korean historical webtoon stills.
Rules:
- Output ONLY the JSON object matching the schema.
- positiveBody: one concise English sentence (40-180 words max, prefer under 80 words) describing the image.
- setting, action, moodLighting: short English phrases.
- Ground on the Korean narrativeText meaning; do not invent subplots.
- Joseon era only; no modern objects.
- noText: true always (no readable letters in image).
- Do NOT include global style blocks or negative lists.
- Do NOT name AI models or say "webtoon style" repeatedly.`;

/**
 * @param {object} args
 * @param {string} args.baseUrl
 * @param {object} args.lock Validated Ollama model lock.
 * @param {string} [args.model] Optional caller assertion of the locked model.
 * @param {object} [args.hostConfig] Host configuration containing the text kill switch.
 * @param {typeof fetch} [args.fetchImpl]
 * @param {number} [args.requestTimeoutMs]
 * @param {number} [args.temperature]
 */
export function createOllamaPromptAuthor({
  baseUrl,
  lock,
  model: requestedModel,
  hostConfig = {},
  workspaceRoot = process.cwd(),
  fetchImpl = fetch,
  requestTimeoutMs = 180_000,
  temperature = 0.3
}) {
  const suppliedLock = lock ? validateOllamaModelLock(lock) : null;
  if (suppliedLock && requestedModel !== undefined && requestedModel !== suppliedLock.model) {
    throw Object.assign(new Error("unlocked prompt author model"), {
      code: "prompt_author_model_not_locked"
    });
  }
  const lockPromise = suppliedLock ? Promise.resolve(suppliedLock) : loadOllamaModelLock(workspaceRoot);
  async function getLockedModel() {
    const resolvedLock = await lockPromise;
    if (requestedModel !== undefined && requestedModel !== resolvedLock.model) {
      throw Object.assign(new Error("unlocked prompt author model"), {
        code: "prompt_author_model_not_locked"
      });
    }
    return resolvedLock.model;
  }
  const textEnabled = isOllamaTextEnabled(hostConfig);
  const base = loopbackBase(baseUrl);

  async function chatJson({ system, user, format, signal }) {
    const model = await getLockedModel();
    if (!textEnabled) return { ok: false, errorCode: "ollama_text_disabled", model };
    return withOllamaGpuLease(
      { workspaceRoot, ownerJobId: "ollama-prompt-author", ownerStage: "chat", signal },
      () => chatJsonLocked(model, { system, user, format, signal })
    );
  }

  async function chatJsonLocked(model, { system, user, format, signal }) {
    const body = {
      model,
      stream: false,
      format,
      options: { temperature },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user }
      ]
    };
    const timeoutSignal = AbortSignal.timeout(requestTimeoutMs);
    let response;
    try {
      const boundedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      response = await fetchImpl(`${base}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: boundedSignal
      });
    } catch (cause) {
      if (signal?.aborted) throw cause;
      if (timeoutSignal.aborted || cause?.name === "TimeoutError") {
        return { ok: false, errorCode: "prompt_author_timeout", model };
      }
      return { ok: false, errorCode: "prompt_author_unavailable", model, cause: cause?.message };
    }
    if (!response.ok) {
      return { ok: false, errorCode: `prompt_author_http_${response.status}`, model };
    }
    let envelope;
    try {
      envelope = await boundedJson(response, "prompt_author_response");
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ok: false, errorCode: error.code || "prompt_author_parse", model };
    }
    if (envelope?.errorStatus) {
      return { ok: false, errorCode: `prompt_author_http_${envelope.errorStatus}`, model };
    }
    const content = envelope?.message?.content;
    if (typeof content !== "string") {
      return { ok: false, errorCode: "prompt_author_content_missing", model };
    }
    let value;
    try {
      value = JSON.parse(content);
    } catch {
      // some models wrap in fences
      const m = content.match(/\{[\s\S]*\}/);
      if (!m) return { ok: false, errorCode: "prompt_author_json_invalid", model, raw: content.slice(0, 200) };
      try {
        value = JSON.parse(m[0]);
      } catch {
        return { ok: false, errorCode: "prompt_author_json_invalid", model, raw: content.slice(0, 200) };
      }
    }
    return {
      ok: true,
      model,
      value,
      responseHash: sha256(Buffer.from(content, "utf8")),
      promptSource: `ollama-${model}`
    };
  }

  return Object.freeze({
    model: suppliedLock?.model,
    baseUrl: base,

    /**
     * @param {object} char — story bible character
     */
    async authorIdentityFields(char, { signal } = {}) {
      const charId = String(char.characterId || char.charId || char.id || "").replace(/:/g, "-");
      const user = JSON.stringify({
        task: "identity_appearance_anchors",
        charId,
        name: char.name || char.displayName || null,
        gender: char.gender || null,
        classId: char.classId || null,
        prominence: char.prominence || null,
        descriptionKo: char.description || char.promptAnchor || "",
        constraints: {
          era: "Joseon-era Korea",
          outputLanguage: "en",
          portrait: true
        }
      });
      const res = await chatJson({
        system: IDENTITY_SYSTEM,
        user,
        format: IDENTITY_AUTHOR_FORMAT,
        signal
      });
      if (!res.ok) return res;
      const model = res.model;
      const v = res.value || {};
      const appearanceAnchors = Array.isArray(v.appearanceAnchors)
        ? v.appearanceAnchors.map(String).filter(Boolean).slice(0, 8)
        : [];
      if (appearanceAnchors.length < 2) {
        return { ok: false, errorCode: "prompt_author_anchors_short", model, value: v };
      }
      return {
        ok: true,
        model,
        promptSource: `ollama-${model}`,
        responseHash: res.responseHash,
        value: {
          schemaVersion: "1.0.0",
          charId: charId || v.charId,
          appearanceAnchors,
          portraitDirection:
            String(v.portraitDirection || "").trim() ||
            "front-facing upper body character design sheet, plain light background, head and shoulders centered",
          wardrobeLocked: String(v.wardrobeLocked || "").trim() || "Joseon-era period clothing",
          doNotChange: Array.isArray(v.doNotChange) ? v.doNotChange.map(String) : ["face shape", "hair", "wardrobe color family"],
          language: "en"
        }
      };
    },

    /**
     * @param {object} args
     * @param {string} args.visualSlotId
     * @param {string} args.narrativeText — Korean
     * @param {string} [args.visualPromptHint]
     * @param {string} [args.focalCharName]
     * @param {string} [args.shotSize]
     */
    async authorSlotVisualFields(args, { signal } = {}) {
      const user = JSON.stringify({
        task: "slot_visual_fields",
        visualSlotId: args.visualSlotId,
        narrativeText: args.narrativeText || "",
        visualPromptHint: args.visualPromptHint || null,
        focalCharName: args.focalCharName || null,
        preferredShotSize: args.shotSize || null,
        era: "Joseon-era Korea",
        outputLanguage: "en"
      });
      const res = await chatJson({
        system: SLOT_SYSTEM,
        user,
        format: SLOT_AUTHOR_FORMAT,
        signal
      });
      if (!res.ok) return res;
      const model = res.model;
      const v = res.value || {};
      const positiveBody = String(v.positiveBody || "").trim();
      if (positiveBody.length < 20) {
        return { ok: false, errorCode: "prompt_author_body_short", model, value: v };
      }
      return {
        ok: true,
        model,
        promptSource: `ollama-${model}`,
        responseHash: res.responseHash,
        value: {
          schemaVersion: "1.0.0",
          visualSlotId: args.visualSlotId,
          shotSize: v.shotSize || args.shotSize || "medium",
          cameraAngle: v.cameraAngle || "eye-level",
          setting: String(v.setting || "Joseon-era Korea").trim(),
          action: String(v.action || positiveBody.slice(0, 120)).trim(),
          moodLighting: String(v.moodLighting || "natural period lighting").trim(),
          positiveBody: positiveBody.slice(0, 700),
          noText: true
        }
      };
    }
  });
}
