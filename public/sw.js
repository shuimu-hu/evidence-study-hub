// 循证学习工作台 Service Worker：仅缓存同源静态资源与离线题库/词库/KaTeX。
// /api/*（含 SSE）与非 GET 请求一律直接交给网络，绝不拦截缓存。
const VERSION = 'ui-polish-v3';
const SHELL_CACHE = 'esh-shell-' + VERSION;
const RUNTIME_CACHE = 'esh-runtime-' + VERSION;

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-512.png',
  '/assets/icons/icon.svg',
  '/assets/icons/apple-touch-icon.png',
  '/styles/base.css',
  '/styles/home.css',
  '/styles/search.css',
  '/styles/verify.css',
  '/styles/schedule.css',
  '/styles/modules.css',
  '/styles/review.css',
  '/styles/palette.css',
  '/styles/course-space.css',
  '/styles/pack-hub.css',
  '/src/api.js',
  '/src/command-palette.js',
  '/src/demo-day.js',
  '/src/dom.js',
  '/src/focus-timer.js',
  '/src/ics.js',
  '/src/kb-query.js',
  '/src/main.js',
  '/src/pack-db.js',
  '/src/pack-hub.js',
  '/src/store.js',
  '/src/tutorial.js',
  '/src/webdav.js',
  '/src/views/course-space.js',
  '/src/views/doc-import.js',
  '/src/views/home.js',
  '/src/views/modules.js',
  '/src/views/paper-audit.js',
  '/src/views/pdf-import.js',
  '/src/views/review.js',
  '/src/views/schedule.js',
  '/src/views/search.js',
  '/src/views/verify.js',
  '/assets/katex/katex.min.css',
  '/assets/katex/katex.min.js',
  '/assets/katex/auto-render.min.js',
  '/modules/quiz/quiz-store.js',
  '/modules/quiz/quiz-view.js',
  '/modules/quiz/reading.js',
  '/modules/quiz/scratchpad.js',
  '/modules/quiz/quiz.css',
  '/modules/quiz/scratchpad.css',
  '/modules/quiz/assets/questions.json',
  '/modules/quiz/assets/kaoyan-math1.json',
  '/modules/quiz/assets/kaoyan-math2.json',
  '/modules/quiz/assets/kaoyan-english.json',
  '/modules/quiz/assets/cet-english.json',
  '/modules/quiz/assets/research-methods.json',
  '/modules/tutor/concept-canvas.js',
  '/modules/tutor/tutor-demos.js',
  '/modules/tutor/tutor-store.js',
  '/modules/tutor/tutor-view.js',
  '/modules/tutor/tutor.css',
  '/modules/vocab/deep-learning.js',
  '/modules/vocab/vocab-store.js',
  '/modules/vocab/vocab-view.js',
  '/modules/vocab/word-lookup.js',
  '/modules/vocab/vocab.css',
  '/modules/vocab/assets/cet4.json',
  '/modules/vocab/assets/cet6.json',
  '/modules/vocab/assets/kaoyan.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // 逐项添加：单个资源失败不阻断整体安装
    await Promise.all(SHELL_ASSETS.map(url => cache.add(url).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key !== SHELL_CACHE && key !== RUNTIME_CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

async function networkFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) || (await cache.match('/index.html')) || Response.error();
  }
}

function staleWhileRevalidate(event) {
  const request = event.request;
  const networkFetch = fetch(request).then(async (response) => {
    if (response && response.ok) {
      const cache = await caches.open(RUNTIME_CACHE);
      await cache.put(request, response.clone());
    }
    return response;
  });
  event.waitUntil(networkFetch.catch(() => {}));
  event.respondWith((async () => {
    const runtime = await caches.open(RUNTIME_CACHE);
    const cached = (await runtime.match(request)) || (await caches.match(request));
    if (cached) return cached;
    try {
      return await networkFetch;
    } catch {
      return (await caches.match(request)) || Response.error();
    }
  })());
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(networkFirst(request));
    return;
  }
  // JS / CSS 代码在线优先（Network-First），保证更新后首刷立刻生效，离线自动回退缓存
  if (/\.(?:js|mjs|css)$/.test(url.pathname) && /^\/(src|styles|modules)\//.test(url.pathname)) {
    event.respondWith(networkFirst(request));
    return;
  }
  if (/^\/(modules|assets|pdfjs|styles|src)\//.test(url.pathname) || url.pathname === '/manifest.webmanifest') {
    staleWhileRevalidate(event);
  }
});