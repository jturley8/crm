// A credit note for the whole invoice must clear it exactly. The invoice's "credited" figure was rounded in SQL
// (ROUND) while the credit note's own total uses docTotals: at 6.35% tax on 410.00 they differed by a cent, so the
// invoice kept a balance of 0.01 and stayed open (and could go overdue).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); });
after(() => T.close());

test('crediting the whole of a 410.00 invoice at 6.35% tax leaves nothing owing', async () => {
  const c = (await api.post('/contacts', { name: 'Round Client', email: 'r@x.test', currency: 'USD' })).data.id;
  const i = (await api.post('/invoices', { contact_id: c, status: 'sent', tax_rate: 6.35, issue_date: '2026-11-02', due_date: '2026-11-30', items: [{ description: 'Work', qty: 1, unit_price: 41000 }] })).data.id;
  const before = (await api.get('/invoices/' + i)).data;
  assert.equal(before.total, 43604);
  const cn = await api.post(`/invoices/${i}/credit-notes`, { items: [{ description: 'All of it', qty: 1, unit_price: 41000 }] });
  assert.equal(cn.status, 200, JSON.stringify(cn.data));
  const inv = (await api.get('/invoices/' + i)).data;
  assert.equal(inv.credited, 43604);
  assert.equal(inv.balance, 0);
});
