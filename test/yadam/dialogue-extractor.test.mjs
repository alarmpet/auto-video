import { test } from "node:test";
import assert from "node:assert/strict";
import { extractDialogueFragments } from "../../scripts/lib/yadam/dialogue-extractor.mjs";

test("extractDialogueFragments extracts quotes and context window cleanly", () => {
  const scriptItems = [
    { segmentId: "seg1", text: "포그 씨가 파스파르투를 보며 말했다. “준비는 다 되었나?” 파스파르투는 고개를 숙였다." },
    { segmentId: "seg2", text: "픽스 형사가 중얼거렸다. 「이 사람이 진짜 은행 도둑인가?」 그리고 뒤를 밟았다." }
  ];

  const fragments = extractDialogueFragments(scriptItems);
  assert.equal(fragments.length, 2);

  assert.equal(fragments[0].fragmentId, "d0001");
  assert.equal(fragments[0].quote, "준비는 다 되었나?");
  assert.equal(fragments[0].contextBefore, "포그 씨가 파스파르투를 보며 말했다.");
  assert.equal(fragments[0].contextAfter, "파스파르투는 고개를 숙였다.");

  assert.equal(fragments[1].fragmentId, "d0002");
  assert.equal(fragments[1].quote, "이 사람이 진짜 은행 도둑인가?");
  assert.equal(fragments[1].contextBefore, "픽스 형사가 중얼거렸다.");
});

test("extractDialogueFragments returns empty array for essays with no quotes", () => {
  const scriptItems = [
    { segmentId: "seg1", text: "고요한 밤하늘에 별빛이 내려앉는 평화로운 마을이었다." }
  ];
  const fragments = extractDialogueFragments(scriptItems);
  assert.equal(fragments.length, 0);
});
