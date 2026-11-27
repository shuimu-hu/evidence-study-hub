// concept-canvas.js — W6.8 Studio 知识转化：交互式概念实验室 + SVG 思维导图 + 验收题 + 笔记导出。
// 零外部依赖：原生 Canvas / SVG，深浅主题自适应；所有动态文本一律 textContent，绝不拼接 HTML。

function h(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function themeColors() {
  const cs = getComputedStyle(document.body);
  const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  return {
    brand: v('--brand', '#c8f57a'),
    brand2: v('--brand-2', '#5ad8c8'),
    warn: v('--warn', '#e3b341'),
    danger: v('--danger', '#ff7b72'),
    ok: v('--ok', '#7ee2a8'),
    text: v('--text', '#f2f3ef'),
    muted: v('--text-muted', '#8c908a'),
    grid: v('--border-strong', 'rgba(128,128,128,.3)'),
  };
}

function makeCanvas(box, height = 250) {
  const canvas = h('canvas', 'cc-canvas');
  const width = Math.max(300, box.clientWidth - 4 || 560);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.width = width + 'px';
  canvas.style.height = height + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { canvas, ctx, width, height };
}

function downloadBlob(content, mime, filename) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = h('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* ================= 交互式概念实验室 ================= */

function sliderRow(label, min, max, step, value, unit = '') {
  const row = h('div', 'cc-slider-row');
  const name = h('span', 'cc-slider-label', label);
  const input = h('input', 'cc-slider');
  input.type = 'range';
  input.min = String(min); input.max = String(max); input.step = String(step); input.value = String(value);
  input.setAttribute('aria-label', label);
  const val = h('span', 'cc-slider-value', value + unit);
  row.append(name, input, val);
  return { row, input, val };
}

function predictionBlock(options, state, key, onPick) {
  const box = h('div', 'cc-predict');
  box.append(h('p', 'cc-predict-title', '① 先预测：拖动滑块做实验前，你的直觉是？'));
  options.forEach((text, i) => {
    const label = h('label', 'cc-predict-opt');
    const radio = h('input');
    radio.type = 'radio';
    radio.name = 'cc-predict-' + key;
    radio.checked = state.prediction === i;
    radio.addEventListener('change', () => { state.prediction = i; onPick(); });
    label.append(radio, h('span', undefined, text));
    box.append(label);
  });
  return box;
}

function labShell(title, intro) {
  const card = h('section', 'cc-lab');
  card.append(h('h4', 'cc-lab-title', title), h('p', 'cc-lab-intro', intro));
  return card;
}

function conclusionBox() {
  return h('p', 'cc-conclusion', '② 选一个预测后拖动滑块实验，这里会给出「预测 ↔ 实验结论」对照。');
}

function markConclusion(node, correct, text) {
  node.textContent = (correct ? '✓ 预测与实验一致：' : '✗ 预测被实验推翻：') + text;
  node.classList.toggle('cc-ok', correct);
  node.classList.toggle('cc-bad', !correct);
}

/* ---- ① 拉格朗日中值定理实验室 ---- */
function lagrangeLab(state) {
  Object.assign(state, { a: -2, b: 2, prediction: null, ...state });
  const f = x => Math.sin(x) + 0.25 * x;
  const df = x => Math.cos(x) + 0.25;
  const card = labShell('① 拉格朗日中值定理实验室', '连续可导曲线上，割线斜率必等于某内点 ξ 的切线斜率。拖动区间端点 [a, b]，观察 ξ 如何移动。');
  const conclusion = conclusionBox();
  const canvasBox = h('div', 'cc-canvas-box');
  const sa = sliderRow('端点 a', -4, 1.5, 0.1, state.a);
  const sb = sliderRow('端点 b', -3.5, 4, 0.1, state.b);
  const readout = h('p', 'cc-readout');
  const preds = ['ξ 一定恰好在区间正中间', 'ξ 的位置随区间变化，不一定居中', '这样的 ξ 可能不存在'];

  function findXi(a, b) {
    const k = (f(b) - f(a)) / (b - a);
    const g = x => df(x) - k;
    let prev = a, prevV = g(a);
    for (let i = 1; i <= 400; i++) {
      const x = a + (b - a) * i / 400;
      const v = g(x);
      if (prevV === 0) return { xi: prev, k };
      if (prevV * v < 0) {
        let lo = prev, hi = x;
        for (let j = 0; j < 60; j++) {
          const mid = (lo + hi) / 2;
          if (g(lo) * g(mid) <= 0) hi = mid; else lo = mid;
        }
        return { xi: (lo + hi) / 2, k };
      }
      prev = x; prevV = v;
    }
    return { xi: (a + b) / 2, k };
  }

  function draw() {
    canvasBox.replaceChildren();
    const { canvas, ctx, width, height } = makeCanvas(canvasBox);
    canvasBox.append(canvas);
    const C = themeColors();
    const a = state.a, b = state.b;
    const { xi, k } = findXi(a, b);
    const X0 = -4.4, X1 = 4.4, Y0 = -2.6, Y1 = 2.6;
    const px = x => (x - X0) / (X1 - X0) * width;
    const py = y => height - (y - Y0) / (Y1 - Y0) * height;
    ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(px(X0), py(0)); ctx.lineTo(px(X1), py(0)); ctx.moveTo(px(0), py(Y0)); ctx.lineTo(px(0), py(Y1)); ctx.stroke();
    ctx.fillStyle = C.muted; ctx.font = '10px sans-serif';
    for (let t = -4; t <= 4; t += 2) ctx.fillText(String(t), px(t) + 2, py(0) - 3);
    // 曲线 f(x)
    ctx.strokeStyle = C.brand2; ctx.lineWidth = 2; ctx.beginPath();
    for (let i = 0; i <= 240; i++) {
      const x = X0 + (X1 - X0) * i / 240;
      i ? ctx.lineTo(px(x), py(f(x))) : ctx.moveTo(px(x), py(f(x)));
    }
    ctx.stroke();
    // 割线
    ctx.strokeStyle = C.warn; ctx.lineWidth = 1.6; ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(px(X0), py(f(a) + k * (X0 - a))); ctx.lineTo(px(X1), py(f(a) + k * (X1 - a))); ctx.stroke();
    // ξ 处平行切线
    ctx.strokeStyle = C.brand; ctx.beginPath();
    ctx.moveTo(px(xi - 1.6), py(f(xi) - k * 1.6)); ctx.lineTo(px(xi + 1.6), py(f(xi) + k * 1.6)); ctx.stroke();
    ctx.setLineDash([]);
    // 端点与 ξ
    const dot = (x, y, color, label) => {
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(px(x), py(y), 4, 0, Math.PI * 2); ctx.fill();
      ctx.fillText(label, px(x) + 6, py(y) - 6);
    };
    dot(a, f(a), C.warn, 'a'); dot(b, f(b), C.warn, 'b'); dot(xi, f(xi), C.brand, 'ξ');
    ctx.strokeStyle = C.brand; ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(px(xi), py(f(xi))); ctx.lineTo(px(xi), py(0)); ctx.stroke(); ctx.setLineDash([]);
    readout.textContent = `a=${a.toFixed(1)}  b=${b.toFixed(1)}  割线斜率 k=${k.toFixed(4)}  ξ=${xi.toFixed(4)}  f′(ξ)=${df(xi).toFixed(4)}  |f′(ξ)−k|=${Math.abs(df(xi) - k).toExponential(1)}（数值验证 ≈ 0）`;
    if (state.prediction != null) {
      const mid = (a + b) / 2;
      const offCenter = Math.abs(xi - mid) > 0.05;
      const text = `实验找到 ξ=${xi.toFixed(3)}，区间中点是 ${mid.toFixed(3)}${offCenter ? '，ξ 明显偏离中点' : '，本次恰好接近中点（换区间再看）'}；f′(ξ) 与割线斜率在数值上相等，ξ 必然存在但位置随区间变化。`;
      markConclusion(conclusion, state.prediction === 1, text);
    }
  }

  const refresh = () => { sa.input.disabled = sb.input.disabled = state.prediction == null; draw(); };
  sa.input.addEventListener('input', () => {
    state.a = Number(sa.input.value);
    if (state.b <= state.a + 0.4) { state.b = Math.min(4, state.a + 0.4); sb.input.value = String(state.b); }
    sa.val.textContent = state.a.toFixed(1); sb.val.textContent = state.b.toFixed(1);
    draw();
  });
  sb.input.addEventListener('input', () => {
    state.b = Number(sb.input.value);
    if (state.b <= state.a + 0.4) { state.a = Math.max(-4, state.b - 0.4); sa.input.value = String(state.a); }
    sa.val.textContent = state.a.toFixed(1); sb.val.textContent = state.b.toFixed(1);
    draw();
  });
  card.append(predictionBlock(preds, state, 'lagrange', refresh), sa.row, sb.row, canvasBox, readout, conclusion);
  refresh();
  card._redraw = draw;
  return card;
}

/* ---- ② 机器学习过拟合与正则化实验室 ---- */
function overfitLab(state) {
  Object.assign(state, { degree: 4, lambda: 0, prediction: null, ...state });
  const card = labShell('② 过拟合与正则化曲线实验室', '固定含噪声数据集：拖动模型复杂度（多项式阶数 1–12）与正则化强度 λ，观察训练误差 vs 验证误差的 U 型曲线。');
  const conclusion = conclusionBox();
  const canvasBox = h('div', 'cc-canvas-box');
  const sd = sliderRow('模型复杂度（阶数）', 1, 12, 1, state.degree);
  const sl = sliderRow('正则化强度 λ', 0, 100, 1, state.lambda);
  const readout = h('p', 'cc-readout');
  const preds = ['复杂度越高，验证误差越低', '验证误差先降后升，呈 U 型', '正则化越强，验证误差一定越低'];

  // 固定种子数据：y = sin(x) + 噪声
  let seed = 42;
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const data = [];
  for (let i = 0; i < 24; i++) {
    const x = i / 23 * Math.PI * 2;
    data.push({ x: x / Math.PI - 1, y: Math.sin(x) + (rand() - 0.5) * 0.5, train: i % 2 === 0 });
  }
  const lambdaValue = v => v === 0 ? 0 : 10 ** ((v - 100) / 25);

  function fit(degree, lam) {
    const n = degree + 1;
    const rows = data.filter(d => d.train);
    const A = Array.from({ length: n }, () => new Array(n + 1).fill(0));
    const basis = x => Array.from({ length: n }, (_, j) => x ** j);
    for (const d of rows) {
      const b = basis(d.x);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) A[i][j] += b[i] * b[j];
        A[i][n] += b[i] * d.y;
      }
    }
    for (let i = 1; i < n; i++) A[i][i] += lam * rows.length;
    // 高斯消元
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]];
      const piv = A[c][c] || 1e-12;
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const factor = A[r][c] / piv;
        for (let k = c; k <= n; k++) A[r][k] -= factor * A[c][k];
      }
    }
    const w = A.map((row, i) => row[n] / (row[i] || 1e-12));
    const err = subset => {
      const rows2 = data.filter(subset);
      return rows2.reduce((s, d) => {
        const pred = basis(d.x).reduce((t, b, j) => t + b * w[j], 0);
        return s + (pred - d.y) ** 2;
      }, 0) / rows2.length;
    };
    return { train: err(d => d.train), val: err(d => !d.train) };
  }

  function draw() {
    canvasBox.replaceChildren();
    const { canvas, ctx, width, height } = makeCanvas(canvasBox);
    canvasBox.append(canvas);
    const C = themeColors();
    const lam = lambdaValue(state.lambda);
    const curve = [];
    for (let d = 1; d <= 12; d++) curve.push({ d, ...fit(d, lam) });
    const best = curve.reduce((m, c) => c.val < m.val ? c : m, curve[0]);
    const logs = curve.flatMap(c => [Math.log10(c.train + 1e-6), Math.log10(c.val + 1e-6)]);
    const lo = Math.min(...logs) - 0.3, hi = Math.max(...logs) + 0.3;
    const px = d => 34 + (d - 1) / 11 * (width - 50);
    const py = e => height - 24 - (Math.log10(e + 1e-6) - lo) / (hi - lo) * (height - 42);
    // 区间底色：欠拟合 / 最佳平衡 / 过拟合
    const zone = (d0, d1, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(px(d0) - 8, 8, px(d1) - px(d0) + 16, height - 32);
    };
    zone(1, Math.max(1, best.d - 2), 'rgba(227,179,65,.07)');
    zone(Math.max(1, best.d - 1), Math.min(12, best.d + 1), 'rgba(126,226,168,.09)');
    zone(Math.min(12, best.d + 2), 12, 'rgba(255,123,114,.07)');
    ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(30, height - 22); ctx.lineTo(width - 8, height - 22); ctx.stroke();
    ctx.fillStyle = C.muted; ctx.font = '10px sans-serif';
    for (let d = 1; d <= 12; d += 2) ctx.fillText(String(d), px(d) - 3, height - 9);
    ctx.fillText('欠拟合', px(1.4), 18); ctx.fillText('最佳平衡', px(Math.max(1.6, best.d)) - 14, 18); ctx.fillText('过拟合', px(11), 18);
    const line = (key, color) => {
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
      curve.forEach((c, i) => i ? ctx.lineTo(px(c.d), py(c[key])) : ctx.moveTo(px(c.d), py(c[key])));
      ctx.stroke();
    };
    line('train', C.brand2);
    line('val', C.warn);
    // 当前阶数标记
    ctx.strokeStyle = C.brand; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(px(state.degree), 10); ctx.lineTo(px(state.degree), height - 22); ctx.stroke(); ctx.setLineDash([]);
    const cur = curve[state.degree - 1];
    ctx.fillStyle = C.brand; ctx.beginPath(); ctx.arc(px(state.degree), py(cur.val), 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = C.brand2; ctx.fillText('训练误差', width - 120, height - 30);
    ctx.fillStyle = C.warn; ctx.fillText('验证误差', width - 58, height - 30);
    readout.textContent = `阶数=${state.degree}  λ=${lam === 0 ? '0' : lam.toExponential(1)}  训练误差=${cur.train.toFixed(4)}  验证误差=${cur.val.toFixed(4)}  当前最佳阶数≈${best.d}`;
    if (state.prediction != null) {
      const uShape = best.d > 1 && best.d < 12 && curve[11].val > best.val * 1.2;
      const text = `验证误差在阶数≈${best.d} 处最低（${best.val.toFixed(4)}），阶数 12 时回升到 ${curve[11].val.toFixed(4)}${uShape ? '，U 型成立' : '（当前 λ 已把高阶梯度压平，把 λ 调回 0 再看 U 型）'}；训练误差则持续下降——这正是过拟合信号。`;
      markConclusion(conclusion, state.prediction === 1, text);
    }
  }

  const refresh = () => { sd.input.disabled = sl.input.disabled = state.prediction == null; draw(); };
  sd.input.addEventListener('input', () => { state.degree = Number(sd.input.value); sd.val.textContent = String(state.degree); draw(); });
  sl.input.addEventListener('input', () => { state.lambda = Number(sl.input.value); sl.val.textContent = String(state.lambda); draw(); });
  card.append(predictionBlock(preds, state, 'overfit', refresh), sd.row, sl.row, canvasBox, readout, conclusion);
  refresh();
  card._redraw = draw;
  return card;
}

/* ---- ③ 95% 置信区间与样本量实验室 ---- */
function ciLab(state) {
  Object.assign(state, { n: 30, prediction: null, ...state });
  const card = labShell('③ 95% 置信区间与样本量实验室', '两组均值差固定为 6 分（σ=15）。拖动样本量 n，观察抽样分布变窄、95% CI 收缩与统计显著性边界。');
  const conclusion = conclusionBox();
  const canvasBox = h('div', 'cc-canvas-box');
  const sn = sliderRow('样本量 n（每组）', 10, 400, 5, state.n);
  const readout = h('p', 'cc-readout');
  const preds = ['样本量越大，置信区间越宽', '样本量翻 4 倍，区间宽度约减半', '区间宽度与样本量无关'];
  const SIGMA = 15, M1 = 100, M2 = 106;

  function draw() {
    canvasBox.replaceChildren();
    const { canvas, ctx, width, height } = makeCanvas(canvasBox);
    canvasBox.append(canvas);
    const C = themeColors();
    const n = state.n;
    const se = SIGMA / Math.sqrt(n);
    const half = 1.96 * se;
    const X0 = 84, X1 = 122;
    const px = x => (x - X0) / (X1 - X0) * width;
    const curveH = height - 78;
    const pdf = (x, mu) => Math.exp(-((x - mu) ** 2) / (2 * se * se)) / (se * Math.sqrt(2 * Math.PI));
    const peak = pdf(M1, M1);
    const py = v => curveH - v / peak * (curveH - 24);
    ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(px(X0), curveH); ctx.lineTo(px(X1), curveH); ctx.stroke();
    ctx.fillStyle = C.muted; ctx.font = '10px sans-serif';
    for (let t = 88; t <= 120; t += 8) ctx.fillText(String(t), px(t) - 6, curveH + 12);
    const dist = (mu, color) => {
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
      for (let i = 0; i <= 240; i++) {
        const x = X0 + (X1 - X0) * i / 240;
        i ? ctx.lineTo(px(x), py(pdf(x, mu))) : ctx.moveTo(px(x), py(pdf(x, mu)));
      }
      ctx.stroke();
    };
    dist(M1, C.brand2); dist(M2, C.warn);
    // CI 条
    const bar = (mu, y, color, label) => {
      ctx.strokeStyle = color; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(px(mu - half), y); ctx.lineTo(px(mu + half), y); ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(px(mu - half), y - 5); ctx.lineTo(px(mu - half), y + 5); ctx.moveTo(px(mu + half), y - 5); ctx.lineTo(px(mu + half), y + 5); ctx.stroke();
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(px(mu), y, 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillText(label, px(mu - half), y - 8);
    };
    bar(M1, height - 38, C.brand2, `组1 95% CI [${(M1 - half).toFixed(1)}, ${(M1 + half).toFixed(1)}]`);
    bar(M2, height - 14, C.warn, `组2 95% CI [${(M2 - half).toFixed(1)}, ${(M2 + half).toFixed(1)}]`);
    const sigBoundary = 1.96 * se * Math.sqrt(2);
    const significant = (M2 - M1) > sigBoundary;
    readout.textContent = `n=${n}  标准误 SE=${se.toFixed(2)}  95% CI 半宽=${half.toFixed(2)}  显著性边界（组间差）=${sigBoundary.toFixed(2)}  当前差 6 分 → ${significant ? '已过显著性边界' : '未过显著性边界'}`;
    if (state.prediction != null) {
      const half4 = 1.96 * SIGMA / Math.sqrt(n * 4);
      const text = `n=${n} 时半宽 ${half.toFixed(2)}；n×4 后半宽 ${half4.toFixed(2)}（≈ 减半，√n 规律）；组间差 6 分${significant ? '已超过' : '尚未超过'}显著性边界 ${sigBoundary.toFixed(2)}——区间收缩让同样的差从「不显著」走向「显著」。`;
      markConclusion(conclusion, state.prediction === 1, text);
    }
  }

  const refresh = () => { sn.input.disabled = state.prediction == null; draw(); };
  sn.input.addEventListener('input', () => { state.n = Number(sn.input.value); sn.val.textContent = String(state.n); draw(); });
  card.append(predictionBlock(preds, state, 'ci', refresh), sn.row, canvasBox, readout, conclusion);
  refresh();
  card._redraw = draw;
  return card;
}

const LABS = [
  { id: 'lagrange', name: '拉格朗日中值定理', build: lagrangeLab },
  { id: 'overfit', name: '过拟合与正则化', build: overfitLab },
  { id: 'ci', name: '置信区间与样本量', build: ciLab },
];

// state 由调用方持有，跨渲染保留预测与滑块位置
export function mountConceptLabs(container, state = {}) {
  state.active = state.active || 0;
  state.labs = state.labs || {};
  container.replaceChildren();
  const wrap = h('div', 'cc-wrap');
  const tabs = h('div', 'cc-tabs');
  tabs.setAttribute('role', 'tablist');
  const body = h('div', 'cc-body');
  const paint = () => {
    tabs.replaceChildren();
    LABS.forEach((lab, i) => {
      const btn = h('button', 'cc-tab' + (i === state.active ? ' active' : ''), `${i + 1}. ${lab.name}`);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(i === state.active));
      btn.addEventListener('click', () => { state.active = i; paint(); });
      tabs.append(btn);
    });
    const lab = LABS[state.active];
    state.labs[lab.id] = state.labs[lab.id] || {};
    const card = lab.build(state.labs[lab.id]);
    body.replaceChildren(card);
    card._redraw?.();
  };
  wrap.append(h('p', 'cc-head', '◧ 概念实验室 · 先预测 → 单变量滑块实验 → 结论对照（本地实时计算）'), tabs, body);
  container.append(wrap);
  paint();
  return { destroy() { container.replaceChildren(); } };
}

/* ================= NotebookLM 风格 SVG 思维导图 ================= */

function firstSentence(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const m = t.match(/^.{4,80}?[。！？!?；;]/);
  return (m ? m[0] : t).slice(0, 60);
}

export function buildMindmapData(sess) {
  const topic = sess?.topic || sess?.title || '当前学习主题';
  const branches = [];
  if (sess?.goals?.length) {
    branches.push({
      label: '学习目标',
      children: sess.goals.map(g => ({ label: (sess.completedGoalIds?.includes(g.id) ? '✓ ' : '○ ') + g.label })),
    });
  }
  const qa = [];
  const msgs = sess?.messages || [];
  for (let i = 0; i < msgs.length && qa.length < 4; i++) {
    if (msgs[i].role === 'user' && msgs[i + 1]?.role === 'tutor') {
      qa.push({ label: '问：' + String(msgs[i].text).replace(/\s+/g, ' ').slice(0, 30), children: [{ label: '答：' + firstSentence(msgs[i + 1].text) }] });
    }
  }
  if (qa.length) branches.push({ label: '核心问答', children: qa });
  const refs = String(sess?.context || '').split(/\n\s*\n/).map(s => s.trim()).filter(Boolean).slice(0, 6);
  if (refs.length) branches.push({ label: '参考依据', children: refs.map((p, i) => ({ label: `[P${i + 1}] ` + p.replace(/\s+/g, ' ').slice(0, 30) })) });
  const materialLines = String(sess?.material || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
  const timestampHeadings = materialLines
    .filter(line => /^###\s+\[(?:\d{1,3}:)?\d{2}:\d{2}\]/.test(line))
    .map(line => line.replace(/^###\s+/, '').trim())
    .slice(0, 6);
  const mat = timestampHeadings.length ? timestampHeadings : materialLines
    .filter(line => !/^(标题|课程|来源|所选分P|跳转)：/.test(line))
    .filter(line => !/^-\s*P\d+(?:\s|$)/.test(line))
    .filter(line => !/^https?:\/\//i.test(line))
    .map(line => line.replace(/^###\s+/, '').trim())
    .slice(0, 4);
  if (mat.length) branches.push({ label: '材料要点', children: mat.map(t => ({ label: t })) });
  if (!branches.length) branches.push({ label: '开始对话后自动提炼', children: [{ label: '提问 / 挂载材料 / 设定目标' }] });
  return { topic, branches };
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs = {}) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

// state：{ collapsed: Set(branchLabel), zoom }，跨渲染保留
export function renderMindmap(container, data, state = {}, options = {}) {
  state.collapsed = state.collapsed || new Set();
  state.zoom = state.zoom || 1;
  container.replaceChildren();
  const wrap = h('div', 'mm-wrap');
  const bar = h('div', 'mm-bar');
  bar.append(h('span', 'mm-head', '✦ 知识思维导图 · 点节点折叠/展开'));
  const zoomOut = h('button', 'mm-btn', '−');
  zoomOut.type = 'button'; zoomOut.title = '缩小';
  const zoomIn = h('button', 'mm-btn', '+');
  zoomIn.type = 'button'; zoomIn.title = '放大';
  const zoomVal = h('span', 'mm-zoom', Math.round(state.zoom * 100) + '%');
  const exportBtn = h('button', 'mm-btn', '⇩ 导出 SVG');
  exportBtn.type = 'button';
  bar.append(zoomOut, zoomVal, zoomIn, exportBtn);
  const svgBox = h('div', 'mm-svg-box');
  wrap.append(bar, svgBox);
  container.append(wrap);

  const charWidth = ch => (ch.codePointAt(0) > 255 ? 12 : 6.8);
  const textWidth = text => [...String(text || '')].reduce((width, ch) => width + charWidth(ch), 0);
  const nodeW = label => Math.min(230, Math.max(76, textWidth(label) + 22));
  const fitLabel = (text, maxWidth) => {
    const value = String(text || '');
    if (textWidth(value) <= maxWidth) return value;
    let fitted = '';
    let width = 0;
    for (const ch of value) {
      const nextWidth = charWidth(ch);
      if (width + nextWidth + 12 > maxWidth) break;
      fitted += ch;
      width += nextWidth;
    }
    return `${fitted}…`;
  };
  const ROW = 34, COL = 250;

  function layout() {
    const nodes = [], edges = [];
    let row = 0;
    const place = (label, depth, children, key, isRoot, source = null) => {
      const node = { label, depth, key, isRoot, source, children: [] };
      const collapsed = key != null && state.collapsed.has(key);
      if (children?.length && !collapsed) {
        for (const ch of children) node.children.push(place(ch.label, depth + 1, ch.children, key == null ? ch.label : key + '/' + ch.label, false, ch));
        node.y = (node.children[0].y + node.children[node.children.length - 1].y) / 2;
      } else {
        node.y = row++ * ROW + 24;
      }
      node.x = depth * COL + 14;
      node.collapsed = collapsed;
      node.hasChildren = !!children?.length;
      const toggleable = node.hasChildren && key != null;
      node.w = nodeW(toggleable ? `${label} ${collapsed ? '⊕' : '⊖'}` : label);
      nodes.push(node);
      for (const ch of node.children) edges.push([node, ch]);
      return node;
    };
    place(String(data.topic), 0, data.branches, null, true);
    return { nodes, edges, height: Math.max(200, row * ROW + 40), width: Math.max(...nodes.map(n => n.x + n.w)) + 30 };
  }

  let svg = null;
  function paint() {
    const { nodes, edges, height, width } = layout();
    svgBox.replaceChildren();
    svg = svgEl('svg', { xmlns: SVG_NS, width: Math.round(width * state.zoom), height: Math.round(height * state.zoom), viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': '知识思维导图' });
    svg.append(svgEl('rect', { x: 0, y: 0, width, height, fill: 'transparent' }));
    for (const [a, b] of edges) {
      const x1 = a.x + a.w, y1 = a.y, x2 = b.x, y2 = b.y;
      svg.append(svgEl('path', { d: `M ${x1} ${y1} C ${x1 + 46} ${y1}, ${x2 - 46} ${y2}, ${x2} ${y2}`, fill: 'none', stroke: 'var(--border-strong)', 'stroke-width': 1.4 }));
    }
    for (const n of nodes) {
      const toggleable = n.hasChildren && n.key != null;
      const selectable = typeof options.onNodeSelect === 'function';
      const g = svgEl('g', { cursor: toggleable || selectable ? 'pointer' : 'default', role: selectable ? 'button' : 'graphics-symbol' });
      if (selectable) g.setAttribute('tabindex', '0');
      const fill = n.isRoot ? 'var(--brand)' : n.depth === 1 ? 'var(--brand-2)' : 'var(--surface-soft)';
      const stroke = n.isRoot ? 'var(--brand)' : n.depth === 1 ? 'var(--brand-2)' : 'var(--border-strong)';
      const ink = n.isRoot || n.depth === 1 ? 'var(--brand-ink)' : 'var(--text)';
      g.append(svgEl('rect', { x: n.x, y: n.y - 13, width: n.w, height: 26, rx: 13, fill, stroke, 'stroke-width': 1.2 }));
      const label = n.label + (toggleable ? (n.collapsed ? ' ⊕' : ' ⊖') : '');
      const text = svgEl('text', { x: n.x + 11, y: n.y + 4, 'font-size': 11.5, 'font-family': 'sans-serif', fill: ink });
      text.textContent = fitLabel(label, n.w - 22);
      const title = svgEl('title');
      title.textContent = n.source?.detail ? `${n.label} · ${n.source.detail}` : n.label;
      g.append(text, title);
      const selectNode = () => options.onNodeSelect?.({ ...n.source, label: n.label, depth: n.depth });
      if (toggleable) {
        g.addEventListener('click', () => {
          if (state.collapsed.has(n.key)) state.collapsed.delete(n.key);
          else state.collapsed.add(n.key);
          paint();
          selectNode();
        });
      } else if (selectable) {
        g.addEventListener('click', selectNode);
      }
      if (selectable) {
        g.addEventListener('keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          selectNode();
        });
      }
      svg.append(g);
    }
    svgBox.append(svg);
    zoomVal.textContent = Math.round(state.zoom * 100) + '%';
  }

  zoomIn.addEventListener('click', () => { state.zoom = Math.min(2.4, state.zoom + 0.2); paint(); });
  zoomOut.addEventListener('click', () => { state.zoom = Math.max(0.5, state.zoom - 0.2); paint(); });
  svgBox.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    state.zoom = Math.max(0.5, Math.min(2.4, state.zoom + (e.deltaY < 0 ? 0.1 : -0.1)));
    paint();
  }, { passive: false });
  exportBtn.addEventListener('click', () => {
    if (!svg) return;
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', SVG_NS);
    const styles = getComputedStyle(document.body);
    const resolveVariables = value => String(value).replace(/var\((--[\w-]+)\)/g, (_, name) => styles.getPropertyValue(name).trim());
    for (const node of [clone, ...clone.querySelectorAll('*')]) {
      for (const attribute of [...node.attributes]) {
        if (attribute.value.includes('var(')) node.setAttribute(attribute.name, resolveVariables(attribute.value));
      }
    }
    const bg = svgEl('rect', { x: 0, y: 0, width: '100%', height: '100%', fill: resolveVariables('var(--surface)') });
    clone.insertBefore(bg, clone.firstChild);
    const source = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone);
    downloadBlob(source, 'image/svg+xml;charset=utf-8', `思维导图-${String(data.topic).slice(0, 20)}.svg`);
  });
  paint();
  return { destroy() { container.replaceChildren(); } };
}

/* ================= 生成 3 道验收题 ================= */

function localAcceptanceQuestions(sess) {
  const topic = sess?.topic || sess?.title || '当前主题';
  const msgs = sess?.messages || [];
  const keyPoint = firstSentence(msgs.find(m => m.role === 'tutor')?.text || '') || `理解「${topic}」的核心概念`;
  return [
    {
      type: 'single',
      stem: `本次「${topic}」学习中，导师给出的核心切入点是？`,
      options: [keyPoint.slice(0, 60), '先背下所有公式再理解含义', '跳过推导直接记结论', '只看二手转述不查原文'],
      answer: 'A',
      explanation: `会话导师开场强调：${keyPoint}。其余选项都是低效或违背循证原则的做法。`,
      source: '辅助学习 · Studio 验收题（本地提炼）',
      chapter: topic,
    },
    {
      type: 'judge',
      stem: `学习「${topic}」时，只需记住结论，无需核对原始依据。`,
      answer: false,
      explanation: '循证学习要求结论可溯源：核对原文 / 官方出处才能确认边界条件与适用范围，避免把二手转述当原始证据。',
      source: '辅助学习 · Studio 验收题（本地模板）',
      chapter: topic,
    },
    {
      type: 'single',
      stem: `检验自己是否真正掌握「${topic}」的最佳方式是？`,
      options: ['用自己的话向零基础的人讲清楚（费曼技巧）', '反复抄写笔记', '只看标准答案', '跳过卡住的推导'],
      answer: 'A',
      explanation: '费曼角色互换能暴露「黑话未解释 / 推导跳步 / 漏边界条件」，是检验理解深度的高效方式；抄写与看答案无法暴露理解缺口。',
      source: '辅助学习 · Studio 验收题（本地模板）',
      chapter: topic,
    },
  ];
}

export async function generateAcceptanceQuiz(sess, llmConfig) {
  const topic = sess?.topic || sess?.title || '当前主题';
  if (llmConfig?.baseUrl && llmConfig?.apiKey && llmConfig?.model) {
    try {
      const text = [
        `学习主题：${topic}`,
        ...(sess?.goals || []).map(g => `学习目标：${g.label}`),
        sess?.context ? `参考依据：\n${sess.context}` : '',
        ...(sess?.messages || []).slice(-8).map(m => `${m.role === 'tutor' ? '导师' : '学生'}：${m.text}`),
      ].filter(Boolean).join('\n').slice(0, 12000);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 90000);
      try {
        const res = await fetch('/api/quiz/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({ llm: llmConfig, text, count: 3, types: ['single', 'judge'], difficulty: '进阶' }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && Array.isArray(data.questions) && data.questions.length) {
          return { questions: data.questions.slice(0, 3), source: 'model' };
        }
      } finally { clearTimeout(timer); }
    } catch { /* 模型失败静默降级本地模板 */ }
  }
  return { questions: localAcceptanceQuestions(sess), source: 'local' };
}

/* ================= 导出 Markdown 笔记 ================= */

export function exportSessionNote(sess) {
  const topic = sess?.topic || sess?.title || '学习主题';
  const d = new Date();
  const lines = [
    `# 学习笔记 · ${topic}`, '',
    `- **导出时间**：${d.toLocaleString('zh-CN')}`,
    `- **来源**：循证辅助学习会话${sess?.courseName ? ' · ' + sess.courseName : ''}`,
    '', '## 学习目标', '',
  ];
  if (sess?.goals?.length) {
    sess.goals.forEach(g => lines.push(`- [${sess.completedGoalIds?.includes(g.id) ? 'x' : ' '}] ${g.label}`));
  } else lines.push('（本会话未设定目标）');
  lines.push('', '## 核心问答', '');
  const msgs = (sess?.messages || []).slice(0, 40);
  if (msgs.length) {
    msgs.forEach(m => lines.push(`**${m.role === 'tutor' ? '导师' : '我'}**：${String(m.text || '').trim()}`, ''));
  } else lines.push('（暂无对话）', '');
  const refs = String(sess?.context || '').split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  if (refs.length) {
    lines.push('## 参考依据', '');
    refs.forEach((p, i) => lines.push(`> [P${i + 1}] ${p.replace(/\n/g, '\n> ')}`, ''));
  }
  if (sess?.material) lines.push('## 挂载材料', '', sess.material, '');
  downloadBlob(lines.join('\n'), 'text/markdown;charset=utf-8', `学习笔记-${topic.slice(0, 20)}-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.md`);
}