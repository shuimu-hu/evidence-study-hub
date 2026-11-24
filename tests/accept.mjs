import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:8790/';
const OUT = process.env.SHOT_DIR || new URL('./artifacts/', import.meta.url).pathname.replace(/^\//, '');
const R = { pass: [], fail: [], errors: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra ? ` ${JSON.stringify(extra)}` : ''));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1']
});

async function newPage(vp) {
  const page = await browser.newPage();
  await page.setViewport(vp);
  page.on('console', m => { if (m.type() === 'error') R.errors.push(`[console] ${m.text()}`); });
  page.on('pageerror', e => R.errors.push(`[pageerror] ${e.message}`));
  return page;
}

const enterQuiz = async page => {
  await page.evaluate(() => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes('循证刷题')).click());
  await page.waitForSelector('.qz-card', { timeout: 20000 });
};
const openPad = async page => {
  await page.evaluate(() => document.querySelector('.qz-toolbar .qz-btn.pad').click());
  await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
  await new Promise(r => setTimeout(r, 350));
};
const canvasBox = page => page.evaluate(() => {
  const r = document.querySelector('.qz-pad-canvas').getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});
const painted = page => page.evaluate(() => {
  const c = document.querySelector('.qz-pad-canvas');
  const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0; for (let i = 3; i < px.length; i += 40) if (px[i] > 10) n++;
  return n;
});
const store = page => page.evaluate(() => JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1') || 'null'));
const clickTitle = (page, t) => page.evaluate(t => document.querySelector(`.qz-pad [title="${t}"]`).click(), t);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function mouseStroke(page, box, pts) {
  await page.mouse.move(box.x + pts[0][0] * box.w, box.y + pts[0][1] * box.h);
  await page.mouse.down();
  for (const [fx, fy] of pts.slice(1)) await page.mouse.move(box.x + fx * box.w, box.y + fy * box.h, { steps: 4 });
  await page.mouse.up();
}

/* ================= 桌面 1440×900 ================= */
const page = await newPage({ width: 1440, height: 900, deviceScaleFactor: 1 });
await page.goto(BASE, { waitUntil: 'networkidle0' });
await enterQuiz(page);
await page.keyboard.press('d');                       // 快捷键 D 展开
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await sleep(400);

let geo = await page.evaluate(() => {
  const p = document.querySelector('.qz-pad').getBoundingClientRect();
  const q = document.querySelector('.quiz-root').getBoundingClientRect();
  return { px: p.x, pw: p.width, ph: p.height, qright: q.right, layout: document.querySelector('.qz-pad').dataset.layout };
});
ok('desktop-side-layout', geo.layout === 'side' && geo.px > 900 && geo.ph > 600, geo);
ok('desktop-no-overlap', geo.qright <= geo.px + 2, { qright: geo.qright, padX: geo.px });
await page.screenshot({ path: OUT + '/desktop-dark-side.png' });

let box = await canvasBox(page);
await mouseStroke(page, box, [[.12, .75], [.2, .3], [.3, .7], [.4, .25], [.5, .65], [.6, .3], [.7, .6]]);
await sleep(600);
let d = await store(page);
let uid = Object.keys(d.items)[0];
ok('desktop-draw-persist', d.items[uid].p[0].s.length === 1 && d.items[uid].p[0].s[0].pts.length >= 6, { pts: d.items[uid].p[0].s[0].pts.length });
ok('desktop-badge', await page.evaluate(() => document.querySelector('.qz-toolbar .qz-btn.pad').textContent.includes('1页')));

await clickTitle(page, '撤销上一笔');
ok('undo', (await painted(page)) === 0);
await clickTitle(page, '重做');
ok('redo', (await painted(page)) > 50);

await clickTitle(page, '新建一页草稿');
ok('page-add', await page.evaluate(() => document.querySelector('.qz-pad-pg-label').textContent) === '2 / 2');
box = await canvasBox(page);
await mouseStroke(page, box, [[.3, .5], [.5, .2], [.7, .6]]);
await clickTitle(page, '上一页');
ok('page-prev-restores', (await painted(page)) > 50);
await clickTitle(page, '下一页');
ok('page-next', (await painted(page)) > 20);

// 切题隔离
await page.evaluate(() => document.querySelectorAll('.qz-dock .qz-btn.nav')[1].click());
await sleep(250);
ok('switch-q-empty', await page.evaluate(() => document.querySelector('.qz-pad-pg-label').textContent) === '1 / 1' && (await painted(page)) === 0);
await page.evaluate(() => document.querySelectorAll('.qz-dock .qz-btn.nav')[0].click());
await sleep(250);
ok('switch-back-restores', await page.evaluate(() => document.querySelector('.qz-pad-pg-label').textContent) === '2 / 2' && (await painted(page)) > 20);

// 压感（CDP 真实 pen 事件，force 变化）
const cdp = await page.createCDPSession();
box = await canvasBox(page);
const penEv = (type, fx, fy, force) => cdp.send('Input.dispatchMouseEvent', {
  type, x: box.x + fx * box.w, y: box.y + fy * box.h,
  button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1,
  clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force
});
await penEv('mousePressed', .15, .2, .15);
await penEv('mouseMoved', .35, .35, .9);
await penEv('mouseMoved', .55, .15, .3);
await penEv('mouseReleased', .55, .15, 0);
await sleep(600);
d = await store(page);
const pressures = d.items[uid].p[1].s.slice(-1)[0].pts.map(p => p[2]);
ok('pen-pressure', pressures.some(p => p > .7) && pressures.some(p => p < .4), pressures);

// 防手掌误触：touch 被忽略
const before = await painted(page);
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + .2 * box.w, y: box.y + .5 * box.h }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x + .6 * box.w, y: box.y + .5 * box.h }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await sleep(200);
ok('palm-rejection', (await painted(page)) === before);
await clickTitle(page, '开启后忽略手指触摸，仅响应手写笔与鼠标，防止手掌误触');   // 关闭仅手写笔
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + .2 * box.w, y: box.y + .8 * box.h }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x + .6 * box.w, y: box.y + .8 * box.h }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await sleep(300);
ok('touch-draws-when-off', (await painted(page)) > before);
await clickTitle(page, '开启后忽略手指触摸，仅响应手写笔与鼠标，防止手掌误触');   // 恢复开启

// 浮层：拖动 + 最小化
await page.evaluate(() => document.querySelector('.qz-pad-seg-btn[data-l="float"]').click());
await sleep(350);
const f0 = await page.evaluate(() => { const r = document.querySelector('.qz-pad').getBoundingClientRect(); return { x: r.x, y: r.y }; });
const headBox = await page.evaluate(() => { const r = document.querySelector('.qz-pad-head').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 10 }; });
await page.mouse.move(headBox.x, headBox.y); await page.mouse.down();
await page.mouse.move(headBox.x - 260, headBox.y + 120, { steps: 8 }); await page.mouse.up();
const f1 = await page.evaluate(() => { const r = document.querySelector('.qz-pad').getBoundingClientRect(); return { x: r.x, y: r.y }; });
ok('float-drag', Math.abs(f1.x - f0.x) > 150 && Math.abs(f1.y - f0.y) > 60, { f0, f1 });
await page.screenshot({ path: OUT + '/desktop-float.png' });
await page.evaluate(() => document.querySelector('.qz-pad [title="最小化为悬浮笔"]').click());
await sleep(200);
ok('float-minimize', await page.evaluate(() => document.querySelector('.qz-pad').classList.contains('min') && getComputedStyle(document.querySelector('.qz-pad-pill')).display !== 'none'));
await page.evaluate(() => document.querySelector('.qz-pad-pill').click());
await sleep(300);
ok('float-restore', await page.evaluate(() => document.querySelector('.qz-pad').classList.contains('open') && !document.querySelector('.qz-pad').classList.contains('min')));

// 底部抽屉（桌面）
await page.evaluate(() => document.querySelector('.qz-pad-seg-btn[data-l="bottom"]').click());
await sleep(350);
geo = await page.evaluate(() => { const r = document.querySelector('.qz-pad').getBoundingClientRect(); return { y: r.y, h: r.height, w: r.width }; });
ok('desktop-bottom', geo.w > 1200 && geo.h < 500 && geo.y > 400, geo);
await page.evaluate(() => document.querySelector('.qz-pad-seg-btn[data-l="side"]').click());
await sleep(300);

// PNG 导出
const exp = await page.evaluate(() => new Promise(res => {
  const orig = URL.createObjectURL;
  URL.createObjectURL = b => { URL.createObjectURL = orig; res({ type: b.type, size: b.size }); return orig.call(URL, b); };
  document.querySelector('.qz-pad [title="导出当前页为 PNG 图片"]').click();
  setTimeout(() => res(null), 3000);
}));
ok('export-png', exp && exp.type === 'image/png' && exp.size > 2000, exp);

// 刷新持久化
await page.reload({ waitUntil: 'networkidle0' });
await enterQuiz(page);
await openPad(page);
d = await store(page);
ok('reload-persist', d.items[uid].p.length === 2 && (await painted(page)) > 20, { pages: d.items[uid].p.length });
ok('reload-prefs', d.prefs.penOnly === true && d.prefs.layout === 'side', d.prefs);

// 浅色主题
await page.evaluate(() => document.getElementById('themeBtn').click());
await sleep(400);
await page.screenshot({ path: OUT + '/desktop-light-side.png' });
ok('light-theme', await page.evaluate(() => document.body.classList.contains('light')));

// LRU 40 题保护
await page.evaluate(() => {
  const d = JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1'));
  for (let i = 0; i < 45; i++) d.items['lru#' + i] = { t: Date.now() - 100000 + i, i: 0, p: [{ s: [{ t: 'pen', c: 'ink', w: 4, pts: [[100, 100, .5], [200, 200, .5]] }] }] };
  localStorage.setItem('evidenceQuiz.scratchpad.v1', JSON.stringify(d));
});
box = await canvasBox(page);
await mouseStroke(page, box, [[.2, .2], [.4, .4]]);
await sleep(600);
d = await store(page);
ok('lru-40', Object.keys(d.items).length <= 40, { n: Object.keys(d.items).length });

/* ================= iPad 竖屏 834×1112 触控 ================= */
const pad2 = await newPage({ width: 834, height: 1112, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
await pad2.goto(BASE, { waitUntil: 'networkidle0' });
await enterQuiz(pad2);
await openPad(pad2);
geo = await pad2.evaluate(() => {
  const p = document.querySelector('.qz-pad').getBoundingClientRect();
  const pg = document.querySelector('.qz-pad-pages').getBoundingClientRect();
  return { y: p.y, h: p.height, w: p.width, pagesBottom: pg.bottom, winH: innerHeight, coarse: matchMedia('(pointer: coarse)').matches };
});
ok('ipad-bottom-drawer', geo.w > 800 && geo.y > 500 && geo.pagesBottom <= geo.winH, geo);
await pad2.screenshot({ path: OUT + '/ipad-portrait.png' });
// 关闭仅手写笔后手指可写
await clickTitle(pad2, '开启后忽略手指触摸，仅响应手写笔与鼠标，防止手掌误触');
const b2 = await canvasBox(pad2);
const cdp2 = await pad2.createCDPSession();
await cdp2.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b2.x + .2 * b2.w, y: b2.y + .4 * b2.h }] });
for (let i = 3; i <= 8; i++) await cdp2.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: b2.x + i / 10 * b2.w, y: b2.y + (.4 + Math.sin(i) * .2) * b2.h }] });
await cdp2.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await sleep(600);
const d2 = await store(pad2);
ok('ipad-touch-draw', d2 && Object.values(d2.items)[0].p[0].s.length >= 1);
await pad2.screenshot({ path: OUT + '/ipad-drawn.png' });

R.errors = [...new Set(R.errors)];
console.log(JSON.stringify(R, null, 2));
await browser.close();
fs.writeFileSync(OUT + '/result.json', JSON.stringify(R, null, 2));
process.exit(R.fail.length || R.errors.length ? 1 : 0);