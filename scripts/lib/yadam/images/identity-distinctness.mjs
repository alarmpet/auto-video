import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Perform pairwise identity distinctness check using critic or deterministic rules.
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
          flaggedPairs.push({ charA: idA, charB: idB, reason: "identical_wardrobe_color" });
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
              flaggedPairs.push({
                charA: idA,
                charB: idB,
                reason: res.sharedTraits?.join(", ") || "critic_flagged_same_person"
              });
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
    schemaVersion: "1.0.0",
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
