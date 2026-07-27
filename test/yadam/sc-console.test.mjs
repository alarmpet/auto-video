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
  readScriptText,
  listGeneratedAudio,
  getVoices,
  selectVoice,
  generateSeoMetadata,
  resolveSupertonicServerCommand,
  startTtsServer,
  pipelineStatus,
  readRunEstimate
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

test("readScriptText returns error when script.txt missing, and content when present", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-script-"));
  try {
    const missing = readScriptText({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(missing.ok, false);

    const dir = join(ws, "exports", "sleep-classics-x-120min-part1");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "script.txt"), "안녕하세요. 테스트 대본입니다.", "utf8");

    const present = readScriptText({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(present.ok, true);
    assert.equal(present.text, "안녕하세요. 테스트 대본입니다.");
    assert.equal(present.charCount, "안녕하세요. 테스트 대본입니다.".length);
    assert.ok(present.estMinutes >= 0);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("listGeneratedAudio reports scenes mode before assemble, merged mode after", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-audio-"));
  try {
    const notYet = listGeneratedAudio({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(notYet.ok, false);

    const dir = join(ws, "exports", "sleep-classics-x-120min-part1");
    await mkdir(dir, { recursive: true });
    const timeline = [
      { sceneId: "scene-0001", text: "첫 문장입니다", durationMs: 2000, wavPath: join(dir, "audio", "scene-0001.wav") },
      { sceneId: "scene-0002", text: "두번째 문장입니다", durationMs: 2500, wavPath: join(dir, "audio", "scene-0002.wav") },
      { sceneId: "scene-0003", text: "실패한 씬", durationMs: 0, wavPath: null }
    ];
    await writeFile(join(dir, "audio-timeline.json"), JSON.stringify(timeline), "utf8");

    const scenesMode = listGeneratedAudio({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(scenesMode.ok, true);
    assert.equal(scenesMode.mode, "scenes");
    assert.equal(scenesMode.scenes.length, 2); // failed scene (wavPath: null) excluded
    assert.ok(scenesMode.scenes[0].audioUrl.includes("scene-0001.wav"));

    await writeFile(join(dir, "full_narration.wav"), "RIFF", "utf8");
    const mergedMode = listGeneratedAudio({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(mergedMode.ok, true);
    assert.equal(mergedMode.mode, "merged");
    assert.ok(mergedMode.audioUrl.includes("full_narration.wav"));
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

// `generateSeoMetadata` had no coverage and referenced three identifiers it never imported
// (mkdirSync, buildPdLicenseNotice, filterForbiddenEfficacyClaims), so POST /api/actions/sc/seo
// threw a ReferenceError on every call while the whole suite stayed green.
test("generateSeoMetadata builds the full SEO pack and caches it", async () => {
  const root = await mkdtemp(join(tmpdir(), "sc-seo-"));
  try {
    const first = generateSeoMetadata({ workspaceRoot: root, book: "gutenberg-1342", minutes: 120, part: 1 });
    assert.equal(first.ok, true);
    assert.equal(first.cached, false);

    const meta = first.metadata;
    assert.equal(meta.titles.length, 3);
    assert.deepEqual(meta.titles.map(t => t.type), ["sleep", "modern", "asmr"]);
    for (const t of meta.titles) assert.ok(t.title.length > 0);
    assert.ok(meta.pdNotice.length > 0, "PD license notice must be assembled");
    assert.ok(meta.fullDescription.includes(meta.pdNotice));
    assert.ok(meta.thumbnailCopies.length >= 2);
    assert.ok(meta.tags.length > 0);
    assert.ok(Array.isArray(meta.hashtags) && meta.hashtags.length > 0);

    const second = generateSeoMetadata({ workspaceRoot: root, book: "gutenberg-1342", minutes: 120, part: 1 });
    assert.equal(second.cached, true, "second call must be served from exports/.seo-cache");
    assert.deepEqual(second.metadata, meta);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("generateSeoMetadata strips forbidden efficacy claims from generated copy", async () => {
  const root = await mkdtemp(join(tmpdir(), "sc-seo-filter-"));
  try {
    // An unknown book falls back to using the raw bookId as the display title, so a title
    // carrying a banned efficacy claim must still be scrubbed everywhere it is interpolated.
    const { metadata } = generateSeoMetadata({ workspaceRoot: root, book: "불면증 치료 이야기", minutes: 90, part: 2 });
    const allCopy = [...metadata.titles.map(t => t.title), metadata.summary3Lines, metadata.fullDescription, metadata.tags].join(" ");
    assert.ok(!allCopy.includes("불면증 치료"), "banned efficacy claim must not survive");
    assert.ok(allCopy.includes("편안한 수면 낭독"), "banned claim is replaced with the compliant phrase");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// The console's "Supertonic 기동" button used to spawn `supertonic3_cli.py --serve`, an
// argument that does not exist on the CLI (which also requires --input/--output). The child
// died immediately while the handler unconditionally reported `{ ok: true, pid }`.
// The real HTTP server is app.py, already registered as supertonic.baseUrl.
test("resolveSupertonicServerCommand targets the HTTP server, not the one-shot CLI", () => {
  const cmd = resolveSupertonicServerCommand({
    supertonic: {
      baseUrl: "http://127.0.0.1:3093",
      cli: {
        pythonExecutable: "C:/st/.venv-win/Scripts/python.exe",
        scriptPath: "C:/st/src/supertonic3_cli.py",
        cwd: "C:/st/src"
      }
    }
  });

  assert.equal(cmd.ok, true);
  assert.equal(cmd.baseUrl, "http://127.0.0.1:3093");
  assert.equal(cmd.pythonExecutable, "C:/st/.venv-win/Scripts/python.exe");
  assert.match(cmd.scriptPath, /app\.py$/);
  assert.ok(!cmd.args.includes("--serve"), "the CLI has no --serve flag");
});

test("resolveSupertonicServerCommand honours an explicit server.scriptPath override", () => {
  const cmd = resolveSupertonicServerCommand({
    supertonic: {
      cli: { pythonExecutable: "py.exe", scriptPath: "C:/st/src/supertonic3_cli.py" },
      server: { scriptPath: "C:/st/src/other_server.py", port: 3999 }
    }
  });
  assert.equal(cmd.ok, true);
  assert.equal(cmd.scriptPath, "C:/st/src/other_server.py");
  assert.equal(cmd.baseUrl, "http://127.0.0.1:3999");
});

test("resolveSupertonicServerCommand fails when supertonic is not configured", () => {
  const cmd = resolveSupertonicServerCommand({});
  assert.equal(cmd.ok, false);
  assert.match(cmd.error, /supertonic/i);
});

test("startTtsServer reports failure instead of a fake pid when unconfigured", async () => {
  const r = await startTtsServer({ workspaceRoot: process.cwd(), hostConfig: {} });
  assert.equal(r.ok, false);
  assert.ok(r.error);
  assert.equal(r.pid, undefined);
});

// readScriptText applied the source→Korean compression ratio (0.39) to script.txt, which is
// ALREADY the adapted Korean text. The preview modal therefore reported 39% of the real
// runtime — a 106-minute audiobook showed as ~41 minutes.
test("readScriptText estimates runtime from the adapted text without re-applying compression", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-est-"));
  try {
    const dir = join(ws, "exports", "sleep-classics-x-120min-part1");
    await mkdir(dir, { recursive: true });
    // 27,000 non-whitespace Korean chars at the profile's 270 chars/min == 100 minutes.
    await writeFile(join(dir, "script.txt"), "가".repeat(27000), "utf8");

    const r = readScriptText({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(r.ok, true);
    assert.equal(r.estMinutes, 100);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("readScriptText ignores whitespace when counting, matching the QA length budget", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-est2-"));
  try {
    const dir = join(ws, "exports", "sleep-classics-x-120min-part1");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "script.txt"), ("가".repeat(9) + "\n").repeat(3000), "utf8");

    const r = readScriptText({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(r.spokenChars, 27000, "newlines are not spoken");
    assert.equal(r.estMinutes, 100);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("recommendBooks derives its runtime estimate from the profile, not a hardcoded ratio", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-ratio-"));
  try {
    const gut = join(ws, "data/yadam/corpus/raw/books.gutenberg/gutenberg-1342");
    await mkdir(gut, { recursive: true });
    await mkdir(join(ws, "config/profiles"), { recursive: true });
    // A deliberately non-default profile: if the ratio were hardcoded this would not move.
    await writeFile(
      join(ws, "config/profiles/sleep-classics.json"),
      JSON.stringify({ adaptation: { sourceCompressionRatio: 0.5, charsPerMinute: 200, defaultTargetMinutes: 120 } }),
      "utf8"
    );
    await writeFile(join(gut, "source.txt"), "x".repeat(400000), "utf8");

    const r = recommendBooks(ws);
    const book = r.books.find(b => b.bookId === "gutenberg-1342");
    // 400,000 * 0.5 / 200 = 1000 minutes
    assert.equal(book.estMinutes, 1000);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

// A 533-minute book targeted at 120 minutes serialises into 5 parts, but the console pinned
// Part to 1, so 77% of the book was dropped with nothing said about it.
test("recommendBooks reports how many parts a book actually splits into", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-parts-"));
  try {
    const gut = join(ws, "data/yadam/corpus/raw/books.gutenberg/gutenberg-1342");
    await mkdir(gut, { recursive: true });
    await mkdir(join(ws, "config/profiles"), { recursive: true });
    await writeFile(
      join(ws, "config/profiles/sleep-classics.json"),
      JSON.stringify({ adaptation: { sourceCompressionRatio: 0.4, charsPerMinute: 250, defaultTargetMinutes: 120 } }),
      "utf8"
    );
    // 0.4 * 375,000 / 250 = 600 estimated minutes -> 5 parts at a 120-minute target.
    await writeFile(join(gut, "source.txt"), "x".repeat(375000), "utf8");

    const r = recommendBooks(ws, { targetMinutes: 120 });
    const book = r.books.find(b => b.bookId === "gutenberg-1342");
    assert.equal(book.estMinutes, 600);
    assert.equal(book.estParts, 5);
    assert.equal(book.mode, "abridged-night");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

// The session branch short-circuited before the engine-support check, so an unsupported
// voice could still be injected for the current session and quietly synthesized as M4.
test("selectVoice refuses an engine-unsupported voice in session scope too", () => {
  const r = selectVoice({ workspaceRoot: process.cwd(), voiceId: "M6", scope: "session" });
  assert.equal(r.ok, false);
  assert.match(r.error, /M4/);

  const after = getVoices(process.cwd());
  assert.notEqual(after.selectedVoice, "M6");
});

// The console had no read-out of where a book stands: scriptStatus existed but nothing
// used it, so every button had to be clicked to discover it was too early.
test("pipelineStatus reports each step and stays truthful on a fresh workspace", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-pipe-"));
  try {
    const empty = pipelineStatus({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(empty.ok, true);
    assert.equal(empty.steps.script.done, false);
    assert.equal(empty.steps.audio.done, false);
    assert.equal(empty.steps.assemble.done, false);
    assert.equal(empty.nextStep, "script");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("pipelineStatus advances as artifacts appear and carries the tts report forward", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-pipe2-"));
  try {
    const dir = join(ws, "exports", "sleep-classics-x-120min-part1");
    await mkdir(join(dir, "audio"), { recursive: true });
    await writeFile(join(dir, "script.txt"), "가".repeat(27000), "utf8");

    const afterScript = pipelineStatus({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(afterScript.steps.script.done, true);
    assert.equal(afterScript.steps.script.detail, "약 100분");
    assert.equal(afterScript.nextStep, "audio");

    await writeFile(join(dir, "audio-timeline.json"), JSON.stringify([
      { sceneId: "scene-0001", durationMs: 2000, startMs: 0, endMs: 2000, wavPath: join(dir, "audio", "scene-0001.wav") }
    ]), "utf8");
    await writeFile(join(dir, "tts-report.json"), JSON.stringify({
      totalScenes: 1, synthesizedScenes: 1, failedScenes: [], engine: "supertonic-http", narrationSec: 2
    }), "utf8");

    const afterTts = pipelineStatus({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(afterTts.steps.audio.done, true);
    assert.equal(afterTts.steps.audio.failedScenes, 0);
    assert.equal(afterTts.nextStep, "assemble");

    await writeFile(join(dir, "video.mp4"), "x", "utf8");
    const afterAssemble = pipelineStatus({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(afterAssemble.steps.assemble.done, true);
    assert.equal(afterAssemble.nextStep, null);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("pipelineStatus flags failed scenes so the operator sees them before assembling", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-pipe3-"));
  try {
    const dir = join(ws, "exports", "sleep-classics-x-120min-part1");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "script.txt"), "가".repeat(100), "utf8");
    await writeFile(join(dir, "audio-timeline.json"), JSON.stringify([]), "utf8");
    await writeFile(join(dir, "tts-report.json"), JSON.stringify({
      totalScenes: 10, synthesizedScenes: 8, failedScenes: [{ sceneId: "scene-0003" }, { sceneId: "scene-0007" }]
    }), "utf8");

    const st = pipelineStatus({ workspaceRoot: ws, book: "x", minutes: 120, part: 1 });
    assert.equal(st.steps.audio.failedScenes, 2);
    assert.match(st.steps.audio.detail, /실패 2/);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

// Generating a script spends real money on claude-cli. The chapter map is free (PD gate +
// deterministic chaptering, no LLM), so the operator can see the scale before committing.
test("readRunEstimate reports chapter counts and how many are already cached", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-est-run-"));
  try {
    const missing = readRunEstimate({ workspaceRoot: ws, book: "b1", minutes: 120, part: 1 });
    assert.equal(missing.ok, false);

    const dir = join(ws, "exports", "sleep-classics-b1-120min-part1");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "chapter-map.json"), JSON.stringify({
      estMinutes: 240,
      targetTotalKoreanChars: 32400,
      chunks: [
        { chunkId: "b1:ch0000", estKoreanChars: 16200 },
        { chunkId: "b1:ch0001", estKoreanChars: 16200 },
        { chunkId: "b1:ch0002", estKoreanChars: 16200 },
        { chunkId: "b1:ch0003", estKoreanChars: 16200 }
      ]
    }), "utf8");

    const cacheDir = join(ws, "exports", ".adapt-cache", "b1");
    await mkdir(cacheDir, { recursive: true });
    await writeFile(join(cacheDir, "b1_ch0000-sonnet.json"), JSON.stringify({ text: "x" }), "utf8");

    const est = readRunEstimate({ workspaceRoot: ws, book: "b1", minutes: 120, part: 1 });
    assert.equal(est.ok, true);
    assert.equal(est.bookEstMinutes, 240);
    assert.equal(est.totalParts, 2, "240 min of book at a 120 min target");
    assert.equal(est.chaptersInPart, 2);
    assert.equal(est.cachedChapters, 1, "one chapter is already paid for");
    assert.equal(est.chaptersToGenerate, 1);
    assert.equal(est.llmCalls, 2, "1 intro + 1 uncached chapter");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

// generateSeoMetadata read an 8-book hardcoded table while the catalogue holds 78 with
// full metadata. Running gutenberg-103 produced a title of "gutenberg-103", a copyright
// notice crediting "Unknown" instead of Jules Verne, and tags carrying another book's
// name ("오만과편견") on every single video.
test("generateSeoMetadata takes title and author from the catalogue", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-seo-cat-"));
  try {
    await mkdir(join(ws, "data/sleep-classics"), { recursive: true });
    await writeFile(join(ws, "data/sleep-classics/catalog.index.json"), JSON.stringify({
      books: [{
        bookId: "gutenberg-103",
        titleKo: "80일간의 세계 일주",
        titleEn: "Around the World in Eighty Days",
        authorName: "Jules Verne",
        authorDeathYear: 1905,
        firstPublicationYear: 1872
      }]
    }), "utf8");

    const { metadata } = generateSeoMetadata({ workspaceRoot: ws, book: "gutenberg-103", minutes: 120, part: 1 });

    for (const t of metadata.titles) {
      assert.ok(t.title.includes("80일간의 세계 일주"), `raw book id leaked into a title: ${t.title}`);
      assert.ok(!t.title.includes("gutenberg-103"));
    }
    assert.ok(metadata.pdNotice.includes("Jules Verne"), metadata.pdNotice);
    assert.ok(metadata.pdNotice.includes("1905"));
    assert.ok(metadata.pdNotice.includes("1872"));
    assert.ok(!metadata.pdNotice.includes("Unknown"));
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("generateSeoMetadata never tags a video with a different book's name", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-seo-tags-"));
  try {
    await mkdir(join(ws, "data/sleep-classics"), { recursive: true });
    await writeFile(join(ws, "data/sleep-classics/catalog.index.json"), JSON.stringify({
      books: [{ bookId: "gutenberg-103", titleKo: "80일간의 세계 일주", authorName: "Jules Verne", authorDeathYear: 1905, firstPublicationYear: 1872 }]
    }), "utf8");

    const { metadata } = generateSeoMetadata({ workspaceRoot: ws, book: "gutenberg-103", minutes: 120, part: 1 });

    assert.ok(!metadata.tags.includes("오만과편견"), `foreign book name in tags: ${metadata.tags}`);
    assert.ok(!metadata.tags.includes("gutenberg-103"), "the raw id is not a search term");
    assert.ok(metadata.tags.includes("80일간의 세계 일주"));
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("generateSeoMetadata falls back cleanly for a book missing from the catalogue", async () => {
  const ws = await mkdtemp(join(tmpdir(), "sc-seo-miss-"));
  try {
    const { ok, metadata } = generateSeoMetadata({ workspaceRoot: ws, book: "unknown-book", minutes: 90, part: 1 });
    assert.equal(ok, true);
    assert.ok(metadata.titles.length === 3, "still produces a usable pack");
    assert.ok(metadata.pdNotice.length > 0);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});
