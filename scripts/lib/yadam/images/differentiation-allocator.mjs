import { createHash } from "node:crypto";

const MALE_WARDROBE_COLORS = [
  "deep navy blue durumagi hanbok",
  "earthy brown hemp durumagi hanbok",
  "charcoal gray durumagi hanbok",
  "muted forest green durumagi hanbok",
  "warm terracotta rustic hanbok",
  "pale beige linen durumagi hanbok",
  "dark indigo blue durumagi hanbok",
  "deep burgundy durumagi hanbok"
];

const FEMALE_WARDROBE_COLORS = [
  "pale pink jeogori with dark navy chima",
  "mustard yellow jeogori with emerald green chima",
  "lavender jeogori with deep indigo chima",
  "white jeogori with crimson red chima",
  "sage green jeogori with plum chima",
  "peach jeogori with dark gray chima"
];

const FACE_SHAPES = [
  "angular sharp jawline",
  "round soft features",
  "oval balanced features",
  "square firm jawline",
  "prominent high cheekbones",
  "slender narrow face"
];

const BUILDS = [
  "tall slender build",
  "stocky broad-shouldered build",
  "lean wiry build",
  "average medium build",
  "robust sturdy build"
];

const AGE_BANDS = [
  "young adult (early 20s)",
  "mature adult (mid 30s)",
  "middle-aged (40s)",
  "elderly (60s+)"
];

const MALE_HAIR_STYLES = [
  "neat sangtu topknot",
  "topknot with loose side strands",
  "low tied hair with headband",
  "tangled unkempt hair"
];

const FEMALE_HAIR_STYLES = [
  "braided hair tied with red daenggi ribbon",
  "neat hair bun (jokdoori style)",
  "half-up braided hair",
  "low side braid with ribbon"
];

function pseudoRandom(seed, index) {
  const hash = createHash("sha256").update(`${seed}:${index}`).digest("hex");
  return parseInt(hash.slice(0, 8), 16);
}

/**
 * Deterministically allocate differentiation axes ensuring disjoint colors & face shapes per gender.
 */
export function allocateDifferentiationAxes({ characters = [], seed = 42 } = {}) {
  const result = {};

  const maleChars = characters.filter(c => c.gender === "male");
  const femaleChars = characters.filter(c => c.gender !== "male");

  const allocateForGroup = (group, wardrobeColors, hairStyles) => {
    // Shuffle pools using seed
    const availColors = [...wardrobeColors].sort((a, b) => pseudoRandom(seed, a) - pseudoRandom(seed, b));
    const availFaces = [...FACE_SHAPES].sort((a, b) => pseudoRandom(seed, a) - pseudoRandom(seed, b));

    group.forEach((c, idx) => {
      const charId = c.characterId || c.id;
      const color = availColors[idx % availColors.length];
      const face = availFaces[idx % availFaces.length];
      const build = BUILDS[pseudoRandom(seed, `build:${charId}`) % BUILDS.length];
      const age = AGE_BANDS[pseudoRandom(seed, `age:${charId}`) % AGE_BANDS.length];
      const hair = hairStyles[pseudoRandom(seed, `hair:${charId}`) % hairStyles.length];

      result[charId] = {
        schemaVersion: "1.0.0",
        characterId: charId,
        ageBand: age,
        build,
        faceShape: face,
        hairStyle: hair,
        wardrobeColorFamily: color,
        silhouetteNote: `distinct ${c.classId || "commoner"} silhouette`
      };
    });
  };

  allocateForGroup(maleChars, MALE_WARDROBE_COLORS, MALE_HAIR_STYLES);
  allocateForGroup(femaleChars, FEMALE_WARDROBE_COLORS, FEMALE_HAIR_STYLES);

  return result;
}

/**
 * Enforce that key axis descriptors are present in identity appearanceAnchors.
 * If missing, appends the axis descriptor as a deterministic anchor.
 */
export function enforceAxesInIdentityAnchors(anchors = [], axis = {}) {
  const enforced = [...anchors];
  const fullText = anchors.join(" ").toLowerCase();

  if (axis.wardrobeColorFamily && !fullText.includes(axis.wardrobeColorFamily.toLowerCase())) {
    enforced.push(axis.wardrobeColorFamily);
  }
  if (axis.faceShape && !fullText.includes(axis.faceShape.toLowerCase())) {
    enforced.push(axis.faceShape);
  }
  if (axis.build && !fullText.includes(axis.build.toLowerCase())) {
    enforced.push(axis.build);
  }

  return enforced;
}
