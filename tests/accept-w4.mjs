// Wave 4 · 分支 2/3 进阶验收：一手检索批量核查 + 依据核查本地材料库 + 整篇汇报稿批量体检
// 运行：先启动 PORT=8790 node server.mjs，再 node tests/accept-w4.mjs
// 批量核查的 /api/primary-sources/stream 用页内 fetch mock（SSE + 可中止），不依赖任何真实 API Key。
import puppeteer from 'puppeteer-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const BASE = 'http://127.0.0.1:8790/';
const ART = new URL('./artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'] });
await browser.defaultBrowserContext().overridePermissions('http://127.0.0.1:8790', ['clipboard-read', 'clipboard-write']);
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [], bad = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
page.on('dialog', d => d.accept());
const shot = name => page.screenshot({ path: fileURLToPath(new URL(name, ART)) });
const nav = async (view, ms = 700) => { await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view); await sleep(ms); };
const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const vis = sel => page.evaluate(s => { const n = document.querySelector(s); return !!n && !n.hidden && n.offsetParent !== null; }, sel);
const txt = sel => page.evaluate(s => document.querySelector(s)?.textContent || '', sel);
const click = sel => page.evaluate(s => { const n = document.querySelector(s); if (!n) return false; n.click(); return true; }, sel);
const lastExport = () => page.evaluate(async () => { const b = window.__exports[window.__exports.length - 1]; return b ? await b.text() : ''; });
async function waitFor(fn, timeout = 20000, step = 250) {
  const t0 = Date.now();
  for (;;) {
    if (await fn()) return true;
    if (Date.now() - t0 > timeout) return false;
    await sleep(step);
  }
}

/* ---- 页内 mock：一手检索 SSE（可中止） + 导出 blob 捕获 ---- */
await page.evaluateOnNewDocument(() => {
  const origFetch = window.fetch.bind(window);
  const origCreate = URL.createObjectURL.bind(URL);
  window.__exports = [];
  window.__streamCalls = [];
  URL.createObjectURL = (blob) => { window.__exports.push(blob); return origCreate(blob); };
  const ev = (title, url, quote, extra = {}) => ({
    title, url, quote, locator: '演示定位', date: '2024-01', author_or_issuer: '演示发布方',
    source_kind: 'primary', access: 'full_text', supports: 'direct', ...extra,
  });
  function makeReport(q) {
    if (/BLEU/i.test(q)) return {
      verdict: '已证实', conclusion: '演示核查：BLEU 28.4 与原始论文一致。',
      route: { type: 'paper', language: 'zh' }, elapsed_ms: 1200, gaps: [],
      evidence: [
        ev('Attention Is All You Need', 'https://aclanthology.org/P17-1056/', 'We achieved 28.4 BLEU on the WMT 2014 English-to-German translation task.', { author_or_issuer: 'Vaswani et al. · NeurIPS', date: '2017-12', locator: 'Table 2' }),
        ev('ACL Anthology 论文页', 'https://aclanthology.org/P17-1056.pdf', 'Our model achieves 28.4 BLEU, improving over the existing best results.', { locator: 'Abstract' }),
      ],
    };
    if (/GDP|134\.9/.test(q)) return {
      verdict: '部分证实', conclusion: '演示核查：总量与增速来自统计公报，口径需注意。',
      route: { type: 'stat', language: 'zh' }, elapsed_ms: 1500, gaps: ['未读取全文附件'],
      evidence: [
        ev('国家统计局：2024 年国民经济运行情况', 'https://www.stats.gov.cn/sj/zxfb/202501/t20250117_1958332.html', '全年国内生产总值 1349084 亿元，比上年增长 5.0%。', { author_or_issuer: '国家统计局', date: '2025-01-17' }),
        ev('统计公报摘要页', 'https://www.stats.gov.cn/sj/zxfb/', '初步核算，全年国内生产总值比上年增长 5.0%。', { access: 'abstract_only', supports: 'indirect' }),
      ],
    };
    return {
      verdict: '未证实', conclusion: '演示核查：未找到爱因斯坦说过此话的原始出处。',
      route: { type: 'quote', language: 'zh' }, elapsed_ms: 900, gaps: ['无可靠原始来源'],
      evidence: [ev('Quote Investigator：复利奇迹考据', 'https://quoteinvestigator.com/2012/05/03/compound-interest/', 'No substantive evidence supports the claim that Einstein made this remark.', { author_or_issuer: 'Quote Investigator', date: '2012-05-03', source_kind: 'secondary' })],
    };
  }
  window.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (!url.includes('/api/primary-sources/stream')) return origFetch(input, init);
    let q = '';
    try { q = JSON.parse(init.body || '{}').question || ''; } catch { /* ignore */ }
    window.__streamCalls.push(q);
    const report = makeReport(q);
    const steps = [
      { type: 'phase', phase: 'route', route: report.route },
      { step: 'search', source: 'built-in(stats-index)', query: q.slice(0, 24), hits: 4 },
      { type: 'phase', phase: 'selected', sources: report.evidence.map(e => e.url) },
      { type: 'phase', phase: 'verdict', verdict: report.verdict, evidence: report.evidence.length },
    ];
    const signal = init.signal;
    const stream = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        const send = (event, data) => controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        const timers = [];
        let i = 0;
        const fail = () => { timers.forEach(clearTimeout); try { controller.error(new DOMException('Aborted', 'AbortError')); } catch { /* closed */ } };
        const tick = () => {
          if (signal?.aborted) { fail(); return; }
          if (i < steps.length) { send('step', steps[i++]); timers.push(setTimeout(tick, 320)); return; }
          send('report', report);
          controller.close();
        };
        timers.push(setTimeout(tick, 120));
        signal?.addEventListener('abort', fail);
      },
    });
    return Promise.resolve(new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
  };
});

await page.goto(BASE, { waitUntil: 'networkidle0' });

/* ================= A. 一手检索 · 批量核查（1440×900） ================= */
await nav('search');
await click('#modeBatch'); await sleep(300);
ok('batch-mode-visible', await vis('#batchArea'));
ok('batch-composer-hidden', await page.evaluate(() => document.querySelector('.view-search').classList.contains('batch-mode')));
await click('#batchDemo'); await sleep(150);
ok('batch-demo-filled', (await page.evaluate(() => document.getElementById('batchInput').value)).includes('BLEU'));
// 拆句 + 编辑 + 删除
await page.evaluate(() => { const t = document.getElementById('batchInput'); t.value += '\n这是第四句，用于删除测试。'; });
await click('#batchSplit'); await sleep(200);
ok('batch-split-4', await page.evaluate(() => document.querySelectorAll('.batch-pre-row').length === 4));
await page.evaluate(() => { const inp = document.querySelector('.batch-pre-text'); inp.value += '（请核对原始论文）'; inp.dispatchEvent(new Event('input', { bubbles: true })); });
await page.evaluate(() => [...document.querySelectorAll('.batch-pre-del')].at(-1).click()); await sleep(150);
ok('batch-delete-4th', await page.evaluate(() => document.querySelectorAll('.batch-pre-row').length === 3));
ok('batch-run-enabled', await page.evaluate(() => !document.getElementById('batchRun').disabled));
// 第一轮：中途停止剩余
await click('#batchRun'); await sleep(550);
ok('batch-stop-visible', await vis('#batchStop'));
ok('batch-progress-live', /已完成 \d \/ 3/.test(await txt('#batchProgress')));
ok('batch-running-badge', await page.evaluate(() => !!document.querySelector('.batch-running')));
await shot('w4-batch-running.png');
await click('#batchStop'); await sleep(700);
ok('batch-stopped-progress', (await txt('#batchProgress')).includes('已停止'));
ok('batch-stopped-badge', await page.evaluate(() => [...document.querySelectorAll('.batch-badge')].some(b => b.textContent === '已停止')));
ok('batch-run-reenabled', await page.evaluate(() => !document.getElementById('batchRun').disabled));
// 第二轮：完整跑完 3 句
await click('#batchRun');
ok('batch-all-done', await waitFor(async () => (await txt('#batchProgress')).includes('已完成 3 / 3')));
const table = await page.evaluate(() => [...document.querySelectorAll('#batchTable .batch-row:not(.batch-row-head)')].map(r => ({
  badge: r.querySelector('.batch-col-badge')?.textContent,
  count: r.querySelector('.batch-col-count')?.textContent,
  time: r.querySelector('.batch-col-time')?.textContent,
})));
ok('batch-3-rows', table.length === 3, table.length);
ok('batch-verdicts', JSON.stringify(table.map(r => r.badge)) === JSON.stringify(['已证实', '部分证实', '未证实']), table.map(r => r.badge));
ok('batch-evidence-counts', JSON.stringify(table.map(r => r.count)) === JSON.stringify(['2', '2', '1']), table.map(r => r.count));
ok('batch-elapsed', table.every(r => /s$/.test(r.time || '')), table.map(r => r.time));
await shot('w4-batch-done.png');
// 展开第 1 行：证据卡 + 工作记录 + GB/T 7714 复制
await page.evaluate(() => document.querySelector('#batchTable .batch-row:not(.batch-row-head)').click()); await sleep(250);
ok('batch-detail-evidence', await vis('#batchTable .batch-detail .evidence-card'));
ok('batch-detail-worklog', await page.evaluate(() => !!document.querySelector('#batchTable .batch-detail .work-log')));
ok('batch-quote', (await txt('#batchTable .batch-detail .ev-quote')).includes('28.4'));
await page.evaluate(() => [...document.querySelectorAll('#batchTable .batch-detail .ev-cite-btn')].find(b => b.textContent === 'GB/T 7714')?.click());
await sleep(300);
const clip = await page.evaluate(() => navigator.clipboard.readText());
ok('batch-gbt-clipboard', clip.includes('[EB/OL]') && clip.includes('Attention'), clip.slice(0, 60));
await shot('w4-batch-evidence.png');
// 导出 Markdown
await click('#batchExport'); await sleep(300);
const batchMd = await lastExport();
ok('batch-export-md', batchMd.includes('# 一手检索 · 批量核查汇总') && batchMd.includes('| 1 |') && batchMd.includes('| 3 |') && batchMd.includes('[EB/OL]'));
await writeFile(new URL('w4-batch-summary.md', ART), batchMd);
// 移动端 390×844
await page.setViewport({ width: 390, height: 844 }); await sleep(450);
ok('batch-mobile-no-overflow', await noOverflow());
ok('batch-mobile-5-cols', await page.evaluate(() => getComputedStyle(document.querySelector('#batchTable .batch-row')).gridTemplateColumns.split(' ').length === 5));
await shot('w4-batch-mobile.png');
await page.setViewport({ width: 1440, height: 900 }); await sleep(350);

/* ================= B. 依据核查 · 本地材料库 ================= */
await nav('verify');
await click('#mode-live'); await sleep(300);
const MD = '# 研究方法\n\n研究在甲大学招募 80 名大一学生，随机分为练习组与对照组。\n\n每组 40 人，两组学习相同内容，时长一致。\n\n# 实验结果\n\n练习组和对照组的测验平均分分别为 85 分和 80 分。\n';
await page.evaluate((md) => {
  const file = new File([md], '实验材料.md', { type: 'text/markdown' });
  const dt = new DataTransfer(); dt.items.add(file);
  const input = document.getElementById('pdf-file');
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}, MD);
await sleep(500);
ok('md-3-paragraphs', await page.evaluate(() => document.querySelectorAll('#source-list .source').length === 3));
ok('md-section-labels', await page.evaluate(() => {
  const labels = [...document.querySelectorAll('#source-list .source-heading')].map(l => l.textContent);
  return labels.filter(l => l.includes('§ 研究方法')).length === 2 && labels.some(l => l.includes('§ 实验结果'));
}));
ok('md-import-message', (await txt('#pdf-status')).includes('智能分段'));
await shot('w4-material-md.png');
// 示例课表 → 用于课程绑定
await nav('schedule');
await click('#ttSampleBtn'); await sleep(400);
await nav('verify');
await click('#save-material'); await sleep(250);
ok('save-dialog-open', await page.evaluate(() => !!document.querySelector('.mat-dialog[open]')));
const courseName = await page.evaluate(() => {
  const dlg = document.querySelector('.mat-dialog');
  dlg.querySelector('input').value = '注意力实验原始材料';
  const sel = dlg.querySelector('select');
  sel.selectedIndex = 1;
  return sel.options[1]?.textContent || '';
});
await page.evaluate(() => [...document.querySelectorAll('.mat-dialog .m-btn')].find(b => b.textContent.includes('存入材料库'))?.click());
await sleep(350);
ok('material-saved-count', (await txt('#mat-lib-toggle')).includes('(1)'));
ok('material-row-course', await page.evaluate(name => {
  const row = document.querySelector('#mat-lib-list .mat-row');
  return !!row && row.textContent.includes('注意力实验原始材料') && row.textContent.includes(name);
}, courseName));
await shot('w4-material-saved.png');
// 刷新后持久化 + 一键载入
await page.reload({ waitUntil: 'networkidle0' });
await nav('verify'); await click('#mode-live'); await sleep(300);
ok('material-persisted', (await txt('#mat-lib-toggle')).includes('(1)'));
await click('#mat-lib-toggle'); await sleep(200);
await click('#mat-lib-list .mat-load'); await sleep(400);
ok('material-reload', (await txt('#pdf-status')).includes('已从本地材料库载入'));
ok('material-reload-3-paragraphs', await page.evaluate(() => document.querySelectorAll('#source-list .source').length === 3));
// Ctrl+K 搜索材料 → Enter 载入
await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control'); await sleep(300);
await page.type('.cp-input', '注意力实验'); await sleep(450);
ok('palette-material-group', await page.evaluate(() => [...document.querySelectorAll('.cp-group')].some(g => g.textContent === '本地材料库')));
await shot('w4-palette-material.png');
await page.keyboard.press('Enter'); await sleep(600);
ok('palette-enter-loads', await page.evaluate(() => !document.getElementById('view-verify').hidden && document.getElementById('pdf-status').textContent.includes('已从本地材料库载入')));
// 课程空间展示 + 一键打开
await nav('schedule');
await page.evaluate(() => document.querySelector('.tt-course')?.click()); await sleep(400);
await click('#fSpaceBtn'); await sleep(500);
ok('course-space-material', await page.evaluate(name => {
  const secs = [...document.querySelectorAll('.cs-panel .cs-sec')];
  const sec = secs.find(s => s.textContent.includes('本课本地材料'));
  return !!sec && sec.textContent.includes(name);
}, '注意力实验原始材料'));
await shot('w4-course-material.png');
await page.evaluate(() => [...document.querySelectorAll('.cs-panel .cs-mat-row .cs-mini-btn')].find(b => b.textContent.includes('打开核查'))?.click());
await sleep(600);
ok('course-space-open-verify', await page.evaluate(() => !document.getElementById('view-verify').hidden && document.getElementById('pdf-status').textContent.includes('已从本地材料库载入')));
// 改绑课程 → 解绑
await click('#mat-lib-toggle'); await sleep(150);
await page.evaluate(() => { const sel = document.querySelector('#mat-lib-list .mat-course'); sel.value = ''; sel.dispatchEvent(new Event('change', { bubbles: true })); });
await sleep(250);
ok('material-rebind', await page.evaluate(name => {
  const meta = document.querySelector('#mat-lib-list .mat-meta');
  return !!meta && !meta.textContent.includes(name);
}, courseName));
// 备份：含 materials、不含任何 API Key
await click('#llmBtn'); await sleep(300);
await page.evaluate(() => {
  document.getElementById('llmBase').value = 'https://mock.example/v1';
  document.getElementById('llmKey').value = 'sk-W4-SECRET-KEY';
  document.getElementById('llmModel').value = 'w4-model';
});
await click('#llmSave'); await sleep(300);
await click('#llmBtn'); await sleep(300);
await click('#backupExport'); await sleep(350);
const backupRaw = await lastExport();
let backup = null;
try { backup = JSON.parse(backupRaw); } catch { /* fail below */ }
ok('backup-has-materials', backup?.data?.verifyMaterials?.length === 1 && backup.data.verifyMaterials[0].title === '注意力实验原始材料');
ok('backup-no-api-key', !backupRaw.includes('sk-W4-SECRET-KEY') && !backupRaw.includes('llmProfiles') && !backupRaw.includes('tavilyKey'));
await writeFile(new URL('w4-backup.json', ART), backupRaw);
await click('#llmCancel'); await sleep(200);
// 删除材料（confirm 自动接受）
await click('#mat-lib-toggle'); await sleep(150);
await click('#mat-lib-list .mat-del'); await sleep(300);
ok('material-deleted', (await txt('#mat-lib-toggle')).includes('(0)'));

/* ================= C. 整篇汇报稿批量体检（示例演练，免 Key） ================= */
await nav('verify');
await click('#mode-demo'); await sleep(250);
await click('#claim-batch'); await sleep(250);
ok('draft-demo-visible', await vis('#draft-demo-box'));
ok('draft-demo-4-lines', await page.evaluate(() => document.getElementById('draft-demo-text').textContent.trim().split('\n').length === 4));
ok('draft-single-hidden', await page.evaluate(() => document.getElementById('single-claim-box').hidden));
await click('#draft-run');
ok('draft-all-done', await waitFor(async () => (await txt('#draft-progress')).includes('已完成 4 / 4'), 15000));
const stats = await page.evaluate(() => [...document.querySelectorAll('.draft-stat-num')].map(n => n.textContent));
ok('draft-stats-4-2-1-1', JSON.stringify(stats) === JSON.stringify(['4', '2', '1', '1']), stats);
ok('draft-pass-after-badge', await page.evaluate(() => [...document.querySelectorAll('.draft-badge')].some(b => b.textContent === '补证后通过')));
await shot('w4-draft-dashboard.png');
// 展开第 3 句（与原文矛盾）：引文点击高亮 + 拆解按钮
await page.evaluate(() => document.querySelectorAll('.draft-item-head')[2].click()); await sleep(250);
ok('draft-contradicted-detail', await page.evaluate(() => document.querySelectorAll('.draft-item')[2].textContent.includes('8 分是 95% 置信区间的上限')));
ok('draft-tutor-btn', await page.evaluate(() => [...document.querySelectorAll('.draft-item')[2].querySelectorAll('.issue-tutor-btn')].some(b => b.textContent.includes('去辅助学习拆解'))));
await page.evaluate(() => document.querySelectorAll('.draft-item')[2].querySelector('.citation')?.click()); await sleep(400);
ok('draft-citation-highlight', await page.evaluate(() => {
  const mark = document.querySelector('#source-result blockquote mark');
  return !!mark && mark.textContent.includes('85 分');
}));
await shot('w4-draft-citation.png');
// 展开第 4 句：两轮补证
await page.evaluate(() => document.querySelectorAll('.draft-item-head')[3].click()); await sleep(250);
ok('draft-two-rounds', await page.evaluate(() => {
  const body = document.querySelectorAll('.draft-item')[3];
  return body.textContent.includes('第 1 轮') && body.textContent.includes('第 2 轮') && body.textContent.includes('先前判断') && body.textContent.includes('当前判断');
}));
// 导出整篇体检报告
ok('draft-export-visible', await vis('#draft-export'));
await click('#draft-export'); await sleep(300);
const draftMd = await lastExport();
ok('draft-export-md', draftMd.includes('# 依据核查 · 整篇体检报告') && draftMd.includes('有据支持 2') && draftMd.includes('补证后通过') && draftMd.includes('| 4 |'));
await writeFile(new URL('w4-draft-report.md', ART), draftMd);
// 移动端 + 主题
await page.setViewport({ width: 390, height: 844 }); await sleep(450);
ok('draft-mobile-no-overflow', await noOverflow());
await shot('w4-draft-mobile.png');
await page.setViewport({ width: 1440, height: 900 }); await sleep(350);
await click('#themeBtn'); await sleep(450);
ok('light-theme-no-overflow', await noOverflow());
await shot('w4-light-theme.png');
await click('#themeBtn'); await sleep(300);

/* ================= D. 控制台与网络 ================= */
ok('zero-console-errors', errors.length === 0, errors.slice(0, 5));
ok('zero-http-4xx-5xx', bad.length === 0, bad.slice(0, 5));

await browser.close();
await writeFile(new URL('w4-results.json', ART), JSON.stringify(R, null, 2));
console.log(`PASS ${R.pass.length}`);
R.pass.forEach(n => console.log('  ✓ ' + n));
if (R.fail.length) {
  console.log(`FAIL ${R.fail.length}`);
  R.fail.forEach(n => console.log('  ✗ ' + n));
  process.exit(1);
}
console.log('W4 ALL PASS');