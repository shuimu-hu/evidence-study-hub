export const MAX_PAYLOAD_BYTES = 120 * 1024;
export const MAX_TOTAL_SUBTITLE_BYTES = 600 * 1024;
export const MAX_COURSE_PAGES = 200;
export const MAX_SUBTITLE_FILES = 15;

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
    .filter((page) => page.cid > 0)
    .slice(0, MAX_COURSE_PAGES);
}

function splitSrtEntries(srt) {
  const headers = [...srt.matchAll(/^\d+\n\d{2,}:\d{2}:\d{2},\d{3} --> \d{2,}:\d{2}:\d{2},\d{3}/gm)];
  if (!headers.length) return srt ? [srt] : [];
  return headers.map((header, index) => srt.slice(header.index, headers[index + 1]?.index).replace(/\n+$/, ''));
}

function utf8ByteLength(value) {
  return new TextEncoder().encode(value).length;
}

function truncateUtf8(value, maxBytes) {
  if (!value || maxBytes <= 0) return '';
  const encoder = new TextEncoder();
  if (encoder.encode(value).length <= maxBytes) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const splitsSurrogate = middle < value.length
      && /[\uD800-\uDBFF]/.test(value[middle - 1])
      && /[\uDC00-\uDFFF]/.test(value[middle]);
    const end = splitsSurrogate ? middle - 1 : middle;
    if (end <= low) {
      high = middle - 1;
      continue;
    }
    if (encoder.encode(value.slice(0, end)).length <= maxBytes) low = end;
    else high = end - 1;
  }
  return value.slice(0, low);
}

function truncateSrtToFit(srt, maxBytes) {
  if (!srt || maxBytes <= 0) return '';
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
  return kept.length ? kept.join('\n\n') : truncateUtf8(srt, maxBytes);
}

function collectMaterialSources(materials, actualPage, subtitleTrack, srtText) {
  if (materials !== undefined && materials !== null) {
    if (Array.isArray(materials)) {
      return materials.map((material) => ({ key: undefined, material }));
    }
    if (typeof materials === 'object') {
      return Object.entries(materials).map(([key, material]) => ({ key, material }));
    }
    return [];
  }
  if (!subtitleTrack || typeof srtText !== 'string' || !srtText.trim()) return [];
  return [{ key: String(actualPage), material: { page: actualPage, ext: 'srt', text: srtText } }];
}

export function buildExtensionCoursePayload({ meta, currentPage, subtitleTrack, srtText, materials, selectedPages } = {}) {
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
  const validPages = new Set(pages.map((item) => item.page));
  const sources = collectMaterialSources(materials, actualPage, subtitleTrack, srtText)
    .map(({ key, material }) => {
      if (!material || typeof material !== 'object') return null;
      const page = Number(material.page === undefined ? key : material.page);
      const ext = material.ext === undefined ? 'srt' : material.ext;
      if (!Number.isSafeInteger(page) || page <= 0 || !validPages.has(page)) return null;
      if (ext !== 'srt' || typeof material.text !== 'string') return null;
      const text = material.text.replace(/\r\n?/g, '\n').trim();
      return text ? { page, ext, text } : null;
    })
    .filter(Boolean);
  const uniqueSources = [];
  const seenPages = new Set();
  for (const source of sources) {
    if (seenPages.has(source.page)) continue;
    seenPages.add(source.page);
    uniqueSources.push(source);
  }
  const boundedSources = uniqueSources.slice(0, MAX_SUBTITLE_FILES);
  const currentSource = uniqueSources.find((source) => source.page === actualPage);
  if (currentSource && !boundedSources.includes(currentSource)) {
    boundedSources[boundedSources.length - 1] = currentSource;
  }
  let remainingSubtitleBytes = MAX_TOTAL_SUBTITLE_BYTES;
  for (const [index, source] of boundedSources.entries()) {
    if (remainingSubtitleBytes <= 0) break;
    const share = Math.floor(remainingSubtitleBytes / (boundedSources.length - index));
    const maxBytes = Math.min(MAX_PAYLOAD_BYTES, share);
    const truncated = truncateSrtToFit(source.text, maxBytes);
    if (!truncated) continue;
    payload.materials[source.page] = {
      page: source.page,
      name: `P${source.page}-B站字幕.srt`,
      ext: source.ext,
      text: truncated,
    };
    remainingSubtitleBytes -= utf8ByteLength(truncated);
  }
  const requestedPages = Array.isArray(selectedPages)
    ? [...new Set(selectedPages.map(Number).filter((page) => validPages.has(page)))].slice(0, MAX_COURSE_PAGES)
    : [];
  payload.selectedPages = requestedPages.length
    ? requestedPages
    : (validPages.has(actualPage) ? [actualPage] : pages.map((item) => item.page));

  const materialPages = Object.keys(payload.materials);
  if (materialPages.length === 1) {
    const page = Number(materialPages[0]);
    const material = payload.materials[page];
    const source = sources.find(({ key, material: raw }) => Number(raw?.page === undefined ? key : raw?.page) === page);
    const originalText = source?.material?.text || material.text;
    let textBytes = Math.max(0, MAX_PAYLOAD_BYTES - utf8ByteLength(JSON.stringify({
      ...payload,
      materials: { [page]: { ...material, text: '' } },
    })));
    while (textBytes >= 0) {
      material.text = truncateSrtToFit(originalText, textBytes);
      const payloadBytes = utf8ByteLength(JSON.stringify(payload));
      if (payloadBytes <= MAX_PAYLOAD_BYTES) break;
      if (textBytes === 0) throw new Error('课程目录过大，无法压缩到 120KB 以内');
      textBytes = Math.max(0, textBytes - (payloadBytes - MAX_PAYLOAD_BYTES) - 1);
    }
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
