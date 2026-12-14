const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, call;
const wait = ms => new Promise(r => setTimeout(r, ms));
const body = m => m.raw.replace(/=\r?\n/g, '').replace(/=3D/gi, '=');
async function linkTo(addr, kind) {        // the newest emailed link of a kind to an address
  for (let i = 0; i < 50; i++) {
    const m = [...T.smtp.messages].reverse().find(x => (x.to || []).join().includes(addr) && body(x).includes('#' + kind + '='));
    if (m) return body(m).match(new RegExp('#' + kind + '=([\\w-]+)'))[1];
    await wait(50);
  }
  throw new Error('no ' + kind + ' email to ' + addr);
}
const pub = (url, b) => call('POST', url, b, { auth: false });
let staff;
before(async () => { T = await boot(); api = T.api; call = T.call; await T.login();
  staff = (await api.get('/groups')).data.groups.find(g => !g.is_admin).id; });
after(() => T.close());

test('forgot password: a one-time link sets a new password and signs out everywhere', async () => {
  const id = (await api.post('/users', { name: 'Pat Lee', email: 'pat@example.com', password: 'first-password-1', group_id: staff })).data.id;
  assert.equal((await api.get('/users')).data.find(u => u.id === id).email_verified, 0);
  assert.equal((await call('GET', '/api/me', undefined, { auth: false })).data.reset, true, 'the sign-in page knows resets can be emailed');
  // unknown address: same answer, nothing sent
  const n = T.smtp.messages.length;
  assert.deepEqual((await pub('/api/password/forgot', { email: 'nobody@example.com' })).data, { ok: true }); await wait(150);
  assert.equal(T.smtp.messages.length, n);
  assert.deepEqual((await pub('/api/password/forgot', { email: 'PAT@example.com ' })).data, { ok: true });
  const t = await linkTo('pat@example.com', 'reset');
  assert.deepEqual((await pub('/api/password/check', { token: t })).data, { ok: true, email: 'pat@example.com', name: 'Pat Lee', invite: false, two_factor: false });
  assert.equal((await pub('/api/password/reset', { token: t, password: 'short' })).status, 400);
  assert.match((await pub('/api/password/reset', { token: t, password: 'second-password-2', confirm: 'second-password-X' })).data.error, /don't match/);
  assert.equal((await pub('/api/password/reset', { token: t, password: 'second-password-2', confirm: 'second-password-2' })).status, 200);
  assert.equal((await pub('/api/password/reset', { token: t, password: 'third-password-3' })).status, 410, 'a link works once');
  assert.equal((await pub('/api/login', { email: 'pat@example.com', password: 'first-password-1' })).status, 401);
  assert.equal((await pub('/api/login', { email: 'pat@example.com', password: 'second-password-2' })).status, 200);
  assert.equal((await api.get('/users')).data.find(u => u.id === id).email_verified, 1, 'using the link proves the email');
  assert.equal((await pub('/api/password/check', { token: 'nonsense' })).data.ok, false);
});

test('a link stops working if the email changes, and admins can send one', async () => {
  const id = (await api.post('/users', { name: 'Sam', email: 'sam@example.com', password: 'sam-password-1', group_id: staff })).data.id;
  const r = await api.post(`/users/${id}/send-reset`); assert.equal(r.data.to, 'sam@example.com');
  const t = await linkTo('sam@example.com', 'reset');            // Sam has never signed in, so it's an invitation
  assert.equal((await pub('/api/password/check', { token: t })).data.invite, true);
  await api.put('/users/' + id, { email: 'sam2@example.com' });
  assert.equal((await pub('/api/password/check', { token: t })).data.ok, false);
  const u = (await api.post('/users', { name: 'Name only', email: 'justname', password: 'name-password-1', group_id: staff })).data.id;
  assert.match((await api.post(`/users/${u}/send-reset`)).data.error, /username/);
});

test('invitations let a new user choose their own password', async () => {
  const r = await api.post('/users', { name: 'Ivy New', email: 'ivy@example.com', invite: 1, group_id: staff });
  assert.equal(r.data.invited, true);
  const t = await linkTo('ivy@example.com', 'reset');
  assert.equal((await pub('/api/password/check', { token: t })).data.invite, true);
  assert.equal((await pub('/api/password/reset', { token: t, password: 'ivy-chosen-pass' })).status, 200);
  assert.equal((await pub('/api/login', { email: 'ivy@example.com', password: 'ivy-chosen-pass' })).status, 200);
  assert.match((await api.post('/users', { name: 'X', email: 'xname', invite: 1, group_id: staff })).data.error, /email address/);
});

test('confirming your email, and changing your password needs it typed twice', async () => {
  await api.put('/account/profile', { email: 'owner@example.com', current: 'correct-horse-battery' });
  let a = (await api.get('/account')).data; assert.equal(a.email_verified, false); assert.equal(a.can_mail, true);
  assert.equal((await api.post('/account/verify-email')).data.to, 'owner@example.com');
  const t = await linkTo('owner@example.com', 'verify');
  assert.equal((await pub('/api/password/reset', { token: t, password: 'not-for-this-link' })).status, 410, 'a confirm link cannot set a password');
  assert.equal((await pub('/api/verify-email', { token: t })).data.email, 'owner@example.com');
  a = (await api.get('/account')).data; assert.equal(a.email_verified, true);
  assert.equal((await pub('/api/verify-email', { token: t })).status, 410);
  assert.match((await api.post('/password', { current: 'correct-horse-battery', next: 'new-owner-pass-1', confirm: 'new-owner-pass-2' })).data.error, /don't match/);
  assert.equal((await api.post('/password', { current: 'correct-horse-battery', next: 'new-owner-pass-1', confirm: 'new-owner-pass-1' })).status, 200);
});

test('forgot-password requests are rate limited', async () => {
  let last; for (let i = 0; i < 12; i++) last = await pub('/api/password/forgot', { email: `x${i}@example.com` });
  assert.equal(last.status, 429);
});
