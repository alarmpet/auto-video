import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

function metricError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export async function recordLlmAttempt(jobDir, metric) {
  const logsDir = join(jobDir, "logs");
  const path = join(logsDir, "llm-metrics.jsonl");
  await mkdir(logsDir, { recursive: true });
  let existing = [];
  try {
    existing = (await readFile(path, "utf8")).split(/\r?\n/).filter(Boolean).map(JSON.parse);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const targetId = metric.targetId ?? null;
  if (existing.some(row =>
    row.jobId === metric.jobId &&
    row.stageId === metric.stageId &&
    (row.targetId ?? null) === targetId &&
    row.attempt === metric.attempt
  )) {
    throw metricError("llm_metric_duplicate", `Duplicate metric for ${metric.stageId}${targetId ? `:${targetId}` : ""} attempt ${metric.attempt}`);
  }
  const row = {
    schemaVersion: "1.0.0",
    targetId,
    inputTokens: null,
    outputTokens: null,
    tokenCountSource: "unavailable",
    failureClass: null,
    cacheHit: false,
    quality: null,
    route: null,
    modelDigest: null,
    promotionOutcome: null,
    rejectedBy: null,
    ...metric
  };
  if (Number.isFinite(row.inputTokens) || Number.isFinite(row.outputTokens)) row.tokenCountSource = metric.tokenCountSource || "cli";
  await appendFile(path, `${JSON.stringify(row)}\n`, "utf8");
  return row;
}

export function summarizeLlmMetrics(rows) {
  const hasInputTokens = rows.some(row => Number.isFinite(row.inputTokens));
  const hasOutputTokens = rows.some(row => Number.isFinite(row.outputTokens));
  return {
    attempts: rows.length,
    cacheHits: rows.filter(row => row.cacheHit).length,
    inputChars: rows.reduce((sum, row) => sum + (row.inputChars || 0), 0),
    outputChars: rows.reduce((sum, row) => sum + (row.outputChars || 0), 0),
    inputTokens: hasInputTokens ? rows.reduce((sum, row) => sum + (row.inputTokens || 0), 0) : null,
    outputTokens: hasOutputTokens ? rows.reduce((sum, row) => sum + (row.outputTokens || 0), 0) : null,
    durationMs: rows.reduce((sum, row) => sum + (row.durationMs || 0), 0),
    failures: rows.filter(row => row.outcome !== "pass").length
  };
}
