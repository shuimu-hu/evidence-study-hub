import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { mountModulesApi } from '../server/modules-api.js';
import { mountChatRoutes } from '../server/chat.js';
import { mountAnalyzeRoutes } from '../server/analyze.js';
import { analyze } from '../server/analyze-core.mjs';
import {
  applyThinkingBudget,
  classifyCompletionChoice,
  isThinkingModel,
  shouldRetryWithoutThinking,
} from '../functions/shared/llm-compat.js';

test('thinking model names include Qwen and common reasoning variants', () => {
  for (const model of ['qwen4-max', 'qwen4-max-preview', 'qwen3-235b', 'qwen3.5', 'deepseek-reasoner', 'deepseek-thinking', 'deepseek-r1', 'o1', 'o1-mini', 'openai/o3-mini']) {
    assert.equal(isThinkingModel(model), true, model);
  }
  for (const model of ['gpt-4o-mini', 'qwen2.5', 'ordinary-model', 'o2', '']) {
    assert.equal(isThinkingModel(model), false, model);
  }
});

test('thinking off remains active and explicit levels pass through', () => {
  const off = applyThinkingBudget({ model: 'gpt-4o' }, { model: 'gpt-4o', thinking: 'off' });
  assert.equal(off.reasoning_effort, 'none');
  assert.deepEqual(off.thinking, { type: 'disabled' });
  for (const thinking of ['low', 'medium', 'high']) {
    const body = applyThinkingBudget({}, { model: 'qwen3', thinking });
    assert.equal(body.reasoning_effort, thinking);
    assert.equal(body.thinking, undefined);
  }
});

test('short structured thinking tasks disable reasoning and preserve safe token floors', () => {
  const cases = {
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
  for (const [task, floor] of Object.entries(cases)) {
    const body = applyThinkingBudget({ max_tokens: 4 }, { model: 'qwen3', task });
    assert.equal(body.reasoning_effort, 'none', task);
    assert.equal(body.max_tokens, floor, task);
    const larger = applyThinkingBudget({ max_tokens: floor + 100 }, { model: 'qwen3', task });
    assert.equal(larger.max_tokens, floor + 100, task);
  }
  const explicit = applyThinkingBudget({ max_tokens: 100 }, { model: 'qwen3', task: 'hint', thinking: 'high' });
  assert.equal(explicit.reasoning_effort, 'high');
  assert.equal(explicit.max_tokens, 2048);
  const ordinary = applyThinkingBudget({ max_tokens: 500 }, { model: 'gpt-4o-mini', task: 'hint' });
  assert.equal(ordinary.max_tokens, 500);
  assert.equal(ordinary.reasoning_effort, undefined);
});

test('400 thinking fallback requires a sent parameter and excludes model errors', () => {
  const body = { model: 'qwen3', reasoning_effort: 'none' };
  for (const detail of [
    'unsupported parameter: reasoning_effort',
    'thinking is not supported',
    'unknown field enable_thinking',
    'invalid extra_body option',
  ]) assert.equal(shouldRetryWithoutThinking(400, detail, body), true, detail);
  for (const detail of [
    'Unknown model: reasoning_effort is invalid',
    'The model qwen3 was not found; thinking unsupported',
    'invalid model; extra_body rejected',
    'This model does not exist; reasoning_effort unsupported',
  ]) assert.equal(shouldRetryWithoutThinking(400, detail, body), false, detail);
  assert.equal(shouldRetryWithoutThinking(401, 'reasoning_effort unsupported', body), false);
  assert.equal(shouldRetryWithoutThinking(400, 'reasoning_effort unsupported', {}), false);
  assert.equal(shouldRetryWithoutThinking(400, 'messages must be an array', body), false);
});

test('completion classification distinguishes truncation, reasoning-only and empty responses', () => {
  assert.deepEqual(classifyCompletionChoice({ finish_reason: 'length', message: { content: '{"summary":"incomplete' } }, { requireCompleteJson: true }), {
    ok: false, content: '{"summary":"incomplete', code: 'llm_truncated', message: '模型达到输出上限，内容未生成完整，请减少输入范围后重试。',
  });
  assert.equal(classifyCompletionChoice({ finish_reason: 'length', message: { content: '{"ok":true}' } }, { requireCompleteJson: true }).code, 'llm_truncated');
  assert.deepEqual(classifyCompletionChoice({ message: { content: ' ', reasoning_content: 'private chain' } }), {
    ok: false, content: ' ', code: 'llm_reasoning_only', message: '模型只返回了思考过程，正文为空，请重试或切换模型配置。',
  });
  assert.deepEqual(classifyCompletionChoice({ message: { content: '\n' } }), {
    ok: false, content: '\n', code: 'llm_empty', message: '模型已响应但正文为空，请重试。',
  });
  const tool = { finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ id: 'call-1' }] } };
  assert.equal(classifyCompletionChoice(tool, { allowEmptyWithToolCalls: true }).ok, true);
  assert.equal(classifyCompletionChoice(tool).code, 'llm_empty');
  assert.equal(classifyCompletionChoice({ finish_reason: 'stop', message: { content: ' 可用正文 ' } }).content, ' 可用正文 ');
});

const MODEL_CONFIG = { baseUrl: 'https://example.com/v1', apiKey: 'compat-test-secret', model: 'qwen4-max' };

async function createAppApi(t, mount) {
  const app = express();
  app.use(express.json());
  mount(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function createApi(t, fetchImpl) {
  return createAppApi(t, app => mountModulesApi(app, { fetchImpl }));
}

async function post(base, path, body, fetchImpl = fetch) {
  return fetchImpl(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('llm/test rejects empty and reasoning-only completions and raises the thinking-model floor', async t => {
  for (const [message, code] of [
    [{ content: ' ', reasoning_content: 'private reasoning' }, 'llm_reasoning_only'],
    [{ content: '\n' }, 'llm_empty'],
  ]) {
    const calls = [];
    const base = await createApi(t, async (_url, options) => {
      calls.push({ body: JSON.parse(options.body), signal: options.signal });
      return Response.json({ choices: [{ finish_reason: 'stop', message }] });
    });
    const response = await post(base, '/api/llm/test', { llm: MODEL_CONFIG });
    assert.equal(response.status, 502);
    const result = await response.json();
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(calls[0].body.max_tokens, 16);
    assert.equal(calls[0].body.reasoning_effort, 'none');
    assert.doesNotMatch(JSON.stringify(result), /private reasoning|compat-test-secret/);
  }
});

test('llm/test accepts a valid completion and shares one timeout signal across its single fallback', async t => {
  const calls = [];
  const base = await createApi(t, async (_url, options) => {
    calls.push({ body: JSON.parse(options.body), signal: options.signal });
    if (calls.length === 1) return new Response('unsupported reasoning_effort in extra_body', { status: 400 });
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
  });
  const response = await post(base, '/api/llm/test', { llm: MODEL_CONFIG });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].signal, calls[1].signal);
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(calls[1].body.reasoning_effort, undefined);
  assert.equal(calls[1].body.max_tokens, 16);
});

test('llm/test does not retry Unknown model as a thinking-parameter failure', async t => {
  let calls = 0;
  const base = await createApi(t, async () => {
    calls++;
    return new Response('Unknown model: reasoning_effort is unsupported', { status: 400 });
  });
  const response = await post(base, '/api/llm/test', { llm: MODEL_CONFIG });
  assert.equal(response.status, 400);
  assert.equal(calls, 1);
  assert.match((await response.json()).error, /Unknown model/);
});

test('tutorSummarize never converts an upstream 504 into a successful empty card', async t => {
  const calls = [];
  const base = await createApi(t, async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return new Response('<html>Gateway Timeout</html>', { status: 504 });
  });
  const response = await post(base, '/api/tutor/summarize', {
    llmConfig: MODEL_CONFIG, topic: '兼容性', messages: [{ role: 'assistant', content: '学习记录' }],
  });
  assert.equal(response.status, 504);
  const result = await response.json();
  assert.match(result.error, /HTTP 504/);
  assert.equal(result.front, undefined);
  assert.equal(calls[0].max_tokens, 2048);
  assert.equal(calls[0].reasoning_effort, 'none');
});

test('analyze returns truncation immediately without spending a JSON repair request', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls++;
    assert.equal(JSON.parse(options.body).reasoning_effort, 'none');
    return Response.json({ choices: [{ finish_reason: 'length', message: { content: '{"issues":[' } }] });
  });
  await assert.rejects(analyze({
    url: new URL('https://example.com/v1/chat/completions'), model: 'qwen3', apiKey: 'compat-test-secret',
  }, {
    claim: '干预提高了成绩。',
    paragraphs: [{ id: 'p1', text: '随机分组后，两组平均成绩相差 3 分。', label: '结果' }],
    previous: [], addedIds: [],
  }), error => {
    assert.equal(error.status, 502);
    assert.equal(error.code, 'llm_truncated');
    assert.match(error.message, /达到输出上限/);
    return true;
  });
  assert.equal(calls, 1);
});

test('long upstream errors are redacted before every truncation boundary', async t => {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  let upstreamText = '';
  t.mock.method(globalThis, 'fetch', async () => new Response(upstreamText, { status: 502 }));
  const base = await createAppApi(t, app => {
    mountModulesApi(app);
    mountChatRoutes(app);
  });
  const requests = [
    ['/api/chat', { llm: MODEL_CONFIG, messages: [], enableTools: false }],
    ['/api/tutor/turn', { llmConfig: MODEL_CONFIG, messages: [], userText: '你好' }],
    ['/api/tutor/turn/stream', { llmConfig: MODEL_CONFIG, messages: [], userText: '你好' }],
    ['/api/tutor/summarize', { llmConfig: MODEL_CONFIG, topic: '测试', messages: [] }],
    ['/api/llm/test', { llm: MODEL_CONFIG }],
  ];
  const credentials = [
    [MODEL_CONFIG.apiKey, 'compat-test'],
    ['sk-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456', 'sk-ABCDEF'],
    ['Bearer opaque-token-ABCDEFGHIJK', 'opaque-token'],
  ];
  for (const [path, body] of requests) {
    for (const [credential, forbidden] of credentials) {
      upstreamText = `${'x'.repeat(990)}${credential}`;
      const response = await post(base, path, body, nativeFetch);
      const result = await response.json();
      assert.equal(response.status, 502, path);
      assert.equal(typeof result.error, 'string', path);
      assert.doesNotMatch(result.error, new RegExp(forbidden), path);
      assert.doesNotMatch(result.error, /sk-[A-Za-z0-9_-]{6,}/, path);
    }
  }
});

test('analyze and verification routes preserve model completion error codes', async t => {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  let choice;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [choice] }));
  const base = await createAppApi(t, app => mountAnalyzeRoutes(app, null));
  const llm = { baseUrl: 'https://8.8.8.8/v1', apiKey: 'route-test-secret', model: 'qwen3' };
  const routes = [
    ['/api/analyze', {
      llm, claim: '干预提高了成绩。', paragraphs: [{ id: 'p1', text: '随机分组后，两组平均成绩相差 3 分。', label: '结果' }], previous: [], addedIds: [],
    }],
    ['/api/verify/extract-claims', { llm, text: '随机分组后，两组平均成绩相差 3 分。', mode: 'paper' }],
    ['/api/verify/peer-review', { llm, results: [{ claim: '干预提高了成绩。', verdict: 'supported' }] }],
  ];
  const completions = [
    ['llm_truncated', { finish_reason: 'length', message: { content: '{"reply":' } }],
    ['llm_reasoning_only', { finish_reason: 'stop', message: { content: ' ', reasoning_content: 'private reasoning' } }],
    ['llm_empty', { finish_reason: 'stop', message: { content: ' ' } }],
  ];
  for (const [path, body] of routes) {
    for (const [code, completion] of completions) {
      choice = completion;
      const response = await post(base, path, body, nativeFetch);
      const result = await response.json();
      assert.equal(response.status, 502, path);
      assert.equal(result.code, code, path);
      assert.equal(typeof result.error, 'string', path);
      assert.doesNotMatch(JSON.stringify(result), /route-test-secret|private reasoning/);
    }
  }
});
