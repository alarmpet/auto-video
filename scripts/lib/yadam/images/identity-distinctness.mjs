import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function normAxis(value) {
  if (value == null) return null;
  const s = String(value).trim().toLowerCase();
  return s || null;
}

/**
 * Build color-axis mismatch / match evidence for a pair.
 * @returns {{ charA: string|null, charB: string|null, match: boolean|null, mismatch: boolean|null }}
 */
export function buildColorAxisEvidence(charA, charB) {
  const a = normAxis(charA?.wardrobeColorFamily);
  const b = normAxis(charB?.wardrobeColorFamily);
  if (!a || !b) {
    return { charA: a, charB: b, match: null, mismatch: null };
  }
  const match = a === b;
  return { charA: a, charB: b, match, mismatch: !match };
}

/**
 * Build a detailed samePerson pair record for the distinctness report.
 */
export function buildSamePersonPairReport({
  idA,
  idB,
  charA,
  charB,
  reason,
  similarityReasons = [],
  critic = null
}) {
  const colorAxis = buildColorAxisEvidence(charA, charB);
  const reasons = [...similarityReasons];
  if (colorAxis.match === true && !reasons.includes("wardrobe_color_family_match")) {
    reasons.push("wardrobe_color_family_match");
  }
  if (colorAxis.mismatch === true) {
    reasons.push("color_axis_mismatch_but_same_person");
  }
  const faceA = normAxis(charA?.faceShape);
  const faceB = normAxis(charB?.faceShape);
  if (faceA && faceB && faceA === faceB) {
    reasons.push("face_shape_match");
  }

  return {
    charA: idA,
    charB: idB,
    samePerson: true,
    reason,
    similarityReasons: reasons,
    colorAxis,
    faceShape: { charA: faceA, charB: faceB, match: faceA && faceB ? faceA === faceB : null },
    criticEvidence: critic
      ? {
          sharedTraits: critic.sharedTraits || [],
          confidence: critic.confidence ?? null,
          notes: critic.notes ?? null
        }
      : null
  };
}

/**
 * Perform pairwise identity distinctness check using critic or deterministic rules.
 * Flagged pairs include samePerson detail, similarity reasons, and color-axis evidence.
 */
export async function assessIdentityDistinctness({ jobDir, batch = {}, critic } = {}) {
  const characters = batch.characters || [];
  const flaggedPairs = [];
  const toRegenSet = new Set();

  // Group characters by gender to compare same-gender pairs only
  const males = characters.filter(c => c.gender === "male");
  const females = characters.filter(c => c.gender !== "male");

  const checkPairs = async (group) => {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const charA = group[i];
        const charB = group[j];
        const idA = charA.charId || charA.characterId || charA.id;
        const idB = charB.charId || charB.characterId || charB.id;

        // Deterministic check: if wardrobeColorFamily is identical, fail immediately
        if (
          charA.wardrobeColorFamily &&
          charB.wardrobeColorFamily &&
          charA.wardrobeColorFamily.trim().toLowerCase() === charB.wardrobeColorFamily.trim().toLowerCase()
        ) {
          flaggedPairs.push(
            buildSamePersonPairReport({
              idA,
              idB,
              charA,
              charB,
              reason: "identical_wardrobe_color",
              similarityReasons: ["identical_wardrobe_color", "wardrobe_color_family_match"]
            })
          );
          toRegenSet.add(idA);
          toRegenSet.add(idB);
          continue;
        }

        // Vision critic check if provided
        if (critic && typeof critic.compareIdentities === "function") {
          const pathA = join(jobDir, `assets/character-references/chars/${idA}/identity.png`);
          const pathB = join(jobDir, `assets/character-references/chars/${idB}/identity.png`);

          if (existsSync(pathA) && existsSync(pathB)) {
            const res = await critic.compareIdentities({ charA: idA, pathA, charB: idB, pathB });
            if (res && res.samePerson) {
              flaggedPairs.push(
                buildSamePersonPairReport({
                  idA,
                  idB,
                  charA,
                  charB,
                  reason: res.sharedTraits?.join(", ") || "critic_flagged_same_person",
                  similarityReasons: Array.isArray(res.sharedTraits)
                    ? res.sharedTraits
                    : ["critic_flagged_same_person"],
                  critic: res
                })
              );
              toRegenSet.add(idA);
              toRegenSet.add(idB);
            }
          }
        }
      }
    }
  };

  await checkPairs(males);
  await checkPairs(females);

  const charactersToRegen = Array.from(toRegenSet).sort();
  const status = flaggedPairs.length > 0 ? "needs_review" : "pass";

  const report = {
    schemaVersion: "1.1.0",
    status,
    flaggedPairs,
    charactersToRegen
  };

  if (jobDir) {
    const reportPath = join(jobDir, "assets/character-references/identity-distinctness-report.json");
    try {
      writeFileSync(reportPath, JSON.stringify(report, null, 2));
    } catch {
      // Ignore write errors in test sandbox
    }
  }

  return report;
}
