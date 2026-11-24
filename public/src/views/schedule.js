// 模块 4：本周课表（课程增删改、拖拽调课、单双周周次、.ics 导入导出、自定义作息）
import { byId, el } from '../dom.js';
import * as store from '../store.js';
import { buildIcs, parseIcs } from '../ics.js';
import { askTutor, openReviewCardsDialog, drillCourseInQuiz } from './modules.js';

const DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const PALETTE = ['#5b8ff9', '#61c9a8', '#d4a72c', '#e8684a', '#6dc8ec', '#9270ca', '#e58c42', '#269a99', '#dd82ad', '#7262fd'];
const RH = 64;

export function initSchedule(hub) {
  const sched = store.getSchedule();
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
    const w = sched.currentWeek || 1;
    byId('ttWeekLabel').textContent = `第 ${w} 周 · ${w % 2 === 1 ? '单周' : '双周'}`;
    byId('ttWeekPrev').disabled = w <= 1;
    byId('ttWeekNext').disabled = w >= 20;
  }
  byId('ttWeekPrev').addEventListener('click', () => { store.setCurrentWeek((sched.currentWeek || 1) - 1); renderSchedule(); });
  byId('ttWeekNext').addEventListener('click', () => { store.setCurrentWeek((sched.currentWeek || 1) + 1); renderSchedule(); });

  function renderSchedule() {
    closePeriodEditor();
    renderSummary();
    renderWeekNav();
    byId('ttEmpty').hidden = sched.courses.length > 0;
    byId('ttClearBtn').style.display = sched.courses.length ? '' : 'none';
    ttGrid.replaceChildren();
    const n = sched.periods.length;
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
        cell.title = '点击添加课程';
        cell.addEventListener('click', () => openCourseModal(null, d + 1, p));
        col.appendChild(cell);
      }
      sched.courses.filter(c => c.day === d + 1).forEach(c => {
        const card = el('div', undefined, 'tt-course' + (store.courseInWeek(c) ? '' : ' off-week'));
        card.dataset.id = c.id;
        card.style.backgroundColor = c.color;
        card.style.top = ((c.start - 1) * RH + 2) + 'px';
        card.style.height = ((c.end - c.start + 1) * RH - 5) + 'px';
        card.appendChild(el('div', c.name, 'n'));
        const sub = [c.location, c.teacher].filter(Boolean).join(' · ');
        if (sub) card.appendChild(el('div', sub, 'loc'));
        const mode = c.weekMode === 'odd' ? '单周' : c.weekMode === 'even' ? '双周' : '';
        const ranged = (c.startWeek || 1) !== 1 || (c.endWeek || 16) !== 16;
        if (mode || ranged) card.appendChild(el('div', [mode, ranged ? `${c.startWeek || 1}-${c.endWeek || 16}周` : ''].filter(Boolean).join(' · '), 'wk'));
        card.title = `${c.name}${mode ? ' · ' + mode : ''} · 第${c.startWeek || 1}–${c.endWeek || 16}周`;
        card.addEventListener('click', (e) => { e.stopPropagation(); openCourseModal(c); });
        card.addEventListener('pointerdown', (e) => startCourseDrag(e, c, card));
        col.appendChild(card);
      });
      ttGrid.appendChild(col);
    }
  }

  // ---- 课程拖拽 ----
  let drag = null, suppressClick = false, cancelActiveDrag = null;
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
        const clash = sched.courses.find(c => c.id !== course.id && c.day === t.day && c.start <= end && c.end >= t.start);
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
    box.innerHTML = '<div class="pe-row"><span>开始</span><input type="time" aria-label="开始时间"></div><div class="pe-row"><span>结束</span><input type="time" aria-label="结束时间"></div><div class="pe-actions"><button type="button" data-act="cancel">取消</button><button type="button" class="primary" data-act="save">保存</button></div>';
    box.addEventListener('click', (e) => e.stopPropagation());
    const [startInput, endInput] = box.querySelectorAll('input');
    startInput.value = p.start;
    endInput.value = p.end;
    const commit = () => {
      if (!startInput.value || !endInput.value) { alert('请填写开始和结束时间'); return; }
      sched.periods[i] = { start: startInput.value, end: endInput.value };
      saveSched();
      renderSchedule();
    };
    box.querySelector('[data-act="cancel"]').addEventListener('click', closePeriodEditor);
    box.querySelector('[data-act="save"]').addEventListener('click', commit);
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePeriodEditor(); }
    });
    cell.appendChild(box);
    periodEditor = box;
    startInput.focus();
  }
  document.addEventListener('click', () => { if (!hub.downInside('.tt-time-editor')) closePeriodEditor(); });

  // ---- 课程弹窗 ----
  let editingId = null, editingCourse = null, pickedColor = PALETTE[0];
  const fDay = byId('fDay'), fStart = byId('fStart'), fEnd = byId('fEnd'), fColors = byId('fColors');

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
  function openCourseModal(course, day, period) {
    editingId = course ? course.id : null;
    editingCourse = course || null;
    byId('courseModalTitle').textContent = course ? '编辑课程' : '添加课程';
    byId('fDelete').style.display = course ? '' : 'none';
    byId('fLinkage').hidden = !course;
    if (course) byId('fLinkCount').textContent = `本课复习卡 ${courseCardCount(course.name)} 张`;
    byId('fName').value = course ? course.name : '';
    byId('fTeacher').value = course ? course.teacher : '';
    byId('fLocation').value = course ? course.location : '';
    const n = sched.periods.length;
    const periodOpts = sched.periods.map((p, i) => [i + 1, '第' + (i + 1) + '节 (' + p.start + '-' + p.end + ')']);
    fillSelect(fDay, DAYS.map((d, i) => [i + 1, d]), course ? course.day : (day || todayIdx + 1));
    fillSelect(fStart, periodOpts, course ? course.start : (period || 1));
    fillSelect(fEnd, periodOpts, course ? course.end : Math.min((period || 1) + 1, n));
    byId('fWeekMode').value = course?.weekMode === 'odd' || course?.weekMode === 'even' ? course.weekMode : 'all';
    byId('fStartWeek').value = course?.startWeek || 1;
    byId('fEndWeek').value = course?.endWeek || 16;
    pickedColor = course ? course.color : PALETTE[sched.courses.length % PALETTE.length];
    renderSwatches();
    courseOverlay.classList.add('open');
    setTimeout(() => byId('fName').focus(), 120);
  }
  byId('fCancel').addEventListener('click', hub.closeModals);
  byId('fSave').addEventListener('click', () => {
    const name = byId('fName').value.trim();
    if (!name) { alert('请填写课程名称'); return; }
    const start = +fStart.value, end = +fEnd.value;
    if (end < start) { alert('结束节次不能早于开始节次'); return; }
    const day = +fDay.value;
    const clash = sched.courses.find(c => c.id !== editingId && c.day === day && c.start <= end && c.end >= start);
    if (clash && !confirm('该时段已有「' + clash.name + '」，仍要保存吗？')) return;
    const weekMode = byId('fWeekMode').value;
    const startWeek = Math.max(1, Math.min(20, Math.round(+byId('fStartWeek').value) || 1));
    const endWeek = Math.max(1, Math.min(20, Math.round(+byId('fEndWeek').value) || 16));
    if (endWeek < startWeek) { alert('结束周不能早于起始周'); return; }
    const data = { name, teacher: byId('fTeacher').value.trim(), location: byId('fLocation').value.trim(), day, start, end, color: pickedColor, weekMode, startWeek, endWeek };
    if (editingId) Object.assign(sched.courses.find(c => c.id === editingId), data);
    else sched.courses.push({ id: Date.now(), ...data });
    saveSched(); renderSchedule(); hub.closeModals();
  });
  byId('fDelete').addEventListener('click', () => {
    sched.courses = sched.courses.filter(c => c.id !== editingId);
    saveSched(); renderSchedule(); hub.closeModals();
  });
  byId('ttAddBtn').addEventListener('click', () => openCourseModal(null));
  byId('ttSampleBtn').addEventListener('click', () => { store.loadSampleSchedule(); renderSchedule(); });
  byId('ttClearBtn').addEventListener('click', () => {
    if (!sched.courses.length) return;
    if (confirm(`清空全部 ${sched.courses.length} 门课程？此操作不可撤销（作息时间会保留）。`)) {
      store.clearSchedule();
      renderSchedule();
    }
  });

  // ---- .ics 日历导入导出（RFC 5545） ----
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
  byId('ttIcsImport').addEventListener('click', () => byId('ttIcsFile').click());
  byId('ttIcsFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const events = parseIcs(await file.text());
      if (!events.length) { setIcsStatus('未在该 .ics 中解析到可用的 VEVENT 课程事件。', true); return; }
      const toMin = t => t.getHours() * 60 + t.getMinutes();
      const nearestPeriod = (date, key) => {
        const mins = toMin(date);
        let best = 0, bestDiff = Infinity;
        sched.periods.forEach((p, i) => {
          const [h, m] = p[key].split(':').map(Number);
          const diff = Math.abs(h * 60 + m - mins);
          if (diff < bestDiff) { bestDiff = diff; best = i; }
        });
        return best + 1;
      };
      let added = 0;
      for (const ev of events) {
        const day = (ev.start.getDay() + 6) % 7 + 1;
        const start = nearestPeriod(ev.start, 'start');
        const end = Math.max(start, ev.end ? nearestPeriod(ev.end, 'end') : start);
        if (sched.courses.some(c => c.name === ev.summary && c.day === day && c.start === start)) continue;
        const teacher = ev.teacher || (/教师：([^\n]+)/.exec(ev.description)?.[1] || '').trim();
        sched.courses.push({
          id: 'ics-' + Date.now() + '-' + added,
          name: ev.summary.slice(0, 40),
          teacher: teacher.slice(0, 20),
          location: ev.location.slice(0, 20),
          day, start, end,
          color: /^#[0-9a-fA-F]{6}$/.test(ev.color) ? ev.color : PALETTE[sched.courses.length % PALETTE.length],
          weekMode: ev.weekMode, startWeek: ev.startWeek, endWeek: Math.max(ev.startWeek, ev.endWeek),
        });
        added += 1;
      }
      if (added) { saveSched(); renderSchedule(); }
      setIcsStatus(added ? `已导入 ${added} 门课程（解析 ${events.length} 个事件）` : '事件均已存在，未重复导入。');
    } catch (err) {
      setIcsStatus('导入失败：' + (err.message || '文件无法解析'), true);
    }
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
          { icon: hub.ICONS.trash, label: '删除课程', danger: true, run: () => { sched.courses = sched.courses.filter(k => k.id !== c.id); saveSched(); renderSchedule(); } },
        ]);
        return true;
      }
    }
    const cellEl = e.target.closest('.tt-cell');
    if (cellEl) {
      const day = +cellEl.dataset.day, period = +cellEl.dataset.period;
      hub.openCtx(x, y, DAYS[day - 1] + ' · 第' + period + '节', [
        { icon: hub.ICONS.plus, label: '在此添加课程', run: () => openCourseModal(null, day, period) },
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