import { SearchError, hasEnabledSearchProvider, normalizeSearchConfig, searchWithProviders } from './search.js';
import { searchAcademic } from './academic.js';
import { extractHtmlText, fetchPublicText, robotsAllows, validatePublicUrl } from './http.js';
import { fetchJinaText } from './jina.js';

function classify(question, input = {}) {
  const type = ['paper', 'statistics', 'pubmed', 'tech'].includes(input.scope)
    ? (input.scope === 'pubmed' ? 'pubmed' : input.scope)
    : /论文|paper|研究|模型|实验|journal|doi/i.test(question) ? 'paper'
      : /统计|公报|生产总值|GDP|增长|产量|收入|支出/i.test(question) ? 'statistics'
        : /临床|药物|医学|生物|PubMed|therapy|clinical/i.test(question) ? 'pubmed'
          : /文档|documentation|API|版本|框架|library/i.test(question) ? 'tech'
            : /说过|声称|宣称|名言|出处|quote|said/i.test(question) ? 'news' : 'general';
  return {
    type,
    lang: input.language === 'zh' || input.language === 'en' ? input.language : (question.match(/[\u4e00-\u9fff]/g) || []).length > question.replace(/[\u4e00-\u9fff]/g, '').length * 0.3 ? 'zh' : 'en',
    quote: /["“”「」『』][^"“”」」』』]{4,100}["“”」」』』]/.test(question) && /说过|声称|宣称|名言|出处|quote|said/i.test(question),
  };
}

async function searchStatsIndex(question, limit) {
  const years = [...question.matchAll(/(20\d{2})/g)].map(match => Number(match[1]));
  const target = years.length ? Math.max(...years) : null;
  const pool = [];
  for (let page = 1; page <= 4; page++) {
    const url = page === 1 ? 'https://www.stats.gov.cn/sj/zxfb/' : `https://www.stats.gov.cn/sj/zxfb/index_${page}.html`;
    try {
      const result = await fetchPublicText(url, { maxBytes: 700000, timeout: 12000, maxRedirects: 2 });
      const matches = [...result.text.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
      for (const match of matches) {
        const link = match[1];
        const dateMatch = link.match(/(20\d{2})\/(t20\d{6}_\d+)\.html/i);
        if (!dateMatch) continue;
        const year = Number(dateMatch[1]);
        if (target && year !== target && year !== target + 1) continue;
        pool.push({
          title: match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
          url: `https://www.stats.gov.cn/sj/zxfb/${dateMatch[1]}/${dateMatch[2]}.html`,
          snippet: '', date: null, issuerHint: '国家统计局', provider: 'stats-index', kind: 'web',
        });
      }
    } catch { /* 下一分页继续 */ }
  }
  const tokens = question.toLowerCase().match(/[a-z0-9\u4e00-\u9fff]{2,}/g) || [];
  return pool.map(item => ({ ...item, score: tokens.filter(token => item.title.toLowerCase().includes(token)).length }))
    .filter(item => item.title && (tokens.length < 3 || item.score >= 2))
    .sort((a, b) => b.score - a.score).slice(0, limit);
}

function officialHost(url) {
  const host = new URL(url).hostname;
  return /(?:^|\.)(?:gov\.cn|gov|edu|ac\.uk|org|arxiv\.org|nih\.gov|who\.int|un\.org|europa\.eu|github\.com|w3\.org|ietf\.org|python\.org|nodejs\.org|mozilla\.org)$/i.test(host);
}

function atomsFor(question) {
  const phrases = [...question.matchAll(/["“”「」『』]([^"“”」」』』]{4,100})["“”」」』』]/g)].map(match => match[1].trim());
  const numbers = [...new Set((question.match(/(?<!\d)\d+(?:\.\d+)?%?(?!\d)/g) || []).filter(value => {
    const number = Number(value.replace('%', ''));
    return value.includes('.') || value.includes('%') || number < 1900 || number > 2100;
  }))];
  return { phrases, numbers };
}

function contextAround(text, needle) {
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  const start = Math.max(0, index - 140);
  const end = Math.min(text.length, index + needle.length + 240);
  return `${start ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
}

const CHALLENGE_MARKERS = /(?:^|\n)\s*(?:just a moment|attention required|checking your browser|verify you are human|enable javascript and cookies to continue|access denied|request blocked|captcha|人机验证|访问被拒绝|安全验证)/i;
const PAYWALL_MARKERS = /access through (?:your|an) institution|purchase (?:pdf|access|article)|sign in to (?:view|access|read)|subscribe to (?:read|view|access)|get full[- ]text access|登录后(?:查看|阅读|下载)|付费(?:阅读|下载)/i;
function classifyExtractedText(text) {
  const clean = String(text || '').trim();
  if (clean.length < 80 || CHALLENGE_MARKERS.test(clean.slice(0, 20000))) throw new Error('原文未提取到有效正文，可能返回了验证或拦截页面。');
  if (PAYWALL_MARKERS.test(clean.slice(0, 200000))) return 'abstract_only';
  return clean.length >= 200 ? 'full_text' : 'abstract_only';
}

function accessSummary(docs) {
  const count = access => docs.filter(doc => doc.access === access).length;
  return { pages_read: count('full_text'), full_text: count('full_text'), abstract_only: count('abstract_only'), toc_only: count('toc_only'), failed: count('failed') };
}

export async function searchPrimarySourcesLite(input = {}, { onEvent } = {}) {
  const question = String(input.question || '').trim();
  if (!question) throw new SearchError('invalid_query', '问题不能为空。', 400);
  if (question.length > 2000) throw new SearchError('invalid_query', '问题不能超过 2000 个字符。', 400);
  const config = normalizeSearchConfig(input.search);
  const route = classify(question, input);
  const log = [];
  const emit = event => { log.push(event); onEvent?.({ type: 'step', ...event }); };
  const freeRoute = config.freeSources && (['paper', 'statistics', 'pubmed'].includes(route.type) || route.type === 'news' && route.quote);
  const providerReady = hasEnabledSearchProvider(config);
  if (!freeRoute && !providerReady) {
    throw new SearchError('search_not_configured', '普通网页检索尚未配置。请打开「模型与工作台设置 → 搜索服务」，启用并填写至少一个搜索提供商；论文、PubMed、官方统计与引语考证仍可使用免密钥通道。', 428);
  }
  const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(input.date_from || '') ? input.date_from : null;
  const maxSources = Math.min(Math.max(Number(input.max_sources) || 6, 2), 10);
  const started = Date.now();
  onEvent?.({ type: 'phase', phase: 'route', route: { ...route, scope: input.scope || 'all', date_from: dateFrom, agencies: [], doc_sites: [], bilingual: false } });

  let candidates = [];
  if (config.freeSources && ['paper', 'pubmed'].includes(route.type)) {
    const results = await searchAcademic(question, { route, dateFrom, dateTo: input.date_to, log });
    candidates.push(...results.map(item => ({ ...item, sourceKind: 'primary', relevance: item.doi ? 3 : 2 })));
  }
  if (config.freeSources && route.type === 'statistics') {
    const results = await searchStatsIndex(question, 6);
    emit({ step: 'search', source: 'stats-index', query: question, hits: results.length });
    candidates.push(...results.map(item => ({ ...item, sourceKind: 'primary', relevance: 4 })));
  }
  if (config.freeSources && route.type === 'news' && route.quote) {
    candidates.push({ title: 'Quote Investigator · 引语出处考证', url: `https://quoteinvestigator.com/?s=${encodeURIComponent(question.replace(/["“”]/g, ''))}`, snippet: '', provider: 'quoteinvestigator', kind: 'web', sourceKind: 'secondary', relevance: 2 });
    emit({ step: 'direct', source: 'quoteinvestigator', query: question });
  }
  if (providerReady) {
    try {
      const { results } = await searchWithProviders(question, config, { limit: 8, log, validateUrl: validatePublicUrl });
      candidates.push(...results.map(item => ({ ...item, kind: 'web', sourceKind: officialHost(item.url) ? 'primary' : 'secondary', relevance: 1 })));
    } catch (error) {
      if (!candidates.length) throw error;
      emit({ step: 'search', source: 'all', query: question, error: error.message, code: error.code });
    }
  }
  if (dateFrom) candidates = candidates.filter(item => !/^\d{4}-\d{2}/.test(item.date || '') || item.date.slice(0, 10) >= dateFrom);
  const seen = new Set();
  candidates = candidates.filter(item => {
    if (!item.url || seen.has(item.url)) return false;
    seen.add(item.url);
    return true;
  }).sort((a, b) => b.relevance - a.relevance).slice(0, maxSources);
  onEvent?.({ type: 'phase', phase: 'selected', sources: candidates.map(item => ({ title: item.title, url: item.url })) });
  if (!candidates.length) throw new SearchError('no_results', '本次没有检索到候选来源。请调整问题、检查提供商额度或更换搜索服务后重试。', 404);

  const docs = [];
  const queue = [...candidates];
  const worker = async () => {
    while (queue.length) {
      const candidate = queue.shift();
      let isPdf = /\.pdf(?:$|[?#])/i.test(candidate.url) || /\.pdf(?:$|[?#])/i.test(candidate.pdfUrl || '');
      try {
        let result;
        let extraction = 'direct';
        try {
          result = await fetchPublicText(candidate.url, {
            maxBytes: 1200000,
            timeout: 12000,
            beforeFetch: async raw => {
              const robots = await robotsAllows(raw);
              if (!robots.allowed) throw Object.assign(new Error(robots.reason), { code: 'source_robots_denied' });
            },
          });
        } catch (error) {
          if (!config.extraction.jina.enabled || ['source_access_denied', 'source_not_found', 'source_robots_denied', 'source_unsafe_url'].includes(error.code)) throw error;
          const targetUrl = error.finalUrl || candidate.url;
          const robots = await robotsAllows(targetUrl);
          if (!robots.allowed) throw Object.assign(new Error(robots.reason), { code: 'source_robots_denied' });
          isPdf = /\.pdf(?:$|[?#])/i.test(targetUrl) || /\.pdf(?:$|[?#])/i.test(candidate.pdfUrl || '');
          result = await fetchJinaText(targetUrl, { ...config.extraction.jina, maxBytes: 1200000, timeout: 30000 });
          extraction = 'jina';
          emit({ step: 'fetch-fallback', source: 'jina', url: targetUrl, kind: isPdf ? 'pdf' : 'html' });
        }
        isPdf = /\.pdf(?:$|[?#])/i.test(result.url) || isPdf;
        const text = extraction === 'jina' ? result.text : extractHtmlText(result.text);
        const access = classifyExtractedText(text);
        docs.push({ ...candidate, kind: isPdf ? 'pdf' : 'html', extraction, finalUrl: result.url, text, access, issuer: candidate.issuerHint || candidate.venue || candidate.provider, error: null });
        emit({ step: 'fetch', url: result.url, access, kind: isPdf ? 'pdf' : 'html', extraction, error: null });
      } catch (error) {
        const abstract = candidate.kind === 'paper' && candidate.snippet;
        docs.push({ ...candidate, kind: isPdf ? 'pdf' : 'html', finalUrl: candidate.url, text: candidate.snippet || '', access: abstract ? 'abstract_only' : 'failed', error: error.message });
        emit({ step: 'fetch', url: candidate.url, access: abstract ? 'abstract_only' : 'failed', kind: isPdf ? 'pdf' : 'html', error: error.message });
      }
    }
  };
  await Promise.all([worker(), worker()]);

  const atoms = atomsFor(question);
  const evidence = [];
  const matchedAtoms = new Set();
  const seenEvidence = new Set();
  for (const doc of docs) {
    if (doc.access === 'failed' || !doc.text) continue;
    for (const [kind, values] of [['number', atoms.numbers], ['phrase', atoms.phrases]]) {
      for (const value of values) {
        if (!doc.text.toLowerCase().includes(value.toLowerCase())) continue;
        matchedAtoms.add(`${kind}:${value}`);
        const key = `${doc.finalUrl}|${kind}:${value}`;
        if (seenEvidence.has(key)) continue;
        seenEvidence.add(key);
        let locator = '检索接口返回的摘要';
        if (doc.access === 'full_text') locator = doc.extraction === 'jina' ? `Jina Reader 提取的${doc.kind === 'pdf' ? ' PDF' : '网页'}全文片段` : 'HTML 正文片段';
        evidence.push({
          claim: kind === 'number' ? `数值 ${value}` : `原文表述「${value}」`,
          title: doc.title || new URL(doc.finalUrl).hostname,
          author_or_issuer: doc.authors?.length ? doc.authors.join(', ') : doc.issuer || new URL(doc.finalUrl).hostname,
          url: doc.finalUrl,
          locator,
          quote: contextAround(doc.text, value),
          date: doc.date || null,
          version: doc.arxivId ? `arXiv ${doc.arxivId}` : null,
          doi: doc.doi || null,
          source_kind: doc.sourceKind,
          access: doc.access,
          supports: doc.sourceKind === 'primary' && doc.access === 'full_text' ? 'direct' : doc.sourceKind === 'primary' ? 'partial' : 'indirect',
          matched: value,
          cited_by: Number.isFinite(doc.citedBy) ? doc.citedBy : null,
          venue: doc.venue || null,
          is_oa: !!doc.isOa,
          pdf_url: /^https?:\/\//i.test(doc.pdfUrl || '') ? doc.pdfUrl : null,
          retracted: !!doc.retracted,
        });
      }
    }
  }
  const totalAtoms = atoms.numbers.length + atoms.phrases.length;
  const verified = evidence.filter(item => item.supports === 'direct');
  const verdict = verified.length && (!totalAtoms || matchedAtoms.size >= totalAtoms) ? '已证实' : evidence.length ? '部分证实' : '未证实';
  const gaps = [];
  if (!docs.some(doc => doc.access === 'full_text')) gaps.push('未实际读取任何网页或 PDF 全文；摘要和搜索片段不能直接视为已核实证据。');
  if (!evidence.length) gaps.push('未在已读取内容中匹配到问题中的具体数值或引语。');
  if (docs.some(doc => doc.kind === 'pdf' && doc.access === 'failed')) gaps.push(config.extraction.jina.enabled ? '部分 PDF 未能通过直接读取或 Jina Reader 提取，请打开原文链接人工核对。' : '当前 Function 版本不解析 PDF；启用 Jina Reader 回退后可尝试提取 PDF 全文。');
  gaps.push('「未证实」仅表示本次未取得直接证据，不代表说法必然错误。');
  const access = accessSummary(docs);
  const conclusion = verified.length
    ? `已在原始来源中核实 ${verified.length} 处具体内容，原文片段见证据列表。`
    : evidence.length ? '仅找到摘要或间接来源中的相关内容，尚未取得足够的原始全文直接证据。'
      : '未找到能直接支持该说法的原始内容。本次已保留检索过程，请结合候选链接和访问缺口继续核查。';
  const report = {
    question,
    route: { type: route.type, language: route.lang, bilingual_search: false, agencies: [], scope: input.scope || 'all', date_from: dateFrom },
    conclusion, verdict,
    verdict_notes: [verdict === '已证实' ? '具体内容已与原始网页或 PDF 全文匹配。' : '未取得完整的原始全文直接证据。'],
    evidence: evidence.slice(0, 10),
    access,
    gaps,
    merged_sources: docs.filter(doc => doc.access !== 'failed').map(doc => ({ title: doc.title, issuer: doc.issuer, canonicalUrl: doc.finalUrl, versions: [{ url: doc.finalUrl, access: doc.access, kind: doc.kind, date: doc.date }] })),
    search_log: log,
    elapsed_ms: Date.now() - started,
  };
  report.text = `${conclusion}\n\n判定：${verdict}\n${report.evidence.map((item, index) => `[${index + 1}] ${item.title} ${item.url}\n${item.quote}`).join('\n')}`;
  onEvent?.({ type: 'phase', phase: 'verdict', verdict, evidence: evidence.length });
  return report;
}
