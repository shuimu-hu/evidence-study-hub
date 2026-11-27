import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';

globalThis.Deno = { resolveDns: host => dns.lookup(host, { all: false }).then(record => [record.address]) };
const { handle } = await import('../functions/index.ts');
const { validatePublicUrl } = await import('../functions/shared/http.js');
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
    if (parsed.hostname === '1.1.1.1') return new Response(`<html><body><article>${'官方运动指南建议每周至少150分钟中等强度运动。'.repeat(12)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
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
    if (parsed.hostname === '1.1.1.1') return new Response(`<html><body><article>${'官方运动指南建议每周至少150分钟中等强度运动。'.repeat(12)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected URL ${url}`);
  }, async () => {
    const response = await handle(request('/api/chat', {
      messages: [{ role: 'user', content: '从不同角度查证官方运动建议。' }],
      llm: { baseUrl: 'https://example.org/v1', apiKey: 'browser-key', model: 'mock' },
      search: { providers: { keenable: { enabled: true } } },
    }));
    const output = await response.json();
    assert.equal(response.status, 200);
    assert.equal(output.toolResults.length, 4);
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
    if (parsed.hostname === '1.1.1.1') return new Response(`<html><body><article>${'官方运动指南建议每周至少150分钟中等强度运动。'.repeat(12)}</article></body></html>`, { headers: { 'content-type': 'text/html' } });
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
