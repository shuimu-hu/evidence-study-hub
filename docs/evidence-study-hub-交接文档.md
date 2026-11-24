# evidence-study-hub 交接文档

> 项目：循证学习工作台（Evidence Study Hub）
> 赛事：2026 Qoder 高校创造力大赛 · StudyHack 学习科研赛道
> 阶段：**增量第 2 轮交付完成**（6 大模块 + 4 条联动 + 平板翻页草稿纸 + 3 套考研内置题库）
> 文档日期：2026-11-23 · 文档版本 v3（覆盖旧版「第 2 步核心合并」内容）
> 配套文档：`evidence-study-hub-验收文档.md`（同目录，含全部自动化断言与复现命令）
> 命名约定：本项目所有交接/验收文件一律带 `evidence-study-hub-` 前缀，勿与 `D:\qoder\` 下其他项目（primary-sources-delivery、组会陪练、开源参考 等）的文档混用。
> ⚠️ 分支 6 提示：本文档中「四六级词卡 / 8,535 词」等英语词卡描述已过期，分支 6 现状以 `evidence-study-hub-分支6-英语全链路-交接文档.md`（2026-11-24）为准。

---

## 1. 项目定位与演进历史

统一学习工作台：单一目录、单一端口、零配置可体验。演进脉络：

| 阶段 | 交付 |
| --- | --- |
| 第 2 步「核心合并」 | 合并 `primary-sources-delivery-2026-11-22`（一手检索引擎 + 视觉系统 + 课表）与 `组会陪练`（依据核查），拆分为模块化工程 |
| 第 3 步「模块补全」 | 新增辅助学习（tutor）、循证刷题（quiz）、四六级词卡（vocab），形成 6 大模块 + 4 条跨模块联动 |
| 增量第 1 轮 | 循证刷题接入**平板/iPad 多页翻页手写草稿纸**（压感、防误触、三布局、按题持久化） |
| 增量第 2 轮（当前） | 循证刷题新增 **3 套考研内置题库**：数学一 44 题、数学二 22 题、英语一 15 题，与草稿纸、全站划词查词无缝联动 |

原始素材目录（**只读参考，永不修改**）：

- `D:\qoder\primary-sources-delivery-2026-11-22\` — 检索引擎与视觉系统来源
- `D:\qoder\组会陪练\` — 依据核查来源
- `D:\qoder\开源参考\kaoyan-papers\` — 考研真题 OCR 素材（math1_2025.md、math1_2024_qa.md、math1_2024_sol.md、math2_2024.md、english1_2023.md）。注意：`english1_2024.md` 实为 2022 年解析且无完整原文，**未采用**。

## 2. 运行方式

```bash
cd D:\qoder\evidence-study-hub
npm install                 # 依赖已装好；含 devDependencies: puppeteer-core、katex（仅测试用）
npm start                   # node --env-file-if-exists=.env server.mjs
# 访问 http://127.0.0.1:8787
# 端口被占时：PORT=8790 node server.mjs
```

要求 Node >= 22.13（实测 v24.22.1）。环境变量（`.env.example`，全部可选）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` / `HOST` | 8787 / 127.0.0.1 | 单端口前后端同口；占用时报 EADDRINUSE 并退出 |
| `MODEL_BASE_URL` / `MODEL_NAME` / `MODEL_API_KEY` | 无 | `/api/analyze` 服务端兜底模型；前端模型弹窗配置优先 |
| `MODEL_JSON_MODE` | 0 | analyze-core JSON 模式开关 |
| `TAVILY_API_KEY` | 无 | 检索增强可选；不配走多引擎回退 |

**零配置体验路径**：一手检索默认直连免 Key；依据核查默认示例演练；循证刷题 5 套内置题库开箱即刷（含考研真题，KaTeX 本地渲染）；四六级词卡 8,535 词离线词库；课表完整可用。AI 功能（检索 AI 模式、核查真实模型、辅助学习对话、AI 提示）统一走右上角模型弹窗，密钥只存 localStorage、只发往用户填写的 baseUrl。

**部署约定**：前端请求一律同源相对路径（`/api/...`、`/pdfjs/...`、`/modules/...`），禁止硬编码主机/端口。

## 3. 目录结构

```
evidence-study-hub/
├── server.mjs                  Express 入口：health、路由、pdfjs 映射、静态服务、404/413/500
├── server/                     后端（本轮未改动）
│   ├── chat.js                 /api/primary-sources[/stream]、/api/chat[/stream]，SSE + 工具循环≤4轮
│   ├── analyze.js              /api/config、/api/analyze，同源校验、请求中止
│   ├── analyze-core.mjs        核查模型适配与输入限额
│   ├── modules-api.js          模块辅助接口
│   └── primary/                检索引擎：tool/router/verify/report/util + sources/(academic|websearch|fetch)
├── public/
│   ├── index.html              外壳：侧边栏 7 入口、顶栏复习卡角标、各 dialog、favicon(内联SVG)
│   ├── assets/katex/           KaTeX 本地静态资源（零 CDN 依赖）
│   ├── styles/                 base/search/verify/schedule/modules 五个样式模块
│   ├── src/
│   │   ├── main.js             视图路由 hub、主题、模型弹窗、右键菜单
│   │   ├── store.js            统一 localStorage + pub/sub（profiles/courses/reviewCards）
│   │   ├── api.js / dom.js     SSE 消费；el()/safeLink() 安全建节点
│   │   └── views/
│   │       ├── modules.js      ★ 胶水层：懒挂载 tutor/quiz/vocab + 4 条联动 wiring
│   │       ├── search.js / verify.js / verify-demo.js / pdf-import.js / schedule.js
│   └── modules/
│       ├── quiz/               ★ 循证刷题
│       │   ├── quiz-store.js   数据层：normalizeBank、做题记录、错题/收藏、导入导出
│       │   ├── quiz-view.js    视图层：题库标签、筛选、判分、解析、草稿纸接入、联动按钮
│       │   ├── quiz.css        qz- 命名空间
│       │   ├── scratchpad.js   ★ 多页手写草稿纸（639 行，独立组件）
│       │   ├── scratchpad.css  qz-pad 命名空间（媒体查询块必须保持在文件末尾）
│       │   └── assets/         questions.json(192) research-methods.json(10)
│       │                       kaoyan-math1.json(44) kaoyan-math2.json(22) kaoyan-english.json(15)
│       ├── vocab/              ★ 四六级词卡
│       │   ├── vocab-store.js  离线词库加载、生词本、打卡、复习卡
│       │   ├── vocab-view.js   词卡/生词本/写作仿写视图（1242 行）
│       │   ├── word-lookup.js  ★ 全站划词查词浮层组件（installWordLookup）
│       │   └── assets/         cet4.json + cet6.json（合计 8,535 词）
│       └── tutor/              辅助学习：tutor-view/store/demos + tutor.css
├── tests/                      ★ 自动化验收脚本（详见验收文档）
│   ├── accept.mjs              第 1 轮草稿纸 25 断言（桌面+iPad）
│   ├── accept2.mjs             第 2 轮题库 38 断言
│   ├── regress.mjs             六视图+联动回归冒烟
│   └── validate-banks.mjs      题库结构 + KaTeX 离线校验
├── evidence-study-hub-交接文档.md / evidence-study-hub-验收文档.md
├── 整合验收报告.md / 调试指南.md   （历史阶段文档，仅供追溯）
└── package.json                v0.2.0；devDeps: puppeteer-core、katex
```

## 4. 六大模块与四条联动

侧边栏入口：新检索对话（search 新建）、一手检索、依据核查、辅助学习、循证刷题、四六级词卡、本周课表。

| 模块 | 视图 id | 核心能力 | 免 Key 兜底 |
| --- | --- | --- | --- |
| 一手检索 | view-search | 直连/AI 双模式、SSE 工作记录、证据卡、对话持久化、语音输入 | 直连多引擎回退 |
| 依据核查 | view-verify | 示例演练/我的材料、PDF 导入、引文定位高亮、补证改判 | 5 示例句预设反馈 |
| 辅助学习 | view-learn | 课程绑定苏格拉底式引导、对话、存复习卡 | tutor-demos 预设课程演练 |
| 循证刷题 | view-practice | 5 内置题库+自定义导入、筛选/错题/收藏/专刷、自动判分、主观自评、多页草稿纸 | 全部内置题库离线 |
| 四六级词卡 | view-vocab | CET-4/6 词卡、生词本、每日打卡、写作仿写+黄金句型 | 8,535 词离线词库 |
| 本周课表 | view-schedule | 课程 CRUD、pointer 拖拽调课、节次/作息编辑、冲突确认 | 完整可用 |

**四条联动**（wiring 全部在 `public/src/views/modules.js`）：

1. **跨模块唤起辅助学习**（modules.js:17 `askTutor`）：刷题「◈ 去辅助学习追问」带题干/隐藏答案/解析/我的作答跳转 learn；词卡「词义辨析」「作文辅导」同理。
2. **全站划词查词**（modules.js:210）：`installWordLookup` 安装在 view-search / view-verify / view-practice / view-learn 四个容器；选中英文单词弹离线词库浮层（英美发音、原形/词书、释义短语），一键「+ 加入生词本」写入 vocab 生词本。考研英语阅读题干附完整段落，即为此联动设计。
3. **统一复习卡**（modules.js `openReviewCardsDialog`）：核查争点卡 + 刷题/词卡/辅助学习问答卡汇入 `store.reviewCards`，顶栏角标实时同步，统一弹窗内 KaTeX 渲染、按模块徽章分类、可删除。
4. **课程数据联动**（modules.js:214 `store.subscribe('courses')`）：课表增删课程 → quiz 题库课程绑定标签与 tutor 课程上下文自动 refresh。

懒挂载约定：tutor/quiz/vocab 首次进入视图才初始化，离开不卸载、状态不丢；quiz 用动态 `import()` 并处理加载失败兜底文案。

## 5. 循证刷题数据层契约（quiz-store.js）

- 题目 schema（**新题库必须用这套字段**）：`id / type(single|multi|judge|subjective) / typeLabel / no / score / paper / chapter / chNo / source / stem / options[] / answer / explanation / note`。
  - `stem`+`answer` 为规范字段；`question`+`a` 会触发旧数学竞赛格式分支 `normMathItem`，勿混用。
  - 客观题 `answer` 为字母串（single 必须恰好 1 个字母且 ≥2 选项，否则 normalizeBank 丢弃）；主观题 `answer` 为字符串数组 → `answers[]`。
- `normalizeBank(raw, bankId, fallbackName)` 接受数组或 `{name, description, questions}`；返回 `{name, questions, errors}`。
- 注册点：`init()`（quiz-store.js:263）`Promise.all` 拉取 5 个 assets JSON → builtin 题库数组，顺序：cmc-math(192) → research-methods(10) → kaoyan-math1(44) → kaoyan-math2(22) → kaoyan-english(15) → 自定义题库。默认 `prefs.bankId='cmc-math'` 不变。
- 持久化键 `evidenceQuiz.v1`：records（choice/status/draft/revealed）、favorites、customBanks、prefs（bankId/filters/order/seed/last[bankId]→uid）。导出/导入带 `module:'quiz-module', version:1` 校验。
- KaTeX 定界符（quiz-view.js:22 DELIMS）：`\[ \]`、`$$ $$`、`\( \)`。**单 `$` 不是定界符**。禁用命令：`\textcircled`（用①②③④）、`\pmb`（用 `\boldsymbol`）、`\operatorname*`、`\oiint`；矩阵行距勿写 `\\[2pt]`（避免与 `\[` 定界符歧义，用裸 `\\`）。

## 6. 考研题库数据说明（第 2 轮核心资产）

| 文件 | 内容 | 答案来源 |
| --- | --- | --- |
| kaoyan-math1.json | 2025 全 22 题 + 2024 全 22 题；20 单选自动判分 + 24 填空/解答主观 | 官方解析清洗；OCR 损坏处重新演算 |
| kaoyan-math2.json | 2024 全 22 题（源仅题干）；10 单选 + 12 主观 | **自撰标准答案与逐步解析，逐题验算** |
| kaoyan-english.json | 2023 英语一 Text 1 + Text 4 完整原文 ×10 单选 + Part C 5 翻译 | 真题答案；解析含定位句/干扰项/高频考点词 |

清洗与校正纪律（已写入题目 `note` 字段向用户披露）：

- LaTeX 统一 `\( \)` / `$$ $$`；①②替换 `\textcircled`；去 OCR 乱码空格；全部 1,112 个公式经 KaTeX `throwOnError:true` 离线渲染 0 报错。
- 数一 2025：Q17 部分分式系数 OCR 损坏→重算 (3/10)ln2+π/10；Q20 原解析几何错误→重算 −2√3π/3（Gauss 两种方法互验）；Q4/Q9/Q10 缺失选项按真题重建并加 note。
- 数一 2024：y_n 以 sol 文件为准 −8+(−2)^{n+1}；Q5 插图转文字描述。
- 数二 #18：源 `xy''+xy'-9y=0` 非欧拉标准形，按 `x²y''+xy'-9y=0` 清洗（note 披露）；#22 清理「高联」水印与尾部图片。
- 英语：修复 "Citation cartels. where"→", where"、跨行断词合并、carriers→careers、"inappropriate forms"→"in appropriate forms" 等；**每道阅读题干携带全文 8/5 段**，翻译题干携带所属完整段落 + 【翻译目标句】。

## 7. 草稿纸组件契约（scratchpad.js）

- 挂载：`mountScratchpad(...)` 由 quiz-view 调用；`pad.setQuestion(uid, label)` 切题时按 uid 隔离画布。
- 持久化键 `evidenceQuiz.scratchpad.v1`：`{prefs:{penOnly,layout,...}, items:{uid:{t,i,p:[{s:[笔画]}]}}}`；笔画为轻量矢量点数组 `[x,y,pressure]`；**LRU 上限 40 题**。
- 三布局：side（桌面侧栏）/ bottom（iPad 抽屉）/ float（可拖拽浮层+最小化悬浮笔）；媒体查询自动选择，`body.qz-pad-open/l-*` 类驱动让位。
- 输入：Pointer Events，pen 带压感（getCoalescedEvents 空列表有兜底）；penOnly 开启时忽略手指防手掌误触；鼠标始终可写。
- 功能：多页新建/删除/翻页、撤销/重做、橡皮、4 色笔+粗细、演算方格、PNG 导出、快捷键 `D`。
- 样式命名空间 `.qz-pad`，与刷题 `.qz-` 隔离；**scratchpad.css 的媒体查询块必须保持在文件末尾**（第 1 轮踩坑）。

## 8. 存储键总表（localStorage）

| key | 归属 | 形状要点 |
| --- | --- | --- |
| `theme` / `llmProfiles` / `llmActiveId` / `tavilyKey` | 全局 | 主题与模型配置 |
| `schedule` | 课表 | periods+courses，触发 `courses` 事件 |
| `reviewCards` | 全局联动③ | 多模块卡片，触发 `reviewCards` 事件；含旧 key 一次性迁移 |
| `chats` | 一手检索 | 对话列表 |
| `evidenceQuiz.v1` | 刷题 | records/favorites/customBanks/prefs |
| `evidenceQuiz.scratchpad.v1` | 草稿纸 | prefs + items(uid→多页笔画)，LRU40 |
| `vocabModule.v1` | 词卡 | notebook（生词本，划词写入处）/进度/打卡 |
| `vocabModule.reviewCards` / `vocabModule.autoRead` | 词卡 | 模块内兜底与自动朗读偏好 |
| `tutor-module-state` / `tutor-review-cards` | 辅助学习 | 对话状态与模块内复习卡兜底 |

## 9. 后端接口契约（本轮未改动，沿用 v2 文档）

| 方法 路径 | 说明 |
| --- | --- |
| GET `/api/health` | `{ok:true, service:'evidence-study-hub', version:'0.2.0'}` |
| GET `/api/config` | 服务端兜底模型配置状态 |
| POST `/api/primary-sources[/stream]` | 检索引擎完整 report / SSE step→report |
| POST `/api/chat[/stream]` | LLM 工具循环（≤4 轮）/ SSE |
| POST `/api/analyze` | 核查；403 跨 Origin、503 未配置；连接关闭即 Abort 上游 |
| GET `/pdfjs/*` | pdfjs-dist 6.5.438 静态映射（勿按单文件名校验 standard_fonts） |

SSE 格式 `event:<name>\ndata:<JSON>\n\n`；json body 上限 2mb（413）；非 API 404 回落 index.html。**密钥纪律**：日志不打印 apiKey；前端密钥只发用户填写的 baseUrl。

## 10. 前端架构纪律

- 视图路由 `showView(name)` + `onShow/onLeave`；新模块照 modules.js 懒挂载模式注册。
- XSS：外部文本一律 `el()`/textContent；外链 `safeLink()` 仅 http(s)；innerHTML 仅内置静态 SVG。
- 主题：`:root` 深色变量 + `body.light`；刷题/草稿纸/词卡各自 CSS 命名空间（qz- / qz-pad / vocab）。
- KaTeX 全本地（public/assets/katex），零 CDN；渲染 `throwOnError:false + errorColor` 兜底，但题库数据本身保证 0 报错。
- 欢迎页输入区为流式布局，**勿改回绝对定位**（小屏重叠踩坑）。

## 11. 测试与回归入口

```bash
# 离线数据校验（无需浏览器/服务器）
node tests/validate-banks.mjs        # 81 题 0 丢弃 · 1112 公式 KaTeX 0 报错

# 浏览器验收（需本机 Chrome；先起服务 PORT=8790 node server.mjs）
node tests/accept.mjs                # 第 1 轮草稿纸 25 断言
node tests/accept2.mjs               # 第 2 轮题库 38 断言
node tests/regress.mjs               # 六视图+联动冒烟，bad/errors 必须为空
```

脚本内 Chrome 路径为 `C:/Program Files/Google/Chrome/Application/chrome.exe`，BASE 为 `http://127.0.0.1:8790/`，换环境改这两个常量。结果落盘 `result.json / result2.json`。当前全绿：**25/25、38/38、回归 bad:[] errors:[]、控制台 0 报错、Network 无 404**。

## 12. 已知限制与踩坑清单

1. 检索依赖公网；离线可玩：核查演练、全部刷题题库、词卡、课表、草稿纸。
2. 8787 常被旧进程占用 → 用 `PORT=8790`；后台服务进程跨会话不保活，验收前必须重启。
3. 数二解析为自撰（源仅题干），虽逐题验算仍建议人工抽检；所有 OCR 校正均有 note 披露。
4. 划词查词只识别**单个英文单词**（正则 `^[A-Za-z][A-Za-z'-]{0,29}$`），词组不弹层；发音依赖浏览器 speechSynthesis，不可用时静默降级。
5. 草稿纸 LRU 40 题：超限时最久未用的题草稿被清理（设计行为）。
6. 应用内嵌浏览器视口固定约 524×554，宽屏/iPad 验收一律用 puppeteer 真 Chrome。
7. 语音输入（SpeechRecognition）未实测麦克风链路；AI 真实模型链路需用户自备 Key。
8. bash heredoc/双引号会吃反斜杠：写含 LaTeX 正则的脚本一律落盘 .mjs 再运行，勿用 `node -e "..."`。

## 13. 后续建议（非阻塞）

1. 考研题库扩年份（素材目录还有 math1 其他年份可同法清洗）；英语可补 Text 2/3（2023 源文件含全文）。
2. 数二自撰解析请数学背景同学抽检一轮。
3. Qoder Sites 部署：同源约定已就绪，需确认 SSE/长驻后端运行时支持。
4. 宽屏浅色主题、真实鼠标拖拽手感、语音输入的人工复核。