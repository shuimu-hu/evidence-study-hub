export const demoParagraphs = [
  { id: "method", label: "第 1 页 · 方法", text: "研究在甲大学招募 80 名大一学生，随机分为练习组与对照组，每组 40 人。两组学习相同内容，时长一致，均完成测验。" },
  { id: "result", label: "第 2 页 · 结果", text: "练习组和对照组的测验平均分分别为 85 分和 80 分。预设分析估计组间平均差为 5 分，95% 置信区间为 2 至 8 分。" },
  { id: "archive", label: "第 3 页 · 资料归档", text: "研究材料使用统一编号，电子记录按日期归档。" },
];

const citation = (paragraphId, quote) => ({ paragraphId, quote });
const difference = citation("result", "预设分析估计组间平均差为 5 分");
const direction = citation("result", "练习组和对照组的测验平均分分别为 85 分和 80 分");
const interval = citation("result", "95% 置信区间为 2 至 8 分");
const random = citation("method", "随机分为练习组与对照组，每组 40 人");
const conditions = citation("method", "两组学习相同内容，时长一致，均完成测验。");
const population = citation("method", "研究在甲大学招募 80 名大一学生");
const outcome = (label, reason, ...citations) => ({ label, reason, citations });
const supported = outcome("supported", "预设分析给出的组间平均差是 5 分。", difference);
const allocation = [
  "allocation", "两组采用随机分配",
  outcome("insufficient", "结果页报告了两组的均值和差值，缺少分组过程。"),
  outcome("supported", "方法页明确记载了随机分组。", random),
];
const revision = {
  claim: "在该校参与实验的大一学生中，随机分到练习组的学生，测验平均分比对照组高 5 分。",
  question: "差值已有依据。哪一页说明了参加者范围和分组方式？",
  issues: [
    ["difference", "练习组比对照组平均高 5 分", outcome("supported", "练习组平均分为 85 分，对照组为 80 分。", direction, difference)],
    allocation,
    ["population", "该校参与实验的大一学生",
      outcome("insufficient", "结果页没有交代参加者的学校和年级。"),
      outcome("supported", "方法页交代了参加者来自甲大学，且均为大一学生。", population)],
  ],
};

export const demoExamples = [
  {
    claim: "这种练习让所有大学生的测验成绩提高了 5 分。",
    question: "这里的 5 分在比较谁？要说明差异来自练习，还需要知道怎样分组。",
    reviewQuestion: "原文能支持组间平均差。你的汇报句该如何限定人群和效果？",
    issues: [
      ["difference", "两组测验平均分相差 5 分", supported],
      ["cause", "本次实验样本内的因果解释",
        outcome("insufficient", "结果页没有交代如何分组，单凭两组均值还不能判断差异能否归因于练习。", difference),
        outcome("supported", "随机分组和一致的学习条件，结合实际组间差值，加强了对本次实验样本内练习效应的解释。", random, conditions, difference)],
      ["population", "可推广到所有大学生",
        outcome("insufficient", "结果页只有组间测验结果，没有招募范围。"),
        outcome("insufficient", "参与者来自甲大学。向所有大学生推广仍缺少依据。", population)],
      ["individual", "每名学生的成绩提高了 5 分",
        outcome("insufficient", "这里比较的是两组平均分。判断个人进步需要同一人的前后数据。", difference)],
    ],
    suggestedClaim: revision.claim,
  },
  {
    claim: "该实验两组的测验平均分相差 5 分。",
    question: "第 2 页的哪些数字直接支持这句话？",
    issues: [["difference", "两组测验平均分相差 5 分", supported]],
  },
  {
    claim: "练习组的测验平均分比对照组高 8 分。",
    question: "5 分和 8 分在预设分析中各指什么？",
    issues: [["difference", "组间平均差的点估计为 8 分",
      outcome("contradicted", "组间平均差的点估计为 5 分，8 分是 95% 置信区间的上限。", direction, difference, interval)]],
  },
  { claim: "两组采用随机分配。", question: "哪一页直接交代了分组方式？", issues: [allocation] },
  revision,
];

export const demoDraft = [
  { claim: "该实验两组的测验平均分相差 5 分。", rounds: [["result"]] },
  { claim: "这种练习让所有大学生的测验成绩提高了 5 分。", rounds: [["result"]] },
  { claim: "练习组的测验平均分比对照组高 8 分。", rounds: [["result"]] },
  { claim: "两组采用随机分配。", rounds: [["result"], ["result", "method"]] },
];

export function analyzeDemo(claim, ids) {
  const example = demoExamples.find(({ claim: draft }) => claim === draft || claim === draft.slice(0, -1));
  if (!example) {
    throw new Error("这句没有预设反馈。可以选择一个示例，或把句子和原文粘贴到“我的材料”进行模型分析。");
  }
  const hasMethod = ids.has("method");
  return {
    issues: example.issues.map(([id, issueClaim, initial, reviewed = initial]) => ({
      id, claim: issueClaim, ...(hasMethod ? reviewed : initial),
    })),
    question: hasMethod && example.reviewQuestion ? example.reviewQuestion : example.question,
    suggestedClaim: hasMethod ? example.suggestedClaim : undefined,
    discardedCitations: 0,
  };
}
