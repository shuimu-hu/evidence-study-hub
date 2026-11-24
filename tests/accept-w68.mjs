// Wave 6.8 专项验收：docx/pptx 原生解析 + 刷题智能切题 + PDF 原页对照 + Studio（交互实验/思维导图/验收题/笔记）
// + PubMed/官方文档路由 + 证据卡直通辅助学习 + 公网安全守卫 + 标准 MCP Server。
// 自包含：脚本内自起应用服务（8796）；产物全部写入 tests/artifacts/w68-*。
// 运行：node tests/accept-w68.mjs（无需真实 API Key，不依赖外网）
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ART = new URL('./artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

/* ================= 最小合法 .docx / .pptx / .pdf 构造 ================= */
const CRC_TABLE = [...Array(256)].map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = b => { let c = 0xFFFFFFFF; for (const x of b) c = CRC_TABLE[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const data = Buffer.from(e.data);
    const comp = e.method === 8 ? zlib.deflateRawSync(data) : data;
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals), local = Buffer.concat(locals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, cd, eocd]);
}
const docxOf = paragraphs => makeZip([
  { name: '[Content_Types].xml', data: '<Types/>', method: 0 },
  { name: 'word/document.xml', data: `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${paragraphs.map(t => `<w:p><w:r><w:t>${t.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`, method: 8 },
]);
const slideXml = (title, body) => `<?xml version="1.0"?><p:sld xmlns:a="x"><a:p><a:r><a:t>${title}</a:t></a:r></a:p><a:p><a:r><a:t>${body}</a:t></a:r></a:p></p:sld>`;
const pptxBytes = makeZip([
  { name: 'ppt/slides/slide2.xml', data: slideXml('第二页：置信区间', '样本量越大区间越窄'), method: 8 },
  { name: 'ppt/slides/slide1.xml', data: slideXml('第一页：拉格朗日', '割线斜率等于某内点切线斜率'), method: 0 },
]);
function makePdf(pageTexts) {
  const objs = [];
  const n = pageTexts.length;
  const kids = pageTexts.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  objs.push(`<< /Type /Catalog /Pages 2 0 R >>`);
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`);
  pageTexts.forEach((text, i) => {
    const contentNum = 4 + i * 2;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${3 + n * 2} 0 R >> >> /Contents ${contentNum} 0 R >>`);
    const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objs.push(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`);
  let out = '%PDF-1.4\n';
  const offsets = [0];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
const docxBytes = docxOf(['随机分组可以均衡已知与未知混杂因素。', '组间平均差为 4 分，95% 置信区间为 1 至 7 分。']);
const examDocxBytes = docxOf([
  '1. 置信区间半宽与样本量的关系是？', 'A. 与 n 无关', 'B. 与 1/√n 成正比', 'C. 与 n 成正比', 'D. 与 n² 成正比', '答案：B', '解析：SE=σ/√n。',
  '2、随机分组能均衡未知混杂因素。', '答案：对', '解析：期望意义上均衡。',
  '第3题 一手来源包括哪些？', 'A. 论文原文', 'B. 官方原表', 'C. 百科转述', 'D. 法规全文', '答案：ABD', '解析：转述属二手。',
]);
const pdfBytes = makePdf(['Evidence page one: random assignment balances confounders.', 'Evidence page two: mean difference 4 points, CI 1 to 7.']);

/* ================= 应用服务 ================= */
const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: '8796', HOST: '127.0.0.1', ALLOW_LOCAL_WEBDAV: '', ALLOW_LOCAL_LLM: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
app.stderr.on('data', () => {});
app.stdout.on('data', () => {});
async function waitUp(port) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return true; } catch { /* 未就绪 */ }
    await sleep(200);
  }
  return false;
}
const BASE = 'http://127.0.0.1:8796/';

let browser;
try {
  ok('server-up', await waitUp(8796));

  /* ---------- 5a. 公网安全守卫（Node 直连） ---------- */
  const META = 'http://169.254.169.254/latest/meta-data';
  const L = { baseUrl: META, apiKey: 'x', model: 'm' };
  const guarded = [
    ['api/chat/stream', { messages: [{ role: 'user', content: 'hi' }], llm: L }],
    ['api/tutor/turn', { llmConfig: L, userText: 'hi', topic: 't', messages: [] }],
    ['api/tutor/turn/stream', { llmConfig: L, userText: 'hi', topic: 't', messages: [] }],
    ['api/analyze', { claim: '测试断言', paragraphs: [{ id: 'p1', label: '第1段', text: '原文。' }], previous: [], addedIds: [], llm: L }],
    ['api/webdav/sync', { action: 'test', url: META, username: 'u', password: 'p' }],
  ];
  for (const [path, body] of guarded) {
    const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    ok(`guard-meta-400-${path.replace(/\//g, '-')}`, r.status === 400, r.status);
    const r2 = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'null' }, body: JSON.stringify(body) });
    ok(`guard-origin-null-403-${path.replace(/\//g, '-')}`, r2.status === 403, r2.status);
  }
  // IPv4-mapped IPv6 十六进制元数据形态同样拦截
  const mapped = await fetch(BASE + 'api/webdav/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'test', url: 'http://[::ffff:a9fe:a9fe]/latest', username: 'u', password: 'p' }) });
  ok('guard-mapped-ipv6-meta-400', mapped.status === 400, mapped.status);
  // 反代头兼容：Origin 与 x-forwarded-host 一致时放行
  const proxied = await fetch(BASE + 'api/tutor/turn', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://study.example.com', 'x-forwarded-host': 'study.example.com' }, body: JSON.stringify({ userText: 'hi', topic: 't', messages: [] }) });
  ok('guard-proxy-origin-allowed', proxied.status === 200, proxied.status);
  // 回环部署放行本地 Mock / Ollama（连接失败应为 5xx 而非 400 拦截）
  const loop = await fetch(BASE + 'api/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ claim: '测试', paragraphs: [{ id: 'p1', label: '段', text: '内容。' }], previous: [], addedIds: [], llm: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'x', model: 'm' } }) });
  ok('guard-loopback-llm-allowed', loop.status !== 400, loop.status);

  /* ---------- 5b. 标准 MCP Server：initialize → tools/list → tools/call ---------- */
  const mcpResult = await new Promise((resolve) => {
    const child = spawn(process.execPath, ['mcp-server.mjs'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    const responses = [];
    const timer = setTimeout(() => { child.kill(); resolve({ timeout: true, responses }); }, 20000);
    child.stdout.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        responses.push(msg);
        if (msg.id === 1) {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
        } else if (msg.id === 2) {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'verify_claim', arguments: { claim: '组间平均差为 4 分，置信区间为 1 至 7 分', paragraphs: [{ id: 'p1', text: '随机分组后，组间平均差为 4 分，95% 置信区间为 1 至 7 分。' }, { id: 'p2', text: '今天天气很好。' }] } } }) + '\n');
        } else if (msg.id === 3) {
          clearTimeout(timer); child.kill(); resolve({ responses });
        }
      }
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'accept-w68', version: '1' } } }) + '\n');
  });
  const [init, list, call] = mcpResult.responses || [];
  ok('mcp-initialize', init?.result?.protocolVersion === '2024-11-05' && init?.result?.serverInfo?.name === 'evidence-study-hub', init?.result);
  ok('mcp-tools-list', JSON.stringify(list?.result?.tools?.map(t => t.name)) === JSON.stringify(['search_primary_sources', 'verify_claim']), list?.result?.tools?.map(t => t.name));
  let vc = null;
  try { vc = JSON.parse(call?.result?.content?.[0]?.text); } catch { /* fail below */ }
  ok('mcp-tools-call-verify-claim', call?.result?.isError === false && vc?.recall?.[0]?.paragraphId === 'p1' && vc?.numberChecks?.every(n => n.inSource), { hint: vc?.localHint, top: vc?.recall?.[0]?.spanId });

  /* ---------- 4a. PubMed / 官方文档路由（单元级，不依赖外网） ---------- */
  const { classify, buildWebQueries, scoreCandidate } = await import('../server/primary/router.js');
  const { searchPubmed } = await import('../server/primary/sources/academic.js');
  const medRoute = classify('某药物治疗高血压的随机对照临床试验疗效如何？');
  ok('route-pubmed-detected', medRoute.pubmed === true && typeof searchPubmed === 'function');
  const mdnQ = 'JavaScript fetch API 的 AbortController 参数怎么用？';
  const mdnRoute = classify(mdnQ);
  const mdnQueries = buildWebQueries(mdnRoute, mdnQ);
  ok('route-mdn-official-first', mdnRoute.docSites?.[0]?.name === 'MDN Web Docs' && mdnQueries[0]?.includes('site:developer.mozilla.org'), mdnQueries);
  ok('route-python-pytorch', classify('Python asyncio 文档').docSites?.[0]?.name === 'Python 官方文档' && classify('PyTorch autograd 用法').docSites?.[0]?.name === 'PyTorch Docs');
  const official = scoreCandidate({ url: 'https://developer.mozilla.org/en-US/docs/Web/API/fetch', relevance: 1 }, mdnRoute);
  const blog = scoreCandidate({ url: 'https://blog.csdn.net/x/article/1', relevance: 1 }, mdnRoute);
  ok('route-official-outranks-blog', official.score > blog.score + 8, { official: official.score, blog: blog.score });

  /* ================= 浏览器验收 ================= */
  browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [], bad = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
  page.on('dialog', d => d.accept());
  const shot = name => page.screenshot({ path: fileURLToPath(new URL(name, ART)) });
  const nav = async (view, ms = 800) => { await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view); await sleep(ms); };
  const visible = sel => page.evaluate(s => {
    const n = document.querySelector(s);
    if (!n || n.hidden) return false;
    const cs = getComputedStyle(n);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && n.getClientRects().length > 0;
  }, sel);
  async function waitFor(fn, timeout = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await fn()) return true;
      await sleep(200);
    }
    return false;
  }
  const clickText = (sel, t) => page.evaluate((s, tt) => {
    const node = [...document.querySelectorAll(s)].find(n => n.textContent.includes(tt));
    if (!node) return false;
    node.click();
    return true;
  }, sel, t);
  const setFile = (sel, bytes, name, type) => page.evaluate((s, b64, n, t) => {
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const file = new File([u8], n, { type: t });
    const dt = new DataTransfer();
    dt.items.add(file);
    const input = document.querySelector(s);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, sel, bytes.toString('base64'), name, type);

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('hub.tutorial.v1', 'done'); });
  await page.reload({ waitUntil: 'networkidle0' });

  /* ---------- 1a. .docx 导入依据核查 + 存入本地材料库 ---------- */
  await nav('verify', 700);
  const acceptAttr = await page.evaluate(() => document.getElementById('pdf-file').accept);
  ok('verify-accept-extended', acceptAttr.includes('.docx') && acceptAttr.includes('.pptx'), acceptAttr);
  await setFile('#pdf-file', docxBytes, '实验讲义.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  ok('docx-import-paragraphs', await waitFor(() => page.evaluate(() => {
    const labels = [...document.querySelectorAll('#source-list .source-heading')].map(l => l.textContent);
    return labels.length === 2 && labels[0].includes('第 1 段') && document.getElementById('pdf-status').textContent.includes('实验讲义.docx');
  })), await page.evaluate(() => document.getElementById('pdf-status').textContent));
  await shot('w68-docx-import.png');
  // 存入本地材料库
  await page.evaluate(() => document.getElementById('save-material').click());
  await sleep(300);
  await page.evaluate(() => {
    const dlg = document.querySelector('.mat-dialog');
    dlg.querySelector('input').value = '实验讲义（Word）';
    [...dlg.querySelectorAll('button')].find(b => b.textContent === '存入材料库').click();
  });
  await sleep(300);
  const matSaved = await page.evaluate(() => {
    const mats = JSON.parse(localStorage.getItem('verifyMaterials') || '[]');
    return { count: mats.length, type: mats[0]?.fileType, paras: mats[0]?.paragraphs.length };
  });
  ok('docx-save-material-library', matSaved.count === 1 && matSaved.type === 'docx' && matSaved.paras === 2, matSaved);

  /* ---------- 1b. .pptx 导入：页码标记 + 排序 ---------- */
  await setFile('#pdf-file', pptxBytes, '课件.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  ok('pptx-import-page-labels', await waitFor(() => page.evaluate(() => {
    const labels = [...document.querySelectorAll('#source-list .source-heading')].map(l => l.textContent);
    return labels.length === 2 && labels[0].includes('第 1 页') && labels[1].includes('第 2 页')
      && document.querySelector('#source-list blockquote').textContent.includes('拉格朗日');
  })), await page.evaluate(() => [...document.querySelectorAll('#source-list .source-heading')].map(l => l.textContent)));

  /* ---------- 2. PDF 原页 Canvas 对照 ---------- */
  await setFile('#pdf-file', pdfBytes, 'paper.pdf', 'application/pdf');
  ok('pdf-import-viewpage-btn', await waitFor(() => page.evaluate(() =>
    document.querySelectorAll('#source-list .view-page-btn').length >= 2)), await page.evaluate(() => document.getElementById('pdf-status').textContent));
  await page.evaluate(() => document.querySelector('#source-list .view-page-btn').click());
  ok('pdf-preview-canvas-visible', await waitFor(async () => (await visible('#pdfPagePreview')) && page.evaluate(() => {
    const c = document.querySelector('#pdfPagePreview canvas');
    return !!c && c.width > 0 && c.height > 0 && c.getBoundingClientRect().width > 100;
  })), await page.evaluate(() => ({ w: document.querySelector('#pdfPagePreview canvas')?.width, h: document.querySelector('#pdfPagePreview canvas')?.height })));
  const pageLabel1 = await page.evaluate(() => document.querySelector('.pdf-pp-page').textContent);
  await page.evaluate(() => [...document.querySelectorAll('.pdf-pp-btn')].find(b => b.textContent.includes('下一页')).click());
  await sleep(600);
  const pageLabel2 = await page.evaluate(() => document.querySelector('.pdf-pp-page').textContent);
  ok('pdf-preview-next-page', pageLabel1.includes('物理页 1') && pageLabel2.includes('物理页 2'), { pageLabel1, pageLabel2 });
  const wBefore = await page.evaluate(() => document.querySelector('#pdfPagePreview canvas').width);
  await page.evaluate(() => [...document.querySelectorAll('.pdf-pp-btn')].find(b => b.textContent.includes('放大')).click());
  await sleep(600);
  const wAfter = await page.evaluate(() => document.querySelector('#pdfPagePreview canvas').width);
  ok('pdf-preview-zoom', wAfter > wBefore, { wBefore, wAfter });
  await shot('w68-pdf-preview.png');
  await page.evaluate(() => [...document.querySelectorAll('.pdf-pp-btn')].find(b => b.textContent.includes('关闭')).click());
  await sleep(200);
  ok('pdf-preview-close', !(await visible('#pdfPagePreview')));
  // 切换文档（粘贴载入）后句柄释放：查看原页按钮消失
  await page.evaluate(() => {
    document.getElementById('material').value = '第一段纯文本。\n\n第二段纯文本。';
    document.getElementById('material').dispatchEvent(new Event('input'));
    document.getElementById('load-material').click();
  });
  await sleep(300);
  ok('pdf-handle-released-on-switch', await page.evaluate(() => document.querySelectorAll('#source-list .view-page-btn').length === 0));

  /* ---------- 1c. 刷题智能切题：粘贴整卷 + .docx 试卷 ---------- */
  await nav('practice', 1500);
  await clickText('.qz-toolbar .qz-btn', '⇧ 导入');
  await sleep(300);
  ok('smart-import-entry', await visible('.qz-smart-entry'));
  await page.evaluate(() => document.querySelector('.qz-smart-entry').click());
  await sleep(300);
  await clickText('.qz-modal .qz-btn', '填入示例整卷');
  await clickText('.qz-modal .qz-btn', '✂ 切题预览');
  ok('smart-split-preview', await waitFor(() => page.evaluate(() => document.querySelectorAll('.qz-smart-row').length === 3)), await page.evaluate(() => document.querySelectorAll('.qz-smart-row').length));
  const kinds = await page.evaluate(() => [...document.querySelectorAll('.qz-smart-row .qz-tag')].map(t => t.textContent));
  ok('smart-split-kinds', JSON.stringify(kinds) === JSON.stringify(['单选', '判断', '多选']), kinds);
  await clickText('.qz-modal-foot .qz-btn', '确认入库开刷');
  ok('smart-import-bank-live', await waitFor(() => page.evaluate(() => {
    const tab = document.querySelector('.qz-bank-tab.active');
    return tab?.textContent.includes('智能切题') && tab.querySelector('.n')?.textContent === '3'
      && !!document.querySelector('.qz-card') && document.querySelector('.qz-pos')?.textContent.includes('/ 3');
  })), await page.evaluate(() => document.querySelector('.qz-bank-tab.active')?.textContent));
  // .docx 试卷切题入库
  await clickText('.qz-toolbar .qz-btn', '⇧ 导入');
  await sleep(300);
  await page.evaluate(() => document.querySelector('.qz-smart-entry').click());
  await sleep(300);
  await setFile('.qz-modal input[type="file"][accept=".docx"]', examDocxBytes, '期中试卷.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  ok('smart-docx-parsed', await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.qz-notice')].some(n => n.textContent.includes('期中试卷.docx')))));
  await clickText('.qz-modal .qz-btn', '✂ 切题预览');
  await sleep(400);
  await clickText('.qz-modal-foot .qz-btn', '确认入库开刷');
  ok('smart-docx-bank-live', await waitFor(() => page.evaluate(() => {
    const tab = document.querySelector('.qz-bank-tab.active');
    return tab?.textContent.includes('期中试卷') && tab.querySelector('.n')?.textContent === '3' && !!document.querySelector('.qz-card');
  })), await page.evaluate(() => document.querySelector('.qz-bank-tab.active')?.textContent));

  /* ---------- 3. Studio：交互实验 / 思维导图 / 笔记 / 验收题 ---------- */
  // 配置无 Key 的本地占位模型（baseUrl+model 即可创建自由研学会话；apiKey 为空 → 验收题走本地模板，不发网络请求）
  await page.evaluate(() => {
    localStorage.setItem('llmProfiles', JSON.stringify([{ id: 'placeholder', name: '本地占位', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '', model: 'local' }]));
    localStorage.setItem('llmActiveId', 'placeholder');
  });
  await page.reload({ waitUntil: 'networkidle0' });
  await nav('learn', 1000);
  await page.evaluate(() => { document.querySelector('[data-field="topic"]').value = '拉格朗日中值定理'; });
  await page.evaluate(() => document.querySelector('[data-action="start-free"]').click());
  await sleep(500);
  ok('studio-bar-present', await page.evaluate(() =>
    ['toggle-visual', 'toggle-mindmap', 'gen-quiz', 'export-note'].every(a => !!document.querySelector(`.tutor-studio-bar [data-action="${a}"]`))));

  // 3a. 三套「预测 → 滑块实验 → 结论对照」
  await page.evaluate(() => document.querySelector('[data-action="toggle-visual"]').click());
  ok('concept-lab-open', await waitFor(() => visible('#tutorConceptLab')) && await page.evaluate(() => document.querySelectorAll('.cc-tab').length === 3));
  const labResults = [];
  for (let i = 0; i < 3; i++) {
    await page.evaluate(idx => document.querySelectorAll('.cc-tab')[idx].click(), i);
    await sleep(300);
    // 先预测（选正确直觉：第 2 项），再拖滑块
    await page.evaluate(() => { document.querySelectorAll('.cc-predict-opt input')[1].click(); });
    await sleep(200);
    const sliderInfo = await page.evaluate(() => {
      const sliders = [...document.querySelectorAll('.cc-slider')];
      const s = sliders[sliders.length - 1];
      s.value = s.max;
      s.dispatchEvent(new Event('input', { bubbles: true }));
      const canvas = document.querySelector('.cc-canvas');
      return { enabled: !s.disabled, canvasW: canvas?.width || 0, conclusion: document.querySelector('.cc-conclusion')?.textContent || '' };
    });
    labResults.push(sliderInfo);
    ok(`lab-${i + 1}-predict-slider-conclusion`, sliderInfo.enabled && sliderInfo.canvasW > 0 && sliderInfo.conclusion.includes('✓ 预测与实验一致'), { canvasW: sliderInfo.canvasW, conclusion: sliderInfo.conclusion.slice(0, 60) });
  }
  await page.evaluate(() => document.querySelectorAll('.cc-tab')[0].click());
  await sleep(300);
  await shot('w68-concept-lab.png');

  // 3b. SVG 思维导图：节点渲染 / 折叠 / 缩放 / 导出
  await page.evaluate(() => document.querySelector('[data-action="toggle-mindmap"]').click());
  ok('mindmap-svg-nodes', await waitFor(() => page.evaluate(() => {
    const svg = document.querySelector('#tutorMindmap svg');
    return !!svg && svg.querySelectorAll('g').length >= 4 && svg.textContent.includes('学习目标') && svg.textContent.includes('拉格朗日');
  })), await page.evaluate(() => document.querySelector('#tutorMindmap svg')?.querySelectorAll('g').length));
  const collapseInfo = await page.evaluate(() => {
    const svg = document.querySelector('#tutorMindmap svg');
    const before = svg.querySelectorAll('g').length;
    const branch = [...svg.querySelectorAll('g')].find(g => g.textContent.includes('学习目标'));
    branch.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const afterCollapse = document.querySelector('#tutorMindmap svg').querySelectorAll('g').length;
    const branch2 = [...document.querySelectorAll('#tutorMindmap svg g')].find(g => g.textContent.includes('学习目标'));
    branch2.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const afterExpand = document.querySelector('#tutorMindmap svg').querySelectorAll('g').length;
    return { before, afterCollapse, afterExpand };
  });
  ok('mindmap-collapse-expand', collapseInfo.afterCollapse < collapseInfo.before && collapseInfo.afterExpand === collapseInfo.before, collapseInfo);
  const zoomInfo = await page.evaluate(() => {
    const w0 = document.querySelector('#tutorMindmap svg').getAttribute('width');
    [...document.querySelectorAll('.mm-btn')].find(b => b.textContent === '+').click();
    const w1 = document.querySelector('#tutorMindmap svg').getAttribute('width');
    return { w0: Number(w0), w1: Number(w1) };
  });
  ok('mindmap-zoom', zoomInfo.w1 > zoomInfo.w0, zoomInfo);
  const svgExport = await page.evaluate(async () => {
    let captured = null;
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = b => { captured = b; return orig(b); };
    [...document.querySelectorAll('.mm-btn')].find(b => b.textContent.includes('导出 SVG')).click();
    URL.createObjectURL = orig;
    return captured ? await captured.text() : '';
  });
  ok('mindmap-export-svg', svgExport.includes('<svg') && svgExport.includes('学习目标') && svgExport.includes('xmlns="http://www.w3.org/2000/svg"'), { len: svgExport.length });
  await shot('w68-mindmap.png');

  // 3c. 导出 Markdown 笔记
  const noteExport = await page.evaluate(async () => {
    let captured = null, name = '';
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = b => { captured = b; return orig(b); };
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { name = this.download || ''; return origClick.call(this); };
    document.querySelector('[data-action="export-note"]').click();
    HTMLAnchorElement.prototype.click = origClick;
    URL.createObjectURL = orig;
    return { name, text: captured ? await captured.text() : '' };
  });
  ok('export-md-note', noteExport.name.endsWith('.md') && noteExport.text.includes('# 学习笔记') && noteExport.text.includes('拉格朗日中值定理') && noteExport.text.includes('## 学习目标'), { name: noteExport.name });

  // 3d. 生成 3 道验收题 → 跳转刷题并加载 3 题（免 Key 本地模板兜底）
  await page.evaluate(() => document.querySelector('[data-action="gen-quiz"]').click());
  ok('gen-quiz-jump-3-questions', await waitFor(() => page.evaluate(() => {
    const tab = document.querySelector('.qz-bank-tab.active');
    return !document.getElementById('view-practice').hidden
      && tab?.textContent.includes('验收') && tab.querySelector('.n')?.textContent === '3'
      && !!document.querySelector('.qz-card') && document.querySelector('.qz-pos')?.textContent.includes('/ 3');
  }), 15000), await page.evaluate(() => document.querySelector('.qz-bank-tab.active')?.textContent));

  /* ---------- 4b. 证据卡「◈ 带去辅助学习」 ---------- */
  await page.evaluate(() => {
    const report = {
      verdict: '已证实', conclusion: 'fetch 支持 AbortController 中止请求。',
      route: { type: 'tech', language: 'zh' },
      evidence: [{ title: 'fetch - MDN', url: 'https://developer.mozilla.org/docs/Web/API/fetch', quote: 'The abort signal allows aborting the fetch.', source_kind: 'primary', access: 'full_text', date: '2026-01-01' }],
      search_log: [], gaps: [],
    };
    localStorage.setItem('chats', JSON.stringify([{ id: 1001, title: 'MDN fetch 核查', messages: [
      { role: 'user', text: 'fetch 能否中止？' },
      { role: 'assistant', kind: 'evidence', report, steps: [] },
    ] }]));
  });
  await page.reload({ waitUntil: 'networkidle0' });
  await nav('search', 800);
  await page.evaluate(() => document.querySelector('.recent-item').click());
  await sleep(500);
  ok('evidence-tutor-btn-present', await clickText('.ev-actions .ev-act-btn', '◈ 带去辅助学习'));
  ok('evidence-jump-tutor', await waitFor(() => page.evaluate(() => {
    if (document.getElementById('view-learn').hidden) return false;
    const st = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const sess = st.sessions?.find(s => s.id === st.activeSessionId);
    return sess?.sourceModule === 'search' && (sess.context || '').includes('abort signal') && (sess.question || '').includes('已证实');
  })), await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.[0]?.title));

  /* ---------- 6. SW 版本与预缓存 / 零错误 ---------- */
  const swText = await (await fetch(BASE + 'sw.js')).text();
  ok('sw-version-w68-v1', /VERSION = 'w68-v1'/.test(swText));
  ok('sw-precache-new-modules', swText.includes('/src/views/doc-import.js') && swText.includes('/modules/tutor/concept-canvas.js'));
  ok('sw-network-first-kept', /networkFirst/.test(swText) && /\\\.\(\?:js\|mjs\|css\)\$/.test(swText));
  ok('zero-console-errors', errors.length === 0, [...new Set(errors)].slice(0, 8));
  ok('zero-http-4xx-5xx', bad.length === 0, bad.slice(0, 8));
} finally {
  if (browser) await browser.close().catch(() => {});
  app.kill();
}

await writeFile(new URL('w68-results.json', ART), JSON.stringify(R, null, 2));
console.log(`PASS ${R.pass.length}`);
R.pass.forEach(n => console.log('  ✓ ' + n));
if (R.fail.length) {
  console.log(`FAIL ${R.fail.length}`);
  R.fail.forEach(n => console.log('  ✗ ' + n));
  process.exit(1);
}
console.log('W6.8 ALL PASS');