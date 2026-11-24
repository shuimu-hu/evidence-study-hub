// 顶栏番茄钟：专注 25 / 深度 45 / 短休 5 / 自定义，可绑定课程；完成或结算 ≥1 分钟写入真实专注记录
import { byId, el } from './dom.js';
import * as store from './store.js';

const PRESETS = [
  { min: 25, label: '专注', isBreak: false },
  { min: 45, label: '深度', isBreak: false },
  { min: 5, label: '短休', isBreak: true },
];

let total = 25 * 60000;
let remaining = total;
let running = false;
let endAt = 0;
let isBreak = false;
let modeLabel = '专注';
let courseId = null;
let courseName = '';
let tickTimer = null;

let panel = null;
let panelTime = null;
let statusEl = null;
let startBtn = null;
let courseSel = null;
let customInput = null;
const modeBtns = [];

const fmt = ms => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

function syncPill() {
  const pill = byId('focusBtn');
  byId('focusTime').textContent = fmt(remaining);
  pill.classList.toggle('running', running);
  pill.classList.toggle('paused', !running && remaining > 0 && remaining < total);
  const cs = byId('focusCourse');
  cs.hidden = !courseName || (!running && remaining === total);
  cs.textContent = courseName;
  pill.title = running ? `专注中：${modeLabel}${courseName ? ' · ' + courseName : ''}` : '番茄钟专注计时';
}

function syncPanel() {
  if (!panel) return;
  panelTime.textContent = fmt(remaining);
  startBtn.textContent = running ? '暂停' : (remaining < total && remaining > 0 ? '继续' : '开始');
  modeBtns.forEach(b => { b.disabled = running; });
  courseSel.disabled = running;
  customInput.disabled = running;
  syncPill();
}

function setStatus(msg) { if (statusEl) statusEl.textContent = msg; }

function stopTick() {
  running = false;
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
}

function setMode(min, label, breakFlag) {
  if (running) return;
  total = Math.max(1, Math.min(180, Math.round(min) || 25)) * 60000;
  remaining = total;
  isBreak = !!breakFlag;
  modeLabel = label;
  modeBtns.forEach(b => b.classList.toggle('sel', +b.dataset.min === total / 60000 && b.dataset.label === label));
  setStatus(isBreak ? '短休模式：休息不计入专注时长。' : '');
  syncPanel();
}

function start() {
  if (running) return;
  if (remaining <= 0) remaining = total;
  endAt = Date.now() + remaining;
  running = true;
  tickTimer = setInterval(tick, 500);
  setStatus(isBreak ? '短休中…' : `专注中${courseName ? ' · ' + courseName : ''}`);
  syncPanel();
}

function pause() {
  if (!running) return;
  remaining = Math.max(0, endAt - Date.now());
  stopTick();
  setStatus('已暂停，可继续或提前结算。');
  syncPanel();
}

function reset() {
  stopTick();
  remaining = total;
  setStatus('');
  syncPanel();
}

function tick() {
  remaining = endAt - Date.now();
  if (remaining <= 0) { complete(); return; }
  syncPanel();
}

function complete() {
  stopTick();
  remaining = 0;
  if (!isBreak) {
    const minutes = Math.round(total / 60000);
    store.addFocusLog({ minutes, courseId, label: modeLabel });
    setStatus(`✅ ${modeLabel}完成，已计入 ${minutes} 分钟专注。`);
  } else {
    setStatus('短休结束，精神满满，继续加油！');
  }
  remaining = total;
  const pill = byId('focusBtn');
  pill.classList.add('done');
  setTimeout(() => pill.classList.remove('done'), 3000);
  syncPanel();
}

function settle() {
  if (running) { remaining = Math.max(0, endAt - Date.now()); stopTick(); }
  const minutes = Math.floor((total - remaining) / 60000);
  if (isBreak) {
    setStatus('短休不计入专注时长。');
  } else if (minutes >= 1) {
    store.addFocusLog({ minutes, courseId, label: modeLabel });
    setStatus(`已结算 ${minutes} 分钟专注${courseName ? '（' + courseName + '）' : ''}。`);
  } else {
    setStatus('不足 1 分钟，未计入专注时长。');
  }
  remaining = total;
  syncPanel();
}

function rebuildCourseOptions() {
  const cur = courseId != null ? String(courseId) : '';
  courseSel.replaceChildren();
  const none = el('option', '不绑定课程');
  none.value = '';
  courseSel.append(none);
  for (const c of store.getCourses()) {
    const o = el('option', c.name);
    o.value = String(c.id);
    courseSel.append(o);
  }
  courseSel.value = [...courseSel.options].some(o => o.value === cur) ? cur : '';
  if (courseSel.value !== cur) { courseId = null; courseName = ''; }
}

/** 课程空间一键入口：立即开始 N 分钟专注并绑定课程 */
export function startFocus(minutes, course) {
  stopTick();
  total = Math.max(1, Math.min(180, Math.round(minutes) || 25)) * 60000;
  remaining = total;
  isBreak = false;
  modeLabel = '专注';
  courseId = course?.id ?? null;
  courseName = course?.name || '';
  if (courseSel) { rebuildCourseOptions(); courseSel.value = courseId != null ? String(courseId) : ''; }
  modeBtns.forEach(b => b.classList.toggle('sel', +b.dataset.min === total / 60000));
  start();
}

export function initFocusTimer(hub) {
  panel = el('div', undefined, 'focus-panel');
  panel.id = 'focusPanel';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', '番茄钟专注计时器');

  panel.append(el('div', '🍅 专注计时', 'fp-title'));

  const modes = el('div', undefined, 'fp-modes');
  for (const p of PRESETS) {
    const b = el('button', `${p.label} ${p.min}`, 'fp-mode' + (p.min === 25 ? ' sel' : ''));
    b.type = 'button';
    b.dataset.min = p.min;
    b.dataset.label = p.label;
    b.addEventListener('click', () => setMode(p.min, p.label, p.isBreak));
    modeBtns.push(b);
    modes.append(b);
  }
  const customWrap = el('label', undefined, 'fp-custom');
  customInput = el('input');
  customInput.type = 'number';
  customInput.min = 1;
  customInput.max = 180;
  customInput.placeholder = '分钟';
  customInput.setAttribute('aria-label', '自定义专注分钟数');
  customInput.addEventListener('change', () => {
    const n = Math.round(+customInput.value);
    if (n >= 1 && n <= 180) setMode(n, '自定义', false);
  });
  customWrap.append(customInput, el('span', '自定义'));
  modes.append(customWrap);
  panel.append(modes);

  const courseRow = el('div', undefined, 'fp-course');
  courseRow.append(el('span', '绑定课程'));
  courseSel = el('select');
  courseSel.setAttribute('aria-label', '绑定当前课程');
  courseSel.addEventListener('change', () => {
    const c = store.findCourse(courseSel.value);
    courseId = c?.id ?? null;
    courseName = c?.name || '';
    syncPill();
  });
  courseRow.append(courseSel);
  panel.append(courseRow);

  panelTime = el('div', '25:00', 'fp-time');
  panel.append(panelTime);

  const actions = el('div', undefined, 'fp-actions');
  startBtn = el('button', '开始', 'm-btn primary');
  startBtn.type = 'button';
  startBtn.addEventListener('click', () => { running ? pause() : start(); });
  const resetBtn = el('button', '重置', 'm-btn');
  resetBtn.type = 'button';
  resetBtn.addEventListener('click', reset);
  const settleBtn = el('button', '提前结算', 'm-btn');
  settleBtn.type = 'button';
  settleBtn.title = '按已专注时长结算（≥1 分钟才计入）';
  settleBtn.addEventListener('click', settle);
  actions.append(startBtn, resetBtn, settleBtn);
  panel.append(actions);

  statusEl = el('p', undefined, 'fp-status');
  statusEl.setAttribute('role', 'status');
  panel.append(statusEl);
  panel.append(el('p', '完成或结算 ≥1 分钟自动计入今日专注；短休不计入。', 'fp-hint'));
  document.body.append(panel);

  const pill = byId('focusBtn');
  pill.addEventListener('click', () => {
    if (panel.hidden) { rebuildCourseOptions(); syncPanel(); panel.hidden = false; }
    else panel.hidden = true;
  });
  document.addEventListener('click', (e) => {
    // 键盘 Enter / 合成 click 没有 mousedown，需回退到 click 目标判断
    const t = e.target;
    const inPanel = t.closest?.('#focusPanel') || t.closest?.('#focusBtn');
    if (!panel.hidden && !inPanel && !hub.downInside('#focusPanel') && !hub.downInside('#focusBtn')) panel.hidden = true;
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) panel.hidden = true; });
  syncPill();
}