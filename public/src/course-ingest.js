const BVID_RE = /BV[0-9A-Za-z]{10}/;
const SUBTITLE_TIME_RE = /^\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})[,.](\d{3})\s*-->/;
const LEADING_TIME_RE = /^\s*(?:\[|\(|（|【)?(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:\]|\)|）|】)?\s*(?:[-—:：]\s*)?(.*)$/;
const MAX_SECTIONS = 40;
const SECTION_WINDOW_SEC = 90;
const SECTION_TEXT_LIMIT = 280;

export function courseSynthesisLimits(sourceMode, pageCount) {
  const compact = sourceMode === 'outline' && pageCount <= 4;
  return { compact, timeoutMs: 90000 };
}

export function extractBvid(input) {
  const match = String(input || '').match(BVID_RE);
  return match ? match[0] : '';
}

export function formatTs(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function clockSeconds(hours, minutes, seconds) {
  return Math.max(0, (Number(hours) || 0) * 3600 + (Number(minutes) || 0) * 60 + (Number(seconds) || 0));
}

function decodeEntities(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(text || '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Math.min(0x10ffff, Number(code))))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Math.min(0x10ffff, parseInt(code, 16))))
    .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] ?? match);
}

function cleanInline(text) {
  return decodeEntities(String(text || '').replace(/<[^>]*>/g, ''))
    .replace(/\r\n?/g, '\n')
    .replace(/[\t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

function cleanBlock(text) {
  return cleanInline(text).replace(/\n{3,}/g, '\n\n').trim();
}

function parseSubtitleCues(text, isVtt) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const cues = [];
  let skipBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      skipBlock = false;
      continue;
    }
    if (isVtt && /^(WEBVTT|NOTE|STYLE|REGION)\b/.test(line.trim())) {
      skipBlock = !/^WEBVTT\b/.test(line.trim());
      continue;
    }
    if (skipBlock) continue;
    const match = line.match(SUBTITLE_TIME_RE);
    if (!match) continue;
    const startSec = clockSeconds(match[1], match[2], match[3]);
    const body = [];
    let j = i + 1;
    while (j < lines.length && lines[j].trim()) {
      if (SUBTITLE_TIME_RE.test(lines[j])) break;
      if (isVtt && /^(NOTE|STYLE|REGION)\b/.test(lines[j].trim())) break;
      body.push(lines[j]);
      j++;
    }
    const cueText = cleanInline(body.join(' '));
    if (cueText) cues.push({ startSec, text: cueText });
    i = j - 1;
  }
  return cues;
}

function parseTimestampedLines(text) {
  const cues = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = line.match(LEADING_TIME_RE);
    if (!match) {
      if (cues.length && line.trim()) cues[cues.length - 1].text = cleanInline(`${cues[cues.length - 1].text} ${line.trim()}`);
      continue;
    }
    const startSec = clockSeconds(match[1], match[2], match[3]);
    const cueText = cleanInline(match[4]);
    if (cueText) cues.push({ startSec, text: cueText });
  }
  return cues;
}

function parsePlainBlocks(text) {
  const clean = cleanBlock(text.replace(/^\uFEFF/, '').replace(/^WEBVTT[^\n]*\n?/i, ''));
  return clean.split(/\n\s*\n+/).map(part => cleanBlock(part)).filter(Boolean).map(part => ({ startSec: 0, text: part }));
}

function headingFromText(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').replace(/^[#>*\-\d.\s]+/, '').trim();
  const sentence = flat.match(/^.{2,80}?[。！？!?；;]/)?.[0] || flat;
  return sentence.length > 24 ? `${sentence.slice(0, 23)}…` : sentence || '未命名段落';
}

function clusterBlocks(blocks, merge = true) {
  const sections = [];
  let current = null;
  for (const block of blocks) {
    const text = cleanBlock(block.text);
    if (!text) continue;
    const startSec = Math.max(0, Math.floor(Number(block.startSec) || 0));
    if (!merge || !current) {
      if (current) sections.push(current);
      current = { startSec, texts: [text] };
      if (!merge) {
        sections.push(current);
        current = null;
      }
      continue;
    }
    const chars = current.texts.join(' ').length;
    const beyondWindow = startSec - current.startSec >= SECTION_WINDOW_SEC;
    if (beyondWindow || chars + text.length + 1 > SECTION_TEXT_LIMIT) {
      sections.push(current);
      current = { startSec, texts: [text] };
    } else {
      current.texts.push(text);
    }
  }
  if (current) sections.push(current);
  if (sections.length > MAX_SECTIONS) {
    const head = sections.slice(0, MAX_SECTIONS - 1);
    const tail = sections.slice(MAX_SECTIONS - 1);
    head.push({ startSec: tail[0].startSec, texts: tail.flatMap(section => section.texts) });
    sections.splice(0, sections.length, ...head);
  }
  return sections.map((section, index) => {
    const text = section.texts.join('\n\n');
    return {
      index: index + 1,
      startSec: section.startSec,
      ts: formatTs(section.startSec),
      heading: headingFromText(text),
      text,
    };
  });
}

export function parseTranscript(rawText, ext = '') {
  const text = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!text) return [];
  const normalizedExt = String(ext || '').toLowerCase().replace(/^\./, '');
  const isVtt = normalizedExt === 'vtt' || /^WEBVTT\b/i.test(text);
  const isSubtitle = ['srt', 'vtt'].includes(normalizedExt) || /^\s*\d{1,3}:\d{2}:\d{2}[,.]\d{3}\s*-->/m.test(text);
  let blocks = [];
  if (isSubtitle) blocks = parseSubtitleCues(text, isVtt);
  if (!blocks.length) blocks = parseTimestampedLines(text);
  if (!blocks.length) return clusterBlocks(parsePlainBlocks(text), false).map(section => ({ ...section, hasTime: false }));
  return clusterBlocks(blocks).map(section => ({ ...section, hasTime: true }));
}

export function courseMaterialList(materials) {
  if (Array.isArray(materials)) return materials.filter(item => item && Number(item.page) > 0 && String(item.text || '').trim());
  return Object.entries(materials || {}).map(([page, item]) => ({ ...item, page: Number(page) })).filter(item => item.page > 0 && String(item.text || '').trim());
}

export function buildCourseSections({ meta = {}, selectedPages = [], sections = [], materials = {} } = {}) {
  const pages = selectedPageList(meta, selectedPages);
  const bvid = extractBvid(meta?.bvid || meta?.url || '');
  const materialPages = new Map(courseMaterialList(materials).map(item => [Number(item.page), item]));
  if (pages.length > 1 && sections.length && !materialPages.size) {
    return sections.map((section, index) => ({
      ...section,
      id: section.id || (section.sourceKind === 'outline' ? `course-p${section.page}-directory` : `course-section-${index + 1}`),
      index: index + 1,
      startSec: Math.max(0, Math.floor(Number(section.startSec) || 0)),
      ts: section.ts || formatTs(section.startSec || 0),
      hasTime: section.hasTime !== false && (section.hasTime === true || Number(section.startSec) > 0),
      sourceKind: section.sourceKind || 'legacy',
      needsPageConfirmation: !section.page,
      jumpUrl: section.page && (section.sourceKind === 'outline' || section.hasTime !== false) ? jumpUrlFor(meta, section, section.page) : '',
    }));
  }
  if (!pages.length) {
    return (Array.isArray(sections) ? sections : []).map((section, index) => ({
      ...section,
      id: section.id || `course-section-${index + 1}`,
      index: index + 1,
      startSec: Math.max(0, Math.floor(Number(section.startSec) || 0)),
      ts: section.ts || formatTs(section.startSec || 0),
      hasTime: section.hasTime !== false,
      sourceKind: section.sourceKind || 'legacy',
      jumpUrl: '',
    }));
  }
  return pages.flatMap((page, pageIndex) => {
    const material = materialPages.get(page.page);
    if (material) {
      const timed = material.timed === true || (material.timed !== false && (material.sections?.some(section => section.hasTime !== false) || /-->/.test(material.text)));
      return (material.sections?.length ? material.sections : parseTranscript(material.text, material.ext)).map((section, index) => ({
        ...section,
        id: `course-p${page.page}-s${index + 1}`,
        index: pageIndex + index + 1,
        page: page.page,
        sourceKind: timed ? 'subtitle' : 'courseware',
        sourceName: material.name || '用户导入材料',
        hasTime: timed,
        jumpUrl: bvid && timed ? jumpUrlFor(meta, section, page.page) : '',
      }));
    }
    if (pages.length === 1 && sections.length) {
      return sections.map((section, index) => ({
        ...section,
        id: section.id || `course-p${page.page}-s${index + 1}`,
        index: index + 1,
        page: page.page,
        sourceKind: section.sourceKind || (section.hasTime === false ? 'courseware' : 'subtitle'),
        hasTime: section.hasTime !== false && (section.hasTime === true || Number(section.startSec) > 0),
        jumpUrl: section.hasTime !== false ? jumpUrlFor(meta, section, page.page) : '',
      }));
    }
    const directory = buildOutlineSectionsFromPages({ ...meta, pages: [page] }, [page.page])[0];
    if (!directory) return [];
    return [{ ...directory, id: `course-p${page.page}-directory`, sourceKind: 'outline', sourceName: 'B 站公开分P目录', hasTime: false }];
  });
}

function selectedPageList(meta, selectedPages) {
  const pages = Array.isArray(meta?.pages) ? meta.pages : [];
  const requested = Array.isArray(selectedPages) ? selectedPages : [];
  const selected = requested.map((item, index) => {
    const source = typeof item === 'object' && item ? item : pages.find(page => String(page.page) === String(item));
    const page = Math.max(1, Math.floor(Number(source?.page) || index + 1));
    const known = pages.find(entry => Number(entry.page) === page);
    return {
      page,
      cid: Math.max(0, Math.floor(Number(source?.cid ?? known?.cid) || 0)),
      part: String(source?.part || known?.part || `第 ${page} 集`).slice(0, 160),
      duration: Math.max(0, Math.floor(Number(source?.duration ?? known?.duration) || 0)),
    };
  }).filter((item, index, list) => list.findIndex(other => other.page === item.page) === index).slice(0, 200);
  if (selected.length || !pages.length) return selected;
  const first = pages[0];
  return [{ page: Math.max(1, Number(first.page) || 1), cid: Number(first.cid) || 0, part: String(first.part || '第 1 集'), duration: Number(first.duration) || 0 }];
}

export function buildOutlineSectionsFromPages(meta, selectedPages) {
  const bvid = extractBvid(meta?.bvid || meta?.url || '');
  if (!bvid) return [];
  const pages = selectedPageList(meta, Array.isArray(selectedPages) ? selectedPages : []);
  const requested = Array.isArray(selectedPages) ? selectedPages : [];
  if (!requested.length) return [];
  const title = String(meta?.title || '网课').trim();
  const owner = String(meta?.owner || '').trim();
  const description = String(meta?.desc || '').trim();
  return pages.map((item, index) => {
    const durationSec = Math.max(0, Math.floor(Number(item.duration) || 0));
    const durationLabel = formatTs(durationSec);
    const text = [
      `分P序号：P${item.page}`,
      `分P标题：${item.part}`,
      `分P时长：${durationLabel}`,
      `课程标题：${title}`,
      owner ? `UP 主：${owner}` : '',
      description ? `课程简介：${description}` : '',
    ].filter(Boolean).join('\n');
    return { index: index + 1, page: item.page, startSec: 0, ts: '00:00', durationSec, durationLabel, heading: `P${item.page} · ${item.part}`, text, sourceKind: 'outline', sourceName: 'B 站公开分P目录', hasTime: false };
  });
}

export function jumpUrlFor(meta, section, fallbackPage) {
  const bvid = extractBvid(meta?.bvid || meta?.url || '');
  if (!bvid) return '';
  const page = Math.max(1, Math.floor(Number(section?.page || fallbackPage) || 1));
  if (section?.sourceKind === 'outline' || section?.hasTime === false) return `https://www.bilibili.com/video/${bvid}?p=${page}`;
  return `https://www.bilibili.com/video/${bvid}?p=${page}&t=${Math.max(0, Math.floor(Number(section?.startSec) || 0))}`;
}

function pickSections(sections, limit) {
  if (sections.length <= limit) return sections;
  const indexes = new Set();
  for (let i = 0; i < limit; i++) indexes.add(Math.round(i * (sections.length - 1) / (limit - 1)));
  return [...indexes].sort((a, b) => a - b).map(index => sections[index]);
}

export function buildCourseBundle({ meta = {}, selectedPages = [], title = '', courseId = null, courseName = '', sections = [], materials = {} }) {
  const cleanTitle = String(title || meta.title || '网课学习笔记').trim().slice(0, 120) || '网课学习笔记';
  const cleanCourseName = String(courseName || '').trim().slice(0, 120);
  const pages = selectedPageList(meta, selectedPages);
  const firstPage = pages[0]?.page || 1;
  const bvid = extractBvid(meta?.bvid || meta?.url || '');
  const sourceUrl = bvid ? `https://www.bilibili.com/video/${bvid}` : '';
  const cleanSections = buildCourseSections({ meta, selectedPages, sections, materials }).filter(section => section.text);
  const linkedSections = cleanSections.map(section => ({ ...section, ts: section.hasTime === false ? '' : section.ts, jumpUrl: section.jumpUrl || (section.page && (section.sourceKind === 'outline' || section.hasTime !== false) ? jumpUrlFor(meta, section, firstPage) : '') }));
  const directory = pages.map(page => `- P${page.page} · ${page.part}（${formatTs(page.duration)}）`).join('\n');
  const sourceLines = [
    `标题：${cleanTitle}`,
    cleanCourseName ? `课程：${cleanCourseName}` : '',
    sourceUrl ? `来源：${sourceUrl}` : '',
    directory ? `所选分P：\n${directory}` : '',
  ].filter(Boolean).join('\n');
  const sectionText = linkedSections.map(section => [
    `### ${section.hasTime === false ? `P${section.page || firstPage}` : `[${section.ts}]`} ${section.heading}`,
    section.text,
    section.jumpUrl ? `跳转：${section.jumpUrl}` : '',
  ].filter(Boolean).join('\n\n')).join('\n\n');
  const material = [sourceLines, sectionText].filter(Boolean).join('\n\n');
  const paragraphs = [
    ...(sourceLines ? [{ id: 'course-source', page: `P${firstPage}`, text: sourceLines }] : []),
    ...linkedSections.map(section => ({
      id: `course-${section.index}`,
      page: `P${section.page || firstPage}${section.hasTime === false ? '' : ` · ${section.ts}`}`,
      text: [`${section.hasTime === false ? `P${section.page || firstPage}` : `[${section.ts}]`} ${section.heading}`, section.text, section.jumpUrl ? `来源：${section.jumpUrl}` : ''].filter(Boolean).join('\n'),
    })),
  ];
  const markdown = `# ${cleanTitle}\n\n${sourceLines}\n\n${sectionText}\n`;
  const picked = pickSections(linkedSections, 5);
  const reviewCards = picked.map(section => ({
    title: `${cleanTitle} · ${section.heading}`,
    front: `${section.hasTime === false ? `P${section.page || firstPage}` : `[${section.ts}]`} 用自己的话解释「${section.heading}」的核心内容。`,
    back: `${section.text}\n\n来源：${section.hasTime === false ? `P${section.page || firstPage} · 材料正文` : `[${section.ts}]`} ${section.jumpUrl || sourceUrl || '本机逐字稿'}`,
    tags: ['网课收课', cleanCourseName, section.heading].filter(Boolean),
    courseId,
    courseName: cleanCourseName,
    module: 'course',
    source: `网课收课 · [${section.ts}]`,
    jumpUrl: section.jumpUrl,
  }));
  const fallbackSource = picked[0] || linkedSections[0];
  while (reviewCards.length < 3) {
    const n = reviewCards.length + 1;
    const ts = fallbackSource?.ts || '00:00';
    const timeLabel = fallbackSource?.hasTime === false ? `P${fallbackSource?.page || firstPage}` : `[${ts}]`;
    const generic = n % 2 === 0
      ? {
        title: `${cleanTitle} · 知识脉络`,
        front: `${timeLabel} 本节「${cleanTitle}」分为哪些核心知识点？`,
        back: `${linkedSections.map(section => `- ${section.hasTime === false ? `P${section.page || firstPage}` : `[${section.ts}]`} ${section.heading}`).join('\n') || '请回到逐字稿提炼要点。'}\n\n来源：${timeLabel} ${fallbackSource?.jumpUrl || sourceUrl || '本机逐字稿'}`,
      }
      : {
        title: `${cleanTitle} · 自测`,
        front: `${timeLabel} 如何设计一道新题，检验自己是否真正理解本节内容？`,
        back: `先独立复述「${fallbackSource?.heading || cleanTitle}」，再补一个例子或反例，最后回到原文核对遗漏。\n\n来源：${timeLabel} ${fallbackSource?.jumpUrl || sourceUrl || '本机逐字稿'}`,
      };
    reviewCards.push({
      ...generic,
      tags: ['网课收课', cleanCourseName].filter(Boolean),
      courseId,
      courseName: cleanCourseName,
      module: 'course',
      source: `网课收课 · [${ts}]`,
      jumpUrl: fallbackSource?.jumpUrl || '',
    });
  }
  return { material, paragraphs, markdown, reviewCards };
}

function courseSentences(text) {
  return String(text || '').replace(/\s+/g, ' ').split(/(?<=[。！？!?；;])(?![。！？!?；;])/).map(sentence => sentence.trim()).filter(sentence => sentence && !/^[\s。！？!?；;，,、.…—–-]+$/.test(sentence));
}

function outlinePartName(value) {
  return String(value || '').replace(/^P\d+\s*[·•:：-]?\s*/, '').trim() || '未命名分P';
}

function firstCourseSentence(text, fallback = '') {
  return courseSentences(text)[0] || fallback;
}

function localGlossary(sections) {
  const entries = [];
  const seen = new Set();
  for (const section of sections) {
    for (const sentence of courseSentences(section.text)) {
      const quoted = sentence.match(/[「“]([^」”]{2,24})[」”](?:是|指|表示|称为|叫作)?/);
      const named = sentence.match(/([A-Za-z][A-Za-z0-9_-]{2,30})\s*(?:是|指|表示|称为)/);
      const term = quoted?.[1] || named?.[1] || '';
      const key = term.toLowerCase();
      if (!term || seen.has(key)) continue;
      seen.add(key);
      entries.push({ term, definition: sentence, ts: section.ts, startSec: section.startSec, page: section.page, hasTime: section.hasTime !== false, needsPageConfirmation: section.needsPageConfirmation });
      if (entries.length >= 16) return entries;
    }
  }
  return entries;
}

export function buildLocalCourseNote({ meta = {}, selectedPages = [], title = '', owner = '', sections = [], style = 'exam', sourceMode = 'transcript', materials = {}, previousNote = null, sessionId = null } = {}) {
  const normalizedStyle = ['exam', 'academic', 'concise', 'intuitive'].includes(style) ? style : 'exam';
  const normalizedSourceMode = sourceMode === 'outline' ? 'outline' : 'transcript';
  const cleanTitle = String(title || meta.title || '网课研学').trim().slice(0, 160) || '网课研学';
  const pages = selectedPageList(meta, selectedPages);
  const bvid = extractBvid(meta?.bvid || meta?.url || '');
  const linkedSections = buildCourseSections({ meta, selectedPages, sections, materials }).filter(section => section.text).map((section, index) => ({
    ...section,
    index: index + 1,
    startSec: Math.max(0, Math.floor(Number(section.startSec) || 0)),
    ts: section.hasTime === false ? '' : formatTs(section.startSec || 0),
    heading: String(section.heading || headingFromText(section.text)).slice(0, 80),
    jumpUrl: section.jumpUrl || (section.page && (section.sourceKind === 'outline' || section.hasTime !== false) ? jumpUrlFor(meta, section, pages[0]?.page || 1) : ''),
  }));
  const previousAnnotations = previousNote?.annotations || {};
  const annotations = { ...previousAnnotations };
  const previousChapters = previousNote?.chapters || [];
  const chapterSize = normalizedSourceMode === 'outline' ? 1 : normalizedStyle === 'concise' ? 5 : 4;
  const pointLimit = normalizedStyle === 'concise' ? 2 : 3;
  const cleanOwner = String(owner || meta.owner || '').trim().slice(0, 120);
  const courseDescription = String(meta.desc || '').trim();
  const chapters = [];
  const chapterGroups = [];
  for (const section of linkedSections) {
    const key = `${section.page || 'unknown'}:${section.sourceKind || 'subtitle'}`;
    const last = chapterGroups[chapterGroups.length - 1];
    if (last?.key === key && last.group.length < chapterSize) last.group.push(section);
    else chapterGroups.push({ key, group: [section] });
  }
  for (const { group } of chapterGroups) {
    const outlineMode = group[0].sourceKind === 'outline';
    const sentences = group.flatMap(section => courseSentences(section.text).map(sentence => ({ sentence, section })));
    const durationLabel = group[0].durationLabel || formatTs(group[0].durationSec || 0);
    const keyPoints = outlineMode ? [
      `本集主题：${outlinePartName(group[0].heading)}（时长 ${durationLabel}）`,
      `所属课程：${cleanTitle}${cleanOwner ? ` · UP 主：${cleanOwner}` : ''}`,
      ...(courseDescription && courseDescription !== cleanTitle ? [`课程简介：${courseDescription}`] : []),
      '研学指引：配好模型点击下方「立即 AI 深度精编本课」按分P大纲补全核心公式与易错点，或点击「补充字幕 / 课件」获取逐字溯源。',
    ] : sentences.slice(0, pointLimit).map(item => item.sentence);
    const formulas = sentences.filter(item => /(=|\\frac|\\sum|\\int|\^|≥|≤|→)/.test(item.sentence)).slice(0, 4).map(item => ({
      name: item.section.heading,
      expr: item.sentence,
    }));
    const pitfalls = sentences.filter(item => /注意|不是|不能|必须|条件|假设|边界|否则|局限/.test(item.sentence)).slice(0, 3).map(item => item.sentence);
    const id = `ch-${group[0].page || 'unknown'}-${group[0].sourceKind || 'subtitle'}-${group[0].id || group[0].index}`;
    const rawExcerpt = group.map(section => [section.sourceKind === 'outline' ? '' : section.hasTime === false ? '' : `[${section.ts}]`, section.text].filter(Boolean).join(' ')).join('\n\n');
    const previous = previousChapters.find(item => item.sectionIds?.some(sectionId => group.some(section => section.id === sectionId)))
      || previousChapters.find(item => item.rawExcerpt === rawExcerpt);
    if (previous && previousAnnotations[previous.id] !== undefined) annotations[id] = previousAnnotations[previous.id];
    chapters.push({
      id,
      title: group[0].heading || `第 ${chapters.length + 1} 章`,
      startSec: group[0].startSec,
      ts: group[0].ts,
      page: group[0].page,
      sourceKind: group[0].sourceKind,
      sourceName: group[0].sourceName,
      hasTime: group[0].hasTime !== false,
      needsPageConfirmation: group.some(section => section.needsPageConfirmation),
      keyPoints,
      formulas,
      pitfalls,
      rawExcerpt,
      sectionIds: group.map(section => section.id),
      sectionIndexes: group.map(section => section.index),
      ...(group[0].durationSec !== undefined ? { durationSec: group[0].durationSec, durationLabel } : {}),
    });
  }
  const allPoints = chapters.flatMap(chapter => chapter.keyPoints.map(point => ({ point, chapter })));
  const takeaways = normalizedSourceMode === 'outline'
    ? pages.slice(0, 5).map(page => `P${page.page} · ${outlinePartName(page.part)}（${formatTs(page.duration)}）`)
    : allPoints.slice(0, normalizedStyle === 'concise' ? 3 : 5).map(item => item.point);
  const glossary = localGlossary(linkedSections);
  const mindmap = {
    topic: cleanTitle,
    branches: chapters.slice(0, 40).map(chapter => ({
      label: chapter.title,
      ts: chapter.ts,
      startSec: chapter.startSec,
      page: chapter.page,
      detail: chapter.keyPoints[0] || chapter.rawExcerpt.slice(0, 160),
      children: (chapter.keyPoints.length ? chapter.keyPoints : [chapter.rawExcerpt.slice(0, 120)]).map(point => ({
        label: point.length > 34 ? `${point.slice(0, 33)}…` : point,
        ts: chapter.ts,
        startSec: chapter.startSec,
        page: chapter.page,
        detail: point,
        children: (chapter.formulas.length ? chapter.formulas : chapter.pitfalls.length ? chapter.pitfalls.map(pitfall => ({ name: '边界核对', expr: pitfall })) : [{ name: '原文依据', expr: chapter.rawExcerpt.slice(0, 180) }]).slice(0, 2).map(formula => ({
          label: formula.name,
          ts: chapter.ts,
          startSec: chapter.startSec,
          page: chapter.page,
          detail: formula.expr,
          children: [],
        })),
      })),
    })),
  };
  const reviewCards = allPoints.slice(0, 16).map(({ point, chapter }, index) => {
    const source = linkedSections.find(section => section.index === chapter.sectionIndexes?.[0]) || linkedSections[0];
    return {
      title: `${cleanTitle} · ${chapter.title}`,
      front: `${chapter.hasTime === false ? `P${chapter.page || '?'}` : `[${chapter.ts}]`} ${index % 2 ? '用自己的话解释并举例：' : '核心结论与成立条件是什么：'}${point}`,
      back: `${point}\n\n原文锚点：${chapter.hasTime === false ? `P${chapter.page || '?'} · 材料正文` : `[${chapter.ts}]`} ${chapter.title}`,
      ts: chapter.ts,
      startSec: chapter.startSec,
      page: chapter.page,
      jumpUrl: source?.jumpUrl || '',
      tags: ['网课研学', normalizedStyle],
      module: 'course',
    };
  });
  const suggestedQuestions = chapters.slice(0, 8).map(chapter => ({
    q: `「${chapter.title}」为什么成立？有哪些前提、推导步骤或容易混淆的边界？`,
    ts: chapter.ts,
    startSec: chapter.startSec,
    page: chapter.page,
  }));
  const outlineOnly = linkedSections.length > 0 && linkedSections.every(section => section.sourceKind === 'outline');
  const now = Date.now();
  return {
    title: cleanTitle,
    owner: cleanOwner,
    bvid,
    ...(sessionId ? { sessionId } : {}),
    url: bvid ? `https://www.bilibili.com/video/${bvid}` : '',
    pages,
    sections: linkedSections,
    summary: outlineOnly
      ? `本讲义基于已选 ${pages.length} 个分P目录构建；当前仅包含公开目录信息，补充字幕或课件后可升级为逐字时间戳溯源。`
      : firstCourseSentence(linkedSections.find(section => section.sourceKind !== 'outline')?.text || linkedSections[0]?.text, `本课围绕「${cleanTitle}」展开，按真实时间戳组织知识脉络。`),
    takeaways,
    chapters,
    glossary,
    mindmap,
    suggestedQuestions,
    reviewCards,
    qa: [],
    annotations,
    materials: courseMaterialList(materials),
    style: normalizedStyle,
    source: 'local',
    sourceMode: outlineOnly ? 'outline' : 'mixed',
    createdAt: now,
    updatedAt: now,
  };
}
