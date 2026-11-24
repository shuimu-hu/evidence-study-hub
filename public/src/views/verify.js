// 模块 2：依据核查（移植自组会陪练，接入统一模型配置与复习卡数据层）
import { byId, el } from '../dom.js';
import { getJson } from '../api.js';
import * as store from '../store.js';
import { analyzeDemo, demoExamples, demoParagraphs, demoDraft } from './verify-demo.js';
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
  const cjkRuns = String(text).match(/[\u4e00-\u9fff]+/g) || [];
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
  const demo = {
    claim: demoExamples[0].claim,
    paragraphs: demoParagraphs,
    selected: new Set(['result']),
    round: null,
    recall: null,
  };
  const live = {
    claim: '',
    material: '',
    paragraphs: [],
    selected: new Set(),
    round: null,
    recall: null,
    fileType: 'paste',
  };
  let mode = 'live';   // 默认切向真实实用：我的材料 + 真实模型核查；示例演练一键可切
  let claimMode = 'single';
  let config;
  let pending;
  let failure;
  let pdfLoad;
  let pdfDoc = null;   // 当前载入 PDF 的内存句柄（不进 localStorage），供「查看原页」Canvas 对照
  let cardMessage = '';
  const draft = { items: [], running: false, stopped: false, controller: null, text: '', capNote: '' };
  let draftSeq = 0;

  const current = () => (mode === 'demo' ? demo : live);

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
    const state = current();
    const selection = state.round ? state.round.ids : state.selected;
    state.selected = mode === 'demo' ? new Set(['result']) : new Set(selection);
    state.round = null;
    state.recall = null;
    cardMessage = '';
  }

  // ---- 智能召回：BM25 打分 → Top-5 置顶 + 自动勾选 ----
  function smartRecall() {
    const state = current();
    const claim = state.claim.trim();
    if (!claim || state.paragraphs.length < 2 || pending || pdfLoad) return;
    const scored = bm25Scores(claim, state.paragraphs).sort((a, b) => b.score - a.score);
    const max = scored[0]?.score || 0;
    const top = scored.filter(s => s.score > 0).slice(0, 5);
    if (!top.length) {
      state.recall = { scores: {}, topIds: [], message: '没有段落与汇报句存在关键词重合，请检查汇报句或补充原文。' };
      render();
      return;
    }
    const scores = {};
    for (const s of scored) scores[s.id] = max > 0 ? s.score / max : 0;
    const topIds = top.map(s => s.id);
    const topSet = new Set(topIds);
    state.paragraphs = [
      ...topIds.map(id => state.paragraphs.find(p => p.id === id)),
      ...state.paragraphs.filter(p => !topSet.has(p.id)),
    ];
    const kept = state.round ? [...state.round.ids] : [];
    state.selected = new Set([...kept, ...topIds]);
    state.recall = {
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
    if (mode === 'live') renderMode();
  }

  function switchMode(next) {
    if (mode === next) return;
    stopRequest();
    stopPdfImport();
    stopDraft();
    draft.items = [];
    mode = next;
    cardMessage = '';
    syncInputs();
    render();
    if (mode === 'live') void refreshConfig();
    if (mode === 'demo' && !demo.round) void analyze('initial');
  }

  function syncInputs() {
    byId('claim').value = current().claim;
    byId('material').value = live.material;
    byId('draft-input').value = draft.text;
  }

  function canRunModelCase() {
    return mode === 'live' && claimMode === 'single' && !pending && !pdfLoad
      && !live.claim && !live.material && !live.paragraphs.length;
  }

  function renderMode() {
    const isDemo = mode === 'demo';
    const isBatch = claimMode === 'batch';
    const usesCase = live.paragraphs === demoParagraphs;
    byId('mode-demo').setAttribute('aria-pressed', String(isDemo));
    byId('mode-live').setAttribute('aria-pressed', String(!isDemo));
    byId('claim-single').setAttribute('aria-pressed', String(!isBatch));
    byId('claim-batch').setAttribute('aria-pressed', String(isBatch));
    byId('single-claim-box').hidden = isBatch;
    byId('draft-box').hidden = !isBatch;
    byId('draft-demo-box').hidden = !isDemo;
    byId('draft-live-box').hidden = isDemo;
    byId('demo-picker').hidden = !isDemo || isBatch;
    byId('model-case').hidden = !canRunModelCase();
    byId('paste-box').hidden = isDemo;
    byId('save-material').hidden = !(mode === 'live' && live.paragraphs.length && !live.materialDirty);
    byId('mode-description').textContent = isBatch
      ? '整篇批量体检：自动拆句，逐句召回原文并核查，汇总看板一键导出。'
      : isDemo
        ? '从虚构研究开始，练习用原文复核汇报句。'
        : usesCase ? '当前材料来自虚构研究，可以继续提交方法页复核。'
          : '导入 PDF / Word / PPT / Markdown / TXT 或粘贴论文原文，选取本轮依据，核查汇报句。';
    let modelLabel;
    const profile = store.activeProfile();
    if (store.llmReady()) modelLabel = `模型分析 · ${profile.name || profile.model}`;
    else if (config?.configured === true) modelLabel = config.model ? `模型分析 · ${config.model}（服务端兜底）` : '模型分析（服务端兜底）';
    else if (config?.configured === false) modelLabel = '模型分析 · 尚未配置，请在右上角设置';
    else modelLabel = '模型连接状态未知';
    const resolvedModel = live.round?.response.model;
    if (resolvedModel) modelLabel = `模型分析 · ${resolvedModel}`;
    if (usesCase) modelLabel = `虚构案例 · ${modelLabel}`;
    byId('feedback-mode').textContent = isBatch
      ? (isDemo ? '示例演练 · 整篇体检' : modelLabel + ' · 整篇体检')
      : isDemo ? '示例演练 · 预设反馈' : modelLabel;
    byId('draft-run').disabled = draft.running;
    byId('draft-stop').hidden = !draft.running;
    const finished = draft.items.filter(i => i.status === 'done' || i.status === 'error').length;
    const stopped = draft.items.filter(i => i.status === 'stopped').length;
    byId('draft-progress').textContent = draft.running || finished || stopped
      ? `已完成 ${finished} / ${draft.items.length}${stopped ? ` · 已停止 ${stopped}` : ''}${draft.capNote ? ' · ' + draft.capNote : ''}`
      : draft.capNote || '';
  }

  function renderSources() {
    const state = current();
    const hasRound = Boolean(state.round);
    const isBatch = claimMode === 'batch';
    byId('source-help').textContent = isBatch
      ? '整篇体检自动为每句召回 Top-4 最相关段落，无需手动勾选。'
      : hasRound
        ? state.round.ids.size === state.paragraphs.length ? '原文已全部纳入本轮判断。' : '勾选新的原文段落，再提交复核。'
        : mode === 'demo' ? '初判固定采用第 2 页结果。'
          : '勾选初判要用的段落。其余段落可留到复核时再提交。';
    byId('paste-status').textContent = live.materialDirty
      ? '原文已编辑，请重新载入段落。'
      : live.pasteMessage || (live.paragraphs.length && !live.pdfName ? `已载入 ${live.paragraphs.length} 段。` : '');
    byId('pdf-status').textContent = live.pdfMessage || '';
    const recallBtn = byId('smart-recall');
    recallBtn.hidden = isBatch || state.paragraphs.length < 2;
    recallBtn.disabled = Boolean(pending || pdfLoad || !state.claim.trim() || state.materialDirty);
    byId('recall-status').textContent = isBatch ? '' : state.recall?.message || '';
    const list = byId('source-list');
    list.replaceChildren();
    for (const paragraph of state.paragraphs) {
      const added = state.round?.ids.has(paragraph.id);
      const section = el('section', undefined, 'source');
      section.id = `source-${paragraph.id}`;
      section.tabIndex = -1;
      const label = el('label', undefined, 'source-heading');
      const input = el('input');
      input.type = 'checkbox';
      input.value = paragraph.id;
      input.checked = Boolean(added) || state.selected.has(paragraph.id);
      input.disabled = Boolean(added || pending || pdfLoad || isBatch || state.materialDirty || (!hasRound && mode === 'demo'));
      input.onchange = () => {
        if (input.checked) state.selected.add(paragraph.id);
        else state.selected.delete(paragraph.id);
        failure = undefined;
        renderButtons();
        renderFeedback();
      };
      label.append(input, document.createTextNode(paragraph.label));
      if (added) label.append(el('small', '已纳入'));
      const pageBtn = viewPageButton(paragraph.id, '');
      if (pageBtn) label.append(pageBtn);
      const rel = state.recall?.scores?.[paragraph.id];
      if (rel != null) {
        const isTop = state.recall.topIds.includes(paragraph.id);
        label.append(el('small', `相关度 ${Math.round(rel * 100)}%`, 'recall-chip' + (isTop ? ' top' : '')));
      }
      section.append(label, el('blockquote', paragraph.text));
      list.append(section);
    }
  }

  function renderButtons() {
    const state = current();
    const isBatch = claimMode === 'batch';
    const initial = byId('initial');
    initial.textContent = failure?.kind === 'initial' ? '重试初判' : state.round ? '重新初判' : '开始初判';
    initial.disabled = Boolean(isBatch || pending || pdfLoad || !state.claim.trim() || !state.paragraphs.length
      || state.materialDirty || (!state.round && !state.selected.size));
    const submit = byId('submit');
    submit.hidden = isBatch || !state.round || state.round.ids.size === state.paragraphs.length;
    submit.textContent = failure?.kind === 'review' ? '重试补证' : '提交证据';
    submit.disabled = Boolean(pending || pdfLoad || !state.selected.size);
  }

  function locate(citation) {
    const paragraph = current().paragraphs.find((item) => item.id === citation.paragraphId);
    const section = paragraph && byId(`source-${paragraph.id}`);
    const offset = paragraph?.text.indexOf(citation.quote);
    if (!section || offset < 0) return;
    for (const item of current().paragraphs) {
      byId(`source-${item.id}`).querySelector('blockquote').textContent = item.text;
    }
    section.querySelector('blockquote').replaceChildren(
      paragraph.text.slice(0, offset),
      el('mark', citation.quote),
      paragraph.text.slice(offset + citation.quote.length),
    );
    section.focus({ preventScroll: true });
    section.scrollIntoView({ block: 'center' });
  }

  function judgment(issue, prefix = '') {
    const line = el('p', undefined, prefix === '先前判断' ? 'judgment before' : 'judgment');
    const title = prefix ? `${prefix} · ${labels[issue.label]}` : labels[issue.label];
    line.append(el('strong', title, `tone-${issue.label}`), document.createTextNode(issue.reason));
    return line;
  }

  function renderFeedback() {
    const state = current();
    const round = state.round;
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
    byId('feedback-title').textContent = !round ? '等待初判' : round.before ? '补证复核' : '初次判断';
    const sources = byId('round-sources');
    sources.hidden = !round;
    if (round) {
      const list = state.paragraphs.filter(({ id }) => round.ids.has(id)).map(({ label }) => label);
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
      analysis.append(el('p', '确认汇报句和原文依据后，点击“开始初判”。', 'empty'));
      return;
    }

    if (round.before) {
      const submitted = state.paragraphs.filter(({ id }) => round.addedIds.includes(id)).map(({ label }) => label);
      const detail = mode === 'demo' && round.addedIds.includes('archive')
        ? '。归档说明只涉及记录管理，对本轮争点没有新增依据。' : '';
      analysis.append(el('p', `本轮新增 · ${submitted.join('、')}${detail}`, 'note'));
    }
    const { issues, question, suggestedClaim, discardedCitations } = round.response;
    if (issues.every(({ label }) => label === 'supported')) {
      analysis.append(el('p', '本轮各项判断均有原文依据。', 'action-status'));
    }
    if (discardedCitations) {
      analysis.append(el('p', `有 ${discardedCitations} 条引文未通过段落核对，已隐藏。`, 'note'));
    }
    for (const issue of issues) {
      const item = el('article', undefined, 'issue');
      item.append(el('h3', issue.claim));
      const previous = round.before?.find(({ id }) => id === issue.id);
      if (previous) item.append(judgment(previous, '先前判断'));
      item.append(judgment(issue, previous ? '当前判断' : ''));
      for (const citation of issue.citations) {
        const paragraph = state.paragraphs.find(({ id }) => id === citation.paragraphId);
        const button = el('button', `${paragraph.label} · “${citation.quote}”`, 'citation');
        button.onclick = () => locate(citation);
        item.append(button);
        const pageBtn = viewPageButton(citation.paragraphId, citation.quote);
        if (pageBtn) item.append(pageBtn);
      }
      if (issue.label === 'insufficient' || issue.label === 'contradicted') {
        const tutorBtn = el('button', '◈ 为什么不成立？去辅助学习拆解', 'issue-tutor-btn');
        tutorBtn.type = 'button';
        tutorBtn.onclick = () => {
          const submitted = state.paragraphs.filter(({ id }) => round.ids.has(id));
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
    if (suggestedClaim) {
      const block = el('aside', undefined, 'suggestion');
      const adopt = el('button', '采用建议并编辑', 'v-btn secondary');
      adopt.onclick = () => {
        byId('claim').value = suggestedClaim;
        byId('claim').dispatchEvent(new Event('input'));
        byId('claim').focus();
      };
      block.append(el('h3', '建议改稿'), el('p', suggestedClaim), adopt);
      analysis.append(block);
    }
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
    const state = current();
    if (claimMode === 'batch') return;
    if (pending || (kind === 'review' ? byId('submit').disabled : byId('initial').disabled)) return;
    const previous = kind === 'review' ? state.round.response.issues : [];
    const addedIds = kind === 'review' ? [...state.selected] : [];
    const ids = kind === 'review' ? new Set([...state.round.ids, ...addedIds])
      : new Set(state.round?.ids ?? state.selected);
    if (mode === 'demo' && kind === 'initial') {
      ids.clear();
      ids.add('result');
    }
    const action = { controller: new AbortController(), kind };
    const claim = state.claim.trim();
    const paragraphs = state.paragraphs.filter(({ id }) => ids.has(id));
    pending = action;
    failure = undefined;
    cardMessage = '';
    render();
    if (revealFeedback && matchMedia('(max-width: 820px)').matches) {
      byId('feedback-title').scrollIntoView({ block: 'start' });
    }
    try {
      let raw;
      if (mode === 'demo') {
        raw = analyzeDemo(claim, ids);
      } else {
        const response = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: action.controller.signal,
          body: JSON.stringify({ claim, paragraphs, previous, addedIds, llm: store.analyzeLlmConfig('reasoning') }),
        });
        raw = await response.json();
        if (!response.ok || raw?.error) throw new Error(raw?.error || '模型请求失败。');
      }
      if (pending !== action) return;
      const response = ensureMatches(raw, paragraphs, previous);
      state.round = { response, ids, addedIds, before: previous.length ? previous : null, claim };
      state.selected = new Set();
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
    const { round, paragraphs } = current();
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
    const state = current();
    const round = state.round;
    if (!round) return;
    const { issues, question, suggestedClaim } = round.response;
    const included = state.paragraphs.filter(({ id }) => round.ids.has(id));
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
          const p = state.paragraphs.find(({ id }) => id === c.paragraphId);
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

  // ---- 接收一手检索送来的待核查句与证据原文 ----
  incomingApply = ({ claim, paragraphs, note }) => {
    stopRequest();
    stopPdfImport();
    stopDraft();
    releasePdfDoc();
    claimMode = 'single';
    mode = 'live';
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
    document.querySelector('.verify-scroll').scrollTop = 0;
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
    releasePdfDoc();
    claimMode = 'single';
    mode = 'live';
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
    document.querySelector('.verify-scroll').scrollTop = 0;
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
      list.append(el('p', '还没有存入的材料。载入 PDF / Markdown / TXT 或粘贴原文后，点「💾 存入本地材料库」。', 'note'));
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
      live.pdfMessage = `已从 ${file.name} 载入 ${paragraphs.length} 段（${summary}${kind === 'pptx' ? '，保留页码标记' : ''}）。${capped}可点「💾 存入本地材料库」。`;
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
        let raw;
        if (mode === 'demo') {
          await new Promise(r => setTimeout(r, 240));
          if (draft.stopped) throw Object.assign(new Error('已停止'), { name: 'AbortError' });
          raw = analyzeDemo(item.claim, ids);
        } else {
          const controller = new AbortController();
          draft.controller = controller;
          const response = await fetch('/api/analyze', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({ claim: item.claim, paragraphs: spec.paragraphs, previous, addedIds: spec.addedIds, llm: store.analyzeLlmConfig('reasoning') }),
          });
          raw = await response.json();
          if (!response.ok || raw?.error) throw new Error(raw?.error || '模型请求失败。');
        }
        const response = ensureMatches(raw, spec.paragraphs, previous);
        item.rounds.push({ response, ids, addedIds: spec.addedIds, before: previous.length ? previous : null });
        previous = response.issues;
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
    let specs;
    let capNote = '';
    if (mode === 'demo') {
      specs = demoDraft.map(d => ({
        claim: d.claim,
        rounds: d.rounds.map((ids, ri) => ({
          ids,
          addedIds: ri ? ids.filter(id => !d.rounds[0].includes(id)) : [],
          paragraphs: demoParagraphs.filter(p => ids.includes(p.id)),
        })),
      }));
    } else {
      draft.text = byId('draft-input').value;
      const sentences = splitDraft(draft.text);
      if (!sentences.length) { byId('draft-progress').textContent = '请先粘贴整段 / 整篇汇报稿。'; return; }
      if (!live.paragraphs.length) { byId('draft-progress').textContent = '请先在「原文依据」载入原文，或从本地材料库选择一份材料。'; return; }
      if (!store.llmReady() && config?.configured !== true) { byId('draft-progress').textContent = '我的材料整篇体检需要配置模型；可先切到「示例演练」免 Key 体验。'; return; }
      if (sentences.length > 8) capNote = `共拆出 ${sentences.length} 句，单批上限 8 句，已保留前 8 句。`;
      specs = sentences.slice(0, 8).map(claim => {
        const scored = bm25Scores(claim, live.paragraphs).sort((a, b) => b.score - a.score);
        let top = scored.filter(s => s.score > 0).slice(0, 4);
        if (!top.length) top = scored.slice(0, 4);
        const ids = top.map(s => s.id);
        return { claim, rounds: [{ ids, addedIds: [], paragraphs: live.paragraphs.filter(p => ids.includes(p.id)) }] };
      });
    }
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
      analysis.append(el('p', mode === 'demo'
        ? '点击「开始整篇体检」，免 Key 走完 4 句示范稿的拆句体检流程。'
        : '粘贴整篇稿件并载入原文后，点击「开始整篇体检」。', 'empty'));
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
            const block = el('div', undefined, 'draft-issue');
            block.append(el('h4', issue.claim));
            const previous = round.before?.find(({ id }) => id === issue.id);
            if (previous) block.append(judgment(previous, '先前判断'));
            block.append(judgment(issue, previous ? '当前判断' : ''));
            for (const citation of issue.citations) {
              const paragraph = current().paragraphs.find(({ id }) => id === citation.paragraphId);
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
            if (round.response.suggestedClaim) body.append(el('p', '建议改稿：' + round.response.suggestedClaim, 'note'));
          }
        });
        if (verdict === 'insufficient' || verdict === 'contradicted') {
          const tutorBtn = el('button', '◈ 去辅助学习拆解', 'issue-tutor-btn');
          tutorBtn.type = 'button';
          tutorBtn.addEventListener('click', () => {
            const last = item.rounds[item.rounds.length - 1];
            const problems = last.response.issues.filter(x => x.label !== 'supported');
            const submitted = current().paragraphs.filter(p => last.ids.has(p.id));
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
            const p = current().paragraphs.find(({ id }) => id === c.paragraphId);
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

  // ---- 事件绑定 ----
  byId('mode-demo').onclick = () => switchMode('demo');
  byId('mode-live').onclick = () => switchMode('live');
  byId('run-model-case').onclick = () => {
    if (!canRunModelCase()) return;
    live.claim = demoExamples[0].claim;
    live.paragraphs = demoParagraphs;
    live.selected = new Set(['result']);
    syncInputs();
    render();
    byId('claim').focus({ preventScroll: true });
    void analyze('initial', true);
  };
  byId('initial').onclick = () => void analyze('initial', true);
  byId('submit').onclick = () => void analyze('review', true);
  byId('smart-recall').onclick = smartRecall;
  byId('export-report').onclick = exportReport;
  byId('save-card').onclick = saveCard;
  byId('open-cards').onclick = openCards;
  byId('claim').oninput = () => {
    resetRound();
    current().claim = byId('claim').value;
    if (mode === 'demo') {
      const index = demoExamples.findIndex(({ claim }) => claim === current().claim.trim());
      byId('example').value = index < 0 ? '' : String(index);
    }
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
    if (!file) return;
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') void importPdf(file);
    else if (/\.(docx|pptx)$/i.test(file.name)) void importDocFile(file);
    else if (/\.(md|txt)$/i.test(file.name) || file.type.startsWith('text/')) void importTextFile(file);
    else { live.pdfMessage = '仅支持 .pdf / .docx / .pptx / .md / .txt 文件。'; render(); }
  };

  function setClaimMode(next) {
    if (claimMode === next) return;
    stopRequest();
    stopDraft();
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
  byId('mat-lib-toggle').onclick = () => {
    const list = byId('mat-lib-list');
    list.hidden = !list.hidden;
    byId('mat-lib-toggle').setAttribute('aria-expanded', String(!list.hidden));
  };
  byId('save-material').onclick = openSaveMaterial;

  const picker = byId('example');
  demoExamples.forEach(({ claim }, index) => picker.add(new Option(claim, String(index))));
  const custom = new Option('已编辑的汇报句', '');
  custom.disabled = true;
  picker.add(custom);
  picker.onchange = () => {
    resetRound();
    demo.claim = demoExamples[Number(picker.value)].claim;
    syncInputs();
    render();
    void analyze('initial');
  };

  store.subscribe('profiles', () => { if (mode === 'live') renderMode(); });
  store.subscribe('reviewCards', syncCardCount);
  store.subscribe('materials', renderLibrary);
  store.subscribe('courses', renderLibrary);
  byId('draft-demo-text').textContent = demoDraft.map(d => d.claim).join('\n');
  renderLibrary();
  syncCardCount();
  syncInputs();
  render();
  void analyze('initial');

  return {
    onLeave() { stopPdfImport(); stopDraft(); },
  };
}