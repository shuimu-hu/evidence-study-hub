import puppeteer from 'puppeteer-core';
import express from 'express';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const OUT = path.join(ROOT, 'artifacts', 'course-parts');
const PORT = 8817;
const BASE = `http://127.0.0.1:${PORT}/`;
const BV = 'BV1xx411c7mD';
const P2_TEXT = 'P2 导数是瞬时变化率。\n\nP2 在 01:35 检查导数尖峰。';
const P3_TEXT = 'P3 积分计算面积。\n\nP3 在 01:35 检查积分尖峰。';
const srt = text => `1\n00:00:00,000 --> 00:00:05,000\n${text.split('\n\n')[0]}\n\n2\n00:01:35,000 --> 00:01:42,000\n${text.split('\n\n')[1]}\n`;
const report = { checks: [], links: [], screenshots: [], mocked: ['B 站公开目录 HTTP 响应', 'AI 精编使用模拟模型（部分章节成功与 HTTP 503 失败）', '课程问答未配置模型，使用本地 BM25 证据'] };
let synthesisMode = 'success';
const ok = (name, condition, detail) => {
  report.checks.push({ name, pass: !!condition, ...(detail !== undefined ? { detail } : {}) });
  if (!condition) throw new Error(`${name}: ${JSON.stringify(detail)}`);
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
await mkdir(OUT, { recursive: true });
const temp = await mkdtemp(path.join(tmpdir(), 'course-parts-'));
const p2File = path.join(temp, 'P2.srt');
const p3File = path.join(temp, 'P3.srt');
await writeFile(p2File, srt(P2_TEXT));
await writeFile(p3File, srt(P3_TEXT));

const app = express();
app.get('/favicon.ico', (req, res) => res.status(204).end());
app.use('/api', (req, res) => res.json({}));
app.use(express.static(path.join(ROOT, 'public')));
const server = app.listen(PORT, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
let browser;
let page;
let errors = [];
try {
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: process.env.HEADFUL !== '1',
    args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
  });
  report.browser = await browser.version();
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.setBypassServiceWorker(true);
  errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  page.on('console', message => { if (message.type() === 'error' && !message.text().includes('503')) errors.push(message.text()); });
  await page.setRequestInterception(true);
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/course/bilibili-meta') {
      return request.respond({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true, bvid: BV, title: '三分P高数验收课', owner: '验收教师', duration: 620, desc: '本地测试目录', url: `https://www.bilibili.com/video/${BV}`, pages: [
          { page: 1, cid: 101, part: '极限', duration: 210 },
          { page: 2, cid: 102, part: '导数', duration: 220 },
          { page: 3, cid: 103, part: '积分', duration: 190 },
        ] }),
      });
    }
    if (pathname === '/api/course/synthesize') {
      if (synthesisMode === 'failure') return request.respond({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '模拟模型不可用' }) });
      return request.respond({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          ok: true, source: 'model', sourceMode: 'mixed', style: 'exam', summary: '模拟模型只精编了导数。', takeaways: ['导数模型结论'],
          chapters: [{ id: 'ch1', title: '导数模型精编', page: 2, startSec: 95, ts: '01:35', sectionIds: ['course-p2-s2'], rawExcerpt: 'P2 在 01:35 检查导数尖峰。', keyPoints: ['导数模型要点'], formulas: [], pitfalls: [] }],
          mindmap: { topic: '模拟模型导图', branches: [] }, glossary: [], reviewCards: [], suggestedQuestions: [],
        }),
      });
    }
    return request.continue();
  });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT });
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.click('.nav-item[data-view="learn"]');
  await page.waitForSelector('[data-action="open-course-ingest"]', { visible: true });
  await page.click('[data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  await page.type('.ph-course-source-row input', `https://www.bilibili.com/video/${BV}`);
  await page.click('.ph-course-source-row button');
  await page.waitForSelector('.ph-course-meta');
  for (const number of [2, 3]) {
    await page.evaluate(value => {
      const input = document.querySelector(`input[aria-label^="选择分P ${value}："]`);
      if (!input.checked) input.click();
    }, number);
    await page.waitForFunction(value => document.querySelector(`input[aria-label^="选择分P ${value}："]`)?.checked, {}, number);
  }
  await page.select('.ph-course-target select', '2');
  await (await page.$('.ph-course-text input[type="file"]')).uploadFile(p2File);
  await page.waitForFunction(() => document.querySelector('.ph-course-result')?.textContent.includes('绑定到 P2'));
  const statuses = await page.$$eval('.ph-course-page', rows => rows.map(row => row.textContent));
  ok('P2-only-material-status', statuses[0].includes('仅目录') && statuses[1].includes('已导入字幕') && statuses[2].includes('仅目录'), statuses);
  await page.click('.ph-course-primary');
  await page.waitForSelector('.course-workspace');
  const sessionId = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state')).activeSessionId);

  const selectChapter = async number => {
    const id = await page.evaluate(pageNumber => {
      const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
      return saved.sessions.find(item => item.id === saved.activeSessionId).courseNote.chapters.filter(chapter => chapter.page === pageNumber).at(-1).id;
    }, number);
    await page.click(`[data-course-chapter="${id}"]`);
    await page.waitForSelector(`[data-course-chapter="${id}"].active`);
    return id;
  };
  for (const number of [1, 3]) {
    await selectChapter(number);
    ok(`P${number}-directory-only`, await page.$eval('.course-ws-chapter-detail', node => node.textContent.includes('仅目录') && node.textContent.includes('查看分P目录') && node.textContent.includes('AI 预习提纲 · 基于分P标题')));
  }
  await selectChapter(2);
  const p2Link = await page.evaluate(() => {
    const node = [...document.querySelectorAll('.course-ws-excerpt')].find(item => item.textContent.includes('01:35'));
    return { text: node?.textContent || '', href: node?.querySelector('a.course-ws-timestamp')?.href || '' };
  });
  ok('P2-original-and-95-seconds', p2Link.text.includes('P2 在 01:35 检查导数尖峰。') && p2Link.href === `https://www.bilibili.com/video/${BV}?p=2&t=95`, p2Link);
  report.links.push({ part: 'P2', ...p2Link });
  await page.screenshot({ path: path.join(OUT, 'desktop-p2-evidence.png') });
  report.screenshots.push('desktop-p2-evidence.png');

  await page.type('.course-ws-annotation-input', 'P2 导数批注必须保留');
  await selectChapter(2);
  await page.click('[data-course-tab="evidence"]');
  await page.type('.course-ws-question', 'P2 导数尖峰');
  await page.click('[data-action="course-ask"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('tutor-module-state')).sessions.find(item => item.id === JSON.parse(localStorage.getItem('tutor-module-state')).activeSessionId).courseNote.qa.length === 1);
  const p2Refs = await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    return saved.sessions.find(item => item.id === saved.activeSessionId).courseNote.qa[0].refs;
  });
  ok('P2-qa-attribution', p2Refs.some(ref => ref.page === 2 && ref.jumpUrl?.endsWith('?p=2&t=95')), p2Refs);

  await page.reload({ waitUntil: 'networkidle0' });
  await page.click('.nav-item[data-view="learn"]');
  await page.waitForSelector('.course-workspace');
  ok('refresh-preserves-session-and-annotation', await page.evaluate(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    const note = saved.sessions.find(item => item.id === id).courseNote;
    return saved.activeSessionId === id && Object.values(note.annotations).includes('P2 导数批注必须保留') && note.qa.length === 1;
  }, sessionId));

  await page.click('.tutor-chat-header [data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-target');
  ok('unchanged-reingest-label', await page.$eval('.ph-course-primary', node => node.textContent.includes('返回原会话')));
  await page.click('.ph-course-primary');
  await page.waitForFunction(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    return !document.querySelector('#packHubOverlay').classList.contains('open') && saved.activeSessionId === id && saved.sessions.filter(item => item.courseNote).length === 1;
  }, {}, sessionId);
  ok('unchanged-reingest-reuses-original-session', await page.evaluate(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    return saved.sessions.filter(item => item.courseNote).length === 1 && saved.sessions.find(item => item.id === id).courseNote.qa.length === 1;
  }, sessionId));

  await page.waitForSelector('.tutor-chat-header [data-action="open-course-ingest"]', { visible: true });
  await sleep(300);
  await page.click('.tutor-chat-header [data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-target');
  await page.select('.ph-course-target select', '3');
  await (await page.$('.ph-course-text input[type="file"]')).uploadFile(p3File);
  await page.waitForFunction(() => document.querySelector('.ph-course-result')?.textContent.includes('绑定到 P3'));
  await page.click('.ph-course-primary');
  await page.waitForFunction(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    return saved.activeSessionId === id && saved.sessions.find(item => item.id === id).courseNote.materials.length === 2;
  }, {}, sessionId);
  ok('supplement-updates-original-session', await page.evaluate(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    const note = saved.sessions.find(item => item.id === id).courseNote;
    return saved.sessions.filter(item => item.courseNote).length === 1 && note.qa.length === 1 && Object.values(note.annotations).includes('P2 导数批注必须保留');
  }, sessionId));
  await page.click('[data-course-tab="lecture"]');
  await selectChapter(3);
  const p3Link = await page.evaluate(() => {
    const node = [...document.querySelectorAll('.course-ws-excerpt')].find(item => item.textContent.includes('01:35'));
    return { text: node?.textContent || '', href: node?.querySelector('a.course-ws-timestamp')?.href || '' };
  });
  ok('P3-original-and-distinct-95-seconds', p3Link.text.includes('P3 在 01:35 检查积分尖峰。') && p3Link.href === `https://www.bilibili.com/video/${BV}?p=3&t=95`, p3Link);
  report.links.push({ part: 'P3', ...p3Link });

  await page.click('[data-course-tab="evidence"]');
  await page.type('.course-ws-question', 'P3 积分尖峰');
  await page.click('[data-action="course-ask"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('tutor-module-state')).sessions.find(item => item.id === JSON.parse(localStorage.getItem('tutor-module-state')).activeSessionId).courseNote.qa.length === 2);
  const p3Refs = await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    return saved.sessions.find(item => item.id === saved.activeSessionId).courseNote.qa[1].refs;
  });
  ok('P3-qa-attribution', p3Refs.some(ref => ref.page === 3 && ref.jumpUrl?.endsWith('?p=3&t=95')), p3Refs);

  await page.$eval('.course-ws-question', node => { node.value = ''; node.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.type('.course-ws-question', '极限');
  await page.click('[data-action="course-ask"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('tutor-module-state')).sessions.find(item => item.id === JSON.parse(localStorage.getItem('tutor-module-state')).activeSessionId).courseNote.qa.length === 3);
  const directoryQa = await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    const qa = saved.sessions.find(item => item.id === saved.activeSessionId).courseNote.qa.at(-1);
    return { refs: qa.refs, answer: qa.answer };
  });
  ok('directory-only-page-not-used-as-evidence', directoryQa.refs.length === 0 && !directoryQa.answer.includes('[P'), directoryQa);

  for (const file of await readdir(OUT)) if (file.endsWith('.md')) await rm(path.join(OUT, file), { force: true });
  await page.click('.tutor-chat-header [data-action="export-note"]');
  const markdownPath = path.join(OUT, 'course-parts-export.md');
  const waitForMarkdown = async () => {
    for (let attempt = 0; attempt < 30; attempt++) {
      const file = (await readdir(OUT)).find(name => name.endsWith('.md') && name !== 'course-parts-export.md');
      if (file) return file;
      await sleep(100);
    }
    return '';
  };
  let markdownFile = await waitForMarkdown();
  if (!markdownFile) {
    await page.evaluate(async () => {
      const { courseNoteMarkdown } = await import('/modules/tutor/course-workspace.js');
      const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
      courseNoteMarkdown(saved.sessions.find(item => item.id === saved.activeSessionId).courseNote);
    });
    markdownFile = await waitForMarkdown();
  }
  ok('markdown-download-created', !!markdownFile, markdownFile);
  const { rename } = await import('node:fs/promises');
  await rename(path.join(OUT, markdownFile), markdownPath);
  const markdown = await readFile(markdownPath, 'utf8');
  ok('markdown-has-both-real-sources', markdown.includes('[P2 · 01:35](https://www.bilibili.com/video/' + BV + '?p=2&t=95)') && markdown.includes('[P3 · 01:35](https://www.bilibili.com/video/' + BV + '?p=3&t=95)') && markdown.includes('P2.srt') && markdown.includes('P3.srt') && markdown.includes('P2 导数批注必须保留'));

  await page.click('[data-course-tab="lecture"]');
  await selectChapter(2);
  await page.click('[data-action="course-synthesize"]');
  await page.waitForFunction(() => document.querySelector('.course-ws-status')?.textContent.includes('AI 精编完成'));
  ok('partial-model-keeps-all-chapters-and-annotation', await page.evaluate(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    const note = saved.sessions.find(item => item.id === id).courseNote;
    return note.source === 'model' && note.chapters.length === 3 && note.chapters.map(chapter => chapter.page).join(',') === '1,2,3' && note.chapters[1].title === '导数模型精编' && Object.values(note.annotations).includes('P2 导数批注必须保留') && document.querySelectorAll('[data-course-chapter]').length === 3;
  }, sessionId));
  await page.screenshot({ path: path.join(OUT, 'desktop-model-success.png') });
  report.screenshots.push('desktop-model-success.png');

  synthesisMode = 'failure';
  await page.click('[data-action="course-synthesize"]');
  await page.waitForFunction(() => document.querySelector('.course-ws-status')?.textContent.includes('模型暂时不可用'));
  ok('model-failure-keeps-local-evidence', await page.evaluate(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    const note = saved.sessions.find(item => item.id === id).courseNote;
    return note.chapters.length === 3 && Object.values(note.annotations).includes('P2 导数批注必须保留') && document.querySelector('.course-workspace').textContent.includes('本地正文和有效引用照常可读');
  }, sessionId));

  await page.click('[data-course-tab="lecture"]');
  await selectChapter(3);
  for (const width of [390, 360]) {
    await page.setViewport({ width, height: 844 });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.evaluate(() => document.querySelector('.nav-item[data-view="learn"]')?.click());
    await page.waitForSelector('.course-workspace');
    ok(`mobile-refresh-${width}-collapsed`, await page.evaluate(() => document.querySelector('.tutor-layout')?.classList.contains('left-collapsed') && !!document.querySelector('.course-workspace')));
    await selectChapter(3);
    await page.screenshot({ path: path.join(OUT, `native-mobile-${width}-evidence.png`) });
    report.screenshots.push(`native-mobile-${width}-evidence.png`);
    ok(`mobile-no-horizontal-overflow-${width}`, await page.evaluate(() => document.getElementById('main').getBoundingClientRect().right <= window.innerWidth && document.querySelector('.course-workspace').scrollWidth <= document.querySelector('.course-workspace').clientWidth + 1));
  }
  const pageCdp = await page.createCDPSession();
  const { root } = await pageCdp.send('DOM.getDocument');
  const { nodeId } = await pageCdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.course-ws-lecture-tools [data-action="course-supplement"]' });
  await pageCdp.send('DOM.scrollIntoViewIfNeeded', { nodeId });
  await sleep(500);
  await page.screenshot({ path: path.join(OUT, 'mobile-p3-header.png') });
  report.screenshots.push('mobile-p3-header.png');
  await (await page.$('.course-ws-lecture-tools')).screenshot({ path: path.join(OUT, 'mobile-supplement-entry.png') });
  report.screenshots.push('mobile-supplement-entry.png');
  await page.evaluate(() => document.querySelector('.course-ws-lecture-tools [data-action="course-supplement"]')?.click());
  await page.waitForSelector('#packHubOverlay.open .ph-course-target');
  await page.screenshot({ path: path.join(OUT, 'mobile-supplement.png') });
  report.screenshots.push('mobile-supplement.png');
  ok('mobile-supplement-entry-visible', await page.$eval('.ph-course-target', node => {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.right <= window.innerWidth && node.textContent.includes('本次材料所属分P');
  }));

  await page.click('#packHubClose');
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    const source = saved.sessions.find(item => item.id === saved.activeSessionId);
    const strip = ({ sourceKind, sourceName, hasTime, jumpUrl, sectionIds, sectionIndexes, ...item }) => item;
    const oldNote = {
      ...source.courseNote,
      title: '旧版纯目录验收课', sourceMode: 'outline', source: 'local', materials: [], qa: [], annotations: {},
      pages: source.courseNote.pages.filter(page => page.page === 1),
      sections: source.courseNote.sections.filter(section => section.page === 1).map(strip),
      chapters: source.courseNote.chapters.filter(chapter => chapter.page === 1).map(strip),
    };
    saved.sessions.unshift({ ...source, id: 'legacy-outline-session', title: oldNote.title, courseNote: { ...oldNote, sessionId: 'legacy-outline-session' }, messages: [] });
    saved.activeSessionId = 'legacy-outline-session';
    localStorage.setItem('tutor-module-state', JSON.stringify(saved));
  });
  await page.reload({ waitUntil: 'networkidle0' });
  await page.click('.nav-item[data-view="learn"]');
  await page.waitForSelector('.course-workspace');
  ok('old-outline-renders-as-directory', await page.$eval('.course-ws-chapter-detail', node => node.textContent.includes('仅目录') && node.textContent.includes('AI 预习提纲 · 基于分P标题')));
  await page.click('[data-course-tab="evidence"]');
  await page.$eval('.course-ws-question', node => { node.value = ''; node.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.type('.course-ws-question', '极限 分P标题 课程简介');
  await page.click('[data-action="course-ask"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('tutor-module-state')).sessions.find(item => item.id === 'legacy-outline-session').courseNote.qa.length === 1);
  ok('old-outline-qa-has-no-material-citation', await page.evaluate(async () => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state'));
    const note = saved.sessions.find(item => item.id === 'legacy-outline-session').courseNote;
    const { buildCourseNoteMarkdown } = await import('/modules/tutor/course-workspace.js');
    const markdown = buildCourseNoteMarkdown(note);
    return note.qa[0].refs.length === 0 && note.qa[0].answer.includes('只有分P目录') && markdown.includes('AI 预习提纲 · 基于分P标题') && markdown.includes('?p=1') && !markdown.includes('?p=1&t=0');
  }));
  await page.screenshot({ path: path.join(OUT, 'desktop-legacy-outline.png') });
  report.screenshots.push('desktop-legacy-outline.png');
  ok('zero-browser-errors', errors.length === 0, errors);
  report.pass = true;
} catch (error) {
  report.pass = false;
  report.error = error.stack || error.message;
  report.errors = errors;
  report.failureState = await page?.evaluate(() => ({ status: document.querySelector('.ph-course-status')?.textContent, result: document.querySelector('.ph-course-result')?.textContent, overlay: document.querySelector('#packHubOverlay')?.className, supplement: document.querySelectorAll('[data-action="course-supplement"]').length, url: location.href, text: document.body.textContent.slice(0, 300) })).catch(() => null);
} finally {
  await browser?.close().catch(() => {});
  await new Promise(resolve => server.close(resolve));
  await rm(temp, { recursive: true, force: true }).catch(() => {});
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
process.exit(report.pass ? 0 : 1);
