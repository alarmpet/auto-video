import test from "node:test";
import assert from "node:assert/strict";
import { resolve, join } from "node:path";
import { rm, mkdir } from "node:fs/promises";
import { writeCanonicalJson } from "../../scripts/lib/pipeline/atomic-store.mjs";
import { runPreflightSuite } from "../../scripts/lib/pipeline/preflight-suite.mjs";

test("preflight-suite behaves correctly with mocked hostConfig", async () => {
  const tempWorkspace = resolve(`test/yadam/tmp/preflight-ws-${Date.now()}`);
  await rm(tempWorkspace, { recursive: true, force: true });
  await mkdir(tempWorkspace, { recursive: true });

  try {
    // Seed mock config/host.local.json — default google-flow, comfy off
    const hostConfig = {
      schemaVersion: "1.0.0",
      workspaceRoot: tempWorkspace,
      exportsRoot: join(tempWorkspace, "exports"),
      image: { provider: "google-flow", comfyuiEnabled: false },
      googleFlow: {
        chromePath: join(tempWorkspace, "missing-chrome.exe"),
        profilesRoot: join(tempWorkspace, "exports", "browser-profiles")
      },
      delivery: { mode: "ffmpeg-legacy" },
      codex: { executable: "mock-codex.exe" },
      ffmpeg: { executable: "mock-ffmpeg.exe", ffprobeExecutable: "mock-ffprobe.exe" },
      supertonic: { baseUrl: "http://127.0.0.1:9999" },
      comfyui: { baseUrl: "http://127.0.0.1:9998" },
      ollama: { baseUrl: "http://127.0.0.1:9997" }
    };
    await writeCanonicalJson(join(tempWorkspace, "config/host.local.json"), hostConfig);
    
    // Seed yadam profile
    await mkdir(join(tempWorkspace, "config/profiles"), { recursive: true });
    const profile = { schemaVersion: "1.0.0", profileId: "yadam" };
    await writeCanonicalJson(join(tempWorkspace, "config/profiles/yadam.json"), profile);

    // Run preflight suite (should fail because executables don't exist and servers are offline)
    const result = await runPreflightSuite({ workspaceRoot: tempWorkspace, profileId: "yadam" });
    
    assert.equal(result.ok, false);
    assert.ok(result.results.length >= 5);
    assert.equal(result.results.find(r => r.name === "ffmpeg").ok, false);
    const comfy = result.results.find(r => r.name === "comfyui");
    assert.equal(comfy.skipped, true);
    assert.equal(comfy.ok, true);
    const flow = result.results.find(r => r.name === "googleFlow");
    assert.equal(flow.ok, false);

  } finally {
    await rm(tempWorkspace, { recursive: true, force: true });
  }
});

test("preflight skips googleFlow when provider is mock", async () => {
  const tempWorkspace = resolve(`test/yadam/tmp/preflight-mock-${Date.now()}`);
  await rm(tempWorkspace, { recursive: true, force: true });
  await mkdir(tempWorkspace, { recursive: true });
  try {
    await writeCanonicalJson(join(tempWorkspace, "config/host.local.json"), {
      schemaVersion: "1.0.0",
      image: { provider: "mock", comfyuiEnabled: false, ollamaVisionEnabled: false },
      delivery: { mode: "ffmpeg-legacy" },
      codex: { executable: "mock-codex.exe" },
      ffmpeg: { executable: "mock-ffmpeg.exe", ffprobeExecutable: "mock-ffprobe.exe" },
      supertonic: { baseUrl: "http://127.0.0.1:9999" },
      comfyui: { baseUrl: "http://127.0.0.1:9998" },
      ollama: { baseUrl: "http://127.0.0.1:9997" }
    });
    await mkdir(join(tempWorkspace, "config/profiles"), { recursive: true });
    await writeCanonicalJson(join(tempWorkspace, "config/profiles/yadam.json"), {
      schemaVersion: "1.0.0",
      profileId: "yadam"
    });
    const result = await runPreflightSuite({ workspaceRoot: tempWorkspace, profileId: "yadam" });
    assert.equal(result.imageProvider, "mock");
    assert.equal(result.results.find(r => r.name === "comfyui").skipped, true);
    assert.equal(result.results.find(r => r.name === "googleFlow").skipped, true);
    assert.equal(result.results.find(r => r.name === "ollama").skipped, true);
  } finally {
    await rm(tempWorkspace, { recursive: true, force: true });
  }
});
