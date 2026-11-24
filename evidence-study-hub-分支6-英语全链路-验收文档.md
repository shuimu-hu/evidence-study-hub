# evidence-study-hub · 分支 6「英语全链路学习」验收文档

> **文档归属**：本文件是 `evidence-study-hub` 项目 **分支 6 英语全链路学习（英语词卡模块）第 3 轮升级** 的验收记录，与交接文档 `evidence-study-hub-分支6-英语全链路-交接文档.md` 配套。
> **防混淆命名约定**：`evidence-study-hub-<分支/模块>-<文档类型>.md`。项目级旧文档 `evidence-study-hub-验收文档.md`（整合轮）不覆盖本轮内容；其他模块（刷题/辅导/求证/检索/计划）验收见 `tests/accept*.mjs` 各自结果文件。

## 1. 验收范围

1. 考研词库接入：词书下拉 5 项（CET-4 4,544 / CET-6 3,991 / 考研 5,047 / 生词本 / 自定义），查词覆盖 13,582 词并显示命中词书标签；入口更名「英语词卡」。
2. 乱序 + 分 Unit 通关 + 28 天打卡热力图，种子与进度持久化。
3. 语境原句生词本：全站划词捕获原句（≤240 字符）与来源，入本保存，词卡/词表高亮展示。
4. 写作升级：+4 套考研范文（挖空/字数体检），AI 逐句精批红绿 Diff + 存入复习卡，未配置模型友好降级。
5. 回归：既有全部测试与功能零破坏。

## 2. 验收环境与方法

| 项 | 值 |
| --- | --- |
| 服务 | `PORT=8790 node server.mjs`（Express 静态 + modules-api） |
| 浏览器 | 本机 Chrome `C:/Program Files/Google/Chrome/Application/chrome.exe`，puppeteer-core headless（真实浏览器，非 jsdom） |
| 视口 | 桌面 1440×900；移动 390×844（isMobile + hasTouch） |
| 模型配置 | **未配置**（localStorage 无 Key）：验证零配置可用与 503 降级；Diff 渲染链路用 mock fetch 固定 JSON 验证 |
| 判定 | 每项 `ok(name, cond)` 断言；任何 console error / pageerror / ≥400 响应即失败（唯一白名单：`/api/writing/evaluate` 预期 503 的资源报错，见 §5） |
| 脚本/结果 | `tests/accept5.mjs` → 项目根 `result5.json`；截图 `r5-*.png` 存项目根 |
| 验收日期 | 2026-11-24 |

## 3. 自动化验收结果：47 / 47 通过

`result5.json` 实测：`{"pass":47,"fail":0,"errors":[],"http4xx":[],"failDetails":[]}`

### 3.1 考研词库与入口（4 项）

| # | 检查项 | 断言与实测证据 | 结果 |
| --- | --- | --- | --- |
| 1 | nav-renamed | 侧边栏含「英语词卡」且不再含「四六级词卡」 | ✅ |
| 2 | book-options | 下拉含 kaoyan（文案含 5,047）/cet4/cet6/notebook | ✅ |
| 3 | kaoyan-fast-load | 切考研词书到首卡渲染 <4000ms（ensureLexicon 预载，实测远低于阈值） | ✅ |
| 4 | kaoyan-first-card | 考研首卡有词且 ≠ cet4 首词 abandon（确为独立词表） | ✅ |

### 3.2 乱序 + Unit 通关 + 热力图（13 项）

| # | 检查项 | 断言与实测证据 | 结果 |
| --- | --- | --- | --- |
| 5 | heat-28-cells | `.vc-heatcell` 恰 28 格 | ✅ |
| 6 | shuffle-on | 「乱序」按钮 active，出卡正常 | ✅ |
| 7 | reshuffle-new-seed | 「重新洗牌」后 `ui.seed` 变化且首卡改变 | ✅ |
| 8 | shuffle-survives-reload | 刷新后首卡与洗牌后一致（种子持久化） | ✅ |
| 9 | unit-label | 关号标签精确等于 `Unit 1 / 253`（5,047÷20 向上取整） | ✅ |
| 10 | unit-progress-0 | 起始 chip「本关 0 / 20」 | ✅ |
| 11 | unit1-cleared | 过完 20 词出现「Unit 1 通关」+「已通关 1 / 253 关」面板 | ✅ |
| 12 | cleared-chip | 工具条 chip「已通关 1 关」 | ✅ |
| 13 | daily-20-heat | `daily.learned===20 && heat[今日]===20 && streak.count===1`（三处同钩子） | ✅ |
| 14 | unit2-entered | 点「下一关」后标签 `Unit 2 / 253` | ✅ |
| 15 | heatmap-today | 末格 title 含今日日期与「20」，色阶 class 含 `l4`（≥20 词档） | ✅ |
| 16 | unit-persist-reload | 刷新后仍 `Unit 2 / 253` | ✅ |
| 17 | heat-persist-reload | 刷新后末格 title 仍含 20 | ✅ |

### 3.3 语境原句生词本（7 项）

场景：循证刷题 → 考研英语阅读 Text 1，真实鼠标划选（`selectInPassage` 用 Range + mouseup 事件，非直接调 API）。

| # | 检查项 | 断言与实测证据 | 结果 |
| --- | --- | --- | --- |
| 18 | select-mitigation | 阅读正文中划选 `mitigation` 成功触发浮层 | ✅ |
| 19 | lookup-ctx-preview | 浮层词=mitigation，`.wl-ctx` 原句预览含该词，入本按钮存在（未命中词库仍可手动收录） | ✅ |
| 20 | notebook-ctx-saved | 生词本条目 `contextSentence` 含 `mitigation measures` 且 ≤240 字符；`contextSource` 含「循证刷题」（实测来源 `循证刷题 · ◈ 阅读原文 · Text 1`，标题优先取 `.qz-passage-title`，无工具栏噪声） | ✅ |
| 21 | select-debate | 同页划选 `debate`（三书均收录词） | ✅ |
| 22 | lookup-book-tags | 浮层 books 标签同时含 `CET-4` 与 `考研` | ✅ |
| 23 | notebook-card-word | 切生词本词卡模式首卡 = mitigation | ✅ |
| 24 | card-ctx-highlight | 揭示后语境卡标题含「初遇原句」「循证刷题」，`mark.vc-ctxhl` 高亮 mitigation，正文含 mitigation measures | ✅ |
| 25 | browse-ctx-highlight | 词表浏览行内语境卡同样高亮 mitigation | ✅ |

### 3.4 写作：考研范文 + 挖空 + 体检（16 项）

| # | 检查项 | 断言与实测证据 | 结果 |
| --- | --- | --- | --- |
| 26 | essays-10 | 范文下拉恰 10 项，含 ky-suggest / ky-notice / ky-pictures / ky-bar | ✅ |
| 27–38 | essay-{ky-suggest,ky-notice,ky-pictures,ky-bar}-{level,cloze,reveal} | 4 套新范文逐一验证：级别标签正确（考研小作文/大作文）、挖空 span 存在且点击可揭示还原、级别字数区间匹配 LEVEL_TARGET（每套 3 项 × 4 = 12 项） | ✅×12 |
| 39 | ky-bar-wordcount | 短作文体检显示「160–200」区间且判「未达标」 | ✅ |
| 40 | ky-bar-hits | 高分短语/衔接词命中 chips ≥3 | ✅ |

### 3.5 AI 批改：降级 + 逐句红绿 Diff（5 项）

| # | 检查项 | 断言与实测证据 | 结果 |
| --- | --- | --- | --- |
| 41 | ai-degrade-friendly | 未配置模型点「AI 批改」→ `.vc-aitip` 含「未配置模型」，页面不崩、挖空/打卡仍可用（服务端实测返回 503 JSON 中文提示） | ✅ |
| 42 | diff-3-cards | mock 返回 3 条 sentence_edits → 恰 3 张 `.vc-diffcard`、分数区含「72」、3 个「存入复习卡」按钮 | ✅ |
| 43 | diff-red-green | 红卡含原句 fierce、绿卡含改句 competitive，**红绿计算色值不相等**（真红绿对照非装饰）、诊断行存在 | ✅ |
| 44 | diff-save-review | 点存卡后工作台 `#topCardCount` = 1 | ✅ |
| 45 | diff-card-content | 统一复习卡 store 恰 1 张，title=「逐句精批」，背面含 competitive | ✅ |

### 3.6 移动端（2 项）

| # | 检查项 | 断言与实测证据 | 结果 |
| --- | --- | --- | --- |
| 46 | mobile-no-overflow | 390×844 下无横向溢出，词卡右缘 ≤ 视口宽 | ✅ |
| 47 | mobile-heat-tools | 移动端热力图 28 格 + 乱序/Unit 工具条均可见可达 | ✅ |

## 4. 回归矩阵（零破坏验证，全部实测通过）

| 套件 | 覆盖 | 结果（结果文件实测） |
| --- | --- | --- |
| `tests/accept.mjs` | 整合轮 25 项 | **25 通过 / 0 失败 / 0 错误 / 0 http4xx**（result.json） |
| `tests/accept2.mjs` | 38 项（含全站划词 primacy 入本） | **38 / 0 / 0 / 0**（result2.json） |
| `tests/accept3.mjs` | 51 项（阅读分栏/荧光标黄/查词浮层共存，含 `.wl-hl` 追加链路） | **51 / 0 / 0 / 0**（result3.json） |
| `tests/accept4.mjs` | 37 项（限时模考/成绩单/学情/草稿纸） | **37 / 0 / 0 / 0**（result4.json） |
| `tests/regress.mjs` | 六视图导航 + 跨模块联动 + 草稿纸共存 | **通过**（padClosed=true，bad=[]，errors=[]；视图名断言已同步「英语词卡」） |
| `tests/validate-banks.mjs` | 题库 KaTeX/结构校验 | **通过**（数学片段 1,112，katexErrors=0，droppedQuestions=0） |

唯一改动的既有测试是 `regress.mjs` 的视图名文案数组（「四六级词卡」→「英语词卡」），属断言与产品更名同步，非放宽行为。

## 5. 控制台与网络

- accept5 全程 **0 console error、0 pageerror、0 非预期 ≥400 响应**。
- 唯一白名单：未配置模型时 `POST /api/writing/evaluate` 返回 **503（预期降级）**，浏览器随之产生的 "Failed to load resource…503" 资源报错与 http 记录被过滤（accept5.mjs 中按 URL 精确匹配 `/api/writing/evaluate`，不会掩盖其他接口的错误）。
- 服务端降级实测：503 响应体为中文 JSON 提示（NO_LLM_MSG），前端转 `.vc-aitip` 友好文案。

## 6. 截图证据（项目根目录，均已人工目检）

| 文件 | 内容 | 目检结论 |
| --- | --- | --- |
| `r5-kaoyan-shuffle.png` | 考研词书 + 乱序/Unit 工具条 + 首卡 | 5,047 词文案、Unit 1/253、乱序 active 正常 |
| `r5-unit-done.png` | Unit 1 通关面板 | 🎉 通关文案、已通关 1/253、下一关按钮完整 |
| `r5-heatmap.png` | 28 天热力图 + Unit 2 状态 | 今日格 l4 深色、title 悬浮数据正确、刷新后保留 |
| `r5-lookup-ctx.png` | 阅读页划选 mitigation 浮层 | 原句预览 + 来源「循证刷题 · ◈ 阅读原文 · Text 1」干净无按钮噪声 |
| `r5-notebook-card.png` | 生词本词卡揭示态 | 「📖 初遇原句」卡内 mitigation 黄色高亮 |
| `r5-diff.png` | AI 逐句精批结果 | 72 分·中等，红 − 原句 / 绿 + 改句对照卡 + 存入复习卡按钮 |
| `r5-mobile.png` | 390×844 移动端词卡页 | 无横向溢出，热力图与工具条可达 |

## 7. 手工复测步骤（GUI，供人工抽检）

1. 启动服务后浏览器打开 `http://localhost:8790`，侧边栏应显示「**英语词卡**」。
2. 进入模块 → 词书下拉选「考研英语 (5,047 词)」→ 应立即出卡；仪表盘下方有 28 格热力图。
3. 点「乱序」→ 记下首词 → 刷新页面 → 首词不变；点「🔀 重新洗牌」→ 首词改变。
4. 开「分 Unit 通关」→ 显示 `Unit 1 / 253`、`本关 0 / 20` → 连续过 20 词（Space 揭示、按 1/2/3 评定）→ 出现通关面板 → 点「下一关」→ `Unit 2 / 253`；热力图今日格变深，悬浮显示「首学 20 词」。
5. 切到「循证刷题」→ 考研英语阅读 Text 1 → 鼠标划选正文中的 `mitigation` → 浮层显示原句预览与来源 → 点「+ 加入生词本」。
6. 回到英语词卡 → 词书选「生词本」→ 词卡模式揭示 → 出现「📖 初遇原句」卡且 mitigation 高亮；词表浏览该词行内同样高亮。
7. 划选 `debate` → 浮层应带 `CET-4 / CET-6 / 考研` 词书标签。
8. 「作文背诵」Tab → 范文下拉共 10 套 → 选「考研大作文 · 柱状图表」→ 点挖空词可揭示/还原；练笔框输入短文 → 字数条显示 160–200 区间判定。
9. 未配置模型点「AI 批改」→ 友好提示「未配置模型…」，页面其余功能不受影响。配置模型后可复测真实批改：应出现红绿逐句对照卡，每卡「存入复习卡」→ 工作台复习卡计数 +1，卡片标题「逐句精批」。
10. 手机或 DevTools 390×844：词卡页无横向滚动，热力图/乱序/Unit 工具条均可点。
11. 切换浅色主题：词卡、浮层、热力图、Diff 卡配色全部随主题，滚动条为主题色。

## 8. 结论

- 本轮 47 项自动化验收 **全部通过**，0 控制台错误、0 非预期网络错误；7 张截图人工目检无布局/内容缺陷。
- 既有 6 套回归（25+38+51+37+regress+validate-banks）**全部通过**，零破坏约束满足。
- 用户指定验收点逐一落实：考研真题词划选入本（mitigation，超纲词走手动+语境路径）、原句与来源保存并高亮（「初遇原句 · 循证刷题 · ◈ 阅读原文 · Text 1」）、控制台 0 报错。
- **分支 6「英语全链路学习」第 3 轮升级验收通过，可交付。** 实现细节、数据结构与接手注意事项见配套交接文档。