// Companies (the businesses you invoice from), logos, calendar feed
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  S, actor, api, app, bad, blank, cfg, clean, crypto, db, getSettings, mailers, setSetting, taskRows, token, wrap
} = ctx;
// ---------- companies (the businesses you invoice from) ----------
const { layoutClean, layoutOf } = require('../lib/invoicelayout'), { trimLogo } = require('../lib/trimlogo');
const COMPANY_SCHEMA = { invoice_layout: v => { if (blank(v)) return ''; let o; try { o = typeof v === 'string' ? JSON.parse(v) : v; } catch { throw bad('The layout could not be read'); } return JSON.stringify(layoutClean(o)); }, name: S.str(200, true), address: S.str(1000), email: S.email, tax_id: S.str(60), invoice_prefix: S.str(20), next_invoice_number: S.int(1, 1e9), default_terms_days: S.int(0, 365),
  us_tax_label: S.str(40), us_tax_rate: S.num(0, 100), gb_tax_label: S.str(40), gb_tax_rate: S.num(0, 100), bank_USD: S.str(2000), bank_GBP: S.str(2000), bank_EUR: S.str(2000), invoice_footer: S.str(2000),
  accent: v => { if (!hexOk(v)) throw bad('Invalid colour'); return v; }, email_subject: S.str(300), email_body: S.str(5000), reminder_subject: S.str(300), reminder_body: S.str(5000),
  quote_prefix: S.str(20), next_quote_number: S.int(1, 1e9), credit_prefix: S.str(20), next_credit_number: S.int(1, 1e9), number_digits: S.int(0, 12), from_name: S.str(100), reply_to: S.email, reminders_on: S.bool, remind_before: S.int(0, 60), upcoming_subject: S.str(300), upcoming_body: S.str(5000), payment_url: S.url, payment_label: S.str(40), late_fee_on: S.bool, email_html: S.bool, late_fee_days: S.int(0, 365), late_fee_percent: S.num(0, 100), late_fee_label: S.str(60), terms_text: S.str(5000), require_terms: S.bool, notify_paid: S.bool, receipts_on: S.bool, notify_viewed: S.bool,
  reminder_days: v => { const a = String(v).split(',').map(x => x.trim()).filter(Boolean); if (!a.length || a.length > 6 || a.some(x => !/^\d{1,3}$/.test(x))) throw bad('Reminder days must be numbers separated by commas, e.g. 3,10,20'); return [...new Set(a.map(Number))].sort((x, y) => x - y).join(','); } };
const hexOk = v => /^#[0-9a-fA-F]{6}$/.test(String(v));
const publicCompany = c => { const { logo, cal_token, ...rest } = c; return { ...rest, has_logo: !!logo }; };
api.get('/companies', wrap((req, res) => res.json(db.prepare('SELECT * FROM companies ORDER BY id').all().map(c => ({ ...publicCompany(c),
  mail: ctx.ownMail(c.id) ? 'own' : ctx.mailOk(c.id) ? 'shared' : 'none',            // for the Companies cards
  clients: db.prepare('SELECT COUNT(*) n FROM contacts WHERE company_id=?').get(c.id).n,
  prefix_clash: clashes(c) })))));        // shares an invoice or quote prefix with another company: the screen suggests one of its own
// each company numbers its invoices and quotes with its own prefix, so two companies can't both send INV-001001
const PREFIX = { invoice_prefix: ['invoice', 'INV-'], quote_prefix: ['quote', 'Q-'] };
const norm = p => String(p ?? '').trim().toLowerCase();
const prefixUser = (field, prefix, exceptId) => db.prepare(`SELECT id, name FROM companies WHERE id<>? AND lower(trim(COALESCE(NULLIF(${field},''), ?)))=?`).get(exceptId || 0, PREFIX[field][1], norm(prefix || PREFIX[field][1]));
function suggestPrefix(name, field, exceptId) {             // the company's initials: "Box To Box" → BTB-, then BTB2-, BTB3- … until free
  const words = String(name || '').replace(/\.[a-z]{2,}$/i, '').split(/[^A-Za-z0-9]+|(?=[A-Z][a-z])/).filter(Boolean);
  let base = (words.length > 1 ? words.map(w => w[0]).join('') : (words[0] || 'CO').slice(0, 3)).toUpperCase().slice(0, 4) || 'CO';
  if (field === 'quote_prefix') base = 'Q' + base;
  for (let i = 1; i < 100; i++) { const p = base + (i > 1 ? i : '') + '-'; if (!prefixUser(field, p, exceptId)) return p; }
  return base + Date.now().toString(36).slice(-3).toUpperCase() + '-';
}
const clashes = c => Object.keys(PREFIX).map(f => { const o = prefixUser(f, c[f], c.id); return o ? { field: f, kind: PREFIX[f][0], prefix: c[f] || PREFIX[f][1], with: o.name, suggest: suggestPrefix(c.name, f, c.id) } : null; }).filter(Boolean);
api.post('/companies', wrap((req, res) => {
  if (!String(req.body.name || '').trim()) throw bad('Company name required');
  const d = clean(req.body, COMPANY_SCHEMA), changed = [];
  for (const f of Object.keys(PREFIX)) if (prefixUser(f, d[f], 0)) { const was = d[f] || PREFIX[f][1]; d[f] = suggestPrefix(d.name, f, 0); changed.push({ kind: PREFIX[f][0], was, now: d[f] }); }   // a new company never shares a prefix
  for (const n of ['next_invoice_number', 'next_quote_number', 'next_credit_number']) if (!d[n]) d[n] = 1;   // said here too: databases made earlier still have 1001 as the column's own default
  const k = Object.keys(d);
  res.json({ id: db.prepare(`INSERT INTO companies (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...Object.values(d)).lastInsertRowid, prefixes_changed: changed });
}));
api.put('/companies/:id', wrap((req, res) => {
  if (!db.prepare('SELECT 1 FROM companies WHERE id=?').get(+req.params.id)) throw bad('Not found', 404);
  const d = clean(req.body, COMPANY_SCHEMA), k = Object.keys(d), cur = db.prepare('SELECT * FROM companies WHERE id=?').get(+req.params.id);
  for (const f of Object.keys(PREFIX)) if (f in d && norm(d[f] || PREFIX[f][1]) !== norm(cur[f] || PREFIX[f][1])) {      // a prefix you change must be one no other company uses (a shared one you already had stays until you change it; sent invoices keep their numbers)
    const o = prefixUser(f, d[f], cur.id); if (o) throw bad(`${o.name} already numbers its ${PREFIX[f][0]}s with ${d[f] || PREFIX[f][1]}. Try ${suggestPrefix(d.name || cur.name, f, cur.id)}`);
  }
  if (k.length) db.prepare(`UPDATE companies SET ${k.map(x => x + '=?').join(',')} WHERE id=?`).run(...Object.values(d), req.params.id);
  res.json({ ok: true });
}));
api.delete('/companies/:id', wrap((req, res) => {
  const id = +req.params.id;
  if (!db.prepare('SELECT 1 FROM companies WHERE id=?').get(id)) throw bad('Not found', 404);
  if (db.prepare('SELECT COUNT(*) n FROM companies').get().n < 2) throw bad('You need at least one company');
  if (['invoices', 'contacts', 'expenses', 'quotes'].some(t => db.prepare(`SELECT 1 FROM ${t} WHERE company_id=?`).get(id))) throw bad('This company has clients, invoices, quotes or expenses — move or remove them first');
  db.prepare('DELETE FROM companies WHERE id=?').run(id); db.prepare("DELETE FROM settings WHERE key LIKE ? ESCAPE '\\'").run(`mc${id}\\_%`); mailers.clear(); res.json({ ok: true });
}));
// logos uploaded before margins were trimmed: once
if (!getSettings().logos_trimmed) {
  for (const c of db.prepare('SELECT id, logo FROM companies WHERE logo IS NOT NULL').all()) { const t = trimLogo(c.logo); if (t !== c.logo) db.prepare('UPDATE companies SET logo=?, logo_v=? WHERE id=?').run(t, Date.now(), c.id); }
  setSetting('logos_trimmed', '1');
}
api.put('/companies/:id/logo', wrap((req, res) => {
  const m = String(req.body.data_url || '').match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw bad('Logo must be a PNG or JPEG');
  const buf = Buffer.from(m[2], 'base64');
  const okMagic = m[1] === 'image/png' ? buf.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) : buf.slice(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (!okMagic) throw bad('File is not a valid image');
  if (buf.length > 1.5e6) throw bad('Logo is too large (max 1.5 MB)');
  db.prepare('UPDATE companies SET logo=?, logo_mime=?, logo_v=? WHERE id=?').run(trimLogo(buf), m[1], Date.now(), req.params.id);
  res.json({ ok: true });
}));
api.delete('/companies/:id/logo', wrap((req, res) => { db.prepare('UPDATE companies SET logo=NULL, logo_mime=NULL, logo_v=? WHERE id=?').run(Date.now(), req.params.id); res.json({ ok: true }); }));
app.get('/logo/:id', (req, res) => {          // public: the logo appears on client-facing invoice pages
  const c = db.prepare('SELECT logo, logo_mime FROM companies WHERE id=?').get(req.params.id);
  if (!c || !c.logo) return res.status(404).end();
  res.set({ 'Content-Type': c.logo_mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(c.logo);
});

// ---------- calendar feed: a private .ics link you subscribe to in Google, Apple or Outlook ----------
const icsEsc = t => String(t ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsFold = l => { const out = []; let b = Buffer.from(l); while (b.length > 74) { let n = 74; while ((b[n] & 0xC0) === 0x80) n--; out.push(b.subarray(0, n).toString()); b = Buffer.concat([Buffer.from(' '), b.subarray(n)]); } out.push(b.toString()); return out.join('\r\n'); };
const icsDay = d => String(d).replace(/-/g, '');
const calOn = () => getSettings().cal_on === '1' && !!getSettings().cal_token;
function buildIcs(co = null) {      // co: a company id, or null for everything
  const ev = [], stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const add = (uid, date, summary, desc, path) => { if (!/^\d{4}-\d\d-\d\d$/.test(date || '')) return; const next = new Date(date + 'T00:00:00Z'); next.setUTCDate(next.getUTCDate() + 1);
    ev.push(['BEGIN:VEVENT', `UID:${uid}@crm`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${icsDay(date)}`, `DTEND;VALUE=DATE:${icsDay(next.toISOString().slice(0, 10))}`, `SUMMARY:${icsEsc(summary)}`, desc ? `DESCRIPTION:${icsEsc(desc)}` : '', `URL:${cfg.BASE_URL}/#${path}`, 'TRANSP:TRANSPARENT', 'END:VEVENT'].filter(Boolean)); };
  for (const r of taskRows(co, 'open', 1000)) add(`task-${r.id}`, r.due_date, `Follow up: ${ctx.RT.first(r.text).slice(0, 80)}`, `${r.about}\n\n${ctx.RT.plain(r.text)}`, r.href.replace(/^#/, ''));
  for (const d of db.prepare("SELECT id,title,next_step,next_step_date FROM deals WHERE stage IN ('new','contacted','meeting','proposal') AND next_step_date<>'' AND (? IS NULL OR company_id=?)").all(co, co)) add(`deal-${d.id}`, d.next_step_date, `Lead: ${d.next_step || d.title}`, d.title, `/deal/${d.id}`);
  for (const i of db.prepare("SELECT i.id,i.number,i.due_date,c.name,c.company FROM invoices i JOIN contacts c ON c.id=i.contact_id WHERE i.status='sent' AND i.due_date<>'' AND (? IS NULL OR i.company_id=?)").all(co, co)) add(`inv-${i.id}`, i.due_date, `Invoice ${i.number} due: ${i.company || i.name}`, '', `/invoice/${i.id}`);
  for (const q of db.prepare("SELECT q.id,q.number,q.valid_until,c.name,c.company FROM quotes q JOIN contacts c ON c.id=q.contact_id WHERE q.status='sent' AND q.valid_until<>'' AND (? IS NULL OR q.company_id=?)").all(co, co)) add(`quote-${q.id}`, q.valid_until, `Quote ${q.number} expires: ${q.company || q.name}`, '', `/quote/${q.id}`);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CRM//Follow-ups//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${co ? icsEsc((db.prepare('SELECT name FROM companies WHERE id=?').get(co) || {}).name || 'CRM') : 'CRM'} follow-ups`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H', ...ev.flat(), 'END:VCALENDAR'].map(icsFold).join('\r\n') + '\r\n';
}
const tokEq = (a, b) => a.length > 0 && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
app.get('/calendar/:t.ics', (req, res) => {
  const t = String(req.params.t || ''); let scope;
  if (calOn() && tokEq(t, String(getSettings().cal_token))) scope = null;
  else { const c = db.prepare("SELECT id, cal_token FROM companies WHERE cal_token<>''").all().find(c => tokEq(t, c.cal_token)); if (!c) return res.status(404).send('Not found'); scope = c.id; }
  res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=300', 'X-Robots-Tag': 'noindex' }).send(buildIcs(scope));
});
const calUrl = t => `${cfg.BASE_URL}/calendar/${t}.ics`;
api.get('/calendar/links', wrap((req, res) => {
  if (!actor.getStore()?.is_admin) throw bad('Admin only', 403);
  res.json({ all: calOn() ? calUrl(getSettings().cal_token) : '', companies: db.prepare('SELECT id,name,cal_token FROM companies ORDER BY id').all().map(c => ({ id: c.id, name: c.name, url: c.cal_token ? calUrl(c.cal_token) : '' })) });
}));
api.post('/calendar/set', wrap((req, res) => {        // { company_id | 'all', on?, renew? }
  if (!actor.getStore()?.is_admin) throw bad('Admin only', 403);
  const all = req.body.company_id === 'all', on = req.body.on === undefined ? undefined : !!S.bool(req.body.on);
  if (all) {
    if (on === false) setSetting('cal_on', '0'); else { setSetting('cal_on', '1'); if (!getSettings().cal_token || req.body.renew) setSetting('cal_token', token(24)); }
    return res.json({ url: calOn() ? calUrl(getSettings().cal_token) : '' });
  }
  const c = db.prepare('SELECT id FROM companies WHERE id=?').get(+req.body.company_id); if (!c) throw bad('Company not found', 404);
  if (on === false) db.prepare("UPDATE companies SET cal_token='' WHERE id=?").run(c.id);
  else db.prepare('UPDATE companies SET cal_token=? WHERE id=? AND (cal_token=\'\' OR ?)').run(token(24), c.id, req.body.renew ? 1 : 0);
  const t = db.prepare('SELECT cal_token FROM companies WHERE id=?').get(c.id).cal_token; res.json({ url: t ? calUrl(t) : '' });
}));

Object.assign(ctx, {
  hexOk, layoutClean, layoutOf
});
};
