const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, adminCk, groups = {};
const PW = 'a-long-test-password';
const as = async (email, pw = PW) => { const r = await T.call('POST', '/api/login', { email, password: pw }, { auth: false }); if (r.status !== 200) return r; T.setCookie(r.headers.get('set-cookie').split(';')[0]); return r; };
const admin = () => T.setCookie(adminCk);
const mkUser = async (email, group, extra = {}) => { admin(); const r = await api.post('/users', { email, name: email.split('@')[0], password: PW, group_id: groups[group], ...extra }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.id; };

before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login(); adminCk = T.getCookie();
  const g = (await api.get('/groups')).data.groups; for (const x of g) groups[x.name] = x.id;
});
after(() => T.close());

describe('users & groups', () => {
  test('first-run seeds an admin account and four groups', async () => {
    admin(); const me = (await api.get('/me'.replace('/me', '/users'))).data;
    assert.equal(me.length, 1); assert.equal(me[0].email, 'admin'); assert.equal(me[0].is_admin, true);
    assert.deepEqual(Object.keys(groups).sort(), ['Administrators', 'Bookkeeper', 'Read-only', 'Staff']);
    const who = await (await fetch(T.base + '/api/me', { headers: { cookie: adminCk } })).json();
    assert.equal(who.user.group, 'Administrators'); assert.equal(who.user.perms.users, 'edit');
  });
  test('Staff: works on clients/invoices, blocked from settings, users, exports, backups, company edits', async () => {
    await mkUser('sam@example.com', 'Staff'); assert.equal((await as('sam@example.com')).status, 200);
    const c = await api.post('/contacts', { name: 'Staff Client', country: 'US' }); assert.equal(c.status, 200);
    const i = await api.post('/invoices', { contact_id: c.data.id, items: [{ description: 'x', qty: 1, unit_price: 100 }] }); assert.equal(i.status, 200);
    assert.equal((await api.get('/invoices/' + i.data.id)).data.events[0].by, 'sam', 'activity timeline records who did it');
    for (const [m, u, b] of [['get', '/users'], ['get', '/groups'], ['put', '/settings', { default_rate: 1 }], ['get', '/export/contacts.csv'], ['get', '/backups'], ['post', '/backups'], ['put', '/companies/1', { name: 'Hacked' }], ['post', '/companies', { name: 'x' }]]) {
      const r = await api[m](u, b); assert.equal(r.status, 403, m + ' ' + u);
    }
    assert.equal((await api.get('/companies')).status, 200); assert.equal((await api.get('/settings')).status, 200);
  });
  test('Read-only can look but not touch; Bookkeeper edits money but only views contacts', async () => {
    admin(); const cid = (await api.post('/contacts', { name: 'RO Client' })).data.id;
    await mkUser('ro@example.com', 'Read-only'); await as('ro@example.com');
    assert.equal((await api.get('/invoices')).status, 200); assert.equal((await api.get('/contacts')).status, 200);
    assert.equal((await api.post('/contacts', { name: 'nope' })).status, 403);
    assert.equal((await api.post('/invoices', { contact_id: cid, items: [] })).status, 403);
    assert.equal((await api.del('/contacts/' + cid)).status, 403);
    await mkUser('bk@example.com', 'Bookkeeper'); await as('bk@example.com');
    assert.equal((await api.post('/contacts', { name: 'nope' })).status, 403);
    assert.equal((await api.post('/invoices', { contact_id: cid, items: [] })).status, 200);
    assert.equal((await api.get('/export/invoices.csv')).status, 200, 'Bookkeeper has data:view');
    assert.equal((await api.post('/backups')).status, 403, 'but cannot create backups');
  });
  test('search only returns what the user may see', async () => {
    admin(); await api.post('/contacts', { name: 'Searchable Person' });
    const hits = async () => (await api.get('/search?q=Searchable')).data.length;
    assert.ok(await hits() > 0);
    admin(); await api.post('/groups', { name: 'Nothing', perms: {} }); const gid = (await api.get('/groups')).data.groups.find(g => g.name === 'Nothing').id;
    await mkUser('none@example.com', 'Staff'); admin(); const uid = (await api.get('/users')).data.find(u => u.email === 'none@example.com').id;
    await api.put('/users/' + uid, { group_id: gid }); await as('none@example.com');
    assert.equal(await hits(), 0); assert.equal((await api.get('/contacts')).status, 403); assert.equal((await api.get('/dashboard')).status, 403);
  });
  test('no privilege escalation: a user-manager cannot create or edit administrators or groups', async () => {
    admin(); await api.post('/groups', { name: 'User managers', perms: { users: 'edit' } });
    const gid = (await api.get('/groups')).data.groups.find(g => g.name === 'User managers').id; groups['User managers'] = gid;
    await mkUser('um@example.com', 'User managers'); await as('um@example.com');
    assert.equal((await api.get('/users')).status, 200);
    assert.equal((await api.post('/users', { email: 'evil@example.com', password: PW, group_id: groups.Administrators })).status, 403);
    const adminId = (await api.get('/users')).data.find(u => u.email === 'admin').id;
    assert.equal((await api.put('/users/' + adminId, { password: 'hijacked-password-123' })).status, 403);
    assert.equal((await api.del('/users/' + adminId)).status, 403);
    const meId = (await api.get('/users')).data.find(u => u.email === 'um@example.com').id;
    assert.equal((await api.put('/users/' + meId, { group_id: groups.Administrators })).status, 403, 'cannot promote self');
    assert.equal((await api.post('/groups', { name: 'x', perms: {} })).status, 403);
    assert.equal((await api.post('/users', { email: 'ok@example.com', password: PW, group_id: groups.Staff })).status, 200, 'can still manage ordinary users');
  });
  test('there is always at least one active administrator; you cannot delete yourself', async () => {
    admin(); const id = (await api.get('/users')).data.find(u => u.email === 'admin').id;
    assert.equal((await api.put('/users/' + id, { active: 0 })).status, 400);
    assert.equal((await api.put('/users/' + id, { group_id: groups.Staff })).status, 400);
    assert.equal((await api.del('/users/' + id)).status, 400);
    const second = await mkUser('boss2@example.com', 'Administrators'); await as('boss2@example.com');
    assert.equal((await api.put('/users/' + id, { group_id: groups.Staff })).status, 200, 'allowed once another admin exists');
    assert.equal((await api.put('/users/' + id, { group_id: groups.Administrators })).status, 200);
    assert.equal((await api.del('/users/' + second)).status, 400, 'cannot delete yourself');
    await as('admin', 'correct-horse-battery'); adminCk = T.getCookie();      // admin\'s sessions ended when its group changed
    assert.equal((await api.del('/users/' + second)).status, 200);
  });
  test('deactivating or resetting a password signs the person out immediately', async () => {
    const id = await mkUser('temp@example.com', 'Staff'); await as('temp@example.com');
    assert.equal((await api.get('/contacts')).status, 200);
    const ck = T.getCookie(); admin();
    await api.put('/users/' + id, { active: 0 }); T.setCookie(ck); assert.equal((await api.get('/contacts')).status, 401);
    assert.equal((await as('temp@example.com')).status, 401, 'cannot sign in while disabled');
    admin(); await api.put('/users/' + id, { active: 1 }); assert.equal((await as('temp@example.com')).status, 200);
    const ck2 = T.getCookie(); admin(); await api.put('/users/' + id, { password: 'brand-new-password-1' });
    T.setCookie(ck2); assert.equal((await api.get('/contacts')).status, 401);
    assert.equal((await as('temp@example.com', 'brand-new-password-1')).status, 200);
  });
  test('changing a group\'s permissions takes effect for its members at once', async () => {
    admin(); await api.post('/groups', { name: 'Temp group', perms: { contacts: 'edit' } });
    const gid = (await api.get('/groups')).data.groups.find(g => g.name === 'Temp group').id; groups['Temp group'] = gid;
    await mkUser('tg@example.com', 'Temp group'); await as('tg@example.com');
    assert.equal((await api.post('/contacts', { name: 'ok' })).status, 200);
    const ck = T.getCookie(); admin(); await api.put('/groups/' + gid, { perms: { contacts: 'view' } });
    T.setCookie(ck); assert.equal((await api.get('/contacts')).status, 401, 'old session ended');
    await as('tg@example.com'); assert.equal((await api.post('/contacts', { name: 'no' })).status, 403);
    admin(); assert.equal((await api.del('/groups/' + gid)).status, 400, 'cannot delete a group with members');
    assert.equal((await api.put('/groups/' + groups.Administrators, { perms: {} })).status, 400, 'admin group is fixed');
  });
  test('login errors do not reveal whether an account exists; email is case-insensitive', async () => {
    const a = await as('nobody@example.com', 'whatever'), b = await as('sam@example.com', 'wrong-password-here');
    assert.equal(a.status, 401); assert.equal(b.status, 401); assert.equal(a.data.error, b.data.error);
    assert.equal((await as('SAM@Example.com')).status, 200);
  });
  test('people can change their own password; validation on user fields', async () => {
    await as('sam@example.com'); assert.equal((await api.post('/password', { current: 'nope', next: 'x'.repeat(12) })).status, 401);
    assert.equal((await api.post('/password', { current: PW, next: 'short' })).status, 400);
    assert.equal((await api.post('/password', { current: PW, next: 'sams-new-password-1' })).status, 200);
    admin();
    for (const body of [{ email: 'has space', password: PW, group_id: groups.Staff }, { email: 'a@b.co', password: 'short', group_id: groups.Staff }, { email: 'a@b.co', password: PW, group_id: 9999 }, { email: 'sam@example.com', password: PW, group_id: groups.Staff }])
      assert.ok([400, 409].includes((await api.post('/users', body)).status), JSON.stringify(body));
    assert.equal((await api.post('/groups', { name: 'bad', perms: { contacts: 'god' } })).status, 400);
  });
});
