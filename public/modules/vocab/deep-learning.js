import * as store from './vocab-store.js';
import { installWordLookup } from './word-lookup.js';

export const DEEP_SENTENCES = [
  {
    id: 's1', level: 'CET-4', tag: '定语从句 · 主干识别',
    sentence: 'The library, which was rebuilt last year, has become a popular place where students exchange ideas.',
    backbone: { subject: 'The library', verb: 'has become', object: 'a popular place' },
    modifiers: [
      { text: 'which was rebuilt last year', role: '非限制性定语从句，补充说明图书馆去年重建' },
      { text: 'where students exchange ideas', role: '定语从句，修饰 place，说明学生交流的场所' },
    ],
    translation: '这座去年重建的图书馆已成为学生交流思想的热门场所。',
    keyWords: [
      { word: 'rebuild', meaning: '重建' },
      { word: 'exchange', meaning: '交流、交换' },
      { word: 'popular', meaning: '受欢迎的' },
    ],
  },
  {
    id: 's2', level: 'CET-4', tag: '非谓语动词 · 过去分词作状语',
    sentence: 'Encouraged by her teacher, Mia volunteered to explain the difficult experiment to her classmates.',
    backbone: { subject: 'Mia', verb: 'volunteered', object: 'to explain the difficult experiment' },
    modifiers: [
      { text: 'Encouraged by her teacher', role: '过去分词短语作原因状语，Mia 是“被鼓励”的逻辑主语' },
      { text: 'to explain the difficult experiment to her classmates', role: '动词不定式作 volunteered 的宾语，说明主动做的事' },
    ],
    translation: '受到老师的鼓励，米娅主动向同学们讲解这项难度较高的实验。',
    keyWords: [
      { word: 'encourage', meaning: '鼓励' },
      { word: 'volunteer', meaning: '主动做、志愿做' },
      { word: 'explain', meaning: '解释、讲解' },
    ],
  },
  {
    id: 's3', level: 'CET-4', tag: '部分倒装 · not until',
    sentence: 'Not until the final draft did Nora realize how carefully she had planned her research.',
    backbone: { subject: 'Nora', verb: 'realize', object: 'how carefully she had planned her research' },
    modifiers: [
      { text: 'Not until the final draft', role: '否定意义时间状语置于句首，主句使用部分倒装 did Nora realize' },
      { text: 'how carefully she had planned her research', role: '宾语从句，说明 Nora 意识到的具体内容' },
    ],
    translation: '直到最终稿，诺拉才意识到自己的研究规划得多么周密。',
    keyWords: [
      { word: 'final', meaning: '最终的' },
      { word: 'realize', meaning: '意识到' },
      { word: 'carefully', meaning: '周密地、仔细地' },
    ],
  },
  {
    id: 's4', level: 'CET-6', tag: '同位语 + 定语从句',
    sentence: 'Dr. Chen, a marine biologist at the university, argues that plastic pollution threatens creatures living in the deepest ocean trenches.',
    backbone: { subject: 'Dr. Chen', verb: 'argues', object: 'that plastic pollution threatens creatures' },
    modifiers: [
      { text: 'a marine biologist at the university', role: '同位语，补充说明 Dr. Chen 的身份' },
      { text: 'that plastic pollution threatens creatures', role: 'that 引导宾语从句，给出 Dr. Chen 的论点' },
      { text: 'living in the deepest ocean trenches', role: '现在分词短语作后置定语，修饰 creatures' },
    ],
    translation: '陈博士是这所大学的海洋生物学家，他认为塑料污染威胁着生活在最深海沟中的生物。',
    keyWords: [
      { word: 'marine', meaning: '海洋的' },
      { word: 'pollution', meaning: '污染' },
      { word: 'threaten', meaning: '威胁' },
    ],
  },
  {
    id: 's5', level: 'CET-6', tag: '非谓语 + 同位语从句',
    sentence: 'Published in a leading journal, the study challenges the assumption that older adults cannot adapt to new technology.',
    backbone: { subject: 'the study', verb: 'challenges', object: 'the assumption' },
    modifiers: [
      { text: 'Published in a leading journal', role: '过去分词短语作状语， study 是“被发表”的逻辑主语' },
      { text: 'that older adults cannot adapt to new technology', role: '同位语从句，解释 assumption 的具体内容' },
    ],
    translation: '这项发表在一流期刊上的研究挑战了老年人无法适应新技术的假设。',
    keyWords: [
      { word: 'leading', meaning: '一流的、领先的' },
      { word: 'assumption', meaning: '假设' },
      { word: 'adapt', meaning: '适应' },
    ],
  },
  {
    id: 's6', level: 'CET-6', tag: '强调句 · It is ... that ...',
    sentence: 'It is the willingness to revise one’s ideas, rather than talent alone, that enables researchers to make lasting progress.',
    backbone: { subject: 'the willingness to revise one’s ideas', verb: 'enables', object: 'researchers to make lasting progress' },
    modifiers: [
      { text: 'It is', role: '强调句框架开头，与后面的 that 构成 It is ... that ...' },
      { text: 'rather than talent alone', role: '插入语，表示“而不是仅凭天赋”，排除另一因素' },
      { text: 'that enables researchers to make lasting progress', role: '强调句的剩余部分， that 之后恢复完整主谓结构' },
    ],
    translation: '正是愿意修正自己想法的态度，而不是仅凭天赋，使研究人员能够取得持久进步。',
    keyWords: [
      { word: 'willingness', meaning: '意愿、愿意' },
      { word: 'revise', meaning: '修正、修订' },
      { word: 'lasting', meaning: '持久的' },
    ],
  },
  {
    id: 's7', level: '考研', tag: '部分倒装 · only when',
    sentence: 'Only when students question the evidence behind a claim can they develop independent judgment.',
    backbone: { subject: 'they', verb: 'can develop', object: 'independent judgment' },
    modifiers: [
      { text: 'Only when students question the evidence behind a claim', role: 'Only + 时间状语从句置于句首，主句使用部分倒装 can they develop' },
      { text: 'behind a claim', role: '介词短语作后置定语，修饰 evidence' },
    ],
    translation: '只有当学生质疑一个论断背后的证据时，他们才能形成独立判断。',
    keyWords: [
      { word: 'question', meaning: '质疑、怀疑' },
      { word: 'evidence', meaning: '证据' },
      { word: 'independent', meaning: '独立的' },
    ],
  },
  {
    id: 's8', level: '考研', tag: '虚拟语气 · 倒装省略 if',
    sentence: 'Were the results confirmed by independent studies, the conclusion would be more persuasive than it is today.',
    backbone: { subject: 'the conclusion', verb: 'would be', object: 'more persuasive' },
    modifiers: [
      { text: 'Were the results confirmed by independent studies', role: 'if 从句的虚拟倒装形式，表示与现在事实相反的假设' },
      { text: 'than it is today', role: '比较状语从句，说明与当前情况作比较' },
    ],
    translation: '如果这些结果得到独立研究的证实，该结论会比目前更具说服力。',
    keyWords: [
      { word: 'confirm', meaning: '证实、确认' },
      { word: 'independent', meaning: '独立的' },
      { word: 'persuasive', meaning: '有说服力的' },
    ],
  },
];

export const LISTENING_PASSAGES = [
  {
    id: 'p1', level: 'CET-4', title: '校园学习习惯',
    sentences: [
      { text: 'A regular study schedule helps students review lessons before they forget important details.', translation: '规律的学习计划能帮助学生在忘记重要细节之前复习功课。', blanks: ['regular', 'schedule', 'details'] },
      { text: 'When a difficult topic appears, discussing it with classmates often makes the explanation clearer.', translation: '当出现难题时，与同学讨论往往能让解释更清楚。', blanks: ['difficult', 'discussing', 'clearer'] },
    ],
  },
  {
    id: 'p2', level: 'CET-4', title: '城市图书馆新服务',
    sentences: [
      { text: 'The city library has extended its opening hours so that more residents can use its resources.', translation: '城市图书馆延长了开放时间，让更多居民能够使用其资源。', blanks: ['extended', 'residents', 'resources'] },
      { text: 'Volunteers also offer digital workshops for older people who want to learn how to borrow e-books.', translation: '志愿者还为想学习如何借阅电子书的老年人提供数字工作坊。', blanks: ['Volunteers', 'digital', 'borrow'] },
    ],
  },
  {
    id: 'p3', level: 'CET-6', title: '睡眠与记忆巩固',
    sentences: [
      { text: 'Researchers suggest that adequate sleep strengthens the neural connections formed during learning.', translation: '研究人员认为，充足的睡眠能加强学习过程中形成的神经连接。', blanks: ['adequate', 'strengthens', 'neural'] },
      { text: 'Without enough rest, students may retain new information less effectively even after studying for several hours.', translation: '没有足够休息，学生即使学习数小时，也可能无法有效记住新信息。', blanks: ['retain', 'effectively', 'information'] },
    ],
  },
  {
    id: 'p4', level: 'CET-6', title: '远程办公与团队协作',
    sentences: [
      { text: 'Flexible working arrangements can improve productivity, but they require clear communication and mutual trust.', translation: '灵活的工作安排可以提高生产力，但需要清晰的沟通与相互信任。', blanks: ['Flexible', 'productivity', 'mutual'] },
      { text: 'Managers should evaluate employees by the quality of their contributions rather than by the time spent online.', translation: '管理者应根据员工贡献的质量而非在线时长来评价他们。', blanks: ['evaluate', 'contributions', 'rather'] },
    ],
  },
  {
    id: 'p5', level: '考研', title: '学术证据的可靠性',
    sentences: [
      { text: 'A convincing argument must rely on evidence that is relevant, sufficient, and open to verification.', translation: '一个有说服力的论点必须依据相关、充分且可验证的证据。', blanks: ['convincing', 'sufficient', 'verification'] },
      { text: 'If a conclusion conflicts with repeated observations, researchers should reconsider their original assumptions.', translation: '如果结论与反复观察相冲突，研究人员应重新审视其最初假设。', blanks: ['conflicts', 'observations', 'assumptions'] },
    ],
  },
  {
    id: 'p6', level: '考研', title: '技术变革与社会适应',
    sentences: [
      { text: 'Technological progress may displace certain jobs while creating new occupations that demand different skills.', translation: '技术进步可能取代某些工作，同时创造需要不同技能的新职业。', blanks: ['displace', 'occupations', 'demand'] },
      { text: 'Continuous education therefore becomes essential for workers who need to adapt to a rapidly changing labor market.', translation: '因此，对于需要适应快速变化的劳动力市场的劳动者来说，继续教育至关重要。', blanks: ['Continuous', 'essential', 'adapt'] },
    ],
  },
];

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
    rootEl.appendChild(el('div', 'vc-tip', '免 API Key 全可用：长难句拆解、逐句翻译自测、浏览器语音精听与挖空判分均在本机完成。'));
    const modeBar = el('div', 'vc-dl-modes');
    modeBar.appendChild(btn('vc-dl-mode' + (state.mode === 'sentence' ? ' active' : ''), '📚 长难句精读', () => setMode('sentence')));
    modeBar.appendChild(btn('vc-dl-mode' + (state.mode === 'listening' ? ' active' : ''), '🎧 精听挖空', () => setMode('listening')));
    rootEl.appendChild(modeBar);
    const content = el('div', 'vc-dl-content');
    rootEl.appendChild(content);
    if (state.mode === 'sentence') renderSentenceMode(content);
    else renderListeningMode(content);
  }

  function setMode(mode) {
    state.mode = mode;
    render();
  }

  function currentSentence() {
    return DEEP_SENTENCES[state.sentenceIndex];
  }

  function renderSentenceMode(content) {
    const item = currentSentence();
    const picker = select('vc-select wide vc-dl-picker', DEEP_SENTENCES.map((s, i) => ({
      value: i, label: `${String(i + 1).padStart(2, '0')} · [${s.level}] ${s.tag}`,
    })), state.sentenceIndex, value => {
      state.sentenceIndex = Number(value);
      render();
    });
    picker.setAttribute('aria-label', '选择长难句');
    content.appendChild(picker);

    const nav = el('div', 'vc-dl-nav');
    nav.appendChild(btn('vc-btn small', '← 上一句', () => {
      if (state.sentenceIndex > 0) { state.sentenceIndex -= 1; render(); }
    }));
    nav.appendChild(el('span', 'vc-dl-count', `第 ${state.sentenceIndex + 1} / ${DEEP_SENTENCES.length} 句`));
    nav.appendChild(btn('vc-btn small', '下一句 →', () => {
      if (state.sentenceIndex < DEEP_SENTENCES.length - 1) { state.sentenceIndex += 1; render(); }
    }));
    content.appendChild(nav);

    const card = el('section', 'vc-dl-card');
    const meta = el('div', 'vc-dl-meta');
    meta.appendChild(el('span', 'vc-badge level', item.level));
    meta.appendChild(el('span', 'vc-chip hit', item.tag));
    card.appendChild(meta);

    const tools = el('div', 'vc-dl-tools');
    const highlightBtn = btn('vc-btn small' + (state.highlight ? ' primary' : ''), state.highlight ? '✓ 语法主干高亮：开' : '语法主干高亮：关', () => {
      state.highlight = !state.highlight;
      render();
    });
    highlightBtn.setAttribute('aria-pressed', String(state.highlight));
    tools.appendChild(highlightBtn);
    tools.appendChild(btn('vc-btn small', '🔊 朗读本句', () => speakText(item.sentence)));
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
    return LISTENING_PASSAGES[state.passageIndex];
  }

  function currentLine() {
    return currentPassage().sentences[state.lineIndex];
  }

  function lineKey() {
    return `${currentPassage().id}:${state.lineIndex}`;
  }

  function renderListeningMode(content) {
    const passage = currentPassage();
    const picker = select('vc-select wide vc-dl-picker', LISTENING_PASSAGES.map((item, index) => ({
      value: index, label: `${String(index + 1).padStart(2, '0')} · [${item.level}] ${item.title}`,
    })), state.passageIndex, value => {
      state.passageIndex = Number(value);
      state.lineIndex = 0;
      render();
    });
    picker.setAttribute('aria-label', '选择精听短文');
    content.appendChild(picker);

    const lineNav = el('div', 'vc-dl-nav');
    lineNav.appendChild(btn('vc-btn small', '← 上一句', () => {
      if (state.lineIndex > 0) { state.lineIndex -= 1; render(); }
    }));
    lineNav.appendChild(el('span', 'vc-dl-count', `${passage.level} · 第 ${state.lineIndex + 1} / ${passage.sentences.length} 句`));
    lineNav.appendChild(btn('vc-btn small', '下一句 →', () => {
      if (state.lineIndex < passage.sentences.length - 1) { state.lineIndex += 1; render(); }
    }));
    content.appendChild(lineNav);

    const player = el('section', 'vc-dl-player');
    player.appendChild(el('h3', null, `🎧 ${passage.title}`));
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
    const pauseBtn = btn('vc-btn', state.paused ? '▶ 继续' : '⏸ 暂停', () => {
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
    controls.append(playBtn, pauseBtn, btn('vc-btn', '⏹ 停止', () => {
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

  render();

  return {
    destroy() {
      state.destroyed = true;
      stopSpeech();
      if (lookupUninstall) lookupUninstall();
      clearTimeout(toastTimer);
      rootEl.textContent = '';
    },
    switchTab(tab) {
      state.mode = tab === 'listening' ? 'listening' : 'sentence';
      render();
    },
  };
}
