/**
 * Minimal Flow prompt safety stack (style + policy). Expand when Hermes safety module is ported.
 */

const STYLE_LEAKS = [
  /\bchibi\b/gi,
  /\bcute anime child\b/gi,
  /\bkawaii\b/gi
];

const POLICY_PATTERNS = [
  { re: /\b(real person|celebrity|president|kim jong|trump|biden)\b/gi, repl: "anonymous historical figure" },
  { re: /\b(logo|trademark|nike|disney|marvel)\b/gi, repl: "generic emblem" },
  { re: /\b(gore|bloodbath|explicit|nsfw)\b/gi, repl: "dramatic tension without graphic detail" }
];

export function autofixStyle(prompt) {
  let text = String(prompt || "").trim();
  for (const re of STYLE_LEAKS) {
    text = text.replace(re, "illustrative figurative style");
  }
  if (!/biblical|scripture|historical|illustrative|webtoon|manhwa|illustration/i.test(text)) {
    text = `${text}. Warm figurative illustration style, respectful, non-photorealistic.`;
  }
  return text.replace(/\s+/g, " ").trim();
}

export function policySanitize(prompt) {
  let text = String(prompt || "");
  for (const { re, repl } of POLICY_PATTERNS) {
    text = text.replace(re, repl);
  }
  return text.replace(/\s+/g, " ").trim();
}

export function buildCompactSafeRetryPrompt(prompt) {
  const core = policySanitize(autofixStyle(prompt)).slice(0, 280);
  return `Safe illustrative scene: ${core}. No text, no logos, no real celebrities, no gore.`;
}

export function buildUltraSafeFlowImageRetryPrompt() {
  return "Peaceful historical landscape at dusk, warm soft light, figurative illustration, no people faces, no text, no logos.";
}

/**
 * @returns {{ prompt: string, tier: "style-autofix"|"policy"|"compact-safe"|"ultra-safe" }}
 */
export function prepareFlowPrompt(raw, { tier = "policy" } = {}) {
  if (tier === "ultra-safe") {
    return { prompt: buildUltraSafeFlowImageRetryPrompt(), tier: "ultra-safe" };
  }
  if (tier === "compact-safe") {
    return { prompt: buildCompactSafeRetryPrompt(raw), tier: "compact-safe" };
  }
  if (tier === "style-autofix") {
    return { prompt: autofixStyle(raw), tier: "style-autofix" };
  }
  return { prompt: policySanitize(autofixStyle(raw)), tier: "policy" };
}
