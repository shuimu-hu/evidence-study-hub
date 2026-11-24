// 交互式使用教程：分步引导浮层 + 首次访问邀请卡。
// 全部用 DOM API / textContent 构建，绝不拼接动态 HTML；样式见 base.css 的 .tutorial-* 区块。
import { byId, el } from './dom.js';

const KEY = 'hub.tutorial.v1';

const STEPS = [
  { view: 'home', sel: '.primary-nav', title: '六大模块，一站切换', text: '侧边栏直达：一手检索、依据核查、辅助学习、循证刷题、英语词卡、本周课表；「今日总览」汇总学习数据，「复习中心」按遗忘曲线安排复习。' },
  { view: 'search', sel: '#composer .mode-switch', title: '一手检索 · 三种模式', text: '直连检索免 Key 打开论文原表与引语出处；批量核查整段拆句逐条核；配置模型后切「AI 对话」自动调用检索工具。生成期间可随时点「停止」，或直接输入新消息插话打断，回复底部还有 Token 用量徽章。' },
  { view: 'verify', sel: '#view-verify .verify-head .mode-switch', title: '依据核查 · 默认真实材料', text: '默认「我的材料」：导入 PDF / Markdown / TXT 或粘贴原文，单句精核、智能召回、整篇批量体检；「示例演练」免 Key 练习判定流程。争点可一键送辅助学习拆解。' },
  { view: 'learn', sel: '.tutor-mode-switch', title: '辅助学习 · 自由研学优先', text: '默认「自由研学」：输入课题、粘贴材料或导入 PDF 课件，真实模型苏格拉底式引导；「费曼演练」你当老师讲懂 AI 学生；免 Key 演示收在左侧「快速上手案例」折叠区。' },
  { view: 'practice', sel: '.nav-item[data-view="practice"]', title: '循证刷题 + 手写草稿纸', text: '6 大题库按章节刷题。按 D 键呼出草稿纸：压感手写、四种底纹、三种布局都可拖拽边缘自由调大小，还能「AI 查草稿」视觉批改、带草稿去辅助学习追问。' },
  { view: 'home', sel: '#cardsBtn', title: '统一复习卡', text: '检索证据、核查争点、刷题错题、词卡、费曼评分卡都能一键存入这里，全模块共用一份卡库，复习中心统一调度。' },
  { view: 'home', sel: '#llmBtn', title: '模型配置与档案备份', text: '密钥只保存在本机浏览器、只发往你填写的接口地址。这里还能导出 / 导入全站学习档案（严格不含密钥），或用 WebDAV 同步到自己的网盘。' },
];

export function initTutorial(hub) {
  let ring = null, tip = null, idx = 0, active = false, invite = null;
  let repositionTimer = null;

  function markDone() {
    try { localStorage.setItem(KEY, 'done'); } catch { /* 存储不可用时下次仍会邀请 */ }
  }

  function position() {
    if (!active || !ring || !tip) return;
    const step = STEPS[idx];
    const target = document.querySelector(step.sel);
    if (!target || !target.getClientRects().length) { next(); return; }
    const r = target.getBoundingClientRect();
    ring.style.left = (r.left - 6) + 'px';
    ring.style.top = (r.top - 6) + 'px';
    ring.style.width = (r.width + 12) + 'px';
    ring.style.height = (r.height + 12) + 'px';
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let top = r.bottom + 14;
    if (top + th > window.innerHeight - 10) top = Math.max(10, r.top - th - 14);
    let left = Math.min(Math.max(r.left, 12), window.innerWidth - tw - 12);
    tip.style.left = Math.max(12, left) + 'px';
    tip.style.top = top + 'px';
  }

  function schedulePosition() {
    clearTimeout(repositionTimer);
    repositionTimer = setTimeout(position, 220);   // 等视图切换动画落定
    requestAnimationFrame(position);
  }

  function showStep() {
    const step = STEPS[idx];
    if (step.view && hub.currentView() !== step.view) hub.showView(step.view);
    tip.replaceChildren();
    const count = el('span', `第 ${idx + 1} / ${STEPS.length} 步`, 'tutorial-count');
    const title = el('h3', step.title, 'tutorial-title');
    const text = el('p', step.text, 'tutorial-text');
    const actions = el('div', undefined, 'tutorial-actions');
    const skip = el('button', '跳过教程', 'tutorial-skip');
    skip.type = 'button';
    skip.addEventListener('click', finish);
    const prev = el('button', '上一步', 'tutorial-prev');
    prev.type = 'button';
    prev.disabled = idx === 0;
    prev.addEventListener('click', () => { if (idx > 0) { idx--; showStep(); } });
    const nextBtn = el('button', idx === STEPS.length - 1 ? '完成教程' : '下一步', 'tutorial-next');
    nextBtn.type = 'button';
    nextBtn.addEventListener('click', next);
    actions.append(skip, prev, nextBtn);
    tip.append(count, title, text, actions);
    schedulePosition();
  }

  function next() {
    if (idx >= STEPS.length - 1) { finish(); return; }
    idx++;
    showStep();
  }

  function onKey(e) {
    if (!active) return;
    if (e.key === 'Escape') { e.stopPropagation(); finish(); }
    else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); next(); }
    else if (e.key === 'ArrowLeft' && idx > 0) { e.preventDefault(); idx--; showStep(); }
  }

  function finish() {
    active = false;
    markDone();
    ring?.remove(); ring = null;
    tip?.remove(); tip = null;
    invite?.remove(); invite = null;
    window.removeEventListener('resize', position);
    window.removeEventListener('scroll', position, true);
    document.removeEventListener('keydown', onKey, true);
  }

  function start() {
    if (active) return;
    invite?.remove(); invite = null;
    active = true;
    idx = 0;
    ring = el('div', undefined, 'tutorial-ring');
    ring.setAttribute('aria-hidden', 'true');
    tip = el('div', undefined, 'tutorial-tip');
    tip.setAttribute('role', 'dialog');
    tip.setAttribute('aria-label', '交互式使用教程');
    document.body.append(ring, tip);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    document.addEventListener('keydown', onKey, true);
    showStep();
  }

  function showInvite() {
    if (active || invite) return;
    invite = el('div', undefined, 'tutorial-invite');
    invite.setAttribute('role', 'status');
    invite.append(el('strong', '第一次使用循证学习工作台？'));
    invite.append(el('p', '60 秒交互式教程，带你走一遍六大模块与「检索 → 核查 → 研学 → 刷题 → 复习」学习闭环。'));
    const row = el('div', undefined, 'tutorial-invite-actions');
    const go = el('button', '开始教程', 'tutorial-next');
    go.type = 'button';
    go.addEventListener('click', start);
    const no = el('button', '不再提示', 'tutorial-skip');
    no.type = 'button';
    no.addEventListener('click', () => { markDone(); invite?.remove(); invite = null; });
    row.append(go, no);
    invite.append(row);
    document.body.append(invite);
  }

  byId('tutorialBtn')?.addEventListener('click', start);
  try {
    if (!localStorage.getItem(KEY)) setTimeout(showInvite, 1200);
  } catch { /* 存储不可用时不打扰 */ }

  return { start };
}