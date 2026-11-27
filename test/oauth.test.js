const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http'), crypto = require('crypto');
const { boot, startSmtp } = require('./helpers');
let T, api, sm, tok, grants = [];
const jwt = email => 'x.' + Buffer.from(JSON.stringify({ email })).toString('base64url') + '.y';
let nextEmail = 'me@example.com', refreshToken = 'rt-secret-1', challenge = '';
before(async () => {
  sm = await startSmtp();
  tok = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d); req.on('end', () => {
      const f = Object.fromEntries(new URLSearchParams(b)); grants.push(f); res.setHeader('content-type', 'application/json');
      if (f.grant_type === 'authorization_code') {
        const ok = f.code === 'good-code' && crypto.createHash('sha256').update(f.code_verifier || '').digest('base64url') === challenge && f.client_secret === 'cs-secret';
        if (!ok) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Code was not valid' })); }
        return res.end(JSON.stringify({ access_token: 'at-1', refresh_token: refreshToken || undefined, id_token: jwt(nextEmail), expires_in: 3600 }));
      }
      if (f.grant_type === 'refresh_token') return res.end(JSON.stringify({ access_token: 'at-refreshed', expires_in: 3600 }));
      res.statusCode = 400; res.end('{}');
    });
  });
  await new Promise(r => tok.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { OAUTH_TOKEN_URL: `http://127.0.0.1:${tok.address().port}/token`, OAUTH_SMTP_HOST: '127.0.0.1', OAUTH_SMTP_PORT: String(sm.port) });
  T = await boot({ smtp: false, env: { SMTP_FROM: undefined, SMTP_HOST: undefined } }); api = T.api; await T.login();
});
after(() => { T.close(); sm.server.close(); tok.close(); });
const cb = qs => fetch(T.base + '/oauth/callback?' + qs, { redirect: 'manual' });
const start = async provider => { const r = await api.post('/integrations/oauth/start', { provider }); if (r.status !== 200) return r; const u = new URL(r.data.url); challenge = u.searchParams.get('code_challenge'); return { status: 200, u, data: r.data }; };

test('needs administrator, valid provider and saved credentials first', async () => {
  const ck = T.getCookie(); T.setCookie(''); assert.equal((await api.post('/integrations/oauth/start', { provider: 'google' })).status, 401); T.setCookie(ck);
  assert.equal((await api.put('/integrations', { oauth_provider: 'yahoo' })).status, 400);
  assert.equal((await api.put('/integrations', { oauth_tenant: 'bad tenant!' })).status, 400);
  assert.equal((await api.post('/integrations/oauth/start', { provider: 'google' })).status, 400, 'no credentials yet');
});

test('Google: start URL has PKCE, offline access and our redirect; callback stores a sealed refresh token', async () => {
  assert.equal((await api.put('/integrations', { oauth_provider: 'google', oauth_client_id: 'cid-123.apps.googleusercontent.com', oauth_client_secret: 'cs-secret' })).status, 200);
  const s = await start('google'); assert.equal(s.u.host, 'accounts.google.com');
  assert.equal(s.u.searchParams.get('code_challenge_method'), 'S256'); assert.equal(s.u.searchParams.get('access_type'), 'offline');
  assert.equal(s.u.searchParams.get('redirect_uri'), 'http://localhost:3999/oauth/callback'); assert.match(s.u.searchParams.get('scope'), /mail\.google\.com/);
  const state = s.u.searchParams.get('state');
  let r = await cb('state=nope&code=good-code'); assert.match(r.headers.get('location'), /mail_error=/);
  r = await cb(`state=${state}&code=good-code`); assert.match(r.headers.get('location'), /#\/settings\?mail=me%40example\.com/);
  r = await cb(`state=${state}&code=good-code`); assert.match(r.headers.get('location'), /mail_error=/, 'state is single-use');
  const v = (await api.get('/integrations')).data;
  assert.equal(v.oauth_connected, true); assert.equal(v.oauth_email, 'me@example.com'); assert.equal(v.oauth_secret_set, true); assert.equal(v.smtp_ready, true);
  for (const body of [JSON.stringify(v), JSON.stringify((await api.get('/settings')).data)]) assert.ok(!body.includes('rt-secret-1') && !body.includes('cs-secret'));
});

test('sending uses XOAUTH2 with a freshly refreshed access token', async () => {
  const r = await api.post('/integrations/test-email', { to: 'dest@example.com' }); assert.equal(r.status, 200, JSON.stringify(r.data));
  const m = sm.messages.at(-1), auth = Buffer.from(m.auth.split(/\s+/).pop(), 'base64').toString();
  assert.match(m.auth, /XOAUTH2/); assert.match(auth, /user=me@example\.com/); assert.match(auth, /auth=Bearer at-refreshed/);
  assert.match(m.from, /me@example\.com/);
  assert.ok(grants.some(g => g.grant_type === 'refresh_token' && g.refresh_token === 'rt-secret-1' && g.client_id.startsWith('cid-123')));
});

test('provider errors, missing refresh token and bad code come back as readable messages', async () => {
  let s = await start('google'); let r = await cb(`state=${s.u.searchParams.get('state')}&error=access_denied&error_description=${encodeURIComponent('User said no')}`);
  assert.match(decodeURIComponent(r.headers.get('location')), /mail_error=User said no/);
  s = await start('google'); r = await cb(`state=${s.u.searchParams.get('state')}&code=wrong`); assert.match(decodeURIComponent(r.headers.get('location')), /Code was not valid/);
  refreshToken = ''; s = await start('google'); r = await cb(`state=${s.u.searchParams.get('state')}&code=good-code`); assert.match(decodeURIComponent(r.headers.get('location')), /ongoing access/); refreshToken = 'rt-secret-1';
  assert.equal((await api.get('/integrations')).data.oauth_connected, true, 'a failed attempt leaves the working connection alone');
});

test('Microsoft: tenant goes into the URL; changing app or provider drops the old connection; disconnect clears everything', async () => {
  await api.put('/integrations', { oauth_provider: 'microsoft', oauth_client_id: 'ms-app-id', oauth_client_secret: 'cs-secret', oauth_tenant: '11111111-2222-3333-4444-555555555555' });
  assert.equal((await api.get('/integrations')).data.oauth_connected, false, 'switching provider invalidates the old sign-in');
  const s = await start('microsoft'); assert.equal(s.u.host, 'login.microsoftonline.com'); assert.match(s.u.pathname, /^\/11111111-2222-3333-4444-555555555555\/oauth2\/v2\.0\/authorize$/); assert.match(s.u.searchParams.get('scope'), /SMTP\.Send/);
  nextEmail = 'billing@contoso.com'; const r = await cb(`state=${s.u.searchParams.get('state')}&code=good-code`); assert.match(r.headers.get('location'), /mail=billing%40contoso\.com/);
  assert.equal((await api.get('/integrations')).data.oauth_connected, true);
  assert.equal((await api.post('/integrations/oauth/start', { provider: 'google' })).status, 400, 'provider must match what is saved');
  await api.put('/integrations', { oauth_client_id: 'different-app' }); assert.equal((await api.get('/integrations')).data.oauth_connected, false);
  const d = (await api.post('/integrations/oauth/disconnect')).data; assert.equal(d.oauth_provider, ''); assert.equal(d.oauth_secret_set, false); assert.equal(d.smtp_ready, false);
});
