# [Plan] Local Public Domain (PD) Corpus Catalog Expansion & Zero-Token Recommendation Pagination (Rev 2)

## Overview
This plan establishes a local **Public Domain (PD) Corpus Catalog & Zero-Token Recommendation Engine** for the `sleep-classics` profile. Incorporating all 8 findings from `2026-07-23-pd-corpus-catalog-pagination-plan-review.md`, this architecture separates **lightweight catalog metadata indexing** from **heavy full-text storage**, ensuring 0-token instant recommendation browsing with 100% dual-jurisdiction legal clearance verification.

---

## User Review Required

> [!IMPORTANT]
> **Legal Clearance Contract & Corrected Seed List:**
> 1. **Dual-Jurisdiction Rule (US ∧ KR):** Works must pass both **US Public Domain** (First Publication Year $\le$ 1931 for 2026) AND **South Korea Public Domain** (Author Death Year $\le$ 1955, Life + 70 + Buffer).
> 2. **Seed List Legal Correction (Review Finding #1):** Works like *The Little Prince* (1943 publication, US `protected` $\rightarrow$ `REJECT`) have been removed from the ACCEPT seed list.
> 3. **Non-Translation Constraint:** Only original-language (English / Classic Korean) public domain texts or expired translation editions are ingested. Modern translated editions are strictly rejected.

> [!TIP]
> **Zero Token & Performance Guarantee:**
> 1. **Zero LLM Tokens:** Catalog indexing, legal clearance checks, category filtering, search, and UI pagination use 100% deterministic local code (`pd-license-gate.mjs`, local JSON index). 0 LLM API tokens are consumed during browsing.
> 2. **Metadata-First Architecture (Review Finding #4):** Recommendation queries read from lightweight `catalog.index.json` (~50KB) instead of scanning multi-megabyte full-text files or SQLite databases during browsing.

---

## Scope Boundaries

| In Scope | Out of Scope |
|---|---|
| 50+ Curated seed catalog (`catalog-pack.json`) with automated build-time clearance verification | Automated bulk downloading of full Gutenberg mirrors (P3/Future) |
| Metadata-first indexer (`scripts/corpus/build-sc-catalog.mjs`) | Full 19-stage orchestrator pipeline overhaul |
| `sc-console.mjs` recommendation extension (`offset`, `limit`, `category`, `query`, `clearance`) | Paid commercial translation ingestion |
| UI pagination (`[◀ 이전]`, `[다음 ▶]`), category filters, search bar at `http://127.0.0.1:8787` | - |
| Part index 1-based alignment and real `sourceSha256` hashing | - |

---

## Architecture & System Flow

```
                     [Curated Data Sources]
     - Project Gutenberg (Original EN, death <= 1955, pub <= 1931)
     - GitHub Open Corpus Repos (Classic KR/EN PD texts)
     - Standard Ebooks / Wikisource (Verified PD editions)
                               │
                               ▼
            [scripts/corpus/build-sc-catalog.mjs]
           (Runs evaluatePdClearance per row at build-time)
                               │
                               ▼
            [data/sleep-classics/catalog.index.json]
           (Lightweight metadata index: ~50KB, 0 LLM tokens)
                               │
                               ▼
        [scripts/lib/dashboard/sc-console.mjs -> recommendBooks()]
     (Supports offset, limit, category, query, clearance filtering)
                               │
                               ▼
              [POST /api/actions/sc/recommend]
        (Extends existing dashboard action route seamlessly)
                               │
                               ▼
           [Web UI (http://127.0.0.1:8787) SC Console]
     - Buttons: [◀ 이전] [1 / 10] [다음 ▶]
     - Dropdowns: [전체 | 고전소설 | 동화/민담 | 수필/철학]
     - Instant Search Box
```

---

## Proposed Changes

### 1. Curated Seed Data & Automated Clearance Builder

#### [NEW] [catalog-pack.json](file:///c:/Users/petbl/auto-video/data/sleep-classics/catalog-pack.json)
Curated seed metadata of 50+ classic PD works verified for US & KR dual clearance:
- *Pride and Prejudice* (Jane Austen, d.1817, pub 1813) — `ACCEPT`
- *Alice's Adventures in Wonderland* (Lewis Carroll, d.1898, pub 1865) — `ACCEPT`
- *Sherlock Holmes: A Study in Scarlet* (Arthur Conan Doyle, d.1930, pub 1887) — `ACCEPT`
- *Grimms' Fairy Tales* (Brothers Grimm, d.1863, pub 1812) — `ACCEPT`
- *Andersen's Fairy Tales* (Hans Christian Andersen, d.1875, pub 1835) — `ACCEPT`
- *Aesop's Fables* (Aesop, d.-560, pub 1867) — `ACCEPT`
- *Japanese Fairy Tales* (Yei Theodora Ozaki / Lafcadio Hearn, d.1904, pub 1908) — `ACCEPT`
- *Walden* (Henry David Thoreau, d.1862, pub 1854) — `ACCEPT`
- *Korean Folk Tales & Myths* (Korean Public Domain Classics, d. $\le$ 1955, pub $\le$ 1913) — `ACCEPT`
- *Frankenstein* (Mary Shelley, d.1851, pub 1818) — `ACCEPT`
*(Note: Excluded Little Prince d.1944/pub 1943 due to US 1931 frontier violation).*

#### [NEW] [build-sc-catalog.mjs](file:///c:/Users/petbl/auto-video/scripts/corpus/build-sc-catalog.mjs)
- Build-time catalog compiler:
  1. Reads `catalog-pack.json`.
  2. Runs `evaluatePdClearance` for every row against `currentYear = 2026`.
  3. Derives `clearance` (`ACCEPT` | `REVIEW` | `REJECT`) dynamically.
  4. Generates compiled `data/sleep-classics/catalog.index.json`.

---

### 2. Operating Console Backend Extension

#### [MODIFY] [sc-console.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/dashboard/sc-console.mjs)
- Extend `recommendBooks(workspaceRoot, options = {})`:
  - `options`: `{ offset = 0, limit = 5, category = "all", query = "", clearance = "ACCEPT" }`
  - Merges `catalog.index.json` with local `raw/` files if present.
  - Returns: `{ ok: true, books: [...], totalCount: N, offset, limit, hasMore: boolean, category, query }`.
  - Stable sort order: `clearance_asc -> sleepSuitability_asc -> estParts_asc -> bookId_asc`.

#### [MODIFY] [yadam-dashboard-server.mjs](file:///c:/Users/petbl/auto-video/scripts/yadam-dashboard-server.mjs)
- Pass request body params to `recommendBooks(workspaceRoot, body)` in `POST /api/actions/sc/recommend`.

---

### 3. Dashboard Web UI Improvements

#### [MODIFY] [index.html](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/index.html)
- Enhance Step ① **도서 추천** panel:
  - Category selector: `<select id="scCategorySelect">` (`전체`, `고전소설`, `동화/민담`, `수필/철학`).
  - Search input: `<input id="scSearchInput" placeholder="제목/저자 검색...">`.
  - Pagination controls: `<button id="scPrevBtn">◀ 이전</button> <span id="scPageInfo">1 / 1</span> <button id="scNextBtn">다음 ▶</button>`.

#### [MODIFY] [sc-console.js](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/sc-console.js) / [app.js](file:///c:/Users/petbl/auto-video/scripts/dashboard/public/app.js)
- Maintain recommendation state: `recommendOffset`, `recommendLimit`, `recommendCategory`, `recommendQuery`.
- Handle instant input filtering and prev/next page buttons.

---

## Milestones & Phased Execution

| Milestone | Deliverables | Verification |
|---|---|---|
| **M0: Legal Clearance & Seed Validation** | Create `catalog-pack.json` & `build-sc-catalog.mjs`. Verify 100% of seed items pass `pd-license-gate.mjs`. | `node --test test/yadam/catalog-pack-pd-gate.test.mjs` |
| **M1: Recommendation Engine Extension** | Extend `recommendBooks` in `sc-console.mjs` with pagination & filtering. Extend `yadam-dashboard-server.mjs`. | `node --test test/yadam/sc-console.test.mjs` |
| **M2: UI Pagination & Chrome Verification** | Add category select, search input, prev/next buttons to `index.html` & `app.js`. | Chrome DevTools inspection on `http://127.0.0.1:8787` |

---

## Verification Plan

### Automated Tests
1. **Catalog Clearance Verification Test:** `test/yadam/catalog-pack-pd-gate.test.mjs`
   ```bash
   node --test test/yadam/catalog-pack-pd-gate.test.mjs
   ```
   - Verifies 100% of seed items marked `ACCEPT` pass `evaluatePdClearance` with `decision === "ACCEPT"`.
   - Rejects any entries violating US pub $\le$ 1931 or KR death $\le$ 1955.

2. **Console Pagination & Filtering Unit Test:** `test/yadam/sc-console.test.mjs`
   ```bash
   node --test test/yadam/sc-console.test.mjs
   ```
   - Tests `offset`, `limit`, `category`, and `query` parameters.
   - Verifies stable sorting and `hasMore` pagination logic.

### Manual Verification
1. **Chrome DevTools UI Verification:**
   - Launch `npm run yadam:dashboard`.
   - Open `http://127.0.0.1:8787` in Chrome.
   - Click `[다음 ▶]`, `[◀ 이전]`, change category filter to `동화/민담`, type search query `오만과 편견`.
   - Click `[이 도서로]` to auto-fill the script adaptation form.
