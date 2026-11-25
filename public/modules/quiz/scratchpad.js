/**
 * scratchpad.js — 循证刷题 · 迷你希沃白板草稿纸（独立 ES Module）
 *
 * 面向平板 / iPad / 触控笔：Pointer Events + 二次贝塞尔平滑 + 压感线宽 + 防手掌误触。
 * 笔画以轻量矢量数组按题目 uid 持久化到 localStorage（键：evidenceQuiz.scratchpad.v1），
 * 最近 40 题 LRU + 总容量保护，切题自动加载对应草稿，互不串页。
 *
 * 形态：34px 极简顶栏 + 超大净空画布 + 底部悬浮胶囊坞（工具轻浮面板）；
 * 矢量整笔擦除（可撤销）/ 箭头图形 / 漫游手掌平移缩放 / 激光笔临时光轨 / 一键全屏白板。
 *
 * 用法：
 *   import { mountScratchpad } from './scratchpad.js';
 *   const pad = mountScratchpad({ onChange(info) {} });
 *   pad.setQuestion(uid, label);  pad.toggle();  pad.pageCount(uid);  pad.destroy();
 *
 * 样式严格限定在 .qz-pad 命名空间（scratchpad.css），深/浅色跟随 body.light。
 */

const STORE_KEY = 'evidenceQuiz.scratchpad.v1';
const MAX_ITEMS = 40;               // 最近 40 题 LRU
const MAX_CHARS = 2_000_000;        // 序列化容量保护（约 2MB）
const LOGICAL_W = 1000;             // 笔画统一存储的逻辑坐标宽度，跨尺寸等比还原
const SIZES = [2.4, 4.2, 7];        // 细 / 中 / 粗（逻辑像素）
const COLORS = ['ink', 'blue', 'red', 'hl'];
const PATTERNS = ['blank', 'grid', 'lines', 'axes'];
const LAYOUTS = ['side', 'bottom', 'float'];
const SHAPES = ['free', 'line', 'arrow', 'rect', 'ellipse'];
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const LASER_FADE_MS = 1600;         // 激光笔光轨松手后渐隐时长

function ensurePadCss() {
  if (document.querySelector('link[data-qz-pad-css]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('scratchpad.css', import.meta.url).href;
  link.dataset.qzPadCss = '1';
  document.head.append(link);
}

function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}

const isLight = () => document.body.classList.contains('light');

function resolveColor(token) {
  const light = isLight();
  switch (token) {
    case 'blue': return light ? '#2456c4' : '#6ea8fe';
    case 'red': return light ? '#cf3a30' : '#ff6b6b';
    case 'hl': return light ? '#f2c518' : '#ffd83d';
    default: return light ? '#262a20' : '#e9eae3';   // ink：黑/白自适应主色
  }
}

function paperColor() { return isLight() ? '#fcfbf3' : '#101510'; }
function patternColor() { return isLight() ? 'rgba(96, 112, 70, .18)' : 'rgba(160, 190, 140, .12)'; }
function axisColor() { return isLight() ? 'rgba(96, 112, 70, .55)' : 'rgba(160, 190, 140, .5)'; }

/* ---------- 持久化（LRU + 容量保护） ---------- */
function loadData() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return { v: 1, prefs: {}, items: {} };
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object' || !d.items) throw new Error('bad shape');
    return { v: 1, prefs: d.prefs || {}, items: d.items || {} };
  } catch {
    return { v: 1, prefs: {}, items: {} };
  }
}

function cleanSizes(s) {
  const out = {};
  if (s && typeof s === 'object') {
    if (Number.isFinite(s.bottom?.h)) out.bottom = { h: s.bottom.h };
    if (Number.isFinite(s.side?.w)) out.side = { w: s.side.w };
    if (Number.isFinite(s.float?.w) && Number.isFinite(s.float?.h)) out.float = { w: s.float.w, h: s.float.h };
  }
  return out;
}

export function mountScratchpad(hooks = {}) {
  ensurePadCss();
  const data = loadData();
  const prefs = {
    color: COLORS.includes(data.prefs.color) ? data.prefs.color : 'ink',
    size: [0, 1, 2].includes(data.prefs.size) ? data.prefs.size : 1,
    eraser: false,
    penOnly: data.prefs.penOnly !== false,
    pattern: PATTERNS.includes(data.prefs.pattern) ? data.prefs.pattern : 'grid',
    layout: LAYOUTS.includes(data.prefs.layout) ? data.prefs.layout : 'side',
    shape: SHAPES.includes(data.prefs.shape) ? data.prefs.shape : 'free',
    sizes: cleanSizes(data.prefs.sizes)
  };

  /* ---------- 运行状态 ---------- */
  const R = {
    uid: null, label: '', page: 0,
    open: false, min: false, fullscreen: false,
    pan: false, laser: false,
    undo: [], redo: [],
    stroke: null, pointerId: null,
    erase: null, panDrag: null, laserStroke: null,
    floatPos: null, saveTimer: null,
    zoom: 1
  };

  const item = (uid = R.uid, create = false) => {
    if (!uid) return null;
    let it = data.items[uid];
    if (!it && create) {
      it = data.items[uid] = { t: Date.now(), i: 0, p: [{ s: [] }] };
    }
    if (it && (!Array.isArray(it.p) || !it.p.length)) it.p = [{ s: [] }];
    return it || null;
  };
  const pages = () => item()?.p || [{ s: [] }];
  const pageObj = () => {
    const p = pages();
    R.page = Math.min(Math.max(R.page, 0), p.length - 1);
    return p[R.page];
  };
  const contentPages = uid => {
    const it = item(uid);
    return it ? it.p.filter(pg => pg.s && pg.s.length).length : 0;
  };

  /** 草稿摘要：页数 / 有笔迹页数 / 各页笔画数，供跨模块联动（不含答案） */
  function summary(uid = R.uid) {
    const it = item(uid);
    if (!it) return { pages: 0, contentPages: 0, strokes: [] };
    const strokes = it.p.map(pg => (pg.s || []).length);
    return { pages: it.p.length, contentPages: strokes.filter(n => n > 0).length, strokes };
  }

  function emitChange() {
    if (typeof hooks.onChange === 'function') {
      try { hooks.onChange({ uid: R.uid, pages: contentPages(R.uid) }); } catch { /* 宿主回调异常不阻断书写 */ }
    }
  }

  function persistNow() {
    clearTimeout(R.saveTimer); R.saveTimer = null;
    data.prefs = { color: prefs.color, size: prefs.size, penOnly: prefs.penOnly, pattern: prefs.pattern, layout: prefs.layout, shape: prefs.shape, sizes: prefs.sizes };
    const entries = Object.entries(data.items).sort((a, b) => (b[1].t || 0) - (a[1].t || 0));
    for (const [uid] of entries.slice(MAX_ITEMS)) delete data.items[uid];
    let json = JSON.stringify(data);
    while (json.length > MAX_CHARS) {
      const rest = Object.entries(data.items).sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
      if (rest.length <= 1) break;
      delete data.items[rest[0][0]];
      json = JSON.stringify(data);
    }
    try {
      localStorage.setItem(STORE_KEY, json);
    } catch {
      // 存储配额不足：逐题淘汰最旧草稿后重试
      const rest = Object.entries(data.items).sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
      for (const [uid] of rest) {
        if (uid === R.uid) continue;
        delete data.items[uid];
        try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); return; } catch { /* 继续淘汰 */ }
      }
    }
  }
  const scheduleSave = () => { clearTimeout(R.saveTimer); R.saveTimer = setTimeout(persistNow, 350); };

  /* ---------- DOM 骨架：34px 顶栏 ---------- */
  const qlabel = h('span', { class: 'qz-pad-qlabel', text: '未选题' });
  const layoutBtns = LAYOUTS.map(l => h('button', {
    class: 'qz-pad-seg-btn', 'data-l': l,
    title: l === 'side' ? '右侧分屏（窄屏自动变为底部抽屉）' : l === 'bottom' ? '底部抽屉分屏' : '半透明浮层，可拖动、可最小化',
    text: l === 'side' ? '⫿ 侧栏' : l === 'bottom' ? '⬒ 底部' : '❐ 浮层',
    onclick: () => setLayout(l)
  }));
  const btnFullscreen = h('button', {
    class: 'qz-pad-fullscreen', title: '一键全屏白板（F），Esc 还原原布局',
    onclick: () => setFullscreen(!R.fullscreen)
  }, '⛶ 全屏');
  const btnMin = h('button', { class: 'qz-pad-icon', title: '最小化为悬浮笔', onclick: () => setMin(true) }, '—');
  const btnClose = h('button', { class: 'qz-pad-icon', title: '收起草稿纸（D）', onclick: () => setOpen(false) }, '✕');
  const head = h('div', { class: 'qz-pad-head' },
    h('span', { class: 'qz-pad-title' }, '✎ 草稿纸'), qlabel,
    h('span', { class: 'qz-pad-sp' }),
    h('div', { class: 'qz-pad-seg', role: 'group', 'aria-label': '布局切换' }, ...layoutBtns),
    btnFullscreen, btnMin, btnClose);

  /* ---------- 工具（收纳进胶囊坞 + 轻浮面板） ---------- */
  const swatches = COLORS.map(c => h('button', {
    class: 'qz-pad-swatch c-' + c, 'data-c': c,
    title: c === 'ink' ? '主色墨迹（深/浅色自适应）' : c === 'blue' ? '蓝色笔' : c === 'red' ? '红色笔' : '荧光黄高亮笔',
    'aria-label': c === 'ink' ? '主色墨迹' : c === 'blue' ? '蓝色笔' : c === 'red' ? '红色笔' : '荧光高亮笔',
    onclick: () => { prefs.color = c; prefs.eraser = false; R.pan = R.laser = false; syncTools(); scheduleSave(); }
  }));
  const sizeBtns = SIZES.map((_, i) => h('button', {
    class: 'qz-pad-size', 'data-s': String(i),
    title: ['细笔', '中笔', '粗笔'][i],
    onclick: () => { prefs.size = i; prefs.eraser = false; R.pan = R.laser = false; syncTools(); scheduleSave(); }
  }, h('i')));
  const btnPenOnly = h('button', { class: 'qz-pad-tool toggle', title: '开启后忽略手指触摸，仅响应手写笔与鼠标，防止手掌误触', onclick: () => { prefs.penOnly = !prefs.penOnly; syncTools(); scheduleSave(); } }, '✍ 仅手写笔');
  const shapeBtns = [
    ['free', '✎ 手绘', '自由手绘（压感平滑笔迹）'],
    ['line', '╱ 直线', '直线：拖动实时预览，松手落笔'],
    ['arrow', '↗ 箭头', '带箭头直线：适合推导流程与受力分析'],
    ['rect', '▭ 矩形', '矩形：拖动实时预览，松手落笔'],
    ['ellipse', '◯ 椭圆', '椭圆：拖动实时预览，松手落笔'],
  ].map(([s, label, title]) => h('button', {
    class: 'qz-pad-tool shape', 'data-shape': s, title,
    onclick: () => { prefs.shape = s; prefs.eraser = false; R.pan = R.laser = false; closePopover(); syncTools(); scheduleSave(); }
  }, label));
  const btnZoomOut = h('button', { class: 'qz-pad-zoom-btn', title: '缩小画布显示（50%–200%）', 'aria-label': '缩小画布', onclick: () => stepZoom(-1) }, '−');
  const zoomLabel = h('button', { class: 'qz-pad-zoom-label', title: '点击复位 100%', 'aria-label': '画布缩放比例，点击复位 100%', onclick: () => setZoom(1) }, '100%');
  const btnZoomIn = h('button', { class: 'qz-pad-zoom-btn', title: '放大画布显示（50%–200%）', 'aria-label': '放大画布', onclick: () => stepZoom(1) }, '＋');
  const selPattern = h('select', { class: 'qz-pad-select', title: '纸张底纹', 'aria-label': '纸张底纹', onchange: () => { prefs.pattern = selPattern.value; syncPaper(); scheduleSave(); } },
    h('option', { value: 'blank', text: '空白纸' }),
    h('option', { value: 'grid', text: '演算方格' }),
    h('option', { value: 'lines', text: '横线纸' }),
    h('option', { value: 'axes', text: '坐标系' }));
  const btnExport = h('button', { class: 'qz-pad-tool', title: '导出当前页为 PNG 图片', onclick: exportPng }, '⤓ PNG');
  const btnUndo = h('button', { class: 'qz-pad-tool', title: '撤销上一笔', onclick: undo }, '↺ 撤销');
  const btnRedo = h('button', { class: 'qz-pad-tool', title: '重做', onclick: redo }, '↻ 重做');
  const btnCheck = h('button', {
    class: 'qz-pad-tool check',
    title: '多模态视觉 AI 批改当前草稿页：指出卡在哪一步、哪里易错，给不泄题的下一步启发',
    onclick: () => checkDraft()
  }, '🔍 AI 查草稿');
  const btnLearn = h('button', {
    class: 'qz-pad-tool learn',
    title: '把当前题干 + 草稿页 PNG 缩略图带入「辅助学习」引导追问（不含答案与解析）',
    onclick: () => {
      if (!R.uid || typeof hooks.onLearnWithDraft !== 'function') return;
      hooks.onLearnWithDraft({ uid: R.uid, label: R.label, summary: summary(R.uid), imageDataUrl: pageImage() || pageThumb() });
    }
  },
    h('span', { class: 'lbl-full', text: '◈ 带本题与草稿去辅助学习' }),
    h('span', { class: 'lbl-short', text: '◈ 带去辅助学习' }));

  const btnPrevPg = h('button', { class: 'qz-pad-pg-nav', title: '上一页', onclick: () => gotoPage(R.page - 1) }, '‹');
  const pgLabel = h('span', { class: 'qz-pad-pg-label', text: '1 / 1' });
  const btnNextPg = h('button', { class: 'qz-pad-pg-nav', title: '下一页', onclick: () => gotoPage(R.page + 1) }, '›');
  const btnAddPg = h('button', { class: 'qz-pad-pg-nav add', title: '新建一页草稿', onclick: addPage }, '＋');
  const btnDelPg = h('button', { class: 'qz-pad-tool danger', title: '删除当前页', onclick: e => armConfirm(e.currentTarget, '确认删除?', deletePage) }, '✕ 删除页');
  const btnClearPg = h('button', { class: 'qz-pad-tool danger', title: '清空当前页全部笔画（可撤销）', onclick: e => armConfirm(e.currentTarget, '确认清空?', clearPage) }, '⌫ 清空页');

  /* 胶囊坞主排：高频工具一键直达 */
  const btnPen = h('button', { class: 'qz-pad-tool dock-main', 'data-tool': 'pen', title: '书写笔：4 色 / 3 档粗细 / 仅手写笔防误触', onclick: () => selectTool('pen') }, '✎ 笔');
  const btnShapes = h('button', { class: 'qz-pad-tool dock-main', 'data-tool': 'shapes', title: '图形：手绘 / 直线 / 箭头 / 矩形 / 椭圆', onclick: () => selectTool('shapes') }, '◧ 图形');
  const btnEraser = h('button', { class: 'qz-pad-tool dock-main', 'data-tool': 'eraser', title: '橡皮：矢量整笔擦除（划过即整笔移除，可撤销）', onclick: () => selectTool('eraser') }, '⌫ 橡皮');
  const btnPan = h('button', { class: 'qz-pad-tool dock-main', 'data-tool': 'pan', title: '漫游手掌：按住画布拖动平移视野，滚轮缩放', onclick: () => selectTool('pan') }, '✋ 漫游');
  const btnLaser = h('button', { class: 'qz-pad-tool dock-main', 'data-tool': 'laser', title: '激光笔：演示用临时光轨，松手后自动渐隐，不留笔迹', onclick: () => selectTool('laser') }, '⚡ 激光');
  const btnPaper = h('button', { class: 'qz-pad-tool dock-main', 'data-tool': 'paper', title: '纸张底纹 / PNG 导出 / 删除页', onclick: () => selectTool('paper') }, '▦ 纸张');
  const dockSep = () => h('span', { class: 'qz-pad-dock-sep', 'aria-hidden': 'true' });
  /* 双排分组：窄面板（侧栏 / 浮层 / 手机）时上排绘图工具、下排翻页 / 纸张 / AI / 带去辅助学习，
     两组各自居中换行，「AI 查草稿」与「带去辅助学习」永远完整可见可点，绝不裁切 */
  const dockRowTools = h('div', { class: 'qz-pad-dock-row', 'data-row': 'tools' },
    btnPen, btnShapes, btnEraser, btnPan, btnLaser,
    dockSep(),
    btnUndo, btnRedo);
  const dockRowActions = h('div', { class: 'qz-pad-dock-row', 'data-row': 'actions' },
    btnPrevPg, pgLabel, btnNextPg, btnAddPg,
    dockSep(),
    btnPaper,
    dockSep(),
    btnCheck, btnLearn);
  const dock = h('div', { class: 'qz-pad-dock', role: 'toolbar', 'aria-label': '白板工具胶囊坞' },
    dockRowTools, dockRowActions);

  /* 极窄屏横向滚动兜底：垂直滚轮转 scrollLeft + 边缘渐隐提示 */
  function syncDockFade() {
    const overflow = dock.scrollWidth > dock.clientWidth + 1;
    dock.classList.toggle('fade-l', overflow && dock.scrollLeft > 2);
    dock.classList.toggle('fade-r', overflow && dock.scrollLeft < dock.scrollWidth - dock.clientWidth - 2);
    popover.style.bottom = (dock.offsetHeight + 22) + 'px';   // 双排胶囊坞时轻浮面板同步上移
  }
  dock.addEventListener('wheel', e => {
    if (dock.scrollWidth <= dock.clientWidth + 1) return;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    dock.scrollLeft += e.deltaY;
  }, { passive: false });
  dock.addEventListener('scroll', syncDockFade, { passive: true });

  /* 轻浮面板：点击工具向上弹出，落笔 / 点外部自动收起（内容常驻 DOM，仅切换显隐） */
  const penPop = h('div', { class: 'qz-pad-pop-group', 'data-pop': 'pen' },
    h('div', { class: 'qz-pad-group' }, ...swatches),
    h('div', { class: 'qz-pad-group' }, ...sizeBtns),
    btnPenOnly);
  const shapePop = h('div', { class: 'qz-pad-pop-group', 'data-pop': 'shapes' },
    h('div', { class: 'qz-pad-group', role: 'group', 'aria-label': '绘图形状' }, ...shapeBtns));
  const eraserPop = h('div', { class: 'qz-pad-pop-group', 'data-pop': 'eraser' },
    h('p', { class: 'qz-pad-pop-note', text: '矢量整笔擦除：划过笔画任意线段即整笔移除，撤销 / 重做可恢复。' }),
    btnClearPg);
  const panPop = h('div', { class: 'qz-pad-pop-group', 'data-pop': 'pan' },
    h('div', { class: 'qz-pad-group qz-pad-zoom', role: 'group', 'aria-label': '画布缩放' }, btnZoomOut, zoomLabel, btnZoomIn),
    h('p', { class: 'qz-pad-pop-note', text: '按住画布拖动平移视野 · Ctrl+滚轮或手掌模式滚轮缩放（50%–200%）' }));
  const paperPop = h('div', { class: 'qz-pad-pop-group', 'data-pop': 'paper' },
    h('div', { class: 'qz-pad-group' }, selPattern, btnExport),
    btnDelPg);
  const popover = h('div', { class: 'qz-pad-popover', hidden: true }, penPop, shapePop, eraserPop, panPop, paperPop);
  const popGroups = [penPop, shapePop, eraserPop, panPop, paperPop];
  let popTool = null;

  function openPopover(tool) {
    popTool = tool;
    for (const g of popGroups) g.hidden = g.dataset.pop !== tool;
    popover.hidden = false;
  }
  function closePopover() {
    popTool = null;
    popover.hidden = true;
  }
  function selectTool(tool) {
    if (tool === 'pen') {
      prefs.eraser = false; R.pan = R.laser = false; prefs.shape = 'free';
      popTool === 'pen' ? closePopover() : openPopover('pen');
      scheduleSave();
    } else if (tool === 'shapes') {
      popTool === 'shapes' ? closePopover() : openPopover('shapes');
    } else if (tool === 'eraser') {
      if (prefs.eraser) { prefs.eraser = false; closePopover(); }
      else { prefs.eraser = true; R.pan = R.laser = false; openPopover('eraser'); }
      scheduleSave();
    } else if (tool === 'pan') {
      R.pan = !R.pan;
      if (R.pan) { prefs.eraser = false; R.laser = false; openPopover('pan'); }
      else closePopover();
    } else if (tool === 'laser') {
      R.laser = !R.laser;
      if (R.laser) { prefs.eraser = false; R.pan = false; }
      closePopover();
    } else if (tool === 'paper') {
      popTool === 'paper' ? closePopover() : openPopover('paper');
    }
    syncTools();
  }
  const onDocDown = e => {
    if (!popover.hidden && !e.target.closest('.qz-pad-popover, .qz-pad-dock')) closePopover();
  };
  document.addEventListener('pointerdown', onDocDown);

  /* ---------- 画布区 ---------- */
  const canvas = h('canvas', { class: 'qz-pad-canvas' });
  // 底纹独立背景层：不挂在 canvas 上，避免 Chromium GPU 合成层导致切换底纹不重绘
  const bg = h('div', { class: 'qz-pad-bg', 'aria-hidden': 'true' });
  const laserCv = h('canvas', { class: 'qz-pad-laser', 'aria-hidden': 'true' });
  const hint = h('div', { class: 'qz-pad-hint' },
    h('b', { text: '✎' }),
    h('span', { text: '在此手写演算 · 支持压感与多页翻页' }),
    h('small', { text: '草稿按题号自动保存，切题 / 刷新不丢' }));
  const paper = h('div', { class: 'qz-pad-paper' }, bg, canvas, laserCv, hint);
  const zoomBadge = h('button', { class: 'qz-pad-zoom-badge', title: '点击复位 100%', 'aria-label': '画布缩放徽章，点击复位 100%', hidden: true, onclick: () => setZoom(1) }, '100%');
  const aiPanel = h('div', { class: 'qz-pad-ai', hidden: true, 'aria-live': 'polite' });

  const pill = h('button', { class: 'qz-pad-pill', title: '展开草稿纸', onclick: () => setMin(false) }, '✎ 草稿');
  const resizeN = h('div', { class: 'qz-pad-resize-n', title: '上下拖动调整草稿纸高度', 'aria-hidden': 'true' });
  const resizeW = h('div', { class: 'qz-pad-resize-w', title: '左右拖动调整草稿纸宽度', 'aria-hidden': 'true' });
  const resizeSE = h('div', { class: 'qz-pad-resize-se', title: '拖动调整草稿纸宽高', 'aria-hidden': 'true' });
  const root = h('aside', { class: 'qz-pad', 'aria-label': '手写草稿纸' },
    h('div', { class: 'qz-pad-panel' }, resizeN, resizeW, resizeSE, head, paper, aiPanel, zoomBadge, dock, popover), pill);
  document.body.append(root);

  /* ---------- 画布引擎 ---------- */
  const ctx = canvas.getContext('2d');
  const base = document.createElement('canvas');   // 已提交笔画的离屏缓存
  const bctx = base.getContext('2d');
  const lctx = laserCv.getContext('2d');
  let cssW = 0, cssH = 0, dpr = 1, scale = 1, viewScale = 1, surfW = 0, surfH = 0;

  function resize() {
    const rect = paper.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return;
    cssW = paper.clientWidth; cssH = paper.clientHeight;
    if (cssW < 4 || cssH < 4) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    viewScale = cssW / LOGICAL_W;
    scale = viewScale * R.zoom;                    // 显示缩放：逻辑坐标 → 屏幕像素
    // 缩小（50% / 75%）时纸面不收缩：网格 / 横线 / 坐标系铺满整个可见画布，
    // 右侧与下方多出的区域同样可落笔演算（逻辑书写面积随缩小倍数扩大）
    const surfaceW = Math.max(cssW, Math.round(cssW * R.zoom));
    const surfaceH = Math.max(cssH, Math.round(cssH * R.zoom));
    surfW = surfaceW; surfH = surfaceH;
    canvas.style.width = surfaceW + 'px';
    canvas.style.height = surfaceH + 'px';
    laserCv.style.width = surfaceW + 'px';
    laserCv.style.height = surfaceH + 'px';
    bg.style.width = surfaceW + 'px';
    bg.style.height = surfaceH + 'px';
    bg.style.setProperty('--pad-cell', (28 * R.zoom) + 'px');
    bg.style.setProperty('--pad-line', (32 * R.zoom) + 'px');
    const w = Math.round(surfaceW * dpr), hh = Math.round(surfaceH * dpr);
    if (canvas.width !== w || canvas.height !== hh) {
      canvas.width = w; canvas.height = hh;
      base.width = w; base.height = hh;
      laserCv.width = w; laserCv.height = hh;
    }
    rebuildBase();
    render();
    renderLaser();
    syncDockFade();
  }

  function setZoom(z) {
    R.zoom = Math.min(2, Math.max(0.5, z));
    resize(); syncTools();
  }

  function stepZoom(dir) {
    let i = 0, best = Infinity;
    ZOOM_STEPS.forEach((s, k) => { const d = Math.abs(s - R.zoom); if (d < best) { best = d; i = k; } });
    const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, i + dir))];
    setZoom(next);
  }

  function setTransform(c) { c.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0); }

  function strokeWidth(st, p) {
    if (st.t === 'eraser') return st.w * 8;
    if (st.t === 'hl') return st.w * 6;
    return Math.max(.4, st.w * (.35 + 1.3 * p));
  }

  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

  /* 标准矢量形状笔画：pts = [起点, 终点]，与手绘笔画同库持久化、可撤销重做 */
  function paintShape(c, st, alpha = 1) {
    const a = st.pts[0], b = st.pts[1];
    if (!a || !b) return;
    c.save();
    c.lineCap = 'round'; c.lineJoin = 'round';
    c.strokeStyle = resolveColor(st.c);
    c.lineWidth = Math.max(.6, st.w);
    c.globalAlpha = alpha * (st.c === 'hl' ? .48 : 1);
    c.beginPath();
    if (st.shape === 'line' || st.shape === 'arrow') {
      c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]);
      if (st.shape === 'arrow') {
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const len = Math.max(10, st.w * 3.4);
        c.moveTo(b[0], b[1]);
        c.lineTo(b[0] - len * Math.cos(ang - .46), b[1] - len * Math.sin(ang - .46));
        c.moveTo(b[0], b[1]);
        c.lineTo(b[0] - len * Math.cos(ang + .46), b[1] - len * Math.sin(ang + .46));
      }
    } else {
      const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]);
      const w = Math.abs(b[0] - a[0]), hh = Math.abs(b[1] - a[1]);
      if (st.shape === 'rect') c.rect(x, y, w, hh);
      else c.ellipse(x + w / 2, y + hh / 2, w / 2, hh / 2, 0, 0, Math.PI * 2);
    }
    c.stroke(); c.restore();
  }

  function paintStroke(c, st, from = 1, tail = false) {
    const pts = st.pts;
    if (!pts.length) return;
    if (st.t === 'shape') { paintShape(c, st, 1); return; }
    c.save();
    c.lineCap = 'round'; c.lineJoin = 'round';
    c.globalCompositeOperation = st.t === 'eraser' ? 'destination-out' : 'source-over';
    c.strokeStyle = c.fillStyle = resolveColor(st.c);
    c.globalAlpha = st.t === 'hl' ? .48 : 1;
    if (pts.length === 1) {
      c.beginPath();
      c.arc(pts[0][0], pts[0][1], strokeWidth(st, pts[0][2]) / 2, 0, Math.PI * 2);
      c.fill(); c.restore(); return;
    }
    if (st.t === 'hl' && from <= 1) {
      // 高亮笔整笔一笔画：单路径均匀半透明，避免分段叠色
      c.lineWidth = strokeWidth(st, .5);
      c.beginPath();
      c.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length - 1; i++) {
        const m = mid(pts[i], pts[i + 1]);
        c.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
      }
      const last = pts[pts.length - 1];
      c.lineTo(last[0], last[1]);
      c.stroke(); c.restore(); return;
    }
    if (from <= 1) {
      const m = mid(pts[0], pts[1]);
      c.lineWidth = strokeWidth(st, (pts[0][2] + pts[1][2]) / 2);
      c.beginPath(); c.moveTo(pts[0][0], pts[0][1]); c.lineTo(m[0], m[1]); c.stroke();
    }
    for (let i = Math.max(2, from); i < pts.length; i++) {
      const m1 = mid(pts[i - 2], pts[i - 1]), m2 = mid(pts[i - 1], pts[i]);
      c.lineWidth = strokeWidth(st, (pts[i - 1][2] + pts[i][2]) / 2);
      c.beginPath();
      c.moveTo(m1[0], m1[1]);
      c.quadraticCurveTo(pts[i - 1][0], pts[i - 1][1], m2[0], m2[1]);
      c.stroke();
    }
    if (tail && pts.length > 1) {
      const n = pts.length, m = mid(pts[n - 2], pts[n - 1]);
      c.lineWidth = strokeWidth(st, pts[n - 1][2]);
      c.beginPath(); c.moveTo(m[0], m[1]); c.lineTo(pts[n - 1][0], pts[n - 1][1]); c.stroke();
    }
    c.restore();
  }

  function rebuildBase() {
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.clearRect(0, 0, base.width, base.height);
    setTransform(bctx);
    for (const st of pageObj().s) paintStroke(bctx, st, 1, true);
  }

  function render() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(base, 0, 0);
    if (R.stroke) {
      setTransform(ctx);
      if (R.stroke.t === 'shape') paintShape(ctx, R.stroke, .55);   // 拖动中半透明实时预览
      else paintStroke(ctx, R.stroke, 1, true);
    }
    syncHint();
  }

  function syncHint() {
    hint.classList.toggle('show', !pageObj().s.length && !R.stroke);
  }

  /* ---------- 激光笔：临时光轨，松手后渐隐，不入库 ---------- */
  let laserFades = [];
  let laserRaf = 0;
  const laserColor = () => prefs.color === 'red' ? '#ff4d4d' : '#19e3ff';

  function drawLaserPath(pts, alpha, color) {
    if (!pts.length || alpha <= 0) return;
    lctx.save();
    lctx.lineCap = 'round'; lctx.lineJoin = 'round';
    lctx.strokeStyle = color;
    lctx.shadowColor = color;
    lctx.shadowBlur = 14 * dpr * scale;
    lctx.globalAlpha = alpha * .85;
    lctx.lineWidth = Math.max(2, SIZES[prefs.size] * 1.1);
    lctx.beginPath();
    lctx.moveTo(pts[0][0], pts[0][1]);
    if (pts.length === 1) lctx.lineTo(pts[0][0] + .01, pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const m = mid(pts[i], pts[i + 1]);
      lctx.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
    }
    if (pts.length > 1) { const last = pts[pts.length - 1]; lctx.lineTo(last[0], last[1]); }
    lctx.stroke();
    // 亮芯
    lctx.shadowBlur = 0;
    lctx.globalAlpha = alpha * .9;
    lctx.strokeStyle = '#ffffff';
    lctx.lineWidth = Math.max(.8, SIZES[prefs.size] * .32);
    lctx.stroke();
    lctx.restore();
  }

  function renderLaser() {
    lctx.setTransform(1, 0, 0, 1, 0, 0);
    lctx.clearRect(0, 0, laserCv.width, laserCv.height);
    setTransform(lctx);
    const now = performance.now();
    laserFades = laserFades.filter(f => now - f.born < LASER_FADE_MS);
    for (const f of laserFades) drawLaserPath(f.pts, 1 - (now - f.born) / LASER_FADE_MS, f.color);
    if (R.laserStroke) drawLaserPath(R.laserStroke.pts, 1, R.laserStroke.color);
  }

  function laserTick() {
    laserRaf = 0;
    renderLaser();
    if (laserFades.length) laserRaf = requestAnimationFrame(laserTick);
  }

  /* ---------- 矢量整笔擦除 ---------- */
  function distToSeg(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
    t = Math.min(1, Math.max(0, t));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  }

  function strokeHit(st, p, th) {
    const pts = st.pts;
    if (!pts.length) return false;
    if (st.t === 'shape') {
      const a = pts[0], b = pts[1];
      if (!a || !b) return false;
      if (st.shape === 'line' || st.shape === 'arrow') return distToSeg(p, a, b) <= th;
      const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]);
      const w = Math.abs(b[0] - a[0]), hh = Math.abs(b[1] - a[1]);
      if (st.shape === 'rect') {
        const cs = [[x, y], [x + w, y], [x + w, y + hh], [x, y + hh]];
        for (let i = 0; i < 4; i++) if (distToSeg(p, cs[i], cs[(i + 1) % 4]) <= th) return true;
        return false;
      }
      const rx = w / 2, ry = hh / 2;
      if (rx < .5 || ry < .5) return distToSeg(p, a, b) <= th;
      let prev = null;
      for (let k = 0; k <= 28; k++) {
        const t = k / 28 * Math.PI * 2;
        const q = [x + rx + rx * Math.cos(t), y + ry + ry * Math.sin(t)];
        if (prev && distToSeg(p, prev, q) <= th) return true;
        prev = q;
      }
      return false;
    }
    if (pts.length === 1) return Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) <= th + st.w;
    for (let i = 1; i < pts.length; i++) if (distToSeg(p, pts[i - 1], pts[i]) <= th) return true;
    return false;
  }

  function eraseAt(p) {
    const s = pageObj().s;
    const th = 10 / scale;   // 约 10 屏幕像素的命中阈值
    let removed = false;
    for (let i = s.length - 1; i >= 0; i--) {
      if (strokeHit(s[i], p, th)) {
        R.erase.items.push({ i, st: s[i] });
        s.splice(i, 1);
        removed = true;
      }
    }
    if (removed) { rebuildBase(); render(); syncTools(); }
  }

  /* ---------- 手写输入 ---------- */
  function logicalPoint(e) {
    const rect = canvas.getBoundingClientRect();
    const p = e.pointerType === 'pen' ? (e.pressure > 0 ? e.pressure : .5) : (e.pressure > 0 && e.pressure !== .5 ? e.pressure : .5);
    return [
      Math.round((e.clientX - rect.left) / scale * 10) / 10,
      Math.round((e.clientY - rect.top) / scale * 10) / 10,
      Math.round(p * 100) / 100
    ];
  }

  function onDown(e) {
    if (!R.uid || R.pointerId != null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (R.pan) {
      // 漫游手掌允许手指拖动（不受仅手写笔限制）
      e.preventDefault();
      R.pointerId = e.pointerId;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* 旧浏览器忽略 */ }
      R.panDrag = { x: e.clientX, y: e.clientY };
      canvas.style.cursor = 'grabbing';
      return;
    }
    if (prefs.penOnly && e.pointerType === 'touch') return;
    e.preventDefault();
    R.pointerId = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* 旧浏览器忽略 */ }
    const pt = logicalPoint(e);
    if (R.laser) {
      R.laserStroke = { pts: [pt], color: laserColor() };
      renderLaser();
      return;
    }
    if (prefs.eraser) {
      R.erase = { items: [], last: pt };
      eraseAt(pt);
      return;
    }
    const it = item(R.uid, true);
    it.t = Date.now();
    if (prefs.shape !== 'free') {
      R.stroke = { t: 'shape', shape: prefs.shape, c: prefs.color, w: SIZES[prefs.size], pts: [pt, pt.slice()] };
    } else {
      R.stroke = {
        t: prefs.color === 'hl' ? 'hl' : 'pen',
        c: prefs.color, w: SIZES[prefs.size], pts: [pt]
      };
    }
    render();
  }

  function onMove(e) {
    if (R.pointerId !== e.pointerId) return;
    if (R.panDrag) {
      e.preventDefault();
      paper.scrollLeft -= e.clientX - R.panDrag.x;
      paper.scrollTop -= e.clientY - R.panDrag.y;
      R.panDrag = { x: e.clientX, y: e.clientY };
      return;
    }
    if (R.laserStroke) {
      e.preventDefault();
      const pt = logicalPoint(e);
      const pts = R.laserStroke.pts;
      const last = pts[pts.length - 1];
      if (Math.abs(pt[0] - last[0]) < .7 && Math.abs(pt[1] - last[1]) < .7) return;
      pts.push(pt);
      renderLaser();
      return;
    }
    if (R.erase) {
      e.preventDefault();
      const pt = logicalPoint(e);
      const last = R.erase.last;
      const d = Math.hypot(pt[0] - last[0], pt[1] - last[1]);
      const steps = Math.max(1, Math.ceil(d / (6 / scale)));   // 插值采样，快速划过不漏笔
      for (let k = 1; k <= steps; k++) {
        eraseAt([last[0] + (pt[0] - last[0]) * k / steps, last[1] + (pt[1] - last[1]) * k / steps]);
      }
      R.erase.last = pt;
      return;
    }
    if (!R.stroke) return;
    e.preventDefault();
    if (R.stroke.t === 'shape') {
      R.stroke.pts[1] = logicalPoint(e);
      render();
      return;
    }
    let evs = [e];
    try {
      const list = e.getCoalescedEvents && e.getCoalescedEvents();
      if (list && list.length) evs = list;
    } catch { /* ignore */ }
    const pts = R.stroke.pts;
    let added = 0;
    for (const ev of evs) {
      const pt = logicalPoint(ev);
      const last = pts[pts.length - 1];
      if (Math.abs(pt[0] - last[0]) < .7 && Math.abs(pt[1] - last[1]) < .7) continue;
      pts.push(pt); added++;
    }
    if (!added) return;
    if (R.stroke.t === 'hl') {
      render();   // 高亮整笔重绘，保证均匀半透明
    } else {
      setTransform(ctx);
      paintStroke(ctx, R.stroke, Math.max(1, pts.length - added), false);
    }
  }

  function onUp(e) {
    if (R.pointerId !== e.pointerId) return;
    R.pointerId = null;
    if (R.panDrag) {
      R.panDrag = null;
      canvas.style.cursor = 'grab';
      return;
    }
    if (R.laserStroke) {
      laserFades.push({ pts: R.laserStroke.pts, color: R.laserStroke.color, born: performance.now() });
      R.laserStroke = null;
      if (!laserRaf) laserRaf = requestAnimationFrame(laserTick);
      return;
    }
    if (R.erase) {
      if (R.erase.items.length) {
        R.undo.push({ k: 'erase', items: R.erase.items });
        R.redo = [];
        scheduleSave(); emitChange();
      }
      R.erase = null;
      syncTools();
      return;
    }
    if (!R.stroke) return;
    const st = R.stroke;
    R.stroke = null;
    pageObj().s.push(st);
    R.undo.push({ k: 'add', st });
    R.redo = [];
    setTransform(bctx);
    paintStroke(bctx, st, 1, true);
    render(); syncTools();
    scheduleSave(); emitChange();
  }

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => {
    if (e.ctrlKey || R.pan) {
      e.preventDefault();
      stepZoom(e.deltaY < 0 ? 1 : -1);
    }
  }, { passive: false });

  /* ---------- 撤销 / 重做 / 页操作 ---------- */
  function undo() {
    const op = R.undo.pop();
    if (!op) return;
    const s = pageObj().s;
    if (op.k === 'add') s.pop();
    else if (op.k === 'clear') s.push(...op.prev);
    else if (op.k === 'erase') {
      for (const { i, st } of op.items.slice().sort((a, b) => a.i - b.i)) s.splice(i, 0, st);
    }
    R.redo.push(op);
    rebuildBase(); render(); syncTools();
    scheduleSave(); emitChange();
  }

  function redo() {
    const op = R.redo.pop();
    if (!op) return;
    const s = pageObj().s;
    if (op.k === 'add') s.push(op.st);
    else if (op.k === 'clear') s.length = 0;
    else if (op.k === 'erase') {
      for (const { st } of op.items) {
        const i = s.indexOf(st);
        if (i >= 0) s.splice(i, 1);
      }
    }
    R.undo.push(op);
    rebuildBase(); render(); syncTools();
    scheduleSave(); emitChange();
  }

  function gotoPage(i) {
    const p = pages();
    if (i < 0 || i >= p.length || i === R.page) return;
    R.page = i;
    const it = item(); if (it) it.i = i;
    R.undo = []; R.redo = [];
    rebuildBase(); render(); syncTools();
    scheduleSave();
  }

  function addPage() {
    if (!R.uid) return;
    const it = item(R.uid, true);
    it.t = Date.now();
    it.p.push({ s: [] });
    it.i = R.page = it.p.length - 1;
    R.undo = []; R.redo = [];
    rebuildBase(); render(); syncTools();
    scheduleSave(); emitChange();
  }

  function deletePage() {
    if (!R.uid) return;
    const it = item(); if (!it) return;
    if (it.p.length <= 1) { clearPage(); return; }
    it.p.splice(R.page, 1);
    R.page = Math.min(R.page, it.p.length - 1);
    it.i = R.page;
    R.undo = []; R.redo = [];
    rebuildBase(); render(); syncTools();
    scheduleSave(); emitChange();
  }

  function clearPage() {
    const s = pageObj().s;
    if (!s.length) return;
    R.undo.push({ k: 'clear', prev: s.slice() });
    R.redo = [];
    s.length = 0;
    rebuildBase(); render(); syncTools();
    scheduleSave(); emitChange();
  }

  function armConfirm(btn, label, fn) {
    if (btn.classList.contains('arm')) {
      btn.classList.remove('arm');
      btn.textContent = btn.dataset.label;
      fn();
      return;
    }
    btn.dataset.label = btn.textContent;
    btn.textContent = label;
    btn.classList.add('arm');
    setTimeout(() => {
      if (!btn.isConnected) return;
      btn.classList.remove('arm');
      btn.textContent = btn.dataset.label;
    }, 2400);
  }

  /* ---------- 导出 PNG / 页面快照 ---------- */
  function renderPageCanvas(ex) {
    const W = surfW || cssW, H = surfH || cssH;
    const out = document.createElement('canvas');
    out.width = Math.round(W * ex); out.height = Math.round(H * ex);
    const c = out.getContext('2d');
    c.fillStyle = paperColor();
    c.fillRect(0, 0, out.width, out.height);
    c.strokeStyle = patternColor(); c.lineWidth = Math.max(1, ex);
    const cell = 28 * R.zoom * ex, line = 32 * R.zoom * ex;
    c.beginPath();
    if (prefs.pattern === 'grid') {
      for (let x = cell; x < out.width; x += cell) { c.moveTo(x, 0); c.lineTo(x, out.height); }
      for (let y = cell; y < out.height; y += cell) { c.moveTo(0, y); c.lineTo(out.width, y); }
    } else if (prefs.pattern === 'lines') {
      for (let y = line; y < out.height; y += line) { c.moveTo(0, y); c.lineTo(out.width, y); }
    } else if (prefs.pattern === 'axes') {
      for (let x = cell; x < out.width; x += cell) { c.moveTo(x, 0); c.lineTo(x, out.height); }
      for (let y = cell; y < out.height; y += cell) { c.moveTo(0, y); c.lineTo(out.width, y); }
    }
    c.stroke();
    if (prefs.pattern === 'axes') {
      const cx = Math.round(out.width / 2), cy = Math.round(out.height / 2);
      c.strokeStyle = axisColor(); c.lineWidth = Math.max(1.5, 1.5 * ex);
      c.beginPath();
      c.moveTo(cx, 0); c.lineTo(cx, out.height);
      c.moveTo(0, cy); c.lineTo(out.width, cy);
      c.stroke();
      c.fillStyle = axisColor();
      const a = 7 * ex;
      c.beginPath(); c.moveTo(out.width - 2, cy); c.lineTo(out.width - 2 - a, cy - a * .5); c.lineTo(out.width - 2 - a, cy + a * .5); c.closePath(); c.fill();
      c.beginPath(); c.moveTo(cx, 2); c.lineTo(cx - a * .5, 2 + a); c.lineTo(cx + a * .5, 2 + a); c.closePath(); c.fill();
      c.font = `${12 * ex}px ${'-apple-system, sans-serif'}`;
      c.fillText('x', out.width - 14 * ex, cy + 16 * ex);
      c.fillText('y', cx + 8 * ex, 14 * ex);
      c.fillText('O', cx - 14 * ex, cy + 16 * ex);
    }
    c.setTransform(ex * scale, 0, 0, ex * scale, 0, 0);   // 与当前显示缩放一致，覆盖全部书写区域
    for (const st of pageObj().s) paintStroke(c, st, 1, true);
    return out;
  }

  function exportPng() {
    if (!R.uid || !cssW) return;
    const out = renderPageCanvas(Math.min(window.devicePixelRatio || 1, 2.5));
    out.toBlob(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: `草稿-第${(R.label.match(/\d+/) || ['?'])[0]}题-页${R.page + 1}.png` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }, 'image/png');
  }

  /** 轻量缩略图（≤480px 宽）：跨模块带入辅助学习展示 */
  function pageThumb() {
    try {
      if (!R.uid || !cssW) return '';
      return renderPageCanvas(Math.min(1, 480 / (surfW || cssW))).toDataURL('image/png');
    } catch { return ''; }
  }

  /** 视觉批改用整页 PNG（≤1200px 宽，确保 ≤3MB） */
  function pageImage() {
    try {
      if (!R.uid || !cssW) return '';
      const ex = Math.min(window.devicePixelRatio || 1, 2.5, 1200 / (surfW || cssW));
      let url = renderPageCanvas(ex).toDataURL('image/png');
      if (url.length > 4_000_000) url = renderPageCanvas(Math.min(1, 800 / (surfW || cssW))).toDataURL('image/png');
      return url;
    } catch { return ''; }
  }

  /* ---------- AI 查草稿（多模态视觉批改） ---------- */
  let aiBusy = false;

  function aiShow(build) {
    aiPanel.hidden = false;
    aiPanel.replaceChildren();
    build(aiPanel);
  }
  function aiClose() { aiPanel.hidden = true; aiPanel.replaceChildren(); }
  function aiHead(title) {
    return h('div', { class: 'qz-pad-ai-head' },
      h('b', { text: title }),
      h('button', { class: 'qz-pad-ai-close', title: '收起批改结果', 'aria-label': '收起批改结果', onclick: aiClose }, '×'));
  }

  function checkDraft() {
    if (!R.uid || aiBusy) return;
    const llm = typeof hooks.getLlmConfig === 'function' ? hooks.getLlmConfig() : null;
    if (!llm) {
      aiShow(panel => {
        panel.append(aiHead('🔍 AI 查草稿'));
        panel.append(h('p', { class: 'qz-pad-ai-note', text: '未配置模型：视觉批改需要在工作台「模型配置」中填写支持图片输入的多模态模型（OpenAI 兼容接口）。也可以先体验演示效果。' }));
        panel.append(h('button', { class: 'qz-pad-tool demo', onclick: showDraftDemo }, '✨ 预览视觉批改演示效果'));
      });
      return;
    }
    const q = typeof hooks.getQuestionInfo === 'function' ? hooks.getQuestionInfo(R.uid) : null;
    if (!q || !q.stem) {
      aiShow(panel => { panel.append(aiHead('🔍 AI 查草稿')); panel.append(h('p', { class: 'qz-pad-ai-note', text: '未找到当前题目信息，无法批改。请先选择一道题。' })); });
      return;
    }
    const imageDataUrl = pageImage();
    if (!imageDataUrl) {
      aiShow(panel => { panel.append(aiHead('🔍 AI 查草稿')); panel.append(h('p', { class: 'qz-pad-ai-note', text: '草稿页快照生成失败，请展开草稿纸后重试。' })); });
      return;
    }
    aiBusy = true;
    btnCheck.disabled = true;
    aiShow(panel => {
      panel.append(aiHead('🔍 AI 视觉批改'));
      panel.append(h('p', { class: 'qz-pad-ai-note', text: '正在识别手写演算步骤并批改…（多模态视觉模型）' }));
    });
    fetch('/api/quiz/check-draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        llm,
        question: { stem: q.stem, chapter: q.chapter || '', type: q.type || '' },
        imageDataUrl,
        textDraft: q.draft || '',
      }),
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
      })
      .then(data => {
        aiShow(panel => {
          panel.append(aiHead('🔍 AI 视觉批改结果'));
          const body = h('div', { class: 'qz-pad-ai-feedback' });
          body.textContent = String(data.feedback || '（模型未返回内容）');
          panel.append(body);
        });
      })
      .catch(e => {
        aiShow(panel => {
          panel.append(aiHead('🔍 AI 查草稿'));
          panel.append(h('p', { class: 'qz-pad-ai-note err', text: String(e.message || '批改失败，请重试。') }));
          if (/不支持图片|视觉/.test(String(e.message))) {
            panel.append(h('button', { class: 'qz-pad-tool demo', onclick: showDraftDemo }, '✨ 预览视觉批改演示效果'));
          }
        });
      })
      .finally(() => { aiBusy = false; btnCheck.disabled = !R.uid; });
  }

  function showDraftDemo() {
    const thumb = pageThumb();
    aiShow(panel => {
      panel.append(aiHead('✨ 视觉批改演示（非真实模型）'));
      if (thumb) panel.append(h('img', { class: 'qz-pad-ai-thumb', src: thumb, alt: '当前草稿页 PNG 缩略图' }));
      const card = h('div', { class: 'qz-pad-ai-card' });
      card.append(h('p', { text: '【步骤诊断】示范：已定位当前草稿页的演算推进——开头设元与列式方向正确，推导在中段出现停顿：该行之后没有继续化简，疑似卡在变形方向的选择上。' }));
      card.append(h('p', { text: '【易错点】示范：这一类演算最常见的失误是移项 / 展开时的符号处理，以及忽略题目隐含的取值范围条件。建议逐行回查符号与前提。' }));
      card.append(h('p', { text: '【下一步启发】示范：先不急着算出结果——试着把当前式子与目标形式对比，问自己「还差哪一步变形」？把大问题拆成一个可直接套用定义的小问题。' }));
      panel.append(card);
      panel.append(h('p', { class: 'qz-pad-ai-note', text: '以上为针对当前草稿页缩略图的步骤诊断示范卡。配置支持视觉的多模态模型后，点击「🔍 AI 查草稿」可获得真实批改。' }));
    });
  }

  /* ---------- 布局 / 显隐 / 全屏 ---------- */
  function syncBodyClass() {
    const b = document.body;
    b.classList.toggle('qz-pad-open', R.open && !R.min);
    for (const l of LAYOUTS) b.classList.toggle('qz-pad-l-' + l, R.open && !R.min && prefs.layout === l);
  }

  function setLayout(l) {
    prefs.layout = l;
    if (l !== 'float') R.min = false;
    syncLayout(); scheduleSave();
    requestAnimationFrame(resize);
  }

  function syncLayout() {
    root.dataset.layout = prefs.layout;
    root.classList.toggle('open', R.open);
    root.classList.toggle('min', R.min);
    root.classList.toggle('fullscreen', R.fullscreen);
    btnMin.style.display = prefs.layout === 'float' ? '' : 'none';
    layoutBtns.forEach(b => b.classList.toggle('on', b.dataset.l === prefs.layout));
    if (prefs.layout === 'float' && R.floatPos && !R.fullscreen) {
      root.style.left = R.floatPos.x + 'px';
      root.style.top = R.floatPos.y + 'px';
      root.style.right = 'auto'; root.style.bottom = 'auto';
    } else {
      root.style.left = root.style.top = root.style.right = root.style.bottom = '';
    }
    applyCustomSize();
    syncBodyClass();
  }

  function setFullscreen(on) {
    if (on && (!R.open || R.min)) return;
    R.fullscreen = on;
    btnFullscreen.classList.toggle('on', on);
    btnFullscreen.textContent = on ? '🗗 还原' : '⛶ 全屏';
    closePopover();
    syncLayout();
    requestAnimationFrame(resize);   // 矢量逻辑坐标无损重绘
  }

  /* ---------- 自由拖拽调整大小 ---------- */
  const narrowScreen = () => window.matchMedia('(max-width: 899px)').matches;
  const clampH = h => Math.min(Math.max(Math.round(h), 220), Math.round(window.innerHeight * 0.82));
  const clampW = w => Math.min(Math.max(Math.round(w), 320), Math.round(window.innerWidth * 0.76));

  function applyCustomSize() {
    root.style.width = root.style.height = '';
    if (R.fullscreen) return;   // 全屏由 CSS inset 接管
    const s = prefs.sizes;
    if (prefs.layout === 'bottom' || (prefs.layout === 'side' && narrowScreen())) {
      if (s.bottom?.h) root.style.height = clampH(s.bottom.h) + 'px';
    } else if (prefs.layout === 'side') {
      if (s.side?.w) root.style.width = clampW(s.side.w) + 'px';
    } else if (prefs.layout === 'float' && s.float) {
      root.style.width = clampW(s.float.w) + 'px';
      root.style.height = clampH(s.float.h) + 'px';
    }
  }

  let rz = null;
  function startResize(e, kind) {
    if (!R.open || R.min || R.fullscreen || rz) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = root.getBoundingClientRect();
    rz = { id: e.pointerId, kind, x: e.clientX, y: e.clientY, w: rect.width, h: rect.height, left: rect.left, top: rect.top };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 旧浏览器忽略 */ }
    document.body.classList.add('qz-pad-resizing');
  }
  function moveResize(e) {
    if (!rz || rz.id !== e.pointerId) return;
    e.preventDefault();
    if (rz.kind === 'n') {
      const h = clampH(rz.h + (rz.y - e.clientY));
      root.style.height = h + 'px';
      prefs.sizes.bottom = { h };
    } else if (rz.kind === 'w') {
      const w = clampW(rz.w + (rz.x - e.clientX));
      root.style.width = w + 'px';
      prefs.sizes.side = { w };
    } else {
      const w = Math.min(Math.max(Math.round(rz.w + (e.clientX - rz.x)), 320), Math.max(320, window.innerWidth - rz.left - 8));
      const h = Math.min(Math.max(Math.round(rz.h + (e.clientY - rz.y)), 220), Math.max(220, window.innerHeight - rz.top - 8));
      root.style.width = w + 'px';
      root.style.height = h + 'px';
      prefs.sizes.float = { w, h };
    }
    resize();   // 矢量逻辑坐标无损重绘，笔迹不拉伸不丢笔画
  }
  function endResize(e) {
    if (!rz || rz.id !== e.pointerId) return;
    rz = null;
    document.body.classList.remove('qz-pad-resizing');
    persistNow();
  }
  for (const [handle, kind] of [[resizeN, 'n'], [resizeW, 'w'], [resizeSE, 'se']]) {
    handle.addEventListener('pointerdown', e => startResize(e, kind));
    handle.addEventListener('pointermove', moveResize);
    handle.addEventListener('pointerup', endResize);
    handle.addEventListener('pointercancel', endResize);
  }

  function setOpen(open) {
    if (open && !R.uid) return;
    R.open = open;
    if (!open) {
      R.min = false;
      if (R.fullscreen) { R.fullscreen = false; btnFullscreen.classList.remove('on'); btnFullscreen.textContent = '⛶ 全屏'; }
      closePopover();
    }
    syncLayout(); syncTools();
    if (open) requestAnimationFrame(resize);
    emitChange();
  }

  function setMin(min) {
    R.min = min;
    if (min && R.fullscreen) { R.fullscreen = false; btnFullscreen.classList.remove('on'); btnFullscreen.textContent = '⛶ 全屏'; }
    if (min) closePopover();
    syncLayout();
    if (!min) requestAnimationFrame(resize);
  }

  /* 浮层拖动 */
  let dragId = null, dragOff = null;
  head.addEventListener('pointerdown', e => {
    if (prefs.layout !== 'float' || R.fullscreen || e.target.closest('button, select')) return;
    dragId = e.pointerId;
    const rect = root.getBoundingClientRect();
    dragOff = [e.clientX - rect.left, e.clientY - rect.top];
    try { head.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    e.preventDefault();
  });
  head.addEventListener('pointermove', e => {
    if (dragId !== e.pointerId || !dragOff) return;
    const rect = root.getBoundingClientRect();
    const x = Math.min(Math.max(e.clientX - dragOff[0], 4), window.innerWidth - rect.width - 4);
    const y = Math.min(Math.max(e.clientY - dragOff[1], 4), window.innerHeight - 48);
    R.floatPos = { x, y };
    root.style.left = x + 'px'; root.style.top = y + 'px';
    root.style.right = 'auto'; root.style.bottom = 'auto';
  });
  const endDrag = e => { if (dragId === e.pointerId) { dragId = null; dragOff = null; } };
  head.addEventListener('pointerup', endDrag);
  head.addEventListener('pointercancel', endDrag);

  /* ---------- 快捷键（捕获阶段，先于宿主键盘处理） ---------- */
  function onPadKey(e) {
    if (!R.open || R.min) return;
    if (e.key === 'Escape') {
      if (R.fullscreen) { e.preventDefault(); e.stopPropagation(); setFullscreen(false); return; }
      if (!popover.hidden) { e.preventDefault(); e.stopPropagation(); closePopover(); return; }
      return;   // 其余 Esc 交给宿主关闭草稿纸
    }
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault(); e.stopPropagation();
      setFullscreen(!R.fullscreen);
    }
  }
  window.addEventListener('keydown', onPadKey, true);

  /* ---------- UI 同步 ---------- */
  function syncTools() {
    const writing = !prefs.eraser && !R.pan && !R.laser;
    swatches.forEach(b => b.classList.toggle('on', writing && b.dataset.c === prefs.color));
    sizeBtns.forEach(b => b.classList.toggle('on', writing && b.dataset.s === String(prefs.size)));
    shapeBtns.forEach(b => b.classList.toggle('on', writing && b.dataset.shape === prefs.shape));
    btnPen.classList.toggle('on', writing && prefs.shape === 'free');
    btnShapes.classList.toggle('on', writing && prefs.shape !== 'free');
    btnEraser.classList.toggle('on', prefs.eraser);
    btnPan.classList.toggle('on', R.pan);
    btnLaser.classList.toggle('on', R.laser);
    btnPenOnly.classList.toggle('on', prefs.penOnly);
    btnPenOnly.setAttribute('aria-pressed', String(prefs.penOnly));
    zoomLabel.textContent = Math.round(R.zoom * 100) + '%';
    zoomBadge.textContent = Math.round(R.zoom * 100) + '%';
    zoomBadge.hidden = R.zoom === 1;
    btnZoomOut.disabled = R.zoom <= 0.5;
    btnZoomIn.disabled = R.zoom >= 2;
    btnUndo.disabled = !R.undo.length;
    btnRedo.disabled = !R.redo.length;
    const p = pages();
    pgLabel.textContent = `${R.page + 1} / ${p.length}`;
    btnPrevPg.disabled = R.page <= 0;
    btnNextPg.disabled = R.page >= p.length - 1;
    btnClearPg.disabled = !pageObj().s.length;
    btnLearn.disabled = !R.uid;
    btnCheck.disabled = !R.uid;
    canvas.style.cursor = prefs.eraser ? 'cell' : R.pan ? 'grab' : 'crosshair';
    qlabel.textContent = R.label || '未选题';
    pill.textContent = '✎ 草稿' + (contentPages(R.uid) ? ` · ${contentPages(R.uid)}页` : '');
  }

  function syncPaper() {
    bg.dataset.pattern = prefs.pattern;   // 坐标轴字母伪元素挂在 bg，与轴线同层同步缩放
    selPattern.value = prefs.pattern;
    render();   // 主动重绘，确保底纹切换立即可见
  }

  /* ---------- 题目切换 ---------- */
  function setQuestion(uid, label) {
    if (uid === R.uid) {
      R.label = label || '';
      qlabel.textContent = R.label || '未选题';
      return;
    }
    if (R.stroke) { R.stroke = null; R.pointerId = null; }
    R.erase = null; R.panDrag = null; R.laserStroke = null;
    persistNow();
    aiClose();
    R.uid = uid; R.label = label || '';
    const it = item(uid);
    if (it) it.t = Date.now();
    R.page = it ? Math.min(it.i || 0, it.p.length - 1) : 0;
    R.undo = []; R.redo = [];
    rebuildBase(); render(); syncTools();
    emitChange();
  }

  /* ---------- 主题 / 尺寸 / 生命周期 ---------- */
  const themeObs = new MutationObserver(() => { rebuildBase(); render(); });
  themeObs.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  const ro = new ResizeObserver(() => { if (R.open && !R.min) resize(); });
  ro.observe(paper);

  const onWinResize = () => { applyCustomSize(); if (R.open && !R.min) resize(); };
  window.addEventListener('resize', onWinResize);

  const flush = () => { if (R.saveTimer) persistNow(); };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', flush);

  syncPaper(); syncLayout(); syncTools();

  return {
    el: root,
    isOpen: () => R.open && !R.min,
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!(R.open && !R.min)),
    setLayout: l => { if (LAYOUTS.includes(l)) setLayout(l); },
    setQuestion,
    pageCount: uid => contentPages(uid),
    summary,
    destroy() {
      flush();
      themeObs.disconnect(); ro.disconnect();
      if (laserRaf) cancelAnimationFrame(laserRaf);
      window.removeEventListener('keydown', onPadKey, true);
      document.removeEventListener('pointerdown', onDocDown);
      window.removeEventListener('resize', onWinResize);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
      document.body.classList.remove('qz-pad-resizing');
      for (const l of LAYOUTS) document.body.classList.remove('qz-pad-l-' + l);
      document.body.classList.remove('qz-pad-open');
      root.remove();
    }
  };
}