import { normalizeSearchConfig, SearchError, searchWithProviders, testSearchProvider } from '../functions/shared/search.js';
import { assertSafeExternalUrl } from './net-guard.js';

export function resolveSearchConfig(searchConfig, tavilyKey) {
  if (searchConfig && typeof searchConfig === 'object') return normalizeSearchConfig(searchConfig);
  const config = normalizeSearchConfig(null);
  const key = String(tavilyKey || process.env.TAVILY_API_KEY || '').trim();
  if (key) config.providers.tavily = { enabled: true, key };
  return config;
}

export function searchProviders(query, searchConfig, options = {}) {
  return searchWithProviders(query, resolveSearchConfig(searchConfig), {
    ...options,
    validateUrl: raw => assertSafeExternalUrl(raw, { label: 'SearXNG 实例地址' }),
  });
}

export function testProvider(id, item) {
  return testSearchProvider(id, item, {
    validateUrl: raw => assertSafeExternalUrl(raw, { label: 'SearXNG 实例地址' }),
  });
}

export { SearchError };
