export const MAX_PAYLOAD_BYTES = 120 * 1024;

export function extractBvidFromUrl(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !['www.bilibili.com', 'm.bilibili.com'].includes(url.hostname)) return null;
    const match = /(?:^|\/)video\/(BV[0-9A-Za-z]{10})(?:\/|$)/.exec(url.pathname);
    if (match) return match[1];
    const param = url.searchParams.get('bvid');
    if (param && /^BV[0-9A-Za-z]{10}$/.test(param)) return param;
    const seg = /(?:^|\/)(BV[0-9A-Za-z]{10})(?:\/|$)/.exec(url.pathname);
    return seg ? seg[1] : null;
  } catch {
    return null;
  }
}

export function extractPageFromUrl(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const value = new URL(raw).searchParams.get('p');
    if (!value || !/^\d+$/.test(value)) return null;
    const page = Number(value);
    return Number.isSafeInteger(page) && page > 0 ? page : null;
  } catch {
    return null;
  }
}

export function formatSrtTime(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return '00:00:00,000';
  const totalMs = Math.round(value * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const millis = totalMs % 1000;
  return [hours, minutes, secs, millis]
    .map((part, index) => String(part).padStart(index === 3 ? 3 : 2, '0'))
    .join(':')
    .replace(/:(\d{3})$/, ',$1');
}

export function subtitleBodyToSrt(body, maxBytes = MAX_PAYLOAD_BYTES) {
  if (!Array.isArray(body)) return '';
  const encoder = new TextEncoder();
  const cues = [];
  let size = 0;
  for (const item of body) {
    if (!item || typeof item !== 'object') continue;
    const content = typeof item.content === 'string' ? item.content.replace(/\r\n?/g, '\n').trim() : '';
    let from = Number(item.from);
    let to = Number(item.to);
    if (!content || !Number.isFinite(from) || !Number.isFinite(to)) continue;
    from = Math.max(0, from);
    to = Math.max(0, to);
    if (to < from) [from, to] = [to, from];
    const cue = `${cues.length + 1}\n${formatSrtTime(from)} --> ${formatSrtTime(to)}\n${content}`;
    const addition = encoder.encode(`${cues.length ? '\n\n' : ''}${cue}`).length;
    if (size + addition > maxBytes) break;
    cues.push(cue);
    size += addition;
  }
  return cues.join('\n\n');
}

export function pickBestSubtitleTrack(subtitles) {
  if (!Array.isArray(subtitles)) return null;
  const valid = subtitles.filter(
    (track) => track && typeof track === 'object' && typeof track.subtitle_url === 'string' && track.subtitle_url.trim(),
  );
  const isChinese = (track) => /zh|chinese|中文|汉语|简体|繁體|繁体/i.test(`${track.lan || ''} ${track.lan_doc || ''}`);
  return (
    valid.find((track) => String(track.lan || '').toLowerCase() === 'zh-cn') ||
    valid.find((track) => String(track.lan || '').toLowerCase() === 'ai-zh') ||
    valid.find(isChinese) ||
    valid[0] ||
    null
  );
}

function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, maxLength) : '';
}

function cleanDuration(value) {
  const duration = Number(value);
  return Number.isFinite(duration) && duration >= 0 ? Math.round(duration) : 0;
}

function cleanPages(pages) {
  if (!Array.isArray(pages)) return [];
  return pages
    .map((item, index) => ({
      page: Number.isSafeInteger(Number(item?.page)) && Number(item.page) > 0 ? Number(item.page) : index + 1,
      cid: Number.isSafeInteger(Number(item?.cid)) && Number(item.cid) > 0 ? Number(item.cid) : 0,
      part: cleanText(item?.part, 300),
      duration: cleanDuration(item?.duration),
    }))
    .filter((page) => page.cid > 0);
}

function splitSrtEntries(srt) {
  const headers = [...srt.matchAll(/^\d+\n\d{2,}:\d{2}:\d{2},\d{3} --> \d{2,}:\d{2}:\d{2},\d{3}/gm)];
  if (!headers.length) return srt ? [srt] : [];
  return headers.map((header, index) => srt.slice(header.index, headers[index + 1]?.index).replace(/\n+$/, ''));
}

function truncateSrtToFit(srt, maxBytes) {
  if (!srt) return '';
  const encoder = new TextEncoder();
  if (encoder.encode(srt).length <= maxBytes) return srt;
  const kept = [];
  let size = 0;
  for (const cue of splitSrtEntries(srt)) {
    const addition = cue.length ? encoder.encode(`${kept.length ? '\n\n' : ''}${cue}`).length : 0;
    if (size + addition > maxBytes) break;
    kept.push(cue);
    size += addition;
  }
  return kept.join('\n\n');
}

export function buildExtensionCoursePayload({ meta, currentPage, subtitleTrack, srtText } = {}) {
  const pages = cleanPages(meta?.pages);
  const page = Number.isSafeInteger(Number(currentPage)) && Number(currentPage) > 0 ? Number(currentPage) : 1;
  const matchedPage = pages.find((item) => item.page === page) || pages[0];
  const actualPage = matchedPage?.page || page;
  const urlBvid = extractBvidFromUrl(meta?.url);
  const rawBvid = typeof meta?.bvid === 'string' ? meta.bvid.trim() : '';
  const bvid = rawBvid || urlBvid;
  if (!/^BV[0-9A-Za-z]{10}$/.test(bvid) || (urlBvid && urlBvid !== bvid)) throw new Error('无效的 BV 号');
  const payload = {
    bvid,
    title: cleanText(meta?.title, 300) || '未命名课程',
    owner: cleanText(meta?.owner, 120),
    desc: cleanText(meta?.desc, 400),
    duration: cleanDuration(meta?.duration),
    url: `https://www.bilibili.com/video/${bvid}`,
    pages,
    selectedPages: [],
    materials: {},
  };
  const hasSubtitle = Boolean(subtitleTrack && typeof srtText === 'string' && srtText.trim());
  const materialName = `P${actualPage}-B站字幕.srt`;
  if (hasSubtitle) {
    payload.materials[actualPage] = {
      page: actualPage,
      name: materialName,
      ext: 'srt',
      text: srtText,
    };
  }
  payload.selectedPages = pages.some((item) => item.page === actualPage) ? [actualPage] : pages.map((item) => item.page);
  let text = payload.materials[actualPage]?.text;
  if (typeof text === 'string') {
    text = truncateSrtToFit(text, MAX_PAYLOAD_BYTES - 4096);
    const cues = text ? splitSrtEntries(text) : [];
    const encoder = new TextEncoder();
    let low = 0;
    let high = cues.length;
    let best = '';
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const candidate = cues.slice(0, middle).join('\n\n');
      payload.materials[actualPage].text = candidate;
      if (encoder.encode(JSON.stringify(payload)).length <= MAX_PAYLOAD_BYTES) {
        best = candidate;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    payload.materials[actualPage].text = best;
  }
  if (new TextEncoder().encode(JSON.stringify(payload)).length > MAX_PAYLOAD_BYTES) {
    throw new Error('课程目录过大，无法压缩到 120KB 以内');
  }
  return payload;
}

export function validateHubUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('请填写工作台地址');
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('工作台地址格式不正确');
  }
  if (url.username || url.password) throw new Error('工作台地址不能包含账号或密码');
  const isLoopbackHttp = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  if (url.protocol !== 'https:' && !isLoopbackHttp) {
    throw new Error('仅支持 https:// 或本机 http://127.0.0.1 / http://localhost');
  }
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/$/, '');
}
