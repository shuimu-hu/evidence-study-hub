import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSearchConfig, hasEnabledSearchProvider, SearchError, searchWithProviders, testSearchProvider } from '../functions/shared/search.js';
import { fetchJinaText } from '../functions/shared/jina.js';
import { searchPrimarySources } from '../server/primary/tool.js';
import { mountChatRoutes } from '../server/chat.js';
import express from 'express';
import dns from 'node:dns/promises';
import { fetchDocument } from '../server/primary/sources/fetch.js';
import { httpGet } from '../server/primary/util.js';

const json = (data, status = 200, type = 'application/json') => new Response(JSON.stringify(data), { status, headers: { 'content-type': type } });
const configFor = (id, extra = {}) => normalizeSearchConfig({
  providers: { [id]: { enabled: true, key: 'test-key', ...extra } },
  order: [id],
});

async function withFetch(mock, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input instanceof URL ? input.href : typeof input === 'string' ? input : input.url);
    calls.push({ url, init });
    return mock(url, init, calls.length);
  };
  try { return await run(calls); }
  finally { globalThis.fetch = original; }
}

test('normalizes provider order and strips unknown fields', () => {
  const config = normalizeSearchConfig({ providers: { exa: { enabled: true, key: ' secret ', evil: 'ignored' } }, order: ['exa', 'bad', 'exa'] });
  assert.equal(config.providers.exa.key, 'secret');
  assert.equal(config.providers.exa.evil, undefined);
  assert.deepEqual(config.order.slice(0, 2), ['exa', 'keenable']);
  assert.deepEqual(config.extraction.jina, { enabled: false, key: '' });
});

test('keyless providers count as configured without credentials', () => {
  for (const id of ['keenable', 'tavily', 'firecrawl']) {
    const config = normalizeSearchConfig({ providers: { [id]: { enabled: true } }, order: [id] });
    assert.equal(hasEnabledSearchProvider(config), true, id);
  }
  assert.equal(hasEnabledSearchProvider(normalizeSearchConfig({ providers: { brave: { enabled: true } } })), false);
});

test('Keenable uses the public endpoint and app identifier without a key', async () => {
  await withFetch((url, init) => {
    assert.equal(url, 'https://api.keenable.ai/v1/search/public');
    assert.equal(init.headers['X-Keenable-Title'], 'Evidence Study Hub');
    assert.equal(init.headers.Authorization, undefined);
    const body = JSON.parse(init.body);
    assert.equal(body.query, 'climate evidence');
    assert.equal(body.max_results, 3);
    assert.equal(body.disable_cards, true);
    return json({ results: [{ title: 'Report', url: 'https://example.org/report', snippet: 'Evidence text', published_at: '2026-01-02' }] });
  }, async calls => {
    const { results } = await searchWithProviders('climate evidence', configFor('keenable', { key: '' }), { limit: 3 });
    assert.equal(calls.length, 1);
    assert.equal(results[0].provider, 'keenable');
    assert.equal(results[0].date, '2026-01-02');
  });
});

test('Keenable switches to the authenticated endpoint when a key is provided', async () => {
  await withFetch((url, init) => {
    assert.equal(url, 'https://api.keenable.ai/v1/search');
    assert.equal(init.headers['X-API-Key'], 'test-key');
    return json({ results: [{ title: 'Report', url: 'https://example.org/report', snippet: 'Evidence' }] });
  }, async () => {
    const { results } = await searchWithProviders('query', configFor('keenable'), { limit: 1 });
    assert.equal(results.length, 1);
  });
});

test('Tavily keyless mode omits authorization and uses the access-mode header', async () => {
  await withFetch((url, init) => {
    assert.equal(url, 'https://api.tavily.com/search');
    assert.equal(init.headers['X-Tavily-Access-Mode'], 'keyless');
    assert.equal(init.headers.Authorization, undefined);
    return json({ results: [{ title: 'Report', url: 'https://example.org/report', content: 'Evidence' }] });
  }, async () => {
    const { results } = await searchWithProviders('query', configFor('tavily', { key: '' }), { limit: 1 });
    assert.equal(results[0].provider, 'tavily');
  });
});

test('Firecrawl keyless search maps web results and optional key authentication', async () => {
  for (const key of ['', 'test-key']) {
    await withFetch((url, init) => {
      assert.equal(url, 'https://api.firecrawl.dev/v2/search');
      assert.equal(init.headers.Authorization, key ? `Bearer ${key}` : undefined);
      assert.deepEqual(JSON.parse(init.body), { query: 'query', limit: 2, sources: ['web'] });
      return json({ success: true, data: { web: [{ title: 'Report', url: 'https://example.org/report', description: 'Evidence' }] } });
    }, async () => {
      const { results } = await searchWithProviders('query', configFor('firecrawl', { key }), { limit: 2 });
      assert.equal(results[0].provider, 'firecrawl');
      assert.equal(results[0].snippet, 'Evidence');
    });
  }
});

test('Tavily adapter sends bearer key and normalizes results', async () => {
  await withFetch((url, init) => {
    assert.equal(url, 'https://api.tavily.com/search');
    assert.equal(init.headers.Authorization, 'Bearer test-key');
    const body = JSON.parse(init.body);
    assert.equal(body.query, 'climate evidence');
    return json({ results: [{ title: 'Report', url: 'https://example.org/report?utm_source=x', content: 'Evidence text', publishedDate: '2026-01-02' }] });
  }, async calls => {
    const { results } = await searchWithProviders('climate evidence', configFor('tavily'), { limit: 3 });
    assert.equal(calls.length, 1);
    assert.equal(results[0].title, 'Report');
    assert.equal(results[0].snippet, 'Evidence text');
    assert.equal(results[0].provider, 'tavily');
    assert.ok(!results[0].url.includes('utm_source'));
  });
});

test('Brave, Serper and Exa use their documented request shapes', async () => {
  await withFetch((url, init) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'api.search.brave.com') {
      assert.equal(init.headers['X-Subscription-Token'], 'test-key');
      assert.equal(parsed.searchParams.get('q'), 'query');
      return json({ web: { results: [{ title: 'Brave', url: 'https://example.com/brave', description: 'b' }] } });
    }
    if (parsed.hostname === 'google.serper.dev') {
      assert.equal(init.headers['X-API-KEY'], 'test-key');
      assert.equal(JSON.parse(init.body).q, 'query');
      return json({ organic: [{ title: 'Serper', link: 'https://example.com/serper', snippet: 's' }] });
    }
    assert.equal(parsed.hostname, 'api.exa.ai');
    assert.equal(init.headers['x-api-key'], 'test-key');
    assert.equal(JSON.parse(init.body).query, 'query');
    return json({ results: [{ title: 'Exa', url: 'https://example.com/exa', text: 'e', publishedDate: '2026-01-01' }] });
  }, async () => {
    for (const id of ['brave', 'serper', 'exa']) {
      const { results } = await searchWithProviders('query', configFor(id), { limit: 2 });
      assert.equal(results[0].provider, id);
    }
  });
});

test('falls back to the next enabled provider and deduplicates URLs', async () => {
  const config = normalizeSearchConfig({
    providers: {
      tavily: { enabled: true, key: 'bad' },
      brave: { enabled: true, key: 'good' },
      serper: { enabled: true, key: 'unused' },
    },
    order: ['tavily', 'brave', 'serper'],
  });
  await withFetch((url, init, count) => {
    if (count === 1) return json({ error: 'bad key' }, 401);
    assert.equal(new URL(url).hostname, 'api.search.brave.com');
    return json({ web: { results: [
      { title: 'One', url: 'https://example.com/a', description: 'a' },
      { title: 'Duplicate', url: 'https://example.com/a#section', description: 'duplicate' },
    ] } });
  }, async calls => {
    const out = await searchWithProviders('query', config);
    assert.equal(calls.length, 2);
    assert.equal(out.results.length, 1);
    assert.equal(out.errors[0].code, 'provider_unauthorized');
  });
});

test('maps invalid key, quota and rate limits to stable codes', async () => {
  for (const [status, code] of [[401, 'provider_unauthorized'], [402, 'provider_quota_exceeded'], [429, 'provider_rate_limited']]) {
    await withFetch(() => json({}, status), async () => {
      await assert.rejects(searchWithProviders('query', configFor('tavily')), error => error instanceof SearchError && error.code === code);
    });
  }
});

test('SearXNG enforces HTTPS and rejects private or credential-bearing URLs', async () => {
  for (const url of ['http://search.example.com', 'https://127.0.0.1', 'https://user:pass@search.example.com']) {
    await assert.rejects(testSearchProvider('searx', { url }), error => error.code === 'provider_invalid_config');
  }
  await withFetch((url, init) => {
    const parsed = new URL(url);
    assert.equal(parsed.pathname, '/search');
    assert.equal(parsed.searchParams.get('format'), 'json');
    assert.equal(init.headers.Authorization, 'Bearer instance-key');
    return json({ results: [{ title: 'SearX', url: 'https://example.org', content: 'result' }] });
  }, async () => {
    const out = await testSearchProvider('searx', { url: 'https://search.example.com', key: 'instance-key' }, { validateUrl: raw => new URL(raw) });
    assert.equal(out.resultCount, 1);
  });
});

test('rejects non-JSON and oversized provider responses', async () => {
  await withFetch(() => new Response('<html>challenge</html>', { headers: { 'content-type': 'text/html' } }), async () => {
    await assert.rejects(searchWithProviders('query', configFor('searx', { url: 'https://search.example.com' }), { validateUrl: raw => new URL(raw) }), error => error.code === 'provider_invalid_response');
  });
  await withFetch(() => json({ results: 'x'.repeat(2100000) }), async () => {
    await assert.rejects(searchWithProviders('query', configFor('tavily')), error => error.code === 'provider_invalid_response');
  });
});

test('unconfigured general search returns setup code without network calls', async () => {
  let called = false;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { called = true; throw new Error('unexpected network'); };
  try {
    await assert.rejects(searchPrimarySources({ question: '今天有什么重要科技新闻？' }), error => error.code === 'search_not_configured' && error.status === 428);
    assert.equal(called, false);
  } finally { globalThis.fetch = original; }
});

test('Express exposes search test and stable JSON errors', async () => {
  const app = express();
  app.use(express.json());
  mountChatRoutes(app);
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const invalid = await fetch(`${base}/api/search/test`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'unknown', config: {} }) });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, 'provider_invalid_config');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Jina Reader uses a fixed public endpoint, optional auth and bounded text', async () => {
  await withFetch((url, init) => {
    assert.equal(url, 'https://r.jina.ai/https://example.org/report.pdf');
    assert.equal(init.headers.Authorization, 'Bearer jina-key');
    assert.equal(init.redirect, 'error');
    return new Response('Title: Report\nURL Source: https://example.org/report.pdf\nMarkdown Content:\nThe study reports 28.4 BLEU.', { headers: { 'content-type': 'text/plain' } });
  }, async () => {
    const result = await fetchJinaText('https://example.org/report.pdf', { enabled: true, key: 'jina-key' });
    assert.equal(result.extraction, 'jina');
    assert.match(result.text, /28\.4 BLEU/);
    assert.doesNotMatch(result.text, /Markdown Content/);
  });
  let called = false;
  await withFetch(() => { called = true; return json({}); }, async () => {
    await assert.rejects(fetchJinaText('https://example.org'), /未启用/);
    assert.equal(called, false);
  });
});

test('browser search storage enables Keenable for new users and migrates legacy configs', async () => {
  const values = new Map();
  const previousStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
  try {
    const fresh = await import('../public/src/store.js?search-test=fresh');
    assert.equal(fresh.getSearchConfig().providers.keenable.enabled, true);
    assert.equal(fresh.hasEnabledSearchProvider(), true);
    values.set('searchProviders', JSON.stringify({
      providers: { tavily: { enabled: true, key: 'legacy-key' } },
      order: ['tavily', 'brave'],
    }));
    const migrated = await import('../public/src/store.js?search-test=migrated');
    const config = migrated.getSearchConfig();
    assert.deepEqual(config.order.slice(0, 4), ['keenable', 'tavily', 'firecrawl', 'brave']);
    assert.equal(config.providers.tavily.key, 'legacy-key');
    assert.equal(config.providers.keenable.enabled, false);
    migrated.setSearchConfig({ ...config, providers: { ...config.providers, firecrawl: { enabled: true, key: '' } }, extraction: { jina: { enabled: true, key: 'jina-key' } } });
    assert.equal(migrated.hasEnabledSearchProvider(), true);
    assert.deepEqual(migrated.searchPayload().search.extraction.jina, { enabled: true, key: 'jina-key' });
    const customOrder = ['exa', 'brave', 'serper', 'searx', 'firecrawl', 'tavily', 'keenable'];
    migrated.setSearchConfig({ ...migrated.getSearchConfig(), order: customOrder });
    assert.deepEqual(migrated.getSearchConfig().order, customOrder);
    const reopened = await import('../public/src/store.js?search-test=reopened');
    assert.deepEqual(reopened.getSearchConfig().order, customOrder);
  } finally {
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
});

test('Express uses Jina for PDF fallback but never for forbidden direct access', async () => {
  const previousLookup = dns.lookup;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  let jinaCalls = 0;
  try {
    await withFetch((url, init) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'evidence.example' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'evidence.example') return new Response('%PDF-1.7', { headers: { 'content-type': 'application/pdf' } });
      if (parsed.hostname === 'r.jina.ai') {
        jinaCalls++;
        return new Response(`Title: Report\nMarkdown Content:\n${'The report contains 28.4 BLEU and enough additional primary source text for a complete extraction. '.repeat(12)}`, { headers: { 'content-type': 'text/plain' } });
      }
      if (parsed.hostname === 'forbidden.example' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'forbidden.example') return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const doc = await fetchDocument('https://evidence.example/report.pdf', { extraction: { jina: { enabled: true } } });
      assert.equal(doc.access, 'full_text');
      assert.equal(doc.kind, 'pdf');
      assert.equal(doc.extraction, 'jina');
      assert.match(doc.text, /28\.4 BLEU/);
      assert.match(doc.windows[0].locator, /PDF 提取/);
      const blocked = await fetchDocument('https://forbidden.example/report', { extraction: { jina: { enabled: true } } });
      assert.equal(blocked.access, 'failed');
      assert.match(blocked.error, /HTTP 403/);
      assert.equal(jinaCalls, 1);
    });
  } finally {
    dns.lookup = previousLookup;
  }
});

test('Express blocks private redirect targets before connecting', async () => {
  const previousLookup = dns.lookup;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  let privateCalls = 0;
  try {
    await withFetch(url => {
      const parsed = new URL(url);
      if (parsed.hostname === 'redirect.example' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'redirect.example') return new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/admin' } });
      if (parsed.hostname === '127.0.0.1') privateCalls++;
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const doc = await fetchDocument('https://redirect.example/start');
      assert.equal(doc.access, 'failed');
      assert.match(doc.error, /安全|内网|回环/);
      assert.equal(privateCalls, 0);
    });
  } finally {
    dns.lookup = previousLookup;
  }
});

test('Express applies robots to every redirect destination', async () => {
  const previousLookup = dns.lookup;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  let targetCalls = 0;
  try {
    await withFetch(url => {
      const parsed = new URL(url);
      if (parsed.hostname === 'redirect.example' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'redirect.example') return new Response(null, { status: 302, headers: { location: 'https://target.example/private' } });
      if (parsed.hostname === 'target.example' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /private', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'target.example') targetCalls++;
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const doc = await fetchDocument('https://redirect.example/start');
      assert.equal(doc.access, 'failed');
      assert.match(doc.error, /robots/);
      assert.equal(targetCalls, 0);
    });
  } finally {
    dns.lookup = previousLookup;
  }
});

test('Express honors agent-specific robots groups and query wildcards', async () => {
  const previousLookup = dns.lookup;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const fetched = [];
  try {
    await withFetch(url => {
      const parsed = new URL(url);
      fetched.push(url);
      if (parsed.pathname === '/robots.txt') return new Response('User-agent: EvidenceStudyHub\nDisallow: /*?download=1\nUser-agent: *\nDisallow: /', { headers: { 'content-type': 'text/plain' } });
      return new Response(`<html><body><article>${'Public evidence text with enough substantive content. '.repeat(20)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
    }, async () => {
      const blocked = await fetchDocument('https://policy.example/report?download=1');
      assert.equal(blocked.access, 'failed');
      assert.match(blocked.error, /robots/);
      const allowed = await fetchDocument('https://policy.example/public?view=1');
      assert.equal(allowed.access, 'full_text');
      assert.equal(fetched.some(url => url.includes('/report?download=1')), false);
    });
  } finally {
    dns.lookup = previousLookup;
  }
});

test('Express enforces response limits while streaming', async () => {
  let canceled = false;
  const stream = new ReadableStream({
    pull(controller) {
      if (controller.desiredSize > 0) controller.enqueue(new Uint8Array(8));
    },
    cancel() { canceled = true; },
  });
  await withFetch(() => new Response(stream, { headers: { 'content-type': 'text/plain' } }), async () => {
    await assert.rejects(httpGet('https://example.org/large', { maxBytes: 10 }), /response too large/);
    assert.equal(canceled, true);
  });
});

test('browser API paths retain local routes and prepend the Function prefix', async () => {
  const previousWindow = globalThis.window;
  const previousLocation = globalThis.location;
  globalThis.window = {};
  globalThis.location = { hostname: '127.0.0.1', protocol: 'http:' };
  try {
    const { apiPath } = await import('../public/src/api.js');
    assert.equal(await apiPath('/api/search/test'), '/api/search/test');
    window.__EVIDENCE_API_BASE__ = '/functions/v1/app';
    assert.equal(await apiPath('/api/search/test'), '/functions/v1/app/api/search/test');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});
