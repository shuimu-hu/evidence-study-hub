import { assertSafeExternalUrl, checkSameOrigin } from './net-guard.js';

const BVID_RE = /^BV[0-9A-Za-z]{10}$/;
const UPSTREAM_ERROR = 'B 站公开目录暂时无法读取。你仍可直接上传字幕或粘贴逐字稿，在本机完成解析。';

export function extractBvid(input) {
  const match = String(input || '').match(/BV[0-9A-Za-z]{10}/);
  return match ? match[0] : '';
}

function cleanText(value, maxLength) {
  return String(value ?? '').replace(/\0/g, '').trim().slice(0, maxLength);
}

function cleanDuration(value) {
  const duration = Math.max(0, Math.floor(Number(value) || 0));
  return Number.isSafeInteger(duration) ? duration : 0;
}

export async function fetchBilibiliMeta(bvid, fetchImpl = globalThis.fetch) {
  if (!BVID_RE.test(String(bvid || ''))) {
    throw Object.assign(new Error('BV 号格式不正确。'), { status: 400 });
  }
  const url = `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`;
  await assertSafeExternalUrl(url, { allowLoopback: false, label: 'B站公开接口' });

  let upstream;
  try {
    upstream = await fetchImpl(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json' },
    });
  } catch {
    throw Object.assign(new Error(UPSTREAM_ERROR), { status: 502 });
  }
  if (!upstream?.ok) {
    throw Object.assign(new Error(UPSTREAM_ERROR), { status: 502 });
  }

  let body;
  try {
    body = await upstream.json();
  } catch {
    throw Object.assign(new Error(UPSTREAM_ERROR), { status: 502 });
  }
  if (!body || body.code !== 0 || !body.data || typeof body.data !== 'object') {
    throw Object.assign(new Error(UPSTREAM_ERROR), { status: 502 });
  }

  const data = body.data;
  const pages = Array.isArray(data.pages)
    ? data.pages.slice(0, 200).map((item, index) => ({
      page: Math.max(1, Math.floor(Number(item?.page) || index + 1)),
      cid: Math.max(0, Math.floor(Number(item?.cid) || 0)),
      part: cleanText(item?.part || `第 ${index + 1} 集`, 160),
      duration: cleanDuration(item?.duration),
    }))
    : [];

  return {
    ok: true,
    bvid,
    title: cleanText(data.title || '未命名网课', 240),
    owner: cleanText(data.owner?.name || '未知 UP 主', 120),
    duration: cleanDuration(data.duration),
    desc: cleanText(data.desc, 400),
    url: `https://www.bilibili.com/video/${bvid}`,
    pages,
  };
}

export function mountCourseRoutes(app, { fetchImpl } = {}) {
  app.post('/api/course/bilibili-meta', async (req, res) => {
    if (!checkSameOrigin(req)) {
      return res.status(403).json({ error: '跨源请求已拒绝。' });
    }
    const input = String(req.body?.input || '').trim();
    if (/b23\.tv/i.test(input)) {
      return res.status(400).json({ error: '暂不支持短链跳转，请复制完整的 bilibili.com/video/BV... 链接或 BV 号。' });
    }
    const bvid = extractBvid(input);
    if (!BVID_RE.test(bvid)) {
      return res.status(400).json({ error: '未识别到有效 BV 号，请粘贴完整链接或 BV 开头的 12 位编号。' });
    }
    try {
      const meta = await fetchBilibiliMeta(bvid, fetchImpl);
      return res.json(meta);
    } catch (error) {
      const status = error?.status === 400 ? 400 : 502;
      return res.status(status).json({ error: status === 400 ? error.message : UPSTREAM_ERROR });
    }
  });
}
