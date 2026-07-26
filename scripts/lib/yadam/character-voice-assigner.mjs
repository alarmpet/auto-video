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

  // Only the ten presets Supertonic can actually synthesize. The overflow pools used to
  // reach for M6/M7/F6/F7, which the engine rejects — so every character past the fourth
  // ended up collapsed onto M4/F4 anyway. Cycling the real pool at least keeps them apart
  // from their immediate neighbours.
  const maleVoicesPool = ["M1", "M2", "M3", "M4", "M5"].filter(v => v !== narratorVoiceId);
  const femaleVoicesPool = ["F1", "F2", "F3", "F4", "F5"].filter(v => v !== narratorVoiceId);

  let mIndex = 0;
  let fIndex = 0;

  const characterVoiceMap = {};

  for (const char of characters) {
    if (!char.characterId || char.characterId === "unknown") continue;

    const gender = (char.gender || "male").toLowerCase();
    const pool = gender === "female" ? femaleVoicesPool : maleVoicesPool;
    if (pool.length === 0) continue;

    const index = gender === "female" ? fIndex++ : mIndex++;
    characterVoiceMap[char.characterId] = pool[index % pool.length];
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
