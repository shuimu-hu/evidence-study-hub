const SHORT_OUTPUT_TASKS = new Set([
  'test', 'hint', 'check-draft', 'summarize', 'course-batch',
  'tutor', 'vocab', 'writing', 'quiz-generate', 'schedule-vision', 'verify', 'course-full',
]);

const MIN_TOKENS = {
  test: 16,
  hint: 2048,
  'check-draft': 2048,
  summarize: 2048,
  'course-batch': 4096,
  tutor: 4096,
  'quiz-generate': 4096,
  'schedule-vision': 4096,
  'course-full': 8192,
};

const THINKING_KEYS = ['reasoning_effort', 'thinking', 'enable_thinking', 'extra_body'];
const INVALID_MODEL_ERROR = /unknown[\s_]+model|model[^.\n]{0,100}not\s+found|model_not_found|invalid[\s_]+model|invalid[^.\n]{0,40}model|model.*(?:does\s+not|doesn't)\s+exist/i;
const THINKING_PARAM_ERROR = /reasoning_effort|thinking|enable_thinking|extra_body/i;

export function isThinkingModel(model) {
  const name = String(model || '').trim().toLowerCase();
  return /(?:^|[-_/])qwen4-max(?:$|[-_])/.test(name)
    || /(?:^|[-_/])qwen3(?:$|[-_.])/.test(name)
    || /(?:^|[-_/])(?:reasoner|thinking)(?:$|[-_])/.test(name)
    || /(?:^|[-_/])deepseek-r1(?:$|[-_])/.test(name)
    || /(?:^|[-_/])o[13](?:$|[-_])/.test(name);
}

export function applyThinkingBudget(requestBody, { model, thinking = 'auto', task = 'default', defaultMaxTokens } = {}) {
  if (!requestBody || typeof requestBody !== 'object') return requestBody;
  const thinkingModel = isThinkingModel(model ?? requestBody.model);
  const level = ['off', 'low', 'medium', 'high'].includes(thinking) ? thinking : 'auto';

  if (level === 'off') {
    requestBody.reasoning_effort = 'none';
    requestBody.thinking = { type: 'disabled' };
  } else if (level !== 'auto') {
    requestBody.reasoning_effort = level;
    delete requestBody.thinking;
    delete requestBody.enable_thinking;
  } else if (thinkingModel && SHORT_OUTPUT_TASKS.has(task)) {
    requestBody.reasoning_effort = 'none';
    delete requestBody.thinking;
    delete requestBody.enable_thinking;
  }

  if (thinkingModel && Object.hasOwn(MIN_TOKENS, task)) {
    const configured = Number.isFinite(defaultMaxTokens) ? defaultMaxTokens : Number(requestBody.max_tokens);
    requestBody.max_tokens = Math.max(MIN_TOKENS[task], Number.isFinite(configured) ? configured : 0);
  }
  return requestBody;
}

export function shouldRetryWithoutThinking(status, errText, requestBody) {
  if (status !== 400 || !requestBody || typeof requestBody !== 'object') return false;
  const text = String(errText || '');
  if (INVALID_MODEL_ERROR.test(text) || !THINKING_PARAM_ERROR.test(text)) return false;
  return THINKING_KEYS.some(key => Object.hasOwn(requestBody, key) && requestBody[key] !== undefined);
}

export function classifyCompletionChoice(choice, { allowEmptyWithToolCalls = false, requireCompleteJson = false } = {}) {
  const message = choice?.message || {};
  const content = typeof message.content === 'string' ? message.content : '';
  if (allowEmptyWithToolCalls && Array.isArray(message.tool_calls) && message.tool_calls.length) {
    return { ok: true, content, code: 'ok', message: '' };
  }
  if (choice?.finish_reason === 'length') {
    if (requireCompleteJson || !content.trim()) {
      return { ok: false, content, code: 'llm_truncated', message: '模型达到输出上限，内容未生成完整，请减少输入范围后重试。' };
    }
  }
  if (!content.trim()) {
    if (typeof message.reasoning_content === 'string' && message.reasoning_content.trim()) {
      return { ok: false, content, code: 'llm_reasoning_only', message: '模型只返回了思考过程，正文为空，请重试或切换模型配置。' };
    }
    return { ok: false, content, code: 'llm_empty', message: '模型已响应但正文为空，请重试。' };
  }
  return { ok: true, content, code: 'ok', message: '' };
}
