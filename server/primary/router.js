import { normText, tokenize } from './util.js';
import { queryTopic } from '../../functions/shared/query.js';
import { isDirectNumericRequest } from '../../functions/shared/numeric.js';
import { hostnameMatchesDomain, namedOfficialPublishers, officialPublisherForUrl, officialQuerySubject } from '../../functions/shared/http.js';

const PATTERNS = {
  paper: /论文|paper|arxiv|doi|预印本|期刊|学报|实验结果|bleu|accuracy|f1|perplexity|消融|ablation|baseline|对照方法|数据集|benchmark|transformer|attention is all|引用|撤稿|retract/i,
  statistics: /统计|gdp|cpi|ppi|人口|失业|增长率|增速|万亿|亿元|万吨|千瓦时|统计公报|统计年鉴|原表|数据表|初步核算|普查|占比|同比|环比|percent| inflation|就业人数/i,
  regulation: /法规|条例|办法|规定|法律|条款|第[一二三四五六七八九十百\d]+条|政策|通知|公告|文件号|国发|令|修订|施行|regulation|statute|act of|compliance/i,
  news: /说过|声称|宣称|宣布|表示|指出|报道|新闻|发布会|采访|实录|声明|quote|said|claimed|announced|辟谣|谣言|真的吗|是否属实/i,
  tech: /文档|api|源码|源代码|函数|配置|报错|版本|发布记录|release|changelog|rfc|标准|规范|github|readthedocs|参数|接口|sdk|库|框架/i,
};

const AGENCY_HINTS = [
  { re: /统计局|gdp|cpi|统计公报|统计年鉴|国民经济|人口|普查/i, sites: ['stats.gov.cn'], name: '国家统计局' },
  { re: /央行|人民银行|货币政策|贷款市场报价利率|lpr|社会融资/i, sites: ['pbc.gov.cn'], name: '中国人民银行' },
  { re: /海关|进出口|关税/i, sites: ['customs.gov.cn'], name: '海关总署' },
  { re: /财政部|财政收支|国债/i, sites: ['mof.gov.cn'], name: '财政部' },
  { re: /工信部|工业|信息化|软件业务收入/i, sites: ['miit.gov.cn'], name: '工业和信息化部' },
  { re: /教育部|高校|毕业生/i, sites: ['moe.gov.cn'], name: '教育部' },
  { re: /卫健委|卫生|医疗|疫情/i, sites: ['nhc.gov.cn'], name: '国家卫生健康委' },
  { re: /bls|labor statistics|美国劳工|非农|就业报告/i, sites: ['bls.gov'], name: 'U.S. Bureau of Labor Statistics' },
  { re: /census|美国人口/i, sites: ['census.gov'], name: 'U.S. Census Bureau' },
  { re: /bea|美国经济分析/i, sites: ['bea.gov'], name: 'U.S. Bureau of Economic Analysis' },
  { re: /美联储|federal reserve|fed\b/i, sites: ['federalreserve.gov'], name: 'Federal Reserve' },
];

// PubMed 免费通道触发词：生物医学 / 临床 / 药物类问题自动召回 PubMed 文献
const PUBMED_RE = /pubmed|生物医学|临床|药物|药理|疗效|随机对照|队列研究|病例|荟萃分析|meta分析|系统评价|疫苗|流行病|诊断|治疗方案|不良反应|安慰剂|患病率|发病率|clinical|trial|drug|therapy|vaccine|cohort|patient|placebo|randomized|biomed|epidemiol/i;

// 官方技术文档权威源：命中对应技术词时优先直达官方站，过滤二手博客
const DOC_SITES = [
  { re: /\bmdn\b|javascript|typescript|\bcss\b|\bhtml\b|\bdom\b|fetch api|web api|浏览器兼容|canvas|websocket|service ?worker|indexeddb/i, sites: ['developer.mozilla.org'], name: 'MDN Web Docs' },
  { re: /python|pip\b|pandas|numpy|django|flask|asyncio|pep ?\d/i, sites: ['docs.python.org'], name: 'Python 官方文档' },
  { re: /pytorch|\btorch\b|autograd|nn\.module|tensor|深度学习框架/i, sites: ['pytorch.org', 'docs.pytorch.org'], name: 'PyTorch Docs' },
];

export function docSiteHints(question) {
  return DOC_SITES.filter(d => d.re.test(question));
}

export function detectLanguage(question, explicit) {
  if (explicit === 'zh' || explicit === 'en') return explicit;
  const cjk = (question.match(/[一-鿿]/g) || []).length;
  const latin = (question.match(/[a-zA-Z]/g) || []).length;
  return cjk >= latin * 0.3 && cjk > 0 ? 'zh' : 'en';
}

export function classify(question) {
  const scores = {};
  for (const [type, re] of Object.entries(PATTERNS)) {
    const m = question.match(new RegExp(re.source, 'gi')) || [];
    scores[type] = m.length;
  }
  const namedPublishers = namedOfficialPublishers(question);
  const strongRegulation = /法规|条例|办法|法律|政策|文件号|国发|令|修订|施行|regulation|statute|act of|compliance/i.test(question)
    || (!namedPublishers.length && /条款|规定/.test(question));
  const officialPublishers = strongRegulation ? [] : namedPublishers;
  if (officialPublishers.length) scores.tech = Math.max(scores.tech || 0, Math.max(0, ...Object.values(scores)) + 1);
  const ranked = Object.entries(scores).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]);
  const type = ranked.length ? ranked[0][0] : 'general';
  const lang = detectLanguage(question);
  const agencies = AGENCY_HINTS.filter(a => a.re.test(question));
  const bilingual = lang === 'zh' && (type === 'paper' || type === 'tech');
  return { type, lang, agencies, bilingual, scores, pubmed: PUBMED_RE.test(question), docSites: docSiteHints(question), officialPublishers, topic: queryTopic(question), directNumeric: isDirectNumericRequest(question) };
}

export function extractEnglishTerms(question) {
  const bookTitles = [...question.matchAll(/《([^》]{3,80})》/g)].map(m => m[1]).filter(s => /[A-Za-z]{3}/.test(s));
  const quoted = [...question.matchAll(/["“”‘’«]([^"“”‘’»]{3,80})["“”‘’»]/g)].map(m => m[1]);
  const ascii = question.match(/[A-Za-z][A-Za-z0-9 ._-]{2,}/g) || [];
  const terms = [...bookTitles, ...quoted, ...ascii.map(s => s.trim())].filter(s => /[A-Za-z]{3}/.test(s));
  return [...new Set(terms)].slice(0, 6);
}

const EN_TITLE_STOPWORDS = new Set(['is', 'are', 'was', 'were', 'the', 'a', 'an', 'of', 'and', 'or', 'for', 'in', 'on', 'to', 'with', 'without', 'not', 'no', 'all', 'any', 'each', 'every', 'both', 'few', 'more', 'most', 'other', 'some', 'such', 'than', 'too', 'very', 'can', 'will', 'just', 'should', 'now', 'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them', 'my', 'your', 'his', 'its', 'our', 'their']);
const EN_QUESTION_WORDS = new Set(['what', 'when', 'where', 'which', 'who', 'whom', 'whose', 'why', 'how', 'did', 'does', 'do', 'can', 'could', 'would', 'should', 'is', 'are', 'was', 'were', 'has', 'have', 'had', 'will', 'shall', 'may', 'might', 'must']);

export function extractTitleHints(question) {
  const hints = [...question.matchAll(/《([^》]{3,80})》/g)].map(m => m[1])
    .concat([...question.matchAll(/["“”]([^"“”]{6,80})["“”]/g)].map(m => m[1]));
  let run = [];
  const flush = () => {
    while (run.length && (EN_QUESTION_WORDS.has(run[0].toLowerCase()) || (!/^[A-Z]/.test(run[0]) && EN_TITLE_STOPWORDS.has(run[0].toLowerCase())))) run.shift();
    while (run.length && !/^[A-Z]/.test(run[run.length - 1]) && EN_TITLE_STOPWORDS.has(run[run.length - 1].toLowerCase())) run.pop();
    const capitalized = run.filter(w => /^[A-Z]/.test(w) && w.length >= 3).length;
    if (run.length >= 4 && capitalized >= 2) hints.push(run.join(' '));
    run = [];
  };
  const isAcronym = (w) => /^[A-Z][A-Z0-9'-]+$/.test(w) && (w.length >= 3 || /\d/.test(w));
  for (const seg of question.split(/[一-鿿《》「」『』“”"…]+/)) {
    for (const m of seg.matchAll(/[A-Za-z0-9'-]+/g)) {
      const w = m[0];
      if (isAcronym(w)) { flush(); continue; }
      if (/^[A-Z]/.test(w) || EN_TITLE_STOPWORDS.has(w.toLowerCase())) run.push(w);
      else flush();
    }
    flush();
  }
  return [...new Set(hints.map(h => h.trim()))].filter(h => /[A-Za-z]{3}/.test(h) || h.length >= 6);
}

export function extractYears(question) {
  return [...new Set((question.match(/(?:19|20)\d{2}/g) || []))];
}

const ZH_EN_EXPANSION = {
  '英德': ['english-to-german', 'en-de'], '英法': ['english-to-french', 'en-fr'],
  '德英': ['german-to-english'], '法英': ['french-to-english'],
  '准确率': ['accuracy'], '精度': ['precision'], '召回率': ['recall'], ' perplexity': ['perplexity'],
  '国内生产总值': ['gross domestic product', 'gdp'], '生产总值': ['gross domestic product', 'gdp'],
  '增长': ['growth'], '同比': ['year-on-year'], '环比': ['month-on-month', 'quarter-on-quarter'],
  '失业': ['unemployment'], '人口': ['population'], '万亿': ['trillion'],
  '百分点': ['percentage point'], '对照': ['baseline'], '消融': ['ablation'],
  '复利': ['compound interest'], '奇迹': ['wonder'], '爱因斯坦': ['einstein'],
  '公告': ['announcement'], '实录': ['transcript'], '发布会': ['press conference'],
  '采访': ['interview'], '条款': ['article'], '条例': ['regulation'],
  '文档': ['documentation'], '源码': ['source code'], '发布记录': ['release notes', 'changelog'],
};

export function expandTokens(question) {
  const out = [];
  for (const [zh, ens] of Object.entries(ZH_EN_EXPANSION)) {
    if (question.includes(zh.trim())) out.push(...ens);
  }
  return [...new Set(out)];
}

export function extractDocNumbers(question) {
  return [...new Set((question.match(/[一-鿿]{1,8}〔?\(?\d{4}〕?\)?\s*\d+\s*号/g) || []))];
}

const SUBJECT_DICT = /国内生产总值|生产总值|GDP|居民消费价格|CPI|工业生产者出厂价格|PPI|失业率|城镇调查失业|人口|出生人口|进出口|社会融资|贷款市场报价利率|LPR|粮食产量|人均可支配收入|财政收入|税收|快递业务量|软件业务收入|发电量|粗钢|水泥|汽车产销|商品房销售|社会消费品零售|固定资产投资|规模以上工业|采购经理指数|PMI|外汇储备|黄金储备|上海黄金交易所|Au99\.99|金价|黄金报价|黄金价格|人均GDP|BLEU|accuracy|perplexity|F1/i;

function compactKeywords(question, max = 6) {
  const years = extractYears(question);
  const nums = (question.match(/\d+(?:\.\d+)?\s*(?:万亿|亿元|亿|万|%|个百分点)?/g) || [])
    .filter(value => !/^(?:19|20)\d{2}$/.test(value.trim())).slice(0, 2);
  const subjects = (question.match(new RegExp(SUBJECT_DICT.source, 'gi')) || []).slice(0, 2);
  const en = extractEnglishTerms(question).slice(0, 2);
  const toks = tokenize(question).filter(t => /[一-鿿]/.test(t) && t.length >= 2 && !subjects.includes(t)).slice(0, max);
  return { years, nums, subjects, en, toks };
}

export function buildWebQueries(route, question, { round = 1, leads = [] } = {}) {
  const years = extractYears(question);
  const queries = [];
  const agencySites = route.agencies.flatMap(a => a.sites);
  const agencyName = route.agencies[0]?.name || '';
  const kw = compactKeywords(question);

  if (route.officialPublishers?.length) {
    const subject = officialQuerySubject(question, route.lang);
    if (round === 2 && leads.length) {
      for (const publisher of route.officialPublishers) queries.push(`${leads[0]} ${subject} site:${publisher.domain}`);
      for (const lead of leads.slice(1)) {
        for (const publisher of route.officialPublishers) queries.push(`${lead} ${subject} site:${publisher.domain}`);
      }
      return dedupeQueries(queries);
    }
    for (const publisher of route.officialPublishers) {
      queries.push(`${publisher.name} ${subject} site:${publisher.domain}`.replace(/\s+/g, ' ').trim());
    }
    return dedupeQueries(queries);
  }

  if (round === 2 && leads.length) {
    for (const lead of leads.slice(0, 3)) queries.push(lead);
    return dedupeQueries(queries);
  }

  const year = years[0] ? `${years[0]}年` : '';
  const subject = route.topic || kw.subjects[0] || kw.toks.slice(0, 2).join(' ');
  if (round === 1) queries.push(question.replace(/\s+/g, ' ').trim());

  switch (route.type) {
    case 'paper': {
      if (kw.en.length) queries.push(kw.en.join(' ') + ' paper');
      const zh = kw.toks.slice(0, 4).join(' ');
      if (zh) queries.push(`${zh} 论文 原文 PDF`.trim());
      break;
    }
    case 'statistics': {
      if (agencySites.length) {
        queries.push(`${year} ${subject} 初步核算 数据 ${agencyName}`.replace(/\s+/g, ' ').trim());
        queries.push(`${year} ${subject} site:${agencySites[0]}`.replace(/\s+/g, ' ').trim());
      } else {
        queries.push(`${year} ${subject} 官方 统计 数据`.replace(/\s+/g, ' ').trim());
      }
      const num = kw.nums[0] || '';
      queries.push(`${subject} ${num} ${year} 统计公报`.replace(/\s+/g, ' ').trim());
      break;
    }
    case 'regulation': {
      const docNums = extractDocNumbers(question);
      if (docNums.length) queries.push(`${docNums[0]} 全文`);
      const core = kw.toks.slice(0, 4).join(' ');
      queries.push(`${core} 条例 办法 全文 site:gov.cn`.replace(/\s+/g, ' ').trim());
      queries.push(`${core} ${agencyName} 通知 发布`.replace(/\s+/g, ' ').trim());
      break;
    }
    case 'news': {
      const said = question.match(/["“”‘’「]([^"“”‘’」]{4,80})["“”‘’」]/);
      const who = question.match(/([一-鿿]{2,6}?)(?:是否|曾经|曾)?(?:说过|声称|宣称|宣布|表示|指出)/);
      const whoName = who ? who[1] : '';
      const core = kw.toks.filter(t => !whoName.includes(t)).slice(0, 4).join(' ');
      if (said) {
        queries.push(`"${said[1]}" 出处 原文`);
        queries.push(`${whoName} ${core} 名言 考证 辟谣`.replace(/\s+/g, ' ').trim());
        const en = [...new Set([...kw.en, ...expandTokens(question)])].filter(t => /^[a-z]/i.test(t));
        if (en.length >= 2) {
          queries.push(`${en.slice(0, 5).join(' ')} quote origin verification`);
          route.bilingual = true;
        }
      } else {
        queries.push(`${whoName} ${core} 发布会 实录 全文`.replace(/\s+/g, ' ').trim());
        queries.push(`${core} 公告 原文`.replace(/\s+/g, ' ').trim());
      }
      break;
    }
    case 'tech': {
      if (route.docSites?.length) {
        const core = kw.en.join(' ') || kw.toks.slice(0, 2).join(' ');
        for (const d of route.docSites.slice(0, 2)) {
          queries.push(`${core} site:${d.sites[0]}`.replace(/\s+/g, ' ').trim());
        }
      }
      if (kw.en.length) queries.push(`${kw.en.join(' ')} official documentation`);
      const zh = kw.toks.slice(0, 3).join(' ');
      if (zh && !route.docSites?.length) queries.push(`${zh} 官方文档 版本`.trim());
      break;
    }
    default: {
      const core = [...kw.subjects, ...kw.toks.slice(0, 4), ...kw.en.slice(0, 2)].join(' ');
      queries.push(`${year} ${core}`.replace(/\s+/g, ' ').trim());
      queries.push(`${core} 官方 来源 原文`.replace(/\s+/g, ' ').trim());
      if (kw.nums.length) queries.push(`${kw.subjects[0] || core} ${kw.nums[0]} 原始 报价`.replace(/\s+/g, ' ').trim());
    }
  }
  return dedupeQueries(queries);
}

function dedupeQueries(queries) {
  const seen = new Set();
  return queries.filter(x => {
    const k = x.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 3);
}

const PRIMARY_DOMAINS = /(?:^|\.)(?:gov\.cn|gov|stats\.gov\.cn|sge\.com\.cn|nvidia\.com|arxiv\.org|doi\.org|nature\.com|science\.org|acm\.org|ieee\.org|springer\.com|wiley\.com|elsevier\.com|sciencedirect\.com|openalex\.org|crossref\.org|nih\.gov|ncbi\.nlm\.nih\.gov|who\.int|un\.org|worldbank\.org|imf\.org|oecd\.org|europa\.eu|whitehouse\.gov|bls\.gov|census\.gov|bea\.gov|federalreserve\.gov|pbc\.gov\.cn|customs\.gov\.cn|mof\.gov\.cn|miit\.gov\.cn|moe\.gov\.cn|nhc\.gov\.cn|gov\.uk|admin\.ch|bund\.de)$/i;
const SECONDARY_HINTS = /baike\.|wikipedia\.|zhihu\.|csdn\.|jianshu\.|sohu\.|163\.com|sina\.|qq\.com|ifeng\.|thepaper\.|chinanews|people\.com\.cn|xinhuanet|huanqiu|guancha|toutiao|baijiahao|medium\.com|reddit\.|quora\.|stackexchange|stackoverflow/i;
const TECH_OFFICIAL = /github\.com|readthedocs\.io|docs\.|developer\.|mozilla\.org|python\.org|pytorch\.org|nodejs\.org|typescriptlang\.org|rust-lang\.org|kernel\.org|rfc-editor\.org|w3\.org|ietf\.org|iso\.org/i;

export function scoreCandidate(cand, route) {
  const host = (() => { try { return new URL(cand.url).hostname; } catch { return ''; } })();
  let score = cand.relevance || 0;
  const isPrimaryDomain = PRIMARY_DOMAINS.test(host);
  const isSecondary = SECONDARY_HINTS.test(host);
  const isTechOfficial = TECH_OFFICIAL.test(host);
  const officialPublisher = officialPublisherForUrl(cand.url, route.officialPublishers);
  if (officialPublisher) {
    score += 12;
    cand.officialPublisher = officialPublisher.key;
    if (cand.dateStatus === 'in_range') score += 4;
    else if (cand.dateStatus === 'outside_range') score -= 3;
  }
  if (route.type === 'tech') {
    if (isTechOfficial) score += 4;
    if (isSecondary) score -= 2;
    // 命中官方文档通道时权威源直达优先，二手博客进一步降权
    if (route.docSites?.some(d => d.sites.some(s => host === s || host.endsWith('.' + s)))) score += 6;
    else if (route.docSites?.length && isSecondary) score -= 2;
  } else {
    if (isPrimaryDomain) score += 5;
    if (isSecondary) score -= 3;
  }
  if (route.agencies.some(a => a.sites.some(s => hostnameMatchesDomain(cand.url, s)))) score += 6;
  if (/\.pdf($|\?)/i.test(cand.url)) score += 1;
  if (cand.doi) score += 3;
  if (cand.oaUrl) score += 2;
  cand.primaryHint = isPrimaryDomain || isTechOfficial || !!cand.doi || !!officialPublisher;
  cand.score = score;
  return cand;
}

export function extractLeads(docs, route, question) {
  const leads = [];
  const qTokens = tokenize(question).filter(t => t.length >= 2);
  const relevant = s => qTokens.some(t => s.includes(t));
  const text = docs.map(d => d.text || '').join('\n').slice(0, 60000);
  const docNums = text.match(/[一-鿿]{1,8}〔\d{4}〕\s*\d+\s*号/g) || [];
  for (const n of [...new Set(docNums)].slice(0, 2)) leads.push(`${n} 全文`);
  const tableTitles = text.match(/表\s*\d+[：:·\s][^\n。；]{4,40}/g) || [];
  for (const t of [...new Set(tableTitles)].filter(relevant).slice(0, 2)) leads.push(`${normText(t)} 统计局`);
  const reportNames = text.match(/《[^》]{6,50}》/g) || [];
  for (const r of [...new Set(reportNames)].filter(relevant).slice(0, 3)) {
    const name = r.slice(1, -1);
    if (!question.includes(name)) leads.push(`${name} 原文 发布机构`);
  }
  if (route.type === 'paper') {
    for (const d of docs) {
      if (d.title && d.authors?.length) leads.push(`${d.title} ${d.authors[0]}`);
    }
  }
  const years = extractYears(text);
  const agency = route.agencies[0];
  if (agency && years.length) leads.push(`${agency.name} ${years[0]} 公报 数据表`);
  return [...new Set(leads)].slice(0, 4);
}