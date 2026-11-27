export const SEARCH_PROVIDERS = Object.freeze({
  keenable: { label: 'Keenable', endpoint: 'https://api.keenable.ai/v1/search/public', keyless: true },
  tavily: { label: 'Tavily', endpoint: 'https://api.tavily.com/search', keyless: true },
  firecrawl: { label: 'Firecrawl', endpoint: 'https://api.firecrawl.dev/v2/search', keyless: true },
  brave: { label: 'Brave Search', endpoint: 'https://api.search.brave.com/res/v1/web/search' },
  serper: { label: 'Serper', endpoint: 'https://google.serper.dev/search' },
  exa: { label: 'Exa', endpoint: 'https://api.exa.ai/search' },
  searx: { label: 'SearXNG' },
});
export const SEARCH_PROVIDER_IDS = Object.freeze(Object.keys(SEARCH_PROVIDERS));

export class SearchError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = 'SearchError';
    this.code = code;
    this.status = status;
  }
}

const defaults = () => ({
  freeSources: true,
  providers: {
    keenable: { enabled: false, key: '' },
    tavily: { enabled: false, key: '' },
    firecrawl: { enabled: false, key: '' },
    brave: { enabled: false, key: '' },
    serper: { enabled: false, key: '' },
    exa: { enabled: false, key: '' },
    searx: { enabled: false, url: '', key: '' },
  },
  extraction: { jina: { enabled: false, key: '' } },
  order: [...SEARCH_PROVIDER_IDS],
});

export function normalizeSearchConfig(input) {
  const config = defaults();
  if (!input || typeof input !== 'object') return config;
  config.freeSources = input.freeSources !== false;
  for (const id of SEARCH_PROVIDER_IDS) {
    const item = input.providers?.[id];
    if (!item || typeof item !== 'object') continue;
    config.providers[id] = {
      enabled: item.enabled === true,
      key: typeof item.key === 'string' ? item.key.trim().slice(0, 500) : '',
      ...(id === 'searx' ? { url: typeof item.url === 'string' ? item.url.trim().slice(0, 1000) : '' } : {}),
    };
  }
  const jina = input.extraction?.jina;
  if (jina && typeof jina === 'object') {
    config.extraction.jina = {
      enabled: jina.enabled === true,
      key: typeof jina.key === 'string' ? jina.key.trim().slice(0, 500) : '',
    };
  }
  if (Array.isArray(input.order)) {
    config.order = [...new Set([...input.order.filter(id => SEARCH_PROVIDER_IDS.includes(id)), ...SEARCH_PROVIDER_IDS])];
  }
  return config;
}

export function hasEnabledSearchProvider(config) {
  return SEARCH_PROVIDER_IDS.some(id => {
    const p = config.providers[id];
    if (!p?.enabled) return false;
    return id === 'searx' ? !!p.url : !!p.key || SEARCH_PROVIDERS[id].keyless === true;
  });
}

function cleanText(value, max = 1000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function publicHttpUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return null;
  if (/^(127\.|0\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host)) return null;
  if (host === '::1' || host === '::' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host)) return null;
  return url.href;
}

function normalizeResult(item, provider, limit) {
  const url = publicHttpUrl(item.url);
  if (!url) return null;
  const cleanUrl = new URL(url);
  for (const key of [...cleanUrl.searchParams.keys()]) if (/^(utm_|spm$|wfr$)/i.test(key)) cleanUrl.searchParams.delete(key);
  return {
    title: cleanText(item.title || cleanUrl.hostname, 300) || cleanUrl.hostname,
    url: cleanUrl.href,
    snippet: cleanText(item.snippet, 600),
    date: cleanText(item.date, 40) || null,
    issuerHint: cleanText(item.issuer, 120) || null,
    provider,
  };
}

async function readJson(response, provider) {
  const type = response.headers.get('content-type') || '';
  if (!type.includes('json')) {
    await response.body?.cancel();
    throw new SearchError('provider_invalid_response', `${SEARCH_PROVIDERS[provider].label} 未返回 JSON，请检查实例配置。`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new SearchError('provider_invalid_response', `${SEARCH_PROVIDERS[provider].label} 返回了空响应。`);
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2000000) throw new SearchError('provider_invalid_response', `${SEARCH_PROVIDERS[provider].label} 返回数据超过大小限制。`);
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally { reader.releaseLock(); }
  try { return JSON.parse(text); }
  catch { throw new SearchError('provider_invalid_response', `${SEARCH_PROVIDERS[provider].label} 返回了无法解析的数据。`); }
}

function providerError(provider, response, { keyless = false } = {}) {
  const label = SEARCH_PROVIDERS[provider].label;
  if (response.status === 401 || response.status === 403) {
    return new SearchError('provider_unauthorized', keyless ? `${label} 免密钥访问被拒绝或受限，可填写 API Key 后重试。` : `${label} 拒绝了密钥或访问权限，请检查配置。`, 400);
  }
  if (response.status === 402) return new SearchError('provider_quota_exceeded', `${label} 账户额度不足。`, 402);
  if (response.status === 429) return new SearchError('provider_rate_limited', `${label} 请求过于频繁或额度已用完。`, 429);
  return new SearchError('provider_http_error', `${label} 暂时不可用（HTTP ${response.status}）。`, response.status);
}

async function searxEndpoint(config, validateUrl) {
  if (!validateUrl) throw new SearchError('provider_invalid_config', 'SearXNG 地址校验未配置。', 400);
  let url;
  try { url = new URL(config.url); } catch { throw new SearchError('provider_invalid_config', 'SearXNG 实例地址不是有效 URL。', 400); }
  if (url.protocol !== 'https:') throw new SearchError('provider_invalid_config', 'SearXNG 实例必须使用 HTTPS。', 400);
  if (url.username || url.password) throw new SearchError('provider_invalid_config', '不要在 SearXNG 地址中嵌入账号密码。', 400);
  if (!url.pathname.replace(/\/+$/, '').endsWith('/search')) url.pathname = `${url.pathname.replace(/\/+$/, '')}/search`;
  const checked = await validateUrl(url.href);
  return checked instanceof URL ? checked.href : String(checked);
}

async function callProvider(provider, query, limit, config, { validateUrl } = {}) {
  const item = config.providers[provider];
  let endpoint = SEARCH_PROVIDERS[provider]?.endpoint;
  let options = { method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000), redirect: 'error' };
  if (provider === 'keenable') {
    endpoint = item.key ? 'https://api.keenable.ai/v1/search' : SEARCH_PROVIDERS.keenable.endpoint;
    options = {
      ...options,
      method: 'POST',
      headers: item.key
        ? { 'Content-Type': 'application/json', 'X-API-Key': item.key }
        : { 'Content-Type': 'application/json', 'X-Keenable-Title': 'Evidence Study Hub' },
      body: JSON.stringify({ query, mode: 'realtime', max_results: Math.min(limit, 50), snippet_max_length: 600, disable_cards: true }),
    };
  } else if (provider === 'tavily') {
    options = {
      ...options,
      method: 'POST',
      headers: item.key
        ? { 'Content-Type': 'application/json', Authorization: `Bearer ${item.key}` }
        : { 'Content-Type': 'application/json', 'X-Tavily-Access-Mode': 'keyless' },
      body: JSON.stringify({ query, max_results: limit, search_depth: 'basic', topic: 'general', include_answer: false, include_raw_content: false }),
    };
  } else if (provider === 'firecrawl') {
    options = {
      ...options,
      method: 'POST',
      headers: item.key ? { 'Content-Type': 'application/json', Authorization: `Bearer ${item.key}` } : { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, limit, sources: ['web'] }),
    };
  } else if (provider === 'brave') {
    if (!item.key) throw new SearchError('provider_not_configured', '请填写 Brave Search API Key。', 400);
    const url = new URL(endpoint);
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(Math.min(limit, 20)));
    endpoint = url.href;
    options.headers['X-Subscription-Token'] = item.key;
  } else if (provider === 'serper') {
    if (!item.key) throw new SearchError('provider_not_configured', '请填写 Serper API Key。', 400);
    options = { ...options, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-KEY': item.key }, body: JSON.stringify({ q: query, num: Math.min(limit, 10) }) };
  } else if (provider === 'exa') {
    if (!item.key) throw new SearchError('provider_not_configured', '请填写 Exa API Key。', 400);
    options = { ...options, method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': item.key }, body: JSON.stringify({ query, numResults: Math.min(limit, 10), type: 'auto', contents: { text: { maxCharacters: 600 } } }) };
  } else if (provider === 'searx') {
    let checked;
    try { checked = await searxEndpoint(item, validateUrl); }
    catch (error) {
      if (error instanceof SearchError) throw error;
      throw new SearchError('provider_invalid_config', error.message || 'SearXNG 实例地址未通过安全校验。', 400);
    }
    endpoint = checked;
    const url = new URL(endpoint);
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'json');
    endpoint = url.href;
    if (item.key) options.headers.Authorization = `Bearer ${item.key}`;
  } else {
    throw new SearchError('provider_invalid_config', '不支持的搜索服务。', 400);
  }

  let response;
  try { response = await fetch(endpoint, options); }
  catch (e) {
    if (e?.name === 'TimeoutError') throw new SearchError('provider_timeout', `${SEARCH_PROVIDERS[provider].label} 请求超时。`, 504);
    throw new SearchError('provider_unavailable', `${SEARCH_PROVIDERS[provider].label} 网络连接失败。`, 503);
  }
  if (!response.ok) { await response.body?.cancel(); throw providerError(provider, response, { keyless: SEARCH_PROVIDERS[provider].keyless === true && !item.key }); }
  const data = await readJson(response, provider);
  const raw = provider === 'tavily' ? data.results
    : provider === 'brave' ? data.web?.results
      : provider === 'serper' ? data.organic
        : provider === 'exa' ? data.results
          : provider === 'firecrawl' ? data.data?.web
            : data.results;
  if (!Array.isArray(raw)) throw new SearchError('provider_invalid_response', `${SEARCH_PROVIDERS[provider].label} 返回格式不正确。`);
  return raw.map(r => normalizeResult({
    title: r.title,
    url: r.url || r.link,
    snippet: r.content || r.snippet || r.description || r.text,
    date: r.publishedDate || r.date || r.published_at || null,
    issuer: r.source || null,
  }, provider, limit)).filter(Boolean).slice(0, limit);
}

export async function searchWithProviders(query, inputConfig, { limit = 8, log, validateUrl } = {}) {
  const question = String(query || '').trim();
  if (!question) throw new SearchError('invalid_query', '搜索问题不能为空。', 400);
  if (question.length > 1000) throw new SearchError('invalid_query', '搜索问题不能超过 1000 个字符。', 400);
  const config = normalizeSearchConfig(inputConfig);
  const results = [];
  const seen = new Set();
  const errors = [];
  let firstError = null;
  let success = false;
  for (const id of config.order) {
    const item = config.providers[id];
    if (!item?.enabled || (id === 'searx' ? !item.url : !item.key && SEARCH_PROVIDERS[id].keyless !== true)) continue;
    try {
      const found = await callProvider(id, question, limit, config, { validateUrl });
      success = true;
      log?.push({ step: 'search', source: id, query: question, hits: found.length });
      for (const result of found) {
        const key = result.url.replace(/[#?].*$/, '').replace(/\/$/, '');
        if (seen.has(key)) continue;
        seen.add(key);
        results.push(result);
      }
      if (results.length) break;
    } catch (e) {
      const error = e instanceof SearchError ? e : new SearchError('provider_unavailable', `${SEARCH_PROVIDERS[id].label} 暂时不可用。`);
      errors.push({ provider: id, code: error.code, message: error.message });
      firstError ||= error;
      log?.push({ step: 'search', source: id, query: question, error: error.message, code: error.code });
    }
  }
  if (!success && errors.length) throw firstError;
  return { results: results.slice(0, limit), errors };
}

export async function testSearchProvider(id, item, options = {}) {
  if (!SEARCH_PROVIDER_IDS.includes(id)) throw new SearchError('provider_invalid_config', '不支持的搜索服务。', 400);
  const config = normalizeSearchConfig({ providers: { [id]: item } });
  config.providers[id].enabled = true;
  const started = Date.now();
  const { results } = await searchWithProviders('evidence study search connectivity test', config, { limit: 1, ...options });
  return { ok: true, provider: id, resultCount: results.length, latencyMs: Date.now() - started };
}
