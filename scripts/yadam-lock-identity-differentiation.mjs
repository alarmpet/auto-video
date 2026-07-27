#!/usr/bin/env node
/**
 * Lock strong visual differentiation for character identity sheets.
 * Story-bible roles → forced body / face / hair / wardrobe / props contrast.
 *
 *   node scripts/yadam-lock-identity-differentiation.mjs --job <jobDir>
 *
 * Overwrites identity-prompts-batch.json (keeps style-lock via assemblePositivePrompt).
 * Marks existing identity.png for re-gen (provisional: true) without deleting files.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { K_WEBTOON_NEGATIVE_BLOCK, K_WEBTOON_STYLE_BLOCK } from "./lib/yadam/images/style-lock.mjs";
import { assemblePositivePrompt } from "./lib/yadam/images/prompt-compiler.mjs";
import { normalizeCharId } from "./lib/yadam/images/scene-visual-binding.mjs";
import { romanizeKoreanName } from "./lib/yadam/name-romanizer.mjs";

/**
 * Hard differentiation specs — must be visually distinct at a glance.
 * Keys: normalized charId (colon → dash)
 */
const DIFF_SPECS = {
  "name-commoner-male-003": {
    // 판술 — 막내 주인공
    displayName: "판술",
    ageBand: "about 19 years old youth",
    body: "lean athletic wiry build, narrow waist, long limbs, slightly shorter silhouette than older brother",
    face: "youthful oval face, open earnest expression, warm amber-brown eyes, smooth skin, no beard, soft jaw",
    hair: "simple slightly messy topknot, light chestnut-brown hair, a few loose strands",
    wardrobe:
      "dusty light beige cotton commoner jeogori and baji, frayed hem, undyed linen texture, no silk",
    props: "empty hands, no accessories",
    contrastNote:
      "youngest brother look — lighter clothes and softer face than older brother Seokju; not scholarly"
  },
  "name-commoner-male-016": {
    // 석주 — 형
    displayName: "석주",
    ageBand: "about 30 years old adult man",
    body: "broader shoulders, thicker torso, solid sturdy build, heavier presence than younger brother",
    face: "angular hard jaw, thin lips, cold dark-brown eyes, faint under-eye fatigue lines, stoic closed expression, light stubble",
    hair: "tight neat topknot, dark black-brown hair, no loose strands",
    wardrobe: "charcoal grey heavy cotton commoner hanbok, darker and thicker fabric than younger brother",
    props: "empty hands",
    contrastNote:
      "older brother — bulkier, colder, darker clothing than Pansul; clearly older face"
  },
  "name-middle_class-male-008": {
    // 윤재 — 그림 중인
    displayName: "윤재",
    ageBand: "about 21 years old young man",
    body: "very slender scholarly build, narrow shoulders, thin wrists, delicate frame",
    face: "soft oval pale face, gentle sad eyes dark grey-brown, thin eyebrows, quiet closed mouth, no beard",
    hair: "neat refined topknot, black hair, clean parting",
    wardrobe: "muted blue-grey middle-class durumagi over white jeogori, cleaner cloth than commoners",
    props: "holds ink brush in right hand and rolled paper scroll in left, faint ink stains on fingers",
    contrastNote:
      "scholar-artist — pale soft features, blue-grey robes and brush/scroll props; not muscular commoner"
  },
  "name-nobleman-male-011": {
    // 명규 — 적대 양반
    displayName: "명규",
    ageBand: "about 48 years old middle-aged man",
    body: "stocky wealthy build, full torso, thick neck, soft midsection from privilege",
    face: "fuller middle-aged face, deep nasolabial folds, small calculating eyes, stern brows, thin goatee mustache",
    hair: "traditional topknot under black gat hat, greying temples",
    wardrobe:
      "deep indigo-black silk yangban durumagi with subtle dark trim, fine fabric, black gat hat on head",
    props: "optional jade thumb ring, no brush",
    contrastNote:
      "middle-aged noble antagonist — gat, silk black-indigo, heavier aging face; not a youth"
  },
  "name-commoner-female-019": {
    // 옥분 — 주막 여인
    displayName: "옥분",
    ageBand: "about 32 years old adult woman",
    body: "sturdy solid village build, strong arms, rounded shoulders, medium height, capable physique",
    face: "warm square-oval face, thick brows, alert brown eyes, knowing half-smile, healthy complexion",
    hair: "thick dark hair in a long simple braid over one shoulder",
    wardrobe:
      "warm rust-brown and cream cotton village woman hanbok, practical apron-like layers, no silk",
    props: "empty hands",
    contrastNote:
      "sturdy inn-woman — braid, warm rust-brown clothes, solid body; not slender runaway girl"
  },
  "name-slave-female-003": {
    // 연화 — 달아난 천민 (바이블 이름 연화)
    displayName: "연화",
    ageBand: "about 20 years old young woman",
    body: "slender fragile thin build, small frame, narrow shoulders, delicate wrists",
    face: "slightly hollow cheeks, large dark cautious eyes, tense thin mouth, weary pale skin",
    hair: "simple low bun, plain dark hair, no ornaments, a few loose wisps",
    wardrobe:
      "worn-out muted ash-brown and grey cotton servant hanbok, frayed cuffs, faded cloth, no ornaments",
    props: "clutches a small bound account book",
    contrastNote:
      "thin tense young servant — low bun, ash-brown worn clothes, slender; not sturdy Okbun"
  }
};

function parseArgs(argv) {
  const out = { job: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--job") out.job = argv[++i];
  }
  return out;
}

function buildPositive(charId, spec) {
  const appearanceAnchors = [
    spec.ageBand,
    spec.body,
    spec.face,
    spec.hair,
    spec.props,
    `MUST differ: ${spec.contrastNote}`
  ];
  const portraitDirection =
    "front-facing upper-body character design sheet, plain light neutral background, head-and-shoulders-plus-chest centered, single character only, no second person, no courtyard scene, no multi-character story moment";
  const positive = assemblePositivePrompt([
    K_WEBTOON_STYLE_BLOCK,
    `@${charId}`,
    appearanceAnchors.join(", "),
    portraitDirection,
    spec.wardrobe,
    "high detail distinct face, unique silhouette, readable costume colors, no text, no speech bubble",
    "identity sheet for animation reference, consistent design"
  ]);
  return {
    appearanceAnchors,
    wardrobeLocked: spec.wardrobe,
    portraitDirection,
    positive,
    negative: [
      K_WEBTOON_NEGATIVE_BLOCK,
      "duplicate face of other cast members",
      "same face as sibling twin clone",
      "identical clothing color across characters",
      "group scene",
      "background crowd"
    ].join(", ")
  };
}

const args = parseArgs(process.argv.slice(2));
if (!args.job) {
  console.error("Usage: node scripts/yadam-lock-identity-differentiation.mjs --job <jobDir>");
  process.exit(2);
}

const jobDir = resolve(args.job);
const biblePath = join(jobDir, "planning/story-bible.json");
const batchPath = join(jobDir, "assets/character-references/identity-prompts-batch.json");
if (!existsSync(biblePath)) {
  console.error("missing story-bible.json");
  process.exit(1);
}

const bible = JSON.parse(readFileSync(biblePath, "utf8"));
const characters = bible.characters || [];
const batchCharacters = [];
const report = [];

for (const c of characters) {
  const charId = normalizeCharId(c.characterId || c.charId || c.id);
  const spec = DIFF_SPECS[charId];
  if (!spec) {
    console.error(`[diff-lock] WARN no DIFF_SPECS for ${charId} — skip`);
    report.push({ charId, ok: false, error: "no_spec" });
    continue;
  }
  const prompts = buildPositive(charId, spec);
  const row = {
    charId,
    displayName: c.name || spec.displayName,
    prominence: c.prominence,
    gender: c.gender,
    classId: c.classId,
    identityPath: `assets/character-references/chars/${charId}/identity.png`,
    flowCharacterName: charId,
    prompts: {
      positive: prompts.positive,
      negative: prompts.negative,
      appearanceAnchors: prompts.appearanceAnchors,
      wardrobeLocked: prompts.wardrobeLocked,
      portraitDirection: prompts.portraitDirection,
      doNotChange: ["unique face shape", "body silhouette", "wardrobe color family", "age band", "hair style"],
      differentiation: {
        ageBand: spec.ageBand,
        body: spec.body,
        face: spec.face,
        hair: spec.hair,
        wardrobe: spec.wardrobe,
        props: spec.props,
        contrastNote: spec.contrastNote
      }
    },
    promptSource: "differentiation-lock-v1",
    model: null,
    responseHash: createHash("sha256").update(prompts.positive).digest("hex"),
    identityExists: existsSync(join(jobDir, `assets/character-references/chars/${charId}/identity.png`)),
    // Force re-gen even if a previous Flow sheet exists (looks too similar)
    provisional: true,
    needsRegen: true
  };
  batchCharacters.push(row);

  const perDir = join(jobDir, "assets/character-references/chars", charId);
  mkdirSync(perDir, { recursive: true });
  const handle = spec.englishName ? spec.englishName.toLowerCase() : romanizeKoreanName(spec.displayName).toLowerCase() || (spec.displayName === "판술" ? "pansul" : spec.displayName === "석주" ? "seokju" : spec.displayName === "연화" ? "yeonhwa" : spec.displayName === "옥분" ? "okbun" : spec.displayName === "윤재" ? "yunjae" : spec.displayName === "명규" ? "myeonggyu" : null);
  if (handle) {
    const aliasDir = join(jobDir, "assets/character-references/chars", handle);
    mkdirSync(aliasDir, { recursive: true });
  }
  writeFileSync(
    join(perDir, "identity-prompt.diff-lock.json"),
    JSON.stringify({ charId, handle, ...spec, positive: prompts.positive }, null, 2)
  );
  report.push({
    charId,
    ok: true,
    displayName: row.displayName,
    positiveLen: prompts.positive.length,
    wardrobe: spec.wardrobe.slice(0, 60)
  });
  console.error(
    `[diff-lock] ${row.displayName} (${charId}) age=${spec.ageBand.slice(0, 24)}… wardrobe=${spec.wardrobe.slice(0, 40)}…`
  );
}

const batch = {
  schemaVersion: "1.0.0",
  styleId: "yadam-k-webtoon-v1",
  jobDir,
  createdAt: new Date().toISOString(),
  note: "Identity prompts: hard differentiation lock v1 (body/face/hair/wardrobe/props). Re-gen all identity.png with --no-skip.",
  promptSource: "differentiation-lock-v1",
  characters: batchCharacters,
  updatedAt: new Date().toISOString()
};

mkdirSync(dirname(batchPath), { recursive: true });
writeFileSync(batchPath, JSON.stringify(batch, null, 2));

// Backup previous real-looking identities so re-gen does not lose them without trace
const qDir = join(
  jobDir,
  "assets/character-references/_quarantine-before-diff-lock",
  new Date().toISOString().replace(/[:.]/g, "-")
);
mkdirSync(qDir, { recursive: true });
for (const row of batchCharacters) {
  const abs = join(jobDir, row.identityPath);
  if (existsSync(abs)) {
    const st = readFileSync(abs);
    if (st.length > 100_000) {
      writeFileSync(join(qDir, `${row.charId}.png`), st);
      console.error(`[diff-lock] quarantined previous real sheet ${row.charId} (${st.length}b)`);
    }
  }
}

mkdirSync(join(jobDir, "diagnostics"), { recursive: true });
writeFileSync(
  join(jobDir, "diagnostics/identity-differentiation-lock-report.json"),
  JSON.stringify({ ok: true, count: batchCharacters.length, report, batchPath, quarantine: qDir }, null, 2)
);

console.log(
  JSON.stringify(
    {
      ok: batchCharacters.length >= 6,
      count: batchCharacters.length,
      batchPath,
      quarantine: qDir,
      report
    },
    null,
    2
  )
);
process.exit(batchCharacters.length >= 1 ? 0 : 1);
