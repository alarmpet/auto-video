import { test } from "node:test";
import assert from "node:assert/strict";
import { planBeatExpansion } from "../../scripts/lib/yadam/corpus/beat-expansion-planner.mjs";

test("planBeatExpansion calculates 4-act character budgets accurately at 240 cpm", () => {
  const result = planBeatExpansion({
    sourceChars: 4000,
    targetMinutes: 60,
    cpm: 240
  });

  assert.equal(result.ok, true);
  assert.equal(result.targetChars, 14400); // 60 * 240
  assert.equal(result.acts.length, 4);

  // Act 1: 18%, Act 2: 32%, Act 3: 30%, Act 4: 20%
  assert.equal(result.acts[0].targetChars, 2592);
  assert.equal(result.acts[1].targetChars, 4608);
  assert.equal(result.acts[2].targetChars, 4320);
  assert.equal(result.acts[3].targetChars, 2880);
});

test("planBeatExpansion rejects source text smaller than minSourceChars", () => {
  const result = planBeatExpansion({
    sourceChars: 1200,
    targetMinutes: 60,
    cpm: 240,
    minSourceChars: 2500
  });

  assert.equal(result.ok, false);
  assert.ok(result.error.includes("smaller than minimum required"));
});

test("planBeatExpansion clamps target minutes between floor 45 and max 90", () => {
  const resultLow = planBeatExpansion({ sourceChars: 3000, targetMinutes: 20, cpm: 240 });
  assert.equal(resultLow.targetMinutes, 45);

  const resultHigh = planBeatExpansion({ sourceChars: 3000, targetMinutes: 120, cpm: 240 });
  assert.equal(resultHigh.targetMinutes, 90);
});
