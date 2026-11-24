// accept5.mjs — 第 3 轮升级验收：考研词库 + 乱序/Unit 通关 + 28 天热力图 + 语境原句生词本 + 考研范文/逐句红绿精批
import puppeteer from 'puppeteer-core';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8790/';
const OUT = new URL('./artifacts/', import.meta.url).pathname.replace(/^\//, '');
const R = { pass: [], fail: [], errors: [], http4xx: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra ? ` ${JSON.stringify(extra)}` : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'] });

async function newPage(vp) {
  const page = await browser.newPage();
  await page.setViewport(vp);
  page.on('console', m => {
    if (m.type() !== 'error') return;
    // 预期内：未配置模型时 /api/writing/evaluate 返回 503 友好降级，浏览器会记录资源加载错误
    if (m.text().includes('503') && (m.location()?.url || '').includes('/api/writing/evaluate')) return;
    R.errors.push('[console] ' + m.text());
  });
  page.on('pageerror', e => R.errors.push('[pageerror] ' + e.message));
  page.on('response', r => { if (r.status() >= 400) R.http4xx.push(r.status() + ' ' + r.url()); });
  return page;
}
const nav = (page, t) => page.evaluate(t => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes(t)).click(), t);
const enterVocab = async page => {
  await nav(page, '英语词卡');
  await page.waitForSelector('.vocab-root .vc-flashcard, .vocab-root .vc-empty', { timeout: 20000 });
};
const enterQuiz = async page => {
  await nav(page, '循证刷题');
  await page.waitForSelector('.qz-card', { timeout: 20000 });
};
const switchBank = (page, name) => page.evaluate(n => [...document.querySelectorAll('.qz-bank-tab')].find(t => t.textContent.includes(n)).click(), name).then(() => sleep(350));
const setBook = (page, id) => page.evaluate(v => {
  const s = document.querySelector('.vocab-root .vc-dash select');
  s.value = v;
  s.dispatchEvent(new Event('change', { bubbles: true }));
}, id).then(() => sleep(450));
const cardWord = page => page.evaluate(() => document.querySelector('.vocab-root .vc-word')?.textContent || '');
const clickByText = (page, sel, text) => page.evaluate((s, t) => {
  const b = [...document.querySelectorAll(s)].find(x => x.textContent.includes(t));
  if (b) { b.click(); return true; }
  return false;
}, sel, text).then(r => sleep(300).then(() => r));
const vocabState = page => page.evaluate(() => JSON.parse(localStorage.getItem('vocabModule.v1') || '{}'));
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

/* ================= 桌面 1440×900 ================= */
const page = await newPage({ width: 1440, height: 900, deviceScaleFactor: 1 });
await page.goto(BASE, { waitUntil: 'networkidle0' });

/* 1. 入口更名 + 考研词书秒加载 */
ok('nav-renamed', await page.evaluate(() => [...document.querySelectorAll('nav button')].some(b => b.textContent.includes('英语词卡')) && ![...document.querySelectorAll('nav button')].some(b => b.textContent.includes('四六级词卡'))));
await enterVocab(page);
const opts = await page.evaluate(() => [...document.querySelectorAll('.vocab-root .vc-dash select option')].map(o => ({ v: o.value, t: o.textContent })));
ok('book-options', opts.some(o => o.v === 'kaoyan' && o.t.includes('5,047')) && opts.some(o => o.v === 'cet4') && opts.some(o => o.v === 'cet6') && opts.some(o => o.v === 'notebook'), opts.map(o => o.v));
const t0 = Date.now();
await page.evaluate(() => {
  const s = document.querySelector('.vocab-root .vc-dash select');
  s.value = 'kaoyan';
  s.dispatchEvent(new Event('change', { bubbles: true }));
});
await page.waitForFunction(() => document.querySelector('.vocab-root .vc-dash select').value === 'kaoyan' && !!document.querySelector('.vocab-root .vc-flashcard'), { timeout: 8000 });
const loadMs = Date.now() - t0;
ok('kaoyan-fast-load', loadMs < 4000, { loadMs });
const w1 = await cardWord(page);
ok('kaoyan-first-card', !!w1 && w1 !== 'abandon', { w1 });
ok('heat-28-cells', await page.evaluate(() => document.querySelectorAll('.vc-heatcell').length) === 28);

/* 2. 乱序：稳定种子 + 重新洗牌 + 刷新复现 */
await clickByText(page, '.vc-ordertools .vc-mode', '乱序');
const w2 = await cardWord(page);
ok('shuffle-on', await page.evaluate(() => [...document.querySelectorAll('.vc-ordertools .vc-mode')].find(b => b.textContent === '乱序').classList.contains('active')) && !!w2, { w2 });
const seedBefore = (await vocabState(page)).ui.seed;
await clickByText(page, '.vc-ordertools .vc-btn', '重新洗牌');
const w3 = await cardWord(page);
const seedAfter = (await vocabState(page)).ui.seed;
ok('reshuffle-new-seed', seedAfter !== seedBefore && !!w3, { seedBefore, seedAfter, w3 });
await page.reload({ waitUntil: 'networkidle0' });
await enterVocab(page);
await setBook(page, 'kaoyan');
ok('shuffle-survives-reload', (await cardWord(page)) === w3, { expect: w3, got: await cardWord(page) });
await page.screenshot({ path: OUT + '/r5-kaoyan-shuffle.png' });

/* 3. Unit 1 通关（20 词） */
await clickByText(page, '.vc-ordertools .vc-mode', '分 Unit 通关');
const unitLabel = await page.evaluate(() => document.querySelector('.vc-unitlabel')?.textContent || '');
ok('unit-label', unitLabel === 'Unit 1 / 253', { unitLabel });
ok('unit-progress-0', await page.evaluate(() => [...document.querySelectorAll('.vc-ordertools .vc-chip')].some(c => c.textContent.includes('本关 0 / 20'))));
for (let i = 0; i < 20; i++) {
  await page.keyboard.press('Space');
  await sleep(50);
  await page.keyboard.press('3');
  await sleep(70);
}
await page.waitForSelector('.vc-unitdone', { timeout: 5000 });
const doneText = await page.evaluate(() => document.querySelector('.vc-unitdone').textContent);
ok('unit1-cleared', doneText.includes('Unit 1 通关') && doneText.includes('已通关 1 / 253 关'), { doneText: doneText.slice(0, 80) });
ok('cleared-chip', await page.evaluate(() => [...document.querySelectorAll('.vc-ordertools .vc-chip')].some(c => c.textContent.includes('已通关 1 关'))));
const st = await vocabState(page);
ok('daily-20-heat', st.daily.learned === 20 && st.heat[today] === 20 && st.streak.count === 1, { learned: st.daily.learned, heat: st.heat[today] });
await page.screenshot({ path: OUT + '/r5-unit-done.png' });
await clickByText(page, '.vc-unitdone .vc-btn', '下一关');
ok('unit2-entered', await page.evaluate(() => document.querySelector('.vc-unitlabel')?.textContent) === 'Unit 2 / 253');

/* 4. 热力图：今日高亮 + 刷新持久 */
const heat = await page.evaluate(() => {
  const cells = [...document.querySelectorAll('.vc-heatcell')];
  const last = cells[cells.length - 1];
  return { n: cells.length, lastTitle: last.title, lastCls: last.className };
});
ok('heatmap-today', heat.n === 28 && heat.lastTitle.includes(today) && heat.lastTitle.includes('20') && heat.lastCls.includes('l4'), heat);
await page.reload({ waitUntil: 'networkidle0' });
await enterVocab(page);
await setBook(page, 'kaoyan');
ok('unit-persist-reload', await page.evaluate(() => document.querySelector('.vc-unitlabel')?.textContent) === 'Unit 2 / 253');
ok('heat-persist-reload', await page.evaluate(() => [...document.querySelectorAll('.vc-heatcell')].pop().title.includes('20')));
await page.screenshot({ path: OUT + '/r5-heatmap.png' });

/* 5. 语境原句生词本：考研英语阅读 Text 1 划选 mitigation */
await enterQuiz(page);
await switchBank(page, '考研英语（一）');
ok('select-mitigation', await selectInPassage(page, 'mitigation'));
await sleep(500);
const pop1 = await page.evaluate(() => {
  const p = document.querySelector('.word-lookup-pop');
  return {
    shown: p && p.style.display !== 'none',
    word: p?.querySelector('.wl-word')?.textContent,
    ctx: p?.querySelector('.wl-ctx-text')?.textContent || '',
    ctxLabel: p?.querySelector('.wl-ctx-label')?.textContent || '',
    hasAdd: !!p?.querySelector('.wl-add')
  };
});
ok('lookup-ctx-preview', pop1.shown && pop1.word === 'mitigation' && pop1.ctx.includes('mitigation') && pop1.hasAdd, pop1);
await page.screenshot({ path: OUT + '/r5-lookup-ctx.png' });
await page.evaluate(() => document.querySelector('.word-lookup-pop .wl-add').click());
await sleep(250);
const nb = (await vocabState(page)).notebook || [];
const mit = nb.find(e => e.word.toLowerCase() === 'mitigation');
ok('notebook-ctx-saved', !!mit && (mit.contextSentence || '').includes('mitigation measures') && (mit.contextSentence || '').length <= 240 && (mit.contextSource || '').includes('循证刷题'), { sentence: mit?.contextSentence, source: mit?.contextSource });
await page.keyboard.press('Escape');

/* 6. 命中词显示三书标签 */
ok('select-debate', await selectInPassage(page, 'debate'));
await sleep(500);
const pop2 = await page.evaluate(() => {
  const p = document.querySelector('.word-lookup-pop');
  return { word: p?.querySelector('.wl-word')?.textContent, books: [...(p?.querySelectorAll('.wl-book') || [])].map(b => b.textContent) };
});
ok('lookup-book-tags', pop2.word === 'debate' && pop2.books.includes('CET-4') && pop2.books.includes('考研'), pop2);
await page.keyboard.press('Escape');

/* 7. 生词本复习：词卡 + 词表均展示高亮原句 */
await enterVocab(page);
await setBook(page, 'notebook');
ok('notebook-card-word', (await cardWord(page)) === 'mitigation');
await page.keyboard.press('Space');
await sleep(200);
const ctxCard = await page.evaluate(() => {
  const c = document.querySelector('.vc-flashcard .vc-ctxcard');
  return {
    exists: !!c,
    label: c?.querySelector('.vc-ctxlabel')?.textContent || '',
    marks: [...(c?.querySelectorAll('mark.vc-ctxhl') || [])].map(m => m.textContent),
    text: c?.querySelector('.vc-ctxtext')?.textContent || ''
  };
});
ok('card-ctx-highlight', ctxCard.exists && ctxCard.label.includes('初遇原句') && ctxCard.label.includes('循证刷题') && ctxCard.marks.includes('mitigation') && ctxCard.text.includes('mitigation measures'), ctxCard);
await page.screenshot({ path: OUT + '/r5-notebook-card.png' });
await clickByText(page, '.vc-modebar .vc-mode', '词表浏览');
const rowCtx = await page.evaluate(() => {
  const c = document.querySelector('.vc-wordlist .vc-ctxcard.compact');
  return { exists: !!c, marks: [...(c?.querySelectorAll('mark.vc-ctxhl') || [])].map(m => m.textContent) };
});
ok('browse-ctx-highlight', rowCtx.exists && rowCtx.marks.includes('mitigation'), rowCtx);

/* 8. 考研 4 套新范文：挖空背诵 + 字数体检 */
await clickByText(page, '.vc-tab', '作文背诵');
const essayOpts = await page.evaluate(() => [...document.querySelectorAll('.vocab-root select.wide option')].map(o => o.value));
ok('essays-10', essayOpts.length === 10 && ['ky-suggest', 'ky-notice', 'ky-pictures', 'ky-bar'].every(id => essayOpts.includes(id)), essayOpts);
for (const [id, level] of [['ky-suggest', '考研小作文'], ['ky-notice', '考研小作文'], ['ky-pictures', '考研大作文'], ['ky-bar', '考研大作文']]) {
  await page.evaluate(v => {
    const s = document.querySelector('.vocab-root select.wide');
    s.value = v;
    s.dispatchEvent(new Event('change', { bubbles: true }));
  }, id);
  await sleep(250);
  const badge = await page.evaluate(() => document.querySelector('.vc-essaymeta .vc-badge.level')?.textContent);
  ok(`essay-${id}-level`, badge === level, { badge });
  await clickByText(page, '.vc-essaytools .vc-btn', '一键挖空背诵');
  const blanks = await page.evaluate(() => document.querySelectorAll('.vc-hl.blank').length);
  ok(`essay-${id}-cloze`, blanks >= 8, { blanks });
  const reveal = await page.evaluate(() => {
    const b = document.querySelector('.vc-hl.blank');
    b.click();
    return { revealed: b.classList.contains('revealed'), full: b.dataset.full, shown: b.textContent };
  });
  ok(`essay-${id}-reveal`, reveal.revealed && reveal.shown === reveal.full, reveal);
  await clickByText(page, '.vc-essaytools .vc-btn', '退出挖空模式');
}
await page.evaluate(() => {
  const s = document.querySelector('.vocab-root select.wide');
  s.value = 'ky-bar';
  s.dispatchEvent(new Event('change', { bubbles: true }));
});
await sleep(250);
await page.type('.vc-textarea', 'In recent years, many graduates choose to pursue postgraduate study. Several factors can account for this phenomenon. First and foremost, the job market is increasingly fierce. In addition, further education enhances competitiveness. Therefore, we should make rational choices.');
await sleep(250);
const countLabel = await page.evaluate(() => document.querySelector('.vc-countlabel')?.textContent || '');
ok('ky-bar-wordcount', countLabel.includes('160–200') && countLabel.includes('未达标'), { countLabel });
ok('ky-bar-hits', await page.evaluate(() => document.querySelectorAll('.vc-chip.hit').length) >= 3);

/* 9. 未配置模型：AI 批改友好降级（挖空/字数不受影响） */
await clickByText(page, '.vc-essaytools .vc-btn', 'AI 批改');
await page.waitForSelector('.vc-aitip', { timeout: 8000 });
ok('ai-degrade-friendly', await page.evaluate(() => document.querySelector('.vc-aitip').textContent.includes('未配置模型')));
R.http4xx = R.http4xx.filter(x => !x.startsWith('503 ')); // 预期内的未配置模型 503

/* 10. 逐句红绿 Diff 精批渲染 + 存入复习卡（mock 模型返回，验证前端链路） */
await page.evaluate(() => {
  const orig = window.fetch;
  window.__origFetch = orig;
  window.fetch = (url, opts) => {
    if (String(url).includes('/api/writing/evaluate')) {
      return Promise.resolve(new Response(JSON.stringify({
        score: 72, level: '中等', word_count: 45,
        task_achievement: '内容切题，论点展开尚可。', coherence: '结构清晰，衔接词使用到位。', vocab: '词汇偏基础。', grammar: '存在搭配问题。',
        strengths: ['使用了多个衔接词'], errors: ['句式较为单一'],
        sentence_edits: [
          { original: 'the job market is increasingly fierce.', issue: '搭配不当：fierce 一般修饰 competition，不直接修饰 market。', improved: 'the job market is becoming increasingly competitive.' },
          { original: 'many graduates choose to pursue postgraduate study.', issue: '表达可升级为更地道的书面语。', improved: 'a growing number of graduates opt to pursue postgraduate studies.' },
          { original: 'we should make rational choices.', issue: '结尾平淡，可补充依据增强说服力。', improved: 'it is advisable for us to make rational choices tailored to our own strengths.' }
        ],
        feedback: '多用从句与分词结构\n注意名词搭配'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return orig(url, opts);
  };
});
await clickByText(page, '.vc-essaytools .vc-btn', 'AI 批改');
await page.waitForSelector('.vc-diffcard', { timeout: 8000 });
const diff = await page.evaluate(() => {
  const cards = [...document.querySelectorAll('.vc-diffcard')];
  return {
    n: cards.length,
    score: document.querySelector('.vc-aiscore')?.textContent,
    bad: cards[0]?.querySelector('.vc-diff-bad .vc-diff-text')?.textContent,
    good: cards[0]?.querySelector('.vc-diff-good .vc-diff-text')?.textContent,
    issue: cards[0]?.querySelector('.vc-diff-issue')?.textContent,
    badColor: getComputedStyle(cards[0].querySelector('.vc-diff-bad')).color,
    goodColor: getComputedStyle(cards[0].querySelector('.vc-diff-good')).color,
    saveBtns: cards.filter(c => [...c.querySelectorAll('button')].some(b => b.textContent.includes('存入复习卡'))).length
  };
});
ok('diff-3-cards', diff.n === 3 && diff.score.includes('72') && diff.saveBtns === 3, diff);
ok('diff-red-green', diff.bad.includes('fierce') && diff.good.includes('competitive') && diff.badColor !== diff.goodColor && !!diff.issue, { badColor: diff.badColor, goodColor: diff.goodColor });
await page.evaluate(() => document.querySelector('.vc-diffcard').scrollIntoView({ block: 'center' }));
await sleep(200);
await page.screenshot({ path: OUT + '/r5-diff.png' });
await page.evaluate(() => document.querySelector('.vc-diffcard .vc-btn').click());
await sleep(300);
ok('diff-save-review', await page.evaluate(() => document.getElementById('topCardCount').textContent) === '1');
const rc = await page.evaluate(() => JSON.parse(localStorage.getItem('reviewCards') || '[]'));
ok('diff-card-content', rc.length === 1 && rc[0].title === '逐句精批' && rc[0].back.includes('competitive'), { title: rc[0]?.title });
await page.evaluate(() => { window.fetch = window.__origFetch; });

/* ================= 移动端 390×844 ================= */
const mp = await newPage({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
await mp.goto(BASE, { waitUntil: 'networkidle0' });
await mp.evaluate(() => localStorage.clear());
await mp.reload({ waitUntil: 'networkidle0' });
await enterVocab(mp);
await setBook(mp, 'kaoyan');
const mob = await mp.evaluate(() => ({
  overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
  heat: document.querySelectorAll('.vc-heatcell').length,
  tools: !!document.querySelector('.vc-ordertools'),
  wordRight: document.querySelector('.vc-word')?.getBoundingClientRect().right || 0,
  vw: window.innerWidth
}));
ok('mobile-no-overflow', mob.overflow && mob.wordRight <= mob.vw, mob);
ok('mobile-heat-tools', mob.heat === 28 && mob.tools, mob);
await mp.screenshot({ path: OUT + '/r5-mobile.png' });

/* ================= 汇总 ================= */
await browser.close();
const result = { pass: R.pass.length, fail: R.fail.length, errors: R.errors, http4xx: R.http4xx, failDetails: R.fail };
console.log(`PASS ${R.pass.length}  FAIL ${R.fail.length}  ERRORS ${R.errors.length}  HTTP4xx ${R.http4xx.length}`);
if (R.fail.length) console.log('FAILURES:\n' + R.fail.join('\n'));
if (R.errors.length) console.log('ERRORS:\n' + R.errors.join('\n'));
if (R.http4xx.length) console.log('HTTP4xx:\n' + R.http4xx.join('\n'));
const fs = await import('node:fs');
fs.writeFileSync(OUT + '/result5.json', JSON.stringify(result, null, 2));
process.exit(R.fail.length || R.errors.length || R.http4xx.length ? 1 : 0);