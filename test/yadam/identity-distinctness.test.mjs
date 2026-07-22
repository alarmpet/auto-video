import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assessIdentityDistinctness } from "../../scripts/lib/yadam/images/identity-distinctness.mjs";

test("assessIdentityDistinctness flags needsRegen when critic detects samePerson between same-gender characters", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "test-distinctness-"));
  try {
    const jobDir = join(tmpDir, "job-distinct");
    const char1Dir = join(jobDir, "assets/character-references/chars/char1");
    const char2Dir = join(jobDir, "assets/character-references/chars/char2");
    mkdirSync(char1Dir, { recursive: true });
    mkdirSync(char2Dir, { recursive: true });
    writeFileSync(join(char1Dir, "identity.png"), "fake png 1");
    writeFileSync(join(char2Dir, "identity.png"), "fake png 2");

    const batch = {
      characters: [
        { charId: "char1", gender: "male", wardrobeColorFamily: "deep navy blue" },
        { charId: "char2", gender: "male", wardrobeColorFamily: "earthy brown" }
      ]
    };

    const mockCritic = {
      compareIdentities: async ({ charA, charB }) => {
        return {
          ok: true,
          samePerson: true,
          sharedTraits: ["identical face shape and eyes"]
        };
      }
    };

    const report = await assessIdentityDistinctness({ jobDir, batch, critic: mockCritic });

    assert.equal(report.status, "needs_review");
    assert.equal(report.flaggedPairs.length, 1);
    assert.equal(report.charactersToRegen.includes("char1"), true);
    assert.equal(report.charactersToRegen.includes("char2"), true);

  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("assessIdentityDistinctness passes when no pairwise samePerson detected", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "test-distinctness-pass-"));
  try {
    const jobDir = join(tmpDir, "job-distinct-pass");
    const char1Dir = join(jobDir, "assets/character-references/chars/char1");
    const char2Dir = join(jobDir, "assets/character-references/chars/char2");
    mkdirSync(char1Dir, { recursive: true });
    mkdirSync(char2Dir, { recursive: true });
    writeFileSync(join(char1Dir, "identity.png"), "fake png 1");
    writeFileSync(join(char2Dir, "identity.png"), "fake png 2");

    const batch = {
      characters: [
        { charId: "char1", gender: "male", wardrobeColorFamily: "deep navy blue" },
        { charId: "char2", gender: "male", wardrobeColorFamily: "earthy brown" }
      ]
    };

    const mockCritic = {
      compareIdentities: async () => ({ ok: true, samePerson: false, sharedTraits: [] })
    };

    const report = await assessIdentityDistinctness({ jobDir, batch, critic: mockCritic });
    assert.equal(report.status, "pass");
    assert.equal(report.flaggedPairs.length, 0);

  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
