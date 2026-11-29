import { buildExtensionCoursePayload, validateHubUrl } from './lib/bilibili-parser.js';

const IMPORT_TIMEOUT_MS = 8000;
const PERMISSION_IMPORT_TTL_MS = 120000;
const PENDING_PERMISSION_IMPORT_KEY = 'eshPendingPermissionImport';
const IMPORT_DEDUPE_MS = 3000;
const importInFlight = new Map();
let permissionImportInFlight = false;

function inspectHubPage() {
  return {
    origin: window.location.origin,
    ready: document.readyState !== 'loading',
  };
}

function dispatchCourseImport(payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, ack) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      if (error) reject(error);
      else resolve(ack);
    };
    const onMessage = (event) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data = event.data;
      if (!data || data.type !== 'ESH_EXTENSION_COURSE_IMPORT_ACK') return;
      if (data.ok !== false && data.bvid !== payload.bvid) return;
      finish(null, data);
    };
    const timer = window.setTimeout(
      () => finish(new Error('等待工作台回执超时（8 秒），请确认工作台已支持扩展桥接协议')),
      Math.max(1, timeoutMs),
    );
    window.addEventListener('message', onMessage);
    window.postMessage({ type: 'ESH_EXTENSION_COURSE_IMPORT', payload }, window.location.origin);
  });
}

function sanitizePayload(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('导入载荷无效');
  const materialPage = Object.keys(payload.materials || {}).map(Number).find((page) => Number.isSafeInteger(page) && page > 0);
  const firstSelected = Number(Array.isArray(payload.selectedPages) ? payload.selectedPages[0] : 0);
  const currentPage = materialPage > 0 ? materialPage : (firstSelected > 0 ? firstSelected : 1);
  return buildExtensionCoursePayload({
    meta: payload,
    currentPage,
    materials: payload.materials,
    selectedPages: payload.selectedPages,
  });
}

function importResultMessage(payload) {
  const selectedPages = Array.isArray(payload.selectedPages) ? payload.selectedPages : [];
  const subtitleCount = selectedPages.filter((page) => typeof payload.materials?.[page]?.text === 'string').length;
  return `已送入工作台：共 ${selectedPages.length} 个分 P（其中 ${subtitleCount} 个含逐字字幕、${selectedPages.length - subtitleCount} 个为目录）。`;
}

async function openOrActivateHub(hubUrl) {
  const expectedUrl = new URL(hubUrl);
  const normalizePath = (url) => url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : '/';
  const expectedPath = normalizePath(expectedUrl);
  const stored = await chrome.storage.local.get('eshHubTabId');
  if (Number.isInteger(stored.eshHubTabId)) {
    try {
      const tab = await chrome.tabs.get(stored.eshHubTabId);
      if (tab.id && tab.url) {
        try {
          const tabUrl = new URL(tab.url);
          if (tabUrl.origin === expectedUrl.origin && normalizePath(tabUrl) === expectedPath) {
            await chrome.tabs.update(tab.id, { active: true });
            return tab.id;
          }
        } catch {
          await chrome.storage.local.remove('eshHubTabId');
        }
      }
    } catch {
      await chrome.storage.local.remove('eshHubTabId');
    }
  }
  const tab = await chrome.tabs.create({ url: hubUrl, active: true });
  await chrome.storage.local.set({ eshHubTabId: tab.id });
  return tab.id;
}

async function waitUntilInjected(tabId, expectedOrigin, deadline) {
  let permissionError = '';
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete') {
      try {
        const [result] = await chrome.scripting.executeScript({
          target: { tabId },
          func: inspectHubPage,
        });
        const page = result?.result;
        if (page?.origin !== expectedOrigin) throw new Error('工作台标签页地址与配置不一致，请重新点击导入');
        if (page.ready) return;
      } catch (error) {
        if (/address|地址|origin|不一致/.test(error.message || '')) throw error;
        permissionError = error.message || 'Chrome 拒绝注入工作台页面';
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(permissionError || '工作台页面加载超时');
}

async function importCourse(message) {
  const hubUrl = validateHubUrl(message.hubUrl);
  const payload = sanitizePayload(message.payload);
  const key = `${new URL(hubUrl).origin}\n${payload.bvid}`;
  const now = Date.now();
  for (const [existingKey, entry] of importInFlight) {
    if (entry.completedAt !== null && now - entry.completedAt >= IMPORT_DEDUPE_MS) importInFlight.delete(existingKey);
  }
  const existing = importInFlight.get(key);
  if (existing && (existing.completedAt === null || now - existing.completedAt < IMPORT_DEDUPE_MS)) return existing.promise;
  const entry = { completedAt: null, promise: null };
  entry.promise = runCourseImport(hubUrl, payload).finally(() => {
    entry.completedAt = Date.now();
  });
  importInFlight.set(key, entry);
  return entry.promise;
}

async function runCourseImport(hubUrl, payload) {
  await chrome.storage.local.remove(PENDING_PERMISSION_IMPORT_KEY);
  await chrome.storage.local.set({
    eshPendingImport: { payload, hubUrl, createdAt: Date.now() },
  });
  const deadline = Date.now() + IMPORT_TIMEOUT_MS;
  const tabId = await openOrActivateHub(hubUrl);
  const expectedOrigin = new URL(hubUrl).origin;
  await waitUntilInjected(tabId, expectedOrigin, deadline);
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: dispatchCourseImport,
    args: [payload, Math.max(1, deadline - Date.now())],
  });
  const ack = result?.result;
  if (!ack || ack.ok !== true || ack.bvid !== payload.bvid) {
    const error = typeof ack?.error === 'string' ? ack.error : (typeof ack?.message === 'string' ? ack.message : '');
    throw new Error(error || '工作台回执无效');
  }
  const resultMessage = importResultMessage(payload);
  await chrome.storage.local.remove(['eshPendingImport', 'eshLastImportResult', PENDING_PERMISSION_IMPORT_KEY]);
  await chrome.storage.local.set({
    eshLastImportResult: { ok: true, message: resultMessage, bvid: payload.bvid },
  });
  return { ok: true, bvid: payload.bvid, message: resultMessage };
}

async function getPendingPermissionImport() {
  const stored = await chrome.storage.local.get(PENDING_PERMISSION_IMPORT_KEY);
  return stored[PENDING_PERMISSION_IMPORT_KEY] || null;
}

async function takePendingPermissionImport() {
  const pending = await getPendingPermissionImport();
  if (pending) await chrome.storage.local.remove(PENDING_PERMISSION_IMPORT_KEY);
  return pending;
}

async function recordImportFailure(error) {
  const text = error.message || '导入失败';
  await chrome.storage.local.set({
    eshLastImportResult: { ok: false, message: text },
  });
  return { ok: false, error: text };
}

chrome.permissions.onAdded.addListener((permissions) => {
  if (permissionImportInFlight) return;
  permissionImportInFlight = true;
  void (async () => {
    const pending = await getPendingPermissionImport();
    if (!pending || Date.now() - pending.createdAt > PERMISSION_IMPORT_TTL_MS) return;
    const origins = Array.isArray(permissions?.origins) ? permissions.origins : [];
    const originPattern = pending.originPattern || `${new URL(pending.hubUrl).origin}/*`;
    if (!origins.includes(originPattern)) return;
    await chrome.storage.local.remove(PENDING_PERMISSION_IMPORT_KEY);
    await importCourse(pending);
  })().catch(recordImportFailure).finally(() => {
    permissionImportInFlight = false;
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'ESH_EXTENSION_IMPORT_COURSE') return false;
  if (!message.permissionImport) {
    importCourse(message)
      .then(sendResponse)
      .catch((error) => recordImportFailure(error).then(sendResponse));
    return true;
  }
  if (permissionImportInFlight) {
    sendResponse({ ok: true, continuedInBackground: true });
    return true;
  }
  permissionImportInFlight = true;
  void (async () => {
    const pending = await takePendingPermissionImport();
    if (!pending) return { ok: true, continuedInBackground: true };
    return importCourse(pending);
  })().then(sendResponse).catch(recordImportFailure).finally(() => {
    permissionImportInFlight = false;
  });
  return true;
});
