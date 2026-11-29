// 模块 4：本周课表（Notion Calendar / Cron 级网格 + WakeUp 多时间段 + AI 截图识课表 / 文本导入）
import { byId, el } from '../dom.js';
import * as store from '../store.js';
import { buildIcs, parseIcs } from '../ics.js';
import { askTutor, openReviewCardsDialog, drillCourseInQuiz } from './modules.js';
import { readResponseJson, responseError } from '../api.js';

const DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const PALETTE = ['#5b8ff9', '#61c9a8', '#d4a72c', '#e8684a', '#6dc8ec', '#9270ca', '#e58c42', '#269a99', '#dd82ad', '#7262fd'];
const RH = 64;
const range = (a, b) => { const out = []; for (let w = a; w <= b; w++) out.push(w); return out; };
const toMin = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const setsIntersect = (a, b) => { for (const w of a) if (b.has(w)) return true; return false; };

// weeks 数组 → 可表达的旧规则（兼容 .ics / 旧数据）；任意自定义周以 weeks 为准
function weeksToRule(weeks) {
  const min = weeks[0], max = weeks[weeks.length - 1];
  const span = max - min + 1;
  if (weeks.length === span) return { weekMode: 'all', startWeek: min, endWeek: max };
  if (weeks.every(w => w % 2 === 1) && weeks.length === Math.ceil(span / 2)) return { weekMode: 'odd', startWeek: min, endWeek: max };
  if (weeks.every(w => w % 2 === 0) && weeks.length === Math.ceil(span / 2)) return { weekMode: 'even', startWeek: min, endWeek: max };
  return { weekMode: 'all', startWeek: min, endWeek: max };
}

function weeksBadge(c) {
  const ws = Array.isArray(c.weeks) && c.weeks.length ? c.weeks : null;
  if (ws) {
    const min = Math.min(...ws), max = Math.max(...ws);
    const span = max - min + 1;
    const stepped = ws.length === Math.ceil(span / 2);
    if (ws.every(w => w % 2 === 1) && stepped) return min === 1 && max >= 15 ? '单' : `单 ${min}-${max}周`;
    if (ws.every(w => w % 2 === 0) && stepped) return min === 2 && max >= 16 ? '双' : `双 ${min}-${max}周`;
    if (ws.length === span) return min === 1 && max === 16 ? '' : `${min}-${max}周`;
    return '自定义周';
  }
  const mode = c.weekMode === 'odd' ? '单' : c.weekMode === 'even' ? '双' : '';
  const ranged = (c.startWeek || 1) !== 1 || (c.endWeek || 16) !== 16;
  return [mode, ranged ? `${c.startWeek || 1}-${c.endWeek || 16}周` : ''].filter(Boolean).join(' · ');
}

export function initSchedule(hub) {
  const sched = store.getSchedule();
  let viewWeek = Math.max(1, Math.min(20, store.realCurrentWeek()));
  if (sched.currentWeek !== viewWeek) {
    sched.currentWeek = viewWeek;
    store.saveSchedule();
  }
  const saveSched = () => store.saveSchedule();
  const ttGrid = byId('ttGrid');
  const ttScroll = document.querySelector('.tt-scroll');
  const courseOverlay = byId('courseOverlay');
  const settingsOverlay = byId('settingsOverlay');
  const todayIdx = (new Date().getDay() + 6) % 7;
  byId('ttDate').textContent = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());

  function renderSummary() {
    const hours = sched.courses.reduce((sum, c) => sum + (c.end - c.start + 1), 0);
    const active = sched.courses.filter(c => store.courseInWeek(c)).length;
    byId('ttSummary').textContent = `${sched.courses.length} 门课程 · 每周 ${hours} 节 · 本周 ${active} 门`;
  }

  function renderWeekNav() {
    byId('ttWeekLabel').textContent = `第 ${viewWeek} 周 · ${viewWeek % 2 === 1 ? '单周' : '双周'}`;
    byId('ttWeekPrev').disabled = viewWeek <= 1;
    byId('ttWeekNext').disabled = viewWeek >= 20;
  }
  byId('ttWeekPrev').addEventListener('click', () => { viewWeek = Math.max(1, viewWeek - 1); renderSchedule(); });
  byId('ttWeekNext').addEventListener('click', () => { viewWeek = Math.min(20, viewWeek + 1); renderSchedule(); });
  byId('ttWeekToday').addEventListener('click', () => {
    viewWeek = Math.max(1, Math.min(20, store.realCurrentWeek()));
    sched.currentWeek = viewWeek;
    store.saveSchedule();
    renderSchedule();
  });

  // ---- 此刻时间红线 + 当前 / 下节动态状态胶囊 ----
  const nowMinutes = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60; };
  function periodAt(mins) {
    const ps = sched.periods;
    if (!ps.length || mins < toMin(ps[0].start) || mins > toMin(ps[ps.length - 1].end)) return null;
    for (let i = 0; i < ps.length; i++) {
      const s = toMin(ps[i].start), e = toMin(ps[i].end);
      if (mins <= e) return { index: i, frac: mins >= s ? (mins - s) / Math.max(1, e - s) : 0, gap: mins < s };
    }
    return null;
  }
  function updateNowIndicator() {
    ttGrid.querySelectorAll('.tt-now').forEach(n => n.remove());
    const col = ttGrid.querySelectorAll('.tt-col')[(new Date().getDay() + 6) % 7];
    if (!col) return;
    const cur = periodAt(nowMinutes());
    if (!cur) return;
    const line = el('div', undefined, 'tt-now');
    line.style.top = ((cur.index + cur.frac) * RH) + 'px';
    line.setAttribute('aria-hidden', 'true');
    col.appendChild(line);
  }
  function renderNowStatus() {
    const cap = byId('ttNowStatus');
    const today = (new Date().getDay() + 6) % 7 + 1;
    const mins = nowMinutes();
    const todays = sched.courses.filter(c => c.day === today && store.courseInWeek(c)).sort((a, b) => a.start - b.start);
    const cur = periodAt(mins);
    const active = cur && !cur.gap && todays.find(c => c.start <= cur.index + 1 && c.end >= cur.index + 1);
    let text, cls;
    if (active) {
      text = `正在上课 · ${active.name} · ${sched.periods[active.end - 1]?.end || ''} 下课`;
      cls = 'live';
    } else {
      const next = todays.find(c => toMin(sched.periods[c.start - 1]?.start || '00:00') > mins);
      if (next) {
        const delta = Math.max(1, Math.ceil(toMin(sched.periods[next.start - 1].start) - mins));
        text = `下节 ${next.name} · ${delta} 分钟后`;
        cls = 'next';
      } else {
        text = '今日已无课';
        cls = 'idle';
      }
    }
    cap.textContent = text;
    cap.className = 'tt-now-status ' + cls;
  }
  setInterval(() => {
    if (!byId('view-schedule').hidden) { updateNowIndicator(); renderNowStatus(); }
  }, 60000);

  // ---- 同天课程冲突并排分列（区间图贪心着色） ----
  function layoutDay(courses) {
    const sorted = [...courses].sort((a, b) => a.start - b.start || a.end - b.end);
    const clusters = [];
    let cur = null, curEnd = 0;
    for (const c of sorted) {
      if (!cur || c.start > curEnd) { cur = []; clusters.push(cur); curEnd = c.end; }
      else curEnd = Math.max(curEnd, c.end);
      cur.push(c);
    }
    const layout = new Map();
    for (const cluster of clusters) {
      const lanes = [];
      for (const c of cluster) {
        let li = lanes.findIndex(end => end < c.start);
        if (li < 0) { li = lanes.length; lanes.push(c.end); } else lanes[li] = c.end;
        layout.set(c.id, { lane: li });
      }
      for (const c of cluster) layout.get(c.id).lanes = lanes.length;
    }
    return layout;
  }

  function renderSchedule() {
    closePeriodEditor();
    renderSummary();
    renderWeekNav();
    renderNowStatus();
    byId('ttClearBtn').style.display = sched.courses.length ? '' : 'none';
    ttGrid.replaceChildren();
    const n = sched.periods.length;
    const nowMins = nowMinutes();
    ttGrid.appendChild(el('div', undefined, 'tt-corner'));
    DAYS.forEach((d, i) => {
      ttGrid.appendChild(el('div', d + (i === todayIdx ? ' · 今天' : ''), 'tt-day' + (i === todayIdx ? ' today' : '')));
    });
    const times = el('div', undefined, 'tt-times');
    sched.periods.forEach((p, i) => {
      const t = el('div', undefined, 'tt-time');
      t.dataset.index = i;
      t.title = '点击编辑时间';
      t.tabIndex = 0;
      t.addEventListener('click', (e) => { e.stopPropagation(); openPeriodEditor(i, t); });
      t.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPeriodEditor(i, t); } });
      t.append(el('b', String(i + 1)), el('span', p.start), el('span', p.end));
      times.appendChild(t);
    });
    ttGrid.appendChild(times);
    for (let d = 0; d < 7; d++) {
      const col = el('div', undefined, 'tt-col' + (d === todayIdx ? ' today' : ''));
      for (let p = 1; p <= n; p++) {
        const cell = el('div', undefined, 'tt-cell');
        cell.dataset.day = d + 1;
        cell.dataset.period = p;
        cell.title = '点击添加课程；按住向下拖选多节';
        cell.addEventListener('click', () => openCourseModal(null, d + 1, p, p));
        cell.addEventListener('pointerdown', (e) => startGridSelect(e, cell));
        col.appendChild(cell);
      }
      const dayCourses = sched.courses.filter(c => c.day === d + 1);
      const layout = layoutDay(dayCourses);
      dayCourses.forEach(c => {
        const inWeek = store.courseInWeek(c, viewWeek);
        const past = d === todayIdx && inWeek && nowMins > toMin(sched.periods[c.end - 1]?.end || '23:59');
        const card = el('div', undefined, 'tt-course' + (inWeek ? '' : ' off-week') + (past ? ' past' : ''));
        card.dataset.id = c.id;
        card.style.setProperty('--cc', c.color || PALETTE[0]);
        const { lane, lanes } = layout.get(c.id);
        card.style.left = `calc(${(lane / lanes) * 100}% + 3px)`;
        card.style.width = `calc(${100 / lanes}% - 6px)`;
        card.style.top = ((c.start - 1) * RH + 2) + 'px';
        card.style.height = ((c.end - c.start + 1) * RH - 5) + 'px';
        card.appendChild(el('div', c.name, 'n'));
        const sub = [c.location, c.teacher].filter(Boolean).join(' · ');
        if (sub) card.appendChild(el('div', sub, 'loc'));
        const badge = weeksBadge(c);
        if (badge) card.appendChild(el('div', badge, 'wk'));
        card.title = `${c.name}${badge ? ' · ' + badge : ''} · ${DAYS[c.day - 1]} 第${c.start}–${c.end}节`;
        card.addEventListener('click', (e) => { e.stopPropagation(); openCourseModal(c); });
        card.addEventListener('pointerdown', (e) => startCourseDrag(e, c, card));
        col.appendChild(card);
      });
      ttGrid.appendChild(col);
    }
    updateNowIndicator();
  }

  // ---- 空白网格拖拽框选创建 ----
  let suppressClick = false;
  function startGridSelect(e, cell) {
    if (e.pointerType !== 'mouse' || e.button !== 0 || drag) return;
    const day = +cell.dataset.day, p0 = +cell.dataset.period;
    const col = cell.parentElement;
    let lo = p0, hi = p0, active = false;
    const paint = () => {
      col.querySelectorAll('.tt-cell').forEach(c => {
        const p = +c.dataset.period;
        c.classList.toggle('tt-selecting', active && p >= lo && p <= hi);
      });
    };
    const onMove = (ev) => {
      const r = col.getBoundingClientRect();
      const n = sched.periods.length;
      const p = Math.max(1, Math.min(n, Math.floor((ev.clientY - r.top) / RH) + 1));
      lo = Math.min(p0, p); hi = Math.max(p0, p);
      if (hi > lo) active = true;
      paint();
    };
    const finish = (apply) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      col.querySelectorAll('.tt-selecting').forEach(c => c.classList.remove('tt-selecting'));
      const wasActive = active;
      active = false;
      if (wasActive && apply) {
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 300);
        openCourseModal(null, day, lo, hi);
      }
    };
    const onUp = () => finish(true);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  // ---- 课程拖拽 ----
  let drag = null, cancelActiveDrag = null;
  document.addEventListener('click', (e) => {
    if (suppressClick) { suppressClick = false; e.stopPropagation(); e.preventDefault(); }
  }, true);

  function startCourseDrag(e, course, card) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (drag) return;
    const startX = e.clientX, startY = e.clientY;
    const rect = card.getBoundingClientRect();
    const offX = startX - rect.left, offY = startY - rect.top;
    const dur = course.end - course.start + 1;
    const cols = [...ttGrid.querySelectorAll('.tt-col')];
    let ghost = null, preview = null, target = null, raf = 0;

    const computeTarget = (x, y) => {
      for (let i = 0; i < cols.length; i++) {
        const r = cols[i].getBoundingClientRect();
        if (x >= r.left && x <= r.right) {
          const n = sched.periods.length;
          const start = Math.max(1, Math.min(n - dur + 1, Math.floor((y - r.top) / RH) + 1));
          return { day: i + 1, start, col: cols[i] };
        }
      }
      return null;
    };
    const update = () => {
      ghost.style.left = (drag.x - offX) + 'px';
      ghost.style.top = (drag.y - offY) + 'px';
      target = computeTarget(drag.x, drag.y);
      if (!target) { if (preview) { preview.remove(); preview = null; } return; }
      if (!preview) { preview = el('div', undefined, 'tt-drop-preview'); }
      if (preview.parentNode !== target.col) target.col.appendChild(preview);
      preview.style.top = ((target.start - 1) * RH + 2) + 'px';
      preview.style.height = (dur * RH - 5) + 'px';
    };
    const tick = () => {
      if (!drag || !ghost) return;
      const r = ttScroll.getBoundingClientRect();
      let dx = 0, dy = 0;
      if (drag.y < r.top + 44) dy = -10; else if (drag.y > r.bottom - 44) dy = 10;
      if (drag.x < r.left + 44) dx = -10; else if (drag.x > r.right - 44) dx = 10;
      if (dx || dy) { ttScroll.scrollTop += dy; ttScroll.scrollLeft += dx; update(); }
      raf = requestAnimationFrame(tick);
    };
    const onMove = (ev) => {
      if (!drag) return;
      drag.x = ev.clientX; drag.y = ev.clientY;
      if (!ghost && Math.hypot(drag.x - startX, drag.y - startY) > 5) {
        ghost = card.cloneNode(true);
        ghost.classList.add('tt-ghost');
        ghost.style.width = rect.width + 'px';
        ghost.style.height = rect.height + 'px';
        document.body.appendChild(ghost);
        card.classList.add('dragging');
        document.body.classList.add('course-dragging');
        drag.moved = true;
        raf = requestAnimationFrame(tick);
      }
      if (ghost) update();
    };
    const finish = (apply) => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      document.removeEventListener('keydown', onKey, true);
      if (ghost) ghost.remove();
      if (preview) preview.remove();
      card.classList.remove('dragging');
      document.body.classList.remove('course-dragging');
      const t = target, moved = drag.moved;
      drag = null;
      cancelActiveDrag = null;
      if (!moved) return;
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 300);
      if (apply && t && (t.day !== course.day || t.start !== course.start)) {
        const end = t.start + dur - 1;
        const courseWeekSet = new Set(store.courseWeeks(course));
        const clash = sched.courses.find(c => c.id !== course.id && c.day === t.day && c.start <= end && c.end >= t.start
          && setsIntersect(new Set(store.courseWeeks(c)), courseWeekSet));
        if (!clash || confirm('该时段已有「' + clash.name + '」，仍要放置吗？')) {
          course.day = t.day; course.start = t.start; course.end = end;
          saveSched();
        }
      }
      renderSchedule();
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); finish(false); } };
    drag = { x: startX, y: startY, moved: false };
    cancelActiveDrag = () => finish(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    document.addEventListener('keydown', onKey, true);
  }

  // ---- 节次时间编辑 ----
  let periodEditor = null;
  function closePeriodEditor() {
    if (!periodEditor) return;
    periodEditor.remove();
    periodEditor = null;
  }
  function openPeriodEditor(i, cell) {
    closePeriodEditor();
    const p = sched.periods[i];
    const box = el('div', undefined, 'tt-time-editor');
    const mkRow = (label, value) => {
      const row = el('div', undefined, 'pe-row');
      const input = el('input');
      input.type = 'time';
      input.value = value;
      input.setAttribute('aria-label', label + '时间');
      row.append(el('span', label), input);
      return { row, input };
    };
    const startRow = mkRow('开始', p.start);
    const endRow = mkRow('结束', p.end);
    const actions = el('div', undefined, 'pe-actions');
    const cancel = el('button', '取消');
    cancel.type = 'button';
    const save = el('button', '保存', 'primary');
    save.type = 'button';
    actions.append(cancel, save);
    box.append(startRow.row, endRow.row, actions);
    box.addEventListener('click', (e) => e.stopPropagation());
    const commit = () => {
      if (!startRow.input.value || !endRow.input.value) { alert('请填写开始和结束时间'); return; }
      sched.periods[i] = { start: startRow.input.value, end: endRow.input.value };
      saveSched();
      renderSchedule();
    };
    cancel.addEventListener('click', closePeriodEditor);
    save.addEventListener('click', commit);
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePeriodEditor(); }
    });
    cell.appendChild(box);
    periodEditor = box;
    startRow.input.focus();
  }
  document.addEventListener('click', () => { if (!hub.downInside('.tt-time-editor')) closePeriodEditor(); });

  // ---- 课程弹窗（WakeUp 式多时间段） ----
  let editingId = null, editingCourse = null, editingGroupIds = new Set(), pickedColor = PALETTE[0], slots = [];
  const fSlots = byId('fSlots'), fColors = byId('fColors');
  const WEEK_CHIPS = [
    ['全部 (1–16)', () => range(1, 16)],
    ['单周', () => range(1, 16).filter(w => w % 2 === 1)],
    ['双周', () => range(1, 16).filter(w => w % 2 === 0)],
    ['前半 (1–8)', () => range(1, 8)],
    ['后半 (9–16)', () => range(9, 16)],
  ];

  function courseCardCount(name) {
    const key = String(name).toLowerCase();
    return store.getReviewCards().filter(c => [c.courseName, c.source, c.title, c.front].some(v => typeof v === 'string' && v.toLowerCase().includes(key))).length;
  }

  function fillSelect(sel, options, value) {
    sel.replaceChildren();
    options.forEach(([v, label]) => {
      const o = document.createElement('option');
      o.value = v; o.textContent = label;
      sel.appendChild(o);
    });
    sel.value = value;
  }
  function renderSwatches() {
    fColors.replaceChildren();
    PALETTE.forEach(color => {
      const s = el('button', undefined, 'swatch' + (color === pickedColor ? ' sel' : ''));
      s.type = 'button';
      s.style.background = color;
      s.title = '选择课程颜色';
      s.setAttribute('aria-label', '选择颜色 ' + color);
      s.addEventListener('click', () => { pickedColor = color; renderSwatches(); });
      fColors.appendChild(s);
    });
  }

  function slotField(label, control) {
    const wrap = el('div', undefined, 'f-slot-field');
    wrap.append(el('span', label, 'f-slot-label'), control);
    return wrap;
  }

  function makeSlotRow(slot, idx) {
    const row = el('div', undefined, 'f-slot');
    row.dataset.slot = idx;
    const head = el('div', undefined, 'f-slot-head');
    head.append(el('span', `时间段 ${idx + 1}`, 'f-slot-num'));
    const del = el('button', '✕ 删除时段', 'f-slot-del');
    del.type = 'button';
    del.addEventListener('click', () => {
      if (slots.length <= 1) { alert('至少保留一个上课时间段。'); return; }
      slots.splice(idx, 1);
      renderSlots();
    });
    head.append(del);
    const n = sched.periods.length;
    const periodOpts = sched.periods.map((p, i) => [i + 1, '第' + (i + 1) + '节 (' + p.start + '-' + p.end + ')']);
    const daySel = el('select');
    daySel.setAttribute('aria-label', `时间段 ${idx + 1} 星期`);
    fillSelect(daySel, DAYS.map((d, i) => [i + 1, d]), slot.day);
    daySel.addEventListener('change', () => { slot.day = +daySel.value; });
    const startSel = el('select');
    startSel.setAttribute('aria-label', `时间段 ${idx + 1} 开始节次`);
    fillSelect(startSel, periodOpts, slot.start);
    startSel.addEventListener('change', () => { slot.start = +startSel.value; });
    const endSel = el('select');
    endSel.setAttribute('aria-label', `时间段 ${idx + 1} 结束节次`);
    fillSelect(endSel, periodOpts, slot.end);
    endSel.addEventListener('change', () => { slot.end = +endSel.value; });
    const locInput = el('input');
    locInput.maxLength = 20;
    locInput.placeholder = '教室（可选）';
    locInput.value = slot.location;
    locInput.setAttribute('aria-label', `时间段 ${idx + 1} 教室`);
    locInput.addEventListener('input', () => { slot.location = locInput.value; });
    const teacherInput = el('input');
    teacherInput.maxLength = 20;
    teacherInput.placeholder = '教师（可选）';
    teacherInput.value = slot.teacher;
    teacherInput.setAttribute('aria-label', `时间段 ${idx + 1} 教师`);
    teacherInput.addEventListener('input', () => { slot.teacher = teacherInput.value; });
    const grid = el('div', undefined, 'f-slot-grid');
    grid.append(slotField('星期', daySel), slotField('开始节次', startSel), slotField('结束节次', endSel), slotField('教室', locInput), slotField('教师', teacherInput));

    const chips = el('div', undefined, 'f-week-chips');
    const chipBtns = WEEK_CHIPS.map(([label, fn]) => {
      const b = el('button', label, 'f-week-chip');
      b.type = 'button';
      b.addEventListener('click', () => { slot.weeks = new Set(fn()); paintWeeks(); });
      chips.append(b);
      return { b, fn };
    });
    const dots = el('div', undefined, 'f-week-dots');
    dots.setAttribute('aria-label', `时间段 ${idx + 1} 上课周次点阵（1–20 周）`);
    const dotBtns = range(1, 20).map(w => {
      const d = el('button', String(w), 'f-week-dot');
      d.type = 'button';
      d.setAttribute('aria-label', `第 ${w} 周`);
      d.addEventListener('click', () => {
        if (slot.weeks.has(w)) slot.weeks.delete(w); else slot.weeks.add(w);
        paintWeeks();
      });
      dots.append(d);
      return d;
    });
    function paintWeeks() {
      dotBtns.forEach((d, i) => {
        const on = slot.weeks.has(i + 1);
        d.classList.toggle('on', on);
        d.setAttribute('aria-pressed', String(on));
      });
      chipBtns.forEach(({ b, fn }) => {
        const target = fn();
        const same = target.length === slot.weeks.size && target.every(w => slot.weeks.has(w));
        b.classList.toggle('sel', same);
        b.setAttribute('aria-pressed', String(same));
      });
    }
    paintWeeks();
    row.append(head, grid, chips, dots);
    return row;
  }

  function renderSlots() {
    fSlots.replaceChildren();
    slots.forEach((s, i) => fSlots.appendChild(makeSlotRow(s, i)));
  }

  byId('fAddSlot').addEventListener('click', () => {
    const n = sched.periods.length;
    slots.push({ day: todayIdx + 1, start: 1, end: Math.min(2, n), location: '', teacher: '', weeks: new Set(range(1, 16)) });
    renderSlots();
    fSlots.lastElementChild?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });

  function openCourseModal(course, day, startP, endP) {
    editingCourse = course || null;
    editingId = course ? course.id : null;
    if (course) {
      const group = course.groupId ? sched.courses.filter(c => c.groupId === course.groupId) : [course];
      editingGroupIds = new Set(group.map(c => c.id));
      slots = group.map(c => ({ id: c.id, day: c.day, start: c.start, end: c.end, location: c.location || '', teacher: c.teacher || '', weeks: new Set(store.courseWeeks(c)) }));
      byId('fName').value = course.name;
      pickedColor = course.color || PALETTE[0];
    } else {
      editingGroupIds = new Set();
      const p = startP || 1;
      slots = [{ day: day || todayIdx + 1, start: p, end: endP || p, location: '', teacher: '', weeks: new Set(range(1, 16)) }];
      byId('fName').value = '';
      pickedColor = PALETTE[sched.courses.length % PALETTE.length];
    }
    byId('courseModalTitle').textContent = course ? '编辑课程' : '添加课程';
    byId('fDelete').style.display = course ? '' : 'none';
    byId('fLinkage').hidden = !course;
    if (course) byId('fLinkCount').textContent = `本课复习卡 ${courseCardCount(course.name)} 张`;
    renderSwatches();
    renderSlots();
    courseOverlay.classList.add('open');
    setTimeout(() => byId('fName').focus(), 120);
  }
  byId('fCancel').addEventListener('click', hub.closeModals);
  byId('fSave').addEventListener('click', () => {
    const name = byId('fName').value.trim();
    if (!name) { alert('请填写课程名称'); return; }
    for (const [i, s] of slots.entries()) {
      if (s.end < s.start) { alert(`时间段 ${i + 1}：结束节次不能早于开始节次。`); return; }
      if (!s.weeks.size) { alert(`时间段 ${i + 1}：请至少选择一个上课周次。`); return; }
    }
    const outside = sched.courses.filter(c => !editingGroupIds.has(c.id));
    for (const [i, s] of slots.entries()) {
      const clash = outside.find(c => c.day === s.day && c.start <= s.end && c.end >= s.start
        && setsIntersect(new Set(store.courseWeeks(c)), s.weeks));
      if (clash && !confirm(`时间段 ${i + 1} 与「${clash.name}」时间冲突，仍要保存吗？`)) return;
    }
    const groupId = editingCourse?.groupId || 'g' + Date.now() + Math.random().toString(36).slice(2, 6);
    sched.courses = sched.courses.filter(c => !editingGroupIds.has(c.id));
    slots.forEach((s, i) => {
      const weeks = [...s.weeks].sort((a, b) => a - b);
      const rule = weeksToRule(weeks);
      sched.courses.push({
        id: s.id != null ? s.id : 'c' + Date.now() + '-' + i,
        groupId, name,
        teacher: s.teacher.trim(), location: s.location.trim(),
        day: s.day, start: s.start, end: s.end,
        color: pickedColor,
        weekMode: rule.weekMode, startWeek: rule.startWeek, endWeek: rule.endWeek,
        weeks,
      });
    });
    saveSched(); renderSchedule(); hub.closeModals();
  });
  byId('fDelete').addEventListener('click', () => {
    const count = editingGroupIds.size;
    if (count > 1 && !confirm(`删除「${editingCourse.name}」的全部 ${count} 个上课时间段？`)) return;
    sched.courses = sched.courses.filter(c => !editingGroupIds.has(c.id));
    saveSched(); renderSchedule(); hub.closeModals();
  });
  byId('ttAddBtn').addEventListener('click', () => openCourseModal(null));
  byId('ttClearBtn').addEventListener('click', () => {
    if (!sched.courses.length) return;
    if (confirm(`清空全部 ${sched.courses.length} 门课程？此操作不可撤销（作息时间会保留）。`)) {
      store.clearSchedule();
      renderSchedule();
    }
  });

  // ---- .ics 日历导入导出（RFC 5545，兼容 weeks / groupId） ----
  const icsStatus = byId('ttIcsStatus');
  function setIcsStatus(msg, isErr) {
    icsStatus.textContent = msg;
    icsStatus.classList.toggle('err', !!isErr);
  }
  byId('ttIcsExport').addEventListener('click', () => {
    if (!sched.courses.length) { setIcsStatus('课表为空，先添加课程再导出。', true); return; }
    const { text, count } = buildIcs(sched);
    const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = el('a');
    a.href = url;
    a.download = '课表.ics';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    setIcsStatus(`已导出 ${count} 门课程（.ics，可导入 Apple 日历 / Outlook）`);
  });
  byId('ttIcsFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const events = parseIcs(await file.text());
      if (!events.length) { setIcsStatus('未在该 .ics 中解析到可用的 VEVENT 课程事件。', true); return; }
      const grouped = new Map();
      for (const ev of events) {
        const key = ev.groupId || `name:${ev.summary.trim().toLocaleLowerCase()}`;
        if (!grouped.has(key)) grouped.set(key, { summary: ev.summary, groupId: ev.groupId, events: [] });
        grouped.get(key).events.push(ev);
      }
      const nearestPeriod = (date, key) => {
        const mins = date.getHours() * 60 + date.getMinutes();
        let best = 0, bestDiff = Infinity;
        sched.periods.forEach((p, i) => {
          const diff = Math.abs(toMin(p[key]) - mins);
          if (diff < bestDiff) { bestDiff = diff; best = i; }
        });
        return best + 1;
      };
      let added = 0, importedGroups = 0;
      for (const group of grouped.values()) {
        const name = group.summary.slice(0, 40);
        const existing = sched.courses.find(c => c.name === name);
        const groupId = existing?.groupId || group.groupId || 'g-ics-' + Date.now() + '-' + importedGroups;
        const slots = new Map();
        for (const ev of group.events) {
          const day = (ev.start.getDay() + 6) % 7 + 1;
          const start = nearestPeriod(ev.start, 'start');
          const end = Math.max(start, ev.end ? nearestPeriod(ev.end, 'end') : start);
          const slotKey = `${day}:${start}:${end}`;
          if (!slots.has(slotKey)) {
            slots.set(slotKey, {
              day, start, end,
              teacher: (ev.teacher || (/教师：([^\n]+)/.exec(ev.description)?.[1] || '').trim()).slice(0, 20),
              location: ev.location.slice(0, 20),
              color: /^#[0-9a-fA-F]{6}$/.test(ev.color) ? ev.color : '',
              weeks: new Set(),
            });
          }
          const slot = slots.get(slotKey);
          if (!slot.teacher) slot.teacher = (ev.teacher || (/教师：([^\n]+)/.exec(ev.description)?.[1] || '').trim()).slice(0, 20);
          if (!slot.location) slot.location = ev.location.slice(0, 20);
          if (!slot.color && /^#[0-9a-fA-F]{6}$/.test(ev.color)) slot.color = ev.color;
          const weeks = ev.weeks.length ? ev.weeks : range(ev.startWeek, ev.endWeek).filter(w => ev.weekMode === 'odd' ? w % 2 === 1 : ev.weekMode === 'even' ? w % 2 === 0 : true);
          weeks.forEach(w => slot.weeks.add(w));
        }
        let groupAdded = 0;
        for (const slot of slots.values()) {
          if (sched.courses.some(c => c.name === name && c.day === slot.day && c.start === slot.start && c.end === slot.end)) continue;
          const weeks = [...slot.weeks].sort((a, b) => a - b);
          if (!weeks.length) continue;
          sched.courses.push({
            id: 'ics-' + Date.now() + '-' + added,
            groupId, name,
            teacher: slot.teacher,
            location: slot.location,
            day: slot.day, start: slot.start, end: slot.end,
            color: slot.color || PALETTE[sched.courses.length % PALETTE.length],
            weekMode: 'all', startWeek: weeks[0], endWeek: weeks[weeks.length - 1],
            weeks,
          });
          added += 1;
          groupAdded += 1;
        }
        if (groupAdded) importedGroups += 1;
      }
      if (added) { saveSched(); renderSchedule(); }
      hub.closeModals();
      setIcsStatus(added ? `已导入 ${added} 个课程时间段（${importedGroups} 门课程，解析 ${events.length} 个事件）` : '事件均已存在，未重复导入。');
    } catch (err) {
      setIcsStatus('导入失败：' + (err.message || '文件无法解析'), true);
    }
  });

  // ---- 统一导入弹窗：AI 截图识课表 / 教务文本 ----
  const importOverlay = byId('ttImportOverlay');
  let imgDataUrl = '';
  let previewRows = [];

  function setImportTab(tab) {
    const img = tab === 'img';
    byId('ttImpTabImg').setAttribute('aria-pressed', String(img));
    byId('ttImpTabText').setAttribute('aria-pressed', String(!img));
    byId('ttImpImgPanel').hidden = !img;
    byId('ttImpTextPanel').hidden = img;
  }
  byId('ttImpTabImg').addEventListener('click', () => setImportTab('img'));
  byId('ttImpTabText').addEventListener('click', () => setImportTab('text'));
  byId('ttImgToText').addEventListener('click', () => setImportTab('text'));
  function hidePreview() {
    previewRows = [];
    byId('ttImpPreviewWrap').hidden = true;
    byId('ttImpConfirm').hidden = true;
  }
  function openImport(tab) {
    hidePreview();
    byId('ttImgStatus').textContent = '';
    byId('ttTextStatus').textContent = '';
    byId('ttImgToText').hidden = true;
    setImportTab(tab);
    importOverlay.classList.add('open');
  }
  byId('ttImageImportBtn').addEventListener('click', () => openImport('img'));
  byId('ttIcsImport').addEventListener('click', () => openImport('text'));
  byId('ttImpClose').addEventListener('click', hub.closeModals);
  byId('ttIcsFileBtn').addEventListener('click', () => byId('ttIcsFile').click());

  function setImgStatus(msg, isErr) {
    const s = byId('ttImgStatus');
    s.textContent = msg;
    s.classList.toggle('err', !!isErr);
  }
  function loadScheduleImage(file) {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { setImgStatus('仅支持 PNG / JPEG / WebP 图片。', true); return; }
    if (file.size > 4 * 1024 * 1024) { setImgStatus('图片超过 4MB 上限，请压缩后重试。', true); return; }
    const reader = new FileReader();
    reader.onload = () => {
      imgDataUrl = String(reader.result);
      const img = byId('ttImgPreview');
      img.src = imgDataUrl;
      img.hidden = false;
      setImgStatus('截图已就绪，点「AI 识别课表」。');
    };
    reader.onerror = () => setImgStatus('无法读取该图片，请重试。', true);
    reader.readAsDataURL(file);
  }
  const imgDrop = byId('ttImgDrop');
  imgDrop.addEventListener('click', () => byId('ttImgFile').click());
  imgDrop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); byId('ttImgFile').click(); } });
  for (const type of ['dragenter', 'dragover']) imgDrop.addEventListener(type, (e) => { e.preventDefault(); imgDrop.classList.add('over'); });
  for (const type of ['dragleave', 'drop']) imgDrop.addEventListener(type, (e) => { e.preventDefault(); imgDrop.classList.remove('over'); });
  imgDrop.addEventListener('drop', (e) => loadScheduleImage(e.dataTransfer?.files?.[0]));
  byId('ttImgFile').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    loadScheduleImage(file);
  });
  document.addEventListener('paste', (e) => {
    if (!importOverlay.classList.contains('open') || byId('ttImpImgPanel').hidden) return;
    const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
    if (item) { e.preventDefault(); loadScheduleImage(item.getAsFile()); }
  });

  function normalizeImportRow(r) {
    const n = sched.periods.length;
    const day = Math.max(1, Math.min(7, Math.round(Number(r.day)) || 1));
    const start = Math.max(1, Math.min(n, Math.round(Number(r.start)) || 1));
    const end = Math.max(start, Math.min(n, Math.round(Number(r.end)) || start));
    const weeks = Array.isArray(r.weeks)
      ? [...new Set(r.weeks.map(Number).filter(w => Number.isInteger(w) && w >= 1 && w <= 20))].sort((a, b) => a - b)
      : null;
    return {
      name: String(r.name || '').trim().slice(0, 40),
      teacher: String(r.teacher || '').trim().slice(0, 20),
      location: String(r.location || '').trim().slice(0, 20),
      day, start, end,
      weekMode: ['odd', 'even'].includes(r.weekMode) ? r.weekMode : 'all',
      startWeek: Math.max(1, Math.min(20, Math.round(Number(r.startWeek)) || 1)),
      endWeek: Math.max(1, Math.min(20, Math.round(Number(r.endWeek)) || 16)),
      weeks: weeks && weeks.length ? weeks : null,
    };
  }

  byId('ttImgParse').addEventListener('click', async () => {
    if (!imgDataUrl) { setImgStatus('请先选择、拖入或 Ctrl+V 粘贴课表截图。', true); return; }
    const llm = store.analyzeLlmConfig('vision');
    if (!llm || !llm.apiKey) {
      setImgStatus('未配置识图模型：请在右上角「模型与工具设置 → 按任务分流 → 识图模型」填写支持视觉的多模态模型；也可切到「粘贴教务文本」导入。', true);
      byId('ttImgToText').hidden = false;
      return;
    }
    const btn = byId('ttImgParse');
    btn.disabled = true;
    setImgStatus('AI 正在识别课表截图…');
    try {
      const res = await fetch('/api/schedule/parse-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ llm, imageDataUrl: imgDataUrl }),
      });
      const data = await readResponseJson(res, '课表识别服务未返回有效 JSON 结果。');
      if (!res.ok || data?.error) throw responseError(res, data, '课表识别请求失败。');
      const rows = (Array.isArray(data.courses) ? data.courses : []).map(normalizeImportRow).filter(r => r.name);
      if (!rows.length) throw new Error('未识别到课程，请换更清晰的截图，或改用文本导入。');
      setImgStatus(`识别到 ${rows.length} 个课程时间段，请在下方预览校对后入库。`);
      showPreview(rows);
    } catch (err) {
      setImgStatus(err.message || '识别失败，请重试。', true);
      byId('ttImgToText').hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  // ---- 教务文本本地解析 ----
  function parseScheduleText(text) {
    const rows = [];
    let skipped = 0;
    const dayMap = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      let parts = line.split(/\s*[|｜]\s*|\t+/).map(s => s.trim()).filter(Boolean);
      if (parts.length < 2) parts = line.split(/\s+/).filter(Boolean);
      let day = 0, start = 0, end = 0, sw = 1, ew = 16, mode = 'all';
      const rest = [];
      for (const part of parts) {
        const dm = part.match(/(?:周|星期)([一二三四五六日天])/);
        const pm = part.match(/第?\s*(\d{1,2})\s*[-–~至到]\s*(\d{1,2})\s*节/);
        const sp = part.match(/第?\s*(\d{1,2})\s*节/);
        const wm = part.match(/(\d{1,2})\s*[-–~至到]\s*(\d{1,2})\s*周/);
        const mm = part.match(/^(单周|双周|每周|全周)$/);
        let matched = false;
        if (dm) { day = dayMap[dm[1]]; matched = true; }
        if (pm) { start = +pm[1]; end = +pm[2]; matched = true; }
        else if (sp && dm) { start = +sp[1]; end = +sp[1]; matched = true; }
        if (wm) { sw = +wm[1]; ew = +wm[2]; matched = true; }
        if (mm) { mode = mm[1] === '单周' ? 'odd' : mm[1] === '双周' ? 'even' : 'all'; matched = true; }
        if (!matched) rest.push(part);
      }
      const name = rest.shift() || '';
      if (!day || !start || !name) { skipped++; continue; }
      end = Math.max(start, end || start);
      let location = '', teacher = '';
      const li = rest.findIndex(t => /[教楼室馆区]|\d+\s*[-－]\s*\d+/.test(t));
      if (li >= 0) location = rest.splice(li, 1)[0];
      const ti = rest.findIndex(t => /老师|教授|教师|博士/.test(t));
      if (ti >= 0) teacher = rest.splice(ti, 1)[0];
      else if (rest.length) teacher = rest[rest.length - 1];
      rows.push(normalizeImportRow({ name, day, start, end, location, teacher, weekMode: mode, startWeek: sw, endWeek: ew }));
    }
    return { rows, skipped };
  }
  byId('ttTextParse').addEventListener('click', () => {
    const status = byId('ttTextStatus');
    const { rows, skipped } = parseScheduleText(byId('ttTextImport').value);
    if (!rows.length) {
      status.textContent = '未解析到课程行。示例：高等数学 | 周一 1-2节 | 1-16周 | 单周 | 教1-201 | 张教授';
      status.classList.add('err');
      return;
    }
    status.classList.remove('err');
    status.textContent = `本地解析到 ${rows.length} 个课程时间段${skipped ? `（${skipped} 行无法识别已跳过）` : ''}，请校对后入库。`;
    showPreview(rows);
  });

  // ---- 人机协同预览校对表 ----
  function rowWeeks(r) {
    if (r.weeks && r.weeks.length) return r.weeks;
    const out = [];
    for (let w = r.startWeek; w <= r.endWeek; w++) {
      if (r.weekMode === 'odd' && w % 2 !== 1) continue;
      if (r.weekMode === 'even' && w % 2 !== 0) continue;
      out.push(w);
    }
    return out;
  }
  function conflictFor(r, i) {
    const ws = new Set(rowWeeks(r));
    const hit = (day, start, end, weeks) => day === r.day && start <= r.end && end >= r.start && weeks.some(w => ws.has(w));
    for (const c of sched.courses) {
      if (hit(c.day, c.start, c.end, store.courseWeeks(c))) return c.name;
    }
    for (const [j, o] of previewRows.entries()) {
      if (j !== i && o.include && hit(o.day, o.start, o.end, rowWeeks(o))) return o.name;
    }
    return '';
  }
  function showPreview(rows) {
    previewRows = rows.map(r => ({ include: true, ...r }));
    byId('ttImpPreviewWrap').hidden = false;
    byId('ttImpConfirm').hidden = false;
    renderPreview();
  }
  function renderPreview() {
    const table = byId('ttImpTable');
    table.replaceChildren();
    const thead = el('thead');
    const hr = el('tr');
    ['导入', '课程名称', '星期', '节次', '周次', '教室', '教师', '警示'].forEach(h => hr.append(el('th', h)));
    thead.append(hr);
    table.append(thead);
    const tbody = el('tbody');
    const n = sched.periods.length;
    const periodOpts = range(1, n).map(p => [p, '第' + p + '节']);
    previewRows.forEach((r, i) => {
      const tr = el('tr', undefined, 'tt-imp-row');
      const td = (...nodes) => { const c = el('td'); c.append(...nodes); tr.append(c); return c; };
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = r.include;
      cb.setAttribute('aria-label', '导入 ' + r.name);
      cb.addEventListener('change', () => { r.include = cb.checked; updateWarnings(); });
      td(cb);
      const nameInput = el('input', undefined, 'tt-imp-name');
      nameInput.value = r.name;
      nameInput.maxLength = 40;
      nameInput.setAttribute('aria-label', '课程名称');
      nameInput.addEventListener('input', () => { r.name = nameInput.value; });
      td(nameInput);
      const daySel = el('select');
      fillSelect(daySel, DAYS.map((d, di) => [di + 1, d]), r.day);
      daySel.setAttribute('aria-label', '星期');
      daySel.addEventListener('change', () => { r.day = +daySel.value; updateWarnings(); });
      td(daySel);
      const periodWrap = el('div', undefined, 'tt-imp-periods');
      const startSel = el('select');
      fillSelect(startSel, periodOpts, r.start);
      startSel.setAttribute('aria-label', '开始节次');
      startSel.addEventListener('change', () => { r.start = +startSel.value; updateWarnings(); });
      const endSel = el('select');
      fillSelect(endSel, periodOpts, r.end);
      endSel.setAttribute('aria-label', '结束节次');
      endSel.addEventListener('change', () => { r.end = +endSel.value; updateWarnings(); });
      periodWrap.append(startSel, el('span', '–'), endSel);
      td(periodWrap);
      const weekSel = el('select');
      const weekOpts = [['all', '每周'], ['odd', '单周'], ['even', '双周']];
      if (r.weeks && r.weeks.length) weekOpts.push(['custom', '自定义']);
      fillSelect(weekSel, weekOpts, r.weeks && r.weeks.length ? 'custom' : r.weekMode);
      weekSel.setAttribute('aria-label', '周次规则');
      weekSel.addEventListener('change', () => {
        if (weekSel.value === 'custom') return;
        r.weeks = null;
        r.weekMode = weekSel.value;
        r.startWeek = 1;
        r.endWeek = 16;
        renderPreview();
      });
      td(weekSel);
      const locInput = el('input');
      locInput.value = r.location;
      locInput.maxLength = 20;
      locInput.setAttribute('aria-label', '教室');
      locInput.addEventListener('input', () => { r.location = locInput.value; });
      td(locInput);
      const teacherInput = el('input');
      teacherInput.value = r.teacher;
      teacherInput.maxLength = 20;
      teacherInput.setAttribute('aria-label', '教师');
      teacherInput.addEventListener('input', () => { r.teacher = teacherInput.value; });
      td(teacherInput);
      const warn = el('td', '', 'tt-imp-warn');
      tr.append(warn);
      r._warn = warn;
      r._tr = tr;
      tbody.append(tr);
    });
    table.append(tbody);
    updateWarnings();
  }
  function updateWarnings() {
    previewRows.forEach((r, i) => {
      if (!r._warn) return;
      const clash = conflictFor(r, i);
      r._warn.textContent = clash ? `⚠ 与「${clash}」冲突` : '';
      r._tr.classList.toggle('clash', Boolean(clash));
    });
  }
  byId('ttImpConfirm').addEventListener('click', () => {
    const picked = previewRows.filter(r => r.include && r.name.trim());
    if (!picked.length) { alert('请至少勾选一门课程再导入。'); return; }
    const groups = new Map();
    picked.forEach((r, i) => {
      const key = r.name.trim();
      if (!groups.has(key)) {
        const existing = sched.courses.find(c => c.name === key);
        groups.set(key, {
          gid: 'g' + Date.now() + '-' + groups.size + Math.random().toString(36).slice(2, 5),
          color: existing?.color || PALETTE[(sched.courses.length + groups.size) % PALETTE.length],
        });
      }
      const g = groups.get(key);
      sched.courses.push({
        id: 'imp-' + Date.now() + '-' + i,
        groupId: g.gid,
        name: key.slice(0, 40),
        teacher: r.teacher, location: r.location,
        day: r.day, start: r.start, end: r.end,
        color: g.color,
        weekMode: r.weekMode, startWeek: r.startWeek, endWeek: r.endWeek,
        weeks: r.weeks && r.weeks.length ? r.weeks : undefined,
      });
    });
    saveSched();
    renderSchedule();
    hub.closeModals();
    setIcsStatus(`已批量导入 ${picked.length} 个课程时间段（${groups.size} 门课程）。`);
  });

  // ---- 课程学习联动 ----
  byId('fSpaceBtn').addEventListener('click', () => {
    if (!editingCourse) return;
    const id = editingCourse.id;
    hub.closeModals();
    hub.openCourseSpace?.(id);
  });
  byId('fLinkQuiz').addEventListener('click', () => {
    if (!editingCourse) return;
    hub.closeModals();
    drillCourseInQuiz(editingCourse.name);
  });
  byId('fLinkTutor').addEventListener('click', () => {
    if (!editingCourse) return;
    const name = editingCourse.name;
    hub.closeModals();
    askTutor({
      sourceModule: 'schedule',
      title: `课程学习：${name}`,
      topic: name,
      courseName: name,
      question: `我想把「${name}」这门课学扎实。请先诊断我的基础，再一步步引导我。`,
    });
  });
  byId('fLinkCards').addEventListener('click', () => {
    if (!editingCourse) return;
    hub.closeModals();
    openReviewCardsDialog({ course: editingCourse.name });
  });

  // ---- 作息设置 ----
  const periodRows = byId('periodRows'), fPeriodCount = byId('fPeriodCount');
  function renderPeriodRows(n, existing) {
    periodRows.replaceChildren();
    for (let i = 0; i < n; i++) {
      const p = existing[i] || { start: '08:00', end: '08:45' };
      const row = el('div', undefined, 'period-row');
      const s = document.createElement('input'); s.type = 'time'; s.value = p.start; s.setAttribute('aria-label', '第' + (i + 1) + '节开始时间');
      const e = document.createElement('input'); e.type = 'time'; e.value = p.end; e.setAttribute('aria-label', '第' + (i + 1) + '节结束时间');
      row.append(el('span', '第' + (i + 1) + '节'), s, e);
      periodRows.appendChild(row);
    }
  }
  byId('ttSettingsBtn').addEventListener('click', () => {
    fPeriodCount.value = sched.periods.length;
    renderPeriodRows(sched.periods.length, sched.periods);
    settingsOverlay.classList.add('open');
  });
  fPeriodCount.addEventListener('change', () => {
    const n = Math.max(4, Math.min(16, +fPeriodCount.value || 12));
    fPeriodCount.value = n;
    const currentPeriods = [...periodRows.querySelectorAll('.period-row')].map(r => ({ start: r.children[1].value, end: r.children[2].value }));
    renderPeriodRows(n, currentPeriods);
  });
  byId('sCancel').addEventListener('click', hub.closeModals);
  byId('sReset').addEventListener('click', () => {
    const maxUsed = sched.courses.reduce((m, c) => Math.max(m, c.end), 0);
    if (maxUsed > store.DEFAULT_PERIODS.length) {
      alert('第' + maxUsed + '节仍有课程，无法恢复默认的 ' + store.DEFAULT_PERIODS.length + ' 节作息。请先调整相关课程。');
      return;
    }
    sched.periods = store.DEFAULT_PERIODS.map(p => ({ ...p }));
    saveSched();
    fPeriodCount.value = sched.periods.length;
    renderPeriodRows(sched.periods.length, sched.periods);
    renderSchedule();
  });
  byId('sSave').addEventListener('click', () => {
    const rows = [...periodRows.querySelectorAll('.period-row')];
    const periods = rows.map(r => ({ start: r.children[1].value || '08:00', end: r.children[2].value || '08:45' }));
    const maxUsed = sched.courses.reduce((m, c) => Math.max(m, c.end), 0);
    if (periods.length < maxUsed) {
      alert('第' + maxUsed + '节仍有课程，不能减少到 ' + periods.length + ' 节。请先调整相关课程。');
      return;
    }
    sched.periods = periods;
    saveSched(); renderSchedule(); hub.closeModals();
  });

  // ---- 右键菜单 ----
  function onContextMenu(e) {
    if (drag) return true;
    const x = e.clientX, y = e.clientY;
    const courseEl = e.target.closest('.tt-course');
    if (courseEl) {
      const c = sched.courses.find(k => String(k.id) === courseEl.dataset.id);
      if (c) {
        hub.openCtx(x, y, c.name, [
          { icon: hub.ICONS.grid, label: '进入课程空间', run: () => hub.openCourseSpace?.(c.id) },
          { icon: hub.ICONS.edit, label: '编辑课程', run: () => openCourseModal(c) },
          {
            icon: hub.ICONS.trash, label: '删除课程', danger: true, run: () => {
              const group = c.groupId ? sched.courses.filter(k => k.groupId === c.groupId) : [c];
              if (group.length > 1 && !confirm(`删除「${c.name}」的全部 ${group.length} 个上课时间段？`)) return;
              const ids = new Set(group.map(k => k.id));
              sched.courses = sched.courses.filter(k => !ids.has(k.id));
              saveSched(); renderSchedule();
            },
          },
        ]);
        return true;
      }
    }
    const cellEl = e.target.closest('.tt-cell');
    if (cellEl) {
      const day = +cellEl.dataset.day, period = +cellEl.dataset.period;
      hub.openCtx(x, y, DAYS[day - 1] + ' · 第' + period + '节', [
        { icon: hub.ICONS.plus, label: '在此添加课程', run: () => openCourseModal(null, day, period, period) },
      ]);
      return true;
    }
    const timeEl = e.target.closest('.tt-time');
    if (timeEl) {
      const i = +timeEl.dataset.index;
      hub.openCtx(x, y, '第' + (i + 1) + '节 · ' + sched.periods[i].start + '-' + sched.periods[i].end, [
        { icon: hub.ICONS.clock, label: '编辑节次时间', run: () => openPeriodEditor(i, timeEl) },
      ]);
      return true;
    }
    return false;
  }

  renderSchedule();
  return {
    onShow: renderSchedule,
    onLeave() { closePeriodEditor(); if (cancelActiveDrag) cancelActiveDrag(); },
    onContextMenu,
  };
}