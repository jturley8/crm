// A refund can only return money the client actually paid. After a write-off, a credit note pushed the balance
// negative and the refund cap treated the write-off as cash received, so you could "refund" money never paid.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, c;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); c = (await api.post('/contacts', { name: 'Writeoff Client', email: 'w@x.test', currency: 'USD' })).data.id; });
after(() => T.close());
const sent = async amt => (await api.post('/invoices', { contact_id: c, status: 'sent', issue_date: '2026-11-02', due_date: '2026-11-30', items: [{ description: 'Work', qty: 1, unit_price: amt }] })).data.id;

test('nothing paid, all written off, then a credit note: nothing can be refunded', async () => {
  const i = await sent(10000);
  assert.equal((await api.post(`/invoices/${i}/write-off`, {})).status, 200);
  const cn = await api.post(`/invoices/${i}/credit-notes`, { items: [{ description: 'Goodwill', qty: 1, unit_price: 3000 }] });
  assert.equal(cn.status, 200, JSON.stringify(cn.data));
  const r = await api.post(`/credit-notes/${cn.data.id}/refund`, { amount: 3000 });
  assert.equal(r.status, 400, JSON.stringify(r.data));
});

test('part paid, rest written off, then a credit note: only the cash paid can be refunded', async () => {
  const i = await sent(10000);
  assert.equal((await api.post(`/invoices/${i}/payments`, { amount: 4000, date: '2026-11-10', method: 'bank' })).status, 200);
  assert.equal((await api.post(`/invoices/${i}/write-off`, {})).status, 200);
  const cn = await api.post(`/invoices/${i}/credit-notes`, { items: [{ description: 'Refund the work', qty: 1, unit_price: 10000 }] });
  assert.equal(cn.status, 200, JSON.stringify(cn.data));
  assert.equal((await api.post(`/credit-notes/${cn.data.id}/refund`, { amount: 4001 })).status, 400);
  assert.equal((await api.post(`/credit-notes/${cn.data.id}/refund`, { amount: 4000 })).status, 200);
});

test('no write-off: a paid invoice credited in full can still be refunded in full', async () => {
  const i = await sent(5000);
  await api.post(`/invoices/${i}/payments`, { amount: 5000, date: '2026-11-10', method: 'bank' });
  const cn = await api.post(`/invoices/${i}/credit-notes`, { items: [{ description: 'All', qty: 1, unit_price: 5000 }] });
  assert.equal((await api.post(`/credit-notes/${cn.data.id}/refund`, { amount: 5000 })).status, 200);
});
