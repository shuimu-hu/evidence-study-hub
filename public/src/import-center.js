// import-center.js — 统一导入中心（题库 / 错题 / 作文 / 词书 / 精听语料）
// 复用 readDocFile (DOCX/PPTX/MD/TXT) 与 readPdf (PDF) 解析管线，全部通过安全 DOM API 构建。
import { el, safeLink } from './dom.js';
import { askTutor, ensureQuizMounted, getQuizApi, ensureVocabMounted, getVocabApi } from './views/modules.js';
import * as store from './store.js';
import { buildCourseBundle, buildCourseSections, buildLocalCourseNote, formatTs, parseTranscript } from './course-ingest.js';
import * as vocabStore from '../modules/vocab/vocab-store.js';

const CUSTOM_ESSAYS_KEY = 'evidenceVocab.customEssays.v1';
const CUSTOM_CORPUS_KEY = 'evidenceVocab.customCorpus.v1';

const STOP_WORDS = new Set([
  'about', 'above', 'after', 'again', 'against', 'their', 'there', 'these', 'those',
  'which', 'where', 'while', 'would', 'could', 'should', 'other', 'every', 'first',
  'being', 'under', 'through', 'between', 'during', 'before', 'because', 'without',
  'within', 'however', 'therefore', 'although', 'through', 'people', 'students',
]);

const COMMON_HIGHLIGHTS = [
  'In recent years', 'Nowadays', 'However', 'Moreover', 'Furthermore', 'Nevertheless',
  'Therefore', 'In conclusion', 'To sum up', 'On the one hand', 'On the other hand',
  'From my perspective', 'In my view', 'To begin with', 'First and foremost', 'In addition',
  'As a result', 'For instance', 'For example', 'By contrast', 'In contrast', 'In particular',
  'contribute to', 'account for', 'lead to', 'result in', 'play a vital role', 'rather than',
  'as well as', 'provided that', 'not only', 'but also', 'take into consideration', 'it is advisable to',
];

const TYPES = [
  { id: 'mistakes', label: '错题导入', accept: '.docx,.pdf,.txt,.md,.csv,.json', hint: '支持 DOCX / PDF / TXT / MD / CSV（作业帮/Notion/Anki 表格）/ JSON，自动入错题本计入 2 次出库。' },
  { id: 'quiz', label: '题库整卷', accept: '.docx,.pdf,.txt,.md,.json', hint: '支持 DOCX / PDF / TXT / MD / JSON，自动按题号与选项切分整卷并入刷题书架。' },
  { id: 'essay', label: '作文范文', accept: '.docx,.pdf,.txt,.md,.json', hint: '支持 DOCX / PDF / TXT / MD / JSON（雅思 / 托福 / 考研 / 四六级），自动高亮连接词支持挖空背诵。' },
  { id: 'vocab', label: '英语词书', accept: '.csv,.txt,.json', hint: '支持 CSV / TXT / JSON（含 Anki 制表符导出），导入后直接出现在英语书架。' },
  { id: 'corpus', label: '精听短文', accept: '.docx,.pdf,.txt,.md', hint: '上传或粘贴任意英文短文，自动按句切分并智能选词生成挖空听写练习（浏览器 TTS 朗读）。' },
  { id: 'course', label: '网课收课', accept: '.srt,.vtt,.txt,.md,.docx,.pptx,.pdf', hint: '拉取 B 站公开分P 目录，无字幕也可按所选分P直接研学；补充 .srt/.vtt 字幕或 .docx/.pptx/.pdf 课件后，可升级为逐字时间戳笔记并联动思维导图、追问、验收题与复习卡。' },
];

const COURSE_SAMPLE_SRT = `1
00:00:00,000 --> 00:00:07,000
傅里叶变换把一个复杂信号拆成许多不同频率的简单波形。

2
00:00:07,000 --> 00:00:15,000
时域与频域不是两个世界，而是同一件事的两种看法。

3
00:01:35,000 --> 00:01:44,000
频域中的尖峰表示信号在这个频率上特别强。

4
00:03:05,000 --> 00:03:14,000
理解傅里叶变换的关键，是同时抓住分解、相位和叠加三个动作。`;

export function paragraphsToText(res) {
  const paragraphs = Array.isArray(res?.paragraphs) ? res.paragraphs : [];
  const text = paragraphs
    .map(item => typeof item === 'string' ? item : String(item?.text || ''))
    .map(item => item.trim())
    .filter(Boolean)
    .join('\n\n');
  return text || String(res?.text || '').trim();
}

async function extractFileText(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'pdf') {
    const { readPdf } = await import('./views/pdf-import.js');
    const res = await readPdf(file, { signal: new AbortController().signal, onPage: () => {} });
    const text = paragraphsToText(res);
    if (!text) throw new Error('该 PDF 未提取到可选中文字（可能是纯扫描图片），请粘贴文本或换用带文字层的 PDF。');
    return text;
  }
  if (ext === 'docx' || ext === 'pptx') {
    const { readDocFile } = await import('./views/doc-import.js');
    const res = await readDocFile(file);
    const text = paragraphsToText(res);
    if (!text) throw new Error('该文档未提取到有效文本内容。');
    return text;
  }
  return file.text();
}

function parseCsvRows(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n').filter(l => l.trim());
  return lines.map(line => {
    const out = [];
    let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = !inQ;
      } else if ((ch === ',' || ch === '\t') && !inQ) {
        out.push(cur.trim()); cur = '';
      } else cur += ch;
    }
    out.push(cur.trim());
    return out;
  });
}

async function parseQuestionsFromInput(rawText, ext) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return [];
  if (ext === 'json' || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.questions) ? parsed.questions : []);
      if (arr.length) return arr;
    } catch { /* 降级按纯文本切题 */ }
  }
  if (ext === 'csv') {
    const rows = parseCsvRows(trimmed);
    const body = rows.length >1 && /题干|题目|question|stem/i.test(rows[0][0] || '') ? rows.slice(1) : rows;
    return body.filter(r => r[0]).map((r, i) => ({
      id: i + 1,
      kind: 'subjective',
      stem: r[0],
      answer: r[1] || '（待补充参考答案）',
      explanation: r[2] || '',
      chapter: r[3] || '外部导入',
      type: '错题导入',
    }));
  }
  const { splitExamQuestions } = await import('./views/doc-import.js');
  const qs = splitExamQuestions(trimmed);
  if (qs && qs.length) return qs;
  // 兜底：按空行分段，每段一道错题/主观题
  return trimmed.split(/\n\s*\n+/).map(s => s.trim()).filter(Boolean).map((stem, i) => ({
    id: i + 1,
    kind: 'subjective',
    stem,
    answer: '（外部导入 · 可在作答后对照自评）',
    explanation: '',
    chapter: '外部导入',
    type: '外部错题',
  }));
}

function buildListeningPassage(title, level, rawText) {
  const clean = String(rawText || '').replace(/\s+/g, ' ').trim();
  const rawSents = clean.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(s => s.length >= 12);
  const sentences = rawSents.slice(0, 24).map(text => {
    const words = (text.match(/\b[A-Za-z]{5,}\b/g) || [])
      .filter(w => !STOP_WORDS.has(w.toLowerCase()));
    const uniq = [];
    for (const w of words) {
      if (!uniq.some(u => u.toLowerCase() === w.toLowerCase())) uniq.push(w);
      if (uniq.length >= 3) break;
    }
    return { text, blanks: uniq };
  });
  return {
    id: `custom-p-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: title || '自定义精听短文',
    level: level || '自定义',
    sentences,
    custom: true,
  };
}

function courseButton(label, className = 'm-btn') {
  const button = el('button', label, className);
  button.type = 'button';
  return button;
}

function renderCourseIngest(panel, hub, state) {
  const courses = store.getCourses();
  let autoSynthesizeCheckbox = null;
  const titleInput = el('input', undefined, 'ph-input ph-course-title');
  titleInput.placeholder = '笔记标题（留空使用网课标题或文件名）';
  titleInput.value = state.courseTitle || state.courseMeta?.title || '';
  titleInput.setAttribute('aria-label', '网课笔记标题');

  const sourceCard = el('section', undefined, 'ph-card ph-course-source');
  const sourceHead = el('div', undefined, 'ph-card-head');
  sourceHead.append(el('strong', 'B 站公开目录（可选）'), el('span', '只读取公开元数据，不下载字幕', 'ph-faint'));
  const sourceRow = el('div', undefined, 'ph-connect ph-course-source-row');
  const sourceInput = el('input', undefined, 'ph-input');
  sourceInput.type = 'text';
  sourceInput.placeholder = '粘贴 bilibili.com/video/BV... 链接或 BV 号';
  sourceInput.value = state.courseInput || '';
  sourceInput.setAttribute('aria-label', 'B 站视频链接或 BV 号');
  const fetchButton = courseButton(state.courseBusy ? '拉取中…' : '拉取目录', 'm-btn primary');
  fetchButton.disabled = !!state.courseBusy;
  const sourceStatus = el('p', state.courseStatus || '', 'ph-note ph-course-status');
  sourceInput.addEventListener('input', () => { state.courseInput = sourceInput.value; });
  sourceInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); fetchButton.click(); }
  });
  sourceRow.append(sourceInput, fetchButton);
  sourceCard.append(sourceHead, sourceRow, sourceStatus);

  const meta = state.courseMeta;
  const materials = state.courseMaterials || (state.courseMaterials = {});
  if (!(state.courseSelectedPages || []).includes(state.courseTargetPage)) state.courseTargetPage = state.courseSelectedPages?.[0] || null;
  if (meta?.bvid) {
    const metaInfo = el('div', undefined, 'ph-course-meta');
    const metaTitle = el('div', undefined, 'ph-course-meta-title');
    metaTitle.append(el('strong', meta.title), el('span', meta.bvid, 'ph-badge ph-muted'));
    const metaLine = el('p', `UP 主：${meta.owner} · 总时长：${formatTs(meta.duration)} · ${meta.pages.length} 个分P`, 'ph-desc');
    metaInfo.append(metaTitle, metaLine);
    const sourceLink = safeLink(meta.url, '打开 B 站原页', 'ph-course-source-link');
    if (sourceLink) metaInfo.append(sourceLink);
    if (meta.desc) metaInfo.append(el('p', meta.desc, 'ph-course-desc'));
    sourceCard.append(metaInfo);

    if (meta.pages.length) {
      const pageHead = el('div', undefined, 'ph-course-page-head');
      pageHead.append(el('span', '选择要收录的分P', 'ph-course-label'));
      const pageActions = el('div', undefined, 'ph-course-page-actions');
      const allButton = courseButton('全选', 'm-btn ph-btn ph-ghost');
      const noneButton = courseButton('清空', 'm-btn ph-btn ph-ghost');
      allButton.addEventListener('click', () => {
        if (state.courseSessionId) state.courseDirty = true;
        state.courseSelectedPages = meta.pages.map(page => page.page);
        renderImportCenter(panel, hub, state);
      });
      noneButton.addEventListener('click', () => {
        if (state.courseSessionId) state.courseDirty = true;
        state.courseSelectedPages = [];
        renderImportCenter(panel, hub, state);
      });
      pageActions.append(allButton, noneButton);
      pageHead.append(pageActions);
      const pageList = el('div', undefined, 'ph-course-pages' + (meta.pages.length > 12 ? ' is-scroll' : ''));
      for (const page of meta.pages) {
        const label = el('label', undefined, 'ph-course-page');
        const checkbox = el('input');
        checkbox.type = 'checkbox';
        checkbox.checked = (state.courseSelectedPages || []).includes(page.page);
        checkbox.setAttribute('aria-label', `选择分P ${page.page}：${page.part}`);
        checkbox.addEventListener('change', () => {
          const selected = new Set(state.courseSelectedPages || []);
          if (checkbox.checked) selected.add(page.page); else selected.delete(page.page);
          state.courseSelectedPages = [...selected].sort((a, b) => a - b);
          if (state.courseSessionId) state.courseDirty = true;
          renderImportCenter(panel, hub, state);
        });
        const material = materials[page.page];
        const materialStatus = material ? (material.timed ? '已导入字幕' : '已导入课件') : '仅目录';
        label.append(checkbox, el('span', `P${page.page} · ${page.part}`), el('span', materialStatus, material ? 'ph-badge ph-ok' : 'ph-badge ph-muted'));
        if (material) {
          const supplement = courseButton('补充材料', 'm-btn ph-btn ph-ghost');
          supplement.dataset.courseTarget = String(page.page);
          supplement.addEventListener('click', () => {
            state.courseTargetPage = page.page;
            state.courseText = material.text || '';
            state.courseExt = material.ext || '';
            renderImportCenter(panel, hub, state);
            panel.querySelector('.ph-course-textarea')?.focus();
          });
          label.append(supplement);
        }
        pageList.append(label);
      }
      sourceCard.append(pageHead, pageList);
      const shortcut = courseButton('按已选分P直接进入研学工作台 →', 'm-btn ph-course-shortcut');
      shortcut.dataset.action = 'course-outline-enter';
      shortcut.disabled = !(state.courseSelectedPages || []).length;
      shortcut.addEventListener('click', () => tutorButton.click());
      const shortcutNote = el('p', '无字幕也可直接研学；下方补充字幕或课件可升级为逐字时间戳溯源', 'ph-note ph-course-shortcut-note');
      sourceCard.append(shortcut, shortcutNote);
      if (store.llmReady() && !Object.keys(materials).length) {
        const autoLabel = el('label', undefined, 'ph-course-auto-synth');
        autoSynthesizeCheckbox = el('input');
        autoSynthesizeCheckbox.type = 'checkbox';
        autoSynthesizeCheckbox.checked = state.courseAutoSynthesize !== false;
        autoSynthesizeCheckbox.dataset.action = 'course-auto-synthesize';
        autoSynthesizeCheckbox.setAttribute('aria-label', '进入研学工作台后自动启动 AI 深度精编');
        autoSynthesizeCheckbox.addEventListener('change', () => {
          state.courseAutoSynthesize = autoSynthesizeCheckbox.checked;
        });
        autoLabel.append(autoSynthesizeCheckbox, el('span', '进入研学工作台后自动启动 AI 深度精编'));
        sourceCard.append(autoLabel);
      }
    }
  }

  fetchButton.addEventListener('click', async () => {
    const input = sourceInput.value.trim();
    if (!input) { sourceStatus.textContent = '请先粘贴 B 站完整链接或 BV 号。'; return; }
    state.courseBusy = true;
    state.courseStatus = '正在读取 B 站公开目录…';
    sourceStatus.textContent = state.courseStatus;
    fetchButton.disabled = true;
    fetchButton.textContent = '拉取中…';
    try {
      const response = await fetch('/api/course/bilibili-meta', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '公开目录读取失败，请稍后重试。');
      state.courseMaterials = {};
      state.courseText = '';
      state.courseExt = '';
      state.courseMeta = data;
      state.courseSessionId = null;
      state.courseDirty = false;
      state.courseAutoSynthesize = true;
      state.courseSelectedPages = data.pages?.length ? [data.pages[0].page] : [];
      state.courseTargetPage = state.courseSelectedPages[0] || null;
      state.courseStatus = `已读取「${data.title}」的 ${data.pages.length} 个分P。`;
      if (!state.courseTitle && !titleInput.value.trim()) {
        state.courseTitle = data.title;
      }
    } catch (error) {
      state.courseStatus = error.message || '公开目录读取失败，你仍可直接粘贴字幕。';
    } finally {
      state.courseBusy = false;
      renderImportCenter(panel, hub, state);
    }
  });

  const textCard = el('section', undefined, 'ph-card ph-course-text');
  textCard.append(el('div', undefined, 'ph-card-head'));
  textCard.firstChild.append(el('strong', '字幕 / 逐字稿'), el('span', '文件只在浏览器本机解析', 'ph-faint'));
  const linkedCourse = !!state.courseMeta?.bvid && (state.courseSelectedPages || []).length > 0;
  const targetPicker = el('label', undefined, 'ph-course-target');
  targetPicker.append(el('span', '本次材料所属分P'));
  const targetSelect = el('select', undefined, 'ph-input');
  for (const page of state.courseSelectedPages || []) {
    const option = el('option', `P${page} · ${state.courseMeta.pages.find(item => item.page === page)?.part || ''}`);
    option.value = String(page);
    targetSelect.append(option);
  }
  targetSelect.value = String(state.courseTargetPage || state.courseSelectedPages?.[0] || '');
  targetSelect.dataset.courseTarget = 'select';
  targetSelect.addEventListener('change', () => {
    state.courseTargetPage = Number(targetSelect.value);
    const material = materials[state.courseTargetPage];
    state.courseText = material?.text || '';
    state.courseExt = material?.ext || '';
    textarea.value = state.courseText;
    renderImportCenter(panel, hub, state);
  });
  targetPicker.append(targetSelect);
  if (linkedCourse) textCard.append(targetPicker);

  const drop = el('div', undefined, 'ph-drop ph-course-drop');
  drop.tabIndex = 0;
  drop.setAttribute('role', 'button');
  drop.setAttribute('aria-label', '上传或拖入网课字幕与逐字稿');
  drop.append(
    el('strong', state.importBusy ? '正在解析文件…' : '拖入或点击选择字幕 / 逐字稿'),
    el('span', '.SRT / .VTT / .TXT / .MD / .DOCX / .PPTX / .PDF · 仅在本机解析，不上传服务器'),
  );
  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = '.srt,.vtt,.txt,.md,.docx,.pptx,.pdf';
  fileInput.hidden = true;
  const textarea = el('textarea', undefined, 'ph-textarea ph-course-textarea');
  textarea.rows = 8;
  textarea.placeholder = '粘贴 .srt / .vtt 字幕、带 [mm:ss] 的课堂逐字稿，或普通文本…';
  textarea.value = state.courseText || '';
  const textTools = el('div', undefined, 'ph-course-text-tools');
  const sampleButton = courseButton('填入示例字幕', 'm-btn ph-btn ph-ghost');
  sampleButton.addEventListener('click', () => {
    state.courseExt = 'srt';
    state.courseText = COURSE_SAMPLE_SRT;
    state.courseNote = '已填入傅里叶变换示例字幕，可直接预览或送入 Studio。';
    textarea.value = COURSE_SAMPLE_SRT;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    status.textContent = state.courseNote;
    updatePreview();
  });
  textTools.append(sampleButton, el('span', '支持自动合并约 90 秒 / 280 字的细碎字幕', 'ph-faint'));

  const handleFile = async file => {
    if (!file) return;
    const targetPage = linkedCourse ? Number(targetSelect.value) : null;
    if (linkedCourse && !targetPage) {
      state.courseNote = '请先选择这份材料所属的分P。';
      renderImportCenter(panel, hub, state);
      return;
    }
    state.importBusy = true;
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    state.courseNote = `正在本机解析「${file.name}」${targetPage ? `（P${targetPage}）` : ''}…`;
    renderImportCenter(panel, hub, state);
    try {
      const text = await extractFileText(file);
      if (targetPage) {
        state.courseDirty = true;
        const parsed = parseTranscript(text, ext);
        const timed = parsed.some(section => section.hasTime !== false);
        materials[targetPage] = { page: targetPage, name: file.name, ext, text, sections: parsed, timed, updatedAt: Date.now() };
        state.courseTargetPage = targetPage;
        state.courseText = '';
        state.courseExt = '';
        state.courseNote = `已将「${file.name}」绑定到 P${targetPage}，其他分P保持不变。`;
      } else {
        state.courseText = text;
        state.courseExt = ext;
        state.courseNote = `已读取「${file.name}」（${text.length} 字）。`;
      }
      if (!state.courseTitle && !titleInput.value.trim()) state.courseTitle = file.name.replace(/\.[^.]+$/, '');
    } catch (error) {
      state.courseNote = `文件解析失败：${error.message}`;
    } finally {
      state.importBusy = false;
      renderImportCenter(panel, hub, state);
    }
  };
  fileInput.addEventListener('change', () => { void handleFile(fileInput.files?.[0]); fileInput.value = ''; });
  drop.addEventListener('click', () => { if (!state.importBusy) fileInput.click(); });
  drop.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); fileInput.click(); }
  });
  drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', event => {
    event.preventDefault(); drop.classList.remove('over');
    void handleFile(event.dataTransfer?.files?.[0]);
  });
  textCard.append(drop, fileInput, textarea, textTools);

  let courseSelect = null;
  if (courses.length) {
    const initialCourseId = courses.some(course => String(course.id) === String(state.courseCourseId)) ? String(state.courseCourseId) : '';
    const courseRow = el('div', undefined, 'ph-course-picker');
    courseRow.append(el('span', '关联课程（可选）'));
    const picker = el('div', undefined, 'ph-course-combobox');
    const trigger = courseButton('不关联课程', 'm-btn ph-input ph-course-select');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const menu = el('div', undefined, 'ph-course-options');
    menu.hidden = true;
    menu.setAttribute('role', 'listbox');
    const options = [{ id: '', name: '不关联课程' }, ...courses.map(course => ({ id: String(course.id), name: course.name || '未命名课程' }))];
    const selectCourse = (id, refresh = true) => {
      state.courseCourseId = id;
      trigger.textContent = options.find(option => option.id === id)?.name || '不关联课程';
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      for (const option of menu.children) option.setAttribute('aria-selected', String(option.dataset.value === id));
      if (refresh) updatePreview();
    };
    trigger.addEventListener('click', () => {
      menu.hidden = !menu.hidden;
      trigger.setAttribute('aria-expanded', String(!menu.hidden));
    });
    trigger.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        menu.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
      }
    });
    for (const option of options) {
      const item = courseButton(option.name, 'm-btn ph-course-option');
      item.dataset.value = option.id;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(option.id === initialCourseId));
      item.addEventListener('click', () => selectCourse(option.id));
      menu.append(item);
    }
    selectCourse(initialCourseId, false);
    picker.append(trigger, menu);
    courseRow.append(picker);
    textCard.append(courseRow);
    courseSelect = { get value() { return state.courseCourseId || ''; } };
  }

  const status = el('p', state.courseNote || '', 'ph-note ph-course-result');
  const previewCard = el('section', undefined, 'ph-card ph-course-preview');
  const previewHead = el('div', undefined, 'ph-card-head');
  const previewTitle = el('strong', '实时解析预览');
  const previewCount = el('span', '等待字幕或逐字稿', 'ph-badge ph-muted');
  previewHead.append(previewTitle, previewCount);
  const previewList = el('div', undefined, 'ph-course-preview-list');
  previewCard.append(previewHead, previewList);

  const actions = el('div', undefined, 'ph-course-actions');
  const tutorButton = courseButton('送入辅助学习 Studio', 'm-btn primary ph-course-primary');
  const materialButton = courseButton('存入课程材料库', 'm-btn');
  const cardsButton = courseButton('生成复习卡', 'm-btn');
  const exportButton = courseButton('导出 Markdown', 'm-btn');
  actions.append(tutorButton, materialButton, cardsButton, exportButton);

  const currentBundle = () => {
    const linked = !!state.courseMeta?.bvid && (state.courseSelectedPages || []).length > 0;
    const sections = linked ? [] : parseTranscript(textarea.value, state.courseExt || '');
    const sourceMode = linked && !Object.keys(materials).length ? 'outline' : 'transcript';
    const course = courses.find(item => String(item.id) === String(courseSelect?.value || state.courseCourseId || ''));
    return {
      sections: linked ? buildCourseSections({ meta: state.courseMeta, selectedPages: state.courseSelectedPages, sections, materials }) : sections,
      sourceMode,
      materials,
      bundle: buildCourseBundle({
        meta: state.courseMeta || {},
        selectedPages: state.courseSelectedPages || [],
        title: titleInput.value.trim() || state.courseMeta?.title || '网课学习笔记',
        courseId: course?.id || null,
        courseName: course?.name || '',
        sections,
        materials,
      }),
      courseName: course?.name || '',
    };
  };

  function updatePreview() {
    const { sections, sourceMode } = currentBundle();
    const selectedCount = (state.courseSelectedPages || []).length;
    const outlineMode = sourceMode === 'outline';
    tutorButton.textContent = state.courseSessionId
      ? (state.courseDirty ? '补充材料并更新原会话' : '返回原会话（未修改材料）')
      : state.courseMeta?.bvid ? `按已选 ${selectedCount} 个分P进入研学工作台` : '送入辅助学习 Studio';
    previewList.replaceChildren();
    previewCount.textContent = outlineMode
      ? `已选 ${selectedCount} 个分P目录（无字幕模式）`
      : sections.length ? `${sections.length} 个材料分段` : '等待字幕或逐字稿';
    for (const button of [tutorButton, materialButton, cardsButton, exportButton]) button.disabled = sections.length === 0;
    if (!sections.length) {
      previewList.append(el('p', state.courseMeta?.bvid ? '勾选至少一个分P即可直接研学，或粘贴字幕 / 逐字稿获取时间戳溯源。' : '粘贴字幕或逐字稿后，这里会实时显示时间戳、小标题与正文摘要。', 'ph-note'));
      return;
    }
    for (const section of sections) {
      const page = section.page || state.courseSelectedPages?.[0] || state.courseMeta?.pages?.[0]?.page || 1;
      const jumpUrl = state.courseMeta?.bvid
        ? (section.sourceKind === 'outline' || section.hasTime === false
          ? `https://www.bilibili.com/video/${state.courseMeta.bvid}?p=${page}`
          : `https://www.bilibili.com/video/${state.courseMeta.bvid}?p=${page}&t=${Math.floor(section.startSec)}`)
        : '';
      const row = el('article', undefined, 'ph-course-preview-item');
      const badgeText = section.sourceKind === 'outline' || section.hasTime === false ? `P${page}` : `P${page} · ${section.ts}`;
      let badge = jumpUrl ? safeLink(jumpUrl, badgeText, 'ph-course-ts') : el('span', badgeText, 'ph-course-ts');
      if (!badge) badge = el('span', section.ts, 'ph-course-ts');
      row.append(badge, el('strong', section.heading, 'ph-course-preview-heading'));
      if (section.sourceName) row.append(el('span', section.sourceName, 'ph-faint'));
      row.append(el('p', section.text.length > 180 ? `${section.text.slice(0, 180)}…` : section.text, 'ph-course-preview-text'));
      previewList.append(row);
    }
  }

  titleInput.addEventListener('input', () => {
    state.courseTitle = titleInput.value;
    if (state.courseSessionId) state.courseDirty = true;
    updatePreview();
  });
  textarea.addEventListener('input', () => {
    state.courseText = textarea.value;
    if (linkedCourse && targetSelect.value) {
      state.courseDirty = true;
      const page = Number(targetSelect.value);
      if (textarea.value.trim()) {
        const parsed = parseTranscript(textarea.value, state.courseExt || '');
        materials[page] = { page, name: materials[page]?.name || `P${page} 粘贴材料`, ext: state.courseExt || '', text: textarea.value, sections: parsed, timed: parsed.some(section => section.hasTime !== false), updatedAt: Date.now() };
      } else delete materials[page];
    }
    updatePreview();
  });
  tutorButton.addEventListener('click', async () => {
    const { sections, bundle, courseName, sourceMode, materials } = currentBundle();
    if (!sections.length) return;
    const title = titleInput.value.trim() || state.courseMeta?.title || '网课学习笔记';
    const existing = state.courseSessionId
      ? JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(item => item.id === state.courseSessionId)
      : null;
    if (existing && !state.courseDirty) {
      state.courseSessionId = existing.id;
      const courseNote = {
        ...existing.courseNote,
        autoSynthesize: !!(sourceMode === 'outline' && autoSynthesizeCheckbox?.checked),
      };
      const { updateSession } = await import('../modules/tutor/tutor-store.js');
      updateSession(existing.id, { courseNote });
      void askTutor({
        sourceModule: '网课收课',
        title: existing.title,
        topic: existing.topic || existing.title,
        courseName: existing.courseName,
        courseNote,
        sessionId: existing.id,
        material: existing.material,
        openMindmap: false,
      });
      hub.closeModals();
      return;
    }
    const courseNote = buildLocalCourseNote({
      meta: state.courseMeta || {},
      selectedPages: state.courseSelectedPages || [],
      title,
      owner: state.courseMeta?.owner || '',
      sections,
      materials,
      previousNote: existing?.courseNote,
      sessionId: existing?.id,
      style: 'exam',
      sourceMode,
    });
    courseNote.autoSynthesize = !!(sourceMode === 'outline' && autoSynthesizeCheckbox?.checked);
    if (existing) {
      courseNote.qa = existing.courseNote?.qa || [];
      const { updateSession } = await import('../modules/tutor/tutor-store.js');
      updateSession(existing.id, { courseNote, material: bundle.material, title });
    }
    state.courseSessionId = existing?.id || null;
    state.courseDirty = false;
    void askTutor({
      sourceModule: '网课收课',
      title,
      topic: title,
      courseName,
      courseNote,
      sessionId: existing?.id,
      material: bundle.material,
      goals: ['梳理本节知识脉络', '厘清关键概念与易错点', '完成 3 道验收题自测'],
      openMindmap: false,
    });
    hub.closeModals();
  });
  materialButton.addEventListener('click', () => {
    const { sections, bundle } = currentBundle();
    if (!sections.length) return;
    const title = titleInput.value.trim() || state.courseMeta?.title || '网课学习笔记';
    const course = courses.find(item => String(item.id) === String(courseSelect?.value || state.courseCourseId || ''));
    const result = store.addMaterial({ title, courseId: course?.id || null, fileType: 'paste', paragraphs: bundle.paragraphs });
    state.courseNote = result.error || `已存入课程材料库「${title}」。`;
    status.textContent = state.courseNote;
  });
  cardsButton.addEventListener('click', () => {
    const { sections, bundle } = currentBundle();
    if (!sections.length) return;
    for (const card of bundle.reviewCards) store.addReviewCard(card);
    state.courseNote = `已生成并存入 ${bundle.reviewCards.length} 张带时间戳溯源的复习卡。`;
    status.textContent = state.courseNote;
  });
  exportButton.addEventListener('click', () => {
    const { sections, bundle } = currentBundle();
    if (!sections.length) return;
    const title = titleInput.value.trim() || state.courseMeta?.title || '网课学习笔记';
    const safeName = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 80) || '网课笔记';
    const blob = new Blob([bundle.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = el('a');
    link.href = url;
    link.download = `网课笔记-${safeName}.md`;
    link.style.display = 'none';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    state.courseNote = `已导出「网课笔记-${safeName}.md」。`;
    status.textContent = state.courseNote;
  });

  panel.append(
    titleInput,
    sourceCard,
    textCard,
    status,
    previewCard,
    actions,
  );
  updatePreview();
}

export function renderImportCenter(panel, hub, state) {
  panel.replaceChildren();
  const typeId = TYPES.some(t => t.id === state.importType) ? state.importType : 'mistakes';
  state.importType = typeId;
  const spec = TYPES.find(t => t.id === typeId);

  const typeBar = el('div', undefined, 'ph-imp-types');
  typeBar.setAttribute('role', 'tablist');
  for (const t of TYPES) {
    const b = el('button', t.label, 'm-btn ph-btn ph-imp-tab' + (t.id === typeId ? ' active' : ''));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(t.id === typeId));
    b.addEventListener('click', () => {
      state.importType = t.id;
      state.importNote = '';
      renderImportCenter(panel, hub, state);
    });
    typeBar.append(b);
  }
  panel.append(typeBar, el('p', spec.hint, 'ph-desc'));
  if (typeId === 'course') {
    renderCourseIngest(panel, hub, state);
    return;
  }

  const nameRow = el('div', undefined, 'ph-imp-row');
  const nameInp = el('input', undefined, 'ph-input');
  nameInp.placeholder = typeId === 'mistakes' ? '错题集名称（默认：外部导入错题）'
    : typeId === 'quiz' ? '题库名称（留空使用文件名）'
    : typeId === 'essay' ? '作文标题（如：IELTS Task 2 · AI Education）'
    : typeId === 'vocab' ? '词书名称（如：专业英语核心词）'
    : '精听短文标题（如：Nature Editorial）';
  nameInp.value = state.importName || '';
  nameInp.addEventListener('input', () => { state.importName = nameInp.value; });
  nameRow.append(nameInp);

  let levelSel = null;
  if (typeId === 'essay' || typeId === 'corpus') {
    levelSel = el('select', undefined, 'ph-input ph-imp-level');
    for (const lv of ['雅思', '托福', '考研', 'CET-4', 'CET-6', '自定义']) {
      const o = el('option', lv); o.value = lv; levelSel.append(o);
    }
    levelSel.value = state.importLevel || '雅思';
    levelSel.addEventListener('change', () => { state.importLevel = levelSel.value; });
    nameRow.append(levelSel);
  }
  panel.append(nameRow);

  const drop = el('div', undefined, 'ph-drop');
  drop.tabIndex = 0;
  drop.setAttribute('role', 'button');
  drop.append(
    el('strong', state.importBusy ? '正在解析文件…' : '拖入或点击选择文件'),
    el('span', `${spec.accept.replace(/\./g, '').toUpperCase().replace(/,/g, ' / ')} · 仅在本机解析，不上传服务器`),
  );
  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = spec.accept;
  fileInput.hidden = true;

  const ta = el('textarea', undefined, 'ph-textarea');
  ta.rows = 7;
  ta.placeholder = typeId === 'vocab'
    ? '或直接粘贴词表（每行一个：单词 + Tab/逗号 + 释义，如：ephemeral, 短暂的）…'
    : typeId === 'essay' || typeId === 'corpus'
    ? '或直接粘贴英文正文（空行分段）…'
    : '或直接粘贴题目文本 / JSON / CSV（支持 1. 2. 题号与 A. B. C. D. 选项自动切分）…';
  ta.value = state.importText || '';
  ta.addEventListener('input', () => { state.importText = ta.value; });

  const statusEl = el('p', state.importNote || '', 'ph-note');

  const handleFile = async (file) => {
    if (!file) return;
    state.importBusy = true;
    state.importExt = (file.name.split('.').pop() || '').toLowerCase();
    if (!nameInp.value.trim()) {
      state.importName = file.name.replace(/\.[^.]+$/, '');
      nameInp.value = state.importName;
    }
    statusEl.textContent = `正在解析「${file.name}」…`;
    try {
      const text = await extractFileText(file);
      state.importText = text;
      ta.value = text;
      state.importNote = `已读取「${file.name}」（${text.length} 字），核对后点击下方按钮即可入库。`;
    } catch (err) {
      state.importNote = `文件解析失败：${err.message}`;
    } finally {
      state.importBusy = false;
      renderImportCenter(panel, hub, state);
    }
  };

  fileInput.addEventListener('change', () => { void handleFile(fileInput.files?.[0]); fileInput.value = ''; });
  drop.addEventListener('click', () => { if (!state.importBusy) fileInput.click(); });
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => {
    e.preventDefault(); drop.classList.remove('over');
    void handleFile(e.dataTransfer?.files?.[0]);
  });

  const actions = el('div', undefined, 'ph-imp-actions');
  const submit = el('button', typeId === 'mistakes' ? '导入到错题本'
    : typeId === 'quiz' ? '导入到刷题书架'
    : typeId === 'essay' ? '导入到作文工坊'
    : typeId === 'vocab' ? '导入到英语书架'
    : '导入到精听挖空', 'm-btn primary');
  submit.type = 'button';
  submit.addEventListener('click', async () => {
    const raw = (ta.value || '').trim();
    if (!raw) { statusEl.textContent = '请先选择文件或粘贴内容。'; return; }
    const title = nameInp.value.trim();
    submit.disabled = true;
    try {
      if (typeId === 'mistakes' || typeId === 'quiz') {
        const qs = await parseQuestionsFromInput(raw, state.importExt || '');
        if (!qs.length) throw new Error('未能识别出有效题目，请检查格式。');
        hub.showView('practice');
        await ensureQuizMounted();
        const api = getQuizApi();
        if (typeId === 'mistakes') api?.importMistakes(title || '外部导入错题', qs);
        else api?.importAndDrill(title || '自定义导入题库', qs);
        state.importText = ''; state.importName = ''; state.importNote = '';
        hub.closeModals();
      } else if (typeId === 'essay') {
        const paras = raw.split(/\n\s*\n+/).map(s => s.trim()).filter(Boolean);
        const essayList = [];
        if ((state.importExt === 'json' || raw.startsWith('{') || raw.startsWith('['))) {
          try {
            const p = JSON.parse(raw);
            const arr = Array.isArray(p) ? p : (Array.isArray(p?.essays) ? p.essays : [p]);
            for (const it of arr) {
              const ps = Array.isArray(it?.paragraphs) ? it.paragraphs : String(it?.text || it?.body || '').split(/\n\s*\n+/).filter(Boolean);
              if (it?.title && ps.length) {
                const lower = ps.join(' ').toLowerCase();
                essayList.push({
                  id: `custom-essay-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  title: String(it.title).trim(),
                  level: String(it.level || levelSel?.value || '自定义'),
                  topic: String(it.topic || '导入范文'),
                  prompt: String(it.prompt || ''),
                  paragraphs: ps.map(String),
                  highlights: Array.isArray(it.highlights) && it.highlights.length ? it.highlights : COMMON_HIGHLIGHTS.filter(h => lower.includes(h.toLowerCase())),
                  structure: [], sentences: [], custom: true,
                });
              }
            }
          } catch { /* 走纯文本 */ }
        }
        if (!essayList.length) {
          const lower = paras.join(' ').toLowerCase();
          essayList.push({
            id: `custom-essay-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            title: title || paras[0].slice(0, 48),
            level: levelSel?.value || '自定义',
            topic: '导入范文',
            prompt: '',
            paragraphs: paras,
            highlights: COMMON_HIGHLIGHTS.filter(h => lower.includes(h.toLowerCase())),
            structure: [], sentences: [], custom: true,
          });
        }
        const cur = JSON.parse(localStorage.getItem(CUSTOM_ESSAYS_KEY) || '[]');
        localStorage.setItem(CUSTOM_ESSAYS_KEY, JSON.stringify([...essayList, ...(Array.isArray(cur) ? cur : [])]));
        hub.showView('vocab');
        await ensureVocabMounted();
        const vApi = getVocabApi();
        vApi?.reloadCustomEssays?.(essayList[0].id);
        vApi?.switchTab?.('writing');
        state.importText = ''; state.importName = ''; state.importNote = '';
        hub.closeModals();
      } else if (typeId === 'vocab') {
        const ext = state.importExt === 'json' || raw.startsWith('[') || raw.startsWith('{') ? 'json'
          : state.importExt === 'csv' || raw.includes(',') ? 'csv' : 'txt';
        const entries = vocabStore.parseImportText(raw, ext);
        const bookName = vocabStore.saveCustomBook(title || `导入词书 ${new Date().toLocaleDateString('zh-CN')}`, entries);
        hub.showView('vocab');
        await ensureVocabMounted();
        await getVocabApi()?.setBook(`custom:${bookName}`);
        state.importText = ''; state.importName = ''; state.importNote = '';
        hub.closeModals();
      } else if (typeId === 'corpus') {
        const passage = buildListeningPassage(title, levelSel?.value, raw);
        if (!passage.sentences.length) throw new Error('未识别到英文句子（每句需以 . ! ? 结尾且不少于 12 字符）。');
        const cur = JSON.parse(localStorage.getItem(CUSTOM_CORPUS_KEY) || 'null') || { sentences: [], passages: [] };
        cur.passages = [passage, ...(Array.isArray(cur.passages) ? cur.passages : [])];
        localStorage.setItem(CUSTOM_CORPUS_KEY, JSON.stringify(cur));
        hub.showView('vocab');
        await ensureVocabMounted();
        const vApi = getVocabApi();
        vApi?.switchTab?.('deep');
        vApi?.reloadDeepCorpus?.('listening');
        state.importText = ''; state.importName = ''; state.importNote = '';
        hub.closeModals();
      }
    } catch (err) {
      statusEl.textContent = `导入失败：${err.message}`;
    } finally {
      submit.disabled = false;
    }
  });

  const clearBtn = el('button', '清空内容', 'm-btn');
  clearBtn.type = 'button';
  clearBtn.addEventListener('click', () => {
    state.importText = ''; state.importName = ''; state.importNote = '';
    renderImportCenter(panel, hub, state);
  });
  actions.append(clearBtn, submit);
  panel.append(drop, fileInput, ta, statusEl, actions);
}
