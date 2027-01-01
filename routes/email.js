// Email templates and styling, overdue reminders, saved line items
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  CURRENCIES, PassThrough, S, api, bad, blank, cfg, db, esc, explainMailError, fdate, firstOf, getCompany, getInvoiceBy, hexOk, hourNow, listInvoices, logEvent,
  logSentEmail, mailAvailable, mailOk, money, sendInvoicePdf, sendMail, today, wrap
} = ctx;
// ---------- email (SMTP) ----------
const TPL = {
  invoice_subject: 'Invoice {number} from {company}',
  invoice_body: 'Hi {first_name},\n\nHere is invoice {number} for {amount}, due {due}. The PDF is attached, and you can view it{or pay online} at the link below.\n\n{link}\n\nThank you,\n{company}',
  upcoming_subject: 'Invoice {number} is due on {due}',
  upcoming_body: 'Hi {first_name},\n\nJust a note that invoice {number} for {amount} is due on {due}. If you have already paid, thank you, and please ignore this note.\n\n{link}\n\nThank you,\n{company}',
  reminder_subject: 'Reminder: invoice {number} from {company}',
  reminder_body: 'Hi {first_name},\n\nA quick reminder that invoice {number} for {amount} was due on {due}. If you have already paid, thank you, and please ignore this note.\n\n{link}\n\nThank you,\n{company}',
};
// ---- styled HTML version of the emails (the plain-text version is always sent too, so every mail client can read it) ----
function emailHtml(co, body, link, label, facts) {
  const acc = hexOk(co.accent) ? co.accent : '#3b6cf6', e = esc;
  // the button carries the link, so a line that is only that link (and the sentence leading into it) is left out of the styled version; the plain-text version keeps it
  const lines = p => link ? p.split('\n').filter(l => l.trim() !== link).join('\n').trim() : p;
  // the button sits where the link was in the text; with no link in the text it goes after the message
  let placed = false;
  const parts = String(body).replace(/\r\n/g, '\n').split(/\n{2,}/).map(raw => { const t = raw.trim(), had = !!link && t.split('\n').some(l => l.trim() === link); return { had, p: lines(t) }; })
    .filter(x => x.had || (x.p && !(link && /:$/.test(x.p) && !x.p.includes('\n') && x.p.length < 90)));
  const para = parts.map(x => x.had && !x.p ? (placed = true, '@@BTN@@') : `<div style="margin:0 0 16px">${ctx.RT.html(x.p, { color: acc })}</div>`).join('');
  const logo = co.logo && cfg.SECURE ? `<img src="${e(cfg.BASE_URL)}/logo/${co.id}?v=${co.logo_v || 0}" alt="${e(co.name)}" style="max-height:44px;max-width:200px;display:block;border:0">` : `<span style="font:700 20px -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111">${e(co.name)}</span>`;
  const card = facts ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 22px;background:#f6f8fb;border-radius:12px"><tr><td style="padding:18px 20px;font:13px/1.4 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#667085">${e(facts.label)}<div style="font:700 28px/1.2 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${acc};margin-top:2px">${e(facts.amount)}</div></td><td align="right" style="padding:18px 20px;font:13px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#667085;vertical-align:top">${facts.rows.map(r => `${e(r[0])} <b style="color:#1c2330">${e(r[1])}</b>`).join('<br>')}</td></tr></table>` : '';
  const btn = link && label ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 22px"><tr><td style="background:${acc};border-radius:10px"><a href="${e(link)}" style="display:inline-block;padding:14px 30px;color:#fff;text-decoration:none;font-weight:600;font-size:16px">${e(label)}</a></td></tr></table>` : '';
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f3f5f8"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f8;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:14px;border:1px solid #e7eaf0;border-top:5px solid ${acc}"><tr><td style="padding:28px 32px 8px">${logo}</td></tr>
<tr><td style="padding:12px 32px 8px;font:15px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c2330">${card}${placed ? para.replace('@@BTN@@', btn) : para + btn}</td></tr>
<tr><td style="padding:16px 32px 26px;font:12.5px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#667;border-top:1px solid #eef1f6">${e(co.name)}${co.email ? ` · <a href="mailto:${e(co.email)}" style="color:#667">${e(co.email)}</a>` : ''}${ctx.getSettings().powered_by === '0' ? '' : `<br><span style="color:#99a">Powered by <a href="${ctx.MAKER.url}" style="color:#99a">${ctx.MAKER.name}</a></span>`}</td></tr></table></td></tr></table></body></html>`;
}
const mailParts = (co, text, link, label, facts) => ({ text: ctx.RT.plain(text), ...(co.email_html == null || +co.email_html ? { html: emailHtml(co, text, link, label, facts) } : {}) });
const canPayOnline = co => !!(cfg.stripe || co.payment_url);
function fillTemplate(inv, kind) {
  const co = getCompany(inv.company_id), c = db.prepare('SELECT * FROM contacts WHERE id=?').get(inv.contact_id);
  const vars = { number: inv.number, company: co.name, first_name: firstOf(c), amount: money(inv.balance > 0 ? inv.balance : inv.total, inv.currency, inv.locale),
    due: fdate(inv.due_date, inv.locale), link: `${cfg.BASE_URL}/pay/${inv.token}` };
  const f = t => t.replace('{or pay online}', canPayOnline(co) ? ' or pay online' : '').replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
  if (kind === 'reminder' && inv.due_date >= today()) kind = 'upcoming';      // not late yet, so it must not say it was
  const own = kind === 'invoice' ? 'email' : kind;      // the company's own wording for an invoice is kept as email_subject and email_body
  return { to: c.email || '', subject: f(co[own + '_subject'] || TPL[kind + '_subject']), body: f(co[own + '_body'] || TPL[kind + '_body']) };
}
api.get('/companies/email-wording', wrap((req, res) => res.json(Object.fromEntries(['subject', 'body'].flatMap(p => [['email_' + p, TPL['invoice_' + p].replace('{or pay online}', ' or pay online')], ['upcoming_' + p, TPL['upcoming_' + p]], ['reminder_' + p, TPL['reminder_' + p]]])))));
api.get('/invoices/:id/email-draft', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  res.json({ ...fillTemplate(inv, req.query.kind === 'reminder' ? 'reminder' : 'invoice'), enabled: mailOk(inv.company_id) });
}));
const pdfBuffer = inv => new Promise((resolve, reject) => {
  const pt = new PassThrough(), chunks = [];
  pt.on('data', c => chunks.push(c)); pt.on('end', () => resolve(Buffer.concat(chunks))); pt.on('error', reject);
  sendInvoicePdf(pt, inv);
});
// Which invoices are being emailed right now, kept in the database as well: if the server dies between the mail going out and it
// being recorded, the next start finds the note and asks a person to check, rather than sending the client the same invoice twice.
const sending = new Map();
const noteSending = () => ctx.setSetting('mail_sending', JSON.stringify([...sending].map(([id, kind]) => ({ id, kind }))));
const readList = key => { try { const l = JSON.parse(ctx.getSettings()[key] || '[]'); return Array.isArray(l) ? l.filter(x => x && Number.isInteger(x.id)) : []; } catch { return []; } };
function recoverMail() {                       // once, when the server starts
  const cut = readList('mail_sending'); if (!cut.length) return 0;
  for (const { id, kind } of cut) {
    const inv = getInvoiceBy('id', id); if (!inv) continue;
    const auto = !!inv.send_on;
    db.transaction(() => {
      if (auto) db.prepare("UPDATE invoices SET send_on='', send_mail='' WHERE id=?").run(id);
      logEvent(id, 'warning', kind !== 'invoice' ? 'Auto reminder interrupted: the server stopped while it was being sent, so it may or may not have gone out.'
        : 'Email interrupted: the server stopped while this invoice was being sent, so it may or may not have gone out. Check your Sent folder, then send it again if needed.');
    })();
    if (kind === 'invoice') ctx.notifyOwner(getCompany(inv.company_id), `Please check: was ${inv.number} emailed?`, `The CRM stopped while invoice ${inv.number} for ${inv.contact_company || inv.contact_name} was being emailed, so it may or may not have gone out.\n\nIt has not been sent again. Check your Sent folder, then send it from the invoice if needed:\n${cfg.BASE_URL}/#/invoice/${id}`);
  }
  ctx.setMailQueue(ctx.readList('mail_queue').filter(q => !cut.some(c => c.id === q.id)));
  noteSending(); return cut.length;
}
async function sendInvoiceEmail(inv, { to, subject, body, kind = 'invoice' }) {
  const co = getCompany(inv.company_id);
  sending.set(inv.id, kind); noteSending();
  try {
    var subj = subject || fillTemplate(inv, kind).subject, txt = body || fillTemplate(inv, kind).body;
    await sendMail({ copy: true, co,
      replyTo: co.email || undefined, to,
      subject: subj, ...mailParts(co, txt, `${cfg.BASE_URL}/pay/${inv.token}`, inv.balance > 0 ? 'View and pay invoice' : 'View invoice', { label: inv.balance > 0 ? 'Amount due' : 'Total', amount: money(inv.balance > 0 ? inv.balance : inv.total, inv.currency, inv.locale), rows: [['Invoice', inv.number], ['Due', fdate(inv.due_date, inv.locale)]] }),
      attachments: [{ filename: `${inv.number}.pdf`, content: await pdfBuffer(inv), contentType: 'application/pdf' }, ...ctx.emailFiles('invoice', inv.id)],
    });
  } catch (e) { sending.delete(inv.id); noteSending(); throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  db.transaction(() => {                       // all or nothing; if this can't be saved the note stays, so the invoice isn't emailed a second time
  logEvent(inv.id, 'emailed', `${kind === 'upcoming' ? 'reminder before the due date' : kind} to ${to.join(', ')}`);
  logSentEmail({ contact_id: inv.contact_id, to, subject: subj, text: txt, attach: `${inv.number}.pdf` });
  if (kind === 'invoice' && inv.status === 'draft') { db.prepare("UPDATE invoices SET status='sent', send_on='', send_mail='' WHERE id=?").run(inv.id); logEvent(inv.id, 'sent'); }
  ctx.setSetting('mail_sending', JSON.stringify([...sending].filter(([id]) => id !== inv.id).map(([id, k]) => ({ id, kind: k }))));
  })();
  sending.delete(inv.id);
}
const parseRecipients = v => {
  const to = String(v || '').split(/[,;]\s*/).map(s => s.trim()).filter(Boolean);
  if (!to.length || to.length > 10 || to.some(a => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a))) throw bad('Enter a valid recipient email');
  return to;
};
api.post('/invoices/:id/email', wrap(async (req, res) => {
  const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  if (!mailOk(inv.company_id)) throw bad('Email is not set up for this company yet. Add it on the Companies page, or under Settings → Email');
  if (inv.status === 'void') throw bad('This invoice is void');
  await sendInvoiceEmail(inv, { to: parseRecipients(req.body.to), subject: String(req.body.subject || '').slice(0, 300), body: String(req.body.body || '').slice(0, 10000), kind: req.body.kind === 'reminder' ? 'reminder' : 'invoice' });
  res.json({ ok: true });
}));

// ---------- scheduled sending: a draft goes out by email on a chosen date (from 8am business time), dated that day ----------
api.post('/invoices/:id/schedule', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  if (inv.status !== 'draft') throw bad('Only a draft can be scheduled. This invoice has already gone out.');
  if (!mailOk(inv.company_id)) throw bad('Email is not set up for this company yet. Add it on the Companies page, or under Settings → Email');
  const on = S.date()(req.body.date); if (!on) throw bad('Choose a date');
  if (on <= today()) throw bad('Choose a date after today, or send it now');
  if (on > ctx.addDays(today(), 366)) throw bad('Choose a date within the next year');
  if (!(inv.total > 0)) throw bad('Add something to bill before scheduling it');
  const mail = { to: parseRecipients(req.body.to), subject: String(req.body.subject || '').slice(0, 300), body: String(req.body.body || '').slice(0, 10000) };
  db.prepare('UPDATE invoices SET send_on=?, send_mail=? WHERE id=?').run(on, JSON.stringify(mail), inv.id);
  logEvent(inv.id, 'scheduled', `to ${mail.to.join(', ')} on ${on}`);
  res.json({ ok: true, send_on: on });
}));
api.delete('/invoices/:id/schedule', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  if (inv.send_on) { db.prepare("UPDATE invoices SET send_on='', send_mail='' WHERE id=?").run(inv.id); logEvent(inv.id, 'unscheduled'); }
  res.json({ ok: true });
}));
let scheduledBusy = false;
async function runScheduledSends(force = false) {
  if (scheduledBusy || (!force && hourNow() < 8)) return 0;
  scheduledBusy = true; let sent = 0;
  try {
    for (const inv of listInvoices("WHERE i.status='draft' AND i.send_on<>'' AND i.send_on<=?", today())) {
      if (ctx.stopping) break;
      if (sending.has(inv.id)) continue;
      const fail = msg => {             // one warning a day, and the schedule stays so it goes once things are fixed
        if (!db.prepare("SELECT 1 FROM invoice_events WHERE invoice_id=? AND type='warning' AND detail LIKE 'Scheduled send%' AND at > datetime('now','-1 day')").get(inv.id)) logEvent(inv.id, 'warning', 'Scheduled send failed: ' + msg);
      };
      if (!mailOk(inv.company_id)) { fail('email is not set up'); continue; }
      let mail; try { mail = JSON.parse(inv.send_mail); } catch { mail = null; }
      if (!mail || !Array.isArray(mail.to) || !mail.to.length) { fail('no recipient'); continue; }
      const day = today();
      if (inv.issue_date < day) {          // dated the day it goes out, with the same payment terms
        const terms = Math.round((Date.parse(inv.due_date) - Date.parse(inv.issue_date)) / 864e5);
        db.prepare('UPDATE invoices SET issue_date=?, due_date=? WHERE id=?').run(day, ctx.addDays(day, terms), inv.id);
      }
      try { await sendInvoiceEmail(getInvoiceBy('id', inv.id), { ...mail, kind: 'invoice' }); logEvent(inv.id, 'auto_sent', `scheduled for ${inv.send_on}`); sent++; }
      catch (e) { fail(e.message); }
    }
  } finally { scheduledBusy = false; }
  return sent;
}

// ---------- automatic overdue reminders ----------
let remindersBusy = false;
// one friendly note a few days before an invoice is due. Once per invoice, and never within 3 days of another email about it
async function remindEarly(co) {
  let sent = 0;
  for (const inv of listInvoices("WHERE i.company_id=? AND i.status='sent' AND i.reminders_paused=0 AND i.due_date>=? AND i.due_date<=?", co.id, today(), ctx.addDays(today(), +co.remind_before))) {
    if (ctx.stopping) break;
    if (inv.balance <= 0 || sending.has(inv.id)) continue;
    if (db.prepare("SELECT 1 FROM invoice_events WHERE invoice_id=? AND (type='early_reminder' OR (type IN ('created','emailed','sent','auto_reminder') AND at > datetime('now','-3 days')) OR (type='warning' AND detail LIKE 'Early reminder%' AND at > datetime('now','-1 day')))").get(inv.id)) continue;
    const to = db.prepare('SELECT email FROM contacts WHERE id=?').get(inv.contact_id).email;
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) continue;
    const left = Math.round((Date.parse(inv.due_date) - Date.parse(today())) / 864e5);
    try { await sendInvoiceEmail(inv, { to: [to], kind: 'upcoming' }); logEvent(inv.id, 'early_reminder', `sent to ${to} (${left ? `${left} day${left === 1 ? '' : 's'} before it is due` : 'due today'})`); sent++; }
    catch (e) { logEvent(inv.id, 'warning', 'Early reminder failed: ' + e.message); }
  }
  return sent;
}
async function runReminders(force = false) {       // force = the user pressed "run now": skip the business-hours check
  if (!mailAvailable() || remindersBusy) return 0;
  const h = hourNow();
  if (!force && (h < 8 || h >= 18)) return 0;                       // only during business hours (business timezone)
  remindersBusy = true; let sent = 0;
  try {
    for (const co of db.prepare('SELECT * FROM companies WHERE reminders_on=1 OR remind_before>0').all().filter(c => mailOk(c.id))) {
      if (+co.remind_before > 0) sent += await remindEarly(co);
      if (!+co.reminders_on) continue;
      const days = String(co.reminder_days || '').split(',').map(Number).filter(n => n >= 0);
      if (!days.length) continue;
      for (const inv of listInvoices("WHERE i.company_id=? AND i.status='sent' AND i.reminders_paused=0", co.id)) {
        if (ctx.stopping) return sent;
        if (inv.balance <= 0 || sending.has(inv.id) || inv.due_date >= today()) continue;
        const overdue = Math.round((Date.parse(today()) - Date.parse(inv.due_date)) / 864e5);
        const n = db.prepare("SELECT COUNT(*) n FROM invoice_events WHERE invoice_id=? AND type='auto_reminder'").get(inv.id).n;
        if (n >= days.length || overdue < days[n]) continue;
        // never more than one reminder (manual or automatic) in 3 days, and no retry storm after a failure
        if (db.prepare("SELECT 1 FROM invoice_events WHERE invoice_id=? AND ((type='auto_reminder') OR (type='emailed' AND detail LIKE 'reminder%')) AND at > datetime('now','-3 days')").get(inv.id)) continue;
        if (db.prepare("SELECT 1 FROM invoice_events WHERE invoice_id=? AND type='warning' AND detail LIKE 'Auto reminder%' AND at > datetime('now','-1 day')").get(inv.id)) continue;
        const to = db.prepare('SELECT email FROM contacts WHERE id=?').get(inv.contact_id).email;
        if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) continue;
        try { await sendInvoiceEmail(inv, { to: [to], kind: 'reminder' }); logEvent(inv.id, 'auto_reminder', `#${n + 1} sent to ${to} (${overdue} days overdue)`); sent++; }
        catch (e) { logEvent(inv.id, 'warning', 'Auto reminder failed: ' + e.message); }
      }
    }
  } finally { remindersBusy = false; }
  return sent;
}
api.post('/reminders/run', wrap(async (req, res) => { if (!mailAvailable()) throw bad('Email is not configured'); res.json({ sent: await runReminders(true) }); }));

// ---------- saved items + smart suggestions for line-item descriptions ----------
const ratesOf = r => { try { const a = JSON.parse(r.rates || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const catOut = r => ({ ...r, rates: ratesOf(r) });
api.get('/catalog', wrap((req, res) => res.json(db.prepare('SELECT * FROM catalog_items ORDER BY description').all().map(catOut))));
const cleanRates = v => {                            // [{label, currency, unit_price}] → checked JSON; a name may repeat across currencies, not within one
  if (blank(v)) return '[]';
  let a = v; if (typeof a === 'string') { try { a = JSON.parse(a); } catch { throw bad('The rates could not be read'); } }
  if (!Array.isArray(a)) throw bad('Rates must be a list');
  if (a.length > 30) throw bad('That is a lot of rates. Keep it to 30 or fewer');
  const seen = new Set(), out = [];
  for (const r of a) {
    const label = S.str(60, true)(r && r.label), currency = blank(r && r.currency) ? '' : S.enm(...CURRENCIES)(String(r.currency).toUpperCase()), unit_price = S.int(-1e11, 1e11)(r && r.unit_price);
    const k = label.toLowerCase() + '|' + currency; if (seen.has(k)) throw bad(`The rate "${label}"${currency ? ' in ' + currency : ''} is listed twice`); seen.add(k);
    out.push({ label, currency, unit_price });
  }
  return JSON.stringify(out);
};
const catFields = (b, partial) => {
  const o = {}, take = (k, fn) => { if (!partial || k in b) o[k] = fn(b[k]); };
  take('description', S.str(300, true)); take('unit_price', S.int(-1e11, 1e11)); take('details', S.str(1000)); take('unit', S.str(30));
  take('kind', v => (v === 'product' ? 'product' : 'service')); take('active', v => (partial && blank(v) ? 1 : S.bool(v)));
  take('rates', cleanRates); take('show_rate', v => (blank(v) ? 1 : S.bool(v)));
  return o;
};
api.post('/catalog', wrap((req, res) => {            // also used by the ★ on an invoice line: an existing name just gets its price updated
  const b = { kind: 'service', active: 1, ...req.body }, o = catFields(b, false);
  const r = db.prepare(`INSERT INTO catalog_items (description, unit_price, details, unit, kind, active, rates, show_rate) VALUES (@description,@unit_price,@details,@unit,@kind,@active,@rates,@show_rate)
    ON CONFLICT(description) DO UPDATE SET unit_price=excluded.unit_price`).run(o);
  res.json({ ok: true, id: r.lastInsertRowid || db.prepare('SELECT id FROM catalog_items WHERE description=?').get(o.description).id });
}));
api.put('/catalog/:id', wrap((req, res) => {
  const row = db.prepare('SELECT * FROM catalog_items WHERE id=?').get(req.params.id); if (!row) throw bad('Not found', 404);
  const o = { ...row, ...catFields(req.body, true) };
  if (db.prepare('SELECT 1 FROM catalog_items WHERE description=? AND id<>?').get(o.description, row.id)) throw bad('Another item already has that name');
  db.prepare('UPDATE catalog_items SET description=@description, unit_price=@unit_price, details=@details, unit=@unit, kind=@kind, active=@active, rates=@rates, show_rate=@show_rate WHERE id=@id').run(o);
  res.json({ ok: true });
}));
api.delete('/catalog/:id', wrap((req, res) => { db.prepare('DELETE FROM catalog_items WHERE id=?').run(req.params.id); res.json({ ok: true }); }));
// ranked: saved items first, then this client's past lines (most recent price), then everything else by how often it's used
api.get('/item-suggestions', wrap((req, res) => {
  const cid = +req.query.contact_id || 0, out = new Map();
  const add = (d, p, source, extra) => { const k = String(d).trim().toLowerCase(); if (k && !out.has(k)) out.set(k, { description: String(d).trim(), unit_price: p, source, ...extra }); };
  for (const r of db.prepare('SELECT description, unit_price, rates, show_rate FROM catalog_items WHERE active=1 ORDER BY description').all()) add(r.description, r.unit_price, 'saved', ratesOf(r).length ? { rates: ratesOf(r), show_rate: r.show_rate } : undefined);
  const hist = `SELECT description, unit_price, COUNT(*) n, MAX(id) last FROM (
      SELECT ii.id, ii.description, ii.unit_price, i.contact_id FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id WHERE ii.kind='' AND i.status<>'void'
      UNION ALL SELECT qi.id+1000000000, qi.description, qi.unit_price, q.contact_id FROM quote_items qi JOIN quotes q ON q.id=qi.quote_id WHERE qi.kind='') WHERE description<>''`;
  if (cid) for (const r of db.prepare(`${hist} AND contact_id=? GROUP BY lower(description) ORDER BY last DESC LIMIT 100`).all(cid)) add(r.description, r.unit_price, 'client');
  for (const r of db.prepare(`${hist} GROUP BY lower(description) ORDER BY n DESC, last DESC LIMIT 200`).all()) add(r.description, r.unit_price, 'history');
  res.json([...out.values()].slice(0, 300));
}));

Object.assign(ctx, {
  mailParts, parseRecipients, readList, recoverMail, runReminders, runScheduledSends, sendInvoiceEmail
});
};
