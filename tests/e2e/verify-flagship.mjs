// Wave 6.12B · 依据核查「大厂旗舰重构」验收（深度 AI 审稿 + 核心论断提炼 + 词级 Diff + FActScore + 参考文献核验 + 热力染色）
// 自包含：自起应用服务（8805）+ 进程内 API 服务（8806，fetch 桩 Mock Crossref/OpenAlex）+ 本地 Mock 推理上游（8807）
// 产物写入 tests/artifacts/w612b-*；运行：node tests/accept-w612b.mjs
import puppeteer from 'puppeteer-core';
import express from 'express';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as pa from '../../public/src/views/paper-audit.js';
import { mountAnalyzeRoutes } from '../../server/analyze.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ART = new URL('../artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));
const P = (id, text, label = '') => ({ id, label, text });

/* ---------- U. 纯函数单测（Node 直接 import，零 DOM） ---------- */
{
  // 词级 Diff：中英文混合还原 100% 精确
  const pairs = [
    ['本方法在所有场景下准确率提升了 12%，显著优于 baseline。', '在本实验条件下，本方法准确率提升了 12%，优于 baseline。'],
    ['Our method significantly outperforms all baselines by 12%.', 'Our method outperforms the baselines by 12% in this sample.'],
    ['', '全新增加的一句改稿。'],
    ['只有原句，没有改稿。', ''],
    ['完全相同的一句。', '完全相同的一句。'],
  ];
  let diffExact = true;
  for (const [o, s] of pairs) {
    const d = pa.diffClaimRewrite(o, s);
    if (d.filter(x => x.type !== 'ins').map(x => x.text).join('') !== o) diffExact = false;
    if (d.filter(x => x.type !== 'del').map(x => x.text).join('') !== s) diffExact = false;
    if (!d.every(x => ['same', 'del', 'ins'].includes(x.type) && typeof x.text === 'string')) diffExact = false;
  }
  ok('u-diff-reconstruct-100', diffExact);
  const d0 = pa.diffClaimRewrite('本方法在所有场景下准确率提升了 12%。', '在本实验条件下，本方法准确率提升了 12%。');
  ok('u-diff-del-ins-present', d0.some(x => x.type === 'del') && d0.some(x => x.type === 'ins') && d0.some(x => x.type === 'same'), d0);
  ok('u-diff-identical-single-same', JSON.stringify(pa.diffClaimRewrite('甲乙丙。', '甲乙丙。')) === JSON.stringify([{ type: 'same', text: '甲乙丙。' }]));
  // 超长降级：不卡顿且还原仍精确
  const longA = '夸'.repeat(400) + '共同结尾。', longB = '严'.repeat(400) + '共同结尾。';
  const t0 = Date.now();
  const dl = pa.diffClaimRewrite(longA, longB);
  ok('u-diff-long-degrade-fast', Date.now() - t0 < 1500
    && dl.filter(x => x.type !== 'ins').map(x => x.text).join('') === longA
    && dl.filter(x => x.type !== 'del').map(x => x.text).join('') === longB, { ms: Date.now() - t0, ops: dl.length });

  // FActScore 健康分
  let h = pa.computeAuditHealth(['supported', 'insufficient', 'contradicted']);
  ok('u-health-48-low', h.score === 48 && h.grade === 'low' && h.label === '存在硬伤' && h.counts.total === 3, h);
  h = pa.computeAuditHealth([{ label: 'supported' }, { label: 'supported' }, { label: 'insufficient' }, { label: 'supported' }]);
  ok('u-health-86-high', h.score === 86 && h.grade === 'high' && h.label === '证据稳健', h);
  h = pa.computeAuditHealth(['supported', 'supported', 'insufficient', 'contradicted']);
  ok('u-health-61-mid', h.score === 61 && h.grade === 'mid' && h.label === '需要润色', h);
  h = pa.computeAuditHealth([]);
  ok('u-health-empty-zero', h.score === 0 && h.counts.total === 0, h);
  h = pa.computeAuditHealth(['supported', 'bogus', null]);
  ok('u-health-ignore-invalid', h.counts.total === 1 && h.score === 100, h);

  // 参考文献提取：DOI / 年份 / 标题 + 遇致谢截断
  const refPaper = [
    P('p1', '综上所述，本方法有效。', '§ 结论'),
    P('p2', 'References\n[1] Vaswani A, et al. Attention is all you need. NeurIPS, 2017. DOI: 10.48550/arXiv.1706.03762\n[2] 张三. 深度学习方法研究[J]. 计算机学报, 2020.\n[3] Smith J (2020). Deep learning advances. Nature.\n致谢\n感谢导师的悉心指导。'),
    P('p3', '[4] 不应被提取的致谢后条目. 2021.'),
  ];
  let refs = pa.extractPaperReferences(refPaper);
  ok('u-refs-3-stop-acknowledgements', refs.length === 3, refs.map(r => r.raw));
  ok('u-refs-doi-year-title', refs[0].doi === '10.48550/arxiv.1706.03762' && refs[0].year === 2017 && refs[0].title === 'Attention is all you need', refs[0]);
  ok('u-refs-cn-title', refs[1].year === 2020 && refs[1].title === '深度学习方法研究' && refs[1].doi === null, refs[1]);
  ok('u-refs-apa-title', refs[2].year === 2020 && refs[2].title === 'Deep learning advances', refs[2]);
  // § 标签式参考文献 + 附录截断
  refs = pa.extractPaperReferences([
    P('a', '正文。', '§ 结论'),
    P('b', '1. Doe J. A study of everything. Journal of Studies, 2019.\n2. Roe R. Another study. 2018.', '§ 参考文献'),
    P('c', '3. 附录里的条目不应出现. 2020.', '§ 附录'),
  ]);
  ok('u-refs-label-section-appendix-stop', refs.length === 2 && refs[0].year === 2019, refs);
  // 逐行无编号 + 上限 15
  const many = Array.from({ length: 20 }, (_, i) => `[${i + 1}] Author ${i}. Title number ${i}. Venue, ${2000 + (i % 20)}.`);
  refs = pa.extractPaperReferences([P('x', '参考文献\n' + many.join('\n'))]);
  ok('u-refs-cap-15', refs.length === 15 && refs[14].year === 2014, { n: refs.length, last: refs[14] });
  refs = pa.extractPaperReferences([P('x', '没有参考文献区块的正文。')]);
  ok('u-refs-none-empty', refs.length === 0);
}

/* ---------- Mock 推理上游（8807，真实 HTTP，供 spawned 服务与进程内服务共用） ---------- */
const EXTRACT_CLAIMS = [
  { text: '实验组平均分为 82 分，对照组为 78 分。', flawRisk: '数值断言', reason: '组间数值是全文证据链的锚点，必须与原始结果逐字核对。', section: '实验结果' },
  { text: '本方法在所有场景下均能提升学习效果。', flawRisk: '范围推广', reason: '单一样本推广到所有场景，存在明显的范围夸大风险。', section: '结论' },
  { text: '该方法显著优于传统基线。', flawRisk: '对比优势', reason: '基线优势断言缺少显著性检验细节，需重点核查。', section: '摘要' },
];
const PEER_REVIEW = {
  overallVerdict: '数值证据链扎实，但「所有场景」的全称推广与基线优势断言缺乏支撑，是当前最要命的两处硬伤。',
  strengths: ['组间数值 82 / 78 与原文结果段完全一致，点估计可直接溯源。', '随机分组设计交代清晰，样本内归因有设计证据。'],
  criticalFlaws: [
    { type: '范围夸大', issue: '结论声称「所有场景下均能提升」，但证据仅来自 120 人单一样本。', fixPriority: '高', action: '把结论限定为「在本实验条件下」，并补充跨样本人群的外部验证。' },
    { type: '证据缺失', issue: '「显著优于传统基线」缺少对比实验与显著性检验细节。', fixPriority: '中', action: '补充基线对照表与 p 值 / 置信区间，或改为「在本样本内表现更优」。' },
  ],
  defenseQuestions: [
    { question: '120 人的单一学校样本，凭什么推广到所有场景？', intent: '抓外部效度：样本代表性与推广边界。', responseTip: '承认推广边界，把结论限定在样本特征内，并给出后续多中心验证计划。' },
    { question: '「显著优于基线」的显著性检验和效应量在哪里？', intent: '抓统计严谨性：是否有 p 值、置信区间与效应量。', responseTip: '如实报告现有检验结果；若缺失，明确说明并补充分析，不口头断言显著。' },
    { question: '82 对 78 的 4 分差异，置信区间是多少？会不会只是噪声？', intent: '抓点估计与区间混淆、统计功效不足。', responseTip: '报告组间差的点估计与置信区间，区分二者含义，并讨论样本量对功效的影响。' },
  ],
};
let lastExtractTextLen = 0;
function analyzeReply(u) {
  const findSpan = (marker) => {
    for (const p of u.paragraphs) {
      const hit = p.spans.find(s => s.text.includes(marker));
      if (hit) return hit.id;
    }
    return u.paragraphs[0]?.spans[0]?.id;
  };
  const issues = u.targets.map((t) => {
    if (t.claim.includes('所有')) {
      return { id: t.id, label: 'contradicted', reason: '原文仅报告 120 人单一样本的实验结果，与「所有场景均能提升」的全称推广断言直接矛盾。', citations: [findSpan('120')] };
    }
    if (t.claim.includes('优于')) {
      return { id: t.id, label: 'insufficient', reason: '原文未提供与基线对比的显著性检验细节，当前证据不足以支撑优势断言。', citations: [] };
    }
    if (t.claim.includes('82')) {
      return { id: t.id, label: 'supported', reason: '原文结果段明确报告实验组 82 分、对照组 78 分，数值与断言一致。', citations: [findSpan('82')] };
    }
    return { id: t.id, label: 'supported', reason: '原文结果段直接支持该结论。', citations: [findSpan('120')] };
  });
  const lastClaim = u.targets[u.targets.length - 1].claim;
  let suggestedClaim = '';
  if (lastClaim.includes('优于')) suggestedClaim = '在本实验样本内，该方法表现优于传统基线，仍需更多对照验证。';
  else if (lastClaim.includes('82')) suggestedClaim = '在本实验条件下，实验组平均分为 82 分，对照组为 78 分。';
  else if (!lastClaim.includes('所有')) suggestedClaim = '在本实验条件下，' + lastClaim;
  return { issues, question: '样本量是否足够支撑推广？', suggestedClaim };
}
const mockLlm = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    let content = '[]';
    try {
      const parsed = JSON.parse(body);
      const msgs = parsed.messages || [];
      const sys = msgs[0]?.content || '';
      const u = JSON.parse(msgs[msgs.length - 1].content);
      if (sys.includes('顶会审稿人')) {
        lastExtractTextLen = typeof u.text === 'string' ? u.text.length : 0;
        content = JSON.stringify({ claims: EXTRACT_CLAIMS });
      } else if (sys.includes('资深审稿人')) {
        content = JSON.stringify(PEER_REVIEW);
      } else if (Array.isArray(u.targets)) {
        content = JSON.stringify(analyzeReply(u));
      } else if (typeof u.claim === 'string') {
        content = JSON.stringify({ claims: [u.claim] });
      }
    } catch { /* 保持 [] */ }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
});
await new Promise(r => mockLlm.listen(8807, '127.0.0.1', r));
const LLM = { baseUrl: 'http://127.0.0.1:8807/v1', apiKey: 'sk-mock', model: 'mock-reasoning' };

/* ---------- 进程内 API 服务（8806）+ fetch 桩 Mock Crossref / OpenAlex ---------- */
const origFetch = globalThis.fetch;
const OA_ATTENTION = {
  display_name: 'Attention is all you need', doi: 'https://doi.org/10.48550/arxiv.1706.03762',
  authorships: [{ author: { display_name: 'Vaswani' } }], publication_date: '2017-06-12', type: 'article',
  primary_location: { source: { display_name: 'NeurIPS' }, landing_page_url: 'https://arxiv.org/abs/1706.03762', pdf_url: null },
  best_oa_location: null, open_access: { is_oa: true, oa_url: 'https://arxiv.org/abs/1706.03762' },
  abstract_inverted_index: null, locations: [], cited_by_count: 12480, is_retracted: false,
};
globalThis.fetch = async (input, init = {}) => {
  const url = String(typeof input === 'string' ? input : (input.href || input.url));
  const u = new URL(url);
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (u.hostname === '127.0.0.1') return origFetch(input, init);
  if (u.hostname === 'api.crossref.org' && u.pathname.startsWith('/works/')) {
    const doi = decodeURIComponent(u.pathname.replace(/^\/works\//, ''));
    if (doi === '10.48550/arxiv.1706.03762') {
      return reply({ message: { DOI: doi, title: ['Attention is all you need'], issued: { 'date-parts': [[2017, 6, 12]] }, 'container-title': ['NeurIPS'], 'is-referenced-by-count': 12480, URL: 'https://doi.org/10.48550/arxiv.1706.03762', 'update-to': [] } });
    }
    if (doi === '10.1234/retracted.2020') {
      return reply({ message: { DOI: doi, title: ['Retracted study of deep learning'], issued: { 'date-parts': [[2020, 1, 1]] }, 'container-title': ['Fake Journal'], 'is-referenced-by-count': 3, URL: 'https://doi.org/10.1234/retracted.2020', 'update-to': [{ type: 'retraction', DOI: '10.1234/retraction-notice', updated: { 'date-parts': [[2024, 1, 1]] } }] } });
    }
    if (doi === '10.9999/fail') return reply({ error: 'upstream down' }, 500);
    return reply({ error: 'not found' }, 404);
  }
  if (u.hostname === 'api.openalex.org') {
    const q = u.searchParams.get('search') || '';
    if (q.includes('Network blocked')) return reply({ error: 'upstream down' }, 500);
    if (q.includes('Attention')) return reply({ results: [OA_ATTENTION] });
    return reply({ results: [] });
  }
  return reply({});
};

const apiApp = express();
apiApp.use(express.json({ limit: '2mb' }));
mountAnalyzeRoutes(apiApp, null);
const apiServer = await new Promise(r => { const s = apiApp.listen(8806, '127.0.0.1', () => r(s)); });
const API = 'http://127.0.0.1:8806';
const post = (path, body, headers = {}) => origFetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

try {
  /* ---------- B. 后端接口测试 ---------- */
  // 跨域 403
  for (const path of ['/api/verify/extract-claims', '/api/verify/peer-review', '/api/verify/check-references']) {
    const r = await post(path, {}, { Origin: 'https://evil.example' });
    ok(`api-403-${path.split('/').pop()}`, r.status === 403, r.status);
  }

  // extract-claims：结构化论断 + 风险类型 + 审稿理由 + 超长截断
  let r = await post('/api/verify/extract-claims', { text: '本文提出新方法。实验组 82 分。', mode: 'paper', maxClaims: 12, llm: LLM });
  let j = await r.json();
  ok('api-extract-claims-200', r.status === 200 && Array.isArray(j.claims) && j.claims.length === 3, { status: r.status, n: j.claims?.length });
  const RISKS = ['数值断言', '因果推断', '范围推广', '对比优势', '核心结论'];
  ok('api-extract-claims-structure', Array.isArray(j.claims) && j.claims.every(c => typeof c.text === 'string' && c.text && RISKS.includes(c.flawRisk) && typeof c.reason === 'string' && c.reason.length >= 10 && typeof c.section === 'string'), j.claims);
  ok('api-extract-claims-no-apikey', !JSON.stringify(j).includes('sk-mock'));
  await post('/api/verify/extract-claims', { text: '长'.repeat(20000), llm: LLM });
  ok('api-extract-claims-truncate-18000', lastExtractTextLen === 18000, lastExtractTextLen);
  r = await post('/api/verify/extract-claims', { text: '', llm: LLM });
  ok('api-extract-claims-empty-400', r.status === 400, r.status);
  r = await post('/api/verify/extract-claims', { text: '正文。' });
  ok('api-extract-claims-no-model-503', r.status === 503, r.status);

  // peer-review：总评 + 亮点 + 硬伤清单 + 3 条答辩追问
  const results = [
    { claim: '实验组平均分为 82 分，对照组为 78 分。', verdict: 'supported', reasons: '原文结果段明确报告 82 / 78。', suggestedClaim: '在本实验条件下，实验组平均分为 82 分，对照组为 78 分。' },
    { claim: '本方法在所有场景下均能提升学习效果。', verdict: 'contradicted', reasons: '原文仅 120 人单一样本。', suggestedClaim: '' },
    { claim: '该方法显著优于传统基线。', verdict: 'insufficient', reasons: '缺少显著性检验细节。', suggestedClaim: '在本实验样本内，该方法表现优于传统基线。' },
  ];
  r = await post('/api/verify/peer-review', { results, healthScore: 48, refSummary: { total: 3, verified: 1, retracted: 1, unverified: 1, error: 0 }, llm: LLM });
  j = await r.json();
  ok('api-peer-review-200', r.status === 200 && typeof j.review?.overallVerdict === 'string' && j.review.overallVerdict.length > 10, { status: r.status, verdict: j.review?.overallVerdict });
  ok('api-peer-review-strengths', Array.isArray(j.review?.strengths) && j.review.strengths.length === 2, j.review?.strengths);
  ok('api-peer-review-flaws', j.review?.criticalFlaws?.length === 2 && j.review.criticalFlaws.every(f => f.type && f.issue && f.action && ['高', '中'].includes(f.fixPriority)), j.review?.criticalFlaws);
  ok('api-peer-review-3-questions', j.review?.defenseQuestions?.length === 3 && j.review.defenseQuestions.every(q => q.question && q.intent && q.responseTip), j.review?.defenseQuestions);
  r = await post('/api/verify/peer-review', { results: [], llm: LLM });
  ok('api-peer-review-empty-400', r.status === 400, r.status);

  // check-references：Mock Crossref / OpenAlex → verified / retracted / unverified / error
  const refs = [
    { id: 'r1', raw: '[1] Vaswani A, et al. Attention is all you need. NeurIPS, 2017.', doi: '10.48550/arxiv.1706.03762', year: 2017, title: 'Attention is all you need' },
    { id: 'r2', raw: '[2] Anon. Retracted study of deep learning. Fake Journal, 2020.', doi: '10.1234/retracted.2020', year: 2020, title: 'Retracted study of deep learning' },
    { id: 'r3', raw: '[3] Ghost A. A completely fabricated study of nothing. Fake Journal, 2021.', doi: null, year: 2021, title: 'A completely fabricated study of nothing' },
    { id: 'r4', raw: '[4] Blocked B. Network blocked probe title. 2019.', doi: '10.9999/fail', year: 2019, title: 'Network blocked probe title' },
    { id: 'r5', raw: '[5] Vaswani A. Attention is all you need. 2017.', doi: null, year: 2017, title: 'Attention is all you need' },
  ];
  r = await post('/api/verify/check-references', { references: refs });
  j = await r.json();
  ok('api-refs-200', r.status === 200 && j.items?.length === 5, { status: r.status, n: j.items?.length });
  const byId = Object.fromEntries((j.items || []).map(i => [i.id, i]));
  ok('api-refs-verified-crossref', byId.r1?.status === 'verified' && byId.r1.matchedTitle === 'Attention is all you need' && byId.r1.citedBy === 12480 && byId.r1.venue === 'NeurIPS' && /^https:\/\//.test(byId.r1.url), byId.r1);
  ok('api-refs-retracted', byId.r2?.status === 'retracted' && /^https:\/\//.test(byId.r2.url), byId.r2);
  ok('api-refs-unverified', byId.r3?.status === 'unverified', byId.r3);
  ok('api-refs-error-not-fake', byId.r4?.status === 'error', byId.r4);
  ok('api-refs-verified-openalex-title', byId.r5?.status === 'verified' && byId.r5.citedBy === 12480 && byId.r5.doi === '10.48550/arxiv.1706.03762', byId.r5);
  ok('api-refs-summary', JSON.stringify(j.summary) === JSON.stringify({ total: 5, verified: 2, retracted: 1, unverified: 1, error: 1 }), j.summary);
  r = await post('/api/verify/check-references', { references: Array.from({ length: 16 }, (_, i) => ({ id: 'x' + i, raw: `[${i}] entry` })) });
  ok('api-refs-cap-15-400', r.status === 400, r.status);

  // 原有 /api/analyze 契约不破坏
  r = await post('/api/analyze', { claim: '实验组平均分为 82 分。', paragraphs: [{ id: 'p1', label: '结果', text: '实验组平均分为 82 分，对照组为 78 分。' }], previous: [], addedIds: [], llm: LLM });
  j = await r.json();
  ok('api-analyze-contract-intact', r.status === 200 && j.issues?.[0]?.label === 'supported' && j.issues[0].citations.length === 1, { status: r.status, label: j.issues?.[0]?.label });
} finally {
  globalThis.fetch = origFetch;
  apiServer.close();
}

/* ---------- 应用服务（8805，静态资源 + 真实路由） ---------- */
const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: '8805', HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
app.stderr.on('data', () => {});
app.stdout.on('data', () => {});
async function waitUp(port) {
  for (let i = 0; i < 60; i++) {
    try { const r = await origFetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return true; } catch { /* 未就绪 */ }
    await sleep(200);
  }
  return false;
}
const BASE = 'http://127.0.0.1:8805/';

/* ---------- 浏览器端 Mock：参考文献核验 / 外部一手检索 ---------- */
const REF_RESPONSE = {
  summary: { total: 3, verified: 1, retracted: 1, unverified: 1, error: 0 },
  items: [
    { id: 'r1', raw: '[1] Vaswani A, et al. Attention is all you need. NeurIPS, 2017. DOI: 10.48550/arXiv.1706.03762', status: 'verified', matchedTitle: 'Attention is all you need', year: 2017, venue: 'NeurIPS', citedBy: 12480, doi: '10.48550/arxiv.1706.03762', url: 'https://doi.org/10.48550/arxiv.1706.03762' },
    { id: 'r2', raw: '[2] 张三. 深度学习方法研究[J]. 计算机学报, 2020.', status: 'retracted', matchedTitle: '深度学习方法研究', year: 2020, venue: '计算机学报', citedBy: 3, doi: '10.1234/retracted-cn', url: 'https://doi.org/10.1234/retracted-cn' },
    { id: 'r3', raw: '[3] Ghost A. A completely fabricated study of nothing. Fake Journal, 2021.', status: 'unverified', matchedTitle: null, year: 2021, venue: null, citedBy: null, doi: null, url: null },
  ],
};
const PRIMARY_REPORT = {
  verdict: '已证实',
  evidence: [{
    title: 'Random Grouping Effects on Learning Outcomes', author_or_issuer: 'Doe et al.', venue: 'arXiv preprint', date: '2020-01-01',
    url: 'https://arxiv.org/abs/2001.00001', quote: 'Random grouping improved post-test scores by 4 points in a sample of 120 students.',
    doi: '10.48550/arxiv.2001.00001', cited_by: 42, retracted: false,
  }],
};

let browser;
try {
  ok('server-up', await waitUp(8805));

  /* ---------- A. 静态红线 ---------- */
  const swText = await (await origFetch(BASE + 'sw.js')).text();
  ok('sw-version-w612b', /VERSION = '(?:quiz-views|w612b|pack-hub|ui-polish|packs-decoupled)-v\d+'/.test(swText));
  const indexText = await (await origFetch(BASE + 'index.html')).text();
  ok('index-new-ui-ids', ['draft-ai-claims', 'draft-ai-status', 'ref-check-panel', 'ref-check-toggle', 'ref-check-run', 'ref-check-summary', 'ref-check-list'].every(id => indexText.includes(id)));
  ok('index-no-free-key-label', !indexText.includes('免 Key') && !indexText.includes('无需 API KEY'));
  const verifyJs = await (await origFetch(BASE + 'src/views/verify.js')).text();
  const paJs = await (await origFetch(BASE + 'src/views/paper-audit.js')).text();
  ok('verify-js-no-innerhtml', !verifyJs.includes('innerHTML') && !paJs.includes('innerHTML'));
  ok('public-no-localhost', !/localhost|127\.0\.0\.1/.test(verifyJs) && !/localhost|127\.0\.0\.1/.test(indexText) && !/localhost|127\.0\.0\.1/.test(paJs));
  ok('verify-js-safelink-svg', verifyJs.includes('safeLink') && verifyJs.includes('createElementNS'));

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
  const visible = sel => page.evaluate(s => {
    const n = document.querySelector(s);
    if (!n || n.hidden) return false;
    const cs = getComputedStyle(n);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && n.getClientRects().length > 0;
  }, sel);
  async function waitFor(fn, timeout = 25000) {
    const start = Date.now();
    while (Date.now() - start < timeout) { if (await fn()) return true; await sleep(150); }
    return false;
  }
  const setFile = (inputSel, content, name, type) => page.evaluate((sel, data, fname, ftype) => {
    const bytes = typeof data === 'string' ? data : Uint8Array.from(data);
    const file = new File([bytes], fname, { type: ftype });
    const dt = new DataTransfer(); dt.items.add(file);
    const input = document.querySelector(sel);
    input.files = dt.files;
    input.dispatchEvent(new Event('change'));
  }, inputSel, typeof content === 'string' ? content : [...content], name, type);

  await page.setRequestInterception(true);
  page.on('request', req => {
    const u = req.url();
    if (u.endsWith('/api/verify/check-references')) {
      req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(REF_RESPONSE) });
    } else if (u.endsWith('/api/primary-sources')) {
      req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(PRIMARY_REPORT) });
    } else {
      req.continue().catch(() => {});
    }
  });

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('hub.tutorial.v1', 'done');
    localStorage.setItem('llmProfiles', JSON.stringify([{ id: 'pv', name: 'Mock 推理', baseUrl: 'http://127.0.0.1:8807/v1', apiKey: 'sk-mock', model: 'mock-reasoning' }]));
    localStorage.setItem('llmActiveId', 'pv');
    localStorage.setItem('llmRouting', JSON.stringify({ fast: '', reasoning: 'pv', vision: 'pv' }));
  });
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);

  /* ---------- C. 单篇论文自检导入 + AI 智能提炼 ---------- */
  await nav('verify');
  await page.evaluate(() => document.getElementById('claim-batch').click());
  await sleep(250);
  await page.evaluate(() => document.getElementById('draft-src-self').click());
  await sleep(250);
  const selfMd = '# 摘要\n\n本文提出一种新的分组方法，实验表明准确率提升了 12%。该方法显著优于传统基线。\n\n# 方法\n\n本研究采用随机分组设计，样本量为 120 人。\n\n# 实验结果\n\n实验组平均分为 82 分，对照组为 78 分。组间差异显著（p<0.05）。\n\n# 结论\n\n综上所述，本方法在所有场景下均能提升学习效果。\n\n# References\n\n[1] Vaswani A, et al. Attention is all you need. NeurIPS, 2017. DOI: 10.48550/arXiv.1706.03762\n\n[2] 张三. 深度学习方法研究[J]. 计算机学报, 2020.\n\n[3] Ghost A. A completely fabricated study of nothing. Fake Journal, 2021.\n';
  await setFile('#draft-file', selfMd, 'my-paper.md', 'text/markdown');
  const imported = await waitFor(() => page.evaluate(() => document.querySelectorAll('#draft-cand-list .draft-cand').length === 3));
  ok('self-import-candidates-3', imported);
  ok('ref-panel-auto-shown', await visible('#ref-check-panel') && await page.evaluate(() => document.getElementById('ref-check-count').textContent.includes('3')));
  ok('ai-claims-btn-visible', await visible('#draft-ai-claims'));
  await page.evaluate(() => document.getElementById('draft-ai-claims').click());
  const aiReady = await waitFor(() => page.evaluate(() => document.querySelectorAll('#draft-cand-list .cand-tag.ai-risk').length === 3));
  ok('ai-claims-refreshed', aiReady && await page.evaluate(() => {
    const texts = [...document.querySelectorAll('#draft-cand-list .draft-cand-text')].map(n => n.textContent);
    return texts.some(t => t.includes('82')) && texts.some(t => t.includes('所有场景'));
  }));
  const aiState = await page.evaluate(() => ({
    risks: [...document.querySelectorAll('#draft-cand-list .cand-tag.ai-risk')].map(n => n.textContent),
    reasons: document.querySelectorAll('#draft-cand-list .cand-ai-reason').length,
    reasonSample: document.querySelector('#draft-cand-list .cand-ai-reason')?.textContent || '',
    checked: document.querySelectorAll('#draft-cand-list input:checked').length,
    status: document.getElementById('draft-ai-status').textContent,
  }));
  ok('ai-risk-types-and-reasons', aiState.risks.includes('数值断言') && aiState.risks.includes('范围推广') && aiState.risks.includes('对比优势') && aiState.reasons === 3 && aiState.reasonSample.includes('为何必查'), aiState);
  ok('ai-default-all-checked', aiState.checked === 3 && aiState.status.includes('AI 已提炼 3'), aiState);
  await shot('w612b-desktop-ai-candidates.png');

  /* ---------- D. 参考文献真实性 & 撤稿体检 ---------- */
  await page.evaluate(() => document.getElementById('ref-check-run').click());
  const refsReady = await waitFor(() => page.evaluate(() => document.querySelectorAll('#ref-check-list .ref-item').length === 3));
  ok('ref-items-3', refsReady);
  const refState = await page.evaluate(() => ({
    verified: document.querySelectorAll('#ref-check-list .ref-item.ref-verified').length,
    retracted: document.querySelectorAll('#ref-check-list .ref-item.ref-retracted').length,
    unverified: document.querySelectorAll('#ref-check-list .ref-item.ref-unverified').length,
    summary: document.getElementById('ref-check-summary').textContent,
    cited: document.getElementById('ref-check-list').textContent.includes('Cited 12480'),
    doiLink: document.querySelector('#ref-check-list .ref-item.ref-verified a.ref-link')?.href || '',
    linkRel: document.querySelector('#ref-check-list .ref-item.ref-verified a.ref-link')?.rel || '',
    retractWarn: document.querySelector('#ref-check-list .ref-item.ref-retracted .ref-warning')?.textContent || '',
    fakeWarn: document.querySelector('#ref-check-list .ref-item.ref-unverified .ref-warning')?.textContent || '',
  }));
  ok('ref-status-render', refState.verified === 1 && refState.retracted === 1 && refState.unverified === 1, refState);
  ok('ref-summary-chips', refState.summary.includes('已核实 1') && refState.summary.includes('已撤稿 1') && refState.summary.includes('未查到 1'), refState.summary);
  ok('ref-cited-and-safe-doi', refState.cited && refState.doiLink === 'https://doi.org/10.48550/arxiv.1706.03762' && refState.linkRel.includes('noopener'), refState);
  ok('ref-warnings', refState.retractWarn.includes('撤稿') && refState.fakeWarn.includes('编造'), refState);
  await shot('w612b-desktop-refs.png');

  /* ---------- E. 整篇体检 → FActScore 健康盘 + 筛选 + Diff + 热力 ---------- */
  await page.evaluate(() => document.getElementById('draft-run').click());
  const runDone = await waitFor(() => page.evaluate(() => {
    const nums = [...document.querySelectorAll('.draft-stat-num')].map(n => n.textContent);
    return nums.length === 4 && JSON.stringify(nums) === JSON.stringify(['3', '1', '1', '1']);
  }));
  ok('run-3-mixed-verdicts', runDone);
  const healthState = await page.evaluate(() => ({
    board: !!document.querySelector('.health-board'),
    ring: !!document.querySelector('.health-board svg.health-ring .ring-progress'),
    score: document.querySelector('.health-board .ring-num')?.textContent || '',
    grade: document.querySelector('.health-board .health-grade')?.textContent || '',
    dasharray: document.querySelector('.health-board .ring-progress')?.getAttribute('stroke-dasharray') || '',
    segs: document.querySelectorAll('.health-seg span').length,
    filters: [...document.querySelectorAll('.health-filters .health-filter')].map(b => b.textContent),
  }));
  ok('health-svg-ring-48-low', healthState.board && healthState.ring && healthState.score === '48' && healthState.grade === '存在硬伤' && healthState.dasharray.startsWith('156.8'), healthState);
  ok('health-seg-3-and-filters', healthState.segs === 3 && healthState.filters.length === 4 && healthState.filters[0].includes('全部 3'), healthState);
  // 筛选胶囊：矛盾 → 1 条；全部 → 3 条
  await page.evaluate(() => document.querySelector('.health-filter[data-filter="contradicted"]').click());
  await sleep(250);
  ok('filter-contradicted-1', await page.evaluate(() => document.querySelectorAll('.draft-item').length === 1 && document.querySelector('.health-filter[data-filter="contradicted"]').getAttribute('aria-pressed') === 'true'));
  await page.evaluate(() => document.querySelector('.health-filter[data-filter="all"]').click());
  await sleep(250);
  ok('filter-all-3', await page.evaluate(() => document.querySelectorAll('.draft-item').length === 3));
  // 展开全部条目
  await page.evaluate(() => { [...document.querySelectorAll('.draft-item-head')].forEach(h => h.click()); });
  await sleep(400);
  const diffState = await page.evaluate(() => ({
    del: document.querySelectorAll('.draft-item-body .diff-view .diff-del').length,
    ins: document.querySelectorAll('.draft-item-body .diff-view .diff-ins').length,
    delText: [...document.querySelectorAll('.draft-item-body .diff-del')].map(n => n.textContent).join('|'),
    heatSupported: document.querySelectorAll('#source-list .source.heat-supported').length,
    heatContradicted: document.querySelectorAll('#source-list .source.heat-contradicted').length,
    heatChips: [...document.querySelectorAll('#source-list .heat-chip')].map(n => n.textContent),
    externalBtns: document.querySelectorAll('.draft-item-body .external-search-btn').length,
  }));
  ok('grammarly-diff-del-ins', diffState.del >= 1 && diffState.ins >= 1 && diffState.delText.includes('显著'), diffState);
  ok('heat-supported-contradicted', diffState.heatSupported === 1 && diffState.heatContradicted === 1 && diffState.heatChips.some(t => t.includes('支撑')) && diffState.heatChips.some(t => t.includes('反驳')), diffState);
  ok('external-btn-on-insufficient', diffState.externalBtns === 1, diffState.externalBtns);
  await shot('w612b-desktop-dashboard.png');
  // 复制纯净改稿（不含 del 文本）
  const copied = await page.evaluate(async () => {
    window.__copied = null;
    navigator.clipboard.writeText = async t => { window.__copied = t; };
    const items = [...document.querySelectorAll('.draft-item')];
    const insufficient = items.find(it => it.textContent.includes('证据不足') || it.textContent.includes('当前证据不足'));
    const btn = insufficient?.querySelector('.draft-suggestion .v-mini-btn');
    if (!btn) return { found: false };
    btn.click();
    await new Promise(r => setTimeout(r, 200));
    return { found: true, text: window.__copied };
  });
  ok('copy-pure-rewrite', copied.found && copied.text === '在本实验样本内，该方法表现优于传统基线，仍需更多对照验证。', copied);

  /* ---------- F. AI 审稿人总评 + 答辩追问手风琴 ---------- */
  ok('peer-review-btn-visible', await visible('#peer-review-btn'));
  await page.evaluate(() => document.getElementById('peer-review-btn').click());
  const peerReady = await waitFor(() => page.evaluate(() => !!document.querySelector('.peer-review-card')));
  ok('peer-review-card', peerReady);
  const peerState = await page.evaluate(() => ({
    overall: document.querySelector('.pr-overall')?.textContent || '',
    strengths: document.querySelectorAll('.pr-strengths li').length,
    flaws: document.querySelectorAll('.pr-flaw').length,
    priHigh: document.querySelectorAll('.pr-pri.high').length,
    priMid: document.querySelectorAll('.pr-pri.mid').length,
    questions: document.querySelectorAll('.pr-q').length,
    qTexts: [...document.querySelectorAll('.pr-q-text')].map(n => n.textContent),
  }));
  ok('peer-overall-strengths-flaws', peerState.overall.includes('硬伤') && peerState.strengths === 2 && peerState.flaws === 2 && peerState.priHigh === 1 && peerState.priMid === 1, peerState);
  ok('peer-3-defense-questions', peerState.questions === 3 && peerState.qTexts.every(t => t.length > 8), peerState.qTexts);
  await page.evaluate(() => document.querySelector('.pr-q-head').click());
  await sleep(300);
  const accordion = await page.evaluate(() => ({
    expanded: document.querySelector('.pr-q-head').getAttribute('aria-expanded'),
    bodies: document.querySelectorAll('.pr-q-body').length,
    intent: document.querySelector('.pr-q-body .pr-intent')?.textContent || '',
    tip: document.querySelector('.pr-q-body .pr-tip')?.textContent || '',
  }));
  ok('peer-accordion-expand', accordion.expanded === 'true' && accordion.bodies === 1 && accordion.intent.includes('审稿人意图') && accordion.tip.includes('严谨回应思路'), accordion);
  await shot('w612b-desktop-peer-review.png');

  /* ---------- G. 外部一手证据补证闭环 ---------- */
  const beforeAdd = await page.evaluate(() => document.querySelectorAll('#source-list .source').length);
  await page.evaluate(() => document.querySelector('.draft-item-body .external-search-btn').click());
  const extReady = await waitFor(() => page.evaluate(() => !!document.querySelector('.external-card')));
  ok('external-card-rendered', extReady && await page.evaluate(() => {
    const card = document.querySelector('.external-card');
    const link = card.querySelector('a.external-link');
    return card.textContent.includes('Random Grouping') && link && /^https:\/\//.test(link.href) && link.rel.includes('noopener');
  }));
  await page.evaluate(() => document.querySelector('.external-add-btn').click());
  await sleep(500);
  const afterAdd = await page.evaluate(() => ({
    paras: document.querySelectorAll('#source-list .source').length,
    extLabel: [...document.querySelectorAll('#source-list .source-heading')].some(h => h.textContent.includes('外部 ·')),
    addedBtn: document.querySelector('.external-add-btn')?.textContent || '',
  }));
  ok('external-add-to-left-plus-1', afterAdd.paras === beforeAdd + 1 && afterAdd.extLabel && afterAdd.addedBtn.includes('已加入'), { beforeAdd, afterAdd });

  /* ---------- H. 导出 Markdown 报告 ---------- */
  const mdText = await page.evaluate(async () => {
    let blob = null;
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = b => { blob = b; return orig(b); };
    document.getElementById('draft-export').click();
    URL.createObjectURL = orig;
    return blob ? await blob.text() : '';
  });
  ok('export-health-score', mdText.includes('循证健康分') && mdText.includes('48 / 100') && mdText.includes('存在硬伤'));
  ok('export-peer-review', mdText.includes('AI 审稿人总评') && mdText.includes('致命硬伤修复清单') && mdText.includes('答辩 / 组会 3 大尖锐追问预演') && mdText.includes('审稿人意图'));
  ok('export-ref-check', mdText.includes('参考文献真实性体检') && mdText.includes('已核实 1') && mdText.includes('已撤稿 1') && mdText.includes('10.48550/arxiv.1706.03762'));

  /* ---------- I. 三视口零横向溢出 + 截图 ---------- */
  for (const [w, h, label] of [[1440, 900, 'desktop'], [1024, 768, 'ipad'], [390, 844, 'phone']]) {
    await page.setViewport({ width: w, height: h });
    await sleep(450);
    await nav('verify', 450);
    ok(`no-h-overflow-${label}`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    if (label === 'ipad') await shot('w612b-ipad.png');
    if (label === 'phone') await shot('w612b-phone.png');
  }
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(300);

  /* ---------- J. 单句精核：建议改稿词级 Diff ---------- */
  await page.evaluate(() => document.getElementById('claim-single').click());
  await sleep(300);
  await page.evaluate(() => {
    const ta = document.getElementById('claim');
    ta.value = '本方法让准确率提升了 12%。';
    ta.dispatchEvent(new Event('input'));
  });
  await sleep(250);
  await page.evaluate(() => document.getElementById('initial').click());
  const singleDone = await waitFor(() => page.evaluate(() => !!document.querySelector('#analysis .suggestion .diff-view')));
  ok('single-suggestion-diff', singleDone && await page.evaluate(() => {
    const view = document.querySelector('#analysis .suggestion .diff-view');
    return view.querySelectorAll('.diff-ins').length >= 1 && view.textContent.includes('在本实验条件下');
  }));
  ok('single-adopt-copy-buttons', await page.evaluate(() => {
    const block = document.querySelector('#analysis .suggestion');
    if (!block) return false;
    return [...block.querySelectorAll('button')].some(b => b.textContent.includes('采用建议并编辑'))
      && [...block.querySelectorAll('button')].some(b => b.textContent.includes('一键复制改稿'));
  }));
  await shot('w612b-desktop-single-diff.png');

  ok('zero-console-errors', errors.length === 0, [...new Set(errors)].slice(0, 8));
  ok('zero-http-4xx-5xx', bad.length === 0, bad.slice(0, 8));
} finally {
  if (browser) await browser.close().catch(() => {});
  app.kill();
  mockLlm.close();
}

await writeFile(new URL('w612b-results.json', ART), JSON.stringify(R, null, 2));
console.log(`PASS ${R.pass.length}`);
R.pass.forEach(n => console.log('  ✓ ' + n));
if (R.fail.length) {
  console.log(`FAIL ${R.fail.length}`);
  R.fail.forEach(n => console.log('  ✗ ' + n));
  process.exit(1);
}
console.log('W6.12B ALL PASS');