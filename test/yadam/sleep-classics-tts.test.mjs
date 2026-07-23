import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { splitScriptIntoTtsScenes, generateAudioTimeline } from "../../scripts/lib/yadam/sleep-tts-utils.mjs";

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
