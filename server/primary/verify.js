import { normText, tokenize, truncate } from './util.js';
import { expandTokens, extractYears } from './router.js';
import { buildNumericComparison, isNumericDateFragment, numbersEquivalent, officialPublisherForUrl, quoteRequirementGaps, topicEvidenceMatch } from '../../functions/shared/http.js';

export { tokenize };

const UNIT_MULT = { '万亿': 1e12, '千亿': 1e11, '百亿': 1e10, '十亿': 1e9, '亿元': 1e8, '亿': 1e8, '万元': 1e4, '万': 1e4, '千': 1e3 };
const NUM_RE = /(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?)\s*(元\s*\/\s*克|美元\s*\/\s*盎司|万亿|千亿|百亿|十亿|亿元|亿|万元|万|%|个百分点|milliseconds?|ms|毫秒|分钟|seconds?|秒|美元|元|人|吨|位|名|篇|项|MV\s*\/\s*cm|GB|TB)?/gi;

export function parseNumbers(text) {
  const out = [];
  for (const m of text.matchAll(NUM_RE)) {
    const raw = m[0];
    const value = parseFloat(m[1].replace(/,/g, ''));
    const unit = m[2] || null;
    if (!unit && /[A-Za-z]/.test(text[m.index - 1] || '')) continue;
    if (unit === '年' || (!unit && value >= 1900 && value <= 2100 && /年|第|版|页|表|卷|期/.test(text.slice(m.index + raw.length, m.index + raw.length + 2)))) continue;
    if (value >= 1900 && value <= 2100 && text.slice(Math.max(0, m.index - 1), m.index + raw.length + 1).includes('年')) continue;
    const isPercent = unit === '%' || unit === '个百分点';
    const mult = UNIT_MULT[unit] || 1;
    const number = { raw: normText(raw), value, unit, normalized: value * mult, isPercent, index: m.index };
    if (isNumericDateFragment(text, number)) continue;
    out.push(number);
  }
  return out;
}

export function numbersMatch(a, b) {
  return numbersEquivalent(a, b);
}

export function extractAtoms(question) {
  const numbers = parseNumbers(question).filter(n => !/^\d{4}$/.test(n.raw) || n.unit);
  const phrases = [...question.matchAll(/["“”‘’「『]([^"“”‘’」』]{3,90})["“”‘’」』]/g)].map(m => normText(m[1]));
  const titles = [...question.matchAll(/《([^》]{3,60})》/g)].map(m => m[1]);
  const tokens = [...new Set([...tokenize(question), ...expandTokens(question)])];
  return { numbers, phrases, titles, tokens, question };
}

function contextScore(windowText, tokens) {
  const t = windowText.toLowerCase();
  let hit = 0;
  for (const w of tokens) if (t.includes(w.toLowerCase())) hit++;
  return tokens.length ? hit / tokens.length : 0;
}

function officialDateEligible(doc) {
  return doc.officialDateStatus !== 'outside_range' && doc.officialDateStatus !== 'unknown';
}

function bodyWindow(window) {
  return ['paragraph', 'table_row', 'pdf_line', 'abstract'].includes(window?.kind);
}

function relevantWindow(window, question) {
  return bodyWindow(window) && topicEvidenceMatch(window.text, question);
}

function officialPublisherKey(doc, route) {
  return doc.officialPublisher || officialPublisherForUrl(doc.finalUrl, route?.officialPublishers)?.key || null;
}

export function matchAtoms(atoms, docs, route = {}) {
  const matches = [];
  const wantsTable = /原表|表号|表格|口径/.test(atoms.question || '');
  const qYears = extractYears(atoms.question || '');
  const keyAtoms = [
    ...atoms.numbers.map(n => ({ kind: 'number', atom: n, label: `数值 ${n.raw}` })),
    ...atoms.phrases.map(p => ({ kind: 'phrase', atom: p, label: `引语「${p}」` })),
  ];

  for (const key of keyAtoms) {
    const found = [];
    for (const doc of docs) {
      if (doc.access === 'failed') continue;
      const dataYear = qYears.length
        ? ((doc.text || '').replace(/^\s*（20\d{2}年\d{1,2}月\d{1,2}日）/, '').match(/(?:19|20)\d{2}/) || [])[0]
        : null;
      for (const w of doc.windows || []) {
        if (!relevantWindow(w, atoms.question)) continue;
        let hit = false;
        let detail = null;
        if (key.kind === 'number') {
          const nums = parseNumbers(w.text);
          const hu = (w.kind === 'table_row' && key.atom.unit && UNIT_MULT[key.atom.unit])
            ? ((w.text.match(/[（(](万亿|千亿|百亿|十亿|亿元|亿|万元|万)[）)]|单位：\s*(万亿|千亿|百亿|十亿|亿元|亿|万元|万)/) || []).slice(1).find(Boolean) || null)
            : null;
          const m = nums.find(n => numbersMatch(key.atom, n)
            || (hu && !n.unit && numbersMatch(key.atom, { ...n, unit: hu, normalized: n.value * UNIT_MULT[hu] })));
          if (m) {
            hit = true; detail = m.raw;
            if (qYears.length) {
              const head = `${w.tableTitle || ''} ${w.tableCaption || ''} ${doc.title || ''}`;
              let ys = head.match(/(?:19|20)\d{2}/g) || [];
              if (!ys.length && m.index >= 0) {
                const s = Math.max(w.text.lastIndexOf('。', m.index), w.text.lastIndexOf('；', m.index), w.text.lastIndexOf('\n', m.index)) + 1;
                let e = w.text.indexOf('。', m.index);
                if (e < 0) e = w.text.length;
                ys = w.text.slice(s, e + 1).match(/(?:19|20)\d{2}/g) || [];
              }
              if (ys.length) { if (!qYears.some(y => ys.includes(y))) hit = false; }
              else if ((w.kind === 'table_row' || w.kind === 'paragraph') && dataYear && !qYears.includes(dataYear)) hit = false;
            }
          }
        } else {
          const needle = key.atom.replace(/\s+/g, '');
          const hay = w.text.replace(/\s+/g, '');
          if (hay.includes(needle)) { hit = true; detail = key.atom; }
          else {
            const loose = key.atom.replace(/[，。、；：,.;;:]/g, '');
            if (loose.length >= 6 && hay.replace(/[，。、；：,.;;:]/g, '').includes(loose)) { hit = true; detail = key.atom; }
          }
        }
        if (!hit) continue;
        const ctx = contextScore(w.text, atoms.tokens);
        const accessWeight = doc.access === 'full_text' ? 1 : doc.access === 'abstract_only' ? 0.55 : 0.3;
        const kindWeight = doc.sourceKind === 'primary' ? 1.5 : 0.8;
        const windowWeight = w.kind === 'table_row' ? (wantsTable ? 1.5 : 1.1) : w.kind === 'pdf_line' ? 1.1 : w.kind === 'abstract' ? 0.8 : 1;
        found.push({
          doc, window: w, detail,
          score: (2 + ctx * 3) * accessWeight * kindWeight * windowWeight,
        });
      }
    }
    found.sort((a, b) => b.score - a.score);
    matches.push({ key, found: found.slice(0, 4), verified: found.some(f => !route.officialPublishers?.length || officialDateEligible(f.doc)) });
  }

  if (!keyAtoms.length) {
    const topic = [];
    for (const doc of docs) {
      if (doc.access === 'failed') continue;
      for (const w of doc.windows || []) {
        if (!relevantWindow(w, atoms.question) || w.text.length < 30) continue;
        const scoredText = w.text + (w.caption ? ' ' + w.caption : '');
        const ctx = officialPublisherKey(doc, route) ? Math.max(contextScore(scoredText, atoms.tokens), 0.15) : contextScore(scoredText, atoms.tokens);
        if (ctx < 0.15) continue;
        const accessWeight = doc.access === 'full_text' ? 1 : 0.5;
        const kindWeight = doc.sourceKind === 'primary' ? 1.5 : 0.8;
        const hasResult = parseNumbers(w.text).some(n => n.value >= 1.5 && !(n.value >= 1900 && n.value <= 2100 && !n.unit));
        const numericBonus = hasResult ? 1.4 : 1;
        const specific = atoms.tokens.filter(t => t.includes('-'));
        const directionBonus = !specific.length ? 1
          : specific.some(t => scoredText.toLowerCase().includes(t)) ? 1.6 : 0.8;
        const adjVal = metricAdjacentValue(w.text, atoms.tokens);
        const adjacencyBonus = adjVal ? (/\./.test(adjVal) ? 1.6 : 1.4) : 1;
        topic.push({ doc, window: w, score: ctx * accessWeight * kindWeight * numericBonus * directionBonus * adjacencyBonus, ctx });
      }
    }
    topic.sort((a, b) => b.score - a.score);
    const found = [];
    if (route.officialPublishers?.length) {
      for (const publisher of route.officialPublishers) {
        const best = topic.find(item => officialPublisherKey(item.doc, route) === publisher.key
          && item.doc.sourceKind === 'primary' && item.doc.access === 'full_text' && officialDateEligible(item.doc) && item.ctx >= 0.15)
          || topic.find(item => officialPublisherKey(item.doc, route) === publisher.key);
        if (best) found.push(best);
      }
      for (const item of topic) {
        if (found.length >= 6) break;
        if (!found.includes(item)) found.push(item);
      }
    } else found.push(...topic.slice(0, 5));
    const covered = route.officialPublishers?.length
      ? route.officialPublishers.every(publisher => found.some(item => officialPublisherKey(item.doc, route) === publisher.key
        && item.doc.sourceKind === 'primary' && item.doc.access === 'full_text' && officialDateEligible(item.doc)
        && relevantWindow(item.window, atoms.question) && item.ctx >= 0.15))
      : topic.some(t => t.doc.sourceKind === 'primary' && t.doc.access === 'full_text' && t.ctx >= 0.15);
    matches.push({
      key: { kind: 'topic', atom: atoms.tokens, label: '问题主题' },
      found,
      verified: covered,
      openQuestion: true,
    });
  }
  return matches;
}

export function decideVerdict(matches, docs, route, atoms) {
  const notes = [];
  const gaps = [];
  if (!matches.length) return { verdict: '未证实', notes, gaps };

  const open = matches.find(m => m.openQuestion);
  if (open) {
    const best = open.found[0];
    if (!best) return { verdict: '未证实', notes: ['未检索到与问题主题直接相关的原文段落。'], gaps };
    if (open.verified) {
      notes.push('数值/答案直接读自原始来源正文，问题本身未预设待核对数值。');
      return { verdict: '已证实', notes, gaps };
    }
    if (route.officialPublishers?.length) {
      const covered = route.officialPublishers.filter(publisher => open.found.some(item => officialPublisherKey(item.doc, route) === publisher.key
        && item.doc.sourceKind === 'primary' && item.doc.access === 'full_text' && officialDateEligible(item.doc)
        && relevantWindow(item.window, atoms.question)));
      const missing = route.officialPublishers.filter(publisher => !covered.includes(publisher)).map(publisher => publisher.name);
      if (covered.length) {
        notes.push(`已读取 ${covered.map(publisher => publisher.name).join('、')} 官网正文；未取得 ${missing.join('、')} 在请求时间范围内的直接证据。`);
        return { verdict: '部分证实', notes, gaps };
      }
    }
    if (best.doc.sourceKind === 'primary') {
      notes.push('仅在原始来源的摘要/目录层面找到相关内容，未读到全文。');
      return { verdict: '部分证实', notes, gaps };
    }
    notes.push('相关内容仅见于二手来源，未定位到原始出处正文。');
    return { verdict: '未证实', notes, gaps };
  }

  const verified = matches.filter(m => m.verified);
  const primaryKey = matches.filter(m => m.found.some(f => f.doc.sourceKind === 'primary'));
  const fullTextKey = matches.filter(m => m.found.some(f => f.doc.sourceKind === 'primary' && f.doc.access === 'full_text' && (!route.officialPublishers?.length || officialDateEligible(f.doc))));

  if (route.type === 'news' && atoms.phrases.length) {
    const phraseMatch = matches.find(m => m.key.kind === 'phrase');
    if (phraseMatch?.verified) {
      const inPrimary = phraseMatch.found.some(f => f.doc.sourceKind === 'primary');
      notes.push(inPrimary
        ? '已证实「该发言/文本确实存在」于原始公告、实录或原文；发言内容所述事实本身的真实性未独立核对。'
        : '仅在媒体报道中找到该引语，未找到公告/采访/发布会实录等原始文本；「某人确实说过」尚未在原始层面证实。');
    }
  }

  if (verified.length === matches.length) {
    if (fullTextKey.length === matches.length) return { verdict: '已证实', notes, gaps };
    if (primaryKey.length === matches.length) {
      notes.push('关键内容仅在摘要层面核对（仅核对摘要），未读到全文。');
      return { verdict: '部分证实', notes, gaps };
    }
    notes.push('关键内容仅在二手来源中出现，未定位到原始出处正文，不能据此证实说法。');
    return { verdict: '未证实', notes, gaps };
  }
  if (verified.length > 0) {
    const missing = matches.filter(m => !m.verified).map(m => m.key.label);
    notes.push(`部分关键内容已核实，未核实：${missing.join('、')}。`);
    return { verdict: '部分证实', notes, gaps };
  }

  const secondaryOnly = matches.some(m => m.found.length);
  if (secondaryOnly) {
    notes.push('说法中的关键内容仅见于二手转述，未在原始来源中找到直接支持段落。');
  } else {
    notes.push('未在任何实际读取的页面中找到说法的关键内容。');
  }
  return { verdict: '未证实', notes, gaps };
}

const METRIC_PRIORITY = new Set(['bleu', 'gleu', 'rouge', 'meteor', 'accuracy', 'precision', 'recall', 'f1', 'perplexity', 'auc', 'gdp', 'cpi', 'ppi', 'gni', 'unemployment', 'inflation', 'revenue', 'profit', 'population', 'growth']);

export function extractMetricValue(windowText, tokens = []) {
  const text = windowText;
  const lower = text.toLowerCase();
  const isRef = (s, n) => /(?:table|figure|section|eq|equation|表|图|第)\s*$/i.test(s.slice(Math.max(0, n.index - 10), n.index))
    || s.slice(Math.max(0, n.index - 1), n.index) === '['
    || /^\s*\]/.test(s.slice(n.index + n.raw.length))
    || (n.value <= 12 && !n.unit && /^\s*\)/.test(s.slice(n.index + n.raw.length)))
    || (n.value <= 30 && !n.unit && /^\s+[A-Z][a-z]/.test(s.slice(n.index + n.raw.length)));
  const eligible = (s) => (n) => n.value >= 1.5 && !(n.value >= 1900 && n.value <= 2100 && !n.unit) && !isRef(s, n);
  const ordered = [...tokens.filter(t => METRIC_PRIORITY.has(t)), ...tokens.filter(t => !METRIC_PRIORITY.has(t))];
  for (const t of ordered) {
    if (t.length < 3) continue;
    let idx = lower.indexOf(t.toLowerCase());
    while (idx >= 0) {
      const after = text.slice(idx + t.length, idx + t.length + 60);
      const nums = parseNumbers(after).filter(eligible(after));
      if (nums.length) return nums[0].raw;
      idx = lower.indexOf(t.toLowerCase(), idx + 1);
    }
  }
  const all = parseNumbers(text).filter(eligible(text));
  return all[0]?.raw || null;
}

export function metricAdjacentValue(windowText, tokens = []) {
  const lower = windowText.toLowerCase();
  for (const t of tokens) {
    if (!METRIC_PRIORITY.has(t)) continue;
    let idx = lower.indexOf(t);
    while (idx >= 0) {
      const after = windowText.slice(idx + t.length, idx + t.length + 30);
      const nums = parseNumbers(after).filter(n => n.value >= 1.5 && !(n.value >= 1900 && n.value <= 2100 && !n.unit)
        && after.slice(Math.max(0, n.index - 1), n.index) !== '['
        && !(n.value <= 30 && !n.unit && /^\s+[A-Z][a-z]/.test(after.slice(n.index + n.raw.length))));
      if (nums.length) return nums[0].raw;
      idx = lower.indexOf(t, idx + 1);
    }
  }
  return null;
}

export function detectMismatch(matches, docs, atoms) {
  if (!atoms.numbers.length || quoteRequirementGaps(atoms.question).length) return null;
  const claimed = atoms.numbers[0];
  for (const doc of docs) {
    if (doc.sourceKind !== 'primary' || doc.access !== 'full_text'
      || doc.officialDateStatus === 'outside_range' || doc.officialDateStatus === 'unknown') continue;
    for (const w of doc.windows || []) {
      if (!relevantWindow(w, atoms.question)) continue;
      const nums = parseNumbers(w.text).filter(number => {
        if (number.isPercent !== claimed.isPercent) return false;
        if (number.value >= 1900 && number.value <= 2100 && !number.unit) return false;
        const around = w.text.slice(Math.max(0, number.index - 1), number.index + number.raw.length + 1);
        return !/^\d{1,2}\s*月$/.test(number.raw) && !/[-/]\d{1,2}[-/]/.test(around);
      });
      const near = nums.filter(number => !numbersMatch(claimed, number)
        && Math.abs(Math.log10((number.normalized || 1) / (claimed.normalized || 1))) < 1.5);
      if (!near.length || nums.some(number => numbersMatch(claimed, number))) continue;
      const comparison = buildNumericComparison(atoms.question, claimed, near[0], {
        doc, window: w, text: w.text, date: doc.date, title: doc.title, url: doc.finalUrl, locator: w.locator,
        quote: truncate(w.text, 420),
      });
      if (comparison.status === 'mismatch') return { doc, window: w, actual: near[0].raw, comparison };
    }
  }
  return null;
}