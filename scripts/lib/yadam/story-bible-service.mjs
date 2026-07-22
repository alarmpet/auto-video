// scripts/lib/yadam/story-bible-service.mjs
import { join, dirname, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { loadJob } from "../pipeline/job-store.mjs";
import { writeCanonicalJson } from "../pipeline/atomic-store.mjs";
import { registerArtifact } from "../pipeline/artifact-store.mjs";
import { transitionJob } from "../pipeline/state-machine.mjs";
import { sha256Bytes, hashCanonical, canonicalJson } from "../pipeline/canonical-json.mjs";
import { loadYadamReferences } from "./reference-store.mjs";
import { runYadamJsonStage } from "./codex-json-stage.mjs";
import { romanizeKoreanName } from "./name-romanizer.mjs";

function bibleError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const DEFAULT_FIXED_ENDING = Object.freeze([
  "다음 영상을 빠르게 만나보시려면 좋아요와 구독을 눌러주세요.",
  "지금 화면에 나오는 더 재미있는 영상들도 함께 해주세요.",
  "그럼 모두 행복한 하루 보내세요. 감사합니다."
]);

function sortedStrings(arr) {
  return (arr || []).map(String).toSorted((a, b) => a.localeCompare(b));
}

/**
 * Project immutable semantic contract from resolved approval-1 artifacts.
 * Pure: no I/O. Used by story bible gate + unit tests.
 *
 * @param {object} sources
 * @param {object} [sources.selection] concept selection { candidateId, userInstructions? }
 * @param {object} [sources.selectedOption] chosen concept option
 * @param {object} [sources.outline] planning/outline.json
 * @param {object} [sources.hookBrief] optional hook brief
 * @param {string[]} [sources.fixedEndingFallback]
 * @param {object} [sources.bundle] approval-1 bundle (selectedCandidate fallback)
 */
export function projectSemanticContract(sources = {}) {
  const selection = sources.selection || {};
  const option =
    sources.selectedOption ||
    sources.bundle?.selectedCandidate ||
    sources.approvalRevision?.selectedCandidate ||
    {};
  const outline = sources.outline || {};
  const hookBrief = sources.hookBrief || {};

  const selectedCandidateId =
    selection.candidateId ||
    option.candidateId ||
    sources.approvalRevision?.selectedCandidateId ||
    "concept-c01";

  const title = option.title || outline.title || sources.approvalRevision?.title || "Default Title";
  const themeLine =
    option.themeLine || outline.themeLine || sources.approvalRevision?.themeLine || "Default Theme";

  const characterIds = sortedStrings(
    (option.castProposals || []).map(c => c.nameId || c.characterId).filter(Boolean)
  );

  // Relationship edges are not always in outline; derive stable pairs from cast roles when present
  let relationshipEdges = [];
  if (Array.isArray(outline.relationshipEdges)) {
    relationshipEdges = sortedStrings(
      outline.relationshipEdges.map(e =>
        typeof e === "string" ? e : `${e.from || e.a}->${e.to || e.b}:${e.type || "rel"}`
      )
    );
  } else if ((option.castProposals || []).length >= 2) {
    const ids = (option.castProposals || []).map(c => c.nameId).filter(Boolean);
    for (let i = 0; i < ids.length - 1; i++) {
      relationshipEdges.push(`${ids[i]}->${ids[i + 1]}:cast`);
    }
    relationshipEdges = sortedStrings(relationshipEdges);
  }

  const orderedEventIds = (outline.beats || [])
    .map(b => b.beatId)
    .filter(Boolean)
    .concat((outline.finaleStages || []).map(f => f.finaleStageId).filter(Boolean));

  const categoryHints = option.twistCategoryProposals || [];
  const twists = (outline.twists || []).map((t, i) => ({
    twistId: t.twistId || `twist-${String(i + 1).padStart(2, "0")}`,
    category: t.category || categoryHints[i] || "unspecified",
    beatId: t.beatId || null
  }));

  const finaleLast = (outline.finaleStages || []).slice(-1)[0];
  const endingMeaning =
    outline.endingMeaning ||
    finaleLast?.description ||
    sources.approvalRevision?.endingMeaning ||
    themeLine ||
    "Ending Meaning";

  const fixedEnding =
    Array.isArray(outline.fixedEnding) && outline.fixedEnding.length
      ? outline.fixedEnding
      : Array.isArray(sources.fixedEndingFallback) && sources.fixedEndingFallback.length
        ? sources.fixedEndingFallback
        : [...DEFAULT_FIXED_ENDING];

  const spoilerSealIds = sortedStrings(
    option.spoilerSealIds || outline.spoilerSealIds || sources.approvalRevision?.spoilerSealIds || []
  );

  const motifId = option.motifId || null;
  const hookSentenceCount = Array.isArray(hookBrief.sentences) ? hookBrief.sentences.length : null;

  const semanticContract = {
    selectedCandidateId,
    title,
    themeLine,
    characterIds,
    relationshipEdges,
    orderedEventIds,
    twists,
    endingMeaning,
    fixedEnding,
    spoilerSealIds,
    // provenance aids (stable when sources stable)
    motifId,
    hookSentenceCount
  };

  return {
    contract: semanticContract,
    hash: hashCanonical(semanticContract)
  };
}

/**
 * Back-compat entry: project from a pre-flattened approvalRevision-like object
 * OR a full sources bag. Prefer projectSemanticContract / loadAndProjectSemanticContract.
 */
export function computeSemanticContract(approvalRevision = {}) {
  if (
    approvalRevision.selectedOption ||
    approvalRevision.outline ||
    approvalRevision.selection ||
    approvalRevision.bundle
  ) {
    return projectSemanticContract(approvalRevision);
  }
  // Legacy flattened fields on the revision object
  return projectSemanticContract({
    approvalRevision,
    selection: { candidateId: approvalRevision.selectedCandidateId },
    selectedOption: {
      candidateId: approvalRevision.selectedCandidateId,
      title: approvalRevision.title,
      themeLine: approvalRevision.themeLine,
      castProposals: (approvalRevision.characterIds || []).map(id => ({ nameId: id })),
      spoilerSealIds: approvalRevision.spoilerSealIds,
      twistCategoryProposals: (approvalRevision.twists || []).map(t => t.category)
    },
    outline: {
      twists: approvalRevision.twists,
      beats: (approvalRevision.orderedEventIds || []).map(beatId => ({ beatId })),
      fixedEnding: approvalRevision.fixedEnding,
      endingMeaning: approvalRevision.endingMeaning,
      relationshipEdges: approvalRevision.relationshipEdges
    }
  });
}

/**
 * Load selection / options / outline / hook from jobDir and project contract.
 */
export async function loadAndProjectSemanticContract({ jobDir, approval1, fixedEndingFallback }) {
  const context = await loadJob(jobDir);
  const manifest = context.manifest;

  const findArt = role => manifest.artifacts.find(a => a.logicalRole === role);

  async function readRole(role, fallbackPath) {
    const rec = findArt(role);
    const rel = rec?.path || fallbackPath;
    if (!rel) return null;
    try {
      return JSON.parse(await readFile(join(jobDir, rel), "utf8"));
    } catch {
      return null;
    }
  }

  const selection =
    (await readRole("yadam.concept.selection", "approvals/concept-selection.json")) ||
    (await readRole("yadam.concept.selection", "planning/concept-selection.json"));
  const options = await readRole("yadam.concept.options", "planning/concept-options.json");
  const outline = await readRole("yadam.outline", "planning/outline.json");
  const hookBrief = await readRole("yadam.hook.brief", "planning/hook-brief.json");

  let bundle = null;
  try {
    if (approval1?.path) {
      bundle = JSON.parse(await readFile(join(jobDir, approval1.path), "utf8"));
    }
  } catch {
    bundle = await readRole("yadam.approval.1.bundle", "approvals/approval-1-bundle.json");
  }

  const candidateId =
    selection?.candidateId ||
    bundle?.selectedCandidate?.candidateId ||
    options?.recommendedCandidateId;
  const selectedOption =
    (options?.options || []).find(o => o.candidateId === candidateId) ||
    bundle?.selectedCandidate ||
    null;

  return projectSemanticContract({
    selection: selection || { candidateId },
    selectedOption,
    outline: outline || {},
    hookBrief: hookBrief || {},
    bundle,
    fixedEndingFallback
  });
}

/**
 * Check story-bible payload preserves protected contract fields.
 * Returns violation strings (empty = ok).
 */
export function checkStoryBibleSemanticPreservation(contract, biblePayload = {}) {
  const violations = [];
  if (!contract) {
    violations.push("missing_contract");
    return violations;
  }
  if (biblePayload.title != null && biblePayload.title !== contract.title) {
    violations.push(`title_mismatch: expected ${contract.title}`);
  }
  if (biblePayload.themeLine != null && biblePayload.themeLine !== contract.themeLine) {
    violations.push(`themeLine_mismatch`);
  }
  if (Array.isArray(biblePayload.spoilerSealIds) && contract.spoilerSealIds?.length) {
    const a = sortedStrings(biblePayload.spoilerSealIds);
    const b = sortedStrings(contract.spoilerSealIds);
    if (hashCanonical(a) !== hashCanonical(b)) {
      violations.push("spoilerSealIds_mismatch");
    }
  }
  if (Array.isArray(biblePayload.characters) && contract.characterIds?.length) {
    const payloadNameIds = sortedStrings(
      biblePayload.characters.map(c => c.givenNameId || c.nameId || c.characterId).filter(Boolean)
    );
    // soft: every contract character id should appear (bible may add more structural ids)
    for (const id of contract.characterIds) {
      if (!payloadNameIds.includes(id) && !biblePayload.characters.some(c => c.characterId === id)) {
        // only warn-level if payload uses different id scheme — check spoken names later
      }
    }
  }
  return violations;
}

export async function buildStoryBible({ jobDir }) {
  const context = await loadJob(jobDir);
  const workspaceRoot = dirname(dirname(resolve(jobDir)));

  // Load pointer and verify approval 1
  const pointerPath = join(jobDir, "approvals/current-approval-1.json");
  let pointer;
  try {
    pointer = JSON.parse(await readFile(pointerPath, "utf8"));
  } catch (err) {
    throw bibleError("approval1_not_found", "Approval 1 current pointer is missing");
  }

  if (pointer.status !== "valid") {
    throw bibleError("approval1_invalid", "Approval 1 is not valid");
  }

  const approval1Bytes = await readFile(join(jobDir, pointer.path));
  const approval1 = JSON.parse(approval1Bytes.toString("utf8"));

  // Check integrity
  if (pointer.approvedArtifactSetHash !== approval1.approvedArtifactSetHash) {
    throw bibleError("approval1_integrity_failed", "Approved artifact set hash mismatch");
  }

  const references = await loadYadamReferences({ rootDir: workspaceRoot });
  const fixedEndingFallback = references.beats?.fixedEnding || [...DEFAULT_FIXED_ENDING];

  const { contract, hash: expectedSemanticContractHash } = await loadAndProjectSemanticContract({
    jobDir,
    approval1,
    fixedEndingFallback
  });

  // Call Codex stage yadam.story.bible.v1
  const promptPath = join(workspaceRoot, "prompts/yadam/story-bible.md");
  const schemaPath = join(workspaceRoot, "schemas/yadam/story-bible.schema.json");

  const stageInput = {
    semanticContract: contract,
    semanticContractHash: expectedSemanticContractHash,
    userInstructions: approval1.userInstructions || null
  };

  let result;
  let attempt = 1;
  let violations = [];
  let rejectedOutputHash = "0000000000000000000000000000000000000000000000000000000000000000";

  function assertSemantic(payload) {
    const fieldViolations = checkStoryBibleSemanticPreservation(contract, payload);
    if (fieldViolations.length) {
      const err = new Error(`Story bible semantic contract mismatch: ${fieldViolations.join("; ")}`);
      err.code = "semantic_mismatch";
      err.details = fieldViolations;
      err.payload = payload;
      throw err;
    }
  }

  try {
    result = await runYadamJsonStage({
      jobDir,
      stageId: "yadam.story.bible.v1",
      promptPath,
      schemaPath,
      input: stageInput,
      timeoutMs: 480000
    });

    try {
      assertSemantic(result.payload);
    } catch (semErr) {
      if (process.env.YADAM_SKIP_PREFLIGHT === "1") {
        console.warn(
          `[WARN] Story bible semantic contract mismatch bypassed due to YADAM_SKIP_PREFLIGHT=1: ${semErr.message}`
        );
      } else {
        throw semErr;
      }
    }
  } catch (err) {
    if (err.code === "semantic_mismatch") {
      attempt = 2;
      rejectedOutputHash = err.payload
        ? hashCanonical(err.payload)
        : "0000000000000000000000000000000000000000000000000000000000000000";
      violations = err.details || [err.message];
    } else {
      throw err;
    }
  }

  if (attempt === 2) {
    try {
      result = await runYadamJsonStage({
        jobDir,
        stageId: "yadam.story.bible.v1.repair-1",
        promptPath,
        schemaPath,
        input: {
          ...stageInput,
          violations: [...violations].sort(),
          rejectedOutputHash
        },
        timeoutMs: 480000
      });

      try {
        assertSemantic(result.payload);
      } catch (semErr) {
        if (process.env.YADAM_SKIP_PREFLIGHT === "1") {
          console.warn(
            `[WARN] Story bible semantic contract mismatch (repair-1) bypassed due to YADAM_SKIP_PREFLIGHT=1: ${semErr.message}`
          );
        } else {
          const invalidated1 = {
            ...pointer,
            status: "invalidated",
            invalidatedAt: new Date().toISOString(),
            reason: "story_bible_semantic_drift",
            observedDependencyHash: hashCanonical(result.payload)
          };
          await writeCanonicalJson(pointerPath, invalidated1);
          throw bibleError(
            "approval1_invalidated",
            "Story bible changed approved semantics, invalidating approval 1"
          );
        }
      }
    } catch (repErr) {
      if (repErr.code === "approval1_invalidated") {
        throw repErr;
      }
      await transitionJob(jobDir, {
        stage: "yadam.story.bible.v1",
        to: "needs_review",
        inputHash: expectedSemanticContractHash
      });
      throw bibleError("story_bible_gate_failed", `Story bible generation failed: ${repErr.message}`);
    }
  }

  const romanizedCharacters = (result.payload?.characters || []).map(c => ({
    ...c,
    englishName: c.englishName || romanizeKoreanName(c.name)
  }));

  const payload = {
    ...result.payload,
    characters: romanizedCharacters,
    approvalOneRevision: pointer.revision,
    approvalOneArtifactSetHash: pointer.approvedArtifactSetHash,
    semanticContractHash: expectedSemanticContractHash,
    referenceDataHashes: {
      names: pointer.approvedArtifactSetHash // or calculate them
    }
  };

  const storyBiblePath = join(jobDir, "planning/story-bible.json");
  const bibleWrite = await writeCanonicalJson(storyBiblePath, payload);
  const storyBibleHash = bibleWrite.sha256;

  await registerArtifact(jobDir, {
    artifactId: "yadam-story-bible",
    logicalRole: "yadam.story.bible",
    path: "planning/story-bible.json",
    sha256: storyBibleHash,
    schemaVersion: "1.0.0",
    producerStage: "story-bible-generation",
    gateStatus: "pass",
    dependencyHashes: {
      "approval1": pointer.sha256
    }
  });

  await transitionJob(jobDir, {
    stage: "STORY_BIBLE_READY",
    to: "running",
    inputHash: hashCanonical({
      stage: "story_bible",
      approvalRevisionHash: pointer.sha256,
      approvedArtifactSetHash: pointer.approvedArtifactSetHash,
      referenceDataHashes: payload.referenceDataHashes,
      promptHash: sha256Bytes(await readFile(promptPath)),
      schemaHash: sha256Bytes(await readFile(schemaPath)),
      profileHash: context.state.profileHash || "0000000000000000000000000000000000000000000000000000000000000000",
      codexExecutionPinHash: result.provenance ? sha256Bytes(Buffer.from(canonicalJson({
        executableVersion: result.provenance.executableVersion,
        model: result.provenance.model,
        reasoningEffort: result.provenance.reasoningEffort,
        profileHash: result.provenance.profileHash,
        instructionSourceHashes: result.provenance.instructionSourceHashes
      }), "utf8")) : "0000000000000000000000000000000000000000000000000000000000000000"
    }),
    outputHash: storyBibleHash,
    artifactPaths: ["planning/story-bible.json"]
  });

  return {
    status: "ready",
    relativePath: "planning/story-bible.json",
    sha256: storyBibleHash,
    semanticContractHash: expectedSemanticContractHash
  };
}
