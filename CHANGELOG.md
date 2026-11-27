# Changelog

All notable changes to **Evidence Study Hub（循证学习工作台）** are documented in this file.

## [Unreleased] - 2026-11-27

### Wave 7F · 6 处 UI 精修与 360 / 390px 移动适配
- **一手检索输入区**：输入框改为「正文 + 单行工具栏」双层结构，模型选择与停止生成按钮收拢到右侧；模型弹层限制宽度和最大高度，批量核查模式保持紧凑横排，筛选条改为轻量无框文字样式。
- **模型设置**：无已存配置时隐藏配置选择行并显示引导空状态；支持未保存的「新建配置」项，切换 / 删除配置后同步刷新，设置与复习中心下拉框统一自定义箭头。
- **资源与导入中心**：官方题库和英语词书 / 作文 / 语料包改为纵向等距行列表；桌面三列对齐，移动端信息、显示开关与下载操作分区排列，避免按钮挤换行。
- **统一复习中心**：页签改为可横向滚动的下划线导航；今日队列与学情画像空状态改用轻量 SVG 卡片图标；主要按钮补齐禁用态，下拉框与页签计数样式统一。
- **依据核查**：移除标题区实体卡片背景与边框，改为透明底部分隔线，压缩移动端额外内边距。
- **新手引导与全局移动布局**：教程仅由顶栏按钮手动触发，不再自动弹出邀请卡，并更新模块数量与选择器；主内容 / 顶栏增加宽度约束，补齐 360px 极窄屏断点，覆盖 390px 手机导航、搜索与资源弹层布局。

### 算法判题隔离与导出修复
- **Web Worker 沙箱判题**：算法题样例测试移入独立 Web Worker，3 秒超时后强制 `terminate()`，避免死循环或深递归阻塞主线程；Worker 不可用或运行异常时保留同步兼容回退，并区分钟法错误、函数缺失与超时结果。
- **Markdown 导出**：修正错题复盘单导出时引用块缺少空格的问题。

### Wave 7G · B 站公开目录 + 本地字幕解析网课收课
- **B 站公开目录**：新增 `POST /api/course/bilibili-meta` 与 `server/course-ingest.js`，从完整链接 / BV 号读取标题、UP 主、时长、简介和最多 200 个分 P；仅获取公开元数据，不下载字幕，不支持 `b23.tv` 短链。路由具备同源校验、SSRF 守卫、禁止重定向与 8 秒超时。
- **本机字幕 / 逐字稿解析**：新增 `public/src/course-ingest.js`，支持 `.srt / .vtt`、行首 `[mm:ss]` 时间戳和普通段落；清理字幕标签与 HTML 实体，跳过 VTT 的 `NOTE / STYLE / REGION` 块，按约 90 秒或 280 字合并细碎片段，最多形成 40 个学习分段。
- **统一导入中心「网课收课」页签**：支持拉取并勾选分 P、拖入 / 选择字幕或逐字稿、实时时间戳预览、B 站分 P 与秒级跳转链接；导入草稿与其他页签隔离，可存入课程材料库、生成 3–5 张带时间戳溯源的复习卡或导出 Markdown。
- **学习链路联动**：辅助学习 Studio 新增网课入口，课程材料可送入思维导图与验收题；导图过滤标题、目录和 URL 等元数据，复习中心注册「网课收课」卡片类型。
- **离线壳更新**：Service Worker 升级至 `quiz-views-v7`，加入 `public/src/course-ingest.js` 代码资产，继续保持内容 JSON 零预缓存。

### Wave 7H · 4 风格 AI 精编、4 层三向联动导图、BM25 循证问答与个人批注
- **专属网课研学工作台**：新增 `public/modules/tutor/course-workspace.js`，课程会话进入全高独占工作区，隐藏重复的普通聊天、导图与工具区，保留验收题、视觉工具和完整笔记导出；自由研学 / 费曼会话仍使用原界面。
- **4 风格精编**：提供期末速通、学术严谨、考点公式、通俗直觉四种风格；`POST /api/course/synthesize` 调用 OpenAI 兼容模型，前端配置优先、服务端配置兜底，请求 60 秒超时。服务端校验讲义结构、清洗字段并阻止密钥泄漏，所有章节、术语、导图节点、问题与复习卡均锚定输入中的真实时间戳，原文摘录由服务端回填。
- **无缝本地降级**：模型缺失、超时或返回异常时自动生成本地精编；切换风格可立即重排本地讲义，课程原文、时间戳、批注与问答历史完整保留，模型配置不写入会话或备份。
- **4 层三向联动 SVG 导图**：主题 → 模块 → 核心概念 → 公式 / 易错点；点击节点可查看解释、定位讲义、围绕节点追问或打开原视频，问答引用可反向定位章节。支持折叠、缩放、深浅主题实时适配、标签容量校验与静态配色 SVG 导出。
- **课程级 BM25 循证问答**：索引课程原文、精编要点、公式、易错点、术语和个人批注，使用中英文分词与中文二元词召回，返回相关度和 `[P1]` 等证据编号；模型仅依据召回段落回答，无模型时使用本地原文证据回答。当前答案与历史记录均支持点击编号 / 时间戳定位。
- **个人批注与复习闭环**：章节批注 / 口诀自动保存并纳入 BM25 检索和讲义搜索，可随完整 Markdown 导出；问答按会话隔离保存，复习卡支持翻面、全部存入统一复习中心及单独导出讲义。
- **移动端与回归**：课程工作台接入移动端导师抽屉自动折叠，覆盖桌面与 390px 布局及深浅主题横向溢出检查；新增 `tests/course-synthesize.mjs`（6 项单测）和扩展 `tests/e2e/course-ingest.mjs`（73 项检查）。Service Worker 升级至 `quiz-views-v8`，加入课程工作台代码资产且保持零内容 JSON 预缓存。

## [1.1.0] - 2026-11-26

### Design System & Multi-Subview Architecture
- **Claude × Linear OKLCH Visual Unification**: Unified all 8 module stylesheets to the warm obsidian / ivory terracotta palette (`oklch`), eliminated nested card clutter and heavy solid CTA blocks, and removed all color emojis across `public/` (`0` remaining).
- **Evidence Quiz — 4 Sub-Views & 4 Subject Layout Engines**:
  - Split into independent sub-views: **Bookshelf Hub** (whole-card entry, subject glyphs, live online/offline dots), **Immersive Drill** (flush 44px sticky hairline nav + frameless editorial canvas + slim bottom dock), **Cross-Bank Mistakes & Favorites** (KaTeX-rendered math stems, external mistake import, printable sheets), and **Insights / Timed Exam**.
  - Added official on-demand **Data Structures & Algorithms Bank** (`algo-code.json`, 10 classic problems) with a **48/52 LeetCode split layout** and safe **in-browser JS test-case runner** (per-case pass/fail + timing).
- **English Bookshelf Hub & Sub-Views**:
  - Default **English Bookshelf Hub** (`0 MB` fetched on open) clearly decoupling Core Vocab Books from Essay Archive, Deep Listening/Long-Sentence Corpus, and Free Reading & Word Lookup Lab.
  - Replaced all clunky native `<select>` dropdowns in Vocab Study, 86-Essay Studio, and Deep Learning with custom editorial pickers & 2-column directory drawer.

### Core Shell Decoupling, Unified Import & API Usage Dashboard
- **Strict Core Shell vs Content Pack Separation**: Removed all content JSONs from `public/sw.js` `SHELL_ASSETS` (`0` JSON in SW precache); added IndexedDB offline cache (`pack-db.js`), private KB BM25 recall (`kb-query.js`), SSRF-guarded remote pack proxy (`server/packs-proxy.js`), and standalone zero-dep pack server (`scripts/build-packs.mjs`, `scripts/pack-server.mjs`).
- **Unified Import Center (`public/src/import-center.js`)**: Consolidated multi-format import (`DOCX / PDF / PPTX / TXT / MD / CSV / JSON / Paste`) inside Resource Hub for **External Mistakes**, **Exam Banks**, **Custom Essays** (auto-highlighting discourse markers), **Vocab Books**, and **Custom Listening Passages** (auto-split & auto-cloze).
- **3-Tab Workbench Settings & Local API Usage Ledger (`public/src/api-usage.js`)**: Rebuilt Settings into `Model Access | Usage & Quota | Backup & Sync` (`680px` wide), adding 6 one-click provider presets, SSRF-guarded `POST /api/llm/test` connectivity check, automatic cross-module token/call tracking, editable monthly token budget bar, and per-module usage breakdown.

## [1.0.0] - 2026-11-25

### Research & Verification Dual Engines
- **Primary Sources Search（一手检索旗舰版）**:
  - Perplexity-style horizontal source strip, inline clickable `[1][2]` citation chips (pure DOM), and filter chips for scope (`All` / `Academic` / `Statistics` / `PubMed` / `Tech Docs`) and recency (`1y` / `3y` / `5y`).
  - Consensus-style evidence distribution meter with primary-source ratio, full-text coverage, and automatic retraction warnings via OpenAlex & Crossref.
  - Elicit-style 7-column structured comparison matrix with sorting by citations/year, Open Access PDF direct links, CSV export (UTF-8 BOM + formula-injection guard), Markdown review table + GB/T 7714 bibliography export, and 1-click save to local material library.
- **Evidence Verify（依据核查深度 AI 审稿旗舰版）**:
  - Full-height 2-column workspace (`43% / 57%`) with collapsible source library, `.pdf / .docx / .pptx / .md / .txt` zero-dependency native import, and PDF original-page Canvas inspection.
  - Full-paper claim extraction & **single-paper self-audit** (automatically separates Abstract/Conclusion claims from Methods/Results evidence, with graceful fallback).
  - Deep AI peer-review summary (`POST /api/verify/peer-review`) with prioritized critical flaws and 3 defense/group-meeting Q&A prep cards.
  - FActScore-style `0–100` SVG circular health ring, Grammarly-style word-level red/green LCS diff rewrite viewer, NotebookLM-style left-pane evidence heat-map strips, Scite-style reference authenticity & retraction verification (`POST /api/verify/check-references`), and in-place external evidence backfill.

### Study, Exam & Productivity Suite
- **Guided Tutor（辅助学习 Studio）**: Balanced peer-TA guidance, Feynman teach-back scoring, multimodal handwritten draft image review, collapsible/exportable SVG mind map, and 3 interactive "Predict → Slider → Conclusion" concept labs.
- **Evidence Quiz（循证刷题）**: 4,675 sourced questions across CMC Math, Research Methods, Kaoyan Math 1/2, Kaoyan English, and **76 lazy-loaded CET-4 past papers (2015–2026, 4,332 questions)**; mini Seewo infinite whiteboard (vector single-stroke erase, arrow/shapes, auto-fading laser pointer, pan/zoom, fullscreen).
- **English Vocabulary & Writing**: 13,582 cleaned CET-4/6 + Kaoyan words with SM-2 spaced repetition, listening dictation, long-sentence reading, **76 CET-4 past essays** with cloze practice, word-count audit, and AI red/green diff grading.
- **Weekly Schedule & Memory Hub**: Notion Calendar / WakeUp-style timetable with multi-slot odd/even + `1–20` week dot matrix, conflict side-by-side columns, drag-to-create slots, AI screenshot OCR import (`POST /api/schedule/parse-image`), `.ics` round-trip, course spaces, DDL countdowns, Pomodoro timer, and unified SM-2 review center with 5-axis SVG radar & 84-day heatmap.

### Architecture, Security & Offline
- Unified `server/net-guard.js` SSRF & same-origin protection (`trust proxy` + IPv4-mapped IPv6 & cloud metadata blocking).
- PWA Service Worker with Network-First strategy for JS/CSS assets, lazy runtime caching for large past-paper archives, WebDAV cloud sync, and standard stdio MCP Server (`search_primary_sources` & `verify_claim`).
