export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function readLimitedBuffer(response, maxBytes) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('response too large');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
  } finally {
    reader.releaseLock();
  }
}

export async function httpGet(url, { timeout = 25000, headers = {}, maxBytes = 25 * 1024 * 1024, maxRedirects = 3, validateUrl, beforeFetch } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    let target = new URL(url);
    for (let redirects = 0; redirects <= maxRedirects; redirects++) {
      if (validateUrl) target = new URL(await validateUrl(target.href));
      if (beforeFetch) await beforeFetch(target.href);
      const res = await fetch(target.href, {
        signal: ctrl.signal,
        redirect: 'manual',
        headers: {
          'User-Agent': UA,
          'Accept': 'text/html,application/xhtml+xml,application/pdf,application/json;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          ...headers,
        },
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get('location');
        await res.body?.cancel();
        if (!location || redirects === maxRedirects) throw new Error('redirect invalid or too many redirects');
        target = new URL(location, target);
        continue;
      }
      const ctype = res.headers.get('content-type') || '';
      const buf = await readLimitedBuffer(res, maxBytes);
      return { status: res.status, ctype, buf, finalUrl: target.href };
    }
    throw new Error('redirect invalid');
  } finally {
    clearTimeout(timer);
  }
}

export async function httpJson(url, opts = {}) {
  for (let attempt = 0; ; attempt++) {
    const { buf, status } = await httpGet(url, opts);
    if ((status === 429 || status === 503) && attempt < 2) {
      await sleep(2500 * (attempt + 1));
      continue;
    }
    if (status >= 400) throw new Error(`HTTP ${status} for ${url}`);
    return JSON.parse(buf.toString('utf8'));
  }
}

export function decodeHtml(buf, ctype) {
  const head = buf.subarray(0, 4096).toString('latin1');
  let charset = (ctype.match(/charset=([\w-]+)/i) || [])[1]
    || (head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1]
    || (head.match(/encoding=["']([\w-]+)/i) || [])[1];
  if (charset && /^gb2312$/i.test(charset)) charset = 'gbk';
  if (charset && !/^utf-?8$/i.test(charset)) {
    try { return new TextDecoder(charset.toLowerCase()).decode(buf); } catch { /* fall through */ }
  }
  return buf.toString('utf8');
}

export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export function normText(s) {
  return (s || '').replace(/\s+/g, ' ').trim();
}

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

export function truncate(s, n) {
  s = normText(s);
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout: ${label}`)), ms)),
  ]);
}

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await fn(items[idx], idx); }
      catch (e) { out[idx] = { __error: String(e.message || e) }; }
    }
  });
  await Promise.all(workers);
  return out;
}

const STOP_ZH = new Set(['的', '了', '是', '在', '和', '与', '及', '或', '多少', '什么', '如何', '是否', '能否', '请问', '查', '查询', '告诉', '一下', '媒体', '报道', '称', '说法', '核实', '验证', '真的', '吗', '呢', '啊', '哪些', '这个', '那个', '以及', '对于', '关于', '根据', '来源', '原始', '出处', '有', '没有', '我', '你', '他', '她', '它', '们', '这', '那', '就', '都', '也', '还', '要', '会', '能', '可以', '一个', '一些', '进行', '相关', '得到', '已经', '被', '把', '给', '为', '以', '之', '其', '中', '上', '下', '里', '个', '年', '月', '日', '号', '表', '第', '请给出', '请提供', '相比', '表现', '此前', '最好', '任务', '值']);
const STOP_EN = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'of', 'in', 'on', 'for', 'to', 'and', 'or', 'what', 'which', 'how', 'much', 'many', 'does', 'did', 'do', 'can', 'could', 'please', 'find', 'verify', 'check', 'claim', 'said', 'says', 'that', 'this', 'it', 'its', 'by', 'with', 'from', 'as', 'at', 'be', 'been', 'paper', 'study', 'result', 'results', 'according', 'report', 'reported', 'news', 'true', 'really', 'source', 'original']);

let segmenter = null;
try { segmenter = new Intl.Segmenter('zh', { granularity: 'word' }); } catch { /* fallback below */ }

export function tokenize(text) {
  const out = [];
  const en = text.toLowerCase().match(/[a-z][a-z0-9._-]{1,}/g) || [];
  for (const w of en) if (!STOP_EN.has(w)) out.push(w);
  const zhRuns = text.match(/[一-鿿]{2,}/g) || [];
  for (const run of zhRuns) {
    if (segmenter) {
      for (const seg of segmenter.segment(run)) {
        if (seg.isWordLike && seg.segment.length >= 2 && !STOP_ZH.has(seg.segment)) out.push(seg.segment);
      }
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        const bg = run.slice(i, i + 2);
        if (!STOP_ZH.has(bg)) out.push(bg);
      }
    }
  }
  return [...new Set(out)];
}