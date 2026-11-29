import puppeteer from 'puppeteer-core';
import express from 'express';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractBvid as extractServerBvid, mountCourseRoutes } from '../../server/course-ingest.js';
import { buildCourseBundle, buildLocalCourseNote, buildOutlineSectionsFromPages, extractBvid, formatTs, parseTranscript } from '../../public/src/course-ingest.js';
import { buildMindmapData } from '../../public/modules/tutor/concept-canvas.js';
import { buildCourseNoteMarkdown, buildCourseSearchIndex, buildLocalEvidenceAnswer, formatMindmapMathLabel, mergeSynthesizedCourseNote, searchAiCourseChapters, searchCourseEvidence, tokenizeCourseText } from '../../public/modules/tutor/course-workspace.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ART = path.join(ROOT, 'artifacts');
await mkdir(ART, { recursive: true });
const PORT = 8809;
const BASE = `http://127.0.0.1:${PORT}/`;
const BV = 'BV1xx411c7mD';
const MOCK_MODEL = { id: 'qa-model', name: 'QA Mock', baseUrl: 'https://mock-llm.test/v1', apiKey: 'test-key', model: 'qa-model' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const R = { pass: [], fail: [] };
const ok = (name, condition, extra) => (condition ? R.pass : R.fail).push(name + (extra !== undefined ? ` ${JSON.stringify(extra)}` : ''));

const srt = `1
00:00:00,000 --> 00:00:05,000
傅里叶变换把信号拆成不同频率。

2
00:01:35,000 --> 00:01:42,000
频域尖峰表示对应频率分量更强。

3
00:03:05,000 --> 00:03:12,000
相位决定各分量叠加后的波形。`;
const vtt = `WEBVTT
Kind: captions
Language: zh

STYLE
::cue { color: lime; }

NOTE ignored block

intro
00:00:00.000 --> 00:00:04.000
<c.color>时域</c>与<i>频域</i>是两种看法。`;
const timestamped = `[00:12] 首先明确问题。
[01:28] 然后拆解推导。
(02:31) 最后检查边界条件。`;
const plainText = '第一段介绍核心概念。\n\n第二段给出推导与例子。';

function minimalPdf() {
  const content = 'BT /F1 12 Tf 72 720 Td (PDF text layer) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(text);
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, end]);
}

ok('node-extract-bvid', extractBvid(`https://www.bilibili.com/video/${BV}?p=2`) === BV && extractServerBvid(BV) === BV && extractBvid('not-a-video') === '');
ok('node-format-ts', formatTs(65) === '01:05' && formatTs(3661) === '1:01:01');
const srtSections = parseTranscript(srt, '.srt');
ok('node-parse-srt', srtSections.length === 3 && srtSections[1].startSec === 95 && srtSections.every(section => section.index > 0 && section.heading.length <= 24), srtSections);
const vttSections = parseTranscript(vtt, '.vtt');
ok('node-parse-vtt', vttSections.length === 1 && vttSections[0].text.includes('时域与频域') && !vttSections[0].text.includes('<') && !vttSections[0].text.includes('ignored'), vttSections);
const lineSections = parseTranscript(timestamped, 'txt');
ok('node-parse-leading-timestamps', lineSections.length === 2 && lineSections[0].text.includes('然后拆解推导') && lineSections[1].ts === '02:31', lineSections);
const plainSections = parseTranscript(plainText, 'txt');
ok('node-parse-plain-paragraphs', plainSections.length === 2 && plainSections[1].text.includes('推导'), plainSections);
const bundle = buildCourseBundle({
  meta: { bvid: BV, title: '傅里叶变换', pages: [{ page: 2, cid: 22, part: '第二节', duration: 600 }] },
  selectedPages: [{ page: 2 }], title: '傅里叶变换', courseId: 'math', courseName: '高等数学', sections: srtSections,
});
ok('node-bundle-links-and-cards', bundle.paragraphs.length >= 3 && bundle.markdown.includes('[01:35]') && bundle.reviewCards.length >= 3 && bundle.reviewCards.length <= 5 && bundle.reviewCards.every(card => card.front.includes('[') && card.back.includes(BV) && card.back.includes('?p=2&t=')), bundle.reviewCards.length);
const courseMindmap = buildMindmapData({ topic: '傅里叶变换', material: bundle.material });
const materialBranch = courseMindmap.branches.find(branch => branch.label === '材料要点');
const materialLabels = materialBranch?.children.map(child => child.label) || [];
ok('node-mindmap-course-headings', materialLabels.length > 0 && materialLabels.length <= 6 && materialLabels[0].includes('[00:00]') && materialLabels.every(label => !label.includes('所选分P') && !/^https?:\/\//.test(label)), materialLabels);
const fallbackMindmap = buildMindmapData({
  material: '标题：测试\n课程：高等数学\n来源：https://www.bilibili.com/video/BV1xx411c7mD\n所选分P：\n- P2 · 时域与频域\n跳转：https://www.bilibili.com/video/BV1xx411c7mD?p=2\nhttps://example.com/not-a-point\n真正需要学习的知识点',
});
const fallbackLabels = fallbackMindmap.branches.find(branch => branch.label === '材料要点')?.children.map(child => child.label) || [];
ok('node-mindmap-filters-metadata', fallbackLabels.length === 1 && fallbackLabels[0] === '真正需要学习的知识点', fallbackLabels);
const derivativeMathLabel = String.raw`$f'(x)=\lim_{h\to 0}\frac{f(x+h)-f(x)}{h}$`;
const readableDerivativeLabel = formatMindmapMathLabel(derivativeMathLabel);
ok('node-mindmap-math-label-readable', readableDerivativeLabel === "f'(x)=lim_{h→ 0}(f(x+h)-f(x))/(h)" && !/[$\\]/.test(readableDerivativeLabel), readableDerivativeLabel);

const localNote = buildLocalCourseNote({
  meta: { bvid: BV, title: '傅里叶变换', owner: '数学公开课', pages: [{ page: 2, cid: 22, part: '第二节', duration: 600 }] },
  selectedPages: [{ page: 2 }],
  title: '傅里叶变换',
  sections: srtSections,
  style: 'exam',
});
const noteTimestamps = new Set(localNote.sections.map(section => section.ts));
const nodeDepth = node => 1 + Math.max(0, ...node.children.map(nodeDepth));
ok('node-local-course-note', localNote.source === 'local' && localNote.chapters.length > 0 && localNote.reviewCards.length > 0 && localNote.sections.every(section => noteTimestamps.has(section.ts)), localNote.chapters.length);
ok('node-local-mindmap-four-layers', localNote.mindmap.branches.every(branch => nodeDepth(branch) === 3), localNote.mindmap.branches.map(nodeDepth));
const searchIndex = buildCourseSearchIndex(localNote);
const evidenceHits = searchCourseEvidence(searchIndex, '频域尖峰为什么更强', 3);
ok('node-course-bm25', evidenceHits.length > 0 && evidenceHits[0].ts === '01:35' && evidenceHits[0].ref === 'P1' && evidenceHits[0].text.includes('尖峰'), evidenceHits.map(hit => ({ ts: hit.ts, score: hit.score })));
ok('node-course-evidence-answer', buildLocalEvidenceAnswer('频域尖峰为什么更强', evidenceHits).includes('[P1]') && tokenizeCourseText('傅里叶变换').includes('傅里'));
const outlineMeta = {
  bvid: BV, title: '公开速成课！！', owner: '公开教师', desc: '课程简介',
  pages: [{ page: 1, cid: 101, part: '信号与频率', duration: 210 }, { page: 2, cid: 102, part: '时域与频域', duration: 220 }],
};
const outlineSections = buildOutlineSectionsFromPages(outlineMeta, [1, 2]);
const outlineNote = buildLocalCourseNote({ meta: outlineMeta, selectedPages: [1, 2], sections: outlineSections, sourceMode: 'outline' });
ok('node-outline-independent-pages', outlineSections.length === 2 && outlineSections[1].heading === 'P2 · 时域与频域' && outlineNote.sourceMode === 'outline' && outlineNote.chapters.length === 2 && outlineNote.chapters.map(chapter => chapter.page).join(',') === '1,2' && outlineNote.chapters[1].durationLabel === '03:40' && outlineNote.sections[1].jumpUrl === `https://www.bilibili.com/video/${BV}?p=2`, outlineNote.chapters.map(chapter => chapter.page));
ok('node-outline-human-copy', outlineNote.chapters[0].keyPoints[0] === '本集主题：信号与频率（时长 03:30）' && outlineNote.chapters[0].keyPoints[1] === '所属课程：公开速成课！！ · UP 主：公开教师' && outlineNote.chapters[0].keyPoints[2] === '课程简介：课程简介' && outlineNote.chapters[0].keyPoints[3].startsWith('研学指引：') && outlineNote.takeaways.join('|') === 'P1 · 信号与频率（03:30）|P2 · 时域与频域（03:40）' && !outlineNote.chapters.flatMap(chapter => chapter.keyPoints).join(' ').includes('分P序号：'), outlineNote.takeaways);
const punctuationNote = buildLocalCourseNote({
  meta: { bvid: BV, title: '速成课！！' },
  selectedPages: [{ page: 1 }],
  title: '速成课！！',
  sections: [{ index: 1, startSec: 0, ts: '00:00', heading: '连续标点', text: '速成课！！ 。 ! 下一句。' }],
});
ok('node-course-sentences-no-punctuation-fragments', punctuationNote.chapters[0].keyPoints.join('|') === '速成课！！|下一句。', punctuationNote.chapters[0].keyPoints);
const annotatedNote = { ...localNote, annotations: { [localNote.chapters[0].id]: '独特批注口诀' } };
const annotationHits = searchCourseEvidence(buildCourseSearchIndex(annotatedNote), '独特批注口诀', 1);
ok('node-course-annotations-indexed', annotationHits.length === 1, annotationHits.map(hit => hit.ts));

const threePageMeta = {
  bvid: BV, title: '三分P高数课', owner: '测试教师',
  pages: [{ page: 1, cid: 101, part: '极限', duration: 210 }, { page: 2, cid: 102, part: '导数', duration: 220 }, { page: 3, cid: 103, part: '积分', duration: 190 }],
};
const p2Srt = `1\n00:00:00,000 --> 00:00:05,000\n导数是瞬时变化率。\n\n2\n00:01:35,000 --> 00:01:42,000\nP2 导数尖峰表示对应频率分量更强。`;
const p3Srt = `1\n00:00:00,000 --> 00:00:05,000\n积分 accumulates 面积。\n\n2\n00:01:35,000 --> 00:01:42,000\nP3 积分尖峰表示对应频率分量更强。`;
const makeMaterial = (page, text, name) => ({ page, name, ext: 'srt', text, timed: true, sections: parseTranscript(text, 'srt') });
const mixedNote = buildLocalCourseNote({ meta: threePageMeta, selectedPages: [1, 2, 3], sections: [], materials: { 2: makeMaterial(2, p2Srt, 'P2.srt'), 3: makeMaterial(3, p3Srt, 'P3.srt') } });
ok('node-mixed-page-materials', mixedNote.sourceMode === 'mixed' && mixedNote.chapters.map(chapter => chapter.page).join(',') === '1,2,3' && mixedNote.chapters.map(chapter => chapter.sourceKind).join(',') === 'outline,subtitle,subtitle', mixedNote.chapters.map(chapter => chapter.sourceKind));
ok('node-same-time-distinct-pages', mixedNote.sections.filter(section => section.startSec === 95).map(section => `${section.page}:${section.jumpUrl}`).join('|') === `2:https://www.bilibili.com/video/${BV}?p=2&t=95|3:https://www.bilibili.com/video/${BV}?p=3&t=95`);
const mixedIndex = buildCourseSearchIndex(mixedNote);
const p2Hits = searchCourseEvidence(mixedIndex, 'P2 导数尖峰', 2);
const p3Hits = searchCourseEvidence(mixedIndex, 'P3 积分尖峰', 2);
ok('node-qa-page-attribution', p2Hits[0]?.page === 2 && p3Hits[0]?.page === 3 && p2Hits[0]?.jumpUrl.includes('?p=2&t=95') && p3Hits[0]?.jumpUrl.includes('?p=3&t=95'));
ok('node-directory-not-qa-evidence', searchCourseEvidence(mixedIndex, '极限 分P标题', 4).every(hit => hit.sourceKind !== 'outline'));
const oldOutlineNote = {
  ...outlineNote,
  sections: outlineNote.sections.map(({ sourceKind, sourceName, hasTime, ...section }) => section),
  chapters: outlineNote.chapters.map(({ sourceKind, sourceName, hasTime, sectionIds, sectionIndexes, ...chapter }) => chapter),
};
ok('node-old-outline-not-course-evidence', buildCourseSearchIndex(oldOutlineNote).size === 0 && searchCourseEvidence(buildCourseSearchIndex(oldOutlineNote), '分P标题 课程简介', 4).length === 0);
const oldTranscriptNote = {
  ...localNote,
  sections: localNote.sections.map(({ sourceKind, sourceName, hasTime, jumpUrl, ...section }) => section),
  chapters: localNote.chapters.map(({ sourceKind, sourceName, hasTime, sectionIds, sectionIndexes, ...chapter }) => chapter),
};
ok('node-old-transcript-kept-with-real-link', buildCourseSearchIndex(oldTranscriptNote).chunks.some(chunk => chunk.startSec === 95 && chunk.jumpUrl === `https://www.bilibili.com/video/${BV}?p=2&t=95`));
const mixedMarkdown = buildCourseNoteMarkdown(mixedNote);
ok('node-markdown-section-source-links', mixedMarkdown.includes('[P2 · 01:35](https://www.bilibili.com/video/' + BV + '?p=2&t=95)') && mixedMarkdown.includes('[P3 · 01:35](https://www.bilibili.com/video/' + BV + '?p=3&t=95)') && mixedMarkdown.includes('P2 导数尖峰表示对应频率分量更强。'));
const oldOutlineMarkdown = buildCourseNoteMarkdown(oldOutlineNote);
ok('node-old-outline-markdown-labeled', oldOutlineMarkdown.includes('公开分P目录（尚未 AI 精编）') && oldOutlineMarkdown.includes(`?p=1`) && !oldOutlineMarkdown.includes('?p=1&t=0'));
const annotatedMixed = { ...mixedNote, annotations: { [mixedNote.chapters[1].id]: 'P2 精编后批注仍在' } };
const p2Anchor = mixedNote.sections.find(section => section.page === 2 && section.startSec === 95);
const mergedModel = mergeSynthesizedCourseNote(annotatedMixed, {
  summary: '模型只精编了导数。', takeaways: ['导数模型结论'],
  chapters: [{ id: 'ch1', title: '导数模型精编', page: 2, startSec: 95, ts: '01:35', sectionIds: [p2Anchor.id], rawExcerpt: p2Anchor.text, keyPoints: ['导数模型要点'] }],
  mindmap: { topic: '模型导图', branches: [] }, glossary: [], reviewCards: [], suggestedQuestions: [],
});
ok('node-partial-model-keeps-chapters-and-annotations', mergedModel.chapters.length === 3 && mergedModel.chapters.map(chapter => chapter.id).join('|') === mixedNote.chapters.map(chapter => chapter.id).join('|') && mergedModel.chapters[1].title === '导数模型精编' && mergedModel.annotations[annotatedMixed.chapters[1].id] === 'P2 精编后批注仍在' && mergedModel.mindmap.branches.length === mixedNote.mindmap.branches.length);
const placeholderBatch = mergeSynthesizedCourseNote(outlineNote, { ...localNote, takeaways: outlineNote.takeaways });
const secondBatch = mergeSynthesizedCourseNote(placeholderBatch, { ...localNote, takeaways: [...outlineNote.takeaways, '第二批独有AI结论'] });
const cappedBatch = mergeSynthesizedCourseNote(outlineNote, { ...localNote, takeaways: Array.from({ length: 9 }, (_, index) => `AI结论${index + 1}`) });
ok('node-batch-takeaways-ignore-placeholders-and-fallback', placeholderBatch.takeaways.slice(0, 2).join('|') === outlineNote.takeaways.join('|') && secondBatch.takeaways.join('|') === '第二批独有AI结论', { placeholder: placeholderBatch.takeaways, second: secondBatch.takeaways });
ok('node-batch-takeaways-dedupe-cap-eight', cappedBatch.takeaways.length === 8 && cappedBatch.takeaways[7] === 'AI结论8');
const tenPageNodeMeta = {
  bvid: BV, title: '多元函数积分学完整课程', owner: '测试教师',
  pages: Array.from({ length: 10 }, (_, index) => ({ page: index + 1, cid: 300 + index, part: `积分主题 ${index + 1}`, duration: 210 + index })),
};
let tenPageNodeNote = buildLocalCourseNote({
  meta: tenPageNodeMeta, selectedPages: tenPageNodeMeta.pages.map(page => page.page),
  sections: buildOutlineSectionsFromPages(tenPageNodeMeta, tenPageNodeMeta.pages.map(page => page.page)), sourceMode: 'outline',
});
for (let start = 1, batchIndex = 1; start <= 10; start += 3, batchIndex++) {
  const pages = tenPageNodeMeta.pages.slice(start - 1, start + 2);
  const chapters = pages.map(page => ({
    id: `ai-${page.page}`, title: batchIndex === 4 ? '多元函数积分学速通' : `AI 精编 P${page.page}`,
    page: page.page, startSec: 0, ts: '00:00', keyPoints: [`AI精编P${page.page}核心结论`],
    formulas: [{ name: `P${page.page}公式`, expr: `f_${page.page}(x)=x` }], pitfalls: [`P${page.page}易错边界`],
  }));
  const first = chapters[0];
  tenPageNodeNote = mergeSynthesizedCourseNote(tenPageNodeNote, {
    summary: `本批 ${batchIndex} 只处理前几讲`, takeaways: [], chapters,
    mindmap: { topic: batchIndex === 4 ? '多元函数积分学速通' : tenPageNodeMeta.title, branches: [{ label: first.title, page: first.page, children: [{ label: first.keyPoints[0], children: [] }] }] },
    glossary: [], reviewCards: [], suggestedQuestions: [], batchIndex, batchTotal: 4,
  });
}
const tenPageNodeBranches = tenPageNodeNote.mindmap.branches;
ok('node-ten-page-batch-mindmap-no-placeholders', tenPageNodeBranches.length === 10
  && tenPageNodeBranches.map(branch => branch.page).join(',') === '1,2,3,4,5,6,7,8,9,10'
  && tenPageNodeBranches.every((branch, index) => JSON.stringify(branch).includes(`AI精编P${index + 1}`))
  && !/本集主题：|所属课程：|研学指引：/.test(JSON.stringify(tenPageNodeBranches)), tenPageNodeBranches.map(branch => branch.page));
ok('node-ten-page-batch-mindmap-root-and-summary', tenPageNodeNote.mindmap.topic === tenPageNodeMeta.title
  && !tenPageNodeNote.summary.includes('本批') && tenPageNodeNote.summary.includes('P1 ') && tenPageNodeNote.summary.includes('P10 '), { topic: tenPageNodeNote.mindmap.topic, summary: tenPageNodeNote.summary });
const tenPageAiHits = searchAiCourseChapters(tenPageNodeNote, 'P10 公式', 3);
ok('node-outline-ai-chapter-recall', buildCourseSearchIndex(tenPageNodeNote).size === 0 && tenPageAiHits[0]?.page === 10
  && tenPageAiHits[0]?.sourceName === 'AI 预习讲义' && tenPageAiHits[0]?.text.includes('非原视频逐字稿'), tenPageAiHits.map(hit => ({ page: hit.page, ref: hit.ref, score: hit.score })));
const coursewareNote = buildLocalCourseNote({ meta: threePageMeta, selectedPages: [1, 2, 3], sections: [], materials: { 3: { page: 3, name: '积分课件.pdf', ext: 'pdf', text: '积分课件第一段。\n\n积分课件第二段。', timed: false } } });
ok('node-untimed-courseware-no-video-seconds', coursewareNote.chapters[2].sourceKind === 'courseware' && coursewareNote.chapters[2].ts === '' && coursewareNote.sections.filter(section => section.page === 3).every(section => !section.jumpUrl));
const coursewareText = coursewareNote.sections.filter(section => section.page === 3).map(section => section.text).join('\n\n');
ok('node-untimed-courseware-raw-excerpt-not-duplicated', coursewareNote.chapters[2].rawExcerpt === coursewareText && coursewareNote.chapters[2].rawExcerpt.split('积分课件第一段。').length === 2, coursewareNote.chapters[2].rawExcerpt);
const coursewareMarkdown = buildCourseNoteMarkdown(coursewareNote);
ok('node-untimed-courseware-markdown-capsule', coursewareMarkdown.includes(`[P3 · 课件正文](https://www.bilibili.com/video/${BV}?p=3)`) && !coursewareMarkdown.includes('P3 · 查看分P目录') && !coursewareMarkdown.includes('?p=3&t=0'));
const legacyNote = buildLocalCourseNote({ meta: threePageMeta, selectedPages: [1, 2, 3], sections: [{ index: 1, startSec: 95, ts: '01:35', heading: '旧字幕', text: '旧版归属不明字幕。' }] });
ok('node-legacy-unknown-page-preserved', legacyNote.chapters[0].rawExcerpt.includes('旧版归属不明字幕') && legacyNote.chapters[0].needsPageConfirmation && legacyNote.sections[0].jumpUrl === '' && buildCourseSearchIndex(legacyNote).chunks[0].jumpUrl === '');
const initialOutline = buildLocalCourseNote({ meta: threePageMeta, selectedPages: [1, 2, 3], sections: buildOutlineSectionsFromPages(threePageMeta, [1, 2, 3]), sourceMode: 'outline' });
initialOutline.annotations[initialOutline.chapters[0].id] = 'P1 极限口诀';
const supplemented = buildLocalCourseNote({ meta: threePageMeta, selectedPages: [1, 2, 3], sections: [], materials: { 2: makeMaterial(2, p2Srt, 'P2.srt') }, previousNote: initialOutline });
ok('node-supplement-preserves-annotation', supplemented.chapters[0].id === initialOutline.chapters[0].id && supplemented.annotations[supplemented.chapters[0].id] === 'P1 极限口诀');
const cueTs = seconds => `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
const longCues = Array.from({ length: 55 }, (_, index) => `${index + 1}\n${cueTs(index * 100)} --> ${cueTs(index * 100 + 1)}\n长字幕第${index + 1}段。\n`).join('\n');
const longNote = buildLocalCourseNote({ meta: threePageMeta, selectedPages: [1, 2, 3], sections: [], materials: { 1: makeMaterial(1, longCues, 'P1-long.srt'), 2: makeMaterial(2, p2Srt, 'P2.srt') } });
ok('node-long-first-page-keeps-later-pages', longNote.sections.filter(section => section.page === 1).length === 40 && longNote.sections.some(section => section.page === 2 && section.startSec === 95) && longNote.chapters.at(-1).page === 3);

const mockCalls = [];
let mockCourseTitle = '高等数学 · 傅里叶变换';
const mockFetch = async (url, options) => {
  mockCalls.push({ url, options });
  return new Response(JSON.stringify({
    code: 0,
    data: {
      bvid: BV,
      title: mockCourseTitle,
      owner: { name: '数学公开课' },
      duration: 620,
      desc: '公开目录描述'.repeat(100),
      pages: mockCourseTitle.includes('十分P')
        ? Array.from({ length: 10 }, (_, index) => ({ page: index + 1, cid: 200 + index, part: `知识点 ${index + 1}`, duration: 210 + index }))
        : [
        { page: 1, cid: 101, part: '信号与频率', duration: 210 },
        { page: 2, cid: 102, part: '时域与频域', duration: 220 },
        { page: 3, cid: 103, part: '相位与叠加', duration: 190 },
      ],
    },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
const apiApp = express();
apiApp.use(express.json());
mountCourseRoutes(apiApp, { fetchImpl: mockFetch });
const apiServer = apiApp.listen(0, '127.0.0.1');
await new Promise(resolve => apiServer.once('listening', resolve));
const apiBase = `http://127.0.0.1:${apiServer.address().port}`;

async function postMeta(input, origin) {
  const response = await fetch(`${apiBase}/api/course/bilibili-meta`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify({ input }),
  });
  return { status: response.status, body: await response.json() };
}

const invalid = await postMeta('BV123');
ok('api-invalid-bvid-400', invalid.status === 400, invalid);
const shortLink = await postMeta('https://b23.tv/abc');
ok('api-short-link-400', shortLink.status === 400 && shortLink.body.error.includes('暂不支持短链跳转'), shortLink);
const callsBeforeCrossOrigin = mockCalls.length;
const crossOrigin = await postMeta(BV, 'https://evil.example');
ok('api-cross-origin-403', crossOrigin.status === 403 && mockCalls.length === callsBeforeCrossOrigin, crossOrigin);
const mockMeta = await postMeta(`https://m.bilibili.com/video/${BV}`);
ok('api-mock-multip-200', mockMeta.status === 200 && mockMeta.body.ok && mockMeta.body.pages.length === 3 && mockMeta.body.desc.length === 400, mockMeta.body.pages?.length);
ok('api-fetch-guard-options', mockCalls.length === 1 && mockCalls[0].url === `https://api.bilibili.com/x/web-interface/view?bvid=${BV}` && mockCalls[0].options.redirect === 'error' && mockCalls[0].options.signal instanceof AbortSignal, mockCalls[0]?.url);

const app = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
app.stderr.on('data', chunk => { serverLog += chunk.toString(); });
app.stdout.on('data', chunk => { serverLog += chunk.toString(); });
async function waitUp() {
  for (let i = 0; i < 80; i++) {
    try { const response = await fetch(BASE + 'api/health'); if (response.ok) return true; } catch { /* not ready */ }
    await sleep(150);
  }
  return false;
}
ok('server-8809-up', await waitUp(), serverLog.slice(-500));

const downloadDir = await mkdtemp(path.join(tmpdir(), 'esh-course-download-'));
let browser;
let page;
const consoleErrors = [];
const badResponses = [];
const mockedRequests = [];
const synthesisRequests = [];
const tutorRequests = [];
let failNextSynthesis = false;
let omitSynthesisPages = [];
let failSynthesisBatch = null;
let expectedSynthesisFailure = false;
let expectedTutorFailure = false;
let failNextTutor = null;
let synthesisResponseGate;
const synthesisBatchGates = new Map();
try {
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
  });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('console', message => {
    if (message.type() === 'error' && !(expectedSynthesisFailure && message.text().includes('503')) && !(expectedTutorFailure && message.text().includes('502'))) consoleErrors.push(message.text());
  });
  page.on('pageerror', error => consoleErrors.push(`pageerror: ${error.stack || error.message}`));
  page.on('response', response => {
    if (response.status() >= 400 && !(expectedSynthesisFailure && response.status() === 503 && response.url().endsWith('/api/course/synthesize')) && !(expectedTutorFailure && response.status() === 502 && response.url().endsWith('/api/tutor/turn/stream'))) badResponses.push(`${response.status()} ${response.url()}`);
  });
  page.on('dialog', dialog => dialog.accept());
  await page.setRequestInterception(true);
  page.on('request', async request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/course/bilibili-meta') {
      mockedRequests.push(request.url());
      return request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...mockMeta.body,
          title: mockCourseTitle,
          pages: mockCourseTitle.includes('十分P')
            ? Array.from({ length: 10 }, (_, index) => ({ page: index + 1, cid: 200 + index, part: `知识点 ${index + 1}`, duration: 210 + index }))
            : mockMeta.body.pages,
        }),
      });
    }
    if (pathname === '/api/course/synthesize') {
      synthesisRequests.push({ url: request.url(), body: request.postData() || '' });
      if (synthesisResponseGate) await synthesisResponseGate;
      if (failNextSynthesis) {
        failNextSynthesis = false;
        return request.respond({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: '模型服务返回 HTTP 401，请检查模型配置。' }),
        });
      }
      const requestBody = JSON.parse(request.postData() || '{}');
      const batchGate = synthesisBatchGates.get(requestBody.batchIndex);
      if (batchGate) await batchGate;
      if (failSynthesisBatch && requestBody.batchIndex === failSynthesisBatch) {
        return request.respond({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: '第 3 批模拟额度耗尽' }),
        });
      }
      const pages = requestBody.pages || [];
      const chapters = pages.filter(page => !omitSynthesisPages.includes(Number(page.page))).map(page => {
        const section = (requestBody.sections || []).find(item => Number(item.page) === Number(page.page));
        return {
          title: `AI 精编 ${page.part}`, page: page.page, startSec: section?.startSec || 0, ts: section?.ts || '00:00',
          keyPoints: [`AI精编P${page.page}`], formulas: [], pitfalls: [`P${page.page} 易错点`],
        };
      });
      const branches = chapters.slice(0, 1).map(chapter => ({
        label: chapter.title, page: chapter.page, startSec: chapter.startSec, ts: chapter.ts,
        children: [{ label: chapter.keyPoints[0], page: chapter.page, ts: chapter.ts, children: [] }],
      }));
      return request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...localNote,
          ok: true,
          source: 'model',
          style: requestBody.style,
          sourceMode: requestBody.sourceMode,
          summary: `AI 精编批次 ${requestBody.batchIndex || 1}`,
          ...(requestBody.batchIndex ? { batchIndex: requestBody.batchIndex, batchTotal: requestBody.batchTotal } : {}),
          takeaways: requestBody.batchIndex === 2 ? ['第二批独有AI结论'] : [],
          chapters,
          mindmap: { topic: requestBody.batchIndex === 4 ? '多元函数积分学速通' : requestBody.title, branches },
          glossary: chapters.map(chapter => ({ term: `P${chapter.page}术语`, definition: `P${chapter.page}定义`, page: chapter.page, ts: chapter.ts })),
          suggestedQuestions: chapters.map(chapter => ({ q: `P${chapter.page}追问`, page: chapter.page, ts: chapter.ts })),
          reviewCards: chapters.map(chapter => ({ title: `P${chapter.page}复习`, front: `P${chapter.page}问题`, back: `P${chapter.page}答案`, page: chapter.page, ts: chapter.ts })),
        }),
      });
    }
    if (pathname === '/api/tutor/turn/stream') {
      const body = request.postData() || '';
      tutorRequests.push({ url: request.url(), body });
      if (failNextTutor) {
        const failure = failNextTutor;
        const streamError = typeof failure === 'object';
        failNextTutor = null;
        return request.respond({
          status: streamError ? 200 : 502,
          contentType: streamError ? 'text/event-stream; charset=utf-8' : 'application/json',
          body: streamError
            ? `event: error\ndata: ${JSON.stringify({ error: failure.error })}\n\n`
            : JSON.stringify({ error: failure }),
        });
      }
      const isEvidenceQuestion = body.includes('只依据参考段落回答');
      const answer = isEvidenceQuestion
        ? body.includes('AI精编P10')
          ? '[P10] AI 预习讲义：P10 的核心公式与易错边界已列出（非原视频逐字稿）。'
          : '[P1] [01:35] 频域中的尖峰表示信号在这个频率上特别强。'
        : '模型追问：请解释频率尖峰为什么代表该频率分量更强。';
      return request.respond({
        status: 200,
        contentType: 'text/event-stream; charset=utf-8',
        body: `event: delta\ndata: ${JSON.stringify({ text: answer })}\n\nevent: done\ndata: ${JSON.stringify({ reply: answer, pedagogicalMove: isEvidenceQuestion ? 'evidence' : 'probe' })}\n\n`,
      });
    }
    return request.continue();
  });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });

  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(model => {
    localStorage.clear();
    localStorage.setItem('llmProfiles', JSON.stringify([model]));
    localStorage.setItem('llmActiveId', 'qa-model');
  }, MOCK_MODEL);
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);

  await page.evaluate(() => document.querySelector('.nav-item[data-view="learn"]').click());
  await page.waitForSelector('[data-action="open-course-ingest"]', { timeout: 15000 });
  ok('tutor-course-entry-visible', await page.evaluate(() => !!document.querySelector('[data-action="open-course-ingest"]')));
  await page.click('[data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-source', { timeout: 10000 });
  ok('course-tab-auto-selected', await page.evaluate(() => [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '网课收课')?.classList.contains('active')));
  ok('zero-courses-hide-select', await page.evaluate(() => !document.querySelector('.ph-course-select')));
  ok('main-disabled-before-transcript', await page.evaluate(() => document.querySelector('.ph-course-primary')?.disabled === true));

  const docxPath = path.join(downloadDir, 'minimal.docx');
  const docxBytes = storedZip({ 'word/document.xml': '<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>中文课程原文</w:t></w:r></w:p><w:p><w:r><w:t>English course paragraph</w:t></w:r></w:p></w:body></w:document>' });
  await writeFile(docxPath, docxBytes);
  const docxInput = await page.$('.ph-course-drop + input');
  await docxInput.uploadFile(docxPath);
  await page.waitForFunction(() => document.querySelector('.ph-course-textarea')?.value.includes('中文课程原文'));
  ok('course-docx-real-text', await page.evaluate(() => {
    const text = document.querySelector('.ph-course-textarea').value;
    const preview = document.querySelector('.ph-course-preview').textContent;
    return text.includes('中文课程原文') && text.includes('English course paragraph') && preview.includes('中文课程原文') && !text.includes('[object Object]') && !preview.includes('[object Object]');
  }));
  await page.evaluate(() => {
    const textarea = document.querySelector('.ph-course-textarea');
    textarea.value = '';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });

  const pdfPath = path.join(downloadDir, 'minimal.pdf');
  await writeFile(pdfPath, minimalPdf());
  const pdfInput = await page.$('.ph-course-drop + input');
  await pdfInput.uploadFile(pdfPath);
  await page.waitForFunction(() => document.querySelector('.ph-course-textarea')?.value.includes('PDF text layer'));
  ok('course-pdf-real-text', await page.evaluate(() => document.querySelector('.ph-course-textarea').value.includes('PDF text layer') && !document.querySelector('.ph-course-preview').textContent.includes('[object Object]')));
  ok('read-pdf-no-options-safe', await page.evaluate(async () => {
    const { readPdf } = await import('/src/views/pdf-import.js');
    const file = new File([Uint8Array.from(atob('JVBERi0xLjQKJSVFT0Y='), char => char.charCodeAt(0))], 'invalid.pdf');
    try { await readPdf(file); } catch (error) { return !/signal|onPage/.test(error.message); }
    return false;
  }));
  await page.evaluate(() => {
    const textarea = document.querySelector('.ph-course-textarea');
    textarea.value = '';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });

  await page.$eval('.ph-course-source-row input', (input, bvid) => {
    input.value = `https://www.bilibili.com/video/${bvid}`;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, BV);
  await page.waitForFunction(bvid => document.querySelector('.ph-course-source-row input')?.value === `https://www.bilibili.com/video/${bvid}`, {}, BV);
  const browserMetaResponse = page.waitForResponse(response => response.url().endsWith('/api/course/bilibili-meta'));
  await page.click('.ph-course-source-row button');
  await browserMetaResponse;
  await page.waitForFunction(() => document.querySelectorAll('.ph-course-page input').length === 3 && document.querySelector('.ph-course-meta')?.textContent.includes('数学公开课'), { timeout: 10000 });
  ok('browser-meta-multip', await page.evaluate(() => document.querySelectorAll('.ph-course-page input').length === 3 && document.querySelector('.ph-course-meta').textContent.includes('数学公开课')), await page.evaluate(() => ({ pages: document.querySelectorAll('.ph-course-page input').length, meta: document.querySelector('.ph-course-meta')?.textContent })));
  ok('course-pages-class-no-literal', await page.evaluate(() => !!document.querySelector('.ph-course-pages') && !document.body.textContent.includes('ph-course-pages')));
  await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.ph-course-page input')];
    boxes[0].click();
  });
  await page.waitForFunction(() => !document.querySelectorAll('.ph-course-page input')[0].checked);
  await page.evaluate(() => document.querySelectorAll('.ph-course-page input')[1].click());
  await page.waitForFunction(() => document.querySelectorAll('.ph-course-page input')[1].checked);

  await page.click('.ph-course-text-tools button');
  await page.waitForFunction(() => document.querySelectorAll('.ph-course-preview-item').length >= 2);
  const previewLinks = await page.evaluate(() => [...document.querySelectorAll('a.ph-course-ts')].map(link => ({ href: link.href, target: link.target, rel: link.rel })));
  ok('preview-safe-bilibili-links', previewLinks.length >= 2 && previewLinks.every(link => link.href.includes(`bilibili.com/video/${BV}?p=2&t=`) && link.target === '_blank' && link.rel.includes('noopener')), previewLinks);

  await page.evaluate(() => [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '错题导入')?.click());
  await page.waitForSelector('.ph-textarea');
  const mistakeDraft = await page.$eval('.ph-textarea', textarea => textarea.value);
  ok('course-draft-isolated', mistakeDraft === '', mistakeDraft);
  await page.evaluate(() => [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '网课收课')?.click());
  await page.waitForSelector('.ph-course-textarea');
  ok('course-draft-retained', await page.$eval('.ph-course-textarea', textarea => textarea.value.includes('傅里叶变换')));

  await page.click('.ph-course-actions button:nth-child(2)');
  await page.waitForFunction(() => document.querySelector('.ph-course-result')?.textContent.includes('已存入课程材料库'));
  ok('material-saved', await page.evaluate(() => {
    const materials = JSON.parse(localStorage.getItem('verifyMaterials') || '[]');
    return materials.length === 1 && materials[0].fileType === 'paste' && materials[0].paragraphs.length >= 3;
  }));

  await page.click('.ph-course-actions button:nth-child(3)');
  await page.waitForFunction(() => document.querySelector('.ph-course-result')?.textContent.includes('已生成并存入'));
  ok('review-cards-saved', await page.evaluate(() => {
    const cards = JSON.parse(localStorage.getItem('reviewCards') || '[]');
    return cards.length >= 3 && cards.length <= 5 && cards.every(card => card.module === 'course' && /\[\d{2}:\d{2}\]/.test(card.front));
  }));

  await page.click('.ph-course-actions button:nth-child(4)');
  let downloaded = false;
  for (let i = 0; i < 50; i++) {
    const files = await readdir(downloadDir);
    if (files.some(file => file.startsWith('网课笔记-') && file.endsWith('.md'))) { downloaded = true; break; }
    await sleep(100);
  }
  ok('markdown-downloaded', downloaded, await readdir(downloadDir));

  await page.evaluate(() => document.getElementById('packHubClose').click());
  await page.evaluate(() => document.querySelector('.nav-item[data-view="review"]').click());
  await page.waitForSelector('.rv-tabs', { timeout: 15000 });
  await page.evaluate(() => [...document.querySelectorAll('.rv-tab')].find(button => button.textContent.includes('全部卡片库'))?.click());
  await page.waitForSelector('.rv-lib-card');
  ok('review-course-module-registered', await page.evaluate(() => {
    const badge = document.querySelector('.rv-lib-card .rc-badge.rc-course');
    const option = [...document.querySelectorAll('.rv-select option')].some(item => item.value === 'course' && item.textContent === '网课收课');
    return badge?.textContent === '网课收课' && option;
  }));

  await page.evaluate(() => document.querySelector('.nav-item[data-view="learn"]').click());
  await page.waitForSelector('[data-action="open-course-ingest"]', { visible: true });
  await page.click('[data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  await page.click('.ph-course-primary');
  await page.waitForSelector('.course-workspace', { timeout: 15000 });
  const courseLayout = await page.evaluate(() => {
    const workspace = document.querySelector('.tutor-course-workspace');
    const oldMap = document.querySelector('#tutorMindmap');
    return {
      height: workspace?.getBoundingClientRect().height || 0,
      oldMapHidden: !!oldMap?.hidden && getComputedStyle(oldMap).display === 'none',
      duplicateChatHidden: !document.querySelector('#tutor-messages, .tutor-quick-actions, .tutor-input-area'),
      duplicateToolsHidden: !document.querySelector('[data-action="toggle-mindmap"], [data-action="studio-probe"]'),
      keptTools: !!document.querySelector('[data-action="toggle-visual"]') && !!document.querySelector('[data-action="gen-quiz"]') && !!document.querySelector('[data-action="export-note"]'),
    };
  });
  ok('course-workspace-full-height-exclusive', courseLayout.height >= 580 && courseLayout.oldMapHidden && courseLayout.duplicateChatHidden && courseLayout.duplicateToolsHidden && courseLayout.keptTools, courseLayout);
  ok('studio-course-context-and-goals', await page.evaluate(() => {
    const text = document.querySelector('.tutor-root').textContent;
    return text.includes('来自: 网课收课') && text.includes('梳理本节知识脉络') && text.includes('完成 3 道验收题自测');
  }));
  ok('course-workspace-active', await page.evaluate(() => {
    const workspace = document.querySelector('.course-workspace');
    return !!workspace && workspace.querySelectorAll('.course-ws-style').length === 4 && !workspace.querySelector('select');
  }));
  ok('course-workspace-safe-links', await page.evaluate(() => [...document.querySelectorAll('.course-workspace a')].every(link => /^https?:$/.test(new URL(link.href).protocol) && link.target === '_blank' && link.rel.includes('noopener'))));

  await page.evaluate(() => [...document.querySelectorAll('.course-ws-style')].find(button => button.textContent === '学术严谨')?.click());
  await page.waitForFunction(() => document.querySelector('.course-ws-style.active')?.textContent === '学术严谨');
  const synthesisResponse = page.waitForResponse(response => response.url().endsWith('/api/course/synthesize'));
  await page.click('[data-action="course-synthesize"]');
  await synthesisResponse;
  await page.waitForFunction(() => document.querySelector('.course-ws-status')?.textContent.includes('AI 精编完成'));
  const synthesisRequest = JSON.parse(synthesisRequests.at(-1).body);
  ok('course-synthesis-configured-style-and-model', synthesisRequest.style === 'academic' && synthesisRequest.llmConfig?.model === 'qa-model' && synthesisRequest.sections.some(section => section.ts === '01:35'), synthesisRequest.style);
  ok('course-synthesis-key-not-persisted', await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.sessions?.some(session => session.courseNote) && !JSON.stringify(saved.sessions.map(session => session.courseNote)).includes('apiKey') && !JSON.stringify(saved.sessions.map(session => session.courseNote)).includes('test-key');
  }));

  await page.click('[data-course-tab="mindmap"]');
  await page.waitForSelector('.course-ws-map svg');
  const previewLayout = () => page.evaluate(() => {
    const wrap = document.querySelector('.course-ws-mindmap');
    const map = document.querySelector('.course-ws-map');
    const preview = document.querySelector('[data-course-node-preview]');
    return {
      hidden: preview?.hidden === true,
      display: preview ? getComputedStyle(preview).display : '',
      wrapWidth: wrap?.getBoundingClientRect().width || 0,
      mapWidth: map?.getBoundingClientRect().width || 0,
      columns: wrap ? getComputedStyle(wrap).gridTemplateColumns : '',
    };
  });
  const collapsedLayout = await previewLayout();
  await page.click('.course-ws-map svg g[role="button"]');
  await page.waitForSelector('[data-course-node-preview]:not([hidden])');
  const expandedLayout = await previewLayout();
  await page.click('[aria-label="收起节点速览"]');
  const buttonCollapsedLayout = await previewLayout();
  await page.click('.course-ws-map svg g[role="button"]');
  await page.waitForSelector('[data-course-node-preview]:not([hidden])');
  await page.click('.course-ws-map .mm-svg-box', { offset: { x: 3, y: 3 } });
  const blankCollapsedLayout = await previewLayout();
  await page.click('.course-ws-map svg g[role="button"]');
  await page.waitForSelector('[data-course-node-preview]:not([hidden])');
  await page.keyboard.press('Escape');
  const escapeCollapsedLayout = await previewLayout();
  await page.click('.course-ws-map svg g[role="button"]');
  await page.waitForSelector('[data-course-node-preview]:not([hidden])');
  const previewInteraction = await page.evaluate(() => {
    const preview = document.querySelector('[data-course-node-preview]');
    return {
      text: preview?.textContent?.trim() || '',
      hasTimestamp: !!preview?.querySelector('.course-ws-timestamp'),
      hasAsk: [...(preview?.querySelectorAll('button') || [])].some(button => button.textContent === '围绕此节点问 AI'),
    };
  });
  const fullWidth = layout => layout.hidden && layout.display === 'none' && layout.wrapWidth > 0 && Math.abs(layout.wrapWidth - layout.mapWidth) <= 1;
  ok('course-mindmap-preview-toggle-and-full-width', fullWidth(collapsedLayout) && !expandedLayout.hidden && expandedLayout.mapWidth < expandedLayout.wrapWidth
    && fullWidth(buttonCollapsedLayout) && fullWidth(blankCollapsedLayout) && fullWidth(escapeCollapsedLayout)
    && previewInteraction.text.length > 0 && previewInteraction.hasTimestamp && previewInteraction.hasAsk, {
      collapsed: collapsedLayout, expanded: expandedLayout, buttonCollapsed: buttonCollapsedLayout,
      blankCollapsed: blankCollapsedLayout, escapeCollapsed: escapeCollapsedLayout, previewInteraction,
    });
  const mindmapGeometry = await page.evaluate(() => {
    const svg = document.querySelector('.course-ws-map svg');
    const text = svg?.textContent || '';
    const overflow = [];
    for (const group of svg?.querySelectorAll('g') || []) {
      const rect = group.querySelector('rect');
      const label = group.querySelector('text');
      if (!rect || !label) continue;
      const box = label.getBBox();
      const capsule = rect.getBBox();
      if (box.x < capsule.x - 0.5 || box.x + box.width > capsule.x + capsule.width + 0.5 || box.y < capsule.y - 0.5 || box.y + box.height > capsule.y + capsule.height + 0.5) {
        overflow.push({ text: label.textContent, box: { x: box.x, y: box.y, width: box.width, height: box.height }, capsule: { x: capsule.x, y: capsule.y, width: capsule.width, height: capsule.height } });
      }
    }
    return { metadataFree: !text.includes('所选分P') && !/https?:\/\//.test(text), overflow };
  });
  ok('course-mindmap-metadata-free', mindmapGeometry.metadataFree, mindmapGeometry);
  ok('course-mindmap-labels-fit', mindmapGeometry.overflow.length === 0, mindmapGeometry.overflow);
  const mathMindmap = await page.evaluate(async formula => {
    const { mountCourseWorkspace } = await import('/modules/tutor/course-workspace.js');
    const host = document.createElement('div');
    document.body.append(host);
    const uiState = { tab: 'mindmap' };
    const originalRenderMath = window.renderMathInElement;
    const mathOptions = [];
    window.renderMathInElement = (element, options) => {
      mathOptions.push(options);
      return originalRenderMath(element, options);
    };
    const note = {
      title: '导数定义', summary: '导数定义', source: 'local', sourceMode: 'transcript', style: 'exam',
      sections: [{ id: 'math-section', page: 1, startSec: 0, ts: '00:00', text: '导数定义', sourceKind: 'subtitle' }],
      chapters: [{ id: 'math-chapter', title: '导数定义', page: 1, startSec: 0, ts: '00:00', sourceKind: 'subtitle', sectionIds: ['math-section'], keyPoints: [], formulas: [], pitfalls: [] }],
      mindmap: {
        topic: '导数定义',
        branches: [{
          label: '核心概念', page: 1, startSec: 0, ts: '00:00', sourceKind: 'subtitle',
          children: [{ label: formula, detail: formula, page: 1, startSec: 0, ts: '00:00', children: [] }],
        }],
      },
      takeaways: [], glossary: [], qa: [], reviewCards: [], annotations: {}, materials: [], pages: [{ page: 1 }],
    };
    let workspace;
    try {
      workspace = mountCourseWorkspace(host, { id: 'math-mindmap-render', title: note.title, courseNote: note }, {}, uiState);
      const svg = host.querySelector('.course-ws-map svg');
      const svgText = svg?.textContent || '';
      const formulaNode = [...(svg?.querySelectorAll('g[role="button"]') || [])].find(node => node.querySelector('text')?.textContent.includes("f'(x)=lim"));
      formulaNode?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const preview = host.querySelector('[data-course-node-preview]');
      return {
        sourceFree: !svgText.includes('$') && !svgText.includes('\\frac') && !svgText.includes('\\lim'),
        hasReadableLabel: svgText.includes("f'(x)=lim") && svgText.includes('→') && svgText.includes('(f(x+h)-f(x))/(h)'),
        previewVisible: preview?.hidden === false,
        katexRendered: !!preview?.querySelector('.katex') && !preview.querySelector('.katex-error'),
        duplicateDetailCount: preview?.querySelectorAll('.course-ws-node-detail').length || 0,
        originalDetailPreserved: uiState.activeNode?.detail === formula,
        safeMathOptions: mathOptions.length > 0 && mathOptions.every(options => options.trust === false),
      };
    } finally {
      workspace?.destroy();
      window.renderMathInElement = originalRenderMath;
      host.remove();
    }
  }, derivativeMathLabel);
  ok('course-mindmap-math-svg-and-safe-preview', mathMindmap.sourceFree && mathMindmap.hasReadableLabel && mathMindmap.previewVisible
    && mathMindmap.katexRendered && mathMindmap.duplicateDetailCount === 0 && mathMindmap.originalDetailPreserved && mathMindmap.safeMathOptions, mathMindmap);

  const nodeQuestionRequests = tutorRequests.length;
  const nodeAnswerResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('.course-ws-node-ask');
  await nodeAnswerResponse;
  await page.waitForFunction(() => document.querySelector('[data-course-tab="evidence"]')?.getAttribute('aria-selected') === 'true' && document.querySelector('[data-course-answer]')?.textContent.includes('[P1]') && !!document.querySelector('.course-ws-evidence'));
  const nodeQuestionRequest = JSON.parse(tutorRequests.at(-1).body);
  ok('course-node-ask-ai-three-way-link', tutorRequests.length === nodeQuestionRequests + 1 && nodeQuestionRequest.userText.includes('核心原理与易错点') && nodeQuestionRequest.llmConfig?.model === 'qa-model', nodeQuestionRequest.userText.slice(0, 120));
  ok('course-node-answer-and-evidence', await page.evaluate(() => {
    const answer = document.querySelector('[data-course-answer]')?.textContent || '';
    const cards = [...document.querySelectorAll('.course-ws-evidence')];
    return answer.includes('[P1]') && cards.length > 0 && cards.every(card => (card.textContent || '').trim().length > 0);
  }));

  await page.click('[data-course-answer] [data-course-citation="[P1]"]');
  await page.waitForFunction(() => document.querySelector('[data-course-tab="lecture"]')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('[data-course-chapter-detail].is-located'));
  ok('course-answer-page-citation-locates-chapter', await page.evaluate(() => {
    const detail = document.querySelector('[data-course-chapter-detail]');
    return !!detail?.querySelector('.course-ws-timestamp') && detail.classList.contains('is-located');
  }));

  await page.click('[data-course-tab="evidence"]');
  await page.type('.course-ws-question', '频域尖峰为什么更强');
  const requestsBeforeSubmit = tutorRequests.length;
  const evidenceResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('[data-action="course-ask"]');
  await evidenceResponse;
  await page.waitForFunction(() => document.querySelector('[data-course-answer]')?.textContent.includes('[P1]'));
  await sleep(50);
  const evidenceRequest = JSON.parse(tutorRequests.at(-1).body);
  ok('course-evidence-submit-single-request', tutorRequests.length === requestsBeforeSubmit + 1, { before: requestsBeforeSubmit, after: tutorRequests.length });
  ok('course-bm25-evidence-ui', await page.evaluate(() => [...document.querySelectorAll('.course-ws-evidence')].some(card => card.textContent.includes('尖峰')) && !!document.querySelector('.course-ws-evidence .course-ws-ref')));
  ok('course-qa-grounding-request', evidenceRequest.context.includes('尖峰') && evidenceRequest.userText.includes('只依据参考段落回答') && evidenceRequest.llmConfig?.model === 'qa-model', evidenceRequest.context.slice(0, 120));
  ok('course-current-and-history-citations-clickable', await page.evaluate(() => !!document.querySelector('[data-course-answer] [data-course-citation="[P1]"]') && !!document.querySelector('.course-ws-qa-history [data-course-citation="[P1]"]') && !!document.querySelector('.course-ws-qa-history [data-course-citation="[01:35]"]')));
  await page.click('.course-ws-qa-history [data-course-citation="[01:35]"]');
  await page.waitForFunction(() => document.querySelector('[data-course-tab="lecture"]')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('[data-course-chapter-detail].is-located'));
  ok('course-history-timestamp-locates-chapter', await page.evaluate(() => !!document.querySelector('[data-course-chapter-detail].is-located .course-ws-timestamp')));

  await page.click('[data-course-tab="evidence"]');
  await page.$eval('.course-ws-question', input => { input.value = '频域尖峰报错后如何解释'; });
  expectedTutorFailure = true;
  failNextTutor = '模拟额度耗尽（test-key），请稍后重试';
  const tutorFailureResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('[data-action="course-ask"]');
  await tutorFailureResponse;
  await page.waitForFunction(() => document.querySelector('[data-course-answer]')?.textContent.includes('AI 问答暂未完成'));
  expectedTutorFailure = false;
  const tutorFailure = await page.evaluate(() => {
    const answer = document.querySelector('[data-course-answer]')?.textContent || '';
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const session = saved.sessions?.find(item => item.id === saved.activeSessionId);
    return {
      answer,
      hasModel: answer.includes('qa-model'),
      hasReason: answer.includes('模拟额度耗尽') && answer.includes('请稍后重试'),
      hasEvidencePrompt: answer.includes('已先列出检索到的讲义依据，可直接重试'),
      hasEvidence: answer.includes('[P1]') && !!document.querySelector('.course-ws-evidence'),
      misleadingModelHint: answer.includes('可配置模型获得连贯推导'),
      leakedKey: answer.includes('test-key'),
      savedAnswer: session?.courseNote?.qa?.at(-1)?.answer || '',
    };
  });
  ok('course-model-failure-shows-real-reason-and-evidence', tutorFailure.hasModel && tutorFailure.hasReason && tutorFailure.hasEvidencePrompt && tutorFailure.hasEvidence && !tutorFailure.misleadingModelHint && !tutorFailure.leakedKey && tutorFailure.savedAnswer === tutorFailure.answer, tutorFailure);

  const retryResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('[data-action="course-ask"]');
  await retryResponse;
  await page.waitForFunction(() => document.querySelector('[data-course-answer]')?.textContent.includes('[P1]') && !document.querySelector('[data-course-answer]')?.textContent.includes('AI 问答暂未完成'));
  ok('course-model-failure-can-retry-successfully', true);

  await page.click('[data-course-tab="lecture"]');
  await page.waitForSelector('.course-ws-annotation-input');
  await page.type('.course-ws-annotation-input', '尖峰口诀：先看频率，再查幅度。');
  ok('course-annotation-auto-persisted', await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const session = saved.sessions?.find(item => item.courseNote);
    return Object.values(session?.courseNote?.annotations || {}).some(value => value.includes('先看频率，再查幅度'));
  }));
  await page.evaluate(() => {
    const search = document.querySelector('[data-course-lecture-search]');
    search.value = '尖峰口诀';
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => document.querySelector('.course-ws-search-count')?.textContent.includes('1 章'));
  ok('course-lecture-search-filters-chapters', await page.evaluate(() => document.querySelectorAll('.course-ws-chapter').length === 1 && document.querySelector('.course-ws-chapter-detail')?.textContent.includes('傅里叶变换')));
  await page.evaluate(() => {
    const search = document.querySelector('[data-course-lecture-search]');
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForSelector('[data-course-lecture-search]');
  const chapterAskResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('.course-ws-chapter-ask');
  await chapterAskResponse;
  await page.waitForFunction(() => document.querySelector('[data-course-tab="evidence"]')?.getAttribute('aria-selected') === 'true' && document.querySelector('[data-course-answer]')?.textContent.includes('[P1]'));
  ok('course-chapter-ask-shortcut', await page.evaluate(() => document.querySelector('.course-ws-question')?.value.includes('核心原理与易错点')));

  for (const file of await readdir(downloadDir)) if (file.endsWith('.md')) await rm(path.join(downloadDir, file), { force: true });
  await page.click('[data-action="export-note"]');
  let topExportFile = '';
  for (let i = 0; i < 50; i++) {
    const file = (await readdir(downloadDir)).find(item => item.endsWith('.md'));
    if (file) { topExportFile = file; break; }
    await sleep(100);
  }
  const topExportMarkdown = topExportFile ? await readFile(path.join(downloadDir, topExportFile), 'utf8') : '';
  ok('course-topbar-export-full-note', topExportMarkdown.includes('我的批注 / 口诀') && topExportMarkdown.includes('先看频率，再查幅度') && topExportMarkdown.includes('循证问答') && topExportMarkdown.includes('课程原文'), topExportFile);

  await page.click('[data-course-tab="review"]');
  const reviewCountBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('reviewCards') || '[]').length + JSON.parse(localStorage.getItem('tutor-review-cards') || '[]').length);
  await page.evaluate(() => document.querySelector('.course-ws-review-card')?.click());
  ok('course-review-card-flip', await page.evaluate(() => document.querySelector('.course-ws-review-card')?.classList.contains('flipped')));
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-review-actions button')].find(button => button.textContent === '全部存入复习中心')?.click());
  const reviewCountAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('reviewCards') || '[]').length + JSON.parse(localStorage.getItem('tutor-review-cards') || '[]').length);
  ok('course-review-cards-saved', reviewCountAfter > reviewCountBefore, { reviewCountBefore, reviewCountAfter });
  for (const file of await readdir(downloadDir)) if (file.endsWith('.md')) await rm(path.join(downloadDir, file), { force: true });
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-review-actions button')].find(button => button.textContent === '导出讲义 Markdown')?.click());
  let workspaceExported = false;
  for (let i = 0; i < 50; i++) {
    const files = await readdir(downloadDir);
    if (files.some(file => file.endsWith('.md'))) { workspaceExported = true; break; }
    await sleep(100);
  }
  ok('course-workspace-markdown-export', workspaceExported, await readdir(downloadDir));

  await page.click('[data-course-tab="lecture"]');
  failNextSynthesis = true;
  expectedSynthesisFailure = true;
  const fallbackResponse = page.waitForResponse(response => response.url().endsWith('/api/course/synthesize'));
  await page.click('[data-action="course-synthesize"]');
  await fallbackResponse;
  await page.waitForFunction(() => document.querySelector('.course-ws-synthesis-status')?.textContent.includes('AI 精编失败'));
  expectedSynthesisFailure = false;
  ok('course-synthesis-failure-preserves-current-note', await page.evaluate(() => document.querySelector('.course-ws-synthesis-status')?.textContent.includes('AI 精编失败（qa-model）') && JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(session => session.id === JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId)?.courseNote?.source === 'model'));
  ok('course-synthesis-failure-shows-upstream-reason-in-chapter', await page.$eval('.course-ws-synthesis-status', status => status.textContent.includes('HTTP 401')));

  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluate(() => document.body.classList.add('light'));
  await page.click('[data-course-tab="mindmap"]');
  await page.waitForSelector('.course-ws-map svg');
  const lightSvgContrast = await page.evaluate(() => {
    const texts = [...document.querySelectorAll('.course-ws-map svg g[role="button"] text')];
    const leaf = texts.find(text => text.getAttribute('fill') === 'var(--text)');
    const fill = getComputedStyle(leaf).fill;
    const background = getComputedStyle(document.querySelector('.course-ws-map .mm-svg-box')).backgroundColor;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    const rgb = color => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const luminance = color => {
      const values = rgb(color).map(value => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
    };
    const textLuminance = luminance(fill);
    const backgroundLuminance = luminance(background);
    return {
      fill,
      dynamicFill: leaf.getAttribute('fill'),
      rgb: rgb(fill),
      contrast: (Math.max(textLuminance, backgroundLuminance) + 0.05) / (Math.min(textLuminance, backgroundLuminance) + 0.05),
    };
  });
  ok('course-svg-light-theme-leaf-contrast', lightSvgContrast.dynamicFill === 'var(--text)' && lightSvgContrast.contrast >= 4.5 && lightSvgContrast.rgb.reduce((sum, value) => sum + value, 0) < 600, lightSvgContrast);
  const darkSvgFill = await page.evaluate(() => {
    document.body.classList.remove('light');
    const texts = [...document.querySelectorAll('.course-ws-map svg g[role="button"] text')];
    const leaf = texts.find(text => text.getAttribute('fill') === 'var(--text)');
    return getComputedStyle(leaf).fill;
  });
  ok('course-svg-theme-switch-live', darkSvgFill !== lightSvgContrast.fill, { light: lightSvgContrast.fill, dark: darkSvgFill });
  for (const file of await readdir(downloadDir)) if (file.endsWith('.svg')) await rm(path.join(downloadDir, file), { force: true });
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-map .mm-btn')].find(button => button.textContent.includes('导出 SVG'))?.click());
  let svgExportFile = '';
  for (let i = 0; i < 50; i++) {
    const file = (await readdir(downloadDir)).find(item => item.endsWith('.svg'));
    if (file) { svgExportFile = file; break; }
    await sleep(100);
  }
  const svgExport = svgExportFile ? await readFile(path.join(downloadDir, svgExportFile), 'utf8') : '';
  ok('course-svg-export-static-colors', !!svgExportFile && !svgExport.includes('var(--') && svgExport.includes('fill=') && svgExport.includes('stroke='), svgExportFile);

  await page.click('[data-course-tab="evidence"]');
  await page.type('.course-ws-question', '请总结频域尖峰');
  const isolationFirstResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('[data-action="course-ask"]');
  await isolationFirstResponse;
  await page.waitForSelector('[data-course-answer]');
  const firstCourseId = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId);
  await page.click('.tutor-chat-header [data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  await page.evaluate(() => document.querySelector('.ph-course-primary')?.click());
  await page.waitForFunction(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.activeSessionId === id && saved.sessions.filter(session => session.courseNote).length === 1 && !document.querySelector('#packHubOverlay').classList.contains('open');
  }, {}, firstCourseId);
  ok('course-reingest-unchanged-reuses-session', await page.evaluate(id => JSON.parse(localStorage.getItem('tutor-module-state')).sessions.filter(session => session.courseNote).length === 1 && JSON.parse(localStorage.getItem('tutor-module-state')).activeSessionId === id, firstCourseId));
  await page.click('.tutor-chat-header [data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  const recreateResponse = page.waitForResponse(response => response.url().endsWith('/api/course/bilibili-meta'));
  await page.click('.ph-course-source-row button');
  await recreateResponse;
  await page.waitForFunction(() => {
    const action = document.querySelector('#packHubOverlay.open .ph-course-primary');
    return action && !action.disabled && action.textContent.includes('进入研学工作台');
  });
  await page.evaluate(() => document.querySelector('.ph-course-primary')?.click());
  await page.waitForFunction(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.activeSessionId !== id && !!saved.sessions?.find(session => session.id === saved.activeSessionId)?.courseNote;
  }, {}, firstCourseId);
  await page.waitForSelector('.course-workspace');
  const secondCourseId = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId);
  await page.waitForSelector('[data-course-tab="mindmap"]', { visible: true });
  await page.evaluate(() => document.querySelector('[data-course-tab="mindmap"]')?.click());
  await page.waitForFunction(() => document.querySelector('[data-course-tab="mindmap"]')?.getAttribute('aria-selected') === 'true');
  const secondSelectedNode = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('.course-ws-map g[role="button"]')];
    nodes[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return document.querySelector('[data-course-node-preview] strong')?.textContent || '';
  });
  await page.evaluate(id => document.querySelector(`[data-session="${id}"]`)?.click(), firstCourseId);
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId === id, {}, firstCourseId);
  await page.waitForFunction(() => document.querySelector('[data-course-tab="evidence"]')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('[data-course-answer]') && !!document.querySelector('.course-ws-evidence'));
  ok('course-state-isolated-by-session-id', firstCourseId !== secondCourseId && await page.evaluate(() => !!document.querySelector('[data-course-answer]')?.textContent.includes('[P1]') && !!document.querySelector('.course-ws-evidence')));
  await page.evaluate(id => document.querySelector(`[data-session="${id}"]`)?.click(), secondCourseId);
  await page.waitForFunction(() => document.querySelector('[data-course-tab="mindmap"]')?.getAttribute('aria-selected') === 'true');
  await page.waitForSelector('.course-ws-map svg');
  ok('course-selected-node-isolated-by-session-id', await page.evaluate(label => document.querySelector('[data-course-node-preview] strong')?.textContent === label, secondSelectedNode), secondSelectedNode);

  const overflows = [];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewport({ width, height });
    for (const light of [false, true]) {
      await page.evaluate(value => document.body.classList.toggle('light', value), light);
      await page.evaluate(() => {
        document.getElementById('packsBtn').click();
        document.getElementById('phTabImport').click();
        const tab = [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '网课收课');
        tab?.click();
      });
      await page.waitForSelector('#packHubOverlay.open .ph-course-source');
      await sleep(150);
      const geometry = await page.evaluate(() => {
        const modal = document.querySelector('.ph-modal');
        const main = document.querySelector('.main');
        const mr = modal.getBoundingClientRect();
        const ar = main.getBoundingClientRect();
        return {
          viewport: window.innerWidth,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          modalOverflow: modal.scrollWidth - modal.clientWidth,
          modalRight: mr.right,
          mainRight: ar.right,
        };
      });
      if (geometry.docOverflow > 1 || geometry.modalOverflow > 1 || geometry.modalRight > geometry.viewport + 1 || geometry.mainRight > geometry.viewport + 1) {
        overflows.push({ width, light, ...geometry });
      }
      await page.evaluate(() => document.getElementById('packHubClose').click());
    }
  }
  ok('zero-h-overflow-desktop-mobile-themes', overflows.length === 0, overflows);
  const workspaceOverflows = [];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewport({ width, height });
    await page.evaluate(() => document.querySelector('.nav-item[data-view="learn"]').click());
    await page.waitForSelector('.course-workspace');
    for (const light of [false, true]) {
      await page.evaluate(value => document.body.classList.toggle('light', value), light);
      const geometry = await page.evaluate(() => {
        const workspace = document.querySelector('.course-workspace');
        return {
          viewport: window.innerWidth,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          workspaceOverflow: workspace.scrollWidth - workspace.clientWidth,
        };
      });
      if (geometry.docOverflow > 1 || geometry.workspaceOverflow > 1) workspaceOverflows.push({ width, light, ...geometry });
    }
  }
  ok('course-workspace-no-h-overflow', workspaceOverflows.length === 0, workspaceOverflows);

  await page.setViewport({ width: 1440, height: 900 });
  await page.click('[data-mode="free"]');
  await page.waitForSelector('[data-action="start-free"]');
  await page.type('[data-field="topic"]', '普通自由研学回归');
  await page.click('[data-action="start-free"]');
  await page.waitForFunction(() => document.querySelector('.tutor-root')?.textContent.includes('普通自由研学回归'));
  ok('free-session-without-course-workspace', await page.evaluate(() => !document.querySelector('.course-workspace') && !!document.querySelector('.tutor-chat-header') && !!document.querySelector('#tutor-messages') && !!document.querySelector('.tutor-quick-actions') && !!document.querySelector('.tutor-input-area') && !!document.querySelector('[data-action="toggle-mindmap"]') && !!document.querySelector('[data-action="studio-probe"]')));
  await page.click('[data-mode="feynman"]');
  await page.waitForSelector('[data-action="start-feynman-free"]');
  await page.type('[data-field="feynman-topic"]', '熵为什么增加');
  await page.click('[data-action="start-feynman-free"]');
  await page.waitForFunction(() => document.querySelector('.tutor-root')?.textContent.includes('费曼讲解：熵为什么增加'));
  ok('feynman-session-without-course-workspace', await page.evaluate(() => !document.querySelector('.course-workspace') && !!document.querySelector('.tutor-feynman-badge') && !!document.querySelector('#tutor-messages') && !!document.querySelector('.tutor-input-area') && !!document.querySelector('[data-action="toggle-mindmap"]') && !!document.querySelector('[data-action="studio-probe"]') && document.querySelector('.tutor-root')?.textContent.includes('零基础追问')));
  await page.setViewport({ width: 390, height: 844 });
  await page.evaluate(() => document.querySelector('[data-mode="free"]')?.click());
  await page.waitForSelector('[data-action="start-free"]');
  await page.evaluate(() => {
    if (document.querySelector('.tutor-layout')?.classList.contains('left-collapsed')) document.querySelector('[data-action="toggle-left"]')?.click();
  });
  await page.waitForFunction(() => !document.querySelector('.tutor-layout')?.classList.contains('left-collapsed'));
  const mobilePreviousSessionId = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId);
  await page.evaluate(() => document.querySelector('[data-action="open-course-ingest"]')?.click());
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  await page.evaluate(() => document.querySelector('.ph-course-primary')?.click());
  await page.waitForFunction(id => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.activeSessionId !== id && !!saved.sessions?.find(session => session.id === saved.activeSessionId)?.courseNote && document.querySelector('.tutor-layout')?.classList.contains('left-collapsed') && !!document.querySelector('.course-workspace');
  }, {}, mobilePreviousSessionId);
  ok('course-mobile-auto-collapses-mentor-drawer', await page.evaluate(() => document.querySelector('.tutor-layout')?.classList.contains('left-collapsed') && !document.querySelector('#tutor-messages, .tutor-input-area') && document.querySelector('.tutor-course-workspace')?.getBoundingClientRect().height >= 580));

  await page.setViewport({ width: 1440, height: 900 });
  mockCourseTitle = '高等数学速成课！！';
  await page.evaluate(() => document.querySelector('[data-action="open-course-ingest"]')?.click());
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  await page.evaluate(() => {
    const title = document.querySelector('.ph-course-title');
    title.value = '';
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const outlineMetaResponse = page.waitForResponse(response => response.url().endsWith('/api/course/bilibili-meta'));
  await page.click('.ph-course-source-row button');
  await outlineMetaResponse;
  await page.waitForFunction(() => document.querySelector('.ph-course-meta-title strong')?.textContent === '高等数学速成课！！');
  await page.evaluate(() => {
    const textarea = document.querySelector('.ph-course-textarea');
    textarea.value = '';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  for (const [index, checked] of [true, true, false].entries()) {
    const current = await page.evaluate(index => document.querySelectorAll('.ph-course-page input')[index].checked, index);
    if (current !== checked) await page.evaluate(index => document.querySelectorAll('.ph-course-page input')[index].click(), index);
    await page.waitForFunction(({ index, checked }) => document.querySelectorAll('.ph-course-page input')[index]?.checked === checked, {}, { index, checked });
  }
  await page.waitForFunction(() => document.querySelector('.ph-course-primary')?.textContent.includes('按已选 2 个分P进入研学工作台'));
  ok('outline-mode-unlocks-all-actions', await page.evaluate(() => [...document.querySelectorAll('.ph-course-actions button')].every(button => !button.disabled) && document.querySelector('.ph-course-preview .ph-card-head').textContent.includes('已选 2 个分P目录（无字幕模式）')));
  ok('outline-auto-synthesize-default-checked', await page.evaluate(() => document.querySelector('[data-action="course-auto-synthesize"]')?.checked === true));
  await page.evaluate(async () => {
    const store = await import('/src/store.js');
    store.removeProfile('qa-model');
    [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '错题导入')?.click();
  });
  await page.waitForSelector('.ph-textarea');
  await page.evaluate(() => [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '网课收课')?.click());
  await page.waitForSelector('.ph-course-source');
  ok('outline-no-model-hides-auto-synthesize', await page.evaluate(() => !document.querySelector('[data-action="course-auto-synthesize"]')));
  await page.evaluate(async model => {
    const store = await import('/src/store.js');
    store.upsertProfile(model);
    [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '错题导入')?.click();
  }, MOCK_MODEL);
  await page.waitForSelector('.ph-textarea');
  await page.evaluate(() => [...document.querySelectorAll('.ph-imp-tab')].find(button => button.textContent === '网课收课')?.click());
  await page.waitForSelector('[data-action="course-auto-synthesize"]');
  ok('outline-model-restored-auto-synthesize-checked', await page.evaluate(() => document.querySelector('[data-action="course-auto-synthesize"]')?.checked === true));
  await page.evaluate(() => {
    const checkbox = document.querySelector('[data-action="course-auto-synthesize"]');
    if (checkbox?.checked) checkbox.click();
  });
  const outlinePreviewLinks = await page.evaluate(() => [...document.querySelectorAll('.ph-course-preview a.ph-course-ts')].map(link => link.href));
  ok('outline-preview-page-links', outlinePreviewLinks.length === 2 && outlinePreviewLinks[0] === `https://www.bilibili.com/video/${BV}?p=1` && outlinePreviewLinks[1] === `https://www.bilibili.com/video/${BV}?p=2`, outlinePreviewLinks);
  const synthesisBeforeOutline = synthesisRequests.length;
  await page.click('[data-action="course-outline-enter"]');
  await page.waitForFunction(() => document.querySelector('.course-workspace')?.textContent.includes('高等数学速成课！！') && document.querySelector('.course-workspace')?.textContent.includes('公开分P目录'));
  await page.waitForSelector('.course-ws-chapter-heading a.course-ws-page-link');
  ok('outline-workspace-two-chapters', await page.evaluate(bvid => {
    const workspace = document.querySelector('.course-workspace');
    const links = [...workspace.querySelectorAll('.course-ws-chapter-heading a.course-ws-page-link')].map(link => link.href);
    return workspace.querySelectorAll('[data-course-chapter]').length === 2 && links.length === 1 && links[0] === `https://www.bilibili.com/video/${bvid}?p=1` && workspace.textContent.includes('公开分P目录') && !workspace.textContent.includes('[object Object]');
  }, BV));
  ok('outline-auto-synthesize-unchecked-does-not-trigger', synthesisRequests.length === synthesisBeforeOutline && await page.evaluate(() => {
    const note = JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(item => item.id === JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId)?.courseNote;
    return note?.autoSynthesize === false && !!document.querySelector('[data-action="course-outline-synthesize"]');
  }), synthesisRequests.length - synthesisBeforeOutline);
  const outlineCopyCheck = await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const note = saved.sessions?.find(item => item.id === saved.activeSessionId)?.courseNote;
    const punctuationOnly = /^[\s。！？!?；;，,、.…—–-]+$/;
    const visibleCore = [...document.querySelectorAll('.course-ws-takeaways li, .course-ws-chapter-detail .course-ws-points li')].map(item => item.textContent.trim());
    const generated = [...(note?.takeaways || []), ...(note?.chapters || []).flatMap(chapter => chapter.keyPoints || [])];
    return {
      title: note?.title,
      workspaceHasTitle: document.querySelector('.course-workspace')?.textContent.includes('高等数学速成课！！'),
      visibleCore,
      generated,
      firstPoint: note?.chapters?.[0]?.keyPoints?.[0],
      valid: note?.title === '高等数学速成课！！' && document.querySelector('.course-workspace')?.textContent.includes('高等数学速成课！！') && visibleCore.every(text => text && !punctuationOnly.test(text) && !text.includes('分P序号：')) && generated.every(text => !punctuationOnly.test(text) && !text.includes('分P序号：')) && note?.chapters?.[0]?.keyPoints?.[0] === '本集主题：信号与频率（时长 03:30）',
    };
  });
  ok('outline-exclamation-title-human-copy', outlineCopyCheck.valid, outlineCopyCheck);
  ok('outline-rail-without-duplicate-page-capsules', await page.evaluate(() => {
    const rail = document.querySelector('.course-ws-chapter-rail');
    const buttons = [...rail.querySelectorAll('.course-ws-chapter')];
    return rail.querySelectorAll('a.course-ws-page-link').length === 0 && buttons.map(button => button.querySelector('.course-ws-chapter-ts')?.textContent).join('|') === 'P1 · 03:30|P2 · 03:40' && buttons.map(button => button.querySelector('.course-ws-chapter-title')?.textContent).join('|') === '信号与频率|时域与频域';
  }));
  ok('outline-local-placeholder-not-labeled-ai', await page.evaluate(() => document.querySelector('.course-ws-source-meta')?.textContent.includes('公开分P目录（尚未 AI 精编）') && !document.querySelector('.course-workspace')?.textContent.includes('AI 预习提纲')));
  ok('outline-guide-uses-visible-actions', await page.evaluate(() => {
    const note = JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(item => item.courseNote?.sourceMode === 'outline')?.courseNote;
    return note?.chapters?.[0]?.keyPoints?.some(point => point.includes('点击下方「立即 AI 深度精编本课」') && point.includes('补充字幕 / 课件'));
  }));
  ok('outline-heading-single-bilibili-link', await page.evaluate(bvid => {
    const heading = document.querySelector('.course-ws-chapter-heading');
    const links = [...heading.querySelectorAll('a.course-ws-page-link')];
    return links.length === 1 && links[0].href === `https://www.bilibili.com/video/${bvid}?p=1` && links[0].textContent === 'P1 · 查看分P目录' && heading.querySelectorAll('.course-ws-timestamp').length === 0;
  }, BV), await page.evaluate(() => ({ title: document.querySelector('.course-ws-chapter-heading h3')?.textContent, links: [...document.querySelectorAll('.course-ws-chapter-heading a.course-ws-page-link')].map(link => ({ href: link.href, text: link.textContent })), timestamps: document.querySelectorAll('.course-ws-chapter-heading .course-ws-timestamp').length })));
  const outlineSavedPages = await page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(item => item.courseNote?.sourceMode === 'outline');
    return session?.courseNote?.chapters?.map(chapter => chapter.page) || [];
  });
  ok('outline-session-pages-persisted', outlineSavedPages.join(',') === '1,2', outlineSavedPages);
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-chapter')][1]?.click());
  const secondChapterLink = await page.$eval('.course-ws-chapter-heading a.course-ws-page-link', link => link.href);
  ok('outline-second-chapter-page-link', secondChapterLink === `https://www.bilibili.com/video/${BV}?p=2`, secondChapterLink);
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-style')].find(button => button.textContent === '学术严谨')?.click());
  await page.waitForFunction(() => document.querySelector('.course-ws-style.active')?.textContent === '学术严谨');
  ok('outline-style-preserves-pages', await page.evaluate(() => {
    const note = JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(item => item.courseNote?.sourceMode === 'outline')?.courseNote;
    return note?.sourceMode === 'outline' && note.chapters.length === 2 && note.chapters.map(chapter => chapter.page).join(',') === '1,2' && !document.querySelector('.course-workspace').textContent.includes('[object Object]');
  }));
  const chapterHeadingStyle = await page.$eval('.course-ws-chapter-heading h3', node => {
    const style = getComputedStyle(node);
    return { transform: style.textTransform, spacing: style.letterSpacing, margin: style.marginBottom };
  });
  ok('chapter-heading-no-global-uppercase', chapterHeadingStyle.transform === 'none' && (chapterHeadingStyle.spacing === '0px' || chapterHeadingStyle.spacing === 'normal') && chapterHeadingStyle.margin === '0px', chapterHeadingStyle);
  ok('outline-chapter-inline-ai-cta-visible', await page.evaluate(() => {
    const cta = document.querySelector('.course-ws-outline-cta');
    const primary = cta?.querySelector('[data-action="course-outline-synthesize"]');
    const supplement = cta?.querySelector('[data-action="course-outline-supplement"]');
    return primary?.textContent === '立即 AI 深度精编本课' && supplement?.textContent === '补充字幕 / 课件'
      && cta?.textContent.includes('合规说明：浏览器扩展可一键带入本机可见官方字幕');
  }));
  const ctaOverflows = [];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewport({ width, height });
    await page.$eval('.course-ws-outline-cta', node => node.scrollIntoView({ block: 'center' }));
    await sleep(150);
    const geometry = await page.evaluate(() => {
      const cta = document.querySelector('.course-ws-outline-cta');
      const workspace = document.querySelector('.course-workspace');
      const rect = cta.getBoundingClientRect();
      const buttons = [...cta.querySelectorAll('button')].map(button => {
        const box = button.getBoundingClientRect();
        return { left: box.left, right: box.right, width: box.width };
      });
      return {
        viewport: window.innerWidth,
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        workspaceOverflow: workspace.scrollWidth - workspace.clientWidth,
        ctaLeft: rect.left,
        ctaRight: rect.right,
        buttons,
      };
    });
    if (geometry.docOverflow > 1 || geometry.workspaceOverflow > 1 || geometry.ctaLeft < 0 || geometry.ctaRight > width + 1
      || geometry.buttons.some(button => button.left < 0 || button.right > width + 1 || button.width <= 0)) ctaOverflows.push({ width, ...geometry });
    await page.screenshot({ path: path.join(ART, `course-outline-cta-${width}x${height}.png`) });
  }
  ok('outline-chapter-cta-no-h-overflow-desktop-mobile', ctaOverflows.length === 0, ctaOverflows);
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluate(async () => {
    const store = await import('/src/store.js');
    store.removeProfile('qa-model');
    document.querySelector('[data-action="course-outline-synthesize"]')?.click();
  });
  await page.waitForSelector('#llmOverlay.open');
  ok('outline-chapter-ai-cta-no-model-opens-settings', synthesisRequests.length === synthesisBeforeOutline && await page.$eval('.course-ws-synthesis-status', status => status.textContent.includes('配置模型后')), synthesisRequests.length - synthesisBeforeOutline);
  await page.evaluate(() => document.getElementById('llmCancel').click());
  await page.evaluate(async model => {
    const store = await import('/src/store.js');
    store.upsertProfile(model);
  }, MOCK_MODEL);
  await page.click('[data-action="course-outline-supplement"]');
  await page.waitForSelector('#packHubOverlay.open [data-action="course-auto-synthesize"]');
  ok('outline-chapter-supplement-opens-course-ingest', await page.evaluate(() => !!document.querySelector('#packHubOverlay.open .ph-course-source')));
  await page.evaluate(() => {
    const checkbox = document.querySelector('[data-action="course-auto-synthesize"]');
    if (checkbox && !checkbox.checked) checkbox.click();
  });
  ok('outline-auto-synthesize-checkbox-enabled-before-enter', await page.evaluate(() => document.querySelector('[data-action="course-auto-synthesize"]')?.checked === true));
  await page.waitForFunction(() => !document.querySelector('.ph-course-primary')?.disabled && document.querySelector('[data-action="course-auto-synthesize"]')?.checked === true);
  const autoSynthesisResponse = page.waitForResponse(response => response.url().endsWith('/api/course/synthesize'));
  await page.evaluate(() => document.querySelector('.ph-course-primary')?.click());
  await autoSynthesisResponse;
  await page.waitForFunction(() => document.querySelector('.course-ws-status')?.textContent.includes('AI 精编完成'));
  const autoCourseId = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId);
  ok('outline-auto-synthesize-triggers-once-and-clears-flag', synthesisRequests.length === synthesisBeforeOutline + 1 && await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.sessions?.find(session => session.id === saved.activeSessionId)?.courseNote?.autoSynthesize === false;
  }), synthesisRequests.length - synthesisBeforeOutline);
  await page.click('[data-action="back-welcome"]');
  await page.waitForSelector('.tutor-welcome');
  await page.evaluate(id => document.querySelector(`[data-session="${id}"]`)?.click(), autoCourseId);
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId === id && !!document.querySelector('.course-workspace'), {}, autoCourseId);
  await sleep(200);
  ok('outline-auto-synthesize-remount-does-not-repeat', synthesisRequests.length === synthesisBeforeOutline + 1, synthesisRequests.length - synthesisBeforeOutline);
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-style')].find(button => button.textContent === '学术严谨')?.click());
  await page.waitForSelector('[data-action="course-outline-synthesize"]');
  let releaseSynthesisResponse;
  synthesisResponseGate = new Promise(resolve => { releaseSynthesisResponse = resolve; });
  const ctaSynthesisResponse = page.waitForResponse(response => response.url().endsWith('/api/course/synthesize'));
  try {
    await page.click('[data-action="course-outline-synthesize"]');
    ok('outline-chapter-ai-shows-progress-while-request-is-pending', await page.evaluate(() =>
      document.querySelector('[data-action="course-outline-synthesize"]')?.disabled
      && document.querySelector('.course-ws-synthesis-status')?.textContent.includes('正在根据分 P 目录')));
  } finally {
    releaseSynthesisResponse();
    synthesisResponseGate = null;
  }
  await ctaSynthesisResponse;
  await page.waitForFunction(() => document.querySelector('.course-ws-synthesis-status')?.textContent.includes('AI 精编完成'));
  ok('outline-chapter-ai-cta-triggers-synthesis', synthesisRequests.length === synthesisBeforeOutline + 2 && JSON.parse(synthesisRequests.at(-1).body).sourceMode === 'outline' && await page.evaluate(() => !document.querySelector('.course-ws-outline-cta')), synthesisRequests.length - synthesisBeforeOutline);

  const openTenPageOutline = async title => {
    mockCourseTitle = title;
    await page.evaluate(() => document.querySelector('[data-action="open-course-ingest"]')?.click());
    await page.waitForSelector('#packHubOverlay.open .ph-course-source');
    await page.$eval('.ph-course-title', (input, value) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, title);
    const response = page.waitForResponse(response => response.url().endsWith('/api/course/bilibili-meta'));
    await page.click('.ph-course-source-row button');
    await response;
    await page.waitForFunction(() => document.querySelectorAll('.ph-course-page input').length === 10);
    await page.evaluate(async () => {
      for (let index = 0; index < 10; index++) {
        const input = [...document.querySelectorAll('.ph-course-page input')].find(item => !item.checked);
        if (!input) break;
        input.click();
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      const checkbox = document.querySelector('[data-action="course-auto-synthesize"]');
      if (checkbox?.checked) checkbox.click();
    });
    await page.waitForFunction(() => [...document.querySelectorAll('.ph-course-page input')].every(input => input.checked) && document.querySelector('.ph-course-primary')?.textContent.includes('10 个分P'));
    await page.click('.ph-course-primary');
    await page.waitForFunction(courseTitle => document.querySelector('.course-workspace')?.textContent.includes(courseTitle) && document.querySelectorAll('.course-ws-chapter').length === 10, {}, title);
  };
  const savedCoursePages = () => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const note = saved.sessions?.find(session => session.id === saved.activeSessionId)?.courseNote;
    return {
      aiPages: (note?.chapters || []).filter(chapter => chapter.aiSynthesized === true).map(chapter => chapter.page),
      localPages: (note?.chapters || []).filter(chapter => chapter.aiSynthesized !== true).map(chapter => chapter.page),
      annotations: note?.annotations || {},
    };
  });

  await openTenPageOutline('十分P纯目录成功课');
  await page.evaluate(() => {
    window.__courseBatchProgress = [];
    const capture = () => {
      const text = document.querySelector('.course-ws-synthesis-status')?.textContent || '';
      if (text.includes('正在分批精编') && window.__courseBatchProgress.at(-1) !== text) window.__courseBatchProgress.push(text);
    };
    window.__courseBatchObserver = new MutationObserver(capture);
    window.__courseBatchObserver.observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  const tenPageStart = synthesisRequests.length;
  let releaseBatch;
  let releaseFourth;
  try {
    synthesisBatchGates.set(2, new Promise(resolve => { releaseBatch = resolve; }));
    synthesisBatchGates.set(4, new Promise(resolve => { releaseFourth = resolve; }));
    await page.click('[data-action="course-outline-synthesize"]');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(session => session.id === JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId)?.courseNote?.chapters?.filter(chapter => chapter.aiSynthesized).length === 3, { timeout: 10000 });
    ok('ten-page-first-batch-persisted-before-second-finishes', await page.evaluate(() => document.querySelector('.course-ws-synthesis-status')?.textContent.includes('正在分批精编（第 2/4 批')), await savedCoursePages());
    releaseBatch();
    synthesisBatchGates.delete(2);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(session => session.id === JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId)?.courseNote?.chapters?.filter(chapter => chapter.aiSynthesized).length === 9, { timeout: 10000 });
    ok('ten-page-three-batches-persisted-before-fourth', JSON.stringify((await savedCoursePages()).aiPages) === '[1,2,3,4,5,6,7,8,9]', await savedCoursePages());
    releaseFourth();
    synthesisBatchGates.delete(4);
    await page.waitForFunction(() => document.querySelector('.course-ws-synthesis-status')?.textContent.includes('10/10 章'), { timeout: 15000 });
  } finally {
    releaseBatch?.();
    releaseFourth?.();
    synthesisBatchGates.clear();
    synthesisResponseGate = null;
  }
  const tenPageRequests = synthesisRequests.slice(tenPageStart).map(item => JSON.parse(item.body));
  ok('ten-page-exactly-four-3-3-3-1-requests', tenPageRequests.length === 4 && tenPageRequests.map(body => body.pages.map(page => page.page).join(',')).join('|') === '1,2,3|4,5,6|7,8,9|10', tenPageRequests.map(body => body.pages.map(page => page.page)));
  ok('ten-page-batch-contract-and-progress', tenPageRequests.every((body, index) => body.batchMode === 'chapters' && body.batchIndex === index + 1 && body.batchTotal === 4 && body.sections.every(section => body.pages.some(page => page.page === section.page))) && await page.evaluate(() => ['1/4', '2/4', '3/4', '4/4'].every(label => window.__courseBatchProgress.some(text => text.includes(label)))), await page.evaluate(() => window.__courseBatchProgress));
  ok('ten-page-all-ai-chapters-persisted', JSON.stringify((await savedCoursePages()).aiPages) === '[1,2,3,4,5,6,7,8,9,10]', await savedCoursePages());
  ok('ten-page-second-batch-unique-takeaway-persisted', await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const note = saved.sessions.find(session => session.id === saved.activeSessionId)?.courseNote;
    return note?.takeaways?.join('|') === '第二批独有AI结论';
  }), await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.sessions.find(session => session.id === saved.activeSessionId)?.courseNote?.takeaways;
  }));
  ok('ten-page-summary-is-course-wide', await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const summary = saved.sessions.find(session => session.id === saved.activeSessionId)?.courseNote.summary || '';
    return summary.startsWith('全课共 10 章') && summary.includes('P1 ') && summary.includes('P10 ') && !/前三讲|本批|批次/.test(summary);
  }));
  const tenPageMindmap = await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const note = saved.sessions.find(session => session.id === saved.activeSessionId)?.courseNote;
    return {
      topic: note?.mindmap?.topic,
      pages: (note?.mindmap?.branches || []).map(branch => branch.page),
      placeholders: /本集主题：|所属课程：|研学指引：/.test(JSON.stringify(note?.mindmap?.branches || [])),
      realPoints: (note?.mindmap?.branches || []).every((branch, index) => JSON.stringify(branch).includes(`AI精编P${index + 1}`)),
    };
  });
  ok('ten-page-batch-mindmap-ten-real-branches', tenPageMindmap.topic === '十分P纯目录成功课'
    && tenPageMindmap.pages.join(',') === '1,2,3,4,5,6,7,8,9,10' && tenPageMindmap.realPoints && !tenPageMindmap.placeholders, tenPageMindmap);
  await page.click('[data-course-tab="mindmap"]');
  await page.waitForSelector('.course-ws-map svg');
  ok('ten-page-batch-mindmap-ui-root-and-no-placeholders', await page.evaluate(() => {
    const text = document.querySelector('.course-ws-map svg')?.textContent || '';
    return text.includes('十分P纯目录成功课') && !text.includes('多元函数积分学速通') && !/本集主题：|所属课程：|研学指引：/.test(text);
  }));
  const legacyMindmapRender = await page.evaluate(async () => {
    const { mountCourseWorkspace } = await import('/modules/tutor/course-workspace.js');
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const note = saved.sessions.find(session => session.id === saved.activeSessionId)?.courseNote;
    const legacy = {
      ...note,
      mindmap: {
        topic: '错误历史根节点',
        branches: note.chapters.map(chapter => ({
          label: chapter.title, page: chapter.page, startSec: chapter.startSec, ts: chapter.ts, sourceKind: chapter.sourceKind,
          detail: '本集主题：历史占位', children: [{ label: '所属课程：历史占位', children: [{ label: '研学指引：历史占位' }] }],
        })),
      },
    };
    const host = document.createElement('div');
    document.body.append(host);
    mountCourseWorkspace(host, { id: 'legacy-mindmap-render', title: note.title, courseNote: legacy }, { getLlmConfig: () => null }, { tab: 'mindmap' });
    const text = host.querySelector('svg')?.textContent || '';
    const result = { rootFixed: text.includes(note.title), placeholders: /本集主题：|所属课程：|研学指引：/.test(text), rebuilt: text.includes('AI精编P10') };
    host.remove();
    return result;
  });
  ok('ten-page-legacy-placeholder-mindmap-rebuilt-on-render', legacyMindmapRender.rootFixed && legacyMindmapRender.rebuilt && !legacyMindmapRender.placeholders, legacyMindmapRender);
  await page.click('[data-course-tab="evidence"]');
  ok('ten-page-outline-ai-evidence-mode-copy', await page.evaluate(() => document.querySelector('.course-ws-ask > .course-ws-muted')?.textContent.includes('当前为分P大纲精编模式：问答将基于 AI 精编讲义章节作答（非原视频逐字稿）')));
  await page.type('.course-ws-question', 'P10 公式');
  expectedTutorFailure = true;
  failNextTutor = { error: '模型只返回了思考过程，正文为空，请重试' };
  const aiFailureResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('[data-action="course-ask"]');
  await aiFailureResponse;
  await page.waitForFunction(() => document.querySelector('[data-course-answer]')?.textContent.includes('模型只返回了思考过程'));
  expectedTutorFailure = false;
  ok('course-ai-note-failure-keeps-real-reason-without-config-hint', await page.evaluate(() => {
    const answer = document.querySelector('[data-course-answer]')?.textContent || '';
    return answer.includes('AI 问答暂未完成（qa-model：模型只返回了思考过程，正文为空，请重试）')
      && answer.includes('[P10]') && !answer.includes('可配置模型获得连贯推导');
  }));
  const requestsBeforeAiAsk = tutorRequests.length;
  const aiAskResponse = page.waitForResponse(response => response.url().endsWith('/api/tutor/turn/stream'));
  await page.click('[data-action="course-ask"]');
  await aiAskResponse;
  await page.waitForFunction(() => document.querySelector('[data-course-answer]')?.textContent.includes('[P10]'));
  const aiAskRequest = JSON.parse(tutorRequests.at(-1).body);
  ok('ten-page-outline-ai-ask-streams-with-grounding', tutorRequests.length === requestsBeforeAiAsk + 1
    && aiAskRequest.context.includes('AI精编P10') && aiAskRequest.context.includes('非原视频逐字稿')
    && aiAskRequest.userText.includes('只依据参考段落回答') && aiAskRequest.userText.includes('不得捏造原视频原话或时间戳'), aiAskRequest.context.slice(0, 160));
  ok('ten-page-outline-ai-evidence-and-answer-labels', await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.course-ws-evidence')];
    return cards.length === 1 && cards[0].textContent.includes('AI 预习讲义 · P10') && cards[0].textContent.includes('非原视频逐字稿')
      && !cards[0].querySelector('.course-ws-timestamp') && cards[0].textContent.includes('查看讲义')
      && document.querySelector('[data-course-answer-source="ai-note"]')?.textContent === '基于 AI 预习讲义回答（未核对逐字稿）';
  }));
  await page.evaluate(() => window.__courseBatchObserver?.disconnect());

  await openTenPageOutline('十分P纯目录漏章续跑课');
  const missingStart = synthesisRequests.length;
  omitSynthesisPages = [8, 9];
  await page.click('[data-action="course-synthesize"]');
  await page.waitForFunction(() => document.querySelector('.course-ws-synthesis-status')?.textContent.includes('已完成 8/10 个分 P，P8、P9 未生成完整'), { timeout: 20000 });
  const missingState = await savedCoursePages();
  ok('ten-page-200-with-missing-chapters-is-incomplete', JSON.stringify(missingState.aiPages) === '[1,2,3,4,5,6,7,10]' && JSON.stringify(missingState.localPages) === '[8,9]'
    && await page.evaluate(() => document.querySelector('[data-action="course-synthesize"]').textContent.includes('继续 AI 精编')), missingState);
  omitSynthesisPages = [];
  await page.click('[data-action="course-synthesize"]');
  await page.waitForFunction(() => document.querySelector('.course-ws-synthesis-status')?.textContent.includes('10/10 章'), { timeout: 15000 });
  const missingRetryRequests = synthesisRequests.slice(missingStart + 4).map(item => JSON.parse(item.body));
  ok('ten-page-missing-retry-requests-only-P8-P9', missingRetryRequests.length === 1 && missingRetryRequests[0].pages.map(page => page.page).join(',') === '8,9'
    && JSON.stringify((await savedCoursePages()).aiPages) === '[1,2,3,4,5,6,7,8,9,10]', missingRetryRequests.map(body => body.pages.map(page => page.page)));

  await openTenPageOutline('十分P漏章后失败续跑课');
  const combinedStart = synthesisRequests.length;
  omitSynthesisPages = [8, 9];
  failSynthesisBatch = 4;
  expectedSynthesisFailure = true;
  await page.click('[data-action="course-synthesize"]');
  await page.waitForFunction(() => document.querySelector('.course-ws-synthesis-status')?.textContent.includes('第 4/4 批') && document.querySelector('.course-ws-synthesis-status')?.textContent.includes('AI 精编失败'), { timeout: 20000 });
  expectedSynthesisFailure = false;
  failSynthesisBatch = null;
  omitSynthesisPages = [];
  const combinedFailedState = await savedCoursePages();
  ok('ten-page-failure-keeps-earlier-missing-pages-in-retry-queue', JSON.stringify(combinedFailedState.aiPages) === '[1,2,3,4,5,6,7]'
    && JSON.stringify(combinedFailedState.localPages) === '[8,9,10]', combinedFailedState);
  ok('ten-page-combined-failure-status-lists-P8-P9-P10', await page.evaluate(() => {
    const status = document.querySelector('.course-ws-synthesis-status')?.textContent || '';
    return status.includes('剩余待补：P8、P9、P10');
  }));
  await page.click('[data-action="course-synthesize"]');
  await page.waitForFunction(() => document.querySelector('.course-ws-synthesis-status')?.textContent.includes('10/10 章'), { timeout: 15000 });
  const combinedRetryRequests = synthesisRequests.slice(combinedStart + 4).map(item => JSON.parse(item.body));
  ok('ten-page-combined-retry-requests-P8-P9-P10', combinedRetryRequests.length === 1 && combinedRetryRequests[0].pages.map(page => page.page).join(',') === '8,9,10'
    && JSON.stringify((await savedCoursePages()).aiPages) === '[1,2,3,4,5,6,7,8,9,10]', combinedRetryRequests.map(body => body.pages.map(page => page.page)));

  await openTenPageOutline('十分P纯目录失败续跑课');
  await page.$eval('.course-ws-annotation-input', input => {
    input.value = '失败续跑不能丢的批注';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const failedStart = synthesisRequests.length;
  failSynthesisBatch = 3;
  expectedSynthesisFailure = true;
  await page.click('[data-action="course-outline-synthesize"]');
  await page.waitForFunction(() => document.querySelector('.course-ws-synthesis-status')?.textContent.includes('第 3/4 批') && document.querySelector('.course-ws-synthesis-status')?.textContent.includes('AI 精编失败'), { timeout: 15000 });
  expectedSynthesisFailure = false;
  failSynthesisBatch = null;
  const failedState = await savedCoursePages();
  ok('ten-page-third-batch-failure-stops-and-keeps-first-two', synthesisRequests.length === failedStart + 3 && JSON.stringify(failedState.aiPages) === '[1,2,3,4,5,6]' && JSON.stringify(failedState.localPages) === '[7,8,9,10]' && Object.values(failedState.annotations).includes('失败续跑不能丢的批注'), failedState);
  ok('ten-page-failure-reason-and-model', await page.evaluate(() => {
    const status = document.querySelector('.course-ws-synthesis-status')?.textContent || '';
    return status.includes('模拟额度耗尽') && status.includes('qa-model');
  }));
  await page.evaluate(() => [...document.querySelectorAll('.course-ws-chapter')][6]?.click());
  await page.waitForFunction(() => document.querySelector('.course-ws-source-meta')?.textContent.includes('公开分P目录（尚未 AI 精编）'));
  ok('ten-page-failed-local-chapter-not-labeled-ai', await page.evaluate(() => !document.querySelector('.course-workspace')?.textContent.includes('AI 预习提纲')));
  await page.click('[data-action="course-outline-synthesize"]');
  await page.waitForFunction(() => document.querySelector('.course-ws-synthesis-status')?.textContent.includes('10/10 章'), { timeout: 15000 });
  const retryRequests = synthesisRequests.slice(failedStart + 3).map(item => JSON.parse(item.body));
  const retriedState = await savedCoursePages();
  ok('ten-page-retry-continues-only-remaining-batches', retryRequests.map(body => body.batchIndex).join(',') === '3,4' && retryRequests.map(body => body.pages.map(page => page.page).join(',')).join('|') === '7,8,9|10' && retriedState.aiPages.length === 10 && Object.values(retriedState.annotations).includes('失败续跑不能丢的批注'), retryRequests.map(body => ({ index: body.batchIndex, pages: body.pages.map(page => page.page) })));

  await page.click('.tutor-studio-bar [data-action="open-course-ingest"]');
  await page.waitForSelector('#packHubOverlay.open .ph-course-source');
  ok('course-reingest-reopens-import-modal', await page.evaluate(() => !!document.querySelector('.tutor-studio-bar [data-action="open-course-ingest"]') && !!document.querySelector('#packHubOverlay.open .ph-course-source')));
  await page.evaluate(() => document.getElementById('packHubClose').click());
  await page.waitForFunction(() => !document.getElementById('packHubOverlay')?.classList.contains('open'));

  const navigationCourseId = autoCourseId;
  await page.evaluate(id => document.querySelector(`[data-session="${id}"]`)?.click(), navigationCourseId);
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId === id && !!document.querySelector('.course-workspace'), {}, navigationCourseId);
  const sessionCountBeforeReturn = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions.length);
  const desktopBackStyle = await page.$eval('[data-action="back-welcome"]', button => {
    const style = getComputedStyle(button);
    const rect = button.getBoundingClientRect();
    return { display: style.display, border: style.borderTopWidth, width: rect.width, height: rect.height };
  });
  ok('course-back-button-compact-borderless-desktop', desktopBackStyle.display !== 'none' && desktopBackStyle.border === '0px' && desktopBackStyle.width > 0 && desktopBackStyle.width < 90 && desktopBackStyle.height <= 30, desktopBackStyle);
  await page.click('[data-action="back-welcome"]');
  await page.waitForSelector('.tutor-welcome');
  ok('course-return-welcome-retains-session', await page.evaluate(({ id, count }) => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.activeSessionId === null && saved.sessions.length === count && !!document.querySelector(`[data-session="${id}"]`) && !document.querySelector('.course-workspace');
  }, { id: navigationCourseId, count: sessionCountBeforeReturn }));
  await page.evaluate(id => document.querySelector(`[data-session="${id}"]`)?.click(), navigationCourseId);
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId === id && !!document.querySelector('.course-workspace')?.textContent.includes('公开分P目录'), {}, navigationCourseId);
  ok('course-return-session-restores-workspace', await page.evaluate(id => {
    const note = JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(session => session.id === id)?.courseNote;
    return note?.sourceMode === 'outline' && note.chapters.map(chapter => chapter.page).join(',') === '1,2' && document.querySelector('.course-ws-style.active')?.textContent === '学术严谨';
  }, navigationCourseId));

  await page.setViewport({ width: 390, height: 844 });
  const mobileBackGeometry = await page.evaluate(() => {
    const button = document.querySelector('[data-action="back-welcome"]');
    const title = document.querySelector('.tutor-chat-title');
    const buttonRect = button.getBoundingClientRect();
    const titleRect = title.getBoundingClientRect();
    return {
      display: getComputedStyle(button).display,
      width: buttonRect.width,
      titleWidth: titleRect.width,
      titleFits: titleRect.right <= window.innerWidth + 1,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  ok('course-back-button-mobile-no-title-squeeze', mobileBackGeometry.display !== 'none' && mobileBackGeometry.width > 0 && mobileBackGeometry.titleWidth >= 60 && mobileBackGeometry.titleFits && mobileBackGeometry.docOverflow <= 1, mobileBackGeometry);
  await page.evaluate(() => document.querySelector('[data-action="back-welcome"]')?.click());
  await page.waitForSelector('.tutor-welcome');
  await page.evaluate(id => document.querySelector(`[data-session="${id}"]`)?.click(), navigationCourseId);
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId === id && !!document.querySelector('.course-workspace'), {}, navigationCourseId);
  ok('course-mobile-return-and-restore', await page.evaluate(() => !document.querySelector('.tutor-welcome') && !!document.querySelector('.course-workspace') && !!document.querySelector(`[data-session="${JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId}"]`)));
  await page.setViewport({ width: 1440, height: 900 });

  const postExtensionImport = data => page.evaluate(data => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', onMessage);
      reject(new Error('extension import ack timeout'));
    }, 10000);
    const onMessage = event => {
      if (event.source !== window || event.data?.type !== 'ESH_EXTENSION_COURSE_IMPORT_ACK') return;
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve({ ...event.data, origin: event.origin });
    };
    window.addEventListener('message', onMessage);
    window.postMessage({ type: 'ESH_EXTENSION_COURSE_IMPORT', ...data }, window.location.origin);
  }), data);
  const bridgePages = [
    { page: 1, cid: 101, part: '信号与频率', duration: 210, cookie: 'discard-page-cookie' },
    { page: 2, cid: 102, part: '时域与频域', duration: 220, headers: { authorization: 'discard' } },
  ];
  const bridgeBvid = 'BV1Q541167Qg';
  const bridgeMeta = { bvid: bridgeBvid, title: '扩展桥纯目录', owner: '扩展桥教师', desc: '公开目录', duration: 430, url: 'https://evil.example/steal', pages: bridgePages, selectedPages: [], token: 'discard-token' };
  const bridgeUtf8Limits = await page.evaluate(async () => {
    const { sanitizeExtensionCourseImport } = await import('/src/pack-hub.js');
    const sanitize = text => sanitizeExtensionCourseImport({
      bvid: 'BV1xx411c7mD',
      materials: { 1: { page: 1, name: '字幕.srt', ext: 'srt', text } },
    }).materials[1].text;
    const encoder = new TextEncoder();
    const exact = '😀'.repeat(30720);
    const multibyte = '中'.repeat(50000) + '😀'.repeat(10000);
    const partialBoundary = 'a'.repeat(122879) + '😀';
    const exactResult = sanitize(exact);
    const multibyteResult = sanitize(multibyte);
    const partialResult = sanitize(partialBoundary);
    return {
      exactBytes: encoder.encode(exactResult).length,
      multibyteBytes: encoder.encode(multibyteResult).length,
      partialBytes: encoder.encode(partialResult).length,
      exactUnchanged: exactResult === exact,
      noReplacement: ![exactResult, multibyteResult, partialResult].some(text => text.includes('\ufffd')),
      partialPreserved: partialResult === 'a'.repeat(122879),
      multibyteEndsCleanly: /[\u4e00-\u9fff😀]$/u.test(multibyteResult),
    };
  });
  ok('extension-bridge-utf8-limit-exact-120-kib', bridgeUtf8Limits.exactBytes === 122880 && bridgeUtf8Limits.exactUnchanged, bridgeUtf8Limits);
  ok('extension-bridge-utf8-limit-multibyte', bridgeUtf8Limits.multibyteBytes <= 122880 && bridgeUtf8Limits.noReplacement && bridgeUtf8Limits.multibyteEndsCleanly, bridgeUtf8Limits);
  ok('extension-bridge-utf8-limit-partial-character', bridgeUtf8Limits.partialBytes === 122879 && bridgeUtf8Limits.partialPreserved && bridgeUtf8Limits.noReplacement, bridgeUtf8Limits);
  const bridgeRequestsBefore = mockedRequests.length;
  const bridgeOutlineAck = await postExtensionImport(bridgeMeta);
  ok('extension-bridge-valid-outline-ack', bridgeOutlineAck.ok === true && bridgeOutlineAck.bvid === bridgeBvid && bridgeOutlineAck.origin === await page.evaluate(() => window.location.origin), bridgeOutlineAck);
  await page.waitForFunction(bvid => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.activeSessionId && saved.sessions?.find(session => session.id === saved.activeSessionId)?.courseNote?.bvid === bvid;
  }, {}, bridgeBvid);
  ok('extension-bridge-outline-local-workspace', await page.evaluate(bvid => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const note = saved.sessions?.find(session => session.id === saved.activeSessionId)?.courseNote;
    return note?.sourceMode === 'outline' && note.pages.map(page => page.page).join(',') === '1,2'
      && note.url === `https://www.bilibili.com/video/${bvid}` && note.materials.length === 0
      && !!document.querySelector('.course-workspace') && !JSON.stringify(note).includes('evil.example') && !JSON.stringify(note).includes('discard-token');
  }, bridgeBvid));
  const bridgeOutlineSession = await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return { id: saved.activeSessionId, count: saved.sessions.length };
  });
  const bridgeReuseAck = await postExtensionImport({ ...bridgeMeta, title: '扩展桥同 BV 复用', selectedPages: [1] });
  await page.waitForFunction(({ id, count }) => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.activeSessionId === id && saved.sessions.length === count;
  }, {}, bridgeOutlineSession);
  ok('extension-bridge-same-bvid-reuses-existing-session', bridgeReuseAck.ok === true && await page.evaluate(({ id, bvid }) => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const note = saved.sessions?.find(session => session.id === id)?.courseNote;
    return note?.bvid === bvid && note.title === '扩展桥同 BV 复用' && note.pages.map(page => page.page).join(',') === '1,2';
  }, { id: bridgeOutlineSession.id, bvid: bridgeBvid }));
  const bridgeSubtitleData = {
    ...bridgeMeta,
    title: '桥'.repeat(260),
    owner: '师'.repeat(130),
    desc: '简'.repeat(430),
    pages: [bridgePages[0]],
    selectedPages: [1],
    materials: [{
      page: 1, name: '课'.repeat(130), ext: 'srt', text: srt,
      cookie: 'discard-material-cookie', cookies: { session: 'discard' }, token: 'discard-material-token', authorization: 'discard', headers: { cookie: 'discard' },
    }],
  };
  const bridgeSubtitleAck = await postExtensionImport(bridgeSubtitleData);
  ok('extension-bridge-valid-subtitle-ack', bridgeSubtitleAck.ok === true && bridgeSubtitleAck.bvid === bridgeBvid, bridgeSubtitleAck);
  await page.waitForFunction(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    return saved.sessions?.find(session => session.id === saved.activeSessionId)?.courseNote?.sections?.some(section => section.sourceKind === 'subtitle' && section.startSec === 95);
  });
  const bridgeSubtitleNote = await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const session = saved.sessions?.find(item => item.id === saved.activeSessionId);
    const note = session?.courseNote;
    const forbiddenKeys = [];
    const visit = value => {
      if (!value || typeof value !== 'object') return;
      for (const [key, child] of Object.entries(value)) {
        if (['cookie', 'cookies', 'token', 'authorization', 'headers'].includes(key.toLowerCase())) forbiddenKeys.push(key);
        visit(child);
      }
    };
    visit(note);
    return { id: session?.id, note, forbiddenKeys };
  });
  ok('extension-bridge-subtitle-parsed-and-whitelisted', bridgeSubtitleNote.note?.title.length <= 160 && bridgeSubtitleNote.note.owner.length <= 120
    && bridgeSubtitleNote.note.sections.some(section => section.ts === '01:35' && section.hasTime === true)
    && bridgeSubtitleNote.note.materials[0].name.length <= 120 && bridgeSubtitleNote.note.materials[0].sections.length === 3
    && bridgeSubtitleNote.note.url === `https://www.bilibili.com/video/${bridgeBvid}` && bridgeSubtitleNote.forbiddenKeys.length === 0
    && !JSON.stringify(bridgeSubtitleNote.note).includes('discard-'), { title: bridgeSubtitleNote.note?.title.length, forbiddenKeys: bridgeSubtitleNote.forbiddenKeys });
  const bridgeSessionCount = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions.length);
  const bridgeUpdateAck = await postExtensionImport({
    ...bridgeMeta,
    title: '扩展桥同会话更新',
    pages: [bridgePages[0]],
    selectedPages: [1],
    sessionId: bridgeSubtitleNote.id,
    materials: {
      1: { name: '更新课件.txt', ext: 'txt', text: '更新后的无时间课件正文。', cookie: 'discard' },
      cookies: { session: 'discard' },
      authorization: 'discard',
    },
  });
  ok('extension-bridge-update-ack', bridgeUpdateAck.ok === true, bridgeUpdateAck);
  await page.waitForFunction(({ id, count }) => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const note = saved.sessions?.find(session => session.id === id)?.courseNote;
    return saved.activeSessionId === id && saved.sessions.length === count && note?.sections?.[0]?.text === '更新后的无时间课件正文。';
  }, {}, { id: bridgeSubtitleNote.id, count: bridgeSessionCount });
  ok('extension-bridge-same-session-updates-without-duplicate', await page.evaluate(({ id, count }) => {
    const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
    const note = saved.sessions?.find(session => session.id === id)?.courseNote;
    return saved.sessions.length === count && note.sections[0].sourceKind === 'courseware'
      && note.sections[0].hasTime === false && Object.keys(note.materials[0]).join(',') === 'page,name,ext,text,sections,timed';
  }, { id: bridgeSubtitleNote.id, count: bridgeSessionCount }));
  const invalidBridgeCases = [
    { name: 'invalid-bvid', data: { ...bridgeMeta, bvid: 'BV123' } },
    { name: 'malicious-page', data: { ...bridgeMeta, pages: [{ page: 0, cid: 1, part: '非法分P', duration: 1 }] } },
    { name: 'malicious-material', data: { ...bridgeMeta, materials: [{ page: 1, name: 'x.pdf', ext: 'pdf', text: '非法材料' }] } },
    { name: 'too-many-pages', data: { ...bridgeMeta, pages: Array.from({ length: 201 }, (_, index) => ({ page: index + 1, cid: index, part: 'P', duration: 0 })) } },
  ];
  for (const testCase of invalidBridgeCases) {
    const before = await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions.length);
    const ack = await postExtensionImport(testCase.data);
    ok(`extension-bridge-rejects-${testCase.name}`, ack.ok === false && ack.error === '无效的课程数据格式' && await page.evaluate(() => JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions.length) === before, ack);
  }
  const foreignSourceState = await page.evaluate(async () => {
    const before = JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions.length;
    window.__foreignSourceAck = 0;
    const onMessage = event => { if (event.data?.type === 'ESH_EXTENSION_COURSE_IMPORT_ACK') window.__foreignSourceAck++; };
    window.addEventListener('message', onMessage);
    window.dispatchEvent(new MessageEvent('message', {
      source: null,
      data: { type: 'ESH_EXTENSION_COURSE_IMPORT', bvid: 'BV1xx411c7mD', title: '伪造来源', pages: [] },
    }));
    await new Promise(resolve => setTimeout(resolve, 150));
    window.removeEventListener('message', onMessage);
    return { before, after: JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions.length, ack: window.__foreignSourceAck };
  });
  ok('extension-bridge-rejects-foreign-message-source', foreignSourceState.before === foreignSourceState.after && foreignSourceState.ack === 0, foreignSourceState);
  ok('extension-bridge-never-calls-course-backend', mockedRequests.length === bridgeRequestsBefore, mockedRequests.length - bridgeRequestsBefore);

  ok('zero-console-errors', consoleErrors.length === 0, [...new Set(consoleErrors)]);
  ok('zero-4xx-5xx', badResponses.length === 0, [...new Set(badResponses)]);
  ok('browser-api-mocked', mockedRequests.length === 7, mockedRequests.length);

  const wave7hSources = await Promise.all([
    'public/modules/tutor/tutor-view.js',
    'public/modules/tutor/course-workspace.js',
    'public/modules/tutor/concept-canvas.js',
    'public/src/import-center.js',
  ].map(file => readFile(path.join(ROOT, file), 'utf8')));
  ok('wave7h-zero-innerhtml-localhost', wave7hSources.every(source => !source.includes('innerHTML') && !/localhost|127\.0\.0\.1/.test(source)));

  const swText = await (await fetch(BASE + 'sw.js')).text();
  const shellBlock = swText.slice(swText.indexOf('SHELL_ASSETS'), swText.indexOf('];'));
  ok('sw-course-assets', swText.includes("const VERSION = 'quiz-views-v40'") && shellBlock.includes('/src/course-ingest.js') && shellBlock.includes('/modules/tutor/course-workspace.js') && shellBlock.includes('/src/chat-rail.js') && !/[\w-]+\.json/.test(shellBlock));
} catch (error) {
  const failureState = await page?.evaluate(() => ({
    activeSessionId: JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId,
    welcome: !!document.querySelector('.tutor-welcome'),
    workspace: !!document.querySelector('.course-workspace'),
    backButtons: document.querySelectorAll('[data-action="back-welcome"]').length,
    view: document.querySelector('.nav-item.active')?.dataset.view,
    viewport: window.innerWidth,
    collapsed: document.querySelector('.tutor-layout')?.classList.contains('left-collapsed'),
    activeCourseNote: !!JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(session => session.id === JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId)?.courseNote,
    autoSynthesize: JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(session => session.id === JSON.parse(localStorage.getItem('tutor-module-state') || '{}').activeSessionId)?.courseNote?.autoSynthesize,
    autoCheckbox: document.querySelector('[data-action="course-auto-synthesize"]')?.checked,
    workspaceHeight: document.querySelector('.tutor-course-workspace')?.getBoundingClientRect().height,
    courseStatus: document.querySelector('.ph-course-result')?.textContent,
    previewCount: document.querySelectorAll('.ph-course-preview-item').length,
    synthesisStatus: document.querySelector('.course-ws-synthesis-status')?.textContent,
    synthesisButtons: [...document.querySelectorAll('[data-action="course-outline-synthesize"]')].map(button => ({ text: button.textContent, disabled: button.disabled })),
  })).catch(() => null);
  ok('browser-suite-no-exception', false, `${error.stack || error.message}\n${JSON.stringify(failureState)}\n${JSON.stringify(consoleErrors)}`);
} finally {
  await browser?.close().catch(() => {});
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 1500);
    app.once('exit', () => { clearTimeout(timer); resolve(); });
    app.kill();
  });
  await new Promise(resolve => apiServer.close(resolve));
  await rm(downloadDir, { recursive: true, force: true }).catch(() => {});
}

console.log(JSON.stringify({ pass: R.pass.length, fail: R.fail.length, checks: R.pass, failures: R.fail }, null, 2));
process.exit(R.fail.length ? 1 : 0);
