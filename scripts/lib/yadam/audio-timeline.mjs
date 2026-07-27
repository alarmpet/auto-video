import { promises as fsPromises } from "node:fs";
import { join } from "node:path";
import { writeCanonicalJson } from "../pipeline/atomic-store.mjs";
import { registerArtifact } from "../pipeline/artifact-store.mjs";
import { validateSchema } from "../pipeline/schema-registry.mjs";
import { resolveVisualCadence, bandForTiming } from "./images/visual-cadence.mjs";
import { planNarrativeVisualSlots } from "./images/visual-density-planner.mjs";

export function buildAudioTimeline(rows) {
  const sorted = [...rows].sort((a, b) => a.order - b.order);

  // Validate inputs
  let cursor = 0;
  const scenes = sorted.map((row, index) => {
    if (row.order !== index + 1) {
      throw Object.assign(new Error("invalid_audio_timeline_input: order regression or gap"), { code: "invalid_audio_timeline_input" });
    }
    if (!(row.media.durationSeconds > 0)) {
      throw Object.assign(new Error("invalid_audio_timeline_input: nonpositive duration"), { code: "invalid_audio_timeline_input" });
    }
    const startSeconds = cursor;
    const endSeconds = startSeconds + row.media.durationSeconds;
    cursor = endSeconds;
    return {
      ...row,
      durationSeconds: row.media.durationSeconds,
      startSeconds,
      endSeconds
    };
  });

  return {
    scenes,
    measuredAudioSeconds: cursor,
    audioTempoFactor: 1
  };
}

/**
 * Partition a duration into slots based on cadence band min/target/max.
 * @param {number} start
 * @param {number} end
 * @param {"intro"|"body"} timingBand
 * @param {ReturnType<typeof resolveVisualCadence>} cadence
 */
export function partitionRange(start, end, timingBand, cadence) {
  const total = end - start;
  if (total <= 0) return [];

  const band = bandForTiming(cadence, timingBand);
  const config = {
    min: band.minSlotSeconds,
    target: band.targetSlotSeconds,
    max: band.maxSlotSeconds
  };

  let count = Math.max(1, Math.round(total / config.target));
  while (total / count < config.min && count > 1) {
    count--;
  }
  while (total / count > config.max) {
    count++;
  }

  const slotDuration = total / count;
  const slots = [];
  for (let i = 0; i < count; i++) {
    const sStart = start + i * slotDuration;
    const sEnd = sStart + slotDuration;
    slots.push({
      startSeconds: sStart,
      endSeconds: sEnd,
      durationSeconds: slotDuration,
      timingBand,
      extendedHold: false,
      holdReason: null,
      purpose: timingBand === "intro" ? "intro" : "scene"
    });
  }
  return slots;
}

/**
 * @param {object[]} scenes
 * @param {string} segmentId
 * @param {number} segmentStart
 * @param {number} segmentEnd
 * @param {ReturnType<typeof resolveVisualCadence>} [cadence]
 */
export function buildVisualSlots(scenes, segmentId, segmentStart, segmentEnd, cadence) {
  const policy = cadence || resolveVisualCadence({});
  const introEnd = policy.intro.endSeconds;
  let rawSlots = [];

  if (segmentStart < introEnd) {
    const splitPoint = Math.min(segmentEnd, introEnd);
    rawSlots.push(...partitionRange(segmentStart, splitPoint, "intro", policy));
    if (segmentEnd > introEnd) {
      rawSlots.push(...partitionRange(splitPoint, segmentEnd, "body", policy));
    }
  } else {
    rawSlots.push(...partitionRange(segmentStart, segmentEnd, "body", policy));
  }

  // CTA merge — legacy extendedHold exception
  const ctaScene = scenes.find(s => s.segmentId === segmentId && s.narrativeRole === "cta");
  if (ctaScene) {
    const ctaStart = ctaScene.startSeconds;
    const ctaEnd = ctaScene.endSeconds;
    const filteredSlots = [];
    let priorSlot = null;

    for (const slot of rawSlots) {
      if (slot.startSeconds < ctaStart && slot.endSeconds <= ctaStart) {
        filteredSlots.push(slot);
        priorSlot = slot;
      } else if (slot.startSeconds >= ctaStart && slot.endSeconds <= ctaEnd) {
        if (priorSlot) {
          priorSlot.endSeconds = Math.max(priorSlot.endSeconds, slot.endSeconds);
          priorSlot.durationSeconds = priorSlot.endSeconds - priorSlot.startSeconds;
          priorSlot.extendedHold = true;
          priorSlot.holdReason = "cta";
        }
      } else {
        filteredSlots.push(slot);
      }
    }
    rawSlots = filteredSlots;
  }

  // Short tail merge — threshold from cadence
  const shortTailBelow = policy.shortTailMergeBelow ?? policy.body.minSlotSeconds;
  if (rawSlots.length > 1) {
    const lastIdx = rawSlots.length - 1;
    const lastSlot = rawSlots[lastIdx];
    if (lastSlot.timingBand === "body" && lastSlot.durationSeconds < shortTailBelow) {
      const priorSlot = rawSlots[lastIdx - 1];
      priorSlot.endSeconds = lastSlot.endSeconds;
      priorSlot.durationSeconds = priorSlot.endSeconds - priorSlot.startSeconds;
      priorSlot.extendedHold = true;
      priorSlot.holdReason = "short_tail";
      rawSlots.pop();
    }
  }

  return rawSlots;
}

/**
 * @param {object[]} scenes
 * @param {object} [profileOrCadence] — full profile, or pre-resolved cadence
 * @param {object} [hostVisualDensity]
 * @param {object} [options] — { sceneLabels }
 */
export function compileVisualSlots(scenes, profileOrCadence = {}, hostVisualDensity = {}, options = {}) {
  const isCadenceShape =
    profileOrCadence?.intro && profileOrCadence?.body && profileOrCadence?.maxSlots != null && !profileOrCadence?.visual;
  const cadence = isCadenceShape
    ? profileOrCadence
    : resolveVisualCadence(profileOrCadence || {}, hostVisualDensity);
  const profile = isCadenceShape ? { visual: cadence } : profileOrCadence || {};

  // Group scenes by segmentId
  const segmentScenes = {};
  for (const scene of scenes) {
    if (!segmentScenes[scene.segmentId]) {
      segmentScenes[scene.segmentId] = [];
    }
    segmentScenes[scene.segmentId].push(scene);
  }

  // Compute segment boundaries
  const sortedSegmentIds = Object.keys(segmentScenes).sort();
  const segments = [];
  let segCursor = 0;

  for (const segId of sortedSegmentIds) {
    const segScenes = segmentScenes[segId];
    const segDur = segScenes.reduce((sum, s) => sum + s.durationSeconds, 0);
    const startSeconds = segCursor;
    const endSeconds = startSeconds + segDur;
    segCursor = endSeconds;

    segments.push({
      segmentId: segId,
      plannedDurationSeconds: 600,
      measuredAudioSeconds: segDur,
      startSeconds,
      endSeconds
    });
  }

  // D1: global narrative planner (default when not legacy)
  if (!cadence.legacyUniformBody30s) {
    const planned = planNarrativeVisualSlots({
      scenes,
      profile,
      hostVisualDensity,
      sceneLabels: options.sceneLabels || null,
      segments
    });
    if (planned.usedPlanner && planned.visualSlots) {
      return {
        segments: planned.segments || segments,
        visualSlots: planned.visualSlots,
        densityPlan: {
          planner: "narrative-density-v1",
          budget: planned.budget,
          measuredAudioSeconds: planned.measuredAudioSeconds,
          cadenceSource: cadence.source
        }
      };
    }
  }

  // Legacy / fallback: segment-local uniform partition
  let globalSlots = [];
  for (const seg of segments) {
    const slots = buildVisualSlots(
      scenes,
      seg.segmentId,
      seg.startSeconds,
      seg.endSeconds,
      cadence
    );
    for (const slot of slots) {
      slot.segmentId = seg.segmentId;
    }
    globalSlots.push(...slots);
  }

  globalSlots = globalSlots.map((slot, index) => {
    const visualOrder = index + 1;
    const visualSlotId = `visual-slot-${String(visualOrder).padStart(4, "0")}`;

    const overlapping = scenes.filter(scene => {
      return scene.startSeconds < slot.endSeconds && scene.endSeconds > slot.startSeconds;
    });

    const sourceSceneIds = overlapping.map(s => s.sceneId);

    const candidates = overlapping.map(scene => {
      const overlapDur = Math.max(
        0,
        Math.min(scene.endSeconds, slot.endSeconds) - Math.max(scene.startSeconds, slot.startSeconds)
      );
      return {
        sceneId: scene.sceneId,
        overlapDur,
        order: scene.order,
        narrativeRole: scene.narrativeRole
      };
    });

    const nonCta = candidates.filter(c => c.narrativeRole !== "cta");
    const activeCandidates = nonCta.length > 0 ? nonCta : candidates;

    activeCandidates.sort((a, b) => {
      if (Math.abs(a.overlapDur - b.overlapDur) > 0.001) {
        return b.overlapDur - a.overlapDur;
      }
      return a.order - b.order;
    });

    const primarySceneId = activeCandidates[0]?.sceneId || null;

    return {
      visualSlotId,
      visualOrder,
      segmentId: slot.segmentId,
      sourceSceneIds,
      primarySceneId,
      startSeconds: slot.startSeconds,
      endSeconds: slot.endSeconds,
      durationSeconds: slot.durationSeconds,
      timingBand: slot.timingBand,
      extendedHold: slot.extendedHold,
      holdReason: slot.holdReason,
      purpose: slot.purpose,
      cutReason: null,
      cutScore: null,
      continuityBlockId: null,
      densityClass: null,
      settingHint: null
    };
  });

  return {
    segments,
    visualSlots: globalSlots,
    densityPlan: {
      planner: "uniform-partition-legacy",
      budget: { min: cadence.minSlots, max: cadence.maxSlots, actual: globalSlots.length },
      cadenceSource: cadence.source
    }
  };
}

export async function publishRenderPlanInput({ jobDir, candidate, currentApproval }) {
  const schemaPath = join(jobDir, "schemas/yadam/render-plan-input.schema.json");
  await validateSchema(schemaPath, candidate);

  const outputPath = join(jobDir, "render-plan-input.json");
  const out = await writeCanonicalJson(outputPath, candidate);

  // Register
  await registerArtifact(jobDir, {
    artifactId: "yadam-render-plan-input",
    logicalRole: "yadam.render_plan_input",
    path: "render-plan-input.json",
    sha256: out.sha256,
    schemaVersion: "1.0.0",
    producerStage: "timeline-generation",
    gateStatus: "pass",
    dependencyHashes: {
      "yadam.approval.2": currentApproval.approvedArtifactSetHash || "0000000000000000000000000000000000000000000000000000000000000002"
    }
  });

  return {
    path: "render-plan-input.json",
    sha256: out.sha256
  };
}
