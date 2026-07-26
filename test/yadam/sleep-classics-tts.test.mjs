import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { splitScriptIntoTtsScenes, generateAudioTimeline, MAX_TTS_CHAR_LIMIT, buildSilenceTrimFilter, SENTENCE_SILENCE_SEC, CONTINUATION_SILENCE_SEC, sceneAudioKey, planSceneReuse, listStaleSceneFiles } from "../../scripts/lib/yadam/sleep-tts-utils.mjs";

test("splitScriptIntoTtsScenes splits script segments deterministically on sentence boundaries", () => {
  const scriptJson = [
    { segmentId: "intro", chunkId: "intro", text: "안녕하세요. 오디오북 수면 낭독입니다. 편안한 밤 되세요." },
    { segmentId: "ch01", chunkId: "ch01", text: "첫 번째 문장입니다. 두 번째 문장입니다!" }
  ];

  const scenes = splitScriptIntoTtsScenes(scriptJson);
  assert.ok(Array.isArray(scenes));
  assert.ok(scenes.length >= 2);
  assert.equal(scenes[0].segmentId, "intro");
  assert.ok(scenes[0].text.includes("안녕하세요"));
});

test("generateAudioTimeline builds audio-timeline.json structure with exact timings", () => {
  const scenes = [
    { sceneId: "scene-0001", segmentId: "intro", text: "테스트 문장입니다.", durationSec: 4.5 },
    { sceneId: "scene-0002", segmentId: "ch01", text: "다음 문장입니다.", durationSec: 5.0 }
  ];

  const timeline = generateAudioTimeline({ scenes, silenceSec: 0.6 });
  assert.equal(timeline.length, 2);
  assert.equal(timeline[0].startMs, 0);
  assert.equal(timeline[0].endMs, 4500);
  assert.equal(timeline[1].startMs, 5100);
  assert.equal(timeline[1].endMs, 10100);
});

test("splitScriptIntoTtsScenes enforces MAX_TTS_CHAR_LIMIT on unpunctuated blocks (ONNX overflow fix)", () => {
  // Reproduction of exports/sleep-classics-gutenberg-103-120min-part1 scene-0009:
  // a Table-of-Contents block with newline-separated lines but no sentence punctuation.
  const tocLines = Array.from({ length: 39 }, (_, i) =>
    `제${i + 1}장 이야기가 끝없이 이어지고 등장인물들이 계속해서 새로운 모험을 떠나는 아주 긴 챕터 제목입니다`
  );
  const tocText = `차례\n\n${tocLines.join("\n")}`;
  assert.ok(tocText.length > MAX_TTS_CHAR_LIMIT * 5, "fixture should be much longer than the limit");

  const scriptJson = [{ segmentId: "gutenberg-103:ch0000", chunkId: "chunk", text: tocText }];
  const scenes = splitScriptIntoTtsScenes(scriptJson);

  assert.ok(scenes.length > 1, "should be split into multiple scenes");
  for (const sc of scenes) {
    assert.ok(sc.text.length <= MAX_TTS_CHAR_LIMIT, `${sc.sceneId} exceeds limit: ${sc.text.length} chars`);
    assert.ok(sc.text.trim().length > 0, "no empty chunks");
  }
  // First chunk of a sentence is not a continuation; subsequent forced chunks are.
  assert.equal(scenes[0].isContinuation, false);
  assert.ok(scenes.some(sc => sc.isContinuation === true), "expects at least one forced-split continuation chunk");
});

test("splitScriptIntoTtsScenes hard-slices pathological text with no spaces or punctuation", () => {
  const noBoundaries = "가".repeat(500); // single unbroken run, no spaces/newlines/punctuation
  const scriptJson = [{ segmentId: "x", chunkId: "x", text: noBoundaries }];
  const scenes = splitScriptIntoTtsScenes(scriptJson);

  assert.ok(scenes.length >= 3);
  for (const sc of scenes) {
    assert.ok(sc.text.length <= MAX_TTS_CHAR_LIMIT);
  }
  assert.equal(scenes.map(s => s.text).join(""), noBoundaries);
});

test("generateAudioTimeline shortens silence before forced-split continuation chunks", () => {
  const scenes = [
    { sceneId: "scene-0001", segmentId: "s", text: "첫 부분", durationSec: 2.0, isContinuation: false },
    { sceneId: "scene-0002", segmentId: "s", text: "이어지는 부분", durationSec: 2.0, isContinuation: true },
    { sceneId: "scene-0003", segmentId: "s", text: "다음 문장", durationSec: 2.0, isContinuation: false }
  ];

  const timeline = generateAudioTimeline({ scenes, silenceSec: 0.6, continuationSilenceSec: 0.15 });
  // gap after scene-0001 (before a continuation chunk) should be the short 0.15s gap
  assert.equal(timeline[1].startMs, timeline[0].endMs + 150);
  // gap after scene-0002 (before a non-continuation, real sentence boundary) should be the full 0.6s gap
  assert.equal(timeline[2].startMs, timeline[1].endMs + 600);
});

// ---- pacing (M2) ----
// Supertonic pads every synthesized clip with ~0.55s of head and ~0.6s of tail silence
// (measured with ffmpeg silencedetect on gutenberg-103). Across 431 scenes that is ~8 min
// of dead air on top of the planned gaps, and it is the main reason the narration dragged.

test("buildSilenceTrimFilter trims both ends and keeps a small onset guard", () => {
  const filter = buildSilenceTrimFilter();

  const passes = filter.split(",areverse");
  assert.equal(filter.split("silenceremove").length - 1, 2, "head pass + reversed tail pass");
  assert.ok(filter.endsWith("areverse"), "clip must be restored to forward order");
  assert.ok(filter.includes("start_threshold=-45dB"));
  assert.ok(filter.includes("start_silence=0.030"), "never clip the consonant onset");
  assert.ok(filter.includes("detection=peak"));
  assert.equal(passes[0], passes[1].replace(/^,/, ""), "both passes use identical settings");
});

test("buildSilenceTrimFilter accepts overrides", () => {
  const filter = buildSilenceTrimFilter({ thresholdDb: -50, keepMs: 10 });
  assert.ok(filter.includes("start_threshold=-50dB"));
  assert.ok(filter.includes("start_silence=0.010"));
});

test("generateAudioTimeline defaults to sleep pacing with a near-zero continuation gap", () => {
  assert.equal(SENTENCE_SILENCE_SEC, 0.6);
  assert.equal(CONTINUATION_SILENCE_SEC, 0.05);

  const scenes = [
    { sceneId: "scene-0001", segmentId: "s", text: "첫 부분", durationSec: 2.0, isContinuation: false },
    { sceneId: "scene-0002", segmentId: "s", text: "이어지는 부분", durationSec: 2.0, isContinuation: true },
    { sceneId: "scene-0003", segmentId: "s", text: "다음 문장", durationSec: 2.0, isContinuation: false }
  ];

  const timeline = generateAudioTimeline({ scenes });
  assert.equal(timeline[1].startMs - timeline[0].endMs, 50, "mid-sentence fragments rejoin almost seamlessly");
  assert.equal(timeline[2].startMs - timeline[1].endMs, 600, "sentence boundaries keep the slow sleep pause");
});

// ---- resume + stale-artifact pruning (M4) ----
// exports/.../audio held 2,513 WAVs while the timeline referenced only 431: every re-run
// left the previous run's clips behind. Resuming therefore has to prove a clip belongs to
// the current script before reusing it, and orphans have to be swept.

test("sceneAudioKey changes when the text or any synthesis parameter changes", () => {
  const base = { text: "조용한 밤입니다.", voice: "F3", speed: 0.9, totalStep: 8 };
  const key = sceneAudioKey(base);

  assert.match(key, /^[a-f0-9]{16}$/);
  assert.equal(sceneAudioKey({ ...base }), key, "same inputs are stable across runs");
  assert.notEqual(sceneAudioKey({ ...base, text: "다른 문장입니다." }), key);
  assert.notEqual(sceneAudioKey({ ...base, voice: "M1" }), key);
  assert.notEqual(sceneAudioKey({ ...base, speed: 1.0 }), key);
  assert.notEqual(sceneAudioKey({ ...base, totalStep: 16 }), key);
});

test("planSceneReuse reuses only clips whose key still matches the current script", () => {
  const scenes = [
    { sceneId: "scene-0001", key: "aaaa" },
    { sceneId: "scene-0002", key: "bbbb" },
    { sceneId: "scene-0003", key: "cccc" }
  ];
  const index = {
    "scene-0001": { key: "aaaa", durationSec: 3.5 },  // unchanged -> reuse
    "scene-0002": { key: "OLD!", durationSec: 9.9 },  // text edited -> resynthesize
    "scene-0003": { key: "cccc", durationSec: 2.0 }   // wav deleted -> resynthesize
  };

  const plan = planSceneReuse({
    scenes,
    index,
    wavExists: id => id !== "scene-0003"
  });

  assert.deepEqual(plan.reuse, [{ sceneId: "scene-0001", durationSec: 3.5 }]);
  assert.deepEqual(plan.synthesize, ["scene-0002", "scene-0003"]);
});

test("planSceneReuse ignores the whole index when forced", () => {
  const scenes = [{ sceneId: "scene-0001", key: "aaaa" }];
  const index = { "scene-0001": { key: "aaaa", durationSec: 3.5 } };
  const plan = planSceneReuse({ scenes, index, wavExists: () => true, force: true });
  assert.deepEqual(plan.reuse, []);
  assert.deepEqual(plan.synthesize, ["scene-0001"]);
});

test("listStaleSceneFiles finds clips left behind by earlier runs", () => {
  const stale = listStaleSceneFiles({
    existingFiles: ["scene-0001.wav", "scene-0002.wav", "scene-0003.wav", "scene-0003.txt", "concat.txt", "notes.md"],
    keepSceneIds: ["scene-0001", "scene-0002"]
  });

  assert.deepEqual(stale.sort(), ["scene-0003.txt", "scene-0003.wav"]);
});

test("listStaleSceneFiles keeps non-scene bookkeeping files", () => {
  const stale = listStaleSceneFiles({
    existingFiles: ["concat.txt", ".gaps", "scene-0009.wav"],
    keepSceneIds: []
  });
  assert.deepEqual(stale, ["scene-0009.wav"]);
});

// ---- speaker attribution (M3) ----
// Attribution used to be a substring search over the whole list, first match wins. Short
// lines that several characters share ("네.", "그래.") were therefore always spoken by
// whichever character happened to appear first in the list.

test("splitScriptIntoTtsScenes assigns repeated short lines to the right speaker in order", () => {
  const scriptJson = [{
    segmentId: "ch01",
    chunkId: "ch01",
    text: '“네.” 그가 답했다. “정말 그렇군요.” 그녀가 말했다. “네.” 그녀가 다시 말했다.'
  }];
  const speakerData = {
    characters: [
      { characterId: "c1", nameKo: "석주", gender: "male" },
      { characterId: "c2", nameKo: "판술", gender: "female" }
    ],
    characterVoiceMap: { c1: "M2", c2: "F1" },
    attributions: [
      { id: "d0001", characterId: "c1", quote: "네.", fullQuoteText: "“네.”" },
      { id: "d0002", characterId: "c2", quote: "정말 그렇군요.", fullQuoteText: "“정말 그렇군요.”" },
      { id: "d0003", characterId: "c2", quote: "네.", fullQuoteText: "“네.”" }
    ]
  };

  const scenes = splitScriptIntoTtsScenes(scriptJson, MAX_TTS_CHAR_LIMIT, speakerData);
  const quoted = scenes.filter(s => s.speaker !== "narrator");

  assert.equal(quoted.length, 3);
  assert.deepEqual(quoted.map(s => s.speaker), ["c1", "c2", "c2"]);
  assert.deepEqual(quoted.map(s => s.voiceId), ["M2", "F1", "F1"]);
});

test("splitScriptIntoTtsScenes is unaffected by the order attributions come back in", () => {
  const scriptJson = [{ segmentId: "ch01", chunkId: "ch01", text: '“네.” 그가 답했다. “네.” 그녀가 답했다.' }];
  const shuffled = {
    characters: [
      { characterId: "c1", nameKo: "석주", gender: "male" },
      { characterId: "c2", nameKo: "판술", gender: "female" }
    ],
    characterVoiceMap: { c1: "M2", c2: "F1" },
    // The attribution model returns a JSON array; nothing guarantees document order.
    attributions: [
      { id: "d0002", characterId: "c2", quote: "네.", fullQuoteText: "“네.”" },
      { id: "d0001", characterId: "c1", quote: "네.", fullQuoteText: "“네.”" }
    ]
  };

  const quoted = splitScriptIntoTtsScenes(scriptJson, MAX_TTS_CHAR_LIMIT, shuffled).filter(s => s.speaker !== "narrator");
  assert.deepEqual(quoted.map(s => s.speaker), ["c1", "c2"]);
});

test("splitScriptIntoTtsScenes falls back to the narrator for unattributed quotes", () => {
  const scriptJson = [{ segmentId: "ch01", chunkId: "ch01", text: '“모르는 대사입니다.” 그가 말했다.' }];
  const speakerData = {
    characters: [{ characterId: "c1", nameKo: "석주", gender: "male" }],
    characterVoiceMap: { c1: "M2" },
    attributions: [{ id: "d0001", characterId: "c1", quote: "다른 대사", fullQuoteText: "“다른 대사”" }]
  };

  const scenes = splitScriptIntoTtsScenes(scriptJson, MAX_TTS_CHAR_LIMIT, speakerData);
  assert.ok(scenes.every(s => s.speaker === "narrator"), "an unmatched quote must not steal a voice");
});

test("splitScriptIntoTtsScenes never spends one attribution on two quotes", () => {
  const scriptJson = [{ segmentId: "ch01", chunkId: "ch01", text: '“같은 말.” 하고 그가 말했다. “같은 말.” 하고 또 말했다.' }];
  const speakerData = {
    characters: [{ characterId: "c1", nameKo: "석주", gender: "male" }],
    characterVoiceMap: { c1: "M2" },
    attributions: [{ id: "d0001", characterId: "c1", quote: "같은 말.", fullQuoteText: "“같은 말.”" }]
  };

  const quoted = splitScriptIntoTtsScenes(scriptJson, MAX_TTS_CHAR_LIMIT, speakerData).filter(s => s.speaker !== "narrator");
  assert.equal(quoted.length, 1, "only the quote that actually has an attribution gets a voice");
});

test("splitScriptIntoTtsScenes voices quotes that span more than one sentence", () => {
  // Sentence-splitting before quote-splitting tore multi-sentence dialogue in half, so
  // neither half looked like a quote and both fell back to the narrator. On the
  // gutenberg-103 export 86 of 300 extracted quotes were multi-sentence.
  const scriptJson = [{
    segmentId: "ch01",
    chunkId: "ch01",
    text: '그가 문을 열었다. “안녕하세요. 오늘은 늦었군요. 들어오시죠.” 그녀는 고개를 끄덕였다.'
  }];
  const speakerData = {
    characters: [{ characterId: "c1", nameKo: "석주", gender: "male" }],
    characterVoiceMap: { c1: "M2" },
    attributions: [{ id: "d0001", characterId: "c1", quote: "안녕하세요. 오늘은 늦었군요. 들어오시죠.", fullQuoteText: "“안녕하세요. 오늘은 늦었군요. 들어오시죠.”" }]
  };

  const scenes = splitScriptIntoTtsScenes(scriptJson, MAX_TTS_CHAR_LIMIT, speakerData);
  const voiced = scenes.filter(s => s.speaker === "c1");

  assert.ok(voiced.length >= 1, "the multi-sentence quote must get its character voice");
  assert.ok(voiced.every(s => s.voiceId === "M2"));
  assert.ok(voiced.map(s => s.text).join(" ").includes("들어오시죠"), "the whole quote stays with the character");
  assert.ok(scenes.some(s => s.speaker === "narrator" && s.text.includes("그가 문을 열었다")));
  assert.ok(scenes.some(s => s.speaker === "narrator" && s.text.includes("고개를 끄덕였다")));
});
