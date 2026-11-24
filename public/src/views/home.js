// 今日学习总览：读取各模块真实本地数据，聚合展示 + 一键直达
import { byId, el } from '../dom.js';
import * as store from '../store.js';
import { openReviewCardsDialog, gotoQuizMistakes } from './modules.js';
import { deadlineRow, sortDeadlines, openDeadlineDialog } from './course-space.js';
import { isDemoSeeded, seedDemoDay, clearDemoDay } from '../demo-day.js';

const DAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const LAST_VIEW_KEY = 'hub.lastView.v1';
const VIEW_LABELS = { search: '一手检索', verify: '依据核查', learn: '辅助学习', practice: '循证刷题', vocab: '英语词卡', review: '复习中心', schedule: '本周课表' };

const WORKSPACES = [
  { view: 'search', title: '一手检索', desc: '有疑问先找原始出处：论文原文、官方数据、引语考证，免配置直接用。', hue: 'blue', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/><path d="M8.5 11h5M11 8.5v5"/></svg>' },
  { view: 'verify', title: '依据核查', desc: '把组会上要说的话对着原文逐句核对，练出「每句都有出处」的表达。', hue: 'cyan', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4.5 6v5c0 4.5 3 8.2 7.5 10 4.5-1.8 7.5-5.5 7.5-10V6Z"/><path d="m9 11.5 2.2 2.2L15.5 9"/></svg>' },
  { view: 'learn', title: '辅助学习', desc: '卡住时让导师一步步引导你思考，不直接给答案，真正学会为止。', hue: 'lime', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5c-3.5-.5-6.5 0-8.5 1.5Z"/><path d="M12 6.5v13"/></svg>' },
  { view: 'practice', title: '循证刷题', desc: '竞赛与考研真题带出处刷题，错题连对两次才算消灭，草稿纸随手演算。', hue: 'amber', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11.5 11.2 14 15.5 9.5"/><rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="M8 3.5V2M16 3.5V2"/></svg>' },
  { view: 'vocab', title: '英语词卡', desc: '四六级 + 考研 13,582 词离线背，间隔重复安排复习，阅读里划词即查。', hue: 'magenta', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/><path d="m9.5 12 2.5-6 2.5 6M10.3 10h3.4"/></svg>' },
  { view: 'schedule', title: '本周课表', desc: '排好一周课程，点开任意一门课就能跳到对应题库、导师和复习卡。', hue: 'violet', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="4" width="18" height="17" rx="2.5"/><path d="M3 9h18M8 2.5V5.5M16 2.5V5.5M8 13h3M8 17h5"/></svg>' },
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

// uid -> 章节映射（懒加载一次，用于「最薄弱章节」）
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

  // 连续学习天数：词卡打卡 / 刷题 / 存卡 / 辅助学习 任一活动即算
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

function statCard({ hue, icon, label, value, unit, lines, action, onAction, onOpen }) {
  const card = el('article', undefined, `hm-stat hm-hue-${hue}`);
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  const head = el('div', undefined, 'hm-stat-head');
  const ic = el('span', undefined, 'hm-stat-icon');
  ic.insertAdjacentHTML('afterbegin', icon); // 内置静态 SVG
  head.append(ic, el('span', label, 'hm-stat-label'));
  const val = el('div', undefined, 'hm-stat-value');
  val.append(el('b', String(value)), unit ? el('span', unit, 'hm-stat-unit') : el('span'));
  card.append(head, val);
  for (const line of lines) {
    if (typeof line === 'string') card.append(el('p', line, 'hm-stat-line'));
    else card.append(line);
  }
  if (action) {
    const btn = el('button', action, 'hm-stat-btn');
    btn.type = 'button';
    btn.addEventListener('click', (e) => { e.stopPropagation(); onAction(); });
    card.append(btn);
  }
  const open = () => (onOpen || onAction)?.();
  card.addEventListener('click', open);
  card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  return card;
}

export function initHome(hub) {
  const wrap = byId('homeWrap');

  function render() {
    const s = collectStats();
    const now = new Date();
    const hour = now.getHours();
    const greet = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
    const goalTotal = s.vocabGoal + 10;
    const doneToday = s.vocabDaily + s.quizToday;
    const pct = Math.min(100, Math.round((doneToday / goalTotal) * 100));

    wrap.replaceChildren();

    // ---- 问候 + 继续上次学习 ----
    const hero = el('div', undefined, 'hm-hero');
    const heroText = el('div', undefined, 'hm-hero-text');
    heroText.append(el('span', `TODAY · ${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日 ${DAY_NAMES[now.getDay()]}`, 'hm-eyebrow'));
    const h1 = el('h1', undefined, 'hm-title');
    h1.append(document.createTextNode(greet + '，'));
    h1.append(el('span', '今天也扎实推进一点。', 'hm-title-brand'));
    heroText.append(h1);
    heroText.append(el('p', (s.streak > 0
      ? `已连续学习 ${s.streak} 天 · 今日完成 ${doneToday} / ${goalTotal}（词卡 + 刷题）`
      : '今天还没有学习记录，从下面任意一张卡片开始吧。') + ` · 今日专注 ${s.focusToday} 分钟`, 'hm-hero-sub'));
    const lastView = localStorage.getItem(LAST_VIEW_KEY);
    const cont = el('button', undefined, 'hm-continue');
    cont.type = 'button';
    cont.append(el('span', lastView && VIEW_LABELS[lastView] ? `继续上次学习 · ${VIEW_LABELS[lastView]}` : '开始今天的学习', 'hm-continue-label'));
    cont.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>');
    cont.addEventListener('click', () => hub.showView(lastView && VIEW_LABELS[lastView] ? lastView : 'practice'));
    hero.append(heroText, cont);
    wrap.append(hero);

    const progress = el('div', undefined, 'hm-progress');
    const track = el('div', undefined, 'hm-progress-track');
    const fill = el('div', undefined, 'hm-progress-fill');
    fill.style.width = pct + '%';
    track.append(fill);
    progress.append(track, el('span', `${pct}%`, 'hm-progress-pct'));
    wrap.append(progress);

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
      text.append(el('b', '真实大学生学习日示例'));
      text.append(document.createTextNode('（含 4 门课程、2 条考试 DDL、3 张跨学科复习卡、错题与错因标注、生词本原句与 65 分钟专注记录），3 秒看懂全站联动。'));
      const load = el('button', '载入完整学习日示例', 'hm-demo-btn');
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

    // ---- 四张实时数据卡 ----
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
      courseLines.push(el('p', '今天没有排课。还没有课表？先载入一份示例试试。', 'hm-stat-line'));
      const sample = el('button', '✨ 一键载入大学生示例课表', 'hm-stat-btn hm-sample-btn');
      sample.type = 'button';
      sample.addEventListener('click', (e) => {
        e.stopPropagation();
        if (store.loadSampleSchedule()) {
          if (confirm('已载入示例课表。要顺带载入 3 条演示 DDL（考试 / 作业 / 论文）吗？')) store.loadSampleDeadlines();
          render();
        } else hub.showView('schedule');
      });
      courseLines.push(sample);
    }
    stats.append(statCard({
      hue: 'blue', label: '今日课程', value: s.todayCourses.length, unit: '节',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="4" width="18" height="17" rx="2.5"/><path d="M3 9h18M8 2.5V5.5M16 2.5V5.5"/></svg>',
      lines: courseLines, action: '查看本周课表',
      onAction: () => hub.showView('schedule'),
    }));

    const quizCard = statCard({
      hue: 'amber', label: '待消灭错题', value: s.mistakes, unit: '道',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11.5 11.2 14 15.5 9.5"/><rect x="4" y="3.5" width="16" height="17" rx="2.5"/></svg>',
      lines: [el('p', `累计做过 ${s.done} 题 · 连对 2 次出库`, 'hm-stat-line'), el('p', '最薄弱章节：分析中…', 'hm-stat-line hm-weakest')],
      action: s.mistakes ? '去攻克错题' : '去刷题',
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
      if (node) node.textContent = '错题本空空如也，保持住！';
    }

    stats.append(statCard({
      hue: 'magenta', label: '英语词卡进度', value: `${s.vocabDaily}/${s.vocabGoal}`, unit: '今日',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/></svg>',
      lines: [`待复习 ${s.due} 词 · 生词本 ${s.notebook} 词`, '四六级 + 考研词库离线可用'],
      action: '继续背词',
      onAction: () => hub.showView('vocab'),
    }));

    const moduleCount = new Set(s.cards.map(c => c.module).filter(Boolean)).size;
    stats.append(statCard({
      hue: 'cyan', label: '统一复习卡', value: s.cards.length, unit: '张',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="15" height="14" rx="2.5"/><path d="M6 3.5h13.5A1.5 1.5 0 0 1 21 5v12"/></svg>',
      lines: [moduleCount ? `来自 ${moduleCount} 个模块的收藏` : '各模块存入的卡片都汇总在这里', '考前集中过一遍，效率翻倍'],
      action: '打开复习卡',
      onAction: () => openReviewCardsDialog(),
    }));
    wrap.append(stats);

    // ---- 近期 DDL 与考试倒计时 ----
    const undone = s.deadlines.filter(d => !d.done);
    const ddlHead = el('div', undefined, 'hm-section-head');
    ddlHead.append(el('h2', '近期 DDL 与考试倒计时'), el('span', `${undone.length} 项待完成`, 'hm-section-sub'));
    const addDdl = el('button', '+ 添加 DDL', 'hm-stat-btn hm-ddl-add');
    addDdl.type = 'button';
    addDdl.addEventListener('click', () => openDeadlineDialog());
    ddlHead.append(addDdl);
    wrap.append(ddlHead);
    const ddlList = el('div', undefined, 'ddl-list hm-ddl-list');
    const shown = s.deadlines.slice(0, 6);
    if (shown.length) {
      shown.forEach(d => ddlList.append(deadlineRow(d, { showCourse: true })));
      if (s.deadlines.length > 6) ddlList.append(el('p', `还有 ${s.deadlines.length - 6} 项，去课程空间查看…`, 'hm-ddl-empty'));
    } else {
      ddlList.append(el('p', '暂无 DDL。点「+ 添加 DDL」记录考试与作业截止时间，倒计时会自动提醒。', 'hm-ddl-empty'));
    }
    wrap.append(ddlList);

    // ---- 六个工作台入口 ----
    const head = el('div', undefined, 'hm-section-head');
    head.append(el('h2', '学习工作台'), el('span', '六个模块 · 数据互通', 'hm-section-sub'));
    wrap.append(head);
    const grid = el('div', undefined, 'hm-grid');
    WORKSPACES.forEach((w, i) => {
      const card = el('button', undefined, `hm-entry hm-hue-${w.hue}`);
      card.type = 'button';
      card.style.setProperty('--hm-delay', `${i * 45}ms`);
      const ic = el('span', undefined, 'hm-entry-icon');
      ic.insertAdjacentHTML('afterbegin', w.icon);
      const body = el('span', undefined, 'hm-entry-body');
      body.append(el('b', w.title, 'hm-entry-title'), el('span', w.desc, 'hm-entry-desc'));
      card.append(ic, body);
      card.insertAdjacentHTML('beforeend', '<svg class="hm-entry-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>');
      card.addEventListener('click', () => hub.showView(w.view));
      grid.append(card);
    });
    wrap.append(grid);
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