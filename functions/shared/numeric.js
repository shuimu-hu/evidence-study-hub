import { extractPublishedDate, parseNumericValues, todayInShanghai, topicEvidenceMatch } from './http.js';
import { queryTopic } from './query.js';

const NUMERIC = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?`;
const PRICE_RE = new RegExp(`(${NUMERIC})\\s*(元\\s*\\/\\s*克|美元\\s*\\/\\s*盎司|人民币\\s*\\/\\s*克|元\\/千克|美元\\/桶|元\\/吨)`, 'gi');
const METRIC_RE = /收盘价|开盘价|最新价|中间价|买入价|卖出价|回购价|回收价|销售价|零售价|参考价|最低价|最高价|报价|收盘|盘中价|现货价|最低|最高|低点|高点/g;
const MARKET_RE = /上海黄金交易所|上海期货交易所|上海期货|伦敦现货市场|伦敦金|纽约商品交易所|COMEX|现货市场|现货黄金|黄金期货|水贝|金店|银行|上海金|国际金价/gi;
const PRODUCT_RE = /Au99\.99|Au\(T\+D\)|Au99|现货黄金|黄金期货|上海金|伦敦金|国际黄金|金价|黄金|黄金饰品|金条/gi;
const COMPETING_PRODUCT_RE = /白银|现货白银|银价|铂金|现货铂金|钯金|现货钯金|铜价|铝价|原油|布伦特|WTI/i;
const NEARBY_PRODUCT_RE = /Au99\.99|Au\(T\+D\)|Au99|现货白银|白银|现货铂金|铂金|现货钯金|钯金|现货黄金|黄金期货|黄金饰品|上海金|伦敦金|国际黄金|金条|金价|黄金|银价|铜价|铝价|原油|布伦特|WTI/gi;

export function resolveNumericDateRange(input, question, dateFrom, dateTo) {
  const implicitToday = /今日|今天|\btoday\b/i.test(String(question || ''))
    && (input.date_constraint_source === 'derived' || (!input.date_from && !input.date_to));
  if (implicitToday && (!dateFrom && !dateTo || dateFrom === dateTo)) {
    return { range: {}, policy: 'implicit_today_allow_recent_trading_day' };
  }
  return { range: { dateFrom, dateTo }, policy: input.date_constraint_source === 'derived' ? 'derived_date_range' : 'explicit_date_range' };
}

function marketGroup(item) {
  if (item.market === '原文未注明市场/机构') return null;
  const product = /黄金|金价|Au99|伦敦金/i.test(item.product || '') ? '黄金' : (item.product || '未注明品种');
  return `${item.market.replace(/\s+/g, '')}|${product.replace(/\s+/g, '')}`;
}

export function finalizeQuoteValues(findings, { now = new Date() } = {}) {
  const today = todayInShanghai(now);
  const latest = new Map();
  for (const item of findings) {
    const group = marketGroup(item);
    if (!group || !item.quoteDate) continue;
    if (!latest.has(group) || item.quoteDate > latest.get(group)) latest.set(group, item.quoteDate);
  }
  const deduped = new Map();
  for (const item of findings) {
    const group = marketGroup(item);
    const latestDate = group ? latest.get(group) : null;
    const weekendPageDate = item.dateBasis === 'page_date' && [0, 6].includes(new Date(`${item.quoteDate}T00:00:00Z`).getUTCDay());
    item.timing = !item.quoteDate ? '报价日期未注明'
      : /低点|高点|最低|最高/.test(item.metric) && item.quoteDate < today ? '历史行情'
        : !group ? (/低点|高点|最低|最高/.test(item.metric) ? '历史行情' : '页面标注日期')
          : weekendPageDate ? '页面标注日期（非交易日）'
            : item.quoteDate === latestDate ? (item.quoteDate < today ? '最近交易日' : '当日报价') : '历史行情';
    const key = `${item.url}|${item.raw}|${item.quoteDate}|${item.metric}`;
    const previous = deduped.get(key);
    if (!previous || (previous.market === '原文未注明市场/机构' && item.market !== '原文未注明市场/机构')) deduped.set(key, item);
  }
  return [...deduped.values()].sort((a, b) => {
    const rank = item => item.timing === '历史行情' ? 1 : 0;
    return rank(a) - rank(b) || (b.quoteDate || '').localeCompare(a.quoteDate || '')
      || Number(b.sourceKind === 'primary') - Number(a.sourceKind === 'primary');
  }).slice(0, 8);
}

export function isDirectNumericRequest(question) {
  const text = String(question || '');
  if (!/多少|几何|价格|报价|价值|行情|金价|铟价|汇率|股价|指数|收盘|几点|多少钱|价$|\b(?:price|quote|rate|value|how much|what is)\b/i.test(text)) return false;
  return !parseNumericValues(text.replace(/(?:19|20)\d{2}(?:[-年/.]\d{1,2}(?:[-月/.]\d{1,2})?日?)?/g, ' '))
    .some(number => !/^\d{1,2}\s*月$/.test(number.raw));
}

function nearestBefore(text, regex, max = 160) {
  return [...text.slice(Math.max(0, text.length - max)).matchAll(regex)].at(-1)?.[0] || null;
}

function quoteDateBefore(text, fallbackYear, referenceDate) {
  const dates = [...text.matchAll(/(20\d{2})[-年/.](\d{1,2})[-月/.](\d{1,2})日?|(\d{1,2})月(\d{1,2})日?/g)]
    .filter((match, index) => {
      const tail = text.slice(match.index + match[0].length);
      return index === 0 || !/(?:低点|高点|最低|最高)[^。；]{0,20}$/.test(tail) || !/\d/.test(tail);
    });
  const match = dates.at(-1);
  if (!match) return null;
  if (match[1]) return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  if (!fallbackYear) return null;
  const month = match[4].padStart(2, '0');
  const day = match[5].padStart(2, '0');
  let year = Number(fallbackYear);
  const candidate = `${year}-${month}-${day}`;
  const reference = String(referenceDate || '').slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(reference)
    && Date.parse(`${candidate}T00:00:00Z`) - Date.parse(`${reference}T00:00:00Z`) > 7 * 86400000) year--;
  return `${year}-${month}-${day}`;
}

export function extractQuoteValues(doc, question, { now = new Date(), dateFrom, dateTo } = {}) {
  const today = todayInShanghai(now);
  const out = [];
  for (const window of doc.windows || []) {
    if (!['paragraph', 'table_row', 'pdf_line'].includes(window.kind) || !topicEvidenceMatch(window.text, question)) continue;
    for (const match of window.text.matchAll(PRICE_RE)) {
      const value = parseNumericValues(match[0])[0];
      if (!value || value.value <= 0) continue;
      const sentenceStart = Math.max(window.text.lastIndexOf('。', match.index - 1), window.text.lastIndexOf('；', match.index - 1), window.text.lastIndexOf('\n', match.index - 1)) + 1;
      const sentence = window.text.slice(sentenceStart, match.index);
      if (!topicEvidenceMatch(sentence, question)) continue;
      const before = sentence;
      const clauseStart = Math.max(...[...before.matchAll(/[，,；;、：:]/g)].map(item => item.index + 1), before.length - 40);
      const nearestProduct = [...before.slice(clauseStart).matchAll(NEARBY_PRODUCT_RE)].at(-1)?.[0];
      if (/黄金|金价|金条|Au99|伦敦金/i.test(question) && COMPETING_PRODUCT_RE.test(nearestProduct || '')) continue;
      if (/(?:上涨|下跌|增加|减少|波动|涨|跌)[^。；]{0,12}$/.test(before) || /[+＋]\s*$/.test(before)
        || /(?:预计|预测|预估|测算|有望|或将|可能|目标价)[^。；]{0,20}$/.test(before)) continue;
      const previousStart = Math.max(window.text.lastIndexOf('。', sentenceStart - 2), window.text.lastIndexOf('；', sentenceStart - 2)) + 1;
      const previous = window.text.slice(previousStart, sentenceStart);
      const dateContext = /(?:交易日期|报价日期|日期)[：:\s]*(?:20\d{2}[-年/.]\d{1,2}[-月/.]\d{1,2}日?|\d{1,2}月\d{1,2}日?)[。；]?$/.test(previous) ? previous + sentence : sentence;
      const year = doc.date?.match(/^(20\d{2})/)?.[1] || today.slice(0, 4);
      const quoteDate = quoteDateBefore(dateContext, year, doc.date || today);
      const sameDay = !quoteDate && /今日|今天|本交易日|当日[^。；]{0,20}$/.test(before) ? doc.date : null;
      const actualDate = quoteDate || sameDay;
      if (!actualDate) continue;
      if ((dateFrom && actualDate && actualDate < dateFrom) || (dateTo && actualDate && actualDate > dateTo)) continue;
      const daysOld = actualDate ? (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${actualDate}T00:00:00Z`)) / 86400000 : null;
      if (!dateFrom && !dateTo && daysOld !== null && (daysOld < 0 || daysOld > 10)) continue;
      const after = window.text.slice(match.index + match[0].length, match.index + match[0].length + 120);
      const time = nearestBefore(before, /(?:时间|数据(?:时间)?|更新于|截至|截止)[：:\s]*(\d{1,2}[:：]\d{2}(?::\d{2})?)/g, 80)?.match(/\d{1,2}[:：]\d{2}(?::\d{2})?/)?.[0]?.replace('：', ':')
        || after.match(/(?:数据|时间)[：:\s]*(\d{1,2}[:：]\d{2}(?::\d{2})?)/)?.[1]?.replace('：', ':') || null;
      const market = nearestBefore(before, MARKET_RE, 220) || nearestBefore(previous, MARKET_RE, 220);
      const sentenceEnd = window.text.indexOf('。', match.index);
      const quoteText = sentenceEnd >= 0 ? window.text.slice(sentenceStart, sentenceEnd) : window.text.slice(sentenceStart, sentenceStart + 420);
      const valueOffset = quoteText.indexOf(match[1]);
      const quoteStart = quoteText.length > 420 ? Math.max(0, valueOffset - 140) : 0;
      const excerpt = quoteText.slice(quoteStart, quoteStart + 420);
      out.push({
        raw: match[0].replace(/\s+/g, ''), value: value.value, unit: value.unit.replace(/\s+/g, ''),
        metric: nearestBefore(before, METRIC_RE, 100) || '报价（原文未细分口径）',
        market: market || '原文未注明市场/机构',
        product: nearestBefore(before, PRODUCT_RE, 100) || queryTopic(question) || '原文字段未注明品种',
        quoteDate: actualDate, dateBasis: quoteDate ? 'explicit' : 'page_date', time, publishedDate: doc.date || extractPublishedDate(doc.publishedDate),
        timing: '待判定',
        quote: excerpt.replace(/\s+/g, ' ').trim(), title: doc.title, url: doc.finalUrl,
        locator: window.locator, issuer: doc.issuer || null, sourceKind: doc.sourceKind || 'unknown',
      });
    }
  }
  return finalizeQuoteValues(out, { now });
}

export function directNumericConclusion(findings, question) {
  if (!findings.length) return null;
  const primary = findings.some(item => item.sourceKind === 'primary');
  const parts = findings.slice(0, 4).map(item => `${item.raw}（${item.product}，${item.market}，${item.metric}，${item.timing}${item.quoteDate ? ` ${item.quoteDate}` : ''}）`);
  return `${primary ? '已从原始来源核实' : '已读取二手来源报道的报价（尚未取得一手来源确认）'}：${parts.join('；')}。未指定市场时，以上仅代表本次读到的口径；报价日期${findings.some(item => item.quoteDate) ? '与网页发布日期分别列示' : '未注明'}，原文摘录和来源见数值卡。`;
}
