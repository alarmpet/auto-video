/**
 * Sleep Classics Dialogue Extractor (Tier A - Free Deterministic Regex).
 * Extracts dialogue quote fragments and 60-character context window without LLM calls.
 */

export function extractDialogueFragments(scriptItems) {
  if (!Array.isArray(scriptItems) || scriptItems.length === 0) return [];

  const fragments = [];
  let fragmentIndex = 1;

  // Quote patterns: “...”, ‘...’, 「...」, 『...』, "..."
  const quoteRegex = /([“"「『])([^“”"」』]+)([”"」』])/g;

  for (const item of scriptItems) {
    const text = String(item.text || "");
    if (!text) continue;

    let match;
    quoteRegex.lastIndex = 0; // reset regex state

    while ((match = quoteRegex.exec(text)) !== null) {
      const quoteContent = match[2].trim();
      if (quoteContent.length < 2) continue; // skip tiny noises

      const matchStart = match.index;
      const matchEnd = matchStart + match[0].length;

      const contextBefore = text.slice(Math.max(0, matchStart - 60), matchStart).trim();
      const contextAfter = text.slice(matchEnd, Math.min(text.length, matchEnd + 60)).trim();

      fragments.push({
        fragmentId: `d${String(fragmentIndex).padStart(4, "0")}`,
        segmentId: item.segmentId || "chunk",
        chunkId: item.chunkId || "chunk",
        quote: quoteContent,
        fullQuoteText: match[0],
        contextBefore,
        contextAfter
      });
      fragmentIndex++;
    }
  }

  return fragments;
}
