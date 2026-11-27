import { el, safeLink } from '../../src/dom.js';
import { buildLocalCourseNote, formatTs } from '../../src/course-ingest.js';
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

function relatedChapter(note, section) {
  const chapters = Array.isArray(note.chapters) ? note.chapters : [];
  return chapters.find((chapter, index) => section.startSec >= Number(chapter.startSec || 0)
    && (index === chapters.length - 1 || section.startSec < Number(chapters[index + 1]?.startSec || Infinity)));
}

export function buildCourseSearchIndex(note) {
  const sections = Array.isArray(note?.sections) && note.sections.length
    ? note.sections
    : (Array.isArray(note?.chapters) ? note.chapters.map(chapter => ({
      startSec: chapter.startSec || 0,
      ts: chapter.ts || '00:00',
      heading: chapter.title || '课程原文',
      text: chapter.rawExcerpt || chapter.keyPoints?.join('\n') || '',
    })) : []);
  const chunks = sections.filter(section => section && String(section.text || '').trim()).map((section, index) => {
    const chapter = relatedChapter(note, section);
    const glossary = (Array.isArray(note?.glossary) ? note.glossary : []).filter(item => Number(item.startSec) === Number(section.startSec));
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
      text: String(section.text || '').trim().slice(0, 4000),
      page: section.page || note?.pages?.[0]?.page || 1,
      jumpUrl: section.jumpUrl || '',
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

function courseJumpUrl(note, startSec, page) {
  if (!BVID_RE.test(String(note?.bvid || ''))) return '';
  const targetPage = Number(page || note?.pages?.[0]?.page) || 1;
  return `https://www.bilibili.com/video/${note.bvid}?p=${targetPage}&t=${Math.max(0, Math.floor(Number(startSec) || 0))}`;
}

function pageNode(note, page, label) {
  const targetPage = Number(page || note?.pages?.[0]?.page) || 1;
  return safeLink(courseJumpUrl(note, 0, targetPage), label || `P${targetPage}`, 'course-ws-page-link');
}

function outlineChapterTitle(value) {
  return String(value || '').replace(/^P\d+\s*[·•:：-]?\s*/, '').trim();
}

function timestampNode(note, startSec, ts, className = '', page) {
  const targetPage = Number(page || note?.pages?.[0]?.page) || 1;
  const label = note.sourceMode === 'outline' ? `P${targetPage}` : (ts || formatTs(startSec));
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
      else if (event === 'error') reject(new Error('模型问答中断'));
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

function noteMarkdown(note) {
  const chapters = (note.chapters || []).map(chapter => [
    `## [${chapter.ts}] ${chapter.title}`,
    ...(chapter.keyPoints || []).map(point => `- ${point}`),
    ...(chapter.formulas || []).map(formula => `- **${formula.name}**：${formula.expr}`),
    ...(chapter.pitfalls || []).map(pitfall => `- 易错边界：${pitfall}`),
    ...(note.annotations?.[chapter.id] ? ['', '### 我的批注 / 口诀', '', note.annotations[chapter.id]] : []),
    '',
    '<details>',
    '<summary>课程原文</summary>',
    '',
    chapter.rawExcerpt || '',
    '',
    '</details>',
  ].join('\n')).join('\n\n');
  const glossary = (note.glossary || []).map(item => `- **${item.term}** [${item.ts}]：${item.definition}`).join('\n');
  const qa = (note.qa || []).map(item => `### ${item.q}\n\n${item.answer}\n\n依据：${(item.refs || []).map(ref => `[${ref.ref}] ${ref.ts}`).join('、')}`).join('\n\n');
  return `# ${note.title}\n\n${note.summary}\n\n## 核心结论\n\n${(note.takeaways || []).map(item => `- ${item}`).join('\n')}\n\n${chapters}\n\n## 术语速查\n\n${glossary}\n\n## 循证问答\n\n${qa}\n`;
}

export function courseNoteMarkdown(note) {
  const name = String(note.title || '网课讲义').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 80) || '网课讲义';
  downloadText(noteMarkdown(note), `${name}.md`);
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
  state.current = state.current || null;
  let searchIndex = null;
  let indexSignature = '';
  let requestController = null;

  const ensureIndex = () => {
    const signature = `${note.updatedAt || 0}:${note.sections?.length || 0}:${note.style || ''}:${note.sourceMode || 'transcript'}`;
    if (!searchIndex || indexSignature !== signature) {
      searchIndex = buildCourseSearchIndex(note);
      indexSignature = signature;
    }
    return searchIndex;
  };

  const commitNote = (next, status = '') => {
    note = { ...next, annotations: next.annotations || note.annotations || {}, qa: Array.isArray(next.qa) ? next.qa : (note.qa || []), updatedAt: Date.now() };
    state.note = note;
    state.status = status;
    state.style = note.style || state.style;
    state.chapterId = note.chapters?.some(chapter => chapter.id === state.chapterId) ? state.chapterId : (note.chapters?.[0]?.id || '');
    state.current = null;
    searchIndex = null;
    store.updateSession(session.id, { courseNote: note });
    render();
  };

  const locateTimestamp = startSec => {
    const seconds = Number(startSec) || 0;
    const chapters = note.chapters || [];
    const chapter = chapters.reduce((best, item) => Math.abs(Number(item.startSec) - seconds) < Math.abs(Number(best?.startSec ?? Infinity) - seconds) ? item : best, chapters[0]);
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
        const local = buildLocalCourseNote({
          meta: { bvid: note.bvid, owner: note.owner, pages: note.pages },
          selectedPages: note.pages,
          title: note.title,
          owner: note.owner,
          sections: note.sections,
          style: style.value,
          sourceMode: note.sourceMode || 'transcript',
        });
        commitNote({ ...local, qa: note.qa || [], annotations: note.annotations || {}, createdAt: note.createdAt }, `已切换为「${style.label}」本地精编；可继续请求 AI 深度重编。`);
      });
      option.title = style.hint;
      option.setAttribute('aria-pressed', String(state.style === style.value));
      styleGroup.append(option);
    }
    const synth = button(state.busy ? 'AI 精编中…' : 'AI 深度精编', 'course-ws-primary', () => void synthesize());
    synth.disabled = !!state.busy;
    synth.dataset.action = 'course-synthesize';
    controls.append(styleGroup, synth);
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
    const question = `请结合课程原文详细解释「${chapter.title}」的核心原理与易错点。`;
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
    tools.append(searchLabel, el('span', query ? `匹配 ${chapters.length} 章` : `${note.chapters?.length || 0} 章`, 'course-ws-search-count'));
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
      const outlineMode = note.sourceMode === 'outline';
      const targetPage = Number(chapter.page || note.pages?.[0]?.page) || 1;
      const hasDuration = Number(chapter.durationSec) > 0;
      const chapterTs = outlineMode
        ? `P${targetPage}${hasDuration ? ` · ${chapter.durationLabel || formatTs(chapter.durationSec)}` : ''}`
        : chapter.ts;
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
      if (note.sourceMode === 'outline') {
        const targetPage = Number(chapter.page || note.pages?.[0]?.page) || 1;
        const hasDuration = Number(chapter.durationSec) > 0;
        const label = hasDuration
          ? `P${targetPage} · ${chapter.durationLabel || formatTs(chapter.durationSec)} ↗`
          : `打开 B 站 P${targetPage} ↗`;
        heading.append(titleRow, pageNode(note, targetPage, label));
      } else {
        heading.append(titleRow, timestampNode(note, chapter.startSec, chapter.ts, 'course-ws-timestamp', chapter.page));
      }
      detail.append(heading);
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
      raw.append(el('summary', '展开对应课程原文'), el('p', chapter.rawExcerpt || '原文未收录。', 'course-ws-raw-text'));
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
        term.append(el('dt', item.term), timestampNode(note, item.startSec, item.ts, 'course-ws-term-ts', item.page));
        row.append(term, el('dd', item.definition));
        list.append(row);
      }
      glossary.append(list);
      wrap.append(glossary);
    }
    return wrap;
  };

  const renderNodePreview = previewEl => {
    const preview = previewEl;
    if (!preview) return;
    preview.replaceChildren();
    const node = state.selectedNode;
    if (!node) {
      preview.append(el('strong', '节点速览'), el('p', '点击导图任意节点，这里会显示解释、真实时间戳与原文定位。', 'course-ws-muted'));
      return;
    }
    const source = note.sections?.[0] || { startSec: 0, ts: '00:00' };
    const anchor = Number.isFinite(Number(node.startSec)) ? node : { ...node, startSec: source.startSec, ts: node.ts || source.ts, page: node.page || source.page };
    const head = el('div', undefined, 'course-ws-node-head');
    head.append(el('strong', node.label), timestampNode(note, anchor.startSec, anchor.ts, 'course-ws-timestamp', anchor.page));
    preview.append(head, richParagraph(node.detail || '该节点没有额外解释，可定位对应章节查看原文。', 'course-ws-node-detail'));
    const actions = el('div', undefined, 'course-ws-node-actions');
    actions.append(button('定位到讲义', 'course-ws-secondary', () => locateTimestamp(anchor.startSec)));
    actions.append(button('围绕此节点问 AI', 'course-ws-secondary course-ws-node-ask', () => {
      const question = `请结合课程原文详细解释「${node.label}」的核心原理与易错点。`;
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
    const intro = el('p', '主题 → 模块 → 核心概念 → 公式 / 易错点，共四层；点击节点折叠、展开并查看速览。', 'course-ws-muted');
    const map = el('div', undefined, 'course-ws-map');
    const preview = el('aside', undefined, 'course-ws-node-preview');
    preview.dataset.courseNodePreview = 'true';
    wrap.append(intro, map, preview);
    if (!state.selectedNode && note.mindmap?.branches?.[0]) state.selectedNode = note.mindmap.branches[0];
    renderConceptMindmap(map, note.mindmap || { topic: note.title, branches: [] }, state.mmState, {
      onNodeSelect: node => {
        state.selectedNode = node;
        renderNodePreview(preview);
      },
    });
    renderNodePreview(preview);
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
      const cite = button(part, 'course-ws-citation', () => locateTimestamp(seconds));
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
      const head = el('div', undefined, 'course-ws-evidence-head');
      head.append(el('span', `[${hit.ref}]`, 'course-ws-ref'), timestampNode(note, hit.startSec, hit.ts, 'course-ws-timestamp', hit.page), el('strong', hit.heading), el('span', `相关度 ${hit.score.toFixed(2)}`, 'course-ws-score'));
      const text = el('p', hit.text, 'course-ws-evidence-text');
      const locate = button('定位原文', 'course-ws-link-button', () => locateTimestamp(hit.startSec));
      card.append(head, text, locate);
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
        for (const ref of item.refs) refs.append(timestampNode(note, ref.startSec, `[${ref.ref}] ${ref.ts}`, 'course-ws-text-link', ref.page));
        row.append(refs);
      }
      history.append(row);
    }
    return history;
  };

  const renderEvidence = () => {
    const wrap = el('div', undefined, 'course-ws-evidence-layout');
    const main = el('section', undefined, 'course-ws-ask');
    main.append(el('h3', '课程级循证问答'), el('p', '先在本课程时间戳原文中做 BM25 检索，再仅依据召回段落回答；每条依据都可回看原视频。', 'course-ws-muted'));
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
      renderCitationText(answerText, state.current.answer || '正在检索课程原文…', state.current.evidence || []);
      answer.append(answerText);
      if (state.current.source) answer.append(el('span', state.current.source === 'model' ? '模型依据召回原文回答' : '本地原文证据回答', 'course-ws-source'));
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
      downloadText(noteMarkdown(note), `${name}.md`);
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
      item.append(el('span', card.ts || '00:00', 'course-ws-card-ts'), el('strong', flipped ? card.back : card.front, 'course-ws-card-text'), el('span', flipped ? '点击查看问题' : '点击翻面看答案', 'course-ws-card-hint'));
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
    state.busy = true;
    state.status = '正在按所选风格精编，并核对所有时间戳锚点…';
    render();
    try {
      const llmConfig = hooks.getLlmConfig?.() || null;
      const response = await fetch('/api/course/synthesize', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: note.title,
          owner: note.owner,
          bvid: note.bvid,
          pages: note.pages,
          sections: note.sections,
          style: state.style,
          sourceMode: note.sourceMode || 'transcript',
          ...(llmConfig ? { llmConfig } : {}),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok === false) throw new Error(data.error || '模型精编不可用');
      const modelNote = {
        ...note,
        ...data,
        title: note.title,
        owner: note.owner,
        bvid: note.bvid,
        url: note.url,
        pages: note.pages,
        sections: note.sections,
        qa: note.qa || [],
        annotations: note.annotations || {},
        source: 'model',
        createdAt: note.createdAt,
      };
      commitNote(modelNote, 'AI 精编完成：章节与导图节点均已锚定到输入中的真实时间戳。');
    } catch {
      const local = buildLocalCourseNote({
        meta: { bvid: note.bvid, owner: note.owner, pages: note.pages },
        selectedPages: note.pages,
        title: note.title,
        owner: note.owner,
        sections: note.sections,
        style: state.style,
        sourceMode: note.sourceMode || 'transcript',
      });
      commitNote({ ...local, qa: note.qa || [], annotations: note.annotations || {}, createdAt: note.createdAt }, '模型暂时不可用，已无缝切换为本地精编；课程原文与时间戳锚点完整保留。');
    } finally {
      state.busy = false;
      render();
    }
  };

  const askQuestion = async rawQuestion => {
    const question = String(rawQuestion || '').trim().slice(0, 1000);
    if (!question || state.busy) return;
    state.qaDraft = question;
    const hits = searchCourseEvidence(ensureIndex(), question, 4);
    state.busy = true;
    state.current = { question, evidence: hits, answer: '', source: '' };
    render();
    if (!hits.length) {
      state.current.answer = buildLocalEvidenceAnswer(question, hits);
      state.current.source = 'local';
      finishQuestion(question, state.current.answer, 'local', hits);
      state.busy = false;
      render();
      return;
    }
    const llmConfig = hooks.getLlmConfig?.() || null;
    if (!llmConfig) {
      state.current.answer = buildLocalEvidenceAnswer(question, hits);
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
    const context = hits.map(hit => `[${hit.ref}] [${hit.ts}] ${hit.heading}\n${hit.text}`).join('\n\n');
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
          userText: `${question}\n\n只依据参考段落回答，并用 [P1] 等编号引用；如果证据不足，请明确说明，不要补造课程内容。`,
          topic: note.title,
          material: `${note.summary}\n${(note.takeaways || []).join('\n')}`,
          context,
          mode: 'tutor',
          teachingStyle: 'rigorous',
          llmConfig,
        }),
      });
      if (!response.ok || (response.headers.get('content-type') || '').includes('application/json')) throw new Error('模型问答不可用');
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
    } catch {
      if (controller.signal.aborted && requestController !== controller) return;
      answer = buildLocalEvidenceAnswer(question, hits);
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
      refs: hits.map(hit => ({ ref: hit.ref, ts: hit.ts, startSec: hit.startSec, page: hit.page })),
      at: Date.now(),
    };
    note = { ...note, qa: [...(note.qa || []), item].slice(-8), updatedAt: Date.now() };
    state.note = note;
    searchIndex = null;
    store.updateSession(session.id, { courseNote: note });
  };

  const render = () => {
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
  return {
    refresh: render,
    destroy() {
      requestController?.abort();
      container.replaceChildren();
    },
  };
}
