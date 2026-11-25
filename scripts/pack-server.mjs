#!/usr/bin/env node
// pack-server.mjs — 可部署在用户自有服务器的「题库 + 词书 + 知识库按需检索服务」（纯 Node 内置模块，零 npm 依赖）
// 用法：DATA_DIR=./dist-packs PORT=8791 HOST=0.0.0.0 node scripts/pack-server.mjs
// 路由：
//   GET /packs-manifest.json           全量轻量目录（quiz / vocab / kb 三类资源包）
//   GET /packs/:file                   按需流式下发单套题库 / 词书 / 知识库离线包（防路径穿越）
//   GET /api/kb/search?q=&kb=&topK=6   服务端 BM25 秒搜，只回传 Top-K 原文片段（客户端 0 下载）
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const PORT = Number(process.env.PORT || 8791);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(process.env.DATA_DIR || './dist-packs');
const PACKS_DIR = path.join(DATA_DIR, 'packs');

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function tokenize(text) {
  const tokens = (String(text).toLowerCase().match(/[a-z0-9]+/g) || []);
  const cjkRuns = String(text).match(/[一-鿿]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) tokens.push(run);
    for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
  }
  return tokens;
}

let manifestCache = null;
let indexCache = null;
const kbCache = new Map();

async function loadManifest() {
  if (!manifestCache) manifestCache = JSON.parse(await fsp.readFile(path.join(DATA_DIR, 'packs-manifest.json'), 'utf8'));
  return manifestCache;
}

async function loadIndex() {
  if (indexCache === null) {
    try { indexCache = JSON.parse(await fsp.readFile(path.join(DATA_DIR, 'search-index.json'), 'utf8')); }
    catch { indexCache = {}; }
  }
  return indexCache;
}

async function loadKb(entry) {
  if (kbCache.has(entry.id)) return kbCache.get(entry.id);
  const data = JSON.parse(await fsp.readFile(path.join(PACKS_DIR, entry.file), 'utf8'));
  const chunks = Array.isArray(data) ? data : data.chunks || [];
  const index = (await loadIndex())[entry.id] || null;
  const kb = { entry, chunks, index };
  kbCache.set(entry.id, kb);
  return kb;
}

function bm25Search(kb, query, topK) {
  const qTokens = [...new Set(tokenize(query))];
  if (!qTokens.length || !kb.chunks.length) return [];
  let docs, df, avgdl;
  if (kb.index) {
    ({ docs, df, avgdl } = kb.index);
  } else {
    docs = kb.chunks.map(c => {
      const tokens = tokenize(c.text);
      const tf = {};
      for (const t of tokens) tf[t] = (tf[t] || 0) + 1;
      return { id: c.id, len: tokens.length, tf };
    });
    df = {};
    for (const d of docs) for (const t of Object.keys(d.tf)) df[t] = (df[t] || 0) + 1;
    avgdl = docs.reduce((s, d) => s + d.len, 0) / (docs.length || 1);
  }
  const N = docs.length;
  const k1 = 1.5, b = 0.75;
  const byId = new Map(kb.chunks.map(c => [c.id, c]));
  const scored = [];
  for (const doc of docs) {
    let score = 0;
    for (const t of qTokens) {
      const f = doc.tf[t] || 0;
      if (!f) continue;
      const n = df[t] || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * doc.len / (avgdl || 1)));
    }
    if (score > 0) scored.push({ id: doc.id, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, topK)
    .map(s => ({ ...byId.get(s.id), score: Math.round(s.score * 1000) / 1000 }))
    .filter(c => c && c.text);
}

async function servePackFile(res, file) {
  if (!/^[A-Za-z0-9._\u4e00-\u9fff-]+$/.test(file) || file.includes('..')) {
    sendJson(res, 400, { error: '非法文件名。' });
    return;
  }
  const dest = path.resolve(PACKS_DIR, file);
  if (!dest.startsWith(PACKS_DIR + path.sep)) {
    sendJson(res, 403, { error: '禁止路径穿越。' });
    return;
  }
  let stat;
  try { stat = await fsp.stat(dest); } catch { sendJson(res, 404, { error: '包不存在。' }); return; }
  if (!stat.isFile()) { sendJson(res, 404, { error: '包不存在。' }); return; }
  res.writeHead(200, { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': stat.size });
  fs.createReadStream(dest).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(res, 405, { error: '本服务只读，仅支持 GET。' }); return; }
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === '/packs-manifest.json') {
      const body = await fsp.readFile(path.join(DATA_DIR, 'packs-manifest.json'));
      res.writeHead(200, { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
      res.end(body);
      return;
    }
    if (pathname.startsWith('/packs/')) {
      await servePackFile(res, pathname.slice('/packs/'.length));
      return;
    }
    if (pathname === '/api/kb/search') {
      const q = String(url.searchParams.get('q') || '').trim().slice(0, 200);
      const kbId = String(url.searchParams.get('kb') || '').trim();
      const topK = Math.max(1, Math.min(20, Number(url.searchParams.get('topK')) || 6));
      if (!q) { sendJson(res, 400, { error: '缺少 q 参数。' }); return; }
      const manifest = await loadManifest();
      let entries = (manifest.packs || []).filter(p => p.kind === 'kb');
      if (kbId) entries = entries.filter(p => p.id === kbId);
      if (!entries.length) { sendJson(res, 404, { error: kbId ? `未知知识库：${kbId}` : '没有知识库包。' }); return; }
      const groups = await Promise.all(entries.map(async (entry) => {
        const kb = await loadKb(entry);
        return bm25Search(kb, q, topK).map(c => ({ ...c, kb: entry.id, kbName: entry.name }));
      }));
      const chunks = groups.flat().sort((a, b) => b.score - a.score).slice(0, topK);
      sendJson(res, 200, { query: q, topK, chunks });
      return;
    }
    sendJson(res, 404, { error: '未找到接口。可用：/packs-manifest.json · /packs/:file · /api/kb/search' });
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { error: '服务内部错误：' + err.message });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  process.stderr.write(`[pack-server] 资源包服务 http://${HOST}:${PORT}（DATA_DIR=${DATA_DIR}）\n`);
});
server.on('error', (e) => {
  process.stderr.write(`[pack-server] 启动失败：${e.code === 'EADDRINUSE' ? `端口 ${PORT} 已被占用` : e.message}\n`);
  process.exit(1);
});