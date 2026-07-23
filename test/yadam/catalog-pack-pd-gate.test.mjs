import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePdClearance } from "../../scripts/lib/yadam/corpus/pd-license-gate.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");

test("catalog-pack entries marked ACCEPT pass pd-license-gate dual-jurisdiction check", async () => {
  const packPath = join(ROOT, "data/sleep-classics/catalog-pack.json");
  assert.ok(existsSync(packPath), "catalog-pack.json must exist");

  const pack = JSON.parse(readFileSync(packPath, "utf8"));
  assert.ok(Array.isArray(pack.books), "catalog-pack must contain books array");
  assert.ok(pack.books.length >= 10, "catalog-pack must have at least 10 seed entries");

  for (const item of pack.books) {
    const clearance = evaluatePdClearance({
      sourceEditionId: item.bookId,
      sourceSha256: item.evidenceSha256 || "0".repeat(64),
      language: item.language || "en",
      authorDeathYear: item.authorDeathYear ?? null,
      firstPublicationYear: item.firstPublicationYear ?? null,
      licenseClass: item.licenseClass || "public_domain",
      translationOf: item.translationOf || null,
      modernEditionRisk: item.modernEditionRisk || "low"
    });

    if (item.intendedClearance === "ACCEPT") {
      assert.equal(
        clearance.decision,
        "ACCEPT",
        `Book '${item.bookId}' (${item.titleKo || item.titleEn}) failed clearance check: ${clearance.reasons.join("; ")}`
      );
    }
  }
});
