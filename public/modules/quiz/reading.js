/**
 * reading.js — 阅读理解「左文右题」纯逻辑层（不依赖 DOM）
 * 解析【阅读原文 · …】/【题目】题干、荧光高亮区间合并、解析【定位句】原文匹配。
 * 高亮按文章 key 持久化到 localStorage（evidenceQuiz.highlights.v1）。
 */

export const HL_STORAGE_KEY = 'evidenceQuiz.highlights.v1';

/** 识别长文题（仔细阅读 / 选词填空 / 长篇信息匹配）：拆出原文段落与小题题干；非长文题返回 null */
export function parsePassage(q) {
  const stem = String(q?.stem || '');
  const headM = stem.match(/^\s*【(阅读原文|选词填空原文|长篇阅读原文)([^】]*)】/);
  const qi = stem.indexOf('【题目】');
  if (!headM || qi < 0) return null;
  const kind = headM[1];
  const title = headM[2].replace(/^\s*·\s*/, '').trim() || kind;
  const body = stem.slice(stem.indexOf(headM[0]) + headM[0].length, qi).trim();
  const paragraphs = body.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  if (!paragraphs.length) return null;
  const question = stem.slice(qi + 4).trim();
  return { key: `${q.bankId}::${title}`, kind, title, paragraphs, question };
}

export function loadHighlights(storage) {
  if (!storage) return {};
  try {
    const raw = JSON.parse(storage.getItem(HL_STORAGE_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

export function saveHighlights(storage, data) {
  if (!storage) return;
  try { storage.setItem(HL_STORAGE_KEY, JSON.stringify(data)); } catch { /* 存储不可用时降级为会话内高亮 */ }
}

/** 同段落内重叠 / 相邻区间合并；返回按段落与起点排序的新数组 */
export function mergeRanges(list) {
  const byP = new Map();
  for (const r of list) {
    if (!r || r.end <= r.start) continue;
    if (!byP.has(r.p)) byP.set(r.p, []);
    byP.get(r.p).push({ ...r });
  }
  const out = [];
  for (const arr of byP.values()) {
    arr.sort((a, b) => a.start - b.start || a.end - b.end);
    let cur = null;
    for (const r of arr) {
      if (cur && r.start <= cur.end) cur.end = Math.max(cur.end, r.end);
      else { cur = r; out.push(cur); }
    }
  }
  return out.sort((a, b) => a.p - b.p || a.start - b.start);
}

/** 从解析中提取【定位句】文本（到行尾） */
export function extractLocate(explanation) {
  const m = String(explanation || '').match(/【定位句】([^\n]+)/);
  return m ? m[1].trim() : '';
}

/** 从听力解析中提取【定位】原文证据段（到下一个【…】标记或文末），供「精听原文」对照 */
export function extractTranscript(explanation) {
  const m = String(explanation || '').match(/【定位】([\s\S]*?)(?=\n【|$)/);
  return m ? m[1].trim() : '';
}

function normSearch(hay, needle) {
  let norm = '';
  const map = [];
  for (let i = 0; i < hay.length; i++) {
    const c = hay[i];
    if (/\s/.test(c)) {
      if (norm.endsWith(' ')) continue;
      norm += ' '; map.push(i);
    } else { norm += c; map.push(i); }
  }
  const n = needle.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!n) return null;
  const at = norm.toLowerCase().indexOf(n);
  if (at < 0) return null;
  return { start: map[at], end: map[at + n.length - 1] + 1 };
}

/**
 * 在原文段落中匹配定位句：去掉首尾引号与末尾省略号后，
 * 依次尝试整句 → 省略号前缀 → 逐步缩短的前缀；返回 { p, start, end } 或 null。
 */
export function findLocate(paragraphs, locate) {
  let needle = String(locate || '').trim()
    .replace(/^[“”"'….\s]+/, '')
    .replace(/[.…\s]+$/, '')
    .replace(/[“”"']+$/, '')
    .trim();
  if (!needle) return null;
  const candidates = [needle];
  const ell = needle.search(/…|\.\.\./);
  if (ell > 12) candidates.push(needle.slice(0, ell).replace(/[“”"',\s]+$/, ''));
  for (const len of [80, 60, 40, 24]) {
    if (needle.length > len) candidates.push(needle.slice(0, len));
  }
  for (const cand of candidates) {
    if (cand.trim().length < 12) continue;
    for (let p = 0; p < paragraphs.length; p++) {
      const raw = paragraphs[p].indexOf(cand);
      if (raw >= 0) return { p, start: raw, end: raw + cand.length };
      const hit = normSearch(paragraphs[p], cand);
      if (hit) return { p, ...hit };
    }
  }
  return null;
}