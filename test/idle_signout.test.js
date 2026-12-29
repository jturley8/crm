// Signing out: after a spell without use, and after a number of days whatever the use. Administrators choose both.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, db;
const MIN = 60e3, age = m => db.prepare('UPDATE sessions SET seen=?').run(Date.now() - m * MIN), status = async () => (await api.get('/contacts')).status;
before(async () => { T = await boot({ smtp: false }); api = T.api; db = require('../db').db; await T.login(); });
after(() => T.close());

test('two hours idle by default: used before that it carries on, after that it has ended', async () => {
  assert.equal((await api.get('/me')).data.user.idle, 120);
  age(119); assert.equal(await status(), 200); assert.ok(Date.now() - db.prepare('SELECT seen FROM sessions').get().seen < 5000, 'using it starts the count again');
  age(119); assert.equal((await api.get('/account/active')).data.idle, 120); assert.equal(await status(), 200);
  age(122); assert.equal(await status(), 401); assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0);
  await T.login(); age(122); const me = (await api.get('/me')).data; assert.equal(me.authed, false); assert.equal(me.idled, true); assert.equal(me.idle, 120);
  await T.login();
});

test('an administrator can change it or turn it off; anything not on the list is refused', async () => {
  assert.equal((await api.put('/settings', { idle_minutes: 15 })).status, 200); age(17); assert.equal(await status(), 401); await T.login();
  for (const v of [5, -1, 'x', '', null, 1e9]) assert.equal((await api.put('/settings', { idle_minutes: v })).status, 400, String(v));
  await api.put('/settings', { idle_minutes: 0 }); age(5000); assert.equal(await status(), 200); await api.put('/settings', { idle_minutes: 120 });
});

test('the overall limit: the cookie matches it, and a shorter one covers people already signed in', async () => {
  const r = await T.login(); assert.match(r.headers.get('set-cookie'), /Max-Age=1209600/);
  db.prepare("UPDATE sessions SET created=datetime('now','-3 days')").run(); assert.equal((await api.put('/settings', { session_days: 7 })).status, 200); assert.equal(await status(), 200);
  await api.put('/settings', { session_days: 1 }); assert.equal(await status(), 401);
  assert.match((await T.login()).headers.get('set-cookie'), /Max-Age=86400/); assert.equal((await api.put('/settings', { session_days: 3 })).status, 400); await api.put('/settings', { session_days: 14 });
});

test('someone who can edit settings but is not an administrator cannot change it', async () => {
  const admin = T.getCookie(), g = (await api.post('/groups', { name: 'Office', perms: { settings: 'edit', contacts: 'view' } })).data.id; await api.post('/users', { name: 'O', email: 'o@x.test', password: 'a-long-test-password', group_id: g });
  const r = await T.call('POST', '/api/login', { email: 'o@x.test', password: 'a-long-test-password' }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]);
  assert.equal((await api.put('/settings', { idle_minutes: 0 })).status, 403); assert.equal((await api.put('/settings', { session_days: 30 })).status, 403); assert.equal((await api.put('/settings', { simple_mode: 0 })).status, 200); assert.equal((await api.get('/account/active')).status, 200);
  T.setCookie(admin);
});

test('ended sign-ins are not listed as devices, and the log says who was left idle', async () => {
  await T.call('POST', '/api/login', { email: 'admin', password: 'correct-horse-battery' }, { auth: false }); const n = (await api.get('/account')).data.sessions.length; db.prepare('UPDATE sessions SET seen=? WHERE token=(SELECT token FROM sessions WHERE user_id=1 ORDER BY rowid DESC LIMIT 1)').run(Date.now() - 200 * MIN);
  assert.equal((await api.get('/account')).data.sessions.length, n - 1);
  await api.post('/logout', { idle: true }); assert.equal(db.prepare("SELECT detail FROM audit_log WHERE action='logout' ORDER BY id DESC").get().detail, 'left idle');
});
