#!/usr/bin/env node
/**
 * Sleep-Classics catalog index builder.
 *
 * Reads seed metadata catalog (data/sleep-classics/catalog-pack.json),
 * evaluates PD legal clearance dynamically per row via evaluatePdClearance,
 * and compiles metadata-first catalog index: data/sleep-classics/catalog.index.json.
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePdClearance } from "../lib/yadam/corpus/pd-license-gate.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");

export function buildScCatalog({ workspaceRoot = ROOT, currentYear = 2026 } = {}) {
  const packPath = join(workspaceRoot, "data/sleep-classics/catalog-pack.json");
  const rawPack = readFileSync(packPath, "utf8");
  const pack = JSON.parse(rawPack);

  const compiledBooks = (pack.books || []).map(b => {
    const clearance = evaluatePdClearance({
      sourceEditionId: b.bookId,
      sourceSha256: b.evidenceSha256 || "0".repeat(64),
      language: b.language || "en",
      authorDeathYear: b.authorDeathYear ?? null,
      firstPublicationYear: b.firstPublicationYear ?? null,
      licenseClass: b.licenseClass || "public_domain",
      translationOf: b.translationOf || null,
      modernEditionRisk: b.modernEditionRisk || "low"
    }, { currentYear });

    return {
      bookId: b.bookId,
      titleKo: b.titleKo,
      titleEn: b.titleEn,
      authorName: b.authorName,
      authorDeathYear: b.authorDeathYear ?? null,
      firstPublicationYear: b.firstPublicationYear ?? null,
      language: b.language || "en",
      category: b.category || "novel",
      sleepSuitability: b.sleepSuitability || "medium",
      clearance: clearance.decision, // DYNAMICALLY DERIVED CLEARANCE (ACCEPT|REVIEW|REJECT)
      intendedClearance: b.intendedClearance,
      clearanceReasons: clearance.reasons || [],
      licenseClass: b.licenseClass || "public_domain",
      sourceUrl: b.sourceUrl || "",
      sourceKind: b.sourceKind || "gutenberg",
      translationOf: b.translationOf || null,
      modernEditionRisk: b.modernEditionRisk || "low",
      workKind: b.workKind || "original",
      charCount: b.charCount || null,
      estParts: b.charCount ? Math.max(1, Math.round((b.charCount * 0.39) / (90 * 270))) : 12
    };
  });

  const output = {
    schemaVersion: "1.0.0",
    compiledAt: new Date().toISOString(),
    currentYear,
    totalCount: compiledBooks.length,
    acceptCount: compiledBooks.filter(b => b.clearance === "ACCEPT").length,
    books: compiledBooks
  };

  const outDir = join(workspaceRoot, "data/sleep-classics");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "catalog.index.json");
  writeFileSync(outPath, JSON.stringify(output, null, 2) + "\n", "utf8");

  return output;
}

if (process.argv[1] && process.argv[1].endsWith("build-sc-catalog.mjs")) {
  const result = buildScCatalog();
  console.log(`[build-sc-catalog] compiled ${result.totalCount} books (${result.acceptCount} ACCEPT) to data/sleep-classics/catalog.index.json`);
}
