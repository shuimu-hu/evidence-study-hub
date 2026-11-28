import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PORT = 8791;
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
app.stderr.on('data', () => {});
app.stdout.on('data', () => {});
const results = [];
const ok = (name, condition, detail) => results.push({ name, pass: !!condition, detail });

const formula = String.raw`\[
W_{\text{合}} = \Delta E_k = \frac{1}{2}mv_2^2 - \frac{1}{2}mv_1^2
\]`;
const reply = `**动能定理** [P1]\n${formula}\n$$E=mc^2$$\n\\(a^2+b^2=c^2\\)\n$x+y$\n<img src=x onerror="window.__tutorXss=1">\n\\[\n\\text{保留 [P2] 与 **星号**}\n\\]`;

let browser;
try {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}api/health`)).ok) { ready = true; break; } } catch {}
    await sleep(200);
  }
  ok('server-up', ready);
  if (!ready) throw new Error('Tutor test server did not start');

  browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
  });
  const page = await browser.newPage();
  const errors = [];
  const badResponses = [];
  let tutorRequests = 0;
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`); });
  await page.setRequestInterception(true);
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/tutor/turn/stream') return request.continue();
    tutorRequests++;
    const answer = String.raw`所以：\[
30 = v_2^2
\]`;
    return request.respond({
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
      body: `event: delta\ndata: ${JSON.stringify({ text: answer })}\n\nevent: done\ndata: ${JSON.stringify({ reply: answer, pedagogicalMove: 'probe' })}\n\n`,
    });
  });

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(replyText => {
    localStorage.clear();
    localStorage.setItem('hub.tutorial.v1', 'done');
    localStorage.setItem('llmProfiles', JSON.stringify([{ id: 'math-model', name: 'Mock', baseUrl: 'http://mock-llm.test/v1', apiKey: 'test-key', model: 'mock' }]));
    localStorage.setItem('llmActiveId', 'math-model');
    const now = Date.now();
    localStorage.setItem('tutor-module-state', JSON.stringify({
      sessions: [{
        id: 'math-session', scriptId: null, title: '动能定理', topic: '动能定理', material: '', question: '',
        hiddenAnswer: '', courseName: '', sourceModule: null, context: '', courseNote: null, feynman: false,
        draftImage: '', feynmanScore: null, goals: [], completedGoalIds: [],
        messages: [{ role: 'tutor', text: replyText, move: 'explain', badge: '公式测试', ts: now }],
        currentStageIndex: 0, hintLevel: 0, stuckCount: 0, createdAt: now, updatedAt: now,
      }],
      activeSessionId: 'math-session', mode: 'free', teachingStyle: 'balanced',
      guardNoSpoiler: false, theme: 'dark',
    }));
  }, reply);
  await page.reload({ waitUntil: 'networkidle0' });
  await page.evaluate(() => document.querySelector('.nav-item[data-view="learn"]').click());
  await page.waitForSelector('.tutor-msg-body .katex', { timeout: 15000 });

  const inspect = () => page.evaluate(() => {
    const body = document.querySelector('#tutor-messages');
    return {
      katexCount: body.querySelectorAll('.katex').length,
      displayCount: body.querySelectorAll('.katex-display').length,
      literalDisplayOpen: body.textContent.includes('\\['),
      literalDisplayClose: body.textContent.includes('\\]'),
      formulaBreaks: body.querySelectorAll('.katex-display br').length,
      bold: body.querySelector('strong')?.textContent || '',
      citationOutsideMath: [...body.querySelectorAll('.tutor-cite-inline')].map(node => node.textContent),
      citationInsideMath: body.querySelectorAll('.katex .tutor-cite-inline').length,
      strongInsideMath: body.querySelectorAll('.katex strong').length,
      escapedHtml: body.textContent.includes('<img src=x onerror="window.__tutorXss=1">'),
      images: body.querySelectorAll('img').length,
      xss: window.__tutorXss || 0,
      placeholders: /\uE000TUTORMATH/.test(body.innerHTML),
      kineticFormula: [...body.querySelectorAll('.katex annotation')].some(node => node.textContent.includes('W_{\\text{合}}') && node.textContent.includes('\\frac{1}{2}mv_2^2')),
      inputAutocomplete: document.querySelector('[data-field="user-input"]')?.autocomplete,
      inputPasswordManagerIgnored: document.querySelector('[data-field="user-input"]')?.dataset.lpignore === 'true' && document.querySelector('[data-field="user-input"]')?.hasAttribute('data-1p-ignore'),
      scrollbarWidth: getComputedStyle(body.querySelector('.katex-display')).scrollbarWidth,
      scrollStartsLeft: [...body.querySelectorAll('.katex-display')].every(node => node.scrollLeft === 0),
      noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      displayScrollable: [...body.querySelectorAll('.katex-display')].every(node => getComputedStyle(node).overflowX === 'auto'),
    };
  });

  const rendered = await inspect();
  ok('all-math-delimiters-render', rendered.katexCount === 5, rendered);
  ok('multiline-display-renders', rendered.displayCount === 3 && !rendered.literalDisplayOpen && !rendered.literalDisplayClose, rendered);
  ok('formula-newlines-preserved', rendered.formulaBreaks === 0, rendered);
  ok('bold-and-citation-outside-math', rendered.bold === '动能定理' && rendered.citationOutsideMath.join(',') === '[P1]', rendered);
  ok('math-protected-from-markdown', rendered.citationInsideMath === 0 && rendered.strongInsideMath === 0, rendered);
  ok('html-remains-escaped', rendered.escapedHtml && rendered.images === 0 && rendered.xss === 0, rendered);
  ok('placeholders-removed', !rendered.placeholders, rendered);
  ok('reported-kinetic-formula-renders', rendered.kineticFormula, rendered);
  ok('chat-input-not-treated-as-login', rendered.inputAutocomplete === 'off' && rendered.inputPasswordManagerIgnored, rendered);
  ok('display-formulas-scroll', rendered.displayScrollable && rendered.noOverflow, rendered);
  ok('formula-scrollbar-starts-left', rendered.scrollStartsLeft && rendered.scrollbarWidth !== 'none', rendered);

  await page.setViewport({ width: 390, height: 844 });
  await sleep(300);
  const mobile = await inspect();
  ok('mobile-formulas-no-page-overflow', mobile.noOverflow && mobile.displayScrollable, mobile);
  const mobileScroll = await page.evaluate(() => {
    const formula = document.querySelector('.katex-display');
    const wideContent = document.createElement('span');
    wideContent.textContent = 'x'.repeat(1000);
    formula.append(wideContent);
    const found = formula.scrollWidth > formula.clientWidth;
    formula.scrollLeft = 40;
    const moved = formula.scrollLeft > 0;
    wideContent.remove();
    formula.scrollLeft = 0;
    return { found, moved };
  });
  ok('mobile-long-formula-still-scrollable', mobileScroll.found && mobileScroll.moved, mobileScroll);

  await page.evaluate(() => document.querySelector('.nav-item[data-view="home"]').click());
  await sleep(400);
  await page.evaluate(() => document.querySelector('.nav-item[data-view="learn"]').click());
  await page.waitForSelector('.tutor-msg-body .katex', { timeout: 15000 });
  const revisited = await inspect();
  ok('formula-survives-view-roundtrip', revisited.katexCount === 5 && revisited.displayCount === 3 && !revisited.placeholders, revisited);

  await page.setViewport({ width: 1440, height: 900 });
  const sentResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/tutor/turn/stream');
  await page.evaluate(() => {
    const input = document.querySelector('[data-field="user-input"]');
    input.value = '继续求解末速度';
    document.querySelector('[data-action="send"]').click();
  });
  await sentResponse;
  await page.waitForFunction(() => [...document.querySelectorAll('.tutor-msg-body')].some(body => body.textContent.includes('所以：') && [...body.querySelectorAll('annotation')].some(node => node.textContent.includes('30 = v_2^2'))));
  const sent = await inspect();
  ok('sent-reply-renders-multiline-formula', sent.katexCount === 6 && sent.displayCount === 4 && !sent.placeholders, sent);
  ok('sent-input-keeps-autofill-protection', sent.inputAutocomplete === 'off' && sent.inputPasswordManagerIgnored && tutorRequests === 1, sent);
  ok('zero-console-errors', errors.length === 0, [...new Set(errors)]);
  ok('zero-http-errors', badResponses.length === 0, badResponses);
} catch (error) {
  ok('test-completed', false, error.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  app.kill();
}

for (const result of results) console.log(`${result.pass ? 'PASS' : 'FAIL'} ${result.name}${result.detail !== undefined ? ` ${JSON.stringify(result.detail)}` : ''}`);
const failures = results.filter(result => !result.pass);
console.log(`Tutor math: ${results.length - failures.length}/${results.length} passed`);
process.exitCode = failures.length ? 1 : 0;
