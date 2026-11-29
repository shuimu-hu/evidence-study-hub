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
import { buildCourseNoteMarkdown, mergeSynthesizedCourseNote } from '../public/modules/tutor/course-workspace.js';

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
  assert.equal(body.reasoning_effort, undefined);
  assert.equal(result.source, 'model');
  assert.equal(result.style, 'concise');
  assert.equal(JSON.stringify(result).includes('front-secret'), false);
});

test('Qwen models reserve the output budget for JSON on every provider', async () => {
  for (const [baseUrl, model] of [
    ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen4-max'],
    ['https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'qwen4-max-preview'],
    ['https://gateway.example/v1', 'qwen4-max'],
    ['https://gateway.example/v1', 'qwen3-max'],
  ]) {
    const result = await synthesizeCourseNote({ sections, llmConfig: { baseUrl, model } }, {
      assertLlmUrl: async () => {},
      fetchImpl: async (_url, options) => {
        const request = JSON.parse(options.body);
        assert.equal(request.max_tokens, /^qwen4-max/i.test(model) ? 8192 : 3600);
        assert.equal(request.reasoning_effort, 'none');
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(modelNote) } }] });
      },
    });
    assert.equal(result.source, 'model');
  }
});

test('compatible gateway retries once without unsupported reasoning_effort', async () => {
  const calls = [];
  const result = await synthesizeCourseNote({ sections, llmConfig: { baseUrl: 'https://gateway.example/v1', model: 'qwen4-max' } }, {
    assertLlmUrl: async () => {},
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      calls.push(request);
      if (calls.length === 1) return new Response('unknown field: reasoning_effort in extra_body', { status: 400 });
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(modelNote) } }] });
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].reasoning_effort, 'none');
  assert.equal('reasoning_effort' in calls[1], false);
  assert.equal(result.source, 'model');
});

test('model-not-found HTTP 400 is not retried as a reasoning fallback', async () => {
  let calls = 0;
  await assert.rejects(synthesizeCourseNote({ sections, llmConfig: { baseUrl: 'https://gateway.example/v1', model: 'qwen4-max' } }, {
    assertLlmUrl: async () => {},
    fetchImpl: async () => {
      calls++;
      return new Response('Unknown model: reasoning_effort is invalid for this model', { status: 400 });
    },
  }), /HTTP 400/);
  assert.equal(calls, 1);
});

test('batch merge keeps the first AI summary and deduplicates takeaways up to eight', () => {
  const first = {
    source: 'model', summary: '首批课程摘要', takeaways: ['结论一', '结论二'],
    chapters: [], mindmap: { branches: [] }, glossary: [], reviewCards: [], suggestedQuestions: [],
  };
  const second = mergeSynthesizedCourseNote(first, {
    summary: '后续局部批次摘要', takeaways: ['结论二', '结论三'],
    chapters: [], mindmap: { branches: [] }, glossary: [], reviewCards: [], suggestedQuestions: [],
  });
  assert.equal(second.summary, '首批课程摘要');
  assert.deepEqual(second.takeaways, ['结论一', '结论二', '结论三']);
  const capped = mergeSynthesizedCourseNote(second, {
    summary: '再次覆盖', takeaways: Array.from({ length: 12 }, (_, index) => `结论${index + 1}`),
    chapters: [], mindmap: { branches: [] }, glossary: [], reviewCards: [], suggestedQuestions: [],
  });
  assert.equal(capped.takeaways.length, 8);
  assert.equal(new Set(capped.takeaways).size, 8);
});

test('legacy lecture export replaces stale top-right instructions', () => {
  const markdown = buildCourseNoteMarkdown({
    title: '旧讲义', summary: '点击右上角查看原文', takeaways: ['点击右上角展开课程原文'],
    chapters: [{ title: '第一章', keyPoints: ['点击右上角打开原文'], rawExcerpt: '', sectionIds: [] }],
  });
  assert.doesNotMatch(markdown, /点击右上角/);
  assert.match(markdown, /查看原文/);
});

test('unrelated HTTP 400 is not retried', async () => {
  let calls = 0;
  await assert.rejects(synthesizeCourseNote({ sections, llmConfig: { baseUrl: 'https://gateway.example/v1', model: 'qwen4-max' } }, {
    assertLlmUrl: async () => {},
    fetchImpl: async () => {
      calls++;
      return new Response('insufficient quota', { status: 400 });
    },
  }), /HTTP 400/);
  assert.equal(calls, 1);
});

test('synthesis distinguishes truncated output, reasoning-only output, and empty replies', async () => {
  for (const [choice, expected] of [
    [{ finish_reason: 'length', message: { content: '{"summary":"incomplete' } }, /达到输出上限/],
    [{ finish_reason: 'stop', message: { content: null, reasoning_content: 'private reasoning fixture' } }, /只返回了思考过程/],
    [{ finish_reason: 'stop', message: { content: ' ' } }, /已响应，但讲义正文为空/],
  ]) {
    await assert.rejects(synthesizeCourseNote({ sections }, {
      envConfig: { baseUrl: 'https://8.8.8.8/v1', model: 'model' },
      assertLlmUrl: async () => {},
      fetchImpl: async () => Response.json({ choices: [choice] }),
    }), error => error.status === 502 && expected.test(error.message) && !error.message.includes('private reasoning fixture'));
  }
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

test('chapter batch limits output and preserves requested page anchors', async () => {
  const batchPages = [7, 8, 9];
  const allSections = Array.from({ length: 10 }, (_, index) => ({
    id: `p${index + 1}`, page: index + 1, startSec: index * 95, ts: formatTsFixture(index * 95),
    text: `P${index + 1} 原文`, heading: `P${index + 1} 标题`, sourceKind: 'outline', sourceName: 'B 站公开分P目录', hasTime: false,
  }));
  let request;
  const result = await synthesizeCourseNote({
    sourceMode: 'outline', batchMode: 'chapters', batchIndex: 3, batchTotal: 4,
    pages: batchPages.map(page => ({ page, part: `分 P ${page}` })), sections: allSections,
    llmConfig: { baseUrl: 'https://gateway.example/v1', model: 'qwen4-max' },
  }, {
    assertLlmUrl: async () => {},
    fetchImpl: async (_url, options) => {
      request = JSON.parse(options.body);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
        summary: '本批三个分P的核心主旨', takeaways: ['本批结论'],
        chapters: batchPages.map(page => ({ title: `P${page} 精编`, page, startSec: (page - 1) * 95, ts: formatTsFixture((page - 1) * 95), keyPoints: [`P${page} 要点`] })),
        glossary: [{ term: '术语', definition: '定义', page: 8, ts: formatTsFixture(7 * 95) }],
        suggestedQuestions: [{ q: '追问', page: 7, ts: formatTsFixture(6 * 95) }],
        reviewCards: [{ title: '复习', front: '问题', back: '答案', page: 9, ts: formatTsFixture(8 * 95) }],
        mindmap: { branches: batchPages.map(page => ({ label: `P${page}`, page, ts: formatTsFixture((page - 1) * 95), children: [{ label: '要点', page, ts: formatTsFixture((page - 1) * 95), children: [] }] })) },
      }) } }] });
    },
  });
  assert.equal(request.max_tokens, 2000);
  assert.match(request.messages[0].content, /2,000 tokens/);
  assert.match(request.messages[0].content, /每个分P恰好 1 个分支/);
  const payload = JSON.parse(request.messages[1].content);
  assert.deepEqual(payload.course.pages.map(page => page.page), batchPages);
  assert.deepEqual(payload.sections.map(section => section.page), batchPages);
  assert.deepEqual(result.chapters.map(chapter => chapter.page), batchPages);
  assert.deepEqual(result.chapters.map(chapter => chapter.startSec), [570, 665, 760]);
  assert.deepEqual(result.chapters.map(chapter => chapter.rawExcerpt), ['P7 原文', 'P8 原文', 'P9 原文']);
  assert.deepEqual([result.glossary[0].page, result.suggestedQuestions[0].page, result.reviewCards[0].page], [8, 7, 9]);
  assert.equal(result.batchIndex, 3);
  assert.equal(result.batchTotal, 4);
});

function formatTsFixture(seconds) {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

test('small outline stays backward compatible and single requests allow 90 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let observeRequest;
  const started = new Promise(resolve => { observeRequest = resolve; });
  const resultPromise = synthesizeCourseNote({
    sourceMode: 'outline', pages: [{ page: 1, part: '唯一分P' }],
    sections: [{ page: 1, startSec: 0, ts: '00:00', text: '目录', sourceKind: 'outline' }],
    llmConfig: { baseUrl: 'https://8.8.8.8/v1', model: 'model' },
  }, {
    assertLlmUrl: async () => {},
    fetchImpl: (_url, { body, signal }) => new Promise(resolve => { observeRequest({ signal, body: JSON.parse(body), finish: resolve }); }),
  });
  const { signal, body, finish } = await started;
  assert.match(body.messages[0].content, /每个所选分P独立成章/);
  assert.doesNotMatch(body.messages[0].content, /本批仅处理/);
  t.mock.timers.tick(61000);
  assert.equal(signal.aborted, false);
  finish(Response.json({ choices: [{ message: { content: JSON.stringify(modelNote) } }] }));
  const result = await resultPromise;
  assert.deepEqual(Object.keys(result).sort(), ['chapters', 'glossary', 'mindmap', 'ok', 'reviewCards', 'source', 'sourceMode', 'style', 'summary', 'suggestedQuestions', 'takeaways'].sort());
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
