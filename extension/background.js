import { buildExtensionCoursePayload, validateHubUrl } from './lib/bilibili-parser.js';

const IMPORT_TIMEOUT_MS = 8000;
const PERMISSION_IMPORT_TTL_MS = 120000;
const PENDING_PERMISSION_IMPORT_KEY = 'eshPendingPermissionImport';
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
  const materialPage = Number(Object.keys(payload.materials || {})[0]);
  const firstSelected = Number(Array.isArray(payload.selectedPages) ? payload.selectedPages[0] : 0);
  const currentPage = materialPage > 0 ? materialPage : (firstSelected > 0 ? firstSelected : 1);
  const material = payload.materials?.[currentPage];
  const clean = buildExtensionCoursePayload({
    meta: payload,
    currentPage,
    subtitleTrack: material ? { lan: '', lan_doc: '' } : null,
    srtText: material?.text,
  });
  const validPages = new Set(clean.pages.map((page) => page.page));
  clean.selectedPages = Array.isArray(payload.selectedPages)
    ? [...new Set(payload.selectedPages.map(Number).filter((page) => validPages.has(page)))]
    : [currentPage];
  if (!clean.selectedPages.length) clean.selectedPages = [currentPage];
  return clean;
}

async function openOrActivateHub(hubUrl) {
  const expectedOrigin = new URL(hubUrl).origin;
  const stored = await chrome.storage.local.get('eshHubTabId');
  if (Number.isInteger(stored.eshHubTabId)) {
    try {
      const tab = await chrome.tabs.get(stored.eshHubTabId);
      if (tab.id && tab.url) {
        try {
          if (new URL(tab.url).origin === expectedOrigin) {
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
  await chrome.storage.local.remove(['eshPendingImport', 'eshLastImportResult', PENDING_PERMISSION_IMPORT_KEY]);
  await chrome.storage.local.set({
    eshLastImportResult: { ok: true, message: '工作台已确认接收，临时载荷已清理。', bvid: payload.bvid },
  });
  return { ok: true, bvid: payload.bvid };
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
    if (!origins.includes(pending.originPattern)) return;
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
