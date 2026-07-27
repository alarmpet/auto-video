#!/usr/bin/env node
/**
 * Sleep Classics chapter-image runner.
 *
 * Two independent phases, each a separate click in the console (no auto-cascade):
 *
 *   --prompts   Plan image slots from audio-timeline.json and write an English prompt for
 *               each using the LOCAL Ollama model. Zero external tokens, zero cost.
 *   --generate  Send the prompts that have no image yet to Google Flow, then run the
 *               static-ambient checklist (research.md §7.5 — not an auto-pass).
 *
 * Both phases are resumable: a slot whose prompt/image already exists and whose excerpt
 * is unchanged is left alone, so a partial Flow run is never repeated from scratch.
 *
 * Usage:
 *   node scripts/sleep-classics-images.mjs --book gutenberg-103 --minutes 120 --part 1 --prompts
 *   node scripts/sleep-classics-images.mjs --book gutenberg-103 --minutes 120 --part 1 --generate
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  planChapterImageSlots,
  buildLocalPromptRequest,
  sanitizeImagePrompt,
  runStaticAmbientChecklist,
  planFlowRetry,
  resolveGeneratedImagePath,
  planImageReuse,
  assignSilhouetteProfiles,
  buildStyleSuffix,
  enforceSilhouetteAnchors,
  charactersInSlot,
  buildPromptCacheKey,
  DEFAULT_IMAGE_HOLD_SECONDS
} from "./lib/yadam/images/chapter-image-planner.mjs";
import { createGoogleFlowImageProvider } from "./lib/providers/google-flow/index.mjs";
import { resolveSceneContext, resolveAccountRouterConfig } from "./lib/providers/google-flow/account-router.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

function parseArgs() {
  const args = process.argv.slice(2);
  const out = { book: "gutenberg-1342", minutes: 120, part: 1, phase: null, holdSeconds: DEFAULT_IMAGE_HOLD_SECONDS, only: null, silhouettes: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--book" && args[i + 1]) out.book = args[++i];
    else if (args[i] === "--minutes" && args[i + 1]) out.minutes = parseInt(args[++i], 10);
    else if (args[i] === "--part" && args[i + 1]) out.part = parseInt(args[++i], 10);
    else if (args[i] === "--hold" && args[i + 1]) out.holdSeconds = parseInt(args[++i], 10);
    // Regenerate just these slots (comma separated), e.g. --only img-0003,img-0007
    else if (args[i] === "--only" && args[i + 1]) out.only = args[++i].split(",").map(s => s.trim()).filter(Boolean);
    else if (args[i] === "--silhouettes") out.silhouettes = true;
    else if (args[i] === "--no-silhouettes") out.silhouettes = false;
    else if (args[i] === "--prompts") out.phase = "prompts";
    else if (args[i] === "--generate") out.phase = "generate";
  }
  return out;
}

function jobDirFor({ workspaceRoot, book, minutes, part }) {
  return join(workspaceRoot, "exports", `sleep-classics-${book}-${minutes}min-part${part}`);
}

function loadHostConfigSync(workspaceRoot) {
  const p = join(workspaceRoot, "config/host.local.json");
  if (!existsSync(p)) return {};
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return {}; }
}

/** Book title from the compiled catalogue, used to give the prompt writer its bearings. */
function resolveBookTitle(workspaceRoot, bookId) {
  for (const rel of ["data/sleep-classics/catalog.index.json", "data/sleep-classics/catalog-pack.json"]) {
    const p = join(workspaceRoot, rel);
    if (!existsSync(p)) continue;
    try {
      const entry = (JSON.parse(readFileSync(p, "utf8")).books || []).find(b => b.bookId === bookId);
      if (entry) return entry.titleKo || entry.titleEn || null;
    } catch {}
  }
  return null;
}

const excerptHash = text => createHash("sha256").update(String(text), "utf8").digest("hex").slice(0, 16);

/** ffprobe-backed image inspection for the static-ambient checklist. */
function probeImage(path) {
  if (!existsSync(path)) return null;
  try {
    const out = execSync(
      `ffprobe -v error -select_streams v:0 -show_entries stream=width,height,codec_name -of default=noprint_wrappers=1:nokey=1 "${path}"`,
      { encoding: "utf8" }
    ).trim().split(/\s+/);
    const codec = String(out[2] || "").toLowerCase();
    const format = codec === "mjpeg" ? "jpg" : codec;
    return { width: Number(out[0]) || 0, height: Number(out[1]) || 0, format };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- phase: prompts

export async function writeChapterImagePrompts({
  workspaceRoot = ROOT, book, minutes, part, holdSeconds = DEFAULT_IMAGE_HOLD_SECONDS, fetchImpl = fetch, silhouettes = null
}) {
  const jobDir = jobDirFor({ workspaceRoot, book, minutes, part });
  const timelinePath = join(jobDir, "audio-timeline.json");
  if (!existsSync(timelinePath)) {
    throw new Error(`audio-timeline.json not found at ${timelinePath}. Run TTS synthesis first.`);
  }

  const hostConfig = loadHostConfigSync(workspaceRoot);
  const ollamaBase = hostConfig?.ollama?.baseUrl || "http://127.0.0.1:11434";
  const model = hostConfig?.ollama?.visionModel || "gemma4:12b";

  const timeline = JSON.parse(readFileSync(timelinePath, "utf8"));
  const slots = planChapterImageSlots({ timeline, imageHoldSeconds: holdSeconds });

  // Chapter headings are the only reliable signal of WHERE a chapter happens: a
  // dialogue-heavy excerpt carries no scenery, and without this the model produced 52
  // variations of the same dimly lit study for a book that circles the globe.
  const chapterTitles = (() => {
    const p = join(jobDir, "chapter-map.json");
    if (!existsSync(p)) return new Map();
    try {
      const chunks = JSON.parse(readFileSync(p, "utf8")).chunks || [];
      return new Map(chunks.map(c => [c.chunkId, c.title || null]));
    } catch { return new Map(); }
  })();
  const bookTitle = resolveBookTitle(workspaceRoot, book);

  // Distant back-facing silhouettes, off by default. A silhouette shows only an outline,
  // so identity is held by a fixed per-character description rather than by reference
  // images — see assignSilhouetteProfiles.
  const allowSilhouettes = silhouettes ?? Boolean(hostConfig?.sleepClassics?.images?.silhouettes);
  const speakerMap = (() => {
    const p = join(jobDir, "speaker-map.json");
    if (!existsSync(p)) return { characters: [] };
    try { return JSON.parse(readFileSync(p, "utf8")); } catch { return { characters: [] }; }
  })();
  const silhouetteProfiles = allowSilhouettes ? assignSilhouetteProfiles({ characters: speakerMap.characters || [] }) : {};
  const characterNames = new Map((speakerMap.characters || []).map(c => [c.characterId, c.nameKo || c.characterId]));
  if (allowSilhouettes) {
    console.log(`[sc-images] 실루엣 허용 — 인물 ${Object.keys(silhouetteProfiles).length}명에 고정 윤곽 배정 (원경·뒷모습·얼굴 없음).`);
  }
  console.log(`[sc-images] ${slots.length}개 이미지 슬롯 계획 (${holdSeconds}초마다 전환, 총 ${(timeline.at(-1)?.endMs / 60000).toFixed(1)}분).`);

  const planPath = join(jobDir, "image-plan.json");
  const previous = existsSync(planPath) ? JSON.parse(readFileSync(planPath, "utf8")) : { slots: [] };
  const priorBySlot = new Map((previous.slots || []).map(s => [s.slotId, s]));

  let reused = 0;
  let written = 0;
  const failures = [];

  let previousPrompt = null;
  for (const slot of slots) {
    const chapterTitle = chapterTitles.get(slot.chunkId) || null;
    // The hash covers everything that shapes the prompt, so changing the context
    // invalidates the cache instead of silently reusing a prompt built without it.
    const slotCharacterIds = allowSilhouettes
      ? charactersInSlot({ timeline, startMs: slot.startMs, endMs: slot.endMs }).filter(id => silhouetteProfiles[id])
      : [];
    const slotOutlines = slotCharacterIds.map(id => silhouetteProfiles[id]);
    const hash = buildPromptCacheKey({
      excerpt: slot.excerpt, chapterTitle, bookTitle,
      outlines: allowSilhouettes ? slotOutlines : []
    });
    const prior = priorBySlot.get(slot.slotId);
    // Same slot, same narration -> the prompt would be identical (temperature 0).
    if (prior?.prompt && prior.excerptHash === hash) {
      slot.prompt = prior.prompt;
      slot.excerptHash = hash;
      slot.imagePath = planImageReuse({ slot, prior }).imagePath;
      previousPrompt = slot.prompt;
      reused++;
      continue;
    }

    const req = buildLocalPromptRequest({
      excerpt: slot.excerpt, model, chapterTitle, bookTitle, previousPrompt,
      silhouetteHints: slotCharacterIds.map(id => ({ name: characterNames.get(id) || id, outline: silhouetteProfiles[id] }))
    });
    try {
      const res = await fetchImpl(new URL("/api/generate", ollamaBase), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: req.model, system: req.system, prompt: req.prompt, options: req.options, stream: false, think: false })
      });
      const data = await res.json();
      let prompt = sanitizeImagePrompt(data.response, { allowSilhouettes });
      // Re-inject any outline the model dropped, exactly as the creative pipeline's
      // differentiation allocator does — an outline that varies breaks the illusion.
      if (prompt && slotOutlines.length > 0) {
        const suffix = buildStyleSuffix({ allowSilhouettes });
        prompt = `${enforceSilhouetteAnchors(prompt.replace(`, ${suffix}`, ""), slotOutlines)}, ${suffix}`;
      }
      if (!prompt) throw new Error(`unusable model output: ${JSON.stringify(String(data.response || data.error || "").slice(0, 120))}`);
      slot.prompt = prompt;
      slot.excerptHash = hash;
      slot.imagePath = planImageReuse({ slot, prior }).imagePath;
      previousPrompt = prompt;
      written++;
    } catch (err) {
      failures.push({ slotId: slot.slotId, error: err.message });
      slot.prompt = null;
      slot.excerptHash = hash;
      slot.imagePath = null;
    }

    if (written % 10 === 0 && written > 0) {
      console.log(`[sc-images] Progress: ${reused + written}/${slots.length} slots (${Math.round(((reused + written) / slots.length) * 100)}%)`);
    }
  }

  const plan = {
    schemaVersion: "1.0.0",
    book, minutes, part,
    generationMode: "static-ambient",
    holdSeconds,
    model,
    timelineEndMs: timeline.at(-1)?.endMs || 0,
    allowSilhouettes,
    silhouetteProfiles,
    slots,
    generatedAt: new Date().toISOString()
  };
  writeFileSync(planPath, JSON.stringify(plan, null, 2) + "\n", "utf8");

  console.log(`[sc-images] 프롬프트 작성 완료: 신규 ${written} · 재사용 ${reused} · 실패 ${failures.length} (외부 토큰 0, 로컬 ${model})`);
  if (failures.length > 0) console.warn(`[sc-images] 실패 슬롯: ${failures.map(f => f.slotId).join(", ")}`);
  return { ok: failures.length === 0, planPath, slots: slots.length, written, reused, failures };
}

// --------------------------------------------------------------- phase: generate

export async function generateChapterImages({
  workspaceRoot = ROOT, book, minutes, part, only = null
}) {
  const jobDir = jobDirFor({ workspaceRoot, book, minutes, part });
  const planPath = join(jobDir, "image-plan.json");
  if (!existsSync(planPath)) {
    throw new Error(`image-plan.json not found at ${planPath}. Run --prompts first.`);
  }

  const plan = JSON.parse(readFileSync(planPath, "utf8"));
  const hostConfig = loadHostConfigSync(workspaceRoot);
  const provider = createGoogleFlowImageProvider(hostConfig);

  const pre = await provider.preflight();
  if (!pre.ready) {
    throw new Error(`Google Flow 준비 안 됨: ${pre.details?.error || "unknown"}`);
  }

  const imagesDir = join(jobDir, "images");
  mkdirSync(imagesDir, { recursive: true });

  const targets = plan.slots.filter(s => {
    if (only) return only.includes(s.slotId);
    if (!s.prompt) return false;
    return !(s.imagePath && existsSync(s.imagePath));
  });
  console.log(`[sc-images] Flow 생성 대상 ${targets.length}/${plan.slots.length} 슬롯.`);

  const routerConfig = resolveAccountRouterConfig(hostConfig);
  const slotCount = Math.max(1, routerConfig.slots.length);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Submit no faster than the accounts can absorb. minSubmitGapMs is per slot, so with N
  // slots the sustainable rate is one image every gap/N. Racing ahead of that only makes
  // the provider's pacer reject us, which is both slower and noisier than simply waiting.
  const submitGapMs = Math.ceil((hostConfig?.googleFlow?.minSubmitGapMs ?? 60_000) / slotCount);
  let nextSubmitAtMs = 0;
  console.log(`[sc-images] 계정 ${slotCount}개 · 제출 간격 ${Math.round(submitGapMs / 1000)}초 (계정당 ${Math.round((hostConfig?.googleFlow?.minSubmitGapMs ?? 60_000) / 1000)}초 페이싱).`);

  const failures = [];
  let done = 0;
  for (const [i, slot] of targets.entries()) {
    if (!slot.prompt) {
      failures.push({ slotId: slot.slotId, error: "프롬프트 없음 — --prompts를 먼저 실행하세요." });
      continue;
    }

    // Flow paces submissions per account slot, so one image may have to try several
    // accounts — and wait — before it goes through. Giving up on the first
    // FLOW_RATE_LIMITED produced 3 usable images out of 52 on the first live run.
    const triedSlotIds = [];
    const releaseTimesMs = [];
    let lastError = null;
    while (true) {
      const waitBeforeSubmit = nextSubmitAtMs - Date.now();
      if (waitBeforeSubmit > 0) await sleep(waitBeforeSubmit);
      nextSubmitAtMs = Date.now() + submitGapMs;

      const ctx = resolveSceneContext({ hostConfig, sceneOrder: i, excludedSlotIds: triedSlotIds });
      triedSlotIds.push(ctx.slot.id);
      try {
        const result = await provider.generateAsset({
          jobDir,
          assetId: slot.slotId,
          prompt: slot.prompt,
          aspectRatio: hostConfig?.googleFlow?.aspectRatio || "16:9",
          flowAccountSlotId: ctx.slot.id,
          sceneOrder: i,
          // Same slot + same prompt must never be billed twice.
          idempotencyKey: `${book}-${minutes}-${part}-${slot.slotId}-${slot.excerptHash}`,
          onProgress: p => p?.message && console.log(`[sc-images] ${slot.slotId}: ${p.message}`)
        });
        // The provider reports a job-relative path; anchor it so every later
        // existsSync (QA gate, assembly, console grid) actually finds the file.
        slot.imagePath = resolveGeneratedImagePath(jobDir, result.outputPath);
        lastError = null;
        done++;
        console.log(`[sc-images] Progress: ${done}/${targets.length} images (${Math.round((done / targets.length) * 100)}%) - ${slot.slotId} [${ctx.slot.id}]`);
        break;
      } catch (err) {
        lastError = err;
        if (Number.isFinite(Number(err?.nextAllowedAtMs))) releaseTimesMs.push(Number(err.nextAllowedAtMs));
        const decision = planFlowRetry({ error: err, releaseTimesMs, triedSlotIds, slotCount, nowMs: Date.now() });
        if (decision.action === "give-up") break;
        if (decision.action === "wait") {
          console.log(`[sc-images] 모든 계정 쿨다운 — ${Math.round(decision.waitMs / 1000)}초 대기 후 ${slot.slotId} 재시도`);
          await sleep(decision.waitMs);
          triedSlotIds.length = 0;
          releaseTimesMs.length = 0;
        }
      }
    }

    if (lastError) {
      // Partial failure is expected (Flow pacing / cooldowns): keep what succeeded.
      failures.push({ slotId: slot.slotId, error: lastError.message, triedSlots: [...triedSlotIds] });
      console.error(`[sc-images] ${slot.slotId} 생성 실패 (${triedSlotIds.length}회 시도): ${lastError.message}`);
    }
    writeFileSync(planPath, JSON.stringify(plan, null, 2) + "\n", "utf8");
  }

  // static-ambient gate — a profile without character art still gets a real check.
  const report = runStaticAmbientChecklist({
    slots: plan.slots,
    timelineEndMs: plan.timelineEndMs,
    probe: probeImage
  });
  writeFileSync(join(jobDir, "image-qa-report.json"), JSON.stringify(report, null, 2) + "\n", "utf8");

  const manifest = {
    schemaVersion: "1.0.0",
    book, minutes, part,
    generationMode: "static-ambient",
    gateType: report.gateType,
    qaOk: report.ok,
    slots: plan.slots.map(s => ({
      slotId: s.slotId, chunkId: s.chunkId,
      startMs: s.startMs, endMs: s.endMs,
      imagePath: s.imagePath || null
    })),
    generatedAt: new Date().toISOString()
  };
  writeFileSync(join(jobDir, "chapter-image-manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

  if (!report.ok) {
    console.warn(`[sc-images] static-ambient 체크리스트 실패 ${report.failures.length}건: ${report.failures.slice(0, 5).map(f => `${f.slotId || "-"}/${f.check}`).join(", ")}`);
  } else {
    console.log(`[sc-images] static-ambient 체크리스트 통과 (${report.slotCount}슬롯, ${report.passedChecks.join(", ")}).`);
  }

  return { ok: report.ok && failures.length === 0, jobDir, generated: done, failures, report };
}

if (process.argv[1] && process.argv[1].endsWith("sleep-classics-images.mjs")) {
  const args = parseArgs();
  if (!args.phase) {
    console.error("--prompts 또는 --generate 중 하나를 지정하세요.");
    process.exit(2);
  }
  const run = args.phase === "prompts"
    ? writeChapterImagePrompts({ workspaceRoot: process.cwd(), ...args })
    : generateChapterImages({ workspaceRoot: process.cwd(), ...args });
  const result = await run;
  if (!result.ok) process.exitCode = 1;
}
