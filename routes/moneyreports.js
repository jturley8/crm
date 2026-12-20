// Two invoicing reports for any period, on screen or as Excel / CSV:
//   Sales by client — per client and currency: invoices issued, billed, received, written off in the period, and what they owe now
//   Payments received — every payment in the period with method and reference, money kept as credit, refunds; totals by method and month
// Money received counts real payments (not credit moved onto an invoice, not write-offs) plus money kept as credit, less refunds.
module.exports = ctx => {
const { api, bad, db, invScoped, isoDate, scope, today, wrap } = ctx;
const { xlsx, csv } = require('../lib/xlsx');

const period = q => {
  const t = today(), from = isoDate(q.from) ? q.from : t.slice(0, 4) + '-01-01', to = isoDate(q.to) ? q.to : t;
  if (from > to) throw bad('The start date is after the end date');
  return { from, to };
};
const AUTO_REF = /^(manual|pay|credit|writeoff)-[\w]+$/;
const cleanRef = r => AUTO_REF.test(r || '') ? '' : String(r || '').replace(/^(pay-\w+) · /, '');
const METHOD = { bank: 'Bank transfer', stripe: 'Card / bank (online)', cash: 'Cash', check: 'Check', cheque: 'Cheque', card: 'Card', refund: 'Refund', paypal: 'PayPal' };
const methodName = m => METHOD[m] || (m ? m[0].toUpperCase() + m.slice(1) : 'Other');
const send = (res, fmt, name, sheets) => {
  if (fmt === 'xlsx') { res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}.xlsx"` }); return res.send(xlsx(sheets)); }
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.csv"` }); res.send(csv(sheets.flatMap((s, i) => [...(i ? [[], [s.name]] : []), ...s.rows])));
};
// the people whose credit entries belong in this company's view
const inScope = (req, contactId) => { const co = scope(req); if (!co) return true; const c = db.prepare('SELECT company_id FROM contacts WHERE id=?').get(contactId); return !c || !c.company_id || c.company_id === co; };

function salesByClient(req) {
  const { from, to } = period(req.query), invs = invScoped(req).filter(i => i.status === 'sent' || i.status === 'paid'), cur = req.query.currency || '';
  const rows = new Map(), row = (cid, c, i) => { const k = cid + '|' + c; if (!rows.has(k)) rows.set(k, { contact_id: cid, name: i.contact_company || i.contact_name || '—', person: i.contact_company ? i.contact_name : '', currency: c, invoices: 0, billed: 0, received: 0, written_off: 0, owed: 0, overdue: 0 }); return rows.get(k); };
  const byId = new Map(invs.map(i => [i.id, i]));
  for (const i of invs) {
    if (i.issue_date >= from && i.issue_date <= to) { const r = row(i.contact_id, i.currency, i); r.invoices++; r.billed += i.total - (i.credited || 0); }
    if (i.status === 'sent' && i.balance > 0) { const r = row(i.contact_id, i.currency, i); r.owed += i.balance; if (i.display_status === 'overdue') r.overdue += i.balance; }
  }
  for (const p of db.prepare("SELECT invoice_id, amount, method FROM payments WHERE date>=? AND date<=? AND method<>'credit'").all(from, to)) {
    const i = byId.get(p.invoice_id); if (!i) continue; const r = row(i.contact_id, i.currency, i);
    if (p.method === 'writeoff') r.written_off += p.amount; else r.received += p.amount;
  }
  for (const k of db.prepare("SELECT k.contact_id, k.currency, k.amount, c.name, c.company FROM client_credit k JOIN contacts c ON c.id=k.contact_id WHERE k.kind IN ('overpayment','refund') AND k.date>=? AND k.date<=?").all(from, to)) {
    if (!inScope(req, k.contact_id)) continue;
    row(k.contact_id, k.currency, { contact_company: k.company, contact_name: k.name }).received += k.amount;
  }
  const list = [...rows.values()].filter(r => (!cur || r.currency === cur) && (r.billed || r.received || r.written_off || r.owed)).sort((a, b) => a.currency.localeCompare(b.currency) || b.billed - a.billed || b.received - a.received || a.name.localeCompare(b.name));
  const totals = {}; for (const r of list) { const t = totals[r.currency] ??= { invoices: 0, billed: 0, received: 0, written_off: 0, owed: 0, overdue: 0 }; for (const k of Object.keys(t)) t[k] += r[k]; }
  return { from, to, rows: list, totals };
}
function paymentsReceived(req) {
  const { from, to } = period(req.query), co = scope(req), cur = req.query.currency || '';
  const pays = db.prepare(`SELECT p.id, p.date, p.amount, p.method, p.reference, i.id invoice_id, i.number, i.currency, c.id contact_id, COALESCE(NULLIF(c.company,''), c.name) client
    FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN contacts c ON c.id=i.contact_id WHERE p.date>=? AND p.date<=? AND p.method NOT IN ('credit','writeoff') AND (? IS NULL OR i.company_id=?)`).all(from, to, co, co)
    .map(p => ({ ...p, kind: p.amount < 0 ? 'refund' : 'payment', reference: cleanRef(p.reference) }));
  const ledger = db.prepare(`SELECT k.id, k.date, k.amount, k.method, k.reference, k.kind, k.currency, k.invoice_id, i.number, c.id contact_id, COALESCE(NULLIF(c.company,''), c.name) client
    FROM client_credit k JOIN contacts c ON c.id=k.contact_id LEFT JOIN invoices i ON i.id=k.invoice_id WHERE k.kind IN ('overpayment','refund') AND k.date>=? AND k.date<=?`).all(from, to)
    .filter(k => inScope(req, k.contact_id)).map(k => ({ ...k, kind: k.kind === 'refund' ? 'credit_refund' : 'kept_as_credit', reference: cleanRef(k.reference), number: k.kind === 'overpayment' ? '' : k.number }));
  const rows = [...pays, ...ledger].filter(r => !cur || r.currency === cur).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id).map(r => ({ ...r, method_name: methodName(r.method) }));
  const totals = {}, by_method = {}, months = {};
  for (const r of rows) {
    totals[r.currency] = (totals[r.currency] || 0) + r.amount;
    (by_method[r.currency] ??= {})[r.method_name] = (by_method[r.currency][r.method_name] || 0) + r.amount;
    (months[r.date.slice(0, 7)] ??= {})[r.currency] = (months[r.date.slice(0, 7)][r.currency] || 0) + r.amount;
  }
  // count whole months (not Dates): past 9999-12 a Date prints '+010000' and years under 100 read as 19xx, which looped forever
  const by_month = [], ym = s => +s.slice(0, 4) * 12 + +s.slice(5, 7) - 1;
  for (let n = ym(from); n <= ym(to); n++) { const m = String(Math.floor(n / 12)).padStart(4, '0') + '-' + String(n % 12 + 1).padStart(2, '0'); by_month.push({ month: m, by_currency: months[m] || {} }); }
  return { from, to, rows, totals, by_method, by_month };
}

const KIND = { payment: 'Payment', refund: 'Refund', kept_as_credit: 'Kept as credit', credit_refund: 'Credit refunded' };
api.get('/reports/sales-by-client', wrap((req, res) => {
  const r = salesByClient(req), fmt = req.query.format;
  if (fmt !== 'xlsx' && fmt !== 'csv') return res.json(r);
  const m = v => ({ money: v / 100 });
  const rows = [['Client', 'Contact', 'Currency', 'Invoices', 'Billed', 'Received', 'Written off', 'Owed now', 'Of which overdue'],
    ...r.rows.map(x => [x.name, x.person, x.currency, x.invoices, m(x.billed), m(x.received), m(x.written_off), m(x.owed), m(x.overdue)]),
    ...Object.entries(r.totals).map(([c, t]) => [{ bold: true, text: 'Total ' + c }, '', c, t.invoices, { money: t.billed / 100, bold: true }, { money: t.received / 100, bold: true }, { money: t.written_off / 100, bold: true }, { money: t.owed / 100, bold: true }, { money: t.overdue / 100, bold: true }])];
  send(res, fmt, `sales-by-client-${r.from}-to-${r.to}`, [{ name: 'Sales by client', widths: [30, 22, 9, 9, 14, 14, 12, 14, 15], rows }]);
}));
api.get('/reports/payments', wrap((req, res) => {
  const r = paymentsReceived(req), fmt = req.query.format;
  if (fmt !== 'xlsx' && fmt !== 'csv') return res.json(r);
  const rows = [['Date', 'Client', 'Invoice', 'What', 'Method', 'Reference', 'Currency', 'Amount'],
    ...r.rows.map(x => [{ date: x.date }, x.client, x.number || '', KIND[x.kind], x.method_name, x.reference, x.currency, { money: x.amount / 100 }]),
    ...Object.entries(r.totals).map(([c, v]) => [{ bold: true, text: 'Total ' + c }, '', '', '', '', '', c, { money: v / 100, bold: true }])];
  const byMethod = [['Currency', 'Method', 'Amount'], ...Object.entries(r.by_method).flatMap(([c, o]) => Object.entries(o).map(([k, v]) => [c, k, { money: v / 100 }]))];
  const curs = Object.keys(r.totals).sort(), byMonth = [['Month', ...curs], ...r.by_month.map(m => [m.month, ...curs.map(c => ({ money: (m.by_currency[c] || 0) / 100 }))])];
  send(res, fmt, `payments-received-${r.from}-to-${r.to}`, [{ name: 'Payments', widths: [12, 30, 13, 16, 20, 24, 9, 14], rows }, { name: 'By method', widths: [10, 24, 14], rows: byMethod }, { name: 'By month', widths: [10, ...curs.map(() => 14)], rows: byMonth }]);
}));
Object.assign(ctx, { salesByClient, paymentsReceived });
};
