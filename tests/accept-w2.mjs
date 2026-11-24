// Wave 2 · 分支 1 进阶验收：课程专属空间 + DDL 倒计时 + 顶栏番茄钟 + 课表单双周与 .ics 导入导出
// 运行：先启动 PORT=8790 node server.mjs，再 node tests/accept-w2.mjs（专注计时含真实等待约 2 分钟）
import puppeteer from 'puppeteer-core';
import { mkdir, writeFile } from 'node:fs/promises';

const BASE = 'http://127.0.0.1:8790/';
const ART = new URL('./artifacts/', import.meta.url);
await mkdir(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const artPath = name => new URL(name, ART).pathname.replace(/^\/([A-Za-z]:)/, '$1');

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [], bad = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
page.on('dialog', d => d.accept());
const shot = name => page.screenshot({ path: artPath(name) });
const nav = async (view, ms = 700) => { await page.evaluate(v => document.querySelector(`.nav-item[data-view="${v}"]`).click(), view); await sleep(ms); };
const clickCourse = name => page.evaluate(n => [...document.querySelectorAll('.tt-course')].find(c => c.querySelector('.n')?.textContent === n).click(), name);
const R = {};

await page.goto(BASE, { waitUntil: 'networkidle0' });

// ---- 1. 示例课表 + 单双周切换 ----
await nav('schedule', 500);
await page.evaluate(() => document.getElementById('ttSampleBtn').click());
await sleep(400);
R.sampleCourses = await page.evaluate(() => document.querySelectorAll('.tt-course').length);
// 把第一门课（高等数学）设为「仅双周」
await clickCourse('高等数学');
await sleep(300);
await page.evaluate(() => {
  document.getElementById('fWeekMode').value = 'even';
  document.getElementById('fSave').click();
});
await sleep(400);
R.week1 = await page.evaluate(() => ({
  label: document.getElementById('ttWeekLabel').textContent,
  offWeek: document.querySelectorAll('.tt-course.off-week').length,
  evenCourseOff: document.querySelector('.tt-course').classList.contains('off-week'),
}));
await page.evaluate(() => document.getElementById('ttWeekNext').click());
await sleep(300);
R.week2 = await page.evaluate(() => ({
  label: document.getElementById('ttWeekLabel').textContent,
  offWeek: document.querySelectorAll('.tt-course.off-week').length,
  evenCourseOff: document.querySelector('.tt-course').classList.contains('off-week'),
  storedWeek: JSON.parse(localStorage.getItem('schedule')).currentWeek,
}));
await shot('w2-schedule-week2.png');
await page.evaluate(() => document.getElementById('ttWeekPrev').click());
await sleep(300);

// ---- 2. 导出 .ics（RFC 5545） ----
const icsText = await page.evaluate(async () => {
  let captured = null;
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = b => { captured = b; return orig(b); };
  document.getElementById('ttIcsExport').click();
  URL.createObjectURL = orig;
  return captured ? await captured.text() : '';
});
R.icsExport = {
  calendar: icsText.startsWith('BEGIN:VCALENDAR') && icsText.trimEnd().endsWith('END:VCALENDAR'),
  events: (icsText.match(/BEGIN:VEVENT/g) || []).length,
  rrule: icsText.includes('RRULE:FREQ=WEEKLY;INTERVAL=1'),
  biweekly: icsText.includes('RRULE:FREQ=WEEKLY;INTERVAL=2'),
  summary: icsText.includes('SUMMARY:高等数学'),
  location: icsText.includes('LOCATION:一教 201'),
  teacher: icsText.includes('X-ESH-TEACHER:王建国'),
  crlf: icsText.includes('\r\n'),
  folded: icsText.split('\r\n').every(l => Buffer.byteLength(l, 'utf8') <= 75),
  status: await page.evaluate(() => document.getElementById('ttIcsStatus').textContent),
};
await writeFile(new URL('w2-export.ics', ART), icsText);

// ---- 3. 清空后重新导入 .ics 恢复课程 ----
await page.evaluate(() => document.getElementById('ttClearBtn').click());
await sleep(400);
R.cleared = await page.evaluate(() => document.querySelectorAll('.tt-course').length === 0);
await page.evaluate(text => {
  const file = new File([text], '课表.ics', { type: 'text/calendar' });
  const dt = new DataTransfer(); dt.items.add(file);
  const input = document.getElementById('ttIcsFile');
  input.files = dt.files;
  input.dispatchEvent(new Event('change'));
}, icsText);
await sleep(600);
R.icsImport = await page.evaluate(() => {
  const s = JSON.parse(localStorage.getItem('schedule'));
  const gao = s.courses.find(c => c.name === '高等数学');
  return {
    courses: s.courses.length,
    rendered: document.querySelectorAll('.tt-course').length,
    evenKept: gao?.weekMode === 'even',
    dayStart: gao ? [gao.day, gao.start, gao.end] : null,
    location: gao?.location,
    status: document.getElementById('ttIcsStatus').textContent,
  };
});

// ---- 4. fixture：第一门课改到今天 + 注入一张绑定本课的复习卡 ----
const todayDay = (new Date().getDay() + 6) % 7 + 1;
await page.evaluate(day => {
  const s = JSON.parse(localStorage.getItem('schedule'));
  s.courses[0].day = day;
  s.currentWeek = 2; // 高等数学为仅双周，切到第 2 周使其成为今日课程
  localStorage.setItem('schedule', JSON.stringify(s));
  const cards = JSON.parse(localStorage.getItem('reviewCards') || '[]');
  cards.unshift({ id: 'card-w2-bind', createdAt: new Date().toISOString(), courseId: s.courses[0].id, module: 'manual', front: 'W2CARD 高数关联卡', back: '绑定课程的测试卡', source: '手动新建', tags: [] });
  localStorage.setItem('reviewCards', JSON.stringify(cards));
}, todayDay);
await page.reload({ waitUntil: 'networkidle0' });
await sleep(500);

// ---- 5. 首页今日课程点击 → 课程专属空间 ----
await page.evaluate(() => document.querySelector('.hm-course-row.clickable').click());
await sleep(500);
R.spaceFromHome = await page.evaluate(() => ({
  open: document.getElementById('csOverlay').classList.contains('open'),
  title: document.querySelector('.cs-head h2')?.textContent || '',
  meta: document.querySelector('.cs-meta')?.textContent || '',
}));
await shot('w2-course-space.png');

// ---- 6. 课程空间：新增 DDL + 倒计时徽章 + 勾选完成 ----
await page.evaluate(() => [...document.querySelectorAll('.cs-sec .cs-mini-btn')].find(b => b.textContent.includes('添加')).click());
await sleep(300);
const dueIn3 = await page.evaluate(() => {
  const d = new Date(); d.setDate(d.getDate() + 3);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
});
await page.evaluate(due => {
  const dlg = document.querySelector('.ddl-dialog');
  dlg.querySelector('input[maxlength="60"]').value = 'W2DDL 高数期末';
  dlg.querySelector('select').value = 'exam';
  dlg.querySelector('input[type="date"]').value = due;
  [...dlg.querySelectorAll('button')].find(b => b.textContent.includes('保存 DDL')).click();
}, dueIn3);
await sleep(400);
R.spaceDdl = await page.evaluate(() => {
  const row = [...document.querySelectorAll('.cs-sec .ddl-row')].find(r => r.textContent.includes('W2DDL 高数期末'));
  return {
    added: !!row,
    badge: row?.querySelector('.ddl-badge')?.textContent || '',
    badgeCls: row?.querySelector('.ddl-badge')?.className || '',
    courseBound: JSON.parse(localStorage.getItem('deadlines')).some(d => d.title === 'W2DDL 高数期末' && d.courseId != null && d.kind === 'exam'),
  };
});
await page.evaluate(() => [...document.querySelectorAll('.cs-sec .ddl-row')].find(r => r.textContent.includes('W2DDL')).querySelector('.ddl-check').click());
await sleep(300);
R.spaceDdlDone = await page.evaluate(() => JSON.parse(localStorage.getItem('deadlines')).find(d => d.title === 'W2DDL 高数期末').done === true);
await page.evaluate(() => [...document.querySelectorAll('.cs-sec .ddl-row')].find(r => r.textContent.includes('W2DDL')).querySelector('.ddl-check').click());
await sleep(300);

// ---- 7. 课程空间：关联复习卡 → 复习中心专刷本课 ----
R.spaceCards = await page.evaluate(() => ({
  count: [...document.querySelectorAll('.cs-sec-sub')].map(s => s.textContent).find(t => t.includes('张')) || '',
  line: [...document.querySelectorAll('.cs-card-line')].some(l => l.textContent.includes('W2CARD')),
}));
await page.evaluate(() => [...document.querySelectorAll('.cs-sec button')].find(b => b.textContent.includes('去复习中心专刷本课')).click());
await sleep(700);
R.reviewCourseFilter = await page.evaluate(() => ({
  reviewVisible: !document.getElementById('view-review').hidden,
  libCards: document.querySelectorAll('.rv-lib-card').length,
  onlyBound: [...document.querySelectorAll('.rv-lib-card')].every(c => c.textContent.includes('W2CARD')),
}));

// ---- 8. 课程空间：去刷本课题目 / 去辅助学习本课 ----
await nav('schedule', 500);
await clickCourse('高等数学');
await sleep(300);
await page.evaluate(() => document.getElementById('fSpaceBtn').click());
await sleep(400);
await page.evaluate(() => [...document.querySelectorAll('.cs-sec button')].find(b => b.textContent.includes('去刷本课题目')).click());
await sleep(1200);
R.spaceQuizJump = await page.evaluate(() => !document.getElementById('view-practice').hidden && !!document.querySelector('.qz-card'));
await nav('schedule', 500);
await clickCourse('高等数学');
await sleep(300);
await page.evaluate(() => document.getElementById('fSpaceBtn').click());
await sleep(400);
await page.evaluate(() => [...document.querySelectorAll('.cs-sec button')].find(b => b.textContent.includes('去辅助学习本课')).click());
await sleep(900);
R.spaceTutorJump = await page.evaluate(() => ({
  learnVisible: !document.getElementById('view-learn').hidden,
  courseInSession: document.getElementById('learnSlot').textContent.includes('高等数学'),
}));

// ---- 9. 首页 DDL 区块：今天到期 + 添加 + 勾选 + Ctrl+K 检索 ----
await nav('home', 600);
const todayStr = await page.evaluate(() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
});
await page.evaluate(() => [...document.querySelectorAll('.hm-section-head button')].find(b => b.textContent.includes('添加 DDL')).click());
await sleep(300);
await page.evaluate(due => {
  const dlg = document.querySelector('.ddl-dialog');
  dlg.querySelector('input[maxlength="60"]').value = 'W2DDL 论文今天交';
  dlg.querySelector('select').value = 'paper';
  dlg.querySelector('input[type="date"]').value = due;
  [...dlg.querySelectorAll('button')].find(b => b.textContent.includes('保存 DDL')).click();
}, todayStr);
await sleep(400);
R.homeDdl = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.hm-ddl-list .ddl-row')];
  const today = rows.find(r => r.textContent.includes('W2DDL 论文今天交'));
  const exam = rows.find(r => r.textContent.includes('W2DDL 高数期末'));
  return {
    section: [...document.querySelectorAll('.hm-section-head h2')].some(h => h.textContent.includes('DDL')),
    todayBadge: today?.querySelector('.ddl-badge')?.textContent || '',
    examBadge: exam?.querySelector('.ddl-badge')?.textContent || '',
    rows: rows.length,
  };
});
await shot('w2-home-ddl.png');
await page.evaluate(() => [...document.querySelectorAll('.hm-ddl-list .ddl-row')].find(r => r.textContent.includes('W2DDL 论文今天交')).querySelector('.ddl-check').click());
await sleep(300);
R.homeDdlToggle = await page.evaluate(() => JSON.parse(localStorage.getItem('deadlines')).find(d => d.title === 'W2DDL 论文今天交').done === true);
const openPalette = async () => { await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control'); await sleep(250); };
await openPalette();
await page.type('.cp-input', 'W2DDL');
await sleep(450);
R.paletteDdl = await page.evaluate(() => ({
  kinds: [...document.querySelectorAll('.cp-item .cp-kind')].map(k => k.textContent),
  titles: [...document.querySelectorAll('.cp-item .cp-title')].map(t => t.textContent),
}));
await page.keyboard.press('Escape');
await sleep(200);

// ---- 10. 顶栏番茄钟：自定义 1 分钟绑定课程 → 暂停/继续 → 自动完成 ----
await page.evaluate(() => document.getElementById('focusBtn').click());
await sleep(250);
R.focusPanelOpen = await page.evaluate(() => !document.getElementById('focusPanel').hidden);
const firstCourseId = await page.evaluate(() => String(JSON.parse(localStorage.getItem('schedule')).courses[0].id));
await page.evaluate(id => {
  const panel = document.getElementById('focusPanel');
  const custom = panel.querySelector('.fp-custom input');
  custom.value = '1';
  custom.dispatchEvent(new Event('change'));
  const sel = panel.querySelector('.fp-course select');
  sel.value = id;
  sel.dispatchEvent(new Event('change'));
}, firstCourseId);
await sleep(200);
await shot('w2-focus-panel.png');
await page.evaluate(() => [...document.querySelectorAll('#focusPanel .fp-actions button')].find(b => b.textContent === '开始').click());
await sleep(3000);
R.focusRunning = await page.evaluate(() => ({
  pillRunning: document.getElementById('focusBtn').classList.contains('running'),
  pillTime: document.getElementById('focusTime').textContent,
  pillCourse: document.getElementById('focusCourse').textContent,
}));
await page.evaluate(() => [...document.querySelectorAll('#focusPanel .fp-actions button')].find(b => b.textContent === '暂停').click());
await sleep(300);
R.focusPaused = await page.evaluate(() => ({
  paused: document.getElementById('focusBtn').classList.contains('paused'),
  timeFrozen: document.getElementById('focusTime').textContent,
}));
await sleep(1500);
R.focusPauseHolds = await page.evaluate(t => document.getElementById('focusTime').textContent === t, R.focusPaused.timeFrozen);
await page.evaluate(() => [...document.querySelectorAll('#focusPanel .fp-actions button')].find(b => b.textContent === '继续').click());
await sleep(62000); // 剩余不足 1 分钟，等待自动完成
R.focusComplete = await page.evaluate(() => {
  const logs = JSON.parse(localStorage.getItem('focusLogs') || '[]');
  return {
    logs: logs.length,
    minutes: logs[0]?.minutes,
    bound: String(logs[0]?.courseId) === String(JSON.parse(localStorage.getItem('schedule')).courses[0].id),
    status: document.querySelector('.fp-status')?.textContent || '',
    pillIdle: !document.getElementById('focusBtn').classList.contains('running'),
  };
});

// ---- 11. 专注 25 分钟模式 → 提前结算（真实等待 ≥1 分钟） ----
await page.evaluate(() => [...document.querySelectorAll('#focusPanel .fp-mode')].find(b => b.textContent.includes('专注 25')).click());
await sleep(200);
await page.evaluate(() => [...document.querySelectorAll('#focusPanel .fp-actions button')].find(b => b.textContent === '开始').click());
await sleep(61000);
await page.evaluate(() => [...document.querySelectorAll('#focusPanel .fp-actions button')].find(b => b.textContent.includes('提前结算')).click());
await sleep(400);
R.focusSettle = await page.evaluate(() => {
  const logs = JSON.parse(localStorage.getItem('focusLogs') || '[]');
  return { logs: logs.length, latestMinutes: logs[0]?.minutes, status: document.querySelector('.fp-status')?.textContent || '' };
});
await page.keyboard.press('Escape');
await sleep(200);

// ---- 12. 专注分钟数三处实时联动 + 刷新持久化 ----
await nav('home', 600);
R.homeFocus = await page.evaluate(() => document.querySelector('.hm-hero-sub')?.textContent.includes('今日专注 2 分钟'));
await page.evaluate(() => document.querySelector('.hm-course-row.clickable').click());
await sleep(400);
R.spaceFocus = await page.evaluate(() => document.querySelector('.cs-meta-focus')?.textContent.includes('2 分钟'));
await page.evaluate(() => document.querySelector('.cs-close').click());
await sleep(250);
await nav('review', 600);
await page.evaluate(() => [...document.querySelectorAll('.rv-tab')].find(b => b.textContent.includes('学情画像')).click());
await sleep(800);
R.profileFocus = await page.evaluate(() => ({
  tile: [...document.querySelectorAll('.rv-stat')].find(t => t.textContent.includes('累计专注'))?.querySelector('b')?.textContent,
  focusCols: document.querySelectorAll('.rv-load-bar.focus').length,
  todayMinutes: [...document.querySelectorAll('.rv-load-col')].filter(c => c.querySelector('.rv-load-bar.focus')).pop()?.querySelector('.rv-load-num')?.textContent,
}));
await shot('w2-profile-focus.png');
await page.reload({ waitUntil: 'networkidle0' });
await sleep(500);
R.focusPersist = await page.evaluate(() => ({
  logs: JSON.parse(localStorage.getItem('focusLogs') || '[]').length,
  homeShows: document.querySelector('.hm-hero-sub')?.textContent.includes('今日专注 2 分钟'),
}));

// ---- 13. 全站备份：含 deadlines / focusLogs，不含任何密钥；导入恢复 ----
await page.evaluate(() => {
  localStorage.setItem('llmProfiles', JSON.stringify([{ id: 'p1', name: 'test', baseUrl: 'https://api.test/v1', apiKey: 'sk-W2-SECRET', model: 'm' }]));
  localStorage.setItem('tavilyKey', 'tvly-W2-SECRET');
});
const backupText = await page.evaluate(async () => {
  let captured = null;
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = b => { captured = b; return orig(b); };
  document.getElementById('backupExport').click();
  URL.createObjectURL = orig;
  return captured ? await captured.text() : '';
});
const backup = JSON.parse(backupText || '{}');
R.backup = {
  hasDeadlines: Array.isArray(backup.data?.deadlines) && backup.data.deadlines.length === 2,
  hasFocusLogs: Array.isArray(backup.data?.focusLogs) && backup.data.focusLogs.length === 2,
  hasWeek: backup.data?.schedule?.currentWeek >= 1,
  noKeys: !backupText.includes('sk-W2-SECRET') && !backupText.includes('tvly-W2-SECRET') && !backupText.includes('llmProfiles'),
};
await page.evaluate(() => { localStorage.setItem('deadlines', '[]'); localStorage.setItem('focusLogs', '[]'); });
await page.evaluate(text => {
  const file = new File([text], 'backup.json', { type: 'application/json' });
  const dt = new DataTransfer(); dt.items.add(file);
  const input = document.getElementById('backupFile');
  input.files = dt.files;
  input.dispatchEvent(new Event('change'));
}, backupText);
await sleep(1500);
R.backupRestore = await page.evaluate(() => ({
  status: document.getElementById('backupStatus').textContent.includes('已恢复'),
  deadlines: JSON.parse(localStorage.getItem('deadlines')).length,
  focusLogs: JSON.parse(localStorage.getItem('focusLogs')).length,
  homeShows: document.querySelector('.hm-hero-sub')?.textContent.includes('今日专注 2 分钟'),
}));

// ---- 14. 桌面溢出 + 浅色主题 ----
R.desktopNoOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
await page.evaluate(() => document.getElementById('themeBtn').click());
await sleep(350);
await shot('w2-light-home.png');
await nav('schedule', 500);
R.lightScheduleOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
await shot('w2-light-schedule.png');
await page.evaluate(() => document.getElementById('themeBtn').click());
await sleep(250);

// ---- 15. 移动端 390×844 ----
await page.setViewport({ width: 390, height: 844 });
await page.goto(BASE, { waitUntil: 'networkidle0' });
await sleep(600);
const mOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
R.mobileHome = await mOverflow();
R.mobileHomeDdl = await page.evaluate(() => document.querySelectorAll('.hm-ddl-list .ddl-row').length);
await shot('w2-mobile-home.png');
await nav('schedule', 600);
R.mobileSchedule = await mOverflow();
R.mobileWeekNav = await page.evaluate(() => document.getElementById('ttWeekNav').offsetWidth > 0);
await page.evaluate(() => document.getElementById('ttWeekNext').click());
await sleep(300);
await shot('w2-mobile-schedule.png');
await clickCourse('高等数学');
await sleep(300);
await page.evaluate(() => document.getElementById('fSpaceBtn').click());
await sleep(500);
R.mobileSpace = await page.evaluate(() => ({
  open: document.getElementById('csOverlay').classList.contains('open'),
  noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
}));
await shot('w2-mobile-space.png');
await page.evaluate(() => document.querySelector('.cs-close').click());
await sleep(250);
await page.evaluate(() => document.getElementById('focusBtn').click());
await sleep(300);
R.mobileFocusPanel = await page.evaluate(() => ({
  open: !document.getElementById('focusPanel').hidden,
  noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
}));
await shot('w2-mobile-focus.png');
await page.keyboard.press('Escape');
await sleep(200);
await openPalette();
await page.type('.cp-input', 'W2DDL');
await sleep(450);
R.mobilePaletteDdl = await page.evaluate(() => ({
  hit: [...document.querySelectorAll('.cp-item .cp-kind')].some(k => k.textContent === 'DDL'),
  noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
}));
await page.keyboard.press('Escape');
await sleep(200);
await nav('review', 600);
await page.evaluate(() => [...document.querySelectorAll('.rv-tab')].find(b => b.textContent.includes('学情画像')).click());
await sleep(800);
R.mobileProfile = await mOverflow();
await shot('w2-mobile-profile.png');

R.errors = [...new Set(errors)];
R.bad = bad;
await writeFile(new URL('w2-results.json', ART), JSON.stringify(R, null, 2));
console.log(JSON.stringify(R, null, 2));
await browser.close();
if (R.errors.length || R.bad.length) process.exitCode = 1;