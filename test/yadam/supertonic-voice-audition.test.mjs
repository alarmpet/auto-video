import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, rm, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  VOICE_WHITELIST,
  getVoiceCatalog,
  selectVoiceNarrator,
  resolveSamplePath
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
