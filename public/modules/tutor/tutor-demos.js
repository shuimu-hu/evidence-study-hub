/**
 * tutor-demos.js — 3 套免 API Key 多轮互动引导学习剧本
 * 教学策略致谢：BloomTutor (MIT) 目标清单+风格切换、EduChat (MIT) 防泄题护栏、MathDial (CC-BY-4.0) 教学动作分类
 */

export const DEMO_SCRIPTS = [
  {
    id: 'math-limit',
    title: '幂指型极限与洛必达法则常见误区',
    courseName: '高等数学 / 数学竞赛',
    icon: '∫',
    goals: [
      { id: 'g1', label: '识别 1^∞ 未定式结构' },
      { id: 'g2', label: '取对数转化为 0·∞ 或 0/0 型' },
      { id: 'g3', label: '检查洛必达法则使用前提' },
      { id: 'g4', label: '避免对非未定式盲目求导' },
    ],
    context: '',
    stages: [
      {
        id: 's1',
        move: 'diagnose',
        badge: '诊断定位',
        tutorText: '来看这道经典极限题：\n\n$$\\lim_{x \\to 0} (\\cos x)^{1/x^2}$$\n\n你的第一反应是什么？先别急着算——告诉我你打算怎么处理这个"底数趋于1、指数趋于∞"的结构？',
        quickReplies: [
          { text: '底数趋1，所以极限就是1', match: ['就是1', '等于1', '底数.*1'], correct: false },
          { text: '直接用洛必达法则求导', match: ['洛必达', '求导', 'lhopital'], correct: false },
          { text: '这是 1^∞ 型，先取对数转化', match: ['取对数', '1.*∞', 'ln', '转化'], correct: true },
        ],
        hints: [
          '提示 1：当底数→1 而指数→∞ 时，结果并不确定——想想 (1+1/n)^n 的极限是多少？',
          '提示 2：这类 1^∞ 结构的标准处理是令 y = (cos x)^{1/x²}，两边取 ln，把幂指变成乘积。',
        ],
        onCorrect: { completeGoals: ['g1'], nextStage: 's2' },
        onWrong: {
          reply: '⚠️ 注意！底数趋于 1 不代表极限就是 1。经典反例：$\\lim_{n\\to\\infty}(1+\\frac{1}{n})^n = e \\neq 1$。\n\n这正是 **1^∞ 未定式**——结果取决于底数趋 1 和指数趋 ∞ 的"速度竞赛"。你觉得该怎么把幂指结构拆开？',
          move: 'rectify',
          badge: '误解纠偏',
        },
      },
      {
        id: 's2',
        move: 'probe',
        badge: '启发追问',
        tutorText: '很好！取对数后我们得到：\n\n$$\\ln y = \\frac{\\ln(\\cos x)}{x^2}$$\n\n现在 x→0 时，分子 ln(cos x)→？分母 x²→？这是什么型的未定式？你打算用什么工具继续？',
        quickReplies: [
          { text: '0/0 型，可以用洛必达', match: ['0/0', '0.*0', '洛必达'], correct: true },
          { text: '∞/∞ 型，直接求导', match: ['∞/∞', '无穷'], correct: false },
          { text: '用等价无穷小 ln(cos x) ~ -x²/2', match: ['等价', '无穷小', '-x²/2', '泰勒'], correct: true },
        ],
        hints: [
          '提示 1：cos 0 = 1，所以 ln(cos 0) = ln 1 = 0；分母 0² = 0。分子分母都趋于？',
          '提示 2：确认是 0/0 后，你可以选择洛必达（上下分别求导）或泰勒展开 ln(cos x) ≈ -x²/2。两条路都通。',
        ],
        onCorrect: { completeGoals: ['g2'], nextStage: 's3' },
        onWrong: {
          reply: '再检查一下：ln(cos 0) = ln(1) = 0，不是 ∞ 哦。分子→0，分母→0，这是 **0/0 型**。\n\n确认未定式类型后才能选择工具。现在你知道是 0/0 了，下一步怎么做？',
          move: 'rectify',
          badge: '误解纠偏',
        },
      },
      {
        id: 's3',
        move: 'probe',
        badge: '启发追问',
        tutorText: '假设你选了洛必达法则。在动手求导之前，请回忆：洛必达法则的**使用前提**有哪些？\n\n（至少说出两条，再动手算）',
        quickReplies: [
          { text: '必须是 0/0 或 ∞/∞，且导数比的极限存在', match: ['0/0', '∞/∞', '存在', '前提'], correct: true },
          { text: '只要分子分母都能求导就行', match: ['能求导', '可导就行'], correct: false },
          { text: '上下分别求导，不用检查条件', match: ['不用检查', '直接求导'], correct: false },
        ],
        hints: [
          '提示 1：洛必达不是万能的——它要求原式确实是未定式，且求导后的极限存在（或为∞）。',
          '提示 2：完整前提：① 0/0 或 ∞/∞ ② 分子分母在去心邻域可导 ③ 分母导数≠0 ④ 导数比的极限存在或为∞。',
        ],
        onCorrect: { completeGoals: ['g3'], nextStage: 's4' },
        onWrong: {
          reply: '⚠️ 这是竞赛和考研中最常见的扣分点！洛必达法则有严格前提：\n\n1. 原式必须是 0/0 或 ∞/∞\n2. 去心邻域内分子分母可导且分母导数≠0\n3. **求导后的极限必须存在**（或为∞）\n\n如果条件不满足就盲目求导，可能得到错误结果。比如 $\\lim_{x\\to\\infty}\\frac{x+\\sin x}{x}$ 用洛必达会失败。现在你来验证本题条件是否满足？',
          move: 'rectify',
          badge: '误解纠偏',
        },
      },
      {
        id: 's4',
        move: 'confirm',
        badge: '阶段确认',
        tutorText: '条件满足，动手算：\n\n$$\\lim_{x\\to 0}\\frac{\\ln(\\cos x)}{x^2} \\xrightarrow{\\text{L\'Hôpital}} \\lim_{x\\to 0}\\frac{-\\tan x}{2x} = -\\frac{1}{2}$$\n\n所以 ln y → -1/2，最终原极限 = ？\n\n另外思考：如果一开始不取对数，直接对 (cos x)^{1/x²} "求导"，会出什么问题？',
        quickReplies: [
          { text: 'e^{-1/2}，直接求导没有意义因为不是商的形式', match: ['e.*-1/2', 'e.*-0.5', '不是商', '没有意义'], correct: true },
          { text: '答案是 -1/2', match: ['-1/2', '-0.5'], correct: false },
          { text: 'e^{-1/2}，幂指函数不能直接套洛必达', match: ['e.*-1/2', '幂指', '不能直接'], correct: true },
        ],
        hints: [
          '提示 1：别忘了最后一步——你算的是 ln y 的极限，原式 y = e^{ln y}，所以要把结果"指数回去"。',
          '提示 2：ln y → -1/2，所以 y → e^{-1/2} = 1/√e。洛必达只能用于分式，幂指结构必须先转化。',
        ],
        onCorrect: { completeGoals: ['g4'], nextStage: 'done' },
        onWrong: {
          reply: '差一步！你算出的 -1/2 是 **ln y** 的极限，不是原式的极限。\n\n原式 y = e^{ln y}，所以最终答案是 $e^{-1/2} = \\frac{1}{\\sqrt{e}}$。\n\n记住完整流程：识别 1^∞ → 取 ln → 算 ln y 极限 → 指数还原。',
          move: 'rectify',
          badge: '误解纠偏',
        },
      },
    ],
    reviewCard: {
      title: '幂指型极限 1^∞ 处理流程',
      front: '遇到 $\\lim f(x)^{g(x)}$ 且 f→1, g→∞ 时，标准处理流程是什么？',
      back: '① 识别 1^∞ 未定式\n② 令 y = f^g，取 ln y = g·ln f\n③ 转化为 0/0 或 ∞/∞，验证洛必达前提\n④ 求 ln y 的极限 L\n⑤ 原式 = e^L\n\n⚠️ 不可对幂指函数直接"求导"；不可跳过前提检查。',
      tags: ['高数', '极限', '洛必达', '1^∞'],
    },
  },

  {
    id: 'research-control',
    title: '对照组实验结论边界：组间差≠人人提升',
    courseName: '科研方法 / 论文写作',
    icon: '🔬',
    goals: [
      { id: 'g1', label: '区分组间差异与个体变化' },
      { id: 'g2', label: '识别"生态谬误"推理错误' },
      { id: 'g3', label: '用原文证据约束结论表述' },
    ],
    context: '[P1] 实验组（n=42）接受新教学法干预 8 周后，后测均值 78.3 分；对照组（n=40）维持传统教学，后测均值 73.1 分。独立样本 t 检验 t(80)=2.41, p=0.018, Cohen\'s d=0.53。\n\n[P2] 实验组内前测均值 71.6 分，后测均值 78.3 分（配对 t 检验 p<0.001）；对照组前测均值 72.0 分，后测均值 73.1 分（配对 t 检验 p=0.34）。实验组 42 人中有 9 人后测成绩低于前测。',
    stages: [
      {
        id: 's1',
        move: 'diagnose',
        badge: '诊断定位',
        tutorText: '读一下挂载的参考原文 [P1] 和 [P2]。\n\n某同学写道："新教学法让每个学生的成绩都提升了 5 分。"\n\n你觉得这句话有没有问题？问题出在哪里？',
        quickReplies: [
          { text: '没问题，78.3 - 73.1 ≈ 5，确实提升了', match: ['没问题', '确实提升', '5分'], correct: false },
          { text: '有问题，5分是组间差不是每人提升量', match: ['组间', '不是每人', '均值', '个体'], correct: true },
          { text: '有问题，[P2]说9人成绩下降了', match: ['9人', '下降', 'P2'], correct: true },
        ],
        hints: [
          '提示 1：[P1] 的 5.2 分差是哪两个数字相减？它描述的是"组"还是"个人"？',
          '提示 2：再看 [P2] 最后一句——42 人中有 9 人后测低于前测。"人人提升"与这个事实矛盾。',
        ],
        onCorrect: { completeGoals: ['g1'], nextStage: 's2' },
        onWrong: {
          reply: '⚠️ 请再仔细看 [P1]：78.3 和 73.1 分别是**实验组均值**和**对照组均值**。它们的差 5.2 分是"组间差异"，不是"每个人的提升量"。\n\n更关键的是 [P2] 明确指出：实验组 42 人中**有 9 人后测低于前测**。所以"人人提升"直接与原文证据矛盾。\n\n这种把群体统计量当作个体属性的推理错误，叫什么？',
          move: 'rectify',
          badge: '误解纠偏',
          citationRefs: ['P1', 'P2'],
        },
      },
      {
        id: 's2',
        move: 'probe',
        badge: '启发追问',
        tutorText: '对！这种错误叫**生态谬误（ecological fallacy）**——用群体层面的统计关系推断个体层面的性质。\n\n现在请你用 [P1][P2] 的数据，帮这位同学改写结论。要求：\n- 准确表述"谁比谁高了多少"\n- 不夸大、不遗漏反面证据\n\n你会怎么写？',
        quickReplies: [
          { text: '实验组后测均值显著高于对照组（d=0.53），但并非所有个体都提升', match: ['均值', '显著', '并非所有', 'd=0.53'], correct: true },
          { text: '新教学法有效，提升了5分', match: ['有效', '提升了5'], correct: false },
          { text: '实验组平均提升6.7分，对照组无显著变化，但9人下降', match: ['6.7', '9人', '无显著'], correct: true },
        ],
        hints: [
          '提示 1：[P1] 告诉你组间差和效应量；[P2] 告诉你组内前后变化和个体例外。结论需要同时涵盖两者。',
          '提示 2：试试这个结构："实验组后测均值显著高于对照组 [P1]，组内前后测也显著提升 [P2]；但仍有 9/42 名个体成绩下降 [P2]，故不宜表述为人人提升。"',
        ],
        onCorrect: { completeGoals: ['g2', 'g3'], nextStage: 's3' },
        onWrong: {
          reply: '你的改写仍然缺少证据锚定。看看 [P2]：\n- 实验组内提升 = 78.3 - 71.6 = 6.7 分（不是 5 分！5 分是组间差）\n- 对照组前后无显著变化（p=0.34）\n- **9 人下降**这个反面证据不能省略\n\n循证表述的核心：每个数字都要能追溯到原文段落。再试一次？',
          move: 'rectify',
          badge: '误解纠偏',
          citationRefs: ['P2'],
        },
      },
      {
        id: 's3',
        move: 'confirm',
        badge: '阶段确认',
        tutorText: '非常好！总结一下你学到的循证结论写作原则：\n\n1. **区分层次**：组间差 ≠ 个体变化量 [P1]\n2. **不忽略反面**：9/42 下降必须提及 [P2]\n3. **数字溯源**：每个数据标注来源段落\n4. **效应量+显著性**：p=0.018, d=0.53 说明"中等效应、统计显著"，但不等于"实际显著"\n\n如果审稿人问"d=0.53 在教育实践中算大吗？"你怎么回应？',
        quickReplies: [
          { text: 'Cohen标准中等效应，教育领域需结合实际场景判断实践意义', match: ['中等', '实践', '场景', '实际'], correct: true },
          { text: 'd>0.5就是大效应，很有意义', match: ['大效应', '很有意义'], correct: false },
          { text: '统计显著不等于实践显著，需看具体教学情境', match: ['不等于', '实践显著', '情境'], correct: true },
        ],
        hints: [
          '提示 1：Cohen (1988) 的 d 基准：0.2 小、0.5 中、0.8 大。但教育干预中 d=0.4 可能已经很有实践价值。',
          '提示 2：关键区分：统计显著性（p值）回答"是否偶然"，效应量（d）回答"差多少"，实践显著性回答"值不值得推广"。三者不等价。',
        ],
        onCorrect: { completeGoals: [], nextStage: 'done' },
        onWrong: {
          reply: '注意：Cohen 的 d=0.5 只是"中等"的参考基准，不是"大"。更重要的是——**统计显著 ≠ 实践显著**。\n\n一个 d=0.53 的干预在大规模低成本场景下可能很有价值，但在高成本一对一场景下可能不值得。结论边界需要结合具体情境讨论，不能只看数字大小。',
          move: 'rectify',
          badge: '误解纠偏',
        },
      },
    ],
    reviewCard: {
      title: '循证结论写作：组间差≠个体提升',
      front: '实验组均值比对照组高 5 分，能否说"新教学法让每个学生提升 5 分"？为什么？',
      back: '不能。这是生态谬误：\n① 5 分是组间均值差，不是个体变化量\n② 组内个体有升有降（如 9/42 下降）\n③ 正确表述：实验组后测均值显著高于对照组（p=0.018, d=0.53），但并非所有个体均提升\n④ 每个数字须标注来源段落 [P1][P2]\n⑤ 统计显著≠实践显著，需结合情境讨论',
      tags: ['科研方法', '生态谬误', '循证', '对照组'],
    },
  },

  {
    id: 'english-vocab',
    title: '易混词 adapt/adopt/adept 辨析与议论文句型升格',
    courseName: '四六级英语 / 学术写作',
    icon: '📝',
    goals: [
      { id: 'g1', label: '区分 adapt / adopt / adept 词义与搭配' },
      { id: 'g2', label: '在语境中正确选用三词' },
      { id: 'g3', label: '将简单句升格为四六级高分句型' },
    ],
    context: '',
    stages: [
      {
        id: 's1',
        move: 'diagnose',
        badge: '诊断定位',
        tutorText: '先看这三个"长得像"的词：\n\n- **adapt** /əˈdæpt/\n- **adopt** /əˈdɒpt/\n- **adept** /əˈdept/\n\n快速测试：填入正确单词——\n\n"She had to ______ to the new working environment quickly."\n\n你选哪个？为什么？',
        quickReplies: [
          { text: 'adopt，采纳新环境', match: ['adopt'], correct: false },
          { text: 'adapt，适应新环境', match: ['adapt', '适应'], correct: true },
          { text: 'adept，熟练的新环境', match: ['adept'], correct: false },
        ],
        hints: [
          '提示 1：adapt 的核心义是"调整自身以适应"，常搭配 to；adopt 是"采纳/收养"，后面直接接宾语。',
          '提示 2：记忆口诀：a**d**apt 的 d 像"调整"的调（diáo）；a**d**opt 的 d 像"决定"的定（dìng）→ 决定采纳；a**d**ept 是形容词"熟练的"。',
        ],
        onCorrect: { completeGoals: ['g1'], nextStage: 's2' },
        onWrong: {
          reply: '⚠️ 注意区分！\n\n- **adapt to** = 适应（调整自己）→ adapt to the environment ✓\n- **adopt** = 采纳/收养（接受外物）→ adopt a policy / adopt a child\n- **adept** = 熟练的（形容词）→ be adept at skills\n\n"适应新环境"是调整自己，所以用 **adapt to**。你记住它们的搭配区别了吗？',
          move: 'rectify',
          badge: '误解纠偏',
        },
      },
      {
        id: 's2',
        move: 'probe',
        badge: '启发追问',
        tutorText: '好！再来一组语境辨析：\n\n1. "The committee decided to ______ the new proposal."\n2. "He is ______ at solving complex problems."\n3. "Species must ______ or die."\n\n三空分别填什么？试试用搭配规律推理。',
        quickReplies: [
          { text: 'adopt / adept / adapt', match: ['adopt.*adept.*adapt', 'adopt.*adept.*adapt'], correct: true },
          { text: 'adapt / adept / adopt', match: ['adapt.*adept.*adopt'], correct: false },
          { text: 'adopt / adapt / adept', match: ['adopt.*adapt.*adept'], correct: false },
        ],
        hints: [
          '提示 1：第 1 空"采纳提案"→ 接受外物 → adopt；第 2 空"擅长"→ 形容词 + at → adept。',
          '提示 2：第 3 空"物种必须适应否则灭亡"→ 调整自身 → adapt。记住：adopt 接宾语，adapt 接 to，adept 接 at。',
        ],
        onCorrect: { completeGoals: ['g2'], nextStage: 's3' },
        onWrong: {
          reply: '用搭配来检验：\n\n1. "______ the proposal" → 直接接宾语 = **adopt**（采纳）\n2. "is ______ at solving" → be + adj + at = **adept**（熟练的）\n3. "must ______ or die" → 适应环境 = **adapt**（不及物，隐含 to environment）\n\n核心规律：adopt + 宾语 / adapt + to / adept + at。再来一次？',
          move: 'rectify',
          badge: '误解纠偏',
        },
      },
      {
        id: 's3',
        move: 'probe',
        badge: '启发追问',
        tutorText: '词汇过关！现在进入**句型升格**环节。\n\n四六级议论文中，这句太简单了：\n\n> "Students should adapt to society. This is important."\n\n请你把它升格为一句有逻辑层次的高分表达。可以用的手段：\n- 非谓语 / 从句合并\n- 强调句 / 倒装\n- 学术连接词\n\n你打算怎么改？',
        quickReplies: [
          { text: 'Only by adapting to society can students truly thrive.', match: ['only by', '倒装', 'can students'], correct: true },
          { text: 'It is adapting to society that matters for students.', match: ['it is', '强调', 'that matters'], correct: true },
          { text: 'Students should adapt to society because it is important.', match: ['because', 'should'], correct: false },
        ],
        hints: [
          '提示 1：试试"Only by + doing" 开头的部分倒装：Only by adapting to... can students...',
          '提示 2：或者用强调句 It is... that... 把核心信息前置；也可以用 Not only... but also 增加层次。',
        ],
        onCorrect: { completeGoals: ['g3'], nextStage: 'done' },
        onWrong: {
          reply: '加 because 只是把两句拼成一句，信息量和句式复杂度没有提升。\n\n高分升格示例：\n- **倒装**：Only by adapting to an ever-changing society can graduates remain competitive.\n- **强调**：It is the ability to adapt, rather than mere knowledge, that determines one\'s career success.\n- **非谓语**：Adapting to societal demands, students bridge the gap between academia and practice.\n\n关键：让句式本身体现逻辑关系，而不是用 and/because 简单拼接。再试一句？',
          move: 'rectify',
          badge: '误解纠偏',
        },
      },
    ],
    reviewCard: {
      title: 'adapt/adopt/adept 辨析 + 句型升格',
      front: 'adapt / adopt / adept 分别什么意思？搭配是什么？如何把简单句升格？',
      back: 'adapt (v.) 适应 → adapt to sth\nadopt (v.) 采纳/收养 → adopt sth\nadept (adj.) 熟练的 → be adept at sth\n\n句型升格手段：\n① Only by doing... can S + V（倒装）\n② It is X that...（强调）\n③ 非谓语开头：Doing..., S + V\n④ Not only... but also（递进）\n\n原则：让句式体现逻辑，而非简单拼接。',
      tags: ['四六级', '易混词', '写作', '句型升格'],
    },
  },
];

export function getScriptById(id) {
  return DEMO_SCRIPTS.find(s => s.id === id) || null;
}

export function matchReply(stage, userInput) {
  const lower = userInput.toLowerCase().trim();
  for (const qr of stage.quickReplies) {
    if (qr.match.some(pattern => new RegExp(pattern, 'i').test(lower))) {
      return qr;
    }
  }
  return null;
}