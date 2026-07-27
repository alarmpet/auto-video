/**
 * Sleep-Classics operating console backend.
 *
 * - Engine management (codex/claude/grok/antigravity) — global (host.local.json)
 *   or session (in-memory) selection. Reuses getLlmEngineStatus discovery.
 * - Background task manager: each action runs ONE step, click-driven (token save).
 *   No auto-cascade to the next step.
 * - Action launchers: recommend / script / tts-server / tts / ambient / assemble.
 */

import { spawn, execSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { getLlmEngineStatus } from "../pipeline/llm-stage-runner.mjs";
import { evaluatePdClearance } from "../yadam/corpus/pd-license-gate.mjs";
import { getVoiceCatalog, selectVoiceNarrator, fallbackVoiceFor } from "../yadam/voice-samples.mjs";
import { estimateVoiceModeFromRawSource } from "../yadam/dialogue-extractor.mjs";
import { buildPdLicenseNotice, filterForbiddenEfficacyClaims } from "../yadam/seo-prompt-template.mjs";
import { preflightSupertonicHttp } from "../providers/supertonic-http.mjs";
import { buildAudioConcatPlan } from "../yadam/sleep-assemble-utils.mjs";

const ENGINE_IDS = ["codex-cli", "claude-cli", "grok-build-cli", "antigravity-cli"];

// ---- Session engine & voice (in-memory; overrides global) ----
let sessionEngine = null;
export function getSessionEngine() { return sessionEngine; }

let sessionVoice = null;
export function getSessionVoice() { return sessionVoice; }

export function getVoices(workspaceRoot) {
  const cat = getVoiceCatalog({ workspaceRoot });
  if (sessionVoice) {
    cat.selectedVoice = sessionVoice;
    cat.voices.forEach(v => { v.isSelected = (v.voiceId === sessionVoice); });
  }
  return cat;
}

export function selectVoice({ workspaceRoot, voiceId, scope = "global" }) {
  // Both scopes go through the same gate: a session override that the engine cannot
  // synthesize would be substituted with M4/F4 just as silently as a persisted one.
  const fallbackVoiceId = fallbackVoiceFor(voiceId);
  if (fallbackVoiceId) {
    return {
      ok: false,
      error: `${voiceId}은(는) Supertonic 엔진이 지원하지 않는 음색입니다. 선택해도 실제 낭독은 ${fallbackVoiceId} 목소리로 합성되므로 선택할 수 없습니다.`,
      fallbackVoiceId
    };
  }
  if (scope === "session") {
    sessionVoice = voiceId;
    return { ok: true, selectedVoice: voiceId, scope: "session" };
  }
  const r = selectVoiceNarrator({ workspaceRoot, voiceId, scope: "global" });
  if (r.ok) sessionVoice = null;
  return r;
}

export async function getEngines(workspaceRoot) {
  const status = await getLlmEngineStatus(workspaceRoot);
  return {
    ok: true,
    sessionEngine,
    globalDefault: status.preference?.preferred || null,
    selected: sessionEngine || status.selected,
    engines: ENGINE_IDS.map(id => ({
      id,
      installed: !!status.engines?.[id]?.installed,
      version: status.engines?.[id]?.version || null,
      configuredModel: status.engines?.[id]?.configuredModel || null
    }))
  };
}

export function selectEngine({ engineId, scope, workspaceRoot }) {
  if (!ENGINE_IDS.includes(engineId)) {
    return { ok: false, error: `unknown engine: ${engineId}` };
  }
  if (scope === "session") {
    sessionEngine = engineId;
    return { ok: true, scope, sessionEngine };
  }
  // global: patch host.local.json llm.defaultEngine (atomic-ish)
  const cfgPath = join(workspaceRoot, "config", "host.local.json");
  if (!existsSync(cfgPath)) return { ok: false, error: "host.local.json not found" };
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.llm = cfg.llm || {};
  cfg.llm.defaultEngine = engineId;
  // keep selected engine first in fallbackOrder
  const order = Array.isArray(cfg.llm.fallbackOrder) ? cfg.llm.fallbackOrder : ENGINE_IDS;
  cfg.llm.fallbackOrder = [engineId, ...order.filter(e => e !== engineId)];
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  sessionEngine = null; // global takes over
  return { ok: true, scope: "global", globalDefault: engineId };
}

// ---- Background task manager ----
const tasks = new Map();

export function startTask({ name, argv, env = {}, cwd, meta = {} }) {
  const taskId = `${name}-${randomUUID().slice(0, 8)}`;
  const child = spawn(process.execPath, argv, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  const task = {
    taskId, name, status: "running", code: null,
    startedAt: new Date().toISOString(), endedAt: null,
    log: "", meta, pid: child.pid
  };
  const append = d => {
    task.log += d.toString("utf8");
    if (task.log.length > 200_000) task.log = task.log.slice(-200_000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  child.on("error", err => { task.log += `\n[spawn error] ${err.message}\n`; task.status = "failed"; task.code = -1; task.endedAt = new Date().toISOString(); });
  child.on("close", code => {
    task.code = code;
    task.status = code === 0 ? "done" : "failed";
    task.endedAt = new Date().toISOString();
  });
  tasks.set(taskId, task);
  return { ok: true, taskId, name };
}

export function getTask(taskId) {
  const t = tasks.get(taskId);
  if (!t) return { ok: false, error: "task not found" };
  return {
    ok: true,
    taskId: t.taskId, name: t.name, status: t.status, code: t.code,
    startedAt: t.startedAt, endedAt: t.endedAt, meta: t.meta,
    logTail: t.log.slice(-8000)
  };
}

export function listTasks() {
  return {
    ok: true,
    tasks: [...tasks.values()].map(t => ({
      taskId: t.taskId, name: t.name, status: t.status, code: t.code,
      startedAt: t.startedAt, endedAt: t.endedAt
    })).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
  };
}

// ---- Actions ----

/** Known original-language PD metadata for corpus books (author death / first pub). */
const BOOK_META = {
  "gutenberg-1342": { title: "오만과 편견 (Pride and Prejudice)", authorDeath: 1817, firstPub: 1813, lang: "en", sleepSuitability: "high" },
  "gitenberg-11339-aesop-fables": { title: "이솝 우화 (Aesop's Fables)", authorDeath: -560, firstPub: 1867, lang: "en", sleepSuitability: "high" },
  "gitenberg-1597-andersen-fairy-tales": { title: "안데르센 동화집", authorDeath: 1875, firstPub: 1872, lang: "en", sleepSuitability: "high" },
  "gitenberg-2591-grimms-fairy-tales": { title: "그림 동화집", authorDeath: 1863, firstPub: 1884, lang: "en", sleepSuitability: "review" },
  "gitenberg-4018-japanese-fairy-tales": { title: "일본 옛이야기", authorDeath: 1904, firstPub: 1908, lang: "en", sleepSuitability: "high" },
  "gitenberg-128-arabian-nights": { title: "천일야화 (Arabian Nights)", authorDeath: -800, firstPub: 1885, lang: "en", sleepSuitability: "review" },
  "gitenberg-55539-korean-tales-folklore": { title: "한국 설화·민담", authorDeath: 1900, firstPub: 1913, lang: "en", sleepSuitability: "high" },
  "gitenberg-67180-korean-fairy-tales": { title: "한국 전래동화", authorDeath: 1900, firstPub: 1922, lang: "en", sleepSuitability: "high" }
};

/**
 * Title and author for a book, from the compiled catalogue first.
 *
 * `BOOK_META` above covers 8 books; the catalogue covers 78 with `titleKo`, `authorName`,
 * `authorDeathYear` and `firstPublicationYear`. Reading only the hardcoded table meant
 * gutenberg-103 published as "gutenberg-103" with a copyright notice crediting "Unknown"
 * instead of Jules Verne — on a notice whose whole purpose is attribution.
 */
function resolveBookMetadata(workspaceRoot, bookId) {
  for (const rel of ["data/sleep-classics/catalog.index.json", "data/sleep-classics/catalog-pack.json"]) {
    const p = join(workspaceRoot, rel);
    if (!existsSync(p)) continue;
    try {
      const entry = (JSON.parse(readFileSync(p, "utf8")).books || []).find(b => b.bookId === bookId);
      if (entry) {
        return {
          title: entry.titleKo || entry.titleEn || bookId,
          authorName: entry.authorName || "Unknown",
          authorDeath: entry.authorDeathYear ?? null,
          firstPub: entry.firstPublicationYear ?? null
        };
      }
    } catch {}
  }
  const fallback = BOOK_META[bookId];
  if (fallback) {
    return {
      title: fallback.title,
      authorName: fallback.authorName || "Unknown",
      authorDeath: fallback.authorDeath ?? null,
      firstPub: fallback.firstPub ?? null
    };
  }
  return { title: bookId, authorName: "Unknown", authorDeath: null, firstPub: null };
}

/**
 * Adaptation constants come from the sleep-classics profile so the console's estimates and
 * the chapterizer's actual output cannot drift apart. Previously the compression ratio was
 * hardcoded at 0.39 in two places here.
 */
function loadAdaptationPolicy(workspaceRoot) {
  const defaults = { sourceCompressionRatio: 0.39, charsPerMinute: 270, defaultTargetMinutes: 120, faithfulSingleThresholdMinutes: 180 };
  const profilePath = join(workspaceRoot, "config/profiles/sleep-classics.json");
  if (!existsSync(profilePath)) return defaults;
  try {
    const adaptation = JSON.parse(readFileSync(profilePath, "utf8")).adaptation || {};
    return { ...defaults, ...adaptation };
  } catch {
    return defaults;
  }
}

export function recommendBooks(workspaceRoot, options = {}) {
  const policy = loadAdaptationPolicy(workspaceRoot);
  const targetMinutes = Number(options.targetMinutes) || policy.defaultTargetMinutes;
  const offset = Math.max(0, Number(options.offset || 0));
  const limit = Math.max(1, Math.min(50, Number(options.limit || 5)));
  const categoryFilter = options.category || "all";
  const queryFilter = String(options.query || "").trim().toLowerCase();
  const clearanceFilter = options.clearance || "ACCEPT";

  const map = new Map();

  // 1) Load compiled catalog index if present
  const indexPath = join(workspaceRoot, "data/sleep-classics/catalog.index.json");
  const packPath = join(workspaceRoot, "data/sleep-classics/catalog-pack.json");
  const catPath = existsSync(indexPath) ? indexPath : existsSync(packPath) ? packPath : null;

  if (catPath) {
    try {
      const cat = JSON.parse(readFileSync(catPath, "utf8"));
      (cat.books || []).forEach(b => {
        const clearance = b.clearance || b.intendedClearance || "ACCEPT";
        map.set(b.bookId, {
          bookId: b.bookId,
          title: b.titleKo ? `${b.titleKo} (${b.titleEn})` : b.titleEn || b.bookId,
          titleKo: b.titleKo || "",
          titleEn: b.titleEn || "",
          authorName: b.authorName || "",
          authorDeath: b.authorDeathYear ?? null,
          firstPub: b.firstPublicationYear ?? null,
          category: b.category || "novel",
          sleepSuitability: b.sleepSuitability || "medium",
          clearance,
          sizeChars: b.charCount || 0,
          estParts: b.estParts || 12,
          sourceUrl: b.sourceUrl || ""
        });
      });
    } catch {}
  }

  // 2) Merge local disk raw folders
  const roots = [
    join(workspaceRoot, "data/yadam/corpus/raw/books.gutenberg"),
    join(workspaceRoot, "data/yadam/corpus/raw/github.corpus-repos"),
    join(workspaceRoot, "data/yadam/corpus/raw/manual"),
    join(workspaceRoot, "data/yadam/corpus/raw/gongu"),
    join(workspaceRoot, "data/yadam/corpus/raw/wikisource.ko"),
    join(workspaceRoot, "data/yadam/corpus/raw/wikisource.en")
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const bookId = dir.name;
      const srcPath = join(root, bookId, "source.txt");
      if (!existsSync(srcPath)) continue;
      const meta = BOOK_META[bookId] || { title: bookId, authorDeath: null, firstPub: null, lang: "en", sleepSuitability: "review" };
      const clearance = evaluatePdClearance({
        sourceEditionId: bookId, sourceSha256: "0".repeat(64), language: meta.lang || "en",
        authorDeathYear: meta.authorDeath, firstPublicationYear: meta.firstPub,
        licenseClass: "public_domain", translationOf: null, modernEditionRisk: "low"
      });
      let sizeChars = 0;
      let voiceModeHint = null;
      try {
        const raw = readFileSync(srcPath, "utf8");
        sizeChars = raw.length;
        // Free pre-generation hint (Tier A regex on the untranslated source) — lets
        // the book list show "multi-voice likely" before any adaptation cost is spent.
        voiceModeHint = estimateVoiceModeFromRawSource(raw);
      } catch {}

      const existing = map.get(bookId) || {};
      const estMin = sizeChars
        ? Math.round((sizeChars * policy.sourceCompressionRatio) / policy.charsPerMinute)
        : policy.defaultTargetMinutes;
      // A book longer than the target serialises into several parts. The console used to
      // report estParts: 1 unconditionally while the adapter quietly generated part 1 only.
      const estParts = Math.max(1, Math.ceil(estMin / targetMinutes));
      map.set(bookId, {
        bookId,
        title: existing.title || meta.title,
        titleKo: existing.titleKo || meta.title,
        titleEn: existing.titleEn || bookId,
        authorName: existing.authorName || "",
        authorDeath: existing.authorDeath ?? meta.authorDeath,
        firstPub: existing.firstPub ?? meta.firstPub,
        category: existing.category || "novel",
        sleepSuitability: existing.sleepSuitability || meta.sleepSuitability,
        clearance: existing.clearance || clearance.decision,
        sizeChars: sizeChars || existing.sizeChars || 0,
        estMinutes: estMin,
        mode: estMin <= policy.faithfulSingleThresholdMinutes ? "faithful-single" : "abridged-night",
        estParts,
        sourceUrl: existing.sourceUrl || "",
        voiceModeHint: voiceModeHint || existing.voiceModeHint || null
      });
    }
  }

  let allItems = Array.from(map.values());

  // 3) Filter by clearance, category, and query
  let filtered = allItems.filter(b => {
    if (clearanceFilter !== "any" && b.clearance !== clearanceFilter) return false;
    if (categoryFilter !== "all" && b.category !== categoryFilter) return false;
    if (queryFilter) {
      const haystack = `${b.titleKo} ${b.titleEn} ${b.authorName} ${b.bookId}`.toLowerCase();
      if (!haystack.includes(queryFilter)) return false;
    }
    return true;
  });

  // 4) Stable sorting
  const suitRank = { high: 0, medium: 1, review: 2, low: 3 };
  filtered.sort((a, b) =>
    (a.clearance === "ACCEPT" ? 0 : 1) - (b.clearance === "ACCEPT" ? 0 : 1) ||
    (suitRank[a.sleepSuitability] ?? 3) - (suitRank[b.sleepSuitability] ?? 3) ||
    a.estParts - b.estParts ||
    a.bookId.localeCompare(b.bookId)
  );

  const paged = filtered.slice(offset, offset + limit);

  return {
    ok: true,
    books: paged,
    totalCount: filtered.length,
    offset,
    limit,
    hasMore: offset + paged.length < filtered.length,
    category: categoryFilter,
    query: queryFilter,
    clearance: clearanceFilter
  };
}

export function startScript({ workspaceRoot, book, minutes = 120, part = 1, authorDeath, firstPub, engine, voiceMode = "auto" }) {
  const meta = BOOK_META[book] || {};
  const finalAuthorDeath = authorDeath != null ? authorDeath : meta.authorDeath;
  const finalFirstPub = firstPub != null ? firstPub : meta.firstPub;
  const finalPart = Math.max(1, Number(part || 1));

  const argv = [
    "scripts/sleep-classics-adapt.mjs",
    "--book", String(book),
    "--minutes", String(minutes),
    "--part", String(finalPart),
    "--voice-mode", String(voiceMode)
  ];
  if (finalAuthorDeath != null) argv.push("--author-death", String(finalAuthorDeath));
  if (finalFirstPub != null) argv.push("--first-pub", String(finalFirstPub));
  const chosen = engine || sessionEngine || null;
  if (chosen) argv.push("--engine", chosen);
  return startTask({
    name: "sc-script", argv, cwd: workspaceRoot,
    env: chosen ? { YADAM_LLM_ENGINE: chosen } : {},
    meta: { book, minutes, part: finalPart, engine: chosen, voiceMode }
  });
}

/**
 * Chapter images, phase 1: plan slots from the audio timeline and write an English prompt
 * for each with the LOCAL Ollama model. No external tokens, so this is safe to re-run.
 */
export function startImagePrompts({ workspaceRoot, book, minutes = 120, part = 1, holdSeconds }) {
  const argv = [
    "scripts/sleep-classics-images.mjs",
    "--book", String(book), "--minutes", String(minutes), "--part", String(part), "--prompts"
  ];
  if (holdSeconds) argv.push("--hold", String(holdSeconds));
  return startTask({ name: "sc-image-prompts", argv, cwd: workspaceRoot, meta: { book, minutes, part } });
}

/** Chapter images, phase 2: send prompts without an image to Flow, then run the QA gate. */
export function startImageGenerate({ workspaceRoot, book, minutes = 120, part = 1, only = null }) {
  const argv = [
    "scripts/sleep-classics-images.mjs",
    "--book", String(book), "--minutes", String(minutes), "--part", String(part), "--generate"
  ];
  if (Array.isArray(only) && only.length > 0) argv.push("--only", only.join(","));
  return startTask({ name: "sc-image-generate", argv, cwd: workspaceRoot, meta: { book, minutes, part, only } });
}

/** The planned image slots with their prompts and current render state, for the UI grid. */
export function listChapterImages({ workspaceRoot, book, minutes = 120, part = 1 }) {
  const dir = join(workspaceRoot, "exports", `sleep-classics-${book}-${minutes}min-part${part}`);
  const plan = readJsonIfPresent(join(dir, "image-plan.json"));
  if (!plan) return { ok: false, error: "image-plan.json 없음 — 먼저 프롬프트를 생성하세요." };
  const qa = readJsonIfPresent(join(dir, "image-qa-report.json"));

  return {
    ok: true,
    holdSeconds: plan.holdSeconds,
    model: plan.model,
    qa: qa ? { ok: qa.ok, gateType: qa.gateType, failures: qa.failures } : null,
    slots: (plan.slots || []).map(s => ({
      slotId: s.slotId,
      chunkId: s.chunkId,
      startMs: s.startMs,
      endMs: s.endMs,
      prompt: s.prompt || null,
      hasImage: Boolean(s.imagePath && existsSync(s.imagePath)),
      imageUrl: s.imagePath && existsSync(s.imagePath)
        ? `/api/actions/sc/image-file?book=${encodeURIComponent(book)}&minutes=${minutes}&part=${part}&slot=${encodeURIComponent(s.slotId)}`
        : null
    }))
  };
}

/** Resolves a slot's rendered image inside the job dir (sandboxed by slotId lookup). */
export function resolveChapterImagePath({ workspaceRoot, book, minutes = 120, part = 1, slotId }) {
  const dir = join(workspaceRoot, "exports", `sleep-classics-${book}-${minutes}min-part${part}`);
  const plan = readJsonIfPresent(join(dir, "image-plan.json"));
  const slot = (plan?.slots || []).find(s => s.slotId === slotId);
  if (!slot?.imagePath || !existsSync(slot.imagePath)) return null;
  // Only ever serve a path the plan itself recorded, and only from inside the job dir.
  const real = resolve(slot.imagePath);
  return real.startsWith(resolve(dir)) ? real : null;
}

/** Curated sleep-ambient image prompts (token 0). Neutral style, no persons/trademarks. */
export function ambientPrompts() {
  const style = "cinematic, soft focus, muted low-contrast palette, gentle grain, calm nighttime mood, no people, no text, 16:9";
  return {
    ok: true,
    note: "외부 이미지 도구(Flow/Midjourney 등)로 생성 후 data/sleep-classics/ambient/ 에 배치. commercialOk 라이선스 확인 필수.",
    prompts: [
      `a quiet moonlit night sky over rolling hills, scattered soft stars, ${style}`,
      `a warm fireplace glowing in a dim old study, embers and soft shadows, ${style}`,
      `rain streaming down a window at night, blurred warm lights beyond, ${style}`,
      `a candlelit antique desk with an open book, dust motes in still air, ${style}`,
      `a foggy autumn garden at dawn, muted greens and greys, ${style}`,
      `snow falling gently outside a cottage window, faint amber glow, ${style}`,
      `a calm lake at dusk reflecting a lavender sky, still water, ${style}`,
      `soft morning light through sheer curtains in an empty quiet room, ${style}`
    ]
  };
}

/**
 * Free dry run: PD clearance + deterministic chaptering only, no LLM call. Produces
 * chapter-map.json, which readRunEstimate turns into a "what will this cost" read-out.
 */
export function startDryRun({ workspaceRoot, book, minutes = 120, part = 1, authorDeath, firstPub, engine }) {
  const meta = BOOK_META[book] || {};
  const argv = [
    "scripts/sleep-classics-adapt.mjs",
    "--book", String(book),
    "--minutes", String(minutes),
    "--part", String(Math.max(1, Number(part || 1))),
    "--dry"
  ];
  const finalAuthorDeath = authorDeath != null ? authorDeath : meta.authorDeath;
  const finalFirstPub = firstPub != null ? firstPub : meta.firstPub;
  if (finalAuthorDeath != null) argv.push("--author-death", String(finalAuthorDeath));
  if (finalFirstPub != null) argv.push("--first-pub", String(finalFirstPub));
  const chosen = engine || sessionEngine || null;
  if (chosen) argv.push("--engine", chosen);
  return startTask({ name: "sc-dry", argv, cwd: workspaceRoot, meta: { book, minutes, part } });
}

/**
 * Renders the opening `seconds` of narration so a voice can be judged without listening
 * through hundreds of scene fragments. Costs one ffmpeg concat, no tokens.
 */
export function buildAudioPreview({ workspaceRoot, book, minutes = 120, part = 1, seconds = 90 }) {
  const dir = join(workspaceRoot, "exports", `sleep-classics-${book}-${minutes}min-part${part}`);
  const timeline = readJsonIfPresent(join(dir, "audio-timeline.json"));
  if (!Array.isArray(timeline) || timeline.length === 0) {
    return { ok: false, error: "음성이 아직 생성되지 않았습니다." };
  }

  const limitMs = seconds * 1000;
  const head = timeline.filter(t => (t.startMs || 0) < limitMs);
  const plan = buildAudioConcatPlan(head, { fileExists: existsSync });
  if (plan.entries.length === 0) {
    return { ok: false, error: "재생 가능한 씬 오디오가 없습니다." };
  }

  const previewPath = join(dir, "preview.wav");
  const listPath = join(dir, "audio", "preview-concat.txt");
  const gapsDir = join(dir, "audio", ".gaps");
  mkdirSync(gapsDir, { recursive: true });

  try {
    const first = plan.entries.find(e => e.kind === "scene").path;
    const probe = execSync(
      `ffprobe -v error -select_streams a:0 -show_entries stream=sample_rate,channels -of default=noprint_wrappers=1:nokey=1 "${first}"`,
      { encoding: "utf8" }
    ).trim().split(/\s+/).map(Number);
    const sampleRate = probe[0] || 44100;
    const channels = probe[1] || 1;

    const lines = plan.entries.map(e => {
      if (e.kind === "scene") return `file '${e.path.replace(/\\/g, "/")}'`;
      const gapPath = join(gapsDir, `gap-${e.durationMs}ms.wav`);
      if (!existsSync(gapPath)) {
        execSync(
          `ffmpeg -y -f lavfi -i anullsrc=r=${sampleRate}:cl=${channels === 1 ? "mono" : "stereo"} ` +
          `-t ${(e.durationMs / 1000).toFixed(3)} -c:a pcm_s16le "${gapPath}"`,
          { stdio: "pipe" }
        );
      }
      return `file '${gapPath.replace(/\\/g, "/")}'`;
    });
    writeFileSync(listPath, lines.join("\n") + "\n", "utf8");
    execSync(`ffmpeg -y -f concat -safe 0 -i "${listPath}" -t ${seconds} -c:a pcm_s16le "${previewPath}"`, { stdio: "pipe" });
  } catch (err) {
    return { ok: false, error: `미리듣기 생성 실패: ${err.message}` };
  }

  return {
    ok: true,
    seconds,
    scenes: plan.entries.filter(e => e.kind === "scene").length,
    audioUrl: `/api/actions/sc/audio-file?book=${encodeURIComponent(book)}&minutes=${minutes}&part=${part}&file=preview.wav`
  };
}

export function startTtsAction({ workspaceRoot, book, minutes = 120, part = 1, voice, force = false }) {
  const argv = [
    "scripts/sleep-classics-tts.mjs",
    "--book", String(book),
    "--minutes", String(minutes),
    "--part", String(part)
  ];
  if (voice) argv.push("--voice", String(voice));
  // Default is resume: scenes whose text and voice are unchanged reuse the existing WAV.
  if (force) argv.push("--force");
  return startTask({
    name: "sc-tts", argv, cwd: workspaceRoot,
    meta: { book, minutes, part, voice, force }
  });
}

export function startAssembleAction({ workspaceRoot, book, minutes = 120, part = 1 }) {
  const argv = [
    "scripts/sleep-classics-assemble.mjs",
    "--book", String(book),
    "--minutes", String(minutes),
    "--part", String(part)
  ];
  return startTask({
    name: "sc-assemble", argv, cwd: workspaceRoot,
    meta: { book, minutes, part }
  });
}

export function generateSeoMetadata({ workspaceRoot, book, minutes = 120, part = 1 }) {
  const cacheDir = join(workspaceRoot, "exports/.seo-cache");
  mkdirSync(cacheDir, { recursive: true });
  const cachePath = join(cacheDir, `${book}-${minutes}min-part${part}.json`);

  if (existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, "utf8"));
      return { ok: true, cached: true, metadata: cached };
    } catch {}
  }

  const meta = resolveBookMetadata(workspaceRoot, book);
  const pdNotice = buildPdLicenseNotice({
    bookId: book,
    titleKo: meta.title || book,
    authorName: meta.authorName || "Unknown",
    authorDeathYear: meta.authorDeath,
    firstPublicationYear: meta.firstPub
  });

  const metadata = {
    bookId: book,
    minutes,
    part,
    titles: [
      { type: "sleep", title: filterForbiddenEfficacyClaims(`잠 안 오는 밤, 마음이 고요해지는 ${meta.title || book} (${part}부) | 수면 오디오북`) },
      { type: "modern", title: filterForbiddenEfficacyClaims(`${meta.title || book} - 시대를 뛰어넘는 인생의 지혜 (${part}부) | 명작 소설`) },
      { type: "asmr", title: filterForbiddenEfficacyClaims(`스르륵 잠드는 ${meta.title || book} (${part}부) | 귓속말 수면 소설`) }
    ],
    summary3Lines: filterForbiddenEfficacyClaims(`${meta.title || book}의 깊은 감성을 현대적이고 포근한 수면 낭독 톤으로 재해석하였습니다. 편안한 마음으로 깊은 수면에 빠져들어 보세요.`),
    pdNotice,
    fullDescription: filterForbiddenEfficacyClaims(`잠 안 오는 밤, 마음을 가라앉히는 고전 오디오북 수면 낭독입니다.\n\n${pdNotice}`),
    thumbnailCopies: [
      { main: "생각이 너무 많은 밤에", sub: "편안한 수면 낭독" },
      { main: "마음이 조용해지는 소설", sub: "수면 오디오북" }
    ],
    // Tags are derived from this book. They used to end with a hardcoded "오만과편견",
    // so every video in the channel was tagged with Pride and Prejudice.
    tags: filterForbiddenEfficacyClaims(
      [meta.title, meta.authorName !== "Unknown" ? meta.authorName : null, "오디오북", "수면오디오북", "수면소설", "꿀잠", "고전문학", "백색소음"]
        .filter(Boolean)
        .join(", ")
    ),
    hashtags: ["#수면오디오북", "#오디오북", "#수면소설", "#꿀잠", "#고전문학"]
  };

  try { writeFileSync(cachePath, JSON.stringify(metadata, null, 2) + "\n", "utf8"); } catch {}

  return { ok: true, cached: false, metadata };
}

/** Preconditions for TTS/assemble: does a generated script exist for this book? */
export function scriptStatus({ workspaceRoot, book, minutes = 120, part = 1 }) {
  const dir = join(workspaceRoot, "exports", `sleep-classics-${book}-${minutes}min-part${part}`);
  const scriptPath = join(dir, "script.txt");
  const audioDir = join(dir, "audio");
  return {
    dir,
    hasScript: existsSync(scriptPath),
    hasAudio: existsSync(audioDir),
    scriptPath
  };
}

function readJsonIfPresent(path) {
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

/**
 * Where this book/part actually stands, so the console can show a step checklist instead
 * of making the operator click each button to find out it is too early.
 */
export function pipelineStatus({ workspaceRoot, book, minutes = 120, part = 1 }) {
  const dir = join(workspaceRoot, "exports", `sleep-classics-${book}-${minutes}min-part${part}`);
  const policy = loadAdaptationPolicy(workspaceRoot);

  const scriptPath = join(dir, "script.txt");
  const hasScript = existsSync(scriptPath);
  let scriptDetail = "미생성";
  if (hasScript) {
    try {
      const spokenChars = readFileSync(scriptPath, "utf8").replace(/\s+/g, "").length;
      scriptDetail = `약 ${Math.round(spokenChars / policy.charsPerMinute)}분`;
    } catch { scriptDetail = "생성됨"; }
  }

  const timeline = readJsonIfPresent(join(dir, "audio-timeline.json"));
  const ttsReport = readJsonIfPresent(join(dir, "tts-report.json"));
  const failedScenes = Array.isArray(ttsReport?.failedScenes) ? ttsReport.failedScenes.length : 0;
  const hasAudio = Array.isArray(timeline) && timeline.length > 0;
  let audioDetail = timeline ? "미생성" : "미생성";
  if (hasAudio) {
    const runtimeMin = (timeline[timeline.length - 1].endMs || 0) / 60000;
    audioDetail = `${timeline.length}씬 · ${runtimeMin.toFixed(1)}분`;
  }
  if (failedScenes > 0) audioDetail += ` · 실패 ${failedScenes}씬`;

  const hasVideo = existsSync(join(dir, "video.mp4"));

  const steps = {
    script: { done: hasScript, detail: scriptDetail },
    audio: { done: hasAudio, detail: audioDetail, failedScenes, engine: ttsReport?.engine || null },
    assemble: { done: hasVideo, detail: hasVideo ? "video.mp4 생성됨" : "미생성" }
  };

  const nextStep = !hasScript ? "script" : !hasAudio ? "audio" : !hasVideo ? "assemble" : null;
  return { ok: true, dir, steps, nextStep };
}

/**
 * Free pre-flight for a script run. `sleep-classics-adapt.mjs --dry` does the PD gate and
 * the deterministic chaptering without a single LLM call, so once chapter-map.json exists
 * the console can say how many chapters the chosen part holds and how many of them are
 * already paid for in exports/.adapt-cache before any money is spent.
 */
export function readRunEstimate({ workspaceRoot, book, minutes = 120, part = 1 }) {
  const dir = join(workspaceRoot, "exports", `sleep-classics-${book}-${minutes}min-part${part}`);
  const chapterMap = readJsonIfPresent(join(dir, "chapter-map.json"));
  if (!chapterMap || !Array.isArray(chapterMap.chunks)) {
    return { ok: false, error: "chapter-map.json 없음 — 먼저 무료 미리보기(dry run)를 실행하세요.", dir };
  }

  // Mirrors the part slicing in sleep-classics-adapt.mjs: fill each part up to the target
  // Korean char budget, in chunk order.
  const targetChars = chapterMap.targetTotalKoreanChars || (minutes * (loadAdaptationPolicy(workspaceRoot).charsPerMinute));
  const parts = [];
  let cur = [];
  let acc = 0;
  for (const c of chapterMap.chunks) {
    cur.push(c);
    acc += c.estKoreanChars || 0;
    if (acc >= targetChars) { parts.push(cur); cur = []; acc = 0; }
  }
  if (cur.length) parts.push(cur);

  const partChunks = parts[Math.max(0, part - 1)] || [];
  const cacheDir = join(workspaceRoot, "exports", ".adapt-cache", book);
  const cached = new Set(existsSync(cacheDir) ? readdirSync(cacheDir) : []);
  const isCached = chunkId => cached.has(`${chunkId.replace(/[:\\/]/g, "_")}-sonnet.json`);
  const cachedChapters = partChunks.filter(c => isCached(c.chunkId)).length;
  const introCached = cached.has(`intro-part${part - 1}-opus.json`);

  return {
    ok: true,
    dir,
    bookEstMinutes: chapterMap.estMinutes ?? null,
    totalParts: parts.length,
    part,
    chaptersInPart: partChunks.length,
    cachedChapters,
    chaptersToGenerate: partChunks.length - cachedChapters,
    introCached,
    // One premium intro call plus one economy call per uncached chapter.
    llmCalls: (introCached ? 0 : 1) + (partChunks.length - cachedChapters)
  };
}

/** Reads the generated script.txt for browser preview (modal). */
export function readScriptText({ workspaceRoot, book, minutes = 120, part = 1 }) {
  const st = scriptStatus({ workspaceRoot, book, minutes, part });
  if (!st.hasScript) return { ok: false, error: "script not found", dir: st.dir };
  const text = readFileSync(st.scriptPath, "utf8");
  const charCount = text.length;
  // script.txt is the finished Korean narration, so charsPerMinute applies directly. The
  // source→Korean compression ratio must NOT be applied again here; doing so reported 39%
  // of the real runtime. Whitespace is excluded to match the adaptation QA length budget.
  const policy = loadAdaptationPolicy(workspaceRoot);
  const spokenChars = text.replace(/\s+/g, "").length;
  const estMinutes = Math.round(spokenChars / policy.charsPerMinute);
  return { ok: true, text, charCount, spokenChars, estMinutes, scriptPath: st.scriptPath };
}

/** Lists generated TTS audio for browser preview: per-scene wavs, or the merged full_narration.wav after assemble. */
export function listGeneratedAudio({ workspaceRoot, book, minutes = 120, part = 1 }) {
  const dir = join(workspaceRoot, "exports", `sleep-classics-${book}-${minutes}min-part${part}`);
  const fullNarrationPath = join(dir, "full_narration.wav");
  const timelinePath = join(dir, "audio-timeline.json");
  if (existsSync(fullNarrationPath)) {
    return {
      ok: true,
      mode: "merged",
      audioUrl: `/api/actions/sc/audio-file?book=${encodeURIComponent(book)}&minutes=${minutes}&part=${part}&file=full_narration.wav`
    };
  }
  if (!existsSync(timelinePath)) return { ok: false, error: "audio not generated yet" };
  const timeline = JSON.parse(readFileSync(timelinePath, "utf8"));
  const scenes = timeline
    .filter(t => t.wavPath)
    .map(t => ({
      sceneId: t.sceneId,
      textPreview: (t.text || "").slice(0, 40),
      durationSec: (t.durationMs || 0) / 1000,
      audioUrl: `/api/actions/sc/audio-file?book=${encodeURIComponent(book)}&minutes=${minutes}&part=${part}&file=audio/${t.sceneId}.wav`
    }));
  if (scenes.length === 0) return { ok: false, error: "audio not generated yet" };
  return { ok: true, mode: "scenes", scenes };
}

/**
 * Resolves how to launch the Supertonic HTTP server.
 *
 * `supertonic.cli.scriptPath` points at `supertonic3_cli.py`, a one-shot synthesizer that
 * requires --input/--output and has no --serve flag. The long-running server is `app.py`
 * next to it, which is what `supertonic.baseUrl` already points at.
 */
export function resolveSupertonicServerCommand(hostConfig) {
  const st = hostConfig?.supertonic;
  const cli = st?.cli;
  const server = st?.server || {};
  const pythonExecutable = server.pythonExecutable || cli?.pythonExecutable;
  if (!pythonExecutable) {
    return { ok: false, error: "supertonic.cli.pythonExecutable not configured in host.local.json" };
  }

  const scriptPath = server.scriptPath
    || (cli?.scriptPath ? join(dirname(cli.scriptPath), "app.py") : null);
  if (!scriptPath) {
    return { ok: false, error: "supertonic server scriptPath not configured in host.local.json" };
  }

  const port = server.port || (st?.baseUrl ? Number(new URL(st.baseUrl).port || 3093) : 3093);
  return {
    ok: true,
    pythonExecutable,
    scriptPath,
    args: [scriptPath],
    cwd: server.cwd || cli?.cwd || dirname(scriptPath),
    port,
    baseUrl: st?.baseUrl || `http://127.0.0.1:${port}`
  };
}

/** Polls /health until the server answers or the deadline passes. */
async function waitForSupertonicHealth({ baseUrl, deadlineMs, pollIntervalMs = 1000 }) {
  const until = Date.now() + deadlineMs;
  let lastError = null;
  while (Date.now() < until) {
    try {
      return { ok: true, health: await preflightSupertonicHttp({ baseUrl, timeoutMs: 3000 }) };
    } catch (err) {
      lastError = err;
      await new Promise(r => setTimeout(r, pollIntervalMs));
    }
  }
  return { ok: false, error: lastError?.message || "health check timed out" };
}

export async function startTtsServer({ workspaceRoot, hostConfig, readyTimeoutMs = 90_000 }) {
  const cmd = resolveSupertonicServerCommand(hostConfig);
  if (!cmd.ok) return cmd;

  // Already up? Don't spawn a second process fighting for the same port.
  try {
    const health = await preflightSupertonicHttp({ baseUrl: cmd.baseUrl, timeoutMs: 2000 });
    return { ok: true, alreadyRunning: true, baseUrl: cmd.baseUrl, health, note: "Supertonic이 이미 기동되어 있습니다." };
  } catch {}

  const child = spawn(cmd.pythonExecutable, cmd.args, {
    cwd: cmd.cwd || workspaceRoot,
    env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", SUPERTONIC3_PORT: String(cmd.port) },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: true
  });

  // Keep a small ring buffer so a crash-on-startup can be reported instead of swallowed.
  let output = "";
  const append = d => { output = (output + d.toString("utf8")).slice(-4000); };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  let exitCode = null;
  child.on("exit", code => { exitCode = code; });
  child.on("error", err => { output += `\n[spawn error] ${err.message}\n`; exitCode = -1; });
  child.unref();

  const ready = await waitForSupertonicHealth({ baseUrl: cmd.baseUrl, deadlineMs: readyTimeoutMs });
  if (!ready.ok) {
    return {
      ok: false,
      error: exitCode !== null
        ? `Supertonic 서버가 즉시 종료되었습니다 (code ${exitCode}).`
        : `Supertonic 서버가 ${Math.round(readyTimeoutMs / 1000)}초 안에 준비되지 않았습니다: ${ready.error}`,
      baseUrl: cmd.baseUrl,
      logTail: output.slice(-1200)
    };
  }

  return { ok: true, pid: child.pid, baseUrl: cmd.baseUrl, health: ready.health, note: "Supertonic 준비 완료 (/health 확인됨)." };
}
