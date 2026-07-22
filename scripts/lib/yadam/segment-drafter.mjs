// scripts/lib/yadam/segment-drafter.mjs
// Pass 2: sequential draftNextSegment (shortform) OR draftAllEpisodesPass2 (longform parallel)
import { join, dirname, resolve } from "node:path";
import { readFile, writeFile, mkdir, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { loadJob } from "../pipeline/job-store.mjs";
import { writeCanonicalJson, readJson } from "../pipeline/atomic-store.mjs";
import { registerArtifact } from "../pipeline/artifact-store.mjs";
import { transitionJob, acquireLock, releaseLock } from "../pipeline/state-machine.mjs";
import { hashCanonical } from "../pipeline/canonical-json.mjs";
import { loadYadamReferences } from "./reference-store.mjs";
import { runYadamJsonStage } from "./codex-json-stage.mjs";
import { buildRetrievalPacket } from "./corpus/retrieval.mjs";
import { buildBeatRepairInput, buildSegmentContextCard } from "./segment-context-card.mjs";

function drafterError(code, message, details) {
  const error = new Error(message);
  error.code = code;
  if (details) error.details = details;
  return error;
}

/** Simple async mutex for artifact-manifest / pipeline-state writes */
function createMutex() {
  let chain = Promise.resolve();
  return function withLock(fn) {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
}

export function checkSegmentHardGates(payload, plannedSegment, isFirst, isLast, hookBrief, fixedEnding, previousSegment) {
  const violations = [];

  if (!payload.text) {
    violations.push("Segment is missing text content");
  }

  if (payload.scenes && Array.isArray(payload.scenes)) {
    let continuousCount = 0;
    payload.scenes.forEach((scene, idx) => {
      const delivery = scene.delivery || {};
      if (delivery.continuousNext) {
        continuousCount++;
        if (continuousCount > 4) {
          violations.push("Too many consecutive continuousNext scenes");
        }
      } else {
        continuousCount = 0;
      }

      if (idx === payload.scenes.length - 1 && delivery.continuousNext) {
        violations.push("Last scene in segment must have continuousNext: false");
      }
      if (scene.sceneRole === "fixed_ending" && delivery.continuousNext) {
        violations.push("Fixed ending scenes must have continuousNext: false");
      }
    });

    if (isFirst) {
      const introScenes = payload.scenes.filter(s => s.sceneRole === "story_intro");
      const introTextConcat = introScenes.map(s => s.text).join(" ").normalize("NFC");
      if (hookBrief && hookBrief.sentences) {
        const expectedIntroText = hookBrief.sentences.map(s => s.text).join(" ").normalize("NFC");
        if (introTextConcat.replace(/\s+/g, "") !== expectedIntroText.replace(/\s+/g, "")) {
          violations.push("Story intro text does not match hook brief");
        }
      }
    }

    if (isLast) {
      const endingScenes = payload.scenes.filter(s => s.sceneRole === "fixed_ending");
      if (endingScenes.length !== 3) {
        violations.push("Expected exactly 3 fixed ending scenes");
      } else if (fixedEnding) {
        endingScenes.forEach((s, idx) => {
          if (s.text.normalize("NFC").trim() !== fixedEnding[idx].normalize("NFC").trim()) {
            violations.push(`Fixed ending scene ${idx + 1} text mismatch`);
          }
        });
      }
    }
  }

  return violations;
}

function loadEpisodeContext(episodeOutlineDoc, plannedSegment, segmentIndex) {
  if (!episodeOutlineDoc || episodeOutlineDoc.skipped || !Array.isArray(episodeOutlineDoc.episodes)) {
    return { episodeCard: null, storySoFar: { segments: [] }, plantedForRecovery: [] };
  }
  const episodeCard =
    episodeOutlineDoc.episodes.find(
      e => e.episodeNo === plannedSegment.chapterIndex || e.episodeNo === segmentIndex + 1
    ) || null;
  const prevEp = episodeOutlineDoc.episodes.find(e => e.episodeNo === (episodeCard?.episodeNo || 0) - 1);
  const nextEp = episodeOutlineDoc.episodes.find(e => e.episodeNo === (episodeCard?.episodeNo || 0) + 1);
  const storySoFar = {
    segments: episodeOutlineDoc.episodes
      .filter(e => e.episodeNo < (episodeCard?.episodeNo || 999))
      .map(e => ({
        episodeNo: e.episodeNo,
        summary: `${e.goal} / ${e.stateChangeSummary}`,
        revealedFacts: [e.stateChangeSummary].filter(Boolean),
        openThreads: (e.plantForeshadowing || []).map(p => p.id)
      })),
    previousEpisode: prevEp
      ? { episodeNo: prevEp.episodeNo, goal: prevEp.goal, stateChange: prevEp.stateChangeSummary }
      : null,
    nextEpisodeHint: nextEp ? { episodeNo: nextEp.episodeNo, goal: nextEp.goal } : null
  };
  let plantedForRecovery = [];
  if (episodeCard?.recoverForeshadowing?.length && episodeOutlineDoc.plantTextIndex) {
    plantedForRecovery = episodeCard.recoverForeshadowing.map(r => {
      const plant = episodeOutlineDoc.plantTextIndex[r.id] || {};
      return {
        id: r.id,
        plantedText: plant.plantedText || plant.hint || null,
        plantEpisode: plant.plantEpisode || null,
        recoveryNote: r.recoveryNote || null
      };
    });
  }
  return { episodeCard, storySoFar, plantedForRecovery };
}

function buildMockSegmentPayload({ plannedSegment, isFirst, isLast, hookBrief, fixedEnding, episodeCard }) {
  const scenes = [];
  if (isFirst && hookBrief?.sentences) {
    for (const s of hookBrief.sentences) {
      scenes.push({
        text: s.text,
        sceneRole: "story_intro",
        delivery: { continuousNext: true }
      });
    }
  }
  const body =
    episodeCard != null
      ? `${episodeCard.goal}. ${episodeCard.conflict}. ${episodeCard.stateChangeSummary}.`
      : `세그먼트 ${plannedSegment.segmentId} 본문.`;
  // pad toward targetCharacters lightly for mock
  const target = plannedSegment.targetCharacters || 800;
  let text = body;
  while (text.length < Math.min(target, 2000)) {
    text += ` ${body}`;
  }
  scenes.push({
    text,
    sceneRole: "body",
    delivery: { continuousNext: !isLast }
  });
  if (isLast && fixedEnding) {
    for (const line of fixedEnding) {
      scenes.push({
        text: line,
        sceneRole: "fixed_ending",
        delivery: { continuousNext: false }
      });
    }
  }
  if (scenes.length) {
    scenes[scenes.length - 1].delivery = { continuousNext: false };
  }
  return {
    schemaVersion: "1.0.0",
    segmentId: plannedSegment.segmentId,
    text: scenes.map(s => s.text).join("\n\n"),
    scenes,
    mock: true
  };
}

const MAX_REPAIR_ATTEMPTS = 2;

/**
 * Draft a single segment/episode (Codex or mock). Does not register artifact if withLock provided
 * for deferred registration — always writes segment file.
 */
export async function draftOneSegmentCore({
  jobDir,
  workspaceRoot,
  plan,
  planRecord,
  plannedSegment,
  segmentIndex,
  bible,
  outline,
  references,
  hookBrief,
  episodeOutlineDoc,
  signal,
  runStage
}) {
  const segments = plan.segments;
  const isFirst = segmentIndex === 0;
  const isLast = segmentIndex === segments.length - 1;
  const { episodeCard, storySoFar, plantedForRecovery } = loadEpisodeContext(
    episodeOutlineDoc,
    plannedSegment,
    segmentIndex
  );

  if (plan.requiresEpisodeOutline && (!episodeOutlineDoc || episodeOutlineDoc.skipped)) {
    throw drafterError(
      "episode_outline_required",
      "Longform plan requires planning/episode-outline.json before segment draft"
    );
  }

  // Pass-2 detail seeds (per episode; soft if corpus empty)
  let retrieval = { available: false, seeds: [], policy: null };
  try {
    const packet = await buildRetrievalPacket({
      workspaceRoot,
      stage: "segment_draft",
      context: {
        goal: episodeCard?.goal || plannedSegment?.goal || "",
        conflict: episodeCard?.conflict || "",
        arena: episodeCard?.arenaId || "",
        sourceValue: [episodeCard?.stateChangeSummary, episodeCard?.dominantEmotion]
          .filter(Boolean)
          .join(" "),
        extraTerms: (episodeCard?.arcBeatIds || []).slice(0, 3),
        includeGenreFallbacks: true
      },
      limit: 4,
      maxPreviewChars: 200
    });
    retrieval = {
      available: packet.available,
      policy: packet.policy,
      seeds: packet.seeds.map(s => ({
        seedId: s.seedId,
        title: s.title,
        licenseClass: s.licenseClass,
        allowedUse: s.allowedUse,
        structuralHints: s.structuralHints,
        preview: s.preview
      }))
    };
  } catch {
    /* soft */
  }

  const adaptiveContext = process.env.YADAM_LLM_POLICY === "adaptive";
  const contextCard = adaptiveContext
    ? buildSegmentContextCard({
        storyBible: bible,
        episodeOutline: {
          episodes: [{
            ...episodeCard,
            episodeId: plannedSegment.segmentId,
            castIds: episodeCard?.castIds || []
          }]
        },
        priorSummary: storySoFar.previousEpisode?.stateChange || "",
        segmentId: plannedSegment.segmentId
      })
    : null;

  const stageInput = {
    schemaVersion: "1.0.0",
    segment: plannedSegment,
    episode: episodeCard,
    approvedIntro: isFirst ? hookBrief?.sentences || null : null,
    fixedEnding: isLast ? references.beats.fixedEnding : null,
    storyFacts: adaptiveContext ? undefined : bible,
    canonicalOutline: adaptiveContext ? undefined : outline,
    priorContinuity: adaptiveContext ? undefined : bible.initialContinuity || {},
    priorTail: [], // Pass-2 uses episode outline summaries instead of sequential tail
    storySoFar,
    plantedForeshadowing: plantedForRecovery,
    obligations: plannedSegment.obligations,
    styleRules: references.rules.narrationRules,
    longform: Boolean(plan.requiresEpisodeOutline),
    pass: 2,
    retrieval,
    contextCard
  };

  const segmentId = plannedSegment.segmentId;
  const stageId = `yadam.script.${segmentId}.v1`;
  const promptPath = join(workspaceRoot, "prompts/yadam/segment-draft.md");
  const schemaPath = join(workspaceRoot, "schemas/yadam/segment-draft.schema.json");

  const useMock =
    process.env.YADAM_SEGMENT_DRAFT_MOCK === "1" ||
    process.env.YADAM_SKIP_PREFLIGHT === "1" ||
    process.env.YADAM_EPISODE_OUTLINE_MOCK === "1";

  let resultPayload;
  let lastViolations = [];
  let rejectedOutputHash = "0".repeat(64);

  if (useMock) {
    resultPayload = buildMockSegmentPayload({
      plannedSegment,
      isFirst,
      isLast,
      hookBrief,
      fixedEnding: references.beats.fixedEnding,
      episodeCard
    });
  } else {
    let attempt = 0;
    let lastErr = null;
    while (attempt < MAX_REPAIR_ATTEMPTS) {
      attempt += 1;
      try {
        const stageKey = stageId;
        const input =
          attempt === 1
            ? stageInput
            : {
                ...stageInput,
                violations: lastViolations.sort?.() || lastViolations,
                rejectedOutputHash,
                repairScope: buildBeatRepairInput({
                  segment: resultPayload || { beats: [] },
                  failedBeatIds: (lastViolations || []).map((_, index) => `violation-${index + 1}`),
                  gateErrors: lastViolations
                })
              };
        const result = await runYadamJsonStage({
          jobDir,
          stageId: stageKey,
          promptPath,
          schemaPath,
          input,
          timeoutMs: 480000,
          signal,
          runStage,
          attemptCount: attempt
        });
        const violations = checkSegmentHardGates(
          result.payload,
          plannedSegment,
          isFirst,
          isLast,
          hookBrief,
          references.beats.fixedEnding,
          null
        );
        if (violations.length > 0) {
          lastViolations = violations;
          rejectedOutputHash = hashCanonical(result.payload);
          lastErr = drafterError("segment_hard_gate_failed", violations.join(", "), violations);
          continue;
        }
        resultPayload = result.payload;
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        lastViolations = err.details || [err.message];
        rejectedOutputHash = err.payload ? hashCanonical(err.payload) : rejectedOutputHash;
      }
    }
    if (lastErr || !resultPayload) {
      throw drafterError(
        "segment_gate_failed",
        `Segment ${segmentId} failed after ${MAX_REPAIR_ATTEMPTS} attempts: ${lastErr?.message || "unknown"}`,
        { segmentId, attempts: MAX_REPAIR_ATTEMPTS }
      );
    }
  }

  // Local scene ids (global renumber happens after parallel batch)
  const payload = {
    ...resultPayload,
    segmentId,
    episodeNo: episodeCard?.episodeNo || segmentIndex + 1,
    scenes: (resultPayload.scenes || []).map((scene, idx) => ({
      ...scene,
      sceneId: `ep${String(segmentIndex + 1).padStart(2, "0")}-s${String(idx + 1).padStart(3, "0")}`
    }))
  };

  const segmentFilename = `script/chapters/segment-${segmentId.slice(-2)}.json`;
  const segmentPath = join(jobDir, segmentFilename);
  await mkdir(join(jobDir, "script/chapters"), { recursive: true });
  const segmentWrite = await writeCanonicalJson(segmentPath, payload);

  return {
    segmentId,
    segmentIndex,
    segmentFilename,
    sha256: segmentWrite.sha256,
    payload,
    stageInput,
    planRecordSha: planRecord.sha256
  };
}

async function registerSegmentResult(jobDir, draft, withLock) {
  const doReg = async () => {
    await registerArtifact(jobDir, {
      artifactId: `yadam-script-segment-${draft.segmentId.slice(-2)}`,
      logicalRole: "yadam.script.segment",
      path: draft.segmentFilename,
      sha256: draft.sha256,
      schemaVersion: "1.0.0",
      producerStage: "segment-drafting",
      gateStatus: "pass",
      dependencyHashes: {
        scriptPlan: draft.planRecordSha
      }
    });
    await transitionJob(jobDir, {
      stage: "SEGMENT_DRAFTED",
      to: "running",
      inputHash: hashCanonical(draft.stageInput),
      outputHash: draft.sha256,
      artifactPaths: [draft.segmentFilename]
    });
  };
  if (withLock) return withLock(doReg);
  return doReg();
}

/**
 * Renumber scene IDs globally in episode order after parallel draft.
 */
export async function renumberGlobalSceneIds(jobDir, plan) {
  let ordinal = 1;
  for (const seg of plan.segments) {
    const filename = `script/chapters/segment-${seg.segmentId.slice(-2)}.json`;
    const path = join(jobDir, filename);
    if (!existsSync(path)) continue;
    const doc = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
    if (Array.isArray(doc.scenes)) {
      doc.scenes = doc.scenes.map(sc => ({
        ...sc,
        sceneId: `scene-${String(ordinal++).padStart(4, "0")}`
      }));
      await writeCanonicalJson(path, doc);
      // re-register hash
      const job = await loadJob(jobDir);
      const art = job.manifest.artifacts.find(a => a.path === filename);
      if (art) {
        const { sha256Bytes } = await import("../pipeline/canonical-json.mjs");
        const bytes = await readFile(path);
        art.sha256 = sha256Bytes(bytes);
        // rewrite manifest via register would duplicate — write manifest carefully
        const manifestPath = join(jobDir, "artifact-manifest.json");
        const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
        const mArt = manifest.artifacts.find(a => a.path === filename);
        if (mArt) {
          mArt.sha256 = art.sha256;
          await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
        }
      }
    }
  }
  return { sceneCount: ordinal - 1 };
}

/**
 * Pass 2 parallel: draft all missing longform episodes with limited concurrency.
 */
export async function draftAllEpisodesPass2({ jobDir, signal, concurrency } = {}) {
  const context = await loadJob(jobDir);
  const workspaceRoot = context.workspaceRoot || dirname(dirname(resolve(jobDir)));
  const planRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.script.plan");
  if (!planRecord) throw drafterError("script_plan_missing", "Script plan is missing");

  const plan = JSON.parse(await readFile(join(jobDir, planRecord.path), "utf8"));
  if (!plan.requiresEpisodeOutline) {
    // fallback sequential single-step loop for shortform callers
    let res = { status: "drafted" };
    let guard = 0;
    while (res.status === "drafted" && guard < 50) {
      res = await draftNextSegmentSequential({ jobDir, signal });
      guard += 1;
    }
    return res;
  }

  const limit = Math.max(
    1,
    Math.min(8, Number(concurrency || process.env.YADAM_PASS2_CONCURRENCY || 3))
  );

  const bibleRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.story.bible");
  const outlineRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.outline");
  const bible = JSON.parse(await readFile(join(jobDir, bibleRecord.path), "utf8"));
  const outline = JSON.parse(await readFile(join(jobDir, outlineRecord.path), "utf8"));
  const references = await loadYadamReferences({ rootDir: workspaceRoot });

  let hookBrief = null;
  try {
    const hookRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.hook.brief");
    if (hookRecord) {
      hookBrief = JSON.parse(await readFile(join(jobDir, hookRecord.path), "utf8"));
    }
  } catch {
    /* optional */
  }

  let episodeOutlineDoc = null;
  const eoRec = context.manifest.artifacts.find(a => a.logicalRole === "yadam.episode.outline");
  if (eoRec) {
    episodeOutlineDoc = JSON.parse(await readFile(join(jobDir, eoRec.path), "utf8"));
  }
  if (!episodeOutlineDoc || episodeOutlineDoc.skipped) {
    throw drafterError("episode_outline_required", "Pass 2 requires non-skipped episode outline");
  }

  // Refresh context for already-done check
  const fresh = await loadJob(jobDir);
  const pending = [];
  for (let i = 0; i < plan.segments.length; i++) {
    const seg = plan.segments[i];
    const path = `script/chapters/segment-${seg.segmentId.slice(-2)}.json`;
    const reg = fresh.manifest.artifacts.find(a => a.path === path && a.gateStatus === "pass");
    if (!reg) pending.push({ segmentIndex: i, plannedSegment: seg });
  }

  if (pending.length === 0) {
    return { status: "complete", remainingSegments: 0, drafted: 0, parallel: true };
  }

  const withLock = createMutex();
  const results = [];
  const errors = [];

  async function runPool(items, n) {
    let cursor = 0;
    const workers = Array.from({ length: n }, async () => {
      while (cursor < items.length) {
        if (signal?.aborted) throw Object.assign(new Error("aborted"), { code: "cancelled" });
        const i = cursor++;
        const item = items[i];
        try {
          const draft = await draftOneSegmentCore({
            jobDir,
            workspaceRoot,
            plan,
            planRecord,
            plannedSegment: item.plannedSegment,
            segmentIndex: item.segmentIndex,
            bible,
            outline,
            references,
            hookBrief,
            episodeOutlineDoc,
            signal
          });
          results.push(draft);
        } catch (err) {
          errors.push({
            segmentId: item.plannedSegment.segmentId,
            segmentIndex: item.segmentIndex,
            message: err.message,
            code: err.code
          });
        }
      }
    });
    await Promise.all(workers);
  }

  await runPool(pending, limit);

  // Global scene ids before artifact registration (final hashes)
  results.sort((a, b) => a.segmentIndex - b.segmentIndex);
  let ordinal = 1;
  // Count scenes already present from prior complete segments
  for (let i = 0; i < plan.segments.length; i++) {
    const seg = plan.segments[i];
    const already = results.find(r => r.segmentIndex === i);
    if (already) continue;
    const path = join(jobDir, `script/chapters/segment-${seg.segmentId.slice(-2)}.json`);
    if (!existsSync(path)) continue;
    try {
      const doc = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
      ordinal += doc.scenes?.length || 0;
    } catch {
      /* ignore */
    }
  }
  for (const draft of results) {
    if (Array.isArray(draft.payload.scenes)) {
      draft.payload.scenes = draft.payload.scenes.map(sc => ({
        ...sc,
        sceneId: `scene-${String(ordinal++).padStart(4, "0")}`
      }));
      const w = await writeCanonicalJson(join(jobDir, draft.segmentFilename), draft.payload);
      draft.sha256 = w.sha256;
    }
  }

  if (errors.length) {
    // register successes only
    for (const draft of results) {
      await registerSegmentResult(jobDir, draft, withLock);
    }
    throw drafterError(
      "pass2_partial_failure",
      `Pass 2 failed for ${errors.length}/${pending.length} episodes: ${errors.map(e => e.segmentId).join(", ")}`,
      { errors, succeeded: results.map(r => r.segmentId) }
    );
  }

  for (const draft of results) {
    await registerSegmentResult(jobDir, draft, withLock);
  }

  // Persist cumulative story-so-far for audit / resume
  try {
    await writeStorySoFarArtifact(jobDir, episodeOutlineDoc, results);
  } catch {
    /* soft */
  }

  return {
    status: "complete",
    remainingSegments: 0,
    drafted: results.length,
    parallel: true,
    concurrency: limit,
    sceneCount: ordinal - 1
  };
}

async function writeStorySoFarArtifact(jobDir, episodeOutlineDoc, drafts) {
  if (!episodeOutlineDoc?.episodes) return;
  const draftedNos = new Set(drafts.map(d => d.payload?.episodeNo).filter(Boolean));
  const body = {
    schemaVersion: "1.0.0",
    updatedAt: new Date().toISOString(),
    episodes: episodeOutlineDoc.episodes.map(e => ({
      episodeNo: e.episodeNo,
      arcSection: e.arcSection,
      goal: e.goal,
      stateChangeKind: e.stateChangeKind,
      stateChangeSummary: e.stateChangeSummary,
      arenaId: e.arenaId,
      stakeLevel: e.stakeLevel,
      drafted: draftedNos.has(e.episodeNo) || undefined
    }))
  };
  const rel = "planning/story-so-far.json";
  const w = await writeCanonicalJson(join(jobDir, rel), body);
  try {
    await registerArtifact(jobDir, {
      artifactId: "yadam-story-so-far",
      logicalRole: "yadam.story.so-far",
      path: rel,
      sha256: w.sha256,
      schemaVersion: "1.0.0",
      producerStage: "pass2-draft",
      gateStatus: "pass",
      dependencyHashes: {}
    });
  } catch {
    /* may race / schema — soft */
  }
}

/**
 * Invalidate completed segment artifacts so Pass 2 will re-draft them.
 * @param {string} jobDir
 * @param {string[]} segmentIds e.g. ["segment-03","segment-07"] — empty = all segments
 */
export async function invalidateSegmentsForRedraft(jobDir, segmentIds = []) {
  const leaseId = await acquireLock(jobDir);
  try {
    const manifestPath = join(jobDir, "artifact-manifest.json");
    const manifest = await readJson(manifestPath);
    const only = segmentIds.length ? new Set(segmentIds) : null;
    let n = 0;
    for (const art of manifest.artifacts) {
      if (art.logicalRole !== "yadam.script.segment") continue;
      const m = art.path.match(/segment-(\d{2})/);
      const sid = m ? `segment-${m[1]}` : null;
      if (only && sid && !only.has(sid)) continue;
      if (only && !sid) continue;
      if (art.gateStatus === "pass") {
        art.gateStatus = "fail";
        // schema: invalidatedBy is array when present
        art.invalidatedBy = [`redraft_requested:${new Date().toISOString()}`];
        n += 1;
      }
      try {
        await unlink(join(jobDir, art.path));
      } catch {
        /* file may already be gone */
      }
    }
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    return { invalidated: n };
  } finally {
    await releaseLock(jobDir, leaseId);
  }
}

/**
 * Re-queue only missing/failed episodes (Pass 2 partial retry).
 */
export async function redraftEpisodesPass2({ jobDir, segmentIds, signal, concurrency } = {}) {
  if (segmentIds?.length) {
    await invalidateSegmentsForRedraft(jobDir, segmentIds);
  }
  return draftAllEpisodesPass2({ jobDir, signal, concurrency });
}

/**
 * Sequential single-segment draft (shortform / resume one-by-one).
 */
export async function draftNextSegmentSequential({ jobDir, signal }) {
  const context = await loadJob(jobDir);
  const workspaceRoot = context.workspaceRoot || dirname(dirname(resolve(jobDir)));
  const planRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.script.plan");
  if (!planRecord) throw drafterError("script_plan_missing", "Script plan is missing");

  const plan = JSON.parse(await readFile(join(jobDir, planRecord.path), "utf8"));
  const segments = plan.segments;
  let nextSegmentIndex = -1;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const path = `script/chapters/segment-${seg.segmentId.slice(-2)}.json`;
    const regRecord = context.manifest.artifacts.find(a => a.path === path);
    if (!regRecord || regRecord.gateStatus !== "pass") {
      nextSegmentIndex = i;
      break;
    }
  }

  if (nextSegmentIndex === -1) {
    return { status: "complete", remainingSegments: 0 };
  }

  // prev scene count for sequential global ids
  let prevSceneCount = 0;
  for (let k = 0; k < nextSegmentIndex; k++) {
    try {
      const s = JSON.parse(
        await readFile(join(jobDir, `script/chapters/segment-${segments[k].segmentId.slice(-2)}.json`), "utf8")
      );
      prevSceneCount += s.scenes?.length || 0;
    } catch {
      /* ignore */
    }
  }

  const bibleRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.story.bible");
  const outlineRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.outline");
  const bible = JSON.parse(await readFile(join(jobDir, bibleRecord.path), "utf8"));
  const outline = JSON.parse(await readFile(join(jobDir, outlineRecord.path), "utf8"));
  const references = await loadYadamReferences({ rootDir: workspaceRoot });

  let hookBrief = null;
  if (nextSegmentIndex === 0) {
    const hookRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.hook.brief");
    if (hookRecord) {
      hookBrief = JSON.parse(await readFile(join(jobDir, hookRecord.path), "utf8"));
    }
  }

  let episodeOutlineDoc = null;
  const eoRec = context.manifest.artifacts.find(a => a.logicalRole === "yadam.episode.outline");
  if (eoRec) {
    episodeOutlineDoc = JSON.parse(await readFile(join(jobDir, eoRec.path), "utf8"));
  }

  const draft = await draftOneSegmentCore({
    jobDir,
    workspaceRoot,
    plan,
    planRecord,
    plannedSegment: segments[nextSegmentIndex],
    segmentIndex: nextSegmentIndex,
    bible,
    outline,
    references,
    hookBrief,
    episodeOutlineDoc,
    signal
  });

  // Sequential: assign global scene ids immediately
  if (Array.isArray(draft.payload.scenes)) {
    draft.payload.scenes = draft.payload.scenes.map((scene, idx) => ({
      ...scene,
      sceneId: `scene-${String(prevSceneCount + idx + 1).padStart(4, "0")}`
    }));
    const segmentPath = join(jobDir, draft.segmentFilename);
    const w = await writeCanonicalJson(segmentPath, draft.payload);
    draft.sha256 = w.sha256;
  }

  await registerSegmentResult(jobDir, draft, null);

  return {
    status: "drafted",
    segmentId: draft.segmentId,
    relativePath: draft.segmentFilename,
    sha256: draft.sha256,
    remainingSegments: segments.length - (nextSegmentIndex + 1)
  };
}

/**
 * Public entry: longform → parallel Pass 2; shortform → one sequential step
 * (orchestrator still loops while status === drafted for shortform).
 */
export async function draftNextSegment({ jobDir, signal }) {
  const context = await loadJob(jobDir);
  const planRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.script.plan");
  if (!planRecord) throw drafterError("script_plan_missing", "Script plan is missing");
  const plan = JSON.parse(await readFile(join(jobDir, planRecord.path), "utf8"));

  const parallelOff = process.env.YADAM_PASS2_PARALLEL === "0";
  if (plan.requiresEpisodeOutline && !parallelOff) {
    return draftAllEpisodesPass2({ jobDir, signal });
  }
  return draftNextSegmentSequential({ jobDir, signal });
}
