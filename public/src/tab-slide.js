// 横向页签切换动效：旧面板克隆成浮层，与新面板一起整块左右滑过
// direction: 1 = 新面板从右侧进入、旧面板向左滑出；-1 反之

const SLIDE_MS = 440;
const SLIDE_EASING = 'cubic-bezier(.22, 1, .36, 1)';
const activeSlides = new WeakMap();

export function slideTabPanels(root, fromPanel, toPanel, direction = 1) {
  if (!root || !fromPanel || !toPanel || !root.contains(toPanel)) return;
  if (typeof toPanel.animate !== 'function') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  activeSlides.get(root)?.();

  const dir = direction < 0 ? -1 : 1;
  const moving = [];

  // 旧面板克隆：绝对定位在原地，向反方向滑出
  const ghost = fromPanel.cloneNode(true);
  ghost.removeAttribute('style');
  ghost.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
  ghost.setAttribute('aria-hidden', 'true');
  Object.assign(ghost.style, {
    position: 'absolute',
    top: `${toPanel.offsetTop}px`,
    left: `${toPanel.offsetLeft}px`,
    width: `${toPanel.offsetWidth}px`,
    zIndex: '1',
    pointerEvents: 'none',
    willChange: 'transform, opacity',
  });
  root.appendChild(ghost);
  moving.push(ghost.animate(
    [
      { transform: 'translate3d(0, 0, 0)', opacity: 1 },
      { transform: `translate3d(${-dir * 100}%, 0, 0)`, opacity: 0 },
    ],
    { duration: SLIDE_MS, easing: SLIDE_EASING },
  ));

  // 滑动期间把位移限制在内容区宽度内，避免出现横向滚动条
  const prevOverflowX = root.style.overflowX;
  root.style.overflowX = 'clip';
  toPanel.style.position = 'relative';
  toPanel.style.zIndex = '2';
  moving.push(toPanel.animate(
    [
      { transform: `translate3d(${dir * 100}%, 0, 0)` },
      { transform: 'translate3d(0, 0, 0)' },
    ],
    { duration: SLIDE_MS, easing: SLIDE_EASING },
  ));

  const cleanup = () => {
    if (activeSlides.get(root) !== cleanup) return;
    activeSlides.delete(root);
    for (const anim of moving) anim.cancel();
    ghost.remove();
    toPanel.style.position = '';
    toPanel.style.zIndex = '';
    root.style.overflowX = prevOverflowX;
  };
  activeSlides.set(root, cleanup);
  Promise.all(moving.map(anim => anim.finished.catch(() => {}))).then(cleanup);
}
