const { test } = require('node:test');
const assert = require('node:assert/strict');
test('labelled phones and emails, and extra addresses', async () => {
  const { boot } = require('./helpers');
  const T2 = await boot({ smtp: false }); await T2.login(); const a = T2.api;
  const id = (await a.post('/contacts', { name: 'Label Person', email: 'l@x.test', email_label: 'Personal', phone: '+1 310 555 0142', phone_label: 'Mobile', country: 'US',
    points: [{ kind: 'phone', label: 'Work', value: '310 555 0100' }, { kind: 'address', label: 'Home', value: { street: '22 Ocean Ave', city: 'Venice', region: 'CA', postcode: '90291', country: 'US' } }, { kind: 'address', label: 'Empty', value: { country: 'US' } }] })).data.id;
  const c = (await a.get('/contacts/' + id)).data;
  assert.equal(c.email_label, 'Personal'); assert.equal(c.phone_label, 'Mobile');
  const adr = c.points.filter(p => p.kind === 'address'); assert.equal(adr.length, 1, 'an address with only a country is dropped');
  assert.equal(JSON.parse(adr[0].value).city, 'Venice');
  assert.equal((await a.put('/contacts/' + id, { points: [{ kind: 'address', value: { street: 'x'.repeat(400) } }] })).status, 400);
  const card = await (await T2.raw('GET', `/api/contacts/${id}/vcard.vcf`)).text();
  assert.match(card, /TEL;TYPE=CELL/); assert.match(card, /ADR;TYPE=HOME:;;22 Ocean Ave;Venice;CA;90291;US/); assert.doesNotMatch(card, /TEL[^\n]*Ocean/);
  const lists = (await a.get('/lists')).data.lists; assert.ok(lists.phone_labels.includes('Mobile') && lists.address_labels.includes('Billing'));
  T2.close();
});
