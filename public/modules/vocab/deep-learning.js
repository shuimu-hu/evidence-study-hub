import * as store from './vocab-store.js';
import { installWordLookup } from './word-lookup.js';

import * as packDb from '../../src/pack-db.js';

const CORPUS_URL = new URL('assets/deep-corpus.json', import.meta.url).href;
const CUSTOM_CORPUS_KEY = 'evidenceVocab.customCorpus.v1';
let corpusPromise = null;

function readCustomCorpus() {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_CORPUS_KEY) || 'null');
    return {
      sentences: Array.isArray(raw?.sentences) ? raw.sentences : [],
      passages: Array.isArray(raw?.passages) ? raw.passages : [],
    };
  } catch { return { sentences: [], passages: [] }; }
}

/** 语料资源包按需加载：先查 IndexedDB 离线缓存（vocab:deep-corpus），未命中再 fetch；自动合并用户自定义语料 */
function loadCorpus() {
  if (!corpusPromise) {
    corpusPromise = (async () => {
      const cached = await packDb.getBlob('vocab:deep-corpus').catch(() => null);
      const data = cached?.data;
      if (data && Array.isArray(data.sentences) && Array.isArray(data.passages)) return data;
      const res = await fetch(CORPUS_URL);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      if (!Array.isArray(json?.sentences) || !Array.isArray(json?.passages)) throw new Error('语料包格式不正确');
      return json;
    })().catch(err => { corpusPromise = null; throw err; });
  }
  return corpusPromise.then(base => {
    const custom = readCustomCorpus();
    return {
      sentences: [...custom.sentences, ...base.sentences],
      passages: [...custom.passages, ...base.passages],
    };
  });
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function btn(cls, text, onClick, title) {
  const node = el('button', cls, text);
  node.type = 'button';
  if (title) node.title = title;
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

function select(cls, items, value, onChange) {
  const node = el('select', cls);
  for (const item of items) {
    const option = el('option', null, item.label);
    option.value = String(item.value);
    node.appendChild(option);
  }
  node.value = String(value);
  node.addEventListener('change', () => onChange(node.value));
  return node;
}

function blankRanges(text, words) {
  const lower = text.toLowerCase();
  let cursor = 0;
  return words.map(word => {
    const at = lower.indexOf(word.toLowerCase(), cursor);
    if (at < 0) return null;
    cursor = at + word.length;
    return { start: at, end: at + word.length, word };
  }).filter(Boolean).sort((a, b) => a.start - b.start);
}

export function mountDeepLearning(rootEl, hooks = {}) {
  const state = {
    mode: 'sentence', sentenceIndex: 0, highlight: true,
    checkedSentences: new Set(), translationDrafts: new Map(),
    passageIndex: 0, lineIndex: 0, dictationDrafts: new Map(),
    showOriginal: false, loop: false, rate: '1', accent: 'en-US',
    playing: false, paused: false, destroyed: false,
  };
  let utterance = null;
  let speechToken = 0;
  let lookupUninstall = null;
  let toastTimer = null;
  let corpus = null;
  let corpusLoading = true;
  let corpusError = '';

  function startLoad() {
    corpusLoading = true;
    corpusError = '';
    loadCorpus().then(data => {
      if (state.destroyed) return;
      corpus = data;
      corpusLoading = false;
      state.sentenceIndex = Math.min(state.sentenceIndex, Math.max(0, data.sentences.length - 1));
      state.passageIndex = Math.min(state.passageIndex, Math.max(0, data.passages.length - 1));
      state.lineIndex = 0;
      render();
    }).catch(err => {
      if (state.destroyed) return;
      corpusLoading = false;
      corpusError = err.message || '网络不可用';
      render();
    });
  }

  function toast(message, kind = 'ok') {
    let node = rootEl.querySelector('.vc-dl-toast');
    if (!node) {
      node = el('div', 'vc-dl-toast');
      rootEl.appendChild(node);
    }
    node.textContent = message;
    node.className = `vc-dl-toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.className = 'vc-dl-toast'; }, 2400);
  }

  function stopSpeech() {
    speechToken += 1;
    utterance = null;
    state.playing = false;
    state.paused = false;
    try { window.speechSynthesis?.cancel(); } catch { /* 浏览器不支持时保留听写功能 */ }
  }

  function render() {
    stopSpeech();
    if (lookupUninstall) { lookupUninstall(); lookupUninstall = null; }
    rootEl.textContent = '';
    const modeBar = el('div', 'vc-dl-modes');
    modeBar.appendChild(btn('vc-dl-mode' + (state.mode === 'sentence' ? ' active' : ''), '长难句精读', () => setMode('sentence')));
    modeBar.appendChild(btn('vc-dl-mode' + (state.mode === 'listening' ? ' active' : ''), '精听挖空', () => setMode('listening')));
    const topBar = el('div', 'vc-dl-topbar');
    topBar.appendChild(modeBar);
    if (hooks.onOpenImport) {
      topBar.appendChild(btn('vc-btn small', '+ 导入语料', () => hooks.onOpenImport?.('corpus')));
    }
    rootEl.appendChild(topBar);
    const content = el('div', 'vc-dl-content');
    rootEl.appendChild(content);
    if (corpusLoading) {
      content.appendChild(el('div', 'vc-loading', '精听与长难句语料加载中…'));
      return;
    }
    if (corpusError || !corpus) {
      const box = el('div', 'vc-error');
      box.appendChild(el('p', null, '语料加载失败：' + (corpusError || '未知错误')));
      box.appendChild(el('p', 'vc-muted', '可在「题库包」资源包中心下载「精听与长难句语料包」后断网使用，或联网重试。'));
      box.appendChild(btn('vc-btn small', '重试', startLoad));
      content.appendChild(box);
      return;
    }
    if (state.mode === 'sentence') renderSentenceMode(content);
    else renderListeningMode(content);
  }

  function setMode(mode) {
    state.mode = mode;
    render();
  }

  function currentSentence() {
    return corpus.sentences[state.sentenceIndex];
  }

  function renderSentenceMode(content) {
    const item = currentSentence();
    const picker = el('div', 'vc-dl-picker vc-dl-pills');
    picker.setAttribute('role', 'tablist');
    picker.setAttribute('aria-label', '选择长难句');
    corpus.sentences.forEach((s, i) => {
      const shortTag = String(s.tag || '').split(/[·・]/)[0].trim();
      const b = btn('vc-dl-pill' + (i === state.sentenceIndex ? ' active' : ''), `${String(i + 1).padStart(2, '0')} · ${shortTag}`, () => {
        state.sentenceIndex = i;
        render();
      }, `[${s.level}] ${s.tag}`);
      picker.appendChild(b);
    });
    content.appendChild(picker);

    const card = el('section', 'vc-dl-card');
    const meta = el('div', 'vc-dl-meta');
    meta.appendChild(el('span', 'vc-badge level', item.level));
    meta.appendChild(el('span', 'vc-chip hit', item.tag));
    meta.appendChild(el('span', 'vc-dl-count', `第 ${state.sentenceIndex + 1} / ${corpus.sentences.length} 句`));
    card.appendChild(meta);

    const tools = el('div', 'vc-dl-tools');
    const highlightBtn = btn('vc-btn small vc-dl-hlbtn' + (state.highlight ? ' active' : ''), state.highlight ? '✓ 主干高亮：开' : '主干高亮：关', () => {
      state.highlight = !state.highlight;
      render();
    });
    highlightBtn.setAttribute('aria-pressed', String(state.highlight));
    tools.appendChild(highlightBtn);
    tools.appendChild(btn('vc-btn small', '♪ 朗读本句', () => speakText(item.sentence)));
    tools.appendChild(btn('vc-btn small', '存复习卡', () => {
      hooks.onSaveReviewCard?.({
        front: item.sentence,
        back: item.translation,
        source: 'vocab-deep-reading',
        tags: [item.level, item.tag, '长难句'],
      });
      toast('已存入统一复习卡');
    }));
    tools.appendChild(btn('vc-btn small', '去辅助学习深讲此句', () => {
      hooks.onAskTutor?.({ type: 'sentence', ...item });
      toast('已发送到辅助学习');
    }));
    card.appendChild(tools);

    const sentenceText = el('p', 'vc-dl-sentence');
    appendSentence(sentenceText, item, state.highlight);
    card.appendChild(sentenceText);
    lookupUninstall = installWordLookup(sentenceText, {
      onAdded: entry => toast(`已加入生词本：${entry.word}`),
    });
    card.appendChild(el('div', 'vc-dl-legend'));
    const legend = card.lastElementChild;
    legend.appendChild(el('span', 'vc-dl-key backbone', '句子主干'));
    legend.appendChild(el('span', 'vc-dl-key modifier', '从句 / 修饰成分'));

    content.appendChild(card);

    const grid = el('div', 'vc-dl-grid');
    const backbone = el('section', 'vc-dl-subcard');
    backbone.appendChild(el('h4', null, '语法主干'));
    for (const [label, key] of [['主语 Subject', 'subject'], ['谓语 Verb', 'verb'], ['宾语 Object', 'object']]) {
      const row = el('div', 'vc-dl-backrow');
      row.appendChild(el('span', 'vc-dl-backlabel', label));
      row.appendChild(el('strong', null, item.backbone[key]));
      backbone.appendChild(row);
    }
    grid.appendChild(backbone);

    const modifiers = el('section', 'vc-dl-subcard');
    modifiers.appendChild(el('h4', null, '修饰成分说明'));
    for (const modifier of item.modifiers) {
      const row = el('div', 'vc-dl-modrow');
      row.appendChild(el('div', 'vc-dl-modtext', modifier.text));
      row.appendChild(el('div', 'vc-dl-modrole', modifier.role));
      modifiers.appendChild(row);
    }
    grid.appendChild(modifiers);
    content.appendChild(grid);

    const words = el('div', 'vc-dl-words');
    words.appendChild(el('h4', null, '核心考点词'));
    for (const keyword of item.keyWords) {
      const chip = el('span', 'vc-chip', `${keyword.word} · ${keyword.meaning}`);
      words.appendChild(chip);
    }
    content.appendChild(words);

    const practice = el('section', 'vc-dl-practice');
    practice.appendChild(el('h3', null, '逐句翻译自测'));
    const textarea = el('textarea', 'vc-textarea vc-dl-translation');
    textarea.rows = 4;
    textarea.placeholder = '先写下你的中文译文，再核对参考译文与核心语义点…';
    textarea.value = state.translationDrafts.get(item.id) || '';
    textarea.addEventListener('keydown', event => event.stopPropagation());
    practice.appendChild(textarea);

    const actions = el('div', 'vc-dl-tools');
    const checkBtn = btn('vc-btn primary', '核对译文', () => {
      if (!textarea.value.trim()) { toast('请先写下你的译文', 'warn'); return; }
      state.checkedSentences.add(item.id);
      render();
    });
    actions.appendChild(checkBtn);
    const llm = hooks.getLlmConfig?.('fast') || null;
    const aiBtn = btn('vc-btn', 'AI 翻译精评', () => reviewTranslation(item, textarea.value, aiBtn, aiResult), llm ? undefined : '配置模型后可启用 AI 精评；本地核对不受影响');
    aiBtn.disabled = !llm || !textarea.value.trim();
    textarea.addEventListener('input', () => {
      state.translationDrafts.set(item.id, textarea.value);
      aiBtn.disabled = !llm || !textarea.value.trim();
    });
    actions.appendChild(aiBtn);
    if (!llm) actions.appendChild(el('span', 'vc-muted', '未配置模型：可点右上角「模型与工具设置」，或先用本地参考译文核对。'));
    practice.appendChild(actions);

    const result = el('div', 'vc-dl-translation-result');
    if (state.checkedSentences.has(item.id)) {
      const compare = el('div', 'vc-dl-compare');
      const mine = el('div', 'vc-dl-comparecol');
      mine.appendChild(el('h4', null, '我的译文'));
      mine.appendChild(el('p', null, textarea.value.trim() || '（尚未填写）'));
      const reference = el('div', 'vc-dl-comparecol');
      reference.appendChild(el('h4', null, '参考地道译文'));
      reference.appendChild(el('p', null, item.translation));
      compare.append(mine, reference);
      result.appendChild(compare);
      const normalized = textarea.value.replace(/\s+/g, '');
      const hits = item.keyWords.filter(keyword => keyword.meaning.split(/[、，,；;]/).some(term => term.length >= 2 && normalized.includes(term)));
      result.appendChild(el('div', `vc-dl-hitline${hits.length ? ' ok' : ''}`, `核心语义点命中 ${hits.length} / ${item.keyWords.length}`));
      const hitWords = el('div', 'vc-dl-words');
      for (const keyword of item.keyWords) hitWords.appendChild(el('span', `vc-chip${hits.includes(keyword) ? ' hit' : ''}`, `${keyword.word} · ${keyword.meaning}${hits.includes(keyword) ? ' ✓' : ''}`));
      result.appendChild(hitWords);
    }
    practice.appendChild(result);
    const aiResult = el('div', 'vc-dl-airesult');
    practice.appendChild(aiResult);
    content.appendChild(practice);
  }

  function appendSentence(node, item, highlight) {
    node.textContent = '';
    const ranges = highlight
      ? item.modifiers.map(modifier => {
        const at = item.sentence.indexOf(modifier.text);
        return at >= 0 ? { start: at, end: at + modifier.text.length, ...modifier } : null;
      }).filter(Boolean).sort((a, b) => a.start - b.start)
      : [];
    const cuts = [...new Set([0, item.sentence.length, ...ranges.flatMap(range => [range.start, range.end])])].sort((a, b) => a - b);
    for (let i = 0; i < cuts.length - 1; i += 1) {
      const start = cuts[i], end = cuts[i + 1];
      if (start >= end) continue;
      const modifier = ranges.find(range => range.start <= start && range.end >= end);
      if (!highlight) node.appendChild(document.createTextNode(item.sentence.slice(start, end)));
      else if (!modifier) node.appendChild(el('span', 'vc-dl-backbone', item.sentence.slice(start, end)));
      else {
        const span = el('span', 'vc-dl-modifier', item.sentence.slice(start, end));
        span.title = modifier.role;
        node.appendChild(span);
      }
    }
    if (!highlight) node.textContent = item.sentence;
  }

  function speakText(text) {
    try {
      if (!('speechSynthesis' in window)) { toast('当前浏览器不支持语音合成，可使用原文对照听写', 'warn'); return; }
      window.speechSynthesis.cancel();
      const next = new SpeechSynthesisUtterance(text);
      next.lang = state.accent;
      next.rate = Number(state.rate);
      const voice = window.speechSynthesis.getVoices().find(v => v.lang.replace('_', '-').toLowerCase().startsWith(state.accent.toLowerCase()));
      if (voice) next.voice = voice;
      window.speechSynthesis.speak(next);
    } catch { toast('语音启动失败，请检查浏览器语音设置', 'warn'); }
  }

  async function reviewTranslation(item, translation, button, resultBox) {
    button.disabled = true;
    button.textContent = 'AI 精评中…';
    resultBox.textContent = '';
    try {
      const response = await fetch('/api/vocab/assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'translation', level: item.level, sentence: item.sentence,
          userTranslation: translation, reference: item.translation,
          llm: hooks.getLlmConfig?.('fast') || null,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      resultBox.appendChild(el('div', 'vc-dl-aianswer', String(data.answer || '模型未返回精评内容')));
    } catch (error) {
      resultBox.appendChild(el('div', 'vc-dl-aianswer bad', `AI 精评暂不可用：${error.message}。本地参考译文与语义点核对仍可使用。`));
    } finally {
      button.disabled = false;
      button.textContent = 'AI 翻译精评';
    }
  }

  function currentPassage() {
    return corpus.passages[state.passageIndex];
  }

  function currentLine() {
    return currentPassage().sentences[state.lineIndex];
  }

  function lineKey() {
    return `${currentPassage().id}:${state.lineIndex}`;
  }

  function renderListeningMode(content) {
    const passage = currentPassage();
    const picker = el('div', 'vc-dl-picker vc-dl-pills');
    picker.setAttribute('role', 'tablist');
    picker.setAttribute('aria-label', '选择精听短文');
    corpus.passages.forEach((item, index) => {
      const b = btn('vc-dl-pill' + (index === state.passageIndex ? ' active' : ''), `${String(index + 1).padStart(2, '0')} · ${item.title}`, () => {
        state.passageIndex = index;
        state.lineIndex = 0;
        render();
      }, `[${item.level}] ${item.title}`);
      picker.appendChild(b);
    });
    content.appendChild(picker);

    const lineNav = el('div', 'vc-dl-nav');
    lineNav.appendChild(btn('vc-btn small', '← 上一句', () => {
      if (state.lineIndex >0) { state.lineIndex -= 1; render(); }
    }));
    lineNav.appendChild(el('span', 'vc-dl-count', `${passage.level} · 第 ${state.lineIndex + 1} / ${passage.sentences.length} 句`));
    lineNav.appendChild(btn('vc-btn small', '下一句 →', () => {
      if (state.lineIndex < passage.sentences.length - 1) { state.lineIndex += 1; render(); }
    }));
    content.appendChild(lineNav);

    const player = el('section', 'vc-dl-player');
    player.appendChild(el('h3', null, passage.title));
    const controls = el('div', 'vc-dl-playercontrols');
    const playBtn = btn('vc-btn primary', state.paused ? '继续播放' : '▶ 播放', () => {
      if (!('speechSynthesis' in window)) { toast('当前浏览器不支持 Web Speech API，仍可对照原文完成听写', 'warn'); return; }
      if (state.paused) {
        window.speechSynthesis.resume();
        state.paused = false;
        renderPlayerState(playBtn, pauseBtn, status);
        return;
      }
      speakCurrentLine(playBtn, pauseBtn, status);
    });
    playBtn.disabled = state.playing && !state.paused;
    const pauseBtn = btn('vc-btn', state.paused ? '▶ 继续' : '❚❚ 暂停', () => {
      if (!state.playing) return;
      if (state.paused) {
        window.speechSynthesis.resume();
        state.paused = false;
      } else {
        window.speechSynthesis.pause();
        state.paused = true;
      }
      renderPlayerState(playBtn, pauseBtn, status);
    });
    pauseBtn.disabled = !state.playing;
    controls.append(playBtn, pauseBtn, btn('vc-btn', '■ 停止', () => {
      stopSpeech();
      renderPlayerState(playBtn, pauseBtn, status);
    }));

    const loopLabel = el('label', 'vc-check');
    const loop = el('input');
    loop.type = 'checkbox';
    loop.checked = state.loop;
    loop.addEventListener('change', () => { state.loop = loop.checked; });
    loopLabel.append(loop, document.createTextNode(' 单句循环'));
    controls.appendChild(loopLabel);

    const rate = select('vc-select', [
      { value: '0.7', label: '0.7x' }, { value: '0.85', label: '0.85x' },
      { value: '1', label: '1.0x' }, { value: '1.2', label: '1.2x' },
    ], state.rate, value => {
      state.rate = value;
      if (state.playing) speakCurrentLine(playBtn, pauseBtn, status);
    });
    rate.setAttribute('aria-label', '语速');
    controls.appendChild(rate);
    const accent = select('vc-select', [
      { value: 'en-US', label: '美式口音' }, { value: 'en-GB', label: '英式口音' },
    ], state.accent, value => {
      state.accent = value;
      if (state.playing) speakCurrentLine(playBtn, pauseBtn, status);
    });
    accent.setAttribute('aria-label', '口音');
    controls.appendChild(accent);
    player.appendChild(controls);
    const status = el('div', 'vc-dl-playerstatus', '点击播放，使用浏览器自带语音朗读当前句。');
    player.appendChild(status);
    content.appendChild(player);

    const dictation = el('section', 'vc-dl-dictation');
    dictation.appendChild(el('h3', null, '挖空听写'));
    const line = currentLine();
    const sentence = el('p', 'vc-dl-dictsentence');
    const ranges = blankRanges(line.text, line.blanks);
    const inputs = [];
    let cursor = 0;
    ranges.forEach((range, index) => {
      sentence.appendChild(document.createTextNode(line.text.slice(cursor, range.start)));
      const input = el('input', 'vc-dl-blank');
      input.type = 'text';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.setAttribute('aria-label', `第 ${index + 1} 空`);
      input.style.width = `${Math.max(7, range.word.length + 2)}ch`;
      const saved = state.dictationDrafts.get(lineKey()) || [];
      input.value = saved[index] || '';
      input.addEventListener('input', () => {
        const values = state.dictationDrafts.get(lineKey()) || [];
        values[index] = input.value;
        state.dictationDrafts.set(lineKey(), values);
        input.classList.remove('correct', 'wrong');
        input.removeAttribute('aria-invalid');
        accuracy.textContent = '';
        addWrongBtn.disabled = true;
      });
      inputs.push(input);
      sentence.appendChild(input);
      cursor = range.end;
    });
    sentence.appendChild(document.createTextNode(line.text.slice(cursor)));
    dictation.appendChild(sentence);

    const original = el('p', 'vc-dl-original', line.text);
    original.hidden = !state.showOriginal;
    dictation.appendChild(original);
    const dictationTools = el('div', 'vc-dl-tools');
    const accuracy = el('span', 'vc-dl-accuracy');
    const addWrongBtn = btn('vc-btn small', '将错词加入生词本', () => addWrongWords(ranges, inputs), '答错后可将错词一键加入生词本');
    addWrongBtn.disabled = true;
    dictationTools.appendChild(btn('vc-btn small primary', '检查拼写', () => {
      let correct = 0;
      const wrong = [];
      inputs.forEach((input, index) => {
        const ok = input.value.trim().toLowerCase() === ranges[index].word.toLowerCase();
        input.classList.toggle('correct', ok);
        input.classList.toggle('wrong', !ok);
        input.setAttribute('aria-invalid', String(!ok));
        if (ok) correct += 1;
        else wrong.push(ranges[index].word);
      });
      accuracy.textContent = `正确率 ${Math.round(correct / inputs.length * 100)}%（${correct} / ${inputs.length}）`;
      accuracy.className = `vc-dl-accuracy ${correct === inputs.length ? 'ok' : 'bad'}`;
      addWrongBtn.disabled = wrong.length === 0;
      addWrongBtn.onclick = () => addWrongWords(ranges.filter((range, index) => !inputs[index].value || inputs[index].value.trim().toLowerCase() !== range.word.toLowerCase()));
    }));
    dictationTools.appendChild(btn('vc-btn small', state.showOriginal ? '隐藏原文' : '显示原文', () => {
      state.showOriginal = !state.showOriginal;
      render();
    }));
    dictationTools.appendChild(addWrongBtn);
    dictationTools.appendChild(accuracy);
    dictation.appendChild(dictationTools);
    dictation.appendChild(el('div', 'vc-tip', '填写时忽略大小写；点击「检查拼写」逐空标绿 / 标红。显示原文后再播放，可核对连读与弱读。'));
    content.appendChild(dictation);
  }

  function renderPlayerState(playBtn, pauseBtn, status) {
    playBtn.textContent = state.paused ? '继续播放' : '▶ 播放';
    playBtn.disabled = state.playing && !state.paused;
    pauseBtn.textContent = state.paused ? '▶ 继续' : '⏸ 暂停';
    pauseBtn.disabled = !state.playing;
    status.textContent = state.playing ? (state.paused ? '已暂停，点击继续。' : '正在播放当前句…') : '点击播放，使用浏览器自带语音朗读当前句。';
  }

  function speakCurrentLine(playBtn, pauseBtn, status) {
    try {
      window.speechSynthesis.cancel();
      const token = ++speechToken;
      const line = currentLine();
      const next = new SpeechSynthesisUtterance(line.text);
      next.lang = state.accent;
      next.rate = Number(state.rate);
      const voice = window.speechSynthesis.getVoices().find(v => v.lang.replace('_', '-').toLowerCase().startsWith(state.accent.toLowerCase()));
      if (voice) next.voice = voice;
      next.onstart = () => {
        if (token !== speechToken || state.destroyed) return;
        state.playing = true;
        state.paused = false;
        renderPlayerState(playBtn, pauseBtn, status);
      };
      next.onend = () => {
        if (token !== speechToken || state.destroyed) return;
        state.playing = false;
        state.paused = false;
        if (state.loop) {
          speakCurrentLine(playBtn, pauseBtn, status);
          return;
        }
        if (state.lineIndex < currentPassage().sentences.length - 1) {
          state.lineIndex += 1;
          render();
        } else {
          renderPlayerState(playBtn, pauseBtn, status);
          toast('本篇精听完成，可显示原文核对或重听单句');
        }
      };
      next.onerror = () => {
        if (token !== speechToken || state.destroyed) return;
        state.playing = false;
        state.paused = false;
        renderPlayerState(playBtn, pauseBtn, status);
        toast('浏览器未能播放语音，请检查系统语音设置', 'warn');
      };
      utterance = next;
      state.playing = true;
      renderPlayerState(playBtn, pauseBtn, status);
      window.speechSynthesis.speak(next);
    } catch {
      state.playing = false;
      state.paused = false;
      renderPlayerState(playBtn, pauseBtn, status);
      toast('语音启动失败，请检查浏览器语音设置', 'warn');
    }
  }

  async function addWrongWords(ranges) {
    if (!ranges.length) return;
    try { await store.ensureLexicon(); } catch { /* 未命中词库仍可手动收录 */ }
    let count = 0;
    for (const range of ranges) {
      const hit = store.lookupWord(range.word);
      const saved = store.addExternalWord({
        word: range.word,
        trans: hit?.entry.trans || [],
        phrases: hit?.entry.phrases || [],
        contextSentence: currentLine().text,
        contextSource: `精听挖空 · ${currentPassage().title}`,
        source: 'dictation',
      });
      if (saved) count += 1;
    }
    toast(`已将 ${count} 个错词加入生词本`);
  }

  startLoad();
  render();

  return {
    destroy() {
      state.destroyed = true;
      stopSpeech();
      if (lookupUninstall) lookupUninstall();
      clearTimeout(toastTimer);
      rootEl.textContent = '';
    },
    reloadCorpus() { startLoad(); },
    switchTab(tab) {
      state.mode = tab === 'listening' ? 'listening' : 'sentence';
      render();
    },
  };
}
