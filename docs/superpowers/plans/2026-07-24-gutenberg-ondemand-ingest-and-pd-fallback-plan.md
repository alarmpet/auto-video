# [Plan] On-Demand Gutenberg Auto-Ingest & Catalog PD Fallback Plan

## Overview
This document specifies the technical design, root cause analysis, and code changes to solve script generation failures for catalog books like **《80일간의 세계일주》 (`gutenberg-103`)**.

When an operator selects any book from the catalog (`catalog.index.json`) and clicks **`📜 대본 생성 실행`**:
1. **On-Demand Auto-Ingest:** If the raw text file (`data/yadam/corpus/raw/books.gutenberg/<bookId>/source.txt`) is missing on disk, `resolveBookSource` will automatically ingest the text from Project Gutenberg on-the-fly (`ingestGutenbergBook()`).
2. **Catalog PD Metadata Auto-Fallback:** If `--author-death` or `--first-pub` flags are missing, `resolveBookSource` will automatically extract `authorDeathYear` and `firstPublicationYear` from `catalog.index.json` (e.g. `1905` and `1872` for `gutenberg-103`), guaranteeing an immediate `ACCEPT` clearance decision!

---

## User Review Required

> [!IMPORTANT]
> **Root Cause & Fix Summary:**
> - **Failure Symptom:** Selecting 《80일간의 세계일주》 (`gutenberg-103`) and clicking `📜 대본 생성 실행` threw `book source not found for gutenberg-103` and PD clearance `REVIEW` error.
> - **Solution:**
>   1. Enhance `resolveBookSource` in `scripts/sleep-classics-adapt.mjs` to auto-fetch missing Gutenberg text files via `ingestGutenbergBook({ gutenbergId })`.
>   2. Enhance `resolveBookSource` to auto-lookup `catalog.index.json` metadata for `authorDeathYear` and `firstPublicationYear`.

---

## Detailed File Changes

### 1. Script Adaptation Generator Fix

#### [MODIFY] [sleep-classics-adapt.mjs](file:///c:/Users/petbl/auto-video/scripts/sleep-classics-adapt.mjs)
- Update `resolveBookSource(bookId)`:
  - If `bookId` starts with `gutenberg-` and source text does not exist locally:
    - Automatically call `ingestGutenbergBook({ workspaceRoot, gutenbergId })`.
  - Lookup `catalog.index.json` or `catalog-pack.json` for missing author death year & publication year.

---

### 2. SC Console Backend Fix

#### [MODIFY] [sc-console.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/dashboard/sc-console.mjs)
- Ensure `startScript()` extracts `authorDeath` and `firstPub` from `catalog.index.json` or `BOOK_META` if omitted by frontend form.

---

## Verification Plan

### Automated Tests
1. **On-Demand Gutenberg Resolver Test:** `test/yadam/ondemand-gutenberg-resolver.test.mjs`
   ```bash
   node --test test/yadam/ondemand-gutenberg-resolver.test.mjs
   ```
   - Verifies auto-ingest of Gutenberg books when source text is missing.
   - Verifies catalog PD metadata fallback for `gutenberg-103` (80일간의 세계일주).

### Manual Verification
1. **Console Verification:**
   - Select `gutenberg-103` (80일간의 세계일주) in SC Console (`http://127.0.0.1:8787`).
   - Click **`📜 대본 생성 실행`**.
   - Verify script generation starts smoothly with `ACCEPT` clearance!
