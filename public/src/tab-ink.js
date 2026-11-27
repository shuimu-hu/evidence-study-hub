// 页签激活指示线：切换页签时从旧位置平滑滑动到新页签下方
// createTabInk(parent, className, getActive) 返回指示器节点，并自动跟随容器尺寸变化

const INK_INSET = 10;   // 与页签左右留白（原 ::after 的 left/right: 10px）
const INK_HEIGHT = 2;

export function createTabInk(parent, className, getActive) {
  const ink = document.createElement('span');
  ink.className = className;
  ink.setAttribute('aria-hidden', 'true');
  parent.appendChild(ink);

  const sync = () => syncTabInk(ink, getActive?.());
  if (typeof ResizeObserver === 'function') new ResizeObserver(sync).observe(parent);
  sync();
  return ink;
}

export function syncTabInk(ink, activeBtn) {
  if (!ink || !activeBtn || !activeBtn.offsetWidth) return;
  const bar = ink.parentElement;
  if (!bar) return;
  const first = ink.dataset.placed !== '1';
  if (first) ink.style.transition = 'none';
  ink.style.width = `${Math.max(0, activeBtn.offsetWidth - INK_INSET * 2)}px`;
  // 贴住页签栏底部（压在分隔线上），避免被 overflow 裁切
  ink.style.transform = `translate(${activeBtn.offsetLeft + INK_INSET}px, ${bar.clientHeight - INK_HEIGHT}px)`;
  if (first) {
    ink.dataset.placed = '1';
    void ink.offsetWidth;
    ink.style.transition = '';
  }
}
