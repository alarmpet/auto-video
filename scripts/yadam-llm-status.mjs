#!/usr/bin/env node
/**
 * Print YADAM multi-engine LLM CLI status.
 *
 *   node scripts/yadam-llm-status.mjs
 *   YADAM_LLM_ENGINE=claude-cli node scripts/yadam-llm-status.mjs
 */

import { resolve } from "node:path";
import { getLlmEngineStatus } from "./lib/pipeline/llm-stage-runner.mjs";

async function main() {
  const workspaceRoot = resolve(process.cwd());
  const status = await getLlmEngineStatus(workspaceRoot);
  const lines = [];
  lines.push(`preferred: ${status.preference.preferred}`);
  lines.push(`fallbackOrder: ${status.preference.fallbackOrder.join(" → ")}`);
  lines.push(`allowFallback: ${status.preference.allowFallback}`);
  lines.push(`selected: ${status.selected || "(none)"}`);
  lines.push("");
  for (const id of Object.keys(status.engines)) {
    const e = status.engines[id];
    const mark = e.installed ? "OK" : "--";
    lines.push(`[${mark}] ${id.padEnd(18)} ${e.installed ? e.executable : "not found"}`);
    if (e.version) lines.push(`      version: ${String(e.version).slice(0, 120)}`);
    if (e.configuredModel) lines.push(`      model: ${e.configuredModel}`);
    if (e.capabilities) {
      lines.push(`      capabilities: models=${(e.capabilities.models || []).join(",") || "none"} efforts=${(e.capabilities.reasoningEfforts || []).join(",") || "none"}`);
    }
  }
  lines.push("");
  const ot = status.ollamaText;
  lines.push(`[${ot.installed ? "OK" : "--"}] ollama-text (local)  ${ot.installed ? `${ot.model} @ ${ot.digest}` : ot.reason}`);
  lines.push("");
  lines.push("Set engine:  config/host.local.json → llm.defaultEngine");
  lines.push("Or env:      YADAM_LLM_ENGINE=claude-cli|codex-cli|antigravity-cli|grok-build-cli|auto");
  console.log(lines.join("\n"));
  console.log(JSON.stringify({ ok: true, ...status }, null, 2));
}

main().catch(err => {
  console.error(JSON.stringify({ ok: false, error: { message: err.message, code: err.code } }));
  process.exit(1);
});
