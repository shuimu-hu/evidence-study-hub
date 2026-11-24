# evidence-study-hub 验收文档

> 项目：循证学习工作台（Evidence Study Hub）
> 验收范围：全项目当前状态（6 大模块 + 4 条联动），重点覆盖增量第 1 轮（平板多页草稿纸）与第 2 轮（3 套考研内置题库）
> 文档日期：2026-11-23 · 文档版本 v3
> 配套文档：`evidence-study-hub-交接文档.md`（架构与契约）；历史阶段另见 `整合验收报告.md`
> 命名约定：带 `evidence-study-hub-` 前缀，与其他项目文档隔离。
> ⚠️ 分支 6 提示：英语词卡（分支 6）第 3 轮升级的验收记录见 `evidence-study-hub-分支6-英语全链路-验收文档.md`（2026-11-24，47 项 + 全量回归），本文档不含该轮内容。

---

## 1. 验收环境与方法

| 项 | 值 |
| --- | --- |
| 运行时 | Node v24.22.1（要求 ≥22.13）；Express 单端口 |
| 服务 | `PORT=8790 node server.mjs`（8787 被占时的验收端口） |
| 浏览器 | 本机真实 Chrome（`C:/Program Files/Google/Chrome/Application/chrome.exe`），puppeteer-core 驱动，headless |
| 视口 | 桌面 1440×900 @1x；iPad 竖屏 834×1112 @2x 触控（第 1 轮） |
| 输入模拟 | CDP `Input.dispatchMouseEvent pointerType:'pen'`（变 force 压感）、`dispatchTouchEvent`（手指/手掌） |
| 断言落盘 | `tests/` 脚本运行后输出 `result.json` / `result2.json`（pass/fail/errors/http4xx） |
| 监听 | console error、pageerror、HTTP ≥400 全程收集，要求全为空 |

复现命令（项目根目录）：

```bash
npm install                      # 含 devDeps: puppeteer-core、katex
node tests/validate-banks.mjs    # 离线数据校验，无需服务
PORT=8790 node server.mjs        # 另开终端起服务
node tests/accept.mjs            # 第 1 轮：25 断言
node tests/accept2.mjs           # 第 2 轮：38 断言
node tests/regress.mjs           # 六视图+联动回归冒烟
```

## 2. 离线数据校验（validate-banks.mjs）

对 3 套考研 JSON 逐题执行 `normalizeBank` + 提取全部 `\( \)` / `$$ $$` 公式以 KaTeX `throwOnError:true` 渲染：

| 题库 | 输入题数 | 规范化后 | 丢弃 | 单选/主观 | 公式数 | KaTeX 报错 |
| --- | --- | --- | --- | --- | --- | --- |
| kaoyan-math1.json | 44 | 44 | 0 | 20 / 24 | 732 | 0 |
| kaoyan-math2.json | 22 | 22 | 0 | 10 / 12 | 380 | 0 |
| kaoyan-english.json | 15 | 15 | 0 | 10 / 5 | 0 | 0 |
| **合计** | **81** | **81** | **0** | 40 / 41 | **1112** | **0** |

另扫描禁用命令（`\textcircled`、`\pmb`、`\operatorname*`、`\oiint`、裸 `\[`）：0 命中。

## 3. 增量第 1 轮验收：平板多页翻页草稿纸（25/25 通过）

| # | 断言 | 验证点 |
| --- | --- | --- |
| 1 | desktop-side-layout | 1440 宽默认侧栏布局，高度 >600 |
| 2 | desktop-no-overlap | 草稿纸不遮挡刷题卡片 |
| 3 | desktop-draw-persist | 鼠标笔画矢量点写入 localStorage |
| 4 | desktop-badge | 顶栏按钮显示「1页」角标 |
| 5 | undo | 撤销后画布像素归零 |
| 6 | redo | 重做恢复笔画 |
| 7 | page-add | 新建页 → 页码 2/2 |
| 8 | page-prev-restores | 翻回上一页笔画恢复 |
| 9 | page-next | 翻到下一页笔画正确 |
| 10 | switch-q-empty | 切题后草稿隔离（1/1 空页） |
| 11 | switch-back-restores | 切回原题 2/2 恢复 |
| 12 | pen-pressure | CDP pen 事件 force 0.15→0.9→0.3 如实入库 |
| 13 | palm-rejection | penOnly 开启时 touch 涂抹不产生笔画 |
| 14 | touch-draws-when-off | 关闭 penOnly 后手指可写 |
| 15 | float-drag | 浮层布局标题栏拖拽位移 >150px |
| 16 | float-minimize | 最小化为悬浮笔 pill |
| 17 | float-restore | 点 pill 恢复浮层 |
| 18 | desktop-bottom | 桌面底部抽屉布局几何正确 |
| 19 | export-png | 导出 Blob 为 image/png 且 >2KB |
| 20 | reload-persist | 刷新后 2 页笔画恢复上屏 |
| 21 | reload-prefs | penOnly/layout 偏好持久化 |
| 22 | light-theme | 浅色主题下草稿纸正常 |
| 23 | lru-40 | 注入 45 题后写入触发 LRU，items ≤40 |
| 24 | ipad-bottom-drawer | 834×1112 自动底部抽屉，翻页条不越出视口 |
| 25 | ipad-touch-draw | iPad 触控笔画入库 |

结果：`fail:[] errors:[]`。截图：desktop-dark-side / desktop-float / desktop-light-side / ipad-portrait / ipad-drawn。

## 4. 增量第 2 轮验收：考研题库与联动（38/38 通过）

### 4.1 题库注册与判分

| 断言 | 验证点 |
| --- | --- |
| five-builtin-banks | 题库标签共 5 套内置：竞赛192 / 科研10 / 数一44 / 数二22 / 英语15 |
| math1-count / math2-count / english-count | 各库题量 44 / 22 / 15 正确 |
| math1-q1-paper | 数一第 1 题显示「2025年数学（一）」标签 |
| math1-q1-correct | 数一 Q1 点 B → 判定「✓ 回答正确」 |
| math1-q1-explanation | 判分后展开循证解析面板 |
| math1-q1-katex-clean | 当前卡 `.katex-error` 为 0 |
| math1-q2-wrong-mistake | 故意答错 → 「✗ 回答错误·已自动加入错题本」 |
| mistake-drill-count | 「错题专刷」角标 =1 |
| math2-q1-correct | 数二 Q1 点 C → 正确 |
| english-q21-correct | 英语 Q21 点 C → 正确 |
| english-explanation-cn | 解析含【定位句】中文详解 |

### 4.2 主观题 + 多页草稿纸联动

| 断言 | 验证点 |
| --- | --- |
| math1-fill-subjective | 跳第 11 题为填空题（主观自评流） |
| math1-fill-answer | 「点开答案与分步解析」→ 参考答案面板 |
| math1-fill-katex | 主观题公式 0 报错 |
| pad-2pages | 快捷键 D 开草稿纸，书写+新建页 → 2/2 |
| pad-per-question-uid | 草稿按 `kaoyan-math1#11` 题目 uid 存储 |
| pad-isolated-next / pad-restored-back / pad-restored-paint | 切题隔离、切回恢复、笔画上屏 |
| math2-q18-note-visible | 数二 #18 欧拉方程 OCR 校正备注可见 |
| english-translation | 第 46 题显示【翻译目标句】 |
| english-ref-translation | 展开后参考译文含「人工智能」 |

### 4.3 全卷 KaTeX 扫描

| 断言 | 验证点 |
| --- | --- |
| math1-full-sweep-katex-zero | 数一 44 题逐题作答/展开后 `.katex-error` 累计 0 |
| math2-full-sweep-katex-zero | 数二 22 题同上，累计 0 |

### 4.4 英语划词查词 → 生词本联动

| 断言 | 验证点 |
| --- | --- |
| english-passage-in-stem | 阅读题干携带完整英文原文（The weather in Texas…） |
| word-selected | 在题干段落中程序化选中 "primacy" 并触发 mouseup |
| lookup-pop-shown | `.word-lookup-pop` 弹出且词头 = primacy |
| vocab-notebook-added | 点「+ 加入生词本」→ `vocabModule.v1.notebook` 含 primacy |
| lookup-btn-state | 按钮变「✓ 已加入生词本」并禁用 |
| review-card-toast | 「存入复习卡」联动成功提示 |

### 4.5 刷新持久化

| 断言 | 验证点 |
| --- | --- |
| reload-bank-persist | 刷新后仍停留在考研英语题库 |
| reload-last-question-persist | 恢复最后浏览题（第 46 题翻译） |
| reload-record-persist | 跳回第 1 题判分记录仍在（✓ 正确） |
| reload-pad-persist | 数一 #11 草稿 2 页数据仍在 |
| reload-vocab-persist | 生词本 primacy 仍在 |
| reload-pad-paint | 重开草稿纸笔画真实上屏 |

结果：`fail:[] errors:[] http4xx:[]`（控制台 0 报错、Network 无 404）。
截图：r2-math1-single / r2-math1-subj-pad / r2-math2-subj / r2-english-lookup（目检确认：公式无红字、草稿纸侧栏双页笔画、查词浮层定位正确）。

## 5. 六模块 + 四联动回归冒烟（regress.mjs）

覆盖：六个视图逐一进入渲染、核查争点卡与刷题复习卡入统一弹窗（reviewCards≥1）、辅助学习上下文唤起（tutorCtx）、划词容器安装、草稿纸开/关、课程联动 refresh。
结果：`bad:[] errors:[]` —— 原有模块与联动零破坏。

## 6. 人工复核清单（评委/交接者可照做）

1. `npm start` → 打开 http://127.0.0.1:8787，侧边栏进「循证刷题」。
2. 点题库标签「考研数学（一）真题库」→ 第 1 题点 B → 立即判分并展开解析，公式无红色报错。
3. 故意答错一题 → 错题专刷角标 +1；点「◈ 去辅助学习追问」→ 跳转辅助学习且带题干上下文。
4. 跳到第 17 题（解答题）→ 按 `D` 开草稿纸 → 手写笔/鼠标演算 → 新建页翻页 → 切题再切回，草稿按题恢复。
5. 切「考研数学（二）真题库」→ 任意解答题展开自撰分步解析；第 18 题可见欧拉方程校正备注。
6. 切「考研英语（一）真题库」→ 阅读题含完整原文；鼠标选中段落中任一英文单词（如 primacy / mitigation / rampant）→ 弹查词浮层 → 英美发音按钮 → 「+ 加入生词本」→ 进「四六级词卡」生词本可见该词。
7. 翻译题展开参考译文对照；「✦ 存入复习卡」→ 顶栏复习卡角标 +1，弹窗可见该卡。
8. F5 刷新：当前题库、判分记录、草稿笔画、生词本全部保留。
9. DevTools Console 无报错、Network 无 404；切换浅/深主题草稿纸与公式均正常。
10. iPad 或窄窗口（<980px）：草稿纸自动底部抽屉，翻页条完整可见，关闭「仅手写笔」后手指可写。

## 7. 验收结论

| 项 | 结果 |
| --- | --- |
| 第 1 轮草稿纸 25 断言 | ✅ 25/25 |
| 第 2 轮题库 38 断言 | ✅ 38/38 |
| 离线数据校验 | ✅ 81 题 0 丢弃 · 1112 公式 0 报错 |
| 六模块四联动回归 | ✅ bad/errors 全空 |
| 控制台 / Network | ✅ 0 报错 / 无 404 |
| 刷新持久化 | ✅ 题库/记录/草稿/生词/偏好全保留 |

**结论：通过。** 无阻塞缺陷。

遗留说明（非阻塞，已在交接文档 §12 披露）：数二解析为自撰并逐题验算，建议人工抽检；数一/数二个别 OCR 损坏处经重新演算校正并以题目备注披露；语音输入与真实模型链路需外设/Key，未端到端实测。