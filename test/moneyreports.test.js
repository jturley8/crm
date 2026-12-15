const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, A, B, a1, a2, b1;
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login();
  A = (await api.post('/contacts', { name: 'Ann Able', company: 'Able Ltd', currency: 'USD', country: 'US' })).data.id;
  B = (await api.post('/contacts', { name: 'Bo Brit', currency: 'GBP', country: 'GB' })).data.id;
  const inv = async (c, amt, d, x = {}) => (await api.post('/invoices', { contact_id: c, status: 'sent', issue_date: d, due_date: d, items: [{ description: x.line || 'Work', qty: 1, unit_price: amt }], notes: x.notes, internal_notes: x.priv })).data.id;
  a1 = await inv(A, 100000, '2026-03-01', { line: 'Microsoft Defender rollout' });
  a2 = await inv(A, 50000, '2026-04-10', { priv: 'Chase via Sally in accounts' });
  b1 = await inv(B, 80000, '2026-03-15', { notes: 'Thanks for the quick turnaround' });
  await inv(A, 9999, '2025-12-01');                                                              // last year: not billed in the period, but still owed
  await api.post('/payments/receive', { contact_id: A, currency: 'USD', amount: 120000, date: '2026-03-20', method: 'bank', reference: 'WIRE-778', keep_credit: true, allocations: [{ invoice_id: a1, amount: 100000 }] });   // 200 kept as credit
  await api.post('/payments/receive', { contact_id: B, currency: 'GBP', amount: 30000, date: '2026-05-02', method: 'check', reference: 'CHQ 1021', allocations: [{ invoice_id: b1, amount: 30000 }] });
  assert.equal((await api.post(`/payments/credit/${A}/refund`, { currency: 'USD', amount: 5000, date: '2026-06-15' })).status, 200);   // 50 of the 200 credit paid back
  await api.post(`/invoices/${a2}/apply-credit`);                                               // the other 150 moved onto an invoice: not new money
  await api.post(`/invoices/${b1}/write-off`, { date: '2026-06-01' });
});
after(() => T.close());

test('sales by client adds up for a period', async () => {
  const r = (await api.get('/reports/sales-by-client?from=2026-01-01&to=2026-12-31')).data;
  const a = r.rows.find(x => x.contact_id === A && x.currency === 'USD'), b = r.rows.find(x => x.contact_id === B);
  assert.equal(a.name, 'Able Ltd'); assert.equal(a.person, 'Ann Able');
  assert.deepEqual([a.invoices, a.billed, a.received, a.written_off, a.owed], [2, 150000, 120000 - 5000, 0, 50000 - 15000 + 9999]);   // received: 1,200 in, 50 refunded; owed now includes last year's
  assert.deepEqual([b.invoices, b.billed, b.received, b.written_off, b.owed], [1, 96000, 30000, 66000, 0]);
  assert.deepEqual(r.totals.GBP, { invoices: 1, billed: 96000, received: 30000, written_off: 66000, owed: 0, overdue: 0 });
  const q1 = (await api.get('/reports/sales-by-client?from=2026-01-01&to=2026-03-31')).data;
  assert.equal(q1.rows.find(x => x.contact_id === A).billed, 100000, 'only what was issued in the period');
  assert.equal((await api.get('/reports/sales-by-client?from=2026-05-01&to=2026-01-01')).status, 400);
});

test('payments received lists each payment, credit kept and refunds, with totals by method and month', async () => {
  const r = (await api.get('/reports/payments?from=2026-01-01&to=2026-12-31')).data;
  const kinds = r.rows.map(x => [x.date, x.kind, x.amount, x.reference, x.method_name]);
  assert.deepEqual(kinds, [
    ['2026-06-15', 'credit_refund', -5000, '', 'Bank transfer'],
    ['2026-05-02', 'payment', 30000, 'CHQ 1021', 'Check'],
    ['2026-03-20', 'payment', 100000, 'WIRE-778', 'Bank transfer'],
    ['2026-03-20', 'kept_as_credit', 20000, 'WIRE-778', 'Bank transfer']]);
  assert.deepEqual(r.totals, { USD: 115000, GBP: 30000 });
  assert.equal(r.by_method.USD['Bank transfer'], 115000);
  assert.equal(r.by_month.length, 12); assert.deepEqual(r.by_month[2].by_currency, { USD: 120000 });
});

test('both export to Excel and CSV', async () => {
  for (const u of ['/reports/sales-by-client?from=2026-01-01&to=2026-12-31', '/reports/payments?from=2026-01-01&to=2026-12-31']) {
    const x = await T.raw('GET', '/api' + u + '&format=xlsx'); assert.equal(x.status, 200);
    assert.match(x.headers.get('content-type'), /spreadsheetml/); const buf = Buffer.from(await x.arrayBuffer()); assert.equal(buf.slice(0, 2).toString(), 'PK');
    const c = await T.raw('GET', '/api' + u + '&format=csv'); const t = await c.text(); assert.match(c.headers.get('content-type'), /text\/csv/); assert.ok(t.split('\n').length > 3, t);
  }
  const t = await (await T.raw('GET', '/api/reports/sales-by-client?from=2026-01-01&to=2026-12-31&format=csv')).text();
  assert.match(t, /Able Ltd,Ann Able,USD,2,1500\.00,1150\.00,0\.00,449\.99/);
});

test('invoice search finds line items, private notes and payment references; new filters work', async () => {
  const s = async q => (await api.get('/invoices?' + new URLSearchParams(q))).data;
  let r = await s({ q: 'defender' }); assert.deepEqual(r.map(i => i.id), [a1]); assert.match(r[0].match, /^Line: Microsoft Defender rollout/);
  r = await s({ q: 'sally' }); assert.deepEqual(r.map(i => i.id), [a2]); assert.match(r[0].match, /^Private notes: Chase via Sally/);
  r = await s({ q: 'wire-778' }); assert.deepEqual(r.map(i => i.id), [a1]); assert.match(r[0].match, /Payment reference: WIRE-778/);
  r = await s({ q: 'turnaround' }); assert.deepEqual(r.map(i => i.id), [b1]);
  assert.deepEqual((await s({ client: B })).map(i => i.id), [b1]);
  assert.deepEqual((await s({ paid_from: '2026-05-01', paid_to: '2026-05-31' })).map(i => i.id), [b1], 'paid in May (the write-off in June is not a payment)');
  assert.ok((await s({ late: 30 })).every(i => i.status === 'sent' && i.balance > 0));
});
