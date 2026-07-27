// scripts/lib/yadam/script-planner.mjs
import { join, dirname } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { loadJob } from "../pipeline/job-store.mjs";
import { writeCanonicalJson } from "../pipeline/atomic-store.mjs";
import { registerArtifact } from "../pipeline/artifact-store.mjs";
import { transitionJob } from "../pipeline/state-machine.mjs";
import { hashCanonical, sha256Bytes } from "../pipeline/canonical-json.mjs";
import {
  allocateEpisodeSlots,
  isLongformMinutes,
  isShortformMinutes,
  loadArcStructure,
  planningDurationWindow,
  selectArcProfile
} from "./arc-structure.mjs";
import { openIndexAsync, queryMeasuredCpsMedian, upsertJob } from "../pipeline/index-store.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const workspaceRootDefault = join(__dirname, "../../..");

function plannerError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function validateTargetMinutes(minutes) {
  if (typeof minutes !== "number" || minutes < 10 || minutes > 120 || minutes % 10 !== 0) {
    throw plannerError("target_minutes_invalid", "targetMinutes must be 10..120 in 10-minute steps");
  }
  return minutes;
}

export function partitionBeatsContiguously(weights, segmentCount) {
  const N = weights.length;
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const targetWeight = totalWeight / segmentCount;

  const memo = {};
  function solve(index, remainingSegments) {
    const key = `${index},${remainingSegments}`;
    if (key in memo) return memo[key];

    if (remainingSegments === 1) {
      let sum = 0;
      for (let i = index; i < N; i++) sum += weights[i];
      const cost = Math.pow(sum - targetWeight, 2);
      return { cost, cuts: [] };
    }

    let bestCost = Infinity;
    let bestCuts = [];

    for (let i = index + 1; i <= N - remainingSegments + 1; i++) {
      let sum = 0;
      for (let j = index; j < i; j++) sum += weights[j];
      const currentCost = Math.pow(sum - targetWeight, 2);

      const sub = solve(i, remainingSegments - 1);
      const totalCost = currentCost + sub.cost;

      if (totalCost < bestCost) {
        bestCost = totalCost;
        bestCuts = [i, ...sub.cuts];
      } else if (Math.abs(totalCost - bestCost) < 1e-9) {
        const candidateCuts = [i, ...sub.cuts];
        if (compareCuts(candidateCuts, bestCuts) < 0) {
          bestCuts = candidateCuts;
        }
      }
    }

    memo[key] = { cost: bestCost, cuts: bestCuts };
    return memo[key];
  }

  function compareCuts(a, b) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
  }

  const res = solve(0, segmentCount);
  const segments = [];
  let start = 0;
  const cuts = [...res.cuts, N];
  for (let k = 0; k < segmentCount; k++) {
    const end = cuts[k];
    const indices = [];
    for (let i = start; i < end; i++) {
      indices.push(i);
    }
    segments.push(indices);
    start = end;
  }
  return segments;
}

export function buildDurationPlan(targetMinutes, calibratedCharactersPerSecond = 4.2) {
  const totalCharacters = Math.round(targetMinutes * 60 * calibratedCharactersPerSecond);
  const items = [
    { id: "intro", weight: 0.01 },
    { id: "beat-01", weight: 0.03 },
    { id: "beat-02", weight: 0.04 },
    { id: "beat-03", weight: 0.11 },
    { id: "beat-04", weight: 0.04 },
    { id: "beat-05", weight: 0.08 },
    { id: "beat-06", weight: 0.03 },
    { id: "beat-07", weight: 0.06 },
    { id: "beat-08", weight: 0.18 },
    { id: "beat-09", weight: 0.04 },
    { id: "beat-10", weight: 0.12 },
    { id: "beat-11", weight: 0.03 },
    { id: "beat-12", weight: 0.04 },
    { id: "beat-13", weight: 0.02 },
    { id: "beat-14", weight: 0.13 },
    { id: "beat-15", weight: 0.02 },
    { id: "ending", weight: 0.02 }
  ];

  const sumWeights = items.reduce((a, b) => a + b.weight, 0);

  let allocatedSum = 0;
  const allocations = items.map(item => {
    const raw = (item.weight / sumWeights) * totalCharacters;
    const floored = Math.floor(raw);
    allocatedSum += floored;
    return {
      id: item.id,
      raw,
      floored,
      remainder: raw - floored
    };
  });

  const remaining = totalCharacters - allocatedSum;
  const sortedAllocations = [...allocations].sort((a, b) => {
    if (Math.abs(a.remainder - b.remainder) > 1e-9) {
      return b.remainder - a.remainder;
    }
    return a.id.localeCompare(b.id);
  });

  for (let i = 0; i < remaining; i++) {
    const itemToIncrement = sortedAllocations[i];
    const orig = allocations.find(a => a.id === itemToIncrement.id);
    orig.floored += 1;
  }

  return allocations.reduce((acc, item) => {
    acc[item.id] = item.floored;
    return acc;
  }, {});
}

async function resolveCps(workspaceRoot, fallback = 4.2) {
  try {
    const { db, available } = await openIndexAsync({ workspaceRoot });
    if (available && db) {
      const median = queryMeasuredCpsMedian(db);
      if (typeof median === "number" && median > 1 && median < 20) return median;
    }
  } catch {
    /* soft */
  }
  return fallback;
}

function buildShortformSegments({ targetMinutes, outline, cps }) {
  const segmentCount = targetMinutes / 10;
  const beatWeights = [0.03, 0.04, 0.11, 0.04, 0.08, 0.03, 0.06, 0.18, 0.04, 0.12, 0.03, 0.04, 0.02, 0.13, 0.02];
  const beatPartitions = partitionBeatsContiguously(beatWeights, segmentCount);
  const charAllocations = buildDurationPlan(targetMinutes, cps);

  const segments = [];
  for (let sIdx = 0; sIdx < segmentCount; sIdx++) {
    const segmentId = `segment-${String(sIdx + 1).padStart(2, "0")}`;
    const beatIndices = beatPartitions[sIdx];
    const beatsInSeg = beatIndices.map(idx => `beat-${String(idx + 1).padStart(2, "0")}`);

    let targetCharacters = 0;
    if (sIdx === 0) targetCharacters += charAllocations.intro;
    beatsInSeg.forEach(bId => {
      targetCharacters += charAllocations[bId];
    });
    if (sIdx === segmentCount - 1) targetCharacters += charAllocations.ending;

    const obligations = {
      twists: outline.twists.filter(
        t =>
          beatsInSeg.includes(t.beatId) ||
          (sIdx === 0 && t.beatId === "intro") ||
          (sIdx === segmentCount - 1 && t.beatId === "ending")
      ),
      emotionPoints: outline.emotionPoints.filter(
        e =>
          beatsInSeg.includes(e.beatId) ||
          (sIdx === 0 && e.beatId === "intro") ||
          (sIdx === segmentCount - 1 && e.beatId === "ending")
      ),
      themePlacements: outline.themePlacements.filter(
        tp =>
          beatsInSeg.includes(tp.beatId) ||
          (sIdx === 0 && tp.beatId === "intro") ||
          (sIdx === segmentCount - 1 && tp.beatId === "ending")
      ),
      foreshadowing: outline.foreshadowing.filter(
        f => beatsInSeg.includes(f.plantBeatId) || beatsInSeg.includes(f.recoveryBeatId)
      ),
      finaleStages: outline.finaleStages.filter(() => beatsInSeg.includes("beat-14"))
    };

    segments.push({
      segmentId,
      chapterIndex: sIdx + 1,
      beats: beatsInSeg,
      targetCharacters,
      obligations
    });
  }

  return {
    plannerMode: "beat-ratio-v1",
    structureVersion: "beat-structure.v1",
    segmentCount,
    segments,
    episodes: null
  };
}

function buildLongformSegments({ targetMinutes, outline, cps, arcStructure }) {
  const profile = selectArcProfile(arcStructure, targetMinutes);
  if (profile.plannerMode !== "episode-slots-v2") {
    // midform uses same episode allocator
    if (profile.plannerMode === "beat-ratio-v1") {
      return buildShortformSegments({ targetMinutes, outline, cps });
    }
  }

  const allocation = allocateEpisodeSlots(profile, targetMinutes, cps);
  const segments = allocation.episodes.map(ep => {
    const segmentId = `segment-${String(ep.episodeNo).padStart(2, "0")}`;
    const beatsInSeg = ep.arcBeatIds || [];
    const obligations = {
      twists: (outline.twists || []).filter(t => beatsInSeg.includes(t.beatId)),
      emotionPoints: (outline.emotionPoints || []).filter(e => beatsInSeg.includes(e.beatId)),
      themePlacements: (outline.themePlacements || []).filter(tp => beatsInSeg.includes(tp.beatId)),
      foreshadowing: (outline.foreshadowing || []).filter(
        f => beatsInSeg.includes(f.plantBeatId) || beatsInSeg.includes(f.recoveryBeatId)
      ),
      finaleStages: (outline.finaleStages || []).filter(() => beatsInSeg.includes("beat-14")),
      // Longform: Pass-1 will fill these; slots reserved for gates
      episodeStateChangeRequired: true,
      episodeNo: ep.episodeNo,
      arcSection: ep.arcSection
    };

    return {
      segmentId,
      chapterIndex: ep.episodeNo,
      beats: beatsInSeg,
      targetCharacters: ep.targetCharacters,
      obligations,
      // Extra fields used by longform tooling (segment-drafter ignores unknown keys if not spread)
      episodeId: ep.episodeId,
      arcSection: ep.arcSection,
      targetMinutes: ep.targetMinutes
    };
  });

  return {
    plannerMode: "episode-slots-v2",
    structureVersion: "arc-structure.v2",
    arcProfileId: profile.id,
    segmentCount: segments.length,
    segments,
    episodes: allocation.episodes,
    lengthToleranceFraction: allocation.lengthToleranceFraction
  };
}

export async function buildScriptPlan({ jobDir }) {
  const context = await loadJob(jobDir);
  const { request } = context;
  const targetMinutes = validateTargetMinutes(request.targetMinutes);
  const workspaceRoot = context.workspaceRoot || workspaceRootDefault;

  const bibleRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.story.bible");
  if (!bibleRecord) throw plannerError("story_bible_missing", "Story bible is missing");

  const outlineRecord = context.manifest.artifacts.find(a => a.logicalRole === "yadam.outline");
  if (!outlineRecord) throw plannerError("outline_missing", "Outline is missing");

  const outlineBytes = await readFile(join(jobDir, outlineRecord.path));
  const outline = JSON.parse(outlineBytes.toString("utf8"));

  const cps = await resolveCps(workspaceRoot, 4.2);
  let planned;

  if (isShortformMinutes(targetMinutes) || (targetMinutes > 30 && targetMinutes < 80 && !isLongformMinutes(targetMinutes))) {
    // 10–30: always shortform. 40–70: try arc midform if available else shortform-style segments
    if (targetMinutes <= 30) {
      planned = buildShortformSegments({ targetMinutes, outline, cps });
    } else {
      try {
        const arcStructure = await loadArcStructure({ rootDir: workspaceRoot });
        planned = buildLongformSegments({ targetMinutes, outline, cps, arcStructure });
      } catch {
        planned = buildShortformSegments({ targetMinutes, outline, cps });
      }
    }
  } else if (isLongformMinutes(targetMinutes)) {
    const arcStructure = await loadArcStructure({ rootDir: workspaceRoot });
    planned = buildLongformSegments({ targetMinutes, outline, cps, arcStructure });
  } else {
    planned = buildShortformSegments({ targetMinutes, outline, cps });
  }

  const tol =
    planned.lengthToleranceFraction ??
    (isLongformMinutes(targetMinutes) ? 0.08 : 0.2);
  const warningWindow = planningDurationWindow(targetMinutes, tol);

  const approval1Record = context.manifest.artifacts.find(a => a.logicalRole === "yadam.approval.1");
  const bibleBytes = await readFile(join(jobDir, bibleRecord.path));
  const bible = JSON.parse(bibleBytes.toString("utf8"));

  const scriptPlan = {
    schemaVersion: planned.plannerMode === "episode-slots-v2" ? "2.0.0" : "1.0.0",
    jobId: request.jobId,
    semanticContractHash: bible.semanticContractHash,
    storyBibleHash: bibleRecord.sha256,
    approvalOneRevision: bible.approvalOneRevision,
    approvalOneArtifactSetHash: bible.approvalOneArtifactSetHash,
    calibratedCharactersPerSecond: cps,
    planningDurationWarningSeconds: warningWindow,
    acceptedPostTtsRangeSeconds: {
      minimum: Math.round(targetMinutes * 60 * (1 - tol)),
      maximum: Math.round(targetMinutes * 60 * (1 + tol))
    },
    plannerMode: planned.plannerMode,
    structureVersion: planned.structureVersion,
    arcProfileId: planned.arcProfileId || null,
    targetMinutes,
    episodes: planned.episodes,
    // Pass-1 outline required for longform before draft (orchestrator will enforce later)
    requiresEpisodeOutline: planned.plannerMode === "episode-slots-v2",
    segments: planned.segments.map(s => ({
      segmentId: s.segmentId,
      chapterIndex: s.chapterIndex,
      beats: s.beats,
      targetCharacters: s.targetCharacters,
      obligations: s.obligations,
      episodeId: s.episodeId,
      arcSection: s.arcSection,
      targetMinutes: s.targetMinutes
    }))
  };

  const scriptPlanPath = join(jobDir, "planning/script-plan.json");
  const planWrite = await writeCanonicalJson(scriptPlanPath, scriptPlan);
  const scriptPlanHash = planWrite.sha256;

  await registerArtifact(jobDir, {
    artifactId: "yadam-script-plan",
    logicalRole: "yadam.script.plan",
    path: "planning/script-plan.json",
    sha256: scriptPlanHash,
    schemaVersion: scriptPlan.schemaVersion,
    producerStage: "script-planning",
    gateStatus: "pass",
    dependencyHashes: {
      storyBible: bibleRecord.sha256,
      outline: outlineRecord.sha256
    }
  });

  await transitionJob(jobDir, {
    stage: "SCRIPT_PLAN_READY",
    to: "running",
    inputHash: hashCanonical({
      stage: "script_plan",
      requestHash: sha256Bytes(await readFile(join(jobDir, "request.json"))),
      approvalRevisionHash:
        approval1Record?.sha256 || "0000000000000000000000000000000000000000000000000000000000000000",
      outlineHash: outlineRecord.sha256,
      storyBibleHash: bibleRecord.sha256,
      profileHash: context.state.profileHash || "0000000000000000000000000000000000000000000000000000000000000000",
      plannerVersionHash: "arc-v2-2026-07-20",
      plannerMode: planned.plannerMode
    }),
    outputHash: scriptPlanHash,
    artifactPaths: ["planning/script-plan.json"]
  });

  // Soft ops index (file remains SSOT)
  try {
    const { db } = await openIndexAsync({ workspaceRoot });
    upsertJob(db, {
      job_id: request.jobId,
      profile_id: request.profileId,
      target_minutes: targetMinutes,
      seed: request.seed != null ? String(request.seed) : null,
      source_kind: request.source?.kind,
      source_value: request.source?.value,
      status: "running",
      created_at: request.createdAt,
      planned_seconds: targetMinutes * 60
    });
  } catch {
    /* soft */
  }

  return {
    status: "ready",
    relativePath: "planning/script-plan.json",
    sha256: scriptPlanHash,
    segmentCount: planned.segmentCount,
    plannerMode: planned.plannerMode,
    episodeCount: planned.episodes?.length || null
  };
}

export { planningDurationWindow };
