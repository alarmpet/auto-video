import test from "node:test";
import assert from "node:assert/strict";
import {
  autofixStyle,
  prepareFlowPrompt,
  buildCompactSafeRetryPrompt,
  buildUltraSafeFlowImageRetryPrompt
} from "../../scripts/lib/providers/google-flow/prompt-safety.mjs";
import { K_WEBTOON_STYLE_BLOCK_SLIM } from "../../scripts/lib/yadam/images/style-lock.mjs";

test("autofixStyle does not inject biblical into slim webtoon style prompt", () => {
  const input = `${K_WEBTOON_STYLE_BLOCK_SLIM}, setting: village lane`;
  const result = autofixStyle(input);
  assert.equal(result.includes("biblical"), false, "Must not contain 'biblical'");
  assert.equal(result.includes("Korean color webtoon manhwa"), true);
});

test("prepareFlowPrompt default policy tier does not inject biblical for webtoon prompt", () => {
  const input = `${K_WEBTOON_STYLE_BLOCK_SLIM}, setting: mountain shrine`;
  const res = prepareFlowPrompt(input, { tier: "policy" });
  assert.equal(res.prompt.includes("biblical"), false);
});

test("prepareFlowPrompt fallback when no style keyword present uses neutral illustration prompt without biblical", () => {
  const input = "A man standing near a wooden gate";
  const res = prepareFlowPrompt(input, { tier: "style-autofix" });
  assert.equal(res.prompt.includes("biblical"), false);
  assert.equal(res.prompt.includes("figurative illustration style"), true);
});

test("buildCompactSafeRetryPrompt and buildUltraSafeFlowImageRetryPrompt safety", () => {
  const compact = buildCompactSafeRetryPrompt("simple prompt");
  assert.equal(compact.includes("biblical"), false);
  const ultra = buildUltraSafeFlowImageRetryPrompt();
  assert.equal(ultra.includes("biblical"), false);
});
