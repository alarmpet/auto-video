// Sleep Classics operating console (front-end).
// Engine selection + click-driven per-step actions with progress polling.
// No auto-cascade between steps (token saving).

const $ = id => document.getElementById(id);
const scLog = $("scLog");
function log(msg) {
  const ts = new Date().toLocaleTimeString();
  scLog.textContent = `[${ts}] ${msg}\n` + scLog.textContent;
}
function setLog(text) { scLog.textContent = text; }

async function api(path, opts) {
  const res = await fetch(path, opts);
  return res.json();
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
const scRecLimit = 5;

async function fetchRecommendations() {
  const category = $("scCategorySelect").value;
  const query = $("scSearchInput").value.trim();
  log(`도서 추천 불러오는 중… (페이지 ${Math.floor(scRecOffset / scRecLimit) + 1}, 카테고리=${category})`);
  
  const d = await api("/api/actions/sc/recommend", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ offset: scRecOffset, limit: scRecLimit, category, query })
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
      row.innerHTML = `<span style="color:${okColor};font-size:11px;">${b.clearance}</span>
        <span style="flex:1;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${b.title}">${b.title}</span>
        <span class="muted" style="font-size:11px;">[${modeBadge}] ~${b.estMinutes || 120}분</span>`;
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
function pollTask(taskId, label) {
  if (pollTimer) clearInterval(pollTimer);
  $("scTaskStatus").textContent = "running";
  pollTimer = setInterval(async () => {
    const t = await api(`/api/actions/sc/status?id=${encodeURIComponent(taskId)}`);
    if (!t.ok) { clearInterval(pollTimer); return; }
    setLog(`[${label}] ${t.status}\n\n${t.logTail}`);
    $("scTaskStatus").textContent = t.status;
    if (t.status !== "running") {
      clearInterval(pollTimer);
      log(`${label} ${t.status === "done" ? "완료 ✅" : "실패 ❌ (code " + t.code + ")"}`);
    }
  }, 2000);
}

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
    engine: $("scEngine").value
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
  log("Supertonic 서버 기동 요청…");
  const r = await api("/api/actions/sc/tts-server", { method: "POST" });
  log(r.ok ? `Supertonic 기동됨 (pid ${r.pid}). /health 준비 대기.` : `실패: ${r.error}`);
});
$("scBtnTts").addEventListener("click", async () => {
  const book = $("scBook").value.trim();
  log("음성 합성 요청…");
  const r = await api("/api/actions/sc/tts", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ book })
  });
  if (r.taskId) pollTask(r.taskId, "음성 합성");
  else log(r.ok ? JSON.stringify(r) : `보류: ${r.error}`);
});

// ---- 4/5) 앰비언트 / 조립 ----
$("scBtnAmbient").addEventListener("click", async () => {
  const book = $("scBook").value.trim();
  const r = await api("/api/actions/sc/ambient", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ book })
  });
  if (r.ok && r.prompts) {
    setLog("[앰비언트 프롬프트]\n\n" + r.prompts.map((p, i) => `${i + 1}. ${p}`).join("\n"));
    log(`앰비언트 프롬프트 ${r.prompts.length}개 (외부 도구로 생성 후 풀에 배치)`);
  } else log(r.error || JSON.stringify(r));
});
$("scBtnAssemble").addEventListener("click", async () => {
  const book = $("scBook").value.trim();
  const r = await api("/api/actions/sc/assemble", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ book })
  });
  if (r.taskId) pollTask(r.taskId, "영상 조립");
  else log(r.ok ? JSON.stringify(r) : `보류: ${r.error}`);
});

// ---- 성우 오디션 및 선택 ----
async function loadVoices() {
  const data = await api("/api/actions/sc/voices");
  if (!data.ok || !data.voices) return;

  const currentBadge = $("scCurrentVoiceBadge");
  if (currentBadge) currentBadge.textContent = data.selectedVoice;

  const maleBox = $("scMaleVoiceList");
  const femaleBox = $("scFemaleVoiceList");
  const customBox = $("scCustomVoiceBox");
  const customList = $("scCustomVoiceList");
  if (!maleBox || !femaleBox) return;

  maleBox.innerHTML = "";
  femaleBox.innerHTML = "";
  if (customList) customList.innerHTML = "";
  let hasCustom = false;

  for (const v of data.voices) {
    const card = document.createElement("div");
    const isSel = v.voiceId === data.selectedVoice;
    card.style.cssText = `padding:8px;border:1px solid ${isSel ? "#3fb950" : "#2a3550"};border-radius:6px;background:${isSel ? "rgba(63,185,80,0.08)" : "#161b22"};display:grid;gap:4px;`;

    const titleColor = v.isCustom ? "#e3b341" : (v.gender === "male" ? "#58a6ff" : "#f778ba");
    card.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <span style="font-weight:bold;font-size:12px;color:${titleColor};">${v.titleKo}</span>
        ${isSel ? '<span class="badge good" style="font-size:10px;">선택됨</span>' : ''}
      </div>
      <p style="margin:2px 0;font-size:11px;" class="muted">${v.description}</p>
      <div style="display:flex;align-items:center;gap:6px;margin-top:4px;">
        <audio controls preload="none" src="/api/actions/sc/voice-sample?voice=${v.voiceId}" style="height:24px;flex:1;max-width:180px;"></audio>
        <button type="button" class="${isSel ? 'primary' : 'secondary'}" style="font-size:11px;padding:2px 8px;" ${isSel ? 'disabled' : ''}>
          ${isSel ? '메인 성우' : '성우 선택'}
        </button>
      </div>
    `;

    const selectBtn = card.querySelector("button");
    if (!isSel) {
      selectBtn.addEventListener("click", async () => {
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
      });
    }

    if (v.isCustom) {
      if (customList) customList.appendChild(card);
      hasCustom = true;
    } else if (v.gender === "male") {
      maleBox.appendChild(card);
    } else {
      femaleBox.appendChild(card);
    }
  }

  if (customBox) {
    customBox.style.display = hasCustom ? "block" : "none";
  }
}

// ---- 6) 🚀 YouTube SEO & 마케팅 메타데이터 ----
$("scBtnSeo").addEventListener("click", async () => {
  const book = $("scBook").value.trim();
  const minutes = parseInt($("scMinutes").value, 10) || 120;
  const part = parseInt($("scPart").value, 10) || 1;

  if (!book) {
    alert("도서를 먼저 선택하거나 도서 ID를 입력하세요.");
    return;
  }

  log(`YouTube SEO 메타데이터 생성 요청 중… (${book}, ${minutes}분, Part ${part})`);

  const d = await api("/api/actions/sc/seo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ book, minutes, part })
  });

  if (!d.ok || !d.metadata) {
    log(`SEO 메타데이터 생성 실패: ${d.error || "오류 발생"}`);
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

loadEngines();
loadVoices();
fetchRecommendations();

