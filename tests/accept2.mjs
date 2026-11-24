import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8790/';
const OUT = new URL('./artifacts/', import.meta.url).pathname.replace(/^\//, '');
const R = { pass: [], fail: [], errors: [], http4xx: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra ? ` ${JSON.stringify(extra)}` : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
page.on('console', m => { if (m.type() === 'error') R.errors.push('[console] ' + m.text()); });
page.on('pageerror', e => R.errors.push('[pageerror] ' + e.message));
page.on('response', r => { if (r.status() >= 400) R.http4xx.push(r.status() + ' ' + r.url()); });

const enterQuiz = async () => {
  await page.evaluate(() => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes('循证刷题')).click());
  await page.waitForSelector('.qz-card', { timeout: 20000 });
};
const switchBank = async name => {
  await page.evaluate(n => [...document.querySelectorAll('.qz-bank-tab')].find(t => t.textContent.includes(n)).click(), name);
  await sleep(350);
};
const jump = async n => {
  await page.evaluate(n => {
    const i = document.querySelector('.qz-jump');
    i.value = String(n);
    i.dispatchEvent(new Event('change', { bubbles: true }));
  }, n);
  await sleep(250);
};
const next = () => page.evaluate(() => document.querySelectorAll('.qz-dock .qz-btn.nav')[1].click());
const katexErrs = () => page.evaluate(() => document.querySelectorAll('.katex-error').length);
const verdict = () => page.evaluate(() => document.querySelector('.qz-verdict')?.className || '');
const clickOpt = i => page.evaluate(i => document.querySelectorAll('.qz-opt')[i].click(), i);
const reveal = () => page.evaluate(() => [...document.querySelectorAll('.qz-selfmark .qz-btn.primary')].find(b => b.textContent.includes('点开答案'))?.click());
const padStore = () => page.evaluate(() => JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1') || 'null'));
const painted = () => page.evaluate(() => {
  const c = document.querySelector('.qz-pad-canvas');
  if (!c) return -1;
  const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0; for (let i = 3; i < px.length; i += 40) if (px[i] > 10) n++;
  return n;
});
const canvasBox = () => page.evaluate(() => { const r = document.querySelector('.qz-pad-canvas').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
async function stroke(box, pts) {
  await page.mouse.move(box.x + pts[0][0] * box.w, box.y + pts[0][1] * box.h);
  await page.mouse.down();
  for (const [fx, fy] of pts.slice(1)) await page.mouse.move(box.x + fx * box.w, box.y + fy * box.h, { steps: 4 });
  await page.mouse.up();
}

await page.goto(BASE, { waitUntil: 'networkidle0' });
await enterQuiz(page);

/* 1. 五套内置题库 */
const tabs = await page.evaluate(() => [...document.querySelectorAll('.qz-bank-tab')].map(t => t.textContent));
ok('five-builtin-banks', tabs.length >= 5 && ['考研数学（一）', '考研数学（二）', '考研英语（一）'].every(n => tabs.some(t => t.includes(n))), tabs);

/* 2. 数一：选择自动判分 */
await switchBank('考研数学（一）');
ok('math1-count', await page.evaluate(() => document.querySelector('.qz-pos').textContent.includes('44')));
ok('math1-q1-paper', await page.evaluate(() => document.querySelector('.qz-card').textContent.includes('2025年数学（一）')));
await clickOpt(1); // Q1 答案 B
await sleep(250);
ok('math1-q1-correct', (await verdict()).includes('ok'));
ok('math1-q1-explanation', await page.evaluate(() => !!document.querySelector('.qz-panel.sol')));
ok('math1-q1-katex-clean', (await katexErrs()) === 0);
await page.screenshot({ path: OUT + '/r2-math1-single.png' });

await next(); await sleep(200);
await clickOpt(0); // Q2 答案 B，选 A → 错
await sleep(250);
ok('math1-q2-wrong-mistake', (await verdict()).includes('bad'));
const mistakeCount = await page.evaluate(() => [...document.querySelectorAll('button,span')].find(e => e.textContent.includes('错题专刷'))?.querySelector('b')?.textContent);
ok('mistake-drill-count', Number(mistakeCount) >= 1, { mistakeCount });

/* 3. 数一解答题 + 多页草稿纸 */
await jump(11); // 填空题（主观）
ok('math1-fill-subjective', await page.evaluate(() => document.querySelector('.qz-card').textContent.includes('填空题')));
await reveal(); await sleep(250);
ok('math1-fill-answer', await page.evaluate(() => document.querySelector('.qz-panel')?.textContent.includes('参考答案')));
ok('math1-fill-katex', (await katexErrs()) === 0);
await page.keyboard.press('d');
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await sleep(400);
let box = await canvasBox();
await stroke(box, [[.15, .7], [.3, .3], [.45, .65], [.6, .3]]);
await sleep(500);
await page.evaluate(() => document.querySelector('.qz-pad [title="新建一页草稿"]').click());
box = await canvasBox();
await stroke(box, [[.2, .5], [.5, .2], [.7, .6]]);
await sleep(500);
ok('pad-2pages', await page.evaluate(() => document.querySelector('.qz-pad-pg-label').textContent) === '2 / 2');
const uid11 = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1')).items).find(k => k.startsWith('kaoyan-math1#')));
ok('pad-per-question-uid', !!uid11, { uid11 });
await page.screenshot({ path: OUT + '/r2-math1-subj-pad.png' });
await next(); await sleep(300);
ok('pad-isolated-next', await page.evaluate(() => document.querySelector('.qz-pad-pg-label').textContent) === '1 / 1');
await page.evaluate(() => document.querySelectorAll('.qz-dock .qz-btn.nav')[0].click()); await sleep(300);
ok('pad-restored-back', await page.evaluate(() => document.querySelector('.qz-pad-pg-label').textContent) === '2 / 2');
ok('pad-restored-paint', (await painted()) > 20);
// 自评「会了」联动
await page.evaluate(() => [...document.querySelectorAll('.qz-selfmark .qz-btn.ok')].find(b => b.textContent.includes('会了'))?.click());
await sleep(600);

/* 4. 数一全卷 KaTeX 扫描（逐题作答/展开后检查） */
let sweepErr = 0;
for (let i = 1; i <= 44; i++) {
  await jump(i);
  await page.evaluate(() => {
    const o = document.querySelector('.qz-opt:not([disabled])');
    if (o) o.click();
    const r = [...document.querySelectorAll('.qz-selfmark .qz-btn.primary')].find(b => b.textContent.includes('点开答案'));
    if (r) r.click();
  });
  await sleep(120);
  sweepErr += await katexErrs();
}
ok('math1-full-sweep-katex-zero', sweepErr === 0, { sweepErr });

/* 5. 数二全卷 + 判分抽查 */
await switchBank('考研数学（二）');
ok('math2-count', await page.evaluate(() => document.querySelector('.qz-pos').textContent.includes('22')));
await clickOpt(2); // 数二 Q1 答案 C
await sleep(250);
ok('math2-q1-correct', (await verdict()).includes('ok'));
sweepErr = 0;
for (let i = 1; i <= 22; i++) {
  await jump(i);
  await page.evaluate(() => {
    const o = document.querySelector('.qz-opt:not([disabled])');
    if (o) o.click();
    const r = [...document.querySelectorAll('.qz-selfmark .qz-btn.primary')].find(b => b.textContent.includes('点开答案'));
    if (r) r.click();
  });
  await sleep(120);
  sweepErr += await katexErrs();
}
ok('math2-full-sweep-katex-zero', sweepErr === 0, { sweepErr });
await jump(18);
ok('math2-q18-note-visible', await page.evaluate(() => document.querySelector('.qz-note')?.textContent.includes('欧拉') || document.querySelector('.qz-card').textContent.includes('备注')));
await page.screenshot({ path: OUT + '/r2-math2-subj.png' });

/* 6. 英语：阅读判分 + 划词查词 + 生词本 */
await switchBank('考研英语（一）');
ok('english-count', await page.evaluate(() => document.querySelector('.qz-pos').textContent.includes('15')));
ok('english-passage-in-stem', await page.evaluate(() => document.querySelector('.qz-stem').textContent.includes('The weather in Texas')));
await clickOpt(2); // Q21 答案 C
await sleep(250);
ok('english-q21-correct', (await verdict()).includes('ok'));
ok('english-explanation-cn', await page.evaluate(() => document.querySelector('.qz-panel.sol')?.textContent.includes('定位句')));

// 划词 "primacy"
const selInfo = await page.evaluate(() => {
  const stem = document.querySelector('.qz-stem');
  const walker = document.createTreeWalker(stem, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const idx = node.textContent.indexOf('primacy');
    if (idx >= 0) {
      const range = document.createRange();
      range.setStart(node, idx); range.setEnd(node, idx + 7);
      const sel = window.getSelection();
      sel.removeAllRanges(); sel.addRange(range);
      stem.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      return true;
    }
  }
  return false;
});
ok('word-selected', selInfo);
await sleep(400);
const popVisible = await page.evaluate(() => {
  const p = document.querySelector('.word-lookup-pop');
  return p && p.style.display !== 'none' && p.querySelector('.wl-word')?.textContent;
});
ok('lookup-pop-shown', popVisible === 'primacy', { popVisible });
await page.screenshot({ path: OUT + '/r2-english-lookup.png' });
await page.evaluate(() => document.querySelector('.word-lookup-pop .wl-add').click());
await sleep(300);
const notebook = await page.evaluate(() => JSON.parse(localStorage.getItem('vocabModule.v1') || '{}').notebook || []);
ok('vocab-notebook-added', notebook.some(e => e.word.toLowerCase() === 'primacy'), notebook.slice(0, 2).map(e => e.word));
ok('lookup-btn-state', await page.evaluate(() => document.querySelector('.word-lookup-pop .wl-add').textContent.includes('已加入')));
await page.keyboard.press('Escape');

/* 7. 英语翻译主观题 */
await jump(11); // 第46题
ok('english-translation', await page.evaluate(() => document.querySelector('.qz-card').textContent.includes('翻译目标句')));
await reveal(); await sleep(250);
ok('english-ref-translation', await page.evaluate(() => document.querySelector('.qz-panel')?.textContent.includes('人工智能')));

/* 8. 复习卡联动 */
await page.evaluate(() => [...document.querySelectorAll('.qz-actions .qz-btn')].find(b => b.textContent.includes('存入复习卡'))?.click());
await sleep(400);
ok('review-card-toast', await page.evaluate(() => document.body.textContent.includes('复习卡')));

/* 9. 刷新持久化 */
await page.reload({ waitUntil: 'networkidle0' });
await enterQuiz(page);
ok('reload-bank-persist', await page.evaluate(() => document.querySelector('.qz-bank-tab.active')?.textContent.includes('考研英语')));
ok('reload-last-question-persist', await page.evaluate(() => document.querySelector('.qz-card').textContent.includes('翻译目标句')));
await jump(1);
ok('reload-record-persist', (await verdict()).includes('ok'));
const d = await padStore();
ok('reload-pad-persist', d && d.items[uid11] && d.items[uid11].p.length === 2, { pages: d?.items[uid11]?.p.length });
ok('reload-vocab-persist', await page.evaluate(() => (JSON.parse(localStorage.getItem('vocabModule.v1')).notebook || []).some(e => e.word.toLowerCase() === 'primacy')));
await switchBank('考研数学（一）');
await jump(11);
await page.keyboard.press('d');
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await sleep(400);
ok('reload-pad-paint', (await painted()) > 20);

R.errors = [...new Set(R.errors)];
console.log(JSON.stringify(R, null, 2));
fs.writeFileSync(OUT + '/result2.json', JSON.stringify(R, null, 2));
await browser.close();
process.exit(R.fail.length || R.errors.length || R.http4xx.length ? 1 : 0);