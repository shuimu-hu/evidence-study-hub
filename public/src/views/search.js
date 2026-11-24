// 模块 1：一手检索。默认「直连一手检索」免 Key；配置模型后可切换「AI 对话 + 自动调工具」。
import { byId, el, safeLink } from '../dom.js';
import { streamPost } from '../api.js';
import * as store from '../store.js';

const EXAMPLES = [
  {
    title: '论文 BLEU 值核查',
    desc: '打开《Attention Is All You Need》原文，核对 WMT14 英德翻译的 BLEU 数值',
    question: 'Transformer 论文《Attention Is All You Need》在 WMT 2014 英德翻译任务上的 BLEU 值是多少？相比此前最好的模型表现如何？',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M9 13h6M9 17h4"/></svg>',
  },
  {
    title: '2024 中国 GDP 原表核查',
    desc: '在国家统计局官方公报与原表中核实总量、增速与统计口径',
    question: '媒体报道 2024 年中国国内生产总值为 134.9 万亿元、同比增长 5.0%，能否在国家统计局的官方原表中核实？请给出表号、日期、单位和统计口径。',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-8M21 20H3"/></svg>',
  },
  {
    title: '爱因斯坦复利引语考证',
    desc: '「复利是世界第八大奇迹」真的出自爱因斯坦吗？追溯原始出处',
    question: '爱因斯坦说过“复利是世界第八大奇迹”，这句话有原始出处吗？',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 11H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v7a3 3 0 0 1-3 3"/><path d="M19 11h-4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v7a3 3 0 0 1-3 3"/></svg>',
  },
];

const TYPE_LABEL = { paper: '论文', statistics: '统计', regulation: '法规', news: '新闻出处', tech: '技术文档', general: '综合' };
const WL_ICON = { ok: '✓', fail: '✗', warn: '!', skip: '–', run: '▸', info: '·' };
const VERDICT_CLASS = { '已证实': 'v-verified', '部分证实': 'v-partial', '未证实': 'v-unverified', '来源冲突': 'v-conflict' };
const ACCESS_LABEL = { full_text: '全文已读', abstract_only: '仅核对摘要', toc_only: '仅目录层', failed: '访问失败' };
const THINK_LEVELS = ['off', 'low', 'medium', 'high'];
const THINK_LABEL = { auto: '自动', off: '关闭', low: '低', medium: '中', high: '高' };

function shortUrl(u) {
  try { const x = new URL(u); return (x.host + x.pathname).replace(/\/$/, '').slice(0, 70); } catch { return String(u || '').slice(0, 70); }
}
function srcLabel(s) {
  return String(s || '').replace('open-websearch(', 'ows·').replace('built-in(', '').replace(/\)$/, '').replace('stats-index', '统计局列表页');
}
function stepText(e) {
  if (e.type === 'phase') {
    if (e.phase === 'route') {
      const r = e.route || {};
      return { status: 'info', text: `识别为「${TYPE_LABEL[r.type] || r.type}」问题｜语言 ${r.language}${r.bilingual ? '｜中英双搜' : ''}${r.agencies?.length ? '｜优先机构：' + r.agencies.join('、') : ''}` };
    }
    if (e.phase === 'selected') return { status: 'info', text: `选定 ${e.sources?.length || 0} 个候选来源，开始实际抓取原文` };
    if (e.phase === 'verdict') return { status: e.verdict === '已证实' ? 'ok' : 'warn', text: `${e.round ? '补搜后判定' : '初步判定'}：${e.verdict}（证据 ${e.evidence} 条）` };
    if (e.phase === 'round2') return { status: 'run', text: '未核实到原始全文，从已读页面提取线索进行第二轮补搜…' };
    return { status: 'info', text: e.phase };
  }
  if (e.type === 'llm') {
    if (e.phase === 'thinking') return { status: 'run', text: `模型思考中（第 ${e.iteration} 轮${e.effort && e.effort !== 'auto' ? '·思考' + (THINK_LABEL[e.effort] || e.effort) : ''}）…` };
    if (e.phase === 'thinking_fallback') return { status: 'warn', text: '接口不接受思考等级参数，已按接口默认重试' };
    if (e.phase === 'tool_call') return { status: 'ok', text: `模型调用工具 ${e.name}：${e.args?.question || JSON.stringify(e.args || {})}` };
    if (e.phase === 'tool_done') return { status: 'ok', text: `工具返回：${e.verdict}（证据 ${e.evidence} 条），交回模型作答` };
    return { status: 'info', text: e.phase };
  }
  const src = srcLabel(e.source);
  if (e.step === 'search' || e.step === 'search-round2') {
    if (e.error) return { status: 'fail', text: `搜索 ${src} 失败：${e.error}` };
    if (e.skipped) return { status: 'skip', text: `跳过 ${src}（${e.skipped}）` };
    if (e.source === 'merge') return { status: 'ok', text: `多引擎并发合并（${e.engines?.length || 0} 源成功·去重+跨源加权）→ ${e.hits ?? 0} 条候选` };
    if (e.source === 'cache') return { status: 'ok', text: `命中 5 分钟结果缓存 → ${e.hits ?? 0} 条候选` };
    return { status: e.hits ? 'ok' : 'warn', text: `搜索「${e.query}」· ${src} → ${e.hits ?? 0} 条结果` };
  }
  if (e.step === 'fetch' || e.step === 'fetch-round2') {
    const label = ACCESS_LABEL[e.access] || e.access || '未知';
    const status = e.access === 'full_text' ? 'ok' : e.access === 'failed' ? 'fail' : 'warn';
    return { status, text: `读取 ${shortUrl(e.url)} → ${label}${e.error ? '（' + e.error + '）' : ''}` };
  }
  if (e.step === 'academic') {
    if (e.error) return { status: 'fail', text: `学术检索 ${src} 失败：${e.error}` };
    return { status: 'ok', text: `学术检索 ${src}：「${e.query}」→ ${e.hits ?? 0} 条` };
  }
  if (e.step === 'rank') return { status: 'info', text: `相关性过滤：丢弃无关结果 ${e.discarded_junk ?? 0} 条，保留 ${e.kept ?? 0} 条` };
  if (e.step === 'oa-fallback') {
    if (e.error) return { status: 'fail', text: `OA 预印本兜底失败：${e.error}` };
    return { status: 'info', text: `OA 预印本兜底（${src}）：${shortUrl(e.url)}` };
  }
  if (e.step === 'crossref') return { status: 'info', text: `DOI 核验 ${e.doi} → ${e.found ? '已注册' : '未注册'}${e.updates ? '，有 ' + e.updates + ' 条更新记录' : ''}` };
  if (e.step === 'direct') return { status: 'info', text: `定向线索：${e.source}（${e.query}）` };
  if (e.step === 'round2') return { status: 'skip', text: `第二轮补搜跳过：${e.skipped || '无新线索'}` };
  return { status: 'info', text: JSON.stringify(e) };
}

export function initSearch(hub) {
  const view = byId('view-search');
  const chatArea = byId('chatArea'), welcome = byId('welcome'), messagesEl = byId('messages');
  const input = byId('input'), composer = byId('composer');
  const composerWrap = view.querySelector('.composer-wrap');
  const recentList = byId('recentList');

  const chats = store.getChats();
  let currentId = null;
  let mode = 'direct';
  let busy = false;
  let composerTransition = null;
  const current = () => chats.find(c => c.id === currentId);
  const save = () => store.saveChats();

  function updateHeader() {
    if (hub.currentView() !== 'search') return;
    const chat = current();
    byId('viewTitle').textContent = chat ? chat.title : '一手检索';
  }

  // ---- 最近对话 ----
  function renderRecent() {
    recentList.replaceChildren();
    byId('recentCount').textContent = String(chats.length);
    if (!chats.length) {
      recentList.appendChild(el('div', '暂无最近对话', 'recent-empty'));
      return;
    }
    chats.forEach((chat, index) => {
      const item = el('div', undefined, 'recent-item' + (chat.id === currentId ? ' active' : ''));
      item.dataset.id = String(chat.id);
      item.style.animationDelay = Math.min(index * 35, 210) + 'ms';
      item.tabIndex = 0;
      item.setAttribute('role', 'button');
      item.appendChild(el('span', chat.title, 'title'));
      const del = el('button', undefined, 'del');
      del.title = '删除';
      del.setAttribute('aria-label', '删除对话 ' + chat.title);
      del.insertAdjacentHTML('afterbegin', hub.ICONS.trash);
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        removeChat(chat.id);
      });
      item.append(del);
      item.addEventListener('click', () => openChat(chat.id));
      item.addEventListener('keydown', (e) => { if (e.key === 'Enter') openChat(chat.id); });
      recentList.appendChild(item);
    });
  }

  function removeChat(id) {
    const i = chats.findIndex(c => c.id === id);
    if (i >= 0) chats.splice(i, 1);
    if (currentId === id) newChat();
    save();
    renderRecent();
  }

  // ---- 消息渲染 ----
  function addBubble(role, text) {
    const msg = el('div', undefined, 'msg ' + role);
    const bubble = el('div', text, 'bubble');
    msg.appendChild(bubble);
    messagesEl.appendChild(msg);
    chatArea.scrollTop = chatArea.scrollHeight;
    return bubble;
  }

  function renderMessages(chat) {
    messagesEl.replaceChildren();
    chat.messages.forEach(m => {
      if (m.kind === 'evidence' && m.report) {
        const msg = el('div', undefined, 'msg assistant');
        const bubble = el('div', undefined, 'bubble evidence-wrap');
        if (m.steps?.length) bubble.appendChild(renderWorkLogStatic(m.steps));
        renderEvidence(bubble, m.report);
        msg.appendChild(bubble);
        messagesEl.appendChild(msg);
      } else if (m.kind === 'llm') {
        const bubble = addBubble(m.role, '');
        bubble.classList.add('evidence-wrap');
        if (m.steps?.length) bubble.appendChild(renderWorkLogStatic(m.steps));
        const ans = el('div', m.text || '');
        ans.style.whiteSpace = 'pre-wrap';
        bubble.appendChild(ans);
        (m.toolResults || []).forEach(tr => renderEvidence(bubble, tr));
      } else {
        addBubble(m.role, m.text);
      }
    });
    chatArea.scrollTop = chatArea.scrollHeight;
  }

  function showChatMode() {
    view.classList.remove('welcome-mode');
    welcome.hidden = true;
    messagesEl.hidden = false;
  }
  function showWelcomeMode() {
    view.classList.add('welcome-mode');
    welcome.hidden = false;
    messagesEl.hidden = true;
    messagesEl.replaceChildren();
  }

  function newChat() {
    stopRecording();
    baseText = '';
    currentId = null;
    showWelcomeMode();
    input.value = '';
    autoGrow();
    renderRecent();
    updateHeader();
    hub.closeSidebarOnMobile();
    input.focus();
  }

  function openChat(id) {
    hub.showView('search');
    currentId = id;
    const chat = current();
    if (!chat) return;
    showChatMode();
    renderMessages(chat);
    renderRecent();
    updateHeader();
    hub.closeSidebarOnMobile();
    chatArea.scrollTop = chatArea.scrollHeight;
  }

  byId('newChatBtn').addEventListener('click', () => { hub.showView('search'); newChat(); });

  // ---- 模式切换 ----
  function syncMode() {
    byId('modeDirect').setAttribute('aria-pressed', String(mode === 'direct'));
    byId('modeAi').setAttribute('aria-pressed', String(mode === 'ai'));
    byId('composerHint').textContent = mode === 'ai'
      ? 'AI 对话模式：模型自动决定是否调用一手检索工具 · Enter 发送'
      : '直连模式无需 API Key · Enter 发送，Shift+Enter 换行';
  }
  byId('modeDirect').addEventListener('click', () => { mode = 'direct'; syncMode(); });
  byId('modeAi').addEventListener('click', () => {
    if (!store.llmReady()) {
      byId('composerHint').textContent = 'AI 对话模式需要先配置模型，已为你打开设置；直连模式无需任何配置。';
      hub.openLlmModal();
      return;
    }
    mode = 'ai';
    syncMode();
  });
  store.subscribe('profiles', () => {
    if (mode === 'ai' && !store.llmReady()) mode = 'direct';
    syncMode();
    syncModelUI();
  });

  // ---- 欢迎页示例 ----
  const suggestions = byId('suggestions');
  EXAMPLES.forEach(ex => {
    const btn = el('button', undefined, 'suggestion');
    btn.type = 'button';
    const icon = el('span', undefined, 'suggestion-icon');
    icon.insertAdjacentHTML('afterbegin', ex.icon);
    const body = el('span');
    body.append(el('strong', ex.title), el('small', ex.desc));
    const arrow = el('span', undefined, 'suggestion-arrow');
    arrow.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M8 7h9v9"/></svg>');
    btn.append(icon, body, arrow);
    btn.addEventListener('click', () => { input.value = ex.question; send(); });
    suggestions.appendChild(btn);
  });

  // ---- 工作记录 ----
  function wlRow(status, text) {
    const row = el('div', undefined, 'wl-row wl-' + status);
    row.append(el('span', WL_ICON[status] || '·', 'wl-icon'), el('span', text, 'wl-text'));
    return row;
  }
  function makeWorkLog() {
    const log = el('details', undefined, 'work-log');
    log.open = true;
    const sum = el('summary');
    const count = el('span', '0 步', 'wl-count');
    const dots = el('span', undefined, 'dots');
    dots.append(el('i'), el('i'), el('i'));
    sum.append(el('span', '工作记录', 'wl-title'), count, dots);
    const list = el('div', undefined, 'wl-list');
    log.append(sum, list);
    let n = 0;
    return {
      el: log,
      add(status, text) {
        n++;
        list.appendChild(wlRow(status, text));
        count.textContent = n + ' 步';
        list.scrollTop = list.scrollHeight;
        chatArea.scrollTop = chatArea.scrollHeight;
      },
      finish() {
        dots.remove();
        count.textContent = n + ' 步 · 已完成';
        log.open = false;
      },
    };
  }
  function renderWorkLogStatic(steps) {
    const log = el('details', undefined, 'work-log');
    const sum = el('summary');
    sum.append(el('span', '工作记录', 'wl-title'), el('span', steps.length + ' 步 · 已完成', 'wl-count'));
    const list = el('div', undefined, 'wl-list');
    for (const e of steps) { const s = stepText(e); list.appendChild(wlRow(s.status, s.text)); }
    log.append(sum, list);
    return log;
  }

  // ---- 证据卡片 ----
  function renderEvidence(container, r) {
    const card = el('div', undefined, 'evidence-card');
    const head = el('div', undefined, 'ev-head');
    head.appendChild(el('span', r.verdict || '未知', 'verdict ' + (VERDICT_CLASS[r.verdict] || 'v-unverified')));
    if (r.route) {
      head.appendChild(el('span', `类型 ${TYPE_LABEL[r.route.type] || r.route.type}｜${r.route.language}${r.route.bilingual_search ? '｜中英双语' : ''}｜${Math.round((r.elapsed_ms || 0) / 100) / 10}s`, 'ev-route'));
    }
    card.appendChild(head);
    card.appendChild(el('div', r.conclusion || '', 'ev-conclusion'));
    if (r.verdict_notes && r.verdict_notes.length) {
      card.appendChild(el('div', r.verdict_notes.join(' '), 'ev-notes'));
    }
    (r.evidence || []).forEach((e, i) => {
      const item = el('div', undefined, 'ev-item');
      item.appendChild(el('div', `${i + 1}. ${e.title || e.url}`, 'ev-item-title'));
      const meta = el('div', undefined, 'ev-meta');
      const chips = [e.author_or_issuer, e.date, e.version, e.doi, e.source_kind === 'primary' ? '原始来源' : '二手来源', e.supports === 'indirect' ? '间接证据（未直接支持说法）' : null];
      for (const c of chips) {
        if (!c) continue;
        meta.appendChild(el('span', c, 'chip'));
      }
      meta.appendChild(el('span', ACCESS_LABEL[e.access] || e.access || '未知', 'chip ' + (e.access === 'full_text' ? 'access-full' : 'access-partial')));
      item.appendChild(meta);
      if (e.locator) item.appendChild(el('div', '位置：' + e.locator, 'ev-locator'));
      if (e.quote) item.appendChild(el('div', e.quote, 'ev-quote'));
      const link = safeLink(e.url, e.url, 'ev-link');
      if (link) item.appendChild(link);
      card.appendChild(item);
    });
    if (r.gaps && r.gaps.length) {
      const d = el('details', undefined, 'ev-section');
      d.appendChild(el('summary', `访问范围与缺口（${r.gaps.length}）`));
      const ul = el('ul');
      r.gaps.forEach(g => ul.appendChild(el('li', g)));
      d.appendChild(ul);
      card.appendChild(d);
    }
    if (r.search_log && r.search_log.length) {
      const d = el('details', undefined, 'ev-section');
      d.appendChild(el('summary', `检索日志（${r.search_log.length} 步）`));
      d.appendChild(el('div', r.search_log.map(l => JSON.stringify(l)).join('\n'), 'ev-log'));
      card.appendChild(d);
    }
    if (r.access) {
      card.appendChild(el('div', `实际读取 ${r.access.pages_read} 个页面：全文 ${r.access.full_text}｜摘要 ${r.access.abstract_only}｜目录 ${r.access.toc_only}｜失败 ${r.access.failed}。${r.access.note || ''}`, 'ev-access'));
    }
    container.appendChild(card);
  }

  // ---- 请求执行 ----
  function pushAssistant(chat, msg) {
    chat.messages.push(msg);
    save();
    chatArea.scrollTop = chatArea.scrollHeight;
  }

  function failText(err) {
    const s = String(err && err.message || err);
    if (/Failed to fetch|NetworkError|Load failed|ERR_CONNECTION/i.test(s)) {
      return '无法连接检索服务。请确认本地服务已启动（npm start），然后刷新页面重试。';
    }
    return '检索失败：' + s;
  }

  async function runDirect(chat, bubble, question) {
    busy = true;
    bubble.classList.add('evidence-wrap');
    const wl = makeWorkLog();
    bubble.appendChild(wl.el);
    chatArea.scrollTop = chatArea.scrollHeight;
    const steps = [];
    let report = null;
    try {
      await streamPost('/api/primary-sources/stream', { question, tavilyKey: store.getTavilyKey() || undefined }, (ev, data) => {
        if (ev === 'step') { steps.push(data); const s = stepText(data); wl.add(s.status, s.text); }
        else if (ev === 'report') report = data;
        else if (ev === 'error') throw new Error(data.error);
      });
      if (!report) throw new Error('服务未返回检索报告');
      wl.finish();
      renderEvidence(bubble, report);
      pushAssistant(chat, { role: 'assistant', kind: 'evidence', report, steps });
    } catch (e) {
      wl.finish();
      const hint = failText(e);
      bubble.appendChild(el('div', hint));
      pushAssistant(chat, { role: 'assistant', text: hint });
    } finally {
      busy = false;
      chatArea.scrollTop = chatArea.scrollHeight;
    }
  }

  async function runLLM(chat, bubble) {
    busy = true;
    bubble.classList.add('evidence-wrap');
    const wl = makeWorkLog();
    bubble.appendChild(wl.el);
    chatArea.scrollTop = chatArea.scrollHeight;
    const steps = [];
    let out = null;
    try {
      const messages = chat.messages.map(m => ({
        role: m.role,
        content: m.kind === 'evidence' ? (m.report?.text || m.text || '') : (m.text || ''),
      }));
      await streamPost('/api/chat/stream', { messages, llm: store.activeProfile(), enableTools: true, tavilyKey: store.getTavilyKey() || undefined }, (ev, data) => {
        if (ev === 'step') { steps.push(data); const s = stepText(data); wl.add(s.status, s.text); }
        else if (ev === 'answer') out = data;
        else if (ev === 'error') throw new Error(data.error);
      });
      if (!out) throw new Error('服务未返回回答');
      wl.finish();
      const ans = el('div', out.answer || '（模型未返回内容）');
      ans.style.whiteSpace = 'pre-wrap';
      bubble.appendChild(ans);
      (out.toolResults || []).forEach(tr => renderEvidence(bubble, tr));
      pushAssistant(chat, { role: 'assistant', kind: 'llm', text: out.answer || '', toolResults: out.toolResults || [], steps });
    } catch (e) {
      wl.finish();
      const hint = failText(e);
      bubble.appendChild(el('div', hint));
      pushAssistant(chat, { role: 'assistant', text: hint });
    } finally {
      busy = false;
      chatArea.scrollTop = chatArea.scrollHeight;
    }
  }

  // ---- 输入区 ----
  function animateComposerToChat(startRect) {
    if (!startRect || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const endRect = composerWrap.getBoundingClientRect();
    const distance = startRect.top - endRect.top;
    if (Math.abs(distance) < 2) return;
    if (composerTransition) composerTransition.cancel();
    const animation = composerWrap.animate([
      { transform: `translateY(${distance}px)` },
      { transform: 'translateY(0)' },
    ], { duration: 680, easing: 'cubic-bezier(.22, 1, .36, 1)' });
    composerTransition = animation;
    animation.onfinish = () => {
      animation.cancel();
      if (composerTransition === animation) composerTransition = null;
    };
  }

  function send() {
    const text = input.value.trim();
    if (!text || busy) return;
    const composerStart = view.classList.contains('welcome-mode') ? composerWrap.getBoundingClientRect() : null;
    stopRecording();
    baseText = '';
    let chat = current();
    if (!chat) {
      chat = { id: Date.now(), title: text.slice(0, 20), messages: [] };
      chats.unshift(chat);
      currentId = chat.id;
      showChatMode();
    }
    chat.messages.push({ role: 'user', text });
    addBubble('user', text);
    input.value = '';
    autoGrow();
    animateComposerToChat(composerStart);
    save();
    renderRecent();
    updateHeader();
    const bubble = addBubble('assistant', '');
    if (mode === 'ai' && store.llmReady()) runLLM(chat, bubble);
    else runDirect(chat, bubble, text);
  }

  function autoGrow() {
    input.style.height = '44px';
    input.style.height = Math.min(Math.max(input.scrollHeight, 44), 150) + 'px';
    composer.classList.toggle('has-text', input.value.trim().length > 0);
  }
  input.addEventListener('input', autoGrow);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  byId('sendBtn').addEventListener('click', send);

  // ---- 模型选择弹层 ----
  function syncModelUI() {
    const p = store.activeProfile();
    byId('modelBtnLabel').textContent = p
      ? (p.name || p.model) + (p.thinking && p.thinking !== 'auto' ? ' · ' + (THINK_LABEL[p.thinking] || p.thinking) : '')
      : '选择模型';
    const list = byId('mpList');
    list.replaceChildren();
    const profiles = store.getProfiles();
    if (!profiles.length) {
      list.appendChild(el('div', '尚未配置模型，点上方「管理模型配置」添加。', 'mp-empty'));
    }
    for (const pr of profiles) {
      const b = el('button', undefined, 'mp-item' + (pr.id === store.getActiveId() ? ' active' : ''));
      b.append(el('span', pr.name || pr.model, 'mp-name'), el('span', '✓', 'mp-check'));
      b.addEventListener('click', () => {
        store.setActiveId(pr.id);
        closeModelPop();
      });
      list.appendChild(b);
    }
    const think = p?.thinking || 'auto';
    byId('mpThinkVal').textContent = THINK_LABEL[think] || think;
    byId('mpThinkVal').classList.toggle('hot', think === 'high');
    byId('mpAuto').setAttribute('aria-pressed', String(think === 'auto'));
    const slider = byId('mpThink');
    slider.disabled = !p || think === 'auto';
    const lvl = think === 'auto' ? 0 : Math.max(0, THINK_LEVELS.indexOf(think));
    slider.value = String(lvl);
    const wrap = byId('mpSlider');
    wrap.dataset.level = String(lvl);
    wrap.style.setProperty('--pct', (lvl / 3 * 100) + '%');
  }
  function closeModelPop() { byId('modelPop').hidden = true; }
  byId('modelBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = byId('modelPop');
    pop.hidden = !pop.hidden;
    if (!pop.hidden) syncModelUI();
  });
  document.addEventListener('click', (e) => {
    if (!byId('modelPop').hidden && !e.target.closest('#modelPop') && !e.target.closest('#modelBtn') && !hub.downInside('#modelPop') && !hub.downInside('#modelBtn')) closeModelPop();
  });
  byId('mpManage').addEventListener('click', () => { closeModelPop(); hub.openLlmModal(); });
  byId('mpThink').addEventListener('input', (e) => {
    store.updateActiveThinking(THINK_LEVELS[Number(e.target.value)] || 'medium');
  });
  byId('mpAuto').addEventListener('click', () => {
    const p = store.activeProfile();
    if (!p) return;
    store.updateActiveThinking(p.thinking === 'auto' ? 'medium' : 'auto');
  });

  // ---- 语音输入 ----
  const micBtn = byId('micBtn');
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null, recording = false, baseText = '';

  function stopRecording() {
    recording = false;
    micBtn.classList.remove('recording');
    micBtn.title = '语音输入';
    if (recognition) { try { recognition.stop(); } catch { /* already stopped */ } }
  }

  if (!SpeechRecognition) {
    micBtn.addEventListener('click', () => alert('当前浏览器不支持语音识别，请使用 Chrome 或 Edge 浏览器。'));
  } else {
    recognition = new SpeechRecognition();
    recognition.lang = 'zh-CN';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (e) => {
      let interim = '', final = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) final += t; else interim += t;
      }
      if (final) baseText += final;
      input.value = baseText + interim;
      autoGrow();
      input.focus();
    };
    recognition.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') alert('无法访问麦克风，请在浏览器地址栏允许麦克风权限后重试。');
      else if (e.error === 'network') alert('语音识别服务网络错误，请检查网络后重试。');
      if (e.error !== 'no-speech' && e.error !== 'aborted') stopRecording();
    };
    recognition.onend = () => {
      if (recording) {
        try { recognition.start(); } catch { stopRecording(); }
      } else {
        micBtn.classList.remove('recording');
        input.value = input.value.trim();
        autoGrow();
      }
    };
    micBtn.addEventListener('click', () => {
      if (recording) { stopRecording(); return; }
      baseText = input.value ? input.value.replace(/\s*$/, ' ') : '';
      recording = true;
      micBtn.classList.add('recording');
      micBtn.title = '停止录音';
      try { recognition.start(); } catch { stopRecording(); alert('语音识别启动失败，请重试。'); }
    });
  }

  // ---- 右键菜单（最近对话） ----
  function onContextMenu(e) {
    const recentEl = e.target.closest('.recent-item');
    if (recentEl) {
      const chat = chats.find(c => c.id === +recentEl.dataset.id);
      if (chat) {
        hub.openCtx(e.clientX, e.clientY, chat.title, [
          { icon: hub.ICONS.chat, label: '打开对话', run: () => openChat(chat.id) },
          '-',
          { icon: hub.ICONS.trash, label: '删除对话', danger: true, run: () => removeChat(chat.id) },
        ]);
        return true;
      }
    }
    return false;
  }

  syncMode();
  syncModelUI();
  renderRecent();
  autoGrow();

  return {
    onShow() { updateHeader(); },
    onLeave() { stopRecording(); closeModelPop(); },
    onContextMenu,
    newChat,
  };
}