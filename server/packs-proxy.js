// 资源包只读代理：GET /api/packs/proxy?url=...（仅 GET JSON，解决用户自有服务器未配 CORS 的场景）
// 安全红线复用 net-guard：SSRF 拦截（内网 / 回环 / 元数据）、仅 http(s)、生产拒绝私有 IP、
// 响应体 ≤ 15MB、超时 12s、重定向逐跳复检、严格 JSON 解析校验。
import { assertSafeExternalUrl, checkSameOrigin, guardError, isLoopbackDeployment } from './net-guard.js';

const MAX_BYTES = 15 * 1024 * 1024;
const TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 3;

async function readBodyLimited(upstream) {
  const reader = upstream.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw guardError('资源包响应超过 15MB 上限。', 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function mountPacksProxy(app) {
  app.get('/api/packs/proxy', async (req, res) => {
    try {
      if (!checkSameOrigin(req)) throw guardError('跨站请求已被拒绝。', 403);
      const allowLoopback = isLoopbackDeployment(process.env);
      let url = await assertSafeExternalUrl(req.query.url, { allowLoopback, label: '资源包地址' });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        let upstream = null;
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
          upstream = await fetch(url, {
            signal: controller.signal,
            redirect: 'manual',
            headers: { Accept: 'application/json' },
          });
          if ([301, 302, 303, 307, 308].includes(upstream.status)) {
            const loc = upstream.headers.get('location');
            if (!loc) throw guardError('上游重定向缺少目标地址。', 502);
            url = await assertSafeExternalUrl(new URL(loc, url).href, { allowLoopback, label: '重定向地址' });
            continue;
          }
          break;
        }
        if (!upstream.ok) throw guardError(`上游返回 HTTP ${upstream.status}。`, 502);
        const declared = Number(upstream.headers.get('content-length') || 0);
        if (declared > MAX_BYTES) throw guardError('资源包响应超过 15MB 上限。', 413);
        const text = (await readBodyLimited(upstream)).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { throw guardError('上游响应不是合法 JSON。', 502); }
        res.json(json);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      const status = err.name === 'AbortError' ? 504 : (err.status || 502);
      const message = err.name === 'AbortError' ? '资源包获取超时（12 秒）。' : (err.message || '代理请求失败。');
      if (!res.headersSent) res.status(status).json({ error: message });
    }
  });
}