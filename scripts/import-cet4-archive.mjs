/**
 * import-cet4-archive.mjs — Wave 6.9 一次性转换脚本
 * 只读解析 d:/qoder/开源参考/cet4-pwa/bank/cet4-YYYY-MM-N.js（76 套，vm 沙箱），
 * 输出：
 *   public/modules/quiz/assets/cet4-archive/index.json   考期索引（年份倒序）
 *   public/modules/quiz/assets/cet4-archive/{id}.json    76 个独立套卷（懒加载，勿入 SW 预缓存）
 *   public/modules/vocab/assets/cet4-essays.json         76 篇历届真题作文 + 高分范文
 * 运行：node scripts/import-cet4-archive.mjs [bankDir]
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { normalizeBank } from '../public/modules/quiz/quiz-store.js';

const BANK_DIR = process.argv[2] || fileURLToPath(new URL('../../开源参考/cet4-pwa/bank/', import.meta.url));
const OUT_DIR = fileURLToPath(new URL('../public/modules/quiz/assets/cet4-archive/', import.meta.url));
const ESSAY_OUT = fileURLToPath(new URL('../public/modules/vocab/assets/cet4-essays.json', import.meta.url));

const files = readdirSync(BANK_DIR).filter(f => /^cet4-\d{4}-\d{2}-\d\.js$/.test(f)).sort();
if (files.length !== 76) throw new Error(`预期 76 个真题文件，实际 ${files.length} 个`);

/* ---------- vm 沙箱只读解析 ---------- */
const banks = new Map();
for (const f of files) {
  const ctx = { window: {} };
  vm.runInNewContext(readFileSync(BANK_DIR + f, 'utf8'), ctx, { timeout: 5000, filename: f });
  const list = ctx.window.CET4_BANKS;
  if (!Array.isArray(list) || list.length !== 1) throw new Error(`${f}: CET4_BANKS 结构异常`);
  const b = list[0];
  if (banks.has(b.id)) throw new Error(`${f}: id 重复 ${b.id}`);
  banks.set(b.id, b);
}

/* ---------- 共享考期解析：第 2/3 套常与第 1 套共用听力 / 阅读等大题 ---------- */
const SECTION_KEYS = { listening: 'listening', cloze: 'cloze', match: 'match', reading: 'reading' };
function resolveSection(bank, type, seen = new Set()) {
  if (seen.has(bank.id + ':' + type)) throw new Error(`共享引用成环：${bank.id} ${type}`);
  seen.add(bank.id + ':' + type);
  const own = (bank.questions || []).filter(q => q.type === type);
  if (own.length) return { owner: bank, questions: own };
  const refId = bank[SECTION_KEYS[type] + 'SharedWith'];
  if (refId && banks.has(refId)) return resolveSection(banks.get(refId), type, seen);
  return { owner: bank, questions: [] };
}

const stripOpt = s => String(s ?? '').replace(/^[A-Q]\)\s*/, '').trim();
const CHAPTER_NO = { listening: 1, cloze: 2, match: 3, reading: 4 };

function buildQuestions(bank) {
  const items = [];
  const push = (q, extra) => items.push({
    id: q.qno,
    type: 'single',
    stem: extra.stem,
    options: extra.options,
    answer: String(q.answer).toUpperCase(),
    explanation: String(q.analysis || ''),
    source: extra.source || bank.source,
    paper: bank.source,
    chapter: extra.chapter,
    chapterNo: CHAPTER_NO[q.type] ?? 9,
    typeLabel: extra.typeLabel,
    no: String(q.qno)
  });

  /* 听力理解 1–25 */
  const listening = resolveSection(bank, 'listening');
  for (const q of listening.questions) {
    const src = listening.owner.source + (listening.owner.listeningUrl ? ` · 听力音频：${listening.owner.listeningUrl}` : '');
    push(q, { stem: String(q.stem || ''), options: (q.options || []).map(stripOpt), chapter: '听力理解', typeLabel: '听力理解', source: src });
  }

  /* 选词填空 26–35：左文右题 + 15 候选词 A–O */
  const cloze = resolveSection(bank, 'cloze');
  if (cloze.questions.length) {
    const passage = String(cloze.owner.clozePassage || '').trim();
    for (const q of cloze.questions) {
      push(q, {
        stem: `【选词填空原文 · ${cloze.owner.source}】\n\n${passage}\n\n【题目】请为第 ${q.qno} 空选择最合适的词（A–O）`,
        options: (q.options || []).map(stripOpt),
        chapter: '选词填空', typeLabel: '选词填空'
      });
    }
  }

  /* 长篇阅读信息匹配 36–45：段落标签 A–Q */
  const match = resolveSection(bank, 'match');
  if (match.questions.length) {
    const paras = Object.values(match.owner.matchParagraphs || {});
    const body = paras.map(p => `[${p.label}] ${String(p.text || '').trim()}`).join('\n\n');
    const options = paras.map(p => ({ key: String(p.label).toUpperCase(), text: `${p.label} 段` }));
    for (const q of match.questions) {
      push(q, {
        stem: `【长篇阅读原文 · ${String(match.owner.matchIntro || match.owner.source).trim()}】\n\n${body}\n\n【题目】请匹配该句对应段落：${String(q.stem || '').trim()}`,
        options,
        chapter: '信息匹配', typeLabel: '信息匹配'
      });
    }
  }

  /* 仔细阅读 46–55：Passage 1 / 2 左文右题 */
  const reading = resolveSection(bank, 'reading');
  for (const q of reading.questions) {
    const passage = String(reading.owner.readingPassages?.[String(q.qno)] || '').trim();
    const passNo = q.qno <= 50 ? 1 : 2;
    push(q, {
      stem: `【阅读原文 · ${reading.owner.source} Passage ${passNo}】\n\n${passage}\n\n【题目】${String(q.stem || '').trim()}`,
      options: (q.options || []).map(stripOpt),
      chapter: `仔细阅读·Passage ${passNo}`, typeLabel: '仔细阅读'
    });
  }

  /* 段落汉译英 + 真题写作 → 主观题 */
  if (bank.translation?.prompt) {
    items.push({
      id: 56, type: 'subjective', typeLabel: '段落翻译',
      stem: String(bank.translation.prompt),
      answer: [String(bank.translation.sample || '')],
      explanation: '', source: bank.source, paper: bank.source,
      chapter: '段落汉译英', chapterNo: 5, no: '汉译英'
    });
  }
  if (bank.writing?.prompt) {
    items.push({
      id: 57, type: 'subjective', typeLabel: '真题写作',
      stem: String(bank.writing.prompt),
      answer: [String(bank.writing.sample || '')],
      explanation: '', source: bank.source, paper: bank.source,
      chapter: '真题写作', chapterNo: 6, no: '写作'
    });
  }
  return items;
}

/* ---------- 作文范文：硬换行合并为自然段 ---------- */
const PARA_OPENERS = /^(To begin with|To start with|First and foremost|Firstly|First,|Second,|Secondly|Third,|Finally,|Lastly,|On the one hand|On the other hand|From my perspective|In my view|In my opinion|As far as I am concerned|In conclusion|To sum up|All in all|In a word|In short|Therefore,|Thus,|Hence,|Accordingly,|Consequently,|As is|Simple as|Taking all|There is no denying|When it comes to|Nowadays|In recent years|Recently,|I am writing|I believe|It is high time|Only by|Only when|Dear |Yours |Thank you|Notice\b)/;

function sampleParagraphs(sample) {
  const lines = String(sample || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const maxLen = Math.max(...lines.map(l => l.length));
  const endsSentence = l => /[.!?]["'”’]?$/.test(l);
  const paras = [];
  let cur = [];
  for (let i = 0; i < lines.length; i++) {
    const prev = lines[i - 1];
    const shortPrev = prev && endsSentence(prev) && prev.length < maxLen * 0.78;
    const openerHere = prev && endsSentence(prev) && PARA_OPENERS.test(lines[i]);
    if (cur.length && (shortPrev || openerHere)) { paras.push(cur.join(' ')); cur = []; }
    cur.push(lines[i]);
  }
  if (cur.length) paras.push(cur.join(' '));
  return paras;
}

/* 高频高分连接词 / 句型词典：自动抽取用于一键挖空背诵 */
const HIGHLIGHT_DICT = [
  'In recent years', 'Nowadays', 'As is vividly shown', 'As is vividly illustrated', 'As is strikingly contrasted',
  'There is no denying that', 'When it comes to', 'With the development of', 'With the rapid development',
  'play a vital role', 'play an important role', 'plays a key role', 'attach great importance to',
  'gained tremendous popularity', 'an indispensable part of', 'a double-edged sword', 'broaden our horizons',
  'To begin with', 'To start with', 'First and foremost', 'For one thing', 'For another',
  'In addition', 'Moreover', 'Furthermore', 'What is more', "What's more", 'Besides', 'Last but not least',
  'On the one hand', 'On the other hand', 'By contrast', 'In contrast', 'On the contrary',
  'However', 'Nevertheless', 'Admittedly', 'Worse still', 'Even worse',
  'As a result', 'As a consequence', 'Therefore', 'Thus', 'Hence', 'Accordingly', 'Consequently',
  'account for', 'contribute to', 'lead to', 'result in', 'give rise to', 'stem from',
  'A number of factors', 'Several factors', 'can account for', 'The reasons are as follows',
  'From my perspective', 'In my view', 'In my opinion', 'As far as I am concerned', 'I am convinced that',
  'I believe', 'I suggest that', 'It is advisable to', 'It is high time', 'we may safely predict',
  'Taking all these factors into consideration', 'Taking everything into consideration',
  'In conclusion', 'To sum up', 'All in all', 'In a word', 'In short', 'In summary',
  'Only by', 'Only when', 'Only in this way', 'not only', 'but also', 'rather than', 'instead of',
  'provided that', 'as long as', 'so that', 'in order to', 'due to', 'owing to', 'thanks to',
  'have a profound impact', 'exert a far-reaching influence', 'keep pace with', 'make the most of',
  'tear themselves away', 'be absorbed in', 'be glued to', 'indulge in', 'be addicted to',
  'equip ourselves with', 'cultivate a constructive mindset', 'a stepping stone to', 'fortune favors the prepared mind',
  'I am writing to', 'I would appreciate it if', 'take my application into consideration', 'I am looking forward to',
  'Thank you for', 'Yours sincerely', 'make a difference', 'spare no effort', 'devote ourselves to',
  'raise awareness of', 'strike a balance', 'top priority', 'golden opportunity', 'sustainable development'
];

function extractHighlights(text) {
  const found = new Map();
  const add = s => {
    const t = String(s).trim().replace(/[,，]$/, '');
    if (t.length >= 4 && t.split(/\s+/).length <= 8) found.set(t.toLowerCase(), t);
  };
  for (const phrase of HIGHLIGHT_DICT) {
    const m = text.match(new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
    if (m) add(m[0]);
  }
  /* 句首连接词 / 介词短语（限定功能词开头 + 逗号收束）：To begin with, / From my perspective, … */
  const OPENER_WORDS = 'To|In|On|As|From|With|For|By|At|Under|Given|Despite|However|Therefore|Thus|Hence|Moreover|Furthermore|Nevertheless|Nonetheless|Admittedly|Accordingly|Consequently|Meanwhile|Besides|Overall|Ultimately|First|Firstly|Second|Secondly|Third|Finally|Lastly|Nowadays|Recently|Personally|Generally|Obviously|Clearly|Fortunately|Unfortunately|Interestingly|Importantly|Surprisingly|Similarly|Likewise|Indeed|Undoubtedly|Taking|Compared|Based|According|Regardless|Apart|Aside|Instead|Thanks|Due|Owing|What|When|While|Although|Though|If|Unless|Once|Since|Because|After|Before|Until|Simple|Dear|Yours|Thank|Notice|All|Only|Not|Never|Hardly|So|Such|It|There|I|We|My|Our|You|Your|Most|More|Another|Last|Worse|Even|Believe|Needless';
  for (const m of text.matchAll(new RegExp(`(?:^|[.!?]\\s+)((?:${OPENER_WORDS})(?:\\s+[A-Za-z'’-]+){1,7}),`, 'g'))) add(m[1]);
  /* 句中高频连接副词与对比结构 */
  const MID = /\b(?:however|therefore|moreover|furthermore|nevertheless|nonetheless|admittedly|meanwhile|besides|accordingly|consequently|ultimately|overall|similarly|likewise|indeed|undoubtedly|obviously|clearly|personally|fortunately|unfortunately|conversely|instead|otherwise|rather than|instead of|as well as|along with|together with|apart from|aside from|regardless of|in terms of|with regard to|not only|but also|so that|in order to|as long as|provided that|even if|even though|now that|in case|for instance|for example|such as|that is|in other words|on the contrary|by contrast|in contrast|as a result|as a consequence|in addition|in conclusion|to sum up|all in all|in a word|in short|last but not least|what is more|worse still|even worse|believe it or not|needless to say|it goes without saying|there is no doubt|it is widely acknowledged|it is universally acknowledged|play a pivotal role|play a crucial role|have a profound impact|exert a far-reaching influence|attach great importance|spare no effort|make the most of|keep pace with|strike a balance|broaden our horizons|enrich our knowledge|enhance our ability|cultivate our interest|stimulate our motivation|arouse our enthusiasm|pose a threat|give priority to|take advantage of|make full use of|pay attention to|take into account|take into consideration|cope with|deal with|live up to|look forward to|be supposed to|be expected to|be likely to|be willing to|be eager to|be reluctant to|tend to|aim to|seek to|strive to|manage to|fail to|enable us to|allow us to|encourage us to|remind us to)\b/gi;
  for (const m of text.matchAll(MID)) add(m[0]);
  /* 应用文（新闻 / 启事 / 书信）连接词少：兜底抽取句首 3–5 词高分句型 */
  if (found.size < 3) {
    const START = /^(I|We|It|There|This|That|These|Those|The|More|Last|Next|First|Second|Third|Finally|To|In|As|When|If|While|Although|Since|Because|After|Before|Until|Once|Are|Do|Does|Did|Have|Has|Had|Will|Would|Could|Should|May|Might|Can|My|Our|Your|His|Her|Their|Its|All|Only|Not|Never|Here|Now|Then|Today|Yesterday|Tomorrow|Recently|Currently|Personally|Honestly|Frankly|Fortunately|Unfortunately|Surprisingly|Interestingly|Importantly|Overall|Generally|Obviously|Clearly|Indeed|Undoubtedly|Admittedly|However|Therefore|Moreover|Furthermore|Nevertheless|Meanwhile|Besides|Accordingly|Consequently|Ultimately|Similarly|Likewise|Conversely|Instead|Otherwise|Thus|Hence)\b/;
    for (const m of text.matchAll(/(?:^|[.!?]\s+)([A-Z][A-Za-z'’-]*(?:\s+[A-Za-z'’-]+){2,4})(?=[\s,.])/g)) {
      if (found.size >= 6) break;
      const cand = m[1].toLowerCase();
      if ([...found.keys()].some(k => k.includes(cand) || cand.includes(k))) continue;
      if (START.test(m[1])) add(m[1]);
    }
  }
  return [...found.values()].sort((a, b) => b.length - a.length).slice(0, 24);
}

/* ---------- 生成 ---------- */
mkdirSync(OUT_DIR, { recursive: true });
const index = [];
const essays = [];
let totalQuestions = 0;

const sorted = [...banks.values()].sort((a, b) => {
  const [ya, ma, na] = a.id.split('-').map(Number);
  const [yb, mb, nb] = b.id.split('-').map(Number);
  return yb - ya || mb - ma || na - nb;
});

for (const bank of sorted) {
  const archiveId = 'cet4-' + bank.id;
  const [year, term, setNo] = bank.id.split('-').map(Number);
  const items = buildQuestions(bank);
  const raw = { name: bank.source, description: `${bank.source} · 全卷 ${items.length} 题（含听力 / 选词填空 / 信息匹配 / 仔细阅读 / 段落翻译 / 真题写作）`, questions: items };
  const { questions, errors } = normalizeBank(raw, archiveId, bank.source);
  if (errors.length) throw new Error(`${archiveId} 归一化失败 ${errors.length} 条：${errors[0]}`);
  if (questions.length !== items.length) throw new Error(`${archiveId} 题数不一致 ${questions.length}/${items.length}`);
  writeFileSync(OUT_DIR + archiveId + '.json', JSON.stringify(raw));
  totalQuestions += questions.length;

  const count = t => items.filter(q => q.typeLabel === t).length;
  index.push({
    id: archiveId, source: bank.source, year, term, setNo,
    questionCount: items.length,
    readingCount: count('仔细阅读'), clozeCount: count('选词填空'),
    matchCount: count('信息匹配'), listeningCount: count('听力理解'),
    hasTranslation: !!bank.translation?.prompt, hasWriting: !!bank.writing?.prompt
  });

  if (bank.writing?.prompt && bank.writing?.sample) {
    const paragraphs = sampleParagraphs(bank.writing.sample);
    essays.push({
      id: archiveId, year, source: bank.source, level: 'CET-4 真题',
      title: bank.source.replace('真题', '真题作文'),
      prompt: String(bank.writing.prompt),
      paragraphs,
      highlights: extractHighlights(paragraphs.join(' '))
    });
  }
}

writeFileSync(OUT_DIR + 'index.json', JSON.stringify(index));
writeFileSync(ESSAY_OUT, JSON.stringify(essays));

const sizes = sorted.map(b => readFileSync(OUT_DIR + 'cet4-' + b.id + '.json').length);
console.log(`✓ 76 套真题 → ${OUT_DIR}`);
console.log(`  总题数 ${totalQuestions} · 单卷 ${(Math.min(...sizes) / 1024).toFixed(1)}–${(Math.max(...sizes) / 1024).toFixed(1)} KB · index ${(readFileSync(OUT_DIR + 'index.json').length / 1024).toFixed(1)} KB`);
console.log(`✓ ${essays.length} 篇真题作文 → ${ESSAY_OUT}（平均 ${Math.round(essays.reduce((s, e) => s + e.paragraphs.length, 0) / essays.length)} 段 / 篇 · 平均 ${Math.round(essays.reduce((s, e) => s + e.highlights.length, 0) / essays.length)} 个挖空点）`);
const noHl = essays.filter(e => !e.highlights.length);
if (noHl.length) console.log('⚠ 无挖空点：', noHl.map(e => e.id).join(', '));