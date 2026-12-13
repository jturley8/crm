// Quotes, duplicating invoices, client statements
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  CURRENCIES, PDFDocument, PassThrough, S, addDays, api, app, authed, bad, billTo, cfg, clean, createInvoice, db, dealQuoteEvent, esc, explainMailError,
  express, fdate, firstOf, getCompany, getInvoiceBy, getSettings, hexOk, lineAmt, lineItems, linkDealQuote, listInvoices, logEvent, logSentEmail, mailOk,
  mailParts, money, pageCss, parseRecipients, rnd, scope, sendInvoicePdf, sendMail, setupFonts, taxFor, today, token, wrap
} = ctx;
// ---------- quotes / estimates ----------
const QUOTE_SQL = `SELECT q.*, c.name AS contact_name, c.company AS contact_company, c.locale AS locale,
  COALESCE((SELECT SUM(line_net(qty,unit_price,disc_pct,disc_amt)) FROM quote_items WHERE quote_id=q.id),0) AS subtotal,
  COALESCE((SELECT SUM(line_net(qty,unit_price,disc_pct,disc_amt)) FROM quote_items WHERE quote_id=q.id AND notax=0),0) AS taxable,
  (SELECT name FROM companies WHERE id=q.company_id) AS issuer,
  (SELECT number FROM invoices WHERE id=q.converted_invoice_id) AS invoice_number
  FROM quotes q JOIN contacts c ON c.id=q.contact_id`;
function decorateQuote(r) {
  if (!r) return r;
  r.kind = 'quote'; Object.assign(r, ctx.docTotals(r));
  r.due_date = r.valid_until; r.balance = 0;
  r.display_status = r.status === 'sent' && r.valid_until < today() ? 'expired' : r.status;
  return r;
}
const getQuoteBy = (col, val) => decorateQuote(db.prepare(`${QUOTE_SQL} WHERE q.${col}=?`).get(val));
function nextQuoteNumber(companyId) {
  const co = getCompany(companyId);
  let n = co.next_quote_number || 1001, num;
  do { num = ctx.docNumber(co.quote_prefix || 'Q-', n++, co.number_digits); } while (db.prepare('SELECT 1 FROM quotes WHERE company_id=? AND number=?').get(co.id, num));
  db.prepare('UPDATE companies SET next_quote_number=? WHERE id=?').run(n, co.id);
  return num;
}
function setQuoteItems(quoteId, items) {
  db.prepare('DELETE FROM quote_items WHERE quote_id=?').run(quoteId);
  const ins = db.prepare('INSERT INTO quote_items (quote_id,description,qty,unit_price,sort,details,disc_pct,disc_amt,notax) VALUES (?,?,?,?,?,?,?,?,?)');
  items.forEach((it, i) => ins.run(quoteId, it.description, it.qty, Math.round(it.unit_price), i, it.details || '', +it.disc_pct || 0, Math.round(+it.disc_amt || 0), it.notax ? 1 : 0));
}
const QUOTE_FIELDS = { project_id: S.fk('projects', true), currency: S.enm(...CURRENCIES), issue_date: S.date(), valid_until: S.date(), tax_rate: S.num(0, 100), tax_label: S.str(40), notes: S.str(5000), internal_notes: S.str(5000), number: S.str(40, true), discount_pct: S.num(0, 100), discount_amt: S.int(0, 1e12) };
const createQuote = db.transaction(d => {
  const contact = db.prepare('SELECT * FROM contacts WHERE id=?').get(+d.contact_id);
  if (!contact) throw bad('Client not found');
  if (d.company_id && !db.prepare('SELECT 1 FROM companies WHERE id=?').get(+d.company_id)) throw bad('Company not found');
  const co = getCompany(d.company_id || contact.company_id), f = clean(d, QUOTE_FIELDS), items = lineItems(d.items || []), t = taxFor(contact, co);
  if (f.project_id && db.prepare('SELECT contact_id FROM projects WHERE id=?').get(f.project_id).contact_id !== contact.id) throw bad('That project belongs to a different client');
  const issue = f.issue_date || today(), until = f.valid_until || addDays(issue, 30);
  if (until < issue) throw bad('"Valid until" is before the issue date');
  const id = db.prepare(`INSERT INTO quotes (company_id,number,contact_id,project_id,currency,issue_date,valid_until,tax_rate,tax_label,notes,token) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(co.id, f.number || nextQuoteNumber(co.id), contact.id, f.project_id || null, f.currency || contact.currency, issue, until, f.tax_rate ?? t.tax_rate, f.tax_label ?? t.tax_label, f.notes || '', token()).lastInsertRowid;
  setQuoteItems(id, items);
  if (f.internal_notes) db.prepare('UPDATE quotes SET internal_notes=? WHERE id=?').run(f.internal_notes, id);
  if (f.discount_pct || f.discount_amt) db.prepare('UPDATE quotes SET discount_pct=?, discount_amt=? WHERE id=?').run(f.discount_pct || 0, f.discount_amt || 0, id);
  return id;
});
api.get('/quotes', wrap((req, res) => {
  const co = scope(req), cid = +req.query.contact_id || null;
  res.json(db.prepare(`${QUOTE_SQL} WHERE (? IS NULL OR q.company_id=?) AND (? IS NULL OR q.contact_id=?) ORDER BY q.issue_date DESC, q.id DESC`).all(co, co, cid, cid).map(decorateQuote));
}));
api.get('/quotes/:id', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  q.items = db.prepare('SELECT * FROM quote_items WHERE quote_id=? ORDER BY sort,id').all(q.id);
  q.view_url = `${cfg.BASE_URL}/quote/${q.token}`;
  res.json(q);
}));
api.post('/quotes', wrap((req, res) => {
  let id; try { id = createQuote(req.body); } catch (e) { if (/UNIQUE/.test(e.message)) throw bad('That quote number is already used by this company'); throw e; }
  linkDealQuote(req.body.deal_id, id); res.json({ id });
}));
api.put('/quotes/:id', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  if (q.converted_invoice_id) throw bad('This quote has been converted to an invoice and can no longer be edited');
  if (['accepted', 'declined'].includes(q.status)) throw bad('Reopen the quote (set it back to sent) before editing it');
  const f = clean(req.body, QUOTE_FIELDS), items = req.body.items !== undefined ? lineItems(req.body.items) : null;
  if ('number' in f) {
    f.number = String(f.number || '').trim();
    if (!f.number) throw bad('The quote needs a number');
    if (f.number === q.number) delete f.number;
    else if (q.status !== 'draft') throw bad('The number can only be changed while the quote is a draft');
  }
  if (f.project_id && db.prepare('SELECT contact_id FROM projects WHERE id=?').get(f.project_id).contact_id !== q.contact_id) throw bad('That project belongs to a different client');
  if ((f.valid_until || q.valid_until) < (f.issue_date || q.issue_date)) throw bad('"Valid until" is before the issue date');
  try {
    db.transaction(() => {
      if (Object.keys(f).length) db.prepare(`UPDATE quotes SET ${Object.keys(f).map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(f), q.id);
      if (items) setQuoteItems(q.id, items);
    })();
  } catch (e) { if (/UNIQUE/.test(e.message)) throw bad('That quote number is already used by this company'); throw e; }
  res.json({ ok: true });
}));
api.post('/quotes/:id/status', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  const st = req.body.status;
  if (!['draft', 'sent', 'accepted', 'declined'].includes(st)) throw bad('Invalid status');
  if (q.converted_invoice_id && st !== 'accepted') throw bad('This quote has been converted to an invoice');
  db.prepare("UPDATE quotes SET status=?, sent_at=CASE WHEN ?='sent' AND sent_at IS NULL THEN datetime('now') ELSE sent_at END, responded_at=CASE WHEN ? IN ('accepted','declined') THEN datetime('now') ELSE NULL END WHERE id=?").run(st, st, st, q.id);
  if (st !== q.status) dealQuoteEvent(q.id, st);
  res.json({ ok: true });
}));
api.delete('/quotes/:id', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  if (q.converted_invoice_id) throw bad('This quote was converted to an invoice, so it is kept as a record');
  db.prepare('DELETE FROM quotes WHERE id=?').run(q.id); res.json({ ok: true });
}));
const planParts = (sub, plan) => {            // splits a quote's subtotal into the amounts of each invoice, with the last one taking the rounding
  if (!plan || !plan.type || plan.type === 'single') return null;
  if (plan.type === 'deposit') {
    const pct = Math.round(+plan.pct), days = Math.round(+plan.balance_days || 0);
    if (!(pct >= 1 && pct <= 99)) throw bad('The deposit must be between 1% and 99%'); if (!(days >= 0 && days <= 365)) throw bad('Balance days must be 0 to 365');
    const dep = Math.round(sub * pct / 100); return [{ label: `Deposit (${pct}%)`, amount: dep, offset: 0 }, { label: `Balance (${100 - pct}%)`, amount: sub - dep, offset: days }];
  }
  if (plan.type === 'installments') {
    const n = Math.round(+plan.count), every = Math.round(+plan.every_days || 30);
    if (!(n >= 2 && n <= 12)) throw bad('Choose 2 to 12 instalments'); if (!(every >= 7 && every <= 366)) throw bad('Instalments must be 7 to 366 days apart');
    const base = Math.floor(sub / n); return Array.from({ length: n }, (_, k) => ({ label: `Instalment ${k + 1} of ${n}`, amount: k === n - 1 ? sub - base * (n - 1) : base, offset: k * every }));
  }
  throw bad('Unknown payment plan');
};
function convertQuote(q, { create_project = false, plan = null } = {}) {
  const items = db.prepare('SELECT description,details,qty,unit_price,disc_pct,disc_amt,notax FROM quote_items WHERE quote_id=? ORDER BY sort,id').all(q.id);
  const sub = q.net;              // after line and quote discounts, before tax
  const parts = planParts(sub, plan);
  return db.transaction(() => {
    let projectId = q.project_id;
    if (!projectId && create_project) {
      const c = billTo(q.contact_id);
      projectId = db.prepare("INSERT INTO projects (contact_id,name,status,rate,start_date) VALUES (?,?,'active',?,?)").run(q.contact_id, `Quote ${q.number}`, c.rate || 0, today()).lastInsertRowid;
    }
    const base = { contact_id: q.contact_id, company_id: q.company_id, project_id: projectId, currency: q.currency, tax_rate: q.tax_rate, tax_label: q.tax_label };
    const ids = [];
    if (!parts) ids.push(createInvoice({ ...base, discount_pct: q.discount_pct, discount_amt: q.discount_amt, notes: q.notes, items: items.map(i => ({ ...i, time_entry_ids: [] })) }));
    else {
      const summary = items.map(i => i.description).filter(Boolean).join('; ').slice(0, 1900);
      parts.forEach((p, k) => {
        const issue = addDays(today(), p.offset);
        const taxed = q.net > 0 ? Math.round(p.amount * q.taxed / q.net) : p.amount, line = { description: `${p.label}: quote ${q.number}`, details: summary, qty: 1, time_entry_ids: [] };
        const lines = taxed === p.amount ? [{ ...line, unit_price: p.amount }] : [taxed && { ...line, unit_price: taxed }, { ...line, description: line.description + (taxed ? ' (not taxed)' : ''), unit_price: p.amount - taxed, notax: true }].filter(Boolean);   // keeps the quote's untaxed share untaxed
        const id = createInvoice({ ...base, issue_date: issue, notes: q.notes, items: lines });
        db.prepare('UPDATE invoices SET plan_quote_id=?, plan_part=?, plan_parts=? WHERE id=?').run(q.id, k + 1, parts.length, id); ids.push(id);
      });
    }
    ids.forEach((id, k) => logEvent(id, 'created', `from quote ${q.number}${parts ? ` (part ${k + 1} of ${parts.length})` : ''}`));
    db.prepare("UPDATE quotes SET converted_invoice_id=?, project_id=?, status='accepted', responded_at=COALESCE(responded_at, datetime('now')) WHERE id=?").run(ids[0], projectId, q.id);
    return ids;
  })();
}
api.post('/quotes/:id/convert', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  if (q.converted_invoice_id) return res.status(409).json({ error: `Already converted to invoice ${q.invoice_number}`, invoice_id: q.converted_invoice_id });
  if (q.status === 'declined') throw bad('This quote was declined — set it back to sent or accepted first');
  const ids = convertQuote(q, { create_project: !!req.body.create_project, plan: req.body.plan });
  res.json({ id: ids[0], ids });
}));
api.get('/quotes/:id/pdf', wrap((req, res) => { const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404); sendInvoicePdf(res, q); }));
api.get('/quotes/:id/email-draft', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  res.json({ ...fillQuoteTemplate(q), enabled: mailOk(q.company_id) });
}));
function fillQuoteTemplate(q) {
  const co = getCompany(q.company_id), c = db.prepare('SELECT * FROM contacts WHERE id=?').get(q.contact_id);
  const vars = { number: q.number, company: co.name, first_name: firstOf(c), amount: money(q.total, q.currency, q.locale), until: fdate(q.valid_until, q.locale), link: `${cfg.BASE_URL}/quote/${q.token}` };
  const f = t => t.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
  return { to: c.email || '', subject: f('Quote {number} from {company}'), body: f('Hi {first_name},\n\nThank you for the opportunity. Please find quote {number} for {amount}, valid until {until}.\n\nYou can review it and accept it online here:\n{link}\n\nThank you,\n{company}') };
}
const quotePdfBuffer = q => new Promise((resolve, reject) => { const pt = new PassThrough(), chunks = []; pt.on('data', c => chunks.push(c)); pt.on('end', () => resolve(Buffer.concat(chunks))); pt.on('error', reject); sendInvoicePdf(pt, q); });
api.post('/quotes/:id/email', wrap(async (req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  if (!mailOk(q.company_id)) throw bad('Email is not set up for this company yet. Add it on the Companies page, or under Settings → Email');
  const to = parseRecipients(req.body.to), co = getCompany(q.company_id), d = fillQuoteTemplate(q);
  const subj = String(req.body.subject || '').slice(0, 300) || d.subject, txt = String(req.body.body || '').slice(0, 10000) || d.body;
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to,
    subject: subj, ...mailParts(co, txt, `${cfg.BASE_URL}/quote/${q.token}`, 'Review and accept quote', { label: 'Quote total', amount: money(q.total, q.currency, q.locale), rows: [['Quote', q.number], ['Valid until', fdate(q.due_date, q.locale)]] }),
    attachments: [{ filename: `${q.number}.pdf`, content: await quotePdfBuffer(q), contentType: 'application/pdf' }, ...ctx.emailFiles('quote', q.id)] }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  logSentEmail({ contact_id: q.contact_id, to, subject: subj, text: txt, attach: `${q.number}.pdf` });
  if (q.status === 'draft') db.prepare("UPDATE quotes SET status='sent', sent_at=datetime('now') WHERE id=?").run(q.id);
  res.json({ ok: true });
}));

// public quote page: the client reads it and accepts or declines
function renderQuotePage(q, { done, error, admin } = {}) {
  const co = getCompany(q.company_id), L = q.locale, cur = q.currency, acc = hexOk(co.accent) ? co.accent : '#3b6cf6';
  const items = db.prepare('SELECT * FROM quote_items WHERE quote_id=? ORDER BY sort,id').all(q.id);
  const c = billTo(q.contact_id);
  const badge = q.display_status.toUpperCase();
  const open = q.status === 'sent' && q.display_status !== 'expired';
  return `<!doctype html><html lang="${esc(L)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Quote ${esc(q.number)}</title>
<style>${pageCss(acc)}input,textarea{font:inherit;padding:9px;border:1px solid #cdd5e0;border-radius:8px;width:100%;box-sizing:border-box;margin:4px 0 10px}.decline{background:#fff;color:#a01919;border:1px solid #e3b3b3}.badge.ACCEPTED{background:#d6f5df;color:#14703a}.badge.DECLINED,.badge.EXPIRED{background:#fde0e0;color:#a01919}</style></head><body><div class="sheet">${admin ? `<p class="noprint" style="margin:0 0 14px"><a href="/#/quote/${q.id}" target="_top">← Back to the CRM</a> <span class="muted">· this is what your client sees</span></p>` : ''}
${done === 'accepted' ? '<div class="note ok noprint">Thank you — the quote has been accepted and we have been notified.</div>' : ''}
${done === 'declined' ? '<div class="note warn noprint">The quote has been declined. Thank you for letting us know.</div>' : ''}
${error ? `<div class="note warn noprint">${esc(error)}</div>` : ''}
<div class="top"><div>${co.logo ? `<img src="/logo/${co.id}?v=${co.logo_v}" alt="${esc(co.name)}" style="max-height:70px;max-width:240px;display:block;margin-bottom:8px">` : `<h1>${esc(co.name)}</h1>`}<div class="muted" style="white-space:pre-line">${co.logo ? '<b>' + esc(co.name) + '</b>\n' : ''}${esc(co.address)}${co.email ? '\n' + esc(co.email) : ''}${co.tax_id ? '\nTax ID: ' + esc(co.tax_id) : ''}</div></div>
<div class="r"><h1>QUOTE</h1><div><b>${esc(q.number)}</b> <span class="badge ${badge}">${badge}</span></div><div class="muted">Issued ${esc(fdate(q.issue_date, L))}<br>Valid until ${esc(fdate(q.valid_until, L))}</div></div></div>
<div style="margin-top:26px"><div class="muted">Prepared for</div><b>${esc(c.company || c.name)}</b>${c.company ? '<br>' + esc(c.name) : ''}<div style="white-space:pre-line">${esc(c.address)}</div></div>
<table><thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead><tbody>
${items.map(i => `<tr><td>${esc(i.description)}${ctx.lineNote(i, q, cur, L) ? `<div class="ldet">${esc(ctx.lineNote(i, q, cur, L))}</div>` : ''}${i.details ? `<div class="ldet">${esc(i.details).replace(/\n/g, '<br>')}</div>` : ''}</td><td class="r">${+i.qty}</td><td class="r">${money(i.unit_price, cur, L)}</td><td class="r">${money(ctx.lineNet(i.qty, i.unit_price, i.disc_pct, i.disc_amt), cur, L)}</td></tr>`).join('')}</tbody></table>
<div class="tot"><div><span>Subtotal</span><span>${money(q.subtotal, cur, L)}</span></div>${q.discount ? `<div><span>${esc(ctx.discountLabel(q))}</span><span>−${money(q.discount, cur, L)}</span></div>` : ''}${q.tax_rate ? `<div><span>${esc(q.tax_label)} (${+q.tax_rate}%)</span><span>${money(q.tax, cur, L)}</span></div>` : ''}<div class="big"><span>Total</span><span>${money(q.total, cur, L)}</span></div></div>
${q.notes ? `<div class="box">${esc(q.notes)}</div>` : ''}
${open ? `<form method="post" action="/quote/${esc(q.token)}/respond" class="noprint box" style="white-space:normal"><b>Your response</b><br><label>Your name<input name="name" required maxlength="120" value="${esc(c.name)}"></label><label>Comments (optional)<textarea name="note" rows="2" maxlength="1000"></textarea></label>
<button class="pay" name="action" value="accept">Accept quote</button> <button class="pay decline" name="action" value="decline">Decline</button></form>` : ''}
${q.status === 'accepted' && q.response_name ? `<p class="muted">Accepted by ${esc(q.response_name)} on ${esc(fdate((q.responded_at || '').slice(0, 10), L))}.</p>` : ''}
${q.display_status === 'expired' ? '<p class="muted">This quote has expired — please contact us for an updated one.</p>' : ''}
<p class="muted" style="margin-top:28px">${esc(co.invoice_footer)}</p><p class="noprint"><a href="/quote/${esc(q.token)}/pdf" target="_blank">Download PDF</a>${c.portal_token ? ` &nbsp;·&nbsp; <a href="/portal/${esc(c.portal_token)}">All your invoices and quotes</a>` : ''}</p>${ctx.poweredBy()}</div></body></html>`;
}
app.get('/quote/:token', wrap((req, res) => {
  const q = getQuoteBy('token', req.params.token);
  if (!q || (q.status === 'draft' && !authed(req))) return res.status(404).send('Quote not found');
  if (!authed(req) && !q.viewed_at) db.prepare("UPDATE quotes SET viewed_at=datetime('now') WHERE id=?").run(q.id);
  res.send(renderQuotePage(q, { done: req.query.done, admin: authed(req) }));
}));
app.get('/quote/:token/pdf', wrap((req, res) => {
  const q = getQuoteBy('token', req.params.token);
  if (!q || (q.status === 'draft' && !authed(req))) return res.status(404).send('Quote not found');
  sendInvoicePdf(res, q);
}));
app.post('/quote/:token/respond', express.urlencoded({ extended: false, limit: '20kb' }), wrap(async (req, res) => {
  const q = getQuoteBy('token', req.params.token);
  if (!q || q.status === 'draft') return res.status(404).send('Quote not found');
  const back = (x) => res.redirect(303, `/quote/${q.token}${x}`);
  if (q.status !== 'sent') return back('');                              // already answered
  if (q.display_status === 'expired') return res.status(409).send(renderQuotePage(q, { error: 'This quote has expired.' }));
  const action = req.body.action === 'accept' ? 'accepted' : req.body.action === 'decline' ? 'declined' : null;
  const name = String(req.body.name || '').trim().slice(0, 120), note = String(req.body.note || '').trim().slice(0, 1000);
  if (!action) return res.status(400).send('Bad request');
  if (!name) return res.status(400).send(renderQuotePage(q, { error: 'Please enter your name.' }));
  db.prepare("UPDATE quotes SET status=?, responded_at=datetime('now'), response_name=?, response_note=? WHERE id=? AND status='sent'").run(action, name, note, q.id);
  dealQuoteEvent(q.id, action);
  if (action === 'accepted' && getSettings().quote_accept_invoice === '1') {            // the client said yes: have the invoice(s) ready as drafts
    try { const pct = +getSettings().quote_accept_deposit || 0; convertQuote(getQuoteBy('id', q.id), { plan: pct ? { type: 'deposit', pct, balance_days: +getSettings().quote_accept_balance_days || 30 } : null }); } catch (e) { console.error('auto-invoice', e.message); }
  }
  const co = getCompany(q.company_id);
  if (mailOk(co.id) && co.email) sendMail({ co, to: co.email,
    subject: `Quote ${q.number} ${action} by ${name}`, text: `${name} has ${action === 'accepted' ? 'accepted' : 'declined'} quote ${q.number} (${money(q.total, q.currency, q.locale)}).\n${note ? '\nComment: ' + note + '\n' : ''}\n${cfg.BASE_URL}/#/quote/${q.id}` }).catch(e => console.error('quote notice', e.message));
  back('?done=' + action);
}));

// ---------- duplicate invoice ----------
api.post('/invoices/:id/duplicate', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  const items = db.prepare('SELECT description,details,qty,unit_price,disc_pct,disc_amt,notax FROM invoice_items WHERE invoice_id=? ORDER BY sort,id').all(inv.id);
  res.json({ id: createInvoice({ contact_id: inv.contact_id, company_id: inv.company_id, project_id: inv.project_id, currency: inv.currency, tax_rate: inv.tax_rate, tax_label: inv.tax_label, discount_pct: inv.discount_pct, discount_amt: inv.discount_amt, notes: inv.notes, items }) });
}));

// ---------- client statement (PDF) ----------
function sendStatement(c, res) {
  const co = getCompany(c.company_id), L = c.locale, open = listInvoices('WHERE i.contact_id=?', c.id).filter(i => i.status === 'sent' && i.balance > 0).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const acc = hexOk(co.accent) ? co.accent : '#3b6cf6';
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Statement – ${c.company || c.name}`, Author: co.name } });
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="statement-${c.id}.pdf"`); doc.pipe(res);
  const F = setupFonts(doc, co.name, co.address, c.name, c.company, c.address, open.map(i => i.number).join(' '), co['bank_' + 'USD'], co['bank_GBP'], co['bank_EUR']);
  let y = 50;
  if (co.logo) { try { doc.image(co.logo, 50, 45, { fit: [170, 55] }); y = 108; } catch (e) { } }
  if (y === 50) { doc.font(F.b).fontSize(18).fillColor('#000').text(co.name, 50, 50); y = 76; }
  doc.font(F.r).fontSize(9).fillColor('#555').text([co.address, co.email].filter(Boolean).join('\n'), 50, y, { width: 250 });
  doc.fillColor(acc).font(F.b).fontSize(22).text('STATEMENT', 300, 50, { width: 245, align: 'right' });
  doc.fillColor('#555').font(F.r).fontSize(9).text(`As of ${fdate(today(), L)}`, 300, 78, { width: 245, align: 'right' });
  y = Math.max(doc.y, 120) + 24;
  doc.fillColor('#000').font(F.b).fontSize(12).text(c.company || c.name, 50, y); doc.font(F.r).fontSize(10); if (c.company) doc.text(c.name); if (c.address) doc.text(c.address);
  y = doc.y + 24;
  const head = () => { doc.font(F.b).fontSize(8).fillColor('#555'); doc.text('INVOICE', 50, y); doc.text('ISSUED', 150, y); doc.text('DUE', 235, y); doc.text('STATUS', 320, y); doc.text('TOTAL', 380, y, { width: 75, align: 'right' }); doc.text('BALANCE', 465, y, { width: 80, align: 'right' }); doc.moveTo(50, y + 13).lineTo(545, y + 13).lineWidth(1.5).strokeColor(acc).stroke().lineWidth(1); y += 20; doc.font(F.r).fontSize(10).fillColor('#000'); };
  head();
  const totals = {};
  if (!open.length) doc.text('No outstanding invoices — thank you.', 50, y);
  for (const i of open) {
    if (y > 740) { doc.addPage(); y = 50; head(); }
    doc.fillColor(i.display_status === 'overdue' ? '#a01919' : '#000');
    doc.text(i.number, 50, y); doc.text(fdate(i.issue_date, L), 150, y); doc.text(fdate(i.due_date, L), 235, y); doc.text(i.display_status === 'overdue' ? 'OVERDUE' : 'Open', 320, y);
    doc.text(money(i.total, i.currency, L), 380, y, { width: 75, align: 'right' }); doc.text(money(i.balance, i.currency, L), 465, y, { width: 80, align: 'right' });
    totals[i.currency] = (totals[i.currency] || 0) + i.balance; y += 18;
  }
  doc.fillColor('#000'); y += 10;
  for (const [cur, v] of Object.entries(totals)) { doc.font(F.b).fontSize(12).text(`Total due (${cur})`, 300, y, { width: 150 }).text(money(v, cur, L), 450, y, { width: 95, align: 'right' }); y += 20; }
  const banks = [...new Set(Object.keys(totals))].map(cur => ctx.bankLines(co['bank_' + cur]) && `Pay by bank transfer (${cur})\n${ctx.bankLines(co['bank_' + cur])}`).filter(Boolean);
  if (banks.length) { y += 14; doc.font(F.r).fontSize(10); doc.text(banks.join('\n\n'), 50, y, { width: 300 }); }
  doc.end();
}
api.get('/contacts/:id/statement.pdf', wrap((req, res) => { const c = billTo(req.params.id); if (!c) throw bad('Not found', 404); sendStatement(c, res); }));

// ---------- expenses ----------
api.get('/expenses', wrap((req, res) => { const co = scope(req); res.json(db.prepare(`SELECT e.*, (SELECT name FROM companies WHERE id=e.company_id) AS issuer, (SELECT number FROM invoices WHERE id=e.invoice_id) AS invoice_number, (SELECT COALESCE(NULLIF(company,''),name) FROM contacts WHERE id=e.contact_id) AS client FROM expenses e WHERE (? IS NULL OR e.company_id=?) ORDER BY e.date DESC, e.id DESC LIMIT 1000`).all(co, co)); }));

Object.assign(ctx, {
  QUOTE_SQL, decorateQuote, sendStatement
});
};
