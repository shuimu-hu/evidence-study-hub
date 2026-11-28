import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  MAX_PAYLOAD_BYTES,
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
  const source = await readFile(path.join(extensionDir, 'background.js'), 'utf8');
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
  return vm.runInContext('({ dispatchCourseImport, openOrActivateHub, importCourse })', context);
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
  await loadBackgroundFunctions({ chrome });
  return {
    chrome,
    state,
    injections,
    removals,
    onAdded: (origins) => addedListener({ origins }),
    onMessage: (message) => new Promise((resolve) => messageListener(message, {}, resolve)),
  };
}

async function waitFor(check) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(check(), '等待后台操作超时');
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

test('扩展所有 JS 零 innerHTML、零 document.cookie、零 eval', async () => {
  const files = await listJavaScriptFiles(extensionDir);
  assert.ok(files.length >= 3);
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, /\binnerHTML\b/i, `${path.relative(root, file)} 不得使用 innerHTML`);
    assert.doesNotMatch(source, /\bdocument\s*\.\s*cookie\b/i, `${path.relative(root, file)} 不得读取 Cookie`);
    assert.doesNotMatch(source, /\beval\s*\(/i, `${path.relative(root, file)} 不得使用 eval`);
    assert.doesNotMatch(source, /\bnew\s+Function\s*\(/i, `${path.relative(root, file)} 不得使用 Function 构造器`);
  }
});

test('弹窗使用 ES 模块并包含两个指定操作按钮', async () => {
  const html = await readFile(path.join(extensionDir, 'popup.html'), 'utf8');
  assert.match(html, /<script type="module" src="popup\.js"><\/script>/);
  assert.match(html, /一键送入循证学习工作台/);
  assert.match(html, /下载当前分 P 字幕 \(\.srt\)/);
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
  const source = await readFile(path.join(extensionDir, 'popup.js'), 'utf8');
  const match = source.match(/async function collectBilibiliPageData\(\) \{[\s\S]*?\n\}(?=\n\nfunction safeFilenamePart)/);
  assert.ok(match, '未找到注入函数');
  for (const identifier of ['buildExtensionCoursePayload', 'extractBvidFromUrl', 'pickBestSubtitleTrack', 'subtitleBodyToSrt', 'validateHubUrl']) {
    assert.doesNotMatch(match[0], new RegExp(`\\b${identifier}\\b`), `注入函数不得引用外层 ${identifier}`);
  }
  const bvid = 'BV1xx411c7mD';
  const tracks = [
    { lan: 'en', lan_doc: 'English', subtitle_url: 'https://api.bilibili.com/en' },
    { lan: 'ai-zh', lan_doc: 'AI 中文', subtitle_url: 'https://api.bilibili.com/ai' },
    { lan: 'zh-CN', lan_doc: '中文（简体）', subtitle_url: 'https://api.bilibili.com/cn' },
  ];
  const context = vm.createContext({
    URL,
    window: {
      __INITIAL_STATE__: {
        p: 1,
        videoData: { bvid, title: '测试课程', duration: 2, pages: [{ page: 1, cid: 101, part: '第一讲', duration: 2 }] },
      },
    },
    location: { pathname: `/video/${bvid}`, href: `https://www.bilibili.com/video/${bvid}` },
    document: { title: '测试课程' },
    fetch: async (input) => {
      const url = String(input);
      if (url.includes('/x/player/v2')) {
        return { ok: true, json: async () => ({ code: 0, data: { subtitle: { subtitles: tracks } } }) };
      }
      if (url.includes('/cn')) {
        return { ok: true, json: async () => [{ from: 0, to: 1, content: '中文字幕' }] };
      }
      throw new Error(`未预期的字幕请求：${url}`);
    },
  });
  vm.runInContext(`${match[0]}\nglobalThis.collect = collectBilibiliPageData;`, context);
  const result = await context.collect();
  assert.equal(result.subtitleTrack.lan, 'zh-CN');
  assert.deepEqual(result.subtitleBody, [{ from: 0, to: 1, content: '中文字幕' }]);
});

test('导入按钮在用户点击流程中按 Hub origin 请求可选权限', async () => {
  const source = await readFile(path.join(extensionDir, 'popup.js'), 'utf8');
  const importSource = source.slice(source.indexOf('async function importCourse()'));
  assert.match(importSource, /new URL\(hubUrl\)\.origin/);
  assert.match(importSource, /chrome\.permissions\.contains/);
  assert.match(importSource, /chrome\.permissions\.request/);
  assert.match(importSource, /下载当前分 P 字幕 \(\.srt\)/);
  assert.ok(importSource.indexOf('chrome.permissions.contains') < importSource.indexOf('chrome.permissions.request'));
  assert.ok(importSource.indexOf('chrome.storage.local.set') < importSource.indexOf('chrome.permissions.request'));
  assert.ok(importSource.indexOf('chrome.permissions.request') < importSource.indexOf('chrome.runtime.sendMessage'));
  assert.match(importSource, /eshPendingPermissionImport: \{ payload, hubUrl, originPattern, createdAt: Date\.now\(\) \}/);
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

test('主站桥接兼容嵌套载荷并在校验失败 ACK 中回传 bvid', async () => {
  const source = await readFile(path.join(root, 'public/src/pack-hub.js'), 'utf8');
  assert.match(source, /const raw = event\.data\?\.payload && typeof event\.data\.payload === 'object' \? event\.data\.payload : event\.data;/);
  assert.match(source, /sanitizeExtensionCourseImport\(raw\)/);
  assert.match(source, /extensionImportAck\(\{ ok: false, bvid: String\(raw\?\.bvid \|\| ''\), error:/);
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
  assert.equal(validateHubUrl('http://localhost:8798'), 'http://localhost:8798');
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
