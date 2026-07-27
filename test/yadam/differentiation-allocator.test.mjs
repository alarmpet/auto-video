import test from "node:test";
import assert from "node:assert/strict";
import { allocateDifferentiationAxes, enforceAxesInIdentityAnchors } from "../../scripts/lib/yadam/images/differentiation-allocator.mjs";

test("allocateDifferentiationAxes guarantees disjoint wardrobeColorFamily and faceShape for same-gender character pairs", () => {
  const characters = [
    { characterId: "c1", gender: "male", classId: "commoner", prominence: "main" },
    { characterId: "c2", gender: "male", classId: "commoner", prominence: "main" },
    { characterId: "c3", gender: "male", classId: "nobleman", prominence: "supporting" },
    { characterId: "c4", gender: "female", classId: "commoner", prominence: "main" },
    { characterId: "c5", gender: "female", classId: "commoner", prominence: "supporting" }
  ];

  const result1 = allocateDifferentiationAxes({ characters, seed: 12345 });
  assert.equal(Object.keys(result1).length, 5);

  // Check same gender males (c1, c2, c3)
  const malePairs = [["c1", "c2"], ["c1", "c3"], ["c2", "c3"]];
  for (const [idA, idB] of malePairs) {
    const axA = result1[idA];
    const axB = result1[idB];
    assert.notEqual(axA.wardrobeColorFamily, axB.wardrobeColorFamily, `Wardrobe color family must differ for ${idA} and ${idB}`);
    assert.notEqual(axA.faceShape, axB.faceShape, `Face shape must differ for ${idA} and ${idB}`);
  }

  // Check same gender females (c4, c5)
  assert.notEqual(result1.c4.wardrobeColorFamily, result1.c5.wardrobeColorFamily);
  assert.notEqual(result1.c4.faceShape, result1.c5.faceShape);

  // Determinism check with same seed
  const result1Again = allocateDifferentiationAxes({ characters, seed: 12345 });
  assert.deepEqual(result1, result1Again);

  // Variation check with different seed
  const result2 = allocateDifferentiationAxes({ characters, seed: 99999 });
  assert.notDeepEqual(result1, result2);
});

test("enforceAxesInIdentityAnchors falls back to axis text if LLM output misses key axis descriptors", () => {
  const axis = {
    ageBand: "young adult (early 20s)",
    build: "lean wiry build",
    faceShape: "angular sharp jawline",
    hairStyle: "topknot with loose strands",
    wardrobeColorFamily: "deep navy blue hanbok",
    silhouetteNote: "carries a bamboo basket"
  };

  const llmAnchors = ["handsome man", "kind smile"]; // missing color and face shape
  const enforced = enforceAxesInIdentityAnchors(llmAnchors, axis);

  assert.equal(enforced.some(a => a.includes("deep navy blue hanbok")), true, "Must include wardrobe color anchor");
  assert.equal(enforced.some(a => a.includes("angular sharp jawline")), true, "Must include face shape anchor");
});
