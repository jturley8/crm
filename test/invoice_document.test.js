// The client's invoice page shown inside the CRM: no pay buttons or links there, and only for people signed in.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, inv;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login();
  const c = (await api.post('/contacts', { name: 'Doc Client', country: 'US' })).data.id, id = (await api.post('/invoices', { contact_id: c, status: 'sent', tax_rate: 0, items: [{ description: 'Security review', qty: 1, unit_price: 90000 }] })).data.id; inv = (await api.get('/invoices/' + id)).data; });
after(() => T.close());
const page = async (q, cookie) => { const r = await fetch(`${T.base}/pay/${inv.token}${q}`, { headers: cookie ? { cookie } : {} }); return { text: await r.text(), r }; };

test('embedded for the owner: same content, links hidden, only framed by this site, and not counted as the client opening it', async () => {
  const { text, r } = await page('?embed=1', T.getCookie());
  assert.match(text, /Security review/); assert.match(text, /\.noprint\{display:none!important\}/); assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.equal((await api.get('/invoices/' + inv.id)).data.events.some(e => e.type === 'viewed'), false);
});
test('a client gets the normal page even with embed in the address, and it counts as opened', async () => {
  const { text } = await page('?embed=1'); assert.doesNotMatch(text, /\.noprint\{display:none!important\}/);
  assert.ok((await api.get('/invoices/' + inv.id)).data.events.some(e => e.type === 'viewed'));
});
