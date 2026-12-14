// Calendar sync: reads one or more calendars through their private iCal (.ics) address — Google Calendar's "Secret address in iCal format"
// or Outlook's published calendar link — every hour. Meetings with someone in your contacts are logged on that person's page once they have
// happened, and the next ones show as "Coming up". Read-only: nothing is written to the calendar. Recurring meetings are expanded.
module.exports = ctx => {
const { db, getSettings, setSetting, today } = ctx;

db.exec(`CREATE TABLE IF NOT EXISTS cal_upcoming (contact_id INTEGER, start TEXT, end_at TEXT DEFAULT '', title TEXT, location TEXT DEFAULT '', uid TEXT)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_calup ON cal_upcoming(contact_id)');
const BACK_DAYS = 30, AHEAD_DAYS = 60, norm = a => String(a || '').trim().toLowerCase();

/* ---------- a small iCalendar reader: unfolds lines, reads VEVENTs, expands simple RRULEs ---------- */
const unesc = v => String(v || '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
function parseDate(v, params) {        // → { s: 'YYYY-MM-DDTHH:MM' wall clock or ISO with Z, day: 'YYYY-MM-DD', allDay }
  const m = String(v || '').match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/); if (!m) return null;
  if (!m[4] || /DATE(?!-)/.test(params.VALUE || '') && !m[4]) return { s: `${m[1]}-${m[2]}-${m[3]}`, day: `${m[1]}-${m[2]}-${m[3]}`, allDay: true, t: Date.UTC(+m[1], m[2] - 1, +m[3]) };
  if (m[7]) { const d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5])); return { s: d.toISOString().slice(0, 16) + 'Z', t: d.getTime() }; }
  const w = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]), tz = params.TZID || bizTz();
  return { s: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`, day: `${m[1]}-${m[2]}-${m[3]}`, t: w, tz };
}
// minutes a zone is ahead of UTC at a moment; unknown zones (Outlook's Windows names) count as the business time zone
function offset(tz, t) {
  let f; try { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }); }
  catch { if (tz === bizTz()) return 0; return offset(bizTz(), t); }
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour % 24, +p.minute) - t;
}
const toUtc = (w, tz) => { const o = offset(tz, w); return w - offset(tz, w - o); };   // wall clock in tz → real time
const bizTz = () => ctx.bizTz ? ctx.bizTz() : (getSettings().timezone || 'UTC');
function parseIcs(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n'), out = []; let ev = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { ev = { attendees: [], exdates: new Set() }; continue; }
    if (line === 'END:VEVENT') { if (ev && ev.start) out.push(ev); ev = null; continue; }
    if (!ev) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const [name, ...ps] = line.slice(0, i).split(';'), val = line.slice(i + 1), params = {};
    for (const p of ps) { const [k, v] = p.split('='); params[k.toUpperCase()] = (v || '').replace(/^"|"$/g, ''); }
    const N = name.toUpperCase();
    if (N === 'UID') ev.uid = val; else if (N === 'SUMMARY') ev.title = unesc(val); else if (N === 'LOCATION') ev.location = unesc(val);
    else if (N === 'STATUS') ev.status = val.toUpperCase(); else if (N === 'RRULE') ev.rrule = val; else if (N === 'RECURRENCE-ID') ev.recurrence = parseDate(val, params);
    else if (N === 'DTSTART') ev.start = parseDate(val, params); else if (N === 'DTEND') ev.end = parseDate(val, params);
    else if (N === 'EXDATE') for (const v of val.split(',')) { const d = parseDate(v, params); if (d) ev.exdates.add(d.s); }
    else if (N === 'ATTENDEE' || N === 'ORGANIZER') { const e = (val.match(/mailto:(.+)/i) || [])[1] || params.EMAIL; if (e && params.PARTSTAT !== 'DECLINED') ev.attendees.push(norm(e)); }
  }
  return out;
}
const DAYS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
function occurrences(ev, from, to) {          // start times (ms, wall clock as UTC) of an event between from and to
  if (!ev.rrule) return ev.start.t >= from && ev.start.t <= to ? [ev.start.t] : [];
  const r = Object.fromEntries(ev.rrule.split(';').map(p => p.split('=')));
  const step = Math.max(1, +r.INTERVAL || 1), count = +r.COUNT || 0, until = r.UNTIL ? parseDate(r.UNTIL, {}).t : Infinity;
  const days = r.BYDAY ? r.BYDAY.split(',').map(d => DAYS[d.slice(-2)]).filter(d => d !== undefined) : null;
  const out = []; let n = 0; const s = new Date(ev.start.t);
  for (let k = 0; k < 2000; k++) {
    let cand = [];
    if (r.FREQ === 'DAILY') cand = [ev.start.t + k * step * 864e5];
    else if (r.FREQ === 'WEEKLY') { const wk = ev.start.t - s.getUTCDay() * 864e5 + k * step * 7 * 864e5; cand = (days || [s.getUTCDay()]).sort().map(d => wk + d * 864e5).filter(t => t >= ev.start.t); }
    else if (r.FREQ === 'MONTHLY') { const d = new Date(ev.start.t); d.setUTCMonth(d.getUTCMonth() + k * step); if (d.getUTCDate() === s.getUTCDate()) cand = [d.getTime()]; }
    else if (r.FREQ === 'YEARLY') { const d = new Date(ev.start.t); d.setUTCFullYear(d.getUTCFullYear() + k * step); cand = [d.getTime()]; }
    else break;
    for (const t of cand) {
      if (t > until || (count && n >= count) || t > to) return out;
      n++; if (t >= from) out.push(t);
    }
  }
  return out;
}

/* ---------- sync ---------- */
function feeds() { try { return JSON.parse(getSettings().calsync_feeds || '[]'); } catch { return []; } }
async function fetchIcs(url) {
  const u = String(url).trim().replace(/^webcal:/i, 'https:');
  if (!/^https:\/\//i.test(u) && !(process.env.CALSYNC_ALLOW_HTTP && /^http:\/\//i.test(u))) throw new Error('The calendar address must start with https:// or webcal://');
  const r = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(r.status === 404 || r.status === 401 || r.status === 403 ? 'The calendar address no longer works. It may have been reset: copy it again from your calendar\'s settings.' : 'Could not read the calendar (' + r.status + ')');
  const text = await r.text();
  if (!/BEGIN:VCALENDAR/.test(text.slice(0, 2000))) throw new Error('That address did not return a calendar. Use the iCal (.ics) address, not the web link.');
  return text;
}
const isoOf = (t, z) => new Date(t).toISOString().slice(0, 16) + (z ? 'Z' : '');
const dayIn = t => new Date(t + offset(bizTz(), t)).toISOString().slice(0, 10);   // the date in the business time zone

function apply(events, mine) {
  const { map, own } = ctx.mailDirectory(); for (const e of mine) own.add(norm(e));
  const now = Date.now(), from = now - BACK_DAYS * 864e5, to = now + AHEAD_DAYS * 864e5;
  const moved = new Set(events.filter(e => e.recurrence).map(e => e.uid + '|' + e.recurrence.s));
  let logged = 0; const upcoming = [];
  for (const ev of events) {
    if (ev.status === 'CANCELLED' || ev.start.allDay) continue;
    const ids = new Set(); for (const a of ev.attendees) { if (own.has(a)) continue; for (const c of map.get(a) || []) ids.add(c); }
    if (!ids.size) continue;
    const z = /Z$/.test(ev.start.s), len = ev.end ? (ev.end.tz ? toUtc(ev.end.t, ev.end.tz) : ev.end.t) - (z ? ev.start.t : toUtc(ev.start.t, ev.start.tz)) : 0;
    for (const t of occurrences(ev, from - 14 * 36e5, to + 14 * 36e5)) {
      const key = isoOf(t, z); if (!ev.recurrence && (ev.exdates.has(key) || moved.has(ev.uid + '|' + key))) continue;
      const real = z ? t : toUtc(t, ev.start.tz), s = isoOf(real, true);   // stored and shown as real time
      if (real < from || real > to) continue;
      const title = ev.title || 'Meeting', mins = len ? Math.round(len / 60e3) : 0;
      if (real + (len || 0) <= now) {                                // it has happened: log it once on each person
        const ext = 'cal:' + (ev.uid || title) + '|' + key, text = `${title}${mins ? ` (${mins >= 60 && mins % 60 === 0 ? mins / 60 + ' h' : mins + ' min'})` : ''}${ev.location ? '\n' + ev.location : ''}`;
        for (const cid of ids) if (!db.prepare('SELECT 1 FROM activities WHERE ext_id=? AND contact_id=?').get(ext, cid)) {
          db.prepare("INSERT INTO activities (contact_id,type,text,date,by,ext_id) VALUES (?,'meeting',?,?,?,?)").run(cid, text, dayIn(real), 'Calendar sync', ext); logged++;
        }
      } else for (const cid of ids) upcoming.push([cid, s, len ? isoOf(real + len, true) : '', title, ev.location || '', ev.uid || '']);
    }
  }
  return { logged, upcoming };
}

let busy = false;
async function runCalSync(force = false) {
  const list = feeds(); if (busy || (!force && !list.length)) return null;
  busy = true; const result = { at: new Date().toISOString(), feeds: [] }, upcoming = [];
  try {
    const mine = ctx.mailSyncAccounts ? ctx.mailSyncAccounts().map(a => a.c.oauth_email) : [];
    for (const f of list) {
      try { const r = apply(parseIcs(await fetchIcs(f.url)), mine); upcoming.push(...r.upcoming); result.feeds.push({ id: f.id, ok: true, logged: r.logged, upcoming: r.upcoming.length }); }
      catch (e) { result.feeds.push({ id: f.id, ok: false, error: String(e.message || e).slice(0, 300) }); }
    }
    if (result.feeds.some(f => f.ok) || !list.length) db.transaction(() => {
      db.prepare('DELETE FROM cal_upcoming').run();
      const ins = db.prepare('INSERT INTO cal_upcoming (contact_id,start,end_at,title,location,uid) VALUES (?,?,?,?,?,?)');
      const seen = new Set(); for (const u of upcoming) { const k = u[0] + '|' + u[1] + '|' + u[5]; if (!seen.has(k)) { seen.add(k); ins.run(...u); } }
    })();
    setSetting('calsync_last', JSON.stringify(result));
  } finally { busy = false; }
  return result;
}
const upcomingFor = id => db.prepare('SELECT start, end_at, title, location FROM cal_upcoming WHERE contact_id=? ORDER BY start LIMIT 5').all(id);

/* ---------- settings: the calendars, what happened last time, "check now" ---------- */
const label = u => { try { const h = new URL(String(u).replace(/^webcal:/i, 'https:')).hostname; return /google/.test(h) ? 'Google Calendar' : /outlook|office|live/.test(h) ? 'Outlook calendar' : h; } catch { return 'Calendar'; } };
const status = () => { let last = null; try { last = JSON.parse(getSettings().calsync_last || 'null'); } catch { last = null; }
  return { feeds: feeds().map(f => ({ id: f.id, name: f.name || label(f.url), added: f.added })), last }; };
ctx.api.get('/cal-sync', ctx.wrap((req, res) => res.json(status())));
ctx.api.post('/cal-sync', ctx.wrap(async (req, res) => {
  const url = String(req.body.url || '').trim(); if (!url) throw ctx.bad('Paste the calendar\'s iCal address');
  if (feeds().some(f => f.url.replace(/^webcal:/i, 'https:') === url.replace(/^webcal:/i, 'https:'))) throw ctx.bad('That calendar is already added');
  try { await fetchIcs(url); } catch (e) { throw ctx.bad(e.message); }   // check it works before saving
  const list = feeds(); list.push({ id: Date.now().toString(36), url, name: String(req.body.name || '').trim().slice(0, 80) || label(url), added: today() });
  setSetting('calsync_feeds', JSON.stringify(list)); await runCalSync(true); res.json(status());
}));
ctx.api.delete('/cal-sync/:id', ctx.wrap((req, res) => { setSetting('calsync_feeds', JSON.stringify(feeds().filter(f => f.id !== req.params.id))); if (!feeds().length) db.prepare('DELETE FROM cal_upcoming').run(); res.json(status()); }));
ctx.api.post('/cal-sync/run', ctx.wrap(async (req, res) => { await runCalSync(true); res.json(status()); }));

Object.assign(ctx, { calToUtc: toUtc, runCalSync, calUpcoming: upcomingFor, parseIcs, icsOccurrences: occurrences });
};
