/**
 * 4-Act Beat Expansion Planner for Adult Bedtime Fairy Tales & Folklore (`sleep-folklore-healing`).
 *
 * Allocates character budgets for 4 Acts:
 * - Act 1: 서막 (Warm Evening & Ambient Setting - 18%)
 * - Act 2: 시련과 고독 (Empathy & Solitude - 32%)
 * - Act 3: 조용한 조력과 위로 (Solace & Nature's Relief - 30%)
 * - Act 4: 평온한 완결 (Peaceful Conclusion & Goodnight Wish - 20%)
 */

export function planBeatExpansion({
  sourceChars = 0,
  targetMinutes = 60,
  cpm = 240,
  minSourceChars = 2500,
  actWeights = [0.18, 0.32, 0.30, 0.20]
}) {
  const floorMin = 45;
  const maxMin = 90;
  const effectiveMinutes = Math.max(floorMin, Math.min(maxMin, Number(targetMinutes || 60)));

  if (sourceChars < minSourceChars) {
    return {
      ok: false,
      error: `Source text (${sourceChars} chars) is smaller than minimum required (${minSourceChars} chars) for healing expansion.`
    };
  }

  const targetChars = effectiveMinutes * cpm;

  const acts = [
    { actIndex: 1, title: "1막: 서막과 고요한 밤의 풍경", weight: actWeights[0], targetChars: Math.round(targetChars * actWeights[0]) },
    { actIndex: 2, title: "2막: 시련과 조용한 내면의 공감", weight: actWeights[1], targetChars: Math.round(targetChars * actWeights[1]) },
    { actIndex: 3, title: "3막: 자연의 위안과 뜻밖의 온기", weight: actWeights[2], targetChars: Math.round(targetChars * actWeights[2]) },
    { actIndex: 4, title: "4막: 평온한 완결과 굿나잇 축복", weight: actWeights[3], targetChars: Math.round(targetChars * actWeights[3]) }
  ];

  return {
    ok: true,
    targetMinutes: effectiveMinutes,
    targetChars,
    cpm,
    sourceChars,
    expansionFactor: Number((targetChars / Math.max(1, sourceChars)).toFixed(2)),
    acts
  };
}
