import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  MAX_COURSE_PAGES,
  MAX_PAYLOAD_BYTES,
  MAX_SUBTITLE_FILES,
  MAX_TOTAL_SUBTITLE_BYTES,
  buildExtensionCoursePayload,
  extractBvidFromUrl,
  extractPageFromUrl,
  formatSrtTime,
  pickBestSubtitleTrack,
  subtitleBodyToSrt,
  validateHubUrl,
} from '../extension/lib/bilibili-parser.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = path.join(root, 'extension');
const localStorageData = new Map();
globalThis.localStorage = {
  getItem: (key) => localStorageData.get(key) ?? null,
  setItem: (key, value) => { localStorageData.set(key, String(value)); },
  removeItem: (key) => { localStorageData.delete(key); },
};

function normalizeNewlines(source) {
  return source.replace(/\r\n?/g, '\n');
}

async function listJavaScriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listJavaScriptFiles(fullPath));
    else if (entry.name.endsWith('.js')) files.push(fullPath);
  }
  return files;
}

async function loadBackgroundFunctions({ window = {}, chrome = {} } = {}) {
  const source = normalizeNewlines(await readFile(path.join(extensionDir, 'background.js'), 'utf8'));
  const context = vm.createContext({
    URL,
    TextEncoder,
    buildExtensionCoursePayload,
    validateHubUrl,
    setTimeout,
    clearTimeout,
    window,
    chrome: {
      runtime: { onMessage: { addListener() {} } },
      permissions: { onAdded: { addListener() {} }, contains: async () => false },
      ...chrome,
    },
  });
  vm.runInContext(source.replace(/^import[^\n]+\n/, ''), context);
  return vm.runInContext('({ dispatchCourseImport, openOrActivateHub, importCourse, sanitizePayload })', context);
}

async function createBackgroundHarness({ ack = { ok: true, bvid: 'BV1xx411c7mD' } } = {}) {
  const state = new Map();
  const injections = [];
  const removals = [];
  let addedListener;
  let messageListener;
  const chrome = {
    permissions: {
      onAdded: { addListener: (listener) => { addedListener = listener; } },
      contains: async () => false,
    },
    runtime: { onMessage: { addListener: (listener) => { messageListener = listener; } } },
    storage: {
      local: {
        get: async (keys) => {
          const names = typeof keys === 'string' ? [keys] : keys;
          return Object.fromEntries(names.map((key) => [key, state.get(key)]));
        },
        set: async (values) => {
          for (const [key, value] of Object.entries(values)) state.set(key, value);
        },
        remove: async (keys) => {
          for (const key of typeof keys === 'string' ? [keys] : keys) {
            removals.push(key);
            state.delete(key);
          }
        },
      },
    },
    tabs: {
      get: async () => ({ id: 7, url: 'http://127.0.0.1:8787', status: 'complete' }),
      update: async () => {},
      create: async () => ({ id: 7 }),
    },
    scripting: {
      executeScript: async ({ func, args }) => {
        if (func.name === 'inspectHubPage') return [{ result: { origin: 'http://127.0.0.1:8787', ready: true } }];
        injections.push(args[0]);
        return [{ result: ack }];
      },
    },
  };
  const background = await loadBackgroundFunctions({ chrome });
  return {
    ...background,
    chrome,
    state,
    injections,
    removals,
    onAdded: (origins) => addedListener({ origins }),
    onMessage: (message) => new Promise((resolve) => messageListener(message, {}, resolve)),
  };
}

async function createPermissionResumeHarness() {
  const state = new Map();
  const injections = [];
  const requests = [];
  const results = [];
  const openedTabs = [];
  let addedListener;
  let batchReads = 0;
  let popupClosed = false;
  const storage = {
    local: {
      get: async (keys) => {
        const names = typeof keys === 'string' ? [keys] : keys;
        return Object.fromEntries(names.map((key) => [key, state.get(key)]));
      },
      set: async (values) => {
        for (const [key, value] of Object.entries(values)) state.set(key, value);
      },
      remove: async (keys) => {
        for (const key of typeof keys === 'string' ? [keys] : keys) state.delete(key);
      },
    },
  };
  const chrome = {
    permissions: {
      onAdded: { addListener: (listener) => { addedListener = listener; } },
      contains: async () => false,
    },
    runtime: { onMessage: { addListener() {} } },
    storage,
    tabs: {
      get: async () => ({ id: 7, url: 'http://127.0.0.1:8787', status: 'complete' }),
      update: async () => {},
      create: async (options) => {
        openedTabs.push(options);
        return { id: 7 };
      },
    },
    scripting: {
      executeScript: async ({ func, args }) => {
        if (func.name === 'inspectHubPage') return [{ result: { origin: 'http://127.0.0.1:8787', ready: true } }];
        injections.push(args[0]);
        return [{ result: { ok: true, bvid: args[0].bvid } }];
      },
    },
  };
  await loadBackgroundFunctions({ chrome });
  const source = normalizeNewlines(await readFile(path.join(extensionDir, 'popup.js'), 'utf8'));
  const importSource = source.slice(source.indexOf('async function importCourse()'), source.indexOf('async function saveHubUrl()'));
  const popupState = {
    busy: false,
    collection: { currentPage: 1, meta: sampleMeta() },
    pageSubtitles: new Map([[1, { page: 1, ext: 'srt', text: '1\n00:00:00,000 --> 00:00:01,000\n当前分P' }]]),
    batchRunning: false,
    cancelBatch: false,
    cancelBatchResolver: null,
  };
  const context = vm.createContext({
    URL,
    state: popupState,
    elements: { hubUrl: { value: 'http://127.0.0.1:8787', focus() {} } },
    document: { querySelector: () => ({ value: 'current' }) },
    buildExtensionCoursePayload,
    validateHubUrl,
    selectedImportPages: () => [1],
    readSelectedPageSubtitles: async () => { batchReads += 1; },
    formatImportSummary: () => '当前分P',
    setBusy() {},
    setResult: (message, kind) => results.push({ message, kind }),
    chrome: {
      storage,
      permissions: {
        request: (options) => {
          requests.push({ origins: Array.from(options.origins), pending: state.get('eshPendingPermissionImport') });
          popupClosed = true;
          addedListener({ origins: options.origins });
          return new Promise(() => {});
        },
      },
      runtime: {
        sendMessage: async () => { throw new Error('弹窗关闭后不应继续发送消息'); },
      },
    },
  });
  vm.runInContext(`${importSource}\nglobalThis.importCourse = importCourse;`, context);
  return {
    state,
    injections,
    requests,
    results,
    openedTabs,
    importCourse: () => context.importCourse(),
    isPopupClosed: () => popupClosed,
    getBatchReads: () => batchReads,
  };
}

async function waitFor(check) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(check(), '等待后台操作超时');
}

async function createPopupBatchHarness({ autoDelay = false, failingCids = [], hangingCids = [], currentPage = 1 } = {}) {
  const source = normalizeNewlines(await readFile(path.join(extensionDir, 'popup.js'), 'utf8'));
  const batchSource = source.slice(
    source.indexOf('function waitForBatchInterval()'),
    source.indexOf('function formatImportSummary('),
  );
  const pages = Array.from({ length: 20 }, (_, index) => ({
    page: index + 1,
    cid: 101 + index,
    part: `第${index + 1}P`,
  }));
  const state = {
    tabId: 7,
    collection: { currentPage, meta: { bvid: 'BV1xx411c7mD', pages } },
    pageSubtitles: new Map([[currentPage, { page: currentPage, ext: 'srt', text: '当前分 P' }]]),
    batchRunning: false,
    cancelBatch: false,
    cancelBatchResolver: null,
    cancelDelay: null,
  };
  const calls = [];
  const delays = [];
  const notices = [];
  const elements = { batchProgress: { hidden: true, max: 0, value: 0 } };
  const context = vm.createContext({
    BATCH_PAGE_LIMIT: 15,
    BATCH_INTERVAL_MS: 400,
    BATCH_CANCELLED: Symbol('batch-cancelled'),
    state,
    elements,
    pickBestSubtitleTrack,
    subtitleBodyToSrt,
    collectBilibiliPageSubtitle() {},
    setBusy() {},
    setNotice: (title, text, kind = '') => {
      notices.push({ title, text, kind });
      elements.batchProgress.hidden = true;
    },
    window: {
      setTimeout: (callback, ms) => {
        const timer = { callback, ms, cleared: false };
        delays.push(timer);
        if (autoDelay) queueMicrotask(callback);
        return timer;
      },
      clearTimeout: (timer) => { timer.cleared = true; },
    },
    chrome: {
      scripting: {
        executeScript: async ({ args }) => {
          const cid = Number(args[1]);
          calls.push(cid);
          if (hangingCids.includes(cid)) return new Promise(() => {});
          if (failingCids.includes(cid)) throw new Error('受限');
          const page = pages.find((item) => item.cid === cid);
          return [{
            result: {
              subtitleTrack: { lan: 'zh-CN' },
              subtitleBody: [{ from: 0, to: 1, content: `第${page.page}P字幕` }],
            },
          }];
        },
      },
    },
  });
  vm.runInContext(batchSource, context);
  return {
    state,
    calls,
    delays,
    notices,
    elements,
    ...vm.runInContext('({ readSelectedPageSubtitles, stopBatchReading })', context),
  };
}

function sampleMeta(overrides = {}) {
  return {
    bvid: 'BV1xx411c7mD',
    title: '高等数学 · 极限与连续',
    owner: '宋浩老师',
    desc: '公开课程简介',
    duration: 690,
    url: 'https://www.bilibili.com/video/BV1xx411c7mD',
    pages: [
      { page: 1, cid: 101, part: '第一讲', duration: 210 },
      { page: 2, cid: 102, part: '1、极限与连续', duration: 220 },
      { page: 3, cid: 103, part: '第二讲', duration: 260 },
    ],
    ...overrides,
  };
}

test('manifest 是合法 MV3，权限与主机范围严格最小化', async () => {
  const raw = await readFile(path.join(extensionDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(raw);
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, '循证学习工作台 · 网课收课助手');
  assert.deepEqual(manifest.permissions, ['activeTab', 'storage', 'scripting']);
  assert.deepEqual(manifest.host_permissions, [
    'https://www.bilibili.com/*',
    'https://m.bilibili.com/*',
  ]);
  assert.deepEqual(manifest.optional_host_permissions, ['http://127.0.0.1/*', 'http://localhost/*', 'https://*/*']);
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.doesNotMatch(raw, /<all_urls>/i);
});

test('扩展所有 JS 零危险 HTML API、零 document.cookie、零 eval，文本文件零 all_urls', async () => {
  const files = await listJavaScriptFiles(extensionDir);
  assert.ok(files.length >= 3);
  for (const file of files) {
    const source = normalizeNewlines(await readFile(file, 'utf8'));
    assert.doesNotMatch(source, /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/i, `${path.relative(root, file)} 不得使用危险 HTML API`);
    assert.doesNotMatch(source, /\bdocument\s*\.\s*cookie\b/i, `${path.relative(root, file)} 不得读取 Cookie`);
    assert.doesNotMatch(source, /\beval\s*\(/i, `${path.relative(root, file)} 不得使用 eval`);
    assert.doesNotMatch(source, /\bnew\s+Function\s*\(/i, `${path.relative(root, file)} 不得使用 Function 构造器`);
  }
  for (const name of ['manifest.json', 'popup.html', 'popup.css']) {
    const source = await readFile(path.join(extensionDir, name), 'utf8');
    assert.doesNotMatch(source, /<all_urls>/i, `${name} 不得使用 <all_urls>`);
  }
});

test('弹窗使用 ES 模块、默认批量字幕选项与两个指定操作按钮', async () => {
  const html = normalizeNewlines(await readFile(path.join(extensionDir, 'popup.html'), 'utf8'));
  assert.match(html, /<script type="module" src="popup\.js"><\/script>/);
  assert.match(html, /一键送入循证学习工作台/);
  assert.match(html, /下载当前分 P 字幕 \(\.srt\)/);
  assert.match(html, /<input id="batchSubtitle" type="checkbox" checked\s*\/>/);
  assert.match(html, /同时批量读取各分 P 可见字幕（最多前 15 集，每集间隔 400ms 防限流）/);
  assert.match(html, /<progress id="batchProgress"/);
  assert.match(html, /<button id="cancelButton"[^>]*hidden>停止读取并导入已读内容<\/button>/);
  assert.match(html, /value="http:\/\/127\.0\.0\.1:8787"/);
});

test('分 P 标题自然换行且隐私文案明确不读取或发送登录凭证', async () => {
  const [html, css] = await Promise.all([
    readFile(path.join(extensionDir, 'popup.html'), 'utf8'),
    readFile(path.join(extensionDir, 'popup.css'), 'utf8'),
  ]);
  assert.match(css, /\.page-summary strong[^}]*overflow-wrap: anywhere/);
  assert.doesNotMatch(css, /\.page-summary strong[^}]*text-overflow: ellipsis/);
  assert.doesNotMatch(css, /\.page-summary strong[^}]*white-space: nowrap/);
  assert.match(html, /仅在你点击时通过浏览器当前 B 站会话读取官方\/AI 字幕；扩展绝不读取 document\.cookie，也绝不向工作台或任何第三方发送 Cookie 或登录凭证/);
});

test('注入函数不依赖弹窗模块外层标识符，并可独立选择 zh-CN 字幕', async () => {
  const source = normalizeNewlines(await readFile(path.join(extensionDir, 'popup.js'), 'utf8'));
  const match = source.match(/async function collectBilibiliPageData\(\) \{[\s\S]*?\n\}(?=\n\nfunction safeFilenamePart)/);
  assert.ok(match, '未找到注入函数');
  assert.match(match[0], /const allowedHost = subtitleUrl\.hostname\.endsWith\('\.hdslb\.com'\)/);
  assert.doesNotMatch(match[0], /subtitleUrl\.hostname === 'bilibili\.com'/);
  for (const identifier of ['buildExtensionCoursePayload', 'extractBvidFromUrl', 'pickBestSubtitleTrack', 'subtitleBodyToSrt', 'validateHubUrl']) {
    assert.doesNotMatch(match[0], new RegExp(`\\b${identifier}\\b`), `注入函数不得引用外层 ${identifier}`);
  }
  const bvid = 'BV1xx411c7mD';
  const fetchCalls = [];
  const tracks = [
    { lan: 'en', lan_doc: 'English', subtitle_url: 'https://api.bilibili.com/en' },
    { lan: 'ai-zh', lan_doc: 'AI 中文', subtitle_url: 'https://api.bilibili.com/ai' },
    { lan: 'zh-CN', lan_doc: '中文（简体）', subtitle_url: 'https://i0.hdslb.com/cn.json' },
  ];
  const context = vm.createContext({
    URL,
    window: {
      __INITIAL_STATE__: {
        p: 1,
        videoData: { bvid, title: '测试课程', duration: 2, pages: [{ page: 1, cid: 101, part: '第一讲', duration: 2 }] },
      },
    },
    location: { pathname: `/video/${bvid}`, href: `https://www.bilibili.com/video/${bvid}?p=2` },
    document: { title: '测试课程' },
    fetch: async (input, init) => {
      const url = String(input);
      fetchCalls.push({ url, redirect: init?.redirect });
      if (url.includes('/x/web-interface/view')) {
        return {
          ok: true,
          url,
          json: async () => ({
            code: 0,
            data: {
              bvid,
              title: '测试课程',
              duration: 2,
              aid: 1,
              pages: [
                { page: 1, cid: 101, part: '第一讲', duration: 2 },
                { page: 2, cid: 102, part: '第二讲', duration: 2 },
              ],
            },
          }),
        };
      }
      if (url.includes('/x/player/v2')) {
        return { ok: true, url, json: async () => ({ code: 0, data: { subtitle: { subtitles: tracks } } }) };
      }
      if (url.includes('/cn')) {
        return { ok: true, url, json: async () => [{ from: 0, to: 1, content: '中文字幕' }] };
      }
      throw new Error(`未预期的字幕请求：${url}`);
    },
  });
  vm.runInContext(`${match[0]}\nglobalThis.collect = collectBilibiliPageData;`, context);
  const result = await context.collect();
  assert.equal(result.subtitleTrack.lan, 'zh-CN');
  assert.deepEqual(result.subtitleBody, [{ from: 0, to: 1, content: '中文字幕' }]);
  assert.equal(result.currentPage, 2);
  assert.equal(fetchCalls.length, 4);
  assert.equal(new URL(fetchCalls[1].url).searchParams.get('cid'), '102');
  assert.ok(fetchCalls.every((call) => call.redirect === 'error'));
});

test('?p=201 从完整 view 目录定位真实 cid 并保留前 199 集加当前集', async () => {
  const source = normalizeNewlines(await readFile(path.join(extensionDir, 'popup.js'), 'utf8'));
  const match = source.match(/async function collectBilibiliPageData\(\) \{[\s\S]*?\n\}(?=\n\nfunction safeFilenamePart)/);
  assert.ok(match, '未找到注入函数');
  const bvid = 'BV1xx411c7mD';
  const pages = Array.from({ length: 250 }, (_, index) => ({
    page: index + 1,
    cid: 1000 + index,
    part: `第${index + 1}讲`,
    duration: 60,
  }));
  const playerCalls = [];
  const context = vm.createContext({
    URL,
    window: { __INITIAL_STATE__: { p: 1, videoData: { bvid, pages: pages.slice(0, 1) } } },
    location: { pathname: `/video/${bvid}`, href: `https://www.bilibili.com/video/${bvid}?p=201` },
    document: { title: '测试课程' },
    fetch: async (input, init) => {
      const url = String(input);
      if (url.includes('/x/web-interface/view')) {
        return { ok: true, url, json: async () => ({ code: 0, data: { bvid, title: '测试课程', pages } }) };
      }
      if (url.includes('/x/player/')) {
        playerCalls.push(new URL(url));
        return {
          ok: true,
          url,
          json: async () => ({
            code: 0,
            data: { subtitle: { subtitles: [{ lan: 'zh-CN', subtitle_url: 'https://i0.hdslb.com/201.json' }] } },
          }),
        };
      }
      if (url === 'https://i0.hdslb.com/201.json') {
        return { ok: true, url, json: async () => [{ from: 0, to: 1, content: '第201集字幕' }] };
      }
      throw new Error(`未预期的请求：${url}`);
    },
  });
  vm.runInContext(`${match[0]}\nglobalThis.collect = collectBilibiliPageData;`, context);
  const result = await context.collect();
  assert.equal(result.currentPage, 201);
  assert.equal(result.meta.pages.length, 200);
  assert.equal(result.meta.pages[0].page, 1);
  assert.equal(result.meta.pages[198].page, 199);
  assert.equal(result.meta.pages[199].page, 201);
  assert.equal(result.meta.pages[199].cid, 1200);
  assert.equal(result.meta.pages[199].part, '第201讲');
  assert.equal(result.meta.pages[199].duration, 60);
  assert.equal(result.meta.pages.some(page => page.page === 200), false);
  assert.equal(playerCalls.length, 1);
  assert.equal(playerCalls[0].searchParams.get('cid'), '1200');
  assert.deepEqual(result.subtitleBody, [{ from: 0, to: 1, content: '第201集字幕' }]);
});

test('批量分 P 注入函数回退 v2、选择中文轨道且只读取 hdslb.com 字幕', async () => {
  const source = normalizeNewlines(await readFile(path.join(extensionDir, 'popup.js'), 'utf8'));
  const match = source.match(/async function collectBilibiliPageSubtitle\(bvid, cid\) \{[\s\S]*?\n\}(?=\n\nfunction safeFilenamePart)/);
  assert.ok(match, '未找到批量分 P 注入函数');
  for (const identifier of ['pickBestSubtitleTrack', 'subtitleBodyToSrt', 'buildExtensionCoursePayload']) {
    assert.doesNotMatch(match[0], new RegExp(`\\b${identifier}\\b`), `注入函数不得引用外层 ${identifier}`);
  }
  const calls = [];
  const tracks = [
    { lan: 'en', lan_doc: 'English', subtitle_url: 'https://i0.hdslb.com/en.json' },
    { lan: 'ai-zh', lan_doc: 'AI 中文', subtitle_url: 'https://i0.hdslb.com/ai.json' },
    { lan: 'zh-CN', lan_doc: '中文（简体）', subtitle_url: 'https://i0.hdslb.com/cn.json' },
  ];
  const context = vm.createContext({
    URL,
    fetch: async (input, init) => {
      const url = String(input);
      calls.push({ url, credentials: init?.credentials, redirect: init?.redirect });
      if (url.includes('/x/player/wbi/v2')) return { ok: false, status: 412 };
      if (url.includes('/x/player/v2')) {
        return { ok: true, json: async () => ({ code: 0, data: { subtitle: { subtitles: tracks } } }) };
      }
      if (url === 'https://i0.hdslb.com/cn.json') {
        return { ok: true, json: async () => ({ body: [{ from: 0, to: 1, content: '中文字幕' }] }) };
      }
      throw new Error(`未预期的字幕请求：${url}`);
    },
  });
  vm.runInContext(`${match[0]}\nglobalThis.collect = collectBilibiliPageSubtitle;`, context);
  const result = await context.collect('BV1xx411c7mD', 102);
  assert.equal(result.subtitleTrack.lan, 'zh-CN');
  assert.deepEqual(result.subtitleBody, [{ from: 0, to: 1, content: '中文字幕' }]);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((call) => call.redirect === 'error'));
  assert.equal(new URL(calls[0].url).searchParams.get('bvid'), 'BV1xx411c7mD');
  assert.equal(new URL(calls[0].url).searchParams.get('cid'), '102');
  assert.equal(calls[0].credentials, 'include');
  assert.equal(new URL(calls[1].url).searchParams.get('cid'), '102');
  assert.equal(calls[2].credentials, 'omit');

  const unsafeContext = vm.createContext({
    URL,
    fetch: async (input) => {
      const url = String(input);
      if (url.includes('/x/player/wbi/v2')) {
        return {
          ok: true,
          json: async () => ({
            code: 0,
            data: { subtitle: { subtitles: [{ lan: 'zh-CN', subtitle_url: 'https://evil.example/cn.json' }] } },
          }),
        };
      }
      throw new Error('不应请求不受信任的字幕域名');
    },
  });
  vm.runInContext(`${match[0]}\nglobalThis.collect = collectBilibiliPageSubtitle;`, unsafeContext);
  await assert.rejects(unsafeContext.collect('BV1xx411c7mD', 102), /字幕地址不受信任/);

  const redirectedContext = vm.createContext({
    URL,
    fetch: async (input) => {
      const url = String(input);
      if (url.includes('/x/player/wbi/v2')) {
        return {
          ok: true,
          url,
          json: async () => ({
            code: 0,
            data: { subtitle: { subtitles: [{ lan: 'zh-CN', subtitle_url: 'https://i0.hdslb.com/cn.json' }] } },
          }),
        };
      }
      if (url === 'https://i0.hdslb.com/cn.json') {
        return { ok: true, url: 'https://evil.example/redirected.json', json: async () => ({ body: [] }) };
      }
      throw new Error(`未预期的字幕请求：${url}`);
    },
  });
  vm.runInContext(`${match[0]}\nglobalThis.collect = collectBilibiliPageSubtitle;`, redirectedContext);
  await assert.rejects(redirectedContext.collect('BV1xx411c7mD', 102), /字幕返回地址不受信任/);
});

test('popup 的字幕与目录 fetch 全部显式禁止重定向', async () => {
  const source = normalizeNewlines(await readFile(path.join(extensionDir, 'popup.js'), 'utf8'));
  const fetchCalls = source.match(/\bfetch\s*\(/g) || [];
  const redirectErrors = source.match(/redirect: 'error'/g) || [];
  assert.equal(fetchCalls.length, 5);
  assert.equal(redirectErrors.length, fetchCalls.length);
  assert.match(source, /new URL\(response\.url \|\| String\(requestUrl\)\)/);
  assert.match(source, /new URL\(subtitleResponse\.url \|\| subtitleUrl\.href\)/);
  assert.match(source, /new URL\(response\.url \|\| subtitleUrl\.href\)/);
});

test('批量读取复用当前分 P、最多 15 集、顺序请求且每次间隔 400ms', async () => {
  const harness = await createPopupBatchHarness({ autoDelay: true });
  await harness.readSelectedPageSubtitles(harness.state.collection.meta.pages.map((page) => page.page));
  assert.deepEqual(harness.calls, Array.from({ length: 14 }, (_, index) => 102 + index));
  assert.equal(harness.delays.length, 13);
  assert.ok(harness.delays.every((timer) => timer.ms === 400));
  assert.deepEqual([...harness.state.pageSubtitles.keys()], Array.from({ length: 15 }, (_, index) => index + 1));
  assert.equal(harness.notices.at(-1).title, '分 P 字幕读取完成');
  assert.match(harness.notices.at(-1).text, /15\/15/);
});

test('批量读取当前分 P 不在前 15 集时仍将字幕总数控制在 15 份', async () => {
  const harness = await createPopupBatchHarness({ autoDelay: true, currentPage: 16 });
  await harness.readSelectedPageSubtitles(harness.state.collection.meta.pages.map((page) => page.page));
  assert.deepEqual(harness.calls, Array.from({ length: 14 }, (_, index) => 101 + index));
  assert.equal(harness.state.pageSubtitles.size, 15);
  assert.equal(harness.state.pageSubtitles.has(16), true);
  assert.equal(harness.state.pageSubtitles.has(14), true);
  assert.equal(harness.state.pageSubtitles.has(15), false);
  assert.match(harness.notices.at(-1).text, /15\/15/);
});

test('批量读取单 P 失败静默继续，取消间隔后停止且保留已读字幕', async () => {
  const harness = await createPopupBatchHarness({ failingCids: [103] });
  const pending = harness.readSelectedPageSubtitles(harness.state.collection.meta.pages.map((page) => page.page));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(harness.calls, [102]);
  assert.equal(harness.delays[0].ms, 400);
  assert.equal(harness.elements.batchProgress.hidden, false);
  assert.match(harness.notices.at(-1).title, /3\/15（已命中 2 集）/);

  harness.delays[0].callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(harness.calls, [102, 103]);
  assert.equal(harness.state.pageSubtitles.has(2), true);
  assert.match(harness.notices.at(-1).title, /4\/15（已命中 2 集）/);

  harness.stopBatchReading();
  await pending;
  assert.deepEqual(harness.calls, [102, 103]);
  assert.equal(harness.state.pageSubtitles.has(2), true);
  assert.equal(harness.notices.at(-1).title, '已停止批量读取');
  assert.match(harness.notices.at(-1).text, /已命中的 2 集字幕/);
});

test('批量读取进行中的注入请求挂起时，取消可立即停止等待并导入已读结果', async () => {
  const harness = await createPopupBatchHarness({ hangingCids: [102] });
  const pending = harness.readSelectedPageSubtitles(harness.state.collection.meta.pages.map((page) => page.page));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(harness.calls, [102]);
  assert.equal(harness.delays.length, 0);
  harness.stopBatchReading();
  const outcome = await Promise.race([
    pending.then(() => 'stopped'),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 200)),
  ]);
  assert.equal(outcome, 'stopped');
  assert.deepEqual([...harness.state.pageSubtitles.keys()], [1]);
  assert.equal(harness.state.cancelBatchResolver, null);
  assert.equal(harness.notices.at(-1).title, '已停止批量读取');
});

test('导入按钮在用户手势内先请求 Hub 权限，再批量读取并发送完整载荷', async () => {
  const source = normalizeNewlines(await readFile(path.join(extensionDir, 'popup.js'), 'utf8'));
  const importSource = source.slice(source.indexOf('async function importCourse()'));
  const requestIndex = importSource.indexOf('await chrome.permissions.request');
  const pendingIndex = importSource.indexOf('chrome.storage.local.set({');
  const batchIndex = importSource.indexOf('await readSelectedPageSubtitles(selectedPages)');
  const sendIndex = importSource.indexOf('chrome.runtime.sendMessage');
  const grantedIndex = importSource.indexOf('if (!granted)');
  const clearIndex = importSource.indexOf("await chrome.storage.local.remove('eshPendingPermissionImport');", grantedIndex);
  assert.match(importSource, /new URL\(hubUrl\)\.origin/);
  assert.ok(pendingIndex >= 0 && requestIndex > pendingIndex && batchIndex > requestIndex && sendIndex > batchIndex);
  assert.ok(grantedIndex > requestIndex && clearIndex > grantedIndex && clearIndex < batchIndex, '授权成功后必须先清除暂存载荷');
  assert.doesNotMatch(importSource.slice(0, requestIndex), /\bawait\b/, '请求权限前不得等待批量读取或存储操作');
  assert.match(importSource, /eshPendingPermissionImport:\s*\{\s*payload: currentBasePayload,\s*hubUrl,\s*originPattern,\s*createdAt: Date\.now\(\),\s*\}/);
  assert.match(importSource, /chrome\.storage\.local\.remove\(\['eshLastImportResult', 'eshPendingPermissionImport'\]\)/);
  assert.doesNotMatch(importSource, /chrome\.permissions\.contains/);
  assert.match(importSource, /permissionImport: false/);
  assert.match(importSource, /下载当前分 P 字幕 \(\.srt\)/);
});

test('extractBvidFromUrl 只接受 HTTPS B 站视频详情页', () => {
  assert.equal(extractBvidFromUrl('https://www.bilibili.com/video/BV1xx411c7mD'), 'BV1xx411c7mD');
  assert.equal(extractBvidFromUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=2'), 'BV1xx411c7mD');
  assert.equal(extractBvidFromUrl('https://www.bilibili.com/video/BV1xx411c7mD/'), 'BV1xx411c7mD');
  assert.equal(extractBvidFromUrl('http://www.bilibili.com/video/BV1xx411c7mD'), null);
  assert.equal(extractBvidFromUrl('https://bilibili.com/video/BV1xx411c7mD'), null);
  assert.equal(extractBvidFromUrl('https://www.bilibili.com/video/BV123'), null);
  assert.equal(extractBvidFromUrl('https://example.com/video/BV1xx411c7mD'), null);
  assert.equal(extractBvidFromUrl('not a url'), null);
});

test('extractPageFromUrl 解析正整数并拒绝非法分 P', () => {
  assert.equal(extractPageFromUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=2'), 2);
  assert.equal(extractPageFromUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=03'), 3);
  assert.equal(extractPageFromUrl('https://www.bilibili.com/video/BV1xx411c7mD'), null);
  assert.equal(extractPageFromUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=0'), null);
  assert.equal(extractPageFromUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=-1'), null);
  assert.equal(extractPageFromUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=1.5'), null);
});

test('formatSrtTime 输出精确毫秒并支持小时跨度', () => {
  assert.equal(formatSrtTime(0), '00:00:00,000');
  assert.equal(formatSrtTime(1.2345), '00:00:01,235');
  assert.equal(formatSrtTime(59.9996), '00:01:00,000');
  assert.equal(formatSrtTime(3661.234), '01:01:01,234');
  assert.equal(formatSrtTime(-1), '00:00:00,000');
});

test('subtitleBodyToSrt 过滤空文本、保留小数秒并修正倒挂时间戳', () => {
  const srt = subtitleBodyToSrt([
    { from: 1.2345, to: 2.5, content: '  第一句  ' },
    { from: 5, to: 4, content: '第二句\n第二行' },
    { from: 6, to: 7, content: '   ' },
    { from: 'bad', to: 8, content: '无效时间' },
    null,
  ]);
  assert.equal(
    srt,
    '1\n00:00:01,235 --> 00:00:02,500\n第一句\n\n2\n00:00:04,000 --> 00:00:05,000\n第二句\n第二行',
  );
  assert.equal(subtitleBodyToSrt([]), '');
  assert.equal(subtitleBodyToSrt(null), '');
});

test('pickBestSubtitleTrack 按中文、AI 中文、其他中文、首个有效轨道排序', () => {
  const english = { lan: 'en', lan_doc: 'English', subtitle_url: 'https://api.bilibili.com/en' };
  const chinese = { lan: 'zh-Hans', lan_doc: '中文（简体）', subtitle_url: 'https://api.bilibili.com/zh' };
  const ai = { lan: 'ai-zh', lan_doc: 'AI 中文', subtitle_url: 'https://api.bilibili.com/ai' };
  const simplified = { lan: 'zh-CN', lan_doc: '中文（简体）', subtitle_url: 'https://api.bilibili.com/cn' };
  assert.equal(pickBestSubtitleTrack([english, chinese, ai, simplified]), simplified);
  assert.equal(pickBestSubtitleTrack([english, chinese, ai]), ai);
  assert.equal(pickBestSubtitleTrack([english, chinese]), chinese);
  assert.equal(pickBestSubtitleTrack([{ lan: 'en' }, english]), english);
  assert.equal(pickBestSubtitleTrack([]), null);
});

test('buildExtensionCoursePayload 多 P 字幕模式严格符合白名单协议', () => {
  const meta = sampleMeta({
    cookie: 'must-not-leave',
    token: 'must-not-leave',
    SESSDATA: 'must-not-leave',
    pages: sampleMeta().pages.map((page) => ({ ...page, cookie: 'must-not-leave' })),
    desc: '介'.repeat(500),
  });
  const payload = buildExtensionCoursePayload({
    meta,
    currentPage: 2,
    subtitleTrack: { lan: 'zh-CN', lan_doc: '中文（简体）' },
    srtText: '1\n00:00:00,000 --> 00:00:01,000\n极限',
  });
  assert.deepEqual(Object.keys(payload), ['bvid', 'title', 'owner', 'desc', 'duration', 'url', 'pages', 'selectedPages', 'materials']);
  assert.equal(payload.desc.length, 400);
  assert.deepEqual(payload.pages, [
    { page: 1, cid: 101, part: '第一讲', duration: 210 },
    { page: 2, cid: 102, part: '1、极限与连续', duration: 220 },
    { page: 3, cid: 103, part: '第二讲', duration: 260 },
  ]);
  assert.deepEqual(payload.selectedPages, [2]);
  assert.deepEqual(payload.materials, {
    2: {
      page: 2,
      name: 'P2-B站字幕.srt',
      ext: 'srt',
      text: '1\n00:00:00,000 --> 00:00:01,000\n极限',
    },
  });
  assert.doesNotMatch(JSON.stringify(payload), /cookie|token|sessdata|authorization/i);
});

test('buildExtensionCoursePayload 与后台 sanitizePayload 保留 P1、P2、P3 全部字幕并过滤敏感字段', async () => {
  const materials = {
    1: { page: 1, ext: 'srt', text: '1\n00:00:00,000 --> 00:00:01,000\n第一P', cookie: 'must-not-leave' },
    2: { page: 2, ext: 'srt', text: '1\n00:00:00,000 --> 00:00:01,000\n第二P', token: 'must-not-leave' },
    3: { page: 3, ext: 'srt', text: '1\n00:00:00,000 --> 00:00:01,000\n第三P', authorization: 'must-not-leave' },
    4: { page: 4, ext: 'srt', text: '目录中不存在的分 P' },
    99: { page: 99, ext: 'srt', text: '无效分 P' },
  };
  const input = {
    ...sampleMeta({ cookie: 'must-not-leave', SESSDATA: 'must-not-leave' }),
    selectedPages: [1, 2, 3, 99],
    materials,
  };
  const payload = buildExtensionCoursePayload({
    meta: input,
    currentPage: 2,
    materials,
    selectedPages: input.selectedPages,
  });
  const harness = await createBackgroundHarness();
  const sanitized = harness.sanitizePayload(input);
  for (const result of [payload, sanitized]) {
    assert.deepEqual(Object.keys(result.materials), ['1', '2', '3']);
    assert.deepEqual(result.selectedPages, [1, 2, 3]);
    assert.equal(result.materials[1].text, materials[1].text);
    assert.equal(result.materials[2].text, materials[2].text);
    assert.equal(result.materials[3].text, materials[3].text);
    assert.doesNotMatch(JSON.stringify(result), /cookie|token|sessdata|authorization/i);
  }
});

test('后台桥接实际注入时仍保留多个分 P 字幕并汇报字幕与目录数量', async () => {
  const harness = await createBackgroundHarness();
  const materials = Object.fromEntries([1, 2, 3].map((page) => [page, {
    page,
    ext: 'srt',
    text: `1\n00:00:00,000 --> 00:00:01,000\n第${page}P`,
  }]));
  const response = await harness.onMessage({
    type: 'ESH_EXTENSION_IMPORT_COURSE',
    hubUrl: 'http://127.0.0.1:8787',
    payload: { ...sampleMeta(), selectedPages: [1, 2, 3], materials },
  });
  assert.equal(response.ok, true);
  assert.deepEqual(Object.keys(harness.injections[0].materials), ['1', '2', '3']);
  assert.equal(response.message, '已送入工作台：共 3 个分 P（其中 3 个含逐字字幕、0 个为目录）。');
  assert.equal(harness.state.get('eshLastImportResult').message, response.message);
});

test('buildExtensionCoursePayload 无字幕模式返回空 materials', () => {
  const payload = buildExtensionCoursePayload({
    meta: sampleMeta(),
    currentPage: 2,
    subtitleTrack: null,
    srtText: '',
  });
  assert.deepEqual(payload.materials, {});
  assert.deepEqual(payload.selectedPages, [2]);
  assert.equal(payload.pages.length, 3);
});

test('buildExtensionCoursePayload 将超大字幕限制在 120KB 内', () => {
  const srtText = Array.from({ length: 5000 }, (_, index) =>
    `${index + 1}\n00:00:00,000 --> 00:00:01,000\n${'很长的字幕内容'.repeat(20)}`,
  ).join('\n\n');
  const payload = buildExtensionCoursePayload({
    meta: sampleMeta(),
    currentPage: 1,
    subtitleTrack: { lan: 'zh-CN' },
    srtText,
  });
  assert.ok(Buffer.byteLength(JSON.stringify(payload), 'utf8') <= MAX_PAYLOAD_BYTES);
  assert.ok(payload.materials[1].text.length > 0);
  assert.ok(payload.materials[1].text.length < srtText.length);
  assert.match(payload.materials[1].text, /很长的字幕内容$/);
});

test('单 P 超 120KB 时按 UTF-8 完整字符截断且零乱码', () => {
  const srtText = `1\n00:00:00,000 --> 00:01:40,000\n${'😀'.repeat(40000)}`;
  const payload = buildExtensionCoursePayload({
    meta: sampleMeta(),
    currentPage: 1,
    materials: { 1: { page: 1, ext: 'srt', text: srtText } },
  });
  const text = payload.materials[1].text;
  assert.ok(Buffer.byteLength(text, 'utf8') <= MAX_PAYLOAD_BYTES);
  assert.ok(Buffer.byteLength(JSON.stringify(payload), 'utf8') <= MAX_PAYLOAD_BYTES);
  assert.ok(text.length > 0 && text.length < srtText.length);
  assert.ok(text.endsWith('😀'));
  assert.equal(Buffer.from(text, 'utf8').toString('utf8'), text);
  assert.doesNotMatch(text, /\uFFFD/);
});

test('多 P 总字幕超 600KB 时保留各 P 并安全截断，构建与后台清洗均不超限', async () => {
  assert.equal(MAX_TOTAL_SUBTITLE_BYTES, 600 * 1024);
  const pages = Array.from({ length: 12 }, (_, index) => ({
    page: index + 1,
    cid: 201 + index,
    part: `第${index + 1}P`,
    duration: 100,
  }));
  const materials = Object.fromEntries(pages.map((page) => [page.page, {
    page: page.page,
    ext: 'srt',
    text: `1\n00:00:00,000 --> 00:01:40,000\n${'界'.repeat(50000)}`,
  }]));
  const input = { ...sampleMeta({ pages }), selectedPages: pages.map((page) => page.page), materials };
  const harness = await createBackgroundHarness();
  for (const payload of [
    buildExtensionCoursePayload({ meta: input, currentPage: 1, materials, selectedPages: input.selectedPages }),
    harness.sanitizePayload(input),
  ]) {
    assert.deepEqual(Object.keys(payload.materials), pages.map((page) => String(page.page)));
    let totalBytes = 0;
    for (const material of Object.values(payload.materials)) {
      const bytes = Buffer.byteLength(material.text, 'utf8');
      assert.ok(bytes <= MAX_PAYLOAD_BYTES);
      assert.ok(material.text.endsWith('界'));
      assert.equal(Buffer.from(material.text, 'utf8').toString('utf8'), material.text);
      assert.doesNotMatch(material.text, /\uFFFD/);
      totalBytes += bytes;
    }
    assert.ok(totalBytes <= MAX_TOTAL_SUBTITLE_BYTES);
    assert.ok(totalBytes > MAX_TOTAL_SUBTITLE_BYTES - 20000);
  }
});

test('201 集课程在扩展构造、后台清洗与主站校验时统一截断为 200 集', async () => {
  const pages = Array.from({ length: 201 }, (_, index) => ({
    page: index + 1,
    cid: 401 + index,
    part: `第${index + 1}P`,
    duration: 60,
  }));
  const selectedPages = pages.map((page) => page.page);
  const input = { ...sampleMeta({ pages }), selectedPages };
  const payload = buildExtensionCoursePayload({ meta: input, currentPage: 201, selectedPages });
  const harness = await createBackgroundHarness();
  const sanitized = harness.sanitizePayload(input);
  const { sanitizeExtensionCourseImport } = await import('../public/src/pack-hub.js');
  const hubPayload = sanitizeExtensionCourseImport(payload);
  assert.equal(MAX_COURSE_PAGES, 200);
  for (const result of [payload, sanitized, hubPayload]) {
    assert.equal(result.pages.length, 200);
    assert.equal(result.pages.at(-1).page, 200);
    assert.equal(result.selectedPages.length, 200);
    assert.equal(result.selectedPages.at(-1), 200);
    assert.equal(result.selectedPages.includes(201), false);
  }
});

test('同 BV 会话补导 P201 字幕时优先保留新字幕与旧字幕/精编分 P，总数不超过 200', async () => {
  const { sanitizeExtensionCourseImport, mergeExtensionCourseImport } = await import('../public/src/pack-hub.js');
  const existing = {
    pages: Array.from({ length: 200 }, (_, index) => ({ page: index + 1, cid: 401 + index, part: `第${index + 1}P`, duration: 60 })),
    materials: [{ page: 2, name: '旧字幕.srt', ext: 'srt', text: '1\n00:00:00,000 --> 00:00:01,000\n旧字幕完整保留', sections: [], timed: true }],
    chapters: [{ page: 1, sourceKind: 'subtitle', keyPoints: ['P1 已精编结论'] }, { page: 3, sourceKind: 'outline', keyPoints: ['本集主题：P3', '研学指引：待精编'] }],
  };
  const srt = '1\n00:00:00,000 --> 00:00:01,000\nP201 字幕完整保留';
  const payload = sanitizeExtensionCourseImport({
    bvid: 'BV1xx411c7mD',
    pages: [...existing.pages.slice(0, 199), { page: 201, cid: 602, part: '第201P', duration: 60 }],
    selectedPages: [201],
    materials: { 201: { page: 201, name: 'P201.srt', ext: 'srt', text: srt } },
  });
  const merged = mergeExtensionCourseImport(existing, payload);
  assert.ok(merged.pages.length <= 200);
  assert.ok(merged.pages.some(page => page.page === 201));
  assert.ok(merged.selectedPages.includes(201));
  assert.equal(merged.materials[201].text, srt);
  assert.equal(merged.materials[201].sections[0].text, 'P201 字幕完整保留');
  assert.ok(merged.pages.some(page => page.page === 2));
  assert.equal(merged.materials[2].text, existing.materials[0].text);
  assert.ok(merged.pages.some(page => page.page === 1));
  assert.equal(merged.pages.at(-1).page, 201);
  assert.equal(merged.pages.some(page => page.page === 200), false);
});

test('多 P 字幕最多 15 份且构建结果保留当前分 P', async () => {
  const pages = Array.from({ length: 20 }, (_, index) => ({
    page: index + 1,
    cid: 501 + index,
    part: `第${index + 1}P`,
    duration: 60,
  }));
  const materials = Object.fromEntries(pages.map((page) => [page.page, {
    page: page.page,
    ext: 'srt',
    text: `1\n00:00:00,000 --> 00:00:01,000\n第${page.page}P`,
  }]));
  const input = { ...sampleMeta({ pages }), selectedPages: pages.map((page) => page.page), materials };
  const payload = buildExtensionCoursePayload({ meta: input, currentPage: 16, materials, selectedPages: input.selectedPages });
  const harness = await createBackgroundHarness();
  const sanitized = harness.sanitizePayload(input);
  assert.equal(MAX_SUBTITLE_FILES, 15);
  assert.equal(Object.keys(payload.materials).length, 15);
  assert.equal(Object.keys(sanitized.materials).length, 15);
  assert.equal(payload.materials[16].page, 16);
  assert.equal(sanitized.materials[20], undefined);
});

test('含空行的超长字幕按完整条目截断且始终不超过 120KB', () => {
  const body = Array.from({ length: 1000 }, (_, index) => ({
    from: index * 2,
    to: index * 2 + 1,
    content: `第${index + 1}条首行\n\n第${index + 1}条正文${'很'.repeat(200)}`,
  }));
  const srtText = subtitleBodyToSrt(body);
  assert.ok(Buffer.byteLength(srtText, 'utf8') <= MAX_PAYLOAD_BYTES);
  const entrySeparator = /\n\n(?=\d+\n\d{2,}:\d{2}:\d{2},\d{3} --> )/;
  const srtEntries = srtText.split(entrySeparator);
  assert.ok(srtEntries.length > 0 && srtEntries.length < body.length);
  for (const [index, entry] of srtEntries.entries()) {
    assert.match(entry, new RegExp(`^${index + 1}\\n\\d{2}:\\d{2}:\\d{2},\\d{3} --> `));
    assert.match(entry, /\n\n/);
    assert.match(entry, new RegExp(`第${index + 1}条正文很+$`));
  }
  const payload = buildExtensionCoursePayload({
    meta: sampleMeta(),
    currentPage: 1,
    subtitleTrack: { lan: 'zh-CN' },
    srtText,
  });
  assert.ok(Buffer.byteLength(JSON.stringify(payload), 'utf8') <= MAX_PAYLOAD_BYTES);
  const payloadEntries = payload.materials[1].text.split(entrySeparator);
  assert.ok(payloadEntries.length > 0 && payloadEntries.length <= srtEntries.length);
  for (const [index, entry] of payloadEntries.entries()) {
    assert.match(entry, new RegExp(`^${index + 1}\\n\\d{2}:\\d{2}:\\d{2},\\d{3} --> `));
    assert.match(entry, /\n\n/);
    assert.match(entry, new RegExp(`第${index + 1}条正文很+$`));
  }
});

test('后台发送器严格使用约定消息类型并在确认后清理暂存', async () => {
  const source = await readFile(path.join(extensionDir, 'background.js'), 'utf8');
  assert.match(source, /ESH_EXTENSION_COURSE_IMPORT'/);
  assert.match(source, /ESH_EXTENSION_COURSE_IMPORT_ACK/);
  assert.match(source, /eshPendingImport/);
  assert.match(source, /storage\.local\.remove\(/);
  assert.match(source, /window\.location\.origin/);
});

test('失败 ACK 即使没有 bvid 也会立即结束等待并返回主站错误', async () => {
  let messageListener;
  let posted;
  let timeoutCleared = false;
  const window = {
    location: { origin: 'http://127.0.0.1:8787' },
    setTimeout: () => 1,
    clearTimeout: () => { timeoutCleared = true; },
    addEventListener: (type, listener) => { if (type === 'message') messageListener = listener; },
    removeEventListener: () => {},
    postMessage: (message, targetOrigin) => {
      posted = { message, targetOrigin };
      messageListener({
        source: window,
        origin: window.location.origin,
        data: { type: 'ESH_EXTENSION_COURSE_IMPORT_ACK', ok: false, error: '主站拒绝：课程数据无效' },
      });
    },
  };
  const { dispatchCourseImport } = await loadBackgroundFunctions({ window });
  const payload = { bvid: 'BV1xx411c7mD' };
  const outcome = await Promise.race([
    dispatchCourseImport(payload, 8000).then(
      (ack) => ({ type: 'resolved', ack }),
      (error) => ({ type: 'rejected', error }),
    ),
    new Promise((resolve) => setTimeout(() => resolve({ type: 'timeout' }), 100)),
  ]);
  assert.equal(outcome.type, 'resolved');
  assert.equal(outcome.ack.error, '主站拒绝：课程数据无效');
  assert.equal(timeoutCleared, true);
  assert.equal(posted.targetOrigin, window.location.origin);
  assert.equal(posted.message.type, 'ESH_EXTENSION_COURSE_IMPORT');
  assert.equal(posted.message.payload, payload);
});

test('后台收到失败 ACK 时优先透传主站 error', async () => {
  const harness = await createBackgroundHarness({ ack: { ok: false, error: '主站拒绝：课程数据无效' } });
  const payload = buildExtensionCoursePayload({ meta: sampleMeta(), currentPage: 1 });
  const response = await harness.onMessage({ hubUrl: 'http://127.0.0.1:8787', payload, type: 'ESH_EXTENSION_IMPORT_COURSE' });
  assert.equal(response.ok, false);
  assert.equal(response.error, '主站拒绝：课程数据无效');
  assert.equal(harness.state.get('eshLastImportResult').message, '主站拒绝：课程数据无效');
  assert.equal(harness.state.has('eshPendingPermissionImport'), false);
});

test('permissions.onAdded 自动取出暂存并续跑导入，重复事件不会重复注入', async () => {
  const harness = await createBackgroundHarness();
  const payload = buildExtensionCoursePayload({ meta: sampleMeta(), currentPage: 1 });
  harness.state.set('eshPendingPermissionImport', {
    payload,
    hubUrl: 'http://127.0.0.1:8787',
    originPattern: 'http://127.0.0.1:8787/*',
    createdAt: Date.now(),
  });
  harness.onAdded(['http://127.0.0.1:8787/*']);
  harness.onAdded(['http://127.0.0.1:8787/*']);
  await waitFor(() => harness.state.has('eshLastImportResult'));
  assert.equal(harness.injections.length, 1);
  assert.equal(harness.injections[0].bvid, payload.bvid);
  assert.equal(harness.state.has('eshPendingPermissionImport'), false);
  assert.equal(harness.state.has('eshPendingImport'), false);
  assert.equal(harness.state.get('eshLastImportResult').ok, true);
  harness.onAdded(['http://127.0.0.1:8787/*']);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.injections.length, 1);
});

test('首次授权关闭弹窗后 onAdded 从点击写入的 pending 真正续跑并完成导入', async () => {
  const harness = await createPermissionResumeHarness();
  void harness.importCourse();
  await waitFor(() => harness.state.has('eshLastImportResult'));
  assert.equal(harness.isPopupClosed(), true);
  assert.equal(harness.getBatchReads(), 0);
  assert.equal(harness.requests.length, 1);
  const pendingAtRequest = harness.requests[0].pending;
  assert.equal(pendingAtRequest.payload.bvid, 'BV1xx411c7mD');
  assert.equal(pendingAtRequest.hubUrl, 'http://127.0.0.1:8787');
  assert.equal(pendingAtRequest.originPattern, 'http://127.0.0.1:8787/*');
  assert.equal(typeof pendingAtRequest.createdAt, 'number');
  assert.equal(harness.openedTabs.length, 1);
  assert.equal(harness.openedTabs[0].url, 'http://127.0.0.1:8787');
  assert.equal(harness.openedTabs[0].active, true);
  assert.equal(harness.injections.length, 1);
  assert.equal(harness.injections[0].bvid, pendingAtRequest.payload.bvid);
  assert.equal(harness.state.has('eshPendingPermissionImport'), false);
  assert.equal(harness.state.has('eshPendingImport'), false);
  assert.equal(harness.state.get('eshLastImportResult').ok, true);
});

test('permissions.onAdded 忽略过期与其他 origin 的暂存授权', async () => {
  for (const [age, origins] of [[120001, ['http://127.0.0.1:8787/*']], [1, ['https://other.example/*']]]) {
    const harness = await createBackgroundHarness();
    const payload = buildExtensionCoursePayload({ meta: sampleMeta(), currentPage: 1 });
    const pending = {
      payload,
      hubUrl: 'http://127.0.0.1:8787',
      originPattern: 'http://127.0.0.1:8787/*',
      createdAt: Date.now() - age,
    };
    harness.state.set('eshPendingPermissionImport', pending);
    harness.onAdded(origins);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(harness.injections.length, 0);
    assert.deepEqual(harness.state.get('eshPendingPermissionImport'), pending);
  }
});

test('弹窗授权请求与 onAdded 并发时只执行一次导入', async () => {
  const harness = await createBackgroundHarness();
  const payload = buildExtensionCoursePayload({ meta: sampleMeta(), currentPage: 1 });
  const pending = {
    payload,
    hubUrl: 'http://127.0.0.1:8787',
    originPattern: 'http://127.0.0.1:8787/*',
    createdAt: Date.now(),
  };
  harness.state.set('eshPendingPermissionImport', pending);
  harness.onAdded([pending.originPattern]);
  const response = await harness.onMessage({
    type: 'ESH_EXTENSION_IMPORT_COURSE',
    permissionImport: true,
    hubUrl: pending.hubUrl,
    payload,
  });
  await waitFor(() => harness.state.has('eshLastImportResult'));
  assert.equal(response.continuedInBackground, true);
  assert.equal(harness.injections.length, 1);
});

test('后台同 BV 并发及短窗口重复触发只注入一次', async () => {
  const harness = await createBackgroundHarness();
  const payload = buildExtensionCoursePayload({ meta: sampleMeta(), currentPage: 1 });
  const message = { type: 'ESH_EXTENSION_IMPORT_COURSE', hubUrl: 'http://127.0.0.1:8787', payload };
  let releaseInjection;
  harness.chrome.scripting.executeScript = async ({ func, args }) => {
    if (func.name === 'inspectHubPage') return [{ result: { origin: 'http://127.0.0.1:8787', ready: true } }];
    harness.injections.push(args[0]);
    await new Promise((resolve) => { releaseInjection = resolve; });
    return [{ result: { ok: true, bvid: args[0].bvid } }];
  };
  const first = harness.onMessage(message);
  const second = harness.onMessage(message);
  await waitFor(() => releaseInjection);
  assert.equal(harness.injections.length, 1);
  releaseInjection();
  const [firstResponse, secondResponse] = await Promise.all([first, second]);
  assert.equal(firstResponse.ok, true);
  assert.equal(secondResponse.ok, true);
  const thirdResponse = await harness.onMessage(message);
  assert.equal(thirdResponse.ok, true);
  assert.equal(harness.injections.length, 1);
});

test('切换 Hub URL origin 时创建新标签页而不复用旧标签页', async () => {
  const calls = [];
  const chrome = {
    storage: {
      local: {
        get: async () => ({ eshHubTabId: 7 }),
        set: async (value) => calls.push({ type: 'set', value }),
        remove: async () => calls.push({ type: 'remove' }),
      },
    },
    tabs: {
      get: async () => ({ id: 7, url: 'https://old-hub.example/app' }),
      update: async () => calls.push({ type: 'update' }),
      create: async (options) => {
        calls.push({ type: 'create', url: options.url, active: options.active });
        return { id: 8 };
      },
    },
  };
  const { openOrActivateHub } = await loadBackgroundFunctions({ chrome });
  assert.equal(await openOrActivateHub('http://127.0.0.1:8798'), 8);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { type: 'create', url: 'http://127.0.0.1:8798', active: true });
  assert.equal(calls[1].type, 'set');
  assert.equal(calls[1].value.eshHubTabId, 8);
});

test('同 Hub origin 但路径不同时创建新标签页，避免误投旧页面', async () => {
  const calls = [];
  const chrome = {
    storage: {
      local: {
        get: async () => ({ eshHubTabId: 7 }),
        set: async (value) => calls.push({ type: 'set', value }),
        remove: async () => calls.push({ type: 'remove' }),
      },
    },
    tabs: {
      get: async () => ({ id: 7, url: 'https://hub.example/old-app' }),
      update: async () => calls.push({ type: 'update' }),
      create: async (options) => {
        calls.push({ type: 'create', url: options.url, active: options.active });
        return { id: 8 };
      },
    },
  };
  const { openOrActivateHub } = await loadBackgroundFunctions({ chrome });
  assert.equal(await openOrActivateHub('https://hub.example/new-app'), 8);
  assert.deepEqual(calls[0], { type: 'create', url: 'https://hub.example/new-app', active: true });
  assert.equal(calls.some((call) => call.type === 'update'), false);
});

test('Hub 同 origin 同路径仅尾斜杠不同时仍复用标签页', async () => {
  const calls = [];
  const chrome = {
    storage: {
      local: {
        get: async () => ({ eshHubTabId: 7 }),
        set: async () => {},
        remove: async () => {},
      },
    },
    tabs: {
      get: async () => ({ id: 7, url: 'https://hub.example/app/' }),
      update: async (tabId) => calls.push({ type: 'update', tabId }),
      create: async () => { throw new Error('不应创建新标签页'); },
    },
  };
  const { openOrActivateHub } = await loadBackgroundFunctions({ chrome });
  assert.equal(await openOrActivateHub('https://hub.example/app'), 7);
  assert.deepEqual(calls, [{ type: 'update', tabId: 7 }]);
});

test('主站桥接兼容嵌套载荷并在校验失败 ACK 中回传 bvid', async () => {
  const source = await readFile(path.join(root, 'public/src/pack-hub.js'), 'utf8');
  assert.match(source, /const raw = event\.data\?\.payload && typeof event\.data\.payload === 'object' \? event\.data\.payload : event\.data;/);
  assert.match(source, /sanitizeExtensionCourseImport\(raw\)/);
  assert.match(source, /extensionImportAck\(\{ ok: false, bvid: String\(raw\?\.bvid \|\| ''\), error:/);
});

test('主站遇到 QuotaExceededError 时回传带 bvid 的明确失败 ACK', async () => {
  const previousStorage = globalThis.localStorage;
  const quotaError = new DOMException('storage quota exceeded', 'QuotaExceededError');
  let tutorStore;
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => { throw quotaError; },
    removeItem: () => {},
  };
  try {
    const [{ sanitizeExtensionCourseImport, mergeExtensionCourseImport }, courseIngest, store] = await Promise.all([
      import('../public/src/pack-hub.js'),
      import('../public/src/course-ingest.js'),
      import('../public/modules/tutor/tutor-store.js'),
    ]);
    tutorStore = store;
    const source = normalizeNewlines(await readFile(path.join(root, 'public/src/pack-hub.js'), 'utf8'));
    const helperStart = source.indexOf('const STORAGE_QUOTA_ERROR');
    const helperEnd = source.indexOf('\n\nfunction importRecord', helperStart);
    const listenerStart = source.indexOf('  const extensionImportAck =');
    const listenerEnd = source.indexOf('\n\n  const packById', listenerStart);
    assert.ok(helperStart >= 0 && helperEnd > helperStart && listenerStart >= 0 && listenerEnd > listenerStart);
    let messageListener;
    let resolveAck;
    const ackPromise = new Promise((resolve) => { resolveAck = resolve; });
    const window = {
      location: { origin: 'http://127.0.0.1:8787' },
      addEventListener: (type, listener) => { if (type === 'message') messageListener = listener; },
      postMessage: (message, targetOrigin) => {
        assert.equal(targetOrigin, window.location.origin);
        resolveAck(message);
      },
    };
    const context = vm.createContext({
      window,
      localStorage: globalThis.localStorage,
      sanitizeExtensionCourseImport,
      mergeExtensionCourseImport,
      buildCourseSections: courseIngest.buildCourseSections,
      buildLocalCourseNote: courseIngest.buildLocalCourseNote,
      buildCourseBundle: courseIngest.buildCourseBundle,
      getLastSaveError: tutorStore.getLastSaveError,
      askTutor: async () => { tutorStore.setTheme('dark'); },
    });
    vm.runInContext(`${source.slice(helperStart, helperEnd)}\n${source.slice(listenerStart, listenerEnd)}`, context);
    messageListener({
      source: window,
      data: { type: 'ESH_EXTENSION_COURSE_IMPORT', payload: { ...sampleMeta(), selectedPages: [1] } },
    });
    const ack = await Promise.race([
      ackPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('等待导入 ACK 超时')), 1000)),
    ]);
    assert.equal(ack.type, 'ESH_EXTENSION_COURSE_IMPORT_ACK');
    assert.equal(ack.ok, false);
    assert.equal(ack.bvid, 'BV1xx411c7mD');
    assert.equal(ack.error, '浏览器本地存储空间不足，请清理旧课程或减少批量字幕集数后重试');
    assert.equal(tutorStore.getLastSaveError(), quotaError);
  } finally {
    globalThis.localStorage = previousStorage;
    tutorStore?.setTheme('dark');
  }
});

test('主站同 BV 连续导入复用会话、保留用户批注并合并各分 P 字幕', async () => {
  const previousStorage = globalThis.localStorage;
  const storageData = new Map();
  globalThis.localStorage = {
    getItem: (key) => storageData.get(key) ?? null,
    setItem: (key, value) => { storageData.set(key, String(value)); },
    removeItem: (key) => { storageData.delete(key); },
  };
  let tutorStore;
  try {
    const [{ sanitizeExtensionCourseImport, mergeExtensionCourseImport }, courseIngest, store] = await Promise.all([
      import('../public/src/pack-hub.js'),
      import('../public/src/course-ingest.js'),
      import('../public/modules/tutor/tutor-store.js'),
    ]);
    tutorStore = store;
    tutorStore.reloadState();
    const source = normalizeNewlines(await readFile(path.join(root, 'public/src/pack-hub.js'), 'utf8'));
    const helperStart = source.indexOf('const STORAGE_QUOTA_ERROR');
    const helperEnd = source.indexOf('\n\nfunction importRecord', helperStart);
    const listenerStart = source.indexOf('  const extensionImportAck =');
    const listenerEnd = source.indexOf('\n\n  const packById', listenerStart);
    let messageListener;
    const window = {
      location: { origin: 'http://127.0.0.1:8787' },
      addEventListener: (type, listener) => { if (type === 'message') messageListener = listener; },
      postMessage() {},
    };
    const context = vm.createContext({
      window,
      localStorage: globalThis.localStorage,
      sanitizeExtensionCourseImport,
      mergeExtensionCourseImport,
      buildCourseSections: courseIngest.buildCourseSections,
      buildLocalCourseNote: courseIngest.buildLocalCourseNote,
      buildCourseBundle: courseIngest.buildCourseBundle,
      getLastSaveError: tutorStore.getLastSaveError,
      tutorStore,
      askTutor: async ({ title, topic, material, courseNote, sessionId }) => {
        const existing = sessionId ? tutorStore.getState().sessions.find(session => session.id === sessionId) : null;
        const session = existing || tutorStore.createSession({ title, topic, material, courseNote });
        tutorStore.setActiveSession(session.id);
      },
    });
    const listenerSource = source.slice(listenerStart, listenerEnd).replace(
      "const { updateSession } = await import('../modules/tutor/tutor-store.js');",
      'const { updateSession } = tutorStore;',
    );
    vm.runInContext(`${source.slice(helperStart, helperEnd)}\n${listenerSource}`, context);
    const importPayload = (page) => new Promise((resolve) => {
      window.postMessage = (message) => resolve(message);
      messageListener({
        source: window,
        data: {
          type: 'ESH_EXTENSION_COURSE_IMPORT',
          payload: {
            ...sampleMeta(),
            selectedPages: [page],
            materials: { [page]: { page, ext: 'srt', text: `1\n00:00:00,000 --> 00:00:01,000\n第${page}P字幕` } },
          },
        },
      });
    });
    const firstAck = await importPayload(1);
    assert.equal(firstAck.ok, true, JSON.stringify(firstAck));
    const sessionId = tutorStore.getState().activeSessionId;
    const chapterId = tutorStore.getState().sessions[0].courseNote.chapters[0].id;
    tutorStore.updateSession(sessionId, {
      courseNote: {
        ...tutorStore.getState().sessions[0].courseNote,
        annotations: { [chapterId]: '用户批注：注意极限存在条件' },
      },
    });
    tutorStore.addMessage(sessionId, { role: 'user', text: '我的课堂问题' });
    tutorStore.setActiveSession(null);
    const secondAck = await importPayload(2);
    assert.equal(secondAck.ok, true, JSON.stringify(secondAck));
    const state = tutorStore.getState();
    assert.equal(state.sessions.length, 1);
    assert.equal(state.activeSessionId, sessionId);
    const session = state.sessions[0];
    assert.deepEqual(Array.from(session.courseNote.pages, page => page.page), [1, 2, 3]);
    assert.deepEqual(Array.from(session.courseNote.materials, item => item.page), [1, 2]);
    assert.match(session.courseNote.materials.find(item => item.page === 1).text, /第1P字幕/);
    assert.match(session.courseNote.materials.find(item => item.page === 2).text, /第2P字幕/);
    assert.equal(session.courseNote.annotations[chapterId], '用户批注：注意极限存在条件');
    assert.equal(session.messages.length, 1);
    assert.equal(session.messages[0].role, 'user');
    assert.equal(session.messages[0].text, '我的课堂问题');
  } finally {
    globalThis.localStorage = previousStorage;
    tutorStore?.reloadState();
  }
});

test('buildExtensionCoursePayload 拒绝无效 BV 号', () => {
  for (const bvid of ['bad', 'BV1xx411c7mDEXTRA']) {
    assert.throws(
      () => buildExtensionCoursePayload({ meta: sampleMeta({ bvid, url: 'https://example.com' }), currentPage: 1 }),
      /无效的 BV 号/,
    );
  }
  assert.throws(
    () => buildExtensionCoursePayload({ meta: sampleMeta({ bvid: 'BV1xx411c7mDEXTRA' }), currentPage: 1 }),
    /无效的 BV 号/,
  );
  assert.equal(buildExtensionCoursePayload({
    meta: sampleMeta({ bvid: '  BV1xx411c7mD  ', url: 'https://example.com' }),
    currentPage: 1,
  }).bvid, 'BV1xx411c7mD');
});

test('validateHubUrl 允许本机 HTTP 与任意 HTTPS，并规范化尾斜杠', () => {
  assert.equal(validateHubUrl(' http://127.0.0.1:8787/ '), 'http://127.0.0.1:8787');
  assert.equal(validateHubUrl('http://127.0.0.1:49152'), 'http://127.0.0.1:49152');
  assert.equal(validateHubUrl('http://localhost:8798'), 'http://localhost:8798');
  assert.equal(validateHubUrl('http://localhost:1'), 'http://localhost:1');
  assert.equal(validateHubUrl('https://study.example.com/hub/'), 'https://study.example.com/hub');
});

test('validateHubUrl 拒绝脚本、文件、公网明文与伪装回环地址', () => {
  for (const value of [
    'javascript:alert(1)',
    'file:///C:/tmp/hub',
    'http://example.com',
    'http://127.0.0.1.evil.test:8787',
    'ftp://127.0.0.1:8787',
    'https://user:password@example.com',
    'not a url',
    '',
  ]) {
    assert.throws(() => validateHubUrl(value), undefined, value);
  }
});
