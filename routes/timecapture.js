// Time to log: meetings (from calendar sync) and emails you sent (from email sync) to people in your contacts, offered as
// time entries you can log with a tick. Nothing is logged without you; what you log or dismiss is remembered and not offered again.
//   a meeting  → its length, rounded up to the quarter hour
//   emails     → the ones you sent to one person on one day, as one suggestion: 10 minutes each, rounded up to the quarter hour
module.exports = ctx => {
const { api, wrap, bad, db, today, createRow, scope, authUser, can } = ctx;

db.exec(`CREATE TABLE IF NOT EXISTS time_capture (key TEXT PRIMARY KEY, state TEXT NOT NULL, time_entry_id INTEGER, at TEXT DEFAULT (datetime('now')))`);   // logged | dismissed
const DAYS = 14, EMAIL_MIN = 10;
const quarter = mins => Math.max(0.25, Math.ceil(mins / 15) / 4);
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// "Weekly review (45 min)" / "Kick-off (2 h)" — the length calendar sync wrote after the title
const meetingMins = text => { const m = String(text || '').match(/\((\d+(?:\.\d+)?) (h|min)\)/); return m ? Math.round(+m[1] * (m[2] === 'h' ? 60 : 1)) : 60; };
const firstLine = t => String(t || '').split('\n')[0];
const subjectOf = t => firstLine(t).replace(/^(Sent|Received): /, '');

function suggestions(req, days = DAYS) {
  if (!can(authUser(req), 'contacts')) return [];             // the titles come from meetings and emails on contact pages: contacts access only
  const co = scope(req), since = addDays(today(), -days);
  const done = new Set(db.prepare('SELECT key FROM time_capture').all().map(r => r.key));
  const acts = db.prepare(`SELECT a.id, a.contact_id, a.type, a.text, a.date, a.ext_id, a.direction, c.name, c.company, c.currency, c.company_id
    FROM activities a JOIN contacts c ON c.id=a.contact_id
    WHERE a.date>=? AND a.date<=? AND c.archived=0 AND (? IS NULL OR c.company_id=? OR c.company_id IS NULL)
      AND ((a.type='meeting' AND a.ext_id LIKE 'cal:%') OR (a.type='email' AND a.direction='out' AND a.ext_id<>''))
    ORDER BY a.date DESC, a.id`).all(since, today(), co, co);
  const projects = new Map(), projOf = cid => {
    if (!projects.has(cid)) projects.set(cid, db.prepare(`SELECT p.id, p.name, p.status, p.billing, (SELECT MAX(date) FROM time_entries WHERE project_id=p.id) AS last
      FROM projects p WHERE p.contact_id=? AND p.status IN ('active','proposed','on_hold') ORDER BY (p.status='active') DESC, last DESC, p.id DESC`).all(cid));
    return projects.get(cid);
  };
  const loggedThatDay = (cid, date) => db.prepare('SELECT COALESCE(SUM(t.hours),0) h FROM time_entries t JOIN projects p ON p.id=t.project_id WHERE p.contact_id=? AND t.date=?').get(cid, date).h;
  const out = new Map();
  for (const a of acts) {
    if (a.type === 'meeting') {
      const key = 'm:' + a.ext_id; if (done.has(key)) continue;
      const have = out.get(key);
      if (have) { if (!have.projects.length && projOf(a.contact_id).length) Object.assign(have, base(a), { key, kind: 'meeting' }); else have.others.push(a.name); continue; }   // one meeting with two people: one suggestion, on whoever has a project
      out.set(key, { ...base(a), key, kind: 'meeting', title: firstLine(a.text).replace(/ \((\d+(?:\.\d+)?) (h|min)\)$/, ''), minutes: meetingMins(a.text), others: [] });
    } else {
      const key = `e:${a.contact_id}:${a.date}`; if (done.has(key)) continue;
      const have = out.get(key) || out.set(key, { ...base(a), key, kind: 'email', subjects: [], others: [] }).get(key);
      const s = subjectOf(a.text); if (!have.subjects.includes(s)) have.subjects.push(s);
      have.count = (have.count || 0) + 1;
    }
  }
  function base(a) { const ps = projOf(a.contact_id); return { date: a.date, contact_id: a.contact_id, client: a.name, organization: a.company || '', projects: ps.map(p => ({ id: p.id, name: p.name, fixed: p.billing === 'fixed' })), project_id: ps[0] ? ps[0].id : null }; }
  return [...out.values()].map(s => {
    if (s.kind === 'email') { s.minutes = s.count * EMAIL_MIN; s.title = s.count === 1 ? `Email: ${s.subjects[0]}` : `${s.count} emails: ${s.subjects.slice(0, 3).join('; ')}${s.subjects.length > 3 ? '…' : ''}`; }
    s.hours = quarter(s.minutes);
    s.description = s.kind === 'meeting' ? s.title : s.count === 1 ? s.subjects[0] : 'Email: ' + s.subjects.slice(0, 3).join('; ');
    s.already = loggedThatDay(s.contact_id, s.date);
    return s;
  }).sort((a, b) => b.date.localeCompare(a.date) || (a.kind === 'meeting' ? -1 : 1) || a.client.localeCompare(b.client));
}

const KEY = /^(m:cal:.{1,400}|e:\d+:\d{4}-\d{2}-\d{2})$/;
api.get('/time/suggestions', wrap((req, res) => res.json({ days: DAYS, email_minutes: EMAIL_MIN, items: suggestions(req) })));
api.post('/time/suggestions/log', wrap((req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 200) : []; if (!items.length) throw bad('Tick something to log');
  const made = [];
  db.transaction(() => {
    for (const it of items) {
      if (!it || typeof it !== 'object' || !KEY.test(String(it.key || ''))) throw bad('That suggestion could not be read');
      if (db.prepare('SELECT 1 FROM time_capture WHERE key=?').get(it.key)) continue;              // logged already (a second click, or another tab)
      const hours = +it.hours; if (!(hours > 0 && hours <= 24)) throw bad('Hours must be between 0 and 24');
      let pid = it.project_id;
      if (pid === 'new') {                                                                          // a client with no open project: start a general one
        if (!can(authUser(req), 'projects', 'edit')) throw bad('Starting a project needs edit access to projects. Choose an existing project, or ask someone who can.', 403);
        const cid = +it.contact_id; if (!db.prepare('SELECT 1 FROM contacts WHERE id=?').get(cid)) throw bad('That client no longer exists');
        pid = db.prepare("SELECT id FROM projects WHERE contact_id=? AND name='General support' AND status IN ('active','proposed','on_hold')").get(cid)?.id || createRow('projects', { contact_id: cid, name: 'General support', status: 'active' });
      }
      if (!pid) throw bad('Choose a project for each row you tick');
      const id = createRow('time_entries', { project_id: +pid, date: it.date, hours, description: String(it.description || '').slice(0, 1000) });
      db.prepare("INSERT INTO time_capture (key, state, time_entry_id) VALUES (?, 'logged', ?)").run(it.key, id);
      made.push(id);
    }
  })();
  res.json({ logged: made.length, hours: made.length ? db.prepare(`SELECT SUM(hours) h FROM time_entries WHERE id IN (${made.map(() => '?').join(',')})`).get(...made).h : 0 });
}));
api.post('/time/suggestions/dismiss', wrap((req, res) => {
  const keys = (Array.isArray(req.body?.keys) ? req.body.keys : []).map(String).filter(k => KEY.test(k)).slice(0, 500);
  const ins = db.prepare("INSERT OR IGNORE INTO time_capture (key, state) VALUES (?, 'dismissed')");
  db.transaction(() => keys.forEach(k => ins.run(k)))();
  res.json({ dismissed: keys.length });
}));
// what is waiting, for the dashboard
ctx.timeToLog = req => suggestions(req).length;
};
