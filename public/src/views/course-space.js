// 课程专属空间：全高抽屉，按真实本地数据聚合本课 DDL / 复习卡 / 题库与导师会话 / 专注记录
import { el } from '../dom.js';
import * as store from '../store.js';
import { askTutor, drillCourseInQuiz } from './modules.js';
import { openMaterial } from './verify.js';
import { startFocus } from '../focus-timer.js';

const DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
export const KIND_LABELS = { exam: '考试', homework: '作业', paper: '论文' };

// 与循证刷题 drillCourse 相同的课程 → 题库映射规则
const QUIZ_RULES = [
  [/英语/, 'kaoyan-english'],
  [/科研|论文|研究方法/, 'research-methods'],
  [/线性代数|线代/, 'kaoyan-math2'],
  [/数学.*(二|2)|数二/, 'kaoyan-math2'],
  [/数学.*(一|1)|数一/, 'kaoyan-math1'],
  [/数学|高数|微积分|概率/, 'cmc-math'],
];

function readJSON(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v ?? fallback;
  } catch { return fallback; }
}

export function daysLeft(dueDate) {
  const due = new Date(String(dueDate) + 'T00:00:00');
  if (Number.isNaN(due.getTime())) return 0;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((due - today) / 86400000);
}

export function deadlineBadge(d) {
  if (d.done) return { text: '已完成', cls: 'green' };
  const n = daysLeft(d.dueDate);
  if (n < 0) return { text: `已逾期 ${-n} 天`, cls: 'red' };
  if (n === 0) return { text: '今天到期', cls: 'red' };
  return { text: `剩 ${n} 天`, cls: n <= 3 ? 'red' : n <= 7 ? 'yellow' : 'green' };
}

export function sortDeadlines(list) {
  return [...list].sort((a, b) => (a.done - b.done) || String(a.dueDate).localeCompare(String(b.dueDate)));
}

/** 首页与课程空间共用的 DDL 行：勾选完成 / 倒计时徽章 / 删除 */
export function deadlineRow(d, { showCourse = false } = {}) {
  const row = el('div', undefined, 'ddl-row' + (d.done ? ' done' : ''));
  const check = el('input');
  check.type = 'checkbox';
  check.checked = !!d.done;
  check.className = 'ddl-check';
  check.setAttribute('aria-label', '标记完成：' + d.title);
  check.addEventListener('change', () => store.toggleDeadline(d.id));
  row.append(check, el('span', KIND_LABELS[d.kind] || '任务', 'ddl-kind'), el('span', d.title, 'ddl-title'));
  if (showCourse) {
    const c = store.findCourse(d.courseId);
    if (c) row.append(el('span', c.name, 'ddl-course'));
  }
  const b = deadlineBadge(d);
  row.append(el('span', b.text, 'ddl-badge ' + b.cls));
  const del = el('button', '✕', 'ddl-del');
  del.type = 'button';
  del.title = '删除该 DDL';
  del.setAttribute('aria-label', '删除：' + d.title);
  del.addEventListener('click', () => store.removeDeadline(d.id));
  row.append(del);
  return row;
}

// ---- 添加 DDL 弹窗（首页 / 课程空间共用） ----
let ddlDialog = null;
export function openDeadlineDialog(presetCourseId = null) {
  if (!ddlDialog) {
    ddlDialog = el('dialog', undefined, 'ddl-dialog');
    ddlDialog.setAttribute('aria-label', '添加 DDL');
    ddlDialog.append(el('h3', '添加 DDL / 考试'));
    const titleRow = el('div', undefined, 'f-row');
    titleRow.append(el('label', '标题 *'));
    const titleInput = el('input');
    titleInput.maxLength = 60;
    titleInput.placeholder = '如：高等数学期中考试';
    titleRow.append(titleInput);
    const two = el('div', undefined, 'f-2col');
    const kindRow = el('div', undefined, 'f-row');
    kindRow.append(el('label', '类型'));
    const kindSel = el('select');
    for (const [v, label] of Object.entries(KIND_LABELS)) {
      const o = el('option', label);
      o.value = v;
      kindSel.append(o);
    }
    kindRow.append(kindSel);
    const dateRow = el('div', undefined, 'f-row');
    dateRow.append(el('label', '截止日期 *'));
    const dateInput = el('input');
    dateInput.type = 'date';
    dateRow.append(dateInput);
    two.append(kindRow, dateRow);
    const courseRow = el('div', undefined, 'f-row');
    courseRow.append(el('label', '关联课程（可选）'));
    const courseSel = el('select');
    courseRow.append(courseSel);
    const status = el('p', undefined, 'ddl-dialog-status');
    const actions = el('div', undefined, 'm-actions');
    const cancel = el('button', '取消', 'm-btn');
    cancel.type = 'button';
    cancel.addEventListener('click', () => ddlDialog.close());
    const save = el('button', '保存 DDL', 'm-btn primary');
    save.type = 'button';
    save.addEventListener('click', () => {
      const title = titleInput.value.trim();
      if (!title) { status.textContent = '请填写标题。'; return; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value)) { status.textContent = '请选择截止日期。'; return; }
      store.addDeadline({
        title,
        kind: kindSel.value,
        dueDate: dateInput.value,
        courseId: store.findCourse(courseSel.value)?.id ?? null,
      });
      ddlDialog.close();
    });
    actions.append(cancel, save);
    ddlDialog.append(titleRow, two, courseRow, status, actions);
    document.body.append(ddlDialog);
    ddlDialog._fields = { titleInput, kindSel, dateInput, courseSel, status };
  }
  const { titleInput, kindSel, dateInput, courseSel, status } = ddlDialog._fields;
  titleInput.value = '';
  kindSel.value = 'homework';
  const d = new Date();
  d.setDate(d.getDate() + 7);
  dateInput.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  status.textContent = '';
  courseSel.replaceChildren();
  const none = el('option', '不关联课程');
  none.value = '';
  courseSel.append(none);
  for (const c of store.getCourses()) {
    const o = el('option', c.name);
    o.value = String(c.id);
    courseSel.append(o);
  }
  courseSel.value = presetCourseId != null ? String(presetCourseId) : '';
  if (!ddlDialog.open) ddlDialog.showModal();
  titleInput.focus();
}

function courseCards(course) {
  const key = course.name.toLowerCase();
  return store.getReviewCards().filter(c =>
    (c.courseId != null && String(c.courseId) === String(course.id))
    || c.courseName === course.name
    || [c.title, c.front, c.source, ...(c.tags || [])].some(v => typeof v === 'string' && v.toLowerCase().includes(key)));
}

function courseQuizStats(course) {
  const quiz = readJSON('evidenceQuiz.v1', null);
  const records = Object.entries(quiz?.records || {});
  const prefixes = [];
  for (const [re, id] of QUIZ_RULES) if (re.test(course.name)) { prefixes.push(id + '#'); break; }
  for (const b of quiz?.customBanks || []) if (b.course?.name === course.name) prefixes.push(b.id + '#');
  if (!prefixes.length) return { matched: false, done: 0, mistakes: 0 };
  let done = 0, mistakes = 0;
  for (const [uid, r] of records) {
    if (!prefixes.some(p => uid.startsWith(p))) continue;
    if (r?.status) done += 1;
    if (r && (r.inBook === true || (r.inBook === undefined && (r.status === 'wrong' || r.status === 'unsure')))) mistakes += 1;
  }
  return { matched: true, done, mistakes };
}

function courseSessions(course) {
  const tutor = readJSON('tutor-module-state', null);
  return (tutor?.sessions || []).filter(s => s.courseName === course.name || String(s.title || '').includes(course.name));
}

export function initCourseSpace(hub) {
  const overlay = el('div', undefined, 'cs-overlay');
  overlay.id = 'csOverlay';
  const panel = el('aside', undefined, 'cs-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', '课程专属空间');
  overlay.append(panel);
  document.body.append(overlay);

  let currentId = null;
  const isOpen = () => overlay.classList.contains('open');
  function close() { overlay.classList.remove('open'); currentId = null; }
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) close(); });

  function section(title, sub) {
    const sec = el('section', undefined, 'cs-sec');
    const head = el('div', undefined, 'cs-sec-head');
    head.append(el('h3', title));
    if (sub) head.append(el('span', sub, 'cs-sec-sub'));
    sec.append(head);
    return { sec, head };
  }

  function render() {
    const course = store.findCourse(currentId);
    if (!course) { close(); return; }
    panel.replaceChildren();
    const sched = store.getSchedule();

    // ---- 头部：课程名 / 教师 / 教室 / 上课时间 ----
    const head = el('header', undefined, 'cs-head');
    const dot = el('i', undefined, 'cs-dot');
    dot.style.background = course.color || 'var(--brand)';
    head.append(dot, el('h2', course.name));
    const closeBtn = el('button', '✕', 'icon-btn cs-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭课程空间');
    closeBtn.addEventListener('click', close);
    head.append(closeBtn);
    panel.append(head);

    const pStart = sched.periods[course.start - 1], pEnd = sched.periods[course.end - 1];
    const modeLabel = course.weekMode === 'odd' ? '仅单周' : course.weekMode === 'even' ? '仅双周' : '每周';
    const meta = el('div', undefined, 'cs-meta');
    meta.append(el('p', [course.teacher && `教师：${course.teacher}`, course.location && `教室：${course.location}`].filter(Boolean).join(' · ') || '未填写教师与教室'));
    meta.append(el('p', `${DAYS[course.day - 1]} 第 ${course.start}–${course.end} 节${pStart && pEnd ? `（${pStart.start}–${pEnd.end}）` : ''} · ${modeLabel} · 第 ${course.startWeek || 1}–${course.endWeek || 16} 周`));
    const totalFocus = store.focusMinutes({ courseId: course.id });
    meta.append(el('p', `🍅 本课累计专注 ${totalFocus} 分钟`, 'cs-meta-focus'));
    panel.append(meta);

    const body = el('div', undefined, 'cs-body');

    // ---- ① 本课 DDL 与考试任务 ----
    const ddlSec = section('本课 DDL 与考试');
    const addBtn = el('button', '+ 添加', 'cs-mini-btn');
    addBtn.type = 'button';
    addBtn.addEventListener('click', () => openDeadlineDialog(course.id));
    ddlSec.head.append(addBtn);
    const ddls = sortDeadlines(store.getDeadlines().filter(d => d.courseId != null && String(d.courseId) === String(course.id)));
    if (ddls.length) {
      const list = el('div', undefined, 'ddl-list');
      ddls.forEach(d => list.append(deadlineRow(d)));
      ddlSec.sec.append(list);
    } else {
      ddlSec.sec.append(el('p', '这门课还没有 DDL。点「+ 添加」记录考试、作业与论文截止时间。', 'cs-empty'));
    }
    body.append(ddlSec.sec);

    // ---- ② 本课关联复习卡 ----
    const cards = courseCards(course);
    const cardSec = section('本课关联复习卡', `${cards.length} 张`);
    if (cards.length) {
      for (const c of cards.slice(0, 4)) {
        cardSec.sec.append(el('div', String(c.front || c.title || c.claim || '复习卡').slice(0, 60), 'cs-card-line'));
      }
      if (cards.length > 4) cardSec.sec.append(el('p', `还有 ${cards.length - 4} 张…`, 'cs-empty'));
    } else {
      cardSec.sec.append(el('p', '还没有关联到本课的复习卡。去刷题或辅助学习里保存一张试试。', 'cs-empty'));
    }
    const cardActions = el('div', undefined, 'cs-actions');
    const goReview = el('button', '去复习中心专刷本课 →', 'm-btn primary');
    goReview.type = 'button';
    goReview.addEventListener('click', () => { const id = course.id; close(); hub.openReviewCenter?.('library', null, id); });
    cardActions.append(goReview);
    cardSec.sec.append(cardActions);
    body.append(cardSec.sec);

    // ---- ③ 本课关联题库与导师会话 ----
    const q = courseQuizStats(course);
    const sessions = courseSessions(course);
    const linkSec = section('本课刷题与导师', q.matched ? `已做 ${q.done} 题 · 待消灭错题 ${q.mistakes}` : '未匹配到内置题库');
    linkSec.sec.append(el('p', `关联导师会话 ${sessions.length} 个${sessions[0] ? ' · 最近：' + String(sessions[0].title || '').slice(0, 30) : ''}`, 'cs-empty'));
    const linkActions = el('div', undefined, 'cs-actions');
    const goQuiz = el('button', '去刷本课题目', 'm-btn');
    goQuiz.type = 'button';
    goQuiz.addEventListener('click', () => { const name = course.name; close(); drillCourseInQuiz(name); });
    const goTutor = el('button', '去辅助学习本课', 'm-btn');
    goTutor.type = 'button';
    goTutor.addEventListener('click', () => {
      const name = course.name;
      close();
      askTutor({
        sourceModule: 'course-space',
        title: `课程学习：${name}`,
        topic: name,
        courseName: name,
        question: `我想把「${name}」这门课学扎实。请先诊断我的基础，再一步步引导我。`,
      });
    });
    linkActions.append(goQuiz, goTutor);
    linkSec.sec.append(linkActions);
    body.append(linkSec.sec);

    // ---- ④ 本课本地材料库 ----
    const mats = store.getMaterials().filter(m => m.courseId != null && String(m.courseId) === String(course.id));
    const matSec = section('本课本地材料', `${mats.length} 份`);
    if (mats.length) {
      for (const m of mats) {
        const row = el('div', undefined, 'cs-mat-row');
        const info = el('div', undefined, 'cs-mat-info');
        info.append(el('strong', m.title, 'cs-mat-title'));
        info.append(el('span', `${m.paragraphs.length} 段 · ${new Date(m.savedAt).toLocaleDateString('zh-CN')}`, 'cs-mat-meta'));
        const open = el('button', '打开核查 →', 'cs-mini-btn');
        open.type = 'button';
        open.addEventListener('click', () => { const id = m.id; close(); openMaterial(id); });
        row.append(info, open);
        matSec.sec.append(row);
      }
    } else {
      matSec.sec.append(el('p', '还没有绑定到本课的材料。在依据核查里存入材料时选择本课即可。', 'cs-empty'));
    }
    body.append(matSec.sec);

    // ---- ⑤ 本课专注记录 ----
    const focusSec = section('本课专注记录', `累计 ${totalFocus} 分钟`);
    const logs = store.getFocusLogs().filter(l => l.courseId != null && String(l.courseId) === String(course.id));
    if (logs.length) {
      for (const l of logs.slice(0, 3)) {
        focusSec.sec.append(el('div', `${l.date} · ${l.label || '专注'} ${l.minutes} 分钟`, 'cs-card-line'));
      }
    } else {
      focusSec.sec.append(el('p', '还没有本课专注记录。开始一个番茄钟，把时间花在刀刃上。', 'cs-empty'));
    }
    const focusActions = el('div', undefined, 'cs-actions');
    const startBtn = el('button', '🍅 开始本课专注 25 分钟', 'm-btn primary');
    startBtn.type = 'button';
    startBtn.addEventListener('click', () => { const c = course; close(); startFocus(25, c); });
    focusActions.append(startBtn);
    focusSec.sec.append(focusActions);
    body.append(focusSec.sec);

    panel.append(body);
  }

  for (const ev of ['deadlines', 'focusLogs', 'reviewCards', 'courses', 'materials']) {
    store.subscribe(ev, () => { if (isOpen()) render(); });
  }

  return {
    open(courseId) {
      if (!store.findCourse(courseId)) return;
      currentId = courseId;
      render();
      overlay.classList.add('open');
    },
    close,
  };
}