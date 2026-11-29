// 模块 1：一手检索。默认「直连一手检索」；配置模型后可切换「AI 对话 + 自动调工具」。
import { byId, el, safeLink } from '../dom.js';
import { apiPath, streamPost } from '../api.js';
import * as store from '../store.js';
import { sendToVerify } from './verify.js';
import { askTutor } from './modules.js';
import { mountChatRail } from '../chat-rail.js';

export const EXAMPLES = [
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
const SCOPE_LABEL = { all: '综合', paper: '学术论文', statistics: '官方统计', pubmed: '生物医学', tech: '技术文档' };
const WL_ICON = { ok: '✓', fail: '✗', warn: '!', skip: '–', run: '▸', info: '·' };
const VERDICT_CLASS = { '已证实': 'v-verified', '部分证实': 'v-partial', '未证实': 'v-unverified', '来源冲突': 'v-conflict' };
const ACCESS_LABEL = { full_text: '全文已读', abstract_only: '仅核对摘要', toc_only: '仅目录层', failed: '访问失败' };
const THINK_LEVELS = ['off', 'low', 'medium', 'high'];
const THINK_LABEL = { auto: '自动', off: '关闭', low: '低', medium: '中', high: '高' };

function shortUrl(u) {
  try { const x = new URL(u); return (x.host + x.pathname).replace(/\/$/, '').slice(0, 70); } catch { return String(u || '').slice(0, 70); }
}
function canonicalEvidenceUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.hostname = parsed.hostname.toLowerCase();
    parsed.hash = '';
    parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    parsed.searchParams.sort();
    return parsed.href;
  } catch { return String(url || '').trim(); }
}
function srcLabel(s) {
  return String(s || '').replace('open-websearch(', 'ows·').replace('built-in(', '').replace(/\)$/, '').replace('stats-index', '统计局列表页');
}
function stepText(e) {
  if (e.type === 'phase') {
    if (e.phase === 'route') {
      const r = e.route || {};
      return { status: 'info', text: `识别为「${TYPE_LABEL[r.type] || r.type}」问题｜语言 ${r.language}${r.bilingual ? '｜中英双搜' : ''}${r.scope && r.scope !== 'all' ? '｜通道筛选：' + (SCOPE_LABEL[r.scope] || r.scope) : ''}${r.date_from ? '｜年份下限：' + r.date_from : ''}${r.agencies?.length ? '｜优先机构：' + r.agencies.join('、') : ''}${r.pubmed ? '｜PubMed 通道' : ''}${r.doc_sites?.length ? '｜官方文档：' + r.doc_sites.join('、') : ''}` };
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
    if (e.phase === 'tool_skipped') return { status: 'skip', text: '相同查询已检索，跳过重复调用，等待模型更换角度' };
    if (e.phase === 'tool_error') return { status: 'fail', text: `工具调用失败：${e.error || e.code || '未知错误'}` };
    if (e.phase === 'search_complete') return { status: 'ok', text: e.reason === 'runtime_limit' ? '检索达到本次运行上限，开始综合已有证据' : '继续检索没有新增信息，开始综合已有证据' };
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
  if (e.step === 'rank') return { status: 'info', text: `相关性过滤：主题「${e.theme || '自动识别'}」｜丢弃无关结果 ${e.discarded_junk ?? 0} 条，保留 ${e.kept ?? 0} 条（标题/摘要仅作线索）` };
  if (e.step === 'admission') return { status: 'info', text: `最终候选准入：${e.admitted ?? 0} / ${e.ranked ?? 0} 条，筛除 ${e.discarded ?? 0} 条` };
  if (e.step === 'oa-fallback') {
    if (e.error) return { status: 'fail', text: `OA 预印本兜底失败：${e.error}` };
    return { status: 'info', text: `OA 预印本兜底（${src}）：${shortUrl(e.url)}` };
  }
  if (e.step === 'crossref') return { status: 'info', text: `DOI 核验 ${e.doi} → ${e.found ? '已注册' : '未注册'}${e.updates ? '，有 ' + e.updates + ' 条更新记录' : ''}` };
  if (e.step === 'direct') return { status: 'info', text: `定向线索：${e.source}（${e.query}）` };
  if (e.step === 'round2') return { status: 'skip', text: `第二轮补搜跳过：${e.skipped || '无新线索'}` };
  return { status: 'info', text: JSON.stringify(e) };
}

// ---- 5 阶段进度指示 ----
const STAGES = ['路由分析', '多源检索', '读取原文', '证据核对', '输出判定'];
function stageFor(e) {
  if (e.type === 'phase') {
    if (e.phase === 'route') return 0;
    if (e.phase === 'selected' || e.phase === 'round2') return 1;
    if (e.phase === 'verdict') return 4;
    return null;
  }
  if (e.type === 'llm') {
    if (e.phase === 'tool_call' || e.phase === 'tool_skipped' || e.phase === 'tool_error') return 1;
    if (e.phase === 'tool_done' || e.phase === 'search_complete') return e.phase === 'search_complete' ? 4 : 3;
    return null;
  }
  if (e.step === 'fetch' || e.step === 'fetch-round2' || e.step === 'oa-fallback') return 2;
  if (e.step === 'crossref') return 3;
  if (['search', 'search-round2', 'academic', 'rank', 'admission', 'direct', 'round2'].includes(e.step)) return 1;
  return null;
}
function buildStageBar() {
  const bar = el('div', undefined, 'wl-stages');
  bar.setAttribute('aria-label', '检索进度');
  const nodes = STAGES.map((name, i) => {
    const s = el('div', undefined, 'wl-stage');
    s.append(el('i', undefined, 'wl-stage-dot'), el('span', name, 'wl-stage-name'));
    if (i < STAGES.length - 1) s.appendChild(el('u', undefined, 'wl-stage-line'));
    bar.appendChild(s);
    return s;
  });
  return {
    el: bar,
    set(active, allDone) {
      nodes.forEach((s, i) => {
        s.classList.toggle('done', allDone || i < active);
        s.classList.toggle('active', !allDone && i === active);
      });
    },
  };
}

// ---- 学术引用拼装（GB/T 7714 / BibTeX / Markdown 脚注） ----
function citeDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function hostOf(u) {
  try { return new URL(u).host; } catch { return ''; }
}
function yearOf(date) {
  const m = String(date || '').match(/(19|20)\d{2}/);
  return m ? m[0] : '';
}
function buildCitations(e) {
  const title = e.title || hostOf(e.url) || '未知来源';
  const author = e.author_or_issuer || '';
  const year = yearOf(e.date);
  const url = e.url || '';
  const today = citeDate();
  const gbt = `${author ? author.replace(/\.+$/, '') + '. ' : ''}${title}[EB/OL]. ${e.date ? `(${e.date})` : ''}[${today}]. ${url}.${e.doi ? ` DOI: ${e.doi}.` : ''}`;
  const key = ((author.split(/[\s,，]+/)[0] || title.split(/\s+/)[0] || 'source').toLowerCase().replace(/[^a-z0-9]+/g, '') || 'source') + (year || 'nd');
  const bibFields = [
    `  title = {${title}}`,
    author && `  author = {${author}}`,
    year && `  year = {${year}}`,
    url && `  url = {${url}}`,
    e.doi && `  doi = {${e.doi}}`,
    `  note = {${[e.locator, `访问日期 ${today}`].filter(Boolean).join(' · ')}}`,
  ].filter(Boolean);
  const bibtex = `@misc{${key},\n${bibFields.join(',\n')}\n}`;
  const md = `[^${key}]: ${title}${author ? ' — ' + author : ''}${e.date ? '（' + e.date + '）' : ''}. ${url}${e.locator ? ' · ' + e.locator : ''}`;
  return { 'GB/T 7714': gbt, BibTeX: bibtex, 'MD 脚注': md };
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = el('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;left:-999px';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

// ---- 科研引擎工具函数（纯 DOM 构建，外链仅 http(s)） ----
function fmtCited(n) {
  if (!Number.isFinite(n)) return '–';
  if (n >= 1000) return (Math.round(n / 100) / 10) + 'k';
  return String(n);
}

function pulseNode(node) {
  if (!node) return;
  node.scrollIntoView({ behavior: 'smooth', block: 'center' });
  node.classList.remove('pulse-highlight');
  void node.offsetWidth;
  node.classList.add('pulse-highlight');
  setTimeout(() => node.classList.remove('pulse-highlight'), 1900);
}

function downloadText(content, mime, filename) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = el('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// CSV 公式注入防护：= + - @ \t \r 开头的单元格前置 '
function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

// AI 回答行内 [1][2] / [1, 3] 引用胶囊：文本一律 createTextNode，越界编号保持普通文本
function renderCitedText(container, text, evidenceList, onCiteClick) {
  container.replaceChildren();
  const src = String(text || '');
  const list = Array.isArray(evidenceList) ? evidenceList : [];
  const re = /\[(\d+(?:\s*[,，]\s*\d+)*)\]/g;
  let last = 0, m;
  while ((m = re.exec(src))) {
    if (m.index > last) container.appendChild(document.createTextNode(src.slice(last, m.index)));
    const nums = m[1].split(/[,，]/).map(s => s.trim()).filter(Boolean);
    nums.forEach((nStr, k) => {
      const n = Number(nStr);
      if (n >= 1 && n <= list.length) {
        const e = list[n - 1];
        const b = el('button', `[${n}]`, 'inline-cite');
        b.type = 'button';
        b.title = `${e.title || hostOf(e.url) || '来源'} · ${e.venue || e.author_or_issuer || hostOf(e.url) || ''} · ${String(e.quote || '').slice(0, 80)}`;
        b.setAttribute('aria-label', `查看证据 ${n}`);
        b.addEventListener('click', () => onCiteClick(n - 1));
        container.appendChild(b);
      } else {
        container.appendChild(document.createTextNode(`[${nStr}]`));
      }
      if (k < nums.length - 1) container.appendChild(document.createTextNode(' '));
    });
    last = m.index + m[0].length;
  }
  if (last < src.length) container.appendChild(document.createTextNode(src.slice(last)));
}

let toastTimer = null;
function searchToast(msg, kind = 'ok') {
  let t = document.querySelector('.search-toast');
  if (!t) {
    t = el('div', undefined, 'search-toast');
    t.setAttribute('role', 'status');
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.className = 'search-toast show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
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
  let activeStream = null;   // { ctrl, chat, bubble, wl, steps, stopReason }
  const current = () => chats.find(c => c.id === currentId);
  const save = () => store.saveChats();

  // 左侧消息轮次导航点：点击跳转到对应提问
  mountChatRail({
    host: view,
    scroller: chatArea,
    list: messagesEl,
    itemSelector: '.msg.user',
    isVisible: () => !messagesEl.hidden,
  });

  // ---- 检索通道 / 年份快筛（直连与 AI 对话共用） ----
  let filterScope = 'all';
  let filterYears = 0;
  function filterParams(question = '') {
    const p = {};
    let derivedToday = false;
    if (filterScope !== 'all') p.scope = filterScope;
    if (filterYears > 0) {
      const d = new Date();
      d.setFullYear(d.getFullYear() - filterYears);
      p.date_from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    if (/今日|今天|\btoday\b/i.test(question)) {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
      const value = type => parts.find(part => part.type === type)?.value;
      const today = `${value('year')}-${value('month')}-${value('day')}`;
      if (!p.date_from || p.date_from < today) p.date_from = today;
      p.date_to = today;
      derivedToday = true;
    }
    if (p.date_from || p.date_to) p.date_constraint_source = derivedToday && !filterYears ? 'derived' : 'explicit';
    return p;
  }
  function wireFilterBar(barId, attr, onPick) {
    const bar = byId(barId);
    bar.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        onPick(btn.dataset[attr]);
        bar.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
      });
    });
  }
  wireFilterBar('searchScopeBar', 'scope', v => { filterScope = v; });
  wireFilterBar('searchYearBar', 'years', v => { filterYears = Number(v) || 0; });

  // ---- 停止生成 / 中途插话打断 ----
  function syncStopBtn() {
    byId('stopChatBtn').hidden = !busy;
  }
  function stopActiveStream(reason) {
    if (!activeStream) return;
    activeStream.stopReason = reason;
    activeStream.ctrl.abort();
  }
  byId('stopChatBtn').addEventListener('click', () => stopActiveStream('stop'));

  function tokenBadgeText(u) {
    if (!u || !Number.isFinite(u.total)) return '';
    return `${u.estimated ? '≈ ' : ''}Tokens: ${u.prompt} 入 · ${u.completion} 出 · 共 ${u.total}`;
  }
  function updateTokenStat() {
    const stat = byId('chatTokenStat');
    const chat = current();
    const total = (chat?.messages || []).reduce((s, m) => s + (Number.isFinite(m.usage?.total) ? m.usage.total : 0), 0);
    stat.hidden = !total || mode === 'batch' || !currentId;
    stat.textContent = `本会话 ${total.toLocaleString('zh-CN')} tokens`;
  }

  function updateHeader() {
    if (hub.currentView() !== 'search') return;
    const chat = current();
    byId('viewTitle').textContent = mode === 'batch' ? '一手检索 · 批量核查' : chat ? chat.title : '一手检索';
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

  // 用户消息：气泡下方跟随复制 / 编辑操作（参考 DeepSeek 布局），编辑后截断后续对话并重发
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICON_PATHS = {
    copy: [
      ['rect', { x: '9', y: '9', width: '11', height: '11', rx: '2.5' }],
      ['path', { d: 'M5 15V6.5A2.5 2.5 0 0 1 7.5 4H15' }],
    ],
    check: [
      ['path', { d: 'm5 12.5 4.5 4.5L19 7.5' }],
    ],
    refresh: [
      ['path', { d: 'M20 11a8 8 0 1 0-2.3 6.3' }],
      ['path', { d: 'M20 5v6h-6' }],
    ],
    edit: [
      ['path', { d: 'M12 20h9' }],
      ['path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z' }],
    ],
  };
  const ICON_STROKE = { copy: '1.7', check: '2', refresh: '1.8', edit: '1.8' };

  function makeIcon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    const attrs = {
      viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      'stroke-width': ICON_STROKE[name], 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    };
    Object.entries(attrs).forEach(([key, value]) => svg.setAttribute(key, value));
    for (const [tag, pathAttrs] of ICON_PATHS[name] || []) {
      const node = document.createElementNS(SVG_NS, tag);
      Object.entries(pathAttrs).forEach(([key, value]) => node.setAttribute(key, value));
      svg.appendChild(node);
    }
    return svg;
  }

  function copyButton(text, label) {
    const btn = el('button', undefined, 'msg-act-btn');
    btn.type = 'button';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.replaceChildren(makeIcon('copy'));
    btn.addEventListener('click', async () => {
      if (!await copyText(text)) return;
      btn.classList.add('copied');
      btn.replaceChildren(makeIcon('check'));
      setTimeout(() => { btn.classList.remove('copied'); btn.replaceChildren(makeIcon('copy')); }, 1200);
    });
    return btn;
  }

  function renderUserMessage(text, index) {
    const msg = el('div', undefined, 'msg user');
    const bubble = el('div', text, 'bubble');
    const actions = el('div', undefined, 'msg-actions');
    const editBtn = el('button', undefined, 'msg-act-btn');
    editBtn.type = 'button';
    editBtn.title = '编辑这条提问并重新发送';
    editBtn.setAttribute('aria-label', '编辑这条提问并重新发送');
    editBtn.replaceChildren(makeIcon('edit'));
    actions.append(copyButton(text, '复制这条提问'), editBtn);
    msg.append(bubble, actions);
    editBtn.addEventListener('click', () => beginEdit(msg, bubble, index));
    return msg;
  }

  // AI 回答下方：复制 / 重新生成
  function addAssistantActions(bubble, chat, index) {
    const m = chat.messages[index];
    if (!m || m.role !== 'assistant') return;
    const text = (m.kind === 'evidence' ? (m.report?.text || m.text) : m.text) || '';
    if (!text && !m.report) return;
    const actions = el('div', undefined, 'msg-actions assistant-actions');
    const retryBtn = el('button', undefined, 'msg-act-btn');
    retryBtn.type = 'button';
    retryBtn.title = '重新生成这条回答（将替换其后轮次）';
    retryBtn.setAttribute('aria-label', '重新生成这条回答');
    retryBtn.replaceChildren(makeIcon('refresh'));
    retryBtn.addEventListener('click', () => regenerateAnswer(index));
    actions.append(copyButton(text, '复制这条回答'), retryBtn);
    bubble.appendChild(actions);
  }

  function regenerateAnswer(index) {
    const chat = current();
    const target = chat?.messages[index];
    if (!chat || target?.role !== 'assistant') return;
    let userIndex = -1;
    for (let i = index - 1; i >= 0; i--) {
      if (chat.messages[i].role === 'user' && chat.messages[i].text) { userIndex = i; break; }
    }
    if (userIndex < 0) return;
    const question = chat.messages[userIndex].text;
    if (busy && activeStream) activeStream.invalidated = true;
    if (busy) stopActiveStream('interrupt');
    const live = current();
    live.messages.length = userIndex + 1;
    save();
    renderMessages(live);
    renderRecent();
    updateHeader();
    const reply = addBubble('assistant', '');
    if (mode === 'ai' && store.llmReady()) runLLM(live, reply);
    else runDirect(live, reply, question);
  }

  function beginEdit(msg, bubble, index) {
    const chat = current();
    if (!chat || chat.messages[index]?.role !== 'user' || msg.classList.contains('editing')) return;
    msg.classList.add('editing');
    bubble.hidden = true;
    msg.querySelector('.msg-actions').hidden = true;
    const box = el('div', undefined, 'msg-edit');
    const ta = document.createElement('textarea');
    ta.className = 'msg-edit-input';
    ta.value = chat.messages[index].text || '';
    ta.setAttribute('aria-label', '编辑提问内容');
    const grow = () => { ta.style.height = '44px'; ta.style.height = Math.min(Math.max(ta.scrollHeight, 44), 180) + 'px'; };
    ta.addEventListener('input', grow);
    const bar = el('div', undefined, 'msg-edit-bar');
    const cancelBtn = el('button', '取消', 'm-btn');
    cancelBtn.type = 'button';
    const sendBtn = el('button', '重新发送', 'm-btn primary');
    sendBtn.type = 'button';
    bar.append(el('span', 'Enter 重新发送 · Shift+Enter 换行', 'msg-edit-hint'), cancelBtn, sendBtn);
    box.append(ta, bar);
    msg.appendChild(box);
    const close = () => {
      box.remove();
      bubble.hidden = false;
      msg.querySelector('.msg-actions').hidden = false;
      msg.classList.remove('editing');
    };
    const submit = () => {
      const next = ta.value.trim();
      if (!next) { ta.focus(); return; }
      if (mode === 'batch') return;
      if (busy && activeStream) activeStream.invalidated = true;
      if (busy) stopActiveStream('interrupt');
      const live = current();
      if (!live || live.messages[index]?.role !== 'user') return;
      live.messages[index].text = next;
      live.messages.length = index + 1;
      if (index === 0) live.title = next.slice(0, 20);
      save();
      renderMessages(live);
      renderRecent();
      updateHeader();
      const reply = addBubble('assistant', '');
      if (mode === 'ai' && store.llmReady()) runLLM(live, reply);
      else runDirect(live, reply, next);
    };
    cancelBtn.addEventListener('click', close);
    sendBtn.addEventListener('click', submit);
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    grow();
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function renderMessages(chat) {
    messagesEl.replaceChildren();
    let lastUserText = '';
    chat.messages.forEach((m, index) => {
      if (m.role === 'user' && m.text) lastUserText = m.text;
      if (m.kind === 'evidence' && m.report) {
        const msg = el('div', undefined, 'msg assistant');
        const bubble = el('div', undefined, 'bubble evidence-wrap');
        if (m.steps?.length) bubble.appendChild(renderWorkLogStatic(m.steps));
        renderEvidence(bubble, m.report, lastUserText);
        addAssistantActions(bubble, chat, index);
        msg.appendChild(bubble);
        messagesEl.appendChild(msg);
      } else if (m.kind === 'llm') {
        const bubble = addBubble(m.role, '');
        bubble.classList.add('evidence-wrap');
        if (m.steps?.length) bubble.appendChild(renderWorkLogStatic(m.steps));
        renderLlmAnswer(bubble, m.text || '', m.toolResults, lastUserText);
        const badgeText = tokenBadgeText(m.usage);
        if (badgeText) bubble.appendChild(el('div', badgeText, 'token-badge'));
        addAssistantActions(bubble, chat, index);
      } else if (m.kind === 'search_setup') {
        const bubble = addBubble(m.role, '');
        bubble.appendChild(renderSearchSetup());
        if (m.failed) addAssistantActions(bubble, chat, index);
      } else if (m.kind === 'stopped') {
        const bubble = addBubble(m.role, '');
        bubble.classList.add('evidence-wrap');
        if (m.steps?.length) bubble.appendChild(renderWorkLogStatic(m.steps));
        bubble.appendChild(el('div', m.text || '', 'stream-stopped-note'));
      } else if (m.role === 'user') {
        messagesEl.appendChild(renderUserMessage(m.text, index));
      } else {
        const bubble = addBubble(m.role, m.text);
        if (m.failed) {
          bubble.classList.add('evidence-wrap');
          addAssistantActions(bubble, chat, index);
        }
      }
    });
    updateTokenStat();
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
    stopActiveStream('interrupt');
    stopRecording();
    baseText = '';
    currentId = null;
    if (mode === 'batch') { mode = 'direct'; syncMode(); }
    showWelcomeMode();
    input.value = '';
    autoGrow();
    renderRecent();
    updateHeader();
    hub.closeSidebarOnMobile();
    input.focus();
  }

  function openChat(id) {
    // Re-rendering during a live stream detaches the bubble receiving chunks.
    const keepLiveMessages = id === currentId && activeStream?.chat?.id === id;
    if (id !== currentId) stopActiveStream('interrupt');
    hub.showView('search');
    currentId = id;
    const chat = current();
    if (!chat) return;
    if (mode === 'batch') { mode = 'direct'; syncMode(); }
    showChatMode();
    if (!keepLiveMessages) renderMessages(chat);
    renderRecent();
    updateHeader();
    hub.closeSidebarOnMobile();
    chatArea.scrollTop = chatArea.scrollHeight;
  }

  byId('newChatBtn').addEventListener('click', () => { hub.showView('search'); newChat(); });

  // ---- 模式切换 ----
  function syncMode() {
    byId('modeDirect').setAttribute('aria-pressed', String(mode === 'direct'));
    byId('modeBatch').setAttribute('aria-pressed', String(mode === 'batch'));
    byId('modeAi').setAttribute('aria-pressed', String(mode === 'ai'));
    const isBatch = mode === 'batch';
    view.classList.toggle('batch-mode', isBatch);
    byId('batchArea').hidden = !isBatch;
    if (isBatch) {
      view.classList.remove('welcome-mode');
      welcome.hidden = true;
      messagesEl.hidden = true;
    } else if (currentId && current()) {
      showChatMode();
    } else {
      showWelcomeMode();
    }
    byId('composerHint').textContent = mode === 'ai'
      ? 'AI 对话模式：模型自动决定是否调用一手检索工具 · Enter 发送'
      : isBatch
        ? '批量核查 · 拆句后逐条直连一手来源，并发 ≤ 2'
        : '不调用 AI · 规则化检索一手来源 · Enter 发送，Shift+Enter 换行';
    updateTokenStat();
    updateHeader();
  }
  byId('modeDirect').addEventListener('click', () => { mode = 'direct'; syncMode(); });
  byId('modeBatch').addEventListener('click', () => { mode = 'batch'; syncMode(); byId('batchInput').focus(); });
  byId('modeAi').addEventListener('click', () => {
    if (!store.llmReady()) {
      byId('composerHint').textContent = 'AI 对话模式需要先配置模型，已为你打开设置；直连检索不调用 AI，无需任何配置。';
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
  store.subscribe('chats-restored', () => {
    if (currentId && chats.some(c => c.id === currentId)) {
      if (mode !== 'batch') showChatMode();
      renderMessages(current());
      renderRecent();
      updateHeader();
    } else {
      currentId = null;
      if (mode !== 'batch') showWelcomeMode();
      renderRecent();
      updateHeader();
    }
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
    const stages = buildStageBar();
    const list = el('div', undefined, 'wl-list');
    log.append(sum, stages.el, list);
    let n = 0, maxStage = -1;
    return {
      el: log,
      add(status, text, data) {
        n++;
        list.appendChild(wlRow(status, text));
        count.textContent = n + ' 步';
        const s = data ? stageFor(data) : null;
        if (s != null && s > maxStage) { maxStage = s; stages.set(maxStage, maxStage >= STAGES.length - 1); }
        list.scrollTop = list.scrollHeight;
        chatArea.scrollTop = chatArea.scrollHeight;
      },
      finish() {
        dots.remove();
        stages.set(STAGES.length - 1, true);
        count.textContent = n + ' 步 · 已完成';
        log.open = false;
      },
    };
  }
  function renderWorkLogStatic(steps) {
    const log = el('details', undefined, 'work-log');
    const sum = el('summary');
    sum.append(el('span', '工作记录', 'wl-title'), el('span', steps.length + ' 步 · 已完成', 'wl-count'));
    const stages = buildStageBar();
    stages.set(STAGES.length - 1, true);
    const list = el('div', undefined, 'wl-list');
    for (const e of steps) { const s = stepText(e); list.appendChild(wlRow(s.status, s.text)); }
    log.append(sum, stages.el, list);
    return log;
  }

  // ---- 证据卡片（Perplexity 来源速览 + Consensus 共识仪表 + Elicit 对比矩阵） ----
  const SUPPORT_LABEL = { direct: '直接原始支持', partial: '部分支持', indirect: '间接线索' };

  function saveEvidenceMaterial(e, r, i) {
    const text = [
      e.quote || e.title || '（本条无引文）',
      e.locator ? `位置：${e.locator}` : '',
      `出处：${e.url || '（无链接）'}`,
      e.doi ? `DOI: ${e.doi}` : '',
      r?.verdict ? `一手检索判定：${r.verdict}` : '',
    ].filter(Boolean).join('\n');
    const res = store.addMaterial({
      title: (e.title || shortUrl(e.url) || '一手检索证据').slice(0, 80),
      fileType: 'paste',
      paragraphs: [{ id: `ev-${i + 1}`, page: e.locator || '', text }],
    });
    if (res.error) searchToast(res.error, 'warn');
    else searchToast('已存入本地材料库，可在「依据核查」左栏随时复用 ✓');
  }

  function sendAllToVerify(r, question) {
    const paragraphs = (r.evidence || [])
      .map((ev, i) => ({ ev, i }))
      .filter(({ ev }) => ev.quote)
      .map(({ ev, i }) => ({ id: `ev-${i + 1}`, label: `证据 ${i + 1} · ${ev.title || shortUrl(ev.url)}${ev.locator ? ' · ' + ev.locator : ''}`, text: ev.quote }));
    if (!paragraphs.length) {
      searchToast('该报告没有可携带的原文引文，无法送进核查', 'warn');
      return;
    }
    sendToVerify({
      claim: question || r.conclusion || '',
      paragraphs,
      note: `来自一手检索 · ${r.verdict || '未知'} · ${paragraphs.length} 段证据原文`,
    });
  }

  function exportEvidenceCsv(r, question) {
    const header = ['#', '标题', '作者/发布方', '日期', '期刊/会议', '被引量', '开放获取', 'OA PDF', '已撤稿', '支持强度', '核验访问', '位置', '原文引文', '链接', 'DOI'];
    const rows = (r.evidence || []).map((e, i) => [
      i + 1, e.title || '', e.author_or_issuer || '', e.date || '', e.venue || '',
      Number.isFinite(e.cited_by) ? e.cited_by : '', e.is_oa ? '是' : '否', e.pdf_url || '',
      e.retracted ? '是' : '否', SUPPORT_LABEL[e.supports] || e.supports || '', ACCESS_LABEL[e.access] || e.access || '',
      e.locator || '', e.quote || '', e.url || '', e.doi || '',
    ]);
    const meta = [['问题', question || r.question || ''], ['判定', r.verdict || ''], ['结论', r.conclusion || '']];
    const csv = '\uFEFF' + [...meta, [], header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
    downloadText(csv, 'text/csv;charset=utf-8', `一手检索证据-${citeDate()}.csv`);
    searchToast('已导出 CSV（UTF-8 BOM，Excel 中文不乱码）✓');
  }

  function exportEvidenceMarkdown(r, question) {
    const esc = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const ev = r.evidence || [];
    const lines = [
      '# 一手检索 · 证据对比综述表', '',
      `- **问题**：${question || r.question || ''}`,
      `- **判定**：${r.verdict || '未知'}`,
      `- **结论**：${r.conclusion || ''}`,
      `- **导出时间**：${new Date().toLocaleString('zh-CN')}`,
      '', '## 对比矩阵', '',
      '| # | 标题 | 年份 | 期刊/出处 | 被引量 | OA | 支持强度 | 核验访问 | 链接 |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ];
    ev.forEach((e, i) => {
      lines.push(`| ${i + 1} | ${esc(e.title)} | ${yearOf(e.date) || '–'} | ${esc(e.venue || e.author_or_issuer)} | ${fmtCited(e.cited_by)} | ${e.pdf_url ? `[PDF](${e.pdf_url})` : e.is_oa ? 'OA' : '–'} | ${SUPPORT_LABEL[e.supports] || '–'} | ${ACCESS_LABEL[e.access] || '–'} | ${e.url || '–'} |`);
    });
    lines.push('', '## 参考文献（GB/T 7714）', '');
    ev.forEach((e, i) => lines.push(`${i + 1}. ${buildCitations(e)['GB/T 7714']}`));
    downloadText(lines.join('\n'), 'text/markdown;charset=utf-8', `一手检索综述表-${citeDate()}.md`);
    searchToast('已导出 Markdown 综述表 + GB/T 7714 参考文献 ✓');
  }

  function buildConsensusMeter(r) {
    const ev = r.evidence || [];
    if (!ev.length) return null;
    const counts = { direct: 0, partial: 0, indirect: 0 };
    ev.forEach(e => { if (counts[e.supports] !== undefined) counts[e.supports]++; });
    const wrap = el('div', undefined, 'consensus-meter');
    const left = el('div', undefined, 'cm-left');
    const bar = el('div', undefined, 'cm-bar');
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `证据强度分布：直接 ${counts.direct}，部分 ${counts.partial}，间接 ${counts.indirect}`);
    const legend = el('div', undefined, 'cm-legend');
    [['direct', 'cm-direct'], ['partial', 'cm-partial'], ['indirect', 'cm-indirect']].forEach(([k, cls]) => {
      if (counts[k]) {
        const seg = el('div', undefined, 'cm-seg ' + cls);
        seg.style.flexGrow = String(counts[k]);
        seg.title = `${SUPPORT_LABEL[k]} ${counts[k]} 条`;
        bar.appendChild(seg);
      }
      const item = el('span', undefined, 'cm-legend-item');
      item.append(el('i', undefined, 'cm-dot ' + cls), el('span', `${SUPPORT_LABEL[k]} ${counts[k]}`));
      legend.appendChild(item);
    });
    if (r.verdict === '来源冲突') legend.appendChild(el('span', '⚠ 来源冲突', 'cm-conflict'));
    left.append(bar, legend);
    const metrics = el('div', undefined, 'cm-metrics');
    const primary = ev.filter(e => e.source_kind === 'primary').length;
    metrics.appendChild(el('span', `原始来源占比 ${Math.round(primary / ev.length * 100)}%`, 'cm-metric'));
    if (r.access) metrics.appendChild(el('span', `全文已读 ${r.access.full_text} / ${r.access.pages_read} 页`, 'cm-metric'));
    wrap.append(left, metrics);
    return wrap;
  }

  function renderEvidence(container, r, question, { allowAiHandoff = true } = {}) {
    const ev = r.evidence || [];
    const card = el('div', undefined, 'evidence-card');
    const head = el('div', undefined, 'ev-head');
    head.appendChild(el('span', r.verdict || '未知', 'verdict ' + (VERDICT_CLASS[r.verdict] || 'v-unverified')));
    if (r.route) {
      head.appendChild(el('span', `类型 ${TYPE_LABEL[r.route.type] || r.route.type}｜${r.route.language}${r.route.bilingual_search ? '｜中英双语' : ''}｜${Math.round((r.elapsed_ms || 0) / 100) / 10}s`, 'ev-route'));
    }
    card.appendChild(head);
    if (ev.some(e => e.retracted)) {
      card.appendChild(el('div', '⚠ 检测到已撤稿文献，请谨慎引用', 'ev-retract-banner'));
    }
    card.appendChild(el('div', r.conclusion || '', 'ev-conclusion'));
    const numericCard = buildNumericCard(r.numeric_findings, r.verdict, r.comparison);
    if (numericCard) card.appendChild(numericCard);
    const comparisonCard = buildComparisonCard(r.comparison, r.conflict);
    if (comparisonCard) card.appendChild(comparisonCard);
    const meter = buildConsensusMeter(r);
    if (meter) card.appendChild(meter);
    const primaryCount = ev.filter(e => e.source_kind === 'primary').length;
    if (allowAiHandoff && r.route?.type === 'paper' && r.verdict === '未证实' && primaryCount === 0) {
      const hint = el('div', undefined, 'ev-academic-hint');
      hint.appendChild(el('p', '中文学术词可能未匹配英文论文库。可提炼核心专业术语，改用英文学术词补检 OpenAlex、arXiv 或 PubMed。', 'ev-academic-hint-text'));
      if (store.llmReady()) {
        const button = el('button', '用 AI 循证自动英译并补检', 'ev-act-btn primary ev-academic-handoff');
        button.type = 'button';
        button.addEventListener('click', () => {
          mode = 'ai';
          syncMode();
          input.value = question || r.question || '';
          input.dispatchEvent(new Event('input'));
          send();
        });
        hint.appendChild(button);
      } else {
        const button = el('button', '配置模型', 'ev-act-btn ev-academic-config');
        button.type = 'button';
        button.addEventListener('click', () => byId('llmBtn')?.click());
        hint.appendChild(button);
      }
      card.appendChild(hint);
    }
    if (r.verdict_notes && r.verdict_notes.length) {
      card.appendChild(el('div', r.verdict_notes.join(' '), 'ev-notes'));
    }

    function buildNumericCard(findings, verdict, comparison) {
      if (!findings?.length) return null;
      const wrap = el('section', undefined, 'ev-numeric');
      wrap.setAttribute('aria-label', comparison?.status === 'ambiguous' ? '参考报价' : '直接查数值结果');
      const title = comparison?.status === 'ambiguous'
        ? '参考报价（输入缺少品种/单位/市场，仅供参考）'
        : verdict === '已证实' ? '已核实数值' : '已读取报价（尚未取得一手来源确认）';
      wrap.appendChild(el('h3', title, 'ev-numeric-title'));
      for (const item of findings) {
        const row = el('article', undefined, 'ev-numeric-item');
        row.append(el('strong', item.raw, 'ev-numeric-value'), el('span', item.product, 'ev-numeric-product'), el('span', item.sourceKind === 'primary' ? '一手来源' : '二手来源', 'chip'));
        row.appendChild(el('div', `口径：${item.market} · ${item.metric}`, 'ev-numeric-meta'));
        row.appendChild(el('div', `${item.timing}：${item.quoteDate || '原文未注明'}${item.time ? ' ' + item.time : ''}｜网页发布：${item.publishedDate || '未注明'}`, 'ev-numeric-meta'));
        row.appendChild(el('blockquote', item.quote, 'ev-numeric-quote'));
        const link = safeLink(item.url, `查看原文 · ${item.title || shortUrl(item.url)}`, 'ev-link');
        if (link) row.appendChild(link);
        wrap.appendChild(row);
      }
      wrap.appendChild(el('p', `本次按上海时区「${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())}」核对；未指定市场时，仅展示本次实际核实的口径，现货、交易所收盘与零售报价不可直接互换。`, 'ev-numeric-note'));
      return wrap;
    }

    function buildComparisonCard(comparison, conflict) {
      const wrap = el('div', undefined, 'ev-comparison' + (conflict ? ' is-conflict' : ''));
      wrap.appendChild(el('div', conflict ? '同口径来源冲突' : (comparison?.label || '数值对照'), 'ev-comparison-title'));
      if (conflict) {
        const row = el('div', undefined, 'ev-compare-values');
        for (const source of conflict.sources || []) {
          const box = el('div', undefined, 'ev-compare-value');
          box.append(el('span', '原文值', 'ev-compare-label'), el('strong', source.raw || '未读取', 'ev-compare-number'));
          const link = safeLink(source.url, source.title || source.url, 'ev-compare-link');
          if (link) box.appendChild(link);
          if (source.locator) box.appendChild(el('div', source.locator, 'ev-compare-note'));
          row.appendChild(box);
        }
        wrap.appendChild(row);
        const conditions = [conflict.benchmark, conflict.statistic, ...(conflict.conditions || [])].filter(Boolean);
        if (conditions.length) wrap.appendChild(el('div', `可对齐条件：${conditions.join('｜')}`, 'ev-compare-note'));
        return wrap;
      }
      if (!comparison) return null;
      const row = el('div', undefined, 'ev-compare-values');
      for (const [label, value] of [['用户输入值', comparison.claimed], ['原文值', comparison.actual]]) {
        const box = el('div', undefined, 'ev-compare-value');
        box.appendChild(el('span', label, 'ev-compare-label'));
        box.appendChild(el('strong', value?.raw || '未读到可靠原文数值', 'ev-compare-number'));
        if (value?.unit && !String(value.raw || '').includes(value.unit)) box.appendChild(el('span', value.unit, 'ev-compare-unit'));
        row.appendChild(box);
      }
      wrap.appendChild(row);
      const meta = [comparison.subject && `对象：${comparison.subject}`, comparison.metric && `指标：${comparison.metric}`, comparison.unit && `单位：${comparison.unit}`, comparison.date && `日期：${comparison.date}`].filter(Boolean);
      if (meta.length) wrap.appendChild(el('div', meta.join('｜'), 'ev-compare-meta'));
      if (comparison.source?.quote) wrap.appendChild(el('div', comparison.source.quote, 'ev-compare-quote'));
      if (comparison.source?.url) {
        const link = safeLink(comparison.source.url, comparison.source.title || comparison.source.url, 'ev-compare-link');
        if (link) wrap.appendChild(link);
      }
      if (comparison.gaps?.length) {
        const gaps = el('ul', undefined, 'ev-compare-gaps');
        comparison.gaps.forEach(gap => gaps.appendChild(el('li', gap)));
        wrap.appendChild(gaps);
      }
      return wrap;
    }

    let viewMode = 'cards';
    let sortMode = 'default';
    const focusEvidence = (i) => {
      const node = viewMode === 'matrix'
        ? card.querySelector(`.ev-matrix tr[data-ev-index="${i}"]`)
        : card.querySelector(`.ev-item[data-ev-index="${i}"]`);
      pulseNode(node);
    };
    const ordered = () => {
      const arr = ev.map((e, i) => ({ e, i }));
      if (sortMode === 'cited') arr.sort((a, b) => (b.e.cited_by ?? -1) - (a.e.cited_by ?? -1));
      else if (sortMode === 'year') arr.sort((a, b) => String(b.e.date || '').localeCompare(String(a.e.date || '')));
      return arr;
    };

    // Perplexity 顶栏横向来源速览
    if (ev.length) {
      const strip = el('div', undefined, 'source-strip');
      strip.setAttribute('aria-label', '来源速览');
      const sourcesByUrl = new Map();
      ev.forEach((e, i) => {
        const key = canonicalEvidenceUrl(e.url);
        const group = sourcesByUrl.get(key);
        if (group) group.indices.push(i);
        else sourcesByUrl.set(key, { evidence: e, indices: [i] });
      });
      for (const { evidence: e, indices } of sourcesByUrl.values()) {
        const i = indices[0];
        const mini = el('button', undefined, 'source-mini');
        mini.type = 'button';
        mini.dataset.evIndex = String(i);
        const top = el('div', undefined, 'sm-top');
        top.append(el('span', `[${i + 1}]`, 'sm-num'), el('i', undefined, 'sm-dot ' + (e.source_kind === 'primary' ? 'sm-primary' : 'sm-secondary')));
        mini.appendChild(top);
        mini.appendChild(el('div', e.title || shortUrl(e.url), 'sm-title'));
        mini.appendChild(el('div', hostOf(e.url), 'sm-host'));
        const badges = el('div', undefined, 'sm-badges');
        if (Number.isFinite(e.cited_by)) badges.appendChild(el('span', `Cited ${fmtCited(e.cited_by)}`, 'sm-badge'));
        if (e.pdf_url) badges.appendChild(el('span', 'OA PDF', 'sm-badge sm-oa'));
        if (e.retracted) badges.appendChild(el('span', '⚠ 已撤稿', 'sm-badge sm-retracted'));
        if (badges.childNodes.length) mini.appendChild(badges);
        if (indices.length > 1) mini.appendChild(el('span', `×${indices.length} 处摘录`, 'sm-excerpt-count'));
        mini.title = `${e.title || ''}${e.venue ? ' · ' + e.venue : ''}${indices.length > 1 ? ` · ${indices.length} 处摘录` : ''}`;
        mini.addEventListener('click', () => focusEvidence(i));
        strip.appendChild(mini);
      }
      card.appendChild(strip);
    }

    function buildEvItem(e, i) {
      const item = el('div', undefined, 'ev-item');
      item.dataset.evIndex = String(i);
      item.appendChild(el('div', `${i + 1}. ${e.title || e.url}`, 'ev-item-title'));
      const meta = el('div', undefined, 'ev-meta');
      const chips = [e.author_or_issuer, e.date, e.version, e.doi, e.source_kind === 'primary' ? '原始来源' : '二手来源', e.supports === 'indirect' ? '间接证据（未直接支持说法）' : null];
      for (const c of chips) {
        if (!c) continue;
        meta.appendChild(el('span', c, 'chip'));
      }
      if (e.venue) meta.appendChild(el('span', e.venue, 'chip chip-venue'));
      if (Number.isFinite(e.cited_by)) meta.appendChild(el('span', `Cited ${fmtCited(e.cited_by)}`, 'chip chip-cited'));
      meta.appendChild(el('span', ACCESS_LABEL[e.access] || e.access || '未知', 'chip ' + (e.access === 'full_text' ? 'access-full' : 'access-partial')));
      if (e.retracted) meta.appendChild(el('span', '⚠ 已撤稿', 'chip chip-retracted'));
      const oaLink = safeLink(e.pdf_url, 'OA PDF 全文', 'ev-oa-link');
      if (oaLink) meta.appendChild(oaLink);
      item.appendChild(meta);
      if (e.locator) item.appendChild(el('div', '位置：' + e.locator, 'ev-locator'));
      if (e.quote) item.appendChild(el('div', e.quote, 'ev-quote'));
      const link = safeLink(e.url, e.url, 'ev-link');
      if (link) item.appendChild(link);

      // 引用复制条：GB/T 7714 / BibTeX / Markdown 脚注
      const citeBar = el('div', undefined, 'ev-cite-bar');
      citeBar.appendChild(el('span', '引用', 'ev-cite-label'));
      const cites = buildCitations(e);
      for (const [fmt, text] of Object.entries(cites)) {
        const b = el('button', fmt, 'ev-cite-btn');
        b.type = 'button';
        b.title = `复制 ${fmt} 格式引用`;
        b.addEventListener('click', async () => {
          const ok = await copyText(text);
          searchToast(ok ? `已复制 ${fmt} 引用 ✓` : '复制失败，请手动选择文本复制', ok ? 'ok' : 'warn');
        });
        citeBar.appendChild(b);
      }
      item.appendChild(citeBar);

      // 学习闭环：存材料库 / 存入复习卡 / 送进依据核查 / 带去辅助学习
      const actions = el('div', undefined, 'ev-actions');
      const matBtn = el('button', '存材料库', 'ev-act-btn');
      matBtn.type = 'button';
      matBtn.title = '将该条证据原文存入本地材料库，在「依据核查」里随时复用';
      matBtn.addEventListener('click', () => saveEvidenceMaterial(e, r, i));
      const saveBtn = el('button', '存入复习卡', 'ev-act-btn');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', () => {
        store.addReviewCard({
          module: 'search',
          title: e.title || shortUrl(e.url),
          front: question || e.title || r.conclusion || '一手检索证据',
          back: `判定：${r.verdict || '未知'}${e.quote ? `\n原文引文：${e.quote}` : ''}${e.locator ? `\n位置：${e.locator}` : ''}\n出处：${e.url || '（无链接）'}`,
          source: '一手检索',
          tags: [r.route ? TYPE_LABEL[r.route.type] : '', e.source_kind === 'primary' ? '原始来源' : ''].filter(Boolean),
          url: e.url || '',
        });
        searchToast('已存入统一复习卡，可在右上角「复习卡」查看 ✓');
      });
      const toVerifyBtn = el('button', '→ 送进依据核查', 'ev-act-btn primary');
      toVerifyBtn.type = 'button';
      toVerifyBtn.title = '携带当前问题与证据原文，跳转依据核查逐句深核';
      toVerifyBtn.addEventListener('click', () => sendAllToVerify(r, question));
      const toTutorBtn = el('button', '◈ 带去辅助学习', 'ev-act-btn');
      toTutorBtn.type = 'button';
      toTutorBtn.title = '携带该条结论、逐字引文与来源，直接唤起辅助学习深入拆解';
      toTutorBtn.addEventListener('click', () => {
        const quotes = (r.evidence || []).filter(evx => evx.quote)
          .map((evx, j) => `[证据 ${j + 1}] ${evx.title || shortUrl(evx.url)}\n${evx.quote}\n来源：${evx.url || '（无链接）'}`);
        askTutor({
          sourceModule: 'search',
          title: `证据研读：${(e.title || shortUrl(e.url) || '一手检索').slice(0, 24)}`,
          topic: question || e.title || r.conclusion || '一手检索证据',
          question: `一手检索对「${question || r.conclusion || ''}」给出判定「${r.verdict || '未知'}」。结论：${r.conclusion || ''}\n\n本条证据：${e.title || e.url}\n逐字引文：${e.quote || '（本条无引文）'}\n出处：${e.url || '（无链接）'}\n\n请基于这些证据帮我深入理解这个结论的依据与边界，并引导我用自己的话复述。`,
          material: `判定：${r.verdict || '未知'}\n结论：${r.conclusion || ''}`,
          context: quotes.join('\n\n'),
        });
        searchToast('已携带结论与引文唤起辅助学习 ✓');
      });
      actions.append(matBtn, saveBtn, toVerifyBtn, toTutorBtn);
      item.appendChild(actions);
      return item;
    }

    // Elicit 结构化对比矩阵
    function buildMatrix() {
      const wrap = el('div', undefined, 'ev-matrix-wrap');
      const table = el('table', undefined, 'ev-matrix');
      const thead = el('thead');
      const hr = el('tr');
      ['#', '标题与来源', '年份 / 期刊', '被引量 / 开放获取', '核心引文与定位', '核验等级', '操作'].forEach(h => hr.appendChild(el('th', h)));
      thead.appendChild(hr);
      table.appendChild(thead);
      const tbody = el('tbody');
      ordered().forEach(({ e, i }) => {
        const tr = el('tr');
        tr.dataset.evIndex = String(i);
        if (e.retracted) tr.classList.add('ev-mx-retracted');
        tr.appendChild(el('td', `[${i + 1}]`, 'ev-mx-num'));
        const tdTitle = el('td', undefined, 'ev-mx-title-cell');
        const link = safeLink(e.url, e.title || shortUrl(e.url), 'ev-mx-title');
        tdTitle.appendChild(link || el('span', e.title || '未知来源'));
        tdTitle.appendChild(el('div', `${e.author_or_issuer ? e.author_or_issuer + ' · ' : ''}${hostOf(e.url)}`, 'ev-mx-src'));
        tr.appendChild(tdTitle);
        const tdYear = el('td');
        tdYear.append(el('div', yearOf(e.date) || '–', 'ev-mx-year'), el('div', e.venue || '–', 'ev-mx-venue'));
        tr.appendChild(tdYear);
        const tdCite = el('td', undefined, 'ev-mx-cite-cell');
        tdCite.appendChild(el('div', `Cited ${fmtCited(e.cited_by)}`, 'ev-mx-cited'));
        const oa = safeLink(e.pdf_url, 'OA PDF', 'ev-oa-btn');
        if (oa) tdCite.appendChild(oa);
        else if (e.is_oa) tdCite.appendChild(el('span', 'OA', 'chip'));
        if (e.retracted) tdCite.appendChild(el('div', '⚠ 已撤稿', 'ev-mx-retract'));
        tr.appendChild(tdCite);
        const tdQuote = el('td', undefined, 'ev-mx-quote-cell');
        if (e.quote) tdQuote.appendChild(el('div', e.quote, 'ev-mx-quote'));
        if (e.locator) tdQuote.appendChild(el('div', e.locator, 'ev-mx-locator'));
        tr.appendChild(tdQuote);
        const tdLevel = el('td');
        tdLevel.appendChild(el('span', SUPPORT_LABEL[e.supports] || e.supports || '–', 'chip cm-level-' + (e.supports || 'indirect')));
        tdLevel.appendChild(el('div', ACCESS_LABEL[e.access] || e.access || '', 'ev-mx-access'));
        tr.appendChild(tdLevel);
        const tdOps = el('td', undefined, 'ev-mx-ops');
        const bib = el('button', '复制 BibTeX', 'ev-cite-btn');
        bib.type = 'button';
        bib.addEventListener('click', async () => {
          const ok = await copyText(buildCitations(e).BibTeX);
          searchToast(ok ? '已复制 BibTeX 引用 ✓' : '复制失败，请手动复制', ok ? 'ok' : 'warn');
        });
        const save = el('button', '存材料库', 'ev-cite-btn');
        save.type = 'button';
        save.addEventListener('click', () => saveEvidenceMaterial(e, r, i));
        const verify = el('button', '→ 核查', 'ev-cite-btn');
        verify.type = 'button';
        verify.addEventListener('click', () => {
          if (!e.quote) { searchToast('该条证据没有原文引文，无法送进核查', 'warn'); return; }
          sendToVerify({
            claim: question || r.conclusion || '',
            paragraphs: [{ id: `ev-${i + 1}`, label: `证据 ${i + 1} · ${e.title || shortUrl(e.url)}${e.locator ? ' · ' + e.locator : ''}`, text: e.quote }],
            note: `来自一手检索 · ${r.verdict || '未知'}`,
          });
        });
        tdOps.append(bib, save, verify);
        tr.appendChild(tdOps);
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      wrap.appendChild(table);
      return wrap;
    }

    const body = el('div', undefined, 'ev-body');
    function renderBody() {
      body.replaceChildren();
      if (!ev.length) return;
      if (viewMode === 'matrix') body.appendChild(buildMatrix());
      else ordered().forEach(({ e, i }) => body.appendChild(buildEvItem(e, i)));
    }

    if (ev.length) {
      const toolbar = el('div', undefined, 'ev-toolbar');
      const viewSwitch = el('div', undefined, 'ev-view-switch');
      viewSwitch.setAttribute('role', 'group');
      viewSwitch.setAttribute('aria-label', '证据视图切换');
      const cardsBtn = el('button', '卡片视图', 'ev-view-btn');
      const matrixBtn = el('button', '对比矩阵', 'ev-view-btn');
      cardsBtn.type = matrixBtn.type = 'button';
      const syncView = () => {
        cardsBtn.setAttribute('aria-pressed', String(viewMode === 'cards'));
        matrixBtn.setAttribute('aria-pressed', String(viewMode === 'matrix'));
      };
      cardsBtn.addEventListener('click', () => { viewMode = 'cards'; syncView(); renderBody(); });
      matrixBtn.addEventListener('click', () => { viewMode = 'matrix'; syncView(); renderBody(); });
      syncView();
      viewSwitch.append(cardsBtn, matrixBtn);
      const sort = el('select', undefined, 'ev-sort');
      sort.setAttribute('aria-label', '证据排序');
      [['default', '默认相关度'], ['cited', '按被引量降序'], ['year', '按年份最新']].forEach(([v, label]) => {
        const opt = el('option', label);
        opt.value = v;
        sort.appendChild(opt);
      });
      sort.addEventListener('change', () => { sortMode = sort.value; renderBody(); });
      const csvBtn = el('button', '⬇ 导出 CSV', 'ev-act-btn');
      csvBtn.type = 'button';
      csvBtn.addEventListener('click', () => exportEvidenceCsv(r, question));
      const mdBtn = el('button', '⬇ 导出 MD 综述表', 'ev-act-btn');
      mdBtn.type = 'button';
      mdBtn.addEventListener('click', () => exportEvidenceMarkdown(r, question));
      const verifyAllBtn = el('button', '→ 全部送进依据核查', 'ev-act-btn primary');
      verifyAllBtn.type = 'button';
      verifyAllBtn.addEventListener('click', () => sendAllToVerify(r, question));
      toolbar.append(viewSwitch, sort, csvBtn, mdBtn, verifyAllBtn);
      card.appendChild(toolbar);
    }
    renderBody();
    card.appendChild(body);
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
    return { focus: focusEvidence, count: ev.length };
  }

  function renderMath(node) {
    if (!window.renderMathInElement) return;
    try {
      window.renderMathInElement(node, {
        delimiters: [
          { left: '\\[', right: '\\]', display: true },
          { left: '$$', right: '$$', display: true },
          { left: '\\(', right: '\\)', display: false },
          { left: '$', right: '$', display: false },
        ],
        throwOnError: false, strict: 'ignore', trust: false,
      });
    } catch { /* 公式渲染失败不阻断回答展示 */ }
  }

  // AI 回答 + 行内 [n] 引用胶囊 → 定位下方对应证据卡
  function renderLlmAnswer(bubble, text, toolResults, lastUser) {
    const ans = el('div');
    ans.style.whiteSpace = 'pre-wrap';
    bubble.appendChild(ans);
    const handles = [];
    const allEv = [];
    (toolResults || []).forEach(tr => {
      const h = renderEvidence(bubble, tr, lastUser, { allowAiHandoff: false });
      handles.push({ h, base: allEv.length });
      allEv.push(...(tr.evidence || []));
    });
    renderCitedText(ans, text, allEv, idx => {
      for (const { h, base } of handles) {
        if (idx >= base && idx < base + h.count) { h.focus(idx - base); return; }
      }
    });
    renderMath(ans);
    return ans;
  }

  // ---- 请求执行 ----
  function pushAssistant(chat, msg) {
    chat.messages.push(msg);
    save();
    updateTokenStat();
    chatArea.scrollTop = chatArea.scrollHeight;
  }

  function failText(err, kind) {
    const s = String(err && err.message || err);
    const code = String(err?.code || '');
    const modelFailure = kind === 'model' || (kind !== 'search' && (
      /^(?:llm_|invalid_llm_config$|unsafe_llm_url$|model_)/.test(code)
      || /模型接口|模型请求|模型服务|model.*(?:error|unavailable|not found)|invalid.*model/i.test(s)
    ));
    if (err?.status === 504 || code === 'provider_timeout' || (modelFailure && /timeout|超时/i.test(s))) {
      return modelFailure
        ? '模型请求超时（HTTP 504）：模型服务未及时返回结果，请稍后重试。'
        : '检索请求超时（HTTP 504）：检索服务未及时返回结果，请稍后重试。';
    }
    if (/Failed to fetch|NetworkError|Load failed|ERR_CONNECTION/i.test(s)) {
      return modelFailure
        ? '无法连接模型服务，请检查网络与模型接口地址后重试。'
        : '无法连接检索服务。请确认本地服务已启动（npm start），然后刷新页面重试。';
    }
    if (!modelFailure && err?.code === 'internal_no_candidates') return '上游有结果，但内部主题筛选未保留相关候选；请调整关键词或更换提供商。';
    if (!modelFailure && err?.code === 'upstream_no_results') return '搜索上游未返回结果或请求失败；请检查提供商额度与网络后重试。';
    return (modelFailure ? '模型请求失败：' : '检索失败：') + s;
  }

  function renderSearchSetup() {
    const wrap = el('div', undefined, 'search-setup');
    wrap.appendChild(el('p', '普通网页检索需要先配置搜索服务。论文、PubMed、官方统计和引语考证仍可使用免密钥通道。'));
    const button = el('button', '配置搜索服务', 'm-btn primary');
    button.type = 'button';
    button.addEventListener('click', () => hub.openLlmModal('search'));
    wrap.appendChild(button);
    return wrap;
  }

  function appendFailure(bubble, error, kind) {
    if (error?.code === 'search_not_configured') bubble.appendChild(renderSearchSetup());
    else bubble.appendChild(el('div', failText(error, kind)));
  }

  async function runDirect(chat, bubble, question) {
    busy = true;
    const ctrl = new AbortController();
    const run = { ctrl, chat, bubble, steps: [], stopReason: '' };
    activeStream = run;
    syncStopBtn();
    bubble.classList.add('evidence-wrap');
    const wl = makeWorkLog();
    bubble.appendChild(wl.el);
    chatArea.scrollTop = chatArea.scrollHeight;
    const steps = run.steps;
    let report = null;
    try {
      await streamPost(await apiPath('/api/primary-sources/stream'), { question, ...filterParams(question), ...store.searchPayload() }, (ev, data) => {
        if (ev === 'step') { steps.push(data); const s = stepText(data); wl.add(s.status, s.text, data); }
        else if (ev === 'report') report = data;
        else if (ev === 'error') throw Object.assign(new Error(data.error), { code: data.code, status: data.status });
      }, { signal: ctrl.signal });
      if (!report) throw new Error('服务未返回检索报告');
      wl.finish();
      renderEvidence(bubble, report, question);
      pushAssistant(chat, { role: 'assistant', kind: 'evidence', report, steps });
      addAssistantActions(bubble, chat, chat.messages.length - 1);
    } catch (e) {
      wl.finish();
      if (ctrl.signal.aborted) {
        const note = run.stopReason === 'interrupt' ? '（已打断：为你优先处理新的插话）' : '（已手动停止，工作记录保留在上方）';
        bubble.appendChild(el('div', note, 'stream-stopped-note'));
        if (!run.invalidated) pushAssistant(chat, { role: 'assistant', kind: 'stopped', text: note, steps });
      } else {
        appendFailure(bubble, e);
        pushAssistant(chat, { role: 'assistant', kind: e.code === 'search_not_configured' ? 'search_setup' : 'text', failed: true, text: failText(e) });
        addAssistantActions(bubble, chat, chat.messages.length - 1);
      }
    } finally {
      if (activeStream === run) { activeStream = null; busy = false; syncStopBtn(); }
      chatArea.scrollTop = chatArea.scrollHeight;
    }
  }

  async function runLLM(chat, bubble) {
    busy = true;
    const ctrl = new AbortController();
    const run = { ctrl, chat, bubble, steps: [], stopReason: '' };
    activeStream = run;
    syncStopBtn();
    bubble.classList.add('evidence-wrap');
    const wl = makeWorkLog();
    bubble.appendChild(wl.el);
    chatArea.scrollTop = chatArea.scrollHeight;
    const steps = run.steps;
    let out = null;
    const lastUser = [...chat.messages].reverse().find(m => m.role === 'user')?.text || '';
    try {
      const messages = chat.messages
        .filter(m => m.kind !== 'stopped')
        .map(m => ({
          role: m.role,
          content: m.kind === 'evidence' ? (m.report?.text || m.text || '') : (m.text || ''),
        }));
      await streamPost(await apiPath('/api/chat/stream'), { messages, llm: store.profileForTask('fast'), enableTools: true, ...filterParams(lastUser), ...store.searchPayload() }, (ev, data) => {
        if (ev === 'step') { steps.push(data); const s = stepText(data); wl.add(s.status, s.text, data); }
        else if (ev === 'answer') out = data;
        else if (ev === 'error') throw Object.assign(new Error(data.error), { code: data.code, status: data.status, kind: 'model' });
      }, { signal: ctrl.signal });
      if (!out) throw new Error('服务未返回回答');
      wl.finish();
      renderLlmAnswer(bubble, out.answer || '（模型未返回内容）', out.toolResults, lastUser);
      const badgeText = tokenBadgeText(out.usage);
      if (badgeText) bubble.appendChild(el('div', badgeText, 'token-badge'));
      pushAssistant(chat, { role: 'assistant', kind: 'llm', text: out.answer || '', toolResults: out.toolResults || [], steps, usage: out.usage || null });
      addAssistantActions(bubble, chat, chat.messages.length - 1);
    } catch (e) {
      wl.finish();
      if (ctrl.signal.aborted) {
        const note = run.stopReason === 'interrupt' ? '（已打断：为你优先处理新的插话）' : '（已手动停止，工作记录保留在上方）';
        if (out?.answer) {
          const ans = el('div', out.answer);
          ans.style.whiteSpace = 'pre-wrap';
          bubble.appendChild(ans);
        }
        bubble.appendChild(el('div', note, 'stream-stopped-note'));
        if (!run.invalidated) pushAssistant(chat, { role: 'assistant', kind: 'stopped', text: (out?.answer ? out.answer + '\n' : '') + note, steps, usage: out?.usage || null });
      } else {
        appendFailure(bubble, e, 'model');
        pushAssistant(chat, { role: 'assistant', kind: e.code === 'search_not_configured' ? 'search_setup' : 'text', failed: true, text: failText(e, 'model') });
        addAssistantActions(bubble, chat, chat.messages.length - 1);
      }
    } finally {
      if (activeStream === run) { activeStream = null; busy = false; syncStopBtn(); }
      chatArea.scrollTop = chatArea.scrollHeight;
    }
  }

  // ---- 批量核查：拆句预览 → 限并发直连核查 → 汇总表 → Markdown 导出 ----
  const BATCH_DEMO = [
    'Transformer 论文《Attention Is All You Need》在 WMT 2014 英德翻译任务上的 BLEU 值为 28.4。',
    '2024 年中国国内生产总值为 134.9 万亿元，同比增长 5.0%。',
    '爱因斯坦说过“复利是世界第八大奇迹”。',
  ].join('\n');
  const BATCH_MAX = 6;
  const BATCH_STATUS_LABEL = { idle: '等待中', running: '检索中', done: null, error: '核查失败', stopped: '已停止' };
  const batch = { items: [], running: false, stopped: false, controllers: new Set() };
  let batchSeq = 0;

  function splitSentences(text) {
    return String(text || '')
      .split(/\n|(?<=[。！？!?；;])/)
      .map(s => s.trim())
      .filter(Boolean);
  }

  function batchPreview() {
    const sentences = splitSentences(byId('batchInput').value);
    if (!sentences.length) {
      byId('batchHint').textContent = '请先粘贴一段文本，或点「✦ 填入 3 句演示综述」。';
      return;
    }
    const kept = sentences.slice(0, BATCH_MAX);
    byId('batchHint').textContent = sentences.length > BATCH_MAX
      ? `共拆出 ${sentences.length} 句，单批上限 ${BATCH_MAX} 句，已保留前 ${BATCH_MAX} 句。`
      : `已拆出 ${kept.length} 句，可勾选启用、微调文本或删除。`;
    batch.items = kept.map(text => ({ id: 'b' + (++batchSeq), text, enabled: true, status: 'idle', report: null, steps: [], error: '', elapsed: 0, expanded: false }));
    renderBatchPreview();
    renderBatchTable();
    syncBatchControls();
  }

  function renderBatchPreview() {
    const wrap = byId('batchPreview');
    wrap.replaceChildren();
    batch.items.forEach((item, i) => {
      const row = el('div', undefined, 'batch-pre-row');
      const check = el('input');
      check.type = 'checkbox';
      check.checked = item.enabled;
      check.disabled = batch.running;
      check.setAttribute('aria-label', `启用第 ${i + 1} 句`);
      check.addEventListener('change', () => { item.enabled = check.checked; syncBatchControls(); });
      const num = el('span', String(i + 1), 'batch-pre-num');
      const text = el('input', undefined, 'batch-pre-text');
      text.type = 'text';
      text.value = item.text;
      text.maxLength = 500;
      text.disabled = batch.running;
      text.setAttribute('aria-label', `第 ${i + 1} 句文本`);
      text.addEventListener('input', () => { item.text = text.value; syncBatchControls(); });
      const del = el('button', '✕', 'batch-pre-del');
      del.type = 'button';
      del.title = '删除该句';
      del.disabled = batch.running;
      del.setAttribute('aria-label', `删除第 ${i + 1} 句`);
      del.addEventListener('click', () => {
        batch.items = batch.items.filter(x => x !== item);
        byId('batchHint').textContent = batch.items.length
          ? `已拆出 ${batch.items.length} 句，可勾选启用、微调文本或删除。`
          : '请先粘贴一段文本，或点「✦ 填入 3 句演示综述」。';
        renderBatchPreview();
        renderBatchTable();
        syncBatchControls();
      });
      row.append(check, num, text, del);
      wrap.appendChild(row);
    });
  }

  function batchBadge(item) {
    if (item.status === 'done') {
      const v = item.report?.verdict || '未证实';
      return el('span', v, 'verdict batch-badge ' + (VERDICT_CLASS[v] || 'v-unverified'));
    }
    const label = BATCH_STATUS_LABEL[item.status] || item.status;
    return el('span', label, 'verdict batch-badge ' + (item.status === 'running' ? 'v-partial batch-running' : item.status === 'error' ? 'v-conflict' : 'v-unverified'));
  }

  function renderBatchTable() {
    const wrap = byId('batchTable');
    wrap.replaceChildren();
    if (!batch.items.length) return;
    const head = el('div', undefined, 'batch-row batch-row-head');
    head.append(el('span', '#', 'batch-col-num'), el('span', '待核查声明', 'batch-col-claim'), el('span', '状态 / 判定', 'batch-col-badge'), el('span', '证据', 'batch-col-count'), el('span', '耗时', 'batch-col-time'));
    wrap.appendChild(head);
    batch.items.forEach((item, i) => {
      const row = el('div', undefined, 'batch-row' + (item.expanded ? ' expanded' : ''));
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-expanded', String(item.expanded));
      row.append(el('span', String(i + 1), 'batch-col-num'), el('span', item.text, 'batch-col-claim'), batchBadge(item));
      row.lastChild.classList.add('batch-col-badge');
      row.append(
        el('span', item.report ? String(item.report.evidence?.length || 0) : '–', 'batch-col-count'),
        el('span', item.elapsed ? (Math.round(item.elapsed / 100) / 10) + 's' : '–', 'batch-col-time'),
      );
      const toggle = () => {
        item.expanded = !item.expanded;
        renderBatchTable();
      };
      row.addEventListener('click', toggle);
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
      wrap.appendChild(row);
      if (item.expanded) {
        const detail = el('div', undefined, 'batch-detail');
        if (item.report) {
          if (item.steps.length) detail.appendChild(renderWorkLogStatic(item.steps));
          renderEvidence(detail, item.report, item.text);
        } else if (item.status === 'error') {
          detail.appendChild(el('p', item.error || '核查失败，请重试。', 'batch-detail-note'));
        } else if (item.status === 'stopped') {
          detail.appendChild(el('p', '本句已停止，未发起或未完成检索。点「开始批量核查」可重新核查全部启用句。', 'batch-detail-note'));
        } else {
          detail.appendChild(el('p', item.status === 'running' ? '正在直连一手来源核查…' : '等待核查。', 'batch-detail-note'));
        }
        wrap.appendChild(detail);
      }
    });
  }

  function syncBatchControls() {
    const enabled = batch.items.filter(i => i.enabled);
    byId('batchRun').disabled = batch.running || !enabled.length || enabled.every(i => !i.text.trim());
    byId('batchSplit').disabled = batch.running;
    byId('batchDemo').disabled = batch.running;
    byId('batchInput').disabled = batch.running;
    byId('batchStop').hidden = !batch.running;
    const finished = batch.items.filter(i => i.status === 'done' || i.status === 'error').length;
    const stopped = batch.items.filter(i => i.status === 'stopped').length;
    const total = enabled.length;
    const hasResult = batch.items.some(i => i.report);
    byId('batchExport').hidden = !hasResult || batch.running;
    byId('batchProgress').textContent = batch.running || finished || stopped
      ? `已完成 ${finished} / ${total}${stopped ? ` · 已停止 ${stopped}` : ''}`
      : '';
  }

  async function runBatchItem(item) {
    if (batch.stopped) { item.status = 'stopped'; return; }
    item.status = 'running';
    item.report = null;
    item.steps = [];
    item.error = '';
    const t0 = performance.now();
    const controller = new AbortController();
    batch.controllers.add(controller);
    renderBatchTable();
    syncBatchControls();
    try {
      let report = null;
      await streamPost(await apiPath('/api/primary-sources/stream'), { question: item.text.trim(), ...filterParams(item.text.trim()), ...store.searchPayload() }, (ev, data) => {
        if (ev === 'step') item.steps.push(data);
        else if (ev === 'report') report = data;
        else if (ev === 'error') throw Object.assign(new Error(data.error), { code: data.code, status: data.status });
      }, { signal: controller.signal });
      if (!report) throw new Error('服务未返回检索报告');
      item.report = report;
      item.status = 'done';
    } catch (e) {
      if (batch.stopped || e?.name === 'AbortError') {
        item.status = 'stopped';
      } else {
        item.status = 'error';
        item.error = failText(e);
      }
    } finally {
      batch.controllers.delete(controller);
      item.elapsed = performance.now() - t0;
      renderBatchTable();
      syncBatchControls();
    }
  }

  async function runBatch() {
    const items = batch.items.filter(i => i.enabled && i.text.trim());
    if (batch.running || !items.length) return;
    batch.running = true;
    batch.stopped = false;
    batch.items.forEach(i => { i.status = 'idle'; i.report = null; i.steps = []; i.error = ''; i.elapsed = 0; });
    renderBatchPreview();
    renderBatchTable();
    syncBatchControls();
    const queue = [...items];
    const worker = async () => {
      while (queue.length && !batch.stopped) {
        await runBatchItem(queue.shift());
      }
    };
    await Promise.all([worker(), worker()]);
    batch.items.forEach(i => { if (i.status === 'idle') i.status = 'stopped'; });
    batch.running = false;
    renderBatchPreview();
    renderBatchTable();
    syncBatchControls();
  }

  function stopBatch() {
    if (!batch.running) return;
    batch.stopped = true;
    for (const c of batch.controllers) c.abort();
    batch.controllers.clear();
    syncBatchControls();
  }

  function exportBatchMarkdown() {
    const items = batch.items.filter(i => i.report || i.status === 'error' || i.status === 'stopped');
    if (!items.length) return;
    const counts = {};
    for (const i of items) {
      const v = i.report?.verdict || (i.status === 'stopped' ? '已停止' : '核查失败');
      counts[v] = (counts[v] || 0) + 1;
    }
    const lines = [
      '# 一手检索 · 批量核查汇总', '',
      `- **导出时间**：${new Date().toLocaleString('zh-CN')}`,
      `- **句数**：${items.length}`,
      `- **判定分布**：${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(' · ')}`,
      '', '## 汇总表', '',
      '| # | 待核查声明 | 判定 | 证据条数 | 耗时 |',
      '| --- | --- | --- | --- | --- |',
    ];
    items.forEach((item, i) => {
      const v = item.report?.verdict || (item.status === 'stopped' ? '已停止' : '核查失败');
      const claim = item.text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
      lines.push(`| ${i + 1} | ${claim} | ${v} | ${item.report?.evidence?.length || 0} | ${item.elapsed ? (Math.round(item.elapsed / 100) / 10) + 's' : '–'} |`);
    });
    lines.push('', '## 逐条证据与引文', '');
    items.forEach((item, i) => {
      lines.push(`### ${i + 1}. ${item.text}`, '');
      if (!item.report) {
        lines.push(item.status === 'stopped' ? '（已停止，未完成核查）' : `（核查失败：${item.error || '未知错误'}）`, '');
        return;
      }
      const r = item.report;
      lines.push(`**判定**：${r.verdict || '未知'}`, '', `**结论**：${r.conclusion || '（无）'}`, '');
      (r.evidence || []).forEach((e, j) => {
        lines.push(`#### 证据 ${j + 1} · ${e.title || e.url || '未知来源'}`, '');
        if (e.author_or_issuer) lines.push(`- 作者 / 发布方：${e.author_or_issuer}`);
        if (e.date) lines.push(`- 日期：${e.date}`);
        if (e.locator) lines.push(`- 位置：${e.locator}`);
        if (e.quote) lines.push('', `> ${e.quote.replace(/\n/g, '\n> ')}`, '');
        if (e.url) lines.push(`- 链接：${e.url}`);
        lines.push('', '```', buildCitations(e)['GB/T 7714'], '```', '');
      });
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = el('a');
    a.href = url;
    const d = new Date();
    a.download = `批量核查汇总-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    searchToast('已导出批量核查汇总 Markdown ✓');
  }

  byId('batchDemo').addEventListener('click', () => {
    byId('batchInput').value = BATCH_DEMO;
    byId('batchHint').textContent = '已填入 3 句演示综述，点「拆句预览」继续。';
    byId('batchInput').focus();
  });
  byId('batchSplit').addEventListener('click', batchPreview);
  byId('batchRun').addEventListener('click', () => void runBatch());
  byId('batchStop').addEventListener('click', stopBatch);
  byId('batchExport').addEventListener('click', exportBatchMarkdown);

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
    if (!text || mode === 'batch') return;
    if (busy) stopActiveStream('interrupt');   // 中途插话：先中止当前流，半截回复留档后立即发新一轮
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
    messagesEl.appendChild(renderUserMessage(text, chat.messages.length - 1));
    chatArea.scrollTop = chatArea.scrollHeight;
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
    openChat,
    prefillQuestion(q) {
      if (mode === 'batch') { mode = 'direct'; syncMode(); }
      input.value = String(q || '');
      input.dispatchEvent(new Event('input'));
      input.focus();
    },
  };
}