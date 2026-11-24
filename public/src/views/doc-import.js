// 模块 1（W6.8）：.docx / .pptx 零依赖原生解析。
// ZIP 容器纯前端解析：Stored(0) 直接切片，Deflate(8) 走浏览器原生 DecompressionStream('deflate-raw')。
// 输出与 pdf-import.js 同构的 { paragraphs, summary, meta }，段落 id 统一 `{kind}-{页/段号}-{片段}`。

const MAX_PARAGRAPH = 16_000;
const MAX_ENTRIES = 4000;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

function splitLong(text, makeId, makeLabel) {
  const parts = [];
  while (text.length > MAX_PARAGRAPH) {
    let end = text.lastIndexOf('\n', MAX_PARAGRAPH);
    if (end < MAX_PARAGRAPH / 2) end = text.lastIndexOf(' ', MAX_PARAGRAPH);
    if (end < MAX_PARAGRAPH / 2) end = MAX_PARAGRAPH;
    const before = text.charCodeAt(end - 1);
    if (before >= 0xd800 && before <= 0xdbff) end--;
    parts.push(text.slice(0, end).trim());
    text = text.slice(end).trimStart();
  }
  if (text) parts.push(text);
  return parts.filter(Boolean).map((part, i) => ({
    id: makeId(i + 1),
    label: makeLabel(parts.length > 1 ? ` · 片段 ${i + 1}` : ''),
    text: part,
  }));
}

// ---- 轻量 ZIP 读取器：只建中央目录索引，按需解压单个条目 ----
async function openZip(buffer) {
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  // 从尾部扫描 EOCD（0x06054b50），注释最长 65535
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP 容器（.docx / .pptx 文件可能已损坏）。');
  const count = dv.getUint16(eocd + 10, true);
  let ptr = dv.getUint32(eocd + 16, true);
  if (count > MAX_ENTRIES) throw new Error('文件内条目过多，已拒绝解析。');
  const index = new Map();
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (ptr + 46 > u8.length || dv.getUint32(ptr, true) !== 0x02014b50) break;
    const method = dv.getUint16(ptr + 10, true);
    const compSize = dv.getUint32(ptr + 20, true);
    const rawSize = dv.getUint32(ptr + 24, true);
    const nameLen = dv.getUint16(ptr + 28, true);
    const extraLen = dv.getUint16(ptr + 30, true);
    const commentLen = dv.getUint16(ptr + 32, true);
    const localOffset = dv.getUint32(ptr + 42, true);
    const name = dec.decode(u8.subarray(ptr + 46, ptr + 46 + nameLen));
    if (!name.endsWith('/')) index.set(name, { method, compSize, rawSize, localOffset });
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  let totalRead = 0;
  return {
    names: [...index.keys()],
    async read(name) {
      const entry = index.get(name);
      if (!entry) return null;
      const { method, compSize, rawSize, localOffset } = entry;
      if (localOffset + 30 > u8.length || dv.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error('ZIP 局部文件头损坏。');
      }
      const nameLen = dv.getUint16(localOffset + 26, true);
      const extraLen = dv.getUint16(localOffset + 28, true);
      const start = localOffset + 30 + nameLen + extraLen;
      const comp = u8.subarray(start, start + compSize);
      if (method === 0) return comp;
      if (method !== 8) throw new Error(`不支持的 ZIP 压缩方式 ${method}（仅支持 Stored / Deflate）。`);
      if (rawSize > MAX_TOTAL_BYTES || totalRead + rawSize > MAX_TOTAL_BYTES) throw new Error('解压后内容过大，已拒绝解析。');
      totalRead += rawSize;
      const stream = new Blob([comp]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    },
    async readText(name) {
      const bytes = await this.read(name);
      return bytes ? new TextDecoder().decode(bytes) : null;
    },
  };
}

function decodeXml(s) {
  return String(s)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

// ---- .docx：word/document.xml 按 <w:p> 段落提取纯文本 ----
export async function readDocx(file, { signal } = {}) {
  const zip = await openZip(await file.arrayBuffer());
  signal?.throwIfAborted();
  const xml = await zip.readText('word/document.xml');
  if (!xml) throw new Error('缺少 word/document.xml，不是有效的 Word (.docx) 文档。');
  const paragraphs = [];
  let n = 0;
  for (const m of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    signal?.throwIfAborted();
    const body = m[1]
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');
    let text = '';
    for (const t of body.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) text += decodeXml(t[1]);
    text = text.trim();
    if (!text) continue;
    n++;
    paragraphs.push(...splitLong(text, i => `docx-${n}-${i}`, suffix => `第 ${n} 段${suffix}`));
  }
  return {
    paragraphs,
    summary: `Word 文档 · ${n} 个非空段落`,
    meta: { kind: 'docx', name: file.name, paragraphCount: n },
  };
}

// ---- .pptx：ppt/slides/slideN.xml 按页码排序，提取每页 <a:t> 文本 ----
export async function readPptx(file, { signal } = {}) {
  const zip = await openZip(await file.arrayBuffer());
  signal?.throwIfAborted();
  const slides = zip.names
    .map(name => ({ name, num: Number((name.match(/^ppt\/slides\/slide(\d+)\.xml$/) || [])[1] || 0) }))
    .filter(s => s.num > 0)
    .sort((a, b) => a.num - b.num);
  if (!slides.length) throw new Error('缺少 ppt/slides/slideN.xml，不是有效的 PowerPoint (.pptx) 课件。');
  const paragraphs = [];
  let emptyPages = 0;
  for (const { name, num } of slides) {
    signal?.throwIfAborted();
    const xml = await zip.readText(name);
    if (!xml) continue;
    const lines = [];
    for (const p of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
      let line = '';
      for (const t of p[1].matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)) line += decodeXml(t[1]);
      line = line.trim();
      if (line) lines.push(line);
    }
    const text = lines.join('\n').trim();
    if (!text) { emptyPages++; continue; }
    paragraphs.push(...splitLong(text, i => `pptx-${num}-${i}`, suffix => `第 ${num} 页${suffix}`));
  }
  return {
    paragraphs,
    emptyPages,
    summary: `PPT 课件 · ${slides.length} 页`,
    meta: { kind: 'pptx', name: file.name, slideCount: slides.length },
  };
}

export async function readDocFile(file, opts = {}) {
  if (/\.docx$/i.test(file.name)) return readDocx(file, opts);
  if (/\.pptx$/i.test(file.name)) return readPptx(file, opts);
  throw new Error('仅支持 .docx / .pptx 文件。');
}

// ---- 刷题智能切题：按题号 / 选项 / 答案 / 解析切分整卷文本 ----
// 输出与 quiz-store 标准客观题格式兼容的题目数组（type/stem/options/answer/explanation）。
const Q_START = /^\s*(?:(\d{1,3})\s*[.、．)）]|第\s*(\d{1,3})\s*题\s*[：:.、．)）]?|Q\s*(\d{1,3})\s*[.、．:：)）])\s*(.*)$/i;
const OPT_LINE = /^\s*([A-H])\s*[.、．)）:：]\s*(.*)$/;
const ANS_LINE = /^\s*(?:答案|参考答案)\s*[:：]\s*(.*)$/;
const EXPL_LINE = /^\s*(?:解析|答案解析|分析)\s*[:：]\s*(.*)$/;
const SRC_LINE = /^\s*(?:来源|出处)\s*[:：]\s*(.*)$/;

export function splitExamQuestions(rawText) {
  const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
  const items = [];
  let cur = null;
  let field = 'stem';
  const flush = () => { if (cur) items.push(cur); cur = null; };
  for (const line of lines) {
    const q = line.match(Q_START);
    if (q) {
      flush();
      const no = Number(q[1] || q[2] || q[3]);
      cur = { no, stem: (q[4] || '').trim(), options: [], answerRaw: '', explanation: '', source: '' };
      field = 'stem';
      continue;
    }
    if (!cur) continue;
    const opt = line.match(OPT_LINE);
    if (opt) {
      cur.options.push({ key: opt[1], text: opt[2].trim() });
      field = 'opt';
      continue;
    }
    const ans = line.match(ANS_LINE);
    if (ans) { cur.answerRaw = ans[1].trim(); field = 'answer'; continue; }
    const expl = line.match(EXPL_LINE);
    if (expl) { cur.explanation = expl[1].trim(); field = 'explanation'; continue; }
    const src = line.match(SRC_LINE);
    if (src) { cur.source = src[1].trim(); field = 'source'; continue; }
    const text = line.trim();
    if (!text) continue;
    if (field === 'stem') cur.stem += (cur.stem ? '\n' : '') + text;
    else if (field === 'opt' && cur.options.length) cur.options[cur.options.length - 1].text += ' ' + text;
    else if (field === 'answer') cur.answerRaw += ' ' + text;
    else if (field === 'explanation') cur.explanation += '\n' + text;
    else if (field === 'source') cur.source += ' ' + text;
  }
  flush();
  return items.map((item, i) => {
    const no = item.no || i + 1;
    const optionTexts = item.options.map(o => `${o.key}. ${o.text}`);
    const ansLetters = [...new Set((item.answerRaw.toUpperCase().match(/[A-H]/g) || []))]
      .filter(k => item.options.some(o => o.key === k));
    let type, answer;
    if (item.options.length >= 2 && ansLetters.length) {
      type = ansLetters.length > 1 ? 'multi' : 'single';
      answer = type === 'multi' ? ansLetters : ansLetters[0];
    } else if (/^(对|正确|错|错误|T|F|true|false|√|×)$/i.test(item.answerRaw.trim())) {
      type = 'judge';
      answer = /^(对|正确|T|true|√)$/i.test(item.answerRaw.trim());
    } else {
      // 缺答案 / 无选项：按主观题导入，选项并入题干保留信息
      type = 'subjective';
      answer = item.answerRaw || item.explanation || '';
    }
    const stem = type === 'subjective' && optionTexts.length
      ? item.stem + '\n' + optionTexts.join('\n')
      : item.stem;
    return {
      id: no, type, stem,
      options: type === 'subjective' || type === 'judge' ? [] : item.options.map(o => o.text),
      answer,
      explanation: item.explanation,
      source: item.source || '智能切题导入',
      chapter: '导入试卷',
      missingAnswer: type === 'subjective' && !item.answerRaw,
    };
  }).filter(q => q.stem);
}