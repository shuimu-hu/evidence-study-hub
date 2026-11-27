# System Architecture

**Evidence Study Hub（循证学习工作台）** adopts a local-first web workspace architecture backed by a lightweight Node.js Express server and a standard stdio MCP server.

```mermaid
flowchart LR
  subgraph Client["Browser Workspace (Vanilla ESM + PWA)"]
    Home["Home Overview"]
    Search["Primary Sources Search"]
    Verify["Evidence Verify"]
    Learn["Guided Tutor Studio"]
    Course["public/modules/tutor/course-workspace.js\n4-style Notes · 4-layer SVG · BM25 Q&A"]
    Ingest["public/src/course-ingest.js\nSRT / VTT + Transcript Parsing"]
    Quiz["Evidence Quiz + Whiteboard"]
    Vocab["English Vocab & Essays"]
    Schedule["Weekly Schedule & DDL"]
    Review["Unified SM-2 Review Center"]
    Resources["Resource & Import Center\n(import-center.js)"]
    Usage["API Usage Dashboard\n(api-usage.js)"]
    Store["localStorage + IndexedDB (pack-db.js) + WebDAV Sync"]
    SW["public/sw.js\nCode Shell Only · 0 Content JSON Precache"]
  end

  subgraph Server["Node.js Server (server.mjs)"]
    Guard["net-guard.js\n(Same-Origin + SSRF)"]
    Primary["server/primary/\nOpenAlex · arXiv · Crossref · PubMed · Web"]
    Analyze["server/analyze.js\nVerify · Extract Claims · Peer Review · Ref Check"]
    CourseAPI["server/course-ingest.js\nBilibili Public Metadata · AI Synthesis"]
    Packs["server/packs-proxy.js\nGuarded Remote JSON Proxy"]
    Modules["server/modules-api.js\nTutor SSE · Quiz Draft Vision · Schedule OCR"]
    Sync["server/webdav.js\nWebDAV Proxy"]
  end

  MCP["mcp-server.mjs\n(JSON-RPC 2.0 over stdio)"]

  Client --> Resources
  Resources --> Ingest
  Resources --> Store
  Learn --> Course
  Course --> Ingest
  Course --> CourseAPI
  Course --> Store
  Review --> Store
  Vocab --> Store
  Usage --> Store
  SW -.-> Client
  Client --> Guard
  Guard --> Primary
  Guard --> Analyze
  Guard --> CourseAPI
  Guard --> Packs
  Guard --> Modules
  Guard --> Sync
  MCP --> Primary
  MCP --> Analyze
```

## Directory Layout

| Path | Responsibility |
| :--- | :--- |
| `server.mjs` | Express entry point, static serving, `/pdfjs/*` mount, global size limits & error handling |
| `mcp-server.mjs` | Standard MCP stdio server exposing `search_primary_sources` and `verify_claim` |
| `server/net-guard.js` | Shared same-origin verification (`trust proxy` aware) and SSRF defense (blocks private CIDRs, cloud metadata `169.254.169.254`, IPv4-mapped IPv6 hex forms) |
| `server/primary/` | Multi-source retrieval router, OpenAlex/arXiv/Crossref/PubMed connectors, full-text fetcher, evidence scorer & report builder |
| `server/analyze.js` & `analyze-core.mjs` | Claim verification, AI claim extraction, deep peer-review report, and Crossref/OpenAlex reference authenticity check |
| `server/course-ingest.js` | Same-origin/SSRF-guarded Bilibili public metadata route and OpenAI-compatible four-style course synthesis; validates model output, anchors nodes to supplied timestamps, and restores raw excerpts |
| `server/packs-proxy.js` | Read-only remote JSON proxy with same-origin and SSRF checks, per-redirect revalidation, 12-second timeout, and 15 MB response limit |
| `server/modules-api.js` | Streaming tutor SSE, multimodal whiteboard/schedule vision endpoints, and essay grading |
| `public/src/` | Core views (`home`, `search`, `verify`, `paper-audit`, `doc-import`, `pdf-import`, `schedule`, `review`, `course-space`, `command-palette`) |
| `public/src/course-ingest.js` | Browser-local SRT/VTT cue parsing, timestamped/plain transcript segmentation, course bundle generation, and four-style local note fallback |
| `public/src/pack-db.js` | IndexedDB (`esh-packs-v1`) for resource-pack metadata/blobs and private-KB chunks; degrades to online-only mode when IndexedDB is unavailable |
| `public/src/import-center.js` | Unified document/question/essay/vocab/listening import plus the course-ingest tab, subtitle preview, material save, review-card generation, and Markdown export |
| `public/src/api-usage.js` | Local fetch instrumentation and token/call ledger with daily/monthly aggregation, module breakdown, budget alerts, and no API-key persistence |
| `public/modules/` | Self-contained domain modules (`quiz`, `tutor`, `vocab`) and lazy-loaded question/essay assets |
| `public/modules/tutor/course-workspace.js` | Four-style lecture workspace, four-layer SVG mind map, three-way lecture/map/Q&A navigation, course-level BM25 evidence retrieval, clickable citations, annotations, and review-card export |
| `public/sw.js` | Service Worker with Network-First JS/CSS and lazy runtime caching; `SHELL_ASSETS` precaches code/assets only (**0 content JSON**), never `/api/*` or non-GET requests |
| `tests/` | Smoke regression (`regress.mjs`), KaTeX/bank validator (`validate-banks.mjs`), synthesis unit tests (`course-synthesize.mjs`, 6 checks), and domain E2E suites under `tests/e2e/` including `course-ingest.mjs` (73 checks) |

## Security & Privacy Invariants

1. **Zero Secret Persistence on Server**: User API keys stay in browser `localStorage`, are stripped recursively from backups and WebDAV sync payloads, and are never logged or returned by server endpoints.
2. **DOM XSS Prevention**: Dynamic content is constructed with `document.createElement` / `textContent` / `createElementNS` (no dynamic `innerHTML` concatenation). External links pass through `safeLink()` allowing `http(s)` only.
3. **SSRF & Origin Enforcement**: Every mutating or outbound proxy endpoint validates same-origin headers and checks resolved target IPs through `server/net-guard.js`; redirect targets are revalidated.
4. **Code Shell / Content Separation**: `public/sw.js` must keep content JSON out of `SHELL_ASSETS`. Question banks, vocabulary, essays, and listening corpora load on demand and may be persisted separately in IndexedDB.
