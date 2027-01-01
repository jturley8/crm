// Export for your accountant: invoices (and credit notes) as Xero's sales-invoice import file or a QuickBooks Online invoice import file,
// plus a plain payments list. Amounts are exact: a line with a discount goes out as one unit at its net price, so the files add up to the CRM.
module.exports = ctx => {
const { api, bad, blank, csvCell, db, getSettings, listInvoices, lineNet, setSetting, today, wrap } = ctx;

const PREFS = { account: ['acct_account', '200'], tax_yes: ['acct_tax_yes', ''], tax_no: ['acct_tax_no', ''], datefmt: ['acct_datefmt', ''] };
const prefsOf = () => { const s = getSettings(); return Object.fromEntries(Object.entries(PREFS).map(([k, [key, def]]) => [k, s[key] ?? def])); };
const csv = (head, rows) => '﻿' + [head.join(','), ...rows.map(r => head.map(h => csvCell(r[h])).join(','))].join('\r\n');
const amt = m => (Math.round(m) / 100).toFixed(2);
const qtyStr = q => String(Math.round(q * 10000) / 10000);

// each invoice line as it should reach the books: after its own discount and its share of a whole-invoice discount
function exportLines(inv, items) {
  const nets = items.map(i => lineNet(i.qty, i.unit_price, i.disc_pct, i.disc_amt)), sub = nets.reduce((a, b) => a + b, 0);
  let left = inv.discount || 0;
  return items.map((it, k) => {
    const share = !inv.discount ? 0 : k === items.length - 1 ? left : sub > 0 ? Math.round(inv.discount * nets[k] / sub) : 0; left -= share;
    const net = nets[k] - share, plain = net === Math.round(it.qty * it.unit_price);
    const desc = [it.description, ctx.RT.plain(it.details)].filter(Boolean).join(' — ').replace(/\s+/g, ' ').trim() || 'Services';
    return plain ? { desc, qty: qtyStr(it.qty), unit: amt(it.unit_price), net, taxed: !+it.notax }
      : { desc: `${desc} (${qtyStr(it.qty)} × ${amt(it.unit_price)}, after discount)`, qty: '1', unit: amt(net), net, taxed: !+it.notax };
  });
}
function pick(q) {
  const from = blank(q.from) ? '' : String(q.from), to = blank(q.to) ? today() : String(q.to), co = +q.company_id || null;
  if ((from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw bad('Choose valid dates');
  const invs = listInvoices("WHERE i.status IN ('sent','paid') AND (?='' OR i.issue_date>=?) AND i.issue_date<=? AND (? IS NULL OR i.company_id=?)", from, from, to, co, co).reverse();
  return { from, to, co, invs };
}
const fmtDate = (iso, f) => { const [y, m, d] = iso.split('-'); return f === 'mdy' ? `${m}/${d}/${y}` : f === 'dmy' ? `${d}/${m}/${y}` : iso; };

const XERO = ['*ContactName', 'EmailAddress', 'POAddressLine1', 'POAddressLine2', 'POAddressLine3', 'POAddressLine4', 'POCity', 'PORegion', 'POPostalCode', 'POCountry', '*InvoiceNumber', 'Reference', '*InvoiceDate', '*DueDate', 'Total', 'InventoryItemCode', '*Description', '*Quantity', '*UnitAmount', 'Discount', '*AccountCode', '*TaxType', 'TaxAmount', 'TrackingName1', 'TrackingOption1', 'TrackingName2', 'TrackingOption2', 'Currency', 'BrandingTheme'];
const QBO = ['InvoiceNo', 'Customer', 'InvoiceDate', 'DueDate', 'Terms', 'Memo', 'Item(Product/Service)', 'ItemDescription', 'ItemQuantity', 'ItemRate', 'ItemAmount', 'Taxable', 'TaxRate', 'Currency'];
const PAY = ['Date', 'InvoiceNumber', 'Customer', 'Amount', 'Currency', 'Method', 'Reference'];

function build(q) {
  const p = { ...prefsOf(), ...Object.fromEntries(Object.keys(PREFS).filter(k => q[k] !== undefined).map(k => [k, String(q[k]).slice(0, 60)])) };
  if (!['xero', 'quickbooks', 'payments'].includes(q.format)) throw bad('Choose Xero, QuickBooks or payments');
  const fmt = q.format;
  const df = ['iso', 'dmy', 'mdy'].includes(p.datefmt) ? p.datefmt : (getSettings().base_currency === 'USD' ? 'mdy' : 'dmy');
  const { from, to, co, invs } = pick(q), rows = [];
  const contactOf = id => db.prepare('SELECT * FROM contacts WHERE id=?').get(id);
  const who = c => (c.company || c.name || '').trim();
  if (fmt === 'payments') {
    const pays = db.prepare(`SELECT p.*, i.number, i.currency, c.name, c.company FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN contacts c ON c.id=i.contact_id
      WHERE (?='' OR p.date>=?) AND p.date<=? AND (? IS NULL OR i.company_id=?) ORDER BY p.date, p.id`).all(from, from, to, co, co);
    for (const x of pays) rows.push({ Date: fmtDate(x.date, df), InvoiceNumber: x.number, Customer: who(x), Amount: amt(x.amount), Currency: x.currency, Method: x.method, Reference: x.reference && !x.reference.startsWith('manual-') ? x.reference : '' });
    return { name: `payments-${from || 'start'}-to-${to}.csv`, body: csv(PAY, rows), count: rows.length };
  }
  for (const inv of invs) {
    const c = contactOf(inv.contact_id), items = db.prepare("SELECT * FROM invoice_items WHERE invoice_id=? AND kind='' ORDER BY sort,id").all(inv.id);
    const lines = exportLines(inv, items).filter(l => l.net !== 0 || items.length === 1);
    const project = inv.project_id ? db.prepare('SELECT name FROM projects WHERE id=?').get(inv.project_id)?.name || '' : '';
    for (const l of lines) {
      if (fmt === 'xero') rows.push({ '*ContactName': who(c), EmailAddress: c.email, POAddressLine1: c.street || c.address, POAddressLine2: c.address2, POCity: c.city, PORegion: c.region, POPostalCode: c.postcode, POCountry: c.country,
        '*InvoiceNumber': inv.number, Reference: project, '*InvoiceDate': fmtDate(inv.issue_date, df), '*DueDate': fmtDate(inv.due_date, df), '*Description': l.desc, '*Quantity': l.qty, '*UnitAmount': l.unit,
        '*AccountCode': p.account, '*TaxType': l.taxed && inv.tax_rate ? p.tax_yes || `${inv.tax_label} ${+inv.tax_rate}%` : p.tax_no || 'Tax Exempt', Currency: inv.currency });
      else rows.push({ InvoiceNo: inv.number, Customer: who(c), InvoiceDate: fmtDate(inv.issue_date, df), DueDate: fmtDate(inv.due_date, df), Memo: project, 'Item(Product/Service)': 'Services', ItemDescription: l.desc,
        ItemQuantity: l.qty, ItemRate: l.unit, ItemAmount: amt(l.net), Taxable: l.taxed && inv.tax_rate ? 'Y' : 'N', TaxRate: l.taxed && inv.tax_rate ? p.tax_yes || `${+inv.tax_rate}%` : '', Currency: inv.currency });
    }
  }
  if (fmt === 'xero' && q.credits !== '0') {     // Xero takes a credit note in the same file as an invoice with a negative total
    for (const cn of db.prepare(`SELECT cn.*, i.number AS inv_number FROM credit_notes cn JOIN invoices i ON i.id=cn.invoice_id WHERE (?='' OR cn.date>=?) AND cn.date<=? AND (? IS NULL OR cn.company_id=?) ORDER BY cn.date, cn.id`).all(from, from, to, co, co)) {
      const c = contactOf(cn.contact_id);
      for (const it of db.prepare('SELECT * FROM credit_items WHERE credit_id=? ORDER BY sort,id').all(cn.id))
        rows.push({ '*ContactName': who(c), EmailAddress: c.email, '*InvoiceNumber': cn.number, Reference: `Credit for ${cn.inv_number}`, '*InvoiceDate': fmtDate(cn.date, df), '*DueDate': fmtDate(cn.date, df),
          '*Description': [it.description, ctx.RT.plain(it.details)].filter(Boolean).join(' — ').replace(/\s+/g, ' '), '*Quantity': qtyStr(-it.qty), '*UnitAmount': amt(it.unit_price), '*AccountCode': p.account,
          '*TaxType': !+it.notax && cn.tax_rate ? p.tax_yes || `${cn.tax_label} ${+cn.tax_rate}%` : p.tax_no || 'Tax Exempt', Currency: cn.currency });
    }
  }
  return { name: `${fmt}-invoices-${from || 'start'}-to-${to}.csv`, body: csv(fmt === 'xero' ? XERO : QBO, rows), count: new Set(rows.map(r => r['*InvoiceNumber'] || r.InvoiceNo)).size, rows: rows.length };
}

api.get('/accounting/export', wrap((req, res) => {
  const out = build(req.query);
  if (req.query.preview === '1') return res.json({ name: out.name, documents: out.count, rows: out.rows ?? out.count, prefs: prefsOf() });
  for (const k of Object.keys(PREFS)) if (req.query[k] !== undefined) setSetting(PREFS[k][0], String(req.query[k]).slice(0, 60));   // remembered for next time
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${out.name}"`);
  res.send(out.body);
}));
api.get('/accounting/prefs', wrap((req, res) => res.json(prefsOf())));

Object.assign(ctx, { exportLines });
};
