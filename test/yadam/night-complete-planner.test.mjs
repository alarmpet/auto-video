import { test } from "node:test";
import assert from "node:assert/strict";
import { planNightComplete } from "../../scripts/lib/yadam/corpus/chapterizer.mjs";

test("planNightComplete selects faithful-single mode for short books", () => {
  // Source chars yielding ~90 min at 0.39 ratio (90 * 270 / 0.39 = 62,307 chars)
  const result = planNightComplete({ sourceChars: 60000, targetMinutes: 120 });
  assert.equal(result.mode, "faithful-single");
  assert.equal(result.sourceCompressionRatio, 0.39);
  assert.equal(result.targetCoverage, 1.0);
});

test("planNightComplete selects abridged-night mode for long books with calculated coverage", () => {
  // Pride and Prejudice ~728,846 chars (~1,053 min faithful)
  const result = planNightComplete({ sourceChars: 728846, targetMinutes: 120 });
  assert.equal(result.mode, "abridged-night");
  assert.equal(result.sourceCompressionRatio, 0.39); // Preserves sleep reading pace!
  assert.ok(result.targetCoverage < 0.2); // ~11% coverage for 120 min
  assert.equal(result.targetTotalKoreanChars, 32400); // 120 min * 270 cpm
});

test("planNightComplete caps max target minutes to 360", () => {
  const result = planNightComplete({ sourceChars: 728846, targetMinutes: 500 });
  assert.equal(result.targetMinutes, 360);
  assert.ok(result.targetCoverage <= 0.35);
});
