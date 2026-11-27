const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { boot } = require('./helpers');
let T, api, adminCk;
const PW = 'a-long-test-password';
// independent TOTP implementation (RFC 6238) so the server isn't graded against itself
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const dec = s => { let bits = ''; for (const c of s) bits += B32.indexOf(c).toString(2).padStart(5, '0'); const o = []; for (let i = 0; i + 8 <= bits.length; i += 8) o.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(o); };
const totp = (secret, step = Math.floor(Date.now() / 30000)) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(step)); const h = crypto.createHmac('sha1', dec(secret)).update(b).digest(), o = h[19] & 15; return String(((h[o] & 0x7f) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1e6).padStart(6, '0'); };
const login = (email, password = PW, code) => T.call('POST', '/api/login', { email, password, code }, { auth: false });
const setCk = r => T.setCookie(r.headers.get('set-cookie').split(';')[0]);
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); adminCk = T.getCookie(); const g = (await api.get('/groups')).data.groups.find(x => x.name === 'Staff').id; await api.post('/users', { email: 'tfa@example.com', name: 'Tina', password: PW, group_id: g }); });
after(() => T.close());

test('enrol, sign in with a code, replay protection, recovery codes, disable', async () => {
  setCk(await login('tfa@example.com'));
  const s = (await api.post('/account/2fa/setup')).data; assert.match(s.secret, /^[A-Z2-7]{32}$/); assert.match(s.otpauth, /^otpauth:\/\/totp\//);
  assert.equal((await api.post('/account/2fa/enable', { code: '000000' })).status, 400, 'wrong code does not enable');
  const en = await api.post('/account/2fa/enable', { code: totp(s.secret) }); assert.equal(en.status, 200);
  const rec = en.data.recovery_codes; assert.equal(rec.length, 8);
  // password alone is no longer enough
  const noCode = await login('tfa@example.com'); assert.equal(noCode.status, 401); assert.equal(noCode.data.needs_code, true); assert.equal(noCode.headers.get('set-cookie'), null);
  assert.equal((await login('tfa@example.com', PW, '123456')).status, 401);
  assert.equal((await login('tfa@example.com', 'wrong-password-xx', totp(s.secret))).status, 401);
  // an accepted code cannot be reused (the enable step already consumed this time-step, so use the next one)
  const next = totp(s.secret, Math.floor(Date.now() / 30000) + 1);
  const ok = await login('tfa@example.com', PW, next); assert.equal(ok.status, 200); setCk(ok);
  assert.equal((await login('tfa@example.com', PW, next)).status, 401, 'same code twice is refused');
  // recovery code: works once
  assert.equal((await login('tfa@example.com', PW, rec[0])).status, 200);
  assert.equal((await login('tfa@example.com', PW, rec[0])).status, 401, 'recovery codes are single-use');
  assert.equal((await api.get('/account')).data.recovery_left, 7);
  // disabling needs password AND a code
  const cur = (await login('tfa@example.com', PW, rec[1])); setCk(cur);
  assert.equal((await api.post('/account/2fa/disable', { password: 'nope-nope-nope', code: rec[2] })).status, 401);
  assert.equal((await api.post('/account/2fa/disable', { password: PW, code: '111111' })).status, 401);
  assert.equal((await api.post('/account/2fa/disable', { password: PW, code: rec[2] })).status, 200);
  assert.equal((await login('tfa@example.com')).status, 200, 'password-only again');
});

test('administrator can reset a lost authenticator', async () => {
  setCk(await login('tfa@example.com')); const s = (await api.post('/account/2fa/setup')).data; await api.post('/account/2fa/enable', { code: totp(s.secret) });
  assert.equal((await login('tfa@example.com')).data.needs_code, true);
  T.setCookie(adminCk); const id = (await api.get('/users')).data.find(u => u.email === 'tfa@example.com'); assert.equal(id.totp_enabled, 1);
  assert.equal((await api.post(`/users/${id.id}/reset-2fa`)).status, 200);
  assert.equal((await login('tfa@example.com')).status, 200);
});

test('sessions: list, and sign out other devices', async () => {
  const a = await login('tfa@example.com'), ckA = a.headers.get('set-cookie').split(';')[0], b = await login('tfa@example.com'), ckB = b.headers.get('set-cookie').split(';')[0];
  T.setCookie(ckA); const list = (await api.get('/account')).data.sessions; assert.ok(list.length >= 2); assert.equal(list.filter(x => x.current).length, 1);
  await api.post('/account/sessions/revoke-others');
  T.setCookie(ckB); assert.equal((await api.get('/contacts')).status, 401); T.setCookie(ckA); assert.equal((await api.get('/contacts')).status, 200);
});

test('audit log: admin-only, records who/what/when, never stores passwords or bodies', async () => {
  setCk(await login('tfa@example.com')); await api.post('/contacts', { name: 'Audited Person', notes: 'very-secret-body-text' }); await api.put('/settings', { default_rate: 1 });   // 403 for staff
  await login('tfa@example.com', 'definitely-wrong-password');
  assert.equal((await api.get('/audit')).status, 403);
  T.setCookie(adminCk); const log = (await api.get('/audit')).data, text = JSON.stringify(log);
  assert.ok(log.some(e => e.action === 'POST' && e.detail === '/contacts' && e.user_name === 'Tina' && e.status === 200));
  assert.ok(log.some(e => e.action === 'PUT' && e.detail === '/settings' && e.status === 403), 'refused attempts are recorded too');
  assert.ok(log.some(e => e.action === 'login_failed') && log.some(e => e.action === 'login'));
  assert.ok(!text.includes('very-secret-body-text') && !text.includes(PW) && !text.includes('definitely-wrong-password'));
  assert.ok((await api.get('/audit?q=Tina')).data.every(e => /tina/i.test(JSON.stringify(e))));
});

test('wrong codes count toward the lockout', async () => {
  setCk(await login('tfa@example.com')); const s = (await api.post('/account/2fa/setup')).data; await api.post('/account/2fa/enable', { code: totp(s.secret) });
  let last; for (let i = 0; i < 12; i++) last = (await login('tfa@example.com', PW, String(100000 + i))).status;
  assert.equal(last, 429);
});
