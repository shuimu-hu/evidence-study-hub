// kb-query.js — 知识库按需检索层：共享 BM25 打分 + 启用库合并召回（本地切片 / 远端 Top-K）+ 资源包网络层。
// 远端知识库只回传最相关片段，客户端 0 全量下载；直连失败（CORS / 网络）自动走同源只读代理。
import * as packDb from './pack-db.js';

/* ---------- 轻量 BM25（自 views/verify.js 抽取，供全站复用） ---------- */

export function tokenize(text) {
  const tokens = (String(text).toLowerCase().match(/[a-z0-9]+/g) || []);
  const cjkRuns = String(text).match(/[一-鿿]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) tokens.push(run);
    for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
  }
  return tokens;
}

export function bm25Scores(claim, paragraphs) {
  const query = [...new Set(tokenize(claim))];
  const docs = paragraphs.map(p => tokenize(p.text));
  const N = docs.length;
  const avgdl = docs.reduce((s, d) => s + d.length, 0) / (N || 1);
  const df = new Map();
  for (const doc of docs) {
    for (const t of new Set(doc)) df.set(t, (df.get(t) || 0) + 1);
  }
  const k1 = 1.5, b = 0.75;
  return paragraphs.map((p, i) => {
    const doc = docs[i];
    const tf = new Map();
    for (const t of doc) tf.set(t, (tf.get(t) || 0) + 1);
    let score = 0;
    for (const t of query) {
      const f = tf.get(t) || 0;
      if (!f) continue;
      const n = df.get(t) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * doc.length / (avgdl || 1)));
    }
    return { id: p.id, score };
  });
}

/* ---------- 资源包网络层：直连优先，失败走同源只读代理 ---------- */

export async function fetchJsonSmart(url, { signal, timeout = 12000 } = {}) {
  const target = String(url || '');
  const sameOrigin = target.startsWith('/');
  if (!sameOrigin && !/^https?:\/\//i.test(target)) throw new Error('地址必须以 http:// 或 https:// 开头');
  const attempt = async (u) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetch(u, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { throw new Error('返回内容不是合法 JSON'); }
      return { json, bytes: new TextEncoder().encode(text).length };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  };
  try {
    return await attempt(target);
  } catch (err) {
    if (signal?.aborted || sameOrigin) throw err;
    try {
      return await attempt('/api/packs/proxy?url=' + encodeURIComponent(target));
    } catch {
      throw new Error(`无法获取 ${target}（${err.message}；只读代理亦不可用）`);
    }
  }
}

/* ---------- 知识库召回 ---------- */

function normalizeRemoteChunks(data) {
  const arr = Array.isArray(data) ? data : Array.isArray(data?.chunks) ? data.chunks : Array.isArray(data?.results) ? data.results : [];
  return arr
    .filter(c => c && String(c.text || c.content || '').trim())
    .map((c, i) => ({
      id: String(c.id ?? `r${i}`),
      title: String(c.title || ''),
      text: String(c.text || c.content),
      source: String(c.source || ''),
      loc: String(c.loc || c.location || ''),
      score: Number.isFinite(c.score) ? c.score : null,
    }));
}

async function searchRemoteKb(kb, query, topK, signal) {
  const url = new URL(kb.searchEndpoint);
  url.searchParams.set('q', query);
  url.searchParams.set('topK', String(topK));
  if (kb.remoteId) url.searchParams.set('kb', String(kb.remoteId));
  const { json } = await fetchJsonSmart(url.href, { signal, timeout: 8000 });
  return normalizeRemoteChunks(json).slice(0, topK);
}

/**
 * 向所有已启用知识库按需召回。
 * 本地 / 已离线库走 IndexedDB 切片 BM25；远端在线库只请求 Top-K 片段。
 * 返回 { hits, kbCount, errors }；hits 含 kbId / kbName / id / title / text / source / loc / rel（0–1 相对相关度）。
 */
export async function searchKbs(query, { topK = 6, signal, kbId = null } = {}) {
  const q = String(query || '').trim();
  const kbs = (await packDb.listKbs()).filter(k => k.enabled && (!kbId || k.id === kbId));
  const errors = [];
  if (!q || !kbs.length) return { hits: [], kbCount: kbs.length, errors };
  const groups = await Promise.all(kbs.map(async (kb) => {
    try {
      const chunks = await packDb.getKbChunks(kb.id);
      let hits;
      if (chunks.length) {
        const scored = bm25Scores(q, chunks.map(c => ({ id: c.id, text: c.text })))
          .filter(s => s.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, topK);
        const byId = new Map(chunks.map(c => [c.id, c]));
        hits = scored.map(s => ({ ...byId.get(s.id), score: s.score }));
      } else if (kb.mode === 'remote' && kb.searchEndpoint) {
        hits = await searchRemoteKb(kb, q, topK, signal);
      } else {
        return [];
      }
      const max = Math.max(...hits.map(h => h.score || 0), 0);
      return hits.map(h => ({
        kbId: kb.id, kbName: kb.name,
        id: h.id, title: h.title || '', text: h.text, source: h.source || '', loc: h.loc || '',
        rel: max > 0 && h.score != null ? h.score / max : (h.score == null ? 0.5 : 0),
      }));
    } catch (err) {
      if (!signal?.aborted) errors.push(`「${kb.name}」召回失败：${err.message}`);
      return [];
    }
  }));
  const hits = groups.flat().sort((a, b) => b.rel - a.rel).slice(0, topK);
  return { hits, kbCount: kbs.length, errors };
}