// Wave 6.9 · 历届 76 套四级真题懒加载 + 76 篇真题作文 + 希沃白板 2 Bug 修复验收
// 自包含：脚本内自起应用服务（8796）；产物全部写入 tests/artifacts/w69-*
// 运行：node tests/accept-w69.mjs
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ART = new URL('../artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: '8796', HOST: '127.0.0.1' },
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
const BASE = 'http://127.0.0.1:8796/';

let browser;
try {
  ok('server-up', await waitUp(8796));

  /* ---------- A. 静态数据：76 套索引 + 单卷结构 + SW 红线 ---------- */
  const idx = await (await fetch(BASE + 'modules/quiz/assets/cet4-archive/index.json')).json();
  ok('archive-index-76-sets', Array.isArray(idx) && idx.length === 76, idx.length);
  const years = [...new Set(idx.map(e => e.year))].sort((a, b) => a - b);
  ok('archive-years-2015-2026', years[0] === 2015 && years[years.length - 1] === 2026 && years.length === 12, years);
  ok('archive-index-desc', idx.every((e, i) => i === 0 || idx[i - 1].year >= e.year));
  ok('archive-index-fields', idx.every(e => e.id && e.source && e.questionCount > 0 && e.readingCount === 10 && e.clozeCount === 10 && e.matchCount === 10 && e.hasTranslation && e.hasWriting));
  const one = await (await fetch(BASE + 'modules/quiz/assets/cet4-archive/cet4-2025-12-1.json')).json();
  ok('set-2025-12-1-57q', one.questions.length === 57, one.questions.length);
  const swText = await (await fetch(BASE + 'sw.js')).text();
  ok('sw-version-current', /VERSION = '(?:quiz-views|w61[01]|w612[ab]|pack-hub|ui-polish|packs-decoupled)-v\d+'/.test(swText));
  ok('sw-no-archive-precache', !swText.includes('cet4-archive/cet4-') && !swText.includes('cet4-essays.json'));
  const cet = await (await fetch(BASE + 'modules/quiz/assets/cet-english.json')).json();
  ok('cet-english-untouched-60', cet.questions.length === 60);

  browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [], bad = [], reqs = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
  page.on('request', r => reqs.push(r.url()));
  page.on('dialog', d => d.accept());
  const shot = name => page.screenshot({ path: fileURLToPath(new URL(name, ART)) });
  const nav = async (view, ms = 800) => { await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view); await sleep(ms); };
  const text = sel => page.evaluate(s => document.querySelector(s)?.textContent || '', sel);
  const visible = sel => page.evaluate(s => {
    const n = document.querySelector(s);
    if (!n || n.hidden) return false;
    const cs = getComputedStyle(n);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && n.getClientRects().length > 0;
  }, sel);
  async function waitFor(fn, timeout = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeout) { if (await fn()) return true; await sleep(150); }
    return false;
  }
  const clickText = async (sel, t) => page.evaluate((s, tt) => {
    const node = [...document.querySelectorAll(s)].find(n => n.textContent.includes(tt));
    if (!node) return false;
    node.click();
    return true;
  }, sel, t);
  const jump = async n => { await page.evaluate(v => { const i = document.querySelector('.qz-jump'); i.value = String(v); i.dispatchEvent(new Event('change')); }, n); await sleep(400); };
  const setSelect = async (sel, val) => { await page.evaluate((s, v) => { const n = document.querySelector(s); n.value = v; n.dispatchEvent(new Event('change')); }, sel, val); };

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('hub.tutorial.v1', 'done'); });
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);

  /* ---------- B. 刷题页：书架大厅 → 沉浸做题页 · 考期下拉 + 毫秒懒加载 + 全题型 ---------- */
  await nav('practice', 1500);
  await page.waitForSelector('.qz-shelf-card', { timeout: 20000 });
  ok('official-shelf-cards-kept', await page.evaluate(() => document.querySelectorAll('.qz-shelf-card').length === 7));
  ok('cet-shelf-76-sets', await page.evaluate(() => [...document.querySelectorAll('.qz-shelf-card')].some(c => c.textContent.includes('四六级') && c.textContent.includes('76 套真题'))));
  // 点「开始刷题」进入四六级沉浸做题页
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('.qz-shelf-card')].find(c => c.textContent.includes('四六级'));
    [...card.querySelectorAll('button')].find(b => b.textContent.includes('开始刷题')).click();
  });
  await sleep(800);
  await page.waitForSelector('.qz-card', { timeout: 20000 });
  ok('archive-bar-visible', await visible('.qz-archive-inline') && (await text('.qz-archive-lbl')).includes('76 套'));
  ok('archive-default-curated', await page.evaluate(() => document.querySelector('.qz-archive-select').value === '') && /\/\s*60\b/.test(await text('.qz-pos')));
  // 年份快速筛选 chips 在折叠筛选面板内
  await page.evaluate(() => document.querySelector('.qz-filter-toggle').click());
  await sleep(300);
  ok('year-chips-present', await page.evaluate(() => [...document.querySelectorAll('.qz-archive-year')].map(b => b.textContent).join('|') === '全部|2026|2025|2024|2023|2022|2021|2020|2019–2015'));

  // 年份快速筛选 2025 → 下拉只剩 2025 考期
  await clickText('.qz-archive-year', '2025');
  await sleep(300);
  const y2025 = await page.evaluate(() => [...document.querySelectorAll('.qz-archive-select option')].filter(o => o.value).map(o => o.value));
  ok('year-filter-2025-6sets', y2025.length === 6 && y2025.every(v => v.startsWith('cet4-2025-')), y2025);
  await clickText('.qz-archive-year', '全部');
  await sleep(300);
  await page.evaluate(() => document.querySelector('.qz-filter-toggle').click());
  await sleep(200);

  // 毫秒懒加载 2025年12月真题·第1套
  reqs.length = 0;
  const t0 = Date.now();
  await setSelect('.qz-archive-select', 'cet4-2025-12-1');
  const loaded = await waitFor(async () => /\/\s*57\b/.test(await text('.qz-pos')));
  const loadMs = Date.now() - t0;
  ok('lazy-load-57q-fast', loaded && loadMs < 3000, { loadMs });
  ok('lazy-only-selected-set-fetched', reqs.filter(u => /cet4-archive\/cet4-\d{4}/.test(u)).length === 1 && reqs.some(u => u.includes('cet4-archive/cet4-2025-12-1.json')), reqs.filter(u => u.includes('cet4-archive')));
  ok('archive-drill-still-cet-active', await page.evaluate(() => document.querySelector('.qz-archive-select')?.value === 'cet4-2025-12-1' && document.querySelector('.quiz-root').dataset.subview === 'drill'));

  // 仔细阅读 46：左文右题
  await jump(46);
  ok('reading-split-46', await visible('.qz-split') && (await text('.qz-passage-title')).includes('阅读原文') && (await text('.qz-passage-title')).includes('Passage 1'));
  await page.evaluate(() => document.querySelector('.qz-options .qz-opt').click());
  await sleep(400);
  ok('reading-46-verdict', (await text('.qz-verdict')).includes('回答'));

  // 选词填空 26：A–O 15 选项全可见 + 判分
  await jump(26);
  ok('cloze-split-26', await visible('.qz-split') && (await text('.qz-passage-title')).includes('选词填空原文'));
  const clozeOpts = await page.evaluate(() => {
    const opts = [...document.querySelectorAll('.qz-options .qz-opt')];
    const vw = window.innerWidth;
    return {
      n: opts.length,
      keys: opts.map(o => o.querySelector('.key')?.textContent).join(''),
      allVisible: opts.every(o => { const r = o.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= vw + 1; }),
      gridCols: getComputedStyle(document.querySelector('.qz-options')).gridTemplateColumns.split(' ').length,
    };
  });
  ok('cloze-15-options-A-O-visible', clozeOpts.n === 15 && clozeOpts.keys === 'ABCDEFGHIJKLMNO' && clozeOpts.allVisible && clozeOpts.gridCols >= 3, clozeOpts);
  await page.evaluate(() => [...document.querySelectorAll('.qz-options .qz-opt')].find(o => o.querySelector('.key')?.textContent === 'C').click());
  await sleep(400);
  ok('cloze-26-correct-C', (await text('.qz-verdict')).includes('回答正确'));
  await shot('w69-cet4-archive.png');

  // 信息匹配 36：段落可选 + 判分
  await jump(36);
  ok('match-split-36', await visible('.qz-split') && (await text('.qz-passage-title')).includes('长篇阅读原文'));
  const matchOpts = await page.evaluate(() => {
    const opts = [...document.querySelectorAll('.qz-options .qz-opt')];
    return { n: opts.length, first: opts[0]?.textContent.trim(), allVisible: opts.every(o => o.getBoundingClientRect().width > 0) };
  });
  ok('match-15-paragraph-options', matchOpts.n === 15 && matchOpts.first.includes('A 段') && matchOpts.allVisible, matchOpts);
  await page.evaluate(() => [...document.querySelectorAll('.qz-options .qz-opt')].find(o => o.querySelector('.key')?.textContent === 'E').click());
  await sleep(400);
  ok('match-36-correct-E', (await text('.qz-verdict')).includes('回答正确'));

  // 段落翻译 56 / 真题写作 57：主观题渲染
  await jump(56);
  ok('translation-56-subjective', (await text('.qz-card')).includes('段落翻译') && await visible('.qz-draft'));
  await clickText('.qz-selfmark .qz-btn', '点开答案');
  await sleep(400);
  ok('translation-56-sample', (await text('.qz-ans')).length > 100);
  await jump(57);
  ok('writing-57-directions', (await text('.qz-stem')).includes('Directions') && (await text('.qz-card')).includes('真题写作'));

  // 独立 uid 持久化
  const recKeys = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('evidenceQuiz.v1') || '{"records":{}}').records));
  ok('archive-uid-persisted', recKeys.some(k => k === 'cet4-2025-12-1#26') && recKeys.some(k => k === 'cet4-2025-12-1#36'), recKeys.filter(k => k.startsWith('cet4-')).slice(0, 6));

  // 切回精选原创合集 → 60 题
  await setSelect('.qz-archive-select', '');
  await sleep(600);
  ok('back-to-curated-60', /\/\s*60\b/.test(await text('.qz-pos')) && await page.evaluate(() => document.querySelector('.qz-archive-select').value === ''));

  /* ---------- C. 英语词卡 → 作文：76 篇真题作文 ---------- */
  await nav('vocab', 1200);
  await clickText('.vc-tab', '作文');
  const essaysLoaded = await waitFor(async () => (await text('.vc-essayfilter')).includes('76 篇'));
  ok('essays-76-loaded', essaysLoaded);
  await clickText('.vc-essayfilter .vc-mode', '历届四级真题作文');
  await sleep(400);
  const archiveEssayOpts = await page.evaluate(() => [...document.querySelectorAll('.vc-select.wide option')].map(o => o.value));
  ok('essay-filter-archive-76', archiveEssayOpts.length === 76 && archiveEssayOpts.every(v => v.startsWith('cet4-')), archiveEssayOpts.length);
  // 年份筛选 2025
  await page.evaluate(() => {
    const sels = [...document.querySelectorAll('.vc-essayfilter select')];
    const yearSel = sels.find(s => [...s.options].some(o => o.textContent === '2025 年'));
    yearSel.value = '2025';
    yearSel.dispatchEvent(new Event('change'));
  });
  await sleep(400);
  const y2025essays = await page.evaluate(() => [...document.querySelectorAll('.vc-select.wide option')].map(o => o.value));
  ok('essay-year-2025-6hits', y2025essays.length === 6 && y2025essays.every(v => v.startsWith('cet4-2025-')), y2025essays);
  // 点开一篇：Directions + 范文 + 挖空
  ok('essay-directions-shown', (await text('.vc-essayprompt')).includes('Directions'));
  ok('essay-paragraphs-shown', await page.evaluate(() => document.querySelectorAll('.vc-essaytext .vc-para').length >= 2));
  ok('essay-highlight-marks', await page.evaluate(() => document.querySelectorAll('.vc-essaytext .vc-hl').length >= 3));
  await clickText('.vc-essaytools .vc-btn', '一键挖空背诵');
  await sleep(400);
  const blanks = await page.evaluate(() => [...document.querySelectorAll('.vc-essaytext .vc-hl.blank')].map(s => s.textContent));
  ok('essay-cloze-blanks', blanks.length >= 3 && blanks.every(t => t === '____'), blanks.length);
  await page.evaluate(() => document.querySelector('.vc-essaytext .vc-hl.blank').click());
  await sleep(250);
  ok('essay-cloze-reveal-on-click', await page.evaluate(() => {
    const s = document.querySelector('.vc-essaytext .vc-hl.blank.revealed');
    return !!s && s.textContent !== '____' && s.textContent === s.dataset.full;
  }));
  // 120–180 词字数体检
  await page.evaluate(() => {
    const ta = document.querySelector('.vc-writing-right textarea');
    ta.value = 'In recent years, online learning has become increasingly popular among college students. To begin with, it offers great flexibility, allowing students to arrange their own schedules. In addition, a wide range of courses is available, which broadens our horizons. However, excessive screen time may harm our health. From my perspective, we should strike a balance between online and offline study. Moreover, teachers can share materials instantly, and classmates can discuss problems in online groups, which greatly improves efficiency. It is advisable to set clear goals and take regular breaks to protect our eyes. Therefore, rational use of technology truly matters. Only in this way can we make the most of digital resources and achieve steady progress in our academic life.';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(300);
  ok('essay-word-count-check', (await text('.vc-countlabel')).includes('120–180') && (await text('.vc-countlabel')).includes('达标'), await text('.vc-countlabel'));
  ok('essay-ai-diff-button', await page.evaluate(() => [...document.querySelectorAll('.vc-writing-right .vc-btn')].some(b => b.textContent.includes('AI 批改'))));
  const writingRequestsBefore = reqs.filter(url => url.includes('/api/writing/evaluate')).length;
  await page.evaluate(() => [...document.querySelectorAll('.vc-writing-right .vc-btn')].find(b => b.textContent.includes('AI 批改')).click());
  await sleep(300);
  const noModelWriting = await page.evaluate(() => ({
    text: document.querySelector('.vc-airesult')?.textContent || '',
    buttonDisabled: [...document.querySelectorAll('.vc-writing-right .vc-btn')].find(b => b.textContent.includes('AI 批改'))?.disabled,
  }));
  ok('essay-no-model-local-fallback', noModelWriting.text.includes('尚未配置模型') && noModelWriting.text.includes('模型与工具设置') && !noModelWriting.buttonDisabled, noModelWriting);
  ok('essay-no-model-skips-request', reqs.filter(url => url.includes('/api/writing/evaluate')).length === writingRequestsBefore);
  await shot('w69-cet4-essays.png');
  // 关键词搜索
  await page.evaluate(() => {
    const inp = document.querySelector('.vc-essayfilter input[type="search"]');
    inp.value = 'student union';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(500);
  const searchHits = await page.evaluate(() => [...document.querySelectorAll('.vc-select.wide option')].length);
  ok('essay-search-works', searchHits >= 1 && searchHits < 6, searchHits);
  await clickText('.vc-tab', '精听与长难句');
  await page.waitForSelector('.vc-dl-tools', { timeout: 15000 });
  const deepModelHint = await page.evaluate(() => {
    const hint = [...document.querySelectorAll('.vc-dl-tools .vc-muted')].find(node => node.textContent.includes('未配置模型'));
    return { visible: !!hint && hint.getClientRects().length > 0, text: hint?.textContent || '' };
  });
  ok('deep-translation-visible-model-hint', deepModelHint.visible && deepModelHint.text.includes('模型与工具设置') && deepModelHint.text.includes('本地参考译文'), deepModelHint);

  /* ---------- D. 希沃白板 Bug 1：侧栏胶囊坞 AI / 带去辅助学习 100% 可见可点 ---------- */
  await nav('practice', 1200);
  // 从书架大厅进入沉浸做题页（草稿纸 D 键仅在题目语境生效）
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('.qz-shelf-card')].find(c => c.textContent.includes('四六级'));
    [...card.querySelectorAll('button')].find(b => b.textContent.includes('开始刷题')).click();
  });
  await sleep(800);
  await page.waitForSelector('.qz-card', { timeout: 20000 });
  await page.keyboard.press('d');
  await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
  await page.evaluate(() => document.querySelector('.qz-pad-seg-btn[data-l="side"]').click());
  await sleep(500);
  const dockCheck = await page.evaluate(() => {
    const panel = document.querySelector('.qz-pad-panel').getBoundingClientRect();
    const dock = document.querySelector('.qz-pad-dock');
    const check = document.querySelector('.qz-pad-tool.check');
    const learn = document.querySelector('.qz-pad-tool.learn');
    const inPanel = el => {
      const r = el.getBoundingClientRect();
      return r.left >= panel.left - 1 && r.right <= panel.right + 1 && r.top >= panel.top - 1 && r.bottom <= panel.bottom + 1 && r.width > 0;
    };
    const clickable = el => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!hit && (hit === el || el.contains(hit));
    };
    return {
      checkIn: inPanel(check), learnIn: inPanel(learn),
      checkClick: clickable(check), learnClick: clickable(learn),
      dockNoVOverflow: dock.scrollHeight <= dock.clientHeight + 2,
      dockRows: getComputedStyle(dock).flexWrap,
      learnLabel: learn.textContent.trim(),
      panelW: Math.round(panel.width),
    };
  });
  ok('side-dock-check-learn-visible', dockCheck.checkIn && dockCheck.learnIn, dockCheck);
  ok('side-dock-check-learn-clickable', dockCheck.checkClick && dockCheck.learnClick, dockCheck);
  ok('side-dock-no-clipping', dockCheck.dockNoVOverflow && dockCheck.dockRows === 'wrap', dockCheck);
  // 真实点击触发 AI 查草稿（无模型 → 演示提示面板）
  await page.evaluate(() => document.querySelector('.qz-pad-tool.check').click());
  await sleep(400);
  ok('side-ai-check-triggers', await visible('.qz-pad-ai') && (await text('.qz-pad-ai')).includes('AI 查草稿'));
  await page.evaluate(() => document.querySelector('.qz-pad-ai-close')?.click());
  await sleep(200);
  await shot('w69-pad-side-dock-fixed.png');

  /* ---------- E. 希沃白板 Bug 2：50% 缩放网格铺满 + 右下区域可落笔 ---------- */
  await page.evaluate(() => document.querySelector('.qz-pad-tool[data-tool="pan"]').click());
  await sleep(250);
  await page.evaluate(() => { const b = document.querySelector('.qz-pad-zoom-btn[aria-label="缩小画布"]'); b.click(); b.click(); });
  await sleep(450);
  ok('zoom-50-reached', await page.evaluate(() => document.querySelector('.qz-pad-zoom-label').textContent === '50%'));
  await page.evaluate(() => { const s = document.querySelector('.qz-pad-select'); s.value = 'axes'; s.dispatchEvent(new Event('change')); });
  await sleep(350);
  const zoomCheck = await page.evaluate(() => {
    const paper = document.querySelector('.qz-pad-paper');
    const bg = document.querySelector('.qz-pad-bg');
    const canvas = document.querySelector('.qz-pad-canvas');
    const bgr = bg.getBoundingClientRect();
    const pr = paper.getBoundingClientRect();
    const bgAfter = getComputedStyle(bg, '::after');
    const paperAfter = getComputedStyle(paper, '::after');
    return {
      bgW: bgr.width, bgH: bgr.height, paperW: paper.clientWidth, paperH: paper.clientHeight,
      bgCovers: bgr.width >= paper.clientWidth - 1 && bgr.height >= paper.clientHeight - 1,
      canvasSync: canvas.style.width === bg.style.width && canvas.style.height === bg.style.height,
      bgImage: getComputedStyle(bg).backgroundImage !== 'none',
      xOnBg: bgAfter.content === '"x"', yOnBg: getComputedStyle(bg, '::before').content === '"y"',
      xOffPaper: paperAfter.content === 'none' || paperAfter.content === 'normal' || paperAfter.content === '',
      xRight: bgAfter.right,
    };
  });
  ok('zoom50-bg-covers-full-paper', zoomCheck.bgCovers && zoomCheck.canvasSync && zoomCheck.bgImage, zoomCheck);
  ok('zoom50-xy-letters-on-bg-axis', zoomCheck.xOnBg && zoomCheck.yOnBg && zoomCheck.xOffPaper, { xOnBg: zoomCheck.xOnBg, yOnBg: zoomCheck.yOnBg, xOffPaper: zoomCheck.xOffPaper });
  // 右下 75%×75% 区域落笔（先 Esc 收起轻浮工具面板，避免遮挡落笔点）
  await page.evaluate(() => document.querySelector('.qz-pad-tool[data-tool="pen"]').click());
  await sleep(250);
  await page.keyboard.press('Escape');
  await sleep(250);
  const pb = await page.evaluate(() => { const r = document.querySelector('.qz-pad-paper').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const beforeStrokes = await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1') || '{"items":{}}');
    const it = Object.values(d.items).sort((a, b) => (b.t || 0) - (a.t || 0))[0];
    return it?.p?.[it.i || 0]?.s?.length || 0;
  });
  const sx = pb.x + pb.w * 0.75, sy = pb.y + pb.h * 0.75;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + 40, sy + 20, { steps: 5 });
  await page.mouse.move(sx + 80, sy - 10, { steps: 5 });
  await page.mouse.up();
  await sleep(600);
  const afterStrokes = await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1') || '{"items":{}}');
    const it = Object.values(d.items).sort((a, b) => (b.t || 0) - (a.t || 0))[0];
    const s = it?.p?.[it.i || 0]?.s || [];
    const last = s[s.length - 1];
    return { n: s.length, lastX: last?.pts?.[0]?.[0], lastY: last?.pts?.[0]?.[1] };
  });
  ok('zoom50-draw-bottom-right', afterStrokes.n === beforeStrokes + 1 && afterStrokes.lastX > 1000, { beforeStrokes, afterStrokes });
  await shot('w69-pad-zoom50-fixed.png');

  /* ---------- F. 浮层 / 手机布局下胶囊坞同样不裁切 ---------- */
  await page.evaluate(() => document.querySelector('.qz-pad-zoom-badge').click());
  await sleep(300);
  await page.evaluate(() => document.querySelector('.qz-pad-seg-btn[data-l="float"]').click());
  await sleep(450);
  const floatDock = await page.evaluate(() => {
    const panel = document.querySelector('.qz-pad-panel').getBoundingClientRect();
    const okEl = el => { const r = el.getBoundingClientRect(); return r.left >= panel.left - 1 && r.right <= panel.right + 1 && r.bottom <= panel.bottom + 1; };
    return { check: okEl(document.querySelector('.qz-pad-tool.check')), learn: okEl(document.querySelector('.qz-pad-tool.learn')) };
  });
  ok('float-dock-not-clipped', floatDock.check && floatDock.learn, floatDock);
  await page.setViewport({ width: 390, height: 844 });
  await sleep(500);
  const mobileDock = await page.evaluate(() => {
    const panel = document.querySelector('.qz-pad-panel').getBoundingClientRect();
    const dock = document.querySelector('.qz-pad-dock');
    const okEl = el => { const r = el.getBoundingClientRect(); return r.left >= panel.left - 1 && r.right <= panel.right + 1 && r.bottom <= panel.bottom + 1 && r.width > 0; };
    return {
      check: okEl(document.querySelector('.qz-pad-tool.check')), learn: okEl(document.querySelector('.qz-pad-tool.learn')),
      noVOverflow: dock.scrollHeight <= dock.clientHeight + 2,
      noHPageOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
    };
  });
  ok('mobile-dock-not-clipped', mobileDock.check && mobileDock.learn && mobileDock.noVOverflow && mobileDock.noHPageOverflow, mobileDock);
  const mobileActionHit = await page.evaluate(() => {
    const tabbar = document.querySelector('.mobile-tabbar').getBoundingClientRect();
    return ['.qz-pad-tool.check', '.qz-pad-tool.learn'].map(selector => {
      const button = document.querySelector(selector);
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { selector, aboveTabbar: rect.bottom <= tabbar.top, clickable: !!hit && (hit === button || button.contains(hit)) };
    });
  });
  ok('mobile-390-actions-not-intercepted', mobileActionHit.every(item => item.aboveTabbar && item.clickable), mobileActionHit);
  await page.setViewport({ width: 360, height: 740 });
  await sleep(500);
  const narrowActionHit = await page.evaluate(() => {
    const tabbar = document.querySelector('.mobile-tabbar').getBoundingClientRect();
    return ['.qz-pad-tool.check', '.qz-pad-tool.learn'].map(selector => {
      const button = document.querySelector(selector);
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { selector, aboveTabbar: rect.bottom <= tabbar.top, clickable: !!hit && (hit === button || button.contains(hit)) };
    });
  });
  ok('mobile-360-actions-not-intercepted', narrowActionHit.every(item => item.aboveTabbar && item.clickable), narrowActionHit);
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(400);
  await page.keyboard.press('d');
  await sleep(300);

  /* ---------- G. 作文加载失败优雅降级（注入 fetch 失败，不受 SW 缓存影响） ---------- */
  const ctx2 = await browser.createBrowserContext();
  const page2 = await ctx2.newPage();
  await page2.setViewport({ width: 1440, height: 900 });
  const errs2 = [];
  page2.on('pageerror', e => errs2.push(e.message));
  await page2.evaluateOnNewDocument(() => {
    const orig = window.fetch.bind(window);
    window.fetch = (url, ...rest) => String(url).includes('cet4-essays.json')
      ? Promise.reject(new Error('模拟离线：真题作文库不可用'))
      : orig(url, ...rest);
  });
  await page2.goto(BASE, { waitUntil: 'networkidle0' });
  await page2.evaluate(() => localStorage.setItem('hub.tutorial.v1', 'done'));
  await page2.reload({ waitUntil: 'networkidle0' });
  await page2.evaluate(() => document.querySelector('.nav-item[data-view="vocab"]').click());
  await sleep(900);
  await page2.evaluate(() => [...document.querySelectorAll('.vc-tab')].find(b => b.textContent.includes('作文')).click());
  await sleep(900);
  const fallback = await page2.evaluate(() => ({
    opts: document.querySelectorAll('.vc-select.wide option').length,
    essayShown: !!document.querySelector('.vc-essaytext .vc-para'),
  }));
  ok('essays-fallback-builtin-10', fallback.opts === 10 && fallback.essayShown && errs2.length === 0, { fallback, errs2 });
  await ctx2.close();

  ok('zero-console-errors', errors.length === 0, [...new Set(errors)].slice(0, 8));
  ok('zero-http-4xx-5xx', bad.length === 0, bad.slice(0, 8));
} finally {
  if (browser) await browser.close().catch(() => {});
  app.kill();
}

await writeFile(new URL('w69-results.json', ART), JSON.stringify(R, null, 2));
console.log(`PASS ${R.pass.length}`);
R.pass.forEach(n => console.log('  ✓ ' + n));
if (R.fail.length) {
  console.log(`FAIL ${R.fail.length}`);
  R.fail.forEach(n => console.log('  ✗ ' + n));
  process.exit(1);
}
console.log('W6.9 ALL PASS');