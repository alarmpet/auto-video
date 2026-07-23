# [Plan] Multi-Source Public Domain Corpus Importer Plan (Gongu, Wikisource, Gutenberg)

## Overview
This document specifies the technical design, legal clearance rules, REST/MediaWiki API integrations, and ingestion pipelines for expanding the `Sleep Classics` corpus by automatically searching and importing public-domain literature from **5 Major Global & Domestic Repositories**:
1. **공유마당 (gongu.copyright.or.kr):** 한국저작권위원회 만료 저작물 소설/수필 전문.
2. **한국 위키문헌 (ko.wikisource.org):** 한국 근대 단편소설/수필 전문 (김유정, 현진건, 이효석, 방정환, 이상, 나도향 등).
3. **Project Gutenberg (gutenberg.org / Gutendex API):** 해외 퍼블릭 도메인 고전/단편소설.
4. **영문 위키문헌 (en.wikisource.org):** O. Henry, Hans Christian Andersen, Oscar Wilde 등 영문 단편 전문.
5. **Bedtime Story Classics Index:** 세계 동화 및 수면용 고전 단편 컬렉션.

---

## User Review Required

> [!IMPORTANT]
> **Legal Clearance Rules & Criteria:**
> 1. **Korean Author Expiration Rule (사후 50년 소급 적용 기준):**
>    * Authors deceased **on or before December 31, 1962** are 100% Public Domain in Korea (e.g., 방정환 d.1931, 김유정 d.1937, 현진건 d.1943, 이효석 d.1942, 채만식 d.1950, 이태준 d.1956).
> 2. **Global Author Expiration Rule (2026년 기준 70년 Rule):**
>    * Authors deceased **on or before December 31, 1955**, or published **before Jan 1, 1931** (e.g., O. Henry d.1910, Hans Christian Andersen d.1875, Oscar Wilde d.1900, Arthur Conan Doyle d.1930).
> 3. **Raw Corpus Storage Structure:**
>    * Domestic works: `data/yadam/corpus/raw/gongu/<bookId>/source.txt` & `license_evidence.json`
>    * Wikisource works: `data/yadam/corpus/raw/wikisource.<lang>/<bookId>/source.txt` & `license_evidence.json`
>    * Gutenberg works: `data/yadam/corpus/raw/books.gutenberg/<bookId>/source.txt` & `license_evidence.json`

---

## Proposed System Architecture & File Structure

```text
               ┌────────────────────────────────────────────────────────┐
               │  Multi-Source Corpus Importer (scripts/import-pd.mjs)  │
               └───────────────────┬────────────────────────────────────┘
                                   │
      ┌────────────────────────────┼───────────────────────────┐
      ▼                            ▼                           ▼
[공유마당 Gongu API]      [MediaWiki API (ko/en)]     [Gutendex/Gutenberg API]
gongu.copyright.or.kr     ko.wikisource.org           gutendex.com / gutenberg.org
      │                            │                           │
      └────────────────────────────┼───────────────────────────┘
                                   │
                                   ▼
                       [pd-license-gate.mjs]
           (Validates Author Death Year & US/KR Jurisdiction)
                                   │
                                   ▼
                [data/yadam/corpus/raw/<source>/<bookId>/]
                      ├── source.txt
                      └── license_evidence.json
                                   │
                                   ▼
                 [sc-console.mjs: recommendBooks()]
         (Ranks & Exposes in Console UI for 1-Click Adaptation)
```

---

## Detailed File Changes

### 1. New Corpus Importers

#### [NEW] [scripts/lib/yadam/corpus/gongu-importer.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/corpus/gongu-importer.mjs)
- Search and download Korean public domain novels & essays from Gongu Copyright repository.
- Parses metadata: Title, Author, Death Year, Publication Year, Public Domain License Class.

#### [NEW] [scripts/lib/yadam/corpus/wikisource-importer.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/corpus/wikisource-importer.mjs)
- Uses MediaWiki REST API (`https://ko.wikisource.org/w/api.php` and `https://en.wikisource.org/w/api.php`).
- Fetches full text for Korean modern short stories (`Category:한국어 소설`, `Category:1930년대 소설`) and English classics (`O. Henry`, `Hans Christian Andersen`).

#### [NEW] [scripts/lib/yadam/corpus/gutenberg-importer.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/yadam/corpus/gutenberg-importer.mjs)
- Uses Gutendex API (`https://gutendex.com/books/?topic=bedtime_stories`) to fetch short story collections.

---

### 2. Multi-Source Import CLI

#### [NEW] [scripts/import-pd.mjs](file:///c:/Users/petbl/auto-video/scripts/import-pd.mjs)
- CLI command to import public domain works:
  ```bash
  # Import Korean classics from Wikisource (Kim Yu-jeong, Hyun Jin-geon, etc.)
  node scripts/import-pd.mjs --source wikisource-ko --category "소설" --limit 10

  # Import Gongu copyright expired essays
  node scripts/import-pd.mjs --source gongu --type "essay" --limit 5

  # Import O. Henry / Andersen from English Wikisource / Gutenberg
  node scripts/import-pd.mjs --source wikisource-en --author "O. Henry"
  ```

---

### 3. Backend Console Integration

#### [MODIFY] [sc-console.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/dashboard/sc-console.mjs)
- Update `recommendBooks()` to automatically discover and index imported works from `data/yadam/corpus/raw/gongu`, `data/yadam/corpus/raw/wikisource.ko`, and `data/yadam/corpus/raw/wikisource.en`.

---

## Verification Plan

### Automated Tests
1. **PD Importer & Clearance Test:** `test/yadam/multi-source-importer.test.mjs`
   ```bash
   node --test test/yadam/multi-source-importer.test.mjs
   ```
   - Verifies Korean author death year rule (d. $\le 1962$).
   - Verifies MediaWiki text extraction and licensing evidence generation.

### Manual Verification
1. **Run Importer CLI:**
   - Execute `node scripts/import-pd.mjs --source wikisource-ko --query "봄봄"`.
   - Verify `data/yadam/corpus/raw/wikisource.ko/kim-yujeong-bombom/source.txt` is created with valid `license_evidence.json`.
2. **Console UI Check:**
   - Open `http://127.0.0.1:8787`.
   - Verify newly imported Korean classics appear in **① 도서 추천** list with `ACCEPT` badge!
