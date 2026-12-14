const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, app, C;
const inv = async (amount, extra = {}) => { const r = await api.post('/invoices', { contact_id: C, status: 'sent', items: [{ description: 'Work', qty: 1, unit_price: amount }], ...extra }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.id; };
const get = async id => (await api.get('/invoices/' + id)).data;
const credit = async () => (await api.get('/payments/open/' + C + '?currency=USD')).data.credit;
before(async () => { T = await boot(); api = T.api; await T.login(); app = require('../server.js');
  C = (await api.post('/contacts', { name: 'Credit Client', email: 'cc@example.com', currency: 'USD', country: 'DE' })).data.id; });
after(() => T.close());

test('one payment across invoices, oldest first, the rest kept as credit', async () => {
  const a = await inv(10000, { issue_date: '2026-01-01', due_date: '2026-01-31' }), b = await inv(5000, { issue_date: '2026-02-01', due_date: '2026-02-28' });
  const open = (await api.get('/payments/open/' + C)).data;
  assert.deepEqual(open.invoices.map(i => i.id), [a, b], 'oldest due first');
  assert.match((await api.post('/payments/receive', { contact_id: C, amount: 20000, allocations: [{ invoice_id: a, amount: 10000 }, { invoice_id: b, amount: 5000 }] })).data.error, /keep the rest as credit/);
  assert.match((await api.post('/payments/receive', { contact_id: C, amount: 20000, allocations: [{ invoice_id: a, amount: 10001 }] })).data.error, /only has/);
  assert.match((await api.post('/payments/receive', { contact_id: C, amount: 1000, allocations: [{ invoice_id: a, amount: 2000 }] })).data.error, /more than the payment/);
  const r = (await api.post('/payments/receive', { contact_id: C, amount: 20000, reference: 'BANK1', keep_credit: true, receipt: true, allocations: [{ invoice_id: a, amount: 10000 }, { invoice_id: b, amount: 5000 }] })).data;
  assert.equal(r.applied, 15000); assert.equal(r.credit_added, 5000); assert.equal(r.credit, 5000); assert.equal(r.receipt, true);
  assert.equal((await get(a)).status, 'paid'); assert.equal((await get(b)).status, 'paid');
  assert.deepEqual((await get(a)).payments.map(p => p.reference), ['BANK1 · ' + (await get(a)).number]);
  await new Promise(r => setTimeout(r, 300));
  const m = T.smtp.messages.at(-1); assert.ok(m.to.join().includes('cc@example.com')); assert.match(m.raw, /Payment received/);
});

test('credit is used on the next invoice, given back if removed or voided, and can be refunded', async () => {
  const c = await inv(3000);
  assert.equal((await get(c)).client_credit, 5000);
  const r = (await api.post(`/invoices/${c}/apply-credit`)).data; assert.equal(r.applied, 3000); assert.equal(r.credit, 2000);
  let i = await get(c); assert.equal(i.status, 'paid'); assert.equal(i.payments[0].method, 'credit');
  assert.equal((await api.post(`/invoices/${c}/payments`, { amount: 1, method: 'credit' })).status, 400, 'credit cannot be typed in as a payment');
  await api.del('/payments/' + i.payments[0].id); assert.equal(await credit(), 5000, 'removing it gives the credit back');
  await api.post(`/invoices/${c}/apply-credit`, { amount: 1000 }); assert.equal(await credit(), 4000);
  await api.post(`/invoices/${c}/status`, { status: 'void' }); assert.equal(await credit(), 5000, 'voiding gives it back');
  assert.match((await api.post(`/payments/credit/${C}/refund`, { amount: 6000 })).data.error, /only has/);
  assert.equal((await api.post(`/payments/credit/${C}/refund`, { amount: 1500, method: 'bank' })).data.credit, 3500);
  const led = (await api.get('/payments/credit/' + C)).data; assert.deepEqual(led.balances, [{ currency: 'USD', amount: 3500 }]);
});

test('a card payment for more than is owed keeps the extra as credit', async () => {
  const d = await inv(1000), before = await credit();
  app.recordPayment(d, { amount: 1500, method: 'stripe', reference: 'pi_over', date: '2026-03-01' }, true);
  app.recordPayment(d, { amount: 1500, method: 'stripe', reference: 'pi_over', date: '2026-03-01' }, true);   // webhook sent twice
  const i = await get(d); assert.equal(i.paid, 1000); assert.equal(i.status, 'paid');
  assert.equal(await credit(), before + 500);
  assert.match((await api.del('/payments/' + i.payments[0].id)).data.error || '', /^$/, 'removable while the credit is unused');
  assert.equal(await credit(), before);
});

test('write off: the invoice stops being owed but stays billed, and cash reports leave it out', async () => {
  const e = await inv(7000);
  await api.post('/payments/receive', { contact_id: C, amount: 2000, allocations: [{ invoice_id: e, amount: 2000 }] });
  const yr = new Date().getFullYear(), cashBefore = (await api.get('/reports?year=' + yr)).data;
  assert.equal((await api.post(`/invoices/${e}/write-off`, { note: 'Client closed' })).status, 200);
  const i = await get(e); assert.equal(i.balance, 0); assert.equal(i.written_off, 5000); assert.equal(i.display_status, 'written_off'); assert.equal(i.total, 7000);
  assert.deepEqual((await api.get('/reports?year=' + yr)).data.months, cashBefore.months, 'a write-off is not cash');
  assert.equal((await api.post(`/invoices/${e}/write-off`)).status, 400, 'nothing left to write off');
  await api.del('/payments/' + i.payments.find(p => p.method === 'writeoff').id);
  assert.equal((await get(e)).balance, 5000, 'undone');
});

test('an edit cannot take a sent invoice below what was paid', async () => {
  const f = await inv(4000); await api.post('/payments/receive', { contact_id: C, amount: 4000, allocations: [{ invoice_id: f, amount: 4000 }] });
  const r = await api.put('/invoices/' + f, { items: [{ description: 'Work', qty: 1, unit_price: 3000 }] });
  assert.equal(r.status, 400); assert.match(r.data.error, /less than what has already been paid/);
  assert.equal((await get(f)).total, 4000, 'nothing changed');
});

test('changing a sent invoice keeps the earlier version', async () => {
  const g = await inv(2500);
  let r = await api.put('/invoices/' + g, { items: [{ description: 'Work', qty: 2, unit_price: 2500 }] });
  assert.deepEqual(r.data.revised, { total_changed: true });
  const i = await get(g); assert.equal(i.revisions.length, 1); assert.equal(i.revisions[0].total_before, 2500); assert.equal(i.revisions[0].total_after, 5000);
  assert.ok(i.events.some(e => e.type === 'revised'));
  const v = (await api.get(`/invoices/${g}/revisions/${i.revisions[0].id}`)).data.snapshot; assert.equal(v.items[0].qty, 1);
  r = await api.put('/invoices/' + g, { items: [{ description: 'Work', qty: 2, unit_price: 2500 }] }); assert.equal(r.data.revised, false, 'no change, no revision');
  r = await api.put('/invoices/' + g, { internal_notes: 'private only' }); assert.equal(r.data.revised, false, 'private notes are not what the client sees');
  const d = (await api.post('/invoices', { contact_id: C, items: [{ description: 'x', qty: 1, unit_price: 100 }] })).data.id;
  assert.equal((await api.put('/invoices/' + d, { items: [{ description: 'y', qty: 1, unit_price: 200 }] })).data.revised, false, 'drafts are not tracked');
});
