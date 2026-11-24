import { searchPrimarySources, TOOL_NAME, TOOL_DESCRIPTION } from './primary/tool.js';

const OPENAI_TOOL = {
  type: 'function',
  function: {
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '自然语言问题或待核实的说法' },
        language: { type: 'string', enum: ['zh', 'en'], description: '优先语言' },
        date_from: { type: 'string', description: '来源日期下限 YYYY-MM-DD' },
        date_to: { type: 'string', description: '来源日期上限 YYYY-MM-DD' },
        max_sources: { type: 'integer', minimum: 2, maximum: 10 },
      },
      required: ['question'],
    },
  },
};

const SYSTEM_PROMPT = '你是一个带「原始资料检索」工具（search_primary_sources）的助手。该工具用于核实具体说法与事实问题：统计数字、论文实验结果、法规条款、引语出处、技术文档版本等。仅当用户消息包含值得核实的具体内容时才调用工具；寒暄、无意义输入、纯创作或闲聊直接回答，不要调用工具，也不要自行编造宽泛查询。调用工具后严格依据返回的证据作答：引用原文时给出来源链接与位置；判定为未证实/部分证实时如实说明，不得把二手转述当作原始出处。';

function compactReport(r) {
  const { text, search_log, merged_sources, ...rest } = r;
  return rest;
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

async function llmChatLoop({ messages, llm, enableTools, onEvent, tavilyKey }) {
  const emit = (ev) => { if (onEvent) onEvent(ev); };
  const base = String(llm.baseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw new Error('LLM baseUrl 必须是 http(s) 地址');
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const history = messages.map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content : '' }));
  if (enableTools) history.unshift({ role: 'system', content: SYSTEM_PROMPT });
  const thinkLevel = ['off', 'low', 'medium', 'high'].includes(llm.thinking) ? llm.thinking : 'auto';
  let allowThink = true;
  const applyThink = (body) => {
    if (thinkLevel === 'auto' || !allowThink) return;
    if (thinkLevel === 'off') { body.reasoning_effort = 'none'; body.thinking = { type: 'disabled' }; }
    else body.reasoning_effort = thinkLevel;
  };
  const toolResults = [];
  for (let iter = 0; iter < 4; iter++) {
    emit({ type: 'llm', phase: 'thinking', iteration: iter + 1, effort: thinkLevel });
    let res;
    for (;;) {
      const body = { model: llm.model, messages: history };
      if (enableTools) { body.tools = [OPENAI_TOOL]; body.tool_choice = 'auto'; }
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
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error('LLM 返回为空');
    // 推理模型的 reasoning_content/content 可能为 null，部分网关拒收 null，回传前按白名单清洗
    const clean = { role: 'assistant', content: typeof msg.content === 'string' ? msg.content : '' };
    if (msg.tool_calls?.length) clean.tool_calls = msg.tool_calls;
    if (typeof msg.reasoning_content === 'string' && msg.reasoning_content) clean.reasoning_content = msg.reasoning_content;
    history.push(clean);
    if (msg.tool_calls?.length) {
      for (const tc of msg.tool_calls) {
        let args = {};
        try { args = JSON.parse(tc.function?.arguments || '{}'); } catch { /* keep empty */ }
        process.stderr.write(`[chat] LLM 调用工具 ${tc.function?.name} ${JSON.stringify(args).slice(0, 120)}\n`);
        emit({ type: 'llm', phase: 'tool_call', name: tc.function?.name, args });
        const report = await searchPrimarySources(args, { onEvent, tavilyKey });
        toolResults.push(report);
        emit({ type: 'llm', phase: 'tool_done', verdict: report.verdict, evidence: report.evidence?.length || 0 });
        history.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(compactReport(report)) });
      }
      continue;
    }
    return { answer: msg.content || '', toolResults, iterations: iter + 1 };
  }
  return { answer: '（工具调用轮数达到上限，请简化问题重试）', toolResults, iterations: 4 };
}

function validChatBody(body) {
  const { messages, llm } = body || {};
  return Array.isArray(messages) && llm?.baseUrl && llm?.apiKey && llm?.model;
}

export function mountChatRoutes(app) {
  app.post('/api/primary-sources', async (req, res) => {
    try {
      const report = await searchPrimarySources(req.body || {}, { tavilyKey: req.body?.tavilyKey });
      res.json(report);
    } catch (e) {
      res.status(500).json({ error: String(e.message || e) });
    }
  });

  app.post('/api/primary-sources/stream', async (req, res) => {
    const send = sseInit(res);
    try {
      const report = await searchPrimarySources(req.body || {}, { onEvent: ev => send('step', ev), tavilyKey: req.body?.tavilyKey });
      send('report', report);
    } catch (e) {
      send('error', { error: String(e.message || e) });
    }
    res.end();
  });

  app.post('/api/chat', async (req, res) => {
    const { messages, llm, enableTools = true, tavilyKey } = req.body || {};
    if (!validChatBody(req.body)) {
      return res.status(400).json({ error: '需要 messages 与 llm:{baseUrl,apiKey,model}' });
    }
    try {
      const out = await llmChatLoop({ messages, llm, enableTools, tavilyKey });
      res.json(out);
    } catch (e) {
      res.status(502).json({ error: String(e.message || e) });
    }
  });

  app.post('/api/chat/stream', async (req, res) => {
    const { messages, llm, enableTools = true, tavilyKey } = req.body || {};
    if (!validChatBody(req.body)) {
      return res.status(400).json({ error: '需要 messages 与 llm:{baseUrl,apiKey,model}' });
    }
    const send = sseInit(res);
    try {
      const out = await llmChatLoop({ messages, llm, enableTools, onEvent: ev => send('step', ev), tavilyKey });
      send('answer', out);
    } catch (e) {
      send('error', { error: String(e.message || e) });
    }
    res.end();
  });
}