/**
 * Chapter-context image planning for the sleep-classics profile.
 *
 * Assembly used to loop a single ambient still for the whole runtime. This plans one
 * image per stretch of narration, anchored to the audio timeline so the assembler can
 * switch on exact timestamps, and turns each stretch into an English image prompt using
 * the LOCAL Ollama model — no external tokens are spent.
 *
 * Two rules keep this cheap and safe:
 *  - `static-ambient` means backgrounds only. No people, so none of the character
 *    reference-sheet and identity-QA machinery the creative profiles need applies here.
 *  - Planning is deterministic: the same timeline always yields the same slots, and the
 *    prompt writer runs at temperature 0 with a per-slot cache.
 *
 * See research.md §7.5 (static-ambient QA) and §7.10 (audio pipeline contract).
 */

import { join, isAbsolute } from "node:path";
import { createHash } from "node:crypto";

/** How long one image is held on screen. Low-stimulus pacing for sleep viewing. */
export const DEFAULT_IMAGE_HOLD_SECONDS = 150;

/**
 * Shared, deterministic tail appended to every generated prompt.
 *
 * It carries the sleep-appropriate LOOK (soft, muted, low contrast) but deliberately no
 * time of day. An earlier version ended with "calm nighttime mood", and combined with the
 * sleep framing in the system prompt it turned a book that circles the globe into 52
 * variations of a dimly lit Victorian study — night appeared in 52 prompts out of 52.
 * Time of day, season and weather must follow the chapter, not the channel.
 */
export const AMBIENT_STYLE_SUFFIX = "cinematic, soft focus, muted low-contrast palette, gentle grain, no people, no text, 16:9";

/** Words that would put a person or lettering in frame; stripped before the prompt ships. */
const PEOPLE_TERMS = /\b(a |an |the )?(man|woman|men|women|boy|girl|child|children|person|people|crowd|figure|figures|portrait|face|faces|hands?|silhouettes?)\b/gi;
/** Face-level detail stays forbidden even when distant silhouettes are allowed. */
const FACE_TERMS = /\b(face|faces|facial|portrait|close-?up|headshot|eyes|expression)\b/i;
const CHATTER_PREFIX = /^(here('s| is)( the)?( image)?( prompt)?|image prompt|prompt|sure[,!]?|certainly[,!]?)\s*[:\-]?\s*/i;
const CHATTER_SUFFIX = /\n\s*(hope this helps|let me know|i hope)[\s\S]*$/i;

const MIN_PROMPT_CHARS = 12;
const MAX_PROMPT_CHARS = 600;

/**
 * Splits the audio timeline into image slots.
 *
 * A slot never spans two chapters, slots tile their chapter contiguously (so the
 * assembler is never left with an uncovered stretch), and each carries the excerpt of
 * narration that plays while it is on screen.
 */
export function planChapterImageSlots({
  timeline,
  imageHoldSeconds = DEFAULT_IMAGE_HOLD_SECONDS,
  maxExcerptChars = 600
}) {
  if (!Array.isArray(timeline) || timeline.length === 0) return [];

  // Group consecutive scenes by chapter, preserving timeline order.
  const chapters = [];
  for (const item of timeline) {
    const chunkId = item.chunkId || item.segmentId || "chunk";
    const last = chapters[chapters.length - 1];
    if (last && last.chunkId === chunkId) last.scenes.push(item);
    else chapters.push({ chunkId, scenes: [item] });
  }

  const holdMs = Math.max(1000, imageHoldSeconds * 1000);
  const slots = [];

  for (const chapter of chapters) {
    const startMs = chapter.scenes[0].startMs || 0;
    const endMs = chapter.scenes[chapter.scenes.length - 1].endMs || startMs;
    const spanMs = Math.max(1, endMs - startMs);
    const count = Math.max(1, Math.ceil(spanMs / holdMs));
    const sliceMs = spanMs / count;

    for (let i = 0; i < count; i++) {
      const slotStart = Math.round(startMs + i * sliceMs);
      const slotEnd = i === count - 1 ? endMs : Math.round(startMs + (i + 1) * sliceMs);

      // Everything audible during this slot, in order, capped for the local model.
      const excerpt = chapter.scenes
        .filter(s => (s.endMs || 0) > slotStart && (s.startMs || 0) < slotEnd)
        .map(s => String(s.text || "").trim())
        .filter(Boolean)
        .join(" ")
        .slice(0, maxExcerptChars);

      slots.push({
        slotId: `img-${String(slots.length + 1).padStart(4, "0")}`,
        chunkId: chapter.chunkId,
        indexInChapter: i,
        startMs: slotStart,
        endMs: slotEnd,
        durationMs: slotEnd - slotStart,
        excerpt
      });
    }
  }

  return slots;
}

/**
 * The request handed to the local model for one slot.
 *
 * It is told to describe the *air* of the scene — setting, time of day, weather, props —
 * and explicitly not to narrate the plot or place anyone in frame.
 */
export function buildLocalPromptRequest({
  excerpt,
  model = "gemma4:12b",
  chapterTitle = null,
  bookTitle = null,
  previousPrompt = null,
  silhouetteHints = []
}) {
  const system = [
    "You write image prompts for the background visuals of an audiobook.",
    "Read the excerpt and name the SPECIFIC PLACE it happens in: the geography, the building or vehicle, the landscape, the weather, the season and the time of day.",
    "Be concrete and varied. A harbour, a desert, a jungle, a moving train, a ship's deck, a mountain pass and a city street are all different pictures — do not fall back on a generic interior.",
    "Take the time of day from the text. Do not make everything night.",
    silhouetteHints.length > 0
      ? "The PLACE is the subject; any figure is a tiny background element, never the subject. Figures must be far away, seen from behind, and occupy only a small corner of the frame — never centred, never near the camera, never a visible face."
      : "Absolute rules: no people, no faces, no text, no lettering, no logos, no brand names.",
    "Do not summarise the plot. Describe the place itself as a still photograph would.",
    "Answer with ONE English phrase of 10-30 words. No preamble, no quotes, no explanation."
  ].join(" ");

  // Dialogue-heavy excerpts carry almost no scenery, so without the chapter heading the
  // model has nothing to place the scene with and defaults to a study with a lamp.
  const context = [
    bookTitle ? `Work: ${bookTitle}` : null,
    chapterTitle ? `Chapter: ${chapterTitle}` : null
  ].filter(Boolean).join("\n");

  // Naming the exact outline keeps a recurring character recognisable from one image to
  // the next; a silhouette carries nothing else to recognise them by.
  //
  // Scale is stated BEFORE the outline. In the first live batch the detailed outline read
  // as the subject — a caped-greatcoat figure filled the centre of frame — while "small in
  // frame" sat unnoticed at the end of the style tail.
  const figures = silhouetteHints.length > 0
    ? `\n\nTiny distant background figures, far from the camera and seen from behind, occupying only a small corner of the frame. Describe each with EXACTLY these words:\n${silhouetteHints.map(h => `- ${h.outline}`).join("\n")}`
    : "";

  const avoid = previousPrompt
    ? `\n\nThe previous image was: ${previousPrompt}\nThis one must be a visibly different place — vary the setting, the time of day or the landscape.`
    : "";

  return {
    model,
    system,
    prompt: `${context ? context + "\n\n" : ""}Korean excerpt:\n${String(excerpt || "").trim()}${figures}${avoid}\n\nEnglish image prompt:`,
    // Deterministic: identical inputs must always produce identical prompts.
    options: { temperature: 0, seed: 42, num_predict: 120 }
  };
}

/**
 * Cleans one raw model response into a shippable prompt, or returns null if it cannot be
 * salvaged. Local model output is never trusted as-is.
 */
export function sanitizeImagePrompt(raw, { allowSilhouettes = false } = {}) {
  let text = String(raw ?? "").trim();
  if (!text) return null;

  text = text.replace(CHATTER_SUFFIX, "");
  text = text.split(/\n/).map(l => l.trim()).filter(Boolean)[0] || "";
  text = text.replace(CHATTER_PREFIX, "");
  text = text.replace(/["“”'`]/g, "");

  // The style tail is appended below; drop any copy the model echoed back (either variant).
  const suffix = buildStyleSuffix({ allowSilhouettes });
  text = text.replace(suffix, "").replace(AMBIENT_STYLE_SUFFIX, "");

  if (allowSilhouettes) {
    // Figures are welcome; faces are not. Drop the whole clause rather than the noun, so
    // "a close-up portrait of a man's face" does not decay into "a close-up of a".
    text = text
      .split(",")
      .filter(clause => !FACE_TERMS.test(clause))
      .join(",");
  } else {
    // Backgrounds only — strip anyone the model slipped in rather than sending it to Flow.
    text = text.replace(PEOPLE_TERMS, "");
  }

  text = text.replace(/\s+/g, " ").replace(/\s*,\s*,+/g, ",").replace(/^[\s,.-]+|[\s,.-]+$/g, "");
  // Removing a subject can leave the sentence starting on a dangling connective.
  text = text.replace(/^(and|or|with|of|by|between)\s+/i, "").trim();
  if (text.length < MIN_PROMPT_CHARS) return null;

  const budget = MAX_PROMPT_CHARS - suffix.length - 2;
  if (text.length > budget) {
    text = text.slice(0, budget).replace(/[\s,]+\S*$/, "");
  }

  return `${text}, ${suffix}`;
}

/** Minimum acceptable render size for a 16:9 background still. */
export const MIN_IMAGE_WIDTH = 1280;
export const MIN_IMAGE_HEIGHT = 720;
const ALLOWED_IMAGE_FORMATS = ["png", "jpg", "jpeg", "webp"];

/**
 * The `static-ambient` visual gate.
 *
 * research.md §7.5 is explicit that a profile which generates no character images still
 * does NOT get a free visual-qa pass. This runs the substitute checklist for real: every
 * planned slot has a file, every file is a large enough image in an allowed format, and
 * the slots between them cover the whole runtime so the video is never left with an
 * uncovered stretch. Any failure fails IMAGES.
 *
 * `probe` is injected so the checks stay pure and testable; the runner passes a real
 * ffprobe-backed implementation.
 */
export function runStaticAmbientChecklist({ slots, timelineEndMs, probe, coverageToleranceMs = 1000 }) {
  const failures = [];
  const list = Array.isArray(slots) ? slots : [];

  if (list.length === 0) {
    failures.push({ check: "slots_present", detail: "이미지 슬롯이 하나도 계획되지 않았습니다." });
  }

  for (const slot of list) {
    if (!slot.imagePath) {
      failures.push({ check: "file_exists", slotId: slot.slotId, detail: "이미지 파일 없음" });
      continue;
    }
    const info = probe(slot.imagePath);
    if (!info) {
      failures.push({ check: "file_exists", slotId: slot.slotId, detail: `읽을 수 없음: ${slot.imagePath}` });
      continue;
    }
    if (!ALLOWED_IMAGE_FORMATS.includes(String(info.format || "").toLowerCase())) {
      failures.push({ check: "format", slotId: slot.slotId, detail: `허용되지 않는 포맷: ${info.format}` });
    }
    if ((info.width || 0) < MIN_IMAGE_WIDTH || (info.height || 0) < MIN_IMAGE_HEIGHT) {
      failures.push({
        check: "min_resolution",
        slotId: slot.slotId,
        detail: `${info.width}x${info.height} < ${MIN_IMAGE_WIDTH}x${MIN_IMAGE_HEIGHT}`
      });
    }
  }

  // Coverage: slots must run from 0 to the end of the narration without holes.
  if (list.length > 0) {
    const ordered = [...list].sort((a, b) => a.startMs - b.startMs);
    if (ordered[0].startMs > coverageToleranceMs) {
      failures.push({ check: "timeline_coverage", detail: `영상 시작 ${ordered[0].startMs}ms 까지 이미지 없음` });
    }
    for (let i = 1; i < ordered.length; i++) {
      const hole = ordered[i].startMs - ordered[i - 1].endMs;
      if (hole > coverageToleranceMs) {
        failures.push({
          check: "timeline_coverage",
          slotId: ordered[i].slotId,
          detail: `${ordered[i - 1].endMs}ms~${ordered[i].startMs}ms 구간 이미지 없음`
        });
      }
    }
    const tail = (timelineEndMs || 0) - ordered[ordered.length - 1].endMs;
    if (tail > coverageToleranceMs) {
      failures.push({ check: "timeline_coverage", detail: `마지막 ${tail}ms 구간 이미지 없음` });
    }
  }

  const allChecks = ["slots_present", "file_exists", "format", "min_resolution", "timeline_coverage"];
  const failedChecks = new Set(failures.map(f => f.check));
  return {
    gateType: "static-ambient-checklist",
    ok: failures.length === 0,
    slotCount: list.length,
    timelineEndMs: timelineEndMs || 0,
    passedChecks: allChecks.filter(c => !failedChecks.has(c)),
    failedChecks: allChecks.filter(c => failedChecks.has(c)),
    skippedChecks: [],
    failures
  };
}

/**
 * How long the runner is willing to block on an account cooldown before giving up on an
 * image. Six accounts paced at 60s each put every slot ~3 minutes out once they have all
 * been hit in quick succession, so a short cap makes the whole book fail at once — the
 * first live run lost 49 of 52 images to a 150s cap.
 */
export const DEFAULT_MAX_FLOW_WAIT_MS = 12 * 60_000;

/**
 * What to do when a Flow generation attempt fails.
 *
 * Flow paces submissions per account slot (`minSubmitGapMs`), and the pacer raises
 * FLOW_RATE_LIMITED carrying the moment that slot frees up. Treating that as a terminal
 * failure — as the first live run did — throws the image away and burns through the whole
 * book in minutes: 3 of 52 images survived. Another account is tried first; only once
 * every slot is exhausted does it wait, and only for a cooldown short enough to be worth
 * blocking on.
 */
export function planFlowRetry({
  error,
  releaseTimesMs = [],
  triedSlotIds = [],
  slotCount = 1,
  nowMs = Date.now(),
  maxWaitMs = DEFAULT_MAX_FLOW_WAIT_MS
}) {
  const exhausted = triedSlotIds.length >= slotCount;
  if (!exhausted) return { action: "other-slot" };

  const isRateLimit = error?.code === "FLOW_RATE_LIMITED" || error?.failureCode === "FLOW_RATE_LIMITED";
  if (!isRateLimit) return { action: "give-up" };

  // Each slot reports its own release time; wait for whichever frees up first rather than
  // for the last one that happened to be tried.
  const candidates = [...releaseTimesMs, error?.nextAllowedAtMs]
    .map(Number)
    .filter(Number.isFinite);
  if (candidates.length === 0) return { action: "give-up" };

  const waitMs = Math.max(0, Math.min(...candidates) - nowMs);
  if (waitMs > maxWaitMs) return { action: "give-up", waitMs };
  return { action: "wait", waitMs };
}

/**
 * The Flow provider reports `outputPath` relative to the job directory. Storing it as-is
 * made every `existsSync` check fail from the process cwd, so images that had genuinely
 * been generated were reported missing by the static-ambient gate and skipped by assembly.
 */
export function resolveGeneratedImagePath(jobDir, outputPath) {
  const p = String(outputPath || "");
  if (!p) return null;
  if (isAbsolute(p) || /^[a-zA-Z]:[\/]/.test(p)) return p;
  return join(jobDir, p);
}

/**
 * Whether a slot may keep the image a previous run generated.
 *
 * An image belongs to the prompt it was rendered from. When prompts were regenerated
 * after the diversity fix, the runner kept every existing imagePath — so a slot whose
 * prompt now described the Suez Canal at midday would still have shipped a picture of a
 * dimly lit Victorian study. The image survives only if the prompt is byte-identical.
 */
export function planImageReuse({ slot, prior }) {
  const keepImage = Boolean(
    prior?.imagePath &&
    prior.prompt &&
    slot?.prompt &&
    prior.prompt === slot.prompt
  );
  return { keepImage, imagePath: keepImage ? prior.imagePath : null };
}

// ---------------------------------------------------------------- silhouettes

/**
 * Outline vocabulary for background figures.
 *
 * A silhouette shows height, garment length, headwear and what is carried — nothing else.
 * So "character consistency" here means keeping those four constant, which plain text can
 * do. This is the same idea as differentiation-allocator's disjoint axis pools, but
 * period-neutral: that module's wardrobe is hanbok-specific for the creative profiles.
 */
const SILHOUETTE_BUILDS = ["a tall", "a short, stocky", "a lean", "a broad-shouldered", "a slight", "an upright"];
const SILHOUETTE_GARMENTS = {
  male: [
    "in a long dark frock coat",
    "in a short belted jacket",
    "in a hooded travelling cloak",
    "in a long loose overcoat",
    "in a fitted uniform coat",
    "in a caped greatcoat"
  ],
  female: [
    "in a long full skirt and fitted bodice",
    "in a draped shawl over a long dress",
    "in a hooded cloak over a long skirt",
    "in a long belted coat-dress",
    "in a wrapped sari",
    "in a travelling cape over a long gown"
  ]
};
const SILHOUETTE_HEADWEAR = {
  male: ["and a top hat", "and a round cap", "and a wide-brimmed hat", "and a wrapped headcloth", "bare-headed", "and a peaked cap"],
  female: ["and a bonnet", "and a wide-brimmed sun hat", "with a veil over the hair", "bare-headed", "and a headscarf", "with hair pinned up"]
};
const SILHOUETTE_CARRY = ["carrying a walking cane", "carrying a carpet bag", "carrying a lantern", "with a satchel over one shoulder", "empty-handed", "carrying a rolled bundle"];

function stableIndex(seed, length) {
  const h = createHash("sha256").update(String(seed), "utf8").digest();
  return h.readUInt32BE(0) % length;
}

/**
 * Assigns each character one fixed outline, derived from its own id so the result is
 * stable no matter who else is in the cast — adding a character later must not reshuffle
 * everyone else's silhouette.
 */
export function assignSilhouetteProfiles({ characters = [] }) {
  const profiles = {};
  const used = new Set();

  for (const c of characters) {
    const id = c?.characterId;
    if (!id || id === "narrator" || id === "unknown") continue;
    // Period silhouettes read very differently by gender; a frock coat on a woman or a
    // shawl on a Victorian gentleman is the kind of detail an outline actually shows.
    const gender = String(c?.gender || "male").toLowerCase() === "female" ? "female" : "male";

    // Walk deterministically from the id's own slot until an unused combination is found,
    // so two characters can never end up with the same outline.
    for (let attempt = 0; attempt < 64; attempt++) {
      const seed = `${id}#${attempt}`;
      const garments = SILHOUETTE_GARMENTS[gender];
      const headwear = SILHOUETTE_HEADWEAR[gender];
      const outline = [
        SILHOUETTE_BUILDS[stableIndex(`${seed}:build`, SILHOUETTE_BUILDS.length)],
        "figure",
        garments[stableIndex(`${seed}:garment`, garments.length)],
        headwear[stableIndex(`${seed}:head`, headwear.length)],
        SILHOUETTE_CARRY[stableIndex(`${seed}:carry`, SILHOUETTE_CARRY.length)]
      ].join(" ");
      if (!used.has(outline)) {
        used.add(outline);
        profiles[id] = outline;
        break;
      }
    }
  }

  return profiles;
}

/**
 * The style tail. With silhouettes off it forbids people outright; with them on it allows
 * only distant, back-facing figures and still forbids faces — a sleep format cannot afford
 * a large, detailed person holding the viewer's attention.
 */
export function buildStyleSuffix({ allowSilhouettes = false } = {}) {
  const base = "cinematic, soft focus, muted low-contrast palette, gentle grain";
  return allowSilhouettes
    ? `${base}, any figures tiny and far away in the background seen from behind, never centred, no faces, no text, 16:9`
    : `${base}, no people, no text, 16:9`;
}

/** Which characters speak during a slot's window. Narration-only slots return []. */
export function charactersInSlot({ timeline, startMs, endMs }) {
  const seen = [];
  for (const item of Array.isArray(timeline) ? timeline : []) {
    if ((item.endMs || 0) <= startMs || (item.startMs || 0) >= endMs) continue;
    const id = item.speaker;
    if (!id || id === "narrator" || id === "unknown") continue;
    if (!seen.includes(id)) seen.push(id);
  }
  return seen;
}

/**
 * Re-injects outlines the model left out.
 *
 * The scene stays the subject — anchors are appended, never prepended — so a slot with
 * characters is still a picture of a place that happens to have figures in it.
 */
export function enforceSilhouetteAnchors(prompt, outlines = []) {
  let text = String(prompt || "");
  if (outlines.length === 0) return text;

  const missing = outlines.filter(o => o && !text.toLowerCase().includes(o.toLowerCase()));
  if (missing.length > 0) {
    text = `${text.replace(/[\s,]+$/, "")}, and far in the background, tiny and seen from behind, ${missing.join(", and ")}`;
  }

  // Presence is not enough. When the model wrote the outline itself it usually wrote it as
  // the subject, with no scale at all — and those are exactly the prompts that render a
  // figure filling the frame. Guarantee the constraint either way.
  if (!/\b(tiny|small|distant|far away|far in the background|in the distance)\b/i.test(text)) {
    text = `${text.replace(/[\s,]+$/, "")}, the figures tiny and far away in the background, seen from behind`;
  }

  return text;
}

/**
 * Identifies the prompt-writing recipe: the system prompt, the figure clause and the style
 * tail. Bump it whenever any of that wording changes, or cached prompts are reused verbatim
 * and the change silently does nothing — which is what happened when the figure-scale
 * wording was tightened and all 45 prompts came back "reused".
 */
export const PROMPT_RECIPE_VERSION = "2026-07-27.figure-scale-guaranteed";

/** Everything that determines a slot's prompt, hashed into one cache key. */
export function buildPromptCacheKey({
  excerpt,
  chapterTitle = null,
  bookTitle = null,
  outlines = [],
  recipeVersion = PROMPT_RECIPE_VERSION
}) {
  return createHash("sha256")
    .update(JSON.stringify([String(excerpt ?? ""), chapterTitle || "", bookTitle || "", outlines, recipeVersion]), "utf8")
    .digest("hex")
    .slice(0, 16);
}

/**
 * Parses `ffprobe -show_entries stream=... -of json` for an image.
 *
 * Positional parsing is a trap: ffprobe emits fields in its own order, so asking for
 * width,height,codec_name returns codec_name first. Reading by index gave width=NaN and
 * format="768", which failed the format and resolution checks for 45 perfectly good
 * images. Flow also returns JPEG bytes under a .png filename, which ffprobe reports as
 * mjpeg — normalised here so the format gate sees "jpg".
 */
export function parseFfprobeImageInfo(json) {
  let stream;
  try {
    stream = JSON.parse(String(json || "")).streams?.[0];
  } catch {
    return null;
  }
  if (!stream) return null;

  const codec = String(stream.codec_name || "").toLowerCase();
  const format = codec === "mjpeg" ? "jpg" : codec;
  const width = Number(stream.width) || 0;
  const height = Number(stream.height) || 0;
  if (!width || !height || !format) return null;
  return { width, height, format };
}
