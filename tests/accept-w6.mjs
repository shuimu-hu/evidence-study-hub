// Wave 6 · PWA 离线安装 + 多模型按任务分流 + WebDAV 跨设备同步验收
// 自包含：脚本内自起应用服务（8791 带 ALLOW_LOCAL_WEBDAV=1 / 8792 不带）与 Mock WebDAV（8793）
// 运行：node tests/accept-w6.mjs（无需手动起服务）；产物全部写入 tests/artifacts/
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ART = new URL('./artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, condition, extra) => (condition ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

/* ---------- Mock WebDAV（Basic Auth + OPTIONS/HEAD/PUT/GET/PROPFIND） ---------- */
const WD_USER = 'wd-user', WD_PASS = 'wd-pass-SECRET';
const WD_AUTH = 'Basic ' + Buffer.from(`${WD_USER}:${WD_PASS}`).toString('base64');
let remoteBody = null;
const mockHits = [];
const mock = http.createServer((req, res) => {
  mockHits.push(req.method);
  if ((req.headers.authorization || '') !== WD_AUTH) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="mock"' }); res.end('unauthorized'); return; }
  if (req.method === 'OPTIONS') { res.writeHead(200, { DAV: '1,2', Allow: 'OPTIONS,HEAD,GET,PUT,PROPFIND' }); res.end(); return; }
  if (req.method === 'PROPFIND') { res.writeHead(207, { 'Content-Type': 'application/xml' }); res.end('<multistatus xmlns="DAV:"/>'); return; }
  if (req.method === 'HEAD') { res.writeHead(remoteBody != null ? 200 : 404); res.end(); return; }
  if (req.method === 'PUT') {
    let b = '';
    req.on('data', c => { b += c; });
    req.on('end', () => { remoteBody = b; res.writeHead(201); res.end(); });
    return;
  }
  if (req.method === 'GET') {
    if (remoteBody == null) { res.writeHead(404); res.end('not found'); }
    else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(remoteBody); }
    return;
  }
  res.writeHead(405); res.end();
});
await new Promise(r => mock.listen(8793, '127.0.0.1', r));
const WD_URL = 'http://127.0.0.1:8793/evidence-study-hub/backup.json';

/* ---------- 应用服务：A 带 ALLOW_LOCAL_WEBDAV=1，B 不带 ---------- */
function startApp(port, extraEnv) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ALLOW_LOCAL_WEBDAV: '', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  child.stdout.on('data', () => {});
  return child;
}
const appA = startApp(8791, { ALLOW_LOCAL_WEBDAV: '1' });
const appB = startApp(8792, {});
async function waitUp(port) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return true; } catch { /* 未就绪 */ }
    await sleep(200);
  }
  return false;
}
const BASE = 'http://127.0.0.1:8791/';

let browser;
try {
  ok('servers-up', (await waitUp(8791)) && (await waitUp(8792)));

  /* ---------- SSRF / 参数校验（Node 直连，不经浏览器） ---------- */
  const post = async (port, body) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/webdav/sync`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  const cred = { username: WD_USER, password: WD_PASS };
  const meta = await post(8791, { action: 'test', url: 'http://169.254.169.254/latest', ...cred });
  ok('ssrf-metadata-blocked-even-with-env', meta.status === 400, meta);
  const priv = await post(8791, { action: 'test', url: 'http://192.168.1.10/dav/backup.json', ...cred });
  ok('ssrf-private-blocked', priv.status === 400, priv);
  const loopNoEnv = await post(8792, { action: 'test', url: WD_URL, ...cred });
  ok('ssrf-loopback-blocked-without-env', loopNoEnv.status === 400, loopNoEnv);
  const proto = await post(8791, { action: 'test', url: 'ftp://example.com/backup.json', ...cred });
  ok('ssrf-non-http-blocked', proto.status === 400, proto);
  const noPass = await post(8791, { action: 'test', url: WD_URL, username: WD_USER });
  ok('missing-password-400-no-echo', noPass.status === 400 && !JSON.stringify(noPass.data).includes(WD_PASS), noPass);
  const oversize = await post(8791, { action: 'push', url: WD_URL, ...cred, payload: { app: 'evidence-study-hub', kind: 'full-backup', version: 1, data: { big: 'x'.repeat(2_200_000) } } });
  ok('push-2mb-limit', oversize.status === 413, oversize.status);

  /* ---------- PWA 静态验收 ---------- */
  const manifestRes = await fetch(BASE + 'manifest.webmanifest');
  const manifest = await manifestRes.json().catch(() => null);
  ok('manifest-200-valid-json', manifestRes.status === 200 && manifest?.name === '循证学习工作台' && manifest?.short_name === '循证学习' && manifest?.display === 'standalone' && manifest?.start_url === '/');
  ok('manifest-icons-192-512', manifest?.icons?.some(i => i.sizes === '192x192') && manifest?.icons?.some(i => i.sizes === '512x512'));
  const icon192 = await fetch(BASE + 'assets/icons/icon-192.png');
  const icon512 = await fetch(BASE + 'assets/icons/icon-512.png');
  ok('icons-http-200', icon192.status === 200 && icon512.status === 200);
  const swRes = await fetch(BASE + 'sw.js');
  ok('sw-http-200', swRes.status === 200);

  /* ---------- 浏览器 ---------- */
  browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  let mute = false;
  const errors = [], bad = [];
  page.on('console', m => { if (!mute && m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => { if (!mute) errors.push('pageerror: ' + e.message); });
  page.on('response', r => { if (!mute && r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
  page.on('dialog', d => d.accept());
  const shot = name => page.screenshot({ path: fileURLToPath(new URL(name, ART)) });
  const nav = async (view, ms = 700) => {
    await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view);
    await sleep(ms);
  };
  const text = selector => page.evaluate(s => document.querySelector(s)?.textContent || '', selector);
  const visible = selector => page.evaluate(s => {
    const n = document.querySelector(s);
    if (!n || n.hidden) return false;
    const cs = getComputedStyle(n);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && n.getClientRects().length > 0;
  }, selector);
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  async function waitFor(fn, timeout = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await fn()) return true;
      await sleep(200);
    }
    return false;
  }
  const clickText = async (selector, t) => page.evaluate((s, tt) => {
    const node = [...document.querySelectorAll(s)].find(n => n.textContent.includes(tt));
    if (!node) return false;
    node.click();
    return true;
  }, selector, t);

  // API 拦截：捕获分流请求体并回 mock，避免真实外呼
  const captured = { chat: [], draft: [], analyze: [] };
  await page.setRequestInterception(true);
  page.on('request', req => {
    const u = req.url();
    try {
      if (req.method() === 'POST' && u.includes('/api/chat')) {
        captured.chat.push(JSON.parse(req.postData() || '{}'));
        req.respond({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: 'event: answer\ndata: {"answer":"验收模拟回答","toolResults":[]}\n\n' });
        return;
      }
      if (req.method() === 'POST' && u.includes('/api/quiz/check-draft')) {
        captured.draft.push(JSON.parse(req.postData() || '{}'));
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ feedback: '验收模拟视觉批改' }) });
        return;
      }
      if (req.method() === 'POST' && u.includes('/api/analyze')) {
        captured.analyze.push(JSON.parse(req.postData() || '{}'));
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ error: '验收模拟：未真实调用模型' }) });
        return;
      }
    } catch { /* 拦截异常按放行处理 */ }
    req.continue().catch(() => {});
  });

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle0' });

  /* ---------- A. PWA：SW 注册激活 + 离线可用 ---------- */
  const swReady = await page.evaluate(async () => {
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000))]).catch(() => null);
    return { ready: !!reg?.active, scope: reg?.scope || null };
  });
  ok('sw-registered-active', swReady.ready, swReady);
  ok('sw-controls-page', await waitFor(() => page.evaluate(() => !!navigator.serviceWorker.controller), 10000));
  ok('sw-shell-precached', await waitFor(() => page.evaluate(async () => {
    // 缓存名随 SW VERSION 演进：动态读取当前版本号，检查预缓存条目数
    const swText = await (await fetch('/sw.js')).text();
    const version = (swText.match(/VERSION = '([^']+)'/) || [])[1];
    if (!version) return false;
    const cache = await caches.open('esh-shell-' + version);
    return (await cache.keys()).length >= 50;
  }), 20000));
  // 预热运行时缓存（KaTeX 字体 / pdfjs 等）
  await nav('practice', 1400);
  await nav('vocab', 900);
  await nav('review', 700);
  await nav('home', 500);
  const healthBefore = await page.evaluate(async () => (await fetch('/api/health')).json().catch(() => null));
  ok('health-online-ok', healthBefore?.ok === true);

  mute = true;
  await page.setOfflineMode(true);
  await sleep(300);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitFor(() => page.evaluate(() => document.querySelectorAll('.hm-stat').length > 0), 15000);
  ok('offline-home-renders', await page.evaluate(() => !document.getElementById('view-home').hidden && document.querySelectorAll('.hm-stat').length === 4));
  ok('offline-badge-visible', await visible('.offline-badge') && (await text('.offline-badge')).includes('当前离线'));
  await nav('practice', 1200);
  ok('offline-quiz-renders', await page.evaluate(() => !!document.querySelector('.qz-card')));
  await nav('vocab', 900);
  ok('offline-vocab-renders', await page.evaluate(() => document.querySelectorAll('#vocabSlot .vc-tab').length === 4));
  await nav('review', 700);
  ok('offline-review-renders', await page.evaluate(() => document.getElementById('reviewSlot').children.length > 0));
  await shot('w6-offline-desktop.png');
  const healthOffline = await page.evaluate(async () => fetch('/api/health').then(() => true).catch(() => false));
  ok('api-not-sw-cached-offline', healthOffline === false);
  const apiInCache = await page.evaluate(async () => {
    for (const key of await caches.keys()) {
      const cache = await caches.open(key);
      if ((await cache.keys()).some(r => new URL(r.url).pathname.startsWith('/api/'))) return true;
    }
    return false;
  });
  ok('no-api-entries-in-any-cache', apiInCache === false);
  await page.setOfflineMode(false);
  mute = false;
  await waitFor(() => page.evaluate(() => document.querySelector('.offline-badge')?.hidden === true), 8000);
  ok('online-badge-hidden', await page.evaluate(() => document.querySelector('.offline-badge').hidden));
  ok('health-online-again', await page.evaluate(async () => (await fetch('/api/health', { cache: 'no-store' })).ok));

  /* ---------- B. 多模型按任务分流 ---------- */
  async function createProfile(name, baseUrl, apiKey, model) {
    await page.click('#llmBtn');
    await sleep(300); // 等待弹窗延迟聚焦完成，避免打字中途焦点被抢
    await page.click('#llmNew');
    await page.type('#llmName', name);
    await page.type('#llmBase', baseUrl);
    await page.type('#llmKey', apiKey);
    await page.type('#llmModel', model);
    await page.click('#llmSave');
    await sleep(250);
  }
  await createProfile('FastModel', 'https://fast.example/v1', 'sk-FAST-SECRET', 'fast-model-x');
  await createProfile('VisionModel', 'https://vision.example/v1', 'sk-VISION-SECRET', 'vision-model-y');
  const profileIds = await page.evaluate(() => Object.fromEntries(JSON.parse(localStorage.getItem('llmProfiles')).map(p => [p.name, p.id])));
  await page.click('#llmBtn');
  await page.evaluate(() => { document.getElementById('routeBlock').open = true; });
  await page.select('#routeFast', profileIds.FastModel);
  await page.select('#routeVision', profileIds.VisionModel);
  await sleep(200);
  const routingSaved = await page.evaluate(() => JSON.parse(localStorage.getItem('llmRouting')));
  ok('routing-saved', routingSaved.fast === profileIds.FastModel && routingSaved.vision === profileIds.VisionModel && routingSaved.reasoning === '', routingSaved);
  await page.click('#llmCancel');
  await page.reload({ waitUntil: 'networkidle0' });
  await page.click('#llmBtn');
  await page.evaluate(() => { document.getElementById('routeBlock').open = true; });
  const routingPersist = await page.evaluate(() => ({
    fast: document.getElementById('routeFast').value,
    vision: document.getElementById('routeVision').value,
    reasoning: document.getElementById('routeReasoning').value,
  }));
  ok('routing-persists-after-reload', routingPersist.fast === profileIds.FastModel && routingPersist.vision === profileIds.VisionModel && routingPersist.reasoning === '', routingPersist);
  await page.click('#llmCancel');

  // 快速任务：一手检索 AI 对话 → fast-model-x
  await nav('search', 600);
  await page.click('#modeAi');
  await page.type('#input', '验收：Transformer 的 BLEU 值是多少？');
  await page.keyboard.press('Enter');
  ok('chat-uses-fast-model', await waitFor(() => captured.chat.length > 0) && captured.chat.at(-1).llm?.model === 'fast-model-x', captured.chat.at(-1)?.llm?.model);

  // 识图任务：草稿纸 AI 查草稿 → vision-model-y
  await nav('practice', 1200);
  await page.keyboard.press('d');
  await sleep(600);
  await clickText('.qz-pad button', 'AI 查草稿');
  ok('draft-uses-vision-model', await waitFor(() => captured.draft.length > 0) && captured.draft.at(-1).llm?.model === 'vision-model-y', captured.draft.at(-1)?.llm?.model);
  await page.keyboard.press('d');
  await sleep(300);

  // 推理任务：依据核查 /api/analyze → 跟随默认（当前激活 VisionModel）
  await nav('verify', 700);
  await page.click('#mode-live');
  await page.type('#claim', '验收用汇报句：某模型准确率达到 99%。');
  await page.type('#material', '我们在测试集上观察到准确率为 99%，详见附录 A。');
  await page.click('#load-material');
  await sleep(300);
  await page.evaluate(() => { const c = document.querySelector('#source-list input[type="checkbox"]'); c.checked = true; c.dispatchEvent(new Event('change')); });
  await page.click('#initial');
  ok('analyze-uses-default-active', await waitFor(() => captured.analyze.length > 0) && captured.analyze.at(-1).llm?.model === 'vision-model-y', captured.analyze.at(-1)?.llm?.model);

  // 删除 VisionModel → 分流槽位自动清理并回退默认
  await page.click('#llmBtn');
  await page.select('#llmProfile', profileIds.VisionModel);
  await page.click('#llmClear');
  await sleep(250);
  const routingAfterDelete = await page.evaluate(() => JSON.parse(localStorage.getItem('llmRouting')));
  ok('delete-profile-clears-slot', routingAfterDelete.vision === '' && routingAfterDelete.fast === profileIds.FastModel, routingAfterDelete);
  await page.click('#llmCancel');
  await nav('practice', 900);
  await page.keyboard.press('d');
  await sleep(600);
  const draftCount = captured.draft.length;
  await clickText('.qz-pad button', 'AI 查草稿');
  ok('draft-falls-back-to-default', await waitFor(() => captured.draft.length > draftCount) && captured.draft.at(-1).llm?.model === 'fast-model-x', captured.draft.at(-1)?.llm?.model);
  await page.keyboard.press('d');
  await sleep(300);

  /* ---------- C. WebDAV 云同步 ---------- */
  // 准备学习数据：示例课表 + 复习卡
  await nav('schedule', 600);
  if (await page.evaluate(() => !document.getElementById('ttEmpty').hidden)) {
    await page.click('#ttSampleBtn');
    await sleep(400);
  }
  await nav('practice', 900);
  await clickText('.qz-actions .qz-btn', '存入复习卡');
  await sleep(400);
  await page.evaluate(() => localStorage.setItem('tavilyKey', 'tvly-SECRET-KEY'));

  await page.click('#llmBtn');
  await sleep(300);
  await page.evaluate(() => { document.getElementById('webdavBlock').open = true; });
  await page.type('#wdUrl', WD_URL);
  await page.type('#wdUser', WD_USER);
  await page.type('#wdPass', WD_PASS);
  await page.click('#wdRemember');
  await page.click('#wdTest');
  ok('webdav-test-ok', await waitFor(() => page.evaluate(() => document.getElementById('wdStatus').textContent.includes('连接测试通过'))), await text('#wdStatus'));
  ok('webdav-options-probed', mockHits.includes('OPTIONS'), mockHits);

  // 鉴权错误提示
  await page.evaluate(() => { const n = document.getElementById('wdPass'); n.value = 'wrong-pass'; n.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.click('#wdTest');
  ok('webdav-auth-fail-message', await waitFor(() => page.evaluate(() => document.getElementById('wdStatus').textContent.includes('鉴权失败'))), await text('#wdStatus'));
  await page.evaluate(p => { const n = document.getElementById('wdPass'); n.value = p; n.dispatchEvent(new Event('input', { bubbles: true })); }, WD_PASS);

  // 远端无文件时 Pull 的清晰提示
  await page.click('#wdPull');
  ok('webdav-pull-404-message', await waitFor(() => page.evaluate(() => document.getElementById('wdStatus').textContent.includes('远端尚未上传备份文件'))), await text('#wdStatus'));

  // Push：含学习数据、严格不含密钥
  await page.click('#wdPush');
  ok('webdav-push-ok', await waitFor(() => page.evaluate(() => document.getElementById('wdStatus').textContent.includes('已上传到云端'))), await text('#wdStatus'));
  ok('webdav-put-received', mockHits.includes('PUT') && remoteBody != null);
  let remote = null;
  try { remote = JSON.parse(remoteBody); } catch { /* 下方断言失败 */ }
  ok('remote-has-learning-data', remote?.data?.schedule?.courses?.length === 4 && Array.isArray(remote?.data?.reviewCards) && remote.data.reviewCards.length >= 1, { courses: remote?.data?.schedule?.courses?.length, cards: remote?.data?.reviewCards?.length });
  ok('remote-no-secrets', remoteBody != null && !remoteBody.includes('sk-') && !remoteBody.includes('tvly-') && !remoteBody.includes(WD_PASS) && !remoteBody.includes('llmProfiles') && !remoteBody.includes('llmRouting') && !remoteBody.includes('webdavConnection'));
  ok('push-status-shows-last-sync', (await text('#wdStatus')).includes('上次同步'));

  // 清空本地后 Pull 恢复
  const cardsBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('reviewCards') || '[]').length);
  await page.evaluate(() => localStorage.clear());
  await page.click('#wdPull');
  ok('webdav-pull-restore', await waitFor(() => page.evaluate(() => document.getElementById('wdStatus').textContent.includes('已从云端恢复'))), await text('#wdStatus'));
  const restored = await page.evaluate(() => ({
    courses: JSON.parse(localStorage.getItem('schedule') || '{"courses":[]}').courses.length,
    cards: JSON.parse(localStorage.getItem('reviewCards') || '[]').length,
  }));
  ok('pull-restores-courses-cards', restored.courses === 4 && restored.cards === cardsBefore && restored.cards >= 1, restored);
  await page.click('#llmCancel');
  await nav('schedule', 700);
  ok('schedule-dom-restored', await page.evaluate(() => document.querySelectorAll('.tt-course').length === 4));
  ok('top-card-count-restored', Number(await text('#topCardCount')) === cardsBefore);

  /* ---------- D. 回归与视觉 ---------- */
  await nav('home', 600);
  ok('desktop-dark-no-overflow', await noOverflow());
  await shot('w6-desktop-dark.png');
  await page.click('#themeBtn');
  await sleep(350);
  ok('desktop-light-no-overflow', await noOverflow() && await page.evaluate(() => document.body.classList.contains('light')));
  await shot('w6-desktop-light.png');
  await page.setViewport({ width: 390, height: 844 });
  await sleep(450);
  ok('mobile-light-no-overflow', await noOverflow());
  await shot('w6-mobile-light.png');
  await page.click('#themeBtn');
  await sleep(350);
  ok('mobile-dark-no-overflow', await noOverflow());
  await shot('w6-mobile-dark.png');
  await page.click('#llmBtn');
  await page.evaluate(() => { document.getElementById('routeBlock').open = true; document.getElementById('webdavBlock').open = true; });
  await sleep(350);
  ok('mobile-settings-no-overflow', await noOverflow());
  await shot('w6-mobile-settings.png');
  await page.click('#llmCancel');
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(300);

  ok('zero-console-errors', errors.length === 0, [...new Set(errors)].slice(0, 8));
  ok('zero-http-4xx-5xx', bad.length === 0, bad.slice(0, 8));
} finally {
  if (browser) await browser.close().catch(() => {});
  appA.kill();
  appB.kill();
  mock.close();
}

await writeFile(new URL('w6-results.json', ART), JSON.stringify(R, null, 2));
console.log(`PASS ${R.pass.length}`);
R.pass.forEach(n => console.log('  ✓ ' + n));
if (R.fail.length) {
  console.log(`FAIL ${R.fail.length}`);
  R.fail.forEach(n => console.log('  ✗ ' + n));
  process.exit(1);
}
console.log('W6 ALL PASS');