// Passkeys: sign in with Face ID, Touch ID, Windows Hello or a security key instead of a password (WebAuthn).
// A passkey needs the device and its fingerprint, face or PIN, so it counts as two steps on its own: no authenticator code after it.
// Adding one needs your password, so a session left open on someone else's computer can't quietly add theirs.
module.exports = ctx => {
const { app, api, wrap, bad, db, bcrypt, authUser, audit, attempts, cfg, token } = ctx;
const WA = require('@simplewebauthn/server');

db.exec(`CREATE TABLE IF NOT EXISTS user_passkeys (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cred_id TEXT NOT NULL UNIQUE, public_key BLOB NOT NULL, counter INTEGER NOT NULL DEFAULT 0, transports TEXT DEFAULT '', name TEXT DEFAULT '',
  backed_up INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')), last_used TEXT DEFAULT '')`);

// the site a passkey belongs to is this CRM's own address (BASE_URL); a passkey made on staging doesn't work on production, and the reverse
const site = () => { const u = new URL(cfg.BASE_URL); return { rpID: u.hostname, origin: u.origin }; };
const pending = new Map();                    // challenge id → { challenge, user_id?, expires }
const hold = (key, v) => { const now = Date.now(); for (const [k, x] of pending) if (x.expires < now) pending.delete(k); if (pending.size > 2000) pending.clear(); pending.set(key, { ...v, expires: now + 5 * 60e3 }); };
const take = key => { const v = pending.get(key); pending.delete(key); return v && v.expires > Date.now() ? v : null; };
const deviceName = ua => { ua = String(ua || ''); return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'Passkey'; };
const list = uid => db.prepare('SELECT id, name, created_at, last_used, backed_up FROM user_passkeys WHERE user_id=? ORDER BY id').all(uid).map(p => ({ ...p, backed_up: !!p.backed_up }));

// ---- your passkeys (signed in) ----
api.get('/account/passkeys', wrap((req, res) => res.json(list(authUser(req).id))));
api.post('/account/passkeys/options', wrap(async (req, res) => {
  const u = authUser(req), row = db.prepare('SELECT * FROM users WHERE id=?').get(u.id);
  if (!bcrypt.compareSync(String(req.body?.password || ''), row.password_hash)) throw bad('Password is wrong', 401);
  const { rpID } = site();
  const opts = await WA.generateRegistrationOptions({
    rpName: 'BoxToBox CRM', rpID, userName: row.email, userDisplayName: row.name || row.email, userID: new TextEncoder().encode('u' + row.id),
    attestationType: 'none', authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    excludeCredentials: db.prepare('SELECT cred_id, transports FROM user_passkeys WHERE user_id=?').all(row.id).map(p => ({ id: p.cred_id, transports: p.transports ? p.transports.split(',') : undefined })),
  });
  hold('reg:' + row.id, { challenge: opts.challenge, user_id: row.id });
  res.json(opts);
}));
api.post('/account/passkeys', wrap(async (req, res) => {
  const u = authUser(req), p = take('reg:' + u.id); if (!p) throw bad('That took too long. Start again.');
  const { rpID, origin } = site();
  let v; try { v = await WA.verifyRegistrationResponse({ response: req.body?.response, expectedChallenge: p.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }); }
  catch (e) { throw bad('The passkey could not be added: ' + e.message); }
  if (!v.verified || !v.registrationInfo) throw bad('The passkey could not be checked');
  const c = v.registrationInfo.credential;
  if (db.prepare('SELECT 1 FROM user_passkeys WHERE cred_id=?').get(c.id)) throw bad('That passkey is already added');
  const name = String(req.body?.name || '').trim().slice(0, 60) || deviceName(req.headers['user-agent']);
  db.prepare('INSERT INTO user_passkeys (user_id, cred_id, public_key, counter, transports, name, backed_up) VALUES (?,?,?,?,?,?,?)')
    .run(u.id, c.id, Buffer.from(c.publicKey), c.counter || 0, (c.transports || []).join(','), name, v.registrationInfo.credentialBackedUp ? 1 : 0);
  audit('passkey_added', { user: u, detail: name, ip: req.ip, status: 200 });
  res.json(list(u.id));
}));
const mine = (req, id) => { const p = db.prepare('SELECT * FROM user_passkeys WHERE id=? AND user_id=?').get(+id, authUser(req).id); if (!p) { const e = new Error('That passkey no longer exists'); e.status = 404; throw e; } return p; };
api.put('/account/passkeys/:id', wrap((req, res) => { const p = mine(req, req.params.id), name = String(req.body?.name || '').trim().slice(0, 60); if (!name) throw bad('Give it a name'); db.prepare('UPDATE user_passkeys SET name=? WHERE id=?').run(name, p.id); res.json(list(p.user_id)); }));
api.delete('/account/passkeys/:id', wrap((req, res) => { const p = mine(req, req.params.id); db.prepare('DELETE FROM user_passkeys WHERE id=?').run(p.id); audit('passkey_removed', { user: authUser(req), detail: p.name, ip: req.ip, status: 200 }); res.json(list(p.user_id)); }));

// ---- signing in with one (not signed in yet) ----
const tooMany = ip => (attempts.get('pk:' + ip) || []).filter(t => Date.now() - t < 15 * 60e3).length >= 20;
const failed = ip => attempts.set('pk:' + ip, [...(attempts.get('pk:' + ip) || []).filter(t => Date.now() - t < 15 * 60e3), Date.now()]);
app.post('/api/login/passkey/options', wrap(async (req, res) => {
  if (tooMany(req.ip)) throw bad('Too many attempts, try again later', 429);
  const { rpID } = site(), opts = await WA.generateAuthenticationOptions({ rpID, userVerification: 'required', allowCredentials: [] });   // the device offers the passkeys it holds for this site
  const id = token(16); hold('login:' + id, { challenge: opts.challenge });
  res.json({ id, options: opts });
}));
app.post('/api/login/passkey', wrap(async (req, res) => {
  const ip = req.ip; if (tooMany(ip)) throw bad('Too many attempts, try again later', 429);
  const fail = why => { failed(ip); audit('login_failed', { user: { name: 'passkey' }, detail: why, status: 401, ip }); throw bad('That passkey was not accepted', 401); };
  const p = take('login:' + String(req.body?.id || '')); if (!p) throw bad('That took too long. Try again.');
  const resp = req.body?.response; if (!resp || typeof resp !== 'object' || typeof resp.id !== 'string') fail('no response');
  const k = db.prepare('SELECT k.*, u.active FROM user_passkeys k JOIN users u ON u.id=k.user_id WHERE k.cred_id=?').get(resp.id);
  if (!k || !k.active) fail('unknown passkey');
  const { rpID, origin } = site();
  let v; try { v = await WA.verifyAuthenticationResponse({ response: resp, expectedChallenge: p.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
    credential: { id: k.cred_id, publicKey: new Uint8Array(k.public_key), counter: k.counter, transports: k.transports ? k.transports.split(',') : undefined } }); }
  catch (e) { fail('verify: ' + e.message); }
  if (!v || !v.verified) fail('not verified');
  db.prepare("UPDATE user_passkeys SET counter=?, last_used=datetime('now') WHERE id=?").run(v.authenticationInfo.newCounter, k.id);
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(k.user_id);
  ctx.startSession(req, res, u, 'with a passkey (' + k.name + ')');
  res.json({ ok: true });
}));
// how many passkeys someone has, for the account page and the users list
ctx.passkeyCount = uid => db.prepare('SELECT COUNT(*) n FROM user_passkeys WHERE user_id=?').get(uid).n;
};
