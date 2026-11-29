import { SearchError, normalizeSearchConfig, searchWithProviders, testSearchProvider } from './shared/search.js';
import { searchPrimarySourcesLite } from './shared/evidence.js';
import { validatePublicUrl } from './shared/http.js';
import { applyThinkingBudget, classifyCompletionChoice, shouldRetryWithoutThinking } from './shared/llm-compat.js';

const TOOL_NAME = 'search_primary_sources';
const TOOL_DESCRIPTION = '根据用户问题自主检索公开论文、政府统计、法规、新闻出处、技术文档与网页，读取允许访问的 HTML 原文，返回带链接、位置和访问状态的证据报告；适用于事实核查、最新动态、比较、推荐与开放问题。';
const TOOL_SCHEMA = {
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
- 遇到中文学术或论文检索，必须先提炼核心专业术语并生成英文学术检索词，使用 language: 'en'、scope: 'paper' 检索 OpenAlex、arXiv、PubMed；禁止把中文长口语直接当作英文论文查询。
- 遇到「今日金价是80吗」这类口径不全的数值核对，先查主流市场实时报价；回答既要说明缺少品种、单位或市场而无法严格对照，也要给出查到的真实参考报价和来源链接，不得把参考报价说成对输入数值的证实。
- 用户说“最新、今天、现在、今年、近期”时，根据当前日期换算 date_from/date_to；历史时期按用户限定。没有时间要求时不要无故添加年份过滤。
- 简单问题避免过度拆分；复杂比较可提高 max_sources，优先覆盖权威来源、原始来源、最新版本和不同立场。
- 不要编造用户未提供的精确数字或限定条件；需要澄清且不同答案会显著改变结果时，先问一个最关键的问题。

【迭代补检与停止】
- 每轮检索后对照用户目标检查：问题是否覆盖、来源是否权威或原始、信息是否足够新、原文是否直接支持结论、是否存在冲突。
- 首轮结果偏题或全部为二手来源时，主动换更精准的专业术语、英文关键词或官方名称补检 1–2 轮，不要重复原查询。
- 发现缺口时，基于已读内容换关键词、语言、scope、日期范围或官方名称继续补检；也可针对证据中未展开的实体、版本、表格或反方观点单独检索。
- 不设固定检索轮数；持续补检直到证据足以支持回答，或继续检索已无法产生新的相关信息。证据充分时立即回答，不要为了增加数量而继续搜索。
- 不要重复完全相同的查询与过滤条件。若工具返回 skipped，必须改变查询角度；连续没有新增证据时停止检索并说明缺口。
- 工具的 verdict 只说明其提取到的原子证据，不直接等同于用户整个问题的结论；推荐、比较等开放问题要综合多条证据回答。

【回答与引用】
- 先用用户的语言直接回答，再给依据、限制和可执行建议；区分已证实事实、合理推断和一般经验。
- 严格依据工具返回的 evidence 作答，不虚构来源、引文、数字或链接。摘要、搜索片段和间接来源不能冒充原始全文。
- 工具结果的 citation_start 至 citation_end 是本次回答的全局引用范围。按所有工具返回 evidence 的累计顺序使用方括号序号，如 [1]、[2]，跨工具调用和跨轮次不重新从 1 开始；不得编造不存在的编号。
- 引用具体事实时在对应句末标注序号，同时给出可点击的来源链接和原文位置。
- 证据不足时明确说明缺口；可补充标注为“一般经验”的建议，但不得声称已由本次检索证实。
- 最终回答必须严格区分三种状态并明确写出：「未查证（仅模型既有知识）」「查过但未找到一手原文」「已从一手原文核实」；不得混用。`;
}
const TOOL_SCOPES = ['all', 'paper', 'statistics', 'pubmed', 'tech'];

export function needsPrimaryVerification(userText) {
  const text = String(userText || '').trim();
  if (!text) return false;
  if (/查证|核查|核实|验证|来源|出处|引文|参考文献|\bverify\b|\bsource\b|\bcitation\b/i.test(text)) return true;
  if (/^(?:你好|您好|嗨|早上好|晚上好|谢谢|辛苦了)[！!。.\s]*$/.test(text)) return false;
  if (/^(?:请)?(?:帮我)?(?:改写|润色|翻译|扩写|缩写|总结这|修改.{0,20}代码|写.{0,20}代码|实现.{0,20}函数)/.test(text)) return false;
  if (/^(?:计算|求解|证明|推导|化简)(?:\s|：|:)/.test(text) || /^[\d\s+\-*/^().=]+$/.test(text)) return false;
  return /最新|最新进展|最新动态|今天|今日|当前|现在|实时|天气|近期|目前|发布|论文|文献|paper|study|research|价格|报价|汇率|股价|金价|统计|数据|数值|版本|更新|release|price|quote|rate|statistics|version|update|是否|能否|是不是|对吗|属实|真的|机构|公司|产品|政策|法规|新闻|事件|\b(?:is|are|does|did|can)\b/i.test(text);
}

export function validateToolArguments(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(args))) return 'arguments 必须是普通非 null 对象';
  if (typeof args.question !== 'string' || !args.question.trim()) return 'question 必须是非空字符串';
  if (args.language !== undefined && !['zh', 'en'].includes(args.language)) return 'language 若传入必须是 zh 或 en';
  if (args.scope !== undefined && !TOOL_SCOPES.includes(args.scope)) return `scope 若传入必须是 ${TOOL_SCOPES.join('|')} 之一`;
  for (const field of ['date_from', 'date_to']) {
    if (args[field] === undefined) continue;
    const value = args[field];
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return `${field} 若传入必须是 YYYY-MM-DD 格式的字符串`;
    }
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return `${field} 必须是真实存在的日期，格式 YYYY-MM-DD`;
  }
  return null;
}

export function parseToolArguments(raw) {
  let args;
  try { args = JSON.parse(raw || '{}'); }
  catch { return { args: null, error: 'arguments 必须是有效 JSON；question 必须是非空字符串' }; }
  return { args, error: validateToolArguments(args) };
}

export function applyToolDefaults(args, toolDefaults = {}) {
  if (toolDefaults.scope && toolDefaults.scope !== 'all' && TOOL_SCOPES.includes(toolDefaults.scope)) args.scope = toolDefaults.scope;
  const explicitDates = toolDefaults.date_constraint_source !== 'derived' && (toolDefaults.date_from || toolDefaults.date_to);
  if (explicitDates) {
    args.date_constraint_source = 'explicit';
    if (toolDefaults.date_from) args.date_from = toolDefaults.date_from;
    else delete args.date_from;
    if (toolDefaults.date_to) args.date_to = toolDefaults.date_to;
    else delete args.date_to;
  } else {
    if (args.date_from === undefined && toolDefaults.date_from) args.date_from = toolDefaults.date_from;
    if (args.date_to === undefined && toolDefaults.date_to) args.date_to = toolDefaults.date_to;
  }
  if (!explicitDates && toolDefaults.date_constraint_source) args.date_constraint_source = toolDefaults.date_constraint_source;
  return args;
}

const MAX_BODY = 128 * 1024;
const encoder = new TextEncoder();

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

function errorResponse(error) {
  if (error instanceof SearchError) return json({ ok: false, error: error.message, code: error.code }, error.status);
  return json({ ok: false, error: '服务暂时不可用，请稍后重试。', code: 'internal_error' }, 500);
}

function routePath(request) {
  const path = new URL(request.url).pathname;
  const index = path.indexOf('/api/');
  return index < 0 ? path : path.slice(index);
}

function sameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    const forwarded = request.headers.get('x-forwarded-host')?.split(',')[0].trim();
    return new URL(origin).host === (forwarded || request.headers.get('host') || new URL(request.url).host);
  } catch { return false; }
}

async function readBody(request) {
  const type = request.headers.get('content-type') || '';
  if (!type.includes('application/json')) throw new SearchError('invalid_request', '请求必须使用 JSON。', 400);
  const reader = request.body?.getReader();
  if (!reader) throw new SearchError('invalid_request', '请求体不能为空。', 400);
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) throw new SearchError('invalid_request', '请求体超过大小限制。', 413);
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally { reader.releaseLock(); }
  try { return JSON.parse(text); }
  catch { throw new SearchError('invalid_request', '请求体不是有效 JSON。', 400); }
}

function sseHeaders() {
  return { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' };
}

function estimateTokens(text) {
  const value = String(text || '');
  const cjk = (value.match(/[\u4e00-\u9fff]/g) || []).length;
  return Math.max(1, Math.round(cjk / 1.5 + (value.length - cjk) / 4));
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

async function chatStream(body, send) {
  const messages = Array.isArray(body.messages) ? body.messages.slice(-40).map(message => ({ role: message.role, content: typeof message.content === 'string' ? message.content.slice(0, 30000) : '' })) : [];
  const llm = body.llm || {};
  if (!messages.length || !llm.baseUrl || !llm.apiKey || !llm.model) throw new SearchError('invalid_llm_config', '需要 messages 与完整的 llm 模型配置。', 400);
  let base;
  try { base = await validatePublicUrl(String(llm.baseUrl)); }
  catch (error) { throw new SearchError('unsafe_llm_url', error.message, 400); }
  const endpoint = base.pathname.replace(/\/+$/, '').endsWith('/chat/completions') ? base.href : new URL('chat/completions', `${base.href.replace(/\/+$/, '')}/`).href;
  const history = [...messages];
  if (body.enableTools !== false) history.unshift({ role: 'system', content: buildSystemPrompt() });
  const thinking = ['off', 'low', 'medium', 'high'].includes(llm.thinking) ? llm.thinking : 'auto';
  let allowThinking = true;
  let usage = null;
  const search = normalizeSearchConfig(body.search);
  const toolDefaults = { scope: body.scope, date_from: body.date_from, date_to: body.date_to, date_constraint_source: body.date_constraint_source };
  const toolResults = [];
  const lastUserText = [...messages].reverse().find(message => message.role === 'user')?.content || '';
  const verificationRequired = body.enableTools !== false && needsPrimaryVerification(lastUserText);
  let toolCallCount = 0;
  let verificationPromptAdded = false;
  const seenQueries = new Set();
  const seenEvidence = new Set();
  const seenSources = new Set();
  let citationCount = 0;
  let stagnantRounds = 0;
  let finalize = false;
  for (let iteration = 0; iteration <= MAX_SEARCH_ROUNDS; iteration++) {
    const forceFinal = finalize || body.enableTools === false || iteration >= MAX_SEARCH_ROUNDS;
    if (forceFinal && iteration > 0) {
      const reason = iteration >= MAX_SEARCH_ROUNDS
        ? '检索已达到本次运行上限。'
        : '继续检索已连续没有产生新的相关信息。';
      history.push({ role: 'system', content: `${reason}请停止调用工具，基于已取得的证据直接回答，并明确说明仍未解决的缺口。` });
      send('step', { type: 'llm', phase: 'search_complete', reason: iteration >= MAX_SEARCH_ROUNDS ? 'runtime_limit' : 'no_new_evidence' });
    }
    send('step', { type: 'llm', phase: 'thinking', iteration: iteration + 1, effort: thinking });
    let response;
    let requestedToolChoice = body.enableTools !== false && !forceFinal
      ? (verificationRequired && iteration === 0 ? { type: 'function', function: { name: TOOL_NAME } } : 'auto')
      : 'none';
    const thinkingController = new AbortController();
    const thinkingTimer = setTimeout(() => thinkingController.abort(), 180000);
    let data;
    try {
      for (;;) {
        const requestBody = { model: String(llm.model).slice(0, 150), messages: history };
        if (body.enableTools !== false && !forceFinal) {
          requestBody.tools = [TOOL_SCHEMA];
          requestBody.tool_choice = requestedToolChoice;
        } else requestBody.tool_choice = 'none';
        if (allowThinking) applyThinkingBudget(requestBody, { model: llm.model, thinking, task: 'chat' });
        try {
          response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llm.apiKey}` }, body: JSON.stringify(requestBody), signal: thinkingController.signal, redirect: 'error' });
        } catch (error) {
          if (thinkingController.signal.aborted) throw new SearchError('llm_unavailable', '模型接口请求超时。', 502);
          throw new SearchError('llm_unavailable', '无法连接模型接口。', 502);
        }
        if (response.ok) break;
        const detail = (await response.text()).slice(0, 1000);
        if (allowThinking && shouldRetryWithoutThinking(response.status, detail, requestBody)) {
          allowThinking = false;
          send('step', { type: 'llm', phase: 'thinking_fallback' });
          continue;
        }
        if (response.status === 400 && (typeof requestBody.tool_choice === 'object' || requestBody.tool_choice === 'required') && /tool_choice|tool[_ ]choice|function name|unsupported.*(?:tool|function)|required/i.test(detail)) {
          const previous = requestBody.tool_choice;
          requestedToolChoice = previous === 'required' ? 'auto' : 'required';
          requestBody.tool_choice = requestedToolChoice;
          if (requestBody.tool_choice === 'auto' && !verificationPromptAdded) {
            history.push({ role: 'system', content: '必须先调用 search_primary_sources 工具进行联网核查，不能仅凭模型既有知识回答；如参数不确定，也请先发起检索。' });
            verificationPromptAdded = true;
          }
          send('step', { type: 'llm', phase: 'tool_choice_fallback', from: typeof previous === 'string' ? previous : 'named', to: requestBody.tool_choice });
          continue;
        }
        throw new SearchError('llm_http_error', `模型接口暂时拒绝请求（HTTP ${response.status}）。`, 502);
      }
      try { data = await response.json(); } catch {
        if (thinkingController.signal.aborted) throw new SearchError('llm_unavailable', '模型接口请求超时。', 502);
        throw new SearchError('llm_invalid_response', '模型接口未返回有效 JSON。', 502);
      }
    } finally {
      clearTimeout(thinkingTimer);
    }
    const choice = data.choices?.[0];
    const message = choice?.message;
    if (!message) throw new SearchError('llm_invalid_response', '模型接口未返回有效消息。', 502);
    if (Number.isFinite(data.usage?.total_tokens)) {
      usage ||= { prompt: 0, completion: 0, total: 0, estimated: false };
      usage.prompt += data.usage.prompt_tokens || 0;
      usage.completion += data.usage.completion_tokens || 0;
      usage.total += data.usage.total_tokens;
    }
    const clean = { role: 'assistant', content: typeof message.content === 'string' ? message.content : '' };
    if (message.tool_calls?.length) clean.tool_calls = message.tool_calls;
    if (typeof message.reasoning_content === 'string' && message.reasoning_content) clean.reasoning_content = message.reasoning_content;
    history.push(clean);
    if (message.tool_calls?.length && !forceFinal) {
      let roundProgress = false;
      let configurationFailed = false;
      for (const call of message.tool_calls) {
        if (call.function?.name !== TOOL_NAME) {
          history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ error: 'unsupported_tool', message: '没有这个工具，请使用 search_primary_sources。' }) });
          continue;
        }
        toolCallCount++;
        const parsed = parseToolArguments(call.function?.arguments);
        if (parsed.error) {
          const message = `${parsed.error}。请使用 { question: string, language?: 'zh'|'en', scope?: 'all'|'paper'|'statistics'|'pubmed'|'tech', date_from?: 'YYYY-MM-DD', date_to?: 'YYYY-MM-DD', max_sources?: 2..10 } 重新调用。`;
          send('step', { type: 'llm', phase: 'tool_error', name: TOOL_NAME, code: 'invalid_arguments', error: message });
          history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ error: 'invalid_arguments', message }) });
          continue;
        }
        const args = applyToolDefaults(parsed.args, toolDefaults);
        args.search = search;
        const key = queryKey(args);
        if (seenQueries.has(key)) {
          send('step', { type: 'llm', phase: 'tool_skipped', name: TOOL_NAME, args: { ...args, search: undefined }, reason: 'duplicate_query' });
          history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ skipped: true, reason: 'duplicate_query', message: '相同查询与过滤条件已经检索，请改变关键词、语言、scope 或日期范围。' }) });
          continue;
        }
        seenQueries.add(key);
        send('step', { type: 'llm', phase: 'tool_call', name: TOOL_NAME, args: { ...args, search: undefined } });
        let report;
        try {
          report = await searchPrimarySourcesLite(args, { onEvent: event => send('step', event) });
        } catch (error) {
          send('step', { type: 'llm', phase: 'tool_error', name: TOOL_NAME, code: error.code, error: error.message });
          history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ error: error.message || '检索失败', code: error.code || 'search_failed' }) });
          if (error.code === 'search_not_configured') configurationFailed = true;
          continue;
        }
        toolResults.push(report);
        const keys = reportKeys(report);
        for (const item of keys.evidence) if (!seenEvidence.has(item)) { seenEvidence.add(item); roundProgress = true; }
        for (const item of keys.sources) if (!seenSources.has(item)) { seenSources.add(item); roundProgress = true; }
        const citationStart = citationCount + 1;
        citationCount += report.evidence?.length || 0;
        send('step', { type: 'llm', phase: 'tool_done', verdict: report.verdict, evidence: report.evidence?.length || 0, citationStart });
        history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(compactReport(report, citationStart)) });
      }
      stagnantRounds = roundProgress ? 0 : stagnantRounds + 1;
      if (configurationFailed || stagnantRounds >= 2) finalize = true;
      continue;
    }
    if (verificationRequired && toolCallCount === 0 && iteration === 0 && !forceFinal) {
      history.push({ role: 'system', content: '本轮尚未调用 search_primary_sources。必须立即发起联网核查，不得仅凭既有知识回答这个查证问题。' });
      verificationPromptAdded = true;
      send('step', { type: 'llm', phase: 'verification_retry' });
      continue;
    }
    if (!message.tool_calls?.length || forceFinal) {
      const completion = classifyCompletionChoice(choice);
      if (!completion.ok) throw new SearchError(completion.code, completion.message, 502);
    }
    let answer = message.content || (toolResults.length ? '已完成检索，但模型未返回最终回答。' : '模型未返回内容。');
    if (verificationRequired && toolResults.length === 0) answer = '【未联网核查】本轮未成功调用检索工具，以下内容仅基于模型既有记忆，**未经一手原文核实**。\n\n' + answer;
    const verification = { verification_required: verificationRequired, verification_attempted: toolCallCount > 0, verification_performed: toolResults.length > 0 };
    if (!usage) {
      const prompt = estimateTokens(history.slice(0, -1).map(item => item.content).join('\n'));
      const completion = estimateTokens(answer);
      usage = { prompt, completion, total: prompt + completion, estimated: true };
    }
    return { answer, toolResults, iterations: iteration + 1, usage, ...verification };
  }
  return { answer: '检索已结束，请根据已取得的证据重新作答。', toolResults, iterations: MAX_SEARCH_ROUNDS + 1, usage };
}

async function handle(request) {
  if (!sameOrigin(request)) return json({ ok: false, error: '请从当前站点发起请求。', code: 'origin_denied' }, 403);
  const path = routePath(request);
  if (!['/api/health', '/api/search/test', '/api/search', '/api/primary-sources', '/api/chat', '/api/primary-sources/stream', '/api/chat/stream'].includes(path)) {
    return json({ ok: false, error: '未找到该接口。', code: 'not_found' }, 404);
  }
  if (path === '/api/health' && request.method === 'GET') return json({ ok: true, service: 'evidence-study-hub', runtime: 'qoder-function' });
  if (request.method !== 'POST' || path === '/api/health') return json({ ok: false, error: '该接口不支持此请求方法。', code: 'method_not_allowed' }, 405);
  if (path === '/api/search/test') {
    try {
      const body = await readBody(request);
      const result = await testSearchProvider(body.provider, body.config, { validateUrl: validatePublicUrl });
      return json(result);
    } catch (error) { return errorResponse(error); }
  }
  if (path === '/api/search') {
    try {
      const body = await readBody(request);
      const { results, errors } = await searchWithProviders(body.query || body.question, body.search, { limit: Number(body.limit) || 8, validateUrl: validatePublicUrl });
      return json({ ok: true, results, errors });
    } catch (error) { return errorResponse(error); }
  }
  if (path === '/api/primary-sources' || path === '/api/chat') {
    try {
      const body = await readBody(request);
      return json(path === '/api/chat' ? await chatStream(body, () => {}) : await searchPrimarySourcesLite(body));
    } catch (error) { return errorResponse(error); }
  }
  if (path === '/api/primary-sources/stream' || path === '/api/chat/stream') {
    let body;
    try { body = await readBody(request); }
    catch (error) { return errorResponse(error); }
    let closed = false;
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event, data) => {
          if (closed) return;
          try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); }
          catch { closed = true; }
        };
        try {
          if (path === '/api/chat/stream') send('answer', await chatStream(body, send));
          else send('report', await searchPrimarySourcesLite(body, { onEvent: event => send('step', event) }));
        } catch (error) {
          send('error', error instanceof SearchError ? { error: error.message, code: error.code, status: error.status } : { error: '服务暂时不可用，请稍后重试。', code: 'internal_error' });
        } finally {
          if (!closed) controller.close();
        }
      },
      cancel() { closed = true; },
    });
    return new Response(stream, { headers: sseHeaders() });
  }
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') Deno.serve(handle);

export { handle };
