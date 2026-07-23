import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getSessionEngine,
  selectEngine,
  recommendBooks,
  ambientPrompts,
  scriptStatus,
  getVoices,
  selectVoice
} from "../../scripts/lib/dashboard/sc-console.mjs";

test("selectEngine rejects unknown engines", () => {
  const r = selectEngine({ engineId: "bogus-cli", scope: "session" });
  assert.equal(r.ok, false);
});

test("selectEngine session sets in-memory engine without touching config", () => {
  const r = selectEngine({ engineId: "grok-build-cli", scope: "session" });
  assert.equal(r.ok, true);
  assert.equal(getSessionEngine(), "grok-build-cli");
});

test("selectEngine global rewrites host.local.json defaultEngine + fallback order", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-eng-"));
  try {
    await mkdir(join(ws, "config"), { recursive: true });
    await writeFile(
      join(ws, "config", "host.local.json"),
      JSON.stringify({ llm: { defaultEngine: "codex-cli", fallbackOrder: ["codex-cli", "claude-cli"] } }),
      "utf8"
    );
    const r = selectEngine({ engineId: "claude-cli", scope: "global", workspaceRoot: ws });
    assert.equal(r.ok, true);
    const cfg = JSON.parse(await readFile(join(ws, "config", "host.local.json"), "utf8"));
    assert.equal(cfg.llm.defaultEngine, "claude-cli");
    assert.equal(cfg.llm.fallbackOrder[0], "claude-cli");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("recommendBooks ranks ACCEPT + high sleep-suitability first", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-rec-"));
  try {
    const gut = join(ws, "data/yadam/corpus/raw/books.gutenberg/gutenberg-1342");
    await mkdir(gut, { recursive: true });
    await writeFile(join(gut, "source.txt"), "x".repeat(1000), "utf8");
    const r = recommendBooks(ws);
    assert.equal(r.ok, true);
    assert.ok(r.books.length >= 1);
    assert.equal(r.books[0].clearance, "ACCEPT");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("recommendBooks supports offset, limit, category filtering, and search queries", async () => {
  const r1 = recommendBooks(process.cwd(), { offset: 0, limit: 3 });
  assert.equal(r1.ok, true);
  assert.equal(r1.books.length, 3);
  assert.equal(r1.offset, 0);
  assert.equal(r1.limit, 3);
  assert.equal(r1.hasMore, true);

  const r2 = recommendBooks(process.cwd(), { offset: 3, limit: 3 });
  assert.equal(r2.ok, true);
  assert.equal(r2.books.length, 3);
  assert.equal(r2.offset, 3);
  assert.notEqual(r1.books[0].bookId, r2.books[0].bookId);

  const rCategory = recommendBooks(process.cwd(), { category: "fairy_tale" });
  assert.equal(rCategory.ok, true);
  for (const b of rCategory.books) {
    assert.equal(b.category, "fairy_tale");
  }

  const rQuery = recommendBooks(process.cwd(), { query: "오만과 편견" });
  assert.equal(rQuery.ok, true);
  assert.ok(rQuery.books.length >= 1);
  assert.equal(rQuery.books[0].bookId, "gutenberg-1342");
});

test("getVoices and selectVoice manage narrator selection in session and host.local", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-voice-"));
  try {
    const v1 = getVoices(ws);
    assert.equal(v1.ok, true);
    assert.equal(v1.voices.length, 14);
    assert.equal(v1.selectedVoice, "M1");

    const rSession = selectVoice({ workspaceRoot: ws, voiceId: "F1", scope: "session" });
    assert.equal(rSession.ok, true);
    assert.equal(rSession.selectedVoice, "F1");
    const vSession = getVoices(ws);
    assert.equal(vSession.selectedVoice, "F1");

    const rGlobal = selectVoice({ workspaceRoot: ws, voiceId: "M2", scope: "global" });
    assert.equal(rGlobal.ok, true);
    assert.equal(rGlobal.selectedVoice, "M2");
    const vGlobal = getVoices(ws);
    assert.equal(vGlobal.selectedVoice, "M2");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("scriptStatus reports script/audio presence for a job dir", () => {
  const st = scriptStatus({ workspaceRoot: "/nonexistent", book: "x", minutes: 90, part: 1 });
  assert.equal(st.hasScript, false);
  assert.equal(st.hasAudio, false);
  assert.match(st.scriptPath, /sleep-classics-x-90min-part1/);
});
