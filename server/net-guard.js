// 统一公网安全守卫：同源校验（兼容反向代理）+ 外部地址 SSRF 拦截。
// 云元数据（169.254.169.254 及整个链路本地段）在任何配置下都绝对拦截。
import dns from 'node:dns/promises';
import net from 'node:net';

export function guardError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

// 同源判定：Origin 缺失（非浏览器客户端）放行；Origin: null / 非法 URL 一律拒绝；
// 同时严格校验协议与 Host，不信任 x-forwarded-host 覆盖 Host。
export function checkSameOrigin(req) {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  let originUrl;
  try { originUrl = new URL(String(origin)); } catch { return false; }
  if (!originUrl.host) return false;
  const expectedHost = req.get?.('host') || req.headers?.host;
  const expectedProtocol = req.protocol ? req.protocol + ':' : (req.socket?.encrypted ? 'https:' : 'http:');
  return originUrl.protocol === expectedProtocol && originUrl.host === expectedHost;
}

// 地址分类：loopback（回环）/ blocked（内网、链路本地、元数据等）/ public
export function classifyAddress(host) {
  let h = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return 'loopback';
  const mappedDec = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mappedDec) h = mappedDec[1];
  const mappedHex = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16), lo = parseInt(mappedHex[2], 16);
    h = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  if (net.isIPv4(h)) {
    const [a, b] = h.split('.').map(Number);
    if (a === 127 || a === 0) return 'loopback';
    if (a === 10 || (a === 169 && b === 254)) return 'blocked';
    if (a === 172 && b >= 16 && b <= 31) return 'blocked';
    if (a === 192 && b === 168) return 'blocked';
    if (a === 100 && b >= 64 && b <= 127) return 'blocked';
    if (a >= 224) return 'blocked';
    return 'public';
  }
  if (net.isIPv6(h)) {
    if (h === '::1' || h === '::') return 'loopback';
    if (/^fe[89ab]/.test(h) || /^f[cd]/.test(h)) return 'blocked';
    return 'public';
  }
  return 'public';
}

// 服务是否绑定本地回环（默认 127.0.0.1）：本地部署允许回环 LLM（Ollama / 测试 Mock）
export function isLoopbackDeployment(env = process.env) {
  const host = String(env.HOST || '127.0.0.1').toLowerCase();
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
}

export function llmLoopbackAllowed(env = process.env) {
  return env.ALLOW_LOCAL_LLM === '1' || isLoopbackDeployment(env);
}

// 同步字面量校验（不做 DNS）：用于热路径兜底；返回 URL 或抛 400。
export function assertSafeUrlLiteral(rawUrl, { allowLoopback = false, label = '目标地址' } = {}) {
  let url;
  try { url = new URL(String(rawUrl || '')); } catch { throw guardError(`${label}不是有效的 URL。`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw guardError(`${label}仅支持 http:// 或 https://。`);
  if (url.username || url.password) throw guardError(`请不要把账号密码嵌入${label}。`);
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const kind = classifyAddress(host);
  if (kind === 'blocked' || (kind === 'loopback' && !allowLoopback)) {
    throw guardError(`出于安全考虑，禁止访问内网 / 回环 / 元数据地址。`);
  }
  return url;
}

// 完整校验：字面量 + DNS 解析结果全部过一遍分类，防域名指向内网。
export async function assertSafeExternalUrl(rawUrl, { allowLoopback = false, label = '目标地址', resolveDns = true } = {}) {
  const url = assertSafeUrlLiteral(rawUrl, { allowLoopback, label });
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (resolveDns && !net.isIP(host)) {
    let records;
    try { records = await dns.lookup(host, { all: true }); } catch { throw guardError(`无法解析${label}域名，请检查地址。`); }
    for (const r of records) {
      const kind = classifyAddress(r.address);
      if (kind === 'blocked' || (kind === 'loopback' && !allowLoopback)) {
        throw guardError('出于安全考虑，禁止访问内网 / 回环 / 元数据地址。');
      }
    }
  }
  return url;
}

// LLM baseUrl 专用：本地回环部署或 ALLOW_LOCAL_LLM=1 放行 Ollama / Mock；元数据永远拦截。
export async function assertSafeLlmUrl(rawUrl, env = process.env) {
  return assertSafeExternalUrl(rawUrl, { allowLoopback: llmLoopbackAllowed(env), label: '模型接口地址' });
}