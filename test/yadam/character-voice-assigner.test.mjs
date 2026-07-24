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
