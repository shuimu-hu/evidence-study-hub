# evidence-study-hub · 分支 6「英语全链路学习」交接文档

> **文档归属**：本文件只描述 `evidence-study-hub` 项目 **分支 6 英语全链路学习（英语词卡模块，`public/modules/vocab/` + 写作评分 API）** 的当前完整状态，含第 3 轮升级（考研词库 / 乱序 Unit / 热力图 / 语境原句生词本 / 考研范文与逐句红绿精批）。
> **防混淆命名约定**：文件名格式 `evidence-study-hub-<分支/模块>-<文档类型>.md`。本对文件为 `evidence-study-hub-分支6-英语全链路-交接文档.md` 与 `evidence-study-hub-分支6-英语全链路-验收文档.md`，与其他模块、其他轮次文档互不覆盖。

## 0. 文档地图（先读这张表，避免拿错文档）

| 文档 | 覆盖范围 | 与本对文件的关系 |
| --- | --- | --- |
| `evidence-study-hub-交接文档.md` / `evidence-study-hub-验收文档.md` | 项目级：六模块外壳、整合轮联动、全局约定 | 其中「四六级词卡 / 8,535 词」等分支 6 描述**已过期**，以本对文件为准 |
| `整合验收报告.md` / `调试指南.md` | 整合轮验收与调试入口 | 历史存档，分支 6 现状以本对文件为准 |
| **本对文件（分支 6-英语全链路）** | 英语词卡模块全部现状 + 第 3 轮升级 + 验收记录 | 分支 6 唯一权威交接/验收依据 |
| 分支 2/3（循证刷题：阅读分栏、荧光高亮、模考、成绩单、草稿纸） | 见 `tests/accept3.mjs` / `accept4.mjs` 与 quiz 模块源码 | 不在本对文件范围；仅描述与分支 6 的联动接口 |

## 1. 运行与部署

- 项目根：`D:\qoder\evidence-study-hub`（非 git 仓库）。
- 启动：`PORT=8790 node server.mjs`（`server.mjs` 默认端口 8787，验收统一用 8790）。Express 静态服务 + `server/modules-api.js` 路由。
- **热更新边界**：`public/` 下静态文件（JS/CSS/JSON/HTML）改完刷新浏览器即生效；**`server/` 下任何改动必须重启 node 进程**（无 watch/nodemon）。重启方式：结束占用 8790 的 node 进程后重新执行上面命令。
- 零配置可用：词卡、三本词库、挖空背诵、字数体检、划词查词、热力图全部离线免 Key。AI 批改/辨析为可选增强，未配置时友好降级（503 中文提示），不报错崩溃。
- 密钥纪律：API Key 仅存浏览器 localStorage、仅透传用户填写的 baseUrl；服务端不落盘、不写日志。

## 2. 文件树与职责

```
public/modules/vocab/
├── vocab-store.js      480 行  数据层：词库加载/查词/SM-2/生词本/打卡/热力图/ui 偏好/导入导出/作文记录
├── vocab-view.js      1524 行  主视图：三 Tab（词卡记忆/作文背诵/划词查词）、四模式、范文数据、AI 结果渲染
├── word-lookup.js      260 行  全站划词浮层单例：三书查词 + 词书标签 + 语境原句/来源提取
├── vocab.css           751 行  样式，作用域严格限定 .vocab-root 与 .word-lookup-pop
└── assets/
    ├── cet4.json       4,544 词
    ├── cet6.json       3,991 词
    ├── kaoyan.json     5,047 词（第 3 轮接入，结构与 cet4/6 完全一致）
    └── THIRD_PARTY_LICENSES.md   词库 BSD-3-Clause（KyleBing/english-vocabulary）+ 评分提示词 MIT 致谢
server/modules-api.js   427 行  /api/writing/evaluate（14 档 + 考研级别 + sentence_edits）、/api/vocab/assist 等
public/src/views/modules.js 230 行  胶水层：懒挂载、跨模块唤起、统一复习卡、全站划词安装
public/index.html / public/src/main.js   侧边栏与视图标题「英语词卡」
tests/accept5.mjs       313 行  分支 6 第 3 轮验收（47 项）；result5.json 为结果
```

## 3. 数据与持久化（localStorage）

| Key | 内容 |
| --- | --- |
| `vocabModule.v1` | 模块唯一主状态，见下表 |
| `vocabModule.autoRead` | `'1'/'0'` 词卡自动朗读偏好 |
| `vocabModule.reviewCards` | 未接入工作台时的复习卡本地兜底（最多 500） |
| `reviewCards`（主工作台 store） | 统一复习卡，词卡/黄金句型/逐句精批汇入处 |

`vocabModule.v1` 字段：

| 字段 | 说明 |
| --- | --- |
| `dailyGoal` | 每日目标词数，1–200，默认 20 |
| `streak {count,lastDate}` | 连续打卡天数 |
| `daily {date,learned}` | 当日首学词数，跨天自动归零 |
| `srs{word}` | SM-2：`interval/ease/reps/nextReviewAt/status(new,learning,review,mastered)/wrongCount/lastQ/lastAt` |
| `notebook[]` | 生词本条目：`word/trans/phrases/note?/addedAt/source` + **`contextSentence`(≤240 字符)/`contextSource`(≤120 字符)**（第 3 轮新增） |
| `customBooks{}` | 自定义词书 name→entries |
| `writing[]` | 作文记录（recite/practice/ai），最多 200 |
| `heat{}` | **第 3 轮新增**：`'YYYY-MM-DD' → 当日首学词数`，热力图数据源 |
| `ui{}` | **第 3 轮新增**：`{order:'seq'|'shuffle', seed, unitMode, unitByBook{bookId:unitIndex}}`，乱序种子与 Unit 进度持久化 |

- `heat` 只在 `countLearned()`（首次学习某词，即 prior 不存在或 reps===0）时 +1，与 `daily.learned`、`touchStreak()` 同钩子；复习不算。
- `exportProgress()/importProgress()` 已包含 `heat`（导入按日期取 max 合并）与全部主字段；`ui` 不导出（界面偏好）。
- 旧版本状态读入时 `loadState()` 用 `defaultState()` 补齐缺失字段（含 `heat/ui`），**老用户数据无损升级**。

## 4. 功能与实现要点

### 4.1 三本词库 + 离线查词
- `loadBook(id)`：`cet4/cet6/kaoyan` → 对应 JSON；`notebook`、`custom:<name>` 走状态。`bookCache/bookMaps/bookLoading` 三级缓存，重复切换秒回。
- `ensureLexicon()`：`Promise.all` 预载三书（挂载与每次 installWordLookup 时触发），`isLexiconReady()` 检查三个 map。
- `lookupWord(text)`：小写归一 + `lemmaCandidates()` 词形还原（-s/-es/-ies/-ed/-ing/-ly、双写辅音词干），按 `['cet4','cet6','kaoyan']` 顺序命中，返回 `{entry, lemma, books[]}`；`books` 用于浮层标签 `CET-4 / CET-6 / 考研`（`BOOK_LABELS`，word-lookup.js）。
- 未命中提示文案：`未在 CET-4 / CET-6 / 考研词库（13,582 词）中命中…`，仍可手动入本（带语境）。
- **已知边界**：`mitigation / partisan / primacy` 等考研真题词不在三书词表内（上游词库收录范围所致），走「手动收录 + 语境原句」路径，功能完整，非缺陷。

### 4.2 词卡四模式
- 词卡(SM-2)：`buildQueue()` = 到期词(按 nextReviewAt 升序) + 新词；揭示→1/3/5 评定（`gradeCard`），答错回队尾。
- 四选一速测 / 拼写巩固：答错 `markQuizWrong()` 标薄弱并进复习队列。
- 词表浏览：搜索 + 状态筛选 + 50/页分页；生词本行内展示语境卡（见 4.4）；导入 `.json/.csv/.txt`、导出进度 JSON、删除自定义词书。
- 键盘：`Space` 揭示、`1/2/3` 评定、`R` 重听；仅 cards Tab + card 模式 + 视图可见时生效；INPUT/TEXTAREA/SELECT/contentEditable 聚焦时让位（与刷题模块快捷键互不串扰）。

### 4.3 乱序 + Unit 通关 + 28 天热力图（第 3 轮）
- 工具条 `.vc-ordertools`（仅词卡模式渲染）：`顺序 / 乱序 / 🔀重新洗牌 / 分 Unit 通关 / ‹上一关 / Unit n / N / 下一关› / 本关 x / 20 / 已通关 k 关`。
- 乱序：`seededShuffle(arr, seed)`，LCG `s = (s*1664525 + 1013904223) >>> 0`，**同种子顺序可复现**；种子存 `ui.seed`，刷新不变；「重新洗牌」换新随机种子。到期词仍优先（SRS 不被乱序破坏）。
- Unit：`UNIT_SIZE = 20`；考研 5,047 词 → 253 关。`unitStats()` 计算总关数/已通关数/本关进度；**通关判定 = 该关全部词都有 srs 记录**（过卡即算，不要求全对）。本关队列清空后渲染 `.vc-unitdone` 通关面板（下一关 / 重学本关 / 检查词表）。当前关号按词书存 `ui.unitByBook`。
- 热力图：`refreshDashboard()` 内 `renderHeatmap()`，`store.heatSeries(28)` 旧→新 28 格；色阶 `l0=0 / l1=1–4 / l2=5–9 / l3=10–19 / l4≥20`；每格 `title='YYYY-MM-DD · 首学 N 词'`；行尾汇总「近 28 天共 N 词」。

### 4.4 语境原句生词本（第 3 轮，全站划词升级）
- 安装点：`modules.js initModules()` 对 `view-search / view-verify / view-practice / view-learn` 四容器 `installWordLookup()`；vocab 内部另对范文区与划词演示区安装。浮层全局单例 `.word-lookup-pop`。
- 提取链路（word-lookup.js `handleSelection`）：
  1. `nearestBlock()`：从选区向上找块级节点（`BLOCK_TAGS` = P/LI/BLOCKQUOTE/TD/H1–H6/PRE/ARTICLE，或 class 命中 `qz-para|qz-ptext|vc-para|para|sentence|qz-stem`）。
  2. `extractSentence()`：块文本压空白 → 按 `/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g` 切句 → 取含该词（`\b` 边界、忽略大小写）的句子 → >240 字符时以词位置为中心截 238 字符窗口并加省略号。
  3. `extractSource()`：`容器.closest('.view').aria-label`（如「循证刷题」）+ 向上扫描兄弟/祖先中的标题（**优先 `.qz-passage-title`**，避免把整条工具栏按钮文字吞进来源；其次 h1–h4/.vc-subtitle/.qz-passage-head 等），拼成 `循证刷题 · ◈ 阅读原文 · Text 1`，≤120 字符。
- 浮层内 `.wl-ctx` 预览原句；「+ 加入生词本」把 `contextSentence/contextSource` 一并写入（命中与未命中路径都带）。
- 展示：词卡揭示后与生词本词表行内渲染 `contextCard()` → `.vc-ctxcard`（词表为 `.compact`），标题「📖 初遇原句 · 来源」，正文用 `appendHighlighted()` 以 `mark.vc-ctxhl` 高亮该词（split+mark，textContent 渲染防 XSS）。
- **与刷题荧光标黄共存**：quiz-view.js 在 mouseup 后 60ms 向 `.wl-foot` 追加 `.wl-hl` 按钮；本组件只重建自己的 head/body/foot 内容，不移除外部追加节点的前提是浮层未重渲染——重渲染后 quiz 侧会再次追加，验收 accept3 `lookup-pop-hl-btn / hl-via-pop` 保持通过。

### 4.5 作文背诵与练笔（范文 10 套）
| id | 级别 | 题材 |
| --- | --- | --- |
| phenomenon / proscons / letter | CET-4 | 现象 / 利弊 / 申请信 |
| chart / argument / tech | CET-6 | 图表 / 议论 / 科技 |
| **ky-suggest** | 考研小作文 | 建议信（第 3 轮） |
| **ky-notice** | 考研小作文 | 通知（第 3 轮） |
| **ky-pictures** | 考研大作文 | 双图寓意（第 3 轮） |
| **ky-bar** | 考研大作文 | 柱状图表（第 3 轮） |

- `LEVEL_TARGET`：CET-4 [120,180]、CET-6 [150,200]、考研小作文 [80,120]、考研大作文 [160,200]。
- 挖空：`renderEssayText()` 用 highlights（最长优先、escapeReg）split，奇数段为 `.vc-hl.blank`，`dataset.full` 存原文，点击切换揭示；「全部显示/隐藏」「完成默背打卡」(`saveWritingRecord`)。
- 实时体检：`countWords()` 英文词数 vs 区间 → under/good/over 三色进度条；衔接词/高分短语命中 chips（highlights ∪ UNIVERSAL_CONNECTORS）。
- 黄金句型每句可「存复习卡」（source `vocab-writing`）。

### 4.6 AI 批改：14 档五维 + 逐句红绿 Diff（第 3 轮升级）
- 服务端 `writingEvaluate`（server/modules-api.js）：
  - 级别白名单 `WRITING_LEVEL_RANGES`（含两个考研级别），未知级别回落 CET-6（**向后兼容**）。
  - `WRITING_SYSTEM` 提示词：CET 14/11/8/5/2 档 + 考研大纲；JSON 契约新增 `sentence_edits: [{original, issue, improved}]`，要求 3–5 条、original 逐字摘录。
  - 解析后 sanitize：`sentence_edits` 过滤空项、`slice(0,5)`、original/improved ≤600 字符、issue ≤300；score clamp 0–100。
  - 错误码：400 作文为空；503 未配置模型（`NO_LLM_MSG` 中文友好）；500 上游/超时。
- 前端 `renderAiResult(box, data, essay)`：分数/档次/词数 → 四维点评 → 亮点/错误 → **`.vc-diffcard` 红绿对照**（`.vc-diff-bad` 红 − 原句 / `.vc-diff-issue` 诊断 / `.vc-diff-good` 绿 + 改句）→ 每卡「存入复习卡」→ `emitReviewCard({title:'逐句精批', source:'vocab-writing', …})`（`card.title` 覆盖胶水层默认标题）→ 提升建议。
- 未配置模型：挖空、默背打卡、字数体检完全不受影响；AI 按钮给出 `.vc-aitip` 友好提示。

### 4.7 跨模块联动与外壳
- `modules.js`：`MODULE_LABELS.vocab = '英语词卡'`；`ensureVocab` 复习卡入统一 store；`vocabAskTutor` 词义辨析/作文辅导带材料跳转辅助学习。
- 外壳更名点：`index.html` 侧边栏 span / section aria-label / meta description / llm-hint，`main.js VIEW_TITLES.vocab`，`modules.js` 标签与空态文案。**`tests/regress.mjs` 的视图名数组同步为「英语词卡」（本轮唯一改动的既有测试，属断言文案同步，非行为放宽）**。
- 主题：`.vocab-root` / `.word-lookup-pop` 双作用域 CSS 变量，`body.light` 全套浅色；模块内滚动条已按主题配色定制（`::-webkit-scrollbar`）。

## 5. 验收与回归（怎么跑）

```bash
PORT=8790 node server.mjs          # 先起服务（server 改动后必须重启）
node tests/accept5.mjs             # 分支 6 第 3 轮 47 项 → result5.json
node tests/accept.mjs              # 25 项（整合轮）
node tests/accept2.mjs             # 38 项（含划词 primacy 入本）
node tests/accept3.mjs             # 51 项（阅读分栏/荧光/查词共存）
node tests/accept4.mjs             # 37 项（模考/成绩单/草稿纸）
node tests/regress.mjs             # 六视图导航 + 联动 + 草稿纸共存
node tests/validate-banks.mjs      # 题库 KaTeX 校验
```

- 测试用 puppeteer-core + 本机 Chrome：`C:/Program Files/Google/Chrome/Application/chrome.exe`，headless。
- accept5 白名单：**未配置模型时 `/api/writing/evaluate` 的 503 属预期降级**，其 console 资源报错与 http 记录被过滤（见 accept5.mjs 注释）；其余任何 console error / pageerror / ≥400 响应都判失败。
- 同一 browser 内多 page 共享 localStorage：accept5 移动端页先 `localStorage.clear()` 再 reload。
- 逐句 Diff 的前端链路用 **mock fetch 返回固定 JSON** 验证（无模型也能验收渲染/存卡）；服务端契约靠提示词 + sanitize 保证。

## 6. 已知边界与坑（接手必读）

1. **server 改动不重启不生效**——曾因此误判 API 未升级。
2. 词库为上游静态 JSON：考研真题超纲词（mitigation 等）查不到属正常，走手动+语境路径；不要为此改词库版权文件。
3. `heat` 只统计首学；复习/重学不加热力图，通关判定却看过卡记录——两者口径不同是设计如此。
4. 乱序种子持久化意味着「刷新后顺序不变」是特性不是 bug；要变顺序点「重新洗牌」。
5. 划词来源提取依赖 `.view` 的 aria-label 与标题类名；**新增模块容器若要带来源，需保证这两者之一存在**，否则来源只剩空串（原句仍保存）。
6. 浮层重渲染会清掉 quiz 追加的 `.wl-hl`，quiz 侧 60ms 后补挂；改动 `renderPop` 时不要破坏 `.wl-foot` 结构。
7. `speechSynthesis` 音色取决于浏览器/系统；headless 下无声但调用不报错（已 try/catch）。
8. localStorage 约 5MB：自定义词书过大时 `persist()` 静默降级内存态（原有设计），导入大词书前提醒用户导出备份。
9. Bash heredoc 写大段 CSS 会 EOF 失败——用 Edit/Write 工具；node 脚本里路径用 `D:/...` 而非 `/d/...`。

## 7. 本轮（第 3 轮）改动清单

| 文件 | 改动 |
| --- | --- |
| `public/modules/vocab/vocab-store.js` | kaoyan 文件映射/ensureLexicon/lookupWord 三书；normalizeEntry+addExternalWord 语境字段；heat 计数/heatSeries/getUi/setUi；export/import 含 heat；loadState 补齐 ui |
| `public/modules/vocab/word-lookup.js` | BOOK_LABELS 标签；nearestBlock/extractSentence/extractSource/headingText；wl-ctx 预览；入本带语境；未命中文案 13,582 |
| `public/modules/vocab/vocab-view.js` | +4 考研范文；LEVEL_TARGET 考研档；seededShuffle/orderedEntries/unitStats/buildQueue 分流；renderOrderTools/renderUnitDone；renderHeatmap；contextCard/appendHighlighted（词卡+词表）；renderAiResult 红绿 Diff+存卡；lookup 提示文案 |
| `public/modules/vocab/vocab.css` | 书签/浮层语境/工具条/通关面板/热力图/语境卡/红绿 Diff/主题滚动条 |
| `server/modules-api.js` | WRITING_SYSTEM 考研+sentence_edits；WRITING_LEVEL_RANGES；sanitize |
| `public/index.html`、`public/src/main.js`、`public/src/views/modules.js` | 入口更名「英语词卡」 |
| `tests/regress.mjs` | 视图名断言同步「英语词卡」 |
| `tests/accept5.mjs`（新增） | 47 项验收 + 503 白名单 + mock Diff 链路 |

配套验收记录见 **`evidence-study-hub-分支6-英语全链路-验收文档.md`**。