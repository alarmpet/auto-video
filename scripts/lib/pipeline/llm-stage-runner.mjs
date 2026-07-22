/**
 * Unified LLM JSON stage runner for YADAM.
 * Supports: codex-cli | claude-cli | antigravity-cli | grok-build-cli | auto
 *
 * Codex path reuses runCodexStage (schema + isolation pins).
 * Other engines: subscription CLI spawn → parse JSON → local schema validate.
 */

import { spawn } from "node:child_process";
import { mkdir, readdir, writeFile, readFile } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { readJson, writeCanonicalJson } from "./atomic-store.mjs";
import { hashCanonical } from "./canonical-json.mjs";
import { loadProfile, loadHostConfig } from "./profile-registry.mjs";
import { validateSchema } from "./schema-registry.mjs";
import { runCodexStage } from "./codex-stage-runner.mjs";
import { classifyLlmFailure, nextAttempt, resolveAttemptSettings, resolveStagePolicy } from "./llm-policy.mjs";
import { recordLlmAttempt } from "./llm-metrics.mjs";
import {
  buildSubscriptionCliEnv,
  describeOllamaTextEngine,
  discoverLlmEngines,
  extractFirstJsonObject,
  pickEngine,
  resolveLlmEnginePreference
} from "../providers/llm-engines.mjs";

function codedError(code, message, details) {
  const err = new Error(message);
  err.code = code;
  if (details) err.details = details;
  return err;
}

function runProcess({ executable, args, cwd, prompt, timeoutMs, signal, env, stdin = true }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const isMjs = String(executable).endsWith(".mjs");
    const cmd = isMjs ? process.execPath : executable;
    const finalArgs = isMjs ? [executable, ...args] : args;
    let child;
    try {
      child = spawn(cmd, finalArgs, {
        shell: false,
        windowsHide: true,
        cwd: cwd || undefined,
        env: env || buildSubscriptionCliEnv(process.env),
        stdio: stdin ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"]
      });
    } catch (err) {
      rejectPromise(err);
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = timeoutMs
      ? setTimeout(() => {
          try {
            child.kill("SIGTERM");
          } catch {
            /* ignore */
          }
          finish(rejectPromise, codedError("llm_timeout", `LLM CLI timed out after ${timeoutMs}ms`));
        }, timeoutMs)
      : null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
    };
    const finish = (cb, val) => {
      if (settled) return;
      settled = true;
      cleanup();
      cb(val);
    };
    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      finish(rejectPromise, codedError("llm_aborted", "LLM CLI aborted"));
    };

    child.stdout?.on("data", d => {
      stdout += d.toString("utf8");
      if (stdout.length > 8 * 1024 * 1024) {
        try {
          child.kill("SIGTERM");
        } catch {
          /* ignore */
        }
        finish(rejectPromise, codedError("llm_output_limit", "stdout exceeded 8MB"));
      }
    });
    child.stderr?.on("data", d => {
      stderr += d.toString("utf8");
    });
    child.on("error", err => finish(rejectPromise, err));
    child.on("close", code => {
      if (code === 0) finish(resolvePromise, { stdout, stderr, code });
      else {
        finish(
          rejectPromise,
          codedError(
            "llm_process_failed",
            `LLM CLI exited ${code}: ${(stderr || stdout).slice(0, 400)}`
          )
        );
      }
    });

    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }

    if (stdin) {
      child.stdin.write(prompt || "");
      child.stdin.end();
    }
  });
}

function buildClaudeArgs(schemaPath) {
  // Prefer file path if CLI supports it; pass inline schema via prompt fallback
  return [
    "-p",
    "--output-format",
    "json",
    "--no-session-persistence",
    "--permission-mode",
    "plan",
    "--tools",
    "",
    "--max-turns",
    "1"
  ];
}

function parseClaudeEnvelope(stdout) {
  let envelope;
  try {
    envelope = JSON.parse(String(stdout || "").trim());
  } catch {
    envelope = extractFirstJsonObject(stdout);
  }
  if (envelope?.structured_output && typeof envelope.structured_output === "object") {
    return {
      payload: envelope.structured_output,
      model: envelope.model || envelope.modelUsage ? Object.keys(envelope.modelUsage || {})[0] : null
    };
  }
  // Claude Code -p --output-format json: { type:"result", result:"{...json...}" | object }
  if (envelope && typeof envelope === "object" && Object.prototype.hasOwnProperty.call(envelope, "result")) {
    let payload = envelope.result;
    if (typeof payload === "string") {
      try {
        payload = JSON.parse(payload);
      } catch {
        payload = extractFirstJsonObject(payload);
      }
    }
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      const model =
        envelope.modelUsage && typeof envelope.modelUsage === "object"
          ? Object.keys(envelope.modelUsage)[0]
          : envelope.model || null;
      return { payload, model };
    }
  }
  // Some builds return the stage object directly
  if (
    envelope &&
    typeof envelope === "object" &&
    !Array.isArray(envelope) &&
    (envelope.segmentId || envelope.episodes || envelope.schemaVersion)
  ) {
    return { payload: envelope, model: null };
  }
  throw codedError("llm_parse_failed", "Claude CLI missing structured_output/result JSON");
}

function buildGrokArgs({ schemaPath, promptFile }) {
  const args = [
    "-p",
    "--output-format",
    "json",
    "--permission-mode",
    "plan",
    "--tools",
    "",
    "--max-turns",
    "3",
    "--verbatim",
    "--disable-web-search",
    "--no-memory",
    "--no-plan",
    "--no-subagents"
  ];
  if (schemaPath) {
    args.push("--json-schema", schemaPath);
  }
  // Grok -p needs prompt as arg or use prompt-json; we pass via stdin isn't always supported.
  // Use a tiny prompt file reference in the final argv slot if needed — runner will use -p PROMPT
  return args;
}

async function runGenericJsonEngine({
  engineId,
  executable,
  jobDir,
  stageId,
  prompt,
  schemaPath,
  inputHash,
  timeoutMs,
  signal,
  attemptCount,
  profile,
  hostConfig
}) {
  const request = await readJson(join(jobDir, "request.json"));
  // Unique dir every run — Windows often locks prior workspace dirs (EBUSY)
  const attemptId = `attempt-${attemptCount}-${Date.now().toString(36)}`;
  const stageWorkDir = resolve(join(jobDir, "logs", engineId, stageId, attemptId, "workspace"));
  await mkdir(stageWorkDir, { recursive: true });

  const candidatePath = join(stageWorkDir, "candidate.json");
  const eventsPath = join(stageWorkDir, "events.jsonl");
  const stderrPath = join(stageWorkDir, "stderr.log");
  const localSchemaPath = join(stageWorkDir, "output-schema.json");
  const schemaJson = JSON.parse(await readFile(schemaPath, "utf8"));
  await writeFile(localSchemaPath, JSON.stringify(schemaJson), "utf8");

  const schemaHint = [
    "Return ONE JSON object only that matches the provided JSON schema.",
    "No markdown fences, no commentary.",
    `Set "jobId" to "${request.jobId}".`,
    `Set "stageId" to "${stageId.split(".repair-")[0]}".`,
    `Set "inputHash" to "${inputHash}".`
  ].join("\n");

  const fullPrompt = `${prompt}\n\n--- OUTPUT CONTRACT ---\n${schemaHint}\n--- SCHEMA ---\n${JSON.stringify(schemaJson).slice(0, 120000)}\n`;

  let stdout = "";
  let stderr = "";
  let model = null;

  if (engineId === "claude-cli") {
    // Try structured json-schema flag; fall back to schema-in-prompt
    const schemaArg = JSON.stringify(schemaJson);
    let args = buildClaudeArgs(localSchemaPath);
    if (schemaArg.length < 14000) {
      args = [
        "-p",
        "--output-format",
        "json",
        "--json-schema",
        schemaArg,
        "--no-session-persistence",
        "--permission-mode",
        "plan",
        "--tools",
        "",
        "--max-turns",
        "1"
      ];
    }
    const res = await runProcess({
      executable,
      args,
      cwd: stageWorkDir,
      prompt: fullPrompt,
      timeoutMs,
      signal,
      stdin: true
    });
    stdout = res.stdout;
    stderr = res.stderr;
    const parsed = parseClaudeEnvelope(stdout);
    model = parsed.model;
    await writeCanonicalJson(candidatePath, parsed.payload);
  } else if (engineId === "grok-build-cli") {
    // Grok --json-schema expects JSON text (not a file path)
    const schemaInline = JSON.stringify(schemaJson);
    const promptArg =
      fullPrompt.length < 18000
        ? fullPrompt
        : `Produce the required JSON only. Schema is enforced via --json-schema. jobId=${request.jobId} stageId=${stageId.split(".repair-")[0]} inputHash=${inputHash}. Episode draft for longform yadam.`;
    const args = [
      "--cwd",
      stageWorkDir,
      "--output-format",
      "json",
      "--json-schema",
      schemaInline,
      "--permission-mode",
      "plan",
      "--tools",
      "",
      "--max-turns",
      "3",
      "--verbatim",
      "--disable-web-search",
      "--no-memory",
      "--no-plan",
      "--no-subagents",
      "-p",
      promptArg
    ];
    const res = await runProcess({
      executable,
      args,
      cwd: stageWorkDir,
      prompt: "",
      timeoutMs,
      signal,
      stdin: false
    });
    stdout = res.stdout;
    stderr = res.stderr;
    let payload;
    try {
      const envelope = JSON.parse(stdout.trim());
      payload = envelope?.structured_output || envelope?.result || envelope;
      if (typeof payload === "string") payload = extractFirstJsonObject(payload);
    } catch {
      payload = extractFirstJsonObject(stdout);
    }
    await writeCanonicalJson(candidatePath, payload);
  } else if (engineId === "antigravity-cli") {
    // agy --print takes prompt as argv (Windows cmdline limit ~32k). Always file-offload.
    const promptPath = join(stageWorkDir, "prompt.txt");
    const inputPath = join(stageWorkDir, "stage-input.json");
    await writeFile(promptPath, fullPrompt, "utf8");
    // Keep argv short; allow model to read workspace files
    await writeFile(
      inputPath,
      JSON.stringify(
        {
          jobId: request.jobId,
          stageId: stageId.split(".repair-")[0],
          inputHash,
          schemaPath: "output-schema.json",
          promptPath: "prompt.txt"
        },
        null,
        2
      ),
      "utf8"
    );
    const timeoutSec = Math.max(120, Math.ceil((timeoutMs || 480000) / 1000));
    const printArg = [
      "You are drafting one Korean YADAM longform episode segment.",
      "1) Read prompt.txt in the current working directory (full instructions + input JSON).",
      "2) Read output-schema.json for the required shape.",
      "3) Output ONLY one JSON object (no markdown fences, no prose before/after).",
      'Required keys: schemaVersion="1.0.0", jobId, stageId, inputHash, segmentId, text.',
      "text must be Korean narrative prose for this episode only.",
      `jobId=${request.jobId}`,
      `stageId=${stageId.split(".repair-")[0]}`,
      `inputHash=${inputHash}`
    ].join("\n");
    const args = [
      "--add-dir",
      stageWorkDir,
      "--dangerously-skip-permissions",
      "--print-timeout",
      `${timeoutSec}s`,
      "--print",
      printArg
    ];
    const res = await runProcess({
      executable,
      args,
      cwd: stageWorkDir,
      prompt: "",
      timeoutMs: Math.max(timeoutMs || 480000, timeoutSec * 1000 + 30000),
      signal,
      stdin: false
    });
    stdout = res.stdout;
    stderr = res.stderr;
    if (!String(stdout || "").trim()) {
      throw codedError(
        "llm_empty_output",
        `Antigravity returned empty output. stderr=${String(stderr || "").slice(0, 400)}`
      );
    }
    const payload = extractFirstJsonObject(stdout);
    await writeCanonicalJson(candidatePath, payload);
  } else {
    throw codedError("llm_engine_unsupported", `Unsupported engine for generic path: ${engineId}`);
  }

  await writeFile(eventsPath, stdout.slice(0, 2_000_000), "utf8");
  await writeFile(stderrPath, stderr.slice(0, 500_000), "utf8");

  const payload = await readJson(candidatePath);

  try {
    await validateSchema(schemaPath, payload);
  } catch (err) {
    err.code = err.code || "llm_schema_validation_failed";
    throw err;
  }

  // Soft-fill identity fields (models often omit or invent them)
  const expectedBaseStageId = stageId.split(".repair-")[0];
  payload.jobId = request.jobId;
  payload.stageId = expectedBaseStageId;
  payload.inputHash = inputHash;
  if (payload.segmentId == null && /segment-\d{2}/.test(stageId)) {
    const m = stageId.match(/segment-\d{2}/);
    if (m) payload.segmentId = m[0];
  }
  await writeCanonicalJson(candidatePath, payload);

  const outputHash = hashCanonical(payload);
  const provenance = {
    engineId,
    executable,
    executableVersion: null,
    model: model || hostConfig.llm?.engines?.[engineId]?.model || null,
    reasoningEffort: null,
    stageWorkDir,
    profileHash: profile.profileHash,
    cliIsolationFlags: ["subscription-env-stripped"]
  };

  return {
    payload,
    outputHash,
    eventsPath,
    provenance
  };
}

/**
 * Drop-in replacement for runCodexStage with multi-engine selection.
 */
export function resolveRuntimeAttemptCount(stageId, explicitAttemptCount) {
  if (explicitAttemptCount !== undefined) return explicitAttemptCount;
  const repairMatch = String(stageId).match(/\.repair-(\d+)$/);
  return repairMatch ? Number(repairMatch[1]) + 1 : 1;
}

export async function runLlmStage({
  jobDir,
  stageId,
  prompt,
  schemaPath,
  inputHash,
  timeoutMs,
  signal,
  attemptCount,
  engine: forcedEngine = null
}) {
  const effectiveAttemptCount = resolveRuntimeAttemptCount(stageId, attemptCount);
  const startedAt = Date.now();
  const workspaceRoot = dirname(dirname(resolve(jobDir)));
  const hostConfig = await loadHostConfig(workspaceRoot);
  const request = await readJson(join(jobDir, "request.json"));
  const profile = await loadProfile(request.profileId, workspaceRoot);

  const preference = resolveLlmEnginePreference(hostConfig, process.env);
  const adaptive = (process.env.YADAM_LLM_POLICY || profile.llmPolicy?.mode) === "adaptive";
  const stagePolicy = adaptive ? resolveStagePolicy({ stageId, profile, hostConfig }) : null;
  const attemptSettings = stagePolicy ? resolveAttemptSettings(stagePolicy, effectiveAttemptCount) : null;
  if (stagePolicy) {
    preference.preferred = attemptSettings.engineId;
    preference.fallbackOrder = [attemptSettings.engineId];
    preference.allowFallback = false;
  }
  if (forcedEngine) {
    preference.preferred = forcedEngine;
    preference.fallbackOrder = [forcedEngine, ...preference.fallbackOrder.filter(e => e !== forcedEngine)];
    preference.allowFallback = false;
  }

  const discovery = await discoverLlmEngines(hostConfig);
  const picked = pickEngine(discovery, preference);
  if (!picked.engineId) {
    throw codedError("llm_engine_unavailable", picked.error || "No LLM engine available", {
      tried: picked.tried,
      discovery: Object.fromEntries(
        Object.entries(discovery).map(([k, v]) => [k, { installed: v.installed, executable: v.executable || null }])
      )
    });
  }

  const engineId = picked.engineId;

  if (engineId === "codex-cli") {
    try {
      const result = await runCodexStage({
        jobDir, stageId, prompt, schemaPath, inputHash, timeoutMs, signal, attemptCount: effectiveAttemptCount,
        model: attemptSettings?.model,
        reasoningEffort: attemptSettings?.reasoningEffort
      });
      const enriched = { ...result, provenance: { ...(result.provenance || {}), engineId: "codex-cli", policyTier: attemptSettings?.tier || "baseline" } };
      await recordLlmAttempt(jobDir, {
        jobId: request.jobId, stageId, targetId: null, attempt: effectiveAttemptCount, engineId,
        model: enriched.provenance.model, reasoningEffort: enriched.provenance.reasoningEffort,
        policyTier: enriched.provenance.policyTier, inputChars: String(prompt).length,
        outputChars: JSON.stringify(enriched.payload).length, durationMs: Date.now() - startedAt,
        outcome: "pass", executionKey: enriched.outputHash
      });
      return enriched;
    } catch (error) {
      await recordLlmAttempt(jobDir, {
        jobId: request.jobId, stageId, targetId: null, attempt: effectiveAttemptCount, engineId,
        model: attemptSettings?.model || profile.codex.model,
        reasoningEffort: attemptSettings?.reasoningEffort || profile.codex.reasoningEffort,
        policyTier: attemptSettings?.tier || "baseline", inputChars: String(prompt).length,
        outputChars: 0, durationMs: Date.now() - startedAt, outcome: "fail",
        failureClass: classifyLlmFailure(error), executionKey: `${stageId}:${effectiveAttemptCount}`
      });
      throw error;
    }
  }

  return runGenericJsonEngine({
    engineId,
    executable: picked.engine.executable,
    jobDir,
    stageId,
    prompt,
    schemaPath,
    inputHash,
    timeoutMs,
    signal,
    attemptCount: effectiveAttemptCount,
    profile,
    hostConfig
  });
}

/** Convenience: list engines for status CLI */
export async function getLlmEngineStatus(workspaceRoot = process.cwd()) {
  const hostConfig = await loadHostConfig(workspaceRoot);
  const preference = resolveLlmEnginePreference(hostConfig, process.env);
  const discovery = await discoverLlmEngines(hostConfig);
  const picked = pickEngine(discovery, preference);
  const ollamaText = await describeOllamaTextEngine(hostConfig, workspaceRoot);
  return {
    preference,
    selected: picked.engineId,
    engines: Object.fromEntries(Object.entries(discovery).map(([id, engine]) => [id, {
      ...engine,
      configuredModel: hostConfig.llm?.engines?.[id]?.model ?? null,
      capabilities: hostConfig.llm?.engines?.[id]?.capabilities ?? null
    }])),
    ollamaText
  };
}

/**
 * Execute a resolved adaptive policy with at most one strictly higher-tier attempt.
 * The caller owns persistence; this function only coordinates attempts and quality feedback.
 */
export async function executeAdaptiveLlmStage({ policy, runAttempt, validateQuality }) {
  let attempt = {
    attempt: 1,
    tier: policy.tier,
    engineId: policy.engineId,
    model: policy.model,
    reasoningEffort: policy.reasoningEffort
  };
  let feedback = null;

  while (attempt) {
    let result;
    try {
      result = await runAttempt({ ...attempt, feedback });
    } catch (error) {
      const failureClass = classifyLlmFailure(error);
      const following = nextAttempt({ policy, previousAttempt: attempt, failureClass });
      if (!following) throw error;
      attempt = following;
      feedback = { failureClass, failedRules: [], message: error.message };
      continue;
    }

    const quality = await validateQuality(result);
    if (quality?.pass) return { ...result, quality, attempts: attempt.attempt };
    const failureClass = quality?.failureClass || "quality_gate";
    const following = nextAttempt({ policy, previousAttempt: attempt, failureClass });
    if (!following) {
      const error = new Error(`LLM output needs review after ${attempt.attempt} attempt(s)`);
      error.code = "llm_needs_review";
      error.attempts = attempt.attempt;
      error.quality = quality;
      throw error;
    }
    feedback = {
      failureClass,
      failedRules: quality.failedRules || [],
      rubricScore: quality.rubricScore ?? null
    };
    attempt = following;
  }

  const error = new Error("LLM policy exhausted");
  error.code = "llm_needs_review";
  throw error;
}
