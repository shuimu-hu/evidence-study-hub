/**
 * quiz-view.js — 循证刷题模块 · UI 层（独立 ES Module）
 *
 * 用法（主工作台合入）：
 *   import { mountQuizModule } from './quiz-module/public/quiz-view.js';
 *   const api = await mountQuizModule(rootEl, {
 *     courses,                 // 可选：课表课程列表，用于题库绑定课程
 *     onSaveReviewCard(card),  // 一键存为统一复习卡
 *     onAskTutor(payload),     // 一键发送到「辅助学习」追问
 *     getLlmConfig(),          // 可选：{ baseUrl, apiKey, model }，AI 出题/提示用
 *     apiBase, assetsBase      // 可选：接口与静态资产前缀
 *   });
 *   api.destroy();             // 卸载
 *
 * 独立预览时不传 hooks：联动按钮给出弹窗/toast 反馈，AI 功能友好提示。
 * 所有题干/解析/来源/导入数据均经 textContent 转义后再跑 KaTeX，防 XSS。
 */

import { createQuizStore, KIND_LABEL, LAYOUT_LABEL, CAUSE_TAGS, MASTER_TARGET, isSubjectiveKind } from './quiz-store.js';
import { mountScratchpad } from './scratchpad.js';
import { parsePassage, extractLocate, extractTranscript, findLocate, loadHighlights, saveHighlights, mergeRanges } from './reading.js';
import { slideTabPanels } from '../../src/tab-slide.js';
import { createTabInk, syncTabInk } from '../../src/tab-ink.js';
import { readResponseJson, responseError } from '../../src/api.js';

const DELIMS = [
  { left: '\\[', right: '\\]', display: true },
  { left: '$$', right: '$$', display: true },
  { left: '\\(', right: '\\)', display: false },
  { left: '$', right: '$', display: false }
];

const katexLoads = new Map();
function ensureKatex(base) {
  if (window.katex && window.renderMathInElement) return Promise.resolve();
  if (katexLoads.has(base)) return katexLoads.get(base);
  const p = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-qz-katex]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = base + 'katex/katex.min.css';
      link.dataset.qzKatex = '1';
      document.head.append(link);
    }
    const load = src => new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = res;
      s.onerror = () => rej(new Error('KaTeX 加载失败：' + src));
      document.head.append(s);
    });
    const needK = !window.katex, needA = !window.renderMathInElement;
    (needK ? load(base + 'katex/katex.min.js') : Promise.resolve())
      .then(() => (needA ? load(base + 'katex/auto-render.min.js') : null))
      .then(resolve, reject);
  });
  katexLoads.set(base, p);
  return p;
}

function ensureCss() {
  if (document.querySelector('link[data-qz-css]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('quiz.css', import.meta.url).href;
  link.dataset.qzCss = '1';
  document.head.append(link);
}

function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}

function typeset(el) {
  if (!window.renderMathInElement) return;
  try {
    window.renderMathInElement(el, { delimiters: DELIMS, throwOnError: false, errorColor: '#ff6b6b', strict: 'ignore', trust: false });
  } catch { /* 公式渲染失败不阻断刷题 */ }
}

function mathParas(text, cls) {
  const box = h('div', { class: cls || '' });
  const parts = String(text || '').split(/(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\])/g);
  for (const part of parts) {
    if (/^(\$\$|\\\[)/.test(part)) box.append(h('p', { text: part.trim() }));
    else part.split(/\n+/).map(s => s.trim()).filter(Boolean).forEach(line => box.append(h('p', { text: line })));
  }
  typeset(box);
  return box;
}

const stripHead = s => String(s || '').replace(/^\s*【[^】]*届[^】]*】\s*/, '');
const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const today = () => new Date().toISOString().slice(0, 10);
const streakDots = mi => '●'.repeat(mi.streak) + '○'.repeat(Math.max(0, mi.target - mi.streak));

/**
 * 数学解析分步切分：先摘【考点】/【思路】提示行，再按 （1）/第一步/Step 标记 → 空行 →
 * 「显示公式块跟随文字行」的换行分组 三级降级切分；少于 2 步时不做渐进展开。
 */
function splitMathSteps(text) {
  const src = String(text || '').trim();
  let hint = '';
  const displayMath = [];
  const hm = src.match(/^【(?:考点|思路|分析)】[^\n]*/);
  if (hm) hint = hm[0];
  let body = (hm ? src.slice(hm[0].length).trim() : src).replace(/(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\])/g, block => {
    displayMath.push(block);
    return `\uE000${displayMath.length - 1}\uE000`;
  });
  let parts = body.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  if (parts.length < 2) {
    const marked = body.split(/(?=（[1-9一二三四五六]）)|(?=第[一二三四五六1-9]步)|(?=Step\s*[1-9])/i)
      .map(s => s.trim()).filter(Boolean);
    if (marked.length >= 2) parts = marked;
  }
  if (parts.length < 2) {
    const lines = body.split(/\n/).map(s => s.trim()).filter(Boolean);
    const groups = [];
    for (const line of lines) {
      const cur = groups[groups.length - 1];
      const lastLine = cur ? cur[cur.length - 1] : '';
      if (/^(?:\$\$|\uE000)/.test(line) && cur && !/^(?:\$\$|\uE000)/.test(lastLine)) groups.push([line]);
      else if (cur) cur.push(line);
      else groups.push([line]);
    }
    parts = groups.map(g => g.join('\n'));
  }
  return { hint, steps: parts.filter(Boolean).map(part => part.replace(/\uE000(\d+)\uE000/g, (_, index) => displayMath[index])) };
}

export async function mountQuizModule(rootEl, hooks = {}) {
  const assetsBase = hooks.assetsBase || new URL('assets/', import.meta.url).href;
  const apiBase = (hooks.apiBase || '').replace(/\/$/, '');
  ensureCss();
  rootEl.classList.add('quiz-root');
  rootEl.textContent = '';
  rootEl.append(h('div', { class: 'qz-loading' }, h('span', { class: 'qz-spin' }), '题库加载中…'));

  const store = createQuizStore({ assetsBase, readCachedJson: hooks.readCachedJson });
  try {
    await Promise.all([store.init(), ensureKatex(assetsBase)]);
  } catch (err) {
    rootEl.textContent = '';
    rootEl.append(h('div', { class: 'qz-empty' },
      h('div', { class: 'big', text: '◈' }),
      h('p', { text: '题库加载失败：' + err.message }),
      h('p', { text: '请检查网络后重试；已下载的离线题库可在「题库包」资源包中心管理。' })));
    return { destroy() { rootEl.textContent = ''; }, store };
  }

  /* ---------- 视图状态（subview 驱动 4 独立子界面路由） ---------- */
  const S = {
    subview: 'hub',        // hub | drill | mistakes | insights | exam
    bankId: store.prefs.bankId,
    filters: { ...store.prefs.filters },
    order: store.prefs.order === 'random' ? 'random' : 'seq',
    seed: store.prefs.seed || 1,
    list: [], idx: 0,
    pending: [],
    hints: new Map(),
    sheetOpen: false,
    split: null,           // { key, passage, shell, leftCard, body, rightCol, countChip, hlBtn, clearBtn, collapseBtn, qBadge }
    mode: 'practice',      // practice | exam | report
    reviewUids: null,      // 「本卷逐题复盘」题目 uid 序列
    drillUids: null,       // 跨题库错题 / 收藏专刷的显式 uid 序列
    drillReturn: 'hub',    // 沉浸页返回目标：hub | mistakes | insights | exam
    listMode: 'mistakes',  // mistakes 子界面：mistakes | favorites
    mistakeFilter: { bank: '', cause: '' },
    mistakeList: [],       // 当前错题本 / 收藏夹筛选后的题目（打印 / 导出 / 专刷共用）
    insightsBank: '',
    filtersOpen: false,
    archiveYear: '',       // 历届真题年份快速筛选（'' = 全部）
    stepReveal: new Map()  // 数学分步解析：uid ->已展开步数
  };
  const hlStorage = typeof localStorage !== 'undefined' ? localStorage : null;
  const hlData = loadHighlights(hlStorage);
  const passageScroll = new Map();
  let pendingSel = [];
  let locateRange = null;
  let locateTimer = null;
  let hlSeq = 0;
  const openModals = [];
  const current = () => S.list[S.idx] || null;
  const currentUid = () => current()?.uid || null;
  const bank = () => store.getBank(S.bankId);

  /* ---------- 骨架：4 子界面各自单顶栏，零 3 层套娃 ---------- */
  const btnAi = h('button', { class: 'qz-btn qz-hub-act', title: '从粘贴的讲义 / 复习卡生成练习题（需模型配置）', onclick: openGenerateModal }, '✦ AI 出题');
  const btnImport = h('button', { class: 'qz-btn qz-hub-act', title: '导入自定义题库（JSON / 文本 / 代码算法题）', onclick: openImportModal }, '⇧ 导入题库');
  const btnPacks = h('button', { class: 'qz-btn qz-hub-act', title: '资源包与知识库中心：海量题库在线按需 / 可选离线下载', onclick: () => hooks.onOpenPackHub?.() }, '资源包中心');
  const btnSheet = h('button', { class: 'qz-btn', title: '答题卡：总览作答状态，点击跳题', onclick: () => toggleSheet() }, '▦ 答题卡');
  const pad = mountScratchpad({
    onChange: () => { syncPadButtons(); syncCompare(); },
    onLearnWithDraft: info => learnWithDraft(info),
    getLlmConfig: () => hooks.getLlmConfig?.('vision') || null,
    getQuestionInfo: uid => {
      const q = store.getQuestion(uid);
      if (!q) return null;
      const rec = store.getRecord(uid);
      return { stem: q.stem, chapter: q.chapter || '', type: KIND_LABEL[q.kind] || q.kind || '', draft: rec?.draft || '' };
    }
  });
  const btnPad = h('button', { class: 'qz-btn pad', title: '手写草稿纸：多页翻页 · 按题号独立记忆（快捷键 D）', onclick: () => togglePad() }, '✎ 草稿纸 (D)');
  const restoreInput = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none', onchange: onRestoreFile });

  /* 界面①③④共用单行顶栏（≤48px）：左分段切换 + 右轻量动作 */
  const segBadgeM = h('span', { class: 'qz-seg-badge', style: 'display:none' });
  const segBadgeF = h('span', { class: 'qz-seg-badge', style: 'display:none' });
  const btnSegHub = h('button', { class: 'qz-seg', role: 'tab', onclick: () => setSubview('hub') }, '题库书架');
  const btnSegMistakes = h('button', { class: 'qz-seg', role: 'tab', onclick: () => openMistakes('mistakes') }, '错题本', segBadgeM);
  const btnSegFav = h('button', { class: 'qz-seg', role: 'tab', onclick: () => openMistakes('favorites') }, '收藏夹', segBadgeF);
  const btnSegInsights = h('button', { class: 'qz-seg', role: 'tab', onclick: () => setSubview('insights') }, '学情分析');
  const hubSeg = h('div', { class: 'qz-hubseg', role: 'tablist', 'aria-label': '刷题子界面' }, btnSegHub, btnSegMistakes, btnSegFav, btnSegInsights);
  const moreMenu = h('div', { class: 'qz-more-menu', role: 'menu', style: 'display:none' },
    h('button', { class: 'qz-btn', role: 'menuitem', title: '打开错题本，生成可打印错题复盘卷（打印 / 另存 PDF / 离线 HTML）', onclick: () => { setMoreMenu(false); openMistakes('mistakes'); } }, '⎙ 打印错题复盘单'),
    h('button', { class: 'qz-btn', role: 'menuitem', title: '导出做题进度、错题本、收藏夹与自定义题库', onclick: () => { setMoreMenu(false); exportData(); } }, '⇩ 导出数据'),
    h('button', { class: 'qz-btn', role: 'menuitem', title: '从导出的 JSON 恢复数据', onclick: () => { setMoreMenu(false); restoreInput.click(); } }, '⇪ 导入数据'));
  const morePortal = h('div', { class: 'quiz-root qz-menu-portal' }, moreMenu);
  const btnMore = h('button', { class: 'qz-btn qz-hub-act', title: '数据导出 / 导入', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => setMoreMenu(moreMenu.style.display === 'none') }, '⋯ 数据');
  const moreWrap = h('div', { class: 'qz-more' }, btnMore);
  function positionMoreMenu() {
    const anchor = btnMore.getBoundingClientRect();
    const menu = moreMenu.getBoundingClientRect();
    const gap = 6, edge = 8;
    const left = Math.max(edge, Math.min(anchor.right - menu.width, window.innerWidth - menu.width - edge));
    const below = anchor.bottom + gap;
    const top = below + menu.height <= window.innerHeight - edge
      ? below
      : Math.max(edge, anchor.top - menu.height - gap);
    moreMenu.style.left = `${Math.round(left)}px`;
    moreMenu.style.top = `${Math.round(top)}px`;
  }
  function setMoreMenu(open) {
    moreMenu.style.display = open ? '' : 'none';
    btnMore.setAttribute('aria-expanded', String(open));
    if (open) positionMoreMenu();
  }
  const onMoreOutside = e => { if (!moreWrap.contains(e.target) && !moreMenu.contains(e.target)) setMoreMenu(false); };
  const onMoreLayout = () => { if (moreMenu.style.display !== 'none') positionMoreMenu(); };
  document.addEventListener('mousedown', onMoreOutside);
  document.addEventListener('scroll', onMoreLayout, true);
  window.addEventListener('resize', onMoreLayout);
  const hubBar = h('div', { class: 'qz-hubbar' },
    hubSeg,
    h('span', { class: 'qz-mode-sp' }),
    btnPacks, btnImport, btnAi, moreWrap);
  const segInk = createTabInk(hubBar, 'qz-seg-ink',
    () => [btnSegHub, btnSegMistakes, btnSegFav, btnSegInsights].find(b => b.classList.contains('on')));

  const shelfWrap = h('div', { class: 'qz-shelf-wrap', 'aria-label': '题库书架大厅' });
  const mistakesWrap = h('section', { class: 'qz-mistakes', 'aria-label': '错题本与收藏专刷' });
  const insightsPage = h('section', { class: 'qz-insights-page', 'aria-label': '学情诊断' });
  const examConfigWrap = h('section', { class: 'qz-exam-config', 'aria-label': '限时模考发卷配置' });

  /* 界面② 沉浸做题页：唯一 44px 顶部导航条 */
  const btnBack = h('button', { class: 'qz-btn qz-back', onclick: exitDrill }, '← 返回书架');
  const drillBankName = h('span', { class: 'qz-drill-bank' });
  const drillPos = h('span', { class: 'qz-drill-pos' });
  const drillFill = h('span', { class: 'qz-fill' });
  const drillProg = h('span', { class: 'qz-drill-prog' }, drillPos, h('span', { class: 'qz-track mini' }, drillFill));
  const archiveSel = h('select', { class: 'qz-select qz-archive-select', 'aria-label': '选择历届四级真题考期', onchange: onArchiveChange });
  const archiveInfo = h('span', { class: 'qz-archive-info' });
  const archiveLbl = h('span', { class: 'qz-archive-lbl' });
  const archiveInline = h('span', { class: 'qz-archive-inline', style: 'display:none' }, archiveLbl, archiveSel, archiveInfo);
  const filterBadge = h('span', { class: 'qz-filter-badge', style: 'display:none' });
  const btnFilter = h('button', { class: 'qz-btn qz-filter-toggle', title: '展开 / 收起筛选：套卷 · 章节 · 题型 · 状态 · 搜索', onclick: () => toggleFilters() },
    '⌕ 筛选', h('span', { class: 'qz-filter-caret', text: '⌄' }), filterBadge);
  const btnFavNav = h('button', { class: 'qz-btn qz-favnav', title: '收藏 / 取消收藏当前题目', onclick: toggleFavCurrent }, '☆ 收藏');
  const drillNav = h('nav', { class: 'qz-drillnav', 'aria-label': '沉浸做题导航' },
    btnBack, drillBankName, drillProg, archiveInline,
    h('span', { class: 'qz-mode-sp' }),
    btnFilter, btnPad, btnSheet, btnFavNav);

  const examTitle = h('span', { class: 't' });
  const examClock = h('span', { class: 'qz-exam-clock', role: 'timer', 'aria-label': '剩余时间' });
  const examProg = h('span', { class: 'qz-chip info' });
  const examFlagChip = h('span', { class: 'qz-chip warn' });
  const btnFlag = h('button', { class: 'qz-btn warn', title: '标记本题存疑，答题卡可快速回看（快捷键 F）', onclick: flagCurrent }, '⚑ 存疑');
  const btnExamPad = h('button', { class: 'qz-btn pad', title: '手写草稿纸：多页翻页 · 按题号独立记忆（快捷键 D）', onclick: () => togglePad() }, '✎ 草稿纸');
  const btnExamSheet = h('button', { class: 'qz-btn', onclick: () => toggleSheet() }, '▦ 答题卡');
  const btnSubmit = h('button', { class: 'qz-btn primary', onclick: () => confirmSubmit() }, '⇧ 交卷');
  const examBar = h('div', { class: 'qz-exambar', style: 'display:none' },
    h('div', { class: 'qz-exam-id' }, h('span', { class: 'ico', text: '◷' }), examTitle),
    examClock, examProg, examFlagChip,
    h('span', { class: 'qz-mode-sp' }),
    btnFlag, btnExamPad, btnExamSheet, btnSubmit);

  const resumeClock = h('span', { class: 'qz-exam-clock small' });
  const examResumeBar = h('div', { class: 'qz-resumebar', style: 'display:none' },
    h('span', { class: 'lbl', text: '◷ 模考进行中' }), resumeClock,
    h('span', { class: 'sub', text: '倒计时继续 · 已答与存疑自动保存' }),
    h('span', { class: 'qz-mode-sp' }),
    h('button', { class: 'qz-btn tiny primary', onclick: () => enterExam() }, '返回模考'),
    h('button', { class: 'qz-btn tiny bad', onclick: abandonExam }, '放弃'));

  const reviewInfo = h('span', { class: 'qz-drill-info' });
  const reviewBackBtn = h('button', { class: 'qz-btn tiny info', onclick: backToReport }, '▤ 返回成绩单');
  const reviewBar = h('div', { class: 'qz-reviewbar', style: 'display:none' },
    h('span', { class: 'lbl', text: '▤ 本卷逐题复盘' }), reviewInfo,
    reviewBackBtn,
    h('button', { class: 'qz-btn tiny ghost', onclick: exitReview }, '✕ 退出复盘'));

  const selPaper = h('select', { class: 'qz-select', 'aria-label': '按套卷筛选', onchange: onFilterChange });
  const selChapter = h('select', { class: 'qz-select', 'aria-label': '按章节筛选', onchange: onFilterChange });
  const selType = h('select', { class: 'qz-select', 'aria-label': '按题型筛选', onchange: onFilterChange });
  const selStatus = h('select', { class: 'qz-select', 'aria-label': '按掌握状态筛选', onchange: onFilterChange },
    ...[['all', '全部状态'], ['todo', '未做'], ['unsure', '不会 / 答错'], ['know', '已掌握'], ['mistakes', '仅错题'], ['favorites', '仅收藏']]
      .map(([v, t]) => h('option', { value: v, text: t })));
  const searchInput = h('input', { class: 'qz-input', type: 'search', placeholder: '搜索题干 / 章节 / 出处…', 'aria-label': '搜索题目' });
  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      S.filters.search = searchInput.value.trim();
      store.savePrefs({ filters: S.filters });
      computeList(currentUid()); renderCard(); renderDock(); syncFilterBadge();
    }, 220);
  });
  const orderSeq = h('button', { onclick: () => setOrder('seq') }, '顺序');
  const orderRandom = h('button', { onclick: () => setOrder('random') }, '随机');
  const btnReshuffle = h('button', { class: 'qz-btn tiny ghost', title: '重新洗牌', onclick: reshuffle }, '↺ 洗牌');
  const causeSel = h('select', { class: 'qz-select', 'aria-label': '按错因标签二次筛选', onchange: () => {
    S.filters.cause = causeSel.value;
    store.savePrefs({ filters: S.filters });
    computeList(null); renderCard(); renderDock(); renderStats(); syncFilterBadge();
  } },
    h('option', { value: '', text: '全部错因' }),
    ...CAUSE_TAGS.map(t => h('option', { value: t, text: t })),
    h('option', { value: 'none', text: '未标注错因' }));
  const filtersRow = h('div', { class: 'qz-filters' },
    selPaper, selChapter, selType, selStatus, causeSel, searchInput,
    h('div', { class: 'qz-order' }, orderSeq, orderRandom), btnReshuffle);
  /* 历届真题年份快速筛选（仅四六级家族，筛选展开时可见） */
  const ARCHIVE_YEAR_OPTS = [['', '全部'], ['2026', '2026'], ['2025', '2025'], ['2024', '2024'], ['2023', '2023'], ['2022', '2022'], ['2021', '2021'], ['2020', '2020'], ['2019-2015', '2019–2015']];
  const archiveYearRow = h('div', { class: 'qz-archive-years', role: 'group', 'aria-label': '按年份筛选历届真题', style: 'display:none' });
  const filtersWrap = h('div', { class: 'qz-filters-wrap', style: 'display:none' }, filtersRow, archiveYearRow);

  const cardWrap = h('main', {});
  const dockPos = h('span', { class: 'qz-pos' });
  const jumpInput = h('input', { class: 'qz-input qz-jump', type: 'number', min: '1', 'aria-label': '跳转到题号', onchange: onJump, onkeydown: e => { if (e.key === 'Enter') onJump(); } });
  const btnPrev = h('button', { class: 'qz-btn nav', 'aria-label': '上一题', onclick: () => step(-1) }, '‹');
  const btnNext = h('button', { class: 'qz-btn nav', 'aria-label': '下一题', onclick: () => step(1) }, '›');
  const dock = h('nav', { class: 'qz-dock' },
    btnPrev, dockPos, jumpInput, btnNext,
    h('span', { class: 'qz-kbd-hint' }, h('span', { class: 'qz-kbd', text: '←' }), ' ', h('span', { class: 'qz-kbd', text: '→' }), ' 切题 · ', h('span', { class: 'qz-kbd', text: 'A–C·E–O' }), ' 选项 · ', h('span', { class: 'qz-kbd', text: 'D' }), ' 草稿纸'));

  const sheetGrid = h('div', { class: 'qz-sheet-grid' });
  const sheetLegend = h('div', { class: 'qz-sheet-legend' });
  const sheetScrim = h('div', { class: 'qz-sheet-scrim', onclick: () => toggleSheet(false) });
  const sheet = h('aside', { class: 'qz-sheet', 'aria-label': '答题卡' },
    h('div', { class: 'qz-sheet-head' },
      h('h3', { text: '答题卡' }),
      h('span', { class: 'qz-chip', id: 'qz-sheet-count' }),
      h('button', { class: 'qz-btn tiny ghost', onclick: () => toggleSheet(false) }, '✕ 关闭')),
    sheetLegend,
    sheetGrid);

  const toasts = h('div', { class: 'qz-toasts', 'aria-live': 'polite' });

  rootEl.textContent = '';
  rootEl.append(hubBar, shelfWrap, mistakesWrap, insightsPage, examConfigWrap, drillNav, filtersWrap, examBar, examResumeBar, reviewBar, cardWrap, dock, sheetScrim, sheet, toasts, restoreInput);
  document.body.append(morePortal);

  /* ---------- 反馈组件 ---------- */
  function toast(msg, type = 'info', ms = 2600) {
    while (toasts.children.length >= 3) toasts.firstElementChild.remove();
    const t = h('div', { class: 'qz-toast ' + type, text: msg });
    toasts.append(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, ms);
  }

  function openModal({ title, body, foot }) {
    const scrim = h('div', { class: 'qz-modal-scrim' });
    const close = () => {
      const i = openModals.indexOf(handle);
      if (i >= 0) openModals.splice(i, 1);
      scrim.remove();
    };
    const modal = h('div', { class: 'qz-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'qz-modal-head' },
        h('h3', { text: title }),
        h('button', { class: 'qz-btn tiny ghost', 'aria-label': '关闭', onclick: close }, '✕')),
      h('div', { class: 'qz-modal-body' }, ...(Array.isArray(body) ? body : [body])),
      foot ? h('div', { class: 'qz-modal-foot' }, ...(Array.isArray(foot) ? foot : [foot])) : null);
    scrim.append(modal);
    scrim.addEventListener('mousedown', e => { if (e.target === scrim) close(); });
    rootEl.append(scrim);
    const handle = { close, scrim };
    openModals.push(handle);
    return handle;
  }

  function confirmModal(message, onYes, yesLabel = '确认') {
    const m = openModal({
      title: '请确认',
      body: h('div', { class: 'qz-notice', text: message }),
      foot: [
        h('button', { class: 'qz-btn', onclick: () => m.close() }, '取消'),
        h('button', { class: 'qz-btn bad', onclick: () => { m.close(); onYes(); } }, yesLabel)
      ]
    });
    return m;
  }

  /* ---------- 列表与筛选 ---------- */
  function computeList(keepUid) {
    const ex = exam();
    if (S.mode === 'exam' && ex) {
      S.list = ex.uids.map(store.getQuestion).filter(Boolean);
      S.idx = Math.min(Math.max(ex.idx || 0, 0), Math.max(0, S.list.length - 1));
    } else if (S.reviewUids) {
      S.list = S.reviewUids.map(store.getQuestion).filter(Boolean);
      let at = keepUid ? S.list.findIndex(q => q.uid === keepUid) : -1;
      if (at < 0) at = Math.min(S.idx, S.list.length - 1);
      S.idx = Math.max(0, at);
    } else if (S.drillUids) {
      S.list = S.drillUids.map(store.getQuestion).filter(Boolean);
      let at = keepUid ? S.list.findIndex(q => q.uid === keepUid) : -1;
      if (at < 0) at = Math.min(S.idx, S.list.length - 1);
      S.idx = Math.max(0, at);
    } else {
      S.list = store.selectQuestions(S.bankId, S.filters, S.order, S.seed);
      let at = keepUid ? S.list.findIndex(q => q.uid === keepUid) : -1;
      if (at < 0) at = Math.min(S.idx, S.list.length - 1);
      S.idx = Math.max(0, at);
    }
    S.pending = [];
    store.savePrefs({ last: { [S.bankId]: currentUid() } });
  }

  function fillSelect(sel, pairs, label, keep) {
    sel.textContent = '';
    sel.append(h('option', { value: '', text: label }));
    for (const [v, t] of pairs) sel.append(h('option', { value: v, text: t }));
    sel.value = pairs.some(([v]) => v === keep) ? keep : '';
  }

  function rebuildFilterOptions() {
    const qs = bank()?.questions || [];
    const papers = [...new Set(qs.map(q => q.paper).filter(Boolean))];
    fillSelect(selPaper, papers.map(p => [p, p]), '全部套卷', S.filters.paper);
    const chMap = new Map();
    qs.forEach(q => { if (!chMap.has(q.chapter)) chMap.set(q.chapter, q.chapterNo ?? 99); });
    const chs = [...chMap.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0], 'zh'));
    fillSelect(selChapter, chs.map(([c]) => [c, c]), '全部章节', S.filters.chapter);

    selType.textContent = '';
    selType.append(h('option', { value: '', text: '全部题型' }));
    const kinds = [...new Set(qs.map(q => q.kind))];
    const g1 = h('optgroup', { label: '作答方式' });
    kinds.forEach(k => g1.append(h('option', { value: 'kind:' + k, text: KIND_LABEL[k] })));
    selType.append(g1);
    const tys = [...new Set(qs.map(q => q.type).filter(t => t && !Object.values(KIND_LABEL).includes(t)))].sort((a, b) => a.localeCompare(b, 'zh'));
    if (tys.length) {
      const g2 = h('optgroup', { label: '具体题型' });
      tys.forEach(t => g2.append(h('option', { value: 'ty:' + t, text: t })));
      selType.append(g2);
    }
    selType.value = [...selType.options].some(o => o.value === S.filters.type) ? S.filters.type : '';
    S.filters.type = selType.value;
    selStatus.value = S.filters.status || 'all';
    searchInput.value = S.filters.search || '';
    causeSel.value = [...causeSel.options].some(o => o.value === (S.filters.cause || '')) ? (S.filters.cause || '') : '';
    syncFilterBadge();
  }

  function activeFilterCount() {
    const f = S.filters;
    return [f.paper, f.chapter, f.type, f.search, f.cause].filter(Boolean).length + (f.status && f.status !== 'all' ? 1 : 0);
  }

  function syncFilterBadge() {
    const n = activeFilterCount();
    filterBadge.style.display = n ? '' : 'none';
    filterBadge.textContent = String(n);
    btnFilter.classList.toggle('on', n >0 || S.filtersOpen);
    btnFilter.classList.toggle('open', S.filtersOpen);
  }

  function toggleFilters(force) {
    S.filtersOpen = force == null ? !S.filtersOpen : force;
    filtersWrap.style.display = S.subview === 'drill' && S.filtersOpen ? '' : 'none';
    syncFilterBadge();
    syncArchiveUI();
  }

  function onFilterChange() {
    S.filters = { ...S.filters, paper: selPaper.value, chapter: selChapter.value, type: selType.value, status: selStatus.value };
    S.reviewUids = null;
    S.drillUids = null;
    store.savePrefs({ filters: S.filters });
    computeList(currentUid());
    renderCard(); renderDock(); renderStats(); syncDrillNav();
  }

  /* ---------- 子界面路由：hub / drill / mistakes / insights / exam ---------- */
  function scrollViewTop() {
    const scroller = rootEl.closest('.module-scroll');
    if (scroller) scroller.scrollTop = 0;
    else if (typeof window !== 'undefined' && window.scrollTo) window.scrollTo({ top: 0, behavior: 'auto' });
  }

  /* 横向页签（题库书架 / 错题本 / 收藏夹 / 学情分析）：切换时整块内容横向滑过 */
  const SEG_ORDER = ['hub', 'mistakes', 'favorites', 'insights'];
  const segKey = (sv = S.subview, mode = S.listMode) => sv === 'mistakes'
    ? (mode === 'favorites' ? 'favorites' : 'mistakes')
    : sv;
  const segPanel = key => (key === 'hub' ? shelfWrap : key === 'insights' ? insightsPage : mistakesWrap);

  function slideFromSeg(fromKey, toKey) {
    const from = SEG_ORDER.indexOf(fromKey);
    const to = SEG_ORDER.indexOf(toKey);
    if (from < 0 || to < 0 || from === to) return;
    slideTabPanels(rootEl, segPanel(fromKey), segPanel(toKey), to > from ? 1 : -1);
  }

  function setSubview(sv) {
    const fromKey = segKey();
    S.subview = sv;
    if (sv !== 'drill') { S.drillUids = null; S.reviewUids = null; }
    syncViewUI();
    renderCard(); renderDock();
    scrollViewTop();
    slideFromSeg(fromKey, segKey(sv));
  }

  function openMistakes(mode) {
    const fromKey = segKey();
    S.listMode = mode;
    S.subview = 'mistakes';
    syncViewUI();
    renderCard(); renderDock();
    scrollViewTop();
    slideFromSeg(fromKey, segKey('mistakes', mode));
  }

  /** 进入沉浸做题页：按需懒加载题库，精准落位到指定题目 / 筛选 */
  async function enterDrill(bankId, opts = {}) {
    const target = store.getBank(bankId);
    if (target?.official && !target.loaded) {
      try { await store.loadOfficialBank(bankId); }
      catch (e) { toast('题库加载失败：' + e.message, 'bad', 3600); return false; }
    }
    S.bankId = bankId;
    S.mode = 'practice';
    S.subview = 'drill';
    S.drillReturn = opts.return || 'hub';
    S.reviewUids = null;
    S.drillUids = opts.uids || null;
    S.filters = opts.filters || { paper: '', chapter: '', type: '', status: 'all', search: '', cause: '' };
    store.savePrefs({ bankId, filters: S.filters });
    rebuildFilterOptions();
    S.idx = 0;
    computeList(opts.uid || store.prefs.last[bankId] || null);
    if (opts.uid) {
      const i = S.list.findIndex(q => q.uid === opts.uid);
      if (i >= 0) S.idx = i;
    }
    syncViewUI(); renderCard(); renderDock();
    scrollCardTop();
    return true;
  }

  /** 跨题库错题 / 收藏专刷：显式 uid 序列沉浸页 */
  function drillUidList(uids, uid, returnTo) {
    const q = store.getQuestion(uid);
    if (!q || !uids.length) return;
    S.drillUids = [...uids];
    S.bankId = q.bankId;
    S.mode = 'practice';
    S.subview = 'drill';
    S.drillReturn = returnTo;
    S.reviewUids = null;
    S.filters = { paper: '', chapter: '', type: '', status: 'all', search: '', cause: '' };
    computeList(uid);
    syncViewUI(); renderCard(); renderDock();
    scrollCardTop();
  }

  function exitDrill() {
    const ret = S.drillReturn;
    S.drillUids = null;
    S.reviewUids = null;
    if (ret === 'exam') { S.subview = 'exam'; S.mode = 'report'; }
    else if (ret === 'mistakes') S.subview = 'mistakes';
    else if (ret === 'insights') S.subview = 'insights';
    else S.subview = 'hub';
    syncViewUI(); renderCard(); renderDock();
    scrollViewTop();
  }

  function backToReport() {
    S.reviewUids = null;
    S.drillUids = null;
    S.subview = 'exam';
    S.mode = 'report';
    syncViewUI(); renderCard(); renderDock();
    scrollViewTop();
  }

  function toggleFavCurrent() {
    const uid = currentUid();
    if (!uid) { toast('当前没有题目', 'warn'); return; }
    const on = store.toggleFavorite(uid);
    toast(on ? '已加入收藏夹 ★' : '已取消收藏', on ? 'warn' : 'info', 1500);
    syncDrillNav();
    renderCard();
  }

  /** 题库切换（考期下拉 / 导入后开刷）：保持当前子界面语境 */
  async function switchBank(id) {
    if (S.bankId === id && S.subview === 'drill') return;
    const ret = S.subview === 'drill' ? S.drillReturn : 'hub';
    await enterDrill(id, { return: ret });
  }

  function setOrder(order) {
    if (S.order === order) return;
    S.order = order;
    if (order === 'random') S.seed = (Math.random() * 2 ** 31) | 0;
    store.savePrefs({ order: S.order, seed: S.seed });
    computeList(currentUid());
    renderCard(); renderDock(); syncOrder();
    toast(order === 'random' ? '已切换为随机刷题' : '已切换为顺序刷题', 'info', 1600);
  }

  function reshuffle() {
    S.seed = (Math.random() * 2 ** 31) | 0;
    store.savePrefs({ seed: S.seed });
    computeList(null);
    renderCard(); renderDock();
    toast('已重新洗牌', 'info', 1400);
  }

  function syncOrder() {
    orderSeq.classList.toggle('on', S.order === 'seq');
    orderRandom.classList.toggle('on', S.order === 'random');
    btnReshuffle.style.display = S.order === 'random' ? '' : 'none';
  }

  /* ---------- 历届真题：年份筛选 + 考期下拉 + 毫秒懒加载 ---------- */
  const archiveYearMatch = (e, y) => !y || (y === '2019-2015' ? e.year <= 2019 : String(e.year) === y);

  function renderArchiveYears() {
    archiveYearRow.textContent = '';
    for (const [v, label] of ARCHIVE_YEAR_OPTS) {
      archiveYearRow.append(h('button', {
        class: 'qz-archive-year' + (S.archiveYear === v ? ' on' : ''),
        'aria-pressed': S.archiveYear === v ? 'true' : 'false',
        onclick: () => { S.archiveYear = v; renderArchiveYears(); rebuildArchiveOptions(); }
      }, label));
    }
  }

  function rebuildArchiveOptions() {
    const idx = store.archiveIndex;
    const cur = bank()?.archive ? S.bankId : '';
    const filtered = idx.filter(e => archiveYearMatch(e, S.archiveYear));
    archiveSel.textContent = '';
    archiveSel.append(h('option', { value: '', text: '精选原创合集 · 60 题' }));
    const appendGroup = (label, entries) => {
      if (!entries.length) return;
      const g = h('optgroup', { label });
      for (const e of entries) g.append(h('option', { value: e.id, text: `${e.source}（${e.questionCount} 题）` }));
      archiveSel.append(g);
    };
    if (cur && !filtered.some(e => e.id === cur)) appendGroup('当前考期', idx.filter(e => e.id === cur));
    for (const y of [...new Set(filtered.map(e => e.year))]) {
      appendGroup(`${y} 年`, filtered.filter(e => e.year === y));
    }
    archiveSel.value = cur;
  }

  function syncArchiveUI() {
    const cetFamily = S.bankId === 'cet-english' || !!bank()?.archive;
    const on = S.subview === 'drill' && !S.drillUids && !S.reviewUids && cetFamily && store.archiveIndex.length >0;
    archiveInline.style.display = on ? '' : 'none';
    archiveYearRow.style.display = on && S.filtersOpen ? '' : 'none';
    if (!on) return;
    archiveLbl.textContent = `历年真题 · ${store.archiveIndex.length} 套`;
    renderArchiveYears();
    rebuildArchiveOptions();
    const meta = store.archiveIndex.find(e => e.id === S.bankId);
    archiveInfo.textContent = meta
      ? `听力 ${meta.listeningCount} · 选词 ${meta.clozeCount} · 匹配 ${meta.matchCount} · 阅读 ${meta.readingCount}`
      : '按年份 / 考期挑卷开刷';
  }

  async function onArchiveChange() {
    const id = archiveSel.value;
    if (!id) { switchBank('cet-english'); return; }
    if (S.bankId === id) return;
    archiveSel.disabled = true;
    try {
      const b = await store.loadArchiveSet(id);
      switchBank(id);
      toast(`已加载「${b.name}」全卷 ${b.questions.length} 题`, 'ok', 2200);
    } catch (e) {
      toast('真题加载失败：' + e.message, 'bad', 3600);
      rebuildArchiveOptions();
    } finally {
      archiveSel.disabled = false;
    }
  }

  /* ---------- 界面① · 题库书架大厅 ---------- */
  const layoutOf = q => q.layout || store.getBank(q.bankId)?.layout || (q.kind === 'code' ? 'code' : 'objective');
  const bankLayout = b => b.layout || (b.loaded && b.questions.length && b.questions.every(q => q.kind === 'code') ? 'code' : 'objective');

  function shelfCard(b) {
    const st = store.stats(b.id);
    const count = b.loaded ? b.questions.length : (b.count ?? 0);
    const layout = bankLayout(b);
    const isCet = b.id === 'cet-english' && store.archiveIndex.length >0;
    const status = h('span', {
      class: 'qz-shelf-status',
      'data-offline-id': b.official ? b.id : b.external ? 'external' : 'custom',
      text: b.official || b.external ? '在线按需' : '已离线'
    });
    const layoutGlyph = { math: '∑', code: '</>', reading: 'Aa', objective: '◎' }[layout] || '◎';
    const card = h('article', {
      class: 'qz-shelf-card',
      'data-bank-id': b.id,
      'data-layout': layout,
      onclick: e => { if (!e.target.closest('button')) void enterDrill(b.id); }
    },
      h('div', { class: 'qz-shelf-top' },
        h('span', { class: 'qz-shelf-badge', 'data-layout': layout },
          h('span', { class: 'qz-shelf-glyph', 'aria-hidden': 'true', text: layoutGlyph }),
          h('span', { class: 'qz-shelf-layout', text: LAYOUT_LABEL[layout] || '客观概念' })),
        status),
      h('h3', { class: 'qz-shelf-name', text: b.name }),
      h('p', { class: 'qz-shelf-meta', text: `${count} 题` + (isCet ? ` · 2015–2026 共 ${store.archiveIndex.length} 套真题` : '') }),
      h('div', { class: 'qz-shelf-prog' },
        h('span', { class: 'qz-track' }, h('span', { class: 'qz-fill', style: `width:${st.total ? Math.round(st.done / st.total * 100) : 0}%` })),
        h('span', { class: 'qz-shelf-nums', text: `已做 ${st.done}/${st.total} · 正确率 ${st.accuracy == null ? '—' : Math.round(st.accuracy * 100) + '%'}` })),
      h('div', { class: 'qz-shelf-actions' },
        h('button', { class: 'qz-btn qz-shelf-go', onclick: () => void enterDrill(b.id) }, '开始刷题 →'),
        h('button', { class: 'qz-btn ghost qz-shelf-exam', onclick: () => void enterExam(b.id) }, '限时模考')));
    if (!b.builtin && !b.external) {
      card.append(h('button', {
        class: 'qz-shelf-del', title: '删除该自定义题库', text: '✕',
        onclick: () => confirmModal(`删除自定义题库「${b.name}」？其做题记录与收藏将一并清除。`, () => {
          store.deleteBank(b.id);
          toast('已删除题库「' + b.name + '」', 'info');
        }, '删除')
      }));
    }
    return card;
  }

  let shelfToken = 0;
  async function syncShelfOffline() {
    const token = ++shelfToken;
    let keys = [];
    if (typeof hooks.getOfflineKeys === 'function') {
      try { keys = await hooks.getOfflineKeys(); } catch { /* 离线状态不可用时按在线按需展示 */ }
    }
    if (token !== shelfToken) return;
    const set = new Set(keys);
    shelfWrap.querySelectorAll('[data-offline-id]').forEach(el => {
      const id = el.dataset.offlineId;
      const offline = id === 'custom' || set.has('quiz:' + id)
        || (id === 'cet-english' && [...set].some(k => k.startsWith('quiz:cet4-')));
      el.textContent = offline ? '已离线' : '在线按需';
      el.classList.toggle('on', offline);
    });
  }

  function renderShelf() {
    shelfWrap.textContent = '';
    const grid = h('div', { class: 'qz-shelf' });
    const hidden = new Set(store.hiddenBanks);
    for (const b of store.banks) {
      if (b.archive) continue;   // 历届套卷并入四六级书架卡，按考期下拉挑卷
      if (b.official && hidden.has(b.id)) continue;
      grid.append(shelfCard(b));
    }
    grid.append(h('button', {
      class: 'qz-shelf-add',
      onclick: () => hooks.onOpenPackHub?.()
    }, h('b', { text: '＋ 添加 / 管理更多题库' }), h('span', { text: '资源包中心或连接自有服务器' })));
    shelfWrap.append(grid);
    void syncShelfOffline();
  }

  /** 顶栏计数徽标 + 书架进度 + 沉浸导航进度（原统计条职责拆分到各子界面） */
  function renderStats() {
    const m = store.mistakeUids().length;
    const f = store.favoriteUids().length;
    segBadgeM.textContent = String(m);
    segBadgeM.style.display = m ? '' : 'none';
    segBadgeF.textContent = String(f);
    segBadgeF.style.display = f ? '' : 'none';
    if (S.subview === 'hub') renderShelf();
    syncDrillNav();
  }

  function syncDrillNav() {
    if (S.subview !== 'drill') return;
    const b = store.getBank(S.bankId);
    btnBack.textContent = { hub: '← 返回书架', mistakes: '← 返回错题本', insights: '← 返回学情', exam: '← 返回成绩单' }[S.drillReturn] || '← 返回书架';
    drillBankName.textContent = S.drillUids
      ? `${S.listMode === 'favorites' ? '收藏夹专刷' : '错题专刷'} · ${b?.name || ''}`
      : (b?.name || '');
    drillPos.textContent = S.list.length ? `${S.idx + 1} / ${S.list.length}` : '0 / 0';
    drillFill.style.width = S.list.length ? ((S.idx + 1) / S.list.length * 100) + '%' : '0';
    const favOn = currentUid() ? store.isFavorite(currentUid()) : false;
    btnFavNav.textContent = favOn ? '★ 已收藏' : '☆ 收藏';
    btnFavNav.classList.toggle('on', favOn);
    syncArchiveUI();
  }

  /* ---------- 界面③ · 独立错题本 & 收藏专刷页（跨题库汇总） ---------- */
  let mistakesToken = 0;
  async function renderMistakes() {
    const token = ++mistakesToken;
    const favMode = S.listMode === 'favorites';
    const uids = favMode ? store.favoriteUids() : store.mistakeUids();
    const bankIds = [...new Set(uids.map(uid => String(uid).split('#')[0]))];
    await Promise.all(bankIds.map(id => Promise.resolve(store.loadBank(id)).catch(() => null)));
    if (token !== mistakesToken || S.subview !== 'mistakes') return;
    const all = uids.map(store.getQuestion).filter(Boolean);
    const f = S.mistakeFilter;
    const list = all.filter(q => {
      if (f.bank && q.bankId !== f.bank) return false;
      if (!favMode && f.cause) {
        const tags = store.getRecord(q.uid)?.causeTags || [];
        if (f.cause === 'none') { if (tags.length) return false; }
        else if (!tags.includes(f.cause)) return false;
      }
      return true;
    });
    S.mistakeList = list;

    mistakesWrap.textContent = '';
    const head = h('div', { class: 'qz-mistakes-head' },
      h('h3', { text: favMode ? '收藏夹' : '错题本' }),
      h('span', { class: 'qz-chip bad', text: favMode ? `收藏 ${list.length} 题` : `待消灭错题 ${list.length} 题` }),
      favMode ? null : h('span', { class: 'qz-mistakes-rule', text: `连续答对 / 标「会了」${MASTER_TARGET} 次自动出库` }),
      h('span', { class: 'qz-mode-sp' }),
      favMode || !hooks.onOpenImport ? null : h('button', { class: 'qz-btn tiny', title: '从文档 / 表格 / 文本导入外部错题', onclick: () => hooks.onOpenImport?.('mistakes') }, '+ 导入错题'),
      h('button', { class: 'qz-btn tiny', title: '导出当前错题为 Markdown 复盘文档', onclick: () => exportMistakes('md', list) }, '⇩ Markdown'),
      h('button', { class: 'qz-btn tiny', title: '导出当前错题为 CSV 表格', onclick: () => exportMistakes('csv', list) }, '⇩ CSV'),
      h('button', { class: 'qz-btn tiny', id: 'qzPrintMistakes', title: '生成可打印复盘卷：打印 / 另存 PDF，或下载离线 HTML', onclick: () => openPrintPreview(list) }, '⎙ 打印错题复盘单'),
      h('button', {
        class: 'qz-btn primary', disabled: !list.length,
        onclick: () => drillUidList(list.map(q => q.uid), list[0].uid, 'mistakes')
      }, favMode ? '★ 一键开始收藏专刷' : '⚑ 一键开始错题专刷'));
    mistakesWrap.append(head);

    const presentBanks = [...new Set(all.map(q => q.bankId))];
    const bankSel = h('select', { class: 'qz-select', 'aria-label': '按所属题库筛选', onchange: () => { S.mistakeFilter.bank = bankSel.value; renderMistakes(); } },
      h('option', { value: '', text: '全部题库' }),
      ...presentBanks.map(id => h('option', { value: id, text: store.getBank(id)?.name || id })));
    bankSel.value = f.bank;
    const filterRow = h('div', { class: 'qz-mistakes-filters' }, bankSel);
    if (!favMode) {
      const cSel = h('select', { class: 'qz-select', 'aria-label': '按错因标签筛选', onchange: () => { S.mistakeFilter.cause = cSel.value; renderMistakes(); } },
        h('option', { value: '', text: '全部错因' }),
        ...CAUSE_TAGS.map(t => h('option', { value: t, text: t })),
        h('option', { value: 'none', text: '未标注错因' }));
      cSel.value = f.cause;
      filterRow.append(cSel);
    }
    mistakesWrap.append(filterRow);

    if (!list.length) {
      mistakesWrap.append(h('div', { class: 'qz-empty' },
        h('div', { class: 'big', text: favMode ? '☆' : '✓' }),
        h('p', { text: favMode ? '收藏夹还是空的：做题时点题卡右上角 ☆ 即可收藏。' : '所有题库的错题本都是空的，太棒了！' })));
      return;
    }
    const listBox = h('div', { class: 'qz-mistakes-list', role: 'list' });
    for (const q of list) {
      const rec = store.getRecord(q.uid) || {};
      const mi = store.mistakeInfo(q.uid);
      const pg = parsePassage(q);
      // 不按字符硬截断，避免把 \(...\) LaTeX 公式截成半截乱码；由 CSS -webkit-line-clamp:2 视觉截断并走 KaTeX 排版
      const preview = stripHead(pg ? pg.question : q.stem).replace(/\s+/g, ' ').trim();
      const bName = store.getBank(q.bankId)?.name || q.bankId;
      const row = h('button', {
        class: 'qz-mrow', role: 'listitem',
        title: '点击进入沉浸做题页重练',
        onclick: () => drillUidList(list.map(x => x.uid), q.uid, 'mistakes')
      },
        h('span', { class: 'qz-mrow-stem', text: preview }),
        h('span', { class: 'qz-mrow-meta' },
          h('span', { class: 'qz-mrow-bank', text: bName }),
          q.chapter ? h('span', { text: q.chapter }) : null,
          favMode ? null : h('span', { class: 'qz-mrow-prog', title: `出库进度 ${mi.streak}/${mi.target}`, text: streakDots(mi) }),
          ...(rec.causeTags || []).map(t => h('span', { class: 'qz-mrow-cause', text: t }))));
      listBox.append(row);
    }
    mistakesWrap.append(listBox);
    typeset(listBox);
  }

  /* ---------- 界面④ · 独立学情诊断页 ---------- */
  let insightsToken = 0;
  async function renderInsightsPage() {
    const token = ++insightsToken;
    const hidden = new Set(store.hiddenBanks);
    const visible = store.banks.filter(b => !b.archive && !(b.official && hidden.has(b.id)));
    if (!visible.length) {
      insightsPage.textContent = '';
      insightsPage.append(h('div', { class: 'qz-empty' }, h('p', { text: '书架上的题库已全部隐藏，去资源包中心启用后再看学情。' })));
      return;
    }
    let selId = S.insightsBank || S.bankId;
    if (!visible.some(b => b.id === selId)) selId = visible[0].id;
    const selBank = store.getBank(selId);
    if (selBank?.official && !selBank.loaded) {
      try { await store.loadOfficialBank(selId); } catch { /* 加载失败按已有记录展示 */ }
      if (token !== insightsToken || S.subview !== 'insights') return;
    }
    S.insightsBank = selId;
    insightsPage.textContent = '';
    insightsPage.append(h('div', { class: 'qz-insights-page-head' },
      h('h3', { text: '学情诊断' }),
      h('span', { class: 'sub', text: '各题库总体掌握率 · 选中题库章节掌握度排行 · 薄弱章节一键专项攻克' })));
    const grid = h('div', { class: 'qz-insights-grid' });
    for (const b of visible) {
      const st = store.stats(b.id);
      const mastery = st.total ? st.mastered / st.total : 0;
      grid.append(h('button', {
        class: 'qz-itile' + (b.id === selId ? ' on' : ''),
        onclick: () => { S.insightsBank = b.id; renderInsightsPage(); }
      },
        h('span', { class: 'name', text: b.name }),
        h('b', { text: Math.round(mastery * 100) + '%' }),
        h('span', { class: 'sub', text: `掌握 ${st.mastered}/${st.total} · 已做 ${st.done} · 错题 ${st.mistakes}` }),
        h('span', { class: 'qz-track' }, h('span', { class: 'qz-fill', style: `width:${Math.round(mastery * 100)}%` }))));
    }
    insightsPage.append(grid);

    const b = store.getBank(selId);
    const chMap = new Map();
    for (const q of b?.questions || []) {
      if (!chMap.has(q.chapter)) chMap.set(q.chapter, { no: q.chapterNo ?? 99, total: 0, done: 0, obj: 0, ok: 0, mistakes: 0 });
      const r = chMap.get(q.chapter);
      r.total++;
      const rec = store.getRecord(q.uid);
      if (rec?.status) r.done++;
      if (store.isMistake(q.uid)) r.mistakes++;
      if (!isSubjectiveKind(q.kind) && rec?.status) { r.obj++; if (rec.status === 'correct') r.ok++; }
    }
    const rows = [...chMap.entries()].sort((a, b2) => a[1].no - b2[1].no || a[0].localeCompare(b2[0], 'zh'));
    const weakN = rows.filter(([, r]) => r.obj && r.ok / r.obj < .6).length;
    const sec = h('section', { class: 'qz-insights-chapters' },
      h('div', { class: 'qz-insights-chapters-head' },
        h('h4', { text: `章节掌握度排行 · ${b?.name || selId}` }),
        weakN ? h('span', { class: 'qz-chip bad', text: `薄弱章 ${weakN}` }) : h('span', { class: 'qz-chip ok', text: '暂无薄弱章' })));
    if (!rows.length) sec.append(h('p', { class: 'qz-muted-note', text: '该题库尚未加载题目内容。' }));
    for (const [name, r] of rows) {
      const a = r.obj ? r.ok / r.obj : null;
      const weak = a != null && a < .6;
      sec.append(h('div', { class: 'qz-chrow' + (weak ? ' weak' : '') },
        h('span', { class: 'name', text: name }),
        h('span', { class: 'bar' }, h('i', { class: weak ? 'bad' : a >= .8 ? 'ok' : 'mid', style: `width:${a == null ? 0 : Math.round(a * 100)}%` })),
        h('span', { class: 'val', text: `做过 ${r.done}/${r.total}` + (a == null ? ' · 客观未开始' : ` · 正确 ${Math.round(a * 100)}%`) + (r.mistakes ? ` · 错题 ${r.mistakes}` : '') }),
        weak ? h('span', { class: 'qz-tag prog', text: '薄弱' }) : null,
        h('button', { class: 'qz-btn tiny' + (weak ? ' bad' : ''), title: `筛出「${name}」全部题目开刷`, onclick: () => void drillChapter(name, selId) }, '⚔ 专项攻克')));
    }
    insightsPage.append(sec);
  }

  /* ---------- 模式切换 / 限时模考 ---------- */
  const exam = () => store.getExam();
  const reviewRetry = new Set();
  const fmtClock = sec => {
    const s = Math.max(0, Math.round(sec));
    const p = n => String(n).padStart(2, '0');
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h}:${p(m)}:${p(s % 60)}` : `${p(m)}:${p(s % 60)}`;
  };

  /** 进入限时模考子界面：有会话续考 / 出成绩单，无会话渲染发卷配置 */
  async function enterExam(bankId) {
    const ex = exam();
    if (ex) {
      S.bankId = ex.bankId;
      S.mode = ex.submitted ? 'report' : 'exam';
      S.subview = 'exam';
      S.reviewUids = null; S.drillUids = null;
      computeList(null);
      syncViewUI(); renderCard(); renderDock();
      return;
    }
    const id = bankId || S.bankId;
    const target = store.getBank(id);
    if (target?.official && !target.loaded) {
      try { await store.loadOfficialBank(id); }
      catch (e) { toast('题库加载失败：' + e.message, 'bad', 3600); return; }
    }
    S.bankId = id;
    S.subview = 'exam';
    S.mode = 'practice';
    S.reviewUids = null; S.drillUids = null;
    syncViewUI(); renderCard(); renderDock();
  }

  /** 统一视图同步：每个子界面最多 1 条顶栏，零 3 层堆叠 */
  function syncViewUI() {
    const ex = exam();
    const active = ex && !ex.submitted;
    const sv = S.subview;
    rootEl.dataset.subview = sv;
    rootEl.classList.toggle('qz-mode-exam', sv === 'exam' && S.mode === 'exam');
    rootEl.classList.toggle('qz-mode-report', sv === 'exam' && S.mode === 'report');
    const topSeg = sv === 'hub' || sv === 'mistakes' || sv === 'insights';
    hubBar.style.display = topSeg ? '' : 'none';
    btnSegHub.classList.toggle('on', sv === 'hub');
    btnSegHub.setAttribute('aria-selected', sv === 'hub' ? 'true' : 'false');
    btnSegMistakes.classList.toggle('on', sv === 'mistakes' && S.listMode === 'mistakes');
    btnSegFav.classList.toggle('on', sv === 'mistakes' && S.listMode === 'favorites');
    btnSegInsights.classList.toggle('on', sv === 'insights');
    syncTabInk(segInk, [btnSegHub, btnSegMistakes, btnSegFav, btnSegInsights].find(b => b.classList.contains('on')));
    shelfWrap.style.display = sv === 'hub' ? '' : 'none';
    mistakesWrap.style.display = sv === 'mistakes' ? '' : 'none';
    insightsPage.style.display = sv === 'insights' ? '' : 'none';
    examConfigWrap.style.display = sv === 'exam' && !ex ? '' : 'none';
    drillNav.style.display = sv === 'drill' ? '' : 'none';
    filtersWrap.style.display = sv === 'drill' && S.filtersOpen ? '' : 'none';
    examBar.style.display = sv === 'exam' && S.mode === 'exam' ? '' : 'none';
    examResumeBar.style.display = sv === 'drill' && active ? '' : 'none';
    reviewBar.style.display = sv === 'drill' && S.reviewUids ? '' : 'none';
    reviewBackBtn.style.display = ex?.submitted ? '' : 'none';
    cardWrap.style.display = sv === 'drill' || (sv === 'exam' && ex) ? '' : 'none';
    dock.style.display = sv === 'drill' || (sv === 'exam' && S.mode === 'exam') ? '' : 'none';
    syncFilterBadge();
    syncDrillNav();
    if (sv === 'hub') renderShelf();
    if (sv === 'mistakes') void renderMistakes();
    if (sv === 'insights') void renderInsightsPage();
    if (sv === 'exam') {
      if (!ex) renderExamConfig();
      else if (S.mode === 'exam') syncExamChips();
    }
    if (sv === 'drill' && S.reviewUids) reviewInfo.textContent = `共 ${S.list.length} 题 · 答案与解析已解锁 · 可重做 / 自评 / 存复习卡`;
    syncCompare();
  }

  function syncExamClock() {
    const ex = exam();
    if (!ex || ex.submitted) return;
    const rem = (ex.deadline - Date.now()) / 1000;
    examClock.textContent = fmtClock(rem);
    examClock.classList.toggle('low', rem <= 60);
    resumeClock.textContent = fmtClock(rem);
    resumeClock.classList.toggle('low', rem <= 60);
  }

  function syncExamChips() {
    const ex = exam();
    if (!ex) return;
    examTitle.textContent = ex.title;
    const answered = ex.uids.filter(u => (ex.answers[u] || []).length).length;
    examProg.textContent = `已答 ${answered} / ${ex.uids.length}`;
    const nf = Object.keys(ex.flags).length;
    examFlagChip.textContent = `⚑ 存疑 ${nf}`;
    examFlagChip.style.display = nf ? '' : 'none';
    const q = current();
    const flagged = !!(q && ex.flags[q.uid]);
    btnFlag.classList.toggle('on', flagged);
    btnFlag.textContent = flagged ? '⚑ 已存疑' : '⚑ 存疑';
    syncExamClock();
  }

  const examTimer = setInterval(() => {
    const ex = exam();
    if (!ex || ex.submitted) return;
    syncExamClock();
    if (Date.now() >= ex.deadline) {
      store.submitExam(true);
      S.mode = 'report';
      S.subview = 'exam';
      syncViewUI(); renderCard(); renderDock();
      toast('倒计时归零，已自动交卷 · 诊断成绩单已生成', 'warn', 4200);
    }
  }, 500);

  function flagCurrent() {
    const q = current();
    if (!q || S.mode !== 'exam') return;
    const on = store.examToggleFlag(q.uid);
    syncExamChips();
    if (S.sheetOpen) renderSheet();
    renderCard();
    toast(on ? '⚑ 已标记存疑 · 答题卡可快速回看' : '已取消存疑标记', on ? 'warn' : 'info', 1600);
  }

  function confirmSubmit() {
    const ex = exam();
    if (!ex || ex.submitted) return;
    const qs = ex.uids.map(store.getQuestion).filter(Boolean);
    const un = qs.filter(q => !isSubjectiveKind(q.kind) && !(ex.answers[q.uid] || []).length).length;
    const nf = Object.keys(ex.flags).length;
    confirmModal(
      `即将交卷「${ex.title}」。` +
      (un ? `还有 ${un} 道客观题未作答（按错误计入）。` : '客观题已全部作答。') +
      (nf ? ` ${nf} 题标记了存疑。` : '') +
      '交卷后立即判分并生成诊断成绩单，主观题转入逐题自评；交卷后不可再修改作答。',
      () => {
        store.submitExam(false);
        S.mode = 'report';
        syncViewUI(); renderCard(); renderDock();
        toast('已交卷 · 诊断成绩单已生成', 'ok', 3000);
      }, '确认交卷');
  }

  function abandonExam() {
    confirmModal('放弃本次模考？已答选项与存疑标记将被清除（不影响日常练习的做题记录）。', () => {
      store.clearExam();
      S.mode = 'practice';
      S.subview = 'hub';
      computeList(null);
      syncViewUI(); renderCard(); renderDock(); renderStats();
      toast('已放弃本次模考', 'info');
    }, '放弃模考');
  }

  /* ---------- 界面④ · 限时模考发卷配置（内联页，非弹窗） ---------- */
  function renderExamConfig() {
    const b = bank();
    examConfigWrap.textContent = '';
    if (!b) return;
    const papers = [...new Set(b.questions.map(q => q.paper).filter(Boolean))];
    let sel = papers.length ? { type: 'paper', paper: papers[0] } : { type: 'all' };
    const list = h('div', { class: 'qz-exam-papers', role: 'radiogroup', 'aria-label': '模考范围' });
    const durInput = h('input', { class: 'qz-input qz-exam-dur', type: 'number', min: '1', max: '300', step: '5', 'aria-label': '倒计时分钟数' });
    const durHint = h('span', { class: 'qz-exam-durhint' });
    const countOf = s => s.type === 'paper' ? b.questions.filter(q => q.paper === s.paper).length
      : s.type === 'all' ? b.questions.length : Math.min(s.n, b.questions.length);
    const subjRatio = b.questions.filter(q => isSubjectiveKind(q.kind)).length / b.questions.length;
    const recommend = n => Math.max(10, Math.round(n * (subjRatio > .3 ? 3 : 2) / 5) * 5);
    const syncDur = () => {
      const n = countOf(sel);
      durInput.value = String(recommend(n));
      durHint.textContent = `共 ${n} 题 · 推荐 ${recommend(n)} 分钟，可自定义`;
    };
    const rebuild = () => {
      list.textContent = '';
      const mk = (s, label, sub) => {
        const on = JSON.stringify(s) === JSON.stringify(sel);
        list.append(h('button', {
          class: 'qz-exam-paper' + (on ? ' on' : ''), role: 'radio', 'aria-checked': on ? 'true' : 'false',
          onclick: () => { sel = s; rebuild(); syncDur(); }
        }, h('span', { class: 't', text: label }), h('span', { class: 'n', text: sub })));
      };
      papers.forEach(p => mk({ type: 'paper', paper: p }, p, `${b.questions.filter(q => q.paper === p).length} 题`));
      if (!papers.length) mk({ type: 'all' }, `整库「${b.name}」`, `${b.questions.length} 题`);
      [10, 15, 20].forEach(n => mk({ type: 'random', n }, `⚄ 随机抽题 ${n} 题`, n >b.questions.length ? `题库仅 ${b.questions.length} 题，将全抽` : '跨章节随机组卷'));
    };
    rebuild(); syncDur();
    examConfigWrap.append(
      h('div', { class: 'qz-exam-config-head' },
        h('h3', { text: '限时模考 · 闭卷配置' }),
        h('button', { class: 'qz-btn tiny ghost', onclick: () => setSubview('hub') }, '← 返回书架')),
      h('div', { class: 'qz-notice info', text: '闭卷规则：交卷前隐藏答案、解析与自评；选项可随时改；支持 ⚑ 存疑标记与多页草稿纸演算；刷新续考（倒计时继续走）；倒计时归零自动交卷。' }),
      h('div', { class: 'qz-exam-cfg-label', text: `选择模考范围（当前题库：${b.name}）` }),
      list,
      h('div', { class: 'row' }, h('label', { text: '倒计时（分钟）' }), durInput, durHint),
      h('div', { class: 'qz-exam-config-foot' },
        h('button', {
          class: 'qz-btn primary', onclick: () => {
            const mins = Math.min(300, Math.max(1, parseInt(durInput.value, 10) || recommend(countOf(sel))));
            let uids, title;
            if (sel.type === 'paper') {
              uids = b.questions.filter(q => q.paper === sel.paper).map(q => q.uid);
              title = `${sel.paper} · 限时模考`;
            } else if (sel.type === 'all') {
              uids = b.questions.map(q => q.uid);
              title = `${b.name} · 整库模考`;
            } else {
              const pool = b.questions.slice();
              for (let i = pool.length - 1; i >0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
              uids = pool.slice(0, sel.n).map(q => q.uid);
              title = `${b.name} · 随机 ${uids.length} 题`;
            }
            store.startExam({ bankId: b.id, title, uids, durationSec: mins * 60 });
            S.mode = 'exam'; S.reviewUids = null; S.drillUids = null; S.idx = 0;
            computeList(null);
            syncViewUI(); renderCard(); renderDock();
            toast(`模考开始 · ${uids.length} 题 · ${mins} 分钟 · 闭卷作答，祝顺利`, 'ok', 3200);
          }
        }, '◷ 开始模考')));
  }

  /* ---------- 交卷诊断成绩单 ---------- */
  const reportTile = (label, big, sub, tone) => h('div', { class: 'qz-rtile ' + (tone || '') },
    h('span', { class: 'lbl', text: label }), h('b', { text: big }), h('span', { class: 'sub', text: sub }));

  function renderReport() {
    const ex = exam();
    if (!ex) return;
    const qs = ex.uids.map(store.getQuestion).filter(Boolean);
    const obj = qs.filter(q => !isSubjectiveKind(q.kind));
    const subj = qs.filter(q => isSubjectiveKind(q.kind));
    let correct = 0, earned = 0, totalScore = 0, unanswered = 0, missCount = 0;
    const chMap = new Map();
    const rowOf = q => {
      if (!chMap.has(q.chapter)) chMap.set(q.chapter, { no: q.chapterNo ?? 99, obj: 0, ok: 0, subj: 0 });
      return chMap.get(q.chapter);
    };
    for (const q of qs) {
      const row = rowOf(q);
      if (isSubjectiveKind(q.kind)) { row.subj++; continue; }
      row.obj++;
      const val = q.score ?? 2;
      totalScore += val;
      const ch = ex.answers[q.uid] || [];
      if (!ch.length) { unanswered++; continue; }
      if (sameSet(ch, q.answer)) { correct++; earned += val; row.ok++; }
      else missCount++;
    }
    const acc = obj.length ? correct / obj.length : null;

    const wrap = h('div', { class: 'qz-report' });
    wrap.append(h('div', { class: 'qz-report-head' },
      h('h3', { text: '▤ 交卷诊断成绩单' }),
      h('span', { class: 'qz-chip', text: ex.title }),
      h('span', { class: 'qz-chip ' + (ex.auto ? 'warn' : 'info'), text: ex.auto ? '◷ 到时自动交卷' : '⇧ 手动交卷' })));
    wrap.append(h('div', { class: 'qz-report-tiles' },
      reportTile('客观题正确率', acc == null ? '—' : Math.round(acc * 100) + '%', `${correct} / ${obj.length} 题答对`, acc != null && acc < .6 ? 'bad' : 'ok'),
      reportTile('客观题得分', `${earned} / ${totalScore}`, '分 · 按真题分值累计', ''),
      reportTile('总耗时', fmtClock(ex.usedSec || 0), `限时 ${fmtClock(ex.durationSec)}`, ''),
      reportTile('主观题待自评', String(subj.length), '题 · 进入逐题复盘对照自评', subj.length ? 'warn' : 'ok')));
    if (unanswered) wrap.append(h('div', { class: 'qz-notice bad', text: `有 ${unanswered} 道客观题未作答，正确率与得分中按错误计入。` }));

    const chSec = h('section', { class: 'qz-report-sec' }, h('h4', { text: '章节掌握度 · 正确率 < 60% 标为薄弱章' }));
    const rows = [...chMap.entries()].sort((a, b) => a[1].no - b[1].no || a[0].localeCompare(b[0], 'zh'));
    for (const [name, r] of rows) {
      const a = r.obj ? r.ok / r.obj : null;
      const weak = a != null && a < .6;
      chSec.append(h('div', { class: 'qz-chrow' + (weak ? ' weak' : '') },
        h('span', { class: 'name', text: name }),
        h('span', { class: 'bar' }, h('i', { class: weak ? 'bad' : a >= .8 ? 'ok' : 'mid', style: `width:${a == null ? 0 : Math.round(a * 100)}%` })),
        h('span', { class: 'val', text: a == null ? (r.subj ? `主观 ${r.subj} 题待自评` : '—') : `${r.ok}/${r.obj} · ${Math.round(a * 100)}%` }),
        weak ? h('span', { class: 'qz-tag prog', text: '薄弱' }) : null,
        r.subj && a != null ? h('span', { class: 'qz-chip', text: `主观 ${r.subj}` }) : null,
        h('button', { class: 'qz-btn tiny' + (weak ? ' bad' : ''), title: `筛出「${name}」全部题目开刷`, onclick: () => drillChapter(name) }, '⚔ 一键专项攻克')));
    }
    wrap.append(chSec);

    const grid = h('div', { class: 'qz-report-grid' });
    qs.forEach((q, i) => {
      const ch = ex.answers[q.uid] || [];
      let cls = 'qz-cell', title = `${i + 1}. ${q.chapter}`;
      if (isSubjectiveKind(q.kind)) { cls += ' subj'; title += ' · 主观待自评'; }
      else if (!ch.length) { cls += ' bad'; title += ' · 未作答'; }
      else if (sameSet(ch, q.answer)) { cls += ' ok'; title += ' · 答对'; }
      else { cls += ' bad'; title += ' · 答错'; }
      if (ex.flags[q.uid]) title += ' · ⚑ 存疑';
      const cell = h('button', { class: cls, title, onclick: () => enterReview(q.uid) }, String(i + 1));
      if (ex.flags[q.uid]) cell.append(h('span', { class: 'fav flag', text: '⚑' }));
      grid.append(cell);
    });
    wrap.append(h('section', { class: 'qz-report-sec' }, h('h4', { text: '逐题结果 · 点击任意题进入复盘' }), grid));

    const importBtn = h('button', {
      class: 'qz-btn bad', disabled: !missCount,
      onclick: () => {
        const n = store.importExamMistakes();
        importBtn.disabled = true;
        importBtn.textContent = `✓ 已入错题本 ${n} 题`;
        renderStats();
        toast(n ? `⚑ 本卷 ${n} 道错题已全部加入错题本` : '本卷没有可入本的客观错题', n ? 'ok' : 'info', 3000);
      }
    }, `⚑ 一键将本卷错题全部入错题本（${missCount}）`);
    wrap.append(h('div', { class: 'qz-report-actions' },
      importBtn,
      h('button', { class: 'qz-btn primary', onclick: () => enterReview(null) }, '▤ 进入本卷逐题复盘'),
      h('button', {
        class: 'qz-btn', onclick: () => {
          const bid = ex.bankId;
          store.clearExam();
          void enterDrill(bid);
        }
      }, '返回日常练习'),
      h('button', {
        class: 'qz-btn ghost', onclick: () => {
          store.clearExam();
          S.mode = 'practice';
          syncViewUI();
        }
      }, '◷ 再模考一卷')));
    cardWrap.append(wrap);
  }

  function enterReview(uid) {
    const ex = exam();
    if (!ex) return;
    S.reviewUids = [...ex.uids];
    S.drillUids = null;
    S.mode = 'practice';
    S.subview = 'drill';
    S.drillReturn = 'exam';
    S.bankId = ex.bankId;
    reviewRetry.clear();
    if (!uid) S.idx = 0;
    computeList(uid);
    if (uid) {
      const i = S.list.findIndex(q => q.uid === uid);
      if (i >= 0) S.idx = i;
    }
    syncViewUI(); renderCard(); renderDock(); renderStats();
    scrollCardTop();
    toast('已进入本卷逐题复盘 · 答案与解析已解锁', 'info', 2600);
  }

  function exitReview() {
    S.reviewUids = null;
    reviewRetry.clear();
    if (S.drillReturn === 'exam') { backToReport(); return; }
    computeList(currentUid());
    syncViewUI(); renderCard(); renderDock(); renderStats();
  }

  async function drillChapter(name, bankId) {
    const ex = exam();
    if (ex && !ex.submitted) { toast('模考进行中，交卷后再专项攻克', 'warn'); return; }
    if (ex) store.clearExam();
    const id = bankId || S.bankId;
    const ok = await enterDrill(id, {
      return: 'insights',
      filters: { paper: '', chapter: name, type: '', status: 'all', search: '', cause: '' }
    });
    if (!ok) return;
    toast(S.list.length ? `⚔ 专项攻克：已筛出「${name}」${S.list.length} 题` : `「${name}」章节下没有题目`, S.list.length ? 'ok' : 'warn', 2600);
  }

  /* ---------- 首页 / 课表联动入口：精准落到对应子界面 ---------- */
  function drillMistakes() {
    const ex = exam();
    if (ex && !ex.submitted) { toast('模考进行中，交卷后再刷错题', 'warn'); return; }
    if (ex) store.clearExam();
    openMistakes('mistakes');
    const n = store.mistakeUids().length;
    toast(n ? `⚑ 错题本：共 ${n} 道待消灭 · 一键开始错题专刷` : '所有题库的错题本都是空的，太棒了！', n ? 'info' : 'ok');
  }

  async function drillCourse(name) {
    const kw = String(name || '');
    let target = store.banks.find(b => b.course && b.course.name === kw);
    if (!target) {
      const rules = [
        [/英语/, 'kaoyan-english'],
        [/科研|论文|研究方法/, 'research-methods'],
        [/线性代数|线代/, 'kaoyan-math2'],
        [/数学.*(二|2)|数二/, 'kaoyan-math2'],
        [/数学.*(一|1)|数一/, 'kaoyan-math1'],
        [/数学|高数|微积分|概率/, 'cmc-math'],
      ];
      for (const [re, id] of rules) { if (re.test(kw)) { target = store.getBank(id); break; } }
    }
    if (!target) target = bank();
    if (!target) return;
    const ex = exam();
    if (ex && !ex.submitted) { toast('模考进行中，交卷后再跳转课程题库', 'warn'); return; }
    if (ex) store.clearExam();
    if (target.official && !target.loaded) {
      try { await store.loadOfficialBank(target.id); }
      catch (e) { toast('题库加载失败：' + e.message, 'bad', 3600); return; }
    }
    let chapter = '';
    if (/线性代数|线代/.test(kw)) {
      if (target.questions.some(q => q.chapter === '行列式与矩阵')) chapter = '行列式与矩阵';
    } else {
      const tokens = kw.split(/[（）()·、\s]+/).filter(t => t.length >= 2);
      outer: for (const t of tokens) {
        for (const q of target.questions) {
          if (q.chapter && q.chapter !== '未分类' && (q.chapter.includes(t) || t.includes(q.chapter))) { chapter = q.chapter; break outer; }
        }
      }
    }
    await enterDrill(target.id, {
      filters: { paper: '', chapter, type: '', status: 'all', search: '', cause: '' }
    });
    toast(`已定位到「${target.name}」${chapter ? ' · ' + chapter : ''}，共 ${S.list.length} 题`, 'ok');
  }

  /* ---------- 复习中心 / 命令面板：按 uid 精确定位题目 ---------- */
  async function gotoQuestion(uid) {
    let q = store.getQuestion(uid);
    if (!q) {
      const bankId = String(uid).split('#')[0];
      const b = store.getBank(bankId);
      if (b?.official && !b.loaded) {
        try { await store.loadOfficialBank(bankId); q = store.getQuestion(uid); } catch { /* 加载失败按未找到处理 */ }
      } else if (store.archiveIndex.some(e => e.id === bankId)) {
        try { await store.loadArchiveSet(bankId); q = store.getQuestion(uid); } catch { /* 加载失败按未找到处理 */ }
      }
    }
    if (!q) { toast('未找到该题目（可能来自已删除的自定义题库）', 'warn'); return false; }
    const ex = exam();
    if (ex && !ex.submitted) { toast('模考进行中，交卷后再跳转题目', 'warn'); return false; }
    if (ex) store.clearExam();
    await enterDrill(q.bankId, { uid });
    toast(`⌖ 已定位到「${store.getBank(q.bankId)?.name || q.bankId}」第 ${S.idx + 1} / ${S.list.length} 题`, 'ok');
    return true;
  }

  /* ---------- 草稿纸与标准解析同屏对照 ---------- */
  function syncCompare() {
    const q = current();
    const on = S.mode === 'practice' && pad.isOpen() && isSubjectiveKind(q?.kind) && !!store.getRecord(q.uid)?.revealed;
    rootEl.classList.toggle('qz-compare', on);
  }

  function learnWithDraft(info) {
    const q = store.getQuestion(info.uid);
    if (!q) { toast('未找到当前题目', 'warn'); return; }
    const s = info.summary || pad.summary(info.uid);
    const rec = store.getRecord(q.uid);
    const parts = [];
    parts.push(s.pages
      ? `手写草稿纸共 ${s.pages} 页（${s.contentPages} 页有笔迹，各页笔画数：${s.strokes.join(' / ')}）`
      : '手写草稿纸暂无笔迹');
    if (rec?.draft?.trim()) parts.push(`文字草稿：${rec.draft.trim()}`);
    askTutor(q, { draftSummary: parts.join('\n'), draftImage: info.imageDataUrl || '' });
  }

  /* ---------- 错题复盘导出 ---------- */
  function downloadBlob(content, mime, filename) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: filename });
    rootEl.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function mistakeRows(qs) {
    const list = qs || S.list.filter(q => store.isMistake(q.uid));
    return list.map((q, i) => {
      const rec = store.getRecord(q.uid) || {};
      const pg = parsePassage(q);
      const mi = store.mistakeInfo(q.uid);
      return {
        no: i + 1,
        bank: store.getBank(q.bankId)?.name || '',
        chapter: q.chapter || '',
        paper: q.paper || '',
        stem: pg ? `${pg.question}（阅读原文 · ${pg.title}）` : stripHead(q.stem),
        my: myAnswerText(q, rec),
        ans: isSubjectiveKind(q.kind) ? q.answers.join('\n') : q.answer.join('、'),
        causes: (rec.causeTags || []).join('、') || '未标注',
        note: rec.reviewNote || '',
        prog: `${streakDots(mi)} 连对 ${mi.streak}/${mi.target}`,
        source: q.source || '',
        expl: q.explanation || ''
      };
    });
  }

  function exportMistakes(kind, qs) {
    const rows = mistakeRows(qs);
    if (!rows.length) { toast('当前筛选下没有错题可导出', 'warn'); return; }
    if (kind === 'csv') {
      const head = ['序号', '题库', '章节', '套卷', '题干', '我的作答', '正确答案', '错因标签', '复盘笔记', '消灭进度', '出处', '解析'];
      const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
      const lines = [head.map(esc).join(',')];
      for (const r of rows) lines.push([r.no, r.bank, r.chapter, r.paper, r.stem, r.my, r.ans, r.causes, r.note, r.prog, r.source, r.expl].map(esc).join(','));
      downloadBlob('\ufeff' + lines.join('\r\n'), 'text/csv;charset=utf-8', `mistakes-review-${S.bankId}-${today()}.csv`);
    } else {
      const md = [
        `# 错题复盘 · ${qs ? '错题本汇总' : (bank()?.name || S.bankId)}`,
        `> 导出于 ${today()} · 共 ${rows.length} 题 · 连续掌握 ${MASTER_TARGET} 次自动出库`,
        ''
      ];
      for (const r of rows) {
        md.push(`## ${r.no}. ${r.stem}`, '',
          `- 章节：${r.chapter}${r.paper ? ' · ' + r.paper : ''}`,
          `- 我的作答：${r.my}`,
          `- 正确答案：${r.ans}`,
          `- 错因标签：${r.causes}`,
          `- 复盘笔记：${r.note || '（未填写）'}`,
          `- 消灭进度：${r.prog}`,
          r.source ? `- 出处：${r.source}` : null, '',
          r.expl ? `> 解析：${r.expl.replace(/\n+/g, '\n> ')}` : '', '');
      }
      downloadBlob(md.filter(x => x != null).join('\n'), 'text/markdown;charset=utf-8', `mistakes-review-${S.bankId}-${today()}.md`);
    }
    toast(`✓ 已导出 ${rows.length} 道错题复盘（${kind === 'csv' ? 'CSV' : 'Markdown'}）`, 'ok', 2600);
  }

  /* ---------- 可打印错题复盘卷（Print / PDF + 离线 HTML 双保险） ---------- */
  const PRINT_SHEET_CSS = `
    .qz-print-sheet { background:#fff; color:#1a1c1e; font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif; font-size:14px; line-height:1.8; }
    .qz-print-sheet h1 { font-size:22px; margin:0 0 4px; }
    .qz-print-head p { margin:0 0 18px; color:#5a5f58; font-size:12px; }
    .qz-print-item { border-top:1px solid #d9ddcc; padding:14px 0 16px; break-inside:avoid; }
    .qz-print-meta { display:flex; gap:8px; align-items:baseline; margin-bottom:6px; color:#5a5f58; font-size:12px; }
    .qz-print-meta b { color:#1a1c1e; font-size:15px; }
    .qz-print-stem p { margin:0 0 .5em; }
    .qz-print-fields { margin:8px 0; padding:8px 12px; background:#f6f7f2; border-radius:8px; }
    .qz-print-field { margin:2px 0; font-size:13px; overflow-wrap:anywhere; }
    .qz-print-field b { color:#4d7c0f; }
    .qz-print-expl { margin-top:8px; font-size:13px; color:#33372f; }
    .qz-print-expl >b { display:block; margin-bottom:4px; color:#2b5fc7; font-size:12px; letter-spacing:1px; }
    .qz-print-sol p { margin:0 0 .5em; }
    .qz-print-sheet .katex-display { overflow-x:auto; overflow-y:hidden; margin:.4em 0; }
  `;

  function printFieldRows() {
    return [['我的作答', 'my'], ['正确答案', 'ans'], ['错因标签', 'causes'], ['复盘笔记', 'note'], ['消灭进度', 'prog'], ['出处', 'source']];
  }

  function openPrintPreview(qs) {
    const rows = mistakeRows(qs);
    if (!rows.length) { toast('当前筛选下没有错题可生成复盘单', 'warn'); return; }
    const sheet = h('div', { class: 'qz-print-sheet' });
    sheet.append(h('div', { class: 'qz-print-head' },
      h('h1', { text: '错题复盘单' }),
      h('p', { text: `${qs ? '跨题库错题本' : (bank()?.name || S.bankId)} · 导出于 ${today()} · 共 ${rows.length} 题 · 连续掌握 ${MASTER_TARGET} 次自动出库` })));
    for (const r of rows) {
      const sec = h('section', { class: 'qz-print-item' });
      sec.append(h('div', { class: 'qz-print-meta' },
        h('b', { text: `${r.no}.` }),
        h('span', { text: [r.paper || r.bank, r.chapter].filter(Boolean).join(' · ') })));
      sec.append(mathParas(r.stem, 'qz-print-stem'));
      const fields = h('div', { class: 'qz-print-fields' });
      for (const [label, key] of printFieldRows()) {
        const value = key === 'note' ? (r.note || '（未填写）') : r[key];
        if (!value) continue;
        const p = h('p', { class: 'qz-print-field' });
        p.append(h('b', { text: label + '：' }), document.createTextNode(String(value)));
        fields.append(p);
      }
      sec.append(fields);
      if (r.expl) {
        const ex = h('div', { class: 'qz-print-expl' }, h('b', { text: '标准解析' }));
        ex.append(mathParas(r.expl, 'qz-print-sol'));
        sec.append(ex);
      }
      sheet.append(sec);
    }
    const close = () => { layer.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    const bar = h('div', { class: 'qz-print-toolbar' },
      h('span', { class: 'lbl', text: `错题复盘单 · ${rows.length} 题 · 纯白印刷级排版` }),
      h('button', { class: 'print-act primary', onclick: () => window.print() }, '⎙ 打印 / 另存 PDF'),
      h('button', { class: 'print-act', onclick: () => downloadPrintHtml(rows) }, '⇩ 下载离线 HTML'),
      h('button', { class: 'print-act', onclick: close }, '✕ 关闭'));
    const layer = h('div', { class: 'qz-print-preview', role: 'dialog', 'aria-modal': 'true', 'aria-label': '错题复盘打印预览' }, bar, sheet);
    document.addEventListener('keydown', onKey);
    document.body.append(layer);
    toast('⎙ 复盘单已生成：可直接打印 / 另存 PDF', 'ok', 2400);
  }

  async function downloadPrintHtml(rows) {
    const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const br = s => esc(s).replace(/\r?\n/g, '<br>');
    // 公式用 KaTeX 预渲染为静态 HTML；渲染失败时回退为转义后的原文，绝不注入未转义内容
    const mathHtml = text => {
      const src = String(text || '');
      if (!window.katex) return br(src);
      const re = /\$\$([\s\S]+?)\$\$|\\\(([\s\S]+?)\\\)/g;
      let out = '', last = 0;
      for (const m of src.matchAll(re)) {
        out += br(src.slice(last, m.index));
        try {
          out += window.katex.renderToString(m[1] ?? m[2], { throwOnError: false, displayMode: !!m[1], strict: 'ignore', trust: false });
        } catch { out += esc(m[0]); }
        last = m.index + m[0].length;
      }
      return out + br(src.slice(last));
    };
    let katexCss = '';
    try {
      const cssLink = document.querySelector('link[href*="katex.min.css"]');
      const res = await fetch(cssLink ? cssLink.href : assetsBase + 'katex/katex.min.css');
      if (res.ok) katexCss = await res.text();
    } catch { /* 离线拿不到 KaTeX 样式时公式按纯文本展示 */ }
    const items = rows.map(r => {
      const fields = printFieldRows().map(([label, key]) => {
        const value = key === 'note' ? (r.note || '（未填写）') : r[key];
        return value ? `<p class="qz-print-field"><b>${esc(label)}：</b>${br(value)}</p>` : '';
      }).join('');
      return `<section class="qz-print-item">
        <div class="qz-print-meta"><b>${r.no}.</b><span>${esc([r.paper || r.bank, r.chapter].filter(Boolean).join(' · '))}</span></div>
        <div class="qz-print-stem">${mathHtml(r.stem)}</div>
        <div class="qz-print-fields">${fields}</div>
        ${r.expl ? `<div class="qz-print-expl"><b>标准解析</b><div class="qz-print-sol">${mathHtml(r.expl)}</div></div>` : ''}
      </section>`;
    }).join('');
    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>错题复盘单 · ${esc(bank()?.name || S.bankId)} · ${today()}</title>
<style>${katexCss}</style>
<style>${PRINT_SHEET_CSS} body{margin:0;background:#fff;} .qz-print-sheet{max-width:820px;margin:0 auto;padding:32px 28px;} @media print{.qz-print-sheet{padding:0;max-width:none;}}</style>
</head>
<body>
<div class="qz-print-sheet">
  <div class="qz-print-head"><h1>错题复盘单</h1><p>${esc(bank()?.name || S.bankId)} · 导出于 ${today()} · 共 ${rows.length} 题 · 连续掌握 ${MASTER_TARGET} 次自动出库</p></div>
  ${items}
</div>
</body>
</html>`;
    downloadBlob(html, 'text/html;charset=utf-8', `mistakes-review-${S.bankId}-${today()}.html`);
    toast('⇩ 已下载可离线打开的 HTML 复盘卷', 'ok', 2600);
  }

  function sourceBox(q) {
    if (!q.source) return null;
    return h('div', { class: 'qz-source' },
      h('span', { class: 'ico', text: '◈ 出处' }),
      h('span', { class: 'txt', text: q.source }));
  }

  function explanationPanel(q, passage) {
    const panel = h('div', { class: 'qz-panel sol' });
    const head = h('h3', { text: '循证解析' });
    const locate = extractLocate(q.explanation);
    if (passage && locate) {
      head.append(h('span', { style: 'flex:1' }),
        h('button', { class: 'qz-btn tiny info qz-locate-btn', title: '在左栏原文中高亮并滚动到定位句', onclick: () => locateInPassage(passage, locate) }, '⌖ 定位到原文'));
    }
    panel.append(head);
    /* math 引擎：分步推导渐进展开，默认只给思路提示 + 第 1 步，不一口气全剧透 */
    const { hint, steps } = layoutOf(q) === 'math' ? splitMathSteps(q.explanation) : { hint: '', steps: [] };
    if (steps.length >= 2) {
      const n = Math.min(Math.max(S.stepReveal.get(q.uid) || 1, 1), steps.length);
      if (hint) panel.append(mathParas(hint, 'qz-sol qz-step-hint'));
      const box = h('div', { class: 'qz-steps' });
      steps.slice(0, n).forEach((s, i) => {
        const block = h('div', { class: 'qz-step' },
          h('span', { class: 'qz-step-no', text: `步骤 ${i + 1}` }));
        block.append(mathParas(s, 'qz-sol'));
        box.append(block);
      });
      panel.append(box);
      const ctrl = h('div', { class: 'qz-step-ctrl' });
      if (n < steps.length) {
        ctrl.append(h('button', {
          class: 'qz-btn tiny info qz-step-next',
          onclick: () => { S.stepReveal.set(q.uid, n + 1); renderCard(); }
        }, `展开下一步推导 (${n}/${steps.length})`));
        ctrl.append(h('button', {
          class: 'qz-btn tiny ghost qz-step-all',
          onclick: () => { S.stepReveal.set(q.uid, steps.length); renderCard(); }
        }, '展开完整解析'));
      } else {
        ctrl.append(h('span', { class: 'qz-step-done', text: `✓ 完整解析已展开 · 共 ${steps.length} 步` }));
      }
      panel.append(ctrl);
    } else if (q.explanation) {
      panel.append(mathParas(q.explanation, 'qz-sol'));
    }
    if (q.note) panel.append(h('p', { class: 'qz-note', text: '备注：' + q.note }));
    const src = sourceBox(q);
    if (src) panel.append(src);
    return panel;
  }

  function myAnswerText(q, rec) {
    if (isSubjectiveKind(q.kind)) {
      if (rec?.draft && rec.draft.trim()) return rec.draft.trim();
      if (rec?.status === 'know') return '（自评：会了）';
      if (rec?.status === 'unsure') return '（自评：不会）';
      return '（未作答）';
    }
    if (rec?.choice?.length) {
      const texts = rec.choice.map(k => {
        const o = q.options.find(x => x.key === k);
        return o ? `${k}. ${o.text}` : k;
      });
      return texts.join('；');
    }
    return '（未作答）';
  }

  function renderCard() {
    const inExam = S.subview === 'exam';
    if (inExam && S.mode === 'report') {
      teardownSplit();
      cardWrap.textContent = '';
      pad.setQuestion(null, '');
      renderReport();
      syncPadButtons();
      renderDock();
      return;
    }
    if (S.subview !== 'drill' && !(inExam && S.mode === 'exam')) {
      teardownSplit();
      cardWrap.textContent = '';
      pad.setQuestion(null, '');
      return;
    }
    const q = current();
    if (!q) {
      teardownSplit();
      cardWrap.textContent = '';
      pad.setQuestion(null, '');
      cardWrap.append(h('div', { class: 'qz-empty' },
        h('div', { class: 'big', text: '▦' }),
        h('p', { text: '当前筛选下没有题目。' }),
        h('button', { class: 'qz-btn', onclick: () => { S.filters = { paper: '', chapter: '', type: '', status: 'all', search: '', cause: '' }; store.savePrefs({ filters: S.filters }); rebuildFilterOptions(); computeList(null); renderCard(); renderDock(); renderStats(); } }, '清除全部筛选')));
      renderDock();
      return;
    }
    pad.setQuestion(q.uid, `第 ${S.idx + 1} 题`);
    /* code 引擎：LeetCode 式左题右码双栏，独立于阅读分栏 */
    if (q.kind === 'code') {
      teardownSplit();
      cardWrap.textContent = '';
      rootEl.classList.add('qz-wide');
      cardWrap.append(buildCodeCard(q, inExam && S.mode === 'exam'));
      syncPadButtons();
      syncCompare();
      renderDock();
      return;
    }
    const passage = parsePassage(q);
    const card = inExam && S.mode === 'exam' ? buildExamCard(q, passage) : buildCard(q, passage);
    if (passage) {
      mountSplit(passage, card, q);
    } else {
      teardownSplit();
      cardWrap.textContent = '';
      cardWrap.append(card);
    }
    syncPadButtons();
    syncCompare();
    renderDock();
  }

  /* ---------- 闭卷模考题卡 ---------- */
  function buildExamCard(q, passage) {
    const ex = exam();
    const card = h('article', { class: 'qz-card qz-exam-card qz-layout-' + layoutOf(q), 'data-quiz-uid': q.uid });
    const flagged = !!ex.flags[q.uid];
    const tags = h('div', { class: 'qz-tags' },
      h('span', { class: 'qz-tag kind', text: KIND_LABEL[q.kind] }));
    if (q.no || q.score != null) tags.append(h('span', { class: 'qz-tag plain', text: [q.no, q.score != null ? q.score + ' 分' : ''].filter(Boolean).join(' · ') }));
    if (q.chapter) tags.append(h('span', { class: 'qz-tag plain', text: q.chapter }));
    if (flagged) tags.append(h('span', { class: 'qz-tag flag', text: '⚑ 存疑' }));
    card.append(h('div', { class: 'qz-card-top' }, tags,
      h('button', { class: 'qz-btn tiny warn' + (flagged ? ' on' : ''), title: '标记 / 取消存疑（快捷键 F）', onclick: flagCurrent }, flagged ? '⚑ 已存疑' : '⚑ 存疑')));
    card.append(mathParas(passage ? passage.question : stripHead(q.stem), 'qz-stem'));

    if (q.kind === 'code') {
      card.append(buildCodeEditor(q, true));
      card.append(h('div', { class: 'qz-exam-note', text: '闭卷中：参考代码与复杂度解析将在交卷后统一解锁。' }));
    } else if (q.kind === 'subjective') {
      const draft = h('div', { class: 'qz-draft' },
        h('label', { text: '✎ 作答草稿（自动保存 · 主观题交卷后自评）' }));
      const ta = h('textarea', { class: 'qz-input', rows: '4', placeholder: '把推演 / 证明过程写在这里，或用多页草稿纸手写演算…' });
      ta.value = store.getRecord(q.uid)?.draft || '';
      ta.addEventListener('input', () => store.setDraft(q.uid, ta.value));
      draft.append(ta);
      card.append(draft);
      card.append(h('div', { class: 'qz-exam-note', text: '闭卷中：参考答案与分步解析将在交卷后统一解锁。' }));
    } else {
      const picked = ex.answers[q.uid] || [];
      const opts = h('div', { class: 'qz-options' + (q.options.length >4 ? ' qz-options-many' : '') });
      for (const o of q.options) {
        const on = picked.includes(o.key);
        opts.append(h('button', {
          class: 'qz-opt' + (on ? ' picked' : ''),
          onclick: () => {
            if (q.kind === 'multi') store.examAnswer(q.uid, on ? picked.filter(k => k !== o.key) : [...picked, o.key]);
            else store.examAnswer(q.uid, [o.key]);
            renderCard();
          }
        },
          h('span', { class: 'key', text: o.key }),
          h('span', { class: 'txt', text: o.text })));
      }
      typeset(opts);
      card.append(opts);
      card.append(h('div', { class: 'qz-exam-note', text: q.kind === 'multi' ? '多选题：点选项勾选 / 取消，交卷时统一判分。' : '闭卷中：点选作答、可随时改选，交卷后统一判分并显示解析。' }));
    }
    card.append(h('div', { class: 'qz-actions' },
      h('button', { class: 'qz-btn pad', title: '手写草稿纸：多页翻页 · 按题号独立记忆（快捷键 D）', onclick: () => togglePad() }, '✎ 草稿纸')));
    return card;
  }

  function buildCard(q, passage) {
    let rec = store.getRecord(q.uid);
    const ex = S.reviewUids ? exam() : null;
    if (ex?.submitted && !isSubjectiveKind(q.kind) && !reviewRetry.has(q.uid)
      && rec?.status !== 'correct' && rec?.status !== 'wrong') {
      const ch = ex.answers[q.uid] || [];
      if (ch.length) rec = { ...(rec || {}), status: sameSet(ch, q.answer) ? 'correct' : 'wrong', choice: ch, fromExam: true };
    }
    const layout = layoutOf(q);
    const b = store.getBank(q.bankId) || bank();
    const card = h('article', { class: 'qz-card qz-layout-' + layout, 'data-quiz-uid': q.uid });
    const mi = store.mistakeInfo(q.uid);

    const tags = h('div', { class: 'qz-tags' },
      h('span', { class: 'qz-tag kind', text: KIND_LABEL[q.kind] }));
    if (b?.course) tags.append(h('span', { class: 'qz-tag', text: '课程 · ' + b.course.name }));
    if (q.paper) tags.append(h('span', { class: 'qz-tag', text: q.paper }));
    if (q.no || q.score != null) tags.append(h('span', { class: 'qz-tag plain', text: [q.no, q.score != null ? q.score + ' 分' : ''].filter(Boolean).join(' · ') }));
    if (q.chapter) tags.append(h('span', { class: 'qz-tag plain', text: q.chapter }));
    if (q.type && q.type !== KIND_LABEL[q.kind]) tags.append(h('span', { class: 'qz-tag plain', text: q.type }));
    if (mi.inBook) tags.append(h('span', { class: 'qz-tag prog', title: `连续答对 / 标「会了」${MASTER_TARGET} 次自动移出错题本`, text: `${streakDots(mi)} 还差${mi.target - mi.streak}次出库` }));
    else if (mi.eliminated) tags.append(h('span', { class: 'qz-tag prog done', title: '已连续掌握 2 次，移出错题本', text: '●● 已消灭' }));

    const favOn = store.isFavorite(q.uid);
    const favBtn = h('button', {
      class: 'qz-fav' + (favOn ? ' on' : ''),
      title: favOn ? '取消收藏' : '收藏本题',
      'aria-label': favOn ? '取消收藏' : '收藏本题',
      text: favOn ? '★' : '☆',
      onclick: () => {
        const on = store.toggleFavorite(q.uid);
        favBtn.classList.toggle('on', on);
        favBtn.textContent = on ? '★' : '☆';
        favBtn.title = on ? '取消收藏' : '收藏本题';
        syncDrillNav();
        toast(on ? '已加入收藏夹 ★' : '已取消收藏', on ? 'warn' : 'info', 1500);
      }
    });
    const topRight = h('span', { class: 'qz-card-topright' });
    /* math 引擎：醒目但克制的分屏草稿演算快捷钮 */
    if (layout === 'math') {
      topRight.append(h('button', {
        class: 'qz-btn tiny qz-split-pad',
        title: '一键唤起右侧希沃白板分屏演算（快捷键 D）',
        onclick: () => { pad.setLayout('side'); if (!pad.isOpen()) pad.toggle(); syncPadButtons(); }
      }, '◫ 分屏草稿演算 (D)'));
    }
    topRight.append(favBtn);
    card.append(h('div', { class: 'qz-card-top' }, tags, topRight));
    card.append(mathParas(passage ? passage.question : stripHead(q.stem), 'qz-stem'));

    if (q.kind === 'subjective') renderSubjective(card, q, rec, passage);
    else renderObjective(card, q, rec, passage);

    /* reading 引擎 · 听力：精听原文做题时默认折叠锁定，交题后可展开对照 */
    if (layout === 'reading' && !passage && /听力/.test(q.chapter || '')) {
      const answered = !!rec && (rec.status === 'correct' || rec.status === 'wrong');
      const transcript = extractTranscript(q.explanation);
      if (answered && transcript) {
        const det = h('details', { class: 'qz-listening' },
          h('summary', { text: '精听原文 · 答案证据句对照' }));
        det.append(mathParas(transcript, 'qz-listening-body'));
        card.append(det);
      } else {
        card.append(h('div', { class: 'qz-listening locked', text: '精听原文 · 交题后可展开对照' }));
      }
    }

    /* 错因复盘：作答 / 揭示答案后才出现，默认折叠条，不提前铺满半屏 */
    const revealedOrAnswered = isSubjectiveKind(q.kind)
      ? !!rec?.revealed
      : (!!rec && (rec.status === 'correct' || rec.status === 'wrong'));
    if (revealedOrAnswered) card.append(buildReflection(q, rec));

    const hint = S.hints.get(q.uid);
    if (hint) {
      card.append(h('div', { class: 'qz-hintbox' },
        h('b', { text: '✦ AI 一步提示（不剧透最终答案）' }),
        h('div', { class: 'body', text: hint })));
    }

    const hintBtn = h('button', { class: 'qz-btn warn', onclick: e => askHint(q, e.currentTarget) }, '✦ AI 给一步提示');
    card.append(h('div', { class: 'qz-actions' },
      h('button', { class: 'qz-btn pad', title: '手写草稿纸：多页翻页 · 按题号独立记忆（快捷键 D）', onclick: () => togglePad() }, '✎ 草稿纸'),
      h('button', { class: 'qz-btn info', onclick: () => saveReviewCard(q) }, '✦ 存入复习卡'),
      h('button', { class: 'qz-btn info', onclick: () => askTutor(q) }, '◈ 去辅助学习追问'),
      hintBtn));
    return card;
  }

  /* ---------- 错因复盘（作答后折叠条：标签 + 一句话笔记） ---------- */
  function buildReflection(q, rec) {
    const cur = new Set(rec?.causeTags || []);
    const pills = h('div', { class: 'qz-causes', role: 'group', 'aria-label': '错因标签（多选）' });
    for (const t of CAUSE_TAGS) {
      const b = h('button', { class: 'qz-cause' + (cur.has(t) ? ' on' : ''), type: 'button', 'aria-pressed': cur.has(t) ? 'true' : 'false', text: t });
      b.addEventListener('click', () => {
        if (cur.has(t)) cur.delete(t); else cur.add(t);
        b.classList.toggle('on', cur.has(t));
        b.setAttribute('aria-pressed', cur.has(t) ? 'true' : 'false');
        store.setCauseTags(q.uid, [...cur]);
        if (S.filters.status === 'mistakes' && S.filters.cause) { computeList(q.uid); renderCard(); renderDock(); }
      });
      pills.append(b);
    }
    const note = h('input', { class: 'qz-input qz-note-input', type: 'text', maxlength: '120', placeholder: '一句话复盘：这题为什么错 / 下次怎么避坑…', 'aria-label': '一句话复盘笔记' });
    note.value = rec?.reviewNote || '';
    note.addEventListener('input', () => store.setReviewNote(q.uid, note.value));
    const det = h('details', { class: 'qz-reflect' },
      h('summary', { class: 'qz-reflect-head' },
        h('span', { class: 'lbl', text: '⚑ 错因复盘' }),
        h('span', { class: 'sub', text: '自动保存 · 存入复习卡时一并带走' })),
      pills, note);
    if (cur.size || note.value) det.open = true;
    return det;
  }

  /* ---------- code 引擎：LeetCode 式左题右码双栏 ---------- */
  /** 等宽代码草稿编辑器：实时行号栏 + Tab 插入 2 空格 + 一键重置 + 语言标签 */
  function buildCodeEditor(q, examMode) {
    const wrap = h('div', { class: 'qz-code-editor' });
    const lines = h('div', { class: 'qz-code-lines', 'aria-hidden': 'true' });
    const ta = h('textarea', {
      class: 'qz-code-input', spellcheck: 'false', wrap: 'off',
      'aria-label': '代码草稿编辑器（Tab 插入 2 空格，自动保存）',
      placeholder: '在这里写你的解法…'
    });
    ta.value = store.getRecord(q.uid)?.draft || q.starterCode || '';
    const syncLines = () => {
      const n = ta.value.split('\n').length;
      if (lines.children.length !== n) {
        lines.textContent = '';
        for (let i = 1; i <= n; i++) lines.append(h('span', { text: String(i) }));
      }
      lines.scrollTop = ta.scrollTop;
    };
    ta.addEventListener('input', () => { store.setDraft(q.uid, ta.value); syncLines(); });
    ta.addEventListener('scroll', () => { lines.scrollTop = ta.scrollTop; }, { passive: true });
    ta.addEventListener('keydown', e => {
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        const s = ta.selectionStart, epos = ta.selectionEnd;
        ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(epos);
        ta.selectionStart = ta.selectionEnd = s + 2;
        store.setDraft(q.uid, ta.value);
        syncLines();
      }
    });
    wrap.append(lines, ta);
    syncLines();
    const runOut = h('div', { class: 'qz-code-results', style: 'display:none' });
    const judgeCode = (code, fnName, tests) => {
      let fn;
      try {
        // eslint-disable-next-line no-new-func
        fn = new Function('"use strict";\n' + code + '\nreturn typeof ' + fnName + ' === "function" ? ' + fnName + ' : null;')();
      } catch (err) {
        return { syntaxError: err?.message || String(err) };
      }
      if (typeof fn !== 'function') return { noFn: true };
      const t0 = Date.now();
      let passed = 0;
      const cases = tests.map(tc => {
        let actual, errMsg = '';
        try {
          actual = fn(...JSON.parse(JSON.stringify(tc.args)));
        } catch (err) {
          errMsg = err?.message || String(err);
        }
        const ok = !errMsg && JSON.stringify(actual) === JSON.stringify(tc.expected);
        if (ok) passed++;
        return { ok, args: tc.args, expected: tc.expected, actual, errMsg };
      });
      return { passed, total: tests.length, ms: Date.now() - t0, cases };
    };
    const renderRun = (res, fnName) => {
      runOut.style.display = '';
      runOut.textContent = '';
      if (res.sandboxError) {
        runOut.append(h('div', { class: 'qz-code-res-head bad', text: '隔离沙箱不可用：浏览器未能创建或执行 Web Worker。请刷新页面或改用支持 Web Worker 的现代浏览器；代码未在主线程执行。' }));
        return;
      }
      if (res.syntaxError) {
        runOut.append(h('div', { class: 'qz-code-res-head bad', text: '语法错误：' + res.syntaxError }));
        return;
      }
      if (res.noFn) {
        runOut.append(h('div', { class: 'qz-code-res-head bad', text: `未找到函数 ${fnName}(...)，请保留初始函数签名。` }));
        return;
      }
      if (res.timeout) {
        runOut.append(h('div', { class: 'qz-code-res-head bad', text: '运行超过 3 秒已强制终止：请检查是否存在死循环或过大的递归。' }));
        toast('判题超时，沙箱已终止', 'warn', 2400);
        return;
      }
      const list = h('div', { class: 'qz-code-res-list' });
      res.cases.forEach((c, i) => {
        const row = h('div', { class: 'qz-code-case ' + (c.ok ? 'ok' : 'bad') },
          h('span', { class: 'qz-code-case-tag', text: c.ok ? `✓ 用例 ${i + 1}` : `✗ 用例 ${i + 1}` }),
          h('span', { class: 'qz-code-case-io', text: `输入: ${JSON.stringify(c.args).slice(1, -1)}` }));
        if (!c.ok) {
          row.append(h('span', {
            class: 'qz-code-case-diff',
            text: c.errMsg ? `运行报错: ${c.errMsg}` : `预期 ${JSON.stringify(c.expected)} · 实际 ${JSON.stringify(c.actual)}`
          }));
        }
        list.append(row);
      });
      const allOk = res.passed === res.total;
      runOut.append(
        h('div', { class: 'qz-code-res-head ' + (allOk ? 'ok' : 'bad'), text: allOk ? `✓ 全部通过 ${res.passed}/${res.total} · ${res.ms} ms` : `通过 ${res.passed}/${res.total} · ${res.ms} ms` }),
        list);
      toast(allOk ? `样例全部通过（${res.passed}/${res.total}）` : `通过 ${res.passed}/${res.total} 个样例`, allOk ? 'ok' : 'warn', 2000);
    };
    const runJsTests = () => {
      const fnName = q.fnName || (q.starterCode.match(/function\s+([a-zA-Z_$][\w$]*)/) || [])[1] || '';
      runOut.style.display = '';
      runOut.textContent = '';
      if (!fnName || !q.tests?.length) {
        runOut.append(h('div', { class: 'qz-code-res-head warn', text: '当前题目未配置自动判题样例，可点击下方对照参考实现自评。' }));
        return;
      }
      runOut.textContent = '正在沙箱中运行样例…';
      const code = ta.value, tests = q.tests;
      let settled = false, worker = null, blobUrl = '', timer = 0;
      const cleanup = () => {
        clearTimeout(timer);
        if (worker) { worker.terminate(); worker = null; }
        if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = ''; }
      };
      const finish = res => { if (settled) return; settled = true; cleanup(); renderRun(res, fnName); };
      try {
        const src = 'const judge = ' + judgeCode.toString() + ';\n' +
          'self.onmessage = e => { const d = e.data; try { self.postMessage(judge(d.code, d.fnName, d.tests)); } catch (err) { self.postMessage({ syntaxError: "判题结果无法序列化：" + (err && err.message || err) }); } };';
        blobUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
        worker = new Worker(blobUrl);
        timer = setTimeout(() => finish({ timeout: true }), 3000);
        worker.onmessage = e => finish(e.data);
        worker.onerror = () => finish({ sandboxError: true });
        worker.postMessage({ code, fnName, tests });
      } catch {
        finish({ sandboxError: true });
      }
    };
    const headBtns = [
      h('span', { class: 'qz-code-lang', text: q.language || 'javascript' }),
      h('span', { class: 'qz-code-editor-hint', text: 'Tab 缩进 2 空格 · 自动保存' }),
      h('span', { class: 'qz-mode-sp' })
    ];
    if (q.tests?.length && (!q.language || q.language === 'javascript')) {
      headBtns.push(h('button', {
        class: 'qz-btn tiny primary qz-code-run', title: '在本地浏览器沙箱中运行本题样例测试（3 秒超时保护）',
        onclick: runJsTests
      }, '▶ 运行测试'));
    }
    headBtns.push(h('button', {
      class: 'qz-btn tiny ghost qz-code-reset', title: '重置为初始代码',
      onclick: () => {
        ta.value = q.starterCode || '';
        store.setDraft(q.uid, ta.value);
        syncLines();
        runOut.style.display = 'none';
        toast('已重置为初始代码', 'info', 1500);
      }
    }, '↺ 重置初始代码'));
    const col = h('div', { class: 'qz-code-editor-col' },
      h('div', { class: 'qz-code-editor-head' }, ...headBtns),
      wrap,
      runOut);
    if (examMode) return col;
    const rec = store.getRecord(q.uid);
    if (!rec?.revealed) {
      col.append(h('button', {
        class: 'qz-btn primary qz-code-reveal',
        onclick: () => { store.setRevealed(q.uid); renderCard(); }
      }, '展开参考代码与复杂度解析'));
      col.append(h('p', { class: 'qz-code-tip', text: '先自己写完代码，再展开参考实现对照自评；参考代码不会提前剧透。' }));
    } else {
      const panel = h('div', { class: 'qz-panel qz-code-ref' }, h('h3', { text: '参考代码与复杂度' }));
      if (q.complexity?.time || q.complexity?.space) {
        panel.append(h('div', { class: 'qz-code-complexity' },
          q.complexity.time ? h('span', { class: 'qz-chip info', text: '时间 ' + q.complexity.time }) : null,
          q.complexity.space ? h('span', { class: 'qz-chip info', text: '空间 ' + q.complexity.space }) : null));
      }
      if (q.solutionCode) panel.append(h('pre', { class: 'qz-code-block', text: q.solutionCode }));
      if (q.explanation) panel.append(mathParas(q.explanation, 'qz-sol'));
      const src = sourceBox(q);
      if (src) panel.append(src);
      col.append(panel);
      const mark = status => {
        const res = store.setSubjectiveMark(q.uid, status);
        renderCard(); renderStats();
        if (!res) { toast('已取消标记', 'info', 1400); return; }
        if (status === 'know') {
          if (res.graduated) toast('●● 连续掌握 2 次，错题已消灭出库！', 'ok', 3200);
          else if (res.inBook) toast('✓ 已记 1 次「会了」· 还差 1 次出库', 'ok', 2400);
          else toast('✓ 已标记「会了」', 'ok');
        } else toast('已标记「不会」，自动加入错题本', 'warn');
      };
      col.append(h('div', { class: 'qz-selfmark' },
        h('span', { class: 'hint', text: '对照参考实现自评：标「不会」自动入错题本。' }),
        h('button', { class: 'qz-btn ok' + (rec.status === 'know' ? ' on' : ''), onclick: () => mark('know') }, '✓ 会了'),
        h('button', { class: 'qz-btn bad' + (rec.status === 'unsure' ? ' on' : ''), onclick: () => mark('unsure') }, '✗ 不会')));
      col.append(buildReflection(q, rec));
    }
    return col;
  }

  function buildCodeCard(q, examMode) {
    const b = store.getBank(q.bankId) || bank();
    const left = h('section', { class: 'qz-card qz-code-problem', 'data-quiz-uid': q.uid },
      h('div', { class: 'qz-card-top' },
        h('div', { class: 'qz-tags' },
          h('span', { class: 'qz-tag kind', text: KIND_LABEL[q.kind] }),
          q.chapter ? h('span', { class: 'qz-tag plain', text: q.chapter }) : null,
          q.type ? h('span', { class: 'qz-tag plain', text: q.type }) : null,
          b?.course ? h('span', { class: 'qz-tag', text: '课程 · ' + b.course.name }) : null)));
    left.append(mathParas(stripHead(q.stem), 'qz-stem'));
    (q.examples || []).forEach((e, i) => {
      const box = h('div', { class: 'qz-code-example' },
        h('b', { text: `示例 ${i + 1}` }));
      if (e.input) box.append(h('div', { class: 'qz-code-io' }, h('span', { class: 'lbl', text: '输入' }), h('pre', { text: e.input })));
      if (e.output) box.append(h('div', { class: 'qz-code-io' }, h('span', { class: 'lbl', text: '输出' }), h('pre', { text: e.output })));
      if (e.explain) box.append(h('p', { class: 'qz-code-explain', text: e.explain }));
      left.append(box);
    });
    if (q.constraints?.length) {
      const ul = h('ul', { class: 'qz-code-constraints' });
      q.constraints.forEach(c => ul.append(h('li', { text: c })));
      left.append(h('div', { class: 'qz-code-constraints-wrap' }, h('b', { text: '数据范围与约束' }), ul));
    }
    const right = h('section', { class: 'qz-card qz-code-right' }, buildCodeEditor(q, examMode));
    if (examMode) right.append(h('div', { class: 'qz-exam-note', text: '闭卷中：参考代码与复杂度解析将在交卷后统一解锁。' }));
    return h('div', { class: 'qz-code-split' }, left, right);
  }

  /* ---------- 阅读理解：左文右题分栏 ---------- */
  function teardownSplit() {
    if (S.split) {
      passageScroll.set(S.split.key, S.split.body.scrollTop);
      S.split = null;
    }
    locateRange = null;
    clearTimeout(locateTimer);
    pendingSel = [];
    rootEl.classList.remove('qz-wide');
  }

  function mountSplit(passage, card, q) {
    if (S.split && S.split.key === passage.key) {
      rootEl.classList.add('qz-wide');
      S.split.rightCol.textContent = '';
      S.split.rightCol.append(card);
      S.split.leftCard.dataset.quizUid = q.uid;
      S.split.qBadge.textContent = `正在做 · 第 ${S.idx + 1} 题`;
      updateHlUI();
      return;
    }
    teardownSplit();
    rootEl.classList.add('qz-wide');   // 须在 teardownSplit 之后加，否则首次挂载的宽栏类会被清掉
    cardWrap.textContent = '';
    const body = h('div', { class: 'qz-passage-body qz-stem', tabindex: '0', 'aria-label': '阅读原文（选中片段可荧光标黄）' });
    const countChip = h('span', { class: 'qz-chip warn qz-hl-count' });
    const hlBtn = h('button', { class: 'qz-btn tiny warn qz-hl-btn', disabled: true, title: '先选中原文片段，再点这里标黄（刷新不丢）', onmousedown: e => e.preventDefault(), onclick: () => applyPendingHighlight(passage) }, '荧光标黄');
    const clearBtn = h('button', { class: 'qz-btn tiny ghost', title: '清空本文全部高亮', onclick: () => {
      const n = (hlData[passage.key] || []).length;
      if (!n) return;
      confirmModal(`清空「${passage.title}」的全部 ${n} 处荧光高亮？`, () => {
        hlData[passage.key] = [];
        saveHighlights(hlStorage, hlData);
        renderPassage(passage);
        updateHlUI();
        toast('已清空本文高亮', 'info', 1600);
      }, '清空');
    } }, '清空高亮');
    const collapseBtn = h('button', { class: 'qz-btn tiny ghost qz-collapse-btn', onclick: () => {
      const on = S.split.leftCard.classList.toggle('qz-collapsed');
      collapseBtn.textContent = on ? '展开原文' : '收起原文';
    } }, '收起原文');
    const qBadge = h('span', { class: 'qz-chip info', text: `正在做 · 第 ${S.idx + 1} 题` });
    const leftCard = h('section', { class: 'qz-card qz-passage-card', 'aria-label': '阅读原文栏', 'data-quiz-uid': q.uid },
      h('div', { class: 'qz-passage-head' },
        h('div', { class: 'qz-passage-title' }, h('span', { class: 'ico', text: '◈' }), `${passage.kind || '阅读原文'} · ${passage.title}`),
        qBadge, countChip, hlBtn, clearBtn, collapseBtn),
      body,
      h('div', { class: 'qz-passage-tip', text: '选中原文片段 → 点「荧光标黄」持久保存；点击已标黄文本可取消。划词查词浮层里也能一键标黄。' }));
    const rightCol = h('div', { class: 'qz-question-col' }, card);
    const shell = h('div', { class: 'qz-split' }, leftCard, rightCol);
    cardWrap.append(shell);
    S.split = { key: passage.key, passage, shell, leftCard, body, rightCol, countChip, hlBtn, clearBtn, collapseBtn, qBadge };
    renderPassage(passage);
    body.addEventListener('scroll', () => passageScroll.set(passage.key, body.scrollTop), { passive: true });
    const saved = passageScroll.get(passage.key);
    if (saved) requestAnimationFrame(() => { body.scrollTop = saved; });
    body.addEventListener('mouseup', () => setTimeout(() => captureSelection(passage), 0));
    body.addEventListener('keyup', e => { if (e.shiftKey || e.key === 'Shift') captureSelection(passage); });
    body.addEventListener('click', e => {
      const mk = e.target.closest('mark.qz-hl');
      if (!mk) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      removeHighlight(passage, mk.dataset.hid);
    });
    updateHlUI();
  }

  function renderPassage(passage) {
    const { body } = S.split;
    body.textContent = '';
    passage.paragraphs.forEach((text, i) => {
      const ptext = h('span', { class: 'qz-ptext' });
      body.append(h('p', { class: 'qz-para', 'data-p': String(i) },
        h('span', { class: 'qz-pnum', text: `[P${i + 1}]` }), ptext));
      fillPara(ptext, text, i, passage);
    });
  }

  function fillPara(ptext, text, i, passage) {
    const hls = (hlData[passage.key] || []).filter(r => r.p === i);
    const loc = locateRange && locateRange.p === i ? locateRange : null;
    const cuts = new Set([0, text.length]);
    hls.forEach(r => { cuts.add(Math.max(0, r.start)); cuts.add(Math.min(text.length, r.end)); });
    if (loc) { cuts.add(Math.max(0, loc.start)); cuts.add(Math.min(text.length, loc.end)); }
    const pts = [...cuts].sort((a, b) => a - b);
    ptext.textContent = '';
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k], b = pts[k + 1];
      if (a >= b) continue;
      const seg = text.slice(a, b);
      const hl = hls.find(r => r.start <= a && r.end >= b);
      const inLoc = loc && loc.start <= a && loc.end >= b;
      if (!hl && !inLoc) { ptext.append(document.createTextNode(seg)); continue; }
      const mk = h('mark', { class: (hl ? 'qz-hl' : '') + (inLoc ? ' qz-locate' : ''), text: seg });
      if (hl) { mk.dataset.hid = hl.id; mk.title = '点击取消这处高亮'; }
      else mk.title = '解析定位句';
      ptext.append(mk);
    }
  }

  function refillPara(passage, i) {
    const ptext = S.split?.body.querySelector(`.qz-para[data-p="${i}"] .qz-ptext`);
    if (ptext) fillPara(ptext, passage.paragraphs[i], i, passage);
  }

  function updateHlUI() {
    if (!S.split) return;
    const n = (hlData[S.split.key] || []).length;
    S.split.countChip.textContent = `▮ ${n} 处高亮`;
    S.split.countChip.style.display = n ? '' : 'none';
    S.split.clearBtn.style.display = n ? '' : 'none';
    S.split.hlBtn.disabled = !pendingSel.length;
  }

  function captureSelection(passage) {
    pendingSel = [];
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount && S.split) {
      const range = sel.getRangeAt(0);
      S.split.body.querySelectorAll('.qz-para').forEach((pEl, i) => {
        const tEl = pEl.querySelector('.qz-ptext');
        if (!tEl || !range.intersectsNode(tEl)) return;
        let start = 0, end = tEl.textContent.length;
        if (tEl.contains(range.startContainer)) {
          const pre = range.cloneRange();
          pre.selectNodeContents(tEl);
          pre.setEnd(range.startContainer, range.startOffset);
          start = pre.toString().length;
        }
        if (tEl.contains(range.endContainer)) {
          const pre = range.cloneRange();
          pre.selectNodeContents(tEl);
          pre.setEnd(range.endContainer, range.endOffset);
          end = pre.toString().length;
        }
        const text = passage.paragraphs[i];
        while (start < end && /\s/.test(text[start])) start++;
        while (end >start && /\s/.test(text[end - 1])) end--;
        if (end >start) pendingSel.push({ p: i, start, end });
      });
    }
    updateHlUI();
    setTimeout(() => {
      const pop = document.querySelector('.word-lookup-pop');
      if (!pop || pop.style.display === 'none' || !pendingSel.length) return;
      const foot = pop.querySelector('.wl-foot');
      if (!foot || foot.querySelector('.wl-hl')) return;
      const b = h('button', { class: 'wl-btn wl-hl', type: 'button', title: '把选中片段标黄并持久保存', text: '荧光标黄' });
      b.addEventListener('click', () => {
        applyPendingHighlight(passage);
        b.textContent = '✓ 已标黄';
        b.disabled = true;
      });
      foot.append(b);
    }, 60);
  }

  function applyPendingHighlight(passage) {
    if (!pendingSel.length || !S.split) return;
    const added = pendingSel.length;
    const list = hlData[passage.key] || [];
    for (const r of pendingSel) list.push({ ...r, id: 'h' + Date.now().toString(36) + (hlSeq++) });
    hlData[passage.key] = mergeRanges(list);
    saveHighlights(hlStorage, hlData);
    const affected = [...new Set(pendingSel.map(r => r.p))];
    pendingSel = [];
    window.getSelection()?.removeAllRanges();
    affected.forEach(i => refillPara(passage, i));
    updateHlUI();
    toast(`▮ 已标黄 ${added} 处 · 刷新与切小题不丢`, 'ok', 2000);
  }

  function removeHighlight(passage, id) {
    const list = hlData[passage.key] || [];
    const hit = list.find(r => r.id === id);
    if (!hit) return;
    hlData[passage.key] = list.filter(r => r.id !== id);
    saveHighlights(hlStorage, hlData);
    refillPara(passage, hit.p);
    updateHlUI();
    toast('已取消这处高亮', 'info', 1400);
  }

  function locateInPassage(passage, locate) {
    if (!S.split || S.split.key !== passage.key) { toast('原文栏不在当前视图', 'warn'); return; }
    const hit = findLocate(passage.paragraphs, locate);
    if (!hit) { toast('未能在原文中匹配到定位句', 'warn', 2600); return; }
    clearTimeout(locateTimer);
    const prev = locateRange;
    locateRange = hit;
    if (prev) refillPara(passage, prev.p);
    refillPara(passage, hit.p);
    S.split.leftCard.classList.remove('qz-collapsed');
    S.split.collapseBtn.textContent = '收起原文';
    const mk = S.split.body.querySelector(`.qz-para[data-p="${hit.p}"] .qz-locate`);
    if (mk) {
      const body = S.split.body;
      const mr = mk.getBoundingClientRect(), br = body.getBoundingClientRect();
      body.scrollTo({ top: body.scrollTop + (mr.top - br.top) - body.clientHeight / 3, behavior: 'smooth' });
      if (window.innerWidth < 1024) S.split.leftCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    locateTimer = setTimeout(() => {
      locateRange = null;
      if (S.split && S.split.key === passage.key) refillPara(passage, hit.p);
    }, 6000);
    toast(`⌖ 已定位到原文 [P${hit.p + 1}]`, 'info', 1800);
  }

  function renderObjective(card, q, rec, passage) {
    const answered = !!rec && (rec.status === 'correct' || rec.status === 'wrong');
    const choice = answered ? (rec.choice || []) : S.pending;
    const opts = h('div', { class: 'qz-options' + (q.options.length >4 ? ' qz-options-many' : '') });
    for (const o of q.options) {
      const picked = choice.includes(o.key);
      const isAns = q.answer.includes(o.key);
      let cls = 'qz-opt', mark = '';
      if (answered) {
        if (picked && isAns) { cls += ' right'; mark = '✓'; }
        else if (picked && !isAns) { cls += ' wrong'; mark = '✗'; }
        else if (!picked && isAns) { cls += ' missed'; mark = '✓'; }
      } else if (picked) cls += ' picked';
      opts.append(h('button', {
        class: cls, disabled: answered,
        onclick: () => {
          if (answered) return;
          if (q.kind === 'multi') {
            const i = S.pending.indexOf(o.key);
            if (i >= 0) S.pending.splice(i, 1); else S.pending.push(o.key);
            renderCard();
          } else {
            answerObjective(q, [o.key]);
          }
        }
      },
        h('span', { class: 'key', text: o.key }),
        h('span', { class: 'txt', text: o.text }),
        mark ? h('span', { class: 'mark', text: mark }) : null));
    }
    typeset(opts);
    card.append(opts);

    if (q.kind === 'multi' && !answered) {
      card.append(h('div', { class: 'qz-selfmark' },
        h('button', {
          class: 'qz-btn primary', disabled: S.pending.length === 0,
          onclick: () => answerObjective(q, [...S.pending])
        }, `提交答案（已选 ${S.pending.length} 项）`)));
    }

    if (answered) {
      const ok = rec.status === 'correct';
      const mi = store.mistakeInfo(q.uid);
      const verdict = h('div', { class: 'qz-verdict ' + (ok ? 'ok' : 'bad') },
        h('span', { text: ok ? '✓ 回答正确' : rec.fromExam ? '✗ 回答错误 · 模考作答复盘' : '✗ 回答错误 · 已自动加入错题本' }),
        ok && mi.inBook ? h('span', { class: 'prog', title: `再连续掌握 ${mi.target - mi.streak} 次即出库`, text: `${streakDots(mi)} 还差${mi.target - mi.streak}次出库` }) : null,
        h('span', { class: 'sp' }),
        h('button', { class: 'qz-btn tiny', onclick: () => {
          if (rec.fromExam) reviewRetry.add(q.uid); else store.retryObjective(q.uid);
          S.pending = []; renderCard(); toast('已重置本题，可重新作答', 'info', 1600);
        } }, '↺ 重做'));
      if (!ok && (!rec.fromExam || mi.inBook)) {
        verdict.append(h('button', {
          class: 'qz-btn tiny ok',
          title: `记一次掌握；连续 ${MASTER_TARGET} 次才移出错题本`,
          onclick: () => {
            const info = store.clearMistake(q.uid);
            renderCard(); renderStats();
            toast(info?.graduated ? '●● 连续掌握 2 次，本题已消灭出库！' : '●○ 已记 1 次掌握，还差 1 次出库', 'ok', info?.graduated ? 3200 : 2200);
          }
        }, '✓ 记一次掌握'));
      }
      card.append(verdict);
      card.append(explanationPanel(q, passage));
    }
  }

  function renderSubjective(card, q, rec, passage) {
    const draft = h('div', { class: 'qz-draft' },
      h('label', { text: '✎ 草稿区（自动保存，刷新不丢）' }));
    const ta = h('textarea', { class: 'qz-input', rows: '3', placeholder: '先在这里推演 / 打草稿，再展开答案对照…' });
    ta.value = rec?.draft || '';
    ta.addEventListener('input', () => store.setDraft(q.uid, ta.value));
    draft.append(ta);
    card.append(draft);

    if (!rec?.revealed) {
      card.append(h('div', { class: 'qz-selfmark' },
        h('button', {
          class: 'qz-btn primary',
          onclick: () => {
            store.setRevealed(q.uid); renderCard();
            if (pad.isOpen()) requestAnimationFrame(() => cardWrap.querySelector('.qz-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
          }
        }, '先自己想 · 点开答案与分步解析')));
      return;
    }

    const ansPanel = h('div', { class: 'qz-panel' }, h('h3', { text: '参考答案' }));
    const ansBox = h('div', { class: 'qz-ans' });
    q.answers.forEach(a => ansBox.append(mathParas(a)));
    if (!q.answers.length) ansBox.append(h('p', { text: '（本题暂无参考答案）' }));
    ansPanel.append(ansBox);
    card.append(ansPanel);
    card.append(explanationPanel(q, passage));

    const mark = status => {
      const res = store.setSubjectiveMark(q.uid, status);
      renderCard(); renderStats();
      if (!res) { toast('已取消标记', 'info', 1400); return; }
      if (status === 'know') {
        if (res.graduated) toast('●● 连续掌握 2 次，错题已消灭出库！', 'ok', 3200);
        else if (res.inBook) toast('✓ 已记 1 次「会了」· 还差 1 次出库', 'ok', 2400);
        else toast('✓ 已标记「会了」', 'ok');
      } else {
        toast('已标记「不会」，自动加入错题本', 'warn');
      }
      setTimeout(() => {
        if (currentUid() !== q.uid || openModals.length) return;
        computeList(q.uid);
        if (currentUid() === q.uid && S.idx < S.list.length - 1) S.idx++;
        S.pending = [];
        renderCard(); renderDock();
        scrollCardTop();
      }, 380);
    };
    card.append(h('div', { class: 'qz-selfmark' },
      h('span', { class: 'hint', text: '对照解析自评：标「不会」自动入错题本；标记后自动进入下一题。' }),
      h('button', { class: 'qz-btn ok' + (rec.status === 'know' ? ' on' : ''), onclick: () => mark('know') }, '✓ 会了'),
      h('button', { class: 'qz-btn bad' + (rec.status === 'unsure' ? ' on' : ''), onclick: () => mark('unsure') }, '✗ 不会')));
  }

  function renderDock() {
    dockPos.textContent = '';
    if (S.list.length) {
      dockPos.append('第 ', h('b', { text: String(S.idx + 1) }), ' / ', String(S.list.length), ' 题');
    } else {
      dockPos.append(h('b', { text: '0' }), ' / 0 题');
    }
    jumpInput.value = S.list.length ? String(S.idx + 1) : '';
    jumpInput.max = String(S.list.length || 1);
    jumpInput.disabled = !S.list.length;
    btnPrev.disabled = S.idx <= 0;
    btnNext.disabled = S.idx >= S.list.length - 1;
  }

  function renderSheet() {
    sheetGrid.textContent = '';
    const countEl = sheet.querySelector('#qz-sheet-count');
    const ex = S.mode === 'exam' ? exam() : null;
    sheetLegend.textContent = '';
    if (ex) {
      const answered = ex.uids.filter(u => (ex.answers[u] || []).length).length;
      if (countEl) countEl.textContent = `${S.list.length} 题 · 已答 ${answered}`;
      sheetLegend.append(
        h('span', {}, h('i', { class: 'qz-dot', style: 'background:var(--qz-border)' }), '未答'),
        h('span', {}, h('i', { class: 'qz-dot', style: 'background:var(--qz-info)' }), '已答'),
        h('span', {}, h('i', { class: 'qz-dot', style: 'background:var(--qz-warn)' }), '⚑ 存疑'),
        h('span', {}, h('i', { class: 'qz-dot', style: 'background:var(--qz-accent)' }), '当前题'));
    } else {
      if (countEl) countEl.textContent = `${S.list.length} 题`;
      sheetLegend.append(
        h('span', {}, h('i', { class: 'qz-dot', style: 'background:var(--qz-border)' }), '未做'),
        h('span', {}, h('i', { class: 'qz-dot', style: 'background:var(--qz-ok)' }), '已掌握'),
        h('span', {}, h('i', { class: 'qz-dot', style: 'background:var(--qz-bad)' }), '错题'),
        h('span', {}, h('i', { class: 'qz-dot', style: 'background:var(--qz-warn)' }), '★ 收藏'),
        h('span', {}, h('i', { class: 'qz-dot', style: 'background:var(--qz-info)' }), '●○ 连对出库进度'));
    }
    S.list.forEach((q, i) => {
      if (ex) {
        const answered = (ex.answers[q.uid] || []).length >0;
        let cls = 'qz-cell' + (answered ? ' done' : '');
        if (i === S.idx) cls += ' cur';
        const cell = h('button', {
          class: cls,
          title: `${q.chapter} · ${answered ? '已答' : '未答'}${ex.flags[q.uid] ? ' · ⚑ 存疑' : ''}`,
          onclick: () => { S.idx = i; store.patchExam({ idx: i }); S.pending = []; renderCard(); renderDock(); toggleSheet(false); scrollCardTop(); }
        }, String(i + 1));
        if (ex.flags[q.uid]) cell.append(h('span', { class: 'fav flag', text: '⚑' }));
        sheetGrid.append(cell);
        return;
      }
      const r = store.getRecord(q.uid);
      let cls = 'qz-cell';
      if (r && (r.status === 'know' || r.status === 'correct')) cls += ' ok';
      else if (r && (r.status === 'unsure' || r.status === 'wrong')) cls += ' bad';
      if (i === S.idx) cls += ' cur';
      const cell = h('button', { class: cls, title: q.chapter + ' · ' + q.type, onclick: () => { S.idx = i; S.pending = []; syncCrossBank(); store.savePrefs({ last: { [S.bankId]: q.uid } }); renderCard(); renderDock(); toggleSheet(false); scrollCardTop(); } }, String(i + 1));
      if (store.isFavorite(q.uid)) cell.append(h('span', { class: 'fav', text: '★' }));
      const mi = store.mistakeInfo(q.uid);
      if (mi.inBook) {
        cell.append(h('span', { class: 'prog', text: streakDots(mi) }));
        cell.title += ` · 消灭进度 ${mi.streak}/${mi.target}`;
      }
      sheetGrid.append(cell);
    });
  }

  function toggleSheet(force) {
    S.sheetOpen = force == null ? !S.sheetOpen : force;
    sheet.classList.toggle('open', S.sheetOpen);
    sheetScrim.classList.toggle('open', S.sheetOpen);
    btnSheet.classList.toggle('on', S.sheetOpen);
    if (S.sheetOpen) renderSheet();
  }

  /* ---------- 手写草稿纸 ---------- */
  function syncPadButtons() {
    const uid = currentUid();
    const n = uid ? pad.pageCount(uid) : 0;
    const label = '✎ 草稿纸' + (n ? ` · ${n}页` : '');
    btnPad.textContent = label;
    btnPad.classList.toggle('on', pad.isOpen());
    const cardBtn = cardWrap.querySelector('.qz-btn.pad');
    if (cardBtn) { cardBtn.textContent = label; cardBtn.classList.toggle('on', pad.isOpen()); }
    syncCompare();
  }

  function togglePad() {
    if (!currentUid()) { toast('当前没有题目，先选一道题再打草稿', 'warn'); return; }
    pad.toggle();
    syncPadButtons();
  }

  /* ---------- 作答 ---------- */
  function scrollCardTop() {
    scrollViewTop();
  }

  function answerObjective(q, choice) {
    if (!choice.length) return;
    const correct = sameSet(choice, q.answer);
    const info = store.recordObjective(q.uid, choice, correct);
    S.pending = [];
    renderCard(); renderStats();
    if (correct) {
      if (info.graduated) toast('●● 连续掌握 2 次，错题已消灭出库！', 'ok', 3200);
      else if (info.inBook) toast('✓ 回答正确 · 消灭进度 ●○ 还差 1 次出库', 'ok', 2600);
      else toast('✓ 回答正确', 'ok');
    } else {
      toast(info.wasIn ? '✗ 回答错误 · 消灭进度已清零，需重新连对 2 次' : '✗ 回答错误，已自动加入错题本', 'bad');
    }
  }

  function step(d) {
    if (!S.list.length) return;
    const n = S.idx + d;
    if (n < 0 || n >= S.list.length) return;
    S.idx = n;
    S.pending = [];
    if (S.mode === 'exam') store.patchExam({ idx: n });
    syncCrossBank();
    store.savePrefs({ last: { [S.bankId]: currentUid() } });
    renderCard(); renderDock();
    if (S.sheetOpen) renderSheet();
    scrollCardTop();
  }

  /** 跨题库专刷切题时，把当前题库语境同步到导航条（不重置筛选） */
  function syncCrossBank() {
    const q = current();
    if (S.drillUids && q && q.bankId !== S.bankId) {
      S.bankId = q.bankId;
      store.savePrefs({ bankId: q.bankId });
      syncDrillNav();
    }
  }

  function onJump() {
    const v = parseInt(jumpInput.value, 10);
    if (!S.list.length || isNaN(v)) return;
    const n = Math.min(Math.max(v, 1), S.list.length) - 1;
    if (n === S.idx) { renderDock(); return; }
    S.idx = n; S.pending = [];
    if (S.mode === 'exam') store.patchExam({ idx: n });
    syncCrossBank();
    store.savePrefs({ last: { [S.bankId]: currentUid() } });
    renderCard(); renderDock();
  }

  /* ---------- 循证联动 ---------- */
  function buildReviewCard(q) {
    const rec = store.getRecord(q.uid);
    const pg = parsePassage(q);
    return {
      id: q.uid,
      bank: bank()?.name || '',
      kind: KIND_LABEL[q.kind],
      type: q.type,
      chapter: q.chapter,
      paper: q.paper || '',
      stem: pg ? pg.question : stripHead(q.stem),
      passage: pg ? pg.title : '',
      myAnswer: myAnswerText(q, rec),
      answer: isSubjectiveKind(q.kind) ? q.answers.join('\n') : q.answer.join('、'),
      explanation: q.explanation,
      source: q.source,
      causes: rec?.causeTags || [],
      reviewNote: rec?.reviewNote || '',
      tags: [q.chapter, q.type, ...(rec?.causeTags || [])].filter(Boolean),
      createdAt: new Date().toISOString()
    };
  }

  function saveReviewCard(q) {
    const card = buildReviewCard(q);
    if (typeof hooks.onSaveReviewCard === 'function') {
      try {
        hooks.onSaveReviewCard(card);
        toast('✓ 已存入统一复习卡', 'ok');
      } catch (e) {
        toast('复习卡保存失败：' + e.message, 'bad');
      }
      return;
    }
    const m = openModal({
      title: '复习卡预览 · 独立预览模式',
      body: [
        h('div', { class: 'qz-notice info', text: '当前为独立预览模式，暂时无法直接写入统一复习卡。以下为本次生成的卡片内容。' }),
        h('pre', { class: 'qz-pre', text: JSON.stringify(card, null, 2) })
      ],
      foot: h('button', { class: 'qz-btn primary', onclick: () => m.close() }, '知道了')
    });
    toast('已生成复习卡预览内容', 'info');
  }

  function askTutor(q, opts = {}) {
    const rec = store.getRecord(q.uid);
    const withDraft = !!opts.draftSummary;
    const payload = {
      uid: q.uid,
      bank: bank()?.name || '',
      kind: KIND_LABEL[q.kind],
      stem: stripHead(q.stem),
      myAnswer: withDraft ? '' : myAnswerText(q, rec),
      answer: withDraft ? '' : (isSubjectiveKind(q.kind) ? q.answers.join('\n') : q.answer.join('、')),
      explanation: withDraft ? '' : q.explanation,
      source: q.source,
      draftSummary: opts.draftSummary || '',
      draftImage: opts.draftImage || '',
      prompt: withDraft
        ? '我带来了自己的草稿推演。请基于我的草稿逐步诊断：哪里卡住 / 走偏？用启发追问引导我，不要直接给出最终答案。'
        : '请围绕这道题帮我分析：我的作答哪里有问题？给出关键思路、易错点与一道变式练习。'
    };
    if (typeof hooks.onAskTutor === 'function') {
      try {
        hooks.onAskTutor(payload);
        toast(withDraft ? '✓ 已带本题 + 草稿摘要送入「辅助学习」（不含答案）' : '✓ 已发送到「辅助学习」模块追问', 'ok');
      } catch (e) {
        toast('发送失败：' + e.message, 'bad');
      }
      return;
    }
    const m = openModal({
      title: '辅助学习追问 · 独立预览模式',
      body: [
        h('div', { class: 'qz-notice info', text: '当前为独立预览模式，暂时无法直接送入「辅助学习」。以下为即将发送的内容。' }),
        h('pre', { class: 'qz-pre', text: JSON.stringify(payload, null, 2) })
      ],
      foot: h('button', { class: 'qz-btn primary', onclick: () => m.close() }, '知道了')
    });
    toast('已生成辅助学习内容预览', 'info');
  }

  function getLlm() {
    try {
      const c = typeof hooks.getLlmConfig === 'function' ? hooks.getLlmConfig() : null;
      return c && c.baseUrl && c.apiKey && c.model ? c : null;
    } catch { return null; }
  }

  async function askHint(q, btn) {
    const llm = getLlm();
    if (!llm) {
      toast('AI 提示需要模型配置：请点右上角「模型与工具设置」填写 OpenAI 兼容接口。当前仍可刷内置题库、存入复习卡或去辅助学习追问。', 'warn', 4600);
      return;
    }
    btn.disabled = true;
    btn.textContent = '✦ 提示生成中…';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90000);
    try {
      const res = await fetch(apiBase + '/api/quiz/hint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          llm,
          question: { stem: q.stem, kind: q.kind, options: q.options, chapter: q.chapter, type: q.type },
          myAnswer: myAnswerText(q, store.getRecord(q.uid))
        })
      });
      const data = await readResponseJson(res, 'AI 提示服务未返回有效 JSON 结果。');
      if (!res.ok || data?.error) throw responseError(res, data, 'AI 提示服务未返回有效结果。');
      const hint = typeof data?.hint === 'string' ? data.hint.trim() : '';
      if (!hint) throw new Error('模型未返回有效提示内容，请重试。');
      S.hints.set(q.uid, hint);
      renderCard();
      toast('✦ 已生成一步提示（不剧透答案）', 'info');
    } catch (e) {
      toast('AI 提示失败：' + (e.name === 'AbortError' ? '请求超时' : e.message), 'bad', 4200);
      btn.disabled = false;
      btn.textContent = '✦ AI 给一步提示';
    } finally {
      clearTimeout(timer);
    }
  }

  /* ---------- AI 出题 ---------- */
  function openGenerateModal() {
    const llm = getLlm();
    const notice = llm
      ? h('div', { class: 'qz-notice info', text: `已读取模型配置：${llm.model}。粘贴讲义或复习卡内容，AI 将生成带解析的客观练习题并自动存为新题库。` })
      : h('div', { class: 'qz-notice', text: '未检测到模型配置：请点右上角「模型与工具设置」配置模型。配置前可先使用内置题库或导入题库。' });
    const ta = h('textarea', { class: 'qz-input', rows: '8', placeholder: '粘贴讲义 / 复习卡 / 笔记内容…\n例如：「光合作用分光反应与暗反应：光反应在类囊体薄膜上进行，水光解产生 O₂ 与 [H]……」' });
    const countSel = h('select', { class: 'qz-select' }, ...[3, 5, 8].map(n => h('option', { value: String(n), text: n + ' 题', selected: n === 5 })));
    const diffSel = h('select', { class: 'qz-select' }, ...['基础', '进阶', '挑战'].map((d, i) => h('option', { value: d, text: d, selected: i === 1 })));
    const typeChecks = ['single', 'multi', 'judge'].map(k => h('label', { class: 'qz-check' }, h('input', { type: 'checkbox', value: k, checked: k !== 'multi' }), KIND_LABEL[k]));
    const status = h('div', {});
    const submit = h('button', { class: 'qz-btn primary', disabled: !llm }, '✦ 生成练习题');
    const m = openModal({
      title: 'AI 从讲义 / 复习卡生成练习题',
      body: [
        notice,
        h('div', { class: 'row' }, h('label', { text: '题数' }), countSel, h('label', { text: '难度' }), diffSel),
        h('div', { class: 'row' }, h('label', { text: '题型' }), ...typeChecks),
        ta, status
      ],
      foot: [h('button', { class: 'qz-btn', onclick: () => m.close() }, '取消'), submit]
    });
    submit.addEventListener('click', async () => {
      const text = ta.value.trim();
      const types = typeChecks.map(c => c.querySelector('input')).filter(i => i.checked).map(i => i.value);
      status.textContent = '';
      if (!text) { status.append(h('div', { class: 'qz-notice bad', text: '请先粘贴讲义 / 复习卡内容。' })); return; }
      if (!types.length) { status.append(h('div', { class: 'qz-notice bad', text: '请至少勾选一种题型。' })); return; }
      submit.disabled = true;
      submit.textContent = '✦ 生成中…（约 10–40 秒）';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 120000);
      try {
        const res = await fetch(apiBase + '/api/quiz/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({ llm, text, count: parseInt(countSel.value, 10), types, difficulty: diffSel.value })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        const name = `AI 生成 · ${today()}`;
        const { bank: newBank, errors } = store.importBank({ name, questions: data.questions || [] }, name);
        m.close();
        switchBank(newBank.id);
        toast(`✓ 已生成「${newBank.name}」${newBank.questions.length} 题`, 'ok', 3600);
        if (errors.length) toast(`有 ${errors.length} 条生成结果不合格已被过滤`, 'warn', 3600);
      } catch (e) {
        status.append(h('div', { class: 'qz-notice bad', text: '生成失败：' + (e.name === 'AbortError' ? '请求超时，请重试或减少题数。' : e.message) }));
        submit.disabled = false;
        submit.textContent = '✦ 生成练习题';
      } finally {
        clearTimeout(timer);
      }
    });
  }

  /* ---------- 导入题库 ---------- */
  const JSON_EXAMPLE = JSON.stringify([
    {
      id: 1, type: 'single', chapter: '示例章节',
      stem: '光合作用的光反应发生在叶绿体的哪个部位？',
      options: ['基质', '类囊体薄膜', '外膜', '内膜'],
      answer: 'B',
      explanation: '光反应依赖类囊体薄膜上的光合色素与电子传递链；暗反应（卡尔文循环）发生在基质。',
      source: '《生物学》必修一 · 光合作用章节'
    },
    {
      id: 2, type: 'judge', chapter: '示例章节',
      stem: '加速度为零时，物体一定处于静止状态。',
      answer: false,
      explanation: '匀速直线运动的加速度同样为零，但物体在运动。',
      source: '《物理学》必修一 · 牛顿运动定律'
    }
  ], null, 2);
  const TEXT_EXAMPLE = `# 题库：我的刷题本
[单选] 光合作用的主要场所是？
A. 线粒体
B. 叶绿体
C. 核糖体
D. 高尔基体
答案：B
解析：光反应与暗反应均在叶绿体中进行。
来源：《生物学》必修一

[判断] 加速度为零时物体一定静止。
答案：错
解析：匀速直线运动加速度也为零。

[主观] 简述随机化在实验设计中的作用。
答案：均衡已知与未知混杂因素，使组间差异可归因于干预。
解析：随机分配让混杂因素在期望意义上均衡分布。
来源：Schulz & Grimes, The Lancet 2002`;

  function openImportModal() {
    const courses = (Array.isArray(hooks.courses) ? hooks.courses : [])
      .map(c => typeof c === 'string' ? { id: c, name: c } : { id: String(c?.id ?? c?.name ?? ''), name: String(c?.name ?? c?.id ?? '') })
      .filter(c => c.id && c.name);
    const courseSel = courses.length
      ? h('select', { class: 'qz-select' }, h('option', { value: '', text: '不绑定课程' }), ...courses.map(c => h('option', { value: c.id, text: c.name })))
      : null;
    const nameInput = h('input', { class: 'qz-input grow', type: 'text', placeholder: '题库名称（可选，JSON 内 name 或文本首行可自动识别）' });
    const ta = h('textarea', { class: 'qz-input', rows: '10', placeholder: '粘贴 JSON（兼容 questions.json 数学真题格式 / 标准客观题格式）或简易文本…' });
    const fileInput = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none' });
    const status = h('div', {});
    fileInput.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      try {
        ta.value = await f.text();
        if (!nameInput.value.trim()) nameInput.value = f.name.replace(/\.json$/i, '');
        status.textContent = '';
        status.append(h('div', { class: 'qz-notice info', text: `已读入文件「${f.name}」（${(f.size / 1024).toFixed(1)} KB），点「导入题库」完成解析。` }));
      } catch (e) {
        status.append(h('div', { class: 'qz-notice bad', text: '文件读取失败：' + e.message }));
      }
      fileInput.value = '';
    });
    const submit = h('button', { class: 'qz-btn primary' }, '⇧ 导入题库');
    const btnCodeDemo = h('button', {
      class: 'qz-btn ghost tiny', title: '载入 3 题 LeetCode 式算法演示样例（左题右码排版）',
      onclick: async () => {
        try {
          const res = await fetch(assetsBase + 'code-demo.json');
          if (!res.ok) throw new Error('HTTP ' + res.status);
          ta.value = await res.text();
          if (!nameInput.value.trim()) nameInput.value = '算法演示 · 代码题样例';
          status.textContent = '';
          status.append(h('div', { class: 'qz-notice info', text: '已载入代码算法演示样例（3 题），点「导入题库」即可体验 LeetCode 式左题右码排版。' }));
        } catch (e) {
          status.textContent = '';
          status.append(h('div', { class: 'qz-notice bad', text: '代码样例加载失败：' + e.message }));
        }
      }
    }, '填入代码题 JSON 示例');
    const m = openModal({
      title: '导入 / 新建题库',
      body: [
        h('div', { class: 'qz-notice info', text: '支持四种格式：① questions.json 数学真题格式（q / a / sol，自动提取【来源】）；② 标准客观题 JSON（type / stem / options / answer / explanation / source）；③ 简易文本（[单选] / [多选] / [判断] / [主观] 分块）；④ 代码算法题 JSON（type: code / stem / examples / constraints / starterCode / solutionCode / complexity）。' }),
        h('div', { class: 'row' }, h('label', { text: '名称' }), nameInput),
        courseSel ? h('div', { class: 'row' }, h('label', { text: '绑定课程' }), courseSel, h('span', { class: 'qz-chip', text: '来自课表 hooks.courses' })) : null,
        h('div', { class: 'row' },
          h('button', { class: 'qz-btn', onclick: () => fileInput.click() }, '⇧ 选择 .json 文件'),
          h('button', { class: 'qz-btn ghost tiny', onclick: () => { ta.value = JSON_EXAMPLE; } }, '填入客观题 JSON 示例'),
          h('button', { class: 'qz-btn ghost tiny', onclick: () => { ta.value = TEXT_EXAMPLE; } }, '填入文本格式示例'),
          btnCodeDemo),
        h('button', { class: 'qz-btn qz-smart-entry', title: '按题号 / 选项 / 答案自动切分整卷，预览后一键入库', onclick: () => { m.close(); openSmartImportModal(); } }, '✂ 智能切题导入（支持 .docx / 粘贴整卷文本）'),
        ta, status, fileInput
      ],
      foot: [h('button', { class: 'qz-btn', onclick: () => m.close() }, '取消'), submit]
    });
    submit.addEventListener('click', () => {
      status.textContent = '';
      try {
        const course = courseSel ? (courses.find(c => c.id === courseSel.value) || null) : null;
        const { bank: newBank, errors } = store.importBank(ta.value, nameInput.value.trim(), course);
        m.close();
        switchBank(newBank.id);
        toast(`✓ 已导入「${newBank.name}」${newBank.questions.length} 题`, 'ok', 3600);
        if (errors.length) toast(`${errors.length} 条数据不合格已跳过：${errors[0]}`, 'warn', 4600);
      } catch (e) {
        status.append(h('div', { class: 'qz-notice bad', text: e.message }));
      }
    });
  }

  /* ---------- W6.8 · 智能切题导入（.docx / 粘贴整卷文本） ---------- */
  const SMART_EXAMPLE = `1. 循证学习中，「一手来源」指的是？
A. 百科词条的转述
B. 论文原文、官方原表等原始出处
C. 社交媒体热评
D. 二手博客总结
答案：B
解析：一手来源是结论的直接出处，转述与评论均属二手。

2、随机分组可以均衡已知与未知混杂因素。
答案：对
解析：随机分配让混杂因素在期望意义上均衡分布。

第3题 以下哪些属于区间估计的正确解读？
A. 置信区间描述点估计的不确定性
B. 95% 置信区间意味着参数有 95% 概率落在本区间
C. 区间宽度随样本量增大而收缩
D. 区间上限就是实际差值
答案：AC
解析：频率学派区间指重复抽样覆盖率；上限不是实际差值。`;

  function openSmartImportModal() {
    let splitExamQuestions = null;
    const ta = h('textarea', { class: 'qz-input', rows: '8', placeholder: '粘贴整卷文本：按题号（1. / 1、 / 第1题 / Q1.）、选项（A.–D.）与「答案：」「解析：」自动切题…' });
    const docInput = h('input', { type: 'file', accept: '.docx', style: 'display:none' });
    const nameInput = h('input', { class: 'qz-input grow', type: 'text', placeholder: '题库名称（可选）' });
    const status = h('div', {});
    const previewWrap = h('div', { class: 'qz-smart-preview' });
    let parsed = [];
    const confirmBtn = h('button', { class: 'qz-btn primary', disabled: true }, '✓ 确认入库开刷');
    const previewBtn = h('button', { class: 'qz-btn' }, '✂ 切题预览');

    function renderPreview() {
      previewWrap.textContent = '';
      parsed.forEach((q, i) => {
        const row = h('label', { class: 'qz-smart-row' });
        const check = h('input', { type: 'checkbox', checked: true });
        check.addEventListener('change', () => { q._enabled = check.checked; syncConfirm(); });
        q._enabled = true;
        const kindLabel = { single: '单选', multi: '多选', judge: '判断', subjective: '主观' }[q.type] || q.type;
        const info = h('div', { class: 'qz-smart-info' },
          h('div', { class: 'qz-smart-stem' },
            h('span', { class: 'qz-tag kind', text: kindLabel }),
            h('span', { text: ` ${q.id}. ${q.stem.split('\n')[0].slice(0, 60)}` })),
          h('div', { class: 'qz-smart-meta', text: `${q.options.length ? q.options.length + ' 选项 · ' : ''}答案：${Array.isArray(q.answer) ? q.answer.join('') : String(q.answer).slice(0, 24) || '（未提供）'}${q.missingAnswer ? ' · 缺答案，按主观题导入' : ''}` }));
        row.append(check, info);
        previewWrap.append(row);
      });
      syncConfirm();
    }
    function syncConfirm() {
      const n = parsed.filter(q => q._enabled !== false).length;
      confirmBtn.disabled = !n;
      confirmBtn.textContent = n ? `✓ 确认入库开刷（${n} 题）` : '✓ 确认入库开刷';
    }

    previewBtn.addEventListener('click', async () => {
      status.textContent = '';
      try {
        if (!splitExamQuestions) ({ splitExamQuestions } = await import('../../src/views/doc-import.js'));
        parsed = splitExamQuestions(ta.value);
        if (!parsed.length) {
          previewWrap.textContent = '';
          status.append(h('div', { class: 'qz-notice bad', text: '未识别到题目：请确认文本含题号（1. / 1、 / 第1题 / Q1.）。' }));
          syncConfirm();
          return;
        }
        renderPreview();
        status.append(h('div', { class: 'qz-notice info', text: `已切出 ${parsed.length} 题，可取消勾选不需要的题目，确认后一键入库开刷。` }));
      } catch (e) {
        status.append(h('div', { class: 'qz-notice bad', text: '切题失败：' + e.message }));
      }
    });

    docInput.addEventListener('change', async () => {
      const f = docInput.files?.[0];
      docInput.value = '';
      if (!f) return;
      status.textContent = '';
      try {
        const { readDocx } = await import('../../src/views/doc-import.js');
        const { paragraphs } = await readDocx(f);
        ta.value = paragraphs.map(p => p.text).join('\n');
        if (!nameInput.value.trim()) nameInput.value = f.name.replace(/\.docx$/i, '');
        status.append(h('div', { class: 'qz-notice info', text: `已解析 Word 试卷「${f.name}」（${paragraphs.length} 段），点「✂ 切题预览」继续。` }));
      } catch (e) {
        status.append(h('div', { class: 'qz-notice bad', text: 'Word 解析失败：' + e.message }));
      }
    });

    const m = openModal({
      title: '✂ 智能切题导入（.docx / 粘贴整卷文本）',
      body: [
        h('div', { class: 'qz-notice info', text: '自动按题号（1. / 1、 / 第1题 / Q1.）、选项（A.–D.）与「答案：」「解析：」切分整卷，预览确认后一键入库为自定义题库开刷。缺答案的题目按主观题保留。' }),
        h('div', { class: 'row' }, h('label', { text: '名称' }), nameInput),
        h('div', { class: 'row' },
          h('button', { class: 'qz-btn', onclick: () => docInput.click() }, '⇧ 选择 .docx 试卷'),
          h('button', { class: 'qz-btn ghost tiny', onclick: () => { ta.value = SMART_EXAMPLE; } }, '填入示例整卷'),
          previewBtn),
        ta, status, previewWrap, docInput
      ],
      foot: [h('button', { class: 'qz-btn', onclick: () => m.close() }, '取消'), confirmBtn]
    });

    confirmBtn.addEventListener('click', () => {
      const picked = parsed.filter(q => q._enabled !== false).map(({ _enabled, missingAnswer, ...q }) => q);
      if (!picked.length) return;
      try {
        const name = nameInput.value.trim() || `智能切题 · ${today()}`;
        const { bank: newBank, errors } = store.importBank({ name, questions: picked }, name);
        m.close();
        switchBank(newBank.id);
        toast(`✓ 已入库「${newBank.name}」${newBank.questions.length} 题，开刷`, 'ok', 3600);
        if (errors.length) toast(`${errors.length} 条数据不合格已跳过：${errors[0]}`, 'warn', 4600);
      } catch (e) {
        status.append(h('div', { class: 'qz-notice bad', text: e.message }));
      }
    });
  }

  /* ---------- 数据导出 / 恢复 ---------- */
  function exportData() {
    const blob = new Blob([JSON.stringify(store.exportData(), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `quiz-data-${today()}.json` });
    rootEl.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('✓ 已导出进度、错题本、收藏夹与自定义题库', 'ok');
  }

  async function onRestoreFile() {
    const f = restoreInput.files?.[0];
    restoreInput.value = '';
    if (!f) return;
    let obj;
    try {
      obj = JSON.parse(await f.text());
    } catch (e) {
      toast('文件不是合法 JSON：' + e.message, 'bad', 4200);
      return;
    }
    confirmModal('导入数据将覆盖当前做题进度、错题本、收藏夹与自定义题库，确定继续？', () => {
      try {
        store.importData(obj);
        S.bankId = store.prefs.bankId;
        S.filters = { ...store.prefs.filters };
        S.order = store.prefs.order; S.seed = store.prefs.seed;
        rebuildFilterOptions();
        computeList(store.prefs.last[S.bankId] || null);
        renderStats(); renderCard(); renderDock(); syncOrder(); syncViewUI();
        toast('✓ 数据已恢复', 'ok');
      } catch (e) {
        toast('恢复失败：' + e.message, 'bad', 4200);
      }
    }, '覆盖导入');
  }

  /* ---------- 键盘 ---------- */
  function onKeydown(e) {
    if (rootEl.closest('[hidden]')) return;
    if (openModals.length) {
      if (e.key === 'Escape') openModals[openModals.length - 1].close();
      return;
    }
    if (S.sheetOpen && e.key === 'Escape') { toggleSheet(false); return; }
    if (pad.isOpen() && e.key === 'Escape') { pad.close(); syncPadButtons(); return; }
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const inQuestionView = S.subview === 'drill' || (S.subview === 'exam' && S.mode === 'exam');
    if (!inQuestionView) return;
    if ((e.key === 'd' || e.key === 'D') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); togglePad(); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); step(1); return; }
    if (S.mode === 'exam') {
      if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); flagCurrent(); return; }
      const qe = current();
      if (qe && !isSubjectiveKind(qe.kind) && /^[a-ce-oA-CE-O]$/.test(e.key)) {
        const key = e.key.toUpperCase();
        if (!qe.options.some(o => o.key === key)) return;
        e.preventDefault();
        const picked = exam().answers[qe.uid] || [];
        if (qe.kind === 'multi') store.examAnswer(qe.uid, picked.includes(key) ? picked.filter(k => k !== key) : [...picked, key]);
        else store.examAnswer(qe.uid, [key]);
        renderCard();
      }
      return;
    }
    const q = current();
    if (!q) return;
    const rec = store.getRecord(q.uid);
    const answered = !!rec && (rec.status === 'correct' || rec.status === 'wrong');
    if (!isSubjectiveKind(q.kind) && !answered && /^[a-ce-oA-CE-O]$/.test(e.key)) {
      const key = e.key.toUpperCase();
      const opt = q.options.find(o => o.key === key);
      if (!opt) return;
      e.preventDefault();
      if (q.kind === 'multi') {
        const i = S.pending.indexOf(key);
        if (i >= 0) S.pending.splice(i, 1); else S.pending.push(key);
        renderCard();
      } else {
        answerObjective(q, [key]);
      }
      return;
    }
    if (e.key === 'Enter') {
      if (q.kind === 'multi' && !answered && S.pending.length) { e.preventDefault(); answerObjective(q, [...S.pending]); }
      else if (isSubjectiveKind(q.kind) && !rec?.revealed) { e.preventDefault(); store.setRevealed(q.uid); renderCard(); }
    }
  }
  document.addEventListener('keydown', onKeydown);

  function onDocSelChange() {
    if (!S.split || !pendingSel.length) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && !S.split.body.contains(sel.anchorNode)) {
      pendingSel = [];
      updateHlUI();
    }
  }
  document.addEventListener('selectionchange', onDocSelChange);

  /* ---------- 订阅与初始化 ---------- */
  const unsub = store.subscribe(ev => {
    if (ev.type === 'exam') {
      syncExamChips();
      if (S.sheetOpen) renderSheet();
      return;
    }
    if (ev.type === 'banks') {
      const hidden = new Set(store.hiddenBanks);
      const cur = store.getBank(S.bankId);
      if (cur?.official && hidden.has(cur.id)) {
        const next = store.banks.find(b => !b.archive && !(b.official && hidden.has(b.id)));
        if (next && S.subview === 'drill') { void switchBank(next.id); return; }
        if (next) S.bankId = next.id;
      }
      if (!store.getBank(S.bankId)) S.bankId = store.prefs.bankId;
      rebuildFilterOptions();
      computeList(currentUid());
      renderStats(); renderCard(); renderDock(); syncViewUI();
      return;
    }
    renderStats();
    if (S.subview === 'insights') void renderInsightsPage();
    if (S.subview === 'mistakes') void renderMistakes();
    if (S.sheetOpen) renderSheet();
    if (S.subview === 'drill' && S.filters.status !== 'all' && !S.drillUids && !S.reviewUids) {
      computeList(currentUid());
      renderDock();
    }
  });

  rebuildFilterOptions();
  const ex0 = exam();
  /* 默认先见书架大厅；有续考 / 待复盘会话时精准落到模考子界面 */
  S.subview = ex0 ? 'exam' : 'hub';
  S.mode = ex0 ? (ex0.submitted ? 'report' : 'exam') : 'practice';
  if (ex0) S.bankId = ex0.bankId;
  computeList(store.prefs.last[S.bankId] || null);
  renderStats(); syncOrder(); renderCard(); renderDock();
  syncViewUI();

  return {
    store,
    drillMistakes,
    drillCourse,
    drillChapter,
    gotoQuestion,
    // W6.8：辅助学习「生成 3 道验收题」等外部模块一键入库开刷
    importAndDrill(name, questions) {
      const { bank: newBank, errors } = store.importBank({ name, questions }, name);
      void enterDrill(newBank.id);
      toast(`✓ 已入库「${newBank.name}」${newBank.questions.length} 题，开刷`, 'ok', 3200);
      if (errors.length) toast(`${errors.length} 条生成结果不合格已跳过`, 'warn', 3600);
      return newBank;
    },
    // W7E：统一导入中心直接导入外部错题，自动入库并标记进入错题本（计入 2 次出库进度）
    importMistakes(name, questions) {
      const { bank: newBank, errors } = store.importBank({ name: name || '外部导入错题', questions }, name || '外部导入错题');
      for (const q of newBank.questions) {
        if (isSubjectiveKind(q.kind)) store.setSubjectiveMark(q.uid, 'unsure');
        else store.recordObjective(q.uid, [], false);
      }
      openMistakes('mistakes');
      toast(`✓ 已导入 ${newBank.questions.length} 道错题到错题本`, 'ok', 3200);
      if (errors.length) toast(`${errors.length} 条格式不合格已跳过`, 'warn', 3600);
      return newBank;
    },
    // 资源包中心：远端题库会话挂载并直接开刷（不写 localStorage）
    openExternalPack(meta, rawJson) {
      const b = store.loadExternalPack(meta, rawJson);
      void enterDrill(b.id);
      toast(`已挂载「${b.name}」${b.questions.length} 题，开刷`, 'ok', 3200);
      return b;
    },
    refresh() { computeList(currentUid()); renderStats(); renderCard(); renderDock(); syncViewUI(); },
    destroy() {
      unsub();
      clearInterval(examTimer);
      document.removeEventListener('keydown', onKeydown);
      document.removeEventListener('selectionchange', onDocSelChange);
      document.removeEventListener('mousedown', onMoreOutside);
      document.removeEventListener('scroll', onMoreLayout, true);
      window.removeEventListener('resize', onMoreLayout);
      morePortal.remove();
      clearTimeout(searchTimer);
      clearTimeout(locateTimer);
      teardownSplit();
      pad.destroy();
      openModals.slice().forEach(m => m.close());
      rootEl.textContent = '';
      rootEl.classList.remove('quiz-root', 'qz-mode-exam', 'qz-mode-report', 'qz-compare', 'qz-wide');
      delete rootEl.dataset.subview;
    }
  };
}