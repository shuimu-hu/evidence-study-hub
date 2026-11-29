import { el, safeLink } from '../../src/dom.js';
import { buildLocalCourseNote, courseSynthesisLimits, formatTs } from '../../src/course-ingest.js';
import { renderMindmap as renderConceptMindmap } from './concept-canvas.js';
import * as store from './tutor-store.js';

const COURSE_STYLES = [
  { value: 'exam', label: '期末速通', hint: '高频考点、必背结论、易错边界与做题套路' },
  { value: 'academic', label: '学术严谨', hint: '定义前提、推导链条、符号规范与定理条件' },
  { value: 'concise', label: '考点公式', hint: '极简条目、核心公式与对比结论' },
  { value: 'intuitive', label: '通俗直觉', hint: '精准类比、几何物理直觉与设计动机' },
];
const STOP_WORDS = new Set(['我们', '你们', '他们', '这个', '那个', '什么', '为什么', '怎么', '如何', '是否', '可以', '一个', '以及', '因为', '所以', '如果', '就是', '不是', '进行', '通过', '课程', '内容', '问题', '解释', '一下', '请问']);
const BVID_RE = /^BV[0-9A-Za-z]{10}$/;
const MINDMAP_MATH_COMMANDS = {
  to: '→', rightarrow: '→', Rightarrow: '⇒',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈',
  infty: '∞', cdot: '·', times: '×', pm: '±', int: '∫', sum: '∑',
  partial: '∂', nabla: '∇', lim: 'lim',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ',
  lambda: 'λ', pi: 'π', sigma: 'σ', phi: 'φ', omega: 'ω', Delta: 'Δ', Gamma: 'Γ',
  quad: ' ', qquad: ' ', left: '', right: '',
};

export function formatMindmapMathLabel(text) {
  return String(text ?? '')
    .replace(/\$\$?/g, '')
    .replaceAll('\\(', '')
    .replaceAll('\\)', '')
    .replaceAll('\\[', '')
    .replaceAll('\\]', '')
    .replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, numerator, denominator) => `(${numerator})/(${denominator})`)
    .replace(/\\([A-Za-z]+)/g, (_, command) => MINDMAP_MATH_COMMANDS[command] ?? command)
    .replace(/\\[,;:!]/g, ' ')
    .replace(/\^\s*\{?([23])\}?/g, (_, exponent) => exponent === '2' ? '²' : '³')
    .replace(/\\/g, '')
    .replace(/\{\s*\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function button(text, className, onClick) {
  const node = el('button', text, className);
  node.type = 'button';
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

function appendRichText(container, text) {
  const parts = String(text || '').split(/(\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('**') && part.endsWith('**')) container.append(el('strong', part.slice(2, -2)));
    else container.append(document.createTextNode(part));
  }
}

function richParagraph(text, className = '') {
  const node = el('p', undefined, className);
  appendRichText(node, text);
  return node;
}

function paintMath(container) {
  if (!window.katex || !window.renderMathInElement) return;
  window.renderMathInElement(container, {
    delimiters: [
      { left: '$$', right: '$$', display: true },
      { left: '\\[', right: '\\]', display: true },
      { left: '$', right: '$', display: false },
      { left: '\\(', right: '\\)', display: false },
    ],
    throwOnError: false,
    strict: 'ignore',
    trust: false,
  });
}

export function tokenizeCourseText(value) {
  const text = String(value || '').toLowerCase().replace(/\b\d{1,3}:\d{2}(?::\d{2})?\b/g, ' ');
  const tokens = [];
  for (const word of text.match(/[a-z0-9_]+(?:[.-][a-z0-9_]+)*/g) || []) {
    if (word.length > 1 && !STOP_WORDS.has(word)) tokens.push(word);
  }
  for (const sequence of text.match(/[\p{Script=Han}]+/gu) || []) {
    if (sequence.length === 1) {
      if (!STOP_WORDS.has(sequence)) tokens.push(sequence);
    } else if (sequence.length === 2) {
      if (!STOP_WORDS.has(sequence)) tokens.push(sequence);
    } else {
      if (sequence.length <= 8 && !STOP_WORDS.has(sequence)) tokens.push(sequence);
      for (let index = 0; index < sequence.length - 1; index++) {
        const gram = sequence.slice(index, index + 2);
        if (!STOP_WORDS.has(gram)) tokens.push(gram);
      }
    }
  }
  return tokens;
}

function inferSourceKind(source, note) {
  if (['outline', 'subtitle', 'courseware', 'legacy'].includes(source?.sourceKind)) return source.sourceKind;
  if (note?.sourceMode === 'outline') return 'outline';
  const text = String(source?.text || source?.rawExcerpt || '');
  return /分P序号：|分P标题：/.test(text) && /分P时长：/.test(text) ? 'outline' : 'legacy';
}

function sourceHasTime(source, note) {
  return inferSourceKind(source, note) !== 'outline' && source?.hasTime !== false;
}

function sameSource(left, right, note) {
  if (left.sectionIds?.some(id => right.sectionIds?.includes(id))) return true;
  if (left.rawExcerpt && right.rawExcerpt && left.rawExcerpt === right.rawExcerpt) return true;
  return Number(left.page) === Number(right.page)
    && inferSourceKind(left, note) === inferSourceKind(right, note)
    && Number(left.startSec) === Number(right.startSec);
}

function mergeBySource(localItems, modelItems, note, merge, key, matches = sameSource) {
  const remaining = [...modelItems];
  const merged = localItems.map(local => {
    const index = remaining.findIndex(model => matches(local, model, note));
    if (index < 0) return local;
    return merge(local, remaining.splice(index, 1)[0]);
  });
  return merged.concat(remaining.map((item, index) => ({
    ...item,
    id: item.id || `model-${key}-${index + 1}`,
    ...(key === 'chapter' ? { aiSynthesized: true } : {}),
  })));
}

export function courseSynthesisPageGroups(note) {
  const values = note?.sourceMode === 'outline'
    ? (note.pages || []).map(page => page.page)
    : [...(note.sections || []), ...(note.chapters || []), ...(note.pages || [])].map(source => source.page);
  const pages = [...new Set(values.map(Number).filter(page => Number.isInteger(page) && page > 0))];
  if (!pages.length) return [[]];
  const groups = [];
  for (let index = 0; index < pages.length; index += 3) groups.push(pages.slice(index, index + 3));
  return groups;
}

function synthesisPageLabel(pages) {
  if (!pages.length) return '全部材料';
  return pages.length === 1 ? `P${pages[0]}` : `P${pages[0]}–P${pages.at(-1)}`;
}

const MINDMAP_PLACEHOLDER_RE = /本集主题：|所属课程：|课程简介：|研学指引：/;

function isAiChapter(chapter) {
  return chapter?.aiSynthesized === true || chapter?.source === 'model'
    || (chapter?.keyPoints || []).some(point => !MINDMAP_PLACEHOLDER_RE.test(String(point || '')))
    || (chapter?.formulas || []).length > 0 || (chapter?.pitfalls || []).length > 0;
}

function hasMindmapPlaceholder(node) {
  if (!node || typeof node !== 'object') return false;
  if (MINDMAP_PLACEHOLDER_RE.test(`${node.label || ''}\n${node.detail || ''}`)) return true;
  return (node.children || []).some(hasMindmapPlaceholder);
}

function chapterMindmapNode(label, chapter, detail = '') {
  return {
    label: String(label || '').trim(),
    detail: String(detail || '').trim(),
    page: chapter.page,
    startSec: chapter.startSec,
    ts: chapter.ts,
    sourceKind: chapter.sourceKind,
    sourceName: chapter.sourceName,
    hasTime: chapter.hasTime,
    needsPageConfirmation: chapter.needsPageConfirmation,
    chapterId: chapter.id,
    children: [],
  };
}

function buildChapterMindmapBranch(chapter) {
  const points = (chapter.keyPoints || []).filter(point => typeof point === 'string' && point.trim() && !MINDMAP_PLACEHOLDER_RE.test(point)).slice(0, 3);
  const details = [
    ...(chapter.formulas || []).map(formula => ({ label: formula.name || '公式', detail: formula.expr || '' })),
    ...(chapter.pitfalls || []).map(pitfall => ({ label: '易错边界', detail: pitfall })),
  ].filter(item => item.label || item.detail);
  const groups = [];
  if (points.length) groups.push({ label: '核心要点', items: points.map(point => ({ label: point, detail: point })) });
  if (details.length) groups.push({ label: '公式与易错边界', items: details });
  if (!groups.length) groups.push({ label: '核心概念', items: [{ label: chapter.title || '本章主题', detail: '' }] });
  const branch = chapterMindmapNode(chapter.title, chapter, points[0] || details[0]?.detail || '');
  branch.children = groups.map(group => {
    const node = chapterMindmapNode(group.label, chapter);
    node.children = group.items.map(item => chapterMindmapNode(item.label, chapter, item.detail));
    return node;
  });
  return branch;
}

function mergeCourseMindmapBranches(note, chapters, branches) {
  const remaining = (branches || []).filter(branch => branch && typeof branch === 'object');
  return chapters.map(chapter => {
    const matches = branch => {
      if (sameSource(branch, chapter, note)) return true;
      return Number(branch.page) === Number(chapter.page)
        && inferSourceKind(branch, note) === inferSourceKind(chapter, note)
        && (branch.startSec === undefined || chapter.startSec === undefined || Number(branch.startSec) === Number(chapter.startSec));
    };
    const candidates = remaining.map((branch, index) => ({ branch, index })).filter(item => matches(item.branch));
    const selected = (isAiChapter(chapter) && candidates.find(item => !hasMindmapPlaceholder(item.branch))) || candidates[0];
    if (selected) remaining.splice(selected.index, 1);
    if (isAiChapter(chapter) && (!selected || hasMindmapPlaceholder(selected.branch))) return buildChapterMindmapBranch(chapter);
    return selected?.branch || buildChapterMindmapBranch(chapter);
  });
}

function courseMindmapTopic(title) {
  return String(title || '网课研学').trim().slice(0, 28) || '网课研学';
}

function courseMindmapForRender(note) {
  return {
    ...(note.mindmap || {}),
    topic: courseMindmapTopic(note.title || note.mindmap?.topic),
    branches: mergeCourseMindmapBranches(note, note.chapters || [], note.mindmap?.branches || []),
  };
}

function courseMindmapDisplayData(mindmap) {
  const formatNode = node => ({
    ...node,
    sourceLabel: node.label,
    sourceDetail: node.detail,
    label: formatMindmapMathLabel(node.label),
    detail: formatMindmapMathLabel(node.detail),
    children: (node.children || []).map(formatNode),
  });
  return {
    ...mindmap,
    topic: formatMindmapMathLabel(mindmap.topic),
    branches: (mindmap.branches || []).map(formatNode),
  };
}

function fullCourseSummary(chapters) {
  const overview = chapters.map(chapter => {
    const point = (chapter.keyPoints || []).find(item => !MINDMAP_PLACEHOLDER_RE.test(String(item || '')));
    const theme = String(point || chapter.title || '未命名章节').trim();
    return `${chapter.page ? `P${chapter.page} ` : ''}${chapter.title || '未命名章节'}${point ? `：${theme}` : ''}`;
  }).join('；');
  return `全课共 ${chapters.length} 章，按分P梳理核心知识：${overview}`.slice(0, 900);
}

export function mergeSynthesizedCourseNote(localNote, modelNote) {
  const annotations = { ...(localNote.annotations || {}) };
  const chapters = mergeBySource(localNote.chapters || [], modelNote.chapters || [], localNote, (local, model) => ({
    ...model,
    aiSynthesized: true,
    id: local.id,
    page: local.page,
    startSec: local.startSec,
    ts: local.ts,
    sourceKind: local.sourceKind,
    sourceName: local.sourceName,
    hasTime: local.hasTime,
    needsPageConfirmation: local.needsPageConfirmation,
    sectionIds: local.sectionIds,
    sectionIndexes: local.sectionIndexes,
    durationSec: local.durationSec,
    durationLabel: local.durationLabel,
    rawExcerpt: local.rawExcerpt,
  }), 'chapter');
  for (const oldChapter of localNote.chapters || []) {
    if (annotations[oldChapter.id] === undefined) continue;
    const target = chapters.find(chapter => chapter.id === oldChapter.id || sameSource(chapter, oldChapter, localNote));
    if (target) annotations[target.id] = annotations[oldChapter.id];
  }
  const omittedPoints = chapters.filter(chapter => chapter.aiSynthesized !== true && chapter.source !== 'model')
    .flatMap(chapter => chapter.keyPoints || []);
  const realTakeaways = value => (Array.isArray(value) ? value : []).filter(item => typeof item === 'string' && item.trim() && !/^P\d+\s*·/.test(item.trim()));
  const localPoints = new Set(localNote.takeawaysSource ? [] : omittedPoints.map(point => String(point).trim()));
  const previousTakeaways = localNote.source === 'model' && localNote.takeawaysSource !== 'local' ? realTakeaways(localNote.takeaways) : [];
  const aiTakeaways = previousTakeaways.filter(item => !localPoints.has(item.trim()))
    .concat(realTakeaways(modelNote.takeaways));
  const takeaways = [...new Set(aiTakeaways.length
    ? aiTakeaways
    : [...(localNote.takeaways || []), ...omittedPoints])].slice(0, 8);
  const branches = mergeCourseMindmapBranches(localNote, chapters, [
    ...(localNote.mindmap?.branches || []),
    ...(modelNote.mindmap?.branches || []),
  ]);
  const glossary = mergeBySource(localNote.glossary || [], modelNote.glossary || [], localNote, (local, model) => ({ ...model, term: local.term }), 'term', (local, model) => local.term === model.term && Number(local.page) === Number(model.page));
  const reviewCards = mergeBySource(localNote.reviewCards || [], modelNote.reviewCards || [], localNote, (local, model) => ({ ...model, title: local.title }), 'card', (local, model) => local.title === model.title && local.front === model.front && Number(local.page) === Number(model.page));
  const suggestedQuestions = mergeBySource(localNote.suggestedQuestions || [], modelNote.suggestedQuestions || [], localNote, (local, model) => ({ ...model, q: local.q }), 'question', (local, model) => local.q === model.q && Number(local.page) === Number(model.page));
  const previousSummary = localNote.source === 'model' ? String(localNote.summary || '') : '';
  const completedBatch = Number(modelNote.batchTotal) > 1 && Number(modelNote.batchIndex) === Number(modelNote.batchTotal)
    && chapters.length > 0 && chapters.every(isAiChapter);
  const summary = completedBatch || /前\s*[一二三四五六七八九十百\d]+\s*[讲章]|前几|本批|批次|第[一二三四五六七八九十百\d]+\s*批|只精编|仅覆盖/.test(previousSummary)
    ? fullCourseSummary(chapters)
    : (previousSummary || modelNote.summary || localNote.summary);
  return {
    ...localNote,
    ...modelNote,
    title: localNote.title,
    owner: localNote.owner,
    bvid: localNote.bvid,
    url: localNote.url,
    pages: localNote.pages,
    sections: localNote.sections,
    materials: localNote.materials || [],
    summary,
    takeaways,
    takeawaysSource: aiTakeaways.length ? 'model' : 'local',
    chapters,
    annotations,
    mindmap: { ...(localNote.mindmap || {}), ...(modelNote.mindmap || {}), topic: courseMindmapTopic(localNote.title || modelNote.title), branches },
    glossary,
    reviewCards,
    suggestedQuestions,
    qa: localNote.qa || [],
    source: 'model',
    createdAt: localNote.createdAt,
  };
}

function relatedChapter(note, section) {
  const chapters = Array.isArray(note.chapters) ? note.chapters : [];
  return chapters.find(chapter => chapter.sectionIds?.includes(section.id))
    || chapters.find(chapter => Number(chapter.page) === Number(section.page) && inferSourceKind(chapter, note) === inferSourceKind(section, note)
      && section.startSec >= Number(chapter.startSec || 0));
}

export function buildCourseSearchIndex(note) {
  const sections = (Array.isArray(note?.sections) && note.sections.length
    ? note.sections
    : (Array.isArray(note?.chapters) ? note.chapters.map(chapter => ({
      id: chapter.sectionIds?.[0] || chapter.id,
      startSec: chapter.startSec || 0,
      ts: chapter.ts || '00:00',
      heading: chapter.title || '课程原文',
      text: chapter.rawExcerpt || '',
      page: chapter.page,
      sourceKind: chapter.sourceKind,
      sourceName: chapter.sourceName,
      hasTime: chapter.hasTime,
      needsPageConfirmation: chapter.needsPageConfirmation,
      jumpUrl: chapter.jumpUrl,
    })) : [])).map(section => ({ ...section, sourceKind: inferSourceKind(section, note) }));
  const chunks = sections.filter(section => section && String(section.text || '').trim() && section.sourceKind !== 'outline').map((section, index) => {
    const chapter = relatedChapter(note, section);
    const glossary = (Array.isArray(note?.glossary) ? note.glossary : []).filter(item => Number(item.startSec) === Number(section.startSec) && (!item.page || !section.page || Number(item.page) === Number(section.page)));
    const enrichment = [
      chapter?.keyPoints?.join(' '),
      chapter?.formulas?.map(item => `${item.name} ${item.expr}`).join(' '),
      chapter?.pitfalls?.join(' '),
      note?.annotations?.[chapter?.id] || '',
      ...glossary.map(item => `${item.term} ${item.definition}`),
    ].filter(Boolean).join(' ');
    const searchText = `${section.heading || ''} ${section.text || ''} ${enrichment}`;
    return {
      id: section.id || `course-section-${index + 1}`,
      index,
      startSec: Math.max(0, Number(section.startSec) || 0),
      ts: section.ts || formatTs(section.startSec || 0),
      heading: String(section.heading || `第 ${index + 1} 段`).slice(0, 120),
      text: String(section.text || '').trim(),
      page: section.page || null,
      chapterId: chapter?.id || '',
      sourceKind: section.sourceKind,
      sourceName: section.sourceName || (section.sourceKind === 'outline' ? 'B 站公开分P目录' : '旧版课程材料'),
      hasTime: sourceHasTime(section, note) && !section.needsPageConfirmation,
      needsPageConfirmation: !!section.needsPageConfirmation || (!section.page && (note.pages?.length || 0) > 1),
      jumpUrl: section.needsPageConfirmation ? '' : (section.jumpUrl || (section.page && sourceHasTime(section, note) ? courseJumpUrl(note, section.startSec, section.page) : '')),
      tokens: tokenizeCourseText(searchText),
    };
  });
  const df = new Map();
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.tokens.length;
    for (const token of new Set(chunk.tokens)) df.set(token, (df.get(token) || 0) + 1);
  }
  return { chunks, df, avgLength: chunks.length ? totalLength / chunks.length : 1, size: chunks.length };
}

export function searchCourseEvidence(index, query, topK = 4) {
  const terms = [...new Set(tokenizeCourseText(query))];
  if (!index?.chunks?.length || !terms.length) return [];
  const k1 = 1.5;
  const b = 0.75;
  const ranked = index.chunks.map(chunk => {
    const frequencies = new Map();
    for (const token of chunk.tokens) frequencies.set(token, (frequencies.get(token) || 0) + 1);
    let score = 0;
    for (const term of terms) {
      const tf = frequencies.get(term) || 0;
      if (!tf) continue;
      const documentFrequency = index.df.get(term) || 0;
      const idf = Math.log(1 + (index.size - documentFrequency + 0.5) / (documentFrequency + 0.5));
      const denominator = tf + k1 * (1 - b + b * chunk.tokens.length / (index.avgLength || 1));
      score += idf * (tf * (k1 + 1) / denominator);
    }
    return { chunk, score };
  }).filter(item => item.score > 0).sort((a, bScore) => bScore.score - a.score || a.chunk.startSec - bScore.chunk.startSec).slice(0, Math.max(1, Math.min(8, topK)));
  return ranked.map((item, index) => ({
    ...item.chunk,
    score: Number(item.score.toFixed(4)),
    ref: `P${index + 1}`,
  }));
}

export function searchAiCourseChapters(note, query, topK = 3) {
  if (note?.sourceMode !== 'outline') return [];
  const chunks = (note.chapters || []).filter(isAiChapter).map((chapter, index) => {
    const points = (chapter.keyPoints || []).filter(point => !MINDMAP_PLACEHOLDER_RE.test(String(point || '')));
    const formulas = (chapter.formulas || []).map(formula => `${formula.name || '公式'}：${formula.expr || ''}`);
    const pitfalls = chapter.pitfalls || [];
    const text = [
      `AI 精编讲义（非原视频逐字稿）· P${chapter.page || index + 1}`,
      `章节：${chapter.title || ''}`,
      ...points,
      ...formulas,
      ...pitfalls.map(pitfall => `易错点：${pitfall}`),
    ].filter(Boolean).join('\n');
    return {
      id: chapter.id,
      index,
      startSec: Number(chapter.startSec) || 0,
      ts: chapter.ts || '',
      heading: String(chapter.title || `P${chapter.page || index + 1} 精编讲义`),
      text,
      page: chapter.page || null,
      chapterId: chapter.id,
      sourceKind: 'outline',
      sourceName: 'AI 预习讲义',
      hasTime: false,
      needsPageConfirmation: false,
      jumpUrl: '',
      evidenceKind: 'ai-note',
      tokens: tokenizeCourseText(text),
    };
  }).filter(chunk => chunk.text.trim());
  const df = new Map();
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.tokens.length;
    for (const token of new Set(chunk.tokens)) df.set(token, (df.get(token) || 0) + 1);
  }
  return searchCourseEvidence({ chunks, df, avgLength: chunks.length ? totalLength / chunks.length : 1, size: chunks.length }, query, topK)
    .map(hit => ({ ...hit, ref: `P${hit.page || hit.index + 1}` }));
}

export function buildLocalEvidenceAnswer(question, hits) {
  if (!hits.length) return '课程原文中没有检索到足够直接的依据。请换一个更具体的术语，或从精编讲义中选择时间戳回看上下文。';
  const queryTerms = new Set(tokenizeCourseText(question));
  const candidates = hits.flatMap(hit => String(hit.text).split(/(?<=[。！？!?；;])/).map(sentence => sentence.trim()).filter(Boolean).map(sentence => {
    const terms = new Set(tokenizeCourseText(sentence));
    let overlap = 0;
    for (const term of queryTerms) if (terms.has(term)) overlap++;
    return { sentence, overlap, hit };
  })).sort((a, b) => b.overlap - a.overlap || a.hit.startSec - b.hit.startSec);
  const selected = candidates.filter(item => item.overlap > 0).slice(0, 2);
  if (!selected.length) selected.push(...candidates.slice(0, 2));
  const lines = selected.map(item => `[${item.hit.ref}] ${item.sentence}`);
  return `以下结论仅摘录自检索到的课程原文：\n\n${lines.join('\n\n')}\n\n可点开对应时间戳核对完整上下文；若原文没有直接回答，请继续查看相邻段落。`;
}

export function buildAiEvidenceAnswer(hits, modelConfigured = false) {
  if (!hits.length) return '基于 AI 预习讲义回答（未核对逐字稿）\n\n当前精编章节中没有检索到足够相关的要点。请换用更具体的知识点名称，或配置模型后继续提问。';
  return `基于 AI 预习讲义回答（未核对逐字稿）\n\n${hits.map(hit => `[${hit.ref}] ${hit.text}`).join('\n\n')}${modelConfigured ? '' : '\n\n以上内容来自 AI 精编讲义，不是原视频逐字稿；可配置模型获得连贯推导，或补充字幕/课件升级为逐字时间戳溯源。'}`;
}

function courseJumpUrl(note, startSec, page) {
  if (!BVID_RE.test(String(note?.bvid || ''))) return '';
  const targetPage = Number(page || note?.pages?.[0]?.page) || 1;
  return `https://www.bilibili.com/video/${note.bvid}?p=${targetPage}&t=${Math.max(0, Math.floor(Number(startSec) || 0))}`;
}

function pageSourceLabel(note, source) {
  const targetPage = Number(source?.page || note?.pages?.[0]?.page) || 1;
  const kind = inferSourceKind(source, note);
  if (kind === 'outline') return `P${targetPage} · 查看分P目录`;
  return kind === 'courseware' || source?.hasTime === false
    ? `P${targetPage} · 课件正文`
    : `P${targetPage} · 查看分P目录`;
}

function pageNode(note, page, label, source) {
  const targetPage = Number(page || note?.pages?.[0]?.page) || 1;
  const text = label || pageSourceLabel(note, { ...source, page: targetPage });
  const kind = inferSourceKind(source, note);
  const url = kind === 'outline' || source?.hasTime === false
    ? (BVID_RE.test(String(note?.bvid || '')) ? `https://www.bilibili.com/video/${note.bvid}?p=${targetPage}` : '')
    : courseJumpUrl(note, 0, targetPage);
  return safeLink(url, text, 'course-ws-page-link');
}

function outlineChapterTitle(value) {
  return String(value || '').replace(/^P\d+\s*[·•:：-]?\s*/, '').trim();
}

function timestampNode(note, startSec, ts, className = '', page, options = {}) {
  const targetPage = Number(page || note?.pages?.[0]?.page) || 1;
  if (options.needsPageConfirmation || (!page && (note.pages?.length || 0) > 1)) return el('span', '需确认分P', className);
  if (inferSourceKind(options, note) === 'outline' || options.hasTime === false) return pageNode(note, targetPage, pageSourceLabel(note, { ...options, page: targetPage }), options);
  const label = ts || formatTs(startSec);
  const link = safeLink(courseJumpUrl(note, startSec, targetPage), label, className);
  return link || el('span', label, className);
}

function readCourseSse(stream, onDelta) {
  return new Promise((resolve, reject) => {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let done = null;
    const consume = block => {
      let event = 'message';
      let data = '';
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!data || data === '[DONE]') return;
      let parsed;
      try { parsed = JSON.parse(data); } catch { return; }
      if (event === 'done') done = parsed;
      else if (event === 'error') reject(new Error(typeof parsed.error === 'string' ? parsed.error : '模型问答中断'));
      else if (event === 'delta' && typeof parsed.text === 'string') onDelta(parsed.text);
    };
    const pump = async () => {
      try {
        for (;;) {
          const { value, done: finished } = await reader.read();
          buffer += decoder.decode(value || new Uint8Array(), { stream: !finished });
          let match;
          while ((match = /\r?\n\r?\n/.exec(buffer))) {
            const block = buffer.slice(0, match.index);
            buffer = buffer.slice(match.index + match[0].length);
            consume(block);
          }
          if (finished) break;
        }
        if (buffer.trim()) consume(buffer);
        resolve(done);
      } catch (error) {
        reject(error);
      }
    };
    void pump();
  });
}

function sourceJumpUrl(note, source) {
  if (!BVID_RE.test(String(note?.bvid || '')) || !source?.page || source.needsPageConfirmation) return '';
  const page = Math.max(1, Number(source.page) || 1);
  const kind = inferSourceKind(source, note);
  if (kind === 'outline' || source.hasTime === false) return `https://www.bilibili.com/video/${note.bvid}?p=${page}`;
  return source.jumpUrl || `https://www.bilibili.com/video/${note.bvid}?p=${page}&t=${Math.max(0, Math.floor(Number(source.startSec) || 0))}`;
}

export function buildCourseNoteMarkdown(note) {
  const sourceLabel = source => {
    const kind = inferSourceKind(source, note);
    return kind === 'outline'
      ? (note.source === 'model' && source?.aiSynthesized === true ? 'AI 预习提纲 · 基于分P标题' : '公开分P目录（尚未 AI 精编）')
      : source?.sourceName || (kind === 'courseware' ? '导入课件' : kind === 'legacy' ? '旧版课程材料' : '导入字幕');
  };
  const sourceLink = source => {
    if (source?.needsPageConfirmation) return '分P待确认，不生成精确跳转';
    const kind = inferSourceKind(source, note);
    const label = kind === 'outline' || source?.hasTime === false
      ? pageSourceLabel(note, source)
      : `${source?.page ? `P${source.page} · ` : ''}${source?.ts || '00:00'}`;
    const url = sourceJumpUrl(note, source);
    return url ? `[${label}](${url})` : label;
  };
  const chapters = (note.chapters || []).map(chapter => {
    const kind = inferSourceKind(chapter, note);
    const sections = (note.sections || []).filter(section => chapter.sectionIds?.includes(section.id));
    const raw = sections.length
      ? sections.map(section => `${sourceLink(section)}\n${section.text}`).join('\n\n')
      : `${sourceLink(chapter)}\n${chapter.rawExcerpt || ''}`;
    return [
      `## ${sourceLink(chapter)} ${chapter.title}`,
      `材料来源：${sourceLabel(chapter)}`,
      ...(chapter.keyPoints || []).map(point => `- ${point}`),
      ...(chapter.formulas || []).map(formula => `- **${formula.name}**：${formula.expr}`),
      ...(chapter.pitfalls || []).map(pitfall => `- 易错边界：${pitfall}`),
      ...(note.annotations?.[chapter.id] ? ['', '### 我的批注 / 口诀', '', note.annotations[chapter.id]] : []),
      '',
      '<details>',
      `<summary>${kind === 'outline' ? '分P目录' : kind === 'courseware' ? '课件原文' : '课程原文'}</summary>`,
      '',
      raw,
      '',
      '</details>',
    ].join('\n');
  }).join('\n\n');
  const glossary = (note.glossary || []).map(item => `- **${item.term}** ${sourceLink(item)}：${item.definition}`).join('\n');
  const qa = (note.qa || []).map(item => `### ${item.q}\n\n${item.answer}\n\n依据：\n${(item.refs || []).map(ref => `- [${ref.ref}] ${sourceLink(ref)} · ${sourceLabel(ref)}`).join('\n')}`).join('\n\n');
  return `# ${note.title}\n\n${note.summary}\n\n## 核心结论\n\n${(note.takeaways || []).map(item => `- ${item}`).join('\n')}\n\n${chapters}\n\n## 术语速查\n\n${glossary}\n\n## 循证问答\n\n${qa}\n`.replace(/点击右上角(?:查看|展开|打开)(?:原文|课程原文)/g, '查看原文');
}

export function courseNoteMarkdown(note) {
  const name = String(note.title || '网课讲义').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 80) || '网课讲义';
  downloadText(buildCourseNoteMarkdown(note), `${name}.md`);
}

function downloadText(text, name, type = 'text/markdown;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = el('a');
  link.href = url;
  link.download = name;
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function mountCourseWorkspace(container, session, hooks = {}, uiState = {}) {
  let note = session.courseNote;
  const state = uiState;
  state.tab = ['lecture', 'mindmap', 'evidence', 'review'].includes(state.tab) ? state.tab : 'lecture';
  state.style = note.style || 'exam';
  state.status = state.status || '';
  state.chapterId = state.chapterId || note.chapters?.[0]?.id || '';
  state.qaDraft = state.qaDraft || '';
  state.lectureQuery = state.lectureQuery || '';
  state.flipped = state.flipped || new Set();
  state.mmState = state.mmState || { collapsed: new Set(), zoom: 1 };
  state.activeNode = state.activeNode || null;
  state.current = state.current || null;
  let searchIndex = null;
  let indexSignature = '';
  let requestController = null;
  let mindmapKeyController = null;

  const ensureIndex = () => {
    const signature = `${note.updatedAt || 0}:${note.sections?.length || 0}:${note.style || ''}:${note.sourceMode || 'transcript'}`;
    if (!searchIndex || indexSignature !== signature) {
      searchIndex = buildCourseSearchIndex(note);
      indexSignature = signature;
    }
    return searchIndex;
  };

  const commitNote = (next, status = '') => {
    note = { ...next, autoSynthesize: false, annotations: next.annotations || note.annotations || {}, qa: Array.isArray(next.qa) ? next.qa : (note.qa || []), updatedAt: Date.now() };
    state.note = note;
    state.status = status;
    state.style = note.style || state.style;
    state.chapterId = note.chapters?.some(chapter => chapter.id === state.chapterId) ? state.chapterId : (note.chapters?.[0]?.id || '');
    state.current = null;
    searchIndex = null;
    store.updateSession(session.id, { courseNote: note });
    render();
  };

  const rebuildLocal = style => {
    const local = buildLocalCourseNote({
      meta: { bvid: note.bvid, owner: note.owner, pages: note.pages },
      selectedPages: note.pages,
      title: note.title,
      owner: note.owner,
      sections: note.sections,
      materials: Object.fromEntries((note.materials || []).map(material => [material.page, material])),
      previousNote: note,
      sessionId: session.id,
      style: style || state.style,
      sourceMode: note.sourceMode || 'transcript',
    });
    return { ...local, qa: note.qa || [], createdAt: note.createdAt };
  };

  const locateTimestamp = (startSec, page, chapterId) => {
    const seconds = Number(startSec) || 0;
    const chapters = note.chapters || [];
    const chapter = chapterId ? chapters.find(item => item.id === chapterId) : chapters.reduce((best, item) => Number(item.page) === Number(page) && Math.abs(Number(item.startSec) - seconds) < Math.abs(Number(best?.startSec ?? Infinity) - seconds) ? item : best, chapters[0]);
    if (chapter) state.chapterId = chapter.id;
    state.tab = 'lecture';
    state.lectureQuery = '';
    render();
    const detail = container.querySelector('[data-course-chapter-detail]');
    detail?.classList.add('is-located');
    detail?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const renderHeader = () => {
    const header = el('header', undefined, 'course-ws-header');
    const heading = el('div', undefined, 'course-ws-heading');
    const eyebrow = el('div', undefined, 'course-ws-eyebrow');
    eyebrow.append(el('span', '网课研学工作台'), el('span', note.source === 'model' ? 'AI 精编' : '本地精编', 'course-ws-source'));
    if (note.sourceMode === 'outline') eyebrow.append(el('span', '公开分P目录', 'course-ws-source course-ws-outline-source'));
    const titleRow = el('div', undefined, 'course-ws-title-row');
    titleRow.append(el('h2', note.title || session.title || '网课研学'));
    const source = safeLink(note.url, '打开课程原页', 'course-ws-text-link');
    if (source) titleRow.append(source);
    const meta = el('p', [note.owner, note.bvid, note.pages?.length ? `${note.pages.length} 个分P` : ''].filter(Boolean).join(' · '), 'course-ws-meta');
    heading.append(eyebrow, titleRow, meta, richParagraph(note.summary, 'course-ws-summary'));

    const tools = el('div', undefined, 'course-ws-tools');
    const controls = el('div', undefined, 'course-ws-controls');
    const styleGroup = el('div', undefined, 'course-ws-styles');
    styleGroup.setAttribute('role', 'group');
    styleGroup.setAttribute('aria-label', '讲义精编风格');
    for (const style of COURSE_STYLES) {
      const option = button(style.label, `course-ws-style${state.style === style.value ? ' active' : ''}`, () => {
        if (state.style === style.value && note.source === 'local') return;
        state.style = style.value;
        state.synthesisStatus = '';
        state.synthesisRetry = null;
        commitNote(rebuildLocal(style.value), `已切换为「${style.label}」本地精编；可继续请求 AI 深度重编。`);
      });
      option.title = style.hint;
      option.setAttribute('aria-pressed', String(state.style === style.value));
      styleGroup.append(option);
    }
    const synth = button(state.busy ? 'AI 精编中…' : state.synthesisRetry ? '继续 AI 精编' : 'AI 深度精编', 'course-ws-primary', () => void synthesize());
    synth.disabled = !!state.busy;
    synth.dataset.action = 'course-synthesize';
    const supplement = button('补充字幕或课件', 'course-ws-secondary', () => hooks.onOpenCourseIngest?.(session));
    supplement.dataset.action = 'course-supplement';
    controls.append(styleGroup, supplement, synth);
    tools.append(controls, el('p', '模型配置仅用于本次请求，不写入讲义、会话或离线备份。', 'course-ws-security'));
    if (state.status) tools.append(el('p', state.status, 'course-ws-status'));
    if (note.sourceMode === 'outline') {
      tools.append(el('p', '当前基于公开分P目录生成；配好模型点击「AI 深度精编」可按大纲补全各章知识点与公式，或在导入页补充字幕/课件获取逐字时间戳溯源。', 'course-ws-outline-note'));
    }
    header.append(heading, tools);
    return header;
  };

  const renderTabs = () => {
    const tabs = el('div', undefined, 'course-ws-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const [value, label] of [['lecture', '精编讲义'], ['mindmap', '知识导图'], ['evidence', '循证问答'], ['review', '复习卡']]) {
      const tab = button(label, `course-ws-tab${state.tab === value ? ' active' : ''}`, () => {
        state.tab = value;
        render();
      });
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(state.tab === value));
      tab.dataset.courseTab = value;
      tabs.append(tab);
    }
    return tabs;
  };

  const renderTakeaways = () => {
    const wrap = el('section', undefined, 'course-ws-takeaways');
    wrap.append(el('h3', '核心结论'));
    const list = el('ol');
    for (const takeaway of note.takeaways || []) {
      const item = el('li');
      appendRichText(item, takeaway);
      list.append(item);
    }
    wrap.append(list);
    return wrap;
  };

  const askChapterQuestion = chapter => {
    const aiEvidenceMode = ensureIndex().size === 0 && note.sourceMode === 'outline' && (note.chapters || []).some(isAiChapter);
    const question = aiEvidenceMode
      ? `请结合 AI 精编讲义详细解释「${chapter.title}」的核心原理与易错点。`
      : `请结合课程原文详细解释「${chapter.title}」的核心原理与易错点。`;
    state.qaDraft = question;
    state.tab = 'evidence';
    void askQuestion(question);
  };

  const saveAnnotation = (chapterId, value, status) => {
    note = {
      ...note,
      annotations: { ...(note.annotations || {}), [chapterId]: value },
      updatedAt: Date.now(),
    };
    state.note = note;
    searchIndex = null;
    store.updateSession(session.id, { courseNote: note });
    if (status) status.textContent = value.trim() ? '已自动保存，并纳入检索与导出' : '批注已清空';
  };

  const renderLecture = () => {
    const wrap = el('div', undefined, 'course-ws-lecture');
    const query = state.lectureQuery.trim().toLocaleLowerCase();
    const matches = value => !query || String(value || '').toLocaleLowerCase().includes(query);
    const chapters = (note.chapters || []).filter(chapter => matches([
      chapter.title,
      chapter.ts,
      ...(chapter.keyPoints || []),
      ...(chapter.formulas || []).map(item => `${item.name} ${item.expr}`),
      ...(chapter.pitfalls || []),
      chapter.rawExcerpt,
      note.annotations?.[chapter.id],
    ].join(' ')));
    if (query && !chapters.some(chapter => chapter.id === state.chapterId)) state.chapterId = chapters[0]?.id || '';

    const tools = el('div', undefined, 'course-ws-lecture-tools');
    const searchLabel = el('label', undefined, 'course-ws-search-label');
    searchLabel.append(el('span', '讲义内搜索'), el('input', undefined, 'course-ws-lecture-search'));
    const search = searchLabel.querySelector('input');
    search.type = 'search';
    search.value = state.lectureQuery;
    search.placeholder = '过滤章节与核心要点';
    search.setAttribute('aria-label', '讲义内关键词搜索');
    search.dataset.courseLectureSearch = 'true';
    search.addEventListener('input', () => {
      state.lectureQuery = search.value;
      render();
      requestAnimationFrame(() => {
        const next = container.querySelector('[data-course-lecture-search]');
        next?.focus();
        next?.setSelectionRange(next.value.length, next.value.length);
      });
    });
    const supplement = button('补充字幕或课件', 'course-ws-secondary', () => hooks.onOpenCourseIngest?.(session));
    supplement.dataset.action = 'course-supplement';
    tools.append(searchLabel, supplement, el('span', query ? `匹配 ${chapters.length} 章` : `${note.chapters?.length || 0} 章`, 'course-ws-search-count'));
    wrap.append(tools);

    const body = el('div', undefined, 'course-ws-lecture-body');
    const rail = el('nav', undefined, 'course-ws-chapter-rail');
    rail.setAttribute('aria-label', '讲义章节');
    for (const chapter of chapters) {
      const item = button('', `course-ws-chapter${state.chapterId === chapter.id ? ' active' : ''}`, () => {
        state.chapterId = chapter.id;
        render();
      });
      item.dataset.courseChapter = chapter.id;
      const outlineMode = inferSourceKind(chapter, note) === 'outline';
      const targetPage = Number(chapter.page || note.pages?.[0]?.page) || 1;
      const hasDuration = Number(chapter.durationSec) > 0;
      const chapterTs = chapter.needsPageConfirmation ? '分P待确认' : outlineMode || chapter.hasTime === false
        ? `P${targetPage} · ${outlineMode ? (hasDuration ? chapter.durationLabel || formatTs(chapter.durationSec) : '仅目录') : '课件'}`
        : `P${targetPage} · ${chapter.ts}`;
      const chapterTitle = outlineMode ? outlineChapterTitle(chapter.title) : chapter.title;
      item.append(el('span', chapterTs, 'course-ws-chapter-ts'), el('span', chapterTitle, 'course-ws-chapter-title'));
      rail.append(item);
    }
    const chapter = chapters.find(item => item.id === state.chapterId) || chapters[0];
    const detail = el('article', undefined, 'course-ws-chapter-detail');
    detail.dataset.courseChapterDetail = 'true';
    detail.tabIndex = -1;
    if (!chapter) {
      detail.append(el('p', query ? '没有匹配的章节或要点，请换个关键词。' : '暂无可显示的分章讲义。', 'course-ws-muted'));
    } else {
      const heading = el('div', undefined, 'course-ws-chapter-heading');
      const titleRow = el('div', undefined, 'course-ws-chapter-title-row');
      titleRow.append(el('h3', chapter.title));
      titleRow.append(button('追问这一节', 'course-ws-link-button course-ws-chapter-ask', () => askChapterQuestion(chapter)));
      heading.append(titleRow, timestampNode(note, chapter.startSec, chapter.ts, 'course-ws-timestamp', chapter.page, chapter));
      detail.append(heading);
      const sourceMeta = el('div', undefined, 'course-ws-source-meta');
      const chapterKind = inferSourceKind(chapter, note);
      sourceMeta.append(el('span', chapterKind === 'outline' ? '仅目录' : chapterKind === 'courseware' ? '课件' : chapterKind === 'legacy' ? '旧版材料' : '字幕', 'course-ws-source'));
      sourceMeta.append(el('span', chapterKind === 'outline'
        ? (note.source === 'model' && chapter.aiSynthesized === true ? 'AI 预习提纲 · 基于分P标题' : '公开分P目录（尚未 AI 精编）')
        : `材料来源：${chapter.sourceName || (chapterKind === 'legacy' ? '旧版课程材料' : '用户导入材料')}`));
      if (chapter.needsPageConfirmation) sourceMeta.append(el('span', '分P待确认，已暂停精确跳转', 'course-ws-source'));
      detail.append(sourceMeta);
      const points = el('section', undefined, 'course-ws-points');
      points.append(el('h4', '核心要点'));
      const list = el('ul');
      const visiblePoints = (chapter.keyPoints || []).filter(matches);
      for (const point of visiblePoints) {
        const item = el('li');
        appendRichText(item, point);
        list.append(item);
      }
      if (!list.children.length) list.append(el('li', query ? '本章没有匹配的要点。' : '本章未提炼独立要点，请展开原文核对。', 'course-ws-muted'));
      points.append(list);
      detail.append(points);
      if (chapterKind === 'outline' && chapter.aiSynthesized !== true) {
        const cta = el('div', undefined, 'course-ws-outline-cta');
        const actions = el('div', undefined, 'course-ws-outline-actions');
        const synthesizeButton = button(state.busy ? 'AI 精编中…' : state.synthesisRetry ? '继续 AI 精编' : '立即 AI 深度精编本课', 'course-ws-primary', () => {
          if (hooks.getLlmConfig?.()) {
            void synthesize();
            return;
          }
          state.status = state.synthesisStatus = '配置模型后即可按分P大纲生成核心公式、定理与导图';
          render();
          hooks.onOpenModelSettings?.();
        });
        synthesizeButton.dataset.action = 'course-outline-synthesize';
        synthesizeButton.disabled = !!state.busy;
        const supplementButton = button('补充字幕 / 课件', 'course-ws-secondary', () => hooks.onOpenCourseIngest?.(session));
        supplementButton.dataset.action = 'course-outline-supplement';
        actions.append(synthesizeButton, supplementButton);
        cta.append(actions, el('p', '合规说明：浏览器扩展可一键带入本机可见官方字幕，也可直接拖入 .srt/.pdf/.pptx', 'course-ws-outline-compliance'));
        detail.append(cta);
      }
      if (state.synthesisStatus) {
        const feedback = el('p', state.synthesisStatus, 'course-ws-status course-ws-synthesis-status');
        feedback.setAttribute('role', 'status');
        detail.append(feedback);
      }
      const formulas = (chapter.formulas || []).filter(item => matches(`${item.name} ${item.expr}`));
      if (formulas.length) {
        const formulaSection = el('section', undefined, 'course-ws-formulas');
        formulaSection.append(el('h4', '公式与核心概念'));
        for (const formula of formulas) {
          const row = el('div', undefined, 'course-ws-formula');
          row.append(el('strong', formula.name), richParagraph(formula.expr, 'course-ws-formula-expr'));
          formulaSection.append(row);
        }
        detail.append(formulaSection);
      }
      const pitfalls = (chapter.pitfalls || []).filter(matches);
      if (pitfalls.length) {
        const pitfallSection = el('section', undefined, 'course-ws-pitfalls');
        pitfallSection.append(el('h4', '易错边界'));
        const list = el('ul');
        for (const pitfall of pitfalls) list.append(el('li', pitfall));
        pitfallSection.append(list);
        detail.append(pitfallSection);
      }
      const raw = el('details', undefined, 'course-ws-raw');
      const outlineOnly = inferSourceKind(chapter, note) === 'outline';
      raw.open = !outlineOnly;
      raw.append(el('summary', outlineOnly ? '查看分P目录' : chapterKind === 'courseware' ? '查看课件原文' : '展开对应课程原文'));
      const excerpts = el('div', undefined, 'course-ws-raw-text');
      const sourceSections = (note.sections || []).filter(section => chapter.sectionIds?.includes(section.id));
      if (sourceSections.length) {
        for (const section of sourceSections) {
          const excerpt = el('div', undefined, 'course-ws-excerpt');
          const meta = el('div', undefined, 'course-ws-excerpt-meta');
          meta.append(el('span', `P${section.page || '?'}`, 'course-ws-source'), timestampNode(note, section.startSec, section.ts, 'course-ws-timestamp', section.page, section));
          excerpt.append(meta, el('p', section.text, 'course-ws-excerpt-text'));
          excerpts.append(excerpt);
        }
      } else excerpts.append(el('p', chapter.rawExcerpt || '原文未收录。'));
      raw.append(excerpts);
      detail.append(raw);
      const annotation = el('section', undefined, 'course-ws-annotation');
      const annotationLabel = el('label', undefined, 'course-ws-annotation-label');
      annotationLabel.append(el('span', '我的批注 / 口诀'), el('span', '自动保存', 'course-ws-annotation-status'));
      const input = el('textarea', undefined, 'course-ws-annotation-input');
      input.rows = 2;
      input.value = note.annotations?.[chapter.id] || '';
      input.placeholder = '记下自己的口诀、疑问或易错提醒…';
      input.setAttribute('aria-label', `${chapter.title}的我的批注与口诀`);
      input.addEventListener('input', () => saveAnnotation(chapter.id, input.value, annotationLabel.querySelector('.course-ws-annotation-status')));
      annotation.append(annotationLabel, input);
      detail.append(annotation);
    }
    body.append(rail, detail);
    wrap.append(body);
    if (note.glossary?.length) {
      const glossary = el('details', undefined, 'course-ws-glossary');
      glossary.append(el('summary', `术语速查表 · ${note.glossary.length} 项`));
      const list = el('dl');
      for (const item of note.glossary) {
        const row = el('div', undefined, 'course-ws-glossary-row');
        const term = el('div', undefined, 'course-ws-term');
        term.append(el('dt', item.term), timestampNode(note, item.startSec, item.ts, 'course-ws-term-ts', item.page, item));
        row.append(term, el('dd', item.definition));
        list.append(row);
      }
      glossary.append(list);
      wrap.append(glossary);
    }
    return wrap;
  };

  const closeNodePreview = () => {
    state.activeNode = null;
    const preview = container.querySelector('[data-course-node-preview]');
    const wrap = container.querySelector('.course-ws-mindmap');
    if (!preview || !wrap) return;
    preview.hidden = true;
    preview.replaceChildren();
    wrap.classList.remove('course-ws-mindmap-preview-open');
  };

  const renderNodePreview = (previewEl, wrap) => {
    const preview = previewEl;
    if (!preview) return;
    preview.replaceChildren();
    const node = state.activeNode;
    preview.hidden = !node;
    wrap.classList.toggle('course-ws-mindmap-preview-open', !!node);
    if (!node) return;
    const previewHead = el('div', undefined, 'course-ws-node-preview-head');
    const close = button('收起 ×', 'course-ws-node-close', closeNodePreview);
    close.setAttribute('aria-label', '收起节点速览');
    previewHead.append(el('strong', '节点速览'), close);
    const label = String(node.sourceLabel ?? node.label ?? '');
    const detail = String(node.sourceDetail ?? node.detail ?? '');
    const source = note.sections?.[0] || { startSec: 0, ts: '00:00' };
    const anchor = Number.isFinite(Number(node.startSec)) ? node : { ...node, startSec: source.startSec, ts: node.ts || source.ts, page: node.page || source.page };
    const head = el('div', undefined, 'course-ws-node-head');
    head.append(el('strong', label), timestampNode(note, anchor.startSec, anchor.ts, 'course-ws-timestamp', anchor.page));
    preview.append(previewHead, head);
    if (!detail.trim()) preview.append(el('p', '该节点没有额外解释，可定位对应章节查看原文。', 'course-ws-node-detail course-ws-muted'));
    else if (detail.trim() !== label.trim()) preview.append(richParagraph(detail, 'course-ws-node-detail'));
    const actions = el('div', undefined, 'course-ws-node-actions');
    actions.append(button('定位到讲义', 'course-ws-secondary', () => locateTimestamp(anchor.startSec, anchor.page)));
    actions.append(button('围绕此节点问 AI', 'course-ws-secondary course-ws-node-ask', () => {
      const aiEvidenceMode = ensureIndex().size === 0 && note.sourceMode === 'outline' && (note.chapters || []).some(isAiChapter);
      const question = aiEvidenceMode
        ? `请结合 AI 精编讲义详细解释「${label}」的核心原理与易错点。`
        : `请结合课程原文详细解释「${label}」的核心原理与易错点。`;
      state.qaDraft = question;
      state.tab = 'evidence';
      void askQuestion(question);
    }));
    const jump = safeLink(courseJumpUrl(note, anchor.startSec, anchor.page), '打开原视频', 'course-ws-secondary');
    if (jump) actions.append(jump);
    preview.append(actions);
    paintMath(preview);
  };

  const renderMindmap = () => {
    const wrap = el('div', undefined, 'course-ws-mindmap');
    const intro = el('p', '主题 → 模块 → 核心概念 → 公式 / 易错点，共四层；点击节点查看速览，点空白处或按 Escape 收起。', 'course-ws-muted');
    const map = el('div', undefined, 'course-ws-map');
    const preview = el('aside', undefined, 'course-ws-node-preview');
    const mindmap = courseMindmapForRender(note);
    preview.dataset.courseNodePreview = 'true';
    preview.setAttribute('aria-label', '节点速览');
    wrap.append(intro, map, preview);
    renderConceptMindmap(map, courseMindmapDisplayData(mindmap), state.mmState, {
      onNodeSelect: node => {
        state.activeNode = {
          ...node,
          label: node.sourceLabel ?? node.label,
          detail: node.sourceDetail ?? node.detail,
        };
        renderNodePreview(preview, wrap);
      },
    });
    map.addEventListener('click', event => {
      if (event.target.closest('g[role="button"], button, .mm-bar')) return;
      closeNodePreview();
    });
    mindmapKeyController?.abort();
    mindmapKeyController = new AbortController();
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || state.tab !== 'mindmap') return;
      closeNodePreview();
    }, { signal: mindmapKeyController.signal });
    renderNodePreview(preview, wrap);
    return wrap;
  };

  const evidenceHits = () => state.current?.evidence || [];

  const parseTimestamp = value => {
    const parts = String(value || '').replace(/[\[\]]/g, '').split(':').map(Number);
    if (parts.some(part => !Number.isFinite(part))) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  };

  const renderCitationText = (container, text, refs = []) => {
    container.replaceChildren();
    const parts = String(text || '').split(/(\[P\d+\]|\[\d{1,3}:\d{2}(?::\d{2})?\])/g);
    for (const part of parts) {
      if (!part) continue;
      const pageRef = part.match(/^\[P(\d+)\]$/);
      const timeRef = part.match(/^\[(\d{1,3}:\d{2}(?::\d{2})?)\]$/);
      if (!pageRef && !timeRef) {
        container.append(document.createTextNode(part));
        continue;
      }
      const ref = pageRef ? refs.find(item => item.ref === `P${pageRef[1]}`) : null;
      const startSec = pageRef ? Number(ref?.startSec) : parseTimestamp(timeRef[1]);
      const seconds = Number.isFinite(startSec) ? startSec : parseTimestamp(ref?.ts);
      const cite = button(part, 'course-ws-citation', () => locateTimestamp(seconds, ref?.page, ref?.chapterId));
      cite.dataset.courseCitation = part;
      cite.dataset.startSec = String(seconds);
      cite.title = `定位到讲义 ${formatTs(seconds)}`;
      container.append(cite);
    }
  };

  const renderEvidenceCards = () => {
    const list = el('div', undefined, 'course-ws-evidence-list');
    const hits = evidenceHits();
    if (!hits.length) {
      list.append(el('p', '提问后将在这里显示 BM25 检索到的课程原文与相关度。', 'course-ws-muted'));
      return list;
    }
    for (const hit of hits) {
      const card = el('article', undefined, 'course-ws-evidence');
      const aiNote = hit.evidenceKind === 'ai-note';
      if (aiNote) card.dataset.courseAiEvidence = 'true';
      const head = el('div', undefined, 'course-ws-evidence-head');
      head.append(el('span', `[${hit.ref}]`, 'course-ws-ref'));
      if (!aiNote) head.append(timestampNode(note, hit.startSec, hit.ts, 'course-ws-timestamp', hit.page, hit));
      head.append(el('strong', hit.heading), el('span', `相关度 ${hit.score.toFixed(2)}`, 'course-ws-score'));
      const text = el('p', hit.text, 'course-ws-evidence-text');
      const locate = button(aiNote ? '查看讲义' : '定位原文', 'course-ws-link-button', () => locateTimestamp(hit.startSec, hit.page, hit.chapterId));
      const source = aiNote
        ? `来源：AI 预习讲义 · P${hit.page || '?'} · 非原视频逐字稿`
        : `来源：P${hit.page || '?'} · ${hit.sourceName || '用户导入材料'}`;
      card.append(head, el('p', source, 'course-ws-evidence-source'), text, locate);
      list.append(card);
    }
    return list;
  };

  const renderQaHistory = () => {
    const history = el('div', undefined, 'course-ws-qa-history');
    const recent = (note.qa || []).slice(-5).reverse();
    const items = state.current?.answer && recent[0]?.q === state.current.question && recent[0]?.answer === state.current.answer
      ? recent.slice(1, 5)
      : recent.slice(0, 4);
    for (const item of items) {
      const row = el('article', undefined, 'course-ws-qa-item');
      row.append(el('h4', item.q));
      const answer = el('p', undefined, 'course-ws-qa-answer');
      renderCitationText(answer, item.answer, item.refs || []);
      row.append(answer);
      if (item.refs?.length) {
        const refs = el('div', undefined, 'course-ws-qa-refs');
        for (const ref of item.refs) {
          refs.append(ref.evidenceKind === 'ai-note'
            ? el('span', `[${ref.ref}] AI 预习讲义 · 非原视频逐字稿`, 'course-ws-text-link')
            : timestampNode(note, ref.startSec, `[${ref.ref}] P${ref.page || '?'} · ${ref.hasTime === false ? '课件正文' : ref.ts || ''}`, 'course-ws-text-link', ref.page, ref));
        }
        row.append(refs);
      }
      history.append(row);
    }
    return history;
  };

  const renderEvidence = () => {
    const wrap = el('div', undefined, 'course-ws-evidence-layout');
    const main = el('section', undefined, 'course-ws-ask');
    const aiEvidenceMode = ensureIndex().size === 0 && note.sourceMode === 'outline' && (note.chapters || []).some(isAiChapter);
    main.append(el('h3', '课程级循证问答'), el('p', aiEvidenceMode
      ? '当前为分P大纲精编模式：问答将基于 AI 精编讲义章节作答（非原视频逐字稿），补充字幕或课件后可升级为逐字时间戳溯源。'
      : ensureIndex().size === 0
        ? '当前笔记只有分P目录，没有可引用的课程原文。请先点击「立即 AI 深度精编本课」或补充字幕/课件，再开始循证问答。'
        : '先在本课程时间戳原文中做 BM25 检索，再仅依据召回段落回答；每条依据都可回看原视频。', 'course-ws-muted'));
    const form = el('form', undefined, 'course-ws-ask-form');
    const input = el('textarea', undefined, 'course-ws-question');
    input.rows = 2;
    input.placeholder = '例如：为什么频域尖峰代表该频率的分量更强？';
    input.value = state.qaDraft;
    input.setAttribute('aria-label', '课程循证问题');
    input.addEventListener('input', () => { state.qaDraft = input.value; });
    const submit = button(state.busy ? '检索与回答中…' : '循证回答', 'course-ws-primary');
    submit.type = 'submit';
    submit.disabled = !!state.busy;
    submit.dataset.action = 'course-ask';
    form.append(input, submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!submit.disabled) void askQuestion(input.value);
    });
    main.append(form);
    const suggestions = el('div', undefined, 'course-ws-suggestions');
    for (const item of (note.suggestedQuestions || []).slice(0, 4)) {
      const chip = button(item.q, 'course-ws-suggestion', () => {
        state.qaDraft = item.q;
        void askQuestion(item.q);
      });
      chip.title = item.ts;
      suggestions.append(chip);
    }
    main.append(suggestions);
    if (state.current) {
      const answer = el('article', undefined, 'course-ws-current-answer');
      answer.append(el('h4', state.current.question));
      const answerText = el('p', undefined, 'course-ws-answer');
      answerText.dataset.courseAnswer = 'true';
      renderCitationText(answerText, state.current.answer || (state.current.evidenceKind === 'ai-note' ? '正在检索 AI 精编讲义…' : '正在检索课程原文…'), state.current.evidence || []);
      answer.append(answerText);
      if (state.current.source) {
        const label = state.current.evidenceKind === 'ai-note'
          ? '基于 AI 预习讲义回答（未核对逐字稿）'
          : state.current.source === 'model' ? '模型依据召回原文回答' : '本地原文证据回答';
        const source = el('span', label, 'course-ws-source');
        source.dataset.courseAnswerSource = state.current.evidenceKind === 'ai-note' ? 'ai-note' : 'transcript';
        answer.append(source);
      }
      main.append(answer);
    }
    main.append(renderQaHistory());
    const evidence = el('aside', undefined, 'course-ws-evidence-panel');
    evidence.append(el('h3', '检索证据'), renderEvidenceCards());
    wrap.append(main, evidence);
    return wrap;
  };

  const renderReview = () => {
    const wrap = el('section', undefined, 'course-ws-review');
    const head = el('div', undefined, 'course-ws-review-head');
    head.append(el('h3', `复习卡 · ${note.reviewCards?.length || 0} 张`));
    const actions = el('div', undefined, 'course-ws-review-actions');
    actions.append(button('全部存入复习中心', 'course-ws-primary', () => saveAllCards()), button('导出讲义 Markdown', 'course-ws-secondary', () => {
      const name = String(note.title || '网课讲义').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 80) || '网课讲义';
      downloadText(buildCourseNoteMarkdown(note), `${name}.md`);
      state.status = '已导出当前精编讲义、术语与循证问答。';
      render();
    }));
    head.append(actions);
    wrap.append(head);
    const grid = el('div', undefined, 'course-ws-card-grid');
    for (const [index, card] of (note.reviewCards || []).entries()) {
      const key = `${card.title}:${card.front}:${index}`;
      const flipped = state.flipped.has(key);
      const item = button('', `course-ws-review-card${flipped ? ' flipped' : ''}`, () => {
        if (state.flipped.has(key)) state.flipped.delete(key); else state.flipped.add(key);
        render();
      });
      item.append(el('span', card.hasTime === false ? `P${card.page || '?'} · 材料正文` : `P${card.page || '?'} · ${card.ts || ''}`, 'course-ws-card-ts'), el('strong', flipped ? card.back : card.front, 'course-ws-card-text'), el('span', flipped ? '点击查看问题' : '点击翻面看答案', 'course-ws-card-hint'));
      grid.append(item);
    }
    wrap.append(grid);
    if (state.status) wrap.append(el('p', state.status, 'course-ws-status'));
    return wrap;
  };

  const saveCard = card => {
    if (!hooks.onSaveReviewCard) return false;
    hooks.onSaveReviewCard({
      ...card,
      module: 'course',
      source: '网课研学 · 精编讲义',
      courseName: session.courseName || '',
      sessionId: session.id,
      savedAt: Date.now(),
    });
    return true;
  };

  const saveAllCards = () => {
    let saved = 0;
    for (const card of note.reviewCards || []) if (saveCard(card)) saved++;
    state.status = saved ? `已将 ${saved} 张复习卡存入统一复习中心。` : '当前页面未接入复习中心。';
    render();
  };

  const synthesize = async () => {
    if (state.busy) return;
    const llmConfig = hooks.getLlmConfig?.() || null;
    const sourceMode = note.sourceMode || 'transcript';
    const { timeoutMs } = courseSynthesisLimits(sourceMode, note.pages?.length || 0);
    const retry = state.synthesisRetry;
    const groups = retry?.pages?.length
      ? Array.from({ length: Math.ceil(retry.pages.length / 3) }, (_, index) => retry.pages.slice(index * 3, index * 3 + 3))
      : courseSynthesisPageGroups(note);
    const firstBatch = retry?.batchIndex || 1;
    const batchTotal = retry?.batchTotal || groups.length;
    const batched = groups.length > 1 || !!retry;
    const modelLabel = llmConfig?.model || '未指定模型';
    const synthesizedPages = new Set((note.chapters || [])
      .filter(chapter => chapter.aiSynthesized === true)
      .map(chapter => Number(chapter.page))
      .filter(page => Number.isInteger(page) && page > 0));
    state.busy = true;
    state.status = state.synthesisStatus = batched
      ? `正在分批精编（第 ${firstBatch}/${batchTotal} 批：${synthesisPageLabel(groups[0])}）…`
      : sourceMode === 'outline' ? '正在根据分 P 目录生成精编讲义…' : '正在按所选风格精编，并核对所有时间戳锚点…';
    render();
    const failBatch = (batchNumber, batchPages, reason) => {
      const requestedPages = [...new Set((note.pages || []).map(page => Number(page.page)).filter(page => Number.isInteger(page) && page > 0))];
      const remaining = [...new Set([
        ...groups.slice(batchNumber - firstBatch).flat(),
        ...requestedPages.filter(page => !synthesizedPages.has(page)),
      ])].sort((a, b) => a - b);
      if (remaining.length) state.synthesisRetry = { pages: remaining, batchIndex: batchNumber, batchTotal };
      const preserved = batchNumber - firstBatch;
      state.synthesisStatus = batched
        ? `第 ${batchNumber}/${batchTotal} 批（${synthesisPageLabel(batchPages)}）AI 精编失败（${modelLabel}）：${reason} ${remaining.length ? `剩余待补：${remaining.map(page => `P${page}`).join('、')}。` : ''}${preserved ? `已保留本次前 ${preserved} 批的精编成果；` : ''}未完成分P保留本地内容，点击「${remaining.length ? '继续 AI 精编' : '重试 AI 精编'}」重试，批注不会丢失。`
        : `AI 精编失败（${modelLabel}）：${reason} 已保留当前讲义与本地内容，可以重试，批注不会丢失。`;
      state.status = state.synthesisStatus;
    };
    let activeBatch = firstBatch;
    let activePages = groups[0] || [];
    try {
      for (let index = 0; index < groups.length; index++) {
        const batchPages = groups[index];
        const batchNumber = firstBatch + index;
        activeBatch = batchNumber;
        activePages = batchPages;
        if (batched) {
          state.status = state.synthesisStatus = `正在分批精编（第 ${batchNumber}/${batchTotal} 批：${synthesisPageLabel(batchPages)}）…`;
          render();
        }
        const selectedPages = new Set(batchPages);
        const sections = batchPages.length ? note.sections.filter(section => selectedPages.has(Number(section.page))) : note.sections;
        if (batchPages.length && !sections.length) {
          failBatch(batchNumber, batchPages, '本批缺少可用目录或课程材料。');
          return;
        }
        const pages = batchPages.length ? note.pages.filter(page => selectedPages.has(Number(page.page))) : note.pages;
        const response = await fetch('/api/course/synthesize', {
          method: 'POST',
          credentials: 'same-origin',
          signal: AbortSignal.timeout(timeoutMs + 5000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: note.title,
            owner: note.owner,
            bvid: note.bvid,
            pages,
            sections,
            style: state.style,
            sourceMode,
            ...(batched ? { batchMode: 'chapters', batchIndex: batchNumber, batchTotal } : {}),
            ...(llmConfig ? { llmConfig } : {}),
          }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data?.ok !== true || !Array.isArray(data.chapters)) {
          const reason = typeof data?.error === 'string' && data.error.trim()
            ? data.error.trim().slice(0, 180)
            : response.ok ? '服务未返回有效讲义。' : `请求失败（HTTP ${response.status}）。`;
          failBatch(batchNumber, batchPages, reason);
          return;
        }
        for (const chapter of data.chapters) {
          const page = Number(chapter.page);
          if (Number.isInteger(page) && page > 0 && (!selectedPages.size || selectedPages.has(page))) synthesizedPages.add(page);
        }
        const modelNote = mergeSynthesizedCourseNote(note, data);
        state.synthesisStatus = batched
          ? `第 ${batchNumber}/${batchTotal} 批（${synthesisPageLabel(batchPages)}）已完成并保存，正在准备${batchNumber < batchTotal ? '下一批' : '汇总'}…`
          : 'AI 精编完成：已按真实来源合并；批注与原文锚点保持不变。';
        commitNote(modelNote, state.synthesisStatus);
      }
      const requestedPages = [...new Set((note.pages || []).map(page => Number(page.page)).filter(page => Number.isInteger(page) && page > 0))];
      const missingPages = batched ? requestedPages.filter(page => !synthesizedPages.has(page)) : [];
      state.synthesisRetry = missingPages.length
        ? { pages: missingPages, batchIndex: activeBatch, batchTotal }
        : null;
      if (missingPages.length) {
        state.synthesisStatus = `已完成 ${synthesizedPages.size}/${requestedPages.length} 个分 P，${missingPages.map(page => `P${page}`).join('、')} 未生成完整，点击重试可仅补全缺失分 P。已保留现有精编成果与批注。`;
      } else {
        const completed = (note.chapters || []).filter(chapter => chapter.aiSynthesized === true).length;
        state.synthesisStatus = `AI 精编完成：${completed}/${note.chapters?.length || 0} 章已按真实来源合并；批注与原文锚点保持不变。`;
      }
      commitNote(note, state.synthesisStatus);
    } catch (error) {
      failBatch(activeBatch, activePages, error?.name === 'TimeoutError' ? '请求超时。' : '网络请求失败，请检查连接。');
    } finally {
      state.busy = false;
      render();
    }
  };

  const askQuestion = async rawQuestion => {
    const question = String(rawQuestion || '').trim().slice(0, 1000);
    if (!question || state.busy) return;
    state.qaDraft = question;
    const index = ensureIndex();
    const aiEvidenceMode = index.size === 0 && note.sourceMode === 'outline' && (note.chapters || []).some(isAiChapter);
    const hits = aiEvidenceMode ? searchAiCourseChapters(note, question, 3) : searchCourseEvidence(index, question, 4);
    state.busy = true;
    state.current = { question, evidence: hits, evidenceKind: aiEvidenceMode ? 'ai-note' : 'transcript', answer: '', source: '' };
    render();
    if (!hits.length) {
      state.current.answer = aiEvidenceMode
        ? '基于 AI 预习讲义回答（未核对逐字稿）\n\n当前精编章节中没有检索到足够相关的要点。请换用更具体的知识点名称，或补充字幕/课件后再提问。'
        : index.size === 0
          ? '当前笔记只有分P目录，没有可引用的课程原文。请先点击「立即 AI 深度精编本课」或补充字幕/课件后再提问。'
          : buildLocalEvidenceAnswer(question, hits);
      state.current.source = 'local';
      finishQuestion(question, state.current.answer, 'local', hits);
      state.busy = false;
      render();
      return;
    }
    const llmConfig = hooks.getLlmConfig?.() || null;
    if (!llmConfig) {
      state.current.answer = aiEvidenceMode ? buildAiEvidenceAnswer(hits) : buildLocalEvidenceAnswer(question, hits);
      state.current.source = 'local';
      finishQuestion(question, state.current.answer, 'local', hits);
      state.busy = false;
      render();
      return;
    }
    requestController?.abort();
    const controller = new AbortController();
    requestController = controller;
    const timer = setTimeout(() => controller.abort(), 60000);
    const context = hits.map(hit => `[${hit.ref}] P${hit.page || '?'} [${hit.ts || '无时间戳'}] ${hit.heading}（${hit.sourceName || '用户导入材料'}）\n${hit.text}`).join('\n\n');
    let answer = '';
    try {
      const response = await fetch('/api/tutor/turn/stream', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          messages: (note.qa || []).slice(-4).map(item => [
            { role: 'user', content: item.q },
            { role: 'assistant', content: item.answer },
          ]).flat(),
          userText: aiEvidenceMode
            ? `${question}\n\n只依据参考段落回答；这些段落是 AI 预习讲义，不是原视频逐字稿。请基于讲义与学科严谨推导回答，用 [P2] 等分P编号引用；不得捏造原视频原话或时间戳，证据不足时明确说明。`
            : `${question}\n\n只依据参考段落回答，并用 [P1] 等编号引用；如果证据不足，请明确说明，不要补造课程内容。`,
          topic: note.title,
          material: `${note.summary}\n${(note.takeaways || []).join('\n')}`,
          context,
          mode: 'tutor',
          teachingStyle: 'rigorous',
          llmConfig,
        }),
      });
      if (!response.ok || (response.headers.get('content-type') || '').includes('application/json')) {
        const failure = await response.json().catch(() => null);
        throw new Error(failure?.error || failure?.message || (response.ok ? '模型问答不可用' : `模型服务返回 HTTP ${response.status}`));
      }
      const updateAnswer = text => {
        answer += text;
        state.current.answer = answer;
        const node = container.querySelector('[data-course-answer]');
        if (node) renderCitationText(node, answer, hits);
      };
      const done = await readCourseSse(response.body, updateAnswer);
      answer = done?.reply || answer;
      if (!answer.trim()) throw new Error('模型未返回回答');
      state.current.answer = answer;
      state.current.source = 'model';
      finishQuestion(question, answer, 'model', hits);
    } catch (error) {
      if (controller.signal.aborted && requestController !== controller) return;
      const reason = error?.name === 'AbortError' ? '请求超时，请重试' : String(error?.message || '模型请求失败');
      const safeReason = llmConfig.apiKey ? reason.split(String(llmConfig.apiKey)).join('[已脱敏]') : reason;
      const evidenceAnswer = aiEvidenceMode ? buildAiEvidenceAnswer(hits, true) : buildLocalEvidenceAnswer(question, hits);
      answer = `AI 问答暂未完成（${llmConfig.model || '当前模型'}：${safeReason}），已先列出检索到的讲义依据，可直接重试。\n\n${evidenceAnswer}`;
      state.current.answer = answer;
      state.current.source = 'local';
      finishQuestion(question, answer, 'local', hits);
    } finally {
      clearTimeout(timer);
      if (requestController === controller) requestController = null;
      state.busy = false;
      render();
    }
  };

  const finishQuestion = (question, answer, source, hits) => {
    const item = {
      q: question,
      answer,
      source,
      refs: hits.map(hit => ({ ref: hit.ref, ts: hit.ts, startSec: hit.startSec, page: hit.page, heading: hit.heading, chapterId: hit.chapterId, sourceKind: hit.sourceKind, sourceName: hit.sourceName, hasTime: hit.hasTime, needsPageConfirmation: hit.needsPageConfirmation, jumpUrl: hit.jumpUrl, evidenceKind: hit.evidenceKind })),
      at: Date.now(),
    };
    note = { ...note, qa: [...(note.qa || []), item].slice(-8), updatedAt: Date.now() };
    state.note = note;
    searchIndex = null;
    store.updateSession(session.id, { courseNote: note });
  };

  const render = () => {
    if (state.tab !== 'mindmap') mindmapKeyController?.abort();
    container.replaceChildren();
    const root = el('section', undefined, 'course-workspace');
    root.setAttribute('aria-label', '网课研学工作台');
    root.append(renderHeader(), renderTabs());
    if (state.tab === 'lecture') root.append(renderTakeaways(), renderLecture());
    else if (state.tab === 'mindmap') root.append(renderMindmap());
    else if (state.tab === 'evidence') root.append(renderEvidence());
    else root.append(renderReview());
    container.append(root);
    paintMath(root);
  };

  render();
  if (note.autoSynthesize === true) {
    note = { ...note, autoSynthesize: false };
    session.courseNote = note;
    state.note = note;
    store.updateSession(session.id, { courseNote: note });
    if (note.source !== 'model' && hooks.getLlmConfig?.()) void synthesize();
  }
  return {
    refresh: render,
    destroy() {
      requestController?.abort();
      mindmapKeyController?.abort();
      container.replaceChildren();
    },
  };
}
