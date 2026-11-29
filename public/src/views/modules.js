// 新模块胶水层：辅助学习 / 循证刷题 / 英语词卡的懒挂载、跨模块联动与统一复习卡弹窗
import { byId, el } from '../dom.js';
import * as store from '../store.js';
import * as packDb from '../pack-db.js';
import { searchKbs } from '../kb-query.js';
import { mountTutorModule } from '../../modules/tutor/tutor-view.js';
import { mountVocabModule } from '../../modules/vocab/vocab-view.js';
import { installWordLookup } from '../../modules/vocab/word-lookup.js';
import { reloadState as reloadVocabState } from '../../modules/vocab/vocab-store.js';
import { reloadState as reloadTutorState, setActiveSession as setTutorSession } from '../../modules/tutor/tutor-store.js';

let hubRef = null;
let tutorHandle = null;
let vocabHandle = null;
let quizApi = null;
let quizMountPromise = null;

// 默认走推理核查槽位；识图（草稿批改）与快速（翻译精评）由调用方显式传 task
const getLlmConfig = (task) => store.analyzeLlmConfig(task || 'reasoning') || null;

// ---- 联动①：跨模块唤起辅助学习（启用知识库时附带 Top-2 按需召回片段作参考） ----
export async function askTutor(payload) {
  hubRef.showView('learn');
  let material = payload.material || '';
  try {
    const query = String(payload.question || payload.topic || '').slice(0, 200);
    const search = searchKbs(query, { topK: 2 });
    const timeout = new Promise(resolve => setTimeout(() => resolve({ hits: [] }), 2500));
    const { hits } = await Promise.race([search, timeout]);
    if (hits.length) {
      material += '\n\n【知识库参考（按需召回）】\n' + hits.map(h => `（${h.kbName}${h.loc ? ' · ' + h.loc : ''}）${h.text}`).join('\n\n');
    }
  } catch { /* 知识库不可用时不阻断辅导 */ }
  tutorHandle?.openWithContext({ ...payload, material });
}

function quizAskTutor(p) {
  askTutor({
    sourceModule: 'quiz-module',
    title: p.draftSummary ? `草稿陪练：${p.bank || p.kind || '题目'}` : `错题引导：${p.bank || p.kind || '题目'}`,
    topic: p.kind || p.bank || '',
    question: p.stem,
    hiddenAnswer: p.answer,
    draftImage: p.draftImage || '',
    context: p.draftSummary ? `学生草稿：${p.draftSummary}` : undefined,
    material: [
      p.draftSummary && `学生草稿：${p.draftSummary}`,
      p.explanation,
      p.myAnswer && `学生作答：${p.myAnswer}`,
      p.source && `出处：${p.source}`,
    ].filter(Boolean).join('\n\n'),
  });
}

function vocabAskTutor(p) {
  if (p.type === 'word') {
    const trans = (p.trans || []).map(t => `${t.pos ? t.pos + '. ' : ''}${t.meaning}`).join('；');
    const phrases = (p.phrases || []).map(ph => `${ph.en} → ${ph.zh}`).join('；');
    askTutor({
      sourceModule: 'vocab-module',
      title: `词义辨析：${p.word}`,
      topic: p.word,
      question: `请帮我辨析单词「${p.word}」：核心词义、易混词对比与地道用法。`,
      material: [
        `词库释义：${trans || '无'}`,
        phrases && `常见短语：${phrases}`,
        p.book && `词书：${p.book}`,
      ].filter(Boolean).join('\n'),
    });
  } else if (p.type === 'sentence') {
    askTutor({
      sourceModule: 'vocab-module',
      title: `长难句精读：${p.tag || p.level || '学术英语'}`,
      topic: p.tag || '英语长难句',
      question: '请先不直接给全文翻译，循序讲解这个句子的语法骨架、修饰成分与翻译顺序，并给我一道同类变式练习。',
      hiddenAnswer: p.translation || '',
      material: [
        `难度：${p.level || 'CET-6'}`,
        `原句：${p.sentence || ''}`,
        `主干：${[p.backbone?.subject, p.backbone?.verb, p.backbone?.object].filter(Boolean).join(' / ')}`,
        `考点：${p.tag || ''}`,
      ].filter(Boolean).join('\n'),
    });
  } else {
    askTutor({
      sourceModule: 'vocab-module',
      title: `作文辅导：${p.title || '仿写'}`,
      topic: p.title || '四六级写作',
      question: `这是我按「${p.title || '范文'}」（${p.level || 'CET-6'}）写的仿写草稿（约 ${p.wordCount || 0} 词），请从结构与高分表达角度引导我改进。`,
      material: `级别：${p.level || 'CET-6'}\n\n${p.text || ''}`,
    });
  }
}

// ---- 懒挂载（首次进入视图时初始化，离开不卸载，状态不丢失） ----
function ensureLearn() {
  if (tutorHandle) return;
  tutorHandle = mountTutorModule(byId('learnSlot'), {
    get courses() { return store.getCourses(); },
    getLlmConfig,
    onSaveReviewCard(card) {
      try {
        store.addReviewCard({
          module: 'tutor',
          source: card.courseName ? `辅助学习 · ${card.courseName}` : '辅助学习',
          ...card,
        });
      } catch { /* 存储不可用时不阻断对话 */ }
    },
    onDrillQuiz(topic, courseName) {
      void drillCourseInQuiz(courseName || topic);
    },
    onOpenCourseIngest: session => hubRef.openPackHub?.('import', { type: 'course', sessionId: session?.id }),
    onOpenModelSettings: () => hubRef.openLlmModal('model'),
    // W6.8 Studio：验收题一键入库「循证刷题」并直接开刷
    async onImportQuizBank(name, questions) {
      hubRef.showView('practice');
      await ensurePractice();
      return quizApi?.importAndDrill(name, questions);
    },
  });
}

function ensurePractice() {
  if (quizApi || quizMountPromise) return quizMountPromise;
  const slot = byId('practiceSlot');
  slot.textContent = '模块加载中…';
  quizMountPromise = (async () => {
    try {
      const { mountQuizModule } = await import('../../modules/quiz/quiz-view.js');
      quizApi = await mountQuizModule(slot, {
        assetsBase: '/modules/quiz/assets/',
        readCachedJson: async (key) => (await packDb.getBlob(key))?.data ?? null,
        getOfflineKeys: async () => {
          try {
            const packs = await packDb.listCachedPacks();
            return packs.filter(p => p.offline).flatMap(p => p.itemKeys || []);
          } catch { return []; }
        },
        onOpenPackHub: () => hubRef.openPackHub?.('quiz'),
        onOpenImport: (type) => hubRef.openPackHub?.('import', { type }),
        get courses() { return store.getCourses(); },
        getLlmConfig,
        onSaveReviewCard(card) {
          store.addReviewCard({
            module: 'quiz',
            uid: card.id,
            chapter: card.chapter,
            bank: card.bank,
            title: [card.bank, card.type || card.kind].filter(Boolean).join(' · '),
            front: card.stem,
            back: `参考答案：${card.answer}\n\n解析：${card.explanation || '（无）'}${card.myAnswer ? `\n\n我的作答：${card.myAnswer}` : ''}${card.causes?.length ? `\n\n错因：${card.causes.join('、')}` : ''}${card.reviewNote ? `\n复盘笔记：${card.reviewNote}` : ''}`,
            source: card.source || card.bank || '循证刷题',
            tags: card.tags || [],
          });
        },
        onAskTutor: quizAskTutor,
      });
    } catch (err) {
      slot.textContent = '';
      slot.append(el('p', `刷题模块加载失败：${err.message}`, 'note'));
      quizMountPromise = null;
    }
  })();
  return quizMountPromise;
}

function ensureVocab() {
  if (vocabHandle) return;
  vocabHandle = mountVocabModule(byId('vocabSlot'), {
    getLlmConfig,
    onOpenPackHub: () => hubRef.openPackHub?.('quiz'),
    onOpenImport: (type) => hubRef.openPackHub?.('import', { type }),
    getOfflineKeys: async () => {
      try {
        const packs = await packDb.listCachedPacks();
        return packs.filter(p => p.offline).flatMap(p => p.itemKeys || []);
      } catch { return []; }
    },
    onSaveReviewCard(card) {
      try {
        store.addReviewCard({
          module: 'vocab',
          title: card.source === 'vocab-writing' ? '黄金句型' : '词卡',
          ...card,
        });
      } catch { /* 存储不可用时模块自带本地兜底提示 */ }
    },
    onAskTutor: vocabAskTutor,
    onJumpToQuiz(uid) {
      return gotoQuizQuestion(uid);
    },
  });
}

// ---- 联动③：统一复习卡弹窗（核查争点卡 + 多源问答卡） ----
const MODULE_LABELS = { search: '一手检索', verify: '依据核查', quiz: '循证刷题', vocab: '英语词卡', tutor: '辅助学习' };
const CARD_DELIMS = [
  { left: '\\[', right: '\\]', display: true },
  { left: '$$', right: '$$', display: true },
  { left: '\\(', right: '\\)', display: false },
  { left: '$', right: '$', display: false },
];

function typesetCards(node) {
  if (!window.renderMathInElement) return;
  try {
    window.renderMathInElement(node, { delimiters: CARD_DELIMS, throwOnError: false, strict: 'ignore', trust: false });
  } catch { /* 公式渲染失败不阻断展示 */ }
}

function renderVerifyCard(card) {
  const details = el('details', undefined, 'review-card');
  details.append(el('summary', card.front), el('p', card.source, 'note'), el('p', card.claim));
  for (const issue of card.issues || []) {
    const block = el('div');
    block.append(el('p', `${issue.claim} · ${issue.label}。 ${issue.reason}`));
    for (const { label, quote } of issue.citations || []) {
      block.append(el('p', `${label} · “${quote}”`, 'note'));
    }
    details.append(block);
  }
  return details;
}

function renderQaCard(card) {
  const details = el('details', undefined, 'review-card qa-card');
  const summary = el('summary');
  summary.append(el('span', card.front || card.title || '复习卡', 'qa-front'));
  summary.append(el('span', MODULE_LABELS[card.module] || '复习卡', 'rc-badge rc-' + (card.module || 'other')));
  details.append(summary);
  if (card.title && card.title !== card.front) details.append(el('p', card.title, 'qa-title'));
  if (card.back) details.append(el('p', card.back, 'qa-back'));
  const tags = (card.tags || []).filter(Boolean);
  if (tags.length) {
    const row = el('div', undefined, 'qa-tags');
    tags.forEach(t => row.append(el('span', String(t), 'qa-tag')));
    details.append(row);
  }
  if (card.source) details.append(el('p', `来源：${card.source}`, 'note'));
  const del = el('button', '删除这张卡', 'rc-del');
  del.type = 'button';
  del.addEventListener('click', () => store.removeReviewCard(card.id));
  details.append(del);
  return details;
}

function renderCardList(courseFilter) {
  const list = byId('card-list');
  list.replaceChildren();
  let cards = store.getReviewCards();
  if (courseFilter) {
    const key = String(courseFilter).toLowerCase();
    cards = cards.filter(c => [c.courseName, c.source, c.title, c.front].some(v => typeof v === 'string' && v.toLowerCase().includes(key)));
    const note = el('div', undefined, 'qa-tags');
    note.append(el('span', `仅显示与「${courseFilter}」相关的 ${cards.length} 张`, 'qa-tag'));
    const all = el('button', '显示全部复习卡', 'rc-del');
    all.type = 'button';
    all.style.color = 'var(--text-secondary)';
    all.addEventListener('click', () => renderCardList());
    note.append(all);
    list.append(note);
    if (!cards.length) {
      list.append(el('p', '这门课还没有复习卡。去刷题或辅助学习里保存一张试试。', 'empty'));
      return;
    }
  } else if (!cards.length) {
    list.append(el('p', '还没有复习卡。在依据核查、循证刷题、英语词卡或辅助学习里保存一张试试。', 'empty'));
    return;
  }
  for (const card of cards) {
    list.append(Array.isArray(card.issues) ? renderVerifyCard(card) : renderQaCard(card));
  }
  typesetCards(list);
}

export function openReviewCardsDialog(filter) {
  renderCardList(filter && typeof filter.course === 'string' ? filter.course : undefined);
  const dialog = byId('cards-dialog');
  if (!dialog.open) dialog.showModal();
}

// ---- 首页 / 课表 → 刷题联动 ----
export async function gotoQuizMistakes() {
  hubRef.showView('practice');
  await ensurePractice();
  quizApi?.drillMistakes();
}

export async function drillCourseInQuiz(courseName) {
  hubRef.showView('practice');
  await ensurePractice();
  quizApi?.drillCourse(courseName);
}

// ---- 复习中心 / 命令面板 → 各模块精确定位 ----
export function getQuizApi() { return quizApi; }
export function ensureQuizMounted() { return ensurePractice(); }
export function getVocabApi() { return vocabHandle; }
export function ensureVocabMounted() { ensureVocab(); return vocabHandle; }

export async function gotoQuizQuestion(uid) {
  hubRef.showView('practice');
  await ensurePractice();
  return quizApi?.gotoQuestion(uid);
}

export async function gotoQuizChapter(bankId, chapter) {
  hubRef.showView('practice');
  await ensurePractice();
  quizApi?.drillChapter(chapter, bankId);
}

export async function gotoVocabWord(word) {
  hubRef.showView('vocab');
  ensureVocab();
  return vocabHandle?.gotoWord(word);
}

export function gotoTutorSession(id) {
  hubRef.showView('learn');
  ensureLearn();
  setTutorSession(id);
  tutorHandle?.refresh();
}

// ---- 全站档案导入后：刷新所有模块的内存态 ----
export async function reloadAfterRestore() {
  if (quizApi) {
    try { quizApi.destroy(); } catch { /* 卸载异常不阻断恢复 */ }
    quizApi = null;
    quizMountPromise = null;
  }
  if (vocabHandle) {
    try { vocabHandle.destroy(); } catch { /* 同上 */ }
    vocabHandle = null;
  }
  reloadVocabState();
  reloadTutorState();
  tutorHandle?.refresh();
  syncTopCardCount();
  const view = hubRef?.currentView();
  if (view === 'practice') await ensurePractice();
  else if (view === 'vocab') ensureVocab();
}

function syncTopCardCount() {
  byId('topCardCount').textContent = String(store.getReviewCards().length);
}

// ---- 初始化：视图生命周期 + 联动②划词查词 + 角标同步 ----
export function initModules(hub) {
  hubRef = hub;

  for (const id of ['view-search', 'view-verify', 'view-practice', 'view-learn']) {
    installWordLookup(byId(id));
  }

  store.subscribe('courses', () => {
    quizApi?.refresh();
    tutorHandle?.refresh();
  });
  store.subscribe('reviewCards', () => {
    syncTopCardCount();
    if (byId('cards-dialog').open) renderCardList();
  });
  syncTopCardCount();

  byId('cardsFullBtn').addEventListener('click', () => {
    byId('cards-dialog').close();
    hubRef.openReviewCenter?.();
  });

  return {
    learn: { onShow: ensureLearn },
    practice: {
      onShow: () => { void ensurePractice(); },
      onLeave: () => { document.querySelector('.qz-pad.open .qz-pad-head .qz-pad-icon[title*="收起草稿纸"]')?.click(); },
    },
    vocab: {
      onShow: ensureVocab,
      onLeave: () => { try { window.speechSynthesis?.cancel(); } catch { /* ignore */ } },
    },
  };
}