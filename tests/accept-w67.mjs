// Wave 6.7 专项验收：草稿纸底纹根治 + 三模式拖拽调大小 + AI 停止/插话/Token + 导师/核查默认体验 + 教程 + iPad 断点
// 运行：先启动 PORT=8790 node server.mjs，再 node tests/accept-w67.mjs（自带 8792 mock 上游，不依赖真实 Key）
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const BASE = 'http://127.0.0.1:8790/';
const MOCK = 'http://127.0.0.1:8792/v1';
const ART = new URL('./artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const R = { pass: [], fail: [] };
const ok = (name, cond, extra) => (cond ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

/* ================= mock 上游 ================= */
const TUTOR_REPLY = '同学你好，我们一步一步来。先告诉我你对这个主题了解多少？';
const mockServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    let j = {};
    try { j = JSON.parse(body); } catch { /* ignore */ }
    if (j.model === 'no-stream-options' && j.stream_options) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'stream_options is not supported by this gateway' } }));
      return;
    }
    if (!j.stream) {
      // chat.js 工具循环走非流式：延迟 1.2s 供前端测试停止/插话
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '这是模拟回答：结论有据可查。' } }], usage: { prompt_tokens: 88, completion_tokens: 42, total_tokens: 130 } }));
      }, 1200);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const chunks = TUTOR_REPLY.match(/[\s\S]{1,4}/g) || [];
    let i = 0;
    const tick = () => {
      if (i >= chunks.length) {
        if (j.model !== 'no-usage' && j.model !== 'no-stream-options') res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 240, total_tokens: 360 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunks[i++] } }] })}\n\n`);
      setTimeout(tick, 100);
    };
    tick();
  });
});
await new Promise(r => mockServer.listen(8792, '127.0.0.1', r));

/* ================= node 直连：usage 透传 / 估算 / stream_options 回退 ================= */
const post = (path, body) => fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function collectSse(res) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', events = [];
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
const LLM = { baseUrl: MOCK, apiKey: 'test-key-never-log', model: 'sse-mock' };
{
  const r1 = await post('api/tutor/turn/stream', { llmConfig: LLM, userText: '你好', topic: '测试', messages: [] });
  const ev1 = await collectSse(r1);
  const done1 = ev1.find(e => e.event === 'done');
  ok('usage-real-passthrough', done1?.data?.usage?.estimated === false && done1.data.usage.total === 360 && done1.data.usage.prompt === 120 && done1.data.usage.completion === 240, done1?.data?.usage);
  ok('usage-reply-intact', done1?.data?.reply === TUTOR_REPLY);

  const r2 = await post('api/tutor/turn/stream', { llmConfig: { ...LLM, model: 'no-usage' }, userText: '你好', topic: '测试', messages: [] });
  const done2 = (await collectSse(r2)).find(e => e.event === 'done');
  ok('usage-estimated-fallback', done2?.data?.usage?.estimated === true && done2.data.usage.total > 0 && done2.data.usage.total === done2.data.usage.prompt + done2.data.usage.completion, done2?.data?.usage);

  const r3 = await post('api/tutor/turn/stream', { llmConfig: { ...LLM, model: 'no-stream-options' }, userText: '你好', topic: '测试', messages: [] });
  const done3 = (await collectSse(r3)).find(e => e.event === 'done');
  ok('stream-options-400-transparent-retry', r3.status === 200 && done3?.data?.reply === TUTOR_REPLY && done3?.data?.usage?.estimated === true, { status: r3.status, usage: done3?.data?.usage });

  const r4 = await post('api/chat/stream', { messages: [{ role: 'user', content: '测试问题' }], llm: LLM, enableTools: true });
  const ev4 = await collectSse(r4);
  const ans4 = ev4.find(e => e.event === 'answer');
  ok('chat-answer-usage', ans4?.data?.usage?.estimated === false && ans4.data.usage.total === 130, ans4?.data?.usage);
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

await page.goto(BASE, { waitUntil: 'networkidle0' });
await page.evaluate(() => { localStorage.clear(); localStorage.setItem('hub.tutorial.v1', 'done'); });
await page.reload({ waitUntil: 'networkidle0' });

/* ---- A. 草稿纸：底纹根治 + 三模式拖拽调大小 ---- */
await nav('practice', 1400);
await page.keyboard.press('d');
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await page.evaluate(() => document.querySelector('.qz-pad-seg-btn[data-l="bottom"]').click());
await sleep(400);
await page.evaluate(() => { const s = document.querySelector('.qz-pad-select'); s.value = 'blank'; s.dispatchEvent(new Event('change')); });
await sleep(200);
// 空白纸上 600 点密集黑笔画圈
const box = await page.evaluate(() => { const r = document.querySelector('.qz-pad-canvas').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const cx = box.x + box.w / 2, cy = box.y + box.h / 2, rad = Math.min(box.w, box.h) / 3;
await page.mouse.move(cx + rad, cy);
await page.mouse.down();
for (let i = 1; i <= 600; i++) {
  const a = i / 600 * Math.PI * 2 * 3;
  await page.mouse.move(cx + rad * Math.cos(a) * (1 - i / 1800), cy + rad * Math.sin(a) * (1 - i / 1800));
}
await page.mouse.up();
await sleep(500);
const strokeInfo = await page.evaluate(() => {
  const d = JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1'));
  const it = Object.values(d.items)[0];
  return { strokes: it.p[0].s.length, pts: it.p[0].s[0]?.pts.length || 0 };
});
ok('dense-600pt-stroke', strokeInfo.strokes === 1 && strokeInfo.pts >= 400, strokeInfo);
// 密集绘制后逐一切换底纹：背景层必须立即生效
for (const p of ['grid', 'lines', 'axes']) {
  await page.evaluate(v => { const s = document.querySelector('.qz-pad-select'); s.value = v; s.dispatchEvent(new Event('change')); }, p);
  await sleep(250);
  const st = await page.evaluate(() => {
    const bg = document.querySelector('.qz-pad-bg');
    const canvas = document.querySelector('.qz-pad-canvas');
    const bs = getComputedStyle(bg), cs = getComputedStyle(canvas);
    return { pattern: bg.dataset.pattern, bgImage: bs.backgroundImage !== 'none', canvasTransparent: cs.backgroundImage === 'none' && (cs.backgroundColor === 'rgba(0, 0, 0, 0)' || cs.backgroundColor === 'transparent'), sizeSync: bg.style.width === canvas.style.width && bg.style.height === canvas.style.height };
  });
  ok(`pattern-${p}-after-dense-draw`, st.pattern === p && st.bgImage && st.canvasTransparent && st.sizeSync, st);
}
await shot('w67-pad-axes-dense.png');
// 底部模式：顶部手柄向上拖 120px 增高
const hBefore = await page.evaluate(() => document.querySelector('.qz-pad').getBoundingClientRect().height);
const nHandle = await page.evaluate(() => { const r = document.querySelector('.qz-pad-resize-n').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 3 }; });
await page.mouse.move(nHandle.x, nHandle.y);
await page.mouse.down();
for (let i = 1; i <= 8; i++) await page.mouse.move(nHandle.x, nHandle.y - i * 15);
await page.mouse.up();
await sleep(400);
const hAfter = await page.evaluate(() => document.querySelector('.qz-pad').getBoundingClientRect().height);
ok('bottom-resize-n-height', hAfter >= hBefore + 100 && hAfter <= 900 * 0.82 + 2, { hBefore, hAfter });
const ptsAfterResize = await page.evaluate(() => {
  const d = JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1'));
  return { pts: Object.values(d.items)[0].p[0].s[0].pts.length, size: d.prefs.sizes?.bottom?.h };
});
ok('resize-keeps-strokes-persists', ptsAfterResize.pts === strokeInfo.pts && Math.abs(ptsAfterResize.size - hAfter) <= 2, ptsAfterResize);
// 侧栏模式：左侧手柄向左拖 100px 增宽
await page.evaluate(() => document.querySelector('.qz-pad-seg-btn[data-l="side"]').click());
await sleep(400);
const wBefore = await page.evaluate(() => document.querySelector('.qz-pad').getBoundingClientRect().width);
const wHandle = await page.evaluate(() => { const r = document.querySelector('.qz-pad-resize-w').getBoundingClientRect(); return { x: r.x + 3, y: r.y + r.height / 2 }; });
await page.mouse.move(wHandle.x, wHandle.y);
await page.mouse.down();
for (let i = 1; i <= 8; i++) await page.mouse.move(wHandle.x - i * 13, wHandle.y);
await page.mouse.up();
await sleep(400);
const sideState = await page.evaluate(() => ({
  w: document.querySelector('.qz-pad').getBoundingClientRect().width,
  saved: JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1')).prefs.sizes?.side?.w,
}));
ok('side-resize-w-width', sideState.w >= wBefore + 85 && Math.abs(sideState.saved - sideState.w) <= 2, { wBefore, ...sideState });
// 浮层模式：先拖头部移到视野中央，再拖右下角斜向手柄放大宽高
await page.evaluate(() => document.querySelector('.qz-pad-seg-btn[data-l="float"]').click());
await sleep(400);
const headBox = await page.evaluate(() => { const r = document.querySelector('.qz-pad-head').getBoundingClientRect(); return { x: r.x + 40, y: r.y + 8 }; });
await page.mouse.move(headBox.x, headBox.y);
await page.mouse.down();
for (let i = 1; i <= 6; i++) await page.mouse.move(headBox.x + (300 - headBox.x) * i / 6, headBox.y + (150 - headBox.y) * i / 6);
await page.mouse.up();
await sleep(300);
const fBefore = await page.evaluate(() => { const r = document.querySelector('.qz-pad').getBoundingClientRect(); return { w: r.width, h: r.height }; });
const seHandle = await page.evaluate(() => { const r = document.querySelector('.qz-pad-resize-se').getBoundingClientRect(); return { x: r.x + r.width - 6, y: r.y + r.height - 6 }; });
await page.mouse.move(seHandle.x, seHandle.y);
await page.mouse.down();
for (let i = 1; i <= 6; i++) await page.mouse.move(seHandle.x + i * 12, seHandle.y + i * 10);
await page.mouse.up();
await sleep(400);
const floatState = await page.evaluate(() => {
  const r = document.querySelector('.qz-pad').getBoundingClientRect();
  return { w: r.width, h: r.height, saved: JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1')).prefs.sizes?.float };
});
ok('float-resize-se', floatState.w >= fBefore.w + 60 && floatState.h >= fBefore.h + 48 && Math.abs(floatState.saved.w - floatState.w) <= 2 && Math.abs(floatState.saved.h - floatState.h) <= 2, { fBefore, ...floatState });
await shot('w67-pad-float-resized.png');
// 刷新后自定义尺寸持久化还原
await page.reload({ waitUntil: 'networkidle0' });
await nav('practice', 1400);
await page.keyboard.press('d');
await page.waitForSelector('.qz-pad.open', { timeout: 5000 });
await sleep(400);
const restored = await page.evaluate(() => {
  const r = document.querySelector('.qz-pad').getBoundingClientRect();
  const saved = JSON.parse(localStorage.getItem('evidenceQuiz.scratchpad.v1')).prefs.sizes.float;
  return { w: r.width, h: r.height, saved };
});
ok('sizes-persist-after-reload', Math.abs(restored.w - restored.saved.w) <= 2 && Math.abs(restored.h - restored.saved.h) <= 2, restored);
await page.keyboard.press('d');
await sleep(300);

/* ---- B. 导师：默认自由研学 + 演示折叠 + 停止/插话/Token + 会话去重清理 ---- */
await page.evaluate(llm => {
  localStorage.setItem('llmProfiles', JSON.stringify([{ id: 'mock', name: 'Mock 上游', ...llm }]));
  localStorage.setItem('llmActiveId', 'mock');
}, LLM);
await page.reload({ waitUntil: 'networkidle0' });
await nav('learn', 1000);
const tutorDefault = await page.evaluate(() => ({
  freeActive: document.querySelector('.tutor-mode-btn[data-mode="free"]').classList.contains('active'),
  demoCollapse: !!document.querySelector('.tutor-demo-collapse') && !document.querySelector('.tutor-demo-collapse').open,
  btnCount: document.querySelectorAll('.tutor-mode-btn').length,
  freeForm: !!document.querySelector('[data-field="topic"]'),
}));
ok('tutor-default-free-demo-collapsed', tutorDefault.freeActive && tutorDefault.demoCollapse && tutorDefault.btnCount === 2 && tutorDefault.freeForm, tutorDefault);
// 演示案例去重：同一剧本点两次只留一个会话（演示入口为左侧折叠面板）
await page.evaluate(() => { document.querySelector('.tutor-demo-collapse').open = true; });
await sleep(200);
await page.evaluate(() => document.querySelector('[data-script="math-limit"]').click());
await sleep(400);
await page.evaluate(() => { document.querySelector('.tutor-demo-collapse').open = true; });
await sleep(200);
await page.evaluate(() => document.querySelector('[data-script="math-limit"]').click());
await sleep(400);
const dedup = await page.evaluate(() => {
  const st = JSON.parse(localStorage.getItem('tutor-module-state'));
  return { count: st.sessions.filter(s => s.scriptId === 'math-limit').length, msgs: st.sessions.find(s => s.scriptId === 'math-limit').messages.length };
});
ok('script-session-dedup', dedup.count === 1 && dedup.msgs === 1, dedup);
const cleanBtnVisible = await page.evaluate(() => !!document.querySelector('[data-action="clear-zero"]'));
await page.evaluate(() => document.querySelector('[data-action="clear-zero"]')?.click());
await sleep(300);
const afterClean = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state')).sessions.filter(s => s.scriptId === 'math-limit').length);
ok('clear-zero-sessions', cleanBtnVisible && afterClean === 0, { cleanBtnVisible, afterClean });
// 自由研学流式：停止生成
await page.evaluate(() => document.querySelector('.tutor-mode-btn[data-mode="free"]').click());
await sleep(250);
await page.evaluate(() => { document.querySelector('[data-field="topic"]').value = '停止测试主题'; });
await page.evaluate(() => document.querySelector('[data-action="start-free"]').click());
await sleep(400);
await page.evaluate(() => {
  const i = document.querySelector('[data-field="user-input"]');
  i.value = '你好，我想开始学习';
  i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
});
await page.waitForSelector('[data-action="stop-stream"]', { timeout: 5000 });
await sleep(400);
await page.evaluate(() => document.querySelector('[data-action="stop-stream"]').click());
await sleep(400);
const stopped = await page.evaluate(() => ({
  stopGone: !document.querySelector('[data-action="stop-stream"]'),
  marked: [...document.querySelectorAll('.tutor-move-badge')].some(b => b.textContent === '已手动停止'),
  partial: document.querySelector('.tutor-msg-interrupted .tutor-msg-body')?.textContent.length > 0,
  inputEnabled: !document.querySelector('[data-field="user-input"]')?.disabled,
}));
ok('tutor-stop-keeps-partial', stopped.stopGone && stopped.marked && stopped.partial && stopped.inputEnabled, stopped);
await shot('w67-tutor-stopped.png');
// 中途插话打断：生成中直接发新消息
await page.evaluate(() => {
  const i = document.querySelector('[data-field="user-input"]');
  i.value = '第一轮提问';
  i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
});
await sleep(400);
const sendLabel = await page.evaluate(() => document.querySelector('[data-action="send"]')?.textContent);
await page.evaluate(() => {
  const i = document.querySelector('[data-field="user-input"]');
  i.value = '插话：请换个角度讲';
  i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
});
await page.waitForFunction(() => !document.querySelector('.tutor-stream-body') && [...document.querySelectorAll('.tutor-msg-tutor .tutor-msg-body')].some(el => el.textContent.includes('一步一步来')), { timeout: 15000 });
await sleep(300);
const interrupt = await page.evaluate(() => ({
  interruptedBadge: [...document.querySelectorAll('.tutor-move-badge')].some(b => b.textContent === '已打断'),
  tokenBadge: [...document.querySelectorAll('.tutor-token-badge')].some(b => b.textContent.includes('Tokens: 120 入 · 240 出 · 共 360')),
  sessionTotal: document.querySelector('.tutor-token-total')?.textContent || '',
  noError: !document.querySelector('.tutor-messages').textContent.includes('模型请求失败'),
}));
ok('tutor-interrupt-and-usage', sendLabel === '插话发送' && interrupt.interruptedBadge && interrupt.tokenBadge && interrupt.sessionTotal.includes('本会话') && interrupt.noError, { sendLabel, ...interrupt });
await shot('w67-tutor-tokens.png');

/* ---- C. 一手检索 AI：停止 / 插话 / Token 徽章与会话累计 ---- */
await nav('search', 700);
await page.evaluate(() => document.getElementById('modeAi').click());
await sleep(250);
await page.evaluate(() => {
  const i = document.getElementById('input');
  i.value = '测试停止的问题';
  i.dispatchEvent(new Event('input'));
});
await page.evaluate(() => document.getElementById('sendBtn').click());
await page.waitForSelector('#stopChatBtn:not([hidden])', { timeout: 5000 });
await sleep(300);
await page.evaluate(() => document.getElementById('stopChatBtn').click());
await sleep(500);
const searchStopped = await page.evaluate(() => ({
  note: document.querySelector('.stream-stopped-note')?.textContent || '',
  stopHidden: document.getElementById('stopChatBtn').hidden,
}));
ok('search-stop-note', searchStopped.note.includes('已手动停止') && searchStopped.stopHidden, searchStopped);
// 插话打断 + 完整回答 Token 徽章
await page.evaluate(() => {
  const i = document.getElementById('input');
  i.value = '第一轮会被打断';
  i.dispatchEvent(new Event('input'));
});
await page.evaluate(() => document.getElementById('sendBtn').click());
await sleep(400);
await page.evaluate(() => {
  const i = document.getElementById('input');
  i.value = '插话：请直接回答新问题';
  i.dispatchEvent(new Event('input'));
});
await page.evaluate(() => document.getElementById('sendBtn').click());
await page.waitForFunction(() => [...document.querySelectorAll('.token-badge')].some(b => b.textContent.includes('Tokens: 88 入 · 42 出 · 共 130')), { timeout: 15000 });
const searchUsage = await page.evaluate(() => ({
  interrupted: [...document.querySelectorAll('.stream-stopped-note')].some(n => n.textContent.includes('已打断')),
  stat: document.getElementById('chatTokenStat').textContent,
  statVisible: !document.getElementById('chatTokenStat').hidden,
}));
ok('search-interrupt-usage-stat', searchUsage.interrupted && searchUsage.stat.includes('本会话') && searchUsage.stat.includes('130') && searchUsage.statVisible, searchUsage);
await shot('w67-search-tokens.png');

/* ---- D. 依据核查默认体验 ---- */
await nav('verify', 700);
const verifyDefault = await page.evaluate(() => ({
  livePressed: document.getElementById('mode-live').getAttribute('aria-pressed') === 'true',
  demoPressed: document.getElementById('mode-demo').getAttribute('aria-pressed') === 'true',
  pickerHidden: document.getElementById('demo-picker').hidden,
  pasteVisible: !document.getElementById('paste-box').hidden,
  modelCase: !document.getElementById('model-case').hidden,
}));
ok('verify-default-live', verifyDefault.livePressed && !verifyDefault.demoPressed && verifyDefault.pickerHidden && verifyDefault.pasteVisible && verifyDefault.modelCase, verifyDefault);
await page.evaluate(() => document.getElementById('mode-demo').click());
await sleep(600);
const demoBack = await page.evaluate(() => ({
  demoPressed: document.getElementById('mode-demo').getAttribute('aria-pressed') === 'true',
  roundLoaded: document.getElementById('feedback-title').textContent !== '等待初判',
}));
ok('verify-demo-one-click', demoBack.demoPressed && demoBack.roundLoaded, demoBack);

/* ---- E. 交互式教程 ---- */
await page.evaluate(() => localStorage.removeItem('hub.tutorial.v1'));
await page.reload({ waitUntil: 'networkidle0' });
await sleep(1600);
const inviteVisible = await page.evaluate(() => !!document.querySelector('.tutorial-invite'));
await page.evaluate(() => [...document.querySelectorAll('.tutorial-invite button')].find(b => b.textContent === '开始教程')?.click());
await sleep(600);
const tutStart = await page.evaluate(() => ({
  ring: !!document.querySelector('.tutorial-ring'),
  tip: document.querySelector('.tutorial-tip .tutorial-title')?.textContent || '',
  count: document.querySelector('.tutorial-count')?.textContent || '',
}));
ok('tutorial-invite-start', inviteVisible && tutStart.ring && tutStart.tip.length > 0 && tutStart.count.includes('1 / 7'), tutStart);
for (let i = 0; i < 6; i++) {
  await page.evaluate(() => [...document.querySelectorAll('.tutorial-tip button')].find(b => b.textContent === '下一步')?.click());
  await sleep(500);
}
const tutEnd = await page.evaluate(() => ({
  lastCount: document.querySelector('.tutorial-count')?.textContent || '',
  finishBtn: [...document.querySelectorAll('.tutorial-tip button')].some(b => b.textContent === '完成教程'),
}));
await page.evaluate(() => [...document.querySelectorAll('.tutorial-tip button')].find(b => b.textContent === '完成教程')?.click());
await sleep(300);
const tutDone = await page.evaluate(() => ({
  gone: !document.querySelector('.tutorial-tip') && !document.querySelector('.tutorial-ring'),
  flag: localStorage.getItem('hub.tutorial.v1'),
}));
ok('tutorial-walkthrough-finish', tutEnd.lastCount.includes('7 / 7') && tutEnd.finishBtn && tutDone.gone && tutDone.flag === 'done', { ...tutEnd, ...tutDone });
await page.evaluate(() => document.getElementById('tutorialBtn').click());
await sleep(500);
const reopen = await page.evaluate(() => !!document.querySelector('.tutorial-tip'));
await page.keyboard.press('Escape');
await sleep(200);
ok('tutorial-reopen-esc', reopen && await page.evaluate(() => !document.querySelector('.tutorial-tip')));

/* ---- F. iPad 断点适配 ---- */
for (const vp of [{ width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1180, height: 820 }]) {
  await page.setViewport(vp);
  await sleep(400);
  let allOk = true;
  const detail = {};
  for (const v of ['home', 'search', 'verify', 'learn', 'practice', 'schedule']) {
    await nav(v, 700);
    const fit = await noOverflow();
    detail[v] = fit;
    if (!fit) allOk = false;
  }
  ok(`ipad-${vp.width}x${vp.height}-no-overflow`, allOk, detail);
}
await page.setViewport({ width: 768, height: 1024 });
await nav('learn', 800);
const ipadTutor = await page.evaluate(() => ({
  leftW: document.querySelector('.tutor-left').getBoundingClientRect().width,
  sidebarW: document.querySelector('.sidebar').getBoundingClientRect().width,
}));
ok('ipad-compact-panels', ipadTutor.leftW <= 282 && ipadTutor.sidebarW <= 226, ipadTutor);
await shot('w67-ipad-learn.png');
await page.setViewport({ width: 1440, height: 900 });

ok('zero-console-errors', errors.length === 0, [...new Set(errors)]);
ok('zero-http-4xx-5xx', bad.length === 0, bad);

console.log(JSON.stringify({ pass: R.pass, fail: R.fail, passCount: R.pass.length, failCount: R.fail.length }, null, 2));
await writeFile(new URL('w67-result.json', ART), JSON.stringify({ pass: R.pass, fail: R.fail }, null, 2));
await browser.close();
mockServer.close();
process.exit(R.fail.length ? 1 : 0);