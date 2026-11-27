import { SearchError, searchProviders, testProvider } from './search-service.js';

export function mountSearchRoutes(app) {
  app.post('/api/search/test', async (req, res) => {
    try {
      const { provider, config } = req.body || {};
      const result = await testProvider(provider, config);
      res.json(result);
    } catch (error) {
      const safe = error instanceof SearchError ? error : new SearchError('provider_unavailable', '搜索服务暂时不可用。');
      res.status(safe.status || 502).json({ ok: false, error: safe.message, code: safe.code });
    }
  });

  app.post('/api/search', async (req, res) => {
    try {
      const { results, errors } = await searchProviders(req.body?.query || req.body?.question, req.body?.search, { limit: Number(req.body?.limit) || 8 });
      res.json({ ok: true, results, errors });
    } catch (error) {
      const safe = error instanceof SearchError ? error : new SearchError('provider_unavailable', '搜索服务暂时不可用。');
      res.status(safe.status || 502).json({ ok: false, error: safe.message, code: safe.code });
    }
  });
}
