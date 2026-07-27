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

/** How long one image is held on screen. Low-stimulus pacing for sleep viewing. */
export const DEFAULT_IMAGE_HOLD_SECONDS = 150;

/** Shared, deterministic tail appended to every generated prompt. */
export const AMBIENT_STYLE_SUFFIX =
  "cinematic, soft focus, muted low-contrast palette, gentle grain, calm nighttime mood, no people, no text, 16:9";

/** Words that would put a person or lettering in frame; stripped before the prompt ships. */
const PEOPLE_TERMS = /\b(a |an |the )?(man|woman|men|women|boy|girl|child|children|person|people|crowd|figure|figures|portrait|face|faces|hands?|silhouettes?)\b/gi;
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
export function buildLocalPromptRequest({ excerpt, model = "gemma4:12b" }) {
  const system = [
    "You write image prompts for a sleep audiobook's background visuals.",
    "Read the Korean excerpt and describe ONLY the setting: place, time of day, weather, season, light, and objects.",
    "Absolute rules: no people, no faces, no text, no lettering, no logos, no brand names.",
    "Do not summarise the plot. Describe the atmosphere of the place as a still photograph would.",
    "Answer with ONE English phrase of 10-30 words. No preamble, no quotes, no explanation."
  ].join(" ");

  return {
    model,
    system,
    prompt: `Korean excerpt:\n${String(excerpt || "").trim()}\n\nEnglish image prompt:`,
    // Deterministic: identical excerpts must always produce identical prompts.
    options: { temperature: 0, seed: 42, num_predict: 120 }
  };
}

/**
 * Cleans one raw model response into a shippable prompt, or returns null if it cannot be
 * salvaged. Local model output is never trusted as-is.
 */
export function sanitizeImagePrompt(raw) {
  let text = String(raw ?? "").trim();
  if (!text) return null;

  text = text.replace(CHATTER_SUFFIX, "");
  text = text.split(/\n/).map(l => l.trim()).filter(Boolean)[0] || "";
  text = text.replace(CHATTER_PREFIX, "");
  text = text.replace(/["“”'`]/g, "");

  // The style tail is appended below; drop any copy the model echoed back.
  text = text.replace(AMBIENT_STYLE_SUFFIX, "");

  // Backgrounds only — strip anyone the model slipped in rather than sending it to Flow.
  text = text.replace(PEOPLE_TERMS, "");

  text = text.replace(/\s+/g, " ").replace(/\s*,\s*,+/g, ",").replace(/^[\s,.-]+|[\s,.-]+$/g, "");
  // Removing a subject can leave the sentence starting on a dangling connective.
  text = text.replace(/^(and|or|with|of|by|between)\s+/i, "").trim();
  if (text.length < MIN_PROMPT_CHARS) return null;

  const budget = MAX_PROMPT_CHARS - AMBIENT_STYLE_SUFFIX.length - 2;
  if (text.length > budget) {
    text = text.slice(0, budget).replace(/[\s,]+\S*$/, "");
  }

  return `${text}, ${AMBIENT_STYLE_SUFFIX}`;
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
