// The Leads list and its export show a lead's phone number: the linked contact's if there is one, otherwise the lead's own.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); });
after(() => T.close());
test('phone on the list', async () => {
  const c = (await api.post('/contacts', { name: 'Dana', phone: '310-555-0199', country: 'US' })).data.id;
  await api.post('/deals', { title: 'Own', lead_phone: '310-555-0142' }); await api.post('/deals', { title: 'Linked', contact_id: c }); await api.post('/deals', { title: 'Nothing' });
  const by = Object.fromEntries((await api.get('/deals')).data.map(d => [d.title, d.phone.replace(/\D/g, '').slice(-7)]));
  assert.deepEqual(by, { Own: '5550142', Linked: '5550199', Nothing: '' });
});
