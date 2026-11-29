// Wave 7B · 「循证刷题」4 独立子界面 + 4 套学科差异化排版引擎专项验收
// 自包含：脚本内自起临时端口应用服务；截图产物写入 tests/artifacts/quiz-layouts-*
// 运行：npm run test:quiz-layouts
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ART = new URL('../artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function allocatePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
const APP_PORT = await allocatePort();
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(APP_PORT), HOST: '127.0.0.1' },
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
const BASE = `http://127.0.0.1:${APP_PORT}/`;

let browser;
try {
  ok('server-up', await waitUp(APP_PORT));

  /* ---------- A. 静态契约：SW 升版 + 代码演示样例 ---------- */
  const swText = await (await fetch(BASE + 'sw.js')).text();
  ok('sw-version-quiz-views', /VERSION = 'quiz-views-v\d+'/.test(swText));
  const quizViewText = await (await fetch(BASE + 'modules/quiz/quiz-view.js')).text();
  ok('quiz-view-inline-dollar-trust-false', quizViewText.includes("{ left: '$', right: '$', display: false }") && quizViewText.includes('trust: false'));
  const codeDemo = await (await fetch(BASE + 'modules/quiz/assets/code-demo.json')).json();
  ok('code-demo-3q', codeDemo.questions.length === 3 && codeDemo.questions.every(q => q.type === 'code' && q.starterCode && q.solutionCode && q.examples?.length && q.constraints?.length && q.complexity?.time));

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
  const nav = async (view, ms = 800) => { await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view); await sleep(ms); };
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
    while (Date.now() - start < timeout) { if (await fn()) return true; await sleep(150); }
    return false;
  }
  const jump = async n => { await page.evaluate(v => { const i = document.querySelector('.qz-jump'); i.value = String(v); i.dispatchEvent(new Event('change')); }, n); await sleep(450); };
  const enterBank = async kw => {
    await page.evaluate(k => {
      const card = [...document.querySelectorAll('.qz-shelf-card')].find(c => c.textContent.includes(k));
      [...card.querySelectorAll('button')].find(b => b.textContent.includes('开始刷题')).click();
    }, kw);
    await sleep(900);
  };
  const backToHub = async () => {
    await page.evaluate(() => document.querySelector('.qz-back')?.click());
    await sleep(500);
  };
  /** 当前可见的顶层条数量（hubbar / drillnav / exambar 三者互斥，绝不 3 层堆叠） */
  const topBarCount = () => page.evaluate(() =>
    ['.qz-hubbar', '.qz-drillnav', '.qz-exambar'].filter(s => {
      const n = document.querySelector(s);
      return n && getComputedStyle(n).display !== 'none' && n.getClientRects().length > 0;
    }).length);

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('hub.tutorial.v1', 'done'); });
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);

  /* ---------- B. 界面① 题库书架大厅（默认子界面） ---------- */
  await nav('practice', 1500);
  await page.waitForSelector('.qz-shelf-card', { timeout: 20000 });
  const hub = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.qz-shelf-card')];
    const bar = document.querySelector('.qz-hubbar');
    return {
      subview: document.querySelector('.quiz-root').dataset.subview,
      cards: cards.length,
      layoutTags: cards.map(c => c.querySelector('.qz-shelf-layout')?.textContent),
      statusTags: cards.every(c => /在线按需|已离线/.test(c.querySelector('.qz-shelf-status')?.textContent || '')),
      progress: cards.every(c => !!c.querySelector('.qz-shelf-prog .qz-fill') && !!c.querySelector('.qz-shelf-nums')),
      actions: cards.every(c => [...c.querySelectorAll('button')].some(b => b.textContent.includes('开始刷题')) && [...c.querySelectorAll('button')].some(b => b.textContent.includes('限时模考'))),
      cet76: cards.some(c => c.textContent.includes('2015–2026 共 76 套真题')),
      addCard: !!document.querySelector('.qz-shelf-add'),
      barH: bar.getBoundingClientRect().height,
      segs: [...document.querySelectorAll('.qz-seg')].map(b => b.textContent.replace(/\d+/g, '').trim()),
      gridCols: getComputedStyle(document.querySelector('.qz-shelf')).gridTemplateColumns.split(' ').length,
      noLegacy: !document.querySelector('.qz-toolbar') && !document.querySelector('.qz-banks') && !document.querySelector('.qz-stats') && !document.querySelector('.qz-modeseg'),
      tabularNums: getComputedStyle(document.querySelector('.qz-shelf-nums')).fontVariantNumeric.includes('tabular-nums'),
    };
  });
  ok('hub-default-subview', hub.subview === 'hub', hub.subview);
  ok('hub-7-shelf-cards', hub.cards === 7, hub.cards);
  ok('hub-layout-tags-4-engines', ['数学推导', '代码算法', '英语阅读', '客观概念'].every(t => hub.layoutTags.includes(t)), hub.layoutTags);
  ok('hub-status-progress-actions', hub.statusTags && hub.progress && hub.actions, hub);
  ok('hub-cet-76-sets', hub.cet76 && hub.addCard);
  ok('hub-single-row-topbar', hub.barH <= 48 && hub.segs.join('|') === '题库书架|错题本|收藏夹|学情分析', { barH: hub.barH, segs: hub.segs });
  ok('hub-3col-grid-desktop', hub.gridCols === 3, hub.gridCols);
  ok('hub-zero-legacy-toolbars', hub.noLegacy && await topBarCount() === 1);
  ok('hub-tabular-nums', hub.tabularNums);
  await shot('quiz-layouts-hub-desktop-dark.png');

  /* ---------- C. 4 子界面完整切换 + 顶栏零堆叠 ---------- */
  await page.evaluate(() => [...document.querySelectorAll('.qz-seg')].find(b => b.textContent.includes('错题本')).click());
  await sleep(700);
  ok('mistakes-subview', await page.evaluate(() => document.querySelector('.quiz-root').dataset.subview === 'mistakes') && await visible('.qz-mistakes') && await topBarCount() === 1);
  ok('mistakes-rule-and-print', (await text('.qz-mistakes-rule')).includes('2 次自动出库') && await visible('#qzPrintMistakes'));
  await page.evaluate(() => [...document.querySelectorAll('.qz-seg')].find(b => b.textContent.includes('收藏夹')).click());
  await sleep(500);
  ok('favorites-subview', (await text('.qz-mistakes-head h3')).includes('收藏夹') && await topBarCount() === 1);
  await page.evaluate(() => [...document.querySelectorAll('.qz-seg')].find(b => b.textContent.includes('学情分析')).click());
  await sleep(900);
  const insights = await page.evaluate(() => ({
    subview: document.querySelector('.quiz-root').dataset.subview,
    tiles: document.querySelectorAll('.qz-itile').length,
    chrows: document.querySelectorAll('.qz-chrow').length,
    drillBtns: document.querySelectorAll('.qz-insights-chapters .qz-btn').length,
  }));
  ok('insights-subview', insights.subview === 'insights' && insights.tiles === 7 && insights.chrows > 0 && insights.drillBtns > 0 && await topBarCount() === 1, insights);
  await shot('quiz-layouts-insights-desktop-dark.png');
  await page.evaluate(() => [...document.querySelectorAll('.qz-seg')].find(b => b.textContent.includes('题库书架')).click());
  await sleep(500);

  /* ---------- D. math 引擎：沉浸页 + 分屏草稿钮 + 分步渐进展开 ---------- */
  await enterBank('考研数学（一）');
  await page.waitForSelector('.qz-card', { timeout: 20000 });
  const drill = await page.evaluate(() => ({
    subview: document.querySelector('.quiz-root').dataset.subview,
    navH: document.querySelector('.qz-drillnav').getBoundingClientRect().height,
    back: document.querySelector('.qz-back').textContent,
    pos: document.querySelector('.qz-drill-pos').textContent,
    miniTrack: !!document.querySelector('.qz-drill-prog .qz-track.mini'),
    layout: document.querySelector('.qz-card').className.includes('qz-layout-math'),
    splitPad: !!document.querySelector('.qz-split-pad'),
    filtersCollapsed: getComputedStyle(document.querySelector('.qz-filters-wrap')).display === 'none',
    dock: !!document.querySelector('.qz-dock'),
  }));
  ok('drill-immersive-nav', drill.subview === 'drill' && drill.navH <= 48 && drill.back.includes('返回书架') && /1\s*\/\s*44/.test(drill.pos) && drill.miniTrack, drill);
  ok('drill-single-topbar', await topBarCount() === 1);
  ok('math-layout-and-split-pad', drill.layout && drill.splitPad && drill.filtersCollapsed && drill.dock, drill);
  // 分屏草稿演算快捷钮 → 侧栏希沃白板
  await page.evaluate(() => document.querySelector('.qz-split-pad').click());
  await sleep(600);
  ok('math-split-pad-opens-side', await page.evaluate(() => document.querySelector('.qz-pad').classList.contains('open') && document.querySelector('.qz-pad').dataset.layout === 'side'));
  await page.keyboard.press('d');
  await sleep(400);
  // 作答 Q1（正确 B）→ 分步解析默认只给思路 + 第 1 步
  await page.evaluate(() => [...document.querySelectorAll('.qz-opt')].find(o => o.querySelector('.key')?.textContent === 'B').click());
  await sleep(600);
  const mathReveal = await page.evaluate(() => ({
    verdict: (document.querySelector('.qz-verdict')?.textContent || '').includes('回答正确'),
    hint: !!document.querySelector('.qz-step-hint'),
    steps: document.querySelectorAll('.qz-step').length,
    next: document.querySelector('.qz-step-next')?.textContent || '',
    all: !!document.querySelector('.qz-step-all'),
    fullShown: document.querySelectorAll('.qz-step').length >= 2,
  }));
  ok('math-step-reveal-default-1', mathReveal.verdict && mathReveal.hint && mathReveal.steps === 1 && mathReveal.next.includes('(1/2)') && mathReveal.all && !mathReveal.fullShown, mathReveal);
  await page.evaluate(() => document.querySelector('.qz-step-next').click());
  await sleep(500);
  ok('math-step-reveal-next-2', await page.evaluate(() => document.querySelectorAll('.qz-step').length === 2 && !document.querySelector('.qz-step-next')));
  // 「展开完整解析」一键全开（Q5 同样含 2 步推导）
  await jump(5);
  await page.evaluate(() => [...document.querySelectorAll('.qz-opt')].find(o => o.querySelector('.key')?.textContent === 'B').click());
  await sleep(600);
  ok('math-step-all-button-present', await page.evaluate(() => document.querySelectorAll('.qz-step').length === 1 && !!document.querySelector('.qz-step-all')));
  await page.evaluate(() => document.querySelector('.qz-step-all').click());
  await sleep(500);
  ok('math-step-reveal-full', await page.evaluate(() => !!document.querySelector('.qz-step-done') && document.querySelectorAll('.qz-step').length === 2));
  await jump(1);
  await shot('quiz-layouts-math-desktop-dark.png');

  await backToHub();
  await page.evaluate(() => [...document.querySelectorAll('.qz-hub-act')].find(b => b.textContent.includes('导入题库')).click());
  await sleep(500);
  const multilineMath = '$$\n\\int_0^1 x^2\\,dx=\\frac{1}{3}\n$$';
  await page.evaluate(math => {
    const textarea = document.querySelector('.qz-modal textarea');
    textarea.value = JSON.stringify({
      name: '多行块级公式回归', layout: 'math',
      questions: [{ id: 1, type: '单选', stem: '计算定积分：' + math, options: ['1/3', '1/2'], answer: 'A', explanation: '由幂函数积分公式：' + math + ' 因此选择 A。' }],
    });
  }, multilineMath);
  await page.evaluate(() => [...document.querySelectorAll('.qz-modal-foot button')].find(b => b.textContent.includes('导入题库')).click());
  await page.waitForSelector('.qz-card .qz-stem .katex-display .katex', { timeout: 20000 });
  await page.evaluate(() => [...document.querySelectorAll('.qz-opt')].find(o => o.querySelector('.key')?.textContent === 'A').click());
  await page.waitForSelector('.qz-panel.sol .katex-display .katex');
  const multilineMathRender = await page.evaluate(() => {
    const stem = document.querySelector('.qz-stem');
    const explanation = document.querySelector('.qz-panel.sol');
    return {
      stem: !!stem.querySelector('.katex-display .katex'),
      explanation: !!explanation.querySelector('.katex-display .katex'),
      noSource: !stem.textContent.includes('$$') && !explanation.textContent.includes('$$'),
    };
  });
  ok('math-multiline-display-stem-and-explanation-rendered', multilineMathRender.stem && multilineMathRender.explanation && multilineMathRender.noSource, multilineMathRender);

  /* ---------- E. reading 引擎：左文右题 55/45 双栏 ---------- */
  await backToHub();
  await enterBank('四六级');
  ok('cet-archive-inline-select', await visible('.qz-archive-inline') && (await text('.qz-archive-lbl')).includes('76 套'));
  await jump(46);
  const reading = await page.evaluate(() => {
    const split = document.querySelector('.qz-split');
    if (!split) return null;
    const l = split.children[0].getBoundingClientRect().width;
    const r = split.children[1].getBoundingClientRect().width;
    return {
      ratio: l / (l + r),
      wide: document.querySelector('.quiz-root').classList.contains('qz-wide'),
      passageTitle: document.querySelector('.qz-passage-title')?.textContent || '',
      independentScroll: getComputedStyle(document.querySelector('.qz-passage-body')).overflowY === 'auto',
      paraNums: document.querySelectorAll('.qz-pnum').length,
      hlBtn: !!document.querySelector('.qz-hl-btn'),
    };
  });
  ok('reading-55-45-split', !!reading && Math.abs(reading.ratio - 0.55) <= 0.02 && reading.wide && reading.independentScroll, reading);
  ok('reading-passage-tools', reading.paraNums > 0 && reading.hlBtn && reading.passageTitle.includes('阅读原文'), reading);
  // 听力精听原文（历届真题卷含听力）：做题前锁定折叠，交题后可展开
  await page.evaluate(() => { const s = document.querySelector('.qz-archive-select'); s.value = 'cet4-2025-12-1'; s.dispatchEvent(new Event('change')); });
  await waitFor(async () => /\/\s*57\b/.test(await text('.qz-pos')));
  await jump(1);
  const listenLocked = await page.evaluate(() => ({
    locked: !!document.querySelector('.qz-listening.locked'),
    openTranscript: !!document.querySelector('.qz-listening:not(.locked) .qz-listening-body'),
  }));
  ok('listening-locked-before-answer', listenLocked.locked && !listenLocked.openTranscript, listenLocked);
  await page.evaluate(() => document.querySelector('.qz-options .qz-opt').click());
  await sleep(500);
  ok('listening-unlocked-after-answer', await page.evaluate(() => {
    const det = document.querySelector('.qz-listening:not(.locked)');
    return !!det && !!det.querySelector('.qz-listening-body');
  }));
  await jump(46);
  await shot('quiz-layouts-reading-desktop-dark.png');

  /* ---------- F. code 引擎：LeetCode 左题右码 + 行号 + Tab 缩进 ---------- */
  await backToHub();
  await page.evaluate(() => [...document.querySelectorAll('.qz-hub-act')].find(b => b.textContent.includes('导入题库')).click());
  await sleep(500);
  await page.evaluate(() => [...document.querySelectorAll('.qz-modal button')].find(b => b.textContent.includes('代码题 JSON 示例')).click());
  await sleep(700);
  await page.evaluate(math => {
    const textarea = document.querySelector('.qz-modal textarea');
    const data = JSON.parse(textarea.value);
    data.questions[0].tests = [
      { args: [[2, 7, 11, 15], 9], expected: [0, 1] },
      { args: [[3, 2, 4], 6], expected: [1, 2] },
    ];
    data.questions[0].stem += ' 导数定义：' + math + '。';
    data.questions[0].explanation = '行内导数公式 ' + math + ' 由极限定义。';
    textarea.value = JSON.stringify(data);
  }, "$f'(x)=\\lim_{h\\to 0}\\frac{f(x+h)-f(x)}{h}$");
  await page.evaluate(() => [...document.querySelectorAll('.qz-modal-foot button')].find(b => b.textContent.includes('导入题库')).click());
  await sleep(1000);
  await page.waitForSelector('.qz-code-split', { timeout: 20000 });
  const code = await page.evaluate(() => {
    const split = document.querySelector('.qz-code-split');
    const l = split.children[0].getBoundingClientRect().width;
    const r = split.children[1].getBoundingClientRect().width;
    return {
      subview: document.querySelector('.quiz-root').dataset.subview,
      ratio: l / (l + r),
      examples: document.querySelectorAll('.qz-code-example').length,
      ioMono: getComputedStyle(document.querySelector('.qz-code-io pre')).fontFamily.length > 0,
      constraints: document.querySelectorAll('.qz-code-constraints li').length,
      lines: document.querySelectorAll('.qz-code-lines span').length,
      lang: document.querySelector('.qz-code-lang')?.textContent,
      reset: !!document.querySelector('.qz-code-reset'),
      reveal: !!document.querySelector('.qz-code-reveal'),
      refHidden: !document.querySelector('.qz-code-block'),
    };
  });
  ok('code-48-52-split', code.subview === 'drill' && Math.abs(code.ratio - 0.48) <= 0.02, code);
  ok('code-problem-examples-constraints', code.examples === 2 && code.constraints === 3 && code.ioMono, code);
  ok('code-editor-lines-lang-reset', code.lines >= 4 && code.lang === 'javascript' && code.reset && code.reveal && code.refHidden, code);
  ok('code-question-inline-math-rendered', await page.evaluate(() => !!document.querySelector('.qz-code-split .qz-stem .katex')));
  // Tab 插入 2 空格
  await page.evaluate(() => { const ta = document.querySelector('.qz-code-input'); ta.focus(); ta.selectionStart = ta.selectionEnd = ta.value.length; });
  await page.keyboard.press('Tab');
  const tabOk = await page.evaluate(() => {
    const ta = document.querySelector('.qz-code-input');
    return ta.value.endsWith('  ') && document.querySelectorAll('.qz-code-lines span').length === ta.value.split('\n').length;
  });
  ok('code-tab-2-spaces', tabOk);
  // 重置初始代码
  await page.evaluate(() => document.querySelector('.qz-code-reset').click());
  await sleep(300);
  ok('code-reset-starter', await page.evaluate(() => document.querySelector('.qz-code-input').value.includes('// 在这里写你的解法')));
  await page.evaluate(() => {
    const ta = document.querySelector('.qz-code-input');
    ta.value = 'function twoSum(nums, target) { const seen = new Map(); for (let i = 0; i < nums.length; i++) { const need = target - nums[i]; if (seen.has(need)) return [seen.get(need), i]; seen.set(nums[i], i); } return []; }';
    ta.dispatchEvent(new Event('input'));
    document.querySelector('.qz-code-run').click();
  });
  const workerRun = await waitFor(async () => /全部通过|通过 \d+\/\d+/.test(await text('.qz-code-results')));
  ok('code-worker-normal-run', workerRun && !(await text('.qz-code-results')).includes('隔离沙箱不可用'), await text('.qz-code-results'));
  await page.evaluate(() => {
    window.__OriginalWorker = window.Worker;
    const ta = document.querySelector('.qz-code-input');
    ta.value = 'globalThis.__mainThreadRan = true;\n' + ta.value;
    ta.dispatchEvent(new Event('input'));
    window.Worker = class { constructor() { throw new Error('Worker blocked for test'); } };
    document.querySelector('.qz-code-run').click();
  });
  await sleep(300);
  const sandboxFallback = await page.evaluate(() => ({
    text: document.querySelector('.qz-code-results')?.textContent || '',
    mainThreadRan: window.__mainThreadRan === true,
  }));
  ok('code-worker-failure-no-main-fallback', sandboxFallback.text.includes('隔离沙箱不可用') && sandboxFallback.text.includes('代码未在主线程执行') && !sandboxFallback.mainThreadRan, sandboxFallback);
  await page.evaluate(() => {
    window.Worker = window.__OriginalWorker;
    delete window.__OriginalWorker;
    delete window.__mainThreadRan;
    document.querySelector('.qz-code-reset').click();
  });
  // 展开参考代码 + 复杂度徽标
  await page.evaluate(() => document.querySelector('.qz-code-reveal').click());
  await sleep(600);
  const codeRef = await page.evaluate(() => ({
    block: (document.querySelector('.qz-code-block')?.textContent || '').includes('function twoSum'),
    badges: [...document.querySelectorAll('.qz-code-complexity .qz-chip')].map(c => c.textContent),
    selfmark: document.querySelectorAll('.qz-code-right .qz-selfmark .qz-btn').length,
    inlineMath: !!document.querySelector('.qz-code-ref .qz-sol .katex'),
  }));
  ok('code-reference-complexity', codeRef.block && codeRef.badges.includes('时间 O(n)') && codeRef.badges.includes('空间 O(n)') && codeRef.selfmark === 2, codeRef);
  ok('code-explanation-inline-math-rendered', codeRef.inlineMath, codeRef);
  await shot('quiz-layouts-code-desktop-dark.png');

  /* ---------- G. objective 引擎：720px 居中 + 作答前不铺错因复盘 ---------- */
  await backToHub();
  await enterBank('科研与实验方法');
  const objBefore = await page.evaluate(() => {
    const card = document.querySelector('.qz-card');
    const root = document.querySelector('.quiz-root');
    const cr = card.getBoundingClientRect(), rr = root.getBoundingClientRect();
    return {
      layout: card.className.includes('qz-layout-objective'),
      width: cr.width,
      centered: Math.abs((cr.left + cr.right) / 2 - (rr.left + rr.right) / 2) < 20,
      reflectBefore: !!document.querySelector('.qz-reflect'),
      keyBadges: document.querySelectorAll('.qz-opt .key').length,
    };
  });
  ok('objective-720-centered', objBefore.layout && objBefore.width <= 720 && objBefore.centered && objBefore.keyBadges === 4, objBefore);
  ok('objective-no-reflect-before-answer', !objBefore.reflectBefore, objBefore);
  await page.evaluate(() => [...document.querySelectorAll('.qz-opt')].find(o => o.querySelector('.key')?.textContent === 'A').click());
  await sleep(600);
  const objAfter = await page.evaluate(() => ({
    verdict: !!document.querySelector('.qz-verdict.bad'),
    reflect: !!document.querySelector('.qz-reflect'),
    reflectCollapsed: document.querySelector('.qz-reflect') ? !document.querySelector('.qz-reflect').open : false,
    source: !!document.querySelector('.qz-source'),
    causes: document.querySelectorAll('.qz-cause').length,
  }));
  ok('objective-after-answer-fold', objAfter.verdict && objAfter.reflect && objAfter.reflectCollapsed && objAfter.source && objAfter.causes === 5, objAfter);
  await shot('quiz-layouts-objective-desktop-dark.png');

  /* ---------- H. 错题本专刷回跳 + 模考子界面 ---------- */
  await backToHub();
  await page.evaluate(() => [...document.querySelectorAll('.qz-seg')].find(b => b.textContent.includes('错题本')).click());
  await sleep(800);
  const mList = await page.evaluate(() => ({
    rows: document.querySelectorAll('.qz-mrow').length,
    dots: [...document.querySelectorAll('.qz-mrow-prog')].every(d => /[●○]/.test(d.textContent)),
    bankFilter: !!document.querySelector('.qz-mistakes-filters select'),
  }));
  ok('mistakes-cross-bank-list', mList.rows >= 1 && mList.dots && mList.bankFilter, mList);
  await page.evaluate(() => document.querySelector('.qz-mrow').click());
  await sleep(800);
  ok('mistakes-row-to-drill', await page.evaluate(() => document.querySelector('.quiz-root').dataset.subview === 'drill' && document.querySelector('.qz-back').textContent.includes('返回错题本')));
  await page.evaluate(() => document.querySelector('.qz-back').click());
  await sleep(600);
  ok('drill-back-to-mistakes', await page.evaluate(() => document.querySelector('.quiz-root').dataset.subview === 'mistakes'));
  // 模考：发卷配置 → 闭卷考场 → 交卷成绩单
  await page.evaluate(() => [...document.querySelectorAll('.qz-seg')].find(b => b.textContent.includes('题库书架')).click());
  await sleep(500);
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('.qz-shelf-card')].find(c => c.textContent.includes('科研与实验方法'));
    [...card.querySelectorAll('button')].find(b => b.textContent.includes('限时模考')).click();
  });
  await sleep(800);
  ok('exam-config-subview', await page.evaluate(() => document.querySelector('.quiz-root').dataset.subview === 'exam') && await visible('.qz-exam-config') && await topBarCount() === 0);
  await page.evaluate(() => [...document.querySelectorAll('.qz-exam-config button')].find(b => b.textContent.includes('开始模考')).click());
  await sleep(800);
  ok('exam-room-sticky-clock', await visible('.qz-exambar') && /\d{2}:\d{2}/.test(await text('.qz-exam-clock')) && await topBarCount() === 1);
  await page.evaluate(() => [...document.querySelectorAll('.qz-exambar button')].find(b => b.textContent.includes('交卷')).click());
  await sleep(400);
  await page.evaluate(() => [...document.querySelectorAll('.qz-modal-foot button')].find(b => b.textContent.includes('确认交卷')).click());
  await sleep(800);
  ok('exam-report', await visible('.qz-report') && await page.evaluate(() => document.querySelectorAll('.qz-rtile').length === 4));
  await page.evaluate(() => [...document.querySelectorAll('.qz-report-actions button')].find(b => b.textContent.includes('返回日常练习')).click());
  await sleep(800);

  /* ---------- I. 三端 × 双主题：零横向溢出 + 截图 ---------- */
  const vps = [
    { width: 1440, height: 900, tag: 'desktop' },
    { width: 1024, height: 768, tag: 'tablet' },
    { width: 390, height: 844, tag: 'mobile' },
  ];
  for (const light of [false, true]) {
    await page.evaluate(l => { document.body.classList.toggle('light', l); }, light);
    await sleep(400);
    for (const vp of vps) {
      await page.setViewport({ width: vp.width, height: vp.height });
      await sleep(500);
      // 沉浸页（当前题库）
      const drillOv = await noOverflow();
      ok(`${vp.tag}-${light ? 'light' : 'dark'}-drill-no-overflow`, drillOv);
      await shot(`quiz-layouts-${vp.tag}-${light ? 'light' : 'dark'}.png`);
      // 书架大厅
      await page.evaluate(() => document.querySelector('.qz-back')?.click());
      await sleep(500);
      const hubOv = await noOverflow();
      const cols = await page.evaluate(() => getComputedStyle(document.querySelector('.qz-shelf')).gridTemplateColumns.split(' ').length);
      const expectCols = vp.tag === 'desktop' ? 3 : vp.tag === 'tablet' ? 2 : 1;
      ok(`${vp.tag}-${light ? 'light' : 'dark'}-hub-no-overflow`, hubOv);
      ok(`${vp.tag}-shelf-cols-${expectCols}`, cols === expectCols, cols);
      await shot(`quiz-layouts-hub-${vp.tag}-${light ? 'light' : 'dark'}.png`);
      // 回沉浸页继续下一轮
      await enterBank('考研数学（一）');
    }
  }
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluate(() => document.body.classList.remove('light'));
  await sleep(400);

  ok('zero-console-errors', errors.length === 0, [...new Set(errors)].slice(0, 8));
  ok('zero-http-4xx-5xx', bad.length === 0, bad.slice(0, 8));
} finally {
  if (browser) await browser.close().catch(() => {});
  app.kill();
}

await writeFile(new URL('quiz-layouts-results.json', ART), JSON.stringify(R, null, 2));
console.log(`PASS ${R.pass.length}`);
R.pass.forEach(n => console.log('  ✓ ' + n));
if (R.fail.length) {
  console.log(`FAIL ${R.fail.length}`);
  R.fail.forEach(n => console.log('  ✗ ' + n));
  process.exit(1);
}
console.log('W7B QUIZ-LAYOUTS ALL PASS');