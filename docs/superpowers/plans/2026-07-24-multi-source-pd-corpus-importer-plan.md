# [Plan] Multi-Source Public Domain Corpus Importer Plan (Revised)

## Overview
This revised document specifies the technical design, legal clearance rules, REST/MediaWiki API integrations, and ingestion architecture for expanding the `Sleep Classics` corpus by searching and importing public-domain literature from **Domestic & Global Repositories**:
1. **English Short Story Allowlist (P1 - Fast Win):** O. Henry, Hans Christian Andersen, Oscar Wilde, Grimm Brothers, Arthur Conan Doyle via Gutenberg & English Wikisource.
2. **Korean Modern Literature (P2 - REVIEW Queue):** 김유정, 현진건, 이효석, 방정환, 이상, 나도향 등 한국 근대 단편/수필 via ko.wikisource & Gongu Copyright (`gongu.copyright.or.kr`).

---

## User Review & Architecture Integration

> [!IMPORTANT]
> **Key Legal & Infrastructure Decisions (Incorporating Review Feedback):**
> 1. **Reuse Ingest Mesh Infrastructure:** We DO NOT create a duplicate parallel script `scripts/import-pd.mjs`. Instead, we extend the existing, battle-tested `scripts/corpus/ingest-cli.mjs` with subcommands (`wikisource`, `gongu`, `gutenberg`).
> 2. **Multi-Root Source Resolver (`resolveBookSource`):** Update `scripts/sleep-classics-adapt.mjs` and `sc-console.mjs` so `resolveBookSource` checks all raw corpus directories (`books.gutenberg`, `github.corpus-repos`, `manual`, `gongu`, `wikisource.ko`, `wikisource.en`).
> 3. **Dual Jurisdiction Legal Rules (US $\land$ KR AND Rule):** Both US and KR jurisdiction checks must pass (AND rule).
> 4. **Korean Literature REVIEW Queue Workflow:** Korean works (`language: "ko"`) will be imported into a **Console REVIEW Queue**, allowing the operator to verify original PD text proof and promote to `ACCEPT` with 1-click clearance approval in SC Console.
> 5. **Gongu License Filtering:** Strictly filter Gongu API items for `만료` (expired public domain), quarantining NC/ND/SA/restricted types.

---

## Multi-Source Ingestion Architecture

```text
               ┌────────────────────────────────────────────────────────┐
               │  Ingest Mesh CLI (scripts/corpus/ingest-cli.mjs)       │
               └───────────────────┬────────────────────────────────────┘
                                   │
      ┌────────────────────────────┼───────────────────────────┐
      ▼                            ▼                           ▼
[Gongu Connector]         [Wikisource Connector]       [Gutenberg Connector]
gongu.copyright.or.kr     ko.wikisource / en.wikisource gutendex.com / gutenberg.org
(Expired License Only)    (Action API / Clean Parser) (Bedtime/Short Story Allowlist)
      │                            │                           │
      └────────────────────────────┼───────────────────────────┘
                                   │
                                   ▼
                       [pd-license-gate.mjs]
           (Validates Author Death Year & US/KR Jurisdiction)
                                   │
                    ┌──────────────┴──────────────┐
                    ▼                             ▼
       [en: ACCEPT Status]              [ko: REVIEW Status]
       (Auto-Promoted to Catalog)       (Routed to SC Console REVIEW Queue)
                    │                             │
                    └──────────────┬──────────────┘
                                   │
                                   ▼
        [Multi-Root Corpus Store: data/yadam/corpus/raw/<connector>/<id>]
                      ├── source.txt
                      └── license_evidence.json
```

---

## Phased Implementation Milestones

| Phase | Target Scope | Clearance Handling | Delivery |
|---|---|---|---|
| **P0** | `resolveBookSource` multi-root update + catalog schema | - | Base Infrastructure |
| **P1** | English Short Story Allowlist (O. Henry, Andersen, Wilde) | `ACCEPT` | Instant Console Recommendation |
| **P2** | Korean Modern Literature (Kim Yu-jeong, Hyun Jin-geon) | `REVIEW` Queue | SC Console 1-Click Operator Clearance |
| **P3** | Gongu API Expired Connector | License Filtered | Automatic Expired Essay Import |

---

## Detailed Implementation Plan

### 1. Ingest Mesh Expansion (`ingest-cli.mjs`)

#### [MODIFY] [ingest-cli.mjs](file:///c:/Users/petbl/auto-video/scripts/corpus/ingest-cli.mjs)
- Add subcommands:
  - `wikisource`: Imports pages via MediaWiki Action API (`https://ko.wikisource.org/w/api.php` or `en.wikisource.org`).
  - `gongu`: Imports expired works via Gongu API filtering.

---

### 2. Multi-Root Source Resolver (`sleep-classics-adapt.mjs`)

#### [MODIFY] [sleep-classics-adapt.mjs](file:///c:/Users/petbl/auto-video/scripts/sleep-classics-adapt.mjs)
- Update `resolveBookSource(bookId)`:
  ```js
  const bases = [
    join(ROOT, "data/yadam/corpus/raw/books.gutenberg", bookId, "source.txt"),
    join(ROOT, "data/yadam/corpus/raw/github.corpus-repos", bookId, "source.txt"),
    join(ROOT, "data/yadam/corpus/raw/manual", bookId, "source.txt"),
    join(ROOT, "data/yadam/corpus/raw/gongu", bookId, "source.txt"),
    join(ROOT, "data/yadam/corpus/raw/wikisource.ko", bookId, "source.txt"),
    join(ROOT, "data/yadam/corpus/raw/wikisource.en", bookId, "source.txt")
  ];
  ```

---

### 3. SC Console REVIEW Queue Workflow (`sc-console.mjs`)

#### [MODIFY] [sc-console.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/dashboard/sc-console.mjs)
- Update `recommendBooks()` to scan all multi-root raw folders.
- Add `REVIEW` queue filter option in SC Console.

---

## Verification Plan

### Automated Tests
1. **Multi-Source Ingest Test:** `test/yadam/multi-source-importer.test.mjs`
   ```bash
   node --test test/yadam/multi-source-importer.test.mjs
   ```
   - Verifies `wikisource` wikitext to clean text parser.
   - Verifies multi-root `resolveBookSource` resolution.

### Manual Verification
1. **Run Ingest CLI:**
   - Execute `node scripts/corpus/ingest-cli.mjs wikisource --lang en --page "The_Gift_of_the_Magi"`.
   - Verify `data/yadam/corpus/raw/wikisource.en/o-henry-gift-of-the-magi/source.txt` is generated with `ACCEPT` badge in SC Console!
