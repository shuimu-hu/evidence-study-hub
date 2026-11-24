# 循证学习工作台 · Evidence Study Hub

> 让每个结论，都有据可查。面向大学生的一站式循证学习工作台：从一手检索、依据核查到辅助学习、循证刷题，8 大模块形成「检索 → 核查 → 理解 → 练习 → 复习」完整闭环。免 API Key 即可使用核心功能；配置任意 OpenAI 兼容模型后全面增强。

## 产品亮点

- **一手检索（免 Key）**：直连论文原文（OpenAlex / arXiv / Crossref）、政府统计原表、法规全文、引语考证页；新增 **PubMed 免费通道**（生物医学 / 临床 / 药物问题自动召回）与 **官方技术文档直达**（MDN / Python / PyTorch，过滤二手博客）。输出判定 + 逐字引文 + GB/T 7714 / BibTeX 引用。
- **依据核查**：汇报句逐条对照原文，支持 / 证据不足 / 矛盾三态判定与引文逐字校验；本地 BM25 智能召回；整篇批量体检看板；**PDF 原页 Canvas 视觉对照**（核查结论 ↔ 真实原页面）；`.pdf / .docx / .pptx / .md / .txt` 全格式导入（Word / PPT 为零依赖原生解析）。
- **辅助学习（NotebookLM 级 Studio）**：苏格拉底式导师、费曼角色互换演练、防泄题护栏、手写草稿识图批改；**Studio 一键多形态转化**——可折叠 / 缩放 / 导出 SVG 的知识思维导图、3 道验收题直通刷题、Markdown 笔记导出；**3 套「先预测 → 滑块实验 → 结论对照」交互式概念实验室**（拉格朗日中值定理 / 过拟合与正则化 / 置信区间与样本量）。
- **循证刷题**：考研数学一 / 二、考研英语、四六级、科研方法等内置题库；**智能切题导入**（.docx / 粘贴整卷，按题号 / 选项 / 答案自动切分）；限时闭卷模考、错题连对出库、阅读理解分栏荧光标黄、多页手写草稿纸 + 迷你希沃白板、可打印错题复盘单。
- **英语词卡**：四六级 + 考研词库、SM-2 间隔重复、划词查词、长难句精读、14 档作文 AI 精批。
- **本周课表 / 今日总览 / 复习中心**：课程空间联动、DDL 红黄预警、番茄钟、8 指标学情画像 + 雷达图 + 热力图、全模块统一复习卡。
- **PWA 离线 + 跨设备同步**：Service Worker 离线可用；学习档案一键导出 / 导入（不含任何密钥）；WebDAV 云同步（坚果云 / Nextcloud）。
- **标准 MCP Server**：`search_primary_sources` 与 `verify_claim` 两个工具，可接入 Claude Desktop 等任意 MCP 客户端。

## 1 分钟本地启动

```bash
# 需要 Node.js ≥ 22.13
npm install
npm start          # 默认 http://127.0.0.1:8787
```

打开浏览器访问 `http://127.0.0.1:8787` 即可。核心功能（直连检索、示例演练、刷题、词卡、课表、交互实验室、思维导图）**无需任何 API Key**。

可选增强：

```bash
# .env（服务端兜底模型，也可在前端「模型与工具设置」中配置，密钥仅存本机浏览器）
MODEL_NAME=deepseek-chat
MODEL_BASE_URL=https://api.deepseek.com/v1
MODEL_API_KEY=sk-...

PORT=8787            # 服务端口
HOST=127.0.0.1       # 公网部署改 0.0.0.0（建议置于 Nginx/Caddy 反代之后，已适配 trust proxy）
ALLOW_LOCAL_WEBDAV=1 # 允许同步到回环 WebDAV（本地测试用）
ALLOW_LOCAL_LLM=1    # 公网部署时仍允许回环 LLM（如本机 Ollama）
```

## 安全与隐私架构

- **密钥纪律**：API Key 仅保存在本机浏览器 localStorage，只透传转发到你填写的接口地址；不落盘、不写日志；学习档案备份与 WebDAV 同步包递归剔除全部密钥字段。
- **统一公网安全守卫**（`server/net-guard.js`）：
  - 同源校验兼容反向代理（`x-forwarded-host`），`Origin: null` / 非法来源一律 403；
  - 全部外部地址（WebDAV / LLM baseUrl）统一 SSRF 拦截：非 http(s)、云元数据 `169.254.169.254`（含 IPv4-mapped IPv6 十六进制形态）、内网保留段与 DNS 解析结果；
  - 本地回环部署默认放行本机 Ollama / 测试 Mock；公网部署默认拦截私网探测，云元数据在任何配置下绝对拦截。
- **前端 XSS 防线**：动态内容一律 `textContent` / 转义后渲染，外链仅允许 http(s)；KaTeX `trust: false`。
- **单通道超时降级**：PubMed ≤ 8s，检索通道失败静默降级，绝不拖慢主流程。

## MCP 接入示例

```bash
npm run mcp   # 等价于 node mcp-server.mjs（JSON-RPC 2.0 over stdio）
```

Claude Desktop / 任意 MCP 客户端配置：

```json
{
  "mcpServers": {
    "evidence-study-hub": {
      "command": "node",
      "args": ["/绝对路径/evidence-study-hub/mcp-server.mjs"]
    }
  }
}
```

| 工具 | 说明 |
| --- | --- |
| `search_primary_sources` | 一手检索：判定 + 逐字引文 + 来源链接（含 PubMed / 官方文档通道） |
| `verify_claim` | 免网络本地核查：BM25 证据召回 + 数字 / 引文逐字校验 |

## 测试

```bash
node tests/validate-banks.mjs      # 题库归一化 + KaTeX 全量校验
PORT=8790 node server.mjs &        # regress / seewo-pad 需先起服务
node tests/regress.mjs             # 全模块联动回归
node tests/accept-seewo-pad.mjs    # 迷你白板草稿纸专项
node tests/accept-w6.mjs           # PWA / 多模型分流 / WebDAV（自包含）
node tests/accept-w65.mjs          # UI 精装 / 学情可视化 / 移动导航（自包含）
node tests/accept-w68.mjs          # W6.8：文档导入 / 原页对照 / Studio / 安全 / MCP（自包含）
```

## 目录结构

```
server.mjs            # Express 入口（trust proxy + 静态托管 + pdfjs 资产）
mcp-server.mjs        # 标准 MCP Server（stdio）
server/               # chat / analyze / modules-api / webdav / net-guard / primary 检索管线
public/               # 前端（原生 ES Modules，无构建步骤）
  src/views/          # 一手检索 / 依据核查 / 课表 / 复习中心 / pdf-import / doc-import
  modules/            # tutor（含 concept-canvas 实验室与思维导图）/ quiz / vocab
tests/                # 回归与逐波验收脚本（产物在 tests/artifacts/）
docs/                 # 历史交接与验收文档
```

## 第三方开源许可致谢

- [pdfjs-dist](https://github.com/mozilla/pdf.js)（Apache-2.0）：PDF 文字提取与原页渲染
- [KaTeX](https://github.com/KaTeX/KaTeX)（MIT）：数学公式渲染
- [Express](https://github.com/expressjs/express)（MIT）、[cheerio](https://github.com/cheeriojs/cheerio)（MIT）、[jsdom](https://github.com/jsdom/jsdom)（MIT）、[@mozilla/readability](https://github.com/mozilla/readability)（Apache-2.0）、[unpdf](https://github.com/unjs/unpdf)（MIT）
- 写作评分提示词设计参考 [CET6-Full-Process-Learning](https://github.com/HCLEMINI/CET6-Full-Process-Learning)（MIT，Copyright (c) 2025 Kecoya），详见 `public/modules/vocab/assets/THIRD_PARTY_LICENSES.md`
- 教学策略致谢（仅借鉴思想，未搬运代码）：[BloomTutor](https://github.com/Li-Evan/BloomTutor)（MIT）、[EduChat](https://github.com/jsalsman/EduChat)（MIT）、[MathDial](https://github.com/eth-nlped/mathdial)（CC-BY-4.0）
- 交互实验室与 Studio 知识转化融合 NotebookLM Studio 与 StudyHack 交互实验室的产品思想（未使用其代码）
- 免费数据通道：OpenAlex、arXiv、Crossref、NCBI PubMed E-utilities、MDN / Python / PyTorch 官方文档