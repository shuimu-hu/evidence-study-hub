import puppeteer from 'puppeteer-core';
import express from 'express';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractBvid as extractServerBvid, mountCourseRoutes } from '../../server/course-ingest.js';
import { buildCourseBundle, buildLocalCourseNote, buildOutlineSectionsFromPages, extractBvid, formatTs, parseTranscript } from '../../public/src/course-ingest.js';
import { buildMindmapData } from '../../public/modules/tutor/concept-canvas.js';
import { buildCourseSearchIndex, buildLocalEvidenceAnswer, searchCourseEvidence, tokenizeCourseText } from '../../public/modules/tutor/course-workspace.js';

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

function minimalPdf() {
  const content = 'BT /F1 12 Tf 72 720 Td (PDF text layer) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(text);
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, end]);
}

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

const localNote = buildLocalCourseNote({
  meta: { bvid: BV, title: '傅里叶变换', owner: '数学公开课', pages: [{ page: 2, cid: 22, part: '第二节', duration: 600 }] },
  selectedPages: [{ page: 2 }],
  title: '傅里叶变换',
  sections: srtSections,
  style: 'exam',
});
const noteTimestamps = new Set(localNote.sections.map(section => section.ts));
const nodeDepth = node => 1 + Math.max(0, ...node.children.map(nodeDepth));
ok('node-local-course-note', localNote.source === 'local' && localNote.chapters.length > 0 && localNote.reviewCards.length > 0 && localNote.sections.every(section => noteTimestamps.has(section.ts)), localNote.chapters.length);
ok('node-local-mindmap-four-layers', localNote.mindmap.branches.every(branch => nodeDepth(branch) === 3), localNote.mindmap.branches.map(nodeDepth));
const searchIndex = buildCourseSearchIndex(localNote);
const evidenceHits = searchCourseEvidence(searchIndex, '频域尖峰为什么更强', 3);
ok('node-course-bm25', evidenceHits.length > 0 && evidenceHits[0].ts === '01:35' && evidenceHits[0].ref === 'P1' && evidenceHits[0].text.includes('尖峰'), evidenceHits.map(hit => ({ ts: hit.ts, score: hit.score })));
ok('node-course-evidence-answer', buildLocalEvidenceAnswer('频域尖峰为什么更强', evidenceHits).includes('[P1]') && tokenizeCourseText('傅里叶变换').includes('傅里'));
const outlineMeta = {
  bvid: BV, title: '公开速成课！！', owner: '公开教师', desc: '课程简介',
  pages: [{ page: 1, cid: 101, part: '信号与频率', duration: 210 }, { page: 2, cid: 102, part: '时域与频域', duration: 220 }],
};
const outlineSections = buildOutlineSectionsFromPages(outlineMeta, [1, 2]);
const outlineNote = buildLocalCourseNote({ meta: outlineMeta, selectedPages: [1, 2], sections: outlineSections, sourceMode: 'outline' });
ok('node-outline-independent-pages', outlineSections.length === 2 && outlineSections[1].heading === 'P2 · 时域与频域' && outlineNote.sourceMode === 'outline' && outlineNote.chapters.length === 2 && outlineNote.chapters.map(chapter => chapter.page).join(',') === '1,2' && outlineNote.chapters[1].durationLabel === '03:40' && outlineNote.sections[1].jumpUrl.includes('?p=2&t=0'), outlineNote.chapters.map(chapter => chapter.page));
ok('node-outline-human-copy', outlineNote.chapters[0].keyPoints[0] === '本集主题：信号与频率（时长 03:30）' && outlineNote.chapters[0].keyPoints[1] === '所属课程：公开速成课！！ · UP 主：公开教师' && outlineNote.chapters[0].keyPoints[2] === '课程简介：课程简介' && outlineNote.chapters[0].keyPoints[3].startsWith('研学指引：') && outlineNote.takeaways.join('|') === 'P1 · 信号与频率（03:30）|P2 · 时域与频域（03:40）' && !outlineNote.chapters.flatMap(chapter => chapter.keyPoints).join(' ').includes('分P序号：'), outlineNote.takeaways);
const punctuationNote = buildLocalCourseNote({
  meta: { bvid: BV, title: '速成课！！' },
  selectedPages: [{ page: 1 }],
  title: '速成课！！',
  sections: [{ index: 1, startSec: 0, ts: '00:00', heading: '连续标点', text: '速成课！！ 。 ! 下一句。' }],
});
ok('node-course-sentences-no-punctuation-fragments', punctuationNote.chapters[0].keyPoints.join('|') === '速成课！！|下一句。', punctuationNote.chapters[0].keyPoints);
const annotatedNote = { ...localNote, annotations: { [localNote.chapters[0].id]: '独特批注口诀' } };
const annotationHits = searchCourseEvidence(buildCourseSearchIndex(annotatedNote), '独特批注口诀', 1);
ok('node-course-annotations-indexed', annotationHits.length === 1, annotationHits.map(hit => hit.ts));

const mockCalls = [];
let mockCourseTitle = '高等数学 · 傅里叶变换';
const mockFetch = async (url, options) => {
  mockCalls.push({ url, options });
  return new Response(JSON.stringify({
    code: 0,
    data: {
      bvid: BV,
      title: mockCourseTitle,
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
let page;
const consoleErrors = [];
const badResponses = [];
const mockedRequests = [];
const synthesisRequests = [];
const tutorRequests = [];
let failNextSynthesis = false;
let expectedSynthesisFailure = false;
try {
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
  });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('console', message => {
    if (message.type() === 'error' && !(expectedSynthesisFailure && message.text().includes('503'))) consoleErrors.push(message.text());
  });
  page.on('pageerror', error => consoleErrors.push(`pageerror: ${error.message}`));
  page.on('response', response => {
    if (response.status() >= 400 && !(expectedSynthesisFailure && response.status() === 503 && response.url().endsWith('/api/course/synthesize'))) badResponses.push(`${response.status()} ${response.url()}`);
  });
  page.on('dialog', dialog => dialog.accept());
  await page.setRequestInterception(true);
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/course/bilibili-meta') {
      mockedRequests.push(request.url());
      return request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...mockMeta.body, title: mockCourseTitle }),
      });
    }
    if (pathname === '/api/course/synthesize') {
      synthesisRequests.push({ url: request.url(), body: request.postData() || '' });
      if (failNextSynthesis) {
        failNextSynthesis = false;
        return request.respond({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: '模型暂时不可用' }),
        });
      }
      return request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...localNote, ok: true, source: 'model' }),
      });
    }
    if (pathname === '/api/tutor/turn/stream') {
      const body = request.postData() || '';
      tutorRequests.push({ url: request.url(), body });
      const isEvidenceQuestion = body.includes('只依据参考段落回答');
      const answer = isEvidenceQuestion
        ? '[P1] [01:35] 频域中的尖峰表示信号在这个频率上特别强。'
        : '模型追问：请解释频率尖峰为什么代表该频率分量更强。';
      return request.respond({
        status: 200,
        contentType: 'text/event-stream; charset=utf-8',
        body: `event: delta\ndata: ${JSON.stringify({ text: answer })}\n\nevent: done\ndata: ${JSON.stringify({ reply: answer, pedagogicalMove: isEvidenceQuestion ? 'evidence' : 'probe' })}\n\n`,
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

  const docxPath = path.join(downloadDir, 'minimal.docx');
  const docxBytes = storedZip({ 'word/document.xml': '<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>中文课程原文</w:t></w:r></w:p><w:p><w:r><w:t>English course paragraph</w:t></w:r></w:p></w:body></w:document>' });
  await writeFile(docxPath, docxBytes);
  const docxInput = await page.$('.ph-course-drop + input');
  await docxInput.uploadFile(docxPath);
  await page.waitForFunction(() => document.querySelector('.ph-course-textarea')?.value.includes('中文课程原文'));
  ok('course-docx-real-text', await page.evaluate(() => {
    const text = document.querySelector('.ph-course-textarea').value;
    const preview = document.querySelector('.ph-course-preview').textContent;
    return text.includes('中文课程原文') && text.includes('English course paragraph') && preview.includes('中文课程原文') && !text.includes('[object Object]') && !preview.includes('[object Object]');
  }));
  await page.evaluate(() => {
    const textarea = document.querySelector('.ph-course-textarea');
    textarea.value = '';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });

  const pdfPath = path.join(downloadDir, 'minimal.pdf');
  await writeFile(pdfPath, minimalPdf());
  const pdfInput = await page.$('.ph-course-drop + input');
  await pdfInput.uploadFile(pdfPath);
  await page.waitForFunction(() => document.querySelector('.ph-course-textarea')?.value.includes('PDF text layer'));
  ok('course-pdf-real-text', await page.evaluate(() => document.querySelector('.ph-course-textarea').value.includes('PDF text layer') && !document.querySelector('.ph-course-preview').textContent.includes('[object Object]')));
  ok('read-pdf-no-options-safe', await page.evaluate(async () => {
    const { readPdf } = await import('/src/views/pdf-import.js');
    const file = new File([Uint8Array.from(atob('JVBERi0xLjQKJSVFT0Y='), char => char.charCodeAt(0))], 'invalid.pdf');
    try { await readPdf(file); } catch (error) { return !/signal|onPage/.test(error.message); }
    return false;
  }));
  await page.evaluate(() => {
    const textarea = document.querySelector('.ph-course-textarea');
    textarea.value = '';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });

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
  await page.waitForFunction(() => {
    const view = document.querySelector('.view-learn');
    return !!view && !view.classList.contains('view-in-down') && !view.classList.contains('view-in-up');
  });
  await page.click('[data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  await page.click('.ph-course-primary');
  await page.waitForSelector('.course-workspace', { timeout: 15000 });
  const courseLayout = await page.evaluate(() => {
    const workspace = document.querySelector('.tutor-course-workspace');
    const oldMap = document.querySelector('#tutorMindmap');
    return {
      height: workspace?.getBoundingClientRect().height || 0,
      oldMapHidden: !!oldMap?.hidden && getComputedStyle(oldMap).display === 'none',
      duplicateChatHidden: !document.querySelector('#tutor-messages, .tutor-quick-actions, .tutor-input-area'),
      duplicateToolsHidden: !document.querySelector('[data-action="toggle-mindmap"], [data-action="studio-probe"]'),
      keptTools: !!document.querySelector('[data-action="toggle-visual"]') && !!document.querySelector('[data-action="gen-quiz"]') && !!document.querySelector('[data-action="export-note"]'),
    };
  });
  ok('course-workspace-full-height-exclusive', courseLayout.height >= 580 && courseLayout.oldMapHidden && courseLayout.duplicateChatHidden && courseLayout.duplicateToolsHidden && courseLayout.keptTools, courseLayout);
  ok('studio-course-context-and-goals', await page.evaluate(() => {
    const text = document.querySelector('.tutor-root').textContent;
    return text.includes('来自: 网课收课') && text.includes('梳理本节知识脉络') && text.includes('完成 3 道验收题自测');
  }));
  ok('course-workspace-active', await page.evaluate(() => {
    const workspace = document.querySelector('.course-workspace');
    return !!workspace && workspace.querySelectorAll('.course-ws-style').length === 4 && !workspace.querySelector('select');
  }));
  ok('course-workspace-safe-links', await page.evaluate(() => [...document.querySelectorAll('.course-workspace a')].every(link => /^https?:$/.test(new URL(link.href).protocol) && link.target === '_blank' && link.rel.includes('noopener'))));

  await page.evaluate(() => [...document.querySelectorAll('.course-ws-style')].find(button => button.textContent === '学术严谨')?.click());
  await page.waitForFunction(() => document.querySelector('.course-ws-style.active')?.textContent === '学术严谨');
  const synthesisResponse = page.waitForResponse(response => response.url().endsWith('/api/course/synthesize'));
  await page.click('[data-action="course-synthesize"]');
  await synthesisResponse;
  await page.waitForFunction(() => document.querySelector('.course-ws-status')?.textContent.includes('AI 精编完成'));
  const synthesisRequest = JSON.parse(synthesisRequests.at(-1).body);
  ok('course-synthesis-configured-style-and-model', synthesisRequest.style === 'academic' && synthesisRequest.llmConfig?.model === 'qa-model' && synthesisRequest.sections.some(section => section.ts === '01:35'), synthesisRequest.style);
  ok('course-synthesis-key-not-persisted', await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.sessions?.some(session => session.courseNote) && !JSON.stringify(saved.sessions.map(session => session.courseNote)).includes('apiKey') && !JSON.stringify(saved.sessions.map(session => session.courseNote)).includes('test-key');
  }));

  await page.click('[data-course-tab="mindmap"]');
  await page.waitForSelector('.course-ws-map svg');
  const firstFramePreview = await page.evaluate(() => {
    const preview = document.querySelector('[data-course-node-preview]');
    return {
      text: preview?.textContent?.trim() || '',
      hasTimestamp: !!preview?.querySelector('.course-ws-timestamp'),
      hasAsk: [...(preview?.querySelectorAll('button') || [])].some(button => button.textContent === '围绕此节点问 AI'),
    };
  });
  ok('course-mindmap-first-frame-preview', firstFramePreview.text.length > 0 && firstFramePreview.hasTimestamp && firstFramePreview.hasAsk, firstFramePreview);
  const mindmapGeometry = await page.evaluate(() => {
    const svg = document.querySelector('.course-ws-map svg');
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
    return { metadataFree: !text.includes('所选分P') && !/https?:\/\//.test(text), overflow };
  });
  ok('course-mindmap-metadata-free', mindmapGeometry.metadataFree, mindmapGeometry);
  ok('course-mindmap-labels-fit', mindmapGeometry.overflow.length === 0, mindmapGeometry.overflow);

  const nodeQuestionRequests = tutorRequests.length;
  const nodeAnswerResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('.course-ws-node-ask');
  await nodeAnswerResponse;
  await page.waitForFunction(() => document.querySelector('[data-course-tab="evidence"]')?.getAttribute('aria-selected') === 'true' && document.querySelector('[data-course-answer]')?.textContent.includes('[P1]') && !!document.querySelector('.course-ws-evidence'));
  const nodeQuestionRequest = JSON.parse(tutorRequests.at(-1).body);
  ok('course-node-ask-ai-three-way-link', tutorRequests.length === nodeQuestionRequests + 1 && nodeQuestionRequest.userText.includes('核心原理与易错点') && nodeQuestionRequest.llmConfig?.model === 'qa-model', nodeQuestionRequest.userText.slice(0, 120));
  ok('course-node-answer-and-evidence', await page.evaluate(() => {
    const answer = document.querySelector('[data-course-answer]')?.textContent || '';
    const cards = [...document.querySelectorAll('.course-ws-evidence')];
    return answer.includes('[P1]') && cards.length > 0 && cards.every(card => (card.textContent || '').trim().length > 0);
  }));

  await page.click('[data-course-answer] [data-course-citation="[P1]"]');
  await page.waitForFunction(() => document.querySelector('[data-course-tab="lecture"]')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('[data-course-chapter-detail].is-located'));
  ok('course-answer-page-citation-locates-chapter', await page.evaluate(() => {
    const detail = document.querySelector('[data-course-chapter-detail]');
    return !!detail?.querySelector('.course-ws-timestamp') && detail.classList.contains('is-located');
  }));

  await page.click('[data-course-tab="evidence"]');
  await page.type('.course-ws-question', '频域尖峰为什么更强');
  const requestsBeforeSubmit = tutorRequests.length;
  const evidenceResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('[data-action="course-ask"]');
  await evidenceResponse;
  await page.waitForFunction(() => document.querySelector('[data-course-answer]')?.textContent.includes('[P1]'));
  await sleep(50);
  const evidenceRequest = JSON.parse(tutorRequests.at(-1).body);
  ok('course-evidence-submit-single-request', tutorRequests.length === requestsBeforeSubmit + 1, { before: requestsBeforeSubmit, after: tutorRequests.length });
  ok('course-bm25-evidence-ui', await page.evaluate(() => [...document.querySelectorAll('.course-ws-evidence')].some(card => card.textContent.includes('尖峰')) && !!document.querySelector('.course-ws-evidence .course-ws-ref')));
  ok('course-qa-grounding-request', evidenceRequest.context.includes('尖峰') && evidenceRequest.userText.includes('只依据参考段落回答') && evidenceRequest.llmConfig?.model === 'qa-model', evidenceRequest.context.slice(0, 120));
  ok('course-current-and-history-citations-clickable', await page.evaluate(() => !!document.querySelector('[data-course-answer] [data-course-citation="[P1]"]') && !!document.querySelector('.course-ws-qa-history [data-course-citation="[P1]"]') && !!document.querySelector('.course-ws-qa-history [data-course-citation="[01:35]"]')));
  await page.click('.course-ws-qa-history [data-course-citation="[01:35]"]');
  await page.waitForFunction(() => document.querySelector('[data-course-tab="lecture"]')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('[data-course-chapter-detail].is-located'));
  ok('course-history-timestamp-locates-chapter', await page.evaluate(() => !!document.querySelector('[data-course-chapter-detail].is-located .course-ws-timestamp')));

  await page.type('.course-ws-annotation-input', '尖峰口诀：先看频率，再查幅度。');
  ok('course-annotation-auto-persisted', await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const session = saved.sessions?.find(item => item.courseNote);
    return Object.values(session?.courseNote?.annotations || {}).some(value => value.includes('先看频率，再查幅度'));
  }));
  await page.evaluate(() => {
    const search = document.querySelector('[data-course-lecture-search]');
    search.value = '尖峰口诀';
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => document.querySelector('.course-ws-search-count')?.textContent.includes('1 章'));
  ok('course-lecture-search-filters-chapters', await page.evaluate(() => document.querySelectorAll('.course-ws-chapter').length === 1 && document.querySelector('.course-ws-chapter-detail')?.textContent.includes('傅里叶变换')));
  await page.evaluate(() => {
    const search = document.querySelector('[data-course-lecture-search]');
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForSelector('[data-course-lecture-search]');
  const chapterAskResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('.course-ws-chapter-ask');
  await chapterAskResponse;
  await page.waitForFunction(() => document.querySelector('[data-course-tab="evidence"]')?.getAttribute('aria-selected') === 'true' && document.querySelector('[data-course-answer]')?.textContent.includes('[P1]'));
  ok('course-chapter-ask-shortcut', await page.evaluate(() => document.querySelector('.course-ws-question')?.value.includes('核心原理与易错点')));

  for (const file of await readdir(downloadDir)) if (file.endsWith('.md')) await rm(path.join(downloadDir, file), { force: true });
  await page.click('[data-action="export-note"]');
  let topExportFile = '';
  for (let i = 0; i < 50; i++) {
    const file = (await readdir(downloadDir)).find(item => item.endsWith('.md'));
    if (file) { topExportFile = file; break; }
    await sleep(100);
  }
  const topExportMarkdown = topExportFile ? await readFile(path.join(downloadDir, topExportFile), 'utf8') : '';
  ok('course-topbar-export-full-note', topExportMarkdown.includes('我的批注 / 口诀') && topExportMarkdown.includes('先看频率，再查幅度') && topExportMarkdown.includes('循证问答') && topExportMarkdown.includes('课程原文'), topExportFile);

  await page.click('[data-course-tab="review"]');
  const reviewCountBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('reviewCards') || '[]').length + JSON.parse(localStorage.getItem('tutor-review-cards') || '[]').length);
  await page.evaluate(() => document.querySelector('.course-ws-review-card')?.click());
  ok('course-review-card-flip', await page.evaluate(() => document.querySelector('.course-ws-review-card')?.classList.contains('flipped')));
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-review-actions button')].find(button => button.textContent === '全部存入复习中心')?.click());
  const reviewCountAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('reviewCards') || '[]').length + JSON.parse(localStorage.getItem('tutor-review-cards') || '[]').length);
  ok('course-review-cards-saved', reviewCountAfter > reviewCountBefore, { reviewCountBefore, reviewCountAfter });
  for (const file of await readdir(downloadDir)) if (file.endsWith('.md')) await rm(path.join(downloadDir, file), { force: true });
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-review-actions button')].find(button => button.textContent === '导出讲义 Markdown')?.click());
  let workspaceExported = false;
  for (let i = 0; i < 50; i++) {
    const files = await readdir(downloadDir);
    if (files.some(file => file.endsWith('.md'))) { workspaceExported = true; break; }
    await sleep(100);
  }
  ok('course-workspace-markdown-export', workspaceExported, await readdir(downloadDir));

  failNextSynthesis = true;
  expectedSynthesisFailure = true;
  const fallbackResponse = page.waitForResponse(response => response.url().endsWith('/api/course/synthesize'));
  await page.click('[data-action="course-synthesize"]');
  await fallbackResponse;
  await page.waitForFunction(() => document.querySelector('.course-workspace')?.textContent.includes('已无缝切换为本地精编'));
  expectedSynthesisFailure = false;
  ok('course-synthesis-local-fallback', await page.evaluate(() => document.querySelector('.course-workspace')?.textContent.includes('本地精编') && document.querySelector('.course-ws-status')?.textContent.includes('模型暂时不可用')));

  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluate(() => document.body.classList.add('light'));
  await page.click('[data-course-tab="mindmap"]');
  await page.waitForSelector('.course-ws-map svg');
  const lightSvgContrast = await page.evaluate(() => {
    const texts = [...document.querySelectorAll('.course-ws-map svg g[role="button"] text')];
    const leaf = texts.find(text => text.getAttribute('fill') === 'var(--text)');
    const fill = getComputedStyle(leaf).fill;
    const background = getComputedStyle(document.querySelector('.course-ws-map .mm-svg-box')).backgroundColor;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    const rgb = color => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const luminance = color => {
      const values = rgb(color).map(value => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
    };
    const textLuminance = luminance(fill);
    const backgroundLuminance = luminance(background);
    return {
      fill,
      dynamicFill: leaf.getAttribute('fill'),
      rgb: rgb(fill),
      contrast: (Math.max(textLuminance, backgroundLuminance) + 0.05) / (Math.min(textLuminance, backgroundLuminance) + 0.05),
    };
  });
  ok('course-svg-light-theme-leaf-contrast', lightSvgContrast.dynamicFill === 'var(--text)' && lightSvgContrast.contrast >= 4.5 && lightSvgContrast.rgb.reduce((sum, value) => sum + value, 0) < 600, lightSvgContrast);
  const darkSvgFill = await page.evaluate(() => {
    document.body.classList.remove('light');
    const texts = [...document.querySelectorAll('.course-ws-map svg g[role="button"] text')];
    const leaf = texts.find(text => text.getAttribute('fill') === 'var(--text)');
    return getComputedStyle(leaf).fill;
  });
  ok('course-svg-theme-switch-live', darkSvgFill !== lightSvgContrast.fill, { light: lightSvgContrast.fill, dark: darkSvgFill });
  for (const file of await readdir(downloadDir)) if (file.endsWith('.svg')) await rm(path.join(downloadDir, file), { force: true });
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-map .mm-btn')].find(button => button.textContent.includes('导出 SVG'))?.click());
  let svgExportFile = '';
  for (let i = 0; i < 50; i++) {
    const file = (await readdir(downloadDir)).find(item => item.endsWith('.svg'));
    if (file) { svgExportFile = file; break; }
    await sleep(100);
  }
  const svgExport = svgExportFile ? await readFile(path.join(downloadDir, svgExportFile), 'utf8') : '';
  ok('course-svg-export-static-colors', !!svgExportFile && !svgExport.includes('var(--') && svgExport.includes('fill=') && svgExport.includes('stroke='), svgExportFile);

  await page.click('[data-course-tab="evidence"]');
  await page.type('.course-ws-question', '请总结频域尖峰');
  const isolationFirstResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('[data-action="course-ask"]');
  await isolationFirstResponse;
  await page.waitForSelector('[data-course-answer]');
  const firstCourseId = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId);
  await page.click('.tutor-chat-header [data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  await page.evaluate(() => document.querySelector('.ph-course-primary')?.click());
  await page.waitForFunction(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.activeSessionId !== id && !!saved.sessions?.find(session => session.id === saved.activeSessionId)?.courseNote;
  }, {}, firstCourseId);
  await page.waitForSelector('.course-workspace');
  const secondCourseId = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId);
  await page.waitForSelector('[data-course-tab="mindmap"]', { visible: true });
  await page.evaluate(() => document.querySelector('[data-course-tab="mindmap"]')?.click());
  await page.waitForFunction(() => document.querySelector('[data-course-tab="mindmap"]')?.getAttribute('aria-selected') === 'true');
  const secondSelectedNode = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('.course-ws-map g[role="button"]')];
    nodes[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return document.querySelector('[data-course-node-preview] strong')?.textContent || '';
  });
  await page.evaluate(id => document.querySelector(`[data-session="${id}"]`)?.click(), firstCourseId);
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId === id, {}, firstCourseId);
  await page.waitForFunction(() => document.querySelector('[data-course-tab="evidence"]')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('[data-course-answer]') && !!document.querySelector('.course-ws-evidence'));
  ok('course-state-isolated-by-session-id', firstCourseId !== secondCourseId && await page.evaluate(() => !!document.querySelector('[data-course-answer]')?.textContent.includes('[P1]') && !!document.querySelector('.course-ws-evidence')));
  await page.evaluate(id => document.querySelector(`[data-session="${id}"]`)?.click(), secondCourseId);
  await page.waitForFunction(() => document.querySelector('[data-course-tab="mindmap"]')?.getAttribute('aria-selected') === 'true');
  await page.waitForSelector('.course-ws-map svg');
  ok('course-selected-node-isolated-by-session-id', await page.evaluate(label => document.querySelector('[data-course-node-preview] strong')?.textContent === label, secondSelectedNode), secondSelectedNode);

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
  const workspaceOverflows = [];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewport({ width, height });
    await page.evaluate(() => document.querySelector('.nav-item[data-view="learn"]').click());
    await page.waitForSelector('.course-workspace');
    for (const light of [false, true]) {
      await page.evaluate(value => document.body.classList.toggle('light', value), light);
      const geometry = await page.evaluate(() => {
        const workspace = document.querySelector('.course-workspace');
        return {
          viewport: window.innerWidth,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          workspaceOverflow: workspace.scrollWidth - workspace.clientWidth,
        };
      });
      if (geometry.docOverflow > 1 || geometry.workspaceOverflow > 1) workspaceOverflows.push({ width, light, ...geometry });
    }
  }
  ok('course-workspace-no-h-overflow', workspaceOverflows.length === 0, workspaceOverflows);

  await page.setViewport({ width: 1440, height: 900 });
  await page.click('[data-mode="free"]');
  await page.waitForSelector('[data-action="start-free"]');
  await page.type('[data-field="topic"]', '普通自由研学回归');
  await page.click('[data-action="start-free"]');
  await page.waitForFunction(() => document.querySelector('.tutor-root')?.textContent.includes('普通自由研学回归'));
  ok('free-session-without-course-workspace', await page.evaluate(() => !document.querySelector('.course-workspace') && !!document.querySelector('.tutor-chat-header') && !!document.querySelector('#tutor-messages') && !!document.querySelector('.tutor-quick-actions') && !!document.querySelector('.tutor-input-area') && !!document.querySelector('[data-action="toggle-mindmap"]') && !!document.querySelector('[data-action="studio-probe"]')));
  await page.click('[data-mode="feynman"]');
  await page.waitForSelector('[data-action="start-feynman-free"]');
  await page.type('[data-field="feynman-topic"]', '熵为什么增加');
  await page.click('[data-action="start-feynman-free"]');
  await page.waitForFunction(() => document.querySelector('.tutor-root')?.textContent.includes('费曼讲解：熵为什么增加'));
  ok('feynman-session-without-course-workspace', await page.evaluate(() => !document.querySelector('.course-workspace') && !!document.querySelector('.tutor-feynman-badge') && !!document.querySelector('#tutor-messages') && !!document.querySelector('.tutor-input-area') && !!document.querySelector('[data-action="toggle-mindmap"]') && !!document.querySelector('[data-action="studio-probe"]') && document.querySelector('.tutor-root')?.textContent.includes('零基础追问')));
  await page.setViewport({ width: 390, height: 844 });
  await page.evaluate(() => document.querySelector('[data-mode="free"]')?.click());
  await page.waitForSelector('[data-action="start-free"]');
  await page.evaluate(() => {
    if (document.querySelector('.tutor-layout')?.classList.contains('left-collapsed')) document.querySelector('[data-action="toggle-left"]')?.click();
  });
  await page.waitForFunction(() => !document.querySelector('.tutor-layout')?.classList.contains('left-collapsed'));
  const mobilePreviousSessionId = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId);
  await page.evaluate(() => document.querySelector('[data-action="open-course-ingest"]')?.click());
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  await page.evaluate(() => document.querySelector('.ph-course-primary')?.click());
  await page.waitForFunction(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.activeSessionId !== id && !!saved.sessions?.find(session => session.id === saved.activeSessionId)?.courseNote && document.querySelector('.tutor-layout')?.classList.contains('left-collapsed') && !!document.querySelector('.course-workspace');
  }, {}, mobilePreviousSessionId);
  ok('course-mobile-auto-collapses-mentor-drawer', await page.evaluate(() => document.querySelector('.tutor-layout')?.classList.contains('left-collapsed') && !document.querySelector('#tutor-messages, .tutor-input-area') && document.querySelector('.tutor-course-workspace')?.getBoundingClientRect().height >= 580));

  await page.setViewport({ width: 1440, height: 900 });
  mockCourseTitle = '高等数学速成课！！';
  await page.evaluate(() => document.querySelector('[data-action="open-course-ingest"]')?.click());
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  await page.evaluate(() => {
    const title = document.querySelector('.ph-course-title');
    title.value = '';
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const outlineMetaResponse = page.waitForResponse(response => response.url().endsWith('/api/course/bilibili-meta'));
  await page.click('.ph-course-source-row button');
  await outlineMetaResponse;
  await page.waitForFunction(() => document.querySelector('.ph-course-meta-title strong')?.textContent === '高等数学速成课！！');
  await page.evaluate(() => {
    const textarea = document.querySelector('.ph-course-textarea');
    textarea.value = '';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    const boxes = [...document.querySelectorAll('.ph-course-page input')];
    [true, true, false].forEach((checked, index) => { if (boxes[index].checked !== checked) boxes[index].click(); });
  });
  await page.waitForFunction(() => document.querySelector('.ph-course-primary')?.textContent.includes('按已选 2 个分P进入研学工作台'));
  ok('outline-mode-unlocks-all-actions', await page.evaluate(() => [...document.querySelectorAll('.ph-course-actions button')].every(button => !button.disabled) && document.querySelector('.ph-course-preview .ph-card-head').textContent.includes('已选 2 个分P目录（无字幕模式）')));
  const outlinePreviewLinks = await page.evaluate(() => [...document.querySelectorAll('.ph-course-preview a.ph-course-ts')].map(link => link.href));
  ok('outline-preview-page-links', outlinePreviewLinks.length === 2 && outlinePreviewLinks[0].includes('?p=1&t=0') && outlinePreviewLinks[1].includes('?p=2&t=0'), outlinePreviewLinks);
  await page.click('[data-action="course-outline-enter"]');
  await page.waitForFunction(() => document.querySelector('.course-workspace')?.textContent.includes('公开分P目录'));
  await page.waitForSelector('.course-ws-chapter-heading a.course-ws-page-link');
  ok('outline-workspace-two-chapters', await page.evaluate(() => {
    const workspace = document.querySelector('.course-workspace');
    const links = [...workspace.querySelectorAll('.course-ws-chapter-heading a.course-ws-page-link')].map(link => link.href);
    return workspace.querySelectorAll('[data-course-chapter]').length === 2 && links.length === 1 && links[0].includes('?p=1&t=0') && workspace.textContent.includes('公开分P目录') && !workspace.textContent.includes('[object Object]');
  }));
  const outlineCopyCheck = await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const note = saved.sessions?.find(item => item.id === saved.activeSessionId)?.courseNote;
    const punctuationOnly = /^[\s。！？!?；;，,、.…—–-]+$/;
    const visibleCore = [...document.querySelectorAll('.course-ws-takeaways li, .course-ws-chapter-detail .course-ws-points li')].map(item => item.textContent.trim());
    const generated = [...(note?.takeaways || []), ...(note?.chapters || []).flatMap(chapter => chapter.keyPoints || [])];
    return {
      title: note?.title,
      workspaceHasTitle: document.querySelector('.course-workspace')?.textContent.includes('高等数学速成课！！'),
      visibleCore,
      generated,
      firstPoint: note?.chapters?.[0]?.keyPoints?.[0],
      valid: note?.title === '高等数学速成课！！' && document.querySelector('.course-workspace')?.textContent.includes('高等数学速成课！！') && visibleCore.every(text => text && !punctuationOnly.test(text) && !text.includes('分P序号：')) && generated.every(text => !punctuationOnly.test(text) && !text.includes('分P序号：')) && note?.chapters?.[0]?.keyPoints?.[0] === '本集主题：信号与频率（时长 03:30）',
    };
  });
  ok('outline-exclamation-title-human-copy', outlineCopyCheck.valid, outlineCopyCheck);
  ok('outline-rail-without-duplicate-page-capsules', await page.evaluate(() => {
    const rail = document.querySelector('.course-ws-chapter-rail');
    const buttons = [...rail.querySelectorAll('.course-ws-chapter')];
    return rail.querySelectorAll('a.course-ws-page-link').length === 0 && buttons.map(button => button.querySelector('.course-ws-chapter-ts')?.textContent).join('|') === 'P1 · 03:30|P2 · 03:40' && buttons.map(button => button.querySelector('.course-ws-chapter-title')?.textContent).join('|') === '信号与频率|时域与频域';
  }));
  ok('outline-heading-single-bilibili-link', await page.evaluate(() => {
    const heading = document.querySelector('.course-ws-chapter-heading');
    const links = [...heading.querySelectorAll('a.course-ws-page-link')];
    return links.length === 1 && links[0].href.includes('?p=1&t=0') && links[0].textContent === 'P1 · 03:30 ↗' && heading.querySelectorAll('.course-ws-timestamp').length === 0;
  }));
  const outlineSavedPages = await page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(item => item.courseNote?.sourceMode === 'outline');
    return session?.courseNote?.chapters?.map(chapter => chapter.page) || [];
  });
  ok('outline-session-pages-persisted', outlineSavedPages.join(',') === '1,2', outlineSavedPages);
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-chapter')][1]?.click());
  const secondChapterLink = await page.$eval('.course-ws-chapter-heading a.course-ws-page-link', link => link.href);
  ok('outline-second-chapter-page-link', secondChapterLink.includes('?p=2&t=0'), secondChapterLink);
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-style')].find(button => button.textContent === '学术严谨')?.click());
  await page.waitForFunction(() => document.querySelector('.course-ws-style.active')?.textContent === '学术严谨');
  ok('outline-style-preserves-pages', await page.evaluate(() => {
    const note = JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(item => item.courseNote?.sourceMode === 'outline')?.courseNote;
    return note?.sourceMode === 'outline' && note.chapters.length === 2 && note.chapters.map(chapter => chapter.page).join(',') === '1,2' && !document.querySelector('.course-workspace').textContent.includes('[object Object]');
  }));
  const chapterHeadingStyle = await page.$eval('.course-ws-chapter-heading h3', node => {
    const style = getComputedStyle(node);
    return { transform: style.textTransform, spacing: style.letterSpacing, margin: style.marginBottom };
  });
  ok('chapter-heading-no-global-uppercase', chapterHeadingStyle.transform === 'none' && (chapterHeadingStyle.spacing === '0px' || chapterHeadingStyle.spacing === 'normal') && chapterHeadingStyle.margin === '0px', chapterHeadingStyle);

  await page.click('.tutor-studio-bar [data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  ok('course-reingest-reopens-import-modal', await page.evaluate(() => !!document.querySelector('.tutor-studio-bar [data-action="open-course-ingest"]') && !!document.querySelector('#packHubOverlay.open .ph-course-source')));
  await page.evaluate(() => document.getElementById('packHubClose').click());
  await page.waitForFunction(() => !document.getElementById('packHubOverlay')?.classList.contains('open'));

  const navigationCourseId = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId);
  const sessionCountBeforeReturn = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions.length);
  const desktopBackStyle = await page.$eval('[data-action="back-welcome"]', button => {
    const style = getComputedStyle(button);
    const rect = button.getBoundingClientRect();
    return { display: style.display, border: style.borderTopWidth, width: rect.width, height: rect.height };
  });
  ok('course-back-button-compact-borderless-desktop', desktopBackStyle.display !== 'none' && desktopBackStyle.border === '0px' && desktopBackStyle.width > 0 && desktopBackStyle.width < 90 && desktopBackStyle.height <= 30, desktopBackStyle);
  await page.click('[data-action="back-welcome"]');
  await page.waitForSelector('.tutor-welcome');
  ok('course-return-welcome-retains-session', await page.evaluate(({ id, count }) => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.activeSessionId === null && saved.sessions.length === count && !!document.querySelector(`[data-session="${id}"]`) && !document.querySelector('.course-workspace');
  }, { id: navigationCourseId, count: sessionCountBeforeReturn }));
  await page.evaluate(id => document.querySelector(`[data-session="${id}"]`)?.click(), navigationCourseId);
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId === id && !!document.querySelector('.course-workspace')?.textContent.includes('公开分P目录'), {}, navigationCourseId);
  ok('course-return-session-restores-workspace', await page.evaluate(id => {
    const note = JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(session => session.id === id)?.courseNote;
    return note?.sourceMode === 'outline' && note.chapters.map(chapter => chapter.page).join(',') === '1,2' && document.querySelector('.course-ws-style.active')?.textContent === '学术严谨';
  }, navigationCourseId));

  await page.setViewport({ width: 390, height: 844 });
  const mobileBackGeometry = await page.evaluate(() => {
    const button = document.querySelector('[data-action="back-welcome"]');
    const title = document.querySelector('.tutor-chat-title');
    const buttonRect = button.getBoundingClientRect();
    const titleRect = title.getBoundingClientRect();
    return {
      display: getComputedStyle(button).display,
      width: buttonRect.width,
      titleWidth: titleRect.width,
      titleFits: titleRect.right <= window.innerWidth + 1,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  ok('course-back-button-mobile-no-title-squeeze', mobileBackGeometry.display !== 'none' && mobileBackGeometry.width > 0 && mobileBackGeometry.titleWidth >= 60 && mobileBackGeometry.titleFits && mobileBackGeometry.docOverflow <= 1, mobileBackGeometry);
  await page.evaluate(() => document.querySelector('[data-action="back-welcome"]')?.click());
  await page.waitForSelector('.tutor-welcome');
  await page.evaluate(id => document.querySelector(`[data-session="${id}"]`)?.click(), navigationCourseId);
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId === id && !!document.querySelector('.course-workspace'), {}, navigationCourseId);
  ok('course-mobile-return-and-restore', await page.evaluate(() => !document.querySelector('.tutor-welcome') && !!document.querySelector('.course-workspace') && !!document.querySelector(`[data-session="${JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId}"]`)));
  await page.setViewport({ width: 1440, height: 900 });

  ok('zero-console-errors', consoleErrors.length === 0, [...new Set(consoleErrors)]);
  ok('zero-4xx-5xx', badResponses.length === 0, [...new Set(badResponses)]);
  ok('browser-api-mocked', mockedRequests.length === 2, mockedRequests.length);

  const wave7hSources = await Promise.all([
    'public/modules/tutor/tutor-view.js',
    'public/modules/tutor/course-workspace.js',
    'public/modules/tutor/concept-canvas.js',
    'public/src/import-center.js',
  ].map(file => readFile(path.join(ROOT, file), 'utf8')));
  ok('wave7h-zero-innerhtml-localhost', wave7hSources.every(source => !source.includes('innerHTML') && !/localhost|127\.0\.0\.1/.test(source)));

  const swText = await (await fetch(BASE + 'sw.js')).text();
  const shellBlock = swText.slice(swText.indexOf('SHELL_ASSETS'), swText.indexOf('];'));
  ok('sw-v11-course-assets', swText.includes("VERSION = 'quiz-views-v11'") && shellBlock.includes('/src/course-ingest.js') && shellBlock.includes('/modules/tutor/course-workspace.js') && shellBlock.includes('/src/chat-rail.js') && !/[\w-]+\.json/.test(shellBlock));
} catch (error) {
  const failureState = await page?.evaluate(() => ({
    activeSessionId: JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId,
    welcome: !!document.querySelector('.tutor-welcome'),
    workspace: !!document.querySelector('.course-workspace'),
    backButtons: document.querySelectorAll('[data-action="back-welcome"]').length,
    view: document.querySelector('.nav-item.active')?.dataset.view,
    viewport: window.innerWidth,
    collapsed: document.querySelector('.tutor-layout')?.classList.contains('left-collapsed'),
    activeCourseNote: !!JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(session => session.id === JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId)?.courseNote,
    workspaceHeight: document.querySelector('.tutor-course-workspace')?.getBoundingClientRect().height,
  })).catch(() => null);
  ok('browser-suite-no-exception', false, `${error.stack || error.message}\n${JSON.stringify(failureState)}`);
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
