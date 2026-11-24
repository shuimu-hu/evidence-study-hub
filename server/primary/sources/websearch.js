import * as cheerio from 'cheerio';
import { httpGet, decodeHtml, hostOf, normText, mapLimit, sleep, tokenize, UA } from '../util.js';
import { scoreCandidate, expandTokens, extractYears } from '../router.js';

// 合法检索栈：仅官方免费 API（Tavily 可选 key）与 robots 允许的公开列表页导航。
// 不做搜索引擎 SERP 抓取、不做指纹伪装、不绕验证码；原文抓取另受 fetch.js 的 robots/Crawl-delay 闸门约束。

const cleanUrl = (u) => {
  try {
    const x = new URL(u);
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|spm$|wfr$)/i.test(k)) x.searchParams.delete(k);
    return x.href;
  } catch { return u; }
};

let tavilyBreaker = 0;

async function tavilySearch(query, limit, key = process.env.TAVILY_API_KEY) {
  if (!key) return [];
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, max_results: limit, search_depth: 'basic', topic: 'general', include_answer: false, include_raw_content: false }),
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 401 || res.status === 403) throw new Error('Tavily unauthorized（检查 TAVILY_API_KEY）');
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
  const data = await res.json();
  return (data.results || []).map(r => ({
    title: normText(r.title),
    url: cleanUrl(r.url),
    snippet: normText(r.content || '').slice(0, 300),
    issuerHint: null,
  })).filter(r => r.url?.startsWith('http')).slice(0, limit);
}

const searchCache = new Map();
const CACHE_TTL = 5 * 60 * 1000;
const CACHE_MAX = 50;
const cacheKey = (query, limit, zh) => `${zh ? 'zh' : 'en'}|${limit}|${query}`;
function cacheGet(key) {
  const e = searchCache.get(key);
  if (!e) return null;
  if (Date.now() - e.t > CACHE_TTL) { searchCache.delete(key); return null; }
  searchCache.delete(key);
  searchCache.set(key, e);
  return e.results;
}
function cacheSet(key, results) {
  if (searchCache.size >= CACHE_MAX) searchCache.delete(searchCache.keys().next().value);
  searchCache.set(key, { t: Date.now(), results });
}

const etld1 = (host) => {
  const parts = host.split('.');
  const n = /\.(com|net|org|gov|edu|ac)\.[a-z]{2}$/i.test(host) ? 3 : 2;
  return parts.slice(-n).join('.');
};

// 国家统计局「最新发布」列表页：公开目录导航，按发布日期二分定位窗口后顺扫。
const idxCache = new Map();
async function fetchIndexPage(n) {
  if (idxCache.has(n)) return idxCache.get(n);
  const url = n === 1 ? 'https://www.stats.gov.cn/sj/zxfb/' : `https://www.stats.gov.cn/sj/zxfb/index_${n}.html`;
  let page = null;
  try {
    const { buf, ctype, status } = await httpGet(url, { timeout: 15000 });
    if (status === 404 || status === 410) page = { missing: true };
    else if (status < 400) {
      const $ = cheerio.load(decodeHtml(buf, ctype));
      const seen = new Set();
      const items = [];
      $('a[href]').each((_, el) => {
        const h = $(el).attr('href') || '';
        const m = h.match(/(20\d{4})\/(t20\d{6}_\d+)\.html/);
        if (!m) return;
        const abs = `https://www.stats.gov.cn/sj/zxfb/${m[1]}/${m[2]}.html`;
        if (seen.has(abs)) return;
        seen.add(abs);
        const li = $(el).closest('li');
        items.push({
          title: normText($(el).text()),
          url: abs,
          date: (li.text().match(/20\d{2}-\d{2}-\d{2}/) || [])[0] || null,
        });
      });
      const dates = items.map(i => i.date).filter(Boolean).sort();
      page = { items, min: dates[0] || null, max: dates[dates.length - 1] || null };
    }
  } catch { page = null; }
  idxCache.set(n, page);
  await sleep(400);
  return page;
}

function releaseWindow(question) {
  const m = question.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月/);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]);
    return [
      new Date(Date.UTC(y, mo - 1, 1)).toISOString().slice(0, 10),
      new Date(Date.UTC(y, mo, 28)).toISOString().slice(0, 10),
    ];
  }
  const ys = extractYears(question);
  if (ys.length) {
    const y = Math.max(...ys);
    return [`${y + 1}-01-01`, `${y + 1}-12-31`];
  }
  return null;
}

async function statsIndexSearch(question, { limit = 8, log, deadline = Date.now() + 40000 } = {}) {
  const win = releaseWindow(question);
  const wStart = win ? win[0] : '0000-01-01';
  const wEnd = win ? win[1] : '9999-12-31';
  let fetched = 0;
  const take = async (n) => { fetched++; return fetchIndexPage(n); };
  let start = 1;
  if (win) {
    let lo = 1, hi = 80, found = null;
    while (lo <= hi && Date.now() < deadline) {
      const mid = (lo + hi) >> 1;
      const p = await take(mid);
      if (!p || p.missing || !p.max) { hi = mid - 1; continue; }
      if (p.max < wStart) hi = mid - 1;
      else if (p.min > wEnd) lo = mid + 1;
      else { found = mid; break; }
    }
    if (found == null) {
      log?.push({ step: 'search', source: 'stats-index', query: question, hits: 0, note: '列表页未覆盖目标日期窗口' });
      return [];
    }
    start = found;
  }
  const pool = [];
  const addPage = (p) => { for (const it of p.items) if (it.date && it.date >= wStart && it.date <= wEnd) pool.push(it); };
  if (win) {
    const p0 = await take(start);
    if (p0 && !p0.missing) addPage(p0);
    for (let n = start - 1; n >= 1 && fetched < 24 && Date.now() < deadline; n--) {
      const p = await take(n);
      if (!p || p.missing) break;
      addPage(p);
      if (p.min && p.min > wEnd) break;
    }
    for (let n = start + 1; n <= 80 && fetched < 24 && Date.now() < deadline; n++) {
      const p = await take(n);
      if (!p || p.missing) break;
      addPage(p);
      if (p.max && p.max < wStart) break;
    }
  } else {
    for (let n = start; n < start + 3 && Date.now() < deadline; n++) {
      const p = await take(n);
      if (!p || p.missing) break;
      pool.push(...p.items);
    }
  }
  const qw = new Set(tokenize(question).filter(t => t.length >= 2).map(t => t.toLowerCase()));
  const scored = pool.map(it => {
    const text = it.title.toLowerCase();
    let overlap = 0;
    for (const w of qw) if (text.includes(w)) overlap++;
    return { ...it, overlap };
  }).filter(it => it.overlap >= 2 || qw.size <= 2);
  scored.sort((a, b) => b.overlap - a.overlap);
  log?.push({ step: 'search', source: 'stats-index', query: question, pages_fetched: fetched, hits: Math.min(scored.length, limit) });
  return scored.slice(0, limit).map(it => ({
    title: it.title,
    url: it.url,
    snippet: '',
    issuerHint: '国家统计局',
    date: it.date,
    origin: 'stats-index',
    kind: 'web',
  }));
}

export async function webSearch(query, { limit = 8, log, tavilyKey, route, question } = {}) {
  const zh = /[一-鿿]/.test(query);
  const hasTavily = !!(tavilyKey || process.env.TAVILY_API_KEY);
  const ck = cacheKey(query, limit, zh);
  const cached = cacheGet(ck);
  if (cached) {
    log?.push({ step: 'search', source: 'cache', query, hits: cached.length });
    return cached;
  }
  const wantStats = zh && (route?.type === 'statistics' || /统计|公报|生产总值|GDP|增长|产量|收入|支出/.test(query));
  const chains = [
    ['tavily', hasTavily && !(tavilyBreaker && Date.now() - tavilyBreaker < 600000) ? () => tavilySearch(query, limit, tavilyKey) : null],
    ['stats-index', wantStats ? () => statsIndexSearch(question || query, { limit, log }) : null],
  ];
  const active = chains.filter(([, fn]) => fn);
  if (!active.length) {
    log?.push({ step: 'search', source: 'all', query, hits: 0, note: '无可用合法通道（可配置 Tavily key 启用官方搜索 API）' });
    return [];
  }
  const collected = [];
  await mapLimit(active, 2, async ([name, fn]) => {
    try {
      const r = await fn();
      if (r?.length) {
        collected.push({ name, results: r });
        if (name !== 'stats-index') log?.push({ step: 'search', source: name, query, hits: r.length });
      } else if (name !== 'stats-index') {
        log?.push({ step: 'search', source: name, query, hits: 0 });
      }
    } catch (e) {
      log?.push({ step: 'search', source: name, query, error: String(e.message || e) });
      if (name === 'tavily' && /unauthorized/.test(String(e.message || e))) tavilyBreaker = Date.now();
    }
  });
  if (!collected.length) {
    log?.push({ step: 'search', source: 'all', query, hits: 0 });
    return [];
  }
  const byUrl = new Map();
  for (const { name, results } of collected) {
    for (const r of results) {
      const key = r.url.replace(/[#?].*$/, '').replace(/\/$/, '');
      const prev = byUrl.get(key);
      if (prev) {
        prev.origins = [...new Set([...prev.origins, name])];
        if ((r.snippet || '').length > (prev.snippet || '').length) prev.snippet = r.snippet;
        if (!prev.issuerHint && r.issuerHint) prev.issuerHint = r.issuerHint;
        if (!prev.date && r.date) prev.date = r.date;
      } else {
        byUrl.set(key, { ...r, origins: [name], origin: name, kind: 'web' });
      }
    }
  }
  const siteEngines = new Map();
  for (const r of byUrl.values()) {
    const site = etld1(hostOf(r.url));
    if (!siteEngines.has(site)) siteEngines.set(site, new Set());
    for (const o of r.origins) siteEngines.get(site).add(o);
  }
  const merged = [...byUrl.values()];
  merged.sort((a, b) => b.origins.length - a.origins.length);
  const resolved = merged.slice(0, limit).map(r => ({
    ...r,
    url: cleanUrl(r.url),
    crossSite: (siteEngines.get(etld1(hostOf(r.url)))?.size || 1) > 1,
  }));
  log?.push({ step: 'search', source: 'merge', query, engines: collected.map(c => c.name), hits: resolved.length });
  cacheSet(ck, resolved);
  return resolved;
}

export function rankWebResults(results, route, question, log) {
  const qw = new Set([
    ...tokenize(question).filter(t => t.length >= 2),
    ...(route.bilingual ? expandTokens(question) : []),
  ].map(t => t.toLowerCase()));
  const quoteMode = /["“”「」『』]/.test(question) && /说过|声称|宣称|名言|出处|quote|said/i.test(question);
  const speaker = (question.match(/([一-鿿]{2,8}?)(?:是否|曾经|曾)?(?:说过|声称|宣称|表示|指出)/) || [])[1] || null;
  const seen = new Set();
  const cands = [];
  let junk = 0;
  for (const r of results) {
    const key = r.url.replace(/[#?].*$/, '').replace(/\/$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    const text = `${r.title} ${r.snippet}`.toLowerCase();
    let overlap = 0;
    for (const w of qw) if (text.includes(w)) overlap++;
    const c = {
      ...r,
      relevance: qw.size ? (overlap / qw.size) * 4 : 0,
      sourceKind: 'unknown',
    };
    scoreCandidate(c, route);
    if ((r.origins || []).length > 1) c.score += 2;
    if (r.crossSite) c.score += 1;
    if (route.agencies.some(a => a.name && (r.issuerHint || '').includes(a.name))) c.score += 6;
    c.sourceKind = c.primaryHint ? 'primary' : 'secondary';
    if (quoteMode && c.sourceKind === 'primary') {
      const attributable = (speaker && (r.title || '').includes(speaker))
        || /实录|发布会|公告|采访|原文|transcript|press|speech|interview/i.test(`${r.title} ${r.url}`);
      if (!attributable) { c.sourceKind = 'secondary'; c.primaryHint = false; }
    }
    const agencyHost = route.agencies?.some(a => a.sites.some(s => hostOf(r.url).endsWith(s)));
    if (!agencyHost && (c.relevance || 0) < 0.4) { junk++; continue; }
    cands.push(c);
  }
  if (junk && log) log.push({ step: 'rank', query: question, discarded_junk: junk, kept: cands.length });
  cands.sort((a, b) => b.score - a.score);
  return cands;
}

export function isOfficialHost(url, route) {
  const host = hostOf(url);
  if (route?.agencies?.some(a => a.sites.some(s => host.endsWith(s)))) return true;
  return /(?:^|\.)(?:gov\.cn|gov|arxiv\.org|nih\.gov|who\.int|un\.org|europa\.eu|bls\.gov|census\.gov|bea\.gov|federalreserve\.gov)$/i.test(host)
    || /(?:^|\.)(?:github\.com|readthedocs\.io|rfc-editor\.org|w3\.org|ietf\.org|python\.org|nodejs\.org|mozilla\.org)$/i.test(host);
}