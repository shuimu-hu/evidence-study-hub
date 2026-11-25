/**
 * quiz-store.js — 循证刷题模块 · 数据与状态层（独立 ES Module）
 * 统一管理：内置/自定义题库、做题记录、错题本、收藏夹、偏好与持久化（localStorage）。
 * 不依赖任何 DOM，可被主工作台直接 import 复用。
 */

export const STORAGE_KEY = 'evidenceQuiz.v1';
export const DATA_VERSION = 1;

export const KIND_LABEL = { single: '单选题', multi: '多选题', judge: '判断题', subjective: '解答题', code: '代码题' };

export const LAYOUT_LABEL = { math: '数学推导', reading: '英语阅读', code: '代码算法', objective: '客观概念' };

/** 主观作答类（含代码题）：不自动判分，走草稿 / 自评 / 揭示参考的流程 */
export const isSubjectiveKind = kind => kind === 'subjective' || kind === 'code';

export const CAUSE_TAGS = ['概念混淆', '思路卡壳', '计算失误', '审题漏条件', '词汇障碍'];
export const MASTER_TARGET = 2;

const LETTERS = 'ABCDEFGHIJKLMNOPQ';   // A–O 选词填空 15 词；信息匹配段落最多到 Q

/* ---------- 官方学科题库：轻量元信息目录（内容 JSON 按需懒加载，绝不预载） ---------- */

export const OFFICIAL_BANKS = [
  { id: 'cmc-math', name: '全国大学生数学竞赛真题库', file: 'questions.json', count: 192, sizeBytes: 286565, layout: 'math', desc: '192 道真题 · 2009–2025 · 含 LaTeX 公式与官方出处' },
  { id: 'algo-code', name: '数据结构与算法 · 代码题库', file: 'algo-code.json', count: 10, sizeBytes: 11800, layout: 'code', desc: '10 道高频算法题 · 左题右码 + 浏览器本地样例判题' },
  { id: 'kaoyan-math1', name: '考研数学（一）真题库', file: 'kaoyan-math1.json', count: 44, sizeBytes: 50627, layout: 'math', desc: '44 道真题 · 2024–2025 · 选择自动判分 + 解答草稿纸演算' },
  { id: 'kaoyan-math2', name: '考研数学（二）真题库', file: 'kaoyan-math2.json', count: 22, sizeBytes: 24756, layout: 'math', desc: '22 道真题 · 2024 · 附标准答案与逐步解析' },
  { id: 'kaoyan-english', name: '考研英语（一）真题库', file: 'kaoyan-english.json', count: 15, sizeBytes: 55525, layout: 'reading', desc: '15 题 · 2023 · 完整阅读段落 · 划词查词联动' },
  { id: 'cet-english', name: '四六级英语精选套卷 · CET-4 四套全真题型', file: 'cet-english.json', count: 60, sizeBytes: 161414, layout: 'reading', desc: '60 题 · 原创 CET-4 / CET-6 阅读 + 词汇与段落翻译 · 划词收词回跳' },
  { id: 'research-methods', name: '科研与实验方法客观题示例库', file: 'research-methods.json', count: 10, sizeBytes: 9421, layout: 'objective', desc: '10 道客观题 · 自动判分演示' },
];

/** 书架可见性偏好：仅存几十字节的 id 数组，独立于做题记录，避免与 persist 防抖竞争 */
export const HIDDEN_BANKS_KEY = 'evidenceQuiz.hiddenBanks';

export function readHiddenBanks(storage) {
  try {
    const arr = JSON.parse(storage?.getItem(HIDDEN_BANKS_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter(x => typeof x === 'string') : [];
  } catch { return []; }
}

export function writeHiddenBanks(list, storage) {
  try { storage?.setItem(HIDDEN_BANKS_KEY, JSON.stringify([...new Set(list)])); } catch { /* 隐私模式静默降级 */ }
}

/* ---------- 归一化 ---------- */

function extractSource(sol) {
  const m = String(sol || '').match(/【来源】([^\n]*)/);
  return m ? m[1].trim() : '';
}

function stripSourceLine(sol) {
  return String(sol || '').replace(/\n?【来源】[^\n]*/g, '').trim();
}

function normKind(t) {
  const s = String(t || '').toLowerCase();
  if (['single', '单选', '单选题', 'choice'].includes(s)) return 'single';
  if (['multi', 'multiple', '多选', '多选题'].includes(s)) return 'multi';
  if (['judge', 'truefalse', 'tf', '判断', '判断题'].includes(s)) return 'judge';
  if (['code', '代码', '算法', '编程', 'coding'].includes(s)) return 'code';
  if (['subjective', '解答', '主观', '计算', '证明', 'essay'].includes(s)) return 'subjective';
  return null;
}

function normOptions(options, kind) {
  if (kind === 'judge') {
    return [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }];
  }
  if (!Array.isArray(options)) return [];
  return options.map((o, i) => {
    if (typeof o === 'string') return { key: LETTERS[i] || String(i + 1), text: o };
    if (o && typeof o === 'object') {
      return { key: String(o.key ?? LETTERS[i] ?? i + 1).toUpperCase(), text: String(o.text ?? o.content ?? '') };
    }
    return { key: LETTERS[i] || String(i + 1), text: String(o ?? '') };
  }).filter(o => o.text !== '');
}

function normAnswer(answer, kind, options) {
  if (kind === 'subjective') {
    const arr = Array.isArray(answer) ? answer : [answer];
    return arr.map(x => String(x ?? '')).filter(Boolean);
  }
  if (kind === 'judge') {
    const v = Array.isArray(answer) ? answer[0] : answer;
    if (v === true || v === 'true' || v === '对' || v === '正确' || v === 'T' || v === 'A' || v === 1 || v === '1') return ['A'];
    if (v === false || v === 'false' || v === '错' || v === '错误' || v === 'F' || v === 'B' || v === 0 || v === '0') return ['B'];
    return [];
  }
  const raw = Array.isArray(answer) ? answer.join('') : String(answer ?? '');
  const keys = [...new Set((raw.toUpperCase().match(/[A-Q]/g) || []))];
  const valid = new Set(options.map(o => o.key));
  return keys.filter(k => valid.has(k)).sort();
}

/** 将 questions.json（数学真题）单题归一化 */
function normMathItem(item, bankId, idx) {
  const id = item.id ?? idx + 1;
  const paper = `第${item.jie}届（${item.year}）${item.sess} · ${item.cat}`;
  return {
    uid: `${bankId}#${id}`,
    bankId, id,
    kind: 'subjective',
    stem: String(item.q || ''),
    answers: (Array.isArray(item.a) ? item.a : [item.a]).map(x => String(x ?? '')),
    explanation: stripSourceLine(item.sol),
    source: extractSource(item.sol) || String(item.source || ''),
    note: String(item.note || ''),
    paper,
    chapter: String(item.ch || '未分类'),
    chapterNo: item.chNo ?? 99,
    type: String(item.ty || '综合'),
    score: item.score ?? null,
    no: String(item.no || ''),
    layout: String(item.layout || ''),
    options: [], answer: []
  };
}

/** 将代码 / 算法题（LeetCode 式）单题归一化；非法返回 null */
function normCodeItem(item, bankId, idx) {
  const stem = String(item.stem ?? item.question ?? item.q ?? '').trim();
  if (!stem) return null;
  const id = item.id ?? idx + 1;
  const examples = (Array.isArray(item.examples) ? item.examples : [])
    .map(e => ({
      input: String(e?.input ?? ''),
      output: String(e?.output ?? ''),
      explain: String(e?.explain ?? e?.explanation ?? '')
    }))
    .filter(e => e.input || e.output);
  const constraints = (Array.isArray(item.constraints) ? item.constraints : [])
    .map(c => String(c ?? '').trim()).filter(Boolean);
  const solutionCode = String(item.solutionCode ?? item.solution ?? '');
  const complexity = item.complexity && typeof item.complexity === 'object'
    ? { time: String(item.complexity.time ?? ''), space: String(item.complexity.space ?? '') }
    : { time: '', space: '' };
  const tests = (Array.isArray(item.tests) ? item.tests : [])
    .filter(t => t && Array.isArray(t.args) && 'expected' in t)
    .map(t => ({ args: t.args, expected: t.expected }));
  return {
    uid: `${bankId}#${id}`,
    bankId, id, kind: 'code', stem,
    examples, constraints, tests,
    fnName: String(item.fnName ?? ''),
    starterCode: String(item.starterCode ?? item.starter ?? ''),
    language: String(item.language ?? 'javascript'),
    solutionCode, complexity,
    options: [], answer: [],
    answers: solutionCode ? [solutionCode] : [],
    explanation: String(item.explanation ?? item.analysis ?? ''),
    source: String(item.source ?? ''),
    note: String(item.note || ''),
    paper: String(item.paper ?? ''),
    chapter: String(item.chapter ?? item.ch ?? '算法'),
    chapterNo: item.chNo ?? 99,
    type: String(item.typeLabel ?? item.ty ?? '代码算法'),
    score: item.score ?? null,
    no: String(item.no || ''),
    layout: String(item.layout || 'code')
  };
}

/** 将标准客观题 JSON 单题归一化；非法返回 null */
function normObjectiveItem(item, bankId, idx) {
  const stem = String(item.stem ?? item.question ?? item.q ?? '').trim();
  if (!stem) return null;
  let kind = normKind(item.type ?? item.kind);
  if (kind === 'code') return normCodeItem(item, bankId, idx);
  const options = normOptions(item.options, kind);
  if (!kind) kind = options.length ? (Array.isArray(item.answer) && item.answer.length > 1 ? 'multi' : 'single') : 'subjective';
  if (kind === 'judge' && options.length === 0) options.push({ key: 'A', text: '正确' }, { key: 'B', text: '错误' });
  const answer = normAnswer(item.answer, kind, options);
  const answers = kind === 'subjective'
    ? (Array.isArray(item.answer) ? item.answer : [item.answer ?? item.a ?? '']).map(x => String(x ?? '')).filter(Boolean)
    : [];
  if (kind !== 'subjective' && (answer.length === 0 || options.length < 2)) return null;
  if (kind === 'single' && answer.length !== 1) return null;
  const id = item.id ?? idx + 1;
  return {
    uid: `${bankId}#${id}`,
    bankId, id, kind, stem,
    options, answer, answers,
    explanation: String(item.explanation ?? item.analysis ?? item.sol ?? ''),
    source: String(item.source ?? '') || extractSource(item.explanation ?? item.sol ?? ''),
    note: String(item.note || ''),
    paper: String(item.paper ?? ''),
    chapter: String(item.chapter ?? item.ch ?? '未分类'),
    chapterNo: item.chNo ?? 99,
    type: String(item.typeLabel ?? item.ty ?? KIND_LABEL[kind]),
    score: item.score ?? null,
    no: String(item.no || ''),
    layout: String(item.layout || '')
  };
}

/**
 * 归一化任意题库原始数据（questions.json 数组 / {name,questions} / 客观题数组）。
 * 返回 { name, questions, errors }；questions 为空时抛错。
 */
export function normalizeBank(raw, bankId, fallbackName = '自定义题库') {
  let name = fallbackName;
  let items = raw;
  let layout = '';
  if (raw && !Array.isArray(raw) && typeof raw === 'object') {
    name = String(raw.name || raw.title || fallbackName);
    layout = String(raw.layout || '');
    items = raw.questions || raw.items || raw.data;
  }
  if (!Array.isArray(items)) throw new Error('题库数据必须是题目数组，或包含 questions 数组的对象。');
  const errors = [];
  const questions = [];
  items.forEach((item, i) => {
    try {
      if (!item || typeof item !== 'object') throw new Error('不是对象');
      const isCode = normKind(item.type ?? item.kind) === 'code' || item.starterCode != null || item.solutionCode != null;
      const q = isCode ? normCodeItem(item, bankId, i) : (item.q && item.a) ? normMathItem(item, bankId, i) : normObjectiveItem(item, bankId, i);
      if (!q) throw new Error('缺少题干、选项或答案');
      if (questions.some(x => x.uid === q.uid)) q.uid = `${bankId}#${q.id}-${i}`;
      questions.push(q);
    } catch (e) {
      errors.push(`第 ${i + 1} 题：${e.message}`);
    }
  });
  if (!questions.length) throw new Error('没有解析出任何有效题目。' + (errors[0] ? '（' + errors[0] + '）' : ''));
  if (!layout && questions.every(q => q.kind === 'code')) layout = 'code';
  return { name, layout, questions, errors };
}

/* ---------- 简易文本格式解析 ---------- */

/**
 * 文本格式：
 *   # 题库：名称
 *   [单选] 题干……
 *   A. 选项……
 *   答案：B
 *   解析：……
 *   来源：……
 * 支持 [单选] [多选] [判断] [主观]；判断题答案写 对/错。
 */
export function parseTextBank(text) {
  const lines = String(text).split(/\r?\n/);
  let name = '自定义题库';
  const items = [];
  let cur = null;
  let field = 'stem';
  const push = () => { if (cur) items.push(cur); cur = null; };
  for (const line of lines) {
    const t = line.trim();
    const nameM = t.match(/^#\s*题库[:：]?\s*(.+)$/) || t.match(/^题库名称[:：]\s*(.+)$/);
    if (nameM) { name = nameM[1].trim(); continue; }
    const kindM = t.match(/^\[(单选|多选|判断|主观)\]\s*(.*)$/);
    if (kindM) {
      push();
      cur = { type: kindM[1], stem: kindM[2], options: [], answer: '', explanation: '', source: '' };
      field = 'stem';
      continue;
    }
    if (!cur) { if (t) throw new Error(`无法识别的行（题目需以 [单选]/[多选]/[判断]/[主观] 开头）：「${t.slice(0, 30)}」`); continue; }
    const optM = t.match(/^([A-H])[.、．:：]\s*(.*)$/);
    if (optM && (field === 'stem' || field === 'options')) {
      cur.options.push(optM[2]); field = 'options'; continue;
    }
    const ansM = t.match(/^答案[:：]\s*(.*)$/);
    if (ansM) { cur.answer = ansM[1]; field = 'answer'; continue; }
    const expM = t.match(/^解析[:：]\s*(.*)$/);
    if (expM) { cur.explanation = expM[1]; field = 'explanation'; continue; }
    const srcM = t.match(/^来源[:：]\s*(.*)$/);
    if (srcM) { cur.source = srcM[1]; field = 'source'; continue; }
    if (t) cur[field] = (cur[field] ? cur[field] + '\n' : '') + t;
  }
  push();
  if (!items.length) throw new Error('未找到题目。每道题以 [单选] / [多选] / [判断] / [主观] 开头。');
  items.forEach(it => {
    if (it.type === '判断') it.answer = /^(对|正确|true|T|A)$/i.test(it.answer.trim()) ? 'A' : 'B';
    if (it.type === '主观') { it.answer = it.answer ? [it.answer] : []; delete it.options; }
  });
  return { name, questions: items };
}

/* ---------- Store ---------- */

export function createQuizStore(opts = {}) {
  const assetsBase = opts.assetsBase || new URL('assets/', import.meta.url).href;
  const storage = opts.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  const readCachedJson = typeof opts.readCachedJson === 'function' ? opts.readCachedJson : null;
  const listeners = new Set();
  let hiddenBanks = readHiddenBanks(storage);

  const state = {
    records: {},          // uid -> { status, choice, attempts, revealed, draft, updatedAt }
    favorites: [],        // uid[]
    customBanks: [],      // [{ id, name, createdAt, questions }]
    exam: null,           // 限时模考会话：{ id, bankId, title, uids, durationSec, startedAt, deadline, answers, flags, idx, submitted, ... }
    prefs: {
      bankId: 'cmc-math',
      filters: { paper: '', chapter: '', type: '', status: 'all', search: '', cause: '' },
      order: 'seq',
      seed: 1,
      last: {}            // bankId -> uid
    }
  };

  let banks = [];
  let archiveIndex = [];      // 历届四级真题考期索引（cet4-archive/index.json，懒加载套卷不预载）
  let saveTimer = null;

  function emit(type, detail = {}) {
    for (const fn of listeners) { try { fn({ type, ...detail }); } catch { /* 隔离订阅者异常 */ } }
  }

  function persist() {
    if (!storage) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify({
          version: DATA_VERSION,
          records: state.records,
          favorites: state.favorites,
          customBanks: state.customBanks,
          exam: state.exam,
          prefs: state.prefs
        }));
      } catch { /* 存储满/隐私模式时静默降级为会话内状态 */ }
    }, 120);
  }

  function restore() {
    if (!storage) return;
    try {
      const raw = JSON.parse(storage.getItem(STORAGE_KEY) || 'null');
      if (!raw || raw.version !== DATA_VERSION) return;
      if (raw.records && typeof raw.records === 'object') {
        state.records = raw.records;
        for (const r of Object.values(state.records)) {
          if (r && (r.status === 'wrong' || r.status === 'unsure') && r.inBook === undefined) { r.inBook = true; r.streak = 0; }
        }
      }
      if (Array.isArray(raw.favorites)) state.favorites = raw.favorites;
      if (Array.isArray(raw.customBanks)) state.customBanks = raw.customBanks.filter(b => b && b.id && Array.isArray(b.questions));
      if (raw.exam && typeof raw.exam === 'object' && Array.isArray(raw.exam.uids) && raw.exam.uids.length && Number.isFinite(raw.exam.deadline)) {
        state.exam = { answers: {}, flags: {}, idx: 0, submitted: false, ...raw.exam };
      }
      if (raw.prefs && typeof raw.prefs === 'object') {
        state.prefs = { ...state.prefs, ...raw.prefs, filters: { ...state.prefs.filters, ...(raw.prefs.filters || {}) }, last: { ...(raw.prefs.last || {}) } };
      }
    } catch { /* 损坏数据按全新状态处理 */ }
  }

  async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} 加载失败（HTTP ${res.status}）`);
    return res.json();
  }

  async function init() {
    restore();
    banks = [
      ...OFFICIAL_BANKS.map(m => ({ id: m.id, name: m.name, desc: m.desc, builtin: true, official: true, layout: m.layout, sizeBytes: m.sizeBytes, count: m.count, questions: [], loaded: false })),
      ...state.customBanks.map(b => ({ id: b.id, name: b.name, desc: `${b.questions.length} 题 · 自定义导入`, builtin: false, questions: b.questions, createdAt: b.createdAt, course: b.course || null, layout: b.layout || '', loaded: true }))
    ];
    try {
      const idx = await fetchJson(assetsBase + 'cet4-archive/index.json');
      if (Array.isArray(idx)) archiveIndex = idx.filter(e => e && e.id && e.source);
    } catch { archiveIndex = []; /* 真题索引缺失时仅保留精选合集，不阻断刷题 */ }
    const hidden = new Set(hiddenBanks);
    const isOfficial = id => OFFICIAL_BANKS.some(m => m.id === id);
    const isArchive = id => archiveIndex.some(e => e.id === id);
    const firstVisible = () => banks.find(b => !b.official || !hidden.has(b.id))?.id || null;
    let activeId = state.prefs.bankId;
    if (isOfficial(activeId) && hidden.has(activeId)) activeId = firstVisible();
    if (activeId && !banks.some(b => b.id === activeId) && !isArchive(activeId)) activeId = firstVisible();
    if (!activeId) activeId = firstVisible();
    if (activeId) state.prefs.bankId = activeId;
    /* 只按需加载当前激活的 1 套官方题库；其余 5 套直到用户点击切换才加载 */
    if (activeId && isOfficial(activeId)) await loadOfficialBank(activeId);
    else if (activeId && isArchive(activeId)) await loadArchiveSet(activeId).catch(() => {});
    /* 续考套卷若与当前激活不同，按需补加载，保证限时模考刷新续考可用 */
    const exId = state.exam?.bankId;
    if (exId && exId !== activeId) {
      if (isOfficial(exId)) await loadOfficialBank(exId).catch(() => {});
      else if (isArchive(exId)) await loadArchiveSet(exId).catch(() => {});
    }
    emit('ready');
    return api;
  }

  /** 按需懒加载单套官方题库：先查 IndexedDB 离线缓存（0 网络请求），未命中再 fetch 官方静态源；绝不写入 localStorage */
  async function loadOfficialBank(id) {
    const bank = banks.find(b => b.id === id && b.official);
    if (!bank) throw new Error('未知题库：' + id);
    if (bank.loaded) return bank;
    const meta = OFFICIAL_BANKS.find(m => m.id === id);
    let raw = null;
    if (readCachedJson) {
      try { raw = await readCachedJson('quiz:' + id); } catch { /* 缓存不可用时走网络 */ }
    }
    if (!raw) raw = await fetchJson(assetsBase + meta.file);
    const norm = normalizeBank(raw, id, meta.name);
    bank.questions = norm.questions;
    bank.count = norm.questions.length;
    bank.loaded = true;
    if (raw && !Array.isArray(raw) && raw.description) bank.desc = String(raw.description);
    return bank;
  }

  /** 统一按需加载入口：官方题库 / 历届套卷 / 已挂载的自定义与远端包 */
  async function loadBank(id) {
    const bank = getBank(id);
    if (bank?.official && !bank.loaded) return loadOfficialBank(id);
    if (!bank && archiveIndex.some(e => e.id === id)) return loadArchiveSet(id);
    return bank;
  }

  /** 懒加载单套历届真题（约 40–130KB）：优先命中 IndexedDB 离线缓存（0 网络请求），未命中再 fetch；重复调用直接命中内存 */
  async function loadArchiveSet(id) {
    const loaded = banks.find(b => b.id === id);
    if (loaded) return loaded;
    const meta = archiveIndex.find(e => e.id === id);
    if (!meta) throw new Error('未知考期：' + id);
    let raw = null;
    if (readCachedJson) {
      try { raw = await readCachedJson('quiz:' + id); } catch { /* 缓存不可用时走网络 */ }
    }
    if (!raw) raw = await fetchJson(assetsBase + 'cet4-archive/' + encodeURIComponent(id) + '.json');
    const norm = normalizeBank(raw, id, meta.source);
    const bank = {
      id, name: norm.name,
      desc: `${norm.questions.length} 题 · ${meta.source} · 全卷懒加载`,
      builtin: true, archive: true, layout: 'reading', questions: norm.questions, loaded: true
    };
    banks.push(bank);
    return bank;
  }

  /** 资源包中心 → 当前会话挂载远端题库（在线 / 离线均可）；绝不写入 localStorage，防止撑爆 5MB 配额 */
  function loadExternalPack(meta, rawJson) {
    const id = String(meta?.id || 'ext-' + Date.now().toString(36));
    const existing = banks.find(b => b.id === id);
    if (existing) return existing;
    const norm = normalizeBank(rawJson, id, String(meta?.name || '远端题库包'));
    const bank = {
      id, name: norm.name,
      desc: `${norm.questions.length} 题 · ${meta?.desc || '远端资源包'} · 会话挂载不占本地存储`,
      builtin: false, external: true, layout: norm.layout || String(meta?.layout || ''), questions: norm.questions, loaded: true
    };
    banks.push(bank);
    emit('banks');
    return bank;
  }

  const getBank = id => banks.find(b => b.id === id) || null;
  const getQuestion = uid => {
    const bankId = String(uid).split('#')[0];
    const bank = getBank(bankId);
    return bank ? bank.questions.find(q => q.uid === uid) || null : null;
  };
  const getRecord = uid => state.records[uid] || null;
  const isFavorite = uid => state.favorites.includes(uid);
  const isMistake = uid => {
    const r = getRecord(uid);
    return !!r && (r.inBook === true || (r.inBook === undefined && (r.status === 'wrong' || r.status === 'unsure')));
  };
  const isMastered = uid => { const r = getRecord(uid); return !!r && (r.status === 'know' || r.status === 'correct'); };
  const mistakeInfo = uid => {
    const r = getRecord(uid);
    return { inBook: isMistake(uid), streak: Math.min(r?.streak || 0, MASTER_TARGET), target: MASTER_TARGET, eliminated: !!r?.eliminated };
  };

  /** 一次「掌握」动作：错题本内累计连对，达到 MASTER_TARGET 次出库 */
  function masteryPatch(uid, status) {
    if (!isMistake(uid)) return { patch: { status }, info: { inBook: false, streak: 0, graduated: false } };
    const streak = (getRecord(uid)?.streak || 0) + 1;
    if (streak >= MASTER_TARGET) {
      return { patch: { status, inBook: false, streak: MASTER_TARGET, eliminated: true }, info: { inBook: false, streak: MASTER_TARGET, graduated: true } };
    }
    return { patch: { status, inBook: true, streak }, info: { inBook: true, streak, graduated: false } };
  }

  function touchRecord(uid, patch) {
    const prev = state.records[uid] || { attempts: 0 };
    state.records[uid] = { ...prev, ...patch, updatedAt: Date.now() };
    persist();
    emit('record', { uid });
  }

  function setSubjectiveMark(uid, mark) {
    const prev = getRecord(uid);
    if (prev && prev.status === mark && !isMistake(uid)) {
      const { status, ...rest } = prev;
      state.records[uid] = { ...rest, updatedAt: Date.now() };
      if (!Object.keys(rest).some(k => k !== 'updatedAt' && k !== 'attempts' && rest[k])) delete state.records[uid];
      persist(); emit('record', { uid });
      return null;
    }
    if (mark === 'know') {
      const { patch, info } = masteryPatch(uid, 'know');
      touchRecord(uid, patch);
      return { mark, ...info };
    }
    touchRecord(uid, { status: 'unsure', inBook: true, streak: 0 });
    return { mark: 'unsure', inBook: true, streak: 0, graduated: false };
  }

  function recordObjective(uid, choice, correct) {
    const prev = getRecord(uid);
    const base = { choice: [...choice], attempts: (prev?.attempts || 0) + 1 };
    if (correct) {
      const { patch, info } = masteryPatch(uid, 'correct');
      touchRecord(uid, { ...patch, ...base });
      return info;
    }
    const wasIn = isMistake(uid);
    touchRecord(uid, { ...base, status: 'wrong', inBook: true, streak: 0 });
    return { inBook: true, streak: 0, graduated: false, wasIn };
  }

  function retryObjective(uid) {
    const prev = getRecord(uid);
    if (!prev) return;
    touchRecord(uid, { status: undefined, choice: [] });
    const r = state.records[uid];
    delete r.status; delete r.choice;
    persist(); emit('record', { uid });
  }

  function clearMistake(uid) {
    const q = getQuestion(uid);
    if (!q) return null;
    const { patch, info } = masteryPatch(uid, isSubjectiveKind(q.kind) ? 'know' : 'correct');
    touchRecord(uid, patch);
    return info;
  }

  function toggleFavorite(uid) {
    const i = state.favorites.indexOf(uid);
    if (i >= 0) state.favorites.splice(i, 1); else state.favorites.push(uid);
    persist(); emit('favorite', { uid });
    return i < 0;
  }

  function stats(bankId) {
    const bank = getBank(bankId);
    if (!bank) return { total: 0, done: 0, mastered: 0, mistakes: 0, favorites: 0, accuracy: null, objDone: 0, objCorrect: 0 };
    if (!bank.loaded) {
      /* 未加载的官方题库：直接按 uid 前缀从持久化记录统计，无需拉取整库 */
      const prefix = bankId + '#';
      let done = 0, mastered = 0, mistakes = 0, objDone = 0, objCorrect = 0;
      for (const [uid, r] of Object.entries(state.records)) {
        if (!uid.startsWith(prefix) || !r || !r.status) continue;
        done++;
        if (r.status === 'know' || r.status === 'correct') mastered++;
        if (isMistake(uid)) mistakes++;
        if (r.status === 'correct' || r.status === 'wrong') { objDone++; if (r.status === 'correct') objCorrect++; }
      }
      const favorites = state.favorites.filter(uid => uid.startsWith(prefix)).length;
      return { total: bank.count || 0, done, mastered, mistakes, favorites, objDone, objCorrect, accuracy: objDone ? objCorrect / objDone : null };
    }
    let done = 0, mastered = 0, mistakes = 0, favorites = 0, objDone = 0, objCorrect = 0;
    for (const q of bank.questions) {
      const r = getRecord(q.uid);
      if (isFavorite(q.uid)) favorites++;
      if (!r || !r.status) continue;
      done++;
      if (isMastered(q.uid)) mastered++;
      if (isMistake(q.uid)) mistakes++;
      if (!isSubjectiveKind(q.kind)) { objDone++; if (r.status === 'correct') objCorrect++; }
    }
    return { total: bank.questions.length, done, mastered, mistakes, favorites, objDone, objCorrect, accuracy: objDone ? objCorrect / objDone : null };
  }

  function importBank(input, name, course = null) {
    let raw;
    if (typeof input === 'string') {
      const t = input.trim();
      if (!t) throw new Error('内容为空。');
      if (t.startsWith('[') || t.startsWith('{')) {
        try { raw = JSON.parse(t); } catch (e) { throw new Error('JSON 解析失败：' + e.message); }
      } else {
        raw = parseTextBank(t);
      }
    } else {
      raw = input;
    }
    const id = 'custom-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const { name: parsedName, layout, questions, errors } = normalizeBank(raw, id, name || '自定义题库');
    const finalName = (name && name.trim()) || parsedName;
    const entry = { id, name: finalName, createdAt: Date.now(), questions, course: course || null, layout: layout || '' };
    state.customBanks.push(entry);
    banks.push({ id, name: finalName, desc: `${questions.length} 题 · 自定义导入`, builtin: false, questions, createdAt: entry.createdAt, course: entry.course, layout: layout || '', loaded: true });
    persist(); emit('banks');
    return { bank: banks[banks.length - 1], errors };
  }

  function deleteBank(id) {
    const bank = getBank(id);
    if (!bank || bank.builtin) return false;
    banks = banks.filter(b => b.id !== id);
    state.customBanks = state.customBanks.filter(b => b.id !== id);
    const prefix = id + '#';
    for (const uid of Object.keys(state.records)) if (uid.startsWith(prefix)) delete state.records[uid];
    state.favorites = state.favorites.filter(uid => !uid.startsWith(prefix));
    delete state.prefs.last[id];
    if (state.prefs.bankId === id) state.prefs.bankId = banks[0].id;
    persist(); emit('banks');
    return true;
  }

  function exportData() {
    return {
      module: 'quiz-module', version: DATA_VERSION, exportedAt: new Date().toISOString(),
      records: state.records, favorites: state.favorites, customBanks: state.customBanks, exam: state.exam, prefs: state.prefs
    };
  }

  function importData(obj) {
    if (!obj || obj.module !== 'quiz-module' || obj.version !== DATA_VERSION) throw new Error('不是本模块导出的数据文件（module/version 不匹配）。');
    state.records = obj.records && typeof obj.records === 'object' ? obj.records : {};
    for (const r of Object.values(state.records)) {
      if (r && (r.status === 'wrong' || r.status === 'unsure') && r.inBook === undefined) { r.inBook = true; r.streak = 0; }
    }
    state.favorites = Array.isArray(obj.favorites) ? obj.favorites : [];
    state.customBanks = Array.isArray(obj.customBanks) ? obj.customBanks.filter(b => b && b.id && Array.isArray(b.questions)) : [];
    state.exam = obj.exam && typeof obj.exam === 'object' && Array.isArray(obj.exam.uids) && obj.exam.uids.length && Number.isFinite(obj.exam.deadline)
      ? { answers: {}, flags: {}, idx: 0, submitted: false, ...obj.exam } : null;
    if (obj.prefs && typeof obj.prefs === 'object') state.prefs = { ...state.prefs, ...obj.prefs, filters: { ...state.prefs.filters, ...(obj.prefs.filters || {}) }, last: { ...(obj.prefs.last || {}) } };
    banks = banks.filter(b => b.builtin).concat(state.customBanks.map(b => ({ id: b.id, name: b.name, desc: `${b.questions.length} 题 · 自定义导入`, builtin: false, questions: b.questions, createdAt: b.createdAt, course: b.course || null, layout: b.layout || '', loaded: true })));
    if (!banks.some(b => b.id === state.prefs.bankId)) {
      if (archiveIndex.some(e => e.id === state.prefs.bankId)) {
        loadArchiveSet(state.prefs.bankId).then(() => emit('banks')).catch(() => {});
      } else {
        state.prefs.bankId = banks[0].id;
      }
    }
    const active = getBank(state.prefs.bankId);
    if (active?.official && !active.loaded) loadOfficialBank(active.id).then(() => emit('banks')).catch(() => {});
    persist(); emit('banks'); emit('record');
    return true;
  }

  function savePrefs(patch) {
    state.prefs = { ...state.prefs, ...patch, filters: { ...state.prefs.filters, ...(patch.filters || {}) }, last: { ...state.prefs.last, ...(patch.last || {}) } };
    persist();
  }

  /** 书架可见性：隐藏 / 显示某官方学科题库（仅写几十字节偏好，不动做题记录） */
  function setBankHidden(id, hidden) {
    const set = new Set(hiddenBanks);
    if (hidden) set.add(id); else set.delete(id);
    hiddenBanks = [...set];
    writeHiddenBanks(hiddenBanks, storage);
    emit('banks');
  }

  /** Pack Hub 在刷题模块之外修改偏好后，同步内存态并刷新书架 */
  function syncHiddenBanks() {
    hiddenBanks = readHiddenBanks(storage);
    emit('banks');
  }

  /** 按筛选条件取题；order='random' 时用 seed 做稳定洗牌 */
  function selectQuestions(bankId, filters, order, seed) {
    const bank = getBank(bankId);
    if (!bank) return [];
    const f = filters || {};
    let list = bank.questions.filter(q => {
      if (f.paper && q.paper !== f.paper) return false;
      if (f.chapter && q.chapter !== f.chapter) return false;
      if (f.type) {
        if (f.type.startsWith('kind:')) { if (q.kind !== f.type.slice(5)) return false; }
        else if (f.type.startsWith('ty:')) { if (q.type !== f.type.slice(3)) return false; }
      }
      const r = getRecord(q.uid);
      switch (f.status) {
        case 'todo': if (r && r.status) return false; break;
        case 'unsure': if (!r || (r.status !== 'unsure' && r.status !== 'wrong')) return false; break;
        case 'know': if (!r || (r.status !== 'know' && r.status !== 'correct')) return false; break;
        case 'mistakes': if (!isMistake(q.uid)) return false; break;
        case 'favorites': if (!isFavorite(q.uid)) return false; break;
      }
      if (f.cause && f.status === 'mistakes') {
        const tags = r?.causeTags || [];
        if (f.cause === 'none') { if (tags.length) return false; }
        else if (!tags.includes(f.cause)) return false;
      }
      if (f.search) {
        const s = f.search.toLowerCase();
        const hay = [q.stem, q.chapter, q.type, q.paper, q.source, q.explanation, ...(q.answers || []), ...(q.options || []).map(o => o.text)].join(' ').toLowerCase();
        if (!hay.includes(s)) return false;
      }
      return true;
    });
    if (order === 'random') {
      let s = (seed || 1) >>> 0;
      const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
      list = list.slice();
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
    }
    return list;
  }

  /* ---------- 限时模考 ---------- */

  function startExam({ bankId, title, uids, durationSec }) {
    state.exam = {
      id: 'exam-' + Date.now().toString(36),
      bankId, title, uids: [...uids],
      durationSec,
      startedAt: Date.now(),
      deadline: Date.now() + durationSec * 1000,
      answers: {}, flags: {}, idx: 0,
      submitted: false, submittedAt: null, usedSec: null, auto: false
    };
    persist(); emit('exam');
    return state.exam;
  }

  function patchExam(patch) {
    if (!state.exam) return;
    Object.assign(state.exam, patch);
    persist();
  }

  function examAnswer(uid, keys) {
    const ex = state.exam;
    if (!ex || ex.submitted) return;
    if (keys && keys.length) ex.answers[uid] = [...keys];
    else delete ex.answers[uid];
    persist(); emit('exam');
  }

  function examToggleFlag(uid) {
    const ex = state.exam;
    if (!ex || ex.submitted) return false;
    if (ex.flags[uid]) delete ex.flags[uid];
    else ex.flags[uid] = true;
    persist(); emit('exam');
    return !!ex.flags[uid];
  }

  function submitExam(auto = false) {
    const ex = state.exam;
    if (!ex || ex.submitted) return null;
    ex.submitted = true;
    ex.submittedAt = Date.now();
    ex.usedSec = Math.max(0, Math.min(ex.durationSec, Math.round((ex.submittedAt - ex.startedAt) / 1000)));
    ex.auto = auto;
    persist(); emit('exam');
    return ex;
  }

  function clearExam() {
    state.exam = null;
    persist(); emit('exam');
  }

  /** 交卷后一键把本卷客观错题写入错题本（含我的作答）；返回入本题数 */
  function importExamMistakes() {
    const ex = state.exam;
    if (!ex) return 0;
    let n = 0;
    for (const uid of ex.uids) {
      const q = getQuestion(uid);
      const choice = ex.answers[uid];
      if (!q || isSubjectiveKind(q.kind) || !choice || !choice.length) continue;
      if ([...choice].sort().join() === [...q.answer].sort().join()) continue;
      const prev = getRecord(uid);
      touchRecord(uid, { status: 'wrong', choice: [...choice], attempts: (prev?.attempts || 0) + 1, inBook: true, streak: 0 });
      n++;
    }
    return n;
  }

  const api = {
    init, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    get banks() { return banks.slice(); },
    get prefs() { return state.prefs; },
    getBank, getQuestion, getRecord, isFavorite, isMistake, isMastered, mistakeInfo,
    /** 跨题库汇总：全部待消灭错题 uid / 收藏 uid（按记录写入顺序） */
    mistakeUids: () => Object.keys(state.records).filter(uid => isMistake(uid)),
    favoriteUids: () => state.favorites.slice(),
    setSubjectiveMark, recordObjective, retryObjective, clearMistake,
    setCauseTags(uid, tags) { touchRecord(uid, { causeTags: [...tags] }); },
    setReviewNote(uid, text) {
      const prev = state.records[uid] || {};
      state.records[uid] = { ...prev, reviewNote: text, updatedAt: Date.now() };
      persist();
    },
    setRevealed(uid) { touchRecord(uid, { revealed: true }); },
    setDraft(uid, text) {
      const prev = state.records[uid] || {};
      state.records[uid] = { ...prev, draft: text, updatedAt: Date.now() };
      persist();
    },
    toggleFavorite, stats, importBank, deleteBank, exportData, importData, savePrefs, selectQuestions,
    get archiveIndex() { return archiveIndex.slice(); },
    get officialBanks() { return OFFICIAL_BANKS.map(m => ({ ...m })); },
    get hiddenBanks() { return hiddenBanks.slice(); },
    setBankHidden, syncHiddenBanks,
    isBankLoaded: id => !!getBank(id)?.loaded,
    loadArchiveSet, loadExternalPack, loadBank, loadOfficialBank,
    getExam: () => state.exam, startExam, patchExam, examAnswer, examToggleFlag, submitExam, clearExam, importExamMistakes,
    normalizeBank, parseTextBank
  };
  return api;
}