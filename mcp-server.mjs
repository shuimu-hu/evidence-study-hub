#!/usr/bin/env node
// 标准 MCP Server（JSON-RPC 2.0 over stdio，零新增依赖）。
// 工具：search_primary_sources（一手检索）与 verify_claim（本地 BM25 证据召回 + 逐字校验）。
// 启动：node mcp-server.mjs（package.json: npm run mcp）。日志一律走 stderr，stdout 只输出协议消息。
import readline from 'node:readline';
import { searchPrimarySources } from './server/primary/tool.js';

const SERVER_INFO = { name: 'evidence-study-hub', version: '1.0.0' };
const PROTOCOL_VERSION = '2024-11-05';

const TOOLS = [
  {
    name: 'search_primary_sources',
    description: '原始资料检索：给定自然语言问题，检索公开论文、政府统计、法规、新闻出处、技术文档与 PubMed 文献的原始来源，实际打开原文并提取证据，返回判定（已证实/部分证实/未证实/来源冲突）、带位置与链接的逐字引文。',
    inputSchema: {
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
  {
    name: 'verify_claim',
    description: '本地断言核查（免网络、免 Key）：给定断言与原文段落，BM25 召回最相关证据句并做数字/引文逐字校验，返回带相关度分数的证据与本地判定提示。',
    inputSchema: {
      type: 'object',
      properties: {
        claim: { type: 'string', description: '待核查的断言' },
        paragraphs: {
          type: 'array',
          description: '原文段落数组；元素可为字符串或 {id, text}',
          items: {
            anyOf: [
              { type: 'string' },
              { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } }, required: ['text'] },
            ],
          },
        },
        top_k: { type: 'integer', minimum: 1, maximum: 10, description: '召回证据句数量，默认 5' },
      },
      required: ['claim', 'paragraphs'],
    },
  },
];

/* ---- 本地 BM25（与前端依据核查同构的免 Key 打分） ---- */
function tokenize(text) {
  const tokens = String(text).toLowerCase().match(/[a-z0-9]+/g) || [];
  const cjkRuns = String(text).match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) tokens.push(run);
    for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
  }
  return tokens;
}

function bm25Rank(claim, docs) {
  const query = [...new Set(tokenize(claim))];
  const tokenized = docs.map(d => tokenize(d.text));
  const N = tokenized.length;
  const avgdl = tokenized.reduce((s, d) => s + d.length, 0) / (N || 1);
  const df = new Map();
  for (const doc of tokenized) for (const t of new Set(doc)) df.set(t, (df.get(t) || 0) + 1);
  const k1 = 1.5, b = 0.75;
  return docs.map((doc, i) => {
    const tokens = tokenized[i];
    const tf = new Map();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    let score = 0;
    for (const t of query) {
      const f = tf.get(t) || 0;
      if (!f) continue;
      const n = df.get(t) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * tokens.length / (avgdl || 1)));
    }
    return { ...doc, score };
  }).sort((a, b2) => b2.score - a.score);
}

function verifyClaim({ claim, paragraphs, top_k = 5 }) {
  if (typeof claim !== 'string' || !claim.trim()) throw new Error('claim 不能为空');
  if (!Array.isArray(paragraphs) || !paragraphs.length) throw new Error('paragraphs 必须是非空数组');
  const sources = paragraphs.map((p, i) => typeof p === 'string'
    ? { id: `p${i + 1}`, text: p }
    : { id: String(p?.id || `p${i + 1}`), text: String(p?.text || '') }).filter(p => p.text.trim());
  if (!sources.length) throw new Error('paragraphs 中没有有效文本');
  const sentences = [];
  for (const p of sources) {
    const parts = p.text.split(/(?<=[。！？!?；;])|\r?\n+/).map(s => s.trim()).filter(Boolean);
    parts.forEach((quote, i) => sentences.push({ paragraphId: p.id, spanId: `${p.id}:${i + 1}`, text: quote }));
  }
  const ranked = bm25Rank(claim, sentences).slice(0, Math.min(10, Math.max(1, top_k)));
  const maxScore = ranked[0]?.score || 0;
  // 逐字校验：断言中的数字必须能在召回证据中逐字找到；引号内引文必须逐字包含
  const numbers = [...new Set(claim.match(/\d+(?:\.\d+)?/g) || [])];
  const quoted = [...claim.matchAll(/["“”「『]([^"“”「」『』]{4,120})["“”「」『』]/g)].map(m => m[1]);
  const allText = sources.map(p => p.text).join('\n');
  const recallText = ranked.map(r => r.text).join('\n');
  const numberChecks = numbers.map(n => ({ value: n, inRecall: recallText.includes(n), inSource: allText.includes(n) }));
  const quoteChecks = quoted.map(q => ({ quote: q, verbatimInSource: allText.includes(q) }));
  const relevant = ranked.filter(r => r.score > 0);
  let localHint;
  if (!relevant.length) localHint = '证据与断言无关键词重合：本地判「证据不足」，请补充相关原文。';
  else if (numberChecks.some(n => !n.inSource) || quoteChecks.some(q => !q.verbatimInSource)) localHint = '断言中的数字或引文未在原文逐字出现：本地提示「与原文不符 / 需人工复核」。';
  else localHint = '断言关键内容可在召回证据中逐字定位：具备进一步支持判定的基础（最终判定请结合语义人工/模型复核）。';
  return {
    claim,
    localHint,
    recall: relevant.map(r => ({
      paragraphId: r.paragraphId, spanId: r.spanId, quote: r.text,
      score: Math.round(r.score * 1000) / 1000,
      relevance: maxScore > 0 ? Math.round(r.score / maxScore * 100) / 100 : 0,
    })),
    numberChecks,
    quoteChecks,
    note: '本工具为免网络本地召回与逐字校验，不替代语义级核查。',
  };
}

/* ---- JSON-RPC 2.0 分发 ---- */
async function handle(message) {
  const { id, method, params } = message;
  const isNotification = id === undefined || id === null;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, msg) => ({ jsonrpc: '2.0', id, error: { code, message: msg } });
  switch (method) {
    case 'initialize':
      return reply({ protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: SERVER_INFO });
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      const name = params?.name;
      const args = params?.arguments || {};
      try {
        let payload;
        if (name === 'search_primary_sources') {
          const report = await searchPrimarySources(args, {});
          const { text, search_log, merged_sources, ...rest } = report;
          payload = rest;
        } else if (name === 'verify_claim') {
          payload = verifyClaim(args);
        } else {
          return fail(-32602, `未知工具：${name}`);
        }
        return reply({ content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: false });
      } catch (e) {
        if (isNotification) return null;
        return reply({ content: [{ type: 'text', text: `工具执行失败：${e.message || e}` }], isError: true });
      }
    }
    default:
      if (isNotification) return null;
      return fail(-32601, `不支持的方法：${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try { message = JSON.parse(trimmed); } catch {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
    return;
  }
  try {
    const out = await handle(message);
    if (out) process.stdout.write(JSON.stringify(out) + '\n');
  } catch (e) {
    process.stderr.write(`[mcp] ${e.message}\n`);
    if (message.id !== undefined && message.id !== null) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Internal error' } }) + '\n');
    }
  }
});
process.stderr.write('[mcp] evidence-study-hub MCP server 已就绪（stdio）\n');