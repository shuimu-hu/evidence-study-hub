// 工作台外壳：主题、侧边栏、视图路由、共享模型配置弹窗、右键菜单基础设施
import { byId, el } from './dom.js';
import { apiPath } from './api.js';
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

// 侧边栏白底滑块：跟随当前激活导航项移动
const navPill = byId('navPill');
let navPillPlaced = false;

function syncNavPill() {
  const activeBtn = document.querySelector('.primary-nav .nav-item.active');
  if (!navPill || !activeBtn || !activeBtn.offsetWidth) return;
  if (!navPillPlaced) navPill.style.transition = 'none';
  navPill.style.width = `${activeBtn.offsetWidth}px`;
  navPill.style.height = `${activeBtn.offsetHeight}px`;
  navPill.style.transform = `translate(${activeBtn.offsetLeft}px, ${activeBtn.offsetTop}px)`;
  if (!navPillPlaced) {
    navPillPlaced = true;
    void navPill.offsetWidth;
    navPill.style.transition = '';
  }
}

window.addEventListener('resize', syncNavPill);
{
  const navList = document.querySelector('.primary-nav');
  if (navList && typeof ResizeObserver === 'function') new ResizeObserver(syncNavPill).observe(navList);
}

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
  syncNavPill();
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

// ---- 搜索服务设置：密钥只进入 store 与测试请求，动态文本一律用 textContent ----
const SEARCH_PROVIDERS = [
  { id: 'keenable', name: 'Keenable', placeholder: '可选：Keenable API Key', keyless: true, note: '无需 Key 即可使用公开搜索；填写 Key 后自动切换为认证请求。共享免密钥额度可能限流。' },
  { id: 'tavily', name: 'Tavily', placeholder: '可选：Tavily API Key', keyless: true, note: '留空时使用官方免密钥模式；有 Key 时自动优先使用 Key。共享免密钥额度可能用完。' },
  { id: 'firecrawl', name: 'Firecrawl', placeholder: '可选：Firecrawl API Key', keyless: true, note: '搜索接口支持免密钥调用；填写 Key 后自动使用认证请求。仅同步搜索，不启动后台爬取。' },
  { id: 'brave', name: 'Brave', placeholder: '粘贴 Brave Search API Key', keyRequired: true },
  { id: 'serper', name: 'Serper', placeholder: '粘贴 Serper API Key', keyRequired: true },
  { id: 'exa', name: 'Exa', placeholder: '粘贴 Exa API Key', keyRequired: true },
  { id: 'searx', name: 'SearXNG', placeholder: '可选：实例访问密钥', note: '需自行部署 SearXNG 实例，仅支持 HTTPS 公网实例；API Key 可选。' },
];
const SEARCH_PROVIDER_IDS = SEARCH_PROVIDERS.map(p => p.id);
const searchProvidersBox = byId('searchProviders');
const searchSettingsStatus = byId('searchSettingsStatus');
const searchTestAllButton = byId('searchTestAll');
const searchSaveButton = byId('searchSave');
const searchRows = new Map();
const searchTestsInFlight = new Set();
let searchDraft = null;
let searchAvailability = null;

function readSearchConfig() {
  const saved = store.getSearchConfig() || {};
  const savedProviders = saved.providers || {};
  const providers = {};
  for (const { id } of SEARCH_PROVIDERS) {
    const provider = savedProviders[id] || {};
    providers[id] = {
      enabled: provider.enabled === true,
      ...(id === 'searx' ? { url: typeof provider.url === 'string' ? provider.url : '' } : {}),
      key: typeof provider.key === 'string' ? provider.key : '',
    };
  }
  const savedOrder = Array.isArray(saved.order) ? saved.order : [];
  const order = [...new Set(savedOrder.filter(id => SEARCH_PROVIDER_IDS.includes(id)))];
  for (const id of SEARCH_PROVIDER_IDS) {
    if (!order.includes(id)) order.push(id);
  }
  const jina = saved.extraction?.jina || {};
  return {
    freeSources: saved.freeSources !== false,
    providers,
    order,
    extraction: { jina: { enabled: jina.enabled === true, key: typeof jina.key === 'string' ? jina.key : '' } },
  };
}

function setSearchSettingsStatus(message, isErr = false) {
  searchSettingsStatus.textContent = message;
  searchSettingsStatus.classList.toggle('err', isErr);
}

function markSearchDirty() {
  setSearchSettingsStatus('有未保存的更改。');
}

function setSearchProviderStatus(id, message, state = 'idle') {
  const row = searchRows.get(id);
  if (!row) return;
  row.status.textContent = message;
  row.status.dataset.state = state;
  row.status.classList.toggle('is-ok', state === 'ok');
  row.status.classList.toggle('is-err', state === 'err');
  row.status.classList.toggle('is-pending', state === 'pending');
}

function syncSearchAvailability(hasProvider = SEARCH_PROVIDER_IDS.some(id => {
  const provider = searchDraft.providers[id];
  return provider.enabled && (id === 'searx' ? provider.url : provider.key || SEARCH_PROVIDERS.find(item => item.id === id)?.keyless);
})) {
  searchAvailability.hidden = hasProvider;
  searchAvailability.textContent = '论文/统计等专用通道仍可用；普通网页检索将引导先配置';
}

function syncSearchButtons() {
  const busy = searchTestsInFlight.size > 0;
  searchTestAllButton.disabled = busy;
  searchSaveButton.disabled = busy || !searchDraft;
  for (const [id, row] of searchRows) {
    const index = searchDraft.order.indexOf(id);
    row.testButton.disabled = busy;
    row.upButton.disabled = busy || index <= 0;
    row.downButton.disabled = busy || index >= searchDraft.order.length - 1;
  }
}

function searchProviderConfig(id) {
  const source = searchDraft.providers[id];
  return id === 'searx'
    ? { enabled: source.enabled, url: source.url.trim(), key: source.key.trim() }
    : { enabled: source.enabled, key: source.key.trim() };
}

function renderSearchSettings(config = readSearchConfig()) {
  searchDraft = config;
  searchRows.clear();
  searchProvidersBox.replaceChildren();

  const freeRow = el('div', undefined, 'search-free-row');
  const freeLabel = el('label', undefined, 'search-free-label');
  const freeInput = el('input');
  freeInput.type = 'checkbox';
  freeInput.id = 'searchFreeSources';
  freeInput.checked = searchDraft.freeSources;
  freeInput.addEventListener('change', () => {
    searchDraft.freeSources = freeInput.checked;
    markSearchDirty();
  });
  const freeText = el('span');
  freeText.appendChild(el('strong', '免密钥专用通道'));
  freeText.appendChild(el('small', '用于论文、统计等专用来源，不调用下方通用搜索 API。'));
  freeLabel.append(freeInput, freeText);
  freeRow.appendChild(freeLabel);

  searchAvailability = el('p', '论文/统计等专用通道仍可用；普通网页检索将引导先配置', 'search-availability');
  searchAvailability.setAttribute('role', 'status');

  const list = el('div', undefined, 'search-provider-list');
  list.setAttribute('role', 'list');
  searchDraft.order.forEach((id, index) => {
    const meta = SEARCH_PROVIDERS.find(p => p.id === id);
    const config = searchDraft.providers[id];
    const row = el('div', undefined, 'search-provider');
    row.dataset.provider = id;
    row.setAttribute('role', 'listitem');

    const head = el('div', undefined, 'search-provider-head');
    const identity = el('div', undefined, 'search-provider-identity');
    const priority = el('span', String(index + 1), 'search-priority');
    priority.setAttribute('aria-label', `优先级 ${index + 1}`);
    const name = el('h5', meta.name, 'search-provider-name');
    identity.append(priority, name);

    const controls = el('div', undefined, 'search-provider-controls');
    const orderGroup = el('div', undefined, 'search-order-buttons');
    orderGroup.setAttribute('role', 'group');
    orderGroup.setAttribute('aria-label', `${meta.name} 优先级`);
    const upButton = el('button', '上移', 'm-btn search-order-btn');
    upButton.type = 'button';
    upButton.id = `searchUp-${id}`;
    upButton.setAttribute('aria-label', `上移 ${meta.name} 优先级`);
    upButton.addEventListener('click', () => moveSearchProvider(id, -1, 'up'));
    const downButton = el('button', '下移', 'm-btn search-order-btn');
    downButton.type = 'button';
    downButton.id = `searchDown-${id}`;
    downButton.setAttribute('aria-label', `下移 ${meta.name} 优先级`);
    downButton.addEventListener('click', () => moveSearchProvider(id, 1, 'down'));
    orderGroup.append(upButton, downButton);

    const enableLabel = el('label', undefined, 'search-enable-label');
    const enableInput = el('input');
    enableInput.type = 'checkbox';
    enableInput.id = `searchEnabled-${id}`;
    enableInput.checked = config.enabled;
    enableInput.setAttribute('aria-label', `启用 ${meta.name}`);
    enableInput.addEventListener('change', () => {
      config.enabled = enableInput.checked;
      syncSearchAvailability();
      markSearchDirty();
      setSearchProviderStatus(id, '配置已更改，请重新测试');
    });
    enableLabel.append(enableInput, el('span', '启用'));
    controls.append(orderGroup, enableLabel);
    head.append(identity, controls);

    const body = el('div', undefined, 'search-provider-body');
    const fields = el('div', undefined, 'search-provider-fields');
    if (id === 'searx') {
      const urlRow = el('div', undefined, 'f-row');
      const urlLabel = el('label', '实例 URL', 'f-row-label');
      urlLabel.htmlFor = 'searchUrl-searx';
      const urlInput = el('input');
      urlInput.id = 'searchUrl-searx';
      urlInput.type = 'url';
      urlInput.value = config.url;
      urlInput.placeholder = 'https://search.example.com';
      urlInput.maxLength = 500;
      urlInput.autocomplete = 'off';
      urlInput.name = 'search-searx-url';
      urlInput.setAttribute('data-lpignore', 'true');
      urlInput.setAttribute('data-1p-ignore', 'true');
      urlInput.spellcheck = false;
      urlInput.addEventListener('input', () => {
        config.url = urlInput.value;
        markSearchDirty();
        setSearchProviderStatus(id, '配置已更改，请重新测试');
      });
      urlRow.append(urlLabel, urlInput);
      fields.appendChild(urlRow);
    }
    const keyRow = el('div', undefined, 'f-row');
    const keyLabel = el('label', id === 'searx' || meta.keyless ? 'API Key（可选）' : 'API Key', 'f-row-label');
    keyLabel.htmlFor = `searchKey-${id}`;
    const keyInput = el('input');
    keyInput.id = `searchKey-${id}`;
    keyInput.type = 'password';
    keyInput.value = config.key;
    keyInput.placeholder = meta.placeholder;
    keyInput.maxLength = 500;
    keyInput.autocomplete = 'off';
    keyInput.name = `search-${id}-key`;
    keyInput.setAttribute('data-lpignore', 'true');
    keyInput.setAttribute('data-1p-ignore', 'true');
    keyInput.spellcheck = false;
    keyInput.addEventListener('input', () => {
      config.key = keyInput.value;
      markSearchDirty();
      setSearchProviderStatus(id, '配置已更改，请重新测试');
    });
    keyRow.append(keyLabel, keyInput);
    fields.appendChild(keyRow);
    if (meta.note) fields.appendChild(el('p', meta.note, 'search-provider-note'));

    const testButton = el('button', '测试', 'm-btn search-provider-test');
    testButton.type = 'button';
    testButton.id = `searchTest-${id}`;
    testButton.setAttribute('aria-label', `测试 ${meta.name} 连接`);
    testButton.addEventListener('click', () => runSearchProviderTest(id));
    const status = el('p', '未测试', 'search-provider-status');
    status.id = `searchStatus-${id}`;
    status.dataset.state = 'idle';
    status.setAttribute('role', 'status');
    body.append(fields, testButton, status);
    row.append(head, body);
    list.appendChild(row);
    searchRows.set(id, { status, testButton, upButton, downButton });
  });

  const extractionPanel = el('section', undefined, 'search-extraction');
  extractionPanel.setAttribute('aria-labelledby', 'searchExtractionTitle');
  const extractionTitle = el('h4', '原文提取增强', 'search-section-title');
  extractionTitle.id = 'searchExtractionTitle';
  extractionPanel.appendChild(extractionTitle);
  const jinaLabel = el('label', undefined, 'search-free-label');
  const jinaInput = el('input');
  jinaInput.type = 'checkbox';
  jinaInput.id = 'searchJinaEnabled';
  jinaInput.checked = searchDraft.extraction.jina.enabled;
  jinaInput.addEventListener('change', () => {
    searchDraft.extraction.jina.enabled = jinaInput.checked;
    markSearchDirty();
  });
  const jinaText = el('span');
  jinaText.appendChild(el('strong', 'Jina Reader 回退'));
  jinaText.appendChild(el('small', '直接抓取失败、摘要过短或遇到 PDF 时再启用；不会绕过 robots 或登录限制。'));
  jinaLabel.append(jinaInput, jinaText);
  extractionPanel.appendChild(jinaLabel);
  const jinaKeyRow = el('div', undefined, 'f-row');
  const jinaKeyLabel = el('label', 'Jina API Key（可选）', 'f-row-label');
  jinaKeyLabel.htmlFor = 'searchJinaKey';
  const jinaKeyInput = el('input');
  jinaKeyInput.id = 'searchJinaKey';
  jinaKeyInput.type = 'password';
  jinaKeyInput.value = searchDraft.extraction.jina.key;
  jinaKeyInput.placeholder = '留空使用免密钥 Reader';
  jinaKeyInput.maxLength = 500;
  jinaKeyInput.autocomplete = 'off';
  jinaKeyInput.name = 'search-jina-key';
  jinaKeyInput.setAttribute('data-lpignore', 'true');
  jinaKeyInput.setAttribute('data-1p-ignore', 'true');
  jinaKeyInput.spellcheck = false;
  jinaKeyInput.addEventListener('input', () => {
    searchDraft.extraction.jina.key = jinaKeyInput.value;
    markSearchDirty();
  });
  jinaKeyRow.append(jinaKeyLabel, jinaKeyInput);
  extractionPanel.append(jinaKeyRow, el('p', '启用后，目标网页 URL 会发送给 Jina 以提取正文；免密钥 Reader 有共享速率限制。搜索优先级不受此项影响。', 'search-provider-note'));

  searchProvidersBox.append(freeRow, searchAvailability, list, extractionPanel);
  syncSearchAvailability();
  syncSearchButtons();
  setSearchSettingsStatus('');
}

function moveSearchProvider(id, direction, focusButton) {
  if (!searchDraft || searchTestsInFlight.size) return;
  const from = searchDraft.order.indexOf(id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= searchDraft.order.length) return;
  [searchDraft.order[from], searchDraft.order[to]] = [searchDraft.order[to], searchDraft.order[from]];
  renderSearchSettings(searchDraft);
  markSearchDirty();
  byId(`search${focusButton === 'up' ? 'Up' : 'Down'}-${id}`)?.focus();
}

async function runSearchProviderTest(id, config = searchProviderConfig(id), freeSources = searchDraft.freeSources) {
  if (!searchDraft || searchTestsInFlight.has(id)) return false;
  const meta = SEARCH_PROVIDERS.find(p => p.id === id);
  if (id === 'searx') {
    let url = null;
    try { url = new URL(config.url); } catch { /* 下方统一提示 */ }
    if (!url || url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
      setSearchProviderStatus(id, '请填写 HTTPS 公网实例 URL（SearXNG 需自行部署）', 'err');
      return false;
    }
  } else if (meta.keyRequired && !config.key) {
    setSearchProviderStatus(id, '请先填写 API Key 再测试', 'err');
    return false;
  }

  searchTestsInFlight.add(id);
  syncSearchButtons();
  setSearchProviderStatus(id, '正在测试…（将发起一次真实请求）', 'pending');
  try {
    const response = await fetch(await apiPath('/api/search/test'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: id, config, freeSources }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.ok) {
      const error = new Error(data?.error || `测试失败（HTTP ${response.status}）`);
      error.code = data?.code;
      throw error;
    }
    const count = Number.isFinite(Number(data.resultCount)) ? Number(data.resultCount) : 0;
    const latency = Number.isFinite(Number(data.latencyMs)) ? `${Math.max(0, Math.round(Number(data.latencyMs)))} ms` : '耗时未知';
    setSearchProviderStatus(id, `✓ ${meta.name} 测试成功 · ${count} 条结果 · ${latency}`, 'ok');
    return true;
  } catch (error) {
    const code = error.code ? `（${error.code}）` : '';
    setSearchProviderStatus(id, `${meta.name} 测试失败：${error.message || '网络错误'}${code}`, 'err');
    return false;
  } finally {
    searchTestsInFlight.delete(id);
    syncSearchButtons();
  }
}

async function testAllSearchProviders() {
  if (!searchDraft || searchTestsInFlight.size) return;
  const enabled = searchDraft.order.filter(id => searchDraft.providers[id].enabled);
  if (!enabled.length) {
    setSearchSettingsStatus('请先启用至少一家搜索服务，再执行全部测试。', true);
    return;
  }
  const tests = enabled.map(id => ({ id, config: searchProviderConfig(id) }));
  const freeSources = searchDraft.freeSources;
  searchTestsInFlight.add('__all__');
  syncSearchButtons();
  setSearchSettingsStatus(`正在按优先级测试 ${tests.length} 家已启用服务…`);
  let succeeded = 0;
  try {
    for (const { id, config } of tests) {
      if (await runSearchProviderTest(id, config, freeSources)) succeeded += 1;
    }
    const failed = tests.length - succeeded;
    setSearchSettingsStatus(
      failed
        ? `全部测试完成：${succeeded}/${tests.length} 家成功，${failed} 家失败；请查看各服务状态。`
        : `全部测试完成：${succeeded}/${tests.length} 家成功；各服务已发起一次真实请求。`,
      failed > 0,
    );
  } finally {
    searchTestsInFlight.delete('__all__');
    syncSearchButtons();
  }
}

searchTestAllButton.addEventListener('click', testAllSearchProviders);
searchSaveButton.addEventListener('click', () => {
  if (!searchDraft || searchTestsInFlight.size) return;
  try {
    store.setSearchConfig(searchDraft);
    syncSearchAvailability(store.hasEnabledSearchProvider());
    setSearchSettingsStatus('搜索设置已保存。');
  } catch (error) {
    setSearchSettingsStatus(`保存失败：${error.message || '请稍后重试'}`, true);
  }
});

const llmTabs = {
  model: { btn: byId('llmTabModel'), panel: byId('llmPanelModel') },
  search: { btn: byId('llmTabSearch'), panel: byId('llmPanelSearch') },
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
byId('llmCloseSearch')?.addEventListener('click', closeModals);

export function openLlmModal(tab = 'model') {
  editId = store.getActiveId();
  syncProfileSelect();
  syncRoutingSelects();
  fillLlmFields(store.getProfiles().find(p => p.id === editId));
  syncLlmStatus();
  if (llmTestStatus) { llmTestStatus.textContent = ''; llmTestStatus.classList.remove('err'); }
  renderApiUsagePanel(apiUsageBlock);
  renderSearchSettings();
  const activeTab = ['model', 'search', 'usage', 'backup'].includes(tab) ? tab : 'model';
  switchLlmTab(activeTab);
  llmOverlay.classList.add('open');
  if (activeTab === 'model') setTimeout(() => byId('llmBase').focus(), 120);
  if (activeTab === 'search') setTimeout(() => byId('searchFreeSources')?.focus(), 120);
}

export function openLlmTab(tab = 'model') {
  openLlmModal(tab);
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

// ---- 全站学习档案备份（严格不含模型配置、搜索服务配置、任务路由、WebDAV 连接等任何密钥与本机配置） ----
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
function isBackupRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function backupString(value, fallback = '', max = 4000) {
  return typeof value === 'string' ? value.slice(0, max) : fallback;
}
function backupStringList(value, max = 100) {
  return Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(0, max) : [];
}
function backupCount(value) {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}
function sanitizeTutorScorecard(value) {
  if (!isBackupRecord(value)) return null;
  const dimensions = Array.isArray(value.dimensions) ? value.dimensions.filter(isBackupRecord).slice(0, 6).map(dim => ({
    key: backupString(dim.key, '', 40),
    label: backupString(dim.label, '', 80),
    stars: Math.max(1, Math.min(5, Math.round(Number(dim.stars) || 1))),
    advice: backupString(dim.advice, '', 1000),
  })) : [];
  return {
    title: backupString(value.title, '费曼清晰度评分卡', 200),
    dimensions,
    summary: backupString(value.summary, '', 2000),
  };
}
function sanitizeTutorMessage(value) {
  if (!isBackupRecord(value) || !['user', 'tutor'].includes(value.role)) return null;
  const scorecard = sanitizeTutorScorecard(value.scorecard);
  const usage = isBackupRecord(value.usage) ? {
    prompt: backupCount(value.usage.prompt),
    completion: backupCount(value.usage.completion),
    total: backupCount(value.usage.total),
    estimated: value.usage.estimated === true,
  } : null;
  return {
    role: value.role,
    text: backupString(value.text, '', 200000),
    move: backupString(value.move, '', 40),
    badge: backupString(value.badge, '', 200),
    interrupted: value.interrupted === true,
    citationRefs: backupStringList(value.citationRefs, 50),
    scorecard,
    usage,
    ts: backupCount(value.ts),
  };
}
function sanitizeTutorSession(value) {
  if (!isBackupRecord(value) || typeof value.id !== 'string' || !value.id.trim()) return null;
  const goals = Array.isArray(value.goals) ? value.goals.filter(goal => isBackupRecord(goal)
    && typeof goal.id === 'string' && typeof goal.label === 'string').slice(0, 100).map(goal => ({
    id: goal.id.slice(0, 160),
    label: goal.label.slice(0, 500),
  })) : [];
  const draftImage = typeof value.draftImage === 'string'
    && value.draftImage.length <= 4_200_000
    && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value.draftImage) ? value.draftImage : '';
  return {
    id: value.id.slice(0, 160),
    scriptId: typeof value.scriptId === 'string' ? value.scriptId.slice(0, 160) : null,
    title: backupString(value.title, '自由课题', 500),
    topic: backupString(value.topic, '', 1000),
    material: backupString(value.material, '', 200000),
    question: backupString(value.question, '', 20000),
    hiddenAnswer: backupString(value.hiddenAnswer, '', 50000),
    courseName: backupString(value.courseName, '', 200),
    sourceModule: typeof value.sourceModule === 'string' ? value.sourceModule.slice(0, 200) : null,
    context: backupString(value.context, '', 200000),
    courseNote: isBackupRecord(value.courseNote) ? value.courseNote : null,
    feynman: value.feynman === true,
    draftImage,
    feynmanScore: sanitizeTutorScorecard(value.feynmanScore),
    goals,
    completedGoalIds: backupStringList(value.completedGoalIds, 100),
    messages: Array.isArray(value.messages) ? value.messages.map(sanitizeTutorMessage).filter(Boolean) : [],
    currentStageIndex: backupCount(value.currentStageIndex),
    hintLevel: backupCount(value.hintLevel),
    stuckCount: backupCount(value.stuckCount),
    createdAt: backupCount(value.createdAt),
    updatedAt: backupCount(value.updatedAt),
    _suggestedReplies: backupStringList(value._suggestedReplies, 20),
  };
}
function sanitizeTutorBackup(value) {
  if (!isBackupRecord(value) || (value.sessions !== undefined && !Array.isArray(value.sessions))) return null;
  const seen = new Set();
  const sessions = (Array.isArray(value.sessions) ? value.sessions : []).map(sanitizeTutorSession).filter(session => {
    if (!session || seen.has(session.id)) return false;
    seen.add(session.id);
    return true;
  });
  return {
    sessions,
    activeSessionId: typeof value.activeSessionId === 'string' && seen.has(value.activeSessionId)
      ? value.activeSessionId : (sessions[0]?.id || null),
    mode: ['free', 'feynman', 'demo'].includes(value.mode) ? value.mode : 'free',
    teachingStyle: ['balanced', 'rigorous', 'concise', 'analogy', 'socratic'].includes(value.teachingStyle) ? value.teachingStyle : 'balanced',
    guardNoSpoiler: value.guardNoSpoiler === true,
    theme: value.theme === 'light' ? 'light' : 'dark',
  };
}
async function applyBackupPayload(payload) {
  const data = { ...payload.data };
  const tutorState = sanitizeTutorBackup(data['tutor-module-state']);
  if (tutorState) data['tutor-module-state'] = tutorState;
  else delete data['tutor-module-state'];
  for (const key of BACKUP_KEYS) {
    if (data[key] !== undefined) localStorage.setItem(key, JSON.stringify(data[key]));
  }
  store.restoreExternalData(data);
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
const hub = { showView, currentView, closeSidebarOnMobile, openLlmModal, openLlmTab, closeModals, openCtx, closeCtx, downInside, ICONS };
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