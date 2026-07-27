#!/usr/bin/env node
/**
 * Corpus Ingest CLI
 *
 *   node scripts/corpus/ingest-cli.mjs manual --file path.txt --title "..."
 *   node scripts/corpus/ingest-cli.mjs gutenberg --id 1342
 *   node scripts/corpus/ingest-cli.mjs github-allowlist
 *   node scripts/corpus/ingest-cli.mjs seed-pack [--dir path]   # default: ko-folklore-pd
 *   node scripts/corpus/ingest-cli.mjs search --q "brother betrayal"
 *   node scripts/corpus/ingest-cli.mjs list
 */

import { resolve } from "node:path";
import { ingestManualFile } from "../lib/yadam/corpus/ingest-manual.mjs";
import { ingestGutenbergBook } from "../lib/yadam/corpus/ingest-gutenberg.mjs";
import { ingestGithubAllowlist } from "../lib/yadam/corpus/ingest-github.mjs";
import {
  ingestSeedPack,
  defaultKoFolklorePackDir
import { importWikisourceWork } from "../lib/yadam/corpus/wikisource-importer.mjs";

function arg(name, argv) {
  const i = argv.indexOf(name);
  if (i === -1) return null;
  return argv[i + 1] || null;
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const workspaceRoot = resolve(process.cwd());

  if (!cmd || cmd === "help" || cmd === "-h") {
    console.log(`Usage:
  manual --file <path> [--title t] [--lang ko]
  gutenberg --id <n> [--title t] [--lang en]
  github-allowlist [--only id1,id2]
  seed-pack [--dir path]   (default data/yadam/corpus/seed-packs/ko-folklore-pd)
  search --q "query" [--limit 8]
  list
`);
    process.exit(0);
  }

  if (cmd === "manual") {
    const file = arg("--file", argv);
    if (!file) throw new Error("--file required");
    const out = await ingestManualFile({
      workspaceRoot,
      filePath: resolve(file),
      title: arg("--title", argv),
      language: arg("--lang", argv) || "ko"
    });
    console.log(JSON.stringify({ ok: true, command: "manual", result: out }, null, 2));
    return;
  }

  if (cmd === "gutenberg") {
    const id = arg("--id", argv);
    if (!id) throw new Error("--id required");
    const out = await ingestGutenbergBook({
      workspaceRoot,
      gutenbergId: id,
      title: arg("--title", argv),
      language: arg("--lang", argv) || "en"
    });
    console.log(JSON.stringify({ ok: true, command: "gutenberg", result: out }, null, 2));
    return;
  }

  if (cmd === "wikisource") {
    const page = arg("--page", argv);
    if (!page) throw new Error("--page required (e.g. --page '봄봄')");
    const lang = arg("--lang", argv) || "ko";
    const author = arg("--author", argv) || "Unknown";
    const authorDeath = arg("--author-death", argv) ? Number(arg("--author-death", argv)) : null;
    const firstPub = arg("--first-pub", argv) ? Number(arg("--first-pub", argv)) : null;

    const out = await importWikisourceWork({
      workspaceRoot,
      lang,
      pageTitle: page,
      authorName: author,
      authorDeathYear: authorDeath,
      firstPublicationYear: firstPub
    });
    console.log(JSON.stringify({ ok: true, command: "wikisource", result: out }, null, 2));
    return;
  }
    const only = arg("--only", argv);
    const onlyIds = only ? only.split(",").map(s => s.trim()).filter(Boolean) : null;
    const results = await ingestGithubAllowlist({ workspaceRoot, onlyIds });
    const summary = {
      total: results.length,
      accepted: results.filter(r => r.decision === "ACCEPT").length,
      rejected: results.filter(r => r.decision === "REJECT").length,
      skipped: results.filter(r => r.skipped).length,
      review: results.filter(r => r.decision === "REVIEW").length
    };
    console.log(JSON.stringify({ ok: true, command: "github-allowlist", summary, results }, null, 2));
    return;
  }

  if (cmd === "seed-pack") {
    const dirArg = arg("--dir", argv);
    const packDir = dirArg
      ? resolve(dirArg)
      : defaultKoFolklorePackDir(workspaceRoot);
    const out = await ingestSeedPack({ workspaceRoot, packDir });
    console.log(JSON.stringify({ ok: true, command: "seed-pack", result: out }, null, 2));
    return;
  }

  if (cmd === "search") {
    const q = arg("--q", argv);
    if (!q) throw new Error("--q required");
    const limit = Number(arg("--limit", argv) || 8);
    const { db, available } = await openCorpusDb({ workspaceRoot });
    if (!available) throw new Error("corpus db unavailable");
    const hits = ftsSearch(db, q, { limit });
    console.log(
      JSON.stringify(
        {
          ok: true,
          command: "search",
          query: q,
          hits: hits.map(h => ({
            chunkId: h.chunk_id,
            workId: h.work_id,
            preview: String(h.text).slice(0, 160)
          }))
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "list") {
    const { db, available } = await openCorpusDb({ workspaceRoot });
    if (!available) throw new Error("corpus db unavailable");
    const works = listWorks(db, { decision: "ACCEPT" });
    console.log(JSON.stringify({ ok: true, command: "list", count: works.length, works }, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch(err => {
  console.error(JSON.stringify({ ok: false, error: { message: err.message, code: err.code } }));
  process.exit(1);
});
