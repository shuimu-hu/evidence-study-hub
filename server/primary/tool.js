import { classify, buildWebQueries, scoreCandidate, extractLeads, extractTitleHints, expandTokens, extractEnglishTerms } from './router.js';
import { academicCandidates, crossrefCheck, searchArxiv, searchPubmed, normalizeDoi, titleOverlap } from './sources/academic.js';
import { webSearch, rankWebResults } from './sources/websearch.js';
import { fetchDocument } from './sources/fetch.js';
import { extractAtoms, matchAtoms, decideVerdict, detectMismatch, numbersMatch, parseNumbers } from './verify.js';
import { buildEvidence, mergeSources, buildConclusion, buildGaps, accessSummary, renderText } from './report.js';
import { mapLimit, hostOf, normText } from './util.js';
import { hasEnabledSearchProvider, SearchError } from '../../functions/shared/search.js';
import { buildNumericComparison, comparableMetricGaps, hostnameMatchesDomain, officialPublisherForUrl, normalizeDateRange, officialDateStatus, detectComparableMetricConflict, quoteRequirementGaps } from '../../functions/shared/http.js';
import { resolveSearchConfig } from '../search-service.js';
import { extractQuoteValues, directNumericConclusion, finalizeQuoteValues, resolveNumericDateRange } from '../../functions/shared/numeric.js';

export const TOOL_NAME = 'search_primary_sources';
export const TOOL_DESCRIPTION = '根据用户目标检索公开论文、政府统计、法规、行业报告、新闻出处、技术文档与网页，实际打开原文并提取相关段落、表格或条款，返回判定、带位置与链接的证据以及访问范围与缺口；支持事实核查、最新动态、比较、推荐和开放问题。';

const SEARCH_BUDGET_MS = 28000;
async function bounded(promise, timeout, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timeout: ${label}`)), timeout); }),
    ]);
  } finally { clearTimeout(timer); }
}

export function analyzeDocuments({ question, route, atoms, docs, crossrefInfo = {}, log = [] }) {
  for (const doc of docs) {
    const date = officialDateStatus(doc, route.dateRange || {});
    doc.officialDateStatus = date.status;
    if (date.date) doc.date = date.date;
  }
  const titleHints = extractTitleHints(question);
  let pool = docs;
  if (route.type === 'paper' && titleHints.length) {
    const norm = (t) => normText(t || '').toLowerCase();
    const hints = titleHints.map(norm);
    const filtered = docs.filter(d => !d.title || hints.some(h => norm(d.title).includes(h) || h.includes(norm(d.title))));
    if (filtered.length) pool = filtered;
  }
  const matches = matchAtoms(atoms, pool, route);
  const evidence = buildEvidence(matches, atoms);
  const numericFindings = route.directNumeric || quoteRequirementGaps(question).length
    ? finalizeQuoteValues(pool.flatMap(doc => doc.access === 'full_text' ? extractQuoteValues(doc, question, { ...route.dateRange }) : []))
    : [];
  if (numericFindings.length) {
    for (const item of numericFindings) evidence.push({
      claim: `直接查数值：${item.raw}（${item.timing}）`, title: item.title, author_or_issuer: item.issuer || hostOf(item.url),
      url: item.url, locator: item.locator, quote: item.quote, date: item.publishedDate || null,
      date_status: 'in_range', source_kind: pool.find(doc => doc.finalUrl === item.url)?.sourceKind || 'primary',
      access: 'full_text', supports: item.sourceKind === 'primary' ? 'direct' : 'partial', matched: item.raw,
    });
  }
  let { verdict, notes } = decideVerdict(matches, pool, route, atoms);
  if (numericFindings.length) {
    verdict = numericFindings.some(item => item.sourceKind === 'primary') ? '已证实' : '部分证实';
    notes = [numericFindings.some(item => item.sourceKind === 'primary')
      ? '数值直接读自已打开的一手来源正文，未预设用户输入值；不同报价口径分别列示。'
      : '数值读自已打开的二手来源报道，尚未取得对应市场、品种和口径的一手来源确认。'];
  }
  const verifiedInPrimary = matches.some(m => m.verified && m.found.some(f => f.doc.sourceKind === 'primary'));
  const mismatch = verifiedInPrimary ? null : detectMismatch(matches, pool, atoms);
  if (mismatch) {
    verdict = '未证实';
    notes.push(`原始来源给出的数值（${mismatch.actual}）与说法（${atoms.numbers[0]?.raw}）不符。`);
  }
  let conflict = matches.some(match => match.openQuestion) ? detectComparableMetricConflict(docs, question) : null;
  if (conflict) {
    verdict = '来源冲突';
    notes.push(`两个原始来源对同一指标、测试对象和统计口径给出不同数值：${conflict.a.raw} 与 ${conflict.b.raw}。`);
  }
  if (mismatch && !evidence.some(item => item.url === mismatch.doc.finalUrl && item.locator === mismatch.window.locator)) {
    evidence.push({
      claim: `数值 ${atoms.numbers[0].raw} 与原始报价对照`,
      title: mismatch.doc.title || hostOf(mismatch.doc.finalUrl),
      author_or_issuer: mismatch.doc.authors?.length ? mismatch.doc.authors.join(', ') : (mismatch.doc.issuer || hostOf(mismatch.doc.finalUrl)),
      url: mismatch.doc.finalUrl, locator: mismatch.window.locator, quote: normText(mismatch.window.text).slice(0, 420),
      date: mismatch.doc.date || null, date_status: mismatch.doc.officialDateStatus || null,
      version: mismatch.doc.version || null, doi: mismatch.doc.doi || null, source_kind: mismatch.doc.sourceKind,
      access: mismatch.doc.access, supports: 'direct', matched: atoms.numbers[0].raw,
      cited_by: Number.isFinite(mismatch.doc.citedBy) ? mismatch.doc.citedBy : null,
      venue: mismatch.doc.venue || null, is_oa: !!mismatch.doc.isOa,
      pdf_url: /^https?:\/\//i.test(String(mismatch.doc.pdfUrl || '')) ? mismatch.doc.pdfUrl : null,
      retracted: !!mismatch.doc.retracted,
    });
  }
  let comparison = null;
  if (atoms.numbers.length) {
    const claimed = atoms.numbers[0];
    const matched = matches.find(match => match.key.kind === 'number' && match.verified)?.found[0];
    const actual = matched && parseNumbers(matched.window.text).find(number => numbersMatch(claimed, number));
    comparison = mismatch?.comparison || buildNumericComparison(question, claimed, actual || null, matched ? {
      text: matched.window.text, date: matched.doc.date, title: matched.doc.title,
      url: matched.doc.finalUrl, locator: matched.window.locator, quote: matched.window.text,
    } : {});
  }
  if (comparison?.status === 'ambiguous' && numericFindings.length) {
    verdict = '未证实';
    conflict = null;
    notes = ['输入缺少品种、单位、市场或报价口径，无法严格对照；以下数值仅作为本次读到的真实参考报价，不代表输入数值已证实。'];
  }
  let conclusion = mismatch
    ? buildConclusion(verdict, matches, evidence, route, atoms, mismatch, comparison)
    : comparison?.status === 'ambiguous' && numericFindings.length
    ? `无法严格对照，判定未证实：输入缺少品种、单位、市场或报价口径。本次读到的参考报价为 ${numericFindings.slice(0, 4).map(item => `${item.raw}（${item.product}，${item.market}，${item.metric}，${item.timing}）`).join('；')}；原文链接见参考报价卡。`
    : directNumericConclusion(numericFindings, question) || buildConclusion(verdict, matches, evidence, route, atoms, mismatch, comparison);
  if (route.directNumeric && !numericFindings.length && docs.some(doc => doc.access === 'full_text')) {
    conclusion = '已读取相关原文，但没有找到带可靠单位、主题和可核对日期的报价；本次不能给出已核实数值。请补充市场、品种或原始来源。';
  }
  const gaps = buildGaps(docs, matches, verdict, crossrefInfo);
  if (route.directNumeric && !numericFindings.length && docs.some(doc => doc.access === 'full_text')) gaps.unshift('已读原文但未提取到符合口径的数值（可能缺少单位、报价日期，或正文只有行情叙述）。');
  gaps.push(...comparableMetricGaps(docs, question, conflict));
  if (comparison && verdict === '未证实') gaps.push(...comparison.gaps);
  const publisherCoverage = (route.officialPublishers || []).map(publisher => ({
    publisher,
    covered: evidence.some(item => item.supports === 'direct' && officialPublisherForUrl(item.url, [publisher])),
  }));
  for (const publisher of route.officialPublishers || []) {
    const readOfficialBody = publisherCoverage.find(item => item.publisher.key === publisher.key)?.covered;
    if (!readOfficialBody) {
      const failure = log.find(entry => entry.error && String(entry.query || '').includes(`site:${publisher.domain}`));
      gaps.push(failure
        ? `${publisher.name} 官网（${publisher.domain}）检索失败：${failure.error}；本次判定不包含该发布方。`
        : `未读取到 ${publisher.name} 官网（${publisher.domain}）的正文原文；不能以搜索片段或二手转载替代。`);
    }
  }
  if (!docs.some(doc => ['full_text', 'abstract_only', 'toc_only'].includes(doc.access))) {
    const fetchAttempts = log.some(l => l.step === 'fetch' || l.step === 'fetch-round2');
    const ranked = log.filter(l => l.step === 'rank');
    const upstreamHits = log.some(l => (l.step === 'search' && l.hits > 0) || l.source === 'cache' && l.hits > 0);
    const kept = ranked.reduce((sum, entry) => sum + (entry.kept || 0), 0);
    const reason = fetchAttempts
      ? '已按相关性保留候选，但候选原文全部读取失败；未实际读到任何页面。'
      : !upstreamHits
        ? '搜索提供商没有返回结果，或上游请求失败（详见 search_log）；未进入内部筛选。'
        : kept
          ? '内部筛选保留了候选，但未进入原文读取（详见选源与抓取日志）。'
          : `上游返回 ${upstreamHits ? '候选' : '0 条'}，相关性过滤后保留 0 条；候选标题/摘要未命中查询主题。`;
    gaps.unshift(`${reason}「未证实」仅表示本次未能核实，不代表说法必然错误。`);
    conclusion = `未能核实：${reason}`;
    notes.push('本次失败阶段已按检索、筛选、抓取分别记录，请展开检索日志核对。');
  }
  return { verdict, notes, evidence, conclusion, gaps, matches, mismatch, conflict, comparison, publisherCoverage, numericFindings };
}

async function fetchPaper(c, route, log, extraction, deadline) {
  const meta = {
    title: c.title, authors: c.authors, date: c.date, doi: c.doi,
    version: c.version || (c.arxiv ? `arXiv ${c.arxiv.arxivId}` : null),
    sourceKind: 'primary', issuer: c.venue || null,
    citedBy: Number.isFinite(c.citedBy) ? c.citedBy : null,
    venue: c.venue || null,
    isOa: !!c.isOa,
    pdfUrl: c.pdfUrl || null,
    retracted: !!c.retracted,
  };
  const tried = [];
  if (c.pdfUrl) tried.push(c.pdfUrl);
  if (c.oaUrl && c.oaUrl !== c.pdfUrl) tried.push(c.oaUrl);
  if (c.landingUrl && !tried.includes(c.landingUrl)) tried.push(c.landingUrl);
  let best = null;
  for (const url of tried.slice(0, 2)) {
    const doc = await fetchDocument(url, { route, meta, extraction, deadline });
    log.push({ step: 'fetch', url, access: doc.access, kind: doc.kind, error: doc.error });
    if (doc.access === 'full_text') return [doc];
    if (!best || doc.access === 'abstract_only') best = doc;
    if (doc.access === 'abstract_only' && !c.arxiv) break;
  }
  const out = best ? [best] : [];
  if ((!best || best.access !== 'full_text') && c.title && deadline - Date.now() > 250) {
    try {
      const preprints = await bounded(searchArxiv(c.title, { maxResults: 3 }), Math.min(3000, Math.max(1, deadline - Date.now())), 'arXiv fallback');
      const ct = normText(c.title).toLowerCase();
      const hit = preprints.find(p => {
        const pt = normText(p.title).toLowerCase();
        return pt === ct || (pt.length >= 15 && (pt.includes(ct) || ct.includes(pt)));
      });
      if (hit?.pdfUrl) {
        log.push({ step: 'oa-fallback', source: 'arXiv', query: c.title, url: hit.pdfUrl });
        const doc = await fetchDocument(hit.pdfUrl, {
          route, extraction, deadline, meta: { ...meta, version: `arXiv ${hit.arxivId}（预印本）`, date: hit.date, doi: hit.doi },
        });
        log.push({ step: 'fetch', url: hit.pdfUrl, access: doc.access, kind: doc.kind, error: doc.error });
        if (doc.access !== 'failed') out.push(doc);
      }
    } catch (e) {
      log.push({ step: 'oa-fallback', source: 'arXiv', error: String(e.message || e) });
    }
  }
  return out;
}

export async function searchPrimarySources(input = {}, { onEvent, searchConfig, tavilyKey } = {}) {
  const question = String(input.question || '').trim();
  if (!question) throw new Error('question 不能为空');
  const config = resolveSearchConfig(searchConfig, tavilyKey);
  const maxSources = Math.min(Math.max(Number(input.max_sources) || 6, 2), 10);
  const route = classify(question);
  if (input.language === 'zh' || input.language === 'en') route.lang = input.language;
  const scope = ['paper', 'statistics', 'pubmed', 'tech'].includes(input.scope) ? input.scope : 'all';
  const { dateFrom, dateTo } = normalizeDateRange(input);
  const numericDate = route.directNumeric || quoteRequirementGaps(question).length ? resolveNumericDateRange(input, question, dateFrom, dateTo) : null;
  route.dateRange = numericDate?.range || { dateFrom, dateTo };
  route.numericDatePolicy = numericDate?.policy || null;
  route.dateConstraintSource = input.date_constraint_source === 'derived' ? 'derived' : 'explicit';
  if (scope !== 'all') {
    route.type = scope === 'statistics' ? 'statistics' : scope === 'tech' ? 'tech' : 'paper';
    route.pubmed = scope === 'pubmed';
    route.bilingual = route.lang === 'zh' && (route.type === 'paper' || route.type === 'tech');
    if (scope !== 'tech') route.officialPublishers = [];
  }
  const atoms = extractAtoms(question);
  const freeRoute = config.freeSources && (['paper', 'statistics'].includes(route.type) || route.pubmed || route.type === 'news' && /说过|声称|宣称|名言|出处|quote|said/i.test(question));
  if (!freeRoute && !hasEnabledSearchProvider(config)) {
    throw new SearchError('search_not_configured', '普通网页检索尚未配置。请打开「模型与工作台设置 → 搜索服务」，启用并填写至少一个搜索提供商；论文、PubMed、官方统计与引语考证仍可使用免密钥通道。', 428);
  }
  const log = [];
  const emit = (ev) => { if (onEvent) onEvent(ev); };
  if (onEvent) {
    const push = log.push.bind(log);
    log.push = (...entries) => { for (const e of entries) emit({ type: 'step', ...e }); return push(...entries); };
  }
  const crossrefInfo = {};
  const started = Date.now();
  const deadline = started + SEARCH_BUDGET_MS;
  const remaining = () => Math.max(0, deadline - Date.now());
  const canSearch = () => remaining() >= 250;
  emit({ type: 'phase', phase: 'route', route: { type: route.type, language: route.lang, bilingual: route.bilingual, agencies: route.agencies.map(a => a.name), pubmed: route.pubmed, doc_sites: (route.docSites || []).map(d => d.name), official_publishers: route.officialPublishers.map(p => p.name), scope, date_from: dateFrom, date_to: dateTo, time_budget_ms: SEARCH_BUDGET_MS } });

  let candidates = [];
  if (config.freeSources && (route.type === 'paper' || (route.type === 'general' && /[A-Za-z]{4,}/.test(question) && /论文|paper|研究|模型|实验/i.test(question))) && canSearch()) {
    try {
      candidates = await bounded(academicCandidates(question, route, { dateFrom, dateTo, log }), Math.min(8000, remaining()), 'academic search');
    } catch (e) {
      log.push({ step: 'academic', error: String(e.message || e) });
    }
  }

  // PubMed 免费通道：生物医学 / 临床 / 药物问题自动召回（≤8s，失败静默降级）
  if (config.freeSources && route.pubmed && canSearch()) {
    const pmQuery = (extractEnglishTerms(question).slice(0, 4).join(' ') || question).slice(0, 200);
    try {
      const works = await bounded(searchPubmed(pmQuery, { retmax: 5 }), Math.min(8000, remaining()), 'PubMed search');
      log.push({ step: 'academic', source: 'PubMed', query: pmQuery, hits: works.length });
      for (const w of works.slice(0, 4)) {
        w.url = w.landingUrl;
        w.sourceKind = 'primary';
        w.kind = 'paper';
        w.relevance = 2 + titleOverlap(w.title, question) * 3;
        candidates.push(w);
      }
    } catch (e) {
      log.push({ step: 'academic', source: 'PubMed', query: pmQuery, error: String(e.message || e) });
    }
  }

  if (dateFrom || dateTo) candidates = candidates.filter(candidate => {
    if (candidate.kind !== 'paper') return true;
    const date = String(candidate.date || '').slice(0, 10);
    return !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || (!dateFrom || date >= dateFrom) && (!dateTo || date <= dateTo);
  });

  const webQueries = buildWebQueries(route, question);
  const rankingQuestion = question.replace(/(?:是否为|是不是|等于|是)(?=\s*\d)/g, '').replace(/[\s吗么？?]+$/g, '').trim();
  let webCands = [];
  let webSearchSucceeded = false;
  let firstWebError = null;
  for (const q of webQueries) {
    if (!canSearch()) { log.push({ step: 'search', query: q, skipped: 'time_budget_exhausted' }); break; }
    try {
      const results = await bounded(webSearch(q, { limit: 8, log, searchConfig: config, route, question }), Math.min(6000, remaining()), 'web search');
      webSearchSucceeded = true;
      webCands.push(...rankWebResults(results, route, rankingQuestion, log));
    } catch (e) {
      firstWebError ||= e;
      if (!route.officialPublishers.length && e instanceof SearchError) throw e;
      log.push({ step: 'search', query: q, error: String(e.message || e) });
    }
  }
  if (route.officialPublishers.length && !webSearchSucceeded && firstWebError && !candidates.length) throw firstWebError;
  if (route.type === 'news' && atoms.phrases.length) {
    const en = [...new Set([...extractEnglishTerms(question), ...expandTokens(question)])].filter(t => /^[a-z]/i.test(t));
    if (en.length >= 2) {
      const q = en.slice(0, 6).join(' ');
      webCands.push({
        title: `Quote Investigator: ${q}`,
        url: `https://quoteinvestigator.com/?s=${encodeURIComponent(q)}`,
        snippet: '',
        issuerHint: 'Quote Investigator',
        sourceKind: 'secondary',
        kind: 'web',
        relevance: 2.0,
      });
      log.push({ step: 'direct', source: 'quoteinvestigator', query: q });
    }
  }
  const seenUrl = new Set(candidates.map(c => c.url));
  let finalDiscarded = 0;
  const uniqueWebCands = [...new Map(webCands.filter(c => c.url).map(c => [c.url.replace(/[#?].*$/, '').replace(/\/$/, ''), c])).values()];
  for (const c of uniqueWebCands) {
    if (!c.url || seenUrl.has(c.url)) continue;
    if (c.sourceKind !== 'primary' && (c.relevance || 0) < 1.0) { finalDiscarded++; continue; }
    seenUrl.add(c.url);
    candidates.push(c);
  }
  log.push({ step: 'admission', ranked: uniqueWebCands.length, admitted: uniqueWebCands.length - finalDiscarded, discarded: finalDiscarded, note: '搜索标题和摘要只用于准入线索，证据必须来自实际读取的正文' });
  candidates.forEach(c => scoreCandidate(c, route));
  candidates.sort((a, b) => (b.score ?? b.relevance ?? 0) - (a.score ?? a.relevance ?? 0));

  const selected = [];
  for (const publisher of route.officialPublishers) {
    const officialCand = candidates.find(c => c.officialPublisher === publisher.key);
    if (officialCand && !selected.includes(officialCand)) selected.push(officialCand);
  }
  const agencyCand = candidates.find(c => route.agencies.some(a => a.sites.some(s => hostnameMatchesDomain(c.url, s))));
  if (agencyCand && !selected.includes(agencyCand)) selected.push(agencyCand);
  for (const c of candidates) {
    if (selected.length >= maxSources) break;
    if (selected.includes(c)) continue;
    if (selected.some(s => hostOf(s.url || '') === hostOf(c.url || '') && (s.title || '') === (c.title || ''))) continue;
    selected.push(c);
  }
  if (selected.length > maxSources) selected.length = maxSources;
  emit({ type: 'phase', phase: 'selected', sources: selected.map(c => ({ title: c.title || null, url: c.url })) });

  let docs = [];
  const paperCands = selected.filter(c => c.kind === 'paper');
  const webCandsSel = selected.filter(c => c.kind !== 'paper');
  const paperDocs = await mapLimit(paperCands.slice(0, 3), 1, c => fetchPaper(c, route, log, config.extraction, deadline));
  for (const r of paperDocs) if (Array.isArray(r)) docs.push(...r);
  const webDocs = await mapLimit(webCandsSel.slice(0, maxSources), 2, async c => {
    const doc = await fetchDocument(c.url, {
      route, extraction: config.extraction, deadline, meta: { title: c.title, sourceKind: c.sourceKind, issuer: c.issuerHint || null, providerDate: c.date || null, officialPublisher: c.officialPublisher },
    });
    log.push({ step: 'fetch', url: c.url, access: doc.access, kind: doc.kind, error: doc.error });
    return doc;
  });
  for (const r of webDocs) if (r && !r.__error) docs.push(r);

  const dois = [...new Set(docs.map(d => normalizeDoi(d.doi)).filter(Boolean))].slice(0, 3);
  await mapLimit(dois, 2, async doi => {
    if (!canSearch()) { log.push({ step: 'crossref', doi, skipped: 'time_budget_exhausted' }); return; }
    const info = await bounded(crossrefCheck(doi), Math.min(2500, remaining()), 'Crossref check');
    crossrefInfo[doi] = info;
    if (info.retracted) {
      for (const d of docs) if (normalizeDoi(d.doi) === doi) d.retracted = true;
    }
    log.push({ step: 'crossref', doi, found: info.found, updates: info.updates?.length || 0 });
  });

  let analysis = analyzeDocuments({ question, route, atoms, docs, crossrefInfo, log });
  emit({ type: 'phase', phase: 'verdict', verdict: analysis.verdict, evidence: analysis.evidence.length });

  const needRound2 = analysis.verdict === '未证实'
    || !docs.some(d => d.sourceKind === 'primary' && d.access === 'full_text');
  if (needRound2 && remaining() > 5000) {
    emit({ type: 'phase', phase: 'round2' });
    const leads = extractLeads(docs, route, question);
    if (!leads.length) log.push({ step: 'round2', skipped: 'no new leads' });
    const queries2 = leads.length ? buildWebQueries(route, question, { round: 2, leads }) : [];
    const fetchedUrls = new Set(docs.map(d => d.finalUrl));
    let added = 0;
    for (const q of queries2) {
      if (added >= 3 || !canSearch()) break;
      try {
        const results = await bounded(webSearch(q, { limit: 6, log, searchConfig: config, route, question }), Math.min(4000, remaining()), 'round2 search');
        const ranked = rankWebResults(results, route, rankingQuestion, log).filter(c => !fetchedUrls.has(c.url));
        for (const c of ranked.slice(0, 2)) {
          if (added >= 3) break;
          const doc = await fetchDocument(c.url, { route, deadline, extraction: config.extraction, meta: { title: c.title, sourceKind: c.sourceKind, providerDate: c.date || null, officialPublisher: c.officialPublisher } });
          log.push({ step: 'fetch-round2', url: c.url, access: doc.access, error: doc.error });
          fetchedUrls.add(doc.finalUrl);
          if (doc.access !== 'failed') { docs.push(doc); added++; }
        }
      } catch (e) {
        log.push({ step: 'search-round2', query: q, error: String(e.message || e) });
      }
    }
    if (added) {
      analysis = analyzeDocuments({ question, route, atoms, docs, crossrefInfo, log });
      emit({ type: 'phase', phase: 'verdict', verdict: analysis.verdict, evidence: analysis.evidence.length, round: 2 });
    }
  }

  const report = {
    question,
    route: { type: route.type, language: route.lang, bilingual_search: route.bilingual, agencies: route.agencies.map(a => a.name), official_publishers: route.officialPublishers.map(p => p.name), scope, date_from: dateFrom, date_to: dateTo, date_constraint_source: route.dateConstraintSource },
    conclusion: analysis.conclusion,
    verdict: analysis.verdict,
    verdict_notes: analysis.notes,
    evidence: analysis.evidence,
    comparison: analysis.comparison,
    numeric_findings: analysis.numericFindings,
    numeric_date_policy: route.numericDatePolicy || null,
    publisher_coverage: analysis.publisherCoverage,
    conflict: analysis.conflict ? {
      metric: analysis.conflict.a.metric,
      benchmark: analysis.conflict.a.benchmark,
      statistic: analysis.conflict.a.statistic,
      conditions: analysis.conflict.a.conditions,
      sources: [analysis.conflict.a, analysis.conflict.b],
    } : null,
    access: accessSummary(docs),
    gaps: analysis.gaps,
    merged_sources: mergeSources(docs, crossrefInfo),
    search_log: log,
    elapsed_ms: Date.now() - started,
  };
  report.text = renderText(report);
  return report;
}