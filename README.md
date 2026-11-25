<div align="center">

# 循证学习工作台 · Evidence Study Hub

**让每个结论都有据可查，让每次学习形成闭环。**

面向大学生与科研学习者的一站式 **AI 循证科研与学习工作台**：整合「一手检索 → 依据核查 → 辅助学习 → 循证刷题 → 英语词卡作文 → 本周课表 → 统一复习中心」全链路，支持本地优先隐私存储、PWA 离线安装、WebDAV 跨设备同步与标准 MCP Server 接入。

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
      <strong>循证刷题 · 76 套四级历年真题 + 希沃级无限草稿白板</strong><br><br>
      <img src="./docs/images/quiz-seewo.png" alt="循证刷题与希沃白板" width="100%">
    </td>
    <td width="50%">
      <strong>本周课表 · 单双周 1–20 周点阵 + AI 截图识课表</strong><br><br>
      <img src="./docs/images/schedule-cron.png" alt="本周课表" width="100%">
    </td>
  </tr>
</table>

---

## 🚀 核心模块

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
- Studio 知识转化：可折叠 / 缩放 / 导出 SVG 的知识思维导图、3 道验收题直通刷题、Markdown 笔记导出、3 套「先预测 → 滑块实验 → 结论对照」交互式概念实验室。

### 4. 循证刷题 & 希沃级草稿白板（4,675 题）
- 内置全国大学生数学竞赛、科研方法、考研数学一/二、考研英语，以及按需懒加载的 **76 套大学英语四级历年真题（2015–2026，4,332 题）**；支持 `.docx` / 文本智能切题导入、错题连对两次出库与可打印错题复盘单。
- 内置**迷你希沃白板**：矢量单笔橡皮、几何图形/箭头、自动渐隐激光笔、缩放漫游（全纸网格与坐标轴）与一键全屏，草稿可带入 AI 解析。

### 5. 英语词卡与真题作文（13,582 词 · 76 篇真题范文）
- 四六级 + 考研词库离线 SM-2 间隔重复、划词查词与跳回原题、听力听写与长难句精读。
- 内置 **76 篇四级历年真题作文**，支持 Directions 审题、高分连接词挖空背诵、120–180 词长度体检与 AI 红绿精批。

### 6. 本周课表 · 课程空间 · 统一复习中心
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
│   ├── modules-api.js          # 辅助学习 SSE、草稿识图、课表截图 OCR、作文精批
│   ├── webdav.js               # WebDAV 云同步代理
│   └── primary/                # 多源学术/统计/官方文档路由与原文解析器
├── public/
│   ├── index.html              # 主工作台壳与响应式布局
│   ├── sw.js                   # PWA Service Worker（JS/CSS Network-First）
│   ├── src/                    # 核心视图与零依赖 PDF/Word/PPT/论文解析模块
│   ├── styles/                 # 语义 Token 样式体系（深浅双主题）
│   └── modules/                # 刷题、辅助学习、词卡子模块与懒加载题库
├── scripts/
│   └── import-cet4-archive.mjs # 四级历年真题与作文离线构建脚本
├── tests/
│   ├── regress.mjs             # 全站冒烟回归套件
│   ├── validate-banks.mjs      # 题库结构与 KaTeX 公式校验（1,112 表达式）
│   └── e2e/                    # 按功能模块归类的端到端自动化验收套件
├── docs/
│   ├── ARCHITECTURE.md         # 系统架构与安全隐私模型
│   ├── DEPLOYMENT.md           # 本地开发与公网部署指南
│   ├── images/                 # README 高清实机预览图
│   └── ui-prototypes/          # 15 套交互式 UI 视觉探索原型与设计规范（支持 GitHub Pages）
├── CHANGELOG.md
└── LICENSE
```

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
npm run test:search       # 端到端验收：一手检索旗舰版（70 项）
npm run test:verify       # 端到端验收：依据核查深度 AI 审稿（83 项）
npm run test:paper        # 端到端验收：整篇论文导入与自检（53 项）
npm run test:schedule     # 端到端验收：周课表与 AI 截图识课表（56 项）
npm run test:cet4         # 端到端验收：76 套四级真题与作文库（54 项）
npm run test:whiteboard   # 端到端验收：希沃级无限草稿白板（47 项）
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
