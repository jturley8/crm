// Settings, my account, users and groups, integrations, per-company email
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  CURRENCIES, GUID, INT_SECRET, LOCALES, MAIL_S, MAIL_T, OAUTH, S, VERSION, actor, api, applyIntegrations, audit, authUser, b32enc, bad, bcrypt, cfg,
  cookie, countryCode, crypto, dataDir, db, explainMailError, fs, getCompany, getSettings, hashCode, intConf, mailAvailable, mailConf, mailFor, mailOk,
  mailers, mcKey, namePartsOf, oauthStates, oauthTransport, ownMail, path, permsOf, portalLink, seal, sendMail, setSetting, sha256, token, totpVerify,
  useRecovery, wrap
} = ctx;
// ---------- settings ----------
// about this install: version, build and (for admins) where the data lives
const STARTED = Date.now();
api.get('/about', wrap((req, res) => {
  const me = authUser(req), out = { version: VERSION.version, build: VERSION.build, date: VERSION.date, commit: VERSION.commit || '', node: process.version, uptime_s: Math.round((Date.now() - STARTED) / 1000) };
  if (me.is_admin) { out.data_dir = dataDir; try { out.db_bytes = fs.statSync(path.join(dataDir, 'crm.db')).size; } catch { } out.base_url = cfg.BASE_URL; }
  res.json(out);
}));

// never sent to the browser: key hashes, tokens, secrets, private calendar addresses and sync bookkeeping (every signed-in person reads /settings)
const SECRET_SETTING = /(_hash|_token|_secret|_refresh|_pw|_key)$|^(calsync_feeds|mailsync_state|calsync_last|mailsync_last|mail_sending|mail_queue)$/;
// the how-to guide opened from the account menu; Settings can point it somewhere else, or clear it to hide the link
const GUIDE_URL = 'https://claude.ai/artifact/HAA7ZRhNAot2KENtfivZbM';
api.get('/settings', wrap((req, res) => { const s = getSettings(); delete s.admin_hash; delete s.owner_env_pw; delete s.cal_token; s.stripe_enabled = !!cfg.stripe; s.smtp_enabled = mailAvailable(); s.smtp_from = cfg.MAIL_FROM || ''; s.base_url = cfg.BASE_URL; s.guide_url ??= GUIDE_URL; for (const k of Object.keys(s)) if (k.startsWith('int_') || /^(mc\d+_|bkd_)/.test(k) || SECRET_SETTING.test(k)) delete s[k]; res.json(s); }));
api.put('/settings', wrap((req, res) => {
  const b = req.body, out = {};
  if (b.base_currency !== undefined) out.base_currency = S.enm(...CURRENCIES)(b.base_currency);
  if (b.default_currency !== undefined) out.default_currency = S.enm(...CURRENCIES)(b.default_currency);
  if (b.default_locale !== undefined) out.default_locale = S.enm(...LOCALES)(b.default_locale);
  if (b.powered_by !== undefined) out.powered_by = b.powered_by ? '1' : '0';
  if (b.default_country !== undefined) out.default_country = countryCode(b.default_country) || 'US';
  if (b.default_rate !== undefined) out.default_rate = String(S.int(0, 1e9)(b.default_rate));
  if (b.mail_copy_me !== undefined) out.mail_copy_me = S.bool(b.mail_copy_me) ? '1' : '0';
  if (b.enquiry_on !== undefined) out.enquiry_on = S.bool(b.enquiry_on) ? '1' : '0';
  for (const [k, n] of [['enquiry_title', 120], ['enquiry_intro', 600], ['enquiry_thanks', 600]]) if (b[k] !== undefined) out[k] = S.str(n)(b[k]);
  if (b.audit_keep_days !== undefined) { out.audit_keep_days = String(S.int(30, 3650)(b.audit_keep_days)); }
  if (b.mileage_rate !== undefined) out.mileage_rate = String(S.int(0, 1e7)(b.mileage_rate));
  if (b.mileage_unit !== undefined) out.mileage_unit = S.enm('mi', 'km')(b.mileage_unit);
  if (b.quote_accept_invoice !== undefined) out.quote_accept_invoice = S.bool(b.quote_accept_invoice) ? '1' : '0';
  if (b.quote_accept_deposit !== undefined) out.quote_accept_deposit = String(S.int(0, 99)(b.quote_accept_deposit));
  if (b.quote_accept_balance_days !== undefined) out.quote_accept_balance_days = String(S.int(0, 365)(b.quote_accept_balance_days));
  if (b.guide_url !== undefined) {
    if (!authUser(req).is_admin) throw bad('Only an administrator can change the guide link', 403);
    const u = String(b.guide_url || '').trim(); let ok = !u; try { ok = ok || (new URL(u).protocol === 'https:' && u.length <= 500); } catch { }
    if (!ok) throw bad('Enter a full address that starts with https://'); out.guide_url = u;
  }
  if (b.simple_mode !== undefined) out.simple_mode = S.bool(b.simple_mode) ? '1' : '0';
  for (const [k, list] of [['idle_minutes', ctx.IDLE_CHOICES], ['session_days', ctx.DAY_CHOICES]]) if (b[k] !== undefined) {
    if (!authUser(req).is_admin) throw bad('Only an administrator can change when people are signed out', 403);
    if (!list.includes(+b[k]) || b[k] === '' || b[k] === null) throw bad('Choose one of the listed times'); out[k] = String(+b[k]);
  }
  if (b.backup_keep !== undefined) out.backup_keep = String(S.int(1, 3650)(b.backup_keep));
  if (b.timezone !== undefined) { try { new Intl.DateTimeFormat('en-US', { timeZone: b.timezone }); } catch { throw bad('Unknown timezone (use a name like America/Los_Angeles)'); } out.timezone = b.timezone; }
  if (b.fx !== undefined) {
    const fx = typeof b.fx === 'string' ? JSON.parse(b.fx) : b.fx, clean = {};
    for (const c of CURRENCIES) { const n = +fx?.[c]; if (!(n > 0 && n < 1e6)) throw bad(`Exchange rate for ${c} must be a positive number`); clean[c] = n; }
    out.fx = JSON.stringify(clean);
  }
  for (const [k, v] of Object.entries(out)) setSetting(k, v);
  if (out.session_days) db.prepare("UPDATE sessions SET expires=MIN(expires, (CAST(strftime('%s', created) AS INTEGER) + ?) * 1000) WHERE created IS NOT NULL").run(out.session_days * 86400);   // a shorter limit covers people who are already signed in
  cfg.tzCache.at = 0;
  res.json({ ok: true });
}));
api.post('/password', wrap((req, res) => {
  const me = authUser(req), row = db.prepare('SELECT * FROM users WHERE id=?').get(me.id);
  if (!bcrypt.compareSync(String(req.body.current || ''), row.password_hash)) throw bad('Current password is wrong', 401);
  if (String(req.body.next || '').length < 10) throw bad('Use at least 10 characters');
  if (req.body.confirm !== undefined && req.body.confirm !== req.body.next) throw bad('The two new passwords don\'t match');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(req.body.next, 10), me.id);
  db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(me.id, sha256(cookie(req).sid || ''));   // sign out this person's other devices
  res.json({ ok: true });
}));

// ---------- my account: two-factor, sessions ----------
const myRow = req => db.prepare('SELECT * FROM users WHERE id=?').get(authUser(req).id);
// saved list views: { page: [{ name, hash, mode, ... }] } — validated and size-limited, never executed
const VIEW_PAGES = ['contacts', 'projects', 'invoices', 'quotes', 'time', 'expenses', 'tasks', 'products'];
function cleanViews(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('Saved views must be an object');
  const out = {}, str = (x, n) => String(x ?? '').slice(0, n);
  for (const [page, list] of Object.entries(v)) {
    if (!VIEW_PAGES.includes(page) || !Array.isArray(list)) continue;
    out[page] = list.slice(-30).filter(x => x && typeof x === 'object' && str(x.name, 60).trim() && /^#\/[\w-]+(\?[^\s]*)?$/.test(String(x.hash || ''))).map(x => ({
      name: str(x.name, 60).trim(), hash: str(x.hash, 4000), mode: str(x.mode, 20), modePref: str(x.modePref, 80), colsPref: str(x.colsPref, 80), cols: str(x.cols, 2000), density: ['compact', 'standard', 'cozy'].includes(x.density) ? x.density : 'standard',
      sort: x.sort && typeof x.sort === 'object' ? { col: str(x.sort.col, 80), dir: x.sort.dir === 'descending' ? 'descending' : 'ascending' } : null,
    }));
  }
  if (JSON.stringify(out).length > 100000) throw bad('That is too many saved views');
  return out;
}
api.get('/account/views', wrap((req, res) => { const u = authUser(req); if (!u.id) return res.json({}); let v = {}; try { v = JSON.parse(myRow(req).saved_views || '{}'); } catch { /* start again */ } res.json(v); }));
api.put('/account/views', wrap((req, res) => { const u = authUser(req); if (!u.id) throw bad('Sign in to save views', 403); const v = cleanViews(req.body.views); db.prepare('UPDATE users SET saved_views=? WHERE id=?').run(JSON.stringify(v), u.id); res.json(v); }));
api.get('/account', wrap((req, res) => {
  const u = myRow(req), cur = cookie(req).sid;
  res.json({ name: u.name, first_name: u.first_name || '', last_name: u.last_name || '', phone: u.phone || '', job_title: u.job_title || '', email: u.email, email_verified: !!u.email_verified, email_is_address: /@/.test(u.email), can_mail: ctx.canMailLinks(), totp_enabled: !!u.totp_enabled, recovery_left: JSON.parse(u.recovery_codes || '[]').length,
    sessions: db.prepare('SELECT token,created,ip,ua,expires FROM sessions WHERE user_id=? AND expires>? AND seen>=? ORDER BY created DESC').all(u.id, Date.now(), ctx.idleSince()).map(s => ({ id: s.token.slice(0, 16), created: s.created, ip: s.ip, ua: s.ua, current: !!cur && s.token === sha256(cur) })) });
}));
// your own name, email (your sign-in), phone and job title; changing the email needs your current password
api.put('/account/profile', wrap((req, res) => {
  const u = myRow(req), b = req.body || {}, set = {};
  for (const k of ['first_name', 'last_name']) if (b[k] !== undefined) set[k] = S.str(60)(b[k]) || '';
  if ('first_name' in set || 'last_name' in set) { namePartsOf(set, u); if (!set.name) throw bad('Enter your name'); }
  if (b.phone !== undefined) set.phone = ctx.fmtPhone(S.str(60)(b.phone) || '', '');       // tidied the same way as contacts' phone numbers
  if (b.job_title !== undefined) set.job_title = S.str(80)(b.job_title) || '';
  if (b.email !== undefined) {
    const e = cleanLogin(b.email);
    if (e.includes('@')) S.email(e);                         // an email must look like one (same check as contacts); a plain username is fine too
    if (e !== u.email.toLowerCase()) {
      if (!bcrypt.compareSync(String(b.current || ''), u.password_hash)) throw bad('Enter your current password to change your sign-in email', 401);
      if (db.prepare('SELECT 1 FROM users WHERE email=? AND id<>?').get(e, u.id)) throw bad('That email/username is already in use', 409);
      set.email = e; set.email_verified = 0;      // a new address needs confirming again
    }
  }
  const keys = Object.keys(set);
  if (keys.length) { db.prepare(`UPDATE users SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`).run(...keys.map(k => set[k]), u.id); audit(set.email ? 'profile_email_changed' : 'profile_updated', { user: authUser(req), ip: req.ip, status: 200, detail: set.email ? `${u.email} → ${set.email}` : '' }); }
  const n = myRow(req); res.json({ name: n.name, first_name: n.first_name || '', last_name: n.last_name || '', email: n.email, phone: n.phone || '', job_title: n.job_title || '' });
}));
api.post('/account/2fa/setup', wrap((req, res) => {
  const u = myRow(req); if (u.totp_enabled) throw bad('Two-factor sign-in is already on');
  const secret = b32enc(crypto.randomBytes(20));
  db.prepare('UPDATE users SET totp_secret=? WHERE id=?').run(secret, u.id);
  const issuer = encodeURIComponent('CRM');
  res.json({ secret, otpauth: `otpauth://totp/${issuer}:${encodeURIComponent(u.email)}?secret=${secret}&issuer=${issuer}&digits=6&period=30` });
}));
api.post('/account/2fa/enable', wrap((req, res) => {
  const u = myRow(req); if (u.totp_enabled) throw bad('Two-factor sign-in is already on');
  if (!u.totp_secret) throw bad('Start setup first');
  if (!totpVerify(u, req.body.code)) throw bad('That code is not valid — check the time on your phone and try again');
  const codes = Array.from({ length: 8 }, () => { const c = crypto.randomBytes(5).toString('hex'); return c.slice(0, 5) + '-' + c.slice(5); });
  db.prepare('UPDATE users SET totp_enabled=1, recovery_codes=? WHERE id=?').run(JSON.stringify(codes.map(hashCode)), u.id);
  audit('2fa_enabled', { user: authUser(req), ip: req.ip, status: 200 });
  res.json({ recovery_codes: codes });
}));
api.post('/account/2fa/disable', wrap((req, res) => {
  const u = myRow(req); if (!u.totp_enabled) throw bad('Two-factor sign-in is not on');
  if (!bcrypt.compareSync(String(req.body.password || ''), u.password_hash)) throw bad('Password is wrong', 401);
  if (!(totpVerify(u, req.body.code) || useRecovery(u, req.body.code))) throw bad('That code is not valid', 401);
  db.prepare("UPDATE users SET totp_enabled=0, totp_secret=NULL, totp_last=0, recovery_codes='[]' WHERE id=?").run(u.id);
  audit('2fa_disabled', { user: authUser(req), ip: req.ip, status: 200 });
  res.json({ ok: true });
}));
api.get('/account/active', wrap((req, res) => res.json({ idle: ctx.idleMinutes() })));      // someone is working on a page without saving anything; being asked is enough to keep the sign-in going
api.post('/account/sessions/revoke-others', wrap((req, res) => { db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(authUser(req).id, sha256(cookie(req).sid || '')); res.json({ ok: true }); }));

// ---------- user & group administration ----------
const adminCount = (exceptUser = 0) => db.prepare('SELECT COUNT(*) n FROM users u JOIN user_groups g ON g.id=u.group_id WHERE g.is_admin=1 AND u.active=1 AND u.id<>?').get(exceptUser).n;
const userRow = id => db.prepare('SELECT u.*, g.is_admin FROM users u JOIN user_groups g ON g.id=u.group_id WHERE u.id=?').get(id);
const cleanLogin = v => { v = String(v ?? '').trim().toLowerCase(); if (!/^[^\s,;:<>"']{2,120}$/.test(v)) throw bad('Enter an email address (or a short username with no spaces)'); return v; };
const groupJson = g => ({ id: g.id, name: g.name, is_admin: !!g.is_admin, perms: permsOf(g), members: db.prepare('SELECT COUNT(*) n FROM users WHERE group_id=?').get(g.id).n });
api.get('/users', wrap((req, res) => res.json(db.prepare(`SELECT u.id,u.email,u.name,u.first_name,u.last_name,u.group_id,u.active,u.last_login,u.created_at,u.totp_enabled,u.email_verified,g.name AS group_name,g.is_admin FROM users u JOIN user_groups g ON g.id=u.group_id ORDER BY u.name, u.email`).all().map(u => ({ ...u, is_admin: !!u.is_admin, owner: u.id === cfg.ownerId })))));
api.post('/users', wrap(async (req, res) => {
  const me = authUser(req), b = req.body, email = cleanLogin(b.email), group = db.prepare('SELECT * FROM user_groups WHERE id=?').get(+b.group_id);
  if (!group) throw bad('Choose a group');
  if (group.is_admin && !me.is_admin) throw bad('Only an administrator can create administrators', 403);
  const invite = !!b.invite;                    // email them a link to choose their own password instead of typing one here
  if (invite) { if (!email.includes('@')) throw bad('To send an invitation, the sign-in must be an email address'); if (!ctx.canMailLinks()) throw bad('Email isn\'t set up yet, so an invitation can\'t be sent. Set a password for them instead, or set up email in Settings → Email & payments.'); b.password = token(24); }
  if (String(b.password || '').length < 10) throw bad('Password must be at least 10 characters');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw bad('That email/username is already in use', 409);
  const np = {}; for (const k of ['first_name', 'last_name', 'name']) if (b[k] !== undefined) np[k] = S.str(k === 'name' ? 120 : 60)(b[k]) || ''; namePartsOf(np);
  if (!np.name) np.name = email;
  const id = db.prepare('INSERT INTO users (email,name,first_name,last_name,password_hash,group_id,active) VALUES (?,?,?,?,?,?,?)').run(email, np.name, np.first_name || '', np.last_name || '',  bcrypt.hashSync(b.password, 10), group.id, b.active === 0 || b.active === false ? 0 : 1).lastInsertRowid;
  if (invite) { try { await ctx.sendUserLink(userRow(id), 'invite'); } catch (e) { return res.json({ id, invited: false, error: 'The account was made, but the invitation could not be sent: ' + explainMailError(e) }); } }
  res.json({ id, invited: invite });
}));
api.put('/users/:id', wrap((req, res) => {
  const me = authUser(req), u = userRow(+req.params.id), b = req.body;
  if (!u) throw bad('Not found', 404);
  if (u.is_admin && !me.is_admin) throw bad('Only an administrator can change an administrator', 403);
  const set = {};
  if (b.name !== undefined || b.first_name !== undefined || b.last_name !== undefined) { for (const k of ['first_name', 'last_name', 'name']) if (b[k] !== undefined) set[k] = S.str(k === 'name' ? 120 : 60)(b[k]) || ''; namePartsOf(set, u); if (!set.name) set.name = u.email; }
  if (b.email !== undefined) { set.email = cleanLogin(b.email); if (set.email !== u.email && db.prepare('SELECT 1 FROM users WHERE email=? AND id<>?').get(set.email, u.id)) throw bad('That email/username is already in use', 409); if (set.email !== u.email) set.email_verified = 0; }
  if (b.group_id !== undefined) {
    const g = db.prepare('SELECT * FROM user_groups WHERE id=?').get(+b.group_id); if (!g) throw bad('Choose a group');
    if (g.is_admin && !me.is_admin) throw bad('Only an administrator can make someone an administrator', 403);
    set.group_id = g.id;
  }
  if (b.active !== undefined) set.active = b.active ? 1 : 0;
  const willBeAdmin = db.prepare('SELECT is_admin FROM user_groups WHERE id=?').get(set.group_id ?? u.group_id).is_admin, willBeActive = (set.active ?? u.active) === 1;
  if (u.is_admin && u.active && !(willBeAdmin && willBeActive) && adminCount(u.id) === 0) throw bad('There must always be at least one active administrator');
  if (b.password) {
    if (String(b.password).length < 10) throw bad('Password must be at least 10 characters');
    set.password_hash = bcrypt.hashSync(b.password, 10);
  }
  const k = Object.keys(set);
  if (k.length) db.prepare(`UPDATE users SET ${k.map(x => x + '=?').join(',')} WHERE id=?`).run(...Object.values(set), u.id);
  if (set.password_hash || set.active === 0 || set.group_id) db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);   // takes effect immediately; they sign in again
  res.json({ ok: true });
}));
api.post('/users/:id/reset-2fa', wrap((req, res) => {       // lost phone: an administrator turns two-factor off so the person can sign in and set it up again
  const me = authUser(req), u = userRow(+req.params.id); if (!u) throw bad('Not found', 404);
  if (u.is_admin && !me.is_admin) throw bad('Only an administrator can change an administrator', 403);
  db.prepare("UPDATE users SET totp_enabled=0, totp_secret=NULL, totp_last=0, recovery_codes='[]' WHERE id=?").run(u.id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id); res.json({ ok: true });
}));
// ---------- integrations (administrators only: no permission rule → deny-by-default) ----------
const intView = () => { const c = intConf(), k = c.stripe_key; return { base_url: c.base_url, smtp_host: c.smtp_host, smtp_port: c.smtp_port, smtp_user: c.smtp_user, smtp_from: c.smtp_from,
  smtp_pass_set: !!c.smtp_pass, stripe_key_set: !!k, stripe_key_hint: k ? '…' + k.slice(-4) : '', stripe_mode: !k ? '' : /_live_/.test(k) ? 'live' : 'test', stripe_webhook_set: !!c.stripe_webhook,
  sso_google_id: c.sso_google_id, sso_google_set: !!c.sso_google_secret, sso_ms_id: c.sso_ms_id, sso_ms_set: !!c.sso_ms_secret, sso_ms_tenant: c.sso_ms_tenant, sso_domain: c.sso_domain, sso_redirect: `${cfg.BASE_URL}/auth/callback`,
  mail_mode: oauthTransport(c) ? c.oauth_provider : cfg.mailer ? 'smtp' : '', mail_from: cfg.MAIL_FROM, mail_status: mailFor(0).status,
  oauth_provider: c.oauth_provider, oauth_client_id: c.oauth_client_id, oauth_tenant: c.oauth_tenant, oauth_secret_set: !!c.oauth_client_secret, oauth_email: c.oauth_refresh ? c.oauth_email : '', oauth_connected: !!oauthTransport(c), redirect_uri: `${cfg.BASE_URL}/oauth/callback`,
  src: c.src, lost: c.lost, webhook_url: `${cfg.BASE_URL}/stripe/webhook`, https: cfg.SECURE, smtp_ready: !!cfg.mailer }; };
api.get('/integrations', wrap((req, res) => {
  // first visit with no public address saved: take the address the administrator is using right now, so redirect addresses are never http://localhost on a real server
  if (!intConf().base_url && !/^(localhost|127\.|\[::1\])/.test(req.hostname || '')) {
    try { setSetting('int_base_url', new URL(`${req.protocol}://${req.get('host')}`).origin); applyIntegrations(); } catch { }
  }
  res.json(intView());
}));
api.put('/integrations', wrap((req, res) => {
  const b = req.body || {}, out = {}, one = (k, fn) => { if (b[k] !== undefined) out['int_' + k] = fn(String(b[k] ?? '').trim()); };
  one('base_url', v => { if (!v) return ''; let u; try { u = new URL(v); } catch { throw bad('Public address must look like https://crm.example.com'); } if (!/^https?:$/.test(u.protocol)) throw bad('Public address must start with https:// (or http:// for local use)'); return u.origin; });
  one('smtp_host', v => { if (v && !/^[A-Za-z0-9.-]{1,253}$/.test(v)) throw bad('That does not look like a mail server name (e.g. smtp.office365.com)'); return v; });
  one('smtp_port', v => { if (!v) return ''; const n = +v; if (!Number.isInteger(n) || n < 1 || n > 65535) throw bad('Port must be a number such as 587'); return String(n); });
  one('smtp_user', v => { if (v.length > 200) throw bad('Username is too long'); return v; });
  one('smtp_from', v => S.email(v));
  one('oauth_provider', v => { if (v && !OAUTH[v]) throw bad('Choose Google or Microsoft 365'); return v; });
  one('oauth_client_id', v => { if (v.length > 300 || /[\s]/.test(v)) throw bad('That client ID is not valid'); return v; });
  one('oauth_tenant', v => { if (v && !/^([0-9a-f-]{36}|[A-Za-z0-9.-]{1,100})$/i.test(v)) throw bad('Tenant must be your tenant ID or domain, or left blank'); return v; });
  one('sso_google_id', v => { if (v.length > 300 || /\s/.test(v)) throw bad('That Google client ID is not valid'); return v; });
  one('sso_ms_id', v => { if (v && !GUID.test(v)) throw bad('The Microsoft application (client) ID looks like 00000000-0000-0000-0000-000000000000'); return v; });
  one('sso_ms_tenant', v => { if (v && !GUID.test(v)) throw bad('The directory (tenant) ID looks like 00000000-0000-0000-0000-000000000000. "common" is not allowed, because anyone with a Microsoft account could then sign in'); return v.toLowerCase(); });
  one('sso_domain', v => { v = v.toLowerCase().replace(/^@/, ''); if (v && !/^[a-z0-9.-]{3,200}\.[a-z]{2,}$/.test(v)) throw bad('Enter a domain such as yourcompany.com'); return v; });
  const secret = (k, re, msg) => { const v = String(b[k] ?? '').trim(); if (!v) return; if (!re.test(v)) throw bad(msg); out['int_' + k] = seal(v); };
  secret('oauth_client_secret', /^[^\r\n\s]{1,500}$/, 'That client secret is not valid');
  secret('sso_google_secret', /^[^\r\n\s]{1,500}$/, 'That client secret is not valid');
  secret('sso_ms_secret', /^[^\r\n\s]{1,500}$/, 'That client secret is not valid');
  secret('smtp_pass', /^[^\r\n]{1,500}$/, 'That password is not valid');
  secret('stripe_key', /^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$/, 'That is not a Stripe secret key (it starts with sk_live_ or sk_test_; restricted keys start with rk_)');
  secret('stripe_webhook', /^whsec_[A-Za-z0-9]{10,}$/, 'That is not a Stripe webhook secret (it starts with whsec_)');
  for (const k of [].concat(b.clear || [])) if (INT_SECRET[k]) out['int_' + k] = '';
  const cur = intConf();                                                   // a different app or provider means the saved sign-in no longer applies
  if (('int_oauth_provider' in out && out.int_oauth_provider !== cur.oauth_provider) || ('int_oauth_client_id' in out && out.int_oauth_client_id !== cur.oauth_client_id)) { out.int_oauth_refresh = ''; out.int_oauth_email = ''; }
  for (const [k, v] of Object.entries(out)) setSetting(k, v);
  applyIntegrations(); res.json(intView());
}));
api.post('/integrations/oauth/start', wrap((req, res) => {
  const provider = String(req.body?.provider || ''), p = OAUTH[provider], c = intConf();
  if (!p) throw bad('Choose Google or Microsoft 365');
  if (c.oauth_provider !== provider || !c.oauth_client_id || !c.oauth_client_secret) throw bad('Save the client ID and client secret first');
  for (const [k, v] of oauthStates) if (v.exp < Date.now()) oauthStates.delete(k);
  const state = crypto.randomBytes(24).toString('hex'), verifier = crypto.randomBytes(48).toString('base64url');
  oauthStates.set(state, { provider, verifier, exp: Date.now() + 10 * 60e3 });
  const q = new URLSearchParams({ client_id: c.oauth_client_id, redirect_uri: `${cfg.BASE_URL}/oauth/callback`, response_type: 'code', scope: p.scope, state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...p.extra });
  res.json({ url: p.auth(c.oauth_tenant || 'common') + '?' + q });
}));
api.post('/integrations/oauth/disconnect', wrap((req, res) => { for (const k of ['oauth_refresh', 'oauth_email', 'oauth_provider', 'oauth_client_id', 'oauth_client_secret', 'oauth_tenant']) setSetting('int_' + k, ''); applyIntegrations(); res.json(intView()); }));
api.post('/integrations/test-email', wrap(async (req, res) => {
  const to = String(req.body?.to || '').trim();
  const cid = +req.body?.company_id || null, m = mailFor(cid);
  if (!m.mailer) throw bad('Save your mail server details first');
  if (!m.from) throw bad('Enter a "send from" address first');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw bad('Enter the address to send the test to');
  try { await sendMail({ co: cid, from: cid ? undefined : m.from, to, subject: 'CRM test email', text: 'It works — your CRM can send email.' }); }
  catch (e) { throw bad('Could not send: ' + explainMailError(e)); }
  res.json({ ok: true });
}));
// ---------- per-company email connection ----------
const GENERIC_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function companyMailView(id) {
  const own = ownMail(id), c = mailConf(id), m = mailFor(id);
  return { own, mode: !own ? '' : c.oauth_provider ? c.oauth_provider : 'smtp', smtp_host: own ? c.smtp_host : '', smtp_port: own ? c.smtp_port : '', smtp_user: own ? c.smtp_user : '', smtp_from: own ? c.smtp_from : '', smtp_pass_set: own && !!c.smtp_pass,
    oauth_provider: own ? c.oauth_provider : '', oauth_client_id: own ? c.oauth_client_id : '', oauth_tenant: own ? c.oauth_tenant : '', oauth_secret_set: own && !!c.oauth_client_secret, oauth_email: own && c.oauth_refresh ? c.oauth_email : '', oauth_connected: own && !!oauthTransport(c),
    ready: !!m.mailer && !!m.from, from: m.from || '', status: m.status, lost: own ? c.lost : [], shared_from: mailFor(0).from || '', shared_ready: mailOk(0), redirect_uri: `${cfg.BASE_URL}/oauth/callback` };
}
const mailCompany = req => { const id = +req.params.id, c = db.prepare('SELECT id FROM companies WHERE id=?').get(id); if (!c) throw bad('Company not found', 404); if (!actor.getStore()?.is_admin) throw bad('Only an administrator can change email connections', 403); return id; };
api.get('/companies/:id/mail', wrap((req, res) => res.json(companyMailView(mailCompany(req)))));
api.put('/companies/:id/mail', wrap((req, res) => {
  const id = mailCompany(req), b = req.body || {};
  if (b.use_shared) { for (const k of [...MAIL_T, ...MAIL_S]) db.prepare('DELETE FROM settings WHERE key=?').run(mcKey(id, k)); mailers.clear(); return res.json(companyMailView(id)); }
  const out = {}, one = (k, fn) => { if (b[k] !== undefined) out[mcKey(id, k)] = fn(String(b[k] ?? '').trim()); };
  one('smtp_host', v => { if (v && !/^[A-Za-z0-9.-]{1,253}$/.test(v)) throw bad('That does not look like a mail server name (e.g. smtp.office365.com)'); return v; });
  one('smtp_port', v => { if (!v) return ''; const n = +v; if (!Number.isInteger(n) || n < 1 || n > 65535) throw bad('Port must be a number such as 587'); return String(n); });
  one('smtp_user', v => { if (v.length > 200) throw bad('Username is too long'); return v; });
  one('smtp_from', v => { if (v && !GENERIC_EMAIL.test(v)) throw bad('Enter a valid "send from" email address'); return v; });
  one('oauth_provider', v => { if (v && !OAUTH[v]) throw bad('Choose Google or Microsoft 365'); return v; });
  one('oauth_client_id', v => { if (v.length > 300 || /\s/.test(v)) throw bad('That client ID is not valid'); return v; });
  one('oauth_tenant', v => { if (v && !/^([0-9a-f-]{36}|[A-Za-z0-9.-]{1,100})$/i.test(v)) throw bad('Tenant must be your tenant ID or domain, or left blank'); return v; });
  const secret = (k, re, msg) => { const v = String(b[k] ?? '').trim(); if (!v) return; if (!re.test(v)) throw bad(msg); out[mcKey(id, k)] = seal(v); };
  secret('oauth_client_secret', /^[^\r\n\s]{1,500}$/, 'That client secret is not valid');
  secret('smtp_pass', /^[^\r\n]{1,500}$/, 'That password is not valid');
  for (const k of [].concat(b.clear || [])) if (MAIL_S.includes(k)) out[mcKey(id, k)] = '';
  const cur = mailConf(id);                         // a different app or provider means the saved sign-in no longer applies
  if ((mcKey(id, 'oauth_provider') in out && out[mcKey(id, 'oauth_provider')] !== cur.oauth_provider) || (mcKey(id, 'oauth_client_id') in out && out[mcKey(id, 'oauth_client_id')] !== cur.oauth_client_id)) { out[mcKey(id, 'oauth_refresh')] = ''; out[mcKey(id, 'oauth_email')] = ''; }
  if (!ownMail(id) && !Object.values(out).some(Boolean)) throw bad('Enter your mail details first');
  for (const [k, v] of Object.entries(out)) setSetting(k, v);
  mailers.clear(); res.json(companyMailView(id));
}));
api.post('/companies/:id/mail/oauth/start', wrap((req, res) => {
  const id = mailCompany(req), provider = String(req.body?.provider || ''), p = OAUTH[provider], c = mailConf(id);
  if (!p) throw bad('Choose Google or Microsoft 365');
  if (!ownMail(id) || c.oauth_provider !== provider || !c.oauth_client_id || !c.oauth_client_secret) throw bad('Save the client ID and client secret first');
  for (const [k, v] of oauthStates) if (v.exp < Date.now()) oauthStates.delete(k);
  const state = crypto.randomBytes(24).toString('hex'), verifier = crypto.randomBytes(48).toString('base64url');
  oauthStates.set(state, { provider, verifier, company_id: id, exp: Date.now() + 10 * 60e3 });
  const q = new URLSearchParams({ client_id: c.oauth_client_id, redirect_uri: `${cfg.BASE_URL}/oauth/callback`, response_type: 'code', scope: p.scope, state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...p.extra });
  res.json({ url: p.auth(c.oauth_tenant || 'common') + '?' + q });
}));
api.post('/companies/:id/mail/oauth/disconnect', wrap((req, res) => { const id = mailCompany(req); for (const k of ['oauth_refresh', 'oauth_email']) setSetting(mcKey(id, k), ''); mailers.clear(); res.json(companyMailView(id)); }));
api.post('/companies/:id/mail/test', wrap(async (req, res) => {
  const id = mailCompany(req), to = String(req.body?.to || '').trim(), m = mailFor(id);
  if (!m.mailer) throw bad('Email is not set up for this company yet'); if (!m.from) throw bad('Enter a "send from" address first');
  if (!GENERIC_EMAIL.test(to)) throw bad('Enter the address to send the test to');
  try { await sendMail({ co: id, to, subject: 'CRM test email', text: `It works. This is ${getCompany(id).name} sending from ${m.from}.` }); }
  catch (e) { throw bad('Could not send: ' + explainMailError(e, m.oauth)); }
  res.json({ ok: true });
}));

api.post('/integrations/stripe/test', wrap(async (req, res) => {
  if (!cfg.stripe) throw bad('Save your Stripe secret key first');
  try { const a = await cfg.stripe.accounts.retrieve(); res.json({ ok: true, name: a.settings?.dashboard?.display_name || a.business_profile?.name || a.email || 'your Stripe account', live: !/_test_/.test(intConf().stripe_key) }); }
  catch (e) {
    if (e.type === 'StripeAuthenticationError') throw bad('Stripe rejected that key: ' + e.message);
    try { await cfg.stripe.balance.retrieve(); res.json({ ok: true, name: 'your Stripe account', live: !/_test_/.test(intConf().stripe_key) }); } catch (e2) { throw bad('Could not reach Stripe: ' + e2.message); }
  }
}));
api.post('/integrations/stripe/webhook', wrap(async (req, res) => {   // creates the webhook at Stripe and stores its signing secret, so nothing has to be copied by hand
  if (!cfg.stripe) throw bad('Save your Stripe secret key first');
  if (!cfg.SECURE) throw bad('Stripe needs a public https:// address. Enter it under "Public web address" first.');
  const url = `${cfg.BASE_URL}/stripe/webhook`;
  try {
    for (const w of (await cfg.stripe.webhookEndpoints.list({ limit: 100 })).data) if (w.url === url) await cfg.stripe.webhookEndpoints.del(w.id);
    const w = await cfg.stripe.webhookEndpoints.create({ url, enabled_events: ['checkout.session.completed'], description: 'CRM invoice payments' });
    setSetting('int_stripe_webhook', seal(w.secret));
  } catch (e) { throw bad('Stripe said: ' + e.message); }
  applyIntegrations(); res.json(intView());
}));
api.get('/setup-status', wrap((req, res) => {
  const co = db.prepare('SELECT * FROM companies ORDER BY id LIMIT 1').get() || {}, n = t => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
  res.json({ dismissed: getSettings().setup_dismissed === '1', steps: [
    { key: 'company', done: !!(co.address && co.name && co.name !== 'My Company'), label: 'Add your business name, address and logo', href: '#/companies' },
    { key: 'email', done: mailAvailable(), label: 'Connect email so invoices can be sent', href: '#/settings' },
    { key: 'pay', done: !!cfg.stripe || !!db.prepare("SELECT 1 FROM companies WHERE payment_url<>''").get(), label: 'Set up online payment', href: '#/settings' },
    { key: 'client', done: n('contacts') > 0, label: 'Add your first client', href: '#/contacts' },
    { key: 'invoice', done: n('invoices') > 0, label: 'Create your first invoice', href: '#/invoices' }] });
}));
api.post('/setup-status/dismiss', wrap((req, res) => { setSetting('setup_dismissed', '1'); res.json({ ok: true }); }));
api.get('/contacts/:id/portal', wrap((req, res) => { const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id); if (!c) throw bad('Not found', 404); res.json({ enabled: !!c.portal_token, url: c.portal_token ? portalLink(c) : '' }); }));
api.post('/contacts/:id/portal', wrap((req, res) => {          // switch the portal on (keeps the existing link if there is one)
  const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id); if (!c) throw bad('Not found', 404);
  if (!c.portal_token) { c.portal_token = token(18); db.prepare('UPDATE contacts SET portal_token=? WHERE id=?').run(c.portal_token, c.id); }
  res.json({ enabled: true, url: portalLink(c) });
}));
api.post('/contacts/:id/portal/reset', wrap((req, res) => {    // old link stops working at once
  const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id); if (!c) throw bad('Not found', 404);
  c.portal_token = token(18); db.prepare('UPDATE contacts SET portal_token=? WHERE id=?').run(c.portal_token, c.id); res.json({ enabled: true, url: portalLink(c) });
}));
api.delete('/contacts/:id/portal', wrap((req, res) => { if (!db.prepare('SELECT 1 FROM contacts WHERE id=?').get(req.params.id)) throw bad('Not found', 404); db.prepare('UPDATE contacts SET portal_token=NULL WHERE id=?').run(req.params.id); res.json({ enabled: false, url: '' }); }));

Object.assign(ctx, {
  adminCount, groupJson, userRow
});
};
