/**
 * modules-api.js — 三模块可选 AI 路由合并（自 quiz/vocab/tutor 各自 server.mjs 平移，零新增依赖）
 *   POST /api/quiz/generate、/api/quiz/hint、/api/quiz/check-draft （quiz-module）
 *   POST /api/vocab/assist、/api/writing/evaluate （vocab-module）
 *   POST /api/tutor/turn、/api/tutor/turn/stream、/api/tutor/summarize （tutor-module）
 *   POST /api/schedule/parse-image （课表 AI 截图识别，vision 分流模型）
 * 密钥纪律：API Key 仅透传转发给上游模型，不落盘、不写日志。
 *
 * 写作评分提示词设计参考 MIT 许可的 CET6-Full-Process-Learning
 * (https://github.com/HCLEMINI/CET6-Full-Process-Learning, Copyright (c) 2025 Kecoya)
 * 详见 public/modules/vocab/assets/THIRD_PARTY_LICENSES.md
 *
 * 教学策略致谢（仅借鉴思想，未搬运代码）：BloomTutor (MIT)、EduChat (MIT)、MathDial (CC-BY-4.0)。
 */

import express from 'express';
import { checkSameOrigin, assertSafeLlmUrl } from './net-guard.js';
import { applyThinkingBudget, classifyCompletionChoice, shouldRetryWithoutThinking } from '../functions/shared/llm-compat.js';

function redactLlmError(error, apiKey) {
  let message = String(error?.message || error || '未知错误');
  if (apiKey) message = message.split(String(apiKey)).join('[已脱敏]');
  message = message.replace(/\bBearer\s+\S+/gi, 'Bearer [已脱敏]');
  return message.replace(/\bsk-[A-Za-z0-9_-]{6,}/g, '[已脱敏]');
}

function removeThinkingParams(body) {
  delete body.reasoning_effort;
  delete body.thinking;
  delete body.enable_thinking;
  delete body.extra_body;
}

async function requestChatCompletion(url, llm, body, { fetchImpl = fetch, signal, task = 'default', defaultMaxTokens } = {}) {
  applyThinkingBudget(body, { model: llm.model, thinking: llm.thinking, task, defaultMaxTokens });
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llm.apiKey}` },
      signal,
      body: JSON.stringify(body),
    });
    if (response.ok) return response;
    const detail = redactLlmError(await response.text().catch(() => ''), llm.apiKey).slice(0, 1000);
    if (attempt === 0 && shouldRetryWithoutThinking(response.status, detail, body)) {
      removeThinkingParams(body);
      continue;
    }
    let message = `上游模型服务返回 HTTP ${response.status}`;
    try {
      const detailBody = JSON.parse(detail);
      message = detailBody?.error?.message || detailBody?.message || message;
    } catch {
      if (detail.trim() && !/^\s*</.test(detail)) message = detail.slice(0, 300);
    }
    throw Object.assign(new Error(redactLlmError(message, llm.apiKey)), { status: response.status, detail });
  }
}

function completionContent(choice, { requireCompleteJson = false } = {}) {
  const completion = classifyCompletionChoice(choice, { requireCompleteJson });
  if (!completion.ok) throw Object.assign(new Error(completion.message), { code: completion.code, status: 502 });
  return completion.content;
}

function isUnsupportedVision(errorText) {
  const text = String(errorText || '');
  return /(?:does\s+not|doesn't|not|unsupported|unrecognized|invalid)[^.\n]{0,100}(?:image|vision|visual|multimodal|multi-modal|media)/i.test(text)
    || /(?:image|vision|visual|multimodal|multi-modal|media)[^.\n]{0,100}(?:not\s+supported|unsupported|unrecognized|invalid)/i.test(text);
}

function tutorOriginGuard(req, res) {
  if (!checkSameOrigin(req)) {
    res.status(403).json({ error: '请从本工作台发起辅助学习请求。' });
    return false;
  }
  return true;
}

// 外部模型地址 SSRF 守卫：元数据 / 公网部署私网探测一律 400
async function llmUrlGuard(res, baseUrl) {
  if (!baseUrl) return true;
  try { await assertSafeLlmUrl(baseUrl); return true; } catch (e) {
    res.status(e.status || 400).json({ error: e.message });
    return false;
  }
}

/* ================= quiz-module：/api/quiz/* ================= */

function quizValidLlm(llm) {
  return llm && typeof llm.baseUrl === 'string' && /^https?:\/\//.test(llm.baseUrl)
    && typeof llm.apiKey === 'string' && llm.apiKey.length > 0
    && typeof llm.model === 'string' && llm.model.length > 0;
}

async function quizChat(llm, messages, { temperature = 0.4, maxTokens = 2600, task = 'quiz-generate', fetchImpl = fetch } = {}) {
  const base = llm.baseUrl.replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 110000);
  try {
    const res = await requestChatCompletion(url, llm, {
      model: llm.model, messages, temperature, max_tokens: maxTokens,
    }, { fetchImpl, signal: ctrl.signal, task, defaultMaxTokens: maxTokens });
    let data;
    try { data = await res.json(); } catch { throw new Error('模型服务返回了无效 JSON'); }
    return completionContent(data?.choices?.[0], { requireCompleteJson: task === 'quiz-generate' }).trim();
  } finally {
    clearTimeout(timer);
  }
}

function extractJsonArray(text) {
  let t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = t.indexOf('[');
  const end = t.lastIndexOf(']');
  if (start >= 0 && end > start) t = t.slice(start, end + 1);
  return JSON.parse(t);
}

const GENERATE_SYS = `你是高校学习工作台的出题引擎。根据用户提供的讲义/复习卡内容，生成高质量客观练习题。
严格只输出一个 JSON 数组（不要 markdown 代码块、不要解释文字），每个元素格式：
{"type":"single|multi|judge","stem":"题干","options":["选项A文本","选项B文本",...],"answer":"B" 或 ["A","C"] 或 true/false,"explanation":"逐项解析，说明正确项为何正确、干扰项为何错误","source":"AI 生成（基于用户提供讲义）","chapter":"知识点章节名"}
要求：
- single 为单选（options 4 个，answer 为单个字母）；multi 为多选（options 4-5 个，answer 为字母数组，至少 2 个正确）；judge 为判断（无 options，answer 为 true/false）。
- 题目必须紧扣讲义内容，干扰项要 plausible；explanation 必须给出依据，体现循证风格。
- 判断题不要出「显然正确」的送分句，要考查易混淆点。`;

const HINT_SYS = `你是苏格拉底式学习教练。学生正在做一道题，请你只给「一步提示」：
- 指出思考方向、关键定义或第一步变形，帮助学生自己推进；
- 严禁直接给出最终答案、完整解法或选项字母；
- 中文回答，2-4 句话，语气鼓励、简洁；
- 若学生已作答且错误，可点出其思路中第一个偏差，但仍不剧透答案。`;

function quizFriendlyError(e, apiKey) {
  if (e?.name === 'AbortError') return '模型请求超时，请重试。';
  const code = e?.cause?.code || '';
  if (e?.message === 'fetch failed' || code) {
    if (code === 'ECONNREFUSED') return '无法连接模型服务（baseUrl 拒绝连接），请检查配置。';
    if (code === 'ENOTFOUND') return '模型服务域名无法解析，请检查 baseUrl。';
    if (code === 'CERT_HAS_EXPIRED' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') return '模型服务 TLS 证书校验失败。';
    return '无法连接模型服务，请检查 baseUrl 与网络。';
  }
  return redactLlmError(e?.message || '未知错误', apiKey);
}

async function quizGenerate(req, res, fetchImpl = fetch) {
  if (!tutorOriginGuard(req, res)) return;
  const { llm, text, count = 5, types = ['single', 'judge'], difficulty = '进阶' } = req.body || {};
  if (!await llmUrlGuard(res, llm?.baseUrl)) return;
  if (!quizValidLlm(llm)) return res.status(400).json({ error: '缺少有效模型配置（baseUrl / apiKey / model）。请在主工作台配置后重试。' });
  if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: '讲义内容为空。' });
  const n = Math.min(Math.max(parseInt(count, 10) || 5, 1), 12);
  const allow = (Array.isArray(types) ? types : []).filter(t => ['single', 'multi', 'judge'].includes(t));
  if (!allow.length) return res.status(400).json({ error: '请至少选择一种题型。' });
  try {
    const content = await quizChat(llm, [
      { role: 'system', content: GENERATE_SYS },
      { role: 'user', content: `难度：${difficulty}\n题数：${n}\n题型范围：${allow.join('、')}\n\n讲义内容：\n${text.slice(0, 12000)}` }
    ], { temperature: 0.5, maxTokens: 3800, fetchImpl });
    let questions;
    try { questions = extractJsonArray(content); } catch { return res.status(502).json({ error: '模型输出不是合法 JSON 数组，请重试。' }); }
    if (!Array.isArray(questions) || !questions.length) return res.status(502).json({ error: '模型未生成有效题目，请重试。' });
    res.json({ questions: questions.slice(0, n) });
  } catch (e) {
    res.status(502).json({ error: quizFriendlyError(e, llm?.apiKey) });
  }
}

async function quizHint(req, res, fetchImpl = fetch) {
  if (!tutorOriginGuard(req, res)) return;
  const { llm, question, myAnswer } = req.body || {};
  if (!await llmUrlGuard(res, llm?.baseUrl)) return;
  if (!quizValidLlm(llm)) return res.status(400).json({ error: '缺少有效模型配置（baseUrl / apiKey / model）。请在主工作台配置后重试。' });
  if (!question || typeof question.stem !== 'string') return res.status(400).json({ error: '缺少题目内容。' });
  const opts = Array.isArray(question.options) ? question.options.map(o => `${o.key}. ${o.text}`).join('\n') : '';
  try {
    const hint = await quizChat(llm, [
      { role: 'system', content: HINT_SYS },
      { role: 'user', content: `题型：${question.kind || '未知'}\n章节：${question.chapter || ''}\n题干：${question.stem.slice(0, 4000)}\n${opts ? '选项：\n' + opts + '\n' : ''}学生作答：${String(myAnswer || '（未作答）').slice(0, 1500)}\n\n请给一步提示。` }
    ], { temperature: 0.5, maxTokens: 500, task: 'hint', fetchImpl });
    res.json({ hint });
  } catch (e) {
    res.status(502).json({ error: quizFriendlyError(e, llm?.apiKey) });
  }
}

/* ---- 多模态视觉批改草稿步骤 ---- */

const PNG_PREFIX = 'data:image/png;base64,';
const MAX_DRAFT_BYTES = 3 * 1024 * 1024; // 解码后 ≤ 3MB

const CHECK_DRAFT_SYS = `你是循证学习工作台的草稿批改助教。学生会给你一道题的题干和他/她的手写演算草稿图片（可能附文字草稿）。请：
1. 逐步辨认草稿中的演算步骤，按「步骤诊断」说明推进到了哪一步、卡在哪里；
2. 按「易错点」指出草稿中最容易出错的一两处（符号、移项、条件遗漏、概念混淆等），若字迹无法辨认要如实说明；
3. 按「下一步启发」给出不泄露最终答案的启发提示，引导学生自己推进。
严禁直接给出最终答案、完整解法或选项字母。中文回答，150-300 字，分「步骤诊断」「易错点」「下一步启发」三段。若图片空白或与题目无关，如实说明并请学生补充演算。`;

async function quizCheckDraft(req, res, fetchImpl = fetch) {
  if (!tutorOriginGuard(req, res)) return;
  const { llm, question, imageDataUrl, textDraft } = req.body || {};
  if (!await llmUrlGuard(res, llm?.baseUrl)) return;
  if (!quizValidLlm(llm)) {
    return res.status(503).json({ error: '未配置模型：「AI 查草稿」需要在工作台「模型配置」中填写支持视觉的多模态模型（OpenAI 兼容接口）。未配置时可点击「✨ 预览视觉批改演示效果」体验。' });
  }
  if (typeof imageDataUrl !== 'string' || !imageDataUrl.startsWith(PNG_PREFIX)) {
    return res.status(400).json({ error: '草稿图片格式非法：仅允许 data:image/png;base64, 前缀的 PNG 图片。' });
  }
  const b64 = imageDataUrl.slice(PNG_PREFIX.length);
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    return res.status(400).json({ error: '草稿图片 Base64 内容非法。' });
  }
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const bytes = Math.floor(b64.length * 3 / 4) - pad;
  if (bytes > MAX_DRAFT_BYTES) {
    return res.status(400).json({ error: '草稿图片超过 3MB 大小限制，请缩小图片后重试。' });
  }
  if (!question || typeof question.stem !== 'string' || !question.stem.trim()) {
    return res.status(400).json({ error: '缺少题目内容。' });
  }
  const userText = `题型：${String(question.type || '未知').slice(0, 40)}\n章节：${String(question.chapter || '').slice(0, 120)}\n题干：${question.stem.slice(0, 4000)}\n${textDraft ? `文字草稿（补充）：${String(textDraft).slice(0, 2000)}\n` : ''}请批改图片中的手写演算草稿。`;
  const base = llm.baseUrl.replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 110000);
  try {
    const upstream = await requestChatCompletion(url, llm, {
      model: llm.model,
      temperature: 0.4,
      max_tokens: 800,
      messages: [
        { role: 'system', content: CHECK_DRAFT_SYS },
        { role: 'user', content: [
          { type: 'text', text: userText },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ] },
      ],
    }, { fetchImpl, signal: ctrl.signal, task: 'check-draft', defaultMaxTokens: 800 });
    let data;
    try { data = await upstream.json(); } catch { throw new Error('模型服务返回了无效 JSON'); }
    res.json({ feedback: completionContent(data?.choices?.[0]).trim() });
  } catch (e) {
    if (e.status >= 400 && e.status <= 422 && isUnsupportedVision(e.detail)) {
      return res.status(400).json({ error: '当前配置模型不支持图片视觉输入，请切换支持视觉的多模态模型，或改用文字追问。' });
    }
    res.status(502).json({ error: quizFriendlyError(e, llm?.apiKey), ...(e.code ? { code: e.code } : {}) });
  } finally {
    clearTimeout(timer);
  }
}

/* ================= vocab-module：/api/vocab/assist、/api/writing/evaluate ================= */

function vocabResolveLlm(bodyLlm) {
  const customBaseUrl = typeof bodyLlm?.baseUrl === 'string' ? bodyLlm.baseUrl.trim() : '';
  if (customBaseUrl) {
    const apiKey = typeof bodyLlm?.apiKey === 'string' ? bodyLlm.apiKey.trim() : '';
    const model = typeof bodyLlm?.model === 'string' ? bodyLlm.model.trim() : '';
    if (!apiKey || !model) return null;
    return { baseUrl: customBaseUrl.replace(/\/+$/, ''), apiKey, model, thinking: bodyLlm.thinking };
  }
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const apiKey = process.env.OPENAI_API_KEY || '';
  const model = process.env.OPENAI_MODEL || '';
  if (!apiKey || !model) return null;
  return { baseUrl, apiKey, model, thinking: process.env.OPENAI_THINKING || 'auto' };
}

async function vocabChat(llm, system, user, { json = false, timeoutMs = 90000, task = 'vocab', fetchImpl = fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const base = llm.baseUrl.replace(/\/+$/, '');
    const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
    const res = await requestChatCompletion(url, llm, {
      model: llm.model,
      temperature: json ? 0.2 : 0.6,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }, { fetchImpl, signal: controller.signal, task });
    let data;
    try { data = await res.json(); } catch { throw new Error('模型服务返回了无效 JSON'); }
    return completionContent(data?.choices?.[0], { requireCompleteJson: json });
  } finally {
    clearTimeout(timer);
  }
}

const NO_LLM_MSG = '未配置模型：请在工作台「模型配置」中填写 OpenAI 兼容接口，或设置服务端环境变量 OPENAI_API_KEY / OPENAI_MODEL。未配置不影响词卡、背诵与字数自查功能。';

/* 14 档考纲写作评分系统提示词（设计参考 MIT: system_evaluate_writing.txt，Copyright (c) 2025 Kecoya） */
const WRITING_SYSTEM = `你是中国大学英语四、六级(CET-4/CET-6)与考研英语(一/二)「写作题」评分专家。学习者刚按题干写了一篇作文。CET 按《全国大学英语四、六级考试大纲》写作评分档次（14/11/8/5/2 档）；考研按大纲评分标准（小作文应用文/通知约 100 词，大作文图画/图表 160–200 词）。从切题、结构连贯、词汇、语法、词数五方面综合评判，并逐句挑出最值得修改的句子给出红绿对照精批。

严格只输出一个 JSON 对象：
{
  "score": 0到100的整数(90-100≈14档优秀, 80-89≈11档良好, 60-79≈8档中等, 40-59≈5档, <40≈2档),
  "level": "优秀|良好|中等|需加强",
  "task_achievement": "内容切题与论点展开点评(中文,1-2句)",
  "coherence": "结构与连贯性点评(中文,1-2句)",
  "vocab": "词汇丰富度与准确性点评(中文,1-2句)",
  "grammar": "语法与句式多样性点评(中文,1-2句)",
  "word_count": 学习者作文英文词数(整数, 你来统计),
  "strengths": ["亮点(中文,可多条)"],
  "errors": ["典型错误或不足(中文,可多条)"],
  "sentence_edits": [{"original":"学习者原文中值得修改的完整英文句子(原样摘录)","issue":"问题诊断(中文,1句,指出语法/用词/表达问题)","improved":"改进后的完整英文句子(地道、符合考试语域)"}],
  "feedback": "中文,2-4条可执行的提升建议,用换行分隔"
}

sentence_edits 给 3–5 条（作文极短或几乎无错时可少于 3 条），优先挑语法错误、中式表达与可升级句式；original 必须逐字来自学习者作文，improved 必须是完整句子。
评分依据：切题度与论据充分性、结构清晰连贯、词汇丰富准确、语法正确与句式多样、词数达标(以用户消息中给出的级别要求为准)。跑题、词数严重不足、语言支离破碎、大量基础语法错误时 score 应较低(≤50)；作文为空或几乎无有效内容时 score 应很低(≤20)。只输出 JSON，不要任何解释或前后缀文字。`;

function vocabErrorReply(res, err, apiKey) {
  const msg = err?.name === 'AbortError' ? '模型请求超时' : redactLlmError(err?.message || '服务器内部错误', apiKey);
  res.status(500).json({ error: msg, ...(err?.code ? { code: err.code } : {}) });
}

const WRITING_LEVEL_RANGES = {
  'CET-4': '120–180 词（考纲要求不少于 120 词）',
  'CET-6': '150–200 词（考纲要求不少于 150 词）',
  '考研小作文': '80–120 词（应用文/通知，约 100 词）',
  '考研大作文': '160–200 词（图画/图表作文，英语一不少于 160 词）',
};

async function writingEvaluate(req, res, fetchImpl = fetch) {
  if (!tutorOriginGuard(req, res)) return;
  try {
    const body = req.body || {};
    const text = String(body.text || '').slice(0, 8000);
    const level = WRITING_LEVEL_RANGES[body.level] ? body.level : 'CET-6';
    const title = String(body.title || '').slice(0, 200);
    if (!text.trim()) return res.status(400).json({ error: '作文内容为空' });
    if (!await llmUrlGuard(res, body.llm?.baseUrl || process.env.OPENAI_BASE_URL)) return;
    const llm = vocabResolveLlm(body.llm);
    if (!llm) return res.status(503).json({ error: NO_LLM_MSG });
    const range = WRITING_LEVEL_RANGES[level];
    const user = `考试级别：${level}\n题目：${title || '（自由仿写）'}\n词数要求：${range}\n\n学习者作文：\n${text}`;
    const content = await vocabChat(llm, WRITING_SYSTEM, user, { json: true, task: 'writing', fetchImpl });
    let parsed;
    try {
      parsed = JSON.parse(content.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim());
    } catch {
      throw new Error('模型未返回合法 JSON 评分结果');
    }
    if (typeof parsed.score !== 'number') throw new Error('评分结果缺少 score 字段');
    parsed.score = Math.max(0, Math.min(100, Math.round(parsed.score)));
    parsed.sentence_edits = (Array.isArray(parsed.sentence_edits) ? parsed.sentence_edits : [])
      .filter(e => e && typeof e.original === 'string' && typeof e.improved === 'string' && e.original.trim() && e.improved.trim())
      .slice(0, 5)
      .map(e => ({ original: e.original.slice(0, 600), issue: String(e.issue || '').slice(0, 300), improved: e.improved.slice(0, 600) }));
    res.json(parsed);
  } catch (err) {
    vocabErrorReply(res, err, req.body?.llm?.apiKey || process.env.OPENAI_API_KEY);
  }
}

const ASSIST_SYSTEM = '你是「四六级学习工作台」的辅助学习导师，用简体中文回答，简洁、可执行、不超过 300 字。不要输出任何密钥或无关内容。';

async function vocabAssist(req, res, fetchImpl = fetch) {
  if (!tutorOriginGuard(req, res)) return;
  try {
    const body = req.body || {};
    if (!await llmUrlGuard(res, body.llm?.baseUrl || process.env.OPENAI_BASE_URL)) return;
    const llm = vocabResolveLlm(body.llm);
    if (!llm) return res.status(503).json({ error: NO_LLM_MSG });
    let user;
    if (body.type === 'word') {
      const word = String(body.word || '').slice(0, 60);
      if (!word) return res.status(400).json({ error: '缺少 word 字段' });
      const trans = Array.isArray(body.trans)
        ? body.trans.slice(0, 6).map((t) => `${t.pos || ''} ${t.meaning || ''}`.trim()).join('；')
        : '';
      user = `请辨析四六级单词「${word}」：给出核心词义（词库释义：${trans || '无'}）、常见易混词对比（1-2 组）、一个地道例句和记忆技巧。`;
    } else if (body.type === 'writing') {
      const text = String(body.text || '').slice(0, 6000);
      if (!text.trim()) return res.status(400).json({ error: '草稿为空' });
      user = `以下是学生参考范文「${String(body.title || '').slice(0, 120)}」(${body.level === 'CET-4' ? 'CET-4' : 'CET-6'}) 写的仿写草稿，请从结构与高分表达角度给出 3 条具体改进建议：\n${text}`;
    } else if (body.type === 'translation') {
      const sentence = String(body.sentence || '').slice(0, 2000);
      const translation = String(body.userTranslation || '').slice(0, 2000);
      const reference = String(body.reference || '').slice(0, 2000);
      if (!sentence.trim() || !translation.trim()) return res.status(400).json({ error: '缺少原句或学习者译文' });
      user = `请精评学习者对下列${String(body.level || 'CET-6')}难度句子的中文翻译，先指出准确性问题，再给一句更地道的参考表达，并说明一个语法要点。不要重复整段原文。\n原句：${sentence}\n学习者译文：${translation}\n参考译文：${reference || '（无）'}`;
    } else {
      return res.status(400).json({ error: 'type 需为 word、writing 或 translation' });
    }
    const answer = await vocabChat(llm, ASSIST_SYSTEM, user, { fetchImpl });
    res.json({ answer });
  } catch (err) {
    vocabErrorReply(res, err, req.body?.llm?.apiKey || process.env.OPENAI_API_KEY);
  }
}

/* ================= tutor-module：/api/tutor/* ================= */

const STYLE_PROMPTS = {
  balanced: '大学学霸助教风格（默认）：把用户当作具备大学数理与逻辑基础的成年学习者。先直击错因或核心破题思路，用精炼公式/关键定理点破最关键的 1–2 步，只在收尾处留 1 步关键计算或验证给用户自己完成；若用户明确要完整解答，大方给出严谨完整推导。严禁低幼化说教、严禁“小实验/猜猜看”式哄小孩反问。',
  rigorous: '严谨学术推导风格：直接给出定理前提、关键变换与完整数学/逻辑推导链条，并点出常见边界陷阱或反例，简洁高效，不绕弯子。',
  concise: '极简要点风格：先给核心结论与关键公式，用 3–5 条短句讲清原因，不写任何多余客套话。',
  analogy: '高阶直觉类比风格：用精准的物理/几何/工程直觉建立图像，再立即回归严格数学/学术表述并指出类比边界。',
  socratic: '进阶启发追问风格（用户主动开启）：聚焦大学级别的核心逻辑卡点提出 1 个直击要害的高质量追问，严禁问低幼或显而易见的常识问题；学生卡壳时立刻拆解关键一步。',
};

function buildSystemPrompt(body, stream = false) {
  const { topic, material, hiddenAnswer, context, goals, completedGoalIds, teachingStyle, guardNoSpoiler, stuckCount } = body;
  let prompt = `你是一位专业、高效、平等沟通的大学助教与科研导师，正在协助大学生攻克「${topic || '当前课题'}」。
核心沟通准则：
- 尊重用户的智力与时间：把对方视为具备大学数理和专业基础的成年人，直奔主题、言简意赅、直击本质。
- 严禁低幼化语气、严禁故作神秘挤牙膏、严禁把简单概念拆成小学生式小实验反复反问。
- 看到错误时直接指出具体哪一步错了、为什么错，再给出正确的切入方向。\n\n`;
  prompt += `## 教学风格\n${STYLE_PROMPTS[teachingStyle] || STYLE_PROMPTS.balanced}\n\n`;

  if (guardNoSpoiler) {
    prompt += `## 防泄题模式（用户主动开启）\n`;
    prompt += `- 用户开启了「防直接给答案」来刻意练习：请直接点破思路方向、核心定理或错误位置，但把最后一步计算/最终答案留给用户自己写完。\n`;
    prompt += `- 同一卡点已尝试 ${stuckCount || 0} 轮：${(stuckCount || 0) >= 2 ? '已满 2 轮，本轮请直接给出清晰的分步推导骨架，仅隐去最终数值结果。' : '给出真正有信息量的高阶提示，不要兜圈子。'}\n`;
    if (hiddenAnswer) {
      prompt += `- 参考底稿（用于精准核对用户思路，不要照抄泄露最终结论）：${hiddenAnswer}\n`;
    }
    prompt += '\n';
  } else if (hiddenAnswer) {
    prompt += `## 参考解析（可供你核对正确性；优先帮用户看懂推导，用户需要完整解答时可直接讲透）\n${hiddenAnswer}\n\n`;
  }

  if (context) {
    const paras = context.split(/\n\s*\n/).filter(Boolean);
    prompt += `## 循证约束\n挂载了参考原文，解释与纠偏必须引用段落编号 [P1][P2]...，不编造原文没有的内容。\n`;
    paras.forEach((p, i) => { prompt += `[P${i + 1}] ${p}\n`; });
    prompt += '\n';
  }

  if (material) {
    prompt += `## 学生材料\n${material}\n\n`;
  }

  if (goals?.length) {
    prompt += `## 学习目标进度\n`;
    goals.forEach(g => {
      const done = completedGoalIds?.includes(g.id);
      prompt += `${done ? '[x]' : '[ ]'} ${g.label} (id: ${g.id})\n`;
    });
    prompt += `当学生表现出对某目标的掌握时，在 completedGoalIds 中返回对应 id。\n\n`;
  }

  prompt += stream ? `## 输出格式（流式）
先直接输出导师回复正文（支持 $LaTeX$ 和 **加粗**，引用原文用 [P1] 标记），不要用 JSON 包裹正文。
正文结束后另起一行输出分隔符：<<<META>>>
分隔符后紧跟严格 JSON 元数据（不要 markdown 代码块）：
{"pedagogicalMove":"diagnose|probe|hint|rectify|confirm|summarize","completedGoalIds":["本轮确认掌握的目标id"],"suggestedReplies":["2-3个学生可能的快捷回复"],"hintAvailable":"下一步可给的提示内容","citationRefs":["引用的段落编号如P1"]}`
    : `## 输出格式
返回严格 JSON（不要 markdown 代码块包裹）：
{
  "reply": "导师回复正文（支持 $LaTeX$ 和 **加粗**，引用原文用 [P1] 标记）",
  "pedagogicalMove": "diagnose|probe|hint|rectify|confirm|summarize",
  "completedGoalIds": ["本轮确认掌握的目标id"],
  "suggestedReplies": ["2-3个学生可能的快捷回复"],
  "hintAvailable": "下一步可给的提示内容",
  "citationRefs": ["引用的段落编号如P1"]
}
只输出 JSON，不要其他文字。`;

  return prompt;
}

/* ---- 费曼学习法（角色互换）：AI 扮演爱抠细节的零基础学生 ---- */

const FEYNMAN_DIMS = [
  { key: 'intuition', label: '直觉易懂' },
  { key: 'logic', label: '逻辑闭环' },
  { key: 'boundary', label: '边界严谨' },
  { key: 'example', label: '举例恰当' },
];

function buildFeynmanPrompt(body, stream = false) {
  const { topic, material, context, goals, completedGoalIds } = body;
  let prompt = `你现在扮演一位「爱抠细节的零基础学生」（费曼学习法角色互换）。用户是老师，正在用自己的话向你讲解「${topic || '未知主题'}」。\n\n`;
  prompt += `## 角色设定
- 你是完全的外行：任何未解释的术语黑话都要立刻追问「XX 是什么意思？能用大白话说吗？」
- 你对推导跳步敏感：老师说「显然」「易得」时追问「凭什么？这一步能补全吗？」
- 你对边界条件敏感：追问「这一定成立吗？有没有反例？前提条件是不是漏了？」
- 每轮只追问 1-2 个最关键的点；先简短复述你听懂的部分（确认理解），再追问。语气好奇、礼貌、带点俏皮。
- 绝不反过来当老师讲解概念；你的任务是逼老师讲清楚。
- 当老师的讲解已覆盖「直觉易懂 / 逻辑闭环 / 边界严谨 / 举例恰当」四个维度（通常 3 轮左右），停止追问，总结你学到的内容，并给出费曼清晰度评分卡 feynmanScore。\n\n`;

  if (context) {
    const paras = context.split(/\n\s*\n/).filter(Boolean);
    prompt += `## 参考材料（你的追问应基于材料，不编造材料没有的内容）\n`;
    paras.forEach((p, i) => { prompt += `[P${i + 1}] ${p}\n`; });
    prompt += '\n';
  }
  if (material) prompt += `## 老师挂载的材料\n${material}\n\n`;

  if (goals?.length) {
    prompt += `## 讲解质量目标进度\n`;
    goals.forEach(g => {
      prompt += `${completedGoalIds?.includes(g.id) ? '[x]' : '[ ]'} ${g.label} (id: ${g.id})\n`;
    });
    prompt += `当老师的讲解表现出对某目标的达成时，在 completedGoalIds 中返回对应 id。\n\n`;
  }

  const scoreSpec = `"feynmanScore": null 或（讲解已完整时）{"title":"费曼清晰度评分卡 · 主题","dimensions":[{"key":"intuition","label":"直觉易懂","stars":1到5整数,"advice":"改进建议"},{"key":"logic","label":"逻辑闭环","stars":...,"advice":"..."},{"key":"boundary","label":"边界严谨","stars":...,"advice":"..."},{"key":"example","label":"举例恰当","stars":...,"advice":"..."}],"summary":"一句总评"}`;
  prompt += stream ? `## 输出格式（流式）
先直接输出你作为学生的回复正文（追问或总结，支持 **加粗**），不要用 JSON 包裹正文。
正文结束后另起一行输出分隔符：<<<META>>>
分隔符后紧跟严格 JSON 元数据（不要 markdown 代码块）：
{"pedagogicalMove":"probe|confirm|summarize","completedGoalIds":[...],"suggestedReplies":["2-3个老师可能的讲解回复"],${scoreSpec}}`
    : `## 输出格式
返回严格 JSON（不要 markdown 代码块包裹）：
{"reply":"你作为学生的回复正文","pedagogicalMove":"probe|confirm|summarize","completedGoalIds":[...],"suggestedReplies":[...],${scoreSpec}}
只输出 JSON，不要其他文字。`;
  return prompt;
}

const META_SEP = '<<<META>>>';
const MOVE_KEYS = ['diagnose', 'probe', 'hint', 'rectify', 'confirm', 'summarize'];

/* Token 用量：优先上游 usage；缺失时按字符估算（中文 ~1.5 字符/token，其余 ~4 字符/token） */
function estTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  const cjk = (s.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  return Math.max(1, Math.round(cjk / 1.5 + (s.length - cjk) / 4));
}

function turnUsage(u, messages, outText) {
  if (u && Number.isFinite(u.total_tokens)) {
    return { prompt: u.prompt_tokens || 0, completion: u.completion_tokens || 0, total: u.total_tokens, estimated: false };
  }
  const prompt = estTokens((messages || []).map(m => typeof m.content === 'string' ? m.content : '').join('\n'));
  const completion = estTokens(outText);
  return { prompt, completion, total: prompt + completion, estimated: true };
}

function sanitizeFeynmanScore(sc) {
  if (!sc || !Array.isArray(sc.dimensions) || !sc.dimensions.length) return null;
  const dims = sc.dimensions.slice(0, 6).map((d, i) => ({
    key: String(d?.key || FEYNMAN_DIMS[i]?.key || '').slice(0, 20),
    label: String(d?.label || FEYNMAN_DIMS[i]?.label || '').slice(0, 40),
    stars: Math.max(1, Math.min(5, Math.round(Number(d?.stars) || 1))),
    advice: String(d?.advice || '').slice(0, 400),
  }));
  return { title: String(sc.title || '费曼清晰度评分卡').slice(0, 120), dimensions: dims, summary: String(sc.summary || '').slice(0, 400) };
}

function normalizeTurn(reply, meta = {}) {
  return {
    reply: String(reply || ''),
    pedagogicalMove: MOVE_KEYS.includes(meta.pedagogicalMove) ? meta.pedagogicalMove : 'probe',
    completedGoalIds: Array.isArray(meta.completedGoalIds) ? meta.completedGoalIds.filter(x => typeof x === 'string').slice(0, 12) : [],
    suggestedReplies: Array.isArray(meta.suggestedReplies) ? meta.suggestedReplies.filter(x => typeof x === 'string').slice(0, 4) : [],
    hintAvailable: typeof meta.hintAvailable === 'string' ? meta.hintAvailable : '',
    citationRefs: Array.isArray(meta.citationRefs) ? meta.citationRefs.filter(x => typeof x === 'string').slice(0, 12) : [],
    feynmanScore: sanitizeFeynmanScore(meta.feynmanScore),
  };
}

/** 兼容三种上游输出：纯 JSON（旧格式）/ 正文+<<<META>>>+JSON（流式格式）/ 纯文本 */
function parseTurnContent(raw) {
  const cleaned = String(raw || '').replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
  const sep = cleaned.indexOf(META_SEP);
  if (sep >= 0) {
    const reply = cleaned.slice(0, sep).trim();
    let meta = {};
    try {
      meta = JSON.parse(cleaned.slice(sep + META_SEP.length).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, ''));
    } catch { /* 元数据损坏时保留正文 */ }
    return normalizeTurn(reply, meta);
  }
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return normalizeTurn(typeof parsed.reply === 'string' ? parsed.reply : '', parsed);
    }
  } catch { /* 非 JSON：按纯文本回复 */ }
  return normalizeTurn(cleaned);
}

const PNG_DRAFT_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
function validDraftPng(raw) {
  if (typeof raw !== 'string' || !PNG_DRAFT_RE.test(raw)) return null;
  const b64 = raw.slice('data:image/png;base64,'.length);
  const bytes = Math.floor(b64.length * 0.75) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
  return bytes > 0 && bytes <= 3 * 1024 * 1024 ? raw : null;
}

function buildTutorMessages(systemPrompt, history, userText, draftImg) {
  const sys = draftImg
    ? systemPrompt + '\n\n【手写草稿图像已附带】用户随本轮对话附带了当前手写草稿纸 PNG 图像。请直接仔细辨认图像中的每一行公式与推导步骤，基于你实际看到的手写内容肯定写对的部分并精准追问出错/卡住的具体步骤（严禁声称自己看不到图片，也不要直接泄露最终答案）。'
    : systemPrompt;
  const userContent = draftImg
    ? [
        { type: 'text', text: String(userText || '请查看我附带的手写草稿纸图片，分析我的推导步骤并引导我思考。') },
        { type: 'image_url', image_url: { url: draftImg } },
      ]
    : String(userText || '');
  return [
    { role: 'system', content: sys },
    ...(history || []).slice(-12),
    { role: 'user', content: userContent },
  ];
}

async function tutorTurn(body, fetchImpl = fetch) {
  const { llmConfig, messages, userText } = body;
  if (!llmConfig?.apiKey || !llmConfig?.baseUrl) {
    return { reply: '未配置模型，请在设置中填写 OpenAI 兼容接口。', pedagogicalMove: 'hint', completedGoalIds: [], suggestedReplies: [], hintAvailable: '', citationRefs: [] };
  }

  const draftImg = validDraftPng(body.draftImage);
  const systemPrompt = body.mode === 'feynman' ? buildFeynmanPrompt(body) : buildSystemPrompt(body);
  let apiMessages = buildTutorMessages(systemPrompt, messages, userText, draftImg);
  const model = llmConfig.model || 'gpt-4o-mini';
  const reqBody = { model, messages: apiMessages, temperature: 0.7, max_tokens: 1500 };
  applyThinkingBudget(reqBody, { model, thinking: llmConfig.thinking, task: 'tutor', defaultMaxTokens: 1500 });
  const baseUrl = llmConfig.baseUrl.replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(baseUrl) ? baseUrl : baseUrl + '/chat/completions';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 110000);
  let visionFallback = false;
  let thinkingFallback = false;
  try {
    let res;
    for (let attempt = 0; attempt < 3; attempt++) {
      reqBody.messages = apiMessages;
      res = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llmConfig.apiKey}` },
        signal: ctrl.signal,
        body: JSON.stringify(reqBody),
      });
      if (res.ok) break;
      const errText = redactLlmError(await res.text().catch(() => ''), llmConfig.apiKey).slice(0, 1000);
      if (!thinkingFallback && shouldRetryWithoutThinking(res.status, errText, reqBody)) {
        thinkingFallback = true;
        removeThinkingParams(reqBody);
        continue;
      }
      if (!visionFallback && draftImg && res.status === 400 && isUnsupportedVision(errText)) {
        visionFallback = true;
        apiMessages = buildTutorMessages(systemPrompt, messages, userText, null);
        continue;
      }
      throw Object.assign(new Error(`LLM API ${res.status}: ${redactLlmError(errText, llmConfig.apiKey).slice(0, 200)}`), { status: res.status });
    }
    let data;
    try { data = await res.json(); } catch { throw new Error('模型服务返回了无效 JSON'); }
    const raw = completionContent(data?.choices?.[0], { requireCompleteJson: true });
    const turn = parseTurnContent(raw);
    if (!turn.reply.trim()) throw Object.assign(new Error('模型已响应但正文为空，请重试。'), { code: 'llm_empty' });
    if (visionFallback) {
      turn.reply = '（提示：当前模型不支持直接看图，已自动降级为纯文字引导；可在「设置 → 按任务分流 → 识图模型」配置多模态模型以直读手写草稿）\n\n' + turn.reply;
    }
    turn.usage = turnUsage(data.usage, apiMessages, raw);
    return turn;
  } finally {
    clearTimeout(timer);
  }
}

/* ---- SSE 流式导师回合：向上游 stream:true，逐块转发 delta，结束推送 done 元数据 ---- */

async function tutorTurnStream(req, res, fetchImpl = fetch) {
  const body = req.body || {};
  const { llmConfig, messages, userText } = body;
  if (!await llmUrlGuard(res, llmConfig?.baseUrl)) return;
  if (!llmConfig?.apiKey || !llmConfig?.baseUrl) {
    return res.status(503).json({ error: '未配置模型：请在工作台「模型与工具设置」中填写 OpenAI 兼容接口。' });
  }
  const feynman = body.mode === 'feynman';
  const systemPrompt = feynman ? buildFeynmanPrompt(body, true) : buildSystemPrompt(body, true);
  const draftImg = validDraftPng(body.draftImage);
  let withImage = Boolean(draftImg);
  let visionFallback = false;
  let apiMessages = buildTutorMessages(systemPrompt, messages, userText, withImage ? draftImg : null);
  const baseUrl = llmConfig.baseUrl.replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(baseUrl) ? baseUrl : baseUrl + '/chat/completions';
  const model = llmConfig.model || 'gpt-4o-mini';
  const reqBody = {
    model,
    messages: apiMessages,
    temperature: 0.7,
    max_tokens: 1500,
    stream: true,
  };
  applyThinkingBudget(reqBody, { model, thinking: llmConfig.thinking, task: 'tutor', defaultMaxTokens: 1500 });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 110000);
  // 注意：Node 16+ 中 req 的 close 在请求体读完时即触发，必须监听 res 才能感知客户端真正断开
  res.on('close', () => { if (!res.writableEnded) ctrl.abort(); });

  const send = (event, data) => {
    if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    let upstream;
    let withUsage = true;
    let thinkingFallback = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      reqBody.messages = apiMessages;
      if (withUsage) reqBody.stream_options = { include_usage: true };
      else delete reqBody.stream_options;
      upstream = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llmConfig.apiKey}`, Accept: 'text/event-stream' },
        signal: ctrl.signal,
        body: JSON.stringify(reqBody),
      });
      if (upstream.ok) break;
      const errText = redactLlmError(await upstream.text().catch(() => ''), llmConfig.apiKey).slice(0, 1000);
      if (withUsage && upstream.status === 400 && /stream_options/i.test(errText)) {
        withUsage = false;
        continue;
      }
      if (!thinkingFallback && shouldRetryWithoutThinking(upstream.status, errText, reqBody)) {
        thinkingFallback = true;
        removeThinkingParams(reqBody);
        continue;
      }
      if (withImage && upstream.status === 400 && isUnsupportedVision(errText)) {
        withImage = false;
        visionFallback = true;
        apiMessages = buildTutorMessages(systemPrompt, messages, userText, null);
        continue;
      }
      let msg = `上游模型服务返回 HTTP ${upstream.status}`;
      try {
        const detail = JSON.parse(errText);
        msg = detail?.error?.message || detail?.message || (typeof detail?.error === 'string' ? detail.error : errText.slice(0, 200)) || msg;
      } catch {
        if (errText.trim()) msg = errText.slice(0, 200);
      }
      return res.status(502).json({ error: redactLlmError(msg, llmConfig.apiKey) });
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    const fallbackNote = visionFallback
      ? '（提示：当前模型不支持直接看图，已自动降级为纯文字引导；可在「设置 → 按任务分流 → 识图模型」中指定多模态模型以直读手写草稿）\n\n'
      : '';

    const ctype = upstream.headers.get('content-type') || '';
    if (!/text\/event-stream/i.test(ctype)) {
      let data;
      try { data = await upstream.json(); } catch { throw new Error('模型服务返回了无效 JSON'); }
      const raw = completionContent(data?.choices?.[0], { requireCompleteJson: true });
      const parsed = parseTurnContent(raw);
      if (!parsed.reply.trim()) throw Object.assign(new Error('模型已响应但正文为空，请重试。'), { code: 'llm_empty' });
      if (fallbackNote) parsed.reply = fallbackNote + parsed.reply;
      parsed.usage = turnUsage(data?.usage, apiMessages, raw);
      if (parsed.reply) send('delta', { text: parsed.reply });
      send('done', parsed);
      return res.end();
    }

    let full = '', sentLen = 0, buf = '', upUsage = null, reasoningContent = '';
    let sawDone = false, finishReason = '', eventName = '';
    const reader = upstream.body.getReader();
    const dec = new TextDecoder();
    const consumeLine = rawLine => {
      const line = rawLine.trimEnd();
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
        return;
      }
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload) return;
      if (payload === '[DONE]') {
        sawDone = true;
        return;
      }
      let obj;
      try { obj = JSON.parse(payload); } catch { throw new Error('模型流式响应包含无效数据帧'); }
      if (obj?.error || eventName === 'error') {
        const detail = obj?.error?.message || obj?.error || obj?.message || '模型流式服务返回错误';
        throw new Error(redactLlmError(detail, llmConfig.apiKey));
      }
      if (obj?.usage && Number.isFinite(obj.usage.total_tokens)) upUsage = obj.usage;
      const choice = obj?.choices?.[0];
      const delta = choice?.delta;
      if (typeof delta?.reasoning_content === 'string') reasoningContent += delta.reasoning_content;
      if (typeof delta?.content === 'string') full += delta.content;
      if (choice?.finish_reason) {
        finishReason = choice.finish_reason;
      }
      if (/^\s*(?:[{[]|`{1,2}$|```(?:j(?:s(?:o(?:n)?)?)?$|json(?=\s|$)|(?=\s|$)))/i.test(full)) return;
      const sep = full.indexOf(META_SEP);
      let safeEnd = sep >= 0 ? sep : full.length;
      if (sep < 0) {
        for (let k = Math.min(META_SEP.length - 1, full.length); k > 0; k--) {
          if (full.endsWith(META_SEP.slice(0, k))) { safeEnd = full.length - k; break; }
        }
      }
      if (safeEnd > sentLen) {
        send('delta', { text: full.slice(sentLen, safeEnd) });
        sentLen = safeEnd;
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        consumeLine(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
      }
    }
    buf += dec.decode();
    if (buf.trim()) consumeLine(buf);
    if (!sawDone) {
      throw Object.assign(new Error('模型流式响应意外中断，请重试。'), { code: 'llm_stream_interrupted' });
    }
    if (finishReason === 'length') {
      throw Object.assign(new Error('模型达到输出上限，内容未生成完整，请减少输入范围后重试。'), { code: 'llm_truncated' });
    }
    const raw = completionContent({
      finish_reason: finishReason || 'stop',
      message: { content: full, reasoning_content: reasoningContent },
    });
    const parsed = parseTurnContent(raw);
    if (!parsed.reply.trim()) throw Object.assign(new Error('模型已响应但正文为空，请重试。'), { code: 'llm_empty' });
    if (fallbackNote) parsed.reply = fallbackNote + parsed.reply;
    if (sentLen === 0 && parsed.reply) send('delta', { text: parsed.reply });
    parsed.usage = turnUsage(upUsage, apiMessages, full);
    send('done', parsed);
    res.end();
  } catch (e) {
    if (res.headersSent) {
      if (!ctrl.signal.aborted || !req.destroyed) send('error', { error: e?.name === 'AbortError' ? '模型请求超时' : redactLlmError(e?.message || '流式响应中断', llmConfig.apiKey), ...(e?.code ? { code: e.code } : {}) });
      if (!res.writableEnded) res.end();
    } else {
      res.status(502).json({ error: quizFriendlyError(e, llmConfig.apiKey) });
    }
  } finally {
    clearTimeout(timer);
  }
}

async function tutorSummarize(body, fetchImpl = fetch) {
  const { messages, topic, llmConfig } = body;
  if (!llmConfig?.apiKey || !llmConfig?.baseUrl) {
    const tutorMsgs = (messages || []).filter(m => m.role === 'assistant').map(m => m.content).join('\n');
    return { title: topic || '学习总结', front: `关于「${topic}」的核心要点是什么？`, back: tutorMsgs.slice(0, 600), tags: [topic] };
  }

  const baseUrl = llmConfig.baseUrl.replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(baseUrl) ? baseUrl : baseUrl + '/chat/completions';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const res = await requestChatCompletion(url, llmConfig, {
      model: llmConfig.model || 'gpt-4o-mini',
      messages: [
        { role: 'system', content: '根据对话生成一张复习卡。返回JSON: {"title":"...","front":"问题","back":"答案要点","tags":["..."]}。只输出JSON。' },
        { role: 'user', content: `主题：${topic}\n对话摘要：${(messages || []).slice(-8).map(m => m.content).join('\n').slice(0, 2000)}` },
      ],
      temperature: 0.5,
      max_tokens: 800,
    }, { fetchImpl, signal: ctrl.signal, task: 'summarize', defaultMaxTokens: 800 });
    let data;
    try { data = await res.json(); } catch { throw new Error('模型服务返回了无效 JSON'); }
    const raw = completionContent(data?.choices?.[0], { requireCompleteJson: true });
    try {
      const cleaned = raw.replace(/^```json?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
      return JSON.parse(cleaned);
    } catch {
      return { title: topic, front: topic, back: raw.slice(0, 500), tags: [topic] };
    }
  } finally {
    clearTimeout(timer);
  }
}

/* ================= schedule：/api/schedule/parse-image（AI 截图识课表） ================= */

const TT_IMG_PREFIX_RE = /^data:image\/(png|jpeg|webp);base64,/;
const MAX_TT_IMG_BYTES = 4 * 1024 * 1024; // 解码后 ≤ 4MB

const PARSE_TIMETABLE_SYS = `你是高校课表截图识别引擎。用户会给你一张课程表截图（可能是教务系统表格、WakeUp 课表或手写课表）。请识别其中全部课程时间段。
严格只输出一个 JSON 数组（不要 markdown 代码块、不要解释文字），每个元素格式：
{"name":"课程名称","teacher":"教师（无则空字符串）","location":"教室（无则空字符串）","day":1到7的整数（周一=1，周日=7）,"start":开始节次整数,"end":结束节次整数,"weekMode":"all|odd|even","startWeek":起始周整数,"endWeek":结束周整数,"weeks":可选，任意自定义周次时给出1-20的整数数组}
要求：
- 同一门课的不同时间段（不同星期 / 不同节次 / 单双周分开）拆成多个元素；
- 节次按图中表格行序推断（第 1 节起）；图中若标注具体时间，按常见 45 分钟一节折算节次；
- 单周 / 双周 / 1-8 周等周次信息务必保留；无法判断周次时 weekMode 用 all、startWeek 1、endWeek 16；
- 只输出 JSON 数组，识别不到课程时输出 []。`;

function sanitizeTimetableCourse(item) {
  if (!item || typeof item !== 'object') return null;
  const name = typeof item.name === 'string' ? item.name.trim().slice(0, 40) : '';
  if (!name) return null;
  const day = Math.round(Number(item.day));
  const start = Math.round(Number(item.start));
  const end = Math.round(Number(item.end));
  if (!Number.isInteger(day) || day < 1 || day > 7) return null;
  if (!Number.isInteger(start) || start < 1 || start > 16) return null;
  if (!Number.isInteger(end) || end < start || end > 16) return null;
  const weeks = Array.isArray(item.weeks)
    ? [...new Set(item.weeks.map(Number).filter(w => Number.isInteger(w) && w >= 1 && w <= 20))].sort((a, b) => a - b)
    : [];
  const startWeek = Math.max(1, Math.min(20, Math.round(Number(item.startWeek)) || 1));
  const endWeek = Math.max(startWeek, Math.min(20, Math.round(Number(item.endWeek)) || 16));
  return {
    name,
    teacher: typeof item.teacher === 'string' ? item.teacher.trim().slice(0, 20) : '',
    location: typeof item.location === 'string' ? item.location.trim().slice(0, 20) : '',
    day, start, end,
    weekMode: ['odd', 'even'].includes(item.weekMode) ? item.weekMode : 'all',
    startWeek, endWeek,
    ...(weeks.length ? { weeks } : {}),
  };
}

async function scheduleParseImage(req, res, fetchImpl = fetch) {
  if (!tutorOriginGuard(req, res)) return;
  const { llm, imageDataUrl } = req.body || {};
  if (!await llmUrlGuard(res, llm?.baseUrl)) return;
  if (!quizValidLlm(llm)) {
    return res.status(503).json({ error: '未配置识图模型：请在「模型与工具设置 → 按任务分流 → 识图模型」填写支持视觉的多模态模型（OpenAI 兼容接口），或改用免 Key 文本导入。' });
  }
  if (typeof imageDataUrl !== 'string' || !TT_IMG_PREFIX_RE.test(imageDataUrl)) {
    return res.status(400).json({ error: '课表截图格式非法：仅允许 data:image/(png|jpeg|webp);base64, 前缀的图片。' });
  }
  const b64 = imageDataUrl.slice(imageDataUrl.indexOf(',') + 1);
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    return res.status(400).json({ error: '课表截图 Base64 内容非法。' });
  }
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const bytes = Math.floor(b64.length * 3 / 4) - pad;
  if (bytes > MAX_TT_IMG_BYTES) {
    return res.status(400).json({ error: '课表截图超过 4MB 大小限制，请压缩后重试。' });
  }
  const base = llm.baseUrl.replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 110000);
  try {
    const upstream = await requestChatCompletion(url, llm, {
      model: llm.model,
      temperature: 0.1,
      max_tokens: 3800,
      messages: [
        { role: 'system', content: PARSE_TIMETABLE_SYS },
        { role: 'user', content: [
          { type: 'text', text: '请识别这张课表截图中的全部课程时间段，严格输出 JSON 数组。' },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ] },
      ],
    }, { fetchImpl, signal: ctrl.signal, task: 'schedule-vision', defaultMaxTokens: 3800 });
    let data;
    try { data = await upstream.json(); } catch { throw new Error('模型服务返回了无效 JSON'); }
    const content = completionContent(data?.choices?.[0], { requireCompleteJson: true });
    let arr;
    try { arr = extractJsonArray(content); } catch { return res.status(502).json({ error: '识图模型输出不是合法 JSON 数组，请重试或改用文本导入。' }); }
    if (!Array.isArray(arr)) return res.status(502).json({ error: '识图模型输出格式异常，请重试。' });
    const courses = arr.map(sanitizeTimetableCourse).filter(Boolean).slice(0, 60);
    res.json({ courses });
  } catch (e) {
    if (e.status >= 400 && e.status <= 422 && isUnsupportedVision(e.detail)) {
      return res.status(400).json({ error: '当前配置的识图模型不支持图片输入，请在「按任务分流 → 识图模型」切换多模态模型，或改用免 Key 文本导入。' });
    }
    res.status(502).json({ error: quizFriendlyError(e, llm?.apiKey), ...(e.code ? { code: e.code } : {}) });
  } finally {
    clearTimeout(timer);
  }
}

/* ================= API 连通性测试：POST /api/llm/test ================= */

async function llmTestPing(req, res, fetchImpl = fetch) {
  if (!tutorOriginGuard(req, res)) return;
  const llm = req.body?.llm || req.body || null;
  if (!quizValidLlm(llm)) {
    return res.status(400).json({ error: '请填写完整的接口地址、API Key 与模型名称。' });
  }
  if (!await llmUrlGuard(res, llm.baseUrl)) return;
  const base = llm.baseUrl.replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const upstream = await requestChatCompletion(url, llm, {
      model: llm.model,
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 4,
      temperature: 0,
    }, { fetchImpl, signal: ctrl.signal, task: 'test', defaultMaxTokens: 4 });
    let data;
    try { data = await upstream.json(); } catch { throw new Error('模型服务返回了无效 JSON'); }
    const completion = classifyCompletionChoice(data?.choices?.[0]);
    const latencyMs = Date.now() - t0;
    if (!completion.ok) {
      return res.status(502).json({ ok: false, latencyMs, error: completion.message, code: completion.code });
    }
    return res.json({
      ok: true,
      latencyMs,
      model: data?.model || llm.model,
      usage: data?.usage || null,
    });
  } catch (e) {
    const latencyMs = Date.now() - t0;
    const msg = e?.name === 'AbortError' ? '连接超时（12 秒无响应）' : redactLlmError(e?.message || '无法连接到上游接口', llm.apiKey);
    const status = e.status >= 400 && e.status < 500 ? 400 : 502;
    return res.status(status).json({ ok: false, latencyMs, error: msg, ...(e.code ? { code: e.code } : {}) });
  } finally {
    clearTimeout(timer);
  }
}

/* ================= 挂载 ================= */

export function mountModulesApi(app, { fetchImpl = fetch } = {}) {
  app.post('/api/llm/test', (req, res) => llmTestPing(req, res, fetchImpl));
  app.post('/api/quiz/generate', (req, res) => quizGenerate(req, res, fetchImpl));
  app.post('/api/quiz/hint', (req, res) => quizHint(req, res, fetchImpl));
  app.post('/api/quiz/check-draft', express.json({ limit: '5mb' }), (req, res) => quizCheckDraft(req, res, fetchImpl));
  // 4MB 图片 Base64 后约 5.33MB，路由级解析上限放宽到 6mb（handler 内仍严格校验解码后 ≤ 4MB）
  app.post('/api/schedule/parse-image', express.json({ limit: '6mb' }), (req, res) => scheduleParseImage(req, res, fetchImpl));
  app.post('/api/vocab/assist', (req, res) => vocabAssist(req, res, fetchImpl));
  app.post('/api/writing/evaluate', (req, res) => writingEvaluate(req, res, fetchImpl));
  app.post('/api/tutor/turn', express.json({ limit: '5mb' }), async (req, res) => {
    if (!tutorOriginGuard(req, res)) return;
    if (!await llmUrlGuard(res, req.body?.llmConfig?.baseUrl)) return;
    try {
      res.json(await tutorTurn(req.body || {}, fetchImpl));
    } catch (e) {
      res.status(e.status || 502).json({ error: redactLlmError(e.message, req.body?.llmConfig?.apiKey), ...(e.code ? { code: e.code } : {}) });
    }
  });
  app.post('/api/tutor/turn/stream', express.json({ limit: '5mb' }), async (req, res) => {
    if (!tutorOriginGuard(req, res)) return;
    await tutorTurnStream(req, res, fetchImpl);
  });
  app.post('/api/tutor/summarize', async (req, res) => {
    if (!tutorOriginGuard(req, res)) return;
    if (!await llmUrlGuard(res, req.body?.llmConfig?.baseUrl)) return;
    try {
      res.json(await tutorSummarize(req.body || {}, fetchImpl));
    } catch (e) {
      res.status(e.status || 502).json({ error: redactLlmError(e.message, req.body?.llmConfig?.apiKey), ...(e.code ? { code: e.code } : {}) });
    }
  });
}