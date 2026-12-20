// The month-end preview must show the same money as the draft invoice it makes. It rounded hours × rate with
// Math.round while invoice lines use lineAmt, so 0.57 h at 137.50 previewed 78.37 but invoiced 78.38.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, A;
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login();
  A = (await api.post('/contacts', { name: 'Ann', company: 'Round Co', currency: 'USD', country: 'US' })).data.id;
  const p = (await api.post('/projects', { contact_id: A, name: 'Work' })).data.id;
  assert.equal((await api.post('/time_entries', { project_id: p, date: '2026-11-03', hours: 0.57, rate: 13750, description: 'Call' })).status, 200);
});
after(() => T.close());

test('preview total equals the subtotal of the invoice it creates', async () => {
  const prev = (await api.get('/billing/month-end?through=2026-11-30')).data.clients[0];
  const out = (await api.post('/billing/month-end', { through: '2026-11-30', contact_ids: [A] })).data;
  const inv = (await api.get('/invoices/' + out.ids[0])).data;
  assert.equal(inv.subtotal, 7838);
  assert.equal(prev.time_total, inv.subtotal);
  assert.equal(prev.total, inv.subtotal);
});
