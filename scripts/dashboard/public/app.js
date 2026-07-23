const $ = (sel) => document.querySelector(sel);
const logEl = $("#log");
const jobList = $("#jobList");
const statusBar = $("#statusBar");

let bootstrap = null;
let selectedJobId = null;
let detail = null;

function log(msg, obj) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  const extra = obj !== undefined ? "\n" + JSON.stringify(obj, null, 2) : "";
  logEl.textContent = line + extra + "\n" + logEl.textContent;
}

function statusChip(status) {
  if (!status) return "";
  if (status === "completed" || status === "pass") return "good";
  if (status === "needs_review" || status === "awaiting_approval") return "warn";
  if (status === "failed" || status === "cancelled") return "bad";
  return "";
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...opts
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { data, status: res.status });
  return data;
}

function renderStatusBar() {
  if (!bootstrap) return;
  const c = bootstrap.capcutRuntime || {};
  statusBar.innerHTML = `
    <strong>jobs</strong> ${bootstrap.jobCount}
    · <strong>image</strong> ${bootstrap.imageProvider || "?"}
    · <strong>delivery</strong> ${bootstrap.deliveryMode || "?"}
    · <strong>comfy</strong> ${String(bootstrap.comfyuiEnabled)}
    · <strong>pycapcut</strong> ${c.python ? "ready" : "missing"}
    · <strong>drafts</strong> ${c.draftsDir ? "ok" : "n/a"}
    · <span class="muted">${bootstrap.exportsRoot || ""}</span>
  `;
}

function renderJobs() {
  const jobs = bootstrap?.jobs || [];
  $("#jobCount").textContent = String(jobs.length);
  jobList.innerHTML = "";
  for (const j of jobs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "job-item" + (j.jobId === selectedJobId ? " active" : "");
    const cap = j.capcut?.hasHandoff
      ? `<span class="chip good">capcut</span>`
      : `<span class="chip">no-handoff</span>`;
    const typeChip = j.isSmokeJob
      ? `<span class="chip">smoke test</span>`
      : `<span class="chip good">production</span>`;
    const st = `<span class="chip ${statusChip(j.status)}">${j.status || "?"}</span>`;
    btn.innerHTML = `
      <div class="id">${escapeHtml(j.jobId)}</div>
      <div class="meta">${st} ${typeChip} ${cap}
        ${j.deliveryMode ? `<span class="chip">${escapeHtml(j.deliveryMode)}</span>` : ""}
        ${j.lastStage ? escapeHtml(j.lastStage) : ""}
      </div>`;
    btn.addEventListener("click", () => selectJob(j.jobId));
    jobList.appendChild(btn);
  }
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function setDl(el, rows) {
  el.innerHTML = rows
    .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${v == null || v === "" ? "—" : escapeHtml(String(v))}</dd>`)
    .join("");
}

function renderDetail() {
  if (!detail) {
    $("#detailEmpty").classList.remove("hidden");
    $("#detailBody").classList.add("hidden");
    return;
  }
  $("#detailEmpty").classList.add("hidden");
  $("#detailBody").classList.remove("hidden");
  $("#detailTitle").textContent = detail.jobId;

  setDl($("#detailMeta"), [
    ["status", detail.status],
    ["last stage", detail.lastStage],
    ["last to", detail.lastTo],
    ["last at", detail.lastAt],
    ["profile", detail.profileId],
    ["minutes", detail.targetMinutes],
    ["source", detail.source],
    ["delivery", detail.deliveryMode],
    ["jobDir", detail.jobDir]
  ]);

  setDl($("#detailCapcut"), [
    ["handoff", detail.capcut?.hasHandoff ? "yes" : "no"],
    ["draftName", detail.capcut?.draftName],
    ["draft exists", detail.capcut?.draftExists ? "yes" : "no"],
    ["finalDraftDir", detail.capcut?.finalDraftDir],
    ["duration", detail.capcut?.durationSeconds],
    ["clips", detail.capcut?.clipCount]
  ]);

  const files = detail.files || {};
  $("#detailFiles").innerHTML = Object.entries(files)
    .map(([k, v]) => `<li class="${v ? "yes" : "no"}">${escapeHtml(k)}: ${v ? "yes" : "no"}</li>`)
    .join("");

  const hist = detail.recentHistory || [];
  $("#historyBody").innerHTML = hist
    .slice()
    .reverse()
    .map(
      h =>
        `<tr><td>${escapeHtml(h.stage || "")}</td><td>${escapeHtml(h.to || "")}</td><td>${escapeHtml(h.at || "")}</td></tr>`
    )
    .join("");

  $("#detailJson").textContent = JSON.stringify(
    {
      gates: detail.gates,
      final: detail.final,
      promote: detail.promote,
      validation: detail.validation,
      approvals: detail.approvals
    },
    null,
    2
  );

  const a = detail.approvals || {};
  if (a.approval1ArtifactSetHash) $("#inpHash1").value = a.approval1ArtifactSetHash;
  if (a.approval2ArtifactSetHash) $("#inpHash2").value = a.approval2ArtifactSetHash;
  if (a.conceptOptionIds?.length && !$("#inpConcept").value) {
    $("#inpConcept").value = a.conceptOptionIds[0];
  }
  if (a.thumbnailCopyIds?.length && !$("#inpCopy").value) {
    $("#inpCopy").value = a.thumbnailCopyIds[0];
  }
  $("#gateHints").textContent = [
    a.conceptOptionIds?.length ? `concepts: ${a.conceptOptionIds.join(", ")}` : null,
    a.thumbnailCopyIds?.length ? `copies: ${a.thumbnailCopyIds.join(", ")}` : null
  ]
    .filter(Boolean)
    .join(" · ");
}

async function pipeline(action, extra = {}) {
  if (!detail?.jobDir) {
    log("select a job first");
    return;
  }
  log(`pipeline ${action}…`);
  const r = await api("/api/actions/pipeline", {
    method: "POST",
    body: JSON.stringify({ action, job: detail.jobDir, ...extra })
  });
  log(`pipeline ${action}`, r.result || r);
  await selectJob(detail.jobId);
  await refresh();
}

async function refresh() {
  bootstrap = await api("/api/bootstrap");
  renderStatusBar();
  renderJobs();
  if (selectedJobId) {
    await selectJob(selectedJobId);
  } else if (bootstrap.jobs && bootstrap.jobs.length > 0) {
    const targetJob = bootstrap.jobs.find(j => !j.isSmokeJob) || bootstrap.jobs[0];
    await selectJob(targetJob.jobId);
  }
  log("refreshed", { jobs: bootstrap.jobCount });
}

async function selectJob(jobId) {
  selectedJobId = jobId;
  renderJobs();
  detail = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
  $("#tabNav").classList.remove("hidden");
  renderDetail();
  await loadInspectTarget("all");
}

let activeTab = "summary";

async function loadInspectTarget(target = "all") {
  if (!selectedJobId) return;
  try {
    const res = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/inspect?target=${target}`);
    renderTabSummary(res);
    renderTabScript(res);
    renderTabCharacters(res);
    renderTabScenes(res);
  } catch (err) {
    log("inspect error: " + err.message);
  }
}

function renderTabSummary(res) {
  const hints = res.stageHints || {};
  const missing = res.missingArtifacts || [];
  $("#summaryOverview").innerHTML = `
    <div style="margin-bottom:0.75rem;">
      <span class="chip ${statusChip(res.status)}">${escapeHtml(res.status)}</span>
      <strong>Job:</strong> ${escapeHtml(res.jobId)}
    </div>
    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 0.5rem; margin-bottom: 0.75rem;">
      <div style="background:var(--chip); padding:0.5rem; border-radius:6px; border:1px solid var(--border)">
        <strong>Script:</strong> ${hints.hasScript ? '✅ OK' : '❌ Missing'}
      </div>
      <div style="background:var(--chip); padding:0.5rem; border-radius:6px; border:1px solid var(--border)">
        <strong>Story Bible:</strong> ${hints.hasStoryBible ? '✅ OK' : '❌ Missing'}
      </div>
      <div style="background:var(--chip); padding:0.5rem; border-radius:6px; border:1px solid var(--border)">
        <strong>Ref Set:</strong> ${hints.hasReferenceSet ? '✅ OK' : '❌ Missing'}
      </div>
      <div style="background:var(--chip); padding:0.5rem; border-radius:6px; border:1px solid var(--border)">
        <strong>Flow Prompts:</strong> ${hints.hasCompiledPrompts ? '✅ OK' : '❌ Missing'}
      </div>
    </div>
    ${missing.length ? `<p class="muted">누락 아티팩트: ${missing.map(escapeHtml).join(', ')}</p>` : '<p class="muted">모든 주요 산출물 존재</p>'}
  `;
}

function renderTabScript(res) {
  const sc = res.script;
  if (!sc) {
    $("#scriptFinalText").textContent = "대본 산출물이 아직 생성되지 않았습니다.";
    $("#scriptScenesTable").innerHTML = "<tr><td colspan='3'>데이터 없음</td></tr>";
    return;
  }
  $("#scriptFinalText").textContent = sc.finalText || "원문 없음";
  $("#scriptScenesTable").innerHTML = (sc.scenes || []).map(s => `
    <tr>
      <td>${escapeHtml(s.sceneId)}</td>
      <td><span class="chip">${escapeHtml(s.speakerType)}</span></td>
      <td>${escapeHtml(s.sourceText)}</td>
    </tr>
  `).join("") || "<tr><td colspan='3'>씬 없음</td></tr>";
}

function renderTabCharacters(res) {
  const ch = res.characters;
  const grid = $("#characterListGrid");
  if (!ch || !ch.list || !ch.list.length) {
    grid.innerHTML = "<p class='muted'>캐릭터 산출물이 아직 생성되지 않았습니다.</p>";
    return;
  }
  grid.innerHTML = ch.list.map(c => {
    const imgUrl = c.primaryPath ? `/api/jobs/${encodeURIComponent(selectedJobId)}/file?path=${encodeURIComponent(c.primaryPath)}` : '';
    const imgTag = imgUrl ? `<img src="${imgUrl}" alt="${escapeHtml(c.name)}" onerror="this.style.display='none'"/>` : '<div style="width:80px;height:80px;background:#111;border-radius:8px"></div>';
    const appAnchors = (c.appearanceAnchors || []).map(a => `<span class="tag">${escapeHtml(a)}</span>`).join('');
    const wardAnchors = (c.wardrobeAnchors || []).map(w => `<span class="tag">${escapeHtml(w)}</span>`).join('');
    return `
      <div class="char-card">
        ${imgTag}
        <div class="char-info">
          <h4>${escapeHtml(c.name)} (${escapeHtml(c.englishName)})</h4>
          <p>${escapeHtml(c.gender)} · ${escapeHtml(c.description || '설명 없음')}</p>
          <div class="tag-cloud">${appAnchors} ${wardAnchors}</div>
        </div>
      </div>
    `;
  }).join("");
}

function renderTabScenes(res) {
  const sc = res.scenes;
  const acc = $("#scenesListAccordion");
  if (!sc || !sc.slots || !sc.slots.length) {
    acc.innerHTML = "<p class='muted'>장면 컴파일 프롬프트가 아직 생성되지 않았습니다.</p>";
    return;
  }
  acc.innerHTML = sc.slots.map(s => {
    const cast = (s.castOnFrame || []).map(c => c.characterId).join(', ') || '없음';
    return `
      <div class="acc-item">
        <div class="acc-head">
          <span>Visual Slot [${escapeHtml(s.visualSlotId)}]</span>
          <span style="font-weight:normal;color:var(--muted)">Cast: ${escapeHtml(cast)}</span>
        </div>
        <div class="acc-prompt">${escapeHtml(s.positivePrompt || '프롬프트 없음')}</div>
      </div>
    `;
  }).join("");
}

document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    const tab = btn.getAttribute("data-tab");
    activeTab = tab;
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    document.querySelectorAll(".tab-content").forEach(tc => tc.classList.add("hidden"));
    
    if (tab === "summary") $("#tabSummary").classList.remove("hidden");
    if (tab === "script") $("#tabScript").classList.remove("hidden");
    if (tab === "characters") $("#tabCharacters").classList.remove("hidden");
    if (tab === "scenes") $("#tabScenes").classList.remove("hidden");
    if (tab === "ops") $("#tabOps").classList.remove("hidden");

    if (["summary", "script", "characters", "scenes"].includes(tab)) {
      loadInspectTarget(tab);
    }
  });
});

function withBusy(btn, fn) {
  return async () => {
    btn.disabled = true;
    try {
      await fn();
    } catch (err) {
      log("error: " + err.message, err.data || null);
    } finally {
      btn.disabled = false;
    }
  };
}

$("#btnRefresh").addEventListener(
  "click",
  withBusy($("#btnRefresh"), async () => {
    await refresh();
  })
);

$("#btnPreflight").addEventListener(
  "click",
  withBusy($("#btnPreflight"), async () => {
    log("preflight running…");
    const r = await api("/api/preflight", { method: "POST", body: "{}" });
    log("preflight done", r);
  })
);

$("#btnSmokeDry").addEventListener(
  "click",
  withBusy($("#btnSmokeDry"), async () => {
    log("capcut smoke (dry-run)…");
    const r = await api("/api/actions/capcut-smoke", {
      method: "POST",
      body: JSON.stringify({ live: false })
    });
    log("capcut smoke result", r.summary || r);
    await refresh();
    if (r.summary?.jobId) await selectJob(r.summary.jobId);
  })
);

$("#btnSmokeLive").addEventListener(
  "click",
  withBusy($("#btnSmokeLive"), async () => {
    if (!confirm("CapCut drafts 폴더에 실제 draft를 생성합니다. 계속할까요?")) return;
    log("capcut smoke LIVE…");
    const r = await api("/api/actions/capcut-smoke", {
      method: "POST",
      body: JSON.stringify({ live: true })
    });
    log("capcut live result", r.summary || r);
    await refresh();
    if (r.summary?.jobId) await selectJob(r.summary.jobId);
  })
);

$("#btnOpenCapCut").addEventListener(
  "click",
  withBusy($("#btnOpenCapCut"), async () => {
    const r = await api("/api/actions/open-capcut", {
      method: "POST",
      body: JSON.stringify({ finalDraftDir: detail?.capcut?.finalDraftDir || null })
    });
    log("open capcut", r);
  })
);

$("#btnFullSmoke").addEventListener(
  "click",
  withBusy($("#btnFullSmoke"), async () => {
    log("full mock smoke…");
    const r = await api("/api/actions/full-smoke", {
      method: "POST",
      body: JSON.stringify({ live: false, provider: "mock" })
    });
    log("full smoke", r.summary || r);
    await refresh();
    if (r.summary?.jobId) await selectJob(r.summary.jobId);
  })
);

$("#btnRun").addEventListener("click", withBusy($("#btnRun"), () => pipeline("run")));
$("#btnResume").addEventListener("click", withBusy($("#btnResume"), () => pipeline("resume")));
$("#btnCancel").addEventListener(
  "click",
  withBusy($("#btnCancel"), async () => {
    if (!confirm("Cancel this job?")) return;
    await pipeline("cancel");
  })
);
$("#btnStatus").addEventListener("click", withBusy($("#btnStatus"), () => pipeline("status")));
$("#btnSelectConcept").addEventListener(
  "click",
  withBusy($("#btnSelectConcept"), () =>
    pipeline("select-concept", { option: $("#inpConcept").value, note: "dashboard" })
  )
);
$("#btnApprove1").addEventListener(
  "click",
  withBusy($("#btnApprove1"), () =>
    pipeline("approve-concept", {
      artifactSetHash: $("#inpHash1").value,
      note: "dashboard"
    })
  )
);
$("#btnSelectCopy").addEventListener(
  "click",
  withBusy($("#btnSelectCopy"), () =>
    pipeline("select-thumbnail-copy", { copy: $("#inpCopy").value })
  )
);
$("#btnApprove2").addEventListener(
  "click",
  withBusy($("#btnApprove2"), () =>
    pipeline("approve-production", {
      artifactSetHash: $("#inpHash2").value,
      note: "dashboard"
    })
  )
);

async function reveal(path) {
  if (!path) {
    log("no path");
    return;
  }
  const r = await api("/api/actions/reveal", {
    method: "POST",
    body: JSON.stringify({ path })
  });
  log("reveal", r);
}

$("#btnRevealJob").addEventListener("click", () => reveal(detail?.jobDir));
$("#btnRevealHandoff").addEventListener("click", () => {
  if (!detail?.jobDir) return;
  reveal(detail.jobDir.replace(/\\/g, "/") + "/capcut-handoff");
});
$("#btnRevealDraft").addEventListener("click", () => reveal(detail?.capcut?.finalDraftDir));

refresh().catch(err => {
  statusBar.textContent = "대시보드 API 연결 실패: " + err.message;
  log("bootstrap failed", { message: err.message });
});
