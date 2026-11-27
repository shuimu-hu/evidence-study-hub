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
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(?:p|div|article|section|li|tr|h[1-6]|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
    .slice(0, 500000);
}
