import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, rm, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  VOICE_WHITELIST,
  getVoiceCatalog,
  selectVoiceNarrator,
  resolveSamplePath,
  ENGINE_VOICES,
  isEngineSupportedVoice
} from "../../scripts/lib/yadam/voice-samples.mjs";

test("VOICE_WHITELIST contains 14 voices (7 Male, 7 Female)", () => {
  assert.equal(VOICE_WHITELIST.length, 14);
  assert.deepEqual(VOICE_WHITELIST, ["M1", "M2", "M3", "M4", "M5", "M6", "M7", "F1", "F2", "F3", "F4", "F5", "F6", "F7"]);
});

test("getVoiceCatalog returns 14 voice items with valid structure", async () => {
  const ws = await mkdtemp(join(tmpdir(), "voice-cat-"));
  try {
    const res = getVoiceCatalog({ workspaceRoot: ws });
    assert.equal(res.ok, true);
    assert.equal(res.voices.length, 14);
    assert.equal(res.selectedVoice, "M1");

    const m1 = res.voices.find(v => v.voiceId === "M1");
    assert.ok(m1);
    assert.equal(m1.gender, "male");
    assert.ok(m1.titleKo);
    assert.ok(m1.description);

    const f1 = res.voices.find(v => v.voiceId === "F1");
    assert.ok(f1);
    assert.equal(f1.gender, "female");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("selectVoiceNarrator updates host.local.json without touching profile", async () => {
  const ws = await mkdtemp(join(tmpdir(), "voice-sel-"));
  try {
    await mkdir(join(ws, "config"), { recursive: true });
    await writeFile(
      join(ws, "config", "host.local.json"),
      JSON.stringify({ sleepClassics: { tts: { voice: "M1" } } }),
      "utf8"
    );

    const r = selectVoiceNarrator({ workspaceRoot: ws, voiceId: "F3", scope: "global" });
    assert.equal(r.ok, true);
    assert.equal(r.selectedVoice, "F3");

    const hostCfg = JSON.parse(await readFile(join(ws, "config", "host.local.json"), "utf8"));
    assert.equal(hostCfg.sleepClassics.tts.voice, "F3");

    const cat = getVoiceCatalog({ workspaceRoot: ws });
    assert.equal(cat.selectedVoice, "F3");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("resolveSamplePath enforces voiceId whitelist and returns valid sandbox path", () => {
  const samplePath = resolveSamplePath({ workspaceRoot: "/test/root", voiceId: "F2" });
  assert.match(samplePath, /F2(\.wav|_s0\.9_ts8\.wav)/);

  assert.throws(
    () => resolveSamplePath({ workspaceRoot: "/test/root", voiceId: "INVALID_VOICE" }),
    /Invalid voiceId/
  );
});

// ---- engine support honesty (M3) ----
// The console auditions 14 voices plus any recorded "my voice", but the Supertonic engine
// answers /api/voices with exactly M1-M5 and F1-F5, and rejects anything else outright:
//   {"error":"Unsupported voice 'M6'. Use one of: F1..F5, M1..M5"}
// Synthesis quietly rewrote M6/M7/F6/F7 and custom ids to M4/F4, so picking the "🌙 초저음
// 속삭임" voice and hearing its sample produced an audiobook in a completely different one.

test("ENGINE_VOICES lists exactly the ten presets the engine can synthesize", () => {
  assert.deepEqual([...ENGINE_VOICES].sort(), ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]);
  assert.equal(isEngineSupportedVoice("M4"), true);
  assert.equal(isEngineSupportedVoice("M6"), false);
  assert.equal(isEngineSupportedVoice("F7"), false);
  assert.equal(isEngineSupportedVoice("CUSTOM_USER_1"), false);
});

test("getVoiceCatalog marks unsupported voices and names what would actually be heard", async () => {
  const ws = await mkdtemp(join(tmpdir(), "voice-support-"));
  try {
    const { voices } = getVoiceCatalog({ workspaceRoot: ws });

    const m4 = voices.find(v => v.voiceId === "M4");
    assert.equal(m4.engineSupported, true);
    assert.equal(m4.fallbackVoiceId, null);

    const m6 = voices.find(v => v.voiceId === "M6");
    assert.equal(m6.engineSupported, false);
    assert.equal(m6.fallbackVoiceId, "M4", "male stand-ins collapse to M4");
    assert.ok(m6.unsupportedReason, "the UI needs something to show the operator");

    const f7 = voices.find(v => v.voiceId === "F7");
    assert.equal(f7.engineSupported, false);
    assert.equal(f7.fallbackVoiceId, "F4");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("selectVoiceNarrator refuses a voice the engine cannot synthesize", async () => {
  const ws = await mkdtemp(join(tmpdir(), "voice-refuse-"));
  try {
    await mkdir(join(ws, "config"), { recursive: true });
    await writeFile(join(ws, "config", "host.local.json"), JSON.stringify({ sleepClassics: { tts: { voice: "M1" } } }), "utf8");

    const r = selectVoiceNarrator({ workspaceRoot: ws, voiceId: "M6", scope: "global" });
    assert.equal(r.ok, false);
    assert.match(r.error, /M4/, "the error must say what would have been heard instead");

    // The refusal must not have written the unusable voice to disk.
    const cfg = JSON.parse(await readFile(join(ws, "config", "host.local.json"), "utf8"));
    assert.equal(cfg.sleepClassics.tts.voice, "M1");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});
