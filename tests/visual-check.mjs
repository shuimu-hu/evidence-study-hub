import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
await page.goto('http://127.0.0.1:8790/', { waitUntil: 'networkidle0' });
await page.screenshot({ path: 'tests/artifacts/home-desktop.png' });

await page.evaluate(() => document.querySelector('.nav-item[data-view="practice"]').click());
await new Promise(r => setTimeout(r, 1200));
await page.screenshot({ path: 'tests/artifacts/quiz-desktop.png' });

// 侧开草稿纸 + Toast 避让
await page.evaluate(() => [...document.querySelectorAll('.qz-toolbar .qz-btn')].find(b => b.textContent.includes('草稿')).click());
await new Promise(r => setTimeout(r, 600));
await page.evaluate(() => document.querySelector('.qz-fav').click());
await new Promise(r => setTimeout(r, 300));
const geom = await page.evaluate(() => {
  const t = document.querySelector('.qz-toast').getBoundingClientRect();
  const p = document.querySelector('.qz-pad').getBoundingClientRect();
  return { toast: { left: t.left, right: t.right, top: t.top, bottom: t.bottom }, pad: { left: p.left, right: p.right, top: p.top, bottom: p.bottom }, noOverlap: t.right <= p.left + 1 || t.left >= p.right - 1 || t.bottom <= p.top + 1 || t.top >= p.bottom - 1 };
});
await page.screenshot({ path: 'tests/artifacts/quiz-pad-toast.png' });

// 移动端首页 + 刷题
await page.setViewport({ width: 390, height: 844 });
await page.goto('http://127.0.0.1:8790/', { waitUntil: 'networkidle0' });
await new Promise(r => setTimeout(r, 500));
await page.screenshot({ path: 'tests/artifacts/home-mobile.png' });

console.log(JSON.stringify(geom, null, 2));
await browser.close();