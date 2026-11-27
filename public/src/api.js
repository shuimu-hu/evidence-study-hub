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

function requestError(message, data, status) {
  return Object.assign(new Error(message), { code: data?.code, status });
}

export async function postJson(url, body, { signal } = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) throw requestError(data?.error || 'HTTP ' + res.status, data, res.status);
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
    const e = await res.json().catch(() => ({}));
    throw requestError(e.error || 'HTTP ' + res.status, e, res.status);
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