// WebDAV 云同步代理：仅转发到用户自填的 http(s) 地址，带 SSRF 防护与密钥剔除。
// 绝不把 password / Authorization 头写入日志或错误响应。
import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_SYNC_BYTES = 2 * 1024 * 1024;
const SENSITIVE_KEYS = new Set(['llmProfiles', 'apiKey', 'tavilyKey', 'webdavPassword', 'llmRouting', 'webdavConnection']);

function httpError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

// 地址分类：loopback（回环）/ blocked（内网、链路本地、元数据等）/ public
function classifyAddress(host) {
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
    if (a === 10 || a === 169 && b === 254) return 'blocked';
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

async function assertSafeUrl(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl || '')); } catch { throw httpError('WebDAV 地址不是有效的 URL。'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw httpError('WebDAV 地址仅支持 http:// 或 https://。');
  if (url.username || url.password) throw httpError('请不要把账号密码嵌入地址，改用用户名与应用密码输入框。');
  const allowLocal = process.env.ALLOW_LOCAL_WEBDAV === '1';
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const check = (addr) => {
    const kind = classifyAddress(addr);
    if (kind === 'blocked' || (kind === 'loopback' && !allowLocal)) {
      throw httpError('出于安全考虑，禁止访问内网 / 回环 / 元数据地址。');
    }
  };
  check(host);
  if (!net.isIP(host)) {
    let records;
    try { records = await dns.lookup(host, { all: true }); } catch { throw httpError('无法解析 WebDAV 服务器域名，请检查地址。'); }
    for (const r of records) check(r.address);
  }
  return url;
}

// 防御性剔除任何敏感字段（递归），确保同步包不含密钥
function sanitize(value) {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k)) continue;
      out[k] = sanitize(v);
    }
    return out;
  }
  return value;
}

function validBackupShape(payload) {
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    && payload.app === 'evidence-study-hub' && payload.kind === 'full-backup'
    && payload.data && typeof payload.data === 'object';
}

function davFetch(url, { method, auth, headers = {}, body }) {
  return fetch(url, {
    method,
    headers: { Authorization: auth, ...headers },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
}

const AUTH_FAIL = { ok: false, error: '鉴权失败：请检查 WebDAV 用户名与应用密码。' };
const UNREACHABLE = { ok: false, error: '无法连接 WebDAV 服务器：请检查地址是否正确、网络是否可达。' };

async function probeConnection(url, auth) {
  let sawResponse = false;
  for (const attempt of [
    { method: 'OPTIONS' },
    { method: 'PROPFIND', headers: { Depth: '0' } },
    { method: 'HEAD' },
  ]) {
    let res;
    try { res = await davFetch(url, { method: attempt.method, auth, headers: attempt.headers }); } catch { continue; }
    sawResponse = true;
    if (res.status === 401 || res.status === 403) return AUTH_FAIL;
    // 404 = 已连通且鉴权通过，只是远端文件尚未创建
    if (res.ok || res.status === 207 || res.status === 404) return { ok: true, status: res.status };
    if (res.status !== 405 && res.status !== 501) return { ok: false, error: `WebDAV 服务器返回 HTTP ${res.status}，请确认地址指向 WebDAV 文件路径。` };
  }
  return sawResponse ? { ok: false, error: 'WebDAV 服务器不支持 OPTIONS / PROPFIND / HEAD 探测，请确认地址。' } : UNREACHABLE;
}

export function mountWebdavRoutes(app) {
  app.post('/api/webdav/sync', async (req, res) => {
    try {
      const origin = req.headers.origin;
      if (origin) {
        let originHost = '';
        try { originHost = new URL(origin).host; } catch { /* malformed or "null" origin */ }
        if (originHost !== req.headers.host) {
          return res.status(403).json({ error: '请从本工作台发起云同步。' });
        }
      }
      const { action, url: rawUrl, username, password, payload } = req.body || {};
      if (!['test', 'push', 'pull'].includes(action)) throw httpError('action 必须是 test / push / pull。');
      if (typeof username !== 'string' || !username.trim()) throw httpError('请填写 WebDAV 用户名。');
      if (typeof password !== 'string' || !password) throw httpError('请填写 WebDAV 应用密码。');
      const url = await assertSafeUrl(rawUrl);
      const auth = 'Basic ' + Buffer.from(`${username.trim()}:${password}`).toString('base64');

      if (action === 'test') {
        return res.json(await probeConnection(url, auth));
      }

      if (action === 'push') {
        if (!validBackupShape(payload)) throw httpError('同步内容不是本工作台的学习档案备份结构。');
        const clean = sanitize(payload);
        const text = JSON.stringify(clean);
        if (Buffer.byteLength(text, 'utf8') > MAX_SYNC_BYTES) throw httpError('同步数据超过 2MB 上限，请精简学习数据后重试。', 413);
        let result;
        try {
          const r = await davFetch(url, { method: 'PUT', auth, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: text });
          if (r.status === 401 || r.status === 403) result = AUTH_FAIL;
          else if (r.status === 404 || r.status === 409) result = { ok: false, error: '远端目录不存在：请先在网盘中创建对应文件夹（如 evidence-study-hub）后重试。' };
          else if (!r.ok) result = { ok: false, error: `上传失败：WebDAV 服务器返回 HTTP ${r.status}。` };
          else result = { ok: true, bytes: Buffer.byteLength(text, 'utf8') };
        } catch { result = UNREACHABLE; }
        return res.json(result);
      }

      // pull
      let r;
      try { r = await davFetch(url, { method: 'GET', auth }); } catch { return res.json(UNREACHABLE); }
      if (r.status === 404) return res.json({ ok: false, error: '远端尚未上传备份文件：请先在有学习数据的设备上点击「上传到云端」。' });
      if (r.status === 401 || r.status === 403) return res.json(AUTH_FAIL);
      if (!r.ok) return res.json({ ok: false, error: `拉取失败：WebDAV 服务器返回 HTTP ${r.status}。` });
      const text = await r.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_SYNC_BYTES) throw httpError('远端备份超过 2MB 上限，已拒绝拉取。', 413);
      let backup;
      try { backup = JSON.parse(text); } catch { return res.json({ ok: false, error: '远端文件不是有效 JSON，可能不是本工作台的备份。' }); }
      if (!validBackupShape(backup)) return res.json({ ok: false, error: '远端文件不是本工作台导出的学习档案（app / kind / data 不匹配）。' });
      return res.json({ ok: true, backup: sanitize(backup) });
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) process.stderr.write('[webdav] 同步代理内部错误\n');
      res.status(status).json({ error: status < 500 ? error.message : '云同步暂时无法完成，请稍后重试。' });
    }
  });
}