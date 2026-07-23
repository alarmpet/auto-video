import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveBookSource } from "../../scripts/sleep-classics-adapt.mjs";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

test("resolveBookSource auto-fetches missing Gutenberg books on-demand and extracts catalog PD metadata", async () => {
  // Test with gutenberg-103 (Around the World in 80 Days)
  const result = await resolveBookSource("gutenberg-103");
  assert.ok(result);
  assert.ok(result.text.length > 50000);
  assert.ok(result.text.includes("Around the World in Eighty Days"));
  assert.equal(result.evidence.authorDeathYear, 1905);
  assert.equal(result.evidence.firstPublicationYear, 1872);
});
