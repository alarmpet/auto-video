import test from "node:test";
import assert from "node:assert/strict";
import { romanizeKoreanName, buildNameGloss } from "../../scripts/lib/yadam/name-romanizer.mjs";
import { sanitizeVisualPromptText } from "../../scripts/lib/yadam/images/prompt-compiler.mjs";

test("romanizeKoreanName correctly romanizes Korean names according to Revised Romanization / name-bank", () => {
  const cases = [
    ["판술", "Pansul"],
    ["석주", "Seokju"],
    ["막덕", "Makdeok"],
    ["옥분", "Okbun"],
    ["연화", "Yeonhwa"],
    ["윤재", "Yunjae"],
    ["명규", "Myeonggyu"],
    ["만복", "Manbok"],
    ["덕배", "Deokbae"],
    ["칠성", "Chilseong"],
    ["삼룡", "Samryong"],
    ["돌쇠", "Dolsoe"],
    ["갑수", "Gapsu"],
    ["용식이", "Yongsigi"],
    ["변경석", "Byeongyeongseok"]
  ];

  for (const [hangul, expected] of cases) {
    const res = romanizeKoreanName(hangul);
    assert.equal(res, expected, `Romanization for ${hangul} should be ${expected}`);
  }
});

test("buildNameGloss orders longer names first and pairs Hangul with Romanized names", () => {
  const characters = [
    { name: "김석주", regularSpokenForm: "석주", englishName: "Seokju" },
    { name: "이판술", regularSpokenForm: "판술", englishName: "Pansul" }
  ];
  const gloss = buildNameGloss(characters);
  assert.deepEqual(gloss, [
    ["김석주", "Seokju"],
    ["이판술", "Pansul"],
    ["석주", "Seokju"],
    ["판술", "Pansul"]
  ]);
});

test("sanitizeVisualPromptText replaces names before stripping remaining Hangul to preserve narrative subject/object", () => {
  const nameGloss = [
    ["석주가", "Seokju"],
    ["판술을", "Pansul"],
    ["석주", "Seokju"],
    ["판술", "Pansul"]
  ];
  const rawAction = "석주가 판술을 차갑게 노려본다";
  const sanitized = sanitizeVisualPromptText(rawAction, { nameGloss });
  assert.equal(sanitized.includes("Seokju"), true);
  assert.equal(sanitized.includes("Pansul"), true);
  assert.equal(sanitized.includes("glares at"), false); // translation is via visual gloss, but names must remain Seokju & Pansul instead of blank space
  assert.equal(/[\uAC00-\uD7A3]/.test(sanitized), false, "All Hangul must be replaced or stripped");
});
