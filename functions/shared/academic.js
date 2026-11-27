const decodeXml = value => String(value || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
  .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function abstractFromIndex(index) {
  if (!index || typeof index !== 'object') return null;
  const words = [];
  for (const [word, positions] of Object.entries(index)) {
    if (!Array.isArray(positions)) continue;
    for (const position of positions) if (Number.isFinite(position)) words.push([position, word]);
  }
  words.sort((a, b) => a[0] - b[0]);
  return words.map(([, word]) => word).join(' ').slice(0, 3000) || null;
}

function doiValue(value) {
  return String(value || '').replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').trim().toLowerCase() || null;
}

async function getJson(url, timeout = 20000) {
  let response;
  try { response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeout) }); }
  catch (e) { throw new Error(e?.name === 'TimeoutError' ? '学术接口请求超时。' : '学术接口网络连接失败。'); }
  if (!response.ok) { await response.body?.cancel(); throw new Error(`学术接口 HTTP ${response.status}`); }
  try { return await response.json(); } catch { throw new Error('学术接口返回格式错误。'); }
}

export async function searchOpenAlex(query, { dateFrom, dateTo, perPage = 5 } = {}) {
  const url = new URL('https://api.openalex.org/works');
  url.searchParams.set('search', query);
  url.searchParams.set('per-page', String(Math.min(perPage, 10)));
  const filters = [];
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom || '')) filters.push(`from_publication_date:${dateFrom}`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo || '')) filters.push(`to_publication_date:${dateTo}`);
  if (filters.length) url.searchParams.set('filter', filters.join(','));
  url.searchParams.set('mailto', 'primary-sources-mcp@users.noreply.github.com');
  const data = await getJson(url.href, 25000);
  return (Array.isArray(data.results) ? data.results : []).map(work => ({
    provider: 'OpenAlex',
    title: decodeXml(work.display_name || work.title),
    url: work.open_access?.oa_url || work.primary_location?.landing_page_url || (work.doi ? `https://doi.org/${doiValue(work.doi)}` : null),
    pdfUrl: work.best_oa_location?.pdf_url || work.primary_location?.pdf_url || null,
    snippet: abstractFromIndex(work.abstract_inverted_index) || '',
    date: work.publication_date || null,
    doi: doiValue(work.doi),
    authors: (work.authorships || []).map(a => a.author?.display_name).filter(Boolean),
    venue: work.primary_location?.source?.display_name || null,
    citedBy: work.cited_by_count || 0,
    isOa: !!work.open_access?.is_oa,
    retracted: !!work.is_retracted,
    kind: 'paper',
  })).filter(work => work.title && work.url);
}

export async function searchCrossref(query, { rows = 5 } = {}) {
  const url = new URL('https://api.crossref.org/works');
  url.searchParams.set('query.bibliographic', query);
  url.searchParams.set('rows', String(Math.min(rows, 10)));
  url.searchParams.set('mailto', 'primary-sources-mcp@users.noreply.github.com');
  const data = await getJson(url.href, 25000);
  return (data.message?.items || []).map(work => ({
    provider: 'Crossref',
    title: decodeXml(Array.isArray(work.title) ? work.title[0] : work.title),
    url: work.URL || (work.DOI ? `https://doi.org/${work.DOI}` : null),
    pdfUrl: (work.link || []).find(link => link['content-type'] === 'application/pdf')?.URL || null,
    snippet: decodeXml(String(work.abstract || '').replace(/<[^>]+>/g, ' ')),
    date: (work.issued?.['date-parts']?.[0] || []).join('-') || null,
    doi: doiValue(work.DOI),
    authors: (work.author || []).map(a => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean),
    venue: Array.isArray(work['container-title']) ? work['container-title'][0] : null,
    citedBy: work['is-referenced-by-count'] || 0,
    isOa: false,
    retracted: (work['update-to'] || []).some(update => /retract/i.test(update.type || '')),
    kind: 'paper',
  })).filter(work => work.title && work.url);
}

export async function searchArxiv(query, { maxResults = 4 } = {}) {
  const terms = String(query).replace(/[^\w\s."-]/g, ' ').trim().split(/\s+/).filter(word => word.length > 2).slice(0, 8);
  if (!terms.length) return [];
  const url = new URL('https://export.arxiv.org/api/query');
  url.searchParams.set('search_query', `all:${terms.map(term => `"${term}"`).join(' AND ')}`);
  url.searchParams.set('max_results', String(Math.min(maxResults, 10)));
  url.searchParams.set('sortBy', 'relevance');
  let response;
  try { response = await fetch(url.href, { signal: AbortSignal.timeout(25000) }); }
  catch (e) { throw new Error(e?.name === 'TimeoutError' ? 'arXiv 请求超时。' : 'arXiv 网络连接失败。'); }
  if (!response.ok) { await response.body?.cancel(); throw new Error(`arXiv HTTP ${response.status}`); }
  const xml = await response.text();
  const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  return entries.map(entry => {
    const tag = name => decodeXml(entry.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'))?.[1]);
    const id = tag('id');
    const arxivId = id.match(/abs\/([^?#]+)/)?.[1] || null;
    return {
      provider: 'arXiv',
      title: tag('title'),
      url: id || (arxivId ? `https://arxiv.org/abs/${arxivId}` : null),
      pdfUrl: arxivId ? `https://arxiv.org/pdf/${arxivId}` : null,
      snippet: tag('summary'),
      date: tag('published') || null,
      doi: doiValue(tag('arxiv:doi')),
      authors: [...entry.matchAll(/<author\b[\s\S]*?<name\b[^>]*>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi)].map(match => decodeXml(match[1])),
      venue: 'arXiv',
      citedBy: 0,
      isOa: true,
      retracted: false,
      kind: 'paper',
      arxivId,
    };
  }).filter(work => work.title && work.url);
}

export async function searchPubmed(query, { retmax = 4 } = {}) {
  const base = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
  const searchUrl = new URL(`${base}/esearch.fcgi`);
  searchUrl.searchParams.set('db', 'pubmed');
  searchUrl.searchParams.set('retmode', 'json');
  searchUrl.searchParams.set('retmax', String(Math.min(retmax, 8)));
  searchUrl.searchParams.set('term', query);
  const search = await getJson(searchUrl.href, 8000);
  const ids = (search.esearchresult?.idlist || []).slice(0, Math.min(retmax, 8));
  if (!ids.length) return [];
  const summaryUrl = new URL(`${base}/esummary.fcgi`);
  summaryUrl.searchParams.set('db', 'pubmed');
  summaryUrl.searchParams.set('retmode', 'json');
  summaryUrl.searchParams.set('id', ids.join(','));
  const summary = await getJson(summaryUrl.href, 8000);
  return ids.map(id => summary.result?.[id]).filter(Boolean).map(work => ({
    provider: 'PubMed',
    title: decodeXml(work.title),
    url: `https://pubmed.ncbi.nlm.nih.gov/${work.uid}/`,
    pdfUrl: null,
    snippet: '',
    date: String(work.pubdate || '').slice(0, 40) || null,
    doi: doiValue((work.articleids || []).find(item => item.idtype === 'doi')?.value),
    authors: (work.authors || []).map(author => author.name).filter(Boolean),
    venue: work.fulljournalname || work.source || 'PubMed',
    citedBy: 0,
    isOa: false,
    retracted: false,
    kind: 'paper',
  })).filter(work => work.title);
}

export function dedupeAcademic(results) {
  const unique = new Map();
  for (const result of results) {
    const key = result.doi || result.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim();
    const previous = unique.get(key);
    if (!previous) unique.set(key, { ...result, providers: [result.provider] });
    else {
      previous.providers = [...new Set([...previous.providers, result.provider])];
      if (!previous.snippet && result.snippet) previous.snippet = result.snippet;
      if (!previous.pdfUrl && result.pdfUrl) previous.pdfUrl = result.pdfUrl;
    }
  }
  return [...unique.values()].slice(0, 10);
}

export async function searchAcademic(query, { route, dateFrom, dateTo, log } = {}) {
  const tasks = [];
  if (route.type !== 'pubmed') {
    tasks.push(['OpenAlex', () => searchOpenAlex(query, { dateFrom, dateTo })]);
    tasks.push(['arXiv', () => searchArxiv(query)]);
    tasks.push(['Crossref', () => searchCrossref(query)]);
  } else tasks.push(['PubMed', () => searchPubmed(query)]);
  const settled = await Promise.allSettled(tasks.map(async ([provider, run]) => {
    const results = await run();
    log?.push({ step: 'academic', source: provider, query, hits: results.length });
    return results;
  }));
  const results = [];
  for (let index = 0; index < settled.length; index++) {
    const item = settled[index];
    if (item.status === 'fulfilled') results.push(...item.value);
    else log?.push({ step: 'academic', source: tasks[index][0], query, error: item.reason?.message || '学术接口失败' });
  }
  return dedupeAcademic(results);
}
