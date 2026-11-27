import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mountChatRoutes } from './server/chat.js';
import { mountAnalyzeRoutes, getModelConfig } from './server/analyze.js';
import { mountModulesApi } from './server/modules-api.js';
import { mountWebdavRoutes } from './server/webdav.js';
import { mountPacksProxy } from './server/packs-proxy.js';
import { mountCourseRoutes } from './server/course-ingest.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';

let envConfig = null;
try {
  envConfig = getModelConfig(process.env);
} catch (e) {
  process.stderr.write(`[server] .env 模型配置无效：${e.message}\n`);
}

const app = express();
app.disable('x-powered-by');
// 反向代理（Nginx / Caddy 等）后正确识别客户端协议与来源
app.set('trust proxy', 1);
const jsonParser = express.json({ limit: '2mb' });
// check-draft / 带草稿图的 tutor/turn / 课表截图识别携带大 Base64 图片，由路由级大解析器单独处理
const MULTIMODAL_PATHS = new Set(['/api/quiz/check-draft', '/api/tutor/turn', '/api/tutor/turn/stream', '/api/schedule/parse-image']);
app.use((req, res, next) => MULTIMODAL_PATHS.has(req.path) ? next() : jsonParser(req, res, next));

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'evidence-study-hub', version: '1.0.0' }));

mountChatRoutes(app);
mountAnalyzeRoutes(app, envConfig);
mountModulesApi(app);
mountWebdavRoutes(app);
mountPacksProxy(app);
mountCourseRoutes(app, { envConfig });

const pdfjsRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist');
app.get('/pdfjs/pdf.mjs', (_req, res) => res.sendFile(path.join(pdfjsRoot, 'build/pdf.mjs')));
app.get('/pdfjs/pdf.worker.mjs', (_req, res) => res.sendFile(path.join(pdfjsRoot, 'build/pdf.worker.mjs')));
app.use('/pdfjs/cmaps', express.static(path.join(pdfjsRoot, 'cmaps'), { immutable: true, maxAge: '7d' }));
app.use('/pdfjs/standard_fonts', express.static(path.join(pdfjsRoot, 'standard_fonts'), { immutable: true, maxAge: '7d' }));

app.use(express.static(path.resolve(__dirname, 'public'), { extensions: ['html'] }));

app.use((req, res) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/pdfjs/')) {
    return res.status(404).json({ error: '未找到接口或资源。' });
  }
  res.status(404).sendFile(path.resolve(__dirname, 'public/index.html'));
});

app.use((error, _req, res, _next) => {
  const status = error.type === 'entity.too.large' ? 413 : (error.status || 500);
  if (status >= 500) process.stderr.write(`[server] ${error.message}\n`);
  res.status(status).json({ error: status === 413 ? '请求内容超出长度限制。' : '工作台暂时无法完成请求。' });
});

const server = app.listen(port, host, () => {
  process.stderr.write(`[server] 循证学习工作台 http://${host}:${port}${envConfig ? `（兜底模型：${envConfig.model}）` : '（未配置兜底模型，可在前端设置）'}\n`);
});
server.on('error', (e) => {
  process.stderr.write(`[server] 启动失败：${e.code === 'EADDRINUSE' ? `端口 ${port} 已被占用，请关闭占用进程或设置 PORT 环境变量。` : e.message}\n`);
  process.exit(1);
});