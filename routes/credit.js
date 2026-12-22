// Money that doesn't fit one invoice: receiving one payment across several invoices, client credit (overpayments, applying it, refunding it),
// writing off what won't be paid, and payment receipts.
// Credit and write-offs are recorded on the invoice as payments with method 'credit' / 'writeoff' so every balance stays exact;
// cash reports leave those two out (no money moved), and count credit when it arrives (kind 'overpayment') or leaves (kind 'refund').
module.exports = ctx => {
const { api, audit, bad, blank, cfg, db, fdate, getCompany, getInvoiceBy, isoDate, logEvent, mailOk, money, recordPayment, sendMail, today, token, wrap, S } = ctx;

const creditBalance = (contactId, cur) => db.prepare('SELECT COALESCE(SUM(amount),0) n FROM client_credit WHERE contact_id=? AND currency=?').get(contactId, cur).n;
const creditBalances = contactId => db.prepare('SELECT currency, SUM(amount) amount FROM client_credit WHERE contact_id=? GROUP BY currency HAVING SUM(amount)<>0 ORDER BY currency').all(contactId);
const contactOf = id => { const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(+id); if (!c) throw bad('Client not found', 404); return c; };
const amt = v => { const n = Math.round(+v); if (!Number.isFinite(n) || n <= 0 || n > 1e12) throw bad('Amount must be more than zero'); return n; };
const dateOf = d => { if (!blank(d) && !isoDate(d)) throw bad('Invalid date'); return d || today(); };
const openInvoices = (contactId, cur) => ctx.listInvoices("WHERE i.contact_id=? AND i.currency=? AND i.status='sent'", contactId, cur).filter(i => i.balance > 0).sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id);

/* ---------- receipts ---------- */
async function sendReceipt(contactId, companyId, parts, extra, cur, method) {
  const c = contactOf(contactId), co = getCompany(companyId);
  if (!+co.receipts_on || !c.email || !mailOk(co.id)) return false;
  const invs = parts.map(p => ({ ...p, inv: getInvoiceBy('id', p.invoice_id) })).filter(p => p.inv), L = invs[0]?.inv.locale || c.locale;
  const total = parts.reduce((n, p) => n + p.amount, 0) + (extra || 0), m = v => money(v, cur, L);
  const lines = invs.map(p => `${p.inv.number}: ${m(p.amount)} paid${p.inv.balance > 0 ? `, ${m(p.inv.balance)} still due` : ', now paid in full'}`);
  const text = `Hi ${ctx.firstOf ? ctx.firstOf(c) : c.name},\n\nThank you. We received your payment of ${m(total)} on ${fdate(today(), L)}.\n\n${lines.join('\n')}${extra > 0 ? `\n\n${m(extra)} more than was owed is kept as credit on your account and will be taken off your next invoice.` : ''}\n\nThanks,\n${co.from_name || co.name}`;
  const link = invs.length === 1 ? `${cfg.BASE_URL}/pay/${invs[0].inv.token}` : '';
  await sendMail({ co, to: c.email, replyTo: co.email || undefined, subject: `Payment received – thank you${invs.length === 1 ? ' (' + invs[0].inv.number + ')' : ''}`,
    ...ctx.mailParts(co, text, link, link ? 'View invoice' : '', { label: 'Payment received', amount: m(total), rows: [['Date', fdate(today(), L)], ['Method', method === 'stripe' ? 'Card / bank' : method]] }) });
  for (const p of invs) logEvent(p.invoice_id, 'receipt', 'to ' + c.email);
  return true;
}

/* ---------- receive one payment for a client: split across open invoices, the rest becomes credit ---------- */
api.get('/payments/open/:contactId', wrap((req, res) => {
  const c = contactOf(req.params.contactId), cur = S.enm(...ctx.CURRENCIES)(req.query.currency) || c.currency;
  res.json({ currency: cur, credit: creditBalance(c.id, cur), currencies: [...new Set([c.currency, ...db.prepare("SELECT DISTINCT currency FROM invoices WHERE contact_id=? AND status='sent'").all(c.id).map(r => r.currency)])],
    invoices: openInvoices(c.id, cur).map(i => ({ id: i.id, number: i.number, issue_date: i.issue_date, due_date: i.due_date, total: i.total, balance: i.balance, overdue: i.display_status === 'overdue', company_id: i.company_id })) });
}));
api.post('/payments/receive', wrap(async (req, res) => {
  const b = req.body || {}, c = contactOf(b.contact_id), cur = S.enm(...ctx.CURRENCIES)(b.currency) || c.currency, total = amt(b.amount), date = dateOf(b.date);
  const method = S.str(30)(b.method || 'bank') || 'bank', ref = S.str(200)(b.reference) || '';
  if (['credit', 'writeoff', 'stripe', 'refund'].includes(method)) throw bad('Choose how the money was paid');
  const open = new Map(openInvoices(c.id, cur).map(i => [i.id, i]));
  const allocs = (Array.isArray(b.allocations) ? b.allocations : []).filter(a => a && typeof a === 'object').map(a => ({ invoice_id: +a.invoice_id, amount: Math.round(+a.amount || 0) })).filter(a => a.amount > 0);
  let used = 0;
  for (const a of allocs) {
    const inv = open.get(a.invoice_id); if (!inv) throw bad('One of those invoices is not open for this client in ' + cur);
    if (a.amount > inv.balance) throw bad(`${inv.number} only has ${money(inv.balance, cur, inv.locale)} left to pay`);
    used += a.amount;
  }
  if (used > total) throw bad('The amounts on the invoices add up to more than the payment');
  if (new Set(allocs.map(a => a.invoice_id)).size !== allocs.length) throw bad('Each invoice can only be listed once');
  const extra = total - used;
  if (extra > 0 && !b.keep_credit) throw bad(`${money(extra, cur, c.locale)} of this payment isn't on an invoice. Tick "keep the rest as credit" or put it on an invoice.`);
  const base = ref || 'pay-' + token(5), many = allocs.length > 1;
  db.transaction(() => {
    for (const a of allocs) recordPayment(a.invoice_id, { amount: a.amount, date, method, reference: many ? `${base} · ${open.get(a.invoice_id).number}` : base });
    if (extra > 0) db.prepare("INSERT INTO client_credit (contact_id,currency,date,amount,kind,method,reference,note) VALUES (?,?,?,?,'overpayment',?,?,?)").run(c.id, cur, date, extra, method, ref, S.str(300)(b.note) || 'Paid in advance or more than was owed');
  })();
  audit('payment_received', { user: req.user, detail: `${c.name}: ${money(total, cur, c.locale)}${extra ? ', ' + money(extra, cur, c.locale) + ' to credit' : ''}`, ip: req.ip });
  let receipt = false;
  if (b.receipt) { const coId = allocs.length ? open.get(allocs[0].invoice_id).company_id : (c.company_id || db.prepare('SELECT id FROM companies ORDER BY id').get().id);
    try { receipt = await sendReceipt(c.id, coId, allocs, extra, cur, method); } catch (e) { return res.json({ ok: true, credit: creditBalance(c.id, cur), receipt: false, receipt_error: ctx.explainMailError(e) }); } }
  res.json({ ok: true, applied: used, credit_added: extra, credit: creditBalance(c.id, cur), receipt });
}));

/* ---------- client credit ---------- */
api.get('/payments/credit/:contactId', wrap((req, res) => {
  const c = contactOf(req.params.contactId);
  res.json({ balances: creditBalances(c.id), entries: db.prepare('SELECT k.*, i.number AS invoice_number FROM client_credit k LEFT JOIN invoices i ON i.id=k.invoice_id WHERE k.contact_id=? ORDER BY k.date DESC, k.id DESC LIMIT 200').all(c.id) });
}));
api.post('/invoices/:id/apply-credit', wrap((req, res) => {
  const inv = getInvoiceBy('id', +req.params.id); if (!inv) throw bad('Not found', 404);
  if (inv.status !== 'sent' || inv.balance <= 0) throw bad(inv.status === 'draft' ? 'Send the invoice first, then apply credit' : 'Nothing is owed on this invoice');
  const have = creditBalance(inv.contact_id, inv.currency); if (have <= 0) throw bad(`This client has no ${inv.currency} credit`);
  const want = req.body?.amount ? amt(req.body.amount) : Math.min(have, inv.balance);
  if (want > have) throw bad(`The client only has ${money(have, inv.currency, inv.locale)} of credit`);
  if (want > inv.balance) throw bad(`Only ${money(inv.balance, inv.currency, inv.locale)} is owed`);
  db.transaction(() => {
    recordPayment(inv.id, { amount: want, date: today(), method: 'credit', reference: 'credit-' + token(6), _internal: true });
    const pid = db.prepare("SELECT id FROM payments WHERE invoice_id=? AND method='credit' ORDER BY id DESC LIMIT 1").get(inv.id).id;
    db.prepare("INSERT INTO client_credit (contact_id,currency,date,amount,kind,invoice_id,payment_id,note) VALUES (?,?,?,?,'applied',?,?,?)").run(inv.contact_id, inv.currency, today(), -want, inv.id, pid, 'Used on ' + inv.number);
  })();
  res.json({ ok: true, applied: want, credit: creditBalance(inv.contact_id, inv.currency) });
}));
api.post('/payments/credit/:contactId/refund', wrap((req, res) => {
  const c = contactOf(req.params.contactId), b = req.body || {}, cur = S.enm(...ctx.CURRENCIES)(b.currency) || c.currency, a = amt(b.amount), have = creditBalance(c.id, cur);
  if (a > have) throw bad(`The client only has ${money(have, cur, c.locale)} of credit`);
  db.prepare("INSERT INTO client_credit (contact_id,currency,date,amount,kind,method,reference,note) VALUES (?,?,?,?,'refund',?,?,?)").run(c.id, cur, dateOf(b.date), -a, S.str(30)(b.method || 'bank') || 'bank', S.str(200)(b.reference) || '', S.str(300)(b.note) || 'Refunded to the client');
  res.json({ ok: true, credit: creditBalance(c.id, cur) });
}));
api.delete('/payments/credit/entry/:id', wrap((req, res) => {          // undo a credit you added or refunded by mistake (credit used on an invoice is undone by removing that payment)
  const k = db.prepare('SELECT * FROM client_credit WHERE id=?').get(+req.params.id); if (!k) throw bad('Not found', 404);
  if (k.kind === 'applied') throw bad('This credit was used on an invoice. Remove it from that invoice\'s payments instead.');
  if (k.amount > 0 && creditBalance(k.contact_id, k.currency) - k.amount < 0) throw bad('Some of this credit has already been used. Remove it from those invoices first.');
  if (k.kind === 'overpayment' && k.payment_id) throw bad('This came with a card payment. Remove that payment from the invoice instead.');
  db.prepare('DELETE FROM client_credit WHERE id=?').run(k.id); res.json({ ok: true });
}));

/* ---------- write off what won't be paid ---------- */
api.post('/invoices/:id/write-off', wrap((req, res) => {
  const inv = getInvoiceBy('id', +req.params.id); if (!inv) throw bad('Not found', 404);
  if (inv.status !== 'sent' || inv.balance <= 0) throw bad('Only an unpaid amount on a sent invoice can be written off');
  recordPayment(inv.id, { amount: inv.balance, date: dateOf(req.body?.date), method: 'writeoff', reference: 'writeoff-' + token(6), _internal: true });
  const note = S.str(300)(req.body?.note); if (note) logEvent(inv.id, 'note', 'Write-off: ' + note);
  res.json({ ok: true });
}));

/* ---------- voiding an invoice gives back any credit that was used on it ---------- */
const giveBack = invoiceId => {
  for (const k of db.prepare("SELECT * FROM client_credit WHERE invoice_id=? AND kind='applied'").all(invoiceId)) {
    db.prepare("INSERT INTO client_credit (contact_id,currency,date,amount,kind,invoice_id,note) VALUES (?,?,?,?,'returned',?,?)").run(k.contact_id, k.currency, today(), -k.amount, invoiceId, 'Given back: invoice voided');
  }
};

Object.assign(ctx, { creditBalance, creditBalances, sendReceipt, creditGiveBack: giveBack });
};
