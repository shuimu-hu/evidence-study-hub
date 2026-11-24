import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [], bad = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
await page.goto('http://127.0.0.1:8790/', { waitUntil: 'networkidle0' });
const views = ['一手检索', '依据核查', '辅助学习', '循证刷题', '英语词卡', '本周课表'];
for (const v of views) {
  await page.evaluate(t => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes(t)).click(), v);
  await new Promise(r => setTimeout(r, 900));
}
// 联动①：刷题 → 统一复习卡
await page.evaluate(() => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes('循证刷题')).click());
await page.waitForSelector('.qz-card');
await page.evaluate(() => [...document.querySelectorAll('.qz-actions .qz-btn')].find(b => b.textContent.includes('存入复习卡')).click());
await new Promise(r => setTimeout(r, 400));
const cards = await page.evaluate(() => document.getElementById('topCardCount').textContent);
// 联动②：刷题 → 辅助学习追问
await page.evaluate(() => [...document.querySelectorAll('.qz-actions .qz-btn')].find(b => b.textContent.includes('去辅助学习追问')).click());
await new Promise(r => setTimeout(r, 900));
const learnActive = await page.evaluate(() => !document.getElementById('view-learn').hidden);
const tutorCtx = await page.evaluate(() => document.getElementById('learnSlot').textContent.includes('错题引导') || document.getElementById('learnSlot').textContent.length > 0);
// 草稿纸与联动共存：开草稿纸后联动按钮仍可用
await page.evaluate(() => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes('循证刷题')).click());
await new Promise(r => setTimeout(r, 500));
await page.keyboard.press('d');
await new Promise(r => setTimeout(r, 400));
const padOpen = await page.evaluate(() => document.querySelector('.qz-pad').classList.contains('open'));
await page.keyboard.press('d');
await new Promise(r => setTimeout(r, 300));
const padClosed = await page.evaluate(() => !document.querySelector('.qz-pad').classList.contains('open'));
console.log(JSON.stringify({ reviewCards: cards, learnActive, tutorCtx, padOpen, padClosed, bad, errors: [...new Set(errors)] }, null, 2));
await browser.close();
