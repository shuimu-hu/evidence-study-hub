/**
 * chat-rail.js — 聊天消息轮次导航点
 * 沿聊天区左缘生成一列轮次圆点：点击平滑滚动到对应提问，滚动时高亮当前轮次。
 * 一手检索与辅助学习共用。
 */
const MIN_TURNS = 2;
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function mountChatRail({
  host,
  scroller = null,
  list = null,
  itemSelector = '.msg.user',
  isVisible = () => true,
  label = '消息轮次导航',
}) {
  if (!host) return { attach() {}, refresh() {}, destroy() {} };

  const rail = document.createElement('div');
  rail.className = 'chat-rail';
  rail.setAttribute('role', 'navigation');
  rail.setAttribute('aria-label', label);

  const state = {
    scroller: null,
    list: null,
    items: [],
    active: -1,
    frame: 0,
    ro: null,
    mo: null,
    onScroll: null,
  };

  function dotLabel(node, i) {
    const body = node.querySelector('.bubble, .tutor-msg-body') || node;
    const text = (body.textContent || '').replace(/\s+/g, ' ').trim();
    const cut = text.length > 40 ? text.slice(0, 40) + '…' : text;
    return `跳到第 ${i + 1} 轮${cut ? '：' + cut : ''}`;
  }

  function jump(node) {
    const s = state.scroller;
    if (!s || !node.isConnected) return;
    const top = node.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop - 14;
    s.scrollTo({ top: Math.max(0, top), behavior: reduced() ? 'auto' : 'smooth' });
    const target = node.querySelector('.bubble, .tutor-msg-body') || node;
    target.classList.remove('chat-rail-hit');
    void target.offsetWidth;
    target.classList.add('chat-rail-hit');
    setTimeout(() => target.classList.remove('chat-rail-hit'), 1400);
  }

  function build() {
    state.items = state.list
      ? Array.from(state.list.querySelectorAll(itemSelector)).filter(node => node.getClientRects().length)
      : [];
    rail.replaceChildren(...state.items.map((node, i) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'chat-rail-dot';
      dot.title = dotLabel(node, i);
      dot.setAttribute('aria-label', dot.title);
      dot.addEventListener('click', () => jump(node));
      return dot;
    }));
    state.active = -1;
    sync();
  }

  function sync() {
    const s = state.scroller;
    if (!s) {
      rail.classList.remove('is-on');
      return;
    }
    const r = s.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    const show = isVisible() && r.height > 60 && r.width > 320 && state.items.length >= MIN_TURNS;
    rail.classList.toggle('is-on', show);
    if (!show) {
      state.active = -1;
      return;
    }
    // 贴正文列左缘外侧的留白放刻度，避免盖住消息内容（对话区左对齐时尤其明显）
    const listRect = state.list.getBoundingClientRect();
    const listPadLeft = parseFloat(getComputedStyle(state.list).paddingLeft) || 0;
    const contentLeft = listRect.left - r.left + listPadLeft;
    const inset = Math.max(4, Math.min(110, contentLeft - 30));
    rail.style.left = Math.round(r.left - h.left + inset) + 'px';
    rail.style.top = Math.round(r.top - h.top) + 'px';
    rail.style.height = Math.round(r.height) + 'px';

    // 当前轮次：最后一条顶部已滚过视口上沿的提问；能滚动且滚到底时固定为最后一轮
    const anchor = r.top + 16;
    let idx = -1;
    state.items.forEach((node, i) => {
      if (node.getBoundingClientRect().top <= anchor) idx = i;
    });
    const canScroll = s.scrollHeight - s.clientHeight > 4;
    if (canScroll && s.scrollTop + s.clientHeight >= s.scrollHeight - 4) idx = state.items.length - 1;
    if (!canScroll) idx = -1;
    if (idx === state.active) return;
    state.active = idx;
    Array.from(rail.children).forEach((dot, i) => {
      dot.classList.toggle('is-active', i === idx);
      dot.classList.toggle('is-passed', i < idx);
    });
  }

  function queue() {
    if (state.frame) return;
    state.frame = requestAnimationFrame(() => {
      state.frame = 0;
      sync();
    });
  }

  function detach() {
    if (state.onScroll && state.scroller) state.scroller.removeEventListener('scroll', state.onScroll);
    state.ro?.disconnect();
    state.mo?.disconnect();
    if (state.frame) cancelAnimationFrame(state.frame);
    state.ro = state.mo = state.onScroll = null;
    state.scroller = state.list = null;
    state.items = [];
    state.active = -1;
    rail.classList.remove('is-on');
  }

  function attach(nextScroller, nextList = nextScroller) {
    detach();
    state.scroller = nextScroller || null;
    state.list = nextList || null;
    if (!state.scroller || !state.list) return;
    state.onScroll = queue;
    state.scroller.addEventListener('scroll', state.onScroll, { passive: true });
    state.ro = new ResizeObserver(queue);
    state.ro.observe(state.scroller);
    state.ro.observe(host);
    state.mo = new MutationObserver(build);
    state.mo.observe(state.list, { childList: true });
    build();
    queue();
  }

  // 视图整页滑入动画会把聊天区暂时整体位移，动画结束再对齐一次
  const onHostAnim = (e) => { if (e.target === host) queue(); };
  const onResize = () => queue();
  host.addEventListener('animationend', onHostAnim);
  window.addEventListener('resize', onResize);

  const cs = getComputedStyle(host);
  if (cs.position === 'static') host.style.position = 'relative';
  host.appendChild(rail);
  if (scroller) attach(scroller, list);

  return {
    attach,
    refresh: build,
    destroy() {
      detach();
      host.removeEventListener('animationend', onHostAnim);
      window.removeEventListener('resize', onResize);
      rail.remove();
    },
  };
}
