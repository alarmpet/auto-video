import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { loadHostConfig, loadProfile } from "./profile-registry.mjs";
import { preflightCodex } from "../providers/codex-cli.mjs";
import { isOllamaTextEnabled, loadOllamaModelLock, normalizeOllamaLoopbackOrigin } from "../yadam/images/model-lock.mjs";
import {
  isComfyUiEnabled,
  isOllamaVisionEnabled,
  resolveDeliveryMode,
  resolveImageProviderName
} from "../capcut/delivery-mode.mjs";

export async function runPreflightSuite({ workspaceRoot = process.cwd(), profileId = "yadam" }) {
  const hostConfig = await loadHostConfig(workspaceRoot);
  const profile = await loadProfile(profileId, workspaceRoot);

  const results = [];
  let overallOk = true;

  const push = (entry) => {
    results.push(entry);
    if (!entry.ok && !entry.skipped) overallOk = false;
  };

  // 1. FFmpeg (always — probe / derived-video / legacy)
  try {
    if (!hostConfig.ffmpeg?.executable || !hostConfig.ffmpeg?.ffprobeExecutable) {
      throw new Error("FFmpeg or ffprobe executable path is missing in host config");
    }
    execFileSync(hostConfig.ffmpeg.executable, ["-version"]);
    execFileSync(hostConfig.ffmpeg.ffprobeExecutable, ["-version"]);
    push({ name: "ffmpeg", ok: true });
  } catch (err) {
    push({ name: "ffmpeg", ok: false, error: err.message });
  }

  // 2. Codex
  try {
    if (!hostConfig.codex?.executable) {
      throw new Error("Codex executable path is missing in host config");
    }
    const res = await preflightCodex(hostConfig.codex.executable, { profile, workspaceRoot });
    push({ name: "codex", ok: res.loggedIn });
  } catch (err) {
    push({ name: "codex", ok: false, error: err.message });
  }

  // 3. Supertonic
  try {
    if (!hostConfig.supertonic?.baseUrl) {
      throw new Error("Supertonic baseUrl is missing in host config");
    }
    const res = await fetch(hostConfig.supertonic.baseUrl, { signal: AbortSignal.timeout(2000) });
    push({ name: "supertonic", ok: res.status < 500, status: res.status });
  } catch (err) {
    push({ name: "supertonic", ok: false, error: err.message });
  }

  // 4. ComfyUI — conditional
  const imageProvider = (() => {
    try {
      return resolveImageProviderName(hostConfig);
    } catch {
      return "google-flow";
    }
  })();
  const comfyEnabled = isComfyUiEnabled(hostConfig);

  if (!comfyEnabled && imageProvider !== "comfyui") {
    push({
      name: "comfyui",
      ok: true,
      skipped: true,
      reason: "comfyui disabled (image.provider is not comfyui / comfyuiEnabled=false)"
    });
  } else {
    try {
      if (!hostConfig.comfyui?.baseUrl) {
        throw new Error("ComfyUI baseUrl is missing in host config");
      }
      const res = await fetch(hostConfig.comfyui.baseUrl, { signal: AbortSignal.timeout(2000) });
      push({ name: "comfyui", ok: res.ok || res.status < 500, status: res.status });
    } catch (err) {
      push({ name: "comfyui", ok: false, error: err.message });
    }
  }

  // 5. Ollama — only when vision critic enabled
  if (!isOllamaVisionEnabled(hostConfig)) {
    push({
      name: "ollama",
      ok: true,
      skipped: true,
      reason: "ollama vision disabled"
    });
  } else {
    try {
      if (!hostConfig.ollama?.baseUrl) {
        throw new Error("Ollama baseUrl is missing in host config");
      }
      const ollamaUrl = normalizeOllamaLoopbackOrigin(hostConfig.ollama.baseUrl);
      const res = await fetch(ollamaUrl, { signal: AbortSignal.timeout(2000) });
      push({ name: "ollama", ok: res.ok || res.status < 500, status: res.status });
    } catch (err) {
      push({ name: "ollama", ok: false, error: err.message });
    }
  }

  // 5b. Ollama local text engine — only when the host kill switch is on
  if (!isOllamaTextEnabled(hostConfig)) {
    push({
      name: "ollama-text",
      ok: true,
      skipped: true,
      reason: "ollama text disabled"
    });
  } else {
    try {
      if (!hostConfig.ollama?.baseUrl) {
        throw new Error("Ollama baseUrl is missing in host config");
      }
      const ollamaUrl = normalizeOllamaLoopbackOrigin(hostConfig.ollama.baseUrl);
      await loadOllamaModelLock(workspaceRoot);
      const res = await fetch(ollamaUrl, { signal: AbortSignal.timeout(2000) });
      push({ name: "ollama-text", ok: res.ok || res.status < 500, status: res.status });
    } catch (err) {
      push({ name: "ollama-text", ok: false, error: err.message });
    }
  }

  // 6. Google Flow paths when provider is google-flow
  if (imageProvider === "google-flow") {
    try {
      const chromePath = hostConfig.googleFlow?.chromePath;
      const profilesRoot = hostConfig.googleFlow?.profilesRoot;
      if (!chromePath) throw new Error("googleFlow.chromePath is missing");
      if (!profilesRoot) throw new Error("googleFlow.profilesRoot is missing");
      if (!existsSync(chromePath)) throw new Error(`chrome not found: ${chromePath}`);
      // profilesRoot may not exist yet — parent should be creatable; require string only for now
      const resolvedProfiles = resolve(profilesRoot);
      push({
        name: "googleFlow",
        ok: true,
        details: { chromePath, profilesRoot: resolvedProfiles }
      });
    } catch (err) {
      push({ name: "googleFlow", ok: false, error: err.message });
    }
  } else {
    push({
      name: "googleFlow",
      ok: true,
      skipped: true,
      reason: `image.provider=${imageProvider}`
    });
  }

  // 7. CapCut runtime light check when delivery is capcut-editable
  let deliveryMode;
  try {
    deliveryMode = resolveDeliveryMode(hostConfig);
  } catch (err) {
    push({ name: "deliveryMode", ok: false, error: err.message });
    deliveryMode = null;
  }

  if (deliveryMode === "capcut-editable") {
    try {
      const venvPy = hostConfig.delivery?.capcut?.pythonVenv;
      const pin = hostConfig.delivery?.capcut?.pycapcutPin || "0.0.3";
      if (!venvPy) {
        push({
          name: "capcut",
          ok: true,
          skipped: true,
          reason: "delivery.capcut.pythonVenv not set yet (setup-capcut-runtime pending)"
        });
      } else if (!existsSync(venvPy)) {
        push({
          name: "capcut",
          ok: false,
          error: `python venv not found: ${venvPy}`
        });
      } else {
        // Import probe only — do not call detectCapCutTools (npx 40s)
        const out = execFileSync(
          venvPy,
          ["-c", `import pycapcut; print(getattr(pycapcut, "__version__", "ok"))`],
          { encoding: "utf8", timeout: 15000 }
        );
        push({
          name: "capcut",
          ok: true,
          details: { pycapcut: out.trim(), pin }
        });
      }
    } catch (err) {
      push({ name: "capcut", ok: false, error: err.message });
    }
  } else {
    push({
      name: "capcut",
      ok: true,
      skipped: true,
      reason: `delivery.mode=${deliveryMode || "unknown"}`
    });
  }

  return {
    ok: overallOk,
    imageProvider,
    deliveryMode,
    results
  };
}
