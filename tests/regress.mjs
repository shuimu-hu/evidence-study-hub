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
await page.evaluate(() => [...document.querySelectorAll('.qz-hubbar button')].find(b => b.textContent.includes('数据')).click());
await new Promise(r => setTimeout(r, 100));
const quizDataMenu = await page.evaluate(() => {
  const menu = document.querySelector('.qz-more-menu');
  const trigger = document.querySelector('.qz-more button');
  const rect = menu.getBoundingClientRect();
  const triggerRect = trigger.getBoundingClientRect();
  return {
    open: getComputedStyle(menu).display !== 'none',
    itemCount: menu.querySelectorAll('button').length,
    belowTrigger: rect.top >= triggerRect.bottom,
    withinViewport: rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth + 1 && rect.bottom <= window.innerHeight + 1,
    receivesPointer: menu.contains(document.elementFromPoint(rect.left + 12, rect.top + 12)),
  };
});
await page.evaluate(() => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
const quizDataMenuClosed = await page.evaluate(() => getComputedStyle(document.querySelector('.qz-more-menu')).display === 'none');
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

// 搜索设置：推荐顺序、免密钥测试、必填 Key 校验与 Jina 持久化
await page.evaluate(() => document.getElementById('llmBtn').click());
await page.evaluate(() => document.getElementById('llmTabSearch').click());
await new Promise(r => setTimeout(r, 450));
const searchSettings = await page.evaluate(() => ({
  providers: [...document.querySelectorAll('.search-provider')].map(row => row.dataset.provider),
  keenableDefault: document.getElementById('searchEnabled-keenable').checked,
  keylessLabels: ['keenable', 'tavily', 'firecrawl'].every(id => document.querySelector(`label[for="searchKey-${id}"]`).textContent.includes('可选')),
  jinaPanel: !!document.getElementById('searchJinaEnabled') && !!document.getElementById('searchJinaKey'),
  inputHeight: document.getElementById('searchKey-keenable').getBoundingClientRect().height,
  modalOverflow: document.querySelector('.llm-modal').scrollWidth <= document.querySelector('.llm-modal').clientWidth + 1,
}));
await page.evaluate(() => {
  const originalFetch = window.fetch;
  window.__searchUiRequests = [];
  window.fetch = async (input, init = {}) => {
    const url = String(input instanceof URL ? input.href : typeof input === 'string' ? input : input.url);
    if (url.endsWith('/api/search/test')) {
      window.__searchUiRequests.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true, resultCount: 2, latencyMs: 12 }), { headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  };
  window.__restoreSearchFetch = () => { window.fetch = originalFetch; };
});
for (const id of ['tavily', 'firecrawl']) {
  await page.evaluate(id => document.getElementById(`searchTest-${id}`).click(), id);
  await page.waitForFunction(id => document.getElementById(`searchStatus-${id}`).dataset.state === 'ok', {}, id);
}
const keylessRequests = await page.evaluate(() => window.__searchUiRequests);
await page.evaluate(() => document.getElementById('searchTest-brave').click());
const requiredKeyStatus = await page.evaluate(() => ({
  state: document.getElementById('searchStatus-brave').dataset.state,
  requestCount: window.__searchUiRequests.length,
}));
await page.evaluate(() => {
  const jinaEnabled = document.getElementById('searchJinaEnabled');
  jinaEnabled.checked = true;
  jinaEnabled.dispatchEvent(new Event('change', { bubbles: true }));
  const jinaKey = document.getElementById('searchJinaKey');
  jinaKey.value = 'jina-ui-test-key';
  jinaKey.dispatchEvent(new Event('input', { bubbles: true }));
  document.getElementById('searchSave').click();
});
const savedJina = await page.evaluate(() => JSON.parse(localStorage.getItem('searchProviders')).extraction.jina);
await page.evaluate(() => document.getElementById('llmCancel').click());
await page.evaluate(() => {
  document.getElementById('llmBtn').click();
  document.getElementById('llmTabSearch').click();
});
const reopenedJina = await page.evaluate(() => ({
  enabled: document.getElementById('searchJinaEnabled').checked,
  key: document.getElementById('searchJinaKey').value,
}));
await page.evaluate(() => {
  window.__restoreSearchFetch();
  document.getElementById('llmCancel').click();
});

// 移动端首页
await page.setViewport({ width: 390, height: 844 });
await page.goto('http://127.0.0.1:8790/', { waitUntil: 'networkidle0' });
await new Promise(r => setTimeout(r, 600));
const mobileHome = await page.evaluate(() => ({
  homeVisible: !document.getElementById('view-home').hidden,
  noHOverflow: document.getElementById('homeWrap').scrollWidth <= window.innerWidth + 1,
}));
await page.evaluate(() => {
  document.getElementById('llmBtn').click();
  document.getElementById('llmTabSearch').click();
});
await new Promise(r => setTimeout(r, 450));
const mobileSearchSettings = await page.evaluate(() => {
  const panel = document.getElementById('llmPanelSearch');
  const modal = document.querySelector('.llm-modal');
  return {
    noHOverflow: panel.scrollWidth <= panel.clientWidth + 1 && modal.scrollWidth <= modal.clientWidth + 1,
    controls: [...panel.querySelectorAll('button, input[type="password"], .search-enable-label, .search-free-label')]
      .filter(node => node.getBoundingClientRect().height > 0)
      .every(node => node.getBoundingClientRect().height >= 44),
  };
});
await page.evaluate(() => document.getElementById('llmCancel').click());

console.log(JSON.stringify({
  homeDefault, homeCounts, noKeyBadges, emptyGridDirect, courseCount, linkageVisible, courseJumpOk,
  quizHub, quizDataMenu, quizDataMenuClosed, quizDrill, filtersExpand, filtersCollapseAgain, reviewCards: cards, learnActive, tutorCtx, padOpen, padClosed,
  homeStatsLive, vocabJumpOk, backupSafe, importOk, mobileHome,
  searchSettings, keylessRequests, requiredKeyStatus, savedJina, reopenedJina, mobileSearchSettings,
  bad, errors: [...new Set(errors)],
}, null, 2));
await browser.close();