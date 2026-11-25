import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [], bad = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
page.on('dialog', d => d.accept());
await page.goto('http://127.0.0.1:8790/', { waitUntil: 'networkidle0' });

// 默认首页：今日总览
const homeDefault = await page.evaluate(() => !document.getElementById('view-home').hidden && document.querySelector('.nav-item[data-view="home"]').classList.contains('active'));
const homeCounts = await page.evaluate(() => ({ stats: document.querySelectorAll('.hm-stat').length, entries: document.querySelectorAll('.hm-entry').length }));
const noKeyBadges = await page.evaluate(() => document.querySelectorAll('.sidebar .nav-meta').length === 0);

// 六模块导航遍历
const views = ['一手检索', '依据核查', '辅助学习', '循证刷题', '英语词卡', '本周课表'];
for (const v of views) {
  await page.evaluate(t => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes(t)).click(), v);
  await new Promise(r => setTimeout(r, 900));
}

// 课表：空白态直显 7 天网格（无示例挡板）+ 添加课程 + 课程联动
await page.evaluate(() => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes('本周课表')).click());
await new Promise(r => setTimeout(r, 400));
const emptyGridDirect = await page.evaluate(() => document.querySelectorAll('#ttGrid .tt-col').length === 7 && !document.getElementById('ttEmpty') && !document.getElementById('ttSampleBtn'));
await page.evaluate(async () => {
  const store = await import('/src/store.js');
  const s = store.getSchedule();
  s.courses.push({ id: 'reg-1', name: '高等数学', teacher: '王建国', location: '一教 201', day: 1, start: 1, end: 2, color: '#5b8ff9', weekMode: 'all', startWeek: 1, endWeek: 16 });
  store.saveSchedule();
});
await page.evaluate(() => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes('今日总览')).click());
await page.evaluate(() => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes('本周课表')).click());
await new Promise(r => setTimeout(r, 400));
const courseCount = await page.evaluate(() => document.querySelectorAll('.tt-course').length);
await page.evaluate(() => document.querySelector('.tt-course').click());
await new Promise(r => setTimeout(r, 400));
const linkageVisible = await page.evaluate(() => !document.getElementById('fLinkage').hidden);
await page.evaluate(() => document.getElementById('fLinkQuiz').click());
await new Promise(r => setTimeout(r, 900));
const courseJumpOk = await page.evaluate(() => !document.getElementById('view-practice').hidden && !!document.querySelector('.qz-card'));

// 刷题页：书架大厅（单行顶栏 + 书架卡）→ 沉浸做题页（44px 导航 + 筛选默认折叠）
await page.evaluate(() => document.querySelector('.qz-back')?.click());
await new Promise(r => setTimeout(r, 500));
const quizHub = await page.evaluate(() => {
  const root = document.querySelector('.quiz-root');
  const cards = [...document.querySelectorAll('.qz-shelf-card')];
  const hubbar = document.querySelector('.qz-hubbar');
  return {
    subview: root.dataset.subview,
    shelfCards: cards.length,
    cetShelfCard: cards.some(c => c.textContent.includes('四六级英语精选套卷') && c.textContent.includes('76 套真题')),
    layoutTags: cards.every(c => !!c.querySelector('.qz-shelf-layout')),
    startBtns: cards.every(c => [...c.querySelectorAll('button')].some(b => b.textContent.includes('开始刷题'))),
    addCard: !!document.querySelector('.qz-shelf-add'),
    hubbarSingleRow: hubbar.getBoundingClientRect().height <= 48,
    noLegacyToolbar: !document.querySelector('.qz-toolbar') && !document.querySelector('.qz-banks') && !document.querySelector('.qz-stats'),
    segs: [...document.querySelectorAll('.qz-seg')].map(b => b.textContent.replace(/\d+/g, '').trim()),
  };
});
// 点进沉浸做题页
await page.evaluate(() => {
  const card = [...document.querySelectorAll('.qz-shelf-card')].find(c => c.textContent.includes('考研数学（一）'));
  [...card.querySelectorAll('button')].find(b => b.textContent.includes('开始刷题')).click();
});
await new Promise(r => setTimeout(r, 900));
const quizDrill = await page.evaluate(() => {
  const nav = document.querySelector('.qz-drillnav');
  const wrap = document.querySelector('.qz-filters-wrap');
  return {
    subview: document.querySelector('.quiz-root').dataset.subview,
    card: !!document.querySelector('.qz-card'),
    navHeight: nav.getBoundingClientRect().height,
    backLabel: document.querySelector('.qz-back').textContent,
    progress: document.querySelector('.qz-drill-pos').textContent,
    filtersCollapsed: getComputedStyle(wrap).display === 'none',
    dock: !!document.querySelector('.qz-dock'),
  };
});
await page.evaluate(() => document.querySelector('.qz-filter-toggle').click());
await new Promise(r => setTimeout(r, 300));
const filtersExpand = await page.evaluate(() => getComputedStyle(document.querySelector('.qz-filters-wrap')).display !== 'none');
await page.evaluate(() => document.querySelector('.qz-filter-toggle').click());
await new Promise(r => setTimeout(r, 300));
const filtersCollapseAgain = await page.evaluate(() => getComputedStyle(document.querySelector('.qz-filters-wrap')).display === 'none');

// 联动①：刷题 → 统一复习卡
await page.waitForSelector('.qz-card');
await page.evaluate(() => [...document.querySelectorAll('.qz-actions .qz-btn')].find(b => b.textContent.includes('存入复习卡')).click());
await new Promise(r => setTimeout(r, 400));
const cards = await page.evaluate(() => document.getElementById('topCardCount').textContent);
// 联动②：刷题 → 辅助学习追问
await page.evaluate(() => [...document.querySelectorAll('.qz-actions .qz-btn')].find(b => b.textContent.includes('去辅助学习追问')).click());
await new Promise(r => setTimeout(r, 900));
const learnActive = await page.evaluate(() => !document.getElementById('view-learn').hidden);
const tutorCtx = await page.evaluate(() => document.getElementById('learnSlot').textContent.includes('错题引导') || document.getElementById('learnSlot').textContent.length > 0);
// 草稿纸与联动共存（回到沉浸页后 D 键开关）
await page.evaluate(() => [...document.querySelectorAll('nav button')].find(b => b.textContent.includes('循证刷题')).click());
await new Promise(r => setTimeout(r, 500));
await page.keyboard.press('d');
await new Promise(r => setTimeout(r, 400));
const padOpen = await page.evaluate(() => document.querySelector('.qz-pad').classList.contains('open'));
await page.keyboard.press('d');
await new Promise(r => setTimeout(r, 300));
const padClosed = await page.evaluate(() => !document.querySelector('.qz-pad').classList.contains('open'));

// 首页数据卡跳转
await page.evaluate(() => document.querySelector('.nav-item[data-view="home"]').click());
await new Promise(r => setTimeout(r, 500));
const homeStatsLive = await page.evaluate(() => document.querySelectorAll('.hm-stat').length === 4);
await page.evaluate(() => [...document.querySelectorAll('.hm-stat')].find(c => c.textContent.includes('英语词卡进度')).click());
await new Promise(r => setTimeout(r, 700));
const vocabJumpOk = await page.evaluate(() => !document.getElementById('view-vocab').hidden);

// 全局备份：导出不得含密钥；导入可恢复
await page.evaluate(() => {
  localStorage.setItem('llmProfiles', JSON.stringify([{ id: 'p1', name: 'test', baseUrl: 'https://api.test/v1', apiKey: 'sk-SECRET-KEY', model: 'm' }]));
  localStorage.setItem('tavilyKey', 'tvly-SECRET-KEY');
});
const exportText = await page.evaluate(async () => {
  let captured = null;
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = b => { captured = b; return orig(b); };
  document.getElementById('backupExport').click();
  URL.createObjectURL = orig;
  return captured ? await captured.text() : '';
});
const backupSafe = exportText.includes('full-backup') && !exportText.includes('sk-SECRET-KEY') && !exportText.includes('tvly-SECRET-KEY');
await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('schedule')); s.courses = []; localStorage.setItem('schedule', JSON.stringify(s)); });
await page.evaluate(text => {
  const file = new File([text], 'backup.json', { type: 'application/json' });
  const dt = new DataTransfer(); dt.items.add(file);
  const input = document.getElementById('backupFile');
  input.files = dt.files;
  input.dispatchEvent(new Event('change'));
}, exportText);
await new Promise(r => setTimeout(r, 1500));
const importOk = await page.evaluate(() => ({
  status: document.getElementById('backupStatus').textContent.includes('已恢复'),
  courses: JSON.parse(localStorage.getItem('schedule')).courses.length,
}));

// 移动端首页
await page.setViewport({ width: 390, height: 844 });
await page.goto('http://127.0.0.1:8790/', { waitUntil: 'networkidle0' });
await new Promise(r => setTimeout(r, 600));
const mobileHome = await page.evaluate(() => ({
  homeVisible: !document.getElementById('view-home').hidden,
  noHOverflow: document.getElementById('homeWrap').scrollWidth <= window.innerWidth + 1,
}));

console.log(JSON.stringify({
  homeDefault, homeCounts, noKeyBadges, emptyGridDirect, courseCount, linkageVisible, courseJumpOk,
  quizHub, quizDrill, filtersExpand, filtersCollapseAgain, reviewCards: cards, learnActive, tutorCtx, padOpen, padClosed,
  homeStatsLive, vocabJumpOk, backupSafe, importOk, mobileHome,
  bad, errors: [...new Set(errors)],
}, null, 2));
await browser.close();