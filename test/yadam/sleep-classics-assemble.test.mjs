import { test } from "node:test";
import assert from "node:assert/strict";
import { formatSrtTimestamp, generateSrtFromTimeline } from "../../scripts/lib/yadam/sleep-assemble-utils.mjs";

test("formatSrtTimestamp formats milliseconds into HH:MM:SS,mmm string", () => {
  assert.equal(formatSrtTimestamp(0), "00:00:00,000");
  assert.equal(formatSrtTimestamp(1500), "00:00:01,500");
  assert.equal(formatSrtTimestamp(3665123), "01:01:05,123");
});

test("generateSrtFromTimeline generates valid deterministic SRT captions string", () => {
  const timeline = [
    { startMs: 0, endMs: 4500, text: "첫 번째 구절입니다." },
    { startMs: 5100, endMs: 10100, text: "두 번째 구절입니다." }
  ];

  const srt = generateSrtFromTimeline(timeline);
  assert.ok(srt.includes("1\n00:00:00,000 --> 00:00:04,500\n첫 번째 구절입니다."));
  assert.ok(srt.includes("2\n00:00:05,100 --> 00:00:10,100\n두 번째 구절입니다."));
});
