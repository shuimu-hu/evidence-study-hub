async function readLimited(response, maxBytes) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('Jina Reader 返回内容超过大小限制。');
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export function jinaReaderUrl(raw) {
  return `https://r.jina.ai/${String(raw)}`;
}

export async function fetchJinaText(raw, { enabled = false, key = '', maxBytes = 1500000, timeout = 30000 } = {}) {
  if (!enabled) throw new Error('Jina Reader 未启用。');
  let response;
  try {
    response = await fetch(jinaReaderUrl(raw), {
      headers: {
        Accept: 'text/plain',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    throw new Error(error?.name === 'TimeoutError' ? 'Jina Reader 读取超时。' : 'Jina Reader 网络连接失败。');
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) throw new Error('Jina Reader 拒绝访问，请检查密钥。');
    if (response.status === 429) throw new Error('Jina Reader 请求过于频繁或额度已用完。');
    throw new Error(`Jina Reader 暂时不可用（HTTP ${response.status}）。`);
  }
  const text = (await readLimited(response, maxBytes)).replace(/^[\s\S]*?Markdown Content:\s*/i, '').trim();
  if (!text) throw new Error('Jina Reader 未提取到正文。');
  return { text, url: String(raw), extraction: 'jina' };
}
