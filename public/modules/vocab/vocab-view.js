/**
 * vocab-view.js — 英语词卡（四六级 + 考研）· 作文背诵 · 划词查词 主视图
 * mountVocabModule(rootEl, hooks)
 * hooks: { onAskTutor(payload), onSaveReviewCard(card), getLlmConfig() }
 * 所有动态内容均通过 textContent 渲染，防 XSS。
 */

import * as store from './vocab-store.js';
import * as packDb from '../../src/pack-db.js';
import { installWordLookup } from './word-lookup.js';
import { mountDeepLearning } from './deep-learning.js';
import { slideTabPanels } from '../../src/tab-slide.js';
import { createTabInk, syncTabInk } from '../../src/tab-ink.js';

/* ---------------- 内置范文数据（原创编写，结构参考四六级考纲题材） ---------------- */

const ESSAYS = [
  {
    id: 'phenomenon',
    title: 'On the Popularity of Short Videos',
    topic: '社会现象分析',
    level: 'CET-4',
    structure: ['现象描述：短视频日益流行', '原因分析：碎片化时间 + 算法推荐', '个人观点：理性使用，趋利避害'],
    paragraphs: [
      'In recent years, short videos have gained tremendous popularity among people of all ages. Whether on the subway or in restaurants, we can always see people scrolling through their phones, absorbed in one clip after another.',
      'Several factors can account for this phenomenon. To begin with, short videos fit perfectly into our fragmented schedules, offering instant entertainment within merely a few minutes. In addition, recommendation algorithms keep delivering content that matches personal interests, which makes it hard for users to tear themselves away.',
      'From my perspective, short videos are a double-edged sword. They broaden our horizons and relieve pressure, yet excessive indulgence may erode our ability to concentrate. Therefore, we should make sensible use of them rather than become slaves to the screen.'
    ],
    highlights: ['In recent years', 'gained tremendous popularity', 'absorbed in', 'account for', 'To begin with', 'fragmented schedules', 'In addition', 'tear themselves away', 'From my perspective', 'a double-edged sword', 'broaden our horizons', 'excessive indulgence', 'Therefore', 'rather than'],
    sentences: [
      { en: 'Several factors can account for this phenomenon.', zh: '几个因素可以解释这一现象。（现象分析万能开头）' },
      { en: 'Short videos are a double-edged sword.', zh: '短视频是一把双刃剑。（利弊评价黄金句型）' },
      { en: 'We should make sensible use of them rather than become slaves to the screen.', zh: '我们应合理使用它们，而不是成为屏幕的奴隶。（观点收尾句）' }
    ]
  },
  {
    id: 'proscons',
    title: 'The Advantages and Disadvantages of Online Shopping',
    topic: '利弊对比',
    level: 'CET-4',
    structure: ['引入话题：网购成为主流消费方式', '利：便捷、比价、选择丰富', '弊：质量风险、冲动消费 + 总结建议'],
    paragraphs: [
      'Nowadays, online shopping has become an indispensable part of our daily life. With just a few taps on the screen, almost anything can be delivered to our doorstep.',
      'On the one hand, online shopping saves us the trouble of travelling to crowded stores and enables us to compare prices among countless sellers. Moreover, a wider range of choices is available online than in physical shops. On the other hand, we cannot examine products in person, so the quality is sometimes far from satisfactory. Worse still, attractive promotions often tempt consumers into impulse purchases they later regret.',
      'In conclusion, the benefits of online shopping outweigh its drawbacks, provided that we stay rational. It is advisable to check reviews carefully and make a shopping list in advance.'
    ],
    highlights: ['Nowadays', 'an indispensable part of', 'On the one hand', 'saves us the trouble of', 'Moreover', 'a wider range of', 'On the other hand', 'in person', 'far from satisfactory', 'Worse still', 'impulse purchases', 'In conclusion', 'outweigh its drawbacks', 'provided that', 'It is advisable to', 'in advance'],
    sentences: [
      { en: 'Online shopping has become an indispensable part of our daily life.', zh: '网购已成为日常生活中不可或缺的一部分。（话题引入）' },
      { en: 'The benefits of online shopping outweigh its drawbacks, provided that we stay rational.', zh: '只要我们保持理性，网购的利大于弊。（利弊权衡高分句）' },
      { en: 'It is advisable to check reviews carefully and make a shopping list in advance.', zh: '建议仔细查看评论并提前列好购物清单。（建议句型）' }
    ]
  },
  {
    id: 'chart',
    title: "Changes in College Students' Reading Habits",
    topic: '图表描述',
    level: 'CET-6',
    structure: ['图表概述：数字化阅读比例上升', '数据对比 + 原因剖析', '趋势预测与评论'],
    paragraphs: [
      'As is vividly illustrated in the chart, the past decade has witnessed a dramatic shift in college students\' reading habits. The proportion of digital reading climbed steadily from 35% in 2015 to 78% in 2025, while paper-based reading experienced a corresponding decline.',
      'A number of factors contribute to this striking contrast. First and foremost, the widespread use of smartphones and e-readers has made digital materials remarkably accessible. Furthermore, online platforms offer instant updates and interactive functions, which cater to the fast-paced lifestyle of contemporary students. By contrast, printed books, though valuable for deep reading, are less convenient to carry and search.',
      'Taking all these factors into consideration, we may safely predict that digital reading will continue to dominate. Nevertheless, traditional reading deserves preservation, for it cultivates sustained attention that fragmented browsing can hardly nurture.'
    ],
    highlights: ['As is vividly illustrated in the chart', 'has witnessed', 'a dramatic shift', 'climbed steadily', 'A number of factors contribute to', 'First and foremost', 'the widespread use of', 'Furthermore', 'cater to', 'By contrast', 'Taking all these factors into consideration', 'we may safely predict', 'Nevertheless', 'deserves preservation'],
    sentences: [
      { en: 'As is vividly illustrated in the chart, the past decade has witnessed a dramatic shift in college students\' reading habits.', zh: '如图表所示，过去十年见证了大学生阅读习惯的剧变。（图表作文开头模板）' },
      { en: 'The proportion of digital reading climbed steadily from 35% in 2015 to 78% in 2025.', zh: '数字阅读比例从2015年的35%稳步攀升至2025年的78%。（数据描述句型）' },
      { en: 'Taking all these factors into consideration, we may safely predict that digital reading will continue to dominate.', zh: '综合考虑这些因素，我们可以有把握地预测数字阅读将继续占主导。（趋势预测收尾）' }
    ]
  },
  {
    id: 'argument',
    title: 'Does Success Come from Luck or Hard Work?',
    topic: '观点议论',
    level: 'CET-6',
    structure: ['引出争议：运气还是努力', '驳论 + 立论：努力是可控变量', '结论：机遇偏爱有准备的头脑'],
    paragraphs: [
      'When it comes to the secret of success, opinions vary from person to person. Some attribute achievements to good fortune, whereas others maintain that persistent effort is the decisive factor.',
      'Admittedly, luck does play a part on certain occasions; a timely opportunity may accelerate one\'s rise. However, it would be lopsided to overestimate its role, since luck is beyond our control while diligence is not. History abounds with examples of ordinary people who, through unremitting efforts, turned slim chances into remarkable triumphs. As the saying goes, fortune favors the prepared mind. Without adequate preparation, even the golden opportunity slips through one\'s fingers.',
      'To sum up, hard work constitutes the foundation of success, and luck merely serves as a catalyst. Only by equipping ourselves with knowledge and perseverance can we seize opportunities when they eventually arrive.'
    ],
    highlights: ['When it comes to', 'opinions vary from person to person', 'attribute achievements to', 'whereas', 'maintain that', 'Admittedly', 'play a part', 'However', 'beyond our control', 'abounds with', 'unremitting efforts', 'As the saying goes', 'fortune favors the prepared mind', 'slips through one\'s fingers', 'To sum up', 'serves as a catalyst', 'Only by'],
    sentences: [
      { en: 'When it comes to the secret of success, opinions vary from person to person.', zh: '谈及成功的秘诀，人们观点各异。（争议话题开头）' },
      { en: 'History abounds with examples of ordinary people who, through unremitting efforts, turned slim chances into remarkable triumphs.', zh: '历史上不乏普通人通过不懈努力将微小机会化为非凡成就的例子。（举例论证高分句）' },
      { en: 'Only by equipping ourselves with knowledge and perseverance can we seize opportunities when they eventually arrive.', zh: '唯有以知识与毅力武装自己，方能在机遇来临时将其把握。（倒装收尾句）' }
    ]
  },
  {
    id: 'letter',
    title: 'A Letter of Application for a Volunteer Program',
    topic: '应用书信',
    level: 'CET-4',
    structure: ['写信目的：申请支教志愿项目', '个人优势：经历 + 能力 + 热情', '期待回复与致谢'],
    paragraphs: [
      'Dear Sir or Madam,',
      'I am writing to apply for the volunteer teaching program organized by your association this summer vacation. As a sophomore majoring in English, I have long been eager to contribute to education in rural areas.',
      'I believe I am well qualified for this position. For one thing, I served as a part-time tutor for two years, which equipped me with practical teaching skills and patience. For another, I am outgoing and responsible, and I get along well with children. Most importantly, I have a strong passion for public service and I am willing to devote my vacation to helping those in need.',
      'I would appreciate it if you could take my application into consideration. Enclosed is my resume for your reference. I am looking forward to your early reply.',
      'Yours sincerely, Li Ming'
    ],
    highlights: ['I am writing to apply for', 'majoring in', 'have long been eager to', 'contribute to', 'well qualified for', 'For one thing', 'equipped me with', 'For another', 'get along well with', 'Most importantly', 'have a strong passion for', 'devote my vacation to', 'I would appreciate it if', 'take my application into consideration', 'for your reference', 'I am looking forward to'],
    sentences: [
      { en: 'I am writing to apply for the volunteer teaching program organized by your association.', zh: '我写信申请贵协会组织的支教志愿项目。（申请信开头模板）' },
      { en: 'I served as a part-time tutor for two years, which equipped me with practical teaching skills and patience.', zh: '我做过两年兼职家教，这让我具备了实用的教学技能与耐心。（经历+能力句型）' },
      { en: 'I would appreciate it if you could take my application into consideration.', zh: '如您能考虑我的申请，我将不胜感激。（书信礼貌收尾黄金句）' }
    ]
  },
  {
    id: 'tech',
    title: 'How Technology Reshapes the Way We Learn',
    topic: '科技与学习',
    level: 'CET-6',
    structure: ['背景：技术渗透教育各环节', '积极变革 + 潜在隐忧', '立场：技术为器，育人为本'],
    paragraphs: [
      'There is no denying that technology has profoundly reshaped the landscape of education. From massive open online courses to AI-powered tutors, learning is no longer confined to the four walls of a classroom.',
      'The benefits are manifest. Personalized learning platforms adapt to individual pace, enabling students to learn at their own speed, while instant feedback helps them identify weaknesses promptly. Nevertheless, potential problems should not be overlooked. Over-reliance on digital tools may weaken independent thinking, and the digital divide leaves students in underdeveloped regions at a disadvantage.',
      'In my view, technology is a means rather than an end. What truly matters is not the sophistication of devices but the cultivation of curiosity and critical thinking. Only when technology serves educational purposes can it genuinely empower learners instead of distracting them.'
    ],
    highlights: ['There is no denying that', 'has profoundly reshaped', 'no longer confined to', 'The benefits are manifest', 'adapt to', 'at their own speed', 'identify weaknesses', 'Nevertheless', 'should not be overlooked', 'Over-reliance on', 'the digital divide', 'at a disadvantage', 'In my view', 'a means rather than an end', 'What truly matters is', 'critical thinking', 'Only when'],
    sentences: [
      { en: 'There is no denying that technology has profoundly reshaped the landscape of education.', zh: '不可否认，技术已深刻重塑了教育格局。（科技类开头模板）' },
      { en: 'Over-reliance on digital tools may weaken independent thinking.', zh: '过度依赖数字工具可能削弱独立思考能力。（隐忧论述句）' },
      { en: 'What truly matters is not the sophistication of devices but the cultivation of curiosity and critical thinking.', zh: '真正重要的不是设备的精巧，而是好奇心与批判性思维的培养。（not...but... 高分主语从句）' }
    ]
  },
  {
    id: 'ky-suggest',
    title: 'A Letter of Suggestion to the University Library',
    topic: '建议信',
    level: '考研小作文',
    structure: ['自我介绍 + 写信目的：就图书馆服务提出建议', '三条具体建议：延长开放时间 / 增设插座 / 座位预约系统', '致谢并期待改进'],
    paragraphs: [
      'Dear Sir or Madam,',
      'I am a sophomore who frequently studies in our university library. I am writing to offer some suggestions on improving its service, in the hope that it can better serve every reader.',
      'My proposals are as follows. First, it would be highly appreciated if the library could extend its opening hours during examination weeks, since many students need a quiet place for revision. Second, I suggest that more socket outlets be installed in the reading rooms, because laptops and tablets have become indispensable tools for study. Finally, an online seat-reservation system could be introduced to avoid the disorder of occupying seats.',
      'Thank you for taking my suggestions into consideration. I am looking forward to seeing a more reader-friendly library.',
      'Yours sincerely, Li Ming'
    ],
    highlights: ['I am writing to', 'offer some suggestions on', 'in the hope that', 'My proposals are as follows', 'it would be highly appreciated if', 'extend its opening hours', 'I suggest that', 'indispensable tools', 'could be introduced', 'taking my suggestions into consideration', 'I am looking forward to', 'reader-friendly'],
    sentences: [
      { en: 'I am writing to offer some suggestions on improving its service, in the hope that it can better serve every reader.', zh: '我写信就改进服务提出建议，希望它能更好地服务每位读者。（建议信开头模板）' },
      { en: 'It would be highly appreciated if the library could extend its opening hours during examination weeks.', zh: '如图书馆能在考试周延长开放时间，将不胜感激。（委婉建议黄金句）' },
      { en: 'Thank you for taking my suggestions into consideration.', zh: '感谢您考虑我的建议。（建议信礼貌收尾）' }
    ]
  },
  {
    id: 'ky-notice',
    title: 'Notice: Volunteers Wanted for the Culture Festival',
    topic: '通知',
    level: '考研小作文',
    structure: ['标题 + 活动背景与招募目的', '职责、要求、报名方式与截止时间', '号召参与 + 落款'],
    paragraphs: [
      'Notice',
      'To enrich campus life and promote cultural exchange, the Students\' Union is recruiting volunteers for the International Culture Festival to be held on May 20th in the university auditorium.',
      'Volunteers are expected to undertake reception, guidance and interpretation for overseas guests. Applicants should be fluent in spoken English, responsible and available for the whole day. Previous experience in voluntary service is preferred but not required. Those who are interested please send a brief self-introduction to studentsunion@university.edu.cn before May 10th. A short training session will be arranged for all selected volunteers.',
      'Your participation will make a difference. We are looking forward to your active involvement.',
      'The Students\' Union'
    ],
    highlights: ['To enrich campus life', 'promote cultural exchange', 'is recruiting volunteers', 'to be held', 'are expected to', 'fluent in spoken English', 'Previous experience', 'is preferred but not required', 'Those who are interested', 'will be arranged', 'make a difference', 'active involvement'],
    sentences: [
      { en: 'To enrich campus life and promote cultural exchange, the Students\' Union is recruiting volunteers for the International Culture Festival.', zh: '为丰富校园生活、促进文化交流，学生会正为国际文化节招募志愿者。（通知开头模板）' },
      { en: 'Previous experience in voluntary service is preferred but not required.', zh: '有志愿服务经验者优先，但非必需。（招募要求高频句）' },
      { en: 'Those who are interested please send a brief self-introduction before May 10th.', zh: '有意者请在5月10日前发送简短自我介绍。（报名方式句型）' }
    ]
  },
  {
    id: 'ky-pictures',
    title: 'Two Pictures, Two Attitudes toward Failure',
    topic: '双图寓意',
    level: '考研大作文',
    structure: ['双图对比描述：面对失败，一人放弃一人重来', '揭示寓意：态度决定高度 + 爱迪生例证', '结论：把失败当导师而非法官'],
    paragraphs: [
      'As is strikingly contrasted in the two pictures, two young men react to the same setback in opposite ways. In the left drawing, one drops his head in despair after failing an experiment, sighing that all efforts are in vain. In the right drawing, the other rolls up his sleeves and restarts the experiment, convinced that failure is merely a stepping stone to success.',
      'The implication conveyed by the drawings is evident: attitude toward failure determines the height one can reach. On the one hand, setbacks are inevitable in every pursuit; those who surrender at the first obstacle forfeit all previous efforts. On the other hand, perseverance transforms failure into feedback. Thomas Edison, for instance, treated thousands of unsuccessful trials as valuable eliminations of wrong answers before inventing the practical light bulb.',
      'Accordingly, we should cultivate a constructive mindset toward adversity. Only when we regard failure as a tutor rather than a judge can we accumulate the experience that eventually leads to achievement.'
    ],
    highlights: ['As is strikingly contrasted', 'in opposite ways', 'in despair', 'in vain', 'a stepping stone to', 'The implication conveyed by', 'is evident', 'attitude toward', 'On the one hand', 'forfeit', 'On the other hand', 'transforms failure into feedback', 'for instance', 'Accordingly', 'cultivate a constructive mindset', 'regard failure as', 'rather than', 'Only when'],
    sentences: [
      { en: 'As is strikingly contrasted in the two pictures, two young men react to the same setback in opposite ways.', zh: '两幅图形成鲜明对比：两位年轻人对同一挫折作出相反反应。（双图作文开头模板）' },
      { en: 'The implication conveyed by the drawings is evident: attitude toward failure determines the height one can reach.', zh: '图画传递的寓意显而易见：对待失败的态度决定人生高度。（寓意揭示黄金句）' },
      { en: 'Only when we regard failure as a tutor rather than a judge can we accumulate the experience that eventually leads to achievement.', zh: '唯有把失败视为导师而非法官，才能积累通向成就的经验。（倒装收尾句）' }
    ]
  },
  {
    id: 'ky-bar',
    title: "Changes in Graduates' Career Choices",
    topic: '柱状图表',
    level: '考研大作文',
    structure: ['柱状图数据描述：就业下降、考研与创业上升', '原因剖析：就业竞争 / 扩招 / 创业政策', '趋势预测 + 理性择业建议'],
    paragraphs: [
      'The bar chart above clearly illustrates the changes in graduates\' career choices at a certain university between 2018 and 2023. The percentage of students seeking employment dropped from 68% to 51%, while those pursuing postgraduate study rose markedly from 25% to 38%. Meanwhile, self-employment climbed modestly from 7% to 11%.',
      'Several factors can account for these shifts. First and foremost, the increasingly fierce job market compels many graduates to enhance their competitiveness through further education. In addition, the expansion of postgraduate enrollment has made advanced degrees more accessible. Lastly, favorable policies for start-ups, together with the boom of the platform economy, have lowered the threshold for young entrepreneurs.',
      'Taking all these factors into consideration, we may safely predict that the pursuit of higher degrees will remain popular in the years ahead. Nevertheless, graduates are advised to make rational choices based on their own strengths rather than follow the trend blindly.'
    ],
    highlights: ['The bar chart above clearly illustrates', 'dropped from', 'rose markedly', 'climbed modestly', 'Several factors can account for', 'First and foremost', 'increasingly fierce', 'compels', 'enhance their competitiveness', 'In addition', 'the expansion of', 'more accessible', 'Lastly', 'favorable policies', 'lowered the threshold', 'Taking all these factors into consideration', 'we may safely predict', 'Nevertheless', 'are advised to', 'rather than follow the trend blindly'],
    sentences: [
      { en: 'The bar chart above clearly illustrates the changes in graduates\' career choices between 2018 and 2023.', zh: '上方柱状图清晰展示了2018至2023年毕业生去向的变化。（柱状图开头模板）' },
      { en: 'The percentage of students seeking employment dropped from 68% to 51%, while those pursuing postgraduate study rose markedly from 25% to 38%.', zh: '就业比例从68%降至51%，而考研比例从25%显著升至38%。（while 对比数据句）' },
      { en: 'Graduates are advised to make rational choices based on their own strengths rather than follow the trend blindly.', zh: '建议毕业生立足自身优势理性选择，而非盲目跟风。（理性建议收尾）' }
    ]
  }
];

const UNIVERSAL_CONNECTORS = [
  'however', 'therefore', 'moreover', 'furthermore', 'nevertheless', 'in addition',
  'on the one hand', 'on the other hand', 'in conclusion', 'to sum up', 'first and foremost',
  'for one thing', 'for another', 'as a result', 'in contrast', 'by contrast', 'admittedly',
  'in my view', 'from my perspective', 'what truly matters', 'only by', 'only when', 'provided that'
];

const LEVEL_TARGET = { 'CET-4': [120, 180], 'CET-6': [150, 200], 'CET-4 真题': [120, 180], '考研小作文': [80, 120], '考研大作文': [160, 200] };

const UNIT_SIZE = 20;

/* ---------------- 工具函数 ---------------- */

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function btn(cls, text, onClick, title) {
  const b = el('button', cls, text);
  b.type = 'button';
  if (title) b.title = title;
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

function speak(text, lang = 'en-US') {
  try {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = 0.95;
    const voice = window.speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-').toLowerCase().startsWith(lang.toLowerCase()));
    if (voice) u.voice = voice;
    window.speechSynthesis.speak(u);
  } catch { /* 忽略语音异常 */ }
}

function escapeReg(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countWords(text) {
  return (String(text).match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || []).length;
}

function firstMeaning(entry) {
  const t = entry.trans[0];
  return t ? `${t.pos ? t.pos + '. ' : ''}${t.meaning}` : '（暂无释义）';
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i >0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 稳定种子洗牌：同一种子顺序可复现，刷新不丢 */
function seededShuffle(arr, seed) {
  const a = arr.slice();
  let s = (seed >>>0) || 1;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>>0; return s / 4294967296; };
  for (let i = a.length - 1; i >0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function download(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

const STATUS_LABEL = { new: '未学', learning: '学习中', review: '复习中', mastered: '已掌握' };

/* ---------------- 主入口 ---------------- */

export function mountVocabModule(rootEl, hooks = {}) {
  if (!rootEl) throw new Error('mountVocabModule 需要 rootEl');
  rootEl.classList.add('vocab-root');
  rootEl.textContent = '';

  const view = {
    tab: 'cards',
    bookId: 'cet4',
    entries: [],
    mode: 'card',
    // card session
    queue: [], qIndex: 0, revealed: false, current: null, lastLang: 'en-US',
    // quiz
    quizDir: 'en2zh', quiz: null, quizRight: 0, quizWrong: 0, quizLocked: false,
    // spell
    spell: null, spellHinted: false,
    // browse
    search: '', statusFilter: 'all', page: 0, pageSize: 50, filtered: [],
    // writing
    essayId: ESSAYS[0].id, cloze: false, allRevealed: false,
    essayFilter: 'all', essayYear: '', essaySearch: '',
    // 顺序 / 乱序 / Unit（持久化于 vocabModule.v1.ui）
    order: store.getUi().order === 'shuffle' ? 'shuffle' : 'seq',
    seed: store.getUi().seed || 1,
    unitMode: !!store.getUi().unitMode,
    unitIndex: 0,
    autoRead: localStorage.getItem('vocabModule.autoRead') === '1',
    destroyed: false,
  };

  const uninstalls = [];
  let toastTimer = null;

  function toast(msg, kind = 'ok') {
    let t = rootEl.querySelector('.vc-toast');
    if (!t) {
      t = el('div', 'vc-toast');
      rootEl.appendChild(t);
    }
    t.textContent = msg;
    t.className = `vc-toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'vc-toast'; }, 2400);
  }

  function saveReviewCardFallback(card) {
    try {
      const arr = JSON.parse(localStorage.getItem('vocabModule.reviewCards') || '[]');
      arr.unshift({ ...card, at: Date.now() });
      localStorage.setItem('vocabModule.reviewCards', JSON.stringify(arr.slice(0, 500)));
    } catch { /* 忽略 */ }
  }

  function emitReviewCard(card) {
    if (hooks.onSaveReviewCard) {
      hooks.onSaveReviewCard(card);
      toast('已同步到统一复习卡');
    } else {
      saveReviewCardFallback(card);
      toast('复习卡已保存到本地（未接入工作台）');
    }
  }

  function askTutor(payload) {
    if (hooks.onAskTutor) {
      hooks.onAskTutor(payload);
      toast('已发送到辅助学习模块');
    } else {
      toast('未接入辅助学习模块（独立预览模式）', 'warn');
    }
  }

  /* ---------- 顶部单行底边线导航（对齐刷题书架，去圆角套娃框） ---------- */

  const tabBar = el('div', 'vc-tabs');
  const tabDefs = [
    ['hub', '英语书架'],
    ['cards', '沉浸背词'],
    ['writing', '作文背诵'],
    ['deep', '精听与长难句'],
    ['lookup', '划词查词'],
  ];
  const tabButtons = new Map();
  for (const [id, label] of tabDefs) {
    const b = btn('vc-tab', label, () => switchTab(id));
    tabButtons.set(id, b);
    tabBar.appendChild(b);
  }
  const TAB_ORDER = tabDefs.map(([id]) => id);
  const tabInk = createTabInk(tabBar, 'vc-tab-ink', () => [...tabButtons.values()].find(b => b.classList.contains('active')));
  const tabSpacer = el('span', 'vc-tab-sp');
  tabBar.appendChild(tabSpacer);
  if (hooks.onOpenPackHub) {
    tabBar.appendChild(btn('vc-tab-act', '资源包中心', () => hooks.onOpenPackHub?.()));
  }
  rootEl.appendChild(tabBar);

  const panels = {
    hub: el('div', 'vc-panel vc-hub'),
    cards: el('div', 'vc-panel vc-study-panel'),
    writing: el('div', 'vc-panel'),
    lookup: el('div', 'vc-panel'),
    deep: el('div', 'vc-panel'),
  };
  for (const p of Object.values(panels)) rootEl.appendChild(p);
  let deepHandle = null;
  let bookLoadedId = null;

  function scrollVocabTop() {
    const scroller = rootEl.closest('.module-scroll');
    if (scroller) scroller.scrollTop = 0;
  }

  function switchTab(id, { animate = true } = {}) {
    const prevId = view.tab;
    view.tab = id;
    for (const [tid, b] of tabButtons) b.classList.toggle('active', tid === id);
    syncTabInk(tabInk, tabButtons.get(id));
    for (const [tid, p] of Object.entries(panels)) p.style.display = tid === id ? '' : 'none';
    if (animate && prevId !== id) {
      // 横向页签：下方界面跟随页签顺序一起左右滑动
      const dir = TAB_ORDER.indexOf(id) > TAB_ORDER.indexOf(prevId) ? 1 : -1;
      slideTabPanels(rootEl, panels[prevId], panels[id], dir);
    }
    if (id === 'hub') { void renderHub(); }
    if (id === 'cards') {
      if (bookLoadedId !== view.bookId || !view.entries.length) void reloadBook();
      else refreshDashboard();
    }
    if (id === 'lookup') renderLookupTab();
    if (id === 'writing') ensureArchiveEssays();
    if (id === 'deep') {
      if (!deepHandle) deepHandle = mountDeepLearning(panels.deep, hooks);
      else deepHandle.switchTab('sentence');
    }
    scrollVocabTop();
  }

  /* ================= Sub-View 0 英语书架大厅（词书 / 作文 / 精听语料彻底隔离） ================= */

  const OFFICIAL_VOCAB_META = [
    { id: 'cet4', glyph: 'C4', tag: '四级核心', name: 'CET-4 四级核心词书', count: 4544, desc: '高频考纲词汇 · 音标短语 · SM-2 记忆调度' },
    { id: 'cet6', glyph: 'C6', tag: '六级核心', name: 'CET-6 六级核心词书', count: 3991, desc: '进阶学术与阅读词汇 · 分 Unit 通关' },
    { id: 'kaoyan', glyph: 'KY', tag: '考研词汇', name: '考研英语核心词书', count: 5047, desc: '考研一/二高频真题词 · 四选一与拼写巩固' },
  ];

  async function openBook(bookId, mode = 'card') {
    view.bookId = bookId;
    view.mode = mode;
    view.queue = [];
    await rebuildBookOptions();
    switchTab('cards');
    await reloadBook();
  }

  let hubToken = 0;
  async function syncHubOffline() {
    const token = ++hubToken;
    let keys = [];
    if (typeof hooks.getOfflineKeys === 'function') {
      try { keys = await hooks.getOfflineKeys(); } catch { /* 离线状态不可用时降级 */ }
    }
    if (token !== hubToken) return;
    const set = new Set(keys);
    panels.hub.querySelectorAll('[data-vc-offline]').forEach((node) => {
      const k = node.dataset.vcOffline;
      const offline = k === 'local' || set.has(k);
      node.textContent = offline ? '已离线' : '在线按需';
      node.classList.toggle('on', offline);
    });
  }

  async function renderHub() {
    panels.hub.textContent = '';
    const prog = store.todayProgress();
    const streak = store.getState().streak.count;
    const pct = Math.min(100, Math.round((prog.learned / Math.max(1, prog.goal)) * 100));

    /* 顶部轻量今日进度条 + 28 天热力点阵 */
    const hero = el('div', 'vc-hub-hero');
    const heroLeft = el('div', 'vc-hub-hero-left');
    heroLeft.appendChild(el('span', 'vc-hub-kicker', `今日进度 · 连续打卡 ${streak} 天`));
    const heroNums = el('div', 'vc-hub-hero-nums');
    heroNums.appendChild(el('strong', null, `${prog.learned}`));
    heroNums.appendChild(el('span', 'vc-muted', ` / ${prog.goal} 词`));
    const hubGoal = el('input', 'vc-goal vc-goal-inline');
    hubGoal.type = 'number';
    hubGoal.min = '1';
    hubGoal.max = '200';
    hubGoal.value = String(prog.goal);
    hubGoal.title = '每日目标词数';
    hubGoal.addEventListener('change', () => {
      const v = store.setDailyGoal(hubGoal.value);
      goalInput.value = String(v);
      void renderHub();
    });
    const goalLbl = el('label', 'vc-goalwrap', '日目标 ');
    goalLbl.appendChild(hubGoal);
    heroNums.appendChild(goalLbl);
    heroLeft.appendChild(heroNums);
    const bar = el('div', 'vc-progress vc-hub-prog');
    const fill = el('div', 'vc-progress-fill');
    fill.style.width = `${pct}%`;
    bar.appendChild(fill);
    heroLeft.appendChild(bar);
    hero.appendChild(heroLeft);

    const heatWrap = el('div', 'vc-hub-heat');
    const series = store.heatSeries(28);
    heatWrap.appendChild(el('span', 'vc-heatlabel', `近 28 天 · ${series.reduce((s, d) => s + d.count, 0)} 词`));
    const cells = el('div', 'vc-heatcells');
    for (const d of series) {
      const lvl = d.count === 0 ? 0 : d.count < 5 ? 1 : d.count < 10 ? 2 : d.count < 20 ? 3 : 4;
      const c = el('span', `vc-heatcell l${lvl}`);
      c.title = `${d.date} · 首学 ${d.count} 词`;
      cells.appendChild(c);
    }
    heatWrap.appendChild(cells);
    hero.appendChild(heatWrap);
    panels.hub.appendChild(hero);

    /* 分区 1：核心词书书架 */
    const secBooks = el('section', 'vc-hub-sec');
    secBooks.appendChild(el('h3', 'vc-hub-title', '核心词书 · 按需懒加载'));
    const grid = el('div', 'vc-shelf');

    const makeBookCard = ({ id, glyph, tone, tag, name, count, desc, offlineKey }) => {
      const card = el('article', 'vc-shelf-card');
      card.dataset.bookId = id;
      card.addEventListener('click', (e) => {
        if (!e.target.closest('button')) void openBook(id, 'card');
      });
      const top = el('div', 'vc-shelf-top');
      const badgeEl = el('span', `vc-shelf-tag ${tone || ''}`);
      badgeEl.appendChild(el('span', 'vc-shelf-glyph', glyph));
      badgeEl.appendChild(document.createTextNode(tag));
      const status = el('span', 'vc-shelf-status', offlineKey === 'local' ? '已离线' : '在线按需');
      status.dataset.vcOffline = offlineKey;
      if (offlineKey === 'local') status.classList.add('on');
      top.append(badgeEl, status);
      card.append(
        top,
        el('h4', 'vc-shelf-name', name),
        el('p', 'vc-shelf-meta', `${count.toLocaleString()} 词 · ${desc}`),
      );
      const foot = el('div', 'vc-shelf-foot');
      foot.append(
        btn('vc-shelf-go', '开始背词 →', () => void openBook(id, 'card')),
        btn('vc-shelf-sub', '词表', () => void openBook(id, 'browse')),
      );
      card.appendChild(foot);
      return card;
    };

    for (const b of OFFICIAL_VOCAB_META) {
      grid.appendChild(makeBookCard({ ...b, tone: 'vocab', offlineKey: `vocab:${b.id}` }));
    }
    const nb = store.getState().notebook;
    grid.appendChild(makeBookCard({
      id: 'notebook', glyph: 'NB', tone: 'note', tag: '个人生词本',
      name: '我的生词本', count: nb.length,
      desc: nb.length ? `最近收录：${nb.slice(0, 3).map((x) => x.word).join(', ')}` : '阅读划词与错词自动沉淀于此',
      offlineKey: 'local',
    }));
    for (const name of store.listCustomBooks()) {
      const list = store.getState().customBooks[name] || [];
      grid.appendChild(makeBookCard({
        id: `custom:${name}`, glyph: 'CS', tone: 'custom', tag: '自定义词书',
        name, count: list.length, desc: '本地导入词表 · 离线可用', offlineKey: 'local',
      }));
    }
    const remote = await store.listRemoteBooks().catch(() => []);
    for (const p of remote) {
      grid.appendChild(makeBookCard({
        id: p.id, glyph: 'RM', tone: 'remote', tag: '远端词书',
        name: p.name, count: p.count || 0, desc: '外挂远端源 · 在线按需挂载',
        offlineKey: p.offline ? 'local' : p.id,
      }));
    }
    const addCard = el('button', 'vc-shelf-add');
    addCard.type = 'button';
    addCard.append(el('b', null, '＋ 管理词书 / 离线缓存'), el('span', null, '在资源包中心离线词书或接入远端词书源'));
    addCard.addEventListener('click', () => hooks.onOpenPackHub?.());
    grid.appendChild(addCard);
    secBooks.appendChild(grid);
    panels.hub.appendChild(secBooks);

    /* 分区 2：独立语料与专项工作台（作文 / 精听 / 划词解耦展示） */
    const secPacks = el('section', 'vc-hub-sec');
    secPacks.appendChild(el('h3', 'vc-hub-title', '语料包与专项训练 · 独立子界面'));
    const packGrid = el('div', 'vc-shelf');

    const makeModuleCard = ({ glyph, tone, tag, name, meta, cta, offlineKey, onOpen }) => {
      const card = el('article', 'vc-shelf-card');
      card.addEventListener('click', (e) => { if (!e.target.closest('button')) onOpen(); });
      const top = el('div', 'vc-shelf-top');
      const badgeEl = el('span', `vc-shelf-tag ${tone}`);
      badgeEl.appendChild(el('span', 'vc-shelf-glyph', glyph));
      badgeEl.appendChild(document.createTextNode(tag));
      const status = el('span', 'vc-shelf-status', offlineKey === 'local' ? '已离线' : '在线按需');
      status.dataset.vcOffline = offlineKey;
      if (offlineKey === 'local') status.classList.add('on');
      top.append(badgeEl, status);
      const foot = el('div', 'vc-shelf-foot');
      foot.append(btn('vc-shelf-go', cta, onOpen));
      card.append(top, el('h4', 'vc-shelf-name', name), el('p', 'vc-shelf-meta', meta), foot);
      return card;
    };

    const customEssayCnt = loadCustomEssays().length;
    packGrid.appendChild(makeModuleCard({
      glyph: 'WR', tone: 'writing', tag: '作文语料包',
      name: '英语作文与范文工坊',
      meta: `内置 10 篇 + 按需 76 篇四级真题${customEssayCnt ? ` + 我的 ${customEssayCnt} 篇` : ''} · 支持自定义导入、挖空背诵与仿写`,
      cta: '进入作文工坊 →', offlineKey: 'vocab:cet4-essays',
      onOpen: () => switchTab('writing'),
    }));
    packGrid.appendChild(makeModuleCard({
      glyph: 'DL', tone: 'deep', tag: '精听语料包',
      name: '精听与学术长难句精读', meta: '8 句主干拆解 + 6 篇影子跟读短文 · 独立语料按需加载',
      cta: '进入精听精读 →', offlineKey: 'vocab:deep-corpus',
      onOpen: () => switchTab('deep'),
    }));
    packGrid.appendChild(makeModuleCard({
      glyph: 'LK', tone: 'lookup', tag: '离线工具',
      name: '自由划词查词与收词台', meta: '选中任意英文即查释义 · 首次划词按需载入词典',
      cta: '打开划词台 →', offlineKey: 'local',
      onOpen: () => switchTab('lookup'),
    }));

    secPacks.appendChild(packGrid);
    panels.hub.appendChild(secPacks);
    void syncHubOffline();
  }

  /* ================= Tab 1 沉浸背词页（单行 44px 底边线顶栏 + 静谧画布） ================= */

  const dash = el('div', 'vc-studynav');
  const modeBar = el('div', 'vc-modebar');
  const cardArea = el('div', 'vc-cardarea');
  panels.cards.appendChild(dash);
  panels.cards.appendChild(cardArea);

  const backHubBtn = btn('vc-back', '← 返回书架', () => switchTab('hub'));
  const studyBookTitle = el('span', 'vc-study-book', 'CET-4 四级');
  const bookSelect = el('select', 'vc-select vc-sr-only');
  bookSelect.setAttribute('aria-label', '当前词书');
  bookSelect.addEventListener('change', async () => {
    view.bookId = bookSelect.value;
    await reloadBook();
  });

  const goalInput = el('input', 'vc-goal');
  goalInput.type = 'number';
  goalInput.min = '1';
  goalInput.max = '200';
  goalInput.value = String(store.getState().dailyGoal);
  goalInput.title = '每日学习目标（词）';
  goalInput.addEventListener('change', () => {
    goalInput.value = String(store.setDailyGoal(goalInput.value));
    refreshDashboard();
  });

  async function rebuildBookOptions() {
    const cur = view.bookId;
    bookSelect.textContent = '';
    const opts = [
      ['cet4', 'CET-4 四级 (4,544 词)'],
      ['cet6', 'CET-6 六级 (3,991 词)'],
      ['kaoyan', '考研英语 (5,047 词)'],
      ['notebook', `生词本 (${store.getState().notebook.length} 词)`],
    ];
    for (const name of store.listCustomBooks()) {
      opts.push([`custom:${name}`, `自定义 · ${name} (${store.getState().customBooks[name].length} 词)`]);
    }
    const remote = await store.listRemoteBooks().catch(() => []);
    for (const p of remote) {
      opts.push([p.id, `远端 · ${p.name}${p.count ? ` (${p.count} 词)` : ''}`]);
    }
    for (const [val, label] of opts) {
      const o = el('option', null, label);
      o.value = val;
      bookSelect.appendChild(o);
    }
    bookSelect.value = opts.some(([v]) => v === cur) ? cur : 'cet4';
    view.bookId = bookSelect.value;
    const hit = opts.find(([v]) => v === view.bookId);
    studyBookTitle.textContent = hit ? hit[1] : view.bookId;
  }

  const progressBar = el('div', 'vc-progress');
  const progressFill = el('div', 'vc-progress-fill');
  progressBar.appendChild(progressFill);
  const progressLabel = el('span', 'vc-progress-label');
  const statChips = el('div', 'vc-chips');

  dash.appendChild(backHubBtn);
  dash.appendChild(studyBookTitle);
  dash.appendChild(bookSelect);
  dash.appendChild(modeBar);
  dash.appendChild(el('span', 'vc-tab-sp'));
  dash.appendChild(progressLabel);

  function refreshDashboard() {
    const stats = store.getStats(view.entries);
    const prog = store.todayProgress();
    const pct = Math.min(100, Math.round((prog.learned / Math.max(1, prog.goal)) * 100));
    progressFill.style.width = `${pct}%`;
    progressLabel.textContent = `今日 ${prog.learned}/${prog.goal} · 待复习 ${stats.due}`;
    goalInput.value = String(prog.goal);
  }

  async function reloadBook() {
    cardArea.textContent = '';
    cardArea.appendChild(el('div', 'vc-loading', '词库加载中…'));
    try {
      view.entries = await store.loadBook(view.bookId);
      bookLoadedId = view.bookId;
    } catch (err) {
      cardArea.textContent = '';
      cardArea.appendChild(el('div', 'vc-error', `词库加载失败：${err.message}`));
      return;
    }
    view.queue = [];
    view.current = null;
    view.qIndex = 0;
    view.quiz = null;
    view.spell = null;
    view.page = 0;
    view.unitIndex = store.getUi().unitByBook[view.bookId] || 0;
    await rebuildBookOptions();
    refreshDashboard();
    renderMode();
  }

  const modeDefs = [
    ['card', '词卡 (SM-2)'],
    ['quiz', '四选一速测'],
    ['spell', '拼写巩固'],
    ['browse', '词表浏览'],
  ];
  const modeButtons = new Map();
  for (const [id, label] of modeDefs) {
    const b = btn('vc-mode', label, () => {
      view.mode = id;
      renderMode();
    });
    modeButtons.set(id, b);
    modeBar.appendChild(b);
  }

  function renderMode() {
    for (const [id, b] of modeButtons) b.classList.toggle('active', id === view.mode);
    cardArea.textContent = '';
    if (view.entries.length === 0) {
      const empty = el('div', 'vc-empty');
      empty.appendChild(el('p', null, view.bookId === 'notebook'
        ? '生词本还是空的。去「划词查词」Tab 或在范文中划选单词，一键加入生词本吧！'
        : '该词书暂无词条。'));
      cardArea.appendChild(empty);
      return;
    }
    if (view.mode === 'card') renderCardMode();
    else if (view.mode === 'quiz') renderQuizMode();
    else if (view.mode === 'spell') renderSpellMode();
    else renderBrowseMode();
  }

  /* ----- 词卡模式 ----- */

  function orderedEntries() {
    return view.order === 'shuffle' ? seededShuffle(view.entries, view.seed) : view.entries;
  }

  function unitStats() {
    const ordered = orderedEntries();
    const total = Math.max(1, Math.ceil(ordered.length / UNIT_SIZE));
    let cleared = 0;
    for (let u = 0; u < total; u++) {
      const slice = ordered.slice(u * UNIT_SIZE, (u + 1) * UNIT_SIZE);
      if (slice.length && slice.every((e) => store.getSrs(e.word))) cleared += 1;
    }
    const idx = Math.min(Math.max(0, view.unitIndex), total - 1);
    const slice = ordered.slice(idx * UNIT_SIZE, (idx + 1) * UNIT_SIZE);
    const learned = slice.filter((e) => store.getSrs(e.word)).length;
    return { total, cleared, slice, learned, idx };
  }

  function persistUnitIndex() {
    const ui = store.getUi();
    store.setUi({ unitByBook: { ...ui.unitByBook, [view.bookId]: view.unitIndex } });
  }

  function buildQueue() {
    let pool = orderedEntries();
    if (view.unitMode) {
      const st = unitStats();
      view.unitIndex = st.idx;
      pool = st.slice;
    }
    const due = store.getDueWords(pool)
      .sort((a, b) => (store.getSrs(a.word)?.nextReviewAt || 0) - (store.getSrs(b.word)?.nextReviewAt || 0));
    const fresh = pool.filter((e) => !store.getSrs(e.word));
    view.queue = due.concat(fresh);
    view.qIndex = 0;
  }

  function renderOrderTools() {
    const bar = el('div', 'vc-ordertools');
    const seqBtn = btn('vc-mode small', '顺序', () => {
      if (view.order === 'seq') return;
      view.order = 'seq';
      store.setUi({ order: 'seq' });
      view.queue = [];
      renderMode();
    });
    seqBtn.classList.toggle('active', view.order === 'seq');
    const shufBtn = btn('vc-mode small', '乱序', () => {
      if (view.order === 'shuffle') return;
      view.order = 'shuffle';
      store.setUi({ order: 'shuffle' });
      view.queue = [];
      renderMode();
    });
    shufBtn.classList.toggle('active', view.order === 'shuffle');
    bar.appendChild(seqBtn);
    bar.appendChild(shufBtn);
    if (view.order === 'shuffle') {
      bar.appendChild(btn('vc-btn tiny', '重新洗牌', () => {
        view.seed = (Math.floor(Math.random() * 0xffffffff) >>>0) || 1;
        store.setUi({ seed: view.seed });
        view.queue = [];
        renderMode();
        toast('已按新种子重新洗牌');
      }));
    }
    const unitBtn = btn('vc-mode small', '分 Unit 通关', () => {
      view.unitMode = !view.unitMode;
      store.setUi({ unitMode: view.unitMode });
      view.unitIndex = store.getUi().unitByBook[view.bookId] || 0;
      view.queue = [];
      renderMode();
    });
    unitBtn.classList.toggle('active', view.unitMode);
    bar.appendChild(unitBtn);
    if (view.unitMode && view.entries.length) {
      const st = unitStats();
      bar.appendChild(btn('vc-btn tiny', '‹ 上一关', () => {
        if (view.unitIndex >0) { view.unitIndex -= 1; persistUnitIndex(); view.queue = []; renderMode(); }
      }));
      bar.appendChild(el('span', 'vc-unitlabel', `Unit ${st.idx + 1} / ${st.total}`));
      bar.appendChild(btn('vc-btn tiny', '下一关 ›', () => {
        if (view.unitIndex < st.total - 1) { view.unitIndex += 1; persistUnitIndex(); view.queue = []; renderMode(); }
      }));
      bar.appendChild(el('span', 'vc-chip', `本关 ${st.learned} / ${st.slice.length}`));
      bar.appendChild(el('span', 'vc-chip mastered', `已通关 ${st.cleared} 关`));
    }
    cardArea.appendChild(bar);
  }

  function renderUnitDone() {
    const st = unitStats();
    const done = el('div', 'vc-empty vc-unitdone');
    done.appendChild(el('p', 'vc-unitdone-title', `Unit ${st.idx + 1} 已完成`));
    done.appendChild(el('p', null, `本关 ${st.slice.length} 词已全部过卡 · 全书已通关 ${st.cleared} / ${st.total} 关`));
    const row = el('div', 'vc-graderow');
    if (st.idx < st.total - 1) {
      row.appendChild(btn('vc-btn primary', '下一关 →', () => {
        view.unitIndex = st.idx + 1;
        persistUnitIndex();
        view.queue = [];
        renderMode();
      }));
    }
    row.appendChild(btn('vc-btn', '↺ 重学本关', () => {
      view.queue = st.slice.slice();
      view.qIndex = 0;
      renderMode();
    }));
    row.appendChild(btn('vc-btn', '检查词表', () => { view.mode = 'browse'; renderMode(); }));
    done.appendChild(row);
    cardArea.appendChild(done);
  }

  function appendHighlighted(node, text, word) {
    const re = new RegExp(`(${escapeReg(word)})`, 'gi');
    String(text).split(re).forEach((part, i) => {
      if (!part) return;
      if (i % 2 === 1) node.appendChild(el('mark', 'vc-ctxhl', part));
      else node.appendChild(document.createTextNode(part));
    });
  }

  function contextCard(entry, compact) {
    if (!entry.contextSentence) return null;
    const box = el('div', compact ? 'vc-ctxcard compact' : 'vc-ctxcard');
    box.appendChild(el('div', 'vc-ctxlabel', `◈ 初遇原句${entry.contextSource ? ' · ' + entry.contextSource : ''}`));
    const p = el('div', 'vc-ctxtext');
    appendHighlighted(p, entry.contextSentence, entry.word);
    box.appendChild(p);
    if (entry.sourceUid) {
      box.appendChild(btn('vc-btn tiny vc-jumpquiz', '→ 跳回原阅读题', () => {
        if (hooks.onJumpToQuiz) void hooks.onJumpToQuiz(entry.sourceUid);
        else toast('当前预览未接入刷题跳转', 'warn');
      }));
    }
    return box;
  }

  function renderCardMode() {
    renderOrderTools();
    if (view.queue.length === 0 || view.qIndex >= view.queue.length) buildQueue();
    if (view.queue.length === 0) {
      if (view.unitMode && view.entries.length) { renderUnitDone(); return; }
      const done = el('div', 'vc-empty');
      done.appendChild(el('p', null, '当前词书暂无待学或待复习词条，已全部安排完毕。'));
      done.appendChild(btn('vc-btn', '检查词表', () => { view.mode = 'browse'; renderMode(); }));
      cardArea.appendChild(done);
      return;
    }
    view.current = view.queue[view.qIndex];
    view.revealed = false;
    const entry = view.current;
    const srs = store.getSrs(entry.word);

    const card = el('div', 'vc-flashcard');
    const meta = el('div', 'vc-cardmeta');
    if (view.unitMode) meta.appendChild(el('span', 'vc-badge level', `Unit ${view.unitIndex + 1}`));
    meta.appendChild(el('span', 'vc-cardpos', `第 ${view.qIndex + 1} / ${view.queue.length} 张`));
    if (srs) {
      meta.appendChild(el('span', `vc-badge ${srs.status}`, STATUS_LABEL[srs.status] || srs.status));
      if (srs.wrongCount >0) meta.appendChild(el('span', 'vc-badge weak', `错 ${srs.wrongCount} 次`));
      meta.appendChild(el('span', 'vc-cardpos', `间隔 ${srs.interval} 天 · EF ${srs.ease}`));
    } else {
      meta.appendChild(el('span', 'vc-badge new', '新词'));
    }
    card.appendChild(meta);

    card.appendChild(el('div', 'vc-word', entry.word));

    const soundRow = el('div', 'vc-soundrow');
    soundRow.appendChild(btn('vc-btn small', '♪ 英音', () => { view.lastLang = 'en-GB'; speak(entry.word, 'en-GB'); }));
    soundRow.appendChild(btn('vc-btn small', '♪ 美音', () => { view.lastLang = 'en-US'; speak(entry.word, 'en-US'); }));
    const autoWrap = el('label', 'vc-check', ' 自动朗读');
    const autoChk = el('input');
    autoChk.type = 'checkbox';
    autoChk.checked = view.autoRead;
    autoChk.addEventListener('change', () => {
      view.autoRead = autoChk.checked;
      localStorage.setItem('vocabModule.autoRead', autoChk.checked ? '1' : '0');
    });
    autoWrap.prepend(autoChk);
    soundRow.appendChild(autoWrap);
    soundRow.appendChild(el('span', 'vc-kbd-hint', 'Space 翻卡 · 1/2/3 评定 · R 重听'));
    card.appendChild(soundRow);

    const answer = el('div', 'vc-answer');
    answer.style.display = 'none';
    for (const t of entry.trans.slice(0, 5)) {
      const line = el('div', 'vc-trans');
      if (t.pos) line.appendChild(el('span', 'vc-pos', t.pos + '.'));
      line.appendChild(el('span', null, t.meaning));
      answer.appendChild(line);
    }
    if (entry.trans.length === 0) answer.appendChild(el('div', 'vc-trans', '（暂无释义）'));
    if (entry.phrases.length) {
      answer.appendChild(el('div', 'vc-subtitle', '高频短语'));
      for (const p of entry.phrases.slice(0, 4)) {
        const line = el('div', 'vc-phrase');
        line.appendChild(el('span', 'vc-phrase-en', p.en));
        line.appendChild(el('span', 'vc-phrase-zh', p.zh));
        answer.appendChild(line);
      }
    }
    if (entry.note) answer.appendChild(el('div', 'vc-note', entry.note));
    const ctx = contextCard(entry);
    if (ctx) answer.appendChild(ctx);

    const extraRow = el('div', 'vc-extra');
    extraRow.appendChild(btn('vc-btn tiny', store.isInNotebook(entry.word) ? '✓ 已在生词本' : '+ 生词本', (e) => {
      const saved = store.addExternalWord({ ...entry, source: 'card' });
      if (saved) { e.target.textContent = '✓ 已在生词本'; toast(`已加入生词本：${entry.word}`); rebuildBookOptions(); }
    }));
    extraRow.appendChild(btn('vc-btn tiny', '存复习卡', () => {
      emitReviewCard({
        front: entry.word,
        word: entry.word,
        back: entry.trans.map((t) => `${t.pos ? t.pos + '. ' : ''}${t.meaning}`).join('；'),
        source: 'vocab-card',
        tags: [view.bookId],
      });
    }));
    extraRow.appendChild(btn('vc-btn tiny', '问 AI 辨析', () => {
      askTutor({ type: 'word', word: entry.word, trans: entry.trans, phrases: entry.phrases, book: view.bookId });
    }));
    answer.appendChild(extraRow);
    card.appendChild(answer);

    const revealBtn = btn('vc-btn primary vc-reveal', '显示释义 (Space)', reveal);
    card.appendChild(revealBtn);

    const gradeRow = el('div', 'vc-graderow');
    gradeRow.style.display = 'none';
    gradeRow.appendChild(btn('vc-grade g1', '1 · 不认识', () => grade(1)));
    gradeRow.appendChild(btn('vc-grade g2', '2 · 模糊', () => grade(3)));
    gradeRow.appendChild(btn('vc-grade g3', '3 · 认识', () => grade(5)));
    card.appendChild(gradeRow);

    cardArea.appendChild(card);

    function reveal() {
      if (view.revealed) return;
      view.revealed = true;
      answer.style.display = '';
      revealBtn.style.display = 'none';
      gradeRow.style.display = '';
    }

    function grade(q) {
      if (!view.revealed) return;
      store.gradeCard(entry.word, q);
      if (q < 3) view.queue.push(entry);
      view.qIndex += 1;
      refreshDashboard();
      renderMode();
    }

    card._vcReveal = reveal;
    card._vcGrade = grade;

    if (view.autoRead) speak(entry.word, view.lastLang);
  }

  /* ----- 四选一速测 ----- */

  function renderQuizMode() {
    const wrap = el('div', 'vc-quiz');
    const top = el('div', 'vc-quiztop');
    const dirA = btn('vc-mode small', '看英选义', () => { view.quizDir = 'en2zh'; view.quiz = null; renderMode(); });
    const dirB = btn('vc-mode small', '看义选英', () => { view.quizDir = 'zh2en'; view.quiz = null; renderMode(); });
    dirA.classList.toggle('active', view.quizDir === 'en2zh');
    dirB.classList.toggle('active', view.quizDir === 'zh2en');
    top.appendChild(dirA);
    top.appendChild(dirB);
    top.appendChild(el('span', 'vc-chip', `✓ ${view.quizRight}　✗ ${view.quizWrong}`));
    wrap.appendChild(top);

    const pool = view.entries.filter((e) => e.trans.length >0);
    if (pool.length < 4) {
      wrap.appendChild(el('div', 'vc-empty', '该词书含释义的词条不足 4 个，无法出题。'));
      cardArea.appendChild(wrap);
      return;
    }
    if (!view.quiz) {
      const due = store.getDueWords(pool);
      const target = (due.length && Math.random() < 0.6) ? due[Math.floor(Math.random() * due.length)] : pool[Math.floor(Math.random() * pool.length)];
      const others = shuffle(pool.filter((e) => e.word !== target.word)).slice(0, 3);
      view.quiz = { target, options: shuffle([target, ...others]) };
      view.quizLocked = false;
    }
    const { target, options } = view.quiz;

    if (view.quizDir === 'en2zh') {
      const q = el('div', 'vc-quizq');
      q.appendChild(el('div', 'vc-word', target.word));
      q.appendChild(btn('vc-btn small', '♪ 发音', () => speak(target.word, 'en-US')));
      wrap.appendChild(q);
    } else {
      wrap.appendChild(el('div', 'vc-quizmeaning', firstMeaning(target)));
    }

    const optList = el('div', 'vc-options');
    for (const opt of options) {
      const label = view.quizDir === 'en2zh' ? firstMeaning(opt) : opt.word;
      const b = btn('vc-option', label, () => {
        if (view.quizLocked) return;
        view.quizLocked = true;
        const correct = opt.word === target.word;
        if (correct) {
          b.classList.add('correct');
          view.quizRight += 1;
          store.touchStreak();
        } else {
          b.classList.add('wrong');
          view.quizWrong += 1;
          store.markQuizWrong(target.word);
          for (const other of optList.children) {
            if (other.textContent === (view.quizDir === 'en2zh' ? firstMeaning(target) : target.word)) other.classList.add('correct');
          }
          toast(`已标记薄弱词：${target.word}`, 'warn');
        }
        refreshDashboard();
        setTimeout(() => {
          if (view.destroyed || view.mode !== 'quiz') return;
          view.quiz = null;
          renderMode();
        }, correct ? 700 : 1600);
      });
      optList.appendChild(b);
    }
    wrap.appendChild(optList);
    wrap.appendChild(btn('vc-btn tiny', '跳过这题', () => { view.quiz = null; renderMode(); }));
    cardArea.appendChild(wrap);
  }

  /* ----- 拼写巩固 ----- */

  function renderSpellMode() {
    const pool = view.entries.filter((e) => /^[A-Za-z][A-Za-z'-]*$/.test(e.word) && e.trans.length >0);
    if (pool.length === 0) {
      cardArea.appendChild(el('div', 'vc-empty', '该词书没有可拼写练习的词条。'));
      return;
    }
    if (!view.spell) {
      const due = store.getDueWords(pool);
      const weak = pool.filter((e) => (store.getSrs(e.word)?.wrongCount || 0) >0);
      const candidates = due.length ? due : weak.length ? weak : pool;
      view.spell = candidates[Math.floor(Math.random() * candidates.length)];
      view.spellHinted = false;
    }
    const target = view.spell;
    const wrap = el('div', 'vc-spell');
    wrap.appendChild(el('div', 'vc-quizmeaning', firstMeaning(target)));
    const soundRow = el('div', 'vc-soundrow');
    soundRow.appendChild(btn('vc-btn small', '♪ 听发音拼写', () => speak(target.word, 'en-US')));
    const hintLabel = el('span', 'vc-hint');
    soundRow.appendChild(btn('vc-btn small', '首字母提示', () => {
      view.spellHinted = true;
      hintLabel.textContent = `${target.word[0]}${' _'.repeat(target.word.length - 1)}（${target.word.length} 个字母）`;
    }));
    soundRow.appendChild(hintLabel);
    wrap.appendChild(soundRow);

    const inputRow = el('div', 'vc-spellrow');
    const input = el('input', 'vc-input');
    input.type = 'text';
    input.placeholder = '输入英文单词后回车';
    input.autocomplete = 'off';
    input.spellcheck = false;
    const feedback = el('div', 'vc-spellfb');
    const check = () => {
      const val = input.value.trim().toLowerCase();
      if (!val) return;
      if (val === target.word.toLowerCase()) {
        feedback.textContent = `✓ 正确！${target.word}`;
        feedback.className = 'vc-spellfb ok';
        store.touchStreak();
        store.gradeCard(target.word, view.spellHinted ? 3 : 5);
        refreshDashboard();
        setTimeout(() => {
          if (view.destroyed || view.mode !== 'spell') return;
          view.spell = null;
          renderMode();
        }, 900);
      } else {
        feedback.textContent = `✗ 正确答案：${target.word}（已加入复习队列）`;
        feedback.className = 'vc-spellfb bad';
        store.markQuizWrong(target.word);
        refreshDashboard();
        setTimeout(() => {
          if (view.destroyed || view.mode !== 'spell') return;
          view.spell = null;
          renderMode();
        }, 1800);
      }
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') check();
      e.stopPropagation();
    });
    inputRow.appendChild(input);
    inputRow.appendChild(btn('vc-btn primary', '检查', check));
    inputRow.appendChild(btn('vc-btn', '换一个', () => { view.spell = null; renderMode(); }));
    wrap.appendChild(inputRow);
    wrap.appendChild(feedback);
    cardArea.appendChild(wrap);
    input.focus();
  }

  /* ----- 词表浏览（分页） ----- */

  function computeFiltered() {
    const kw = view.search.trim().toLowerCase();
    view.filtered = view.entries.filter((e) => {
      if (kw && !e.word.toLowerCase().includes(kw) && !e.trans.some((t) => t.meaning.includes(kw))) return false;
      if (view.statusFilter === 'all') return true;
      const s = store.getSrs(e.word);
      if (view.statusFilter === 'new') return !s;
      if (view.statusFilter === 'weak') return s && s.wrongCount >0;
      if (view.statusFilter === 'due') return s && s.status !== 'mastered' && s.nextReviewAt <= Date.now();
      return s && s.status === view.statusFilter;
    });
    const maxPage = Math.max(0, Math.ceil(view.filtered.length / view.pageSize) - 1);
    if (view.page >maxPage) view.page = maxPage;
  }

  function renderBrowseMode() {
    const wrap = el('div', 'vc-browse');
    const toolbar = el('div', 'vc-browsetool');
    const search = el('input', 'vc-input');
    search.type = 'search';
    search.placeholder = '搜索单词或释义…';
    search.value = view.search;
    let debounce = null;
    search.addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        view.search = search.value;
        view.page = 0;
        renderMode();
        const again = cardArea.querySelector('.vc-browsetool input[type="search"]');
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      }, 180);
    });
    search.addEventListener('keydown', (e) => e.stopPropagation());
    toolbar.appendChild(search);

    const statusSel = el('select', 'vc-select');
    for (const [val, label] of [['all', '全部状态'], ['new', '未学'], ['learning', '学习中'], ['due', '待复习'], ['review', '复习中'], ['mastered', '已掌握'], ['weak', '薄弱词']]) {
      const o = el('option', null, label);
      o.value = val;
      statusSel.appendChild(o);
    }
    statusSel.value = view.statusFilter;
    statusSel.addEventListener('change', () => {
      view.statusFilter = statusSel.value;
      view.page = 0;
      renderMode();
    });
    toolbar.appendChild(statusSel);
    wrap.appendChild(toolbar);

    computeFiltered();
    const list = el('div', 'vc-wordlist');
    const start = view.page * view.pageSize;
    const pageItems = view.filtered.slice(start, start + view.pageSize);
    for (const e of pageItems) {
      const row = el('div', 'vc-wordrow');
      const left = el('div', 'vc-wordrow-main');
      left.appendChild(el('span', 'vc-rowword', e.word));
      left.appendChild(el('span', 'vc-rowmeaning', firstMeaning(e)));
      if (view.bookId === 'notebook' && e.contextSentence) {
        const cc = contextCard(e, true);
        cc.style.flexBasis = '100%';
        left.appendChild(cc);
      }
      row.appendChild(left);
      const s = store.getSrs(e.word);
      row.appendChild(el('span', `vc-badge ${s ? s.status : 'new'}`, s ? (STATUS_LABEL[s.status] || s.status) : '未学'));
      const actions = el('div', 'vc-rowactions');
      actions.appendChild(btn('vc-btn tiny', '♪', () => speak(e.word, 'en-US')));
      if (view.bookId === 'notebook') {
        actions.appendChild(btn('vc-btn tiny danger', '移除', () => {
          store.removeNotebookWord(e.word);
          view.entries = store.getState().notebook;
          rebuildBookOptions();
          refreshDashboard();
          renderMode();
        }));
      } else if (!store.isInNotebook(e.word)) {
        actions.appendChild(btn('vc-btn tiny', '+ 生词本', (ev) => {
          store.addExternalWord({ ...e, source: 'browse' });
          ev.target.textContent = '✓';
          ev.target.disabled = true;
          rebuildBookOptions();
          toast(`已加入生词本：${e.word}`);
        }));
      }
      row.appendChild(actions);
      list.appendChild(row);
    }
    if (pageItems.length === 0) list.appendChild(el('div', 'vc-empty', '没有匹配的词条。'));
    wrap.appendChild(list);

    const pager = el('div', 'vc-pager');
    const totalPages = Math.max(1, Math.ceil(view.filtered.length / view.pageSize));
    pager.appendChild(btn('vc-btn small', '← 上一页', () => { if (view.page >0) { view.page -= 1; renderMode(); } }));
    pager.appendChild(el('span', 'vc-pageinfo', `第 ${view.page + 1} / ${totalPages} 页 · 共 ${view.filtered.length} 词`));
    pager.appendChild(btn('vc-btn small', '下一页 →', () => { if (view.page < totalPages - 1) { view.page += 1; renderMode(); } }));
    wrap.appendChild(pager);

    const ioRow = el('div', 'vc-iorow');
    const fileInput = el('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,.csv,.txt';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const ext = (file.name.split('.').pop() || 'txt').toLowerCase();
        if (ext === 'json') {
          let data = null;
          try { data = JSON.parse(text); } catch { /* 交给 parseImportText 报错 */ }
          if (data && data.module === 'vocab-module') {
            store.importProgress(data);
            toast('学习进度已导入');
          } else {
            const entries = store.parseImportText(text, 'json');
            const name = store.saveCustomBook(file.name.replace(/\.json$/i, ''), entries);
            view.bookId = `custom:${name}`;
            toast(`已导入自定义词书「${name}」(${entries.length} 词)`);
          }
        } else {
          const entries = store.parseImportText(text, ext === 'csv' ? 'csv' : 'txt');
          const name = store.saveCustomBook(file.name.replace(/\.(csv|txt)$/i, ''), entries);
          view.bookId = `custom:${name}`;
          toast(`已导入自定义词书「${name}」(${entries.length} 词)`);
        }
        await reloadBook();
      } catch (err) {
        toast(`导入失败：${err.message}`, 'warn');
      }
      fileInput.value = '';
    });
    ioRow.appendChild(btn('vc-btn small', '⇧ 导入词书 (.json/.csv/.txt)', () => fileInput.click()));
    ioRow.appendChild(btn('vc-btn small', '⇩ 导出学习进度 JSON', () => {
      download(`vocab-progress-${new Date().toISOString().slice(0, 10)}.json`, store.exportProgress());
      toast('进度已导出');
    }));
    if (view.bookId.startsWith('custom:')) {
      ioRow.appendChild(btn('vc-btn small danger', '删除当前自定义词书', () => {
        const name = view.bookId.slice(7);
        store.deleteCustomBook(name);
        view.bookId = 'cet4';
        rebuildBookOptions();
        reloadBook();
        toast(`已删除词书「${name}」`);
      }));
    }
    ioRow.appendChild(fileInput);
    wrap.appendChild(ioRow);
    cardArea.appendChild(wrap);
  }

  /* ================= Tab 2 作文背诵（内置 + 76 篇四级真题 + 自定义导入） ================= */

  const CUSTOM_ESSAYS_KEY = 'evidenceVocab.customEssays.v1';
  const COMMON_HIGHLIGHTS = [
    'In recent years', 'Nowadays', 'However', 'Moreover', 'Furthermore', 'Nevertheless',
    'Therefore', 'In conclusion', 'To sum up', 'On the one hand', 'On the other hand',
    'From my perspective', 'In my view', 'To begin with', 'First and foremost', 'In addition',
    'As a result', 'For instance', 'For example', 'By contrast', 'In contrast', 'In particular',
    'contribute to', 'account for', 'lead to', 'result in', 'play a vital role', 'rather than',
    'as well as', 'provided that', 'not only', 'but also', 'take into consideration', 'it is advisable to'
  ];

  function autoExtractHighlights(paragraphs) {
    const joined = paragraphs.join(' ');
    const lower = joined.toLowerCase();
    return COMMON_HIGHLIGHTS.filter((p) => lower.includes(p.toLowerCase()));
  }

  function loadCustomEssays() {
    try {
      const raw = JSON.parse(localStorage.getItem(CUSTOM_ESSAYS_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter((e) => e && e.id && e.title && Array.isArray(e.paragraphs) && e.paragraphs.length) : [];
    } catch { return []; }
  }

  let customEssays = loadCustomEssays();
  function saveCustomEssays() {
    try { localStorage.setItem(CUSTOM_ESSAYS_KEY, JSON.stringify(customEssays)); } catch { /* 静默降级 */ }
  }

  function normalizeCustomEssay(raw, idx = 0) {
    const title = String(raw?.title || '').trim();
    const paras = Array.isArray(raw?.paragraphs)
      ? raw.paragraphs.map((p) => String(p || '').trim()).filter(Boolean)
      : String(raw?.text || raw?.body || raw?.content || '').split(/\n\s*\n+|\r?\n/).map((p) => p.trim()).filter(Boolean);
    if (!title || !paras.length) return null;
    const rawHl = Array.isArray(raw?.highlights)
      ? raw.highlights.map((x) => String(x || '').trim()).filter(Boolean)
      : String(raw?.highlights || '').split(/[,，;\n]+/).map((x) => x.trim()).filter(Boolean);
    return {
      id: String(raw?.id || `custom-essay-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`),
      title,
      level: String(raw?.level || '自定义').trim() || '自定义',
      topic: String(raw?.topic || '自定义范文').trim() || '自定义范文',
      prompt: String(raw?.prompt || raw?.directions || '').trim(),
      paragraphs: paras,
      highlights: rawHl.length ? rawHl : autoExtractHighlights(paras),
      structure: Array.isArray(raw?.structure) ? raw.structure.map(String) : [],
      sentences: Array.isArray(raw?.sentences) ? raw.sentences : [],
      custom: true,
    };
  }

  /* W6.9 · 历届四级真题作文库：进入作文 Tab 时异步懒加载，失败优雅降级为内置 10 篇 */
  let archiveEssays = [];
  let essaysLoadStarted = false;
  function ensureArchiveEssays() {
    if (essaysLoadStarted) return;
    essaysLoadStarted = true;
    (async () => {
      // 先查资源包中心 IndexedDB 离线副本（vocab:cet4-essays），未命中再按需 fetch
      const cached = await packDb.getBlob('vocab:cet4-essays').catch(() => null);
      if (Array.isArray(cached?.data)) return cached.data;
      const res = await fetch(new URL('assets/cet4-essays.json', import.meta.url).href);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    })()
      .then((list) => {
        if (view.destroyed || !Array.isArray(list)) return;
        archiveEssays = list
          .filter((e) => e && e.id && Array.isArray(e.paragraphs) && e.paragraphs.length)
          .map((e) => ({ ...e, topic: e.source || e.topic || '历届真题', structure: [], sentences: [], highlights: Array.isArray(e.highlights) ? e.highlights : [] }));
        rebuildEssayFilterBar();
        rebuildEssayOptions();
      })
      .catch(() => { /* 离线 / 缺失时仅保留内置高分范文 */ });
  }

  const allEssays = () => [...customEssays, ...ESSAYS, ...archiveEssays];

  function filteredEssays() {
    let list = view.essayFilter === 'builtin' ? ESSAYS.slice()
      : view.essayFilter === 'archive' ? archiveEssays.slice()
      : view.essayFilter === 'custom' ? customEssays.slice()
      : allEssays();
    if (view.essayYear) list = list.filter((e) => String(e.year) === view.essayYear);
    const kw = view.essaySearch.trim().toLowerCase();
    if (kw) list = list.filter((e) => `${e.title} ${e.topic || ''} ${e.prompt || ''} ${e.paragraphs.join(' ')}`.toLowerCase().includes(kw));
    return list;
  }

  const essayFilterBar = el('div', 'vc-essayfilter');
  const essaySelect = el('select', 'vc-select wide vc-sr-only');
  essaySelect.setAttribute('aria-label', '选择作文题目');
  const essayPickerWrap = el('div', 'vc-essay-picker-wrap');
  let essayDrawerOpen = false;
  essaySelect.addEventListener('change', () => {
    view.essayId = essaySelect.value;
    view.cloze = false;
    view.allRevealed = false;
    renderEssayPicker();
    renderWritingTab();
  });

  function renderEssayPicker() {
    const list = filteredEssays();
    const curIdx = Math.max(0, list.findIndex((e) => e.id === view.essayId));
    const cur = list[curIdx] || currentEssay();
    essayPickerWrap.textContent = '';

    const bar = el('div', 'vc-essay-bar');
    const info = el('button', 'vc-essay-cur');
    info.type = 'button';
    info.setAttribute('aria-expanded', String(essayDrawerOpen));
    info.append(
      el('span', 'vc-badge level', cur.level || 'CET-4'),
      el('span', 'vc-essay-cur-title', `${cur.topic || cur.source || ''} · ${cur.title}`),
      el('span', 'vc-essay-cur-caret', essayDrawerOpen ? '收起目录 ⌃' : `全部目录 (${list.length}) ⌄`),
    );
    info.addEventListener('click', () => {
      essayDrawerOpen = !essayDrawerOpen;
      renderEssayPicker();
    });

    const nav = el('div', 'vc-essay-nav');
    const prev = btn('vc-btn tiny', '‹ 上一篇', () => {
      if (curIdx >0) {
        view.essayId = list[curIdx - 1].id;
        essaySelect.value = view.essayId;
        view.cloze = false;
        view.allRevealed = false;
        renderEssayPicker();
        renderWritingTab();
      }
    });
    prev.disabled = curIdx <= 0;
    const next = btn('vc-btn tiny', '下一篇 ›', () => {
      if (curIdx < list.length - 1) {
        view.essayId = list[curIdx + 1].id;
        essaySelect.value = view.essayId;
        view.cloze = false;
        view.allRevealed = false;
        renderEssayPicker();
        renderWritingTab();
      }
    });
    next.disabled = curIdx >= list.length - 1;
    nav.append(prev, el('span', 'vc-essay-pos', `${list.length ? curIdx + 1 : 0} / ${list.length}`), next);
    bar.append(info, nav);
    essayPickerWrap.appendChild(bar);

    if (essayDrawerOpen) {
      const drawer = el('div', 'vc-essay-drawer');
      if (!list.length) {
        drawer.appendChild(el('div', 'vc-empty', '没有匹配的作文篇目。'));
      } else {
        for (const es of list) {
          const item = el('button', 'vc-essay-opt' + (es.id === view.essayId ? ' active' : ''));
          item.type = 'button';
          item.append(
            el('span', 'vc-essay-opt-tag', es.level || 'CET-4'),
            el('span', 'vc-essay-opt-name', es.title),
            el('span', 'vc-essay-opt-sub', es.topic || es.source || ''),
          );
          item.addEventListener('click', () => {
            view.essayId = es.id;
            essaySelect.value = es.id;
            view.cloze = false;
            view.allRevealed = false;
            essayDrawerOpen = false;
            renderEssayPicker();
            renderWritingTab();
          });
          drawer.appendChild(item);
        }
      }
      essayPickerWrap.appendChild(drawer);
    }
  }

  function rebuildEssayOptions() {
    const list = filteredEssays();
    essaySelect.textContent = '';
    for (const es of list) {
      const o = el('option', null, `[${es.level}] ${es.topic || es.source} · ${es.title}`);
      o.value = es.id;
      essaySelect.appendChild(o);
    }
    if (!list.some((e) => e.id === view.essayId)) view.essayId = list[0]?.id || ESSAYS[0].id;
    essaySelect.value = view.essayId;
    renderEssayPicker();
  }

  let essayImportOpen = false;
  const essayImportWrap = el('div', 'vc-essay-import');
  essayImportWrap.style.display = 'none';

  function renderEssayImportBox() {
    essayImportWrap.style.display = essayImportOpen ? '' : 'none';
    if (!essayImportOpen) return;
    essayImportWrap.textContent = '';

    const head = el('div', 'vc-essay-imp-head');
    head.appendChild(el('strong', null, '导入自定义作文（雅思 / 托福 / 考研 / 专业英语）'));
    const fileInput = el('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,.txt,.md';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        const added = [];
        if (ext === 'json') {
          const parsed = JSON.parse(text);
          const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.essays) ? parsed.essays : [parsed]);
          arr.forEach((item, i) => {
            const norm = normalizeCustomEssay(item, i);
            if (norm) added.push(norm);
          });
        } else {
          const lines = text.replace(/\r\n/g, '\n').trim().split('\n');
          const first = (lines[0] || '').replace(/^#+\s*/, '').trim();
          const rest = lines.slice(1).join('\n').trim();
          const norm = normalizeCustomEssay({
            title: first || file.name.replace(/\.(txt|md)$/i, ''),
            level: '自定义',
            topic: '导入范文',
            text: rest || text,
          });
          if (norm) added.push(norm);
        }
        if (!added.length) { toast('未解析到有效作文（需要标题与正文）', 'warn'); return; }
        customEssays = [...added, ...customEssays];
        saveCustomEssays();
        view.essayFilter = 'custom';
        view.essayId = added[0].id;
        essayImportOpen = false;
        renderEssayImportBox();
        rebuildEssayFilterBar();
        rebuildEssayOptions();
        renderWritingTab();
        toast(`已导入 ${added.length} 篇作文，已支持挖空与划词`);
      } catch (err) {
        toast(`作文导入失败：${err.message}`, 'warn');
      }
      fileInput.value = '';
    });
    head.append(
      btn('vc-btn tiny', '⇧ 上传 .json / .txt / .md', () => fileInput.click()),
      btn('vc-btn tiny', '收起', () => { essayImportOpen = false; renderEssayImportBox(); }),
      fileInput,
    );
    essayImportWrap.appendChild(head);

    const row1 = el('div', 'vc-essay-imp-row');
    const titleInp = el('input', 'vc-input');
    titleInp.placeholder = '作文标题（如：IELTS Task 2 · Remote Work）';
    const levelSel = el('select', 'vc-select');
    for (const lv of ['雅思', '托福', '考研', 'CET-4', 'CET-6', '自定义']) {
      const o = el('option', null, lv); o.value = lv; levelSel.appendChild(o);
    }
    const topicInp = el('input', 'vc-input');
    topicInp.placeholder = '题材标签（如：观点议论 / 图表）';
    row1.append(titleInp, levelSel, topicInp);

    const promptInp = el('input', 'vc-input');
    promptInp.placeholder = '审题要求 / Directions（可选）';
    promptInp.style.width = '100%';

    const bodyTa = el('textarea', 'vc-textarea');
    bodyTa.rows = 5;
    bodyTa.placeholder = '粘贴英文范文正文（空行分段）…';

    const hlInp = el('input', 'vc-input');
    hlInp.placeholder = '自定义挖空高亮短语（可选，逗号分隔；留空将自动识别高分连接词）';
    hlInp.style.width = '100%';

    for (const ctrl of [titleInp, topicInp, promptInp, bodyTa, hlInp]) {
      ctrl.addEventListener('keydown', (e) => e.stopPropagation());
    }

    const foot = el('div', 'vc-essay-imp-foot');
    foot.appendChild(btn('vc-btn primary small', '保存并开始背诵', () => {
      const norm = normalizeCustomEssay({
        title: titleInp.value,
        level: levelSel.value,
        topic: topicInp.value || '自定义范文',
        prompt: promptInp.value,
        text: bodyTa.value,
        highlights: hlInp.value,
      });
      if (!norm) { toast('请填写作文标题与英文正文', 'warn'); return; }
      customEssays = [norm, ...customEssays];
      saveCustomEssays();
      view.essayFilter = 'custom';
      view.essayId = norm.id;
      essayImportOpen = false;
      renderEssayImportBox();
      rebuildEssayFilterBar();
      rebuildEssayOptions();
      renderWritingTab();
      toast(`已保存作文「${norm.title}」`);
    }));

    essayImportWrap.append(row1, promptInp, bodyTa, hlInp, foot);
  }

  function rebuildEssayFilterBar() {
    essayFilterBar.textContent = '';
    const defs = [
      ['all', '全部'],
      ['builtin', '内置高分范文'],
      ['archive', `历届四级真题作文（${archiveEssays.length} 篇）`],
      ['custom', `我的作文（${customEssays.length}）`],
    ];
    for (const [v, label] of defs) {
      const b = btn('vc-mode small' + (view.essayFilter === v ? ' active' : ''), label, () => {
        view.essayFilter = v;
        rebuildEssayFilterBar();
        rebuildEssayOptions();
        renderWritingTab();
      });
      essayFilterBar.appendChild(b);
    }
    const yearSel = el('select', 'vc-select');
    yearSel.title = '按真题年份筛选';
    const years = [...new Set(archiveEssays.map((e) => e.year).filter(Boolean))].sort((a, b) => b - a);
    const y0 = el('option', null, '全部年份'); y0.value = ''; yearSel.appendChild(y0);
    for (const y of years) { const o = el('option', null, `${y} 年`); o.value = String(y); yearSel.appendChild(o); }
    yearSel.value = years.some((y) => String(y) === view.essayYear) ? view.essayYear : '';
    view.essayYear = yearSel.value;
    yearSel.addEventListener('change', () => {
      view.essayYear = yearSel.value;
      rebuildEssayOptions();
      renderWritingTab();
    });
    essayFilterBar.appendChild(yearSel);
    const search = el('input', 'vc-input');
    search.type = 'search';
    search.placeholder = '搜索作文题目 / 范文关键词…';
    search.value = view.essaySearch;
    let debounce = null;
    search.addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        view.essaySearch = search.value;
        rebuildEssayOptions();
        renderWritingTab();
        const again = essayFilterBar.querySelector('input[type="search"]');
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      }, 200);
    });
    search.addEventListener('keydown', (e) => e.stopPropagation());
    essayFilterBar.appendChild(search);
    essayFilterBar.appendChild(btn('vc-btn small' + (essayImportOpen ? ' primary' : ''), '+ 导入作文', () => {
      if (hooks.onOpenImport) { hooks.onOpenImport('essay'); return; }
      essayImportOpen = !essayImportOpen;
      renderEssayImportBox();
      rebuildEssayFilterBar();
    }));
  }

  const writingLeft = el('div', 'vc-writing-left');
  const writingRight = el('div', 'vc-writing-right');
  const writingGrid = el('div', 'vc-writing-grid');
  writingGrid.appendChild(writingLeft);
  writingGrid.appendChild(writingRight);
  panels.writing.appendChild(essayFilterBar);
  panels.writing.appendChild(essayImportWrap);
  panels.writing.appendChild(essayPickerWrap);
  panels.writing.appendChild(essaySelect);
  panels.writing.appendChild(writingGrid);

  let essayLookupUninstall = null;

  function currentEssay() {
    return allEssays().find((e) => e.id === view.essayId) || ESSAYS[0];
  }

  function renderEssayText(container, essay) {
    container.textContent = '';
    const alts = essay.highlights.slice().sort((a, b) => b.length - a.length).map(escapeReg).join('|');
    if (!alts) {
      for (const para of essay.paragraphs) container.appendChild(el('p', 'vc-para', para));
      return;
    }
    const re = new RegExp(`(${alts})`, 'gi');
    for (const para of essay.paragraphs) {
      const p = el('p', 'vc-para');
      const parts = para.split(re);
      parts.forEach((part, i) => {
        if (!part) return;
        if (i % 2 === 1) {
          const span = el('span', view.cloze ? 'vc-hl blank' : 'vc-hl', view.cloze && !view.allRevealed ? '____' : part);
          span.dataset.full = part;
          if (view.cloze) {
            if (view.allRevealed) span.classList.add('revealed');
            span.addEventListener('click', () => {
              const revealed = span.classList.toggle('revealed');
              span.textContent = revealed ? span.dataset.full : '____';
            });
          }
          p.appendChild(span);
        } else {
          p.appendChild(document.createTextNode(part));
        }
      });
      container.appendChild(p);
    }
  }

  function renderWritingTab() {
    const essay = currentEssay();
    writingLeft.textContent = '';
    writingRight.textContent = '';
    if (essayLookupUninstall) { essayLookupUninstall(); essayLookupUninstall = null; }

    const meta = el('div', 'vc-essaymeta');
    meta.appendChild(el('span', 'vc-badge level', essay.level));
    meta.appendChild(el('span', 'vc-chip', essay.topic));
    const [min, max] = LEVEL_TARGET[essay.level] || LEVEL_TARGET['CET-4'];
    meta.appendChild(el('span', 'vc-chip', `考纲建议 ${min}–${max} 词`));
    if (essay.custom) {
      meta.appendChild(btn('vc-btn tiny danger', '删除这篇自定义作文', () => {
        customEssays = customEssays.filter((x) => x.id !== essay.id);
        saveCustomEssays();
        rebuildEssayFilterBar();
        rebuildEssayOptions();
        renderWritingTab();
        toast('已删除自定义作文');
      }));
    }
    writingLeft.appendChild(meta);

    if (essay.prompt) {
      const dir = el('div', 'vc-essayprompt');
      dir.appendChild(el('div', 'vc-subtitle', '真题审题要求（Directions）'));
      dir.appendChild(el('p', 'vc-para', essay.prompt));
      writingLeft.appendChild(dir);
    }

    if (essay.structure?.length) {
      const structure = el('ol', 'vc-structure');
      for (const s of essay.structure) structure.appendChild(el('li', null, s));
      writingLeft.appendChild(structure);
    }

    const toolRow = el('div', 'vc-essaytools');
    const clozeBtn = btn('vc-btn small', view.cloze ? '退出挖空模式' : '一键挖空背诵', () => {
      view.cloze = !view.cloze;
      view.allRevealed = false;
      renderWritingTab();
    });
    clozeBtn.classList.toggle('primary', !view.cloze);
    toolRow.appendChild(clozeBtn);
    if (view.cloze) {
      toolRow.appendChild(btn('vc-btn small', view.allRevealed ? '全部隐藏' : '全部显示', () => {
        view.allRevealed = !view.allRevealed;
        renderWritingTab();
      }));
      toolRow.appendChild(btn('vc-btn small', '✅ 完成默背打卡', () => {
        store.saveWritingRecord({ type: 'recite', essayId: essay.id, title: essay.title, level: essay.level });
        toast('默背打卡成功，已记录今日进度');
      }));
    }
    toolRow.appendChild(btn('vc-btn small', '♪ 整段跟读', () => speak(essay.paragraphs.join(' '), 'en-US')));
    toolRow.appendChild(btn('vc-btn small', '⏹ 停止', () => { try { window.speechSynthesis?.cancel(); } catch { /* 忽略 */ } }));
    writingLeft.appendChild(toolRow);

    const essayText = el('div', 'vc-essaytext');
    renderEssayText(essayText, essay);
    writingLeft.appendChild(essayText);
    essayLookupUninstall = installWordLookup(essayText, {
      onAdded: (entry) => {
        toast(`已加入生词本：${entry.word}`);
        rebuildBookOptions();
      },
    });
    writingLeft.appendChild(el('div', 'vc-tip', '提示：在范文中划选任意英文单词即可查词并加入生词本。'));

    if (essay.sentences?.length) {
      writingLeft.appendChild(el('div', 'vc-subtitle', '黄金句型（可存入统一复习卡）'));
      for (const s of essay.sentences) {
        const row = el('div', 'vc-sentence');
        const texts = el('div', 'vc-sentence-text');
        texts.appendChild(el('div', 'vc-sentence-en', s.en));
        texts.appendChild(el('div', 'vc-sentence-zh', s.zh));
        row.appendChild(texts);
        row.appendChild(btn('vc-btn tiny', '存复习卡', () => {
          emitReviewCard({ front: s.zh, back: s.en, source: 'vocab-writing', tags: [essay.level, essay.topic] });
        }));
        writingLeft.appendChild(row);
      }
    }

    /* ----- 仿写练笔 + 实时体检 ----- */

    writingRight.appendChild(el('div', 'vc-subtitle', `仿写练笔 · 实时体检（${essay.level} 推荐 ${min}–${max} 词）`));
    const textarea = el('textarea', 'vc-textarea');
    textarea.placeholder = `参考「${essay.title}」的结构与高分表达，在此仿写你的作文…`;
    textarea.rows = 12;
    writingRight.appendChild(textarea);

    const countLabel = el('div', 'vc-countlabel');
    const countBar = el('div', 'vc-progress');
    const countFill = el('div', 'vc-progress-fill');
    countBar.appendChild(countFill);
    writingRight.appendChild(countLabel);
    writingRight.appendChild(countBar);

    const hitInfo = el('div', 'vc-hitinfo');
    const hitChips = el('div', 'vc-chips');
    writingRight.appendChild(hitInfo);
    writingRight.appendChild(hitChips);

    const detectList = Array.from(new Set([...essay.highlights, ...UNIVERSAL_CONNECTORS]));
    function updateCheck() {
      const text = textarea.value;
      const n = countWords(text);
      let stateLabel, cls;
      if (n === 0) { stateLabel = '开始写作吧'; cls = ''; }
      else if (n < min) { stateLabel = `未达标（还差 ${min - n} 词）`; cls = 'under'; }
      else if (n <= max) { stateLabel = '达标 ✓'; cls = 'good'; }
      else { stateLabel = `超出建议上限 ${n - max} 词`; cls = 'over'; }
      countLabel.textContent = `英文词数：${n} / 建议 ${min}–${max} 词 · ${stateLabel}`;
      countFill.style.width = `${Math.min(100, Math.round((n / max) * 100))}%`;
      countFill.className = `vc-progress-fill ${cls}`;
      const lower = text.toLowerCase();
      const hits = detectList.filter((h) => lower.includes(h.toLowerCase()));
      hitInfo.textContent = `已使用 ${hits.length} 个衔接词 / 高分短语：`;
      hitChips.textContent = '';
      for (const h of hits.slice(0, 20)) hitChips.appendChild(el('span', 'vc-chip hit', h));
      if (hits.length === 0) hitChips.appendChild(el('span', 'vc-chip', '（试着用上范文中的高亮表达）'));
    }
    textarea.addEventListener('input', updateCheck);
    textarea.addEventListener('keydown', (e) => e.stopPropagation());
    updateCheck();

    const practiceRow = el('div', 'vc-essaytools');
    practiceRow.appendChild(btn('vc-btn small', '发送草稿到辅助学习', () => {
      if (!textarea.value.trim()) { toast('请先写点内容再发送', 'warn'); return; }
      askTutor({ type: 'writing', title: essay.title, level: essay.level, text: textarea.value, wordCount: countWords(textarea.value) });
    }));
    practiceRow.appendChild(btn('vc-btn small', '保存练习记录', () => {
      if (!textarea.value.trim()) { toast('请先写点内容', 'warn'); return; }
      store.saveWritingRecord({ type: 'practice', essayId: essay.id, title: essay.title, level: essay.level, wordCount: countWords(textarea.value), text: textarea.value.slice(0, 4000) });
      toast('练习记录已保存');
    }));
    const aiBtn = btn('vc-btn small primary', '考纲 14 档 AI 批改', () => evaluateWriting(essay, textarea.value, aiBtn, aiResult));
    practiceRow.appendChild(aiBtn);
    writingRight.appendChild(practiceRow);

    const aiResult = el('div', 'vc-airesult');
    writingRight.appendChild(aiResult);

    const records = store.getWritingRecords().filter((r) => r.essayId === essay.id).slice(0, 5);
    if (records.length) {
      writingRight.appendChild(el('div', 'vc-subtitle', '本篇最近记录'));
      for (const r of records) {
        const when = new Date(r.at).toLocaleString();
        const desc = r.type === 'recite' ? '默背打卡' : `仿写 ${r.wordCount} 词`;
        writingRight.appendChild(el('div', 'vc-record', `${when} · ${desc}${r.score != null ? ` · AI ${r.score} 分` : ''}`));
      }
    }
  }

  async function evaluateWriting(essay, text, button, resultBox) {
    if (countWords(text) < 10) {
      toast('作文太短，先写满几句话再批改吧', 'warn');
      return;
    }
    const llm = hooks.getLlmConfig?.() || null;
    if (!llm) {
      resultBox.textContent = '';
      const tip = el('div', 'vc-aitip');
      tip.appendChild(el('p', null, 'AI 批改暂不可用：尚未配置模型。'));
      tip.appendChild(el('p', 'vc-muted', '这是可选增强功能。未配置模型不影响挖空背诵、默背打卡与字数自查。可点右上角「模型与工具设置」配置 OpenAI 兼容模型，或继续使用本地背诵与自查功能。'));
      resultBox.appendChild(tip);
      return;
    }
    button.disabled = true;
    resultBox.textContent = '';
    resultBox.appendChild(el('div', 'vc-loading', 'AI 批改中，约需 10–30 秒…'));
    try {
      const res = await fetch('/api/writing/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, level: essay.level, title: essay.title, llm }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      renderAiResult(resultBox, data, essay);
      store.saveWritingRecord({ type: 'ai', essayId: essay.id, title: essay.title, level: essay.level, wordCount: countWords(text), score: data.score });
      toast(`批改完成：${data.score} 分（${data.level}）`);
    } catch (err) {
      resultBox.textContent = '';
      const tip = el('div', 'vc-aitip');
      tip.appendChild(el('p', null, `AI 批改暂不可用：${err.message}`));
      tip.appendChild(el('p', 'vc-muted', '这是可选增强功能。未配置模型不影响挖空背诵、默背打卡与字数自查。可点右上角「模型与工具设置」配置 OpenAI 兼容模型，或继续使用本地背诵与自查功能。'));
      resultBox.appendChild(tip);
    } finally {
      button.disabled = false;
    }
  }

  function renderAiResult(box, data, essay) {
    box.textContent = '';
    const head = el('div', 'vc-aihead');
    head.appendChild(el('span', 'vc-aiscore', `${data.score ?? '—'} 分`));
    head.appendChild(el('span', 'vc-badge level', String(data.level || '')));
    head.appendChild(el('span', 'vc-chip', `词数 ${data.word_count ?? '—'}`));
    box.appendChild(head);
    const dims = [
      ['切题', data.task_achievement],
      ['连贯', data.coherence],
      ['词汇', data.vocab],
      ['语法', data.grammar],
    ];
    for (const [label, val] of dims) {
      if (!val) continue;
      const row = el('div', 'vc-aidim');
      row.appendChild(el('span', 'vc-aidim-label', label));
      row.appendChild(el('span', null, String(val)));
      box.appendChild(row);
    }
    if (Array.isArray(data.strengths) && data.strengths.length) {
      box.appendChild(el('div', 'vc-subtitle', '表达亮点'));
      for (const s of data.strengths) box.appendChild(el('div', 'vc-ailine ok', String(s)));
    }
    if (Array.isArray(data.errors) && data.errors.length) {
      box.appendChild(el('div', 'vc-subtitle', '⚠️ 错误与不足'));
      for (const s of data.errors) box.appendChild(el('div', 'vc-ailine bad', String(s)));
    }
    const edits = Array.isArray(data.sentence_edits)
      ? data.sentence_edits.filter((e) => e && typeof e.original === 'string' && typeof e.improved === 'string' && e.original.trim() && e.improved.trim()).slice(0, 5)
      : [];
    if (edits.length) {
      box.appendChild(el('div', 'vc-subtitle', '逐句精批 · 红绿对照'));
      for (const ed of edits) {
        const card = el('div', 'vc-diffcard');
        const bad = el('div', 'vc-diff-bad');
        bad.appendChild(el('span', 'vc-diff-sign', '−'));
        bad.appendChild(el('span', 'vc-diff-text', String(ed.original)));
        card.appendChild(bad);
        if (ed.issue) card.appendChild(el('div', 'vc-diff-issue', String(ed.issue)));
        const good = el('div', 'vc-diff-good');
        good.appendChild(el('span', 'vc-diff-sign', '+'));
        good.appendChild(el('span', 'vc-diff-text', String(ed.improved)));
        card.appendChild(good);
        const foot = el('div', 'vc-diff-foot');
        foot.appendChild(btn('vc-btn tiny', '存入复习卡', () => {
          emitReviewCard({
            title: '逐句精批',
            front: String(ed.issue || ed.original),
            back: `原句：${ed.original}\n改进：${ed.improved}`,
            source: 'vocab-writing',
            tags: [essay?.level || '', '逐句精批'].filter(Boolean),
          });
        }));
        card.appendChild(foot);
        box.appendChild(card);
      }
    }
    if (data.feedback) {
      box.appendChild(el('div', 'vc-subtitle', '提升建议'));
      for (const line of String(data.feedback).split('\n')) {
        if (line.trim()) box.appendChild(el('div', 'vc-ailine', line.trim()));
      }
    }
  }

  /* ================= Tab 3 自由英文精读与划词查词台 ================= */

  const DEMO_PARAS = [
    {
      id: 'campus',
      label: 'CET-4 · 校园生活',
      text: 'University life offers students a precious opportunity to broaden their horizons. Besides attending lectures, many students participate in voluntary activities, which cultivate their sense of responsibility. However, some freshmen find it difficult to balance academic study and social activities. Experts suggest that they should establish a reasonable schedule and stick to it. Only in this way can they make the most of their college years and prepare adequately for their future careers.'
    },
    {
      id: 'tech',
      label: 'CET-6 · 科技评论',
      text: 'The proliferation of artificial intelligence has sparked heated debate about its implications for employment. Optimists maintain that automation will eliminate tedious tasks and generate unprecedented opportunities, whereas pessimists warn that substantial numbers of workers may be displaced. Nevertheless, history demonstrates that technological revolutions ultimately enhance productivity rather than diminish it. The crucial challenge lies in equipping the workforce with adaptable skills through continuous education.'
    },
    {
      id: 'paper',
      label: '学术摘要 · 循证方法',
      text: 'Reproducibility remains a cornerstone of empirical inquiry across computational and clinical disciplines. When observational findings are conflated with causal claims, downstream interventions often fail to replicate in randomized cohorts. Pre-registered protocols, transparent data curation, and rigorous sensitivity analyses help researchers distinguish robust signals from spurious correlations.'
    },
  ];

  let lookupUninstalls = [];
  let lookupMode = 'campus';
  let customLookupText = '';

  function renderLookupTab() {
    const panel = panels.lookup;
    panel.textContent = '';
    for (const u of lookupUninstalls) u();
    lookupUninstalls = [];

    const head = el('div', 'vc-lookup-head');
    const nbCount = el('div', 'vc-chips');
    const refreshNb = () => {
      nbCount.textContent = '';
      const nb = store.getState().notebook;
      nbCount.appendChild(el('span', 'vc-chip streak', `生词本 · ${nb.length} 词`));
      const goBtn = btn('vc-btn tiny', '去生词本复习 →', async () => {
        view.bookId = 'notebook';
        view.mode = 'card';
        view.queue = [];
        await rebuildBookOptions();
        switchTab('cards');
        await reloadBook();
      });
      nbCount.appendChild(goBtn);
      for (const e of nb.slice(0, 6)) nbCount.appendChild(el('span', 'vc-chip hit', e.word));
    };
    refreshNb();
    view._refreshNb = refreshNb;

    const switcher = el('div', 'vc-lookup-switch');
    for (const d of DEMO_PARAS) {
      switcher.appendChild(btn('vc-mode small' + (lookupMode === d.id ? ' active' : ''), d.label, () => {
        lookupMode = d.id;
        renderLookupTab();
      }));
    }
    switcher.appendChild(btn('vc-mode small' + (lookupMode === 'custom' ? ' active' : ''), '+ 自定义英文段落', () => {
      lookupMode = 'custom';
      renderLookupTab();
    }));

    head.append(switcher, nbCount);
    panel.appendChild(head);

    if (lookupMode === 'custom') {
      const editor = el('div', 'vc-lookup-custom');
      const ta = el('textarea', 'vc-textarea');
      ta.rows = 5;
      ta.placeholder = '粘贴任意英文论文摘要、外刊或阅读段落，下方即刻生成可划词精读区…';
      ta.value = customLookupText;
      ta.addEventListener('input', () => {
        customLookupText = ta.value;
        renderCustomCanvas();
      });
      ta.addEventListener('keydown', (e) => e.stopPropagation());
      editor.appendChild(ta);
      panel.appendChild(editor);

      const canvas = el('article', 'vc-lookup-canvas');
      panel.appendChild(canvas);
      const renderCustomCanvas = () => {
        canvas.textContent = '';
        const txt = customLookupText.trim();
        if (!txt) {
          canvas.appendChild(el('p', 'vc-muted', '在上方粘贴英文段落后，用鼠标划选任意单词即可查词并收进生词本。'));
          return;
        }
        canvas.appendChild(el('div', 'vc-lookup-kicker', '自定义精读文本 · 划选单词即时查词'));
        for (const para of txt.split(/\n+/).filter(Boolean)) {
          canvas.appendChild(el('p', 'vc-lookup-para', para));
        }
      };
      renderCustomCanvas();
      lookupUninstalls.push(installWordLookup(canvas, {
        onAdded: (entry) => {
          toast(`已加入生词本：${entry.word}`);
          void rebuildBookOptions();
          refreshNb();
        },
      }));
      return;
    }

    const active = DEMO_PARAS.find((d) => d.id === lookupMode) || DEMO_PARAS[0];
    const canvas = el('article', 'vc-lookup-canvas');
    canvas.appendChild(el('div', 'vc-lookup-kicker', `${active.label} · 鼠标划选任意英文词即可查释义并收进生词本`));
    canvas.appendChild(el('p', 'vc-lookup-para', active.text));
    panel.appendChild(canvas);
    lookupUninstalls.push(installWordLookup(canvas, {
      onAdded: (entry) => {
        toast(`已加入生词本：${entry.word}`);
        void rebuildBookOptions();
        refreshNb();
      },
    }));
  }

  /* ---------------- 全局快捷键 ---------------- */

  function onKeydown(e) {
    if (view.destroyed || view.tab !== 'cards' || view.mode !== 'card') return;
    if (rootEl.closest('[hidden]')) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const card = cardArea.querySelector('.vc-flashcard');
    if (!card) return;
    if (e.code === 'Space') {
      e.preventDefault();
      card._vcReveal?.();
    } else if (e.key === '1') {
      card._vcGrade?.(1);
    } else if (e.key === '2') {
      card._vcGrade?.(3);
    } else if (e.key === '3') {
      card._vcGrade?.(5);
    } else if (e.key === 'r' || e.key === 'R') {
      if (view.current) speak(view.current.word, view.lastLang);
    }
  }
  document.addEventListener('keydown', onKeydown);

  const unsubStore = store.subscribe(() => {
    if (view.destroyed) return;
    if (view.tab === 'lookup') view._refreshNb?.();
    if (view.bookId === 'notebook' && view.tab === 'cards') {
      view.entries = store.getState().notebook;
      refreshDashboard();
    }
  });

  /* ---------------- 初始化（默认落位英语书架大厅，0 词书预拉） ---------------- */

  void rebuildBookOptions();
  rebuildEssayFilterBar();
  rebuildEssayOptions();
  renderWritingTab();
  switchTab('hub', { animate: false });

  const credits = el('div', 'vc-credits');
  credits.textContent = '词库数据：KyleBing/english-vocabulary (BSD-3-Clause) · 写作评分提示词设计参考：CET6-Full-Process-Learning (MIT) · 详见 assets/THIRD_PARTY_LICENSES.md';
  rootEl.appendChild(credits);

  return {
    destroy() {
      view.destroyed = true;
      document.removeEventListener('keydown', onKeydown);
      unsubStore();
      if (essayLookupUninstall) essayLookupUninstall();
      if (deepHandle) deepHandle.destroy();
      for (const u of lookupUninstalls) u();
      for (const u of uninstalls) u();
      try { window.speechSynthesis?.cancel(); } catch { /* 忽略 */ }
      rootEl.textContent = '';
      rootEl.classList.remove('vocab-root');
    },
    switchTab,
    reloadCustomEssays(selectId) {
      customEssays = loadCustomEssays();
      view.essayFilter = 'custom';
      if (selectId) view.essayId = selectId;
      rebuildEssayFilterBar();
      rebuildEssayOptions();
      renderWritingTab();
      if (view.tab === 'hub') void renderHub();
    },
    reloadDeepCorpus(mode) {
      if (!deepHandle) deepHandle = mountDeepLearning(panels.deep, hooks);
      deepHandle.reloadCorpus?.();
      if (mode) deepHandle.switchTab?.(mode);
    },
    refreshBooks() {
      const p = rebuildBookOptions();
      if (view.tab === 'hub') void renderHub();
      return p;
    },
    async setBook(id) {
      view.bookId = id;
      await rebuildBookOptions();
      switchTab('cards');
      await reloadBook();
    },
    /** 复习中心 / 命令面板：跳到指定单词的词卡（生词本优先，其次词书） */
    async gotoWord(word) {
      const key = String(word || '').trim().toLowerCase();
      if (!key) return false;
      let entry = store.getState().notebook.find((e) => e.word.toLowerCase() === key) || null;
      let bookId = entry ? 'notebook' : null;
      if (!entry) {
        try { await store.ensureLexicon(); } catch { /* 词库加载失败时按未找到处理 */ }
        const hit = store.lookupWord(word);
        if (hit) { entry = hit.entry; bookId = hit.books[0] || 'cet4'; }
      }
      if (!entry) { toast(`词库中未找到「${word}」`, 'warn'); return false; }
      view.bookId = bookId;
      view.mode = 'card';
      view.queue = [];
      switchTab('cards');
      await reloadBook();
      const inBook = view.entries.find((e) => e.word.toLowerCase() === key);
      view.queue = [inBook || entry];
      view.qIndex = 0;
      renderMode();
      return true;
    },
  };
}

export { ESSAYS };