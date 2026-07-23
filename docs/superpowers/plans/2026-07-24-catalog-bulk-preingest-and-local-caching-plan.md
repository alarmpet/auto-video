# [Plan] Catalog Raw Text Warming & Local Cache Plan (Revised)

## Overview
This revised document specifies the technical design, caching layer taxonomy, and batch CLI architecture for **pre-downloading and warming raw text files for catalog books (`catalog.index.json` & `catalog-pack.json`) into local storage (`data/yadam/corpus/raw/`)**.

This plan provides clear separation across **3 Distinct Performance & Token-Saving Caching Layers**:
1. **Layer 1: Raw Text File Warming (`raw/<connector>/<id>/source.txt`):** Eliminates runtime 1-time HTTP network fetch latency (drops start latency from ~15s to **0.01s instant local file read**).
2. **Layer 2: LLM Script Adaptation Cache (`exports/.adapt-cache/<bookId>/`):** Reuses generated chapter scripts during restarts/retries.
3. **Layer 3: Script & Audio Disk Persistence (`exports/<jobId>/script.txt` & `audio/*.wav`):** TTS voice changes or video re-assembly consume **0 LLM Tokens** by reusing existing scripts.

---

## User Review & Architecture Integration

> [!IMPORTANT]
> **Key Strategic & Engineering Decisions (Incorporating Review Feedback):**
> 1. **Unified `ensureSource(bookId)` Helper:** Shared between on-demand script adaptation (`sleep-classics-adapt.mjs`) and batch pre-ingest CLI.
> 2. **Clean Storage Separation:** Bulk pre-ingested texts are stored cleanly as raw text files (`data/yadam/corpus/raw/books.gutenberg/<id>/source.txt`) with `license_evidence.json`, without forcing runtime-parameter-dependent chapter maps into global SQLite.
> 3. **Console `localCached` Badge:** Adds a `localCached: true/false` indicator in SC Console so operators can visually see which books are instantly ready locally.
> 4. **Rate-Limited Batch CLI:** Rate-limited concurrency ($\le 2$) with retry policy to respect Project Gutenberg mirror guidelines.

---

## Architecture & Caching Taxonomy

```text
               ┌────────────────────────────────────────────────────────┐
               │  Catalog Pre-Ingest CLI (ingest-cli ensure-catalog)   │
               └───────────────────┬────────────────────────────────────┘
                                   │
                                   ▼
                   [Unified Helper: ensureSource(bookId)]
            - Checks local disk -> If missing, fetches raw text (concurrency <= 2)
            - ACCEPT clearance only -> Writes source.txt & license_evidence.json
                                   │
                                   ▼
         [Layer 1: Raw Text Warming Store (data/yadam/corpus/raw/)]
               ├── books.gutenberg/<id>/source.txt (0.01s Local Read)
               └── license_evidence.json
                                   │
                                   ▼
        [Layer 2: Adaptation Cache (exports/.adapt-cache/<id>/)]
               └── Reuses generated LLM chapter scripts
                                   │
                                   ▼
    [Layer 3: Script & Audio Disk Store (exports/sleep-classics-.../)]
               └── script.txt & audio/*.wav (0 LLM Tokens on TTS/Assemble)
```

---

## Phased Implementation Milestones

| Phase | Component | Key Deliverables |
|---|---|---|
| **M0** | Unified `ensureSource(bookId)` | Shared source resolver in `scripts/lib/yadam/corpus/ensure-source.mjs` |
| **M1** | Console `localCached` Badge | Display `localCached: true/false` in SC Console (`sc-console.mjs` & `sc-console.js`) |
| **M2** | Batch Catalog Warmer CLI | `ingest-cli.mjs ensure-catalog --only-clearance ACCEPT --limit N` |
| **M3** | Adapt-Cache Key Hash Hardening | Add `sourceSha256` and `profileHash` to `.adapt-cache` keys |

---

## Detailed Component Specifications

### 1. Unified Source Resolver (`ensure-source.mjs`)

#### [NEW] [scripts/lib/yadam/corpus/ensure-source.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/corpus/ensure-source.mjs)
- Unified function for checking and fetching raw source text:
  ```js
  export async function ensureSource({ workspaceRoot, bookId, autoIngest = true })
  ```

---

### 2. Ingest CLI Subcommand (`ingest-cli.mjs`)

#### [MODIFY] [scripts/corpus/ingest-cli.mjs](file:///c:/Users/petbl/auto-video/scripts/corpus/ingest-cli.mjs)
- Add `ensure-catalog` subcommand:
  ```bash
  node scripts/corpus/ingest-cli.mjs ensure-catalog [--limit 20] [--concurrency 2] [--dry-run]
  ```

---

### 3. Console `localCached` Badge (`sc-console.mjs`)

#### [MODIFY] [scripts/lib/dashboard/sc-console.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/dashboard/sc-console.mjs)
- Update `recommendBooks()` to add `localCached: true` if `source.txt` exists on disk.

---

## Verification Plan

### Automated Tests
1. **Ensure-Source Test:** `test/yadam/ensure-source.test.mjs`
   ```bash
   node --test test/yadam/ensure-source.test.mjs
   ```
   - Verifies `ensureSource` returns existing file without HTTP fetch.
   - Verifies evidence schema structure.

### Manual Verification
1. **Run Batch Catalog Warmer:**
   - Execute `node scripts/corpus/ingest-cli.mjs ensure-catalog --limit 5`.
   - Verify 5 Gutenberg books are cached locally in `data/yadam/corpus/raw/books.gutenberg/`.
2. **Console Check:**
   - Open `http://127.0.0.1:8787`.
   - Verify `localCached: true` badge appears next to pre-downloaded books!
