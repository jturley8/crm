// Leads and deals, and the public website enquiry form
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  CURRENCIES, S, SECRET_KEY, actor, addDays, api, app, applyCountryDefaults, bad, cfg, clean, cleanPoints, contactParts, crypto, db, esc,
  explainMailError, express, fmtPhone, getCompany, getSettings, linkOrganization, mailOk, namePartsOf, notesFor, notifyOwner, nowSql, pageCss, pointsOf,
  savePoints, scope, sendMail, splitName, today, vcardOf, wrap
} = ctx;
// ---------- leads & deals ----------
const STAGES = ['new', 'contacted', 'meeting', 'proposal', 'won', 'lost'], OPEN_STAGES = STAGES.slice(0, 4);
const STAGE_LABEL = { new: 'New', contacted: 'Contacted', meeting: 'Meeting', proposal: 'Proposal', won: 'Won', lost: 'Lost' };
const STAGE_PROB = { new: 0.1, contacted: 0.2, meeting: 0.4, proposal: 0.6 };      // rough odds, only used for the weighted forecast
const DEAL_SCHEMA = { title: S.str(200), stage: S.enm(...STAGES), contact_id: S.fk('contacts', true), organization_id: S.fk('organizations', true),
  lead_name: S.str(200), lead_first_name: S.str(100), lead_last_name: S.str(100), lead_email: S.email, lead_phone: S.str(60), email_label: S.str(30), phone_label: S.str(30), lead_company: S.str(200), value: S.int(0, 1e12), currency: S.enm(...CURRENCIES),
  source: S.str(60), expected_close: S.date(true), next_step: S.str(300), next_step_date: S.date(true), lost_reason: S.str(200), notes: S.str(10000), company_id: S.fk('companies', true), tags: S.tags, custom: S.custom };
const DEAL_SQL = `SELECT d.*, c.name AS contact_name, c.first_name AS contact_first, c.last_name AS contact_last, c.email AS contact_email, c.phone AS contact_phone, o.name AS org_name, q.number AS quote_number, q.status AS quote_status, p.name AS project_name
  FROM deals d LEFT JOIN contacts c ON c.id=d.contact_id LEFT JOIN organizations o ON o.id=d.organization_id LEFT JOIN quotes q ON q.id=d.quote_id LEFT JOIN projects p ON p.id=d.project_id`;
const dealOut = d => { const open = OPEN_STAGES.includes(d.stage), t = today(); return { ...d, open, who: d.contact_name || d.lead_name || '', first_name: d.contact_first || d.lead_first_name || String(d.contact_name || d.lead_name || '').trim().split(/\s+/)[0] || '', last_name: d.contact_first || d.contact_last ? d.contact_last || '' : d.lead_last_name || '', org: d.org_name || d.lead_company || '', email: d.contact_email || d.lead_email || '', phone: d.contact_phone || d.lead_phone || '',
  days_in_stage: Math.max(0, Math.floor((Date.parse(t) - Date.parse(String(d.stage_at || d.created_at || t).slice(0, 10))) / 864e5)),
  overdue: open && !!d.next_step_date && d.next_step_date < t, no_next: open && !d.next_step && !d.next_step_date }; };
const dealScope = '(? IS NULL OR d.company_id IS NULL OR d.company_id=?)';
const sysNote = (dealId, text) => db.prepare("INSERT INTO activities (deal_id,type,text,date,by) VALUES (?,'system',?,?,?)").run(dealId, text, today(), actor.getStore()?.name || '');
function dealPos(stage, beforeId, selfId) {
  const rows = db.prepare('SELECT id,pos FROM deals WHERE stage=? AND id<>? ORDER BY pos,id').all(stage, selfId || 0);
  const i = beforeId ? rows.findIndex(r => r.id === +beforeId) : -1;
  if (i >= 0) return ((i > 0 ? rows[i - 1].pos : rows[i].pos - 2) + rows[i].pos) / 2;
  return rows.length ? rows[rows.length - 1].pos + 1 : 1;
}
function insertRow(table, d) { const k = Object.keys(d); return db.prepare(`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...Object.values(d)).lastInsertRowid; }
function ensureContact(deal, status = 'lead') {       // a lead becomes a real person (and organization) the first time it is needed; an existing person with the same email is reused
  let cid = deal.contact_id && db.prepare('SELECT id FROM contacts WHERE id=?').get(deal.contact_id)?.id;
  let made = false;
  if (!cid) {
    const email = String(deal.lead_email || '').trim().toLowerCase(), ex = email && db.prepare('SELECT id FROM contacts WHERE LOWER(email)=?').get(email);
    if (ex) cid = ex.id;
    else {
      const name = String([deal.lead_first_name, deal.lead_last_name].filter(Boolean).join(' ') || deal.lead_name || deal.lead_company || deal.title || 'Unnamed lead').trim();
      const d = { name, company: deal.lead_company || '', email: deal.lead_email || '', phone: deal.lead_phone || '', status, company_id: deal.company_id || getCompany().id, currency: deal.currency, tags: deal.tags || '', custom: deal.custom || '{}' };
      if (deal.lead_first_name || deal.lead_last_name) Object.assign(d, { first_name: deal.lead_first_name || '', last_name: deal.lead_last_name || '' });
      else if (deal.lead_name) Object.assign(d, splitName(name));
      contactParts(d); applyCountryDefaults(d); linkOrganization(d);
      cid = insertRow('contacts', d); made = true;
      const dp = pointsOf('deal', deal.id); if (dp.length) savePoints('contact', cid, dp);          // extra emails and phones come along
    }
  }
  const c = db.prepare('SELECT organization_id FROM contacts WHERE id=?').get(cid);
  db.prepare('UPDATE deals SET contact_id=?, organization_id=COALESCE(?, organization_id) WHERE id=?').run(cid, c.organization_id, deal.id);
  if (made) sysNote(deal.id, 'Added to your contacts');
  return { contact_id: cid, organization_id: c.organization_id };
}
function moveDeal(row, stage, opts = {}) {
  if (!STAGES.includes(stage)) throw bad('Unknown stage');
  const changed = stage !== row.stage, closed = !OPEN_STAGES.includes(stage), sets = { updated_at: nowSql() };
  if (changed || opts.before_id) { sets.stage = stage; sets.pos = dealPos(stage, opts.before_id, row.id); }
  if (changed) { sets.stage_at = nowSql(); sets.closed_at = closed ? nowSql() : ''; }
  const reason = stage === 'lost' ? S.str(200)(opts.lost_reason ?? (changed ? '' : row.lost_reason)) : '';
  if (changed || stage === 'lost') sets.lost_reason = reason;
  db.transaction(() => {
    db.prepare(`UPDATE deals SET ${Object.keys(sets).map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(sets), row.id);
    if (!changed) return;
    sysNote(row.id, `Moved from ${STAGE_LABEL[row.stage]} to ${STAGE_LABEL[stage]}${reason ? ' — ' + reason : ''}`);
    if (stage === 'won') { const r = ensureContact({ ...row, stage }); db.prepare("UPDATE contacts SET status='client' WHERE id=? AND status='lead'").run(r.contact_id); }
  })();
}
const dealById = id => { const d = db.prepare(`${DEAL_SQL} WHERE d.id=?`).get(id); if (!d) throw bad('Not found', 404); return d; };
api.get('/deals/badge', wrap((req, res) => res.json({ new: db.prepare(`SELECT COUNT(*) n FROM deals d WHERE d.seen=0 AND d.stage='new' AND ${dealScope}`).get(scope(req), scope(req)).n })));
api.get('/deals', wrap((req, res) => {
  const co = scope(req), like = `%${String(req.query.q || '').trim().replace(/[%_]/g, '')}%`, st = STAGES.includes(req.query.stage) ? req.query.stage : null;
  res.json(db.prepare(`${DEAL_SQL} WHERE ${dealScope} AND (? IS NULL OR d.stage=?) AND (?='%%' OR d.title LIKE ? OR d.lead_name LIKE ? OR d.lead_company LIKE ? OR d.lead_email LIKE ? OR c.name LIKE ? OR o.name LIKE ?) ORDER BY d.pos, d.id LIMIT 2000`)
    .all(co, co, st, st, like, like, like, like, like, like, like).map(dealOut));
}));
api.get('/deals/:id', wrap((req, res) => {
  const d = dealById(req.params.id);
  if (!d.seen) db.prepare('UPDATE deals SET seen=1 WHERE id=?').run(d.id);
  const out = dealOut(d); out.activities = notesFor('a.deal_id=?', d.id);
  out.points = d.contact_id ? pointsOf('contact', d.contact_id) : pointsOf('deal', d.id);
  res.json(out);
}));
const checkDealLinks = d => {
  if (d.contact_id && d.organization_id) { const c = db.prepare('SELECT organization_id FROM contacts WHERE id=?').get(d.contact_id); if (c.organization_id && c.organization_id !== d.organization_id) d.organization_id = c.organization_id; }
};
function createDeal(body, co) {
  const d = clean(body, DEAL_SCHEMA), stage = d.stage || 'new';
  if ('lead_phone' in d) d.lead_phone = fmtPhone(d.lead_phone);
  delete d.stage;
  if (d.contact_id) {
    const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(d.contact_id);
    if (!d.lead_name && !d.lead_first_name && !d.lead_last_name) { d.lead_first_name = c.first_name || ''; d.lead_last_name = c.last_name || ''; d.lead_name = c.name; }
    d.lead_email ||= c.email; d.lead_phone ||= c.phone; d.lead_company ||= c.company; d.organization_id ??= c.organization_id; d.currency ??= c.currency;
  }
  namePartsOf(d, {}, 'lead_first_name', 'lead_last_name', 'lead_name');
  checkDealLinks(d);
  const who = d.lead_company || d.lead_name || '';
  if (!(d.title || '').trim()) { if (!who) throw bad('Give the lead a name, a company or a title'); d.title = who.slice(0, 200); }
  d.title = d.title.trim();
  d.currency ??= getSettings().base_currency; d.company_id ??= co || getCompany().id;
  Object.assign(d, { pos: dealPos(stage, null, 0), stage, seen: 1, closed_at: OPEN_STAGES.includes(stage) ? '' : nowSql() });
  const first = String(body.note || '').trim().slice(0, 10000);
  const id = db.transaction(() => {
    const id = insertRow('deals', d);
    if (!d.contact_id && body.points !== undefined) savePoints('deal', id, cleanPoints(body.points));
    sysNote(id, `Lead added${d.source ? ' (' + d.source + ')' : ''}`);
    if (first) db.prepare("INSERT INTO activities (deal_id,type,text,date,by) VALUES (?,'note',?,?,?)").run(id, first, today(), actor.getStore()?.name || '');
    if (stage === 'won') { const r = ensureContact({ ...d, id }); db.prepare("UPDATE contacts SET status='client' WHERE id=? AND status='lead'").run(r.contact_id); }
    return id;
  })();
  return id;
}
api.post('/deals', wrap((req, res) => res.json({ id: createDeal(req.body, scope(req)) })));
api.put('/deals/:id', wrap((req, res) => {
  const row = dealById(req.params.id), d = clean(req.body, DEAL_SCHEMA), stage = d.stage;
  if ('lead_phone' in d) d.lead_phone = fmtPhone(d.lead_phone);
  delete d.stage;
  if ('title' in d) { d.title = (d.title || '').trim(); if (!d.title) throw bad('A lead needs a title'); }
  checkDealLinks({ ...row, ...d, ...(d.contact_id ? {} : {}) });
  if (d.contact_id && !('organization_id' in d)) d.organization_id = db.prepare('SELECT organization_id FROM contacts WHERE id=?').get(d.contact_id).organization_id;
  namePartsOf(d, row, 'lead_first_name', 'lead_last_name', 'lead_name');
  d.updated_at = nowSql();
  db.transaction(() => {
    const k = Object.keys(d); db.prepare(`UPDATE deals SET ${k.map(x => x + '=?').join(',')} WHERE id=?`).run(...Object.values(d), row.id);
    if (!row.contact_id && req.body.points !== undefined) savePoints('deal', row.id, cleanPoints(req.body.points));
    if (stage && stage !== row.stage) moveDeal({ ...row, ...d }, stage, { lost_reason: d.lost_reason });
  })();
  res.json({ ok: true });
}));
const dealCard = id => {          // a lead that is already a person shares that person's card; otherwise the lead's own details
  const d = dealById(id); if (d.contact_id) { const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(d.contact_id); return { name: c.name, card: vcardOf(c), co: c.company_id, id: c.id }; }
  const name = [d.lead_first_name, d.lead_last_name].filter(Boolean).join(' ') || d.lead_name || d.lead_company || d.title;
  return { name, co: d.company_id, card: vcardOf({ id: d.id, name, first_name: d.lead_first_name, last_name: d.lead_last_name, company: d.lead_company, email: d.lead_email, phone: d.lead_phone, notes: d.notes }, pointsOf('deal', d.id), 'crm-lead-') };
};
api.get('/deals/:id/vcard.vcf', wrap((req, res) => { const x = dealCard(req.params.id); res.set({ 'Content-Type': 'text/vcard; charset=utf-8', 'Content-Disposition': `attachment; filename="${x.name.replace(/[^\w.-]+/g, '_')}.vcf"` }); res.send(x.card + '\r\n'); }));
api.post('/deals/:id/vcard/email', wrap(async (req, res) => {
  const x = dealCard(req.params.id), co = getCompany(x.co);
  if (!mailOk(co.id)) throw bad('Email is not connected yet for this company. Connect it under Settings → Email & payments.');
  const to = ctx.parseRecipients(req.body.to), note = String(req.body.message || '').slice(0, 2000).trim(), subject = `Contact details: ${x.name}`;
  const text = `${note ? note + '\n\n' : ''}The contact card for ${x.name} is attached. Open it to add them to your address book.\n\n${co.name}`;
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to, subject, text, attachments: [{ filename: `${x.name.replace(/[^\w.-]+/g, '_')}.vcf`, content: x.card, contentType: 'text/vcard; charset=utf-8' }] }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  ctx.logSentEmail({ contact_id: x.id || null, deal_id: x.id ? null : +req.params.id, to, subject, text, attach: `${x.name}.vcf` }); res.json({ ok: true });
}));
api.post('/deals/:id/stage', wrap((req, res) => { moveDeal(dealById(req.params.id), String(req.body.stage), { lost_reason: req.body.lost_reason, before_id: req.body.before_id }); res.json({ ok: true }); }));
api.post('/deals/:id/convert', wrap((req, res) => res.json(ensureContact(dealById(req.params.id)))));
api.post('/deals/:id/project', wrap((req, res) => {
  const row = dealById(req.params.id);
  if (row.project_id) return res.json({ id: row.project_id });
  const out = db.transaction(() => {
    const r = ensureContact(row), c = db.prepare('SELECT rate FROM contacts WHERE id=?').get(r.contact_id);
    const pid = insertRow('projects', { contact_id: r.contact_id, name: row.title.slice(0, 200), status: 'active', rate: c.rate || 0, budget: row.value || 0, notes: '' });
    db.prepare('UPDATE deals SET project_id=? WHERE id=?').run(pid, row.id);
    sysNote(row.id, 'Project started');
    if (OPEN_STAGES.includes(row.stage)) moveDeal({ ...row, contact_id: r.contact_id }, 'won');
    return pid;
  })();
  res.json({ id: out });
}));
api.delete('/deals/:id', wrap((req, res) => {
  const row = dealById(req.params.id);
  res.json({ ok: true, undo: ctx.trash('lead', row.id, row.title, () => { db.prepare('DELETE FROM activities WHERE deal_id=?').run(row.id); db.prepare('DELETE FROM deals WHERE id=?').run(row.id); }) });
}));
function linkDealQuote(dealId, quoteId) {      // a quote made from a lead is attached to it and moves it to Proposal
  const row = dealId && db.prepare('SELECT * FROM deals WHERE id=?').get(+dealId); if (!row) return;
  const q = db.prepare('SELECT number FROM quotes WHERE id=?').get(quoteId);
  db.prepare('UPDATE deals SET quote_id=?, updated_at=? WHERE id=?').run(quoteId, nowSql(), row.id);
  sysNote(row.id, `Quote ${q.number} created`);
  if (['new', 'contacted', 'meeting'].includes(row.stage)) moveDeal({ ...row, quote_id: quoteId }, 'proposal');
}
function dealQuoteEvent(quoteId, status) {     // an accepted quote wins its lead; a declined one is noted so you can follow up
  for (const row of db.prepare('SELECT * FROM deals WHERE quote_id=?').all(quoteId)) {
    if (status === 'accepted') { sysNote(row.id, 'Client accepted the quote'); if (OPEN_STAGES.includes(row.stage)) moveDeal(row, 'won'); }
    else if (status === 'declined') sysNote(row.id, 'Client declined the quote');
  }
}
function dealSummary(co) {
  const all = db.prepare(`SELECT d.* FROM deals d WHERE ${dealScope}`).all(co, co), t = today(), month = t.slice(0, 7);
  const open = all.filter(d => OPEN_STAGES.includes(d.stage)), sum = (arr, f = d => d.value) => { const o = {}; for (const d of arr) o[d.currency] = (o[d.currency] || 0) + f(d); return o; };
  return { open: open.length, open_value: sum(open), weighted: sum(open, d => Math.round(d.value * STAGE_PROB[d.stage])), new_unseen: all.filter(d => !d.seen && d.stage === 'new').length,
    overdue: open.filter(d => d.next_step_date && d.next_step_date < t).length, no_next_step: open.filter(d => !d.next_step && !d.next_step_date).length,
    won_this_month: sum(all.filter(d => d.stage === 'won' && String(d.closed_at).slice(0, 7) === month)) };
}
api.get('/reports/pipeline', wrap((req, res) => {
  const co = scope(req), t = today(), since = addDays(t, -365);
  const all = db.prepare(`SELECT d.* FROM deals d WHERE ${dealScope}`).all(co, co), sum = (arr, f = d => d.value) => { const o = {}; for (const d of arr) o[d.currency] = (o[d.currency] || 0) + f(d); return o; };
  const open = all.filter(d => OPEN_STAGES.includes(d.stage));
  const closed = all.filter(d => !OPEN_STAGES.includes(d.stage) && String(d.closed_at).slice(0, 10) >= since), won = closed.filter(d => d.stage === 'won'), lost = closed.filter(d => d.stage === 'lost');
  const days = won.map(d => Math.max(0, Math.round((Date.parse(String(d.closed_at).slice(0, 10)) - Date.parse(String(d.created_at).slice(0, 10))) / 864e5)));
  const recent = all.filter(d => String(d.created_at).slice(0, 10) >= since), bySrc = {};
  for (const d of recent) { const s = d.source || 'Unknown', r = bySrc[s] ??= { source: s, leads: 0, won: 0, lost: 0, open: 0, won_value: {} }; r.leads++; if (d.stage === 'won') { r.won++; r.won_value[d.currency] = (r.won_value[d.currency] || 0) + d.value; } else if (d.stage === 'lost') r.lost++; else r.open++; }
  const reasons = {}; for (const d of lost) { const k = d.lost_reason || 'No reason given'; reasons[k] = (reasons[k] || 0) + 1; }
  const months = Array.from({ length: 12 }, (_, i) => { const dt = new Date(t + 'T00:00:00Z'); dt.setUTCMonth(dt.getUTCMonth() - (11 - i), 1); return { month: dt.toISOString().slice(0, 7), leads: 0, won: 0 }; });
  for (const d of recent) { const m = months.find(m => m.month === String(d.created_at).slice(0, 7)); if (m) m.leads++; }
  for (const d of won) { const m = months.find(m => m.month === String(d.closed_at).slice(0, 7)); if (m) m.won++; }
  // forecast: open leads by expected close month (next 6 months, plus overdue and no date), weighted by stage odds
  const fm = Array.from({ length: 6 }, (_, i) => { const dt = new Date(t.slice(0, 7) + '-01T00:00:00Z'); dt.setUTCMonth(dt.getUTCMonth() + i); return dt.toISOString().slice(0, 7); });
  const fc = [{ key: 'overdue', label: 'Past their close date' }, ...fm.map(m => ({ key: m, label: m })), { key: 'later', label: 'Later' }, { key: 'none', label: 'No close date' }].map(x => ({ ...x, count: 0, value: {}, weighted: {} }));
  for (const d of open) { const ec = String(d.expected_close || ''), k = !ec ? 'none' : ec < t ? 'overdue' : fm.includes(ec.slice(0, 7)) ? ec.slice(0, 7) : 'later', b = fc.find(x => x.key === k); b.count++; b.value[d.currency] = (b.value[d.currency] || 0) + d.value; b.weighted[d.currency] = (b.weighted[d.currency] || 0) + Math.round(d.value * STAGE_PROB[d.stage]); }
  // stalled: open leads with no note, email or stage change for 14 days
  const lastTouch = db.prepare("SELECT MAX(date) d FROM activities WHERE deal_id=? AND type<>'system'");
  const stalled = open.map(d => { const a = lastTouch.get(d.id).d || '', u = String(d.updated_at || d.created_at || '').slice(0, 10), last = [a, u].sort().pop(); return { id: d.id, title: d.title, stage: d.stage, stage_label: STAGE_LABEL[d.stage], value: d.value, currency: d.currency, last, days: last ? Math.round((Date.parse(t) - Date.parse(last)) / 864e5) : null }; })
    .filter(x => x.days === null || x.days >= 14).sort((a, b) => (b.days ?? 1e9) - (a.days ?? 1e9)).slice(0, 25);
  res.json({ funnel: OPEN_STAGES.map(s => ({ stage: s, label: STAGE_LABEL[s], count: open.filter(d => d.stage === s).length, value: sum(open.filter(d => d.stage === s)) })),
    open_count: open.length, open_value: sum(open), weighted: sum(open, d => Math.round(d.value * STAGE_PROB[d.stage])),
    won: won.length, lost: lost.length, win_rate: won.length + lost.length ? won.length / (won.length + lost.length) : null, won_value: sum(won), avg_days_to_win: days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null,
    by_source: Object.values(bySrc).sort((a, b) => b.leads - a.leads), forecast: fc.filter(x => x.count || fm.includes(x.key)), stalled, lost_reasons: Object.entries(reasons).map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n), months });
}));

// ---------- public enquiry form: new leads from your website ----------
const enqSecret = () => crypto.createHash('sha256').update('enquiry:').update(Buffer.isBuffer(SECRET_KEY) ? SECRET_KEY : String(SECRET_KEY)).digest();
const enqToken = () => { const ts = Date.now(); return ts + '.' + crypto.createHmac('sha256', enqSecret()).update(String(ts)).digest('base64url').slice(0, 24); };
const enqTokenAge = t => { const [ts, sig] = String(t || '').split('.'); if (!/^\d{10,14}$/.test(ts || '') || !sig) return null; const ok = crypto.createHmac('sha256', enqSecret()).update(ts).digest('base64url').slice(0, 24); return ok.length === sig.length && crypto.timingSafeEqual(Buffer.from(ok), Buffer.from(sig)) ? Date.now() - +ts : null; };
const enqHits = new Map();
const enqLimited = ip => { const now = Date.now(), mine = (enqHits.get(ip) || []).filter(t => now - t < 3600e3); if (enqHits.size > 5000) for (const [k, v] of enqHits) if (!v.some(t => now - t < 3600e3)) enqHits.delete(k); const total = [...enqHits.values()].reduce((n, v) => n + v.filter(t => now - t < 3600e3).length, 0); if (mine.length >= 5 || total >= 100) { enqHits.set(ip, mine); return true; } mine.push(now); enqHits.set(ip, mine); return false; };
const ENQ_HEARD = ['', 'Search engine', 'Referral', 'LinkedIn', 'Social media', 'Event', 'Other'];
const enqCompany = id => { const co = db.prepare('SELECT * FROM companies WHERE id=?').get(+id); return co || getCompany(); };
function renderEnquiry(co, o = {}) {
  const s = getSettings(), acc = ctx.hexOk(co.accent) ? co.accent : '#3b6cf6', v = o.values || {}, title = s.enquiry_title || 'Get in touch', intro = s.enquiry_intro || "Tell us a little about what you need and we'll reply soon.";
  const css = `${pageCss(acc)}body{background:#f3f5f8}.sheet{max-width:560px;padding:32px}h1{font-size:26px}.lead{color:#5a6577;margin:6px 0 20px}label{display:block;font-weight:600;font-size:13px;margin:14px 0 4px}input,textarea,select{width:100%;box-sizing:border-box;font:inherit;padding:10px 12px;border:1px solid #cfd6e2;border-radius:8px;background:#fff}input:focus,textarea:focus,select:focus{outline:2px solid var(--ac);outline-offset:1px;border-color:var(--ac)}textarea{min-height:130px;resize:vertical}.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:520px){.row{grid-template-columns:1fr}}button{margin-top:20px;width:100%;background:var(--ac);color:#fff;border:0;border-radius:8px;padding:12px;font:inherit;font-weight:700;cursor:pointer}.err{background:#fde8e6;color:#a4271c;padding:10px 12px;border-radius:8px;margin-bottom:12px}.ok{text-align:center;padding:30px 0}.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}`;
  const logo = co.logo ? `<img src="/logo/${co.id}?v=${co.logo_v}" alt="${esc(co.name)}" style="max-height:52px;max-width:200px;display:block;margin-bottom:14px">` : '';
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — ${esc(co.name)}</title><style>${css}</style></head><body><div class="sheet">${logo}`;
  if (o.thanks) return `${head}<div class="ok"><h1>Thank you${v.first_name ? ', ' + esc(v.first_name) : ''}</h1><p class="lead">${esc(s.enquiry_thanks || "We've got your message and will be in touch shortly.")}</p></div></div></body></html>`;
  const f = (n, label, type = 'text', extra = '') => `<div><label for="${n}">${label}</label><input id="${n}" name="${n}" type="${type}" value="${esc(v[n] || '')}" ${extra}></div>`;
  return `${head}<h1>${esc(title)}</h1><p class="lead">${esc(intro)}</p>${o.error ? `<div class="err" role="alert">${esc(o.error)}</div>` : ''}
<form method="post" action="/enquiry" autocomplete="on"><input type="hidden" name="co" value="${co.id}"><input type="hidden" name="t" value="${enqToken()}">
<div class="hp" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div>
<div class="row">${f('first_name', 'First name', 'text', 'required maxlength="60" autocomplete="given-name"')}${f('last_name', 'Last name', 'text', 'required maxlength="60" autocomplete="family-name"')}</div>
<div class="row">${f('email', 'Email', 'email', 'required maxlength="200" autocomplete="email"')}${f('phone', 'Phone (optional)', 'tel', 'maxlength="60" autocomplete="tel"')}</div>
${f('company', 'Company (optional)', 'text', 'maxlength="200" autocomplete="organization"')}
<label for="message">How can we help?</label><textarea id="message" name="message" required maxlength="5000">${esc(v.message || '')}</textarea>
<label for="heard">How did you hear about us? (optional)</label><select id="heard" name="heard">${ENQ_HEARD.map(h => `<option ${v.heard === h ? 'selected' : ''} value="${esc(h)}">${esc(h || 'Choose…')}</option>`).join('')}</select>
<button type="submit">Send message</button></form>${ctx.poweredBy('text-align:center')}</div></body></html>`;
}
const enquiryOn = () => getSettings().enquiry_on === '1';
app.get('/enquiry', (req, res) => { if (!enquiryOn()) return res.status(404).send('This form is not available.'); res.set('Cache-Control', 'no-store').send(renderEnquiry(enqCompany(req.query.co))); });
app.post('/enquiry', express.urlencoded({ extended: false, limit: '30kb' }), wrap((req, res) => {
  if (!enquiryOn()) return res.status(404).send('This form is not available.');
  const b = req.body || {}, co = enqCompany(b.co), str = (k, n) => String(b[k] ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
  const nm = b.first_name !== undefined || b.last_name !== undefined ? { first_name: str('first_name', 60), last_name: str('last_name', 60) } : splitName(str('name', 120));      // an older embedded form may still send one "name" box
  const values = { first_name: nm.first_name, last_name: nm.last_name, name: [nm.first_name, nm.last_name].filter(Boolean).join(' '), email: str('email', 200), phone: fmtPhone(str('phone', 60)), company: str('company', 200), message: str('message', 5000), heard: ENQ_HEARD.includes(str('heard', 40)) ? str('heard', 40) : '' };
  res.set('Cache-Control', 'no-store');
  if (b.website) return res.send(renderEnquiry(co, { thanks: true, values }));         // the hidden field is only ever filled by bots: look successful, save nothing
  const age = enqTokenAge(b.t);
  if (age === null || age > 6 * 3600e3) return res.status(400).send(renderEnquiry(co, { values, error: 'This page was open for too long. Please send it again.' }));
  if (age < 3000) return res.status(400).send(renderEnquiry(co, { values, error: 'That was very quick. Please check your details and send it again.' }));
  if (!values.first_name) return res.status(400).send(renderEnquiry(co, { values, error: 'Please enter your first name.' }));
  if (!values.last_name) return res.status(400).send(renderEnquiry(co, { values, error: 'Please enter your last name.' }));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) return res.status(400).send(renderEnquiry(co, { values, error: 'Please enter a valid email address.' }));
  if (!values.message) return res.status(400).send(renderEnquiry(co, { values, error: 'Please tell us how we can help.' }));
  if (enqLimited(req.ip)) return res.status(429).send(renderEnquiry(co, { values, error: 'Too many messages from this connection. Please try again later.' }));
  const dup = db.prepare(`SELECT 1 FROM deals d JOIN activities a ON a.deal_id=d.id WHERE LOWER(d.lead_email)=LOWER(?) AND a.type='note' AND a.text LIKE ? AND d.created_at > datetime('now','-1 day')`).get(values.email, values.message.slice(0, 80).replace(/[%_]/g, '') + '%');
  if (!dup) {
    const existing = db.prepare('SELECT id,organization_id,currency FROM contacts WHERE LOWER(email)=LOWER(?)').get(values.email);
    const id = db.transaction(() => {
      const id = insertRow('deals', { company_id: co.id, title: `Enquiry: ${values.company || values.name}`.slice(0, 200), stage: 'new', contact_id: existing?.id ?? null, organization_id: existing?.organization_id ?? null,
        lead_first_name: values.first_name, lead_last_name: values.last_name, lead_name: values.name, lead_email: values.email, lead_phone: values.phone, lead_company: values.company, currency: existing?.currency || getSettings().base_currency, source: 'Website', pos: dealPos('new', null, 0), seen: 0 });
      db.prepare("INSERT INTO activities (deal_id,type,text,date,by) VALUES (?,'system','Arrived from the website form',?,?)").run(id, today(), 'Website');
      db.prepare("INSERT INTO activities (deal_id,type,text,date,by) VALUES (?,'note',?,?,?)").run(id, values.message + (values.heard ? `\n\nHeard about us: ${values.heard}` : ''), today(), values.name);
      return id;
    })();
    notifyOwner(co, `New enquiry from ${values.name}${values.company ? ' (' + values.company + ')' : ''}`, `${values.name}${values.company ? ', ' + values.company : ''}\n${values.email}${values.phone ? '\n' + values.phone : ''}\n\n${values.message}\n\n${cfg.BASE_URL}/#/deal/${id}`);
  }
  res.send(renderEnquiry(co, { thanks: true, values }));
}));

Object.assign(ctx, {
  DEAL_SQL, STAGES, STAGE_LABEL, createDeal, dealById, dealOut, dealQuoteEvent, dealSummary, insertRow, linkDealQuote, moveDeal
});
};
