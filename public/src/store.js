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

export function getTavilyKey() { return localStorage.getItem('tavilyKey') || ''; }
export function setTavilyKey(key) {
  if (key) localStorage.setItem('tavilyKey', key);
  else localStorage.removeItem('tavilyKey');
}

// 发给 /api/analyze 的模型配置（不含 thinking 等无关字段）
export function analyzeLlmConfig() {
  const p = activeProfile();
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
export function getSchedule() { return schedule; }
export function getCourses() { return schedule.courses; }
export function saveSchedule() {
  write('schedule', schedule);
  emit('courses');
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

// ---- 全站档案恢复：就地更新缓存对象，保证各视图持有的引用不失效 ----
export function restoreExternalData(data) {
  if (data.schedule && Array.isArray(data.schedule.periods) && Array.isArray(data.schedule.courses)) {
    schedule.periods = data.schedule.periods;
    schedule.courses = data.schedule.courses;
  }
  if (Array.isArray(data.reviewCards)) reviewCards = data.reviewCards;
  if (Array.isArray(data.chats)) {
    chats.length = 0;
    chats.push(...data.chats);
  }
  emit('courses');
  emit('reviewCards');
  emit('chats-restored');
}