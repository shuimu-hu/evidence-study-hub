import { SearchError, hasEnabledSearchProvider, normalizeSearchConfig, searchWithProviders } from './search.js';
import { searchAcademic } from './academic.js';
import { buildNumericComparison, comparableMetricGaps, detectComparableMetricConflict, extractHtmlText, extractPublishedDate, fetchPublicText, namedOfficialPublishers, normalizeDateRange, numbersEquivalent, officialDateStatus, officialPublisherForUrl, officialQuerySubject, officialQueryTopic, parseNumericValues, quoteRequirementGaps, robotsAllows, topicEvidenceMatch, validatePublicUrl } from './http.js';
import { fetchJinaText } from './jina.js';
import { queryTokens, queryTopic, isShortTopicQuery } from './query.js';
import { isDirectNumericRequest, extractQuoteValues, directNumericConclusion, finalizeQuoteValues, resolveNumericDateRange } from './numeric.js';

let segmenter = null;
try { segmenter = new Intl.Segmenter('zh', { granularity: 'word' }); } catch { /* bigram fallback */ }

function classify(question, input = {}) {
  const scoped = ['paper', 'statistics', 'pubmed', 'tech'].includes(input.scope);
  const namedPublishers = namedOfficialPublishers(question);
  const strongRegulation = /法规|条例|办法|法律|政策|文件号|国发|令|修订|施行|regulation|statute|act of|compliance/i.test(question)
    || (!namedPublishers.length && /条款|规定/.test(question));
  const officialPublishers = (!scoped || input.scope === 'tech') && !strongRegulation ? namedPublishers : [];
  const type = scoped
    ? (input.scope === 'pubmed' ? 'pubmed' : input.scope)
    : strongRegulation ? 'regulation'
      : officialPublishers.length ? 'tech'
        : /论文|paper|研究|模型|实验|journal|doi/i.test(question) ? 'paper'
          : /统计|公报|生产总值|GDP|增长|产量|收入|支出/i.test(question) ? 'statistics'
            : /临床|药物|医学|生物|PubMed|therapy|clinical/i.test(question) ? 'pubmed'
              : /文档|documentation|API|版本|框架|library/i.test(question) ? 'tech'
                : /说过|声称|宣称|名言|出处|quote|said/i.test(question) ? 'news' : 'general';
  return {
    type, officialPublishers,
    lang: input.language === 'zh' || input.language === 'en' ? input.language : (question.match(/[\u4e00-\u9fff]/g) || []).length > question.replace(/[\u4e00-\u9fff]/g, '').length * 0.3 ? 'zh' : 'en',
    quote: /["“”「」『』][^"“”」」『』]{4,100}["“”」」』』]/.test(question) && /说过|声称|宣称|名言|出处|quote|said/i.test(question),
    topic: queryTopic(question), directNumeric: isDirectNumericRequest(question),
  };
}

function providerQueries(question, route) {
  if (!route.officialPublishers.length) return [question];
  const subject = officialQuerySubject(question, route.lang);
  return route.officialPublishers.map(publisher => `${publisher.name} ${subject} site:${publisher.domain}`);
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
  return /(?:^|\.)(?:gov\.cn|gov|edu|ac\.uk|org|sge\.com\.cn|nvidia\.com|nature\.com|science\.org|sciencedirect\.com|elsevier\.com|arxiv\.org|nih\.gov|who\.int|un\.org|europa\.eu|github\.com|w3\.org|ietf\.org|python\.org|nodejs\.org|mozilla\.org)$/i.test(host);
}

function atomsFor(question) {
  const phrases = [...question.matchAll(/["“”「」『』]([^"“”」」『』]{4,100})["“”」」』』]/g)].map(match => match[1].trim());
  const numbers = parseNumericValues(question).filter(number => {
    if (number.value >= 1900 && number.value <= 2100 && !number.unit) return false;
    return !/^\d{1,2}\s*月$/.test(number.raw);
  }).map(number => ({ ...number, isPercent: number.unit === '%' || number.unit === '个百分点' }));
  return { phrases, numbers };
}

function detectClaimMismatch(docs, claimedNumbers, question, dateRange) {
  if (!claimedNumbers.length || quoteRequirementGaps(question).length) return null;
  const claimed = claimedNumbers[0];
  const tokens = String(question).toLowerCase().match(/[a-z][a-z0-9.+_-]{2,}|[\u4e00-\u9fff]{2,}/g) || [];
  for (const doc of docs) {
    if (doc.sourceKind !== 'primary' || doc.access !== 'full_text'
      || doc.officialDateStatus === 'outside_range' || doc.officialDateStatus === 'unknown') continue;
    for (const window of doc.windows || []) {
      if (!topicEvidenceMatch(window.text, question)
        || (tokens.length && !tokens.some(token => window.text.toLowerCase().includes(token)))) continue;
      const numbers = parseNumericValues(window.text).filter(number => {
        if (number.isPercent !== claimed.isPercent) return false;
        if (number.value >= 1900 && number.value <= 2100 && !number.unit) return false;
        const around = window.text.slice(Math.max(0, number.index - 1), number.index + number.raw.length + 1);
        return !/^\d{1,2}\s*月$/.test(number.raw) && !/[-/]\d{1,2}[-/]/.test(around);
      });
      const near = numbers.filter(number => !numbersEquivalent(claimed, number)
        && Math.abs(Math.log10(number.value / claimed.value)) < 1.5);
      if (!near.length || numbers.some(number => numbersEquivalent(claimed, number))) continue;
      const comparison = buildNumericComparison(question, claimed, near[0], {
        doc, window, text: window.text, date: doc.date, title: doc.title, url: doc.finalUrl,
        locator: window.locator, quote: window.text.slice(0, 420),
      });
      if (comparison.status === 'mismatch') return { doc, window, actual: near[0].raw, comparison };
    }
  }
  return null;
}

function contextAround(text, needle) {
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  const start = Math.max(0, index < 0 ? 0 : index - 140);
  const end = Math.min(text.length, index < 0 ? 380 : index + needle.length + 240);
  return `${start ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
}

function documentWindows(html, text, extraction, isPdf = false) {
  if (extraction === 'jina') {
    return text.split(/\n+/).map(line => line.trim()).filter(line => line.length > 12)
      .map((line, index) => ({ text: line, kind: 'paragraph', locator: `Jina Reader 提取的${isPdf ? ' PDF' : '网页'}正文第 ${index + 1} 段` }));
  }
  const clean = String(html || '')
    .replace(/<(?:nav|footer|header|aside|form)\b[^>]*>[\s\S]*?<\/(?:nav|footer|header|aside|form)>/gi, ' ')
    .replace(/<(?:script|style|noscript|iframe)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript|iframe)>/gi, ' ');
  const blocks = [...clean.matchAll(/<(p|tr|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)];
  const windows = blocks.map((match, index) => ({
    text: extractHtmlText(match[2]),
    kind: match[1].toLowerCase() === 'tr' ? 'table_row' : 'paragraph',
    locator: `${match[1].toLowerCase() === 'tr' ? '表格' : '正文'}第 ${index + 1} 段`,
  })).filter(window => window.text.length > 12);
  if (windows.length) return windows;
  return extractHtmlText(clean).split(/\n+/).map(line => line.trim()).filter(line => line.length > 12)
    .map((line, index) => ({ text: line, kind: 'paragraph', locator: `正文第 ${index + 1} 段` }));
}

function evidenceItem(doc, window, claim, matched) {
  const publisher = officialPublisherForUrl(doc.finalUrl, doc.routePublishers || []);
  return {
    claim: supplementalClaim(claim, doc),
    title: doc.title || new URL(doc.finalUrl).hostname,
    author_or_issuer: doc.authors?.length ? doc.authors.join(', ') : doc.issuer || publisher?.name || new URL(doc.finalUrl).hostname,
    url: doc.finalUrl,
    locator: window.locator,
    quote: contextAround(window.text, matched),
    date: doc.date || null,
    date_status: doc.officialDateStatus || null,
    version: doc.arxivId ? `arXiv ${doc.arxivId}` : null,
    doi: doc.doi || null,
    source_kind: doc.sourceKind,
    access: doc.access,
    supports: evidenceSupports(doc),
    matched,
    cited_by: Number.isFinite(doc.citedBy) ? doc.citedBy : null,
    venue: doc.venue || null,
    is_oa: !!doc.isOa,
    pdf_url: /^https?:\/\//i.test(doc.pdfUrl || '') ? doc.pdfUrl : null,
    retracted: !!doc.retracted,
  };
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

function evidenceSupports(doc) {
  const supplemental = doc.officialDateStatus === 'outside_range' || doc.officialDateStatus === 'unknown';
  if (doc.sourceKind === 'primary' && doc.access === 'full_text' && !supplemental) return 'direct';
  return doc.sourceKind === 'primary' ? 'partial' : 'indirect';
}

function supplementalClaim(claim, doc) {
  if (doc.officialDateStatus === 'outside_range') return `${claim}（日期范围外补充线索）`;
  if (doc.officialDateStatus === 'unknown') return `${claim}（日期未知补充线索）`;
  return claim;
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
  const { dateFrom, dateTo } = normalizeDateRange(input);
  const numericDate = route.directNumeric || quoteRequirementGaps(question).length ? resolveNumericDateRange(input, question, dateFrom, dateTo) : null;
  route.dateRange = numericDate?.range || { dateFrom, dateTo };
  route.numericDatePolicy = numericDate?.policy || null;
  route.dateConstraintSource = input.date_constraint_source === 'derived' ? 'derived' : 'explicit';
  const maxSources = Math.min(Math.max(Number(input.max_sources) || 6, 2), 10);
  const started = Date.now();
  onEvent?.({ type: 'phase', phase: 'route', route: { ...route, official_publishers: route.officialPublishers.map(publisher => publisher.name), scope: input.scope || 'all', date_from: dateFrom, date_to: dateTo, agencies: [], doc_sites: [], bilingual: false } });

  let candidates = [];
  if (config.freeSources && ['paper', 'pubmed'].includes(route.type)) {
    const results = await searchAcademic(question, { route, dateFrom, dateTo, log });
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
    const queries = providerQueries(question, route);
    const queryLimit = queries.length > 1 ? Math.min(4, maxSources) : 8;
    let searched = false;
    let firstError = null;
    for (const query of queries) {
      try {
        const { results } = await searchWithProviders(query, config, { limit: queryLimit, log, validateUrl: validatePublicUrl });
        searched = true;
        candidates.push(...results.map(item => {
          const publisher = officialPublisherForUrl(item.url, route.officialPublishers);
          const dateStatus = publisher && (dateFrom || dateTo) ? officialDateStatus(item, route.dateRange).status : null;
          return {
            ...item, kind: 'web', officialPublisher: publisher?.key || null, dateStatus,
            sourceKind: publisher || officialHost(item.url) ? 'primary' : 'secondary',
            relevance: publisher ? 4 + (dateStatus === 'in_range' ? 2 : dateStatus === 'outside_range' ? -1 : 0) : 1,
          };
        }));
      } catch (error) {
        firstError ||= error;
        emit({ step: 'search', source: 'all', query, error: error.message, code: error.code });
      }
    }
    if (!searched && firstError && !candidates.length) throw firstError;
  }
  if (dateFrom || dateTo) candidates = candidates.filter(item => {
    if (item.kind !== 'paper') return true;
    const date = String(item.date || '').slice(0, 10);
    return !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || (!dateFrom || date >= dateFrom) && (!dateTo || date <= dateTo);
  });
  const qw = queryTokens(question, segmenter).map(token => token.toLowerCase());
  const seen = new Set();
  let discarded = 0;
  candidates = candidates.filter(item => {
    if (!item.url || seen.has(item.url)) return false;
    seen.add(item.url);
    const text = `${item.title || ''} ${item.snippet || ''}`.toLowerCase();
    item.theme = route.topic;
    const themeScore = qw.length ? qw.filter(token => text.includes(token)).length / qw.length * 4 : 0;
    item.relevance = item.officialPublisher || !isShortTopicQuery(question) ? item.relevance : themeScore;
    if (item.sourceKind !== 'primary' && item.relevance < 1) { discarded++; return false; }
    return true;
  }).sort((a, b) => b.relevance - a.relevance);
  emit({ step: 'admission', ranked: candidates.length + discarded, admitted: candidates.length, discarded });
  const prioritized = [];
  for (const publisher of route.officialPublishers) {
    const candidate = candidates.find(item => item.officialPublisher === publisher.key);
    if (candidate) prioritized.push(candidate);
  }
  candidates = [...prioritized, ...candidates.filter(item => !prioritized.includes(item))].slice(0, maxSources);
  onEvent?.({ type: 'phase', phase: 'selected', sources: candidates.map(item => ({ title: item.title, url: item.url })) });
  if (!candidates.length) {
    const upstream = log.some(entry => entry.step === 'search' && entry.hits > 0);
    throw new SearchError(upstream ? 'internal_no_candidates' : 'upstream_no_results', upstream
      ? '搜索上游返回了候选，但内部主题筛选未保留相关结果；请调整关键词或提供商。'
      : '搜索上游未返回候选或请求失败；请检查提供商额度与网络后重试。', 404);
  }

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
        const html = extraction === 'jina' ? '' : result.text;
        const text = extraction === 'jina' ? result.text : extractHtmlText(html);
        const windows = documentWindows(html, text, extraction, isPdf);
        const access = classifyExtractedText(text);
        const finalPublisher = officialPublisherForUrl(result.url, route.officialPublishers);
        const sourceKind = finalPublisher ? 'primary' : candidate.officialPublisher ? 'secondary' : candidate.sourceKind;
        const publishedDate = extractPublishedDate(html, text);
        const dateInfo = officialDateStatus({ date: publishedDate, finalUrl: result.url, text }, route.dateRange);
        docs.push({
          ...candidate, kind: isPdf ? 'pdf' : 'html', extraction, finalUrl: result.url, text, windows, access,
          routePublishers: route.officialPublishers, providerDate: candidate.date || null,
          officialPublisher: finalPublisher?.key || null, sourceKind, date: publishedDate, officialDateStatus: dateInfo.status,
          issuer: candidate.issuerHint || candidate.venue || candidate.provider, error: null,
        });
        emit({ step: 'fetch', url: result.url, access, kind: isPdf ? 'pdf' : 'html', extraction, error: null });
      } catch (error) {
        const abstract = candidate.kind === 'paper' && candidate.snippet;
        docs.push({ ...candidate, kind: isPdf ? 'pdf' : 'html', finalUrl: candidate.url, text: candidate.snippet || '', access: abstract ? 'abstract_only' : 'failed', error: error.message });
        emit({ step: 'fetch', url: candidate.url, access: abstract ? 'abstract_only' : 'failed', kind: isPdf ? 'pdf' : 'html', error: error.message });
      }
    }
  };
  await Promise.all([worker(), worker()]);

  const numericFindings = route.directNumeric || quoteRequirementGaps(question).length
    ? finalizeQuoteValues(docs.filter(doc => doc.access === 'full_text').flatMap(doc => extractQuoteValues(doc, question, { ...route.dateRange }))) : [];
  const atoms = atomsFor(question);
  const totalAtoms = atoms.numbers.length + atoms.phrases.length;
  const evidence = [];
  const matchedAtoms = new Set();
  const matchedDirectAtoms = new Set();
  const seenEvidence = new Set();
  for (const doc of docs) {
    if (doc.access === 'failed' || !doc.text) continue;
    const windows = doc.windows?.length ? doc.windows : doc.access === 'abstract_only'
      ? [{ text: doc.text, kind: 'abstract', locator: '检索接口返回的摘要' }] : [];
    for (const [kind, values] of [['number', atoms.numbers], ['phrase', atoms.phrases]]) {
      for (const value of values) {
        const raw = kind === 'number' ? value.raw : value;
        const window = windows.find(item => topicEvidenceMatch(item.text, question)
          && (kind === 'number'
            ? parseNumericValues(item.text).some(number => numbersEquivalent(number, value))
            : item.text.toLowerCase().includes(raw.toLowerCase())));
        if (!window) continue;
        matchedAtoms.add(`${kind}:${raw}`);
        const key = `${doc.finalUrl}|${kind}:${raw}|${window.locator}`;
        if (seenEvidence.has(key)) continue;
        seenEvidence.add(key);
        const item = evidenceItem(doc, window, kind === 'number' ? `数值 ${raw}` : `原文表述「${raw}」`, raw);
        evidence.push(item);
        if (item.supports === 'direct') matchedDirectAtoms.add(`${kind}:${raw}`);
      }
    }
    const publisher = officialPublisherForUrl(doc.finalUrl, route.officialPublishers);
    if (!totalAtoms && publisher && doc.access === 'full_text') {
      const window = windows.find(item => topicEvidenceMatch(item.text, question));
      if (window) {
        matchedAtoms.add('topic');
        const key = `${doc.finalUrl}|topic|${window.locator}`;
        if (!seenEvidence.has(key)) {
          seenEvidence.add(key);
          const item = evidenceItem(doc, window, '问题主题的官方原文', officialQueryTopic(question, route.lang));
          evidence.push(item);
          if (item.supports === 'direct') matchedDirectAtoms.add('topic');
        }
      }
    }
  }
  const mismatch = totalAtoms ? detectClaimMismatch(docs, atoms.numbers, question, route.dateRange) : null;
  if (mismatch) evidence.push(evidenceItem(mismatch.doc, mismatch.window, '与输入数值对照的原始报价', atoms.numbers[0].raw));
  const verified = evidence.filter(item => item.supports === 'direct');
  for (const item of numericFindings) evidence.push({
    claim: `直接查数值：${item.raw}（${item.timing}）`, title: item.title,
    author_or_issuer: item.issuer || new URL(item.url).hostname, url: item.url, locator: item.locator,
    quote: item.quote, date: item.publishedDate || null, date_status: 'in_range', source_kind: item.sourceKind,
    access: 'full_text', supports: item.sourceKind === 'primary' ? 'direct' : 'partial', matched: item.raw,
  });
  const publisherCoverage = route.officialPublishers.map(publisher => ({
    publisher,
    covered: verified.some(item => officialPublisherForUrl(item.url, [publisher])),
  }));
  const allPublishersCovered = !route.officialPublishers.length || publisherCoverage.every(item => item.covered);
  const conflict = totalAtoms ? null : detectComparableMetricConflict(docs, question);
  let comparison = mismatch?.comparison || null;
  if (!comparison && atoms.numbers.length) {
    const matched = verified.find(item => item.matched === atoms.numbers[0].raw);
    const actual = matched ? parseNumericValues(matched.quote).find(number => numbersEquivalent(number, atoms.numbers[0])) : null;
    comparison = buildNumericComparison(question, atoms.numbers[0], actual, {
      title: matched?.title, url: matched?.url, locator: matched?.locator, quote: matched?.quote, date: matched?.date,
    });
  }
  const ambiguousQuote = comparison?.status === 'ambiguous' && numericFindings.length > 0;
  let verdict = mismatch ? '未证实' : conflict ? '来源冲突'
    : ambiguousQuote ? '未证实'
    : numericFindings.length ? (numericFindings.some(item => item.sourceKind === 'primary') ? '已证实' : '部分证实')
    : verified.length && (!totalAtoms || matchedDirectAtoms.size >= totalAtoms) && allPublishersCovered ? '已证实'
      : evidence.length || verified.length ? '部分证实' : '未证实';
  const gaps = [];
  gaps.push(...comparableMetricGaps(docs, question, conflict));
  for (const publisher of route.officialPublishers) {
    const covered = publisherCoverage.find(item => item.publisher.key === publisher.key)?.covered;
    const failure = log.find(entry => entry.error && String(entry.query || '').includes(`site:${publisher.domain}`));
    if (!covered) gaps.push(failure
      ? `${publisher.name} 官网（${publisher.domain}）检索失败：${failure.error}；本次判定不包含该发布方。`
      : `未读取到 ${publisher.name} 官网（${publisher.domain}）在请求时间范围内与问题主题相关的正文原文；不能以域名、导航或搜索片段替代。`);
  }
  if (docs.some(doc => doc.access === 'failed')) gaps.push('候选原文读取失败；未将搜索标题或摘要当作已核实内容。');
  if (!docs.some(doc => doc.access === 'full_text')) gaps.push('未实际读取任何网页或 PDF 全文；摘要和搜索片段不能直接视为已核实证据。');
  if (!evidence.length) gaps.push('未在已读取的正文窗口中找到与问题主题直接相关的数值或引语。');
  if (route.directNumeric && !numericFindings.length && docs.some(doc => doc.access === 'full_text')) {
    gaps.push('已读原文但未提取到符合口径的数值（可能缺少单位、报价日期，或正文只有行情叙述）。');
  }
  if (docs.some(doc => doc.kind === 'pdf' && doc.access === 'failed')) gaps.push(config.extraction.jina.enabled ? '部分 PDF 未能通过直接读取或 Jina Reader 提取，请打开原文链接人工核对。' : '当前 Function 版本不解析 PDF；启用 Jina Reader 回退后可尝试提取 PDF 全文。');
  gaps.push('「未证实」仅表示本次未取得直接证据，不代表说法必然错误。');
  if (comparison?.gaps?.length && verdict !== '已证实') gaps.push(...comparison.gaps);
  const access = accessSummary(docs);
  const publisherSummaries = route.officialPublishers.map(publisher => {
    const item = verified.find(entry => officialPublisherForUrl(entry.url, [publisher]));
    return item ? `${publisher.name}《${item.title}》：${item.quote.slice(0, 100)}` : null;
  }).filter(Boolean);
  let conclusion = ambiguousQuote
    ? `无法严格对照，判定未证实：输入缺少品种、单位、市场或报价口径。本次读到的参考报价为 ${numericFindings.slice(0, 4).map(item => `${item.raw}（${item.product}，${item.market}，${item.metric}，${item.timing}）`).join('；')}；原文链接见参考报价卡。`
    : mismatch
    ? `与原始报价不符：你输入的值 ${comparison.claimed.raw}；原文报价为 ${comparison.actual.raw}。品种、报价口径、交易日期与原文见结果卡。`
    : directNumericConclusion(numericFindings, question)
    || (route.directNumeric && docs.some(doc => doc.access === 'full_text')
      ? '已读取相关原文，但没有找到带可靠单位、主题和可核对日期的报价；本次不能给出已核实数值。请补充市场、品种或原始来源。'
      : conflict ? '不同原始来源对同一指标、测试对象和统计口径给出不一致的数值，无法给出单一结论。'
      : verified.length
        ? publisherSummaries.length && !totalAtoms
          ? `已在请求时间范围内读取 ${publisherSummaries.length} 家发布方的相关正文。${publisherSummaries.join('；')}。`
          : `已在原始来源中核实 ${verified.length} 处具体内容，原文片段见证据列表。`
        : evidence.length ? '仅找到摘要、日期范围外或与主题不直接相关的原始内容，尚未取得足够的原始全文直接证据。'
          : '未找到能直接支持该说法的原始内容。本次已保留检索过程，请结合候选链接和访问缺口继续核查。');
  const report = {
    question,
    route: { type: route.type, language: route.lang, bilingual_search: false, agencies: [], official_publishers: route.officialPublishers.map(publisher => publisher.name), scope: input.scope || 'all', date_from: dateFrom, date_to: dateTo, date_constraint_source: route.dateConstraintSource },
    conclusion, verdict,
    verdict_notes: [
      conflict ? '两篇公告的同一指标口径可对齐，但数值不一致。' : null,
      ambiguousQuote ? '输入缺少品种、单位、市场或报价口径，无法严格对照；参考报价不代表输入数值已证实。'
        : numericFindings.length
        ? (numericFindings.some(item => item.sourceKind === 'primary') ? '数值直接读自已打开的一手来源正文，未预设用户输入值。' : '数值读自已打开的二手来源报道，尚未取得对应市场、品种和口径的一手来源确认。')
        : verdict === '已证实' ? '具体内容已与原始网页或 PDF 全文匹配。' : '未取得完整的原始全文直接证据。',
      ...publisherCoverage.filter(item => !item.covered).map(item => `未取得 ${item.publisher.name} 官网在请求时间范围内的直接证据。`),
    ].filter(Boolean),
    evidence: evidence.slice(0, 10),
    comparison,
    numeric_findings: numericFindings,
    numeric_date_policy: route.numericDatePolicy || null,
    publisher_coverage: publisherCoverage,
    conflict: conflict ? {
      metric: conflict.a.metric, benchmark: conflict.a.benchmark, statistic: conflict.a.statistic,
      conditions: conflict.a.conditions, sources: [conflict.a, conflict.b],
    } : null,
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
