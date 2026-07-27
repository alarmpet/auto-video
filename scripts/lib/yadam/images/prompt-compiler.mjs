import { fileURLToPath } from "node:url";
import { hashCanonical } from "../../pipeline/canonical-json.mjs";
import { validateSchema } from "../../pipeline/schema-registry.mjs";
import {
  K_WEBTOON_STYLE_BLOCK_SLIM,
  K_WEBTOON_NEGATIVE_COMPACT,
  K_WEBTOON_NO_TEXT_POSITIVE
} from "./style-lock.mjs";

const REQUEST_SCHEMA_PATH = fileURLToPath(new URL("../../../../schemas/yadam/compiled-image-request.schema.json", import.meta.url));

// Flow: slim style so action/setting keep weight (implementation_plan)
const STYLE = K_WEBTOON_STYLE_BLOCK_SLIM;
const NEGATIVE = K_WEBTOON_NEGATIVE_COMPACT;

/**
 * Deterministic Korean visual phrase → English descriptors (no LLM required).
 * Longer keys first; used before Hangul stripping.
 */
export const KO_VISUAL_GLOSS = Object.freeze([
  ["폐산신당과 북각", "abandoned mountain shrine with ceremonial drum"],
  ["폐산신당", "abandoned mountain shrine"],
  ["빼앗긴 산판", "contested mountain timber yard with logs"],
  ["산 아래 마을", "foothill Joseon village lanes"],
  ["명규의 장부방", "locked clerk room with ledgers and oil lamp"],
  ["관아 마당", "magistrate office courtyard"],
  ["장맛비가", "heavy monsoon rain"],
  ["한복", "traditional Joseon hanbok"],
  ["도포", "yangban durumagi coat"],
  ["갓", "black horsehair gat hat"],
  ["저고리", "jeogori jacket"],
  ["치마", "chima skirt"],
  ["바지", "baji trousers"],
  ["장독", "earthenware crocks"],
  ["마당", "dirt courtyard"],
  ["산판", "mountain timber yard"],
  ["신당", "mountain shrine"],
  ["관아", "government office"],
  ["주막", "roadside tavern"],
  ["장부", "bound ledger book"],
  ["북", "ceremonial drum"],
  ["등잔", "oil lamp"],
  ["처마", "wooden eaves"],
  ["대문", "wooden gate"],
  ["토담", "mud wall"],
  ["기왓장", "tiled roof"]
]);

/**
 * Sanitize for Flow: remove dialogue quotes; map Korean visual nouns to English;
 * strip residual Hangul (prevents on-image text burn-in).
 */
export function sanitizeVisualPromptText(raw, { maxLen = 160, nameGloss = [], jobVisualGloss } = {}) {
  let s = String(raw || "").trim();
  if (!s) return "";
  // Remove CJK quote dialogue blocks
  s = s.replace(/[「『"‘][^」』"’]{0,200}[」』"’]/g, " ");
  s = s.replace(/[「」『』"'""'']/g, " ");

  // Custom character name glosses first (longer keys first)
  if (Array.isArray(nameGloss) && nameGloss.length > 0) {
    for (const [ko, en] of nameGloss) {
      if (ko && en && s.includes(ko)) s = s.split(ko).join(en);
    }
  }

  // Job-specific visual gloss map
  const glossMap = Array.isArray(jobVisualGloss) ? jobVisualGloss : KO_VISUAL_GLOSS;
  for (const [ko, en] of glossMap) {
    if (s.includes(ko)) s = s.split(ko).join(en);
  }
  // Drop remaining Hangul runs (narration/names) — Flow paints them as captions
  s = s.replace(/[\uAC00-\uD7A3]+/g, " ");
  s = s.replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ").replace(/^,\s*|,\s*$/g, "").trim();
  if (s.length > maxLen) s = s.slice(0, maxLen).replace(/[,.\s]+$/, "");
  return s;
}

/** Final positive max length (Flow/UI stability). Style block always preserved. */
export const POSITIVE_MAX_CHARS = 1100;
export const POSITIVE_MIN_CHARS = 40;

/** Multi-word / high-confidence forbid phrases only (P1 — avoid single-token false positives). */
export const FORBIDDEN_POSITIVE_PHRASES = Object.freeze([
  "speech bubbles",
  "gibberish text",
  "photorealistic photo",
  "3d render",
  "3d-render",
  "modern clothing",
  "modern objects",
  "modern signboards",
  "malformed hands",
  "extra fingers",
  "extra faces",
  "sound effects text",
  "floating korean characters",
  "hangul text on clothing",
  "stick figure",
  "readable text",
  "unreadable korean text"
]);

/** Single tokens only flagged when unambiguous garbage for our style. */
const FORBIDDEN_SINGLE_TOKENS = new Set([
  "photorealistic",
  "watermark",
  "monochrome",
  "grayscale",
  "cgi",
  "unrealengine"
]);

export function deriveImageSeed({ jobSeed, assetId }) {
  if (!Number.isSafeInteger(jobSeed) || jobSeed < 0 || typeof assetId !== "string" || !assetId) {
    throw Object.assign(new Error("invalid image seed input"), { code: "image_seed_input_invalid" });
  }
  const hex = hashCanonical({ jobSeed, assetId }).slice(0, 12);
  return Number.parseInt(hex, 16);
}

/**
 * Deduplicate comma-clauses (case-insensitive); preserve first occurrence order.
 * Ensures style block appears at most once at the front when present.
 */
export function dedupePromptClauses(parts) {
  const out = [];
  const seen = new Set();
  for (const raw of parts) {
    const p = String(raw || "").trim();
    if (!p) continue;
    const key = p.toLowerCase().replace(/\s+/g, " ");
    if (seen.has(key)) continue;
    // skip if this clause already fully contained as STYLE and we already added STYLE
    if (seen.has(STYLE.toLowerCase()) && key === STYLE.toLowerCase()) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/**
 * Build positive from parts; strip accidental duplicate style; enforce length.
 * Truncates longest middle narrative clauses first, never drops STYLE if present.
 */
export function assemblePositivePrompt(parts, { maxChars = POSITIVE_MAX_CHARS } = {}) {
  let clauses = dedupePromptClauses(parts);
  // Force single leading style
  const styleKey = STYLE.toLowerCase();
  const hasStyle = clauses.some(c => c.toLowerCase() === styleKey);
  if (hasStyle) {
    clauses = [STYLE, ...clauses.filter(c => c.toLowerCase() !== styleKey)];
  }
  let positive = clauses.join(", ");
  if (positive.length <= maxChars) return positive;

  // Drop from the middle of non-style clauses until under budget
  const body = hasStyle ? clauses.slice(1) : clauses.slice();
  const isProtected = c => {
    const s = String(c || "");
    // Keep cast labels + diversity clauses (drop redundant wardrobe first)
    if (/^Image\s*\d+\s+is\b/i.test(s)) return true;
    if (/^setting:\s*/i.test(s) || /^action:\s*/i.test(s) || /^framing note:\s*/i.test(s)) return true;
    if (/^shot\s+/i.test(s) || /^camera\s+/i.test(s) || /^focal subject\s+/i.test(s)) return true;
    if (/^two-shot|^three-shot|^solo\b/i.test(s)) return true;
    return false;
  };
  while (body.length > 1) {
    // remove longest body clause (never drop Image N labels / shot diversity)
    let longest = -1;
    for (let i = 0; i < body.length; i++) {
      if (isProtected(body[i])) continue;
      if (longest < 0 || body[i].length > body[longest].length) longest = i;
    }
    if (longest < 0) break;
    body.splice(longest, 1);
    positive = (hasStyle ? [STYLE, ...body] : body).join(", ");
    if (positive.length <= maxChars) return positive;
  }
  // hard cut with ellipsis on last body
  if (hasStyle) {
    const budget = maxChars - STYLE.length - 6;
    const tail = (body[0] || "scene").slice(0, Math.max(20, budget));
    return `${STYLE}, ${tail}…`;
  }
  return positive.slice(0, maxChars - 1) + "…";
}

/**
 * Phrase-level clash: forbidden multi-word phrases + high-confidence single tokens.
 * @returns {string[]} clash hits
 */
export function findPromptClauseConflicts(positivePrompt) {
  const lower = String(positivePrompt || "").toLowerCase();
  const hits = [];
  for (const phrase of FORBIDDEN_POSITIVE_PHRASES) {
    if (lower.includes(phrase)) hits.push(phrase);
  }
  const tokens = lower.split(/[,\s\.\-;:]+/).map(t => t.trim()).filter(Boolean);
  for (const t of tokens) {
    if (FORBIDDEN_SINGLE_TOKENS.has(t) && !hits.includes(t)) hits.push(t);
  }
  // style block self-contains nothing from FORBIDDEN
  return hits;
}

export function assertPositiveLength(positive, { maxChars = POSITIVE_MAX_CHARS, minChars = POSITIVE_MIN_CHARS } = {}) {
  const n = String(positive || "").length;
  if (n < minChars) {
    throw Object.assign(new Error(`positive prompt too short (${n} < ${minChars})`), {
      code: "prompt_length_invalid"
    });
  }
  if (n > maxChars) {
    throw Object.assign(new Error(`positive prompt too long (${n} > ${maxChars})`), {
      code: "prompt_length_invalid"
    });
  }
  const styleCount = String(positive).split(STYLE).length - 1;
  if (styleCount > 1) {
    throw Object.assign(new Error(`style block appears ${styleCount} times`), {
      code: "prompt_style_duplicate"
    });
  }
}

function compositionFor(input) {
  const thumbnailRect = input.purpose === "thumbnail-background" ? input.thumbnail?.textRect : null;
  const focal = input.character ? (thumbnailRect ? (thumbnailRect[0] + thumbnailRect[2] / 2 <= 0.5 ? "right" : "left") : "center") : "background";
  const castLen = Array.isArray(input.castOnFrame) ? input.castOnFrame.length : 0;
  const headcount = Math.min(
    3,
    Math.max(0, Number(input.scene?.focalHeadcount) || castLen || (input.character ? 1 : 0))
  );
  const framing =
    input.framing ||
    input.scene?.framing ||
    (headcount >= 3 ? "three-shot" : headcount === 2 ? "two-shot" : headcount === 1 ? "solo" : null);
  return {
    shotSize: input.scene?.shotSize ?? (input.character ? "medium" : "establishing"),
    cameraAngle: input.scene?.cameraAngle ?? "eye-level",
    focalPosition: input.scene?.focalPosition ?? focal,
    focalHeadcount: headcount,
    gaze: input.scene?.gaze ?? "away",
    framing,
    compositionHint: input.scene?.compositionHint || null,
    reservedTextRect: thumbnailRect ?? null
  };
}

export function compileImageRequest(input) {
  // Multi-character on-frame is expressed via castOnFrame (max 3).
  // Legacy activeCharacters.focal multi-check removed — was never populated by bind.

  // Thumbnail textRect coordinate checking
  if (input.purpose === "thumbnail-background" && input.thumbnail?.textRect) {
    const [x, y, w, h] = input.thumbnail.textRect;
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.0001 || y + h > 1.0001) {
      throw Object.assign(new Error("Thumbnail rect out of bounds"), { code: "thumbnail_rect_invalid" });
    }
  }

  // Reference availability and mode validation
  if (input.character && input.purpose !== "reference" && !input.reference) {
    throw Object.assign(new Error("focal character requires reference"), { code: "reference_missing" });
  }
  // Production accepts provisional|approved (late-bind identity sheets are provisional until human approve)
  if (input.mode === "production" && input.character && input.purpose !== "reference") {
    const st = input.reference?.status;
    if (st !== "approved" && st !== "provisional") {
      throw Object.assign(new Error("production requires provisional or approved reference"), {
        code: "reference_not_approved"
      });
    }
  }

  // Identity coherence validation
  const refStatus = input.reference?.status ?? "none";
  if (refStatus === "none") {
    if (input.reference?.path !== undefined && input.reference?.path !== null) {
      throw Object.assign(new Error("Identity coherence check failed"), { code: "reference_identity_invalid" });
    }
    if (input.reference?.sha256 !== undefined && input.reference?.sha256 !== null) {
      throw Object.assign(new Error("Identity coherence check failed"), { code: "reference_identity_invalid" });
    }
    if (input.character && input.purpose !== "reference") {
      throw Object.assign(new Error("status none only allowed for reference purpose"), { code: "reference_identity_invalid" });
    }
  } else {
    if (!input.reference?.path || !input.reference?.sha256) {
      throw Object.assign(new Error("provisional/approved reference requires path and sha256"), { code: "reference_identity_invalid" });
    }
  }

  // Render tuples validation
  if (input.render.cfg !== 6 || input.render.sampler !== "dpmpp_2m" || input.render.scheduler !== "karras") {
    throw Object.assign(new Error("Invalid render parameters"), { code: "render_parameters_invalid" });
  }
  if (input.purpose === "reference") {
    if (input.render.width !== 768 || input.render.height !== 1024 || input.render.steps !== 28) {
      throw Object.assign(new Error("Invalid render parameters for reference"), { code: "render_parameters_invalid" });
    }
  } else if (input.purpose === "thumbnail-background") {
    if (input.render.width !== 1280 || input.render.height !== 720 || input.render.steps !== 24) {
      throw Object.assign(new Error("Invalid render parameters for thumbnail"), { code: "render_parameters_invalid" });
    }
  } else {
    // scene or intro
    if (input.render.width !== 1024 || input.render.height !== 576 || input.render.steps !== 24) {
      throw Object.assign(new Error("Invalid render parameters for scene/intro"), { code: "render_parameters_invalid" });
    }
  }

  // Reference purpose specific checks
  if (input.purpose === "reference") {
    if (input.visualSlot.primarySceneId !== null || input.visualSlot.sourceSceneIds.length > 0) {
      throw Object.assign(new Error("Reference purpose cannot have source scenes"), { code: "reference_source_invalid" });
    }
    if (input.sourceScenes.length > 0) {
      throw Object.assign(new Error("Reference purpose cannot have source scenes"), { code: "reference_source_invalid" });
    }
  } else {
    // Non-reference validation
    const sourceSceneIds = [...input.visualSlot.sourceSceneIds].sort();
    if (new Set(sourceSceneIds).size !== sourceSceneIds.length) {
      throw Object.assign(new Error("duplicate source scene"), { code: "source_scene_duplicate" });
    }
    if ((input.visualSlot.primarySceneId ?? null) !== null && !sourceSceneIds.includes(input.visualSlot.primarySceneId)) {
      throw Object.assign(new Error("primary scene is outside source projection"), { code: "primary_scene_invalid" });
    }
    const sourceById = new Map(input.sourceScenes.map(scene => [scene.sceneId, scene]));
    if (sourceById.size !== input.sourceScenes.length) {
      throw Object.assign(new Error("duplicate source-scene projection row"), { code: "source_scene_duplicate" });
    }
    const sourceScenes = sourceSceneIds.map(sceneId => {
      const scene = sourceById.get(sceneId);
      if (!scene || !/^[0-9a-f]{64}$/.test(scene.sourceHash)) {
        throw Object.assign(new Error(`source scene/hash missing: ${sceneId}`), { code: "source_scene_hash_missing" });
      }
      return { sceneId, sourceHash: scene.sourceHash };
    });
    if (sourceById.size !== sourceScenes.length) {
      throw Object.assign(new Error("orphan source scene projection"), { code: "source_scene_orphan" });
    }
  }

  // Setup identity DTO
  const identity = input.character ? {
    characterId: input.character.characterId,
    variantId: input.character.variantId || "default",
    referenceStatus: input.reference?.status ?? "none",
    referencePath: input.reference?.path ?? null,
    referenceSha256: input.reference?.sha256 ?? null,
    appearanceAnchors: input.character.appearanceAnchors,
    wardrobeAnchors: input.character.wardrobeAnchors
  } : null;

  const composition = compositionFor(input);
  // Image-N labels: NEVER use Hangul display names — Flow paints them as on-image text.
  // Use role + wardrobe English only; identity is carried by uploaded ref Image N order.
  const castLabelParts = (Array.isArray(input.castOnFrame) ? input.castOnFrame : []).map((c, i) => {
    const role = c.role || (i === 0 ? "primary" : "supporting");
    // Short wardrobe only — leave room for shot diversity action/setting
    const wardrobe = sanitizeVisualPromptText((c.wardrobeAnchors || [])[0] || "", { maxLen: 48 });
    return wardrobe
      ? `Image ${i + 1} is ${role} ref photo ${i + 1} in ${wardrobe}`
      : `Image ${i + 1} is ${role} ref photo ${i + 1}`;
  });
  const multiNote =
    composition.focalHeadcount >= 2
      ? `${composition.framing || "multi-shot"}, ${composition.focalHeadcount} characters visible on frame, no extra crowd`
      : "";
  // Prefer short visual action over huge narrative dump when multi-cast.
  // NEVER pass Hangul dialogue/narration — Flow paints it as on-image text.
  // Prefer English diversity action/location from binding (already English).
  const rawAction = input.scene?.action || "";
  const actionBit =
    sanitizeVisualPromptText(rawAction, { maxLen: 140 }) ||
    (composition.focalHeadcount >= 2
      ? "characters interact with distinct poses"
      : "character in a clear narrative pose");
  const locationBit =
    sanitizeVisualPromptText(input.scene?.location ?? "Joseon-era Korea", { maxLen: 100 }) ||
    "Joseon-era Korea setting";
  const compositionHintBit = sanitizeVisualPromptText(composition.compositionHint || "", {
    maxLen: 120
  });
  // Diversity first (protected from truncation). Wardrobe already on Image-N lines — skip dump for multi.
  let positivePrompt = assemblePositivePrompt([
    STYLE,
    ...castLabelParts,
    multiNote,
    // Prefix tags so assemblePositivePrompt can protect them when length-trimming
    locationBit ? `setting: ${locationBit}` : "",
    actionBit ? `action: ${actionBit}` : "",
    compositionHintBit ? `framing note: ${compositionHintBit}` : "",
    // Solo only: optional appearance (multi uses cast Image-N wardrobe)
    ...(composition.focalHeadcount >= 2
      ? []
      : [
          ...(input.character?.appearanceAnchors ?? [])
            .map(a => sanitizeVisualPromptText(a, { maxLen: 80 }))
            .filter(Boolean),
          ...(input.character?.wardrobeAnchors ?? [])
            .map(w => sanitizeVisualPromptText(w, { maxLen: 100 }))
            .filter(Boolean)
        ]),
    // Props already English gloss from bind (Hangul stripped if any)
    ...(Array.isArray(input.scene?.props)
      ? input.scene.props
          .map(p => sanitizeVisualPromptText(typeof p === "string" ? p : p?.name || "", { maxLen: 60 }))
          .filter(Boolean)
          .map(p => `prop: ${p}`)
      : []),
    `shot ${composition.shotSize}`,
    `camera ${composition.cameraAngle}`,
    `focal subject ${composition.focalPosition}`,
    K_WEBTOON_NO_TEXT_POSITIVE,
    "do not write any character names on the image",
    composition.reservedTextRect && input.purpose === "thumbnail"
      ? `clean negative space reserved for title at normalized rectangle ${composition.reservedTextRect.join(",")}`
      : ""
  ]);
  // Final safety: strip any remaining Hangul syllables from Flow positive prompt
  positivePrompt = positivePrompt.replace(/[\uAC00-\uD7A3]+/g, " ").replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ").trim();

  const clash = findPromptClauseConflicts(positivePrompt);
  if (clash.length) {
    throw Object.assign(new Error(`Style clause conflict: ${clash.join(", ")}`), {
      code: "prompt_clause_conflict"
    });
  }
  assertPositiveLength(positivePrompt);

  const conditioning = input.character && input.reference ? {
    method: "sdxl-ipadapter-plus-face",
    preset: "PLUS FACE (portraits)",
    weightType: "standard",
    referenceSha256: input.reference.sha256,
    weight: 0.8,
    start: 0,
    end: 0.85
  } : {
    method: "none",
    preset: null,
    weightType: null,
    referenceSha256: null,
    weight: 0,
    start: 0,
    end: 0
  };

  if (conditioning.method === "sdxl-ipadapter-plus-face" && conditioning.start >= conditioning.end) {
    throw Object.assign(new Error("Conditioning start must be less than end"), { code: "conditioning_time_invalid" });
  }

  const request = {
    schemaVersion: "1.0.0",
    jobId: input.jobId,
    assetId: input.assetId,
    mode: input.mode,
    visualSlotId: input.visualSlot.visualSlotId,
    sourceSceneIds: input.purpose === "reference" ? [] : [...input.visualSlot.sourceSceneIds].sort(),
    primarySceneId: input.purpose === "reference" ? null : (input.visualSlot.primarySceneId ?? null),
    sourceScenes: input.purpose === "reference" ? [] : input.visualSlot.sourceSceneIds.map(sceneId => {
      const row = input.sourceScenes.find(s => s.sceneId === sceneId);
      return { sceneId, sourceHash: row.sourceHash };
    }),
    purpose: input.purpose,
    identity,
    castOnFrame: Array.isArray(input.castOnFrame) ? input.castOnFrame.slice(0, 3) : [],
    castConfidence: input.castConfidence ?? null,
    story: {
      subject: input.scene?.visualDescription ?? `portrait of ${input.character?.characterId || "scene"}`,
      action: input.scene?.action ?? "standing neutral pose",
      emotion: input.scene?.emotion ?? "neutral expression",
      location: input.scene?.location ?? "neutral Joseon backdrop",
      era: "Joseon-era Korea",
      wardrobe: input.character?.wardrobeAnchors ?? [],
      props: input.scene?.props ?? []
    },
    composition,
    positivePrompt,
    negativePrompt: NEGATIVE,
    conditioning,
    render: {
      ...input.render,
      seed: deriveImageSeed({ jobSeed: input.jobSeed, assetId: input.assetId })
    },
    provenance: {
      compilerVersion: input.stack.compilerVersion,
      schemaVersion: "1.0.0",
      styleVersion: input.stack.styleVersion ?? "1.0.0",
      workflowHash: input.stack.workflowHash,
      checkpointHash: input.stack.checkpointHash,
      clipVisionHash: input.stack.clipVisionHash,
      ipAdapterHash: input.stack.ipAdapterHash,
      loraHash: null
    },
    idempotencyKey: ""
  };

  const requestProjection = structuredClone(request);
  delete requestProjection.idempotencyKey;
  delete requestProjection.jobId;
  delete requestProjection.assetId;
  delete requestProjection.mode;
  if (requestProjection.identity) {
    delete requestProjection.identity.referenceStatus;
    delete requestProjection.identity.referencePath;
  }
  request.idempotencyKey = hashCanonical({
    provider: "comfyui",
    adapterVersion: "1.0.0",
    request: requestProjection
  });

  validateSchema(REQUEST_SCHEMA_PATH, request);
  return request;
}
