// Pack & Knowledge Hub 专项验收：在线 0 下载 / 可选离线 + 释放 / 私有导入跨模块联动 / 三端双主题无溢出
// 自包含：自起临时端口主服务与 pack-server，夹具写入系统临时目录，结束后全部清理。
// 运行：node tests/e2e/pack-hub.mjs
import puppeteer from 'puppeteer-core';
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));
async function allocatePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
const APP_PORT = await allocatePort();
const PACK_PORT = await allocatePort();

// ---- 临时夹具 + 构建 ----
const FIX = await mkdtemp(path.join(tmpdir(), 'esh-packs-e2e-'));
await mkdir(path.join(FIX, 'quiz'), { recursive: true });
await mkdir(path.join(FIX, 'vocab'), { recursive: true });
await mkdir(path.join(FIX, 'kb'), { recursive: true });
const questions = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1, type: 'single',
  stem: `远端验收题 ${i + 1}：循证学习强调什么？`,
  options: ['一手证据', '道听途说', '主观臆断', '随机猜测'],
  answer: 'A', explanation: '每个结论都要有一手证据支撑。', source: '远端验收包', chapter: '循证基础',
}));
await writeFile(path.join(FIX, 'quiz', 'remote-demo.json'), JSON.stringify({ name: '远端演示题库', questions }));
const remoteWords = Array.from({ length: 30 }, (_, i) => ({
  word: 'demo' + i, trans: [{ pos: 'n.', meaning: `远端验收词条 ${i}` }], phrases: [],
}));
await writeFile(path.join(FIX, 'vocab', 'remote-words.json'), JSON.stringify({ name: '远端演示词书', words: remoteWords }));
const kbText = '# 循证学习指南\n\n循证学习的核心是让每个结论都有据可查，优先检索一手来源。'
  + '\n\n## 实验设计\n\n随机对照试验通过随机分组控制混杂因素，双盲设计进一步降低测量偏倚，样本量需事先做功效分析。'.repeat(6)
  + '\n\n## 统计口径\n\n官方统计原表是一手来源，引用时必须核对年份与统计口径，避免混用名义值与实际值。'.repeat(6);
await writeFile(path.join(FIX, 'kb', 'evidence-notes.md'), kbText);
const build = spawnSync(process.execPath, ['scripts/build-packs.mjs', '--quiz', path.join(FIX, 'quiz'), '--vocab', path.join(FIX, 'vocab'), '--kb', path.join(FIX, 'kb'), '--out', path.join(FIX, 'dist')], { cwd: ROOT, encoding: 'utf8' });
ok('build-packs', build.status === 0, build.stderr.trim());

// ---- 起服务 ----
const app = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(APP_PORT), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
const packs = spawn(process.execPath, ['scripts/pack-server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PACK_PORT), HOST: '127.0.0.1', DATA_DIR: path.join(FIX, 'dist') }, stdio: ['ignore', 'pipe', 'pipe'] });
app.stderr.on('data', () => {}); packs.stderr.on('data', () => {});
async function waitUp(url) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(url); if (r.ok) return true; } catch { /* 未就绪 */ }
    await sleep(200);
  }
  return false;
}
const upApp = await waitUp(`http://127.0.0.1:${APP_PORT}/api/health`);
const upPacks = await waitUp(`http://127.0.0.1:${PACK_PORT}/packs-manifest.json`);
ok('servers-up', upApp && upPacks);

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [];
let offlinePhase = false;
page.on('console', m => { if (m.type() === 'error' && !offlinePhase) errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('dialog', d => d.accept());
const BASE = `http://127.0.0.1:${APP_PORT}/`;
const PACKS = `http://127.0.0.1:${PACK_PORT}`;

const lsSize = () => page.evaluate(() => JSON.stringify(localStorage).length);
const idb = fn => page.evaluate(async (src) => {
  const db = await import('/src/pack-db.js');
  return await new Function('db', 'return (' + src + ')(db)')(db);
}, fn.toString());
const openHub = async (tab) => {
  await page.evaluate(() => document.getElementById('packsBtn').click());
  await sleep(400);
  if (tab) await page.evaluate(t => document.getElementById({ quiz: 'phTabQuiz', kb: 'phTabKb', mine: 'phTabMine' }[t]).click(), tab);
  await sleep(200);
};
const closeHub = () => page.evaluate(() => document.getElementById('packHubClose').click());
const clickByText = (sel, text) => page.evaluate((s, t) => {
  const b = [...document.querySelectorAll(s)].find(x => x.textContent.includes(t));
  if (b) { b.click(); return true; }
  return false;
}, sel, text);
async function waitFor(fn, timeout = 15000, step = 120) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await page.evaluate(fn)) return true;
    await sleep(step);
  }
  return false;
}
async function waitIdb(fn, timeout = 15000, step = 120) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await idb(fn)) return true;
    await sleep(step);
  }
  return false;
}

try {
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await sleep(800);

  // ---- 0. 轻本体：SW 壳零内容 JSON + 首次进入刷题页只按需加载 1 套激活题库 ----
  const swText = await (await fetch(BASE + 'sw.js')).text();
  ok('sw-version-decoupled', /VERSION = '(?:quiz-views|packs-decoupled)-v\d+'/.test(swText));
  const shellBlock = swText.slice(swText.indexOf('SHELL_ASSETS'), swText.indexOf('];'));
  const shellContentJson = (shellBlock.match(/[\w-]+\.json/g) || []);
  ok('sw-shell-zero-content-json', shellContentJson.length === 0, shellContentJson);

  const reqs = [];
  page.on('request', r => reqs.push(r.url()));
  const BANK_FILES = ['questions.json', 'kaoyan-math1.json', 'kaoyan-math2.json', 'kaoyan-english.json', 'cet-english.json', 'research-methods.json'];
  reqs.length = 0;
  await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'practice').click());
  await waitFor(() => !!document.querySelector('.qz-shelf-card'));
  await sleep(400);
  const bankFetches = reqs.filter(u => BANK_FILES.some(f => u.endsWith('/modules/quiz/assets/' + f)));
  ok('first-entry-single-bank-fetch', bankFetches.length === 1 && bankFetches[0].endsWith('questions.json'), bankFetches);
  ok('official-shelf-cards-visible', await page.evaluate(() => document.querySelectorAll('.qz-shelf-card').length === 7));

  // ---- 入口与 Ctrl+K 指令 ----
  ok('packs-btn-exists', await page.evaluate(() => !!document.getElementById('packsBtn') && !!document.getElementById('packHubOverlay')));
  await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control');
  await sleep(200);
  await page.type('.cp-input', '资源包');
  await sleep(250);
  ok('palette-command', await page.evaluate(() => [...document.querySelectorAll('.cp-title')].some(x => x.textContent.includes('资源包与知识库中心'))));
  await page.keyboard.press('Escape');

  // ---- A. 在线不下载模式 ----
  const lsBefore = await lsSize();
  await openHub('quiz');
  await page.type('#phPanelQuiz .ph-connect input', PACKS + '/packs-manifest.json');
  await clickByText('#phPanelQuiz .ph-connect button', '接入服务器源');
  const connected = await waitFor(() => document.querySelector('#phPanelQuiz').textContent.includes('已接入'));
  ok('connect-source', connected);
  ok('remote-pack-listed', await page.evaluate(() => document.querySelector('#phPanelQuiz').textContent.includes('远端演示题库')));

  // 在线开刷远端题库（0 离线缓存）→ 直接落到沉浸做题页
  ok('online-drill-click', await clickByText('#phPanelQuiz .ph-year button', '在线开刷'));
  const drilled = await waitFor(() => !document.getElementById('view-practice').hidden
    && document.querySelector('.quiz-root')?.dataset.subview === 'drill'
    && (document.querySelector('.qz-drill-bank')?.textContent || '').includes('远端演示题库'));
  ok('online-drill-mounted', drilled);
  ok('online-drill-questions', await page.evaluate(() => /\/\s*12\b/.test(document.querySelector('.qz-pos')?.textContent || '')));
  const lsAfterDrill = await lsSize();
  ok('localStorage-no-bloat', lsAfterDrill - lsBefore < 20000, { before: lsBefore, after: lsAfterDrill });
  ok('external-not-in-customBanks', await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('evidenceQuiz.v1') || '{}');
    return !(raw.customBanks || []).some(b => String(b.id).startsWith('ext:'));
  }));
  ok('zero-cache-before-download', await idb(async db => (await db.listCachedPacks()).filter(p => p.offline).length === 0));

  // 远端知识库在线试检索（仅 Top-K，不下载整库）
  await openHub('kb');
  ok('remote-kb-listed', await page.evaluate(() => document.querySelector('#phPanelKb').textContent.includes('evidence-notes.md')));
  await clickByText('#phPanelKb button', '试检索');
  await sleep(150);
  await page.type('#phPanelKb .ph-test input', '随机对照试验');
  await clickByText('#phPanelKb .ph-test button', '检索');
  const kbHits = await waitFor(() => document.querySelectorAll('#phPanelKb .ph-hit').length > 0);
  ok('kb-online-topk', kbHits);
  ok('kb-online-zero-chunks', await idb(async db => (await db.getKbChunks('kb:127.0.0.1:evidence-notes')).length === 0));
  await closeHub();

  // ---- A2. 远端词书包在线挂载（按需加载，不撑爆 localStorage） ----
  await openHub('quiz');
  ok('remote-vocab-listed', await page.evaluate(() => document.querySelector('#phPanelQuiz').textContent.includes('远端演示词书')));
  const lsBeforeVocab = await lsSize();
  ok('remote-vocab-mount-click', await clickByText('#phPanelQuiz .ph-year button', '在线背词'));
  const vocabMounted = await waitFor(() => !document.getElementById('view-vocab').hidden
    && [...document.querySelectorAll('.vc-select option')].some(o => o.textContent.includes('远端演示词书')));
  ok('remote-vocab-mounted', vocabMounted);
  ok('remote-vocab-entries-loaded', await waitFor(() => !!document.querySelector('.vc-flashcard')));
  ok('remote-vocab-no-ls-bloat', (await lsSize()) - lsBeforeVocab < 20000, { before: lsBeforeVocab, after: await lsSize() });
  ok('remote-vocab-not-in-customBooks', await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('vocabModule.v1') || '{}');
    return !Object.keys(s.customBooks || {}).some(k => k.includes('远端'));
  }));

  // ---- B. 可选离线下载 + 进度 + 取消回滚 + 释放空间 ----
  await openHub('quiz');
  await clickByText('#phPanelQuiz .ph-card-head button', '全部下载离线');
  let maxProg = 0;
  for (let i = 0; i < 100; i++) {
    const v = await page.evaluate(() => {
      const p = document.querySelector('#phPanelQuiz .ph-prog');
      return p ? Number(p.getAttribute('aria-valuenow')) : -1;
    });
    if (v > maxProg) maxProg = v;
    if (maxProg > 0) break;
    await sleep(50);
  }
  ok('download-progress-updates', maxProg > 0, { maxProg });
  await clickByText('#phPanelQuiz button', '取消全部');
  const rolledBack = await waitFor(() => document.querySelector('#phPanelQuiz').textContent.includes('已取消下载'));
  ok('download-cancel-rollback', rolledBack && await idb(async db => (await db.listCachedPacks()).filter(p => p.offline).length === 0));

  // 下载 2026 年份包（3 套）
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes('2026 年'));
    [...row.querySelectorAll('button')].find(b => b.textContent.includes('下载离线')).click();
  });
  const yearCached = await waitFor(() => {
    const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes('2026 年'));
    return row && row.textContent.includes('已离线');
  });
  ok('year-pack-offline', yearCached);
  ok('year-blobs-in-idb', await idb(async db => !!(await db.getBlob('quiz:cet4-2026-06-1')) && !!(await db.getBlob('quiz:cet4-2026-06-3'))));

  // 词书离线 + 断网读穿透
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes('CET-4 核心词书'));
    [...row.querySelectorAll('button')].find(b => b.textContent.includes('下载离线')).click();
  });
  await waitFor(() => {
    const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes('CET-4 核心词书'));
    return row && row.textContent.includes('已离线');
  });
  ok('vocab-book-offline', await idb(async db => !!(await db.getBlob('vocab:cet4'))));

  // 官方学科题库包（考研数一）+ 四六级精选卷 + 作文库 + 精听语料包离线
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes('考研数学（一）'));
    [...row.querySelectorAll('button')].find(b => b.textContent.includes('下载离线')).click();
  });
  ok('official-bank-offline', await waitIdb(async db => !!(await db.getBlob('quiz:kaoyan-math1'))));
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes('四六级英语精选套卷'));
    [...row.querySelectorAll('button')].find(b => b.textContent.includes('下载离线')).click();
  });
  ok('cet-curated-offline', await waitIdb(async db => !!(await db.getBlob('quiz:cet-english'))));
  for (const name of ['四级真题作文库', '精听与长难句语料包']) {
    await page.evaluate(n => {
      const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes(n));
      [...row.querySelectorAll('button')].find(b => b.textContent.includes('下载离线')).click();
    }, name);
  }
  ok('essays-pack-offline', await waitIdb(async db => !!(await db.getBlob('vocab:cet4-essays'))));
  ok('deep-corpus-pack-offline', await waitIdb(async db => !!(await db.getBlob('vocab:deep-corpus'))));
  await closeHub();

  // 断网：已离线真题套卷秒开（0 网络）+ 词书 loadBook 读穿透
  offlinePhase = true;
  await page.setOfflineMode(true);
  await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'practice').click());
  await sleep(400);
  await page.evaluate(() => document.querySelector('.qz-back')?.click());
  await sleep(400);
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('.qz-shelf-card')].find(c => c.textContent.includes('四六级'));
    [...card.querySelectorAll('button')].find(b => b.textContent.includes('开始刷题')).click();
  });
  await sleep(500);
  await page.evaluate(() => {
    const sel = document.querySelector('.qz-archive-select');
    sel.value = 'cet4-2026-06-2';
    sel.dispatchEvent(new Event('change'));
  });
  const offlineArchive = await waitFor(() => {
    const info = document.querySelector('.qz-archive-info');
    return document.querySelector('.qz-archive-select')?.value === 'cet4-2026-06-2' && info && info.textContent.includes('听力');
  }, 10000);
  ok('offline-archive-opens', offlineArchive);
  const offlineVocab = await page.evaluate(async () => {
    const v = await import('/modules/vocab/vocab-store.js');
    const entries = await v.loadBook('cet4');
    return entries.length;
  });
  ok('offline-vocab-loadBook', offlineVocab === 4544, { entries: offlineVocab });

  // 断网：已离线官方学科题库秒开（IndexedDB 读穿透，0 网络）
  await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'practice').click());
  await sleep(300);
  await page.evaluate(() => document.querySelector('.qz-back')?.click());
  await sleep(400);
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('.qz-shelf-card')].find(c => c.textContent.includes('考研数学（一）'));
    [...card.querySelectorAll('button')].find(b => b.textContent.includes('开始刷题')).click();
  });
  const offlineBank = await waitFor(() => (document.querySelector('.qz-drill-bank')?.textContent || '').includes('考研数学（一）') && !!document.querySelector('.qz-card'));
  ok('offline-official-bank-from-cache', offlineBank);

  // 断网：作文库 + 精听语料从 IndexedDB 秒开
  await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'vocab').click());
  await sleep(500);
  await page.evaluate(() => [...document.querySelectorAll('.vc-tab')].find(b => b.textContent.includes('作文')).click());
  ok('offline-essays-from-cache', await waitFor(() => document.querySelectorAll('.vc-select.wide option').length > 10));
  await page.evaluate(() => [...document.querySelectorAll('.vc-tab')].find(b => b.textContent.includes('精听')).click());
  ok('offline-deep-corpus-from-cache', await waitFor(() => !!document.querySelector('.vc-dl-picker')));

  await page.setOfflineMode(false);
  offlinePhase = false;

  // 刷新后离线状态持久化
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(600);
  await openHub('quiz');
  ok('offline-state-persists', await page.evaluate(() => {
    const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes('2026 年'));
    return row && row.textContent.includes('已离线');
  }));
  // 释放空间
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes('2026 年'));
    [...row.querySelectorAll('button')].find(b => b.textContent.includes('释放空间')).click();
  });
  const released = await waitFor(() => {
    const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes('2026 年'));
    return row && row.textContent.includes('在线按需');
  });
  ok('release-space', released && await idb(async db => !(await db.getBlob('quiz:cet4-2026-06-1'))));

  // 释放官方题库 / 作文库 / 精听语料包，正确清空 IndexedDB
  for (const name of ['考研数学（一）', '四级真题作文库', '精听与长难句语料包']) {
    await page.evaluate(n => {
      const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes(n));
      [...row.querySelectorAll('button')].find(b => b.textContent.includes('释放空间')).click();
    }, name);
  }
  ok('release-official-essays-corpus', await waitIdb(async db => !(await db.getBlob('quiz:kaoyan-math1')) && !(await db.getBlob('vocab:cet4-essays')) && !(await db.getBlob('vocab:deep-corpus'))));

  // 书架可见性：隐藏 / 恢复某官方学科题库即时生效（先确保刷题模块已挂载）
  await closeHub();
  await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'practice').click());
  await waitFor(() => !!document.querySelector('.qz-shelf-card'));
  await openHub('quiz');
  const tabsBefore = await page.evaluate(() => document.querySelectorAll('.qz-shelf-card').length);
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes('科研与实验方法'));
    row.querySelector('input[type=checkbox]').click();
  });
  await sleep(250);
  ok('hide-bank-persisted', await page.evaluate(() => JSON.parse(localStorage.getItem('evidenceQuiz.hiddenBanks') || '[]').includes('research-methods')));
  const afterHide = await page.evaluate(() => ({ n: document.querySelectorAll('.qz-shelf-card').length, has: [...document.querySelectorAll('.qz-shelf-card')].some(t => t.textContent.includes('科研与实验方法')) }));
  ok('hide-bank-removed-from-shelf', afterHide.n === tabsBefore - 1 && !afterHide.has, { tabsBefore, afterHide });
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#phPanelQuiz .ph-year')].find(r => r.textContent.includes('科研与实验方法'));
    row.querySelector('input[type=checkbox]').click();
  });
  await sleep(250);
  ok('restore-bank-to-shelf', await page.evaluate(n => document.querySelectorAll('.qz-shelf-card').length === n
    && !JSON.parse(localStorage.getItem('evidenceQuiz.hiddenBanks') || '[]').includes('research-methods'), tabsBefore));
  await closeHub();

  // ---- C. 个人私有知识库 + 依据核查联动 ----
  await openHub('mine');
  await page.evaluate(() => {
    const text = '# 光合色素笔记\n\n叶绿素 a 是光合作用的主要色素，吸收峰位于蓝紫光与红光波段，类胡萝卜素主要吸收蓝紫光。\n\n## 实验注意\n\n提取色素时用无水乙醇，层析液不能没过滤液细线。';
    const f = new File([text], '私有笔记.md', { type: 'text/markdown' });
    const dt = new DataTransfer(); dt.items.add(f);
    const input = document.querySelector('#phPanelMine input[type=file]');
    input.files = dt.files;
    input.dispatchEvent(new Event('change'));
  });
  const imported = await waitFor(() => document.querySelector('#phPanelMine').textContent.includes('已导入 1 份私有知识库'));
  ok('private-kb-imported', imported);
  const localKb = await idb(async db => {
    const kbs = await db.listKbs();
    const kb = kbs.find(k => k.mode === 'local' && k.name === '私有笔记.md');
    if (!kb) return null;
    return { enabled: kb.enabled, chunks: (await db.getKbChunks(kb.id)).length };
  });
  ok('private-kb-chunks-enabled', !!localKb && localKb.enabled && localKb.chunks >= 1, localKb);
  await closeHub();

  await page.evaluate(() => [...document.querySelectorAll('.nav-item')].find(b => b.dataset.view === 'verify').click());
  await sleep(400);
  await page.evaluate(() => {
    const claim = document.getElementById('claim');
    claim.value = '叶绿素 a 的吸收峰位于蓝紫光与红光波段';
    claim.dispatchEvent(new Event('input'));
  });
  await page.evaluate(() => document.getElementById('kb-recall').click());
  const recalled = await waitFor(() => [...document.querySelectorAll('#source-list .source-heading')].some(l => l.textContent.includes('知识库') && l.textContent.includes('私有笔记')));
  ok('verify-kb-recall-injected', recalled);
  ok('verify-kb-recall-selected', await page.evaluate(() => {
    const sections = [...document.querySelectorAll('#source-list section')].filter(s => s.textContent.includes('私有笔记'));
    return sections.length > 0 && sections.every(s => s.querySelector('input[type=checkbox]').checked);
  }));
  const headH = await page.evaluate(() => document.querySelector('.verify-head').getBoundingClientRect().height);
  ok('verify-head-height', headH <= 80, { headH });

  // ---- D. 三端 × 双主题 × 三标签页 零横向溢出 ----
  const overflow = [];
  for (const [w, h] of [[1440, 900], [820, 1040], [390, 844]]) {
    await page.setViewport({ width: w, height: h });
    for (const light of [false, true]) {
      await page.evaluate(l => document.body.classList.toggle('light', l), light);
      await openHub();
      for (const tab of ['quiz', 'kb', 'mine']) {
        await page.evaluate(t => document.getElementById({ quiz: 'phTabQuiz', kb: 'phTabKb', mine: 'phTabMine' }[t]).click(), tab);
        await sleep(150);
        const m = await page.evaluate(() => ({
          doc: document.documentElement.scrollWidth - window.innerWidth,
          modal: (() => { const el = document.querySelector('.ph-modal'); return el.scrollWidth - el.clientWidth; })(),
        }));
        if (m.doc > 1 || m.modal > 1) overflow.push({ w, light, tab, ...m });
      }
      await closeHub();
    }
  }
  ok('zero-h-overflow-3x2x3', overflow.length === 0, overflow);
  ok('zero-console-errors', errors.length === 0, [...new Set(errors)]);
} catch (err) {
  ok('test-run-no-exception', false, err.message);
} finally {
  await browser.close();
  app.kill(); packs.kill();
  await rm(FIX, { recursive: true, force: true }).catch(() => {});
}

console.log(JSON.stringify({ pass: R.pass.length, fail: R.fail.length, checks: R.pass, failures: R.fail }, null, 2));
process.exit(R.fail.length ? 1 : 0);