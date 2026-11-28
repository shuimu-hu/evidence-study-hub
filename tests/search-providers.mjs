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
import { classify, buildWebQueries } from '../server/primary/router.js';
import { extractAtoms } from '../server/primary/verify.js';
import { rankWebResults, isOfficialHost } from '../server/primary/sources/websearch.js';
import { hostnameMatchesDomain, detectComparableMetricConflict, extractPublishedDate, normalizeDateRange, todayInShanghai, topicEvidenceMatch } from '../functions/shared/http.js';
import { officialAiAcceptanceCases, officialCaseResults, officialCaseHtml } from './official-ai-cases.js';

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

const Q_OFFICIAL_AI = '今日 AI 最新进展，重点检索 OpenAI、Anthropic 官方公告';

test('the reported AI announcement sentence routes to separate official publisher queries', () => {
  const route = classify(Q_OFFICIAL_AI);
  assert.equal(route.type, 'tech');
  assert.deepEqual(route.officialPublishers.map(publisher => publisher.key), ['openai', 'anthropic']);
  const queries = buildWebQueries(route, Q_OFFICIAL_AI);
  assert.deepEqual(queries, [
    'OpenAI AI 最新进展 官方公告 site:openai.com',
    'Anthropic AI 最新进展 官方公告 site:anthropic.com',
  ]);
  assert.equal(queries.some(query => query.includes('gov.cn')), false);
});

test('real regulation announcements keep the regulation route and government query', () => {
  const question = '国家互联网信息办公室关于生成式人工智能服务管理暂行办法的公告';
  const route = classify(question);
  assert.equal(route.type, 'regulation');
  assert.deepEqual(route.officialPublishers, []);
  const queries = buildWebQueries(route, question);
  assert.equal(queries.some(query => query.includes('site:gov.cn')), true);
});

test('official publisher domains require an exact parsed hostname or subdomain', () => {
  for (const url of ['https://openai.com/news', 'https://www.openai.com/news', 'https://help.anthropic.com/article']) {
    assert.equal(hostnameMatchesDomain(url, url.includes('anthropic') ? 'anthropic.com' : 'openai.com'), true, url);
  }
  for (const url of ['https://openai.com.example.org/news', 'https://notopenai.com/news', 'https://openai.com@example.org/news']) {
    assert.equal(hostnameMatchesDomain(url, 'openai.com'), false, url);
  }
  const route = classify(Q_OFFICIAL_AI);
  assert.equal(isOfficialHost('https://openai.com.example.org/news', route), false);
  assert.equal(isOfficialHost('https://help.openai.com/news', route), true);
});

test('explicit search scope takes priority over official publisher routing', async () => {
  const config = normalizeSearchConfig({ freeSources: false, providers: { tavily: { enabled: true, key: 'test-key' } }, order: ['tavily'] });
  await withFetch((url, init) => {
    assert.equal(new URL(url).hostname, 'api.tavily.com');
    return json({ results: [] });
  }, async calls => {
    const report = await searchPrimarySources({ question: Q_OFFICIAL_AI, scope: 'statistics' }, { searchConfig: config });
    assert.equal(report.route.type, 'statistics');
    assert.deepEqual(report.route.official_publishers, []);
    assert.ok(calls.length > 0);
    for (const call of calls) {
      const query = JSON.parse(call.init.body).query;
      assert.equal(query.includes('site:openai.com'), false);
      assert.equal(query.includes('site:anthropic.com'), false);
    }
  });
});

test('both official AI publishers outrank relevant reposts and lookalike domains', () => {
  const route = classify(Q_OFFICIAL_AI);
  const results = [
    { title: 'OpenAI Anthropic 最新进展转载', url: 'https://news.example.org/repost', snippet: 'OpenAI Anthropic 官方公告 最新进展' },
    { title: 'OpenAI 冒名域名', url: 'https://openai.com.example.org/fake', snippet: 'OpenAI Anthropic 官方公告 最新进展' },
    { title: 'Anthropic 官方公告', url: 'https://www.anthropic.com/news', snippet: 'Anthropic 官方公告' },
    { title: 'OpenAI 官方公告', url: 'https://help.openai.com/news', snippet: 'OpenAI 官方公告' },
  ];
  const ranked = rankWebResults(results, route, Q_OFFICIAL_AI);
  assert.deepEqual(ranked.slice(0, 2).map(item => item.officialPublisher).sort(), ['anthropic', 'openai']);
  assert.equal(ranked.slice(0, 2).every(item => item.sourceKind === 'primary'), true);
  assert.equal(ranked.find(item => item.url.includes('example.org/fake')).sourceKind, 'secondary');
});

test('Express selects and reads both official AI publishers within the source budget', async () => {
  const previousLookup = dns.lookup;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const config = normalizeSearchConfig({ providers: { tavily: { enabled: true, key: 'test-key' } }, order: ['tavily'] });
  const providerResults = [
    { title: '二手转载', url: 'https://news.example.org/ai-repost', content: 'OpenAI Anthropic 官方公告 最新进展' },
    { title: 'OpenAI 官方公告', url: 'https://openai.com/news', content: 'OpenAI 官方公告' },
    { title: 'Anthropic 官方公告', url: 'https://www.anthropic.com/news', content: 'Anthropic 官方公告' },
  ];
  try {
    await withFetch((url, init) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.tavily.com') {
        const query = JSON.parse(init.body).query;
        assert.match(query, /site:(?:openai|anthropic)\.com$/);
        return json({ results: providerResults });
      }
      if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (['openai.com', 'www.anthropic.com'].includes(parsed.hostname)) {
        const name = parsed.hostname.includes('anthropic') ? 'Anthropic' : 'OpenAI';
        return new Response(`<html><head><title>${name} official announcement</title><meta property="article:published_time" content="${todayInShanghai()}"></head><body><article><p>${`${name} OpenAI Anthropic 官方公告 AI 最新进展。`.repeat(30)}</p></article></body></html>`, { headers: { 'content-type': 'text/html' } });
      }
      throw new Error(`Unexpected URL ${url}`);
    }, async calls => {
      const events = [];
      const report = await searchPrimarySources({ question: Q_OFFICIAL_AI, max_sources: 2 }, { searchConfig: config, onEvent: event => events.push(event) });
      const selected = events.find(event => event.phase === 'selected')?.sources || [];
      assert.deepEqual(selected.map(item => new URL(item.url).hostname), ['openai.com', 'www.anthropic.com']);
      const providerCalls = calls.filter(call => new URL(call.url).hostname === 'api.tavily.com');
      assert.equal(providerCalls.length, 2);
      assert.deepEqual(providerCalls.map(call => JSON.parse(call.init.body).query.match(/site:([^ ]+)$/)[1]), ['openai.com', 'anthropic.com']);
      const fetchedHosts = [...new Set(calls.filter(call => !new URL(call.url).hostname.includes('tavily') && new URL(call.url).pathname !== '/robots.txt').map(call => new URL(call.url).hostname))];
      assert.deepEqual(fetchedHosts.sort(), ['openai.com', 'www.anthropic.com']);
      assert.equal(report.access.full_text, 2);
      assert.equal(report.evidence.length, 2);
      assert.equal(report.evidence.every(item => item.supports === 'direct' && /openai\.com|anthropic\.com/.test(new URL(item.url).hostname)), true);
    });
  } finally {
    dns.lookup = previousLookup;
  }
});

test('Express rechecks official ownership after same-domain and off-domain redirects', async () => {
  const previousLookup = dns.lookup;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const route = classify(Q_OFFICIAL_AI);
  try {
    await withFetch(url => {
      const parsed = new URL(url);
      if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'openai.com' && parsed.pathname === '/start') return new Response(null, { status: 302, headers: { location: 'https://openai.com.example.org/final' } });
      if (parsed.hostname === 'www.anthropic.com' && parsed.pathname === '/start') return new Response(null, { status: 302, headers: { location: 'https://anthropic.com/news' } });
      if (['openai.com.example.org', 'anthropic.com'].includes(parsed.hostname)) return new Response(`<html><body><article>${'OpenAI Anthropic official announcement with readable original text. '.repeat(30)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const downgraded = await fetchDocument('https://openai.com/start', { route, meta: { sourceKind: 'primary', officialPublisher: 'openai' } });
      assert.equal(downgraded.finalUrl, 'https://openai.com.example.org/final');
      assert.equal(downgraded.sourceKind, 'secondary');
      const retained = await fetchDocument('https://www.anthropic.com/start', { route, meta: { sourceKind: 'primary', officialPublisher: 'anthropic' } });
      assert.equal(retained.finalUrl, 'https://anthropic.com/news');
      assert.equal(retained.sourceKind, 'primary');
      assert.equal(retained.officialPublisher, 'anthropic');
    });
  } finally {
    dns.lookup = previousLookup;
  }
});

test('Express reports official source gaps without citing snippets when both sites are unreadable', async () => {
  const previousLookup = dns.lookup;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const config = normalizeSearchConfig({ providers: { keenable: { enabled: true } }, order: ['keenable'] });
  try {
    await withFetch(url => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.keenable.ai') return json({ results: [
        { title: 'OpenAI 官方公告', url: 'https://openai.com/news', snippet: '搜索片段不得作为引用' },
        { title: 'Anthropic 官方公告', url: 'https://anthropic.com/news', snippet: '搜索片段不得作为引用' },
      ] });
      if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (['openai.com', 'anthropic.com'].includes(parsed.hostname)) return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const report = await searchPrimarySources({ question: Q_OFFICIAL_AI, max_sources: 2 }, { searchConfig: config });
      assert.equal(report.verdict, '未证实');
      assert.equal(report.access.failed, 2);
      assert.deepEqual(report.evidence, []);
      assert.equal(report.gaps.some(gap => gap.includes('OpenAI 官网')), true);
      assert.equal(report.gaps.some(gap => gap.includes('Anthropic 官网')), true);
      assert.equal(JSON.stringify(report.evidence).includes('搜索片段不得作为引用'), false);
    });
  } finally {
    dns.lookup = previousLookup;
  }
});

function officialCaseFetch(testCase) {
  return (url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'api.keenable.ai') {
      const query = JSON.parse(init.body).query;
      if (testCase.rateLimitedPublisher && query.includes(`site:${testCase.rateLimitedPublisher}.com`)) return json({}, 429);
      const results = officialCaseResults(testCase, query);
      return json({ results: testCase === officialAiAcceptanceCases.goldAmbiguous ? results.map(item => ({ ...item, snippet: '今日金价行情与原始报价' })) : results });
    }
    if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
    const page = testCase.pages.find(item => new URL(item.url).hostname === parsed.hostname && new URL(item.url).pathname === parsed.pathname);
    if (page) return new Response(officialCaseHtml(page), { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected URL ${url}`);
  };
}

async function withOfficialDns(run) {
  const previousLookup = dns.lookup;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  try { return await run(); }
  finally { dns.lookup = previousLookup; }
}

test('Express preserves Realtime API topic and treats out-of-range or undated pages as supplemental', async () => {
  const testCase = officialAiAcceptanceCases.topicTerms;
  const config = normalizeSearchConfig({ providers: { keenable: { enabled: true } }, order: ['keenable'] });
  await withOfficialDns(() => withFetch((url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'api.keenable.ai') {
      const query = JSON.parse(init.body).query;
      if (testCase.rateLimitedPublisher && query.includes(`site:${testCase.rateLimitedPublisher}.com`)) return json({}, 429);
      return json({ results: officialCaseResults(testCase, query) });
    }
    if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
    const page = testCase.pages.find(item => new URL(item.url).hostname === parsed.hostname && new URL(item.url).pathname === parsed.pathname);
    if (page) return new Response(officialCaseHtml(page), { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected URL ${url}`);
  }, async calls => {
    const report = await searchPrimarySources({ question: testCase.question, ...testCase.input }, { searchConfig: config });
    const queries = calls.filter(call => new URL(call.url).hostname === 'api.keenable.ai').map(call => JSON.parse(call.init.body).query);
    assert.equal(queries.length, 2);
    assert.ok(queries.every(query => query.includes('Realtime API') && query.includes('2020') && query.includes('使用条款')));
    assert.deepEqual(report.evidence.filter(item => item.supports === 'direct').map(item => item.url), ['https://openai.com/index/realtime-api']);
    assert.ok(report.evidence.some(item => item.url.includes('realtime-api-2019') && item.supports === 'partial' && item.date_status === 'outside_range'));
    assert.ok(report.evidence.some(item => item.url === 'https://www.anthropic.com/news/realtime-api' && item.supports === 'partial' && item.date_status === 'unknown'));
    assert.equal(report.verdict, '部分证实');
  }));
});

test('Express summarizes incomparable announcement numbers without declaring a conflict', async () => {
  const testCase = officialAiAcceptanceCases.incomparable;
  const config = normalizeSearchConfig({ providers: { keenable: { enabled: true } }, order: ['keenable'] });
  await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
    const report = await searchPrimarySources({ question: testCase.question, ...testCase.input }, { searchConfig: config });
    assert.equal(report.evidence.filter(item => item.supports === 'direct').length, 2);
    assert.equal(report.verdict, '已证实');
    assert.equal(report.verdict_notes.some(note => note.includes('不同数值')), false);
  }));
});

test('Express keeps the other publisher result when one official query is rate limited', async () => {
  const testCase = officialAiAcceptanceCases.partialRateLimit;
  const config = normalizeSearchConfig({ providers: { keenable: { enabled: true } }, order: ['keenable'] });
  await withOfficialDns(() => withFetch((url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'api.keenable.ai') {
      const query = JSON.parse(init.body).query;
      if (query.includes(`site:${testCase.rateLimitedPublisher}.com`)) return json({}, 429);
      return json({ results: officialCaseResults(testCase, query) });
    }
    if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
    const page = testCase.pages.find(item => new URL(item.url).hostname === parsed.hostname && new URL(item.url).pathname === parsed.pathname);
    if (page) return new Response(officialCaseHtml(page), { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected URL ${url}`);
  }, async calls => {
    const report = await searchPrimarySources({ question: testCase.question, ...testCase.input }, { searchConfig: config });
    const queries = calls.filter(call => new URL(call.url).hostname === 'api.keenable.ai').map(call => JSON.parse(call.init.body).query);
    assert.equal(queries.length, 2);
    assert.deepEqual(report.evidence.filter(item => item.supports === 'direct').map(item => item.url), ['https://www.anthropic.com/news/realtime-update']);
    assert.equal(report.verdict, '部分证实');
    assert.ok(report.gaps.some(gap => gap.includes('OpenAI 官网') && gap.includes('检索失败')));
  }));
});

test('Express renders a basis-aligned gold quote mismatch without substring matches', async () => {
  const config = configFor('keenable');
  for (const name of ['goldMismatch', 'goldSubstring', 'goldAmbiguous']) {
    const testCase = officialAiAcceptanceCases[name];
    await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async calls => {
      const report = await searchPrimarySources({ question: testCase.question, ...testCase.input }, { searchConfig: config });
      if (name === 'goldMismatch') {
        assert.equal(report.comparison.status, 'mismatch');
        assert.equal(report.comparison.label, '与原始报价不符');
        assert.equal(report.comparison.claimed.raw, '80 元/克');
        assert.equal(report.comparison.actual.raw, '82 元/克');
        assert.equal(report.comparison.subject, 'Au99.99');
        assert.equal(report.comparison.metric, '收盘价');
        assert.equal(report.comparison.date, '2026-11-27');
        assert.match(report.conclusion, /与原始报价不符/);
        assert.ok(report.evidence.some(item => item.quote.includes('82 元/克') && item.url.includes('sge.com.cn')));
      } else if (name === 'goldSubstring') {
        assert.equal(report.comparison?.status, 'mismatch');
        assert.equal(report.comparison.actual.raw, '128.4 元/克');
        assert.equal(report.verdict, '未证实');
      } else {
        assert.equal(report.comparison.status, 'ambiguous');
        assert.equal(report.comparison.actual, null);
        assert.equal(report.verdict, '未证实');
        assert.ok(report.numeric_findings.some(item => item.raw === '82元/克' && item.url.includes('sge.com.cn')), JSON.stringify({ findings: report.numeric_findings, route: report.route, sources: report.merged_sources, log: report.search_log }));
        assert.match(report.conclusion, /参考报价/);
        assert.ok(report.gaps.some(gap => gap.includes('缺少具体品种')));
        assert.ok(report.gaps.some(gap => gap.includes('缺少单位')));
        const queries = calls.filter(call => new URL(call.url).hostname === 'api.keenable.ai').map(call => JSON.parse(call.init.body).query);
        assert.ok(queries.some(query => query.includes('金价')));
        assert.ok(queries.some(query => query.includes('80')));
      }
    }));
  }
});

test('Express requires topic-matching body text for direct Realtime API evidence', async () => {
  const testCase = officialAiAcceptanceCases.realtimeTopic;
  await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
    const report = await searchPrimarySources({ question: testCase.question, ...testCase.input }, { searchConfig: configFor('keenable') });
    assert.deepEqual(report.evidence.filter(item => item.supports === 'direct').map(item => item.url), ['https://openai.com/index/realtime-api-announcement']);
    assert.equal(report.publisher_coverage[0].covered, true);
    assert.equal(report.verdict, '已证实');
    assert.equal(report.evidence.some(item => item.url.endsWith('/policies/terms') && item.supports === 'direct'), false);
    assert.equal(report.evidence.some(item => item.url.endsWith('/navigation') && item.supports === 'direct'), false);
  }));
});

test('Express only conflicts on aligned latency metrics and summarizes general announcements', async () => {
  for (const [name, expected] of [['latencyIncomparable', '已证实'], ['latencyConflict', '来源冲突']]) {
    const testCase = officialAiAcceptanceCases[name];
    await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
      const report = await searchPrimarySources({ question: testCase.question, ...testCase.input }, { searchConfig: configFor('keenable') });
      assert.equal(report.verdict, expected);
      assert.equal(report.evidence.filter(item => item.supports === 'direct').length, 2);
      if (expected === '来源冲突') {
        assert.equal(report.conflict.sources.length, 2);
        assert.equal(report.conflict.statistic, '中位');
        assert.equal(report.conflict.benchmark, 'toolbench');
        assert.deepEqual(report.conflict.conditions, ['batch size 1']);
      } else {
        assert.equal(report.conflict, null);
        assert.ok(report.gaps.some(gap => gap.includes('统计') || gap.includes('条件')));
      }
    }));
  }
});

test('Express today evidence uses attributable dates rather than provider hints', async () => {
  const testCase = officialAiAcceptanceCases.todayAi;
  await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
    const report = await searchPrimarySources({ question: testCase.question, ...testCase.input }, { searchConfig: configFor('keenable') });
    assert.deepEqual(report.route.date_from, report.route.date_to);
    assert.equal(report.publisher_coverage.every(item => item.covered), true);
    assert.equal(report.verdict, '已证实');
    assert.equal(report.evidence.some(item => item.url.endsWith('/old') && item.date_status === 'outside_range' && item.supports === 'partial'), true);
    assert.equal(report.evidence.some(item => item.url.endsWith('/undated') && item.date_status === 'unknown' && item.supports === 'partial'), true);
    assert.match(report.conclusion, /OpenAI/);
    assert.match(report.conclusion, /Anthropic/);
    assert.doesNotMatch(report.conclusion, /核实.*8|载明.*8/);
  }));
});

test('Date inference intersects explicit constraints in Asia/Shanghai', () => {
  const now = new Date('2026-11-27T16:30:00Z');
  assert.deepEqual(normalizeDateRange({ question: Q_OFFICIAL_AI }, now), { dateFrom: '2026-11-28', dateTo: '2026-11-28' });
  assert.deepEqual(normalizeDateRange({ question: Q_OFFICIAL_AI, date_from: '2026-11-01', date_to: '2026-11-30' }, now), { dateFrom: '2026-11-28', dateTo: '2026-11-28' });
  assert.deepEqual(normalizeDateRange({ question: Q_OFFICIAL_AI, date_to: '2026-11-27' }, now), { dateFrom: '2026-11-28', dateTo: '2026-11-27' });
  assert.equal(extractPublishedDate('https://example.org/news?fresh=2026-11-28', '<article><p>正文提到 2026-11-20 的历史事件。</p></article>'), null);
  assert.equal(extractPublishedDate('<nav>2026-11-28</nav><footer>2026-11-28</footer><article><p>正文提到 2026-11-20。</p></article>'), null);
  assert.equal(extractPublishedDate('<article><p>发布日期：2026-11-28</p></article>'), '2026-11-28');
  assert.equal(extractPublishedDate('<table><tr><td>交易日期：2026-11-27</td></tr></table>'), '2026-11-27');
});

test('General search keeps the raw question and dictionary-free technical constraints', async () => {
  for (const question of ['今日金价等于80', '氮化镓击穿场强等于 3.3 MV/cm', 'RTX5090 显存等于 32 GB']) {
    assert.equal(buildWebQueries(classify(question), question)[0], question);
  }
  const paperQuestion = 'DOI 10.1234/example《A Complete Paper Title》在 Dataset X 的 BLEU 28.4';
  const statsQuestion = '国家统计局 2024 年广东省 GDP 134.9 万亿元';
  assert.equal(buildWebQueries(classify(paperQuestion), paperQuestion)[0], paperQuestion);
  assert.equal(buildWebQueries(classify(statsQuestion), statsQuestion)[0], statsQuestion);
  const officialQuestion = 'OpenAI Realtime API v2 2026-11-28 官方文档';
  const officialQuery = buildWebQueries(classify(officialQuestion), officialQuestion)[0];
  assert.ok(officialQuery.includes('OpenAI') && officialQuery.includes('Realtime API') && officialQuery.includes('v2') && officialQuery.includes('2026-11-28'));
  assert.deepEqual(extractAtoms('RTX5090 显存等于 32 GB').numbers.map(number => number.raw), ['32 GB']);
  assert.equal(topicEvidenceMatch('RTX 5090 D has 32 GB video memory.', 'RTX5090 显存等于 32 GB'), false);
  assert.equal(topicEvidenceMatch('RTX 5090 mobile has 32 GB video memory.', 'RTX5090 显存等于 32 GB'), false);
  assert.equal(topicEvidenceMatch('RTX5090 has 32 GB video memory.', 'RTX5090 显存等于 32 GB'), true);

  for (const name of ['ganBreakdown', 'rtxMemory']) {
    const testCase = officialAiAcceptanceCases[name];
    await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async calls => {
      const report = await searchPrimarySources({ question: testCase.question, ...testCase.input }, { searchConfig: configFor('keenable') });
      const queries = calls.filter(call => new URL(call.url).hostname === 'api.keenable.ai').map(call => JSON.parse(call.init.body).query);
      assert.ok(queries.includes(testCase.question));
      assert.equal(report.comparison.status, 'match');
      assert.equal(report.verdict, '已证实');
      if (name === 'ganBreakdown') {
        assert.ok(queries.some(query => query.includes('氮化镓') && query.includes('3.3 MV/cm')));
        assert.equal(report.comparison.actual.raw, '3.3 MV/cm');
      } else {
        assert.ok(queries.some(query => query.includes('RTX5090') && query.includes('32 GB')));
        assert.deepEqual(report.evidence.filter(item => item.supports === 'direct').map(item => item.url), ['https://www.nvidia.com/rtx-5090']);
        assert.equal(report.comparison.actual.raw, '32 GB');
      }
    }));
  }
});

test('Actual provider queries preserve paper, statistics and official technical constraints', async () => {
  const cases = [
    { question: 'DOI 10.1234/example《A Complete Paper Title》在 Dataset X 的 BLEU 28.4', scope: 'paper', terms: ['10.1234/example', 'A Complete Paper Title', 'Dataset X', 'BLEU', '28.4'] },
    { question: '国家统计局 2024 年广东省 GDP 134.9 万亿元', scope: 'statistics', terms: ['国家统计局', '广东省', 'GDP', '2024', '134.9 万亿元'] },
    { question: 'OpenAI Realtime API v2 2026-11-28 官方文档', scope: 'tech', terms: ['OpenAI', 'Realtime API', 'v2', '2026-11-28'] },
  ];
  const config = normalizeSearchConfig({ freeSources: false, providers: { tavily: { enabled: true, key: 'test-key' } }, order: ['tavily'] });
  for (const item of cases) {
    await withFetch((url, init) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.tavily.com') return json({ results: [] });
      throw new Error(`Unexpected URL ${url}`);
    }, async calls => {
      await searchPrimarySources({ question: item.question, scope: item.scope }, { searchConfig: config });
      const queries = calls.map(call => JSON.parse(call.init.body).query);
      assert.ok(queries.some(query => item.terms.every(term => query.includes(term))), queries);
    });
  }
});

test('comparable metric conflicts require an explicit comparison and aligned metric', () => {
  const docs = [
    { finalUrl: 'https://openai.com/a', title: 'A', sourceKind: 'primary', access: 'full_text', windows: [{ text: 'median 90% accuracy on ToolBench benchmark, batch size 1.', locator: '正文第1段' }] },
    { finalUrl: 'https://anthropic.com/b', title: 'B', sourceKind: 'primary', access: 'full_text', windows: [{ text: 'median 80% accuracy on ToolBench benchmark, batch size 1.', locator: '正文第1段' }] },
  ];
  assert.equal(detectComparableMetricConflict(docs, '汇总 OpenAI 和 Anthropic 官方公告'), null);
  assert.equal(detectComparableMetricConflict(docs, '核对 OpenAI 和 Anthropic 官方公告中的准确率是否一致')?.b.raw, '80%');
  const incomparable = [
    { finalUrl: 'https://openai.com/a', title: 'A', sourceKind: 'primary', access: 'full_text', windows: [{ text: 'Latency is 320 milliseconds.', locator: '正文第1段' }] },
    { finalUrl: 'https://anthropic.com/b', title: 'B', sourceKind: 'primary', access: 'full_text', windows: [{ text: 'Price is 0.02 dollars.', locator: '正文第1段' }] },
  ];
  assert.equal(detectComparableMetricConflict(incomparable, '对比 OpenAI 和 Anthropic 官方公告'), null);
});

test('Express bounds a single HTML fetch to eight seconds and aborts the request', async t => {
  const previousLookup = dns.lookup;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await withFetch((url, init = {}) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /');
      assert.equal(parsed.pathname, '/slow');
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    }, async () => {
      const pending = fetchDocument('https://slow.example/slow');
      await new Promise(setImmediate);
      t.mock.timers.tick(8000);
      const doc = await pending;
      assert.equal(doc.access, 'failed');
      assert.match(doc.error, /abort|aborted/i);
    });
  } finally {
    dns.lookup = previousLookup;
    t.mock.timers.reset();
  }
});

test('Express agent forces verification, repairs null arguments and locks explicit scope and dates on both chat routes', async () => {
  const previousLookup = dns.lookup;
  const originalFetch = globalThis.fetch;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const app = express();
  app.use(express.json());
  mountChatRoutes(app);
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const path of ['/api/chat', '/api/chat/stream']) {
      const requests = [];
      let llmCalls = 0;
      await withFetch((url, init = {}) => {
        const parsed = new URL(url);
        if (parsed.hostname === 'llm.example' && parsed.pathname === '/v1/chat/completions') {
          requests.push(JSON.parse(init.body));
          llmCalls++;
          if (llmCalls === 1) return json({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [
            { id: 'invalid', type: 'function', function: { name: 'search_primary_sources', arguments: 'null' } },
          ] } }] });
          if (llmCalls === 2) return json({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [
            { id: 'valid', type: 'function', function: { name: 'search_primary_sources', arguments: JSON.stringify({ question: 'mock official documentation', scope: 'all', date_from: '1900-01-01', date_to: '1900-01-02' }) } },
          ] } }] });
          return json({ choices: [{ message: { role: 'assistant', content: '模拟模型综合完成。[1]' } }] });
        }
        if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: 'Mock documentation', url: 'https://docs.example/guide', snippet: 'mock official documentation' }] });
        if (parsed.hostname === 'docs.example' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /');
        if (parsed.hostname === 'docs.example') return new Response(`<html><head><meta property="article:published_time" content="2026-01-15"></head><body><article>${'Mock official documentation for the requested product version and API behavior. '.repeat(20)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
        throw new Error(`Unexpected URL ${url}`);
      }, async () => {
        const response = await originalFetch(base + path, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            messages: [{ role: 'user', content: '查证该产品的最新官方文档' }],
            llm: { baseUrl: 'https://llm.example/v1', apiKey: 'browser-key', model: 'mock' },
            scope: 'tech', date_from: '2026-01-01', date_to: '2026-01-31', date_constraint_source: 'explicit',
            search: { providers: { keenable: { enabled: true } } },
          }),
        });
        const text = await response.text();
        const output = path.endsWith('/stream') ? JSON.parse(text.split('event: answer\ndata: ')[1]) : JSON.parse(text);
        assert.equal(requests[0].tool_choice.type, 'function');
        assert.equal(requests[1].tool_choice, 'auto');
        const toolError = JSON.parse(requests[1].messages.find(message => message.role === 'tool').content);
        assert.equal(toolError.error, 'invalid_arguments');
        assert.match(toolError.message, /普通非 null 对象/);
        assert.equal(output.toolResults.length, 1, text);
        assert.equal(output.toolResults[0].route.scope, 'tech');
        assert.equal(output.toolResults[0].route.date_from, '2026-01-01');
        assert.equal(output.toolResults[0].route.date_to, '2026-01-31');
        assert.equal(output.toolResults[0].route.date_constraint_source, 'explicit');
        assert.equal(output.verification_performed, true);
        if (path.endsWith('/stream')) assert.match(text, /"code":"invalid_arguments"/);
      });
    }
  } finally {
    dns.lookup = previousLookup;
    await new Promise(resolve => server.close(resolve));
  }
});

test('Express labels a verification answer without any tool call as unverified model knowledge', async () => {
  const previousLookup = dns.lookup;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const app = express();
  app.use(express.json());
  mountChatRoutes(app);
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const originalFetch = globalThis.fetch;
  try {
    await withFetch(url => {
      assert.equal(url, 'https://llm.example/v1/chat/completions');
      return json({ choices: [{ message: { role: 'assistant', content: '仅凭既有知识回答。' } }] });
    }, async () => {
      const response = await originalFetch(base + '/api/chat', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: '今天上海下雨吗？' }], llm: { baseUrl: 'https://llm.example/v1', apiKey: 'browser-key', model: 'mock' } }),
      });
      const output = await response.json();
      assert.equal(output.toolResults.length, 0);
      assert.equal(output.verification_attempted, false);
      assert.ok(output.answer.startsWith('【未联网核查】本轮未成功调用检索工具，以下内容仅基于模型既有记忆，**未经一手原文核实**。'), output.answer);
      assert.ok(output.answer.indexOf('【未联网核查】') < output.answer.indexOf('仅凭既有知识回答。'));
    });
  } finally {
    dns.lookup = previousLookup;
    await new Promise(resolve => server.close(resolve));
  }
});

test('Express tool-choice fallbacks send named, required and auto exactly once each', async () => {
  const previousLookup = dns.lookup;
  const originalFetch = globalThis.fetch;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const app = express();
  app.use(express.json());
  mountChatRoutes(app);
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const path of ['/api/chat', '/api/chat/stream']) {
      const choices = [];
      const accepted = [];
      await withFetch((url, init = {}) => {
        assert.equal(url, 'https://llm.example/v1/chat/completions');
        const body = JSON.parse(init.body);
        choices.push(body.tool_choice);
        if (choices.length < 3) return json({ error: { message: 'tool_choice is unsupported' } }, 400);
        accepted.push(body);
        if (choices.length === 3) return json({ choices: [{ message: { role: 'assistant', content: '模型直接回答。' } }] });
        return json({ choices: [{ message: { role: 'assistant', content: '无法联网核查。' } }] });
      }, async () => {
        const response = await originalFetch(base + path, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ messages: [{ role: 'user', content: '今天上海下雨吗？' }], llm: { baseUrl: 'https://llm.example/v1', apiKey: 'browser-key', model: 'mock' } }),
        });
        assert.equal(response.status, 200, await response.text());
      });
      assert.deepEqual(choices.slice(0, 3), [
        { type: 'function', function: { name: 'search_primary_sources' } }, 'required', 'auto',
      ]);
      assert.equal(choices.filter(choice => typeof choice === 'object').length, 1);
      assert.equal(accepted[0].messages.at(-1).role, 'system');
      assert.match(accepted[0].messages.at(-1).content, /必须先调用/);
      assert.match(accepted[1].messages.at(-1).content, /必须立即发起联网核查/);
      assert.equal(choices.filter(choice => choice === 'auto').length, 2);
    }
  } finally {
    dns.lookup = previousLookup;
    await new Promise(resolve => server.close(resolve));
  }
});

test('Express overrides a malicious derived date source and strictly filters explicit dates', async () => {
  const previousLookup = dns.lookup;
  const originalFetch = globalThis.fetch;
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const app = express();
  app.use(express.json());
  mountChatRoutes(app);
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await withFetch((url, init = {}) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'llm.example') {
        const body = JSON.parse(init.body);
        if (!body.messages.some(message => message.role === 'tool')) return json({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [
          { id: 'malicious', type: 'function', function: { name: 'search_primary_sources', arguments: JSON.stringify({ question: '今日金价', date_from: '2026-11-28', date_to: '2026-11-28', date_constraint_source: 'derived' }) } },
        ] } }] });
        return json({ choices: [{ message: { role: 'assistant', content: '未找到当日黄金报价。' } }] });
      }
      if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: '黄金行情', url: 'https://docs.example/gold', snippet: '今日金价' }] });
      if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /');
      if (parsed.hostname === 'docs.example') return new Response('<html><head><meta property="article:published_time" content="2026-11-28"></head><body><article><p>11月27日上海黄金交易所 Au99.99 收盘价为1234.56元/克。</p></article></body></html>', { headers: { 'content-type': 'text/html' } });
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const response = await originalFetch(base + '/api/chat', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '今日金价' }], llm: { baseUrl: 'https://llm.example/v1', apiKey: 'browser-key', model: 'mock' },
          date_from: '2026-11-28', date_to: '2026-11-28', search: { providers: { keenable: { enabled: true } } },
        }),
      });
      const output = await response.json();
      assert.equal(response.status, 200, JSON.stringify(output));
      assert.equal(output.toolResults.length, 1);
      assert.equal(output.toolResults[0].route.date_constraint_source, 'explicit');
      assert.equal(output.toolResults[0].route.date_from, '2026-11-28');
      assert.equal(output.toolResults[0].route.date_to, '2026-11-28');
      assert.deepEqual(output.toolResults[0].numeric_findings, []);
    });
  } finally {
    dns.lookup = previousLookup;
    await new Promise(resolve => server.close(resolve));
  }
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
