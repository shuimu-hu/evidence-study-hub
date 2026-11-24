// Wave 5 · 精听挖空、长难句精读、生词本阅读回跳与四六级套卷验收
// 运行：先启动 PORT=8790 node server.mjs，再 node tests/accept-w5.mjs
import puppeteer from 'puppeteer-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const BASE = 'http://127.0.0.1:8790/';
const ART = new URL('./artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, condition, extra) => (condition ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [], bad = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url); });
page.on('dialog', d => d.accept());
const shot = name => page.screenshot({ path: fileURLToPath(new URL(name, ART)) });
const nav = async (view, ms = 600) => {
  await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view);
  await sleep(ms);
};
const clickText = async (selector, text) => page.evaluate((s, t) => {
  const node = [...document.querySelectorAll(s)].find(n => n.textContent.includes(t));
  if (!node) return false;
  node.click();
  return true;
}, selector, text);
const visible = selector => page.evaluate(s => {
  const n = document.querySelector(s);
  return !!n && !n.hidden && n.offsetParent !== null;
}, selector);
const text = selector => page.evaluate(s => document.querySelector(s)?.textContent || '', selector);
const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
async function waitFor(fn, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return true;
    await sleep(200);
  }
  return false;
}

await page.evaluateOnNewDocument(() => {
  const originalCreate = URL.createObjectURL.bind(URL);
  window.__exports = [];
  window.__speech = { calls: [], current: null, paused: false, cancelled: 0 };
  URL.createObjectURL = blob => { window.__exports.push(blob); return originalCreate(blob); };
  class MockUtterance {
    constructor(value) { this.text = value; }
  }
  window.SpeechSynthesisUtterance = MockUtterance;
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      getVoices: () => [
        { lang: 'en-US', name: 'Mock US' },
        { lang: 'en-GB', name: 'Mock UK' },
      ],
      speak: utterance => { window.__speech.calls.push({ text: utterance.text, lang: utterance.lang, rate: utterance.rate }); window.__speech.current = utterance; },
      pause: () => { window.__speech.paused = true; },
      resume: () => { window.__speech.paused = false; },
      cancel: () => { window.__speech.cancelled += 1; window.__speech.current = null; window.__speech.paused = false; },
    },
  });
});
await page.goto(BASE, { waitUntil: 'networkidle0' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle0' });

/* A. 长难句语法拆解与翻译训练 */
await nav('vocab', 1200);
const tabLabels = await page.evaluate(() => [...document.querySelectorAll('#vocabSlot .vc-tab')].map(n => n.textContent));
ok('vocab-four-tabs', tabLabels.length === 4 && tabLabels[3].includes('精听与长难句'), tabLabels);
await clickText('#vocabSlot .vc-tab', '精听与长难句');
await page.waitForSelector('#vocabSlot .vc-dl-modes', { timeout: 15000 });
ok('deep-eight-sentences', await page.evaluate(() => document.querySelector('.vc-dl-picker').options.length === 8));
ok('deep-highlight-on', await page.evaluate(() => document.querySelectorAll('.vc-dl-backbone').length > 0 && document.querySelectorAll('.vc-dl-modifier').length > 0));
await clickText('#vocabSlot .vc-dl-tools button', '语法主干高亮：开');
ok('deep-highlight-off', await page.evaluate(() => document.querySelectorAll('.vc-dl-modifier').length === 0 && document.querySelector('.vc-dl-sentence').textContent.includes('which was rebuilt')));
await clickText('#vocabSlot .vc-dl-tools button', '语法主干高亮：关');
await page.select('.vc-dl-picker', '7');
ok('deep-last-virtual-mood', (await text('.vc-dl-meta')).includes('考研') && (await text('.vc-dl-sentence')).includes('Were the results confirmed'));
await page.select('.vc-dl-picker', '0');
await page.type('.vc-dl-translation', '这座去年重建的图书馆已成为受欢迎的交流场所。');
await clickText('.vc-dl-tools button', '核对译文');
ok('deep-translation-reference', (await text('.vc-dl-translation-result')).includes('参考地道译文') && (await text('.vc-dl-translation-result')).includes('核心语义点命中 3 / 3'));
ok('deep-ai-disabled-without-key', await page.evaluate(() => [...document.querySelectorAll('.vc-dl-tools button')].find(b => b.textContent === 'AI 翻译精评')?.disabled));
const cardsBefore = Number(await text('#topCardCount'));
await clickText('.vc-dl-tools button', '存复习卡');
await sleep(250);
ok('deep-save-review-card', Number(await text('#topCardCount')) === cardsBefore + 1);
await clickText('.vc-dl-tools button', '去辅助学习深讲此句');
ok('deep-tutor-context', await waitFor(async () => !(await page.evaluate(() => document.getElementById('view-learn').hidden)) && (await text('#learnSlot')).includes('长难句精读')));
await nav('vocab', 500);
await clickText('#vocabSlot .vc-tab', '精听与长难句');
await page.waitForSelector('.vc-dl-modes');
await shot('w5-deep-desktop.png');

/* B. 精听播放器与挖空判分 */
await clickText('.vc-dl-mode', '精听挖空');
ok('listening-six-passages', await page.evaluate(() => document.querySelector('.vc-dl-picker').options.length === 6));
await page.select('.vc-dl-picker', '2');
ok('listening-passage-switch', (await text('.vc-dl-player h3')).includes('睡眠与记忆巩固'));
await page.select('.vc-dl-playercontrols select[aria-label="语速"]', '0.85');
await page.select('.vc-dl-playercontrols select[aria-label="口音"]', 'en-GB');
await clickText('.vc-dl-playercontrols button', '播放');
const speech = await page.evaluate(() => window.__speech.calls.at(-1));
ok('listening-speech-rate-accent', speech?.rate === 0.85 && speech?.lang === 'en-GB' && speech.text.includes('adequate sleep'), speech);
await page.evaluate(() => { document.querySelector('.vc-dl-playercontrols .vc-check input').checked = true; document.querySelector('.vc-dl-playercontrols .vc-check input').dispatchEvent(new Event('change', { bubbles: true })); });
const beforeLoop = await page.evaluate(() => ({ calls: window.__speech.calls.length, text: window.__speech.current?.text, hasEnd: typeof window.__speech.current?.onend === 'function', loop: document.querySelector('.vc-dl-playercontrols .vc-check input').checked }));
await page.evaluate(() => window.__speech.current?.onend?.());
await sleep(100);
const afterLoop = await page.evaluate(() => ({ calls: window.__speech.calls.length, current: window.__speech.current?.text }));
ok('listening-single-loop', afterLoop.calls === beforeLoop.calls + 1 && afterLoop.current.includes('adequate sleep'), { beforeLoop, afterLoop });
await page.evaluate(() => { document.querySelector('.vc-dl-playercontrols .vc-check input').checked = false; document.querySelector('.vc-dl-playercontrols .vc-check input').dispatchEvent(new Event('change', { bubbles: true })); });
await page.evaluate(() => window.__speech.current?.onend?.());
ok('listening-next-line', (await text('.vc-dl-count')).includes('第 2 / 2 句'));
await clickText('.vc-dl-playercontrols button', '播放');
await clickText('.vc-dl-playercontrols button', '暂停');
ok('listening-pause', await page.evaluate(() => window.__speech.paused) && (await text('.vc-dl-playerstatus')).includes('已暂停'));
await page.evaluate(() => [...document.querySelectorAll('.vc-dl-playercontrols button')].find(b => b.textContent.trim() === '▶ 继续')?.click());
ok('listening-resume', await page.evaluate(() => !window.__speech.paused));
await page.select('.vc-dl-picker', '0');
await page.evaluate(() => [...document.querySelectorAll('.vc-dl-blank')].forEach((n, i) => { n.value = ['regular', 'wrong', 'details'][i]; n.dispatchEvent(new Event('input', { bubbles: true })); }));
await clickText('.vc-dl-tools button', '检查拼写');
ok('dictation-red-green', await page.evaluate(() => document.querySelectorAll('.vc-dl-blank.correct').length === 2 && document.querySelectorAll('.vc-dl-blank.wrong').length === 1));
ok('dictation-accuracy', (await text('.vc-dl-accuracy')).includes('正确率 67%'));
await clickText('.vc-dl-tools button', '将错词加入生词本');
ok('dictation-add-wrong-word', await waitFor(async () => page.evaluate(() => (JSON.parse(localStorage.getItem('vocabModule.v1'))?.notebook || []).some(e => e.word === 'schedule')), 20000));
await clickText('.vc-dl-tools button', '显示原文');
ok('dictation-show-original', await page.evaluate(() => !document.querySelector('.vc-dl-original').hidden));
await clickText('.vc-dl-tools button', '隐藏原文');
ok('dictation-hide-original', await page.evaluate(() => document.querySelector('.vc-dl-original').hidden));
await shot('w5-listening-dictation.png');

/* C. 第 6 套四六级套卷、阅读分栏、定位与滚动 */
await nav('practice', 1400);
const banks = await page.evaluate(() => [...document.querySelectorAll('.qz-bank-tab')].map(n => ({ name: n.querySelector('span')?.textContent || '', count: n.querySelector('.n')?.textContent, right: n.getBoundingClientRect().right })));
ok('quiz-six-banks-visible', banks.length === 6 && banks.some(b => b.name.includes('四六级英语精选套卷') && Number(b.count) >= 15) && banks.every(b => b.right <= 1440), banks);
await clickText('.qz-bank-tab', '四六级英语精选套卷');
await sleep(400);
ok('cet-fifteen-loaded', /\/\s*(15|60)\b/.test(await text('.qz-pos')));
ok('cet-passage-one-split', await visible('.qz-split') && (await text('.qz-passage-title')).includes('CET-4 Passage 1'));
await page.click('.qz-question-col .qz-opt');
ok('cet-objective-verdict', (await text('.qz-verdict')).includes('回答正确'));
await clickText('.qz-locate-btn', '定位到原文');
await page.waitForSelector('.qz-locate', { timeout: 3000 });
ok('cet-locate-highlight', await visible('.qz-locate') && (await text('.qz-locate')).includes('confidence'));
await page.evaluate(() => { document.querySelector('.qz-passage-body').scrollTop = 150; });
const scrollBefore = await page.evaluate(() => document.querySelector('.qz-passage-body').scrollTop);
const uidQ1 = await page.evaluate(() => document.querySelector('.qz-card[data-quiz-uid]').dataset.quizUid);
await page.click('.qz-dock button[aria-label="下一题"]');
await sleep(200);
ok('cet-question-switch-keeps-scroll', await page.evaluate(before => Math.abs(document.querySelector('.qz-passage-body').scrollTop - before) <= 2 && document.querySelector('.qz-passage-card').dataset.quizUid === document.querySelector('.qz-question-col .qz-card').dataset.quizUid, scrollBefore));
await page.evaluate(() => { const n = document.querySelector('.qz-jump'); n.value = '6'; n.dispatchEvent(new Event('change', { bubbles: true })); });
await sleep(200);
ok('cet-passage-two-split', await visible('.qz-split') && (await text('.qz-passage-title')).includes('CET-6 Passage 2'));
await page.evaluate(() => { const n = document.querySelector('.qz-jump'); n.value = '1'; n.dispatchEvent(new Event('change', { bubbles: true })); });
await sleep(250);
ok('cet-return-passage-one', (await text('.qz-passage-title')).includes('CET-4 Passage 1'));
await shot('w5-quiz-desktop.png');

/* D. 阅读原文划词收藏 → 备份 → 生词本 → 精准回跳 */
await page.evaluate(() => {
  const p = document.querySelector('.qz-passage-body .qz-para .qz-ptext');
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const at = node.textContent.toLowerCase().indexOf('basement');
    if (at >= 0) {
      const range = document.createRange();
      range.setStart(node, at); range.setEnd(node, at + 'basement'.length);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      break;
    }
  }
});
await page.waitForFunction(() => document.querySelector('.word-lookup-pop .wl-add') && getComputedStyle(document.querySelector('.word-lookup-pop')).display !== 'none', { timeout: 10000 });
await page.click('.word-lookup-pop .wl-add');
await sleep(300);
const captured = await page.evaluate(() => (JSON.parse(localStorage.getItem('vocabModule.v1'))?.notebook || []).find(e => e.word.toLowerCase() === 'basement'));
ok('quiz-selection-saves-context-uid', !!captured?.contextSentence?.includes('basement') && !!captured?.sourceUid && captured.sourceUid === uidQ1, captured);
await page.click('#llmBtn');
await page.click('#backupExport');
await sleep(250);
const backup = await page.evaluate(async () => JSON.parse(await window.__exports.at(-1).text()));
ok('backup-contains-source-uid', backup?.data?.['vocabModule.v1']?.notebook?.some(e => e.word === 'basement' && e.sourceUid === uidQ1));
await page.click('#llmCancel');
await nav('vocab', 500);
await clickText('#vocabSlot .vc-tab', '词卡记忆');
await page.select('#vocabSlot .vc-dash select', 'notebook');
await sleep(300);
await clickText('#vocabSlot .vc-mode', '词表浏览');
await page.type('#vocabSlot .vc-browsetool input[type="search"]', 'basement');
await sleep(300);
ok('notebook-browse-ready', await visible('#vocabSlot .vc-browsetool'));
const notebookDiagnostics = await page.evaluate(() => ({ book: document.querySelector('#vocabSlot .vc-dash select')?.value, rows: document.querySelectorAll('#vocabSlot .vc-wordrow').length, search: document.querySelector('#vocabSlot .vc-browsetool input')?.value, cardText: document.querySelector('#vocabSlot .vc-cardarea')?.textContent.slice(-500) }));
ok('notebook-context-card', (await text('.vc-wordrow .vc-ctxcard')).includes('初遇原句') && (await text('.vc-wordrow .vc-ctxcard')).includes('basement'), notebookDiagnostics);
ok('notebook-jump-button', await visible('.vc-jumpquiz'));
await page.evaluate(() => document.querySelector('.vc-jumpquiz')?.click());
await waitFor(async () => !(await page.evaluate(() => document.getElementById('view-practice').hidden)) && (await text('.qz-passage-title')).includes('CET-4 Passage 1'));
await sleep(200);
const jumpedUid = await page.evaluate(() => document.querySelector('.qz-question-col .qz-card')?.dataset.quizUid);
ok('notebook-jump-precise', jumpedUid === captured.sourceUid, { saved: captured.sourceUid, jumped: jumpedUid });

/* E. 移动端、主题与运行质量 */
await nav('vocab', 500);
await clickText('#vocabSlot .vc-tab', '精听与长难句');
await page.setViewport({ width: 390, height: 844 });
await sleep(400);
ok('mobile-deep-no-overflow', await noOverflow());
await shot('w5-mobile-deep.png');
await nav('practice', 500);
ok('mobile-quiz-no-overflow', await noOverflow());
await shot('w5-mobile-quiz.png');
await page.setViewport({ width: 1440, height: 900 });
await sleep(300);
await page.click('#themeBtn');
await sleep(300);
ok('light-theme-no-overflow', await noOverflow() && await page.evaluate(() => document.body.classList.contains('light')));
await shot('w5-light.png');
await page.click('#themeBtn');
ok('zero-console-errors', errors.length === 0, [...new Set(errors)].slice(0, 8));
ok('zero-http-4xx-5xx', bad.length === 0, bad.slice(0, 8));

await browser.close();
await writeFile(new URL('w5-results.json', ART), JSON.stringify(R, null, 2));
console.log(`PASS ${R.pass.length}`);
R.pass.forEach(n => console.log('  ✓ ' + n));
if (R.fail.length) {
  console.log(`FAIL ${R.fail.length}`);
  R.fail.forEach(n => console.log('  ✗ ' + n));
  process.exit(1);
}
console.log('W5 ALL PASS');
