const { test } = require('node:test'), assert = require('node:assert/strict'), { boot } = require('./helpers');
test('the standard invoice email offers online payment only once there is a way to pay online', async t => {
  const T = await boot({ smtp: false }); t.after(() => T.close()); const { api } = T; await T.login();
  const c = (await api.post('/contacts', { name: 'Ew', country: 'US', currency: 'USD' })).data.id, id = (await api.post('/invoices', { contact_id: c, items: [{ description: 'w', qty: 1, unit_price: 100 }] })).data.id, body = async () => (await api.get(`/invoices/${id}/email-draft`)).data.body;
  assert.match(await body(), /you can view it at the link below/); await api.put('/companies/1', { payment_url: 'https://example.com/pay' }); assert.match(await body(), /view it or pay online at the link/);
});
