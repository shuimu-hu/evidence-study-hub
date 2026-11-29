// 同源相对路径 API 封装：普通 JSON 请求 + SSE 流式请求
let apiBasePromise = null;
export async function apiPath(path) {
  if (typeof window !== 'undefined' && typeof window.__EVIDENCE_API_BASE__ === 'string') return window.__EVIDENCE_API_BASE__ + path;
  const local = ['127.0.0.1', 'localhost', '::1'].includes(location.hostname) || location.protocol === 'file:';
  if (local) return path;
  if (!apiBasePromise) {
    apiBasePromise = (async () => {
      try {
        const res = await fetch('/api/health', { signal: AbortSignal.timeout(2500), cache: 'no-store' });
        const data = await res.json();
        return res.ok && data?.service === 'evidence-study-hub' ? '' : '/functions/v1/app';
      } catch { return '/functions/v1/app'; }
    })();
  }
  return apiBasePromise.then(base => base + path);
}

function httpErrorMessage(status) {
  if (status === 504) return '请求超时（HTTP 504）：网关未及时返回结果，请稍后重试。';
  if (status === 502) return '网关错误（HTTP 502）：服务暂时不可用，请稍后重试。';
  if (status === 503) return '服务暂不可用（HTTP 503），请稍后重试。';
  return `请求失败（HTTP ${status}），请重试。`;
}

function requestError(message, data, status) {
  return Object.assign(new Error(message), { code: data?.code, status });
}

export function responseError(response, data, fallback = '请求失败。') {
  const detail = typeof data?.error === 'string' && data.error.trim()
    ? data.error.trim()
    : typeof data?.message === 'string' && data.message.trim() ? data.message.trim() : '';
  return requestError(detail || (response.ok ? fallback : httpErrorMessage(response.status)), data, response.status);
}

export async function readResponseJson(response, fallback = '服务未返回有效数据。') {
  try {
    return await response.json();
  } catch {
    throw requestError(response.ok ? fallback : httpErrorMessage(response.status), { code: 'invalid_json_response' }, response.status);
  }
}

export async function postJson(url, body, { signal } = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const data = await readResponseJson(res, '服务未返回有效 JSON 数据。');
  if (!res.ok || data?.error) throw responseError(res, data, '请求失败。');
  return data;
}

export async function getJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

export async function streamPost(url, body, onEvent, { signal } = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const e = await readResponseJson(res, '服务未返回有效的错误信息。');
    throw responseError(res, e, '请求失败。');
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let ev = 'message', data = '';
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (data) onEvent(ev, JSON.parse(data));
    }
  }
}