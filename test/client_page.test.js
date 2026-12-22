// The client page's "where things stand" strip: unbilled time valued as billing it would, and nothing shown to people who can't see that area.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, c, admin, n = 0;
const sum = async () => (await api.get('/contacts/' + c)).data.summary;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); admin = T.getCookie(); c = (await api.post('/contacts', { name: 'Dana', currency: 'USD', country: 'DE' })).data.id; });
after(() => T.close());
const log = (project_id, hours, rate) => api.post('/time_entries', { project_id, hours, date: '2026-12-01', description: 'x', ...(rate === undefined ? {} : { rate }) });

test('unbilled time: hourly projects only, same value as the invoice it becomes, and gone once billed', async () => {
  assert.equal((await sum()).unbilled, null);
  const p = (await api.post('/projects', { contact_id: c, name: 'Office move', rate: 5130 })).data.id, fixed = (await api.post('/projects', { contact_id: c, name: 'Fixed', billing: 'fixed', fixed_fee: 100000 })).data.id;
  await log(p, 0.35, 5130); await log(p, 2, 10000); await log(fixed, 5, 9000);
  const u = (await sum()).unbilled; assert.equal(u.hours, 2.35); assert.equal(u.value, 1796 + 20000); assert.equal(u.project_id, p); assert.equal(u.project_name, 'Office move');
  const p2 = (await api.post('/projects', { contact_id: c, name: 'Second', rate: 100 })).data.id; await log(p2, 1, 100);
  const two = (await sum()).unbilled; assert.equal(two.projects, 2); assert.equal(two.project_id, null);
  const inv = (await api.post(`/projects/${p}/bill-time`)).data.id; assert.equal((await api.get('/invoices/' + inv)).data.subtotal, u.value);
  assert.equal((await sum()).unbilled.value, 100);
});

test('last contact says what it was about; an email shows its subject', async () => {
  await api.post('/activities', { contact_id: c, type: 'call', date: '2026-12-10', text: 'About the move\nsecond line' });
  assert.equal((await sum()).last_contact.text, 'About the move');
  await api.post('/activities', { contact_id: c, type: 'email', date: '2026-12-11', text: 'To: a@b.c\nSubject: Floor plan\n\nHi' });
  assert.equal((await sum()).last_contact.text, 'Floor plan');
});

test('each part needs its own permission', async () => {
  const as = async perms => { const g = (await api.post('/groups', { name: 'G' + ++n, perms })).data.id, email = `u${n}@x.test`, password = 'a-long-test-password'; await api.post('/users', { name: 'U', email, password, group_id: g });
    const r = await T.call('POST', '/api/login', { email, password }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]); try { return await sum(); } finally { T.setCookie(admin); } };
  const con = await as({ contacts: 'view' }); assert.equal(con.unbilled, null); assert.deepEqual(con.money, []); assert.ok(con.last_contact);
  const time = await as({ time: 'view' }); assert.equal(time.unbilled, null); assert.equal(time.last_contact, null);
  const both = await as({ time: 'view', invoices: 'view' }); assert.equal(both.unbilled.value, 100); assert.equal(both.last_contact, null);
});
