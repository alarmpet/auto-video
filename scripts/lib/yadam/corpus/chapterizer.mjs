/**
 * Deterministic chapterizer for the `sleep-classics` adaptation profile.
 *
 * Splits a public-domain source (already Gutenberg-stripped) into ordered
 * adaptation chunks and packs them into ~600s segments sized for a target
 * runtime. NO LLM, NO randomness — identical input yields an identical
 * chapter-map (hash-verifiable). See research.md §7.4.
 *
 * The estimated Korean output length per chunk drives segment packing:
 *   estKoreanChars = sourceChars * sourceCompressionRatio
 *   targetTotalKoreanChars = targetMinutes * charsPerMinute
 */

import { createHash } from "node:crypto";
import { stripGutenbergBoilerplate } from "./adaptation-source-utils.mjs";

function sha256(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

/** Heading patterns, most-structured first (Volume -> Chapter -> Part -> Roman). */
const HEADING_PATTERNS = [
  /^\s*(?:volume|book)\s+(?:[ivxlcdm]+|\d+|one|two|three|four|five|six|seven|eight|nine|ten|[a-z]+)\b.*$/gim,
  /^\s*chapter\s+(?:[ivxlcdm]+|\d+|[a-z]+)\b.*$/gim,
  /^\s*(?:part|book)\s+(?:[ivxlcdm]+|\d+|the\s+\w+)\b.*$/gim,
  /^\s*[IVXLCDM]{1,6}\.\s+\S.*$/gm
];

/**
 * Detect chapter boundaries. Returns array of { title, start, end } spans over
 * the normalized text. Falls back to paragraph-packed spans when no headings
 * are found so that scenes are never cut mid-paragraph.
 */
export function detectChapters(text, { minChunkChars = 1200, maxChunkChars = 6000 } = {}) {
  const clean = String(text ?? "").replace(/\r\n/g, "\n").normalize("NFC");
  if (!clean.trim()) return [];

  // Stage 1/2: find heading offsets using the most-structured pattern that hits.
  let headings = [];
  for (const re of HEADING_PATTERNS) {
    re.lastIndex = 0;
    const found = [];
    let m;
    while ((m = re.exec(clean)) !== null) {
      found.push({ index: m.index, title: m[0].trim().slice(0, 120) });
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    if (found.length >= 2) {
      headings = found;
      break;
    }
  }

  let spans = [];
  if (headings.length >= 2) {
    for (let i = 0; i < headings.length; i++) {
      const start = headings[i].index;
      const end = i + 1 < headings.length ? headings[i + 1].index : clean.length;
      spans.push({ title: headings[i].title, start, end });
    }
  } else {
    // Stage 3: paragraph-boundary packing.
    spans = packByParagraphs(clean, { minChunkChars, maxChunkChars });
  }

  // Split oversized chapters at paragraph boundaries; keep min-size by merging tails.
  return normalizeSpanSizes(clean, spans, { minChunkChars, maxChunkChars });
}

function packByParagraphs(clean, { minChunkChars, maxChunkChars }) {
  const paras = [];
  const re = /\n\s*\n/g;
  let last = 0;
  let m;
  while ((m = re.exec(clean)) !== null) {
    paras.push([last, m.index]);
    last = re.lastIndex;
  }
  paras.push([last, clean.length]);

  const spans = [];
  let curStart = paras.length ? paras[0][0] : 0;
  let curEnd = curStart;
  for (const [s, e] of paras) {
    curEnd = e;
    if (curEnd - curStart >= maxChunkChars) {
      spans.push({ title: null, start: curStart, end: curEnd });
      curStart = curEnd;
    }
  }
  if (curEnd > curStart) spans.push({ title: null, start: curStart, end: curEnd });
  return spans.length ? spans : [{ title: null, start: 0, end: clean.length }];
}

function normalizeSpanSizes(clean, spans, { minChunkChars, maxChunkChars }) {
  const out = [];
  for (const span of spans) {
    const len = span.end - span.start;
    if (len <= maxChunkChars) {
      out.push(span);
      continue;
    }
    // Oversized: split at paragraph boundaries into <= maxChunkChars pieces.
    let s = span.start;
    let partIdx = 0;
    while (s < span.end) {
      let e = Math.min(span.end, s + maxChunkChars);
      if (e < span.end) {
        const nl = clean.lastIndexOf("\n\n", e);
        if (nl > s + maxChunkChars * 0.5) e = nl;
      }
      out.push({ title: span.title ? `${span.title} (${++partIdx})` : null, start: s, end: e });
      s = e;
    }
  }
  // Merge too-small trailing spans into the previous one.
  const merged = [];
  for (const span of out) {
    const len = span.end - span.start;
    if (merged.length && len < minChunkChars) {
      merged[merged.length - 1].end = span.end;
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

/**
 * Build a deterministic chapter-map: chunks + segment packing.
 *
 * @param {object} input
 * @param {string} input.bookId
 * @param {string} input.sourceText          raw source (PG boilerplate stripped here if present)
 * @param {number} input.targetMinutes
 * @param {number} [input.charsPerMinute]     Korean narration rate (default 270)
 * @param {number} [input.sourceCompressionRatio] EN->KO chars ratio (default 0.7)
 * @param {number} [input.plannedSegmentSeconds] default 600
 * @param {number} [input.minChunkChars]
 * @param {number} [input.maxChunkChars]
 * @returns {object} chapter-map (deterministic; includes mapHash)
 */
export function buildChapterMap(input = {}) {
  const {
    bookId,
    sourceText,
    targetMinutes,
    charsPerMinute = 270,
    sourceCompressionRatio = 0.7,
    plannedSegmentSeconds = 600,
    minChunkChars = 1200,
    maxChunkChars = 6000
  } = input;

  const { text: body } = stripGutenbergBoilerplate(sourceText);
  const chapters = detectChapters(body, { minChunkChars, maxChunkChars });

  const targetTotalKoreanChars = Math.round(targetMinutes * charsPerMinute);
  const segmentTargetKoreanChars = Math.round((plannedSegmentSeconds / 60) * charsPerMinute);

  const chunks = [];
  let segmentIndex = 0;
  let segmentAccum = 0;
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    const sourceChars = ch.end - ch.start;
    const estKoreanChars = Math.round(sourceChars * sourceCompressionRatio);

    if (segmentAccum > 0 && segmentAccum + estKoreanChars > segmentTargetKoreanChars) {
      segmentIndex += 1;
      segmentAccum = 0;
    }
    segmentAccum += estKoreanChars;

    chunks.push({
      chunkId: `${bookId}:ch${String(i).padStart(4, "0")}`,
      title: ch.title,
      sourceCharRange: [ch.start, ch.end],
      sourceChars,
      estKoreanChars,
      segmentIndex,
      sourceSha256: sha256(body.slice(ch.start, ch.end))
    });
  }

  const totalEstKoreanChars = chunks.reduce((a, c) => a + c.estKoreanChars, 0);
  const segmentCount = chunks.length ? chunks[chunks.length - 1].segmentIndex + 1 : 0;

  const map = {
    schemaVersion: "1.0.0",
    bookId: String(bookId || ""),
    bodySha256: sha256(body),
    targetMinutes,
    charsPerMinute,
    sourceCompressionRatio,
    plannedSegmentSeconds,
    targetTotalKoreanChars,
    totalEstKoreanChars,
    estMinutes: Math.round((totalEstKoreanChars / charsPerMinute) * 10) / 10,
    chunkCount: chunks.length,
    segmentCount,
    chunks
  };
  map.mapHash = sha256(JSON.stringify({ ...map, mapHash: undefined }));
  return map;
}

/**
 * Dual-Mode Night-Complete Planner.
 * Preserves sourceCompressionRatio: 0.39 (unhurried sleep reading pace).
 * Short books (<= 180 min) -> faithful-single mode (100% coverage).
 * Long books (> 180 min) -> abridged-night mode with beat-budget coverage calculation.
 */
export function planNightComplete({ sourceChars, targetMinutes = 120, cpm = 270, faithfulRatio = 0.39 }) {
  const effectiveTargetMinutes = Math.min(360, Math.max(60, targetMinutes));
  const estFaithfulMin = (sourceChars * faithfulRatio) / cpm;

  if (estFaithfulMin <= 180) {
    return {
      mode: "faithful-single",
      sourceCompressionRatio: faithfulRatio,
      targetCoverage: 1.0,
      targetMinutes: Math.round(estFaithfulMin),
      targetTotalKoreanChars: Math.round(estFaithfulMin * cpm)
    };
  }

  const targetCoverage = Math.min(1.0, (effectiveTargetMinutes * cpm) / (sourceChars * faithfulRatio));
  return {
    mode: "abridged-night",
    sourceCompressionRatio: faithfulRatio,
    targetCoverage,
    targetMinutes: effectiveTargetMinutes,
    targetTotalKoreanChars: Math.round(effectiveTargetMinutes * cpm)
  };
}
