// 模块 2：依据核查（左原文证据库 · 右核查审阅台，真实本地材料工作台）
import { byId, el } from '../dom.js';
import { getJson } from '../api.js';
import * as store from '../store.js';
import { openReviewCardsDialog, askTutor } from './modules.js';

const labels = {
  supported: '有证据支持',
  insufficient: '当前证据不足',
  contradicted: '与原文矛盾',
};

// ---- 一手检索 → 依据核查 联动入口 ----
let incomingApply = null;
export function sendToVerify(payload) {
  if (incomingApply) incomingApply(payload);
}

// ---- 命令面板 / 课程空间 → 依据核查 载入本地材料 ----
let incomingMaterial = null;
export function openMaterial(id) {
  if (incomingMaterial) incomingMaterial(id);
}

// ---- 轻量 BM25 相关度打分（免 Key，纯前端） ----
function tokenize(text) {
  const tokens = (String(text).toLowerCase().match(/[a-z0-9]+/g) || []);
  const cjkRuns = String(text).match(/[一-鿿]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) tokens.push(run);
    for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
  }
  return tokens;
}
function bm25Scores(claim, paragraphs) {
  const query = [...new Set(tokenize(claim))];
  const docs = paragraphs.map(p => tokenize(p.text));
  const N = docs.length;
  const avgdl = docs.reduce((s, d) => s + d.length, 0) / (N || 1);
  const df = new Map();
  for (const doc of docs) {
    for (const t of new Set(doc)) df.set(t, (df.get(t) || 0) + 1);
  }
  const k1 = 1.5, b = 0.75;
  return paragraphs.map((p, i) => {
    const doc = docs[i];
    const tf = new Map();
    for (const t of doc) tf.set(t, (tf.get(t) || 0) + 1);
    let score = 0;
    for (const t of query) {
      const f = tf.get(t) || 0;
      if (!f) continue;
      const n = df.get(t) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * doc.length / (avgdl || 1)));
    }
    return { id: p.id, score };
  });
}

export function initVerify(hub) {
  const live = {
    claim: '',
    material: '',
    paragraphs: [],
    selected: new Set(),
    round: null,
    recall: null,
    fileType: 'paste',
  };
  let claimMode = 'single';
  let config;
  let pending;
  let failure;
  let pdfLoad;
  let pdfDoc = null;   // 当前载入 PDF 的内存句柄（不进 localStorage），供「查看原页」Canvas 对照
  let cardMessage = '';
  const draft = { items: [], running: false, stopped: false, controller: null, text: '', capNote: '', source: 'paste', candidates: [], importNote: '', maxSelect: 15 };
  let draftSeq = 0;
  let draftImport = null;

  function releasePdfDoc() {
    if (!pdfDoc) return;
    const doc = pdfDoc;
    pdfDoc = null;
    closePdfPreview();
    import('./pdf-import.js').then(m => m.releasePdfDoc(doc)).catch(() => {});
  }

  // ---- PDF 原页 Canvas 视觉对照面板 ----
  let previewPanel = null;
  const preview = { page: 1, scale: 1.4, quote: '', token: 0 };
  function ensurePreviewPanel() {
    if (previewPanel) return previewPanel;
    const panel = el('div', undefined, 'pdf-page-preview');
    panel.id = 'pdfPagePreview';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'PDF 原页对照预览');
    const head = el('div', undefined, 'pdf-pp-head');
    const title = el('strong', '', 'pdf-pp-title');
    const close = el('button', '✕ 关闭', 'pdf-pp-btn');
    close.type = 'button';
    close.addEventListener('click', closePdfPreview);
    head.append(title, close);
    const hint = el('p', '', 'pdf-pp-hint');
    const body = el('div', undefined, 'pdf-pp-body');
    const canvas = el('canvas', undefined, 'pdf-pp-canvas');
    body.append(canvas);
    const foot = el('div', undefined, 'pdf-pp-foot');
    const prev = el('button', '‹ 上一页', 'pdf-pp-btn');
    prev.type = 'button';
    prev.addEventListener('click', () => gotoPreviewPage(preview.page - 1));
    const next = el('button', '下一页 ›', 'pdf-pp-btn');
    next.type = 'button';
    next.addEventListener('click', () => gotoPreviewPage(preview.page + 1));
    const zoomOut = el('button', '− 缩小', 'pdf-pp-btn');
    zoomOut.type = 'button';
    zoomOut.addEventListener('click', () => { preview.scale = Math.max(0.6, preview.scale - 0.3); void paintPreview(); });
    const zoomIn = el('button', '+ 放大', 'pdf-pp-btn');
    zoomIn.type = 'button';
    zoomIn.addEventListener('click', () => { preview.scale = Math.min(3, preview.scale + 0.3); void paintPreview(); });
    const pageLabel = el('span', '', 'pdf-pp-page');
    foot.append(prev, pageLabel, next, zoomOut, zoomIn);
    panel.append(head, hint, body, foot);
    document.body.append(panel);
    previewPanel = { panel, title, hint, canvas, prev, next, pageLabel };
    return previewPanel;
  }

  async function paintPreview() {
    if (!pdfDoc || !previewPanel) return;
    const ui = previewPanel;
    const token = ++preview.token;
    ui.pageLabel.textContent = `物理页 ${preview.page} / ${pdfDoc.numPages}`;
    ui.prev.disabled = preview.page <= 1;
    ui.next.disabled = preview.page >= pdfDoc.numPages;
    try {
      const { renderPdfPage } = await import('./pdf-import.js');
      if (token !== preview.token || !pdfDoc) return;
      await renderPdfPage(pdfDoc, preview.page, ui.canvas, preview.scale);
    } catch {
      if (token === preview.token) ui.hint.textContent = '本页渲染失败，可尝试翻页或重新导入 PDF。';
    }
  }

  function gotoPreviewPage(n) {
    if (!pdfDoc) return;
    preview.page = Math.max(1, Math.min(pdfDoc.numPages, n));
    void paintPreview();
  }

  function openPdfPreview(pageNumber, quote) {
    if (!pdfDoc) return;
    const ui = ensurePreviewPanel();
    preview.page = Math.max(1, Math.min(pdfDoc.numPages, pageNumber));
    preview.quote = quote || '';
    ui.title.textContent = `PDF 原页对照 · ${live.pdfName || '当前文档'}`;
    ui.hint.textContent = preview.quote
      ? `命中引文：“${preview.quote.slice(0, 120)}${preview.quote.length > 120 ? '…' : ''}” — 请在原页中直观核对。`
      : '对照原页版式与上下文，核对左侧文字提取是否完整。';
    ui.panel.hidden = false;
    void paintPreview();
  }

  function closePdfPreview() {
    if (previewPanel) previewPanel.panel.hidden = true;
    preview.token++;
  }

  function pdfPageOf(paragraphId) {
    const m = String(paragraphId || '').match(/^pdf-(\d+)-/);
    return m ? Number(m[1]) : 0;
  }

  function viewPageButton(paragraphId, quote) {
    const page = pdfPageOf(paragraphId);
    if (!pdfDoc || !page) return null;
    const btn = el('button', '查看原页', 'view-page-btn');
    btn.type = 'button';
    btn.title = `渲染 PDF 物理第 ${page} 页，与核查结论直观对照`;
    btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openPdfPreview(page, quote); });
    return btn;
  }

  function stopRequest() {
    pending?.controller.abort();
    pending = undefined;
    failure = undefined;
  }

  function resetRound() {
    stopRequest();
    const selection = live.round ? live.round.ids : live.selected;
    live.selected = new Set(selection);
    live.round = null;
    live.recall = null;
    cardMessage = '';
  }

  // ---- 左栏折叠 / 展开 ----
  const viewRoot = byId('view-verify');
  const leftToggle = byId('verify-left-toggle');
  function setLeftCollapsed(collapsed) {
    viewRoot.classList.toggle('left-collapsed', collapsed);
    leftToggle.setAttribute('aria-expanded', String(!collapsed));
    leftToggle.textContent = collapsed ? '⟩ 展开原文栏' : '⟨ 折叠原文栏';
  }
  leftToggle.addEventListener('click', () => setLeftCollapsed(!viewRoot.classList.contains('left-collapsed')));
  function expandLeft() {
    if (viewRoot.classList.contains('left-collapsed')) setLeftCollapsed(false);
  }

  // ---- 智能召回：BM25 打分 → Top-5 置顶 + 自动勾选 ----
  function smartRecall() {
    const claim = live.claim.trim();
    if (!claim || live.paragraphs.length < 2 || pending || pdfLoad) return;
    const scored = bm25Scores(claim, live.paragraphs).sort((a, b) => b.score - a.score);
    const max = scored[0]?.score || 0;
    const top = scored.filter(s => s.score > 0).slice(0, 5);
    if (!top.length) {
      live.recall = { scores: {}, topIds: [], message: '没有段落与汇报句存在关键词重合，请检查汇报句或补充原文。' };
      render();
      return;
    }
    const scores = {};
    for (const s of scored) scores[s.id] = max > 0 ? s.score / max : 0;
    const topIds = top.map(s => s.id);
    const topSet = new Set(topIds);
    live.paragraphs = [
      ...topIds.map(id => live.paragraphs.find(p => p.id === id)),
      ...live.paragraphs.filter(p => !topSet.has(p.id)),
    ];
    const kept = live.round ? [...live.round.ids] : [];
    live.selected = new Set([...kept, ...topIds]);
    live.recall = {
      scores, topIds,
      message: `已按 BM25 相关度置顶并勾选 Top ${top.length} 段（免 Key 本地打分），可手动微调勾选。`,
    };
    render();
  }

  async function refreshConfig() {
    try {
      config = await getJson('/api/config');
    } catch {
      config = undefined;
    }
    renderMode();
  }

  function syncInputs() {
    byId('claim').value = live.claim;
    byId('material').value = live.material;
    byId('draft-input').value = draft.text;
  }

  function renderMode() {
    const isBatch = claimMode === 'batch';
    byId('claim-single').setAttribute('aria-pressed', String(!isBatch));
    byId('claim-batch').setAttribute('aria-pressed', String(isBatch));
    byId('single-claim-box').hidden = isBatch;
    byId('draft-box').hidden = !isBatch;
    byId('save-material').hidden = !(live.paragraphs.length && !live.materialDirty);
    byId('mode-description').textContent = isBatch
      ? '整篇批量体检：粘贴或导入整篇论文，本地免 Key 抽句打分，逐句召回原文核查，汇总看板一键导出。'
      : '左栏拖入或粘贴原文，右栏填入汇报句，逐句判定并溯源原段。';
    let modelLabel;
    const profile = store.activeProfile();
    if (store.llmReady()) modelLabel = `模型分析 · ${profile.name || profile.model}`;
    else if (config?.configured === true) modelLabel = config.model ? `模型分析 · ${config.model}（服务端兜底）` : '模型分析（服务端兜底）';
    else if (config?.configured === false) modelLabel = '模型分析 · 尚未配置，请在右上角设置';
    else modelLabel = '模型连接状态未知';
    const resolvedModel = live.round?.response.model;
    if (resolvedModel) modelLabel = `模型分析 · ${resolvedModel}`;
    byId('feedback-mode').textContent = isBatch ? modelLabel + ' · 整篇体检' : modelLabel;
    byId('draft-run').disabled = draft.running;
    byId('draft-stop').hidden = !draft.running;
    const finished = draft.items.filter(i => i.status === 'done' || i.status === 'error').length;
    const stopped = draft.items.filter(i => i.status === 'stopped').length;
    byId('draft-progress').textContent = draft.running || finished || stopped
      ? `已完成 ${finished} / ${draft.items.length}${stopped ? ` · 已停止 ${stopped}` : ''}${draft.capNote ? ' · ' + draft.capNote : ''}`
      : draft.capNote || '';
    renderDraftSource();
  }

  // ---- 整篇体检来源：手动粘贴 / 导入稿件对照核查 / 单篇论文一键自检 ----
  function renderDraftSource() {
    const src = draft.source;
    byId('draft-src-paste').setAttribute('aria-pressed', String(src === 'paste'));
    byId('draft-src-paper').setAttribute('aria-pressed', String(src === 'paper'));
    byId('draft-src-self').setAttribute('aria-pressed', String(src === 'self'));
    byId('draft-paste-box').hidden = src !== 'paste';
    byId('draft-import-box').hidden = src === 'paste';
    byId('draft-drop-hint').textContent = src === 'self'
      ? '只上传 1 份自己的论文：摘要/结论/讨论 → 候选断言，方法/实验/结果 → 左栏依据'
      : '.pdf / .docx / .md / .txt · 左栏放参考文献 / 实验记录，本地免 Key 清洗 + 风险打分';
    byId('draft-import-status').textContent = draft.importNote;
    renderDraftCandidates();
  }

  function updateCandCount() {
    const n = draft.candidates.filter(c => c.selected).length;
    byId('draft-cand-count').textContent = `已选 ${n} / ${draft.maxSelect} · 共 ${draft.candidates.length} 个候选`;
  }

  function renderDraftCandidates() {
    const wrap = byId('draft-candidates');
    const list = byId('draft-cand-list');
    wrap.hidden = !draft.candidates.length;
    list.replaceChildren();
    if (!draft.candidates.length) return;
    updateCandCount();
    for (const c of draft.candidates) {
      const row = el('label', undefined, 'draft-cand');
      const input = el('input');
      input.type = 'checkbox';
      input.checked = c.selected;
      input.onchange = () => {
        if (input.checked && draft.candidates.filter(x => x.selected).length >= draft.maxSelect) {
          input.checked = false;
          byId('draft-progress').textContent = `单批最多勾选 ${draft.maxSelect} 句，请先取消部分候选再勾选。`;
          return;
        }
        c.selected = input.checked;
        updateCandCount();
      };
      const body = el('span', undefined, 'draft-cand-body');
      const meta = el('span', undefined, 'draft-cand-meta');
      meta.append(el('span', `风险 ${c.score}`, 'cand-score' + (c.score >= 6 ? ' high' : c.score >= 3 ? ' mid' : '')));
      for (const t of c.tags) meta.append(el('span', t, 'cand-tag'));
      if (c.claimZone) meta.append(el('span', '摘要/结论区', 'cand-tag zone'));
      if (c.paragraphLabel) meta.append(el('span', c.paragraphLabel, 'cand-src'));
      body.append(meta, el('span', c.text, 'draft-cand-text'));
      row.append(input, body);
      list.append(row);
    }
  }

  function setDraftSource(next) {
    if (draft.source === next) return;
    stopDraft();
    stopDraftImport();
    draft.source = next;
    draft.items = [];
    draft.candidates = [];
    draft.importNote = '';
    render();
  }

  function stopDraftImport() {
    if (!draftImport) return;
    draftImport.abort();
    draftImport = null;
  }

  function releaseDraftDoc(doc) {
    if (doc) import('./pdf-import.js').then(m => m.releasePdfDoc(doc)).catch(() => {});
  }

  // 导入稿件 → 清洗 → （自检：章节分流载入左栏）→ 风险打分候选清单
  async function applyDraftPaper(paragraphs, name, kind, doc) {
    const audit = await import('./paper-audit.js');
    const cleaned = audit.cleanPaperParagraphs(paragraphs);
    const removed = cleaned.removedTail + cleaned.removedNoise;
    if (!cleaned.paragraphs.length) {
      releaseDraftDoc(doc);
      draft.importNote = '清洗后没有可用正文段落，请检查文件。';
      render();
      return;
    }
    if (draft.source === 'self') {
      const split = audit.splitPaperForSelfAudit(cleaned.paragraphs);
      if (split.error) {
        releaseDraftDoc(doc);
        draft.importNote = split.error;
        render();
        return;
      }
      stopRequest();
      resetRound();
      releasePdfDoc();
      if (doc) pdfDoc = doc;
      live.paragraphs = split.evidenceParas;
      live.selected = defaultPdfSelection(split.evidenceParas);
      live.materialDirty = false;
      live.pasteMessage = '';
      live.fileType = kind;
      live.pdfName = name;
      live.pdfMessage = `单篇自检 · 已从「${name}」自动载入正文依据 ${split.evidenceParas.length} 段。${split.note}`;
      const res = audit.extractScoredClaims(split.claimParas.map(p => ({ ...p, claimZone: true })));
      draft.candidates = res.candidates;
      draft.maxSelect = res.maxSelect;
      draft.importNote = res.candidates.length
        ? `已从「${name}」抽出 ${res.sentenceCount} 句（清洗噪点 ${removed} 段），候选断言 ${res.candidates.length} 个，默认勾选 Top ${Math.min(res.defaultSelect, res.candidates.length)}。${split.fallbackUsed ? split.note : ''}`
        : '摘要/结论区未抽到可核查断言，可改用「导入稿件对照核查」或手动粘贴。';
    } else {
      const res = audit.extractScoredClaims(cleaned.paragraphs);
      draft.candidates = res.candidates;
      draft.maxSelect = res.maxSelect;
      draft.importNote = res.candidates.length
        ? `已从「${name}」拆出 ${res.sentenceCount} 句（清洗噪点 ${removed} 段），筛出 ${res.totalCandidates} 个候选断言，按风险排序展示前 ${res.candidates.length} 个，默认勾选 Top ${Math.min(res.defaultSelect, res.candidates.length)}。`
        : '未抽到可核查断言（过短/疑问/标题已过滤），请检查稿件或改用手动粘贴。';
    }
    render();
  }

  async function importDraftFile(file) {
    stopDraftImport();
    stopDraft();
    const controller = new AbortController();
    draftImport = controller;
    const name = file.name;
    const isPdf = /\.pdf$/i.test(name) || file.type === 'application/pdf';
    const isDocx = /\.docx$/i.test(name);
    const isText = /\.(md|txt)$/i.test(name) || file.type.startsWith('text/');
    if (!isPdf && !isDocx && !isText) {
      draftImport = null;
      draft.importNote = '仅支持 .pdf / .docx / .md / .txt 文件。';
      render();
      return;
    }
    draft.importNote = `正在读取 ${name}…`;
    draft.candidates = [];
    render();
    try {
      let paragraphs;
      let doc = null;
      let kind;
      if (isPdf) {
        const { readPdf } = await import('./pdf-import.js');
        const res = await readPdf(file, {
          signal: controller.signal,
          keepDoc: draft.source === 'self',
          onPage(number, total) { byId('draft-import-status').textContent = `正在读取 PDF 第 ${number} / ${total} 页…`; },
        });
        paragraphs = res.paragraphs;
        doc = res.pdfDoc;
        kind = 'pdf';
      } else if (isDocx) {
        const { readDocFile } = await import('./doc-import.js');
        paragraphs = (await readDocFile(file, { signal: controller.signal })).paragraphs;
        kind = 'docx';
      } else {
        if (file.size > store.MATERIAL_MAX_BYTES) throw new Error('文件超过 120KB 上限，请精简后再导入，或改用 PDF。');
        const text = await file.text();
        const isMd = /\.md$/i.test(name) || file.type === 'text/markdown';
        paragraphs = isMd ? parseMarkdownParagraphs(text) : parseTxtParagraphs(text);
        kind = isMd ? 'md' : 'txt';
      }
      if (draftImport !== controller) { releaseDraftDoc(doc); return; }
      if (!paragraphs.length) {
        releaseDraftDoc(doc);
        draft.importNote = '未提取到文字内容。扫描件可先识别文字，或改用手动粘贴。';
        render();
        return;
      }
      await applyDraftPaper(paragraphs, name, kind, doc);
    } catch (error) {
      if (draftImport !== controller) return;
      draft.importNote = error.name === 'AbortError' ? '已取消导入。'
        : error.name === 'PasswordException' ? '此 PDF 需要密码，请使用解锁后的 PDF。'
        : `无法读取该文件：${error.message || '请确认文件完整。'}`;
      render();
    } finally {
      if (draftImport === controller) draftImport = null;
    }
  }

  function renderSources() {
    const hasRound = Boolean(live.round);
    const isBatch = claimMode === 'batch';
    byId('source-help').textContent = isBatch
      ? '整篇体检自动为每句召回 Top-4 最相关段落，无需手动勾选。'
      : hasRound
        ? live.round.ids.size === live.paragraphs.length ? '原文已全部纳入本轮判断。' : '勾选新的原文段落，再提交复核。'
        : live.paragraphs.length ? '勾选核查要用的段落，其余段落可留到复核时再提交。' : '还没有原文。拖入文件或粘贴原文后，这里会列出可勾选的依据段落。';
    byId('paste-status').textContent = live.materialDirty
      ? '原文已编辑，请重新载入段落。'
      : live.pasteMessage || (live.paragraphs.length && !live.pdfName ? `已载入 ${live.paragraphs.length} 段。` : '');
    byId('pdf-status').textContent = live.pdfMessage || '';
    const recallBtn = byId('smart-recall');
    recallBtn.hidden = isBatch || live.paragraphs.length < 2;
    recallBtn.disabled = Boolean(pending || pdfLoad || !live.claim.trim() || live.materialDirty);
    byId('recall-status').textContent = isBatch ? '' : live.recall?.message || '';
    const list = byId('source-list');
    list.replaceChildren();
    for (const paragraph of live.paragraphs) {
      const added = live.round?.ids.has(paragraph.id);
      const section = el('section', undefined, 'source');
      section.id = `source-${paragraph.id}`;
      section.tabIndex = -1;
      const label = el('label', undefined, 'source-heading');
      const input = el('input');
      input.type = 'checkbox';
      input.value = paragraph.id;
      input.checked = Boolean(added) || live.selected.has(paragraph.id);
      input.disabled = Boolean(added || pending || pdfLoad || isBatch || live.materialDirty);
      input.onchange = () => {
        if (input.checked) live.selected.add(paragraph.id);
        else live.selected.delete(paragraph.id);
        failure = undefined;
        renderButtons();
        renderFeedback();
      };
      label.append(input, document.createTextNode(paragraph.label));
      if (added) label.append(el('small', '已纳入'));
      const pageBtn = viewPageButton(paragraph.id, '');
      if (pageBtn) label.append(pageBtn);
      const rel = live.recall?.scores?.[paragraph.id];
      if (rel != null) {
        const isTop = live.recall.topIds.includes(paragraph.id);
        label.append(el('small', `相关度 ${Math.round(rel * 100)}%`, 'recall-chip' + (isTop ? ' top' : '')));
      }
      section.append(label, el('blockquote', paragraph.text));
      list.append(section);
    }
  }

  function renderButtons() {
    const isBatch = claimMode === 'batch';
    const initial = byId('initial');
    initial.textContent = failure?.kind === 'initial' ? '重试核查' : live.round ? '重新核查' : '开始核查';
    initial.disabled = Boolean(isBatch || pending || pdfLoad || !live.claim.trim() || !live.paragraphs.length
      || live.materialDirty || (!live.round && !live.selected.size));
    const submit = byId('submit');
    submit.hidden = isBatch || !live.round || live.round.ids.size === live.paragraphs.length;
    submit.textContent = failure?.kind === 'review' ? '重试补证' : '提交证据';
    submit.disabled = Boolean(pending || pdfLoad || !live.selected.size);
  }

  // ---- 引文胶囊 → 左栏平滑滚动定位 + 脉冲高亮 ----
  function locate(citation) {
    expandLeft();
    const paragraph = live.paragraphs.find((item) => item.id === citation.paragraphId);
    const section = paragraph && byId(`source-${paragraph.id}`);
    const offset = paragraph?.text.indexOf(citation.quote);
    if (!section || offset < 0) return;
    for (const item of live.paragraphs) {
      byId(`source-${item.id}`).querySelector('blockquote').textContent = item.text;
    }
    section.querySelector('blockquote').replaceChildren(
      paragraph.text.slice(0, offset),
      el('mark', citation.quote),
      paragraph.text.slice(offset + citation.quote.length),
    );
    section.focus({ preventScroll: true });
    section.scrollIntoView({ block: 'center', behavior: 'smooth' });
    section.classList.remove('pulse');
    void section.offsetWidth;
    section.classList.add('pulse');
    setTimeout(() => section.classList.remove('pulse'), 1800);
  }

  function judgment(issue, prefix = '') {
    const line = el('p', undefined, prefix === '先前判断' ? 'judgment before' : 'judgment');
    const title = prefix ? `${prefix} · ${labels[issue.label]}` : labels[issue.label];
    line.append(el('strong', title, `tone-${issue.label}`), document.createTextNode(issue.reason));
    return line;
  }

  // ---- 一键复制改稿 ----
  async function copyText(text, statusEl) {
    try {
      await navigator.clipboard.writeText(text);
      if (statusEl) statusEl.textContent = '已复制建议改稿，可直接粘贴到稿件。';
    } catch {
      const ta = el('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      const okCopy = document.execCommand('copy');
      ta.remove();
      if (statusEl) statusEl.textContent = okCopy ? '已复制建议改稿，可直接粘贴到稿件。' : '复制失败，请手动选择文本复制。';
    }
  }

  function suggestionBlock(suggestedClaim) {
    const block = el('aside', undefined, 'suggestion');
    const adopt = el('button', '采用建议并编辑', 'v-btn secondary');
    adopt.onclick = () => {
      byId('claim').value = suggestedClaim;
      byId('claim').dispatchEvent(new Event('input'));
      byId('claim').focus();
    };
    const copy = el('button', '📋 一键复制改稿', 'v-btn secondary copy-suggestion-btn');
    const copyStatus = el('p', '', 'note');
    copy.onclick = () => void copyText(suggestedClaim, copyStatus);
    const actions = el('div', undefined, 'suggestion-actions');
    actions.append(adopt, copy);
    block.append(el('h3', '建议改稿'), el('p', suggestedClaim), actions, copyStatus);
    return block;
  }

  // ---- 未核查时的 3 步引导空态 ----
  function guideEmptyState() {
    const guide = el('div', undefined, 'verify-guide');
    guide.append(el('h3', '三步完成一次有据可查的核查', 'verify-guide-title'));
    const steps = [
      ['①', '左栏拖入或粘贴原文', '支持 PDF / Word / PPT / Markdown / TXT，也可直接粘贴原文按空行分段。'],
      ['②', '上方填入汇报句或整段稿件', '单句精核逐条溯源；整篇批量体检自动拆句、逐句判定。'],
      ['③', '点击「开始核查」', '获得逐句语义判定、可点击原文引文胶囊与建议改稿，并可导出 Markdown 报告。'],
    ];
    for (const [num, title, desc] of steps) {
      const step = el('div', undefined, 'vg-step');
      const body = el('div', undefined, 'vg-step-body');
      body.append(el('strong', title), el('p', desc));
      step.append(el('span', num, 'vg-num'), body);
      guide.append(step);
    }
    return guide;
  }

  function renderFeedback() {
    const round = live.round;
    const isBatch = claimMode === 'batch';
    byId('round-actions').hidden = isBatch || !round;
    byId('export-report').hidden = isBatch || !round;
    byId('draft-export').hidden = !isBatch || !draft.items.some(i => i.rounds.length);
    if (isBatch) {
      byId('feedback-title').textContent = '整篇体检汇总看板';
      byId('round-sources').hidden = true;
      byId('action-status').hidden = true;
      renderDraftDashboard();
      return;
    }
    byId('feedback-title').textContent = !round ? '核查审阅台' : round.before ? '补证复核' : '核查判定';
    const sources = byId('round-sources');
    sources.hidden = !round;
    if (round) {
      const list = live.paragraphs.filter(({ id }) => round.ids.has(id)).map(({ label }) => label);
      sources.textContent = `已纳入 · ${list.join('、')}`;
    }
    const status = byId('action-status');
    status.hidden = !pending && !failure;
    status.classList.toggle('error', Boolean(failure));
    status.textContent = failure?.message ?? (pending?.kind === 'review' ? '正在复核新证据…' : '正在核查汇报句…');
    const analysis = byId('analysis');
    analysis.replaceChildren();
    byId('save-card').disabled = Boolean(pending);
    byId('card-status').textContent = cardMessage;
    if (!round) {
      if (!pending && !failure) analysis.append(guideEmptyState());
      return;
    }

    if (round.before) {
      const submitted = live.paragraphs.filter(({ id }) => round.addedIds.includes(id)).map(({ label }) => label);
      analysis.append(el('p', `本轮新增 · ${submitted.join('、')}`, 'note'));
    }
    const { issues, question, suggestedClaim, discardedCitations } = round.response;
    if (issues.every(({ label }) => label === 'supported')) {
      analysis.append(el('p', '本轮各项判断均有原文依据。', 'action-status'));
    }
    if (discardedCitations) {
      analysis.append(el('p', `有 ${discardedCitations} 条引文未通过段落核对，已隐藏。`, 'note'));
    }
    for (const issue of issues) {
      const item = el('article', undefined, `issue tone-${issue.label}`);
      item.append(el('h3', issue.claim));
      const previous = round.before?.find(({ id }) => id === issue.id);
      if (previous) item.append(judgment(previous, '先前判断'));
      item.append(judgment(issue, previous ? '当前判断' : ''));
      const pills = el('div', undefined, 'citation-row');
      for (const citation of issue.citations) {
        const paragraph = live.paragraphs.find(({ id }) => id === citation.paragraphId);
        const button = el('button', `${paragraph.label} · “${citation.quote}”`, 'citation');
        button.type = 'button';
        button.title = '点击在左栏定位原文段落并高亮引文';
        button.onclick = () => locate(citation);
        pills.append(button);
        const pageBtn = viewPageButton(citation.paragraphId, citation.quote);
        if (pageBtn) pills.append(pageBtn);
      }
      if (pills.childNodes.length) item.append(pills);
      if (issue.label === 'insufficient' || issue.label === 'contradicted') {
        const tutorBtn = el('button', '◈ 为什么不成立？去辅助学习拆解', 'issue-tutor-btn');
        tutorBtn.type = 'button';
        tutorBtn.onclick = () => {
          const submitted = live.paragraphs.filter(({ id }) => round.ids.has(id));
          askTutor({
            sourceModule: 'verify',
            title: `争点拆解：${issue.claim.slice(0, 20)}`,
            topic: issue.claim,
            question: `依据核查把「${issue.claim}」判为「${labels[issue.label]}」。理由：${issue.reason}。请帮我拆解这个争点为什么不成立，并一步步引导我修正表述或补充证据。`,
            material: submitted.map(p => `${p.label}\n${p.text}`).join('\n\n'),
            context: submitted.map(p => p.text).join('\n\n'),
          });
        };
        item.append(tutorBtn);
      }
      analysis.append(item);
    }
    if (question) {
      const block = el('aside', undefined, 'follow-up');
      block.append(el('h3', '导师追问'), el('p', question));
      analysis.append(block);
    }
    if (suggestedClaim) analysis.append(suggestionBlock(suggestedClaim));
  }

  function render() {
    renderMode();
    renderSources();
    renderButtons();
    renderFeedback();
  }

  function ensureMatches(response, paragraphs, previous) {
    if (!Array.isArray(response?.issues) || !response.issues.length) {
      throw new Error('模型响应缺少有效的分项判断。');
    }
    const byParagraph = new Map(paragraphs.map(({ id, text }) => [id, text]));
    const ids = new Set();
    let discarded = 0;
    const issues = response.issues.map((item) => {
      if (!item || typeof item.id !== 'string' || !item.id.trim() || ids.has(item.id)
          || typeof item.claim !== 'string' || !item.claim.trim()
          || typeof item.reason !== 'string' || !item.reason.trim()
          || !Object.hasOwn(labels, item.label) || !Array.isArray(item.citations)) {
        throw new Error('模型返回了无法读取的分项判断。');
      }
      ids.add(item.id);
      const citations = item.citations.filter((citation) => {
        const text = byParagraph.get(citation?.paragraphId);
        const quote = citation?.quote;
        const valid = text && typeof quote === 'string' && quote.trim() && text.includes(quote);
        if (!valid) discarded++;
        return valid;
      });
      if (item.label !== 'insufficient' && citations.length === 0) {
        throw new Error('有明确结论的分项缺少可核实的原文引文。');
      }
      return { ...item, citations };
    });
    if (previous.length && (ids.size !== previous.length || previous.some(({ id }) => !ids.has(id)))) {
      throw new Error('复核的争点与上一轮不一致，请重试。');
    }
    const reported = Number.isInteger(response.discardedCitations) && response.discardedCitations > 0
      ? response.discardedCitations : 0;
    return {
      issues,
      discardedCitations: reported + discarded,
      question: typeof response.question === 'string' ? response.question.trim() : '',
      suggestedClaim: typeof response.suggestedClaim === 'string' && response.suggestedClaim.length <= byId('claim').maxLength
        ? response.suggestedClaim.trim() : '',
      model: typeof response.model === 'string' ? response.model : '',
    };
  }

  async function analyze(kind, revealFeedback = false) {
    if (claimMode === 'batch') return;
    if (pending || (kind === 'review' ? byId('submit').disabled : byId('initial').disabled)) return;
    const previous = kind === 'review' ? live.round.response.issues : [];
    const addedIds = kind === 'review' ? [...live.selected] : [];
    const ids = kind === 'review' ? new Set([...live.round.ids, ...addedIds])
      : new Set(live.round?.ids ?? live.selected);
    const action = { controller: new AbortController(), kind };
    const claim = live.claim.trim();
    const paragraphs = live.paragraphs.filter(({ id }) => ids.has(id));
    pending = action;
    failure = undefined;
    cardMessage = '';
    render();
    if (revealFeedback && matchMedia('(max-width: 820px)').matches) {
      byId('feedback-title').scrollIntoView({ block: 'start' });
    }
    try {
      const response = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: action.controller.signal,
        body: JSON.stringify({ claim, paragraphs, previous, addedIds, llm: store.analyzeLlmConfig('reasoning') }),
      });
      const raw = await response.json();
      if (!response.ok || raw?.error) throw new Error(raw?.error || '模型请求失败。');
      if (pending !== action) return;
      const response2 = ensureMatches(raw, paragraphs, previous);
      live.round = { response: response2, ids, addedIds, before: previous.length ? previous : null, claim };
      live.selected = new Set();
      try {
        const key = 'hub.verifyRuns.v1';
        const prevRuns = JSON.parse(localStorage.getItem(key) || '{}');
        localStorage.setItem(key, JSON.stringify({ count: (prevRuns.count || 0) + 1, lastAt: Date.now() }));
      } catch { /* 存储不可用时不阻断核查 */ }
    } catch (error) {
      if (pending !== action) return;
      failure = { kind, message: error.message || '分析失败，请重试。' };
    } finally {
      if (pending === action) {
        pending = undefined;
        render();
      }
    }
  }

  // ---- 复习卡（统一数据层） ----
  function syncCardCount() {
    byId('card-count').textContent = String(store.getReviewCards().length);
  }

  function saveCard() {
    const { round, paragraphs } = live;
    if (!round) return;
    const { question, issues } = round.response;
    const card = {
      front: question || round.claim,
      claim: round.claim,
      source: byId('feedback-mode').textContent,
      issues: issues.map((issue) => ({
        claim: issue.claim, label: labels[issue.label], reason: issue.reason,
        citations: issue.citations.map(({ paragraphId, quote }) => ({
          label: paragraphs.find(({ id }) => id === paragraphId).label, quote,
        })),
      })),
    };
    try {
      store.addReviewCard(card);
      cardMessage = '已保存到统一复习卡，供辅助学习 / 循证刷题复用。';
    } catch {
      cardMessage = '浏览器存储不可用，本次复习卡未保存。';
    }
    byId('card-status').textContent = cardMessage;
  }

  function openCards() {
    openReviewCardsDialog();
  }

  // ---- 导出 Markdown 核查报告 ----
  function exportReport() {
    const round = live.round;
    if (!round) return;
    const { issues, question, suggestedClaim } = round.response;
    const included = live.paragraphs.filter(({ id }) => round.ids.has(id));
    const lines = [
      '# 依据核查报告', '',
      `- **汇报句**：${round.claim}`,
      `- **核查模式**：${byId('feedback-mode').textContent}`,
      `- **导出时间**：${new Date().toLocaleString('zh-CN')}`,
      `- **纳入依据**：${included.map(({ label }) => label).join('、') || '（无）'}`,
      '', '## 分项判定', '',
    ];
    issues.forEach((issue, i) => {
      lines.push(`### ${i + 1}. ${issue.claim}`, '', `**判定**：${labels[issue.label]}`, '', `**理由**：${issue.reason}`, '');
      if (issue.citations.length) {
        lines.push('**引文定位**：', '');
        for (const c of issue.citations) {
          const p = live.paragraphs.find(({ id }) => id === c.paragraphId);
          lines.push(`> ${p?.label || c.paragraphId} · “${c.quote}”`, '');
        }
      }
    });
    if (question) lines.push('## 导师追问', '', question, '');
    if (suggestedClaim) lines.push('## 建议改稿', '', suggestedClaim, '');
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = el('a');
    a.href = url;
    const d = new Date();
    a.download = `依据核查报告-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    cardMessage = '已导出 Markdown 核查报告。';
    byId('card-status').textContent = cardMessage;
  }

  function resetScrollPositions() {
    byId('verifyLeft').scrollTop = 0;
    byId('verifyRight').scrollTop = 0;
    byId('verifyColumns').scrollTop = 0;
  }

  // ---- 接收一手检索送来的待核查句与证据原文 ----
  incomingApply = ({ claim, paragraphs, note }) => {
    stopRequest();
    stopPdfImport();
    stopDraft();
    stopDraftImport();
    releasePdfDoc();
    claimMode = 'single';
    live.claim = claim || '';
    live.material = '';
    live.materialDirty = false;
    live.paragraphs = Array.isArray(paragraphs) ? paragraphs : [];
    live.selected = new Set(live.paragraphs.map(({ id }) => id));
    live.round = null;
    live.recall = null;
    live.fileType = 'paste';
    live.pdfName = '';
    live.pdfMessage = note || '';
    live.pasteMessage = '';
    cardMessage = '';
    syncInputs();
    render();
    hub.showView('verify');
    resetScrollPositions();
    void refreshConfig();
  };

  // ---- PDF 导入 ----
  function stopPdfImport() {
    if (!pdfLoad) return;
    pdfLoad.abort();
    pdfLoad = undefined;
    live.pdfMessage = live.pdfName ? `当前材料 · ${live.pdfName}` : '';
  }

  function defaultPdfSelection(paragraphs) {
    const ids = new Set();
    let length = 0;
    for (const { id, text } of paragraphs) {
      if (ids.size === 40 || length + text.length > 64_000) break;
      ids.add(id);
      length += text.length;
    }
    return ids;
  }

  async function importPdf(file) {
    stopPdfImport();
    const controller = new AbortController();
    pdfLoad = controller;
    live.pdfMessage = '正在读取 PDF…';
    render();
    try {
      const { readPdf } = await import('./pdf-import.js').catch(() => {
        throw new Error('PDF 导入组件加载失败，请重启本地服务后重试，或粘贴原文。', { cause: 'pdf-module' });
      });
      const { paragraphs, emptyPages, pdfDoc: doc } = await readPdf(file, {
        signal: controller.signal,
        keepDoc: true,
        onPage(number, total) {
          byId('pdf-status').textContent = `正在读取 PDF 第 ${number} / ${total} 页…`;
        },
      });
      if (pdfLoad !== controller) {
        if (doc) import('./pdf-import.js').then(m => m.releasePdfDoc(doc)).catch(() => {});
        return;
      }
      if (!paragraphs.length) {
        if (doc) import('./pdf-import.js').then(m => m.releasePdfDoc(doc)).catch(() => {});
        live.pdfMessage = '未提取到文字。扫描件可先识别文字，再粘贴原文。';
        return;
      }
      releasePdfDoc();
      pdfDoc = doc;
      resetRound();
      live.paragraphs = paragraphs;
      live.selected = defaultPdfSelection(paragraphs);
      live.materialDirty = false;
      live.pasteMessage = '';
      live.fileType = 'pdf';
      live.pdfName = file.name;
      const skipped = emptyPages ? ` ${emptyPages} 页未提取到文字。需要这些页时，可改用粘贴原文。` : '';
      const capped = live.selected.size !== paragraphs.length ? ` 默认选中前 ${live.selected.size} 段，可调整范围。` : '';
      live.pdfMessage = `已从 ${file.name} 载入 ${paragraphs.length} 段。${skipped}${capped} 点段落旁「查看原页」可对照 PDF 原页面。`;
    } catch (error) {
      if (pdfLoad !== controller) return;
      live.pdfMessage = error.name === 'PasswordException'
        ? '此 PDF 需要密码。请使用解锁后的 PDF，或粘贴原文。'
        : error.cause === 'pdf-module' ? error.message : '无法读取此 PDF。请确认文件完整，或粘贴原文。';
    } finally {
      if (pdfLoad === controller) {
        pdfLoad = undefined;
        render();
      }
    }
  }

  // ---- 本地材料库：载入 / 存入 / 删除 / 改绑课程 ----
  function loadMaterial(id) {
    const m = store.getMaterial(id);
    if (!m) return;
    stopRequest();
    stopPdfImport();
    stopDraft();
    stopDraftImport();
    releasePdfDoc();
    claimMode = 'single';
    live.claim = '';
    live.material = '';
    live.materialDirty = false;
    live.paragraphs = m.paragraphs.map(p => ({ id: p.id, label: p.page || '未标注段落', text: p.text }));
    live.selected = defaultPdfSelection(live.paragraphs);
    live.round = null;
    live.recall = null;
    live.fileType = m.fileType;
    live.pdfName = m.title;
    live.pdfMessage = `已从本地材料库载入「${m.title}」· ${live.paragraphs.length} 段。`;
    live.pasteMessage = '';
    failure = undefined;
    cardMessage = '';
    syncInputs();
    render();
    hub.showView('verify');
    resetScrollPositions();
    void refreshConfig();
  }
  incomingMaterial = loadMaterial;

  function renderLibrary() {
    const mats = store.getMaterials();
    const toggle = byId('mat-lib-toggle');
    toggle.textContent = `📚 本地材料库 (${mats.length})`;
    const list = byId('mat-lib-list');
    list.replaceChildren();
    if (!mats.length) {
      list.append(el('p', '还没有存入的材料。载入 PDF / Markdown / TXT 或粘贴原文后，点「💾 存入材料库」。', 'note'));
      return;
    }
    const typeLabel = { pdf: 'PDF', docx: 'Word', pptx: 'PPT', md: 'Markdown', txt: 'TXT', paste: '粘贴' };
    for (const m of mats) {
      const row = el('div', undefined, 'mat-row');
      const info = el('div', undefined, 'mat-info');
      info.append(el('strong', m.title, 'mat-title'));
      const course = store.findCourse(m.courseId);
      const saved = new Date(m.savedAt);
      info.append(el('span', `${typeLabel[m.fileType] || m.fileType} · ${m.paragraphs.length} 段${course ? ' · ' + course.name : ''} · ${Number.isNaN(saved.getTime()) ? '' : saved.toLocaleDateString('zh-CN')}`, 'mat-meta'));
      const actions = el('div', undefined, 'mat-actions');
      const load = el('button', '载入', 'mat-load');
      load.type = 'button';
      load.addEventListener('click', () => loadMaterial(m.id));
      const courseSel = el('select', undefined, 'mat-course');
      courseSel.setAttribute('aria-label', '更改绑定课程：' + m.title);
      const none = el('option', '未绑定课程');
      none.value = '';
      courseSel.append(none);
      for (const c of store.getCourses()) {
        const o = el('option', c.name);
        o.value = String(c.id);
        courseSel.append(o);
      }
      courseSel.value = m.courseId != null ? String(m.courseId) : '';
      courseSel.addEventListener('change', () => store.setMaterialCourse(m.id, store.findCourse(courseSel.value)?.id ?? null));
      const del = el('button', '✕', 'mat-del');
      del.type = 'button';
      del.title = '删除该材料';
      del.setAttribute('aria-label', '删除材料：' + m.title);
      del.addEventListener('click', () => { if (confirm(`删除本地材料「${m.title}」？`)) store.removeMaterial(m.id); });
      actions.append(load, courseSel, del);
      row.append(info, actions);
      list.append(row);
    }
  }

  let matDialog = null;
  function openSaveMaterial() {
    if (!live.paragraphs.length) return;
    if (!matDialog) {
      matDialog = el('dialog', undefined, 'mat-dialog');
      matDialog.setAttribute('aria-label', '存入本地材料库');
      matDialog.append(el('h3', '💾 存入本地材料库'));
      const titleRow = el('div', undefined, 'f-row');
      titleRow.append(el('label', '材料标题 *'));
      const titleInput = el('input');
      titleInput.maxLength = 80;
      titleInput.placeholder = '如：Attention Is All You Need 论文原文';
      titleRow.append(titleInput);
      const courseRow = el('div', undefined, 'f-row');
      courseRow.append(el('label', '绑定课表课程（可选）'));
      const courseSel = el('select');
      courseRow.append(courseSel);
      const status = el('p', undefined, 'note');
      const actions = el('div', undefined, 'm-actions');
      const cancel = el('button', '取消', 'm-btn');
      cancel.type = 'button';
      cancel.addEventListener('click', () => matDialog.close());
      const save = el('button', '存入材料库', 'm-btn primary');
      save.type = 'button';
      save.addEventListener('click', () => {
        const title = titleInput.value.trim();
        if (!title) { status.textContent = '请填写材料标题。'; return; }
        const res = store.addMaterial({
          title,
          courseId: store.findCourse(courseSel.value)?.id ?? null,
          fileType: live.fileType || 'paste',
          paragraphs: live.paragraphs.map(p => ({ id: p.id, page: p.label, text: p.text })),
        });
        if (res.error) { status.textContent = res.error; return; }
        matDialog.close();
        live.pasteMessage = `已存入本地材料库：「${res.entry.title}」，下次免重复上传。`;
        byId('mat-lib-list').hidden = false;
        byId('mat-lib-toggle').setAttribute('aria-expanded', 'true');
        render();
      });
      actions.append(cancel, save);
      matDialog.append(titleRow, courseRow, status, actions);
      document.body.append(matDialog);
      matDialog._fields = { titleInput, courseSel, status };
    }
    const { titleInput, courseSel, status } = matDialog._fields;
    titleInput.value = live.pdfName || `粘贴材料 ${new Date().toLocaleDateString('zh-CN')}`;
    status.textContent = `当前 ${live.paragraphs.length} 段 · 单份上限 120KB · 最多 ${store.MATERIAL_MAX_COUNT} 份`;
    courseSel.replaceChildren();
    const none = el('option', '不绑定课程');
    none.value = '';
    courseSel.append(none);
    for (const c of store.getCourses()) {
      const o = el('option', c.name);
      o.value = String(c.id);
      courseSel.append(o);
    }
    courseSel.value = '';
    if (!matDialog.open) matDialog.showModal();
    titleInput.focus();
  }

  // ---- Markdown / TXT 导入 ----
  function parseMarkdownParagraphs(text) {
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    const parts = [];
    let section = '';
    let buf = [];
    const flush = () => {
      const t = buf.join('\n').trim();
      if (t) parts.push({ section, text: t });
      buf = [];
    };
    for (const line of lines) {
      const h = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
      if (h) { flush(); section = h[1]; continue; }
      if (!line.trim()) { flush(); continue; }
      buf.push(line);
    }
    flush();
    return parts.map((p, i) => ({ id: `md-${i + 1}`, label: p.section ? `§ ${p.section}` : `第 ${i + 1} 段`, text: p.text }));
  }

  function parseTxtParagraphs(text) {
    return String(text).replace(/\r\n?/g, '\n')
      .split(/\n[^\S\n]*\n(?:[^\S\n]*\n)*/)
      .map(t => t.trim())
      .filter(Boolean)
      .map((text, i) => ({ id: `txt-${i + 1}`, label: `第 ${i + 1} 段`, text }));
  }

  async function importTextFile(file) {
    stopPdfImport();
    releasePdfDoc();
    const isMd = /\.md$/i.test(file.name) || file.type === 'text/markdown';
    if (file.size > store.MATERIAL_MAX_BYTES) {
      live.pdfMessage = '文件超过 120KB 上限，请精简后再导入，或改用 PDF。';
      render();
      return;
    }
    let text;
    try { text = await file.text(); } catch {
      live.pdfMessage = '无法读取该文件，请确认文件完整。';
      render();
      return;
    }
    const paragraphs = isMd ? parseMarkdownParagraphs(text) : parseTxtParagraphs(text);
    if (!paragraphs.length) {
      live.pdfMessage = '未提取到文字内容，请检查文件。';
      render();
      return;
    }
    resetRound();
    live.paragraphs = paragraphs;
    live.selected = defaultPdfSelection(paragraphs);
    live.materialDirty = false;
    live.pasteMessage = '';
    live.fileType = isMd ? 'md' : 'txt';
    live.pdfName = file.name;
    live.pdfMessage = `已从 ${file.name} 载入 ${paragraphs.length} 段（${isMd ? '按 Markdown 标题与空行智能分段' : '按空行分段'}）。`;
    render();
  }

  // ---- Word / PPT 课件导入（零依赖原生 ZIP + XML 解析） ----
  async function importDocFile(file) {
    stopPdfImport();
    releasePdfDoc();
    const kind = /\.docx$/i.test(file.name) ? 'docx' : 'pptx';
    live.pdfMessage = `正在解析 ${kind === 'docx' ? 'Word 文档' : 'PPT 课件'}…`;
    render();
    try {
      const { readDocFile } = await import('./doc-import.js');
      const { paragraphs, summary } = await readDocFile(file);
      if (!paragraphs.length) {
        live.pdfMessage = '未提取到文字内容，请检查文件，或改用粘贴原文。';
        render();
        return;
      }
      resetRound();
      live.paragraphs = paragraphs;
      live.selected = defaultPdfSelection(paragraphs);
      live.materialDirty = false;
      live.pasteMessage = '';
      live.fileType = kind;
      live.pdfName = file.name;
      const capped = live.selected.size !== paragraphs.length ? ` 默认选中前 ${live.selected.size} 段，可调整范围。` : '';
      live.pdfMessage = `已从 ${file.name} 载入 ${paragraphs.length} 段（${summary}${kind === 'pptx' ? '，保留页码标记' : ''}）。${capped}可点「💾 存入材料库」。`;
      render();
    } catch (error) {
      live.pdfMessage = `无法解析该文件：${error.message || '请确认文件完整。'}`;
      render();
    }
  }

  // ---- 整篇批量体检：拆句 → BM25 Top-4 召回 → 顺序核查 → 汇总看板 ----
  function splitDraft(text) {
    return String(text || '').split(/\n|(?<=[。！？!?；;])/).map(s => s.trim()).filter(Boolean);
  }

  function draftVerdict(rounds) {
    const last = rounds[rounds.length - 1];
    if (!last) return null;
    const issues = last.response.issues;
    if (issues.some(i => i.label === 'contradicted')) return 'contradicted';
    if (issues.some(i => i.label === 'insufficient')) return 'insufficient';
    return 'supported';
  }

  function stopDraft() {
    draft.stopped = true;
    draft.controller?.abort();
    draft.controller = null;
  }

  async function runDraftItem(item) {
    item.status = 'running';
    const t0 = performance.now();
    render();
    try {
      let previous = [];
      for (const spec of item.spec.rounds) {
        if (draft.stopped) throw Object.assign(new Error('已停止'), { name: 'AbortError' });
        const ids = new Set(spec.ids);
        const controller = new AbortController();
        draft.controller = controller;
        const response = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({ claim: item.claim, paragraphs: spec.paragraphs, previous, addedIds: spec.addedIds, llm: store.analyzeLlmConfig('reasoning') }),
        });
        const raw = await response.json();
        if (!response.ok || raw?.error) throw new Error(raw?.error || '模型请求失败。');
        const response2 = ensureMatches(raw, spec.paragraphs, previous);
        item.rounds.push({ response: response2, ids, addedIds: spec.addedIds, before: previous.length ? previous : null });
        previous = response2.issues;
        render();
      }
      item.status = 'done';
    } catch (e) {
      item.status = draft.stopped || e?.name === 'AbortError' ? 'stopped' : 'error';
      item.error = e?.message || '分析失败，请重试。';
    } finally {
      draft.controller = null;
      item.elapsed = performance.now() - t0;
      render();
    }
  }

  async function runDraft() {
    if (draft.running) return;
    let capNote = '';
    let claims;
    if (draft.source === 'paste') {
      draft.text = byId('draft-input').value;
      const sentences = splitDraft(draft.text);
      if (!sentences.length) { byId('draft-progress').textContent = '请先粘贴整段 / 整篇汇报稿。'; return; }
      if (sentences.length > 15) capNote = `共拆出 ${sentences.length} 句，单批上限 15 句，已保留前 15 句。`;
      claims = sentences.slice(0, 15);
    } else {
      claims = draft.candidates.filter(c => c.selected).map(c => c.text);
      if (!claims.length) { byId('draft-progress').textContent = '请先导入稿件并在候选断言清单勾选至少 1 句（导入后默认勾选 Top 10 高风险句）。'; return; }
      if (claims.length > 15) { claims = claims.slice(0, 15); capNote = '单批上限 15 句，已保留前 15 句。'; }
    }
    if (!live.paragraphs.length) {
      byId('draft-progress').textContent = draft.source === 'self'
        ? '请先导入论文，系统会自动把方法/实验/结果段载入左栏依据。'
        : '请先在左栏「原文证据库」载入原文，或从本地材料库选择一份材料。';
      return;
    }
    if (!store.llmReady() && config?.configured !== true) { byId('draft-progress').textContent = '整篇体检需要配置模型：请在右上角「模型与工具设置」填写接口。'; return; }
    const specs = claims.map(claim => {
      const scored = bm25Scores(claim, live.paragraphs).sort((a, b) => b.score - a.score);
      let top = scored.filter(s => s.score > 0).slice(0, 4);
      if (!top.length) top = scored.slice(0, 4);
      const ids = top.map(s => s.id);
      return { claim, rounds: [{ ids, addedIds: [], paragraphs: live.paragraphs.filter(p => ids.includes(p.id)) }] };
    });
    draft.items = specs.map(s => ({ id: 'd' + (++draftSeq), claim: s.claim, spec: s, rounds: [], status: 'idle', error: '', elapsed: 0, expanded: false }));
    draft.running = true;
    draft.stopped = false;
    draft.capNote = capNote;
    render();
    for (const item of draft.items) {
      if (draft.stopped) { item.status = 'stopped'; continue; }
      await runDraftItem(item);
    }
    draft.running = false;
    render();
  }

  function renderDraftDashboard() {
    const analysis = byId('analysis');
    analysis.replaceChildren();
    const items = draft.items;
    if (!items.length) {
      analysis.append(el('p', '粘贴整篇稿件或导入论文，并在左栏载入原文后，点击「开始整篇体检」。', 'empty'));
      return;
    }
    const counts = { supported: 0, insufficient: 0, contradicted: 0 };
    items.filter(i => i.status === 'done').forEach(i => { counts[draftVerdict(i.rounds)]++; });
    const stats = el('div', undefined, 'draft-stats');
    [['总句数', items.length, ''], ['有据支持', counts.supported, 'supported'], ['证据不足', counts.insufficient, 'insufficient'], ['与原文矛盾', counts.contradicted, 'contradicted']].forEach(([label, n, tone]) => {
      const card = el('div', undefined, 'draft-stat' + (tone ? ' tone-' + tone : ''));
      card.append(el('strong', String(n), 'draft-stat-num'), el('span', label, 'draft-stat-label'));
      stats.append(card);
    });
    analysis.append(stats);
    const list = el('div', undefined, 'draft-list');
    const statusLabel = { idle: '等待中', running: '体检中', error: '体检失败', stopped: '已停止' };
    items.forEach((item, i) => {
      const row = el('div', undefined, 'draft-item');
      const head = el('button', undefined, 'draft-item-head');
      head.type = 'button';
      head.setAttribute('aria-expanded', String(item.expanded));
      head.append(el('span', String(i + 1), 'draft-item-num'), el('span', item.claim, 'draft-item-claim'));
      const verdict = item.status === 'done' ? draftVerdict(item.rounds) : null;
      head.append(el('span', verdict ? labels[verdict] : statusLabel[item.status] || item.status,
        'draft-badge ' + (verdict ? 'tone-' + verdict : item.status === 'running' ? 'running' : 'muted')));
      if (item.rounds.length > 1 && verdict === 'supported') head.append(el('span', '补证后通过', 'draft-badge pass-after'));
      head.append(el('span', item.elapsed ? (Math.round(item.elapsed / 100) / 10) + 's' : '', 'draft-item-time'));
      head.addEventListener('click', () => { item.expanded = !item.expanded; render(); });
      row.append(head);
      if (item.expanded) {
        const body = el('div', undefined, 'draft-item-body');
        if (item.status === 'error') body.append(el('p', item.error, 'note'));
        else if (!item.rounds.length) body.append(el('p', item.status === 'running' ? '正在召回原文并核查…' : item.status === 'stopped' ? '本句已停止，未完成体检。' : '等待体检。', 'note'));
        item.rounds.forEach((round, ri) => {
          if (item.rounds.length > 1) body.append(el('p', ri === 0 ? '第 1 轮 · 初判' : '第 2 轮 · 补证复核', 'draft-round-label'));
          for (const issue of round.response.issues) {
            const block = el('div', undefined, `draft-issue tone-${issue.label}`);
            block.append(el('h4', issue.claim));
            const previous = round.before?.find(({ id }) => id === issue.id);
            if (previous) block.append(judgment(previous, '先前判断'));
            block.append(judgment(issue, previous ? '当前判断' : ''));
            for (const citation of issue.citations) {
              const paragraph = live.paragraphs.find(({ id }) => id === citation.paragraphId);
              if (!paragraph) continue;
              const btn = el('button', `${paragraph.label} · “${citation.quote}”`, 'citation');
              btn.type = 'button';
              btn.addEventListener('click', () => locate(citation));
              block.append(btn);
            }
            body.append(block);
          }
          if (ri === item.rounds.length - 1) {
            if (round.response.question) body.append(el('p', '导师追问：' + round.response.question, 'note'));
            if (round.response.suggestedClaim) {
              const sug = el('div', undefined, 'draft-suggestion');
              const copy = el('button', '📋 一键复制改稿', 'v-mini-btn');
              copy.type = 'button';
              const copyStatus = el('span', '', 'note');
              copy.addEventListener('click', () => void copyText(round.response.suggestedClaim, copyStatus));
              sug.append(el('p', '建议改稿：' + round.response.suggestedClaim, 'note'), copy, copyStatus);
              body.append(sug);
            }
          }
        });
        if (verdict === 'insufficient' || verdict === 'contradicted') {
          const tutorBtn = el('button', '◈ 去辅助学习拆解', 'issue-tutor-btn');
          tutorBtn.type = 'button';
          tutorBtn.addEventListener('click', () => {
            const last = item.rounds[item.rounds.length - 1];
            const problems = last.response.issues.filter(x => x.label !== 'supported');
            const submitted = live.paragraphs.filter(p => last.ids.has(p.id));
            askTutor({
              sourceModule: 'verify',
              title: `整篇体检争点：${item.claim.slice(0, 20)}`,
              topic: item.claim,
              question: `整篇体检把「${item.claim}」判为「${labels[verdict]}」。问题争点：${problems.map(p => `${p.claim}（${labels[p.label]}：${p.reason}）`).join('；')}。请帮我拆解为什么不成立，并一步步引导我修正表述或补充证据。`,
              material: submitted.map(p => `${p.label}\n${p.text}`).join('\n\n'),
              context: submitted.map(p => p.text).join('\n\n'),
            });
          });
          body.append(tutorBtn);
        }
        row.append(body);
      }
      list.append(row);
    });
    analysis.append(list);
  }

  function exportDraftReport() {
    const items = draft.items.filter(i => i.rounds.length || i.status === 'error' || i.status === 'stopped');
    if (!items.length) return;
    const counts = { supported: 0, insufficient: 0, contradicted: 0 };
    items.filter(i => i.status === 'done').forEach(i => { counts[draftVerdict(i.rounds)]++; });
    const lines = [
      '# 依据核查 · 整篇体检报告', '',
      `- **导出时间**：${new Date().toLocaleString('zh-CN')}`,
      `- **核查模式**：${byId('feedback-mode').textContent}`,
      `- **总句数**：${items.length}`,
      `- **统计**：有据支持 ${counts.supported} · 证据不足 ${counts.insufficient} · 与原文矛盾 ${counts.contradicted}`,
      '', '## 汇总看板', '',
      '| # | 汇报句 | 判定 | 轮数 | 耗时 |',
      '| --- | --- | --- | --- | --- |',
    ];
    items.forEach((item, i) => {
      const verdict = item.status === 'done' ? draftVerdict(item.rounds) : null;
      const v = verdict ? labels[verdict] + (item.rounds.length > 1 && verdict === 'supported' ? '（补证后通过）' : '') : item.status === 'stopped' ? '已停止' : '体检失败';
      lines.push(`| ${i + 1} | ${item.claim.replace(/\|/g, '\\|')} | ${v} | ${item.rounds.length} | ${item.elapsed ? (Math.round(item.elapsed / 100) / 10) + 's' : '–'} |`);
    });
    lines.push('', '## 逐句争点与引文', '');
    items.forEach((item, i) => {
      lines.push(`### ${i + 1}. ${item.claim}`, '');
      if (!item.rounds.length) {
        lines.push(item.status === 'stopped' ? '（已停止，未完成体检）' : `（体检失败：${item.error || '未知错误'}）`, '');
        return;
      }
      item.rounds.forEach((round, ri) => {
        if (item.rounds.length > 1) lines.push(`#### 第 ${ri + 1} 轮 · ${ri === 0 ? '初判' : '补证复核'}`, '');
        for (const issue of round.response.issues) {
          lines.push(`- **${issue.claim}** — ${labels[issue.label]}：${issue.reason}`);
          for (const c of issue.citations) {
            const p = live.paragraphs.find(({ id }) => id === c.paragraphId);
            lines.push(`  > ${p?.label || c.paragraphId} · “${c.quote}”`);
          }
        }
        lines.push('');
        if (ri === item.rounds.length - 1) {
          if (round.response.question) lines.push(`**导师追问**：${round.response.question}`, '');
          if (round.response.suggestedClaim) lines.push(`**建议改稿**：${round.response.suggestedClaim}`, '');
        }
      });
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = el('a');
    a.href = url;
    const d = new Date();
    a.download = `整篇体检报告-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    byId('draft-progress').textContent = '已导出整篇体检报告 Markdown。';
  }

  // ---- 文件上传（点击 / 拖拽共用） ----
  function handleFile(file) {
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') void importPdf(file);
    else if (/\.(docx|pptx)$/i.test(file.name)) void importDocFile(file);
    else if (/\.(md|txt)$/i.test(file.name) || file.type.startsWith('text/')) void importTextFile(file);
    else { live.pdfMessage = '仅支持 .pdf / .docx / .pptx / .md / .txt 文件。'; render(); }
  }

  // ---- 事件绑定 ----
  byId('initial').onclick = () => void analyze('initial', true);
  byId('submit').onclick = () => void analyze('review', true);
  byId('smart-recall').onclick = smartRecall;
  byId('export-report').onclick = exportReport;
  byId('save-card').onclick = saveCard;
  byId('open-cards').onclick = openCards;
  byId('claim').oninput = () => {
    resetRound();
    live.claim = byId('claim').value;
    render();
  };
  byId('material').oninput = () => {
    stopPdfImport();
    resetRound();
    live.material = byId('material').value;
    live.materialDirty = true;
    render();
  };
  byId('load-material').onclick = () => {
    stopPdfImport();
    releasePdfDoc();
    resetRound();
    const texts = live.material.replace(/\r\n?/g, '\n').split(/\n[^\S\n]*\n(?:[^\S\n]*\n)*/).map((text) => text.trim()).filter(Boolean);
    live.paragraphs = texts.map((text, index) => ({
      id: `p${index + 1}`, label: `第 ${index + 1} 段`, text,
    }));
    live.selected = new Set(live.paragraphs.map(({ id }) => id));
    live.materialDirty = false;
    live.fileType = 'paste';
    live.pdfName = '';
    live.pdfMessage = '';
    live.pasteMessage = texts.length ? '' : '请先粘贴原文。';
    render();
  };
  byId('pdf-file').onchange = (event) => {
    const [file] = event.target.files;
    event.target.value = '';
    if (file) handleFile(file);
  };

  const drop = byId('verifyDrop');
  drop.addEventListener('click', () => byId('pdf-file').click());
  drop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); byId('pdf-file').click(); }
  });
  for (const type of ['dragenter', 'dragover']) {
    drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add('over'); });
  }
  for (const type of ['dragleave', 'drop']) {
    drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.remove('over'); });
  }
  drop.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFile(file);
  });

  byId('select-all').onclick = () => {
    if (pending || pdfLoad || claimMode === 'batch' || live.materialDirty) return;
    for (const p of live.paragraphs) {
      if (!live.round?.ids.has(p.id)) live.selected.add(p.id);
    }
    failure = undefined;
    render();
  };
  byId('clear-selection').onclick = () => {
    if (pending || pdfLoad || claimMode === 'batch') return;
    live.selected.clear();
    failure = undefined;
    render();
  };

  function setClaimMode(next) {
    if (claimMode === next) return;
    stopRequest();
    stopDraft();
    stopDraftImport();
    claimMode = next;
    if (next === 'batch') draft.items = [];
    cardMessage = '';
    render();
  }
  byId('claim-single').onclick = () => setClaimMode('single');
  byId('claim-batch').onclick = () => setClaimMode('batch');
  byId('draft-run').onclick = () => void runDraft();
  byId('draft-stop').onclick = () => { stopDraft(); render(); };
  byId('draft-export').onclick = exportDraftReport;
  byId('draft-input').oninput = () => { draft.text = byId('draft-input').value; };
  byId('draft-src-paste').onclick = () => setDraftSource('paste');
  byId('draft-src-paper').onclick = () => setDraftSource('paper');
  byId('draft-src-self').onclick = () => setDraftSource('self');
  byId('draft-cand-top').onclick = () => { draft.candidates.forEach((c, i) => { c.selected = i < 10; }); render(); };
  byId('draft-cand-clear').onclick = () => { draft.candidates.forEach(c => { c.selected = false; }); render(); };
  byId('draft-file').onchange = (event) => {
    const [file] = event.target.files;
    event.target.value = '';
    if (file) void importDraftFile(file);
  };
  const draftDrop = byId('draftDrop');
  draftDrop.addEventListener('click', () => byId('draft-file').click());
  draftDrop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); byId('draft-file').click(); }
  });
  for (const type of ['dragenter', 'dragover']) {
    draftDrop.addEventListener(type, (e) => { e.preventDefault(); draftDrop.classList.add('over'); });
  }
  for (const type of ['dragleave', 'drop']) {
    draftDrop.addEventListener(type, (e) => { e.preventDefault(); draftDrop.classList.remove('over'); });
  }
  draftDrop.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) void importDraftFile(file);
  });
  byId('mat-lib-toggle').onclick = () => {
    const list = byId('mat-lib-list');
    list.hidden = !list.hidden;
    byId('mat-lib-toggle').setAttribute('aria-expanded', String(!list.hidden));
  };
  byId('paste-toggle').onclick = () => {
    const box = byId('paste-box');
    box.hidden = !box.hidden;
    byId('paste-toggle').setAttribute('aria-expanded', String(!box.hidden));
    if (!box.hidden) byId('material').focus();
  };
  byId('save-material').onclick = openSaveMaterial;

  store.subscribe('profiles', renderMode);
  store.subscribe('reviewCards', syncCardCount);
  store.subscribe('materials', renderLibrary);
  store.subscribe('courses', renderLibrary);
  renderLibrary();
  syncCardCount();
  syncInputs();
  render();
  void refreshConfig();

  return {
    onLeave() { stopPdfImport(); stopDraft(); stopDraftImport(); },
  };
}