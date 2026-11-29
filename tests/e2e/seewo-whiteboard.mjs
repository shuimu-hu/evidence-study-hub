// 迷你希沃白板草稿纸专项验收：胶囊坞 + 超大净空画布 + 矢量整笔擦除 + 箭头 + 激光笔 + 漫游手掌 + 一键全屏
// 运行：npm run test:whiteboard（自启临时端口，不依赖任何真实 API Key）
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
async function allocatePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
const PORT = await allocatePort();
const BASE = `http://127.0.0.1:${PORT}/`;
const ART = new URL('../artifacts/', import.meta.url);
const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
app.stderr.on('data', () => {});
app.stdout.on('data', () => {});
process.on('exit', () => app.kill());
async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) return true; } catch { /* 尚未就绪 */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return false;
}
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

if (!await waitUp()) throw new Error('Whiteboard test server did not start');
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [], bad = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
page.on('dialog', d => d.accept());
const shot = name => page.screenshot({ path: fileURLToPath(new URL(name, ART)) });
const nav = async (view, ms = 800) => { await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view); await sleep(ms); };
const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const canvasBox = () => page.evaluate(() => { const r = document.querySelector('.qz-pad-canvas').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const paperBox = () => page.evaluate(() => { const r = document.querySelector('.qz-pad-paper').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const drag = async (x1, y1, x2, y2, steps = 6) => {
  await page.mouse.move(x1, y1); await page.mouse.down();
  await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps });
  await page.mouse.move(x2, y2, { steps });
  await page.mouse.up(); await sleep(300);
};
const padState = () => page.evaluate(() => {
  const d = JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1') || '{"items":{}}');
  const it = Object.entries(d.items).sort((a, b) => (b[1].t || 0) - (a[1].t || 0))[0]?.[1];
  const s = it?.p?.[it.i || 0]?.s || [];
  return { v: d.v, count: s.length, shapes: s.map(x => x.t === 'shape' ? x.shape : x.t), strokes: s };
});
const laserPixels = () => page.evaluate(() => {
  const cv = document.querySelector('.qz-pad-laser');
  const data = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  let n = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) n++;
  return n;
});
const setPattern = async p => { await page.evaluate(v => { const s = document.querySelector('.qz-pad-select'); s.value = v; s.dispatchEvent(new Event('change')); }, p); await sleep(250); };

await page.goto(BASE, { waitUntil: 'networkidle0' });
await page.evaluate(() => { localStorage.clear(); localStorage.setItem('hub.tutorial.v1', 'done'); });
await page.reload({ waitUntil: 'networkidle0' });

/* ---- 0. SW 版本号已递增 ---- */
const swText = await (await fetch(BASE + 'sw.js')).text();
ok('sw-version-w69', /VERSION = '(?:quiz-views|w69|w61[01]|w612[ab]|pack-hub|ui-polish|packs-decoupled)-v\d+'/.test(swText));

/* ---- 1. 底部模式：34px 顶栏 + 画布净空占比 ≥75% + 胶囊坞 ---- */
await nav('practice', 1400);
// Wave 7B：默认先见书架大厅，点「开始刷题」进入沉浸做题页后再验草稿纸
await page.waitForSelector('.qz-shelf-card', { timeout: 20000 });
await page.evaluate(() => {
  const card = [...document.querySelectorAll('.qz-shelf-card')].find(c => c.textContent.includes('数学竞赛')) || document.querySelector('.qz-shelf-card');
  [...card.querySelectorAll('button')].find(b => b.textContent.includes('开始刷题')).click();
});
await sleep(900);
await page.waitForSelector('.qz-card', { timeout: 20000 });
await page.keyboard.press('d');
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await page.evaluate(() => document.querySelector('.qz-pad-seg-btn[data-l="bottom"]').click());
await sleep(450);
const layoutInfo = await page.evaluate(() => {
  const panel = document.querySelector('.qz-pad-panel').getBoundingClientRect();
  const paper = document.querySelector('.qz-pad-paper').getBoundingClientRect();
  const head = document.querySelector('.qz-pad-head').getBoundingClientRect();
  const dock = document.querySelector('.qz-pad-dock');
  const dr = dock.getBoundingClientRect();
  return {
    ratio: paper.height / panel.height,
    headH: head.height,
    dockExists: !!dock,
    dockInPaperZone: dr.bottom <= panel.bottom && dr.top > paper.top + paper.height * 0.5,
    dockSingleLine: dock.scrollHeight <= dock.clientHeight + 2,
    oldToolsGone: !document.querySelector('.qz-pad-tools') && !document.querySelector('.qz-pad-pages'),
    aiInDock: !!dock.querySelector('.qz-pad-tool.check') && !!dock.querySelector('.qz-pad-tool.learn'),
    fullscreenBtn: !!document.querySelector('.qz-pad-head .qz-pad-fullscreen'),
  };
});
ok('paper-ratio-ge-75', layoutInfo.ratio >= 0.75, { ratio: Math.round(layoutInfo.ratio * 1000) / 1000 });
ok('head-34px', Math.abs(layoutInfo.headH - 34) <= 1, layoutInfo.headH);
ok('dock-floating-single-line', layoutInfo.dockExists && layoutInfo.dockInPaperZone && layoutInfo.dockSingleLine, layoutInfo);
ok('old-bars-removed-ai-in-dock', layoutInfo.oldToolsGone && layoutInfo.aiInDock && layoutInfo.fullscreenBtn, layoutInfo);
await shot('seewo-bottom-layout.png');

/* ---- 2. 空白纸 550+ 点密画 → 切方格 / 坐标系 100% 生效 ---- */
await setPattern('blank');
let box = await canvasBox();
const cx = box.x + box.w / 2, cy = box.y + box.h / 2, rad = Math.min(box.w, box.h) / 3;
await page.mouse.move(cx + rad, cy);
await page.mouse.down();
for (let i = 1; i <= 550; i++) {
  const a = i / 550 * Math.PI * 2 * 3;
  await page.mouse.move(cx + rad * Math.cos(a) * (1 - i / 1650), cy + rad * Math.sin(a) * (1 - i / 1650));
}
await page.mouse.up();
await sleep(550);
let st = await padState();
ok('dense-550pt-stroke', st.v === 1 && st.count === 1 && st.strokes[0].pts.length >= 400, { count: st.count, pts: st.strokes[0]?.pts.length });
for (const p of ['grid', 'axes']) {
  await setPattern(p);
  const ps = await page.evaluate(() => {
    const bg = document.querySelector('.qz-pad-bg');
    const canvas = document.querySelector('.qz-pad-canvas');
    const bs = getComputedStyle(bg), cs = getComputedStyle(canvas);
    return { pattern: bg.dataset.pattern, bgImage: bs.backgroundImage !== 'none', canvasTransparent: cs.backgroundImage === 'none' && (cs.backgroundColor === 'rgba(0, 0, 0, 0)' || cs.backgroundColor === 'transparent'), sizeSync: bg.style.width === canvas.style.width && bg.style.height === canvas.style.height };
  });
  ok(`pattern-${p}-after-dense`, ps.pattern === p && ps.bgImage && ps.canvasTransparent && ps.sizeSync, ps);
}
await shot('seewo-dense-axes.png');

/* ---- 3. 矢量整笔擦除：2 笔 → 擦第 1 笔 → 仅第 1 笔消失 → 撤销恢复 ---- */
await page.evaluate(() => document.querySelector('.qz-pad-pg-nav.add').click());
await sleep(350);
await setPattern('blank');
box = await canvasBox();
await drag(box.x + 60, box.y + 50, box.x + box.w - 60, box.y + 50);          // 第 1 笔（上）
await drag(box.x + 60, box.y + box.h * 0.5, box.x + box.w - 60, box.y + box.h * 0.5); // 第 2 笔（中）
await sleep(400);
st = await padState();
ok('two-independent-strokes', st.count === 2, st.count);
const secondFirstY = st.strokes[1].pts[0][1];
await page.evaluate(() => document.querySelector('.qz-pad-tool[data-tool="eraser"]').click());
await sleep(200);
ok('eraser-popover-open', await page.evaluate(() => {
  const pop = document.querySelector('.qz-pad-popover');
  return !pop.hidden && !pop.querySelector('[data-pop="eraser"]').hidden && !!pop.querySelector('.qz-pad-tool.danger');
}));
await drag(box.x + 150, box.y + 20, box.x + 150, box.y + 85, 8);            // 竖直划过第 1 笔
await sleep(450);
st = await padState();
ok('vector-erase-only-first', st.count === 1 && Math.abs(st.strokes[0].pts[0][1] - secondFirstY) < 1, { count: st.count });
ok('popover-autoclose-on-canvas', await page.evaluate(() => document.querySelector('.qz-pad-popover').hidden));
await shot('seewo-vector-erase.png');
await page.evaluate(() => [...document.querySelectorAll('.qz-pad-tool')].find(b => b.textContent.includes('撤销')).click());
await sleep(450);
st = await padState();
ok('erase-undo-restores', st.count === 2 && Math.abs(st.strokes[0].pts[0][1] - 50 / (box.w / 1000)) < 3, st.count);
await page.evaluate(() => [...document.querySelectorAll('.qz-pad-tool')].find(b => b.textContent.includes('重做')).click());
await sleep(450);
ok('erase-redo-removes', (await padState()).count === 1);
await page.evaluate(() => [...document.querySelectorAll('.qz-pad-tool')].find(b => b.textContent.includes('撤销')).click());
await sleep(450);

/* ---- 4. 箭头图形持久化 ---- */
await page.evaluate(() => document.querySelector('.qz-pad-tool[data-tool="pen"]').click());
await sleep(150);
await page.evaluate(() => document.querySelector('[data-shape="arrow"]').click());
await sleep(150);
await drag(box.x + box.w * 0.6, box.y + 95, box.x + box.w * 0.8, box.y + 150);
await sleep(450);
st = await padState();
ok('arrow-persisted', st.count === 3 && st.shapes[2] === 'arrow' && st.strokes[2].t === 'shape' && st.strokes[2].pts.length === 2, st.shapes);
await shot('seewo-arrow.png');

/* ---- 5. 激光笔：光轨出现 → 2 秒内淡出 → 不增笔画 ---- */
await page.evaluate(() => document.querySelector('.qz-pad-tool[data-tool="laser"]').click());
await sleep(150);
const beforeLaser = (await padState()).count;
await drag(box.x + 100, box.y + box.h * 0.72, box.x + 360, box.y + box.h * 0.62);
const litPixels = await laserPixels();
await sleep(2100);
const fadedPixels = await laserPixels();
const afterLaser = (await padState()).count;
ok('laser-trail-then-fade', litPixels > 200 && fadedPixels === 0, { litPixels, fadedPixels });
ok('laser-no-stroke-added', afterLaser === beforeLaser, { beforeLaser, afterLaser });

/* ---- 6. 漫游手掌：缩放 + 拖动平移 + 徽章复位 ---- */
await page.evaluate(() => document.querySelector('.qz-pad-tool[data-tool="pan"]').click());
await sleep(200);
await page.evaluate(() => { const b = document.querySelector('.qz-pad-zoom-btn[aria-label="放大画布"]'); b.click(); b.click(); });
await sleep(400);
ok('pan-zoom-150-badge', await page.evaluate(() => {
  const badge = document.querySelector('.qz-pad-zoom-badge');
  return !badge.hidden && badge.textContent === '150%';
}));
const pb = await paperBox();
await drag(pb.x + pb.w / 2, pb.y + pb.h / 2, pb.x + pb.w / 2 - 130, pb.y + pb.h / 2 - 80, 8);
await sleep(250);
const scrolled = await page.evaluate(() => { const p = document.querySelector('.qz-pad-paper'); return { left: p.scrollLeft, top: p.scrollTop }; });
ok('pan-drag-scrolls', scrolled.left >= 100 && scrolled.top >= 60, scrolled);
ok('pan-keeps-strokes', (await padState()).count === beforeLaser);
await shot('seewo-pan-zoom.png');
// Ctrl + 滚轮缩放（先复位再滚轮放大）
await page.evaluate(() => document.querySelector('.qz-pad-zoom-badge').click());
await sleep(350);
ok('badge-reset-100', await page.evaluate(() => document.querySelector('.qz-pad-zoom-badge').hidden && document.querySelector('.qz-pad-zoom-label').textContent === '100%'));
await page.keyboard.down('Control');
await page.mouse.move(pb.x + pb.w / 2, pb.y + pb.h / 2);
await page.mouse.wheel({ deltaY: -120 });
await page.keyboard.up('Control');
await sleep(350);
ok('ctrl-wheel-zoom', await page.evaluate(() => document.querySelector('.qz-pad-zoom-label').textContent === '125%'));
await page.evaluate(() => document.querySelector('.qz-pad-zoom-badge').click());
await sleep(300);
await page.evaluate(() => document.querySelector('.qz-pad-tool[data-tool="pen"]').click());
await sleep(150);

/* ---- 7. 一键全屏白板：铺满视口 → Esc 还原布局与笔迹 ---- */
const hBeforeFs = await page.evaluate(() => document.querySelector('.qz-pad').getBoundingClientRect().height);
const ptsBeforeFs = JSON.stringify((await padState()).strokes);
await page.evaluate(() => document.querySelector('.qz-pad-fullscreen').click());
await sleep(450);
const fs = await page.evaluate(() => {
  const r = document.querySelector('.qz-pad').getBoundingClientRect();
  return { on: document.querySelector('.qz-pad').classList.contains('fullscreen'), x: r.x, y: r.y, w: r.width, h: r.height, open: document.querySelector('.qz-pad').classList.contains('open') };
});
ok('fullscreen-viewport', fs.on && fs.open && Math.abs(fs.x - 10) <= 1 && Math.abs(fs.y - 10) <= 1 && Math.abs(fs.w - 1420) <= 2 && Math.abs(fs.h - 880) <= 2, fs);
ok('fullscreen-keeps-strokes', JSON.stringify((await padState()).strokes) === ptsBeforeFs);
await shot('seewo-fullscreen.png');
await page.keyboard.press('Escape');
await sleep(450);
const restored = await page.evaluate(() => ({
  fs: document.querySelector('.qz-pad').classList.contains('fullscreen'),
  open: document.querySelector('.qz-pad').classList.contains('open'),
  h: document.querySelector('.qz-pad').getBoundingClientRect().height,
  layout: document.querySelector('.qz-pad').dataset.layout,
}));
ok('esc-restores-layout', !restored.fs && restored.open && restored.layout === 'bottom' && Math.abs(restored.h - hBeforeFs) <= 2, { restored, hBeforeFs });
ok('esc-keeps-strokes', JSON.stringify((await padState()).strokes) === ptsBeforeFs);
// F 键切换全屏
await page.keyboard.press('f');
await sleep(400);
ok('f-key-fullscreen', await page.evaluate(() => document.querySelector('.qz-pad').classList.contains('fullscreen')));
await page.keyboard.press('f');
await sleep(400);
ok('f-key-restore', await page.evaluate(() => !document.querySelector('.qz-pad').classList.contains('fullscreen') && document.querySelector('.qz-pad').classList.contains('open')));

/* ---- 8. 深浅双主题 + 桌面 / iPad / 手机零溢出 + 画布占比 ---- */
await page.evaluate(() => document.getElementById('themeBtn').click());
await sleep(400);
ok('light-theme', await page.evaluate(() => document.body.classList.contains('light')));
await shot('seewo-light-bottom.png');
for (const vp of [{ width: 1440, height: 900, tag: 'desktop' }, { width: 1024, height: 768, tag: 'ipad-land' }, { width: 768, height: 1024, tag: 'ipad-port' }, { width: 390, height: 844, tag: 'mobile' }]) {
  await page.setViewport({ width: vp.width, height: vp.height });
  await sleep(450);
  const fit = await noOverflow();
  const info = await page.evaluate(() => {
    const panel = document.querySelector('.qz-pad-panel').getBoundingClientRect();
    const paper = document.querySelector('.qz-pad-paper').getBoundingClientRect();
    const dock = document.querySelector('.qz-pad-dock');
    return { ratio: paper.height / panel.height, singleLine: dock.scrollHeight <= dock.clientHeight + 2, dockFits: dock.getBoundingClientRect().right <= window.innerWidth + 1 };
  });
  ok(`${vp.tag}-no-overflow`, fit);
  ok(`${vp.tag}-paper-ratio`, info.ratio >= 0.75, { ratio: Math.round(info.ratio * 1000) / 1000 });
  ok(`${vp.tag}-dock-single-line`, info.singleLine && info.dockFits, info);
  if (vp.tag === 'mobile') await shot('seewo-mobile-light.png');
  if (vp.tag === 'ipad-port') await shot('seewo-ipad.png');
}
await page.evaluate(() => document.getElementById('themeBtn').click());
await sleep(400);
await shot('seewo-mobile-dark.png');
ok('mobile-dark-no-overflow', await noOverflow());
await page.setViewport({ width: 1440, height: 900 });
await sleep(400);

/* ---- 9. 既有契约 spot-check：d 键开关 + 关键 DOM 类名 ---- */
await page.keyboard.press('d');
await sleep(300);
ok('d-key-closes', await page.evaluate(() => !document.querySelector('.qz-pad').classList.contains('open')));
await page.keyboard.press('d');
await sleep(400);
ok('d-key-reopens', await page.evaluate(() => document.querySelector('.qz-pad').classList.contains('open')));
ok('legacy-dom-contract', await page.evaluate(() =>
  !!document.querySelector('.qz-pad-panel') && !!document.querySelector('.qz-pad-paper') &&
  !!document.querySelector('.qz-pad-bg') && !!document.querySelector('.qz-pad-canvas') &&
  !!document.querySelector('.qz-pad-seg-btn[data-l="side"]') && !!document.querySelector('.qz-pad-swatch.c-red') &&
  !!document.querySelector('.qz-pad-select') && !!document.querySelector('.qz-pad-resize-n') &&
  !!document.querySelector('.qz-pad-resize-w') && !!document.querySelector('.qz-pad-resize-se') &&
  !!document.querySelector('.qz-pad-tool.check') && !!document.querySelector('.qz-pad-tool.learn')
));

ok('zero-console-errors', errors.length === 0, [...new Set(errors)]);
ok('zero-http-4xx-5xx', bad.length === 0, bad);

R.passCount = R.pass.length;
R.failCount = R.fail.length;
await writeFile(new URL('seewo-pad-results.json', ART), JSON.stringify(R, null, 2));
console.log(JSON.stringify(R, null, 2));
await browser.close();
app.kill();
process.exit(R.fail.length ? 1 : 0);