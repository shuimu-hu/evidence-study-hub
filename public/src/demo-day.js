// 演示学习日沙盒：空白初始态一键注入 / 一键清除一份真实大学生学习日示例数据。
// 所有演示条目使用 demo- 前缀 ID；注入清单记录在 hub.demoManifest.v1，清除时只移除演示数据。
import * as store from './store.js';
import { reloadAfterRestore } from './views/modules.js';

const FLAG_KEY = 'hub.demoSeeded.v1';
const MANIFEST_KEY = 'hub.demoManifest.v1';
const DAY_MS = 86400000;

function dayKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const offsetKey = n => dayKey(new Date(Date.now() + n * DAY_MS));

function readJSON(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v ?? fallback;
  } catch { return fallback; }
}

export function isDemoSeeded() {
  return localStorage.getItem(FLAG_KEY) === '1';
}

const PASSAGE_P1 = 'Digital twins, software models that mirror the condition of a physical system, have moved from a niche engineering tool into a tempting solution for urban management. A virtual copy of a bridge can combine sensor readings, weather records, and inspection reports, allowing engineers to test how different loads might affect its structure before choosing a repair.';
const PASSAGE_P2 = 'The appeal is easy to understand. Physical experiments are costly, and many systems cannot be disturbed while people depend on them. A model can be run repeatedly under conditions that have never occurred, and an intervention can be compared with alternatives without interrupting the real service. For this reason, digital twins are often described as rehearsal spaces for decisions rather than crystal balls that forecast the future.';
const PASSAGE_P3 = "That distinction matters because a twin is only as reliable as the data and assumptions that sustain it. Sensors drift, buildings change, and human behavior resists neat mathematical rules. A model that reproduces yesterday's patterns accurately may still fail when an unusual heat wave, a sudden policy change, or a new social habit alters the underlying relationships. The polished image on a screen can therefore create an illusion of completeness, hiding information that was never collected.";

const VOCAB_STEM = 'The new housing policy is likely to ______ existing inequalities unless officials consult the communities most affected.';
const MATH_STEM = '已知函数 \\(f(x)=\\int_0^x e^{t^2}\\sin t\\,\\mathrm{d}t\\)，\\(g(x)=\\int_0^x e^{t^2}\\,\\mathrm{d}t\\cdot\\sin^2 x\\)，则';

// 刷题模块有 120ms 防抖落盘：先卸载再等待，避免旧内存态覆盖刚写入的演示数据
async function quiesceQuizStore() {
  await reloadAfterRestore();
  await new Promise(r => setTimeout(r, 260));
}

export async function seedDemoDay() {
  if (isDemoSeeded()) return false;
  await quiesceQuizStore();
  const now = Date.now();
  const todayWd = ((new Date().getDay() + 6) % 7) + 1;

  const courses = [
    { id: 'demo-course-1', name: '高等数学', teacher: '王建国', location: '一教 201', day: todayWd, start: 1, end: 2, color: '#5b8ff9' },
    { id: 'demo-course-2', name: '大学英语（考研）', teacher: '李慧', location: '外语楼 305', day: (todayWd % 7) + 1, start: 3, end: 4, color: '#5ad8c8' },
    { id: 'demo-course-3', name: '线性代数', teacher: '陈立', location: '一教 402', day: ((todayWd + 1) % 7) + 1, start: 1, end: 2, color: '#c8f57a' },
    { id: 'demo-course-4', name: '科研方法与论文写作', teacher: '赵敏', location: '图书馆报告厅', day: ((todayWd + 2) % 7) + 1, start: 5, end: 6, color: '#f6bd16' },
  ];
  const schedule = { periods: store.getSchedule().periods, courses, currentWeek: store.getSchedule().currentWeek || 1 };
  const deadlines = [
    { id: 'demo-ddl-1', title: '高等数学期中考试', courseId: 'demo-course-1', dueDate: offsetKey(2), kind: 'exam', done: false },
    { id: 'demo-ddl-2', title: '科研方法课程论文初稿', courseId: 'demo-course-4', dueDate: offsetKey(6), kind: 'paper', done: false },
  ];
  const focusLogs = [
    { id: 'demo-focus-1', date: offsetKey(0), minutes: 25, courseId: 'demo-course-1', label: '高等数学 · 错题复盘' },
    { id: 'demo-focus-2', date: offsetKey(-1), minutes: 20, courseId: 'demo-course-2', label: '英语 · 语境词汇精读' },
    { id: 'demo-focus-3', date: offsetKey(-3), minutes: 20, courseId: 'demo-course-4', label: '论文核查 · 数字孪生综述' },
  ];
  const reviewCards = [
    {
      id: 'demo-card-quiz', createdAt: new Date(now).toISOString(), courseId: 'demo-course-1', module: 'quiz',
      uid: 'kaoyan-math1#1', chapter: '一元函数微分学', bank: '考研数学（一）真题库',
      title: '考研数学（一）真题库 · 单选题',
      front: MATH_STEM,
      back: '参考答案：B（\\(x=0\\) 是 \\(f(x)\\) 的极值点，\\((0,0)\\) 是曲线 \\(y=g(x)\\) 的拐点）\n\n解析：变限积分求导得 \\(f\'(x)=e^{x^2}\\sin x\\)，\\(f\'\'(0)=1>0\\)，故 \\(x=0\\) 是极小值点；\\(g(x)\\) 在 \\(x=0\\) 两侧二阶导变号，\\((0,0)\\) 是拐点。\n\n我的作答：B. 正确选项',
      source: '2025年考研数学（一）·第1题',
      tags: ['一元函数微分学', '单选题'],
      srs: { interval: 1, ease: 2.5, reps: 1, nextReviewAt: now - 3600000, status: 'learning', lastQ: 3, lastAt: now - 7200000 },
    },
    {
      id: 'demo-card-vocab', createdAt: new Date(now - 2 * DAY_MS).toISOString(), courseId: 'demo-course-2', module: 'vocab',
      word: 'exacerbate', title: '词卡',
      front: 'exacerbate',
      back: 'v. 使恶化；加剧\n\n初遇原句：' + VOCAB_STEM + '\n\n易混：alleviate 减轻、缓解（逻辑方向相反）\n短语：exacerbate inequalities 加剧不平等',
      source: '英语词卡 · 刷题划词收词',
      tags: ['CET-6', '语境词汇', '概念混淆'],
      srs: { interval: 6, ease: 2.5, reps: 2, nextReviewAt: now + 2 * DAY_MS, status: 'review', lastQ: 5, lastAt: now - DAY_MS },
    },
    {
      id: 'demo-card-verify', createdAt: new Date(now - DAY_MS).toISOString(), courseId: 'demo-course-4', module: 'verify',
      front: '数字孪生模型能够准确预测城市系统在未来极端事件下的表现。',
      claim: '数字孪生模型能够准确预测城市系统在未来极端事件下的表现。',
      issues: [{
        claim: '数字孪生可准确预测未来极端事件',
        label: '证据不足',
        reason: '原文强调模型只在既有数据与假设范围内可靠，极端事件可能破坏底层关系，原文并未支持“准确预测未来”的说法。',
        citations: [{ label: '原文 P3', quote: "A model that reproduces yesterday's patterns accurately may still fail when an unusual heat wave, a sudden policy change, or a new social habit alters the underlying relationships." }],
      }],
      source: '依据核查 · 数字孪生与城市治理综述（示例材料）',
      tags: ['依据核查', '证据不足'],
    },
  ];
  const verifyMaterials = [{
    id: 'demo-mat-1', title: '数字孪生与城市治理 · 综述节选（示例）', courseId: 'demo-course-4', fileType: 'paste',
    paragraphs: [
      { id: 'p1', page: '1', text: PASSAGE_P1 },
      { id: 'p2', page: '2', text: PASSAGE_P2 },
      { id: 'p3', page: '3', text: PASSAGE_P3 },
    ],
    savedAt: new Date(now - 2 * DAY_MS).toISOString(),
  }];
  // restoreExternalData 只更新内存缓存，持久化需显式写入（与全站档案导入流程一致）
  localStorage.setItem('schedule', JSON.stringify(schedule));
  localStorage.setItem('deadlines', JSON.stringify(deadlines));
  localStorage.setItem('focusLogs', JSON.stringify(focusLogs));
  localStorage.setItem('reviewCards', JSON.stringify(reviewCards));
  localStorage.setItem('verifyMaterials', JSON.stringify(verifyMaterials));
  store.restoreExternalData({ schedule, deadlines, focusLogs, reviewCards, verifyMaterials });

  const quiz = {
    version: 1,
    records: {
      'kaoyan-math1#1': { status: 'correct', choice: ['B'], attempts: 1, updatedAt: now - 2 * DAY_MS },
      'cet-english#11': {
        status: 'wrong', choice: ['A'], attempts: 1, inBook: true, streak: 0,
        causeTags: ['概念混淆'],
        reviewNote: '把 unless 的逻辑方向读反了：不咨询受影响社区，不平等会加剧（exacerbate）而不是减轻（alleviate）。',
        updatedAt: now - DAY_MS,
      },
    },
    favorites: [], customBanks: [], exam: null,
    prefs: { bankId: 'cet-english', filters: { paper: '', chapter: '', type: '', status: 'all', search: '', cause: '' }, order: 'seq', seed: 1, last: { 'cet-english': 'cet-english#11' } },
  };
  localStorage.setItem('evidenceQuiz.v1', JSON.stringify(quiz));

  const heat = { [offsetKey(0)]: 4, [offsetKey(-1)]: 6, [offsetKey(-3)]: 5, [offsetKey(-5)]: 8, [offsetKey(-8)]: 3, [offsetKey(-13)]: 6, [offsetKey(-20)]: 4, [offsetKey(-27)]: 5, [offsetKey(-40)]: 3 };
  const vocab = {
    dailyGoal: 20,
    streak: { count: 2, lastDate: offsetKey(0) },
    daily: { date: offsetKey(0), learned: 4 },
    srs: {
      exacerbate: { interval: 1, ease: 2.3, reps: 1, nextReviewAt: now - 3600000, status: 'learning', wrongCount: 1, lastQ: 1, lastAt: now - DAY_MS },
      alleviate: { interval: 6, ease: 2.5, reps: 2, nextReviewAt: now + 2 * DAY_MS, status: 'review', wrongCount: 0, lastQ: 5, lastAt: now - DAY_MS },
      simulate: { interval: 1, ease: 2.5, reps: 1, nextReviewAt: now - 7200000, status: 'learning', wrongCount: 0, lastQ: 3, lastAt: now - 3 * DAY_MS },
      bottleneck: { interval: 6, ease: 2.6, reps: 2, nextReviewAt: now + 3 * DAY_MS, status: 'review', wrongCount: 0, lastQ: 5, lastAt: now - 5 * DAY_MS },
    },
    notebook: [{
      word: 'exacerbate',
      trans: [{ pos: 'v.', meaning: '使恶化；加剧' }],
      phrases: [{ en: 'exacerbate inequalities', zh: '加剧不平等' }],
      note: '阅读逻辑方向题易错词：unless 条件句里与 alleviate 方向相反。',
      contextSentence: VOCAB_STEM,
      contextSource: '循证刷题 · CET 词汇单选 第11题',
      sourceUid: 'cet-english#11',
      source: 'quiz',
      addedAt: now - DAY_MS,
    }],
    customBooks: {}, writing: [], heat,
    ui: { order: 'seq', seed: 1, unitMode: false, unitByBook: {} },
  };
  localStorage.setItem('vocabModule.v1', JSON.stringify(vocab));

  const tutor = {
    sessions: [{
      id: 'demo-sess-1', scriptId: null,
      title: '错题引导：语境词汇辨析', topic: '单选题',
      material: '学生作答：A. alleviate\n\n出处：四六级英语精选套卷 · 原创语境词汇 · 第11题',
      question: VOCAB_STEM,
      hiddenAnswer: 'B',
      courseName: '大学英语（考研）', sourceModule: 'quiz-module',
      context: '', feynman: false, draftImage: '', feynmanScore: null,
      goals: [
        { id: 'xg1', label: '定位错误根因' },
        { id: 'xg2', label: '理解正确思路' },
        { id: 'xg3', label: '独立复述解法' },
      ],
      completedGoalIds: ['xg1'],
      messages: [
        { role: 'tutor', text: '我收到了来自「循证刷题」的一道语境词汇题。先别急着看答案——告诉我：unless 引导的条件句里，主句的动作方向应该是“减轻”还是“加剧”不平等？', move: 'diagnose', badge: '诊断定位', ts: now - DAY_MS },
        { role: 'user', text: '如果官员不咨询社区，政策应该会减轻不平等？我选了 alleviate。', ts: now - DAY_MS + 60000 },
        { role: 'tutor', text: '注意 unless 的逻辑方向：不咨询受影响最大的社区 → 政策更可能让既有不平等恶化。所以这里需要“加剧”方向的词。再想想：exacerbate 和 alleviate 哪个符合这个方向？', move: 'rectify', badge: '误解纠偏', ts: now - DAY_MS + 120000 },
      ],
      currentStageIndex: 0, hintLevel: 0, stuckCount: 1,
      createdAt: now - DAY_MS, updatedAt: now - DAY_MS + 120000,
    }],
    activeSessionId: 'demo-sess-1',
    mode: 'demo', teachingStyle: 'socratic', guardNoSpoiler: true, theme: 'dark',
  };
  localStorage.setItem('tutor-module-state', JSON.stringify(tutor));
  localStorage.setItem('hub.verifyRuns.v1', JSON.stringify({ count: 2, lastAt: now - DAY_MS }));

  localStorage.setItem(MANIFEST_KEY, JSON.stringify({
    quizUids: ['kaoyan-math1#1', 'cet-english#11'],
    vocabWords: ['exacerbate', 'alleviate', 'simulate', 'bottleneck'],
    heat, dailyLearned: 4, verifyRuns: 2, seededAt: now,
  }));
  localStorage.setItem(FLAG_KEY, '1');
  await reloadAfterRestore();
  return true;
}

export async function clearDemoDay() {
  await quiesceQuizStore();
  const manifest = readJSON(MANIFEST_KEY, {});
  const isDemo = id => String(id || '').startsWith('demo-');
  const cleaned = {
    schedule: { ...store.getSchedule(), courses: store.getCourses().filter(c => !isDemo(c.id)) },
    deadlines: store.getDeadlines().filter(d => !isDemo(d.id)),
    focusLogs: store.getFocusLogs().filter(l => !isDemo(l.id)),
    reviewCards: store.getReviewCards().filter(c => !isDemo(c.id)),
    verifyMaterials: store.getMaterials().filter(m => !isDemo(m.id)),
  };
  for (const [key, value] of Object.entries(cleaned)) localStorage.setItem(key, JSON.stringify(value));
  store.restoreExternalData(cleaned);

  const quizUids = manifest.quizUids || [];
  const quiz = readJSON('evidenceQuiz.v1', null);
  if (quiz) {
    for (const uid of quizUids) delete quiz.records?.[uid];
    quiz.favorites = (quiz.favorites || []).filter(u => !quizUids.includes(u));
    localStorage.setItem('evidenceQuiz.v1', JSON.stringify(quiz));
  }
  const vocabWords = manifest.vocabWords || [];
  const vocab = readJSON('vocabModule.v1', null);
  if (vocab) {
    for (const w of vocabWords) delete vocab.srs?.[w];
    vocab.notebook = (vocab.notebook || []).filter(e => !vocabWords.includes(String(e.word || '').toLowerCase()));
    for (const [d, n] of Object.entries(manifest.heat || {})) {
      if (vocab.heat?.[d] != null) {
        vocab.heat[d] = Math.max(0, vocab.heat[d] - n);
        if (!vocab.heat[d]) delete vocab.heat[d];
      }
    }
    if (vocab.daily?.date === offsetKey(0)) vocab.daily.learned = Math.max(0, (vocab.daily.learned || 0) - (manifest.dailyLearned || 0));
    vocab.streak = { count: 0, lastDate: '' };
    localStorage.setItem('vocabModule.v1', JSON.stringify(vocab));
  }
  const tutor = readJSON('tutor-module-state', null);
  if (tutor) {
    tutor.sessions = (tutor.sessions || []).filter(s => !isDemo(s.id));
    if (isDemo(tutor.activeSessionId)) tutor.activeSessionId = tutor.sessions[0]?.id || null;
    localStorage.setItem('tutor-module-state', JSON.stringify(tutor));
  }
  const runs = readJSON('hub.verifyRuns.v1', null);
  if (runs) {
    runs.count = Math.max(0, (runs.count || 0) - (manifest.verifyRuns || 0));
    localStorage.setItem('hub.verifyRuns.v1', JSON.stringify(runs));
  }
  localStorage.removeItem(FLAG_KEY);
  localStorage.removeItem(MANIFEST_KEY);
  await reloadAfterRestore();
  return true;
}