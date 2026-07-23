import { readFile, readdir } from "node:fs/promises";
import { join, resolve, basename } from "node:path";
import { existsSync } from "node:fs";

function safeReadJsonSync(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

async function safeReadJson(path) {
  try {
    const raw = await readFile(path, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function safeReadFile(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

export async function inspectJob(jobDir, { target = "summary", full = false } = {}) {
  const absJobDir = resolve(jobDir);
  const jobId = basename(absJobDir);

  const statePath = join(absJobDir, "pipeline-state.json");
  const requestPath = join(absJobDir, "request.json");
  const manifestPath = join(absJobDir, "artifact-manifest.json");

  const state = await safeReadJson(statePath);
  const request = await safeReadJson(requestPath);
  const manifest = await safeReadJson(manifestPath);

  const finalScriptPath = join(absJobDir, "script/final.txt");
  const scriptScenesPath = join(absJobDir, "script/script-scenes.json");
  const storyBiblePath = join(absJobDir, "planning/story-bible.json");
  const currentRefSetPath = join(absJobDir, "assets/character-references/current-reference-set.json");
  const compiledPromptsDir = join(absJobDir, "assets/compiled-image-requests");
  const renderPlanPath = join(absJobDir, "render-plan.json");
  const qaReportPath = join(absJobDir, "script/qa-report.json");
  const distinctnessPath = join(absJobDir, "assets/character-references/identity-distinctness-report.json");

  const hasScript = existsSync(finalScriptPath) || existsSync(scriptScenesPath);
  const hasStoryBible = existsSync(storyBiblePath);
  const hasReferenceSet = existsSync(currentRefSetPath);
  const hasCompiledPrompts = existsSync(compiledPromptsDir);
  const hasRenderPlan = existsSync(renderPlanPath);

  const stageHints = {
    hasScript,
    hasStoryBible,
    hasReferenceSet,
    hasCompiledPrompts,
    hasRenderPlan
  };

  const missingArtifacts = [];
  if (!hasScript) missingArtifacts.push("script/final.txt");
  if (!hasStoryBible) missingArtifacts.push("planning/story-bible.json");
  if (!hasReferenceSet) missingArtifacts.push("assets/character-references/current-reference-set.json");
  if (!hasCompiledPrompts) missingArtifacts.push("assets/compiled-image-requests");
  if (!hasRenderPlan) missingArtifacts.push("render-plan.json");

  const actualJobId = state?.jobId || request?.jobId || jobId;
  const status = state?.status || "unknown";

  const result = {
    ok: true,
    command: "inspect",
    jobId: actualJobId,
    jobDir: absJobDir,
    status,
    stageHints,
    missingArtifacts,
    target,
    summary: {
      jobId: actualJobId,
      status,
      lastStage: Array.isArray(state?.history) && state.history.length ? state.history[state.history.length - 1].stage : null,
      profileId: request?.profileId || "yadam",
      targetMinutes: request?.targetMinutes ?? request?.minutes ?? null,
      source: request?.source?.value || request?.source || null,
      hasScript,
      hasStoryBible,
      hasReferenceSet,
      hasCompiledPrompts,
      hasRenderPlan
    },
    script: null,
    characters: null,
    scenes: null,
    warnings: []
  };

  // Inspect Script
  if (target === "script" || target === "all") {
    if (hasScript) {
      const finalText = await safeReadFile(finalScriptPath);
      const scriptScenesObj = await safeReadJson(scriptScenesPath);
      const qaReportObj = await safeReadJson(qaReportPath);

      const scenes = (scriptScenesObj?.scenes || []).map(sc => {
        const text = sc.sourceText || sc.ttsNormalizedText || sc.text || sc.narration || sc.dialogue || "";
        const isDialogue = /[「『"']/.test(text);
        return {
          sceneId: sc.sceneId || `scene-${sc.ordinal || sc.order || "1"}`,
          segmentId: sc.segmentId || null,
          ordinal: sc.ordinal || sc.order || null,
          sourceText: text,
          ttsNormalizedText: sc.ttsNormalizedText || text,
          speakerType: isDialogue ? "dialogue" : "narration"
        };
      });

      result.script = {
        finalText: finalText || "",
        scenes,
        qa: qaReportObj ? {
          gateStatus: qaReportObj.gateStatus || "unknown",
          checks: qaReportObj.checks || []
        } : null
      };
    } else {
      result.warnings.push("script: script artifacts not generated yet");
    }
  }

  // Inspect Characters
  if (target === "characters" || target === "all") {
    let refSetObj = await safeReadJson(currentRefSetPath);
    if (!refSetObj && existsSync(join(absJobDir, "assets/character-references"))) {
      try {
        const refFiles = (await readdir(join(absJobDir, "assets/character-references")))
          .filter(f => f.startsWith("reference-set-r") && f.endsWith(".json"))
          .sort().reverse();
        if (refFiles.length > 0) {
          refSetObj = await safeReadJson(join(absJobDir, "assets/character-references", refFiles[0]));
        }
      } catch {}
    }

    if (hasStoryBible || refSetObj) {
      const storyBibleObj = await safeReadJson(storyBiblePath);
      const distinctnessObj = await safeReadJson(distinctnessPath);

      const bibleMap = new Map();
      (storyBibleObj?.characters || []).forEach(c => {
        bibleMap.set(c.id || c.characterId, c);
      });

      const refMap = new Map();
      (refSetObj?.references || []).forEach(r => {
        refMap.set(r.characterId, r);
      });

      const allCharIds = Array.from(new Set([...bibleMap.keys(), ...refMap.keys()]));
      const list = allCharIds.map(id => {
        const b = bibleMap.get(id) || {};
        const r = refMap.get(id) || {};
        return {
          characterId: id,
          name: b.name || id,
          englishName: b.englishName || id,
          gender: b.gender || "unknown",
          description: b.description || "",
          appearanceAnchors: r.appearanceAnchors || [],
          wardrobeAnchors: r.wardrobeAnchors || [],
          primaryPath: r.primaryPath || null
        };
      });

      result.characters = {
        count: list.length,
        list,
        pairwiseQa: distinctnessObj ? {
          status: distinctnessObj.status || "unknown",
          flaggedPairs: distinctnessObj.flaggedPairs || []
        } : null
      };
    } else {
      result.warnings.push("characters: story bible or reference set not published yet");
    }
  }

  // Inspect Scene Prompts
  if (target === "scenes" || target === "all") {
    const renderPlanObj = await safeReadJson(renderPlanPath);
    const scenePlanObj = await safeReadJson(join(absJobDir, "planning/scene-plan.json"));

    const slots = [];
    if (existsSync(compiledPromptsDir)) {
      try {
        const files = (await readdir(compiledPromptsDir)).filter(f => f.endsWith(".json"));
        for (const file of files) {
          const req = await safeReadJson(join(compiledPromptsDir, file));
          if (!req) continue;
          slots.push({
            visualSlotId: req.assetId || file.replace(".json", ""),
            positivePrompt: req.positivePrompt || "",
            negativePrompt: req.negativePrompt || "",
            castOnFrame: req.castOnFrame || [],
            composition: req.composition || {}
          });
        }
      } catch {}
    } else if (scenePlanObj?.scenes) {
      scenePlanObj.scenes.forEach(sc => {
        slots.push({
          visualSlotId: sc.sceneId,
          positivePrompt: sc.promptHint || sc.visualDescription || sc.narrativeText || "",
          negativePrompt: "",
          castOnFrame: (sc.characterIds || []).map(id => ({ characterId: id })),
          composition: {}
        });
      });
    }

    if (slots.length > 0 || renderPlanObj) {
      result.scenes = {
        slotCount: slots.length,
        slots,
        renderPlan: renderPlanObj ? {
          visualSlots: renderPlanObj.visualSlots || []
        } : null
      };
    } else {
      result.warnings.push("scenes: compiled image requests not generated yet");
    }
  }

  return result;
}

export function formatInspectReport({ result, target = "summary", format = "text", full = false }) {
  if (format === "json") {
    return JSON.stringify(result, null, 2);
  }

  const lines = [];
  lines.push("================================================================================");
  lines.push(` [Yadam Job Inspection] Job ID: ${result.jobId} | Status: ${result.status}`);
  lines.push(` Job Directory: ${result.jobDir}`);
  lines.push("================================================================================");

  if (result.warnings.length > 0) {
    lines.push("\n ⚠️ Warnings:");
    result.warnings.forEach(w => lines.push(`   - ${w}`));
  }

  // Summary section
  lines.push("\n 📊 Job Overview:");
  lines.push(`   - Profile: ${result.summary.profileId} | Target Minutes: ${result.summary.targetMinutes || "N/A"}`);
  lines.push(`   - Source : ${result.summary.source || "N/A"}`);
  lines.push(`   - Stage  : ${result.summary.lastStage || "initial"}`);
  lines.push("   - Artifacts Status:");
  lines.push(`       Script: ${result.stageHints.hasScript ? "OK" : "Missing"} | Story Bible: ${result.stageHints.hasStoryBible ? "OK" : "Missing"}`);
  lines.push(`       Ref Set: ${result.stageHints.hasReferenceSet ? "OK" : "Missing"} | Compiled Prompts: ${result.stageHints.hasCompiledPrompts ? "OK" : "Missing"}`);

  // Script section
  if (result.script) {
    lines.push("\n 📜 Script & Scene Breakdown:");
    lines.push(`   - Total Scenes: ${result.script.scenes.length}`);
    if (result.script.qa) {
      lines.push(`   - QA Gate Status: ${result.script.qa.gateStatus}`);
    }
    lines.push("   - Scene Excerpts:");
    result.script.scenes.slice(0, 10).forEach(sc => {
      lines.push(`     [${sc.sceneId}] (${sc.speakerType}) ${sc.sourceText}`);
    });
    if (result.script.scenes.length > 10) {
      lines.push(`     ... and ${result.script.scenes.length - 10} more scenes`);
    }
  }

  // Characters section
  if (result.characters) {
    lines.push("\n 👥 Characters & Prompt Anchors:");
    lines.push(`   - Character Count: ${result.characters.count}`);
    result.characters.list.forEach(c => {
      lines.push(`   - ${c.name} (${c.englishName}) [${c.gender}]`);
      if (c.appearanceAnchors.length) {
        lines.push(`       Appearance: ${c.appearanceAnchors.join(", ")}`);
      }
      if (c.wardrobeAnchors.length) {
        lines.push(`       Wardrobe  : ${c.wardrobeAnchors.join(", ")}`);
      }
    });
  }

  // Scenes section
  if (result.scenes) {
    lines.push("\n 🎬 Compiled Scene Visual Prompts:");
    lines.push(`   - Total Compiled Slots: ${result.scenes.slotCount}`);
    result.scenes.slots.slice(0, 5).forEach(sl => {
      const prompt = full ? sl.positivePrompt : (sl.positivePrompt.length > 120 ? sl.positivePrompt.slice(0, 120) + "..." : sl.positivePrompt);
      lines.push(`   - Slot [${sl.visualSlotId}]: ${prompt}`);
    });
    if (result.scenes.slots.length > 5) {
      lines.push(`     ... and ${result.scenes.slots.length - 5} more slots`);
    }
  }

  lines.push("\n================================================================================");
  return lines.join("\n");
}
