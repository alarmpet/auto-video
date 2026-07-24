/**
 * Deterministic Character-to-Voice Assigner (Tier C - 0 LLM Cost).
 * Maps characters to voices in the 14-voice catalog (M1..M5, F1..F5 priority) deterministically.
 */

export function assignVoicesToCharacters({
  characters = [],
  narratorVoiceId = "M1",
  voiceCatalog = null
}) {
  if (!Array.isArray(characters) || characters.length === 0) return {};

  // Native voices priority
  const maleVoicesPool = ["M1", "M2", "M3", "M4", "M5"].filter(v => v !== narratorVoiceId);
  const femaleVoicesPool = ["F1", "F2", "F3", "F4", "F5"].filter(v => v !== narratorVoiceId);
  const fallbackMale = ["M6", "M7"];
  const fallbackFemale = ["F6", "F7"];

  let mIndex = 0;
  let fIndex = 0;

  const characterVoiceMap = {};

  for (const char of characters) {
    if (!char.characterId || char.characterId === "unknown") continue;

    const gender = (char.gender || "male").toLowerCase();

    if (gender === "female") {
      if (fIndex < femaleVoicesPool.length) {
        characterVoiceMap[char.characterId] = femaleVoicesPool[fIndex++];
      } else if (fIndex - femaleVoicesPool.length < fallbackFemale.length) {
        characterVoiceMap[char.characterId] = fallbackFemale[fIndex++ - femaleVoicesPool.length];
      } else {
        characterVoiceMap[char.characterId] = femaleVoicesPool[0] || "F4";
      }
    } else {
      if (mIndex < maleVoicesPool.length) {
        characterVoiceMap[char.characterId] = maleVoicesPool[mIndex++];
      } else if (mIndex - maleVoicesPool.length < fallbackMale.length) {
        characterVoiceMap[char.characterId] = fallbackMale[mIndex++ - maleVoicesPool.length];
      } else {
        characterVoiceMap[char.characterId] = maleVoicesPool[0] || "M4";
      }
    }
  }

  return characterVoiceMap;
}

export function recommendVoiceMode({ fragments = [], totalScriptChars = 1 }) {
  const dialogueChars = fragments.reduce((acc, f) => acc + (f.quote || "").length, 0);
  const dialogueRatio = dialogueChars / Math.max(1, totalScriptChars);

  if (dialogueRatio >= 0.08 && fragments.length >= 6) {
    return { recommend: "multi", dialogueRatio: Number(dialogueRatio.toFixed(3)), fragmentCount: fragments.length };
  }
  return { recommend: "single", dialogueRatio: Number(dialogueRatio.toFixed(3)), fragmentCount: fragments.length };
}
