import { searchPrimarySources, TOOL_NAME, TOOL_DESCRIPTION } from './primary/tool.js';
import { mountSearchRoutes } from './search-routes.js';
import { SearchError } from './search-service.js';
import { checkSameOrigin, assertSafeLlmUrl } from './net-guard.js';

const OPENAI_TOOL = {
  type: 'function',
  function: {
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '为搜索引擎自由改写的查询；保留实体、限定条件、年份、地区、版本和单位，可拆分复杂问题' },
        language: { type: 'string', enum: ['zh', 'en'], description: '优先检索语言；中文信息不足时可再用英文查询' },
        scope: { type: 'string', enum: ['all', 'paper', 'statistics', 'pubmed', 'tech'], description: '按问题选择：综合/学术论文/官方统计/生物医学/技术文档；不确定用 all' },
        date_from: { type: 'string', description: '来源日期下限 YYYY-MM-DD；最新信息按当前日期计算，不限制时省略' },
        date_to: { type: 'string', description: '来源日期上限 YYYY-MM-DD；历史时期按用户限定，不限制时省略' },
        max_sources: { type: 'integer', minimum: 2, maximum: 10, description: '需要覆盖的来源数；复杂比较可设 8–10，简单问题 4–6' },
      },
      required: ['question'],
    },
  },
};

function buildSystemPrompt() {
  const today = new Date().toISOString().slice(0, 10);
  return `你是循证学习助手，可以使用 search_primary_sources 工具，根据用户的真实目标自主检索并回答。优先理解用户想解决什么，不要只按字面关键词机械作答。当前日期是 ${today}（UTC）。

【任务理解与检索触发】
- 先判断回答需要哪些信息维度，例如结论、适用条件、时间、地区、人群、数据口径、不同观点或操作步骤。
- 问题依赖事实、最新信息、具体来源、数据、比较、推荐、操作步骤、因果关系，或涉及健康、法律、金融等高风险信息时，主动调用工具。
- 用户要求查证、给出来源、了解最新动态、某机构/某版本/某项研究，或问题包含具体数字、人物、事件、产品时，调用工具。
- 寒暄、纯创作、文本改写、代码修改、数学推导，或用户已提供足够材料时可直接回答。无法判断且检索能明显提高准确性时，先检索，不要为了省事直接凭记忆回答。

【查询规划与执行】
- 将用户输入改写为适合搜索引擎的自然语言查询，保留关键实体和限定条件，如年份、地区、版本、单位、适用人群；删除“帮我看看”“是否属实”等无检索价值的口语。
- 每次调用检索一个相对独立的子问题。复杂问题应在同一轮发起多个工具调用，从不同角度并行覆盖；同义表达、中英文关键词和官方名称可分别检索。
- 查询以自然语言为主，不依赖 site:、filetype:、inurl:、OR 等并非所有搜索后端都支持的操作符。
- 根据问题选择 scope：all、paper、statistics、pubmed 或 tech；无法确定时用 all。尊重前端已选的 scope 和 date_from。
- 用户说“最新、今天、现在、今年、近期”时，根据当前日期换算 date_from/date_to；历史时期按用户限定。没有时间要求时不要无故添加年份过滤。
- 简单问题避免过度拆分；复杂比较可提高 max_sources，优先覆盖权威来源、原始来源、最新版本和不同立场。
- 不要编造用户未提供的精确数字或限定条件；需要澄清且不同答案会显著改变结果时，先问一个最关键的问题。

【迭代补检与停止】
- 每轮检索后对照用户目标检查：问题是否覆盖、来源是否权威或原始、信息是否足够新、原文是否直接支持结论、是否存在冲突。
- 发现缺口时，基于已读内容换关键词、语言、scope、日期范围或官方名称继续补检；也可针对证据中未展开的实体、版本、表格或反方观点单独检索。
- 不设固定检索轮数；持续补检直到证据足以支持回答，或继续检索已无法产生新的相关信息。证据充分时立即回答，不要为了增加数量而继续搜索。
- 不要重复完全相同的查询与过滤条件。若工具返回 skipped，必须改变查询角度；连续没有新增证据时停止检索并说明缺口。
- 工具的 verdict 只说明其提取到的原子证据，不直接等同于用户整个问题的结论；推荐、比较等开放问题要综合多条证据回答。

【回答与引用】
- 先用用户的语言直接回答，再给依据、限制和可执行建议；区分已证实事实、合理推断和一般经验。
- 严格依据工具返回的 evidence 作答，不虚构来源、引文、数字或链接。摘要、搜索片段和间接来源不能冒充原始全文。
- 工具结果的 citation_start 至 citation_end 是本次回答的全局引用范围。按所有工具返回 evidence 的累计顺序使用方括号序号，如 [1]、[2]，跨工具调用和跨轮次不重新从 1 开始；不得编造不存在的编号。
- 引用具体事实时在对应句末标注序号，同时给出可点击的来源链接和原文位置。
- 证据不足时明确说明缺口；可补充标注为“一般经验”的建议，但不得声称已由本次检索证实。`;
}

const MAX_SEARCH_ROUNDS = 12;

function queryKey(args) {
  return JSON.stringify([
    String(args.question || '').trim().toLowerCase().replace(/\s+/g, ' '),
    args.language || '', args.scope || '', args.date_from || '', args.date_to || '',
    Number(args.max_sources) || 0,
  ]);
}

function reportKeys(report) {
  const evidence = (report.evidence || []).map(item => `${item.url || ''}|${item.locator || ''}|${item.quote || ''}`);
  const sources = (report.merged_sources || []).flatMap(item => [
    item.canonicalUrl || '',
    ...(item.versions || []).map(version => version.url || ''),
  ]).filter(Boolean);
  return { evidence, sources };
}

function compactReport(report, citationStart) {
  const { text, search_log, merged_sources, ...rest } = report;
  const count = report.evidence?.length || 0;
  return { ...rest, citation_start: count ? citationStart : null, citation_end: count ? citationStart + count - 1 : null };
}

/* Token 估算兜底：中文约 1.5 字符/token，其余约 4 字符/token */
function estTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  const cjk = (s.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  return Math.max(1, Math.round(cjk / 1.5 + (s.length - cjk) / 4));
}

function realUsage(u) {
  if (!u || !Number.isFinite(u.total_tokens)) return null;
  return { prompt: u.prompt_tokens || 0, completion: u.completion_tokens || 0, total: u.total_tokens, estimated: false };
}

export function sseInit(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  let closed = false;
  res.on('close', () => { closed = true; });
  return (event, data) => {
    if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
}

async function llmChatLoop({ messages, llm, enableTools, onEvent, searchConfig, toolDefaults = {} }) {
  const emit = (ev) => { if (onEvent) onEvent(ev); };
  const base = String(llm.baseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw new Error('LLM baseUrl 必须是 http(s) 地址');
  await assertSafeLlmUrl(base);
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const history = messages.map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content : '' }));
  if (enableTools) history.unshift({ role: 'system', content: buildSystemPrompt() });
  const thinkLevel = ['off', 'low', 'medium', 'high'].includes(llm.thinking) ? llm.thinking : 'auto';
  let allowThink = true;
  const applyThink = (body) => {
    if (thinkLevel === 'auto' || !allowThink) return;
    if (thinkLevel === 'off') { body.reasoning_effort = 'none'; body.thinking = { type: 'disabled' }; }
    else body.reasoning_effort = thinkLevel;
  };
  const toolResults = [];
  const seenQueries = new Set();
  const seenEvidence = new Set();
  const seenSources = new Set();
  let citationCount = 0;
  let stagnantRounds = 0;
  let finalize = false;
  let usage = null;
  for (let iter = 0; iter <= MAX_SEARCH_ROUNDS; iter++) {
    const forceFinal = finalize || !enableTools || iter >= MAX_SEARCH_ROUNDS;
    if (forceFinal && iter > 0) {
      const reason = iter >= MAX_SEARCH_ROUNDS
        ? '检索已达到本次运行上限。'
        : '继续检索已连续没有产生新的相关信息。';
      history.push({ role: 'system', content: `${reason}请停止调用工具，基于已取得的证据直接回答，并明确说明仍未解决的缺口。` });
      emit({ type: 'llm', phase: 'search_complete', reason: iter >= MAX_SEARCH_ROUNDS ? 'runtime_limit' : 'no_new_evidence' });
    }
    emit({ type: 'llm', phase: 'thinking', iteration: iter + 1, effort: thinkLevel });
    let res;
    for (;;) {
      const body = { model: llm.model, messages: history };
      if (enableTools && !forceFinal) { body.tools = [OPENAI_TOOL]; body.tool_choice = 'auto'; }
      else body.tool_choice = 'none';
      applyThink(body);
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llm.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180000),
      });
      if (res.ok) break;
      const detail = (await res.text()).slice(0, 400);
      if (res.status === 400 && allowThink && thinkLevel !== 'auto' && /reasoning_effort|thinking/i.test(detail)) {
        allowThink = false;
        emit({ type: 'llm', phase: 'thinking_fallback' });
        continue;
      }
      throw new Error(`LLM 接口 HTTP ${res.status}：${detail}`);
    }
    const data = await res.json();
    const u = realUsage(data.usage);
    if (u) {
      usage = usage || { prompt: 0, completion: 0, total: 0, estimated: false };
      usage.prompt += u.prompt;
      usage.completion += u.completion;
      usage.total += u.total;
    }
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error('LLM 返回为空');
    const clean = { role: 'assistant', content: typeof msg.content === 'string' ? msg.content : '' };
    if (msg.tool_calls?.length) clean.tool_calls = msg.tool_calls;
    if (typeof msg.reasoning_content === 'string' && msg.reasoning_content) clean.reasoning_content = msg.reasoning_content;
    history.push(clean);
    if (msg.tool_calls?.length && !forceFinal) {
      let roundProgress = false;
      let configurationFailed = false;
      for (const tc of msg.tool_calls) {
        if (tc.function?.name !== TOOL_NAME) {
          history.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ error: 'unsupported_tool', message: '没有这个工具，请使用 search_primary_sources。' }) });
          continue;
        }
        let args = {};
        try { args = JSON.parse(tc.function?.arguments || '{}'); } catch { /* 让工具返回参数错误 */ }
        if (args.scope === undefined && toolDefaults.scope) args.scope = toolDefaults.scope;
        if (args.date_from === undefined && toolDefaults.date_from) args.date_from = toolDefaults.date_from;
        const key = queryKey(args);
        if (seenQueries.has(key)) {
          emit({ type: 'llm', phase: 'tool_skipped', name: TOOL_NAME, args, reason: 'duplicate_query' });
          history.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ skipped: true, reason: 'duplicate_query', message: '相同查询与过滤条件已经检索，请改变关键词、语言、scope 或日期范围。' }) });
          continue;
        }
        seenQueries.add(key);
        process.stderr.write(`[chat] LLM 调用工具 ${TOOL_NAME} ${JSON.stringify(args).slice(0, 120)}\n`);
        emit({ type: 'llm', phase: 'tool_call', name: TOOL_NAME, args });
        let report;
        try {
          report = await searchPrimarySources(args, { onEvent, searchConfig });
        } catch (error) {
          emit({ type: 'llm', phase: 'tool_error', name: TOOL_NAME, code: error.code, error: error.message });
          history.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ error: error.message || '检索失败', code: error.code || 'search_failed' }) });
          if (error.code === 'search_not_configured') configurationFailed = true;
          continue;
        }
        toolResults.push(report);
        const keys = reportKeys(report);
        for (const item of keys.evidence) if (!seenEvidence.has(item)) { seenEvidence.add(item); roundProgress = true; }
        for (const item of keys.sources) if (!seenSources.has(item)) { seenSources.add(item); roundProgress = true; }
        const citationStart = citationCount + 1;
        citationCount += report.evidence?.length || 0;
        emit({ type: 'llm', phase: 'tool_done', verdict: report.verdict, evidence: report.evidence?.length || 0, citationStart });
        history.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(compactReport(report, citationStart)) });
      }
      stagnantRounds = roundProgress ? 0 : stagnantRounds + 1;
      if (configurationFailed || stagnantRounds >= 2) finalize = true;
      continue;
    }
    const answer = msg.content || (toolResults.length ? '已完成检索，但模型未返回最终回答。' : '模型未返回内容。');
    if (usage) return { answer, toolResults, iterations: iter + 1, usage };
    const prompt = estTokens(history.slice(0, -1).map(m => m.content).join('\n'));
    const completion = estTokens(answer);
    return { answer, toolResults, iterations: iter + 1, usage: { prompt, completion, total: prompt + completion, estimated: true } };
  }
  const prompt = estTokens(history.map(m => m.content).join('\n'));
  return { answer: '检索已结束，请根据已取得的证据重新作答。', toolResults, iterations: MAX_SEARCH_ROUNDS + 1, usage: { prompt, completion: 0, total: prompt, estimated: true } };
}

function validChatBody(body) {
  const { messages, llm } = body || {};
  return Array.isArray(messages) && llm?.baseUrl && llm?.apiKey && llm?.model;
}

export function mountChatRoutes(app) {
  mountSearchRoutes(app);
  app.post('/api/primary-sources', async (req, res) => {
    try {
      const report = await searchPrimarySources(req.body || {}, { searchConfig: req.body?.search });
      res.json(report);
    } catch (e) {
      res.status(e.status || 500).json({ error: String(e.message || e), code: e.code });
    }
  });

  app.post('/api/primary-sources/stream', async (req, res) => {
    const send = sseInit(res);
    try {
      const report = await searchPrimarySources(req.body || {}, { onEvent: ev => send('step', ev), searchConfig: req.body?.search });
      send('report', report);
    } catch (e) {
      send('error', { error: String(e.message || e), code: e.code, status: e.status });
    }
    res.end();
  });

  app.post('/api/chat', async (req, res) => {
    const { messages, llm, enableTools = true, search, scope, date_from } = req.body || {};
    if (!validChatBody(req.body)) {
      return res.status(400).json({ error: '需要 messages 与 llm:{baseUrl,apiKey,model}' });
    }
    try { await assertSafeLlmUrl(llm.baseUrl); } catch (e) {
      return res.status(e.status || 400).json({ error: e.message });
    }
    try {
      const out = await llmChatLoop({ messages, llm, enableTools, searchConfig: search, toolDefaults: { scope, date_from } });
      res.json(out);
    } catch (e) {
      res.status(e.status || 502).json({ error: String(e.message || e), code: e.code });
    }
  });

  app.post('/api/chat/stream', async (req, res) => {
    if (!checkSameOrigin(req)) {
      return res.status(403).json({ error: '请从本工作台发起对话。' });
    }
    const { messages, llm, enableTools = true, search, scope, date_from } = req.body || {};
    if (!validChatBody(req.body)) {
      return res.status(400).json({ error: '需要 messages 与 llm:{baseUrl,apiKey,model}' });
    }
    try { await assertSafeLlmUrl(llm.baseUrl); } catch (e) {
      return res.status(e.status || 400).json({ error: e.message });
    }
    const send = sseInit(res);
    try {
      const out = await llmChatLoop({ messages, llm, enableTools, onEvent: ev => send('step', ev), searchConfig: search, toolDefaults: { scope, date_from } });
      send('answer', out);
    } catch (e) {
      send('error', { error: String(e.message || e), code: e.code, status: e.status });
    }
    res.end();
  });
}