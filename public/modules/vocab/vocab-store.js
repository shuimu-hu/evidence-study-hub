/**
 * vocab-store.js — 英语词卡（四六级 + 考研）模块数据层（可插拔 ES Module）
 * 词库数据来源: KyleBing/english-vocabulary (BSD-3-Clause)，见 assets/THIRD_PARTY_LICENSES.md
 */

import * as packDb from '../../src/pack-db.js';

const LS_KEY = 'vocabModule.v1';
const DAY_MS = 86400000;

const bookCache = new Map();   // id -> entries[]
const bookMaps = new Map();    // id -> Map(word -> entry)
const bookLoading = new Map(); // id -> Promise
const listeners = new Set();

let lexiconReady = null;

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function defaultState() {
  return {
    dailyGoal: 20,
    streak: { count: 0, lastDate: '' },
    daily: { date: todayStr(), learned: 0 },
    srs: {},          // word -> { interval, ease, reps, nextReviewAt, status, wrongCount }
    notebook: [],     // 生词本条目
    customBooks: {},  // name -> entries[]
    writing: [],      // 作文背诵/练习记录
    heat: {},         // 'YYYY-MM-DD' -> 当日首学词数（28 天热力图）
    ui: { order: 'seq', seed: 1, unitMode: false, unitByBook: {} },
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const merged = { ...defaultState(), ...parsed };
    merged.ui = { ...defaultState().ui, ...(parsed.ui || {}) };
    return merged;
  } catch {
    return defaultState();
  }
}

let state = loadState();

function persist() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(state));
  } catch { /* 存储满时静默降级为内存态 */ }
  for (const fn of listeners) {
    try { fn(state); } catch { /* 忽略订阅方异常 */ }
  }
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
  state = loadState();
  return state;
}

/* ---------------- 词库加载 ---------------- */

function normalizeEntry(raw) {
  if (!raw || typeof raw.word !== 'string' || !raw.word.trim()) return null;
  const word = raw.word.trim();
  const trans = Array.isArray(raw.trans)
    ? raw.trans
        .filter((t) => t && typeof t.meaning === 'string' && t.meaning.trim())
        .map((t) => ({ pos: String(t.pos || '').trim(), meaning: t.meaning.trim() }))
    : typeof raw.meaning === 'string' && raw.meaning.trim()
      ? [{ pos: String(raw.pos || '').trim(), meaning: raw.meaning.trim() }]
      : [];
  const phrases = Array.isArray(raw.phrases)
    ? raw.phrases
        .filter((p) => p && typeof p.en === 'string' && p.en.trim())
        .map((p) => ({ en: p.en.trim(), zh: String(p.zh || '').trim() }))
    : [];
  const entry = { word, trans, phrases };
  if (raw.note) entry.note = String(raw.note);
  if (raw.addedAt) entry.addedAt = raw.addedAt;
  if (raw.source) entry.source = raw.source;
  if (typeof raw.contextSentence === 'string' && raw.contextSentence.trim()) entry.contextSentence = raw.contextSentence.trim().slice(0, 240);
  if (typeof raw.contextSource === 'string' && raw.contextSource.trim()) entry.contextSource = raw.contextSource.trim().slice(0, 120);
  if (typeof raw.sourceUid === 'string' && raw.sourceUid.trim()) entry.sourceUid = raw.sourceUid.trim().slice(0, 120);
  return entry;
}

function buildMap(entries) {
  const map = new Map();
  for (const e of entries) {
    const key = e.word.toLowerCase();
    if (!map.has(key)) map.set(key, e);
  }
  return map;
}

export async function loadBook(id) {
  if (id === 'notebook') return state.notebook;
  if (id.startsWith('custom:')) return state.customBooks[id.slice(7)] || [];
  if (bookCache.has(id)) return bookCache.get(id);
  if (bookLoading.has(id)) return bookLoading.get(id);
  const builtinFile = { cet4: 'cet4.json', cet6: 'cet6.json', kaoyan: 'kaoyan.json' }[id] || null;
  const remote = id.startsWith('ext:') ? await packDb.getPackMeta(id) : null;
  if (!builtinFile && !remote) throw new Error(`未知词书: ${id}`);
  const base = new URL('./assets/', import.meta.url);
  const promise = (async () => {
    // 优先命中资源包中心的 IndexedDB 离线副本（0 网络请求，断网可用）
    const cached = await packDb.getBlob('vocab:' + id);
    const cachedArr = Array.isArray(cached?.data) ? cached.data : Array.isArray(cached?.data?.words) ? cached.data.words : null;
    if (cachedArr) return cachedArr;
    const url = builtinFile ? new URL(builtinFile, base) : remote.sourceUrl;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`词库加载失败 HTTP ${res.status}`);
    const json = await res.json();
    return Array.isArray(json) ? json : Array.isArray(json?.words) ? json.words : [];
  })()
    .then((arr) => {
      const entries = arr.map(normalizeEntry).filter(Boolean);
      bookCache.set(id, entries);
      bookMaps.set(id, buildMap(entries));
      bookLoading.delete(id);
      return entries;
    })
    .catch((err) => {
      bookLoading.delete(id);
      throw err;
    });
  bookLoading.set(id, promise);
  return promise;
}

/** 资源包中心接入的自有服务器词书包（kind: vocab）：在线按需挂载进词书下拉，绝不写入 localStorage */
export async function listRemoteBooks() {
  const packs = await packDb.listCachedPacks();
  return packs.filter(p => p && p.remote && p.kind === 'vocab');
}

/** 确保 CET4+CET6+考研 全量词典就绪（划词查词前调用一次） */
export function ensureLexicon() {
  if (!lexiconReady) lexiconReady = Promise.all([loadBook('cet4'), loadBook('cet6'), loadBook('kaoyan')]);
  return lexiconReady;
}

export function isLexiconReady() {
  return bookMaps.has('cet4') && bookMaps.has('cet6') && bookMaps.has('kaoyan');
}

/* ---------------- 离线查词 + 词形还原 ---------------- */

function lemmaCandidates(w) {
  const out = [w];
  const push = (x) => { if (x.length >= 2 && !out.includes(x)) out.push(x); };
  if (w.endsWith('ies') && w.length > 4) push(w.slice(0, -3) + 'y');
  if (w.endsWith('es') && w.length > 3) push(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) push(w.slice(0, -1));
  if (w.endsWith('ed') && w.length > 3) {
    push(w.slice(0, -2));
    push(w.slice(0, -1));
    const stem = w.slice(0, -2);
    if (/([bdfglmnprt])\1$/.test(stem)) push(stem.slice(0, -1));
  }
  if (w.endsWith('ing') && w.length > 4) {
    const stem = w.slice(0, -3);
    push(stem);
    push(stem + 'e');
    if (/([bdfglmnprt])\1$/.test(stem)) push(stem.slice(0, -1));
  }
  if (w.endsWith('ly') && w.length > 4) push(w.slice(0, -2));
  return out;
}

/**
 * 毫秒级离线精确查词（需先 ensureLexicon()）。
 * 支持小写归一与 -s/-es/-ed/-ing/-ies 等基础词形还原。
 * 返回 { entry, lemma, books } 或 null。
 */
export function lookupWord(rawText) {
  if (typeof rawText !== 'string') return null;
  const w = rawText.trim().toLowerCase().replace(/^[^a-z]+|[^a-z'-]+$/g, '');
  if (!w || !/^[a-z][a-z'-]*$/.test(w) || w.length > 30) return null;
  for (const cand of lemmaCandidates(w)) {
    const books = [];
    let entry = null;
    for (const [id, map] of bookMaps) {
      const hit = map.get(cand);
      if (hit) {
        books.push(id);
        if (!entry) entry = hit;
      }
    }
    if (entry) return { entry, lemma: cand !== w ? cand : null, books };
  }
  return null;
}

/** 命令面板：毫秒级离线词库检索（词面精确 > 前缀 > 包含 > 释义包含），需词库就绪 */
export async function searchLexicon(query, limit = 8) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  await ensureLexicon();
  const hits = new Map();
  for (const [id, entries] of bookCache) {
    for (const e of entries) {
      const w = e.word.toLowerCase();
      let score = 0;
      if (w === q) score = 100;
      else if (w.startsWith(q)) score = 80;
      else if (w.includes(q)) score = 50;
      else if (e.trans.some((t) => t.meaning.toLowerCase().includes(q))) score = 30;
      if (!score) continue;
      const prev = hits.get(w);
      if (prev) { prev.books.push(id); prev.score = Math.max(prev.score, score); }
      else hits.set(w, { word: e.word, trans: e.trans, books: [id], score });
    }
  }
  return [...hits.values()]
    .sort((a, b) => b.score - a.score || a.word.length - b.word.length)
    .slice(0, limit);
}

/* ---------------- 生词本 ---------------- */

export function addExternalWord(entry) {
  const norm = normalizeEntry({
    word: entry?.word,
    trans: entry?.trans,
    meaning: entry?.meaning,
    phrases: entry?.phrases,
    note: entry?.note,
    contextSentence: entry?.contextSentence,
    contextSource: entry?.contextSource,
    sourceUid: entry?.sourceUid,
  });
  if (!norm) return null;
  const key = norm.word.toLowerCase();
  const existing = state.notebook.find((e) => e.word.toLowerCase() === key);
  if (existing) {
    if (!existing.sourceUid && norm.sourceUid) {
      existing.sourceUid = norm.sourceUid;
      persist();
      return existing;
    }
    return existing;
  }
  norm.addedAt = Date.now();
  norm.source = entry?.source || 'manual';
  state.notebook.unshift(norm);
  persist();
  return norm;
}

export function removeNotebookWord(word) {
  const key = String(word).toLowerCase();
  state.notebook = state.notebook.filter((e) => e.word.toLowerCase() !== key);
  persist();
}

export function isInNotebook(word) {
  const key = String(word).toLowerCase();
  return state.notebook.some((e) => e.word.toLowerCase() === key);
}

/* ---------------- 打卡与每日进度 ---------------- */

export function touchStreak() {
  const today = todayStr();
  if (state.streak.lastDate === today) return;
  const yesterday = new Date(Date.now() - DAY_MS);
  const yStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
  state.streak.count = state.streak.lastDate === yStr ? state.streak.count + 1 : 1;
  state.streak.lastDate = today;
  persist();
}

function rolloverDaily() {
  const today = todayStr();
  if (state.daily.date !== today) state.daily = { date: today, learned: 0 };
}

export function setDailyGoal(n) {
  const goal = Math.max(1, Math.min(200, Math.round(Number(n) || 20)));
  state.dailyGoal = goal;
  persist();
  return goal;
}

export function todayProgress() {
  rolloverDaily();
  return { learned: state.daily.learned, goal: state.dailyGoal };
}

function countLearned(word) {
  rolloverDaily();
  const prior = state.srs[word.toLowerCase()];
  if (!prior || prior.reps === 0) {
    state.daily.learned += 1;
    const today = todayStr();
    state.heat[today] = (state.heat[today] || 0) + 1;
    touchStreak();
  }
}

/* ---------------- 学习界面偏好（乱序 / Unit） ---------------- */

export function getUi() {
  return state.ui;
}

export function setUi(patch) {
  state.ui = { ...state.ui, ...patch };
  persist();
  return state.ui;
}

/** 近 28 天（含今天）每日首学词数，旧→新 */
export function heatSeries(days = 28) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * DAY_MS);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    out.push({ date: key, count: state.heat[key] || 0 });
  }
  return out;
}

/* ---------------- SM-2 间隔重复 ---------------- */

export function getSrs(word) {
  return state.srs[String(word).toLowerCase()] || null;
}

/**
 * SM-2 评定。quality: 1=不认识 3=模糊 5=认识
 * 返回更新后的状态对象。
 */
export function gradeCard(word, quality) {
  const key = String(word).toLowerCase();
  const q = quality;
  countLearned(key);
  const prev = state.srs[key] || { interval: 0, ease: 2.5, reps: 0, nextReviewAt: 0, status: 'new', wrongCount: 0 };
  let { interval, ease, reps, wrongCount } = prev;
  if (q < 3) {
    reps = 0;
    interval = 1;
    wrongCount += 1;
  } else {
    reps += 1;
    if (reps === 1) interval = 1;
    else if (reps === 2) interval = 6;
    else interval = Math.max(1, Math.round(interval * ease));
    ease = Math.max(1.3, ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
    if (q === 3) interval = Math.max(1, Math.round(interval * 0.6));
  }
  let status = 'learning';
  if (reps >= 2) status = 'review';
  if (reps >= 4 && interval >= 21 && q >= 3) status = 'mastered';
  const next = {
    interval,
    ease: Math.round(ease * 100) / 100,
    reps,
    nextReviewAt: Date.now() + interval * DAY_MS,
    status,
    wrongCount,
    lastQ: q,
    lastAt: Date.now(),
  };
  state.srs[key] = next;
  persist();
  return next;
}

/** 测验/拼写答错：标薄弱并加入复习队列 */
export function markQuizWrong(word) {
  const key = String(word).toLowerCase();
  const prev = state.srs[key] || { interval: 0, ease: 2.5, reps: 0, nextReviewAt: 0, status: 'new', wrongCount: 0 };
  state.srs[key] = {
    ...prev,
    reps: 0,
    interval: 1,
    ease: Math.max(1.3, prev.ease - 0.2),
    nextReviewAt: Date.now(),
    status: 'learning',
    wrongCount: prev.wrongCount + 1,
    lastAt: Date.now(),
  };
  persist();
}

export function getDueWords(entries) {
  const now = Date.now();
  return entries.filter((e) => {
    const s = state.srs[e.word.toLowerCase()];
    return s && s.reps >= 0 && s.status !== 'new' && s.nextReviewAt <= now && s.status !== 'mastered';
  });
}

export function getStats(entries) {
  let due = 0, mastered = 0, learning = 0, weak = 0;
  for (const e of entries) {
    const s = state.srs[e.word.toLowerCase()];
    if (!s) continue;
    if (s.status === 'mastered') mastered += 1;
    else if (s.nextReviewAt <= Date.now()) due += 1;
    else learning += 1;
    if (s.wrongCount > 0 && s.status !== 'mastered') weak += 1;
  }
  return { total: entries.length, due, mastered, learning, weak };
}

export function wordStatus(word) {
  const s = state.srs[String(word).toLowerCase()];
  if (!s) return 'new';
  return s.status;
}

/* ---------------- 自定义词书导入 / 导出 ---------------- */

/**
 * 解析导入文本。kind: 'json' | 'csv' | 'txt'
 * 返回 entries[]（可能为空数组）。
 */
export function parseImportText(text, kind) {
  const out = [];
  if (kind === 'json') {
    const data = JSON.parse(text);
    const arr = Array.isArray(data) ? data : Array.isArray(data?.words) ? data.words : null;
    if (!arr) throw new Error('JSON 需为词条数组或 {words:[...]}');
    for (const item of arr) {
      const e = typeof item === 'string' ? normalizeEntry({ word: item }) : normalizeEntry(item);
      if (e) out.push(e);
    }
    return out;
  }
  const lines = String(text).split(/\r?\n/);
  for (let line of lines) {
    line = line.trim();
    if (!line) continue;
    if (kind === 'csv') {
      if (/^word\s*,/i.test(line)) continue;
      const cols = line.split(',');
      const word = cols[0].trim().replace(/^"|"$/g, '');
      const meaning = cols.slice(1).join(',').trim().replace(/^"|"$/g, '');
      const e = normalizeEntry({ word, meaning });
      if (e) out.push(e);
    } else {
      const parts = line.split(/\t| {2,}|(?<=^[A-Za-z'-]+) +/);
      const word = parts[0].trim();
      if (!/^[A-Za-z][A-Za-z' -]*$/.test(word)) continue;
      const meaning = parts.slice(1).join(' ').trim();
      const e = normalizeEntry({ word, meaning });
      if (e) out.push(e);
    }
  }
  return out;
}

export function saveCustomBook(name, entries) {
  const clean = String(name || '').trim().slice(0, 40);
  if (!clean) throw new Error('词书名称不能为空');
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('词书为空');
  state.customBooks[clean] = entries;
  persist();
  return clean;
}

export function deleteCustomBook(name) {
  delete state.customBooks[name];
  persist();
}

export function listCustomBooks() {
  return Object.keys(state.customBooks);
}

export function exportProgress() {
  return {
    exportedAt: new Date().toISOString(),
    module: 'vocab-module',
    version: 1,
    dailyGoal: state.dailyGoal,
    streak: state.streak,
    srs: state.srs,
    notebook: state.notebook,
    customBooks: state.customBooks,
    writing: state.writing,
    heat: state.heat,
  };
}

export function importProgress(data) {
  if (!data || typeof data !== 'object') throw new Error('无效的进度文件');
  if (data.srs && typeof data.srs === 'object') state.srs = { ...state.srs, ...data.srs };
  if (Array.isArray(data.notebook)) {
    for (const e of data.notebook) addExternalWord(e);
  }
  if (data.customBooks && typeof data.customBooks === 'object') {
    for (const [name, entries] of Object.entries(data.customBooks)) {
      if (Array.isArray(entries) && entries.length) state.customBooks[name] = entries.map(normalizeEntry).filter(Boolean);
    }
  }
  if (Number.isFinite(data.dailyGoal)) state.dailyGoal = Math.max(1, Math.min(200, data.dailyGoal));
  if (data.heat && typeof data.heat === 'object') {
    for (const [date, n] of Object.entries(data.heat)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(n)) state.heat[date] = Math.max(state.heat[date] || 0, n);
    }
  }
  persist();
}

/* ---------------- 作文背诵 / 练习记录 ---------------- */

export function saveWritingRecord(rec) {
  state.writing.unshift({ ...rec, at: Date.now() });
  if (state.writing.length > 200) state.writing.length = 200;
  touchStreak();
  persist();
}

export function getWritingRecords() {
  return state.writing;
}