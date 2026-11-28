import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { tokenize } from '../server/primary/util.js';
import { classify, buildWebQueries } from '../server/primary/router.js';
import { rankWebResults } from '../server/primary/sources/websearch.js';
import { searchPrimarySources } from '../server/primary/tool.js';
import { extractQuoteValues, isDirectNumericRequest, finalizeQuoteValues, resolveNumericDateRange } from '../functions/shared/numeric.js';
import { topicEvidenceMatch } from '../functions/shared/http.js';
import { hasEnabledSearchProvider } from '../functions/shared/search.js';

const originalFetch = globalThis.fetch;
const originalLookup = dns.lookup;
dns.lookup = async (host, opts) => {
  if (host === 'quotes.test' || host === 'www.sge.com.cn') return opts?.all ? [{ address: '93.184.216.34', family: 4 }] : { address: '93.184.216.34', family: 4 };
  return originalLookup(host, opts);
};
const html = (quote, date) => `<html><head><title>黄金与金属行情原始报价</title><meta property="article:published_time" content="${date}"></head><body><article><p>${quote.repeat(20)}</p></article></body></html>`;
const candidates = [
  { title: '今日金价行情：上海黄金交易所 Au99.99 收盘价', url: 'https://quotes.test/gold', snippet: '金价 黄金行情' },
  { title: '今日铟价行情', url: 'https://quotes.test/indium', snippet: '铟价' },
  { title: '今日天气与体育新闻', url: 'https://quotes.test/junk', snippet: '天气 体育' },
];

function mockNetwork({ body = html('交易日期：2026-11-27。上海黄金交易所 Au99.99 收盘价为 1234.56 元/克。', '2026-11-28'), fail = false, official = false } = {}) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (url.includes('api.keenable.ai')) return Response.json({ results: official ? candidates.map(item => item.url.endsWith('/gold') ? { ...item, url: 'https://www.sge.com.cn/gold' } : item) : candidates });
    if (url.includes('/robots.txt')) return new Response('User-agent: *\nAllow: /');
    if (url.includes('quotes.test/junk')) return new Response('not found', { status: 404 });
    if (url.includes('quotes.test') || url.includes('www.sge.com.cn')) {
      if (fail) return new Response('blocked', { status: 403 });
      return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  return calls;
}

const config = { providers: { keenable: { enabled: true } }, order: ['keenable'] };

test('generic short topic survives tokenization, ranking, queries and final admission', () => {
  for (const question of ['今日金价', '今日铟价']) {
    const topic = question.slice(2);
    assert.deepEqual(tokenize(question), [topic]);
    assert.equal(topicEvidenceMatch(`${topic}行情`, question), true);
    assert.equal(topicEvidenceMatch('今日天气', question), false);
    const route = classify(question);
    assert.equal(route.topic, topic);
    assert.ok(buildWebQueries(route, question).some(query => query.includes(topic)));
    const log = [];
    const ranked = rankWebResults(candidates, route, question, log);
    assert.ok(ranked.some(item => item.url.endsWith(topic === '金价' ? '/gold' : '/indium')));
    assert.ok(!ranked.some(item => item.url.endsWith('/junk')));
    assert.equal(log[0].kept, 1);
  }
});

test('direct numeric intent differs from a numeric assertion', () => {
  assert.equal(isDirectNumericRequest('今日金价'), true);
  assert.equal(isDirectNumericRequest('今日铟价'), true);
  assert.equal(isDirectNumericRequest('今日金价等于 80 吗'), false);
});

test('numeric findings separate quote date, publication date and quote basis', () => {
  const findings = extractQuoteValues({ finalUrl: 'https://quotes.test/gold', title: '黄金行情', date: '2026-11-28', windows: [{ kind: 'paragraph', locator: '正文第1段', text: '交易日期：2026-11-27。上海黄金交易所 Au99.99 收盘价为 1234.56 元/克。' }] }, '今日金价', { now: new Date('2026-11-28T04:00:00Z') });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].quoteDate, '2026-11-27');
  assert.equal(findings[0].publishedDate, '2026-11-28');
  assert.equal(findings[0].timing, '最近交易日');
  assert.equal(findings[0].market, '上海黄金交易所');
  assert.equal(findings[0].metric, '收盘价');
  assert.equal(findings[0].unit, '元/克');
});

test('numeric findings bind the nearest preceding date and basis, excluding price changes', () => {
  const text = '11月20日伦敦现货黄金最低下探至3502美元/盎司，随后震荡。截至11月24日收盘，金价收在3636美元/盎司。11月27日国内黄金销售价768.21元/克；白银销售价9.29元/克。周初黄金一度回落至3550美元/盎司。11月5日黄金最高889.16元/克。18K金 +1.04 元/克。11月27日黄金反弹，从11月25日低点739.00元/克回升，当前768.21元/克。';
  const findings = extractQuoteValues({ finalUrl: 'https://quotes.test/gold', title: '行情', date: '2026-11-28', windows: [{ kind: 'paragraph', locator: '正文第1段', text }] }, '今日金价', { now: new Date('2026-11-28T04:00:00Z') });
  assert.deepEqual(findings.map(item => [item.value, item.quoteDate]), [[768.21, '2026-11-27'], [3636, '2026-11-24'], [768.21, '2026-11-27'], [739, '2026-11-25'], [3502, '2026-11-20']]);
  assert.equal(findings[1].metric, '收盘');
  assert.equal(findings[1].timing, '最近交易日');
  assert.equal(findings[3].timing, '历史行情');
  assert.equal(findings[4].timing, '历史行情');
});

test('numeric extraction preserves thousands separators and rejects forecasts or undated today claims', () => {
  const doc = { finalUrl: 'https://quotes.test/gold', title: '行情', date: null, windows: [{ kind: 'paragraph', locator: '正文第1段', text: '11月27日上海黄金交易所 Au99.99 收盘价为 1,234.56 元/克。机构预计金价将达 2,000 元/克。今日金价收盘价为 800 元/克。' }] };
  const findings = extractQuoteValues(doc, '今日金价', { now: new Date('2026-11-28T04:00:00Z') });
  assert.deepEqual(findings.map(item => [item.raw, item.value]), [['1,234.56元/克', 1234.56]]);
});

test('historical lows are not recent trading days and duplicate quotes prefer named markets', () => {
  const base = { finalUrl: 'https://quotes.test/gold', title: '行情', date: null, sourceKind: 'secondary' };
  const docs = [
    { ...base, windows: [{ kind: 'paragraph', locator: 'p1', text: '11月20日现货黄金最低为3502美元/盎司。' }] },
    { ...base, windows: [{ kind: 'paragraph', locator: 'p2', text: '截至11月24日收盘，现货黄金为3636美元/盎司。' }] },
  ];
  const findings = finalizeQuoteValues(docs.flatMap(doc => extractQuoteValues(doc, '今日金价', { now: new Date('2026-11-28T04:00:00Z') })), { now: new Date('2026-11-28T04:00:00Z') });
  assert.equal(findings[0].timing, '最近交易日');
  assert.equal(findings[1].timing, '历史行情');
});

test('yearless December quotes resolve to the previous year at the start of January', () => {
  const findings = extractQuoteValues({
    finalUrl: 'https://quotes.test/gold', title: '跨年行情', date: '2026-01-02', sourceKind: 'primary',
    windows: [{ kind: 'paragraph', locator: '正文第1段', text: '交易日期：12月31日。上海黄金交易所 Au99.99 收盘价为 1234.56 元/克。' }],
  }, '今日金价', { now: new Date('2026-01-02T04:00:00Z') });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].quoteDate, '2025-12-31');
  assert.equal(findings[0].timing, '最近交易日');
});

test('mixed precious-metal paragraphs never borrow the gold subject across a competing product', () => {
  const text = '11月27日今日金价：黄金金条报价为1234.56元/克，白银报价为8.66元/克，现货白银为40.35美元/盎司，铂金为1253.70美元/盎司，钯金为847.59美元/盎司。';
  const findings = extractQuoteValues({ finalUrl: 'https://quotes.test/gold', title: '贵金属行情', date: '2026-11-28', windows: [{ kind: 'paragraph', locator: '正文第1段', text }] }, '今日金价', { now: new Date('2026-11-28T04:00:00Z') });
  assert.deepEqual(findings.map(item => [item.value, item.product]), [[1234.56, '金条']]);
});

test('an isolated historical intraday low is historical and ranks after a regular quote', () => {
  const options = { now: new Date('2026-11-28T04:00:00Z') };
  const base = { finalUrl: 'https://quotes.test/gold', title: '行情', date: null };
  const low = extractQuoteValues({ ...base, windows: [{ kind: 'paragraph', locator: 'p1', text: '11月25日现货黄金盘中低点为3426美元/盎司。' }] }, '今日金价', options);
  assert.equal(low[0].timing, '历史行情');
  const close = extractQuoteValues({ ...base, windows: [{ kind: 'paragraph', locator: 'p2', text: '11月27日现货黄金收盘价为3450美元/盎司。' }] }, '今日金价', options);
  const findings = finalizeQuoteValues([...low, ...close], options);
  assert.deepEqual(findings.map(item => [item.value, item.timing]), [[3450, '最近交易日'], [3426, '历史行情']]);
});

test('explicit numeric dates cannot be relaxed by a derived model override', () => {
  const input = { question: '今日金价', date_constraint_source: 'explicit', date_from: '2026-11-28', date_to: '2026-11-28' };
  assert.deepEqual(resolveNumericDateRange(input, input.question, input.date_from, input.date_to), {
    range: { dateFrom: '2026-11-28', dateTo: '2026-11-28' }, policy: 'explicit_date_range',
  });
  const doc = { finalUrl: 'https://quotes.test/gold', title: '行情', date: '2026-11-28', windows: [{ kind: 'paragraph', locator: 'p1', text: '11月27日上海黄金交易所 Au99.99 收盘价为1234.56元/克。' }] };
  assert.deepEqual(extractQuoteValues(doc, input.question, { dateFrom: input.date_from, dateTo: input.date_to, now: new Date('2026-11-28T04:00:00Z') }), []);
});

test('Express cold and warm cache read related originals and render direct numeric findings', async () => {
  try {
    const calls = mockNetwork();
    for (let run = 0; run < 2; run++) {
      calls.length = 0;
      const events = [];
      const report = await searchPrimarySources({ question: '今日金价', max_sources: 4 }, { searchConfig: config, onEvent: event => events.push(event) });
      assert.ok(calls.some(url => url.endsWith('/gold')));
      assert.ok(!calls.some(url => url.endsWith('/junk')));
      assert.equal(report.access.full_text, 1);
      assert.ok(report.numeric_findings.some(item => item.raw.includes('1234.56')), JSON.stringify({ findings: report.numeric_findings, sources: report.merged_sources, log: report.search_log.filter(entry => entry.step === 'fetch') }));
      assert.equal(report.verdict, '部分证实');
      assert.match(report.conclusion, /二手来源报道的报价/);
      const rank = report.search_log.find(entry => entry.step === 'rank');
      assert.equal(rank.discarded_junk, 2);
      assert.equal(report.search_log.find(entry => entry.step === 'admission').admitted, 1);
      assert.equal(events.find(event => event.phase === 'selected').sources.length, 1);
      assert.equal(events.find(event => event.phase === 'route').route.time_budget_ms, 28000);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('Express distinguishes unreadable source from no numeric quote', async () => {
  try {
    mockNetwork({ fail: true });
    const failed = await searchPrimarySources({ question: '今日金价' }, { searchConfig: config });
    assert.match(failed.conclusion, /读取失败/);
    mockNetwork({ body: html('今日黄金市场交易活跃，投资者关注后市变化，请结合公开信息独立判断。'.repeat(4), '2026-11-28') });
    const noQuote = await searchPrimarySources({ question: '今日金价' }, { searchConfig: config });
    assert.match(noQuote.conclusion, /没有找到.*报价/);
    assert.equal(noQuote.numeric_findings.length, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test('Express preserves numeric comparison for an asserted value', async () => {
  try {
    mockNetwork({ official: true });
    const report = await searchPrimarySources({ question: '上海黄金交易所 Au99.99 今日收盘价是否为 80 元/克？' }, { searchConfig: config });
    assert.equal(report.numeric_findings.length, 0);
    assert.ok(report.comparison?.actual, JSON.stringify({ comparison: report.comparison, log: report.search_log, evidence: report.evidence }));
    assert.equal(report.comparison.actual.value, 1234.56);
  } finally { globalThis.fetch = originalFetch; }
});

globalThis.Deno = { resolveDns: host => dns.lookup(host, { all: false }).then(record => [record.address]) };
const { searchPrimarySourcesLite } = await import('../functions/shared/evidence.js');

test('both runtimes retain ambiguous gold comparison and attach reference quotes', async () => {
  try {
    for (const run of [searchPrimarySources, searchPrimarySourcesLite]) {
      mockNetwork({ official: true });
      const options = run === searchPrimarySources ? { searchConfig: config } : { search: config };
      const report = await run(run === searchPrimarySources ? { question: '今日金价是80吗' } : { question: '今日金价是80吗', ...options }, options);
      assert.equal(report.comparison.status, 'ambiguous', run.name);
      assert.equal(report.verdict, '未证实', run.name);
      assert.ok(report.numeric_findings.some(item => item.value === 1234.56 && item.sourceKind === 'primary'), JSON.stringify({ runtime: run.name, route: report.route, findings: report.numeric_findings, sources: report.merged_sources, log: report.search_log }));
      assert.match(report.conclusion, /参考报价/);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('both runtimes recall dictionary-free short terms on repeated calls', async () => {
  try {
    for (const run of [searchPrimarySources, searchPrimarySourcesLite]) {
      for (let repeat = 0; repeat < 2; repeat++) {
        assert.equal(hasEnabledSearchProvider(config), true);
        const calls = mockNetwork({ body: html('今日铟价市场报价为 2000 元/千克，实际成交以市场为准。'.repeat(10), '2026-11-28') });
        const options = run === searchPrimarySources ? { searchConfig: { ...config } } : { search: { ...config } };
        assert.equal(hasEnabledSearchProvider(options.search || options.searchConfig), true, JSON.stringify(options));
        const report = await run(run === searchPrimarySources ? { question: '今日铟价' } : { question: '今日铟价', ...options }, options);
        assert.ok(calls.some(url => url.endsWith('/indium')));
        assert.ok(!calls.some(url => url.endsWith('/junk')));
        assert.equal(report.access.full_text, 1);
      }
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('both runtimes distinguish unreadable originals from read pages without numeric quotes', async () => {
  try {
    for (const run of [searchPrimarySources, searchPrimarySourcesLite]) {
      const options = run === searchPrimarySources ? { searchConfig: config } : { search: config };
      mockNetwork({ fail: true });
      const failed = await run(run === searchPrimarySources ? { question: '今日金价' } : { question: '今日金价', ...options }, options);
      assert.equal(failed.access.full_text, 0);
      assert.ok(failed.gaps.some(gap => /失败/.test(gap)));
      mockNetwork({ body: html('今日黄金市场交易活跃，投资者关注后市变化，请结合公开信息独立判断。'.repeat(4), '2026-11-28') });
      const noQuote = await run(run === searchPrimarySources ? { question: '今日金价' } : { question: '今日金价', ...options }, options);
      assert.equal(noQuote.access.full_text, 1);
      assert.equal(noQuote.numeric_findings.length, 0);
      assert.match(noQuote.conclusion, /没有找到.*报价/);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('both runtimes keep explicit dates strict and only relax derived today defaults', async () => {
  try {
    for (const run of [searchPrimarySources, searchPrimarySourcesLite]) {
      const options = run === searchPrimarySources ? { searchConfig: config } : { search: config };
      for (const [date_constraint_source, expected] of [['explicit', 0], ['derived', 1]]) {
        mockNetwork();
        const input = { question: '今日金价', date_from: '2026-11-28', date_to: '2026-11-28', date_constraint_source };
        const report = await run(run === searchPrimarySources ? input : { ...input, ...options }, options);
        assert.equal(report.route.date_from, '2026-11-28');
        assert.equal(report.route.date_constraint_source, date_constraint_source);
        assert.equal(report.numeric_findings.length, expected, JSON.stringify({ runtime: run.name, date_constraint_source, findings: report.numeric_findings }));
      }
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('both runtimes verify primary quotes while keeping secondary-only quotes partial', async () => {
  try {
    for (const run of [searchPrimarySources, searchPrimarySourcesLite]) {
      mockNetwork({ official: true });
      const options = run === searchPrimarySources ? { searchConfig: config } : { search: config };
      const question = run === searchPrimarySources ? '今天黄金价格是多少' : '今日黄金官方报价是多少';
      const report = await run(run === searchPrimarySources ? { question } : { question, ...options }, options);
      assert.equal(report.verdict, '已证实', JSON.stringify({ runtime: run.name, findings: report.numeric_findings }));
      assert.ok(report.numeric_findings.some(item => item.sourceKind === 'primary'));
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('Qoder Function cold and warm provider calls filter irrelevant candidates and return numeric evidence', async () => {
  try {
    const calls = mockNetwork();
    for (let run = 0; run < 2; run++) {
      calls.length = 0;
      const events = [];
      const report = await searchPrimarySourcesLite({ question: '今日金价', search: config, max_sources: 4 }, { onEvent: event => events.push(event) });
      assert.ok(calls.some(url => url.endsWith('/gold')));
      assert.ok(!calls.some(url => url.endsWith('/junk')));
      assert.equal(report.access.full_text, 1);
      assert.ok(report.numeric_findings.some(item => item.raw.includes('1234.56')), JSON.stringify({ findings: report.numeric_findings, sources: report.merged_sources, log: report.search_log.filter(entry => entry.step === 'fetch') }));
      assert.equal(report.verdict, '部分证实');
      assert.equal(report.search_log.find(entry => entry.step === 'admission').admitted, 1);
      assert.equal(events.find(event => event.phase === 'selected').sources.length, 1);
    }
  } finally { globalThis.fetch = originalFetch; }
});
