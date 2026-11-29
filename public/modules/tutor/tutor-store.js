/**
 * tutor-store.js — 引导学习会话状态管理 + localStorage 持久化
 */

const STORAGE_KEY = 'tutor-module-state';

const DEFAULT_STATE = {
  sessions: [],
  activeSessionId: null,
  mode: 'free',
  teachingStyle: 'balanced',
  guardNoSpoiler: false,
  theme: 'dark',
};

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULT_STATE, ...JSON.parse(raw) };
  } catch (e) { /* ignore */ }
  return { ...DEFAULT_STATE };
}

let lastSaveError = null;

function save(state) {
  try {
    const serialized = JSON.stringify(state);
    localStorage.setItem(STORAGE_KEY, serialized);
    if (localStorage.getItem(STORAGE_KEY) !== serialized) {
      throw new Error('本地存储写入校验失败');
    }
    lastSaveError = null;
    return true;
  } catch (error) {
    lastSaveError = error;
    return false;
  }
}

export function getLastSaveError() {
  return lastSaveError;
}

let state = load();
const listeners = new Set();

function notify() {
  save(state);
  listeners.forEach(fn => fn(state));
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getState() {
  return state;
}

/** 全站档案导入后重新读取 localStorage */
export function reloadState() {
  state = load();
  return state;
}

export function setTheme(theme) {
  state.theme = theme;
  notify();
}

export function setMode(mode) {
  state.mode = mode;
  notify();
}

export function setTeachingStyle(style) {
  state.teachingStyle = style;
  notify();
}

export function setGuardNoSpoiler(val) {
  state.guardNoSpoiler = val;
  notify();
}

export function createSession({ scriptId, title, topic, material, question, hiddenAnswer, courseName, sourceModule, context, feynman, draftImage, courseNote }) {
  // 内置演示案例去重：同一 scriptId 且进度未完成的会话直接复用，不再堆满重复 0% 历史
  if (scriptId) {
    const existing = state.sessions.find(s => s.scriptId === scriptId
      && !(s.goals.length && s.completedGoalIds.length >= s.goals.length));
    if (existing) {
      state.activeSessionId = existing.id;
      existing.updatedAt = Date.now();
      notify();
      return existing;
    }
  }
  const session = {
    id: 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
    scriptId: scriptId || null,
    title: title || topic || '自由课题',
    topic: topic || '',
    material: material || '',
    question: question || '',
    hiddenAnswer: hiddenAnswer || '',
    courseName: courseName || '',
    sourceModule: sourceModule || null,
    context: context || '',
    courseNote: courseNote && typeof courseNote === 'object' ? courseNote : null,
    feynman: !!feynman,
    draftImage: draftImage || '',
    feynmanScore: null,
    goals: [],
    completedGoalIds: [],
    messages: [],
    currentStageIndex: 0,
    hintLevel: 0,
    stuckCount: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  state.sessions.unshift(session);
  state.activeSessionId = session.id;
  notify();
  return session;
}

export function getActiveSession() {
  return state.sessions.find(s => s.id === state.activeSessionId) || null;
}

export function setActiveSession(id) {
  state.activeSessionId = id;
  notify();
}

export function deleteSession(id) {
  state.sessions = state.sessions.filter(s => s.id !== id);
  if (state.activeSessionId === id) {
    state.activeSessionId = state.sessions[0]?.id || null;
  }
  notify();
}

export function updateSession(id, patch) {
  const sess = state.sessions.find(s => s.id === id);
  if (!sess) return;
  Object.assign(sess, patch, { updatedAt: Date.now() });
  notify();
}

export function addMessage(sessionId, msg) {
  const sess = state.sessions.find(s => s.id === sessionId);
  if (!sess) return;
  sess.messages.push({ ...msg, ts: Date.now() });
  sess.updatedAt = Date.now();
  notify();
}

export function completeGoals(sessionId, goalIds) {
  const sess = state.sessions.find(s => s.id === sessionId);
  if (!sess) return;
  const set = new Set(sess.completedGoalIds);
  goalIds.forEach(id => set.add(id));
  sess.completedGoalIds = [...set];
  sess.updatedAt = Date.now();
  notify();
}

export function setGoals(sessionId, goals) {
  const sess = state.sessions.find(s => s.id === sessionId);
  if (!sess) return;
  sess.goals = goals;
  notify();
}

export function advanceStage(sessionId) {
  const sess = state.sessions.find(s => s.id === sessionId);
  if (!sess) return;
  sess.currentStageIndex++;
  sess.hintLevel = 0;
  sess.stuckCount = 0;
  sess.updatedAt = Date.now();
  notify();
}

export function incrementHint(sessionId) {
  const sess = state.sessions.find(s => s.id === sessionId);
  if (!sess) return;
  sess.hintLevel = Math.min(sess.hintLevel + 1, 2);
  notify();
}

export function incrementStuck(sessionId) {
  const sess = state.sessions.find(s => s.id === sessionId);
  if (!sess) return;
  sess.stuckCount++;
  notify();
}

export function setContext(sessionId, context) {
  const sess = state.sessions.find(s => s.id === sessionId);
  if (!sess) return;
  sess.context = context;
  notify();
}

export function getSessionList() {
  return state.sessions.map(s => ({
    id: s.id,
    title: s.title,
    courseName: s.courseName,
    scriptId: s.scriptId,
    progress: s.goals.length ? s.completedGoalIds.length / s.goals.length : 0,
    idle: s.goals.length > 0 && !s.completedGoalIds.length && s.messages.length <= 1,
    updatedAt: s.updatedAt,
  }));
}

/** 一键清理未开始（0% 且仅有开场白）的会话，返回清理数量 */
export function clearZeroSessions() {
  const before = state.sessions.length;
  state.sessions = state.sessions.filter(s => !(s.goals.length && !s.completedGoalIds.length && s.messages.length <= 1));
  if (!state.sessions.some(s => s.id === state.activeSessionId)) {
    state.activeSessionId = state.sessions[0]?.id || null;
  }
  notify();
  return before - state.sessions.length;
}