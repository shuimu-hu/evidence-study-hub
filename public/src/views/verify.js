// 模块 2：依据核查（左原文证据库 · 右核查审阅台，真实本地材料工作台）
import { byId, el, safeLink } from '../dom.js';
import { getJson, postJson } from '../api.js';
import * as store from '../store.js';
import { openReviewCardsDialog, askTutor } from './modules.js';
import { diffClaimRewrite, computeAuditHealth, extractPaperReferences } from './paper-audit.js';
import { bm25Scores, searchKbs } from '../kb-query.js';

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

// ---- 轻量 BM25 相关度打分：已抽取至 ../kb-query.js 全站共享（智能召回 + 知识库召回共用） ----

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
  const draft = {
    items: [], running: false, stopped: false, controller: null, text: '', capNote: '', source: 'paste', candidates: [], importNote: '', maxSelect: 15,
    paperText: '', refs: [], refPanelOpen: false, refPasteOpen: false,
    aiClaims: { running: false, note: '' },
    refCheck: { running: false, items: null, summary: null, note: '' },
    peer: { running: false, data: null, error: '', open: [] },
    filter: 'all',
  };
  let draftSeq = 0;
  let draftImport = null;
  // 外部一手证据补证：按争点缓存检索结果与已加入左栏的条目
  const externalCache = new Map();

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
      message: `已按 BM25 相关度置顶并勾选 Top ${top.length} 段（本地相关度打分），可手动微调勾选。`,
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
      ? '整篇批量体检：粘贴或导入整篇论文，智能清洗噪点与论断风险识别，逐句召回原文核查，汇总看板一键导出。'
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
      : '.pdf / .docx / .md / .txt · 左栏放参考文献 / 实验记录，智能清洗噪点与论断风险识别';
    byId('draft-import-status').textContent = draft.importNote;
    renderDraftCandidates();
    renderRefPanel();
  }

  // ---- Scite.ai 级参考文献真实性 & 撤稿体检面板 ----
  function renderRefPanel() {
    const toggle = byId('ref-check-toggle');
    toggle.setAttribute('aria-expanded', String(draft.refPanelOpen));
    toggle.textContent = draft.refs.length ? `📚 参考文献体检 (${draft.refs.length})` : '📚 参考文献体检';
    byId('ref-check-panel').hidden = !draft.refPanelOpen;
    if (!draft.refPanelOpen) return;
    byId('ref-check-count').textContent = draft.refs.length ? `共 ${draft.refs.length} 条 · 单批上限 15 条` : '导入论文自动提取，或粘贴文献列表';
    const pasteToggle = byId('ref-check-paste-toggle');
    pasteToggle.setAttribute('aria-expanded', String(draft.refPasteOpen));
    byId('ref-check-paste').hidden = !draft.refPasteOpen;
    const run = byId('ref-check-run');
    run.disabled = draft.refCheck.running || !draft.refs.length;
    run.textContent = draft.refCheck.running ? '核验中…' : '核验文献真实性';
    byId('ref-check-status').textContent = draft.refCheck.note;
    const summary = byId('ref-check-summary');
    const list = byId('ref-check-list');
    summary.replaceChildren();
    list.replaceChildren();
    const s = draft.refCheck.summary;
    summary.hidden = !s;
    if (s) {
      [['verified', `🟢 已核实 ${s.verified}`], ['retracted', `🔴 已撤稿 ${s.retracted}`], ['unverified', `🟡 未查到 ${s.unverified}`], ['error', `⚪ 网络受阻 ${s.error}`]].forEach(([tone, text]) => {
        summary.append(el('span', text, 'ref-sum-chip ref-' + tone));
      });
    }
    for (const item of draft.refCheck.items || []) {
      const row = el('div', undefined, 'ref-item ref-' + item.status);
      const badgeText = { verified: '🟢 已核实', retracted: '🔴 已撤稿', unverified: '🟡 未查到', error: '⚪ 网络受阻' }[item.status] || item.status;
      row.append(el('span', badgeText, 'ref-badge ref-' + item.status));
      const body = el('div', undefined, 'ref-item-body');
      if (item.matchedTitle) body.append(el('strong', item.matchedTitle, 'ref-matched-title'));
      body.append(el('p', item.raw, 'ref-raw'));
      const metaParts = [];
      if (item.year) metaParts.push(String(item.year));
      if (item.venue) metaParts.push(item.venue);
      if (item.citedBy != null) metaParts.push(`Cited ${item.citedBy}`);
      if (metaParts.length && (item.status === 'verified' || item.status === 'retracted')) {
        body.append(el('span', metaParts.join(' · '), 'ref-meta'));
      }
      if (item.status === 'retracted') body.append(el('p', '该文献已被撤稿，引用需极其谨慎并明确说明。', 'ref-warning'));
      if (item.status === 'unverified') body.append(el('p', '未在 Crossref / OpenAlex 匹配到，疑似 AI 编造或题录有误，请人工核对。', 'ref-warning'));
      if (item.status === 'error') body.append(el('p', '网络受阻未能核验，不代表文献造假，可稍后重试。', 'ref-note'));
      const link = safeLink(item.url, item.doi ? `DOI 原文 ↗` : '打开来源 ↗', 'ref-link');
      if (link && (item.status === 'verified' || item.status === 'retracted')) body.append(link);
      row.append(body);
      list.append(row);
    }
  }

  function parseRefPaste() {
    const text = byId('ref-check-input').value.trim();
    if (!text) { draft.refCheck.note = '请先粘贴参考文献列表。'; render(); return; }
    const refs = extractPaperReferences([{ id: 'ref-paste', label: '', text: 'References\n' + text }]);
    if (!refs.length) { draft.refCheck.note = '未解析到文献条目，请按 [1] / 1. 编号或逐行一条粘贴。'; render(); return; }
    draft.refs = refs;
    draft.refCheck.items = null;
    draft.refCheck.summary = null;
    draft.refCheck.note = `已解析 ${refs.length} 条参考文献，点击「核验文献真实性」开始体检。`;
    draft.refPanelOpen = true;
    render();
  }

  async function runRefCheck() {
    if (draft.refCheck.running || !draft.refs.length) return;
    draft.refCheck.running = true;
    draft.refCheck.note = '正在逐条核验文献真实性与撤稿记录（Crossref / OpenAlex，并发 ≤ 3）…';
    render();
    try {
      const data = await postJson('/api/verify/check-references', { references: draft.refs.slice(0, 15) });
      draft.refCheck.items = data.items;
      draft.refCheck.summary = data.summary;
      draft.refCheck.note = '';
    } catch (error) {
      draft.refCheck.note = `文献核验暂不可用：${error.message}`;
    } finally {
      draft.refCheck.running = false;
      render();
    }
  }

  // ---- AI 深度提炼核心论断（顶会审稿人视角），失败无缝保留本地抽句 ----
  async function aiExtractClaims() {
    if (draft.aiClaims.running || !draft.paperText) return;
    draft.aiClaims.running = true;
    draft.aiClaims.note = 'AI 正在以顶会审稿人视角深度提炼核心科学论断…';
    render();
    try {
      const data = await postJson('/api/verify/extract-claims', {
        text: draft.paperText,
        mode: draft.source === 'self' ? 'self' : 'paper',
        maxClaims: 12,
        llm: store.analyzeLlmConfig('reasoning'),
      });
      const riskScore = { 数值断言: 6, 因果推断: 6, 范围推广: 5, 对比优势: 4, 核心结论: 3 };
      draft.candidates = data.claims.map((c, i) => ({
        id: `ai${i + 1}`, text: c.text, score: riskScore[c.flawRisk] || 3, tags: [c.flawRisk],
        ai: true, aiReason: c.reason, aiSection: c.section, paragraphLabel: c.section, claimZone: true,
        selected: i < 10,
      }));
      draft.maxSelect = 15;
      draft.aiClaims.note = `AI 已提炼 ${data.claims.length} 条核心论断（${data.model}），按审稿风险类型标注并附「为何必查」提示，可微调勾选后开始体检。`;
    } catch (error) {
      draft.aiClaims.note = `AI 提炼暂不可用（${error.message}），已保留本地智能抽句结果，可直接开始体检。`;
    } finally {
      draft.aiClaims.running = false;
      render();
    }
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
    const aiBtn = byId('draft-ai-claims');
    const modelReady = store.llmReady() || config?.configured === true;
    aiBtn.hidden = !draft.candidates.length || draft.source === 'paste' || !modelReady || draft.candidates.some(c => c.ai);
    aiBtn.disabled = draft.aiClaims.running;
    aiBtn.textContent = draft.aiClaims.running ? '⏳ AI 深度提炼中…' : '✨ AI 智能提炼核心论断';
    byId('draft-ai-status').textContent = draft.aiClaims.note;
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
      for (const t of c.tags) meta.append(el('span', t, 'cand-tag' + (c.ai ? ' ai-risk' : '')));
      if (c.claimZone && !c.ai) meta.append(el('span', '摘要/结论区', 'cand-tag zone'));
      if (c.paragraphLabel) meta.append(el('span', c.paragraphLabel, 'cand-src'));
      body.append(meta, el('span', c.text, 'draft-cand-text'));
      if (c.ai && c.aiReason) body.append(el('span', `为何必查：${c.aiReason}`, 'cand-ai-reason'));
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
    draft.paperText = '';
    draft.refs = [];
    draft.refPanelOpen = false;
    draft.refPasteOpen = false;
    draft.aiClaims = { running: false, note: '' };
    draft.refCheck = { running: false, items: null, summary: null, note: '' };
    draft.peer = { running: false, data: null, error: '', open: [] };
    draft.filter = 'all';
    externalCache.clear();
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
    draft.paperText = paragraphs.map(p => String(p.text || '')).join('\n\n').slice(0, 18000);
    draft.refs = extractPaperReferences(paragraphs);
    draft.refPanelOpen = draft.refs.length > 0;
    draft.refCheck = { running: false, items: null, summary: null, note: '' };
    draft.aiClaims = { running: false, note: '' };
    draft.peer = { running: false, data: null, error: '', open: [] };
    draft.filter = 'all';
    externalCache.clear();
    const refNote = draft.refs.length ? ` 检测到文末参考文献 ${draft.refs.length} 条，可在「参考文献体检」面板核验真实性与撤稿记录。` : '';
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
        ? `已从「${name}」抽出 ${res.sentenceCount} 句（清洗噪点 ${removed} 段），候选断言 ${res.candidates.length} 个，默认勾选 Top ${Math.min(res.defaultSelect, res.candidates.length)}。${split.fallbackUsed ? split.note : ''}${refNote}`
        : '摘要/结论区未抽到可核查断言，可改用「导入稿件对照核查」或手动粘贴。';
    } else {
      const res = audit.extractScoredClaims(cleaned.paragraphs);
      draft.candidates = res.candidates;
      draft.maxSelect = res.maxSelect;
      draft.importNote = res.candidates.length
        ? `已从「${name}」拆出 ${res.sentenceCount} 句（清洗噪点 ${removed} 段），筛出 ${res.totalCandidates} 个候选断言，按风险排序展示前 ${res.candidates.length} 个，默认勾选 Top ${Math.min(res.defaultSelect, res.candidates.length)}。${refNote}`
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

  // ---- NotebookLM 热力染色：统计每段被引用次数（按当前核查结果） ----
  function paragraphHeat() {
    const map = new Map();
    const add = (issue) => {
      for (const citation of issue.citations) {
        const entry = map.get(citation.paragraphId) || { supported: 0, insufficient: 0, contradicted: 0 };
        entry[issue.label]++;
        map.set(citation.paragraphId, entry);
      }
    };
    if (claimMode === 'batch') {
      for (const item of draft.items) {
        if (item.status !== 'done' || !item.rounds.length) continue;
        item.rounds[item.rounds.length - 1].response.issues.forEach(add);
      }
    } else if (live.round) {
      live.round.response.issues.forEach(add);
    }
    return map;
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
    const heatMap = paragraphHeat();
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
      const heat = heatMap.get(paragraph.id);
      if (heat) {
        const kind = heat.contradicted ? 'contradicted' : heat.insufficient ? 'insufficient' : 'supported';
        const heatText = kind === 'contradicted' ? `反驳 ${heat[kind]} 处` : kind === 'insufficient' ? `待补证 ${heat[kind]} 处` : `支撑 ${heat[kind]} 处`;
        section.classList.add('heat-' + kind);
        label.append(el('small', heatText, 'heat-chip heat-' + kind));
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

  // ---- Grammarly 词级红绿 Diff：删改词 <del> 淡红删除线，新增严谨词 <ins> 淡绿加粗 ----
  function diffView(original, suggested) {
    const view = el('div', undefined, 'diff-view');
    for (const op of diffClaimRewrite(original, suggested)) {
      if (op.type === 'del') view.append(el('del', op.text, 'diff-del'));
      else if (op.type === 'ins') view.append(el('ins', op.text, 'diff-ins'));
      else view.append(document.createTextNode(op.text));
    }
    return view;
  }

  function suggestionBlock(suggestedClaim, original) {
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
    block.append(el('h3', '建议改稿 · 词级对比'), diffView(original || '', suggestedClaim), actions, copyStatus);
    return block;
  }

  // ---- 外部一手证据原地补证：检索 → 引文卡片 → 一键加入左栏原文库 ----
  async function fetchExternal(key, claim) {
    const state = externalCache.get(key);
    if (!state || state.running) return;
    state.running = true;
    state.error = '';
    render();
    try {
      const report = await postJson('/api/primary-sources', { question: claim, scope: 'paper' });
      state.items = Array.isArray(report.evidence) ? report.evidence.slice(0, 4) : [];
    } catch (error) {
      state.error = `外部检索暂不可用：${error.message}`;
    } finally {
      state.running = false;
      render();
    }
  }

  function externalBlock(key, claim) {
    const state = externalCache.get(key) || { running: false, items: null, error: '', added: new Set() };
    externalCache.set(key, state);
    const wrap = el('div', undefined, 'external-block');
    if (!state.items && !state.running) {
      const btn = el('button', '🔍 检索外部一手证据补证', 'external-search-btn');
      btn.type = 'button';
      btn.onclick = () => void fetchExternal(key, claim);
      wrap.append(btn);
    }
    if (state.running) wrap.append(el('p', '正在检索外部一手学术来源…', 'note'));
    if (state.error) wrap.append(el('p', state.error, 'note'));
    if (state.items) {
      if (!state.items.length) wrap.append(el('p', '未检索到相关一手来源，可调整表述后重试。', 'note'));
      state.items.forEach((ev, i) => {
        const card = el('div', undefined, 'external-card');
        card.append(el('strong', ev.title || '未命名来源', 'external-title'));
        const meta = [ev.author_or_issuer, ev.venue, ev.date].filter(Boolean).join(' · ');
        if (meta) card.append(el('span', meta, 'external-meta'));
        if (ev.quote) card.append(el('blockquote', ev.quote, 'external-quote'));
        const actions = el('div', undefined, 'external-actions');
        const link = safeLink(ev.url, '打开原文 ↗', 'external-link');
        if (link) actions.append(link);
        const addBtn = el('button', state.added.has(i) ? '✓ 已加入左栏' : '＋ 加入左栏原文库', 'external-add-btn');
        addBtn.type = 'button';
        addBtn.disabled = state.added.has(i);
        addBtn.onclick = () => {
          const text = String(ev.quote || ev.title || '').trim();
          if (!text) return;
          const id = `ext-${Date.now()}-${i}`;
          live.paragraphs.push({ id, label: `外部 · ${String(ev.title || '一手来源').slice(0, 24)}`, text });
          live.selected.add(id);
          state.added.add(i);
          expandLeft();
          render();
          const section = byId(`source-${id}`);
          if (section) {
            section.scrollIntoView({ block: 'center', behavior: 'smooth' });
            section.classList.add('pulse');
            setTimeout(() => section.classList.remove('pulse'), 1800);
          }
        };
        actions.append(addBtn);
        card.append(actions);
        wrap.append(card);
      });
    }
    return wrap;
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
        if (issue.label === 'insufficient') item.append(externalBlock(`single:${issue.id}`, issue.claim));
      }
      analysis.append(item);
    }
    if (question) {
      const block = el('aside', undefined, 'follow-up');
      block.append(el('h3', '导师追问'), el('p', question));
      analysis.append(block);
    }
    if (suggestedClaim) analysis.append(suggestionBlock(suggestedClaim, round.claim));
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
    draft.peer = { running: false, data: null, error: '', open: [] };
    draft.filter = 'all';
    externalCache.clear();
    render();
    for (const item of draft.items) {
      if (draft.stopped) { item.status = 'stopped'; continue; }
      await runDraftItem(item);
    }
    draft.running = false;
    render();
  }

  // ---- FActScore 环形健康仪表盘（纯 SVG createElementNS，零字符串拼接） ----
  function healthGauge(health) {
    const wrap = el('div', undefined, 'health-gauge');
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 120 120');
    svg.setAttribute('class', 'health-ring grade-' + health.grade);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `循证健康分 ${health.score} / 100`);
    const circle = (className) => {
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', '60');
      c.setAttribute('cy', '60');
      c.setAttribute('r', '52');
      c.setAttribute('fill', 'none');
      c.setAttribute('stroke-width', '10');
      c.setAttribute('class', className);
      return c;
    };
    const track = circle('ring-track');
    const progress = circle('ring-progress');
    const circumference = 2 * Math.PI * 52;
    progress.setAttribute('stroke-dasharray', `${(circumference * health.score / 100).toFixed(1)} ${circumference.toFixed(1)}`);
    progress.setAttribute('stroke-linecap', 'round');
    progress.setAttribute('transform', 'rotate(-90 60 60)');
    const num = document.createElementNS(NS, 'text');
    num.setAttribute('x', '60');
    num.setAttribute('y', '62');
    num.setAttribute('text-anchor', 'middle');
    num.setAttribute('class', 'ring-num');
    num.textContent = String(health.score);
    const sub = document.createElementNS(NS, 'text');
    sub.setAttribute('x', '60');
    sub.setAttribute('y', '80');
    sub.setAttribute('text-anchor', 'middle');
    sub.setAttribute('class', 'ring-sub');
    sub.textContent = '健康分';
    svg.append(track, progress, num, sub);
    wrap.append(svg, el('span', health.label, 'health-grade grade-' + health.grade));
    return wrap;
  }

  function healthBoard(items, counts, health) {
    const board = el('div', undefined, 'health-board');
    board.append(healthGauge(health));
    const side = el('div', undefined, 'health-side');
    const stats = el('div', undefined, 'draft-stats');
    [['总句数', items.length, ''], ['有据支持', counts.supported, 'supported'], ['证据不足', counts.insufficient, 'insufficient'], ['与原文矛盾', counts.contradicted, 'contradicted']].forEach(([label, n, tone]) => {
      const card = el('div', undefined, 'draft-stat' + (tone ? ' tone-' + tone : ''));
      card.append(el('strong', String(n), 'draft-stat-num'), el('span', label, 'draft-stat-label'));
      stats.append(card);
    });
    side.append(stats);
    if (health.counts.total) {
      const seg = el('div', undefined, 'health-seg');
      seg.setAttribute('role', 'img');
      seg.setAttribute('aria-label', `有据支持 ${counts.supported} · 证据不足 ${counts.insufficient} · 与原文矛盾 ${counts.contradicted}`);
      for (const tone of ['supported', 'insufficient', 'contradicted']) {
        if (!counts[tone]) continue;
        const part = el('span', undefined, 'seg-' + tone);
        part.style.width = (counts[tone] / health.counts.total * 100).toFixed(1) + '%';
        seg.append(part);
      }
      side.append(seg);
    }
    const filters = el('div', undefined, 'health-filters');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', '按判定筛选');
    [['all', `全部 ${items.length}`], ['contradicted', `与原文矛盾 ${counts.contradicted}`], ['insufficient', `证据不足 ${counts.insufficient}`], ['supported', `有据支持 ${counts.supported}`]].forEach(([key, text]) => {
      const btn = el('button', text, 'health-filter' + (key !== 'all' ? ' tone-' + key : ''));
      btn.type = 'button';
      btn.dataset.filter = key;
      btn.setAttribute('aria-pressed', String(draft.filter === key));
      btn.onclick = () => { draft.filter = key; render(); };
      filters.append(btn);
    });
    side.append(filters);
    board.append(side);
    return board;
  }

  // ---- AI 审稿人深度总评 + 答辩追问预演 ----
  async function runPeerReview() {
    if (draft.peer.running) return;
    const done = draft.items.filter(i => i.status === 'done');
    if (!done.length) return;
    draft.peer.running = true;
    draft.peer.error = '';
    render();
    const results = done.slice(0, 15).map((item) => {
      const last = item.rounds[item.rounds.length - 1];
      return {
        claim: item.claim,
        verdict: draftVerdict(item.rounds),
        reasons: last.response.issues.map(x => `${x.claim}：${x.reason}`).join('\n').slice(0, 2000),
        suggestedClaim: last.response.suggestedClaim || '',
      };
    });
    const health = computeAuditHealth(done.map(i => draftVerdict(i.rounds)));
    try {
      const data = await postJson('/api/verify/peer-review', {
        results,
        healthScore: health.score,
        refSummary: draft.refCheck.summary || undefined,
        llm: store.analyzeLlmConfig('reasoning'),
      });
      draft.peer.data = data.review;
      draft.peer.open = data.review.defenseQuestions.map(() => false);
    } catch (error) {
      draft.peer.error = error.message;
    } finally {
      draft.peer.running = false;
      render();
    }
  }

  function peerReviewCard(review) {
    const card = el('div', undefined, 'peer-review-card');
    const head = el('div', undefined, 'pr-head');
    head.append(el('h3', '🎓 AI 审稿人总评'));
    const regen = el('button', '重新生成', 'v-mini-btn');
    regen.type = 'button';
    regen.disabled = draft.peer.running;
    regen.onclick = () => void runPeerReview();
    head.append(regen);
    card.append(head, el('p', review.overallVerdict, 'pr-overall'));
    const strengths = el('div', undefined, 'pr-block');
    strengths.append(el('h4', '扎实亮点'));
    const ul = el('ul', undefined, 'pr-strengths');
    review.strengths.forEach(s => ul.append(el('li', s)));
    strengths.append(ul);
    card.append(strengths);
    if (review.criticalFlaws.length) {
      const flaws = el('div', undefined, 'pr-block');
      flaws.append(el('h4', '致命硬伤修复清单'));
      review.criticalFlaws.forEach((f) => {
        const row = el('div', undefined, 'pr-flaw');
        const badges = el('div', undefined, 'pr-flaw-badges');
        badges.append(el('span', f.type, 'pr-type'), el('span', `优先级 ${f.fixPriority}`, 'pr-pri ' + (f.fixPriority === '高' ? 'high' : 'mid')));
        row.append(badges, el('p', f.issue, 'pr-issue'));
        if (f.action) row.append(el('p', `改法：${f.action}`, 'pr-action'));
        flaws.append(row);
      });
      card.append(flaws);
    }
    const questions = el('div', undefined, 'pr-block');
    questions.append(el('h4', '答辩 / 组会 · 3 大尖锐追问预演'));
    review.defenseQuestions.forEach((q, i) => {
      const item = el('div', undefined, 'pr-q');
      const open = Boolean(draft.peer.open[i]);
      const headBtn = el('button', undefined, 'pr-q-head');
      headBtn.type = 'button';
      headBtn.setAttribute('aria-expanded', String(open));
      headBtn.append(el('span', `Q${i + 1}`, 'pr-q-num'), el('span', q.question, 'pr-q-text'), el('span', open ? '▾' : '▸', 'pr-q-caret'));
      headBtn.onclick = () => { draft.peer.open[i] = !open; render(); };
      item.append(headBtn);
      if (open) {
        const body = el('div', undefined, 'pr-q-body');
        if (q.intent) body.append(el('p', `审稿人意图：${q.intent}`, 'pr-intent'));
        if (q.responseTip) body.append(el('p', `严谨回应思路：${q.responseTip}`, 'pr-tip'));
        item.append(body);
      }
      questions.append(item);
    });
    card.append(questions);
    return card;
  }

  function peerReviewSection() {
    if (draft.peer.data) return peerReviewCard(draft.peer.data);
    const wrap = el('div', undefined, 'peer-review-entry');
    const btn = el('button', draft.peer.running ? '⏳ AI 审稿人正在撰写总评…' : '🎓 生成 AI 审稿人总评与答辩追问', 'v-btn secondary peer-review-btn');
    btn.type = 'button';
    btn.id = 'peer-review-btn';
    btn.disabled = draft.peer.running;
    btn.onclick = () => void runPeerReview();
    wrap.append(btn);
    if (draft.peer.error) wrap.append(el('p', `总评生成暂不可用：${draft.peer.error}`, 'note'));
    return wrap;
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
    const health = computeAuditHealth(items.filter(i => i.status === 'done').map(i => draftVerdict(i.rounds)));
    analysis.append(healthBoard(items, counts, health));
    if (health.counts.total >= 1) analysis.append(peerReviewSection());
    const list = el('div', undefined, 'draft-list');
    const statusLabel = { idle: '等待中', running: '体检中', error: '体检失败', stopped: '已停止' };
    let shown = 0;
    items.forEach((item, i) => {
      if (draft.filter !== 'all' && !(item.status === 'done' && draftVerdict(item.rounds) === draft.filter)) return;
      shown++;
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
            if (issue.label === 'insufficient') block.append(externalBlock(`d:${item.id}:${issue.id}`, issue.claim));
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
              sug.append(el('p', '建议改稿 · 词级对比', 'note'), diffView(item.claim, round.response.suggestedClaim), copy, copyStatus);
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
    if (!shown) list.append(el('p', '当前筛选下没有已完成的条目，可切换「全部」查看。', 'empty'));
    analysis.append(list);
  }

  function exportDraftReport() {
    const items = draft.items.filter(i => i.rounds.length || i.status === 'error' || i.status === 'stopped');
    if (!items.length) return;
    const counts = { supported: 0, insufficient: 0, contradicted: 0 };
    items.filter(i => i.status === 'done').forEach(i => { counts[draftVerdict(i.rounds)]++; });
    const health = computeAuditHealth(items.filter(i => i.status === 'done').map(i => draftVerdict(i.rounds)));
    const lines = [
      '# 依据核查 · 整篇体检报告', '',
      `- **导出时间**：${new Date().toLocaleString('zh-CN')}`,
      `- **核查模式**：${byId('feedback-mode').textContent}`,
      `- **总句数**：${items.length}`,
      `- **统计**：有据支持 ${counts.supported} · 证据不足 ${counts.insufficient} · 与原文矛盾 ${counts.contradicted}`,
      `- **循证健康分**：${health.score} / 100（${health.label}）`,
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
    if (draft.peer.data) {
      const review = draft.peer.data;
      lines.push('## AI 审稿人总评', '', review.overallVerdict, '', '### 扎实亮点', '');
      review.strengths.forEach(s => lines.push(`- ${s}`));
      lines.push('');
      if (review.criticalFlaws.length) {
        lines.push('### 致命硬伤修复清单', '');
        review.criticalFlaws.forEach(f => lines.push(`- **[${f.fixPriority}] ${f.type}**：${f.issue}${f.action ? ` → 改法：${f.action}` : ''}`));
        lines.push('');
      }
      lines.push('### 答辩 / 组会 3 大尖锐追问预演', '');
      review.defenseQuestions.forEach((q, i) => {
        lines.push(`${i + 1}. ${q.question}`);
        if (q.intent) lines.push(`   - 审稿人意图：${q.intent}`);
        if (q.responseTip) lines.push(`   - 严谨回应思路：${q.responseTip}`);
      });
      lines.push('');
    }
    if (draft.refCheck.items?.length) {
      const s = draft.refCheck.summary;
      lines.push('## 参考文献真实性体检', '',
        `- **统计**：共 ${s.total} 条 · 🟢 已核实 ${s.verified} · 🔴 已撤稿 ${s.retracted} · 🟡 未查到 ${s.unverified} · ⚪ 网络受阻 ${s.error}`, '');
      const statusLabel = { verified: '🟢 已核实', retracted: '🔴 已撤稿', unverified: '🟡 未查到', error: '⚪ 网络受阻' };
      draft.refCheck.items.forEach((item, i) => {
        lines.push(`${i + 1}. **[${statusLabel[item.status] || item.status}]** ${item.raw}`);
        if (item.matchedTitle) {
          const meta = [item.year, item.venue, item.citedBy != null ? `Cited ${item.citedBy}` : null].filter(Boolean).join(' · ');
          lines.push(`   - 匹配：${item.matchedTitle}${meta ? `（${meta}）` : ''}`);
        }
        if (item.doi) lines.push(`   - DOI：${item.doi}`);
        if (item.status === 'retracted') lines.push('   - ⚠ 该文献已被撤稿，引用需极其谨慎并明确说明。');
        if (item.status === 'unverified') lines.push('   - ⚠ 未在学术库匹配到，疑似 AI 编造或题录有误，请人工核对。');
      });
      lines.push('');
    }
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
  byId('draft-ai-claims').onclick = () => void aiExtractClaims();
  byId('ref-check-toggle').onclick = () => { draft.refPanelOpen = !draft.refPanelOpen; render(); };
  byId('ref-check-paste-toggle').onclick = () => { draft.refPasteOpen = !draft.refPasteOpen; render(); };
  byId('ref-check-parse').onclick = parseRefPaste;
  byId('ref-check-run').onclick = () => void runRefCheck();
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

  // ---- 知识库召回：向已启用在线 / 离线知识库按需请求 Top-6 片段，追加左栏并自动勾选 ----
  let kbRecallBusy = false;
  byId('kb-recall').onclick = async () => {
    if (kbRecallBusy || pending || pdfLoad) return;
    const claim = live.claim.trim();
    const statusEl = byId('recall-status');
    if (!claim) { statusEl.textContent = '请先在右侧填入待核查汇报句，再按句召回知识库相关段落。'; return; }
    kbRecallBusy = true;
    const kbBtn = byId('kb-recall');
    kbBtn.disabled = true;
    statusEl.textContent = '正在向已启用知识库按需召回 Top-6 相关段落…';
    try {
      const { hits, kbCount, errors } = await searchKbs(claim, { topK: 6 });
      if (!kbCount) {
        statusEl.textContent = '还没有已启用的知识库：点顶栏「资源与知识库」接入服务器源或导入私有笔记。';
        return;
      }
      let added = 0;
      for (const hit of hits) {
        const id = `kb-${hit.kbId}-${hit.id}`;
        if (live.paragraphs.some(p => p.id === id)) continue;
        live.paragraphs.push({
          id,
          label: `知识库 · ${hit.kbName}${hit.loc ? ' · ' + hit.loc : ''}`,
          text: hit.text,
        });
        live.selected.add(id);
        added++;
      }
      live.recall = {
        scores: {}, topIds: [],
        message: added
          ? `已从知识库按需召回并勾选 ${added} 段（仅拉回 Top-${hits.length} 片段，未下载整库）。${errors.length ? '部分来源不可用：' + errors[0] : ''}`
          : (errors[0] || '知识库中没有与汇报句相关的段落。'),
      };
      expandLeft();
      render();
      if (added) {
        byId(`source-kb-${hits[0].kbId}-${hits[0].id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    } catch (err) {
      statusEl.textContent = '知识库召回失败：' + (err.message || '请稍后重试');
    } finally {
      kbRecallBusy = false;
      kbBtn.disabled = false;
    }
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