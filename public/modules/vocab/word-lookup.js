/**
 * word-lookup.js — 全站可复用的划词查词浮层组件
 * installWordLookup(containerEl, hooks)：选中英文单词即弹本地词库卡片。
 * hooks: { onAdded(entry), onLookup(hit|null, word) }
 * 依赖 vocab.css 中的 .word-lookup-pop 样式。
 */

import { ensureLexicon, isLexiconReady, lookupWord, addExternalWord, isInNotebook } from './vocab-store.js';

const BOOK_LABELS = { cet4: 'CET-4', cet6: 'CET-6', kaoyan: '考研' };

let popEl = null;
let activeContainer = null;
const installed = new Set();

function speak(text, lang) {
  try {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = 0.95;
    const voice = window.speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-').toLowerCase().startsWith(lang.toLowerCase()));
    if (voice) u.voice = voice;
    window.speechSynthesis.speak(u);
  } catch { /* 语音不可用时忽略 */ }
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function ensurePop() {
  if (popEl && document.body.contains(popEl)) return popEl;
  popEl = el('div', 'word-lookup-pop');
  popEl.setAttribute('role', 'dialog');
  popEl.style.display = 'none';
  document.body.appendChild(popEl);
  return popEl;
}

function hidePop() {
  if (popEl) popEl.style.display = 'none';
  activeContainer = null;
}

function positionPop(rect) {
  const pop = ensurePop();
  pop.style.display = 'block';
  pop.style.visibility = 'hidden';
  const pw = pop.offsetWidth;
  const ph = pop.offsetHeight;
  let left = rect.left + rect.width / 2 - pw / 2;
  let top = rect.bottom + 8;
  left = Math.max(8, Math.min(left, window.innerWidth - pw - 8));
  if (top + ph > window.innerHeight - 8) top = Math.max(8, rect.top - ph - 8);
  pop.style.left = `${Math.round(left + window.scrollX)}px`;
  pop.style.top = `${Math.round(top + window.scrollY)}px`;
  pop.style.visibility = 'visible';
}

function renderPop(word, hit, rect, hooks, ctx) {
  const pop = ensurePop();
  pop.textContent = '';

  const head = el('div', 'wl-head');
  head.appendChild(el('span', 'wl-word', hit ? hit.entry.word : word));
  const btnGB = el('button', 'wl-btn wl-say', '英 ♪ ');
  btnGB.type = 'button';
  btnGB.title = '英式发音 (en-GB)';
  btnGB.addEventListener('click', () => speak(hit ? hit.entry.word : word, 'en-GB'));
  const btnUS = el('button', 'wl-btn wl-say', '美 ♪ ');
  btnUS.type = 'button';
  btnUS.title = '美式发音 (en-US)';
  btnUS.addEventListener('click', () => speak(hit ? hit.entry.word : word, 'en-US'));
  head.appendChild(btnGB);
  head.appendChild(btnUS);
  const close = el('button', 'wl-btn wl-close', '✕');
  close.type = 'button';
  close.title = '关闭';
  close.addEventListener('click', hidePop);
  head.appendChild(close);
  pop.appendChild(head);

  const body = el('div', 'wl-body');
  if (hit) {
    const meta = el('div', 'wl-lemma');
    if (hit.lemma) meta.appendChild(document.createTextNode(`原形: ${hit.lemma} · `));
    meta.appendChild(document.createTextNode('收录于 '));
    for (const b of hit.books) meta.appendChild(el('span', `wl-book wl-book-${b}`, BOOK_LABELS[b] || b.toUpperCase()));
    body.appendChild(meta);
    const trans = hit.entry.trans.slice(0, 4);
    if (trans.length === 0) body.appendChild(el('div', 'wl-muted', '（词库暂无释义，可手动记入生词本）'));
    for (const t of trans) {
      const line = el('div', 'wl-trans');
      if (t.pos) line.appendChild(el('span', 'wl-pos', t.pos + '.'));
      line.appendChild(el('span', 'wl-meaning', t.meaning));
      body.appendChild(line);
    }
    for (const p of hit.entry.phrases.slice(0, 3)) {
      const line = el('div', 'wl-phrase');
      line.appendChild(el('span', 'wl-phrase-en', p.en));
      line.appendChild(el('span', 'wl-phrase-zh', p.zh));
      body.appendChild(line);
    }
  } else {
    body.appendChild(el('div', 'wl-muted', '未在 CET-4 / CET-6 / 考研词库（13,582 词）中命中，可直接手动记入生词本。'));
  }
  if (ctx && ctx.sentence) {
    const ctxBox = el('div', 'wl-ctx');
    ctxBox.appendChild(el('div', 'wl-ctx-label', `初遇原句${ctx.source ? ' · ' + ctx.source : ''}`));
    ctxBox.appendChild(el('div', 'wl-ctx-text', ctx.sentence));
    body.appendChild(ctxBox);
  }
  pop.appendChild(body);

  const foot = el('div', 'wl-foot');
  const addBtn = el('button', 'wl-btn wl-add');
  addBtn.type = 'button';
  const already = isInNotebook(hit ? hit.entry.word : word);
  addBtn.textContent = already ? '✓ 已在生词本' : '+ 加入生词本';
  addBtn.disabled = already;
  addBtn.addEventListener('click', () => {
    const ctxFields = ctx && ctx.sentence ? {
      contextSentence: ctx.sentence,
      contextSource: ctx.source || '',
      ...(ctx.sourceUid ? { sourceUid: ctx.sourceUid } : {}),
    } : {};
    const entry = hit
      ? { word: hit.entry.word, trans: hit.entry.trans, phrases: hit.entry.phrases, source: 'lookup', ...ctxFields }
      : { word, source: 'manual', note: '划词手动收录（词库未命中）', ...ctxFields };
    const saved = addExternalWord(entry);
    if (saved) {
      addBtn.textContent = '✓ 已加入生词本';
      addBtn.disabled = true;
      hooks.onAdded?.(saved);
    }
  });
  foot.appendChild(addBtn);
  pop.appendChild(foot);

  positionPop(rect);
  hooks.onLookup?.(hit, word);
}

const BLOCK_TAGS = new Set(['P', 'LI', 'BLOCKQUOTE', 'TD', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'ARTICLE']);
const BLOCK_CLASS = /(^|\s)(qz-para|qz-ptext|vc-para|para|sentence|qz-stem)(\s|$)/;

function nearestBlock(node, container) {
  let elNode = node.nodeType === 3 ? node.parentElement : node;
  let fallback = elNode;
  while (elNode && elNode !== container) {
    if (BLOCK_TAGS.has(elNode.tagName) || BLOCK_CLASS.test(elNode.className || '')) return elNode;
    elNode = elNode.parentElement;
  }
  return fallback && fallback !== container ? fallback : null;
}

function extractSentence(block, word) {
  const full = String(block.textContent || '').replace(/\s+/g, ' ').trim();
  if (!full) return '';
  const re = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  const parts = full.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) || [full];
  let s = (parts.find((x) => re.test(x)) || full).trim();
  if (s.length > 240) {
    const orig = s;
    const idx = Math.max(0, orig.search(re));
    let start = Math.max(0, idx - 100);
    let end = Math.min(orig.length, start + 238);
    if (end - start < 238) start = Math.max(0, end - 238);
    s = (start > 0 ? '…' : '') + orig.slice(start, end).trim() + (end < orig.length ? '…' : '');
  }
  return s;
}

function headingText(elm) {
  const title = elm.querySelector?.('.qz-passage-title');
  return (title || elm).textContent.replace(/\s+/g, ' ').trim().slice(0, 60);
}

function extractSource(block, container) {
  const view = container.closest('.view') || container;
  const viewLabel = view.getAttribute('aria-label') || '';
  let heading = '';
  let node = block;
  while (node && node !== container && !heading) {
    let sib = node.previousElementSibling;
    while (sib) {
      if (/^(H1|H2|H3|H4)$/.test(sib.tagName) || /(^|\s)(vc-subtitle|qz-passage-title|qz-passage-head|qz-title|qz-bank-title)(\s|$)/.test(sib.className || '')) {
        heading = headingText(sib);
        break;
      }
      const inner = sib.querySelector?.('.qz-passage-title, h1, h2, h3, h4, .vc-subtitle, .qz-passage-head');
      if (inner) { heading = headingText(inner); break; }
      sib = sib.previousElementSibling;
    }
    node = node.parentElement;
  }
  return [viewLabel, heading].filter(Boolean).join(' · ').slice(0, 120);
}

function handleSelection(container, hooks) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return;
  const text = sel.toString().trim();
  if (!/^[A-Za-z][A-Za-z'-]{0,29}$/.test(text)) return;
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return;
  if (!isLexiconReady()) {
    // 词书按需加载：首次真正划词时才拉取词库，避免应用启动即下载整本大词书
    ensureLexicon()
      .catch(() => {})
      .then(() => {
        const now = window.getSelection();
        if (!now || now.isCollapsed || now.toString().trim() !== text) return;
        showPop(container, hooks, text, rect);
      });
    return;
  }
  showPop(container, hooks, text, rect);
}

function showPop(container, hooks, text, rect) {
  const hit = lookupWord(text);
  let ctx = null;
  const sel = window.getSelection();
  const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
  const block = range ? nearestBlock(range.commonAncestorContainer, container) : null;
  if (block) {
    const sentence = extractSentence(block, hit ? hit.entry.word : text);
    const quizHost = block.closest('[data-quiz-uid]');
    if (sentence) ctx = {
      sentence,
      source: extractSource(block, container),
      ...(quizHost?.dataset.quizUid ? { sourceUid: quizHost.dataset.quizUid } : {}),
    };
  }
  activeContainer = container;
  renderPop(text, hit, rect, hooks, ctx);
}

/**
 * 在指定容器启用划词查词。返回卸载函数。
 * 可多次调用不同容器；浮层全局单例。
 */
export function installWordLookup(containerEl, hooks = {}) {
  if (!containerEl || installed.has(containerEl)) return () => {};
  installed.add(containerEl);

  const onMouseUp = (e) => {
    if (popEl && popEl.contains(e.target)) return;
    setTimeout(() => handleSelection(containerEl, hooks), 0);
  };
  const onKeydown = (e) => {
    if (e.key === 'Escape') hidePop();
  };
  const onDocDown = (e) => {
    if (popEl && popEl.style.display !== 'none' && !popEl.contains(e.target) && !containerEl.contains(e.target)) hidePop();
  };
  const onScroll = () => {
    if (activeContainer === containerEl) hidePop();
  };

  containerEl.addEventListener('mouseup', onMouseUp);
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('mousedown', onDocDown);
  window.addEventListener('scroll', onScroll, true);

  return function uninstall() {
    installed.delete(containerEl);
    containerEl.removeEventListener('mouseup', onMouseUp);
    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('mousedown', onDocDown);
    window.removeEventListener('scroll', onScroll, true);
    if (activeContainer === containerEl) hidePop();
  };
}

export function hideWordLookup() {
  hidePop();
}