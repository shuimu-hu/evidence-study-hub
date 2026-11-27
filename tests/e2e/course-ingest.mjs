import puppeteer from 'puppeteer-core';
import express from 'express';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractBvid as extractServerBvid, mountCourseRoutes } from '../../server/course-ingest.js';
import { buildCourseBundle, extractBvid, formatTs, parseTranscript } from '../../public/src/course-ingest.js';
import { buildMindmapData } from '../../public/modules/tutor/concept-canvas.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PORT = 8809;
const BASE = `http://127.0.0.1:${PORT}/`;
const BV = 'BV1xx411c7mD';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const R = { pass: [], fail: [] };
const ok = (name, condition, extra) => (condition ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

const srt = `1
00:00:00,000 --> 00:00:05,000
傅里叶变换把信号拆成不同频率。

2
00:01:35,000 --> 00:01:42,000
频域尖峰表示对应频率分量更强。

3
00:03:05,000 --> 00:03:12,000
相位决定各分量叠加后的波形。`;
const vtt = `WEBVTT
Kind: captions
Language: zh

STYLE
::cue { color: lime; }

NOTE ignored block

intro
00:00:00.000 --> 00:00:04.000
<c.color>时域</c>与<i>频域</i>是两种看法。`;
const timestamped = `[00:12] 首先明确问题。
[01:28] 然后拆解推导。
(02:31) 最后检查边界条件。`;
const plainText = '第一段介绍核心概念。\n\n第二段给出推导与例子。';

ok('node-extract-bvid', extractBvid(`https://www.bilibili.com/video/${BV}?p=2`) === BV && extractServerBvid(BV) === BV && extractBvid('not-a-video') === '');
ok('node-format-ts', formatTs(65) === '01:05' && formatTs(3661) === '1:01:01');
const srtSections = parseTranscript(srt, '.srt');
ok('node-parse-srt', srtSections.length === 3 && srtSections[1].startSec === 95 && srtSections.every(section => section.index > 0 && section.heading.length <= 24), srtSections);
const vttSections = parseTranscript(vtt, '.vtt');
ok('node-parse-vtt', vttSections.length === 1 && vttSections[0].text.includes('时域与频域') && !vttSections[0].text.includes('<') && !vttSections[0].text.includes('ignored'), vttSections);
const lineSections = parseTranscript(timestamped, 'txt');
ok('node-parse-leading-timestamps', lineSections.length === 2 && lineSections[0].text.includes('然后拆解推导') && lineSections[1].ts === '02:31', lineSections);
const plainSections = parseTranscript(plainText, 'txt');
ok('node-parse-plain-paragraphs', plainSections.length === 2 && plainSections[1].text.includes('推导'), plainSections);
const bundle = buildCourseBundle({
  meta: { bvid: BV, title: '傅里叶变换', pages: [{ page: 2, cid: 22, part: '第二节', duration: 600 }] },
  selectedPages: [{ page: 2 }], title: '傅里叶变换', courseId: 'math', courseName: '高等数学', sections: srtSections,
});
ok('node-bundle-links-and-cards', bundle.paragraphs.length >= 3 && bundle.markdown.includes('[01:35]') && bundle.reviewCards.length >= 3 && bundle.reviewCards.length <= 5 && bundle.reviewCards.every(card => card.front.includes('[') && card.back.includes(BV) && card.back.includes('?p=2&t=')), bundle.reviewCards.length);
const courseMindmap = buildMindmapData({ topic: '傅里叶变换', material: bundle.material });
const materialBranch = courseMindmap.branches.find(branch => branch.label === '材料要点');
const materialLabels = materialBranch?.children.map(child => child.label) || [];
ok('node-mindmap-course-headings', materialLabels.length > 0 && materialLabels.length <= 6 && materialLabels[0].includes('[00:00]') && materialLabels.every(label => !label.includes('所选分P') && !/^https?:\/\//.test(label)), materialLabels);
const fallbackMindmap = buildMindmapData({
  material: '标题：测试\n课程：高等数学\n来源：https://www.bilibili.com/video/BV1xx411c7mD\n所选分P：\n- P2 · 时域与频域\n跳转：https://www.bilibili.com/video/BV1xx411c7mD?p=2\nhttps://example.com/not-a-point\n真正需要学习的知识点',
});
const fallbackLabels = fallbackMindmap.branches.find(branch => branch.label === '材料要点')?.children.map(child => child.label) || [];
ok('node-mindmap-filters-metadata', fallbackLabels.length === 1 && fallbackLabels[0] === '真正需要学习的知识点', fallbackLabels);

const mockCalls = [];
const mockFetch = async (url, options) => {
  mockCalls.push({ url, options });
  return new Response(JSON.stringify({
    code: 0,
    data: {
      bvid: BV,
      title: '高等数学 · 傅里叶变换',
      owner: { name: '数学公开课' },
      duration: 620,
      desc: '公开目录描述'.repeat(100),
      pages: [
        { page: 1, cid: 101, part: '信号与频率', duration: 210 },
        { page: 2, cid: 102, part: '时域与频域', duration: 220 },
        { page: 3, cid: 103, part: '相位与叠加', duration: 190 },
      ],
    },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
const apiApp = express();
apiApp.use(express.json());
mountCourseRoutes(apiApp, { fetchImpl: mockFetch });
const apiServer = apiApp.listen(0, '127.0.0.1');
await new Promise(resolve => apiServer.once('listening', resolve));
const apiBase = `http://127.0.0.1:${apiServer.address().port}`;

async function postMeta(input, origin) {
  const response = await fetch(`${apiBase}/api/course/bilibili-meta`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify({ input }),
  });
  return { status: response.status, body: await response.json() };
}

const invalid = await postMeta('BV123');
ok('api-invalid-bvid-400', invalid.status === 400, invalid);
const shortLink = await postMeta('https://b23.tv/abc');
ok('api-short-link-400', shortLink.status === 400 && shortLink.body.error.includes('暂不支持短链跳转'), shortLink);
const callsBeforeCrossOrigin = mockCalls.length;
const crossOrigin = await postMeta(BV, 'https://evil.example');
ok('api-cross-origin-403', crossOrigin.status === 403 && mockCalls.length === callsBeforeCrossOrigin, crossOrigin);
const mockMeta = await postMeta(`https://m.bilibili.com/video/${BV}`);
ok('api-mock-multip-200', mockMeta.status === 200 && mockMeta.body.ok && mockMeta.body.pages.length === 3 && mockMeta.body.desc.length === 400, mockMeta.body.pages?.length);
ok('api-fetch-guard-options', mockCalls.length === 1 && mockCalls[0].url === `https://api.bilibili.com/x/web-interface/view?bvid=${BV}` && mockCalls[0].options.redirect === 'error' && mockCalls[0].options.signal instanceof AbortSignal, mockCalls[0]?.url);

const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
app.stderr.on('data', chunk => { serverLog += chunk.toString(); });
app.stdout.on('data', chunk => { serverLog += chunk.toString(); });
async function waitUp() {
  for (let i = 0; i < 80; i++) {
    try { const response = await fetch(BASE + 'api/health'); if (response.ok) return true; } catch { /* not ready */ }
    await sleep(150);
  }
  return false;
}
ok('server-8809-up', await waitUp(), serverLog.slice(-500));

const downloadDir = await mkdtemp(path.join(tmpdir(), 'esh-course-download-'));
let browser;
const consoleErrors = [];
const badResponses = [];
const mockedRequests = [];
const tutorRequests = [];
try {
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', error => consoleErrors.push(`pageerror: ${error.message}`));
  page.on('response', response => { if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`); });
  page.on('dialog', dialog => dialog.accept());
  await page.setRequestInterception(true);
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/course/bilibili-meta') {
      mockedRequests.push(request.url());
      return request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(mockMeta.body),
      });
    }
    if (pathname === '/api/tutor/turn/stream') {
      tutorRequests.push({ url: request.url(), body: request.postData() || '' });
      return request.respond({
        status: 200,
        contentType: 'text/event-stream; charset=utf-8',
        body: 'event: delta\ndata: {"text":"模型追问：请解释频率尖峰为什么代表该频率分量更强。"}\n\nevent: done\ndata: {"reply":"模型追问：请解释频率尖峰为什么代表该频率分量更强。","pedagogicalMove":"probe"}\n\n',
      });
    }
    return request.continue();
  });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('llmProfiles', JSON.stringify([{ id: 'qa-model', name: 'QA Mock', baseUrl: 'https://mock-llm.test/v1', apiKey: 'test-key', model: 'qa-model' }]));
    localStorage.setItem('llmActiveId', 'qa-model');
  });
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);

  await page.evaluate(() => document.querySelector('.nav-item[data-view="learn"]').click());
  await page.waitForSelector('[data-action="open-course-ingest"]', { timeout: 15000 });
  ok('tutor-course-entry-visible', await page.evaluate(() => !!document.querySelector('[data-action="open-course-ingest"]')));
  await page.click('[data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-source', { timeout: 10000 });
  ok('course-tab-auto-selected', await page.evaluate(() => [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '网课收课')?.classList.contains('active')));
  ok('zero-courses-hide-select', await page.evaluate(() => !document.querySelector('.ph-course-select')));
  ok('main-disabled-before-transcript', await page.evaluate(() => document.querySelector('.ph-course-primary')?.disabled === true));

  await page.type('.ph-course-source-row input', `https://www.bilibili.com/video/${BV}`);
  await page.click('.ph-course-source-row button');
  await page.waitForSelector('.ph-course-meta', { timeout: 10000 });
  ok('browser-meta-multip', await page.evaluate(() => document.querySelectorAll('.ph-course-page input').length === 3 && document.querySelector('.ph-course-meta').textContent.includes('数学公开课')));
  ok('course-pages-class-no-literal', await page.evaluate(() => !!document.querySelector('.ph-course-pages') && !document.body.textContent.includes('ph-course-pages')));
  await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.ph-course-page input')];
    boxes[0].click();
  });
  await page.waitForFunction(() => !document.querySelectorAll('.ph-course-page input')[0].checked);
  await page.evaluate(() => document.querySelectorAll('.ph-course-page input')[1].click());
  await page.waitForFunction(() => document.querySelectorAll('.ph-course-page input')[1].checked);

  await page.click('.ph-course-text-tools button');
  await page.waitForFunction(() => document.querySelectorAll('.ph-course-preview-item').length >= 2);
  const previewLinks = await page.evaluate(() => [...document.querySelectorAll('a.ph-course-ts')].map(link => ({ href: link.href, target: link.target, rel: link.rel })));
  ok('preview-safe-bilibili-links', previewLinks.length >= 2 && previewLinks.every(link => link.href.includes(`bilibili.com/video/${BV}?p=2&t=`) && link.target === '_blank' && link.rel.includes('noopener')), previewLinks);

  await page.evaluate(() => [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '错题导入')?.click());
  await page.waitForSelector('.ph-textarea');
  const mistakeDraft = await page.$eval('.ph-textarea', textarea => textarea.value);
  ok('course-draft-isolated', mistakeDraft === '', mistakeDraft);
  await page.evaluate(() => [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '网课收课')?.click());
  await page.waitForSelector('.ph-course-textarea');
  ok('course-draft-retained', await page.$eval('.ph-course-textarea', textarea => textarea.value.includes('傅里叶变换')));

  await page.click('.ph-course-actions button:nth-child(2)');
  await page.waitForFunction(() => document.querySelector('.ph-course-result')?.textContent.includes('已存入课程材料库'));
  ok('material-saved', await page.evaluate(() => {
    const materials = JSON.parse(localStorage.getItem('verifyMaterials') || '[]');
    return materials.length === 1 && materials[0].fileType === 'paste' && materials[0].paragraphs.length >= 3;
  }));

  await page.click('.ph-course-actions button:nth-child(3)');
  await page.waitForFunction(() => document.querySelector('.ph-course-result')?.textContent.includes('已生成并存入'));
  ok('review-cards-saved', await page.evaluate(() => {
    const cards = JSON.parse(localStorage.getItem('reviewCards') || '[]');
    return cards.length >= 3 && cards.length <= 5 && cards.every(card => card.module === 'course' && /\[\d{2}:\d{2}\]/.test(card.front));
  }));

  await page.click('.ph-course-actions button:nth-child(4)');
  let downloaded = false;
  for (let i = 0; i < 50; i++) {
    const files = await readdir(downloadDir);
    if (files.some(file => file.startsWith('网课笔记-') && file.endsWith('.md'))) { downloaded = true; break; }
    await sleep(100);
  }
  ok('markdown-downloaded', downloaded, await readdir(downloadDir));

  await page.evaluate(() => document.getElementById('packHubClose').click());
  await page.evaluate(() => document.querySelector('.nav-item[data-view="review"]').click());
  await page.waitForSelector('.rv-tabs', { timeout: 15000 });
  await page.evaluate(() => [...document.querySelectorAll('.rv-tab')].find(button => button.textContent.includes('全部卡片库'))?.click());
  await page.waitForSelector('.rv-lib-card');
  ok('review-course-module-registered', await page.evaluate(() => {
    const badge = document.querySelector('.rv-lib-card .rc-badge.rc-course');
    const option = [...document.querySelectorAll('.rv-select option')].some(item => item.value === 'course' && item.textContent === '网课收课');
    return badge?.textContent === '网课收课' && option;
  }));

  await page.evaluate(() => document.querySelector('.nav-item[data-view="learn"]').click());
  await page.waitForSelector('[data-action="open-course-ingest"]');
  await page.click('[data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  await page.click('.ph-course-primary');
  await page.waitForSelector('#tutorMindmap svg', { timeout: 15000 });
  ok('studio-mindmap-rendered', await page.evaluate(() => {
    const panel = document.querySelector('#tutorMindmap');
    return !panel.hidden && !!panel.querySelector('svg') && getComputedStyle(panel).display !== 'none';
  }));
  const mindmapGeometry = await page.evaluate(() => {
    const svg = document.querySelector('#tutorMindmap svg');
    const text = svg?.textContent || '';
    const overflow = [];
    for (const group of svg?.querySelectorAll('g') || []) {
      const rect = group.querySelector('rect');
      const label = group.querySelector('text');
      if (!rect || !label) continue;
      const box = label.getBBox();
      const capsule = rect.getBBox();
      if (box.x < capsule.x - 0.5 || box.x + box.width > capsule.x + capsule.width + 0.5 || box.y < capsule.y - 0.5 || box.y + box.height > capsule.y + capsule.height + 0.5) {
        overflow.push({ text: label.textContent, box: { x: box.x, y: box.y, width: box.width, height: box.height }, capsule: { x: capsule.x, y: capsule.y, width: capsule.width, height: capsule.height } });
      }
    }
    return {
      hasTimestamp: text.includes('[00:00]'),
      metadataFree: !text.includes('所选分P') && !/https?:\/\//.test(text),
      overflow,
    };
  });
  ok('studio-mindmap-course-headings', mindmapGeometry.hasTimestamp && mindmapGeometry.metadataFree, mindmapGeometry);
  ok('studio-mindmap-labels-fit', mindmapGeometry.overflow.length === 0, mindmapGeometry.overflow);
  ok('studio-course-context-and-goals', await page.evaluate(() => {
    const text = document.querySelector('.tutor-root').textContent;
    return text.includes('来自: 网课收课') && text.includes('梳理本节知识脉络') && text.includes('完成 3 道验收题自测');
  }));
  ok('studio-toolbar-actions-kept', await page.evaluate(() => !!document.querySelector('[data-action="gen-quiz"]') && !!document.querySelector('[data-action="studio-probe"]')));
  const tutorResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('[data-action="studio-probe"]');
  await tutorResponse;
  await page.waitForFunction(() => document.querySelector('.tutor-root')?.textContent.includes('模型追问：'));
  const probeRequest = tutorRequests.map(item => {
    try { return JSON.parse(item.body); } catch { return null; }
  }).find(body => body?.userText?.includes('苏格拉底式追问'));
  ok('studio-probe-uses-configured-model', !!probeRequest && probeRequest.llmConfig?.model === 'qa-model' && probeRequest.userText.includes('不要直接给答案'), probeRequest?.userText);

  const overflows = [];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewport({ width, height });
    for (const light of [false, true]) {
      await page.evaluate(value => document.body.classList.toggle('light', value), light);
      await page.evaluate(() => {
        document.getElementById('packsBtn').click();
        document.getElementById('phTabImport').click();
        const tab = [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '网课收课');
        tab?.click();
      });
      await page.waitForSelector('#packHubOverlay.open .ph-course-source');
      await sleep(150);
      const geometry = await page.evaluate(() => {
        const modal = document.querySelector('.ph-modal');
        const main = document.querySelector('.main');
        const mr = modal.getBoundingClientRect();
        const ar = main.getBoundingClientRect();
        return {
          viewport: window.innerWidth,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          modalOverflow: modal.scrollWidth - modal.clientWidth,
          modalRight: mr.right,
          mainRight: ar.right,
        };
      });
      if (geometry.docOverflow > 1 || geometry.modalOverflow > 1 || geometry.modalRight > geometry.viewport + 1 || geometry.mainRight > geometry.viewport + 1) {
        overflows.push({ width, light, ...geometry });
      }
      await page.evaluate(() => document.getElementById('packHubClose').click());
    }
  }
  ok('zero-h-overflow-desktop-mobile-themes', overflows.length === 0, overflows);
  ok('zero-console-errors', consoleErrors.length === 0, [...new Set(consoleErrors)]);
  ok('zero-4xx-5xx', badResponses.length === 0, [...new Set(badResponses)]);
  ok('browser-api-mocked', mockedRequests.length === 1, mockedRequests.length);

  const swText = await (await fetch(BASE + 'sw.js')).text();
  const shellBlock = swText.slice(swText.indexOf('SHELL_ASSETS'), swText.indexOf('];'));
  ok('sw-v7-course-asset', swText.includes("VERSION = 'quiz-views-v7'") && shellBlock.includes('/src/course-ingest.js') && !/[\w-]+\.json/.test(shellBlock));
} catch (error) {
  ok('browser-suite-no-exception', false, error.stack || error.message);
} finally {
  await browser?.close().catch(() => {});
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 1500);
    app.once('exit', () => { clearTimeout(timer); resolve(); });
    app.kill();
  });
  await new Promise(resolve => apiServer.close(resolve));
  await rm(downloadDir, { recursive: true, force: true }).catch(() => {});
}

console.log(JSON.stringify({ pass: R.pass.length, fail: R.fail.length, checks: R.pass, failures: R.fail }, null, 2));
process.exit(R.fail.length ? 1 : 0);
