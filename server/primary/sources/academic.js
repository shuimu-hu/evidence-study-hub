import * as cheerio from 'cheerio';
import { httpJson, httpGet, normText, withTimeout } from '../util.js';
import { extractEnglishTerms, extractTitleHints } from '../router.js';

const MAILTO = 'primary-sources-mcp@users.noreply.github.com';

export function normalizeDoi(doi) {
  if (!doi) return null;
  return doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').trim().toLowerCase();
}

function reconstructAbstract(inv) {
  if (!inv) return null;
  const pairs = [];
  for (const [word, positions] of Object.entries(inv)) {
    for (const p of positions) pairs.push([p, word]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.map(p => p[1]).join(' ');
}

export async function searchOpenAlex(query, { dateFrom, dateTo, perPage = 5 } = {}) {
  const filters = [];
  if (dateFrom) filters.push(`from_publication_date:${dateFrom}`);
  if (dateTo) filters.push(`to_publication_date:${dateTo}`);
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${perPage}`
    + (filters.length ? `&filter=${filters.join(',')}` : '') + `&mailto=${MAILTO}`;
  const data = await httpJson(url, { timeout: 30000 });
  return (data.results || []).map(w => ({
    origin: 'openalex',
    title: w.display_name || w.title,
    doi: normalizeDoi(w.doi),
    authors: (w.authorships || []).map(a => a.author?.display_name).filter(Boolean),
    date: w.publication_date,
    type: w.type,
    venue: w.primary_location?.source?.display_name || null,
    landingUrl: w.primary_location?.landing_page_url || null,
    pdfUrl: w.best_oa_location?.pdf_url || w.primary_location?.pdf_url || null,
    oaUrl: w.open_access?.is_oa ? (w.open_access.oa_url || w.best_oa_location?.landing_page_url) : null,
    isOa: !!w.open_access?.is_oa,
    abstract: reconstructAbstract(w.abstract_inverted_index),
    locations: (w.locations || []).map(l => ({
      url: l.landing_page_url, pdfUrl: l.pdf_url,
      version: l.version || null, source: l.source?.display_name || null,
    })),
    citedBy: w.cited_by_count,
    retracted: Boolean(w.is_retracted),
  }));
}

export async function searchArxiv(query, { maxResults = 5, field = 'all' } = {}) {
  const cleaned = query.replace(/[^\w\s."-]/g, ' ').trim();
  let sq;
  if (field === 'ti') {
    sq = `ti:"${cleaned}"`;
  } else {
    const terms = cleaned.split(/\s+/).filter(w => w.length > 2);
    if (!terms.length) return [];
    sq = `all:${terms.map(t => `"${t}"`).join(' AND ')}`;
  }
  const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(sq)}&max_results=${maxResults}&sortBy=relevance`;
  const { buf, status } = await httpGet(url, { timeout: 30000 });
  if (status >= 400) throw new Error(`arXiv HTTP ${status}`);
  const $ = cheerio.load(buf.toString('utf8'), { xmlMode: true });
  const out = [];
  $('entry').each((_, el) => {
    const $el = $(el);
    const id = $el.find('id').text().trim();
    const m = id.match(/arxiv\.org\/abs\/([\d.]+(?:v\d+)?)/);
    if (!m) return;
    const arxivId = m[1];
    const baseId = arxivId.replace(/v\d+$/, '');
    const pdfLink = $el.find('link[title="pdf"]').attr('href') || `https://arxiv.org/pdf/${baseId}`;
    out.push({
      origin: 'arxiv',
      title: normText($el.find('title').text()),
      arxivId, baseId,
      version: (arxivId.match(/v(\d+)$/) || [])[1] || 'latest',
      authors: $el.find('author name').map((_, n) => $(n).text()).get(),
      date: ($el.find('published').text() || '').slice(0, 10),
      updated: ($el.find('updated').text() || '').slice(0, 10),
      abstract: normText($el.find('summary').text()),
      landingUrl: `https://arxiv.org/abs/${baseId}`,
      pdfUrl: pdfLink.replace(/^http:/, 'https:'),
      doi: `10.48550/arxiv.${baseId}`,
      isOa: true,
      venue: 'arXiv preprint',
    });
  });
  return out;
}

export async function searchCrossref(query, { rows = 5 } = {}) {
  const url = `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(query)}&rows=${rows}&mailto=${MAILTO}`;
  const data = await httpJson(url, { timeout: 25000 });
  return (data.message?.items || []).map(m => ({
    origin: 'crossref',
    title: normText(Array.isArray(m.title) ? m.title[0] : m.title),
    doi: normalizeDoi(m.DOI),
    authors: (m.author || []).map(a => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean),
    date: (m.issued?.['date-parts']?.[0] || []).join('-') || null,
    type: m.type,
    venue: Array.isArray(m['container-title']) ? m['container-title'][0] : null,
    landingUrl: m.URL || null,
    pdfUrl: (m.link || []).find(l => l['content-type'] === 'application/pdf')?.URL || null,
    isOa: false,
    abstract: normText((m.abstract || '').replace(/<[^>]+>/g, ' ')) || null,
    citedBy: m['is-referenced-by-count'] || 0,
    retracted: (m['update-to'] || []).some(u => /retract/i.test(u.type || '')),
  })).filter(w => w.title && w.doi);
}

export async function crossrefCheck(doi) {
  try {
    const data = await httpJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, { timeout: 25000 });
    const m = data.message || {};
    const updates = (m['update-to'] || []).map(u => ({
      doi: normalizeDoi(u.DOI), type: u.type, label: u.label || null,
      date: (u.updated?.['date-parts']?.[0] || []).join('-') || null,
    }));
    return {
      doi,
      found: true,
      title: Array.isArray(m.title) ? m.title[0] : m.title,
      publisher: m.publisher,
      venue: Array.isArray(m['container-title']) ? m['container-title'][0] : null,
      issued: (m.issued?.['date-parts']?.[0] || []).join('-'),
      updates,
      retracted: updates.some(u => /retract/i.test(u.type || '')),
      citedBy: m['is-referenced-by-count'] || 0,
      url: m.URL || `https://doi.org/${doi}`,
    };
  } catch (e) {
    return { doi, found: false, error: String(e.message || e) };
  }
}

// PubMed 免费通道（NCBI E-utilities，免 Key）：单通道整体 ≤ 8s，失败静默降级
export async function searchPubmed(query, { retmax = 5 } = {}) {
  return withTimeout((async () => {
    const base = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
    const es = await httpJson(`${base}/esearch.fcgi?db=pubmed&retmode=json&retmax=${retmax}&term=${encodeURIComponent(query)}`, { timeout: 6000 });
    const ids = es.esearchresult?.idlist || [];
    if (!ids.length) return [];
    const sum = await httpJson(`${base}/esummary.fcgi?db=pubmed&retmode=json&id=${ids.join(',')}`, { timeout: 6000 });
    const result = sum.result || {};
    return ids.map(id => result[id]).filter(Boolean).map(w => ({
      origin: 'pubmed',
      title: normText(w.title || ''),
      pmid: String(w.uid || ''),
      doi: normalizeDoi((w.articleids || []).find(a => a.idtype === 'doi')?.value),
      authors: (w.authors || []).map(a => a.name).filter(Boolean),
      date: String(w.pubdate || '').slice(0, 12) || null,
      type: 'journal-article',
      venue: w.fulljournalname || w.source || 'PubMed',
      landingUrl: `https://pubmed.ncbi.nlm.nih.gov/${w.uid}/`,
      pdfUrl: null,
      oaUrl: null,
      isOa: false,
      abstract: null,
      citedBy: 0,
    })).filter(w => w.title && w.pmid);
  })(), 8000, 'pubmed');
}

export async function academicCandidates(question, route, { dateFrom, dateTo, log }) {
  const hints = extractTitleHints(question);
  const enTerms = extractEnglishTerms(question);
  const queries = [];
  for (const h of hints.slice(0, 1)) queries.push({ q: h, field: 'ti' });
  if (enTerms.length) queries.push({ q: enTerms.join(' '), field: 'all' });
  const zhCore = question.replace(/[？?。！!，,]/g, ' ').trim();
  if (route.lang === 'zh' && !queries.length) queries.push({ q: zhCore, field: 'all' });

  const merged = new Map();
  const addWork = (w) => {
    const key = w.doi || `${w.origin}:${w.title}`;
    if (merged.has(key)) {
      const prev = merged.get(key);
      prev.origins = [...new Set([...(prev.origins || [prev.origin]), w.origin])];
      if (!prev.pdfUrl && w.pdfUrl) prev.pdfUrl = w.pdfUrl;
      if (!prev.abstract && w.abstract) prev.abstract = w.abstract;
      if (w.retracted) prev.retracted = true;
      if ((w.citedBy || 0) > (prev.citedBy || 0)) prev.citedBy = w.citedBy;
      if (w.origin === 'arxiv') prev.arxiv = w;
      return;
    }
    merged.set(key, { ...w, origins: [w.origin], sourceKind: 'primary', kind: 'paper' });
  };

  for (const { q, field } of queries.slice(0, 2)) {
    try {
      const works = await searchOpenAlex(q, { dateFrom, dateTo, perPage: 5 });
      log.push({ step: 'academic', source: 'OpenAlex', query: q, hits: works.length });
      works.slice(0, 4).forEach(addWork);
    } catch (e) {
      log.push({ step: 'academic', source: 'OpenAlex', query: q, error: String(e.message || e) });
    }
    try {
      const preprints = await searchArxiv(q, { maxResults: 4, field });
      log.push({ step: 'academic', source: 'arXiv', query: q, field, hits: preprints.length });
      preprints.slice(0, 3).forEach(addWork);
    } catch (e) {
      log.push({ step: 'academic', source: 'arXiv', query: q, error: String(e.message || e) });
    }
    try {
      const works = await searchCrossref(q, { rows: 5 });
      log.push({ step: 'academic', source: 'Crossref', query: q, hits: works.length });
      works.slice(0, 3).forEach(addWork);
    } catch (e) {
      log.push({ step: 'academic', source: 'Crossref', query: q, error: String(e.message || e) });
    }
  }

  const normTitle = (t) => normText(t || '').toLowerCase().replace(/[^a-z0-9一-鿿]+/g, ' ').trim();
  const hintSet = new Set(hints.map(normTitle));
  const candidates = [...merged.values()];
  for (const c of candidates) {
    c.url = c.oaUrl || c.landingUrl || (c.arxivId ? `https://arxiv.org/abs/${c.baseId}` : null);
    const exact = hintSet.has(normTitle(c.title));
    c.relevance = (exact ? 10 : 0)
      + (c.citedBy ? Math.min(Math.log10(c.citedBy + 1), 5) : 0)
      + (titleOverlap(c.title, question) * 3);
  }
  candidates.sort((a, b) => b.relevance - a.relevance);
  return candidates.slice(0, 5);
}

export function titleOverlap(title, question) {
  if (!title) return 0;
  const tw = new Set(title.toLowerCase().match(/[a-z]{2,}/g) || []);
  const qw = (question.toLowerCase().match(/[a-z]{2,}/g) || []).filter(w => !['the', 'and', 'for', 'with', 'what', 'how', 'does', 'paper'].includes(w));
  const hit = qw.filter(w => tw.has(w)).length;
  return qw.length ? hit / qw.length : 0;
}