import { test } from "node:test";
import assert from "node:assert/strict";
import { filterForbiddenEfficacyClaims, buildPdLicenseNotice } from "../../scripts/lib/yadam/seo-prompt-template.mjs";

test("filterForbiddenEfficacyClaims removes medical claims and efficacy guarantees", () => {
  const dirty = "10분 안에 꿀잠 보장! 불면증 치료 효과 완벽 치유 수면 오디오북";
  const clean = filterForbiddenEfficacyClaims(dirty);
  assert.ok(!clean.includes("꿀잠 보장"));
  assert.ok(!clean.includes("불면증 치료"));
  assert.ok(!clean.includes("완벽 치유"));
  assert.ok(clean.includes("수면 오디오북"));
});

test("buildPdLicenseNotice deterministically assembles PD clearance notice without LLM", () => {
  const notice = buildPdLicenseNotice({
    bookId: "gutenberg-1342",
    titleKo: "오만과 편견",
    authorName: "Jane Austen",
    authorDeathYear: 1817,
    firstPublicationYear: 1813
  });

  assert.ok(notice.includes("오만과 편견"));
  assert.ok(notice.includes("Jane Austen"));
  assert.ok(notice.includes("Public Domain"));
  assert.ok(!notice.includes("Project Gutenberg")); // Trademark forbidden
});
