import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const INITIAL_CONSONANTS = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const MEDIAL_VOWELS = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
const FINAL_CONSONANTS = ["", "g", "kk", "gs", "n", "nj", "nh", "d", "l", "lg", "lm", "lb", "ls", "lt", "lp", "lh", "m", "b", "bs", "s", "ss", "ng", "j", "ch", "k", "t", "p", "h"];

// Override map for common names to sound natural
const MANUAL_OVERRIDES = {
  "판술": "Pansul",
  "석주": "Seokju",
  "막덕": "Makdeok",
  "옥분": "Okbun",
  "연화": "Yeonhwa",
  "윤재": "Yunjae",
  "명규": "Myeonggyu",
  "만복": "Manbok",
  "덕배": "Deokbae",
  "칠성": "Chilseong",
  "삼룡": "Samryong",
  "돌쇠": "Dolsoe",
  "갑수": "Gapsu",
  "용식이": "Yongsigi",
  "변경석": "Byeongyeongseok"
};

/**
 * Deterministic Revised Romanization converter for Korean syllable blocks.
 */
export function romanizeKoreanSyllable(syllable) {
  const code = syllable.charCodeAt(0) - 0xac00;
  if (code < 0 || code > 11171) return syllable;

  const initial = Math.floor(code / 588);
  const medial = Math.floor((code % 588) / 28);
  const final = code % 28;

  let c = INITIAL_CONSONANTS[initial];
  let v = MEDIAL_VOWELS[medial];
  let f = FINAL_CONSONANTS[final];

  return `${c}${v}${f}`;
}

export function romanizeKoreanName(hangul) {
  const clean = String(hangul || "").trim().replace(/\s+/g, "");
  if (!clean) return "";
  if (MANUAL_OVERRIDES[clean]) return MANUAL_OVERRIDES[clean];

  let romanized = "";
  for (let i = 0; i < clean.length; i++) {
    const char = clean[i];
    const rom = romanizeKoreanSyllable(char);
    if (i === 0 && rom.length > 0) {
      romanized += rom.charAt(0).toUpperCase() + rom.slice(1);
    } else {
      romanized += rom;
    }
  }

  return romanized;
}

/**
 * Build Gloss array ordered by key length descending
 */
export function buildNameGloss(characters = []) {
  const pairs = [];

  for (const c of characters) {
    const roman = c.englishName || romanizeKoreanName(c.regularSpokenForm || c.name);
    if (c.name) {
      pairs.push([c.name.trim(), roman]);
    }
    if (c.regularSpokenForm && c.regularSpokenForm.trim() !== c.name?.trim()) {
      pairs.push([c.regularSpokenForm.trim(), roman]);
    }
  }

  // Deduplicate and sort by length descending
  const map = new Map();
  for (const [ko, en] of pairs) {
    if (ko && en && !map.has(ko)) {
      map.set(ko, en);
    }
  }

  const sorted = Array.from(map.entries()).sort((a, b) => b[0].length - a[0].length);
  return sorted;
}
