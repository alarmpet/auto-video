/**
 * Live Google Flow image generation via Playwright + persistent Chrome profile.
 *
 * Auth: headful window — if Google login is required, waits for the user
 * (YADAM_FLOW_AUTH_WAIT_MS, default 10 minutes).
 *
 * UI selectors are best-effort; Flow DOM changes frequently. Prefer refining
 * after first successful run using diagnostics/flow-live/*.png screenshots.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
// createHash used for reject-list of uploaded identity/ref images

const FLOW_URL = process.env.YADAM_FLOW_URL || "https://labs.google/fx/tools/flow";

/** Reused persistent Chrome contexts (key = profileDir). Prevents open/close thrash per slot. */
const liveSessions = new Map();

/**
 * Close one or all reused Flow browser sessions.
 * @param {string|null} [profileDir]
 */
export async function closeFlowLiveSessions(profileDir = null) {
  const keys = profileDir ? [profileDir] : [...liveSessions.keys()];
  for (const key of keys) {
    const s = liveSessions.get(key);
    if (!s) continue;
    await s.context.close().catch(() => {});
    liveSessions.delete(key);
  }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function ensureDir(p) {
  mkdirSync(p, { recursive: true });
}

/**
 * True when the page is a Google / AI Test Kitchen login wall.
 */
async function pageNeedsLogin(page) {
  const url = page.url();
  if (/accounts\.google\.com|ServiceLogin|signin\/|oauth/i.test(url)) return true;
  const body = await page.locator("body").innerText().catch(() => "");
  if (/AI Test Kitchen/i.test(body) && /로그인|Sign in|이메일 또는 휴대전화/i.test(body)) return true;
  if (/Google 계정으로 로그인/i.test(body)) return true;
  // Marketing landing without app chrome
  if (/Create with Google Flow/i.test(body) && !/generate|prompt|프로젝트|New project/i.test(body)) {
    return false; // not login, but not editor either
  }
  return false;
}

/**
 * Wait until user finishes Google / AI Test Kitchen sign-in in the visible browser.
 */
async function waitForAuth(page, { timeoutMs, onProgress }) {
  // timeoutMs <= 0 → wait indefinitely until login succeeds
  const infinite = !timeoutMs || timeoutMs <= 0;
  const deadline = infinite ? Number.POSITIVE_INFINITY : Date.now() + timeoutMs;
  let lastMsg = 0;
  while (Date.now() < deadline) {
    // Keep the Playwright Chrome window visible over other apps
    await page.bringToFront().catch(() => {});
    const url = page.url();
    const needs = await pageNeedsLogin(page);
    if (!needs) {
      // Prefer evidence of editor, not just "not login"
      const box = await findPromptBox(page);
      if (box) {
        onProgress?.({ message: "auth complete — prompt box visible", url });
        return true;
      }
      const body = await page.locator("body").innerText().catch(() => "");
      if (/generate|새 프로젝트|project|prompt|이미지 만들기/i.test(body) && !/Create with Google Flow/i.test(body)) {
        onProgress?.({ message: "auth looks complete (editor chrome)", url });
        return true;
      }
      // Still on marketing CTA — not authenticated into app
      if (/Create with Google Flow/i.test(body)) {
        onProgress?.({ message: "still on marketing landing — will try CTA", url });
        return true; // allow enterFlowEditor to click CTA
      }
    }
    if (Date.now() - lastMsg > 15_000) {
      const remain = infinite
        ? "unlimited"
        : `${Math.max(0, Math.round((deadline - Date.now()) / 1000))}s left`;
      onProgress?.({
        message:
          `waiting for login [${remain}] — ★ Playwright Chrome 창에서 ★ Google/AI Test Kitchen 로그인 (이메일→다음→비밀번호→허용). 일반 Chrome 아님!`,
        url
      });
      lastMsg = Date.now();
    }
    await sleep(2000);
  }
  return false;
}

async function dismissCookies(page) {
  const labels = [
    /accept all/i,
    /i agree/i,
    /^agree$/i,
    /동의/i,
    /모두 수락/i,
    /Accept/i,
    /동의함/i
  ];
  for (const re of labels) {
    const btn = page.getByRole("button", { name: re }).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click({ timeout: 3000 }).catch(() => {});
      await sleep(500);
    }
  }
}

/**
 * Leave marketing landing and enter the actual Flow project editor.
 */
async function enterFlowEditor(page, onProgress) {
  await dismissCookies(page);

  // Landing CTA
  const ctas = [
    page.getByRole("button", { name: /create with google flow/i }),
    page.getByRole("link", { name: /create with google flow/i }),
    page.getByText(/create with google flow/i),
    page.getByRole("button", { name: /get started|start creating|새 프로젝트|시작/i }),
    page.getByRole("link", { name: /get started|start creating/i })
  ];
  for (const loc of ctas) {
    const el = loc.first();
    if (await el.isVisible().catch(() => false)) {
      onProgress?.({ message: "clicking Flow CTA to enter editor" });
      await el.click({ timeout: 8000 }).catch(() => {});
      await sleep(2500);
      await dismissCookies(page);
      break;
    }
  }

  // If still on marketing (huge "Google Flow" hero), try project list / new project
  const stillLanding = await page
    .getByRole("heading", { name: /^google flow$/i })
    .first()
    .isVisible()
    .catch(() => false);
  if (stillLanding) {
    const newProj = page.getByRole("button", { name: /new project|create project|프로젝트/i }).first();
    if (await newProj.isVisible().catch(() => false)) {
      await newProj.click().catch(() => {});
      await sleep(2000);
    }
  }

  // Wait for editor chrome: prompt-like control or generate button
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const box = await findPromptBox(page);
    if (box) return true;
    const gen = page.getByRole("button", { name: /generate|생성/i }).first();
    if (await gen.isVisible().catch(() => false)) return true;
    // cookie again
    await dismissCookies(page);
    await sleep(1500);
  }
  return false;
}

/**
 * Close media library / search modals that steal focus (they contain search boxes
 * that look like prompt fields).
 */
async function dismissMediaLibrary(page, onProgress) {
  // Escape closes most Flow overlays
  for (let i = 0; i < 3; i++) {
    const modalText = await page.locator("body").innerText().catch(() => "");
    const hasLibrary =
      /일치하는 결과 없음|미디어 업로드|모든 미디어|최근순/i.test(modalText) &&
      /검색|search/i.test(modalText);
    const dialog = page.locator('[role="dialog"], [aria-modal="true"]').first();
    const dialogOpen = await dialog.isVisible().catch(() => false);
    if (!hasLibrary && !dialogOpen) break;
    onProgress?.({ message: "dismissing media library / modal" });
    await page.keyboard.press("Escape").catch(() => {});
    await sleep(400);
    // click outside if still open
    await page.mouse.click(20, 200).catch(() => {});
    await sleep(300);
  }
}

/**
 * Prefer the bottom composer prompt — never media-library search inputs.
 */
async function findPromptBox(page) {
  // Explicitly avoid search fields
  const scored = await page.evaluate(() => {
    const nodes = [
      ...document.querySelectorAll('[contenteditable="true"]'),
      ...document.querySelectorAll('div[role="textbox"]'),
      ...document.querySelectorAll("textarea"),
      ...document.querySelectorAll("input[type='text']")
    ];
    const out = [];
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      const r = el.getBoundingClientRect();
      if (r.width < 80 || r.height < 18) continue;
      if (r.bottom < 0 || r.top > window.innerHeight) continue;
      const style = window.getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      const ph = (el.getAttribute("placeholder") || el.getAttribute("aria-label") || el.getAttribute("data-placeholder") || "").toLowerCase();
      const nearSearch =
        /search|검색|filter|필터/.test(ph) ||
        el.closest('[role="dialog"]') ||
        el.closest('[aria-modal="true"]');
      if (nearSearch) continue;
      // Prefer bottom-half large text boxes (composer)
      const bottomBias = r.top > window.innerHeight * 0.55 ? 1000 : 0;
      const area = r.width * r.height;
      out.push({ i, tag: el.tagName, top: r.top, area, score: bottomBias + area + r.height * 10 });
    }
    out.sort((a, b) => b.score - a.score);
    return out[0] || null;
  });

  if (scored) {
    const all = page.locator(
      '[contenteditable="true"], div[role="textbox"], textarea, input[type="text"]'
    );
    // Prefer contenteditable/textbox centered on main canvas (x < 950), avoiding right-side Agent sidebar
    const candidates = [
      page.locator('[contenteditable="true"]'),
      page.locator('div[role="textbox"]'),
      page.locator("textarea")
    ];
    for (const loc of candidates) {
      const count = await loc.count();
      for (let i = count - 1; i >= 0; i--) {
        const el = loc.nth(i);
        if (!(await el.isVisible().catch(() => false))) continue;
        const box = await el.boundingBox().catch(() => null);
        if (!box || box.y < 350) continue;
        // Skip if inside dialog or side panel (Agent Chatbot panel)
        const inSidePanel = await el
          .evaluate(node =>
            Boolean(
              node.closest(
                '[role="dialog"], [aria-modal="true"], aside, [class*="session" i], [class*="agent" i], [class*="sidebar" i]'
              )
            )
          )
          .catch(() => false);
        if (inSidePanel) continue;
        return el;
      }
    }
  }

  // Fallback: main canvas contenteditable
  const editables = page.locator('[contenteditable="true"]');
  const count = await editables.count();
  for (let i = 0; i < count; i++) {
    const el = editables.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    const inSidePanel = await el
      .evaluate(node =>
        Boolean(
          node.closest(
            '[role="dialog"], [aria-modal="true"], aside, [class*="session" i], [class*="agent" i], [class*="sidebar" i]'
          )
        )
      )
      .catch(() => false);
    if (inSidePanel) continue;
    return el;
  }
  return null;
}

/**
 * Read current composer text (contenteditable / textarea / input).
 */
async function readPromptText(promptBox) {
  if (!promptBox) return "";
  const fromEval = await promptBox
    .evaluate(el => {
      if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
        return el.value || "";
      }
      return (el.innerText || el.textContent || "").trim();
    })
    .catch(() => "");
  if (fromEval && fromEval.trim()) return fromEval.trim();
  const t = await promptBox.innerText().catch(() => "");
  const v = await promptBox.inputValue().catch(() => "");
  return String(t || v || "").trim();
}

/**
 * Type / paste prompt into Flow composer.
 * Prefer Playwright keyboard.insertText (fires real InputEvents for React).
 * Returns true if composer has substantial text after.
 */
async function typePrompt(page, promptBox, prompt) {
  const text = String(prompt || "").trim();
  if (!text || !promptBox) return false;

  await promptBox.scrollIntoViewIfNeeded().catch(() => {});
  await promptBox.click({ timeout: 10_000 }).catch(() => {});
  await sleep(200);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
  await sleep(50);
  await page.keyboard.press("Backspace").catch(() => {});
  await sleep(100);

  const tag = await promptBox.evaluate(el => el.tagName.toLowerCase()).catch(() => "");
  if (tag === "textarea" || tag === "input") {
    await promptBox.fill(text).catch(() => {});
  } else {
    // Primary: Playwright insertText fires real InputEvents (Flow React)
    try {
      await page.keyboard.insertText(text);
    } catch {
      /* fall through */
    }
    await sleep(200);

    let got = await readPromptText(promptBox);
    if (!got || got.length < Math.min(40, Math.floor(text.length * 0.2))) {
      await promptBox.click().catch(() => {});
      await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
      await page.keyboard.press("Backspace").catch(() => {});
      await promptBox
        .evaluate((el, value) => {
          el.focus();
          try {
            document.execCommand("selectAll", false, null);
            document.execCommand("insertText", false, value);
          } catch {
            el.textContent = value;
            el.dispatchEvent(
              new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" })
            );
          }
        }, text)
        .catch(() => {});
      await sleep(150);
    }

    got = await readPromptText(promptBox);
    if (!got || got.length < Math.min(40, Math.floor(text.length * 0.2))) {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
      await page
        .evaluate(async value => {
          try {
            await navigator.clipboard.writeText(value);
            return true;
          } catch {
            return false;
          }
        }, text)
        .catch(() => false);
      await promptBox.click().catch(() => {});
      await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
      await page.keyboard.press(process.platform === "darwin" ? "Meta+V" : "Control+V").catch(() => {});
      await sleep(200);
    }
  }

  let got = await readPromptText(promptBox);
  if (!got || got.length < 20) {
    await promptBox.click().catch(() => {});
    await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
    await page.keyboard.press("Backspace").catch(() => {});
    const chunk = text.slice(0, 1200);
    const typePromise = typeof promptBox.pressSequentially === "function"
      ? promptBox.pressSequentially(chunk, { delay: 1 }).catch(() => page.keyboard.type(chunk, { delay: 1 }))
      : page.keyboard.type(chunk, { delay: 1 });
    await Promise.race([typePromise, sleep(5000)]).catch(() => {});
    got = await readPromptText(promptBox);
  }

  // Allow Flow to enable the white-arrow send button
  await sleep(500);
  return Boolean(got && got.length >= 20);
}

async function ensureNotAgentMode(page, onProgress) {
  try {
    const hasAgentPill = await page.evaluate(() => {
      const composer =
        document.querySelector('[contenteditable="true"]') ||
        document.querySelector('div[role="textbox"]') ||
        document.body;
      const t = composer.innerText || composer.textContent || "";
      if (/@에이전트|에이전트\s*✕|에이전트\s*x|agent/i.test(t)) return true;

      const chips = document.querySelectorAll(
        '[class*="chip" i], [class*="pill" i], [class*="badge" i], button, [role="button"]'
      );
      for (const chip of chips) {
        const text = (chip.innerText || chip.textContent || "").trim();
        if (/^@?에이전트$/i.test(text) || /^agent$/i.test(text)) return true;
      }
      return false;
    });

    // Close right-side Agent session sidebar ("제목 없는 세션" panel) if open
    const agentSidebarClose = page.locator('aside button[aria-label*="닫기" i], aside button[aria-label*="close" i], [class*="session" i] button[aria-label*="닫기" i]').first();
    if (await agentSidebarClose.isVisible().catch(() => false)) {
      await agentSidebarClose.click({ force: true }).catch(() => {});
      await sleep(300);
    }

    onProgress?.({ message: "detected '에이전트' (Agent) pill/toggle — removing from composer" });

    // 1) Click any agent pill button or span directly to remove it
    const agentPillLocators = [
      page.locator('button:has-text("에이전트")'),
      page.locator('div[contenteditable="true"] button:has-text("에이전트")'),
      page.locator('div[contenteditable="true"] span:has-text("에이전트")'),
      page.getByRole("button", { name: /에이전트/i }).first()
    ];
    for (const loc of agentPillLocators) {
      if (await loc.isVisible().catch(() => false)) {
        await loc.click({ force: true }).catch(() => {});
        await sleep(300);
      }
    }

    // 2) Focus composer, Select All, Backspace to ensure clean state if prompt text contains @에이전트
    const box = await findPromptBox(page);
    if (box) {
      const curText = await readPromptText(box);
      if (/@?에이전트/i.test(curText)) {
        await box.click().catch(() => {});
        await sleep(100);
        await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
        await page.keyboard.press("Backspace").catch(() => {});
        await sleep(200);
      }
    }
    return true;
  } catch (e) {
    onProgress?.({ message: `ensureNotAgentMode best-effort warning: ${e.message}` });
    return false;
  }
}

/**
 * Closes the docked "에이전트 요청 사항" (Agent requirements) panel.
 *
 * This is not the "제목 없는 세션" sidebar ensureNotAgentMode already handles: it is a
 * right-hand panel that *replaces* the prompt composer entirely, and Chrome persists it in
 * the profile, so a profile left in that state fails every run with
 * FLOW_PROMPT_BOX_NOT_FOUND. Observed on 4 of 6 account profiles. Matched on its heading
 * text rather than a container tag, because it is not an <aside>.
 */
async function dismissAgentRequirementsPanel(page, onProgress) {
  const HEADINGS = [/에이전트\s*요청\s*사항/, /agent\s*requirements/i];
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const present = await page.evaluate(pats => {
        const res = pats.map(p => new RegExp(p.source, p.flags));
        return [...document.querySelectorAll("h1,h2,h3,h4,div,span")].some(el => {
          const t = (el.innerText || "").trim();
          return t.length < 40 && res.some(r => r.test(t));
        });
      }, HEADINGS.map(r => ({ source: r.source, flags: r.flags }))).catch(() => false);
      if (!present) return attempt > 0;

      onProgress?.({ message: "closing '에이전트 요청 사항' panel (it replaces the prompt composer)" });

      // "완료" commits and closes; the X is the fallback.
      const candidates = [
        page.getByRole("button", { name: /^완료$/ }).last(),
        page.getByRole("button", { name: /^done$/i }).last(),
        page.locator('button[aria-label*="닫기" i]').last(),
        page.locator('button[aria-label*="close" i]').last()
      ];
      let clicked = false;
      for (const loc of candidates) {
        if (await loc.isVisible().catch(() => false)) {
          await loc.click({ force: true }).catch(() => {});
          clicked = true;
          break;
        }
      }
      if (!clicked) await page.keyboard.press("Escape").catch(() => {});
      await sleep(600);
    }
    return true;
  } catch (e) {
    onProgress?.({ message: `dismissAgentRequirementsPanel best-effort warning: ${e.message}` });
    return false;
  }
}

async function ensurePromptFilled(page, prompt, onProgress) {
  const text = String(prompt || "").trim();
  if (!text) return null;
  await dismissAgentRequirementsPanel(page, onProgress);
  await ensureNotAgentMode(page, onProgress);
  let box = await findPromptBox(page);
  if (!box) {
    await dismissMediaLibrary(page, onProgress);
    await sleep(400);
    box = await findPromptBox(page);
  }
  if (!box) {
    onProgress?.({ message: "prompt box not found for ensurePromptFilled" });
    return null;
  }
  let got = await readPromptText(box);
  // Placeholder-only or empty
  const looksEmpty =
    !got ||
    got.length < 20 ||
    /무엇을 만들고 싶|what do you want|describe|프롬프트를 입력/i.test(got);

  if (looksEmpty) {
    onProgress?.({ message: "composer empty/placeholder — typing prompt" });
    const ok = await typePrompt(page, box, text);
    got = await readPromptText(box);
    if (!ok || !got || got.length < 20) {
      onProgress?.({ message: `prompt still empty after type (len=${got?.length || 0})` });
      return null;
    }
  }
  return box;
}

async function uploadReferences(page, referenceImages = [], onProgress) {
  const paths = (referenceImages || [])
    .map(r => (typeof r === "string" ? r : r?.path))
    .filter(p => p && existsSync(p))
    .map(p => resolve(p));
  if (!paths.length) return 0;

  // Never upload while Character editor is open — that creates 「제목 없는 캐릭터」
  if (await isCharacterEditorUi(page)) {
    onProgress?.({ message: "upload blocked: Character UI — escape first" });
    await ensureNotCharacterEditor(page, onProgress);
    await clickScenesSidebar(page, onProgress);
  }

  // Prefer composer-adjacent file inputs (bottom half), skip character-panel inputs
  const inputs = page.locator('input[type="file"]');
  const count = await inputs.count();
  const order = [];
  for (let i = 0; i < count; i++) {
    const input = inputs.nth(i);
    const meta = await input
      .evaluate(el => {
        const r = el.getBoundingClientRect();
        const inDialog = Boolean(el.closest('[role="dialog"], [aria-modal="true"]'));
        const nearChar =
          Boolean(el.closest('[class*="character" i], [data-testid*="character" i]')) ||
          /character|캐릭터/i.test(el.getAttribute("aria-label") || "") ||
          /character|캐릭터/i.test(el.getAttribute("name") || "");
        return {
          top: r.top || 0,
          bottom: r.bottom || 0,
          inDialog,
          nearChar,
          vh: window.innerHeight
        };
      })
      .catch(() => null);
    if (!meta) continue;
    if (meta.nearChar) continue;
    // Prefer inputs in lower half (composer / ingredients)
    const bottomBias = meta.top > meta.vh * 0.45 ? 0 : 100;
    order.push({ i, score: bottomBias + (meta.inDialog ? 50 : 0), inDialog: meta.inDialog });
  }
  order.sort((a, b) => a.score - b.score);

  for (const { i } of order.length ? order : [...Array(count).keys()].map(i => ({ i }))) {
    const input = inputs.nth(i);
    try {
      await input.setInputFiles(paths);
      onProgress?.({ message: `uploaded ${paths.length} reference(s) via file input #${i}` });
      await sleep(1500);
      // Upload can push Flow into Character create — leave immediately
      if (await isCharacterEditorUi(page)) {
        onProgress?.({ message: "upload triggered Character UI — escaping" });
        await ensureNotCharacterEditor(page, onProgress);
        await clickScenesSidebar(page, onProgress);
      }
      return paths.length;
    } catch {
      /* try next */
    }
  }

  // Click + / ingredients / upload near composer (avoid "캐릭터" and "에이전트" buttons)
  const uploadBtn = page
    .getByRole("button", {
      name: /upload|add media|add image|미디어|업로드|이미지 추가|ingredient|\+/i
    })
    .filter({ hasNotText: /캐릭터|character|에이전트|agent/i })
    .last();
  if (await uploadBtn.isVisible().catch(() => false)) {
    const [fileChooser] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 8000 }).catch(() => null),
      uploadBtn.click().catch(() => {})
    ]);
    if (fileChooser) {
      await fileChooser.setFiles(paths);
      onProgress?.({ message: `uploaded ${paths.length} reference(s) via file chooser` });
      await sleep(1500);
      await ensureNotAgentMode(page, onProgress);
      if (await isCharacterEditorUi(page)) {
        onProgress?.({ message: "chooser upload triggered Character UI — escaping" });
        await ensureNotCharacterEditor(page, onProgress);
        await clickScenesSidebar(page, onProgress);
      }
      return paths.length;
    }
  }
  await ensureNotAgentMode(page, onProgress);
  onProgress?.({ message: "reference upload skipped — no file input found" });
  return 0;
}

/**
 * Click Flow generate control — white circular button with right-arrow on the
 * bottom-right of the composer (next to model chip like "Nano Banana Pro").
 * Returns { ok, method, x?, y? }.
 */
async function clickGenerate(page, onProgress) {
  // Wait for send to enable after typing (Flow enables arrow only when prompt non-empty)
  await sleep(500);

  // Prefer white-arrow first — /생성/i name match can hit wrong Korean UI chrome
  // 1) DOM score: bottom-right circular / square white-ish send with arrow SVG
  const hit = await page.evaluate(() => {
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const candidates = [];
    const nodes = [
      ...document.querySelectorAll("button"),
      ...document.querySelectorAll('[role="button"]'),
      ...document.querySelectorAll("div[tabindex='0']")
    ];
    for (const el of nodes) {
      if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;
      const r = el.getBoundingClientRect();
      if (r.width < 28 || r.height < 28 || r.width > 72 || r.height > 72) continue;
      // Bottom 40% and right 40% of viewport (composer bar)
      if (r.top < vh * 0.55) continue;
      if (r.left < vw * 0.45) continue;
      // Prefer roughly circular / square
      const ratio = r.width / r.height;
      if (ratio < 0.7 || ratio > 1.4) continue;

      const style = window.getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") continue;
      const bg = style.backgroundColor || "";
      // white / near-white / light gray fill (common for Flow send)
      const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
      let whiteScore = 0;
      if (m) {
        const [rr, gg, bb] = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (rr > 220 && gg > 220 && bb > 220) whiteScore = 30;
        else if (rr > 180 && gg > 180 && bb > 180) whiteScore = 10;
      }
      // Arrow SVG / path inside
      const html = (el.innerHTML || "").toLowerCase();
      const hasArrow =
        !!el.querySelector("svg") ||
        /arrow|send|path/i.test(html) ||
        /m\s*[\d.]+\s+[\d.]+/i.test(html);
      if (!hasArrow && whiteScore === 0) continue;

      const x = r.x + r.width / 2;
      const y = r.y + r.height / 2;
      // Prefer bottom-most then right-most
      const score = whiteScore + (hasArrow ? 40 : 0) + r.top / vh * 20 + r.left / vw * 20;
      candidates.push({ x, y, score, w: r.width, h: r.height, whiteScore, hasArrow });
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0] || null;
  });

  if (hit) {
    await page.mouse.click(hit.x, hit.y).catch(() => {});
    await sleep(200);
    await page.keyboard.press("Control+Enter").catch(() => {});
    onProgress?.({
      message: `click generate white-arrow @${Math.round(hit.x)},${Math.round(hit.y)} w=${Math.round(hit.w)} score=${Math.round(hit.score)} + Control+Enter`
    });
    return { ok: true, method: "white-arrow", ...hit };
  }

  // 2) Aria / role labels (strict — avoid broad /생성/ matching unrelated chrome)
  const labeled = [
    page.getByRole("button", { name: /^(send|generate|create|만들기|제출)$/i }).last(),
    page.locator('button[aria-label*="Generate" i], button[aria-label*="Send" i], button[aria-label*="보내"]').last(),
    page.locator('[role="button"][aria-label*="Send" i], [role="button"][aria-label*="Generate" i]').last()
  ];
  for (const loc of labeled) {
    if (await loc.isVisible().catch(() => false)) {
      const disabled = await loc.isDisabled().catch(() => false);
      if (!disabled) {
        await loc.click({ force: true }).catch(() => {});
        onProgress?.({ message: "click generate via aria/role" });
        return { ok: true, method: "aria" };
      }
    }
  }

  // 3) Named generate/create buttons — avoid bare /생성/ (false positives)
  const names = [/^generate$/i, /^create$/i, /^만들기$/, /^submit$/i, /^send$/i];
  for (const re of names) {
    const btn = page.getByRole("button", { name: re }).last();
    if (await btn.isVisible().catch(() => false)) {
      const disabled = await btn.isDisabled().catch(() => false);
      if (!disabled) {
        await btn.click({ force: true }).catch(() => {});
        onProgress?.({ message: `click generate name=${re}` });
        return { ok: true, method: "name" };
      }
    }
  }

  // 4) Keyboard fallbacks
  onProgress?.({ message: "click generate fallback Ctrl+Enter" });
  await page.keyboard.press("Control+Enter").catch(() => {});
  return { ok: true, method: "keyboard" };
}

async function trySelectImageMode(page) {
  // Switch to Image if Video is default
  const imageTab = page.getByRole("button", { name: /^(image|이미지)$/i }).first();
  if (await imageTab.isVisible().catch(() => false)) {
    await imageTab.click().catch(() => {});
    await sleep(400);
  }
  const imageOpt = page.getByText(/^(Image|이미지)$/i).first();
  if (await imageOpt.isVisible().catch(() => false)) {
    await imageOpt.click().catch(() => {});
  }
}

/**
 * Best-effort aspect ratio control (16:9 scene / 3:4 identity sheet).
 * Flow UI labels vary by locale (16:9, 3:4, 세로, 가로…).
 */
async function trySelectAspectRatio(page, aspectRatio, onProgress) {
  const target = String(aspectRatio || "16:9").replace(/\s/g, "");
  const wantPortrait = /^(3:4|2:3|9:16|4:5)$/i.test(target);

  // If a ratio chip already shows the target, done
  const already = page.getByRole("button", { name: new RegExp(target.replace(":", "\\s*:\\s*"), "i") }).first();
  if (await already.isVisible().catch(() => false)) {
    const txt = (await already.innerText().catch(() => "")) || "";
    if (new RegExp(target.replace(":", "\\s*:\\s*"), "i").test(txt)) {
      onProgress?.({ message: `aspect already ${target}` });
      return true;
    }
  }

  // Open any control that looks like aspect / ratio / dimensions
  const openers = [
    page.getByRole("button", { name: /\d+\s*:\s*\d+/i }).last(),
    page.getByRole("button", { name: /aspect|ratio|비율|가로|세로|frame/i }).first(),
    page.locator('button:has-text("16:9")').last(),
    page.locator('button:has-text("1:1")').last()
  ];
  for (const loc of openers) {
    if (await loc.isVisible().catch(() => false)) {
      await loc.click().catch(() => {});
      await sleep(500);
      break;
    }
  }

  const optionNames = wantPortrait
    ? [/3\s*:\s*4/, /2\s*:\s*3/, /9\s*:\s*16/, /4\s*:\s*5/, /세로|portrait|vertical/i]
    : [/16\s*:\s*9/, /가로|landscape|widescreen/i, /1\s*:\s*1/];

  for (const re of optionNames) {
    const opt = page.getByRole("menuitem", { name: re }).first();
    if (await opt.isVisible().catch(() => false)) {
      await opt.click().catch(() => {});
      onProgress?.({ message: `selected aspect option ${re}` });
      await sleep(400);
      return true;
    }
    const btn = page.getByRole("button", { name: re }).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click().catch(() => {});
      onProgress?.({ message: `clicked aspect button ${re}` });
      await sleep(400);
      return true;
    }
    const text = page.getByText(re).first();
    if (await text.isVisible().catch(() => false)) {
      await text.click().catch(() => {});
      onProgress?.({ message: `clicked aspect text ${re}` });
      await sleep(400);
      return true;
    }
  }
  onProgress?.({ message: `aspect select best-effort failed for ${target}` });
  return false;
}

/**
 * If identity mode received a landscape frame, center-crop to 3:4 PNG.
 * Prefer real portrait harvest; this is a fallback when Flow ignores ratio UI.
 */
async function maybeCropIdentityPortrait(buf, onProgress) {
  if (!buf || buf.length < 50_000) return buf;
  // detect dims via PNG/JPEG headers lightly
  let w = 0;
  let h = 0;
  if (buf[0] === 0x89 && buf[1] === 0x50) {
    w = buf.readUInt32BE(16);
    h = buf.readUInt32BE(20);
  } else if (buf[0] === 0xff && buf[1] === 0xd8) {
    // use sharp
  } else {
    return buf;
  }
  try {
    const sharp = (await import("sharp")).default;
    const meta = await sharp(buf).metadata();
    w = meta.width || w;
    h = meta.height || h;
    if (!w || !h) return buf;
    const aspect = w / h;
    if (aspect >= 0.65 && aspect <= 0.95) return buf; // already portrait
    if (aspect < 1.2) return buf; // near square — leave
    // Center crop to 3:4
    const targetA = 3 / 4;
    let cropW = w;
    let cropH = h;
    let left = 0;
    let top = 0;
    if (w / h > targetA) {
      cropW = Math.round(h * targetA);
      left = Math.round((w - cropW) / 2);
    } else {
      cropH = Math.round(w / targetA);
      top = Math.round((h - cropH) / 2);
    }
    // Upscale to at least 768×1024 so quality gate min-edge passes
    const out = await sharp(buf)
      .extract({ left, top, width: cropW, height: cropH })
      .resize(768, 1024, { fit: "cover" })
      .png()
      .toBuffer();
    onProgress?.({
      message: `identity center-crop ${w}x${h} → 768x1024 via ${cropW}x${cropH} (${out.length}b)`
    });
    return out;
  } catch (e) {
    onProgress?.({ message: `identity crop skipped: ${e.message}` });
    return buf;
  }
}

/**
 * Wait until Flow UI no longer looks mid-generation.
 * Prevents closing the window while the progress UI is still finishing.
 */
async function waitForGenerationIdle(page, { onProgress, maxMs = 8_000 } = {}) {
  const deadline = Date.now() + Number(maxMs || 8_000);
  let lastBusy = true;
  while (Date.now() < deadline) {
    const busy = await page
      .evaluate(() => {
        const t = document.body?.innerText || "";
        // Strict Korean/English busy markers on Flow (do NOT include static terms like Loading / 잠시만)
        if (/생성 중|생성중|Generating|processing|처리 중|만들고 있/i.test(t)) return true;
        // Progressbar / aria-busy
        if (document.querySelector('[aria-busy="true"], [role="progressbar"]')) return true;
        return false;
      })
      .catch(() => false);
    if (!busy) {
      if (lastBusy) onProgress?.({ message: "generation UI idle — safe to proceed" });
      return true;
    }
    lastBusy = true;
    onProgress?.({ message: "waiting for generation UI to finish before close/next…" });
    await sleep(1500);
  }
  onProgress?.({ message: "generation UI still busy after settle wait — continuing anyway" });
  return false;
}

/**
 * Detect Flow "Character" editor stuck state (e.g. 「제목 없는 캐릭터」).
 * URL /character/ alone is enough — do not require body text.
 */
async function isCharacterEditorUi(page) {
  const url = page.url() || "";
  // Match /character/UUID, /characters list, and similar character surfaces
  if (/\/characters?(\/|$|\?)/i.test(url)) return true;
  const body = await page.locator("body").innerText().catch(() => "");
  if (/제목 없는 캐릭터|캐릭터 정보\s*\(|Untitled character|Create a character|캐릭터 만들기/i.test(body)) {
    return true;
  }
  // Sidebar: 캐릭터 selected without 장면 active — weak signal via page title/heading
  if (/제목 없는 캐릭터/i.test(body)) return true;
  return false;
}

/**
 * Click left rail 「장면」(Scenes) — never 「캐릭터」.
 * Flow KO sidebar: 모든 미디어 / 캐릭터 / 장면 / 도구
 */
async function clickScenesSidebar(page, onProgress) {
  const candidates = [
    page.getByRole("button", { name: /^(장면|scenes?)$/i }),
    page.getByRole("link", { name: /^(장면|scenes?)$/i }),
    page.getByRole("tab", { name: /^(장면|scenes?)$/i }),
    page.locator('nav, [role="navigation"], aside').getByText(/^(장면|Scenes?)$/i),
    page.getByText(/^(장면)$/)
  ];
  for (const loc of candidates) {
    const el = loc.first();
    if (!(await el.isVisible().catch(() => false))) continue;
    // Avoid matching "캐릭터" accidentally
    const t = ((await el.innerText().catch(() => "")) || "").trim();
    if (/캐릭터|character/i.test(t) && !/장면|scene/i.test(t)) continue;
    await el.click({ timeout: 5000 }).catch(() => {});
    onProgress?.({ message: `clicked Scenes sidebar (${t || "장면"})` });
    await page.waitForURL(u => !/\/characters?/i.test(u.toString()), { timeout: 8000 }).catch(() => {});
    await sleep(900);
    return true;
  }
  return false;
}

async function clickCharactersSidebar(page, onProgress) {
  const candidates = [
    page.getByRole("button", { name: /^(캐릭터|characters?)$/i }),
    page.getByRole("link", { name: /^(캐릭터|characters?)$/i }),
    page.getByRole("tab", { name: /^(캐릭터|characters?)$/i }),
    page.locator('nav, [role="navigation"], aside').getByText(/^(캐릭터|Characters?)$/i),
    page.getByText(/^(캐릭터)$/)
  ];
  for (const loc of candidates) {
    const el = loc.first();
    if (!(await el.isVisible().catch(() => false))) continue;
    const t = ((await el.innerText().catch(() => "")) || "").trim();
    if (/장면|scene/i.test(t)) continue;
    await el.click({ timeout: 5000 }).catch(() => {});
    onProgress?.({ message: `clicked Characters sidebar (${t || "캐릭터"})` });
    await sleep(900);
    return true;
  }
  return false;
}

function getFlowHandle(charId) {
  if (!charId) return null;
  const clean = String(charId).toLowerCase();
  if (clean.includes("female-019") || clean.includes("옥분")) return "okbun";
  if (clean.includes("male-003") || clean.includes("판술")) return "pansul";
  if (clean.includes("male-016") || clean.includes("석주")) return "seokju";
  if (clean.includes("male-008") || clean.includes("윤재")) return "yunjae";
  if (clean.includes("male-011") || clean.includes("명규")) return "myeonggyu";
  if (clean.includes("female-003") || clean.includes("연화")) return "yeonhwa";
  return clean.replace(/[^a-z0-9]/g, "");
}

const registeredProfileHandles = new Map();

async function ensureFlowCharactersRegistered(page, referenceImages = [], profileDir = "", onProgress = null) {
  const charsToRegister = [];
  const seenHandles = new Set();

  for (const r of referenceImages) {
    const handle = getFlowHandle(r?.charId);
    const pathStr = typeof r === "string" ? r : r?.path;
    if (handle && pathStr && !seenHandles.has(handle)) {
      seenHandles.add(handle);
      const dir = pathStr.endsWith(".png") ? pathStr.slice(0, pathStr.lastIndexOf("/")) : pathStr;
      const namedPng = join(dir, `${handle}.png`);
      const targetPath = existsSync(namedPng) ? namedPng : pathStr;
      if (existsSync(targetPath)) {
        charsToRegister.push({ handle, path: resolve(targetPath) });
      }
    }
  }

  if (!charsToRegister.length) return;

  const profileKey = String(profileDir || "default");
  let profSet = registeredProfileHandles.get(profileKey);
  if (!profSet) {
    profSet = new Set();
    registeredProfileHandles.set(profileKey, profSet);
  }

  const unverified = charsToRegister.filter(c => !profSet.has(c.handle));
  if (!unverified.length) {
    onProgress?.({ message: `all characters already registered for profile ${profileKey} — skip sidebar check` });
    return;
  }

  onProgress?.({ message: `checking registration for characters: ${unverified.map(c => c.handle).join(", ")}` });

  // 1) Navigate to characters page
  const clicked = await clickCharactersSidebar(page, onProgress);
  if (!clicked) {
    onProgress?.({ message: "failed to click characters sidebar — skipping native registration" });
    return;
  }
  await sleep(1200);

  for (const char of unverified) {
    const bodyText = await page.locator("body").innerText().catch(() => "");
    const registered = new RegExp(`@${char.handle}\\b`, "i").test(bodyText);

    if (registered) {
      onProgress?.({ message: `character @${char.handle} is already registered on page` });
      profSet.add(char.handle);
      continue;
    }

    onProgress?.({ message: `registering character @${char.handle} natively` });

    // Click create character button
    const createBtn = page.getByRole("button", { name: /캐릭터 만들기|create character|create a character|new character/i }).first();
    if (await createBtn.isVisible().catch(() => false)) {
      await createBtn.click().catch(() => {});
      await sleep(1200);

      // Input handle name
      const nameInput = page.locator('input[type="text"], textarea, [placeholder*="이름" i], [placeholder*="name" i]').first();
      if (await nameInput.isVisible().catch(() => false)) {
        await nameInput.click().catch(() => {});
        await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
        await page.keyboard.press("Backspace").catch(() => {});
        await page.keyboard.insertText(char.handle);
        await sleep(400);
      }

      // Upload identity image
      const fileInput = page.locator('input[type="file"]').first();
      if (await fileInput.isVisible().catch(() => false)) {
        await fileInput.setInputFiles(char.path);
        await sleep(2500);
      }

      // Save character
      const saveBtn = page.getByRole("button", { name: /저장|save|create|만들기/i }).first();
      if (await saveBtn.isVisible().catch(() => false)) {
        await saveBtn.click().catch(() => {});
        await sleep(2500);
        onProgress?.({ message: `character @${char.handle} saved successfully` });
      }
    }
    profSet.add(char.handle);
  }

  // Go back to scenes
  await clickScenesSidebar(page, onProgress);
  await sleep(800);
}

/**
 * Pin to project root + Scenes rail (implementation plan: ensureCleanScenesSurface).
 * Prefer exact /project/UUID recovery over home CTA when possible.
 */
async function ensureCleanScenesSurface(page, onProgress) {
  const url = page.url() || "";
  const projectBase = url.match(/^(https?:\/\/[^/]+\/fx\/(?:ko\/)?tools\/flow\/project\/[^/?#]+)/i);
  if (projectBase) {
    const dest = projectBase[1];
    if (url !== dest && /\/characters?/i.test(url)) {
      onProgress?.({ message: `ensureCleanScenesSurface → project root` });
      await page.goto(dest, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
      await sleep(1000);
    }
  } else if (/\/characters?/i.test(url)) {
    onProgress?.({ message: "ensureCleanScenesSurface → Flow home (no project id)" });
    await page.goto(FLOW_URL, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
    await sleep(1200);
    await enterFlowEditor(page, onProgress);
  }
  await dismissMediaLibrary(page, onProgress);
  await trySelectImageMode(page);
  await clickScenesSidebar(page, onProgress);
  await dismissMediaLibrary(page, onProgress);
  await ensureNotAgentMode(page, onProgress);
  const stillChar = await isCharacterEditorUi(page);
  onProgress?.({
    message: `ensureCleanScenesSurface done characterUi=${stillChar} url=${(page.url() || "").slice(0, 100)}`
  });
  return !stillChar;
}

/**
 * Detect Flow quota / rate-limit toasts for fast account failover.
 */
async function detectFlowQuotaOrLimit(page) {
  const isQuota = await page
    .evaluate(() => {
      const els = document.querySelectorAll(
        '[role="alert"], [role="status"], snack-bar-container, div[class*="toast"], div[class*="snack"], div[class*="error"], div[class*="banner"]'
      );
      const toastText = [...els].map(el => el.innerText || el.textContent || "").join(" ");
      const text = (document.body?.innerText || "") + " " + toastText;
      return /generation limit|reached your limit|quota|크레딧|한도|생성 한도|더 이상 생성|limit reached|try again later|too many requests|something went wrong|unable to generate/i.test(
        text
      );
    })
    .catch(() => false);
  return isQuota;
}

/**
 * Leave Character-only editor and return to a project/image workspace for scene gen.
 */
async function ensureNotCharacterEditor(page, onProgress) {
  if (!(await isCharacterEditorUi(page))) return false;
  onProgress?.({ message: "Character UI detected — escaping to Scenes/project mode" });

  // 1) Project root pin (stronger than Escape-only)
  if (await ensureCleanScenesSurface(page, onProgress)) {
    onProgress?.({ message: "left Character UI via ensureCleanScenesSurface" });
    return true;
  }

  // 2) If URL is .../character/..., strip to project root first
  const url = page.url() || "";
  const projectBase = url.match(/^(https?:\/\/[^/]+\/fx\/(?:ko\/)?tools\/flow\/project\/[^/?#]+)/i);
  if (projectBase) {
    const dest = projectBase[1];
    if (!/\/character/i.test(dest) && url !== dest) {
      onProgress?.({ message: `navigate off /character → project root` });
      await page.goto(dest, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
      await sleep(1200);
    }
  }

  await page.keyboard.press("Escape").catch(() => {});
  await sleep(300);
  const back = page.getByRole("button", { name: /^(back|뒤로|닫기|close)$/i }).first();
  if (await back.isVisible().catch(() => false)) {
    await back.click().catch(() => {});
    await sleep(600);
  }

  // 2) Prefer Scenes sidebar (not Character)
  await clickScenesSidebar(page, onProgress);

  // 3) New project / Image mode as fallback
  const candidates = [
    page.getByRole("button", { name: /new project|새 프로젝트|create project/i }),
    page.getByRole("link", { name: /new project|새 프로젝트/i }),
    page.getByRole("button", { name: /^(image|이미지|images)$/i })
  ];
  for (const loc of candidates) {
    const el = loc.first();
    if (await el.isVisible().catch(() => false)) {
      await el.click().catch(() => {});
      await sleep(1000);
      break;
    }
  }
  await enterFlowEditor(page, onProgress);
  await trySelectImageMode(page);
  await clickScenesSidebar(page, onProgress);

  if (await isCharacterEditorUi(page)) {
    // Hard reset: Flow home → fresh editor (never resume character URL)
    onProgress?.({ message: "Character UI still stuck — hard navigate to Flow home + new project" });
    await page.goto(FLOW_URL, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
    await sleep(1500);
    await enterFlowEditor(page, onProgress);
    await trySelectImageMode(page);
    await clickScenesSidebar(page, onProgress);
  }
  if (await isCharacterEditorUi(page)) {
    onProgress?.({ message: "warning: still looks like Character UI after escape" });
    return false;
  }
  onProgress?.({ message: "left Character UI — on Scenes/project surface" });
  return true;
}

/**
 * Ensure image/scene generation surface (not video-only, not stuck character page).
 * For scene mode: force Scenes rail + leave /character/ URLs.
 */
async function ensureImageProject(page, onProgress) {
  await ensureNotCharacterEditor(page, onProgress);
  await trySelectImageMode(page);
  await clickScenesSidebar(page, onProgress);
  await dismissMediaLibrary(page, onProgress);
  // Final guard
  if (await isCharacterEditorUi(page)) {
    onProgress?.({ message: "ensureImageProject: still Character — hard reset" });
    await page.goto(FLOW_URL, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
    await sleep(1200);
    await enterFlowEditor(page, onProgress);
    await trySelectImageMode(page);
    await clickScenesSidebar(page, onProgress);
  }
}

/**
 * Scene-only: open a clean project so session reuse never stays on /character/*.
 */
async function ensureFreshSceneProject(page, onProgress) {
  onProgress?.({ message: "fresh scene project: Flow home → editor → Scenes" });
  await page.goto(FLOW_URL, { waitUntil: "domcontentloaded", timeout: 90_000 }).catch(() => {});
  await sleep(1200);
  await dismissCookies(page);
  await enterFlowEditor(page, onProgress);
  await trySelectImageMode(page);
  await clickScenesSidebar(page, onProgress);
  await dismissMediaLibrary(page, onProgress);
  if (await isCharacterEditorUi(page)) {
    await ensureNotCharacterEditor(page, onProgress);
  }
  const url = page.url() || "";
  onProgress?.({ message: `scene project ready url=${url.slice(0, 120)}` });
  return !(await isCharacterEditorUi(page));
}

/**
 * Capture largest new image from page (img src blob/data/https).
 * imageMode "scene" = 16:9-ish; "identity" = 3:4 portrait sheet.
 * @returns {Promise<Buffer|null>}
 */
async function harvestResultImage(
  page,
  {
    timeoutMs,
    onProgress,
    beforeUrls,
    rejectHashes = [],
    clickStartedAt = 0,
    imageMode = "scene",
    /** If set, re-fill composer before re-click (prompt clears after submit) */
    promptForRetry = null
  }
) {
  const deadline = Date.now() + timeoutMs;
  const started = clickStartedAt || Date.now();
  const minWaitMs = 12_000;
  let lastLog = 0;
  const networkImages = [];
  const reject = new Set(rejectHashes || []);
  const seenNetworkHashes = new Set();
  const isIdentity = imageMode === "identity" || imageMode === "portrait";
  // Identity: accept portrait primarily; also accept large landscape for post-crop
  const minBytes = isIdentity ? 100_000 : 80_000;
  const aspectMin = isIdentity ? 0.55 : 1.35;
  const aspectMax = isIdentity ? 2.2 : 2.2; // identity may get 16:9 until UI ratio sticks
  const preferMinBytes = isIdentity ? 120_000 : 200_000;
  const identityPreferPortrait = isIdentity;
  const retryPrompt = promptForRetry ? String(promptForRetry) : null;

  function probeDims(buf) {
    if (!buf || buf.length < 24) return null;
    if (buf[0] === 0x89 && buf[1] === 0x50) {
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = buf[i + 1];
        if (marker === 0xd9 || marker === 0xda) break;
        const len = buf.readUInt16BE(i + 2);
        if (
          marker >= 0xc0 &&
          marker <= 0xcf &&
          marker !== 0xc4 &&
          marker !== 0xc8 &&
          marker !== 0xcc
        ) {
          return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
        }
        i += 2 + len;
      }
    }
    return null;
  }

  function acceptBytes(buf, label) {
    if (!buf || buf.length < minBytes) {
      if (buf && buf.length >= 12_000)
        onProgress?.({ message: "skip small image " + buf.length + "b (" + label + ")" });
      return null;
    }
    const hash = createHash("sha256").update(buf).digest("hex");
    if (reject.has(hash)) {
      onProgress?.({ message: "skip rejected ref hash (" + label + ")" });
      return null;
    }
    const head = buf.slice(0, Math.min(buf.length, 200_000)).toString("latin1");
    if (/PROVISIONAL|replace with Flow/i.test(head)) {
      onProgress?.({ message: "skip provisional placeholder (" + label + ")" });
      return null;
    }
    const dim = probeDims(buf);
    if (dim?.w && dim?.h) {
      const aspect = dim.w / dim.h;
      // Allow 1.0 (1000x1000) square or 16:9 landscape for scene mode
      const sceneAspectOk = !isIdentity && (aspect >= 0.8 && aspect <= 2.2);
      if (!isIdentity && !sceneAspectOk) {
        onProgress?.({
          message: "skip bad aspect " + dim.w + "x" + dim.h + " mode=" + imageMode + " (" + label + ")"
        });
        return null;
      }
      // Identity: prefer portrait; allow square/landscape for later center-crop
      if (isIdentity) {
        const portrait = aspect >= 0.55 && aspect <= 0.95;
        const nonPortraitOk = aspect >= 0.95 && aspect <= 2.2 && buf.length >= 80_000;
        if (!portrait && !nonPortraitOk) {
          onProgress?.({
            message: "skip identity aspect " + dim.w + "x" + dim.h + " (" + label + ")"
          });
          return null;
        }
      }
      if (Math.min(dim.w, dim.h) < 400) {
        onProgress?.({ message: "skip tiny dims " + dim.w + "x" + dim.h + " (" + label + ")" });
        return null;
      }
    }
    return buf;
  }

  const onResponse = async res => {
    try {
      const ct = (res.headers()["content-type"] || "").toLowerCase();
      const url = res.url();
      if (!/image\/(png|jpeg|jpg|webp)/i.test(ct) && !/\.(png|jpe?g|webp)(\?|$)/i.test(url)) return;
      if (beforeUrls?.includes(url)) return;
      if (res.status() < 200 || res.status() >= 400) return;
      if (Date.now() - started < 2000) return;
      const buf = await res.body().catch(() => null);
      if (buf && buf.length > 12_000) {
        const hash = createHash("sha256").update(buf).digest("hex");
        if (reject.has(hash) || seenNetworkHashes.has(hash)) return;
        seenNetworkHashes.add(hash);
        // Only accept images arriving after generate click (false-harvest guard)
        if (Date.now() < started + 1500) return;
        networkImages.push({ url, bytes: Buffer.from(buf), n: buf.length, hash });
      }
    } catch {
      /* ignore */
    }
  };
  page.on("response", onResponse);

  let reclicks = 0;
  let lastReclickAt = started;

  try {
    while (Date.now() < deadline) {
      // Quota / rate limit → fail fast for account router failover
      if (await detectFlowQuotaOrLimit(page)) {
        onProgress?.({ message: "Flow quota/limit toast detected — abort harvest" });
        throw Object.assign(new Error("FLOW_QUOTA_EXCEEDED: generation limit / quota toast"), {
          code: "FLOW_QUOTA_EXCEEDED",
          failureCode: "FLOW_QUOTA_EXCEEDED"
        });
      }

      // Toast: "프롬프트를 입력해야 합니다" — re-fill only when generation not already busy
      const toastState = await page
        .evaluate(() => {
          const t = document.body?.innerText || "";
          return {
            needPrompt: /프롬프트를 입력해야\s*합니다|enter a prompt|prompt is required/i.test(t),
            busy: /생성 중|generating|loading|처리 중|만들고 있/i.test(t)
          };
        })
        .catch(() => ({ needPrompt: false, busy: false }));
      if (toastState.needPrompt && !toastState.busy && retryPrompt) {
        onProgress?.({ message: "Flow toast: prompt required — re-filling composer" });
        await ensurePromptFilled(page, retryPrompt, onProgress);
        await sleep(300);
      }

      // If generate never started (no network images), re-click white arrow conservatively
      const elapsed = Date.now() - started;
      if (
        networkImages.length === 0 &&
        elapsed > 45_000 &&
        Date.now() - lastReclickAt > 45_000 &&
        reclicks < 1 &&
        !toastState.busy
      ) {
        reclicks++;
        lastReclickAt = Date.now();
        onProgress?.({
          message: `no network images after ${Math.round(elapsed / 1000)}s — re-click generate (#${reclicks})`
        });
        // Prompt often clears after first click → re-fill or Flow shows "프롬프트를 입력해야 합니다"
        if (retryPrompt) {
          const filled = await ensurePromptFilled(page, retryPrompt, onProgress);
          if (!filled) {
            onProgress?.({ message: "skip re-click — could not re-fill prompt" });
            await sleep(2000);
            continue;
          }
        }
        await clickGenerate(page, onProgress);
      }

      if (Date.now() - started >= minWaitMs && networkImages.length) {
        networkImages.sort((a, b) => b.n - a.n);
        for (const top of networkImages) {
          const ok = acceptBytes(top.bytes, "network");
          if (ok) {
            onProgress?.({ message: "harvested network image " + top.n + " bytes" });
            return ok;
          }
        }
      }

      const found = await page.evaluate(async prevSet => {
        function toDataUrl(src, w, h) {
          return { src, dataUrl: null, w, h };
        }
        const scored = [];
        for (const img of document.querySelectorAll("img")) {
          const src = img.currentSrc || img.src || "";
          if (!src || src.startsWith("data:image/svg") || src.includes("avatar") || src.includes("logo"))
            continue;
          if (prevSet.includes(src)) continue;
          const w = img.naturalWidth || img.width || 0;
          const h = img.naturalHeight || img.height || 0;
          if (w < 400 || h < 400) continue;
          scored.push({ src, w, h, area: w * h });
        }
        for (const el of document.querySelectorAll("[style*='background']")) {
          const bg = getComputedStyle(el).backgroundImage || "";
          const m = bg.match(/url\(["']?(https?:[^"')]+|data:image[^"')]+)/i);
          if (!m) continue;
          const src = m[1];
          if (prevSet.includes(src)) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 400 || r.height < 400) continue;
          scored.push({ src, w: r.width, h: r.height, area: r.width * r.height });
        }
        scored.sort((a, b) => b.area - a.area);
        if (!scored.length) return null;
        const top = scored[0];
        try {
          if (top.src.startsWith("data:")) {
            return { src: top.src, dataUrl: top.src, w: top.w, h: top.h };
          }
          const res = await fetch(top.src, { credentials: "include" });
          const blob = await res.blob();
          if (blob.size < 4000) return toDataUrl(top.src, top.w, top.h);
          const buf = await blob.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let binary = "";
          for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
          const b64 = btoa(binary);
          const mime = blob.type || "image/png";
          return { src: top.src, dataUrl: "data:" + mime + ";base64," + b64, w: top.w, h: top.h };
        } catch {
          return toDataUrl(top.src, top.w, top.h);
        }
      }, beforeUrls || []);

      if (Date.now() - started >= minWaitMs && found?.dataUrl) {
        const m = found.dataUrl.match(/^data:([^;]+);base64,(.+)$/);
        if (m) {
          const buf = Buffer.from(m[2], "base64");
          const ok = acceptBytes(buf, "dom");
          if (ok && found.w >= 400 && found.h >= 400) {
            onProgress?.({ message: "harvested image " + found.w + "x" + found.h });
            return ok;
          }
        }
      }

      if (Date.now() - started >= minWaitMs) {
        const dl = page.getByRole("button", { name: /download|다운로드|save/i }).first();
        if (await dl.isVisible().catch(() => false)) {
          const [download] = await Promise.all([
            page.waitForEvent("download", { timeout: 5000 }).catch(() => null),
            dl.click().catch(() => {})
          ]);
          if (download) {
            const stream = await download.createReadStream().catch(() => null);
            if (stream) {
              const chunks = [];
              for await (const c of stream) chunks.push(c);
              const buf = Buffer.concat(chunks);
              const ok = acceptBytes(buf, "download");
              if (ok) {
                onProgress?.({ message: "harvested via download " + ok.length + " bytes" });
                return ok;
              }
            }
          }
        }
      }

      if (Date.now() - lastLog > 10_000) {
        onProgress?.({
          message:
            "waiting for generated image… (net=" +
            networkImages.length +
            ", t=" +
            Math.round((Date.now() - started) / 1000) +
            "s)"
        });
        lastLog = Date.now();
      }
      await sleep(2000);
    }
  } finally {
    page.off("response", onResponse);
  }
  return null;
}

async function snapshot(page, dir, name) {
  try {
    ensureDir(dir);
    await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
  } catch {
    /* ignore */
  }
}

/**
 * Classify Playwright / Flow failures into stable error codes for operators.
 * @param {unknown} err
 * @returns {{ code: string, failureCode: string, kind: string, message: string }}
 */
export function classifyFlowLiveError(err) {
  const message = String(err?.message || err || "unknown");
  const name = String(err?.name || "");
  const lower = message.toLowerCase();

  // Preserve already-classified Flow codes
  if (err?.code && String(err.code).startsWith("FLOW_")) {
    return {
      code: String(err.code),
      failureCode: String(err.failureCode || err.code),
      kind: String(err.code).replace(/^FLOW_/, "").toLowerCase(),
      message
    };
  }

  const isTimeout =
    name === "TimeoutError" ||
    /timeout/i.test(message) ||
    /exceeded/i.test(lower) && /timeout|waiting/i.test(lower);

  if (isTimeout) {
    if (/selector|locator|waiting for|getby|tobevisible|tohave/i.test(message)) {
      return {
        code: "FLOW_ELEMENT_TIMEOUT",
        failureCode: "FLOW_GENERATION_FAILED",
        kind: "element_timeout",
        message
      };
    }
    if (/navigation|goto|load|domcontentloaded|networkidle/i.test(message)) {
      return {
        code: "FLOW_PAGE_TIMEOUT",
        failureCode: "FLOW_GENERATION_FAILED",
        kind: "page_timeout",
        message
      };
    }
    return {
      code: "FLOW_PLAYWRIGHT_TIMEOUT",
      failureCode: "FLOW_GENERATION_FAILED",
      kind: "playwright_timeout",
      message
    };
  }

  if (/target closed|browser has been closed|context.*closed|page.*closed/i.test(message)) {
    return {
      code: "FLOW_BROWSER_CLOSED",
      failureCode: "FLOW_GENERATION_FAILED",
      kind: "browser_closed",
      message
    };
  }

  return {
    code: err?.code || "FLOW_GENERATION_FAILED",
    failureCode: err?.failureCode || "FLOW_GENERATION_FAILED",
    kind: "unknown",
    message
  };
}

/**
 * Attach classification + diagnostic screenshot path onto an error.
 */
function enrichFlowLiveError(err, classification, diagnosticsPath = null) {
  const base = err instanceof Error ? err : new Error(classification.message);
  return Object.assign(base, {
    code: classification.code,
    failureCode: classification.failureCode,
    flowErrorKind: classification.kind,
    diagnosticsPath: diagnosticsPath || err?.diagnosticsPath || null,
    originalCode: err?.code || null
  });
}

/**
 * @param {object} args
 * @param {string} args.prompt
 * @param {string} [args.negativePrompt]
 * @param {Array} [args.referenceImages]
 * @param {string[]} [args.flowCharacters]
 * @param {string} args.chromePath
 * @param {string} args.profileDir
 * @param {string} [args.aspectRatio]
 * @param {number} [args.timeoutMs]
 * @param {number} [args.authWaitMs]
 * @param {string} [args.diagDir]
 * @param {(e:object)=>void} [args.onProgress]
 * @param {boolean} [args.keepOpen] — leave browser open after success (default false)
 * @param {boolean} [args.reuseSession] — keep Chrome open and reuse for next call on same profileDir
 * @returns {Promise<{ bytes: Buffer, backend: string, evidence: object }>}
 */
export async function generateFlowImageLive(args) {
  const reuseSession =
    args.reuseSession === true ||
    process.env.YADAM_FLOW_REUSE_SESSION === "1" ||
    process.env.YADAM_FLOW_KEEP_BROWSER === "1";
  const keepOpen =
    args.keepOpen === true ||
    process.env.YADAM_FLOW_KEEP_BROWSER === "1" ||
    reuseSession;
  const arHint = String(args.aspectRatio || "16:9");
  /** @type {"scene"|"identity"} */
  const imageMode =
    args.imageMode === "identity" || args.imageMode === "portrait"
      ? "identity"
      : args.imageMode === "scene"
        ? "scene"
        : /3\s*:\s*4|2\s*:\s*3|9\s*:\s*16/.test(arHint)
          ? "identity"
          : "scene";
  const {
    prompt,
    negativePrompt = null,
    referenceImages = [],
    flowCharacters = [],
    chromePath,
    profileDir,
    aspectRatio = "16:9",
    timeoutMs = 300_000,
    authWaitMs = Number(process.env.YADAM_FLOW_AUTH_WAIT_MS || 600_000),
    diagDir = null,
    onProgress,
    // Extra hashes to reject at harvest (e.g. prior slot images — prevent false re-harvest)
    rejectHashes: extraRejectHashes = []
  } = args;

  if (!prompt || !String(prompt).trim()) {
    throw Object.assign(new Error("prompt required"), {
      code: "FLOW_PROMPT_REQUIRED",
      failureCode: "FLOW_GENERATION_FAILED"
    });
  }
  if (!profileDir) {
    throw Object.assign(new Error("profileDir required"), {
      code: "FLOW_PROFILE_REQUIRED",
      failureCode: "FLOW_GENERATION_FAILED"
    });
  }

  ensureDir(profileDir);
  const diagnostics = diagDir || join(profileDir, "..", "flow-live-diag");
  ensureDir(diagnostics);

  let playwright;
  try {
    playwright = await import("playwright");
  } catch {
    throw Object.assign(new Error("playwright package not installed — run npm install playwright"), {
      code: "FLOW_PLAYWRIGHT_MISSING",
      failureCode: "FLOW_GENERATION_FAILED"
    });
  }

  let context;
  let page;
  let reused = false;
  const cached = reuseSession ? liveSessions.get(profileDir) : null;
  if (cached) {
    try {
      const pages = cached.context.pages();
      if (pages.length || cached.context.browser()?.isConnected?.() !== false) {
        context = cached.context;
        page = pages[0] || (await context.newPage());
        reused = true;
        onProgress?.({ message: `reusing open Chrome session ${profileDir}` });
      }
    } catch {
      await closeFlowLiveSessions(profileDir);
    }
  }

  if (!context) {
    onProgress?.({ message: `launching Chrome profile ${profileDir}` });
    context = await playwright.chromium.launchPersistentContext(profileDir, {
      executablePath: chromePath && existsSync(chromePath) ? chromePath : undefined,
      channel: chromePath && existsSync(chromePath) ? undefined : "chrome",
      headless: false,
      locale: "ko-KR",
      viewport: { width: 1280, height: 900 },
      acceptDownloads: true,
      args: [
        "--disable-blink-features=AutomationControlled",
        "--disable-features=IsolateOrigins,site-per-process",
        "--start-maximized",
        "--window-position=80,40"
      ]
    });
    page = context.pages()[0] || (await context.newPage());
    if (reuseSession) {
      liveSessions.set(profileDir, { context, page, chromePath });
    }
  }

  const evidence = {
    schemaVersion: "1.0.0",
    backend: "playwright-live",
    profileDir,
    flowUrl: FLOW_URL,
    aspectRatio,
    referenceCount: (referenceImages || []).length,
    flowCharacters: flowCharacters || [],
    startedAt: new Date().toISOString(),
    reusedSession: reused
  };

  try {
    page.setDefaultTimeout(30_000);

    // Fresh launch always navigates; reuse may still be stuck on /character/*
    const curUrl = page.url() || "";
    const onFlow = /labs\.google\/fx/i.test(curUrl);
    const onCharacter = /\/characters?(\/|$|\?)/i.test(curUrl);
    // Scene mode: always start from Flow home so we never reuse Character/list URL
    if (!reused || !onFlow || (imageMode === "scene" && onCharacter) || imageMode === "scene") {
      onProgress?.({
        message:
          imageMode === "scene"
            ? `scene mode: clean start → ${FLOW_URL}`
            : onCharacter
              ? `leave sticky Character URL → ${FLOW_URL}`
              : `goto ${FLOW_URL}`
      });
      await page.goto(FLOW_URL, { waitUntil: "domcontentloaded", timeout: 120_000 });
      await sleep(2000);
    } else {
      onProgress?.({ message: "already on Flow — preparing next generation" });
      await sleep(500);
    }
    await dismissCookies(page);
    await snapshot(page, diagnostics, `01-loaded-${Date.now()}`);

    // Auth gate (accounts.google.com) — landing "Sign in" text alone is not enough
    const authed = await waitForAuth(page, { timeoutMs: authWaitMs, onProgress });
    if (!authed) {
      await snapshot(page, diagnostics, "auth-timeout");
      throw Object.assign(new Error("FLOW_AUTH_TIMEOUT: sign in to Google Flow in the browser window"), {
        code: "FLOW_AUTH_TIMEOUT",
        failureCode: "FLOW_GENERATION_FAILED",
        actionRequired: true
      });
    }

    // Ensure on Flow tool page after login redirects
    if (!/tools\/flow/i.test(page.url())) {
      await page.goto(FLOW_URL, { waitUntil: "domcontentloaded", timeout: 120_000 });
      await sleep(2000);
    }
    await dismissCookies(page);

    // Marketing landing → real editor (Create with Google Flow)
    onProgress?.({ message: "entering Flow editor from landing if needed" });
    await enterFlowEditor(page, onProgress);
    await snapshot(page, diagnostics, `02-after-cta-${Date.now()}`);

    // CTA often redirects to AI Test Kitchen login — wait for user again
    if (await pageNeedsLogin(page)) {
      onProgress?.({
        message:
          "login wall after Create — 브라우저에서 계정 로그인을 완료해 주세요 (완료될 때까지 대기)"
      });
      const ok2 = await waitForAuth(page, { timeoutMs: authWaitMs, onProgress });
      if (!ok2) {
        await snapshot(page, diagnostics, "auth-timeout-after-cta");
        throw Object.assign(
          new Error("FLOW_AUTH_TIMEOUT: complete AI Test Kitchen / Google login in the browser"),
          {
            code: "FLOW_AUTH_TIMEOUT",
            failureCode: "FLOW_GENERATION_FAILED",
            actionRequired: true
          }
        );
      }
    }

    // Re-enter editor if needed after login
    await enterFlowEditor(page, onProgress);
    // Scene gen: always leave /character/* and pin Scenes rail (never generate on 제목 없는 캐릭터)
    if (imageMode === "scene") {
      // Session reuse often lands on .../character/UUID — hard refresh to clean project
      if (await isCharacterEditorUi(page) || /\/character\//i.test(page.url() || "")) {
        await ensureFreshSceneProject(page, onProgress);
      } else {
        await ensureImageProject(page, onProgress);
      }
      await trySelectAspectRatio(page, aspectRatio || "16:9", onProgress);
    } else {
      await trySelectImageMode(page);
      // Identity sheets may use character-adjacent UI; still prefer non-stuck surface
      await ensureNotCharacterEditor(page, onProgress).catch(() => {});
      await trySelectImageMode(page);
      await trySelectAspectRatio(page, aspectRatio || "3:4", onProgress);
    }
    await dismissMediaLibrary(page, onProgress);
    await snapshot(page, diagnostics, `03-ready-${Date.now()}`);

    // Extra wait for SPA hydration
    for (let i = 0; i < 20 && !(await findPromptBox(page)); i++) {
      await dismissMediaLibrary(page, onProgress);
      await sleep(1000);
    }

    // Guard before upload
    if (imageMode === "scene" && (await isCharacterEditorUi(page))) {
      onProgress?.({ message: "pre-upload still Character — fresh scene project" });
      await ensureFreshSceneProject(page, onProgress);
    }

    // Native character registration check
    await ensureFlowCharactersRegistered(page, referenceImages, profileDir, onProgress);

    // Upload refs only on Scenes surface (upload can bounce into Character create)
    await uploadReferences(page, referenceImages, onProgress);
    // Upload often opens media library — close it before typing into composer
    await dismissMediaLibrary(page, onProgress);
    await sleep(400);
    await dismissMediaLibrary(page, onProgress);
    await sleep(400);

    // Critical: re-pin Scenes after upload (upload often jumps to /characters list)
    if (imageMode === "scene") {
      let urlNow = page.url() || "";
      if (await isCharacterEditorUi(page) || /\/characters?/i.test(urlNow)) {
        onProgress?.({ message: "post-upload Character/list surface — pin Scenes without re-register" });
        // Prefer strip to project root then Scenes (keep uploaded media in project)
        const m = urlNow.match(
          /^(https?:\/\/[^/]+\/fx\/(?:ko\/)?tools\/flow\/project\/[^/?#]+)/i
        );
        if (m) {
          await page.goto(m[1], { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
          await sleep(1000);
        } else {
          await ensureFreshSceneProject(page, onProgress);
        }
        await clickScenesSidebar(page, onProgress);
        await trySelectImageMode(page);
        await trySelectAspectRatio(page, aspectRatio || "16:9", onProgress);
        await dismissMediaLibrary(page, onProgress);
        // If still character, hard reset + one re-upload on Scenes only
        if (await isCharacterEditorUi(page)) {
          onProgress?.({ message: "still Character after pin — fresh project + re-upload once" });
          await ensureFreshSceneProject(page, onProgress);
          await uploadReferences(page, referenceImages, onProgress);
          await dismissMediaLibrary(page, onProgress);
          urlNow = page.url() || "";
          if (/\/characters?/i.test(urlNow)) {
            const m2 = urlNow.match(
              /^(https?:\/\/[^/]+\/fx\/(?:ko\/)?tools\/flow\/project\/[^/?#]+)/i
            );
            if (m2) {
              await page.goto(m2[1], { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
              await sleep(800);
            }
          }
          await clickScenesSidebar(page, onProgress);
        }
      } else {
        await clickScenesSidebar(page, onProgress);
        await trySelectAspectRatio(page, aspectRatio || "16:9", onProgress);
      }
    }

    // Snapshot AFTER upload so identity/ref images are not mistaken for gen results
    const beforeUrls = await page.evaluate(() =>
      [...document.querySelectorAll("img")].map(i => i.currentSrc || i.src).filter(Boolean)
    );
    onProgress?.({ message: `baseline images locked: ${beforeUrls.length}` });
    onProgress?.({
      message: `pre-prompt surface characterUi=${await isCharacterEditorUi(page)} url=${(page.url() || "").slice(0, 100)}`
    });

    let fullPrompt = String(prompt);
    // Only prefix real Flow @handles (short alphanumeric), never raw character asset ids
    // e.g. avoid "@name-commoner-male-003" which is not a Flow character and confuses UI
    if (flowCharacters?.length) {
      const ats = flowCharacters
        .map(c => String(c).replace(/^@/, "").trim())
        .filter(c => c && !/^name[-_]/i.test(c) && c.length <= 32 && !/[^a-zA-Z0-9_]/.test(c))
        .map(c => `@${c}`);
      if (ats.length && !fullPrompt.includes("@")) fullPrompt = `${ats.join(" ")} ${fullPrompt}`;
    }
    // Flow has no separate negative field — short comma forbid clauses (not a long Avoid: essay)
    if (negativePrompt) {
      const neg = String(negativePrompt)
        .replace(/\n+/g, ", ")
        .split(/[,;]+/)
        .map(s => s.trim())
        .filter(Boolean)
        .slice(0, 24)
        .join(", ");
      if (neg) fullPrompt = `${fullPrompt}, avoid: ${neg.slice(0, 280)}`;
    }

    onProgress?.({ message: "typing prompt" });
    let promptBox = await ensurePromptFilled(page, fullPrompt, onProgress);
    if (!promptBox) {
      await snapshot(page, diagnostics, "no-prompt-box");
      throw Object.assign(
        new Error(
          "FLOW_PROMPT_BOX_NOT_FOUND: could not locate/fill prompt editor — see diagnostics screenshot"
        ),
        {
          code: "FLOW_PROMPT_BOX_NOT_FOUND",
          failureCode: "FLOW_GENERATION_FAILED",
          actionRequired: true,
          diagnostics
        }
      );
    }
    // Final length check
    const typedFinal = await readPromptText(promptBox);
    if (!typedFinal || typedFinal.length < 20) {
      await snapshot(page, diagnostics, "prompt-empty");
      throw Object.assign(
        new Error("FLOW_PROMPT_EMPTY: composer still empty after type attempts"),
        {
          code: "FLOW_PROMPT_EMPTY",
          failureCode: "FLOW_GENERATION_FAILED",
          actionRequired: true,
          diagnostics
        }
      );
    }
    onProgress?.({ message: `prompt filled len=${typedFinal.length}` });
    await snapshot(page, diagnostics, `03-prompt-${Date.now()}`);

    // Hard refuse to generate on Character tab for scenes
    if (imageMode === "scene" && (await isCharacterEditorUi(page))) {
      onProgress?.({ message: "ABORT generate: still on Character UI after all escapes" });
      await snapshot(page, diagnostics, "abort-character-ui");
      throw Object.assign(
        new Error("FLOW_CHARACTER_UI: scene generate blocked on 제목 없는 캐릭터 — need Scenes project"),
        {
          code: "FLOW_CHARACTER_UI",
          failureCode: "FLOW_GENERATION_FAILED",
          diagnostics
        }
      );
    }

    // Final surface pin before generate
    if (imageMode === "scene") {
      await ensureCleanScenesSurface(page, onProgress);
      // Re-fill if pin cleared composer
      await ensurePromptFilled(page, fullPrompt, onProgress);
    }

    onProgress?.({ message: "click generate" });
    const clickStartedAt = Date.now();
    const genClick = await clickGenerate(page, onProgress);
    onProgress?.({ message: `generate click method=${genClick?.method || "unknown"}` });
    // Give Flow time to accept submit — do NOT re-click immediately (clears prompt → toast)
    await sleep(3500);

    if (await detectFlowQuotaOrLimit(page)) {
      throw Object.assign(new Error("FLOW_QUOTA_EXCEEDED: generation limit after generate click"), {
        code: "FLOW_QUOTA_EXCEEDED",
        failureCode: "FLOW_QUOTA_EXCEEDED"
      });
    }

    // Only retype+reclick if the empty-prompt toast is clearly visible AND generation not started
    const postState = await page
      .evaluate(() => {
        const t = document.body?.innerText || "";
        return {
          needPrompt: /프롬프트를 입력해야\s*합니다|enter a prompt|prompt is required/i.test(t),
          busy: /생성 중|generating|loading|처리 중|만들고 있/i.test(t)
        };
      })
      .catch(() => ({ needPrompt: false, busy: false }));
    if (postState.needPrompt && !postState.busy) {
      onProgress?.({ message: "Flow toast after click: prompt required — retype + single reclick" });
      await ensurePromptFilled(page, fullPrompt, onProgress);
      await sleep(500);
      await clickGenerate(page, onProgress);
      await sleep(2500);
    }

    const rejectHashes = [];
    for (const r of referenceImages || []) {
      const p = typeof r === "string" ? r : r?.path;
      if (p && existsSync(p)) {
        try {
          rejectHashes.push(createHash("sha256").update(readFileSync(p)).digest("hex"));
        } catch {
          /* ignore */
        }
      }
    }
    for (const h of extraRejectHashes || []) {
      if (h && typeof h === "string") rejectHashes.push(h);
    }
    if (extraRejectHashes?.length) {
      onProgress?.({
        message: `rejectHashes: refs+extra total=${rejectHashes.length} (extra=${extraRejectHashes.length})`
      });
    }

    let bytes = await harvestResultImage(page, {
      timeoutMs: Math.max(90_000, timeoutMs - 30_000),
      onProgress,
      beforeUrls,
      rejectHashes,
      clickStartedAt,
      imageMode,
      promptForRetry: fullPrompt
    });

    if (!bytes || bytes.length < 1000) {
      await snapshot(page, diagnostics, "no-result");
      throw Object.assign(
        new Error("FLOW_NO_IMAGE_RESULT: generation finished without a harvestable image"),
        {
          code: "FLOW_NO_IMAGE_RESULT",
          failureCode: "FLOW_GENERATION_FAILED",
          diagnostics
        }
      );
    }

    // Identity: if Flow returned landscape, center-crop to 3:4 sheet
    if (imageMode === "identity") {
      bytes = await maybeCropIdentityPortrait(bytes, onProgress);
    }

    // PNG/JPEG magic check
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
    if (!isPng && !isJpeg) {
      onProgress?.({ message: "warning: result is not png/jpeg magic — saving anyway" });
    }

    evidence.finishedAt = new Date().toISOString();
    evidence.bytes = bytes.length;
    evidence.promptHash = createHash("sha256").update(fullPrompt).digest("hex");
    await snapshot(page, diagnostics, `04-success-${Date.now()}`);

    // CRITICAL: do not tear down while Flow still shows "almost done" spinner.
    // Harvest can succeed ~25–40s while the UI still animates.
    onProgress?.({ message: "image harvested — waiting for UI settle (will not kill mid-finish)" });
    await waitForGenerationIdle(page, { onProgress, maxMs: 20_000 });
    await sleep(2000);

    if (reuseSession || keepOpen) {
      onProgress?.({ message: "keeping Chrome open for next slot (session reuse)" });
    }

    return { bytes, backend: "playwright-live", evidence };
  } catch (err) {
    const classification = classifyFlowLiveError(err);
    let diagShot = null;

    // On timeout / hard failure: capture a diagnostic screenshot before teardown
    if (page && diagnostics) {
      const shotName = `error-${classification.kind || "unknown"}-${Date.now()}`;
      await snapshot(page, diagnostics, shotName);
      diagShot = join(diagnostics, `${shotName}.png`);
      onProgress?.({
        message: `flow error classified as ${classification.code}; diagnostic screenshot: ${shotName}.png`
      });
      try {
        writeFileSync(
          join(diagnostics, `error-${Date.now()}.json`),
          JSON.stringify(
            {
              code: classification.code,
              failureCode: classification.failureCode,
              kind: classification.kind,
              message: classification.message,
              screenshot: `${shotName}.png`,
              stack: err?.stack || null,
              at: new Date().toISOString()
            },
            null,
            2
          ),
          "utf8"
        );
      } catch {
        /* ignore diag write failures */
      }
    }

    // Drop broken session so next attempt relaunches cleanly
    // Brief settle if we have a page (avoid flash-close while spinner still up)
    if (page) {
      try {
        await waitForGenerationIdle(page, { onProgress, maxMs: 5_000 });
      } catch {
        /* ignore */
      }
    }
    if (reuseSession) {
      await closeFlowLiveSessions(profileDir);
      onProgress?.({ message: "closed broken session after error — next attempt will relaunch" });
    }
    throw enrichFlowLiveError(err, classification, diagShot);
  } finally {
    // Only close when not reusing / not keepOpen
    if (!keepOpen && !reuseSession) {
      if (page) {
        try {
          await waitForGenerationIdle(page, { onProgress, maxMs: 8_000 });
          await sleep(1500);
        } catch {
          /* ignore */
        }
      }
      onProgress?.({ message: "closing Chrome after settled harvest (single-shot mode)" });
      await context?.close?.().catch(() => {});
      liveSessions.delete(profileDir);
    } else if (reuseSession && liveSessions.has(profileDir)) {
      // refresh page handle
      try {
        const s = liveSessions.get(profileDir);
        s.page = context.pages()[0] || s.page;
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Interactive login-only session for a profile (no generation).
 * Clicks Flow CTA so OAuth opens, then waits until editor is reachable.
 */
export async function openFlowForLogin({ chromePath, profileDir, authWaitMs = 900_000, onProgress }) {
  const playwright = await import("playwright");
  ensureDir(profileDir);
  const context = await playwright.chromium.launchPersistentContext(profileDir, {
    executablePath: chromePath && existsSync(chromePath) ? chromePath : undefined,
    channel: chromePath && existsSync(chromePath) ? undefined : "chrome",
    headless: false,
    locale: "ko-KR",
    viewport: { width: 1280, height: 900 },
    args: [
      "--disable-blink-features=AutomationControlled",
      "--start-maximized",
      "--window-position=80,40"
    ]
  });
  try {
    const page = context.pages()[0] || (await context.newPage());
    page.setDefaultTimeout(30_000);
    await page.goto(FLOW_URL, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await page.bringToFront().catch(() => {});
    onProgress?.({
      message:
        "★ Playwright Chrome 창 앞으로 옴 — Flow 랜딩. CTA 클릭 후 Google 로그인 해주세요 (일반 Chrome 아님)"
    });
    await dismissCookies(page);
    // First gate (marketing)
    // Short probe on marketing; never use infinite wait before CTA
    const probeMs = !authWaitMs || authWaitMs <= 0 ? 30_000 : Math.min(60_000, authWaitMs);
    await waitForAuth(page, { timeoutMs: probeMs, onProgress });
    await enterFlowEditor(page, onProgress);
    // Second gate (OAuth after Create) — long / infinite wait here
    if (await pageNeedsLogin(page)) {
      onProgress?.({
        message:
          "AI Test Kitchen 로그인 화면 — 이 창에서 이메일·비밀번호·허용까지 완료하세요 (완료될 때까지 대기)"
      });
    }
    const ok = await waitForAuth(page, { timeoutMs: authWaitMs, onProgress });
    if (ok) {
      // Re-enter editor after OAuth redirect
      if (!/tools\/flow/i.test(page.url())) {
        await page.goto(FLOW_URL, { waitUntil: "domcontentloaded", timeout: 120_000 });
      }
      await enterFlowEditor(page, onProgress);
      const box = await findPromptBox(page);
      onProgress?.({
        message: box
          ? "LOGIN OK — prompt box visible, cookies saved to profile"
          : "LOGIN partial — left login wall; cookies may still be saved"
      });
    }
    // Flush cookies to disk
    await sleep(4000);
    return { ok, url: page.url() };
  } finally {
    await context.close().catch(() => {});
  }
}
