// Wave 6.10 · 依据核查去示例双栏重构 + Notion Calendar / WakeUp 级周课表 + AI 截图识课表验收
// 自包含：脚本内自起临时端口应用服务与本地 Mock 多模态上游；产物全部写入 tests/artifacts/w610-*
// 运行：node tests/accept-w610.mjs
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ART = new URL('../artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));
async function allocatePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
const APP_PORT = await allocatePort();
const MOCK_PORT = await allocatePort();

const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(APP_PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
app.stderr.on('data', () => {});
app.stdout.on('data', () => {});

// ---- 本地 Mock 多模态上游：vision 请求返回课表 JSON；analyze 请求按 targets 逐项 supported ----
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    let content = '[]';
    try {
      const parsed = JSON.parse(body);
      const msgs = parsed.messages || [];
      const last = msgs[msgs.length - 1];
      if (Array.isArray(last?.content)) {
        content = JSON.stringify([
          { name: '大学物理', teacher: '周宁', location: '理教101', day: 2, start: 1, end: 2, weekMode: 'all', startWeek: 1, endWeek: 16 },
          { name: '程序设计', teacher: '吴凯', location: '机房302', day: 4, start: 5, end: 6, weekMode: 'odd', startWeek: 1, endWeek: 15 },
        ]);
      } else {
        const u = JSON.parse(last.content);
        const lastPara = u.paragraphs[u.paragraphs.length - 1];
        const spanId = lastPara.spans[0].id;
        content = JSON.stringify({
          issues: u.targets.map(t => ({ id: t.id, label: 'supported', reason: '原文结果段直接支持该结论。', citations: [spanId] })),
          question: '样本量是否足够支撑推广？',
          suggestedClaim: '在本实验条件下，本方法让准确率提升了 12%。',
        });
      }
    } catch { /* 保持 [] */ }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
});
await new Promise(r => mock.listen(MOCK_PORT, '127.0.0.1', r));

async function waitUp(port) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return true; } catch { /* 未就绪 */ }
    await sleep(200);
  }
  return false;
}
const BASE = `http://127.0.0.1:${APP_PORT}/`;
const SMALL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let browser;
try {
  ok('server-up', await waitUp(APP_PORT));

  /* ---------- A. 静态红线：SW 版本 / 示例 UI 彻底移除 ---------- */
  const swText = await (await fetch(BASE + 'sw.js')).text();
  ok('sw-version-w610', /VERSION = '(?:quiz-views|w61[01]|w612[ab]|pack-hub|ui-polish|packs-decoupled)-v\d+'/.test(swText));
  ok('sw-no-verify-demo', !swText.includes('verify-demo'));
  const indexText = await (await fetch(BASE + 'index.html')).text();
  ok('index-no-demo-ui', !['mode-demo', 'model-case', 'demo-picker', 'draft-demo-box', 'ttSampleBtn', 'ttEmpty'].some(id => indexText.includes(id)));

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
  async function waitFor(fn, timeout = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeout) { if (await fn()) return true; await sleep(150); }
    return false;
  }

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(mockPort => {
    localStorage.clear();
    localStorage.setItem('hub.tutorial.v1', 'done');
    localStorage.setItem('llmProfiles', JSON.stringify([{ id: 'pv', name: 'Mock 多模态', baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: 'sk-mock', model: 'mock-vision' }]));
    localStorage.setItem('llmActiveId', 'pv');
    localStorage.setItem('llmRouting', JSON.stringify({ fast: '', reasoning: 'pv', vision: 'pv' }));
  }, MOCK_PORT);
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);

  /* ---------- B. 依据核查：去示例 + 满高双栏 + 导入核查 + 折叠 ---------- */
  await nav('verify');
  const verifyLayout = await page.evaluate(() => {
    const l = document.getElementById('verifyLeft').getBoundingClientRect();
    const r = document.getElementById('verifyRight').getBoundingClientRect();
    const total = l.width + r.width;
    return {
      demoGone: !document.getElementById('mode-demo') && !document.getElementById('model-case') && !document.getElementById('demo-picker') && !document.getElementById('draft-demo-box'),
      sideBySide: Math.abs(l.top - r.top) < 4 && r.left > l.right - 2,
      leftRatio: l.width / total,
      leftHidden: getComputedStyle(document.getElementById('verifyLeft')).display === 'none',
      rightWidth: r.width,
      fullHeight: l.bottom > window.innerHeight - 40 && r.bottom > window.innerHeight - 40,
      independentScroll: getComputedStyle(document.getElementById('verifyLeft')).overflowY === 'auto' && getComputedStyle(document.getElementById('verifyRight')).overflowY === 'auto',
      guideSteps: document.querySelectorAll('.verify-guide .vg-step').length,
      reviewFlex: getComputedStyle(document.querySelector('.verify-review')).flexGrow === '1',
    };
  });
  ok('verify-demo-removed', verifyLayout.demoGone);
  ok('verify-empty-single-workspace', verifyLayout.leftHidden && verifyLayout.rightWidth <= 820 && verifyLayout.guideSteps === 0 && verifyLayout.reviewFlex, verifyLayout);
  await page.evaluate(() => document.getElementById('material-adjust').click());
  ok('verify-empty-source-picker-opens', await page.evaluate(() => getComputedStyle(document.getElementById('verifyLeft')).display !== 'none' && document.getElementById('verifyColumns').classList.contains('source-picker-open')));
  await page.evaluate(() => document.getElementById('verify-left-toggle').click());

  // 导入 .md 原文
  await page.evaluate(() => {
    const md = '# 方法\n\n本研究采用随机分组设计，样本量为 120 人。\n\n# 结果\n\n实验组准确率提升了 12%。\n';
    const file = new File([md], 'study.md', { type: 'text/markdown' });
    const dt = new DataTransfer(); dt.items.add(file);
    const input = document.getElementById('pdf-file');
    input.files = dt.files;
    input.dispatchEvent(new Event('change'));
  });
  await sleep(500);
  const mdLoaded = await page.evaluate(() => ({
    paragraphs: document.querySelectorAll('#source-list .source').length,
    status: document.getElementById('pdf-status').textContent,
  }));
  ok('verify-md-import-2-paragraphs', mdLoaded.paragraphs === 2 && mdLoaded.status.includes('载入 2 段'), mdLoaded);
  ok('verify-imported-two-column-36-64', await page.evaluate(() => {
    const l = document.getElementById('verifyLeft').getBoundingClientRect();
    const r = document.getElementById('verifyRight').getBoundingClientRect();
    return Math.abs(l.top - r.top) < 4 && r.left > l.right - 2 && Math.abs(l.width / (l.width + r.width) - 0.36) < 0.03;
  }));
  ok('verify-imported-columns-full-height', await page.evaluate(() => {
    const l = document.getElementById('verifyLeft').getBoundingClientRect();
    const r = document.getElementById('verifyRight').getBoundingClientRect();
    return l.bottom > window.innerHeight - 40 && r.bottom > window.innerHeight - 40;
  }));

  // 核查流程（Mock 推理上游）
  await page.evaluate(() => {
    const ta = document.getElementById('claim');
    ta.value = '本方法让准确率提升了 12%。';
    ta.dispatchEvent(new Event('input'));
  });
  await page.evaluate(() => document.getElementById('initial').click());
  const roundDone = await waitFor(() => visible('.issue.tone-supported'));
  ok('verify-round-supported-card', roundDone);
  const semantic = await page.evaluate(() => {
    const card = document.querySelector('.issue.tone-supported');
    const cs = getComputedStyle(card);
    const bar = getComputedStyle(card, '::before');
    return {
      barWidth: bar.width,
      tinted: cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent',
      pill: !!card.querySelector('.citation'),
      copyBtn: [...document.querySelectorAll('.suggestion button')].some(b => b.textContent.includes('一键复制改稿')),
    };
  });
  ok('verify-semantic-card-3px-bar-tint', semantic.barWidth === '3px' && semantic.tinted, semantic);
  ok('verify-citation-pill-and-copy', semantic.pill && semantic.copyBtn, semantic);

  // 引文胶囊 → 左栏定位脉冲高亮
  await page.evaluate(() => document.querySelector('.issue .citation').click());
  await sleep(600);
  const located = await page.evaluate(() => {
    const sec = document.querySelector('#source-list .source.pulse') || document.querySelector('#source-list .source mark')?.closest('.source');
    return { mark: !!document.querySelector('#source-list .source mark'), pulse: !!document.querySelector('#source-list .source.pulse'), sec: !!sec };
  });
  ok('verify-citation-locate-pulse', located.mark && located.sec, located);

  // 一键复制改稿
  await page.evaluate(() => [...document.querySelectorAll('.suggestion button')].find(b => b.textContent.includes('一键复制改稿')).click());
  await sleep(300);
  ok('verify-copy-suggestion-feedback', await page.evaluate(() => document.querySelector('.suggestion .note').textContent.includes('复制')));

  // 折叠 / 展开左栏
  await page.evaluate(() => document.getElementById('verify-left-toggle').click());
  await sleep(300);
  const collapsed = await page.evaluate(() => ({
    hidden: getComputedStyle(document.getElementById('verifyLeft')).display === 'none',
    rightWide: document.getElementById('verifyRight').getBoundingClientRect().width > 1000,
  }));
  ok('verify-left-collapse', collapsed.hidden && collapsed.rightWide, collapsed);
  await page.evaluate(() => document.getElementById('verify-left-toggle').click());
  await sleep(300);
  ok('verify-left-expand', await visible('#verifyLeft'));
  await shot('w610-verify-redesign.png');

  /* ---------- C. 课表：空白直显网格 + 红线 + 状态胶囊 + 拖拽框选 ---------- */
  await nav('schedule');
  // 全天作息，保证任意运行时刻都有此刻红线
  await page.evaluate(async () => {
    const store = await import('/src/store.js');
    const s = store.getSchedule();
    s.periods = Array.from({ length: 12 }, (_, i) => { const h = String(i * 2).padStart(2, '0'); return { start: h + ':00', end: h + ':59' }; });
    store.saveSchedule();
  });
  await nav('home', 300);
  await nav('schedule');
  const gridBase = await page.evaluate(() => ({
    cols: document.querySelectorAll('#ttGrid .tt-col').length,
    emptyGone: !document.getElementById('ttEmpty') && !document.getElementById('ttSampleBtn'),
    nowLine: !!document.querySelector('.tt-now'),
    capsule: document.getElementById('ttNowStatus').textContent,
    tabular: getComputedStyle(document.querySelector('.tt-time')).fontVariantNumeric.includes('tabular-nums'),
  }));
  ok('schedule-empty-grid-7-days', gridBase.cols === 7 && gridBase.emptyGone, gridBase);
  ok('schedule-now-indicator', gridBase.nowLine);
  ok('schedule-status-capsule', gridBase.capsule.length > 0, gridBase.capsule);
  ok('schedule-tabular-nums', gridBase.tabular);

  // 拖拽框选：周一第 1 节 → 第 2 节
  const cells = await page.evaluate(() => {
    const c1 = document.querySelector('.tt-cell[data-day="1"][data-period="1"]').getBoundingClientRect();
    const c2 = document.querySelector('.tt-cell[data-day="1"][data-period="2"]').getBoundingClientRect();
    return { x1: c1.x + c1.width / 2, y1: c1.y + c1.height / 2, x2: c2.x + c2.width / 2, y2: c2.y + c2.height / 2 };
  });
  await page.mouse.move(cells.x1, cells.y1);
  await page.mouse.down();
  await page.mouse.move(cells.x2, cells.y2, { steps: 6 });
  const selectingDuringDrag = await page.evaluate(() => document.querySelectorAll('.tt-cell.tt-selecting').length);
  await page.mouse.up();
  await sleep(400);
  const dragModal = await page.evaluate(() => {
    const slot = document.querySelector('#fSlots .f-slot');
    return {
      open: document.getElementById('courseOverlay').classList.contains('open'),
      selects: slot ? [...slot.querySelectorAll('select')].map(s => s.value) : [],
      dots: slot ? slot.querySelectorAll('.f-week-dot').length : 0,
      chips: slot ? [...slot.querySelectorAll('.f-week-chip')].map(c => c.textContent) : [],
    };
  });
  ok('schedule-drag-select-highlight', selectingDuringDrag === 2, selectingDuringDrag);
  ok('schedule-drag-prefill-mon-1-2', dragModal.open && dragModal.selects[0] === '1' && dragModal.selects[1] === '1' && dragModal.selects[2] === '2', dragModal);
  ok('schedule-wakeup-chips-dots', dragModal.dots === 20 && dragModal.chips.join('|') === '全部 (1–16)|单周|双周|前半 (1–8)|后半 (9–16)', dragModal);

  /* ---------- D. 多时间段单双周同填 ---------- */
  await page.evaluate(() => { document.getElementById('fName').value = '高等数学'; });
  await page.evaluate(() => [...document.querySelectorAll('#fSlots .f-slot')[0].querySelectorAll('.f-week-chip')].find(c => c.textContent === '单周').click());
  const oddDots = await page.evaluate(() => [...document.querySelectorAll('#fSlots .f-slot')[0].querySelectorAll('.f-week-dot')].map(d => d.classList.contains('on')));
  ok('slot1-odd-weeks-lit', oddDots.every((on, i) => on === ((i + 1) % 2 === 1 && i + 1 <= 15)), oddDots);
  await page.evaluate(() => document.getElementById('fAddSlot').click());
  await sleep(250);
  await page.evaluate(() => {
    const slot = document.querySelectorAll('#fSlots .f-slot')[1];
    const sels = slot.querySelectorAll('select');
    sels[0].value = '3'; sels[0].dispatchEvent(new Event('change'));
    sels[1].value = '3'; sels[1].dispatchEvent(new Event('change'));
    sels[2].value = '4'; sels[2].dispatchEvent(new Event('change'));
    [...slot.querySelectorAll('.f-week-chip')].find(c => c.textContent === '双周').click();
  });
  const evenDots = await page.evaluate(() => [...document.querySelectorAll('#fSlots .f-slot')[1].querySelectorAll('.f-week-dot')].map(d => d.classList.contains('on')));
  ok('slot2-even-weeks-lit', evenDots.every((on, i) => on === ((i + 1) % 2 === 0 && i + 1 <= 16)), evenDots);
  await page.evaluate(() => document.getElementById('fSave').click());
  await sleep(400);
  const savedGroup = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('schedule'));
    const math = s.courses.filter(c => c.name === '高等数学');
    return {
      n: math.length,
      sameGroup: math.length === 2 && math[0].groupId && math[0].groupId === math[1].groupId,
      sameColor: math.length === 2 && math[0].color === math[1].color,
      oddWeeks: math.find(c => c.day === 1)?.weeks,
      evenWeeks: math.find(c => c.day === 3)?.weeks,
      currentWeek: s.currentWeek,
    };
  });
  ok('multislot-save-2-slots-group', savedGroup.n === 2 && savedGroup.sameGroup && savedGroup.sameColor, savedGroup);
  ok('multislot-weeks-arrays', JSON.stringify(savedGroup.oddWeeks) === JSON.stringify([1, 3, 5, 7, 9, 11, 13, 15]) && JSON.stringify(savedGroup.evenWeeks) === JSON.stringify([2, 4, 6, 8, 10, 12, 14, 16]), savedGroup);

  const icsMulti = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:ics-multi-1', 'DTSTART:20260908T040000', 'DTEND:20260908T044500',
    'SUMMARY:ICS 合并课', 'X-ESH-GROUPID:ics-multi', 'X-ESH-STARTWEEK:1', 'X-ESH-ENDWEEK:2', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:ics-multi-2', 'DTSTART:20260910T120000', 'DTEND:20260910T140000',
    'SUMMARY:ICS 合并课', 'X-ESH-GROUPID:ics-multi', 'X-ESH-STARTWEEK:1', 'X-ESH-ENDWEEK:2', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  await page.evaluate(text => {
    const file = new File([text], 'multi.ics', { type: 'text/calendar' });
    const dt = new DataTransfer(); dt.items.add(file);
    const input = document.getElementById('ttIcsFile');
    input.files = dt.files;
    input.dispatchEvent(new Event('change'));
  }, icsMulti);
  await sleep(500);
  const icsMerged = await page.evaluate(() => {
    const courses = JSON.parse(localStorage.getItem('schedule')).courses.filter(c => c.name === 'ICS 合并课');
    return { count: courses.length, days: courses.map(c => c.day).sort(), starts: courses.map(c => c.start).sort(), sameGroup: courses.length === 2 && courses[0].groupId === courses[1].groupId };
  });
  ok('ics-import-keeps-all-group-slots', icsMerged.count === 2 && icsMerged.days.join(',') === '2,4' && icsMerged.starts.join(',') === '3,7' && icsMerged.sameGroup, icsMerged);

  const week1Cards = await page.evaluate(() => ({
    monOff: [...document.querySelectorAll('.tt-course')].find(c => c.textContent.includes('高等数学') && c.closest('.tt-col') === document.querySelectorAll('.tt-col')[0])?.classList.contains('off-week'),
    wedOff: [...document.querySelectorAll('.tt-course')].find(c => c.textContent.includes('高等数学') && c.closest('.tt-col') === document.querySelectorAll('.tt-col')[2])?.classList.contains('off-week'),
  }));
  ok('week1-mon-active-wed-faded', week1Cards.monOff === false && week1Cards.wedOff === true, week1Cards);
  const beforeBrowse = await page.evaluate(async () => {
    const schedule = JSON.parse(localStorage.getItem('schedule'));
    const { buildIcs } = await import('/src/ics.js');
    return { week: schedule.currentWeek, anchor: schedule.weekAnchor, starts: buildIcs(schedule).text.match(/DTSTART:[^\r]+/g) };
  });
  await shot('w610-schedule-multislot.png');
  await page.evaluate(() => document.getElementById('ttWeekNext').click());
  await sleep(350);
  const week2Cards = await page.evaluate(() => ({
    monOff: [...document.querySelectorAll('.tt-course')].find(c => c.textContent.includes('高等数学') && c.closest('.tt-col') === document.querySelectorAll('.tt-col')[0])?.classList.contains('off-week'),
    wedOff: [...document.querySelectorAll('.tt-course')].find(c => c.textContent.includes('高等数学') && c.closest('.tt-col') === document.querySelectorAll('.tt-col')[2])?.classList.contains('off-week'),
  }));
  ok('week2-wed-active-mon-faded', week2Cards.monOff === true && week2Cards.wedOff === false, week2Cards);
  await page.evaluate(() => { document.getElementById('ttWeekNext').click(); document.getElementById('ttWeekPrev').click(); });
  await sleep(300);
  const afterBrowse = await page.evaluate(async () => {
    const schedule = JSON.parse(localStorage.getItem('schedule'));
    const { buildIcs } = await import('/src/ics.js');
    return { week: schedule.currentWeek, anchor: schedule.weekAnchor, starts: buildIcs(schedule).text.match(/DTSTART:[^\r]+/g) };
  });
  ok('week-browse-keeps-real-anchor-and-ics', afterBrowse.week === beforeBrowse.week && JSON.stringify(afterBrowse.anchor) === JSON.stringify(beforeBrowse.anchor) && JSON.stringify(afterBrowse.starts) === JSON.stringify(beforeBrowse.starts), { beforeBrowse, afterBrowse });
  await page.evaluate(() => document.getElementById('ttWeekToday').click());
  await sleep(300);
  ok('week-today-restores-real-week', await page.evaluate(week => document.getElementById('ttWeekLabel').textContent.startsWith(`第 ${week} 周`), beforeBrowse.week));

  // 同时间再加一门课 → 并排分列不重叠
  await page.evaluate(() => document.getElementById('ttAddBtn').click());
  await sleep(300);
  await page.evaluate(() => {
    document.getElementById('fName').value = '线性代数';
    const slot = document.querySelector('#fSlots .f-slot');
    const sels = slot.querySelectorAll('select');
    sels[0].value = '1'; sels[0].dispatchEvent(new Event('change'));
    sels[1].value = '1'; sels[1].dispatchEvent(new Event('change'));
    sels[2].value = '2'; sels[2].dispatchEvent(new Event('change'));
    document.getElementById('fSave').click();
  });
  await sleep(400);
  const sideBySide = await page.evaluate(() => {
    const col = document.querySelectorAll('.tt-col')[0];
    const cards = [...col.querySelectorAll('.tt-course')].map(c => c.getBoundingClientRect()).sort((a, b) => a.left - b.left);
    return { n: cards.length, noOverlap: cards.length === 2 && cards[0].right <= cards[1].left + 1 };
  });
  ok('conflict-side-by-side', sideBySide.n === 2 && sideBySide.noOverlap, sideBySide);

  // 编辑高等数学 → 聚合 2 个时间段
  await page.evaluate(() => [...document.querySelectorAll('.tt-course')].find(c => c.textContent.includes('高等数学')).click());
  await sleep(350);
  const editAggregate = await page.evaluate(() => ({
    slots: document.querySelectorAll('#fSlots .f-slot').length,
    name: document.getElementById('fName').value,
  }));
  ok('edit-aggregates-group-slots', editAggregate.slots === 2 && editAggregate.name === '高等数学', editAggregate);
  await page.evaluate(() => document.getElementById('fCancel').click());
  await sleep(250);

  // 深浅主题截图
  await shot('w610-schedule-cron-dark.png');
  await page.evaluate(() => document.getElementById('themeBtn').click());
  await sleep(400);
  await shot('w610-schedule-cron-light.png');
  await page.evaluate(() => document.getElementById('themeBtn').click());
  await sleep(300);

  /* ---------- E. AI 截图识课表（Mock 上游）+ 预览校对入库 ---------- */
  await page.evaluate(() => document.getElementById('ttImageImportBtn').click());
  await sleep(350);
  ok('import-overlay-img-tab', await visible('#ttImportOverlay') && await visible('#ttImpImgPanel'));
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 40; c.height = 40;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 40, 40);
    g.fillStyle = '#000'; g.font = '10px sans-serif'; g.fillText('课表', 5, 20);
    return c.toDataURL('image/png');
  });
  await page.evaluate(async du => {
    const blob = await (await fetch(du)).blob();
    const file = new File([blob], 'timetable.png', { type: 'image/png' });
    const dt = new DataTransfer(); dt.items.add(file);
    const input = document.getElementById('ttImgFile');
    input.files = dt.files;
    input.dispatchEvent(new Event('change'));
  }, dataUrl);
  await sleep(400);
  ok('import-image-thumbnail', await visible('#ttImgPreview'));
  await page.evaluate(() => document.getElementById('ttImgParse').click());
  const aiPreview = await waitFor(() => page.evaluate(() => !document.getElementById('ttImpPreviewWrap').hidden && document.querySelectorAll('#ttImpTable tbody tr').length === 2));
  ok('ai-parse-preview-2-rows', aiPreview);
  const aiRows = await page.evaluate(() => [...document.querySelectorAll('#ttImpTable tbody tr')].map(tr => ({
    name: tr.querySelector('.tt-imp-name').value,
    checkbox: tr.querySelector('input[type="checkbox"]').checked,
  })));
  ok('ai-rows-editable-checked', aiRows.length === 2 && aiRows.every(r => r.checkbox && r.name), aiRows);
  await shot('w610-schedule-ai-import.png');
  // 内联改名后确认入库
  await page.evaluate(() => {
    const input = document.querySelector('#ttImpTable tbody tr .tt-imp-name');
    input.value = '大学物理（改）';
    input.dispatchEvent(new Event('input'));
    document.getElementById('ttImpConfirm').click();
  });
  await sleep(400);
  const aiImported = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('schedule'));
    return {
      renamed: s.courses.some(c => c.name === '大学物理（改）'),
      second: s.courses.some(c => c.name === '程序设计'),
      overlayClosed: !document.getElementById('ttImportOverlay').classList.contains('open'),
    };
  });
  ok('ai-import-confirm-written', aiImported.renamed && aiImported.second && aiImported.overlayClosed, aiImported);

  /* ---------- F. 免 Key 文本导入 + 冲突警示 ---------- */
  await page.evaluate(() => document.getElementById('ttIcsImport').click());
  await sleep(300);
  ok('import-text-tab', await visible('#ttImpTextPanel'));
  // 冲突行：与既有周一 1-2 节课程重叠 → ⚠ 警示
  await page.evaluate(() => {
    document.getElementById('ttTextImport').value = '线性代数 | 周一 1-2节 | 1-16周 | 每周 | 教1-101 | 王老师';
    document.getElementById('ttTextParse').click();
  });
  await sleep(300);
  const clashWarn = await page.evaluate(() => ({
    rows: document.querySelectorAll('#ttImpTable tbody tr').length,
    clash: document.querySelectorAll('#ttImpTable tbody tr.clash').length,
    warnText: document.querySelector('#ttImpTable .tt-imp-warn')?.textContent || '',
  }));
  ok('text-parse-clash-warning', clashWarn.rows === 1 && clashWarn.clash === 1 && clashWarn.warnText.includes('⚠'), clashWarn);
  // 干净两行（| 与 Tab 分隔）→ 批量入库
  await page.evaluate(() => {
    document.getElementById('ttTextImport').value = '体育 | 周五 7-8节 | 1-16周 | 每周 | 体育馆 | 刘教练\n思政\t周二 5-6节\t1-8周\t每周\t教2-101\t陈教授';
    document.getElementById('ttTextParse').click();
  });
  await sleep(300);
  const cleanRows = await page.evaluate(() => ({
    rows: document.querySelectorAll('#ttImpTable tbody tr').length,
    clash: document.querySelectorAll('#ttImpTable tbody tr.clash').length,
  }));
  ok('text-parse-pipe-and-tab', cleanRows.rows === 2 && cleanRows.clash === 0, cleanRows);
  await page.evaluate(() => document.getElementById('ttImpConfirm').click());
  await sleep(400);
  const textImported = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('schedule'));
    const pe = s.courses.find(c => c.name === '体育');
    const sz = s.courses.find(c => c.name === '思政');
    return {
      pe: pe && pe.day === 5 && pe.start === 7 && pe.end === 8 && pe.location === '体育馆',
      sz: sz && sz.day === 2 && sz.start === 5 && sz.end === 6 && sz.startWeek === 1 && sz.endWeek === 8,
    };
  });
  ok('text-import-written', textImported.pe && textImported.sz, textImported);

  /* ---------- G. 后端安全红线（Node 侧直接请求，避免计入页面 4xx） ---------- */
  const post = (body, headers = {}) => fetch(BASE + 'api/schedule/parse-image', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const ssrf = await post({ llm: { baseUrl: 'http://169.254.169.254/latest/meta-data/', apiKey: 'sk-x', model: 'm' }, imageDataUrl: SMALL_PNG });
  ok('ssrf-metadata-400', ssrf.status === 400, ssrf.status);
  const ssrfBody = await ssrf.json();
  ok('ssrf-message', /内网|元数据/.test(ssrfBody.error || ''), ssrfBody);
  const privateNet = await post({ llm: { baseUrl: 'http://192.168.1.10/v1', apiKey: 'sk-x', model: 'm' }, imageDataUrl: SMALL_PNG });
  ok('ssrf-private-400', privateNet.status === 400, privateNet.status);
  const evilOrigin = await post({ llm: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'sk-x', model: 'm' }, imageDataUrl: SMALL_PNG }, { Origin: 'http://evil.example' });
  ok('cross-origin-403', evilOrigin.status === 403, evilOrigin.status);
  const oversize = 'data:image/png;base64,' + 'A'.repeat(Math.ceil(4.2 * 1024 * 1024 / 3) * 4);
  const tooBig = await post({ llm: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'sk-x', model: 'm' }, imageDataUrl: oversize });
  ok('image-over-4mb-400', tooBig.status === 400, tooBig.status);
  const badPrefix = await post({ llm: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'sk-x', model: 'm' }, imageDataUrl: 'data:image/gif;base64,AAAA' });
  ok('image-bad-prefix-400', badPrefix.status === 400, badPrefix.status);
  const noLlm = await post({ imageDataUrl: SMALL_PNG });
  ok('no-vision-llm-503', noLlm.status === 503, noLlm.status);
  const validImg = await post({ llm: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'sk-mock', model: 'mock-vision' }, imageDataUrl: SMALL_PNG });
  const validData = await validImg.json();
  ok('valid-image-parse-200', validImg.status === 200 && Array.isArray(validData.courses) && validData.courses.length === 2, validImg.status);

  /* ---------- H. 三视口零横向溢出 + 控制台 / HTTP 零异常 ---------- */
  for (const [w, h, label] of [[1440, 900, 'desktop'], [1024, 768, 'ipad'], [390, 844, 'phone']]) {
    await page.setViewport({ width: w, height: h });
    await sleep(400);
    for (const view of ['verify', 'schedule']) {
      await nav(view, 450);
      const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
      ok(`no-h-overflow-${label}-${view}`, noOverflow);
    }
  }
  await page.setViewport({ width: 1440, height: 900 });
  ok('zero-console-errors', errors.length === 0, [...new Set(errors)].slice(0, 8));
  ok('zero-http-4xx-5xx', bad.length === 0, bad.slice(0, 8));
} finally {
  if (browser) await browser.close().catch(() => {});
  app.kill();
  mock.close();
}

await writeFile(new URL('w610-results.json', ART), JSON.stringify(R, null, 2));
console.log(`PASS ${R.pass.length}`);
R.pass.forEach(n => console.log('  ✓ ' + n));
if (R.fail.length) {
  console.log(`FAIL ${R.fail.length}`);
  R.fail.forEach(n => console.log('  ✗ ' + n));
  process.exit(1);
}
console.log('W6.10 ALL PASS');