const INTENT_ZH = /今日|今天|现在|目前|最新|请问|请帮我|帮我|查询|查一下|查|告诉我|多少|多少钱|价值|行情|等于|？|\?|的|了/g;
const INTENT_EN = /\b(?:what|what's|how much|current|latest|today|now|please|tell me|show me|find|check|is|are|does|equal|price|quote)\b/gi;

export function queryTopic(question) {
  const text = String(question || '').trim();
  if (!text) return '';
  const latin = text.replace(INTENT_EN, ' ').replace(/["“”「」『』]/g, ' ').trim();
  if (/[A-Za-z]/.test(latin)) return latin.replace(/\s+/g, ' ').slice(0, 120);
  return text
    .replace(/[“”"「」『』《》]/g, ' ')
    .replace(INTENT_ZH, ' ')
    .replace(/(?:19|20)\d{2}(?:[-年/.]\d{1,2}(?:[-月/.]\d{1,2})?日?)?/g, ' ')
    .replace(/[0-9]+(?:\.[0-9]+)?\s*(?:%|％|万亿|亿元|元|美元|克|盎司|个百分点)?/g, ' ')
    .replace(/(?:等于|是否为|是不是|是否为|是|为|吗|么)+$/g, '')
    .replace(/^(?:关于|有关)/, '')
    .replace(/\s+/g, ' ').trim().slice(0, 120);
}

export function isShortTopicQuery(question) {
  const text = String(question || '');
  return /^[一-鿿]{2,6}$/.test(text);
}

export function queryTokens(question, segmenter) {
  const text = String(question || '');
  const out = [];
  const en = text.toLowerCase().match(/[a-z][a-z0-9._-]{1,}/g) || [];
  for (const word of en) if (!/^(?:what|how|much|current|latest|today|now|please|tell|show|find|check|is|are|does|equal|price|quote|the|a|an|of|in|on|for|to|and|or)$/.test(word)) out.push(word);
  for (const run of text.match(/[一-鿿]{2,}/g) || []) {
    if (segmenter) {
      for (const seg of segmenter.segment(run)) {
        if (seg.isWordLike && seg.segment.length >= 2 && !/^(?:今日|今天|现在|目前|最新|多少|多少钱|价格|报价|等于|请问|一下|查询|帮我|告诉我)$/.test(seg.segment)) out.push(seg.segment);
      }
    } else if (run.length <= 6) {
      for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
    }
  }
  if (out.length) return [...new Set(out)];
  const topic = queryTopic(text).replace(/\s+/g, '');
  const chinese = (text.match(/[一-鿿]/g) || []).length;
  if (chinese && chinese <= 10 && topic && topic.length >= 2 && !/^\d+$/.test(topic)) return [topic];
  return [...new Set(out.length ? out : topic.split(/\s+/).filter(word => word.length >= 2))];
}
