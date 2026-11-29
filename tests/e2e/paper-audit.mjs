// Wave 6.11 · 依据核查「整篇论文导入智能抽句 + 单篇论文一键自检」验收
// 自包含：脚本内自起应用服务（8809）与本地 Mock 推理上游（8810）；产物写入 tests/artifacts/w611-*
// 运行：node tests/accept-w611.mjs
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as pa from '../../public/src/views/paper-audit.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ART = new URL('../artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));
const P = (id, text, label = '') => ({ id, label, text });

/* ---------- U. 纯函数单测（Node 直接 import，零 DOM） ---------- */
{
  // 清洗：尾部截断 + 噪点过滤
  let c = pa.cleanPaperParagraphs([
    P('p1', '正文第一段内容。'), P('p2', '- 3 -'), P('p3', 'Page 4'), P('p4', '第 3 页'),
    P('p5', '目录......12'), P('p6', '图 1 系统架构'), P('p7', '正文结尾。\nReferences\n[1] xxx'), P('p8', '[2] yyy'),
  ]);
  ok('u-clean-tail-and-noise', JSON.stringify(c.paragraphs.map(p => p.id)) === JSON.stringify(['p1', 'p7']) && c.paragraphs[1].text === '正文结尾。', c);
  c = pa.cleanPaperParagraphs([P('a', '方法正文。', '§ 方法'), P('b', '文献条目。', '§ 参考文献'), P('c', '更多文献。')]);
  ok('u-clean-label-tail', c.paragraphs.length === 1 && c.paragraphs[0].id === 'a', c);
  c = pa.cleanPaperParagraphs([P('a', '正文保留。'), P('b', '致谢'), P('c', '感谢导师。')]);
  ok('u-clean-acknowledgements', c.paragraphs.length === 1 && c.removedTail === 2, c);

  // 分流：Markdown § 标签
  let s = pa.splitPaperForSelfAudit([
    P('a', '本文提出新方法，准确率提升了 12%。', '§ 摘要'), P('b', '随机分组，样本量 120 人。', '§ 方法'),
    P('c', '实验组 82 分，对照组 78 分。', '§ 实验结果'), P('d', '综上所述，本方法有效。', '§ 结论'),
  ]);
  ok('u-split-md-labels', !s.fallbackUsed && JSON.stringify(s.claimParas.map(p => p.id)) === '["a","d"]' && JSON.stringify(s.evidenceParas.map(p => p.id)) === '["b","c"]', s);
  // 分流：独占短行标题 + 编号
  s = pa.splitPaperForSelfAudit([
    P('1', '摘要'), P('2', '本文提出一种新方法，实验表明效果显著提升。'), P('3', '1. 引言'), P('4', '已有方法存在不足，本文对此进行研究。'),
    P('5', '3. 实验结果'), P('6', '实验组平均分 82，对照组 78。'), P('7', '5. 结论与讨论'), P('8', '综上所述，本方法在所有场景有效。'),
  ]);
  ok('u-split-numbered-headings', !s.fallbackUsed && JSON.stringify(s.claimParas.map(p => p.id)) === '["2","8"]' && JSON.stringify(s.evidenceParas.map(p => p.id)) === '["4","6"]', s);
  // 分流：行内 摘要：/方法：/结果：/结论：
  s = pa.splitPaperForSelfAudit([P('1', '摘要：本文提出一种新方法，效果显著。'), P('2', '方法：随机分组设计。'), P('3', '结果：实验组 82 分。'), P('4', '结论：本方法有效。')]);
  ok('u-split-inline-labels', !s.fallbackUsed && JSON.stringify(s.claimParas.map(p => p.id)) === '["1","4"]' && JSON.stringify(s.evidenceParas.map(p => p.id)) === '["2","3"]', s);
  // 分流：英文章节
  s = pa.splitPaperForSelfAudit([
    P('1', 'Abstract'), P('2', 'We show that our method significantly outperforms all baselines.'),
    P('3', 'Methods'), P('4', 'We recruited 120 participants and randomly assigned them.'),
    P('5', 'Results'), P('6', 'The treatment group scored 82 versus 78 in control.'),
    P('7', 'Conclusion'), P('8', 'In conclusion, our method improves outcomes in all settings.'),
  ]);
  ok('u-split-english-headings', !s.fallbackUsed && JSON.stringify(s.claimParas.map(p => p.id)) === '["2","8"]' && JSON.stringify(s.evidenceParas.map(p => p.id)) === '["4","6"]', s);
  // 兜底：无标题
  s = pa.splitPaperForSelfAudit([P('1', '第一段。'), P('2', '第二段。'), P('3', '第三段。'), P('4', '第四段。'), P('5', '第五段。'), P('6', '第六段。')]);
  ok('u-split-fallback', s.fallbackUsed === true && JSON.stringify(s.claimParas.map(p => p.id)) === '["1","5","6"]' && JSON.stringify(s.evidenceParas.map(p => p.id)) === '["2","3","4"]' && s.note.includes('兜底'), s);
  // 兜底：一侧为空（只有摘要标题）
  s = pa.splitPaperForSelfAudit([P('1', '摘要'), P('2', '本文提出新方法。'), P('3', '效果显著提升。')]);
  ok('u-split-fallback-one-side-empty', s.fallbackUsed === true && s.claimParas.length >= 1 && s.evidenceParas.length >= 1, s);
  // 过少段落
  s = pa.splitPaperForSelfAudit([P('1', '甲。'), P('2', '乙。')]);
  ok('u-split-too-few-error', s.error === '文档段落过少（少于 3 段），建议改用单句精核或手动粘贴正文依据。', s);

  // 拆句保护：小数 / p<0.05 / Fig. 1 / et al.
  let e = pa.extractScoredClaims([P('p1', 'The accuracy reached 93.5% (p<0.05), consistent with Fig. 1 and prior reports by Smith et al. that showed gains.')]);
  ok('u-split-protect-decimal-abbrev', e.candidates.length === 1 && e.candidates[0].text.includes('93.5%') && e.candidates[0].text.includes('et al.'), e.candidates);
  e = pa.extractScoredClaims([P('p1', '结果如图 1 所示，准确率为 3.14 倍基线水平，差异显著（p<0.05），与已有报道一致。')]);
  ok('u-split-protect-cn', e.candidates.length === 1 && e.candidates[0].text.includes('3.14'), e.candidates);
  // 过滤：疑问 / 过短 / 纯 URL / 过渡
  e = pa.extractScoredClaims([P('p1', '这是疑问句吗？短。https://example.com/very/long/path 如图 1 所示。本方法让准确率提升了 12%。')]);
  ok('u-filter-question-short-url', e.candidates.length === 1 && e.candidates[0].text.includes('12%'), e.candidates);
  // 打分与标签
  e = pa.extractScoredClaims([P('p1', '本方法导致准确率提升了 12%。本方法在所有场景下均优于基线。本研究采用随机分组设计。')]);
  const top = e.candidates[0];
  ok('u-score-order-tags', top.text.includes('导致') && top.score === 6 && top.tags.includes('含数值') && top.tags.includes('因果断言'), e.candidates);
  const abs = e.candidates.find(x => x.text.includes('所有'));
  ok('u-score-absolute-tag', abs.tags.includes('绝对范围') && abs.score === 3, abs);
  // 摘要/结论区 +2
  const plain = pa.extractScoredClaims([P('p1', '本方法导致准确率提升了 12%。')]).candidates[0];
  const zoned = pa.extractScoredClaims([P('p1', '本方法导致准确率提升了 12%。', '§ 摘要')]).candidates[0];
  ok('u-score-claim-zone-bonus', zoned.score === plain.score + 2 && zoned.claimZone === true, { plain: plain.score, zoned: zoned.score });
  // 去重 + 默认勾选 + 候选上限
  const many = Array.from({ length: 60 }, (_, i) => P('p' + i, `第${i + 1}组实验的准确率提升了 ${i + 1}%。`));
  e = pa.extractScoredClaims([...many, ...many]);
  ok('u-dedupe-cap-default-select', e.totalCandidates === 60 && e.candidates.length === 40 && e.candidates.filter(x => x.selected).length === 10 && e.maxSelect === 15, { total: e.totalCandidates, n: e.candidates.length });
  e = pa.extractScoredClaims(many.slice(0, 5), { defaultSelect: 2 });
  ok('u-custom-default-select', e.candidates.filter(x => x.selected).length === 2, e.candidates.map(x => x.selected));
}

/* ---------- 应用服务 + Mock 推理上游 ---------- */
const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: '8809', HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
app.stderr.on('data', () => {});
app.stdout.on('data', () => {});

const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    let content = '[]';
    try {
      const parsed = JSON.parse(body);
      const msgs = parsed.messages || [];
      const u = JSON.parse(msgs[msgs.length - 1].content);
      if (Array.isArray(u.targets)) {
        const lastPara = u.paragraphs[u.paragraphs.length - 1];
        const spanId = lastPara.spans[0].id;
        content = JSON.stringify({
          issues: u.targets.map(t => ({ id: t.id, label: 'supported', reason: '原文结果段直接支持该结论。', citations: [spanId] })),
          question: '样本量是否足够支撑推广？',
          suggestedClaim: '在本实验条件下，本方法让准确率提升了 12%。',
        });
      } else if (typeof u.claim === 'string') {
        content = JSON.stringify({ claims: [u.claim] }); // outline 拆句阶段
      }
    } catch { /* 保持 [] */ }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
});
await new Promise(r => mock.listen(8810, '127.0.0.1', r));

async function waitUp(port) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return true; } catch { /* 未就绪 */ }
    await sleep(200);
  }
  return false;
}
const BASE = 'http://127.0.0.1:8809/';

// 多行测试 PDF（Helvetica，latin1）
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

let browser;
try {
  ok('server-up', await waitUp(8809));

  /* ---------- A. 静态红线 ---------- */
  const swText = await (await fetch(BASE + 'sw.js')).text();
  ok('sw-version-w611', /VERSION = '(?:quiz-views|w611|w612[ab]|pack-hub|ui-polish|packs-decoupled)-v\d+'/.test(swText));
  ok('sw-precache-paper-audit', swText.includes('/src/views/paper-audit.js'));
  const paResp = await fetch(BASE + 'src/views/paper-audit.js');
  ok('paper-audit-served', paResp.status === 200);
  const indexText = await (await fetch(BASE + 'index.html')).text();
  ok('index-draft-source-ui', ['draft-src-paste', 'draft-src-paper', 'draft-src-self', 'draftDrop', 'draft-file', 'draft-candidates', 'draft-cand-list'].every(id => indexText.includes(id)));
  ok('index-cap-15-label', indexText.includes('上限 15 句') && !indexText.includes('上限 8 句'));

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

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('hub.tutorial.v1', 'done');
    localStorage.setItem('llmProfiles', JSON.stringify([{ id: 'pv', name: 'Mock 推理', baseUrl: 'http://127.0.0.1:8810/v1', apiKey: 'sk-mock', model: 'mock-reasoning' }]));
    localStorage.setItem('llmActiveId', 'pv');
    localStorage.setItem('llmRouting', JSON.stringify({ fast: '', reasoning: 'pv', vision: 'pv' }));
  });
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);

  /* ---------- B. 模式 A：导入稿件对照核查 ---------- */
  await nav('verify');
  await page.evaluate(() => document.getElementById('claim-batch').click());
  await sleep(300);
  ok('batch-source-switch-visible', await visible('#draft-src-paste') && await visible('#draft-src-paper') && await visible('#draft-src-self'));
  ok('batch-default-paste', await visible('#draft-paste-box') && !(await visible('#draft-import-box')));

  // 左栏：参考文献 / 实验记录
  await setFile('#pdf-file', '# 方法\n\n本研究采用随机分组设计，样本量为 120 人。\n\n# 结果\n\n实验组准确率提升了 12%，对照组保持不变。\n', 'evidence.md', 'text/markdown');
  await sleep(400);
  ok('a-left-evidence-loaded', await page.evaluate(() => document.querySelectorAll('#source-list .source').length === 2));

  // 右栏：导入 18 句汇报稿
  await page.evaluate(() => document.getElementById('draft-src-paper').click());
  await sleep(250);
  ok('a-import-box-visible', await visible('#draft-import-box') && await visible('#draftDrop') && !(await visible('#draft-paste-box')));
  const paperMd = '# 汇报稿\n\n' + Array.from({ length: 18 }, (_, i) => `第${i + 1}组实验的准确率提升了 ${i + 1}%。`).join('\n\n');
  await setFile('#draft-file', paperMd, 'report.md', 'text/markdown');
  const candReady = await waitFor(() => page.evaluate(() => document.querySelectorAll('#draft-cand-list .draft-cand').length === 18));
  ok('a-candidates-18', candReady);
  const candState = await page.evaluate(() => ({
    checked: document.querySelectorAll('#draft-cand-list input:checked').length,
    count: document.getElementById('draft-cand-count').textContent,
    status: document.getElementById('draft-import-status').textContent,
    scoreChips: document.querySelectorAll('#draft-cand-list .cand-score').length,
    tagChips: document.querySelectorAll('#draft-cand-list .cand-tag').length,
  }));
  ok('a-default-top10-checked', candState.checked === 10 && candState.count.includes('已选 10 / 15'), candState);
  ok('a-risk-score-and-tags', candState.scoreChips === 18 && candState.tagChips >= 18 && candState.status.includes('候选断言'), candState);
  await shot('w611-mode-a-candidates.png');

  // 勾选上限 15：再点 6 个未勾选 → 第 16 个被拒
  await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('#draft-cand-list input')].filter(b => !b.checked);
    boxes.slice(0, 6).forEach(b => b.click());
  });
  await sleep(250);
  const capState = await page.evaluate(() => ({
    checked: document.querySelectorAll('#draft-cand-list input:checked').length,
    progress: document.getElementById('draft-progress').textContent,
  }));
  ok('a-max-15-enforced', capState.checked === 15 && capState.progress.includes('15'), capState);

  // 清空 → 勾 3 句 → 跑体检
  await page.evaluate(() => document.getElementById('draft-cand-clear').click());
  await sleep(200);
  await page.evaluate(() => { [...document.querySelectorAll('#draft-cand-list input')].slice(0, 3).forEach(b => b.click()); });
  await page.evaluate(() => document.getElementById('draft-run').click());
  const aDone = await waitFor(() => page.evaluate(() => {
    const nums = [...document.querySelectorAll('.draft-stat-num')].map(n => n.textContent);
    return nums.length === 4 && nums[0] === '3' && nums[1] === '3';
  }));
  ok('a-run-3-supported', aDone);
  ok('a-export-visible', await visible('#draft-export'));
  await shot('w611-mode-a-dashboard.png');

  /* ---------- C. 模式 B：单篇论文一键自检（MD） ---------- */
  await page.evaluate(() => document.getElementById('draft-src-self').click());
  await sleep(250);
  const selfMd = '# 摘要\n\n本文提出一种新的分组方法，实验表明准确率提升了 12%。该方法显著优于传统基线。\n\n# 方法\n\n本研究采用随机分组设计，样本量为 120 人。\n\n# 实验结果\n\n实验组平均分为 82 分，对照组为 78 分。组间差异显著（p<0.05）。\n\n# 结论\n\n综上所述，本方法在所有场景下均能提升学习效果。\n';
  await setFile('#draft-file', selfMd, 'my-paper.md', 'text/markdown');
  const selfReady = await waitFor(() => page.evaluate(() => document.querySelectorAll('#draft-cand-list .draft-cand').length === 3));
  ok('b-self-candidates-3', selfReady);
  const selfState = await page.evaluate(() => ({
    leftParas: document.querySelectorAll('#source-list .source').length,
    leftLabels: [...document.querySelectorAll('#source-list .source-heading')].map(h => h.textContent),
    pdfStatus: document.getElementById('pdf-status').textContent,
    importStatus: document.getElementById('draft-import-status').textContent,
    checked: document.querySelectorAll('#draft-cand-list input:checked').length,
    zoneTags: document.querySelectorAll('#draft-cand-list .cand-tag.zone').length,
  }));
  ok('b-evidence-auto-left-2', selfState.leftParas === 2 && selfState.leftLabels.some(l => l.includes('方法')) && selfState.leftLabels.some(l => l.includes('实验结果')), selfState);
  ok('b-split-status-note', selfState.pdfStatus.includes('正文依据 2 段') && selfState.importStatus.includes('候选断言 3'), selfState);
  ok('b-claim-zone-tags', selfState.checked === 3 && selfState.zoneTags === 3, selfState);
  await shot('w611-mode-b-self-audit.png');

  // 勾 2 句跑自检
  await page.evaluate(() => document.getElementById('draft-cand-clear').click());
  await sleep(200);
  await page.evaluate(() => { [...document.querySelectorAll('#draft-cand-list input')].slice(0, 2).forEach(b => b.click()); });
  await page.evaluate(() => document.getElementById('draft-run').click());
  const bDone = await waitFor(() => page.evaluate(() => {
    const nums = [...document.querySelectorAll('.draft-stat-num')].map(n => n.textContent);
    return nums.length === 4 && nums[0] === '2' && nums[1] === '2';
  }));
  ok('b-run-2-supported', bDone);
  // 引文胶囊可定位左栏（自检证据联动）
  const bExpand = await page.evaluate(() => {
    const head = document.querySelector('.draft-item-head[aria-expanded="false"]');
    if (!head) return { heads: document.querySelectorAll('.draft-item-head').length, text: document.getElementById('analysis').textContent.slice(0, 160) };
    head.click();
    return { heads: document.querySelectorAll('.draft-item-head').length };
  });
  ok('b-result-list-expandable', bExpand.heads === 2, bExpand);
  await sleep(300);
  const bCitation = await page.evaluate(() => {
    const btn = document.querySelector('.draft-item-body .citation');
    if (!btn) return { pill: false };
    btn.click();
    return { pill: true };
  });
  await sleep(600);
  ok('b-citation-locate-left', bCitation.pill && await page.evaluate(() => !!document.querySelector('#source-list .source mark')), bCitation);

  /* ---------- D. 兜底分流：无章节小论文（TXT） ---------- */
  const fallbackTxt = '本文研究了分组方法对学习效果的影响。\n\n实验招募了 120 名被试并随机分为两组。\n\n两组完成相同的前测与后测任务。\n\n实验组后测平均分比对照组高 4 分。\n\n综上，本方法能有效提升学习成绩。';
  await setFile('#draft-file', fallbackTxt, 'course-essay.txt', 'text/plain');
  const fbReady = await waitFor(() => page.evaluate(() => document.getElementById('draft-import-status').textContent.includes('兜底')));
  ok('d-fallback-note-shown', fbReady);
  const fbState = await page.evaluate(() => ({
    leftParas: document.querySelectorAll('#source-list .source').length,
    candidates: document.querySelectorAll('#draft-cand-list .draft-cand').length,
    pdfStatus: document.getElementById('pdf-status').textContent,
  }));
  ok('d-fallback-split-2-evidence', fbState.leftParas === 2 && fbState.candidates >= 2 && fbState.pdfStatus.includes('兜底'), fbState);

  /* ---------- E. 模式 B：PDF 自检 + 查看原页 Canvas 对照 ---------- */
  const pdfBytes = makePdf([
    ['Abstract: Our method significantly outperforms all baselines by 12 percent.', 'We show that random grouping causes better balance.'],
    ['Methods: We recruited 120 participants and randomly assigned them to two groups.', 'Each group completed the same pre-test and post-test.'],
    ['Results: The treatment group scored 82 points versus 78 in control.', 'The difference was significant with p<0.05.'],
    ['Conclusion: In conclusion, our method improves learning outcomes in all settings.'],
  ]);
  await setFile('#draft-file', pdfBytes, 'my-paper.pdf', 'application/pdf');
  const pdfReady = await waitFor(() => page.evaluate(() => document.querySelectorAll('#draft-cand-list .draft-cand').length >= 3));
  ok('e-pdf-self-candidates', pdfReady);
  const pdfState = await page.evaluate(() => ({
    leftParas: document.querySelectorAll('#source-list .source').length,
    pageBtns: document.querySelectorAll('#source-list .view-page-btn').length,
    labels: [...document.querySelectorAll('#source-list .source-heading')].map(h => h.textContent.slice(0, 20)),
  }));
  ok('e-pdf-evidence-2-pages', pdfState.leftParas === 2 && pdfState.labels.some(l => l.includes('第 2 页')) && pdfState.labels.some(l => l.includes('第 3 页')), pdfState);
  ok('e-pdf-view-page-buttons', pdfState.pageBtns === 2, pdfState);
  await page.evaluate(() => document.querySelector('#source-list .view-page-btn').click());
  const previewShown = await waitFor(() => visible('#pdfPagePreview'));
  ok('e-pdf-preview-canvas', previewShown && await page.evaluate(() => {
    const c = document.querySelector('#pdfPagePreview canvas');
    return c && c.width > 100;
  }));
  await shot('w611-mode-b-pdf-preview.png');
  await page.evaluate(() => document.querySelector('#pdfPagePreview .pdf-pp-btn').click());
  await sleep(250);
  // PDF 自检跑 2 句
  await page.evaluate(() => document.getElementById('draft-cand-clear').click());
  await sleep(200);
  await page.evaluate(() => { [...document.querySelectorAll('#draft-cand-list input')].slice(0, 2).forEach(b => b.click()); });
  await page.evaluate(() => document.getElementById('draft-run').click());
  const eDone = await waitFor(() => page.evaluate(() => {
    const nums = [...document.querySelectorAll('.draft-stat-num')].map(n => n.textContent);
    return nums.length === 4 && nums[0] === '2' && nums[1] === '2';
  }));
  ok('e-pdf-run-2-supported', eDone);
  await page.evaluate(() => {
    const head = document.querySelector('.draft-item-head[aria-expanded="false"]');
    if (head) head.click();
  });
  await sleep(250);
  const pdfResultPage = await page.evaluate(() => {
    const btn = document.querySelector('.draft-item-body .evidence-item .view-page-btn');
    if (!btn) return false;
    btn.click();
    return true;
  });
  const pdfResultReady = await waitFor(() => page.evaluate(() => !document.getElementById('pdfPagePreview').hidden && document.querySelector('#pdfPagePreview canvas')?.width > 100));
  ok('e-pdf-result-original-page', pdfResultPage && pdfResultReady && await page.evaluate(() => document.getElementById('pdfPagePreview').textContent.includes('物理页')));
  await shot('verify-workspace-pdf-original-page.png');
  ok('e-pdf-modal-inert-and-tab-trap', await page.evaluate(() => document.getElementById('main').inert && document.getElementById('sidebar').inert));
  await page.evaluate(() => document.querySelector('#pdfPagePreview .pdf-pp-foot button:last-child').focus());
  await page.keyboard.press('Tab');
  ok('e-pdf-modal-tab-cycles-to-close', await page.evaluate(() => document.activeElement?.textContent.includes('关闭')));
  await page.evaluate(() => document.querySelector('#pdfPagePreview .pdf-pp-btn').click());
  ok('e-pdf-preview-restores-result-focus', await page.evaluate(() => document.getElementById('pdfPagePreview').hidden && !document.getElementById('main').inert && document.activeElement?.classList.contains('view-page-btn')));
  await page.evaluate(() => {
    window.__pdfTrigger = document.querySelector('#source-list .view-page-btn');
    window.__pdfTrigger.click();
  });
  await waitFor(() => visible('#pdfPagePreview'));
  await page.evaluate(async () => {
    const store = await import('/src/store.js');
    store.upsertProfile({ ...store.activeProfile() });
  });
  await sleep(200);
  ok('e-pdf-rerender-detaches-trigger', await page.evaluate(() => !!window.__pdfTrigger && !window.__pdfTrigger.isConnected));
  await page.evaluate(() => document.querySelector('#pdfPagePreview .pdf-pp-btn').click());
  ok('e-pdf-preview-focus-fallback-after-rerender', await page.evaluate(() => document.getElementById('pdfPagePreview').hidden && document.activeElement === document.getElementById('feedback-title')));

  await page.evaluate(() => {
    document.getElementById('draft-src-paste').click();
    const input = document.getElementById('draft-input');
    input.value = '';
    input.dispatchEvent(new Event('input'));
  });
  await setFile('#pdf-file', pdfBytes, 'left-selected.pdf', 'application/pdf');
  const leftPdfReady = await waitFor(() => page.evaluate(() => document.querySelectorAll('#source-list .source').length >= 3
    && !document.getElementById('draft-reuse-left').hidden));
  ok('e-left-pdf-reuse-shortcut', leftPdfReady);
  await page.evaluate(() => document.getElementById('draft-reuse-left').click());
  const leftPdfReused = await waitFor(() => page.evaluate(() => document.querySelectorAll('#draft-cand-list .draft-cand').length >= 3
    && document.querySelectorAll('#source-list .view-page-btn').length >= 2
    && !document.getElementById('draft-run').disabled));
  ok('e-left-pdf-reuse-without-second-upload', leftPdfReused && await page.evaluate(() => document.getElementById('draft-file').files.length === 0));
  await page.evaluate(() => document.querySelector('#source-list .view-page-btn').click());
  const reusedPreviewReady = await waitFor(() => visible('#pdfPagePreview'));
  ok('e-left-pdf-reuse-preserves-preview-doc', reusedPreviewReady && await page.evaluate(() => {
    const canvas = document.querySelector('#pdfPagePreview canvas');
    return canvas.width > 300 && !document.getElementById('pdfPagePreview').textContent.includes('本页渲染失败');
  }));
  await shot('w611-left-pdf-reuse-preview.png');
  await page.evaluate(() => document.querySelector('#pdfPagePreview .pdf-pp-btn').click());

  await page.evaluate(() => document.getElementById('claim-single').click());
  await waitFor(() => visible('#guide-example'));
  await page.evaluate(() => document.getElementById('guide-example').click());
  await setFile('#pdf-file', '示例内的上传尝试', 'sample-upload.txt', 'text/plain');
  await sleep(250);
  ok('e-example-upload-is-read-only', await page.evaluate(() => !document.getElementById('sample-banner').hidden && document.getElementById('pdf-file').disabled && document.getElementById('pdf-status').textContent.includes('示例预设材料')));
  await page.evaluate(() => document.getElementById('sample-exit').click());
  await page.evaluate(() => document.querySelector('#source-list .view-page-btn').click());
  const pdfAfterExample = await waitFor(() => page.evaluate(() => !document.getElementById('pdfPagePreview').hidden && document.querySelector('#pdfPagePreview canvas')?.width > 100));
  ok('e-example-preserves-original-pdf-document', pdfAfterExample);
  await page.evaluate(() => document.querySelector('#pdfPagePreview .pdf-pp-btn').click());
  await page.evaluate(() => document.getElementById('claim-batch').click());

  /* ---------- F. 手动粘贴上限放宽到 15 ---------- */
  await page.evaluate(() => document.getElementById('draft-src-paste').click());
  await sleep(250);
  await page.evaluate(() => {
    const ta = document.getElementById('draft-input');
    ta.value = Array.from({ length: 18 }, (_, i) => `第${i + 1}组实验的准确率提升了 ${i + 1}%。`).join('');
    ta.dispatchEvent(new Event('input'));
  });
  await page.evaluate(() => document.getElementById('draft-run').click());
  const pasteCap = await waitFor(() => page.evaluate(() => document.querySelectorAll('.draft-item').length === 15));
  ok('f-paste-cap-15', pasteCap && await page.evaluate(() => document.getElementById('draft-progress').textContent.includes('上限 15 句')));
  await page.evaluate(() => document.getElementById('draft-stop').click());
  await sleep(400);

  /* ---------- G. 三视口零横向溢出 + 控制台 / HTTP 零异常 ---------- */
  for (const [w, h, label] of [[1440, 900, 'desktop'], [1024, 768, 'ipad'], [390, 844, 'phone']]) {
    await page.setViewport({ width: w, height: h });
    await sleep(400);
    await nav('verify', 450);
    const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    ok(`no-h-overflow-${label}-verify`, noOverflow);
  }
  await page.setViewport({ width: 1440, height: 900 });
  ok('zero-console-errors', errors.length === 0, [...new Set(errors)].slice(0, 8));
  ok('zero-http-4xx-5xx', bad.length === 0, bad.slice(0, 8));
} finally {
  if (browser) await browser.close().catch(() => {});
  app.kill();
  mock.close();
}

await writeFile(new URL('w611-results.json', ART), JSON.stringify(R, null, 2));
console.log(`PASS ${R.pass.length}`);
R.pass.forEach(n => console.log('  ✓ ' + n));
if (R.fail.length) {
  console.log(`FAIL ${R.fail.length}`);
  R.fail.forEach(n => console.log('  ✗ ' + n));
  process.exit(1);
}
console.log('W6.11 ALL PASS');