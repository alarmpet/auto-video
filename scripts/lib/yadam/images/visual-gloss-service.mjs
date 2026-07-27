import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KO_VISUAL_GLOSS } from "./prompt-compiler.mjs";

/**
 * Resolve job visual gloss map with fallback to KO_VISUAL_GLOSS.
 * Returns array of [korean, english] tuples sorted by key length descending.
 */
export async function resolveJobVisualGlossMap(jobDir) {
  if (!jobDir) return KO_VISUAL_GLOSS;

  const glossPath = join(jobDir, "planning/visual-gloss.json");
  if (existsSync(glossPath)) {
    try {
      const data = JSON.parse(readFileSync(glossPath, "utf8"));
      if (Array.isArray(data?.entries) && data.entries.length > 0) {
        // Combine job entries + fallback KO_VISUAL_GLOSS, job entries first
        const combined = [...data.entries, ...KO_VISUAL_GLOSS];
        const map = new Map();
        for (const [ko, en] of combined) {
          if (ko && en && !map.has(ko)) {
            map.set(ko, en);
          }
        }
        return Array.from(map.entries()).sort((a, b) => b[0].length - a[0].length);
      }
    } catch {
      // Ignore parse error and fallback
    }
  }

  return KO_VISUAL_GLOSS;
}

export async function getJobVisualGloss(jobDir) {
  return resolveJobVisualGlossMap(jobDir);
}
