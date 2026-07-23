import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWikisourcePageToCleanText, buildWikisourceLicenseEvidence } from "../../scripts/lib/yadam/corpus/wikisource-importer.mjs";

test("parseWikisourcePageToCleanText strips wikitext markup and headers clean", () => {
  const sampleWikitext = `
== 개요 ==
''봄봄''은 1935년 '''조광'''에 발표된 [[김유정]]의 단편 소설이다.

== 본문 ==
실례지만 누구시냐고 물을 것도 없이 그 손길의 임자는 성례를 시켜 달라는 장인님이었다.
  `;

  const clean = parseWikisourcePageToCleanText(sampleWikitext);
  assert.ok(clean.includes("봄봄은 1935년 조광에 발표된 김유정의 단편 소설이다."));
  assert.ok(clean.includes("실례지만 누구시냐고"));
  assert.ok(!clean.includes("=="));
  assert.ok(!clean.includes("[["));
});

test("buildWikisourceLicenseEvidence creates valid evidence structure with allowedUse full_text_adaptation", () => {
  const evidence = buildWikisourceLicenseEvidence({
    pageTitle: "봄봄",
    authorName: "김유정",
    authorDeathYear: 1937,
    firstPublicationYear: 1935,
    lang: "ko",
    pageUrl: "https://ko.wikisource.org/wiki/%EB%B4%84%EB%B4%84"
  });

  assert.equal(evidence.language, "ko");
  assert.equal(evidence.authorDeathYear, 1937);
  assert.equal(evidence.allowedUse, "full_text_adaptation");
  assert.equal(evidence.licenseClass, "public_domain");
});
