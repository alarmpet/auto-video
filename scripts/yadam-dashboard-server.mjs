#!/usr/bin/env node
/**
 * Local operator dashboard for auto-video (bind 127.0.0.1 only).
 *
 *   npm run yadam:dashboard
 *   open http://127.0.0.1:8787
 */

import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import {
  getDashboardBootstrap,
  getJobDetail,
  listJobDirs,
  resolveJobDirSafe,
  summarizeJob
} from "./lib/dashboard/job-index.mjs";
import { inspectJob } from "./lib/yadam/inspect-service.mjs";
import { loadHostConfig } from "./lib/pipeline/profile-registry.mjs";
import { runPreflightSuite } from "./lib/pipeline/preflight-suite.mjs";
import { openCapCutEditor } from "./lib/capcut/launch.mjs";
import { findCapCutExe } from "./lib/capcut/runtime.mjs";
import {
  getEngines,
  selectEngine,
  recommendBooks,
  startScript,
  startTtsServer,
  startTtsAction,
  startAssembleAction,
  generateSeoMetadata,
  ambientPrompts,
  scriptStatus,
  readScriptText,
  listGeneratedAudio,
  getTask,
  listTasks,
  getVoices,
  selectVoice,
  pipelineStatus,
  readRunEstimate,
  startDryRun,
  buildAudioPreview,
  startImagePrompts,
  startImageGenerate,
  listChapterImages,
  resolveChapterImagePath
} from "./lib/dashboard/sc-console.mjs";
import { resolveSamplePath, VOICE_WHITELIST } from "./lib/yadam/voice-samples.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(__dirname, "..");
const publicDir = join(__dirname, "dashboard", "public");
const PORT = Number(process.env.YADAM_DASHBOARD_PORT || 8787);
const HOST = process.env.YADAM_DASHBOARD_HOST || "127.0.0.1";

function basenameSafe(p) {
  return String(p).replace(/\\/g, "/").split("/").filter(Boolean).pop();
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

function sendJson(res, status, body) {
  const data = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(data);
}

function sendText(res, status, text, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(text);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let size = 0;
    req.on("data", c => {
      size += c.length;
      if (size > limit) {
        rejectPromise(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolvePromise({});
      try {
        resolvePromise(JSON.parse(raw));
      } catch {
        resolvePromise({ raw });
      }
    });
    req.on("error", rejectPromise);
  });
}

async function getExportsRoot() {
  const host = await loadHostConfig(workspaceRoot).catch(() => ({}));
  return host.exportsRoot || join(workspaceRoot, "exports");
}

function serveStatic(req, res, urlPath) {
  let rel = urlPath === "/" ? "/index.html" : urlPath;
  rel = rel.replace(/\?.*$/, "");
  if (rel.includes("..")) {
    sendText(res, 400, "bad path");
    return true;
  }
  const filePath = join(publicDir, rel);
  if (!filePath.startsWith(publicDir) || !existsSync(filePath) || !statSync(filePath).isFile()) {
    return false;
  }
  const ext = extname(filePath);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  res.end(readFileSync(filePath));
  return true;
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    const path = url.pathname;
    const method = req.method || "GET";

    // --- API ---
    if (path === "/api/health") {
      return sendJson(res, 200, { ok: true, service: "yadam-dashboard", workspaceRoot });
    }

    if (path === "/api/bootstrap" && method === "GET") {
      const data = await getDashboardBootstrap(workspaceRoot);
      return sendJson(res, 200, data);
    }

    if (path === "/api/jobs" && method === "GET") {
      const exportsRoot = await getExportsRoot();
      const jobs = listJobDirs(exportsRoot).slice(0, 100).map(summarizeJob);
      return sendJson(res, 200, { exportsRoot, jobs });
    }

    if (path.match(/^\/api\/jobs\/([^\/]+)\/inspect$/) && method === "GET") {
      const match = path.match(/^\/api\/jobs\/([^\/]+)\/inspect$/);
      const jobId = decodeURIComponent(match[1]);
      const exportsRoot = await getExportsRoot();
      const jobDir = resolveJobDirSafe(exportsRoot, jobId);
      if (!jobDir) return sendJson(res, 404, { ok: false, error: "job not found" });
      const target = url.searchParams.get("target") || "summary";
      const full = url.searchParams.get("full") === "true";
      const inspectRes = await inspectJob(jobDir, { target, full });
      return sendJson(res, 200, inspectRes);
    }

    if (path.match(/^\/api\/jobs\/([^\/]+)\/file$/) && method === "GET") {
      const match = path.match(/^\/api\/jobs\/([^\/]+)\/file$/);
      const jobId = decodeURIComponent(match[1]);
      const reqPath = url.searchParams.get("path");
      if (!reqPath || reqPath.includes("..")) {
        return sendJson(res, 400, { ok: false, error: "invalid path" });
      }
      const exportsRoot = await getExportsRoot();
      const jobDir = resolveJobDirSafe(exportsRoot, jobId);
      if (!jobDir) return sendJson(res, 404, { ok: false, error: "job not found" });
      
      const fileAbs = resolve(jobDir, reqPath);
      if (!fileAbs.startsWith(jobDir) || !existsSync(fileAbs) || !statSync(fileAbs).isFile()) {
        return sendJson(res, 404, { ok: false, error: "file not found" });
      }

      const ext = extname(fileAbs).toLowerCase();
      const allowedExts = [".png", ".jpg", ".jpeg", ".webp", ".txt", ".json"];
      if (!allowedExts.includes(ext)) {
        return sendJson(res, 403, { ok: false, error: "file extension not allowed" });
      }

      const mimeType = MIME[ext] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": mimeType, "Cache-Control": "no-store" });
      res.end(readFileSync(fileAbs));
      return;
    }

    if (path.startsWith("/api/jobs/") && method === "GET") {
      const jobId = decodeURIComponent(path.slice("/api/jobs/".length).split("/")[0]);
      const exportsRoot = await getExportsRoot();
      const jobDir = resolveJobDirSafe(exportsRoot, jobId);
      if (!jobDir) return sendJson(res, 404, { ok: false, error: "job not found" });
      return sendJson(res, 200, getJobDetail(jobDir));
    }

    if (path === "/api/preflight" && method === "POST") {
      const result = await runPreflightSuite({ workspaceRoot, profileId: "yadam" });
      return sendJson(res, 200, result);
    }

    if (path === "/api/actions/open-capcut" && method === "POST") {
      const body = await readBody(req);
      const host = await loadHostConfig(workspaceRoot).catch(() => ({}));
      const result = openCapCutEditor({
        capcutExe: host.delivery?.capcut?.capcutExe || findCapCutExe(),
        finalDraftDir: body.finalDraftDir || null
      });
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (path === "/api/actions/capcut-smoke" && method === "POST") {
      const body = await readBody(req);
      const live = body.live === true || body.live === "1";
      const env = {
        ...process.env,
        YADAM_CAPCUT_DRY_RUN: live ? "0" : "1",
        YADAM_DELIVERY_MODE: "capcut-editable"
      };
      const child = spawn(process.execPath, ["scripts/yadam-capcut-smoke.mjs"], {
        cwd: workspaceRoot,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", c => {
        stdout += c.toString("utf8");
      });
      child.stderr.on("data", c => {
        stderr += c.toString("utf8");
      });
      const result = await new Promise(resolvePromise => {
        child.on("close", code => {
          let summary = null;
          try {
            summary = JSON.parse(stdout);
          } catch {
            summary = null;
          }
          resolvePromise({
            ok: code === 0,
            code,
            summary,
            stdoutTail: stdout.slice(-4000),
            stderrTail: stderr.slice(-2000)
          });
        });
      });
      return sendJson(res, result.ok ? 200 : 500, result);
    }

    if (path === "/api/actions/reveal" && method === "POST") {
      const body = await readBody(req);
      const target = body.path;
      if (!target || typeof target !== "string") {
        return sendJson(res, 400, { ok: false, error: "path required" });
      }
      const abs = resolve(target);
      // only allow under workspace or CapCut drafts
      const allowedRoots = [
        workspaceRoot,
        join(process.env.LOCALAPPDATA || "", "CapCut")
      ].map(r => resolve(r).toLowerCase());
      const okRoot = allowedRoots.some(
        r => abs.toLowerCase() === r || abs.toLowerCase().startsWith(r + "\\")
      );
      if (!okRoot || !existsSync(abs)) {
        return sendJson(res, 400, { ok: false, error: "path not allowed or missing" });
      }
      // Windows explorer
      spawn("explorer.exe", [abs], { detached: true, stdio: "ignore" }).unref();
      return sendJson(res, 200, { ok: true, path: abs });
    }

    if (path === "/api/actions/pipeline" && method === "POST") {
      const body = await readBody(req);
      const action = String(body.action || "");
      const jobRel = body.job || body.jobDir;
      if (!jobRel) return sendJson(res, 400, { ok: false, error: "job required" });

      const exportsRoot = await getExportsRoot();
      let jobPath = jobRel;
      if (!jobPath.includes("exports") && !jobPath.includes(":")) {
        const abs = resolveJobDirSafe(exportsRoot, basenameSafe(jobPath));
        if (!abs) return sendJson(res, 404, { ok: false, error: "job not found" });
        jobPath = abs;
      }
      jobPath = resolve(jobPath);

      const allowed = new Set([
        "status",
        "run",
        "resume",
        "cancel",
        "select-concept",
        "approve-concept",
        "select-thumbnail-copy",
        "approve-production"
      ]);
      if (!allowed.has(action)) {
        return sendJson(res, 400, { ok: false, error: `unsupported action: ${action}` });
      }

      const args = ["scripts/auto-video-pipeline.mjs", action, "--job", jobPath];
      if (action === "select-concept") {
        if (!body.option) return sendJson(res, 400, { ok: false, error: "option required" });
        args.push("--option", String(body.option));
        if (body.note) args.push("--note", String(body.note));
      }
      if (action === "select-thumbnail-copy") {
        if (!body.copy) return sendJson(res, 400, { ok: false, error: "copy required" });
        args.push("--copy", String(body.copy));
      }
      if (action === "approve-concept" || action === "approve-production") {
        if (!body.artifactSetHash && !body["artifact-set-hash"]) {
          return sendJson(res, 400, { ok: false, error: "artifact-set-hash required" });
        }
        args.push(
          "--artifact-set-hash",
          String(body.artifactSetHash || body["artifact-set-hash"])
        );
        if (body.note) args.push("--note", String(body.note));
      }

      const child = spawn(process.execPath, args, {
        cwd: workspaceRoot,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", c => {
        stdout += c.toString("utf8");
      });
      child.stderr.on("data", c => {
        stderr += c.toString("utf8");
      });
      const result = await new Promise(resolvePromise => {
        child.on("close", code => {
          let parsed = null;
          try {
            parsed = JSON.parse(stdout);
          } catch {
            parsed = null;
          }
          resolvePromise({
            ok: code === 0,
            code,
            action,
            job: jobPath,
            result: parsed,
            stdoutTail: stdout.slice(-6000),
            stderrTail: stderr.slice(-3000)
          });
        });
      });
      return sendJson(res, result.ok ? 200 : 500, result);
    }

    if (path === "/api/actions/full-smoke" && method === "POST") {
      const body = await readBody(req);
      const live = body.live === true;
      const env = {
        ...process.env,
        YADAM_CAPCUT_DRY_RUN: live ? "0" : "1",
        YADAM_IMAGE_PROVIDER: body.provider || process.env.YADAM_IMAGE_PROVIDER || "mock"
      };
      const child = spawn(process.execPath, ["scripts/yadam-full-mock-smoke.mjs"], {
        cwd: workspaceRoot,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", c => {
        stdout += c.toString("utf8");
      });
      child.stderr.on("data", c => {
        stderr += c.toString("utf8");
      });
      const result = await new Promise(resolvePromise => {
        child.on("close", code => {
          let summary = null;
          try {
            summary = JSON.parse(stdout);
          } catch {
            summary = null;
          }
          resolvePromise({
            ok: code === 0,
            code,
            summary,
            stdoutTail: stdout.slice(-4000),
            stderrTail: stderr.slice(-2000)
          });
        });
      });
      return sendJson(res, result.ok ? 200 : 500, result);
    }

    // --- Sleep Classics operating console ---
    if (path === "/api/engines" && method === "GET") {
      return sendJson(res, 200, await getEngines(workspaceRoot));
    }

    if (path === "/api/engines/select" && method === "POST") {
      const body = await readBody(req);
      const result = selectEngine({
        engineId: String(body.engineId || ""),
        scope: body.scope === "session" ? "session" : "global",
        workspaceRoot
      });
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (path === "/api/actions/sc/voices" && method === "GET") {
      return sendJson(res, 200, getVoices(workspaceRoot));
    }

    if (path === "/api/actions/sc/select-voice" && method === "POST") {
      const body = await readBody(req);
      if (!body.voiceId) return sendJson(res, 400, { ok: false, error: "voiceId required" });
      const result = selectVoice({ workspaceRoot, voiceId: body.voiceId, scope: body.scope || "global" });
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (path === "/api/actions/sc/voice-sample" && method === "GET") {
      const voiceId = url.searchParams.get("voice");
      const isCustomId = voiceId && voiceId.startsWith("CUSTOM_USER_");
      if (!voiceId || (!VOICE_WHITELIST.includes(voiceId) && !isCustomId)) {
        return sendJson(res, 400, { ok: false, error: `Valid voice query required.` });
      }
      try {
        const samplePath = resolveSamplePath({ workspaceRoot, voiceId });
        const engineDir = "C:\\Users\\petbl\\supertonic3-local-tts-20260517-r4\\supertonic3-local-tts\\public\\voice-samples";
        const normSample = resolve(samplePath).toLowerCase();
        const normWs = resolve(workspaceRoot).toLowerCase();
        const normEngine = resolve(engineDir).toLowerCase();
        if (!normSample.startsWith(normWs) && !normSample.startsWith(normEngine)) {
          return sendJson(res, 403, { ok: false, error: "Forbidden file path." });
        }
        if (!existsSync(samplePath)) {
          return sendJson(res, 404, { ok: false, error: `Sample WAV file for ${voiceId} not generated yet.`, voiceId });
        }
        res.writeHead(200, { "Content-Type": "audio/wav", "Cache-Control": "no-store" });
        res.end(readFileSync(samplePath));
        return;
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (path === "/api/actions/sc/recommend" && (method === "POST" || method === "GET")) {
      const body = method === "POST" ? await readBody(req) : {};
      return sendJson(res, 200, recommendBooks(workspaceRoot, body));
    }

    if (path === "/api/actions/sc/script" && method === "POST") {
      const body = await readBody(req);
      if (!body.book) return sendJson(res, 400, { ok: false, error: "book required" });
      const result = startScript({
        workspaceRoot,
        book: body.book,
        minutes: body.minutes || 120,
        part: body.part || 0,
        authorDeath: body.authorDeath ?? body["author-death"] ?? null,
        firstPub: body.firstPub ?? body["first-pub"] ?? null,
        engine: body.engine || null,
        voiceMode: body.voiceMode || "auto"
      });
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (path === "/api/actions/sc/tts-server" && method === "POST") {
      const host = await loadHostConfig(workspaceRoot).catch(() => ({}));
      const result = await startTtsServer({ workspaceRoot, hostConfig: host });
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (path === "/api/actions/sc/status" && method === "GET") {
      const id = url.searchParams.get("id");
      if (!id) return sendJson(res, 400, { ok: false, error: "id required" });
      return sendJson(res, 200, getTask(id));
    }

    if (path === "/api/actions/sc/tasks" && method === "GET") {
      return sendJson(res, 200, listTasks());
    }

    if (path === "/api/actions/sc/ambient" && method === "POST") {
      return sendJson(res, 200, ambientPrompts());
    }

    if (path === "/api/actions/sc/tts" && method === "POST") {
      const body = await readBody(req);
      const st = scriptStatus({ workspaceRoot, book: body.book, minutes: body.minutes || 120, part: body.part || 1 });
      if (!st.hasScript) {
        return sendJson(res, 400, { ok: false, error: `대본 없음 — 먼저 대본 생성. (${st.scriptPath})` });
      }
      const voice = body.voice || getVoices(workspaceRoot).selectedVoice;
      const result = startTtsAction({
        workspaceRoot,
        book: body.book,
        minutes: body.minutes || 120,
        part: body.part || 1,
        voice,
        force: body.force === true
      });
      return sendJson(res, 200, result);
    }

    if (path === "/api/actions/sc/assemble" && method === "POST") {
      const body = await readBody(req);
      const st = scriptStatus({ workspaceRoot, book: body.book, minutes: body.minutes || 120, part: body.part || 1 });
      if (!st.hasScript) {
        return sendJson(res, 400, { ok: false, error: `대본(script.txt) 없음 — 먼저 대본 생성 및 오디오 합성 진행 필요.`, dir: st.dir });
      }
      const result = startAssembleAction({
        workspaceRoot,
        book: body.book,
        minutes: body.minutes || 120,
        part: body.part || 1
      });
      return sendJson(res, 200, result);
    }

    if (path === "/api/actions/sc/seo" && method === "POST") {
      const body = await readBody(req);
      if (!body.book) return sendJson(res, 400, { ok: false, error: "book parameter required" });
      const result = generateSeoMetadata({
        workspaceRoot,
        book: body.book,
        minutes: body.minutes || 120,
        part: body.part || 1
      });
      return sendJson(res, 200, result);
    }

    if (path === "/api/actions/sc/script-text" && method === "GET") {
      const book = url.searchParams.get("book");
      if (!book) return sendJson(res, 400, { ok: false, error: "book required" });
      const minutes = Number(url.searchParams.get("minutes") || 120);
      const part = Number(url.searchParams.get("part") || 1);
      return sendJson(res, 200, readScriptText({ workspaceRoot, book, minutes, part }));
    }

    if (path === "/api/actions/sc/pipeline-status" && method === "GET") {
      const book = url.searchParams.get("book");
      if (!book) return sendJson(res, 400, { ok: false, error: "book required" });
      const minutes = Number(url.searchParams.get("minutes") || 120);
      const part = Number(url.searchParams.get("part") || 1);
      return sendJson(res, 200, pipelineStatus({ workspaceRoot, book, minutes, part }));
    }

    if (path === "/api/actions/sc/dry-run" && method === "POST") {
      const body = await readBody(req);
      if (!body.book) return sendJson(res, 400, { ok: false, error: "book required" });
      return sendJson(res, 200, startDryRun({
        workspaceRoot,
        book: body.book,
        minutes: body.minutes || 120,
        part: body.part || 1,
        authorDeath: body.authorDeath ?? undefined,
        firstPub: body.firstPub ?? undefined,
        engine: body.engine || null
      }));
    }

    if (path === "/api/actions/sc/estimate" && method === "GET") {
      const book = url.searchParams.get("book");
      if (!book) return sendJson(res, 400, { ok: false, error: "book required" });
      const minutes = Number(url.searchParams.get("minutes") || 120);
      const part = Number(url.searchParams.get("part") || 1);
      return sendJson(res, 200, readRunEstimate({ workspaceRoot, book, minutes, part }));
    }

    if (path === "/api/actions/sc/preview" && method === "POST") {
      const body = await readBody(req);
      if (!body.book) return sendJson(res, 400, { ok: false, error: "book required" });
      const result = buildAudioPreview({
        workspaceRoot,
        book: body.book,
        minutes: body.minutes || 120,
        part: body.part || 1,
        seconds: Number(body.seconds) || 90
      });
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (path === "/api/actions/sc/image-prompts" && method === "POST") {
      const body = await readBody(req);
      if (!body.book) return sendJson(res, 400, { ok: false, error: "book required" });
      return sendJson(res, 200, startImagePrompts({
        workspaceRoot, book: body.book, minutes: body.minutes || 120, part: body.part || 1,
        holdSeconds: body.holdSeconds || null
      }));
    }

    if (path === "/api/actions/sc/image-generate" && method === "POST") {
      const body = await readBody(req);
      if (!body.book) return sendJson(res, 400, { ok: false, error: "book required" });
      return sendJson(res, 200, startImageGenerate({
        workspaceRoot, book: body.book, minutes: body.minutes || 120, part: body.part || 1,
        only: Array.isArray(body.only) ? body.only : null
      }));
    }

    if (path === "/api/actions/sc/image-list" && method === "GET") {
      const book = url.searchParams.get("book");
      if (!book) return sendJson(res, 400, { ok: false, error: "book required" });
      const minutes = Number(url.searchParams.get("minutes") || 120);
      const part = Number(url.searchParams.get("part") || 1);
      return sendJson(res, 200, listChapterImages({ workspaceRoot, book, minutes, part }));
    }

    if (path === "/api/actions/sc/image-file" && method === "GET") {
      const book = url.searchParams.get("book");
      const slotId = url.searchParams.get("slot");
      if (!book || !slotId) return sendJson(res, 400, { ok: false, error: "book and slot required" });
      const filePath = resolveChapterImagePath({
        workspaceRoot, book,
        minutes: Number(url.searchParams.get("minutes") || 120),
        part: Number(url.searchParams.get("part") || 1),
        slotId
      });
      if (!filePath) return sendJson(res, 404, { ok: false, error: "image not found" });
      const ext = extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "image/png", "Cache-Control": "no-store" });
      return res.end(readFileSync(filePath));
    }

    if (path === "/api/actions/sc/audio-list" && method === "GET") {
      const book = url.searchParams.get("book");
      if (!book) return sendJson(res, 400, { ok: false, error: "book required" });
      const minutes = Number(url.searchParams.get("minutes") || 120);
      const part = Number(url.searchParams.get("part") || 1);
      return sendJson(res, 200, listGeneratedAudio({ workspaceRoot, book, minutes, part }));
    }

    if (path === "/api/actions/sc/audio-file" && method === "GET") {
      const book = url.searchParams.get("book");
      const minutes = Number(url.searchParams.get("minutes") || 120);
      const part = Number(url.searchParams.get("part") || 1);
      const file = url.searchParams.get("file") || "";
      if (!book || !file) return sendJson(res, 400, { ok: false, error: "book and file required" });
      const dir = join(workspaceRoot, "exports", `sleep-classics-${book}-${minutes}min-part${part}`);
      const normDir = resolve(dir).toLowerCase();
      const filePath = resolve(join(dir, file));
      if (!filePath.toLowerCase().startsWith(normDir) || !existsSync(filePath)) {
        return sendJson(res, 404, { ok: false, error: "audio file not found" });
      }
      res.writeHead(200, { "Content-Type": "audio/wav", "Cache-Control": "no-store" });
      res.end(readFileSync(filePath));
      return;
    }

    // static
    if (method === "GET" && serveStatic(req, res, path)) return;

    sendJson(res, 404, { ok: false, error: "not found" });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message, code: err.code || null });
  }
});

server.listen(PORT, HOST, () => {
  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify(
      {
        ok: true,
        service: "yadam-dashboard",
        url: `http://${HOST}:${PORT}/`,
        workspaceRoot
      },
      null,
      2
    )
  );
});
