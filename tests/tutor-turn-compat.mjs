import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { mountModulesApi } from '../server/modules-api.js';

const MODEL_CONFIG = {
  baseUrl: 'https://8.8.8.8/v1',
  apiKey: 'tutor-test-secret',
  model: 'qwen4-max',
};

function sseResponse(chunks, { done = true } = {}) {
  const body = chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : '');
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

function sseEvents(text) {
  return [...text.matchAll(/event: ([^\n]+)\ndata: ([^\n]+)/g)].map(match => ({
    event: match[1],
    data: JSON.parse(match[2]),
  }));
}

async function createApi(t, fetchImpl) {
  const app = express();
  app.use(express.json());
  mountModulesApi(app, { fetchImpl });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function turnRequest(base, path = '/api/tutor/turn/stream', llmConfig = MODEL_CONFIG) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ llmConfig, messages: [], userText: '请解释频域尖峰。', mode: 'tutor' }),
  });
}

test('streaming tutor turns give qwen4-max variants a 4096-token budget and disable thinking', async t => {
  for (const model of ['qwen4-max', 'qwen4-max-preview', 'QWEN4-MAX', 'ordinary-model']) {
    const calls = [];
    const base = await createApi(t, async (_url, options) => {
      calls.push(JSON.parse(options.body));
      return sseResponse([
        { choices: [{ delta: { reasoning_content: 'private reasoning' } }] },
        { choices: [{ delta: { content: '频域尖峰表示该频率分量更强。' } }] },
      ]);
    });
    const response = await turnRequest(base, '/api/tutor/turn/stream', { ...MODEL_CONFIG, model });
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
    const thinking = /^qwen4-max(?:-preview)?$/i.test(model);
    assert.equal(calls[0].max_tokens, thinking ? 4096 : 1500);
    assert.equal(calls[0].reasoning_effort, thinking ? 'none' : undefined);
    assert.equal(calls[0].stream, true);
    assert.equal(sseEvents(await response.text()).at(-1)?.data.reply, '频域尖峰表示该频率分量更强。');
  }
});

test('streaming tutor turns retry once without an unsupported reasoning_effort', async t => {
  const calls = [];
  const base = await createApi(t, async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    if (calls.length === 1) return new Response('unknown field: reasoning_effort in extra_body', { status: 400 });
    return sseResponse([{ choices: [{ delta: { content: '兼容重试成功。' } }] }]);
  });
  const response = await turnRequest(base);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].reasoning_effort, 'none');
  assert.equal('reasoning_effort' in calls[1], false);
  assert.equal(calls[1].max_tokens, 4096);
  assert.match(await response.text(), /兼容重试成功/);
});

test('streaming tutor turns do not retry model errors as thinking-parameter fallbacks', async t => {
  for (const detail of [
    'Unknown model: reasoning_effort is invalid for this model',
    'The model qwen4-max was not found',
    '{"code":"model_not_found","message":"reasoning_effort is invalid"}',
  ]) {
    let calls = 0;
    const base = await createApi(t, async () => {
      calls++;
      return new Response(detail, { status: 400 });
    });
    const response = await turnRequest(base);
    assert.equal(response.status, 502);
    assert.equal(calls, 1);
    const body = await response.json();
    assert.equal(body.error, detail.startsWith('{') ? 'reasoning_effort is invalid' : detail);
    assert.doesNotMatch(body.error, /未配置模型/);
    assert.doesNotMatch(body.error, /tutor-test-secret/);
  }
});

test('streaming tutor turns stop after one reasoning-parameter retry', async t => {
  let calls = 0;
  const base = await createApi(t, async () => {
    calls++;
    return new Response('thinking is not supported in extra_body', { status: 400 });
  });
  const response = await turnRequest(base);
  assert.equal(response.status, 502);
  assert.equal(calls, 2);
});

test('reasoning-only streaming responses return a clear error instead of empty done text', async t => {
  const base = await createApi(t, async () => sseResponse([
    { choices: [{ delta: { reasoning_content: 'private reasoning fixture' } }] },
    { choices: [{ delta: { reasoning_content: 'more private reasoning' }, finish_reason: 'length' }] },
  ]));
  const response = await turnRequest(base);
  assert.equal(response.status, 200);
  const events = sseEvents(await response.text());
  assert.deepEqual(events.map(event => event.event), ['error']);
  assert.equal(events[0].data.error, '模型达到输出上限，内容未生成完整，请减少输入范围后重试。');
  assert.equal(events[0].data.code, 'llm_truncated');
  assert.doesNotMatch(JSON.stringify(events), /private reasoning/);
});

test('non-streaming tutor turns use the thinking budget and retry unsupported reasoning once', async t => {
  const calls = [];
  const base = await createApi(t, async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    if (calls.length === 1) return new Response('unsupported parameter: reasoning_effort', { status: 400 });
    return Response.json({ choices: [{ message: { content: '普通回合兼容重试成功。' } }] });
  });
  const response = await turnRequest(base, '/api/tutor/turn');
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].max_tokens, 4096);
  assert.equal(calls[0].reasoning_effort, 'none');
  assert.equal('reasoning_effort' in calls[1], false);
  assert.equal(calls[1].max_tokens, 4096);
  assert.equal((await response.json()).reply, '普通回合兼容重试成功。');
});

test('non-streaming tutor turns preserve model errors and reject reasoning-only replies', async t => {
  let calls = 0;
  const modelErrorBase = await createApi(t, async () => {
    calls++;
    return new Response('model not found; reasoning_effort is invalid', { status: 400 });
  });
  const modelError = await turnRequest(modelErrorBase, '/api/tutor/turn');
  assert.equal(modelError.status, 400);
  assert.equal(calls, 1);
  assert.match((await modelError.json()).error, /model not found/);

  const reasoningOnlyBase = await createApi(t, async () => Response.json({
    choices: [{ message: { content: ' ', reasoning_content: 'private reasoning fixture' } }],
  }));
  const reasoningOnly = await turnRequest(reasoningOnlyBase, '/api/tutor/turn');
  assert.equal(reasoningOnly.status, 502);
  const error = await reasoningOnly.json();
  assert.equal(error.error, '模型只返回了思考过程，正文为空，请重试或切换模型配置。');
  assert.doesNotMatch(JSON.stringify(error), /private reasoning|tutor-test-secret/);
});

test('streaming tutor turns reject upstream error frames and unexpected EOF', async t => {
  for (const body of [
    'event: error\ndata: {"error":{"message":"upstream quota exhausted"}}\n\n',
    'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
  ]) {
    const base = await createApi(t, async () => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
    const response = await turnRequest(base);
    assert.equal(response.status, 200);
    const events = sseEvents(await response.text());
    assert.equal(events.at(-1).event, 'error');
    assert.equal(events.some(event => event.event === 'done'), false);
    if (body.startsWith('event:')) {
      assert.deepEqual(events.map(event => event.event), ['error']);
      assert.equal(events[0].data.error, 'upstream quota exhausted');
    } else {
      assert.equal(events.at(-1).data.code, 'llm_stream_interrupted');
    }
  }
});

test('streaming tutor turns require [DONE] even after finish_reason stop', async t => {
  const base = await createApi(t, async () => sseResponse([
    { choices: [{ delta: { content: '看似完整的正文。' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ], { done: false }));
  const response = await turnRequest(base);
  assert.equal(response.status, 200);
  const events = sseEvents(await response.text());
  assert.equal(events.at(-1).event, 'error');
  assert.equal(events.at(-1).data.code, 'llm_stream_interrupted');
  assert.equal(events.some(event => event.event === 'done'), false);
});

test('streaming tutor turns reject empty structured replies without exposing raw JSON', async t => {
  for (const reply of ['', ' \n\t ']) {
    const base = await createApi(t, async () => sseResponse([
      { choices: [{ delta: { content: JSON.stringify({ reply }) } }] },
    ]));
    const response = await turnRequest(base);
    assert.equal(response.status, 200);
    const text = await response.text();
    const events = sseEvents(text);
    assert.deepEqual(events.map(event => event.event), ['error']);
    assert.equal(events[0].data.code, 'llm_empty');
    assert.doesNotMatch(text, /"reply"/);
    assert.doesNotMatch(text, /\\"reply\\"/);
  }
});

test('streaming tutor turns buffer fenced empty JSON without leaking delta', async t => {
  const base = await createApi(t, async () => sseResponse([
    '`', '``', 'j', 'son\n', '{"reply":', '""}', '\n```', '\n',
  ].map(content => ({ choices: [{ delta: { content } }] }))));
  const response = await turnRequest(base);
  assert.equal(response.status, 200);
  const text = await response.text();
  const events = sseEvents(text);
  assert.deepEqual(events.map(event => event.event), ['error']);
  assert.equal(events[0].data.code, 'llm_empty');
  assert.equal(events.some(event => event.event === 'done'), false);
  assert.doesNotMatch(text, /```|"reply"/);
});

test('streaming tutor turns parse fenced JSON without leaking its raw delta', async t => {
  const base = await createApi(t, async () => sseResponse([
    '`', '``', 'j', 'son\n', '{"reply":"', '正常引导', '"}', '\n```', '\n',
  ].map(content => ({ choices: [{ delta: { content } }] }))));
  const response = await turnRequest(base);
  assert.equal(response.status, 200);
  const text = await response.text();
  const events = sseEvents(text);
  const deltas = events.filter(event => event.event === 'delta');
  assert.equal(deltas.length, 1);
  assert.equal(deltas[0].data.text, '正常引导');
  assert.equal(events.find(event => event.event === 'done')?.data.reply, '正常引导');
  assert.doesNotMatch(text, /```/);
  assert.doesNotMatch(JSON.stringify(deltas), /"reply"|\\"reply\\"/);
});

test('vision fallback followed by JSON stream fallback emits one degradation note', async t => {
  const calls = [];
  const base = await createApi(t, async (_url, options) => {
    calls.push(JSON.parse(options.body));
    if (calls.length === 1) return new Response('model does not support image input', { status: 400 });
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '已按文字引导。' }) } }] });
  });
  const response = await fetch(`${base}/api/tutor/turn/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      llmConfig: MODEL_CONFIG, messages: [], userText: '请查看草稿。', draftImage: 'data:image/png;base64,aGVsbG8=',
    }),
  });
  const events = sseEvents(await response.text());
  assert.equal(calls.length, 2);
  assert.equal(Array.isArray(calls[1].messages.at(-1).content), false);
  const done = events.find(event => event.event === 'done');
  assert.equal(done.data.reply.split('当前模型不支持直接看图').length - 1, 1);
  assert.match(done.data.reply, /已按文字引导/);
});
