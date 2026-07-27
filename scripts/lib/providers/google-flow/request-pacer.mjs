/**
 * Per-account submit pacer (Hermes flow-request-pacer pattern).
 * State file under profilesRoot or job diagnostics.
 */

import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";

export function createFlowRequestPacer({
  statePath,
  minSubmitGapMs = 60_000,
  failureCooldownMs = 30 * 60_000,
  now = () => Date.now()
}) {
  if (!statePath) {
    throw Object.assign(new Error("flow pacer statePath required"), { code: "flow_pacer_state_missing" });
  }

  async function readState() {
    try {
      return JSON.parse(await readFile(statePath, "utf8"));
    } catch {
      return {
        lastSubmitAtMs: 0,
        nextAllowedAtMs: 0,
        failureCount: 0,
        source: "init",
        updatedAt: new Date(now()).toISOString()
      };
    }
  }

  async function writeState(state) {
    await mkdir(dirname(statePath), { recursive: true });
    const tmp = `${statePath}.${process.pid}.tmp`;
    const body = JSON.stringify({ ...state, updatedAt: new Date(now()).toISOString() }, null, 2);
    await writeFile(tmp, body, "utf8");
    await rename(tmp, statePath);
  }

  return {
    async readState() {
      return readState();
    },

    async beforeSubmit(meta = {}) {
      const state = await readState();
      const t = now();
      if (t < (state.nextAllowedAtMs || 0)) {
        const err = Object.assign(
          new Error(
            `FLOW_RATE_LIMITED: next submit after ${new Date(state.nextAllowedAtMs).toISOString()}`
          ),
          {
            code: "FLOW_RATE_LIMITED",
            failureCode: "FLOW_RATE_LIMITED",
            nextAllowedAtMs: state.nextAllowedAtMs,
            // This is OUR OWN submit gap, not Flow refusing the request. Callers must not
            // escalate it into the long failure cooldown — doing so put all six accounts
            // into a 30-minute penalty in seconds and failed 49 of 52 images.
            localPacing: true,
            meta
          }
        );
        throw err;
      }
      // Reserve slot optimistically
      await writeState({
        ...state,
        nextAllowedAtMs: t + minSubmitGapMs,
        source: "pre-submit",
        lastMeta: meta
      });
    },

    async recordSubmit(meta = {}) {
      const t = now();
      const state = await readState();
      await writeState({
        ...state,
        lastSubmitAtMs: t,
        nextAllowedAtMs: t + minSubmitGapMs,
        source: "post-submit",
        lastMeta: meta
      });
    },

    async recordFlowRateLimit(meta = {}) {
      const t = now();
      const state = await readState();
      await writeState({
        ...state,
        failureCount: (state.failureCount || 0) + 1,
        nextAllowedAtMs: t + failureCooldownMs,
        source: "rate-limit-detected",
        lastMeta: meta
      });
    },

    statePath
  };
}

export function defaultPacerStatePath(profilesRoot, slotId = "default") {
  return join(profilesRoot, "pacing", `flow-pacing-${slotId}.json`);
}
