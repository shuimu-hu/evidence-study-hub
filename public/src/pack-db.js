// pack-db.js — 资源包与知识库 IndexedDB 离线存储引擎（原生零依赖）
// 数据库 esh-packs-v1：packs / packBlobs / kbMeta / kbChunks(by_kbId)。
// 隐私模式、旧浏览器或 Node 环境无 IndexedDB 时整体降级为纯在线模式：
// 所有读取返回空值、写入返回 false，绝不抛未捕获异常阻断页面。

const DB_NAME = 'esh-packs-v1';
const DB_VERSION = 1;

let dbPromise = null;
let unavailable = false;

function hasIdb() {
  try { return typeof indexedDB !== 'undefined' && indexedDB !== null; } catch { return false; }
}

function openDb() {
  if (unavailable || !hasIdb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch { unavailable = true; resolve(null); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('packs')) db.createObjectStore('packs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('packBlobs')) db.createObjectStore('packBlobs', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('kbMeta')) db.createObjectStore('kbMeta', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kbChunks')) {
        const store = db.createObjectStore('kbChunks', { keyPath: 'id' });
        store.createIndex('by_kbId', 'kbId', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { try { db.close(); } catch { /* ignore */ } dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { unavailable = true; dbPromise = null; resolve(null); };
    req.onblocked = () => { /* 其他标签页占用旧版本：保持等待，不阻断 */ };
  });
  return dbPromise;
}

/** 单事务辅助：storeNames 内读写，fn(storeMap) 返回 IDBRequest 或 Promise；失败一律 resolve 兜底值 */
async function tx(storeNames, mode, fn, fallback) {
  const db = await openDb();
  if (!db) return fallback;
  return new Promise((resolve) => {
    let t;
    try { t = db.transaction(storeNames, mode); } catch { resolve(fallback); return; }
    const stores = {};
    for (const name of storeNames) stores[name] = t.objectStore(name);
    let result = fallback;
    t.oncomplete = () => resolve(result);
    t.onerror = () => resolve(fallback);
    t.onabort = () => resolve(fallback);
    try {
      const out = fn(stores);
      if (out && typeof out.then === 'function') out.then(v => { result = v; }, () => {});
      else if (out && typeof out.onsuccess !== 'undefined') out.onsuccess = () => { result = out.result ?? fallback; };
      else if (out !== undefined) result = out;
    } catch { try { t.abort(); } catch { /* ignore */ } resolve(fallback); }
  });
}

const reqResult = (req) => new Promise((resolve) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => resolve(undefined);
});

/** IndexedDB 是否可用（false = 纯在线模式） */
export async function available() { return !!(await openDb()); }

/* ---------------- 资源包元数据与离线分片 ---------------- */

export async function getBlob(key) {
  return (await tx(['packBlobs'], 'readonly', s => s.packBlobs.get(String(key)), null)) || null;
}

export async function putBlob(record) {
  if (!record || !record.key) return false;
  const sizeBytes = Number.isFinite(record.sizeBytes) ? record.sizeBytes : estimateBytes(record.data);
  const entry = { cachedAt: Date.now(), ...record, sizeBytes };
  return tx(['packBlobs'], 'readwrite', s => { s.packBlobs.put(entry); return true; }, false);
}

export async function deletePackBlobs(packId) {
  return tx(['packBlobs', 'packs'], 'readwrite', async (s) => {
    const all = await reqResult(s.packBlobs.getAll());
    for (const rec of all || []) {
      if (rec.packId === packId) s.packBlobs.delete(rec.key);
    }
    s.packs.delete(packId);
    return true;
  }, false);
}

export async function savePackMeta(meta) {
  if (!meta || !meta.id) return false;
  return tx(['packs'], 'readwrite', s => { s.packs.put(meta); return true; }, false);
}

export async function getPackMeta(id) {
  return (await tx(['packs'], 'readonly', s => s.packs.get(String(id)), null)) || null;
}

export async function listCachedPacks() {
  return (await tx(['packs'], 'readonly', s => s.packs.getAll(), [])) || [];
}

/** 清空全部题库/词库离线缓存（不动知识库） */
export async function clearAllPackBlobs() {
  return tx(['packBlobs', 'packs'], 'readwrite', (s) => {
    s.packBlobs.clear();
    s.packs.clear();
    return true;
  }, false);
}

/* ---------------- 知识库元信息与段落切片 ---------------- */

export async function listKbs() {
  return (await tx(['kbMeta'], 'readonly', s => s.kbMeta.getAll(), [])) || [];
}

export async function getKbMeta(id) {
  return (await tx(['kbMeta'], 'readonly', s => s.kbMeta.get(String(id)), null)) || null;
}

export async function saveKbMeta(meta) {
  if (!meta || !meta.id) return false;
  return tx(['kbMeta'], 'readwrite', s => { s.kbMeta.put(meta); return true; }, false);
}

export async function replaceKbChunks(kbId, chunks) {
  if (!kbId || !Array.isArray(chunks)) return false;
  return tx(['kbChunks'], 'readwrite', async (s) => {
    await deleteChunksOf(s.kbChunks, kbId);
    chunks.forEach((c, i) => {
      if (!c || !String(c.text || '').trim()) return;
      s.kbChunks.put({
        id: String(c.id || `${kbId}-${i}`),
        kbId,
        title: String(c.title || ''),
        text: String(c.text),
        source: String(c.source || ''),
        loc: String(c.loc || ''),
      });
    });
    return true;
  }, false);
}

export async function getKbChunks(kbId) {
  return (await tx(['kbChunks'], 'readonly', s => {
    const idx = s.kbChunks.index('by_kbId');
    return idx.getAll(IDBKeyRange.only(String(kbId)));
  }, [])) || [];
}

export async function deleteKb(kbId) {
  return tx(['kbMeta', 'kbChunks'], 'readwrite', async (s) => {
    await deleteChunksOf(s.kbChunks, kbId);
    s.kbMeta.delete(kbId);
    return true;
  }, false);
}

/** 释放远端知识库离线副本（保留元信息，回退在线按需检索） */
export async function clearKbOfflineChunks(kbId) {
  return tx(['kbChunks'], 'readwrite', s => deleteChunksOf(s.kbChunks, kbId), false);
}

function deleteChunksOf(store, kbId) {
  return new Promise((resolve) => {
    const req = store.index('by_kbId').openKeyCursor(IDBKeyRange.only(String(kbId)));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      store.delete(cursor.primaryKey);
      cursor.continue();
    };
    req.onerror = () => resolve();
  });
}

/* ---------------- 空间统计与持久化 ---------------- */

function estimateBytes(data) {
  try {
    if (typeof data === 'string') return new TextEncoder().encode(data).length;
    return new TextEncoder().encode(JSON.stringify(data ?? null)).length;
  } catch { return 0; }
}

/** 本库估算占用 + 浏览器整体 storage.estimate（不可用时对应字段为 null） */
export async function getStorageStats() {
  const [blobs, chunks] = await Promise.all([
    tx(['packBlobs'], 'readonly', s => s.packBlobs.getAll(), []),
    tx(['kbChunks'], 'readonly', s => s.kbChunks.getAll(), []),
  ]);
  let packBytes = 0, kbBytes = 0;
  for (const b of blobs || []) packBytes += b.sizeBytes || estimateBytes(b.data);
  for (const c of chunks || []) kbBytes += estimateBytes(c.text) + estimateBytes(c.title) + estimateBytes(c.source);
  let estimate = null, persisted = null;
  try {
    if (navigator.storage?.estimate) {
      const e = await navigator.storage.estimate();
      estimate = { usage: e.usage ?? null, quota: e.quota ?? null };
    }
    if (navigator.storage?.persisted) persisted = await navigator.storage.persisted();
  } catch { /* 隐私模式等场景静默跳过 */ }
  return {
    available: await available(),
    packBytes, kbBytes, totalBytes: packBytes + kbBytes,
    blobCount: (blobs || []).length, chunkCount: (chunks || []).length,
    estimate, persisted,
  };
}

/** 首次点击「下载离线」时静默请求持久化存储，失败不打扰用户 */
export async function requestPersistentStorage() {
  try { return navigator.storage?.persist ? await navigator.storage.persist() : false; } catch { return false; }
}