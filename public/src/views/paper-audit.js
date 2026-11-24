// W6.11 · 整篇论文导入智能抽句 + 单篇论文一键自检：纯函数，零 DOM 依赖（Node 可单测）。
// 输入段落与 pdf-import / doc-import / md / txt 解析器同构：{ id, label, text }。

// ---- 章节词表 ----
const CLAIM_WORDS = [
  'abstract', '摘要', 'concluding remarks', 'conclusions', 'conclusion', '结论', '总结', '结语',
  'discussion', '讨论', '核心发现', '主要贡献',
];
const OTHER_WORDS = [
  'introduction', '引言', '绪论', 'related work', '相关工作', 'background', '背景',
  'methodology', 'methods', 'method', '方法', 'experiments', 'experiment', 'experimental', '实验',
  'results', 'result', '结果', 'evaluation', '评估', '分析', '数据', 'materials', '材料',
  'implementation', '实现', '展望', '附录', 'appendix', 'references', '参考文献',
  'acknowledgements', 'acknowledgments', '致谢',
];
const ALL_WORDS = [...CLAIM_WORDS, ...OTHER_WORDS].sort((a, b) => b.length - a.length);
const INLINE_CLAIM = /^(?:abstract|摘要|结论|总结|结语|discussion|讨论|conclusions?)\s*[:：]\s*\S/i;
const INLINE_EVIDENCE = /^(?:introduction|methods?|methodology|experiments?|results?|evaluation|引言|方法|实验|结果|分析|数据|评估)\s*[:：]\s*\S/i;
const TAIL_HEAD = /^(?:references|bibliography|acknowledg(?:e)?ments?|appendix(?:\s+[A-Z0-9][\w.-]*)?|参考文献|致谢|附录)\s*$/i;

// 去掉标题前缀：Markdown #、§、数字/中文/罗马编号、「第 X 章/节」
function stripHeadPrefix(s) {
  return String(s).trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/^§\s*/, '')
    .replace(/^第\s*[0-9一二三四五六七八九十百]+\s*[章节部分]\s*[.、．:：]?\s*/, '')
    .replace(/^[0-9]+(?:\.[0-9]+)*\s*[.、．)）]\s*/, '')
    .replace(/^[0-9]+(?:\.[0-9]+)*\s+(?=[^\d])/, '')
    .replace(/^[一二三四五六七八九十]+\s*[、.．]\s*/, '')
    .replace(/^[IVXLC]+\s*[.、．]\s*/i, '')
    .trim();
}

// 把标题正文完全切分为章节词（允许 与/和/及/、/and 连接，中文允许直接拼接如「实验结果」）
function segmentHeading(body) {
  let rest = body.toLowerCase();
  const roles = [];
  while (rest) {
    rest = rest.replace(/^(?:[\s与和及、,/&+]+|and\s+)/, '');
    if (!rest) break;
    const w = ALL_WORDS.find(word => rest.startsWith(word));
    if (!w) return null;
    roles.push(CLAIM_WORDS.includes(w) ? 'claim' : 'evidence');
    rest = rest.slice(w.length);
    if (rest && /^[a-z]/.test(rest) && /[a-z]$/.test(w)) return null;
  }
  return roles.length ? roles : null;
}

// 判定一行是否为章节标题；返回 'claim' | 'evidence' | null
function headingRole(rawLine) {
  const line = String(rawLine).trim();
  if (!line || line.length > 48) return null;
  const body = stripHeadPrefix(line).replace(/[:：]\s*$/, '');
  if (!body || body.length > 30 || /[。！？!?]/.test(body)) return null;
  const roles = segmentHeading(body);
  if (!roles) return null;
  return roles.includes('claim') ? 'claim' : 'evidence';
}

function labelHeading(label) {
  const m = /^§\s*(.+)$/.exec(String(label || ''));
  return m ? headingRole(m[1]) : null;
}

// ---- 噪点段落 ----
function isNoiseParagraph(text) {
  const s = String(text).trim();
  if (!s) return true;
  if (/^[-–—\s]*\d{1,4}[-–—\s]*$/.test(s)) return true;                       // - 3 -
  if (/^(?:page|p\.)\s*\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?$/i.test(s)) return true; // Page 4
  if (/^第\s*\d{1,4}\s*页(?:\s*[/共]\s*\d{1,4}\s*页?)?$/.test(s)) return true;   // 第 3 页
  if (/^.{0,60}[.·…]{4,}\s*\d{1,4}$/.test(s)) return true;                     // 目录点线行
  if (s.length <= 60 && /^(?:图|表|fig(?:ure)?s?\.?|table|tab\.)\s*[\d.．：:]/i.test(s) && !/[。！？]/.test(s)) return true; // 图注/表头短行
  return false;
}

// 截断 References / 参考文献 / 致谢 / 附录 之后的尾部噪点，并过滤页码 / 目录点线 / 图注短行。
export function cleanPaperParagraphs(paragraphs) {
  const out = [];
  let removedTail = 0;
  let removedNoise = 0;
  let cut = false;
  for (const p of paragraphs || []) {
    if (cut) { removedTail++; continue; }
    const text = String(p?.text || '');
    if (!text.trim()) { removedNoise++; continue; }
    const lh = String(p.label || '').match(/^§\s*(.+)$/);
    if (lh && TAIL_HEAD.test(stripHeadPrefix(lh[1]).replace(/[:：]\s*$/, ''))) {
      cut = true; removedTail++; continue;
    }
    const lines = text.split('\n');
    let tailAt = -1;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim();
      if (l && l.length <= 48 && !/[。！？]/.test(l) && TAIL_HEAD.test(stripHeadPrefix(l).replace(/[:：]\s*$/, ''))) { tailAt = i; break; }
    }
    if (tailAt >= 0) {
      const kept = lines.slice(0, tailAt).join('\n').trim();
      cut = true; removedTail++;
      if (kept && !isNoiseParagraph(kept)) out.push({ ...p, text: kept });
      continue;
    }
    if (isNoiseParagraph(text)) { removedNoise++; continue; }
    out.push(p);
  }
  return { paragraphs: out, removedTail, removedNoise };
}

// ---- 单篇自检分流：摘要/结论/讨论 → 论断来源区；方法/实验/结果等 → 正文依据区 ----
export function splitPaperForSelfAudit(paragraphs) {
  const paras = (paragraphs || []).filter(p => p && String(p.text || '').trim());
  if (paras.length < 3) {
    return { error: '文档段落过少（少于 3 段），建议改用单句精核或手动粘贴正文依据。' };
  }
  const claimParas = [];
  const evidenceParas = [];
  let state = null;
  let sawHeading = false;
  for (const p of paras) {
    const lines = String(p.text).trim().split('\n').map(l => l.trim()).filter(Boolean);
    let role = labelHeading(p.label);
    let lastHead = role;
    if (role) sawHeading = true;
    if (!role && lines.length === 1) {
      const r = headingRole(lines[0]);
      if (r) { state = r; sawHeading = true; continue; } // 独占标题行本身不作依据/论断
    }
    if (!role && INLINE_CLAIM.test(lines[0] || '')) {
      role = 'claim'; lastHead = 'claim'; sawHeading = true;
    }
    if (!role && INLINE_EVIDENCE.test(lines[0] || '')) {
      role = 'evidence'; lastHead = 'evidence'; sawHeading = true;
    }
    if (!role) {
      let firstHead = null;
      for (const l of lines) {
        const r = headingRole(l);
        if (r) { if (!firstHead) firstHead = r; lastHead = r; sawHeading = true; }
      }
      if (firstHead) role = firstHead;
    }
    if (!role) role = state || 'evidence';
    if (lastHead) state = lastHead;
    (role === 'claim' ? claimParas : evidenceParas).push(p);
  }
  if (!sawHeading || !claimParas.length || !evidenceParas.length) {
    const n = paras.length;
    const tail = n >= 4 ? 2 : 1;
    const claimIdx = new Set([0, n - tail, n - 1]);
    const fbClaims = paras.filter((_, i) => claimIdx.has(i));
    const fbEvidence = paras.filter((_, i) => !claimIdx.has(i));
    return {
      claimParas: fbClaims,
      evidenceParas: fbEvidence,
      fallbackUsed: true,
      note: `未识别到标准章节标题（或论断/依据一侧为空），已按「首段 + 末 ${tail} 段为论断来源区，中间 ${fbEvidence.length} 段为正文依据区」兜底分流，可手动调整。`,
    };
  }
  return {
    claimParas,
    evidenceParas,
    fallbackUsed: false,
    note: `已按章节分流：摘要/结论/讨论 ${claimParas.length} 段 → 候选断言；方法/实验/结果等正文 ${evidenceParas.length} 段 → 左栏依据。`,
  };
}

// ---- 精准拆句：中文 。！？；，英文 . ! ?，保护小数 / p<0.05 / Fig. 1 / et al. / vs. / e.g. / i.e. ----
const ABBREV = new Set([
  'al', 'vs', 'eg', 'ie', 'fig', 'figs', 'eq', 'eqs', 'ref', 'refs', 'no', 'nos', 'approx',
  'dr', 'prof', 'mr', 'ms', 'st', 'jr', 'sr', 'inc', 'ltd', 'co', 'dept', 'univ', 'vol', 'pp', 'ed', 'eds',
]);

function splitSentences(text) {
  const joined = String(text).replace(/\s*\n\s*/g, ' ').replace(/([一-鿿]) (?=[一-鿿])/g, '$1');
  const out = [];
  let buf = '';
  const flush = () => { const t = buf.trim(); if (t) out.push(t); buf = ''; };
  for (let i = 0; i < joined.length; i++) {
    const ch = joined[i];
    buf += ch;
    if ('。！？；'.includes(ch)) { flush(); continue; }
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;
    const prev = joined[i - 1] || '';
    const next = joined[i + 1] || '';
    if (ch === '.') {
      if (/\d/.test(prev) && /\d/.test(next)) continue;                 // 3.14 / 0.05
      if (prev === '.') continue;                                       // 省略号
      const word = /([A-Za-z]+)\.$/.exec(buf);
      if (word && (word[1].length === 1 || ABBREV.has(word[1].toLowerCase()))) continue; // Fig. / et al. / e.g.
      if (next && !/\s/.test(next)) continue;                           // URL / 紧连小写
      if (next && /^\s+[a-z0-9]/.test(joined.slice(i + 1))) continue;   // 缩写后小写续句
    }
    flush();
  }
  flush();
  return out;
}

// ---- 断言风险度打分 ----
const NUM_RE = /[%％]|\d\s*(?:\.\d+)?\s*倍|\bp\s*[<＜=]\s*0?\.\d|R²|r²|\bn\s*=\s*\d|\d+(?:\.\d+)?\s*(?:%|％|倍|个百分点)|(?:提升|提高|下降|降低|增加|减少|缩短|延长)(?:了|约|近)?\s*\d|\d+(?:\.\d+)?\s*(?:人|名|例|组|个样本)/;
const CAUSE_RE = /导致|引起|显著提升|证明|证实|表明|说明|cause[ds]?|prove[nds]?|demonstrate[sd]?|significantly|outperform/i;
const ABS_RE = /所有|全部|完全|总是|必然|唯一|显著优于|普遍适用|\ball\b|\balways\b|\bnever\b|\bonly\b|universally/i;
const CONC_RE = /综上所述|本文提出|实验表明|结果表明|总之|we show|our method|in conclusion|results show/i;
const CMP_RE = /高于|低于|优于|超过|相比|compared to|higher than|better than/i;

function scoreClaim(s, claimZone) {
  let score = 0;
  const hits = [];
  if (NUM_RE.test(s)) { score += 3; hits.push([3, '含数值']); }
  if (CAUSE_RE.test(s)) { score += 3; hits.push([3, '因果断言']); }
  if (ABS_RE.test(s)) { score += 2; hits.push([2, '绝对范围']); }
  if (CONC_RE.test(s)) { score += 2; hits.push([2, '结论表述']); }
  if (CMP_RE.test(s)) { score += 1; hits.push([1, '对比表述']); }
  if (claimZone) score += 2;
  const tags = hits.sort((a, b) => b[0] - a[0]).slice(0, 2).map(h => h[1]);
  return { score, tags };
}

function isClaimSentence(s) {
  if (s.length < 10) return false;
  const cjk = (s.match(/[一-鿿]/g) || []).length;
  const words = (s.match(/[A-Za-z]+/g) || []).length;
  if (cjk < 4 && words < 4) return false;
  if (headingRole(s)) return false;                                     // 纯标题
  if (/[？?]\s*$/.test(s)) return false;                                // 疑问句
  if (/https?:\/\/|doi\.org/i.test(s) && s.replace(/https?:\/\/\S+/gi, '').trim().length < 10) return false; // 纯 URL
  if (/^[\d\s+\-*/=<>≤≥±×÷^_{}()[\].,%:;|\\~!]+$/.test(s)) return false; // 纯公式
  if (/^(?:如图|见图|见表|如下所示|详见|参见|下表|上图)/.test(s) && s.length < 30) return false; // 过渡废话
  return true;
}

function paragraphInClaimZone(p) {
  if (labelHeading(p.label) === 'claim') return true;
  const first = String(p.text || '').trim().split('\n')[0] || '';
  return INLINE_CLAIM.test(first) || headingRole(first) === 'claim';
}

// 拆句 → 过滤 → 风险打分 → 去重 → 按分数降序，默认勾选 Top defaultSelect，勾选上限 maxSelect。
export function extractScoredClaims(paragraphs, { maxCandidates = 40, defaultSelect = 10, maxSelect = 15 } = {}) {
  const all = [];
  const seen = new Set();
  let sentenceCount = 0;
  for (const p of paragraphs || []) {
    const zone = p.claimZone === true || paragraphInClaimZone(p);
    for (const raw of splitSentences(String(p.text || ''))) {
      const s = raw.trim();
      if (!s) continue;
      sentenceCount++;
      if (!isClaimSentence(s)) continue;
      const key = s.toLowerCase().replace(/[\s。．.!？?；;，,、:：""''"'()[\]（）-]+/g, '');
      if (seen.has(key)) continue;
      seen.add(key);
      const { score, tags } = scoreClaim(s, zone);
      all.push({ id: `c${all.length + 1}`, text: s, score, tags, paragraphId: p.id, paragraphLabel: p.label || '', claimZone: zone });
    }
  }
  all.sort((a, b) => b.score - a.score);
  const candidates = all.slice(0, maxCandidates);
  candidates.forEach((c, i) => { c.selected = i < defaultSelect; });
  return { candidates, sentenceCount, totalCandidates: all.length, defaultSelect, maxSelect };
}