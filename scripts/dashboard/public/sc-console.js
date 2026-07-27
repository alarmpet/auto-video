// Sleep Classics operating console (front-end).
// Engine selection + click-driven per-step actions with progress polling.
// No auto-cascade between steps (token saving).

import { showToast, updateToast } from "/toast.js";

const $ = id => document.getElementById(id);
const scLog = $("scLog");
function log(msg) {
  const ts = new Date().toLocaleTimeString();
  scLog.textContent = `[${ts}] ${msg}\n` + scLog.textContent;
}
function setLog(text) { scLog.textContent = text; }

function currentJob() {
  return {
    book: $("scBook").value.trim(),
    minutes: parseInt($("scMinutes").value, 10) || 120,
    part: parseInt($("scPart").value, 10) || 1
  };
}

// ---- Step checklist ----
// scriptStatus existed but nothing rendered it, so every button had to be clicked to
// discover it was too early. This reads the real artifacts for the selected book/part.
async function refreshSteps() {
  const { book, minutes, part } = currentJob();
  const boxes = [...document.querySelectorAll(".sc-step")];
  if (!book) {
    boxes.forEach(el => {
      el.className = "sc-step";
      el.querySelector(".mark").textContent = "⬜";
      el.querySelector(".detail").textContent = "도서 미선택";
    });
    return null;
  }

  const st = await api(`/api/actions/sc/pipeline-status?book=${encodeURIComponent(book)}&minutes=${minutes}&part=${part}`);
  if (!st.ok) return null;

  for (const el of boxes) {
    const step = st.steps[el.dataset.step];
    const isNext = st.nextStep === el.dataset.step;
    const problem = (step.failedScenes || 0) > 0;
    el.className = `sc-step${step.done ? " done" : ""}${isNext ? " next" : ""}${problem ? " problem" : ""}`;
    el.querySelector(".mark").textContent = problem ? "⚠️" : step.done ? "✅" : isNext ? "▶️" : "⬜";
    el.querySelector(".detail").textContent = step.detail;
  }
  return st;
}

async function api(path, opts) {
  const res = await fetch(path, opts);
  return res.json();
}

// Brief visual "click registered" feedback + toast, independent of network round-trip.
function flashClick(btn) {
  if (!btn) return;
  btn.classList.add("btn-clicked");
  setTimeout(() => btn.classList.remove("btn-clicked"), 150);
}
function wireActionFeedback(btnId, toastId, title) {
  const btn = $(btnId);
  if (!btn) return;
  btn.addEventListener("click", () => {
    flashClick(btn);
    showToast({ id: toastId, title, status: "pending" });
  });
}

// ---- Engine bar ----
async function loadEngines() {
  const d = await api("/api/engines");
  const sel = $("scEngine");
  sel.innerHTML = "";
  for (const e of d.engines) {
    const opt = document.createElement("option");
    opt.value = e.id;
    opt.textContent = `${e.id}${e.installed ? "" : " (미설치)"}`;
    opt.disabled = !e.installed;
    if (e.id === d.selected) opt.selected = true;
    sel.appendChild(opt);
  }
  $("scEngineBadges").textContent = d.engines
    .filter(e => e.installed)
    .map(e => `${e.id.replace("-cli", "")} ${(e.version || "").split(" ")[0]}`)
    .join(" · ");
  log(`엔진: 현재=${d.selected} (전역 기본=${d.globalDefault})`);
}

$("scEngine").addEventListener("change", async () => {
  const engineId = $("scEngine").value;
  const scope = document.querySelector('input[name="scScope"]:checked').value;
  const r = await api("/api/engines/select", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ engineId, scope })
  });
  if (r.ok) log(`엔진 선택: ${engineId} (${scope === "global" ? "전역 영속" : "세션"})`);
  else log(`엔진 선택 실패: ${r.error}`);
});

// ---- 1) 도서 추천 ----
let scRecOffset = 0;
// Page size is operator-selectable: 79 books at 5 per page was a lot of clicking.
let scRecLimit = 10;

async function fetchRecommendations() {
  const category = $("scCategorySelect").value;
  const query = $("scSearchInput").value.trim();
  log(`도서 추천 불러오는 중… (페이지 ${Math.floor(scRecOffset / scRecLimit) + 1}, 카테고리=${category})`);
  
  const targetMinutes = Number($("scMinutes").value) || 120;
  const d = await api("/api/actions/sc/recommend", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ offset: scRecOffset, limit: scRecLimit, category, query, targetMinutes })
  });

  const box = $("scBookList");
  box.innerHTML = "";
  if (!d.books || d.books.length === 0) {
    box.innerHTML = "<p class='muted' style='font-size:12px;padding:8px;'>조건에 일치하는 추천 도서가 없습니다.</p>";
  } else {
    for (const b of d.books) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;gap:6px;align-items:center;padding:4px 0;border-bottom:1px solid #223;";
      const okColor = b.clearance === "ACCEPT" ? "#3fb950" : b.clearance === "REVIEW" ? "#d29922" : "#f85149";
      const modeBadge = b.mode === "faithful-single" ? "완독" : "축약완결";
      const hint = b.voiceModeHint;
      const voiceBadge = hint
        ? (hint.recommend === "multi"
            ? `<span class="muted" style="font-size:11px;color:#e3b341;" title="원문 기준 사전 추정 (대사 비중 ${(hint.dialogueRatio * 100).toFixed(1)}%)">🎭 다중성우 예상</span>`
            : `<span class="muted" style="font-size:11px;" title="원문 기준 사전 추정">🎙️ 단일 내레이터 예상</span>`)
        : "";
      // A book longer than the target runtime is serialised: say so, because only the part
      // you pick gets generated and the rest of the book is simply not produced.
      const parts = b.estParts || 1;
      const partsBadge = parts > 1
        ? `<span style="font-size:11px;color:#e3b341;" title="이 책 전체는 약 ${b.estMinutes}분 분량입니다. 한 번 실행하면 선택한 1개 파트만 생성됩니다.">📚 ${parts}파트</span>`
        : "";
      row.innerHTML = `<span style="color:${okColor};font-size:11px;">${b.clearance}</span>
        <span style="flex:1;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${b.title}">${b.title}</span>
        <span class="muted" style="font-size:11px;">[${modeBadge}] ~${b.estMinutes || 120}분</span>
        ${partsBadge}
        ${voiceBadge}`;
      const btn = document.createElement("button");
      btn.className = "secondary";
      btn.textContent = "이 도서로";
      btn.style.fontSize = "11px";
      btn.style.padding = "2px 6px";
      btn.disabled = b.clearance !== "ACCEPT";
      btn.addEventListener("click", () => {
        $("scBook").value = b.bookId;
        if (b.authorDeath != null) $("scAuthorDeath").value = b.authorDeath;
        if (b.firstPub != null) $("scFirstPub").value = b.firstPub;
        log(`도서 선택: ${b.title} (${b.bookId})`);
        const partInput = $("scPart");
        partInput.max = String(parts);
        if (Number(partInput.value) > parts) partInput.value = "1";
        $("scPartHint").textContent = parts > 1 ? `1~${parts} 선택` : "단일 완결";
        refreshSteps();
        $("scEstimateBox").style.display = "none";
        if (parts > 1) {
          log(`⚠ 이 책 전체는 약 ${b.estMinutes}분이라 ${parts}개 파트로 나뉩니다. 한 번 실행하면 Part 입력란의 파트 1개(${$("scMinutes").value}분)만 생성됩니다 — 나머지는 Part를 바꿔 다시 실행하세요.`);
        }
        // Pre-generation hint: only nudges the *display* while mode stays "auto" —
        // the actual decision is still recomputed for real after adaptation (§7).
        const voiceModeSel = $("scVoiceMode");
        if (voiceModeSel && voiceModeSel.value === "auto" && hint) {
          log(`성우 모드 사전 힌트: ${hint.recommend === "multi" ? "다중 성우 예상" : "단일 내레이터 예상"} (원문 대사 비중 ${(hint.dialogueRatio * 100).toFixed(1)}%, 실제 판정은 대본 생성 후 확정)`);
        }
      });
      row.appendChild(btn);
      box.appendChild(row);
    }
  }

  // Update Pagination Controls
  const total = d.totalCount || 0;
  const currentPage = Math.floor(scRecOffset / scRecLimit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / scRecLimit));
  $("scPageInfo").textContent = `${currentPage} / ${totalPages} 페이지 (${total}권)`;
  $("scPrevBtn").disabled = scRecOffset === 0;
  $("scNextBtn").disabled = !d.hasMore;

  log(`추천 ${d.books.length}권 표출 (총 ${total}권 중 ${scRecOffset + 1}~${scRecOffset + d.books.length}번째)`);
}

$("scBtnRecommend").addEventListener("click", () => {
  scRecOffset = 0;
  fetchRecommendations();
});

$("scCategorySelect").addEventListener("change", () => {
  scRecOffset = 0;
  fetchRecommendations();
});

$("scRecLimitSelect").addEventListener("change", () => {
  scRecLimit = Number($("scRecLimitSelect").value) || 10;
  scRecOffset = 0;
  fetchRecommendations();
});

$("scSearchInput").addEventListener("keydown", e => {
  if (e.key === "Enter") {
    scRecOffset = 0;
    fetchRecommendations();
  }
});

$("scPrevBtn").addEventListener("click", () => {
  if (scRecOffset >= scRecLimit) {
    scRecOffset -= scRecLimit;
    fetchRecommendations();
  }
});

$("scNextBtn").addEventListener("click", () => {
  scRecOffset += scRecLimit;
  fetchRecommendations();
});

// ---- Task polling ----
let pollTimer = null;

/** TTS already prints `Progress: 120/431 scenes (28%)`; turn it into a bar plus an ETA. */
function updateProgressFromLog(logTail, startedAt) {
  const matches = [...String(logTail).matchAll(/Progress:\s*(\d+)\/(\d+)\s*scenes/g)];
  const box = $("scProgressBox");
  if (matches.length === 0) { box.style.display = "none"; return; }

  const [, doneStr, totalStr] = matches[matches.length - 1];
  const done = Number(doneStr);
  const total = Number(totalStr);
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  box.style.display = "block";
  $("scProgressFill").style.width = `${pct}%`;

  const elapsedSec = (Date.now() - startedAt) / 1000;
  let eta = "";
  if (done > 0 && done < total && elapsedSec > 5) {
    const remaining = Math.round((elapsedSec / done) * (total - done));
    eta = ` · 남은 시간 약 ${remaining >= 60 ? `${Math.round(remaining / 60)}분` : `${remaining}초`}`;
  }
  $("scProgressLabel").textContent = `${done}/${total} 씬 (${pct}%)${eta}`;
}

function pollTask(taskId, label) {
  if (pollTimer) clearInterval(pollTimer);
  const startedAt = Date.now();
  $("scTaskStatus").textContent = "running";
  showToast({ id: taskId, title: `${label} 진행중…`, status: "running" });
  pollTimer = setInterval(async () => {
    const t = await api(`/api/actions/sc/status?id=${encodeURIComponent(taskId)}`);
    if (!t.ok) { clearInterval(pollTimer); return; }
    // Preserve the reader's scroll position: only pin to the bottom when already there.
    const wasAtBottom = scLog.scrollTop + scLog.clientHeight >= scLog.scrollHeight - 8;
    setLog(`[${label}] ${t.status}\n\n${t.logTail}`);
    if (wasAtBottom) scLog.scrollTop = scLog.scrollHeight;
    updateProgressFromLog(t.logTail, startedAt);
    $("scTaskStatus").textContent = t.status;
    if (t.status !== "running") {
      clearInterval(pollTimer);
      const ok = t.status === "done";
      log(`${label} ${ok ? "완료 ✅" : "실패 ❌ (code " + t.code + ")"}`);
      updateToast(taskId, { title: `${label} ${ok ? "완료" : "실패"}`, status: ok ? "done" : "failed" });
      $("scProgressBox").style.display = "none";
      refreshSteps();
      if (ok && (label === "음성 합성" || label === "영상 조립")) loadAudioPreview();
      if (ok && label === "사전 견적") showEstimate();
      if (ok && label.startsWith("이미지") || ok && label.startsWith("Flow")) loadChapterImages();
    }
  }, 2000);
}

// ---- 사전 견적 (무료 dry run) ----
async function showEstimate() {
  const { book, minutes, part } = currentJob();
  const e = await api(`/api/actions/sc/estimate?book=${encodeURIComponent(book)}&minutes=${minutes}&part=${part}`);
  const box = $("scEstimateBox");
  box.style.display = "block";
  if (!e.ok) { box.textContent = e.error; return; }
  box.innerHTML = `책 전체 약 <b>${e.bookEstMinutes}분</b> → <b>${e.totalParts}파트</b> 중 <b>${e.part}파트</b> 실행 예정<br>`
    + `이 파트 챕터 <b>${e.chaptersInPart}개</b> · 이미 캐시됨 <b>${e.cachedChapters}개</b> · 새로 생성 <b>${e.chaptersToGenerate}개</b><br>`
    + `➜ 이번 실행의 LLM 호출: <b>${e.llmCalls}회</b>${e.introCached ? " (인트로 캐시 적중)" : " (인트로 1회 포함)"}`;
}

$("scBtnEstimate").addEventListener("click", async () => {
  const { book, minutes, part } = currentJob();
  if (!book) { showToast({ id: "sc-est", title: "도서를 먼저 선택하세요", status: "failed" }); return; }
  log("사전 견적 실행 중… (PD 판정 + 챕터 분할만, LLM 호출 0회)");
  const r = await api("/api/actions/sc/dry-run", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      book, minutes, part,
      authorDeath: $("scAuthorDeath").value ? Number($("scAuthorDeath").value) : null,
      firstPub: $("scFirstPub").value ? Number($("scFirstPub").value) : null,
      engine: $("scEngine").value
    })
  });
  if (r.taskId) pollTask(r.taskId, "사전 견적");
  else log(`사전 견적 실패: ${r.error}`);
});

// ---- 2) 대본 생성 ----
$("scBtnScript").addEventListener("click", async () => {
  const book = $("scBook").value.trim() || "gutenberg-1342";
  if (!$("scBook").value.trim()) $("scBook").value = book;
  const partNum = Math.max(1, Number($("scPart").value || 1));
  const body = {
    book,
    minutes: Number($("scMinutes").value || 120),
    part: partNum,
    authorDeath: $("scAuthorDeath").value ? Number($("scAuthorDeath").value) : null,
    firstPub: $("scFirstPub").value ? Number($("scFirstPub").value) : null,
    engine: $("scEngine").value,
    voiceMode: $("scVoiceMode") ? $("scVoiceMode").value : "auto"
  };
  log(`대본 생성 시작: ${book} ${body.minutes}분 (엔진 ${body.engine})`);
  const r = await api("/api/actions/sc/script", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  if (r.ok) pollTask(r.taskId, "대본 생성");
  else log(`실패: ${r.error}`);
});

// ---- 3) 음성 ----
$("scBtnTtsServer").addEventListener("click", async () => {
  const btn = $("scBtnTtsServer");
  // The server answers only once /health is up (model load can take tens of seconds), so
  // lock the button for the whole round-trip instead of letting it be clicked repeatedly.
  btn.disabled = true;
  log("Supertonic 서버 기동 요청… (/health 준비까지 최대 90초)");
  showToast({ id: "sc-tts-server", title: "Supertonic 기동 중… (모델 로드 대기)", status: "running" });
  try {
    const r = await api("/api/actions/sc/tts-server", { method: "POST" });
    if (r.ok) {
      const how = r.alreadyRunning ? "이미 기동되어 있음" : `기동 완료 (pid ${r.pid})`;
      log(`Supertonic 준비됨 — ${how} @ ${r.baseUrl}`);
      updateToast("sc-tts-server", { title: `Supertonic 준비됨 (${how})`, status: "done" });
    } else {
      log(`Supertonic 기동 실패: ${r.error}${r.logTail ? `\n${r.logTail}` : ""}`);
      updateToast("sc-tts-server", { title: `Supertonic 기동 실패: ${r.error}`, status: "failed" });
    }
  } finally {
    btn.disabled = false;
  }
});
$("scBtnTts").addEventListener("click", async () => {
  const { book, minutes, part } = currentJob();
  const force = $("scTtsForce").checked;
  log(force ? "음성 합성 요청… (전체 재합성)" : "음성 합성 요청… (변경된 씬만 합성)");
  const r = await api("/api/actions/sc/tts", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ book, minutes, part, force })
  });
  if (r.taskId) pollTask(r.taskId, "음성 합성");
  else log(r.ok ? JSON.stringify(r) : `보류: ${r.error}`);
});

// 90초 미리듣기: 성우/속도 판단을 위해 수백 개 씬 조각을 넘겨볼 필요가 없도록.
$("scBtnPreview").addEventListener("click", async () => {
  const { book, minutes, part } = currentJob();
  if (!book) { showToast({ id: "sc-preview", title: "도서를 먼저 선택하세요", status: "failed" }); return; }
  showToast({ id: "sc-preview", title: "90초 미리듣기 생성 중…", status: "running" });
  const r = await api("/api/actions/sc/preview", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ book, minutes, part, seconds: 90 })
  });
  if (!r.ok) {
    log(`미리듣기 실패: ${r.error}`);
    updateToast("sc-preview", { title: r.error, status: "failed" });
    return;
  }
  audioQueue = [];
  $("scAudioPreview").style.display = "block";
  $("scAudioPlayer").src = r.audioUrl;
  $("scAudioPlayer").play();
  $("scAudioNowPlaying").textContent = `첫 90초 미리듣기 (${r.scenes}씬)`;
  log(`90초 미리듣기 재생 (${r.scenes}씬).`);
  updateToast("sc-preview", { title: "90초 미리듣기 재생", status: "done" });
});

// ---- 4/5) 앰비언트 / 조립 ----
$("scBtnAmbient").addEventListener("click", async () => {
  const book = $("scBook").value.trim();
  showToast({ id: "sc-ambient", title: "앰비언트 프롬프트 요청…", status: "pending" });
  const r = await api("/api/actions/sc/ambient", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ book })
  });
  if (r.ok && r.prompts) {
    setLog("[앰비언트 프롬프트]\n\n" + r.prompts.map((p, i) => `${i + 1}. ${p}`).join("\n"));
    log(`앰비언트 프롬프트 ${r.prompts.length}개 (외부 도구로 생성 후 풀에 배치)`);
    updateToast("sc-ambient", { title: `앰비언트 프롬프트 ${r.prompts.length}개 생성됨`, status: "done" });
  } else {
    log(r.error || JSON.stringify(r));
    updateToast("sc-ambient", { title: r.error || "앰비언트 프롬프트 실패", status: "failed" });
  }
});
$("scBtnAssemble").addEventListener("click", async () => {
  const book = $("scBook").value.trim();
  const minutes = parseInt($("scMinutes").value, 10) || 120;
  const part = parseInt($("scPart").value, 10) || 1;
  const r = await api("/api/actions/sc/assemble", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ book, minutes, part })
  });
  if (r.taskId) pollTask(r.taskId, "영상 조립");
  else log(r.ok ? JSON.stringify(r) : `보류: ${r.error}`);
});

// ---- 성우 오디션 및 선택 (컴팩트 칩 그리드) ----
async function selectVoiceChip(v) {
  if (v.engineSupported === false) {
    log(`${v.voiceId}은(는) 엔진 미지원 음색입니다 — 선택해도 실제 낭독은 ${v.fallbackVoiceId}로 합성되므로 선택할 수 없습니다.`);
    showToast({ id: "sc-voice-unsupported", title: `${v.voiceId}: 엔진 미지원 (실제로는 ${v.fallbackVoiceId})`, status: "failed" });
    return;
  }
  const scope = document.querySelector('input[name="scScope"]:checked')?.value || "global";
  const r = await api("/api/actions/sc/select-voice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ voiceId: v.voiceId, scope })
  });
  if (r.ok) {
    log(`성우 선택: ${v.titleKo} (${scope === "global" ? "전역 영속" : "세션"})`);
    await loadVoices();
  } else {
    log(`성우 선택 실패: ${r.error}`);
  }
}

function renderVoiceChip(v, isSel) {
  const unsupported = v.engineSupported === false;
  const chip = document.createElement("div");
  chip.className = `voice-chip${isSel ? " selected" : ""}${unsupported ? " unsupported" : ""}`;
  chip.title = unsupported ? `${v.description}\n\n⚠ ${v.unsupportedReason}` : v.description;
  const avatarColor = unsupported ? "#484f58" : (v.isCustom ? "#e3b341" : (v.gender === "male" ? "#58a6ff" : "#f778ba"));
  chip.innerHTML = `
    <div class="avatar" style="background:${avatarColor};">${v.voiceId.replace("CUSTOM_USER_", "U")}</div>
    <span class="label">${v.voiceId}</span>
    ${unsupported ? '<span class="check" title="엔진 미지원">🚫</span>' : (isSel ? '<span class="check">✅</span>' : "")}
  `;
  chip.addEventListener("click", () => selectVoiceChip(v));
  return chip;
}

function renderSelectedVoiceDetail(v) {
  const box = $("scSelectedVoiceDetail");
  if (!box || !v) return;
  box.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;">
      <strong style="font-size:12px;color:${v.gender === "male" ? "#58a6ff" : "#f778ba"};">${v.titleKo} (${v.voiceId})</strong>
      <span class="badge good" style="font-size:10px;">선택됨</span>
    </div>
    <p class="muted" style="margin:4px 0;font-size:11px;">${v.description}</p>
    <audio controls preload="none" src="/api/actions/sc/voice-sample?voice=${v.voiceId}" style="height:26px;width:100%;"></audio>
  `;
}

async function loadVoices() {
  const data = await api("/api/actions/sc/voices");
  if (!data.ok || !data.voices) return;

  const currentBadge = $("scCurrentVoiceBadge");
  if (currentBadge) currentBadge.textContent = data.selectedVoice;
  const summaryBadge = $("scVoiceSummaryBadge");
  if (summaryBadge) summaryBadge.textContent = data.selectedVoice;

  const maleBox = $("scMaleVoiceList");
  const femaleBox = $("scFemaleVoiceList");
  const customBox = $("scCustomVoiceBox");
  const customList = $("scCustomVoiceList");
  if (!maleBox || !femaleBox) return;

  maleBox.innerHTML = "";
  femaleBox.innerHTML = "";
  if (customList) customList.innerHTML = "";
  let hasCustom = false;
  let selectedVoice = null;

  for (const v of data.voices) {
    const isSel = v.voiceId === data.selectedVoice;
    if (isSel) selectedVoice = v;
    const chip = renderVoiceChip(v, isSel);

    if (v.isCustom) {
      if (customList) customList.appendChild(chip);
      hasCustom = true;
    } else if (v.gender === "male") {
      maleBox.appendChild(chip);
    } else {
      femaleBox.appendChild(chip);
    }
  }

  if (customBox) {
    customBox.style.display = hasCustom ? "block" : "none";
  }
  renderSelectedVoiceDetail(selectedVoice);
}

// ---- 6) 🚀 YouTube SEO & 마케팅 메타데이터 ----
$("scBtnSeo").addEventListener("click", async () => {
  const book = $("scBook").value.trim();
  const minutes = parseInt($("scMinutes").value, 10) || 120;
  const part = parseInt($("scPart").value, 10) || 1;

  if (!book) {
    showToast({ id: "sc-seo", title: "도서를 먼저 선택하거나 도서 ID를 입력하세요", status: "failed" });
    return;
  }

  log(`YouTube SEO 메타데이터 생성 요청 중… (${book}, ${minutes}분, Part ${part})`);
  showToast({ id: "sc-seo", title: "SEO 메타데이터 생성 요청…", status: "pending" });

  const d = await api("/api/actions/sc/seo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ book, minutes, part })
  });

  if (!d.ok || !d.metadata) {
    log(`SEO 메타데이터 생성 실패: ${d.error || "오류 발생"}`);
    updateToast("sc-seo", { title: d.error || "SEO 메타데이터 생성 실패", status: "failed" });
    return;
  }

  const meta = d.metadata;
  $("scSeoPanel").style.display = "block";

  // 1) Titles 3 Pack
  const titlesBox = $("scSeoTitles");
  titlesBox.innerHTML = "";
  (meta.titles || []).forEach(t => {
    const typeLabel = t.type === "sleep" ? "🌙 감성 수면 유도형" : t.type === "modern" ? "📜 현대적 재해석 서사형" : "🎧 ASMR 귓속말형";
    const div = document.createElement("div");
    div.style.cssText = "display:flex;align-items:center;justify-content:space-between;background:#161b22;padding:6px 10px;border:1px solid #30363d;border-radius:6px;";
    div.innerHTML = `
      <div style="font-size:12px;"><strong style="color:#58a6ff;">[${typeLabel}]</strong> ${t.title}</div>
      <button type="button" class="secondary" style="padding:2px 6px;font-size:11px;margin-left:8px;">📋 복사</button>
    `;
    div.querySelector("button").addEventListener("click", () => {
      navigator.clipboard.writeText(t.title);
      log(`제목 복사됨: "${t.title}"`);
    });
    titlesBox.appendChild(div);
  });

  // 2) Description
  $("scSeoDesc").value = meta.fullDescription || meta.summary3Lines || "";

  // 3) Thumbnail Copies
  const thumbBox = $("scSeoThumbnails");
  thumbBox.innerHTML = "";
  (meta.thumbnailCopies || []).forEach(tc => {
    const div = document.createElement("div");
    div.style.cssText = "background:#161b22;padding:6px;border:1px solid #30363d;border-radius:6px;font-size:12px;";
    div.innerHTML = `<div style="font-weight:bold;color:#e3b341;">${tc.main}</div><div class="muted" style="font-size:11px;">${tc.sub}</div>`;
    thumbBox.appendChild(div);
  });

  // 4) Tags & Hashtags
  $("scSeoTags").value = meta.tags || "";
  $("scSeoHashtags").value = (meta.hashtags || []).join(" ");

  log(`YouTube SEO 메타데이터 생성 완료! (캐시여부: ${d.cached ? "히트" : "신규"})`);
  updateToast("sc-seo", { title: "SEO 메타데이터 생성 완료", status: "done" });
});

// Copy Handlers
$("scCopyDescBtn").addEventListener("click", () => {
  navigator.clipboard.writeText($("scSeoDesc").value);
  log("영상 설명란 복사 완료!");
});

$("scCopyTagsBtn").addEventListener("click", () => {
  navigator.clipboard.writeText($("scSeoTags").value);
  log("유튜브 태그 복사 완료!");
});

$("scCopyHashtagsBtn").addEventListener("click", () => {
  navigator.clipboard.writeText($("scSeoHashtags").value);
  log("상단 해시태그 복사 완료!");
});

// ---- 📜 대본 미리보기 모달 ----
let currentScriptText = "";
$("scBtnViewScript").addEventListener("click", async () => {
  const book = $("scBook").value.trim();
  const minutes = parseInt($("scMinutes").value, 10) || 120;
  const part = parseInt($("scPart").value, 10) || 1;
  if (!book) {
    showToast({ id: "sc-view-script", title: "도서를 먼저 선택하거나 도서 ID를 입력하세요", status: "failed" });
    return;
  }
  showToast({ id: "sc-view-script", title: "대본 불러오는 중…", status: "pending" });
  const r = await api(`/api/actions/sc/script-text?book=${encodeURIComponent(book)}&minutes=${minutes}&part=${part}`);
  if (!r.ok) {
    log(`대본 보기 실패: ${r.error}`);
    updateToast("sc-view-script", { title: `대본 없음 — 먼저 대본 생성`, status: "failed" });
    return;
  }
  updateToast("sc-view-script", { title: "대본 로드됨", status: "done" });
  currentScriptText = r.text;
  $("scScriptMeta").textContent = `(공백 제외 ${(r.spokenChars ?? r.charCount).toLocaleString()}자 · 약 ${r.estMinutes}분)`;
  $("scScriptModalText").textContent = r.text;
  $("scScriptModal").classList.remove("hidden");
});
$("scScriptModalClose").addEventListener("click", () => $("scScriptModal").classList.add("hidden"));
$("scScriptModal").addEventListener("click", e => {
  if (e.target.id === "scScriptModal") $("scScriptModal").classList.add("hidden");
});
$("scScriptCopyBtn").addEventListener("click", () => {
  navigator.clipboard.writeText(currentScriptText);
  log("대본 전체 복사 완료!");
});
$("scScriptDownloadBtn").addEventListener("click", () => {
  const book = $("scBook").value.trim() || "script";
  const blob = new Blob([currentScriptText], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${book}-script.txt`;
  a.click();
  URL.revokeObjectURL(url);
  log("대본 다운로드 시작됨.");
});

// ---- 🎧 생성된 음성 미리듣기 (씬별 이어듣기 / 병합본 자동 전환) ----
let audioQueue = [];
let audioQueueIdx = 0;
let audioIsPlaying = false;
let preloadedNext = null;

async function loadAudioPreview() {
  const book = $("scBook").value.trim();
  const minutes = parseInt($("scMinutes").value, 10) || 120;
  const part = parseInt($("scPart").value, 10) || 1;
  if (!book) return;

  const r = await api(`/api/actions/sc/audio-list?book=${encodeURIComponent(book)}&minutes=${minutes}&part=${part}`);
  const box = $("scAudioPreview");
  const player = $("scAudioPlayer");
  if (!r.ok) {
    box.style.display = "none";
    return;
  }
  box.style.display = "block";
  audioQueueIdx = 0;
  preloadedNext = null;

  if (r.mode === "merged") {
    audioQueue = [];
    player.src = r.audioUrl;
    $("scAudioNowPlaying").textContent = "병합본 (조립 완료)";
  } else {
    audioQueue = r.scenes;
    player.removeAttribute("src");
    $("scAudioNowPlaying").textContent = `씬별 이어듣기 준비됨 (${audioQueue.length}개 조각)`;
  }
}

function playQueueIndex(idx) {
  if (idx >= audioQueue.length) {
    audioIsPlaying = false;
    $("scAudioPlayPause").textContent = "▶ 이어듣기";
    $("scAudioNowPlaying").textContent = "재생 완료";
    return;
  }
  const scene = audioQueue[idx];
  const player = $("scAudioPlayer");
  player.src = preloadedNext && preloadedNext.url === scene.audioUrl ? preloadedNext.audio.src : scene.audioUrl;
  player.play();
  const speakerTag = scene.speakerNameKo ? `[${scene.speakerNameKo}] ` : "";
  $("scAudioNowPlaying").textContent = `${idx + 1}/${audioQueue.length} ${speakerTag}: ${scene.textPreview}…`;

  // Preload the next scene so the transition doesn't wait on a network round-trip.
  const next = audioQueue[idx + 1];
  if (next) {
    const a = new Audio(next.audioUrl);
    a.preload = "auto";
    preloadedNext = { url: next.audioUrl, audio: a };
  } else {
    preloadedNext = null;
  }
}

$("scAudioPlayer").addEventListener("ended", () => {
  if (audioQueue.length === 0) return; // merged mode, nothing to chain
  audioQueueIdx += 1;
  playQueueIndex(audioQueueIdx);
});

$("scAudioPlayPause").addEventListener("click", () => {
  const player = $("scAudioPlayer");
  if (audioQueue.length === 0) {
    // merged mode: plain play/pause toggle
    if (player.paused) { player.play(); $("scAudioPlayPause").textContent = "⏸ 일시정지"; }
    else { player.pause(); $("scAudioPlayPause").textContent = "▶ 이어듣기"; }
    return;
  }
  if (audioIsPlaying) {
    player.pause();
    audioIsPlaying = false;
    $("scAudioPlayPause").textContent = "▶ 이어듣기";
  } else {
    audioIsPlaying = true;
    $("scAudioPlayPause").textContent = "⏸ 일시정지";
    playQueueIndex(audioQueueIdx);
  }
});

for (const id of ["scBook", "scMinutes", "scPart"]) {
  $(id).addEventListener("change", () => {
    refreshSteps();
    loadAudioPreview();
    loadChapterImages();
    $("scEstimateBox").style.display = "none";
  });
}

loadEngines();
loadVoices();
fetchRecommendations();
loadAudioPreview();
refreshSteps();


// ---- ④ 챕터별 맥락 이미지 ----
// Prompts are written by the LOCAL model (zero external tokens); only the render step
// costs anything, and it is a separate click.
const selectedImageSlots = new Set();

async function loadChapterImages() {
  const { book, minutes, part } = currentJob();
  const grid = $("scImageGrid");
  const status = $("scImageStatus");
  if (!book) { grid.innerHTML = ""; status.textContent = ""; return; }

  const d = await api(`/api/actions/sc/image-list?book=${encodeURIComponent(book)}&minutes=${minutes}&part=${part}`);
  grid.innerHTML = "";
  if (!d.ok) {
    status.textContent = d.error;
    return;
  }

  const withImage = d.slots.filter(s => s.hasImage).length;
  const withPrompt = d.slots.filter(s => s.prompt).length;
  const qaNote = d.qa ? (d.qa.ok ? " · QA 통과 ✅" : ` · QA 실패 ${d.qa.failures.length}건 ⚠️`) : "";
  status.textContent = `슬롯 ${d.slots.length}개 (${d.holdSeconds}초마다 전환) · 프롬프트 ${withPrompt} · 이미지 ${withImage}${qaNote}`;

  for (const slot of d.slots) {
    const cell = document.createElement("div");
    cell.className = `sc-image-slot${slot.hasImage ? "" : " pending"}${selectedImageSlots.has(slot.slotId) ? " selected" : ""}`;
    const mins = (slot.startMs / 60000).toFixed(0);
    cell.title = `${slot.slotId} · ${mins}분\n${slot.prompt || "(프롬프트 없음)"}`;
    cell.innerHTML = slot.hasImage
      ? `<img src="${slot.imageUrl}" alt="${slot.slotId}" loading="lazy" /><span class="slot-label">${mins}분</span>`
      : `<span class="muted" style="font-size:0.6rem;">${slot.prompt ? "대기" : "—"}</span><span class="slot-label">${mins}분</span>`;
    // Click to mark for regeneration; the Flow step then only re-renders what is marked.
    cell.addEventListener("click", () => {
      if (selectedImageSlots.has(slot.slotId)) selectedImageSlots.delete(slot.slotId);
      else selectedImageSlots.add(slot.slotId);
      cell.classList.toggle("selected");
      log(selectedImageSlots.size > 0
        ? `재생성 대상 ${selectedImageSlots.size}개 선택됨 (선택 없이 실행하면 이미지가 없는 슬롯만 생성).`
        : "재생성 선택 해제 — 이미지가 없는 슬롯만 생성됩니다.");
    });
    grid.appendChild(cell);
  }
}

$("scBtnImagePrompts").addEventListener("click", async () => {
  const { book, minutes, part } = currentJob();
  if (!book) { showToast({ id: "sc-img-p", title: "도서를 먼저 선택하세요", status: "failed" }); return; }
  log("챕터 이미지 프롬프트 생성 요청… (로컬 모델, 외부 토큰 0)");
  const r = await api("/api/actions/sc/image-prompts", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ book, minutes, part })
  });
  if (r.taskId) pollTask(r.taskId, "이미지 프롬프트");
  else log(`실패: ${r.error}`);
});

$("scBtnImageGenerate").addEventListener("click", async () => {
  const { book, minutes, part } = currentJob();
  if (!book) { showToast({ id: "sc-img-g", title: "도서를 먼저 선택하세요", status: "failed" }); return; }
  const only = [...selectedImageSlots];
  log(only.length > 0 ? `Flow 이미지 재생성 요청… (${only.length}개 슬롯)` : "Flow 이미지 생성 요청… (이미지 없는 슬롯만)");
  const r = await api("/api/actions/sc/image-generate", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ book, minutes, part, only: only.length > 0 ? only : null })
  });
  if (r.taskId) { selectedImageSlots.clear(); pollTask(r.taskId, "Flow 이미지 생성"); }
  else log(`실패: ${r.error}`);
});

loadChapterImages();
