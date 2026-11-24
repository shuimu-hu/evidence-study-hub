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

/**
 * 费曼学习法（角色互换）剧本：学生当老师讲解，AI 扮演「爱抠细节的零基础学生」，
 * 针对黑话未解释 / 推导跳步 / 漏掉边界条件追问；3 轮内走到 4 维清晰度评分卡。
 * 结构与 DEMO_SCRIPTS 兼容（stages/quickReplies/onCorrect/onWrong），额外携带 feynman 标记与 scorecard。
 */
export const FEYNMAN_SCRIPTS = [
  {
    id: 'feynman-mvt',
    feynman: true,
    title: '用大白话讲清"拉格朗日中值定理"的几何直觉与条件',
    courseName: '高等数学 / 费曼演练',
    icon: '🧑‍🏫',
    goals: [
      { id: 'fg1', label: '用生活语言讲清定理直觉' },
      { id: 'fg2', label: '讲明连续 / 可导两个边界条件' },
      { id: 'fg3', label: '给出可动手验证的具体例子' },
    ],
    context: '',
    stages: [
      {
        id: 'fs1',
        move: 'probe',
        badge: '零基础追问',
        tutorText: '老师好！我是完全没学过高数的零基础学生，特别爱抠细节。🙋\n\n您刚才说要教我"拉格朗日中值定理"——这个名字我一个词都听不懂。**这个定理到底在说什么事？**能用生活里的大白话给我讲一遍吗？',
        quickReplies: [
          { text: '开车从A到B平均时速80，那么途中至少有一刻瞬时速度恰好是80', match: ['平均', '瞬时', '至少', '一刻', '车速'], correct: true },
          { text: '若 f 在 [a,b] 连续、(a,b) 可导，则存在 ξ 使 f\'(ξ)=(f(b)-f(a))/(b-a)', match: ['连续.*可导', 'ξ', 'f\\(', '存在.*使得'], correct: false },
          { text: '一段平滑的山路，起点终点连一条直线，路上必有一处坡度恰好等于这条直线的坡度', match: ['山路', '坡度', '平滑', '直线', '斜坡'], correct: true },
        ],
        hints: [
          '讲解提示 1：先别写公式——用"平均速度 vs 某一瞬间的速度"这样的日常经验开场。',
          '讲解提示 2：核心直觉：整体平均变化率，必然在某个局部瞬间被"精确达到"。',
        ],
        onCorrect: { completeGoals: ['fg1'], nextStage: 'fs2' },
        onWrong: {
          reply: '等等老师……"连续"？"可导"？"ξ"是什么东西？😵 这些黑话我一个字都不懂！\n\n您能不能**先不用任何数学术语**，用开车、爬山这种我经历过的事情，把这个定理讲成一个故事？',
          move: 'rectify',
          badge: '黑话抠细节',
        },
      },
      {
        id: 'fs2',
        move: 'probe',
        badge: '边界抠细节',
        tutorText: '哦——平均 80 就必有一刻正好 80，这个我懂了！\n\n但是老师，**这个"必有一刻"永远成立吗？**要是路上突然断崖（路断了），或者有个尖尖的折角呢？您刚才好像跳过了"什么情况下才保证成立"这一步。🤔',
        quickReplies: [
          { text: '问得好！路不能断=函数连续，不能有尖角=可导；缺一个结论就可能不成立', match: ['连续', '可导', '断', '尖', '缺'], correct: true },
          { text: '永远成立，任何函数都可以', match: ['永远', '任何', '都成立'], correct: false },
          { text: '需要闭区间连续+开区间可导；反例是绝对值函数|x|在0处有尖点，找不到平行切线', match: ['闭区间', '开区间', '反例', '绝对值', '尖点'], correct: true },
        ],
        hints: [
          '讲解提示 1：把"路断了"翻译成"函数不连续"，把"尖角"翻译成"不可导"——这正是定理的两个前提。',
          '讲解提示 2：给一个反例最有说服力：f(x)=|x| 在 [-1,1]，两端连线水平，但没有任何一点的"坡度"是 0。',
        ],
        onCorrect: { completeGoals: ['fg2'], nextStage: 'fs3' },
        onWrong: {
          reply: '真的吗老师？我画了个 V 字形的路（就是您说的绝对值那种尖角路）：起点终点一样高，连线是平的，可 V 字上要么下坡要么上坡，**没有一个点坡度是 0** 呀！\n\n所以"任何函数都成立"是不是说得太满了？定理到底要求路满足什么条件？',
          move: 'rectify',
          badge: '边界抠细节',
        },
      },
      {
        id: 'fs3',
        move: 'probe',
        badge: '跳步抠细节',
        tutorText: '原来条件这么重要，我记住了：路不断、无尖角！\n\n最后一问，老师：您说"必有一处坡度和连线一样"，**凭什么？**能不能给我一个带具体数字的例子，让我自己拿笔算一遍验证？光说"显然"我可不服。😤',
        quickReplies: [
          { text: '取 f(x)=x² 在 [0,2]：连线斜率 (4-0)/2=2，令导数 2x=2 得 x=1，恰好在区间内部', match: ['x²', 'x\\^2', '平方', '2x', 'x=1', '斜率'], correct: true },
          { text: '这是显然的，记住公式就行', match: ['显然', '记住', '背'], correct: false },
          { text: '把两端连线慢慢平移到曲线上，最后离开前必有一点相切——平行时斜率相等，这就是罗尔定理的思路', match: ['罗尔', '平移', '相切', '斜率相等'], correct: true },
        ],
        hints: [
          '讲解提示 1：具体例子：f(x)=x²，区间 [0,2]。连线斜率 = (4−0)/(2−0) = 2；f\'(x)=2x，令 2x=2 → x=1 ∈ (0,2)。',
          '讲解提示 2：几何论证：把弦平行移动，最后"贴着"曲线的那一刻就是切点——这正是把问题化归为罗尔定理的标准思路。',
        ],
        onCorrect: { completeGoals: ['fg3'], nextStage: 'done' },
        onWrong: {
          reply: '"显然"？老师，您一跳步我就掉队了！😭\n\n能不能给我一个**带数字的例子**：一个具体函数、一个具体区间，算出连线斜率，再找出那个"恰好相等"的点让我验证？或者告诉我为什么"一定找得到"的道理。',
          move: 'rectify',
          badge: '跳步抠细节',
        },
      },
    ],
    scorecard: {
      title: '费曼清晰度评分卡 · 拉格朗日中值定理',
      dimensions: [
        { key: 'intuition', label: '直觉易懂', stars: 4, advice: '平均速度类比很到位；可再补一句"瞬时速度就是速度表读数"，把术语锚定到体验。' },
        { key: 'logic', label: '逻辑闭环', stars: 4, advice: '已用平移弦的几何论证补上"凭什么"；下一步可尝试自己写出罗尔定理化归的完整链条。' },
        { key: 'boundary', label: '边界严谨', stars: 5, advice: '主动给出 |x| 尖点反例并区分闭区间连续 / 开区间可导，边界意识出色。' },
        { key: 'example', label: '举例恰当', stars: 4, advice: 'x² 在 [0,2] 的例子可动手验证；建议再备一个"条件不满足"的对比例子形成正反配对。' },
      ],
      summary: '讲解已形成"直觉 → 条件 → 验证"的闭环，达到可教给外行的水平。',
    },
    reviewCard: {
      title: '费曼讲解：拉格朗日中值定理',
      front: '用大白话向零基础的人讲清拉格朗日中值定理：直觉、两个条件、一个可验证例子。',
      back: '直觉：开车平均时速 80，途中必有一刻速度表恰好指 80（整体平均变化率必在某局部瞬间被达到）。\n\n条件：① 闭区间 [a,b] 连续（路不断）② 开区间 (a,b) 可导（无尖角）。反例：|x| 在 [-1,1] 有尖点，结论失效。\n\n验证：f(x)=x²，[0,2]：弦斜率 (4−0)/2=2，f\'(x)=2x=2 → x=1 ∈ (0,2)。\n\n几何：弦平移到与曲线相切，切点即所求（化归罗尔定理）。',
      tags: ['高数', '中值定理', '费曼学习法'],
    },
  },
  {
    id: 'feynman-overfit',
    feynman: true,
    title: '给外行讲懂机器学习里的"过拟合与正则化"',
    courseName: '机器学习 / 费曼演练',
    icon: '🤖',
    goals: [
      { id: 'fg1', label: '用生活语言讲清过拟合' },
      { id: 'fg2', label: '讲明正则化的作用机制' },
      { id: 'fg3', label: '讲清正则化强度的边界' },
    ],
    context: '',
    stages: [
      {
        id: 'fs1',
        move: 'probe',
        badge: '零基础追问',
        tutorText: '老师好！我是完全不懂机器学习的外行，最爱追问细节。🙋\n\n您说要教我"过拟合"——**模型"拟合"了什么？又"过"在哪里？**能不能用我生活里见过的事讲一遍？',
        quickReplies: [
          { text: '就像学生把练习册答案死记硬背，换一套新题就考砸——模型把训练数据里的噪声也当规律背下来了', match: ['背', '死记', '新题', '噪声', '练习册'], correct: true },
          { text: '过拟合就是方差大、偏差小，泛化误差上界由 VC 维控制', match: ['方差', '偏差', 'VC', '泛化.*上界'], correct: false },
          { text: '像给一个人量体裁衣做到分毫不差，衣服贴身到换个人就穿不进去', match: ['衣服', '量体', '贴身', '裁'], correct: true },
        ],
        hints: [
          '讲解提示 1：用"背题学生"类比：练习卷满分 ≠ 真会了，换卷就露馅。',
          '讲解提示 2：关键区分：学到"规律"还是背下"巧合"（噪声）——考试换新题就是机器学习的"测试集"。',
        ],
        onCorrect: { completeGoals: ['fg1'], nextStage: 'fs2' },
        onWrong: {
          reply: '老师等等！"方差"？"偏差"？"VC 维"？😵 我连"拟合"是啥都还没懂，您又抛出三个新黑话！\n\n能不能**一个术语都不用**，就用学生考试、买衣服这种事，把"过拟合"讲成一个我听得懂的故事？',
          move: 'rectify',
          badge: '黑话抠细节',
        },
      },
      {
        id: 'fs2',
        move: 'probe',
        badge: '机制抠细节',
        tutorText: '哈哈背题学生我懂了！那老师，**"正则化"是怎么治这个毛病的？**我听说它加了个"惩罚项"——惩罚谁？凭什么罚一下模型就不死记硬背了？这一步您能讲细点吗？🤔',
        quickReplies: [
          { text: '给"太复杂的规律"加罚分：就像老师规定解法越绕扣分越多，逼学生用更简单通用的解法', match: ['罚', '复杂', '扣分', '简单', '通用'], correct: true },
          { text: '正则化就是增加训练数据量', match: ['增加.*数据', '更多数据', '数据量'], correct: false },
          { text: 'L2 惩罚让权重整体变小变平滑，L1 惩罚把部分权重压成 0 顺便做特征选择', match: ['L2', 'L1', '权重', '稀疏', '平滑'], correct: true },
        ],
        hints: [
          '讲解提示 1：机制：目标 = 拟合误差 + λ×复杂度。模型想"背答案"就得付出复杂度罚分，得不偿失。',
          '讲解提示 2：L2（权重平方和）→ 权重小而平滑；L1（绝对值和）→ 部分权重归零，自动扔掉没用的特征。',
        ],
        onCorrect: { completeGoals: ['fg2'], nextStage: 'fs3' },
        onWrong: {
          reply: '加数据是另一招吧老师？我问的是**正则化自己干了什么**。\n\n您说的"惩罚项"到底罚的是什么东西？为什么罚了它，模型就从"背题"变回"学规律"了？能把这个因果链讲给我听吗？',
          move: 'rectify',
          badge: '机制抠细节',
        },
      },
      {
        id: 'fs3',
        move: 'probe',
        badge: '边界抠细节',
        tutorText: '原来罚分是逼模型"少耍小聪明"！\n\n那我有个抠细节的问题：**罚得越狠越好吗？**把惩罚调到超级大，模型是不是就绝对不过拟合了？这里会不会有您没讲的边界情况？😏',
        quickReplies: [
          { text: '不是！罚太狠会欠拟合——学生怕扣分干脆不敢答题。强度要用验证集调出来', match: ['欠拟合', '验证', '太狠', '太强', '不敢'], correct: true },
          { text: '对，惩罚越大越好，越大越不过拟合', match: ['越大越好', '越大越'], correct: false },
          { text: 'λ→∞ 时权重全被压成 0，模型退化成常数预测；λ 太小又回到过拟合，需要折中', match: ['常数', '折中', 'λ', 'lambda', '退化成'], correct: true },
        ],
        hints: [
          '讲解提示 1：两个极端：λ 太小 → 过拟合（背题）；λ 太大 → 欠拟合（不敢答题 / 权重全 0）。',
          '讲解提示 2：实践边界：用验证集 / 交叉验证选 λ，看的不是训练分而是"换新题"的分数。',
        ],
        onCorrect: { completeGoals: ['fg3'], nextStage: 'done' },
        onWrong: {
          reply: '可是老师，罚到无穷大，模型岂不是**什么规律都不敢学**，直接躺平交白卷（输出常数）？\n\n这难道不是从"背题"这个坑掉进"不学习"那个坑？所以"越狠越好"是不是漏了另一边的边界？',
          move: 'rectify',
          badge: '边界抠细节',
        },
      },
    ],
    scorecard: {
      title: '费曼清晰度评分卡 · 过拟合与正则化',
      dimensions: [
        { key: 'intuition', label: '直觉易懂', stars: 5, advice: '"背题学生 + 罚分规则"双类比贯穿全程，外行可完整复述，非常出色。' },
        { key: 'logic', label: '逻辑闭环', stars: 4, advice: '已讲清"复杂度罚分 → 放弃背题"的因果链；可再补一句训练目标 = 误差 + λ×复杂度的公式锚点。' },
        { key: 'boundary', label: '边界严谨', stars: 4, advice: '主动覆盖 λ 过大 → 欠拟合的另一侧边界；建议补充"验证集选 λ"的具体操作流程。' },
        { key: 'example', label: '举例恰当', stars: 4, advice: '类比恰当但缺一个数值小例（如 3 个点拟合直线 vs 三次曲线），补上后说服力更强。' },
      ],
      summary: '概念、机制、边界三层讲透，已具备向外行教学的能力；补数值例子即可满分。',
    },
    reviewCard: {
      title: '费曼讲解：过拟合与正则化',
      front: '向外行讲清：什么是过拟合？正则化凭什么能治它？强度是不是越大越好？',
      back: '过拟合：像学生死记练习册答案，换新题就考砸——模型把训练数据噪声当规律背下来。\n\n正则化机制：目标 = 拟合误差 + λ×复杂度罚分。"背答案"需要复杂规则 → 罚分得不偿失 → 逼模型学简单通用规律。L2 → 权重小而平滑；L1 → 部分权重归零做特征选择。\n\n边界：λ 太小 → 过拟合；λ 太大 → 欠拟合（权重全 0、躺平输出常数）。用验证集 / 交叉验证选 λ。',
      tags: ['机器学习', '过拟合', '正则化', '费曼学习法'],
    },
  },
];

export function getScriptById(id) {
  return DEMO_SCRIPTS.find(s => s.id === id) || FEYNMAN_SCRIPTS.find(s => s.id === id) || null;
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