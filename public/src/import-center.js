// import-center.js — 统一导入中心（题库 / 错题 / 作文 / 词书 / 精听语料）
// 复用 readDocFile (DOCX/PPTX/MD/TXT) 与 readPdf (PDF) 解析管线，纯 DOM 零 innerHTML。
import { el } from './dom.js';
import { ensureQuizMounted, getQuizApi, ensureVocabMounted, getVocabApi } from './views/modules.js';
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
];

async function extractFileText(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'pdf') {
    const { readPdf } = await import('./views/pdf-import.js');
    const res = await readPdf(file);
    return (res?.paragraphs || []).join('\n\n') || String(res?.text || '');
  }
  if (ext === 'docx' || ext === 'pptx') {
    const { readDocFile } = await import('./views/doc-import.js');
    const res = await readDocFile(file);
    return (res?.paragraphs || []).join('\n\n') || String(res?.text || '');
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
