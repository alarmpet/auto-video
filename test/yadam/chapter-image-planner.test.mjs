import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planChapterImageSlots,
  DEFAULT_IMAGE_HOLD_SECONDS,
  AMBIENT_STYLE_SUFFIX,
  buildLocalPromptRequest,
  sanitizeImagePrompt,
  runStaticAmbientChecklist,
  planFlowRetry,
  resolveGeneratedImagePath,
  planImageReuse,
  assignSilhouetteProfiles,
  buildStyleSuffix,
  enforceSilhouetteAnchors,
  charactersInSlot,
  PROMPT_RECIPE_VERSION,
  buildPromptCacheKey,
  parseFfprobeImageInfo
} from "../../scripts/lib/yadam/images/chapter-image-planner.mjs";

function scene(sceneId, chunkId, startMs, endMs, text) {
  return { sceneId, chunkId, segmentId: chunkId, startMs, endMs, durationMs: endMs - startMs, text };
}

test("planChapterImageSlots gives a short chapter exactly one image", () => {
  const timeline = [
    scene("scene-0001", "ch0000", 0, 30_000, "첫 문장입니다."),
    scene("scene-0002", "ch0000", 30_600, 60_000, "두 번째 문장입니다.")
  ];

  const slots = planChapterImageSlots({ timeline });

  assert.equal(slots.length, 1);
  assert.equal(slots[0].slotId, "img-0001");
  assert.equal(slots[0].chunkId, "ch0000");
  assert.equal(slots[0].startMs, 0);
  assert.equal(slots[0].endMs, 60_000);
});

test("planChapterImageSlots adds an image every imageHoldSeconds within a chapter", () => {
  // 10 minutes of one chapter at the 150s default -> 4 slots.
  const timeline = [scene("scene-0001", "ch0000", 0, 600_000, "긴 챕터입니다.")];

  const slots = planChapterImageSlots({ timeline });

  assert.equal(slots.length, 4);
  assert.equal(slots[0].startMs, 0);
  assert.equal(slots.at(-1).endMs, 600_000);
  // Contiguous: the assembler switches images with no uncovered gap.
  for (let i = 1; i < slots.length; i++) {
    assert.equal(slots[i].startMs, slots[i - 1].endMs, "slots must tile the chapter");
  }
});

test("planChapterImageSlots never lets one image span two chapters", () => {
  const timeline = [
    scene("scene-0001", "ch0000", 0, 40_000, "1장입니다."),
    scene("scene-0002", "ch0001", 40_600, 90_000, "2장입니다.")
  ];

  const slots = planChapterImageSlots({ timeline });

  assert.equal(slots.length, 2);
  assert.deepEqual(slots.map(s => s.chunkId), ["ch0000", "ch0001"]);
  assert.equal(slots[0].endMs, 40_000);
  assert.equal(slots[1].startMs, 40_600);
});

test("planChapterImageSlots tiles the entire timeline with no holes", () => {
  const timeline = [
    scene("scene-0001", "ch0000", 0, 400_000, "가"),
    scene("scene-0002", "ch0001", 400_600, 900_000, "나"),
    scene("scene-0003", "ch0002", 900_600, 1_000_000, "다")
  ];

  const slots = planChapterImageSlots({ timeline });

  assert.equal(slots[0].startMs, 0);
  assert.equal(slots.at(-1).endMs, 1_000_000);
  for (let i = 1; i < slots.length; i++) {
    assert.ok(slots[i].startMs >= slots[i - 1].endMs, "slots never overlap");
  }
});

test("planChapterImageSlots excerpts the text that plays during the slot", () => {
  const timeline = [
    scene("scene-0001", "ch0000", 0, 150_000, "앞부분 장면입니다."),
    scene("scene-0002", "ch0000", 150_000, 300_000, "뒷부분 장면입니다.")
  ];

  const slots = planChapterImageSlots({ timeline });

  assert.equal(slots.length, 2);
  assert.ok(slots[0].excerpt.includes("앞부분"));
  assert.ok(!slots[0].excerpt.includes("뒷부분"), "an excerpt must describe its own slot");
  assert.ok(slots[1].excerpt.includes("뒷부분"));
});

test("planChapterImageSlots caps excerpt length and is deterministic", () => {
  const timeline = [scene("scene-0001", "ch0000", 0, 100_000, "가".repeat(5000))];

  const first = planChapterImageSlots({ timeline, maxExcerptChars: 600 });
  const second = planChapterImageSlots({ timeline, maxExcerptChars: 600 });

  assert.equal(first[0].excerpt.length, 600);
  assert.deepEqual(first, second, "same timeline must always produce the same plan");
});

test("planChapterImageSlots returns an empty plan for an empty timeline", () => {
  assert.deepEqual(planChapterImageSlots({ timeline: [] }), []);
  assert.equal(DEFAULT_IMAGE_HOLD_SECONDS, 150);
});

// ---- local prompt writing ----

test("buildLocalPromptRequest forbids people and text and hands over only the excerpt", () => {
  const req = buildLocalPromptRequest({ excerpt: "석주는 창밖의 눈을 바라보았다." });

  assert.ok(req.system.length > 0);
  assert.match(req.system, /no people/i);
  assert.match(req.system, /no text/i);
  assert.ok(req.prompt.includes("석주는 창밖의 눈을 바라보았다."));
  assert.equal(req.options.temperature, 0, "deterministic: same excerpt, same prompt");
});

test("sanitizeImagePrompt appends the shared ambient style exactly once", () => {
  const once = sanitizeImagePrompt("a quiet snowy courtyard at night");
  assert.ok(once.endsWith(AMBIENT_STYLE_SUFFIX));

  const twice = sanitizeImagePrompt(`a quiet snowy courtyard at night, ${AMBIENT_STYLE_SUFFIX}`);
  assert.equal(twice.split("no people").length - 1, 1, "style suffix must not be duplicated");
});

test("sanitizeImagePrompt strips model chatter and quotes", () => {
  const cleaned = sanitizeImagePrompt('Here is the prompt: "a foggy harbour at dawn"\n\nHope this helps!');
  assert.ok(cleaned.startsWith("a foggy harbour at dawn"), `got: ${cleaned}`);
  assert.ok(!cleaned.includes("Hope this helps"));
  assert.ok(!cleaned.includes('"'));
});

test("sanitizeImagePrompt removes people even when the local model sneaks them in", () => {
  const cleaned = sanitizeImagePrompt("a man and a woman standing in a moonlit garden");
  // The style tail legitimately contains "no people", so only inspect the described scene.
  const described = cleaned.replace(`, ${AMBIENT_STYLE_SUFFIX}`, "");

  assert.ok(!/\b(man|woman|person|people|crowd|portrait|face)\b/i.test(described), `got: ${described}`);
  assert.ok(described.includes("moonlit garden"));
  assert.ok(!/^(and|or|with|of)\b/i.test(described), `dangling conjunction left behind: ${described}`);
});

test("sanitizeImagePrompt rejects an unusable prompt instead of shipping junk", () => {
  assert.equal(sanitizeImagePrompt(""), null);
  assert.equal(sanitizeImagePrompt("   \n  "), null);
  assert.equal(sanitizeImagePrompt("ok"), null, "too short to be a usable image prompt");
});

test("sanitizeImagePrompt caps runaway output", () => {
  const cleaned = sanitizeImagePrompt("a lantern lit street ".repeat(200));
  assert.ok(cleaned.length <= 600, `got ${cleaned.length}`);
  assert.ok(cleaned.endsWith(AMBIENT_STYLE_SUFFIX));
});

// ---- static-ambient QA (research.md §7.5: no auto-pass) ----

test("runStaticAmbientChecklist fails when a planned slot has no image", () => {
  const report = runStaticAmbientChecklist({
    slots: [
      { slotId: "img-0001", startMs: 0, endMs: 60_000, imagePath: "/a/img-0001.png" },
      { slotId: "img-0002", startMs: 60_000, endMs: 120_000, imagePath: null }
    ],
    timelineEndMs: 120_000,
    probe: () => ({ width: 1920, height: 1080, format: "png" })
  });

  assert.equal(report.gateType, "static-ambient-checklist");
  assert.equal(report.ok, false);
  assert.ok(report.failures.some(f => f.slotId === "img-0002" && f.check === "file_exists"));
});

test("runStaticAmbientChecklist fails an under-resolution image rather than passing it", () => {
  const report = runStaticAmbientChecklist({
    slots: [{ slotId: "img-0001", startMs: 0, endMs: 60_000, imagePath: "/a/img-0001.png" }],
    timelineEndMs: 60_000,
    probe: () => ({ width: 640, height: 360, format: "png" })
  });

  assert.equal(report.ok, false);
  assert.ok(report.failures.some(f => f.check === "min_resolution"));
});

test("runStaticAmbientChecklist fails when the slots do not cover the whole runtime", () => {
  const report = runStaticAmbientChecklist({
    slots: [{ slotId: "img-0001", startMs: 0, endMs: 50_000, imagePath: "/a/img-0001.png" }],
    timelineEndMs: 120_000,
    probe: () => ({ width: 1920, height: 1080, format: "png" })
  });

  assert.equal(report.ok, false);
  assert.ok(report.failures.some(f => f.check === "timeline_coverage"));
});

test("runStaticAmbientChecklist passes a complete plan and records what it checked", () => {
  const report = runStaticAmbientChecklist({
    slots: [
      { slotId: "img-0001", startMs: 0, endMs: 60_000, imagePath: "/a/img-0001.png" },
      { slotId: "img-0002", startMs: 60_000, endMs: 120_000, imagePath: "/a/img-0002.png" }
    ],
    timelineEndMs: 120_000,
    probe: () => ({ width: 1920, height: 1080, format: "png" })
  });

  assert.equal(report.ok, true);
  assert.deepEqual(report.failures, []);
  assert.ok(report.passedChecks.includes("file_exists"));
  assert.ok(report.passedChecks.includes("min_resolution"));
  assert.ok(report.passedChecks.includes("timeline_coverage"));
  assert.equal(report.slotCount, 2);
});

test("runStaticAmbientChecklist refuses to pass an empty plan", () => {
  const report = runStaticAmbientChecklist({ slots: [], timelineEndMs: 60_000, probe: () => null });
  assert.equal(report.ok, false);
  assert.ok(report.failures.some(f => f.check === "slots_present"));
});

// ---- Flow retry policy (N-fix) ----
// The first live run generated only 3 of 52 images. Flow itself worked — the failures
// were the runner's: a per-slot 60s pacer raises FLOW_RATE_LIMITED carrying the time the
// slot frees up, and the runner treated that as a permanent failure for the image instead
// of moving to another account or waiting.

test("planFlowRetry moves to another account slot when one is rate limited", () => {
  const decision = planFlowRetry({
    error: { code: "FLOW_RATE_LIMITED", nextAllowedAtMs: 10_000 },
    triedSlotIds: ["flow-profile"],
    slotCount: 6,
    nowMs: 0
  });

  assert.equal(decision.action, "other-slot");
});

test("planFlowRetry waits for the EARLIEST free slot once every account is rate limited", () => {
  // Every slot reports its own release time. Waiting on the last one tried (the latest)
  // wastes minutes when another account frees up sooner.
  const decision = planFlowRetry({
    error: { code: "FLOW_RATE_LIMITED", nextAllowedAtMs: 90_000 },
    releaseTimesMs: [90_000, 45_000, 60_000],
    triedSlotIds: ["a", "b", "c"],
    slotCount: 3,
    nowMs: 15_000
  });

  assert.equal(decision.action, "wait");
  assert.equal(decision.waitMs, 30_000, "45s release minus 15s now — the soonest slot");
});

test("planFlowRetry caps how long it will block on a cooldown", () => {
  const decision = planFlowRetry({
    error: { code: "FLOW_RATE_LIMITED", nextAllowedAtMs: 60 * 60_000 },
    releaseTimesMs: [60 * 60_000],
    triedSlotIds: ["a"],
    slotCount: 1,
    nowMs: 0,
    maxWaitMs: 120_000
  });

  assert.equal(decision.action, "give-up", "an hour-long cooldown is not worth blocking on");
});

test("planFlowRetry tolerates the multi-minute cooldowns a 6-account rotation actually produces", () => {
  // Measured live: hitting all six slots in seconds puts every one ~3 minutes out. A 150s
  // cap made all 49 remaining images give up instantly.
  const decision = planFlowRetry({
    error: { code: "FLOW_RATE_LIMITED", nextAllowedAtMs: 200_000 },
    releaseTimesMs: [200_000, 195_000],
    triedSlotIds: ["a", "b"],
    slotCount: 2,
    nowMs: 0
  });

  assert.equal(decision.action, "wait");
  assert.equal(decision.waitMs, 195_000);
});

test("planFlowRetry retries a hard failure on a different slot, then gives up", () => {
  const first = planFlowRetry({
    error: { code: "FLOW_BRIDGE_EXIT_1" },
    triedSlotIds: ["a"],
    slotCount: 3,
    nowMs: 0
  });
  assert.equal(first.action, "other-slot");

  const last = planFlowRetry({
    error: { code: "FLOW_BRIDGE_EXIT_1" },
    triedSlotIds: ["a", "b", "c"],
    slotCount: 3,
    nowMs: 0
  });
  assert.equal(last.action, "give-up", "every slot has been tried");
});

test("planFlowRetry never blocks when a rate limit carries no release time", () => {
  const decision = planFlowRetry({
    error: { code: "FLOW_RATE_LIMITED" },
    triedSlotIds: ["a"],
    slotCount: 1,
    nowMs: 0
  });
  assert.equal(decision.action, "give-up");
});

// The provider returns a job-relative outputPath ("assets/images/img-0001.png"). Storing it
// verbatim made existsSync fail from the process cwd, so images that had really been
// generated were reported missing by the QA gate and ignored by assembly.
test("resolveGeneratedImagePath anchors a relative provider path to the job directory", () => {
  const abs = resolveGeneratedImagePath("C:/jobs/book-1", "assets/images/img-0001.png");
  assert.match(abs.split("\\").join("/"), /^C:\/jobs\/book-1\/assets\/images\/img-0001\.png$/);
});

test("resolveGeneratedImagePath leaves an absolute provider path alone", () => {
  const abs = resolveGeneratedImagePath("C:/jobs/book-1", "D:/elsewhere/img.png");
  assert.equal(abs.split("\\").join("/"), "D:/elsewhere/img.png");
});

// ---- prompt diversity (operator feedback) ----
// The first 52 prompts for a book that circles the globe — London, Suez, Bombay, an Indian
// jungle, Hong Kong, Yokohama, San Francisco, the prairie, New York — came out as
// "dimly lit Victorian study" over and over: night in 52/52, "dimly" in 27, "Victorian"
// in 21. The style tail was forcing nighttime onto every scene and the model was given no
// idea where in the world the chapter was.

test("AMBIENT_STYLE_SUFFIX does not force a time of day onto every image", () => {
  assert.ok(!/night/i.test(AMBIENT_STYLE_SUFFIX), `style tail still forces night: ${AMBIENT_STYLE_SUFFIX}`);
  // The sleep-appropriate part must stay.
  assert.match(AMBIENT_STYLE_SUFFIX, /muted low-contrast/);
  assert.match(AMBIENT_STYLE_SUFFIX, /no people/);
  assert.match(AMBIENT_STYLE_SUFFIX, /no text/);
});

test("buildLocalPromptRequest passes the chapter title so the model knows where it is", () => {
  const req = buildLocalPromptRequest({
    excerpt: "그는 조용히 고개를 끄덕였다.",
    chapterTitle: "CHAPTER XIII. IN WHICH PASSEPARTOUT RECEIVES A NEW PROOF",
    bookTitle: "80일간의 세계 일주"
  });

  assert.ok(req.prompt.includes("PASSEPARTOUT RECEIVES A NEW PROOF"));
  assert.ok(req.prompt.includes("80일간의 세계 일주"));
});

test("buildLocalPromptRequest tells the model to name the place and vary the setting", () => {
  const req = buildLocalPromptRequest({ excerpt: "…", previousPrompt: "a dimly lit Victorian study at night" });

  assert.match(req.system, /place|location|geograph/i, "must ask for a specific place");
  assert.ok(/vary|differ|repeat/i.test(req.system + req.prompt), "must discourage repeating the previous setting");
  assert.ok(req.prompt.includes("a dimly lit Victorian study at night"), "the previous setting must be shown to avoid");
});

test("buildLocalPromptRequest still works with no chapter context", () => {
  const req = buildLocalPromptRequest({ excerpt: "조용한 밤입니다." });
  assert.ok(req.prompt.includes("조용한 밤입니다."));
  assert.equal(req.options.temperature, 0);
});

test("sanitizeImagePrompt keeps a daytime setting instead of overriding it with night", () => {
  const cleaned = sanitizeImagePrompt("a sunlit Bombay harbour at midday with fishing boats");
  assert.ok(/midday|sunlit/i.test(cleaned), `daytime detail was lost: ${cleaned}`);
  assert.ok(!/nighttime mood/i.test(cleaned), `night was forced back on: ${cleaned}`);
});

test("a rewritten prompt invalidates the image that was generated from the old one", () => {
  // Prompts were regenerated after the diversity fix, but the runner kept each slot's
  // existing imagePath — so slots would have shipped a picture of a dimly lit study under
  // a prompt that now describes the Suez Canal at midday.
  const decision = planImageReuse({
    slot: { slotId: "img-0001", prompt: "the Suez Canal at midday", promptHash: "new" },
    prior: { slotId: "img-0001", prompt: "a dimly lit Victorian study", promptHash: "old", imagePath: "/a/img-0001.png" }
  });

  assert.equal(decision.keepImage, false);
  assert.equal(decision.imagePath, null);
});

test("an unchanged prompt keeps its image so a partial Flow run resumes", () => {
  const decision = planImageReuse({
    slot: { slotId: "img-0001", prompt: "the Suez Canal at midday", promptHash: "same" },
    prior: { slotId: "img-0001", prompt: "the Suez Canal at midday", promptHash: "same", imagePath: "/a/img-0001.png" }
  });

  assert.equal(decision.keepImage, true);
  assert.equal(decision.imagePath, "/a/img-0001.png");
});

test("planImageReuse handles a slot with no prior run", () => {
  const decision = planImageReuse({ slot: { slotId: "img-0009", promptHash: "x" }, prior: null });
  assert.equal(decision.keepImage, false);
  assert.equal(decision.imagePath, null);
});

// ---- silhouettes with fixed outlines (operator decision: option B) ----
// Faces are never rendered, so identity reduces to OUTLINE: height, coat length, headwear,
// what they carry. Those are describable in text, so each recurring character gets a fixed
// deterministic outline that is re-injected into every prompt they appear in — the same
// trick differentiation-allocator uses for the creative profiles.

test("assignSilhouetteProfiles gives each character a distinct, stable outline", () => {
  const chars = [{ characterId: "fogg" }, { characterId: "passepartout" }, { characterId: "fix" }];

  const a = assignSilhouetteProfiles({ characters: chars });
  const b = assignSilhouetteProfiles({ characters: chars });

  assert.deepEqual(a, b, "assignment must be deterministic across runs");
  assert.equal(Object.keys(a).length, 3);
  const outlines = Object.values(a);
  assert.equal(new Set(outlines).size, 3, "no two characters may share an outline");
  for (const o of outlines) {
    assert.ok(o.length > 0);
    assert.ok(!/face|portrait/i.test(o), `an outline must not describe a face: ${o}`);
  }
});

test("assignSilhouetteProfiles stays stable when a new character joins later", () => {
  const before = assignSilhouetteProfiles({ characters: [{ characterId: "fogg" }, { characterId: "fix" }] });
  const after = assignSilhouetteProfiles({
    characters: [{ characterId: "fogg" }, { characterId: "fix" }, { characterId: "aouda" }]
  });

  assert.equal(after.fogg, before.fogg, "an existing character's outline must not shift");
  assert.equal(after.fix, before.fix);
});

test("buildStyleSuffix forbids people entirely, or restricts them to distant silhouettes", () => {
  const none = buildStyleSuffix({ allowSilhouettes: false });
  assert.match(none, /no people/);

  const sil = buildStyleSuffix({ allowSilhouettes: true });
  assert.ok(!/no people/.test(sil), "figures are allowed in this mode");
  assert.match(sil, /no faces/i, "faces stay forbidden even when figures are allowed");
  assert.match(sil, /tiny|small/i, "scale must be constrained");
  assert.match(sil, /far|distant|background/i, "figures must stay in the background");
  assert.match(sil, /behind/i, "back-facing only");
});

test("sanitizeImagePrompt keeps silhouettes when they are allowed but still strips faces", () => {
  const cleaned = sanitizeImagePrompt(
    "two distant silhouettes on a ship deck, a close-up portrait of a man's face at dawn",
    { allowSilhouettes: true }
  );

  assert.match(cleaned, /silhouette/i, "silhouettes must survive");
  assert.ok(!/portrait|face/i.test(cleaned.replace(buildStyleSuffix({ allowSilhouettes: true }), "")), cleaned);
});

test("sanitizeImagePrompt still removes every figure when silhouettes are off", () => {
  const cleaned = sanitizeImagePrompt("a man walking through a moonlit garden", { allowSilhouettes: false });
  const described = cleaned.replace(`, ${buildStyleSuffix({ allowSilhouettes: false })}`, "");
  assert.ok(!/\bman\b/i.test(described), described);
});

test("enforceSilhouetteAnchors re-injects an outline the model dropped", () => {
  const out = enforceSilhouetteAnchors(
    "a foggy London street at dusk, gas lamps glowing",
    ["a tall figure in a long dark frock coat and top hat"]
  );

  assert.ok(out.includes("long dark frock coat"), out);
  assert.ok(out.startsWith("a foggy London street at dusk"), "the scene stays the subject");
});

test("enforceSilhouetteAnchors does not duplicate an outline the model already used", () => {
  const anchor = "a tall figure in a long dark frock coat and top hat";
  const out = enforceSilhouetteAnchors(`a quiet platform with ${anchor} waiting`, [anchor]);
  assert.equal(out.split("frock coat").length - 1, 1);
});

test("enforceSilhouetteAnchors is a no-op with no characters in the slot", () => {
  const scene = "an empty desert at noon";
  assert.equal(enforceSilhouetteAnchors(scene, []), scene);
});

test("charactersInSlot reports who is speaking during a slot's window", () => {
  const timeline = [
    { startMs: 0, endMs: 5000, speaker: "narrator", speakerNameKo: "나레이션" },
    { startMs: 5000, endMs: 9000, speaker: "fogg", speakerNameKo: "필리어스 포그" },
    { startMs: 9000, endMs: 12000, speaker: "fix", speakerNameKo: "픽스" },
    { startMs: 20000, endMs: 25000, speaker: "passepartout", speakerNameKo: "파스파르투" }
  ];

  const who = charactersInSlot({ timeline, startMs: 4000, endMs: 13000 });
  assert.deepEqual(who, ["fogg", "fix"]);
  assert.deepEqual(charactersInSlot({ timeline, startMs: 0, endMs: 4000 }), [], "narration-only slots have nobody");
});

test("assignSilhouetteProfiles respects gender so a Victorian gentleman is not given a shawl", () => {
  const profiles = assignSilhouetteProfiles({
    characters: [
      { characterId: "fogg", gender: "male" },
      { characterId: "aouda", gender: "female" }
    ]
  });

  assert.ok(!/shawl|chima/i.test(profiles.fogg), `male outline picked up a female garment: ${profiles.fogg}`);
  assert.ok(profiles.aouda.length > 0);
  assert.notEqual(profiles.fogg, profiles.aouda);
});

test("assignSilhouetteProfiles keeps outlines distinct within a large single-gender cast", () => {
  const characters = Array.from({ length: 8 }, (_, i) => ({ characterId: `c${i}`, gender: "male" }));
  const profiles = assignSilhouetteProfiles({ characters });

  const outlines = Object.values(profiles);
  assert.equal(outlines.length, 8);
  assert.equal(new Set(outlines).size, 8, "eight men must still get eight different outlines");
});

test("buildLocalPromptRequest actually hands the silhouette outlines to the model", () => {
  // The hints were computed but left out of the prompt template, so the model never saw
  // them and the outlines only appeared because enforceSilhouetteAnchors bolted them on.
  const req = buildLocalPromptRequest({
    excerpt: "그들은 항구에 도착했다.",
    silhouetteHints: [{ name: "포그", outline: "a tall figure in a long dark frock coat and a top hat carrying a walking cane" }]
  });

  assert.ok(req.prompt.includes("a tall figure in a long dark frock coat"), req.prompt);
  assert.match(req.system, /figure/i, "the system prompt must acknowledge figures are permitted");
});

// The first live batch showed the outline detail was being read as the SUBJECT: a
// caped-greatcoat figure filled the centre of the frame and a second stood mid-ground
// facing the camera, despite "small in frame" sitting in the style tail. Scale has to be
// stated where the figures are introduced, not appended after everything else.
test("the figure clause leads with scale so outlines are not read as the subject", () => {
  const req = buildLocalPromptRequest({
    excerpt: "…",
    silhouetteHints: [{ name: "포그", outline: "a tall figure in a long dark frock coat and a top hat" }]
  });

  const clause = req.prompt.slice(req.prompt.search(/Tiny distant background figures/i));
  assert.match(clause, /tiny|small|far|distant/i, "scale must be stated up front");
  assert.match(clause, /background/i);
  assert.match(req.system, /background element|not the subject|never the subject/i);
});

test("enforceSilhouetteAnchors states the scale when it re-injects an outline", () => {
  const out = enforceSilhouetteAnchors("a foggy quay at dawn", ["a tall figure in a long coat"]);
  assert.match(out, /tiny|small|far|distant/i, out);
  assert.match(out, /background|distance/i, out);
});

// Prompts were cached on excerpt + chapter + outlines only, so rewording the template
// itself changed nothing: after tightening the figure-scale wording, all 45 prompts came
// back "reused" with the old text. The cache key has to cover the recipe too.
test("PROMPT_RECIPE_VERSION is part of what identifies a prompt", () => {
  assert.equal(typeof PROMPT_RECIPE_VERSION, "string");
  assert.ok(PROMPT_RECIPE_VERSION.length > 0);

  const a = buildPromptCacheKey({ excerpt: "x", chapterTitle: "c", bookTitle: "b", outlines: ["o"] });
  const b = buildPromptCacheKey({ excerpt: "x", chapterTitle: "c", bookTitle: "b", outlines: ["o"] });
  assert.equal(a, b, "same inputs and same recipe must be stable");

  const changed = buildPromptCacheKey({ excerpt: "x", chapterTitle: "c", bookTitle: "b", outlines: ["o"], recipeVersion: "different" });
  assert.notEqual(a, changed, "a new recipe must invalidate cached prompts");
});

test("buildPromptCacheKey separates people-mode from silhouette-mode", () => {
  const none = buildPromptCacheKey({ excerpt: "x", outlines: [] });
  const withFig = buildPromptCacheKey({ excerpt: "x", outlines: ["a tall figure"] });
  assert.notEqual(none, withFig);
});

test("enforceSilhouetteAnchors guarantees scale even when the model already wrote the outline", () => {
  // 5 of 30 prompts listed the figures without any scale word, because nothing was
  // "missing" so no anchor was appended — and those are exactly the ones that render a
  // figure filling the frame.
  const outline = "a tall figure in a long dark frock coat";
  const out = enforceSilhouetteAnchors(`a London street at dusk with ${outline} walking`, [outline]);

  assert.match(out, /tiny|small|far|distant/i, `no scale constraint: ${out}`);
  assert.equal(out.split("frock coat").length - 1, 1, "must not duplicate the outline");
});

test("enforceSilhouetteAnchors leaves an already-scaled prompt alone", () => {
  const outline = "a tall figure in a long dark frock coat";
  const scene = `a London street at dusk, tiny and far away, ${outline} seen from behind`;
  assert.equal(enforceSilhouetteAnchors(scene, [outline]), scene);
});

// ffprobe prints fields in ITS OWN order, not the order they were requested: asking for
// width,height,codec_name yields codec_name first. Parsing by position therefore read
// width=NaN and format="768", failing format + min_resolution for all 45 images that were
// in fact fine.
test("parseFfprobeImageInfo reads fields by name, not by position", () => {
  const info = parseFfprobeImageInfo(JSON.stringify({
    streams: [{ codec_name: "mjpeg", width: 1376, height: 768 }]
  }));

  assert.equal(info.width, 1376);
  assert.equal(info.height, 768);
  assert.equal(info.format, "jpg", "mjpeg is how ffprobe reports a JPEG still");
});

test("parseFfprobeImageInfo normalises png and returns null for unusable output", () => {
  const png = parseFfprobeImageInfo(JSON.stringify({ streams: [{ codec_name: "png", width: 1920, height: 1080 }] }));
  assert.deepEqual(png, { width: 1920, height: 1080, format: "png" });

  assert.equal(parseFfprobeImageInfo("not json"), null);
  assert.equal(parseFfprobeImageInfo(JSON.stringify({ streams: [] })), null);
});

test("a 1376x768 Flow render passes the resolution gate", () => {
  const report = runStaticAmbientChecklist({
    slots: [{ slotId: "img-0001", startMs: 0, endMs: 60_000, imagePath: "/a/1.png" }],
    timelineEndMs: 60_000,
    probe: () => ({ width: 1376, height: 768, format: "jpg" })
  });
  assert.equal(report.ok, true, JSON.stringify(report.failures));
});
