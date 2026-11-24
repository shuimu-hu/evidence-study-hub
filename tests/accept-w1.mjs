// Wave 1 · 分支 7 验收：统一复习中心（SM-2）+ Ctrl+K 命令面板 + 学情画像 + Obsidian/Anki 导出
// 运行：先启动 PORT=8790 node server.mjs，再 node tests/accept-w1.mjs
import puppeteer from 'puppeteer-core';
import { mkdir, writeFile } from 'node:fs/promises';

const BASE = 'http://127.0.0.1:8790/';
const ART = new URL('./artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [], bad = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
page.on('dialog', d => d.accept());
const shot = name => page.screenshot({ path: new URL(name, ART).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
const nav = async (view, ms = 700) => { await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view); await sleep(ms); };
const R = {};

await page.goto(BASE, { waitUntil: 'networkidle0' });

// ---- 0. 示例课表（供课程筛选 / 归属 / 面板课程检索） ----
await nav('schedule', 500);
if (await page.evaluate(() => !document.getElementById('ttEmpty').hidden)) {
  await page.evaluate(() => document.getElementById('ttSampleBtn').click());
  await sleep(400);
}
R.courseName = await page.evaluate(() => JSON.parse(localStorage.getItem('schedule')).courses[0]?.name || '');

// ---- 1. 刷题：真实作答（主观题展开答案 → 存复习卡 → 标不会入错题本） ----
await nav('practice', 1200);
await page.waitForSelector('.qz-card', { timeout: 20000 });
await page.evaluate(() => [...document.querySelectorAll('.qz-btn')].find(b => b.textContent.includes('点开答案'))?.click());
await sleep(400);
await page.evaluate(() => [...document.querySelectorAll('.qz-actions .qz-btn')].find(b => b.textContent.includes('存入复习卡'))?.click());
await sleep(400);
R.quizCardSaved = await page.evaluate(() => document.getElementById('topCardCount').textContent);
await page.evaluate(() => [...document.querySelectorAll('.qz-selfmark .qz-btn')].find(b => b.textContent.includes('不会'))?.click());
await sleep(700);
R.realMistake = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('evidenceQuiz.v1')).records).some(r => r.status === 'unsure' || r.status === 'wrong'));
await shot('w1-quiz-save.png');

// ---- 2. 词卡：翻卡 → 存复习卡 → SM-2 评定（产生真实背词记录） ----
await nav('vocab', 500);
await page.waitForSelector('.vc-flashcard', { timeout: 25000 });
await page.evaluate(() => document.querySelector('.vc-reveal').click());
await sleep(250);
R.vocabWord = await page.evaluate(() => document.querySelector('.vc-word').textContent);
await page.evaluate(() => [...document.querySelectorAll('.vc-extra .vc-btn')].find(b => b.textContent.includes('存复习卡')).click());
await sleep(350);
await page.evaluate(() => document.querySelector('.vc-grade.g3').click());
await sleep(350);
R.vocabCardSaved = await page.evaluate(() => document.getElementById('topCardCount').textContent);
R.vocabSrs = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('vocabModule.v1')).srs || {}).length);

// ---- 3. 注入核查卡 fixture + 为真实错题补错因标签（画像聚合用真实 localStorage 数据） ----
await page.evaluate(async () => {
  const res = await fetch('/modules/quiz/assets/questions.json');
  const raw = await res.json();
  const items = Array.isArray(raw) ? raw : (raw.questions || raw.items || []);
  const quiz = JSON.parse(localStorage.getItem('evidenceQuiz.v1'));
  const causes = ['概念混淆', '思路卡壳', '计算失误', '审题漏条件', '词汇障碍'];
  let n = 0;
  items.forEach((it, i) => {
    const uid = `cmc-math#${it.id ?? i + 1}`;
    const r = quiz.records[uid];
    if (r && (r.status === 'unsure' || r.status === 'wrong')) { r.causeTags = [causes[n % 5]]; n++; return; }
    if (r || n >= 8) return;
    quiz.records[uid] = { status: 'wrong', inBook: true, streak: 0, causeTags: [causes[n % 5]], updatedAt: Date.now() };
    n++;
  });
  localStorage.setItem('evidenceQuiz.v1', JSON.stringify(quiz));
  const cards = JSON.parse(localStorage.getItem('reviewCards') || '[]');
  cards.unshift({
    id: 'card-w1-verify', createdAt: new Date().toISOString(), courseId: null, module: 'verify',
    front: 'W1VERIFY 核查结论：引用不足以支撑论断',
    claim: '某方法使 BLEU 提升 3 个点',
    issues: [{ claim: 'BLEU 提升 3 个点', label: '证据不足', reason: '原文仅报告单数据集结果。', citations: [{ label: '原文 §4.2', quote: 'We observe a +3 BLEU gain on WMT14.' }] }],
    source: '依据核查', tags: ['核查'],
  });
  localStorage.setItem('reviewCards', JSON.stringify(cards));
});
await page.reload({ waitUntil: 'networkidle0' });
await sleep(500);

// ---- 4. 顶栏复习卡弹窗 → 进入全屏复习中心 ----
await page.evaluate(() => document.getElementById('cardsBtn').click());
await sleep(300);
R.dialogCards = await page.evaluate(() => document.querySelectorAll('#card-list .qa-card, #card-list details').length);
await page.evaluate(() => document.getElementById('cardsFullBtn').click());
await sleep(500);
R.reviewOpened = await page.evaluate(() => !document.getElementById('view-review').hidden);
await shot('w1-review-today.png');

// ---- 5. 今日翻卡：Space 翻面 + 1/2/3 评定（SM-2） ----
await page.evaluate(() => document.activeElement?.blur());
R.queueBefore = await page.evaluate(() => document.querySelector('.rv-today-progress')?.textContent || '');
await page.keyboard.press('Space');
await sleep(250);
R.spaceReveals = await page.evaluate(() => { const b = document.querySelector('.rv-back'); return !!b && !b.hidden && !!document.querySelector('.rv-graderow'); });
await page.keyboard.press('1');
await sleep(250);
await page.keyboard.press('Space'); await sleep(150); await page.keyboard.press('3'); await sleep(250);
await page.keyboard.press('Space'); await sleep(150); await page.keyboard.press('2'); await sleep(250);
R.sm2 = await page.evaluate(() => {
  const cards = JSON.parse(localStorage.getItem('reviewCards')).filter(c => c.srs);
  const g1 = cards.find(c => c.srs.lastQ === 1), g5 = cards.find(c => c.srs.lastQ === 5), g3 = cards.find(c => c.srs.lastQ === 3);
  return {
    graded: cards.length,
    forgot: g1 && { interval: g1.srs.interval, reps: g1.srs.reps, status: g1.srs.status },
    good: g5 && { interval: g5.srs.interval, reps: g5.srs.reps, ease: g5.srs.ease },
    fuzzy: g3 && { interval: g3.srs.interval, ease: g3.srs.ease },
    future: cards.every(c => c.srs.nextReviewAt > Date.now()),
  };
});
await shot('w1-review-graded.png');

// ---- 6. 刷新持久化 ----
await page.reload({ waitUntil: 'networkidle0' });
await sleep(400);
await nav('review', 600);
R.persistAfterReload = await page.evaluate(() => ({
  srsKept: JSON.parse(localStorage.getItem('reviewCards')).filter(c => c.srs).length,
  queueEmpty: !document.querySelector('#reviewSlot .rv-panel .rv-card'),
}));

// ---- 7. 卡片库：筛选 / 归属课程 / 手动新建 ----
await page.evaluate(() => [...document.querySelectorAll('.rv-tab')].find(b => b.textContent.includes('全部卡片库')).click());
await sleep(350);
R.libTotal = await page.evaluate(() => document.querySelectorAll('.rv-lib-card').length);
await page.evaluate(() => { const s = document.querySelector('.rv-lib-toolbar .rv-select'); s.value = 'quiz'; s.dispatchEvent(new Event('change')); });
await sleep(250);
R.libFilterQuiz = await page.evaluate(() => document.querySelectorAll('.rv-lib-card').length);
await page.evaluate(() => { const s = document.querySelector('.rv-lib-toolbar .rv-select'); s.value = ''; s.dispatchEvent(new Event('change')); });
await sleep(250);
await page.evaluate(w => { const i = document.querySelector('.rv-lib-toolbar input[type="search"]'); i.value = w; i.dispatchEvent(new Event('input')); }, R.vocabWord);
await sleep(450);
R.libSearchWord = await page.evaluate(() => document.querySelectorAll('.rv-lib-card').length);
await page.evaluate(() => { const i = document.querySelector('.rv-lib-toolbar input[type="search"]'); i.value = ''; i.dispatchEvent(new Event('input')); });
await sleep(450);
// 归属课程
await page.evaluate(() => {
  const d = document.querySelector('.rv-lib-card'); d.open = true;
  const sel = d.querySelector('.rv-course-edit select');
  sel.value = [...sel.options].find(o => o.value && o.value !== '__none__')?.value || '';
  sel.dispatchEvent(new Event('change'));
});
await sleep(300);
R.courseAssigned = await page.evaluate(() => JSON.parse(localStorage.getItem('reviewCards')).some(c => !!c.courseId));
// 手动新建
await page.evaluate(() => [...document.querySelectorAll('.rv-lib-actions .rv-btn')].find(b => b.textContent.includes('新建复习卡')).click());
await sleep(300);
await page.evaluate(() => {
  const d = document.querySelector('.rv-dialog');
  const [front, back] = d.querySelectorAll('textarea');
  front.value = 'SM2TEST 手动卡片'; back.value = '手动背面答案';
  d.querySelector('input.rv-input').value = 'w1,测试';
  [...d.querySelectorAll('button')].find(b => b.textContent.includes('保存卡片')).click();
});
await sleep(400);
R.manualCreated = await page.evaluate(() => ({
  count: document.querySelectorAll('.rv-lib-card').length,
  inStore: JSON.parse(localStorage.getItem('reviewCards')).some(c => c.module === 'manual' && c.front === 'SM2TEST 手动卡片'),
}));
await shot('w1-library.png');

// ---- 8. Obsidian .md / Anki .tsv 导出 ----
const captureExport = async text => page.evaluate(async label => {
  let captured = null;
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = b => { captured = b; return orig(b); };
  [...document.querySelectorAll('.rv-lib-actions .rv-btn')].find(b => b.textContent.includes(label)).click();
  URL.createObjectURL = orig;
  return captured ? await captured.text() : '';
}, text);
const md = await captureExport('Obsidian');
const tsv = await captureExport('Anki');
R.exportMd = {
  frontmatter: md.startsWith('---') && md.includes('app: evidence-study-hub'),
  grouped: md.includes('# 循证刷题') && md.includes('# 依据核查'),
  citation: md.includes('> 原文 §4.2') && md.includes('We observe a +3 BLEU gain'),
  latexOrFront: md.includes('### '),
  tags: /#[\w一-鿿-]+/.test(md),
  sm2Line: md.includes('SM-2：'),
};
R.exportTsv = {
  rows: tsv.trim().split('\n').length,
  tabFormat: tsv.trim().split('\n').every(l => l.split('\t').length === 3),
  newlineEscaped: tsv.includes('<br>'),
  hasTags: tsv.includes('循证刷题') || tsv.includes('手动新建'),
};
await writeFile(new URL('w1-export-obsidian.md', ART), md);
await writeFile(new URL('w1-export-anki.tsv', ART), tsv);

// ---- 9. 学情画像：真实聚合 + 错因 + 薄弱章节 + 7 天负载 ----
await page.evaluate(() => [...document.querySelectorAll('.rv-tab')].find(b => b.textContent.includes('学情画像')).click());
await sleep(900);
R.profile = await page.evaluate(() => ({
  stats: document.querySelectorAll('.rv-stat').length,
  done: [...document.querySelectorAll('.rv-stat')].find(t => t.textContent.includes('已做题'))?.querySelector('b')?.textContent,
  causeBars: document.querySelectorAll('.rv-bar-row').length,
  weakDrills: [...document.querySelectorAll('.rv-btn')].filter(b => b.textContent.includes('专项攻克')).length,
  loadCols: document.querySelectorAll('.rv-load-col').length,
  sprint: [...document.querySelectorAll('.rv-btn')].some(b => b.textContent.includes('今日冲刺')),
}));
await shot('w1-profile.png');
await page.evaluate(() => [...document.querySelectorAll('.rv-btn')].find(b => b.textContent.includes('专项攻克'))?.click());
await sleep(900);
R.weakJump = await page.evaluate(() => !document.getElementById('view-practice').hidden && !!document.querySelector('.qz-card'));

// ---- 10. Ctrl+K 命令面板 ----
const openPalette = async () => { await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control'); await sleep(250); };
const typeQuery = async (q, ms = 450) => { await page.evaluate(() => { document.querySelector('.cp-input').value = ''; }); await page.type('.cp-input', q); await sleep(ms); };
const paletteState = () => page.evaluate(() => ({
  open: !document.querySelector('.cp-overlay').hidden,
  kinds: [...document.querySelectorAll('.cp-item .cp-kind')].map(k => k.textContent),
  firstTitle: document.querySelector('.cp-item .cp-title')?.textContent || '',
  sel: [...document.querySelectorAll('.cp-item')].findIndex(i => i.classList.contains('sel')),
}));

await openPalette();
R.paletteOpens = (await paletteState()).open;
await typeQuery('BLEU', 500);
R.paletteBleu = await paletteState();
await shot('w1-palette-bleu.png');
await page.keyboard.press('Enter');
await sleep(700);
R.bleuJump = await page.evaluate(() => !document.getElementById('view-search').hidden && document.getElementById('input').value.includes('BLEU'));

await openPalette();
await typeQuery('极限', 450);
R.paletteJixian = (await paletteState()).kinds.includes('题目');
await page.keyboard.press('Escape');
await sleep(200);
R.escCloses = await page.evaluate(() => document.querySelector('.cp-overlay').hidden);

await openPalette();
await typeQuery('academic', 800);
R.paletteAcademic = await paletteState();
await page.keyboard.press('Enter');
await sleep(1500);
R.academicJump = await page.evaluate(() => !document.getElementById('view-vocab').hidden && document.querySelector('.vc-word')?.textContent === 'academic');
await shot('w1-vocab-jump.png');

await openPalette();
await typeQuery('SM2TEST', 400);
await page.keyboard.press('Enter');
await sleep(700);
R.cardJump = await page.evaluate(() => !document.getElementById('view-review').hidden && !!document.querySelector('.rv-lib-card.rv-locate'));

await openPalette();
await typeQuery(R.courseName, 400);
R.paletteCourse = (await paletteState()).kinds.includes('课程');
await page.keyboard.press('Escape'); await sleep(150);

// 快捷键屏蔽：面板打开时按 d 不得触发草稿纸；↑↓ 选择
await nav('practice', 800);
await openPalette();
await page.keyboard.press('d');
await sleep(250);
R.shortcutBlocked = await page.evaluate(() => ({
  typed: document.querySelector('.cp-input').value === 'd',
  padClosed: !document.querySelector('.qz-pad')?.classList.contains('open'),
}));
await page.evaluate(() => { const i = document.querySelector('.cp-input'); i.value = ''; i.dispatchEvent(new Event('input')); });
await sleep(250);
await page.keyboard.press('ArrowDown');
R.arrowDown = (await paletteState()).sel === 1;
await page.keyboard.press('ArrowUp');
R.arrowUp = (await paletteState()).sel === 0;
await page.keyboard.press('Escape'); await sleep(150);
// 关闭后 d 应恢复草稿纸
await page.evaluate(() => document.activeElement?.blur());
await page.keyboard.press('d'); await sleep(350);
R.padWorksAfterClose = await page.evaluate(() => document.querySelector('.qz-pad')?.classList.contains('open'));
await page.keyboard.press('d'); await sleep(250);

// ---- 11. 删除手动卡片 + 顶栏触发胶囊 ----
await nav('review', 500);
await page.evaluate(() => [...document.querySelectorAll('.rv-tab')].find(b => b.textContent.includes('全部卡片库')).click());
await sleep(350);
await page.evaluate(() => {
  const d = [...document.querySelectorAll('.rv-lib-card')].find(x => x.textContent.includes('SM2TEST'));
  d.open = true;
  [...d.querySelectorAll('button')].find(b => b.textContent === '删除').click();
});
await sleep(350);
R.manualDeleted = await page.evaluate(() => !JSON.parse(localStorage.getItem('reviewCards')).some(c => c.front === 'SM2TEST 手动卡片'));
await page.evaluate(() => document.getElementById('paletteBtn').click());
await sleep(250);
R.triggerPill = await page.evaluate(() => !document.querySelector('.cp-overlay').hidden);
await page.keyboard.press('Escape'); await sleep(150);

// ---- 12. 桌面溢出 + 浅色主题 ----
R.desktopNoOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
await page.evaluate(() => document.getElementById('themeBtn').click());
await sleep(350);
R.lightTheme = await page.evaluate(() => document.body.classList.contains('light'));
await shot('w1-light-review.png');
await page.evaluate(() => document.getElementById('themeBtn').click());
await sleep(250);

// ---- 13. 移动端 390×844 ----
await page.setViewport({ width: 390, height: 844 });
await page.goto(BASE, { waitUntil: 'networkidle0' });
await sleep(500);
await nav('review', 700);
const mOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
R.mobileToday = await mOverflow();
await shot('w1-mobile-review.png');
await page.evaluate(() => [...document.querySelectorAll('.rv-tab')].find(b => b.textContent.includes('全部卡片库')).click());
await sleep(400);
R.mobileLibrary = await mOverflow();
await page.evaluate(() => [...document.querySelectorAll('.rv-tab')].find(b => b.textContent.includes('学情画像')).click());
await sleep(800);
R.mobileProfile = await mOverflow();
await openPalette();
await typeQuery('academic', 700);
R.mobilePalette = await mOverflow();
await shot('w1-mobile-palette.png');
await page.keyboard.press('Enter');
await sleep(1500);
R.mobileAcademicJump = await page.evaluate(() => !document.getElementById('view-vocab').hidden && document.querySelector('.vc-word')?.textContent === 'academic');
R.mobileVocab = await mOverflow();

R.errors = [...new Set(errors)];
R.bad = bad;
await writeFile(new URL('w1-results.json', ART), JSON.stringify(R, null, 2));
console.log(JSON.stringify(R, null, 2));
await browser.close();
if (R.errors.length || R.bad.length) process.exitCode = 1;