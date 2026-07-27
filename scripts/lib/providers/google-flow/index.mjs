/**
 * createGoogleFlowImageProvider — ImageProvider contract for YADAM.
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createFlowRequestPacer, defaultPacerStatePath } from "./request-pacer.mjs";
import { claimBrowserProfile } from "./profile-lock.mjs";
import { prepareFlowPrompt } from "./prompt-safety.mjs";
import {
  generateWithPlaywrightExperimental,
  loadImageBytesFromBridgeResult,
  persistGeneratedImage,
  runFlowBridgeCommand
} from "./media.mjs";

/**
 * @param {object} hostConfig
 * @param {object} [options]
 */
export function createGoogleFlowImageProvider(hostConfig = {}, options = {}) {
  const cfg = hostConfig.googleFlow || {};
  const chromePath = options.chromePath || cfg.chromePath;
  const profilesRoot = options.profilesRoot || cfg.profilesRoot;
  const defaultProfile = options.defaultProfile || cfg.defaultProfile || "flow-profile";
  const minSubmitGapMs = cfg.minSubmitGapMs ?? 60_000;
  const failureCooldownMs = cfg.failureCooldownMs ?? 30 * 60_000;
  const now = options.now || (() => Date.now());
  const generateImpl = options.generateImpl || null;
  const bridgeCmd =
    options.bridgeCmd ||
    process.env.YADAM_FLOW_BRIDGE_CMD ||
    cfg.bridgeCmd ||
    null;
  const liveFlow = process.env.YADAM_LIVE_FLOW === "1" || options.liveFlow === true;

  function profileDirFor(slotId) {
    const id = slotId || defaultProfile;
    return join(profilesRoot || ".", id);
  }

  return {
    name: "google-flow",

    async preflight() {
      const details = {
        chromePath: chromePath || null,
        profilesRoot: profilesRoot || null,
        bridgeCmd: Boolean(bridgeCmd),
        liveFlow,
        generateImpl: Boolean(generateImpl)
      };
      if (!profilesRoot && !bridgeCmd && !generateImpl) {
        return { ready: false, details: { ...details, error: "googleFlow.profilesRoot missing" } };
      }
      if (!chromePath && !bridgeCmd && !generateImpl) {
        return {
          ready: false,
          details: { ...details, error: "need chromePath or YADAM_FLOW_BRIDGE_CMD or generateImpl" }
        };
      }
      if (chromePath && !existsSync(chromePath) && !bridgeCmd && !generateImpl) {
        return { ready: false, details: { ...details, error: `chrome not found: ${chromePath}` } };
      }
      return { ready: true, details };
    },

    async generateAsset(input) {
      const {
        jobDir,
        assetId,
        prompt,
        negativePrompt = null,
        referenceImages = [],
        flowCharacters = [],
        aspectRatio = cfg.aspectRatio || "16:9",
        idempotencyKey,
        signal,
        onProgress,
        flowAccountSlotId,
        promptTier = "policy"
      } = input;
      const refs = Array.isArray(referenceImages)
        ? referenceImages.filter(r => r && r.path).map(r => ({
            role: r.role || "character-identity",
            path: String(r.path).replaceAll("\\", "/"),
            charId: r.charId || null
          }))
        : [];
      const chars = Array.isArray(flowCharacters)
        ? flowCharacters.map(c => String(c).replace(/^@/, "")).filter(Boolean)
        : [];

      if (signal?.aborted) {
        throw Object.assign(new Error("cancelled"), { code: "cancelled" });
      }
      if (!jobDir || !assetId || !idempotencyKey) {
        throw Object.assign(new Error("jobDir, assetId, idempotencyKey required"), {
          code: "flow_input_invalid"
        });
      }

      const prepared = prepareFlowPrompt(prompt, { tier: promptTier });
      const slotId = flowAccountSlotId || defaultProfile;
      const profileDir = profileDirFor(slotId);
      const pacingRoot = profilesRoot || join(jobDir, "diagnostics", "flow-pacing");
      const pacer = createFlowRequestPacer({
        statePath: defaultPacerStatePath(pacingRoot, slotId),
        minSubmitGapMs,
        failureCooldownMs,
        now
      });

      let lock = null;
      try {
        if (profilesRoot && !generateImpl && !bridgeCmd) {
          lock = await claimBrowserProfile({
            profileDir,
            ownerJobId: input.jobId || assetId,
            ownerStage: "google-flow-generate",
            now
          });
        }

        await pacer.beforeSubmit({ assetId, sceneOrder: input.sceneOrder });

        let bytes;
        let backend = "unknown";

        if (generateImpl) {
          backend = "generateImpl";
          onProgress?.({ message: "generateImpl" });
          const out = await generateImpl({
            ...input,
            prompt: prepared.prompt,
            negativePrompt,
            referenceImages: refs,
            flowCharacters: chars,
            promptTier: prepared.tier,
            profileDir,
            chromePath
          });
          if (Buffer.isBuffer(out)) bytes = out;
          else if (out?.bytes) bytes = out.bytes;
          else if (out?.bytesBase64) bytes = Buffer.from(out.bytesBase64, "base64");
          else if (out?.path) bytes = await loadImageBytesFromBridgeResult(out, jobDir);
          else {
            throw Object.assign(new Error("generateImpl returned no image"), {
              code: "FLOW_GENERATE_IMPL_EMPTY",
              failureCode: "FLOW_GENERATION_FAILED"
            });
          }
        } else if (bridgeCmd) {
          backend = "bridge";
          onProgress?.({ message: "YADAM_FLOW_BRIDGE_CMD" });
          const result = await runFlowBridgeCommand({
            command: bridgeCmd,
            payload: {
              prompt: prepared.prompt,
              negativePrompt,
              referenceImages: refs,
              flowCharacters: chars,
              promptTier: prepared.tier,
              assetId,
              jobDir,
              aspectRatio,
              profileDir,
              chromePath,
              idempotencyKey
            },
            timeoutMs: options.timeoutMs || cfg.timeoutMs || 600_000
          });
          bytes = await loadImageBytesFromBridgeResult(result, jobDir);
        } else if (liveFlow || process.env.YADAM_FLOW_BRIDGE_MODE === "live") {
          // Direct live path (also used when bridgeCmd points at live bridge)
          backend = "playwright-live";
          const live = await generateWithPlaywrightExperimental({
            prompt: prepared.prompt,
            negativePrompt,
            referenceImages: refs,
            flowCharacters: chars,
            chromePath,
            profileDir,
            aspectRatio,
            timeoutMs: options.timeoutMs || cfg.timeoutMs || 420_000,
            onProgress,
            diagDir: join(jobDir, "diagnostics", "flow-live")
          });
          if (live?.bytes) bytes = live.bytes;
          else {
            throw Object.assign(new Error("live flow returned no bytes"), {
              code: "FLOW_LIVE_EMPTY",
              failureCode: "FLOW_GENERATION_FAILED"
            });
          }
        } else {
          throw Object.assign(
            new Error(
              "Google Flow backend not configured. Set YADAM_FLOW_BRIDGE_CMD, inject generateImpl, or YADAM_LIVE_FLOW=1 after porting UI automation."
            ),
            {
              code: "google_flow_not_configured",
              failureCode: "FLOW_GENERATION_FAILED",
              actionRequired: true
            }
          );
        }

        await pacer.recordSubmit({ assetId });

        const evidence = {
          schemaVersion: "1.0.0",
          provider: "google-flow",
          backend,
          assetId,
          idempotencyKey,
          promptTier: prepared.tier,
          promptHash: createHash("sha256").update(prepared.prompt).digest("hex"),
          flowAccountSlotId: slotId,
          aspectRatio,
          referenceImageCount: refs.length,
          flowCharacters: chars,
          hasNegativePrompt: Boolean(negativePrompt),
          generatedAt: new Date(now()).toISOString()
        };

        const saved = await persistGeneratedImage({
          jobDir,
          assetId,
          bytes,
          evidence
        });

        return {
          outputPath: saved.outputPath,
          outputHash: saved.outputHash,
          mediaKind: "image",
          provider: "google-flow",
          width: input.width || 1024,
          height: input.height || 576,
          evidencePath: saved.evidencePath,
          evidenceHash: saved.evidenceHash,
          promptSafetyTier: prepared.tier,
          flowAccountSlotId: slotId,
          bytes: saved.bytes
        };
      } catch (err) {
        // Only a rate limit that came from Flow deserves the long failure cooldown.
        // `localPacing` marks our own minSubmitGapMs throttle, which frees up on its own.
        if ((err.failureCode === "FLOW_RATE_LIMITED" || err.code === "FLOW_RATE_LIMITED") && !err.localPacing) {
          await pacer.recordFlowRateLimit({ assetId, error: err.message }).catch(() => {});
        }
        throw err;
      } finally {
        if (lock) await lock.release();
      }
    }
  };
}
