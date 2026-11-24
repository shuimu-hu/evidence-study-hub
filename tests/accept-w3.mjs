// Wave 3 · 分支 4 + 5.4 进阶验收：费曼学习法模式 + 辅助学习 SSE 流式 + 草稿纸多模态视觉批改 + 几何辅助与缩放
// 运行：先启动 PORT=8790 node server.mjs，再 node tests/accept-w3.mjs
// 本脚本自带 8791 端口 mock 上游（SSE / 视觉 / 非流式回退 / 不支持视觉），不依赖任何真实 API Key。
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const BASE = 'http://127.0.0.1:8790/';
const MOCK = 'http://127.0.0.1:8791/v1';
const ART = new URL('./artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

/* ================= mock 上游（SSE / 视觉 / 回退） ================= */
const SSE_REPLY = '同学你好，我们一步一步来。先告诉我：你对这个主题目前了解多少？有没有具体的困惑点？';
const FEYNMAN_REPLY = '老师，我听懂了大半！不过我还能再抠一个细节：能给我一个生活里的例子让我验证吗？';
const VISION_FEEDBACK = '【步骤诊断】mock：第一步列式正确，第二步化简卡住。\n【易错点】移项符号处理。\n【下一步启发】先确认定义域再变形。';
const mockServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    let j = {};
    try { j = JSON.parse(body); } catch { /* ignore */ }
    const hasImage = JSON.stringify(j.messages || []).includes('image_url');
    if (hasImage) {
      if (j.model === 'no-vision-model') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'This model does not support image input content' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: VISION_FEEDBACK } }] }));
      return;
    }
    const sys = j.messages?.[0]?.content || '';
    const feynman = sys.includes('零基础学生');
    const reply = feynman ? FEYNMAN_REPLY : SSE_REPLY;
    const meta = feynman
      ? {
        pedagogicalMove: 'summarize', completedGoalIds: ['fd1', 'fd2', 'fd3', 'fd4'], suggestedReplies: ['好的我再举个例子'],
        feynmanScore: {
          title: '费曼清晰度评分卡 · 熵',
          dimensions: [
            { key: 'intuition', label: '直觉易懂', stars: 4, advice: '举例再生活化一点' },
            { key: 'logic', label: '逻辑闭环', stars: 4, advice: '补全推导链条' },
            { key: 'boundary', label: '边界严谨', stars: 3, advice: '说明适用条件' },
            { key: 'example', label: '举例恰当', stars: 4, advice: '加一个数值例子' },
          ],
          summary: '整体讲清楚了，补例子更佳',
        },
      }
      : { pedagogicalMove: 'probe', completedGoalIds: [], suggestedReplies: ['我了解一点'], citationRefs: [] };
    if (j.model === 'json-only-model' || !j.stream) {
      // 上游拒绝流式：返回普通 JSON（旧 reply 格式）
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply, ...meta }) } }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const content = reply + '\n<<<META>>>\n' + JSON.stringify(meta);
    const chunks = content.match(/[\s\S]{1,6}/g) || [];
    let i = 0;
    const tick = () => {
      if (i >= chunks.length) { res.write('data: [DONE]\n\n'); res.end(); return; }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunks[i++] } }] })}\n\n`);
      setTimeout(tick, 35);
    };
    tick();
  });
});
await new Promise(r => mockServer.listen(8791, '127.0.0.1', r));

const LLM = { baseUrl: MOCK, apiKey: 'test-key-never-log', model: 'sse-mock' };
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function collectSse(res) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const events = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, idx); buf = buf.slice(idx + 2);
      let event = 'message', data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (data) { try { events.push({ event, data: JSON.parse(data) }); } catch { /* ignore */ } }
    }
  }
  return events;
}
const post = (path, body) => fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/* ================= 1. 路由契约（node 直连，含 mock 上游） ================= */
{
  const r1 = await post('api/tutor/turn/stream', { userText: 'hi' });
  ok('stream-no-llm-503', r1.status === 503, r1.status);
  const r2 = await post('api/quiz/check-draft', {});
  ok('check-draft-no-llm-503', r2.status === 503, r2.status);
  const r3 = await post('api/quiz/check-draft', { llm: LLM, question: { stem: 'x' }, imageDataUrl: 'data:image/jpeg;base64,AAAA' });
  const r3j = await r3.json();
  ok('check-draft-bad-prefix-400', r3.status === 400 && /PNG/.test(r3j.error), r3.status);
  const r3b = await post('api/quiz/check-draft', { llm: LLM, question: { stem: 'x' }, imageDataUrl: 'data:image/png;base64,' + 'A'.repeat(4_200_000) });
  const r3bj = await r3b.json();
  ok('check-draft-oversize-400', r3b.status === 400 && /3MB/.test(r3bj.error), r3b.status);
  const r4 = await post('api/quiz/check-draft', { llm: LLM, question: { stem: '求极限', chapter: '极限', type: '解答题' }, imageDataUrl: TINY_PNG, textDraft: '第一步' });
  const r4j = await r4.json();
  ok('check-draft-vision-ok', r4.status === 200 && r4j.feedback.includes('步骤诊断'), r4.status);
  const r5 = await post('api/quiz/check-draft', { llm: { ...LLM, model: 'no-vision-model' }, question: { stem: 'x' }, imageDataUrl: TINY_PNG });
  const r5j = await r5.json();
  ok('check-draft-no-vision-400-cn', r5.status === 400 && r5j.error === '当前配置模型不支持图片视觉输入，请切换支持视觉的多模态模型，或改用文字追问。', r5.status);

  const r6 = await post('api/tutor/turn/stream', { llmConfig: LLM, userText: '你好', topic: '测试', messages: [] });
  ok('stream-content-type', (r6.headers.get('content-type') || '').includes('text/event-stream'));
  const ev6 = await collectSse(r6);
  const deltas6 = ev6.filter(e => e.event === 'delta');
  const done6 = ev6.find(e => e.event === 'done');
  ok('stream-multi-delta', deltas6.length >= 3, deltas6.length);
  ok('stream-done-reply', done6?.data?.reply === SSE_REPLY && done6?.data?.pedagogicalMove === 'probe');
  ok('stream-delta-concat', deltas6.map(d => d.data.text).join('').trimEnd() === SSE_REPLY);

  const r7 = await post('api/tutor/turn/stream', { llmConfig: LLM, mode: 'feynman', userText: '熵就是混乱程度', topic: '熵', messages: [] });
  const ev7 = await collectSse(r7);
  const done7 = ev7.find(e => e.event === 'done');
  ok('stream-feynman-score', done7?.data?.feynmanScore?.dimensions?.length === 4 && done7.data.feynmanScore.dimensions.every(d => d.stars >= 1 && d.stars <= 5));
  ok('stream-feynman-goals', Array.isArray(done7?.data?.completedGoalIds) && done7.data.completedGoalIds.includes('fd1'));

  const r8 = await post('api/tutor/turn/stream', { llmConfig: { ...LLM, model: 'json-only-model' }, userText: '你好', topic: '测试', messages: [] });
  const ev8 = await collectSse(r8);
  const done8 = ev8.find(e => e.event === 'done');
  ok('stream-non-sse-fallback', (r8.headers.get('content-type') || '').includes('text/event-stream') && done8?.data?.reply === SSE_REPLY);

  const r9 = await post('api/tutor/turn', { llmConfig: LLM, userText: '你好', topic: '测试', messages: [] });
  const r9j = await r9.json();
  ok('turn-backward-compat', r9.status === 200 && r9j.reply === SSE_REPLY && r9j.pedagogicalMove === 'probe');
}

/* ================= 浏览器验收 ================= */
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [], bad = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
page.on('dialog', d => d.accept());
const shot = name => page.screenshot({ path: fileURLToPath(new URL(name, ART)) });
const nav = async (view, ms = 800) => { await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view); await sleep(ms); };
const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const clickText = (sel, text) => page.evaluate((s, t) => { const b = [...document.querySelectorAll(s)].find(x => x.textContent.includes(t)); if (b) { b.click(); return true; } return false; }, sel, text);

await page.goto(BASE, { waitUntil: 'networkidle0' });

/* ---- 2. 费曼模式免 Key 剧本①：3 轮胶囊 → 4 维评分卡 → 存统一复习卡 ---- */
await nav('learn', 900);
ok('feynman-mode-btn', await page.evaluate(() => !!document.querySelector('.tutor-mode-btn[data-mode="feynman"]')));
await page.evaluate(() => document.querySelector('.tutor-mode-btn[data-mode="feynman"]').click());
await sleep(300);
ok('feynman-two-scripts', await page.evaluate(() => document.querySelectorAll('.tutor-script-card[data-script^="feynman-"]').length === 2));
await page.evaluate(() => document.querySelector('[data-script="feynman-mvt"]').click());
await sleep(400);
ok('feynman-opening-student', await page.evaluate(() => document.querySelector('.tutor-msg-tutor .tutor-msg-body')?.textContent.includes('零基础学生')));
const cardsBefore = await page.evaluate(() => +document.getElementById('topCardCount').textContent);
for (let round = 0; round < 3; round++) {
  await page.evaluate(() => document.querySelector('.tutor-capsule.correct')?.click());
  await sleep(700);
}
ok('feynman-scorecard', await page.evaluate(() => {
  const sc = document.querySelector('.tutor-feynman-done .tutor-scorecard');
  return !!sc && sc.querySelectorAll('.tutor-score-dim').length === 4 && /★/.test(sc.textContent) && /直觉易懂/.test(sc.textContent) && /边界严谨/.test(sc.textContent);
}));
ok('feynman-goals-done', await page.evaluate(() => document.querySelectorAll('.tutor-goal-item.done').length === 3));
await shot('w3-feynman-scorecard.png');
await page.evaluate(() => document.querySelector('.tutor-feynman-done')?.scrollIntoView());
await page.evaluate(() => [...document.querySelectorAll('[data-action="save-card"]')].pop()?.click());
await sleep(400);
const cardsAfter = await page.evaluate(() => +document.getElementById('topCardCount').textContent);
ok('feynman-card-saved', cardsAfter === cardsBefore + 1 && await page.evaluate(() => JSON.parse(localStorage.getItem('reviewCards')).some(c => (c.title || '').includes('费曼'))), { cardsBefore, cardsAfter });

/* ---- 3. 剧本②：自由打字匹配关键点推进 ---- */
await page.evaluate(() => document.querySelector('[data-script="feynman-overfit"]').click());
await sleep(400);
await page.evaluate(() => {
  const i = document.querySelector('[data-field="user-input"]');
  i.value = '就像学生把练习册答案死记硬背，换一套新题就考砸';
  i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
});
await sleep(700);
ok('feynman-freetype-advance', await page.evaluate(() => document.querySelectorAll('.tutor-goal-item.done').length >= 1 && document.querySelector('.tutor-messages').textContent.includes('正则化')));
for (let round = 0; round < 2; round++) {
  await page.evaluate(() => document.querySelector('.tutor-capsule.correct')?.click());
  await sleep(700);
}
ok('feynman-script2-scorecard', await page.evaluate(() => !!document.querySelector('.tutor-feynman-done .tutor-scorecard')));
ok('learn-no-overflow-desktop', await noOverflow());

/* ---- 4. 草稿纸：直线 / 矩形 / 椭圆 + 撤销重做 + 缩放精度 + 持久化 ---- */
await nav('practice', 1400);
await page.waitForSelector('.qz-card', { timeout: 20000 });
await page.evaluate(() => document.querySelector('.qz-toolbar .qz-btn.pad').click());
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await sleep(400);
const canvasBox = () => page.evaluate(() => { const r = document.querySelector('.qz-pad-canvas').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const drag = async (x1, y1, x2, y2) => {
  await page.mouse.move(x1, y1); await page.mouse.down();
  await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 4 });
  await page.mouse.move(x2, y2, { steps: 4 });
  await page.mouse.up(); await sleep(250);
};
const padState = () => page.evaluate(() => {
  const d = JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1') || '{"items":{}}');
  const it = Object.entries(d.items).sort((a, b) => (b[1].t || 0) - (a[1].t || 0))[0]?.[1];
  const s = it?.p?.[it.i || 0]?.s || [];
  return { count: s.length, shapes: s.map(x => x.t === 'shape' ? x.shape : x.t), last: s[s.length - 1] || null };
});
let box = await canvasBox();
await page.evaluate(() => document.querySelector('[data-shape="line"]').click());
await drag(box.x + 60, box.y + 40, box.x + 220, box.y + 110);
await page.evaluate(() => document.querySelector('[data-shape="rect"]').click());
await drag(box.x + 80, box.y + 140, box.x + 240, box.y + 220);
await page.evaluate(() => document.querySelector('[data-shape="ellipse"]').click());
await drag(box.x + 260, box.y + 60, box.x + 360, box.y + 160);
await sleep(500);
let st = await padState();
ok('shapes-stored', st.count === 3 && st.shapes.join(',') === 'line,rect,ellipse', st.shapes);
ok('shape-vector-2pts', st.last?.t === 'shape' && st.last.pts.length === 2);
await page.evaluate(() => [...document.querySelectorAll('.qz-pad-tool')].find(b => b.textContent.includes('撤销')).click());
await sleep(400);
ok('shape-undo', (await padState()).count === 2);
await page.evaluate(() => [...document.querySelectorAll('.qz-pad-tool')].find(b => b.textContent.includes('重做')).click());
await sleep(400);
st = await padState();
ok('shape-redo', st.count === 3 && st.shapes[2] === 'ellipse');
await shot('w3-pad-shapes.png');

// 缩放 150% 落笔精度
await page.evaluate(() => document.querySelector('.qz-pad-zoom-btn[aria-label="放大画布"]').click());
await sleep(200);
await page.evaluate(() => document.querySelector('.qz-pad-zoom-btn[aria-label="放大画布"]').click());
await sleep(350);
ok('zoom-150-label', await page.evaluate(() => document.querySelector('.qz-pad-zoom-label').textContent === '150%'));
box = await canvasBox();
const sx = box.x + 100, sy = box.y + 60, ex = box.x + 260, ey = box.y + 150;
await page.evaluate(() => document.querySelector('[data-shape="line"]').click());
await drag(sx, sy, ex, ey);
await sleep(500);
st = await padState();
const exp = await page.evaluate(([sx, sy, ex, ey]) => {
  const r = document.querySelector('.qz-pad-canvas').getBoundingClientRect();
  const sc = r.width / 1000;
  return { sx: (sx - r.left) / sc, sy: (sy - r.top) / sc, ex: (ex - r.left) / sc, ey: (ey - r.top) / sc };
}, [sx, sy, ex, ey]);
const dev = st.last ? Math.max(Math.abs(st.last.pts[0][0] - exp.sx), Math.abs(st.last.pts[0][1] - exp.sy), Math.abs(st.last.pts[1][0] - exp.ex), Math.abs(st.last.pts[1][1] - exp.ey)) : 999;
ok('zoom-150-precision', st.last?.shape === 'line' && dev < 3, { dev: Math.round(dev * 100) / 100 });
await shot('w3-pad-zoom150.png');
await page.evaluate(() => document.querySelector('.qz-pad-zoom-label').click());
await sleep(350);
ok('zoom-reset-100', await page.evaluate(() => document.querySelector('.qz-pad-zoom-label').textContent === '100%'));
// 缩放边界
await page.evaluate(() => { const b = document.querySelector('.qz-pad-zoom-btn[aria-label="缩小画布"]'); for (let i = 0; i < 4; i++) b.click(); });
await sleep(300);
ok('zoom-min-50', await page.evaluate(() => document.querySelector('.qz-pad-zoom-label').textContent === '50%' && document.querySelector('.qz-pad-zoom-btn[aria-label="缩小画布"]').disabled));
await page.evaluate(() => document.querySelector('.qz-pad-zoom-label').click());
await sleep(300);

// 刷新持久化
await page.reload({ waitUntil: 'networkidle0' });
await nav('practice', 1400);
await page.waitForSelector('.qz-card', { timeout: 20000 });
await page.evaluate(() => document.querySelector('.qz-toolbar .qz-btn.pad').click());
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await sleep(400);
st = await padState();
ok('shapes-persist-reload', st.count === 4 && st.shapes.join(',') === 'line,rect,ellipse,line', st.shapes);

/* ---- 5. AI 查草稿：免 Key 演示卡 + 带草稿 PNG 去辅助学习 + 灯箱 ---- */
await page.evaluate(() => document.querySelector('.qz-pad-tool.check').click());
await sleep(300);
ok('check-nollm-guide', await page.evaluate(() => {
  const p = document.querySelector('.qz-pad-ai');
  return p && !p.hidden && p.textContent.includes('未配置模型') && !!p.querySelector('.qz-pad-tool.demo');
}));
await page.evaluate(() => document.querySelector('.qz-pad-ai .qz-pad-tool.demo').click());
await sleep(300);
ok('check-demo-card', await page.evaluate(() => {
  const p = document.querySelector('.qz-pad-ai');
  const img = p.querySelector('.qz-pad-ai-thumb');
  return !!p.querySelector('.qz-pad-ai-card') && p.textContent.includes('步骤诊断') && !!img && img.src.startsWith('data:image/png;base64,');
}));
await shot('w3-check-demo.png');
await page.evaluate(() => document.querySelector('.qz-pad-tool.learn').click());
await sleep(900);
ok('learn-draft-image', await page.evaluate(() => {
  const img = document.querySelector('.tutor-draft-img');
  return !document.getElementById('view-learn').hidden && !!img && img.getAttribute('src').startsWith('data:image/png;base64,');
}));
await page.evaluate(() => document.querySelector('.tutor-draft-img').click());
await sleep(300);
ok('draft-lightbox', await page.evaluate(() => {
  const ov = document.querySelector('.tutor-lightbox');
  return !!ov && !!ov.querySelector('img') && ov.querySelector('img').src.startsWith('data:image/png;base64,');
}));
await shot('w3-draft-lightbox.png');
await page.evaluate(() => document.querySelector('.tutor-lightbox').click());
await sleep(250);
ok('lightbox-close', await page.evaluate(() => !document.querySelector('.tutor-lightbox')));

/* ---- 6. 真实模型（mock 上游）：SSE 打字机 + 费曼评分卡 + 视觉批改 UI ---- */
await page.evaluate(llm => {
  localStorage.setItem('llmProfiles', JSON.stringify([{ id: 'mock', name: 'Mock 上游', ...llm }]));
  localStorage.setItem('llmActiveId', 'mock');
}, LLM);
await page.reload({ waitUntil: 'networkidle0' });
await nav('learn', 900);
await page.evaluate(() => document.querySelector('.tutor-mode-btn[data-mode="free"]').click());
await sleep(250);
await page.evaluate(() => { document.querySelector('[data-field="topic"]').value = '流式测试主题'; });
await page.evaluate(() => document.querySelector('[data-action="start-free"]').click());
await sleep(400);
await page.evaluate(() => {
  const i = document.querySelector('[data-field="user-input"]');
  i.value = '你好，我想开始学习';
  i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
});
// 轮询采样打字机气泡长度（render 会整体替换 DOM，MutationObserver 不可靠）
const lens = [];
for (let i = 0; i < 100; i++) {
  const l = await page.evaluate(() => document.querySelector('.tutor-stream-body')?.textContent.length ?? -1);
  if (l >= 0) lens.push(l);
  else if (lens.length) break;
  await sleep(50);
}
await page.waitForFunction(() => !document.querySelector('.tutor-stream-body') && [...document.querySelectorAll('.tutor-msg-tutor .tutor-msg-body')].some(el => el.textContent.includes('一步一步来')), { timeout: 15000 });
await sleep(200);
ok('sse-typewriter-growth', lens.length >= 2 && lens[lens.length - 1] > lens[0], { samples: lens.length, first: lens[0], last: lens[lens.length - 1] });
ok('sse-final-message', await page.evaluate(reply => [...document.querySelectorAll('.tutor-msg-tutor .tutor-msg-body')].some(el => el.textContent.trim() === reply), SSE_REPLY));
ok('sse-no-error-bubble', await page.evaluate(() => !document.querySelector('.tutor-messages').textContent.includes('模型请求失败')));
await shot('w3-sse-tutor.png');

// 费曼真实模型：评分卡消息 + 一键存卡
await page.evaluate(() => document.querySelector('.tutor-mode-btn[data-mode="feynman"]').click());
await sleep(250);
await page.evaluate(() => { document.querySelector('[data-field="feynman-topic"]').value = '熵'; });
await page.evaluate(() => document.querySelector('[data-action="start-feynman-free"]').click());
await sleep(400);
await page.evaluate(() => {
  const i = document.querySelector('[data-field="user-input"]');
  i.value = '熵就是系统的混乱程度，越乱熵越大';
  i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
});
await page.waitForSelector('.tutor-msg .tutor-scorecard', { timeout: 15000 });
ok('feynman-llm-scorecard', await page.evaluate(() => document.querySelectorAll('.tutor-msg .tutor-scorecard .tutor-score-dim').length === 4));
const cardsBefore2 = await page.evaluate(() => +document.getElementById('topCardCount').textContent);
await page.evaluate(() => document.querySelector('[data-action="save-feynman-card"]').click());
await sleep(400);
ok('feynman-llm-card-saved', await page.evaluate(n => +document.getElementById('topCardCount').textContent === n + 1, cardsBefore2));
await shot('w3-feynman-llm.png');

// 视觉批改 UI（mock 视觉上游）
await nav('practice', 1200);
await page.evaluate(() => document.querySelector('.qz-toolbar .qz-btn.pad').click());
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await sleep(400);
await page.evaluate(() => document.querySelector('.qz-pad-tool.check').click());
await page.waitForSelector('.qz-pad-ai-feedback', { timeout: 15000 });
ok('check-draft-ui-feedback', await page.evaluate(() => document.querySelector('.qz-pad-ai-feedback').textContent.includes('步骤诊断')));
await shot('w3-check-draft-real.png');

/* ---- 7. 深浅主题 + 桌面溢出 ---- */
ok('desktop-no-overflow-practice', await noOverflow());
await page.evaluate(() => document.getElementById('themeBtn').click());
await sleep(400);
ok('light-theme', await page.evaluate(() => document.body.classList.contains('light')));
await shot('w3-light-pad.png');
await nav('learn', 700);
ok('light-learn-no-overflow', await noOverflow());
await shot('w3-light-feynman.png');
await page.evaluate(() => document.getElementById('themeBtn').click());
await sleep(300);

/* ---- 8. 移动端 390×844 ---- */
await page.setViewport({ width: 390, height: 844 });
await page.goto(BASE, { waitUntil: 'networkidle0' });
await sleep(500);
await nav('learn', 900);
await page.evaluate(() => document.querySelector('.tutor-mode-btn[data-mode="feynman"]').click());
await sleep(300);
ok('mobile-feynman-no-overflow', await noOverflow());
await page.evaluate(() => document.querySelector('[data-script="feynman-overfit"]').click());
await sleep(400);
for (let round = 0; round < 3; round++) {
  await page.evaluate(() => document.querySelector('.tutor-capsule.correct')?.click());
  await sleep(700);
}
ok('mobile-feynman-scorecard', await page.evaluate(() => !!document.querySelector('.tutor-feynman-done .tutor-scorecard')));
ok('mobile-scorecard-no-overflow', await noOverflow());
await shot('w3-mobile-feynman.png');
await nav('practice', 1400);
await page.waitForSelector('.qz-card', { timeout: 20000 });
await page.evaluate(() => document.querySelector('.qz-toolbar .qz-btn.pad').click());
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await sleep(400);
await page.evaluate(() => document.querySelector('[data-shape="rect"]').click());
box = await canvasBox();
await drag(box.x + 30, box.y + 25, box.x + 150, box.y + 90);
await sleep(500);
ok('mobile-shape-draw', (await padState()).shapes.includes('rect'));
await page.evaluate(() => document.querySelector('.qz-pad-tool.check').click());
await sleep(300);
ok('mobile-check-demo', await page.evaluate(() => !!document.querySelector('.qz-pad-ai .qz-pad-tool.demo, .qz-pad-ai-feedback')));
ok('mobile-pad-no-overflow', await noOverflow());
await shot('w3-mobile-pad.png');

R.errors = [...new Set(errors)];
R.bad = bad;
R.passCount = R.pass.length;
R.failCount = R.fail.length;
await writeFile(new URL('w3-results.json', ART), JSON.stringify(R, null, 2));
console.log(JSON.stringify(R, null, 2));
await browser.close();
mockServer.close();
if (R.fail.length || R.errors.length || R.bad.length) process.exitCode = 1;