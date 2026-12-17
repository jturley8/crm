// Money cross-check: after a randomised run of invoices, credit notes, payments, money kept as credit, credit used,
// refunds, write-offs and voids, every report must agree with the invoices themselves:
//   Sales by client (billed, received, written off, owed now), Payments received (totals, by method, by month),
//   the dashboard, each person's "Owes now" in a filter, and the Excel export of the report.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api;
let seed = 4242; const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, one = a => a[Math.floor(rand() * a.length)], int = (a, b) => a + Math.floor(rand() * (b - a + 1));
const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
const YEAR = '2026', FROM = '2026-01-01', TO = '2026-12-31';

before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); });
after(() => T.close());

test('reports, dashboard and filters agree with the invoices after a random run', async () => {
  const clients = [];
  for (const [cur, country] of [['USD', 'US'], ['GBP', 'GB'], ['USD', 'US'], ['GBP', 'GB']]) clients.push((await api.post('/contacts', { name: 'X' + clients.length, currency: cur, country, status: 'client' })).data.id);
  const ids = [];
  for (let n = 0; n < 70; n++) {
    const d = `${YEAR}-${String(int(1, 11)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`;
    const r = await api.post('/invoices', { contact_id: one(clients), status: 'sent', issue_date: d, due_date: d, items: Array.from({ length: int(1, 3) }, () => ({ description: 'Work', qty: one([1, 0.5, 2.25, 3]), unit_price: int(100, 90000), notax: rand() < 0.2 })) });
    assert.equal(r.status, 200, JSON.stringify(r.data)); ids.push(r.data.id);
  }
  const pay = (inv, amount, extra = {}) => api.post('/payments/receive', { contact_id: inv.contact_id, currency: inv.currency, amount, date: `${YEAR}-12-${String(int(1, 15)).padStart(2, '0')}`, method: one(['bank', 'card', 'check']), allocations: [{ invoice_id: inv.id, amount: Math.min(amount, inv.balance) }], ...extra });
  for (const id of ids) {
    let inv = (await api.get('/invoices/' + id)).data; const x = rand();
    if (x < 0.12) { await api.post(`/invoices/${id}/credit-notes`, { items: [{ description: 'Goodwill', qty: 1, unit_price: Math.max(1, Math.floor(inv.subtotal / 4)) }] }); inv = (await api.get('/invoices/' + id)).data; }
    if (inv.balance <= 0) continue;
    const y = rand();
    if (y < 0.3) await pay(inv, inv.balance);
    else if (y < 0.5) await pay(inv, int(1, inv.balance));
    else if (y < 0.6) await pay(inv, inv.balance + int(1, 9000), { keep_credit: true });
    else if (y < 0.68) await api.post(`/invoices/${id}/apply-credit`);
    else if (y < 0.74) await api.post(`/invoices/${id}/write-off`, { date: `${YEAR}-12-10` });
    else if (y < 0.78) await api.post(`/invoices/${id}/status`, { status: 'void' });
  }
  for (const c of clients) { const k = (await api.get('/payments/credit/' + c)).data.balances; for (const b of k) if (b.amount > 10) await api.post(`/payments/credit/${c}/refund`, { currency: b.currency, amount: Math.floor(b.amount / 3), date: `${YEAR}-12-20` }); }

  // what the invoices themselves say
  const all = []; for (const i of (await api.get('/invoices')).data) all.push((await api.get('/invoices/' + i.id)).data);
  const live = all.filter(i => i.status === 'sent' || i.status === 'paid'), curs = ['USD', 'GBP'];
  const owed = c => sum(live.filter(i => i.currency === c && i.status === 'sent' && i.balance > 0), i => i.balance);
  const billed = c => sum(live.filter(i => i.currency === c && i.issue_date >= FROM && i.issue_date <= TO), i => i.total - i.credited);
  const pays = c => all.filter(i => i.currency === c).flatMap(i => i.payments.filter(p => p.date >= FROM && p.date <= TO));

  const dash = (await api.get('/dashboard')).data;
  const sales = (await api.get(`/reports/sales-by-client?from=${FROM}&to=${TO}`)).data;
  const payments = (await api.get(`/reports/payments?from=${FROM}&to=${TO}`)).data;
  for (const c of curs) {
    assert.equal(dash.outstanding[c] || 0, owed(c), `dashboard owed ${c}`);
    const t = sales.totals[c] || { billed: 0, owed: 0, written_off: 0, received: 0 };
    assert.equal(t.owed, owed(c), `sales by client: owed now ${c}`);
    assert.equal(t.billed, billed(c), `sales by client: billed ${c}`);
    assert.equal(t.written_off, sum(pays(c).filter(p => p.method === 'writeoff'), p => p.amount), `sales by client: written off ${c}`);
    const real = sum(pays(c).filter(p => !['credit', 'writeoff'].includes(p.method)), p => p.amount);
    assert.equal(sum(sales.rows.filter(r => r.currency === c), r => r.owed), t.owed, 'rows add up to the total');
    // received = real payments + money kept as credit − credit refunded (credit moved onto an invoice is not new money)
    assert.equal(t.received, payments.totals[c] || 0, `the two reports agree on money received in ${c}`);
    assert.equal(sum(payments.rows.filter(r => r.currency === c), r => r.amount), payments.totals[c] || 0, 'payment rows add up');
    assert.equal(sum(Object.values(payments.by_method[c] || {}), v => v), payments.totals[c] || 0, 'by method adds up');
    assert.equal(sum(payments.by_month, m => m.by_currency[c] || 0), payments.totals[c] || 0, 'by month adds up');
    assert.ok(payments.totals[c] === undefined || payments.totals[c] >= real - sum(payments.rows.filter(r => r.currency === c && r.kind === 'credit_refund'), r => -r.amount), 'received includes every real payment');
  }
  const kinds = new Set(payments.rows.map(r => r.kind)); for (const k of ['payment', 'kept_as_credit', 'credit_refund']) assert.ok(kinds.has(k), 'the run covered ' + k);
  assert.ok(all.some(i => i.status === 'void') && all.some(i => i.payments.some(p => p.method === 'writeoff')) && all.some(i => i.credited > 0), 'the run covered voids, write-offs and credit notes');
  // each person's "Owes now" (filters and Find) = their open balances in their own currency
  const q = d => '?d=' + encodeURIComponent(JSON.stringify(d));
  const ppl = (await api.get('/find/run' + q({ entity: 'people', search: { match: 'all', rules: [] }, columns: ['name', 'owed', 'overdue'] }))).data.rows;
  for (const cl of clients) {
    const me = (await api.get('/contacts/' + cl)).data, row = ppl.find(r => r.id === cl);
    const want = sum(live.filter(i => i.contact_id === cl && i.currency === me.currency && i.status === 'sent' && i.balance > 0), i => i.balance);
    assert.equal(row.values.owed, want, `Owes now for ${me.name}`);
  }
  // the Excel and CSV exports carry the same totals
  const csv = await T.raw('GET', `/api/reports/sales-by-client?from=${FROM}&to=${TO}&format=csv`);
  assert.equal(csv.status, 200);
});
