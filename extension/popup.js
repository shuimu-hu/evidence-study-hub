import {
  buildExtensionCoursePayload,
  extractBvidFromUrl,
  subtitleBodyToSrt,
  validateHubUrl,
} from './lib/bilibili-parser.js';

const DEFAULT_HUB_URL = 'http://127.0.0.1:8787';
const elements = Object.fromEntries(
  [
    'notice', 'noticeTitle', 'noticeText', 'courseSection', 'courseTitle', 'courseBvid',
    'courseOwner', 'currentPage', 'pageCount', 'courseDuration', 'subtitleCard',
    'subtitleTitle', 'subtitleBadge', 'subtitleMessage', 'subtitlePreview', 'hubUrl',
    'hubUrlHint', 'importOptions', 'importButton', 'downloadButton', 'resultMessage',
  ].map((id) => [id, document.getElementById(id)]),
);

const state = {
  tabId: null,
  collection: null,
  srtText: '',
  hubUrl: DEFAULT_HUB_URL,
  hubValid: true,
  busy: false,
};

function setNotice(title, text, kind = '') {
  elements.notice.className = `notice${kind ? ` ${kind}` : ''}`;
  elements.noticeTitle.textContent = title;
  elements.noticeText.textContent = text;
  const spinner = elements.notice.querySelector('.spinner');
  if (spinner) spinner.hidden = Boolean(kind);
}

function setResult(message, kind = '') {
  elements.resultMessage.textContent = message;
  elements.resultMessage.className = `result-message${kind ? ` ${kind}` : ''}`;
}

function setBusy(busy) {
  state.busy = busy;
  elements.importButton.disabled = busy || !state.collection || !state.hubValid;
  elements.downloadButton.disabled = busy || !state.srtText;
  elements.importOptions.disabled = busy || !state.collection;
  elements.hubUrl.disabled = busy;
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours) return `${hours} 小时 ${minutes} 分`;
  if (minutes) return `${minutes} 分 ${secs} 秒`;
  return `${secs} 秒`;
}

function getSrtPreview(srt) {
  return srt
    .split(/\n\n/)
    .slice(0, 2)
    .map((cue) => cue.split('\n').slice(2).join('\n').trim())
    .filter(Boolean);
}

function renderCollection(collection) {
  const { meta, currentPage, subtitleTrack, subtitleBody, subtitleError } = collection;
  const pages = Array.isArray(meta.pages) ? meta.pages : [];
  const current = pages.find((page) => Number(page.page) === Number(currentPage)) || pages[0];
  elements.courseSection.hidden = false;
  elements.subtitleCard.hidden = false;
  elements.courseTitle.textContent = meta.title || '未命名课程';
  elements.courseBvid.textContent = meta.bvid;
  elements.courseOwner.textContent = meta.owner ? `UP 主：${meta.owner}` : 'UP 主未知';
  elements.currentPage.textContent = current ? `P${current.page} · ${current.part || '未命名分 P'}` : `P${currentPage}`;
  elements.currentPage.title = elements.currentPage.textContent;
  elements.pageCount.textContent = String(pages.length);
  elements.courseDuration.textContent = formatDuration(meta.duration);
  state.srtText = subtitleBodyToSrt(subtitleBody);
  elements.subtitlePreview.replaceChildren();

  if (state.srtText) {
    const language = subtitleTrack?.lan_doc || subtitleTrack?.lan || '公开字幕';
    const cueCount = state.srtText.split(/\n\n/).filter(Boolean).length;
    elements.subtitleTitle.textContent = '已检测到官方 / AI 字幕';
    elements.subtitleBadge.textContent = language;
    elements.subtitleBadge.className = 'badge ready';
    elements.subtitleMessage.textContent = `共 ${cueCount} 条字幕，可随当前分 P 一起导入，也可单独下载。`;
    for (const line of getSrtPreview(state.srtText)) {
      const paragraph = document.createElement('p');
      paragraph.textContent = line;
      elements.subtitlePreview.append(paragraph);
    }
    elements.subtitlePreview.hidden = false;
  } else if (subtitleError) {
    elements.subtitleTitle.textContent = '字幕检测未完成';
    elements.subtitleBadge.textContent = '可稍后重试';
    elements.subtitleBadge.className = 'badge empty';
    elements.subtitleMessage.textContent = `${subtitleError} 仍可导入全部分 P 目录，后续在工作台补充课件或 AI 精编。`;
    elements.subtitlePreview.hidden = true;
  } else {
    elements.subtitleTitle.textContent = '当前分 P 无官方字幕';
    elements.subtitleBadge.textContent = '无字幕';
    elements.subtitleBadge.className = 'badge empty';
    elements.subtitleMessage.textContent = '当前分P未提供公开/AI 字幕，可直接以全部分P目录导入工作台，一键 AI 深度精编或补充课件';
    elements.subtitlePreview.hidden = true;
  }
  setNotice('已读取公开课程信息', '确认导入范围和工作台地址后，再点击送入工作台。', 'success');
  setBusy(false);
}

function isSupportedBilibiliPage(raw) {
  if (extractBvidFromUrl(raw)) return true;
  try {
    const url = new URL(String(raw || ''));
    return url.protocol === 'https:'
      && ['www.bilibili.com', 'm.bilibili.com'].includes(url.hostname)
      && url.pathname.length > 1;
  } catch {
    return false;
  }
}

async function collectCurrentPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error('无法获取当前标签页，请关闭其他窗口后重试。');
  state.tabId = tab.id;
  if (!isSupportedBilibiliPage(tab.url || '')) {
    setNotice(
      '请先打开 B 站网课视频页',
      '请先打开任意 B 站网课视频页（bilibili.com/video/BV... 或合集播放页）再点击扩展',
      'error',
    );
    setBusy(false);
    return;
  }
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: collectBilibiliPageData,
    });
    if (!result?.result) throw new Error('页面没有返回课程信息，请刷新视频页后重试。');
    state.collection = result.result;
    renderCollection(state.collection);
  } catch (error) {
    setNotice('读取视频页失败', error.message || '请刷新 B 站视频页后重试。', 'error');
    setBusy(false);
  }
}

async function collectBilibiliPageData() {
  const fail = (message) => { throw new Error(message); };
  const pageUrl = new URL(location.href);
  const metaUrl = document?.querySelector?.('meta[itemprop="url"]')?.getAttribute('content') || '';
  const canonicalUrl = document?.querySelector?.('link[rel="canonical"]')?.getAttribute('href') || '';
  const paramBvid = pageUrl.searchParams.get('bvid');
  const bvid = window.__INITIAL_STATE__?.videoData?.bvid
    || location.pathname.match(/(?:^|\/)video\/(BV[0-9A-Za-z]{10})(?:\/|$)/)?.[1]
    || (paramBvid && /^BV[0-9A-Za-z]{10}$/.test(paramBvid) ? paramBvid : '')
    || location.pathname.match(/(?:^|\/)(BV[0-9A-Za-z]{10})(?:\/|$)/)?.[1]
    || metaUrl.match(/\/video\/(BV[0-9A-Za-z]{10})(?:\/|$)/)?.[1]
    || canonicalUrl.match(/\/video\/(BV[0-9A-Za-z]{10})(?:\/|$)/)?.[1]
    || '';
  const aid = location.pathname.match(/(?:^|\/)video\/av(\d+)(?:\/|$)/i)?.[1]
    || pageUrl.searchParams.get('aid')
    || '';
  if (!bvid && !aid) fail('未能识别 BV 号，请确认当前是 B 站视频播放页。');
  const initialState = window.__INITIAL_STATE__;
  let video = initialState?.videoData || null;
  if (!video || !Array.isArray(video.pages) || !video.pages.length) {
    const viewQuery = bvid ? `bvid=${encodeURIComponent(bvid)}` : `aid=${encodeURIComponent(aid)}`;
    const response = await fetch(`https://api.bilibili.com/x/web-interface/view?${viewQuery}`, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) fail(`分 P 目录读取失败（HTTP ${response.status}）。`);
    const json = await response.json();
    if (json.code !== 0 || !json.data) fail(json.message || '分 P 目录读取失败，请刷新后重试。');
    video = json.data;
  }
  const resolvedBvid = video.bvid || bvid;
  if (!resolvedBvid) fail('未能解析到有效的 BV 号，请刷新视频页后重试。');
  const pages = video.pages.map((item, index) => ({
    page: Number(item.page) || index + 1,
    cid: Number(item.cid) || 0,
    part: typeof item.part === 'string' ? item.part : `第 ${index + 1} P`,
    duration: Number(item.duration) || 0,
  })).filter((item) => item.cid > 0);
  if (!pages.length) fail('该视频没有可读取的公开分 P。');
  const urlPage = Number(pageUrl.searchParams.get('p'));
  const currentPage = Number(initialState?.p) > 0 ? Number(initialState.p) : (urlPage > 0 ? urlPage : pages[0].page);
  const current = pages.find((item) => item.page === currentPage) || pages[0];
  const meta = {
    bvid: resolvedBvid,
    title: video.title || document.title.replace(/_哔哩哔哩_bilibili$/, ''),
    owner: video.owner?.name || '',
    desc: video.desc || '',
    duration: Number(video.duration) || 0,
    url: `https://www.bilibili.com/video/${resolvedBvid}`,
    pages,
  };
  let subtitleTrack = null;
  let subtitleBody = [];
  let subtitleError = '';
  try {
    let subtitleTracks = [];
    for (const endpoint of ['https://api.bilibili.com/x/player/wbi/v2', 'https://api.bilibili.com/x/player/v2']) {
      try {
        const playerUrl = new URL(endpoint);
        playerUrl.searchParams.set('bvid', meta.bvid);
        playerUrl.searchParams.set('cid', String(current.cid));
        if (video.aid) playerUrl.searchParams.set('aid', String(video.aid));
        const playerResponse = await fetch(playerUrl, {
          credentials: 'include',
          headers: { Accept: 'application/json' },
        });
        if (!playerResponse.ok) continue;
        const playerJson = await playerResponse.json();
        if (playerJson.code !== 0) continue;
        const list = playerJson.data?.subtitle?.subtitles;
        if (Array.isArray(list) && list.length) {
          subtitleTracks = list;
          break;
        }
      } catch {
        continue;
      }
    }
    if (!subtitleTracks.length && Array.isArray(video.subtitle?.list) && video.subtitle.list.length) {
      subtitleTracks = video.subtitle.list;
    }
    const validSubtitleTracks = Array.isArray(subtitleTracks)
      ? subtitleTracks.filter((track) => track && typeof track === 'object' && typeof track.subtitle_url === 'string' && track.subtitle_url.trim())
      : [];
    const isChineseSubtitle = (track) => /zh|chinese|中文|汉语|简体|繁體|繁体/i.test(`${track.lan || ''} ${track.lan_doc || ''}`);
    subtitleTrack =
      validSubtitleTracks.find((track) => String(track.lan || '').toLowerCase() === 'zh-cn') ||
      validSubtitleTracks.find((track) => String(track.lan || '').toLowerCase() === 'ai-zh') ||
      validSubtitleTracks.find(isChineseSubtitle) ||
      validSubtitleTracks[0] ||
      null;
    if (subtitleTrack) {
      const subtitleUrl = new URL(subtitleTrack.subtitle_url, 'https://www.bilibili.com');
      const allowedHost = subtitleUrl.hostname === 'bilibili.com'
        || subtitleUrl.hostname.endsWith('.bilibili.com')
        || subtitleUrl.hostname === 'hdslb.com'
        || subtitleUrl.hostname.endsWith('.hdslb.com');
      if (subtitleUrl.protocol !== 'https:' || !allowedHost) throw new Error('字幕地址不受信任，已停止读取');
      const subtitleResponse = await fetch(subtitleUrl, {
        credentials: 'omit',
        headers: { Accept: 'application/json' },
      });
      if (!subtitleResponse.ok) throw new Error(`字幕文件返回 HTTP ${subtitleResponse.status}`);
      const subtitleJson = await subtitleResponse.json();
      subtitleBody = Array.isArray(subtitleJson) ? subtitleJson : subtitleJson.body;
      if (!Array.isArray(subtitleBody)) throw new Error('字幕文件格式无法识别');
    }
  } catch (error) {
    subtitleError = error.message || '字幕读取失败';
  }
  return {
    meta,
    currentPage: current.page,
    subtitleTrack: subtitleTrack ? { lan: subtitleTrack.lan || '', lan_doc: subtitleTrack.lan_doc || '' } : null,
    subtitleBody,
    subtitleError,
  };
}

function safeFilenamePart(value) {
  return String(value || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/g, '') || '未命名分P';
}

function downloadSrt() {
  if (!state.collection || !state.srtText) return;
  const { meta, currentPage } = state.collection;
  const current = meta.pages.find((page) => Number(page.page) === Number(currentPage));
  const filename = `${meta.bvid}-P${currentPage}-${safeFilenamePart(current?.part)}.srt`;
  const blob = new Blob([state.srtText], { type: 'text/plain;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  setResult(`已生成 ${filename}，可离线拖入工作台。`, 'success');
}

function selectedImportPages() {
  const scope = document.querySelector('input[name="importScope"]:checked')?.value || 'current';
  return scope === 'all' ? state.collection.meta.pages.map((page) => page.page) : [Number(state.collection.currentPage)];
}

async function importCourse() {
  if (!state.collection || state.busy) return;
  let hubUrl;
  try {
    hubUrl = validateHubUrl(elements.hubUrl.value);
  } catch (error) {
    setResult(error.message, 'error');
    elements.hubUrl.focus();
    return;
  }
  setBusy(true);
  try {
    const originPattern = `${new URL(hubUrl).origin}/*`;
    const payload = buildExtensionCoursePayload({
      meta: state.collection.meta,
      currentPage: state.collection.currentPage,
      subtitleTrack: state.collection.subtitleTrack,
      srtText: state.srtText,
    });
    payload.selectedPages = selectedImportPages();
    const hasPermission = await chrome.permissions.contains({ origins: [originPattern] });
    if (!hasPermission) {
      setResult(`需要授权访问工作台域名 ${new URL(hubUrl).origin}，仅用于打开页面并发送课程载荷。`);
      await chrome.storage.local.set({
        eshPendingPermissionImport: { payload, hubUrl, originPattern, createdAt: Date.now() },
      });
      const granted = await chrome.permissions.request({ origins: [originPattern] });
      if (!granted) {
        await chrome.storage.local.remove('eshPendingPermissionImport');
        setResult('未获得工作台域名访问权限。请使用“下载当前分 P 字幕 (.srt)”兜底，再离线拖入工作台。', 'error');
        return;
      }
    }
    setResult('正在暂存白名单载荷并打开工作台…');
    const response = await chrome.runtime.sendMessage({
      type: 'ESH_EXTENSION_IMPORT_COURSE',
      hubUrl,
      payload,
      permissionImport: !hasPermission,
    });
    if (response?.continuedInBackground) {
      setResult('已获得工作台域名权限，正在后台自动导入…');
      return;
    }
    if (!response?.ok) throw new Error(response?.error || '工作台没有确认接收。');
    await chrome.storage.local.remove('eshLastImportResult');
    setResult(`工作台已确认接收 ${response.bvid || payload.bvid}，临时载荷已清理。`, 'success');
  } catch (error) {
    setResult(`${error.message || '发送失败'} 已读取字幕仍可下载后离线拖入工作台。`, 'error');
  } finally {
    setBusy(false);
  }
}

async function saveHubUrl() {
  try {
    state.hubUrl = validateHubUrl(elements.hubUrl.value);
    state.hubValid = true;
    elements.hubUrl.removeAttribute('aria-invalid');
    elements.hubUrlHint.textContent = '地址仅保存在本机 chrome.storage.local。';
    elements.hubUrlHint.className = 'field-hint';
    await chrome.storage.local.set({ eshHubUrl: state.hubUrl });
  } catch (error) {
    state.hubValid = false;
    elements.hubUrl.setAttribute('aria-invalid', 'true');
    elements.hubUrlHint.textContent = error.message;
    elements.hubUrlHint.className = 'field-hint error';
  }
  setBusy(state.busy);
}

async function initialize() {
  elements.importButton.addEventListener('click', importCourse);
  elements.downloadButton.addEventListener('click', downloadSrt);
  let saveTimer;
  elements.hubUrl.addEventListener('input', () => {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveHubUrl, 350);
  });
  elements.hubUrl.addEventListener('change', saveHubUrl);
  try {
    const stored = await chrome.storage.local.get(['eshHubUrl', 'eshLastImportResult']);
    if (typeof stored.eshHubUrl === 'string') elements.hubUrl.value = stored.eshHubUrl;
    await saveHubUrl();
    if (stored.eshLastImportResult?.message) {
      setResult(stored.eshLastImportResult.message, stored.eshLastImportResult.ok ? 'success' : 'error');
    }
  } catch {
    setResult('本机存储不可用，工作台地址无法保存。', 'error');
  }
  await collectCurrentPage();
}

initialize();
