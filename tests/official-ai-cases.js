export const officialAiAcceptanceCases = {
  topicTerms: {
    question: 'OpenAI 和 Anthropic 官方 Realtime API 2020 年使用条款',
    input: { date_from: '2020-01-01', date_to: '2020-12-31', max_sources: 4 },
    pages: [
      {
        publisher: 'openai', domain: 'openai.com', url: 'https://openai.com/index/realtime-api',
        title: 'OpenAI Realtime API 2020 terms', date: '2020-06-01',
        text: 'OpenAI Realtime API 2020 terms define the official service conditions and usage limits.',
      },
      {
        publisher: 'anthropic', domain: 'anthropic.com', url: 'https://www.anthropic.com/news/realtime-api',
        title: 'Anthropic Realtime API terms', date: null,
        text: 'Anthropic Realtime API terms describe the official service conditions and usage limits.',
      },
      {
        publisher: 'anthropic', domain: 'anthropic.com', url: 'https://www.anthropic.com/news/realtime-api-2019',
        title: 'Anthropic Realtime API 2019 terms', date: '2019-06-01',
        text: 'Anthropic Realtime API 2019 terms describe the older official service conditions.',
      },
    ],
  },
  incomparable: {
    question: '汇总 OpenAI 和 Anthropic 官方公告',
    input: { max_sources: 2 },
    pages: [
      {
        publisher: 'openai', domain: 'openai.com', url: 'https://openai.com/news/realtime-update',
        title: 'OpenAI Realtime API announcement', date: '2026-01-01',
        text: 'OpenAI announces Realtime API latency of 320 milliseconds for the new deployment.',
      },
      {
        publisher: 'anthropic', domain: 'anthropic.com', url: 'https://www.anthropic.com/news/realtime-update',
        title: 'Anthropic Realtime API announcement', date: '2026-01-02',
        text: 'Anthropic announces a Realtime API price of 0.02 dollars per million tokens.',
      },
    ],
  },
  partialRateLimit: {
    question: '汇总 OpenAI 和 Anthropic 官方 Realtime API 服务进展',
    input: { max_sources: 2 },
    rateLimitedPublisher: 'openai',
    pages: [
      {
        publisher: 'anthropic', domain: 'anthropic.com', url: 'https://www.anthropic.com/news/realtime-update',
        title: 'Anthropic Realtime API announcement', date: '2026-01-02',
        text: 'Anthropic announces official Realtime API availability and service details.',
      },
    ],
  },
  goldMismatch: {
    question: '上海黄金交易所 Au99.99 最近一个交易日的收盘价是否为 80 元/克？',
    input: { max_sources: 2 },
    pages: [{
      domain: 'sge.com.cn', url: 'https://www.sge.com.cn/quotation/au9999',
      title: '上海黄金交易所 Au99.99 收盘价', date: '2026-11-27', providerDate: '2026-11-28',
      text: '交易日期：2026-11-27。上海黄金交易所 Au99.99 收盘价为 82 元/克。',
    }],
  },
  goldSubstring: {
    question: '上海黄金交易所 Au99.99 最近一个交易日的收盘价是否为 28.4 元/克？',
    input: { max_sources: 2 },
    pages: [{
      domain: 'sge.com.cn', url: 'https://www.sge.com.cn/quotation/au9999',
      title: '上海黄金交易所 Au99.99 收盘价', date: '2026-11-27',
      text: '交易日期：2026-11-27。上海黄金交易所 Au99.99 收盘价为 128.4 元/克。',
    }],
  },
  goldAmbiguous: {
    question: '今日金价等于 80 吗？',
    input: { max_sources: 2 },
    pages: [{
      domain: 'sge.com.cn', url: 'https://www.sge.com.cn/quotation/au9999',
      title: '上海黄金交易所 Au99.99 收盘价', date: '2026-11-27',
      text: '交易日期：2026-11-27。上海黄金交易所 Au99.99 收盘价为 82 元/克。',
    }],
  },
  realtimeTopic: {
    question: 'OpenAI Realtime API 的最新官方公告是什么？',
    input: { max_sources: 4 },
    pages: [
      {
        publisher: 'openai', domain: 'openai.com', url: 'https://openai.com/policies/terms',
        title: 'OpenAI Terms', date: '2026-11-28',
        text: 'OpenAI official terms describe account eligibility, service usage and developer responsibilities.',
      },
      {
        publisher: 'openai', domain: 'openai.com', url: 'https://openai.com/navigation',
        title: 'OpenAI navigation', date: '2026-11-28',
        text: '',
        html: '<html><head><title>OpenAI navigation</title></head><body><nav><a href="/realtime-api">Realtime API</a></nav><main><p>OpenAI developer documentation and account settings.</p></main></body></html>',
      },
      {
        publisher: 'openai', domain: 'openai.com', url: 'https://openai.com/index/realtime-api-announcement',
        title: 'OpenAI Realtime API announcement', date: '2026-11-28',
        text: 'OpenAI announces Realtime API availability with new audio session controls for developers.',
      },
    ],
  },
  latencyIncomparable: {
    question: '核对 OpenAI 和 Anthropic 官方公告中的小输入中位延迟与大输入 P95 延迟是否一致',
    input: { max_sources: 2 },
    pages: [
      {
        publisher: 'openai', domain: 'openai.com', url: 'https://openai.com/news/latency',
        title: 'OpenAI latency results', date: '2026-11-28',
        text: '在 ToolBench 基准、batch size 1 条件下，小输入的中位延迟为 120 ms。',
      },
      {
        publisher: 'anthropic', domain: 'anthropic.com', url: 'https://www.anthropic.com/news/latency',
        title: 'Anthropic latency results', date: '2026-11-28',
        text: '在 ToolBench 基准、batch size 1 条件下，大输入的 P95 延迟为 300 ms。',
      },
    ],
  },
  latencyConflict: {
    question: '核对 OpenAI 和 Anthropic 官方公告中的 ToolBench 中位延迟是否一致',
    input: { max_sources: 2 },
    pages: [
      {
        publisher: 'openai', domain: 'openai.com', url: 'https://openai.com/news/latency',
        title: 'OpenAI latency results', date: '2026-11-28',
        text: '在 ToolBench 基准、batch size 1 条件下，中位延迟为 120 ms。',
      },
      {
        publisher: 'anthropic', domain: 'anthropic.com', url: 'https://www.anthropic.com/news/latency',
        title: 'Anthropic latency results', date: '2026-11-28',
        text: '在 ToolBench 基准、batch size 1 条件下，中位延迟为 130 ms。',
      },
    ],
  },
  todayAi: {
    question: '今日 AI 最新进展，重点检索 OpenAI、Anthropic 官方公告',
    input: { max_sources: 5 },
    pages: [
      {
        publisher: 'openai', domain: 'openai.com', url: 'https://openai.com/news/today',
        title: 'OpenAI 今日公告', date: '2026-11-28', providerDate: '2026-11-20',
        text: 'OpenAI 今日发布新的语音会话控制，并向开发者开放。',
      },
      {
        publisher: 'anthropic', domain: 'anthropic.com', url: 'https://www.anthropic.com/news/today',
        title: 'Anthropic 今日公告', date: '2026-11-28',
        text: 'Anthropic 今日公布新的研究工具，供研究团队使用。',
      },
      {
        publisher: 'openai', domain: 'openai.com', url: 'https://openai.com/news/old',
        title: 'OpenAI 旧公告', date: '2026-11-20', providerDate: '2026-11-28',
        text: 'OpenAI 宣布此前的研究工具更新，这次更新为早期测试用户提供新的实验功能，并说明相关访问条件与使用范围。',
      },
      {
        publisher: 'openai', domain: 'openai.com', url: 'https://openai.com/news/undated',
        title: 'OpenAI 日期未知页面', date: null, providerDate: '2026-11-28',
        text: 'OpenAI 提供开发者资源和账户帮助。',
      },
    ],
  },
  ganBreakdown: {
    question: '氮化镓击穿场强等于 3.3 MV/cm',
    input: { max_sources: 2 },
    pages: [{
      domain: 'nature.com', url: 'https://www.nature.com/articles/gan-breakdown',
      title: 'GaN breakdown field measurement', date: '2026-11-28',
      text: 'The measured GaN breakdown field is 3.3 MV/cm under the reported experimental conditions.',
    }],
  },
  rtxMemory: {
    question: 'RTX5090 显存等于 32 GB',
    input: { max_sources: 4 },
    pages: [
      {
        domain: 'nvidia.com', url: 'https://www.nvidia.com/rtx-5090',
        title: 'NVIDIA RTX 5090 specifications', date: '2026-11-28',
        text: 'RTX5090 has 32 GB of video memory.',
      },
      {
        domain: 'nvidia.com', url: 'https://www.nvidia.com/rtx-5090-d',
        title: 'NVIDIA RTX 5090 D specifications', date: '2026-11-28',
        text: 'RTX 5090 D has 32 GB of video memory.',
      },
      {
        domain: 'nvidia.com', url: 'https://www.nvidia.com/rtx-5090-laptop',
        title: 'NVIDIA RTX 5090 laptop specifications', date: '2026-11-28',
        text: 'The RTX 5090 mobile version has 32 GB of video memory.',
      },
      {
        domain: 'example.org', url: 'https://example.org/unrelated-32',
        title: 'Unrelated 32 GB storage', date: '2026-11-28',
        text: 'This storage device has 32 GB capacity and is not a graphics card.',
      },
    ],
  },
};

export function officialCaseResults(testCase, query) {
  const domain = String(query || '').match(/site:([^\s]+)/)?.[1];
  return testCase.pages.filter(page => !domain || page.domain === domain).map(page => ({
    title: page.title,
    url: page.url,
    snippet: page.text,
    publishedDate: page.providerDate || page.date,
  }));
}

export function officialCaseHtml(page) {
  if (page.html) return page.html;
  const published = page.date ? `<meta property="article:published_time" content="${page.date}">` : '';
  return `<html><head><title>${page.title}</title>${published}</head><body><article><p>${`${page.text} `.repeat(40)}</p></article></body></html>`;
}
