/**
 * Multi-account routing for Google Flow (batch + cooldown + failover).
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createFlowRequestPacer, defaultPacerStatePath } from "./request-pacer.mjs";

/**
 * @param {object} hostConfig
 */
export function resolveAccountRouterConfig(hostConfig = {}) {
  const cfg = hostConfig.googleFlow || {};
  let slots = Array.isArray(cfg.slots) ? cfg.slots.map(normalizeSlot).filter(Boolean) : [];

  // Only auto-discover profile dirs when no slots configured
  if (slots.length === 0 && cfg.profilesRoot && existsSync(cfg.profilesRoot)) {
    try {
      const dirs = readdirSync(cfg.profilesRoot, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.name.startsWith(".") && d.name !== "pacing")
        .map(d => d.name);
      if (dirs.length >= 1) {
        slots = dirs.map((id, i) => ({ id, priority: 100 - i, enabled: true }));
      }
    } catch {
      /* ignore */
    }
  }

  if (slots.length === 0) {
    slots = [{ id: cfg.defaultProfile || "flow-profile", priority: 100, enabled: true }];
  }

  const enabled =
    cfg.accountRoutingEnabled !== false && process.env.YADAM_FLOW_DISABLE_ROUTER !== "1";

  return {
    enabled: enabled && slots.filter(s => s.enabled).length >= 2,
    batchSize: Number(cfg.accountBatchSize) || 30,
    slots: slots.filter(s => s.enabled !== false),
    profilesRoot: cfg.profilesRoot,
    minSubmitGapMs: cfg.minSubmitGapMs ?? 60_000,
    failureCooldownMs: cfg.failureCooldownMs ?? 30 * 60_000
  };
}

function normalizeSlot(s) {
  if (!s) return null;
  if (typeof s === "string") return { id: s, priority: 50, enabled: true };
  if (!s.id) return null;
  return {
    id: String(s.id),
    priority: Number(s.priority) || 50,
    enabled: s.enabled !== false,
    label: s.label || s.id
  };
}

export function preferredSlotIndex(sceneOrder, batchSize, slotCount) {
  const order = Math.max(1, Number(sceneOrder) || 1);
  const batch = Math.max(1, Number(batchSize) || 30);
  const n = Math.max(1, slotCount);
  return Math.floor((order - 1) / batch) % n;
}

function isSlotInCooldown(profilesRoot, slotId, nowMs) {
  try {
    const st = JSON.parse(
      readFileSync(defaultPacerStatePath(profilesRoot || ".", slotId), "utf8")
    );
    return nowMs < (st.nextAllowedAtMs || 0) && st.source === "rate-limit-detected";
  } catch {
    return false;
  }
}

function circularDistance(i, preferred, n) {
  if (i < 0) return 999;
  return Math.min(Math.abs(i - preferred), n - Math.abs(i - preferred));
}

/**
 * @returns {{ slot: object, profileDir: string, flowPacer: object, reason: string, config: object }}
 */
export function resolveSceneContext({
  hostConfig,
  sceneOrder = 1,
  excludedSlotIds = [],
  now = () => Date.now()
}) {
  const cfg = resolveAccountRouterConfig(hostConfig);
  const slots = cfg.slots;
  const excluded = new Set(excludedSlotIds);
  const preferred = preferredSlotIndex(sceneOrder, cfg.batchSize, slots.length);
  const t = now();

  if (!cfg.enabled) {
    return materialize(slots[0], cfg, "single-slot", now);
  }

  let candidates = slots.filter(s => !excluded.has(s.id));
  candidates = candidates.filter(s => !isSlotInCooldown(cfg.profilesRoot, s.id, t));

  if (candidates.length === 0) {
    return materialize(slots[preferred] || slots[0], cfg, "fallback-all-busy", now);
  }

  candidates.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const ia = slots.findIndex(s => s.id === a.id);
    const ib = slots.findIndex(s => s.id === b.id);
    return circularDistance(ia, preferred, slots.length) - circularDistance(ib, preferred, slots.length);
  });

  const prefSlot = slots[preferred];
  const chosen =
    (prefSlot && candidates.find(c => c.id === prefSlot.id)) || candidates[0];

  return materialize(
    chosen,
    cfg,
    prefSlot && chosen.id === prefSlot.id ? "preferred" : "reroute",
    now
  );
}

function materialize(slot, cfg, reason, now) {
  const profileDir = join(cfg.profilesRoot || ".", slot.id);
  const flowPacer = createFlowRequestPacer({
    statePath: defaultPacerStatePath(cfg.profilesRoot || ".", slot.id),
    minSubmitGapMs: cfg.minSubmitGapMs,
    failureCooldownMs: cfg.failureCooldownMs,
    now
  });
  return { slot, profileDir, flowPacer, reason, config: cfg };
}

export const FAILOVER_CODES = new Set([
  "FLOW_LOGIN_REQUIRED",
  "FLOW_GENERATION_CANCELLED",
  "FLOW_GENERATION_FAILED",
  "FLOW_GENERATION_STALLED",
  "FLOW_PROMPT_INSERT_VERIFY_FAILED",
  "FLOW_SUBMIT_DID_NOT_START",
  "FLOW_IMAGE_SUBMIT_DID_NOT_START",
  "FLOW_RATE_LIMITED",
  "FLOW_QUOTA_EXCEEDED",
  "FLOW_BRIDGE_EXIT",
  "FLOW_BRIDGE_TIMEOUT",
  "FLOW_ELEMENT_TIMEOUT",
  "google_flow_not_configured"
]);

export async function generateWithFailover({
  hostConfig,
  sceneOrder,
  generateFn,
  maxAttempts
}) {
  const cfg = resolveAccountRouterConfig(hostConfig);
  const failed = new Set();
  const attempts = [];
  const limit = maxAttempts || Math.max(1, cfg.slots.length);

  for (let i = 0; i < limit; i++) {
    const ctx = resolveSceneContext({
      hostConfig,
      sceneOrder,
      excludedSlotIds: [...failed]
    });
    attempts.push({ slotId: ctx.slot.id, reason: ctx.reason });
    try {
      await ctx.flowPacer.beforeSubmit({ sceneOrder });
      const result = await generateFn({
        profileDir: ctx.profileDir,
        flowAccountSlotId: ctx.slot.id,
        flowPacer: ctx.flowPacer
      });
      await ctx.flowPacer.recordSubmit({ sceneOrder });
      return { ...result, attemptedSlots: attempts, flowAccountSlotId: ctx.slot.id };
    } catch (err) {
      const code = err.failureCode || err.code;
      failed.add(ctx.slot.id);
      if (
        code === "FLOW_RATE_LIMITED" ||
        code === "FLOW_QUOTA_EXCEEDED"
      ) {
        await ctx.flowPacer.recordFlowRateLimit({ sceneOrder, code }).catch(() => {});
      }
      if (!FAILOVER_CODES.has(code) || !cfg.enabled || failed.size >= cfg.slots.length) {
        err.attemptedSlots = attempts;
        throw err;
      }
    }
  }
  throw Object.assign(new Error("all flow account slots failed"), {
    code: "FLOW_ALL_SLOTS_FAILED",
    failureCode: "FLOW_GENERATION_FAILED",
    attemptedSlots: attempts
  });
}
