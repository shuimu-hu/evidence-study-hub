// 统一本地存储层：模型配置 / 课表 / 复习卡 / 检索对话 / 主题。
// 后续「辅助学习 / 循证刷题」通过 courses 与 reviewCards 按课程关联复用。
const listeners = new Map();

export function subscribe(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event).delete(fn);
}

export function emit(event, data) {
  for (const fn of listeners.get(event) || []) fn(data);
}

function read(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

// ---- 主题 ----
export function getTheme() {
  return localStorage.getItem('theme') === 'light' ? 'light' : 'dark';
}
export function setTheme(theme) {
  localStorage.setItem('theme', theme);
}

// ---- 模型配置 ----
let profiles = read('llmProfiles', []);
if (!Array.isArray(profiles)) profiles = [];
let activeId = localStorage.getItem('llmActiveId') || null;
if (!profiles.some(p => p.id === activeId)) activeId = profiles[0]?.id || null;

export function getProfiles() { return profiles; }
export function getActiveId() { return activeId; }
export function activeProfile() { return profiles.find(p => p.id === activeId) || null; }
export function llmReady() {
  const p = activeProfile();
  return !!(p && p.baseUrl && p.apiKey && p.model);
}
export function setActiveId(id) {
  activeId = id;
  persistProfiles();
}
export function upsertProfile(profile) {
  const existing = profiles.find(p => p.id === profile.id);
  if (existing) Object.assign(existing, profile);
  else profiles.push(profile);
  activeId = profile.id;
  persistProfiles();
}
export function removeProfile(id) {
  profiles = profiles.filter(p => p.id !== id);
  if (activeId === id) activeId = profiles[0]?.id || null;
  let routingChanged = false;
  for (const task of ROUTING_TASKS) {
    if (routing[task] === id) { routing[task] = ''; routingChanged = true; }
  }
  if (routingChanged) write('llmRouting', routing);
  persistProfiles();
}
export function updateActiveThinking(thinking) {
  const p = activeProfile();
  if (!p) return;
  p.thinking = thinking;
  persistProfiles();
}
function persistProfiles() {
  write('llmProfiles', profiles);
  localStorage.setItem('llmActiveId', activeId || '');
  emit('profiles');
}

// ---- 搜索服务（密钥仅存本机，不进入学习档案备份） ----
export const SEARCH_PROVIDER_IDS = ['keenable', 'tavily', 'firecrawl', 'brave', 'serper', 'exa', 'searx'];
const defaultSearchConfig = () => ({
  freeSources: true,
  providers: {
    keenable: { enabled: false, key: '' },
    tavily: { enabled: false, key: '' },
    firecrawl: { enabled: false, key: '' },
    brave: { enabled: false, key: '' },
    serper: { enabled: false, key: '' },
    exa: { enabled: false, key: '' },
    searx: { enabled: false, url: '', key: '' },
  },
  extraction: { jina: { enabled: false, key: '' } },
  order: [...SEARCH_PROVIDER_IDS],
});
function mergeProviderOrder(savedOrder) {
  const saved = Array.isArray(savedOrder) ? savedOrder.filter(id => SEARCH_PROVIDER_IDS.includes(id)) : [];
  const order = [...new Set(saved)];
  if (order.length === SEARCH_PROVIDER_IDS.length) return order;
  if (!order.includes('keenable')) order.unshift('keenable');
  if (!order.includes('firecrawl')) {
    const anchor = order.includes('tavily') ? order.indexOf('tavily') + 1 : order.indexOf('keenable') + 1;
    order.splice(anchor, 0, 'firecrawl');
  }
  for (const id of SEARCH_PROVIDER_IDS) if (!order.includes(id)) order.push(id);
  return order;
}
function loadSearchConfig() {
  const config = defaultSearchConfig();
  const saved = read('searchProviders', null);
  if (saved && typeof saved === 'object') {
    config.freeSources = saved.freeSources !== false;
    for (const id of SEARCH_PROVIDER_IDS) {
      const item = saved.providers?.[id];
      if (!item || typeof item !== 'object') continue;
      config.providers[id] = {
        ...config.providers[id],
        enabled: item.enabled === true,
        key: typeof item.key === 'string' ? item.key.trim().slice(0, 500) : '',
        ...(id === 'searx' ? { url: typeof item.url === 'string' ? item.url.trim().slice(0, 1000) : '' } : {}),
      };
    }
    const jina = saved.extraction?.jina;
    if (jina && typeof jina === 'object') config.extraction.jina = {
      enabled: jina.enabled === true,
      key: typeof jina.key === 'string' ? jina.key.trim().slice(0, 500) : '',
    };
    config.order = mergeProviderOrder(saved.order);
  } else {
    const legacyKey = localStorage.getItem('tavilyKey') || '';
    if (legacyKey) {
      config.providers.tavily = { enabled: true, key: legacyKey.trim().slice(0, 500) };
      config.order = ['tavily', ...config.order.filter(id => id !== 'tavily')];
    } else config.providers.keenable.enabled = true;
  }
  return config;
}
let searchConfig = loadSearchConfig();
export function getSearchConfig() {
  return structuredClone(searchConfig);
}
export function setSearchConfig(next) {
  const clean = defaultSearchConfig();
  clean.freeSources = next?.freeSources !== false;
  for (const id of SEARCH_PROVIDER_IDS) {
    const item = next?.providers?.[id];
    if (!item || typeof item !== 'object') continue;
    clean.providers[id] = {
      ...clean.providers[id],
      enabled: item.enabled === true,
      key: typeof item.key === 'string' ? item.key.trim().slice(0, 500) : '',
      ...(id === 'searx' ? { url: typeof item.url === 'string' ? item.url.trim().slice(0, 1000) : '' } : {}),
    };
  }
  const jina = next?.extraction?.jina;
  if (jina && typeof jina === 'object') clean.extraction.jina = {
    enabled: jina.enabled === true,
    key: typeof jina.key === 'string' ? jina.key.trim().slice(0, 500) : '',
  };
  clean.order = mergeProviderOrder(next?.order);
  searchConfig = clean;
  write('searchProviders', searchConfig);
  localStorage.removeItem('tavilyKey');
  emit('searchConfig');
}
export function hasEnabledSearchProvider() {
  return SEARCH_PROVIDER_IDS.some(id => {
    const p = searchConfig.providers[id];
    return p.enabled && (id === 'searx' ? !!p.url : !!p.key || ['keenable', 'tavily', 'firecrawl'].includes(id));
  });
}
export function searchPayload() {
  return { search: getSearchConfig() };
}
export function getTavilyKey() { return searchConfig.providers.tavily.key || ''; }
export function setTavilyKey(key) {
  searchConfig.providers.tavily.key = String(key || '').trim();
  searchConfig.providers.tavily.enabled = !!searchConfig.providers.tavily.key;
  setSearchConfig(searchConfig);
}

// ---- 按任务分流（fast / reasoning / vision，空串 = 跟随当前默认激活配置） ----
const ROUTING_TASKS = ['fast', 'reasoning', 'vision'];
let routing = { fast: '', reasoning: '', vision: '' };
{
  const saved = read('llmRouting', null);
  if (saved && typeof saved === 'object') {
    for (const task of ROUTING_TASKS) {
      if (typeof saved[task] === 'string') routing[task] = saved[task];
    }
  }
}
export function getLlmRouting() { return { ...routing }; }
export function setLlmRouting(patch) {
  for (const task of ROUTING_TASKS) {
    if (typeof patch?.[task] === 'string') routing[task] = patch[task];
  }
  write('llmRouting', routing);
  emit('routing');
}
export function profileForTask(task) {
  const id = routing[task];
  const p = id ? profiles.find(x => x.id === id) : null;
  if (p && p.baseUrl && p.apiKey && p.model) return p;
  return activeProfile();
}

// 发给 /api/analyze 等接口的模型配置（不含 thinking 等无关字段）；task 可选走分流
export function analyzeLlmConfig(task) {
  const p = task ? profileForTask(task) : activeProfile();
  if (!p || !p.baseUrl || !p.model) return undefined;
  return { baseUrl: p.baseUrl, apiKey: p.apiKey || '', model: p.model };
}

// ---- 课表 ----
export const DEFAULT_PERIODS = [
  ['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'],
  ['14:00', '14:45'], ['14:55', '15:40'], ['16:00', '16:45'], ['16:55', '17:40'],
  ['19:00', '19:45'], ['19:55', '20:40'], ['20:50', '21:35'], ['21:45', '22:30'],
].map(([start, end]) => ({ start, end }));

let schedule = read('schedule', null);
if (!schedule || !Array.isArray(schedule.periods) || !Array.isArray(schedule.courses)) {
  schedule = { periods: DEFAULT_PERIODS.map(p => ({ ...p })), courses: [] };
}
if (!Number.isInteger(schedule.currentWeek) || schedule.currentWeek < 1 || schedule.currentWeek > 20) schedule.currentWeek = 1;
// 周次锚点：记录「某时刻 = 第几周」，让「回到本周」随真实时间推进
if (!schedule.weekAnchor || !Number.isInteger(schedule.weekAnchor.week) || !Number.isFinite(schedule.weekAnchor.at)) {
  schedule.weekAnchor = { week: schedule.currentWeek, at: Date.now() };
}
export function getSchedule() { return schedule; }
export function getCourses() { return schedule.courses; }
export function findCourse(id) { return schedule.courses.find(c => String(c.id) === String(id)) || null; }
export function saveSchedule() {
  write('schedule', schedule);
  emit('courses');
}
export function setCurrentWeek(n) {
  schedule.currentWeek = Math.max(1, Math.min(20, Math.round(Number(n)) || 1));
  schedule.weekAnchor = { week: schedule.currentWeek, at: Date.now() };
  saveSchedule();
}
export function realCurrentWeek() {
  const a = schedule.weekAnchor;
  const elapsed = Math.floor(Math.max(0, Date.now() - a.at) / (7 * 86400000));
  return Math.max(1, Math.min(20, a.week + elapsed));
}
// weeks 数组优先（WakeUp 式任意周次）；无 weeks 时兼容旧 weekMode + startWeek/endWeek
export function courseInWeek(course, week = schedule.currentWeek) {
  if (Array.isArray(course.weeks) && course.weeks.length) return course.weeks.includes(week);
  const start = course.startWeek || 1, end = course.endWeek || 16;
  if (week < start || week > end) return false;
  if (course.weekMode === 'odd') return week % 2 === 1;
  if (course.weekMode === 'even') return week % 2 === 0;
  return true;
}
// 旧规则展开为 1–20 周数组，供编辑弹窗点阵回显
export function courseWeeks(course) {
  if (Array.isArray(course.weeks) && course.weeks.length) {
    return [...new Set(course.weeks.filter(w => Number.isInteger(w) && w >= 1 && w <= 20))].sort((a, b) => a - b);
  }
  const start = Math.max(1, course.startWeek || 1), end = Math.min(20, course.endWeek || 16);
  const out = [];
  for (let w = start; w <= end; w++) {
    if (course.weekMode === 'odd' && w % 2 !== 1) continue;
    if (course.weekMode === 'even' && w % 2 !== 0) continue;
    out.push(w);
  }
  return out;
}

// 大学生示例课表（可编辑、可一键清空）
const SAMPLE_COURSES = [
  { name: '高等数学', teacher: '王建国', location: '一教 201', day: 1, start: 1, end: 2, color: '#5b8ff9' },
  { name: '大学英语（考研）', teacher: '李慧', location: '外语楼 305', day: 2, start: 3, end: 4, color: '#5ad8c8' },
  { name: '线性代数', teacher: '陈立', location: '一教 402', day: 3, start: 1, end: 2, color: '#c8f57a' },
  { name: '科研方法与论文写作', teacher: '赵敏', location: '图书馆报告厅', day: 4, start: 5, end: 6, color: '#f6bd16' },
];
export function loadSampleSchedule() {
  if (schedule.courses.length) return false;
  schedule.courses = SAMPLE_COURSES.map((c, i) => ({ id: 'sample-' + Date.now() + '-' + i, ...c }));
  saveSchedule();
  return true;
}
export function clearSchedule() {
  schedule.courses = [];
  saveSchedule();
}

// ---- 考试 / 作业 / 论文 DDL ----
function dayKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let deadlines = read('deadlines', []);
if (!Array.isArray(deadlines)) deadlines = [];
export function getDeadlines() { return deadlines; }
export function addDeadline(d) {
  const entry = {
    id: 'ddl-' + Date.now() + Math.random().toString(36).slice(2, 6),
    title: '', courseId: null, dueDate: dayKey(new Date()), kind: 'homework', done: false,
    ...d,
  };
  deadlines = [entry, ...deadlines];
  write('deadlines', deadlines);
  emit('deadlines');
  return entry;
}
export function toggleDeadline(id) {
  const d = deadlines.find(x => x.id === id);
  if (!d) return null;
  d.done = !d.done;
  write('deadlines', deadlines);
  emit('deadlines');
  return d;
}
export function removeDeadline(id) {
  deadlines = deadlines.filter(x => x.id !== id);
  write('deadlines', deadlines);
  emit('deadlines');
}
export function loadSampleDeadlines() {
  if (deadlines.length) return 0;
  const c = schedule.courses;
  const due = offset => dayKey(new Date(Date.now() + offset * 86400000));
  const samples = [
    { title: '期中考试', kind: 'exam', dueDate: due(5), courseId: c[0]?.id ?? null },
    { title: '第 3 次作业：习题 4.1–4.8', kind: 'homework', dueDate: due(2), courseId: c[2]?.id ?? c[0]?.id ?? null },
    { title: '课程论文初稿', kind: 'paper', dueDate: due(9), courseId: c[3]?.id ?? null },
  ];
  samples.forEach(addDeadline);
  return samples.length;
}

// ---- 番茄钟专注记录 ----
let focusLogs = read('focusLogs', []);
if (!Array.isArray(focusLogs)) focusLogs = [];
export function getFocusLogs() { return focusLogs; }
export function addFocusLog({ minutes, courseId = null, label = '' }) {
  const m = Math.round(Number(minutes));
  if (!(m >= 1)) return null;
  const entry = {
    id: 'focus-' + Date.now() + Math.random().toString(36).slice(2, 6),
    date: dayKey(new Date()), minutes: m, courseId, label,
  };
  focusLogs = [entry, ...focusLogs];
  write('focusLogs', focusLogs);
  emit('focusLogs');
  return entry;
}
export function focusMinutes({ courseId = null, date = null } = {}) {
  return focusLogs.reduce((sum, l) =>
    sum + ((courseId == null || l.courseId === courseId) && (!date || l.date === date) ? (l.minutes || 0) : 0), 0);
}

// ---- 复习卡（依据核查写入，辅助学习/刷题复用） ----
let reviewCards = read('reviewCards', null);
if (!Array.isArray(reviewCards)) {
  const legacy = read('group-meeting-coach.cards.v1', []);
  reviewCards = Array.isArray(legacy) ? legacy.map((card, i) => ({
    id: `legacy-${i}`, createdAt: null, courseId: null, module: 'verify', ...card,
  })) : [];
}
export function getReviewCards() { return reviewCards; }
export function addReviewCard(card) {
  const entry = {
    id: 'card-' + Date.now() + Math.random().toString(36).slice(2, 6),
    createdAt: new Date().toISOString(),
    courseId: null,
    module: 'verify',
    ...card,
  };
  reviewCards = [entry, ...reviewCards];
  write('reviewCards', reviewCards);
  emit('reviewCards');
  return entry;
}
export function removeReviewCard(id) {
  reviewCards = reviewCards.filter(c => c.id !== id);
  write('reviewCards', reviewCards);
  emit('reviewCards');
}

// ---- 复习卡 SM-2 间隔重复（可选 srs 字段，旧卡片无 srs 视为新卡，向后兼容） ----
const DAY_MS = 86400000;

/** SM-2 评定：quality 1=忘了 / 3=模糊 / 5=记牢。返回更新后的 srs。 */
export function gradeReviewCard(id, quality) {
  const card = reviewCards.find(c => c.id === id);
  if (!card) return null;
  const q = Number(quality);
  const prev = card.srs || { interval: 0, ease: 2.5, reps: 0 };
  let { interval, ease, reps } = prev;
  if (q < 3) {
    reps = 0;
    interval = 1;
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
  card.srs = {
    interval,
    ease: Math.round(ease * 100) / 100,
    reps,
    nextReviewAt: Date.now() + interval * DAY_MS,
    status,
    lastQ: q,
    lastAt: Date.now(),
  };
  write('reviewCards', reviewCards);
  emit('reviewCards');
  return card.srs;
}

export function updateReviewCard(id, patch) {
  const card = reviewCards.find(c => c.id === id);
  if (!card) return null;
  Object.assign(card, patch, { id });
  write('reviewCards', reviewCards);
  emit('reviewCards');
  return card;
}

// ---- 检索对话 ----
let chats = read('chats', []);
if (!Array.isArray(chats)) chats = [];
export function getChats() { return chats; }
export function saveChats() { write('chats', chats); }

// ---- 依据核查 · 本地材料库（持久化论文 / 讲义原文，免重复上传） ----
export const MATERIAL_MAX_COUNT = 20;
export const MATERIAL_MAX_BYTES = 120 * 1024;
let materials = read('verifyMaterials', []);
if (!Array.isArray(materials)) materials = [];
export function getMaterials() { return materials; }
export function getMaterial(id) { return materials.find(m => m.id === id) || null; }
export function addMaterial({ title, courseId = null, fileType = 'paste', paragraphs }) {
  if (!Array.isArray(paragraphs) || !paragraphs.length) return { error: '没有可保存的段落，请先载入原文。' };
  if (materials.length >= MATERIAL_MAX_COUNT) return { error: `本地材料库已满（${MATERIAL_MAX_COUNT} 份），请先删除不再使用的材料。` };
  const bytes = new TextEncoder().encode(paragraphs.map(p => p.text).join('\n')).length;
  if (bytes > MATERIAL_MAX_BYTES) return { error: '材料文本超过 120KB 上限，请精简后再存入。' };
  const entry = {
    id: 'mat-' + Date.now() + Math.random().toString(36).slice(2, 6),
    title: String(title || '未命名材料').slice(0, 80),
    courseId,
    fileType: ['pdf', 'docx', 'pptx', 'md', 'txt', 'paste'].includes(fileType) ? fileType : 'paste',
    paragraphs: paragraphs.map(p => ({ id: String(p.id), page: String(p.page || ''), text: String(p.text) })),
    savedAt: new Date().toISOString(),
  };
  const next = [entry, ...materials];
  try {
    write('verifyMaterials', next);
  } catch {
    return { error: '浏览器存储空间不足，本份材料未保存。可删除旧材料后重试。' };
  }
  materials = next;
  emit('materials');
  return { entry };
}
export function removeMaterial(id) {
  materials = materials.filter(m => m.id !== id);
  write('verifyMaterials', materials);
  emit('materials');
}
export function setMaterialCourse(id, courseId) {
  const m = materials.find(x => x.id === id);
  if (!m) return null;
  m.courseId = courseId;
  write('verifyMaterials', materials);
  emit('materials');
  return m;
}

// ---- 全站档案恢复：就地更新缓存对象，保证各视图持有的引用不失效 ----
export function restoreExternalData(data) {
  if (data.schedule && Array.isArray(data.schedule.periods) && Array.isArray(data.schedule.courses)) {
    schedule.periods = data.schedule.periods;
    schedule.courses = data.schedule.courses;
    schedule.currentWeek = Number.isInteger(data.schedule.currentWeek)
      ? Math.max(1, Math.min(20, data.schedule.currentWeek)) : 1;
    const anchor = data.schedule.weekAnchor;
    schedule.weekAnchor = anchor && Number.isInteger(anchor.week) && Number.isFinite(anchor.at)
      ? { week: Math.max(1, Math.min(20, anchor.week)), at: anchor.at }
      : { week: schedule.currentWeek, at: Date.now() };
  }
  if (Array.isArray(data.reviewCards)) reviewCards = data.reviewCards;
  if (Array.isArray(data.chats)) {
    chats.length = 0;
    chats.push(...data.chats);
  }
  if (Array.isArray(data.deadlines)) deadlines = data.deadlines;
  if (Array.isArray(data.focusLogs)) focusLogs = data.focusLogs;
  if (Array.isArray(data.verifyMaterials)) materials = data.verifyMaterials;
  emit('courses');
  emit('reviewCards');
  emit('chats-restored');
  emit('deadlines');
  emit('focusLogs');
  emit('materials');
}