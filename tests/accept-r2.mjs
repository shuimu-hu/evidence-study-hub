import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

// ---- 生成 3 页文字层 PDF 课件 ----
function makePdf(pages) {
  const objs = [];
  const n = pages.length;
  const pageIds = pages.map((_, i) => 3 + i);
  const fontId = 3 + n, contentStart = 4 + n;
  objs[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${n} >>`;
  pages.forEach((text, i) => {
    objs[3 + i] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentStart + i} 0 R >>`;
    const stream = `BT /F1 12 Tf 72 720 Td (${text.replace(/[()\\]/g, '\\$&')}) Tj ET`;
    objs[contentStart + i] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  objs[fontId] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`;
  let out = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 1; i < objs.length; i++) {
    offsets[i] = out.length;
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n` + offsets.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'binary');
}
fs.mkdirSync('tests/artifacts', { recursive: true });
fs.writeFileSync('tests/artifacts/courseware.pdf', makePdf([
  'Chapter 1 Limits: the limit of a function describes its behavior near a point.',
  'Chapter 2 Derivatives: the derivative measures instantaneous rate of change.',
  'Chapter 3 Integrals: the definite integral accumulates quantities over an interval.',
]));

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [], bad = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
page.on('dialog', d => d.accept());
await page.goto('http://127.0.0.1:8790/', { waitUntil: 'networkidle0' });

// ---- A. 一手检索：stub SSE → 5 阶段进度 + 引用复制 + 联动 ----
await page.evaluate(() => {
  const origFetch = window.fetch.bind(window);
  const QUESTION = 'Transformer 论文在 WMT14 英德翻译任务上的 BLEU 值是多少？';
  window.__question = QUESTION;
  const report = {
    verdict: '已证实', conclusion: 'BLEU 28.4，超过此前最好模型 2.0 以上。',
    route: { type: 'paper', language: 'en', bilingual_search: true }, elapsed_ms: 4200,
    evidence: [
      { title: 'Attention Is All You Need', author_or_issuer: 'Vaswani et al.', date: '2017-06-12', doi: '10.48550/arXiv.1706.03762', url: 'https://arxiv.org/abs/1706.03762', locator: 'Table 2, WMT14 EN-DE', quote: 'Our model achieves 28.4 BLEU on the WMT 2014 English-to-German translation task.', access: 'full_text', source_kind: 'primary' },
      { title: 'Neural Machine Translation by Jointly Learning to Align and Translate', author_or_issuer: 'Bahdanau et al.', date: '2014-09-01', url: 'https://arxiv.org/abs/1409.0473', locator: 'Abstract', quote: 'We conjecture that the use of a fixed-length vector is a bottleneck.', access: 'abstract_only', source_kind: 'primary' },
    ],
    access: { pages_read: 2, full_text: 1, abstract_only: 1, toc_only: 0, failed: 0 },
  };
  const events = [
    ['step', { type: 'phase', phase: 'route', route: { type: 'paper', language: 'en', bilingual: true } }],
    ['step', { step: 'search', source: 'built-in(ddg)', query: 'attention is all you need bleu', hits: 6 }],
    ['step', { type: 'phase', phase: 'selected', sources: ['a', 'b'] }],
    ['step', { step: 'fetch', url: 'https://arxiv.org/abs/1706.03762', access: 'full_text' }],
    ['step', { step: 'crossref', doi: '10.48550/arXiv.1706.03762', found: true }],
    ['step', { type: 'phase', phase: 'verdict', verdict: '已证实', evidence: 2 }],
    ['report', report],
  ];
  window.fetch = (url, opts) => {
    if (String(url).includes('/api/primary-sources/stream')) {
      const body = new ReadableStream({
        async start(c) {
          const enc = new TextEncoder();
          for (const [ev, data] of events) {
            c.enqueue(enc.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
            await new Promise(r => setTimeout(r, 150));
          }
          c.close();
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    }
    return origFetch(url, opts);
  };
  navigator.clipboard.writeText = async t => { window.__copied = t; };
  document.querySelector('.nav-item[data-view="search"]').click();
});
await page.evaluate(() => {
  const input = document.getElementById('input');
  input.value = window.__question;
  input.dispatchEvent(new Event('input'));
  document.getElementById('sendBtn').click();
});
await new Promise(r => setTimeout(r, 400));
const midProgress = await page.evaluate(() => ({
  stages: document.querySelectorAll('.wl-stage').length,
  active: document.querySelectorAll('.wl-stage.active').length,
  done: document.querySelectorAll('.wl-stage.done').length,
}));
await page.waitForSelector('.evidence-card', { timeout: 8000 });
await new Promise(r => setTimeout(r, 300));
const finalProgress = await page.evaluate(() => ({
  allDone: document.querySelectorAll('.wl-stage.done').length === 5,
  citeBtns: document.querySelectorAll('.ev-cite-btn').length,
  actBtns: document.querySelectorAll('.ev-act-btn').length,
}));
// 三种引用格式复制
const cites = {};
for (const fmt of ['GB/T 7714', 'BibTeX', 'MD 脚注']) {
  await page.evaluate(f => [...document.querySelectorAll('.ev-cite-btn')].find(b => b.textContent === f).click(), fmt);
  await new Promise(r => setTimeout(r, 150));
  cites[fmt] = await page.evaluate(() => window.__copied);
}
const toastShown = await page.evaluate(() => document.querySelector('.search-toast')?.classList.contains('show'));
await page.screenshot({ path: 'tests/artifacts/r2-search-evidence.png' });
// 存入复习卡
const cardsBefore = await page.evaluate(() => +document.getElementById('topCardCount').textContent);
await page.evaluate(() => document.querySelector('.ev-act-btn').click());
await new Promise(r => setTimeout(r, 300));
const cardsAfter = await page.evaluate(() => +document.getElementById('topCardCount').textContent);
// 送进依据核查
await page.evaluate(() => [...document.querySelectorAll('.ev-act-btn')].find(b => b.textContent.includes('送进依据核查')).click());
await new Promise(r => setTimeout(r, 500));
const handoff = await page.evaluate(() => ({
  verifyVisible: !document.getElementById('view-verify').hidden,
  claim: document.getElementById('claim').value,
  sources: [...document.querySelectorAll('#source-list .source-heading')].map(l => l.textContent),
  checked: [...document.querySelectorAll('#source-list input')].every(i => i.checked),
  note: document.getElementById('pdf-status').textContent,
}));

// ---- B. 智能召回 ----
await page.evaluate(() => {
  const material = [
    '本研究在甲大学招募 80 名大一学生，随机分为练习组与对照组，每组 40 人。',
    '练习组和对照组的测验平均分分别为 85 分和 80 分，组间平均差为 5 分。',
    '实验材料使用统一编号，电子记录按日期归档，便于追溯。',
    '随机分组保证了两组基线水平一致，学习时长与内容完全相同。',
    '95% 置信区间为 2 至 8 分，预设分析在实验前登记。',
    '图书馆报告厅每周三下午举办科研方法讲座，欢迎旁听。',
    '测验采用闭卷形式，满分 100 分，两组使用同一份试卷。',
    '校园网覆盖全部教学楼，宿舍区夜间限速。',
  ].join('\n\n');
  const ta = document.getElementById('material');
  ta.value = material;
  ta.dispatchEvent(new Event('input'));
  document.getElementById('load-material').click();
  const claim = document.getElementById('claim');
  claim.value = '随机分组后练习组测验平均分比对照组高 5 分，95% 置信区间为 2 至 8 分。';
  claim.dispatchEvent(new Event('input'));
});
await new Promise(r => setTimeout(r, 200));
await page.evaluate(() => document.getElementById('smart-recall').click());
await new Promise(r => setTimeout(r, 200));
const recall = await page.evaluate(() => {
  const sections = [...document.querySelectorAll('#source-list .source')];
  return {
    topChips: sections.slice(0, 5).every(s => s.querySelector('.recall-chip.top')),
    topChecked: sections.slice(0, 5).every(s => s.querySelector('input').checked),
    chipTexts: sections.slice(0, 5).map(s => s.querySelector('.recall-chip')?.textContent),
    status: document.getElementById('recall-status').textContent,
    total: sections.length,
  };
});

await page.screenshot({ path: 'tests/artifacts/r2-verify-recall.png' });

// ---- 争点 → 辅助学习 + MD 导出（示例演练有 insufficient 争点） ----
await page.evaluate(() => document.getElementById('mode-demo').click());
await new Promise(r => setTimeout(r, 400));
const tutorBtnCount = await page.evaluate(() => document.querySelectorAll('.issue-tutor-btn').length);
await page.evaluate(() => {
  let captured = null;
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = b => { captured = b; return orig(b); };
  document.getElementById('export-report').click();
  URL.createObjectURL = orig;
  window.__md = captured;
});
const mdText = await page.evaluate(async () => window.__md ? await window.__md.text() : '');
const mdOk = mdText.includes('# 依据核查报告') && mdText.includes('**判定**') && mdText.includes('当前证据不足');
await page.evaluate(() => document.querySelector('.issue-tutor-btn').click());
await new Promise(r => setTimeout(r, 700));
const disputeJump = await page.evaluate(() => ({
  learnVisible: !document.getElementById('view-learn').hidden,
  title: document.querySelector('.tutor-chat-title strong')?.textContent || '',
  contextParas: document.querySelectorAll('.tutor-context-preview .tutor-para').length,
}));

// ---- C. 辅助学习：PDF 课件导入 ----
await page.evaluate(() => document.querySelector('[data-mode="free"]').click());
await new Promise(r => setTimeout(r, 300));
const pdfBuf = fs.readFileSync('tests/artifacts/courseware.pdf');
await page.evaluate(async (b64) => {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const file = new File([arr], 'courseware.pdf', { type: 'application/pdf' });
  const dt = new DataTransfer(); dt.items.add(file);
  const input = document.querySelector('[data-field="pdf-file"]');
  input.files = dt.files;
  input.dispatchEvent(new Event('change'));
}, pdfBuf.toString('base64'));
await page.waitForSelector('.tutor-pdf-preview', { timeout: 15000 });
const pdfImport = await page.evaluate(() => ({
  status: document.querySelector('.tutor-pdf-status')?.textContent || '',
  previewTags: [...document.querySelectorAll('.tutor-pdf-preview .tutor-para-tag')].map(t => t.textContent),
  total: document.querySelector('.tutor-pdf-total')?.textContent || '',
  hasRange: !!document.querySelector('[data-field="pdf-from"]') && !!document.querySelector('[data-field="pdf-to"]'),
}));
await page.screenshot({ path: 'tests/artifacts/r2-tutor-pdf.png' });
await page.evaluate(() => {
  const to = document.querySelector('[data-field="pdf-to"]');
  to.value = '2';
  to.dispatchEvent(new Event('change'));
});
await new Promise(r => setTimeout(r, 200));
const rangeNarrow = await page.evaluate(() => document.querySelector('.tutor-pdf-preview .tutor-hint-text')?.textContent || '');

// ---- 剧本通关 → 去刷题检验 ----
await page.evaluate(() => document.querySelector('[data-mode="demo"]').click());
await new Promise(r => setTimeout(r, 300));
await page.evaluate(() => document.querySelector('[data-script="math-limit"]').click());
await new Promise(r => setTimeout(r, 400));
const quickDrill = await page.evaluate(() => !!document.querySelector('.tutor-action-drill'));
for (let i = 0; i < 8; i++) {
  const done = await page.evaluate(() => !!document.querySelector('.tutor-done-card'));
  if (done) break;
  const clicked = await page.evaluate(() => {
    const c = document.querySelector('.tutor-capsule.correct');
    if (c) { c.click(); return true; }
    return false;
  });
  if (!clicked) break;
  await new Promise(r => setTimeout(r, 800));
}
const doneCard = await page.evaluate(() => ({
  done: !!document.querySelector('.tutor-done-card'),
  drillBtn: !!document.querySelector('.tutor-done-drill'),
}));
await page.screenshot({ path: 'tests/artifacts/r2-tutor-done.png' });
await page.evaluate(() => document.querySelector('.tutor-done-drill')?.click());
await new Promise(r => setTimeout(r, 1200));
const drillJump = await page.evaluate(() => ({
  practiceVisible: !document.getElementById('view-practice').hidden,
  hasCard: !!document.querySelector('.qz-card'),
  activeBank: document.querySelector('.qz-bank-tab.active')?.textContent || '',
}));

console.log(JSON.stringify({
  midProgress, finalProgress,
  citeGbt: cites['GB/T 7714'], citeBib: cites.BibTeX?.slice(0, 60), citeMd: cites['MD 脚注']?.slice(0, 60),
  toastShown, cardsBefore, cardsAfter, handoff, recall, tutorBtnCount, mdOk, disputeJump,
  pdfImport, rangeNarrow, quickDrill, doneCard, drillJump,
  bad, errors: [...new Set(errors)],
}, null, 2));
await browser.close();