// RFC 5545 iCalendar：课表 → VEVENT/RRULE 导出；标准 .ics → 课程事件解析（纯前端，无外部依赖）
const pad = n => String(n).padStart(2, '0');

function dateStr(d) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}
function utcStamp(d) {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}
function escText(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
function unescText(s) {
  return String(s ?? '').replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
}
// RFC 5545 要求每行 ≤75 字节，超长按字节折行（续行以空格开头）
function fold(line) {
  const bytes = ch => { const c = ch.codePointAt(0); return c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; };
  const out = [];
  let cur = '', len = 0, limit = 74;
  for (const ch of line) {
    const b = bytes(ch);
    if (len + b > limit) { out.push(cur); cur = ' '; len = 1; limit = 73; }
    cur += ch; len += b;
  }
  out.push(cur);
  return out.join('\r\n');
}

/** 由课表生成完整 .ics 文本。周次锚点：本周一 − (currentWeek−1)×7 天。 */
export function buildIcs(schedule) {
  const week = schedule.currentWeek || 1;
  const monday = new Date();
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7) - (week - 1) * 7);
  const stamp = utcStamp(new Date());
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//evidence-study-hub//weekly-schedule//CN',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:循证学习工作台课表',
  ];
  let exported = 0;
  for (const c of schedule.courses) {
    const mode = c.weekMode === 'odd' || c.weekMode === 'even' ? c.weekMode : 'all';
    let sw = Math.max(1, c.startWeek || 1);
    const ew = Math.max(sw, c.endWeek || 16);
    if (mode === 'odd' && sw % 2 === 0) sw += 1;
    if (mode === 'even' && sw % 2 === 1) sw += 1;
    if (sw > ew) continue;
    const pStart = schedule.periods[c.start - 1], pEnd = schedule.periods[c.end - 1];
    if (!pStart || !pEnd) continue;
    const interval = mode === 'all' ? 1 : 2;
    const count = Math.floor((ew - sw) / interval) + 1;
    const d = new Date(monday);
    d.setDate(d.getDate() + (c.day - 1) + (sw - 1) * 7);
    const ds = dateStr(d);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${c.id}@evidence-study-hub`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${ds}T${pStart.start.replace(':', '')}00`,
      `DTEND:${ds}T${pEnd.end.replace(':', '')}00`,
      `RRULE:FREQ=WEEKLY;INTERVAL=${interval};COUNT=${count}`,
      `SUMMARY:${escText(c.name)}`,
    );
    if (c.location) lines.push(`LOCATION:${escText(c.location)}`);
    const modeLabel = mode === 'odd' ? '（仅单周）' : mode === 'even' ? '（仅双周）' : '';
    const desc = [c.teacher && `教师：${c.teacher}`, `周次：第 ${c.startWeek || 1}–${c.endWeek || 16} 周${modeLabel}`].filter(Boolean).join('\n');
    lines.push(`DESCRIPTION:${escText(desc)}`);
    lines.push(`X-ESH-WEEKMODE:${mode}`, `X-ESH-STARTWEEK:${c.startWeek || 1}`, `X-ESH-ENDWEEK:${c.endWeek || 16}`);
    if (c.teacher) lines.push(`X-ESH-TEACHER:${escText(c.teacher)}`);
    if (c.color) lines.push(`X-ESH-COLOR:${escText(c.color)}`);
    lines.push('END:VEVENT');
    exported += 1;
  }
  lines.push('END:VCALENDAR');
  return { text: lines.map(fold).join('\r\n') + '\r\n', count: exported };
}

function parseDate(v) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(String(v || '').trim());
  if (!m) return null;
  const [, y, mo, da, h = '0', mi = '0', s = '0', z] = m;
  return z ? new Date(Date.UTC(+y, +mo - 1, +da, +h, +mi, +s)) : new Date(+y, +mo - 1, +da, +h, +mi, +s);
}

/** 解析标准 .ics 中的 VEVENT（含折行展开与 TEXT 转义还原）。 */
export function parseIcs(text) {
  const raw = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const lines = [];
  for (const l of raw) {
    if ((l.startsWith(' ') || l.startsWith('\t')) && lines.length) lines[lines.length - 1] += l.slice(1);
    else lines.push(l);
  }
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT\s*$/i.test(line)) { cur = {}; continue; }
    if (/^END:VEVENT\s*$/i.test(line)) { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const name = line.slice(0, idx).split(';')[0].trim().toUpperCase();
    cur[name] = unescText(line.slice(idx + 1));
  }
  return events.map(e => ({
    summary: (e.SUMMARY || '').trim(),
    location: (e.LOCATION || '').trim(),
    description: e.DESCRIPTION || '',
    start: parseDate(e.DTSTART),
    end: parseDate(e.DTEND),
    weekMode: ['odd', 'even'].includes(e['X-ESH-WEEKMODE']) ? e['X-ESH-WEEKMODE'] : 'all',
    startWeek: Math.max(1, Math.min(20, +e['X-ESH-STARTWEEK'] || 1)),
    endWeek: Math.max(1, Math.min(20, +e['X-ESH-ENDWEEK'] || 16)),
    teacher: (e['X-ESH-TEACHER'] || '').trim(),
    color: (e['X-ESH-COLOR'] || '').trim(),
  })).filter(e => e.summary && e.start);
}