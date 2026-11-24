// WebDAV 云同步前端：连接信息仅存本机 localStorage（密码默认不持久化），
// Push/Pull 复用与「导出学习档案」完全相同的无密钥备份结构。
import { byId } from './dom.js';

const CONN_KEY = 'webdavConnection';
const SYNC_KEY = 'webdavLastSync';

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key)) || null; } catch { return null; }
}

export function initWebdav({ buildBackupPayload, validBackupPayload, applyBackupPayload }) {
  const urlInput = byId('wdUrl');
  const userInput = byId('wdUser');
  const passInput = byId('wdPass');
  const remember = byId('wdRemember');
  const statusEl = byId('wdStatus');
  const buttons = ['wdTest', 'wdPush', 'wdPull'].map(byId);

  const saved = readJson(CONN_KEY);
  if (saved && typeof saved === 'object') {
    urlInput.value = typeof saved.url === 'string' ? saved.url : '';
    userInput.value = typeof saved.username === 'string' ? saved.username : '';
    remember.checked = !!saved.remember;
    if (saved.remember && typeof saved.password === 'string') passInput.value = saved.password;
  }

  function persistConn() {
    const conn = { url: urlInput.value.trim(), username: userInput.value.trim(), remember: remember.checked };
    if (remember.checked && passInput.value) conn.password = passInput.value;
    try { localStorage.setItem(CONN_KEY, JSON.stringify(conn)); } catch { /* 存储不可用时不阻断同步 */ }
  }
  [urlInput, userInput, passInput].forEach(n => n.addEventListener('input', persistConn));
  remember.addEventListener('change', persistConn);

  function setStatus(msg, isErr) {
    statusEl.textContent = msg;
    statusEl.classList.toggle('err', !!isErr);
  }
  function syncLine() {
    const last = readJson(SYNC_KEY);
    return last?.at ? `上次同步：${new Date(last.at).toLocaleString('zh-CN')}（${last.action === 'push' ? '上传' : '拉取'}）` : '尚未同步';
  }
  function markSync(action) {
    try { localStorage.setItem(SYNC_KEY, JSON.stringify({ at: Date.now(), action })); } catch { /* 同上 */ }
  }
  function showResult(msg, isErr) { setStatus(`${msg} · ${syncLine()}`, isErr); }
  setStatus(syncLine());

  function credentials() {
    const url = urlInput.value.trim();
    const username = userInput.value.trim();
    const password = passInput.value;
    if (!/^https?:\/\//i.test(url)) { setStatus('请填写以 http:// 或 https:// 开头的 WebDAV 文件完整 URL。', true); return null; }
    if (!username || !password) { setStatus('请填写用户名与应用密码。', true); return null; }
    return { url, username, password };
  }

  async function call(action, extra) {
    const res = await fetch('/api/webdav/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...extra }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
    if (!data.ok) throw new Error(data.error || '同步失败，请重试。');
    return data;
  }

  async function run(btn, fn) {
    const cred = credentials();
    if (!cred) return;
    buttons.forEach(b => { b.disabled = true; });
    const label = btn.textContent;
    btn.textContent = '处理中…';
    try {
      await fn(cred);
    } catch (e) {
      setStatus(e.message || '同步失败，请重试。', true);
    } finally {
      buttons.forEach(b => { b.disabled = false; });
      btn.textContent = label;
    }
  }

  byId('wdTest').addEventListener('click', () => run(byId('wdTest'), async (cred) => {
    await call('test', cred);
    setStatus(`连接测试通过：地址可达且鉴权成功。 · ${syncLine()}`);
  }));

  byId('wdPush').addEventListener('click', () => run(byId('wdPush'), async (cred) => {
    const payload = buildBackupPayload();
    const data = await call('push', { ...cred, payload });
    markSync('push');
    showResult(`已上传到云端（${Object.keys(payload.data).length} 项学习数据 · ${data.bytes} 字节 · 不含任何密钥）。`);
  }));

  byId('wdPull').addEventListener('click', () => run(byId('wdPull'), async (cred) => {
    const data = await call('pull', cred);
    if (!validBackupPayload(data.backup)) throw new Error('远端备份结构不完整，已拒绝恢复。');
    if (!confirm('拉取将覆盖本机当前的课表、复习卡、检索对话与全部学习进度，确定继续？')) return;
    await applyBackupPayload(data.backup);
    markSync('pull');
    const when = data.backup.exportedAt ? new Date(data.backup.exportedAt).toLocaleString('zh-CN') : '未知时间';
    showResult(`已从云端恢复学习档案（导出于 ${when}），所有模块已刷新。`);
  }));
}