// api-usage.js — 本机 API 用量与额度看板（零密钥存储、纯 DOM、跨全站自动拦截统计）
import { el } from './dom.js';

const STORAGE_KEY = 'esh.apiUsage.v1';
const MAX_LOGS = 40;
const DEFAULT_BUDGET_TOKENS = 500000;

const ROUTE_META = [
  [/^\/api\/chat\b/, '一手检索'],
  [/^\/api\/(analyze|verify\/)/, '依据核查'],
  [/^\/api\/tutor\//, '辅助学习'],
  [/^\/api\/quiz\//, '循证刷题'],
  [/^\/api\/(vocab\/assist|writing\/evaluate)\b/, '英语词卡'],
  [/^\/api\/schedule\/parse-image\b/, '课表识图'],
  [/^\/api\/llm\/test\b/, '连通性测试'],
];

const MODEL_PRICE_PER_1M = [
  [/deepseek-reasoner|r1/i, { in: 4, out: 16, cur: '¥' }],
  [/deepseek/i, { in: 2, out: 8, cur: '¥' }],
  [/qwen-max/i, { in: 2.4, out: 9.6, cur: '¥' }],
  [/qwen-plus|qwen-vl/i, { in: 0.8, out: 2, cur: '¥' }],
  [/qwen-turbo|glm-4-flash/i, { in: 0.3, out: 0.6, cur: '¥' }],
  [/glm-4/i, { in: 5, out: 5, cur: '¥' }],
  [/moonshot|kimi/i, { in: 2, out: 10, cur: '¥' }],
  [/gpt-4o-mini/i, { in: 1.1, out: 4.4, cur: '¥' }],
  [/gpt-4o|gpt-4/i, { in: 18, out: 72, cur: '¥' }],
  [/gemini.*flash/i, { in: 1, out: 4, cur: '¥' }],
];

function estimateCostYuan(model, promptTokens, completionTokens) {
  const m = String(model || '');
  const rule = MODEL_PRICE_PER_1M.find(([re]) => re.test(m))?.[1] || { in: 2, out: 6 };
  return (promptTokens * rule.in + completionTokens * rule.out) / 1e6;
}

function estimateTokensFromText(text) {
  const s = String(text || '');
  if (!s) return 0;
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  const other = s.length - cjk;
  return Math.max(1, Math.round(cjk * 0.7 + other * 0.28));
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function monthKey() {
  return todayKey().slice(0, 7);
}

function loadState() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      return {
        budgetTokens: Number(raw.budgetTokens) >0 ? Number(raw.budgetTokens) : DEFAULT_BUDGET_TOKENS,
        totals: {
          calls: Number(raw.totals?.calls) || 0,
          okCalls: Number(raw.totals?.okCalls) || 0,
          promptTokens: Number(raw.totals?.promptTokens) || 0,
          completionTokens: Number(raw.totals?.completionTokens) || 0,
          costYuan: Number(raw.totals?.costYuan) || 0,
        },
        byDay: raw.byDay && typeof raw.byDay === 'object' ? raw.byDay : {},
        byMonth: raw.byMonth && typeof raw.byMonth === 'object' ? raw.byMonth : {},
        byModule: raw.byModule && typeof raw.byModule === 'object' ? raw.byModule : {},
        logs: Array.isArray(raw.logs) ? raw.logs.slice(0, MAX_LOGS) : [],
      };
    }
  } catch { /* 隐私模式回退空状态 */ }
  return {
    budgetTokens: DEFAULT_BUDGET_TOKENS,
    totals: { calls: 0, okCalls: 0, promptTokens: 0, completionTokens: 0, costYuan: 0 },
    byDay: {},
    byMonth: {},
    byModule: {},
    logs: [],
  };
}

function saveState(st) {
  try {
    // 仅保留近 45 天和近 12 个月聚合，防 localStorage 膨胀
    const days = Object.keys(st.byDay).sort().slice(-45);
    const nextDay = {};
    for (const k of days) nextDay[k] = st.byDay[k];
    st.byDay = nextDay;
    const months = Object.keys(st.byMonth).sort().slice(-12);
    const nextMonth = {};
    for (const k of months) nextMonth[k] = st.byMonth[k];
    st.byMonth = nextMonth;
    st.logs = st.logs.slice(0, MAX_LOGS);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
  } catch { /* 存储不可用时静默忽略 */ }
}

const listeners = new Set();
function notify() {
  for (const fn of listeners) {
    try { fn(); } catch { /* 忽略单个订阅者报错 */ }
  }
}

export function subscribeApiUsage(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function recordApiUsage(entry) {
  const st = loadState();
  const dk = todayKey();
  const mk = monthKey();
  const mod = entry.module || '其他';
  const pt = Math.max(0, Math.round(Number(entry.promptTokens) || 0));
  const ct = Math.max(0, Math.round(Number(entry.completionTokens) || 0));
  const tt = Math.max(pt + ct, Math.round(Number(entry.totalTokens) || 0));
  const cost = estimateCostYuan(entry.model, pt, ct);

  st.totals.calls += 1;
  if (entry.ok) st.totals.okCalls += 1;
  st.totals.promptTokens += pt;
  st.totals.completionTokens += ct;
  st.totals.costYuan += cost;

  const bump = (bucket) => {
    bucket.calls = (bucket.calls || 0) + 1;
    bucket.tokens = (bucket.tokens || 0) + tt;
    bucket.promptTokens = (bucket.promptTokens || 0) + pt;
    bucket.completionTokens = (bucket.completionTokens || 0) + ct;
    bucket.costYuan = (bucket.costYuan || 0) + cost;
  };
  st.byDay[dk] = st.byDay[dk] || {};
  bump(st.byDay[dk]);
  st.byMonth[mk] = st.byMonth[mk] || {};
  bump(st.byMonth[mk]);
  st.byModule[mod] = st.byModule[mod] || {};
  bump(st.byModule[mod]);

  st.logs.unshift({
    ts: Date.now(),
    module: mod,
    model: String(entry.model || '默认模型').slice(0, 48),
    promptTokens: pt,
    completionTokens: ct,
    totalTokens: tt,
    estimated: !!entry.estimated,
    latencyMs: Math.max(0, Math.round(Number(entry.latencyMs) || 0)),
    ok: !!entry.ok,
  });
  saveState(st);
  notify();
}

export function getApiUsageSnapshot() {
  const st = loadState();
  const dk = todayKey();
  const mk = monthKey();
  const today = st.byDay[dk] || { calls: 0, tokens: 0, promptTokens: 0, completionTokens: 0, costYuan: 0 };
  const month = st.byMonth[mk] || { calls: 0, tokens: 0, promptTokens: 0, completionTokens: 0, costYuan: 0 };
  return { ...st, today, month, totalTokens: st.totals.promptTokens + st.totals.completionTokens };
}

export function setMonthlyTokenBudget(tokens) {
  const n = Math.max(10000, Math.min(100000000, Math.round(Number(tokens) || DEFAULT_BUDGET_TOKENS)));
  const st = loadState();
  st.budgetTokens = n;
  saveState(st);
  notify();
  return n;
}

export function clearApiUsage() {
  const st = loadState();
  saveState({
    budgetTokens: st.budgetTokens,
    totals: { calls: 0, okCalls: 0, promptTokens: 0, completionTokens: 0, costYuan: 0 },
    byDay: {},
    byMonth: {},
    byModule: {},
    logs: [],
  });
  notify();
}

function matchModule(urlStr) {
  try {
    const u = new URL(urlStr, window.location.origin);
    if (u.origin !== window.location.origin) return null;
    for (const [re, name] of ROUTE_META) {
      if (re.test(u.pathname)) return name;
    }
  } catch { /* 非法 URL 忽略 */ }
  return null;
}

function extractReqInfo(init) {
  if (!init || typeof init.body !== 'string') return { model: '', promptEst: 0, hasLlm: false };
  try {
    const body = JSON.parse(init.body);
    const llm = body.llm || body.llmConfig || body.modelConfig || null;
    const model = llm?.model || body.model || '';
    // 不把 base64 图片算进文本 token（图片按固定 ~400 tokens 估算）
    const clean = init.body.replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g, '[IMAGE]');
    const imgCount = (init.body.match(/data:image\//g) || []).length;
    return {
      model,
      promptEst: estimateTokensFromText(clean) + imgCount * 400,
      hasLlm: !!(llm?.apiKey || llm?.baseUrl || model),
    };
  } catch {
    return { model: '', promptEst: estimateTokensFromText(init.body), hasLlm: false };
  }
}

let installed = false;
export function installApiUsageTracker() {
  if (installed || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  installed = true;
  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : (input?.url || '');
    const mod = matchModule(urlStr);
    if (!mod) return origFetch(input, init);

    const t0 = performance.now();
    const reqInfo = extractReqInfo(init);
    try {
      const res = await origFetch(input, init);
      const latencyMs = performance.now() - t0;
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('application/json')) {
        res.clone().json().then((data) => {
          // /api/chat 直连模式（未走模型）不计入 AI 额度
          if (mod === '一手检索' && data?.mode === 'direct' && !reqInfo.hasLlm) return;
          const u = data?.usage || data?.meta?.usage || null;
          if (u && (u.total_tokens || u.prompt_tokens || u.completion_tokens)) {
            recordApiUsage({
              module: mod,
              model: data?.model || reqInfo.model || '当前模型',
              promptTokens: u.prompt_tokens || 0,
              completionTokens: u.completion_tokens || 0,
              totalTokens: u.total_tokens || (u.prompt_tokens || 0) + (u.completion_tokens || 0),
              estimated: false,
              latencyMs,
              ok: res.ok,
            });
          } else {
            const compEst = estimateTokensFromText(JSON.stringify(data || '').slice(0, 12000));
            recordApiUsage({
              module: mod,
              model: data?.model || reqInfo.model || '当前模型',
              promptTokens: reqInfo.promptEst,
              completionTokens: res.ok ? compEst : 0,
              estimated: true,
              latencyMs,
              ok: res.ok,
            });
          }
        }).catch(() => {});
      } else if (ct.includes('text/event-stream')) {
        // SSE 流式输出：按实际流字节数估算 completion tokens，不干扰主响应流
        let chars = 0;
        const clone = res.clone();
        if (clone.body) {
          const reader = clone.body.getReader();
          const dec = new TextDecoder();
          (async () => {
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                chars += dec.decode(value, { stream: true }).length;
              }
            } catch { /* 中断流也按已收字节统计 */ }
            recordApiUsage({
              module: mod,
              model: reqInfo.model || '当前模型',
              promptTokens: reqInfo.promptEst,
              completionTokens: Math.round(chars * 0.35),
              estimated: true,
              latencyMs: performance.now() - t0,
              ok: res.ok,
            });
          })();
        }
      }
      return res;
    } catch (err) {
      recordApiUsage({
        module: mod,
        model: reqInfo.model || '当前模型',
        promptTokens: reqInfo.promptEst,
        completionTokens: 0,
        estimated: true,
        latencyMs: performance.now() - t0,
        ok: false,
      });
      throw err;
    }
  };
}

function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'k';
  return String(v);
}

function fmtTime(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function renderApiUsagePanel(container) {
  if (!container) return;
  const snap = getApiUsageSnapshot();
  const pct = Math.min(100, Math.round((snap.month.tokens / Math.max(1, snap.budgetTokens)) * 100));
  const tone = pct >= 100 ? 'bad' : pct >= 80 ? 'warn' : 'ok';

  container.textContent = '';

  const head = el('div', undefined, 'bk-head');
  head.append(
    el('span', 'API 用量与额度看板'),
    el('span', `本月 ${pct}% · 本机统计`, 'bk-safe' + (tone === 'bad' ? ' err' : tone === 'warn' ? ' warn' : '')),
  );
  container.appendChild(head);

  if (snap.totals.calls === 0) {
    const empty = el('div', undefined, 'usage-empty');
    empty.append(
      el('strong', '尚未产生 AI 模型调用'),
      el('p', '在任意模块使用 AI 对话、核查、解析、作文批改或点击「测试连接」后，这里会自动统计今日/本月 Token 消耗、分模块占比与预算进度。'),
    );
    container.appendChild(empty);
  } else {
    const grid = el('div', undefined, 'usage-grid');
    const tile = (label, value, sub) => {
      const box = el('div', undefined, 'usage-tile');
      box.append(el('span', label, 'usage-lbl'), el('strong', value, 'usage-val'), el('span', sub, 'usage-sub'));
      return box;
    };
    grid.append(
      tile('今日调用', `${snap.today.calls} 次`, `今日 ${fmtTokens(snap.today.tokens)} tokens`),
      tile('本月已用', fmtTokens(snap.month.tokens), `预算 ${fmtTokens(snap.budgetTokens)}`),
      tile('累计 Tokens', fmtTokens(snap.totalTokens), `入 ${fmtTokens(snap.totals.promptTokens)} · 出 ${fmtTokens(snap.totals.completionTokens)}`),
      tile('估算参考费', `¥${snap.totals.costYuan.toFixed(3)}`, `累计 ${snap.totals.calls} 次`),
    );
    container.appendChild(grid);
  }

  const barWrap = el('div', undefined, 'usage-budget');
  const track = el('div', undefined, 'usage-track');
  const fill = el('div', undefined, `usage-fill ${tone}`);
  fill.style.width = `${pct}%`;
  track.appendChild(fill);

  const budgetRow = el('div', undefined, 'usage-budget-row');
  const lbl = el('label', '月度额度预警阈值（Tokens）');
  const inp = el('input', undefined, 'usage-budget-inp');
  inp.type = 'number';
  inp.min = '10000';
  inp.step = '50000';
  inp.value = String(snap.budgetTokens);
  inp.addEventListener('change', () => {
    setMonthlyTokenBudget(inp.value);
    renderApiUsagePanel(container);
  });
  const resetBtn = el('button', '清空统计', 'm-btn');
  resetBtn.type = 'button';
  resetBtn.addEventListener('click', () => {
    clearApiUsage();
    renderApiUsagePanel(container);
  });
  budgetRow.append(lbl, inp, resetBtn);
  barWrap.append(track, budgetRow);
  container.appendChild(barWrap);

  const mods = Object.entries(snap.byModule).sort((a, b) => (b[1].tokens || 0) - (a[1].tokens || 0));
  if (mods.length) {
    const modBox = el('div', undefined, 'usage-mods');
    const maxTok = Math.max(1, ...mods.map(([, v]) => v.tokens || 0));
    for (const [name, info] of mods) {
      const row = el('div', undefined, 'usage-mod-row');
      const bar = el('span', undefined, 'usage-mod-bar');
      const f = el('i');
      f.style.width = `${Math.max(4, Math.round(((info.tokens || 0) / maxTok) * 100))}%`;
      bar.appendChild(f);
      row.append(
        el('span', name, 'usage-mod-name'),
        bar,
        el('span', `${info.calls} 次 · ${fmtTokens(info.tokens)}`, 'usage-mod-val'),
      );
      modBox.appendChild(row);
    }
    container.appendChild(modBox);
  }

  if (snap.logs.length) {
    const det = el('details', undefined, 'usage-logs');
    det.appendChild(el('summary', `最近调用明细（近 ${Math.min(10, snap.logs.length)} 次）`));
    const list = el('div', undefined, 'usage-log-list');
    for (const item of snap.logs.slice(0, 10)) {
      const row = el('div', undefined, 'usage-log-row' + (item.ok ? '' : ' fail'));
      row.append(
        el('span', fmtTime(item.ts), 'usage-log-time'),
        el('span', item.module, 'usage-log-mod'),
        el('span', item.model, 'usage-log-model'),
        el('span', `${item.estimated ? '~' : ''}${fmtTokens(item.totalTokens)} tok · ${item.latencyMs}ms`, 'usage-log-num'),
      );
      list.appendChild(row);
    }
    det.appendChild(list);
    container.appendChild(det);
  }

  container.appendChild(el('p', '说明：响应含厂商 usage 字段时记录精确 Token，流式接口按字数估算（带 ~ 前缀）；估算参考费仅作额度预警，实际账单以模型厂商控制台为准。', 'bk-hint'));
}
