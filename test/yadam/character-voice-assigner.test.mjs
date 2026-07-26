import { test } from "node:test";
import assert from "node:assert/strict";
import { assignVoicesToCharacters, recommendVoiceMode } from "../../scripts/lib/yadam/character-voice-assigner.mjs";

test("assignVoicesToCharacters assigns distinct voices by gender without reusing narrator voice", () => {
  const characters = [
    { characterId: "fogg", gender: "male" },
    { characterId: "passepartout", gender: "male" },
    { characterId: "aouda", gender: "female" }
  ];

  const map = assignVoicesToCharacters({ characters, narratorVoiceId: "M1" });

  assert.equal(map.fogg, "M2");
  assert.equal(map.passepartout, "M3");
  assert.equal(map.aouda, "F1");
});

test("recommendVoiceMode correctly recommends multi mode when dialogue ratio >= 8% and count >= 6", () => {
  const fragments = Array(7).fill({ quote: "안녕하세요 이것은 긴 대사입니다." }); // ~140 chars
  const result = recommendVoiceMode({ fragments, totalScriptChars: 1000 });

  assert.equal(result.recommend, "multi");
  assert.ok(result.dialogueRatio >= 0.08);
});

test("recommendVoiceMode recommends single mode for low dialogue content", () => {
  const fragments = [{ quote: "네" }];
  const result = recommendVoiceMode({ fragments, totalScriptChars: 10000 });

  assert.equal(result.recommend, "single");
});

// The overflow pools used to hand out M6/M7/F6/F7 — ids the Supertonic engine rejects, so
// every character past the fourth was collapsed to M4/F4 at synthesis time anyway.
test("assignVoicesToCharacters only hands out voices the engine can synthesize", () => {
  const characters = Array.from({ length: 9 }, (_, i) => ({ characterId: `m${i}`, gender: "male" }));
  const map = assignVoicesToCharacters({ characters, narratorVoiceId: "M1" });

  const assigned = Object.values(map);
  assert.equal(assigned.length, 9);
  for (const v of assigned) {
    assert.ok(["M2", "M3", "M4", "M5"].includes(v), `${v} is not an engine voice (narrator M1 excluded)`);
  }
});

test("assignVoicesToCharacters cycles the pool instead of collapsing every overflow character", () => {
  const characters = Array.from({ length: 6 }, (_, i) => ({ characterId: `m${i}`, gender: "male" }));
  const map = assignVoicesToCharacters({ characters, narratorVoiceId: "M1" });

  assert.deepEqual(
    ["m0", "m1", "m2", "m3", "m4", "m5"].map(id => map[id]),
    ["M2", "M3", "M4", "M5", "M2", "M3"],
    "the 5th and 6th characters reuse the front of the pool rather than all becoming M4"
  );
});
