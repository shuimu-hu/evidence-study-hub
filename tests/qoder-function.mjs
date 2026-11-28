import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';

globalThis.Deno = { resolveDns: host => dns.lookup(host, { all: false }).then(record => [record.address]) };
const { handle, needsPrimaryVerification, parseToolArguments, applyToolDefaults } = await import('../functions/index.ts');
const { needsPrimaryVerification: expressNeedsPrimaryVerification, applyToolDefaults: expressApplyToolDefaults } = await import('../server/chat.js');
const { validatePublicUrl, todayInShanghai } = await import('../functions/shared/http.js');
import { officialAiAcceptanceCases, officialCaseResults, officialCaseHtml } from './official-ai-cases.js';
const json = (data, status = 200, type = 'application/json') => new Response(JSON.stringify(data), { status, headers: { 'content-type': type } });
const request = (path, body, extra = {}) => new Request(`https://site.example.com/functions/v1/app${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', origin: 'https://site.example.com', ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function withFetch(mock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => mock(String(input instanceof URL ? input.href : typeof input === 'string' ? input : input.url), init);
  try { return await run(); }
  finally { globalThis.fetch = original; }
}

test('Qoder Function handles physical prefix, health and method rejection', async () => {
  const health = await handle(request('/api/health'));
  assert.equal(health.status, 200);
  assert.equal((await health.json()).runtime, 'qoder-function');
  const wrongMethod = await handle(new Request('https://site.example.com/functions/v1/physical/api/health', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://site.example.com' }, body: '{}' }));
  assert.equal(wrongMethod.status, 405, await wrongMethod.text());
  const denied = await handle(request('/api/health', undefined, { origin: 'https://other.example.com' }));
  assert.equal(denied.status, 403);
});

test('Qoder Function exposes provider test and raw search routes', async () => {
  await withFetch(url => {
    assert.equal(url, 'https://api.tavily.com/search');
    return json({ results: [{ title: 'Result', url: 'https://example.org', content: 'snippet' }] });
  }, async () => {
    const response = await handle(request('/api/search/test', { provider: 'tavily', config: { key: 'browser-key' } }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).resultCount, 1);
    const search = await handle(request('/api/search', { query: 'test', search: { providers: { tavily: { enabled: true, key: 'browser-key' } } } }));
    assert.equal((await search.json()).results[0].provider, 'tavily');
  });
});

test('Qoder Function supports keyless Keenable provider tests and search', async () => {
  await withFetch(url => {
    assert.equal(url, 'https://api.keenable.ai/v1/search/public');
    return json({ results: [{ title: 'Public result', url: 'https://example.org', snippet: 'snippet' }] });
  }, async () => {
    const response = await handle(request('/api/search/test', { provider: 'keenable', config: {} }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).resultCount, 1);
    const search = await handle(request('/api/search', { query: 'test', search: { providers: { keenable: { enabled: true } }, order: ['keenable'] } }));
    assert.equal((await search.json()).results[0].provider, 'keenable');
  });
});

test('Qoder Function prompts autonomous query rewriting and evidence-based answers', async () => {
  const llmRequests = [];
  let llmCalls = 0;
  await withFetch((url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'example.org' && parsed.pathname === '/v1/chat/completions') {
      llmRequests.push(JSON.parse(init.body));
      llmCalls++;
      if (llmCalls === 1) return json({ choices: [{ message: {
        role: 'assistant', content: '', tool_calls: [{ id: 'search-1', type: 'function', function: {
          name: 'search_primary_sources', arguments: JSON.stringify({ question: '官方指南对“每周150分钟”运动建议是什么？', scope: 'all', max_sources: 6 }),
        } }],
      } }] });
      return json({ choices: [{ message: { role: 'assistant', content: '官方指南建议每周至少 150 分钟中等强度运动。[1]' } }] });
    }
    if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: '运动指南', url: 'https://1.1.1.1/guide', snippet: '每周150分钟' }] });
    if (parsed.hostname === '1.1.1.1' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
    if (parsed.hostname === '1.1.1.1') return new Response(`<html><head><meta property="article:published_time" content="${todayInShanghai()}"></head><body><article>${'官方运动指南建议每周至少150分钟中等强度运动。'.repeat(12)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected URL ${url}`);
  }, async () => {
    const response = await handle(request('/api/chat', {
      messages: [{ role: 'user', content: '帮我找最新的官方运动建议，不要只给我结论。' }],
      llm: { baseUrl: 'https://example.org/v1', apiKey: 'browser-key', model: 'mock' },
      search: { providers: { keenable: { enabled: true } } },
    }));
    assert.equal(response.status, 200);
    const output = await response.json();
    assert.equal(output.toolResults.length, 1);
    assert.equal(llmRequests.length, 2);
    assert.equal(llmRequests[0].tool_choice.type, 'function');
    assert.equal(llmRequests[0].tool_choice.function.name, 'search_primary_sources');
    const prompt = llmRequests[0].messages.find(message => message.role === 'system').content;
    assert.match(prompt, /自主检索/);
    assert.match(prompt, /改写为适合搜索引擎/);
    assert.match(prompt, /同一轮发起多个工具调用/);
    assert.match(prompt, /不设固定检索轮数/);
    assert.match(prompt, /持续补检直到证据足以支持回答/);
    assert.doesNotMatch(prompt, /最多进行三轮|最多.{0,8}三轮/);
    assert.match(prompt, /citation_start/);
    assert.match(prompt, /当前日期是 \d{4}-\d{2}-\d{2}/);
    assert.match(prompt, /方括号序号/);
    assert.match(prompt, /不得编造不存在的编号/);
    assert.match(prompt, /英文学术检索词/);
    assert.match(prompt, /OpenAlex、arXiv、PubMed/);
    assert.match(prompt, /参考报价和来源链接/);
    assert.match(prompt, /未查证（仅模型既有知识）/);
    assert.match(llmRequests[0].tools[0].function.parameters.properties.question.description, /自由改写/);
    assert.match(output.answer, /\[1\]/);
  });
});

test('Qoder Function keeps searching beyond three rounds and preserves global citation numbers', async () => {
  const llmRequests = [];
  let llmCalls = 0;
  let resultIndex = 0;
  await withFetch((url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'example.org' && parsed.pathname === '/v1/chat/completions') {
      llmRequests.push(JSON.parse(init.body));
      llmCalls++;
      if (llmCalls <= 4) return json({ choices: [{ message: {
        role: 'assistant', content: '', tool_calls: [{ id: `search-${llmCalls}`, type: 'function', function: {
          name: 'search_primary_sources', arguments: JSON.stringify({ question: `官方运动指南建议每周至少150分钟中等强度运动，检索角度${llmCalls}`, max_sources: 4 }),
        } }],
      } }] });
      return json({ choices: [{ message: { role: 'assistant', content: '多个角度均支持每周至少150分钟中等强度运动。[1][2][3][4]' } }] });
    }
    if (parsed.hostname === 'api.keenable.ai') {
      resultIndex++;
      return json({ results: [{ title: `运动指南 ${resultIndex}`, url: `https://1.1.1.1/guide-${resultIndex}`, snippet: '每周150分钟' }] });
    }
    if (parsed.hostname === '1.1.1.1' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
    if (parsed.hostname === '1.1.1.1') return new Response(`<html><head><meta property="article:published_time" content="${todayInShanghai()}"></head><body><article>${'官方运动指南建议每周至少150分钟中等强度运动。'.repeat(12)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected URL ${url}`);
  }, async () => {
    const response = await handle(request('/api/chat', {
      messages: [{ role: 'user', content: '从不同角度查证官方运动建议。' }],
      date_to: '2026-12-31',
      llm: { baseUrl: 'https://example.org/v1', apiKey: 'browser-key', model: 'mock' },
      search: { providers: { keenable: { enabled: true } } },
    }));
    const output = await response.json();
    assert.equal(response.status, 200);
    assert.equal(output.toolResults.length, 4);
    assert.equal(output.toolResults.every(report => report.route.date_to === '2026-12-31'), true);
    assert.equal(output.iterations, 5);
    assert.equal(llmRequests[4].tool_choice, 'auto');
    assert.ok(llmRequests[4].tools);
    const reports = llmRequests[4].messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
    let expectedStart = 1;
    const citationStarts = reports.map(report => {
      assert.equal(report.citation_start, expectedStart);
      assert.equal(report.citation_end, expectedStart + report.evidence.length - 1);
      expectedStart += report.evidence.length;
      return report.citation_start;
    });
    assert.ok(citationStarts.every((start, index) => index === 0 || start > citationStarts[index - 1]));
  });
});

test('Qoder Function skips duplicate searches and synthesizes after no new evidence', async () => {
  const llmRequests = [];
  let llmCalls = 0;
  await withFetch((url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'example.org' && parsed.pathname === '/v1/chat/completions') {
      llmRequests.push(JSON.parse(init.body));
      llmCalls++;
      if (llmCalls <= 3) return json({ choices: [{ message: {
        role: 'assistant', content: '', tool_calls: [{ id: `repeat-${llmCalls}`, type: 'function', function: {
          name: 'search_primary_sources', arguments: JSON.stringify({ question: '官方运动指南建议每周至少150分钟中等强度运动', max_sources: 4 }),
        } }],
      } }] });
      return json({ choices: [{ message: { role: 'assistant', content: '官方指南建议每周至少150分钟中等强度运动。[1]' } }] });
    }
    if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: '运动指南', url: 'https://1.1.1.1/guide', snippet: '每周150分钟' }] });
    if (parsed.hostname === '1.1.1.1' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
    if (parsed.hostname === '1.1.1.1') return new Response(`<html><head><meta property="article:published_time" content="${todayInShanghai()}"></head><body><article>${'官方运动指南建议每周至少150分钟中等强度运动。'.repeat(12)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected URL ${url}`);
  }, async () => {
    const response = await handle(request('/api/chat', {
      messages: [{ role: 'user', content: '查证官方运动建议。' }],
      llm: { baseUrl: 'https://example.org/v1', apiKey: 'browser-key', model: 'mock' },
      search: { providers: { keenable: { enabled: true } } },
    }));
    const output = await response.json();
    assert.equal(response.status, 200);
    assert.equal(output.toolResults.length, 1);
    assert.equal(output.iterations, 4);
    assert.equal(llmRequests[3].tool_choice, 'none');
    const toolMessages = llmRequests[3].messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
    assert.equal(toolMessages.filter(message => message.skipped && message.reason === 'duplicate_query').length, 2);
    assert.match(output.answer, /\[1\]/);
  });
});

test('Qoder Function blocks private SearXNG targets before fetch', async () => {
  let called = false;
  await withFetch(() => { called = true; return json({}); }, async () => {
    const response = await handle(request('/api/search/test', { provider: 'searx', config: { url: 'https://127.0.0.1' } }));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'provider_invalid_config');
    assert.equal(called, false);
  });
});

test('Qoder Function rejects private AAAA records before fetch', async () => {
  const previousResolveDns = globalThis.Deno.resolveDns;
  globalThis.Deno.resolveDns = async (host, type) => type === 'AAAA' ? ['::1'] : ['93.184.216.34'];
  let called = false;
  try {
    await withFetch(() => { called = true; return json({}); }, async () => {
      await assert.rejects(validatePublicUrl('https://rebind.example'), /内网/);
      assert.equal(called, false);
    });
  } finally {
    globalThis.Deno.resolveDns = previousResolveDns;
  }
});

test('both agent runtimes classify verification intent and validate repairable arguments consistently', () => {
  for (const text of ['查证最新论文', '这家公司的最新版本是什么', '今日金价是80吗', '请给出处', 'What is the latest price?', '今天上海下雨吗？', '现在的天气如何？', '目前的情况怎么样？', '近期有什么变化？', '实时汇率是多少？']) {
    assert.equal(needsPrimaryVerification(text), true, text);
    assert.equal(expressNeedsPrimaryVerification(text), true, text);
  }
  for (const text of ['你好', '帮我把这段中文改写成英文', '请修改这个函数', '计算 2 + 2', '推导：证明勾股定理']) {
    assert.equal(needsPrimaryVerification(text), false, text);
    assert.equal(expressNeedsPrimaryVerification(text), false, text);
  }
  for (const raw of ['null', '[]', '{bad', '{}', '{"question":"  "}', '{"question":"查询","language":"fr"}', '{"question":"查询","scope":"news"}', '{"question":"查询","date_from":"2026-02-30"}']) {
    assert.match(parseToolArguments(raw).error || '', /question|language|scope|date_from|JSON|对象/, raw);
  }
  const args = applyToolDefaults({ question: '查询', scope: 'all', date_from: '1900-01-01', date_to: '1900-01-02', language: 'en' }, {
    scope: 'tech', date_from: '2026-01-01', date_to: '2026-01-31', date_constraint_source: 'explicit',
  });
  assert.deepEqual(args, { question: '查询', scope: 'tech', date_from: '2026-01-01', date_to: '2026-01-31', language: 'en', date_constraint_source: 'explicit' });
  for (const apply of [applyToolDefaults, expressApplyToolDefaults]) {
    for (const defaults of [
      { date_from: '2026-11-28', date_to: '2026-11-28' },
      { date_from: '2026-11-28', date_to: '2026-11-28', date_constraint_source: 'explicit' },
      { date_from: '2026-11-28' },
      { date_to: '2026-11-28' },
    ]) {
      const locked = apply({ question: '查询', date_constraint_source: 'derived', date_from: '2026-11-01', date_to: '2026-11-30' }, defaults);
      assert.equal(locked.date_constraint_source, 'explicit', JSON.stringify(defaults));
      assert.equal(locked.date_from, defaults.date_from);
      assert.equal(locked.date_to, defaults.date_to);
    }
    const derived = apply({ question: '查询', date_constraint_source: 'derived' }, { date_from: '2026-11-28', date_to: '2026-11-28', date_constraint_source: 'derived' });
    assert.equal(derived.date_constraint_source, 'derived');
  }
});

test('Qoder Function marks a zero-tool verification answer as model knowledge only', async () => {
  const requests = [];
  await withFetch((url, init = {}) => {
    if (url === 'https://1.1.1.1/v1/chat/completions') {
      requests.push(JSON.parse(init.body));
      return json({ choices: [{ message: { role: 'assistant', content: '模型既有知识给出的未查证回答。' } }] });
    }
    throw new Error(`Unexpected URL ${url}`);
  }, async () => {
    const response = await handle(request('/api/chat', {
      messages: [{ role: 'user', content: '查证这款产品的最新版本' }],
      llm: { baseUrl: 'https://1.1.1.1/v1', apiKey: 'browser-key', model: 'mock' },
    }));
    const output = await response.json();
    assert.equal(response.status, 200);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].tool_choice.type, 'function');
    assert.equal(requests[1].tool_choice, 'auto');
    assert.match(requests[1].messages.at(-1).content, /必须立即发起联网核查/);
    assert.equal(output.toolResults.length, 0);
    assert.equal(output.verification_attempted, false);
    assert.ok(output.answer.startsWith('【未联网核查】本轮未成功调用检索工具，以下内容仅基于模型既有记忆，**未经一手原文核实**。'), output.answer);
    assert.ok(output.answer.indexOf('【未联网核查】') < output.answer.indexOf('模型既有知识给出的未查证回答。'));
  });
});

test('Qoder Function falls back from named tool choice and repairs invalid arguments while locking user filters', async () => {
  const requests = [];
  let llmCalls = 0;
  await withFetch((url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === '1.1.1.1' && parsed.pathname === '/v1/chat/completions') {
      requests.push(JSON.parse(init.body));
      llmCalls++;
      if (llmCalls <= 2) return json({ error: { message: 'tool_choice is unsupported' } }, 400);
      if (llmCalls === 3) return json({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [
        { id: 'null-args', type: 'function', function: { name: 'search_primary_sources', arguments: 'null' } },
        { id: 'bad-json', type: 'function', function: { name: 'search_primary_sources', arguments: '{bad' } },
        { id: 'empty-question', type: 'function', function: { name: 'search_primary_sources', arguments: '{"question":" "}' } },
      ] } }] });
      if (llmCalls === 4) return json({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [
        { id: 'fixed', type: 'function', function: { name: 'search_primary_sources', arguments: JSON.stringify({ question: 'Fetch API official documentation', scope: 'all', date_from: '1900-01-01', date_to: '1900-01-02' }) } },
      ] } }] });
      return json({ choices: [{ message: { role: 'assistant', content: '已从技术文档核实。[1]' } }] });
    }
    if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: 'Fetch API', url: 'https://1.1.1.1/fetch', snippet: 'Fetch API documentation' }] });
    if (parsed.hostname === '1.1.1.1' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /');
    if (parsed.hostname === '1.1.1.1') return new Response(`<html><head><meta property="article:published_time" content="2026-01-15"></head><body><article>${'Fetch API official browser documentation and compatibility details. '.repeat(20)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected URL ${url}`);
  }, async () => {
    const response = await handle(request('/api/chat/stream', {
      messages: [{ role: 'user', content: '查证 Fetch API 最新官方文档' }],
      llm: { baseUrl: 'https://1.1.1.1/v1', apiKey: 'browser-key', model: 'mock' },
      scope: 'tech', date_from: '2026-01-01', date_to: '2026-01-31', date_constraint_source: 'explicit',
      search: { providers: { keenable: { enabled: true } } },
    }));
    const text = await response.text();
    assert.ok(text.includes('event: answer'), text);
    const answer = JSON.parse(text.split('event: answer\ndata: ')[1]);
    assert.equal(requests[0].tool_choice.type, 'function');
    assert.equal(requests[1].tool_choice, 'required');
    assert.equal(requests[2].tool_choice, 'auto');
    assert.match(requests[2].messages.at(-1).content, /必须先调用/);
    const errors = requests[3].messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
    assert.equal(errors.length, 3);
    assert.ok(errors.every(error => error.error === 'invalid_arguments' && /question/.test(error.message)));
    const repaired = requests[4].messages.filter(message => message.role === 'tool').at(-1);
    assert.equal(repaired.tool_call_id, 'fixed');
    assert.equal(answer.toolResults.length, 1);
    assert.equal(answer.toolResults[0].route.type, 'tech');
    assert.equal(answer.toolResults[0].route.scope, 'tech');
    assert.equal(answer.toolResults[0].route.date_from, '2026-01-01');
    assert.equal(answer.toolResults[0].route.date_to, '2026-01-31');
    assert.equal(answer.toolResults[0].route.date_constraint_source, 'explicit');
    assert.equal(answer.verification_performed, true);
    assert.equal((text.match(/"code":"invalid_arguments"/g) || []).length, 3);
    assert.match(text, /tool_choice_fallback/);
    assert.doesNotMatch(text, /未发起联网核查/);
  });
});

const Q_OFFICIAL_AI = '今日 AI 最新进展，重点检索 OpenAI、Anthropic 官方公告';
const officialAiSearch = { providers: { keenable: { enabled: true } }, order: ['keenable'] };

test('Qoder Function plans both official AI publishers and reads their originals first', async () => {
  const previousResolveDns = globalThis.Deno.resolveDns;
  globalThis.Deno.resolveDns = async () => ['93.184.216.34'];
  const queries = [];
  const fetchedHosts = [];
  try {
    await withFetch((url, init = {}) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.keenable.ai') {
        const query = JSON.parse(init.body).query;
        queries.push(query);
        const results = query.includes('site:openai.com')
          ? [
            { title: '二手转载', url: 'https://news.example.org/repost', snippet: 'OpenAI Anthropic 最新进展' },
            { title: 'OpenAI 官方公告', url: 'https://help.openai.com/news', snippet: 'OpenAI 官方公告' },
          ]
          : [
            { title: '冒名域名', url: 'https://anthropic.com.example.org/fake', snippet: 'Anthropic 官方公告' },
            { title: 'Anthropic 官方公告', url: 'https://www.anthropic.com/news', snippet: 'Anthropic 官方公告' },
          ];
        return json({ results });
      }
      if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (['help.openai.com', 'www.anthropic.com'].includes(parsed.hostname)) {
        fetchedHosts.push(parsed.hostname);
        const name = parsed.hostname.includes('anthropic') ? 'Anthropic' : 'OpenAI';
        return new Response(`<html><head><meta property="article:published_time" content="${todayInShanghai()}"></head><body><article><p>${`${name} OpenAI Anthropic 官方公告 AI 最新进展。`.repeat(30)}</p></article></body></html>`, { headers: { 'content-type': 'text/html' } });
      }
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const response = await handle(request('/api/primary-sources', { question: Q_OFFICIAL_AI, max_sources: 2, search: officialAiSearch }));
      const report = await response.json();
      assert.equal(response.status, 200);
      assert.equal(report.route.type, 'tech');
      assert.deepEqual(report.route.official_publishers, ['OpenAI', 'Anthropic']);
      assert.deepEqual(queries, [
        'OpenAI AI 最新进展 官方公告 site:openai.com',
        'Anthropic AI 最新进展 官方公告 site:anthropic.com',
      ]);
      assert.deepEqual(fetchedHosts.sort(), ['help.openai.com', 'www.anthropic.com']);
      assert.equal(report.access.full_text, 2);
      assert.equal(report.evidence.length, 2);
      assert.equal(report.evidence.every(item => item.supports === 'direct' && item.source_kind === 'primary'), true);
      assert.equal(report.evidence.some(item => item.url.includes('example.org')), false);
    });
  } finally {
    globalThis.Deno.resolveDns = previousResolveDns;
  }
});

async function withOfficialDns(run) {
  const previousResolveDns = globalThis.Deno.resolveDns;
  globalThis.Deno.resolveDns = async () => ['93.184.216.34'];
  try { return await run(); }
  finally { globalThis.Deno.resolveDns = previousResolveDns; }
}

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

test('Qoder Function preserves Realtime API topic and treats out-of-range or undated pages as supplemental', async () => {
  const testCase = officialAiAcceptanceCases.topicTerms;
  await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
    const response = await handle(request('/api/primary-sources', { question: testCase.question, ...testCase.input, search: officialAiSearch }));
    const report = await response.json();
    const queries = report.search_log.filter(entry => entry.source === 'keenable' && entry.query).map(entry => entry.query);
    assert.equal(response.status, 200);
    assert.equal(queries.length, 2);
    assert.ok(queries.every(query => query.includes('Realtime API') && query.includes('2020') && query.includes('使用条款')));
    assert.deepEqual(report.evidence.filter(item => item.supports === 'direct').map(item => item.url), ['https://openai.com/index/realtime-api']);
    assert.ok(report.evidence.some(item => item.url.includes('realtime-api-2019') && item.supports === 'partial' && item.date_status === 'outside_range'));
    assert.ok(report.evidence.some(item => item.url === 'https://www.anthropic.com/news/realtime-api' && item.supports === 'partial' && item.date_status === 'unknown'));
    assert.equal(report.verdict, '部分证实');
  }));
});

test('Qoder Function summarizes incomparable announcement numbers without declaring a conflict', async () => {
  const testCase = officialAiAcceptanceCases.incomparable;
  await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
    const response = await handle(request('/api/primary-sources', { question: testCase.question, ...testCase.input, search: officialAiSearch }));
    const report = await response.json();
    assert.equal(response.status, 200);
    assert.equal(report.evidence.filter(item => item.supports === 'direct').length, 2);
    assert.equal(report.verdict, '已证实');
    assert.equal(report.verdict_notes.some(note => note.includes('不同数值')), false);
  }));
});

test('Qoder Function returns the same gold quote comparison and rejects substring matching', async () => {
  for (const [name, expected] of [['goldMismatch', 'mismatch'], ['goldSubstring', 'mismatch'], ['goldAmbiguous', 'ambiguous']]) {
    const testCase = officialAiAcceptanceCases[name];
    await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
      const response = await handle(request('/api/primary-sources', { question: testCase.question, ...testCase.input, search: officialAiSearch }));
      const report = await response.json();
      assert.equal(response.status, 200, `${name}: ${JSON.stringify(report)}`);
      assert.equal(report.comparison.status, expected);
      if (name === 'goldMismatch') {
        assert.equal(report.comparison.claimed.raw, '80 元/克');
        assert.equal(report.comparison.actual.raw, '82 元/克');
        assert.equal(report.comparison.date, '2026-11-27');
        assert.equal(report.verdict, '未证实');
        assert.ok(report.evidence.some(item => item.quote.includes('82 元/克')));
      } else if (name === 'goldSubstring') {
        assert.equal(report.comparison.actual.raw, '128.4 元/克');
        assert.equal(report.verdict, '未证实');
      } else {
        assert.equal(report.comparison.actual, null);
        assert.equal(report.verdict, '未证实');
        assert.ok(report.numeric_findings.some(item => item.raw === '82元/克' && item.url.includes('sge.com.cn')), JSON.stringify(report.numeric_findings));
        assert.match(report.conclusion, /参考报价/);
        assert.ok(report.gaps.some(gap => gap.includes('缺少具体品种')));
        assert.ok(report.gaps.some(gap => gap.includes('缺少单位')));
      }
    }));
  }
});

test('Qoder Function rejects unrelated terms and navigation as direct Realtime API evidence', async () => {
  const testCase = officialAiAcceptanceCases.realtimeTopic;
  await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
    const response = await handle(request('/api/primary-sources', { question: testCase.question, ...testCase.input, search: officialAiSearch }));
    const report = await response.json();
    assert.deepEqual(report.evidence.filter(item => item.supports === 'direct').map(item => item.url), ['https://openai.com/index/realtime-api-announcement']);
    assert.equal(report.publisher_coverage[0].covered, true);
    assert.equal(report.verdict, '已证实');
  }));
});

test('Qoder Function aligns latency scope before declaring a source conflict', async () => {
  for (const [name, expected] of [['latencyIncomparable', '已证实'], ['latencyConflict', '来源冲突']]) {
    const testCase = officialAiAcceptanceCases[name];
    await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
      const response = await handle(request('/api/primary-sources', { question: testCase.question, ...testCase.input, search: officialAiSearch }));
      const report = await response.json();
      assert.equal(report.verdict, expected);
      assert.equal(report.evidence.filter(item => item.supports === 'direct').length, 2);
      if (expected === '来源冲突') assert.equal(report.conflict.sources.length, 2);
      else {
        assert.equal(report.conflict, null);
        assert.ok(report.gaps.some(gap => gap.includes('统计口径不同')));
      }
    }));
  }
});

test('Qoder Function today evidence uses page dates and actual publisher topic coverage', async () => {
  const testCase = officialAiAcceptanceCases.todayAi;
  await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
    const response = await handle(request('/api/primary-sources', { question: testCase.question, ...testCase.input, search: officialAiSearch }));
    const report = await response.json();
    assert.deepEqual(report.route.date_from, report.route.date_to);
    assert.equal(report.publisher_coverage.every(item => item.covered), true);
    assert.equal(report.verdict, '已证实');
    assert.ok(report.evidence.some(item => item.url.endsWith('/old') && item.date_status === 'outside_range' && item.supports === 'partial'));
    assert.ok(report.evidence.some(item => item.url.endsWith('/undated') && item.date_status === 'unknown' && item.supports === 'partial'));
    assert.match(report.conclusion, /OpenAI/);
    assert.match(report.conclusion, /Anthropic/);
    assert.doesNotMatch(report.conclusion, /核实.*8|载明.*8/);
  }));
});

test('Qoder Function keeps raw dictionary-free queries and exact product variants', async () => {
  for (const name of ['ganBreakdown', 'rtxMemory']) {
    const testCase = officialAiAcceptanceCases[name];
    await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
      const response = await handle(request('/api/primary-sources', { question: testCase.question, ...testCase.input, search: officialAiSearch }));
      const report = await response.json();
      assert.equal(response.status, 200);
      assert.ok(report.search_log.some(entry => entry.source === 'keenable' && entry.query === testCase.question));
      assert.equal(report.comparison.status, 'match');
      assert.equal(report.verdict, '已证实');
      if (name === 'rtxMemory') {
        assert.deepEqual(report.evidence.filter(item => item.supports === 'direct').map(item => item.url), ['https://www.nvidia.com/rtx-5090']);
        assert.equal(report.comparison.claimed.raw, '32 GB');
        assert.equal(report.comparison.actual.raw, '32 GB');
      } else {
        assert.equal(report.comparison.actual.raw, '3.3 MV/cm');
      }
    }));
  }
});

test('Qoder Function keeps the other publisher result when one official query is rate limited', async () => {
  const testCase = officialAiAcceptanceCases.partialRateLimit;
  await withOfficialDns(() => withFetch(officialCaseFetch(testCase), async () => {
    const response = await handle(request('/api/primary-sources', { question: testCase.question, ...testCase.input, search: officialAiSearch }));
    const report = await response.json();
    const queries = report.search_log.filter(entry => entry.source === 'keenable' && entry.query).map(entry => entry.query);
    assert.equal(response.status, 200);
    assert.equal(queries.length, 2);
    assert.deepEqual(report.evidence.filter(item => item.supports === 'direct').map(item => item.url), ['https://www.anthropic.com/news/realtime-update']);
    assert.equal(report.verdict, '部分证实');
    assert.ok(report.gaps.some(gap => gap.includes('OpenAI 官网') && gap.includes('检索失败')));
  }));
});

test('Qoder Function keeps real regulation announcements on the regulation route', async () => {
  await withFetch(url => {
    const parsed = new URL(url);
    if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: '法规公告', url: 'https://1.1.1.1/regulation', snippet: '法规公告' }] });
    if (parsed.hostname === '1.1.1.1' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
    if (parsed.hostname === '1.1.1.1') return new Response(`<html><body><article>${'生成式人工智能服务管理暂行办法公告原文。'.repeat(30)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected URL ${url}`);
  }, async () => {
    const response = await handle(request('/api/primary-sources', {
      question: '国家互联网信息办公室关于生成式人工智能服务管理暂行办法的公告',
      search: officialAiSearch,
    }));
    const report = await response.json();
    assert.equal(report.route.type, 'regulation');
    assert.deepEqual(report.route.official_publishers, []);
  });
});

test('Qoder Function explicit scope takes priority over official publisher queries', async () => {
  const queries = [];
  await withFetch((url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'api.keenable.ai') {
      queries.push(JSON.parse(init.body).query);
      return json({ results: [{ title: '统计候选', url: 'https://1.1.1.1/statistics', snippet: '统计候选' }] });
    }
    if (parsed.hostname === '1.1.1.1' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
    if (parsed.hostname === '1.1.1.1') return new Response(`<html><body><article>${'官方统计候选页面正文。'.repeat(30)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected URL ${url}`);
  }, async () => {
    const response = await handle(request('/api/primary-sources', { question: Q_OFFICIAL_AI, scope: 'statistics', search: { ...officialAiSearch, freeSources: false } }));
    const report = await response.json();
    assert.equal(report.route.type, 'statistics');
    assert.deepEqual(report.route.official_publishers, []);
    assert.deepEqual(queries, [Q_OFFICIAL_AI]);
  });
});

test('Qoder Function reports unreadable official AI sources without citing search snippets', async () => {
  const previousResolveDns = globalThis.Deno.resolveDns;
  globalThis.Deno.resolveDns = async () => ['93.184.216.34'];
  try {
    await withFetch((url, init = {}) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.keenable.ai') {
        const query = JSON.parse(init.body).query;
        const publisher = query.includes('site:openai.com') ? 'openai.com' : 'anthropic.com';
        return json({ results: [{ title: `${publisher} 官方公告`, url: `https://${publisher}/news`, snippet: '搜索片段不得作为引用' }] });
      }
      if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (['openai.com', 'anthropic.com'].includes(parsed.hostname)) return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const response = await handle(request('/api/primary-sources', { question: Q_OFFICIAL_AI, max_sources: 2, search: officialAiSearch }));
      const report = await response.json();
      assert.equal(report.verdict, '未证实');
      assert.equal(report.access.failed, 2);
      assert.deepEqual(report.evidence, []);
      assert.equal(report.gaps.some(gap => gap.includes('OpenAI 官网')), true);
      assert.equal(report.gaps.some(gap => gap.includes('Anthropic 官网')), true);
      assert.equal(JSON.stringify(report.evidence).includes('搜索片段不得作为引用'), false);
    });
  } finally {
    globalThis.Deno.resolveDns = previousResolveDns;
  }
});

test('Qoder Function rechecks official ownership after redirects before citing text', async () => {
  const previousResolveDns = globalThis.Deno.resolveDns;
  globalThis.Deno.resolveDns = async () => ['93.184.216.34'];
  try {
    await withFetch((url, init = {}) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.keenable.ai') {
        const query = JSON.parse(init.body).query;
        return json({ results: [query.includes('site:openai.com')
          ? { title: 'OpenAI redirect', url: 'https://openai.com/start', snippet: 'OpenAI' }
          : { title: 'Anthropic redirect', url: 'https://www.anthropic.com/start', snippet: 'Anthropic' }] });
      }
      if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'openai.com' && parsed.pathname === '/start') return new Response(null, { status: 302, headers: { location: 'https://openai.com.example.org/final' } });
      if (parsed.hostname === 'www.anthropic.com' && parsed.pathname === '/start') return new Response(null, { status: 302, headers: { location: 'https://anthropic.com/news' } });
      if (['openai.com.example.org', 'anthropic.com'].includes(parsed.hostname)) return new Response(`<html><head><meta property="article:published_time" content="${todayInShanghai()}"></head><body><article>${'OpenAI Anthropic official announcement with readable original text. '.repeat(30)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const response = await handle(request('/api/primary-sources', { question: Q_OFFICIAL_AI, max_sources: 2, search: officialAiSearch }));
      const report = await response.json();
      assert.equal(report.access.full_text, 2);
      assert.equal(report.evidence.length, 1);
      assert.equal(report.evidence[0].url, 'https://anthropic.com/news');
      assert.equal(report.evidence[0].source_kind, 'primary');
      assert.equal(report.evidence[0].supports, 'direct');
      assert.equal(report.gaps.some(gap => gap.includes('OpenAI 官网')), true);
      assert.equal(report.merged_sources.some(source => source.canonicalUrl === 'https://openai.com.example.org/final'), true);
    });
  } finally {
    globalThis.Deno.resolveDns = previousResolveDns;
  }
});

test('Qoder Function unconfigured general search streams setup error', async () => {
  const response = await handle(request('/api/primary-sources/stream', { question: '今天有什么重要科技新闻？' }));
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.match(text, /event: error/);
  assert.match(text, /search_not_configured/);
});

test('Qoder Function reads free academic source and matches HTML evidence', async () => {
  await withFetch(url => {
    const parsed = new URL(url);
    if (parsed.hostname === 'api.openalex.org') return json({ results: [{
      display_name: 'Mock evidence paper', doi: 'https://doi.org/10.1/mock', publication_date: '2017-06-12',
      authorships: [{ author: { display_name: 'Mock Author' } }],
      primary_location: { landing_page_url: 'https://1.1.1.1/paper', source: { display_name: 'Mock Journal' } },
      best_oa_location: { pdf_url: null, landing_page_url: 'https://1.1.1.1/paper' },
      open_access: { is_oa: true, oa_url: 'https://1.1.1.1/paper' }, abstract_inverted_index: null, cited_by_count: 5,
    }] });
    if (parsed.hostname === 'export.arxiv.org') return new Response('<feed></feed>', { headers: { 'content-type': 'application/xml' } });
    if (parsed.hostname === 'api.crossref.org') return json({ message: { items: [] } });
    if (parsed.hostname === '1.1.1.1' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
    if (parsed.hostname === '1.1.1.1') return new Response(`<html><body><article>${'The model achieves 28.4 BLEU on WMT 2014. '.repeat(6)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected URL ${url}`);
  }, async () => {
    const response = await handle(request('/api/primary-sources', { question: '论文模型在 WMT 2014 上是否取得 28.4 BLEU？', scope: 'paper' }));
    assert.equal(response.status, 200);
    const report = await response.json();
    assert.equal(report.verdict, '已证实', JSON.stringify(report, null, 2));
    assert.equal(report.evidence[0].supports, 'direct');
    assert.equal(report.access.full_text, 1);
    assert.match(report.evidence[0].quote, /28\.4 BLEU/);
  });
});

test('Qoder Function uses Jina Reader to extract a PDF after direct parsing is rejected', async () => {
  const previousResolveDns = globalThis.Deno.resolveDns;
  globalThis.Deno.resolveDns = async () => ['93.184.216.34'];
  let jinaCalls = 0;
  try {
    await withFetch(url => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: 'W3C report', url: 'https://www.w3.org/report.pdf', snippet: 'Report' }] });
      if (parsed.hostname === 'www.w3.org' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'www.w3.org') return new Response('%PDF-1.7', { headers: { 'content-type': 'application/pdf' } });
      if (parsed.hostname === 'r.jina.ai') {
        jinaCalls++;
        assert.equal(url, 'https://r.jina.ai/https://www.w3.org/report.pdf');
        return new Response(`Title: W3C report\nMarkdown Content:\n${'The official W3C report states that the model achieves 28.4 BLEU on the benchmark. '.repeat(6)}`, { headers: { 'content-type': 'text/plain' } });
      }
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const response = await handle(request('/api/primary-sources', {
        question: 'W3C 官方 PDF 是否写明模型取得 28.4 BLEU？',
        search: { providers: { keenable: { enabled: true } }, order: ['keenable'], extraction: { jina: { enabled: true } } },
      }));
      assert.equal(response.status, 200);
      const report = await response.json();
      assert.equal(report.verdict, '已证实', JSON.stringify(report, null, 2));
      assert.equal(report.access.full_text, 1);
      assert.match(report.evidence[0].locator, /Jina Reader.*PDF/);
      assert.match(report.evidence[0].quote, /28\.4 BLEU/);
      assert.equal(jinaCalls, 1);
    });
  } finally {
    globalThis.Deno.resolveDns = previousResolveDns;
  }
});

test('Qoder Function gates redirect targets and sends the final URL to Jina', async () => {
  const previousResolveDns = globalThis.Deno.resolveDns;
  globalThis.Deno.resolveDns = async () => ['93.184.216.34'];
  let jinaCalls = 0;
  try {
    await withFetch(url => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: 'Redirected report', url: 'https://www.w3.org/start', snippet: 'Report' }] });
      if (parsed.hostname === 'www.w3.org' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'www.w3.org' && parsed.pathname === '/start') return new Response(null, { status: 302, headers: { location: 'https://www.rfc-editor.org/final/report.pdf' } });
      if (parsed.hostname === 'www.rfc-editor.org' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'www.rfc-editor.org' && parsed.pathname === '/final/report.pdf') return new Response('%PDF-1.7', { headers: { 'content-type': 'application/pdf' } });
      if (parsed.hostname === 'r.jina.ai') {
        jinaCalls++;
        assert.equal(url, 'https://r.jina.ai/https://www.rfc-editor.org/final/report.pdf');
        return new Response(`Markdown Content:\n${'The redirected official report confirms 28.4 BLEU on the benchmark. '.repeat(6)}`, { headers: { 'content-type': 'text/plain' } });
      }
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const response = await handle(request('/api/primary-sources', {
        question: '官方重定向 PDF 是否写明 28.4 BLEU？',
        search: { providers: { keenable: { enabled: true } }, order: ['keenable'], extraction: { jina: { enabled: true } } },
      }));
      const report = await response.json();
      assert.equal(report.verdict, '已证实', JSON.stringify(report, null, 2));
      assert.equal(report.evidence[0].url, 'https://www.rfc-editor.org/final/report.pdf');
      assert.match(report.evidence[0].locator, /Jina Reader.*PDF/);
      assert.equal(jinaCalls, 1);
    });
  } finally {
    globalThis.Deno.resolveDns = previousResolveDns;
  }
});

test('Qoder Function does not fetch or use Jina for a robots-blocked redirect', async () => {
  const previousResolveDns = globalThis.Deno.resolveDns;
  globalThis.Deno.resolveDns = async () => ['93.184.216.34'];
  let targetCalls = 0;
  let jinaCalls = 0;
  try {
    await withFetch(url => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: 'Blocked redirect', url: 'https://www.w3.org/blocked-start', snippet: 'Report' }] });
      if (parsed.hostname === 'www.w3.org' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'www.w3.org' && parsed.pathname === '/blocked-start') return new Response(null, { status: 302, headers: { location: 'https://blocked.example.org/private' } });
      if (parsed.hostname === 'blocked.example.org' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /private', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'blocked.example.org') targetCalls++;
      if (parsed.hostname === 'r.jina.ai') jinaCalls++;
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const response = await handle(request('/api/primary-sources', {
        question: '官方重定向是否写明 28.4 BLEU？',
        search: { providers: { keenable: { enabled: true } }, order: ['keenable'], extraction: { jina: { enabled: true } } },
      }));
      const report = await response.json();
      assert.equal(report.verdict, '未证实');
      assert.equal(report.access.failed, 1);
      assert.equal(targetCalls, 0);
      assert.equal(jinaCalls, 0);
      assert.match(report.search_log.find(item => item.step === 'fetch').error, /robots/);
    });
  } finally {
    globalThis.Deno.resolveDns = previousResolveDns;
  }
});

test('Qoder Function does not use Jina when robots disallows the target', async () => {
  const previousResolveDns = globalThis.Deno.resolveDns;
  globalThis.Deno.resolveDns = async () => ['93.184.216.34'];
  let jinaCalls = 0;
  try {
    await withFetch(url => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: 'IETF report', url: 'https://www.ietf.org/report.pdf', snippet: 'Report' }] });
      if (parsed.hostname === 'www.ietf.org' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /report.pdf', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'r.jina.ai') { jinaCalls++; return new Response('should not be used', { headers: { 'content-type': 'text/plain' } }); }
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const response = await handle(request('/api/primary-sources', {
        question: '官方 PDF 是否写明 28.4 BLEU？',
        search: { providers: { keenable: { enabled: true } }, order: ['keenable'], extraction: { jina: { enabled: true } } },
      }));
      assert.equal(response.status, 200);
      const report = await response.json();
      assert.equal(report.verdict, '未证实');
      assert.equal(report.access.failed, 1);
      assert.equal(jinaCalls, 0);
      assert.match(report.search_log.find(item => item.step === 'fetch').error, /robots/);
    });
  } finally {
    globalThis.Deno.resolveDns = previousResolveDns;
  }
});

test('Qoder Function does not use Jina when the source denies direct access', async () => {
  const previousResolveDns = globalThis.Deno.resolveDns;
  globalThis.Deno.resolveDns = async () => ['93.184.216.34'];
  let jinaCalls = 0;
  try {
    await withFetch(url => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: 'RFC report', url: 'https://www.rfc-editor.org/report.pdf', snippet: 'Report' }] });
      if (parsed.hostname === 'www.rfc-editor.org' && parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'www.rfc-editor.org') return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      if (parsed.hostname === 'r.jina.ai') { jinaCalls++; return new Response('should not be used', { headers: { 'content-type': 'text/plain' } }); }
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const response = await handle(request('/api/primary-sources', {
        question: '官方 PDF 是否写明 28.4 BLEU？',
        search: { providers: { keenable: { enabled: true } }, order: ['keenable'], extraction: { jina: { enabled: true } } },
      }));
      assert.equal(response.status, 200);
      const report = await response.json();
      assert.equal(report.access.failed, 1);
      assert.equal(jinaCalls, 0);
      assert.match(report.search_log.find(item => item.step === 'fetch').error, /禁止访问/);
    });
  } finally {
    globalThis.Deno.resolveDns = previousResolveDns;
  }
});

test('Qoder Function rejects challenge pages as direct full-text evidence', async () => {
  const previousResolveDns = globalThis.Deno.resolveDns;
  globalThis.Deno.resolveDns = async () => ['93.184.216.34'];
  try {
    await withFetch(url => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.keenable.ai') return json({ results: [{ title: 'Challenge', url: 'https://example.org/challenge', snippet: 'snippet' }] });
      if (parsed.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
      if (parsed.pathname === '/challenge') return new Response(`<html><body><h1>Just a moment...</h1><p>${'Checking your browser before accessing example.org. The number 28.4 appears in this challenge. '.repeat(5)}</p></body></html>`, { headers: { 'content-type': 'text/html' } });
      throw new Error(`Unexpected URL ${url}`);
    }, async () => {
      const response = await handle(request('/api/primary-sources', {
        question: '网页是否写明 28.4 BLEU？',
        search: { providers: { keenable: { enabled: true } }, order: ['keenable'] },
      }));
      const report = await response.json();
      assert.equal(report.verdict, '未证实');
      assert.equal(report.access.full_text, 0);
      assert.equal(report.evidence.length, 0);
      assert.match(report.search_log.find(item => item.step === 'fetch').error, /验证|拦截/);
    });
  } finally {
    globalThis.Deno.resolveDns = previousResolveDns;
  }
});

test('Qoder Function rejects invalid JSON and oversized request bodies', async () => {
  const invalid = await handle(new Request('https://site.example.com/functions/v1/app/api/search', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://site.example.com' }, body: '{bad' }));
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, 'invalid_request');
  const large = await handle(request('/api/search', { query: 'x'.repeat(140000) }));
  assert.equal(large.status, 413);
});
