// Wave 6.5 · 消费级 UI 精装大统一 + 交互硬伤清零 + 高阶学情可视化 + 手机底部导航栏验收
// 自包含：脚本内自起应用服务（8795）；产物全部写入 tests/artifacts/w65-*
// 运行：node tests/accept-w65.mjs
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ART = new URL('../artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, condition, extra) => (condition ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: '8795', HOST: '127.0.0.1' },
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
const BASE = 'http://127.0.0.1:8795/';

let browser;
try {
  ok('server-up', await waitUp(8795));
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
  const nav = async (view, ms = 700) => {
    await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view);
    await sleep(ms);
  };
  const text = sel => page.evaluate(s => document.querySelector(s)?.textContent || '', sel);
  const visible = sel => page.evaluate(s => {
    const n = document.querySelector(s);
    if (!n || n.hidden) return false;
    const cs = getComputedStyle(n);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && n.getClientRects().length > 0;
  }, sel);
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  async function waitFor(fn, timeout = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await fn()) return true;
      await sleep(200);
    }
    return false;
  }
  const clickText = async (sel, t) => page.evaluate((s, tt) => {
    const node = [...document.querySelectorAll(s)].find(n => n.textContent.includes(tt));
    if (!node) return false;
    node.click();
    return true;
  }, sel, t);
  const lsJSON = key => page.evaluate(k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, key);

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);

  /* ---------- A. 演示学习日闭环（桌面 1440×900 · 深色） ---------- */
  ok('blank-banner-visible', await visible('#homeDemoBanner') && await visible('#homeLoadDemo'));
  const blankBefore = await page.evaluate(() => ({
    courses: JSON.parse(localStorage.getItem('schedule') || '{"courses":[]}').courses.length,
    cards: JSON.parse(localStorage.getItem('reviewCards') || '[]').length,
    quiz: localStorage.getItem('evidenceQuiz.v1'),
    focus: localStorage.getItem('focusLogs'),
    flag: localStorage.getItem('hub.demoSeeded.v1'),
  }));
  ok('no-auto-seed-on-first-open', blankBefore.courses === 0 && blankBefore.cards === 0 && !blankBefore.quiz && !blankBefore.focus && !blankBefore.flag, blankBefore);
  await nav('schedule', 500);
  ok('tt-empty-grid-direct', await page.evaluate(() => document.querySelectorAll('#ttGrid .tt-col').length === 7 && !document.getElementById('ttEmpty') && !document.getElementById('ttSampleBtn')));
  await nav('home', 500);

  await page.click('#homeLoadDemo');
  ok('demo-strip-appears', await waitFor(() => visible('#homeClearDemo')));
  const demoStats = await page.evaluate(() => ({
    statCount: document.querySelectorAll('.hm-stat').length,
    entryCount: document.querySelectorAll('.hm-entry').length,
    values: [...document.querySelectorAll('.hm-stat-value b')].map(b => b.textContent),
    courses: JSON.parse(localStorage.getItem('schedule') || '{"courses":[]}').courses.length,
    deadlines: JSON.parse(localStorage.getItem('deadlines') || '[]').length,
    cards: JSON.parse(localStorage.getItem('reviewCards') || '[]').length,
    focusTotal: JSON.parse(localStorage.getItem('focusLogs') || '[]').reduce((s, l) => s + l.minutes, 0),
    redBadge: !!document.querySelector('.hm-ddl-list .ddl-badge.red'),
    yellowBadge: !!document.querySelector('.hm-ddl-list .ddl-badge.yellow'),
    flag: localStorage.getItem('hub.demoSeeded.v1'),
  }));
  ok('demo-4-stats-6-entries', demoStats.statCount === 4 && demoStats.entryCount === 6, demoStats);
  ok('demo-stats-nonzero', Number(demoStats.values[0]) >= 1 && Number(demoStats.values[1]) >= 1 && demoStats.values[2] !== '0/20' && Number(demoStats.values[3]) >= 3, demoStats.values);
  ok('demo-data-shape', demoStats.courses === 4 && demoStats.deadlines === 2 && demoStats.cards >= 3 && demoStats.focusTotal >= 60 && demoStats.flag === '1', demoStats);
  ok('demo-ddl-red-yellow', demoStats.redBadge && demoStats.yellowBadge);
  await sleep(1000); // 等待卡片入场动效结束，截图呈现完整状态
  await shot('w65-home-demo-dark.png');

  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);
  const persist = await page.evaluate(() => ({
    strip: !document.getElementById('homeClearDemo')?.hidden && !!document.getElementById('homeClearDemo'),
    cards: JSON.parse(localStorage.getItem('reviewCards')).length,
    statValues: [...document.querySelectorAll('.hm-stat-value b')].map(b => b.textContent),
  }));
  ok('demo-persists-after-reload', persist.strip && persist.cards >= 3 && Number(persist.statValues[3]) >= 3, persist);

  await page.click('#themeBtn');
  await sleep(450);
  ok('light-theme-applied', await page.evaluate(() => document.body.classList.contains('light')));
  await shot('w65-home-demo-light.png');
  await page.click('#themeBtn');
  await sleep(350);

  /* ---------- B. 学情画像：8 指标网格 + 雷达 + 热力图 ---------- */
  await nav('review', 700);
  await clickText('.rv-tab', '学情');
  await sleep(700);
  const profile = await page.evaluate(() => {
    const poly = document.querySelector('#profileRadar svg polygon.rv-radar-poly');
    const heat = document.getElementById('profileHeatmap');
    const grid = document.querySelector('.rv-stats-8');
    return {
      radarPoints: poly?.getAttribute('points') || '',
      radarLabels: document.querySelectorAll('#profileRadar .rv-radar-label').length,
      heatCells: heat?.children.length || 0,
      heatActive: heat ? [...heat.children].filter(c => Number(c.dataset.count) > 0).length : 0,
      heatHigh: heat ? [...heat.children].filter(c => c.classList.contains('rv-hm-l2') || c.classList.contains('rv-hm-l3')).length : 0,
      heatTooltip: heat?.children[83]?.title || '',
      gridTiles: grid?.children.length || 0,
      gridCols: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
      scaleAxes: document.querySelectorAll('.rv-chart-axis').length,
    };
  });
  ok('radar-polygon-nonempty', profile.radarPoints.trim().split(' ').length === 5 && profile.radarLabels === 5, profile);
  ok('heatmap-84-cells-active', profile.heatCells === 84 && profile.heatActive >= 3 && profile.heatHigh >= 1 && /\d{4}-\d{2}-\d{2} · \d+ 次/.test(profile.heatTooltip), profile);
  ok('stats-grid-4x2', profile.gridTiles === 8 && profile.gridCols === 4, profile);
  ok('bar-chart-scales', profile.scaleAxes === 2, profile.scaleAxes);
  await shot('w65-profile-radar.png');

  /* ---------- C. 辅助学习：模式按钮无截断 + 无杂烩 Emoji ---------- */
  await nav('learn', 1000);
  const tutorCheck = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('.tutor-mode-btn')];
    const left = document.querySelector('.tutor-left');
    return {
      count: btns.length,
      noTruncation: btns.every(b => b.offsetWidth > 0 && b.scrollWidth <= b.clientWidth + 1),
      widths: btns.map(b => ({ sw: b.scrollWidth, cw: b.clientWidth })),
      emojiFree: !/[🎓🎉🎤💡💾🛡📎📄🧠🪜🗣📇]|\u{1F9D1}\u200D\u{1F3EB}/u.test(left?.textContent || ''),
      logoSvg: !!document.querySelector('.tutor-logo svg'),
    };
  });
  ok('tutor-2-mode-btns-no-truncation', tutorCheck.count === 2 && tutorCheck.noTruncation, tutorCheck);
  ok('tutor-emoji-clean-svg-logo', tutorCheck.emojiFree && tutorCheck.logoSvg, tutorCheck);
  await shot('w65-tutor-clean.png');

  /* ---------- D. 依据核查：紧凑顶栏 ---------- */
  await nav('verify', 700);
  const verifyHead = await page.evaluate(() => {
    const head = document.querySelector('.verify-head');
    const openCards = document.getElementById('open-cards');
    const modeSwitch = document.querySelector('#view-verify .claim-mode-switch');
    return {
      h2InHead: head.querySelectorAll('h2').length,
      headHeight: head.getBoundingClientRect().height,
      openCardsKept: !!openCards,
      openCardsHidden: openCards.hidden || getComputedStyle(openCards).display === 'none',
      modeSwitchVisible: !!modeSwitch && modeSwitch.getClientRects().length > 0,
      descVisible: !!document.getElementById('mode-description') && document.getElementById('mode-description').getClientRects().length > 0,
    };
  });
  ok('verify-compact-head', verifyHead.h2InHead === 0 && verifyHead.headHeight <= 80 && verifyHead.openCardsKept && verifyHead.openCardsHidden && verifyHead.modeSwitchVisible && verifyHead.descVisible, verifyHead);

  /* ---------- E. 清空演示 → 恢复空白态 ---------- */
  await nav('home', 600);
  await page.click('#homeClearDemo');
  ok('blank-banner-returns', await waitFor(() => visible('#homeDemoBanner')));
  const blankAfter = await page.evaluate(() => ({
    courses: JSON.parse(localStorage.getItem('schedule') || '{"courses":[]}').courses.length,
    cards: JSON.parse(localStorage.getItem('reviewCards') || '[]').length,
    quizRecords: Object.keys(JSON.parse(localStorage.getItem('evidenceQuiz.v1') || '{"records":{}}').records || {}).length,
    focus: JSON.parse(localStorage.getItem('focusLogs') || '[]').length,
    vocabSrs: Object.keys(JSON.parse(localStorage.getItem('vocabModule.v1') || '{"srs":{}}').srs || {}).length,
    notebook: (JSON.parse(localStorage.getItem('vocabModule.v1') || '{"notebook":[]}').notebook || []).length,
    materials: JSON.parse(localStorage.getItem('verifyMaterials') || '[]').length,
    tutorSessions: (JSON.parse(localStorage.getItem('tutor-module-state') || '{"sessions":[]}').sessions || []).length,
    flag: localStorage.getItem('hub.demoSeeded.v1'),
  }));
  ok('clear-restores-blank', Object.values(blankAfter).every(v => v === 0 || v === null), blankAfter);

  /* ---------- F. 重新载入演示，供刷题 / 打印验收 ---------- */
  await page.click('#homeLoadDemo');
  ok('demo-reload-ok', await waitFor(() => visible('#homeClearDemo')));

  /* ---------- G. 刷题阅读：Toast 右上 + 原文底部留白 + 勾选徽章 ---------- */
  await nav('practice', 1600);
  // Wave 7B：书架大厅 → 点「开始刷题」进入四六级沉浸做题页
  await page.waitForSelector('.qz-shelf-card', { timeout: 20000 });
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('.qz-shelf-card')].find(c => c.textContent.includes('四六级'));
    [...card.querySelectorAll('button')].find(b => b.textContent.includes('开始刷题')).click();
  });
  await sleep(800);
  await page.evaluate(() => { const i = document.querySelector('.qz-jump'); i.value = '1'; i.dispatchEvent(new Event('change')); });
  await sleep(500);
  ok('reading-split-mounted', await visible('.qz-split') && await visible('.qz-passage-body'));
  const padBottom = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.qz-passage-body')).paddingBottom));
  ok('reading-body-padding-88', padBottom >= 88, padBottom);
  await page.evaluate(() => document.querySelectorAll('.qz-options .qz-opt')[1].click()); // q1 正确答案 A，选 B 触发解析
  await sleep(500);
  ok('locate-btn-present', await visible('.qz-locate-btn'));
  await page.evaluate(() => document.querySelector('.qz-locate-btn').click());
  await sleep(400);
  const toastGeom = await page.evaluate(() => {
    const t = document.querySelector('.qz-toast');
    const body = document.querySelector('.qz-passage-body');
    if (!t || !body) return null;
    const tr = t.getBoundingClientRect(), br = body.getBoundingClientRect();
    const overlapW = Math.max(0, Math.min(tr.right, br.right) - Math.max(tr.left, br.left));
    const overlapH = Math.max(0, Math.min(tr.bottom, br.bottom) - Math.max(tr.top, br.top));
    return {
      top: tr.top, right: tr.right, vw: window.innerWidth,
      topRight: tr.top <= 200 && tr.right >= window.innerWidth - 320,
      overlapArea: overlapW * overlapH,
      pointerEvents: getComputedStyle(document.querySelector('.qz-toasts')).pointerEvents,
    };
  });
  ok('toast-top-right-no-overlap', !!toastGeom && toastGeom.topRight && toastGeom.overlapArea === 0 && toastGeom.pointerEvents === 'none', toastGeom);
  const markBadge = await page.evaluate(() => {
    const m = document.querySelector('.qz-opt .mark');
    if (!m) return null;
    const w = m.getBoundingClientRect().width;
    return { round: parseFloat(getComputedStyle(m).borderTopLeftRadius) >= w / 2 - 1, w };
  });
  ok('option-mark-round-badge', !!markBadge && markBadge.round && markBadge.w >= 18, markBadge);
  await shot('w65-quiz-reading-clean.png');

  /* ---------- H. 错题复盘打印单 + 离线 HTML（含 XSS 防护） ---------- */
  // Wave 7B：返回书架 → 错题本子界面（跨题库汇总）
  await page.evaluate(() => document.querySelector('.qz-back').click());
  await sleep(400);
  await page.evaluate(() => [...document.querySelectorAll('.qz-seg')].find(b => b.textContent.includes('错题本')).click());
  await sleep(800);
  ok('mistakes-page-visible', await visible('.qz-mistakes') && await visible('#qzPrintMistakes'));
  await page.click('#qzPrintMistakes');
  await sleep(500);
  const printCheck = await page.evaluate(() => {
    const sheet = document.querySelector('.qz-print-preview .qz-print-sheet');
    return {
      preview: !!sheet,
      items: document.querySelectorAll('.qz-print-item').length,
      hasCause: sheet?.textContent.includes('概念混淆') || false,
      hasNote: sheet?.textContent.includes('复盘笔记') || false,
      hasExpl: sheet?.textContent.includes('标准解析') || false,
      hasPaper: sheet?.textContent.includes('四六级英语精选套卷') || false,
      whiteBg: sheet ? getComputedStyle(sheet).backgroundColor : '',
      toolbarBtns: document.querySelectorAll('.qz-print-toolbar .print-act').length,
    };
  });
  ok('print-sheet-structure', printCheck.preview && printCheck.items >= 2 && printCheck.hasCause && printCheck.hasNote && printCheck.hasExpl && printCheck.hasPaper && printCheck.toolbarBtns === 3, printCheck);
  ok('print-sheet-white', printCheck.whiteBg === 'rgb(255, 255, 255)', printCheck.whiteBg);
  await clickText('.qz-print-toolbar .print-act', '关闭');
  await sleep(300);

  // XSS：从错题本点第 2 道错题进入沉浸页，把带 HTML 的复盘笔记写入，再验证预览与导出均转义
  await page.evaluate(() => document.querySelectorAll('.qz-mrow')[1].click());
  await sleep(700);
  await page.evaluate(() => {
    const n = document.querySelector('.qz-note-input');
    n.value = '<img src=x onerror="window.__xss=1">逻辑方向读反';
    n.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(400);
  await page.evaluate(() => document.querySelector('.qz-back').click());
  await sleep(700);
  await page.click('#qzPrintMistakes');
  await sleep(400);
  const xssPreview = await page.evaluate(() => ({
    imgInjected: !!document.querySelector('.qz-print-sheet img'),
    xssFired: !!window.__xss,
    literalShown: document.querySelector('.qz-print-sheet')?.textContent.includes('<img src=x') || false,
  }));
  ok('print-preview-no-xss', !xssPreview.imgInjected && !xssPreview.xssFired && xssPreview.literalShown, xssPreview);
  const exportHtml = await page.evaluate(async () => {
    let captured = null;
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = b => { captured = b; return orig(b); };
    [...document.querySelectorAll('.qz-print-toolbar .print-act')].find(b => b.textContent.includes('离线 HTML')).click();
    for (let i = 0; i < 40 && !captured; i++) await new Promise(r => setTimeout(r, 100));
    URL.createObjectURL = orig;
    return captured ? await captured.text() : '';
  });
  ok('print-html-export-safe', exportHtml.includes('<!DOCTYPE html>') && exportHtml.includes('&lt;img src=x') && !exportHtml.includes('<img src=x') && exportHtml.includes('错题复盘单') && exportHtml.includes('标准解析'), { len: exportHtml.length });
  await clickText('.qz-print-toolbar .print-act', '关闭');
  await sleep(300);

  /* ---------- I. 手机底部导航栏（390×844） ---------- */
  await page.setViewport({ width: 390, height: 844 });
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await sleep(700);
  const tabbar = await page.evaluate(() => {
    const bar = document.getElementById('mobileTabbar');
    const btns = [...bar.querySelectorAll('.mtab-btn')];
    return {
      tag: bar.tagName,
      role: bar.getAttribute('role'),
      aria: bar.getAttribute('aria-label'),
      visible: getComputedStyle(bar).display !== 'none' && bar.getClientRects().length > 0,
      count: btns.length,
      views: btns.map(b => b.dataset.view),
      inViewport: btns.every(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1 && r.top >= 0; }),
      notNav: document.querySelectorAll('nav .mtab-btn').length === 0,
    };
  });
  ok('tabbar-div-5-btns-in-viewport', tabbar.tag === 'DIV' && tabbar.role === 'navigation' && tabbar.aria === '移动快捷导航' && tabbar.visible && tabbar.count === 5 && tabbar.inViewport && tabbar.notNav, tabbar);
  ok('tabbar-views-order', JSON.stringify(tabbar.views) === JSON.stringify(['home', 'practice', 'vocab', 'review', 'schedule']), tabbar.views);

  for (const v of ['practice', 'vocab', 'review', 'schedule', 'home']) {
    await page.evaluate(view => document.querySelector(`.mtab-btn[data-view="${view}"]`).click(), v);
    await sleep(900);
    const state = await page.evaluate(view => ({
      viewVisible: !document.getElementById('view-' + view).hidden,
      mtabActive: document.querySelector(`.mtab-btn[data-view="${view}"]`).classList.contains('active'),
      sidebarSync: document.querySelector(`.nav-item[data-view="${view}"]`).classList.contains('active'),
      noHOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
    }), v);
    ok(`mobile-tab-${v}`, state.viewVisible && state.mtabActive && state.sidebarSync && state.noHOverflow, state);
  }
  const bottomClear = await page.evaluate(() => {
    const scroller = document.querySelector('.home-scroll');
    scroller.scrollTop = scroller.scrollHeight;
    const entries = document.querySelectorAll('.hm-entry');
    const last = entries[entries.length - 1].getBoundingClientRect();
    const bar = document.getElementById('mobileTabbar').getBoundingClientRect();
    return { lastBottom: last.bottom, barTop: bar.top, clear: last.bottom <= bar.top + 1 };
  });
  ok('mobile-bottom-content-not-covered', bottomClear.clear, bottomClear);
  await shot('w65-mobile-tabbar.png');

  // 移动端辅助学习模式按钮同样无截断（300px 侧栏）
  await page.evaluate(() => document.querySelector('.nav-item[data-view="learn"]').click());
  await sleep(900);
  const mobileTutor = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('.tutor-mode-btn')];
    return { count: btns.length, noTruncation: btns.every(b => b.offsetWidth > 0 && b.scrollWidth <= b.clientWidth + 1), noHOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1 };
  });
  ok('mobile-tutor-mode-btns-fit', mobileTutor.count === 2 && mobileTutor.noTruncation && mobileTutor.noHOverflow, mobileTutor);

  // 桌面端底栏必须隐藏
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(500);
  ok('tabbar-hidden-on-desktop', await page.evaluate(() => getComputedStyle(document.getElementById('mobileTabbar')).display === 'none'));

  ok('zero-console-errors', errors.length === 0, [...new Set(errors)].slice(0, 8));
  ok('zero-http-4xx-5xx', bad.length === 0, bad.slice(0, 8));
} finally {
  if (browser) await browser.close().catch(() => {});
  app.kill();
}

await writeFile(new URL('w65-results.json', ART), JSON.stringify(R, null, 2));
console.log(`PASS ${R.pass.length}`);
R.pass.forEach(n => console.log('  ✓ ' + n));
if (R.fail.length) {
  console.log(`FAIL ${R.fail.length}`);
  R.fail.forEach(n => console.log('  ✗ ' + n));
  process.exit(1);
}
console.log('W6.5 ALL PASS');