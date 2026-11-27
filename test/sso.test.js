const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { boot } = require('./helpers');
let T, api, adminCk, groups = {}, tok, claims = {};
const TENANT = '11111111-2222-3333-4444-555555555555', GID = 'g-client.apps.googleusercontent.com', MID = '99999999-2222-3333-4444-555555555555';
const jwt = c => 'h.' + Buffer.from(JSON.stringify(c)).toString('base64url') + '.s';
before(async () => {
  tok = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { res.setHeader('content-type', 'application/json'); const f = Object.fromEntries(new URLSearchParams(b));
    if (f.code !== 'good') { res.statusCode = 400; return res.end(JSON.stringify({ error: 'invalid_grant' })); } res.end(JSON.stringify({ access_token: 'a', id_token: jwt(claims) })); }); });
  await new Promise(r => tok.listen(0, '127.0.0.1', r)); process.env.OAUTH_TOKEN_URL = `http://127.0.0.1:${tok.address().port}/t`;
  T = await boot({ smtp: false }); api = T.api; await T.login(); adminCk = T.getCookie();
  for (const g of (await api.get('/groups')).data.groups) groups[g.name] = g.id;
  await api.post('/users', { email: 'jason@boxtobox.tech', name: 'Jason', password: 'a-long-test-password', group_id: groups.Staff });
  const off = await api.post('/users', { email: 'gone@boxtobox.tech', name: 'Gone', password: 'a-long-test-password', group_id: groups.Staff }); await api.put('/users/' + off.data.id, { active: 0 });
});
after(() => { T.close(); tok.close(); });
const cfg = body => api.put('/integrations', body);
const begin = async p => { const r = await fetch(`${T.base}/auth/${p}/start`, { redirect: 'manual' }); const loc = r.headers.get('location'); if (!loc) return { r }; const u = new URL(loc); const ck = (r.headers.getSetCookie?.() || [r.headers.get('set-cookie')])[0].split(';')[0]; return { r, u, state: u.searchParams.get('state'), nonce: u.searchParams.get('nonce'), ck }; };
const finish = (b, { code = 'good', cookie = b.ck, state = b.state } = {}) => fetch(`${T.base}/auth/callback?state=${state}&code=${code}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });
const good = (b, o = {}) => ({ iss: 'https://accounts.google.com', aud: GID, nonce: b.nonce, exp: Math.floor(Date.now() / 1000) + 600, email: 'jason@boxtobox.tech', email_verified: true, ...o });
const loc = r => decodeURIComponent(r.headers.get('location') || '');
const signedIn = async r => { const c = (r.headers.getSetCookie?.() || []).find(x => x.startsWith('sid=')); if (!c) return null; const m = await fetch(T.base + '/api/me', { headers: { cookie: c.split(';')[0] } }); return (await m.json()).user?.email || null; };

test('buttons only appear once configured; settings are validated and secrets never returned', async () => {
  assert.deepEqual((await (await fetch(T.base + '/api/me')).json()).sso, { google: false, microsoft: false });
  assert.match(loc(await fetch(`${T.base}/auth/google/start`, { redirect: 'manual' })), /sso_error=/);
  for (const b of [{ sso_ms_tenant: 'common' }, { sso_ms_tenant: 'contoso.com' }, { sso_ms_id: 'nope' }, { sso_domain: 'x' }, { sso_google_id: 'has space' }]) assert.equal((await cfg(b)).status, 400, JSON.stringify(b));
  assert.equal((await cfg({ sso_domain: '@BoxToBox.tech', sso_google_id: GID, sso_google_secret: 'g-secret-xyz', sso_ms_id: MID, sso_ms_secret: 'm-secret-xyz', sso_ms_tenant: TENANT })).status, 200);
  assert.deepEqual((await (await fetch(T.base + '/api/me')).json()).sso, { google: true, microsoft: true });
  const v = (await api.get('/integrations')).data; assert.equal(v.sso_domain, 'boxtobox.tech'); assert.equal(v.sso_google_set, true);
  assert.ok(!JSON.stringify(v).includes('g-secret-xyz') && !JSON.stringify(v).includes('m-secret-xyz'));
  assert.equal(v.sso_redirect, 'http://localhost:3999/auth/callback');
});

test('Google: authorization URL, then a valid sign-in for an existing user', async () => {
  const b = await begin('google'); assert.equal(b.u.host, 'accounts.google.com'); assert.equal(b.u.searchParams.get('hd'), 'boxtobox.tech'); assert.equal(b.u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(b.u.searchParams.get('redirect_uri'), 'http://localhost:3999/auth/callback'); assert.match(b.ck, /^sso=/);
  claims = good(b); const r = await finish(b);
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/'); assert.equal(await signedIn(r), 'jason@boxtobox.tech');
  const log = (await api.get('/audit')).data; assert.ok(log.some(l => l.action === 'login' && /via Google/.test(l.detail)));
});

test('Google: forged or replayed callbacks, wrong claims, unknown/inactive users and wrong domain are all refused', async () => {
  let b = await begin('google'); claims = good(b);
  let r = await finish(b, { cookie: '' }); assert.match(loc(r), /sso_error=/); assert.equal(await signedIn(r), null, 'no browser cookie → login CSRF refused');
  b = await begin('google'); claims = good(b); r = await finish(b, { cookie: 'sso=otherstate' }); assert.equal(await signedIn(r), null);
  b = await begin('google'); claims = good(b); await finish(b); r = await finish(b); assert.equal(await signedIn(r), null, 'state is single-use');
  const cases = { 'wrong nonce': { nonce: 'x' }, 'wrong audience': { aud: 'someone-else' }, 'expired': { exp: 1 }, 'unverified email': { email_verified: false }, 'wrong issuer': { iss: 'https://evil.example' },
    'unknown user': { email: 'stranger@boxtobox.tech' }, 'inactive user': { email: 'gone@boxtobox.tech' }, 'wrong domain': { email: 'jason@gmail.com' }, 'no email': { email: '' } };
  for (const [name, over] of Object.entries(cases)) { b = await begin('google'); claims = good(b, over); r = await finish(b); assert.equal(await signedIn(r), null, name); assert.match(loc(r), /sso_error=/, name); }
  b = await begin('google'); claims = good(b); r = await finish(b, { code: 'bad' }); assert.equal(await signedIn(r), null, 'provider refuses the code');
  b = await begin('google'); r = await fetch(`${T.base}/auth/callback?state=${b.state}&error=access_denied&error_description=No`, { redirect: 'manual', headers: { cookie: b.ck } }); assert.match(loc(r), /sso_error=No/);
  assert.ok((await api.get('/audit?q=sso')).data.length >= 5, 'failures are in the audit log');
});

test('email address matches case-insensitively', async () => {
  const b = await begin('google'); claims = good(b, { email: 'Jason@BoxToBox.Tech' }); assert.equal(await signedIn(await finish(b)), 'jason@boxtobox.tech');
});

test('Microsoft: tenant is enforced; preferred_username is used when email is missing', async () => {
  const base = b => ({ iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, tid: TENANT, aud: MID, nonce: b.nonce, exp: Math.floor(Date.now() / 1000) + 600, preferred_username: 'jason@boxtobox.tech' });
  let b = await begin('microsoft'); assert.equal(b.u.pathname, `/${TENANT}/oauth2/v2.0/authorize`);
  claims = base(b); assert.equal(await signedIn(await finish(b)), 'jason@boxtobox.tech');
  b = await begin('microsoft'); claims = { ...base(b), tid: '00000000-0000-0000-0000-000000000000' }; assert.equal(await signedIn(await finish(b)), null, 'other tenant');
  b = await begin('microsoft'); claims = { ...base(b), iss: 'https://login.microsoftonline.com/other/v2.0' }; assert.equal(await signedIn(await finish(b)), null, 'wrong issuer');
  b = await begin('microsoft'); claims = { ...base(b), aud: 'x' }; assert.equal(await signedIn(await finish(b)), null, 'wrong audience');
});

test('password login still works, and turning a provider off removes it', async () => {
  T.setCookie(''); assert.equal((await T.call('POST', '/api/login', { email: 'jason@boxtobox.tech', password: 'a-long-test-password' }, { auth: false })).status, 200);
  T.setCookie(adminCk);
  await cfg({ sso_google_id: '', clear: ['sso_google_secret'] }); assert.deepEqual((await (await fetch(T.base + '/api/me')).json()).sso, { google: false, microsoft: true });
  assert.match(loc(await fetch(`${T.base}/auth/google/start`, { redirect: 'manual' })), /sso_error=/);
});
