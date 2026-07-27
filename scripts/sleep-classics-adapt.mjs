#!/usr/bin/env node
/**
 * Focused Sleep-Classics adaptation generator (claude-cli).
 *
 * Produces a real adapted audiobook script from a public-domain corpus book,
 * reusing the tested modules: pd-license-gate, adaptation-source-utils,
 * chapterizer, adaptation-qa, and the prompts/sleep-classics prompt pack.
 *
 * This is the fast path to a tangible script while the full 19-stage orchestrator
 * adaptation branch (M2c) and TTS/CapCut assembly are wired. Deterministic
 * chaptering + claude-cli adaptation + deterministic QA. NO codex.
 *
 * Usage:
 *   node scripts/sleep-classics-adapt.mjs --book gutenberg-1342 --minutes 90 \
 *        --author-death 1817 --first-pub 1813 [--chapters N] [--dry]
 */

import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadHostConfig } from "./lib/pipeline/profile-registry.mjs";
import { loadProfile } from "./lib/pipeline/profile-registry.mjs";
import { evaluatePdClearance } from "./lib/yadam/corpus/pd-license-gate.mjs";
import { stripGutenbergBoilerplate } from "./lib/yadam/corpus/adaptation-source-utils.mjs";
import { buildChapterMap } from "./lib/yadam/corpus/chapterizer.mjs";
import { runAdaptationQa } from "./lib/yadam/corpus/adaptation-qa.mjs";
import { discoverLlmEngines, resolveLlmEnginePreference } from "./lib/providers/llm-engines.mjs";
import { callEngineJson } from "./lib/providers/subscription-call.mjs";
import { ingestGutenbergBook } from "./lib/yadam/corpus/ingest-gutenberg.mjs";
import { readFileSync } from "node:fs";
import { extractDialogueFragments } from "./lib/yadam/dialogue-extractor.mjs";
import { assignVoicesToCharacters, recommendVoiceMode } from "./lib/yadam/character-voice-assigner.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

const ADAPT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["segmentId", "text"],
  properties: {
    segmentId: { type: "string" },
    text: { type: "string", minLength: 1 }
  }
};

/** Resolve the active engine (--engine | YADAM_LLM_ENGINE | host defaultEngine) + its executable. */
async function resolveEngine(hostConfig, requested) {
  const preference = resolveLlmEnginePreference(hostConfig, requested ? { YADAM_LLM_ENGINE: requested } : process.env);
  const discovery = await discoverLlmEngines(hostConfig);
  const order = [preference.preferred, ...preference.fallbackOrder].filter((v, i, a) => a.indexOf(v) === i);
  for (const id of order) {
    const eng = discovery[id];
    if (eng?.installed && eng.executable) return { engineId: id, executable: eng.executable, version: eng.version };
  }
  throw new Error(`no usable engine among: ${order.join(", ")}`);
}

export async function resolveBookSource(bookId) {
  const bases = [
    join(ROOT, "data/yadam/corpus/raw/books.gutenberg", bookId, "source.txt"),
    join(ROOT, "data/yadam/corpus/raw/github.corpus-repos", bookId, "source.txt"),
    join(ROOT, "data/yadam/corpus/raw/manual", bookId, "source.txt"),
    join(ROOT, "data/yadam/corpus/raw/gongu", bookId, "source.txt"),
    join(ROOT, "data/yadam/corpus/raw/wikisource.ko", bookId, "source.txt"),
    join(ROOT, "data/yadam/corpus/raw/wikisource.en", bookId, "source.txt")
  ];

  let foundPath = bases.find(p => existsSync(p));

  // If missing and is a Gutenberg book ID, trigger on-demand ingest
  if (!foundPath && bookId.startsWith("gutenberg-")) {
    const rawId = bookId.replace(/^gutenberg-/, "");
    try {
      console.log(`[resolveBookSource] On-demand fetching missing Gutenberg book ${bookId}…`);
      await ingestGutenbergBook({ workspaceRoot: ROOT, gutenbergId: rawId });
      foundPath = bases.find(p => existsSync(p));
    } catch (err) {
      console.warn(`[resolveBookSource] On-demand ingest failed for ${bookId}: ${err.message}`);
    }
  }

  if (foundPath) {
    const evidencePath = join(dirname(foundPath), "license_evidence.json");
    const evidence = existsSync(evidencePath) ? JSON.parse(await readFile(evidencePath, "utf8")) : {};

    // Auto-fallback missing PD fields from catalog index/pack
    if (evidence.authorDeathYear == null || evidence.firstPublicationYear == null) {
      const catalogPaths = [
        join(ROOT, "data/sleep-classics/catalog.index.json"),
        join(ROOT, "data/sleep-classics/catalog-pack.json")
      ];
      for (const cp of catalogPaths) {
        if (existsSync(cp)) {
          try {
            const cat = JSON.parse(readFileSync(cp, "utf8"));
            const bookMeta = (cat.books || []).find(b => b.bookId === bookId);
            if (bookMeta) {
              if (evidence.authorDeathYear == null && bookMeta.authorDeathYear != null) evidence.authorDeathYear = bookMeta.authorDeathYear;
              if (evidence.firstPublicationYear == null && bookMeta.firstPublicationYear != null) evidence.firstPublicationYear = bookMeta.firstPublicationYear;
              if (!evidence.language && bookMeta.language) evidence.language = bookMeta.language;
            }
          } catch {}
        }
      }
    }

    return { text: await readFile(foundPath, "utf8"), evidence, path: foundPath };
  }

  throw new Error(`book source not found for ${bookId}`);
}

async function main() {
  const args = parseArgs(process.argv);
  const bookId = args.book || "gutenberg-1342";
  const targetMinutes = Number(args.minutes || 120); // sleep-longform default
  const chapterLimit = args.chapters ? Number(args.chapters) : Infinity;
  const dryRun = Boolean(args.dry);

  const hostConfig = await loadHostConfig(ROOT);
  const profile = await loadProfile("sleep-classics", ROOT);
  const engine = await resolveEngine(hostConfig, args.engine || null);
  const isClaude = engine.engineId === "claude-cli";

  const adaptation = profile.adaptation || {};
  // Sleep-audiobook length policy: floor 80 min, up to ~7h. Operator picks the target.
  const floorMin = adaptation.floorMinutes || 80;
  const maxMin = adaptation.maxMinutes || (profile.targetMinutes?.max ?? 420);
  if (targetMinutes < floorMin || targetMinutes > maxMin) {
    throw new Error(`--minutes ${targetMinutes} out of range: must be ${floorMin}..${maxMin} (수면 낭독: 최소 ${floorMin}분, 최대 ${maxMin}분)`);
  }
  console.log(`[sleep-classics] book=${bookId} minutes=${targetMinutes} (floor ${floorMin}, max ${maxMin}) engine=${engine.engineId}(${engine.version || engine.executable})`);

  // 1) Resolve source + PD clearance
  const { text: rawText, evidence } = await resolveBookSource(bookId);
  const clearance = evaluatePdClearance({
    sourceEditionId: bookId,
    sourceSha256: (evidence.sha256 && /^[a-f0-9]{64}$/.test(evidence.sha256)) ? evidence.sha256 : "0".repeat(64),
    sourceUrl: evidence.sourceUrl || null,
    language: evidence.language || "en",
    authorDeathYear: args["author-death"] ? Number(args["author-death"]) : (evidence.authorDeathYear ?? null),
    firstPublicationYear: args["first-pub"] ? Number(args["first-pub"]) : (evidence.firstPublicationYear ?? null),
    licenseClass: evidence.licenseClass || "public_domain",
    translationOf: null,
    modernEditionRisk: "low"
  });
  console.log(`[pd-clearance] decision=${clearance.decision} us=${clearance.jurisdictionChecks.us.status} kr=${clearance.jurisdictionChecks.kr.status} reasons=${clearance.reasons.join("; ")}`);
  if (clearance.decision !== "ACCEPT") {
    throw new Error(`PD clearance ${clearance.decision}: ${clearance.reasons.join("; ")}. Pass --author-death / --first-pub for original-language PD works.`);
  }

  // 2) Strip + chapterize (deterministic)
  const { text: body, strippedHeader, strippedFooter } = stripGutenbergBoilerplate(rawText);
  const chapterMap = buildChapterMap({
    bookId,
    sourceText: body,
    targetMinutes,
    charsPerMinute: adaptation.charsPerMinute || 270,
    sourceCompressionRatio: adaptation.sourceCompressionRatio || 0.7,
    plannedSegmentSeconds: profile.segments?.plannedSeconds || 600
  });
  console.log(`[chapterize] pgHeader=${strippedHeader} pgFooter=${strippedFooter} chunks=${chapterMap.chunkCount} segments=${chapterMap.segmentCount} estMinutes=${chapterMap.estMinutes} (target ${targetMinutes})`);

  const rawPart = args.part ? Number(args.part) : 1;
  const partNum = Math.max(1, rawPart);
  const partIndex = partNum - 1;
  const outDir = join(ROOT, "exports", `sleep-classics-${bookId}-${targetMinutes}min-part${partNum}`);
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "chapter-map.json"), JSON.stringify(chapterMap, null, 2), "utf8");

  // Serialization: a long novel is split into ~targetMinutes "parts". Select the
  // slice of chunks whose cumulative estKoreanChars fills one part (this part index).
  // Sleep-audiobook length policy: each part must be >= floorMinutes (80), and the
  // operator's target may run up to maxMinutes (~7h). A leftover runt part below the
  // floor is merged into the previous part so no episode is shorter than the floor.
  const cpm = adaptation.charsPerMinute || 270;
  const floorMinutes = adaptation.floorMinutes || 80;
  const floorChars = floorMinutes * cpm;
  const targetChars = chapterMap.targetTotalKoreanChars;
  const parts = [];
  {
    let cur = [];
    let acc = 0;
    for (const c of chapterMap.chunks) {
      cur.push(c);
      acc += c.estKoreanChars;
      if (acc >= targetChars) {
        parts.push(cur);
        cur = [];
        acc = 0;
      }
    }
    if (cur.length) parts.push(cur);
  }
  // Merge a sub-floor final part into the previous one (no under-80-min episode).
  if (parts.length >= 2) {
    const lastChars = parts[parts.length - 1].reduce((a, c) => a + c.estKoreanChars, 0);
    if (lastChars < floorChars) {
      const runt = parts.pop();
      parts[parts.length - 1].push(...runt);
    }
  }
  const partChunks = parts[partIndex] || [];
  console.log(`[serialize] novel splits into ${parts.length} parts of ~${targetMinutes}min; running part ${partNum}/${parts.length} (${partChunks.length} chapters)`);
  const chunksToRun = chapterLimit === Infinity ? partChunks : partChunks.slice(0, chapterLimit);
  if (dryRun) {
    console.log(`[dry] would adapt intro + ${chunksToRun.length} chapters. Stopping (dry run).`);
    console.log(`[dry] chapter-map written to ${join(outDir, "chapter-map.json")}`);
    return;
  }

  const introPromptTpl = await readFile(join(ROOT, "prompts/sleep-classics/intro-hook.md"), "utf8");
  const chapterPromptTpl = await readFile(join(ROOT, "prompts/sleep-classics/chapter-adapt.md"), "utf8");

  const adapted = [];
  let totalCost = 0;

  // Per-chunk cache (survives re-runs): reuse already-adapted chapters so
  // recalibration/extension does not re-spend tokens. Keyed by chunkId+model.
  const cacheDir = join(ROOT, "exports", ".adapt-cache", bookId);
  await mkdir(cacheDir, { recursive: true });
  async function adaptCached({ cacheKey, model, prompt, label, tier }) {
    const cachePath = join(cacheDir, `${cacheKey.replace(/[:\\/]/g, "_")}.json`);
    if (existsSync(cachePath)) {
      const cached = JSON.parse(await readFile(cachePath, "utf8"));
      console.log(`${label} cached (${cached.text.length} chars)`);
      return { text: cached.text, cost: 0 };
    }
    // Model flag only applies to claude-cli; other engines use their default.
    const useModel = isClaude ? model : null;
    process.stdout.write(`${label} generating (${engine.engineId}${useModel ? "/" + useModel : ""})... `);
    const res = await callEngineJson({
      engineId: engine.engineId,
      executable: engine.executable,
      prompt,
      schema: ADAPT_SCHEMA,
      model: useModel,
      timeoutMs: 300000
    });
    if (!res.payload || typeof res.payload.text !== "string") {
      throw new Error(`${label} engine returned no text`);
    }
    await writeFile(cachePath, JSON.stringify({ text: res.payload.text }), "utf8");
    console.log(`done (${res.payload.text.length} chars, $${(res.cost || 0).toFixed(4)})`);
    return { text: res.payload.text, cost: res.cost || 0 };
  }

  // 3) Intro (premium = opus)
  const firstChunkText = body.slice(chapterMap.chunks[0].sourceCharRange[0], chapterMap.chunks[0].sourceCharRange[1]);
  const introPrompt = `${introPromptTpl}\n\n[작품 ID] ${bookId}\n[대표 발췌 (2000자)]\n${firstChunkText.slice(0, 2000)}\n\n[목표 길이] ${adaptation.introTargetChars || 400}자 내외 (60~120초)\n\n출력: {"segmentId":"intro","text":"<현대적 재해석 인트로 한국어>"}`;
  const introRes = await adaptCached({ cacheKey: `intro-part${partIndex}-opus`, model: "claude-opus-4-8", prompt: introPrompt, label: "[intro]" });
  totalCost += introRes.cost;
  adapted.push({ segmentId: "intro", chunkId: "intro", text: introRes.text });

  // 4) Chapters (economy = sonnet), with 200-char continuity anchor
  for (let i = 0; i < chunksToRun.length; i++) {
    const chunk = chunksToRun[i];
    const chunkText = body.slice(chunk.sourceCharRange[0], chunk.sourceCharRange[1]);
    const prevTail = i > 0
      ? body.slice(chunksToRun[i - 1].sourceCharRange[1] - (adaptation.continuityAnchorChars || 200), chunksToRun[i - 1].sourceCharRange[1])
      : "";
    const prompt = `${chapterPromptTpl}\n\n[챕터 ID] ${chunk.chunkId}${chunk.title ? ` (${chunk.title})` : ""}\n[직전 청크 말미 (연속성 앵커, 재번역 금지)]\n${prevTail}\n\n[원문 청크]\n${chunkText}\n\n[목표 자수] ${chunk.estKoreanChars}자 내외\n\n출력: {"segmentId":"${chunk.chunkId}","text":"<현대 구어체 각색 한국어>"}`;
    const res = await adaptCached({ cacheKey: `${chunk.chunkId}-sonnet`, model: "claude-sonnet-5", prompt, label: `[chapter ${i + 1}/${chunksToRun.length}] ${chunk.chunkId}` });
    totalCost += res.cost;
    adapted.push({ segmentId: chunk.chunkId, chunkId: chunk.chunkId, text: res.text });
  }

  // 5) Assemble + deterministic QA
  const scriptText = adapted.map(a => a.text).join("\n\n");
  const totalKoreanChars = scriptText.replace(/\s+/g, "").length;
  const lexicon = JSON.parse(await readFile(join(ROOT, "data/sleep-classics/tone-lexicon.json"), "utf8"));
  const qa = runAdaptationQa({
    chapterMap: { ...chapterMap, chunks: chunksToRun },
    adaptedChunks: adapted.filter(a => a.chunkId !== "intro"),
    scriptText,
    introText: adapted[0].text,
    totalKoreanChars,
    lexicon,
    floorMinutes: adaptation.floorMinutes || 80,
    introOpts: { charsPerMinute: adaptation.charsPerMinute || 270, minSeconds: 40, maxSeconds: 180 }
  });

  await writeFile(join(outDir, "script.txt"), scriptText, "utf8");
  await writeFile(join(outDir, "script.json"), JSON.stringify(adapted, null, 2), "utf8");
  await writeFile(join(outDir, "qa-report.json"), JSON.stringify(qa, null, 2), "utf8");

  // 6) Multi-Voice Speaker Attribution (Tier A + Tier B + Tier C)
  const voiceMode = args["voice-mode"] || "auto"; // "auto" | "single" | "multi"
  const fragments = extractDialogueFragments(adapted);
  const recMode = recommendVoiceMode({ fragments, totalScriptChars: totalKoreanChars });

  let runMultiVoice = false;
  if (voiceMode === "multi") runMultiVoice = true;
  else if (voiceMode === "auto" && recMode.recommend === "multi") runMultiVoice = true;

  console.log(`[voice-mode] selected=${voiceMode} recommended=${recMode.recommend} (dialogueRatio=${recMode.dialogueRatio}, fragments=${recMode.fragmentCount})`);

  if (runMultiVoice && fragments.length > 0) {
    try {
      const speakerPromptTpl = await readFile(join(ROOT, "prompts/sleep-classics/speaker-attribution.md"), "utf8");
      const prompt = `${speakerPromptTpl}\n\n[대사 목록 및 문맥]\n${JSON.stringify(fragments.map(f => ({ id: f.fragmentId, quote: f.quote, before: f.contextBefore, after: f.contextAfter })), null, 2)}`;
      
      const SPEAKER_SCHEMA = {
        type: "object",
        properties: {
          characters: {
            type: "array",
            items: {
              type: "object",
              properties: {
                characterId: { type: "string" },
                nameKo: { type: "string" },
                gender: { type: "string" },
                tone: { type: "string" }
              },
              required: ["characterId", "nameKo", "gender"]
            }
          },
          attributions: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                characterId: { type: "string" }
              },
              required: ["id", "characterId"]
            }
          }
        },
        required: ["characters", "attributions"]
      };

      const speakerRes = await adaptCached({
        cacheKey: `speaker-attribution-part${partIndex}`,
        model: "claude-sonnet-5",
        prompt,
        label: "[speaker-attribution]",
        schema: SPEAKER_SCHEMA
      });
      totalCost += speakerRes.cost;

      const speakerResult = JSON.parse(speakerRes.text);
      // Map attributions with quotes
      speakerResult.attributions = (speakerResult.attributions || []).map(attr => {
        const frag = fragments.find(f => f.fragmentId === attr.id);
        return { ...attr, quote: frag ? frag.quote : "", fullQuoteText: frag ? frag.fullQuoteText : "" };
      });

      const narratorVoice = hostConfig?.sleepClassics?.tts?.voice || "M1";
      const charVoiceMap = assignVoicesToCharacters({
        characters: speakerResult.characters || [],
        narratorVoiceId: narratorVoice
      });

      await writeFile(join(outDir, "speaker-map.json"), JSON.stringify(speakerResult, null, 2), "utf8");
      await writeFile(join(outDir, "character-voice-map.json"), JSON.stringify(charVoiceMap, null, 2), "utf8");
      console.log(`[speaker-attribution] assigned ${Object.keys(charVoiceMap).length} character voices: ${JSON.stringify(charVoiceMap)}`);
    } catch (err) {
      console.warn(`[speaker-attribution] fallback to single narrator: ${err.message}`);
    }
  }

  const estMinutes = Math.round((totalKoreanChars / (adaptation.charsPerMinute || 270)) * 10) / 10;
  console.log(`\n[assemble] totalKoreanChars=${totalKoreanChars} estMinutes=${estMinutes} qa=${qa.verdict} cost=$${totalCost.toFixed(4)}`);
  console.log(`[qa] ${qa.checks.map(c => `${c.rule}:${c.ok ? "ok" : "FAIL"}`).join(" ")}`);
  console.log(`[out] ${outDir}`);
}

main().catch(err => {
  console.error(`[error] ${err.message}`);
  process.exit(1);
});
