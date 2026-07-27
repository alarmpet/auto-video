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
  resolveGeneratedImagePath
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
