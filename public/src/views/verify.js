// 模块 2：依据核查（移植自组会陪练，接入统一模型配置与复习卡数据层）
import { byId, el } from '../dom.js';
import { getJson } from '../api.js';
import * as store from '../store.js';
import { analyzeDemo, demoExamples, demoParagraphs } from './verify-demo.js';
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
  };
  let mode = 'demo';
  let config;
  let pending;
  let failure;
  let pdfLoad;
  let cardMessage = '';

  const current = () => (mode === 'demo' ? demo : live);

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
    mode = next;
    cardMessage = '';
    syncInputs();
    render();
    if (mode === 'live') void refreshConfig();
  }

  function syncInputs() {
    byId('claim').value = current().claim;
    byId('material').value = live.material;
  }

  function canRunModelCase() {
    return mode === 'live' && !pending && !pdfLoad
      && !live.claim && !live.material && !live.paragraphs.length;
  }

  function renderMode() {
    const isDemo = mode === 'demo';
    const usesCase = live.paragraphs === demoParagraphs;
    byId('mode-demo').setAttribute('aria-pressed', String(isDemo));
    byId('mode-live').setAttribute('aria-pressed', String(!isDemo));
    byId('demo-picker').hidden = !isDemo;
    byId('model-case').hidden = !canRunModelCase();
    byId('paste-box').hidden = isDemo;
    byId('mode-description').textContent = isDemo
      ? '从虚构研究开始，练习用原文复核汇报句。'
      : usesCase ? '当前材料来自虚构研究，可以继续提交方法页复核。'
        : '导入 PDF 或粘贴论文原文，选取本轮依据，核查汇报句。';
    let modelLabel;
    const profile = store.activeProfile();
    if (store.llmReady()) modelLabel = `模型分析 · ${profile.name || profile.model}`;
    else if (config?.configured === true) modelLabel = config.model ? `模型分析 · ${config.model}（服务端兜底）` : '模型分析（服务端兜底）';
    else if (config?.configured === false) modelLabel = '模型分析 · 尚未配置，请在右上角设置';
    else modelLabel = '模型连接状态未知';
    const resolvedModel = live.round?.response.model;
    if (resolvedModel) modelLabel = `模型分析 · ${resolvedModel}`;
    if (usesCase) modelLabel = `虚构案例 · ${modelLabel}`;
    byId('feedback-mode').textContent = isDemo ? '示例演练 · 预设反馈' : modelLabel;
  }

  function renderSources() {
    const state = current();
    const hasRound = Boolean(state.round);
    byId('source-help').textContent = hasRound
      ? state.round.ids.size === state.paragraphs.length ? '原文已全部纳入本轮判断。' : '勾选新的原文段落，再提交复核。'
      : mode === 'demo' ? '初判固定采用第 2 页结果。'
        : '勾选初判要用的段落。其余段落可留到复核时再提交。';
    byId('paste-status').textContent = live.materialDirty
      ? '原文已编辑，请重新载入段落。'
      : live.pasteMessage || (live.paragraphs.length && !live.pdfName ? `已载入 ${live.paragraphs.length} 段。` : '');
    byId('pdf-status').textContent = live.pdfMessage || '';
    const recallBtn = byId('smart-recall');
    recallBtn.hidden = state.paragraphs.length < 2;
    recallBtn.disabled = Boolean(pending || pdfLoad || !state.claim.trim() || state.materialDirty);
    byId('recall-status').textContent = state.recall?.message || '';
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
      input.disabled = Boolean(added || pending || pdfLoad || state.materialDirty || (!hasRound && mode === 'demo'));
      input.onchange = () => {
        if (input.checked) state.selected.add(paragraph.id);
        else state.selected.delete(paragraph.id);
        failure = undefined;
        renderButtons();
        renderFeedback();
      };
      label.append(input, document.createTextNode(paragraph.label));
      if (added) label.append(el('small', '已纳入'));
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
    const initial = byId('initial');
    initial.textContent = failure?.kind === 'initial' ? '重试初判' : state.round ? '重新初判' : '开始初判';
    initial.disabled = Boolean(pending || pdfLoad || !state.claim.trim() || !state.paragraphs.length
      || state.materialDirty || (!state.round && !state.selected.size));
    const submit = byId('submit');
    submit.hidden = !state.round || state.round.ids.size === state.paragraphs.length;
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
    byId('round-actions').hidden = !round;
    byId('export-report').hidden = !round;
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
          body: JSON.stringify({ claim, paragraphs, previous, addedIds, llm: store.analyzeLlmConfig() }),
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
    mode = 'live';
    live.claim = claim || '';
    live.material = '';
    live.materialDirty = false;
    live.paragraphs = Array.isArray(paragraphs) ? paragraphs : [];
    live.selected = new Set(live.paragraphs.map(({ id }) => id));
    live.round = null;
    live.recall = null;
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
      const { paragraphs, emptyPages } = await readPdf(file, {
        signal: controller.signal,
        onPage(number, total) {
          byId('pdf-status').textContent = `正在读取 PDF 第 ${number} / ${total} 页…`;
        },
      });
      if (pdfLoad !== controller) return;
      if (!paragraphs.length) {
        live.pdfMessage = '未提取到文字。扫描件可先识别文字，再粘贴原文。';
        return;
      }
      resetRound();
      live.paragraphs = paragraphs;
      live.selected = defaultPdfSelection(paragraphs);
      live.materialDirty = false;
      live.pasteMessage = '';
      live.pdfName = file.name;
      const skipped = emptyPages ? ` ${emptyPages} 页未提取到文字。需要这些页时，可改用粘贴原文。` : '';
      const capped = live.selected.size !== paragraphs.length ? ` 默认选中前 ${live.selected.size} 段，可调整范围。` : '';
      live.pdfMessage = `已从 ${file.name} 载入 ${paragraphs.length} 段。${skipped}${capped}`;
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
    resetRound();
    const texts = live.material.replace(/\r\n?/g, '\n').split(/\n[^\S\n]*\n(?:[^\S\n]*\n)*/).map((text) => text.trim()).filter(Boolean);
    live.paragraphs = texts.map((text, index) => ({
      id: `p${index + 1}`, label: `第 ${index + 1} 段`, text,
    }));
    live.selected = new Set(live.paragraphs.map(({ id }) => id));
    live.materialDirty = false;
    live.pdfName = '';
    live.pdfMessage = '';
    live.pasteMessage = texts.length ? '' : '请先粘贴原文。';
    render();
  };
  byId('pdf-file').onchange = (event) => {
    const [file] = event.target.files;
    event.target.value = '';
    if (file) void importPdf(file);
  };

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
  syncCardCount();
  syncInputs();
  render();
  void analyze('initial');

  return {
    onLeave() { stopPdfImport(); },
  };
}