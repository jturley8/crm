// The how-to guide in the account menu: there from the start, administrators can point it elsewhere or hide it.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); });
after(() => T.close());
const now = async () => (await api.get('/settings')).data.guide_url;

test('the guide address has a default, can be changed or cleared, and only takes https addresses', async () => {
  assert.match(await now(), /^https:\/\/claude\.ai\/artifact\//);
  for (const u of ['javascript:alert(1)', 'http://x.test', 'guide', 'https://']) assert.equal((await api.put('/settings', { guide_url: u })).status, 400, u);
  assert.equal((await api.put('/settings', { guide_url: ' https://help.example.com/crm ' })).status, 200); assert.equal(await now(), 'https://help.example.com/crm');
  assert.equal((await api.put('/settings', { guide_url: '' })).status, 200); assert.equal(await now(), '');
});
