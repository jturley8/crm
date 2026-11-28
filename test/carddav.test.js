const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, key, cid;
before(async () => {
  T = await boot({}); api = T.api; await T.login();
  cid = (await api.post('/contacts', { name: 'Dav Person', email: 'dav@example.com', phone: '+1 555 0123', points: [{ kind: 'phone', label: 'Mobile', value: '+1 555 0124' }] })).data.id;
  await api.post('/organizations', { name: 'Dav Org' });
});
after(() => T.close());
const basic = k => ({ authorization: 'Basic ' + Buffer.from('me:' + k).toString('base64') });
const dav = (method, url, body, headers = {}) => fetch(T.base + url, { method, redirect: 'manual', headers: { ...headers }, body });

test('phone sync is off until a key is made; wrong keys are refused', async () => {
  assert.equal((await api.get('/phone-sync')).data.on, false);
  assert.equal((await dav('PROPFIND', '/dav/', '', basic('crm_ps_' + 'a'.repeat(30)))).status, 401);
  assert.equal((await dav('PROPFIND', '/dav/')).status, 401);
  key = (await api.post('/phone-sync')).data.key; assert.match(key, /^crm_ps_/);
  assert.equal((await api.get('/phone-sync')).data.on, true);
  assert.equal((await dav('PROPFIND', '/dav/', '', basic('crm_ro_' + 'a'.repeat(30)))).status, 401, 'the read-only API key does not work here');
});
test('discovery: well-known, principal, home set, address book', async () => {
  const w = await dav('GET', '/.well-known/carddav'); assert.equal(w.status, 301); assert.equal(w.headers.get('location'), '/dav/');
  const o = await dav('OPTIONS', '/dav/', undefined, basic(key)); assert.match(o.headers.get('dav'), /addressbook/);
  const r1 = await (await dav('PROPFIND', '/dav/', '<x/>', { ...basic(key), depth: '0' })).text(); assert.match(r1, /current-user-principal/);
  const r2 = await (await dav('PROPFIND', '/dav/principals/me/', '<x/>', { ...basic(key), depth: '0' })).text(); assert.match(r2, /addressbook-home-set/);
  const r3 = await dav('PROPFIND', '/dav/addressbooks/', '<x/>', { ...basic(key), depth: '1' }); assert.equal(r3.status, 207); assert.match(await r3.text(), /addressbooks\/contacts\//);
});
test('address book lists cards with etags, multiget returns vCards, GET works, writes are refused', async () => {
  const list = await (await dav('PROPFIND', '/dav/addressbooks/contacts/', '<x/>', { ...basic(key), depth: '1' })).text();
  assert.match(list, /getctag/); assert.match(list, new RegExp(`contact-${cid}\\.vcf`)); assert.match(list, /org-\d+\.vcf/); assert.match(list, /getetag/);
  const mg = await (await dav('REPORT', '/dav/addressbooks/contacts/', `<?xml version="1.0"?><card:addressbook-multiget xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/><card:address-data/></d:prop><d:href>/dav/addressbooks/contacts/contact-${cid}.vcf</d:href><d:href>/dav/addressbooks/contacts/nope.vcf</d:href></card:addressbook-multiget>`, { ...basic(key), 'content-type': 'application/xml' })).text();
  assert.match(mg, /BEGIN:VCARD/); assert.match(mg, /Dav Person/); assert.match(mg, /404 Not Found/);
  const g = await dav('GET', `/dav/addressbooks/contacts/contact-${cid}.vcf`, undefined, basic(key)); assert.equal(g.status, 200); assert.match(await g.text(), /FN:Dav Person/);
  for (const m of ['PUT', 'DELETE', 'PROPPATCH', 'MKCOL']) assert.equal((await dav(m, `/dav/addressbooks/contacts/contact-${cid}.vcf`, 'x', basic(key))).status, 403, m);
  assert.equal((await dav('GET', '/dav/addressbooks/contacts/x.vcf', undefined, basic(key))).status, 404);
});
test('turning phone sync off ends access; the key is not an admin session', async () => {
  assert.equal((await dav('GET', '/api/contacts', undefined, basic(key))).status, 401, 'cannot read the normal API');
  await api.del('/phone-sync'); assert.equal((await dav('PROPFIND', '/dav/', '', basic(key))).status, 401);
});
