import * as cheerio from 'cheerio';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { extractText, getDocumentProxy } from 'unpdf';
import { httpGet, decodeHtml, normText, hostOf, truncate, sleep } from '../util.js';
import { fetchJinaText } from '../../../functions/shared/jina.js';
import { assertSafeExternalUrl } from '../../net-guard.js';
import { extractPublishedDate, officialPublisherForUrl } from '../../../functions/shared/http.js';

const robotsCache = new Map();
const hostLastFetch = new Map();
function parseRobots(text) {
  const groups = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const match = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === 'user-agent') {
      if (current?.rules.length) {
        groups.push(current);
        current = null;
      }
      if (!current) current = { agents: [], rules: [], delay: 0 };
      current.agents.push(value.toLowerCase());
    } else if (current && key === 'allow' && value) {
      current.rules.push({ path: value, allow: true });
    } else if (current && key === 'disallow' && value) {
      current.rules.push({ path: value, allow: false });
    } else if (current && key === 'crawl-delay') {
      current.delay = Math.max(0, Math.min(Number(value) || 0, 2));
    }
  }
  if (current) groups.push(current);
  const specific = groups.filter(group => group.agents.some(agent => agent !== '*' && 'evidencestudyhub'.includes(agent)))
    .sort((a, b) => Math.max(...b.agents.map(agent => agent.length)) - Math.max(...a.agents.map(agent => agent.length)));
  return specific[0] || groups.find(group => group.agents.includes('*')) || { rules: [], delay: 0 };
}
async function robotsPolicy(rawUrl) {
  const origin = new URL(rawUrl).origin;
  const hit = robotsCache.get(origin);
  if (hit && Date.now() - hit.t < 600000) return hit;
  const pol = { t: Date.now(), delay: 0, rules: [] };
  try {
    const robotsUrl = new URL('/robots.txt', origin).href;
    const { buf, status } = await httpGet(robotsUrl, {
      timeout: 8000,
      validateUrl: async raw => (await boundedOperation(assertSafeExternalUrl(raw, { label: 'robots.txt 地址' }), 2000, 'robots.txt 地址安全校验')).href,
    });
    if (status < 400) Object.assign(pol, parseRobots(buf.toString('utf8')));
  } catch { /* robots 不可达 ≠ 明确禁止 */ }
  robotsCache.set(origin, pol);
  return pol;
}
function robotsRuleMatches(pattern, path) {
  const anchored = pattern.endsWith('$');
  const source = (anchored ? pattern.slice(0, -1) : pattern)
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${source}${anchored ? '$' : ''}`).test(path);
}
function robotsAllows(pol, path) {
  let best = null;
  for (const rule of pol.rules) {
    if (robotsRuleMatches(rule.path, path) && (!best || rule.path.length > best.path.length)) best = rule;
  }
  return !best || best.allow;
}
async function robotsGate(url) {
  const origin = new URL(url).origin;
  const pol = await robotsPolicy(url);
  const target = new URL(url);
  if (!robotsAllows(pol, `${target.pathname}${target.search}`)) return { ok: false, pol };
  const wait = (hostLastFetch.get(origin) || 0) + pol.delay * 1000 - Date.now();
  if (wait > 0) await sleep(wait);
  hostLastFetch.set(origin, Date.now());
  return { ok: true, pol };
}

const PAYWALL_MARKERS = /access through (?:your|an) institution|purchase (?:pdf|access|article)|sign in to (?:view|access|read)|subscribe to (?:read|view|access)|buy this article|get full[- ]text access|rent this article|全文需|登录后(?:查看|阅读|下载)|付费(?:阅读|下载)|仅显示摘要/i;
const ABSTRACT_MARKERS = /\babstract\b|摘\s*要|内容提要/i;

const ISSUER_BY_HOST = [
  [/stats\.gov\.cn$/, '国家统计局'], [/pbc\.gov\.cn$/, '中国人民银行'],
  [/customs\.gov\.cn$/, '海关总署'], [/mof\.gov\.cn$/, '财政部'],
  [/miit\.gov\.cn$/, '工业和信息化部'], [/moe\.gov\.cn$/, '教育部'],
  [/nhc\.gov\.cn$/, '国家卫生健康委'], [/gov\.cn$/, '中国政府网'],
  [/bls\.gov$/, 'U.S. Bureau of Labor Statistics'], [/census\.gov$/, 'U.S. Census Bureau'],
  [/bea\.gov$/, 'U.S. Bureau of Economic Analysis'], [/arxiv\.org$/, 'arXiv'],
  [/nature\.com$/, 'Springer Nature'], [/science\.org$/, 'AAAS'],
  [/acm\.org$/, 'ACM'], [/ieee\.org$/, 'IEEE'],
];

export async function fetchDocument(url, { route, meta = {}, extraction = { jina: { enabled: false, key: '' } }, deadline } = {}) {
  const doc = {
    url, finalUrl: url, kind: 'html', access: 'failed', sourceKind: meta.sourceKind || 'unknown',
    title: meta.title || null, authors: meta.authors || null, issuer: meta.issuer || null,
    officialPublisher: meta.officialPublisher || null,
    date: meta.date || null, providerDate: meta.providerDate || null, version: meta.version || null, doi: meta.doi || null,
    citedBy: Number.isFinite(meta.citedBy) ? meta.citedBy : null,
    venue: meta.venue || null,
    isOa: !!meta.isOa,
    pdfUrl: /^https?:\/\//i.test(String(meta.pdfUrl || '')) ? meta.pdfUrl : null,
    retracted: !!meta.retracted,
    windows: [], tables: [], text: '', error: null, paywall: false,
  };
  let robotsDenied = false;
  let accessDenied = false;
  const remaining = () => deadline ? Math.max(0, deadline - Date.now()) : 8000;
  try {
    if (!remaining()) throw new Error('检索时间预算已用完，未发起页面抓取');
    try { url = (await boundedOperation(assertSafeExternalUrl(url, { label: '原文地址' }), Math.min(2000, remaining()), '原文地址安全校验')).href; }
    catch (error) { accessDenied = true; throw error; }
    doc.url = url;
    doc.finalUrl = url;
    const { buf, ctype, status, finalUrl } = await httpGet(url, {
      timeout: Math.min(8000, remaining()),
      validateUrl: async raw => {
        try { return (await boundedOperation(assertSafeExternalUrl(raw, { label: '原文地址' }), Math.min(2000, remaining()), '重定向地址安全校验')).href; }
        catch (error) { accessDenied = true; throw error; }
      },
      beforeFetch: async raw => {
        const gate = await robotsGate(raw);
        if (!gate.ok) {
          robotsDenied = true;
          throw new Error('robots.txt 禁止抓取该路径');
        }
      },
    });
    doc.finalUrl = finalUrl || url;
    if (status >= 400) {
      accessDenied = [401, 403, 404, 410].includes(status);
      throw new Error(`HTTP ${status}`);
    }
    const isPdf = /application\/pdf/i.test(ctype) || /\.pdf($|\?)/i.test(finalUrl) || buf.subarray(0, 5).toString('latin1') === '%PDF-';
    if (isPdf) await extractPdf(doc, buf);
    else extractHtml(doc, decodeHtml(buf, ctype), finalUrl);
    inferMeta(doc, route);
    if (extraction?.jina?.enabled && ['abstract_only', 'toc_only'].includes(doc.access) && remaining()) {
      try {
        await boundedOperation(useJinaFallback(doc, extraction), Math.min(6000, remaining()), 'Jina Reader 回退');
        inferMeta(doc, route);
      } catch { /* 保留已取得的摘要或目录 */ }
    }
  } catch (e) {
    const directError = String(e.message || e);
    if (extraction?.jina?.enabled && !robotsDenied && !accessDenied && remaining()) {
      try {
        await boundedOperation(useJinaFallback(doc, extraction), Math.min(6000, remaining()), 'Jina Reader 回退');
        inferMeta(doc, route);
        return doc;
      } catch (fallbackError) {
        doc.error = `${directError}；Jina Reader 回退失败：${fallbackError.message || fallbackError}`;
      }
    } else doc.error = directError;
    doc.access = 'failed';
  }
  return doc;
}

async function boundedOperation(promise, timeout, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}超时`)), timeout); }),
    ]);
  } finally { clearTimeout(timer); }
}

async function useJinaFallback(doc, extraction) {
  const targetGate = await robotsGate(doc.finalUrl);
  if (!targetGate.ok) throw new Error('robots.txt 禁止抓取该路径');
  const result = await fetchJinaText(doc.finalUrl, { ...extraction.jina, maxBytes: 1500000, timeout: 30000 });
  extractJina(doc, result.text);
}

function extractJina(doc, text) {
  doc.kind = /\.pdf(?:$|[?#])/i.test(doc.finalUrl) ? 'pdf' : 'html';
  doc.extraction = 'jina';
  doc.tables = [];
  doc.text = text;
  doc.finalUrl = doc.finalUrl || doc.url;
  const firstLine = normText(text.split('\n').find(line => line.trim()) || '').replace(/^#{1,6}\s*/, '');
  if (!doc.title && firstLine && firstLine.length <= 150) doc.title = firstLine;
  const paragraphs = text.split(/\n+/).map(line => normText(line)).filter(line => line.length > 12);
  doc.windows = paragraphs.map((paragraph, index) => ({
    text: paragraph,
    kind: 'paragraph',
    locator: `${doc.kind === 'pdf' ? 'PDF 提取' : 'Jina Reader'}正文第 ${index + 1} 段`,
  }));
  if (!paragraphs.length) doc.windows.push({ text: truncate(text, 3000), kind: 'paragraph', locator: doc.kind === 'pdf' ? 'PDF 提取正文' : 'Jina Reader 正文' });
  const hasAbstract = ABSTRACT_MARKERS.test(text.slice(0, 6000));
  doc.paywall = PAYWALL_MARKERS.test(text.slice(0, 200000));
  doc.access = text.length > 800 && !doc.paywall ? 'full_text' : hasAbstract && text.length > 100 ? 'abstract_only' : 'toc_only';
  doc.error = null;
}

async function extractPdf(doc, buf) {
  doc.kind = 'pdf';
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(text) ? text : [text];
  const allLines = [];
  pages.forEach((pageText, i) => {
    const lines = (pageText || '').split('\n').map(l => l.trim()).filter(Boolean);
    let tableCaption = null;
    lines.forEach((line, j) => {
      const cap = line.match(/^(Table|Tab\.|表)\s*\d+[：:.]?/i);
      if (cap) tableCaption = truncate(line, 80);
      else if (/^\d+(?:\.\d+)*\s+[A-Z一-鿿]/.test(line)) tableCaption = null;
      let end = j + 2;
      const hasStop = (l) => /[.。](\s|$)/.test(l);
      while (end < Math.min(lines.length, j + 5) && !hasStop(lines[end - 1])) end++;
      const context = lines.slice(Math.max(0, j - 1), end).join(' ');
      doc.windows.push({
        text: context, kind: 'pdf_line',
        locator: `PDF第${i + 1}页第${j + 1}行` + (tableCaption ? `（${truncate(tableCaption, 30)}附近）` : ''),
        caption: tableCaption,
        page: i + 1, line: j + 1,
      });
      allLines.push(line);
    });
  });
  doc.text = allLines.join('\n');
  doc.access = doc.text.length > 800 ? 'full_text' : 'toc_only';
  const t = doc.text.match(/^\s*([^\n]{10,150})/);
  if (!doc.title && t) doc.title = normText(t[1]);
}

function extractHtml(doc, html, url) {
  const $ = cheerio.load(html);
  $('script, style, noscript, iframe, nav, footer, header').remove();

  const ogTitle = $('meta[property="og:title"]').attr('content');
  const htmlTitle = $('title').text().trim();
  let article = null;
  try {
    const dom = new JSDOM(html, { url });
    dom.window.document.querySelectorAll('script, style, noscript, iframe, nav, footer, header, aside, form').forEach(node => node.remove());
    article = new Readability(dom.window.document).parse();
  } catch { /* readability failure falls back to body text */ }

  const attributedHtml = `${$('head').html() || ''}${$('article, main, [role="main"]').first().html() || $('body').html() || ''}`;
  doc.date ||= extractPublishedDate(attributedHtml);
  doc.title = doc.title || normText(article?.title || ogTitle || htmlTitle || $('h1').first().text());
  const byline = article?.byline || $('meta[name="author"]').attr('content')
    || $('meta[property="article:author"]').attr('content');
  if (byline && !doc.authors) doc.authors = [normText(byline)];

  const bodyText = normText(article?.textContent || $('body').text() || $.text());
  doc.text = article?.textContent?.trim() || $('body').text() || '';

  const paras = (article?.textContent || doc.text).split(/\n+/).map(s => s.trim()).filter(s => s.length > 12);
  paras.forEach((p, i) => {
    const art = p.match(/^第[一二三四五六七八九十百千\d]+条/);
    doc.windows.push({
      text: p, kind: 'paragraph',
      locator: art ? `${art[0]}（正文第${i + 1}段）` : `正文第${i + 1}段`,
    });
  });

  $('h1, h2, h3, h4').each((_, el) => {
    const t = normText($(el).text());
    if (t && t.length > 3 && t.length < 120) doc.windows.push({ text: t, kind: 'heading', locator: `标题「${truncate(t, 40)}」` });
  });

  extractTables(doc, $);

  const hasAbstract = ABSTRACT_MARKERS.test(doc.text.slice(0, 6000));
  doc.paywall = PAYWALL_MARKERS.test(html.slice(0, 200000));
  if (doc.paywall && doc.text.length < 3000) doc.access = 'abstract_only';
  else if (doc.text.length > 800) doc.access = 'full_text';
  else if (hasAbstract && doc.text.length > 100) doc.access = 'abstract_only';
  else doc.access = 'toc_only';

  if (doc.access === 'abstract_only') {
    const abs = doc.text.match(/(?:abstract|摘\s*要)[：:\s]*([\s\S]{80,2500}?)(?:\n\s*\n|keywords|关键词| introduction|引言|1[\s.、]|©|references)/i);
    if (abs) doc.windows.push({ text: normText(abs[1]), kind: 'abstract', locator: '摘要' });
  }
  if (!paras.length && doc.text) {
    doc.windows.push({ text: truncate(doc.text, 3000), kind: 'paragraph', locator: '页面正文' });
  }
  doc.htmlLength = html.length;
}

function extractTables(doc, $) {
  const tableCount = $('table').length;
  $('table').each((ti, table) => {
    const $t = $(table);
    const rows = [];
    $t.find('tr').each((_, tr) => {
      const cells = $(tr).find('th, td').map((_, c) => normText($(c).text())).get();
      if (cells.some(c => c)) rows.push(cells);
    });
    if (rows.length < 2 || Math.max(...rows.map(r => r.length)) < 2) return;
    if (rows.length > 300) return;
    let caption = normText($t.find('caption').first().text());
    if (!caption) {
      const prev = $t.prevAll('h1, h2, h3, h4, p, div').first().text();
      const m = normText(prev).match(/((?:表|Table)\s*[\d.]+[：:·\s][^。；\n]{2,60}|[^\n。；]{2,50}(?:情况|结果|核算|数据|统计)[^\n。；]{0,20})/);
      if (m) caption = m[1];
    }
    if (!caption) {
      let node = $t;
      for (let up = 0; up < 3 && !caption; up++) {
        const prev = node.prevAll('h1, h2, h3, h4, p, div, span').first();
        if (prev.length) {
          const txt = normText(prev.text());
          const m = txt.match(/((?:表|Table)\s*[\d.]+[：:·\s][^。；\n]{2,60})/);
          if (m) caption = m[1];
          else if (txt && txt.length < 80) caption = txt;
        }
        node = node.parent();
      }
    }
    if (!caption) {
      const prevText = normText($t.prev().text()) || normText($t.parent().prev().text());
      if (prevText && prevText.length < 80) caption = prevText;
    }
    if (!caption && tableCount === 1) {
      caption = normText($('h1').first().text()) || normText(doc.title || '');
    }
    caption = caption || `第${ti + 1}个表格`;
    const $heads = $t.prevAll('h1, h2, h3, h4');
    const head = normText(($heads.length ? $heads.first() : $t.prevAll().find('h1, h2, h3, h4').last()).text());
    const tableTitle = /20\d{2}年|(?:表|Table)\s*\d/.test(head) && head.length <= 80 ? head : '';
    const headers = rows[0];
    const tableInfo = { caption, headers, rows: rows.slice(1), locator: `表「${truncate(caption, 50)}」` };
    doc.tables.push(tableInfo);
    rows.slice(1).forEach((r, ri) => {
      const label = r[0] && r[0].length < 40 ? r[0] : `第${ri + 1}`;
      const text = `${caption} ｜ ${headers.join('｜')} ｜ ${r.join('｜')}`;
      doc.windows.push({
        text, kind: 'table_row',
        locator: `表「${truncate(caption, 40)}」${label}行（列：${truncate(headers.join('、'), 60)}）`,
        tableCaption: caption,
        tableTitle,
      });
    });
    doc.windows.push({ text: `${caption} ｜ ${headers.join('｜')}`, kind: 'table_header', locator: `表「${truncate(caption, 40)}」表头`, tableTitle });
  });
}

function inferMeta(doc, route) {
  const host = hostOf(doc.finalUrl);
  if (route?.officialPublishers?.length) {
    const finalPublisher = officialPublisherForUrl(doc.finalUrl, route.officialPublishers);
    const requestedPublisher = officialPublisherForUrl(doc.url, route.officialPublishers);
    if (finalPublisher) {
      doc.sourceKind = 'primary';
      doc.officialPublisher = finalPublisher.key;
      if (!doc.issuer) doc.issuer = finalPublisher.name;
    } else if (requestedPublisher || doc.officialPublisher) {
      doc.sourceKind = 'secondary';
      doc.officialPublisher = null;
    }
  }
  if (!doc.issuer) {
    for (const [re, name] of ISSUER_BY_HOST) if (re.test(host)) { doc.issuer = name; break; }
  }
  if (!doc.issuer && doc.sourceKind === 'primary') doc.issuer = host;
  const src = doc.text.match(/来源[：:]\s*([^\s，。；<]{2,25})/);
  if (src && (!doc.issuer || /gov\.cn$/.test(host))) doc.issuer = normText(src[1]);
  if (!doc.date) doc.date = extractPublishedDate(doc.text);
  if (!doc.version) {
    const v = doc.finalUrl.match(/arxiv\.org\/(?:abs|pdf)\/[\d.]+(v\d+)/) || doc.finalUrl.match(/\/(v?\d+\.\d+(?:\.\d+)?)\//);
    if (v) doc.version = v[1];
  }
  const official = /(?:^|\.)(?:gov\.cn|gov|arxiv\.org|nih\.gov|who\.int|un\.org|europa\.eu|bls\.gov|census\.gov|bea\.gov|federalreserve\.gov|github\.com|readthedocs\.io|rfc-editor\.org|w3\.org|ietf\.org)$/i.test(host);
  if (doc.sourceKind === 'unknown') doc.sourceKind = official ? 'primary' : 'secondary';
  if (route?.type === 'paper' && /arxiv\.org|doi\.org|nature\.com|science\.org|acm\.org|ieee\.org|springer|wiley|sciencedirect/i.test(host)) doc.sourceKind = 'primary';
}