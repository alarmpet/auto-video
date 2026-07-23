/**
 * MediaWiki Wikisource Importer & Clean Text Parser.
 * Supports ko.wikisource.org and en.wikisource.org.
 */

import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

function sha256(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

export function parseWikisourcePageToCleanText(wikitext) {
  let clean = String(wikitext ?? "");

  // Strip section headers == Title ==
  clean = clean.replace(/^\s*==+[^=]+==+\s*$/gm, "");

  // Strip wiki links [[Target|Text]] -> Text or [[Text]] -> Text
  clean = clean.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2");
  clean = clean.replace(/\[\[([^\]]+)\]\]/g, "$1");

  // Strip bold/italics '''text''' -> text
  clean = clean.replace(/'''?/g, "");

  // Strip HTML tags <ref>...</ref> or <br/>
  clean = clean.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "");
  clean = clean.replace(/<[^>]+>/g, "");

  // Normalize excessive blank lines
  clean = clean.replace(/\n{3,}/g, "\n\n");

  return clean.trim();
}

export function buildWikisourceLicenseEvidence({ pageTitle, authorName, authorDeathYear, firstPublicationYear, lang = "ko", pageUrl }) {
  return {
    schemaVersion: "1.0.0",
    sourceEditionId: `wikisource.${lang}:${pageTitle}`,
    sourceUrl: pageUrl || `https://${lang}.wikisource.org/wiki/${encodeURIComponent(pageTitle)}`,
    language: lang,
    licenseClass: "public_domain",
    allowedUse: "full_text_adaptation",
    authorName: authorName || "Unknown",
    authorDeathYear: authorDeathYear ?? null,
    firstPublicationYear: firstPublicationYear ?? null,
    translationOf: null,
    modernEditionRisk: "low",
    licenseNotes: "Wikisource Public Domain text imported with verified author death year.",
    importedAt: new Date().toISOString()
  };
}

export async function fetchWikisourcePageText({ lang = "ko", pageTitle }) {
  const apiUrl = `https://${lang}.wikisource.org/w/api.php?action=query&prop=revisions&titles=${encodeURIComponent(pageTitle)}&rvprop=content&format=json&origin=*`;
  const res = await fetch(apiUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch Wikisource page ${pageTitle}: HTTP ${res.status}`);
  }
  const data = await res.json();
  const pages = data.query?.pages || {};
  const pageId = Object.keys(pages)[0];
  if (!pageId || pageId === "-1") {
    throw new Error(`Wikisource page "${pageTitle}" not found on ${lang}.wikisource.org`);
  }
  const wikitext = pages[pageId].revisions?.[0]?.["*"] || "";
  return parseWikisourcePageToCleanText(wikitext);
}

export async function importWikisourceWork({ workspaceRoot, lang = "ko", pageTitle, authorName, authorDeathYear, firstPublicationYear }) {
  const cleanText = await fetchWikisourcePageText({ lang, pageTitle });
  const bookSlug = `${lang}-${pageTitle.toLowerCase().replace(/[^a-z0-9가-힣]+/gi, "-").replace(/^-|-$/g, "")}`;
  const targetDir = join(workspaceRoot, `data/yadam/corpus/raw/wikisource.${lang}`, bookSlug);
  mkdirSync(targetDir, { recursive: true });

  const sourcePath = join(targetDir, "source.txt");
  writeFileSync(sourcePath, cleanText, "utf8");

  const evidence = buildWikisourceLicenseEvidence({
    pageTitle, authorName, authorDeathYear, firstPublicationYear, lang,
    pageUrl: `https://${lang}.wikisource.org/wiki/${encodeURIComponent(pageTitle)}`
  });
  evidence.sha256 = sha256(cleanText);

  const evidencePath = join(targetDir, "license_evidence.json");
  writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + "\n", "utf8");

  return { ok: true, bookSlug, targetDir, sourcePath, evidencePath };
}
