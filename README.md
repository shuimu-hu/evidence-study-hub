<div align="center">

# 循证学习工作台 · Evidence Study Hub

**让每个结论都有据可查，让每次学习形成闭环。**

面向大学生与科研学习者的一站式 **AI 循证科研与学习工作台**，也是 **网课一键收课与研学工作台**：整合「一手检索 → 依据核查 → 网课收课与辅助学习 → 循证刷题 → 英语词卡作文 → 本周课表 → 统一复习中心」全链路，支持本地优先隐私存储、PWA 离线安装、WebDAV 跨设备同步与标准 MCP Server 接入。

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.13-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-1A6B40.svg)](./LICENSE)
[![MCP Server](https://img.shields.io/badge/MCP-JSON--RPC%202.0-4B5563)](./mcp-server.mjs)
[![PWA Ready](https://img.shields.io/badge/PWA-Offline%20Ready-0F766E)](./public/manifest.webmanifest)

[快速开始](#-1-分钟启动) · [核心功能](#-核心模块) · [界面预览](#-界面预览) · [UI 原型画廊](./docs/ui-prototypes/README.md) · [架构文档](./docs/ARCHITECTURE.md) · [部署指南](./docs/DEPLOYMENT.md) · [更新日志](./CHANGELOG.md)

</div>

---

## ✨ 界面预览

<table>
  <tr>
    <td width="50%">
      <strong>一手检索 · Perplexity 来源速览 + Consensus 共识条 + Elicit 对比矩阵</strong><br><br>
      <img src="./docs/images/search-matrix.png" alt="一手检索对比矩阵" width="100%">
    </td>
    <td width="50%">
      <strong>依据核查 · AI 深度审稿 + 词级 Diff + Scite 参考文献防造假 + 热力染色</strong><br><br>
      <img src="./docs/images/verify-audit.png" alt="依据核查单篇论文自检与参考文献核验" width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>循证刷题书架 · 四大学科排版引擎 + 76 套四级真题</strong><br><br>
      <img src="./docs/images/quiz-hub.png" alt="循证刷题书架与四大学科引擎" width="100%">
    </td>
    <td width="50%">
      <strong>算法代码引擎 · LeetCode 左题右码 + 浏览器实时判题</strong><br><br>
      <img src="./docs/images/quiz-code.png" alt="算法代码题引擎" width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>希沃级无限草稿白板 · 手写演算带入 AI 解析</strong><br><br>
      <img src="./docs/images/quiz-seewo.png" alt="循证刷题与希沃白板" width="100%">
    </td>
    <td width="50%">
      <strong>本周课表 · 单双周 1–20 周点阵 + AI 截图识课表</strong><br><br>
      <img src="./docs/images/schedule-cron.png" alt="本周课表" width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>网课研学工作台 · 4 风格精编讲义 + 原文对照 + 个人批注</strong><br><br>
      <img src="./docs/images/course-workspace.png" alt="网课研学工作台：四风格精编讲义、原文对照与个人批注" width="100%">
    </td>
    <td width="50%">
      <strong>课程级 BM25 循证问答 + [P1] 溯源定位 + 4 层知识导图</strong><br><br>
      <img src="./docs/images/course-qa.png" alt="课程级 BM25 循证问答、P1 溯源定位与四层知识导图" width="100%">
    </td>
  </tr>
</table>

---

## 🚀 核心模块

功能概览覆盖科研检索与证据核查、**网课一键收课与研学工作台**、循证刷题、英语学习、课程日程和统一复习，让材料、理解、练习与复习形成可溯源的闭环。

### 1. 一手检索（Primary Sources Research）
- **多源学术与官方通道**：直连 OpenAlex、arXiv、Crossref、PubMed（生物医学）、政府统计公报与官方技术文档（MDN / Python / PyTorch），支持范围（综合 / 学术论文 / 官方统计 / 生物医学 / 技术文档）与年份（近 1 / 3 / 5 年）真实过滤。
- **Perplexity × Consensus × Elicit 体验**：顶部横向来源速览卡、AI 对话正文行内可点击 `[1][2]` 引用胶囊、Consensus 证据分布条、Crossref/OpenAlex **已撤稿文献红标警示**。
- **结构化对比矩阵与导出**：一键切换 7 列科研对比表（支持按被引量 / 年份排序、OA PDF 直达），支持导出带 BOM 与公式注入防护的 **CSV**、**Markdown 综述表 + GB/T 7714 / BibTeX 引用**，以及一键存入本地材料库。

### 2. 依据核查（Deep AI Evidence Audit）
- **单篇论文一键自检 & 跨文档核查**：原生零依赖解析 `.pdf / .docx / .pptx / .md / .txt`；上传单篇论文可自动识别「摘要/结论 vs 方法/结果」章节分流，支持 **PDF 原页 Canvas 视觉对照**。
- **顶会审稿人级 AI 深度审稿**：AI 智能提炼论文核心科学论断（附风险归因与“为何必查”提示）；核查后输出 **FActScore 0–100 环形健康度仪表盘**、**AI 审稿总评与 3 大组会/答辩尖锐追问预演**。
- **Grammarly 词级红绿 Diff & Scite 参考文献防造假**：原句与建议改稿词级红删绿增对比；自动核验文末参考文献的真实性与撤稿状态（识别 🟢已核实 / 🔴已撤稿 / 🟡疑似 AI 编造）；左栏原文段落自动热力染色，支持对「证据不足」争点原地检索外部一手证据补证复核。

### 3. 辅助学习（Guided Tutor Studio）
- 同辈助教式直击点拨 + 费曼角色互换演练；支持将刷题手写草稿 PNG 直接发给多模态模型批改。
- **网课一键收课**：读取 B 站公开视频标题、UP 主与分 P 目录（不下载字幕），在浏览器本机解析 `.srt / .vtt` 字幕、带时间戳逐字稿或普通文本；自动合并细碎片段，生成可跳回原视频的时间戳预览、课程材料与带溯源的复习卡。
- **4 风格 AI 精编**：期末速通、学术严谨、考点公式、通俗直觉四种风格，可按真实时间戳回填课程原文；模型不可用时无缝切换本地精编，不丢失原文与锚点。
- **4 层三向联动 SVG 思维导图**：主题 → 模块 → 核心概念 → 公式 / 易错点，讲义、导图与循证问答三向联动，支持节点追问、时间戳定位、缩放折叠及深浅主题 SVG 导出。
- **课程级 BM25 循证问答**：仅检索本课程原文与相关精编内容，回答以 `[P1]` 等编号引用证据，点击引用即可定位对应章节；无模型时使用本地原文证据回答。
- **个人批注与一键入复习卡**：章节批注 / 口诀自动保存、纳入检索并随完整讲义导出，复习卡可一键存入统一复习中心。
- Studio 知识转化：可折叠 / 缩放 / 导出 SVG 的知识思维导图、3 道验收题直通刷题、Markdown 笔记导出、3 套「先预测 → 滑块实验 → 结论对照」交互式概念实验室。

### 4. 循证刷题 & 四大学科引擎 & 希沃级白板（4,685 题）
- **4 独立子界面**：题库书架大厅（按需懒加载、整卡进入、在线/离线状态点）→ 沉浸做题页（单行通栏吸顶导航 + 无框画布）→ 跨题库错题本/收藏夹（KaTeX 公式排版、外部错题导入、连对 2 次出库、可打印复盘单）→ 学情分析 & 闭卷限时模考。
- **4 套学科排版引擎**：数学推导（分步渐进展开 + 侧栏白板）、英语阅读（55/45 双栏独立滚动 + 听力原文锁定）、**代码算法（官方 10 题算法库 + LeetCode 48/52 左题右码 + Web Worker 隔离判题，3 秒超时强制终止，避免死循环阻塞页面）**、客观概念（720px 居中单栏）。
- 内置全国大学生数学竞赛、数据结构与算法、科研方法、考研数学一/二、考研英语，以及按需懒加载的 **76 套大学英语四级历年真题（2015–2026，4,332 题）**；内置**迷你希沃白板**（矢量单笔橡皮、几何图形/箭头、自动渐隐激光笔、缩放漫游与一键全屏）。

### 5. 英语书架 · 沉浸词卡 · 作文与精听工坊（13,582 词 · 86+ 范文）
- **多子界面架构**：默认进入「英语书架大厅」（0 MB 预加载，清晰隔离核心词书 / 作文真题库 / 精听长难句 / 自由划词台），点击任意词书进入 Mochi/Readwise 风格的居中无框「沉浸背词」画布。
- 支持自定义导入任意考试作文（雅思/托福/考研/四六级，自动提取高分连接词支持挖空背诵）、自定义导入英文精听短文（自动切句与智能挖空，浏览器 TTS 跟读）与自定义英文段落划词精读。

### 6. 资源与导入中心 · 本体与内容包彻底解耦 · API 用量看板
- **核心壳与内容包彻底分离**：Service Worker 预缓存严格保持 **0 内容 JSON**；全部题库、词书、作文库、精听语料默认在线按需加载，可在「资源与导入中心」一键离线至 IndexedDB、随时释放空间，或挂载私有知识库（BM25 召回）与独立内容包服务器（`scripts/pack-server.mjs`）。
- **统一导入中心**：一屏集中导入 **外部错题 / 题库整卷 / 作文范文 / 英语词书 / 精听短文 / 网课字幕与逐字稿**，复用零依赖解析管线原生支持 `DOCX / PDF / PPTX / TXT / MD / CSV / JSON`；「网课收课」另支持 `.srt / .vtt` 字幕、带时间戳逐字稿与 B 站公开分 P 目录。
- **三页签工作台设置**：`模型接入`（6 大常用厂商一键预设 + SSRF 守卫的 `POST /api/llm/test` 连通性测试 + 按任务分流）｜`用量与额度`（全站自动统计今日/本月 Token 消耗、可自定义月度预算预警进度条、分模块占比与调用明细）｜`备份与同步`（零密钥学习档案导出导入 + WebDAV 云同步）。

### 7. 本周课表 · 课程空间 · 统一复习中心
- Notion Calendar / WakeUp 风格周课表：一门课支持多时间段 + 独立单双周 / `1–20` 周点阵、同槽冲突并排显示、空白格拖拽建课、**AI 截图 / Ctrl+V 识课表**、`.ics` 双向导入导出与今日课程倒计时胶囊。
- 点击任意课程进入「课程空间」，联通材料库、DDL 红黄预警、番茄钟与全站统一 SM-2 复习中心（含五维 SVG 雷达图与 84 天活跃热力图、`Ctrl+K` 全局命令面板）。

---

## 📦 仓库结构

```text
evidence-study-hub/
├── server.mjs                  # Express 服务入口与静态/PDF.js 挂载
├── mcp-server.mjs              # 标准 MCP Server（JSON-RPC 2.0 over stdio）
├── server/
│   ├── net-guard.js            # 统一同源校验（兼容反代）与 SSRF 守卫
│   ├── chat.js                 # 一手检索流式对话与工具调用
│   ├── analyze.js              # 依据核查、AI 抽句、审稿总评、参考文献核验
│   ├── analyze-core.mjs        # 原子断言拆解与逐句证据校验引擎
│   ├── course-ingest.js        # B 站公开目录、4 风格 AI 精编与时间戳锚定
│   ├── modules-api.js          # 辅助学习 SSE、草稿识图、课表截图 OCR、作文精批、连通性测试
│   ├── packs-proxy.js          # 远端资源包安全代理（SSRF + 跳板复检 + 15MB 流限）
│   ├── webdav.js               # WebDAV 云同步代理
│   └── primary/                # 多源学术/统计/官方文档路由与原文解析器
├── public/
│   ├── index.html              # 主工作台壳与响应式布局
│   ├── sw.js                   # PWA Service Worker（纯代码壳，0 内容 JSON 预缓存）
│   ├── src/                    # 核心视图、资源与导入中心、API 用量看板、零依赖文档解析
│   │   └── course-ingest.js    # 本机字幕 / 逐字稿解析、课程材料与本地精编
│   ├── styles/                 # OKLCH 暖黑曜石/象牙白语义 Token 样式体系
│   └── modules/                # 刷题（4 学科引擎）、辅助学习、英语书架与按需资产
│       └── tutor/
│           └── course-workspace.js # 4 风格讲义、4 层导图、BM25 问答、批注与复习卡
├── scripts/
│   ├── build-packs.mjs         # 题库/词书/知识库内容包构建脚本
│   ├── pack-server.mjs         # 零依赖独立内容包静态/检索分发服务
│   └── import-cet4-archive.mjs # 四级历年真题与作文离线构建脚本
├── tests/
│   ├── regress.mjs             # 全站冒烟回归套件
│   ├── validate-banks.mjs      # 题库结构与 KaTeX 公式校验（1,112 表达式）
│   ├── course-synthesize.mjs   # 网课精编服务端单测（6 项）
│   └── e2e/                    # 按功能模块归类的端到端自动化验收套件
│       └── course-ingest.mjs   # 网课收课与研学工作台端到端验收（73 项）
├── docs/
│   ├── ARCHITECTURE.md         # 系统架构与安全隐私模型
│   ├── DEPLOYMENT.md           # 本地开发与公网部署指南
│   ├── images/                 # README 高清实机预览图
│   └── ui-prototypes/          # 15 套交互式 UI 视觉探索原型与设计规范（支持 GitHub Pages）
├── CHANGELOG.md
└── LICENSE
```

网课收课关键链路：`server/course-ingest.js` → `public/src/course-ingest.js` / `public/src/import-center.js` → `public/modules/tutor/course-workspace.js`；回归覆盖 `tests/course-synthesize.mjs` 与 `tests/e2e/course-ingest.mjs`。

---

## ⚡ 1 分钟启动

```bash
# 环境要求：Node.js >= 22.13
npm install
npm start
```

打开浏览器访问 `http://127.0.0.1:8787`。可在右上角「模型与工具设置」配置任意 OpenAI 兼容接口（密钥仅保存于本机浏览器 `localStorage`，不落盘、不写日志、不随备份导出），也可通过 `.env` 配置服务端兜底模型（见 [部署指南](./docs/DEPLOYMENT.md)）。

### 运行测试与校验

```bash
npm run test:banks        # 校验题库与 1,112 条 KaTeX 数学公式
npm run test:quiz-layouts # 端到端验收：刷题 4 子界面 + 4 学科引擎（64 项）
npm run test:packs        # 端到端验收：本体解耦 + 资源包中心 + 离线缓存（52 项）
npm run test:search       # 端到端验收：一手检索旗舰版（70 项）
npm run test:verify       # 端到端验收：依据核查深度 AI 审稿（83 项）
npm run test:paper        # 端到端验收：整篇论文导入与自检（53 项）
npm run test:schedule     # 端到端验收：周课表与 AI 截图识课表（56 项）
npm run test:cet4         # 端到端验收：76 套四级真题与作文库（55 项）
npm run test:whiteboard   # 端到端验收：希沃级无限草稿白板（47 项）
npm run test:home         # 端到端验收：首页总览与三端响应式（43 项）
npm run test:course       # 端到端验收：网课收课与研学工作台（73 项）
node tests/course-synthesize.mjs # 服务端单测：4 风格精编、时间戳锚定与安全路由（6 项）
```

---

## 🤍 团队共创与开发约定

### 1 分钟本地启动

要求 Node.js `>= 22.13`。在仓库根目录执行 `npm install`，再执行 `npm start`，访问 `http://127.0.0.1:8787`。模型 Key 只保存在本机浏览器；服务端兜底模型可选，见 [部署指南](./docs/DEPLOYMENT.md)。

### 核心目录职责

| 目录 | 职责 |
| :--- | :--- |
| `server/` | Express API、学术检索 / 核查、网课公开目录与 AI 精编、资源包代理及统一网络安全守卫 |
| `public/src/` | 应用壳、核心视图、导入中心、本机字幕解析、IndexedDB、API 用量与安全 DOM 工具 |
| `public/modules/` | 按领域懒加载的刷题、辅助学习 / 网课研学、英语书架模块 |
| `public/sw.js` | 仅预缓存轻量代码壳；内容包按需联网并可选离线至 IndexedDB |
| `scripts/` | 内容包构建与独立内容包分发 |
| `tests/` | 数据校验、服务端单测与浏览器端到端回归 |

### 必须遵守的红线

- **前端零动态 `innerHTML`**：外部文本、模型输出与导入内容一律通过 `createElement` / `createElementNS` / `textContent` 构建，不拼接动态 HTML。
- **外链统一 `safeLink()`**：只允许 `http(s)`，新窗口打开并设置 `noopener noreferrer`；不得直接把不可信 URL 写入 `href`。
- **SSRF 守卫**：服务端出站请求复用 `server/net-guard.js`，校验同源、协议、DNS 解析地址与重定向目标，阻断内网、回环和云元数据；本地模型白名单仅按部署配置开放。
- **`sw.js` 零内容 JSON 红线**：`SHELL_ASSETS` 不得加入题库、词书、作文、语料等内容 JSON；大内容只能按需加载或进入 IndexedDB，避免安装即下载全量内容。
- **密钥不落盘**：不得把模型 Key 写入讲义、会话、日志、备份或 WebDAV 同步数据。

### 提 PR 前必跑回归

先安装依赖，再逐项运行以下命令；浏览器 E2E 默认使用本机 Chrome，也可通过 `CHROME_PATH` 指定可执行文件。

```bash
npm install
npm run test:banks
npm run test:regress
npm run test:quiz-layouts
npm run test:packs
npm run test:search
npm run test:verify
npm run test:paper
npm run test:schedule
npm run test:cet4
npm run test:whiteboard
npm run test:home
npm run test:course
node tests/course-synthesize.mjs
```

---

## 🔌 MCP Server 接入

内置标准 stdio MCP Server（暴露 `search_primary_sources` 与 `verify_claim` 两个工具），可直接接入 Claude Desktop、Cursor 或任意兼容 MCP 的客户端：

```json
{
  "mcpServers": {
    "evidence-study-hub": {
      "command": "node",
      "args": ["/absolute/path/to/evidence-study-hub/mcp-server.mjs"]
    }
  }
}
```

---

## 🛡️ 安全与隐私设计

- **密钥隔离**：模型 API Key 仅存于浏览器本地并直发至用户填写的接口地址，档案导出与 WebDAV 同步递归剥离全部密钥字段。
- **统一网络守卫（`server/net-guard.js`）**：同源校验适配 `trust proxy`（`x-forwarded-host`），所有外部地址代理统一拦截非 `http(s)` 协议、云元数据 `169.254.169.254`（含 IPv4-mapped IPv6 十六进制形态）与内网保留地址段。
- **前端零 XSS 拼接**：全部动态 UI 使用纯 DOM API（`createElement` / `textContent` / `createElementNS`）构建，外链统一经 `safeLink()` 校验，CSV 导出内置公式注入防护。

---

## 📄 License

本项目基于 [MIT License](./LICENSE) 开源。
