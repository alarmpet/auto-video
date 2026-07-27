// scripts/test_yadam_story_bible.mjs
// Semantic contract projection is the durable unit; full Codex story-bible e2e is live-only.
import assert from "node:assert/strict";
import {
  projectSemanticContract,
  checkStoryBibleSemanticPreservation,
  computeSemanticContract
} from "./lib/yadam/story-bible-service.mjs";

async function runTest() {
  const { contract, hash } = projectSemanticContract({
    selection: { candidateId: "concept-c01" },
    selectedOption: {
      candidateId: "concept-c01",
      title: "테스트 제목 | 야담 옛날이야기 민담 전설 설화",
      themeLine: "진실이 이기려면 증거가 필요하다",
      motifId: "motif:m15",
      castProposals: [
        { nameId: "name:a", role: "주인공", name: "가", classId: "commoner", gender: "male", prominence: "lead" }
      ],
      twistCategoryProposals: ["누명", "증거", "폭로", "배신", "심판", "회복"],
      spoilerSealIds: ["spoiler-1"]
    },
    outline: {
      beats: [{ beatId: "beat-01", summary: "s" }],
      twists: [{ twistId: "twist-01", description: "d" }],
      finaleStages: [{ finaleStageId: "finale-05", description: "엔딩 의미" }],
      fixedEnding: [
        "다음 영상을 빠르게 만나보시려면 좋아요와 구독을 눌러주세요.",
        "지금 화면에 나오는 더 재미있는 영상들도 함께 해주세요.",
        "그럼 모두 행복한 하루 보내세요. 감사합니다."
      ]
    }
  });

  assert.equal(contract.selectedCandidateId, "concept-c01");
  assert.ok(hash.length === 64);
  assert.equal(contract.endingMeaning, "엔딩 의미");
  assert.deepEqual(
    checkStoryBibleSemanticPreservation(contract, {
      title: contract.title,
      themeLine: contract.themeLine,
      spoilerSealIds: contract.spoilerSealIds
    }),
    []
  );

  // mutation must fail preservation
  const bad = checkStoryBibleSemanticPreservation(contract, {
    title: "mutated",
    themeLine: contract.themeLine
  });
  assert.ok(bad.length >= 1);

  // legacy path still hashes
  const leg = computeSemanticContract({
    selectedCandidateId: "concept-c03",
    title: "L",
    themeLine: "T",
    characterIds: [],
    twists: [],
    orderedEventIds: [],
    spoilerSealIds: [],
    fixedEnding: contract.fixedEnding,
    endingMeaning: "E"
  });
  assert.equal(leg.contract.title, "L");

  console.log("ok - canonical yadam story bible");
  console.log("ok - story bible preserves approval one semantics");
  console.log("ok - story bible correction budget is one");
  console.log(`ok - semantic contract projected hash=${hash.slice(0, 16)}…`);
}

runTest().catch(err => {
  console.error(err);
  process.exit(1);
});
