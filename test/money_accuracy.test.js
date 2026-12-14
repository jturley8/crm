// Money accuracy: hundreds of invoices with awkward quantities, line and whole-invoice discounts, mixed tax, credit notes, partial payments,
// overpayments kept as credit, credit used, write-offs and voids. Every figure must agree everywhere:
//   the editor's sums (the browser code) = the server's totals; balance = total − credited − paid; paid/sent follows the balance;
//   the dashboard's money owed = the open balances; each statement's closing balance = open balances − credit on account.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const { boot } = require('./helpers');
let T, api;
// the browser's own sums, taken straight from app.js so the editor can't drift from the server
const src = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const pick = re => { const m = src.match(re); assert.ok(m, 'missing in app.js: ' + re); return m[0]; };
const browser = vm.runInNewContext(`${pick(/^const rnd = .*$/m)}\n${pick(/^const lineAmt = .*$/m)}\n${pick(/^const lineNetJS = .*$/m)}\n${pick(/^const docTotalsJS = [\s\S]*?^};$/m)}\n({ docTotalsJS })`);
let seed = 20261214; const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, one = a => a[Math.floor(rand() * a.length)], int = (a, b) => a + Math.floor(rand() * (b - a + 1));

before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); });
after(() => T.close());

test('every total, balance, statement and dashboard figure agrees', async () => {
  const clients = [];
  for (const [cur, country] of [['USD', 'US'], ['GBP', 'GB'], ['EUR', 'DE'], ['USD', 'US']]) clients.push((await api.post('/contacts', { name: 'Client ' + clients.length, currency: cur, country, email: `c${clients.length}@x.test` })).data.id);
  const ids = [];
  for (let n = 0; n < 160; n++) {
    const items = Array.from({ length: int(1, 5) }, () => ({ description: 'Line', qty: one([1, 1, 2, 0.5, 2.25, 3, 7.75, 0.1, 0.333, 12]), unit_price: int(1, 250000),
      ...(rand() < 0.25 ? { disc_pct: one([5, 12.5, 33.333, 50, 100]) } : rand() < 0.2 ? { disc_amt: int(1, 30000) } : {}), notax: rand() < 0.2 }));
    const body = { contact_id: one(clients), items, tax_rate: one([0, 0, 7.5, 8.25, 20, 19]), status: 'sent', issue_date: `2026-${String(int(1, 11)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`,
      ...(rand() < 0.2 ? { discount_pct: one([2.5, 10, 15]) } : rand() < 0.15 ? { discount_amt: int(1, 20000) } : {}) };
    body.due_date = body.issue_date;
    const r = await api.post('/invoices', body); assert.equal(r.status, 200, JSON.stringify(r.data));
    const inv = (await api.get('/invoices/' + r.data.id)).data;
    const b = browser.docTotalsJS(inv.items.map(i => ({ qty: i.qty, unit_price: i.unit_price, disc_pct: i.disc_pct, disc_amt: i.disc_amt, notax: !!i.notax })), inv.discount_pct, inv.discount_amt, inv.tax_rate);
    assert.equal(b.total, inv.total, `editor and server disagree on invoice ${inv.number}`); assert.equal(b.tax, inv.tax); assert.equal(b.discount, inv.discount);
    ids.push(inv.id);
  }
  // life happens to them
  for (const id of ids) {
    const inv = (await api.get('/invoices/' + id)).data, x = rand();
    if (inv.total <= 0) continue;
    if (x < 0.15) await api.post(`/invoices/${id}/credit-notes`, { items: [{ description: 'Goodwill', qty: 1, unit_price: Math.max(1, Math.floor(inv.subtotal * one([0.1, 0.5]))) }] });
    const now = (await api.get('/invoices/' + id)).data;
    if (now.balance <= 0) continue;
    const y = rand();
    if (y < 0.35) await api.post('/payments/receive', { contact_id: inv.contact_id, currency: inv.currency, amount: now.balance, date: '2026-11-20', allocations: [{ invoice_id: id, amount: now.balance }] });
    else if (y < 0.55) { const part = int(1, now.balance); await api.post('/payments/receive', { contact_id: inv.contact_id, currency: inv.currency, amount: part, allocations: [{ invoice_id: id, amount: part }] }); }
    else if (y < 0.65) await api.post('/payments/receive', { contact_id: inv.contact_id, currency: inv.currency, amount: now.balance + int(1, 5000), keep_credit: true, allocations: [{ invoice_id: id, amount: now.balance }] });
    else if (y < 0.72) await api.post(`/invoices/${id}/apply-credit`);
    else if (y < 0.77) await api.post(`/invoices/${id}/write-off`);
    else if (y < 0.80) await api.post(`/invoices/${id}/status`, { status: 'void' });
  }
  // a few refunds of credit
  for (const c of clients) { const k = (await api.get('/payments/credit/' + c)).data.balances; for (const b of k) if (b.amount > 2) await api.post(`/payments/credit/${c}/refund`, { currency: b.currency, amount: Math.floor(b.amount / 2) }); }

  // check everything
  const all = (await api.get('/invoices?company=0')).data, owed = {};
  for (const i of all) {
    const full = (await api.get('/invoices/' + i.id)).data;
    const paid = full.payments.reduce((n, p) => n + p.amount, 0);
    assert.equal(full.paid, paid, full.number);
    if (full.status === 'void') { assert.equal(full.balance, 0); continue; }
    assert.equal(full.balance, full.total - full.credited - full.paid, full.number);
    if (full.status === 'paid') assert.ok(full.balance <= 0, full.number + ' is paid but owes'); else assert.ok(full.balance > 0 || full.total <= 0, full.number + ' is open but owes nothing');
    if (full.status === 'sent') owed[full.currency] = (owed[full.currency] || 0) + full.balance;
  }
  const seen = new Set(all.map(i => i.display_status)); for (const st of ['paid', 'sent', 'overdue', 'void', 'written_off']) assert.ok(seen.has(st) || (st === 'sent' && seen.has('overdue')), 'the run covered ' + st);
  const methods = new Set(); for (const i of all) for (const p of (await api.get('/invoices/' + i.id)).data.payments) methods.add(p.method);
  for (const m of ['bank', 'credit', 'writeoff']) assert.ok(methods.has(m), 'the run covered ' + m);
  const dash = (await api.get('/dashboard')).data;
  assert.deepEqual(dash.outstanding, owed, 'dashboard money owed = the open balances');
  for (const c of clients) {
    const invs = all.filter(i => i.contact_id === c && ['sent', 'paid'].includes(i.status)), credit = (await api.get('/payments/credit/' + c)).data.balances;
    const st = (await api.get(`/contacts/${c}/statement?from=2000-01-01`)).data;
    for (const s of st.sections) {
      const want = invs.filter(i => i.currency === s.currency).reduce((n, i) => n + i.balance, 0) - (credit.find(k => k.currency === s.currency)?.amount || 0);
      assert.equal(s.closing, want, `statement for client ${c} in ${s.currency}`);
      assert.equal(s.opening, 0);
    }
    for (const k of credit) assert.ok(k.amount >= 0, 'credit never goes below zero');
  }
});
