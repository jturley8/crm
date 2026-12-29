// The figures beside each person and organization in Contacts: right amounts, added up for the organization, and only what the viewer may see.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, a, b, org;
const D = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login();
  a = (await api.post('/contacts', { name: 'Ann Gl', company: 'Gl Co', status: 'client', currency: 'USD', country: 'US' })).data.id; b = (await api.post('/contacts', { name: 'Bob Gl', company: 'Gl Co', currency: 'GBP', country: 'GB' })).data.id;
  org = (await api.get('/organizations')).data.find(o => o.name === 'Gl Co');
  const inv = (contact_id, status, unit_price, due_date) => api.post('/invoices', { contact_id, status, tax_rate: 0, issue_date: D(-40), due_date, items: [{ description: 'x', qty: 1, unit_price }] });
  await inv(a, 'sent', 10000, D(-5)); const part = (await inv(a, 'sent', 20000, D(20))).data.id; await inv(a, 'draft', 99900, D(20)); await inv(b, 'sent', 5000, D(20)); await api.post(`/invoices/${part}/payments`, { amount: 5000, method: 'bank' });
  const p = (await api.post('/projects', { contact_id: a, name: 'P', status: 'active', rate: 12000 })).data.id; await api.post('/time_entries', { project_id: p, date: D(-1), hours: 1.5, description: 'w' });
  const act = x => api.post('/activities', x); await act({ contact_id: a, type: 'call', text: 'Old', date: D(-9) }); await act({ contact_id: a, type: 'meeting', text: 'Newer\nmore', date: D(-2) }); await act({ contact_id: a, type: 'note', text: 'Just a note', date: D(0) });
  await act({ contact_id: a, type: 'task', text: 'Later', date: D(0), due_date: D(9) }); await act({ contact_id: b, type: 'task', text: 'Sooner', date: D(0), due_date: D(3) }); await act({ organization_id: org.id, type: 'call', text: 'Front desk', date: D(-1) });
});
after(() => T.close());

test('owed, overdue, unbilled, last contact and next step for a person, and added up for the organization', async () => {
  const { people, orgs } = (await api.get('/contacts/glance')).data, x = people[a], o = orgs[org.id];
  assert.deepEqual(x.owes, { USD: 25000 }); assert.deepEqual(x.overdue, { USD: 10000 }); assert.equal(x.hours, 1.5); assert.deepEqual(x.unbilled, { USD: 18000 });
  assert.deepEqual([x.last.date, x.last.type, x.last.text], [D(-2), 'meeting', 'Newer']); assert.deepEqual([x.next.date, x.next.text], [D(9), 'Later']);
  assert.deepEqual(o.owes, { USD: 25000, GBP: 5000 }); assert.equal(o.last.text, 'Front desk'); assert.equal(o.next.text, 'Sooner');
  assert.equal((await api.get('/organizations')).data.find(z => z.id === org.id).clients, 2);
  const full = (await api.get('/contacts/' + a)).data.summary; assert.equal(full.money[0].outstanding, 25000); assert.equal(full.last_contact.date, x.last.date); assert.equal(full.next_follow_up.id, x.next.id);
});
const login = async email => { const r = await T.call('POST', '/api/login', { email, password: 'viewer-pass-12345' }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]); };
test('money and time stay hidden from people without those areas, and all of it from people without contacts', async () => {
  const as = async (name, perms) => { const g = (await api.post('/groups', { name, perms })).data.id; await api.post('/users', { name, email: name + '@x.test', password: 'viewer-pass-12345', group_id: g }); };
  await as('glview', { contacts: 'view' }); await as('glinv', { invoices: 'view' });
  await login('glview@x.test'); const r = await api.get('/contacts/glance'); assert.equal(r.status, 200); assert.deepEqual([r.data.people[a].owes, r.data.people[a].hours, r.data.people[a].unbilled], [{}, 0, {}]); assert.equal(r.data.people[a].next.text, 'Later');
  await login('glinv@x.test'); assert.equal((await api.get('/contacts/glance')).status, 403);
});
