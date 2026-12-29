// Signing in and out: password, two-factor, Google/Microsoft sign-in
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  DUMMY_HASH, VERSION, app, attempts, audit, authUser, bad, bcrypt, cfg, cookie, crypto, db, intConf, sha256, token, totpVerify, useRecovery, wrap
} = ctx;
function startSession(req, res, u, how = '') {
  const now = Date.now(), t = token(32), ip = req.ip, days = ctx.sessionDays();
  db.prepare('DELETE FROM sessions WHERE expires<?').run(now);
  db.prepare("INSERT INTO sessions (token,expires,seen,user_id,created,ip,ua) VALUES (?,?,?,?,datetime('now'),?,?)").run(sha256(t), now + days * 864e5, now, u.id, ip, String(req.headers['user-agent'] || '').slice(0, 200));
  db.prepare("UPDATE users SET last_login=datetime('now') WHERE id=?").run(u.id);
  audit('login', { user: u, ip, status: 200, ...(how ? { detail: how } : {}) });
  res.setHeader('Set-Cookie', `sid=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${days * 86400}${cfg.SECURE || req.secure ? '; Secure' : ''}`);
}
// ---- sign in with Google / Microsoft: only for people who already have a user here (matched by verified email); never creates accounts ----
const SSO = {
  google: { name: 'Google', auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', iss: /^(https:\/\/)?accounts\.google\.com$/ },
  microsoft: { name: 'Microsoft', auth: t => `https://login.microsoftonline.com/${t}/oauth2/v2.0/authorize`, token: t => `https://login.microsoftonline.com/${t}/oauth2/v2.0/token` },
};
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function ssoConf(p) {
  const c = intConf();
  if (p === 'google') return c.sso_google_id && c.sso_google_secret ? { id: c.sso_google_id, secret: c.sso_google_secret, domain: c.sso_domain.toLowerCase() } : null;
  if (p === 'microsoft') return c.sso_ms_id && c.sso_ms_secret && GUID.test(c.sso_ms_tenant) ? { id: c.sso_ms_id, secret: c.sso_ms_secret, tenant: c.sso_ms_tenant.toLowerCase(), domain: c.sso_domain.toLowerCase() } : null;
  return null;
}
const ssoStates = new Map();                            // state → { provider, nonce, verifier, exp }: one-time, ten minutes, and tied to the browser that started it by a cookie
const ssoBack = (res, msg) => res.redirect('/?sso_error=' + encodeURIComponent(String(msg).slice(0, 200)));
app.get('/auth/:provider/start', wrap((req, res) => {
  const p = req.params.provider, conf = SSO[p] && ssoConf(p);
  if (!conf) return ssoBack(res, 'That sign-in method is not set up.');
  for (const [k, v] of ssoStates) if (v.exp < Date.now()) ssoStates.delete(k);
  if (ssoStates.size > 2000) return ssoBack(res, 'Too many sign-in attempts. Try again in a few minutes.');
  const state = crypto.randomBytes(24).toString('hex'), nonce = crypto.randomBytes(16).toString('hex'), verifier = crypto.randomBytes(48).toString('base64url');
  ssoStates.set(state, { provider: p, nonce, verifier, exp: Date.now() + 10 * 60e3 });
  const q = new URLSearchParams({ client_id: conf.id, redirect_uri: `${cfg.BASE_URL}/auth/callback`, response_type: 'code', scope: 'openid email profile', state, nonce, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'select_account', ...(p === 'google' && conf.domain ? { hd: conf.domain } : {}) });
  res.setHeader('Set-Cookie', `sso=${state}; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=600${cfg.SECURE || req.secure ? '; Secure' : ''}`);
  res.redirect((p === 'google' ? SSO.google.auth : SSO.microsoft.auth(conf.tenant)) + '?' + q);
}));
app.get('/auth/callback', wrap(async (req, res) => {
  const state = String(req.query.state || ''), st = ssoStates.get(state); ssoStates.delete(state);
  res.setHeader('Set-Cookie', 'sso=; HttpOnly; Path=/auth; Max-Age=0');
  const deny = (why, msg) => { audit('login_failed', { user: { name: 'sso' }, detail: 'sso: ' + why, status: 401, ip: req.ip }); ssoBack(res, msg || 'Sign-in failed. Try again, or use your password.'); };
  if (!st || st.exp < Date.now() || cookie(req).sso !== state) return deny('bad state', 'That sign-in link expired. Start again.');
  if (req.query.error) return deny('provider error: ' + req.query.error, String(req.query.error_description || req.query.error));
  const conf = ssoConf(st.provider), code = String(req.query.code || '');
  if (!conf || !code) return deny('no code');
  try {
    const url = process.env.OAUTH_TOKEN_URL || (st.provider === 'google' ? SSO.google.token : SSO.microsoft.token(conf.tenant));   // OAUTH_TOKEN_URL exists only so the tests can use a fake provider
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: `${cfg.BASE_URL}/auth/callback`, client_id: conf.id, client_secret: conf.secret, code_verifier: st.verifier }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.id_token) return deny('token exchange failed', j.error_description || 'The provider refused the sign-in.');
    const pl = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64url').toString());   // straight from the token endpoint over TLS with our secret, so no signature check is needed; claims are still verified
    const aud = [].concat(pl.aud);
    if (!aud.includes(conf.id) || pl.nonce !== st.nonce || !(+pl.exp > Date.now() / 1000 - 60)) return deny('token claims');
    if (st.provider === 'google' ? !SSO.google.iss.test(String(pl.iss)) || pl.email_verified !== true : String(pl.tid || '').toLowerCase() !== conf.tenant || pl.iss !== `https://login.microsoftonline.com/${conf.tenant}/v2.0`) return deny('issuer or verification');
    const email = String(pl.email || (st.provider === 'microsoft' ? pl.preferred_username : '') || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return deny('no email');
    if (conf.domain && email.split('@')[1] !== conf.domain && !(st.provider === 'google' && String(pl.hd || '').toLowerCase() === conf.domain)) return deny('domain ' + email, `Only ${conf.domain} accounts can sign in here.`);
    const u = db.prepare('SELECT * FROM users WHERE email=? AND active=1').get(email);
    if (!u) return deny('no user ' + email, `${email} has no account here. Ask an administrator to add you under Users.`);
    startSession(req, res, u, 'via ' + SSO[st.provider].name);
    res.redirect('/');
  } catch (e) { deny('error ' + e.message); }
}));
app.post('/api/login', wrap((req, res) => {
  const now = Date.now(), ip = req.ip;
  let email = String(req.body.email ?? req.body.username ?? '').trim().toLowerCase();
  if (!email && db.prepare('SELECT COUNT(*) n FROM users').get().n === 1) email = db.prepare('SELECT email FROM users').get().email;   // single-user installs may omit the name
  const keys = [ip, 'u:' + email];
  if (attempts.size > 5000) for (const [k, v] of attempts) if (!v.some(t => now - t < 15 * 60e3)) attempts.delete(k);
  const recent = k => (attempts.get(k) || []).filter(t => now - t < 15 * 60e3);
  if (keys.some(k => recent(k).length >= (k === ip ? 10 : 30))) throw bad('Too many attempts, try again later', 429);
  const u = db.prepare('SELECT * FROM users WHERE email=? AND active=1').get(email);
  const ok = bcrypt.compareSync(String(req.body.password || ''), u ? u.password_hash : DUMMY_HASH) && !!u;   // same work whether or not the account exists
  const fail = why => { for (const k of keys) attempts.set(k, [...recent(k), now]); audit('login_failed', { user: { name: email }, detail: why, status: 401, ip }); throw bad(why === 'wrong code' ? 'That code is not valid' : 'Wrong email or password', 401); };
  if (!ok) fail('wrong password');
  if (u.totp_enabled) {
    if (!String(req.body.code || '').trim()) return res.status(401).json({ error: 'Enter the 6-digit code from your authenticator app', needs_code: true });
    if (!(totpVerify(u, req.body.code) || useRecovery(u, req.body.code))) fail('wrong code');
  }
  attempts.delete('u:' + email);                       // a successful sign-in clears that account's failure counter
  startSession(req, res, u);
  res.json({ ok: true });
}));
app.post('/api/logout', (req, res) => {
  const t = cookie(req).sid; if (t) { const u = authUser(req); if (u) audit('logout', { user: u, ip: req.ip, status: 200, detail: req.body?.idle ? 'left idle' : '' }); db.prepare('DELETE FROM sessions WHERE token=?').run(sha256(t)); }
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0'); res.json({ ok: true });
});
app.get('/api/me', (req, res) => {
  const u = authUser(req);
  res.json(u ? { authed: true, version: { version: VERSION.version, build: VERSION.build }, user: { id: u.id, name: u.name, first_name: ctx.firstOf(u), email: u.email, group: u.group_name, is_admin: u.is_admin, owner: u.owner, idle: ctx.idleMinutes(), perms: u.perms, mail_links: !!(ctx.canMailLinks && ctx.canMailLinks()) } } : { authed: false, idled: !!req._idledOut, idle: ctx.idleMinutes(), sso: { google: !!ssoConf('google'), microsoft: !!ssoConf('microsoft') }, reset: !!(ctx.canMailLinks && ctx.canMailLinks()) });
});

Object.assign(ctx, {
  GUID, startSession
});
};
