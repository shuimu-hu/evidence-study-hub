# Changelog

All notable changes to **Evidence Study Hub（循证学习工作台）** are documented in this file.

## [1.1.0] - 2026-11-26

### Design System & Multi-Subview Architecture
- **Claude × Linear OKLCH Visual Unification**: Unified all 8 module stylesheets to the warm obsidian / ivory terracotta palette (`oklch`), eliminated nested card clutter and heavy solid CTA blocks, and removed all color emojis across `public/` (`0` remaining).
- **Evidence Quiz — 4 Sub-Views & 4 Subject Layout Engines**:
  - Split into independent sub-views: **Bookshelf Hub** (whole-card entry, subject glyphs, live online/offline dots), **Immersive Drill** (flush 44px sticky hairline nav + frameless editorial canvas + slim bottom dock), **Cross-Bank Mistakes & Favorites** (KaTeX-rendered math stems, external mistake import, printable sheets), and **Insights / Timed Exam**.
  - Added official on-demand **Data Structures & Algorithms Bank** (`algo-code.json`, 10 classic problems) with a **48/52 LeetCode split layout** and safe **in-browser JS test-case runner** (per-case pass/fail + timing).
- **English Bookshelf Hub & Sub-Views**:
  - Default **English Bookshelf Hub** (`0 MB` fetched on open) clearly decoupling Core Vocab Books from Essay Archive, Deep Listening/Long-Sentence Corpus, and Free Reading & Word Lookup Lab.
  - Replaced all clunky native `<select>` dropdowns in Vocab Study, 86-Essay Studio, and Deep Learning with custom editorial pickers & 2-column directory drawer.

### Core Shell Decoupling, Unified Import & API Usage Dashboard
- **Strict Core Shell vs Content Pack Separation**: Removed all content JSONs from `public/sw.js` `SHELL_ASSETS` (`0` JSON in SW precache); added IndexedDB offline cache (`pack-db.js`), private KB BM25 recall (`kb-query.js`), SSRF-guarded remote pack proxy (`server/packs-proxy.js`), and standalone zero-dep pack server (`scripts/build-packs.mjs`, `scripts/pack-server.mjs`).
- **Unified Import Center (`public/src/import-center.js`)**: Consolidated multi-format import (`DOCX / PDF / PPTX / TXT / MD / CSV / JSON / Paste`) inside Resource Hub for **External Mistakes**, **Exam Banks**, **Custom Essays** (auto-highlighting discourse markers), **Vocab Books**, and **Custom Listening Passages** (auto-split & auto-cloze).
- **3-Tab Workbench Settings & Local API Usage Ledger (`public/src/api-usage.js`)**: Rebuilt Settings into `Model Access | Usage & Quota | Backup & Sync` (`680px` wide), adding 6 one-click provider presets, SSRF-guarded `POST /api/llm/test` connectivity check, automatic cross-module token/call tracking, editable monthly token budget bar, and per-module usage breakdown.

## [1.0.0] - 2026-11-25

### Research & Verification Dual Engines
- **Primary Sources Search（一手检索旗舰版）**:
  - Perplexity-style horizontal source strip, inline clickable `[1][2]` citation chips (pure DOM), and filter chips for scope (`All` / `Academic` / `Statistics` / `PubMed` / `Tech Docs`) and recency (`1y` / `3y` / `5y`).
  - Consensus-style evidence distribution meter with primary-source ratio, full-text coverage, and automatic retraction warnings via OpenAlex & Crossref.
  - Elicit-style 7-column structured comparison matrix with sorting by citations/year, Open Access PDF direct links, CSV export (UTF-8 BOM + formula-injection guard), Markdown review table + GB/T 7714 bibliography export, and 1-click save to local material library.
- **Evidence Verify（依据核查深度 AI 审稿旗舰版）**:
  - Full-height 2-column workspace (`43% / 57%`) with collapsible source library, `.pdf / .docx / .pptx / .md / .txt` zero-dependency native import, and PDF original-page Canvas inspection.
  - Full-paper claim extraction & **single-paper self-audit** (automatically separates Abstract/Conclusion claims from Methods/Results evidence, with graceful fallback).
  - Deep AI peer-review summary (`POST /api/verify/peer-review`) with prioritized critical flaws and 3 defense/group-meeting Q&A prep cards.
  - FActScore-style `0–100` SVG circular health ring, Grammarly-style word-level red/green LCS diff rewrite viewer, NotebookLM-style left-pane evidence heat-map strips, Scite-style reference authenticity & retraction verification (`POST /api/verify/check-references`), and in-place external evidence backfill.

### Study, Exam & Productivity Suite
- **Guided Tutor（辅助学习 Studio）**: Balanced peer-TA guidance, Feynman teach-back scoring, multimodal handwritten draft image review, collapsible/exportable SVG mind map, and 3 interactive "Predict → Slider → Conclusion" concept labs.
- **Evidence Quiz（循证刷题）**: 4,675 sourced questions across CMC Math, Research Methods, Kaoyan Math 1/2, Kaoyan English, and **76 lazy-loaded CET-4 past papers (2015–2026, 4,332 questions)**; mini Seewo infinite whiteboard (vector single-stroke erase, arrow/shapes, auto-fading laser pointer, pan/zoom, fullscreen).
- **English Vocabulary & Writing**: 13,582 cleaned CET-4/6 + Kaoyan words with SM-2 spaced repetition, listening dictation, long-sentence reading, **76 CET-4 past essays** with cloze practice, word-count audit, and AI red/green diff grading.
- **Weekly Schedule & Memory Hub**: Notion Calendar / WakeUp-style timetable with multi-slot odd/even + `1–20` week dot matrix, conflict side-by-side columns, drag-to-create slots, AI screenshot OCR import (`POST /api/schedule/parse-image`), `.ics` round-trip, course spaces, DDL countdowns, Pomodoro timer, and unified SM-2 review center with 5-axis SVG radar & 84-day heatmap.

### Architecture, Security & Offline
- Unified `server/net-guard.js` SSRF & same-origin protection (`trust proxy` + IPv4-mapped IPv6 & cloud metadata blocking).
- PWA Service Worker with Network-First strategy for JS/CSS assets, lazy runtime caching for large past-paper archives, WebDAV cloud sync, and standard stdio MCP Server (`search_primary_sources` & `verify_claim`).
