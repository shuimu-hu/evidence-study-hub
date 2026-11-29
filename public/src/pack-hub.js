// pack-hub.js — 资源包与知识库中心（Pack & Knowledge Hub）
// 壳与内容包分离：海量题库 / 知识库默认在线按需 0 本地占用；可选一键离线进 IndexedDB；
// 个人私有知识库批量导入切片；自有服务器源（packs-manifest.json）接入。
import { byId, el } from './dom.js';
import * as packDb from './pack-db.js';
import { fetchJsonSmart, searchKbs } from './kb-query.js';
import { askTutor, ensureQuizMounted, getQuizApi, ensureVocabMounted, getVocabApi } from './views/modules.js';
import { OFFICIAL_BANKS, readHiddenBanks, writeHiddenBanks } from '../modules/quiz/quiz-store.js';
import { getLastSaveError } from '../modules/tutor/tutor-store.js';
import { renderImportCenter } from './import-center.js';
import { buildCourseBundle, buildCourseSections, buildLocalCourseNote, parseTranscript } from './course-ingest.js';

const CET4_INDEX_URL = '/modules/quiz/assets/cet4-archive/index.json';
const cet4SetUrl = id => '/modules/quiz/assets/cet4-archive/' + encodeURIComponent(id) + '.json';
const VOCAB_BOOKS = [
  { id: 'cet4', name: 'CET-4 核心词书', count: 4544, sizeBytes: 1096407 },
  { id: 'cet6', name: 'CET-6 核心词书', count: 3991, sizeBytes: 852383 },
  { id: 'kaoyan', name: '考研英语词书', count: 5047, sizeBytes: 1481706 },
];
const vocabUrl = id => '/modules/vocab/assets/' + id + '.json';
const VOCAB_EXTRA_PACKS = [
  { id: 'cet4-essays', name: '四级真题作文库（76 篇）', count: 76, sizeBytes: 115264, desc: '76 篇历届四级真题作文 + 高分范文' },
  { id: 'deep-corpus', name: '精听与长难句语料包', count: 14, sizeBytes: 10126, desc: '8 句长难句精读 + 6 篇精听短文' },
];
const officialMeta = b => ({
  id: 'quiz-' + b.id, kind: 'quiz', sourceUrl: '/modules/quiz/assets/' + b.file,
  name: b.name, desc: b.desc, count: b.count, sizeBytes: b.sizeBytes,
  cachedAt: null, offline: false, itemKeys: [], layout: b.layout,
});

const fmtBytes = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : (n || 0) + ' B';
const hostOf = url => { try { return new URL(url).hostname; } catch { return ''; } };
const FORBIDDEN_IMPORT_FIELDS = new Set(['cookie', 'cookies', 'token', 'authorization', 'headers']);
const BVID_RE = /^BV[0-9A-Za-z]{10}$/;
const STORAGE_QUOTA_ERROR = '浏览器本地存储空间不足，请清理旧课程或减少批量字幕集数后重试';

function isQuotaExceededError(error) {
  return error?.name === 'QuotaExceededError'
    || error?.code === 22
    || error?.code === 1014
    || /quota|storage.*full/i.test(String(error?.message || ''));
}

function importRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的课程数据格式');
  return value;
}

function importString(value, limit, fallback = '') {
  if (value === undefined) return fallback;
  if (typeof value !== 'string') throw new Error('无效的课程数据格式');
  return value.slice(0, limit);
}

function importText(value, maxBytes) {
  if (value === undefined) return '';
  if (typeof value !== 'string') throw new Error('无效的课程数据格式');
  const encoded = new TextEncoder().encode(value);
  if (encoded.length <= maxBytes) return value;
  const truncated = encoded.slice(0, maxBytes);
  for (let end = truncated.length; end > 0; end -= 1) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(truncated.subarray(0, end));
    } catch {}
  }
  return '';
}

function importInteger(value, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error('无效的课程数据格式');
  return value;
}

export function sanitizeExtensionCourseImport(data) {
  const source = importRecord(data);
  if (typeof source.bvid !== 'string' || !BVID_RE.test(source.bvid)) throw new Error('无效的课程数据格式');
  const bvid = source.bvid;
  if (source.pages !== undefined && (!Array.isArray(source.pages) || source.pages.length > 200)) throw new Error('无效的课程数据格式');
  const pages = (source.pages || []).map(raw => {
    const page = importRecord(raw);
    return {
      page: importInteger(page.page, 1),
      cid: importInteger(page.cid),
      part: importString(page.part, 160),
      duration: importInteger(page.duration),
    };
  });
  if (source.selectedPages !== undefined && !Array.isArray(source.selectedPages)) throw new Error('无效的课程数据格式');
  const selectedPages = [...new Set((source.selectedPages || []).map(value => importInteger(value, 1)))];
  let materialEntries = [];
  if (source.materials !== undefined) {
    if (Array.isArray(source.materials)) materialEntries = source.materials.map(item => [undefined, item]);
    else {
      const materials = importRecord(source.materials);
      materialEntries = Object.entries(materials).filter(([key]) => !FORBIDDEN_IMPORT_FIELDS.has(key.toLowerCase()));
    }
  }
  const materials = {};
  for (const [key, raw] of materialEntries) {
    const material = importRecord(raw);
    const page = importInteger(material.page === undefined ? Number(key) : material.page, 1);
    const ext = material.ext;
    if (!['srt', 'vtt', 'txt'].includes(ext)) throw new Error('无效的课程数据格式');
    const text = importText(material.text, 120 * 1024);
    const sections = parseTranscript(text, ext);
    materials[page] = {
      page,
      name: importString(material.name, 120),
      ext,
      text,
      sections,
      timed: sections.some(section => section.hasTime !== false),
    };
  }
  const fallbackPage = pages[0]?.page || Number(Object.keys(materials)[0]) || 1;
  return {
    bvid,
    title: importString(source.title, 240, `B 站网课 ${bvid}`),
    owner: importString(source.owner, 120),
    desc: importString(source.desc, 400),
    duration: source.duration === undefined ? 0 : importInteger(source.duration),
    url: `https://www.bilibili.com/video/${bvid}`,
    pages,
    selectedPages: selectedPages.length ? selectedPages : pages.length ? pages.map(page => page.page) : [fallbackPage],
    materials,
    sessionId: importString(source.sessionId, 120),
  };
}

export function mergeExtensionCourseImport(existing, payload) {
  const previousMaterials = existing?.materials;
  const materials = {
    ...(Array.isArray(previousMaterials) ? Object.fromEntries(previousMaterials.map(material => [material.page, material])) : previousMaterials),
    ...payload.materials,
  };
  const mergedPages = new Map((existing?.pages || []).map(page => [page.page, page]));
  for (const page of payload.pages) mergedPages.set(page.page, page);
  const incomingPages = new Set(payload.selectedPages);
  const protectedPages = new Set([
    ...Object.keys(materials).map(Number),
    ...incomingPages,
    ...(existing?.chapters || [])
      .filter(chapter => chapter.sourceKind !== 'outline' || !chapter.keyPoints?.some(point => point.startsWith('研学指引：')))
      .map(chapter => chapter.page),
  ]);
  let pages = [...mergedPages.values()].sort((a, b) => a.page - b.page);
  const trimTail = candidates => {
    while (pages.length > 200 && candidates.length) {
      const candidate = candidates.pop();
      pages = pages.filter(page => page.page !== candidate);
    }
  };
  trimTail(pages.filter(page => !protectedPages.has(page.page)).map(page => page.page));
  trimTail(pages.filter(page => !incomingPages.has(page.page) && !payload.materials[page.page]).map(page => page.page));
  trimTail(pages.map(page => page.page));
  const keptPages = new Set(pages.map(page => page.page));
  const selectedPages = [...new Set([...(existing?.pages || payload.pages).map(page => page.page), ...payload.selectedPages])].filter(page => keptPages.has(page));
  return {
    pages,
    selectedPages,
    materials: Object.fromEntries(Object.entries(materials).filter(([page]) => keptPages.has(Number(page)))),
  };
}

function num(text) { return el('span', text, 'ph-num'); }
function badge(text, tone) { return el('span', text, 'ph-badge ph-' + (tone || 'muted')); }
function btn(label, cls, onclick, title) {
  const b = el('button', label, 'm-btn ph-btn' + (cls ? ' ' + cls : ''));
  b.type = 'button';
  if (title) b.title = title;
  b.addEventListener('click', onclick);
  return b;
}
function progress(done, total) {
  const wrap = el('div', undefined, 'ph-prog');
  wrap.setAttribute('role', 'progressbar');
  wrap.setAttribute('aria-valuemin', '0');
  wrap.setAttribute('aria-valuemax', String(total));
  wrap.setAttribute('aria-valuenow', String(done));
  const fill = el('div', undefined, 'ph-prog-fill');
  fill.style.width = (total ? Math.round(done / total * 100) : 0) + '%';
  wrap.append(fill);
  return wrap;
}

export function initPackHub(hub) {
  const overlay = byId('packHubOverlay');
  const panels = { quiz: byId('phPanelQuiz'), import: byId('phPanelImport'), kb: byId('phPanelKb'), mine: byId('phPanelMine') };
  const tabBtns = { quiz: byId('phTabQuiz'), import: byId('phTabImport'), kb: byId('phTabKb'), mine: byId('phTabMine') };

  const S = {
    tab: 'quiz',
    importType: 'mistakes',
    importName: '',
    importLevel: '雅思',
    importText: '',
    importExt: '',
    importNote: '',
    importBusy: false,
    courseTitle: '',
    courseInput: '',
    courseMeta: null,
    courseSelectedPages: [],
    courseMaterials: {},
    courseTargetPage: null,
    courseSessionId: null,
    courseDirty: false,
    courseCourseId: '',
    courseStatus: '',
    courseBusy: false,
    courseText: '',
    courseExt: '',
    courseNote: '',
    archive: null,
    archiveErr: '',
    packs: [],
    kbs: [],
    stats: null,
    note: '',
    kbNote: '',
    mineNote: '',
    connecting: false,
    importing: false,
    kbTest: new Map(),
  };
  const downloads = new Map();
  let archivePromise = null;

  const extensionImportAck = payload => window.postMessage({ type: 'ESH_EXTENSION_COURSE_IMPORT_ACK', ...payload }, window.location.origin);
  window.addEventListener('message', event => {
    if (event.source !== window || event.data?.type !== 'ESH_EXTENSION_COURSE_IMPORT') return;
    void (async () => {
      const raw = event.data?.payload && typeof event.data.payload === 'object' ? event.data.payload : event.data;
      let payload;
      try {
        payload = sanitizeExtensionCourseImport(raw);
      } catch {
        extensionImportAck({ ok: false, bvid: String(raw?.bvid || ''), error: '无效的课程数据格式' });
        return;
      }
      try {
        const saved = JSON.parse(localStorage.getItem('tutor-module-state') || '{}');
        const existing = payload.sessionId
          ? saved.sessions?.find(session => session.id === payload.sessionId && session.courseNote?.bvid === payload.bvid)
          : saved.sessions?.find(session => session.courseNote?.bvid === payload.bvid);
        const merged = mergeExtensionCourseImport(existing?.courseNote, payload);
        const { pages, selectedPages, materials } = merged;
        const mergedPayload = { ...payload, pages, selectedPages, materials };
        const sections = buildCourseSections({ meta: mergedPayload, selectedPages, sections: [], materials });
        const sourceMode = sections.length && sections.every(section => section.sourceKind === 'outline') ? 'outline' : 'transcript';
        const title = payload.title || `B 站网课 ${payload.bvid}`;
        const courseNote = buildLocalCourseNote({
          meta: mergedPayload,
          selectedPages,
          title,
          owner: payload.owner,
          sections: [],
          materials,
          previousNote: existing?.courseNote,
          sessionId: existing?.id,
          style: existing?.courseNote?.style || 'exam',
          sourceMode,
        });
        const bundle = buildCourseBundle({ meta: mergedPayload, selectedPages, title, sections: [], materials });
        if (existing) {
          courseNote.qa = existing.courseNote?.qa || [];
          const { updateSession } = await import('../modules/tutor/tutor-store.js');
          updateSession(existing.id, { courseNote, material: bundle.material, title });
        }
        await askTutor({
          sourceModule: 'Chrome 伴侣扩展',
          title,
          topic: title,
          courseNote,
          sessionId: existing?.id,
          material: bundle.material,
          goals: ['梳理本节知识脉络', '厘清关键概念与易错点', '完成 3 道验收题自测'],
          openMindmap: false,
        });
        const saveError = getLastSaveError();
        if (saveError) {
          extensionImportAck({
            ok: false,
            bvid: payload.bvid,
            error: isQuotaExceededError(saveError) ? STORAGE_QUOTA_ERROR : `课程写入本地存储失败：${saveError.message || '未知错误'}`,
          });
          return;
        }
        extensionImportAck({ ok: true, bvid: payload.bvid });
      } catch {
        extensionImportAck({ ok: false, bvid: payload.bvid, error: '无效的课程数据格式' });
      }
    })();
  });

  const packById = id => S.packs.find(p => p.id === id) || null;

  async function refreshData() {
    [S.packs, S.kbs, S.stats] = await Promise.all([packDb.listCachedPacks(), packDb.listKbs(), packDb.getStorageStats()]);
  }

  function ensureArchive() {
    if (!archivePromise) {
      archivePromise = fetchJsonSmart(CET4_INDEX_URL, { timeout: 8000 })
        .then(({ json }) => { S.archive = Array.isArray(json) ? json.filter(e => e && e.id && e.year) : []; S.archiveErr = ''; })
        .catch(err => { S.archiveErr = '真题目录加载失败：' + err.message; });
    }
    return archivePromise;
  }

  function renderActive() {
    for (const [key, panel] of Object.entries(panels)) panel.hidden = key !== S.tab;
    for (const [key, b] of Object.entries(tabBtns)) b.setAttribute('aria-pressed', String(key === S.tab));
    if (S.tab === 'quiz') renderQuizPanel();
    else if (S.tab === 'import') renderImportCenter(panels.import, hub, S);
    else if (S.tab === 'kb') renderKbPanel();
    else renderMinePanel();
  }

  /* ---------------- 下载引擎（并发 ≤ 3 · 可取消 · 失败回滚） ---------------- */

  async function runDownload(jobId, metas, items) {
    if (downloads.has(jobId)) return;
    await packDb.requestPersistentStorage();
    const controller = new AbortController();
    const st = { controller, done: 0, total: items.length, failed: 0, per: new Map() };
    for (const m of metas) st.per.set(m.id, { done: 0, total: 0, bytes: 0 });
    for (const it of items) st.per.get(it.packId).total++;
    downloads.set(jobId, st);
    renderActive();
    const queue = items.slice();
    const worker = async () => {
      while (queue.length && !controller.signal.aborted) {
        const it = queue.shift();
        const per = st.per.get(it.packId);
        try {
          const { json, bytes } = await fetchJsonSmart(it.url, { signal: controller.signal });
          if (controller.signal.aborted) return;
          await packDb.putBlob({ key: it.key, packId: it.packId, data: json, sizeBytes: bytes });
          per.bytes += bytes;
        } catch {
          if (controller.signal.aborted) return;
          st.failed++;
        }
        per.done++;
        st.done++;
        renderActive();
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, items.length) }, () => worker()));
    downloads.delete(jobId);
    if (controller.signal.aborted || st.failed) {
      for (const m of metas) {
        await packDb.deletePackBlobs(m.id);
        if (m.remote) await packDb.savePackMeta({ ...m, offline: false, cachedAt: null });
      }
      S.note = controller.signal.aborted ? '已取消下载，未完成的缓存已回滚。' : `下载失败（${st.failed} 项），缓存已回滚，可重试。`;
    } else {
      for (const m of metas) {
        const per = st.per.get(m.id);
        await packDb.savePackMeta({ ...m, offline: true, cachedAt: Date.now(), sizeBytes: per.bytes, itemKeys: items.filter(i => i.packId === m.id).map(i => i.key) });
      }
      S.note = `✓ 已离线 ${metas.length} 个包（${fmtBytes([...st.per.values()].reduce((s, p) => s + p.bytes, 0))}），断网可用。`;
    }
    await refreshData();
    renderActive();
  }

  function cancelDownload(jobId) {
    downloads.get(jobId)?.controller.abort();
  }

  async function releasePack(meta) {
    await packDb.deletePackBlobs(meta.id);
    if (meta.remote) await packDb.savePackMeta({ ...meta, offline: false, cachedAt: null, sizeBytes: meta.remoteSize || 0 });
    S.note = `已释放「${meta.name}」离线空间，恢复在线按需模式。`;
    await refreshData();
    renderActive();
  }

  /** 书架可见性：仅写几十字节偏好；刷题模块已挂载时即时同步，未挂载时下次进入自动读取 */
  function toggleBankVisible(bankId, visible) {
    const hidden = new Set(readHiddenBanks(localStorage));
    if (visible) hidden.delete(bankId); else hidden.add(bankId);
    writeHiddenBanks([...hidden], localStorage);
    getQuizApi()?.store?.syncHiddenBanks?.();
    const name = OFFICIAL_BANKS.find(b => b.id === bankId)?.name || bankId;
    S.note = visible ? `已在书架显示「${name}」。` : `已隐藏「${name}」，随时可勾选恢复。`;
    renderActive();
  }

  /* ---------------- Tab 1 · 题库与词库包 ---------------- */

  function archiveYears() {
    const map = new Map();
    for (const e of S.archive || []) {
      if (!map.has(e.year)) map.set(e.year, []);
      map.get(e.year).push(e);
    }
    return [...map.entries()].sort((a, b) => b[0] - a[0]);
  }

  const yearPackId = year => 'cet4-archive-' + year;
  const yearMeta = (year, entries) => ({
    id: yearPackId(year), kind: 'quiz', sourceUrl: CET4_INDEX_URL,
    name: `四级历年真题 ${year} 年`, desc: `${entries.length} 套全卷`,
    count: entries.length, sizeBytes: 0, cachedAt: null, offline: false, itemKeys: [],
  });

  function downloadYear(year, entries) {
    const meta = yearMeta(year, entries);
    void runDownload(meta.id, [meta], entries.map(e => ({ key: 'quiz:' + e.id, url: cet4SetUrl(e.id), packId: meta.id })));
  }

  function downloadAllArchive() {
    const years = archiveYears().filter(([y]) => !packById(yearPackId(y))?.offline);
    const metas = years.map(([y, es]) => yearMeta(y, es));
    const items = years.flatMap(([y, es]) => es.map(e => ({ key: 'quiz:' + e.id, url: cet4SetUrl(e.id), packId: yearPackId(y) })));
    if (!items.length) { S.note = '全部年份均已离线。'; renderActive(); return; }
    void runDownload('cet4-archive-full', metas, items);
  }

  function jobProgressFor(packId) {
    const direct = downloads.get(packId);
    if (direct) return direct;
    const full = downloads.get('cet4-archive-full');
    if (full && full.per.has(packId)) {
      const per = full.per.get(packId);
      return { ...per, controller: full.controller, jobId: 'cet4-archive-full' };
    }
    return null;
  }

  function packActionButtons(meta, { onDownload, onRelease, extra }) {
    const row = el('div', undefined, 'ph-actions');
    const job = downloads.get(meta.id) || jobProgressFor(meta.id);
    if (job) {
      row.append(progress(job.done, job.total), num(`${job.done}/${job.total}`));
      row.append(btn('取消', 'ph-ghost', () => cancelDownload(job.jobId || meta.id)));
    } else if (meta.offline) {
      row.append(badge('已离线', 'ok'));
      row.append(btn('释放空间', 'ph-ghost', () => void onRelease(), '删除本机离线副本，恢复在线按需'));
    } else {
      row.append(badge('在线按需', 'muted'));
      row.append(btn('下载离线', '', () => void onDownload(), '存入浏览器 IndexedDB，断网可用'));
    }
    if (extra) row.append(...extra);
    return row;
  }

  function renderQuizPanel() {
    const panel = panels.quiz;
    panel.replaceChildren();
    const stats = S.stats;

    const statsRow = el('div', undefined, 'ph-statsrow');
    const sum = el('div', undefined, 'ph-statsum');
    sum.append(el('span', '已离线 '), num(fmtBytes(stats?.totalBytes || 0)), el('span', ' · 在线按需不占空间'));
    if (stats?.estimate?.quota) sum.append(el('span', ` · 浏览器配额 ${fmtBytes(stats.estimate.quota)}`, 'ph-faint'));
    if (stats && !stats.available) sum.append(el('span', ' · 当前浏览器不支持 IndexedDB，仅在线模式', 'ph-faint'));
    statsRow.append(sum);
    statsRow.append(btn('清理全部离线缓存', 'ph-danger', () => void clearAllOffline(), '清除题库 / 词库离线包与远端知识库离线副本，不影响私有导入'));
    panel.append(statsRow);
    if (S.note) panel.append(el('p', S.note, 'ph-note'));

    // ---- 官方核心学科题库（7 套 · 按需懒加载 + 书架可见性） ----
    const hidden = new Set(readHiddenBanks(localStorage));
    const officialCard = el('section', undefined, 'ph-card');
    const officialHead = el('div', undefined, 'ph-card-head');
    officialHead.append(el('strong', '官方核心学科题库'), badge(`${OFFICIAL_BANKS.length} 套 · 按需懒加载`, 'muted'));
    officialCard.append(officialHead);
    officialCard.append(el('p', '刷题页默认只在线加载当前刷的那一套，其余切换时才按需拉取；勾选「显示在书架」只看自己要学的科目，下载离线后断网秒开。', 'ph-desc'));
    const officialRows = el('div', undefined, 'ph-rows');
    for (const b of OFFICIAL_BANKS) {
      const meta = packById('quiz-' + b.id) || officialMeta(b);
      const row = el('div', undefined, 'ph-year ph-bank-row');
      const info = el('div', undefined, 'ph-year-info');
      info.append(el('strong', b.name), num(`${b.count} 题 · ${fmtBytes(b.sizeBytes)}`));
      row.append(info);
      const showWrap = el('label', '显示在书架', 'ph-show');
      const show = el('input');
      show.type = 'checkbox';
      show.checked = !hidden.has(b.id);
      show.setAttribute('aria-label', '显示在书架：' + b.name);
      show.addEventListener('change', () => toggleBankVisible(b.id, show.checked));
      showWrap.prepend(show);
      row.append(showWrap);
      row.append(packActionButtons(meta, {
        onDownload: () => void runDownload(meta.id, [meta], [{ key: 'quiz:' + b.id, url: meta.sourceUrl, packId: meta.id }]),
        onRelease: () => releasePack(meta),
      }));
      officialRows.append(row);
    }
    officialCard.append(officialRows);
    panel.append(officialCard);

    // ---- 内置 · 四级历年真题库 ----
    const archCard = el('section', undefined, 'ph-card');
    const archHead = el('div', undefined, 'ph-card-head');
    const archTitle = el('div', undefined, 'ph-card-title');
    archTitle.append(el('strong', '四级历年真题库'), num(`${(S.archive || []).length || 76} 套 · 约 15.4 MB`));
    archHead.append(archTitle);
    const cachedSets = archiveYears().reduce((n, [y, es]) => n + (packById(yearPackId(y))?.offline ? es.length : 0), 0);
    const fullJob = downloads.get('cet4-archive-full');
    if (fullJob) {
      archHead.append(progress(fullJob.done, fullJob.total), num(`${fullJob.done}/${fullJob.total}`), btn('取消全部', 'ph-ghost', () => cancelDownload('cet4-archive-full')));
    } else {
      archHead.append(badge(`已离线 ${cachedSets}/${(S.archive || []).length || 76} 套`, cachedSets ? 'ok' : 'muted'));
      archHead.append(btn('全部下载离线', '', downloadAllArchive, '并发 ≤ 3 逐套写入 IndexedDB，可随时取消'));
    }
    archCard.append(archHead);
    archCard.append(el('p', '不下载时点哪套才实时加载哪套（约 40–130 KB/套），不写入任何本地存储；下载后断网秒开。', 'ph-desc'));
    if (S.archiveErr) archCard.append(el('p', S.archiveErr, 'ph-note ph-err'));
    const yearGrid = el('div', undefined, 'ph-years');
    for (const [year, entries] of archiveYears()) {
      const meta = packById(yearPackId(year)) || yearMeta(year, entries);
      const row = el('div', undefined, 'ph-year');
      const info = el('div', undefined, 'ph-year-info');
      info.append(el('strong', year + ' 年'), num(`${entries.length} 套${meta.offline && meta.sizeBytes ? ' · ' + fmtBytes(meta.sizeBytes) : ''}`));
      row.append(info);
      row.append(packActionButtons(meta, {
        onDownload: () => downloadYear(year, entries),
        onRelease: () => releasePack(meta),
      }));
      yearGrid.append(row);
    }
    archCard.append(yearGrid);
    panel.append(archCard);

    // ---- 内置 · 词书包 ----
    const vocabCard = el('section', undefined, 'ph-card');
    vocabCard.append(el('div', undefined, 'ph-card-head'), el('p', '词卡模块默认在线按需加载整本词书；下载离线后断网可背词、划词查词。', 'ph-desc'));
    vocabCard.firstChild.append(el('strong', '英语词书与作文/语料包'));
    const vocabRows = el('div', undefined, 'ph-rows');
    for (const book of VOCAB_BOOKS) {
      const id = 'vocab-' + book.id;
      const meta = packById(id) || {
        id, kind: 'vocab', sourceUrl: vocabUrl(book.id), name: book.name,
        desc: `${book.count} 词`, count: book.count, sizeBytes: book.sizeBytes, cachedAt: null, offline: false, itemKeys: [],
      };
      const row = el('div', undefined, 'ph-year');
      const info = el('div', undefined, 'ph-year-info');
      info.append(el('strong', book.name), num(`${book.count} 词 · ${fmtBytes(book.sizeBytes)}`));
      row.append(info);
      row.append(packActionButtons(meta, {
        onDownload: () => void runDownload(id, [meta], [{ key: 'vocab:' + book.id, url: vocabUrl(book.id), packId: id }]),
        onRelease: () => releasePack(meta),
      }));
      vocabRows.append(row);
    }
    for (const p of VOCAB_EXTRA_PACKS) {
      const id = 'vocab-' + p.id;
      const meta = packById(id) || {
        id, kind: 'vocab', sourceUrl: vocabUrl(p.id), name: p.name,
        desc: p.desc, count: p.count, sizeBytes: p.sizeBytes, cachedAt: null, offline: false, itemKeys: [],
      };
      const row = el('div', undefined, 'ph-year');
      const info = el('div', undefined, 'ph-year-info');
      info.append(el('strong', p.name), num(`${p.count} 篇/句 · ${fmtBytes(p.sizeBytes)}`));
      row.append(info);
      row.append(packActionButtons(meta, {
        onDownload: () => void runDownload(id, [meta], [{ key: 'vocab:' + p.id, url: vocabUrl(p.id), packId: id }]),
        onRelease: () => releasePack(meta),
      }));
      vocabRows.append(row);
    }
    const remoteVocab = S.packs.filter(p => p.remote && p.kind === 'vocab');
    for (const meta of remoteVocab) {
      const row = el('div', undefined, 'ph-year');
      const info = el('div', undefined, 'ph-year-info');
      info.append(el('strong', meta.name), num(`${meta.count || '?'} 词${meta.sizeBytes ? ' · ' + fmtBytes(meta.sizeBytes) : ''} · ${hostOf(meta.sourceUrl)}`));
      row.append(info);
      row.append(packActionButtons(meta, {
        onDownload: () => void runDownload(meta.id, [meta], [{ key: 'vocab:' + meta.id, url: meta.sourceUrl, packId: meta.id }]),
        onRelease: () => releasePack(meta),
        extra: [
          btn('在线背词', 'primary', () => void openRemoteVocab(meta), '按需加载进词书下拉，不写 localStorage'),
          btn('✕', 'ph-ghost', () => void removeRemotePack(meta), '移除该远端词书包（含离线副本）'),
        ],
      }));
      vocabRows.append(row);
    }
    vocabCard.append(vocabRows);
    panel.append(vocabCard);

    // ---- 自有服务器 · 远端题库包 ----
    const remotePacks = S.packs.filter(p => p.remote && p.kind === 'quiz');
    const remoteCard = el('section', undefined, 'ph-card');
    const remoteHead = el('div', undefined, 'ph-card-head');
    remoteHead.append(el('strong', '自有服务器题库包'), badge(remotePacks.length ? `${remotePacks.length} 个` : '未接入', remotePacks.length ? 'ok' : 'muted'));
    remoteCard.append(remoteHead);
    remoteCard.append(el('p', '接入你自有服务器的 packs-manifest.json（可用 scripts/build-packs.mjs 生成、scripts/pack-server.mjs 部署），自动识别 quiz / vocab / kb 三类资源包。在线开刷 0 下载；也可整包离线。', 'ph-desc'));
    for (const meta of remotePacks) {
      const row = el('div', undefined, 'ph-year');
      const info = el('div', undefined, 'ph-year-info');
      info.append(el('strong', meta.name), num(`${meta.count || '?'} 题${meta.sizeBytes ? ' · ' + fmtBytes(meta.sizeBytes) : ''} · ${hostOf(meta.sourceUrl)}`));
      row.append(info);
      row.append(packActionButtons(meta, {
        onDownload: () => void runDownload(meta.id, [meta], [{ key: 'quiz:' + meta.id, url: meta.sourceUrl, packId: meta.id }]),
        onRelease: () => releasePack(meta),
        extra: [
          btn('在线开刷', 'primary', () => void openRemoteQuiz(meta), '仅拉取这一套 JSON，不写 localStorage'),
          btn('✕', 'ph-ghost', () => void removeRemotePack(meta), '移除该远端包（含离线副本）'),
        ],
      }));
      remoteCard.append(row);
    }
    const connectRow = el('div', undefined, 'ph-connect');
    const urlInput = el('input', undefined, 'ph-input');
    urlInput.type = 'url';
    urlInput.placeholder = 'https://你的服务器/packs-manifest.json';
    urlInput.maxLength = 300;
    urlInput.setAttribute('aria-label', '自有服务器资源包目录地址');
    const connectBtn = btn(S.connecting ? '接入中…' : '接入服务器源', 'primary', () => void connectSource(urlInput.value.trim()));
    connectBtn.disabled = S.connecting;
    connectRow.append(urlInput, connectBtn);
    remoteCard.append(connectRow);
    panel.append(remoteCard);
  }

  async function clearAllOffline() {
    if (!confirm('清理全部离线缓存？将删除已离线的题库 / 词书包与远端知识库离线副本（个人私有知识库保留），全部恢复在线按需模式。')) return;
    await packDb.clearAllPackBlobs();
    for (const kb of S.kbs) {
      if (kb.mode === 'remote' && kb.offline) {
        await packDb.clearKbOfflineChunks(kb.id);
        await packDb.saveKbMeta({ ...kb, offline: false, updatedAt: Date.now() });
      }
    }
    S.note = '已清理全部离线缓存，恢复在线按需模式。';
    await refreshData();
    renderActive();
  }

  async function openRemoteQuiz(meta) {
    S.note = `正在加载「${meta.name}」…`;
    renderActive();
    try {
      let raw = (await packDb.getBlob('quiz:' + meta.id))?.data;
      if (!raw) raw = (await fetchJsonSmart(meta.sourceUrl)).json;
      await ensureQuizMounted();
      const api = getQuizApi();
      if (!api?.openExternalPack) throw new Error('刷题模块尚未就绪');
      api.openExternalPack(meta, raw);
      hub.showView('practice');
      hub.closeModals();
    } catch (err) {
      S.note = `「${meta.name}」加载失败：${err.message}`;
      renderActive();
    }
  }

  async function removeRemotePack(meta) {
    if (!confirm(`移除远端资源包「${meta.name}」？其离线副本将一并删除（做题 / 背词记录不受影响）。`)) return;
    await packDb.deletePackBlobs(meta.id);
    await refreshData();
    renderActive();
  }

  async function openRemoteVocab(meta) {
    S.note = `正在加载词书「${meta.name}」…`;
    renderActive();
    try {
      ensureVocabMounted();
      const api = getVocabApi();
      if (!api?.setBook) throw new Error('词卡模块尚未就绪');
      await api.setBook(meta.id);
      hub.showView('vocab');
      hub.closeModals();
    } catch (err) {
      S.note = `「${meta.name}」加载失败：${err.message}`;
      renderActive();
    }
  }

  async function connectSource(url) {
    if (S.connecting) return;
    if (!/^https?:\/\//i.test(url)) { S.note = '请填写 http(s):// 开头的 packs-manifest.json 完整地址。'; renderActive(); return; }
    S.connecting = true;
    S.note = '正在读取服务器资源目录…';
    renderActive();
    try {
      const { json } = await fetchJsonSmart(url);
      const list = Array.isArray(json?.packs) ? json.packs : [];
      if (json?.app !== 'esh-packs' || !list.length) throw new Error('不是有效的 packs-manifest.json（缺少 app / packs 字段）');
      const base = new URL(url, location.href);
      let quizN = 0, kbN = 0, vocabN = 0;
      for (const p of list) {
        if (!p || !p.id || !p.file) continue;
        const fileUrl = new URL('packs/' + encodeURIComponent(String(p.file)), base).href;
        if (p.kind === 'quiz') {
          const id = `ext:${base.hostname}:${p.id}`;
          const prev = packById(id);
          await packDb.savePackMeta({
            id, kind: 'quiz', remote: true, sourceUrl: fileUrl,
            name: String(p.name || p.id), desc: String(p.desc || '远端题库包'),
            count: Number(p.count) || 0, sizeBytes: prev?.offline ? prev.sizeBytes : (Number(p.sizeBytes) || 0),
            remoteSize: Number(p.sizeBytes) || 0,
            cachedAt: prev?.offline ? prev.cachedAt : null, offline: !!prev?.offline,
            itemKeys: prev?.offline ? prev.itemKeys : ['quiz:' + id],
          });
          quizN++;
        } else if (p.kind === 'vocab') {
          const id = `ext:${base.hostname}:${p.id}`;
          const prev = packById(id);
          await packDb.savePackMeta({
            id, kind: 'vocab', remote: true, sourceUrl: fileUrl,
            name: String(p.name || p.id), desc: String(p.desc || '远端词书包'),
            count: Number(p.count) || 0, sizeBytes: prev?.offline ? prev.sizeBytes : (Number(p.sizeBytes) || 0),
            remoteSize: Number(p.sizeBytes) || 0,
            cachedAt: prev?.offline ? prev.cachedAt : null, offline: !!prev?.offline,
            itemKeys: prev?.offline ? prev.itemKeys : ['vocab:' + id],
          });
          vocabN++;
        } else if (p.kind === 'kb') {
          const id = `kb:${base.hostname}:${p.id}`;
          const prev = S.kbs.find(k => k.id === id);
          await packDb.saveKbMeta({
            id, name: String(p.name || p.id), mode: 'remote',
            enabled: prev ? prev.enabled : true, offline: !!prev?.offline,
            searchEndpoint: new URL('api/kb/search', base).href,
            downloadUrl: fileUrl,
            chunkCount: prev?.offline ? prev.chunkCount : (Number(p.chunkCount) || 0),
            sizeBytes: Number(p.sizeBytes) || 0, updatedAt: Date.now(),
            tags: [base.hostname], remoteId: String(p.id),
          });
          kbN++;
        }
      }
      S.note = `✓ 已接入 ${base.hostname}：题库包 ${quizN} 个、词书包 ${vocabN} 个、知识库 ${kbN} 个（知识库见「知识库」标签页）。`;
      if (vocabN) getVocabApi()?.refreshBooks?.();
    } catch (err) {
      S.note = '接入失败：' + err.message;
    } finally {
      S.connecting = false;
      await refreshData();
      renderActive();
    }
  }

  /* ---------------- Tab 2 · 知识库（在线按需 / 可选离线） ---------------- */

  function renderKbPanel() {
    const panel = panels.kb;
    panel.replaceChildren();
    panel.append(el('p', '查询 / 核查时只向远端检索接口请求 Top-K 相关段落（几 KB），无需下载整个知识库；需要断网使用时再整库离线。', 'ph-desc'));
    if (S.kbNote) panel.append(el('p', S.kbNote, 'ph-note'));
    const remoteKbs = S.kbs.filter(k => k.mode === 'remote');
    if (!remoteKbs.length) panel.append(el('p', '还没有远端知识库。接入自有服务器源（题库标签页底部），或在下方手动添加检索接口。', 'ph-note'));
    for (const kb of remoteKbs) {
      panel.append(kbRow(kb));
    }

    const addCard = el('section', undefined, 'ph-card');
    addCard.append(el('div', undefined, 'ph-card-head'));
    addCard.firstChild.append(el('strong', '手动添加远端知识库'));
    addCard.append(el('p', '检索接口约定：GET ?q=关键词&kb=库ID&topK=6 → {"chunks":[{title,text,source,loc}]}。scripts/pack-server.mjs 可零依赖搭建。', 'ph-desc'));
    const nameInput = el('input', undefined, 'ph-input');
    nameInput.placeholder = '知识库名称，如：课题组文献库';
    nameInput.maxLength = 60;
    nameInput.setAttribute('aria-label', '知识库名称');
    const epInput = el('input', undefined, 'ph-input');
    epInput.type = 'url';
    epInput.placeholder = '检索接口 https://你的服务器/api/kb/search';
    epInput.maxLength = 300;
    epInput.setAttribute('aria-label', '检索接口地址');
    const dlInput = el('input', undefined, 'ph-input');
    dlInput.type = 'url';
    dlInput.placeholder = '离线整包 JSON 地址（可选，用于下载离线）';
    dlInput.maxLength = 300;
    dlInput.setAttribute('aria-label', '离线包地址');
    const addBtn = btn('添加知识库', 'primary', () => void addRemoteKb(nameInput.value.trim(), epInput.value.trim(), dlInput.value.trim()));
    addCard.append(nameInput, epInput, dlInput, el('div', undefined, 'ph-actions'));
    addCard.lastChild.append(addBtn);
    panel.append(addCard);
  }

  function kbRow(kb) {
    const card = el('section', undefined, 'ph-card ph-kb');
    const head = el('div', undefined, 'ph-card-head');
    const enable = el('input');
    enable.type = 'checkbox';
    enable.checked = !!kb.enabled;
    enable.setAttribute('aria-label', '启用知识库：' + kb.name);
    enable.addEventListener('change', () => void toggleKb(kb, enable.checked));
    const title = el('div', undefined, 'ph-card-title');
    title.append(enable, el('strong', kb.name));
    head.append(title);
    head.append(badge(kb.offline ? '已离线' : '在线按需', kb.offline ? 'ok' : 'muted'));
    if (!kb.enabled) head.append(badge('未启用', 'warn'));
    head.append(num(`${kb.chunkCount || 0} 段${kb.sizeBytes ? ' · ' + fmtBytes(kb.sizeBytes) : ''}`));
    card.append(head);
    const meta = el('p', `来源：${hostOf(kb.searchEndpoint) || '手动添加'} · 检索时仅回传 Top-K 片段`, 'ph-desc');
    card.append(meta);
    const actions = el('div', undefined, 'ph-actions');
    const job = downloads.get(kb.id);
    if (job) {
      actions.append(progress(job.done, job.total), btn('取消', 'ph-ghost', () => cancelDownload(kb.id)));
    } else {
      if (kb.downloadUrl && !kb.offline) actions.append(btn('下载离线', '', () => void downloadKb(kb), '整库切片写入 IndexedDB，断网可检索'));
      if (kb.offline) actions.append(btn('释放空间', 'ph-ghost', () => void releaseKb(kb), '删除离线副本，恢复在线按需检索'));
      actions.append(btn('试检索', 'ph-ghost', () => {
        const t = S.kbTest.get(kb.id) || {};
        S.kbTest.set(kb.id, { ...t, open: !t.open });
        renderActive();
      }));
      actions.append(btn('删除', 'ph-danger', () => void removeKb(kb)));
    }
    card.append(actions);
    const test = S.kbTest.get(kb.id);
    if (test?.open) card.append(kbTestBox(kb, test));
    return card;
  }

  function kbTestBox(kb, test) {
    const box = el('div', undefined, 'ph-test');
    const input = el('input', undefined, 'ph-input');
    input.placeholder = '输入关键词试检索（只回传 Top-3 片段）';
    input.maxLength = 120;
    input.value = test.q || '';
    input.setAttribute('aria-label', '试检索关键词：' + kb.name);
    const run = btn(test.running ? '检索中…' : '检索', '', () => void runKbTest(kb, input.value.trim()));
    run.disabled = !!test.running;
    const row = el('div', undefined, 'ph-connect');
    row.append(input, run);
    box.append(row);
    if (test.note) box.append(el('p', test.note, 'ph-note'));
    for (const hit of test.hits || []) {
      const item = el('div', undefined, 'ph-hit');
      item.append(el('strong', [hit.title, hit.loc].filter(Boolean).join(' · ') || '片段', 'ph-hit-title'));
      item.append(el('p', hit.text.length >220 ? hit.text.slice(0, 220) + '…' : hit.text, 'ph-hit-text'));
      box.append(item);
    }
    return box;
  }

  async function runKbTest(kb, q) {
    const prev = S.kbTest.get(kb.id) || { open: true };
    if (!q) { S.kbTest.set(kb.id, { ...prev, q, note: '请输入关键词。' }); renderActive(); return; }
    S.kbTest.set(kb.id, { ...prev, q, running: true, note: '', hits: [] });
    renderActive();
    const { hits, errors } = await searchKbs(q, { topK: 3, kbId: kb.id });
    S.kbTest.set(kb.id, {
      open: true, q, running: false, hits,
      note: hits.length ? `命中 ${hits.length} 段（按需召回，未下载整库）。` : (errors[0] || '没有命中相关段落。'),
    });
    renderActive();
  }

  async function toggleKb(kb, enabled) {
    await packDb.saveKbMeta({ ...kb, enabled, updatedAt: Date.now() });
    await refreshData();
    renderActive();
  }

  async function addRemoteKb(name, endpoint, downloadUrl) {
    if (!name) { S.kbNote = '请填写知识库名称。'; renderActive(); return; }
    if (!/^https?:\/\//i.test(endpoint)) { S.kbNote = '检索接口必须是 http(s):// 完整地址。'; renderActive(); return; }
    if (downloadUrl && !/^https?:\/\//i.test(downloadUrl)) { S.kbNote = '离线包地址必须是 http(s):// 完整地址。'; renderActive(); return; }
    const id = 'kb:manual:' + Date.now().toString(36);
    await packDb.saveKbMeta({
      id, name, mode: 'remote', enabled: true, offline: false,
      searchEndpoint: endpoint, downloadUrl: downloadUrl || '',
      chunkCount: 0, sizeBytes: 0, updatedAt: Date.now(), tags: ['手动添加'], remoteId: '',
    });
    S.kbNote = `✓ 已添加「${name}」，勾选启用后即可在依据核查中召回。`;
    await refreshData();
    renderActive();
  }

  async function downloadKb(kb) {
    if (downloads.has(kb.id)) return;
    await packDb.requestPersistentStorage();
    const controller = new AbortController();
    const st = { controller, done: 0, total: 1, failed: 0 };
    downloads.set(kb.id, st);
    renderActive();
    try {
      const { json, bytes } = await fetchJsonSmart(kb.downloadUrl, { signal: controller.signal, timeout: 30000 });
      const chunks = Array.isArray(json) ? json : Array.isArray(json?.chunks) ? json.chunks : null;
      if (!chunks || !chunks.length) throw new Error('离线包不是 chunks 数组');
      const ok = await packDb.replaceKbChunks(kb.id, chunks.map((c, i) => ({
        id: String(c.id || `${kb.id}-${i}`), title: String(c.title || ''), text: String(c.text || c.content || ''),
        source: String(c.source || kb.name), loc: String(c.loc || ''),
      })));
      if (!ok) throw new Error('写入 IndexedDB 失败');
      await packDb.saveKbMeta({ ...kb, offline: true, chunkCount: chunks.length, sizeBytes: bytes, updatedAt: Date.now() });
      S.kbNote = `✓ 「${kb.name}」已离线 ${chunks.length} 段（${fmtBytes(bytes)}），断网可检索。`;
    } catch (err) {
      await packDb.clearKbOfflineChunks(kb.id);
      S.kbNote = controller.signal.aborted ? '已取消下载。' : `离线下载失败：${err.message}`;
    } finally {
      downloads.delete(kb.id);
      await refreshData();
      renderActive();
    }
  }

  async function releaseKb(kb) {
    await packDb.clearKbOfflineChunks(kb.id);
    await packDb.saveKbMeta({ ...kb, offline: false, updatedAt: Date.now() });
    S.kbNote = `已释放「${kb.name}」离线副本，恢复在线按需检索。`;
    await refreshData();
    renderActive();
  }

  async function removeKb(kb) {
    if (!confirm(`删除知识库「${kb.name}」？离线副本将一并清除。`)) return;
    await packDb.deleteKb(kb.id);
    S.kbTest.delete(kb.id);
    await refreshData();
    renderActive();
  }

  /* ---------------- Tab 3 · 我的私有知识库 ---------------- */

  function chunkText(text, max = 1200) {
    const paras = String(text).replace(/\r\n?/g, '\n')
      .split(/\n[^\S\n]*\n(?:[^\S\n]*\n)*/).map(t => t.trim()).filter(Boolean);
    const chunks = [];
    let buf = '';
    for (const p of paras) {
      if (buf && buf.length + p.length >max) { chunks.push(buf); buf = ''; }
      buf = buf ? buf + '\n\n' + p : p;
      while (buf.length >max * 2) { chunks.push(buf.slice(0, max)); buf = buf.slice(max); }
    }
    if (buf) chunks.push(buf);
    return chunks;
  }

  async function fileToChunks(file) {
    const name = file.name;
    if (/\.pdf$/i.test(name)) {
      const { readPdf } = await import('./views/pdf-import.js');
      const res = await readPdf(file, { signal: new AbortController().signal, onPage: () => {} });
      return res.paragraphs.map(p => ({ title: name, text: p.text, source: name, loc: p.label }));
    }
    if (/\.docx$/i.test(name)) {
      const { readDocFile } = await import('./views/doc-import.js');
      const res = await readDocFile(file);
      return res.paragraphs.map(p => ({ title: name, text: p.text, source: name, loc: p.label }));
    }
    if (/\.(md|txt)$/i.test(name)) {
      if (file.size >2 * 1048576) throw new Error('文本文件超过 2MB 上限');
      const text = await file.text();
      return chunkText(text).map((t, i) => ({ title: name, text: t, source: name, loc: `第 ${i + 1} 段` }));
    }
    throw new Error('仅支持 .md / .txt / .pdf / .docx');
  }

  async function importFiles(files) {
    if (S.importing || !files.length) return;
    S.importing = true;
    let okN = 0;
    const errs = [];
    for (const file of files) {
      S.mineNote = `正在切片导入 ${file.name}…`;
      renderActive();
      try {
        if (file.size >32 * 1048576) throw new Error('文件超过 32MB 上限');
        const parts = await fileToChunks(file);
        if (!parts.length) throw new Error('未提取到文字内容');
        const kbId = 'local:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const chunks = parts.map((p, i) => ({ id: `${kbId}-${i}`, ...p }));
        const ok = await packDb.replaceKbChunks(kbId, chunks);
        if (!ok) throw new Error('写入 IndexedDB 失败（隐私模式？）');
        const sizeBytes = chunks.reduce((s, c) => s + c.text.length * 2, 0);
        await packDb.saveKbMeta({
          id: kbId, name: file.name, mode: 'local', enabled: true, offline: true,
          searchEndpoint: '', downloadUrl: '', chunkCount: chunks.length, sizeBytes,
          updatedAt: Date.now(), tags: ['私有导入'],
        });
        okN++;
      } catch (err) {
        errs.push(`${file.name}：${err.message}`);
      }
    }
    S.importing = false;
    S.mineNote = `✓ 已导入 ${okN} 份私有知识库并默认启用，可直接在「依据核查 · 知识库召回」使用。` + (errs.length ? ` 失败 ${errs.length} 份：${errs[0]}` : '');
    await refreshData();
    renderActive();
  }

  function renderMinePanel() {
    const panel = panels.mine;
    panel.replaceChildren();
    panel.append(el('p', '批量拖入课件 / 论文 / 笔记，自动切片存入本机 IndexedDB（不上传任何服务器）。勾选启用后服务于依据核查召回与辅助学习。', 'ph-desc'));
    const drop = el('div', undefined, 'ph-drop');
    drop.tabIndex = 0;
    drop.setAttribute('role', 'button');
    drop.setAttribute('aria-label', '拖入或点击选择私有知识库文件');
    drop.append(el('strong', S.importing ? '⏳ 正在切片导入…' : '⬆ 拖入或点击选择文件（可多选）'), el('span', '.md / .txt / .pdf / .docx · 自动切片 · 仅存本机'));
    const fileInput = el('input');
    fileInput.type = 'file';
    fileInput.multiple = true;
    fileInput.accept = '.md,.txt,.pdf,.docx,text/markdown,text/plain,application/pdf';
    fileInput.hidden = true;
    fileInput.addEventListener('change', () => { void importFiles([...fileInput.files]); fileInput.value = ''; });
    drop.addEventListener('click', () => { if (!S.importing) fileInput.click(); });
    drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', e => {
      e.preventDefault();
      drop.classList.remove('over');
      void importFiles([...(e.dataTransfer?.files || [])]);
    });
    panel.append(drop, fileInput);
    if (S.mineNote) panel.append(el('p', S.mineNote, 'ph-note'));
    const localKbs = S.kbs.filter(k => k.mode === 'local');
    if (!localKbs.length) panel.append(el('p', '还没有私有知识库。导入一份 Markdown 笔记试试。', 'ph-note'));
    for (const kb of localKbs) {
      const row = el('section', undefined, 'ph-card ph-kb');
      const head = el('div', undefined, 'ph-card-head');
      const enable = el('input');
      enable.type = 'checkbox';
      enable.checked = !!kb.enabled;
      enable.setAttribute('aria-label', '启用私有知识库：' + kb.name);
      enable.addEventListener('change', () => void toggleKb(kb, enable.checked));
      const title = el('div', undefined, 'ph-card-title');
      title.append(enable, el('strong', kb.name));
      head.append(title);
      head.append(badge(kb.enabled ? '已启用' : '未启用', kb.enabled ? 'ok' : 'warn'));
      head.append(num(`${kb.chunkCount} 段 · ${fmtBytes(kb.sizeBytes)}`));
      row.append(head);
      const actions = el('div', undefined, 'ph-actions');
      actions.append(el('span', new Date(kb.updatedAt).toLocaleDateString('zh-CN') + ' 导入 · 仅存本机', 'ph-faint'));
      actions.append(btn('删除', 'ph-danger', () => void removeKb(kb)));
      row.append(actions);
      panel.append(row);
    }
  }

  /* ---------------- 打开 / 切换 ---------------- */

  for (const [key, b] of Object.entries(tabBtns)) {
    b.addEventListener('click', () => { S.tab = key; renderActive(); });
  }
  byId('packHubClose').addEventListener('click', () => hub.closeModals());

  async function open(tab, opts = {}) {
    if (tab && panels[tab]) S.tab = tab;
    if (opts && opts.type) S.importType = opts.type;
    if (opts?.sessionId) {
      const session = JSON.parse(localStorage.getItem('tutor-module-state') || '{}').sessions?.find(item => item.id === opts.sessionId);
      const note = session?.courseNote;
      if (note) {
        S.courseSessionId = note.sessionId || session.id;
        S.courseDirty = false;
        S.courseMeta = { bvid: note.bvid, title: note.title, owner: note.owner, desc: '', duration: 0, url: note.url, pages: note.pages || [] };
        S.courseInput = note.url || note.bvid || '';
        S.courseTitle = note.title || '';
        S.courseSelectedPages = (note.pages || []).map(page => page.page);
        S.courseMaterials = Object.fromEntries((note.materials || []).map(material => [material.page, material]));
        S.courseTargetPage = S.courseSelectedPages[0] || null;
        S.courseText = '';
        S.courseNote = '已带回当前分P与材料；补充后更新原会话，批注和问答会保留。';
      }
    }
    overlay.classList.add('open');
    renderActive();
    if (S.tab !== 'import') {
      await Promise.all([refreshData(), ensureArchive()]);
      renderActive();
    } else {
      void Promise.all([refreshData(), ensureArchive()]);
    }
  }

  return { open };
}