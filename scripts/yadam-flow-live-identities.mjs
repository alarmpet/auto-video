#!/usr/bin/env node
/**
 * Generate character identity PNGs via live Flow (in-process session reuse).
 *
 * Plan rev2: prominence order, assessIdentityImage gate, require-all exit,
 * reference-set r00N contract write (no illegal status:ready in-place hack).
 *
 *   $env:YADAM_FLOW_BRIDGE_MODE="live"
 *   node scripts/yadam-flow-live-identities.mjs --job <jobDir>
 *   node scripts/yadam-flow-live-identities.mjs --job <jobDir> --only name-commoner-male-003
 *   node scripts/yadam-flow-live-identities.mjs --job <jobDir> --limit 1
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadHostConfig } from "./lib/pipeline/profile-registry.mjs";
import { writeCanonicalJson, writeCanonicalJsonExclusive } from "./lib/pipeline/atomic-store.mjs";
import { sha256Bytes } from "./lib/pipeline/canonical-json.mjs";
import { assessIdentityDistinctness } from "./lib/yadam/images/identity-distinctness.mjs";
import { resolveAccountRouterConfig } from "./lib/providers/google-flow/account-router.mjs";
import {
  closeFlowLiveSessions,
  generateFlowImageLive
} from "./lib/providers/google-flow/flow-live.mjs";
import {
  assessIdentityImage,
  hashRejectPaths
} from "./lib/yadam/images/slot-image-quality.mjs";
import { prominenceRank } from "./lib/yadam/images/scene-visual-binding.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ZERO64 = "0".repeat(64);

function parseArgs(argv) {
  const out = {
    job: null,
    only: null,
    profile: null,
    limit: 0,
    rotate: true,
    requireAll: true,
    noSkip: false
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--job") out.job = argv[++i];
    else if (argv[i] === "--only") out.only = argv[++i];
    else if (argv[i] === "--profile") {
      out.profile = argv[++i];
      out.rotate = false;
    } else if (argv[i] === "--limit") out.limit = Number(argv[++i]) || 0;
    else if (argv[i] === "--no-rotate") out.rotate = false;
    else if (argv[i] === "--allow-partial") out.requireAll = false;
    else if (argv[i] === "--no-skip") out.noSkip = true;
  }
  return out;
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function sha256FileSync(p) {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

/**
 * Write schema-valid reference-set revision after live identity gen.
 * Uses zero hashes for unused workflow fields (Flow UI path has no Comfy checkpoint).
 */
async function writeFlowIdentityReferenceSet({
  jobDir,
  jobId,
  revision,
  characters,
  resultsByChar
}) {
  const references = [];
  for (const c of characters) {
    const r = resultsByChar.get(c.charId);
    if (!r?.ok || !r.absPath || !existsSync(r.absPath)) continue;
    const buf = readFileSync(r.absPath);
    const primarySha256 = createHash("sha256").update(buf).digest("hex");
    const primaryPath = String(c.identityPath || r.relPath).replaceAll("\\", "/");
    const anchors = c.prompts?.appearanceAnchors || c.appearanceAnchors || [];
    const wardrobe = c.prompts?.wardrobeLocked
      ? [c.prompts.wardrobeLocked]
      : c.wardrobeAnchors || [];
    const promptHash = createHash("sha256")
      .update(String(c.prompts?.positive || c.prompt || ""))
      .digest("hex");
    references.push({
      characterId: c.charId,
      variantId: "identity",
      appearanceAnchors: Array.isArray(anchors) ? anchors.map(String) : [],
      wardrobeAnchors: Array.isArray(wardrobe) ? wardrobe.map(String) : [],
      primaryPath,
      primarySha256,
      width: Number(r.width) || 768,
      height: Number(r.height) || 1024,
      seed: 0,
      checkpointHash: ZERO64,
      workflowHash: ZERO64,
      compiledRequestHash: promptHash,
      derived: []
    });
  }

  if (!references.length) {
    return { ok: false, error: "no_ok_identities_for_set" };
  }

  // Pairwise distinctness check gate
  const distinctReport = await assessIdentityDistinctness({ jobDir, batch: { characters } });
  if (distinctReport.status === "needs_review") {
    console.error(`[flow-live-id] pairwise distinctness QA gate failed: ${distinctReport.flaggedPairs.length} pairs flagged`);
    return { ok: false, error: "identity_distinctness_failed", report: distinctReport };
  }

  const semanticHash = createHash("sha256")
    .update(references.map(x => x.characterId + x.primarySha256).sort().join("|"))
    .digest("hex");

  const setVal = {
    schemaVersion: "1.0.0",
    jobId: jobId || "unknown-job",
    revision,
    createdAt: new Date().toISOString(),
    semanticHash,
    references
  };

  const rStr = String(revision).padStart(3, "0");
  const relativeSetPath = `assets/character-references/reference-set-r${rStr}.json`;
  const setPath = join(jobDir, relativeSetPath);
  mkdirSync(dirname(setPath), { recursive: true });

  let writeRes;
  try {
    writeRes = await writeCanonicalJsonExclusive(setPath, setVal);
  } catch (err) {
    if (err.code === "immutable_target_exists") {
      // bump further
      return writeFlowIdentityReferenceSet({
        jobDir,
        jobId,
        revision: revision + 1,
        characters,
        resultsByChar
      });
    }
    throw err;
  }

  const pointer = {
    schemaVersion: "1.0.0",
    status: "provisional",
    referenceSetPath: relativeSetPath,
    referenceSetHash: writeRes.sha256,
    approvalRevisionPath: null,
    approvalRevisionHash: null
  };
  const pointerPath = join(jobDir, "assets/character-references/current-reference-set.json");
  await writeCanonicalJson(pointerPath, pointer);

  // Operator-friendly mirror (does not replace formal set)
  writeFileSync(
    join(jobDir, "diagnostics/identity-live-manifest.json"),
    JSON.stringify(
      {
        schemaVersion: "1.0.0",
        updatedAt: new Date().toISOString(),
        referenceSetPath: relativeSetPath,
        referenceSetHash: writeRes.sha256,
        pointerStatus: "provisional",
        identities: references.map(x => ({
          characterId: x.characterId,
          primaryPath: x.primaryPath,
          primarySha256: x.primarySha256,
          width: x.width,
          height: x.height
        }))
      },
      null,
      2
    )
  );

  return {
    ok: true,
    relativeSetPath,
    referenceSetHash: writeRes.sha256,
    revision,
    count: references.length
  };
}

const args = parseArgs(process.argv.slice(2));
if (!args.job) {
  console.error(
    "Usage: node scripts/yadam-flow-live-identities.mjs --job <jobDir> [--only charId] [--limit N] [--allow-partial]"
  );
  process.exit(2);
}

const jobDir = resolve(args.job);
const batchPath = join(jobDir, "assets/character-references/identity-prompts-batch.json");
if (!existsSync(batchPath)) {
  console.error("missing identity-prompts-batch.json — run yadam-author-identity-prompts / generate-character-identities first");
  process.exit(1);
}

const host = await loadHostConfig(process.cwd()).catch(() => ({}));
const gf = host.googleFlow || {};
const router = resolveAccountRouterConfig(host);
const profilesRoot = gf.profilesRoot || join(process.cwd(), "exports", "browser-profiles");
const slotIds =
  args.rotate && router.slots?.length
    ? router.slots.map(s => s.id)
    : [args.profile || gf.defaultProfile || "flow-profile"];

const batch = JSON.parse(readFileSync(batchPath, "utf8"));
let list = batch.characters || [];
if (args.only) {
  list = list.filter(c => c.charId === args.only || c.flowCharacterName === args.only);
}
// Prominence order (not phantom focal)
list = [...list].sort(
  (a, b) => prominenceRank(b.prominence) - prominenceRank(a.prominence) || String(a.charId).localeCompare(String(b.charId))
);
if (args.limit > 0) list = list.slice(0, args.limit);

const genTimeoutMs = Number(gf.timeoutMs || process.env.YADAM_FLOW_TIMEOUT_MS || 420_000);
const gapMs = Number(gf.minSubmitGapMs || 45_000);
const authWaitMs = Number(process.env.YADAM_FLOW_AUTH_WAIT_MS || 120_000);

console.error(
  `[live-id] accounts=${slotIds.join(",")} chars=${list.length} requireAll=${args.requireAll} inprocess=true`
);
console.error(
  `[live-id] order=${list.map(c => c.charId).join(" > ")} authWaitMs=${authWaitMs} genTimeoutMs=${genTimeoutMs}`
);

const results = [];
const resultsByChar = new Map();

try {
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const profile = slotIds[i % slotIds.length];
    const profileDir = join(profilesRoot, profile);
    const dest = join(jobDir, c.identityPath);
    const rejectHashes = existsSync(dest) ? hashRejectPaths([dest]) : [];

    if (!args.noSkip && existsSync(dest)) {
      const prior = assessIdentityImage(dest, { rejectHashes: [] });
      // Only skip if already real (not provisional bytes / wrong aspect)
      if (prior.ok) {
        console.error(
          `[live-id] skip ready ${c.charId} (${prior.bytes}b ${prior.width}x${prior.height})`
        );
        const row = {
          charId: c.charId,
          ok: true,
          skipped: true,
          path: c.identityPath,
          absPath: dest,
          relPath: c.identityPath,
          bytes: prior.bytes,
          width: prior.width,
          height: prior.height,
          profile: "skip"
        };
        results.push(row);
        resultsByChar.set(c.charId, row);
        continue;
      }
      console.error(
        `[live-id] re-gen ${c.charId}: existing not ok (${prior.kind} ${prior.reason})`
      );
    }

    const prompt = c.prompts?.positive || c.prompt;
    if (!prompt) {
      results.push({ charId: c.charId, ok: false, error: "empty_prompt", profile });
      console.error(`[live-id] FAIL ${c.charId}: empty prompt`);
      continue;
    }

    console.error(
      `[live-id] === ${c.displayName || c.charId} prominence=${c.prominence || "?"} @ ${profile} ===`
    );

    try {
      const gen = await generateFlowImageLive({
        prompt,
        negativePrompt: c.prompts?.negative || null,
        referenceImages: [],
        flowCharacters: [],
        chromePath: gf.chromePath,
        profileDir,
        aspectRatio: "3:4",
        imageMode: "identity",
        timeoutMs: genTimeoutMs,
        authWaitMs,
        diagDir: join(jobDir, "diagnostics", "flow-live"),
        reuseSession: true,
        keepOpen: true,
        onProgress: e =>
          console.error(
            JSON.stringify({ t: new Date().toISOString(), message: e.message || "progress", charId: c.charId })
          )
      });

      const assess = assessIdentityImage(gen.bytes, { rejectHashes });
      if (!assess.ok) {
        throw Object.assign(
          new Error(
            `identity quality: ${assess.kind} ${assess.reason} (${assess.bytes}b ${assess.width}x${assess.height})`
          ),
          { code: "FLOW_IDENTITY_QUALITY", failureCode: "FLOW_GENERATION_FAILED" }
        );
      }

      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, gen.bytes);

      // bridge diagnostics copy
      const bridgeDir = join(jobDir, "diagnostics", "flow-bridge");
      mkdirSync(bridgeDir, { recursive: true });
      writeFileSync(join(bridgeDir, `identity-${c.charId}.png`), gen.bytes);
      writeFileSync(
        join(bridgeDir, `identity-${c.charId}.meta.json`),
        JSON.stringify(
          {
            schemaVersion: "1.0.0",
            provider: "google-flow-live-identity",
            charId: c.charId,
            bytes: assess.bytes,
            width: assess.width,
            height: assess.height,
            sha256: assess.sha256,
            profileDir,
            evidence: gen.evidence,
            generatedAt: new Date().toISOString()
          },
          null,
          2
        )
      );

      c.provisional = false;
      c.identityExists = true;
      c.source = "flow-live";
      c.flowAccountSlotId = profile;
      c.identitySha256 = assess.sha256;
      c.identityWidth = assess.width;
      c.identityHeight = assess.height;

      const row = {
        charId: c.charId,
        ok: true,
        path: c.identityPath,
        absPath: dest,
        relPath: c.identityPath,
        profile,
        bytes: assess.bytes,
        width: assess.width,
        height: assess.height,
        sha256: assess.sha256
      };
      results.push(row);
      resultsByChar.set(c.charId, row);
      console.error(
        `[live-id] saved ${c.identityPath} ${assess.bytes}b ${assess.width}x${assess.height} via ${profile}`
      );
    } catch (err) {
      results.push({
        charId: c.charId,
        ok: false,
        error: err.message?.slice?.(0, 400) || String(err),
        profile,
        code: err.code || null
      });
      console.error(`[live-id] FAIL ${c.charId}: ${err.message}`);
    }

    if (i < list.length - 1 && gapMs > 0) {
      console.error(`[live-id] pacing ${gapMs}ms…`);
      await sleep(gapMs);
    }
  }
} finally {
  console.error("[live-id] closing Chrome sessions…");
  await closeFlowLiveSessions();
}

// Persist batch flags (operator doc — not formal set schema)
try {
  batch.updatedAt = new Date().toISOString();
  batch.characters = batch.characters || list;
  // merge results into batch.characters by charId
  for (const c of batch.characters || []) {
    const r = resultsByChar.get(c.charId);
    if (r?.ok) {
      c.provisional = false;
      c.identityExists = true;
      c.source = "flow-live";
      c.identitySha256 = r.sha256;
    }
  }
  writeFileSync(batchPath, JSON.stringify(batch, null, 2));
} catch (e) {
  console.error("[live-id] batch write failed:", e.message);
}

// Formal reference-set revision (schema-valid); do NOT mutate r001 with status:ready
let setWrite = null;
try {
  const jobId =
    batch.jobId ||
    (existsSync(join(jobDir, "render-plan.json"))
      ? JSON.parse(readFileSync(join(jobDir, "render-plan.json"), "utf8")).jobId
      : null) ||
    jobDir.split(/[/\\]/).pop();
  // next revision: scan existing rNNN
  let rev = 2;
  for (let n = 1; n < 50; n++) {
    const p = join(jobDir, `assets/character-references/reference-set-r${String(n).padStart(3, "0")}.json`);
    if (existsSync(p)) rev = n + 1;
  }
  setWrite = await writeFlowIdentityReferenceSet({
    jobDir,
    jobId,
    revision: rev,
    characters: list,
    resultsByChar
  });
  console.error(`[live-id] reference-set: ${JSON.stringify(setWrite)}`);
} catch (e) {
  console.error("[live-id] reference-set write failed:", e.message);
  setWrite = { ok: false, error: e.message };
}

const okN = results.filter(r => r.ok).length;
const report = {
  ok: args.requireAll ? okN === list.length && list.length > 0 : okN > 0,
  okCount: okN,
  total: list.length,
  requireAll: args.requireAll,
  accounts: slotIds,
  referenceSet: setWrite,
  results
};
mkdirSync(join(jobDir, "diagnostics"), { recursive: true });
writeFileSync(join(jobDir, "diagnostics/flow-live-identities-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

const pass = args.requireAll ? okN === list.length && list.length > 0 : okN > 0;
process.exit(pass ? 0 : 1);
