# Deployment Guide

## Prerequisites

- **Node.js** `>= 22.13.0`
- Optional: Any OpenAI-compatible LLM API endpoint configured either in the browser UI (**Settings → Model & Tools**) or via `.env`.

## 1. Local Development

```bash
npm install
npm start
```

Open `http://127.0.0.1:8787` in Chrome / Edge.

## 2. Environment Variables

Copy `.env.example` to `.env` if you want server-side fallback defaults:

```ini
# Optional fallback LLM (users can also configure their own key in browser settings)
MODEL_NAME=deepseek-chat
MODEL_BASE_URL=https://api.deepseek.com/v1
MODEL_API_KEY=sk-...

# Server binding
PORT=8787
HOST=127.0.0.1

# Security flags (leave unset in public deployments)
# ALLOW_LOCAL_WEBDAV=1
# ALLOW_LOCAL_LLM=1
```

## 3. Public / Reverse Proxy Deployment (Nginx / Caddy / Qoder Sites)

- Bind to all interfaces via `HOST=0.0.0.0` and set `PORT` as provided by your hosting platform.
- `server.mjs` enables `app.set('trust proxy', 1)` and validates `x-forwarded-host` / `origin` inside `server/net-guard.js`.
- Serve over HTTPS so PWA installation (`manifest.webmanifest` + `sw.js`) and clipboard APIs work seamlessly.
- Never set `ALLOW_LOCAL_WEBDAV=1` or `ALLOW_LOCAL_LLM=1` on public-facing servers.

## 4. Verification Commands

```bash
npm run test:banks          # Validate question banks & 1,112 KaTeX expressions
npm run test:course         # E2E: course ingestion and study workspace
node tests/course-synthesize.mjs # Course synthesis unit tests
npm run test:search         # E2E: Primary Sources flagship search
npm run test:verify         # E2E: Evidence Verify deep AI review & ref-check
npm run test:regress        # Full-site smoke regression (requires server on :8790)
```
