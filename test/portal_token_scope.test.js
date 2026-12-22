// The client portal link shows a client's invoices and balances to anyone holding it, so the contact list and
// contact page must not hand it to people who only read contacts as reference data (e.g. a projects-only group).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, adminCk, cid;
const PW = 'a-long-test-password';
const asGroup = async (name, perms) => {
  T.setCookie(adminCk);
  const gid = (await api.post('/groups', { name, perms })).data.id;
  await api.post('/users', { email: name, name, password: PW, group_id: gid });
  const r = await T.call('POST', '/api/login', { email: name, password: PW }, { auth: false });
  T.setCookie(r.headers.get('set-cookie').split(';')[0]);
};
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login(); adminCk = T.getCookie();
  cid = (await api.post('/contacts', { name: 'Portal Client', email: 'p@client.test' })).data.id;
  await api.post('/invoices', { contact_id: cid, status: 'sent', items: [{ description: 'Work', qty: 1, unit_price: 123456 }] });
  assert.equal((await api.post(`/contacts/${cid}/portal`, {})).status, 200);
});
after(() => T.close());

test('a projects-only user does not get the portal link from the contact list or page', async () => {
  await asGroup('proj-only', { projects: 'view' });
  const one = await api.get(`/contacts/${cid}`);
  assert.equal(one.status, 200);
  assert.equal(one.data.portal_token, undefined);
  const list = (await api.get('/contacts')).data.find(x => x.id === cid);
  assert.ok(list); assert.equal(list.portal_token, undefined);
});

test('a contacts-only user does not get it either; an admin still does', async () => {
  await asGroup('contacts-only', { contacts: 'view' });
  assert.equal((await api.get(`/contacts/${cid}`)).data.portal_token, undefined);
  T.setCookie(adminCk);
  assert.ok((await api.get(`/contacts/${cid}`)).data.portal_token);
  assert.ok((await api.get('/contacts')).data.find(x => x.id === cid).portal_token);
});
