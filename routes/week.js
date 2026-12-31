// The week view: meetings, follow-ups, lead steps, project dates, invoices and quotes for one Monday-to-Sunday week,
// plus whatever is late when the week is the current one. Each part needs its own permission.
module.exports = ctx => {
const { api, authUser, bad, can, db, getSettings, invScoped, scope, taskRows, today, wrap } = ctx;
const bizTz = () => getSettings().timezone || 'UTC';

const plus = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const monday = iso => plus(iso, -((new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7));
const dayOf = at => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: bizTz(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at)); } catch { return at.slice(0, 10); } };   // the date in the business time zone
const line = t => String(t || '').split('\n')[0].slice(0, 160);

// one meeting with several of your contacts is one entry that names them all
function meetings(co, from, to) {
  const out = new Map(), add = (key, r, m) => { const have = out.get(key); if (have) { if (!have.names.includes(r.name)) have.names.push(r.name); } else out.set(key, { ...m, names: [r.name], href: `#/contact/${r.contact_id}` }); };
  const mine = '(? IS NULL OR c.company_id IS NULL OR c.company_id=?)';
  for (const r of db.prepare(`SELECT a.id, a.contact_id, a.date, a.text, a.ext_id, c.name FROM activities a JOIN contacts c ON c.id=a.contact_id
    WHERE a.type='meeting' AND a.date>=? AND a.date<=? AND ${mine} ORDER BY a.id`).all(from, to, co, co)) {
    const at = (/^cal:.*\|(\d{4}-\d\d-\d\dT\d\d:\d\dZ)$/.exec(r.ext_id || '') || [])[1] || '';      // synced ones carry their time; ones typed in by hand don't have one
    add(r.ext_id || 'm' + r.id, r, { key: 'm:' + r.id, date: r.date, at, title: line(ctx.RT.plain(r.text)).replace(/ \((\d+(?:\.\d+)?) (h|min)\)$/, '') || 'Meeting', past: true });
  }
  for (const r of db.prepare(`SELECT u.*, c.name FROM cal_upcoming u JOIN contacts c ON c.id=u.contact_id WHERE u.start>=? AND u.start<? AND ${mine} ORDER BY u.start`).all(plus(from, -1), plus(to, 2), co, co)) {
    const date = dayOf(r.start); if (date < from || date > to) continue;
    const key = 'cal:' + (r.uid || r.title) + '|' + r.start; if (out.has(key)) { add(key, r); continue; }
    add(key, r, { key: 'u:' + out.size, date, at: r.start, title: r.title || 'Meeting', place: r.location || '', past: Date.parse(r.end_at || r.start) < Date.now() });
  }
  return [...out.values()].map(({ names, ...m }) => ({ ...m, kind: 'meet', who: names.join(', ') }));
}

api.get('/week', wrap((req, res) => {
  const t = today(), ask = String(req.query.d || t);
  const real = /^\d{4}-\d\d-\d\d$/.test(ask) && !isNaN(Date.parse(ask + 'T00:00:00Z')) && plus(ask, 0) === ask;     // a real day (not 31 February)
  if (!real || ask < '1000-01-08' || ask > '9999-12-24') throw bad('That date could not be read');     // and its whole week stays in four-digit years
  const from = monday(ask), to = plus(from, 6), now = t >= from && t <= to, u = authUser(req), co = scope(req), items = [];
  const due = (d, done) => !!d && ((d >= from && d <= to) || (now && !done && d < t));      // in this week, or late and still open
  const put = (kind, date, o) => items.push({ kind, date, late: !o.done && date < t, ...o });
  if (can(u, 'contacts')) {
    items.push(...meetings(co, from, to));
    for (const r of [...taskRows(co, 'open', 100000), ...taskRows(co, 'done', 100000)]) if (due(r.due_date, +r.done)) put('follow', r.due_date, { key: 'a:' + r.id, id: r.id, title: line(ctx.RT.plain(r.text)), who: r.about, href: r.href, done: !!+r.done });
    for (const d of db.prepare("SELECT id, title, next_step, next_step_date FROM deals WHERE stage IN ('new','contacted','meeting','proposal') AND next_step_date<>'' AND (? IS NULL OR company_id IS NULL OR company_id=?)").all(co, co))
      if (due(d.next_step_date)) put('follow', d.next_step_date, { key: 'd:' + d.id, id: d.id, lead: true, title: d.next_step || 'Follow up', who: 'Lead: ' + d.title, href: `#/deal/${d.id}` });
  }
  if (can(u, 'projects')) {
    for (const k of db.prepare(`SELECT k.id, k.title, k.due_date, k.done, k.project_id, p.name, p.status FROM project_tasks k JOIN projects p ON p.id=k.project_id JOIN contacts c ON c.id=p.contact_id
      WHERE k.due_date<>'' AND k.due_date<=? AND (? IS NULL OR c.company_id=?) ORDER BY k.due_date, k.id`).all(to, co, co))
      if (due(k.due_date, k.done) && (k.done || k.status !== 'done')) put('project', k.due_date, { key: 'p:' + k.id, id: k.id, project_id: k.project_id, title: k.title, who: k.name, href: `#/project/${k.project_id}`, done: !!k.done });
    for (const p of db.prepare(`SELECT p.id, p.name, p.due_date, COALESCE(NULLIF(c.company,''), c.name) AS who FROM projects p JOIN contacts c ON c.id=p.contact_id
      WHERE p.status IN ('active','proposed') AND p.due_date<>'' AND p.due_date<=? AND (? IS NULL OR c.company_id=?)`).all(to, co, co))
      if (due(p.due_date)) put('project', p.due_date, { key: 'j:' + p.id, id: p.id, whole: true, title: 'Project due: ' + p.name, who: p.who, href: `#/project/${p.id}` });
  }
  if (can(u, 'invoices')) for (const i of invScoped(req)) if (i.status === 'sent' && i.balance > 0 && due(i.due_date))
    put('money', i.due_date, { key: 'i:' + i.id, id: i.id, contact_id: i.contact_id, amount: i.balance, currency: i.currency, locale: i.locale, number: i.number, who: i.contact_company || i.contact_name, href: `#/invoice/${i.id}` });
  if (can(u, 'quotes')) for (const q of db.prepare(`${ctx.QUOTE_SQL} WHERE q.status='sent' AND q.valid_until>=? AND q.valid_until<=?`).all(from, to).map(ctx.decorateQuote)) if (co == null || q.company_id === co)
    put('money', q.valid_until, { key: 'q:' + q.id, id: q.id, quote: true, amount: q.total, currency: q.currency, locale: q.locale, number: q.number, who: q.contact_company || q.contact_name, href: `#/quote/${q.id}`, late: false, ended: q.valid_until < t });
  items.sort((a, b) => a.date.localeCompare(b.date) || (a.kind === 'meet' ? 0 : 1) - (b.kind === 'meet' ? 0 : 1) || (a.at || '').localeCompare(b.at || '') || (a.done ? 1 : 0) - (b.done ? 1 : 0));
  res.json({ today: t, from, to, current: now, timezone: bizTz(), items });
}));
};
