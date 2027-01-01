// Prospects: companies and people you have researched but not yet talked to. Outreach email, follow-ups, opt-out, and promotion to a lead.
// Part of server.js; shared names come in through ctx.
module.exports = ctx => {
const { S, actor, addDays, api, app, bad, cfg, clean, createDeal, db, esc, explainMailError, getCompany, getSettings, isoDate, logSentEmail, mailOk, nowSql, parseRecipients, scope, sendMail, setSetting, splitName, today, token, wrap } = ctx;
const STATUSES = ['new', 'contacted', 'replied', 'meeting', 'not_interested', 'do_not_contact'];
const LABEL = { new: 'New', contacted: 'Contacted', replied: 'Replied', meeting: 'Meeting', not_interested: 'Not interested', do_not_contact: 'Do not contact' };
const SCHEMA = { org_name: S.str(200), first_name: S.str(100), last_name: S.str(100), role: S.str(120), email: S.email, phone: S.str(60), website: S.str(300), city: S.str(100), country: S.str(60),
  sector: S.str(100), size_note: S.str(100), fit_reason: S.str(2000), source_url: S.str(500), notes: S.str(10000), status: S.enm(...STATUSES), next_follow_up: S.date(true), company_id: S.fk('companies', true) };
const norm = e => String(e || '').trim().toLowerCase();
const siteKey = w => String(w || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '');
const blocked = e => !!e && !!db.prepare('SELECT 1 FROM do_not_contact WHERE email=?').get(norm(e));
const byId = id => { const p = db.prepare('SELECT * FROM prospects WHERE id=?').get(id); if (!p) throw bad('Not found', 404); return p; };
const out = p => ({ ...p, who: [p.first_name, p.last_name].filter(Boolean).join(' '), overdue: !!p.next_follow_up && p.next_follow_up < today() && ['new', 'contacted'].includes(p.status), blocked: blocked(p.email) });
const duplicate = (p, selfId = 0) => {
  const e = norm(p.email), w = siteKey(p.website);
  if (e) { const r = db.prepare('SELECT id FROM prospects WHERE LOWER(email)=? AND id<>?').get(e, selfId); if (r) return r.id; }
  if (!e && w) {                       // the same site (any page, with or without www/https), not just any site whose address contains it
    const r = db.prepare("SELECT id, website FROM prospects WHERE email='' AND instr(LOWER(website), ?) > 0 AND id<>?").all(w, selfId).find(x => siteKey(x.website) === w);
    if (r) return r.id;
  }
  return 0;
};
function insert(body, co) {
  const d = clean(body, SCHEMA);
  if (!d.first_name && !d.last_name && body.name) Object.assign(d, splitName(String(body.name)));
  if (!(d.org_name || '').trim() && !d.first_name && !d.last_name) throw bad('Give the prospect a company or a name');
  d.company_id ??= co || getCompany().id; d.status ||= 'new'; d.unsub_token = token(18);
  if (blocked(d.email)) d.status = 'do_not_contact';
  const k = Object.keys(d); return db.prepare(`INSERT INTO prospects (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...Object.values(d)).lastInsertRowid;
}

api.get('/prospects', wrap((req, res) => {
  const q = `%${String(req.query.q || '').trim().replace(/[%_]/g, '')}%`, st = STATUSES.includes(req.query.status) ? req.query.status : null, co = scope(req);
  res.json(db.prepare(`SELECT * FROM prospects WHERE (? IS NULL OR company_id IS NULL OR company_id=?) AND (? IS NULL OR status=?) AND (?='%%' OR org_name LIKE ? OR first_name LIKE ? OR last_name LIKE ? OR email LIKE ? OR sector LIKE ? OR city LIKE ?)
    ORDER BY CASE WHEN next_follow_up<>'' THEN 0 ELSE 1 END, next_follow_up, id DESC LIMIT 5000`).all(co, co, st, st, q, q, q, q, q, q, q).map(out));
}));
api.get('/prospects/settings', wrap((req, res) => { const s = getSettings(); res.json({ booking_url: s.booking_url || '', outreach_subject: s.outreach_subject || DEFAULT_SUBJECT, outreach_body: s.outreach_body || DEFAULT_BODY, follow_up_days: +s.follow_up_days || 5 }); }));
api.put('/prospects/settings', wrap((req, res) => {
  const b = req.body || {}, url = String(b.booking_url || '').trim();
  if (url && !/^https:\/\/[^\s]+$/i.test(url)) throw bad('The booking link must start with https://');
  setSetting('booking_url', url); setSetting('outreach_subject', S.str(300)(b.outreach_subject)); setSetting('outreach_body', S.str(10000)(b.outreach_body)); setSetting('follow_up_days', S.int(1, 90)(b.follow_up_days ?? 5) ?? 5);
  res.json({ ok: true });
}));
api.get('/prospects/:id', wrap((req, res) => res.json(out(byId(req.params.id)))));
api.post('/prospects', wrap((req, res) => {
  const dup = duplicate(clean(req.body, SCHEMA)); if (dup) throw bad('That prospect is already on your list', 409);
  res.json({ id: insert(req.body, scope(req)) });
}));
api.put('/prospects/:id', wrap((req, res) => {
  const row = byId(req.params.id), d = clean(req.body, SCHEMA);
  if ('org_name' in d && !d.org_name && !(d.first_name ?? row.first_name) && !(d.last_name ?? row.last_name)) throw bad('Give the prospect a company or a name');
  if (d.status && d.status !== 'do_not_contact' && blocked(d.email ?? row.email)) throw bad('That email address has opted out; it cannot be contacted');
  if (d.status === 'do_not_contact' && (d.email ?? row.email)) db.prepare("INSERT OR IGNORE INTO do_not_contact (email,reason) VALUES (?,'Marked by you')").run(norm(d.email ?? row.email));
  d.updated_at = nowSql(); const k = Object.keys(d);
  db.prepare(`UPDATE prospects SET ${k.map(x => x + '=?').join(',')} WHERE id=?`).run(...Object.values(d), row.id); res.json({ ok: true });
}));
api.get('/prospects/:id/timeline', wrap((req, res) => res.json(db.prepare('SELECT id,type,text,date,by FROM activities WHERE prospect_id=? ORDER BY date DESC, id DESC LIMIT 500').all(byId(req.params.id).id))));
api.post('/prospects/:id/notes', wrap((req, res) => {
  const p = byId(req.params.id), text = S.str(5000)(req.body.text);
  if (!text) throw bad('Write a note first');
  db.prepare("INSERT INTO activities (prospect_id,type,text,date,by) VALUES (?,'note',?,?,?)").run(p.id, text, today(), actor.getStore()?.name || ''); res.json({ ok: true });
}));
api.delete('/prospects/:id', wrap((req, res) => { const p = byId(req.params.id); res.json({ ok: true, undo: ctx.trash('prospect', p.id, p.org_name || p.name || p.email, () => { db.prepare('DELETE FROM activities WHERE prospect_id=?').run(p.id); db.prepare('DELETE FROM prospects WHERE id=?').run(p.id); }) }); }));
// ---- outreach ----
const fill = (t, p, co, s) => String(t || '').replace(/\{(first_name|company|org|my_company|booking_link)\}/g, (_, k) => ({ first_name: p.first_name || 'there', company: p.org_name || '', org: p.org_name || '', my_company: co.from_name || co.name, booking_link: s.booking_url || '' }[k]));
const DEFAULT_SUBJECT = 'IT support for {company}', DEFAULT_BODY = "Hi {first_name},\n\nI'm an IT consultant working with small and mid-sized firms on Microsoft 365 and Google Workspace administration, security and day-to-day support. If {company} could use an extra pair of hands, I'd be glad to talk it through.\n\nIf it's easier, you can pick a time that suits you here: {booking_link}\n\nBest,\n{my_company}";
const unsubLink = p => `${cfg.BASE_URL}/unsubscribe/${p.unsub_token}`;
const footer = (p, co) => `\n\n--\n${co.from_name || co.name}${co.address ? '\n' + String(co.address).replace(/\r?\n/g, ', ') : ''}\nIf you would rather not hear from me again, click here and I won't write again: ${unsubLink(p)}`;
api.post('/prospects/:id/send', wrap(async (req, res) => {
  const p = byId(req.params.id), co = getCompany(p.company_id), s = getSettings();
  if (!p.email) throw bad('This prospect has no email address'); if (blocked(p.email) || p.status === 'do_not_contact') throw bad('This address has opted out and cannot be contacted');
  if (!mailOk(co.id)) throw bad('Email is not connected yet for this company. Connect it under Settings → Email & payments.');
  if (!String(co.address || '').trim()) throw bad('Add a postal address for this company first (Companies); outreach emails must include one.');
  const b = req.body || {}, subject = fill(b.subject || s.outreach_subject || DEFAULT_SUBJECT, p, co, s).slice(0, 300), bodyIn = fill(b.body || s.outreach_body || DEFAULT_BODY, p, co, s);
  if (/\{booking_link\}/.test(String(b.body || s.outreach_body || DEFAULT_BODY)) && !s.booking_url) throw bad('Add your booking link under Prospects → Settings, or remove {booking_link} from the message');
  const next = b.next_follow_up ? String(b.next_follow_up) : addDays(today(), +s.follow_up_days || 5);   // counted from today in the business timezone
  if (!isoDate(next)) throw bad('The follow-up date must be a real date (YYYY-MM-DD)');
  const text = bodyIn.trim() + footer(p, co);
  try { await sendMail({ copy: true, co, replyTo: co.reply_to || co.email || undefined, to: parseRecipients(p.email), subject, text, headers: { 'List-Unsubscribe': `<${unsubLink(p)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  db.prepare("UPDATE prospects SET status=CASE WHEN status='new' THEN 'contacted' ELSE status END, last_contacted=?, next_follow_up=?, emails_sent=emails_sent+1, updated_at=? WHERE id=?").run(today(), next, nowSql(), p.id);
  logSentEmail({ deal_id: p.deal_id || null, prospect_id: p.id, to: p.email, subject, text }); res.json({ ok: true, next_follow_up: next });
}));
api.post('/prospects/:id/promote', wrap((req, res) => {         // becomes a lead in the Leads pipeline; the prospect stays, linked to it
  const p = byId(req.params.id); if (p.deal_id) return res.json({ id: p.deal_id, existing: true });
  const id = createDeal({ title: p.org_name || p.who, lead_first_name: p.first_name, lead_last_name: p.last_name, lead_company: p.org_name, lead_email: p.email, lead_phone: p.phone, source: 'Outreach', notes: [p.fit_reason, p.website, p.source_url].filter(Boolean).join('\n'),
    stage: p.status === 'meeting' ? 'meeting' : p.status === 'contacted' ? 'contacted' : 'new', note: p.notes || '', company_id: p.company_id }, p.company_id);
  db.prepare("UPDATE prospects SET deal_id=?, status=CASE WHEN status IN ('new','contacted') THEN 'replied' ELSE status END, next_follow_up='', updated_at=? WHERE id=?").run(id, nowSql(), p.id);
  res.json({ id });
}));

// ---- the opt-out page recipients land on (public; the link is the proof) ----
const page = (msg, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribe</title><style>body{font:16px/1.55 -apple-system,Segoe UI,Roboto,sans-serif;max-width:460px;margin:12vh auto;padding:0 20px;color:#1c2330}button{font:inherit;padding:11px 22px;border:0;border-radius:8px;background:#3b6cf6;color:#fff;cursor:pointer}@media(prefers-color-scheme:dark){body{background:#14161a;color:#e6e9ef}}</style></head><body><p>${msg}</p>${extra}</body></html>`;
const byToken = t => { const p = String(t).length >= 10 && db.prepare('SELECT * FROM prospects WHERE unsub_token=?').get(String(t)); return p || null; };
const optOut = p => { db.transaction(() => { if (p.email) db.prepare("INSERT OR IGNORE INTO do_not_contact (email,reason) VALUES (?,'Unsubscribed')").run(norm(p.email)); db.prepare("UPDATE prospects SET status='do_not_contact', next_follow_up='', updated_at=? WHERE id=?").run(nowSql(), p.id); })(); };
app.get('/unsubscribe/:token', wrap((req, res) => { const p = byToken(req.params.token); if (!p) return res.status(404).send(page('This link is no longer valid.')); res.send(page(p.status === 'do_not_contact' ? 'You are already unsubscribed. You will not hear from us again.' : `Unsubscribe ${esc(p.email)} from further messages?`, p.status === 'do_not_contact' ? '' : '<form method="post"><button>Unsubscribe</button></form>')); }));
app.post('/unsubscribe/:token', express_urlencoded(), wrap((req, res) => { const p = byToken(req.params.token); if (!p) return res.status(404).send(page('This link is no longer valid.')); optOut(p); res.send(page('Done. You will not hear from us again.')); }));
function express_urlencoded() { return ctx.express.urlencoded({ extended: false, limit: '1kb' }); }

// the shared spreadsheet import (routes/tools.js) saves prospects through these
ctx.prospectDuplicate = d => duplicate(d); ctx.prospectInsert = (row, co) => insert(row, co);
Object.assign(ctx, { PROSPECT_STATUSES: STATUSES, PROSPECT_LABEL: LABEL });
};
