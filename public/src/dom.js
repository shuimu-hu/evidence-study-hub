// 安全 DOM 构建：外部文本一律 textContent；外链仅允许 http(s)
export function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function safeLink(url, text, className) {
  if (!/^https?:\/\//i.test(String(url || ''))) return null;
  const a = el('a', text ?? url, className);
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

export const byId = (id) => document.getElementById(id);