// 工作台外壳：主题、侧边栏、视图路由、共享模型配置弹窗、右键菜单基础设施
import { byId, el } from './dom.js';
import * as store from './store.js';
import { initSearch } from './views/search.js';
import { initVerify } from './views/verify.js';
import { initSchedule } from './views/schedule.js';
import { initHome, rememberView } from './views/home.js';
import { initModules, openReviewCardsDialog, reloadAfterRestore } from './views/modules.js';
import { initReview } from './views/review.js';
import { initCommandPalette } from './command-palette.js';
import { initPackHub } from './pack-hub.js';
import { initCourseSpace } from './views/course-space.js';
import { initFocusTimer } from './focus-timer.js';
import { initWebdav } from './webdav.js';
import { initTutorial } from './tutorial.js';
import { installApiUsageTracker, renderApiUsagePanel, subscribeApiUsage } from './api-usage.js';

installApiUsageTracker();

// 拖拽选择时 click 会落在按下/松开的共同祖先上，仅凭 click 目标判断「点外面」会误关面板
let mouseDownTarget = null;
document.addEventListener('mousedown', (e) => { mouseDownTarget = e.target; }, true);
export const downInside = (sel) => !!(mouseDownTarget && mouseDownTarget.closest && mouseDownTarget.closest(sel));

const mobileQuery = window.matchMedia('(max-width: 760px)');

// ---- 主题 ----
function syncThemeColor(isLight) {
  const m = byId('themeColorMeta');
  if (m) m.setAttribute('content', isLight ? '#f7f5f0' : '#191816');
}
if (store.getTheme() === 'light') { document.body.classList.add('light'); syncThemeColor(true); }
byId('themeBtn').addEventListener('click', () => {
  const light = document.body.classList.toggle('light');
  store.setTheme(light ? 'light' : 'dark');
  syncThemeColor(light);
});

// ---- 侧边栏 ----
byId('collapseBtn').addEventListener('click', () => document.body.classList.add('sidebar-collapsed'));
byId('expandBtn').addEventListener('click', () => document.body.classList.remove('sidebar-collapsed'));
byId('sidebarBackdrop').addEventListener('click', () => document.body.classList.add('sidebar-collapsed'));
if (mobileQuery.matches) document.body.classList.add('sidebar-collapsed');
mobileQuery.addEventListener('change', e => document.body.classList.toggle('sidebar-collapsed', e.matches));

// ---- 视图路由 ----
const VIEW_TITLES = { home: '今日总览', search: '一手检索', verify: '依据核查', learn: '辅助学习', practice: '循证刷题', vocab: '英语词卡', review: '复习中心', schedule: '本周课表' };
const views = {};
let activeView = null;

export function showView(name) {
  if (!VIEW_TITLES[name]) return;
  if (activeView === name) return;
  const prev = views[activeView];
  if (prev?.onLeave) prev.onLeave();
  activeView = name;
  for (const key of Object.keys(VIEW_TITLES)) {
    byId('view-' + key).hidden = key !== name;
  }
  document.querySelectorAll('.nav-item[data-view]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === name);
  });
  document.querySelectorAll('.mtab-btn[data-view]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === name);
    btn.setAttribute('aria-current', btn.dataset.view === name ? 'page' : 'false');
  });
  byId('viewTitle').textContent = VIEW_TITLES[name];
  rememberView(name);
  const next = views[name];
  if (next?.onShow) next.onShow();
  if (mobileQuery.matches) document.body.classList.add('sidebar-collapsed');
}

document.querySelectorAll('.nav-item[data-view]').forEach(btn => {
  btn.addEventListener('click', () => showView(btn.dataset.view));
});
document.querySelectorAll('.mtab-btn[data-view]').forEach(btn => {
  btn.addEventListener('click', () => showView(btn.dataset.view));
});

export function currentView() { return activeView; }
export function closeSidebarOnMobile() {
  if (mobileQuery.matches) document.body.classList.add('sidebar-collapsed');
}

// ---- 弹窗通用 ----
const overlays = ['courseOverlay', 'settingsOverlay', 'llmOverlay', 'ttImportOverlay', 'pwaOverlay', 'packHubOverlay'].map(byId);
export function closeModals() {
  overlays.forEach(o => o.classList.remove('open'));
  byId('modelPop').hidden = true;
}
for (const overlay of overlays) {
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && mouseDownTarget === overlay) closeModals();
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeModals(); closeCtx(); }
});

// ---- 模型与工具设置（全模块共享） ----
const llmOverlay = byId('llmOverlay');
let editId = null;

function syncLlmStatus() {
  const p = store.activeProfile();
  const status = byId('llmStatus');
  status.textContent = store.llmReady() ? `已配置：${p.name || p.model}` : '未配置模型';
  status.classList.toggle('configured', store.llmReady());
}

function fillLlmFields(p) {
  byId('llmName').value = p?.name || '';
  byId('llmBase').value = p?.baseUrl || '';
  byId('llmKey').value = p?.apiKey || '';
  byId('llmModel').value = p?.model || '';
  byId('llmThink').value = p?.thinking || 'auto';
  byId('llmTavily').value = store.getTavilyKey();
}

function syncProfileSelect() {
  const sel = byId('llmProfile');
  const profiles = store.getProfiles();
  const hasProfiles = profiles.length > 0;
  const hasEditProfile = profiles.some(p => p.id === editId);
  sel.replaceChildren();
  if (!editId) {
    const create = el('option', '＋ 新建配置（未保存）');
    create.value = '';
    sel.appendChild(create);
  }
  for (const pr of profiles) {
    const o = el('option', pr.name || pr.model);
    o.value = pr.id;
    sel.appendChild(o);
  }
  sel.value = hasEditProfile ? editId : '';
  byId('llmProfileRow').hidden = !hasProfiles;
  byId('llmProfileEmpty').hidden = hasProfiles;
  byId('llmClear').hidden = !hasEditProfile;
}

// ---- 按任务分流（可选）：三个槽位引用已存配置 ID，删除配置时 store 自动清理 ----
const ROUTE_SELECTS = { fast: 'routeFast', reasoning: 'routeReasoning', vision: 'routeVision' };
function syncRoutingSelects() {
  const routing = store.getLlmRouting();
  const profiles = store.getProfiles();
  for (const [task, id] of Object.entries(ROUTE_SELECTS)) {
    const sel = byId(id);
    sel.replaceChildren();
    const follow = el('option', '跟随当前默认配置');
    follow.value = '';
    sel.appendChild(follow);
    for (const pr of profiles) {
      const o = el('option', pr.name || pr.model);
      o.value = pr.id;
      sel.appendChild(o);
    }
    sel.value = profiles.some(p => p.id === routing[task]) ? routing[task] : '';
  }
}
for (const [task, id] of Object.entries(ROUTE_SELECTS)) {
  byId(id).addEventListener('change', (e) => store.setLlmRouting({ [task]: e.target.value }));
}
store.subscribe('profiles', syncRoutingSelects);

const LLM_PRESETS = [
  { label: 'DeepSeek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: '通义千问', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { label: '智谱 GLM', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { label: 'Kimi', name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { label: 'OpenAI', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'Gemini', name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' },
];
const presetsBox = byId('llmPresets');
if (presetsBox) {
  for (const p of LLM_PRESETS) {
    const b = el('button', p.label, 'llm-preset');
    b.type = 'button';
    b.addEventListener('click', () => {
      byId('llmName').value = p.name;
      byId('llmBase').value = p.baseUrl;
      byId('llmModel').value = p.model;
      byId('llmKey').focus();
    });
    presetsBox.appendChild(b);
  }
}

const apiUsageBlock = byId('apiUsageBlock');
const llmTestStatus = byId('llmTestStatus');
subscribeApiUsage(() => {
  if (llmOverlay.classList.contains('open')) renderApiUsagePanel(apiUsageBlock);
});

const llmTabs = {
  model: { btn: byId('llmTabModel'), panel: byId('llmPanelModel') },
  usage: { btn: byId('llmTabUsage'), panel: byId('llmPanelUsage') },
  backup: { btn: byId('llmTabBackup'), panel: byId('llmPanelBackup') },
};
function switchLlmTab(key) {
  for (const [k, t] of Object.entries(llmTabs)) {
    t.btn?.setAttribute('aria-pressed', String(k === key));
    if (t.panel) t.panel.hidden = k !== key;
  }
  if (key === 'usage') renderApiUsagePanel(apiUsageBlock);
}
for (const [k, t] of Object.entries(llmTabs)) {
  t.btn?.addEventListener('click', () => switchLlmTab(k));
}
byId('llmCloseUsage')?.addEventListener('click', closeModals);
byId('llmCloseBackup')?.addEventListener('click', closeModals);

export function openLlmModal(tab = 'model') {
  editId = store.getActiveId();
  syncProfileSelect();
  syncRoutingSelects();
  fillLlmFields(store.getProfiles().find(p => p.id === editId));
  syncLlmStatus();
  if (llmTestStatus) { llmTestStatus.textContent = ''; llmTestStatus.classList.remove('err'); }
  renderApiUsagePanel(apiUsageBlock);
  switchLlmTab(tab === 'usage' || tab === 'backup' ? tab : 'model');
  llmOverlay.classList.add('open');
  if (tab === 'model') setTimeout(() => byId('llmBase').focus(), 120);
}

byId('llmTest')?.addEventListener('click', async () => {
  const baseUrl = byId('llmBase').value.trim().replace(/\/+$/, '');
  const apiKey = byId('llmKey').value.trim();
  const model = byId('llmModel').value.trim();
  if (!baseUrl || !apiKey || !model) {
    llmTestStatus.textContent = '请先填写接口地址、API Key 与模型名称后再测试';
    llmTestStatus.classList.add('err');
    return;
  }
  const btn = byId('llmTest');
  btn.disabled = true;
  llmTestStatus.classList.remove('err');
  llmTestStatus.textContent = '正在测试连通性…';
  try {
    const res = await fetch('/api/llm/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl, apiKey, model }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      llmTestStatus.textContent = data.error || `连接失败（HTTP ${res.status}）`;
      llmTestStatus.classList.add('err');
    } else {
      const tok = data.usage?.total_tokens ? ` · 消耗 ${data.usage.total_tokens} tokens` : '';
      llmTestStatus.textContent = `✓ 连接成功 · ${data.latencyMs} ms（${data.model || model}${tok}）`;
      llmTestStatus.classList.remove('err');
    }
  } catch (e) {
    llmTestStatus.textContent = `网络错误：${e.message}`;
    llmTestStatus.classList.add('err');
  } finally {
    btn.disabled = false;
    renderApiUsagePanel(apiUsageBlock);
  }
});

byId('llmBtn').addEventListener('click', openLlmModal);
byId('llmCancel').addEventListener('click', closeModals);
byId('llmProfile').addEventListener('change', (e) => {
  editId = e.target.value || null;
  syncProfileSelect();
  fillLlmFields(store.getProfiles().find(p => p.id === editId));
});
byId('llmNew').addEventListener('click', () => {
  editId = null;
  syncProfileSelect();
  fillLlmFields(null);
  byId('llmName').focus();
});
byId('llmSave').addEventListener('click', () => {
  const baseUrl = byId('llmBase').value.trim().replace(/\/+$/, '');
  const apiKey = byId('llmKey').value.trim();
  const model = byId('llmModel').value.trim();
  const status = byId('llmStatus');
  if (!baseUrl || !apiKey || !model) { status.textContent = '请填写完整的接口地址、密钥与模型名称'; return; }
  if (!/^https?:\/\//.test(baseUrl)) { status.textContent = '接口地址必须以 http:// 或 https:// 开头'; return; }
  const id = editId && store.getProfiles().some(p => p.id === editId)
    ? editId
    : 'p' + Date.now() + Math.random().toString(36).slice(2, 6);
  store.upsertProfile({ id, name: byId('llmName').value.trim() || model, baseUrl, apiKey, model, thinking: byId('llmThink').value });
  store.setTavilyKey(byId('llmTavily').value.trim());
  syncLlmStatus();
  closeModals();
});
byId('llmClear').addEventListener('click', () => {
  if (editId && store.getProfiles().some(p => p.id === editId)) store.removeProfile(editId);
  editId = store.getActiveId();
  syncProfileSelect();
  fillLlmFields(store.getProfiles().find(p => p.id === editId));
  syncLlmStatus();
});
store.subscribe('profiles', syncLlmStatus);
syncProfileSelect();
syncLlmStatus();

// ---- 全站学习档案备份（严格不含 llmProfiles / tavilyKey / llmRouting / webdavConnection 等任何密钥与本机配置） ----
const BACKUP_KEYS = ['schedule', 'reviewCards', 'chats', 'evidenceQuiz.v1', 'evidenceQuiz.scratchpad.v1', 'vocabModule.v1', 'tutor-module-state', 'hub.verifyRuns.v1', 'deadlines', 'focusLogs', 'verifyMaterials'];
const backupStatus = byId('backupStatus');
function setBackupStatus(msg, isErr) {
  backupStatus.textContent = msg;
  backupStatus.classList.toggle('err', !!isErr);
}
function buildBackupPayload() {
  const data = {};
  for (const key of BACKUP_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (raw != null) data[key] = JSON.parse(raw);
    } catch { /* 损坏的单项跳过，不影响其余备份 */ }
  }
  return { app: 'evidence-study-hub', kind: 'full-backup', version: 1, exportedAt: new Date().toISOString(), data };
}
function validBackupPayload(payload) {
  return !!(payload && payload.app === 'evidence-study-hub' && payload.kind === 'full-backup' && payload.version === 1 && payload.data && typeof payload.data === 'object');
}
async function applyBackupPayload(payload) {
  for (const key of BACKUP_KEYS) {
    if (payload.data[key] !== undefined) localStorage.setItem(key, JSON.stringify(payload.data[key]));
  }
  store.restoreExternalData(payload.data);
  await reloadAfterRestore();
  views[activeView]?.onShow?.();
}
byId('backupExport').addEventListener('click', () => {
  const payload = buildBackupPayload();
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = el('a');
  a.href = url;
  const d = new Date();
  a.download = `学习档案备份-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  setBackupStatus(`已导出 ${Object.keys(payload.data).length} 项学习数据（不含任何 API Key）。`);
});
byId('backupImport').addEventListener('click', () => byId('backupFile').click());
byId('backupFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const payload = JSON.parse(await file.text());
    if (!validBackupPayload(payload)) {
      setBackupStatus('不是本工作台导出的学习档案文件（app / kind / version 不匹配）。', true);
      return;
    }
    if (!confirm('导入将覆盖本机当前的课表、复习卡、检索对话与全部学习进度，确定继续？')) return;
    await applyBackupPayload(payload);
    const when = payload.exportedAt ? new Date(payload.exportedAt).toLocaleString('zh-CN') : '未知时间';
    setBackupStatus(`已恢复学习档案（导出于 ${when}），所有模块已刷新。`);
  } catch (err) {
    setBackupStatus('导入失败：' + (err.message || '文件无法解析'), true);
  }
});
initWebdav({ buildBackupPayload, validBackupPayload, applyBackupPayload });

// ---- 右键快捷菜单 ----
const ctxMenu = byId('ctxMenu');
export function closeCtx() { ctxMenu.classList.remove('open'); }
export function openCtx(x, y, label, items) {
  ctxMenu.replaceChildren();
  if (label) ctxMenu.appendChild(el('div', label, 'ctx-label'));
  items.forEach(it => {
    if (it === '-') { ctxMenu.appendChild(el('div', undefined, 'ctx-sep')); return; }
    const b = el('button', undefined, 'ctx-item' + (it.danger ? ' danger' : ''));
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    if (it.icon) b.insertAdjacentHTML('afterbegin', it.icon); // 仅限内置静态 SVG 常量
    b.appendChild(el('span', it.label));
    b.addEventListener('click', (e) => { e.stopPropagation(); closeCtx(); it.run(); });
    ctxMenu.appendChild(b);
  });
  ctxMenu.classList.add('open');
  const w = ctxMenu.offsetWidth, h = ctxMenu.offsetHeight;
  const left = Math.max(8, Math.min(x, innerWidth - w - 8));
  const top = Math.max(8, Math.min(y, innerHeight - h - 8));
  ctxMenu.style.left = left + 'px';
  ctxMenu.style.top = top + 'px';
  ctxMenu.style.transformOrigin = (top < y ? 'bottom' : 'top') + ' ' + (left < x ? 'right' : 'left');
}
document.addEventListener('click', (e) => { if (!downInside('#ctxMenu')) closeCtx(); });
document.addEventListener('scroll', closeCtx, true);
window.addEventListener('resize', closeCtx);
window.addEventListener('blur', closeCtx);

export const ICONS = {
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l2-3a8.5 8.5 0 1 1 15-5.5Z"/></svg>',
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="4" width="18" height="17" rx="2.5"/><path d="M3 9h18M8 2.5V5.5M16 2.5V5.5"/></svg>',
  theme: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" stroke="none"/></svg>',
};

// ---- 初始化各视图 ----
const hub = { showView, currentView, closeSidebarOnMobile, openLlmModal, closeModals, openCtx, closeCtx, downInside, ICONS };
views.home = initHome(hub);
views.search = initSearch(hub);
views.verify = initVerify(hub);
views.schedule = initSchedule(hub);
const moduleViews = initModules(hub);
views.learn = moduleViews.learn;
views.practice = moduleViews.practice;
views.vocab = moduleViews.vocab;
views.review = initReview(hub);
const courseSpace = initCourseSpace(hub);
hub.openCourseSpace = (id) => courseSpace.open(id);
initFocusTimer(hub);
hub.openReviewCenter = (tab, cardId, courseId) => { showView('review'); views.review.focus(tab, cardId, courseId); };
hub.openSearchChat = (id) => views.search.openChat(id);
hub.prefillSearchQuestion = (q) => { showView('search'); views.search.prefillQuestion(q); };
const packHub = initPackHub(hub);
hub.openPackHub = (tab, opts) => packHub.open(tab, opts);
byId('packsBtn').addEventListener('click', () => packHub.open());
initCommandPalette(hub);
initTutorial(hub);
byId('cardsBtn').addEventListener('click', () => openReviewCardsDialog());
showView('home');

// ---- PWA：SW 注册 / 安装入口 / 离线徽章 ----
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* 不支持或注册失败时静默跳过 */ });
  });
}
let installPrompt = null;
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIosSafari = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
const installBtn = el('button', isIosSafari ? '添加到主屏幕 (App)' : '安装为独立 App', 'pwa-install-btn');
installBtn.type = 'button';
installBtn.hidden = isStandalone || !isIosSafari;
document.querySelector('.sidebar-footer').before(installBtn);
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  installBtn.textContent = '安装为独立 App';
  installBtn.hidden = false;
});
installBtn.addEventListener('click', async () => {
  if (installPrompt) {
    installPrompt.prompt();
    try { await installPrompt.userChoice; } catch { /* 用户取消 */ }
    installPrompt = null;
    installBtn.hidden = true;
  } else {
    byId('pwaOverlay')?.classList.add('open');
  }
});
byId('pwaClose')?.addEventListener('click', () => byId('pwaOverlay')?.classList.remove('open'));
byId('pwaOverlay')?.addEventListener('click', (e) => { if (e.target.id === 'pwaOverlay') e.target.classList.remove('open'); });
window.addEventListener('appinstalled', () => { installPrompt = null; installBtn.hidden = true; });

const offlineBadge = el('div', '当前离线：刷题 / 词卡 / 复习中心 / 课表仍可正常使用', 'offline-badge');
offlineBadge.setAttribute('role', 'status');
offlineBadge.hidden = true;
document.body.appendChild(offlineBadge);
function syncOnlineBadge() { offlineBadge.hidden = navigator.onLine; }
window.addEventListener('online', syncOnlineBadge);
window.addEventListener('offline', syncOnlineBadge);
syncOnlineBadge();

document.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const view = views[activeView];
  if (view?.onContextMenu && view.onContextMenu(e)) return;
  if (views.search.onContextMenu(e)) return;
  openCtx(e.clientX, e.clientY, null, [
    { icon: ICONS.plus, label: '新检索对话', run: () => { showView('search'); views.search.newChat(); } },
    { icon: ICONS.grid, label: '本周课表', run: () => showView('schedule') },
    '-',
    { icon: ICONS.theme, label: '切换深浅色主题', run: () => byId('themeBtn').click() },
  ]);
});