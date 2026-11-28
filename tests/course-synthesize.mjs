import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  normalizeSynthesizedNote,
  normalizeSynthesisStyle,
  parseSynthesisTimestamp,
  synthesizeCourseNote,
  mountCourseRoutes,
} from '../server/course-ingest.js';

const sections = [
  { index: 1, startSec: 0, ts: '00:00', heading: '信号与频率', text: '傅里叶变换把信号分解为不同频率的分量。' },
  { index: 2, startSec: 95, ts: '01:35', heading: '频域尖峰', text: '频域尖峰表示对应频率的分量更强。' },
  { index: 3, startSec: 185, ts: '03:05', heading: '相位与叠加', text: '相位决定各分量叠加后的波形。' },
];

const modelNote = {
  summary: '傅里叶变换用频率分量表示信号。',
  takeaways: ['时域与频域是同一信号的两种表示。'],
  chapters: [{
    id: 'model-id',
    title: '频域尖峰',
    startSec: 95,
    ts: '01:35',
    keyPoints: ['尖峰越强，对应频率分量越显著。'],
    formulas: [{ name: '频域表示', expr: '$X(\\omega)=\\int x(t)e^{-i\\omega t}\\,dt$' }],
    pitfalls: ['尖峰高度不是时域振幅。'],
    rawExcerpt: '模型不得改写这里',
  }],
  glossary: [{ term: '相位', definition: '分量在周期中的位置。', ts: '03:05' }],
  mindmap: {
    topic: '傅里叶变换',
    branches: [{
      label: '频域', ts: '01:35', detail: '观察频率分量', children: [{
        label: '尖峰', ts: '00:00', detail: '对应频率分量更强', children: [{
          label: '边界', ts: '99:99', detail: '需回原文核对', children: [],
        }],
      }],
    }],
  },
  suggestedQuestions: [{ q: '为什么尖峰代表频率分量更强？', ts: '01:35' }],
  reviewCards: [{ title: '尖峰', front: '频域尖峰说明什么？', back: '对应频率分量更强。', ts: '01:35' }],
  apiKey: 'must-not-leak',
};

test('synthesis style and timestamp normalization', () => {
  assert.equal(normalizeSynthesisStyle(' Academic '), 'academic');
  assert.equal(normalizeSynthesisStyle('unknown'), 'exam');
  assert.equal(parseSynthesisTimestamp('01:35'), 95);
  assert.equal(parseSynthesisTimestamp('1:01:01'), 3661);
  assert.equal(parseSynthesisTimestamp('99:99'), null);
});

test('normalizer anchors every node to real timestamps and restores raw excerpts', () => {
  const note = normalizeSynthesizedNote(modelNote, sections, { title: '傅里叶变换', style: 'academic' });
  assert.equal(note.style, 'academic');
  assert.equal(note.chapters[0].id, 'ch1');
  assert.equal(note.chapters[0].rawExcerpt, sections[1].text);
  assert.deepEqual(note.chapters[0].sectionIds, ['section-2']);
  assert.equal(note.mindmap.branches[0].children[0].children[0].ts, '00:00');
  const allowed = new Set(sections.map(section => section.ts));
  const visit = node => {
    assert.ok(allowed.has(node.ts));
    node.children.forEach(visit);
  };
  note.mindmap.branches.forEach(visit);
  assert.equal(note.apiKey, undefined);
  assert.equal(JSON.stringify(note).includes('must-not-leak'), false);
});

test('model request prefers frontend config and enforces transport limits', async () => {
  const calls = [];
  const guarded = [];
  const result = await synthesizeCourseNote({
    title: '傅里叶变换',
    sections,
    style: 'concise',
    llmConfig: { baseUrl: 'https://8.8.8.8/v1', apiKey: 'front-secret', model: 'front-model' },
  }, {
    envConfig: { baseUrl: 'https://1.1.1.1/v1', apiKey: 'env-secret', model: 'env-model' },
    assertLlmUrl: async url => { guarded.push(url); },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(modelNote) } }] }), { status: 200 });
    },
  });
  assert.deepEqual(guarded, ['https://8.8.8.8/v1']);
  assert.equal(calls[0].url, 'https://8.8.8.8/v1/chat/completions');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer front-secret');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.model, 'front-model');
  assert.equal(body.temperature, 0.35);
  assert.equal(body.max_tokens, 3600);
  assert.equal(result.source, 'model');
  assert.equal(result.style, 'concise');
  assert.equal(JSON.stringify(result).includes('front-secret'), false);
});

test('server model config is an optional fallback', async () => {
  const result = await synthesizeCourseNote({ sections }, {
    envConfig: { url: new URL('https://8.8.8.8/v1/chat/completions'), apiKey: '', model: 'local-gateway' },
    assertLlmUrl: async () => {},
    fetchImpl: async url => {
      assert.equal(url, 'https://8.8.8.8/v1/chat/completions');
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(modelNote) } }] }), { status: 200 });
    },
  });
  assert.equal(result.source, 'model');
});

test('missing config and unsafe model URL fail before upstream fetch', async () => {
  await assert.rejects(synthesizeCourseNote({ sections }), error => error.status === 400 && error.message.includes('本地精编'));
  let fetched = false;
  await assert.rejects(synthesizeCourseNote({
    sections,
    llmConfig: { baseUrl: 'https://169.254.169.254/latest', apiKey: 'secret', model: 'model' },
  }, {
    fetchImpl: async () => { fetched = true; },
  }), error => error.status === 400);
  assert.equal(fetched, false);
  await assert.rejects(synthesizeCourseNote({ sections: [] }), error => error.status === 400);
});

test('outline mode uses directory prompt while preserving allowed anchors and pages', async () => {
  const calls = [];
  const outlineSections = [
    { ...sections[0], page: 1 },
    { ...sections[1], startSec: 0, ts: '00:00', page: 2 },
  ];
  const result = await synthesizeCourseNote({
    title: '傅里叶变换',
    sections: outlineSections,
    sourceMode: 'outline',
    llmConfig: { baseUrl: 'https://8.8.8.8/v1', apiKey: 'secret', model: 'model' },
  }, {
    assertLlmUrl: async () => {},
    fetchImpl: async (url, options) => {
      calls.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(modelNote) } }] }), { status: 200 });
    },
  });
  const system = calls[0].messages[0].content;
  const payload = JSON.parse(calls[0].messages[1].content);
  assert.match(system, /没有逐字稿/);
  assert.match(system, /每个所选分P独立成章/);
  assert.match(system, /不得捏造不存在的逐字时间戳/);
  assert.deepEqual(payload.allowedTimestamps, ['00:00']);
  assert.equal(result.sourceMode, 'outline');
  assert.equal(result.chapters[0].page, 1);
  assert.equal(result.chapters[0].rawExcerpt, outlineSections[0].text);
});

test('same timestamps on different pages stay distinct and untimed material has no seconds', () => {
  const mixedSections = [
    { page: 2, startSec: 95, ts: '01:35', text: 'P2 导数原文。', sourceKind: 'subtitle', sourceName: 'P2.srt', hasTime: true },
    { page: 3, startSec: 95, ts: '01:35', text: 'P3 积分原文。', sourceKind: 'subtitle', sourceName: 'P3.srt', hasTime: true },
    { page: 3, startSec: 0, ts: '00:00', text: '无时间戳课件正文。', sourceKind: 'courseware', sourceName: '积分课件.pdf', hasTime: false },
  ];
  const note = normalizeSynthesizedNote({
    ...modelNote,
    chapters: [
      { title: '导数', page: 2, ts: '01:35', keyPoints: ['P2 导数'] },
      { title: '积分', page: 3, ts: '01:35', keyPoints: ['P3 积分'] },
      { title: '课件', page: 3, ts: '00:00', keyPoints: ['课件正文'] },
    ],
  }, mixedSections);
  assert.deepEqual(note.chapters.map(chapter => chapter.rawExcerpt), ['P2 导数原文。', 'P3 积分原文。', '无时间戳课件正文。']);
  assert.equal(note.chapters[2].ts, '');
  assert.equal(note.chapters[2].hasTime, false);
  assert.equal(note.chapters[2].sourceName, '积分课件.pdf');
});

test('ambiguous model anchors do not produce a precise page jump', () => {
  const note = normalizeSynthesizedNote(modelNote, [
    { page: 2, startSec: 95, ts: '01:35', text: 'P2 原文。' },
    { page: 3, startSec: 95, ts: '01:35', text: 'P3 原文。' },
  ]);
  assert.equal(note.chapters[0].needsPageConfirmation, true);
});

test('synthesis route enforces same-origin before validation', async () => {
  const app = express();
  app.use(express.json());
  mountCourseRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const cross = await fetch(`${base}/api/course/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ sections: [] }),
    });
    assert.equal(cross.status, 403);
    const unsafe = await fetch(`${base}/api/course/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sections, llmConfig: { baseUrl: 'http://10.0.0.1/v1', apiKey: 'secret', model: 'model' } }),
    });
    assert.equal(unsafe.status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
