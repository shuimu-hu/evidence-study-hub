# System Architecture

**Evidence Study Hub（循证学习工作台）** adopts a local-first web workspace architecture backed by a lightweight Node.js Express server and a standard stdio MCP server.

```mermaid
flowchart LR
  subgraph Client["Browser Workspace (Vanilla ESM + PWA)"]
    Home["Home Overview"]
    Search["Primary Sources Search"]
    Verify["Evidence Verify"]
    Learn["Guided Tutor Studio"]
    Quiz["Evidence Quiz + Whiteboard"]
    Vocab["English Vocab & Essays"]
    Schedule["Weekly Schedule & DDL"]
    Review["Unified SM-2 Review Center"]
    Store["localStorage + WebDAV Sync"]
  end

  subgraph Server["Node.js Server (server.mjs)"]
    Guard["net-guard.js\n(Same-Origin + SSRF)"]
    Primary["server/primary/\nOpenAlex · arXiv · Crossref · PubMed · Web"]
    Analyze["server/analyze.js\nVerify · Extract Claims · Peer Review · Ref Check"]
    Modules["server/modules-api.js\nTutor SSE · Quiz Draft Vision · Schedule OCR"]
    Sync["server/webdav.js\nWebDAV Proxy"]
  end

  MCP["mcp-server.mjs\n(JSON-RPC 2.0 over stdio)"]

  Client --> Guard
  Guard --> Primary
  Guard --> Analyze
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
| `server/modules-api.js` | Streaming tutor SSE, multimodal whiteboard/schedule vision endpoints, essay grading |
| `public/src/` | Core views (`home`, `search`, `verify`, `paper-audit`, `doc-import`, `pdf-import`, `schedule`, `review`, `course-space`, `command-palette`) |
| `public/modules/` | Self-contained domain modules (`quiz`, `tutor`, `vocab`) and lazy-loaded question/essay assets |
| `public/sw.js` | Service Worker (Network-First for JS/CSS, lazy runtime cache for 76 CET-4 past papers & essays) |
| `tests/` | Smoke regression (`regress.mjs`), KaTeX/bank validator (`validate-banks.mjs`), and domain suites under `tests/e2e/` |

## Security & Privacy Invariants

1. **Zero Secret Persistence on Server**: User API keys stay in browser `localStorage`, are stripped recursively from backups and WebDAV sync payloads, and are never logged or returned by server endpoints.
2. **DOM XSS Prevention**: Dynamic content is constructed with `document.createElement` / `textContent` / `createElementNS` (no dynamic `innerHTML` concatenation). External links pass through `safeLink()` allowing `http(s)` only.
3. **SSRF & Origin Enforcement**: Every mutating or outbound proxy endpoint validates same-origin headers and checks resolved target IPs through `server/net-guard.js`.
