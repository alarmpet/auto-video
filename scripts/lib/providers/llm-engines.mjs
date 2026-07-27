/**
 * Multi-engine LLM CLI discovery for YADAM.
 * Pattern adapted from coupang-story-shorts-lab llmCaller / grokSubscriptionCli
 * (subscription CLIs preferred; strip paid API keys from spawn env).
 */

import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, delimiter, resolve, sep } from "node:path";
import { isOllamaTextEnabled, loadOllamaModelLock } from "../yadam/images/model-lock.mjs";

export const ENGINE_IDS = Object.freeze([
  "codex-cli",
  "claude-cli",
  "antigravity-cli",
  "grok-build-cli"
]);

export const ENGINE_ALIASES = Object.freeze({
  codex: "codex-cli",
  "codex-cli": "codex-cli",
  claude: "claude-cli",
  "claude-cli": "claude-cli",
  "claude-code": "claude-cli",
  agy: "antigravity-cli",
  antigravity: "antigravity-cli",
  "antigravity-cli": "antigravity-cli",
  grok: "grok-build-cli",
  "grok-cli": "grok-build-cli",
  "grok-build": "grok-build-cli",
  "grok-build-cli": "grok-build-cli",
  auto: "auto"
});

const API_ENV_KEYS = new Set([
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENAI_API_KEY",
  "XAI_API_KEY",
  "GROK_API_KEY",
  "GROK_CODE_API_KEY",
  "GROK_CODE_XAI_API_KEY"
]);

export function normalizeEngineId(raw) {
  if (raw == null || raw === "") return null;
  const key = String(raw).trim().toLowerCase();
  return ENGINE_ALIASES[key] || null;
}

export function buildSubscriptionCliEnv(source = process.env) {
  const env = { ...source, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
  for (const key of Object.keys(env)) {
    if (
      API_ENV_KEYS.has(key.toUpperCase()) ||
      /^(?:ANTHROPIC|OPENAI|CODEX|GEMINI|GOOGLE|XAI|GROK).*(?:API_KEY|BASE_URL)$/i.test(key)
    ) {
      delete env[key];
    }
  }
  return env;
}

function pathCandidates(names, home = homedir()) {
  const out = [];
  for (const name of names) {
    if (!name) continue;
    out.push(name);
    if (process.platform === "win32") {
      for (const dir of String(process.env.PATH || "").split(delimiter).filter(Boolean)) {
        out.push(join(dir, name.endsWith(".exe") ? name : `${name}.exe`));
      }
    } else {
      for (const dir of String(process.env.PATH || "").split(delimiter).filter(Boolean)) {
        out.push(join(dir, name));
      }
    }
  }
  // also plain command names for PATH resolution via shell-less spawn (if in PATH)
  out.push(...names);
  const seen = new Set();
  return out.filter(p => {
    const k = process.platform === "win32" ? String(p).toLowerCase() : String(p);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function localCodexCandidates(home = homedir()) {
  const root = join(home, "AppData", "Local", "OpenAI", "Codex", "bin");
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .map(e => join(root, e.name, "codex.exe"))
      .filter(p => existsSync(p));
  } catch {
    return [];
  }
}

export function localClaudeCandidates(home = homedir()) {
  return pathCandidates(
    [
      process.env.CLAUDE_CLI_PATH,
      join(home, ".local", "bin", "claude.exe"),
      join(home, ".local", "bin", "claude"),
      "claude"
    ].filter(Boolean),
    home
  );
}

export function localAntigravityCandidates(home = homedir()) {
  const candidates = [
    process.env.AGY_CLI_PATH,
    process.env.ANTIGRAVITY_CLI_PATH,
    join(home, "AppData", "Local", "agy", "bin", "agy.exe"),
    join(home, "AppData", "Local", "Programs", "Antigravity", "bin", "agy.exe"),
    "agy"
  ].filter(Boolean);
  const packagesRoot = join(home, "AppData", "Local", "Packages");
  try {
    for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      candidates.push(join(packagesRoot, entry.name, "LocalCache", "Local", "agy", "bin", "agy.exe"));
    }
  } catch {
    /* optional */
  }
  return pathCandidates(candidates, home).filter(p => p === "agy" || existsSync(p));
}

export function localGrokCandidates(home = homedir()) {
  return pathCandidates(
    [
      process.env.GROK_BUILD_CLI_PATH,
      process.env.GROK_CLI_PATH,
      join(home, ".grok", "bin", "grok.exe"),
      join(home, ".grok", "bin", "grok"),
      "grok"
    ].filter(Boolean),
    home
  );
}

function runVersion(execPath, timeoutMs = 12000) {
  return new Promise(resolvePromise => {
    const isMjs = String(execPath).endsWith(".mjs");
    const cmd = isMjs ? process.execPath : execPath;
    const args = isMjs ? [execPath, "--version"] : ["--version"];
    // For bare names like "claude", try spawn as-is (PATH)
    let child;
    try {
      child = spawn(cmd, args, {
        shell: false,
        windowsHide: true,
        env: buildSubscriptionCliEnv(process.env)
      });
    } catch (err) {
      resolvePromise({ ok: false, error: err.message });
      return;
    }
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      resolvePromise({ ok: false, error: "timeout" });
    }, timeoutMs);
    child.stdout?.on("data", d => {
      stdout += d;
    });
    child.stderr?.on("data", d => {
      stderr += d;
    });
    child.on("close", code => {
      clearTimeout(timer);
      if (code === 0) {
        resolvePromise({ ok: true, version: (stdout || stderr).trim() });
      } else {
        resolvePromise({ ok: false, error: `exit ${code}`, stderr: stderr.slice(0, 200) });
      }
    });
    child.on("error", err => {
      clearTimeout(timer);
      resolvePromise({ ok: false, error: err.message });
    });
  });
}

async function firstWorkingExecutable(candidates, timeoutMs) {
  for (const cand of candidates) {
    if (!cand) continue;
    // skip non-existent absolute-looking paths
    if ((cand.includes("/") || cand.includes("\\") || cand.includes(sep)) && !existsSync(cand) && !cand.endsWith(".mjs")) {
      continue;
    }
    if (cand.includes("AppData") || cand.includes(".local") || cand.includes(".grok")) {
      try {
        if (!statSync(cand).isFile()) continue;
      } catch {
        continue;
      }
    }
    const v = await runVersion(cand, timeoutMs);
    if (v.ok) {
      return {
        executable: String(cand).replaceAll("\\", "/"),
        version: v.version
      };
    }
  }
  return null;
}

/**
 * Resolve configured engine + fallbacks from host + env.
 */
export function resolveLlmEnginePreference(hostConfig = {}, env = process.env) {
  const llm = hostConfig.llm || {};
  const fromEnv = normalizeEngineId(env.YADAM_LLM_ENGINE || env.YADAM_ENGINE);
  const fromHost = normalizeEngineId(llm.defaultEngine);
  const preferred = fromEnv || fromHost || "codex-cli";

  let fallbackOrder = Array.isArray(llm.fallbackOrder)
    ? llm.fallbackOrder.map(normalizeEngineId).filter(Boolean)
    : ["claude-cli", "codex-cli", "antigravity-cli", "grok-build-cli"];

  // Ensure preferred first when not auto
  if (preferred !== "auto") {
    fallbackOrder = [preferred, ...fallbackOrder.filter(e => e !== preferred)];
  }

  // Dedup
  const seen = new Set();
  fallbackOrder = fallbackOrder.filter(e => {
    if (e === "auto" || seen.has(e)) return false;
    seen.add(e);
    return true;
  });

  return {
    preferred,
    fallbackOrder,
    allowFallback: llm.allowFallback !== false && preferred === "auto"
      ? true
      : llm.allowFallback === true
  };
}

/**
 * Discover installed engines (version only; auth is best-effort later).
 */
export async function discoverLlmEngines(hostConfig = {}, { timeoutMs = 12000 } = {}) {
  const home = homedir();
  const codexHost = hostConfig.codex?.executable;
  const llm = hostConfig.llm || {};

  const codexCands = [
    llm.engines?.["codex-cli"]?.executable,
    codexHost,
    ...localCodexCandidates(home),
    "codex"
  ].filter(Boolean);

  const claudeCands = [
    llm.engines?.["claude-cli"]?.executable,
    ...localClaudeCandidates(home)
  ];
  const agyCands = [
    llm.engines?.["antigravity-cli"]?.executable,
    ...localAntigravityCandidates(home)
  ];
  const grokCands = [
    llm.engines?.["grok-build-cli"]?.executable,
    ...localGrokCandidates(home)
  ];

  const [codex, claude, antigravity, grok] = await Promise.all([
    firstWorkingExecutable(codexCands, timeoutMs),
    firstWorkingExecutable(claudeCands, timeoutMs),
    firstWorkingExecutable(agyCands, timeoutMs),
    firstWorkingExecutable(grokCands, timeoutMs)
  ]);

  return {
    "codex-cli": codex
      ? { id: "codex-cli", installed: true, ...codex, label: "Codex CLI" }
      : { id: "codex-cli", installed: false, label: "Codex CLI" },
    "claude-cli": claude
      ? { id: "claude-cli", installed: true, ...claude, label: "Claude Code CLI" }
      : { id: "claude-cli", installed: false, label: "Claude Code CLI" },
    "antigravity-cli": antigravity
      ? { id: "antigravity-cli", installed: true, ...antigravity, label: "Antigravity CLI (agy)" }
      : { id: "antigravity-cli", installed: false, label: "Antigravity CLI (agy)" },
    "grok-build-cli": grok
      ? { id: "grok-build-cli", installed: true, ...grok, label: "Grok Build CLI" }
      : { id: "grok-build-cli", installed: false, label: "Grok Build CLI" }
  };
}

/**
 * Pick first usable engine given preference + discovery map.
 */
export function pickEngine(discovery, preference) {
  const order =
    preference.preferred === "auto"
      ? preference.fallbackOrder
      : preference.allowFallback
        ? preference.fallbackOrder
        : [preference.preferred];

  for (const id of order) {
    const eng = discovery[id];
    if (eng?.installed && eng.executable) {
      return { engineId: id, engine: eng, tried: order };
    }
  }
  return {
    engineId: null,
    engine: null,
    tried: order,
    error: `No LLM engine available among: ${order.join(", ")}`
  };
}

/**
 * Local Ollama text engine status, reported alongside the subscription CLI
 * engines for operator visibility (e.g. yadam-llm-status.mjs). This is
 * informational only: routing which stages may use it is owned by the
 * route policy, not by engine discovery.
 */
export async function describeOllamaTextEngine(hostConfig = {}, workspaceRoot = process.cwd()) {
  const enabled = isOllamaTextEnabled(hostConfig);
  if (!enabled) {
    return { id: "ollama-text", installed: false, label: "Ollama (local)", reason: "ollama text disabled" };
  }
  try {
    const lock = await loadOllamaModelLock(workspaceRoot);
    return { id: "ollama-text", installed: true, label: "Ollama (local)", model: lock.model, digest: lock.digest };
  } catch (err) {
    return { id: "ollama-text", installed: false, label: "Ollama (local)", reason: err.message };
  }
}

export function extractFirstJsonObject(text) {
  const raw = String(text || "").trim();
  if (!raw) throw new Error("empty CLI output");
  // direct parse
  try {
    return JSON.parse(raw);
  } catch {
    /* find first { ... } */
  }
  const start = raw.indexOf("{");
  if (start === -1) throw new Error("no JSON object in CLI output");
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return JSON.parse(raw.slice(start, i + 1));
      }
    }
  }
  throw new Error("unterminated JSON object in CLI output");
}
