# 网课多分 P AI 精编分批修复记录

日期：2026-11-29

工作目录：`D:\qoder\evidence-study-hub-pr6-preview`

## 根因分析

1. 原实现把所选全部分 P 的章节、四层导图、术语、追问和复习卡放入一次 `chat/completions` 请求。10 分 P 纯目录课程的真实 `qwen4-max` 请求因此触发 `finish_reason === 'length'`，且长连接增加网关超时风险。
2. 原实现只在 DashScope / MaaS 域名下发送 `reasoning_effort: 'none'`。兼容中转站收到 `qwen4-max` 请求时可能继续生成思考过程，思考与正文共用输出预算，导致正文 JSON 无法完整输出。
3. 原前端失败回退会重建本地笔记，不适合部分批次已经成功的场景；整份笔记的 `source: 'model'` 也无法区分哪些章节真正由 AI 精编，造成 UI 标签误导。

## 改动清单

### 后端

- `server/course-ingest.js:310`：新增分批提示词，仅处理本批分 P；术语 2–4 条、追问 2–3 条、复习卡 2–3 条、每分 P 一个导图分支且每分支最多 3 个要点，总输出限制在 2,000 tokens。
- `server/course-ingest.js:373`：支持 `batchMode: 'chapters'`、`batchIndex`、`batchTotal`，校验批次参数并仅把本批 sections 交给模型做锚点归一化。
- `server/course-ingest.js:401`：对模型名包含 `qwen3` / `qwen4` 的请求先发送 `reasoning_effort: 'none'`，不再依赖接口域名。
- `server/course-ingest.js:428`：上游 HTTP 400 且错误文本包含 `reasoning_effort`、`thinking`、`unknown`、`unrecognized` 或 `extra_body` 时，剔除该参数并透明重试一次；无关 400 不重试。
- `server/course-ingest.js:406`：分批请求 `max_tokens: 2000`；服务端单批超时统一 90 秒。小课程不传分批字段时保持原返回契约。
- `server/course-ingest.js:201`：分批归一化限制术语、追问、复习卡和导图分支要点数量，继续从真实 sections 回填原文及时间戳。

### 前端

- `public/modules/tutor/course-workspace.js:105`：按分 P 去重并每 3 个分 P 切批；10 分 P 切为 3+3+3+1。
- `public/modules/tutor/course-workspace.js:990`：顺序请求、章节内展示 `正在分批精编（第 x/y 批：P…）…`；每批成功后立即合并并调用 `commitNote(...)` 持久化。
- `public/modules/tutor/course-workspace.js:1008`：失败时保留已完成批次和本地未完成章节，错误含批次号、分 P 范围、模型名与上游原因；再次点击从失败批开始续跑。
- `public/modules/tutor/course-workspace.js:121`：增量合并保留章节 ID、批注、原文锚点、分 P 与时间戳；新增 `aiSynthesized` 章节标记，避免部分成功时误标剩余章节。
- `public/modules/tutor/course-workspace.js:373`、`public/modules/tutor/course-workspace.js:662`：只有 AI 精编完成的目录章节显示「AI 预习提纲 · 基于分P标题」，其他显示「公开分P目录（尚未 AI 精编）」。
- `public/src/course-ingest.js:8`：前端单批超时 95 秒（服务端 90 秒 + 5 秒网络余量）；不超过 3 个分 P 仍单次请求。
- `public/src/course-ingest.js:430`：研学指引改为实际可见的「立即 AI 深度精编本课」与「补充字幕 / 课件」按钮名称。
- `public/src/course-ingest.js:468`：本地导图分支容量覆盖到 40 章，避免 10 分 P 课程只显示前 8 个分支。
- `public/sw.js:4`：`VERSION` 从 `quiz-views-v30` 升至 `quiz-views-v31`。

### 测试

- `tests/course-synthesize.mjs:122`：覆盖非 DashScope 中转站首次携带思考参数、400 不支持后剔除重试，以及无关 400 不重试。
- `tests/course-synthesize.mjs:219`：覆盖分批 2,000-token 请求、本批 sections 过滤、page / startSec / rawExcerpt 锚点保留。
- `tests/course-synthesize.mjs:262`：覆盖小课程返回契约不变及 90 秒超时预算。
- `tests/e2e/course-ingest.mjs:976`：覆盖本地占位不显示 AI 预习提纲标签。
- `tests/e2e/course-ingest.mjs:1163`：覆盖 10 分 P 实际发送 4 次 3+3+3+1 请求、四段进度和 10/10 章节持久化；在第 2、4 批响应前设置闸门，验证前 3 批与 9 批成果已分别落盘。
- `tests/e2e/course-ingest.mjs:1181`：覆盖第 3 批失败后前 6 个 AI 章节、剩余 4 个本地章节和批注全部保留。
- `tests/e2e/course-ingest.mjs:1193`：覆盖从第 3 批继续，仅重跑 P7–P9 与 P10，最终 10/10 且批注不丢。

## 验收数据

- `npm run test:course-synth`：单元测试 **15/15 通过**。
- `npm run test:course`：Mock 上游浏览器 E2E **151/151 通过**，控制台错误 0，HTTP 4xx/5xx 0（预期模拟失败已单独排除并断言）。
- 10 分 P 成功路径请求批次：`[1,2,3] [4,5,6] [7,8,9] [10]`；进度文本依次为第 1/4、2/4、3/4、4/4。
- 第 3 批失败路径：AI 精编页 `[1,2,3,4,5,6]`，本地保留页 `[7,8,9,10]`；续跑请求为第 3 批 `[7,8,9]`、第 4 批 `[10]`。
- `npm run test:course-parts`：额外回归尝试因 `127.0.0.1:8817` 已被占用而未能启动（`EADDRINUSE`）；未终止占用进程。
- 真机实网：**待用户在 8817 使用真实 `qwen4-max` 复测**。本轮 Mock 与单元测试不代表真实模型输出质量或实际网络耗时。

## 红线确认

- 未执行 `git commit`、`git push`、`git merge` 或公网发布。
- 未修改主仓库 `D:\qoder\evidence-study-hub`，未回退工作目录中的既有改动。
- 本次修改的前端文件不含 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `eval`。
- API Key 仅从浏览器现有模型配置读取并用于当次请求，不写入讲义、日志或本记录。
- 工作目录中并行出现的其他模块未提交改动均保持原样，未纳入本次修改。
