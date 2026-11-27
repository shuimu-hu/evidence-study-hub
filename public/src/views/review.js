// 复习中心：统一知识记忆层（SM-2 集中翻卡 / 全部卡片库 / 跨模块学情画像 / Obsidian & Anki 导出）
import { byId, el } from '../dom.js';
import * as store from '../store.js';
import { createTabInk, syncTabInk } from '../tab-ink.js';
import { gotoQuizQuestion, gotoVocabWord, gotoQuizChapter, getQuizApi, gotoQuizMistakes } from './modules.js';

const DAY_MS = 86400000;
const MODULE_LABELS = { search: '一手检索', verify: '依据核查', quiz: '循证刷题', vocab: '英语词卡', tutor: '辅助学习', course: '网课收课', manual: '手动新建' };
const STATUS_LABELS = { new: '新卡', learning: '学习中', review: '复习中', mastered: '已掌握' };
const CAUSE_TAGS = ['概念混淆', '思路卡壳', '计算失误', '审题漏条件', '词汇障碍'];
const CARD_DELIMS = [
  { left: '\\[', right: '\\]', display: true },
  { left: '$$', right: '$$', display: true },
  { left: '\\(', right: '\\)', display: false },
  { left: '$', right: '$', display: false },
];

function typeset(node) {
  if (!window.renderMathInElement) return;
  try {
    window.renderMathInElement(node, { delimiters: CARD_DELIMS, throwOnError: false, strict: 'ignore', trust: false });
  } catch { /* 公式渲染失败不阻断展示 */ }
}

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

function cardStatus(card) { return card.srs?.status || 'new'; }
function isDue(card, now = Date.now()) {
  return !!card.srs && card.srs.status !== 'new' && card.srs.status !== 'mastered' && card.srs.nextReviewAt <= now;
}
function isNew(card) { return !card.srs || card.srs.status === 'new'; }

function courseLabel(card) {
  const byIdMatch = store.getCourses().find(c => String(c.id) === String(card.courseId));
  return byIdMatch?.name || card.courseName || '';
}

function cardFront(card) { return card.front || card.title || card.claim || '复习卡'; }

function cardBackText(card) {
  if (card.back) return card.back;
  if (Array.isArray(card.issues)) {
    const lines = [];
    if (card.claim) lines.push(`汇报句：${card.claim}`);
    for (const issue of card.issues) {
      lines.push(`${issue.claim} · ${issue.label}。${issue.reason}`);
      for (const { label, quote } of issue.citations || []) lines.push(`引文 ${label}：“${quote}”`);
    }
    return lines.join('\n');
  }
  return '';
}

function sanitizeTag(t) {
  return String(t || '').trim().replace(/\s+/g, '-').replace(/[^\w一-鿿-]/g, '');
}

function download(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = el('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function emptyCardIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'rv-empty-icon');
  const rect = document.createElementNS(ns, 'rect');
  rect.setAttribute('x', '5');
  rect.setAttribute('y', '4');
  rect.setAttribute('width', '22');
  rect.setAttribute('height', '24');
  rect.setAttribute('rx', '4');
  rect.setAttribute('stroke', 'currentColor');
  rect.setAttribute('stroke-width', '1.3');
  const line1 = document.createElementNS(ns, 'path');
  line1.setAttribute('d', 'M10 11h12M10 16h12M10 21h7');
  line1.setAttribute('stroke', 'currentColor');
  line1.setAttribute('stroke-width', '1.3');
  line1.setAttribute('stroke-linecap', 'round');
  svg.append(rect, line1);
  return svg;
}

export function initReview(hub) {
  const rootEl = byId('reviewSlot');
  let activeTab = 'today';
  const today = { queue: [], idx: 0, revealed: false, graded: 0 };
  const lib = { module: '', course: '', q: '' };
  let profileToken = 0;

  // ---- 骨架 ----
  const head = el('div', undefined, 'rv-head');
  const headText = el('div');
  headText.append(el('span', 'SPACED REPETITION · SM-2', 'rv-eyebrow'));
  headText.append(el('h2', '复习中心', 'rv-title'));
  headText.append(el('p', '全站存入的复习卡在这里集中记忆：到期翻卡、卡片管理与跨模块学情画像。', 'rv-sub'));
  head.append(headText);
  const tabs = el('div', undefined, 'rv-tabs');
  tabs.setAttribute('role', 'tablist');
  const tabDefs = [['today', '今日翻卡复习'], ['library', '全部卡片库'], ['profile', '跨模块学情画像']];
  const tabButtons = new Map();
  const tabCounts = new Map();
  for (const [id, label] of tabDefs) {
    const b = el('button', undefined, 'rv-tab');
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.append(el('span', label));
    const count = el('span', undefined, 'rv-tab-count');
    tabCounts.set(id, count);
    b.append(count);
    b.addEventListener('click', () => switchTab(id));
    tabButtons.set(id, b);
    tabs.append(b);
  }
  const panels = { today: el('div', undefined, 'rv-panel'), library: el('div', undefined, 'rv-panel'), profile: el('div', undefined, 'rv-panel') };
  const tabInk = createTabInk(tabs, 'rv-tab-ink', () => tabButtons.get(activeTab));
  rootEl.append(head, tabs, panels.today, panels.library, panels.profile);

  function syncTabCounts() {
    const cards = store.getReviewCards();
    const now = Date.now();
    tabCounts.get('today').textContent = String(cards.filter(c => isDue(c, now) || isNew(c)).length);
    tabCounts.get('library').textContent = String(cards.length);
    tabCounts.get('profile').textContent = '';
  }

  function switchTab(id) {
    activeTab = id;
    for (const [tid, b] of tabButtons) {
      b.classList.toggle('active', tid === id);
      b.setAttribute('aria-selected', String(tid === id));
    }
    syncTabInk(tabInk, tabButtons.get(id));
    for (const [tid, p] of Object.entries(panels)) p.hidden = tid !== id;
    if (id === 'today') { rebuildQueue(); renderToday(); }
    if (id === 'library') renderLibrary();
    if (id === 'profile') renderProfile();
  }

  // ---- Tab 1：今日翻卡复习 ----
  function rebuildQueue() {
    const cards = store.getReviewCards();
    const now = Date.now();
    const due = cards.filter(c => isDue(c, now)).sort((a, b) => a.srs.nextReviewAt - b.srs.nextReviewAt);
    const fresh = cards.filter(isNew);
    today.queue = [...due, ...fresh].map(c => c.id);
    today.idx = 0;
    today.revealed = false;
    today.graded = 0;
  }

  function currentCard() {
    while (today.idx < today.queue.length) {
      const card = store.getReviewCards().find(c => c.id === today.queue[today.idx]);
      if (card) return card;
      today.idx += 1;
    }
    return null;
  }

  function jumpButtons(card) {
    const row = el('div', undefined, 'rv-jumprow');
    if (card.uid) {
      const b = el('button', '→ 跳回原题（循证刷题）', 'rv-btn tiny');
      b.type = 'button';
      b.addEventListener('click', () => { void gotoQuizQuestion(card.uid); });
      row.append(b);
    }
    if (card.word) {
      const b = el('button', '→ 跳回词卡（英语词卡）', 'rv-btn tiny');
      b.type = 'button';
      b.addEventListener('click', () => { void gotoVocabWord(card.word); });
      row.append(b);
    }
    return row.childNodes.length ? row : null;
  }

  function renderCardBody(card, { withGrade }) {
    const box = el('div', undefined, 'rv-card');
    const meta = el('div', undefined, 'rv-cardmeta');
    meta.append(el('span', MODULE_LABELS[card.module] || '复习卡', 'rc-badge rc-' + (card.module || 'other')));
    const status = cardStatus(card);
    meta.append(el('span', STATUS_LABELS[status] || status, 'rv-status rv-status-' + status));
    const course = courseLabel(card);
    if (course) meta.append(el('span', course, 'rv-course-tag'));
    if (card.srs && card.srs.status !== 'new') meta.append(el('span', `间隔 ${card.srs.interval} 天 · EF ${card.srs.ease}`, 'rv-cardpos'));
    box.append(meta);

    const front = el('div', cardFront(card), 'rv-front');
    box.append(front);

    const back = el('div', undefined, 'rv-back');
    back.hidden = !today.revealed;
    if (Array.isArray(card.issues)) {
      if (card.claim) back.append(el('p', `汇报句：${card.claim}`, 'rv-claim'));
      for (const issue of card.issues) {
        const block = el('div', undefined, 'rv-issue');
        block.append(el('p', `${issue.claim} · ${issue.label}。${issue.reason}`));
        for (const { label, quote } of issue.citations || []) {
          block.append(el('p', `${label} · “${quote}”`, 'rv-quote'));
        }
        back.append(block);
      }
    } else if (card.back) {
      back.append(el('div', card.back, 'rv-backtext'));
    }
    const tags = (card.tags || []).filter(Boolean);
    if (tags.length) {
      const row = el('div', undefined, 'qa-tags');
      tags.forEach(t => row.append(el('span', String(t), 'qa-tag')));
      back.append(row);
    }
    if (card.source) back.append(el('p', `来源：${card.source}`, 'rv-source'));
    const jump = jumpButtons(card);
    if (jump) back.append(jump);
    box.append(back);

    if (withGrade) {
      if (!today.revealed) {
        const reveal = el('button', '显示背面 (Space)', 'rv-btn primary rv-reveal');
        reveal.type = 'button';
        reveal.addEventListener('click', revealBack);
        box.append(reveal);
        front.addEventListener('click', revealBack);
        front.classList.add('rv-front-click');
      } else {
        const gradeRow = el('div', undefined, 'rv-graderow');
        const defs = [[1, '1 · 忘了', '重来 · 1 天后', 'g1'], [3, '2 · 模糊', '缩短间隔', 'g2'], [5, '3 · 记牢', '间隔递增', 'g3']];
        for (const [q, label, hint, cls] of defs) {
          const b = el('button', undefined, 'rv-grade ' + cls);
          b.type = 'button';
          b.append(el('b', label), el('small', hint));
          b.addEventListener('click', () => grade(q));
          gradeRow.append(b);
        }
        box.append(gradeRow);
        box.append(el('p', '按 1 / 2 / 3 快速评定', 'rv-kbd-hint'));
      }
    }
    typeset(box);
    return box;
  }

  function revealBack() {
    if (today.revealed || !currentCard()) return;
    today.revealed = true;
    renderToday();
  }

  function grade(q) {
    const card = currentCard();
    if (!card || !today.revealed) return;
    store.gradeReviewCard(card.id, q);
    today.graded += 1;
    today.idx += 1;
    today.revealed = false;
    renderToday();
  }

  function renderToday() {
    const panel = panels.today;
    panel.replaceChildren();
    const card = currentCard();
    if (!card) {
      const empty = el('div', undefined, 'rv-empty');
      empty.append(emptyCardIcon());
      if (today.graded > 0) {
        empty.append(el('p', `今日队列已完成，共复习 ${today.graded} 张卡片！`, 'rv-empty-title'));
        empty.append(el('p', 'SM-2 已按你的评定安排好下次复习时间，去「跨模块学情画像」看看未来 7 天负载吧。'));
      } else if (store.getReviewCards().length) {
        empty.append(el('p', '今日没有到期或新卡片，全部安排完毕。', 'rv-empty-title'));
        empty.append(el('p', '可以在「全部卡片库」手动新建卡片，或去各模块存入新的复习卡。'));
      } else {
        empty.append(el('p', '还没有复习卡。', 'rv-empty-title'));
        empty.append(el('p', '去循证刷题 / 英语词卡 / 依据核查里保存一张，或在「全部卡片库」手动新建。'));
      }
      const row = el('div', undefined, 'rv-empty-actions');
      const rescan = el('button', '↺ 重新扫描队列', 'rv-btn');
      rescan.type = 'button';
      rescan.addEventListener('click', () => { rebuildQueue(); renderToday(); });
      const toLib = el('button', '去卡片库新建 →', 'rv-btn primary');
      toLib.type = 'button';
      toLib.addEventListener('click', () => switchTab('library'));
      row.append(rescan, toLib);
      empty.append(row);
      panel.append(empty);
      return;
    }
    const progress = el('div', undefined, 'rv-today-progress');
    progress.append(el('span', `第 ${today.idx + 1} / ${today.queue.length} 张`, 'rv-cardpos'));
    progress.append(el('span', `已评定 ${today.graded} 张`, 'rv-cardpos'));
    progress.append(el('span', 'Space 翻卡 · 1/2/3 评定', 'rv-kbd-hint'));
    panel.append(progress);
    panel.append(renderCardBody(card, { withGrade: true }));
  }

  // ---- Tab 2：全部卡片库 ----
  const libToolbar = el('div', undefined, 'rv-lib-toolbar');
  const moduleSel = el('select', undefined, 'rv-select');
  moduleSel.setAttribute('aria-label', '按来源模块筛选');
  moduleSel.append(el('option', '全部模块'));
  moduleSel.firstChild.value = '';
  for (const [id, label] of Object.entries(MODULE_LABELS)) {
    const o = el('option', label);
    o.value = id;
    moduleSel.append(o);
  }
  const courseSel = el('select', undefined, 'rv-select');
  courseSel.setAttribute('aria-label', '按关联课程筛选');
  const libSearch = el('input', undefined, 'rv-input');
  libSearch.type = 'search';
  libSearch.placeholder = '搜索正面 / 背面 / 标签…';
  libSearch.setAttribute('aria-label', '按关键词筛选复习卡');
  const libActions = el('div', undefined, 'rv-lib-actions');
  const newBtn = el('button', '+ 新建复习卡', 'rv-btn primary');
  newBtn.type = 'button';
  const mdBtn = el('button', '⇩ 导出 Obsidian .md', 'rv-btn');
  mdBtn.type = 'button';
  mdBtn.title = '带 YAML frontmatter，按模块 / 课程分组，保留 LaTeX 与引文出处';
  const tsvBtn = el('button', '⇩ 导出 Anki .tsv', 'rv-btn');
  tsvBtn.type = 'button';
  tsvBtn.title = 'Front\\tBack\\tTags 制表符格式，可直接导入 Anki';
  libActions.append(newBtn, mdBtn, tsvBtn);
  libToolbar.append(moduleSel, courseSel, libSearch, libActions);
  const libList = el('div', undefined, 'rv-lib-list');
  const libNote = el('p', undefined, 'rv-lib-note');
  panels.library.append(libToolbar, libNote, libList);

  moduleSel.addEventListener('change', () => { lib.module = moduleSel.value; renderLibList(); });
  courseSel.addEventListener('change', () => { lib.course = courseSel.value; renderLibList(); });
  let libSearchTimer = null;
  libSearch.addEventListener('input', () => {
    clearTimeout(libSearchTimer);
    libSearchTimer = setTimeout(() => { lib.q = libSearch.value.trim(); renderLibList(); }, 160);
  });

  function rebuildCourseOptions() {
    const cur = lib.course;
    courseSel.replaceChildren();
    const all = el('option', '全部课程');
    all.value = '';
    const none = el('option', '未关联课程');
    none.value = '__none__';
    courseSel.append(all, none);
    for (const c of store.getCourses()) {
      const o = el('option', c.name);
      o.value = c.id;
      courseSel.append(o);
    }
    courseSel.value = [...courseSel.options].some(o => o.value === cur) ? cur : '';
    lib.course = courseSel.value;
  }

  function filteredCards() {
    const q = lib.q.toLowerCase();
    return store.getReviewCards().filter(c => {
      if (lib.module && c.module !== lib.module) return false;
      if (lib.course === '__none__' && courseLabel(c)) return false;
      if (lib.course && lib.course !== '__none__') {
        const course = store.getCourses().find(x => String(x.id) === lib.course);
        if (!course || (String(c.courseId ?? '') !== String(course.id) && c.courseName !== course.name)) return false;
      }
      if (q) {
        const hay = [c.front, c.back, c.title, c.claim, c.source, ...(c.tags || [])].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderLibrary() {
    rebuildCourseOptions();
    renderLibList();
  }

  function renderLibList() {
    const cards = filteredCards();
    libNote.textContent = `共 ${cards.length} 张卡片` + (lib.module || lib.course || lib.q ? '（已按条件筛选）' : '');
    libList.replaceChildren();
    if (!cards.length) {
      libList.append(el('p', store.getReviewCards().length ? '没有符合筛选条件的卡片。' : '卡片库还是空的。点右上角「+ 新建复习卡」，或去各模块存入。', 'rv-empty-line'));
      return;
    }
    for (const card of cards) {
      const details = el('details', undefined, 'rv-lib-card');
      details.dataset.cardId = card.id;
      const summary = el('summary');
      summary.append(el('span', cardFront(card), 'rv-lib-front'));
      summary.append(el('span', MODULE_LABELS[card.module] || '复习卡', 'rc-badge rc-' + (card.module || 'other')));
      const status = cardStatus(card);
      summary.append(el('span', STATUS_LABELS[status] || status, 'rv-status rv-status-' + status));
      details.append(summary);

      const body = el('div', undefined, 'rv-lib-body');
      const backText = cardBackText(card);
      if (backText) body.append(el('div', backText, 'rv-backtext'));
      if (card.source) body.append(el('p', `来源：${card.source}`, 'rv-source'));
      const tags = (card.tags || []).filter(Boolean);
      if (tags.length) {
        const row = el('div', undefined, 'qa-tags');
        tags.forEach(t => row.append(el('span', String(t), 'qa-tag')));
        body.append(row);
      }
      const manage = el('div', undefined, 'rv-lib-manage');
      const courseWrap = el('label', undefined, 'rv-course-edit');
      courseWrap.append(el('span', '归属课程'));
      const sel = el('select', undefined, 'rv-select small');
      const none = el('option', '未关联');
      none.value = '';
      sel.append(none);
      for (const c of store.getCourses()) {
        const o = el('option', c.name);
        o.value = c.id;
        sel.append(o);
      }
      const matched = store.getCourses().find(c => c.id === card.courseId || (card.courseName && c.name === card.courseName));
      sel.value = matched?.id || '';
      sel.addEventListener('change', () => store.updateReviewCard(card.id, { courseId: sel.value || null }));
      courseWrap.append(sel);
      manage.append(courseWrap);
      const jump = jumpButtons(card);
      if (jump) manage.append(jump);
      const del = el('button', '删除', 'rv-btn tiny danger');
      del.type = 'button';
      del.addEventListener('click', () => store.removeReviewCard(card.id));
      manage.append(del);
      body.append(manage);
      details.append(body);
      libList.append(details);
    }
    typeset(libList);
  }

  // ---- 新建复习卡弹窗 ----
  let newDialog = null;
  function openNewCardDialog() {
    if (!newDialog) {
      newDialog = el('dialog', undefined, 'rv-dialog');
      newDialog.setAttribute('aria-label', '新建复习卡');
      const h3 = el('h3', '新建复习卡');
      const frontRow = el('div', undefined, 'f-row');
      frontRow.append(el('label', '正面（问题 / 单词 / 汇报句）*'));
      const frontInput = el('textarea', undefined, 'rv-textarea');
      frontInput.rows = 2;
      frontInput.maxLength = 500;
      frontRow.append(frontInput);
      const backRow = el('div', undefined, 'f-row');
      backRow.append(el('label', '背面（答案 / 释义 / 争点）'));
      const backInput = el('textarea', undefined, 'rv-textarea');
      backInput.rows = 3;
      backInput.maxLength = 2000;
      backRow.append(backInput);
      const tagRow = el('div', undefined, 'f-row');
      tagRow.append(el('label', '标签（逗号分隔，可选）'));
      const tagInput = el('input', undefined, 'rv-input');
      tagInput.maxLength = 120;
      tagRow.append(tagInput);
      const courseRow = el('div', undefined, 'f-row');
      courseRow.append(el('label', '归属课程（可选）'));
      const courseSelect = el('select', undefined, 'rv-select');
      courseRow.append(courseSelect);
      const status = el('p', undefined, 'rv-dialog-status');
      const actions = el('div', undefined, 'm-actions');
      const cancel = el('button', '取消', 'm-btn');
      cancel.type = 'button';
      cancel.addEventListener('click', () => newDialog.close());
      const save = el('button', '保存卡片', 'm-btn primary');
      save.type = 'button';
      save.addEventListener('click', () => {
        const front = frontInput.value.trim();
        if (!front) { status.textContent = '请填写卡片正面。'; return; }
        store.addReviewCard({
          module: 'manual',
          front,
          back: backInput.value.trim(),
          tags: tagInput.value.split(/[,，]/).map(t => t.trim()).filter(Boolean),
          courseId: courseSelect.value || null,
          source: '手动新建',
        });
        newDialog.close();
        switchTab('library');
      });
      actions.append(cancel, save);
      newDialog.append(h3, frontRow, backRow, tagRow, courseRow, status, actions);
      document.body.append(newDialog);
      newDialog._fields = { frontInput, backInput, tagInput, courseSelect, status };
    }
    const { frontInput, backInput, tagInput, courseSelect, status } = newDialog._fields;
    frontInput.value = '';
    backInput.value = '';
    tagInput.value = '';
    status.textContent = '';
    courseSelect.replaceChildren();
    const none = el('option', '未关联');
    none.value = '';
    courseSelect.append(none);
    for (const c of store.getCourses()) {
      const o = el('option', c.name);
      o.value = c.id;
      courseSelect.append(o);
    }
    newDialog.showModal();
    frontInput.focus();
  }
  newBtn.addEventListener('click', openNewCardDialog);

  // ---- 开放知识导出 ----
  function exportObsidian() {
    const cards = filteredCards();
    const lines = [
      '---',
      'title: 循证学习工作台 · 统一复习卡',
      'app: evidence-study-hub',
      `exported: ${new Date().toISOString()}`,
      `cards: ${cards.length}`,
      'tags: [evidence-study-hub, review-cards]',
      '---', '',
    ];
    const groups = new Map();
    for (const card of cards) {
      const mod = MODULE_LABELS[card.module] || '其他';
      if (!groups.has(mod)) groups.set(mod, new Map());
      const course = courseLabel(card) || '未关联课程';
      const byCourse = groups.get(mod);
      if (!byCourse.has(course)) byCourse.set(course, []);
      byCourse.get(course).push(card);
    }
    for (const [mod, byCourse] of groups) {
      lines.push(`# ${mod}`, '');
      for (const [course, list] of byCourse) {
        lines.push(`## ${course}`, '');
        for (const card of list) {
          lines.push(`### ${cardFront(card)}`, '');
          if (Array.isArray(card.issues)) {
            if (card.claim) lines.push(`**汇报句**：${card.claim}`, '');
            for (const issue of card.issues) {
              lines.push(`- **${issue.claim}** · ${issue.label}。${issue.reason}`);
              for (const { label, quote } of issue.citations || []) lines.push(`  > ${label} · “${quote}”`);
            }
            lines.push('');
          } else if (card.back) {
            lines.push(card.back, '');
          }
          if (card.source) lines.push(`**来源**：${card.source}`, '');
          const tags = [...(card.tags || []), card.module, courseLabel(card)].map(sanitizeTag).filter(Boolean);
          if (tags.length) lines.push(tags.map(t => `#${t}`).join(' '), '');
          if (card.srs) lines.push(`*SM-2：${STATUS_LABELS[card.srs.status] || card.srs.status} · 间隔 ${card.srs.interval} 天 · 下次 ${dateKey(new Date(card.srs.nextReviewAt))}*`, '');
        }
      }
    }
    if (!cards.length) lines.push('（当前筛选条件下没有卡片）', '');
    download(`复习卡-Obsidian-${dateKey(new Date())}.md`, lines.join('\n'), 'text/markdown;charset=utf-8');
    libNote.textContent = `已导出 Obsidian Markdown（${cards.length} 张卡片）。`;
  }

  function exportAnki() {
    const cards = filteredCards();
    const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const flat = s => esc(s).replace(/\r?\n/g, '<br>').replace(/\t/g, ' ');
    const rows = cards.map(card => {
      const front = flat(cardFront(card));
      const back = flat(cardBackText(card));
      const tags = [MODULE_LABELS[card.module], courseLabel(card), ...(card.tags || [])].map(sanitizeTag).filter(Boolean).join(' ');
      return `${front}\t${back}\t${tags}`;
    });
    download(`复习卡-Anki-${dateKey(new Date())}.tsv`, rows.join('\n') + (rows.length ? '\n' : ''), 'text/tab-separated-values;charset=utf-8');
    libNote.textContent = `已导出 Anki 卡片包（${cards.length} 张，Front\\tBack\\tTags 制表符格式）。`;
  }
  mdBtn.addEventListener('click', exportObsidian);
  tsvBtn.addEventListener('click', exportAnki);

  // ---- Tab 3：跨模块学情画像 ----
  let chapterMapPromise = null;
  function getChapterMap() {
    const api = getQuizApi();
    if (api) {
      const map = new Map();
      for (const b of api.store.banks) {
        for (const q of b.questions) map.set(q.uid, { chapter: q.chapter || '未分类', bankId: b.id });
      }
      return Promise.resolve(map);
    }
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
              map.set(`${id}#${item.id ?? i + 1}`, { chapter: String(item.ch || item.chapter || '未分类'), bankId: id });
            });
          } catch { /* 离线资产缺失时跳过 */ }
        }));
        const quiz = readJSON('evidenceQuiz.v1', null);
        for (const b of quiz?.customBanks || []) {
          for (const q of b.questions || []) if (q.uid) map.set(q.uid, { chapter: q.chapter || '未分类', bankId: b.id });
        }
        return map;
      })();
    }
    return chapterMapPromise;
  }

  function statTile(label, value, unit, sub) {
    const tile = el('div', undefined, 'rv-stat');
    tile.append(el('span', label, 'rv-stat-label'));
    const v = el('div', undefined, 'rv-stat-value');
    v.append(el('b', String(value)), el('span', unit || '', 'rv-stat-unit'));
    tile.append(v);
    if (sub) tile.append(el('span', sub, 'rv-stat-sub'));
    return tile;
  }

  // 5 维学习能力雷达：纯 SVG，深浅主题经 CSS 变量自适应
  function buildRadar(dims) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 280 252');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', '多维学习能力雷达图');
    svg.classList.add('rv-radar-svg');
    const cx = 140, cy = 128, R = 86;
    const pt = (i, ratio) => {
      const a = -Math.PI / 2 + i * 2 * Math.PI / dims.length;
      return [cx + Math.cos(a) * R * ratio, cy + Math.sin(a) * R * ratio];
    };
    const pointsAt = ratio => dims.map((_, i) => pt(i, ratio).map(n => n.toFixed(1)).join(',')).join(' ');
    for (const r of [0.25, 0.5, 0.75, 1]) {
      const ring = document.createElementNS(NS, 'polygon');
      ring.setAttribute('points', pointsAt(r));
      ring.setAttribute('class', 'rv-radar-ring');
      svg.append(ring);
    }
    dims.forEach((_, i) => {
      const [x, y] = pt(i, 1);
      const line = document.createElementNS(NS, 'line');
      line.setAttribute('x1', String(cx)); line.setAttribute('y1', String(cy));
      line.setAttribute('x2', x.toFixed(1)); line.setAttribute('y2', y.toFixed(1));
      line.setAttribute('class', 'rv-radar-axis');
      svg.append(line);
    });
    const valuePoly = document.createElementNS(NS, 'polygon');
    valuePoly.setAttribute('class', 'rv-radar-poly');
    valuePoly.setAttribute('points', dims.map((d, i) => pt(i, Math.max(0.04, d.value / 100)).map(n => n.toFixed(1)).join(',')).join(' '));
    svg.append(valuePoly);
    dims.forEach((d, i) => {
      const [x, y] = pt(i, Math.max(0.04, d.value / 100));
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('cx', x.toFixed(1)); dot.setAttribute('cy', y.toFixed(1)); dot.setAttribute('r', '3');
      dot.setAttribute('class', 'rv-radar-dot');
      svg.append(dot);
      const [lx, ly] = pt(i, 1.24);
      const text = document.createElementNS(NS, 'text');
      text.setAttribute('x', lx.toFixed(1)); text.setAttribute('y', ly.toFixed(1));
      text.setAttribute('class', 'rv-radar-label');
      text.setAttribute('text-anchor', 'middle');
      const t1 = document.createElementNS(NS, 'tspan');
      t1.textContent = d.label;
      t1.setAttribute('x', lx.toFixed(1));
      const t2 = document.createElementNS(NS, 'tspan');
      t2.textContent = String(d.value);
      t2.setAttribute('x', lx.toFixed(1));
      t2.setAttribute('dy', '13');
      t2.setAttribute('class', 'rv-radar-score');
      text.append(t1, t2);
      svg.append(text);
    });
    return svg;
  }

  // 12 周（84 天）全站活跃热力图：词卡打卡 + 刷题更新 + 专注日志 + 复习卡创建/评定
  function buildHeatmap() {
    const quiz = readJSON('evidenceQuiz.v1', null);
    const vocab = readJSON('vocabModule.v1', null);
    const counts = new Map();
    const bump = (key, n = 1) => counts.set(key, (counts.get(key) || 0) + n);
    for (const [d, n] of Object.entries(vocab?.heat || {})) if (n > 0) bump(d, n);
    for (const r of Object.values(quiz?.records || {})) if (r?.updatedAt) bump(dateKey(new Date(r.updatedAt)));
    for (const l of store.getFocusLogs()) if (l.date) bump(l.date);
    for (const c of store.getReviewCards()) {
      if (c.createdAt) bump(dateKey(new Date(c.createdAt)));
      if (c.srs?.lastAt) bump(dateKey(new Date(c.srs.lastAt)));
    }
    const wrap = el('div', undefined, 'rv-heatmap');
    wrap.id = 'profileHeatmap';
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - 83);
    let active = 0;
    for (let i = 0; i < 84; i++) {
      const key = dateKey(new Date(start.getTime() + i * DAY_MS));
      const n = counts.get(key) || 0;
      if (n > 0) active += 1;
      const level = n === 0 ? 0 : n <= 2 ? 1 : n <= 5 ? 2 : 3;
      const cell = el('div', undefined, 'rv-hm-cell rv-hm-l' + level);
      cell.title = `${key} · ${n} 次学习活动`;
      cell.dataset.date = key;
      cell.dataset.count = String(n);
      wrap.append(cell);
    }
    return { wrap, active };
  }

  function chartWithScale(chart, max) {
    const wrap = el('div', undefined, 'rv-chart-wrap');
    const axis = el('div', undefined, 'rv-chart-axis');
    axis.append(el('span', String(max)), el('span', '0'));
    wrap.append(axis, chart);
    return wrap;
  }

  function sectionBlock(title, sub) {
    const block = el('section', undefined, 'rv-section');
    const headRow = el('div', undefined, 'rv-section-head');
    headRow.append(el('h3', title));
    if (sub) headRow.append(el('span', sub, 'rv-section-sub'));
    block.append(headRow);
    return block;
  }

  function renderProfile() {
    const token = ++profileToken;
    const panel = panels.profile;
    panel.replaceChildren();
    const quiz = readJSON('evidenceQuiz.v1', null);
    const vocab = readJSON('vocabModule.v1', null);
    const tutor = readJSON('tutor-module-state', null);
    const verifyRuns = readJSON('hub.verifyRuns.v1', { count: 0 });
    const cards = store.getReviewCards();
    const chats = store.getChats();
    const records = Object.entries(quiz?.records || {});

    let done = 0, mistakes = 0, eliminated = 0;
    const mistakeUids = [];
    const causeTally = new Map(CAUSE_TAGS.map(t => [t, 0]));
    for (const [uid, r] of records) {
      if (r?.status) done += 1;
      if (r?.eliminated) eliminated += 1;
      if (isMistakeRecord(r)) { mistakes += 1; mistakeUids.push(uid); }
      for (const t of r?.causeTags || []) if (causeTally.has(t)) causeTally.set(t, causeTally.get(t) + 1);
    }
    const learnedWords = Object.keys(vocab?.srs || {}).length;
    const notebook = (vocab?.notebook || []).length;
    const sessions = (tutor?.sessions || []).length;
    const focusTotal = store.focusMinutes();

    // 全站产出总览：8 项核心指标，4 列 × 2 行规整网格（移动端 2 列）
    const overview = sectionBlock('全站产出总览', '全部来自本机真实学习记录');
    const grid = el('div', undefined, 'rv-stats rv-stats-8');
    grid.append(
      statTile('已做题', done, '道', `已消灭错题 ${eliminated} 道`),
      statTile('待消灭错题', mistakes, '道', '连对 2 次自动出库'),
      statTile('已背单词', learnedWords, '词', `生词本 ${notebook} 词`),
      statTile('复习卡', cards.length, '张', '六模块统一记忆层'),
      statTile('依据核查', verifyRuns.count || 0, '次', '逐句对照原文'),
      statTile('导师研学', sessions, '个', '引导式会话'),
      statTile('累计专注', focusTotal, '分钟', '番茄钟真实记录'),
      statTile('检索对话', chats.length, '个', '一手来源检索'),
    );
    overview.append(grid);
    panel.append(overview);

    const hasAny = done || learnedWords || cards.length || chats.length || sessions || verifyRuns.count || focusTotal;
    if (!hasAny) {
      const guide = el('div', undefined, 'rv-empty');
      guide.append(emptyCardIcon());
      guide.append(el('p', '学情画像还在等待你的第一笔学习记录。', 'rv-empty-title'));
      guide.append(el('p', '去刷题、背词或核查一句话，这里就会自动生成你的专属画像。'));
      const row = el('div', undefined, 'rv-empty-actions');
      const goQuiz = el('button', '去循证刷题 →', 'rv-btn');
      goQuiz.type = 'button';
      goQuiz.addEventListener('click', () => hub.showView('practice'));
      const goVocab = el('button', '去英语词卡 →', 'rv-btn');
      goVocab.type = 'button';
      goVocab.addEventListener('click', () => hub.showView('vocab'));
      row.append(goQuiz, goVocab);
      guide.append(row);
      panel.append(guide);
      return;
    }

    // 学习能力全景：5 维雷达 + 12 周活跃热力图
    const mathRecords = records.filter(([uid]) => /^(cmc-math|kaoyan-math)/.test(uid));
    const mathDone = mathRecords.filter(([, r]) => r?.status).length;
    const mathObj = mathRecords.filter(([, r]) => r?.status === 'correct' || r?.status === 'wrong');
    const mathAcc = mathObj.length ? mathObj.filter(([, r]) => r.status === 'correct').length / mathObj.length : 0;
    const heatDays = Object.values(vocab?.heat || {}).filter(n => n > 0).length;
    const goalDone = (tutor?.sessions || []).reduce((s, x) => s + (x.completedGoalIds || []).length, 0);
    const radarDims = [
      { label: '数学刷题', value: Math.min(100, Math.round(mathDone * 6 + mathAcc * 50)) },
      { label: '英语词汇', value: Math.min(100, learnedWords * 4 + heatDays * 2) },
      { label: '依据核查', value: Math.min(100, (verifyRuns.count || 0) * 12) },
      { label: '导师研学', value: Math.min(100, sessions * 15 + goalDone * 5) },
      { label: '专注坚持', value: Math.min(100, Math.round(focusTotal / 3)) },
    ];
    const viz = sectionBlock('学习能力全景', '雷达 5 维按真实数据实时计算 · 热力图聚合近 12 周全站活动');
    const vizGrid = el('div', undefined, 'rv-viz-grid');
    const radarBox = el('div', undefined, 'rv-viz-box');
    radarBox.id = 'profileRadar';
    radarBox.append(el('h4', '多维学习能力雷达（0–100）', 'rv-viz-title'), buildRadar(radarDims));
    const heatBox = el('div', undefined, 'rv-viz-box');
    const { wrap: heatWrap, active: activeDays } = buildHeatmap();
    heatBox.append(el('h4', `12 周学习活跃热力图 · ${activeDays} 天活跃`, 'rv-viz-title'), heatWrap);
    const legend = el('div', undefined, 'rv-hm-legend');
    legend.append(el('span', '少', 'rv-hm-legend-label'));
    for (let l = 0; l <= 3; l += 1) legend.append(el('i', undefined, 'rv-hm-cell rv-hm-l' + l));
    legend.append(el('span', '多', 'rv-hm-legend-label'));
    heatBox.append(legend);
    vizGrid.append(radarBox, heatBox);
    viz.append(vizGrid);
    panel.append(viz);

    // 高频错因分布
    const causeBlock = sectionBlock('刷题高频错因分布', '按错题本错因标签统计');
    const causeTotal = [...causeTally.values()].reduce((s, n) => s + n, 0);
    if (causeTotal) {
      const max = Math.max(...causeTally.values());
      for (const [tag, n] of causeTally) {
        const row = el('div', undefined, 'rv-bar-row');
        row.append(el('span', tag, 'rv-bar-label'));
        const track = el('div', undefined, 'rv-bar-track');
        const fill = el('div', undefined, 'rv-bar-fill');
        fill.style.width = Math.round((n / max) * 100) + '%';
        track.append(fill);
        row.append(track, el('span', String(n), 'rv-bar-val'));
        causeBlock.append(row);
      }
    } else {
      causeBlock.append(el('p', '还没有错因记录：在刷题里给错题打上错因标签后，这里会生成你的专属错因画像。', 'rv-empty-line'));
    }
    panel.append(causeBlock);

    // 最薄弱章节 Top-5
    const weakBlock = sectionBlock('最薄弱章节 Top-5', '按错题本待消灭题数统计');
    const weakBody = el('div');
    weakBlock.append(weakBody);
    panel.append(weakBlock);
    if (!mistakeUids.length) {
      weakBody.append(el('p', '错题本空空如也，保持住！', 'rv-empty-line'));
    } else {
      weakBody.append(el('p', '统计中…', 'rv-empty-line'));
      getChapterMap().then(map => {
        if (token !== profileToken) return;
        const tally = new Map();
        for (const uid of mistakeUids) {
          const info = map.get(uid);
          if (!info) continue;
          const key = info.bankId + '::' + info.chapter;
          if (!tally.has(key)) tally.set(key, { ...info, n: 0 });
          tally.get(key).n += 1;
        }
        const top = [...tally.values()].sort((a, b) => b.n - a.n).slice(0, 5);
        weakBody.replaceChildren();
        if (!top.length) {
          weakBody.append(el('p', '暂无章节数据。', 'rv-empty-line'));
          return;
        }
        const max = top[0].n;
        for (const item of top) {
          const row = el('div', undefined, 'rv-bar-row');
          row.append(el('span', item.chapter, 'rv-bar-label'));
          const track = el('div', undefined, 'rv-bar-track');
          const fill = el('div', undefined, 'rv-bar-fill weak');
          fill.style.width = Math.round((item.n / max) * 100) + '%';
          track.append(fill);
          row.append(track, el('span', `${item.n} 道`, 'rv-bar-val'));
          const drill = el('button', '⚔ 专项攻克', 'rv-btn tiny');
          drill.type = 'button';
          drill.addEventListener('click', () => { void gotoQuizChapter(item.bankId, item.chapter); });
          row.append(drill);
          weakBody.append(row);
        }
      });
    }

    // 未来 7 天复习卡到期负载
    const loadBlock = sectionBlock('未来 7 天复习卡到期负载', '按 SM-2 下次复习时间统计');
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const buckets = Array.from({ length: 7 }, () => 0);
    for (const card of cards) {
      if (!card.srs || card.srs.status === 'mastered' || card.srs.status === 'new') continue;
      const day = new Date(card.srs.nextReviewAt);
      day.setHours(0, 0, 0, 0);
      const idx = Math.round((day - startOfToday) / DAY_MS);
      if (idx < 0) buckets[0] += 1;
      else if (idx < 7) buckets[idx] += 1;
    }
    const dueToday = cards.filter(c => isDue(c, now)).length;
    const newCards = cards.filter(isNew).length;
    const chart = el('div', undefined, 'rv-load-chart');
    const max = Math.max(1, ...buckets);
    const weekNames = ['日', '一', '二', '三', '四', '五', '六'];
    buckets.forEach((n, i) => {
      const d = new Date(startOfToday.getTime() + i * DAY_MS);
      const col = el('div', undefined, 'rv-load-col');
      col.append(el('span', String(n), 'rv-load-num'));
      const barWrap = el('div', undefined, 'rv-load-barwrap');
      const bar = el('div', undefined, 'rv-load-bar' + (i === 0 ? ' today' : ''));
      bar.style.height = Math.max(n ? 8 : 2, Math.round((n / max) * 100)) + '%';
      barWrap.append(bar);
      col.append(barWrap);
      col.append(el('span', i === 0 ? '今天' : `周${weekNames[d.getDay()]}`, 'rv-load-label'));
      col.title = `${dateKey(d)} · ${n} 张到期`;
      chart.append(col);
    });
    loadBlock.append(chartWithScale(chart, max));
    if (!buckets.some(Boolean)) loadBlock.append(el('p', '未来 7 天暂无到期卡片。去各模块存入新卡或完成一次翻卡评定后，这里会显示复习负载。', 'rv-empty-line'));
    const sprint = el('button', undefined, 'rv-btn primary rv-sprint');
    sprint.type = 'button';
    sprint.append(el('span', dueToday + newCards
      ? `⚡ 今日冲刺：${dueToday} 张到期 + ${newCards} 张新卡 · 开始翻卡 →`
      : '⚡ 今日没有到期卡片 · 去卡片库看看 →'));
    sprint.addEventListener('click', () => {
      if (dueToday + newCards) switchTab('today');
      else switchTab('library');
    });
    loadBlock.append(sprint);
    if (mistakes) {
      const drillMistakes = el('button', `⚑ 还有 ${mistakes} 道错题待消灭 · 去攻克 →`, 'rv-btn');
      drillMistakes.type = 'button';
      drillMistakes.addEventListener('click', () => { void gotoQuizMistakes(); });
      loadBlock.append(drillMistakes);
    }
    panel.append(loadBlock);

    // 最近 7 天每日专注分钟数（番茄钟真实记录）
    const focusBlock = sectionBlock('最近 7 天专注时长', '番茄钟完成 / 结算的真实分钟数');
    const focusLogs = store.getFocusLogs();
    const dayBuckets = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(startOfToday.getTime() - (6 - i) * DAY_MS);
      const key = dateKey(d);
      return { d, minutes: focusLogs.reduce((s, l) => s + (l.date === key ? (l.minutes || 0) : 0), 0) };
    });
    const fMax = Math.max(1, ...dayBuckets.map(b => b.minutes));
    const fChart = el('div', undefined, 'rv-load-chart');
    dayBuckets.forEach((b, i) => {
      const col = el('div', undefined, 'rv-load-col');
      col.append(el('span', String(b.minutes), 'rv-load-num'));
      const barWrap = el('div', undefined, 'rv-load-barwrap');
      const bar = el('div', undefined, 'rv-load-bar focus' + (i === 6 ? ' today' : ''));
      bar.style.height = Math.max(b.minutes ? 8 : 2, Math.round((b.minutes / fMax) * 100)) + '%';
      barWrap.append(bar);
      col.append(barWrap);
      col.append(el('span', i === 6 ? '今天' : `周${weekNames[b.d.getDay()]}`, 'rv-load-label'));
      col.title = `${dateKey(b.d)} · 专注 ${b.minutes} 分钟`;
      fChart.append(col);
    });
    focusBlock.append(chartWithScale(fChart, fMax));
    if (!focusTotal) focusBlock.append(el('p', '还没有专注记录。点顶栏 胶囊开始一个番茄钟吧。', 'rv-empty-line'));
    panel.append(focusBlock);
  }

  // ---- 键盘：Space 翻卡 / 1·2·3 评定（仅本视图今日 Tab 激活时） ----
  function onKeydown(e) {
    if (rootEl.closest('[hidden]') || activeTab !== 'today') return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (document.querySelector('.modal-overlay.open, dialog[open]')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Space') { e.preventDefault(); revealBack(); return; }
    if (today.revealed && (e.key === '1' || e.key === '2' || e.key === '3')) {
      e.preventDefault();
      grade({ 1: 1, 2: 3, 3: 5 }[e.key]);
    }
  }
  document.addEventListener('keydown', onKeydown);

  store.subscribe('reviewCards', () => {
    syncTabCounts();
    if (rootEl.closest('[hidden]')) return;
    if (activeTab === 'library') renderLibList();
  });
  store.subscribe('courses', () => {
    if (!rootEl.closest('[hidden]') && activeTab === 'library') renderLibrary();
  });
  store.subscribe('focusLogs', () => {
    if (!rootEl.closest('[hidden]') && activeTab === 'profile') renderProfile();
  });

  syncTabCounts();
  switchTab('today');

  return {
    onShow() {
      syncTabCounts();
      if (activeTab === 'today') { rebuildQueue(); renderToday(); }
      else if (activeTab === 'library') renderLibrary();
      else renderProfile();
    },
    /** 命令面板 / 弹窗 / 课程空间入口：定位到指定 Tab、卡片或课程筛选 */
    focus(tab, cardId, courseId) {
      if (courseId != null && (tab === 'library' || !tab)) {
        lib.module = '';
        lib.q = '';
        lib.course = String(courseId);
        moduleSel.value = '';
        libSearch.value = '';
        switchTab('library');
        courseSel.value = lib.course;
        renderLibList();
        return;
      }
      switchTab(tab === 'library' || tab === 'profile' ? tab : 'today');
      if (cardId && activeTab === 'library') {
        lib.module = '';
        lib.course = '';
        lib.q = '';
        moduleSel.value = '';
        libSearch.value = '';
        renderLibrary();
        const node = libList.querySelector(`[data-card-id="${CSS.escape(cardId)}"]`);
        if (node) {
          node.open = true;
          node.scrollIntoView({ block: 'center' });
          node.classList.add('rv-locate');
          setTimeout(() => node.classList.remove('rv-locate'), 2400);
        }
      }
    },
  };
}