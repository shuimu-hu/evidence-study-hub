import { queryTopic } from './query.js';

export const OFFICIAL_AI_PUBLISHERS = Object.freeze([
  { key: 'openai', name: 'OpenAI', domain: 'openai.com' },
  { key: 'anthropic', name: 'Anthropic', domain: 'anthropic.com' },
]);

export function hostnameMatchesDomain(raw, domain) {
  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/\.$/, '');
    const root = String(domain || '').toLowerCase().replace(/\.$/, '');
    return !!root && (host === root || host.endsWith(`.${root}`));
  } catch { return false; }
}

export function namedOfficialPublishers(question) {
  const text = String(question || '');
  if (!/官方|官网|发布|最新|进展|使用条款|terms|documentation|docs|official|announcement|announced|release|published|latest|news/i.test(text)) return [];
  return OFFICIAL_AI_PUBLISHERS.filter(publisher => new RegExp(`\\b${publisher.name}\\b`, 'i').test(text));
}

export function officialPublisherForUrl(raw, publishers = []) {
  return publishers.find(publisher => hostnameMatchesDomain(raw, publisher.domain)) || null;
}

const OFFICIAL_QUERY_STOPWORDS = new Set(['a', 'an', 'and', 'are', 'about', 'check', 'compare', 'docs', 'documentation', 'find', 'for', 'from', 'in', 'is', 'latest', 'news', 'official', 'on', 'please', 'published', 'release', 'search', 'terms', 'the', 'today', 'verify', 'what', 'with', '官方', '官网', '公告', '发布', '最新', '进展', '检索', '查找', '核对', '汇总']);

export function officialQueryTopic(question, lang = 'zh') {
  const text = String(question || '').replace(/\b(?:OpenAI|Anthropic)\b/gi, ' ')
    .replace(/今日|今天|最新进展|最新|重点检索|官方公告|官方发布|汇总|请帮我|请问/g, ' ');
  const latin = text.match(/[A-Za-z][A-Za-z0-9.-]*(?:\s+[A-Za-z][A-Za-z0-9.-]*){0,5}/g) || [];
  const parts = latin.map(part => part.split(/\s+/).filter(word => !OFFICIAL_QUERY_STOPWORDS.has(word.toLowerCase())).join(' ')).filter(Boolean);
  const chinese = text.match(/[一-鿿0-9]{2,}/g) || [];
  for (const part of chinese) {
    if (/^\d+$/.test(part)) continue;
    const cleaned = part.replace(/^(?:请|帮我|我要|查找|检索|核对|汇总|关于|有关)/, '').replace(/(?:是什么|分别是什么|的主要内容)$/, '');
    if (cleaned.length >= 2 && !OFFICIAL_QUERY_STOPWORDS.has(cleaned)) parts.push(cleaned);
  }
  const topic = [...new Set(parts)].join(' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return /^ai$/i.test(topic) ? '' : topic;
}

export function officialQuerySubject(question, lang = 'zh') {
  const topic = officialQueryTopic(question, lang);
  const latest = /今日|今天|最新|进展|today|latest|news/i.test(question);
  const exactDate = String(question || '').match(/\b(?:19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/)?.[0] || '';
  const years = exactDate ? '' : [...new Set(String(question || '').match(/(?:19|20)\d{2}/g) || [])].join(' ');
  const constraints = [exactDate || years, topic].filter(Boolean).join(' ');
  if (constraints && latest) return `${constraints} ${lang === 'zh' ? '最新 官方公告' : 'latest official announcements'}`.trim();
  if (constraints) return constraints;
  return latest
    ? lang === 'zh' ? 'AI 最新进展 官方公告' : 'latest AI announcements'
    : lang === 'zh' ? '官方发布' : 'official announcements';
}

export function todayInShanghai(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const value = key => parts.find(part => part.type === key)?.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}

export function normalizeDateRange(input = {}, now = new Date()) {
  const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : null;
  let dateFrom = valid(input.date_from);
  let dateTo = valid(input.date_to);
  if (dateFrom && dateTo && dateTo < dateFrom) dateTo = null;
  if (/今日|今天|\btoday\b/i.test(String(input.question || ''))) {
    const today = todayInShanghai(now);
    dateFrom = dateFrom && dateFrom > today ? dateFrom : today;
    dateTo = dateTo && dateTo < today ? dateTo : today;
  }
  return { dateFrom, dateTo };
}

const DATE_TOKEN = String.raw`((?:19|20)\d{2})[-年/.](\d{1,2})[-月/.](\d{1,2})日?`;
const DATE_LABEL = /(?:datepublished|publicationdate|pubdate|published(?:_on|time)?|发布日期|发布时间|出版日期|交易日期|报价日期)/i;

function normalizedDate(match) {
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${match[1]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function extractPublishedDate(...values) {
  for (const value of values) {
    const text = String(value || '').slice(0, 200000);
    const exact = text.match(new RegExp(`^\\s*${DATE_TOKEN}\\s*$`));
    if (normalizedDate(exact)) return normalizedDate(exact);
    for (const tag of text.matchAll(/<meta\b[^>]*>/gi)) {
      if (!DATE_LABEL.test(tag[0])) continue;
      const content = tag[0].match(/\bcontent\s*=\s*["']([^"']+)["']/i)?.[1];
      const date = normalizedDate(String(content || '').match(new RegExp(`(?:^|[^\\d])${DATE_TOKEN}`)));
      if (date) return date;
    }
    const structured = text.match(/"datePublished"\s*:\s*"([^"]+)"/i)?.[1];
    const structuredDate = normalizedDate(String(structured || '').match(new RegExp(`^${DATE_TOKEN}`)));
    if (structuredDate) return structuredDate;
    const body = text
      .replace(/<(?:nav|footer|header|aside)\b[^>]*>[\s\S]*?<\/(?:nav|footer|header|aside)>/gi, ' ')
      .replace(/<\/(?:p|div|article|section|time|tr|li|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ');
    for (const line of body.split(/\n+/)) {
      if (!DATE_LABEL.test(line)) continue;
      const date = normalizedDate(line.match(new RegExp(`(?:^|[^\\d])${DATE_TOKEN}`)));
      if (date) return date;
    }
  }
  return null;
}

export function officialDateStatus(doc = {}, { dateFrom, dateTo } = {}) {
  if (!dateFrom && !dateTo) return { status: 'in_range', date: doc.date || null };
  const date = extractPublishedDate(doc.date);
  if (!date) return { status: 'unknown', date: null };
  if ((dateFrom && date < dateFrom) || (dateTo && date > dateTo)) return { status: 'outside_range', date };
  return { status: 'in_range', date };
}

const TOPIC_PATTERNS = [
  { re: /realtime\s+api/i, alternatives: [['realtime api']] },
  { re: /au99\.99/i, alternatives: [['au99.99']] },
  { re: /金价|黄金价格|黄金报价/i, alternatives: [['金价'], ['黄金价格'], ['黄金报价'], ['黄金']] },
  { re: /氮化镓|\bgan\b/i, alternatives: [['氮化镓'], ['gan']] },
  { re: /击穿场强|breakdown field/i, alternatives: [['击穿场强'], ['breakdown field']] },
  { re: /\brtx\s*5090\b/i, alternatives: [['rtx5090']] },
  { re: /显存|video memory|vram/i, alternatives: [['显存'], ['video memory'], ['vram']] },
  { re: /\bbleu\b/i, alternatives: [['bleu']] },
  { re: /\bgdp\b|国内生产总值/i, alternatives: [['gdp'], ['国内生产总值']] },
  { re: /\baccuracy\b|准确率/i, alternatives: [['accuracy'], ['准确率']] },
  { re: /latency|延迟/i, alternatives: [['latency'], ['延迟']] },
];

export function topicEvidenceMatch(text, question) {
  const source = String(text || '').toLowerCase().replace(/\s+/g, ' ');
  const compactSource = source.replace(/\brtx\s+/g, 'rtx');
  const requestedModel = String(question || '').match(/\brtx\s*5090(?:\s*d)?\b/i)?.[0]?.toLowerCase().replace(/\s+/g, '');
  if (requestedModel) {
    if (requestedModel === 'rtx5090' && /\brtx\s*5090\s*(?:d\b|移动版|mobile|laptop)/i.test(source)) return false;
    if (requestedModel === 'rtx5090d' && !/\brtx\s*5090\s*d\b/i.test(source)) return false;
    if (!compactSource.includes(requestedModel)) return false;
  }
  const groups = TOPIC_PATTERNS.filter(pattern => pattern.re.test(String(question || '')))
    .map(pattern => pattern.alternatives);
  if (!groups.length) {
    const chinese = (String(question || '').match(/[一-鿿]/g) || []).length;
    if (chinese > 4 || chinese === 0) return true;
    const topic = queryTopic(question).replace(/\s+/g, '');
    return !topic || topic.length < 2 || source.replace(/\s+/g, '').includes(topic.toLowerCase());
  }
  return groups.every(group => group.some(terms => terms.every(term => source.includes(term.toLowerCase()))));
}

export function isNumericDateFragment(text, number) {
  const before = String(text || '').slice(Math.max(0, number.index - 12), number.index);
  const after = String(text || '').slice(number.index + number.raw.length, number.index + number.raw.length + 8);
  return /(?:19|20)\d{2}[-年/.]\s*\d{0,2}[-月/.]?\s*$/.test(before) || /^\s*[-月/.]\s*\d{1,2}/.test(after) || /^\s*月/.test(after);
}

export function parseNumericValues(text) {
  const out = [];
  const re = /(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?)\s*(元\s*\/\s*克|美元\s*\/\s*盎司|万亿元|千亿元|百亿元|十亿元|亿元|万元|万亿|千亿|百亿|十亿|亿|万|%|个百分点|milliseconds?|ms|毫秒|分钟|seconds?|秒|美元|dollars?|元|tokens?|token|人|名|篇|项|MV\s*\/\s*cm|GB|TB)?/gi;
  for (const match of String(text || '').matchAll(re)) {
    const value = Number(match[1].replace(/,/g, ''));
    const unit = match[2] || null;
    if (!unit && /[A-Za-z]/.test(String(text || '')[match.index - 1] || '')) continue;
    const number = { raw: match[0].trim(), value, unit, isPercent: unit === '%' || unit === '个百分点', index: match.index };
    if (isNumericDateFragment(text, number)) continue;
    out.push(number);
  }
  return out;
}

export function numbersEquivalent(a, b) {
  if (!a || !b) return false;
  const percent = value => value.unit === '%' || value.unit === '个百分点';
  if (percent(a) !== percent(b)) {
    const bare = a.unit === null ? a : b.unit === null ? b : null;
    if (!bare || !/\./.test(bare.raw)) return false;
  }
  if (percent(a) && percent(b)) return Math.abs(a.value - b.value) <= 0.11;
  const normalized = value => {
    const multipliers = { '万亿元': 1e12, '千亿元': 1e11, '百亿元': 1e10, '十亿元': 1e9, '亿元': 1e8, '万元': 1e4, '万亿': 1e12, '千亿': 1e11, '百亿': 1e10, '十亿': 1e9, '亿': 1e8, '万': 1e4 };
    return value.value * (multipliers[value.unit] || 1);
  };
  const av = normalized(a);
  const bv = normalized(b);
  if (!a.unit || !b.unit) {
    if (Math.abs(a.value - b.value) <= Math.max(0.051, Math.abs(a.value) * 0.005)) return true;
    return a.unit !== b.unit && Math.abs(av - bv) <= Math.max(Math.abs(av), Math.abs(bv)) * 0.005;
  }
  if (av >= 1e6 || bv >= 1e6) return Math.abs(av - bv) <= Math.max(av, bv) * 0.005;
  return Math.abs(av - bv) <= Math.max(0.051, Math.max(av, bv) * 0.005);
}

function quoteDimensions(text) {
  const value = String(text || '');
  const unit = value.match(/元\s*\/\s*克|美元\s*\/\s*盎司|MV\s*\/\s*cm|GB|TB/i)?.[0] || null;
  return {
    market: value.match(/上海黄金交易所|上海期货交易所|纽约商品交易所|伦敦现货市场|现货市场/)?.[0] || null,
    product: value.match(/Au99\.99|Au\(T\+D\)|黄金期货|现货黄金|氮化镓|GaN|RTX\s*5090(?:\s*D)?/i)?.[0] || null,
    metric: value.match(/收盘价|开盘价|最新价|中间价|买入价|卖出价|击穿场强|显存/)?.[0] || null,
    unit,
    date: extractPublishedDate(value.match(/(?:交易日期|报价日期)[：:\s]*[^\n|；。]+/i)?.[0]),
  };
}

export function quoteRequirementGaps(question) {
  if (!/金价|黄金价格|黄金报价|Au99\.99/i.test(String(question || ''))) return [];
  const dimensions = quoteDimensions(question);
  const gaps = [];
  if (!dimensions.product) gaps.push('缺少具体品种（如 Au99.99、现货黄金或期货合约）');
  if (!dimensions.market) gaps.push('缺少市场或报价机构');
  if (!dimensions.metric) gaps.push('缺少报价口径（如收盘价、开盘价或最新价）');
  if (!dimensions.unit) gaps.push('缺少单位（如元/克或美元/盎司）');
  return gaps;
}

export function buildNumericComparison(question, claimed, actual, context = {}) {
  const requiredGaps = quoteRequirementGaps(question);
  const requestedDimensions = quoteDimensions(question);
  const actualDimensions = quoteDimensions(context.text || actual?.raw || '');
  const incompatible = [];
  const sameDimension = (key, a, b) => {
    const normalize = value => String(value).toLowerCase().replace(/\s+/g, '');
    if (normalize(a) === normalize(b)) return true;
    return key === 'product' && /^(?:氮化镓|gan)$/.test(normalize(a)) && /^(?:氮化镓|gan)$/.test(normalize(b));
  };
  for (const key of ['market', 'product', 'metric', 'unit']) {
    if (requestedDimensions[key] && actualDimensions[key]
      && !sameDimension(key, requestedDimensions[key], actualDimensions[key])) incompatible.push(key);
  }
  const actualValue = actual && !requiredGaps.length && !incompatible.length ? actual : null;
  const status = !actualValue ? (requiredGaps.length ? 'ambiguous' : incompatible.length ? 'incomparable' : 'missing')
    : numbersEquivalent(claimed, actualValue) ? 'match' : 'mismatch';
  const labels = { match: '与原始报价一致', mismatch: '与原始报价不符', ambiguous: '报价口径不足，无法对照', incomparable: '报价口径不同，不能替代', missing: '未读到可对照的原始报价' };
  return {
    status,
    label: labels[status],
    claimed: claimed || null,
    actual: actualValue,
    subject: requestedDimensions.product || officialQueryTopic(question) || null,
    metric: requestedDimensions.metric || null,
    unit: requestedDimensions.unit || actualValue?.unit || null,
    date: context.date || actualDimensions.date || null,
    source: actualValue ? {
      title: context.title || null,
      url: context.url || null,
      locator: context.locator || null,
      quote: context.quote || context.text || null,
    } : null,
    gaps: [...requiredGaps, ...incompatible.map(key => `原文与问题的${key === 'market' ? '市场' : key === 'product' ? '品种' : key === 'metric' ? '报价口径' : '单位'}不同`),
      ...(!actualValue && !requiredGaps.length && !incompatible.length ? ['未从同主题、同口径原文读到可对照数值'] : [])],
  };
}

const METRIC_ALIASES = [
  ['accuracy', /accuracy|准确率/gi], ['precision', /precision|精确率|精度/gi], ['recall', /recall|召回率/gi],
  ['f1', /\bf1\b/gi], ['latency', /latency|延迟/gi], ['price', /price|定价|价格/gi],
  ['cost', /cost|成本|费用/gi], ['revenue', /revenue|营收|收入/gi], ['profit', /profit|利润/gi],
  ['growth', /growth|增长率|增速/gi], ['users', /users|用户数|用户量/gi], ['tokens', /tokens?|token数/gi],
  ['context', /context window|上下文长度|上下文窗口/gi], ['speed', /speed|速率/gi],
];

function metricUnitDimension(unit) {
  if (unit === '%' || unit === '个百分点') return 'percent';
  if (/美元|元|万元|亿元/.test(unit || '')) return 'currency';
  if (/ms|毫秒|s|秒/.test(unit || '')) return 'time';
  if (/tokens?|token/i.test(unit || '')) return 'tokens';
  if (/人|名/.test(unit || '')) return 'people';
  return 'count';
}

function metricNumberValue(raw, unit) {
  const value = Number(String(raw).replace(/,/g, ''));
  if (/ms|毫秒/.test(unit || '')) return value / 1000;
  if (/分钟/.test(unit || '')) return value * 60;
  return value;
}

function metricConditions(source, metricIndex) {
  const before = source.slice(Math.max(0, metricIndex - 140), metricIndex);
  const after = source.slice(metricIndex, metricIndex + 100);
  const context = `${before}${after}`;
  const statistic = context.match(/\bP(?:95|99)\b|第\s*(?:95|99)\s*百分位|median|中位数|中位|mean|平均值|算术平均|average/i)?.[0] || null;
  const benchmark = context.match(/([A-Za-z][A-Za-z0-9._-]{2,})\s*(?:benchmark|基准)/i)?.[1]
    || context.match(/(?:benchmark|基准)\s*[:：]?\s*([A-Za-z][A-Za-z0-9._-]{2,})/i)?.[1] || null;
  const conditions = [];
  for (const re of [/小输入|small input/gi, /大输入|large input/gi, /批量\s*(?:为|size\s*[:：]?\s*)?\d+|batch\s+size\s*[:：]?\s*\d+/gi, /温度\s*(?:为|[:：]?\s*)\d+(?:\.\d+)?|temperature\s*[:：]?\s*\d+(?:\.\d+)?/gi]) {
    conditions.push(...(context.match(re) || []).map(value => value.toLowerCase().replace(/\s+/g, ' ')));
  }
  return { statistic: statistic?.toLowerCase().replace(/\s+/g, ' ') || null, benchmark: benchmark?.toLowerCase() || null, conditions: [...new Set(conditions)].sort() };
}

export function comparableMetricValues(text, question) {
  const requested = new Set(METRIC_ALIASES.filter(([, re]) => new RegExp(re.source, 'i').test(String(question || ''))).map(([key]) => key));
  if (!requested.size) return [];
  const source = String(text || '');
  const out = [];
  for (const [metric, re] of METRIC_ALIASES) {
    if (!requested.has(metric)) continue;
    for (const match of source.matchAll(re)) {
      const after = source.slice(match.index + match[0].length, match.index + match[0].length + 24);
      const before = source.slice(Math.max(0, match.index - 140), match.index);
      const number = after.match(/(?<![\d.])(\d+(?:[.,]\d+)?)\s*(%|百分点|milliseconds?|ms|毫秒|分钟|seconds?|秒|美元|dollars?|万元|亿元|元|tokens?|token|人|名|篇|项)?/i)
        || [...before.matchAll(/(?<![\d.])(\d+(?:[.,]\d+)?)\s*(%|百分点|milliseconds?|ms|毫秒|分钟|seconds?|秒|美元|dollars?|万元|亿元|元|tokens?|token|人|名|篇|项)?/gi)].at(-1);
      if (!number) continue;
      const value = Number(number[1].replace(/,/g, ''));
      if (value >= 1900 && value <= 2100 && !number[2]) continue;
      const unit = number[2] || null;
      out.push({
        metric, raw: number[0], value, unit, dimension: metricUnitDimension(unit), index: match.index,
        ...metricConditions(source, match.index),
      });
    }
  }
  return out;
}

function alignedMetric(a, b) {
  return a.metric === b.metric && a.dimension === b.dimension
    && !!a.statistic && a.statistic === b.statistic
    && !!a.benchmark && a.benchmark === b.benchmark
    && !!a.conditions.length && JSON.stringify(a.conditions) === JSON.stringify(b.conditions);
}

export function comparableMetricGaps(docs, question, conflict = null) {
  if (conflict || !/核对|核查|核实|是否一致|一致吗|冲突|矛盾|对比|比较|差异|compare|consistent|conflict|different/i.test(String(question || ''))) return [];
  const entries = [];
  for (const doc of docs) {
    if (doc.sourceKind !== 'primary' || doc.access !== 'full_text' || doc.officialDateStatus === 'outside_range' || doc.officialDateStatus === 'unknown') continue;
    for (const window of doc.windows || []) {
      for (const value of comparableMetricValues(window.text, question)) entries.push({ ...value, url: doc.finalUrl });
    }
  }
  const gaps = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i], b = entries[j];
      if (a.url === b.url || a.metric !== b.metric || a.dimension !== b.dimension || alignedMetric(a, b)) continue;
      const differences = [];
      if (a.statistic !== b.statistic) differences.push(`统计口径不同（${a.statistic || '未说明'} / ${b.statistic || '未说明'}）`);
      if (a.benchmark !== b.benchmark) differences.push(`测试对象不同（${a.benchmark || '未说明'} / ${b.benchmark || '未说明'}）`);
      if (JSON.stringify(a.conditions) !== JSON.stringify(b.conditions)) differences.push(`关键条件不同（${a.conditions.join('、') || '未说明'} / ${b.conditions.join('、') || '未说明'}）`);
      if (differences.length) gaps.push(`${a.metric} 指标不能直接判定冲突：${differences.join('；')}。`);
    }
  }
  return [...new Set(gaps)].slice(0, 4);
}

export function detectComparableMetricConflict(docs, question) {
  if (!/核对|核查|核实|是否一致|一致吗|冲突|矛盾|对比|比较|差异|compare|consistent|conflict|different/i.test(String(question || ''))) return null;
  const entries = [];
  for (const doc of docs) {
    if (doc.sourceKind !== 'primary' || doc.access !== 'full_text' || doc.officialDateStatus === 'outside_range' || doc.officialDateStatus === 'unknown') continue;
    for (const window of doc.windows || []) {
      const values = comparableMetricValues(window.text, question);
      for (const value of values) {
        const previous = entries.find(entry => entry.url !== doc.finalUrl && alignedMetric(entry, value));
        if (previous) {
          const a = metricNumberValue(previous.raw.match(/[\d.,]+/)[0], previous.unit);
          const b = metricNumberValue(value.raw.match(/[\d.,]+/)[0], value.unit);
          if (Math.abs(a - b) > Math.max(0.000001, Math.max(Math.abs(a), Math.abs(b)) * 0.0001)) {
            return { a: previous, b: { ...value, url: doc.finalUrl, title: doc.title, locator: window.locator }, actual: value.raw };
          }
        }
        if (!entries.some(entry => entry.url === doc.finalUrl && entry.metric === value.metric && entry.raw === value.raw
          && entry.statistic === value.statistic && entry.benchmark === value.benchmark && JSON.stringify(entry.conditions) === JSON.stringify(value.conditions))) {
          entries.push({ ...value, url: doc.finalUrl, title: doc.title, locator: window.locator });
        }
      }
    }
  }
  return null;
}

function addressKind(host) {
  let value = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) value = mapped[1];
  if (value === 'localhost' || value.endsWith('.localhost')) return 'blocked';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(value)) {
    const [a, b] = value.split('.').map(Number);
    if (a === 127 || a === 0 || a === 10 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127 || a >= 224) return 'blocked';
    return 'public';
  }
  if (value.includes(':')) {
    if (value === '::1' || value === '::' || /^f[cd]/.test(value) || /^fe[89ab]/.test(value)) return 'blocked';
    const mappedHex = value.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) return addressKind(`${parseInt(mappedHex[1], 16) >> 8}.${parseInt(mappedHex[1], 16) & 255}.${parseInt(mappedHex[2], 16) >> 8}.${parseInt(mappedHex[2], 16) & 255}`);
  }
  return 'public';
}

export async function validatePublicUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('目标地址不是有效 URL。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('目标地址仅支持不含账号密码的 HTTP(S) URL。');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (addressKind(host) === 'blocked') throw new Error('禁止访问内网、回环或云元数据地址。');
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host) && !host.includes(':')) {
    const lookups = await Promise.allSettled([
      Deno.resolveDns(host, 'A'),
      Deno.resolveDns(host, 'AAAA'),
    ]);
    const records = lookups.flatMap(result => result.status === 'fulfilled' && Array.isArray(result.value) ? result.value : []);
    if (!records.length) throw new Error('无法解析目标地址域名。');
    if (records.some(record => addressKind(record) === 'blocked')) throw new Error('禁止访问解析到内网的地址。');
  }
  return url;
}

async function readLimited(response, maxBytes) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('目标响应超过大小限制。');
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}

async function validatedTarget(raw) {
  try { return await validatePublicUrl(raw); }
  catch (error) {
    error.code = 'source_unsafe_url';
    throw error;
  }
}

export async function fetchPublicText(raw, { maxBytes = 1500000, timeout = 15000, maxRedirects = 3, beforeFetch } = {}) {
  let url = await validatedTarget(raw);
  for (let redirects = 0; redirects <= maxRedirects; redirects++) {
    if (beforeFetch) await beforeFetch(url.href);
    let response;
    try {
      response = await fetch(url, { headers: { 'User-Agent': 'EvidenceStudyHub/1.0 (+https://github.com/shuimu-hu/evidence-study-hub)', Accept: 'text/html,application/xhtml+xml,text/plain' }, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      throw Object.assign(new Error(e?.name === 'TimeoutError' ? '读取原文超时。' : '读取原文时网络连接失败。'), { finalUrl: url.href });
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || redirects === maxRedirects) throw Object.assign(new Error('原文重定向无效或次数过多。'), { finalUrl: url.href });
      url = await validatedTarget(new URL(location, url));
      continue;
    }
    if (response.status === 404 || response.status === 410) throw Object.assign(new Error('原文不存在（HTTP 404/410）。'), { code: 'source_not_found', finalUrl: url.href });
    if (response.status === 401 || response.status === 403) throw Object.assign(new Error('原文禁止访问（HTTP 401/403）。'), { code: 'source_access_denied', finalUrl: url.href });
    if (!response.ok) { await response.body?.cancel(); throw Object.assign(new Error(`原文服务暂时不可用（HTTP ${response.status}）。`), { finalUrl: url.href }); }
    const type = response.headers.get('content-type') || '';
    if (/pdf|octet-stream/i.test(type)) throw Object.assign(new Error('当前 Function 版本仅读取 HTML 原文，PDF 请使用原文链接。'), { finalUrl: url.href });
    return { text: await readLimited(response, maxBytes), url: url.href, contentType: type };
  }
  throw new Error('原文重定向无效。');
}

const robotsCache = new Map();
function robotsRules(text, agent) {
  const groups = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const match = line.match(/^([^:]+):\s*(.*)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === 'user-agent') {
      if (current?.rules.length) { groups.push(current); current = null; }
      if (!current) current = { agents: [], rules: [], delay: 0 };
      current.agents.push(value.toLowerCase());
    } else if (current && (key === 'allow' || key === 'disallow')) {
      if (value) current.rules.push({ allow: key === 'allow', path: value });
    } else if (current && key === 'crawl-delay') {
      const delay = Number(value);
      if (Number.isFinite(delay) && delay >= 0) current.delay = Math.min(delay, 2);
    }
  }
  if (current) groups.push(current);
  const a = agent.toLowerCase();
  const specific = groups.filter(g => g.agents.some(x => x !== '*' && a.includes(x)));
  return specific[0] || groups.find(g => g.agents.includes('*')) || { rules: [], delay: 0 };
}

export async function robotsAllows(raw) {
  let target;
  try { target = await validatePublicUrl(raw); }
  catch (error) { error.code = 'source_unsafe_url'; throw error; }
  const origin = target.origin;
  let entry = robotsCache.get(origin);
  if (!entry) {
    entry = (async () => {
      try {
        const response = await fetchPublicText(new URL('/robots.txt', origin), { maxBytes: 300000, timeout: 6000, maxRedirects: 2 });
        const group = robotsRules(response.text, 'EvidenceStudyHub');
        return { rules: group.rules, delay: group.delay, fetchedAt: Date.now() };
      } catch { return { unavailable: true, fetchedAt: Date.now() }; }
    })();
    robotsCache.set(origin, entry);
    if (robotsCache.size > 100) robotsCache.delete(robotsCache.keys().next().value);
  }
  const robots = await entry;
  if (robots.unavailable) return { allowed: false, reason: '无法读取 robots.txt，未抓取原文。' };
  const path = `${target.pathname}${target.search}`;
  const matches = robots.rules.filter(rule => {
    const anchored = rule.path.endsWith('$');
    const source = (anchored ? rule.path.slice(0, -1) : rule.path)
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    return new RegExp(`^${source}${anchored ? '$' : ''}`).test(path);
  }).sort((a, b) => b.path.length - a.path.length);
  const winner = matches[0];
  return { allowed: !winner || winner.allow, delay: robots.delay, reason: winner && !winner.allow ? 'robots.txt 禁止抓取该路径。' : '' };
}

export function extractHtmlText(html) {
  return String(html || '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ')
    .replace(/<(?:nav|footer|header|aside|form)\b[^>]*>[\s\S]*?<\/(?:nav|footer|header|aside|form)>/gi, ' ')
    .replace(/<(?:script|style|noscript|iframe)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript|iframe)>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(?:p|div|article|section|li|tr|h[1-6]|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
    .slice(0, 500000);
}
