import { analyze, getModelConfig } from './analyze-core.mjs';
import { checkSameOrigin, assertSafeExternalUrl, llmLoopbackAllowed } from './net-guard.js';

export { getModelConfig };

// 前端激活的模型配置 → analyze-core 的 config 形状；apiKey 可选（兼容本地无鉴权网关）
export function configFromLlm(llm) {
  const model = typeof llm?.model === 'string' ? llm.model.trim() : '';
  const base = typeof llm?.baseUrl === 'string' ? llm.baseUrl.trim() : '';
  if (!model || !base) return null;
  let url;
  try { url = new URL(base); } catch { throw Object.assign(new Error('接口地址不是有效的 URL。'), { status: 400 }); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw Object.assign(new Error('接口地址必须为 HTTP 或 HTTPS 的模型接口根地址。'), { status: 400 });
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions';
  const apiKey = typeof llm.apiKey === 'string' ? llm.apiKey.trim() : '';
  return { url, model, apiKey: apiKey || undefined, responseFormat: undefined };
}

export function mountAnalyzeRoutes(app, envConfig) {
  app.get('/api/config', (_req, res) => {
    res.json({ configured: Boolean(envConfig), model: envConfig?.model ?? null });
  });

  app.post('/api/analyze', async (req, res) => {
    try {
      if (!checkSameOrigin(req)) {
        return res.status(403).json({ error: '请从本工作台发起分析。' });
      }
      const { llm, ...payload } = req.body || {};
      const config = configFromLlm(llm) || envConfig;
      if (!config) {
        return res.status(503).json({ error: '尚未配置模型。请在右上角「模型与工具设置」中保存配置，或先体验示例演练。' });
      }
      await assertSafeExternalUrl(config.url.href, { allowLoopback: llmLoopbackAllowed(), label: '模型接口地址' });
      const abort = new AbortController();
      res.once('close', () => { if (!res.writableEnded) abort.abort(); });
      const result = await analyze(config, payload, abort.signal);
      res.json(result);
    } catch (error) {
      if (res.destroyed || res.writableEnded) return;
      if (!error.status) process.stderr.write(`[analyze] ${error.message}\n`);
      res.status(error.status ?? 500).json({ error: error.status ? error.message : '工作台暂时无法完成请求。' });
    }
  });
}