// Ctrl+K / Cmd+K 全局快捷命令面板：跨视图跳转、题库、词库、复习卡、课程与历史会话的毫秒级本地检索
import { byId, el } from './dom.js';
import * as store from './store.js';
import { getQuizApi, ensureQuizMounted, gotoQuizQuestion, gotoVocabWord, gotoTutorSession } from './views/modules.js';
import { searchLexicon, ensureLexicon, getState as vocabGetState } from '../modules/vocab/vocab-store.js';
import { getSessionList } from '../modules/tutor/tutor-store.js';
import { EXAMPLES as SEARCH_EXAMPLES } from './views/search.js';
import { KIND_LABELS } from './views/course-space.js';
import { openMaterial } from './views/verify.js';

const VIEW_ACTIONS = [
  ['home', '今日总览'], ['search', '一手检索'], ['verify', '依据核查'], ['learn', '辅助学习'],
  ['practice', '循证刷题'], ['vocab', '英语词卡'], ['review', '复习中心'], ['schedule', '本周课表'],
];
const MODULE_LABELS = { search: '一手检索', verify: '依据核查', quiz: '循证刷题', vocab: '英语词卡', tutor: '辅助学习', manual: '手动新建' };
const BOOK_LABELS = { cet4: 'CET-4', cet6: 'CET-6', kaoyan: '考研' };

export function initCommandPalette(hub) {
  const trigger = byId('paletteBtn');
  if (/Mac|iPhone|iPad/i.test(navigator.platform || '')) byId('paletteKbd').textContent = '⌘ K';

  const overlay = el('div', undefined, 'cp-overlay');
  overlay.hidden = true;
  const panel = el('div', undefined, 'cp-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', '全局快捷搜索');
  const head = el('div', undefined, 'cp-head');
  const icon = el('span', undefined, 'cp-head-icon');
  icon.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>');
  const input = el('input', undefined, 'cp-input');
  input.type = 'text';
  input.placeholder = '搜索题目、单词、复习卡、课程、对话…';
  input.setAttribute('aria-label', '全局搜索关键词');
  input.autocomplete = 'off';
  input.spellcheck = false;
  const escKbd = el('kbd', 'Esc', 'cp-esc');
  head.append(icon, input, escKbd);
  const list = el('div', undefined, 'cp-list');
  const foot = el('div', undefined, 'cp-foot');
  foot.append(el('span', '↑↓ 选择'), el('span', 'Enter 打开'), el('span', 'Esc 关闭'), el('span', '全部数据仅检索本机', 'cp-foot-privacy'));
  panel.append(head, list, foot);
  overlay.append(panel);
  document.body.append(overlay);

  let open = false;
  let items = [];
  let sel = 0;
  let seq = 0;
  let lastQuery = '';
  let wordHits = [];
  let searchTimer = null;

  function openPanel() {
    open = true;
    overlay.hidden = false;
    input.value = '';
    lastQuery = '';
    wordHits = [];
    sel = 0;
    paint();
    input.focus();
    // 预热题库与词库（均为同源本地资产），保证输入即搜
    Promise.resolve(ensureQuizMounted()).then(() => { if (open && lastQuery) paint(); }).catch(() => {});
    ensureLexicon().catch(() => {});
  }

  function closePanel() {
    open = false;
    overlay.hidden = true;
    clearTimeout(searchTimer);
  }

  trigger.addEventListener('click', () => { open ? closePanel() : openPanel(); });
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closePanel(); });

  function match(q, ...vals) {
    return vals.some(v => typeof v === 'string' && v.toLowerCase().includes(q));
  }

  function buildGroups(q) {
    const groups = [];
    const lower = q.toLowerCase();

    const actions = VIEW_ACTIONS.map(([view, label]) => ({
      kind: '跳转', title: label, sub: '切换到该视图', run: () => hub.showView(view),
    }));
    actions.push(
      { kind: '操作', title: '切换深浅色主题', sub: '深色 / 浅色一键切换', run: () => byId('themeBtn').click() },
      { kind: '操作', title: '打开全局备份与模型设置', sub: '导出 / 导入学习档案 · 模型配置', run: () => hub.openLlmModal() },
      { kind: '操作', title: '打开资源包与知识库中心', sub: '题库 / 词库离线包 · 知识库按需召回 · 私有导入', run: () => hub.openPackHub?.() },
      { kind: '操作', title: '进入复习中心 · 今日翻卡', sub: 'SM-2 到期卡片集中复习', run: () => hub.openReviewCenter('today') },
    );
    const actionHits = q ? actions.filter(a => match(lower, a.title, a.sub)) : actions;
    if (actionHits.length) groups.push({ label: '快速跳转与操作', rows: actionHits });
    if (!q) return groups;

    // 题库题目（已加载的内置 + 自定义题库）
    const quiz = getQuizApi();
    const questions = [];
    if (quiz) {
      outer: for (const b of quiz.store.banks) {
        for (const question of b.questions) {
          if (match(lower, question.stem, question.chapter, question.source, question.paper, question.type)) {
            questions.push({
              kind: '题目',
              title: String(question.stem).replace(/^\s*【[^】]*】\s*/, '').slice(0, 64),
              sub: `${b.name} · ${question.chapter || '未分类'}`,
              run: () => { void gotoQuizQuestion(question.uid); },
            });
            if (questions.length >= 6) break outer;
          }
        }
      }
    }
    if (questions.length) groups.push({ label: '题库题目', rows: questions });

    // 一手检索示例问题（本机真实内容，点击预填到检索输入框）
    const examples = SEARCH_EXAMPLES
      .filter(ex => match(lower, ex.title, ex.desc, ex.question))
      .slice(0, 3)
      .map(ex => ({
        kind: '检索问题', title: ex.title, sub: ex.desc,
        run: () => hub.prefillSearchQuestion(ex.question),
      }));
    if (examples.length) groups.push({ label: '一手检索示例', rows: examples });

    // 英语词库 + 生词本
    const words = [];
    const seen = new Set();
    for (const e of vocabGetState().notebook) {
      if (match(lower, e.word, ...(e.trans || []).map(t => t.meaning))) {
        words.push({
          kind: '生词本', title: e.word,
          sub: (e.trans || []).slice(0, 2).map(t => `${t.pos ? t.pos + '. ' : ''}${t.meaning}`).join('；') || '点击查看词卡',
          run: () => { void gotoVocabWord(e.word); },
        });
        seen.add(e.word.toLowerCase());
        if (words.length >= 3) break;
      }
    }
    for (const hit of wordHits) {
      if (seen.has(hit.word.toLowerCase())) continue;
      words.push({
        kind: '词库', title: hit.word,
        sub: `${hit.books.map(b => BOOK_LABELS[b] || b).join('/')} · ${(hit.trans || []).slice(0, 2).map(t => `${t.pos ? t.pos + '. ' : ''}${t.meaning}`).join('；') || '点击查看词卡'}`,
        run: () => { void gotoVocabWord(hit.word); },
      });
      if (words.length >= 7) break;
    }
    if (words.length) groups.push({ label: '英语词库与生词本', rows: words });

    // 统一复习卡
    const cards = store.getReviewCards()
      .filter(c => match(lower, c.front, c.back, c.title, c.claim, c.source, ...(c.tags || [])))
      .slice(0, 5)
      .map(c => ({
        kind: '复习卡', title: String(c.front || c.title || c.claim || '复习卡').slice(0, 64),
        sub: MODULE_LABELS[c.module] || '复习卡',
        run: () => hub.openReviewCenter('library', c.id),
      }));
    if (cards.length) groups.push({ label: '统一复习卡', rows: cards });

    // 本地材料库（标题 + 段落内容）
    const materials = store.getMaterials()
      .filter(m => match(lower, m.title, ...m.paragraphs.map(p => p.text)))
      .slice(0, 4)
      .map(m => ({
        kind: '本地材料', title: m.title,
        sub: `${m.paragraphs.length} 段${store.findCourse(m.courseId) ? ' · ' + store.findCourse(m.courseId).name : ''} · 回车载入依据核查`,
        run: () => openMaterial(m.id),
      }));
    if (materials.length) groups.push({ label: '本地材料库', rows: materials });

    // 课表课程
    const courses = store.getCourses()
      .filter(c => match(lower, c.name, c.teacher, c.location))
      .slice(0, 4)
      .map(c => ({
        kind: '课程', title: c.name,
        sub: [c.teacher, c.location].filter(Boolean).join(' · ') || '本周课表',
        run: () => hub.showView('schedule'),
      }));
    if (courses.length) groups.push({ label: '课表课程', rows: courses });

    // 考试 / 作业 / 论文 DDL
    const deadlines = store.getDeadlines()
      .filter(d => match(lower, d.title, KIND_LABELS[d.kind], store.findCourse(d.courseId)?.name))
      .slice(0, 5)
      .map(d => ({
        kind: 'DDL', title: d.title,
        sub: `${KIND_LABELS[d.kind] || '任务'} · ${d.dueDate}${d.done ? ' · 已完成' : ''}`,
        run: () => hub.showView('home'),
      }));
    if (deadlines.length) groups.push({ label: 'DDL 与考试倒计时', rows: deadlines });

    // 历史检索对话
    const chats = store.getChats()
      .filter(c => match(lower, c.title))
      .slice(0, 4)
      .map(c => ({ kind: '检索对话', title: c.title || '未命名对话', sub: '一手检索历史', run: () => hub.openSearchChat(c.id) }));
    if (chats.length) groups.push({ label: '历史检索对话', rows: chats });

    // 导师会话
    const sessions = getSessionList()
      .filter(s => match(lower, s.title, s.courseName))
      .slice(0, 4)
      .map(s => ({ kind: '导师会话', title: s.title, sub: s.courseName || '辅助学习', run: () => gotoTutorSession(s.id) }));
    if (sessions.length) groups.push({ label: '辅助学习会话', rows: sessions });

    return groups;
  }

  function paint() {
    const q = lastQuery;
    const groups = buildGroups(q);
    items = [];
    list.replaceChildren();
    if (!groups.length) {
      list.append(el('p', `没有匹配「${q}」的内容。试试题目关键词、英文单词或课程名。`, 'cp-empty'));
      return;
    }
    sel = Math.min(sel, groups.reduce((n, g) => n + g.rows.length, 0) - 1);
    let idx = 0;
    for (const group of groups) {
      list.append(el('div', group.label, 'cp-group'));
      for (const row of group.rows) {
        const i = idx++;
        items.push(row);
        const b = el('button', undefined, 'cp-item' + (i === sel ? ' sel' : ''));
        b.type = 'button';
        b.append(el('span', row.kind, 'cp-kind'));
        const text = el('span', undefined, 'cp-text');
        text.append(el('span', row.title, 'cp-title'), el('span', row.sub, 'cp-sub'));
        b.append(text);
        b.addEventListener('click', () => exec(i));
        b.addEventListener('mouseenter', () => { sel = i; syncSel(); });
        list.append(b);
      }
    }
    if (!q) list.append(el('p', '输入关键词即可检索 5 套题库、13,582 离线词库、复习卡、本地材料、课程与历史会话。', 'cp-hint'));
  }

  function syncSel() {
    [...list.querySelectorAll('.cp-item')].forEach((node, i) => node.classList.toggle('sel', i === sel));
  }

  function move(delta) {
    if (!items.length) return;
    sel = (sel + delta + items.length) % items.length;
    syncSel();
    list.querySelectorAll('.cp-item')[sel]?.scrollIntoView({ block: 'nearest' });
  }

  function exec(i) {
    const item = items[i];
    if (!item) return;
    closePanel();
    item.run();
  }

  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      lastQuery = input.value.trim();
      wordHits = [];
      sel = 0;
      const token = ++seq;
      paint();
      if (lastQuery) {
        searchLexicon(lastQuery, 7).then(hits => {
          if (token !== seq || !open) return;
          wordHits = hits;
          paint();
        }).catch(() => {});
      }
    }, 60);
  });

  // 捕获阶段拦截：面板打开时屏蔽背景视图（刷题 / 词卡等）的全部键盘快捷键
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      e.stopPropagation();
      open ? closePanel() : openPanel();
      return;
    }
    if (!open) return;
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closePanel(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); exec(sel); }
  }, true);
}