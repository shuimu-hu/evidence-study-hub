// accept3.mjs — 本轮升级验收：阅读左文右题 + 荧光高亮 + 错因复盘 + 连对出库 + 导出
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8790/';
const OUT = new URL('./artifacts/', import.meta.url).pathname.replace(/^\//, '');
const R = { pass: [], fail: [], errors: [], http4xx: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra ? ` ${JSON.stringify(extra)}` : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'] });

async function newPage(vp) {
  const page = await browser.newPage();
  await page.setViewport(vp);
  page.on('console', m => { if (m.type() === 'error') R.errors.push('[console] ' + m.text()); });
  page.on('pageerror', e => R.errors.push('[pageerror] ' + e.message));
  page.on('response', r => { if (r.status() >= 400) R.http4xx.push(r.status() + ' ' + r.url()); });
  return page;
}
const enterQuiz = async page => {
  await page.evaluate(() => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes('循证刷题')).click());
  await page.waitForSelector('.qz-card', { timeout: 20000 });
};
const switchBank = (page, name) => page.evaluate(n => [...document.querySelectorAll('.qz-bank-tab')].find(t => t.textContent.includes(n)).click(), name).then(() => sleep(350));
const jump = (page, n) => page.evaluate(n => {
  const i = document.querySelector('.qz-jump');
  i.value = String(n);
  i.dispatchEvent(new Event('change', { bubbles: true }));
}, n).then(() => sleep(250));
const next = page => page.evaluate(() => document.querySelectorAll('.qz-dock .qz-btn.nav')[1].click()).then(() => sleep(250));
const clickOpt = (page, i) => page.evaluate(i => document.querySelectorAll('.qz-opt')[i].click(), i).then(() => sleep(250));
const verdict = page => page.evaluate(() => document.querySelector('.qz-verdict')?.className || '');
const quizRec = (page, uid) => page.evaluate(u => JSON.parse(localStorage.getItem('evidenceQuiz.v1') || '{}').records?.[u] || null, uid);
const hlStore = page => page.evaluate(() => JSON.parse(localStorage.getItem('evidenceQuiz.highlights.v1') || '{}'));
const clickByText = (page, sel, text) => page.evaluate((s, t) => [...document.querySelectorAll(s)].find(b => b.textContent.includes(t))?.click(), sel, text).then(() => sleep(300));
const selectInPassage = (page, phrase) => page.evaluate(p => {
  const body = document.querySelector('.qz-passage-body');
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const idx = node.textContent.indexOf(p);
    if (idx >= 0) {
      const range = document.createRange();
      range.setStart(node, idx); range.setEnd(node, idx + p.length);
      const sel = window.getSelection();
      sel.removeAllRanges(); sel.addRange(range);
      body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      return true;
    }
  }
  return false;
}, phrase);
const captureExport = (page, btnText) => page.evaluate(t => new Promise(res => {
  const orig = URL.createObjectURL;
  URL.createObjectURL = b => {
    URL.createObjectURL = orig;
    Promise.all([b.text(), b.slice(0, 3).arrayBuffer()]).then(([text, head3]) => {
      const bytes = new Uint8Array(head3);
      res({ type: b.type, size: b.size, head: text.slice(0, 3000), bom: bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF });
    });
    return orig.call(URL, b);
  };
  [...document.querySelectorAll('.qz-drillbar .qz-btn')].find(b => b.textContent.includes(t))?.click();
  setTimeout(() => res(null), 3000);
}), btnText);

/* ================= 桌面 1440×900 ================= */
const page = await newPage({ width: 1440, height: 900, deviceScaleFactor: 1 });
await page.goto(BASE, { waitUntil: 'networkidle0' });
await enterQuiz(page);
await switchBank(page, '考研英语（一）');

/* 1. 左文右题分栏 */
const geo = await page.evaluate(() => {
  const split = document.querySelector('.qz-split');
  const left = document.querySelector('.qz-passage-card');
  const right = document.querySelector('.qz-question-col');
  const body = document.querySelector('.qz-passage-body');
  const rstem = right.querySelector('.qz-stem');
  return {
    hasSplit: !!split, cols: getComputedStyle(split).gridTemplateColumns.split(' ').length,
    leftRight: left.getBoundingClientRect().right, rightX: right.getBoundingClientRect().x,
    pnums: body.querySelectorAll('.qz-pnum').length,
    passageHead: body.textContent.includes('The weather in Texas'),
    rightStem: rstem.textContent.trim(),
    rightHasPassage: rstem.textContent.includes('The weather in Texas'),
    bodyScrollable: body.scrollHeight > body.clientHeight
  };
});
ok('split-two-columns', geo.hasSplit && geo.cols === 2 && geo.leftRight <= geo.rightX + 2, geo);
ok('passage-numbered', geo.pnums >= 6 && geo.passageHead, { pnums: geo.pnums });
ok('right-only-small-stem', geo.rightStem.includes('In paragraph 1') && !geo.rightHasPassage, { stem: geo.rightStem.slice(0, 60) });
ok('passage-own-scroll', geo.bodyScrollable);
await page.screenshot({ path: OUT + '/r3-split-dark.png' });

/* 2. 21→22 切小题：左栏不重载、滚动保持 */
await page.evaluate(() => {
  const body = document.querySelector('.qz-passage-body');
  body.scrollTop = 150;
  window.__leftNode = body;
  window.__scrollAt = body.scrollTop;
});
await sleep(200);
await next(page);
const keep = await page.evaluate(() => ({
  sameNode: document.querySelector('.qz-passage-body') === window.__leftNode,
  scrollTop: document.querySelector('.qz-passage-body').scrollTop,
  expected: window.__scrollAt,
  badge: document.querySelector('.qz-passage-head .qz-chip.info')?.textContent,
  stem: document.querySelector('.qz-question-col .qz-stem').textContent
}));
ok('switch-keeps-left-node', keep.sameNode, keep);
ok('switch-keeps-scroll', keep.scrollTop === keep.expected && keep.expected > 100, { scrollTop: keep.scrollTop, expected: keep.expected });
ok('switch-right-updated', keep.stem.includes('Quinn') && keep.badge.includes('2'), { badge: keep.badge });

/* 3. 荧光标黄：工具条 + 持久化 */
ok('select-phrase', await selectInPassage(page, 'primacy of human activity'));
await sleep(250);
ok('hl-btn-enabled', await page.evaluate(() => !document.querySelector('.qz-hl-btn').disabled));
await page.evaluate(() => document.querySelector('.qz-hl-btn').click());
await sleep(250);
let hl = await hlStore(page);
ok('hl-saved', (hl['kaoyan-english::Text 1'] || []).length === 1, hl);
ok('hl-mark-rendered', await page.evaluate(() => document.querySelectorAll('.qz-passage-body mark.qz-hl').length) === 1);
ok('hl-count-chip', await page.evaluate(() => document.querySelector('.qz-hl-count').textContent.includes('1 处')));

await page.reload({ waitUntil: 'networkidle0' });
await enterQuiz(page);
ok('hl-survives-reload', await page.evaluate(() => document.querySelectorAll('.qz-passage-body mark.qz-hl').length) === 1);
await jump(page, 1);
ok('hl-shared-across-subquestions', await page.evaluate(() => document.querySelectorAll('.qz-passage-body mark.qz-hl').length) === 1);

/* 4. 点击高亮取消 */
await page.evaluate(() => document.querySelector('.qz-passage-body mark.qz-hl').click());
await sleep(250);
hl = await hlStore(page);
ok('hl-click-removes', await page.evaluate(() => document.querySelectorAll('.qz-passage-body mark.qz-hl').length) === 0 && (hl['kaoyan-english::Text 1'] || []).length === 0);

/* 5. 划词查词浮层内一键标黄（共存） */
ok('select-word', await selectInPassage(page, 'mitigation'));
await sleep(450);
const popState = await page.evaluate(() => {
  const pop = document.querySelector('.word-lookup-pop');
  return { shown: pop && pop.style.display !== 'none', word: pop?.querySelector('.wl-word')?.textContent, hasHl: !!pop?.querySelector('.wl-hl'), hasAdd: !!pop?.querySelector('.wl-add') };
});
ok('lookup-pop-coexists', popState.shown && popState.word === 'mitigation' && popState.hasAdd, popState);
ok('lookup-pop-hl-btn', popState.hasHl, popState);
await page.evaluate(() => document.querySelector('.word-lookup-pop .wl-hl').click());
await sleep(250);
ok('hl-via-pop', await page.evaluate(() => document.querySelectorAll('.qz-passage-body mark.qz-hl').length) === 1);
await page.keyboard.press('Escape');

/* 6. 定位句 → 左栏高亮并滚动（Q22 定位在 P3） */
await jump(page, 2);
await clickOpt(page, 1); // Q22 答案 B
ok('q22-correct', (await verdict(page)).includes('ok'));
ok('locate-btn-present', await page.evaluate(() => !!document.querySelector('.qz-locate-btn')));
await page.evaluate(() => { document.querySelector('.qz-passage-body').scrollTop = 0; });
await page.evaluate(() => document.querySelector('.qz-locate-btn').click());
await sleep(800);
const loc = await page.evaluate(() => ({
  marks: document.querySelectorAll('.qz-passage-body mark.qz-locate').length,
  para: document.querySelector('.qz-passage-body mark.qz-locate')?.closest('.qz-para')?.dataset.p,
  scrollTop: document.querySelector('.qz-passage-body').scrollTop
}));
ok('locate-highlight', loc.marks >= 1 && loc.para === '2', loc);
ok('locate-scrolls', loc.scrollTop > 30, { scrollTop: loc.scrollTop });
await page.screenshot({ path: OUT + '/r3-locate.png' });

/* 7. 错因标签 + 复盘笔记持久化 */
await clickByText(page, '.qz-cause', '概念混淆');
await clickByText(page, '.qz-cause', '词汇障碍');
await page.evaluate(() => {
  const i = document.querySelector('.qz-note-input');
  i.value = '定位到第三段 Quinn 的批评语气，dismiss 是贬斥';
  i.dispatchEvent(new Event('input', { bubbles: true }));
});
await sleep(300);
let rec = await quizRec(page, 'kaoyan-english#22');
ok('causes-note-saved', rec?.causeTags?.length === 2 && rec.reviewNote.includes('Quinn'), rec);
await page.reload({ waitUntil: 'networkidle0' });
await enterQuiz(page);
const reflect = await page.evaluate(() => ({
  on: document.querySelectorAll('.qz-cause.on').length,
  note: document.querySelector('.qz-note-input')?.value
}));
ok('causes-note-survive-reload', reflect.on === 2 && reflect.note.includes('Quinn'), reflect);

/* 8. 客观题连对 2 次出库（Q23：错 → 记掌握×2） */
await jump(page, 3);
await clickOpt(page, 1); // Q23 答案 A，选 B → 错
ok('q23-wrong-inbook', (await verdict(page)).includes('bad'));
rec = await quizRec(page, 'kaoyan-english#23');
ok('q23-streak0', rec.inBook === true && rec.streak === 0, rec);
ok('progress-tag-0', await page.evaluate(() => document.querySelector('.qz-tag.prog')?.textContent.includes('还差2次')));
await clickByText(page, '.qz-verdict .qz-btn', '记一次掌握');
rec = await quizRec(page, 'kaoyan-english#23');
ok('q23-streak1-still-inbook', rec.inBook === true && rec.streak === 1, rec);
ok('progress-tag-1', await page.evaluate(() => document.querySelector('.qz-tag.prog')?.textContent.includes('还差1次')));
await clickByText(page, '.qz-verdict .qz-btn', '重做');
await clickOpt(page, 0); // Q23 正确答案 A → 第 2 次掌握
rec = await quizRec(page, 'kaoyan-english#23');
ok('q23-graduated', rec.inBook === false && rec.eliminated === true && rec.streak === 2, rec);
ok('eliminated-tag', await page.evaluate(() => document.querySelector('.qz-tag.prog.done')?.textContent.includes('已消灭')));

/* 9. 连续答对 2 次出库 + 答错清零（Q24） */
await jump(page, 4);
await clickOpt(page, 0); // Q24 答案 C → 错
await clickByText(page, '.qz-verdict .qz-btn', '重做');
await clickOpt(page, 2); // 对 → streak1
rec = await quizRec(page, 'kaoyan-english#24');
ok('q24-correct1-inbook', rec.inBook === true && rec.streak === 1 && rec.status === 'correct', rec);
await clickByText(page, '.qz-verdict .qz-btn', '重做');
await clickOpt(page, 0); // 又错 → 清零
rec = await quizRec(page, 'kaoyan-english#24');
ok('q24-wrong-resets-streak', rec.inBook === true && rec.streak === 0, rec);
await clickByText(page, '.qz-verdict .qz-btn', '重做');
await clickOpt(page, 2);
await clickByText(page, '.qz-verdict .qz-btn', '重做');
await clickOpt(page, 2);
rec = await quizRec(page, 'kaoyan-english#24');
ok('q24-two-correct-graduated', rec.inBook === false && rec.eliminated === true, rec);

/* 10. 主观题「不会 → 会了×2」出库（数一 Q11） */
await switchBank(page, '考研数学（一）');
await jump(page, 11);
await clickByText(page, '.qz-selfmark .qz-btn', '点开答案');
await clickByText(page, '.qz-selfmark .qz-btn', '不会');
await sleep(700);
rec = await quizRec(page, 'kaoyan-math1#11');
ok('subj-unsure-inbook', rec.inBook === true && rec.streak === 0, rec);
await jump(page, 11);
await clickByText(page, '.qz-selfmark .qz-btn', '会了');
await sleep(700);
rec = await quizRec(page, 'kaoyan-math1#11');
ok('subj-know1-inbook', rec.inBook === true && rec.streak === 1, rec);
await jump(page, 11);
await clickByText(page, '.qz-selfmark .qz-btn', '会了');
await sleep(700);
rec = await quizRec(page, 'kaoyan-math1#11');
ok('subj-know2-graduated', rec.inBook === false && rec.eliminated === true, rec);

/* 11. 错题专刷：错因二次筛选 + 导出 */
await switchBank(page, '考研英语（一）');
await jump(page, 5);
await clickOpt(page, 0); // Q25 答案 D → 错，留在错题本
await clickByText(page, '.qz-cause', '思路卡壳');
await page.evaluate(() => {
  const i = document.querySelector('.qz-note-input');
  i.value = '最后一段暗示气候变化教学被政治化，注意 slanted';
  i.dispatchEvent(new Event('input', { bubbles: true }));
});
await sleep(200);
await page.evaluate(() => document.querySelector('.qz-chips button.qz-chip.bad').click());
await sleep(300);
ok('drillbar-visible', await page.evaluate(() => document.querySelector('.qz-drillbar').style.display !== 'none'));
ok('drill-only-q25', await page.evaluate(() => document.querySelector('.qz-pos').textContent.includes('1 / 1')));
const setCause = v => page.evaluate(v => {
  const s = document.querySelector('.qz-drillbar select');
  s.value = v; s.dispatchEvent(new Event('change', { bubbles: true }));
}, v).then(() => sleep(250));
await setCause('思路卡壳');
ok('cause-filter-match', await page.evaluate(() => document.querySelector('.qz-pos').textContent.includes('1 / 1')));
await setCause('概念混淆');
ok('cause-filter-empty', await page.evaluate(() => !!document.querySelector('.qz-empty')));
await setCause('');
const md = await captureExport(page, 'Markdown');
ok('export-md', md && md.type.includes('markdown') && md.head.includes('思路卡壳') && md.head.includes('错题复盘') && md.head.includes('slanted'), md && { type: md.type, size: md.size });
const csv = await captureExport(page, 'CSV');
ok('export-csv', csv && csv.type.includes('csv') && csv.bom && csv.head.includes('错因标签') && csv.head.includes('复盘笔记'), csv && { type: csv.type, size: csv.size, bom: csv.bom });

/* 12. 复习卡携带错因与笔记 */
await page.evaluate(() => {
  const s = document.querySelector('.qz-filters select[aria-label="按掌握状态筛选"]');
  s.value = 'all'; s.dispatchEvent(new Event('change', { bubbles: true }));
});
await sleep(250);
await jump(page, 5);
await clickByText(page, '.qz-actions .qz-btn', '存入复习卡');
const card = await page.evaluate(() => JSON.parse(localStorage.getItem('reviewCards') || '[]')[0]);
ok('review-card-causes-note', card && card.back.includes('错因：思路卡壳') && card.back.includes('复盘笔记') && card.tags.includes('思路卡壳'), card && { tags: card.tags });

/* 13. 浅色主题 */
await page.evaluate(() => document.getElementById('themeBtn').click());
await sleep(400);
const lightHl = await page.evaluate(() => ({
  light: document.body.classList.contains('light'),
  hlBg: getComputedStyle(document.querySelector('.qz-passage-body mark.qz-hl')).backgroundColor
}));
ok('light-theme-hl-visible', lightHl.light && lightHl.hlBg !== 'rgba(0, 0, 0, 0)', lightHl);
await page.screenshot({ path: OUT + '/r3-split-light.png' });

/* ================= 平板竖屏 834×1112：上下折叠 ================= */
const pad = await newPage({ width: 834, height: 1112, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
await pad.goto(BASE, { waitUntil: 'networkidle0' });
await enterQuiz(pad);
await sleep(300);
const narrow = await pad.evaluate(() => {
  const split = document.querySelector('.qz-split');
  const left = document.querySelector('.qz-passage-card');
  const body = document.querySelector('.qz-passage-body');
  return {
    cols: getComputedStyle(split).gridTemplateColumns.split(' ').length,
    stacked: left.getBoundingClientRect().width > split.getBoundingClientRect().width - 4,
    bodyMax: body.getBoundingClientRect().height < 600,
    sticky: getComputedStyle(left).position
  };
});
ok('narrow-stacked', narrow.cols === 1 && narrow.stacked && narrow.sticky === 'static', narrow);
ok('select-phrase-narrow', await selectInPassage(pad, 'extreme heat'));
await sleep(250);
await pad.evaluate(() => document.querySelector('.qz-hl-btn').click());
await sleep(250);
ok('narrow-hl-works', await pad.evaluate(() => document.querySelectorAll('.qz-passage-body mark.qz-hl').length) >= 1);
await pad.evaluate(() => document.querySelector('.qz-collapse-btn').click());
await sleep(200);
ok('narrow-collapse', await pad.evaluate(() => getComputedStyle(document.querySelector('.qz-passage-body')).display === 'none'));
await pad.evaluate(() => document.querySelector('.qz-collapse-btn').click());
await sleep(200);
ok('narrow-expand', await pad.evaluate(() => getComputedStyle(document.querySelector('.qz-passage-body')).display !== 'none'));
await pad.screenshot({ path: OUT + '/r3-narrow.png' });

R.errors = [...new Set(R.errors)];
console.log(JSON.stringify(R, null, 2));
fs.writeFileSync(OUT + '/result3.json', JSON.stringify(R, null, 2));
await browser.close();
process.exit(R.fail.length || R.errors.length || R.http4xx.length ? 1 : 0);