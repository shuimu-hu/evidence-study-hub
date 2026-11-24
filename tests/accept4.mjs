// accept4.mjs — 第 2 轮升级验收：限时模考 + 交卷诊断成绩单 + 学情面板 + 草稿纸坐标系 / 同屏对照 / 带草稿去辅助学习
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8790/';
const OUT = new URL('./artifacts/', import.meta.url).pathname.replace(/^\//, '');
const R = { pass: [], fail: [], errors: [], http4xx: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra ? ` ${JSON.stringify(extra)}` : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const math1 = JSON.parse(fs.readFileSync(new URL('../public/modules/quiz/assets/kaoyan-math1.json', import.meta.url), 'utf8'));
const paper2025 = math1.questions.filter(q => q.paper === '2025年数学（一）');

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
  await page.waitForSelector('.qz-card, .qz-report', { timeout: 20000 });
};
const switchBank = (page, name) => page.evaluate(n => [...document.querySelectorAll('.qz-bank-tab')].find(t => t.textContent.includes(n)).click(), name).then(() => sleep(350));
const jump = (page, n) => page.evaluate(n => {
  const i = document.querySelector('.qz-jump');
  i.value = String(n);
  i.dispatchEvent(new Event('change', { bubbles: true }));
}, n).then(() => sleep(180));
const clickOpt = (page, i) => page.evaluate(i => document.querySelectorAll('.qz-opt')[i].click(), i).then(() => sleep(180));
const clickByText = (page, sel, text) => page.evaluate((s, t) => {
  const b = [...document.querySelectorAll(s)].find(x => x.textContent.includes(t));
  if (b) { b.click(); return true; }
  return false;
}, sel, text).then(r => sleep(300).then(() => r));
const quizState = page => page.evaluate(() => JSON.parse(localStorage.getItem('evidenceQuiz.v1') || '{}'));
const padState = page => page.evaluate(() => JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1') || '{}'));
const modeBtn = (page, t) => clickByText(page, '.qz-mode-btn', t);
const drawOnPad = async page => {
  const box = await page.evaluate(() => {
    const c = document.querySelector('.qz-pad-canvas');
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  await page.mouse.move(box.x + box.w * .3, box.y + box.h * .3);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(box.x + box.w * (.3 + i * .04), box.y + box.h * (.3 + Math.sin(i) * .1));
  await page.mouse.up();
  await sleep(350);
};

/* ================= 桌面 1440×900：模考全流程 ================= */
const page = await newPage({ width: 1440, height: 900, deviceScaleFactor: 1 });
await page.goto(BASE, { waitUntil: 'networkidle0' });
await enterQuiz(page);
await switchBank(page, '考研数学（一）');

/* 1. 模式切换与入口 */
const modeRow = await page.evaluate(() => ({
  btns: [...document.querySelectorAll('.qz-mode-btn')].map(b => b.textContent),
  practiceOn: document.querySelectorAll('.qz-mode-btn')[0].classList.contains('on'),
  insights: !!document.querySelector('.qz-btn.insights')
}));
ok('mode-row', modeRow.btns.length === 2 && modeRow.practiceOn && modeRow.insights, modeRow);

/* 2. 模考配置弹窗 */
await modeBtn(page, '限时模考');
const cfg = await page.evaluate(() => ({
  papers: [...document.querySelectorAll('.qz-exam-paper')].map(b => b.textContent),
  firstOn: document.querySelector('.qz-exam-paper.on')?.textContent || '',
  hint: document.querySelector('.qz-exam-durhint')?.textContent || '',
  dur: document.querySelector('.qz-exam-dur')?.value
}));
ok('exam-config-papers', cfg.papers.length === 5 && cfg.firstOn.includes('2025年数学（一）') && cfg.papers.some(t => t.includes('随机抽题 10')), cfg);
ok('exam-config-recommend', cfg.hint.includes('22 题') && Number(cfg.dur) >= 10, cfg);
await page.evaluate(() => { const i = document.querySelector('.qz-exam-dur'); i.value = '30'; });
await clickByText(page, '.qz-modal-foot .qz-btn', '开始模考');

/* 3. 闭卷状态 */
const examOn = await page.evaluate(() => ({
  cls: document.querySelector('.quiz-root').className,
  barShown: getComputedStyle(document.querySelector('.qz-exambar')).display !== 'none',
  clock: document.querySelector('.qz-exam-clock').textContent,
  banksHidden: getComputedStyle(document.querySelector('.qz-banks')).display === 'none',
  headHidden: getComputedStyle(document.querySelector('.qz-toolbar .qz-hide-exam')).display === 'none',
  prog: document.querySelector('.qz-exambar .qz-chip.info')?.textContent
}));
ok('exam-active', examOn.cls.includes('qz-mode-exam') && examOn.barShown && /^\d+:\d{2}$/.test(examOn.clock) && examOn.banksHidden && examOn.headHidden, examOn);

/* 4. 闭卷作答：选 B（第 1 题正确答案），无判分无解析 */
await clickOpt(page, 1);
const closed = await page.evaluate(() => ({
  picked: document.querySelectorAll('.qz-opt.picked').length,
  verdict: !!document.querySelector('.qz-verdict'),
  leak: document.querySelector('.qz-card').textContent.includes('参考答案') || document.querySelector('.qz-card').textContent.includes('【考点】'),
  prog: [...document.querySelectorAll('.qz-exambar .qz-chip')].map(c => c.textContent).join('|')
}));
ok('exam-closed-book', closed.picked === 1 && !closed.verdict && !closed.leak && closed.prog.includes('已答 1 / 22'), closed);

/* 5. 存疑标记 */
await clickByText(page, '.qz-exambar .qz-btn', '存疑');
const flagged = await page.evaluate(() => ({
  chip: [...document.querySelectorAll('.qz-exambar .qz-chip')].some(c => c.textContent.includes('存疑 1')),
  tag: !!document.querySelector('.qz-tag.flag')
}));
ok('exam-flag', flagged.chip && flagged.tag, flagged);

/* 6. 键盘：→ 切题 + 字母选项 */
await page.keyboard.press('ArrowRight');
await sleep(200);
await page.keyboard.press('c');
await sleep(200);
const kbd = await page.evaluate(() => ({
  pos: document.querySelector('.qz-pos').textContent,
  pickedKey: document.querySelector('.qz-opt.picked .key')?.textContent
}));
ok('exam-keyboard', kbd.pos.includes('2') && kbd.pickedKey === 'C', kbd);

/* 7. 模考中草稿纸 + 坐标系底纹 */
await clickByText(page, '.qz-exambar .qz-btn', '草稿纸');
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await page.evaluate(() => {
  const s = document.querySelector('.qz-pad-select');
  s.value = 'axes';
  s.dispatchEvent(new Event('change', { bubbles: true }));
});
await sleep(200);
await drawOnPad(page);
const axesPad = await page.evaluate(() => ({
  pattern: document.querySelector('.qz-pad-paper').dataset.pattern
}));
const padHasInk = await page.evaluate(() => {
  const c = document.querySelector('.qz-pad-canvas');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
  return false;
});
ok('exam-pad-axes', axesPad.pattern === 'axes' && padHasInk, { pattern: axesPad.pattern, padHasInk });
await page.screenshot({ path: OUT + '/r4-exam-axes.png' });
await clickByText(page, '.qz-exambar .qz-btn', '草稿纸'); // 关闭

/* 8. 答题卡跳题 */
await clickByText(page, '.qz-exambar .qz-btn', '答题卡');
await sleep(250);
const sheet = await page.evaluate(() => ({
  cells: document.querySelectorAll('.qz-sheet-grid .qz-cell').length,
  done: document.querySelectorAll('.qz-sheet-grid .qz-cell.done').length,
  flags: document.querySelectorAll('.qz-sheet-grid .fav.flag').length,
  legend: document.querySelector('.qz-sheet-legend').textContent
}));
ok('exam-sheet', sheet.cells === 22 && sheet.done === 2 && sheet.flags === 1 && sheet.legend.includes('存疑'), sheet);
await page.evaluate(() => document.querySelectorAll('.qz-sheet-grid .qz-cell')[4].click());
await sleep(250);
ok('exam-sheet-jump', await page.evaluate(() => document.querySelector('.qz-pos').textContent.includes('5')));

/* 9. 刷新续考：答案 / 存疑 / 题号 / 倒计时全部恢复 */
const before = await quizState(page);
await page.reload({ waitUntil: 'networkidle0' });
await enterQuiz(page);
await sleep(600);
const resumed = await page.evaluate(() => ({
  cls: document.querySelector('.quiz-root').className,
  prog: [...document.querySelectorAll('.qz-exambar .qz-chip')].map(c => c.textContent).join('|'),
  pos: document.querySelector('.qz-pos').textContent,
  clock: document.querySelector('.qz-exam-clock').textContent
}));
const after = await quizState(page);
ok('exam-resume', resumed.cls.includes('qz-mode-exam') && resumed.prog.includes('已答 2 / 22') && resumed.prog.includes('存疑 1') && resumed.pos.includes('5'), resumed);
ok('exam-deadline-persist', before.exam.deadline === after.exam.deadline && after.exam.answers[Object.keys(after.exam.answers)[0]].length === 1);

/* 10. 日常练习 ↔ 模考往返（提示条） */
await modeBtn(page, '日常练习');
const resumeBar = await page.evaluate(() => ({
  shown: getComputedStyle(document.querySelector('.qz-resumebar')).display !== 'none',
  banks: getComputedStyle(document.querySelector('.qz-banks')).display !== 'none',
  clock: document.querySelector('.qz-resumebar .qz-exam-clock').textContent
}));
ok('practice-resume-bar', resumeBar.shown && resumeBar.banks && /^\d+:\d{2}$/.test(resumeBar.clock), resumeBar);
await clickByText(page, '.qz-resumebar .qz-btn', '返回模考');
ok('back-to-exam', await page.evaluate(() => document.querySelector('.quiz-root').classList.contains('qz-mode-exam')));

/* 11. 完成整卷：前 4 道客观题答对，其余客观题故意答错；主观题写草稿 */
for (let i = 0; i < 22; i++) {
  const raw = paper2025[i];
  await jump(page, i + 1);
  if (raw.type === 'subjective') {
    await page.evaluate(i => {
      const ta = document.querySelector('.qz-exam-card textarea');
      ta.value = `第${i + 1}题推演：先求导，再讨论单调性与极值，最后代入边界条件。`;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }, i);
  } else {
    const correctIdx = raw.options.findIndex((_, k) => 'ABCDEFGH'[k] === raw.answer);
    const idx = (i < 4 && i !== 1) ? correctIdx : (correctIdx + 1) % raw.options.length;
    const already = await page.evaluate(k => document.querySelector('.qz-opt.picked .key')?.textContent === k, 'ABCDEFGH'[idx]);
    if (!already) await clickOpt(page, idx);
  }
}
await sleep(300);
const allAnswered = await page.evaluate(() => [...document.querySelectorAll('.qz-exambar .qz-chip')].map(c => c.textContent).join('|'));
ok('exam-all-answered', allAnswered.includes('已答 10 / 22'), allAnswered); // 12 道主观题不计入已答

/* 12. 交卷 → 成绩单 */
await clickByText(page, '.qz-exambar .qz-btn', '交卷');
const confirmTxt = await page.evaluate(() => document.querySelector('.qz-modal .qz-notice')?.textContent || '');
ok('submit-confirm', confirmTxt.includes('交卷') && confirmTxt.includes('不可再修改'), confirmTxt.slice(0, 80));
await clickByText(page, '.qz-modal-foot .qz-btn', '确认交卷');
await page.waitForSelector('.qz-report', { timeout: 5000 });
const report = await page.evaluate(() => ({
  tiles: [...document.querySelectorAll('.qz-rtile')].map(t => t.textContent),
  rows: document.querySelectorAll('.qz-report .qz-chrow').length,
  weak: document.querySelectorAll('.qz-report .qz-chrow.weak').length,
  cells: document.querySelectorAll('.qz-report-grid .qz-cell').length,
  okCells: document.querySelectorAll('.qz-report-grid .qz-cell.ok').length,
  badCells: document.querySelectorAll('.qz-report-grid .qz-cell.bad').length,
  subjCells: document.querySelectorAll('.qz-report-grid .qz-cell.subj').length,
  importBtn: [...document.querySelectorAll('.qz-report-actions .qz-btn')].find(b => b.textContent.includes('入错题本'))?.textContent,
  drillBtns: document.querySelectorAll('.qz-report .qz-chrow .qz-btn').length
}));
ok('report-tiles', report.tiles.length === 4 && report.tiles[0].includes('30%') && report.tiles[1].includes('15 / 50') && report.tiles[3].includes('12'), report.tiles);
ok('report-chapters', report.rows >= 8 && report.weak >= 3 && report.drillBtns === report.rows, { rows: report.rows, weak: report.weak });
ok('report-grid', report.cells === 22 && report.okCells === 3 && report.badCells === 7 && report.subjCells === 12, report);
ok('report-import-count', report.importBtn?.includes('（7）'), report.importBtn);
await page.screenshot({ path: OUT + '/r4-report.png', fullPage: false });

/* 13. 逐题复盘：答案解锁 + 返回成绩单 */
await clickByText(page, '.qz-report-actions .qz-btn', '进入本卷逐题复盘');
await sleep(350);
const reviewStart = await page.evaluate(() => ({
  bar: getComputedStyle(document.querySelector('.qz-reviewbar')).display !== 'none',
  info: document.querySelector('.qz-reviewbar .qz-drill-info')?.textContent,
  pos: document.querySelector('.qz-pos').textContent,
  backBtn: [...document.querySelectorAll('.qz-reviewbar .qz-btn')].some(b => b.textContent.includes('返回成绩单'))
}));
await jump(page, 2); // 第 2 题为已入本错题，复盘应显示判定与解析
const review = await page.evaluate(() => ({
  verdict: !!document.querySelector('.qz-verdict'),
  explanation: document.querySelector('.qz-card').textContent.includes('【考点】') || !!document.querySelector('.qz-expl')
}));
ok('review-unlocked', reviewStart.bar && reviewStart.pos.includes('1') && reviewStart.backBtn && reviewStart.info.includes('22 题') && review.verdict, { ...reviewStart, ...review });
await clickByText(page, '.qz-reviewbar .qz-btn', '返回成绩单');
await page.waitForSelector('.qz-report', { timeout: 5000 });
ok('review-back-to-report', true);

/* 14. 一键错题入本 */
await clickByText(page, '.qz-report-actions .qz-btn', '入错题本');
await sleep(350);
const imported = await quizState(page);
const wrongUids = paper2025.filter((q, i) => q.type !== 'subjective' && (i === 1 || i >= 4)).map(q => `kaoyan-math1#${q.id}`);
const allInBook = wrongUids.every(u => imported.records?.[u]?.status === 'wrong' && imported.records?.[u]?.inBook === true);
const correctUntouched = !imported.records?.[`kaoyan-math1#${paper2025[0].id}`];
ok('import-mistakes', allInBook && correctUntouched, { wrong: wrongUids.length });
ok('import-btn-disabled', await page.evaluate(() => [...document.querySelectorAll('.qz-report-actions .qz-btn')].find(b => b.textContent.includes('已入错题本'))?.disabled === true));

/* 15. 薄弱章节一键专项攻克 */
const weakName = await page.evaluate(() => document.querySelector('.qz-report .qz-chrow.weak .name').textContent);
await page.evaluate(() => document.querySelector('.qz-report .qz-chrow.weak .qz-btn').click());
await sleep(400);
const drilled = await page.evaluate(() => ({
  practice: !document.querySelector('.quiz-root').className.includes('qz-mode-'),
  chapter: document.querySelectorAll('.qz-select')[1].value,
  total: document.querySelector('.qz-pos').textContent
}));
const chapterCount = math1.questions.filter(q => q.chapter === weakName).length;
const stAfterDrill = await quizState(page);
ok('weak-chapter-drill', drilled.practice && drilled.chapter === weakName && drilled.total.includes(String(chapterCount)) && !stAfterDrill.exam, { weakName, chapterCount, ...drilled });

/* 16. 学情与薄弱章节面板 */
await clickByText(page, '.qz-btn.insights', '学情');
await sleep(300);
const insights = await page.evaluate(() => ({
  shown: getComputedStyle(document.querySelector('.qz-insights')).display !== 'none',
  rows: document.querySelectorAll('.qz-insights .qz-chrow').length,
  weakChip: document.querySelector('.qz-insights-head .qz-chip')?.textContent,
  vals: [...document.querySelectorAll('.qz-insights .qz-chrow .val')].slice(0, 3).map(v => v.textContent),
  drillBtns: document.querySelectorAll('.qz-insights .qz-chrow .qz-btn').length
}));
ok('insights-panel', insights.shown && insights.rows === 14 && insights.drillBtns === 14 && insights.vals.some(v => v.includes('做过')), insights);
await page.screenshot({ path: OUT + '/r4-insights.png' });
await page.evaluate(() => document.querySelectorAll('.qz-insights .qz-chrow .qz-btn')[2].click());
await sleep(300);
ok('insights-drill', await page.evaluate(() => document.querySelectorAll('.qz-select')[1].value !== ''));
await clickByText(page, '.qz-insights-head .qz-btn', '收起');
ok('insights-collapse', await page.evaluate(() => getComputedStyle(document.querySelector('.qz-insights')).display === 'none'));

/* 17. 随机抽题模考 + 放弃 */
await modeBtn(page, '限时模考');
await clickByText(page, '.qz-exam-paper', '随机抽题 10');
await clickByText(page, '.qz-modal-foot .qz-btn', '开始模考');
await sleep(300);
ok('random-10-exam', await page.evaluate(() => document.querySelector('.qz-pos').textContent.includes('/ 10')));
await modeBtn(page, '日常练习');
await clickByText(page, '.qz-resumebar .qz-btn', '放弃');
await clickByText(page, '.qz-modal-foot .qz-btn', '放弃模考');
await sleep(300);
const abandoned = await quizState(page);
ok('abandon-exam', !abandoned.exam && await page.evaluate(() => getComputedStyle(document.querySelector('.qz-resumebar')).display === 'none'));

/* 18. 主观题：解析同屏对照 + 带草稿去辅助学习 */
await page.evaluate(() => {
  const sels = document.querySelectorAll('.qz-select');
  sels[1].value = ''; sels[1].dispatchEvent(new Event('change', { bubbles: true }));
});
await sleep(250);
await page.evaluate(() => {
  const s = document.querySelectorAll('.qz-select')[2];
  s.value = 'kind:subjective'; s.dispatchEvent(new Event('change', { bubbles: true }));
});
await sleep(300);
await clickByText(page, '.qz-card .qz-btn', '先自己想');
await sleep(300);
await page.keyboard.press('d');
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await drawOnPad(page);
const compare = await page.evaluate(() => {
  const root = document.querySelector('.quiz-root');
  const sol = document.querySelector('.qz-card .qz-panel');
  const pad = document.querySelector('.qz-pad');
  return {
    cls: root.classList.contains('qz-compare'),
    margin: getComputedStyle(root).marginRight,
    solRight: sol.getBoundingClientRect().right,
    padLeft: pad.getBoundingClientRect().left,
    layout: pad.dataset.layout
  };
});
ok('compare-side-by-side', compare.cls && parseFloat(compare.margin) > 300 && compare.solRight <= compare.padLeft + 2, compare);
await page.screenshot({ path: OUT + '/r4-compare.png' });

const learnSent = await clickByText(page, '.qz-pad-tool.learn', '带本题与草稿去辅助学习');
await sleep(700);
const tutor = await page.evaluate(() => {
  const st = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
  const sess = (st.sessions || []).find(s => s.id === st.activeSessionId) || {};
  return {
    learnVisible: getComputedStyle(document.getElementById('view-learn')).display !== 'none',
    title: [...document.querySelectorAll('.tutor-session-title')].map(t => t.textContent),
    material: sess.material || '',
    hiddenAnswer: sess.hiddenAnswer || '',
    ctxPreview: document.querySelector('#view-learn .tutor-context-preview')?.textContent || ''
  };
});
ok('learn-with-draft', learnSent && tutor.learnVisible && tutor.title.some(t => t.includes('草稿陪练')) && tutor.material.includes('手写草稿纸共') && tutor.material.includes('页有笔迹') && tutor.ctxPreview.includes('学生草稿'), { title: tutor.title, mat: tutor.material.slice(0, 120), ctx: tutor.ctxPreview.slice(0, 80) });
ok('learn-no-answer-leak', !tutor.material.includes('参考答案') && !tutor.material.includes('【考点】') && !tutor.material.includes('学生作答') && tutor.hiddenAnswer === '');
await page.screenshot({ path: OUT + '/r4-tutor-draft.png' });

/* 19. 浅色主题下模考配置 / 成绩单可读 */
await page.evaluate(() => document.getElementById('themeBtn').click());
await sleep(250);
await enterQuiz(page);
await modeBtn(page, '限时模考');
await sleep(250);
const lightCfg = await page.evaluate(() => ({
  light: document.body.classList.contains('light'),
  modal: !!document.querySelector('.qz-exam-paper'),
  color: getComputedStyle(document.querySelector('.qz-exam-paper .t')).color
}));
ok('light-theme-exam-config', lightCfg.light && lightCfg.modal && lightCfg.color !== 'rgba(0, 0, 0, 0)', lightCfg);
await page.screenshot({ path: OUT + '/r4-light-config.png' });
await clickByText(page, '.qz-modal-foot .qz-btn', '取消');
await page.evaluate(() => document.getElementById('themeBtn').click());

/* ================= 平板 834×1112：坐标系草稿纸底部抽屉 ================= */
const pad = await newPage({ width: 834, height: 1112, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
await pad.goto(BASE, { waitUntil: 'networkidle0' });
await pad.evaluate(() => { localStorage.removeItem('evidenceQuiz.v1'); localStorage.removeItem('evidenceQuiz.scratchpad.v1'); });
await pad.reload({ waitUntil: 'networkidle0' });
await enterQuiz(pad);
await switchBank(pad, '考研数学（一）');
await pad.keyboard.press('d');
await pad.waitForSelector('.qz-pad.open', { timeout: 5000 });
await pad.evaluate(() => {
  const s = document.querySelector('.qz-pad-select');
  s.value = 'axes'; s.dispatchEvent(new Event('change', { bubbles: true }));
});
await sleep(250);
await drawOnPad(pad);
const tabletPad = await pad.evaluate(() => {
  const p = document.querySelector('.qz-pad');
  const r = p.getBoundingClientRect();
  const paper = document.querySelector('.qz-pad-paper');
  return {
    pattern: paper.dataset.pattern,
    inViewport: r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
    bottomDrawer: r.top > innerHeight * .3,
    paperH: paper.getBoundingClientRect().height,
    overflowX: document.documentElement.scrollWidth <= innerWidth + 1
  };
});
ok('tablet-axes-drawer', tabletPad.pattern === 'axes' && tabletPad.inViewport && tabletPad.bottomDrawer && tabletPad.paperH > 90 && tabletPad.overflowX, tabletPad);
await pad.screenshot({ path: OUT + '/r4-tablet-axes.png' });

/* ================= 手机 390×844：随机 10 题模考 → 交卷 ================= */
const mob = await newPage({ width: 390, height: 844, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
await mob.goto(BASE, { waitUntil: 'networkidle0' });
await mob.evaluate(() => { localStorage.removeItem('evidenceQuiz.v1'); });
await mob.reload({ waitUntil: 'networkidle0' });
await enterQuiz(mob);
await modeBtn(mob, '限时模考');
await clickByText(mob, '.qz-exam-paper', '随机抽题 10');
await clickByText(mob, '.qz-modal-foot .qz-btn', '开始模考');
await sleep(350);
const mobExam = await mob.evaluate(() => {
  const bar = document.querySelector('.qz-exambar').getBoundingClientRect();
  return {
    active: document.querySelector('.quiz-root').classList.contains('qz-mode-exam'),
    barFits: bar.right <= innerWidth + 1 && bar.left >= -1,
    overflowX: document.documentElement.scrollWidth <= innerWidth + 1,
    pos: document.querySelector('.qz-pos').textContent
  };
});
ok('mobile-exam-layout', mobExam.active && mobExam.barFits && mobExam.overflowX && mobExam.pos.includes('/ 10'), mobExam);
// 答 3 题（客观选 A / 主观写草稿），交卷出成绩单
for (let i = 1; i <= 3; i++) {
  await jump(mob, i);
  const isObj = await mob.evaluate(() => !!document.querySelector('.qz-opt'));
  if (isObj) await clickOpt(mob, 0);
  else await mob.evaluate(() => {
    const ta = document.querySelector('.qz-exam-card textarea');
    ta.value = '移动端草稿推演'; ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
await clickByText(mob, '.qz-exambar .qz-btn', '交卷');
await clickByText(mob, '.qz-modal-foot .qz-btn', '确认交卷');
await mob.waitForSelector('.qz-report', { timeout: 5000 });
const mobReport = await mob.evaluate(() => ({
  tiles: document.querySelectorAll('.qz-rtile').length,
  overflowX: document.documentElement.scrollWidth <= innerWidth + 1,
  actions: document.querySelectorAll('.qz-report-actions .qz-btn').length,
  rows: document.querySelectorAll('.qz-report .qz-chrow').length
}));
ok('mobile-report', mobReport.tiles === 4 && mobReport.overflowX && mobReport.actions === 4 && mobReport.rows > 0, mobReport);
await mob.screenshot({ path: OUT + '/r4-mobile-report.png' });

R.errors = [...new Set(R.errors)];
console.log(JSON.stringify(R, null, 2));
fs.writeFileSync(OUT + '/result4.json', JSON.stringify(R, null, 2));
await browser.close();
process.exit(R.fail.length || R.errors.length || R.http4xx.length ? 1 : 0);