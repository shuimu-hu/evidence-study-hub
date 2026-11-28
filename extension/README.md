# 循证学习工作台 · 网课收课助手

纯本地、零构建依赖的 Chrome Manifest V3 伴侣扩展。只有你主动点击扩展图标时，才会读取当前 B 站视频页的公开分 P 和当前分 P 字幕并在弹窗中预览；只有再点击「一键送入循证学习工作台」时，才会把所选课程载荷发送到工作台。

## 3 步安装

1. 打开 Chrome，在地址栏输入 `chrome://extensions` 并回车。
2. 开启页面右上角的「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择本仓库的 `extension/` 目录。完成后，建议将「循证学习工作台 · 网课收课助手」固定到工具栏。

## 使用

1. 打开任意 `https://www.bilibili.com/video/BV...` 网课视频页。
2. 点击右上角扩展图标，确认当前分 P、字幕检测结果和导入范围。
3. 工作台地址默认是 `http://127.0.0.1:8787`，可改成 `http://127.0.0.1:8798`、`http://localhost:端口` 或 HTTPS 地址；地址只保存在本机。
4. 点击「一键送入循证学习工作台」。工作台确认接收后，扩展清理暂存载荷。
5. 有字幕时，也可以点击「下载当前分 P 字幕 (.srt)」，离线拖入工作台。

工作台需要实现以下桥接协议：扩展向工作台页面发送 `ESH_EXTENSION_COURSE_IMPORT`，主站处理完成后回复 `{ type: 'ESH_EXTENSION_COURSE_IMPORT_ACK', ok: true, bvid: 'BV...' }`。8 秒内未收到有效回执时，扩展保留暂存数据并显示错误；字幕仍可下载后离线导入。

## 隐私声明

- 不读取 `document.cookie`，不读取或提取 SESSDATA、Token、Authorization 等凭据。
- B 站接口请求由视频页面上下文以浏览器原生会话发出，扩展不接触浏览器 Cookie，也不向工作台或第三方发送 Cookie。
- 传给工作台的内容仅包含：BV 号、标题、UP 主、公开简介、时长、公开分 P 目录、所选分 P，以及当前分 P 的真实字幕纯文本。
- 字幕地址仅允许 HTTPS 的 `bilibili.com` 或其子域名；载荷按字段白名单构造并限制在 120KB 内。
- `host_permissions` 仅包含 `https://www.bilibili.com/video/*`，不申请 `<all_urls>`。
- 没有定时任务、后台抓取、批量爬取或静默上传。Manifest 中的事件驱动 Service Worker 只响应你在弹窗中主动点击的导入操作。

## 验证

```powershell
node --test tests/extension-bridge.mjs
git diff --check
```
