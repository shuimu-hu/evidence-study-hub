/**
 * tutor-view.js — 循证辅助学习模块主视图
 * export mountTutorModule(rootEl, hooks) → { openWithContext(payload) }
 */
import { FEYNMAN_SCRIPTS, getScriptById, matchReply } from './tutor-demos.js';
import * as store from './tutor-store.js';
import { mountConceptLabs, renderMindmap, buildMindmapData, generateAcceptanceQuiz, exportSessionNote } from './concept-canvas.js';
import { mountCourseWorkspace, courseNoteMarkdown } from './course-workspace.js';
import { mountChatRail } from '../../src/chat-rail.js';
import { readResponseJson, responseError } from '../../src/api.js';

const MOVE_LABELS = {
  diagnose: '诊断定位', probe: '启发追问', hint: '阶梯提示',
  rectify: '误解纠偏', confirm: '阶段确认', summarize: '总结归纳',
};
const STYLE_OPTIONS = [
  { value: 'balanced', label: '直击点拨' },
  { value: 'rigorous', label: '严谨推导' },
  { value: 'concise', label: '极简要点' },
  { value: 'analogy', label: '直觉类比' },
  { value: 'socratic', label: '启发追问' },
];

// 内置静态线条 SVG 图标（仅代码字面量常量，与全站 Linear/Notion 风格统一）
const TI = {
  cap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m12 4 10 4.5-10 4.5L2 8.5Z"/><path d="M6 10.8V15c0 1.6 2.7 3 6 3s6-1.4 6-3v-4.2"/><path d="M22 8.5V14"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.8.6 1.5 1.3 1.5 2.1h4c0-.8.7-1.5 1.5-2.1A6 6 0 0 0 12 3Z"/></svg>',
  save: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M17 21v-8H7v8M7 3v5h8"/></svg>',
  clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4a3 3 0 0 1 6 0"/><path d="M9 10h6M9 14h6M9 18h4"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-5"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4.5 6v5c0 4.5 3 8.2 7.5 10 4.5-1.8 7.5-5.5 7.5-10V6Z"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m21.4 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6"/></svg>',
  swap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3l4 4-4 4"/><path d="M20 7H7"/><path d="M8 21l-4-4 4-4"/><path d="M4 17h13"/></svg>',
  talk: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l2-3a8.5 8.5 0 1 1 15-5.5Z"/></svg>',
  cards: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="15" height="14" rx="2.5"/><path d="M6 3.5h13.5A1.5 1.5 0 0 1 21 5v12"/><path d="M7 11h7M7 15h4"/></svg>',
};

export function mountTutorModule(rootEl, hooks = {}) {
  rootEl.classList.add('tutor-root');
  // 左侧消息轮次导航点（布局每次整页重建，故挂在稳定的视图容器上）
  const chatRail = mountChatRail({
    host: rootEl.closest('.view') || rootEl,
    itemSelector: '.tutor-msg-user',
  });
  let currentScript = null;
  let llmBusy = false;
  let streamText = '';
  let streamPaused = false;
  let pausedBuf = '';
  let streamCtrl = null;
  let streamSess = null;
  let pdfState = null; // { name, pages: [{page, text}], from, to, loading, message, controller }
  let leftOpen = true;
  // W6.8 Studio：交互实验 / 思维导图面板开关与跨渲染状态
  const studio = { visual: false, mindmap: false, labState: {}, mmState: {}, courseStates: {} };

  /* 停止生成 / 中途插话打断：半截回复留档并标注原因 */
  function stopStream(reason) {
    if (!streamCtrl) return;
    const ctrl = streamCtrl;
    const sess = streamSess;
    const text = streamText + pausedBuf;
    streamCtrl = null;
    streamSess = null;
    llmBusy = false;
    streamPaused = false;
    pausedBuf = '';
    streamText = '';
    ctrl.abort();
    if (sess && text.trim()) {
      store.addMessage(sess.id, { role: 'tutor', text, move: 'probe', badge: reason, interrupted: true });
    }
    render();
  }

  function togglePauseStream() {
    if (!llmBusy) return;
    streamPaused = !streamPaused;
    if (!streamPaused && pausedBuf) {
      streamText += pausedBuf;
      pausedBuf = '';
    }
    render();
  }

  function tokenBadgeHtml(u) {
    if (!u || !Number.isFinite(Number(u.total))) return '';
    const p = Number(u.prompt) || 0, c = Number(u.completion) || 0, t = Number(u.total) || 0;
    return `<div class="tutor-token-badge">${u.estimated ? '≈ ' : ''}Tokens: ${p} 入 · ${c} 出 · 共 ${t}</div>`;
  }

  function sessionTokens(sess) {
    return (sess?.messages || []).reduce((s, m) => s + (Number.isFinite(Number(m.usage?.total)) ? Number(m.usage.total) : 0), 0);
  }

  function render() {
    const prevInput = rootEl.querySelector('[data-field="user-input"]');
    const draftVal = prevInput ? prevInput.value : '';
    const wasFocused = prevInput && document.activeElement === prevInput;
    const st = store.getState();
    const sess = store.getActiveSession();
    if (sess?.courseNote) {
      studio.mindmap = false;
      if (window.matchMedia('(max-width: 760px)').matches) {
        const courseState = studio.courseStates[sess.id] || (studio.courseStates[sess.id] = {});
        if (courseState.mobileCollapsed === undefined) {
          leftOpen = false;
          courseState.mobileCollapsed = true;
        }
      }
    }
    const fragment = document.createRange().createContextualFragment(buildLayout(st, sess));
    rootEl.replaceChildren(fragment);
    const sessionHost = rootEl.querySelector('[data-tutor-slot="sessions"]');
    const sessionList = buildSessionList(st);
    if (sessionHost) sessionHost.replaceChildren(...(sessionList ? [sessionList] : []));
    const goalsHost = rootEl.querySelector('[data-tutor-slot="goals"]');
    const goalsPanel = buildGoalsPanel(sess);
    if (goalsHost) goalsHost.replaceChildren(...(goalsPanel ? [goalsPanel] : []));
    bindEvents(st, sess);
    mountStudioPanels(sess);
    const nextInput = rootEl.querySelector('[data-field="user-input"]');
    if (nextInput && draftVal) {
      nextInput.value = draftVal;
      if (wasFocused) nextInput.focus();
    }
    renderMath();
    if (!streamPaused) scrollChat();
    chatRail.attach(rootEl.querySelector('#tutor-messages'));
  }

  function buildLayout(st, sess) {
    return `
      <div class="tutor-layout${leftOpen ? '' : ' left-collapsed'}">
        <aside class="tutor-left">
          <div class="tutor-left-header">
            <h2 class="tutor-logo">${TI.cap}<span>循证导师</span></h2>
            <button class="tutor-btn-icon" data-action="toggle-left" title="收起面板" aria-label="收起面板"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 9l-3 3 3 3"/></svg></button>
          </div>
          ${buildModeSwitch(st)}
          ${st.mode === 'feynman' ? buildFeynmanLeft(st) : buildFreeTopicForm(st)}
          <div data-tutor-slot="sessions"></div>
          <div data-tutor-slot="goals"></div>
          ${buildStyleSelector(st)}
          ${buildGuardToggle(st)}
          ${sess ? buildContextPanel(sess) : ''}
          <div class="tutor-credits">
            <small>教学策略参考 <a href="https://github.com/Li-Evan/BloomTutor" target="_blank" rel="noopener">BloomTutor</a> (MIT) ·
            <a href="https://github.com/jsalsman/EduChat" target="_blank" rel="noopener">EduChat</a> (MIT) ·
            <a href="https://github.com/eth-nlped/mathdial" target="_blank" rel="noopener">MathDial</a> (CC-BY-4.0)</small>
          </div>
        </aside>
        <main class="tutor-right">
          ${sess ? buildChatArea(sess, st) : buildWelcome(st)}
        </main>
      </div>`;
  }

  function mountStudioPanels(sess) {
    if (!sess) return;
    const labBox = rootEl.querySelector('#tutorConceptLab');
    const mmBox = rootEl.querySelector('#tutorMindmap');
    if (labBox && studio.visual) mountConceptLabs(labBox, studio.labState);
    if (mmBox && studio.mindmap) renderMindmap(mmBox, buildMindmapData(sess), studio.mmState);
    const courseBox = rootEl.querySelector('#tutorCourseWorkspace');
    if (courseBox && sess.courseNote) {
      const cs = studio.courseStates[sess.id] || (studio.courseStates[sess.id] = {});
      mountCourseWorkspace(courseBox, sess, hooks, cs);
    }
  }

  function buildStudioBar(sess) {
    const courseMode = !!sess?.courseNote;
    return `<div class="tutor-studio-bar" role="group" aria-label="Studio 知识转化">
      ${courseMode ? '<button class="tutor-studio-btn" data-action="open-course-ingest" title="重新打开网课收课，更换分P或补充字幕与课件">↻ 重新收课</button>' : ''}
      <button class="tutor-studio-btn${studio.visual ? ' active' : ''}" data-action="toggle-visual" title="展开 / 收起 3 套交互式概念实验室">◧ 交互实验</button>
      ${courseMode ? '' : `<button class="tutor-studio-btn${studio.mindmap ? ' active' : ''}" data-action="toggle-mindmap" title="基于本会话即时生成可折叠 / 缩放 / 导出 SVG 的思维导图">✦ 思维导图</button>
      <button class="tutor-studio-btn" data-action="studio-probe" title="基于当前材料提出一个需要解释与举证的问题">AI 追问</button>`}
      <button class="tutor-studio-btn" data-action="gen-quiz" title="按当前会话主题生成 3 道概念验收题，一键入库开刷">✓ 生成 3 道验收题</button>
      <button class="tutor-studio-btn" data-action="export-note" title="${courseMode ? '导出完整精编讲义、批注与循证问答' : '导出本会话主题 / 目标 / 问答 / 依据为 Markdown 笔记'}">⇩ 导出笔记</button>
    </div>`;
  }

  function buildStudioPanels() {
    return `<div class="tutor-studio-panels">
      <div id="tutorConceptLab" class="tutor-studio-panel"${studio.visual ? '' : ' hidden'}></div>
      <div id="tutorMindmap" class="tutor-studio-panel"${studio.mindmap ? '' : ' hidden'}></div>
    </div>`;
  }

  function buildModeSwitch(st) {
    const isFeynman = st.mode === 'feynman';
    return `<div class="tutor-mode-switch">
      <button class="tutor-mode-btn ${!isFeynman ? 'active' : ''}" data-mode="free">自由研学</button>
      <button class="tutor-mode-btn ${isFeynman ? 'active' : ''}" data-mode="feynman">费曼演练</button>
    </div>`;
  }

  function buildScriptPicker(st, scripts) {
    return `<div class="tutor-script-picker">
      <h3>选择剧本</h3>
      ${scripts.map(s => `
        <button class="tutor-script-card ${st.activeSessionId && store.getActiveSession()?.scriptId === s.id ? 'active' : ''}" data-script="${s.id}">
          <span class="tutor-script-icon">${s.icon}</span>
          <span class="tutor-script-info">
            <strong>${escHtml(s.title)}</strong>
            <small>${escHtml(s.courseName)}</small>
          </span>
        </button>`).join('')}
    </div>`;
  }

  function buildFeynmanLeft(st) {
    return `
      <div class="tutor-feynman-intro">
        <p><strong>角色互换</strong>：你当老师讲解，AI 扮演爱抠细节的零基础学生，专挑「黑话未解释 / 推导跳步 / 漏边界条件」追问，最后给出 4 维清晰度评分卡。</p>
      </div>
      ${buildScriptPicker(st, FEYNMAN_SCRIPTS)}
      <div class="tutor-free-form">
        <h3>真实模型 · 任意主题</h3>
        <input type="text" class="tutor-input" data-field="feynman-topic" name="tutor-feynman-topic" autocomplete="off" data-lpignore="true" data-1p-ignore placeholder="输入你要讲懂的主题，如：熵为什么增加" />
        ${buildPdfImport()}
        <button class="tutor-btn-primary" data-action="start-feynman-free">${TI.mic}<span>开始费曼讲解</span></button>
        <p class="tutor-hint-text" data-feynman-status role="status" aria-live="polite" hidden></p>
        ${!hooks.getLlmConfig?.() ? '<p class="tutor-hint-text">尚未配置模型：可先体验上方内置费曼演练剧本，或在右上角配置模型开启任意主题。</p>' : ''}
      </div>`;
  }

  function buildFreeTopicForm(st) {
    return `<div class="tutor-free-form">
      <h3>自由研学（课题 / 课件 / 错题）</h3>
      <input type="text" class="tutor-input" data-field="topic" name="tutor-topic" autocomplete="off" data-lpignore="true" data-1p-ignore placeholder="输入学习主题，如：傅里叶变换的直觉" />
      <textarea class="tutor-textarea" data-field="material" name="tutor-material" autocomplete="off" data-lpignore="true" data-1p-ignore placeholder="粘贴你的材料/题目（可选）" rows="3"></textarea>
      ${buildPdfImport()}
      <button class="tutor-btn-primary tutor-course-ingest-btn" data-action="open-course-ingest">网课收课（B 站 / 字幕）</button>
      <button class="tutor-btn-primary" data-action="start-free">开始引导学习</button>
      ${!hooks.getLlmConfig?.() ? '<p class="tutor-hint-text">配置任意 OpenAI 兼容模型后即可开启自由研学，也可先点击右侧交互实验卡片体验。</p>' : ''}
    </div>`;
  }

  function selectedPdfPages() {
    if (!pdfState?.pages?.length) return [];
    return pdfState.pages.filter(p => p.page >= pdfState.from && p.page <= pdfState.to);
  }

  function buildPdfImport() {
    const n = pdfState?.pages?.length || 0;
    const sel = selectedPdfPages();
    return `<div class="tutor-pdf-import">
      <div class="tutor-pdf-row">
        <label class="tutor-pdf-btn${pdfState?.loading ? ' busy' : ''}">${TI.file}<span>导入课件 PDF / Word / PPT</span><input type="file" accept=".pdf,.docx,.pptx,application/pdf" data-field="pdf-file" hidden /></label>
        ${n ? `<button class="tutor-pdf-clear" data-action="pdf-clear" title="移除课件">×</button>` : ''}
      </div>
      ${pdfState?.message ? `<p class="tutor-pdf-status">${escHtml(pdfState.message)}</p>` : ''}
      ${n ? `<div class="tutor-pdf-range">
        <span>学习页码</span>
        <input type="number" class="tutor-input tutor-pdf-num" data-field="pdf-from" min="1" max="${n}" value="${pdfState.from}" aria-label="起始页" />
        <span>–</span>
        <input type="number" class="tutor-input tutor-pdf-num" data-field="pdf-to" min="1" max="${n}" value="${pdfState.to}" aria-label="结束页" />
        <span class="tutor-pdf-total">/ 共 ${n} 页</span>
      </div>
      <div class="tutor-pdf-preview">
        ${sel.slice(0, 3).map((p, i) => `<div class="tutor-para"><span class="tutor-para-tag">[P${i + 1}]</span> ${escHtml(p.text.replace(/\s+/g, ' ').slice(0, 110))}${p.text.length > 110 ? '…' : ''}</div>`).join('')}
        <small class="tutor-hint-text">第 ${pdfState.from}–${pdfState.to} 页共 ${sel.length} 页，将按 [P1]…[P${sel.length}] 挂载为本次学习的参考依据</small>
      </div>` : ''}
    </div>`;
  }

  async function importCoursePdf(file) {
    pdfState?.controller?.abort();
    const controller = new AbortController();
    const isDoc = /\.(docx|pptx)$/i.test(file.name);
    pdfState = { name: file.name, pages: [], from: 1, to: 1, loading: true, message: isDoc ? '正在解析课件…' : '正在读取 PDF…', controller };
    render();
    try {
      let paragraphs, emptyPages = 0;
      if (isDoc) {
        const { readDocFile } = await import('../../src/views/doc-import.js');
        ({ paragraphs, emptyPages = 0 } = await readDocFile(file, { signal: controller.signal }));
      } else {
        const { readPdf } = await import('../../src/views/pdf-import.js');
        ({ paragraphs, emptyPages } = await readPdf(file, {
          signal: controller.signal,
          onPage(number, total) {
            if (pdfState?.controller !== controller) return;
            pdfState.message = `正在读取第 ${number} / ${total} 页…`;
            const s = rootEl.querySelector('.tutor-pdf-status');
            if (s) s.textContent = pdfState.message;
          },
        }));
      }
      if (pdfState?.controller !== controller) return;
      const pageMap = new Map();
      for (const p of paragraphs) {
        const m = p.id.match(/^(?:pdf|docx|pptx)-(\d+)-/);
        const num = m ? +m[1] : 0;
        pageMap.set(num, (pageMap.get(num) ? pageMap.get(num) + '\n' : '') + p.text);
      }
      const pages = [...pageMap.entries()].sort((a, b) => a[0] - b[0]).map(([page, text]) => ({ page, text }));
      if (!pages.length) {
        pdfState = { ...pdfState, loading: false, message: '未提取到文字层。扫描件可先识别文字，再粘贴到上方材料框。' };
        render();
        return;
      }
      pdfState = {
        name: file.name, pages, from: 1, to: Math.min(pages.length, 10), loading: false, controller,
        message: `已载入 ${file.name} · ${pages.length} ${isDoc ? (/\.pptx$/i.test(file.name) ? '页' : '段') : '页'}${emptyPages ? `（${emptyPages} 页无文字）` : ''}`,
      };
      render();
    } catch (e) {
      if (pdfState?.controller !== controller) return;
      pdfState = {
        name: file.name, pages: [], from: 1, to: 1, loading: false, controller,
        message: e.name === 'PasswordException' ? '此 PDF 需要密码，请解锁后重试。' : `课件读取失败：${e.message || '可改用粘贴材料。'}`,
      };
      render();
    }
  }

  function buildSessionList(st) {
    const list = store.getSessionList();
    if (!list.length) return null;
    const box = document.createElement('div');
    box.className = 'tutor-sessions';
    box.appendChild(document.createElement('h3')).textContent = '学习会话';
    for (const session of list) {
      const item = document.createElement('div');
      item.className = 'tutor-session-item' + (session.id === st.activeSessionId ? ' active' : '');
      item.dataset.session = session.id;
      const title = document.createElement('span');
      title.className = 'tutor-session-title';
      title.textContent = session.title;
      const progress = document.createElement('span');
      progress.className = 'tutor-session-progress';
      progress.textContent = Math.round(session.progress * 100) + '%';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'tutor-btn-icon tutor-session-del';
      remove.dataset.delSession = session.id;
      remove.title = '删除';
      remove.textContent = '×';
      item.append(title, progress, remove);
      box.appendChild(item);
    }
    if (list.some(session => session.idle)) {
      const clean = document.createElement('button');
      clean.type = 'button';
      clean.className = 'tutor-clean-zero';
      clean.dataset.action = 'clear-zero';
      clean.textContent = '清理未开始（0%）会话';
      box.appendChild(clean);
    }
    return box;
  }

  function buildGoalsPanel(sess) {
    if (!sess?.goals?.length) return null;
    const done = sess.completedGoalIds.length;
    const total = sess.goals.length;
    const pct = total ? Math.round(done / total * 100) : 0;
    const box = document.createElement('div');
    box.className = 'tutor-goals';
    const heading = document.createElement('h3');
    heading.append(document.createTextNode('学习目标 '));
    const label = document.createElement('span');
    label.className = 'tutor-progress-label';
    label.textContent = `${done}/${total}`;
    heading.appendChild(label);
    const bar = document.createElement('div');
    bar.className = 'tutor-progress-bar';
    const fill = document.createElement('div');
    fill.className = 'tutor-progress-fill';
    fill.style.width = pct + '%';
    bar.appendChild(fill);
    const list = document.createElement('ul');
    list.className = 'tutor-goal-list';
    for (const goal of sess.goals) {
      const complete = sess.completedGoalIds.includes(goal.id);
      const item = document.createElement('li');
      item.className = 'tutor-goal-item' + (complete ? ' done' : '');
      const check = document.createElement('span');
      check.className = 'tutor-check';
      check.textContent = complete ? '✓' : '○';
      const text = document.createElement('span');
      text.textContent = goal.label;
      item.append(check, text);
      list.appendChild(item);
    }
    box.append(heading, bar, list);
    return box;
  }

  function buildStyleSelector(st) {
    return `<div class="tutor-style-selector">
      <h3>教学风格</h3>
      <div class="tutor-style-options">
        ${STYLE_OPTIONS.map(o => `
          <button class="tutor-style-btn ${st.teachingStyle === o.value ? 'active' : ''}" data-style="${o.value}">${o.label}</button>`).join('')}
      </div>
    </div>`;
  }

  function buildGuardToggle(st) {
    return `<div class="tutor-guard">
      <label class="tutor-toggle-label">
        <span>${TI.shield}<span>防直接给答案</span></span>
        <input type="checkbox" class="tutor-toggle" data-action="guard" ${st.guardNoSpoiler ? 'checked' : ''} />
        <span class="tutor-toggle-slider"></span>
      </label>
    </div>`;
  }

  function buildContextPanel(sess) {
    const paragraphs = parseContext(sess.context);
    return `<details class="tutor-context-panel" ${sess.context ? 'open' : ''}>
      <summary>${TI.pin}<span>挂载参考依据 ${paragraphs.length ? `(${paragraphs.length} 段)` : ''}</span></summary>
      <textarea class="tutor-textarea" data-field="context" name="tutor-context" autocomplete="off" data-lpignore="true" data-1p-ignore placeholder="粘贴讲义段落或题目背景，空行分段自动标 [P1][P2]..." rows="4">${escHtml(sess.context)}</textarea>
      ${paragraphs.length ? `<div class="tutor-context-preview">${paragraphs.map((p, i) => `<div class="tutor-para"><span class="tutor-para-tag">[P${i + 1}]</span> ${escHtml(p)}</div>`).join('')}</div>` : ''}
    </details>`;
  }

  function buildWelcome(st) {
    return `<div class="tutor-welcome">
      <div class="tutor-welcome-icon">${TI.cap}</div>
      <h2>循证辅助学习 · AI 导师</h2>
      <p>输入课题、粘贴题目或拖入 PDF / Word / PPT 课件，由同辈助教直击卡点拆解；支持费曼角色互换、手写草稿识图批改与知识思维导图转化。</p>
      <div class="tutor-starters">
        <button type="button" class="tutor-starter-card" data-starter-topic="拉格朗日中值定理的几何直觉" data-starter-lab="1">
          <span class="tutor-starter-tag">CONCEPT LAB · 01</span>
          <strong>拉格朗日中值定理</strong>
          <small>先预测再拖动滑块，直观看懂割线斜率与切线平行的几何必然性</small>
        </button>
        <button type="button" class="tutor-starter-card" data-starter-topic="机器学习中的过拟合与正则化" data-starter-lab="1">
          <span class="tutor-starter-tag">CONCEPT LAB · 02</span>
          <strong>过拟合与正则化</strong>
          <small>实时调节多项式阶数与 λ 惩罚项，观察训练误差与泛化误差分叉</small>
        </button>
        <button type="button" class="tutor-starter-card" data-starter-topic="统计推断中的置信区间与样本量" data-starter-lab="1">
          <span class="tutor-starter-tag">CONCEPT LAB · 03</span>
          <strong>置信区间与样本量</strong>
          <small>动态抽样模拟，彻底分清点估计、置信宽度与样本量平方根关系</small>
        </button>
      </div>
      <div class="tutor-welcome-features">
        <span>直击点拨</span>
        <span>草稿多模态识图</span>
        <span>交互概念实验</span>
        <span>SVG 思维导图</span>
        <span>费曼角色互换</span>
      </div>
    </div>`;
  }

  function buildChatArea(sess, st) {
    const script = sess.scriptId ? getScriptById(sess.scriptId) : null;
    const stage = script?.stages[sess.currentStageIndex] || null;
    const isDone = script && sess.currentStageIndex >= script.stages.length;
    const draftImg = safeDraftImage(sess.draftImage);
    const tokens = sessionTokens(sess);
    const header = `
      <div class="tutor-chat-header">
        <button class="tutor-btn-icon tutor-back-btn" data-action="toggle-left" title="展开面板">☰</button>
        <button class="tutor-welcome-back" data-action="back-welcome" title="返回辅助学习，保留当前学习会话"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 18l-6-6 6-6"/></svg><span>返回</span></button>
        <div class="tutor-chat-title">
          <strong>${escHtml(sess.title)}</strong>
          ${sess.courseName ? `<small>${escHtml(sess.courseName)}</small>` : ''}
        </div>
        ${tokens ? `<span class="tutor-token-total">本会话 ${tokens.toLocaleString('zh-CN')} tokens</span>` : ''}
        ${sess.feynman ? '<span class="tutor-source-badge tutor-feynman-badge">费曼演练</span>' : ''}
        ${sess.sourceModule ? `<span class="tutor-source-badge">来自: ${escHtml(sess.sourceModule)}</span>` : ''}
        ${buildStudioBar(sess)}
      </div>
      ${buildStudioPanels()}`;
    if (sess.courseNote) {
      return `${header}<section id="tutorCourseWorkspace" class="tutor-course-workspace" aria-label="网课研学工作台"></section>`;
    }
    return `${header}
      ${draftImg ? `<div class="tutor-draft-preview">
        <img class="tutor-draft-img" src="${draftImg}" alt="学生草稿快照" />
        <span class="tutor-draft-caption">${TI.pin} 草稿快照 · 点击放大</span>
      </div>` : ''}
      <div class="tutor-messages" id="tutor-messages">
        ${sess.messages.map(m => buildMessage(m)).join('')}
        ${isDone ? buildDoneCard(sess, script) : ''}
        ${llmBusy ? (streamText
          ? `<div class="tutor-msg tutor-msg-tutor"><div class="tutor-move-badge tutor-move-probe">${sess.feynman ? 'AI 学生' : '导师'}回复中</div><div class="tutor-msg-body tutor-stream-body">${renderRichText(streamText)}<span class="tutor-caret">▍</span></div></div>`
          : `<div class="tutor-msg tutor-msg-tutor"><div class="tutor-typing">${sess.feynman ? 'AI 学生思考中' : '导师思考中'}<span class="tutor-dots">...</span></div></div>`) : ''}
      </div>
      ${!isDone ? buildQuickActions(sess, st, stage) : buildDoneActions(sess, script)}
      ${!isDone ? buildInputArea(sess, stage) : ''}`;
  }

  function buildMessage(m) {
    const isTutor = m.role === 'tutor';
    const badge = m.badge || MOVE_LABELS[m.move] || '';
    const moveKey = MOVE_LABELS[m.move] ? m.move : 'probe';
    return `<div class="tutor-msg ${isTutor ? `tutor-msg-tutor tutor-msg-${moveKey}` : 'tutor-msg-user'}${m.interrupted ? ' tutor-msg-interrupted' : ''}">
      ${isTutor && badge ? `<div class="tutor-move-badge tutor-move-${moveKey}">${escHtml(badge)}</div>` : ''}
      <div class="tutor-msg-body">${isTutor ? renderRichText(m.text) : escHtml(m.text)}</div>
      ${m.scorecard ? renderScorecard(m.scorecard, 'save-feynman-card') : ''}
      ${m.citationRefs?.length ? `<div class="tutor-citations">${m.citationRefs.map(r => `<span class="tutor-cite-tag">[${escHtml(r)}]</span>`).join('')}</div>` : ''}
      ${isTutor ? tokenBadgeHtml(m.usage) : ''}
    </div>`;
  }

  function renderScorecard(sc, saveAction) {
    const dims = Array.isArray(sc.dimensions) ? sc.dimensions.slice(0, 6) : [];
    return `<div class="tutor-scorecard">
      <h4>${TI.clip}<span>${escHtml(sc.title || '费曼清晰度评分卡')}</span></h4>
      ${dims.map(d => {
        const n = Math.max(1, Math.min(5, Math.round(Number(d.stars) || 1)));
        return `<div class="tutor-score-dim">
          <div class="tutor-score-head">
            <span class="tutor-score-label">${escHtml(d.label || '')}</span>
            <span class="tutor-score-stars" aria-label="${n} 星">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span>
            <span class="tutor-score-num">${n}/5</span>
          </div>
          ${d.advice ? `<p class="tutor-score-advice">${escHtml(d.advice)}</p>` : ''}
        </div>`;
      }).join('')}
      ${sc.summary ? `<p class="tutor-score-summary">${escHtml(sc.summary)}</p>` : ''}
      ${saveAction ? `<button class="tutor-btn-primary tutor-score-save" data-action="${saveAction}">${TI.save}<span>存入统一复习卡</span></button>` : ''}
    </div>`;
  }

  function buildDoneCard(sess, script) {
    if (script?.feynman && script.scorecard) {
      return `<div class="tutor-done-card tutor-feynman-done">
        <div class="tutor-done-icon">${TI.check}</div>
        <h3>费曼演练完成！AI 学生被你讲懂了</h3>
        ${renderScorecard(script.scorecard, null)}
      </div>`;
    }
    if (!script?.reviewCard) return '';
    const rc = script.reviewCard;
    return `<div class="tutor-done-card">
      <div class="tutor-done-icon">${TI.check}</div>
      <h3>全部目标达成！</h3>
      <div class="tutor-review-preview">
        <strong>${escHtml(rc.title)}</strong>
        <p>${renderRichText(rc.front)}</p>
      </div>
      <button class="tutor-btn-primary tutor-done-drill" data-action="drill-quiz">→ 去刷题检验掌握</button>
    </div>`;
  }

  function buildQuickActions(sess, st, stage) {
    return `<div class="tutor-quick-actions">
      <button class="tutor-action-btn" data-action="hint">${TI.bulb}<span>给一步提示</span></button>
      <button class="tutor-action-btn" data-action="analogy">${TI.swap}<span>换个类比讲</span></button>
      <button class="tutor-action-btn" data-action="rephrase">${TI.talk}<span>用我的话复述</span></button>
      <button class="tutor-action-btn" data-action="review-card">${TI.cards}<span>生成复习卡</span></button>
      <button class="tutor-action-btn tutor-action-drill" data-action="drill-quiz">→ 去刷题检验掌握</button>
    </div>`;
  }

  function buildDoneActions(sess, script) {
    return `<div class="tutor-quick-actions">
      <button class="tutor-btn-primary" data-action="save-card">${TI.save}<span>保存复习卡</span></button>
      <button class="tutor-action-btn tutor-action-drill" data-action="drill-quiz">→ 去刷题检验掌握</button>
      <button class="tutor-action-btn" data-action="restart">${TI.swap}<span>重新学习</span></button>
    </div>`;
  }

  function buildInputArea(sess, stage) {
    const script = sess.scriptId ? getScriptById(sess.scriptId) : null;
    const capsules = stage?.quickReplies || [];
    return `<div class="tutor-input-area">
      ${capsules.length ? `<div class="tutor-capsules">
        ${capsules.map((qr, i) => `<button class="tutor-capsule ${qr.correct ? 'correct' : 'wrong'}" data-capsule="${i}">${escHtml(qr.text)}</button>`).join('')}
      </div>` : ''}
      <div class="tutor-input-row">
        <input type="text" class="tutor-input tutor-chat-input" data-field="user-input" name="tutor-message" autocomplete="off" data-lpignore="true" data-1p-ignore placeholder="${llmBusy ? 'AI 回复中，可直接输入插话打断…' : '输入你的思考...'}" />
        <button class="tutor-btn-send" data-action="send">${llmBusy ? '插话发送' : '发送'}</button>
        ${llmBusy ? `<button class="tutor-btn-pause" data-action="pause-stream" title="${streamPaused ? '继续显示后续内容' : '暂停滚动与输出显示'}">${streamPaused ? '继续' : '暂停'}</button>` : ''}
        ${llmBusy ? '<button class="tutor-btn-stop" data-action="stop-stream" title="停止生成，保留已输出内容">■ 停止</button>' : ''}
      </div>
    </div>`;
  }

  function bindEvents(st, sess) {
    rootEl.querySelectorAll('[data-mode]').forEach(btn => {
      btn.onclick = () => { store.setMode(btn.dataset.mode); render(); };
    });
    rootEl.querySelectorAll('[data-script]').forEach(btn => {
      btn.onclick = () => startScript(btn.dataset.script);
    });
    rootEl.querySelectorAll('[data-style]').forEach(btn => {
      btn.onclick = () => { store.setTeachingStyle(btn.dataset.style); render(); };
    });
    rootEl.querySelectorAll('[data-session]').forEach(el => {
      el.onclick = (e) => {
        if (e.target.closest('[data-del-session]')) return;
        store.setActiveSession(el.dataset.session);
        render();
      };
    });
    rootEl.querySelectorAll('[data-del-session]').forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); store.deleteSession(btn.dataset.delSession); render(); };
    });
    const guardEl = rootEl.querySelector('[data-action="guard"]');
    if (guardEl) guardEl.onchange = () => { store.setGuardNoSpoiler(guardEl.checked); };

    rootEl.querySelectorAll('[data-action="toggle-left"]').forEach(btn => {
      btn.onclick = () => { leftOpen = !leftOpen; render(); };
    });

    const backWelcomeBtn = rootEl.querySelector('[data-action="back-welcome"]');
    if (backWelcomeBtn) backWelcomeBtn.onclick = () => {
      store.setActiveSession(null);
      leftOpen = true;
      if (streamCtrl) stopStream('已返回辅助学习');
      else render();
    };

    const startFreeBtn = rootEl.querySelector('[data-action="start-free"]');
    if (startFreeBtn) startFreeBtn.onclick = () => startFreeTopic();
    rootEl.querySelectorAll('[data-action="open-course-ingest"]').forEach(btn => {
      btn.onclick = () => hooks.onOpenCourseIngest?.(sess);
    });
    const startFeynmanBtn = rootEl.querySelector('[data-action="start-feynman-free"]');
    if (startFeynmanBtn) startFeynmanBtn.onclick = () => startFeynmanFree();

    const draftImgEl = rootEl.querySelector('.tutor-draft-img');
    if (draftImgEl) draftImgEl.onclick = () => openLightbox(draftImgEl.getAttribute('src'));

    const pdfFileEl = rootEl.querySelector('[data-field="pdf-file"]');
    if (pdfFileEl) pdfFileEl.onchange = (e) => {
      const [file] = e.target.files;
      e.target.value = '';
      if (file) void importCoursePdf(file);
    };
    const pdfClearBtn = rootEl.querySelector('[data-action="pdf-clear"]');
    if (pdfClearBtn) pdfClearBtn.onclick = () => { pdfState?.controller?.abort(); pdfState = null; render(); };
    for (const field of ['pdf-from', 'pdf-to']) {
      const numEl = rootEl.querySelector(`[data-field="${field}"]`);
      if (numEl) numEl.onchange = () => {
        if (!pdfState?.pages?.length) return;
        const n = pdfState.pages.length;
        const v = Math.max(1, Math.min(n, +numEl.value || 1));
        if (field === 'pdf-from') pdfState.from = Math.min(v, pdfState.to);
        else pdfState.to = Math.max(v, pdfState.from);
        render();
      };
    }
    rootEl.querySelectorAll('[data-action="drill-quiz"]').forEach(btn => {
      btn.onclick = () => { if (sess) hooks.onDrillQuiz?.(sess.topic || sess.title || '', sess.courseName || ''); };
    });

    const contextEl = rootEl.querySelector('[data-field="context"]');
    if (contextEl && sess) {
      contextEl.onchange = () => { store.setContext(sess.id, contextEl.value); render(); };
    }

    rootEl.querySelectorAll('[data-action="hint"]').forEach(btn => { btn.onclick = () => giveHint(sess); });
    rootEl.querySelectorAll('[data-action="analogy"]').forEach(btn => { btn.onclick = () => requestAnalogy(sess); });
    rootEl.querySelectorAll('[data-action="rephrase"]').forEach(btn => { btn.onclick = () => requestRephrase(sess); });
    rootEl.querySelectorAll('[data-action="review-card"]').forEach(btn => { btn.onclick = () => generateReviewCard(sess); });
    rootEl.querySelectorAll('[data-action="save-card"]').forEach(btn => { btn.onclick = () => saveReviewCard(sess); });
    rootEl.querySelectorAll('[data-action="save-feynman-card"]').forEach(btn => { btn.onclick = () => saveFeynmanCard(sess); });
    rootEl.querySelectorAll('[data-action="restart"]').forEach(btn => { btn.onclick = () => restartScript(sess); });

    rootEl.querySelectorAll('[data-capsule]').forEach(btn => {
      btn.onclick = () => {
        const script = sess?.scriptId ? getScriptById(sess.scriptId) : null;
        const stage = script?.stages[sess.currentStageIndex];
        if (!stage) return;
        const qr = stage.quickReplies[+btn.dataset.capsule];
        if (qr) handleStudentReply(sess, qr.text, qr);
      };
    });

    const sendBtn = rootEl.querySelector('[data-action="send"]');
    const inputEl = rootEl.querySelector('[data-field="user-input"]');
    if (sendBtn && inputEl) {
      const submit = () => {
        const text = inputEl.value.trim();
        if (!text) return;
        inputEl.value = '';   // 必须在 handleFreeInput(render) 之前清空，避免保留草稿逻辑把已发文本还原
        handleFreeInput(sess, text);
      };
      sendBtn.onclick = submit;
      inputEl.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
    }
    const pauseBtn = rootEl.querySelector('[data-action="pause-stream"]');
    if (pauseBtn) pauseBtn.onclick = () => togglePauseStream();
    const stopBtn = rootEl.querySelector('[data-action="stop-stream"]');
    if (stopBtn) stopBtn.onclick = () => stopStream('已手动停止');
    const cleanBtn = rootEl.querySelector('[data-action="clear-zero"]');
    if (cleanBtn) cleanBtn.onclick = () => { store.clearZeroSessions(); render(); };

    // ---- 欢迎页交互实验室 Starter 卡一键开启 ----
    rootEl.querySelectorAll('[data-starter-topic]').forEach(btn => {
      btn.onclick = () => {
        const topic = btn.dataset.starterTopic || '概念交互研学';
        const s = store.createSession({ title: topic.slice(0, 24), topic, mode: 'free', feynman: false });
        store.addMessage(s.id, {
          role: 'tutor',
          text: `已为你打开「${topic}」交互概念实验。你可以先在上方实验面板完成「预测 → 调节滑块 → 对照结论」，再把你的直觉或疑问直接发给我一起拆解。`,
          move: 'probe',
          badge: '交互实验',
        });
        studio.visual = true;
        render();
      };
    });

    // ---- W6.8 Studio 知识转化条 ----
    const visualBtn = rootEl.querySelector('[data-action="toggle-visual"]');
    if (visualBtn) visualBtn.onclick = () => { studio.visual = !studio.visual; render(); };
    const mindmapBtn = rootEl.querySelector('[data-action="toggle-mindmap"]');
    if (mindmapBtn) mindmapBtn.onclick = () => { studio.mindmap = !studio.mindmap; render(); };
    const genQuizBtn = rootEl.querySelector('[data-action="gen-quiz"]');
    const probeBtn = rootEl.querySelector('[data-action="studio-probe"]');
    if (probeBtn && sess) probeBtn.onclick = () => {
      const llmConfig = hooks.getLlmConfig?.();
      if (llmConfig && !llmBusy && !streamCtrl) {
        void callLlmTurn(sess, '请从当前挂载材料中挑出一个最关键的概念或时间戳段落，向我提出一个需要我用自己的话解释并举证的苏格拉底式追问（不要直接给答案）。');
        return;
      }
      if (llmConfig) return;
      store.addMessage(sess.id, {
        role: 'tutor',
        text: '请从挂载材料中任选一个时间戳段落：先复述它的结论，再说明依据或推导步骤。我会针对你跳过的概念、混淆的边界和缺少的例子继续追问。',
        move: 'probe',
        badge: 'AI 追问',
      });
      render();
    };
    if (genQuizBtn && sess) genQuizBtn.onclick = async () => {
      if (genQuizBtn.disabled) return;
      genQuizBtn.disabled = true;
      genQuizBtn.textContent = '✓ 生成中…';
      try {
        const { questions, source } = await generateAcceptanceQuiz(sess, hooks.getLlmConfig?.());
        const label = source === 'model' ? '模型出题' : '本地模板';
        if (hooks.onImportQuizBank) {
          store.addMessage(sess.id, { role: 'tutor', text: `✦ 已按本会话主题生成 ${questions.length} 道验收题（${label}），已入库「循证刷题」自定义套卷，正在跳转开刷。`, move: 'confirm', badge: '阶段确认' });
          await hooks.onImportQuizBank(`验收 · ${(sess.topic || sess.title || '主题').slice(0, 16)}`, questions);
        } else {
          store.addMessage(sess.id, { role: 'tutor', text: `✦ 验收题已生成（${label}）：\n` + questions.map((q, i) => `${i + 1}. ${q.stem}`).join('\n'), move: 'confirm', badge: '阶段确认' });
        }
      } catch (e) {
        store.addMessage(sess.id, { role: 'tutor', text: '验收题生成失败：' + (e?.message || '请重试'), move: 'hint', badge: '提示' });
      }
      render();
    };
    const exportNoteBtn = rootEl.querySelector('[data-action="export-note"]');
    if (exportNoteBtn && sess) exportNoteBtn.onclick = () => {
      if (sess.courseNote) courseNoteMarkdown(sess.courseNote);
      else exportSessionNote(sess);
      store.addMessage(sess.id, { role: 'tutor', text: sess.courseNote ? '⇩ 已导出完整精编讲义、我的批注与循证问答。' : '⇩ 已导出本会话 Markdown 笔记（主题 / 学习目标 / 核心问答 / 参考依据）。', move: 'confirm', badge: '阶段确认' });
      render();
    };
  }

  function startScript(scriptId) {
    const script = getScriptById(scriptId);
    if (!script) return;
    currentScript = script;
    const sess = store.createSession({
      scriptId: script.id,
      title: script.title,
      topic: script.title,
      courseName: script.courseName,
      context: script.context || '',
    });
    if (!sess.messages.length) {   // 复用已有会话时不重复塞开场白
      store.setGoals(sess.id, script.goals);
      const firstStage = script.stages[0];
      store.addMessage(sess.id, { role: 'tutor', text: firstStage.tutorText, move: firstStage.move, badge: firstStage.badge });
    }
    render();
  }

  function startFreeTopic() {
    const topicEl = rootEl.querySelector('[data-field="topic"]');
    const materialEl = rootEl.querySelector('[data-field="material"]');
    const topic = topicEl?.value?.trim() || '自由课题';
    const selPages = selectedPdfPages();
    const material = [
      materialEl?.value?.trim() || '',
      selPages.length ? `（课件《${pdfState.name}》第 ${pdfState.from}–${pdfState.to} 页已挂载为参考依据 [P1]…[P${selPages.length}]，请基于课件内容引导我）` : '',
    ].filter(Boolean).join('\n\n');
    const context = selPages.map(p => p.text).join('\n\n');
    const llmConfig = hooks.getLlmConfig?.();
    if (!llmConfig) {
      store.setMode('demo');
      render();
      return;
    }
    const sess = store.createSession({ title: topic, topic, material, context, courseName: '' });
    store.setGoals(sess.id, [
      { id: 'fg1', label: '理解核心概念' },
      { id: 'fg2', label: '能用自己的话解释' },
      { id: 'fg3', label: '应用到新情境' },
    ]);
    store.addMessage(sess.id, { role: 'tutor', text: `好的，我们来学习「${topic}」。先告诉我：你对这个主题目前了解多少？有没有具体的困惑点？`, move: 'diagnose', badge: '诊断定位' });
    render();
    if (material) callLlmTurn(sess, '（学生挂载了材料，请基于材料开始诊断）');
  }

  function handleStudentReply(sess, text, matchedQR) {
    store.addMessage(sess.id, { role: 'user', text });
    const script = getScriptById(sess.scriptId);
    const stage = script?.stages[sess.currentStageIndex];
    if (!stage) return;

    if (matchedQR && matchedQR.correct) {
      store.completeGoals(sess.id, stage.onCorrect.completeGoals);
      const okText = script.feynman ? '听懂了！老师讲得明白！' : '正确！';
      store.addMessage(sess.id, { role: 'tutor', text: okText + (stage.onCorrect.nextStage === 'done' ? (script.feynman ? ' 我能完整复述了！' : ' 全部目标达成！') : ''), move: 'confirm', badge: '阶段确认' });
      if (stage.onCorrect.nextStage === 'done') {
        store.advanceStage(sess.id);
      } else {
        store.advanceStage(sess.id);
        const next = script.stages[sess.currentStageIndex];
        if (next) {
          setTimeout(() => {
            store.addMessage(sess.id, { role: 'tutor', text: next.tutorText, move: next.move, badge: next.badge });
            render();
          }, 400);
        }
      }
    } else {
      store.incrementStuck(sess.id);
      const wrongReply = stage.onWrong;
      store.addMessage(sess.id, {
        role: 'tutor', text: wrongReply.reply,
        move: wrongReply.move, badge: wrongReply.badge,
        citationRefs: wrongReply.citationRefs || [],
      });
      if (sess.stuckCount >= 2 && stage.hints.length) {
        store.addMessage(sess.id, { role: 'tutor', text: '结构化思路拆解：\n' + stage.hints.join('\n'), move: 'hint', badge: '阶梯提示' });
      }
    }
    render();
  }

  function handleFreeInput(sess, text) {
    if (streamCtrl) stopStream('已打断');   // 先留档半截回复，再记录新插话，保证时间顺序
    store.addMessage(sess.id, { role: 'user', text });
    const script = sess.scriptId ? getScriptById(sess.scriptId) : null;
    if (script) {
      const stage = script.stages[sess.currentStageIndex];
      if (stage) {
        const matched = matchReply(stage, text);
        if (matched) { handleStudentReply(sess, text, matched); return; }
        store.incrementStuck(sess.id);
        store.addMessage(sess.id, { role: 'tutor', text: stage.onWrong.reply, move: 'rectify', badge: '误解纠偏', citationRefs: stage.onWrong.citationRefs || [] });
        render();
        return;
      }
    }
    callLlmTurn(sess, text);
  }

  function startFeynmanFree() {
    const topicEl = rootEl.querySelector('[data-field="feynman-topic"]');
    const topic = topicEl?.value?.trim() || '';
    if (!topic) { topicEl?.focus(); return; }
    const llmConfig = hooks.getLlmConfig?.();
    if (!llmConfig) {
      const status = rootEl.querySelector('[data-feynman-status]');
      if (status) {
        status.hidden = false;
        status.textContent = '尚未配置模型，已保留你填写的主题。可点右上角「模型与工具设置」配置模型，或先选择上方内置费曼演练剧本。';
      }
      topicEl?.focus();
      return;
    }
    const selPages = selectedPdfPages();
    const context = selPages.map(p => p.text).join('\n\n');
    const material = selPages.length ? `（课件《${pdfState.name}》第 ${pdfState.from}–${pdfState.to} 页已挂载为参考依据 [P1]…[P${selPages.length}]）` : '';
    const sess = store.createSession({ title: `费曼讲解：${topic}`, topic, feynman: true, material, context, courseName: '' });
    store.setGoals(sess.id, [
      { id: 'fd1', label: '直觉易懂：外行能听懂' },
      { id: 'fd2', label: '逻辑闭环：推导不跳步' },
      { id: 'fd3', label: '边界严谨：条件与反例' },
      { id: 'fd4', label: '举例恰当：可验证例子' },
    ]);
    store.addMessage(sess.id, {
      role: 'tutor',
      text: `老师好！我是爱抠细节的零基础学生。今天请您给我讲懂「${topic}」。\n\n请您先用大白话讲讲：它到底在说什么事？我会随时追问听不懂的地方——黑话、跳步、漏掉的条件我都不放过。`,
      move: 'probe', badge: '零基础追问',
    });
    render();
  }

  async function callLlmTurn(sess, userText) {
    const draftImg = safeDraftImage(sess.draftImage);
    const llmConfig = (draftImg ? hooks.getLlmConfig?.('vision') : null) || hooks.getLlmConfig?.();
    if (!llmConfig) return;
    if (streamCtrl) stopStream('已打断');   // 中途插话：半截回复留档后立即发起新一轮
    const ctrl = new AbortController();
    streamCtrl = ctrl;
    streamSess = sess;
    llmBusy = true;
    streamText = '';
    pausedBuf = '';
    streamPaused = false;
    render();
    try {
      const st = store.getState();
      const res = await fetch('/api/tutor/turn/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          messages: sess.messages.map(m => ({ role: m.role === 'tutor' ? 'assistant' : 'user', content: m.text })),
          userText,
          topic: sess.topic,
          material: sess.material,
          hiddenAnswer: sess.hiddenAnswer,
          context: sess.context,
          draftImage: draftImg || undefined,
          goals: sess.goals,
          completedGoalIds: sess.completedGoalIds,
          teachingStyle: st.teachingStyle,
          guardNoSpoiler: st.guardNoSpoiler,
          stuckCount: sess.stuckCount,
          mode: sess.feynman ? 'feynman' : 'tutor',
          llmConfig,
        }),
      });
      const ctype = res.headers.get('content-type') || '';
      if (!res.ok || ctype.includes('application/json')) {
        const data = await readResponseJson(res, '模型服务未返回有效 JSON 错误信息。');
        throw responseError(res, data, '模型服务返回了异常响应，请重试。');
      }
      const done = await readSse(res.body, evt => {
        if (evt.event === 'delta') {
          if (streamPaused) {
            pausedBuf += evt.data.text || '';
          } else {
            streamText += evt.data.text || '';
            paintStream();
          }
        } else if (evt.event === 'error') {
          throw new Error(evt.data.error || '流式响应中断');
        }
      });
      if (ctrl.signal.aborted) return;
      if (!done || typeof done.reply !== 'string' || !done.reply.trim()) {
        throw new Error(done
          ? '流式响应完成事件中的回复为空，请重试。'
          : '流式响应缺少完成事件，回复可能未完成，请重试。');
      }
      if (pausedBuf) { streamText += pausedBuf; pausedBuf = ''; }
      streamPaused = false;
      const data = done;
      const feynmanScore = sanitizeScorecard(data.feynmanScore);
      store.addMessage(sess.id, {
        role: 'tutor', text: data.reply,
        move: data.pedagogicalMove || 'probe',
        badge: sess.feynman ? 'AI 学生' : (MOVE_LABELS[data.pedagogicalMove] || ''),
        citationRefs: Array.isArray(data.citationRefs) ? data.citationRefs : [],
        scorecard: feynmanScore,
        usage: data.usage || null,
      });
      if (Array.isArray(data.completedGoalIds) && data.completedGoalIds.length) store.completeGoals(sess.id, data.completedGoalIds);
      if (feynmanScore) store.updateSession(sess.id, { feynmanScore });
      if (Array.isArray(data.suggestedReplies) && data.suggestedReplies.length) sess._suggestedReplies = data.suggestedReplies;
    } catch (e) {
      pausedBuf = '';
      streamPaused = false;
      if (ctrl.signal.aborted) return;   // 手动停止 / 插话打断：半截内容已由 stopStream 留档
      const reason = e?.name === 'AbortError'
        ? '模型请求超时，请重试。'
        : !e?.message || e.message === 'Failed to fetch'
          ? '无法连接模型服务，请检查网络后重试。'
          : String(e.message).slice(0, 300);
      store.addMessage(sess.id, { role: 'tutor', text: `提示：${reason}`, move: 'hint', badge: '提示' });
    } finally {
      if (streamCtrl === ctrl) {
        streamCtrl = null;
        streamSess = null;
        llmBusy = false;
        streamText = '';
        render();
      }
    }
  }

  function paintStream() {
    const el = rootEl.querySelector('.tutor-stream-body');
    if (!el) { render(); return; }
    const fragment = document.createRange().createContextualFragment(renderRichText(streamText));
    const caret = document.createElement('span');
    caret.className = 'tutor-caret';
    caret.textContent = '▍';
    el.replaceChildren(fragment, caret);
    scrollChat();
  }

  async function readSse(stream, onEvent) {
    const reader = stream.getReader();
    const dec = new TextDecoder();
    let buf = '', done = null;
    for (;;) {
      const { value, done: fin } = await reader.read();
      if (fin) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let event = 'message', data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (!data) continue;
        let parsed;
        try { parsed = JSON.parse(data); } catch { continue; }
        if (event === 'done') done = parsed;
        else onEvent({ event, data: parsed });
      }
    }
    return done;
  }

  function sanitizeScorecard(sc) {
    if (!sc || !Array.isArray(sc.dimensions) || !sc.dimensions.length) return null;
    return {
      title: String(sc.title || '费曼清晰度评分卡').slice(0, 120),
      dimensions: sc.dimensions.slice(0, 6).map(d => ({
        key: String(d.key || '').slice(0, 20),
        label: String(d.label || '').slice(0, 40),
        stars: Math.max(1, Math.min(5, Math.round(Number(d.stars) || 1))),
        advice: String(d.advice || '').slice(0, 400),
      })),
      summary: String(sc.summary || '').slice(0, 400),
    };
  }

  function saveFeynmanCard(sess) {
    const sc = sess?.feynmanScore;
    if (!sc) return;
    const back = sc.dimensions.map(d => `${d.label} ${'★'.repeat(d.stars)}${'☆'.repeat(5 - d.stars)}：${d.advice}`).join('\n')
      + (sc.summary ? `\n\n总评：${sc.summary}` : '');
    const card = {
      title: sc.title || `费曼讲解：${sess.topic}`,
      front: `费曼讲解「${sess.topic || sess.title}」：直觉、逻辑、边界、举例四维是否讲清？`,
      back,
      tags: ['费曼学习法', sess.topic].filter(Boolean),
      courseName: sess.courseName || '',
      sessionId: sess.id,
      savedAt: Date.now(),
    };
    if (hooks.onSaveReviewCard) {
      hooks.onSaveReviewCard(card);
      store.addMessage(sess.id, { role: 'tutor', text: '费曼评分卡已保存到统一复习卡库！', move: 'confirm', badge: '阶段确认' });
    } else {
      const cards = JSON.parse(localStorage.getItem('tutor-review-cards') || '[]');
      cards.push(card);
      localStorage.setItem('tutor-review-cards', JSON.stringify(cards));
      store.addMessage(sess.id, { role: 'tutor', text: '费曼评分卡已保存到本地！（接入主工作台后将同步到统一复习卡库）', move: 'confirm', badge: '阶段确认' });
    }
    render();
  }

  function giveHint(sess) {
    const script = sess.scriptId ? getScriptById(sess.scriptId) : null;
    const stage = script?.stages[sess.currentStageIndex];
    if (stage?.hints) {
      store.incrementHint(sess.id);
      const level = Math.min(sess.hintLevel, stage.hints.length);
      const hintText = stage.hints.slice(0, level).join('\n');
      store.addMessage(sess.id, { role: 'tutor', text: hintText, move: 'hint', badge: '阶梯提示' });
    } else {
      store.addMessage(sess.id, { role: 'tutor', text: '试着把问题拆成更小的子问题：第一步你需要确认什么？', move: 'hint', badge: '阶梯提示' });
    }
    render();
  }

  function requestAnalogy(sess) {
    const script = sess.scriptId ? getScriptById(sess.scriptId) : null;
    const stage = script?.stages[sess.currentStageIndex];
    const analogies = {
      'math-limit': '想象两辆车赛跑：底数"趋1"是一辆快到终点的车，指数"趋∞"是无限加速。谁先到？取对数就像把赛道拉直，让速度差变成距离差来比较。',
      'research-control': '班级平均分提高 ≠ 每个同学都进步了。就像"中国人均收入增长"不代表你工资涨了——群体统计和个体体验是两回事。',
      'english-vocab': 'adapt 像变色龙调整自己适应环境；adopt 像领养一个孩子（接受外物）；adept 像老师傅手艺熟练（形容词）。',
    };
    const text = analogies[sess.scriptId] || '试着用生活中熟悉的场景来类比这个概念：什么现象和它有相似的结构？';
    store.addMessage(sess.id, { role: 'tutor', text: '类比视角：\n' + text, move: 'probe', badge: '启发追问' });
    render();
  }

  function requestRephrase(sess) {
    store.addMessage(sess.id, { role: 'tutor', text: '请用你自己的话复述目前学到的核心要点（一两句话即可）。我来检验你的理解是否到位。', move: 'probe', badge: '启发追问' });
    render();
  }

  function generateReviewCard(sess) {
    const script = sess.scriptId ? getScriptById(sess.scriptId) : null;
    const rc = script?.reviewCard;
    if (rc) {
      store.addMessage(sess.id, { role: 'tutor', text: `复习卡已生成：\n**${rc.title}**\n\nQ: ${rc.front}\n\nA: ${rc.back}`, move: 'summarize', badge: '总结归纳' });
    } else {
      store.addMessage(sess.id, { role: 'tutor', text: '请告诉我你想把哪些要点存入复习卡，我帮你整理成 Q&A 格式。', move: 'summarize', badge: '总结归纳' });
    }
    render();
  }

  function saveReviewCard(sess) {
    const script = sess.scriptId ? getScriptById(sess.scriptId) : null;
    const rc = script?.reviewCard;
    const card = rc ? { ...rc, courseName: sess.courseName, sessionId: sess.id, savedAt: Date.now() }
      : { title: sess.title, front: sess.topic, back: sess.messages.filter(m => m.role === 'tutor').map(m => m.text).join('\n').slice(0, 500), tags: [sess.courseName], courseName: sess.courseName, sessionId: sess.id, savedAt: Date.now() };
    if (hooks.onSaveReviewCard) {
      hooks.onSaveReviewCard(card);
      store.addMessage(sess.id, { role: 'tutor', text: '复习卡已保存到统一复习卡库！', move: 'confirm', badge: '阶段确认' });
    } else {
      const cards = JSON.parse(localStorage.getItem('tutor-review-cards') || '[]');
      cards.push(card);
      localStorage.setItem('tutor-review-cards', JSON.stringify(cards));
      store.addMessage(sess.id, { role: 'tutor', text: '复习卡已保存到本地！（接入主工作台后将同步到统一复习卡库）', move: 'confirm', badge: '阶段确认' });
    }
    render();
  }

  function restartScript(sess) {
    if (!sess.scriptId) return;
    store.deleteSession(sess.id);
    startScript(sess.scriptId);
  }

  function openWithContext(payload) {
    const { sourceModule, title, topic, material, question, hiddenAnswer, courseName, context, draftImage, goals, openMindmap, courseNote, sessionId } = payload;
    const cleanDraft = safeDraftImage(draftImage) || '';
    const existing = sessionId ? store.getState().sessions.find(item => item.id === sessionId && item.courseNote) : null;
    const sess = existing || store.createSession({ sourceModule, title: title || topic || '跨模块引导', topic, material, question, hiddenAnswer, courseName, context, draftImage: cleanDraft, courseNote });
    if (existing) store.setActiveSession(existing.id);
    const customGoals = Array.isArray(goals)
      ? goals.map((goal, index) => ({ id: `xg${index + 1}`, label: String(goal || '').trim() })).filter(goal => goal.label).slice(0, 8)
      : [];
    if (!existing) store.setGoals(sess.id, customGoals.length ? customGoals : [
      { id: 'xg1', label: '定位错误根因' },
      { id: 'xg2', label: '理解正确思路' },
      { id: 'xg3', label: '独立复述解法' },
    ]);
    if (courseNote) {
      studio.mindmap = false;
      if (window.matchMedia('(max-width: 760px)').matches) leftOpen = false;
    } else if (openMindmap === true) studio.mindmap = true;
    const llmConfig = (cleanDraft ? hooks.getLlmConfig?.('vision') : null) || hooks.getLlmConfig?.();
    const openingText = cleanDraft
      ? (question ? `已载入本题与你的手写草稿：\n\n${question}` : '已载入你的手写草稿。') + (llmConfig ? '' : '\n\n请在右上角设置中配置支持识图的多模态模型，即可直读手写步骤。')
      : question
        ? `我收到了来自「${sourceModule || '其他模块'}」的一道题目：\n\n${question}\n\n先别急着看答案——请先告诉我你的第一步思路是什么？`
        : `来自「${sourceModule || '其他模块'}」的学习任务：${topic || title}。你对这个内容目前有什么困惑？`;
    if (!existing) store.addMessage(sess.id, { role: 'tutor', text: openingText, move: 'diagnose', badge: cleanDraft ? '题目与草稿' : '诊断定位' });
    store.setMode('free');
    render();
    // 只有携带手写草稿时才自动发起视觉首轮诊断；纯题目模式等待学生先说出自己思路，不抢问下一题！
    if (llmConfig && cleanDraft) {
      callLlmTurn(sess, '请直接查看我附带的手写草稿纸图片，结合题干逐行辨认我目前已写的推导步骤：先肯定写对的部分，再精准追问我出错或卡住的那一步（不要直接给最终答案）。');
    }
  }

  function renderMath() {
    if (window.katex && window.renderMathInElement) {
      const msgEl = rootEl.querySelector('#tutor-messages');
      if (msgEl) {
        try {
          window.renderMathInElement(msgEl, {
            delimiters: [
              { left: '$$', right: '$$', display: true },
              { left: '\\[', right: '\\]', display: true },
              { left: '$', right: '$', display: false },
              { left: '\\(', right: '\\)', display: false },
            ],
            throwOnError: false,
            strict: 'ignore',
            trust: false,
          });
          msgEl.querySelectorAll('.katex-display').forEach(formula => { formula.scrollLeft = 0; });
        } catch { /* Keep the escaped source readable when math rendering fails. */ }
      }
    }
  }

  function scrollChat() {
    const el = rootEl.querySelector('#tutor-messages');
    if (el) el.scrollTop = el.scrollHeight;
  }

  function renderRichText(text) {
    const source = String(text || '');
    const math = [];
    let prefix = '\uE000TUTORMATH';
    while (source.includes(prefix)) prefix += '\uE000';
    let html = source.replace(/\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$|(?<![\\$])\$(?!\$)(?:\\[\s\S]|[^$\\\n])+?(?<!\\)\$(?!\$)/g, match => {
      const token = `${prefix}${math.length}\uE001`;
      math.push(escHtml(match));
      return token;
    });
    html = escHtml(html);
    html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/\n/g, '<br>');
    html = html.replace(/\[P(\d+)\]/g, '<span class="tutor-cite-inline">[P$1]</span>');
    return html.replace(new RegExp(`${prefix}(\\d+)\uE001`, 'g'), (_, index) => math[Number(index)]);
  }

  function parseContext(text) {
    if (!text) return [];
    return text.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  }

  function escHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  const PNG_DATA_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
  function safeDraftImage(s) {
    return typeof s === 'string' && s.length <= 4_200_000 && PNG_DATA_RE.test(s) ? s : null;
  }

  function openLightbox(src) {
    if (!safeDraftImage(src)) return;
    const ov = document.createElement('div');
    ov.className = 'tutor-lightbox';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-label', '草稿快照放大');
    const img = document.createElement('img');
    img.src = src;
    img.alt = '草稿快照放大';
    const tip = document.createElement('span');
    tip.className = 'tutor-lightbox-tip';
    tip.textContent = '点击任意处或按 Esc 关闭';
    ov.append(img, tip);
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    ov.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    rootEl.append(ov);
  }

  store.subscribe(() => {});
  render();

  return { openWithContext, refresh: render };
}