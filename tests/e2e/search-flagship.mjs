// Wave 6.12A · 一手检索「大厂旗舰重构」验收（Perplexity Academic + Consensus + Elicit + PaperQA2）
// 自包含：脚本内自起应用服务（8801）+ 进程内 API 服务（8803）+ 本地 Mock 上游（fetch 桩，8804 为 Mock LLM）
// 产物写入 tests/artifacts/w612a-*；运行：node tests/accept-w612a.mjs
import puppeteer from 'puppeteer-core';
import express from 'express';
import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { mountChatRoutes } from '../../server/chat.js';
import { searchPrimarySources } from '../../server/primary/tool.js';
import { buildEvidence } from '../../server/primary/report.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ART = new URL('../artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

/* ---------- U. buildEvidence 元数据透传纯函数单测 ---------- */
{
  const mkDoc = (over = {}) => ({
    finalUrl: 'https://arxiv.org/abs/1706.03762', title: 'Attention Is All You Need',
    authors: ['Vaswani'], issuer: 'arXiv', date: '2017-06-12', version: null,
    doi: '10.48550/arxiv.1706.03762', sourceKind: 'primary', access: 'full_text',
    citedBy: 12480, venue: 'NeurIPS', isOa: true, pdfUrl: 'https://arxiv.org/pdf/1706.03762', retracted: false,
    ...over,
  });
  const atoms = { numbers: [], phrases: [], titles: [], tokens: ['bleu'], question: 'BLEU 值是多少？' };
  const matches = [{
    key: { kind: 'number', label: '数值 28.4' }, verified: true,
    found: [{ doc: mkDoc(), window: { text: 'Our model achieves 28.4 BLEU on WMT 2014.', locator: 'PDF第5页第3行' }, detail: '28.4' }],
  }];
  const ev = buildEvidence(matches, atoms);
  ok('u-evidence-cited-by', ev[0]?.cited_by === 12480, ev[0]?.cited_by);
  ok('u-evidence-venue', ev[0]?.venue === 'NeurIPS', ev[0]?.venue);
  ok('u-evidence-is-oa', ev[0]?.is_oa === true);
  ok('u-evidence-pdf-url', ev[0]?.pdf_url === 'https://arxiv.org/pdf/1706.03762', ev[0]?.pdf_url);
  ok('u-evidence-retracted-false', ev[0]?.retracted === false);
  const ev2 = buildEvidence([{
    key: { kind: 'number', label: '数值 28.4' }, verified: true,
    found: [{ doc: mkDoc({ retracted: true, pdfUrl: 'javascript:alert(1)', citedBy: null }), window: { text: 'Our model achieves 28.4 BLEU.', locator: 'PDF第1页第1行' }, detail: '28.4' }],
  }], atoms);
  ok('u-evidence-retracted-true', ev2[0]?.retracted === true);
  ok('u-evidence-pdf-url-non-http-null', ev2[0]?.pdf_url === null, ev2[0]?.pdf_url);
  ok('u-evidence-cited-by-null', ev2[0]?.cited_by === null, ev2[0]?.cited_by);
}

/* ---------- 本地 Mock 上游（进程内 fetch 桩，零真实外网） ---------- */
function makePdf(pageLines) {
  const objs = [];
  const n = pageLines.length;
  const kids = pageLines.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  objs.push(`<< /Type /Catalog /Pages 2 0 R >>`);
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`);
  pageLines.forEach((lines, i) => {
    const contentNum = 4 + i * 2;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${3 + n * 2} 0 R >> >> /Contents ${contentNum} 0 R >>`);
    const stream = `BT /F1 12 Tf 14 TL 72 720 Td ` + lines.map(l => `(${l.replace(/[()\\]/g, '')}) Tj T*`).join(' ') + ` ET`;
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objs.push(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`);
  let out = '%PDF-1.4\n';
  const offsets = [0];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
const PDF_LINE = 'Our model achieves 28.4 BLEU on the WMT 2014 English-to-German translation task, establishing a new state of the art.';
const MOCK_PDF = makePdf([Array.from({ length: 10 }, () => PDF_LINE)]);
const OA_WORK = {
  display_name: 'Attention Is All You Need',
  doi: 'https://doi.org/10.48550/arxiv.1706.03762',
  authorships: [{ author: { display_name: 'Vaswani' } }],
  publication_date: '2024-05-01', type: 'article',
  primary_location: { source: { display_name: 'NeurIPS' }, landing_page_url: 'https://mock-papers.test/paper1', pdf_url: null },
  best_oa_location: { pdf_url: 'https://mock-papers.test/paper.pdf', landing_page_url: 'https://mock-papers.test/paper1' },
  open_access: { is_oa: true, oa_url: 'https://mock-papers.test/paper1' },
  abstract_inverted_index: null, locations: [],
  cited_by_count: 12480, is_retracted: false,
};
const OLD_WORK = { ...OA_WORK, display_name: 'Old Paper Of Attention', doi: 'https://doi.org/10.1/old', publication_date: '2016-01-01', primary_location: { source: { display_name: 'Old Venue' }, landing_page_url: 'https://mock-papers.test/old-paper', pdf_url: null }, best_oa_location: null, open_access: { is_oa: false } };

const origFetch = globalThis.fetch;
const origLookup = dns.lookup;
dns.lookup = async (host, opts) => {
  if (['mock-papers.test', 'openai.com', 'www.anthropic.com'].includes(String(host || '').toLowerCase())) {
    return opts?.all ? [{ address: '93.184.216.34', family: 4 }] : { address: '93.184.216.34', family: 4 };
  }
  return origLookup(host, opts);
};
let hits = [];
let llmCalls = 0;
let llmMode = 'default';
let multiRoundIndex = 0;
const llmBodies = [];
globalThis.fetch = async (input, init = {}) => {
  const url = String(typeof input === 'string' ? input : input.url);
  const u = new URL(url);
  const host = u.hostname;
  const reply = (body, ctype = 'application/json') => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200, headers: { 'content-type': ctype } });
  if (host === '127.0.0.1' && (u.port === '8803' || u.port === '8801')) return origFetch(input, init);
  hits.push(url);
  if (host === '127.0.0.1' && u.port === '8804') {
    llmBodies.push(JSON.parse(init.body));
    llmCalls++;
    if (llmMode === 'multi-round' && llmCalls <= 4) {
      multiRoundIndex++;
      const angles = ['官方机构', '适用条件', '最新版本', '反方证据'];
      return reply({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: `long-${llmCalls}`, type: 'function', function: { name: 'search_primary_sources', arguments: JSON.stringify({ question: `${Q_PAPER} ${angles[multiRoundIndex - 1]}`, scope: 'paper' }) } }] } }] });
    }
    if (llmMode === 'repeat' && llmCalls <= 3) {
      return reply({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: `repeat-${llmCalls}`, type: 'function', function: { name: 'search_primary_sources', arguments: JSON.stringify({ question: Q_PAPER }) } }] } }] });
    }
    if (llmMode === 'multi-round') return reply({ choices: [{ message: { role: 'assistant', content: '四个检索角度均取得 BLEU 28.4 的原始论文证据。[1][2][3][4]' } }] });
    if (llmCalls === 1) {
      return reply({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'search_primary_sources', arguments: JSON.stringify({ question: Q_PAPER }) } }] } }] });
    }
    return reply({ choices: [{ message: { role: 'assistant', content: '已核实：BLEU 为 28.4[1]。' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
  }
  if (host === 'api.tavily.com') {
    const query = JSON.parse(init.body).query;
    if (query.includes('site:openai.com') || query.includes('site:anthropic.com')) return reply({ results: [
      { title: '二手转载', url: 'https://news.example.org/ai-repost', content: 'OpenAI Anthropic 官方公告 最新进展' },
      { title: 'OpenAI 官方公告', url: 'https://openai.com/news', content: 'OpenAI 官方公告' },
      { title: 'Anthropic 官方公告', url: 'https://www.anthropic.com/news', content: 'Anthropic 官方公告' },
    ] });
    return reply({ results: [{ title: 'Fetch API', url: 'https://developer.mozilla.org/docs/Web/API/Fetch_API', content: 'Browser compatibility documentation.' }] });
  }
  if (host === 'openai.com' || host === 'www.anthropic.com') {
    if (u.pathname === '/robots.txt') return reply('User-agent: *\nAllow: /', 'text/plain');
    const name = host.includes('anthropic') ? 'Anthropic' : 'OpenAI';
    return reply(`<html><head><title>${name} official announcement</title><meta property="article:published_time" content="2026-11-28"></head><body><article><p>${`${name} OpenAI Anthropic 官方公告 AI 最新进展。`.repeat(30)}</p></article></body></html>`, 'text/html; charset=utf-8');
  }
  if (host === 'api.openalex.org') {
    const suffix = llmMode === 'multi-round' ? `-${multiRoundIndex || 1}` : '';
    const work = suffix ? {
      ...OA_WORK,
      primary_location: { ...OA_WORK.primary_location, landing_page_url: `https://mock-papers.test/paper1${suffix}` },
      best_oa_location: { pdf_url: `https://mock-papers.test/paper${suffix}.pdf`, landing_page_url: `https://mock-papers.test/paper1${suffix}` },
      open_access: { is_oa: true, oa_url: `https://mock-papers.test/paper1${suffix}` },
    } : OA_WORK;
    return reply({ results: [work, OLD_WORK] });
  }
  if (host === 'export.arxiv.org') return reply('<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>', 'application/atom+xml');
  if (host === 'api.crossref.org') {
    if (u.pathname.startsWith('/works/')) {
      return reply({ message: { DOI: '10.48550/arxiv.1706.03762', title: ['Attention Is All You Need'], issued: { 'date-parts': [[2017, 6, 12]] }, 'update-to': [{ type: 'retraction', DOI: '10.1234/retract', updated: { 'date-parts': [[2025, 1, 1]] } }] } });
    }
    return reply({ message: { items: [] } });
  }
  if (host === 'eutils.ncbi.nlm.nih.gov') {
    if (u.pathname.includes('esearch')) return reply({ esearchresult: { idlist: ['321'] } });
    return reply({ result: { '321': { uid: '321', title: 'Mock clinical trial of drug therapy', authors: [{ name: 'Doe J' }], pubdate: '2024 Jan', fulljournalname: 'Mock Med J', articleids: [{ idtype: 'doi', value: '10.1/mock' }] } } });
  }
  if (host === 'mock-papers.test') {
    if (u.pathname === '/robots.txt') return reply('User-agent: *\nAllow: /', 'text/plain');
    if (u.pathname.endsWith('.pdf')) return new Response(MOCK_PDF, { status: 200, headers: { 'content-type': 'application/pdf' } });
    return reply(`<html><head><title>Attention Is All You Need</title></head><body><article><p>${PDF_LINE} ${PDF_LINE} ${PDF_LINE} ${PDF_LINE} ${PDF_LINE} ${PDF_LINE} ${PDF_LINE} ${PDF_LINE}</p></article></body></html>`, 'text/html; charset=utf-8');
  }
  return reply('<html><body></body></html>', 'text/html');
};

/* ---------- 进程内 API 服务（8803）：路由 / 透传 / 注入验证 ---------- */
const apiApp = express();
apiApp.use(express.json({ limit: '2mb' }));
mountChatRoutes(apiApp);
const apiServer = await new Promise(r => { const s = apiApp.listen(8803, '127.0.0.1', () => r(s)); });
const API = 'http://127.0.0.1:8803';
const Q_PAPER = '论文《Attention Is All You Need》在 WMT 2014 英德翻译任务上的 BLEU 值为 28.4，是否属实？';
const Q_OFFICIAL_AI = '今日 AI 最新进展，重点检索 OpenAI、Anthropic 官方公告';
const Q_GOLD = '上海黄金交易所 Au99.99 最近一个交易日的收盘价是否为 80 元/克？';
const Q_DUP = '同一网页的多处摘录是否只显示一张来源卡？';
const Q_CN_PAPER = '最近有没有新的有关生物曲面条纹相关论文的发布';
const Q_AMBIG_GOLD = '今日金价是80吗';
const WEB_SEARCH_CONFIG = { providers: { tavily: { enabled: true, key: 'mock-provider-key' } } };
let AI_REPORT = null;
let AI_PRIMARY_SSE = '';
let failHistoryOnce = false;
const Q_HISTORY_FAILURE = '历史对话失败后重新生成验收';

try {
  // scope=paper + date_from：路由覆盖 + OpenAlex 年份下限 + 元数据全量透传 + Crossref 撤稿回写
  hits = [];
  const events = [];
  const report = await searchPrimarySources({ question: Q_PAPER, scope: 'paper', date_from: '2023-01-01' }, { onEvent: ev => events.push(ev) });
  const routeEv = events.find(e => e.type === 'phase' && e.phase === 'route')?.route;
  ok('api-scope-paper-route', routeEv?.type === 'paper' && routeEv?.scope === 'paper', routeEv);
  ok('api-date-from-echo', routeEv?.date_from === '2023-01-01', routeEv?.date_from);
  ok('api-openalex-date-filter', hits.some(h => h.includes('api.openalex.org') && h.includes('from_publication_date%3A2023-01-01') || h.includes('from_publication_date:2023-01-01')), hits.filter(h => h.includes('openalex')));
  ok('api-date-from-drops-old', !hits.some(h => h.includes('/old-paper')), hits.filter(h => h.includes('mock-papers')));
  ok('api-report-route-echo', report.route.scope === 'paper' && report.route.date_from === '2023-01-01', report.route);
  const e0 = report.evidence[0];
  ok('api-evidence-cited-by', e0?.cited_by === 12480, e0?.cited_by);
  ok('api-evidence-venue', e0?.venue === 'NeurIPS', e0?.venue);
  ok('api-evidence-is-oa', e0?.is_oa === true);
  ok('api-evidence-pdf-url', e0?.pdf_url === 'https://mock-papers.test/paper.pdf', e0?.pdf_url);
  ok('api-evidence-retracted-crossref', e0?.retracted === true, { retracted: e0?.retracted, verdict: report.verdict });

  // scope=pubmed：强制 paper + PubMed 通道真实调用
  hits = [];
  const ev2 = [];
  await searchPrimarySources({ question: '某药物临床疗效的随机对照试验结果如何？', scope: 'pubmed' }, { onEvent: ev => ev2.push(ev) });
  const r2 = ev2.find(e => e.type === 'phase' && e.phase === 'route')?.route;
  ok('api-scope-pubmed-route', r2?.type === 'paper' && r2?.pubmed === true && r2?.scope === 'pubmed', r2);
  ok('api-pubmed-channel-hit', hits.some(h => h.includes('eutils.ncbi.nlm.nih.gov') && h.includes('esearch')));

  // scope=statistics：强制统计通道（不走学术检索）
  hits = [];
  const ev3 = [];
  await searchPrimarySources({ question: '2024 年中国 GDP 为 134.9 万亿元，能否在官方原表核实？', scope: 'statistics' }, { onEvent: ev => ev3.push(ev) });
  const r3 = ev3.find(e => e.type === 'phase' && e.phase === 'route')?.route;
  ok('api-scope-statistics-route', r3?.type === 'statistics' && r3?.scope === 'statistics', r3);
  ok('api-statistics-no-academic', !hits.some(h => h.includes('api.openalex.org')));

  // scope=tech：强制技术文档通道
  const ev4 = [];
  await searchPrimarySources({ question: 'fetch api 的浏览器兼容性如何？', scope: 'tech' }, { onEvent: ev => ev4.push(ev), searchConfig: WEB_SEARCH_CONFIG });
  const r4 = ev4.find(e => e.type === 'phase' && e.phase === 'route')?.route;
  ok('api-scope-tech-route', r4?.type === 'tech' && r4?.scope === 'tech', r4);

  // 默认 scope=all
  const ev5 = [];
  await searchPrimarySources({ question: '你好，帮我查一下资料' }, { onEvent: ev => ev5.push(ev), searchConfig: WEB_SEARCH_CONFIG });
  ok('api-scope-default-all', ev5.find(e => e.type === 'phase' && e.phase === 'route')?.route?.scope === 'all');

  hits = [];
  const aiEvents = [];
  AI_REPORT = await searchPrimarySources({ question: Q_OFFICIAL_AI, max_sources: 2 }, { searchConfig: WEB_SEARCH_CONFIG, onEvent: event => aiEvents.push(event) });
  const aiQueries = AI_REPORT.search_log.filter(entry => entry.source === 'tavily').map(entry => entry.query);
  const aiSelected = aiEvents.find(event => event.phase === 'selected')?.sources || [];
  ok('official-ai-route', AI_REPORT.route.type === 'tech' && AI_REPORT.route.official_publishers.join(',') === 'OpenAI,Anthropic', AI_REPORT.route);
  ok('official-ai-two-queries', aiQueries.length === 2 && aiQueries[0].includes('site:openai.com') && aiQueries[1].includes('site:anthropic.com') && aiQueries.every(query => !query.includes('gov.cn')), aiQueries);
  ok('official-ai-selected-first', aiSelected.length === 2 && aiSelected[0].url.includes('openai.com') && aiSelected[1].url.includes('anthropic.com'), aiSelected);
  ok('official-ai-read-originals', AI_REPORT.access.full_text === 2 && AI_REPORT.evidence.length === 2 && AI_REPORT.evidence.every(item => item.supports === 'direct'), { access: AI_REPORT.access, evidence: AI_REPORT.evidence.length });
  await writeFile(new URL('official-ai-report.json', ART), JSON.stringify({ report: AI_REPORT, selected: aiSelected, queries: aiQueries }, null, 2));
  AI_PRIMARY_SSE = [
    ['step', { type: 'phase', phase: 'route', route: AI_REPORT.route }],
    ['step', { type: 'phase', phase: 'selected', sources: aiSelected }],
    ['step', { type: 'phase', phase: 'verdict', verdict: AI_REPORT.verdict, evidence: AI_REPORT.evidence.length }],
    ['report', AI_REPORT],
  ].map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');

  // HTTP 端点：POST /api/primary-sources 接收 scope / date_from
  const httpReport = await (await origFetch(API + '/api/primary-sources', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: Q_PAPER, scope: 'paper', date_from: '2023-01-01' }),
  })).json();
  ok('http-primary-sources-scope', httpReport.route?.scope === 'paper' && httpReport.route?.date_from === '2023-01-01', httpReport.route);
  ok('http-primary-sources-evidence-meta', httpReport.evidence?.[0]?.cited_by === 12480 && httpReport.evidence?.[0]?.retracted === true);

  // HTTP 端点：POST /api/primary-sources/stream 的 route 事件回显
  const streamRes = await origFetch(API + '/api/primary-sources/stream', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: Q_PAPER, scope: 'paper', date_from: '2023-01-01' }),
  });
  const streamText = await streamRes.text();
  const routeLine = streamText.split('\n\n').find(c => c.includes('"phase":"route"'));
  ok('http-stream-route-echo', !!routeLine && routeLine.includes('"scope":"paper"') && routeLine.includes('"date_from":"2023-01-01"'));
  ok('http-stream-report-event', streamText.includes('event: report'));

  // HTTP 端点：POST /api/chat 注入 scope / date_from 为工具默认过滤条件
  llmCalls = 0;
  llmBodies.length = 0;
  const chatOut = await (await origFetch(API + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: Q_PAPER }],
      llm: { baseUrl: 'http://127.0.0.1:8804/v1', apiKey: 'sk-mock', model: 'mock' },
      scope: 'paper', date_from: '2023-01-01', date_to: '2024-12-31',
    }),
  })).json();
  ok('http-chat-tool-defaults', chatOut.toolResults?.[0]?.route?.scope === 'paper' && chatOut.toolResults?.[0]?.route?.date_from === '2023-01-01' && chatOut.toolResults?.[0]?.route?.date_to === '2024-12-31', chatOut.toolResults?.[0]?.route);
  ok('http-chat-answer-cited', typeof chatOut.answer === 'string' && chatOut.answer.includes('[1]'), chatOut.answer);

  // 自主补检：四轮不同查询后强制综合，引用编号跨工具累计
  llmCalls = 0;
  llmBodies.length = 0;
  multiRoundIndex = 0;
  llmMode = 'multi-round';
  const longOut = await (await origFetch(API + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: Q_PAPER }],
      llm: { baseUrl: 'http://127.0.0.1:8804/v1', apiKey: 'sk-mock', model: 'mock' },
      scope: 'paper',
    }),
  })).json();
  ok('http-chat-beyond-three-rounds', longOut.iterations === 5 && longOut.toolResults?.length === 4, { iterations: longOut.iterations, reports: longOut.toolResults?.length });
  ok('http-chat-long-cited-answer', /\[1\].*\[2\].*\[3\].*\[4\]/.test(longOut.answer), longOut.answer);
  ok('http-chat-model-finalizes', llmBodies.at(-1)?.tool_choice === 'auto' && !!llmBodies.at(-1)?.tools);
  let expectedCitation = 1;
  const citationStarts = longOut.toolResults.map((report, index) => {
    const toolMessage = llmBodies[index + 1]?.messages.filter(message => message.role === 'tool').at(-1);
    const payload = JSON.parse(toolMessage?.content || '{}');
    ok(`http-chat-citation-start-${index + 1}`, payload.citation_start === expectedCitation && payload.citation_end === expectedCitation + (report.evidence?.length || 0) - 1, payload);
    expectedCitation += report.evidence?.length || 0;
    return payload.citation_start;
  });
  ok('http-chat-citations-cumulative', citationStarts.every((start, index) => index === 0 || start > citationStarts[index - 1]), citationStarts);

  // 完全相同的查询只执行一次，连续两轮无新增后停止检索
  llmCalls = 0;
  llmBodies.length = 0;
  llmMode = 'repeat';
  const repeatOut = await (await origFetch(API + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: Q_PAPER }],
      llm: { baseUrl: 'http://127.0.0.1:8804/v1', apiKey: 'sk-mock', model: 'mock' },
      scope: 'paper',
    }),
  })).json();
  const skipped = llmBodies.at(-1).messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content))
    .filter(payload => payload.skipped);
  ok('http-chat-duplicate-executes-once', repeatOut.toolResults?.length === 1, repeatOut.toolResults?.length);
  ok('http-chat-duplicate-skips-twice', skipped.length === 2 && skipped.every(payload => payload.reason === 'duplicate_query'), skipped);
  ok('http-chat-stagnation-stops', repeatOut.iterations === 4 && llmBodies.at(-1)?.tool_choice === 'none' && !llmBodies.at(-1)?.tools, { iterations: repeatOut.iterations, lastChoice: llmBodies.at(-1)?.tool_choice });
  llmMode = 'default';

  // SYSTEM_PROMPT 行内引用规范
  const chatSrc = await readFile(new URL('../../server/chat.js', import.meta.url), 'utf8');
  ok('chat-prompt-cite-rule', chatSrc.includes('方括号序号') && chatSrc.includes('不得编造不存在的编号'));
  ok('chat-tool-schema-scope', chatSrc.includes("scope: { type: 'string', enum: ['all', 'paper', 'statistics', 'pubmed', 'tech']"));
  const systemPrompt = llmBodies[0]?.messages.find(message => message.role === 'system')?.content || '';
  ok('chat-prompt-autonomous-search', /自主检索/.test(systemPrompt) && /比较、推荐/.test(systemPrompt), systemPrompt.slice(0, 120));
  ok('chat-prompt-query-rewrite', /改写为适合搜索引擎/.test(systemPrompt) && /同一轮发起多个工具调用/.test(systemPrompt));
  ok('chat-prompt-follow-up-search', /不设固定检索轮数/.test(systemPrompt) && /持续补检直到证据足以支持回答/.test(systemPrompt));
  ok('chat-prompt-no-three-round-limit', !/最多进行三轮|最多.{0,8}三轮/.test(systemPrompt));
  ok('chat-prompt-global-citations', /citation_start/.test(systemPrompt) && /跨工具调用和跨轮次不重新从 1 开始/.test(systemPrompt));
  ok('chat-prompt-current-date', /当前日期是 \d{4}-\d{2}-\d{2}/.test(systemPrompt));
  ok('chat-tool-query-rewrite-schema', /自由改写/.test(llmBodies[0]?.tools?.[0]?.function?.parameters?.properties?.question?.description || ''));
} finally {
  dns.lookup = origLookup;
  globalThis.fetch = origFetch;
  apiServer.close();
}

/* ---------- 应用服务（8801，供浏览器静态资源） ---------- */
const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: '8801', HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
app.stderr.on('data', () => {});
app.stdout.on('data', () => {});
async function waitUp(port) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return true; } catch { /* 未就绪 */ }
    await sleep(200);
  }
  return false;
}
const BASE = 'http://127.0.0.1:8801/';

/* ---------- 浏览器端 Mock SSE 数据 ---------- */
const DF = (() => { const d = new Date(); d.setFullYear(d.getFullYear() - 3); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
const EV_LIST = [
  {
    claim: '缩放律', title: 'Scaling Laws for Neural Language Models', author_or_issuer: 'Kaplan et al.',
    url: 'https://arxiv.org/abs/2001.08361', locator: '摘要', quote: 'We study empirical scaling laws for language model performance on the cross-entropy loss.',
    date: '2020-01-23', version: null, doi: '10.48550/arxiv.2001.08361', source_kind: 'primary', access: 'abstract_only',
    supports: 'partial', matched: null, cited_by: 328, venue: 'arXiv preprint', is_oa: true,
    pdf_url: 'https://arxiv.org/pdf/2001.08361', retracted: false,
  },
  {
    claim: 'BLEU 28.4', title: 'Attention Is All You Need', author_or_issuer: 'Vaswani et al.',
    url: 'https://arxiv.org/abs/1706.03762', locator: 'PDF第5页第3行', quote: 'Our model achieves 28.4 BLEU on the WMT 2014 English-to-German translation task.',
    date: '2017-06-12', version: null, doi: '10.48550/arxiv.1706.03762', source_kind: 'primary', access: 'full_text',
    supports: 'direct', matched: '28.4', cited_by: 12480, venue: 'NeurIPS', is_oa: true,
    pdf_url: 'https://arxiv.org/pdf/1706.03762', retracted: false,
  },
  {
    claim: '撤稿探针', title: '=SUM(1,2) Retracted Study of Everything', author_or_issuer: 'Anonymous',
    url: 'https://example.com/retracted-study', locator: '正文第1段', quote: 'This paper has been retracted due to data fabrication issues.',
    date: '2024-03-05', version: null, doi: null, source_kind: 'secondary', access: 'full_text',
    supports: 'indirect', matched: null, cited_by: 12, venue: 'Journal of Irreproducible Results', is_oa: false,
    pdf_url: null, retracted: true,
  },
];
const REPORT = {
  question: Q_PAPER,
  route: { type: 'paper', language: 'zh', bilingual_search: true, agencies: [], scope: 'paper', date_from: DF },
  conclusion: '已在原始来源核实：《Attention Is All You Need》PDF第5页第3行载明「28.4 BLEU」。',
  verdict: '已证实', verdict_notes: [],
  evidence: EV_LIST,
  access: { pages_read: 3, full_text: 2, abstract_only: 1, toc_only: 0, failed: 0, note: '所有 quote 均来自实际读取的页面/PDF 文本。' },
  gaps: [], merged_sources: [], search_log: [], elapsed_ms: 4200,
};
const GOLD_REPORT = {
  question: Q_GOLD,
  route: { type: 'general', language: 'zh', bilingual_search: false, agencies: [], official_publishers: [], scope: 'all', date_from: null, date_to: null },
  conclusion: '与原始报价不符：用户输入值 80 元/克；上海黄金交易所 Au99.99 原文收盘价为 82 元/克。',
  verdict: '未证实', verdict_notes: ['原始来源给出的数值（82 元/克）与说法（80 元/克）不符。'],
  comparison: {
    status: 'mismatch', label: '与原始报价不符',
    claimed: { raw: '80 元/克', value: 80, unit: '元/克' },
    actual: { raw: '82 元/克', value: 82, unit: '元/克' },
    subject: 'Au99.99', metric: '收盘价', unit: '元/克', date: '2026-11-27',
    source: { title: '上海黄金交易所 Au99.99 收盘价', url: 'https://www.sge.com.cn/quotation/au9999', locator: '正文第1段', quote: '交易日期：2026-11-27。上海黄金交易所 Au99.99 收盘价为 82 元/克。' },
    gaps: [],
  },
  evidence: [{
    claim: '数值 80 元/克 与原始报价对照', title: '上海黄金交易所 Au99.99 收盘价', author_or_issuer: '上海黄金交易所',
    url: 'https://www.sge.com.cn/quotation/au9999', locator: '正文第1段',
    quote: '交易日期：2026-11-27。上海黄金交易所 Au99.99 收盘价为 82 元/克。',
    date: '2026-11-27', date_status: 'in_range', source_kind: 'primary', access: 'full_text', supports: 'direct', matched: '80 元/克',
  }],
  access: { pages_read: 1, full_text: 1, abstract_only: 0, toc_only: 0, failed: 0 },
  gaps: [], merged_sources: [], search_log: [], elapsed_ms: 1200,
};
const DUP_REPORT = {
  ...REPORT, question: Q_DUP,
  evidence: [1, 2, 3].map(index => ({ ...EV_LIST[1], locator: `PDF第${index}页第3行`, quote: `${PDF_LINE} 摘录 ${index}` })),
};
const CN_PAPER_REPORT = {
  ...REPORT, question: Q_CN_PAPER, verdict: '未证实', conclusion: '查过但未找到一手原文。',
  evidence: [{ ...EV_LIST[2], url: 'https://researching.cn/paper', source_kind: 'secondary', supports: 'indirect', retracted: false }],
  access: { pages_read: 1, full_text: 1, abstract_only: 0, toc_only: 0, failed: 0 },
};
const AMBIG_GOLD_REPORT = {
  ...GOLD_REPORT, question: Q_AMBIG_GOLD, conclusion: '无法严格对照，判定未证实；以下为本次读到的参考报价。',
  comparison: {
    status: 'ambiguous', label: '报价口径不足，无法对照', claimed: { raw: '80', value: 80, unit: null }, actual: null,
    gaps: ['缺少具体品种（如 Au99.99、现货黄金或期货合约）', '缺少单位（如元/克或美元/盎司）'],
  },
  numeric_findings: [{
    raw: '82元/克', value: 82, unit: '元/克', product: 'Au99.99', market: '上海黄金交易所', metric: '收盘价',
    quoteDate: '2026-11-27', publishedDate: '2026-11-27', timing: '最近交易日', sourceKind: 'primary',
    title: '上海黄金交易所 Au99.99 收盘价', url: 'https://www.sge.com.cn/quotation/au9999',
    locator: '正文第1段', quote: '交易日期：2026-11-27。上海黄金交易所 Au99.99 收盘价为 82 元/克。',
  }],
};
const sse = events => events.map(([ev, data]) => `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`).join('');
const PRIMARY_SSE = sse([
  ['step', { type: 'phase', phase: 'route', route: REPORT.route }],
  ['step', { type: 'phase', phase: 'selected', sources: EV_LIST.map(e => ({ title: e.title, url: e.url })) }],
  ['step', { type: 'phase', phase: 'verdict', verdict: '已证实', evidence: 3 }],
  ['report', REPORT],
]);
const GOLD_SSE = sse([
  ['step', { type: 'phase', phase: 'route', route: GOLD_REPORT.route }],
  ['step', { type: 'phase', phase: 'selected', sources: [{ title: GOLD_REPORT.evidence[0].title, url: GOLD_REPORT.evidence[0].url }] }],
  ['step', { type: 'phase', phase: 'verdict', verdict: '未证实', evidence: 1 }],
  ['report', GOLD_REPORT],
]);
const CN_PAPER_SSE = sse([
  ['step', { type: 'phase', phase: 'route', route: CN_PAPER_REPORT.route }],
  ['step', { type: 'phase', phase: 'verdict', verdict: '未证实', evidence: 1 }],
  ['report', CN_PAPER_REPORT],
]);
const DUP_SSE = sse([
  ['step', { type: 'phase', phase: 'route', route: DUP_REPORT.route }],
  ['step', { type: 'phase', phase: 'verdict', verdict: '已证实', evidence: 3 }],
  ['report', DUP_REPORT],
]);
const AMBIG_GOLD_SSE = sse([
  ['step', { type: 'phase', phase: 'route', route: AMBIG_GOLD_REPORT.route }],
  ['step', { type: 'phase', phase: 'verdict', verdict: '未证实', evidence: 1 }],
  ['report', AMBIG_GOLD_REPORT],
]);
const CHAT_SSE = sse([
  ['step', { type: 'llm', phase: 'thinking', iteration: 1, effort: 'auto' }],
  ['step', { type: 'llm', phase: 'tool_call', name: 'search_primary_sources', args: { question: Q_PAPER } }],
  ['step', { type: 'llm', phase: 'tool_done', verdict: '已证实', evidence: 3 }],
  ['answer', {
    answer: 'Transformer 论文在 WMT14 英德任务上的 BLEU 为 28.4[1]。缩放律研究进一步佐证了该结论[2]。行内导数公式 $f\'(x)=\\lim_{h\\to 0}\\frac{f(x+h)-f(x)}{h}$ 可安全渲染。恶意文本 <img src=x onerror=alert(1)> 应为纯文本[9]。',
    toolResults: [REPORT], iterations: 2, usage: { prompt: 100, completion: 40, total: 140, estimated: false },
  }],
]);

let browser;
try {
  ok('server-up', await waitUp(8801));

  /* ---------- A. 静态红线 ---------- */
  const swText = await (await fetch(BASE + 'sw.js')).text();
  ok('sw-version-w612a', /VERSION = '(?:quiz-views|w612[ab]|pack-hub|ui-polish|packs-decoupled)-v\d+'/.test(swText));
  const indexText = await (await fetch(BASE + 'index.html')).text();
  ok('index-filter-bar', ['searchFilterBar', 'searchScopeBar', 'searchYearBar', 'data-scope="pubmed"', 'data-years="3"'].every(s => indexText.includes(s)));
  const searchJs = await (await fetch(BASE + 'src/views/search.js')).text();
  ok('search-js-no-innerhtml', !searchJs.includes('innerHTML'));
  ok('search-js-no-localhost', !/localhost|127\.0\.0\.1/.test(searchJs) && !/localhost|127\.0\.0\.1/.test(indexText));
  ok('search-js-cited-text', searchJs.includes('renderCitedText') && searchJs.includes('createTextNode'));
  ok('search-js-inline-math-safe-config', searchJs.includes("{ left: '$', right: '$', display: false }") && searchJs.includes('trust: false'));

  browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [], bad = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
  page.on('dialog', d => d.accept());
  const shot = name => page.screenshot({ path: fileURLToPath(new URL(name, ART)) });
  const nav = async (view, ms = 700) => { await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view); await sleep(ms); };
  async function waitFor(fn, timeout = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeout) { if (await fn()) return true; await sleep(120); }
    return false;
  }
  const captured = { primary: [], chat: [] };
  await page.setRequestInterception(true);
  page.on('request', req => {
    const u = req.url();
    if (u.includes('/api/primary-sources/stream')) {
      try { captured.primary.push(JSON.parse(req.postData())); } catch { /* ignore */ }
      const payload = captured.primary.at(-1) || {};
      if (payload.question === Q_HISTORY_FAILURE && failHistoryOnce) {
        failHistoryOnce = false;
        return req.respond({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: 'event: error\ndata: {"error":"模拟历史检索失败"}\n\n' });
      }
      req.respond({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: payload.question === Q_OFFICIAL_AI ? AI_PRIMARY_SSE : payload.question === Q_GOLD ? GOLD_SSE : payload.question === Q_DUP ? DUP_SSE : payload.question === Q_CN_PAPER ? CN_PAPER_SSE : payload.question === Q_AMBIG_GOLD ? AMBIG_GOLD_SSE : PRIMARY_SSE });
    } else if (u.includes('/api/chat/stream')) {
      try { captured.chat.push(JSON.parse(req.postData())); } catch { /* ignore */ }
      req.respond({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: CHAT_SSE });
    } else {
      req.continue().catch(() => {});
    }
  });

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('hub.tutorial.v1', 'done');
    localStorage.setItem('llmProfiles', JSON.stringify([{ id: 'pm', name: 'Mock 模型', baseUrl: 'https://api.mock-llm.test/v1', apiKey: 'sk-mock', model: 'mock' }]));
    localStorage.setItem('llmActiveId', 'pm');
  });
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);
  await nav('search');

  /* ---------- B. 筛选胶囊 → 请求体携带 scope / date_from ---------- */
  ok('filter-bar-visible', await page.evaluate(() => {
    const bar = document.getElementById('searchFilterBar');
    return bar && bar.getClientRects().length > 0
      && document.querySelectorAll('#searchScopeBar button').length === 5
      && document.querySelectorAll('#searchYearBar button').length === 4;
  }));
  await page.evaluate(() => {
    document.querySelector('#searchScopeBar button[data-scope="paper"]').click();
    document.querySelector('#searchYearBar button[data-years="3"]').click();
  });
  ok('filter-aria-pressed', await page.evaluate(() =>
    document.querySelector('#searchScopeBar button[data-scope="paper"]').getAttribute('aria-pressed') === 'true'
    && document.querySelector('#searchScopeBar button[data-scope="all"]').getAttribute('aria-pressed') === 'false'
    && document.querySelector('#searchYearBar button[data-years="3"]').getAttribute('aria-pressed') === 'true'));
  await page.evaluate(q => {
    const input = document.getElementById('input');
    input.value = q;
    input.dispatchEvent(new Event('input'));
    document.getElementById('sendBtn').click();
  }, Q_PAPER);
  ok('direct-report-rendered', await waitFor(() => page.evaluate(() => !!document.querySelector('.evidence-card'))));
  const expectedDateFrom = await page.evaluate(() => {
    const date = new Date();
    date.setFullYear(date.getFullYear() - 3);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  });
  ok('direct-request-scope-date', captured.primary[0]?.scope === 'paper' && captured.primary[0]?.date_from === expectedDateFrom, captured.primary[0]);

  /* ---------- C. 来源速览 + 共识仪表 + 撤稿警示 ---------- */
  const dash = await page.evaluate(() => ({
    minis: document.querySelectorAll('.source-strip .source-mini').length,
    segs: document.querySelectorAll('.consensus-meter .cm-seg').length,
    legend: document.querySelector('.consensus-meter .cm-legend')?.textContent || '',
    metrics: document.querySelector('.consensus-meter .cm-metrics')?.textContent || '',
    retract: document.querySelector('.ev-retract-banner')?.textContent || '',
    citedBadge: [...document.querySelectorAll('.source-mini .sm-badge')].some(b => b.textContent.includes('12.5k')),
    oaBadge: [...document.querySelectorAll('.source-mini .sm-badge')].some(b => b.textContent === 'OA PDF'),
    retractBadge: [...document.querySelectorAll('.source-mini .sm-badge')].some(b => b.textContent.includes('已撤稿')),
  }));
  ok('source-strip-3-cards', dash.minis === 3, dash.minis);
  ok('consensus-meter-3-segs', dash.segs === 3, dash.segs);
  ok('consensus-legend', dash.legend.includes('直接原始支持 1') && dash.legend.includes('部分支持 1') && dash.legend.includes('间接线索 1'), dash.legend);
  ok('consensus-metrics', dash.metrics.includes('原始来源占比 67%') && dash.metrics.includes('全文已读 2 / 3'), dash.metrics);
  ok('retract-banner', dash.retract.includes('检测到已撤稿文献'), dash.retract);
  ok('strip-badges', dash.citedBadge && dash.oaBadge && dash.retractBadge, dash);

  // 点击顶栏来源卡 [2] → 对应证据卡脉冲高亮
  await page.evaluate(() => document.querySelectorAll('.source-strip .source-mini')[1].click());
  ok('strip-click-pulse', await waitFor(() => page.evaluate(() => !!document.querySelector('.ev-item[data-ev-index="1"].pulse-highlight')), 3000));
  await shot('w612a-desktop-cards.png');

  const primaryCountBeforeDup = captured.primary.length;
  const cardCountBeforeDup = await page.evaluate(() => document.querySelectorAll('.evidence-card').length);
  await page.evaluate(q => {
    const input = document.getElementById('input');
    input.value = q;
    input.dispatchEvent(new Event('input'));
    document.getElementById('sendBtn').click();
  }, Q_DUP);
  ok('duplicate-url-report-rendered', await waitFor(async () => captured.primary.length > primaryCountBeforeDup && await page.evaluate(minCards => {
    const cards = document.querySelectorAll('.evidence-card');
    const card = cards[cards.length - 1];
    return cards.length > minCards && document.getElementById('stopChatBtn')?.hidden && card?.querySelectorAll('.ev-item').length === 3;
  }, cardCountBeforeDup)));
  const deduped = await page.evaluate(() => {
    const card = [...document.querySelectorAll('.evidence-card')].at(-1);
    return {
      minis: card.querySelectorAll('.source-strip .source-mini').length,
      evidence: card.querySelectorAll('.ev-item').length,
      count: card.querySelector('.sm-excerpt-count')?.textContent || '',
      firstIndex: card.querySelector('.source-mini')?.dataset.evIndex,
    };
  });
  ok('source-strip-dedupes-url', deduped.minis === 1 && deduped.evidence === 3 && deduped.firstIndex === '0', deduped);
  ok('source-strip-excerpt-count', deduped.count === '×3 处摘录', deduped.count);
  await page.evaluate(() => [...document.querySelectorAll('.evidence-card')].at(-1).querySelector('.source-mini').click());
  ok('deduped-source-click-first-evidence', await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.evidence-card')].at(-1).querySelector('.ev-item[data-ev-index="0"].pulse-highlight'))));

  /* ---------- D. Elicit 对比矩阵：切换 / 排序 / 存材料库 / 导出 ---------- */
  await page.evaluate(() => [...document.querySelectorAll('.ev-view-btn')].find(b => b.textContent.includes('对比矩阵')).click());
  ok('matrix-rendered', await page.evaluate(() => {
    const t = document.querySelector('.ev-matrix-wrap table.ev-matrix');
    return t && t.querySelectorAll('tbody tr').length === 3 && t.querySelectorAll('thead th').length === 7;
  }));
  ok('matrix-safe-links', await page.evaluate(() => {
    const oa = [...document.querySelectorAll('.ev-matrix a.ev-oa-btn')];
    return oa.length === 2 && oa.every(a => /^https:\/\//.test(a.href) && a.rel.includes('noopener'));
  }));
  await shot('w612a-desktop-matrix.png');
  const sortTo = async v => page.evaluate(val => {
    const s = document.querySelector('.ev-sort');
    s.value = val;
    s.dispatchEvent(new Event('change'));
  }, v);
  await sortTo('cited');
  ok('matrix-sort-cited', await page.evaluate(() =>
    JSON.stringify([...document.querySelectorAll('.ev-matrix tbody tr')].map(r => r.dataset.evIndex)) === '["1","0","2"]'));
  await sortTo('year');
  ok('matrix-sort-year', await page.evaluate(() =>
    JSON.stringify([...document.querySelectorAll('.ev-matrix tbody tr')].map(r => r.dataset.evIndex)) === '["2","0","1"]'));
  await sortTo('default');
  // 矩阵行内存材料库
  await page.evaluate(() => [...document.querySelectorAll('.ev-matrix tbody tr')][1].querySelector('button.ev-cite-btn:nth-child(2)').click());
  await sleep(300);
  ok('matrix-save-material', await page.evaluate(() => {
    const mats = JSON.parse(localStorage.getItem('verifyMaterials') || '[]');
    return mats.length === 1 && mats[0].title.includes('Attention') && mats[0].paragraphs[0].text.includes('28.4 BLEU');
  }));
  // CSV 导出：BOM（按字节校验，Blob.text 会剥掉 BOM）+ 公式注入防护
  const csvOut = await page.evaluate(async () => {
    let blob = null;
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = b => { blob = b; return orig(b); };
    [...document.querySelectorAll('.ev-toolbar .ev-act-btn')].find(b => b.textContent.includes('导出 CSV')).click();
    URL.createObjectURL = orig;
    if (!blob) return { text: '', bom: false };
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { text: await blob.text(), bom: bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF };
  });
  const csvText = csvOut.text;
  ok('csv-bom-header', csvOut.bom && csvText.includes('"被引量"') && csvText.includes('"12480"'), { bom: csvOut.bom, head: csvText.slice(0, 60) });
  ok('csv-formula-guard', csvText.includes('"\'=SUM(1,2)'), csvText.includes('"\'=SUM(1,2)'));
  // MD 综述表导出
  const mdText = await page.evaluate(async () => {
    let blob = null;
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = b => { blob = b; return orig(b); };
    [...document.querySelectorAll('.ev-toolbar .ev-act-btn')].find(b => b.textContent.includes('导出 MD')).click();
    URL.createObjectURL = orig;
    return blob ? await blob.text() : '';
  });
  ok('md-table-and-gbt', mdText.includes('| # | 标题 |') && mdText.includes('GB/T 7714') && mdText.includes('Attention Is All You Need'));
  // 全部送进依据核查
  await page.evaluate(() => [...document.querySelectorAll('.ev-toolbar .ev-act-btn')].find(b => b.textContent.includes('全部送进依据核查')).click());
  ok('send-all-to-verify', await waitFor(() => page.evaluate(() =>
    !document.getElementById('view-verify').hidden && document.querySelectorAll('#source-list .source').length === 3)));
  await nav('search');

  /* ---------- E. AI 对话行内 [1][2] 引用胶囊 ---------- */
  await page.evaluate(() => document.getElementById('modeAi').click());
  await sleep(300);
  await page.evaluate(() => {
    const input = document.getElementById('input');
    input.value = '请核实 Transformer 论文的 BLEU 值并给出引用';
    input.dispatchEvent(new Event('input'));
    document.getElementById('sendBtn').click();
  });
  ok('ai-inline-cites', await waitFor(() => page.evaluate(() => document.querySelectorAll('.inline-cite').length === 2)));
  const expectedChatDateFrom = await page.evaluate(() => {
    const date = new Date();
    date.setFullYear(date.getFullYear() - 3);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  });
  ok('ai-request-scope-date', captured.chat[0]?.scope === 'paper' && captured.chat[0]?.date_from === expectedChatDateFrom, { scope: captured.chat[0]?.scope, date_from: captured.chat[0]?.date_from });
  const aiSafety = await page.evaluate(() => {
    const bubbles = [...document.querySelectorAll('.msg.assistant .bubble')];
    const last = bubbles[bubbles.length - 1];
    return {
      imgs: document.querySelectorAll('.msg.assistant img').length,
      rawText: last.textContent.includes('<img src=x onerror=alert(1)>'),
      invalidPlain: last.textContent.includes('[9]') && ![...document.querySelectorAll('.inline-cite')].some(b => b.textContent === '[9]'),
      citeTitle: document.querySelector('.inline-cite')?.title || '',
      katex: !!last.querySelector('.katex'),
      retryTitle: last.querySelector('.assistant-actions button[title*="重新生成"]')?.title || '',
    };
  });
  ok('ai-xss-escaped', aiSafety.imgs === 0 && aiSafety.rawText, aiSafety);
  ok('ai-inline-math-rendered', aiSafety.katex, aiSafety);
  ok('ai-regenerate-title-explains-truncation', aiSafety.retryTitle === '重新生成这条回答（将替换其后轮次）', aiSafety.retryTitle);
  ok('ai-invalid-cite-plain', aiSafety.invalidPlain);
  ok('ai-cite-hover-preview', aiSafety.citeTitle.includes('Scaling Laws') && aiSafety.citeTitle.length > 20, aiSafety.citeTitle.slice(0, 60));
  await page.evaluate(() => document.querySelectorAll('.inline-cite')[0].click());
  ok('ai-cite-click-pulse', await waitFor(() => page.evaluate(() => {
    const cards = [...document.querySelectorAll('.evidence-card')];
    const last = cards[cards.length - 1];
    return !!last.querySelector('.ev-item[data-ev-index="0"].pulse-highlight');
  }), 3000));
  await shot('w612a-desktop-ai.png');

  await page.evaluate(() => {
    window.__searchLiveMathNode = document.querySelector('.msg.assistant .katex');
    document.querySelector('.recent-item.active').click();
  });
  ok('ai-history-inline-math-rendered', await waitFor(() => page.evaluate(() => {
    const node = document.querySelector('.msg.assistant .katex');
    return !!node && node !== window.__searchLiveMathNode;
  })));
  await page.evaluate(() => { delete window.__searchLiveMathNode; });

  /* ---------- E2. 历史失败气泡切走重开后保留重新生成 ---------- */
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluate(() => document.getElementById('modeDirect').click());
  failHistoryOnce = true;
  await page.evaluate(question => {
    const input = document.getElementById('input');
    input.value = question;
    input.dispatchEvent(new Event('input'));
    document.getElementById('sendBtn').click();
  }, Q_HISTORY_FAILURE);
  const historyFailureSaved = await waitFor(() => page.evaluate(question => {
    const chats = JSON.parse(localStorage.getItem('chats') || '[]');
    return chats.some(chat => chat.messages?.some(message => message.failed === true && message.text.includes('模拟历史检索失败')));
  }, Q_HISTORY_FAILURE));
  ok('history-failure-persists-failed-marker', historyFailureSaved);
  const failedChatId = await page.evaluate(question => {
    const chats = JSON.parse(localStorage.getItem('chats') || '[]');
    return chats.find(chat => chat.messages?.some(message => message.failed === true && message.text.includes('模拟历史检索失败')))?.id;
  }, Q_HISTORY_FAILURE);
  await nav('review');
  await nav('search');
  await page.evaluate(id => document.querySelector(`#recentList .recent-item[data-id="${id}"]`).click(), failedChatId);
  ok('reopened-history-failure-has-regenerate-action', await waitFor(() => page.evaluate(() => {
    const bubble = [...document.querySelectorAll('.msg.assistant .bubble')].find(item => item.textContent.includes('模拟历史检索失败'));
    return !!bubble?.querySelector('button[aria-label="重新生成这条回答"]');
  })));
  await page.evaluate(() => {
    const bubble = [...document.querySelectorAll('.msg.assistant .bubble')].find(item => item.textContent.includes('模拟历史检索失败'));
    bubble.querySelector('button[aria-label="重新生成这条回答"]').click();
  });
  ok('history-failure-regenerate-replaces-bubble-in-place', await waitFor(() => page.evaluate(question => {
    const chats = JSON.parse(localStorage.getItem('chats') || '[]');
    return !document.querySelector('.msg.assistant .bubble')?.textContent.includes('模拟历史检索失败')
      && !!document.querySelector('.evidence-card')
      && !chats.some(chat => chat.messages?.some(message => message.failed === true && message.text.includes('模拟历史检索失败')));
  }, Q_HISTORY_FAILURE)));

  /* ---------- F. 三视口零横向溢出 ---------- */
  for (const [w, h, label] of [[1440, 900, 'desktop'], [1024, 768, 'ipad'], [390, 844, 'phone']]) {
    await page.setViewport({ width: w, height: h });
    await sleep(450);
    await nav('search', 450);
    ok(`no-h-overflow-${label}`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    if (label === 'ipad') await shot('w612a-ipad.png');
    if (label === 'phone') {
      await shot('w612a-phone.png');
      // 手机矩阵视图：内部横向滚动，不撑破页面
      await page.evaluate(() => {
        const cards = [...document.querySelectorAll('.evidence-card')];
        const last = cards[cards.length - 1];
        [...last.querySelectorAll('.ev-view-btn')].find(b => b.textContent.includes('对比矩阵')).click();
      });
      await sleep(350);
      ok('phone-matrix-inner-scroll', await page.evaluate(() => {
        const wrap = [...document.querySelectorAll('.ev-matrix-wrap')].pop();
        return wrap && wrap.scrollWidth > wrap.clientWidth && document.documentElement.scrollWidth <= window.innerWidth + 1;
      }));
      await shot('w612a-phone-matrix.png');
    }
  }
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluate(() => {
    const RealDate = Date;
    const fixed = RealDate.parse('2026-11-28T12:00:00+08:00');
    window.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fixed])); }
      static now() { return fixed; }
    };
    document.getElementById('modeDirect').click();
    document.querySelector('#searchScopeBar button[data-scope="all"]').click();
    document.querySelector('#searchYearBar button[data-years="0"]').click();
    const input = document.getElementById('input');
    input.value = '今日 AI 最新进展，重点检索 OpenAI、Anthropic 官方公告';
    input.dispatchEvent(new Event('input'));
    document.getElementById('sendBtn').click();
  });
  ok('official-ai-ui-report', await waitFor(() => page.evaluate(() => {
    const cards = [...document.querySelectorAll('.evidence-card')];
    const card = cards.at(-1);
    return !!card && card.querySelectorAll('.ev-item').length === 2 && card.textContent.includes('类型 技术文档');
  })));
  const officialAiUi = await page.evaluate(() => {
    const card = [...document.querySelectorAll('.evidence-card')].at(-1);
    return {
      route: card.querySelector('.ev-route')?.textContent || '',
      sources: [...card.querySelectorAll('.ev-item')].map(item => item.textContent),
      hasGov: card.textContent.includes('gov.cn'),
    };
  });
  const officialAiRequest = captured.primary.at(-1);
  ok('official-ai-ui-request', officialAiRequest?.question === Q_OFFICIAL_AI && (officialAiRequest?.scope || 'all') === 'all' && officialAiRequest?.date_from === '2026-11-28' && officialAiRequest?.date_to === '2026-11-28', officialAiRequest);
  ok('official-ai-ui-two-originals', officialAiUi.sources.length === 2 && officialAiUi.sources[0].includes('openai.com') && officialAiUi.sources[1].includes('anthropic.com') && !officialAiUi.hasGov, officialAiUi);
  await writeFile(new URL('official-ai-browser.json', ART), JSON.stringify({ mocked_upstream: true, fixed_date: '2026-11-28', request: officialAiRequest, report: AI_REPORT }, null, 2));
  await shot('official-ai-retest.png');

  await page.evaluate(q => {
    const input = document.getElementById('input');
    input.value = q;
    input.dispatchEvent(new Event('input'));
    document.getElementById('sendBtn').click();
  }, Q_GOLD);
  ok('numeric-comparison-ui-report', await waitFor(() => page.evaluate(() => {
    const card = [...document.querySelectorAll('.evidence-card')].at(-1);
    return !!card?.question || !!card?.querySelector('.ev-comparison');
  })));
  const numericCard = await page.evaluate(() => {
    const card = [...document.querySelectorAll('.evidence-card')].at(-1);
    const comparison = card.querySelector('.ev-comparison');
    return {
      text: comparison?.textContent || '',
      visible: !!comparison && comparison.getClientRects().length > 0,
      link: comparison?.querySelector('a')?.href || '',
      logOpened: !!card.querySelector('.ev-log[open]'),
    };
  });
  ok('numeric-comparison-card-values', numericCard.visible && numericCard.text.includes('用户输入值') && numericCard.text.includes('80 元/克') && numericCard.text.includes('原文值') && numericCard.text.includes('82 元/克'), numericCard);
  ok('numeric-comparison-card-context', numericCard.text.includes('Au99.99') && numericCard.text.includes('收盘价') && numericCard.text.includes('2026-11-27') && numericCard.link === 'https://www.sge.com.cn/quotation/au9999' && !numericCard.logOpened, numericCard);
  await page.evaluate(() => [...document.querySelectorAll('.ev-comparison')].at(-1)?.scrollIntoView({ block: 'center' }));
  await sleep(250);
  await shot('numeric-comparison-card.png');

  await page.evaluate(q => {
    const input = document.getElementById('input');
    input.value = q;
    input.dispatchEvent(new Event('input'));
    document.getElementById('sendBtn').click();
  }, Q_CN_PAPER);
  ok('chinese-paper-zero-primary-hint', await waitFor(() => page.evaluate(() => {
    const card = [...document.querySelectorAll('.evidence-card')].at(-1);
    return card?.textContent.includes('中文学术词可能未匹配英文论文库');
  })));
  const chatCountBeforeHandoff = captured.chat.length;
  await page.evaluate(() => [...document.querySelectorAll('.evidence-card')].at(-1).querySelector('.ev-academic-handoff').click());
  ok('ai-paper-handoff-runs-current-question', await waitFor(async () => captured.chat.length > chatCountBeforeHandoff && await page.evaluate(() => document.getElementById('modeAi').getAttribute('aria-pressed') === 'true')), { captured: captured.chat.length });
  ok('ai-paper-handoff-request', captured.chat.at(-1)?.messages?.at(-1)?.content === Q_CN_PAPER, captured.chat.at(-1)?.messages?.at(-1));
  await page.evaluate(() => document.getElementById('modeDirect').click());
  await page.evaluate(q => {
    const input = document.getElementById('input');
    input.value = q;
    input.dispatchEvent(new Event('input'));
    document.getElementById('sendBtn').click();
  }, Q_AMBIG_GOLD);
  ok('ambiguous-gold-reference-card', await waitFor(() => page.evaluate(() => {
    const card = [...document.querySelectorAll('.evidence-card')].at(-1);
    return card?.querySelector('.ev-numeric-title')?.textContent === '参考报价（输入缺少品种/单位/市场，仅供参考）';
  })));
  const ambiguousUi = await page.evaluate(() => {
    const card = [...document.querySelectorAll('.evidence-card')].at(-1);
    return { value: card.querySelector('.ev-numeric-value')?.textContent, link: card.querySelector('.ev-numeric a')?.href, verdict: card.querySelector('.verdict')?.textContent };
  });
  ok('ambiguous-gold-reference-value-link', ambiguousUi.value === '82元/克' && ambiguousUi.link === 'https://www.sge.com.cn/quotation/au9999' && ambiguousUi.verdict === '未证实', ambiguousUi);
  await shot('ambiguous-gold-reference.png');

  ok('zero-console-errors', errors.length === 0, [...new Set(errors)].slice(0, 8));
  ok('zero-http-4xx-5xx', bad.length === 0, bad.slice(0, 8));
} finally {
  if (browser) await browser.close().catch(() => {});
  app.kill();
}

await writeFile(new URL('w612a-results.json', ART), JSON.stringify(R, null, 2));
console.log(`PASS ${R.pass.length}`);
R.pass.forEach(n => console.log('  ✓ ' + n));
if (R.fail.length) {
  console.log(`FAIL ${R.fail.length}`);
  R.fail.forEach(n => console.log('  ✗ ' + n));
  process.exit(1);
}
console.log('W6.12A ALL PASS');