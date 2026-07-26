import { test } from "node:test";
import assert from "node:assert/strict";
import { formatSrtTimestamp, generateSrtFromTimeline, escapeSrtPathForFfmpeg, buildAudioConcatPlan } from "../../scripts/lib/yadam/sleep-assemble-utils.mjs";

test("formatSrtTimestamp formats milliseconds into HH:MM:SS,mmm string", () => {
  assert.equal(formatSrtTimestamp(0), "00:00:00,000");
  assert.equal(formatSrtTimestamp(1500), "00:00:01,500");
  assert.equal(formatSrtTimestamp(3665123), "01:01:05,123");
});

test("generateSrtFromTimeline generates valid deterministic SRT captions string", () => {
  const timeline = [
    { startMs: 0, endMs: 4500, text: "첫 번째 구절입니다." },
    { startMs: 5100, endMs: 10100, text: "두 번째 구절입니다." }
  ];

  const srt = generateSrtFromTimeline(timeline);
  assert.ok(srt.includes("1\n00:00:00,000 --> 00:00:04,500\n첫 번째 구절입니다."));
  assert.ok(srt.includes("2\n00:00:05,100 --> 00:00:10,100\n두 번째 구절입니다."));
});

test("generateSrtFromTimeline prefixes multi-voice character lines with the speaker name", () => {
  const timeline = [
    { startMs: 0, endMs: 2000, text: "그는 조용히 걸었다.", speakerNameKo: "나레이션" },
    { startMs: 2100, endMs: 4000, text: "바로 이런 집을 찾고 있었어요!", speakerNameKo: "파스파르투" }
  ];

  const srt = generateSrtFromTimeline(timeline);
  assert.ok(srt.includes("그는 조용히 걸었다."));
  assert.ok(!srt.includes("[나레이션]"), "narrator lines stay unprefixed");
  assert.ok(srt.includes("[파스파르투] 바로 이런 집을 찾고 있었어요!"));
});

test("escapeSrtPathForFfmpeg escapes drive-letter colons and backslashes for the subtitles filter", () => {
  const escaped = escapeSrtPathForFfmpeg("C:\\Users\\petbl\\exports\\book\\captions.srt");
  assert.equal(escaped, "C\\:/Users/petbl/exports/book/captions.srt");
});

// ---- audio/subtitle drift (P0) ----
// The timeline reserves a silence gap between every scene, but `ffmpeg -f concat -c copy`
// used to splice the scene WAVs edge-to-edge, so the rendered audio was shorter than the
// timeline by the sum of every gap (measured: 4.24 min over a 431-scene, 108-min book) and
// the burned-in captions drifted ahead of the narration. The concat plan must materialise
// those gaps as real silence so audio length == timeline length.

test("buildAudioConcatPlan interleaves real silence for every timeline gap", () => {
  const timeline = [
    { sceneId: "scene-0001", durationMs: 4500, startMs: 0, endMs: 4500, wavPath: "/a/scene-0001.wav" },
    { sceneId: "scene-0002", durationMs: 5000, startMs: 5100, endMs: 10100, wavPath: "/a/scene-0002.wav" },
    { sceneId: "scene-0003", durationMs: 2000, startMs: 10250, endMs: 12250, wavPath: "/a/scene-0003.wav" }
  ];

  const plan = buildAudioConcatPlan(timeline);

  assert.deepEqual(plan.entries.map(e => e.kind), ["scene", "silence", "scene", "silence", "scene"]);
  assert.equal(plan.entries[1].durationMs, 600, "0.6s sentence gap becomes real silence");
  assert.equal(plan.entries[3].durationMs, 150, "0.15s continuation gap becomes real silence");
  assert.equal(plan.expectedDurationMs, 12250, "rendered audio must be exactly as long as the timeline");
  assert.deepEqual(plan.droppedSceneIds, []);
});

test("buildAudioConcatPlan keeps the timeline unchanged when every wav exists", () => {
  const timeline = [
    { sceneId: "scene-0001", durationMs: 4500, startMs: 0, endMs: 4500, wavPath: "/a/scene-0001.wav" },
    { sceneId: "scene-0002", durationMs: 5000, startMs: 5100, endMs: 10100, wavPath: "/a/scene-0002.wav" }
  ];

  const plan = buildAudioConcatPlan(timeline, { fileExists: () => true });

  assert.equal(plan.retimed, false);
  assert.deepEqual(plan.timeline.map(t => [t.startMs, t.endMs]), [[0, 4500], [5100, 10100]]);
});

test("buildAudioConcatPlan retimes the timeline when a scene wav is missing", () => {
  const timeline = [
    { sceneId: "scene-0001", durationMs: 4500, startMs: 0, endMs: 4500, wavPath: "/a/scene-0001.wav" },
    { sceneId: "scene-0002", durationMs: 5000, startMs: 5100, endMs: 10100, wavPath: "/a/scene-0002.wav" },
    { sceneId: "scene-0003", durationMs: 2000, startMs: 10700, endMs: 12700, wavPath: "/a/scene-0003.wav" }
  ];

  const plan = buildAudioConcatPlan(timeline, { fileExists: p => p !== "/a/scene-0002.wav" });

  assert.deepEqual(plan.droppedSceneIds, ["scene-0002"]);
  assert.equal(plan.retimed, true);
  assert.deepEqual(plan.entries.map(e => e.kind), ["scene", "silence", "scene"]);
  // scene-0003 moves up to right after the gap that followed scene-0001.
  assert.deepEqual(plan.timeline.map(t => [t.sceneId, t.startMs, t.endMs]), [
    ["scene-0001", 0, 4500],
    ["scene-0003", 5100, 7100]
  ]);
  assert.equal(plan.expectedDurationMs, 7100);
});

test("buildAudioConcatPlan drops scenes whose wavPath is null and never emits a trailing gap", () => {
  const timeline = [
    { sceneId: "scene-0001", durationMs: 1000, startMs: 0, endMs: 1000, wavPath: null },
    { sceneId: "scene-0002", durationMs: 2000, startMs: 1600, endMs: 3600, wavPath: "/a/scene-0002.wav" }
  ];

  const plan = buildAudioConcatPlan(timeline);

  assert.deepEqual(plan.droppedSceneIds, ["scene-0001"]);
  assert.deepEqual(plan.entries.map(e => e.kind), ["scene"]);
  assert.equal(plan.entries.at(-1).kind, "scene", "plan must not end on silence");
  assert.equal(plan.expectedDurationMs, 2000);
});

test("buildAudioConcatPlan returns an empty plan for an empty timeline", () => {
  const plan = buildAudioConcatPlan([]);
  assert.deepEqual(plan.entries, []);
  assert.equal(plan.expectedDurationMs, 0);
});
