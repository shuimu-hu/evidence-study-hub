// 今日学习总览：14 号 Claude × Linear × Perplexity 单平面架构，100% 读取真实本地数据 + 聚合指令直达
import { byId, el } from '../dom.js';
import * as store from '../store.js';
import { openReviewCardsDialog, gotoQuizMistakes } from './modules.js';
import { deadlineRow, sortDeadlines, openDeadlineDialog } from './course-space.js';
import { isDemoSeeded, seedDemoDay, clearDemoDay } from '../demo-day.js';

const DAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const LAST_VIEW_KEY = 'hub.lastView.v1';
const VIEW_LABELS = { search: '一手检索', verify: '依据核查', learn: '辅助学习', practice: '循证刷题', vocab: '英语词卡', review: '复习中心', schedule: '本周课表' };

const WORKSPACES = [
  { num: '01', meta: '5 通道 · 7 列矩阵', view: 'search', title: '一手检索', desc: '直连论文原文、官方统计与技术文档，呈现行内引用、共识分布与撤稿警示。' },
  { num: '02', meta: 'FActScore · Diff', view: 'verify', title: '依据核查', desc: '左栏原文热力定位，右栏整篇智能抽句自检、词级红绿修订与外部补证闭环。' },
  { num: '03', meta: 'Studio 导图', view: 'learn', title: '辅助学习', desc: '互动思维导图与概念实验室，阶梯式苏格拉底引导，不直接甩答案。' },
  { num: '04', meta: '76 套 · 4,675 题', view: 'practice', title: '循证刷题', desc: '2015–2026 四级历年真题与考研竞赛题库，配希沃草稿白板与错题连对机制。' },
  { num: '05', meta: '13,582 词 · 离线', view: 'vocab', title: '英语词卡', desc: '四六级与考研离线词库，间隔重复科学排期，阅读界面支持划词即查入卡。' },
  { num: '06', meta: '1–20 周 · AI 识课', view: 'schedule', title: '本周课表', desc: '单双周点阵与 AI 截图识课表，点击任意课程直达关联题库、导师与复习卡。' },
];

const COMPOSER_MODES = [
  { id: 'search', label: '一手检索', ph: '输入待核实的论文论断、数据说法或 DOI，直连一手来源考证…' },
  { id: 'verify', label: '依据核查', ph: '粘贴一段汇报句或拖入 PDF / DOCX 论文，逐句核对并打 FActScore…' },
  { id: 'learn', label: '辅助学习', ph: '输入卡壳的定理、公式或研究概念，启动思维导图与阶梯引导…' },
  { id: 'practice', label: '循证刷题', ph: '直达 76 套四级历年真题、考研题库或错题本…' },
];

function readJSON(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v ?? fallback;
  } catch { return fallback; }
}

function dateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isMistakeRecord(r) {
  return !!r && (r.inBook === true || (r.inBook === undefined && (r.status === 'wrong' || r.status === 'unsure')));
}

let chapterMapPromise = null;
function getChapterMap() {
  if (!chapterMapPromise) {
    chapterMapPromise = (async () => {
      const map = new Map();
      const banks = [
        ['cmc-math', 'questions.json'],
        ['research-methods', 'research-methods.json'],
        ['kaoyan-math1', 'kaoyan-math1.json'],
        ['kaoyan-math2', 'kaoyan-math2.json'],
        ['kaoyan-english', 'kaoyan-english.json'],
        ['cet-english', 'cet-english.json'],
      ];
      await Promise.all(banks.map(async ([id, file]) => {
        try {
          const res = await fetch(`/modules/quiz/assets/${file}`);
          if (!res.ok) return;
          const raw = await res.json();
          const items = Array.isArray(raw) ? raw : (raw.questions || raw.items || []);
          items.forEach((item, i) => {
            if (!item || typeof item !== 'object') return;
            const uid = `${id}#${item.id ?? i + 1}`;
            map.set(uid, String(item.ch || item.chapter || '未分类'));
          });
        } catch { /* 离线资产缺失时跳过 */ }
      }));
      const quiz = readJSON('evidenceQuiz.v1', null);
      for (const b of quiz?.customBanks || []) {
        for (const q of b.questions || []) if (q.uid) map.set(q.uid, q.chapter || '未分类');
      }
      return map;
    })();
  }
  return chapterMapPromise;
}

function collectStats() {
  const today = dateKey(new Date());
  const quiz = readJSON('evidenceQuiz.v1', null);
  const vocab = readJSON('vocabModule.v1', null);
  const tutor = readJSON('tutor-module-state', null);
  const cards = store.getReviewCards();

  const records = Object.entries(quiz?.records || {});
  let mistakes = 0, done = 0, quizToday = 0;
  const mistakeUids = [];
  for (const [uid, r] of records) {
    if (r?.status) done += 1;
    if (isMistakeRecord(r)) { mistakes += 1; mistakeUids.push(uid); }
    if (r?.updatedAt && dateKey(new Date(r.updatedAt)) === today) quizToday += 1;
  }

  const vocabDaily = vocab?.daily?.date === today ? (vocab.daily.learned || 0) : 0;
  const vocabGoal = vocab?.dailyGoal || 20;
  let due = 0;
  const now = Date.now();
  for (const s of Object.values(vocab?.srs || {})) {
    if (s && s.status !== 'new' && s.status !== 'mastered' && s.nextReviewAt <= now) due += 1;
  }
  const notebook = (vocab?.notebook || []).length;

  const activeDays = new Set();
  for (const [d, n] of Object.entries(vocab?.heat || {})) if (n > 0) activeDays.add(d);
  for (const [, r] of records) if (r?.updatedAt) activeDays.add(dateKey(new Date(r.updatedAt)));
  for (const c of cards) if (c.createdAt) activeDays.add(dateKey(new Date(c.createdAt)));
  for (const s of tutor?.sessions || []) if (s.updatedAt) activeDays.add(dateKey(new Date(s.updatedAt)));
  let streak = 0;
  const cursor = new Date();
  if (!activeDays.has(dateKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  while (activeDays.has(dateKey(cursor))) { streak += 1; cursor.setDate(cursor.getDate() - 1); }

  const todayCourses = store.getCourses()
    .filter(c => c.day === (new Date().getDay() + 6) % 7 + 1 && store.courseInWeek(c))
    .sort((a, b) => a.start - b.start);

  const focusToday = store.focusMinutes({ date: today });
  const deadlines = sortDeadlines(store.getDeadlines());

  return { today, quiz, mistakes, mistakeUids, done, quizToday, vocabDaily, vocabGoal, due, notebook, cards, streak, todayCourses, focusToday, deadlines };
}

function statCard({ hue, label, value, unit, lines, action, onAction, onOpen }) {
  const card = el('article', undefined, `hm-stat hm-hue-${hue}`);
  card.tabIndex = 0;
  card.setAttribute('role', 'button');

  const top = el('div', undefined, 'hm-stat-top');
  const head = el('div', undefined, 'hm-stat-head');
  head.append(el('span', label, 'hm-stat-label'));
  const val = el('div', undefined, 'hm-stat-value');
  val.append(el('b', String(value)));
  if (unit) val.append(el('span', unit, 'hm-stat-unit'));
  top.append(head, val);
  card.append(top);

  const body = el('div', undefined, 'hm-stat-body');
  const lineWrap = el('div', undefined, 'hm-stat-lines');
  for (const line of lines) {
    if (typeof line === 'string') lineWrap.append(el('p', line, 'hm-stat-line'));
    else lineWrap.append(line);
  }
  body.append(lineWrap);
  if (action) {
    const btn = el('button', action, 'hm-stat-btn');
    btn.type = 'button';
    btn.addEventListener('click', (e) => { e.stopPropagation(); onAction(); });
    body.append(btn);
  }
  card.append(body);

  const open = () => (onOpen || onAction)?.();
  card.addEventListener('click', open);
  card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  return card;
}

function forwardFileToVerify(hub, file) {
  hub.showView('verify');
  const input = byId('pdf-file');
  if (input && file && typeof DataTransfer !== 'undefined') {
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

export function initHome(hub) {
  const wrap = byId('homeWrap');
  let activeMode = 'search';

  function render() {
    const s = collectStats();
    const now = new Date();
    const hour = now.getHours();
    const greet = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
    const goalTotal = s.vocabGoal + 10;
    const doneToday = s.vocabDaily + s.quizToday;
    const pct = Math.min(100, Math.round((doneToday / goalTotal) * 100));

    wrap.replaceChildren();

    // ---- Zone 1: 问候 + 进度 + 聚合指令台 ----
    const heroZone = el('section', undefined, 'hm-hero-zone');
    const hero = el('div', undefined, 'hm-hero');
    const heroText = el('div', undefined, 'hm-hero-text');
    heroText.append(el('span', `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')} · ${DAY_NAMES[now.getDay()]}`, 'hm-eyebrow'));
    const h1 = el('h1', undefined, 'hm-title');
    h1.append(document.createTextNode(`${greet}，从`));
    h1.append(el('em', '一手证据', 'hm-title-brand'));
    h1.append(document.createTextNode('开始今天。'));
    heroText.append(h1);
    heroText.append(el('p', (s.streak > 0
      ? `连续学习 ${s.streak} 天 · 今日完成 ${doneToday} / ${goalTotal}（词卡 + 刷题）`
      : '从下方输入框发起考证，或直接点进任意学习工坊。') + ` · 今日专注 ${s.focusToday} 分钟`, 'hm-hero-sub'));

    const heroRight = el('div', undefined, 'hm-hero-right');
    const progress = el('div', undefined, 'hm-progress');
    const track = el('div', undefined, 'hm-progress-track');
    const fill = el('div', undefined, 'hm-progress-fill');
    fill.style.width = pct + '%';
    track.append(fill);
    progress.append(track, el('span', `${pct}%`, 'hm-progress-pct'));

    const lastView = localStorage.getItem(LAST_VIEW_KEY);
    const cont = el('button', undefined, 'hm-continue');
    cont.type = 'button';
    cont.append(el('span', lastView && VIEW_LABELS[lastView] ? `继续 · ${VIEW_LABELS[lastView]}` : '开始学习', 'hm-continue-label'));
    cont.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>');
    cont.addEventListener('click', () => hub.showView(lastView && VIEW_LABELS[lastView] ? lastView : 'practice'));
    heroRight.append(progress, cont);
    hero.append(heroText, heroRight);
    heroZone.append(hero);

    // 实体聚合指令框（支持切换模式 + 拖入 PDF/DOCX/PPTX 直达依据核查）
    const composer = el('div', undefined, 'hm-composer');
    const dropOverlay = el('div', '松手即可导入 PDF / DOCX / PPTX 并进入依据核查', 'hm-drop-overlay');
    const compInput = el('textarea', undefined, 'hm-comp-input');
    compInput.rows = 2;
    compInput.setAttribute('aria-label', '快速发起一手检索、依据核查或学习');
    const currentModeObj = COMPOSER_MODES.find(m => m.id === activeMode) || COMPOSER_MODES[0];
    compInput.placeholder = currentModeObj.ph;

    const compBar = el('div', undefined, 'hm-comp-bar');
    const segScroll = el('div', undefined, 'hm-seg-scroll');
    const seg = el('div', undefined, 'hm-seg');
    seg.setAttribute('role', 'tablist');
    seg.setAttribute('aria-label', '快捷工作模式');
    const segInd = el('div', undefined, 'hm-seg-ind');
    segInd.setAttribute('aria-hidden', 'true');
    seg.append(segInd);

    const segBtns = COMPOSER_MODES.map((m) => {
      const b = el('button', m.label, 'hm-seg-btn' + (m.id === activeMode ? ' active' : ''));
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', m.id === activeMode ? 'true' : 'false');
      b.dataset.mode = m.id;
      b.addEventListener('click', () => {
        activeMode = m.id;
        segBtns.forEach(x => { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', x === b ? 'true' : 'false'); });
        compInput.placeholder = m.ph;
        positionSegInd(b);
        compInput.focus();
      });
      seg.append(b);
      return b;
    });
    function positionSegInd(target) {
      if (!target) return;
      segInd.style.width = target.offsetWidth + 'px';
      segInd.style.transform = `translateX(${target.offsetLeft - 3}px)`;
    }
    segScroll.append(seg);

    const compRight = el('div', undefined, 'hm-comp-right');
    const attachBtn = el('button', '导入论文', 'hm-comp-ghost');
    attachBtn.type = 'button';
    attachBtn.title = '选择 .pdf / .docx / .pptx / .md / .txt 进入依据核查';
    attachBtn.addEventListener('click', () => { hub.showView('verify'); byId('pdf-file')?.click(); });

    const submitBtn = el('button', '开始 ↵', 'hm-comp-submit');
    submitBtn.type = 'button';
    function dispatchComposer() {
      const q = compInput.value.trim();
      if (activeMode === 'search') {
        if (q && hub.prefillSearchQuestion) hub.prefillSearchQuestion(q);
        else hub.showView('search');
      } else if (activeMode === 'verify') {
        hub.showView('verify');
        if (q) {
          const claim = byId('claim') || byId('draft-input');
          if (claim) { claim.value = q; claim.dispatchEvent(new Event('input', { bubbles: true })); claim.focus(); }
        }
      } else if (activeMode === 'learn') {
        hub.showView('learn');
      } else {
        hub.showView('practice');
      }
    }
    submitBtn.addEventListener('click', dispatchComposer);
    compInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); dispatchComposer(); }
    });

    ['dragenter', 'dragover'].forEach(ev => composer.addEventListener(ev, (e) => {
      e.preventDefault();
      composer.classList.add('drag-over');
    }));
    ['dragleave', 'drop'].forEach(ev => composer.addEventListener(ev, (e) => {
      e.preventDefault();
      composer.classList.remove('drag-over');
      if (ev === 'drop') {
        const file = e.dataTransfer?.files?.[0];
        if (file) forwardFileToVerify(hub, file);
      }
    }));

    compRight.append(attachBtn, submitBtn);
    compBar.append(segScroll, compRight);
    composer.append(dropOverlay, compInput, compBar);
    heroZone.append(composer);

    // 快捷提示胶囊
    const starters = el('div', undefined, 'hm-starters');
    starters.append(el('span', '试试：', 'hm-starter-lbl'));
    [
      ['Attention 原文 BLEU 考证', () => hub.prefillSearchQuestion?.('Attention Is All You Need 在 WMT 2014 英德任务上的 BLEU 值是多少？')],
      ['打开整篇论文依据核查', () => hub.showView('verify')],
      ['四级历年真题刷题', () => hub.showView('practice')],
    ].forEach(([label, fn]) => {
      const chip = el('button', label, 'hm-starter');
      chip.type = 'button';
      chip.addEventListener('click', fn);
      starters.append(chip);
    });
    heroZone.append(starters);
    wrap.append(heroZone);

    requestAnimationFrame(() => positionSegInd(segBtns.find(b => b.dataset.mode === activeMode) || segBtns[0]));

    // ---- 演示学习日沙盒：空白态引导横幅 / 已载入状态条 ----
    const seeded = isDemoSeeded();
    const blank = !store.getCourses().length && !s.cards.length
      && !Object.keys(s.quiz?.records || {}).length && !store.getFocusLogs().length;
    if (seeded) {
      const strip = el('div', undefined, 'hm-demo-strip');
      strip.id = 'homeDemoStrip';
      strip.append(el('span', '演示学习日已载入 · 数据仅保存在本机浏览器，可随时清空恢复空白开始。', 'hm-demo-strip-text'));
      const clear = el('button', '清空演示数据，恢复空白开始', 'hm-demo-clear');
      clear.type = 'button';
      clear.id = 'homeClearDemo';
      clear.addEventListener('click', async () => {
        clear.disabled = true;
        clear.textContent = '正在清空…';
        try {
          await clearDemoDay();
          render();
        } catch {
          clear.disabled = false;
          clear.textContent = '清空失败，请重试';
        }
      });
      strip.append(clear);
      wrap.append(strip);
    } else if (blank) {
      const banner = el('div', undefined, 'hm-demo-banner');
      banner.id = 'homeDemoBanner';
      const text = el('p', undefined, 'hm-demo-text');
      text.append(document.createTextNode('第一次打开？一键载入'));
      text.append(el('b', '真实大学生学习日档案'));
      text.append(document.createTextNode('（含 4 门课程、2 条考试 DDL、3 张跨学科复习卡、错题复盘、生词原句与 65 分钟专注记录），快速体验全站联动。'));
      const load = el('button', '载入完整学习日档案', 'hm-demo-btn');
      load.type = 'button';
      load.id = 'homeLoadDemo';
      load.addEventListener('click', async () => {
        load.disabled = true;
        load.textContent = '正在载入…';
        try {
          await seedDemoDay();
          render();
        } catch {
          load.disabled = false;
          load.textContent = '载入失败，请重试';
        }
      });
      banner.append(text, load);
      wrap.append(banner);
    }

    // ---- Zone 2: 非对称双栏今日案头（左：4 项真实学习进度流 · 右：近期 DDL 倒计时） ----
    const deskSplit = el('section', undefined, 'hm-desk-split');

    // 左栏：4 项实时数据流
    const leftCol = el('div', undefined, 'hm-col');
    const leftHead = el('div', undefined, 'hm-section-head');
    leftHead.append(el('h2', '今日学习状态'), el('span', '4 项实时同步', 'hm-section-sub'));
    leftCol.append(leftHead);

    const stats = el('div', undefined, 'hm-stats');

    const courseLines = [];
    if (s.todayCourses.length) {
      const list = el('div', undefined, 'hm-course-list');
      const periods = store.getSchedule().periods;
      for (const c of s.todayCourses.slice(0, 3)) {
        const row = el('div', undefined, 'hm-course-row clickable');
        row.title = '进入课程空间';
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        const open = (e) => { e.stopPropagation(); hub.openCourseSpace?.(c.id); };
        row.addEventListener('click', open);
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } });
        const dot = el('i', undefined, 'hm-course-dot');
        dot.style.background = c.color || 'var(--brand)';
        row.append(dot, el('span', `${periods[c.start - 1]?.start || ''} ${c.name}`, 'hm-course-name'));
        list.append(row);
      }
      if (s.todayCourses.length > 3) list.append(el('p', `还有 ${s.todayCourses.length - 3} 节课…`, 'hm-stat-line'));
      courseLines.push(list);
    } else {
      courseLines.push(el('p', '今天暂无排课，可前往课表排课或载入一份课程表模板。', 'hm-stat-line'));
      const sample = el('button', '载入课程表模板', 'hm-stat-btn hm-sample-btn');
      sample.type = 'button';
      sample.addEventListener('click', (e) => {
        e.stopPropagation();
        if (store.loadSampleSchedule()) {
          if (confirm('已载入示例课表。要顺带载入 3 条截稿倒计时（考试 / 作业 / 论文）吗？')) store.loadSampleDeadlines();
          render();
        } else hub.showView('schedule');
      });
      courseLines.push(sample);
    }
    stats.append(statCard({
      hue: 'blue', label: '今日课程', value: s.todayCourses.length, unit: '节',
      lines: courseLines, action: '完整周表',
      onAction: () => hub.showView('schedule'),
    }));

    const quizCard = statCard({
      hue: 'amber', label: '待消灭错题', value: s.mistakes, unit: '道',
      lines: [el('p', `累计作答 ${s.done} 题 · 连对 2 次移出错题本`, 'hm-stat-line'), el('p', '最薄弱章节：分析中…', 'hm-stat-line hm-weakest')],
      action: s.mistakes ? '攻克错题' : '去刷题',
      onAction: () => { s.mistakes ? gotoQuizMistakes() : hub.showView('practice'); },
      onOpen: () => hub.showView('practice'),
    });
    stats.append(quizCard);
    if (s.mistakeUids.length) {
      getChapterMap().then((map) => {
        const tally = new Map();
        for (const uid of s.mistakeUids) {
          const ch = map.get(uid);
          if (ch) tally.set(ch, (tally.get(ch) || 0) + 1);
        }
        const weakest = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
        const node = quizCard.querySelector('.hm-weakest');
        if (node) node.textContent = weakest ? `最薄弱章节：${weakest[0]}（${weakest[1]} 道）` : '最薄弱章节：暂无章节数据';
      });
    } else {
      const node = quizCard.querySelector('.hm-weakest');
      if (node) node.textContent = '错题本暂无积压，继续保持。';
    }

    stats.append(statCard({
      hue: 'magenta', label: '英语词卡进度', value: `${s.vocabDaily}/${s.vocabGoal}`, unit: '今日',
      lines: [`待复习 ${s.due} 词 · 生词本 ${s.notebook} 词 · 四六级与考研离线词库`],
      action: '继续背词',
      onAction: () => hub.showView('vocab'),
    }));

    const moduleCount = new Set(s.cards.map(c => c.module).filter(Boolean)).size;
    stats.append(statCard({
      hue: 'cyan', label: '统一复习卡', value: s.cards.length, unit: '张',
      lines: [moduleCount ? `已汇集来自 ${moduleCount} 个模块的争点与错题卡` : '各模块收藏的争点卡与问答卡统一汇集于此'],
      action: '打开复习卡',
      onAction: () => openReviewCardsDialog(),
    }));
    leftCol.append(stats);

    // 右栏：近期 DDL 与考试倒计时
    const rightCol = el('aside', undefined, 'hm-col');
    const undone = s.deadlines.filter(d => !d.done);
    const ddlHead = el('div', undefined, 'hm-section-head');
    ddlHead.append(el('h2', `近期 DDL · ${undone.length} 项待办`));
    const addDdl = el('button', '+ 添加', 'hm-stat-btn hm-ddl-add');
    addDdl.type = 'button';
    addDdl.addEventListener('click', () => openDeadlineDialog());
    ddlHead.append(addDdl);
    rightCol.append(ddlHead);

    const ddlList = el('div', undefined, 'ddl-list hm-ddl-list');
    const shown = s.deadlines.slice(0, 6);
    if (shown.length) {
      shown.forEach(d => ddlList.append(deadlineRow(d, { showCourse: true })));
      if (s.deadlines.length > 6) ddlList.append(el('p', `还有 ${s.deadlines.length - 6} 项，前往课程空间查看…`, 'hm-ddl-empty'));
    } else {
      ddlList.append(el('p', '暂无截稿日。点击「+ 添加」记录考试、作业与组会截止时间，系统会自动按紧迫度倒计时。', 'hm-ddl-empty'));
    }
    rightCol.append(ddlList);

    deskSplit.append(leftCol, rightCol);
    wrap.append(deskSplit);

    // ---- Zone 3: 瑞士共享发丝线六大工作台索引 ----
    const idxSection = el('section', undefined, 'hm-index-section');
    const head = el('div', undefined, 'hm-section-head');
    head.append(el('h2', '全部工作台'), el('span', '6 个核心模块 · 本地隐私优先', 'hm-section-sub'));
    idxSection.append(head);

    const grid = el('div', undefined, 'hm-grid');
    WORKSPACES.forEach((w) => {
      const card = el('button', undefined, 'hm-entry');
      card.type = 'button';
      const top = el('div', undefined, 'hm-entry-top');
      top.append(el('span', w.num, 'hm-entry-num'), el('span', w.meta));
      const titleRow = el('div', undefined, 'hm-entry-head');
      titleRow.append(el('b', w.title, 'hm-entry-title'));
      titleRow.insertAdjacentHTML('beforeend', '<svg class="hm-entry-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>');
      card.append(top, titleRow, el('span', w.desc, 'hm-entry-desc'));
      card.addEventListener('click', () => hub.showView(w.view));
      grid.append(card);
    });
    idxSection.append(grid);
    wrap.append(idxSection);
  }

  const rerenderIfVisible = () => { if (!byId('view-home').hidden) render(); };
  store.subscribe('deadlines', rerenderIfVisible);
  store.subscribe('focusLogs', rerenderIfVisible);

  return { onShow: render };
}

export function rememberView(name) {
  if (VIEW_LABELS[name]) {
    try { localStorage.setItem(LAST_VIEW_KEY, name); } catch { /* 隐私模式忽略 */ }
  }
}
