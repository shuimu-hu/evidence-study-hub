import { classify, buildWebQueries, scoreCandidate, extractLeads, extractTitleHints, expandTokens, extractEnglishTerms } from './router.js';
import { academicCandidates, crossrefCheck, searchArxiv, searchPubmed, normalizeDoi, titleOverlap } from './sources/academic.js';
import { webSearch, rankWebResults } from './sources/websearch.js';
import { fetchDocument } from './sources/fetch.js';
import { extractAtoms, matchAtoms, decideVerdict, detectMismatch, parseNumbers, numbersMatch } from './verify.js';
import { buildEvidence, mergeSources, buildConclusion, buildGaps, accessSummary, renderText } from './report.js';
import { mapLimit, hostOf, normText } from './util.js';
import { hasEnabledSearchProvider, SearchError } from '../../functions/shared/search.js';
import { resolveSearchConfig } from '../search-service.js';

export const TOOL_NAME = 'search_primary_sources';
export const TOOL_DESCRIPTION = '根据用户目标检索公开论文、政府统计、法规、行业报告、新闻出处、技术文档与网页，实际打开原文并提取相关段落、表格或条款，返回判定、带位置与链接的证据以及访问范围与缺口；支持事实核查、最新动态、比较、推荐和开放问题。';

export function analyzeDocuments({ question, route, atoms, docs, crossrefInfo = {}, log = [] }) {
  const titleHints = extractTitleHints(question);
  let pool = docs;
  if (route.type === 'paper' && titleHints.length) {
    const norm = (t) => normText(t || '').toLowerCase();
    const hints = titleHints.map(norm);
    const filtered = docs.filter(d => !d.title || hints.some(h => norm(d.title).includes(h) || h.includes(norm(d.title))));
    if (filtered.length) pool = filtered;
  }
  const matches = matchAtoms(atoms, pool);
  let { verdict, notes } = decideVerdict(matches, pool, route, atoms);
  const verifiedInPrimary = matches.some(m => m.verified && m.found.some(f => f.doc.sourceKind === 'primary'));
  const mismatch = verifiedInPrimary ? null : detectMismatch(matches, pool, atoms);
  if (mismatch) {
    verdict = '未证实';
    notes.push(`原始来源给出的数值（${mismatch.actual}）与说法（${atoms.numbers[0]?.raw}）不符。`);
  }
  const conflict = detectConflict(matches, atoms, titleHints);
  if (conflict) {
    verdict = '来源冲突';
    notes.push(`两个原始来源对同一主题给出不同数值：${conflict.a.value} 与 ${conflict.b.value}。`);
  }
  const evidence = buildEvidence(matches, atoms);
  let conclusion = buildConclusion(verdict, matches, evidence, route, atoms, mismatch);
  const gaps = buildGaps(docs, matches, verdict, crossrefInfo);
  if (!docs.length) {
    const anyHits = log.some(l => l.step === 'search' && l.hits > 0);
    const fetchAttempts = log.some(l => l.step === 'fetch');
    const reason = fetchAttempts
      ? '检索到候选链接但全部抓取失败，未实际读取任何页面。'
      : anyHits
        ? '搜索引擎返回的结果与问题无关（疑似降级/反爬页面），已全部丢弃，未实际读取任何页面。'
        : '本次搜索引擎不可用或未返回结果（错误详见 search_log），未实际读取任何页面。';
    gaps.unshift(`${reason}「未证实」仅表示本次未能核实，不代表说法必然错误。`);
    conclusion = `未能实际读取任何原始页面，无法核实该说法。${reason}`;
    notes.push('本次检索/抓取受阻，判定基于零证据，请在网络可用时重试。');
  }
  return { verdict, notes, evidence, conclusion, gaps, matches, mismatch, conflict };
}

function detectConflict(matches, atoms, titleHints = []) {
  const open = matches.find(m => m.openQuestion);
  if (!open) return null;
  const norm = (t) => normText(t || '').toLowerCase().replace(/[^a-z0-9一-鿿]+/g, ' ').trim();
  const hints = new Set(titleHints.map(norm));
  const metricTokens = atoms.tokens.filter(t => t.length >= 3);
  const perDoc = new Map();
  for (const f of open.found) {
    if (f.doc.sourceKind !== 'primary' || f.doc.access !== 'full_text') continue;
    if (perDoc.has(f.doc.finalUrl)) continue;
    if (hints.size && ![...hints].some(h => norm(f.doc.title).includes(h) || h.includes(norm(f.doc.title)))) continue;
    const text = f.window.text.toLowerCase();
    const shared = metricTokens.filter(t => text.includes(t.toLowerCase()));
    if (!shared.length) continue;
    const nums = parseNumbers(f.window.text).filter(n => {
      if (n.value < 1.5 || (n.value >= 1900 && n.value <= 2100 && !n.unit)) return false;
      return shared.some(t => {
        const idx = text.indexOf(t.toLowerCase());
        return idx >= 0 && n.index >= idx && n.index - idx <= 80;
      });
    });
    const distinct = [...new Set(nums.map(n => n.normalized))];
    if (distinct.length === 1) perDoc.set(f.doc.finalUrl, { url: f.doc.finalUrl, value: nums[0].raw, num: nums[0], locator: f.window.locator });
  }
  const entries = [...perDoc.values()];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      if (!numbersMatch(entries[i].num, entries[j].num)) return { a: entries[i], b: entries[j] };
    }
  }
  return null;
}

async function fetchPaper(c, route, log, extraction) {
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
    const doc = await fetchDocument(url, { route, meta, extraction });
    log.push({ step: 'fetch', url, access: doc.access, kind: doc.kind, error: doc.error });
    if (doc.access === 'full_text') return [doc];
    if (!best || doc.access === 'abstract_only') best = doc;
    if (doc.access === 'abstract_only' && !c.arxiv) break;
  }
  const out = best ? [best] : [];
  if ((!best || best.access !== 'full_text') && c.title) {
    try {
      const preprints = await searchArxiv(c.title, { maxResults: 3 });
      const ct = normText(c.title).toLowerCase();
      const hit = preprints.find(p => {
        const pt = normText(p.title).toLowerCase();
        return pt === ct || (pt.length >= 15 && (pt.includes(ct) || ct.includes(pt)));
      });
      if (hit?.pdfUrl) {
        log.push({ step: 'oa-fallback', source: 'arXiv', query: c.title, url: hit.pdfUrl });
        const doc = await fetchDocument(hit.pdfUrl, {
          route, extraction, meta: { ...meta, version: `arXiv ${hit.arxivId}（预印本）`, date: hit.date, doi: hit.doi },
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
  const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(String(input.date_from || '')) ? input.date_from : null;
  if (scope !== 'all') {
    route.type = scope === 'statistics' ? 'statistics' : scope === 'tech' ? 'tech' : 'paper';
    route.pubmed = scope === 'pubmed';
    route.bilingual = route.lang === 'zh' && (route.type === 'paper' || route.type === 'tech');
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
  emit({ type: 'phase', phase: 'route', route: { type: route.type, language: route.lang, bilingual: route.bilingual, agencies: route.agencies.map(a => a.name), pubmed: route.pubmed, doc_sites: (route.docSites || []).map(d => d.name), scope, date_from: dateFrom } });

  let candidates = [];
  if (config.freeSources && (route.type === 'paper' || (route.type === 'general' && /[A-Za-z]{4,}/.test(question) && /论文|paper|研究|模型|实验/i.test(question)))) {
    try {
      candidates = await academicCandidates(question, route, { dateFrom, dateTo: input.date_to, log });
    } catch (e) {
      log.push({ step: 'academic', error: String(e.message || e) });
    }
  }

  // PubMed 免费通道：生物医学 / 临床 / 药物问题自动召回（≤8s，失败静默降级）
  if (config.freeSources && route.pubmed) {
    const pmQuery = (extractEnglishTerms(question).slice(0, 4).join(' ') || question).slice(0, 200);
    try {
      const works = await searchPubmed(pmQuery, { retmax: 5 });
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

  const webQueries = buildWebQueries(route, question);
  let webCands = [];
  for (const q of webQueries) {
    try {
      const results = await webSearch(q, { limit: 8, log, searchConfig: config, route, question });
      webCands.push(...rankWebResults(results, route, question, log));
    } catch (e) {
      if (e instanceof SearchError) throw e;
      log.push({ step: 'search', query: q, error: String(e.message || e) });
    }
  }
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
  for (const c of webCands) {
    if (!c.url || seenUrl.has(c.url)) continue;
    if (c.sourceKind !== 'primary' && (c.relevance || 0) < 1.0) continue;
    seenUrl.add(c.url);
    candidates.push(c);
  }
  if (dateFrom) {
    candidates = candidates.filter(c => !/^\d{4}-\d{2}/.test(String(c.date || '')) || String(c.date).slice(0, 10) >= dateFrom);
  }
  candidates.forEach(c => scoreCandidate(c, route));
  candidates.sort((a, b) => (b.score ?? b.relevance ?? 0) - (a.score ?? a.relevance ?? 0));

  const selected = [];
  const agencyCand = candidates.find(c => route.agencies.some(a => a.sites.some(s => hostOf(c.url || '').endsWith(s))));
  if (agencyCand) selected.push(agencyCand);
  for (const c of candidates) {
    if (selected.length >= maxSources) break;
    if (selected.includes(c)) continue;
    if (selected.some(s => hostOf(s.url || '') === hostOf(c.url || '') && (s.title || '') === (c.title || ''))) continue;
    selected.push(c);
  }
  emit({ type: 'phase', phase: 'selected', sources: selected.map(c => ({ title: c.title || null, url: c.url })) });

  let docs = [];
  const paperCands = selected.filter(c => c.kind === 'paper');
  const webCandsSel = selected.filter(c => c.kind !== 'paper');
  const paperDocs = await mapLimit(paperCands.slice(0, 3), 1, c => fetchPaper(c, route, log, config.extraction));
  for (const r of paperDocs) if (Array.isArray(r)) docs.push(...r);
  const webDocs = await mapLimit(webCandsSel.slice(0, maxSources), 2, async c => {
    const doc = await fetchDocument(c.url, {
      route, extraction: config.extraction, meta: { title: c.title, sourceKind: c.sourceKind, issuer: c.issuerHint || null, date: c.date || null },
    });
    log.push({ step: 'fetch', url: c.url, access: doc.access, kind: doc.kind, error: doc.error });
    return doc;
  });
  for (const r of webDocs) if (r && !r.__error) docs.push(r);

  const dois = [...new Set(docs.map(d => normalizeDoi(d.doi)).filter(Boolean))].slice(0, 3);
  await mapLimit(dois, 2, async doi => {
    const info = await crossrefCheck(doi);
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
  if (needRound2 && Date.now() - started < 150000) {
    emit({ type: 'phase', phase: 'round2' });
    const leads = extractLeads(docs, route, question);
    if (!leads.length) log.push({ step: 'round2', skipped: 'no new leads' });
    const queries2 = leads.length ? buildWebQueries(route, question, { round: 2, leads }) : [];
    const fetchedUrls = new Set(docs.map(d => d.finalUrl));
    let added = 0;
    for (const q of queries2) {
      if (added >= 3) break;
      try {
        const results = await webSearch(q, { limit: 6, log, searchConfig: config, route, question });
        const ranked = rankWebResults(results, route, question, log).filter(c => !fetchedUrls.has(c.url));
        for (const c of ranked.slice(0, 2)) {
          if (added >= 3) break;
          const doc = await fetchDocument(c.url, { route, extraction: config.extraction, meta: { title: c.title, sourceKind: c.sourceKind } });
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
    route: { type: route.type, language: route.lang, bilingual_search: route.bilingual, agencies: route.agencies.map(a => a.name), scope, date_from: dateFrom },
    conclusion: analysis.conclusion,
    verdict: analysis.verdict,
    verdict_notes: analysis.notes,
    evidence: analysis.evidence,
    access: accessSummary(docs),
    gaps: analysis.gaps,
    merged_sources: mergeSources(docs, crossrefInfo),
    search_log: log,
    elapsed_ms: Date.now() - started,
  };
  report.text = renderText(report);
  return report;
}