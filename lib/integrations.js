// Integrations: secrets at rest, email transports (SMTP and Google/Microsoft sign-in), Stripe, the public address
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  PORT, crypto, dataDir, db, fs, getCompany, getSettings, nodemailer, path
} = ctx;
// ---------- integrations (email, Stripe, public address): set in the app, with environment variables as the fallback ----------
const SECRET_KEY = (() => {                     // encrypts the secrets saved in the database; the key lives beside it (or in SECRET_KEY), so a copy of the database alone reveals nothing
  if (process.env.SECRET_KEY) return crypto.createHash('sha256').update(process.env.SECRET_KEY).digest();
  const f = path.join(dataDir, '.secret');
  try { const k = Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex'); if (k.length === 32) return k; } catch { }
  const k = crypto.randomBytes(32);
  try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(f, k.toString('hex'), { mode: 0o600 }); } catch (e) { throw new Error(`Cannot write ${f} (${e.code}). Point DATA_DIR at a writable folder or volume.`); }
  return k;
})();
const seal = t => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', SECRET_KEY, iv), ct = Buffer.concat([c.update(String(t), 'utf8'), c.final()]); return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'); };
const unsealWith = (key, v) => { try { if (!v || !String(v).startsWith('v1:')) return ''; const b = Buffer.from(v.slice(3), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); } catch { return ''; } };
const unseal = v => unsealWith(SECRET_KEY, v);
const INT_TEXT = { sso_google_id: 'SSO_GOOGLE_CLIENT_ID', sso_ms_id: 'SSO_MICROSOFT_CLIENT_ID', sso_ms_tenant: 'SSO_MICROSOFT_TENANT', sso_domain: 'SSO_DOMAIN', oauth_provider: 'MAIL_OAUTH_PROVIDER', oauth_client_id: 'MAIL_OAUTH_CLIENT_ID', oauth_tenant: 'MAIL_OAUTH_TENANT', oauth_email: 'MAIL_OAUTH_EMAIL', smtp_host: 'SMTP_HOST', smtp_port: 'SMTP_PORT', smtp_user: 'SMTP_USER', smtp_from: 'SMTP_FROM', base_url: 'BASE_URL' };
const INT_SECRET = { sso_google_secret: 'SSO_GOOGLE_CLIENT_SECRET', sso_ms_secret: 'SSO_MICROSOFT_CLIENT_SECRET', oauth_client_secret: 'MAIL_OAUTH_CLIENT_SECRET', oauth_refresh: 'MAIL_OAUTH_REFRESH_TOKEN', smtp_pass: 'SMTP_PASS', stripe_key: 'STRIPE_SECRET_KEY', stripe_webhook: 'STRIPE_WEBHOOK_SECRET' };
function intConf() {
  const s = getSettings(), out = { src: {}, lost: [] };
  for (const [k, e] of Object.entries(INT_TEXT)) { const v = String(s['int_' + k] || '').trim(); out[k] = v || process.env[e] || ''; out.src[k] = v ? 'app' : process.env[e] ? 'env' : ''; }
  for (const [k, e] of Object.entries(INT_SECRET)) { const v = unseal(s['int_' + k]); if (!v && s['int_' + k]) out.lost.push(k); out[k] = v || process.env[e] || ''; out.src[k] = v ? 'app' : process.env[e] ? 'env' : ''; }
  return out;
}
const cfg = { BASE_URL: '', SECURE: false, mailer: null, stripe: null, MAIL_FROM: '', WEBHOOK_SECRET: '', mailOauth: false, tzCache: { v: 'UTC', at: 0 }, ownerId: undefined };   // run-time state shared by every part of the server
// ---- sign in with Google / Microsoft instead of an SMTP password (OAuth 2.0, authorization-code flow with PKCE) ----
const OAUTH = {
  google: { name: 'Google', auth: () => 'https://accounts.google.com/o/oauth2/v2/auth', token: () => 'https://oauth2.googleapis.com/token', host: 'smtp.gmail.com', port: 465, scope: 'https://mail.google.com/ openid email', extra: { access_type: 'offline', prompt: 'consent' } },
  microsoft: { name: 'Microsoft 365', auth: t => `https://login.microsoftonline.com/${t}/oauth2/v2.0/authorize`, token: t => `https://login.microsoftonline.com/${t}/oauth2/v2.0/token`, host: 'smtp.office365.com', port: 587, scope: 'https://outlook.office.com/SMTP.Send https://outlook.office.com/IMAP.AccessAsUser.All offline_access openid email profile', extra: { prompt: 'select_account' } },
};
const oauthTokenUrl = (p, c) => process.env.OAUTH_TOKEN_URL || OAUTH[p].token(c.oauth_tenant || 'common');   // OAUTH_TOKEN_URL exists only so the tests can point at a fake provider
function oauthTransport(c) {
  const p = OAUTH[c.oauth_provider]; if (!p || !c.oauth_refresh || !c.oauth_email || !c.oauth_client_id || !c.oauth_client_secret) return null;
  const t = nodemailer.createTransport({ host: process.env.OAUTH_SMTP_HOST || p.host, port: +process.env.OAUTH_SMTP_PORT || p.port, secure: (+process.env.OAUTH_SMTP_PORT || p.port) === 465, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
    auth: { type: 'OAuth2', user: c.oauth_email, clientId: c.oauth_client_id, clientSecret: c.oauth_client_secret, refreshToken: c.oauth_refresh, accessUrl: oauthTokenUrl(c.oauth_provider, c) } });
  return { t };
}
// ---- plain-English reasons for mail failures, and a record of the last send so Settings can show whether email is really working ----
function explainMailError(e, oauth = cfg.mailOauth) {
  const raw = String((e && (e.response || e.message)) || e || '').replace(/\s+/g, ' ').trim(), code = String((e && e.code) || ''), all = raw + ' ' + code;
  const tail = raw ? ` (${raw.slice(0, 160)})` : '';
  if (/SmtpClientAuthentication|5\.7\.139|5\.7\.57/i.test(all)) return 'Microsoft 365 says Authenticated SMTP is turned off for this mailbox. In the Microsoft 365 admin centre open the user → Mail → Manage email apps and tick Authenticated SMTP.' + tail;
  if (oauth && /invalid_grant|invalid_client|unauthorized_client|access token|XOAUTH2|OAuth|535|EAUTH|AADSTS/i.test(all)) return 'The saved sign-in no longer works (it was revoked, expired, or the client secret changed). Go to Settings → Email and sign in again.' + tail;
  if (/5\.7\.60|SendAsDenied|not permitted to send as|5\.7\.1\b.*(sender|from)|Sender address rejected|550.*(from|sender)/i.test(all)) return 'The mail server will not let this account send from that address. Use the account\'s own address (or one of its aliases) as the "Send from" address.' + tail;
  if (/534.*(application-specific|app password)|5\.7\.9|Application-specific password/i.test(all)) return 'Google wants an app password here (2-Step Verification is on). Create one in your Google account and use it as the password, or use the Google sign-in option instead.' + tail;
  if (/535|EAUTH|Invalid login|not accepted|BadCredentials|authentication (failed|unsuccessful)/i.test(all)) return 'The mail server rejected the username or password. Check both, and use an app password if the account has 2-step verification on.' + tail;
  if (/ENOTFOUND|EAI_AGAIN/i.test(all)) return 'That mail server name could not be found. Check the spelling of the server address.' + tail;
  if (/ECONNREFUSED|ETIMEDOUT|ECONNECTION|ESOCKET|ECONNRESET|timeout|timed out|EHOSTUNREACH|ENETUNREACH/i.test(all)) return 'Could not connect to the mail server. Check the server address and port (587 for STARTTLS, 465 for SSL), and that your host allows outgoing mail on that port.' + tail;
  if (/certificate|self.signed|SSL|TLS|wrong version number/i.test(all)) return 'The secure connection to the mail server failed. Try port 587, or 465 if the server uses SSL.' + tail;
  if (/rate.?limit|quota|too many|4\.7\.0|\b(452|421)\b/i.test(all)) return 'The mail server is limiting how much can be sent right now. Wait a while and try again.' + tail;
  return (raw || 'Unknown error').slice(0, 300);
}
// ---- each company can have its own mailbox (SMTP or Google/Microsoft sign-in); companies without one use the shared connection ----
const MAIL_T = ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_from', 'oauth_provider', 'oauth_client_id', 'oauth_tenant', 'oauth_email'], MAIL_S = ['smtp_pass', 'oauth_client_secret', 'oauth_refresh'];
const mcKey = (id, k) => `mc${id}_${k}`;
const ownMail = id => { if (!id) return false; const s = getSettings(); return MAIL_T.some(k => s[mcKey(id, k)]) || MAIL_S.some(k => s[mcKey(id, k)]); };
function mailConf(id) {
  if (!ownMail(id)) return intConf();
  const s = getSettings(), out = { own: true, lost: [] };
  for (const k of MAIL_T) out[k] = String(s[mcKey(id, k)] || '');
  for (const k of MAIL_S) { out[k] = unseal(s[mcKey(id, k)]); if (!out[k] && s[mcKey(id, k)]) out.lost.push(k); }
  return out;
}
function buildMail(c) {
  const port = +c.smtp_port || 587, oauth = oauthTransport(c);
  const mailer = oauth ? oauth.t : c.smtp_host ? nodemailer.createTransport({ host: c.smtp_host, port, secure: process.env.SMTP_SECURE === 'true' || port === 465,
    auth: c.smtp_user ? { user: c.smtp_user, pass: c.smtp_pass } : undefined, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 }) : null;
  return { mailer, oauth: !!oauth, from: c.smtp_from || (oauth ? c.oauth_email : '') || c.smtp_user || '', status: null };
}
const mailers = new Map();      // company id (0 = the shared connection) → { mailer, from, oauth, status }
const mailFor = id => { const k = ownMail(id) ? +id : 0; let m = mailers.get(k); if (!m) { m = buildMail(mailConf(k || null)); mailers.set(k, m); } return m; };
const mailOk = id => { const m = mailFor(id); return !!m.mailer && !!m.from; };
const mailAvailable = () => mailOk(0) || db.prepare('SELECT id FROM companies').all().some(c => mailOk(c.id));
async function sendMail({ copy, co, ...opts }) {      // co: the company (row or id) this mail is sent for; copy: mail to a client, so BCC the sender when "send me a copy" is on
  const company = co && typeof co === 'object' ? co : co ? getCompany(co) : null, m = mailFor(company && company.id);
  if (!m.mailer) throw new Error('Email is not set up for this company');
  if (company && !opts.from) opts.from = `"${String(company.from_name || company.name).replace(/"/g, '')}" <${m.from}>`;
  if (company && company.reply_to) opts.replyTo = company.reply_to;
  if (copy && getSettings().mail_copy_me === '1' && m.from && ![].concat(opts.to).some(t => String(t).toLowerCase().includes(m.from.toLowerCase()))) opts.bcc = m.from;
  ctx.mailActive = (ctx.mailActive || 0) + 1;                // a restart waits for this to reach zero (see shutdown in server.js)
  try { const r = await m.mailer.sendMail(opts); m.status = { ok: true, at: new Date().toISOString() }; return r; }
  catch (e) { m.status = { ok: false, at: new Date().toISOString(), message: explainMailError(e, m.oauth) }; throw e; }
  finally { ctx.mailActive--; }
}
const oauthStates = new Map();                          // state → { provider, verifier, exp }: one-time, ten minutes, only created by a signed-in administrator
function applyIntegrations() {
  const c = intConf(), port = +c.smtp_port || 587;
  cfg.BASE_URL = (c.base_url || `http://localhost:${PORT}`).replace(/\/+$/, ''); cfg.SECURE = cfg.BASE_URL.startsWith('https');
  const oauth = oauthTransport(c); cfg.mailOauth = !!oauth; mailers.clear();
  cfg.mailer = oauth ? oauth.t : c.smtp_host ? nodemailer.createTransport({ host: c.smtp_host, port, secure: process.env.SMTP_SECURE === 'true' || port === 465,
    auth: c.smtp_user ? { user: c.smtp_user, pass: c.smtp_pass } : undefined, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 }) : null;
  cfg.stripe = c.stripe_key ? require('stripe')(c.stripe_key) : null;
  cfg.MAIL_FROM = c.smtp_from || (oauth ? c.oauth_email : '') || c.smtp_user || ''; cfg.WEBHOOK_SECRET = c.stripe_webhook;
}
applyIntegrations();

Object.assign(ctx, {
  INT_SECRET, MAIL_S, MAIL_T, OAUTH, SECRET_KEY, applyIntegrations, cfg, explainMailError, intConf, mailAvailable, mailConf, mailFor, mailOk, mailers,
  mcKey, oauthStates, oauthTokenUrl, oauthTransport, ownMail, seal, sendMail, unseal, unsealWith
});
};
