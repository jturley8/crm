// Invoices: totals, numbering, payments; creates the /api router and its guards
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  CURRENCIES, S, addDays, audit, authUser, bad, blank, cfg, clean, db, express, getCompany, getSettings, isoDate, lineItems, logEvent, mailOk, money,
  permit, requireAuth, sendMail, today, token, wrap
} = ctx;
// ---------- invoices ----------
const INV_SQL = `SELECT i.*, c.name AS contact_name, c.company AS contact_company, c.locale AS locale,
  COALESCE((SELECT SUM(line_net(qty,unit_price,disc_pct,disc_amt)) FROM invoice_items WHERE invoice_id=i.id),0) AS subtotal,
  COALESCE((SELECT SUM(line_net(qty,unit_price,disc_pct,disc_amt)) FROM invoice_items WHERE invoice_id=i.id AND notax=0),0) AS taxable,
  COALESCE((SELECT SUM(amount) FROM payments WHERE invoice_id=i.id),0) AS paid,
  COALESCE((SELECT SUM(amount) FROM payments WHERE invoice_id=i.id AND method='writeoff'),0) AS written_off,
  COALESCE((SELECT SUM(cs + doc_tax(ct, tr)) FROM (SELECT cn.tax_rate tr, COALESCE((SELECT SUM(line_amt(qty,unit_price)) FROM credit_items WHERE credit_id=cn.id),0) cs, COALESCE((SELECT SUM(line_amt(qty,unit_price)) FROM credit_items WHERE credit_id=cn.id AND notax=0),0) ct FROM credit_notes cn WHERE cn.invoice_id=i.id)),0) AS credited,
  (SELECT name FROM companies WHERE id=i.company_id) AS issuer
  FROM invoices i JOIN contacts c ON c.id=i.contact_id`;
function decorate(r) {
  if (!r) return r;
  Object.assign(r, ctx.docTotals(r));
  r.credited = Math.round(r.credited || 0);
  r.balance = r.status === 'void' ? 0 : r.total - r.credited - r.paid;
  r.display_status = r.status === 'sent' && r.balance > 0 && r.due_date < today() ? 'overdue' : r.status === 'paid' && r.written_off > 0 ? 'written_off' : r.status;
  return r;
}
const getInvoiceBy = (col, val) => decorate(db.prepare(`${INV_SQL} WHERE i.${col}=?`).get(val));
const listInvoices = (where = '', ...p) => db.prepare(`${INV_SQL} ${where} ORDER BY i.issue_date DESC, i.id DESC`).all(...p).map(decorate);

// a number typed by hand must not be one another of your companies has used, so no two invoices you send share a number
function numberFree(num, companyId, exceptId = 0) {
  const o = db.prepare('SELECT i.id, c.name FROM invoices i JOIN companies c ON c.id=i.company_id WHERE i.number=? COLLATE NOCASE AND i.company_id<>? AND i.id<>?').get(num, companyId, exceptId);
  if (o) throw bad(`${num} is already an invoice number at ${o.name}. Use a different number, or give each company its own prefix (Companies › Numbering).`);
}
function nextNumber(companyId) {
  const co = getCompany(companyId);
  let n = co.next_invoice_number || 1, num;
  do { num = ctx.docNumber(co.invoice_prefix, n++, co.number_digits); } while (db.prepare('SELECT 1 FROM invoices WHERE number=? COLLATE NOCASE').get(num));   // never a number another company already used
  db.prepare('UPDATE companies SET next_invoice_number=? WHERE id=?').run(n, co.id);
  return num;
}
function taxFor(contact, co) {
  if (contact.country === 'GB') return { tax_label: co.gb_tax_label, tax_rate: co.gb_tax_rate };
  if (contact.country === 'US') return { tax_label: co.us_tax_label, tax_rate: co.us_tax_rate };
  return { tax_label: 'Tax', tax_rate: 0 };
}
const fxFor = cur => { const fx = JSON.parse(getSettings().fx || '{}'); return +fx[cur] || 1; };

const INV_FIELDS = {
  project_id: S.fk('projects', true), currency: S.enm(...CURRENCIES), issue_date: S.date(), due_date: S.date(), tax_rate: S.num(0, 100), tax_label: S.str(40),
  fx_rate: S.num(0.000001, 1e6), notes: S.str(5000), internal_notes: S.str(5000), number: S.str(40, true), reminders_paused: S.bool, deposit: S.int(0, 1e12), late_fee_off: S.bool,
  discount_pct: S.num(0, 100), discount_amt: S.int(0, 1e12), po_number: S.str(60),
};
const invRev = inv => ctx.docRev(inv, Object.keys(INV_FIELDS), db.prepare('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY sort,id').all(inv.id));
const createInvoice = db.transaction((d) => {
  const contact = db.prepare('SELECT * FROM contacts WHERE id=?').get(+d.contact_id);
  if (!contact) throw bad('Client not found');
  if (d.company_id && !db.prepare('SELECT 1 FROM companies WHERE id=?').get(+d.company_id)) throw bad('Company not found');
  const co = getCompany(d.company_id || contact.company_id);
  const f = clean(d, INV_FIELDS);
  if (d.status !== undefined && !['draft', 'sent'].includes(d.status)) throw bad('A new invoice must be a draft or sent');
  d = { ...d, ...f, items: lineItems(d.items || []) };
  if (d.project_id && db.prepare('SELECT contact_id FROM projects WHERE id=?').get(d.project_id).contact_id !== contact.id) throw bad('That project belongs to a different client');
  const currency = d.currency || contact.currency;
  const issue = d.issue_date || today();
  if (d.due_date && d.due_date < issue) throw bad('Due date is before the issue date');
  if (d.number) numberFree(String(d.number).trim(), co.id);
  const t = taxFor(contact, co);
  const info = db.prepare(`INSERT INTO invoices (company_id,number,contact_id,project_id,currency,issue_date,due_date,status,tax_rate,tax_label,fx_rate,notes,token,recurring_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    co.id, d.number || nextNumber(co.id), contact.id, d.project_id || null, currency, issue,
    d.due_date || addDays(issue, contact.terms_days ?? (co.default_terms_days || 30)), d.status || 'draft',
    d.tax_rate ?? t.tax_rate, d.tax_label ?? t.tax_label, d.fx_rate || fxFor(currency), d.notes || '', token(), d.recurring_id || null);
  const id = info.lastInsertRowid;
  setItems(id, d.items);
  if (f.po_number) db.prepare('UPDATE invoices SET po_number=? WHERE id=?').run(f.po_number, id);
  if (f.internal_notes) db.prepare('UPDATE invoices SET internal_notes=? WHERE id=?').run(f.internal_notes, id);
  if (f.deposit || f.late_fee_off) db.prepare('UPDATE invoices SET deposit=?, late_fee_off=? WHERE id=?').run(f.deposit || 0, f.late_fee_off || 0, id);
  if (f.discount_pct || f.discount_amt) db.prepare('UPDATE invoices SET discount_pct=?, discount_amt=? WHERE id=?').run(f.discount_pct || 0, f.discount_amt || 0, id);
  checkDeposit(id);
  logEvent(id, 'created', d.recurring_id ? 'recurring' : '');
  return id;
});
// billable expenses on an invoice: lines that carry an expense_id claim it (same client, same currency, not billed elsewhere); lines that drop it release it
function syncExpenses(invoiceId, items) {
  const eids = [...new Set(items.map(i => i.expense_id).filter(Boolean))];
  db.prepare(`UPDATE expenses SET invoice_id=NULL WHERE invoice_id=? ${eids.length ? `AND id NOT IN (${eids.map(() => '?').join(',')})` : ''}`).run(invoiceId, ...eids);
  for (const e of eids) db.prepare(`UPDATE expenses SET invoice_id=? WHERE id=? AND billable=1 AND (invoice_id IS NULL OR invoice_id=?)
    AND contact_id=(SELECT contact_id FROM invoices WHERE id=?) AND currency=(SELECT currency FROM invoices WHERE id=?)`).run(invoiceId, e, invoiceId, invoiceId, invoiceId);
  db.prepare('UPDATE invoice_items SET expense_id=NULL WHERE invoice_id=? AND expense_id IS NOT NULL AND expense_id NOT IN (SELECT id FROM expenses WHERE invoice_id=?)').run(invoiceId, invoiceId);
}
function setItems(invoiceId, items) {
  db.prepare('DELETE FROM invoice_items WHERE invoice_id=?').run(invoiceId);
  const ins = db.prepare('INSERT INTO invoice_items (invoice_id,description,qty,unit_price,sort,expense_id,details,disc_pct,disc_amt,notax,line_date,kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  items.forEach((it, i) => ins.run(invoiceId, it.description || '', +it.qty || 0, Math.round(+it.unit_price || 0), i, it.expense_id || null, it.details || '', +it.disc_pct || 0, Math.round(+it.disc_amt || 0), it.notax ? 1 : 0, it.line_date || '', it.kind || ''));
  syncExpenses(invoiceId, items);
  // link time entries (only when supplied; editing an invoice leaves existing links alone)
  const claim = db.prepare(`UPDATE time_entries SET billed_invoice_id=? WHERE id=? AND (billed_invoice_id IS NULL OR billed_invoice_id=?)
    AND project_id IN (SELECT id FROM projects WHERE contact_id=(SELECT contact_id FROM invoices WHERE id=?))`);   // only this client's time, and never time billed on another invoice
  for (const it of items) for (const tid of it.time_entry_ids || []) claim.run(invoiceId, tid, invoiceId, invoiceId);
}
const checkDeposit = id => { const i = getInvoiceBy('id', id); if (i && i.deposit > i.total) throw bad('The deposit cannot be more than the invoice total'); };
function notifyOwner(co, subject, text) {      // alerts to the company's own address; failures never affect the client
  if (!mailOk(co.id) || !co.email) return;
  sendMail({ co, to: co.email, subject, text }).catch(e => console.error('notify', e.message));
}
function recordPayment(invoiceId, p, trusted = false) {   // trusted = a verified Stripe webhook: the money has really arrived
  const inv = getInvoiceBy('id', invoiceId);
  if (!inv) throw bad('Invoice not found', 404);
  const amount = Math.round(+p.amount);
  if (!Number.isFinite(amount) || !(amount > 0) || amount > 1e12) throw bad('Amount must be a positive number');
  if (!blank(p.date) && !isoDate(p.date)) throw bad('Invalid payment date');
  if (inv.status === 'void') throw bad('Cannot record a payment on a void invoice');
  if (inv.status === 'draft' && !trusted) throw bad('This invoice is still a draft. Mark it as sent first, then record the payment');
  const method = S.str(30)(p.method || 'bank') || 'bank', ref = S.str(200)(p.reference);
  // manual entries can't exceed what is owed; a Stripe payment is always recorded because the money has actually arrived
  if (!trusted && amount > inv.balance) throw bad(`That is more than the balance due (${money(inv.balance, inv.currency, inv.locale)}). To keep the extra as credit for the client, use Receive payment.`);
  if (['credit', 'writeoff'].includes(method) && !p._internal) throw bad('Use Apply credit or Write off for that');
  const onInvoice = trusted && inv.balance > 0 && amount > inv.balance ? inv.balance : amount, extra = amount - onInvoice;   // a card payment for more than is owed: the rest is kept as credit
  try {
    const pid = db.prepare('INSERT INTO payments (invoice_id,date,amount,method,reference) VALUES (?,?,?,?,?)')
      .run(invoiceId, p.date || today(), onInvoice, method, ref || `manual-${token(6)}`).lastInsertRowid;
    if (extra > 0) db.prepare("INSERT INTO client_credit (contact_id,currency,date,amount,kind,invoice_id,payment_id,method,reference,note) VALUES (?,?,?,?,'overpayment',?,?,?,?,?)")
      .run(inv.contact_id, inv.currency, p.date || today(), extra, invoiceId, pid, method, ref || '', 'Paid more than ' + inv.number + ' needed');
  } catch (e) {
    if (!/UNIQUE/.test(e.message)) throw e;
    if (trusted) return;                                                   // webhook retry → idempotent
    const other = db.prepare('SELECT i.number FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE p.method=? AND p.reference=?').get(method, ref);
    throw bad(`A ${method} payment with reference "${ref}" is already recorded${other ? ' on invoice ' + other.number : ''}. Use a different reference (for example add the invoice number).`, 409);
  }
  if (inv.status === 'draft') db.prepare("UPDATE invoices SET status='sent' WHERE id=?").run(invoiceId);   // money has arrived, so it is no longer a draft
  logEvent(invoiceId, method === 'credit' ? 'credit_applied' : method === 'writeoff' ? 'written_off' : 'payment', method === 'credit' || method === 'writeoff' ? money(onInvoice, inv.currency, inv.locale) : `${money(onInvoice, inv.currency, inv.locale)} via ${method}${extra > 0 ? ` (${money(extra, inv.currency, inv.locale)} more kept as credit)` : ''}`);
  resync(invoiceId);
  if (trusted && ctx.sendReceipt) ctx.sendReceipt(inv.contact_id, inv.company_id, [{ invoice_id: invoiceId, amount: onInvoice }], extra, inv.currency, method).catch(e => console.error('receipt', e.message));
  if (trusted) { const co = getCompany(inv.company_id), after = getInvoiceBy('id', invoiceId); if (+co.notify_paid) notifyOwner(co, `Payment received: ${money(amount, inv.currency, inv.locale)} for ${inv.number}`, `${inv.contact_company || inv.contact_name} paid ${money(amount, inv.currency, inv.locale)} on invoice ${inv.number}.\n${after.balance > 0 ? 'Balance remaining: ' + money(after.balance, inv.currency, inv.locale) : 'The invoice is now paid in full.'}\n\n${cfg.BASE_URL}/#/invoice/${inv.id}`); }
}
// keep sent/paid in step with the real balance (after payments are added/removed or totals edited)
function resync(invoiceId) {
  const inv = getInvoiceBy('id', invoiceId);
  if (!inv || !['sent', 'paid'].includes(inv.status)) return;
  const want = inv.total > 0 && inv.balance <= 0 ? 'paid' : 'sent';
  if (want !== inv.status) { db.prepare('UPDATE invoices SET status=? WHERE id=?').run(want, inv.id); logEvent(inv.id, want === 'paid' ? (inv.written_off > 0 ? 'closed' : 'paid') : 'reopened'); }
}

const api = express.Router();
api.use(requireAuth);
api.use((req, res, next) => {                 // audit trail: every change (and every refused attempt) with who, what and when — never the request body
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const u = authUser(req);
  const auto = req.body?.autosave && db.prepare("SELECT 1 FROM audit_log WHERE user_id IS ? AND action=? AND detail=? AND status=200 AND at > datetime('now','-30 minutes')").get(u?.id ?? null, req.method, req.path);      // a draft saving itself is one line per half hour, not one per pause in typing
  res.on('finish', () => auto && res.statusCode < 400 ? 0 : audit(req.method, { user: u, detail: req.path, status: res.statusCode, ip: req.ip }));
  next();
});
api.use(permit);
api.use((req, res, next) => (req.method === 'GET' || req.method === 'HEAD' || (req.headers['content-type'] || '').includes('application/json') || ((req.path === '/data/import' || req.path === '/files') && (req.headers['content-type'] || '').startsWith('application/octet-stream') && req.get('x-crm-import') === '1')) ? next() : res.status(415).json({ error: 'JSON requests only' }));   // blocks cross-site form posts (the one file-upload route needs a custom header, which browsers will not send cross-site without permission)
const scope = req => +req.query.company || null;                       // company switcher filter
const invScoped = req => { const c = scope(req); return listInvoices().filter(i => !c || i.company_id === c); };

// search + filters shared by the invoice list and its CSV export
const clampStr = v => String(v ?? '').trim().slice(0, 100);
function filterInvoices(rows, qy) {
  const q = clampStr(qy.q).toLowerCase(), num = v => (blank(v) || !Number.isFinite(+v)) ? null : Math.round(+v * 100);
  if (qy.status) rows = rows.filter(r => r.display_status === qy.status);
  if (qy.contact_id) rows = rows.filter(r => r.contact_id == qy.contact_id);
  if (qy.company_id) rows = rows.filter(r => r.company_id == qy.company_id);
  if (qy.currency) rows = rows.filter(r => r.currency === qy.currency);
  if (isoDate(qy.from)) rows = rows.filter(r => r.issue_date >= qy.from);
  if (isoDate(qy.to)) rows = rows.filter(r => r.issue_date <= qy.to);
  const min = num(qy.min), max = num(qy.max);
  if (min !== null) rows = rows.filter(r => r.total >= min);
  if (max !== null) rows = rows.filter(r => r.total <= max);
  if (/^\d+$/.test(qy.client || '')) rows = rows.filter(r => r.contact_id == qy.client);
  if (+qy.late > 0) { const cut = new Date(Date.parse(today()) - +qy.late * 864e5).toISOString().slice(0, 10); rows = rows.filter(r => r.status === 'sent' && r.balance > 0 && r.due_date < cut); }   // overdue by more than N days
  if (isoDate(qy.paid_from) || isoDate(qy.paid_to)) {          // invoices with money received between two dates (credit used and write-offs are not money received)
    const ids = new Set(db.prepare(`SELECT DISTINCT invoice_id FROM payments WHERE method NOT IN ('credit','writeoff') AND amount>0 AND date>=? AND date<=?`).all(isoDate(qy.paid_from) ? qy.paid_from : '0000', isoDate(qy.paid_to) ? qy.paid_to : '9999').map(r => r.invoice_id));
    rows = rows.filter(r => ids.has(r.id));
  }
  if (q) {                                                       // number, client, line descriptions and details, notes (both kinds), PO, payment references: each hit says where it matched
    const like = `%${q.replace(/[%_\\]/g, '')}%`, why = new Map(), note = (id, w) => { if (!why.has(id)) why.set(id, w); };
    for (const r of db.prepare('SELECT invoice_id, description, details FROM invoice_items WHERE lower(description) LIKE ? OR lower(details) LIKE ?').all(like, like)) note(r.invoice_id, 'Line: ' + (String(r.description).toLowerCase().includes(q) ? r.description : r.details));
    for (const r of db.prepare("SELECT invoice_id, reference FROM payments WHERE lower(reference) LIKE ? AND method NOT IN ('credit','writeoff')").all(like)) note(r.invoice_id, 'Payment reference: ' + r.reference);
    const snip = (t) => { t = String(t || ''); const i = t.toLowerCase().indexOf(q); return (i > 30 ? '…' : '') + t.slice(Math.max(0, i - 30), i + q.length + 50).replace(/\s+/g, ' ') + (i + q.length + 50 < t.length ? '…' : ''); };
    rows = rows.filter(r => {
      const own = [r.number, r.contact_name, r.contact_company, r.po_number].some(v => String(v || '').toLowerCase().includes(q));
      if (own) return true;
      if (String(r.notes || '').toLowerCase().includes(q)) { r.match = 'Notes: ' + snip(r.notes); return true; }
      if (String(r.internal_notes || '').toLowerCase().includes(q)) { r.match = 'Private notes: ' + snip(r.internal_notes); return true; }
      if (why.has(r.id)) { r.match = String(why.get(r.id)).slice(0, 140); return true; }
      return false;
    });
  }
  return rows;
}
const invBase = req => req.query.contact_id ? listInvoices('WHERE i.contact_id=?', req.query.contact_id)
  : req.query.project_id ? listInvoices('WHERE i.project_id=?', req.query.project_id) : invScoped(req);
api.get('/invoices', wrap((req, res) => res.json(filterInvoices(invBase(req), req.query))));
api.get('/invoices/:id', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id);
  if (!inv) throw bad('Not found', 404);
  inv.items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY sort,id').all(inv.id);
  inv.payments = db.prepare('SELECT * FROM payments WHERE invoice_id=? ORDER BY date').all(inv.id);
  inv.revisions = db.prepare('SELECT id, at, by, total_before, total_after FROM invoice_revisions WHERE invoice_id=? ORDER BY id DESC').all(inv.id);
  inv.client_credit = ctx.creditBalance ? ctx.creditBalance(inv.contact_id, inv.currency) : 0;
  inv.receipts_on = !!+(getCompany(inv.company_id).receipts_on);
  inv.events = db.prepare('SELECT at,type,detail,by FROM invoice_events WHERE invoice_id=? ORDER BY id DESC').all(inv.id);
  inv.plan = inv.plan_quote_id ? db.prepare('SELECT id,number,plan_part,plan_parts,issue_date,status FROM invoices WHERE plan_quote_id=? ORDER BY plan_part').all(inv.plan_quote_id).map(p => ({ ...p, total: (getInvoiceBy('id', p.id) || {}).total })) : [];
  inv.credit_notes = db.prepare('SELECT id,number,date,reason FROM credit_notes WHERE invoice_id=? ORDER BY id').all(inv.id).map(c => ({ ...c, total: ctx.creditTotals(c.id).total }));
  inv.pay_url = `${cfg.BASE_URL}/pay/${inv.token}`; inv.rev = invRev(inv);
  res.json(inv);
}));
api.post('/invoices', wrap((req, res) => { const { recurring_id, ...body } = req.body || {}; void recurring_id;
  try { res.json({ id: createInvoice(body) }); } catch (e) { if (/UNIQUE/.test(e.message)) throw bad('That invoice number is already used by this company'); throw e; } }));   // recurring_id is set only by the recurring-billing job
api.put('/invoices/:id', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id);
  if (!inv) throw bad('Not found', 404);
  ctx.freshDoc(req.body, inv, req.body.rev && invRev(inv), 'invoice');
  if (inv.status === 'void') throw bad('Void invoices cannot be edited');
  const f = clean(req.body, INV_FIELDS);
  if ('number' in f) {                       // the number can change only before the invoice goes out; after that, void it and issue a new one
    f.number = String(f.number || '').trim();
    if (!f.number) throw bad('The invoice needs a number');
    if (f.number === inv.number) delete f.number;
    else if (inv.status !== 'draft') throw bad('The number can only be changed while the invoice is a draft. To correct a sent invoice, void it and issue a new one.');
    else numberFree(f.number, inv.company_id, inv.id);
  }
  const items = req.body.items !== undefined ? lineItems(req.body.items) : null;
  if (f.currency && f.currency !== inv.currency && db.prepare('SELECT 1 FROM payments WHERE invoice_id=?').get(inv.id)) throw bad('The currency cannot be changed once a payment has been recorded');
  if (f.project_id && db.prepare('SELECT contact_id FROM projects WHERE id=?').get(f.project_id).contact_id !== inv.contact_id) throw bad('That project belongs to a different client');
  if ((f.due_date || inv.due_date) < (f.issue_date || inv.issue_date)) throw bad('Due date is before the issue date');
  // a sent invoice: keep what it looked like before, so the change is on record (the client may already have the old one)
  const shape = i => JSON.stringify([i.currency, i.issue_date, i.due_date, +i.tax_rate, i.tax_label, i.notes, +i.discount_pct || 0, +i.discount_amt || 0, +i.deposit || 0, i.po_number || '',
    db.prepare('SELECT description,qty,unit_price,details,disc_pct,disc_amt,notax,line_date,kind FROM invoice_items WHERE invoice_id=? ORDER BY sort,id').all(i.id)]);
  const beforeShape = inv.status !== 'draft' ? shape(inv) : null;
  let revised = false;
  try {
    db.transaction(() => {
      if (Object.keys(f).length) db.prepare(`UPDATE invoices SET ${Object.keys(f).map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(f), inv.id);
      if (f.number) logEvent(inv.id, 'number_changed', `${inv.number} → ${f.number}`);
      if (items) setItems(inv.id, items);
      checkDeposit(inv.id);
      { const after = getInvoiceBy('id', inv.id); if (inv.status !== 'draft' && after.balance < 0) throw bad(`That makes the total less than what has already been paid or credited (${money(after.paid + after.credited, inv.currency, inv.locale)}). Remove a payment first, or issue a credit note.`); }
      if (inv.paid > 0) { const after = getInvoiceBy('id', inv.id); if (after.total !== inv.total) logEvent(inv.id, 'edited_after_payment', `${money(inv.total, inv.currency, inv.locale)} → ${money(after.total, inv.currency, inv.locale)}`); }   // visible in the history
      if (beforeShape) { const after = getInvoiceBy('id', inv.id);
        if (shape(after) !== beforeShape) {
          const snap = { ...Object.fromEntries(['number', 'currency', 'issue_date', 'due_date', 'tax_rate', 'tax_label', 'notes', 'discount_pct', 'discount_amt', 'deposit', 'po_number', 'subtotal', 'tax', 'total'].map(k => [k, inv[k]])), items: JSON.parse(beforeShape).at(-1) };
          db.prepare('INSERT INTO invoice_revisions (invoice_id,by,total_before,total_after,snapshot) VALUES (?,?,?,?,?)').run(inv.id, ctx.actor.getStore()?.name || '', inv.total, after.total, JSON.stringify(snap));
          logEvent(inv.id, 'revised', after.total !== inv.total ? `${money(inv.total, inv.currency, inv.locale)} → ${money(after.total, inv.currency, inv.locale)}` : 'details changed, same total');
          revised = { total_changed: after.total !== inv.total };
        } }
      resync(inv.id);
    })();
  } catch (e) { if (/UNIQUE/.test(e.message)) throw bad('That invoice number is already used by this company'); throw e; }
  res.json({ ok: true, revised, rev: invRev(getInvoiceBy('id', inv.id)) });
}));
api.post('/invoices/:id/status', wrap((req, res) => {
  const st = req.body.status;
  if (!['draft', 'sent', 'void'].includes(st)) throw bad('Invalid status');
  const before = getInvoiceBy('id', req.params.id);
  if (!before) throw bad('Not found', 404);
  if (st === 'draft' && before.paid > 0) throw bad('An invoice with payments cannot go back to draft');
  if (st === 'draft' && before.status === 'void') throw bad('A void invoice cannot be reopened');
  if (st === 'void' && before.status !== 'void') {         // money that really arrived must stay on the client's statement; credit used and write-offs are not money, and are undone by voiding
    const cash = db.prepare("SELECT COALESCE(SUM(amount),0) n FROM payments WHERE invoice_id=? AND method NOT IN ('credit','writeoff')").get(before.id).n;
    if (cash) throw bad(`${before.number} has ${money(cash, before.currency, before.locale)} of payments on it, and voiding it would hide them from the client's statement. To cancel the work, issue a credit note and refund it. If the payment was a mistake, remove it from the invoice first.`);
  }
  db.prepare(`UPDATE invoices SET status=?${st === 'draft' ? '' : ", send_on='', send_mail=''"} WHERE id=?`).run(st, req.params.id);   // leaving draft cancels any scheduled send
  if (before && before.status !== st) logEvent(req.params.id, st === 'sent' ? 'sent' : st === 'void' ? 'void' : 'draft');
  if (st === 'void' && before.status !== 'void' && ctx.creditGiveBack) ctx.creditGiveBack(+req.params.id);
  if (st === 'void') { ctx.blocksInvoiceGone(+req.params.id); db.prepare('UPDATE time_entries SET billed_invoice_id=NULL WHERE billed_invoice_id=?').run(req.params.id); db.prepare('UPDATE expenses SET invoice_id=NULL WHERE invoice_id=?').run(req.params.id); }
  resync(+req.params.id);
  res.json({ ok: true });
}));
api.delete('/invoices/:id', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id);
  if (!inv) throw bad('Not found', 404);
  if (inv.status !== 'draft') throw bad('Only drafts can be deleted — void it instead');
  const undo = ctx.trash('invoice', inv.id, `${inv.number}, ${inv.contact_company || inv.contact_name}`, () => {
  ctx.blocksInvoiceGone(inv.id); db.prepare('DELETE FROM hour_blocks WHERE invoice_id=?').run(inv.id);
  db.prepare('UPDATE time_entries SET billed_invoice_id=NULL WHERE billed_invoice_id=?').run(inv.id);
  db.prepare('DELETE FROM invoices WHERE id=?').run(inv.id);
  });
  res.json({ ok: true, undo });
}));
api.get('/invoices/:id/revisions/:rid', wrap((req, res) => {
  const r = db.prepare('SELECT * FROM invoice_revisions WHERE id=? AND invoice_id=?').get(+req.params.rid, +req.params.id); if (!r) throw bad('Not found', 404);
  res.json({ ...r, snapshot: JSON.parse(r.snapshot) });
}));
api.post('/invoices/:id/payments', wrap((req, res) => { recordPayment(+req.params.id, req.body); res.json({ ok: true }); }));
api.delete('/payments/:id', wrap((req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id=?').get(req.params.id);
  if (!p) throw bad('Not found', 404);
  const inv = getInvoiceBy('id', p.invoice_id);
  if (inv.status === 'void') throw bad('This invoice is void, so its payments are kept as a record. Record a refund instead if money was returned.');
  const spent = ctx.creditBalance ? ctx.creditBalance(inv.contact_id, inv.currency) : 0, made = db.prepare("SELECT COALESCE(SUM(amount),0) n FROM client_credit WHERE payment_id=? AND kind='overpayment'").get(p.id).n;
  if (made > spent) throw bad(`This payment left ${money(made, inv.currency, inv.locale)} of credit that has since been used. Remove where it was used first.`);
  db.transaction(() => { db.prepare('DELETE FROM client_credit WHERE payment_id=?').run(p.id); db.prepare('DELETE FROM payments WHERE id=?').run(p.id); })();
  logEvent(p.invoice_id, p.method === 'credit' ? 'credit_removed' : p.method === 'writeoff' ? 'writeoff_undone' : 'payment_removed', money(p.amount, inv.currency, inv.locale));
  resync(p.invoice_id);
  res.json({ ok: true });
}));

Object.assign(ctx, {
  api, clampStr, createInvoice, filterInvoices, getInvoiceBy, invBase, invScoped, listInvoices, notifyOwner, recordPayment, resync, scope, taxFor
});
};
