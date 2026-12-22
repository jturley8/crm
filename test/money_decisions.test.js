// Voiding must not hide money that arrived, written-off invoices can't be credited into the red, and every screen rounds time the way the invoice does.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, C;
const inv = async amount => (await api.post('/invoices', { contact_id: C, status: 'sent', tax_rate: 0, items: [{ description: 'Work', qty: 1, unit_price: amount }] })).data.id;
const get = async id => (await api.get('/invoices/' + id)).data;
const pay = (id, amount) => api.post(`/invoices/${id}/payments`, { amount, method: 'bank' }), voidIt = id => api.post(`/invoices/${id}/status`, { status: 'void' });
const credit = (id, amount) => api.post(`/invoices/${id}/credit-notes`, { items: [{ description: 'Off', qty: 1, unit_price: amount }] });
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); C = (await api.post('/contacts', { name: 'Client', currency: 'USD', country: 'DE' })).data.id; });
after(() => T.close());

test('an invoice with money on it cannot be voided until the payment is removed', async () => {
  for (const amount of [4000, 10000]) {
    const id = await inv(10000); await pay(id, amount);
    const r = await voidIt(id); assert.equal(r.status, 400); assert.match(r.data.error, /payments on it/); assert.notEqual((await get(id)).status, 'void');
    await api.del('/payments/' + (await get(id)).payments[0].id); assert.equal((await voidIt(id)).status, 200);
  }
});

test('unpaid, written-off and credit-paid invoices can still be voided, and used credit comes back', async () => {
  assert.equal((await voidIt(await inv(5000))).status, 200);
  const w = await inv(5000); await api.post(`/invoices/${w}/write-off`); assert.equal((await voidIt(w)).status, 200);
  await api.post('/payments/receive', { contact_id: C, amount: 3000, keep_credit: true });
  const k = await inv(3000); await api.post(`/invoices/${k}/apply-credit`); assert.equal((await get(k)).status, 'paid');
  assert.equal((await voidIt(k)).status, 200); assert.equal((await api.get('/payments/credit/' + C)).data.balances[0].amount, 3000);
});

test('a credit note cannot go past what is left after a write-off', async () => {
  const full = await inv(10000); await api.post(`/invoices/${full}/write-off`);
  const r = await credit(full, 1000); assert.equal(r.status, 400); assert.match(r.data.error, /already written off/); assert.equal((await get(full)).balance, 0);
  const part = await inv(10000); await pay(part, 4000); await api.post(`/invoices/${part}/write-off`);
  assert.equal((await credit(part, 4001)).status, 400); assert.equal((await credit(part, 4000)).status, 200); assert.equal((await get(part)).balance, -4000, 'the part they paid can be credited and refunded');
  await api.del('/payments/' + (await get(full)).payments[0].id); assert.equal((await credit(full, 10000)).status, 200, 'undo the write-off, and it can be credited');
});

test('the project page and Find show the same value for time as the invoice', async () => {
  // 0.35 h at 51.30 is 17.955 exactly, but floating point stores 17.95499…, so plain rounding lost the cent the invoice bills
  const p = (await api.post('/projects', { contact_id: C, name: 'P', rate: 5130 })).data.id;
  for (let i = 0; i < 3; i++) await api.post('/time_entries', { project_id: p, date: '2026-06-0' + (i + 1), hours: 0.35, rate: 5130, description: 'x' });
  assert.equal((await api.get('/projects/' + p)).data.progress.value, 3 * 1796);
  const find = async (entity, columns) => (await api.get('/find/run?d=' + encodeURIComponent(JSON.stringify({ entity, search: { match: 'all', rules: [{ field: 'hours', op: 'gt', value: 0 }] }, columns })))).data;
  const t = await find('time', ['date', 'value']); assert.equal(t.rows.length, 3, JSON.stringify(t)); assert.ok(t.rows.every(r => r.values.value === 1796), JSON.stringify(t.rows));
  assert.equal((await find('projects', ['name', 'unbilled_value'])).rows[0].values.unbilled_value, 3 * 1796);
  const id = (await api.post(`/projects/${p}/bill-time`)).data.id; assert.equal((await get(id)).subtotal, 3 * 1796);
});
