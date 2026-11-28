import { normText, truncate, hostOf } from './util.js';
import { normalizeDoi } from './sources/academic.js';
import { parseNumbers, extractMetricValue } from './verify.js';

function quoteAround(windowText, needle, maxLen = 420) {
  const text = normText(windowText);
  if (text.length <= maxLen) return text;
  const idx = needle ? text.toLowerCase().indexOf(String(needle).toLowerCase()) : -1;
  if (idx < 0) return text.slice(0, maxLen) + '…';
  const start = Math.max(0, idx - Math.floor(maxLen / 3));
  const end = Math.min(text.length, start + maxLen);
  return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
}

export function buildEvidence(matches, atoms) {
  const evidence = [];
  const seen = new Set();
  const takenWords = new Map();
  const wordSet = (t) => new Set(normText(t).toLowerCase().match(/[a-z0-9]+|[一-鿿]{2}/g) || []);
  const tooSimilar = (docUrl, text) => {
    const ws = wordSet(text);
    for (const [url, sets] of takenWords) {
      if (url !== docUrl) continue;
      for (const prev of sets) {
        let inter = 0;
        for (const w of ws) if (prev.has(w)) inter++;
        const union = new Set([...ws, ...prev]).size;
        if (union && inter / union > 0.6) return true;
      }
    }
    return false;
  };
  const docKey = (doc) => {
    const base = (doc.finalUrl || '').split(/[?#]/)[0].split('/').pop() || '';
    if (/\d/.test(base) && base.length >= 6) return base;
    return (normText(doc.title || '').replace(/\s*[-—_|–]\s*[^-—_|–]{2,25}$/, '').slice(0, 60)) || doc.finalUrl;
  };
  const push = (doc, w, claim, supports, matched) => {
    const key = `${docKey(doc)}|${w.locator}`;
    if (seen.has(key)) return false;
    if (tooSimilar(docKey(doc), w.text)) return false;
    seen.add(key);
    if (!takenWords.has(docKey(doc))) takenWords.set(docKey(doc), []);
    takenWords.get(docKey(doc)).push(wordSet(w.text));
    evidence.push({
      claim,
      title: doc.title || hostOf(doc.finalUrl),
      author_or_issuer: doc.authors?.length ? doc.authors.join(', ') : (doc.issuer || hostOf(doc.finalUrl)),
      url: doc.finalUrl,
      locator: w.locator,
      quote: quoteAround(w.text, matched),
      date: doc.date || null,
      date_status: doc.officialDateStatus || null,
      version: doc.version || null,
      doi: doc.doi || null,
      source_kind: doc.sourceKind,
      access: doc.access,
      supports,
      matched: matched || null,
      cited_by: Number.isFinite(doc.citedBy) ? doc.citedBy : null,
      venue: doc.venue || null,
      is_oa: !!doc.isOa,
      pdf_url: /^https?:\/\//i.test(String(doc.pdfUrl || '')) ? doc.pdfUrl : null,
      retracted: !!doc.retracted,
    });
    return true;
  };
  for (const m of matches) {
    for (const f of m.found.slice(0, m.openQuestion ? 6 : 3)) {
      const { doc, window: w } = f;
      const needle = m.key.kind === 'number' ? f.detail
        : m.key.kind === 'phrase' ? m.key.atom
        : extractMetricValue(w.text, atoms.tokens);
      const supplemental = doc.officialDateStatus === 'outside_range' || doc.officialDateStatus === 'unknown';
      const bodyQuote = ['paragraph', 'table_row', 'pdf_line', 'abstract'].includes(w.kind);
      const supports = doc.sourceKind === 'primary' && doc.access === 'full_text' && !supplemental && bodyQuote ? 'direct'
        : doc.sourceKind === 'primary' ? 'partial' : 'indirect';
      const baseClaim = m.key.kind === 'topic' ? '问题主题的直接相关原文' : m.key.label;
      const claim = supplemental ? `${baseClaim}（${doc.officialDateStatus === 'unknown' ? '日期未知' : '日期范围外'}补充线索）` : baseClaim;
      push(doc, w, claim, supports, needle);
    }
  }
  if (!evidence.length) {
    const cands = [];
    for (const m of matches) {
      for (const f of m.found) {
        const { doc, window: w } = f;
        if (doc.access !== 'full_text' && doc.access !== 'abstract_only') continue;
        const text = w.text.toLowerCase();
        const hits = atoms.tokens.filter(t => text.includes(t.toLowerCase())).length;
        if (!hits) continue;
        cands.push({ doc, w, score: hits * (doc.access === 'full_text' ? 1 : 0.5) });
      }
    }
    cands.sort((a, b) => b.score - a.score);
    for (const { doc, w } of cands.slice(0, 3)) {
      push(doc, w, '问题主题的相关原文（未直接支持说法）', 'indirect', null);
    }
  }
  const tableBoost = /原表|表号|表格|口径/.test(atoms.question || '');
  evidence.sort((a, b) => rank(b, tableBoost) - rank(a, tableBoost));
  return evidence.slice(0, 10);
}

function rank(e, tableBoost = false) {
  return (e.supports === 'direct' ? 3 : e.supports === 'partial' ? 1.5 : 0)
    + (e.source_kind === 'primary' ? 2 : 0)
    + (e.doi ? 0.5 : 0)
    + (tableBoost && e.locator.startsWith('表') ? 1.5 : 0);
}

export function mergeSources(docs, crossrefInfo) {
  const groups = new Map();
  for (const d of docs) {
    if (d.access === 'failed') continue;
    const doi = normalizeDoi(d.doi);
    const key = doi || `${normText(d.title || '').toLowerCase().slice(0, 60)}|${d.issuer || hostOf(d.finalUrl)}`;
    if (!groups.has(key)) {
      groups.set(key, {
        doi: doi || null, title: d.title, issuer: d.issuer,
        canonicalUrl: d.finalUrl, versions: [], reprints: [], crossref: null,
      });
    }
    const g = groups.get(key);
    const official = /(?:^|\.)(?:gov\.cn|gov|arxiv\.org|doi\.org|nature\.com|science\.org|acm\.org|ieee\.org)$/i.test(hostOf(d.finalUrl));
    const curOfficial = /(?:^|\.)(?:gov\.cn|gov|arxiv\.org|doi\.org|nature\.com|science\.org|acm\.org|ieee\.org)$/i.test(hostOf(g.canonicalUrl));
    if (official && !curOfficial) g.canonicalUrl = d.finalUrl;
    const ver = { url: d.finalUrl, version: d.version || null, date: d.date || null, access: d.access, kind: d.kind };
    if (d.finalUrl !== g.canonicalUrl) g.reprints.push(ver); else g.versions.push(ver);
    if (doi && crossrefInfo?.[doi]) g.crossref = crossrefInfo[doi];
  }
  return [...groups.values()];
}

export function buildConclusion(verdict, matches, evidence, route, atoms, mismatch, comparison) {
  const agencySites = route.agencies?.flatMap(a => a.sites) || [];
  const direct = evidence.filter(e => e.supports === 'direct');
  const best = direct.find(e => agencySites.some(s => hostOf(e.url).endsWith(s)))
    || direct.find(e => e.locator.startsWith('表'))
    || direct[0] || evidence[0];
  if (mismatch) {
    return `与原始报价不符：你输入的值 ${comparison?.claimed?.raw || atoms.numbers[0]?.raw}；${mismatch.doc.issuer || ''}《${truncate(mismatch.doc.title || '', 40)}》${mismatch.window.locator}的原文报价为 ${mismatch.actual}。品种、口径、交易日期与引文见结果卡。`;
  }
  switch (verdict) {
    case '已证实': {
      if (!best) return '已在原始来源中核实。';
      const open = matches.find(m => m.openQuestion);
      if (open && route.officialPublishers?.length) {
        const summaries = route.officialPublishers.map(publisher => {
          const item = open.found.find(found => found.doc.sourceKind === 'primary' && found.doc.access === 'full_text'
            && found.doc.officialDateStatus !== 'outside_range' && found.doc.officialDateStatus !== 'unknown'
            && (found.doc.officialPublisher === publisher.key || hostOf(found.doc.finalUrl).endsWith(publisher.domain)));
          return item ? `${publisher.name}《${truncate(item.doc.title || '', 40)}》：${truncate(item.window.text, 100)}` : null;
        }).filter(Boolean);
        if (summaries.length) return `已在请求时间范围内读取 ${summaries.length} 家发布方的相关正文。${summaries.join('；')}。`;
      }
      let val = matches.flatMap(m => m.found).find(f => f.detail)?.detail;
      if (!val) {
        const w = open?.found[0]?.window;
        if (w) val = extractMetricValue(w.text, atoms.tokens);
      }
      return `已在原始来源核实：${best.author_or_issuer}《${truncate(best.title, 50)}》${best.locator}载明${val ? `「${val}」` : '相关内容'}。原文片段见证据列表，可点击链接核查。`;
    }
    case '部分证实':
      return `部分关键内容已在原始来源核实${best ? `（${truncate(best.title, 40)}，${best.locator}）` : ''}；其余内容仅见于摘要或二手转述，详见缺口说明。`;
    case '来源冲突':
      return '不同原始来源对同一指标给出不一致的数值，无法给出单一结论；各方原文见证据列表。';
    default:
      if (comparison?.gaps?.length) return `未证实：${comparison.gaps.join('；')}。未用其他市场、日期或单位的数值替代本次问题。`;
      return '未找到能直接支持该说法的原始出处。已检索并实际读取相关页面，找到的多为二手转述或间接线索，详见证据与缺口说明。';
  }
}

export function buildGaps(docs, matches, verdict, crossrefInfo) {
  const gaps = [];
  for (const d of docs) {
    if (d.access === 'failed') gaps.push(`无法访问 ${d.url}（${truncate(d.error || '未知错误', 80)}），其中内容未核对。`);
    else if (d.access === 'abstract_only') gaps.push(`《${truncate(d.title || d.url, 50)}》仅核对摘要${d.paywall ? '（付费墙，未找到合法公开全文）' : ''}，正文/表格未核对。`);
    else if (d.access === 'toc_only') gaps.push(`《${truncate(d.title || d.url, 50)}》仅读到目录/导航层内容。`);
  }
  for (const m of matches) {
    if (!m.verified && !m.openQuestion) gaps.push(`「${m.key.label}」未在任何实际读取的原文中找到直接支持。`);
  }
  for (const [doi, info] of Object.entries(crossrefInfo || {})) {
    if (info.retracted) gaps.push(`注意：Crossref 记录显示 DOI ${doi} 存在撤稿通知，引用该文的结论需特别谨慎。`);
    for (const u of info.updates || []) {
      if (!/retract/i.test(u.type || '')) gaps.push(`Crossref 记录显示 DOI ${doi} 有${u.type === 'correction' ? '更正' : u.type}通知（${u.date || '日期未知'}，${u.doi || ''}），请核对是否适用该版本。`);
    }
  }
  if (verdict === '未证实' && !gaps.length) gaps.push('检索未覆盖所有可能的原始出处；结论限于本次实际读取的来源。');
  return [...new Set(gaps)].slice(0, 10);
}

export function accessSummary(docs) {
  const count = { full_text: 0, abstract_only: 0, toc_only: 0, failed: 0 };
  for (const d of docs) count[d.access] = (count[d.access] || 0) + 1;
  return {
    pages_read: docs.length,
    full_text: count.full_text,
    abstract_only: count.abstract_only,
    toc_only: count.toc_only,
    failed: count.failed,
    note: '所有 quote 均来自实际读取的页面/PDF 文本；搜索摘要仅用于发现线索，不作为证据。',
  };
}

export function renderText(report) {
  const lines = [];
  lines.push(`【结论】${report.conclusion}`);
  lines.push(`【判定】${report.verdict}`);
  if (report.verdict_notes?.length) lines.push(`【说明】${report.verdict_notes.join(' ')}`);
  lines.push(`【证据】(${report.evidence.length} 条)`);
  report.evidence.forEach((e, i) => {
    lines.push(`${i + 1}. ${e.title} — ${e.author_or_issuer}`);
    lines.push(`   位置：${e.locator}｜访问：${e.access}｜来源：${e.source_kind}${e.doi ? `｜DOI: ${e.doi}` : ''}${e.date ? `｜日期: ${e.date}` : ''}${e.version ? `｜版本: ${e.version}` : ''}`);
    lines.push(`   原文：${e.quote}`);
    lines.push(`   链接：${e.url}`);
  });
  if (report.gaps.length) {
    lines.push(`【访问范围与缺口】`);
    report.gaps.forEach(g => lines.push(`- ${g}`));
  }
  return lines.join('\n');
}