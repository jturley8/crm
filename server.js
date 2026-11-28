const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const path = require('path');
const { parseAddress, upgradeParts, upgradeNames, groupOrganizations, db, getSettings, setSetting, getCompany, rnd, lineAmt } = require('./db');

const PORT = process.env.PORT || 3000;
const fs = require('fs');
const VERSION = (() => { try { return require('./version.json'); } catch { return { version: '0.0.0', build: 0, date: '' }; } })();      // bumped with every release; shown in the sidebar and under Settings → General → About
const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
const nodemailer = require('nodemailer');
const { PassThrough } = require('stream');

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
  microsoft: { name: 'Microsoft 365', auth: t => `https://login.microsoftonline.com/${t}/oauth2/v2.0/authorize`, token: t => `https://login.microsoftonline.com/${t}/oauth2/v2.0/token`, host: 'smtp.office365.com', port: 587, scope: 'https://outlook.office.com/SMTP.Send offline_access openid email profile', extra: { prompt: 'select_account' } },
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
  try { const r = await m.mailer.sendMail(opts); m.status = { ok: true, at: new Date().toISOString() }; return r; }
  catch (e) { m.status = { ok: false, at: new Date().toISOString(), message: explainMailError(e, m.oauth) }; throw e; }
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

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', +process.env.TRUST_PROXY || process.env.TRUST_PROXY);   // only behind a reverse proxy; otherwise X-Forwarded-For could be spoofed

// ---------- helpers ----------
const bizTz = () => { if (Date.now() - cfg.tzCache.at > 30000) cfg.tzCache = { v: getSettings().timezone || 'UTC', at: Date.now() }; return cfg.tzCache.v; };
const dayFmt = {};
const today = () => {                       // today's date in the BUSINESS timezone, not UTC
  const z = bizTz();
  try { return (dayFmt[z] ??= new Intl.DateTimeFormat('en-CA', { timeZone: z, year: 'numeric', month: '2-digit', day: '2-digit' })).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
};
const hourNow = () => { try { return +new Intl.DateTimeFormat('en-GB', { timeZone: bizTz(), hour: '2-digit', hour12: false }).format(new Date()) % 24; } catch { return new Date().getUTCHours(); } };
const isoDate = s => { if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; const d = new Date(s + 'T00:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === s; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (minor, cur, locale = 'en-US') => { try { return new Intl.NumberFormat(locale, { style: 'currency', currency: cur }).format(minor / 100); } catch { return `${(minor / 100).toFixed(2)} ${cur}`; } };
const fdate = (iso, locale = 'en-US') => { if (!iso) return ''; try { return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso + 'T00:00:00Z')); } catch { return String(iso); } };
const token = (n = 24) => crypto.randomBytes(n).toString('base64url');
const addDays = (iso, d) => { const t = new Date(iso + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); };
function addMonths(iso, m) {
  const [y, mo, d] = iso.split('-').map(Number);
  const first = new Date(Date.UTC(y, mo - 1 + m, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}
const fail = (res, e) => { if (!e.status) { if (/FOREIGN KEY/.test(e.message)) e = Object.assign(new Error('This record is still used by other records, so it cannot be deleted'), { status: 409 }); else if (/UNIQUE/.test(e.message)) e = Object.assign(new Error('That value is already in use'), { status: 409 }); } if (!e.status) console.error(e); if (!res.headersSent) res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong: ' + e.message }); };
const wrap = fn => (req, res, next) => { try { const r = fn(req, res, next); if (r && typeof r.catch === 'function') r.catch(e => fail(res, e)); } catch (e) { fail(res, e); } };   // handles sync errors AND async rejections
process.on('unhandledRejection', e => console.error('unhandled rejection', e));
const { AsyncLocalStorage } = require('async_hooks');
const actor = new AsyncLocalStorage();       // who is making the current request, so the activity timeline can say who did what
const logEvent = (invoiceId, type, detail = '') => db.prepare('INSERT INTO invoice_events (invoice_id,type,detail,by) VALUES (?,?,?,?)').run(invoiceId, type, detail, actor.getStore()?.name || '');
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const CURRENCIES = ['USD', 'GBP', 'EUR'], LOCALES = ['en-US', 'en-GB'];
const blank = v => v === '' || v === null || v === undefined;
const customFieldDefs = () => { try { const a = JSON.parse(getSettings().custom_fields || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const S = {                                   // field validators: return the cleaned value or throw a 400
  str: (n = 500, req = false) => v => { v = String(v ?? '').trim(); if (v.length > n) throw bad(`Text is too long (max ${n})`); if (req && !v) throw bad('A required field is empty'); return v; },
  email: v => { v = String(v ?? '').trim(); if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw bad(`"${v}" is not a valid email address`); return v; },
  enm: (...o) => v => { if (blank(v)) return undefined; if (!o.includes(v)) throw bad(`Invalid value "${v}"`); return v; },
  date: opt => v => { if (blank(v)) return opt ? '' : undefined; if (!isoDate(v)) throw bad('Invalid date (expected YYYY-MM-DD)'); return v; },
  num: (min, max, nullable) => v => { if (blank(v)) { if (nullable) return null; if (min <= 0) return 0; throw bad('A number is required'); } const n = +v; if (!Number.isFinite(n) || n < min || n > max) throw bad(`Number out of range (${min} to ${max})`); return n; },
  int: (min, max, nullable) => v => { const n = S.num(min, max, nullable)(v); return n === null ? null : Math.round(n); },
  fk: (table, opt) => v => { if (blank(v)) { if (opt) return null; throw bad('A linked record is required'); } if (!db.prepare(`SELECT 1 FROM ${table} WHERE id=?`).get(+v)) throw bad('Linked record not found'); return +v; },
  tags: v => {                                                    // "a, b" or ["a","b"] → "a,b" (no duplicates, no % _ or commas inside a tag)
    const raw = Array.isArray(v) ? v : String(v ?? '').split(','), seen = new Set(), out = [];
    for (let t of raw) { t = String(t ?? '').replace(/[%_,]/g, ' ').replace(/\s+/g, ' ').trim(); if (!t) continue; if (t.length > 40) throw bad('A tag can be at most 40 characters'); if (!seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); } }
    if (out.length > 20) throw bad('At most 20 tags'); return out.join(',');
  },
  custom: v => {                                                  // { key: value } for the fields set up in Settings; unknown keys are dropped
    if (typeof v === 'string') { try { v = JSON.parse(v || '{}'); } catch { throw bad('Custom fields are not valid'); } }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('Custom fields are not valid');
    const out = {};
    for (const f of customFieldDefs()) {
      let x = v[f.key]; if (x === undefined || x === null) continue; x = String(x).trim(); if (x.length > 500) throw bad(`${f.label} is too long (max 500)`);
      if (x && f.type === 'number' && !Number.isFinite(+x)) throw bad(`${f.label} must be a number`);
      if (x && f.type === 'date' && !isoDate(x)) throw bad(`${f.label} must be a date`);
      if (x) out[f.key] = x;
    }
    return JSON.stringify(out);
  },
  bool: v => (v && v !== '0' && v !== 'false') ? 1 : 0,
  url: v => { v = String(v ?? '').trim(); if (!v) return ''; let u; try { u = new URL(v); } catch { throw bad('Enter a full web address starting with https://'); } if (u.protocol !== 'https:' || v.length > 500) throw bad('The payment link must be a secure https:// address'); return u.href; },
};
const clean = (obj, schema, partial) => {      // validate only known keys; on create every key in `schema` that has a default may be omitted
  const out = {};
  for (const [k, fn] of Object.entries(schema)) { if (obj[k] === undefined) continue; const v = fn(obj[k]); if (v !== undefined) out[k] = v; }
  return out;
};
const lineItems = items => {
  if (!Array.isArray(items)) throw bad('Items must be a list');
  if (items.length > 200) throw bad('Too many line items');
  return items.map(it => ({
    description: S.str(1000)(it.description), details: S.str(2000)(it.details), qty: S.num(-1e6, 1e6)(blank(it.qty) ? 0 : it.qty),
    unit_price: S.int(-1e11, 1e11)(blank(it.unit_price) ? 0 : it.unit_price), time_entry_ids: Array.isArray(it.time_entry_ids) ? it.time_entry_ids.map(Number).filter(Number.isInteger) : [], expense_id: Number.isInteger(+it.expense_id) && +it.expense_id > 0 ? +it.expense_id : null,
  }));
};

// ---------- users, groups & auth ----------
const AREAS = ['contacts', 'projects', 'time', 'quotes', 'invoices', 'expenses', 'recurring', 'reports', 'companies', 'settings', 'data', 'users'];
const LEVEL = { none: 0, view: 1, edit: 2 };
const allPerms = lvl => Object.fromEntries(AREAS.map(a => [a, lvl]));
const DEFAULT_GROUPS = [
  { name: 'Administrators', is_admin: 1, perms: allPerms('edit') },
  { name: 'Staff', perms: { ...allPerms('none'), contacts: 'edit', projects: 'edit', time: 'edit', quotes: 'edit', invoices: 'edit', expenses: 'edit', recurring: 'view', reports: 'view', companies: 'view' } },
  { name: 'Bookkeeper', perms: { ...allPerms('none'), contacts: 'view', projects: 'view', time: 'view', quotes: 'view', invoices: 'edit', expenses: 'edit', recurring: 'edit', reports: 'view', companies: 'view', data: 'view' } },
  { name: 'Read-only', perms: { ...allPerms('view'), settings: 'none', data: 'none', users: 'none' } },
];
(function initAuth() {
  if (!db.prepare('SELECT 1 FROM user_groups').get()) for (const g of DEFAULT_GROUPS) db.prepare('INSERT INTO user_groups (name,perms,is_admin) VALUES (?,?,?)').run(g.name, JSON.stringify(g.perms), g.is_admin || 0);
  const s = getSettings();
  if (!db.prepare('SELECT 1 FROM users').get()) {          // first run, or upgrade from the single-password version: that password becomes the "admin" account
    let hash;
    if (process.env.CRM_PASSWORD) hash = bcrypt.hashSync(process.env.CRM_PASSWORD, 10);
    else if (s.admin_hash) hash = s.admin_hash;
    else { const pw = token(9); hash = bcrypt.hashSync(pw, 10); console.log(`\n*** First run: sign in as  admin  with password  ${pw}  (set CRM_PASSWORD to override) ***\n`); }
    setSetting('simple_mode', '1');
    db.prepare('INSERT INTO users (email,name,first_name,last_name,password_hash,group_id) VALUES (?,?,?,?,?,?)').run('admin', 'Administrator', 'Administrator', '', hash, db.prepare('SELECT id FROM user_groups WHERE is_admin=1').get().id);
    db.prepare('DELETE FROM sessions').run();
  }
  cfg.ownerId = db.prepare('SELECT MIN(id) id FROM users').get().id;
  if (process.env.CRM_PASSWORD) db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(process.env.CRM_PASSWORD, 10), cfg.ownerId);   // the env var always controls the owner's password
})();
const DUMMY_HASH = bcrypt.hashSync('x', 10);

// --- two-factor (TOTP, RFC 6238: works with Google/Microsoft Authenticator, 1Password, Authy …) ---
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = buf => { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
const b32dec = str => { let bits = ''; for (const ch of str.replace(/=+$/, '').toUpperCase()) bits += B32.indexOf(ch).toString(2).padStart(5, '0'); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
const totpAt = (secret, counter) => {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', b32dec(secret)).update(buf).digest(), o = h[19] & 15;
  return String(((h[o] & 0x7f) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1e6).padStart(6, '0');
};
const totpVerify = (u, code) => {          // ±1 step of clock drift; a code can't be used twice
  code = String(code || '').replace(/\s/g, ''); if (!/^\d{6}$/.test(code) || !u.totp_secret) return false;
  const now = Math.floor(Date.now() / 30000);
  for (const c of [now - 1, now, now + 1]) if (c > u.totp_last && crypto.timingSafeEqual(Buffer.from(totpAt(u.totp_secret, c)), Buffer.from(code))) { db.prepare('UPDATE users SET totp_last=? WHERE id=?').run(c, u.id); return true; }
  return false;
};
const hashCode = c => crypto.createHash('sha256').update(c.toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');
const useRecovery = (u, code) => {
  const list = JSON.parse(u.recovery_codes || '[]'), h = hashCode(String(code || ''));
  if (!/[a-z0-9]{8,}/i.test(String(code || '').replace(/[^a-z0-9]/gi, ''))) return false;
  const i = list.indexOf(h); if (i < 0) return false;
  list.splice(i, 1); db.prepare('UPDATE users SET recovery_codes=? WHERE id=?').run(JSON.stringify(list), u.id); return true;
};
const audit = (action, { user, detail = '', status = null, ip = '' } = {}) => { try { db.prepare('INSERT INTO audit_log (user_id,user_name,action,detail,status,ip) VALUES (?,?,?,?,?,?)').run(user?.id ?? null, user?.name || user?.email || '', action, detail, status, ip); } catch (e) { console.error('audit', e.message); } };

const attempts = new Map();
const safeDecode = v => { try { return decodeURIComponent(v); } catch { return ''; } };
const cookie = req => Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map(c => { const i = c.indexOf('='); return [c.slice(0, i), safeDecode(c.slice(i + 1))]; }));
const permsOf = u => u.is_admin ? allPerms('edit') : { ...allPerms('none'), ...(() => { try { return JSON.parse(u.perms); } catch { return {}; } })() };
const API_AREAS = ['contacts', 'projects', 'time', 'quotes', 'invoices', 'expenses', 'recurring', 'reports', 'companies'];
const API_PATHS = /^\/(contacts|organizations|projects|time|time_entries|quotes|invoices|credit-notes|expenses|recurring|reports|companies|deals|catalog|activities|search)(\/|$)/;
const sha256 = v => crypto.createHash('sha256').update(String(v)).digest('hex');
const apiKeyUser = req => {                       // an optional read-only key for reports, spreadsheets and other tools: GET only, no settings, users or backups
  const m = /^Bearer (crm_ro_[A-Za-z0-9_-]{20,80})$/.exec(req.headers.authorization || ''); if (!m) return null;
  const want = getSettings().api_key_hash; if (!want) return null;
  const a = Buffer.from(sha256(m[1])), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return { id: 0, email: 'api-key', name: 'Read-only API key', group_name: 'API key', is_admin: false, owner: false, api: true, perms: Object.fromEntries(API_AREAS.map(x => [x, 'view'])) };
};
db.prepare('DELETE FROM sessions WHERE length(token)<>64').run();   // sessions made before tokens were hashed: those people sign in once more
const authUser = req => {
  if (req._user !== undefined) return req._user;
  const t = cookie(req).sid; let u = null;
  if (!t && req.headers.authorization) { u = apiKeyUser(req); if (u) { if (!['GET', 'HEAD'].includes(req.method) || !API_PATHS.test(req.path)) { req._apiDenied = true; u = null; } return (req._user = u); } }
  if (t) {
    const r = db.prepare(`SELECT s.expires, u.id, u.email, u.name, g.name AS group_name, g.is_admin, g.perms FROM sessions s JOIN users u ON u.id=s.user_id JOIN user_groups g ON g.id=u.group_id WHERE s.token=? AND u.active=1`).get(sha256(t));
    if (r && r.expires > Date.now()) u = { ...r, perms: permsOf(r), is_admin: !!r.is_admin, owner: r.id === cfg.ownerId };
  }
  return (req._user = u);
};
const authed = req => !!authUser(req);
const can = (u, area, level = 'view') => area.split('|').some(a => LEVEL[u.perms[a] || 'none'] >= LEVEL[level]);
const requireAuth = (req, res, next) => { const u = authUser(req); return u ? actor.run(u, next) : req._apiDenied ? res.status(403).json({ error: 'A read-only API key can only read client, project, invoice and report data' }) : res.status(401).json({ error: 'auth' }); };

// which permission area each API route needs (deny by default: unknown routes are admin-only)
const RULES = [   // [regex, areas needed to read, areas needed to write]   ('a|b' = either)
  [/^\/about$/, []],
  [/^\/emails$/, ['contacts']], [/^\/files(\/|$)/, [], []], [/^\/import\/rows$/, [], []], [/^\/nav\/badges$/, []],      // any signed-in person can see the version
  [/^\/(duplicates|contacts\/merge)$/, ['contacts'], ['contacts']],
  [/^\/contacts\/\d+\/statement\.pdf$/, ['contacts', 'invoices']],
  [/^\/contacts\/\d+\/portal(\/reset)?$/, ['contacts'], ['contacts']],
  [/^\/contacts\/(vcards\.vcf|\d+\/vcard\.vcf)$/, ['contacts']], [/^\/contacts\/\d+\/vcard\/email$/, ['contacts'], ['contacts']], [/^\/organizations\/\d+\/vcard\.vcf$/, ['contacts']], [/^\/organizations\/\d+\/vcard\/email$/, ['contacts'], ['contacts']],
  [/^\/organizations(\/\d+)?$/, ['contacts|invoices|quotes|projects|time|recurring|expenses'], ['contacts']],
  [/^\/contacts(\/\d+)?$/, ['contacts|invoices|quotes|projects|time|recurring|expenses'], ['contacts']],    // other screens need to pick a client
  [/^\/(contacts|activities)(\/|$)/, ['contacts']],
  [/^\/projects\/\d+\/bill-time$/, ['projects', 'invoices'], ['projects', 'invoices']],
  [/^\/projects(\/\d+)?$/, ['projects|invoices|quotes|time|recurring'], ['projects']],
  [/^\/projects(\/|$)/, ['projects']],
  [/^\/(time|time_entries)(\/|$)/, ['time']],
  [/^\/quotes\/\d+\/convert$/, ['quotes'], ['quotes', 'invoices']],
  [/^\/quotes(\/|$)/, ['quotes']],
  [/^\/(catalog|item-suggestions)(\/|$)/, ['invoices|quotes']],
  [/^\/(invoices|payments|reminders|credit-notes)(\/|$)/, ['invoices']],
  [/^\/expenses(\/|$)/, ['expenses']],
  [/^\/recurring(\/|$)/, ['recurring']],
  [/^\/reports\/(builder|schedules)(\/|$)/, ['reports', 'invoices']],
  [/^\/companies\/\d+\/layout-preview\.pdf$/, ['companies']],
  [/^\/reports(\/|$)/, ['reports']],
  [/^\/phone\/format$/, []],
  [/^\/api-key$/, ['settings'], ['settings']],
  [/^\/custom-fields$/, [], ['settings']],
  [/^\/lists(\/|$)/, [], ['contacts|invoices|expenses|projects|settings']],
  [/^\/(deals|tasks)(\/|$)/, ['contacts']],
  [/^\/email(-templates)?(\/|$)/, ['contacts']],
  [/^\/dashboard$/, ['invoices|reports|projects|expenses|contacts']],
  [/^\/companies\/\d+\/mail(\/.*)?$/, ['settings'], ['settings']],    // must come before the general companies rule (first match wins)
  [/^\/companies(\/|$)/, [], ['companies']],        // everyone may read companies (needed for names, tax defaults, switcher)
  [/^\/settings$/, [], ['settings']],
  [/^\/calendar\/(links|set)$/, ['settings'], ['settings']],
  [/^\/(backups|export)(\/|$)/, ['data'], ['data']],
  [/^\/(users|groups)(\/|$)/, ['users']],
  [/^\/(search|password)$/, []],
  [/^\/account(\/.*)?$/, []],
];
const permit = (req, res, next) => {
  const rule = RULES.find(r => r[0].test(req.path));
  if (!rule) return authUser(req).is_admin ? next() : res.status(403).json({ error: 'You do not have permission to do that' });
  const write = !(req.method === 'GET' || req.method === 'HEAD');
  const need = write ? (rule[2] || rule[1]) : rule[1], u = authUser(req);
  if (need.every(a => can(u, a, write ? 'edit' : 'view'))) return next();
  res.status(403).json({ error: `Your group (${u.group_name}) doesn't have ${write ? 'edit' : 'view'} access to ${need.join(' + ').replace(/\|/g, ' or ')}` });
};

// Stripe webhook needs the raw body, so mount before express.json
app.post('/stripe/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  if (!cfg.stripe || !cfg.WEBHOOK_SECRET) return res.status(400).end();
  let event;
  try { event = cfg.stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], cfg.WEBHOOK_SECRET); }
  catch (e) { return res.status(400).send('bad signature'); }
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const s = event.data.object;
    if (s.payment_status === 'paid' && s.metadata?.invoice_id) {
      try {
        const inv = getInvoiceBy('id', +s.metadata.invoice_id);
        if (inv && String(s.currency).toUpperCase() !== inv.currency) logEvent(inv.id, 'warning', `Stripe payment of ${(s.amount_total / 100).toFixed(2)} ${String(s.currency).toUpperCase()} NOT recorded: invoice is in ${inv.currency} — check Stripe`);
        else recordPayment(+s.metadata.invoice_id, { amount: s.amount_total, date: today(), method: 'stripe', reference: s.payment_intent || s.id }, true);
      } catch (e) { console.error('webhook payment', e.message); }
    }
  }
  res.json({ received: true });
});

app.use((req, res, next) => {            // security headers on everything
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
  const embed = /^\/enquiry\/?$/.test(req.path);       // the enquiry form is meant to be shown inside your own website
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors ${embed ? '*' : "'none'"}; base-uri 'self'; form-action 'self'` });
  if (!embed) res.set('X-Frame-Options', 'DENY');
  if (/^\/(pay|quote|portal)\//.test(req.path)) res.set('X-Robots-Tag', 'noindex, nofollow');   // client links stay out of search engines
  next();
});
app.use(express.json({ limit: '5mb' }));

function startSession(req, res, u, how = '') {
  const now = Date.now(), t = token(32), ip = req.ip;
  db.prepare('DELETE FROM sessions WHERE expires<?').run(now);
  db.prepare("INSERT INTO sessions (token,expires,user_id,created,ip,ua) VALUES (?,?,?,datetime('now'),?,?)").run(sha256(t), now + 14 * 864e5, u.id, ip, String(req.headers['user-agent'] || '').slice(0, 200));
  db.prepare("UPDATE users SET last_login=datetime('now') WHERE id=?").run(u.id);
  audit('login', { user: u, ip, status: 200, ...(how ? { detail: how } : {}) });
  res.setHeader('Set-Cookie', `sid=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${14 * 86400}${cfg.SECURE || req.secure ? '; Secure' : ''}`);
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
  const t = cookie(req).sid; if (t) { audit('logout', { user: authUser(req), ip: req.ip, status: 200 }); db.prepare('DELETE FROM sessions WHERE token=?').run(sha256(t)); }
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0'); res.json({ ok: true });
});
app.get('/api/me', (req, res) => {
  const u = authUser(req);
  res.json(u ? { authed: true, version: { version: VERSION.version, build: VERSION.build }, user: { id: u.id, name: u.name, first_name: firstOf(u), email: u.email, group: u.group_name, is_admin: u.is_admin, owner: u.owner, perms: u.perms } } : { authed: false, sso: { google: !!ssoConf('google'), microsoft: !!ssoConf('microsoft') } });
});

// ---------- public invoice / payment page ----------
const pageCss = acc => `:root{--ac:${acc}}
body{font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#1c2330;background:#f3f5f8;margin:0;padding:24px}
.sheet{max-width:780px;margin:0 auto;background:#fff;padding:40px;border-radius:10px;box-shadow:0 2px 12px #0001}
h1{margin:0;font-size:28px}.top .r h1{color:var(--ac)}.top{display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap}
.badge{display:inline-block;padding:3px 10px;border-radius:99px;font-size:12px;font-weight:700;background:#e8edf5}
.badge.PAID{background:#d6f5df;color:#14703a}.badge.OVERDUE{background:#fde0e0;color:#a01919}
table{width:100%;border-collapse:collapse;margin:28px 0 8px}th{text-align:left;font-size:12px;text-transform:uppercase;color:#667;border-bottom:2px solid var(--ac);padding:8px 6px}
td{padding:9px 6px;border-bottom:1px solid #eef1f6;vertical-align:top}.r{text-align:right}.ldet{margin-top:3px;font-size:13px;color:#667085;line-height:1.4}
.tot{margin-left:auto;width:280px}.tot div{display:flex;justify-content:space-between;padding:4px 0}.tot .big{font-size:18px;font-weight:700;border-top:2px solid var(--ac);margin-top:6px;padding-top:8px}
.box{background:#f6f8fb;border-radius:8px;padding:16px;margin-top:22px;white-space:pre-wrap}
.pay{display:inline-block;background:var(--ac);color:#fff;border:0;border-radius:8px;padding:13px 26px;font-size:16px;font-weight:600;cursor:pointer}.pay.alt{background:#fff;color:var(--ac);border:2px solid var(--ac);padding:11px 24px}
.terms{font-size:13px;color:#445;background:#f6f8fb;border-radius:8px;padding:12px 14px;margin:18px 0 10px;white-space:pre-wrap}.agree{display:flex;gap:9px;align-items:flex-start;margin:0 0 14px}.agree input{margin-top:3px}

.muted{color:#667}.note{padding:10px 14px;border-radius:8px;margin-bottom:16px}.ok{background:#d6f5df}.warn{background:#fff3cd}
@media print{body{background:#fff;padding:0}.sheet{box-shadow:none}.noprint{display:none}}
body{-webkit-font-smoothing:antialiased;font-size:16px;line-height:1.55}
.sheet{border:1px solid #e7eaf0;box-shadow:0 1px 2px #1c233010,0 8px 28px #1c23300d;border-radius:14px}
td,.tot,.big,.big2{font-variant-numeric:tabular-nums}
th{letter-spacing:.04em}
.badge{letter-spacing:.03em}.badge.SENT,.badge.VIEWED{background:#e0ecff;color:#1d4ed8}.badge.DRAFT{background:#eceff3;color:#4b5563}
.pay{box-shadow:0 1px 2px #0002;transition:filter .15s,transform .05s}.pay:hover{filter:brightness(1.08)}.pay:active{transform:translateY(1px)}
.pay:focus-visible,input:focus-visible,textarea:focus-visible,a:focus-visible{outline:3px solid color-mix(in srgb,var(--ac) 45%,transparent);outline-offset:2px}
@media(max-width:600px){body{padding:10px}.sheet{padding:22px 18px}.tot{width:100%}.pay{width:100%;box-sizing:border-box;text-align:center}table{display:block;overflow-x:auto}}
@media(prefers-color-scheme:dark){@media not print{body{background:#14161a;color:#e6e9ef}.sheet{background:#1c1f26;border-color:#2b303a;box-shadow:none}td{border-color:#2b303a}th{color:#9aa3b2}.box,.terms{background:#242932;color:#cfd5e0}.muted,.ldet{color:#9aa3b2}.badge{background:#2b303a;color:#cfd5e0}.badge.PAID{background:#14391f;color:#8fe0ab}.badge.OVERDUE{background:#4a1c1c;color:#ffb4b4}.ok{background:#14391f}.warn{background:#4a3b12}input,textarea{background:#14161a;color:#e6e9ef;border-color:#3a4150!important}.pay.alt{background:transparent}}}
`;
const depositDue = inv => inv.deposit > 0 && inv.paid === 0 && inv.status === 'sent' && inv.deposit < inv.balance ? inv.deposit : 0;
// the contact as printed on documents: a person without an address of their own uses their organization's
const billTo = id => { const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(id); if (c && !String(c.address || '').trim() && c.organization_id) { const o = db.prepare('SELECT address FROM organizations WHERE id=?').get(c.organization_id); if (o && o.address) c.address = o.address; } return c; };
function renderInvoicePage(inv, { paidFlag, cancelled, admin } = {}) {
  const co = getCompany(inv.company_id), L = inv.locale, cur = inv.currency;
  const LO = layoutOf(co), bank = LO.show_bank ? co['bank_' + cur] || '' : '';
  const acc = LO.style === 'minimal' ? '#1c2330' : hexOk(co.accent) ? co.accent : '#3b6cf6';
  const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY sort,id').all(inv.id);
  const c = billTo(inv.contact_id);
  const pays = db.prepare('SELECT * FROM payments WHERE invoice_id=? ORDER BY date').all(inv.id);
  const canPay = cfg.stripe && inv.balance > 0 && ['sent'].includes(inv.status);
  const badge = inv.display_status.toUpperCase();
  return `<!doctype html><html lang="${esc(L)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Invoice ${esc(inv.number)}</title>
<style>${pageCss(acc)}</style></head><body><div class="sheet">${admin ? `<p class="noprint" style="margin:0 0 14px"><a href="/#/invoice/${inv.id}">← Back to the CRM</a> <span class="muted">· this is what your client sees</span></p>` : ''}
${paidFlag ? '<div class="note ok noprint">Thank you — your payment is being processed and this invoice will update shortly.</div>' : ''}
${cancelled ? '<div class="note warn noprint">Payment was cancelled. You can try again below.</div>' : ''}
<div class="top"><div>${co.logo && LO.show_logo ? `<img src="/logo/${co.id}?v=${co.logo_v}" alt="${esc(co.name)}" style="max-height:70px;max-width:240px;display:block;margin-bottom:8px">` : `<h1>${esc(co.name)}</h1>`}${LO.show_company_details ? `<div class="muted" style="white-space:pre-line">${co.logo && LO.show_logo ? '<b>' + esc(co.name) + '</b>\n' : ''}${esc(co.address)}${co.email ? '\n' + esc(co.email) : ''}${LO.show_company_tax_id && co.tax_id ? '\nTax ID: ' + esc(co.tax_id) : ''}</div>` : ''}</div>
<div class="r"><h1>${esc(LO.titles.invoice.toUpperCase())}</h1><div><b>${esc(inv.number)}</b>${LO.show_status ? ` <span class="badge ${badge}">${badge}</span>` : ''}</div>
<div class="muted">${esc(LO.labels.issued)} ${esc(fdate(inv.issue_date, L))}<br>${esc(LO.labels.due)} ${esc(fdate(inv.due_date, L))}</div></div></div>
<div style="margin-top:26px"><div class="muted">${esc(LO.labels.billed_to)}</div><b>${esc(c.company || c.name)}</b>${c.company ? '<br>' + esc(c.name) : ''}<div style="white-space:pre-line">${esc(c.address)}</div>${c.tax_id && LO.show_client_tax_id ? '<div class="muted">Tax ID: ' + esc(c.tax_id) + '</div>' : ''}</div>
<table><thead><tr><th>${esc(LO.labels.description)}</th>${LO.show_qty ? `<th class="r">${esc(LO.labels.qty)}</th>` : ''}${LO.show_rate ? `<th class="r">${esc(LO.labels.rate)}</th>` : ''}<th class="r">${esc(LO.labels.amount)}</th></tr></thead><tbody>
${items.map(i => `<tr><td>${esc(i.description)}${i.details && LO.show_item_details ? `<div class="ldet">${esc(i.details).replace(/\n/g, '<br>')}</div>` : ''}</td>${LO.show_qty ? `<td class="r">${+i.qty}</td>` : ''}${LO.show_rate ? `<td class="r">${money(i.unit_price, cur, L)}</td>` : ''}<td class="r">${money(lineAmt(i.qty, i.unit_price), cur, L)}</td></tr>`).join('')}
</tbody></table>
<div class="tot"><div><span>${esc(LO.labels.subtotal)}</span><span>${money(inv.subtotal, cur, L)}</span></div>
${inv.tax_rate ? `<div><span>${esc(inv.tax_label)} (${+inv.tax_rate}%)</span><span>${money(inv.tax, cur, L)}</span></div>` : ''}
<div><span>${esc(LO.labels.total)}</span><span>${money(inv.total, cur, L)}</span></div>
${pays.map(p => `<div class="muted"><span>Paid ${esc(fdate(p.date, L))}</span><span>−${money(p.amount, cur, L)}</span></div>`).join('')}
<div class="big"><span>${esc(LO.labels.balance_due)}</span><span>${money(inv.balance, cur, L)}</span></div>${depositDue(inv) ? `<div class="muted"><span>Deposit requested</span><span>${money(depositDue(inv), cur, L)}</span></div>` : ''}</div>
${inv.notes && LO.show_notes ? `<div class="box">${esc(inv.notes)}</div>` : ''}
${(LO.show_terms || +co.require_terms) && co.terms_text && inv.balance > 0 ? `<div class="terms"><b>Terms</b>\n${esc(co.terms_text)}</div>` : ''}
${canPay ? `<form method="post" action="/pay/${esc(inv.token)}/checkout" class="noprint" style="margin-top:20px">${+co.require_terms ? '<label class="agree"><input type="checkbox" name="agree" value="1" required><span>I have read and agree to the terms above.</span></label>' : ''}${depositDue(inv) ? `<button class="pay" name="amount" value="deposit">Pay deposit ${money(depositDue(inv), cur, L)}</button> <button class="pay alt" name="amount" value="full">Pay full balance ${money(inv.balance, cur, L)}</button>` : `<button class="pay" name="amount" value="full">Pay ${money(inv.balance, cur, L)} by card or bank</button>`}</form>` : ''}
${co.payment_url && inv.balance > 0 && inv.status === 'sent' ? `<p class="noprint" style="margin-top:${canPay ? 12 : 24}px"><a class="pay" style="text-decoration:none" href="${esc(co.payment_url)}" target="_blank" rel="noopener noreferrer">${esc(co.payment_label || (canPay ? 'Pay another way' : 'Pay online'))}</a></p>` : ''}
${inv.balance > 0 && bank.trim() ? `<div class="box"><b>Pay by bank transfer (${esc(cur)})</b>\n${esc(bank)}\nReference: ${esc(inv.number)}</div>` : ''}
${LO.show_footer ? `<p class="muted" style="margin-top:28px">${esc(co.invoice_footer)}</p>` : ''}
<p class="noprint"><a href="/pay/${esc(inv.token)}/pdf" target="_blank">Download PDF</a>${c.portal_token ? ` &nbsp;·&nbsp; <a href="/portal/${esc(c.portal_token)}">All your invoices</a>` : ''}</p>
</div></body></html>`;
}

app.get('/pay/:token', wrap((req, res) => {
  const inv = getInvoiceBy('token', req.params.token);
  if (!inv || inv.status === 'draft' && !authed(req)) return res.status(404).send('Invoice not found');
  if (!authed(req) && !db.prepare("SELECT 1 FROM invoice_events WHERE invoice_id=? AND type='viewed' AND at > datetime('now','-6 hours')").get(inv.id)) {
    const first = !db.prepare("SELECT 1 FROM invoice_events WHERE invoice_id=? AND type='viewed'").get(inv.id);
    logEvent(inv.id, 'viewed');
    const co = getCompany(inv.company_id);
    if (first && +co.notify_viewed && inv.status !== 'draft') notifyOwner(co, `${inv.contact_company || inv.contact_name} opened invoice ${inv.number}`, `${inv.contact_company || inv.contact_name} has just opened invoice ${inv.number} (${money(inv.total, inv.currency, inv.locale)}).\n\n${cfg.BASE_URL}/#/invoice/${inv.id}`);
  }
  res.send(renderInvoicePage(inv, { paidFlag: req.query.paid, cancelled: req.query.cancelled, admin: authed(req) }));
}));
// ---------- client portal: one private link per client, listing their invoices, quotes and payments ----------
const portalLink = c => `${cfg.BASE_URL}/portal/${c.portal_token}`;
function renderPortal(c) {
  const co = getCompany(c.company_id), L = c.locale, acc = hexOk(co.accent) ? co.accent : '#3b6cf6', tk = esc(c.portal_token);
  const all = listInvoices('WHERE i.contact_id=?', c.id).filter(i => ['sent', 'paid'].includes(i.status));
  const open = all.filter(i => i.status === 'sent' && i.balance > 0).sort((a, b) => a.due_date.localeCompare(b.due_date)), done = all.filter(i => !open.includes(i)).slice(0, 50);
  const quotes = db.prepare(`${QUOTE_SQL} WHERE q.contact_id=? AND q.status IN ('sent','accepted') ORDER BY q.id DESC LIMIT 20`).all(c.id).map(decorateQuote);
  const pays = db.prepare('SELECT p.date,p.amount,p.method,i.number,i.currency,i.token FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE i.contact_id=? ORDER BY p.date DESC,p.id DESC LIMIT 20').all(c.id);
  const owed = {}; for (const i of open) owed[i.currency] = (owed[i.currency] || 0) + i.balance;
  const owedTxt = Object.entries(owed).map(([cur, v]) => money(v, cur, L)).join('  +  ');
  return `<!doctype html><html lang="${esc(L)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(co.name)} — your account</title>
<style>${pageCss(acc)}a{color:var(--ac)}.sheet{max-width:900px}h2{font-size:17px;margin:34px 0 4px}.big2{font-size:34px;font-weight:700;letter-spacing:-.02em;margin:2px 0}.pill{display:inline-block;padding:2px 10px;border-radius:99px;font-size:12px;font-weight:600;background:#eef1f6}.pill.od{background:#fde8e6;color:#a4271c}a.btn{display:inline-block;background:var(--ac);color:#fff;text-decoration:none;border-radius:8px;padding:7px 14px;font-weight:600;font-size:14px}</style></head><body><div class="sheet">
<div class="top"><div>${co.logo ? `<img src="/logo/${co.id}?v=${co.logo_v}" alt="${esc(co.name)}" style="max-height:60px;max-width:220px;display:block">` : `<h1>${esc(co.name)}</h1>`}</div>
<div class="r muted">Account for<br><b style="color:#111">${esc(c.company || c.name)}</b></div></div>
<h2>${owedTxt ? 'Amount due' : 'You are all paid up'}</h2>${owedTxt ? `<div class="big2">${esc(owedTxt)}</div>` : '<p class="muted">Thank you. Nothing is outstanding.</p>'}
${open.length ? `<table><thead><tr><th>Invoice</th><th>Issued</th><th>Due</th><th class="r">Balance</th><th></th></tr></thead><tbody>${open.map(i => `<tr><td><b>${esc(i.number)}</b> ${i.display_status === 'overdue' ? '<span class="pill od">Overdue</span>' : ''}</td><td>${esc(fdate(i.issue_date, L))}</td><td>${esc(fdate(i.due_date, L))}</td><td class="r">${money(i.balance, i.currency, L)}</td><td class="r"><a class="btn" href="/pay/${esc(i.token)}">View and pay</a></td></tr>`).join('')}</tbody></table>
<p><a href="/portal/${tk}/statement.pdf" target="_blank">Download statement (PDF)</a></p>` : ''}
${quotes.length ? `<h2>Quotes</h2><table><tbody>${quotes.map(q => `<tr><td><b>${esc(q.number)}</b></td><td class="muted">${esc(q.display_status)}</td><td class="r">${money(q.total, q.currency, L)}</td><td class="r"><a href="/quote/${esc(q.token)}">Open</a></td></tr>`).join('')}</tbody></table>` : ''}
${done.length ? `<h2>Paid invoices</h2><table><tbody>${done.map(i => `<tr><td><b>${esc(i.number)}</b></td><td>${esc(fdate(i.issue_date, L))}</td><td class="r">${money(i.total, i.currency, L)}</td><td class="r"><a href="/pay/${esc(i.token)}">View</a></td></tr>`).join('')}</tbody></table>` : ''}
${pays.length ? `<h2>Payments received</h2><table><tbody>${pays.map(p => `<tr><td>${esc(fdate(p.date, L))}</td><td>${esc(p.number)}</td><td class="muted">${esc(p.method)}</td><td class="r">${money(p.amount, p.currency, L)}</td></tr>`).join('')}</tbody></table>` : ''}
<p class="muted" style="margin-top:34px">Questions? ${co.email ? `Email <a href="mailto:${esc(co.email)}">${esc(co.email)}</a>.` : `Contact ${esc(co.name)}.`}</p></div></body></html>`;
}
const portalContact = t => /^[\w-]{16,64}$/.test(t || '') ? db.prepare('SELECT * FROM contacts WHERE portal_token=?').get(t) : null;
app.get('/portal/:token', wrap((req, res) => { const c = portalContact(req.params.token); if (!c) return res.status(404).send('Page not found'); res.send(renderPortal(c)); }));
app.get('/portal/:token/statement.pdf', wrap((req, res) => { const c = portalContact(req.params.token); if (!c) return res.status(404).send('Page not found'); sendStatement(c, res); }));
app.get('/oauth/callback', wrap(async (req, res) => {       // the provider sends the browser back here; the one-time state proves an administrator started it
  const back = (k, v) => res.redirect(`/#/settings?${k}=${encodeURIComponent(String(v).slice(0, 200))}`);
  const st = oauthStates.get(String(req.query.state || '')); oauthStates.delete(String(req.query.state || ''));
  if (!st || st.exp < Date.now()) return back('mail_error', 'That sign-in link expired. Start again from Settings.');
  if (st.purpose === 'drive') return driveCallback(req, res, st);
  if (req.query.error) return back('mail_error', req.query.error_description || req.query.error);
  const c = mailConf(st.company_id || null), code = String(req.query.code || '');
  const back2 = (k, v) => st.company_id ? res.redirect(`/#/company/${st.company_id}?${k}=${encodeURIComponent(String(v).slice(0, 200))}`) : back(k, v);
  if (!code || c.oauth_provider !== st.provider) return back2('mail_error', 'The sign-in did not complete. Start again.');
  try {
    const r = await fetch(oauthTokenUrl(st.provider, c), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: `${cfg.BASE_URL}/oauth/callback`, client_id: c.oauth_client_id, client_secret: c.oauth_client_secret, code_verifier: st.verifier }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error_description || j.error || 'The provider refused the request');
    if (!j.refresh_token) throw new Error('The provider did not allow ongoing access. Remove this app from your account\'s connected apps and try again.');
    let email = ''; try { const pl = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64url').toString()); email = String(pl.email || pl.preferred_username || ''); } catch { }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Could not read the email address of the account you signed in with');
    if (st.company_id) { setSetting(mcKey(st.company_id, 'oauth_refresh'), seal(j.refresh_token)); setSetting(mcKey(st.company_id, 'oauth_email'), email); mailers.clear(); }
    else { setSetting('int_oauth_refresh', seal(j.refresh_token)); setSetting('int_oauth_email', email); applyIntegrations(); }
    back2('mail', email);
  } catch (e) { back2('mail_error', e.message); }
}));
app.post('/pay/:token/checkout', express.urlencoded({ extended: false, limit: '5kb' }), wrap(async (req, res) => {
  const inv = getInvoiceBy('token', req.params.token);
  if (!cfg.stripe || !inv || inv.status !== 'sent' || inv.balance <= 0) return res.status(400).send('Payment not available');
  const co = getCompany(inv.company_id);
  if (+co.require_terms && co.terms_text && req.body?.agree !== '1') return res.status(400).send('Please tick the box to agree to the terms, then try again.');
  const dep = req.body?.amount === 'deposit' ? depositDue(inv) : 0, amountDue = dep || inv.balance;   // the amount is decided here, never taken from the form
  if (+co.require_terms && co.terms_text) logEvent(inv.id, 'terms', 'Client agreed to the terms before paying');
  const session = await cfg.stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [{ quantity: 1, price_data: { currency: inv.currency.toLowerCase(), unit_amount: amountDue, product_data: { name: `Invoice ${inv.number}${dep ? ' (deposit)' : ''}` } } }],
    customer_email: db.prepare('SELECT email FROM contacts WHERE id=?').get(inv.contact_id).email || undefined,
    metadata: { invoice_id: String(inv.id) },
    payment_intent_data: { metadata: { invoice_id: String(inv.id), invoice_number: inv.number } },
    success_url: `${cfg.BASE_URL}/pay/${inv.token}?paid=1`,
    cancel_url: `${cfg.BASE_URL}/pay/${inv.token}?cancelled=1`,
  });
  res.redirect(303, session.url);
}));

// ---------- invoices ----------
const INV_SQL = `SELECT i.*, c.name AS contact_name, c.company AS contact_company, c.locale AS locale,
  COALESCE((SELECT SUM(line_amt(qty,unit_price)) FROM invoice_items WHERE invoice_id=i.id),0) AS subtotal,
  COALESCE((SELECT SUM(amount) FROM payments WHERE invoice_id=i.id),0) AS paid,
  COALESCE((SELECT SUM(cs + CAST(ROUND(cs * tr / 100.0) AS INTEGER)) FROM (SELECT cn.tax_rate tr, COALESCE((SELECT SUM(line_amt(qty,unit_price)) FROM credit_items WHERE credit_id=cn.id),0) cs FROM credit_notes cn WHERE cn.invoice_id=i.id)),0) AS credited,
  (SELECT name FROM companies WHERE id=i.company_id) AS issuer
  FROM invoices i JOIN contacts c ON c.id=i.contact_id`;
function decorate(r) {
  if (!r) return r;
  r.subtotal = Math.round(r.subtotal);
  r.tax = rnd(r.subtotal * r.tax_rate / 100);
  r.total = r.subtotal + r.tax;
  r.credited = Math.round(r.credited || 0);
  r.balance = r.status === 'void' ? 0 : r.total - r.credited - r.paid;
  r.display_status = r.status === 'sent' && r.balance > 0 && r.due_date < today() ? 'overdue' : r.status;
  return r;
}
const getInvoiceBy = (col, val) => decorate(db.prepare(`${INV_SQL} WHERE i.${col}=?`).get(val));
const listInvoices = (where = '', ...p) => db.prepare(`${INV_SQL} ${where} ORDER BY i.issue_date DESC, i.id DESC`).all(...p).map(decorate);

function nextNumber(companyId) {
  const co = getCompany(companyId);
  let n = co.next_invoice_number || 1, num;
  do { num = co.invoice_prefix + n++; } while (db.prepare('SELECT 1 FROM invoices WHERE company_id=? AND number=?').get(co.id, num));
  db.prepare('UPDATE companies SET next_invoice_number=? WHERE id=?').run(n, co.id);
  return num;
}
function taxFor(contact, co) {
  if (contact.country === 'GB') return { tax_label: co.gb_tax_label, tax_rate: co.gb_tax_rate };
  if (contact.country === 'US') return { tax_label: co.us_tax_label, tax_rate: co.us_tax_rate };
  return { tax_label: 'Tax', tax_rate: 0 };
}
const fxFor = cur => { const fx = JSON.parse(getSettings().fx || '{}'); return +fx[cur] || 1; };

const INV_FIELDS = {
  project_id: S.fk('projects', true), currency: S.enm(...CURRENCIES), issue_date: S.date(), due_date: S.date(), tax_rate: S.num(0, 100), tax_label: S.str(40),
  fx_rate: S.num(0.000001, 1e6), notes: S.str(5000), internal_notes: S.str(5000), number: S.str(40, true), reminders_paused: S.bool, deposit: S.int(0, 1e12), late_fee_off: S.bool,
};
const createInvoice = db.transaction((d) => {
  const contact = db.prepare('SELECT * FROM contacts WHERE id=?').get(+d.contact_id);
  if (!contact) throw bad('Client not found');
  if (d.company_id && !db.prepare('SELECT 1 FROM companies WHERE id=?').get(+d.company_id)) throw bad('Company not found');
  const co = getCompany(d.company_id || contact.company_id);
  const f = clean(d, INV_FIELDS);
  if (d.status !== undefined && !['draft', 'sent'].includes(d.status)) throw bad('A new invoice must be a draft or sent');
  d = { ...d, ...f, items: lineItems(d.items || []) };
  if (d.project_id && db.prepare('SELECT contact_id FROM projects WHERE id=?').get(d.project_id).contact_id !== contact.id) throw bad('That project belongs to a different client');
  const currency = d.currency || contact.currency;
  const issue = d.issue_date || today();
  if (d.due_date && d.due_date < issue) throw bad('Due date is before the issue date');
  const t = taxFor(contact, co);
  const info = db.prepare(`INSERT INTO invoices (company_id,number,contact_id,project_id,currency,issue_date,due_date,status,tax_rate,tax_label,fx_rate,notes,token,recurring_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    co.id, d.number || nextNumber(co.id), contact.id, d.project_id || null, currency, issue,
    d.due_date || addDays(issue, contact.terms_days ?? (co.default_terms_days || 30)), d.status || 'draft',
    d.tax_rate ?? t.tax_rate, d.tax_label ?? t.tax_label, d.fx_rate || fxFor(currency), d.notes || '', token(), d.recurring_id || null);
  const id = info.lastInsertRowid;
  setItems(id, d.items);
  if (f.internal_notes) db.prepare('UPDATE invoices SET internal_notes=? WHERE id=?').run(f.internal_notes, id);
  if (f.deposit || f.late_fee_off) db.prepare('UPDATE invoices SET deposit=?, late_fee_off=? WHERE id=?').run(f.deposit || 0, f.late_fee_off || 0, id);
  checkDeposit(id);
  logEvent(id, 'created', d.recurring_id ? 'recurring' : '');
  return id;
});
// billable expenses on an invoice: lines that carry an expense_id claim it (same client, same currency, not billed elsewhere); lines that drop it release it
function syncExpenses(invoiceId, items) {
  const eids = [...new Set(items.map(i => i.expense_id).filter(Boolean))];
  db.prepare(`UPDATE expenses SET invoice_id=NULL WHERE invoice_id=? ${eids.length ? `AND id NOT IN (${eids.map(() => '?').join(',')})` : ''}`).run(invoiceId, ...eids);
  for (const e of eids) db.prepare(`UPDATE expenses SET invoice_id=? WHERE id=? AND billable=1 AND (invoice_id IS NULL OR invoice_id=?)
    AND contact_id=(SELECT contact_id FROM invoices WHERE id=?) AND currency=(SELECT currency FROM invoices WHERE id=?)`).run(invoiceId, e, invoiceId, invoiceId, invoiceId);
  db.prepare('UPDATE invoice_items SET expense_id=NULL WHERE invoice_id=? AND expense_id IS NOT NULL AND expense_id NOT IN (SELECT id FROM expenses WHERE invoice_id=?)').run(invoiceId, invoiceId);
}
function setItems(invoiceId, items) {
  db.prepare('DELETE FROM invoice_items WHERE invoice_id=?').run(invoiceId);
  const ins = db.prepare('INSERT INTO invoice_items (invoice_id,description,qty,unit_price,sort,expense_id,details) VALUES (?,?,?,?,?,?,?)');
  items.forEach((it, i) => ins.run(invoiceId, it.description || '', +it.qty || 0, Math.round(+it.unit_price || 0), i, it.expense_id || null, it.details || ''));
  syncExpenses(invoiceId, items);
  // link time entries (only when supplied; editing an invoice leaves existing links alone)
  const claim = db.prepare(`UPDATE time_entries SET billed_invoice_id=? WHERE id=? AND (billed_invoice_id IS NULL OR billed_invoice_id=?)
    AND project_id IN (SELECT id FROM projects WHERE contact_id=(SELECT contact_id FROM invoices WHERE id=?))`);   // only this client's time, and never time billed on another invoice
  for (const it of items) for (const tid of it.time_entry_ids || []) claim.run(invoiceId, tid, invoiceId, invoiceId);
}
const checkDeposit = id => { const i = getInvoiceBy('id', id); if (i && i.deposit > i.total) throw bad('The deposit cannot be more than the invoice total'); };
function notifyOwner(co, subject, text) {      // alerts to the company's own address; failures never affect the client
  if (!mailOk(co.id) || !co.email) return;
  sendMail({ co, to: co.email, subject, text }).catch(e => console.error('notify', e.message));
}
function recordPayment(invoiceId, p, trusted = false) {   // trusted = a verified Stripe webhook: the money has really arrived
  const inv = getInvoiceBy('id', invoiceId);
  if (!inv) throw bad('Invoice not found', 404);
  const amount = Math.round(+p.amount);
  if (!Number.isFinite(amount) || !(amount > 0) || amount > 1e12) throw bad('Amount must be a positive number');
  if (!blank(p.date) && !isoDate(p.date)) throw bad('Invalid payment date');
  if (inv.status === 'void') throw bad('Cannot record a payment on a void invoice');
  if (inv.status === 'draft' && !trusted) throw bad('This invoice is still a draft. Mark it as sent first, then record the payment');
  const method = S.str(30)(p.method || 'bank') || 'bank', ref = S.str(200)(p.reference);
  // manual entries can't exceed what is owed; a Stripe payment is always recorded because the money has actually arrived
  if (!trusted && amount > inv.balance) throw bad(`That is more than the balance due (${money(inv.balance, inv.currency, inv.locale)})`);
  try {
    db.prepare('INSERT INTO payments (invoice_id,date,amount,method,reference) VALUES (?,?,?,?,?)')
      .run(invoiceId, p.date || today(), amount, method, ref || `manual-${token(6)}`);
  } catch (e) {
    if (!/UNIQUE/.test(e.message)) throw e;
    if (trusted) return;                                                   // webhook retry → idempotent
    const other = db.prepare('SELECT i.number FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE p.method=? AND p.reference=?').get(method, ref);
    throw bad(`A ${method} payment with reference "${ref}" is already recorded${other ? ' on invoice ' + other.number : ''}. Use a different reference (for example add the invoice number).`, 409);
  }
  if (inv.status === 'draft') db.prepare("UPDATE invoices SET status='sent' WHERE id=?").run(invoiceId);   // money has arrived, so it is no longer a draft
  logEvent(invoiceId, 'payment', `${money(amount, inv.currency, inv.locale)} via ${method}`);
  resync(invoiceId);
  if (trusted) { const co = getCompany(inv.company_id), after = getInvoiceBy('id', invoiceId); if (+co.notify_paid) notifyOwner(co, `Payment received: ${money(amount, inv.currency, inv.locale)} for ${inv.number}`, `${inv.contact_company || inv.contact_name} paid ${money(amount, inv.currency, inv.locale)} on invoice ${inv.number}.\n${after.balance > 0 ? 'Balance remaining: ' + money(after.balance, inv.currency, inv.locale) : 'The invoice is now paid in full.'}\n\n${cfg.BASE_URL}/#/invoice/${inv.id}`); }
}
// keep sent/paid in step with the real balance (after payments are added/removed or totals edited)
function resync(invoiceId) {
  const inv = getInvoiceBy('id', invoiceId);
  if (!inv || !['sent', 'paid'].includes(inv.status)) return;
  const want = inv.total > 0 && inv.balance <= 0 ? 'paid' : 'sent';
  if (want !== inv.status) { db.prepare('UPDATE invoices SET status=? WHERE id=?').run(want, inv.id); logEvent(inv.id, want === 'paid' ? 'paid' : 'reopened'); }
}

const api = express.Router();
api.use(requireAuth);
api.use((req, res, next) => {                 // audit trail: every change (and every refused attempt) with who, what and when — never the request body
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const u = authUser(req);
  res.on('finish', () => audit(req.method, { user: u, detail: req.path, status: res.statusCode, ip: req.ip }));
  next();
});
api.use(permit);
api.use((req, res, next) => (req.method === 'GET' || req.method === 'HEAD' || (req.headers['content-type'] || '').includes('application/json') || ((req.path === '/data/import' || req.path === '/files') && (req.headers['content-type'] || '').startsWith('application/octet-stream') && req.get('x-crm-import') === '1')) ? next() : res.status(415).json({ error: 'JSON requests only' }));   // blocks cross-site form posts (the one file-upload route needs a custom header, which browsers will not send cross-site without permission)
const scope = req => +req.query.company || null;                       // company switcher filter
const invScoped = req => { const c = scope(req); return listInvoices().filter(i => !c || i.company_id === c); };

// search + filters shared by the invoice list and its CSV export
const clampStr = v => String(v ?? '').trim().slice(0, 100);
function filterInvoices(rows, qy) {
  const q = clampStr(qy.q).toLowerCase(), num = v => (blank(v) || !Number.isFinite(+v)) ? null : Math.round(+v * 100);
  if (qy.status) rows = rows.filter(r => r.display_status === qy.status);
  if (qy.contact_id) rows = rows.filter(r => r.contact_id == qy.contact_id);
  if (qy.company_id) rows = rows.filter(r => r.company_id == qy.company_id);
  if (qy.currency) rows = rows.filter(r => r.currency === qy.currency);
  if (isoDate(qy.from)) rows = rows.filter(r => r.issue_date >= qy.from);
  if (isoDate(qy.to)) rows = rows.filter(r => r.issue_date <= qy.to);
  const min = num(qy.min), max = num(qy.max);
  if (min !== null) rows = rows.filter(r => r.total >= min);
  if (max !== null) rows = rows.filter(r => r.total <= max);
  if (q) {
    const hit = new Set(db.prepare('SELECT DISTINCT invoice_id FROM invoice_items WHERE lower(description) LIKE ?').all(`%${q.replace(/[%_]/g, '')}%`).map(r => r.invoice_id));
    rows = rows.filter(r => hit.has(r.id) || [r.number, r.contact_name, r.contact_company, r.notes, r.po_number].some(v => String(v || '').toLowerCase().includes(q)));
  }
  return rows;
}
const invBase = req => req.query.contact_id ? listInvoices('WHERE i.contact_id=?', req.query.contact_id)
  : req.query.project_id ? listInvoices('WHERE i.project_id=?', req.query.project_id) : invScoped(req);
api.get('/invoices', wrap((req, res) => res.json(filterInvoices(invBase(req), req.query))));
api.get('/invoices/:id', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id);
  if (!inv) throw bad('Not found', 404);
  inv.items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY sort,id').all(inv.id);
  inv.payments = db.prepare('SELECT * FROM payments WHERE invoice_id=? ORDER BY date').all(inv.id);
  inv.events = db.prepare('SELECT at,type,detail,by FROM invoice_events WHERE invoice_id=? ORDER BY id DESC').all(inv.id);
  inv.plan = inv.plan_quote_id ? db.prepare('SELECT id,number,plan_part,plan_parts,issue_date,status FROM invoices WHERE plan_quote_id=? ORDER BY plan_part').all(inv.plan_quote_id).map(p => ({ ...p, total: (getInvoiceBy('id', p.id) || {}).total })) : [];
  inv.credit_notes = db.prepare('SELECT id,number,date,reason FROM credit_notes WHERE invoice_id=? ORDER BY id').all(inv.id).map(c => ({ ...c, total: creditTotals(c.id).total }));
  inv.pay_url = `${cfg.BASE_URL}/pay/${inv.token}`;
  res.json(inv);
}));
api.post('/invoices', wrap((req, res) => { const { recurring_id, ...body } = req.body || {}; void recurring_id; res.json({ id: createInvoice(body) }); }));   // recurring_id is set only by the recurring-billing job
api.put('/invoices/:id', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id);
  if (!inv) throw bad('Not found', 404);
  if (inv.status === 'void') throw bad('Void invoices cannot be edited');
  const f = clean(req.body, INV_FIELDS);
  const items = req.body.items !== undefined ? lineItems(req.body.items) : null;
  if (f.currency && f.currency !== inv.currency && db.prepare('SELECT 1 FROM payments WHERE invoice_id=?').get(inv.id)) throw bad('The currency cannot be changed once a payment has been recorded');
  if (f.project_id && db.prepare('SELECT contact_id FROM projects WHERE id=?').get(f.project_id).contact_id !== inv.contact_id) throw bad('That project belongs to a different client');
  if ((f.due_date || inv.due_date) < (f.issue_date || inv.issue_date)) throw bad('Due date is before the issue date');
  try {
    db.transaction(() => {
      if (Object.keys(f).length) db.prepare(`UPDATE invoices SET ${Object.keys(f).map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(f), inv.id);
      if (items) setItems(inv.id, items);
      checkDeposit(inv.id);
      if (inv.paid > 0) { const after = getInvoiceBy('id', inv.id); if (after.total !== inv.total) logEvent(inv.id, 'edited_after_payment', `${money(inv.total, inv.currency, inv.locale)} → ${money(after.total, inv.currency, inv.locale)}`); }   // visible in the history
      resync(inv.id);
    })();
  } catch (e) { if (/UNIQUE/.test(e.message)) throw bad('That invoice number is already used by this company'); throw e; }
  res.json({ ok: true });
}));
api.post('/invoices/:id/status', wrap((req, res) => {
  const st = req.body.status;
  if (!['draft', 'sent', 'void'].includes(st)) throw bad('Invalid status');
  const before = getInvoiceBy('id', req.params.id);
  if (!before) throw bad('Not found', 404);
  if (st === 'draft' && before.paid > 0) throw bad('An invoice with payments cannot go back to draft');
  if (st === 'draft' && before.status === 'void') throw bad('A void invoice cannot be reopened');
  db.prepare('UPDATE invoices SET status=? WHERE id=?').run(st, req.params.id);
  if (before && before.status !== st) logEvent(req.params.id, st === 'sent' ? 'sent' : st === 'void' ? 'void' : 'draft');
  if (st === 'void') { db.prepare('UPDATE time_entries SET billed_invoice_id=NULL WHERE billed_invoice_id=?').run(req.params.id); db.prepare('UPDATE expenses SET invoice_id=NULL WHERE invoice_id=?').run(req.params.id); }
  resync(+req.params.id);
  res.json({ ok: true });
}));
api.delete('/invoices/:id', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id);
  if (!inv) throw bad('Not found', 404);
  if (inv.status !== 'draft') throw bad('Only drafts can be deleted — void it instead');
  db.prepare('UPDATE time_entries SET billed_invoice_id=NULL WHERE billed_invoice_id=?').run(inv.id);
  db.prepare('DELETE FROM invoices WHERE id=?').run(inv.id);
  res.json({ ok: true });
}));
api.post('/invoices/:id/payments', wrap((req, res) => { recordPayment(+req.params.id, req.body); res.json({ ok: true }); }));
api.delete('/payments/:id', wrap((req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id=?').get(req.params.id);
  if (!p) throw bad('Not found', 404);
  const inv = getInvoiceBy('id', p.invoice_id);
  db.prepare('DELETE FROM payments WHERE id=?').run(p.id);
  logEvent(p.invoice_id, 'payment_removed', money(p.amount, inv.currency, inv.locale));
  resync(p.invoice_id);
  res.json({ ok: true });
}));

// ---------- generic CRUD ----------
const SCHEMAS = {
  contacts: { company_id: S.fk('companies'), name: S.str(200, true), company: S.str(200), email: S.email, phone: S.str(60), address: S.str(1000), country: v => countryCode(v), currency: S.enm(...CURRENCIES), locale: S.enm(...LOCALES),
    tax_id: S.str(60), rate: S.int(0, 1e9), terms_days: S.int(0, 365, true), status: v => { if (blank(v)) return undefined; const ok = contactStatuses().find(x => x.toLowerCase() === String(v).trim().toLowerCase()); if (!ok) throw bad(`"${v}" is not one of your contact statuses`); return ok; }, notes: S.str(10000),
    organization_id: S.fk('organizations', true), job_title: S.str(120), first_name: S.str(100), last_name: S.str(100), street: S.str(300), address2: S.str(300), city: S.str(100), region: S.str(100), postcode: S.str(20), tags: S.tags, custom: S.custom },
  projects: { contact_id: S.fk('contacts'), name: S.str(200, true), status: S.enm('proposed', 'active', 'on_hold', 'done'), rate: S.int(0, 1e9), budget: S.int(0, 1e12), start_date: S.date(true), due_date: S.date(true), notes: S.str(10000) },
  time_entries: { project_id: S.fk('projects'), date: S.date(), hours: S.num(0, 1000), description: S.str(1000), rate: S.int(0, 1e9) },
  activities: { contact_id: S.fk('contacts', true), organization_id: S.fk('organizations', true), project_id: S.fk('projects', true), deal_id: S.fk('deals', true), type: S.enm('note', 'call', 'email', 'meeting', 'task'), text: S.str(10000), date: S.date(), due_date: S.date(true), done: S.bool, pinned: S.bool },
  expenses: { company_id: S.fk('companies'), contact_id: S.fk('contacts', true), billable: S.bool, date: S.date(), vendor: S.str(200), category: S.str(60), amount: S.int(0, 1e12), currency: S.enm(...CURRENCIES), notes: S.str(5000), miles: S.num(0, 100000), mile_rate: S.int(0, 1e7) },
  recurring: { contact_id: S.fk('contacts'), project_id: S.fk('projects', true), description: S.str(1000, true), amount: S.int(0, 1e12), interval: S.enm('monthly', 'quarterly', 'yearly'), next_date: S.date(), terms_days: S.int(0, 365, true), auto_send: S.bool, active: S.bool },
};
const REQUIRED = { contacts: ['name'], projects: ['contact_id', 'name'], time_entries: ['project_id'], activities: ['text'], expenses: [], recurring: ['contact_id', 'description', 'amount', 'next_date'] };
const rateFor = projectId => {          // hourly rate fallback: project → client → system default
  const r = db.prepare('SELECT p.rate pr, c.rate cr FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.id=?').get(projectId);
  return (r && (r.pr || r.cr)) || Math.round(+getSettings().default_rate || 0);
};
const mileageAmount = (d, row = {}) => { if (!('miles' in d) && !('mile_rate' in d)) return; const m = d.miles ?? row.miles, r = d.mile_rate ?? row.mile_rate; if (m > 0 && r > 0) d.amount = Math.round(m * r); };      // distance × rate sets the amount
function createRow(t, body) {
  const schema = SCHEMAS[t];
    if (t === 'contacts' && blank(body.name) && (body.first_name || body.last_name)) body.name = [body.first_name, body.last_name].filter(Boolean).join(' ').trim();
    for (const k of REQUIRED[t]) if (blank(body[k]) || (typeof body[k] === 'string' && !body[k].trim())) throw bad(`${k.replace(/_/g, ' ')} is required`);
    const d = clean(body, schema), pts = t === 'contacts' && body.points !== undefined ? cleanPoints(body.points, d.country) : null;
    if (t === 'contacts') { contactParts(d); applyCountryDefaults(d, body.country); linkOrganization(d); }
    if (t === 'expenses') { mileageAmount(d); d.company_id ??= getCompany().id; d.date ??= today(); d.currency ??= getSettings().base_currency; }
    if (t === 'projects' && !d.rate) d.rate = db.prepare('SELECT rate FROM contacts WHERE id=?').get(d.contact_id)?.rate || 0;
    if (t === 'time_entries') { d.date ??= today(); d.hours ??= 0; if (!d.rate) d.rate = rateFor(d.project_id); }
    if (t === 'activities') { d.date ??= today(); d.by = actor.getStore()?.name || ''; if (!['contact_id', 'organization_id', 'project_id', 'deal_id'].some(k => d[k])) throw bad('A note has to belong to a person, organization, project or lead'); if (d.done) d.done_at = nowSql(); }
    if (t === 'recurring') { d.start_date = d.next_date; d.terms_days ??= 30; }
    if (t === 'recurring' && d.project_id && db.prepare('SELECT contact_id FROM projects WHERE id=?').get(d.project_id).contact_id !== d.contact_id) throw bad('That project belongs to a different client');
    const keys = Object.keys(d);
    const r = db.prepare(`INSERT INTO ${t} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(d));
    if (pts) savePoints('contact', r.lastInsertRowid, pts);
    return r.lastInsertRowid;
}
for (const [t, schema] of Object.entries(SCHEMAS)) {
  api.post('/' + t, wrap((req, res) => res.json({ id: createRow(t, req.body) })));
  api.put('/' + t + '/:id', wrap((req, res) => {
    const row = db.prepare(`SELECT * FROM ${t} WHERE id=?`).get(req.params.id);
    if (!row) throw bad('Not found', 404);
    if (t === 'time_entries' && row.billed_invoice_id) throw bad('This time has been billed — void the invoice to edit it');
    const d = clean(req.body, schema), pts = t === 'contacts' && req.body.points !== undefined ? cleanPoints(req.body.points, d.country ?? row.country) : null;
    if (t === 'contacts') { contactParts(d, row); linkOrganization(d, true); }
    if (t === 'expenses') mileageAmount(d, row);
    if (t === 'activities' && 'done' in d) d.done_at = d.done ? nowSql() : '';
    for (const k of REQUIRED[t]) if (k in d && !d[k] && d[k] !== 0) throw bad(`${k.replace(/_/g, ' ')} is required`);
    if (t === 'time_entries' && 'rate' in d && !d.rate) d.rate = rateFor(row.project_id);
    if (t === 'recurring' && d.next_date && d.next_date !== row.next_date) d.start_date = d.next_date;
    if (t === 'recurring' && 'terms_days' in d && d.terms_days === null) d.terms_days = 30;
    const keys = Object.keys(d);
    if (keys.length) db.prepare(`UPDATE ${t} SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(d), row.id);
    if (pts) savePoints('contact', row.id, pts);
    res.json({ ok: true });
  }));
  api.delete('/' + t + '/:id', wrap((req, res) => {
    const row = db.prepare(`SELECT * FROM ${t} WHERE id=?`).get(req.params.id);
    if (!row) throw bad('Not found', 404);
    if (t === 'contacts' && db.prepare('SELECT 1 FROM invoices WHERE contact_id=?').get(row.id)) throw bad('This client has invoices — mark them inactive instead of deleting');
    if (t === 'time_entries' && row.billed_invoice_id) throw bad('This time has been billed — void the invoice first');
    if (t === 'projects' && db.prepare('SELECT 1 FROM invoices WHERE project_id=?').get(row.id)) throw bad('This project has invoices — mark it done instead of deleting');
    db.transaction(() => {
      if (t === 'contacts') { db.prepare('DELETE FROM activities WHERE contact_id=?').run(row.id); db.prepare('DELETE FROM recurring WHERE contact_id=?').run(row.id); for (const p of db.prepare('SELECT id FROM projects WHERE contact_id=?').all(row.id)) { db.prepare('DELETE FROM time_entries WHERE project_id=?').run(p.id); db.prepare('DELETE FROM recurring WHERE project_id=?').run(p.id); db.prepare('DELETE FROM projects WHERE id=?').run(p.id); } }
      if (t === 'projects') { db.prepare('DELETE FROM time_entries WHERE project_id=?').run(row.id); db.prepare('UPDATE recurring SET project_id=NULL WHERE project_id=?').run(row.id); }
      db.prepare(`DELETE FROM ${t} WHERE id=?`).run(row.id);
    })();
    res.json({ ok: true });
  }));
}
function applyCountryDefaults(d) {
  const s = getSettings();
  d.company_id ??= getCompany().id;
  d.country = d.country ? (ISO_COUNTRIES.has(String(d.country).toUpperCase()) ? String(d.country).toUpperCase() : 'other') : '';
  if (d.country === 'GB') { d.currency ??= 'GBP'; d.locale ??= 'en-GB'; }
  else if (d.country === 'US') { d.currency ??= 'USD'; d.locale ??= 'en-US'; }
  else { d.currency ??= s.default_currency; d.locale ??= s.default_locale; }
  d.rate ??= Math.round(+s.default_rate || 0);
}

// name and address are stored in parts AND as one combined text (name, address) that invoices, PDFs and emails keep using
const ADDR_PARTS = ['street', 'address2', 'city', 'region', 'postcode'];
const splitName = n => { n = String(n || '').trim().replace(/\s+/g, ' '); const i = n.lastIndexOf(' '); return i < 0 ? { first_name: n, last_name: '' } : { first_name: n.slice(0, i), last_name: n.slice(i + 1) }; };
// first + last name for any person (a lead, a staff user): send first_name/last_name, or just a full name to be split; the full name is always kept in step
function namePartsOf(d, row = {}, f = 'first_name', l = 'last_name', full = 'name') {
  if (f in d || l in d) {
    d[f] = String(f in d ? d[f] : row[f] || '').trim(); d[l] = String(l in d ? d[l] : row[l] || '').trim();
    d[full] = [d[f], d[l]].filter(Boolean).join(' ');
  } else if (typeof d[full] === 'string' && d[full].trim() && (!row.id || d[full].trim() !== row[full])) { const p = splitName(d[full]); d[f] = p.first_name; d[l] = p.last_name; }
}
const firstOf = o => (o && (o.first_name || String(o.name || '').trim().split(/\s+/)[0])) || 'there';
function composeAddress(d, row = {}) {
  if (!ADDR_PARTS.some(k => k in d)) {                          // old-style callers that only send one address text
    if (typeof d.address === 'string') Object.assign(d, parseAddress(d.address));
    return;
  }
  const g = k => String((k in d ? d[k] : row[k]) || '').trim();
  d.address = [g('street'), g('address2'), [[g('city'), g('region')].filter(Boolean).join(', '), g('postcode')].filter(Boolean).join(' ')].filter(Boolean).join('\n');
}
const { parsePhoneNumberFromString, getCountries } = require('libphonenumber-js/max');
const ISO_COUNTRIES = new Set(getCountries());
const phoneCountry = c => { c = String(c || '').toUpperCase(); if (ISO_COUNTRIES.has(c)) return c; const dc = String(getSettings().default_country || '').toUpperCase(); return ISO_COUNTRIES.has(dc) ? dc : 'US'; };
let COUNTRY_NAMES = null;
function countryCode(text) {                      // "United Kingdom", "UK", "de", "Germany" → GB / GB / DE / DE; anything unrecognised → 'other'
  const t = String(text || '').trim(); if (!t) return '';
  const up = t.toUpperCase(); if (up === 'UK') return 'GB'; if (up === 'USA') return 'US';
  if (/^[A-Z]{2}$/.test(up) && ISO_COUNTRIES.has(up)) return up;
  if (!COUNTRY_NAMES) { const dn = new Intl.DisplayNames(['en'], { type: 'region' }); COUNTRY_NAMES = new Map([...ISO_COUNTRIES].map(c => [String(dn.of(c)).toLowerCase(), c])); [['england', 'GB'], ['scotland', 'GB'], ['wales', 'GB'], ['northern ireland', 'GB'], ['great britain', 'GB'], ['united states of america', 'US'], ['america', 'US'], ['holland', 'NL'], ['uae', 'AE']].forEach(([k, v]) => COUNTRY_NAMES.set(k, v)); }
  return COUNTRY_NAMES.get(t.toLowerCase()) || 'other';
}
let COUNTRY_LIST = null;
function countryList() {                          // United States and United Kingdom first, then A to Z
  if (!COUNTRY_LIST) { const dn = new Intl.DisplayNames(['en'], { type: 'region' }); const rest = [...ISO_COUNTRIES].filter(c => c !== 'US' && c !== 'GB').map(c => [c, String(dn.of(c))]).sort((x, y) => x[1].localeCompare(y[1])); COUNTRY_LIST = [['US', 'United States'], ['GB', 'United Kingdom'], ...rest, ['other', 'Other']]; }
  return COUNTRY_LIST;
}
function fmtPhone(raw, country) {                 // "(415) 555-2671" or "07911 123456" → "+1 415 555 2671" / "+44 7911 123456". Numbers that don't parse are kept as typed.
  raw = String(raw || '').trim(); if (!raw) return '';
  const p = parsePhoneNumberFromString(raw, phoneCountry(country));
  return p && p.isValid() ? p.formatInternational() : raw.replace(/\s+/g, ' ');
}
function contactParts(d, row = {}) {
  if ('phone' in d) d.phone = fmtPhone(d.phone, d.country ?? row.country);
  if ('first_name' in d || 'last_name' in d) {
    d.first_name = String('first_name' in d ? d.first_name : row.first_name || '').trim(); d.last_name = String('last_name' in d ? d.last_name : row.last_name || '').trim();
    d.name = [d.first_name, d.last_name].filter(Boolean).join(' ');
  } else if (typeof d.name === 'string' && d.name.trim() && (!row.id || d.name.trim() !== row.name)) Object.assign(d, splitName(d.name));
  composeAddress(d, row);
}
// a person's organization: pick one, or type a name (an existing organization with that name is reused, else one is created)
function linkOrganization(d, isUpdate) {
  if ('organization_id' in d && d.organization_id) { const o = db.prepare('SELECT name FROM organizations WHERE id=?').get(d.organization_id); if (!o) throw bad('That organization no longer exists'); d.company = o.name; return; }
  if ('organization_id' in d && !d.organization_id) { d.organization_id = null; if (!('company' in d) || isUpdate) d.company = ''; return; }
  if (typeof d.company === 'string' && d.company.trim()) {
    const name = d.company.trim(), o = db.prepare('SELECT id,name FROM organizations WHERE LOWER(name)=LOWER(?)').get(name);
    d.organization_id = o ? o.id : db.prepare('INSERT INTO organizations (name,phone,address,street,address2,city,region,postcode,country,tax_id) VALUES (?,?,?,?,?,?,?,?,?,?)').run(name, d.phone || '', d.address || '', d.street || '', d.address2 || '', d.city || '', d.region || '', d.postcode || '', d.country || '', d.tax_id || '').lastInsertRowid;
    d.company = o ? o.name : name;
  }
}
api.get('/organizations', wrap((req, res) => {
  res.json(db.prepare(`SELECT o.*, (SELECT COUNT(*) FROM contacts WHERE organization_id=o.id) AS people,
    (SELECT COUNT(*) FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE c.organization_id=o.id AND p.status IN ('active','proposed')) AS open_projects,
    (SELECT GROUP_CONCAT(name, ', ') FROM (SELECT name FROM contacts WHERE organization_id=o.id ORDER BY id LIMIT 3)) AS people_names
    FROM organizations o ORDER BY LOWER(o.name)`).all());
}));
api.get('/organizations/:id', wrap((req, res) => {
  const o = db.prepare('SELECT * FROM organizations WHERE id=?').get(req.params.id);
  if (!o) throw bad('Not found', 404);
  const u = authUser(req);
  o.people = db.prepare('SELECT id,name,job_title,email,phone,status,currency,locale FROM contacts WHERE organization_id=? ORDER BY name').all(o.id);
  const ids = o.people.map(p => p.id), ph = ids.map(() => '?').join(',');
  o.projects = ids.length && can(u, 'projects') ? db.prepare(`SELECT p.*, c.name AS contact_name FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.contact_id IN (${ph}) ORDER BY p.id DESC`).all(...ids) : [];
  o.invoices = ids.length && can(u, 'invoices') ? listInvoices(`WHERE i.contact_id IN (${ph})`, ...ids) : [];
  o.points = can(u, 'contacts') ? pointsOf('organization', o.id) : [];
  o.deals = can(u, 'contacts') ? db.prepare(`${DEAL_SQL} WHERE d.organization_id=? ORDER BY d.id DESC`).all(o.id).map(dealOut) : [];
  if (!can(u, 'contacts')) o.notes = '';
  res.json(o);
}));
const ORG_SCHEMA = { name: S.str(200, true), website: S.str(200), phone: S.str(60), address: S.str(1000), street: S.str(300), address2: S.str(300), city: S.str(100), region: S.str(100), postcode: S.str(20), country: v => countryCode(v), tax_id: S.str(60), notes: S.str(10000) };
api.post('/organizations', wrap((req, res) => {
  const d = clean(req.body, ORG_SCHEMA), pts = req.body.points !== undefined ? cleanPoints(req.body.points, d.country) : null; if (!d.name || !d.name.trim()) throw bad('name is required');
  if ('phone' in d) d.phone = fmtPhone(d.phone, d.country);
  composeAddress(d); d.name = d.name.trim(); if (db.prepare('SELECT 1 FROM organizations WHERE LOWER(name)=LOWER(?)').get(d.name)) throw bad('An organization with that name already exists');
  const k = Object.keys(d), id = db.prepare(`INSERT INTO organizations (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...Object.values(d)).lastInsertRowid;
  if (pts) savePoints('organization', id, pts);
  res.json({ id });
}));
api.put('/organizations/:id', wrap((req, res) => {
  const o = db.prepare('SELECT * FROM organizations WHERE id=?').get(req.params.id); if (!o) throw bad('Not found', 404);
  const d = clean(req.body, ORG_SCHEMA), pts = req.body.points !== undefined ? cleanPoints(req.body.points, d.country ?? o.country) : null; composeAddress(d, o);
  if ('phone' in d) d.phone = fmtPhone(d.phone, d.country ?? o.country);
  if ('name' in d) { d.name = (d.name || '').trim(); if (!d.name) throw bad('name is required'); if (db.prepare('SELECT 1 FROM organizations WHERE LOWER(name)=LOWER(?) AND id<>?').get(d.name, o.id)) throw bad('An organization with that name already exists'); }
  db.transaction(() => {
    const k = Object.keys(d); if (k.length) db.prepare(`UPDATE organizations SET ${k.map(x => x + '=?').join(',')} WHERE id=?`).run(...Object.values(d), o.id);
    if (pts) savePoints('organization', o.id, pts);
    if (d.name) db.prepare('UPDATE contacts SET company=? WHERE organization_id=?').run(d.name, o.id);        // everywhere a person shows their company, it follows the rename
  })();
  res.json({ ok: true });
}));
api.delete('/organizations/:id', wrap((req, res) => {
  const o = db.prepare('SELECT * FROM organizations WHERE id=?').get(req.params.id); if (!o) throw bad('Not found', 404);
  if (db.prepare('SELECT 1 FROM contacts WHERE organization_id=?').get(o.id)) throw bad('This organization still has people. Move or delete them first.');
  db.prepare('DELETE FROM organizations WHERE id=?').run(o.id); res.json({ ok: true });
}));
api.get('/contacts', wrap((req, res) => { const co = scope(req); res.json(db.prepare(`SELECT c.*,
  (SELECT COUNT(*) FROM projects WHERE contact_id=c.id AND status IN ('active','proposed')) AS open_projects
  FROM contacts c WHERE (? IS NULL OR c.company_id=?) ORDER BY LOWER(COALESCE(NULLIF(c.company,''),c.name))`).all(co, co)); }));
// ---- duplicates and merging people ----
const digits = v => String(v || '').replace(/\D/g, '');
const normName = v => String(v || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
api.get('/phone/format', wrap((req, res) => {     // used by the forms to tidy a number as soon as it is typed
  const raw = String(req.query.number || '').slice(0, 60), p = raw.trim() ? parsePhoneNumberFromString(raw, phoneCountry(req.query.country)) : null;
  res.json({ value: fmtPhone(raw, req.query.country), valid: !!(p && p.isValid()), type: p && p.isValid() ? (p.getType() || '').toLowerCase() : '', country: p && p.country || '' });
}));
api.get('/duplicates', wrap((req, res) => {
  const co = scope(req);
  const rows = db.prepare(`SELECT c.id,c.name,c.company,c.email,c.phone,c.status,c.company_id,
    (SELECT COUNT(*) FROM invoices WHERE contact_id=c.id) invoices, (SELECT COUNT(*) FROM projects WHERE contact_id=c.id) projects
    FROM contacts c WHERE (? IS NULL OR c.company_id=? OR c.company_id IS NULL) ORDER BY c.id`).all(co, co);
  const keys = new Map();               // union-find so a person matched twice lands in one group
  const parent = new Map(rows.map(r => [r.id, r.id]));
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const why = new Map();
  const link = (k, r, reason) => { if (!k) return; const o = keys.get(k); if (o === undefined) { keys.set(k, r.id); return; } const a = find(o), b = find(r.id); if (a !== b) parent.set(b, a); (why.get(a) || why.set(a, new Set()).get(a)).add(reason); };
  for (const r of rows) {
    link(r.email.trim() && 'e:' + r.email.trim().toLowerCase(), r, 'same email');
    link(digits(r.phone).length >= 7 && 'p:' + digits(r.phone).slice(-9), r, 'same phone');
    link(normName(r.name).includes(' ') && 'n:' + normName(r.name) + '|' + normName(r.company), r, 'same name');
  }
  const groups = new Map();
  for (const r of rows) { const g = find(r.id); (groups.get(g) || groups.set(g, []).get(g)).push(r); }
  const out = [];
  for (const [g, list] of groups) if (list.length > 1) {
    const reasons = new Set(); for (const [k, v] of why) if (find(k) === g) v.forEach(x => reasons.add(x));
    out.push({ reasons: [...reasons], people: list });
  }
  res.json(out);
}));
api.post('/contacts/merge', wrap((req, res) => {
  const keep = Number(req.body.keep_id), ids = [...new Set((req.body.merge_ids || []).map(Number))].filter(x => x && x !== keep);
  if (!keep || !ids.length) throw bad('Pick who to keep and who to merge into them');
  const k = db.prepare('SELECT * FROM contacts WHERE id=?').get(keep); if (!k) throw bad('Not found', 404);
  const tables = db.prepare("SELECT m.name t FROM sqlite_master m WHERE m.type='table' AND m.name<>'contacts' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) WHERE name='contact_id')").all().map(r => r.t);
  db.transaction(() => {
    for (const id of ids) {
      const m = db.prepare('SELECT * FROM contacts WHERE id=?').get(id); if (!m) throw bad('Person ' + id + ' not found', 404);
      for (const t of tables) db.prepare(`UPDATE ${t} SET contact_id=? WHERE contact_id=?`).run(keep, id);
      db.prepare("UPDATE files SET owner_id=? WHERE owner_type='contact' AND owner_id=?").run(keep, id);
      const fill = {};                                                                  // anything the kept record lacks comes from the merged one
      for (const f of ['company', 'email', 'phone', 'address', 'street', 'address2', 'city', 'region', 'postcode', 'tax_id', 'job_title']) if (!String(k[f] || '').trim() && String(m[f] || '').trim()) fill[f] = m[f];
      if (!k.organization_id && m.organization_id) fill.organization_id = m.organization_id;
      if (!k.rate && m.rate) fill.rate = m.rate;
      const tg = S.tags([k.tags, m.tags].filter(Boolean).join(',')); if (tg !== (k.tags || '')) fill.tags = tg;
      try { const kc = JSON.parse(k.custom || '{}'), mc = JSON.parse(m.custom || '{}'), merged = { ...mc, ...kc }; if (JSON.stringify(merged) !== JSON.stringify(kc)) fill.custom = JSON.stringify(merged); } catch { }
      if (m.notes && m.notes.trim()) fill.notes = [k.notes, m.notes].filter(x => x && x.trim()).join('\n\n');
      const cols = Object.keys(fill);
      if (cols.length) { db.prepare(`UPDATE contacts SET ${cols.map(c => c + '=?').join(',')} WHERE id=?`).run(...cols.map(c => fill[c]), keep); Object.assign(k, fill); }
      // keep the other address as an extra point so nothing is lost
      for (const [kind, v] of [['email', m.email], ['phone', m.phone]]) if (v && v.trim() && v.trim().toLowerCase() !== String(k[kind] || '').trim().toLowerCase() && !db.prepare('SELECT 1 FROM contact_points WHERE contact_id=? AND kind=? AND lower(value)=lower(?)').get(keep, kind, v.trim())) db.prepare('INSERT INTO contact_points (contact_id,kind,label,value) VALUES (?,?,?,?)').run(keep, kind, 'merged', v.trim());
      db.prepare('DELETE FROM contacts WHERE id=?').run(id);
      audit('contact.merge', { user: req.user, detail: `kept #${keep}, merged ${m.name} (#${id})`, ip: req.ip });
    }
  })();
  res.json({ ok: true, id: keep });
}));
// ---------- vCard (.vcf): send a contact to someone, or import into Apple / Google / Outlook contacts ----------
const vEsc = v => String(v ?? '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
const vFold = line => { const out = []; let cur = ''; for (const ch of line) { if (Buffer.byteLength(cur + ch) > 74) { out.push(cur); cur = ' ' + ch; } else cur += ch; } out.push(cur); return out.join('\r\n'); };
function vcardOf(c, pts = pointsOf('contact', c.id), uid = 'crm-contact-') {
  const org = c.organization_id ? db.prepare('SELECT name FROM organizations WHERE id=?').get(c.organization_id) : null;
  const first = c.first_name || '', last = c.last_name || (first ? '' : c.name || '');
  const L = ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}${c.id}`, `FN:${vEsc(c.name)}`, `N:${vEsc(last)};${vEsc(first)};;;`];
  const orgName = (org && org.name) || c.company; if (orgName) L.push(`ORG:${vEsc(orgName)}`);
  if (c.job_title) L.push(`TITLE:${vEsc(c.job_title)}`);
  const type = (kind, label) => { const l = String(label || '').toLowerCase(), t = [kind === 'email' ? 'INTERNET' : null, /home/.test(l) ? 'HOME' : /work|office|accounts|assistant/.test(l) || !l ? 'WORK' : null, kind === 'phone' && /mobile|cell/.test(l) ? 'CELL' : null].filter(Boolean); return t.length ? ';TYPE=' + t.join(',') : ''; };
  const seen = new Set();
  const add = (kind, value, label) => { const v = String(value || '').trim(); if (!v || seen.has(kind + v.toLowerCase())) return; seen.add(kind + v.toLowerCase()); L.push(`${kind === 'email' ? 'EMAIL' : 'TEL'}${type(kind, label)}${label && !/^(work|home|mobile|cell)$/i.test(label) ? `;X-LABEL=${vEsc(label)}` : ''}:${kind === 'email' ? v : vEsc(v)}`); };
  add('email', c.email, 'Work'); add('phone', c.phone, 'Work'); for (const x of pts) add(x.kind, x.value, x.label);
  const street = [c.street, c.address2].filter(Boolean).join(', ');
  if (street || c.city || c.region || c.postcode) L.push(`ADR;TYPE=WORK:;;${vEsc(street)};${vEsc(c.city)};${vEsc(c.region)};${vEsc(c.postcode)};${vEsc(c.country && c.country !== 'other' ? c.country : '')}`);
  else if (c.address) L.push(`ADR;TYPE=WORK:;;${vEsc(String(c.address).replace(/\r?\n/g, ', '))};;;;`);
  if (c.notes) L.push(`NOTE:${vEsc(c.notes)}`);
  L.push('END:VCARD'); return L.map(vFold).join('\r\n');
}
const vcardFile = (res, name, cards) => { res.set({ 'Content-Type': 'text/vcard; charset=utf-8', 'Content-Disposition': `attachment; filename="${name.replace(/[^\w.-]+/g, '_')}.vcf"` }); res.send(cards.map(c => vcardOf(c)).join('\r\n') + '\r\n'); };
function vcardOfOrg(o) {          // an organization as a company card (shows as a company in Apple / Google contacts)
  const L = ['BEGIN:VCARD', 'VERSION:3.0', `UID:crm-organization-${o.id}`, `FN:${vEsc(o.name)}`, `N:;;;;`, `ORG:${vEsc(o.name)}`, 'X-ABShowAs:COMPANY'];
  const seen = new Set(), add = (kind, value, label) => { const v = String(value || '').trim(); if (!v || seen.has(kind + v.toLowerCase())) return; seen.add(kind + v.toLowerCase()); const l = String(label || '').toLowerCase(); L.push(`${kind === 'email' ? 'EMAIL;TYPE=INTERNET' : 'TEL;TYPE=WORK'}${label && !/^(work|home|mobile|cell)$/i.test(label) ? `;X-LABEL=${vEsc(label)}` : ''}:${kind === 'email' ? v : vEsc(v)}`); };
  add('phone', o.phone, 'Work'); for (const x of pointsOf('organization', o.id)) add(x.kind, x.value, x.label);
  const street = [o.street, o.address2].filter(Boolean).join(', ');
  if (street || o.city || o.region || o.postcode) L.push(`ADR;TYPE=WORK:;;${vEsc(street)};${vEsc(o.city)};${vEsc(o.region)};${vEsc(o.postcode)};${vEsc(o.country && o.country !== 'other' ? o.country : '')}`);
  else if (o.address) L.push(`ADR;TYPE=WORK:;;${vEsc(String(o.address).replace(/\r?\n/g, ', '))};;;;`);
  if (o.website) L.push(`URL:${vEsc(o.website)}`);
  if (o.notes) L.push(`NOTE:${vEsc(o.notes)}`);
  L.push('END:VCARD'); return L.map(vFold).join('\r\n');
}
api.get('/organizations/:id/vcard.vcf', wrap((req, res) => { const o = db.prepare('SELECT * FROM organizations WHERE id=?').get(req.params.id); if (!o) throw bad('Not found', 404); res.set({ 'Content-Type': 'text/vcard; charset=utf-8', 'Content-Disposition': `attachment; filename="${o.name.replace(/[^\w.-]+/g, '_')}.vcf"` }); res.send(vcardOfOrg(o) + '\r\n'); }));
api.post('/organizations/:id/vcard/email', wrap(async (req, res) => {
  const o = db.prepare('SELECT * FROM organizations WHERE id=?').get(req.params.id); if (!o) throw bad('Not found', 404);
  const co = getCompany(db.prepare('SELECT company_id FROM contacts WHERE organization_id=? AND company_id IS NOT NULL LIMIT 1').get(o.id)?.company_id);
  if (!mailOk(co.id)) throw bad('Email is not connected yet for this company. Connect it under Settings → Email & payments.');
  const to = parseRecipients(req.body.to), note = String(req.body.message || '').slice(0, 2000).trim(), subject = `Contact details: ${o.name}`;
  const text = `${note ? note + '\n\n' : ''}The contact card for ${o.name} is attached. Open it to add them to your address book.\n\n${co.name}`;
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to, subject, text, attachments: [{ filename: `${o.name.replace(/[^\w.-]+/g, '_')}.vcf`, content: vcardOfOrg(o), contentType: 'text/vcard; charset=utf-8' }] }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  logSentEmail({ to, subject, text, attach: `${o.name}.vcf` }); res.json({ ok: true });
}));
api.get('/contacts/vcards.vcf', wrap((req, res) => {          // everything in the list the person is looking at (same status filter as the list)
  const co = scope(req), st = String(req.query.status || '');
  const rows = db.prepare(`SELECT * FROM contacts WHERE (? IS NULL OR company_id=?) AND (?='' OR status=?) ORDER BY name`).all(co, co, st, st);
  vcardFile(res, 'contacts', rows);
}));
api.get('/contacts/:id/vcard.vcf', wrap((req, res) => { const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id); if (!c) throw bad('Not found', 404); vcardFile(res, c.name, [c]); }));
api.post('/contacts/:id/vcard/email', wrap(async (req, res) => {
  const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id); if (!c) throw bad('Not found', 404);
  const co = getCompany(c.company_id);
  if (!mailOk(co.id)) throw bad('Email is not connected yet for this company. Connect it under Settings → Email & payments.');
  const to = parseRecipients(req.body.to), note = String(req.body.message || '').slice(0, 2000).trim(), subject = `Contact details: ${c.name}`;
  const text = `${note ? note + '\n\n' : ''}The contact card for ${c.name} is attached. Open it to add them to your address book.\n\n${co.name}`;
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to, subject, text, attachments: [{ filename: `${c.name.replace(/[^\w.-]+/g, '_')}.vcf`, content: vcardOf(c), contentType: 'text/vcard; charset=utf-8' }] }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  logSentEmail({ contact_id: c.id, to, subject, text, attach: `${c.name}.vcf` }); res.json({ ok: true });
}));
api.get('/contacts/:id', wrap((req, res) => {
  const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id);
  if (!c) throw bad('Not found', 404);
  const u = authUser(req);                    // this endpoint bundles several areas: include only what the viewer is allowed to see
  c.projects = can(u, 'projects') ? db.prepare('SELECT * FROM projects WHERE contact_id=? ORDER BY id DESC').all(c.id) : [];
  c.activities = can(u, 'contacts') ? notesFor('a.contact_id=? OR a.deal_id IN (SELECT id FROM deals WHERE contact_id=?)', c.id, c.id) : [];
  c.points = can(u, 'contacts') ? pointsOf('contact', c.id) : [];
  c.deals = can(u, 'contacts') ? db.prepare(`${DEAL_SQL} WHERE d.contact_id=? ORDER BY d.id DESC`).all(c.id).map(dealOut) : [];
  c.invoices = can(u, 'invoices') ? listInvoices('WHERE i.contact_id=?', c.id) : [];
  c.recurring = can(u, 'recurring') ? db.prepare('SELECT * FROM recurring WHERE contact_id=?').all(c.id) : [];
  if (!can(u, 'contacts')) { c.notes = ''; }
  res.json(c);
}));
api.get('/projects', wrap((req, res) => { const co = scope(req); res.json(db.prepare(`SELECT p.*, c.name AS contact_name, c.company AS contact_company, c.currency AS currency, c.locale AS locale,
  COALESCE((SELECT SUM(hours) FROM time_entries WHERE project_id=p.id),0) AS hours,
  COALESCE((SELECT SUM(hours) FROM time_entries WHERE project_id=p.id AND billed_invoice_id IS NULL),0) AS unbilled_hours
  FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE (? IS NULL OR c.company_id=?) ORDER BY p.id DESC`).all(co, co)); }));
api.get('/projects/:id', wrap((req, res) => {
  const p = db.prepare(`SELECT p.*, c.name AS contact_name, c.company AS contact_company, c.currency AS currency, c.locale AS locale FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.id=?`).get(req.params.id);
  if (!p) throw bad('Not found', 404);
  const u = authUser(req);
  p.time = can(u, 'time') ? db.prepare('SELECT * FROM time_entries WHERE project_id=? ORDER BY date DESC, id DESC').all(p.id) : [];
  p.invoices = can(u, 'invoices') ? listInvoices('WHERE i.project_id=?', p.id) : [];
  res.json(p);
}));
api.get('/time', wrap((req, res) => { const co = scope(req); res.json(db.prepare(`SELECT t.*, p.name AS project_name, c.name AS contact_name, c.company AS contact_company
  FROM time_entries t JOIN projects p ON p.id=t.project_id JOIN contacts c ON c.id=p.contact_id WHERE (? IS NULL OR c.company_id=?) ORDER BY t.date DESC, t.id DESC LIMIT 500`).all(co, co)); }));

api.get('/recurring', wrap((req, res) => { const co = scope(req); res.json(db.prepare(`SELECT r.*, c.name AS contact_name, c.company AS contact_company, c.currency, c.locale FROM recurring r JOIN contacts c ON c.id=r.contact_id WHERE (? IS NULL OR c.company_id=?) ORDER BY r.next_date`).all(co, co)); }));

// bill unbilled time on a project
api.post('/projects/:id/bill-time', wrap((req, res) => {
  const p = db.prepare('SELECT p.*, c.currency FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.id=?').get(req.params.id);
  if (!p) throw bad('Not found', 404);
  const entries = db.prepare('SELECT * FROM time_entries WHERE project_id=? AND billed_invoice_id IS NULL ORDER BY date').all(p.id);
  if (!entries.length) throw bad('No unbilled time');
  const items = entries.map(e => ({ description: `${e.date} — ${e.description || p.name}`, qty: e.hours, unit_price: e.rate || rateFor(p.id), time_entry_ids: [e.id] }));
  res.json({ id: createInvoice({ contact_id: p.contact_id, project_id: p.id, items, notes: '' }) });
}));

// ---------- recurring ----------
let recurringBusy = false;
const STEP = { monthly: 1, quarterly: 3, yearly: 12 };
function nextOccurrence(r) {                // anchored to the original start date so Jan 31 → Feb 28 → Mar 31 (no drift)
  const step = STEP[r.interval] || 1, start = r.start_date || r.next_date;
  const [y1, m1] = start.split('-').map(Number), [y2, m2] = r.cur.split('-').map(Number);
  let k = Math.max(0, Math.floor(((y2 - y1) * 12 + (m2 - m1)) / step));
  while (addMonths(start, k * step) <= r.cur) k++;
  return addMonths(start, k * step);
}
async function runRecurring() {
  if (recurringBusy) return 0;
  recurringBusy = true;
  let made = 0;
  try {
    const todayStr = today();
    for (const r of db.prepare('SELECT * FROM recurring WHERE active=1 AND next_date<=?').all(todayStr)) {
      const dates = []; let cur = r.next_date;
      while (cur <= todayStr && dates.length < 600) { dates.push(cur); cur = nextOccurrence({ ...r, cur }); }
      const create = dates.slice(-3);                 // after a long outage only the most recent invoices are created
      const ids = db.transaction(() => {
        const out = create.map(d => createInvoice({ contact_id: r.contact_id, project_id: r.project_id, issue_date: d, due_date: addDays(d, r.terms_days ?? 30),
          status: r.auto_send ? 'sent' : 'draft', recurring_id: r.id, items: [{ description: r.description, qty: 1, unit_price: r.amount }] }));
        db.prepare('UPDATE recurring SET next_date=? WHERE id=?').run(cur, r.id);
        return out;
      })();
      made += ids.length;
      if (dates.length > create.length) console.warn(`recurring #${r.id}: skipped ${dates.length - create.length} old invoices after downtime`);
      if (r.auto_send) for (const id of ids) {          // "send automatically" really emails the invoice
        const inv = getInvoiceBy('id', id), to = db.prepare('SELECT email FROM contacts WHERE id=?').get(inv.contact_id).email;
        if (mailOk(inv.company_id) && to && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { try { await sendInvoiceEmail(inv, { to: [to] }); } catch (e) { logEvent(id, 'warning', 'Auto-send email failed: ' + e.message); } }
        else logEvent(id, 'warning', 'Marked as sent but not emailed (email is not configured, or the client has no email address)');
      }
    }
  } finally { recurringBusy = false; }
  return made;
}
api.post('/recurring/run', wrap(async (req, res) => res.json({ created: await runRecurring() })));

// ---------- notes, follow-ups, extra emails/phones ----------
const POINT_KINDS = ['email', 'phone'];
function cleanPoints(list, country) {                       // validate first, save after: a bad entry must not leave a half-saved record
  if (!Array.isArray(list)) throw bad('Extra emails and phone numbers must be a list');
  if (list.length > 20) throw bad('Too many extra emails and phone numbers (max 20)');
  return list.map(p => {
    const kind = POINT_KINDS.includes(p?.kind) ? p.kind : null;
    if (!kind) throw bad('Each extra entry must be an email or a phone number');
    const value = S.str(200)(p.value), label = S.str(30)(p.label);
    if (!value) return null;
    if (kind === 'email') S.email(value);
    return { kind, label, value: kind === 'phone' ? fmtPhone(value, country) : value };
  }).filter(Boolean);
}
function savePoints(owner, id, rows) {            // owner is 'contact' or 'organization' (never user input)
  db.prepare(`DELETE FROM contact_points WHERE ${owner}_id=?`).run(id);
  rows.forEach((r, i) => db.prepare(`INSERT INTO contact_points (${owner}_id,kind,label,value,sort) VALUES (?,?,?,?,?)`).run(id, r.kind, r.label, r.value, i));
}
const pointsOf = (owner, id) => db.prepare(`SELECT kind,label,value FROM contact_points WHERE ${owner}_id=? ORDER BY sort,id`).all(id);

const nowSql = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const NOTE_SQL = `SELECT a.*, c.name AS contact_name, c.company AS contact_company, p.name AS project_name, o.name AS org_name, d.title AS deal_title
  FROM activities a LEFT JOIN contacts c ON c.id=a.contact_id LEFT JOIN projects p ON p.id=a.project_id LEFT JOIN organizations o ON o.id=a.organization_id LEFT JOIN deals d ON d.id=a.deal_id`;
const noteHref = a => a.deal_id ? `#/deal/${a.deal_id}` : a.project_id ? `#/project/${a.project_id}` : a.contact_id ? `#/contact/${a.contact_id}` : a.organization_id ? `#/organization/${a.organization_id}` : '';
const noteAbout = a => a.deal_id ? (a.deal_title || 'Lead') : a.project_id ? (a.project_name || 'Project') : a.contact_id ? (a.contact_company ? `${a.contact_name} (${a.contact_company})` : a.contact_name) : (a.org_name || '');
const noteOut = a => ({ ...a, href: noteHref(a), about: noteAbout(a) });
const notesFor = (where, ...args) => db.prepare(`${NOTE_SQL} WHERE ${where} ORDER BY a.pinned DESC, a.date DESC, a.id DESC LIMIT 500`).all(...args).map(noteOut);
api.get('/activities', wrap((req, res) => {
  const q = req.query, id = +(q.contact_id || q.organization_id || q.project_id || q.deal_id);
  if (!id) throw bad('Say which person, organization, project or lead the notes are for');
  if (q.contact_id) return res.json(notesFor('a.contact_id=? OR a.deal_id IN (SELECT id FROM deals WHERE contact_id=?)', id, id));
  if (q.organization_id) return res.json(notesFor('a.organization_id=? OR a.contact_id IN (SELECT id FROM contacts WHERE organization_id=?) OR a.deal_id IN (SELECT id FROM deals WHERE organization_id=?)', id, id, id));
  if (q.project_id) return res.json(notesFor('a.project_id=?', id));
  res.json(notesFor('a.deal_id=?', id));
}));
// every email the CRM has sent, newest first, across all people and leads
api.get('/emails', wrap((req, res) => {
  const co = scope(req), q = clampStr(req.query.q).toLowerCase(), cid = +req.query.contact_id || 0, did = +req.query.deal_id || 0;
  let rows = db.prepare(`SELECT a.id, a.date, a.text, a.by, a.contact_id, a.deal_id, c.name AS contact_name, c.company AS contact_company, c.company_id AS cco,
      d.lead_name, d.lead_company, d.contact_id AS deal_contact
    FROM activities a LEFT JOIN contacts c ON c.id=a.contact_id LEFT JOIN deals d ON d.id=a.deal_id
    WHERE a.type='email' AND (?=0 OR a.contact_id=? OR d.contact_id=?) AND (?=0 OR a.deal_id=?) ORDER BY a.date DESC, a.id DESC LIMIT 2000`).all(cid, cid, cid, did, did);
  if (co) rows = rows.filter(r => !r.cco || r.cco === co);
  const out = rows.map(r => {
    const m = String(r.text).match(/^To: (.*)\nSubject: (.*?)(?:\nAttached: (.*?))?\n\n([\s\S]*)$/);
    return { id: r.id, date: r.date, by: r.by, to: m ? m[1] : '', subject: m ? m[2] : '(email)', attached: m && m[3] || '', body: m ? m[4] : r.text,
      contact_id: r.contact_id, deal_id: r.deal_id, who: r.contact_name || r.lead_name || '', org: r.contact_company || r.lead_company || '' };
  }).filter(r => !q || [r.to, r.subject, r.body, r.who, r.org, r.attached].some(v => String(v || '').toLowerCase().includes(q)));
  res.json(out.slice(0, 300));
}));
function taskRows(co, f, limit = 300) {
  const t = today();
  const where = f === 'done' ? "a.done=1 AND a.type<>'system'" : "a.done=0 AND a.type<>'system' AND (a.due_date<>'' OR a.type='task')";
  const rows = db.prepare(`${NOTE_SQL} LEFT JOIN contacts pc ON pc.id=p.contact_id WHERE ${where} AND (? IS NULL OR COALESCE(c.company_id, pc.company_id, d.company_id) IS NULL OR COALESCE(c.company_id, pc.company_id, d.company_id)=?)
    ORDER BY ${f === 'done' ? 'a.done_at DESC, a.id DESC' : "(a.due_date='') , a.due_date, a.id"} LIMIT ?`).all(co, co, limit).map(noteOut);
  for (const r of rows) r.bucket = !r.due_date ? 'nodate' : r.due_date < t ? 'overdue' : r.due_date === t ? 'today' : r.due_date <= addDays(t, 7) ? 'week' : 'later';
  return f === 'soon' ? rows.filter(r => ['overdue', 'today', 'week'].includes(r.bucket)) : rows;
}
api.get('/tasks', wrap((req, res) => res.json({ today: today(), rows: taskRows(scope(req), req.query.f === 'done' ? 'done' : 'open') })));
// small counts for the sidebar badges: follow-ups due or late, and overdue invoices (only for areas this person can see)
api.get('/nav/badges', wrap((req, res) => {
  const u = authUser(req), out = {};
  if (can(u, 'contacts')) out.tasks = taskRows(scope(req), 'open').filter(r => r.bucket === 'overdue' || r.bucket === 'today').length;
  if (can(u, 'invoices')) out.overdue = invScoped(req).filter(i => i.display_status === 'overdue').length;
  res.json(out);
}));

// ---------- leads & deals ----------
const STAGES = ['new', 'contacted', 'meeting', 'proposal', 'won', 'lost'], OPEN_STAGES = STAGES.slice(0, 4);
const STAGE_LABEL = { new: 'New', contacted: 'Contacted', meeting: 'Meeting', proposal: 'Proposal', won: 'Won', lost: 'Lost' };
const STAGE_PROB = { new: 0.1, contacted: 0.2, meeting: 0.4, proposal: 0.6 };      // rough odds, only used for the weighted forecast
const DEAL_SCHEMA = { title: S.str(200), stage: S.enm(...STAGES), contact_id: S.fk('contacts', true), organization_id: S.fk('organizations', true),
  lead_name: S.str(200), lead_first_name: S.str(100), lead_last_name: S.str(100), lead_email: S.email, lead_phone: S.str(60), lead_company: S.str(200), value: S.int(0, 1e12), currency: S.enm(...CURRENCIES),
  source: S.str(60), expected_close: S.date(true), next_step: S.str(300), next_step_date: S.date(true), lost_reason: S.str(200), notes: S.str(10000), company_id: S.fk('companies', true), tags: S.tags, custom: S.custom };
const DEAL_SQL = `SELECT d.*, c.name AS contact_name, c.first_name AS contact_first, c.last_name AS contact_last, c.email AS contact_email, o.name AS org_name, q.number AS quote_number, q.status AS quote_status, p.name AS project_name
  FROM deals d LEFT JOIN contacts c ON c.id=d.contact_id LEFT JOIN organizations o ON o.id=d.organization_id LEFT JOIN quotes q ON q.id=d.quote_id LEFT JOIN projects p ON p.id=d.project_id`;
const dealOut = d => { const open = OPEN_STAGES.includes(d.stage), t = today(); return { ...d, open, who: d.contact_name || d.lead_name || '', first_name: d.contact_first || d.lead_first_name || String(d.contact_name || d.lead_name || '').trim().split(/\s+/)[0] || '', last_name: d.contact_first || d.contact_last ? d.contact_last || '' : d.lead_last_name || '', org: d.org_name || d.lead_company || '', email: d.contact_email || d.lead_email || '',
  days_in_stage: Math.max(0, Math.floor((Date.parse(t) - Date.parse(String(d.stage_at || d.created_at || t).slice(0, 10))) / 864e5)),
  overdue: open && !!d.next_step_date && d.next_step_date < t, no_next: open && !d.next_step && !d.next_step_date }; };
const dealScope = '(? IS NULL OR d.company_id IS NULL OR d.company_id=?)';
const sysNote = (dealId, text) => db.prepare("INSERT INTO activities (deal_id,type,text,date,by) VALUES (?,'system',?,?,?)").run(dealId, text, today(), actor.getStore()?.name || '');
function dealPos(stage, beforeId, selfId) {
  const rows = db.prepare('SELECT id,pos FROM deals WHERE stage=? AND id<>? ORDER BY pos,id').all(stage, selfId || 0);
  const i = beforeId ? rows.findIndex(r => r.id === +beforeId) : -1;
  if (i >= 0) return ((i > 0 ? rows[i - 1].pos : rows[i].pos - 2) + rows[i].pos) / 2;
  return rows.length ? rows[rows.length - 1].pos + 1 : 1;
}
function insertRow(table, d) { const k = Object.keys(d); return db.prepare(`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...Object.values(d)).lastInsertRowid; }
function ensureContact(deal, status = 'lead') {       // a lead becomes a real person (and organization) the first time it is needed; an existing person with the same email is reused
  let cid = deal.contact_id && db.prepare('SELECT id FROM contacts WHERE id=?').get(deal.contact_id)?.id;
  let made = false;
  if (!cid) {
    const email = String(deal.lead_email || '').trim().toLowerCase(), ex = email && db.prepare('SELECT id FROM contacts WHERE LOWER(email)=?').get(email);
    if (ex) cid = ex.id;
    else {
      const name = String([deal.lead_first_name, deal.lead_last_name].filter(Boolean).join(' ') || deal.lead_name || deal.lead_company || deal.title || 'Unnamed lead').trim();
      const d = { name, company: deal.lead_company || '', email: deal.lead_email || '', phone: deal.lead_phone || '', status, company_id: deal.company_id || getCompany().id, currency: deal.currency, tags: deal.tags || '', custom: deal.custom || '{}' };
      if (deal.lead_first_name || deal.lead_last_name) Object.assign(d, { first_name: deal.lead_first_name || '', last_name: deal.lead_last_name || '' });
      else if (deal.lead_name) Object.assign(d, splitName(name));
      contactParts(d); applyCountryDefaults(d); linkOrganization(d);
      cid = insertRow('contacts', d); made = true;
      const dp = pointsOf('deal', deal.id); if (dp.length) savePoints('contact', cid, dp);          // extra emails and phones come along
    }
  }
  const c = db.prepare('SELECT organization_id FROM contacts WHERE id=?').get(cid);
  db.prepare('UPDATE deals SET contact_id=?, organization_id=COALESCE(?, organization_id) WHERE id=?').run(cid, c.organization_id, deal.id);
  if (made) sysNote(deal.id, 'Added to your contacts');
  return { contact_id: cid, organization_id: c.organization_id };
}
function moveDeal(row, stage, opts = {}) {
  if (!STAGES.includes(stage)) throw bad('Unknown stage');
  const changed = stage !== row.stage, closed = !OPEN_STAGES.includes(stage), sets = { updated_at: nowSql() };
  if (changed || opts.before_id) { sets.stage = stage; sets.pos = dealPos(stage, opts.before_id, row.id); }
  if (changed) { sets.stage_at = nowSql(); sets.closed_at = closed ? nowSql() : ''; }
  const reason = stage === 'lost' ? S.str(200)(opts.lost_reason ?? (changed ? '' : row.lost_reason)) : '';
  if (changed || stage === 'lost') sets.lost_reason = reason;
  db.transaction(() => {
    db.prepare(`UPDATE deals SET ${Object.keys(sets).map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(sets), row.id);
    if (!changed) return;
    sysNote(row.id, `Moved from ${STAGE_LABEL[row.stage]} to ${STAGE_LABEL[stage]}${reason ? ' — ' + reason : ''}`);
    if (stage === 'won') { const r = ensureContact({ ...row, stage }); db.prepare("UPDATE contacts SET status='client' WHERE id=? AND status='lead'").run(r.contact_id); }
  })();
}
const dealById = id => { const d = db.prepare(`${DEAL_SQL} WHERE d.id=?`).get(id); if (!d) throw bad('Not found', 404); return d; };
api.get('/deals/badge', wrap((req, res) => res.json({ new: db.prepare(`SELECT COUNT(*) n FROM deals d WHERE d.seen=0 AND d.stage='new' AND ${dealScope}`).get(scope(req), scope(req)).n })));
api.get('/deals', wrap((req, res) => {
  const co = scope(req), like = `%${String(req.query.q || '').trim().replace(/[%_]/g, '')}%`, st = STAGES.includes(req.query.stage) ? req.query.stage : null;
  res.json(db.prepare(`${DEAL_SQL} WHERE ${dealScope} AND (? IS NULL OR d.stage=?) AND (?='%%' OR d.title LIKE ? OR d.lead_name LIKE ? OR d.lead_company LIKE ? OR d.lead_email LIKE ? OR c.name LIKE ? OR o.name LIKE ?) ORDER BY d.pos, d.id LIMIT 2000`)
    .all(co, co, st, st, like, like, like, like, like, like, like).map(dealOut));
}));
api.get('/deals/:id', wrap((req, res) => {
  const d = dealById(req.params.id);
  if (!d.seen) db.prepare('UPDATE deals SET seen=1 WHERE id=?').run(d.id);
  const out = dealOut(d); out.activities = notesFor('a.deal_id=?', d.id);
  out.points = d.contact_id ? pointsOf('contact', d.contact_id) : pointsOf('deal', d.id);
  res.json(out);
}));
const checkDealLinks = d => {
  if (d.contact_id && d.organization_id) { const c = db.prepare('SELECT organization_id FROM contacts WHERE id=?').get(d.contact_id); if (c.organization_id && c.organization_id !== d.organization_id) d.organization_id = c.organization_id; }
};
function createDeal(body, co) {
  const d = clean(body, DEAL_SCHEMA), stage = d.stage || 'new';
  if ('lead_phone' in d) d.lead_phone = fmtPhone(d.lead_phone);
  delete d.stage;
  if (d.contact_id) {
    const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(d.contact_id);
    if (!d.lead_name && !d.lead_first_name && !d.lead_last_name) { d.lead_first_name = c.first_name || ''; d.lead_last_name = c.last_name || ''; d.lead_name = c.name; }
    d.lead_email ||= c.email; d.lead_phone ||= c.phone; d.lead_company ||= c.company; d.organization_id ??= c.organization_id; d.currency ??= c.currency;
  }
  namePartsOf(d, {}, 'lead_first_name', 'lead_last_name', 'lead_name');
  checkDealLinks(d);
  const who = d.lead_company || d.lead_name || '';
  if (!(d.title || '').trim()) { if (!who) throw bad('Give the lead a name, a company or a title'); d.title = who.slice(0, 200); }
  d.title = d.title.trim();
  d.currency ??= getSettings().base_currency; d.company_id ??= co || getCompany().id;
  Object.assign(d, { pos: dealPos(stage, null, 0), stage, seen: 1, closed_at: OPEN_STAGES.includes(stage) ? '' : nowSql() });
  const first = String(body.note || '').trim().slice(0, 10000);
  const id = db.transaction(() => {
    const id = insertRow('deals', d);
    if (!d.contact_id && body.points !== undefined) savePoints('deal', id, cleanPoints(body.points));
    sysNote(id, `Lead added${d.source ? ' (' + d.source + ')' : ''}`);
    if (first) db.prepare("INSERT INTO activities (deal_id,type,text,date,by) VALUES (?,'note',?,?,?)").run(id, first, today(), actor.getStore()?.name || '');
    if (stage === 'won') { const r = ensureContact({ ...d, id }); db.prepare("UPDATE contacts SET status='client' WHERE id=? AND status='lead'").run(r.contact_id); }
    return id;
  })();
  return id;
}
api.post('/deals', wrap((req, res) => res.json({ id: createDeal(req.body, scope(req)) })));
api.put('/deals/:id', wrap((req, res) => {
  const row = dealById(req.params.id), d = clean(req.body, DEAL_SCHEMA), stage = d.stage;
  if ('lead_phone' in d) d.lead_phone = fmtPhone(d.lead_phone);
  delete d.stage;
  if ('title' in d) { d.title = (d.title || '').trim(); if (!d.title) throw bad('A lead needs a title'); }
  checkDealLinks({ ...row, ...d, ...(d.contact_id ? {} : {}) });
  if (d.contact_id && !('organization_id' in d)) d.organization_id = db.prepare('SELECT organization_id FROM contacts WHERE id=?').get(d.contact_id).organization_id;
  namePartsOf(d, row, 'lead_first_name', 'lead_last_name', 'lead_name');
  d.updated_at = nowSql();
  db.transaction(() => {
    const k = Object.keys(d); db.prepare(`UPDATE deals SET ${k.map(x => x + '=?').join(',')} WHERE id=?`).run(...Object.values(d), row.id);
    if (!row.contact_id && req.body.points !== undefined) savePoints('deal', row.id, cleanPoints(req.body.points));
    if (stage && stage !== row.stage) moveDeal({ ...row, ...d }, stage, { lost_reason: d.lost_reason });
  })();
  res.json({ ok: true });
}));
const dealCard = id => {          // a lead that is already a person shares that person's card; otherwise the lead's own details
  const d = dealById(id); if (d.contact_id) { const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(d.contact_id); return { name: c.name, card: vcardOf(c), co: c.company_id, id: c.id }; }
  const name = [d.lead_first_name, d.lead_last_name].filter(Boolean).join(' ') || d.lead_name || d.lead_company || d.title;
  return { name, co: d.company_id, card: vcardOf({ id: d.id, name, first_name: d.lead_first_name, last_name: d.lead_last_name, company: d.lead_company, email: d.lead_email, phone: d.lead_phone, notes: d.notes }, pointsOf('deal', d.id), 'crm-lead-') };
};
api.get('/deals/:id/vcard.vcf', wrap((req, res) => { const x = dealCard(req.params.id); res.set({ 'Content-Type': 'text/vcard; charset=utf-8', 'Content-Disposition': `attachment; filename="${x.name.replace(/[^\w.-]+/g, '_')}.vcf"` }); res.send(x.card + '\r\n'); }));
api.post('/deals/:id/vcard/email', wrap(async (req, res) => {
  const x = dealCard(req.params.id), co = getCompany(x.co);
  if (!mailOk(co.id)) throw bad('Email is not connected yet for this company. Connect it under Settings → Email & payments.');
  const to = parseRecipients(req.body.to), note = String(req.body.message || '').slice(0, 2000).trim(), subject = `Contact details: ${x.name}`;
  const text = `${note ? note + '\n\n' : ''}The contact card for ${x.name} is attached. Open it to add them to your address book.\n\n${co.name}`;
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to, subject, text, attachments: [{ filename: `${x.name.replace(/[^\w.-]+/g, '_')}.vcf`, content: x.card, contentType: 'text/vcard; charset=utf-8' }] }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  logSentEmail({ contact_id: x.id || null, deal_id: x.id ? null : +req.params.id, to, subject, text, attach: `${x.name}.vcf` }); res.json({ ok: true });
}));
api.post('/deals/:id/stage', wrap((req, res) => { moveDeal(dealById(req.params.id), String(req.body.stage), { lost_reason: req.body.lost_reason, before_id: req.body.before_id }); res.json({ ok: true }); }));
api.post('/deals/:id/convert', wrap((req, res) => res.json(ensureContact(dealById(req.params.id)))));
api.post('/deals/:id/project', wrap((req, res) => {
  const row = dealById(req.params.id);
  if (row.project_id) return res.json({ id: row.project_id });
  const out = db.transaction(() => {
    const r = ensureContact(row), c = db.prepare('SELECT rate FROM contacts WHERE id=?').get(r.contact_id);
    const pid = insertRow('projects', { contact_id: r.contact_id, name: row.title.slice(0, 200), status: 'active', rate: c.rate || 0, budget: row.value || 0, notes: '' });
    db.prepare('UPDATE deals SET project_id=? WHERE id=?').run(pid, row.id);
    sysNote(row.id, 'Project started');
    if (OPEN_STAGES.includes(row.stage)) moveDeal({ ...row, contact_id: r.contact_id }, 'won');
    return pid;
  })();
  res.json({ id: out });
}));
api.delete('/deals/:id', wrap((req, res) => {
  const row = dealById(req.params.id);
  db.transaction(() => { db.prepare('DELETE FROM activities WHERE deal_id=?').run(row.id); db.prepare('DELETE FROM deals WHERE id=?').run(row.id); })();
  res.json({ ok: true });
}));
function linkDealQuote(dealId, quoteId) {      // a quote made from a lead is attached to it and moves it to Proposal
  const row = dealId && db.prepare('SELECT * FROM deals WHERE id=?').get(+dealId); if (!row) return;
  const q = db.prepare('SELECT number FROM quotes WHERE id=?').get(quoteId);
  db.prepare('UPDATE deals SET quote_id=?, updated_at=? WHERE id=?').run(quoteId, nowSql(), row.id);
  sysNote(row.id, `Quote ${q.number} created`);
  if (['new', 'contacted', 'meeting'].includes(row.stage)) moveDeal({ ...row, quote_id: quoteId }, 'proposal');
}
function dealQuoteEvent(quoteId, status) {     // an accepted quote wins its lead; a declined one is noted so you can follow up
  for (const row of db.prepare('SELECT * FROM deals WHERE quote_id=?').all(quoteId)) {
    if (status === 'accepted') { sysNote(row.id, 'Client accepted the quote'); if (OPEN_STAGES.includes(row.stage)) moveDeal(row, 'won'); }
    else if (status === 'declined') sysNote(row.id, 'Client declined the quote');
  }
}
function dealSummary(co) {
  const all = db.prepare(`SELECT d.* FROM deals d WHERE ${dealScope}`).all(co, co), t = today(), month = t.slice(0, 7);
  const open = all.filter(d => OPEN_STAGES.includes(d.stage)), sum = (arr, f = d => d.value) => { const o = {}; for (const d of arr) o[d.currency] = (o[d.currency] || 0) + f(d); return o; };
  return { open: open.length, open_value: sum(open), weighted: sum(open, d => Math.round(d.value * STAGE_PROB[d.stage])), new_unseen: all.filter(d => !d.seen && d.stage === 'new').length,
    overdue: open.filter(d => d.next_step_date && d.next_step_date < t).length, no_next_step: open.filter(d => !d.next_step && !d.next_step_date).length,
    won_this_month: sum(all.filter(d => d.stage === 'won' && String(d.closed_at).slice(0, 7) === month)) };
}
api.get('/reports/pipeline', wrap((req, res) => {
  const co = scope(req), t = today(), since = addDays(t, -365);
  const all = db.prepare(`SELECT d.* FROM deals d WHERE ${dealScope}`).all(co, co), sum = (arr, f = d => d.value) => { const o = {}; for (const d of arr) o[d.currency] = (o[d.currency] || 0) + f(d); return o; };
  const open = all.filter(d => OPEN_STAGES.includes(d.stage));
  const closed = all.filter(d => !OPEN_STAGES.includes(d.stage) && String(d.closed_at).slice(0, 10) >= since), won = closed.filter(d => d.stage === 'won'), lost = closed.filter(d => d.stage === 'lost');
  const days = won.map(d => Math.max(0, Math.round((Date.parse(String(d.closed_at).slice(0, 10)) - Date.parse(String(d.created_at).slice(0, 10))) / 864e5)));
  const recent = all.filter(d => String(d.created_at).slice(0, 10) >= since), bySrc = {};
  for (const d of recent) { const s = d.source || 'Unknown', r = bySrc[s] ??= { source: s, leads: 0, won: 0, lost: 0, open: 0, won_value: {} }; r.leads++; if (d.stage === 'won') { r.won++; r.won_value[d.currency] = (r.won_value[d.currency] || 0) + d.value; } else if (d.stage === 'lost') r.lost++; else r.open++; }
  const reasons = {}; for (const d of lost) { const k = d.lost_reason || 'No reason given'; reasons[k] = (reasons[k] || 0) + 1; }
  const months = Array.from({ length: 12 }, (_, i) => { const dt = new Date(t + 'T00:00:00Z'); dt.setUTCMonth(dt.getUTCMonth() - (11 - i), 1); return { month: dt.toISOString().slice(0, 7), leads: 0, won: 0 }; });
  for (const d of recent) { const m = months.find(m => m.month === String(d.created_at).slice(0, 7)); if (m) m.leads++; }
  for (const d of won) { const m = months.find(m => m.month === String(d.closed_at).slice(0, 7)); if (m) m.won++; }
  res.json({ funnel: OPEN_STAGES.map(s => ({ stage: s, label: STAGE_LABEL[s], count: open.filter(d => d.stage === s).length, value: sum(open.filter(d => d.stage === s)) })),
    open_count: open.length, open_value: sum(open), weighted: sum(open, d => Math.round(d.value * STAGE_PROB[d.stage])),
    won: won.length, lost: lost.length, win_rate: won.length + lost.length ? won.length / (won.length + lost.length) : null, won_value: sum(won), avg_days_to_win: days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null,
    by_source: Object.values(bySrc).sort((a, b) => b.leads - a.leads), lost_reasons: Object.entries(reasons).map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n), months });
}));

// ---------- public enquiry form: new leads from your website ----------
const enqSecret = () => crypto.createHash('sha256').update('enquiry:').update(Buffer.isBuffer(SECRET_KEY) ? SECRET_KEY : String(SECRET_KEY)).digest();
const enqToken = () => { const ts = Date.now(); return ts + '.' + crypto.createHmac('sha256', enqSecret()).update(String(ts)).digest('base64url').slice(0, 24); };
const enqTokenAge = t => { const [ts, sig] = String(t || '').split('.'); if (!/^\d{10,14}$/.test(ts || '') || !sig) return null; const ok = crypto.createHmac('sha256', enqSecret()).update(ts).digest('base64url').slice(0, 24); return ok.length === sig.length && crypto.timingSafeEqual(Buffer.from(ok), Buffer.from(sig)) ? Date.now() - +ts : null; };
const enqHits = new Map();
const enqLimited = ip => { const now = Date.now(), mine = (enqHits.get(ip) || []).filter(t => now - t < 3600e3); if (enqHits.size > 5000) for (const [k, v] of enqHits) if (!v.some(t => now - t < 3600e3)) enqHits.delete(k); const total = [...enqHits.values()].reduce((n, v) => n + v.filter(t => now - t < 3600e3).length, 0); if (mine.length >= 5 || total >= 100) { enqHits.set(ip, mine); return true; } mine.push(now); enqHits.set(ip, mine); return false; };
const ENQ_HEARD = ['', 'Search engine', 'Referral', 'LinkedIn', 'Social media', 'Event', 'Other'];
const enqCompany = id => { const co = db.prepare('SELECT * FROM companies WHERE id=?').get(+id); return co || getCompany(); };
function renderEnquiry(co, o = {}) {
  const s = getSettings(), acc = hexOk(co.accent) ? co.accent : '#3b6cf6', v = o.values || {}, title = s.enquiry_title || 'Get in touch', intro = s.enquiry_intro || "Tell us a little about what you need and we'll reply soon.";
  const css = `${pageCss(acc)}body{background:#f3f5f8}.sheet{max-width:560px;padding:32px}h1{font-size:26px}.lead{color:#5a6577;margin:6px 0 20px}label{display:block;font-weight:600;font-size:13px;margin:14px 0 4px}input,textarea,select{width:100%;box-sizing:border-box;font:inherit;padding:10px 12px;border:1px solid #cfd6e2;border-radius:8px;background:#fff}input:focus,textarea:focus,select:focus{outline:2px solid var(--ac);outline-offset:1px;border-color:var(--ac)}textarea{min-height:130px;resize:vertical}.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:520px){.row{grid-template-columns:1fr}}button{margin-top:20px;width:100%;background:var(--ac);color:#fff;border:0;border-radius:8px;padding:12px;font:inherit;font-weight:700;cursor:pointer}.err{background:#fde8e6;color:#a4271c;padding:10px 12px;border-radius:8px;margin-bottom:12px}.ok{text-align:center;padding:30px 0}.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}`;
  const logo = co.logo ? `<img src="/logo/${co.id}?v=${co.logo_v}" alt="${esc(co.name)}" style="max-height:52px;max-width:200px;display:block;margin-bottom:14px">` : '';
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — ${esc(co.name)}</title><style>${css}</style></head><body><div class="sheet">${logo}`;
  if (o.thanks) return `${head}<div class="ok"><h1>Thank you${v.first_name ? ', ' + esc(v.first_name) : ''}</h1><p class="lead">${esc(s.enquiry_thanks || "We've got your message and will be in touch shortly.")}</p></div></div></body></html>`;
  const f = (n, label, type = 'text', extra = '') => `<div><label for="${n}">${label}</label><input id="${n}" name="${n}" type="${type}" value="${esc(v[n] || '')}" ${extra}></div>`;
  return `${head}<h1>${esc(title)}</h1><p class="lead">${esc(intro)}</p>${o.error ? `<div class="err" role="alert">${esc(o.error)}</div>` : ''}
<form method="post" action="/enquiry" autocomplete="on"><input type="hidden" name="co" value="${co.id}"><input type="hidden" name="t" value="${enqToken()}">
<div class="hp" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div>
<div class="row">${f('first_name', 'First name', 'text', 'required maxlength="60" autocomplete="given-name"')}${f('last_name', 'Last name', 'text', 'required maxlength="60" autocomplete="family-name"')}</div>
<div class="row">${f('email', 'Email', 'email', 'required maxlength="200" autocomplete="email"')}${f('phone', 'Phone (optional)', 'tel', 'maxlength="60" autocomplete="tel"')}</div>
${f('company', 'Company (optional)', 'text', 'maxlength="200" autocomplete="organization"')}
<label for="message">How can we help?</label><textarea id="message" name="message" required maxlength="5000">${esc(v.message || '')}</textarea>
<label for="heard">How did you hear about us? (optional)</label><select id="heard" name="heard">${ENQ_HEARD.map(h => `<option ${v.heard === h ? 'selected' : ''} value="${esc(h)}">${esc(h || 'Choose…')}</option>`).join('')}</select>
<button type="submit">Send message</button></form></div></body></html>`;
}
const enquiryOn = () => getSettings().enquiry_on === '1';
app.get('/enquiry', (req, res) => { if (!enquiryOn()) return res.status(404).send('This form is not available.'); res.set('Cache-Control', 'no-store').send(renderEnquiry(enqCompany(req.query.co))); });
app.post('/enquiry', express.urlencoded({ extended: false, limit: '30kb' }), wrap((req, res) => {
  if (!enquiryOn()) return res.status(404).send('This form is not available.');
  const b = req.body || {}, co = enqCompany(b.co), str = (k, n) => String(b[k] ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
  const nm = b.first_name !== undefined || b.last_name !== undefined ? { first_name: str('first_name', 60), last_name: str('last_name', 60) } : splitName(str('name', 120));      // an older embedded form may still send one "name" box
  const values = { first_name: nm.first_name, last_name: nm.last_name, name: [nm.first_name, nm.last_name].filter(Boolean).join(' '), email: str('email', 200), phone: fmtPhone(str('phone', 60)), company: str('company', 200), message: str('message', 5000), heard: ENQ_HEARD.includes(str('heard', 40)) ? str('heard', 40) : '' };
  res.set('Cache-Control', 'no-store');
  if (b.website) return res.send(renderEnquiry(co, { thanks: true, values }));         // the hidden field is only ever filled by bots: look successful, save nothing
  const age = enqTokenAge(b.t);
  if (age === null || age > 6 * 3600e3) return res.status(400).send(renderEnquiry(co, { values, error: 'This page was open for too long. Please send it again.' }));
  if (age < 3000) return res.status(400).send(renderEnquiry(co, { values, error: 'That was very quick. Please check your details and send it again.' }));
  if (!values.first_name) return res.status(400).send(renderEnquiry(co, { values, error: 'Please enter your first name.' }));
  if (!values.last_name) return res.status(400).send(renderEnquiry(co, { values, error: 'Please enter your last name.' }));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) return res.status(400).send(renderEnquiry(co, { values, error: 'Please enter a valid email address.' }));
  if (!values.message) return res.status(400).send(renderEnquiry(co, { values, error: 'Please tell us how we can help.' }));
  if (enqLimited(req.ip)) return res.status(429).send(renderEnquiry(co, { values, error: 'Too many messages from this connection. Please try again later.' }));
  const dup = db.prepare(`SELECT 1 FROM deals d JOIN activities a ON a.deal_id=d.id WHERE LOWER(d.lead_email)=LOWER(?) AND a.type='note' AND a.text LIKE ? AND d.created_at > datetime('now','-1 day')`).get(values.email, values.message.slice(0, 80).replace(/[%_]/g, '') + '%');
  if (!dup) {
    const existing = db.prepare('SELECT id,organization_id,currency FROM contacts WHERE LOWER(email)=LOWER(?)').get(values.email);
    const id = db.transaction(() => {
      const id = insertRow('deals', { company_id: co.id, title: `Enquiry: ${values.company || values.name}`.slice(0, 200), stage: 'new', contact_id: existing?.id ?? null, organization_id: existing?.organization_id ?? null,
        lead_first_name: values.first_name, lead_last_name: values.last_name, lead_name: values.name, lead_email: values.email, lead_phone: values.phone, lead_company: values.company, currency: existing?.currency || getSettings().base_currency, source: 'Website', pos: dealPos('new', null, 0), seen: 0 });
      db.prepare("INSERT INTO activities (deal_id,type,text,date,by) VALUES (?,'system','Arrived from the website form',?,?)").run(id, today(), 'Website');
      db.prepare("INSERT INTO activities (deal_id,type,text,date,by) VALUES (?,'note',?,?,?)").run(id, values.message + (values.heard ? `\n\nHeard about us: ${values.heard}` : ''), today(), values.name);
      return id;
    })();
    notifyOwner(co, `New enquiry from ${values.name}${values.company ? ' (' + values.company + ')' : ''}`, `${values.name}${values.company ? ', ' + values.company : ''}\n${values.email}${values.phone ? '\n' + values.phone : ''}\n\n${values.message}\n\n${cfg.BASE_URL}/#/deal/${id}`);
  }
  res.send(renderEnquiry(co, { thanks: true, values }));
}));

// ---------- editable dropdown lists ----------
const LIST_DEFAULTS = {
  lead_sources: ['Website', 'Referral', 'LinkedIn', 'Email', 'Phone call', 'Event', 'Existing client', 'Other'],
  lost_reasons: ['Price too high', 'Chose a competitor', 'No budget', 'No response', 'Timing not right', 'Project cancelled', 'Not a good fit'],
  job_titles: ['Owner', 'Director', 'Office manager', 'Operations manager', 'IT manager', 'Finance manager', 'Partner', 'Assistant'],
  expense_categories: ['Software & subscriptions', 'Hardware & equipment', 'Contractors', 'Travel', 'Office', 'Insurance & fees', 'Professional services', 'Other'],
  payment_methods: ['bank', 'check', 'cash', 'card', 'other'],
  tax_labels: ['Tax', 'VAT', 'Sales tax', 'GST'],
  point_labels: ['Work', 'Mobile', 'Home', 'Assistant', 'Accounts', 'Other'],
  contact_statuses: ['lead', 'client', 'inactive'],
};
const LIST_NAMES = Object.keys(LIST_DEFAULTS);
const CORE_STATUSES = ['lead', 'client', 'inactive'];                // these three keep their meaning (a won lead becomes a client; the import defaults to client), so they can't be removed
const contactStatuses = () => getLists().contact_statuses;
const getLists = () => { let saved = {}; try { saved = JSON.parse(getSettings().lists || '{}'); } catch { } return Object.fromEntries(LIST_NAMES.map(n => [n, Array.isArray(saved[n]) ? saved[n] : LIST_DEFAULTS[n]])); };
const cleanListItems = items => {
  if (!Array.isArray(items)) throw bad('A list must be a list of words');
  const seen = new Set(), out = [];
  for (const raw of items) { const v = String(raw ?? '').replace(/\s+/g, ' ').trim(); if (!v) continue; if (v.length > 60) throw bad(`"${v.slice(0, 20)}…" is too long (max 60 characters)`); if (!seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push(v); } }
  if (out.length > 200) throw bad('A list can have at most 200 items');
  return out;
};
api.get('/lists', wrap((req, res) => res.json({ lists: getLists(), defaults: LIST_DEFAULTS, custom_fields: customFieldDefs(), countries: countryList() })));
api.get('/api-key', wrap((req, res) => { if (!authUser(req).is_admin) throw bad('Only an administrator can manage the API key', 403); res.json({ on: !!getSettings().api_key_hash, created: getSettings().api_key_at || '' }); }));
api.post('/api-key', wrap((req, res) => {         // makes (or replaces) the key; it is shown once and only a hash is kept
  if (!authUser(req).is_admin) throw bad('Only an administrator can manage the API key', 403);
  const key = 'crm_ro_' + crypto.randomBytes(32).toString('base64url'); setSetting('api_key_hash', sha256(key)); setSetting('api_key_at', new Date().toISOString());
  audit('api_key_created', { user: authUser(req), ip: req.ip }); res.json({ key });
}));
api.delete('/api-key', wrap((req, res) => { if (!authUser(req).is_admin) throw bad('Only an administrator can manage the API key', 403); setSetting('api_key_hash', ''); setSetting('api_key_at', ''); audit('api_key_removed', { user: authUser(req), ip: req.ip }); res.json({ on: false }); }));
const adminOnly = req => { if (!authUser(req).is_admin) throw bad('Only an administrator can manage phone sync', 403); };
api.get('/phone-sync', wrap((req, res) => { adminOnly(req); res.json({ on: !!getSettings().sync_key_hash, created: getSettings().sync_key_at || '', server: cfg.BASE_URL }); }));
api.post('/phone-sync', wrap((req, res) => {       // makes (or replaces) the phone-sync key; shown once, only a hash is kept
  adminOnly(req); const key = 'crm_ps_' + crypto.randomBytes(32).toString('base64url');
  setSetting('sync_key_hash', sha256(key)); setSetting('sync_key_at', new Date().toISOString()); audit('phone_sync_key_created', { user: authUser(req), ip: req.ip }); res.json({ key, server: cfg.BASE_URL });
}));
api.delete('/phone-sync', wrap((req, res) => { adminOnly(req); setSetting('sync_key_hash', ''); setSetting('sync_key_at', ''); audit('phone_sync_key_removed', { user: authUser(req), ip: req.ip }); res.json({ on: false }); }));
require('./carddav')({ app, express, db, getSettings, sha256, crypto, vcardOf: c => vcardOf(c), vcardOfOrg: o => vcardOfOrg(o) });
api.put('/custom-fields', wrap((req, res) => {          // the extra fields shown on people and leads: [{label, type: text|number|date}]
  const list = req.body.fields; if (!Array.isArray(list)) throw bad('Fields must be a list'); if (list.length > 20) throw bad('At most 20 custom fields');
  const old = customFieldDefs(), out = [], seen = new Set();
  for (const f of list) {
    const label = S.str(60)(f.label); if (!label) continue;
    if (seen.has(label.toLowerCase())) throw bad(`"${label}" is listed twice`); seen.add(label.toLowerCase());
    const type = ['text', 'number', 'date'].includes(f.type) ? f.type : 'text';
    const keep = old.find(o => o.key === f.key);                                     // renaming keeps the key, so saved values stay attached
    let key = keep ? keep.key : label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'field';
    while (!keep && (old.some(o => o.key === key) || out.some(o => o.key === key))) key += '_';
    out.push({ key, label, type });
  }
  setSetting('custom_fields', JSON.stringify(out)); res.json({ custom_fields: out });
}));
api.put('/lists/:name', wrap((req, res) => {
  if (!LIST_NAMES.includes(req.params.name)) throw bad('Unknown list', 404);
  const all = getLists(); all[req.params.name] = req.body.reset ? LIST_DEFAULTS[req.params.name] : cleanListItems(req.body.items);
  if (req.params.name === 'contact_statuses') all.contact_statuses = [...CORE_STATUSES.filter(c => !all.contact_statuses.some(x => x.toLowerCase() === c)), ...all.contact_statuses];
  setSetting('lists', JSON.stringify(all)); res.json({ items: all[req.params.name] });
}));
api.post('/lists/:name/add', wrap((req, res) => {   // "Add new…" from inside a dropdown
  if (!LIST_NAMES.includes(req.params.name)) throw bad('Unknown list', 404);
  const all = getLists(), v = cleanListItems([req.body.value])[0]; if (!v) throw bad('Type something to add');
  const have = all[req.params.name].find(x => x.toLowerCase() === v.toLowerCase());
  if (!have) { all[req.params.name] = cleanListItems([...all[req.params.name], v]); setSetting('lists', JSON.stringify(all)); }
  res.json({ value: have || v, items: all[req.params.name] });
}));

// ---------- email people and leads; every email the CRM sends is kept in the notes timeline ----------
function logSentEmail({ contact_id = null, deal_id = null, to, subject, text, attach = '' }) {
  try {
    const body = `To: ${[].concat(to).join(', ')}\nSubject: ${subject}${attach ? `\nAttached: ${attach}` : ''}\n\n${text}`.slice(0, 10000);
    db.prepare("INSERT INTO activities (contact_id,deal_id,type,text,date,by) VALUES (?,?,'email',?,?,?)").run(contact_id, deal_id, body, today(), actor.getStore()?.name || '');
  } catch (e) { console.error('log email', e.message); }
}
const TEMPLATE_DEFAULTS = [
  { name: 'Thanks for your enquiry', subject: 'Thanks for getting in touch', body: "Hi {first_name},\n\nThanks for getting in touch. I'd be glad to help. Would you be free for a short call this week to talk through what you need?\n\nBest,\n{my_company}" },
  { name: 'Follow up', subject: 'Following up', body: "Hi {first_name},\n\nJust following up on my last message. Let me know if you have any questions, or if now isn't the right time.\n\nBest,\n{my_company}" },
  { name: 'Proposal check-in', subject: 'Checking in on the proposal', body: "Hi {first_name},\n\nI wanted to check whether you've had a chance to look over the proposal. Happy to go through it together or adjust anything.\n\nBest,\n{my_company}" },
];
const getTemplates = () => { try { const t = JSON.parse(getSettings().email_templates || 'null'); return Array.isArray(t) ? t : TEMPLATE_DEFAULTS; } catch { return TEMPLATE_DEFAULTS; } };
api.get('/email/status', wrap((req, res) => { const m = mailFor(+req.query.company_id || null); res.json({ enabled: !!m.mailer && !!m.from, from: m.from || '', copy_me: getSettings().mail_copy_me === '1' }); }));
api.get('/email-templates', wrap((req, res) => res.json({ templates: getTemplates(), defaults: TEMPLATE_DEFAULTS })));
api.put('/email-templates', wrap((req, res) => {
  if (req.body.reset) { setSetting('email_templates', 'null'); return res.json({ templates: TEMPLATE_DEFAULTS }); }
  if (!Array.isArray(req.body.templates) || req.body.templates.length > 20) throw bad('Up to 20 templates');
  const t = req.body.templates.map(x => ({ name: S.str(60)(x.name), subject: S.str(200)(x.subject), body: S.str(5000)(x.body) })).filter(x => x.name);
  setSetting('email_templates', JSON.stringify(t)); res.json({ templates: t });
}));
async function sendPersonalEmail(req, { contact, deal }) {
  const co = getCompany((contact || deal)?.company_id);
  if (!mailOk(co.id)) throw bad('Email is not connected yet for this company. Connect it on the Companies page, or under Settings → Email & payments.');
  const to = parseRecipients(req.body.to), subject = S.str(300)(req.body.subject).trim(), text = String(req.body.body || '').slice(0, 10000).trim();
  if (!subject) throw bad('Add a subject'); if (!text) throw bad('Write a message');
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to, subject, text }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  logSentEmail({ contact_id: deal ? null : contact.id, deal_id: deal ? deal.id : null, to, subject, text });
  if (deal && deal.stage === 'new') moveDeal(deal, 'contacted');          // replying to a new lead means you have made contact
}
api.post('/contacts/:id/email', wrap(async (req, res) => { const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id); if (!c) throw bad('Not found', 404); await sendPersonalEmail(req, { contact: c }); res.json({ ok: true }); }));
api.post('/deals/:id/email', wrap(async (req, res) => { await sendPersonalEmail(req, { deal: dealById(req.params.id) }); res.json({ ok: true }); }));

// ---------- dashboard & reports ----------
api.get('/dashboard', wrap((req, res) => {
  const co = scope(req), u = authUser(req), money_ok = can(u, 'invoices'), inv = money_ok ? invScoped(req) : [];
  const open = inv.filter(i => ['sent'].includes(i.status) && i.balance > 0);
  const byCur = f => { const o = {}; for (const i of f) o[i.currency] = (o[i.currency] || 0) + i.balance; return o; };
  const month = today().slice(0, 7);
  const paidMonth = {};
  if (money_ok) for (const p of db.prepare(`SELECT p.amount, i.currency FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE substr(p.date,1,7)=? AND (? IS NULL OR i.company_id=?)`).all(month, co, co))
    paidMonth[p.currency] = (paidMonth[p.currency] || 0) + p.amount;
  res.json({
    outstanding: byCur(open), overdue: byCur(open.filter(i => i.display_status === 'overdue')), paid_this_month: paidMonth,
    overdue_invoices: open.filter(i => i.display_status === 'overdue').slice(0, 8),
    drafts: inv.filter(i => i.status === 'draft').length,
    active_projects: !can(u, 'projects') ? 0 : db.prepare("SELECT COUNT(*) n FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.status='active' AND (? IS NULL OR c.company_id=?)").get(co, co).n,
    unbilled_hours: !can(u, 'time') ? 0 : db.prepare('SELECT COALESCE(SUM(t.hours),0) h FROM time_entries t JOIN projects p ON p.id=t.project_id JOIN contacts c ON c.id=p.contact_id WHERE t.billed_invoice_id IS NULL AND (? IS NULL OR c.company_id=?)').get(co, co).h,
    tasks: !can(u, 'contacts') ? [] : taskRows(co, 'soon', 400).slice(0, 8),
    pipeline: can(u, 'contacts') ? dealSummary(co) : null,
    recent: inv.slice(0, 6),
  });
}));
const RB = require('./reportbuilder')({ api, wrap, bad, db, invScoped, filterInvoices, toCSV: r => toCSV(r), today, actor });
// ---------- invoice reports by email, on a schedule ----------
const SCHED = { frequency: S.enm('daily', 'weekly', 'monthly'), weekday: S.int(0, 6), day: S.int(1, 28), hour: S.int(0, 23), company_id: S.fk('companies', true), active: S.bool };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const schedOut = r => ({ ...r, active: !!r.active, report_name: db.prepare('SELECT name FROM saved_reports WHERE id=?').get(r.report_id)?.name || '' });
function schedDue(r, now = new Date()) {                 // is this schedule due right now (business timezone), and not already sent today?
  const t = today(); if (r.last_sent === t || hourNow() < r.hour) return false;
  const dow = new Date(t + 'T00:00:00Z').getUTCDay(), dom = +t.slice(8, 10);
  return r.frequency === 'daily' || (r.frequency === 'weekly' && dow === r.weekday) || (r.frequency === 'monthly' && dom === r.day);
}
async function sendReportEmail(r) {
  const rep = db.prepare('SELECT * FROM saved_reports WHERE id=?').get(r.report_id); if (!rep) throw bad('That report no longer exists');
  const co = getCompany(r.company_id), to = parseRecipients(r.recipients);
  if (!mailOk(co.id)) throw bad('Email is not connected for this company. Connect it under Settings → Email & payments.');
  const out = RB.runFor(JSON.parse(rep.def), r.company_id), lines = out.totals.map(t => `${t.currency}: ${t.count} invoice${t.count === 1 ? '' : 's'}, total ${money(t.total, t.currency)}, paid ${money(t.paid, t.currency)}, balance ${money(t.balance, t.currency)}`);
  const subject = `${rep.name}: invoice report for ${today()}`;
  const body = `Here is your report "${rep.name}" as of ${today()}.\n\n${out.count ? lines.join('\n') : 'No invoices match this report right now.'}\n\nThe full report is attached as a spreadsheet (CSV).`;
  await sendMail({ co, to, subject, ...mailParts(co, body, `${cfg.BASE_URL}/#/reports/builder?id=${rep.id}`, 'Open the report'), attachments: [{ filename: `${rep.name.replace(/[^\w.-]+/g, '_')}-${today()}.csv`, content: RB.csvOf(out), contentType: 'text/csv; charset=utf-8' }] });
}
let schedBusy = false;
async function runReportSchedules() {
  if (!mailAvailable() || schedBusy) return 0;
  schedBusy = true; let sent = 0;
  try {
    for (const r of db.prepare('SELECT * FROM report_schedules WHERE active=1').all()) {
      if (!schedDue(r)) continue;
      try { await sendReportEmail(r); db.prepare("UPDATE report_schedules SET last_sent=?, last_error='' WHERE id=?").run(today(), r.id); sent++; }
      catch (e) { db.prepare('UPDATE report_schedules SET last_sent=?, last_error=? WHERE id=?').run(today(), String(e.message).slice(0, 300), r.id); }   // one try a day: no retry storm
    }
  } finally { schedBusy = false; }
  return sent;
}
api.get('/reports/schedules', wrap((req, res) => res.json(db.prepare('SELECT * FROM report_schedules ORDER BY id').all().map(schedOut))));
const schedBody = (b, forNew) => {
  const d = clean(b, SCHED); if (!parseRecipients(b.recipients).length) throw bad('Add an email address to send it to');
  d.recipients = parseRecipients(b.recipients).join(', ').slice(0, 500);
  if (forNew) { d.frequency ??= 'weekly'; d.weekday ??= 1; d.day ??= 1; d.hour ??= 8; d.active = d.active === undefined ? 1 : +d.active; } else if (d.active !== undefined) d.active = +d.active;
  return d;
};
api.post('/reports/schedules', wrap((req, res) => {
  if (!db.prepare('SELECT 1 FROM saved_reports WHERE id=?').get(+req.body.report_id)) throw bad('Save the report first, then schedule it');
  if (db.prepare('SELECT COUNT(*) c FROM report_schedules').get().c >= 50) throw bad('That is plenty of schedules. Remove some first');
  const d = schedBody(req.body, true); d.report_id = +req.body.report_id; d.created_by = actor.getStore()?.name || '';
  const id = insertRow('report_schedules', d); res.json(schedOut(db.prepare('SELECT * FROM report_schedules WHERE id=?').get(id)));
}));
api.put('/reports/schedules/:id', wrap((req, res) => {
  if (!db.prepare('SELECT 1 FROM report_schedules WHERE id=?').get(req.params.id)) throw bad('Not found', 404);
  const d = schedBody(req.body, false), k = Object.keys(d); db.prepare(`UPDATE report_schedules SET ${k.map(x => x + '=?').join(',')} WHERE id=?`).run(...Object.values(d), req.params.id);
  res.json(schedOut(db.prepare('SELECT * FROM report_schedules WHERE id=?').get(req.params.id)));
}));
api.post('/reports/schedules/:id/send', wrap(async (req, res) => {      // "send it now" to check it arrives
  const r = db.prepare('SELECT * FROM report_schedules WHERE id=?').get(req.params.id); if (!r) throw bad('Not found', 404);
  try { await sendReportEmail(r); } catch (e) { throw bad(e.status ? e.message : 'Email could not be sent. ' + explainMailError(e), e.status || 502); }
  res.json({ ok: true });
}));
api.delete('/reports/schedules/:id', wrap((req, res) => { db.prepare('DELETE FROM report_schedules WHERE id=?').run(req.params.id); res.json({ ok: true }); }));
api.get('/reports', wrap((req, res) => {
  const s = getSettings(), base = s.base_currency, co = scope(req);
  const year = /^\d{4}$/.test(req.query.year || '') ? req.query.year : today().slice(0, 4);
  const payRows = db.prepare(`SELECT p.date, p.amount, i.currency, i.fx_rate, c.id cid, COALESCE(NULLIF(c.company,''),c.name) cname
    FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN contacts c ON c.id=i.contact_id WHERE substr(p.date,1,4)=? AND (? IS NULL OR i.company_id=?)`).all(year, co, co);
  const months = Array.from({ length: 12 }, (_, i) => ({ month: `${year}-${String(i + 1).padStart(2, '0')}`, base: 0, by_currency: {} }));
  const clients = {};
  for (const p of payRows) {
    const m = months[+p.date.slice(5, 7) - 1];
    m.base += p.amount * p.fx_rate; m.by_currency[p.currency] = (m.by_currency[p.currency] || 0) + p.amount;
    clients[p.cname] = (clients[p.cname] || 0) + p.amount * p.fx_rate;
  }
  const all = invScoped(req), aging = {};
  for (const i of all.filter(i => i.status === 'sent' && i.balance > 0)) {
    const days = Math.floor((Date.parse(today()) - Date.parse(i.due_date)) / 864e5);
    const b = days <= 0 ? 'current' : days <= 30 ? '1-30' : days <= 60 ? '31-60' : '60+';
    aging[i.currency] ??= { current: 0, '1-30': 0, '31-60': 0, '60+': 0 };
    aging[i.currency][b] += i.balance;
  }
  const tax = {};   // tax on invoices issued this year, for VAT / sales-tax returns
  for (const i of all.filter(i => i.issue_date.startsWith(year) && ['sent', 'paid'].includes(i.status) && i.tax_rate > 0)) {
    const k = `${i.currency}|${i.tax_label}`; tax[k] = (tax[k] || 0) + i.tax;
  }
  for (const c of db.prepare('SELECT id, currency, tax_label, tax_rate FROM credit_notes WHERE substr(date,1,4)=? AND tax_rate>0 AND (? IS NULL OR company_id=?)').all(year, co, co)) { const k = `${c.currency}|${c.tax_label}`; tax[k] = (tax[k] || 0) - creditTotals(c.id).tax; }
  const pnl = {};
  for (const p of payRows) (pnl[p.currency] ??= { income: 0, expenses: 0 }).income += p.amount;
  for (const e of db.prepare(`SELECT currency, SUM(amount) a FROM expenses WHERE substr(date,1,4)=? AND (? IS NULL OR company_id=?) GROUP BY currency`).all(year, co, co)) (pnl[e.currency] ??= { income: 0, expenses: 0 }).expenses += e.a;
  const itemRows = db.prepare(`SELECT ii.description d, i.currency c, SUM(ii.qty) q, SUM(ROUND(ii.qty*ii.unit_price)) a, COUNT(DISTINCT i.id) n
    FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id WHERE i.status IN ('sent','paid') AND substr(i.issue_date,1,4)=? AND (? IS NULL OR i.company_id=?)
    GROUP BY lower(ii.description), i.currency ORDER BY a DESC LIMIT 40`).all(year, co, co);
  const kinds = Object.fromEntries(db.prepare('SELECT description, kind FROM catalog_items').all().map(r => [r.description.toLowerCase(), r.kind]));
  const byKey = new Map(itemRows.map(r => [r.d.toLowerCase() + '|' + r.c, { name: r.d, currency: r.c, qty: r.q, amount: r.a, invoices: r.n }]));
  for (const r of db.prepare(`SELECT ci.description d, cn.currency c, SUM(ci.qty) q, SUM(ROUND(ci.qty*ci.unit_price)) a FROM credit_items ci JOIN credit_notes cn ON cn.id=ci.credit_id
      WHERE substr(cn.date,1,4)=? AND (? IS NULL OR cn.company_id=?) GROUP BY lower(ci.description), cn.currency`).all(year, co, co)) {       // credit notes come off the items they credited
    const k = r.d.toLowerCase() + '|' + r.c, it = byKey.get(k) || (byKey.set(k, { name: r.d, currency: r.c, qty: 0, amount: 0, invoices: 0 }), byKey.get(k)); it.qty -= r.q; it.amount -= r.a;
  }
  const items = [...byKey.values()].sort((a, b) => b.amount - a.amount).slice(0, 40).map(r => ({ ...r, saved: r.name.toLowerCase() in kinds, kind: kinds[r.name.toLowerCase()] || '' }));
  res.json({ year, base, pnl, months, items, clients: Object.entries(clients).sort((a, b) => b[1] - a[1]).map(([name, amount]) => ({ name, amount })), aging, tax });
}));

// ---------- companies (the businesses you invoice from) ----------
const { layoutClean, layoutOf } = require('./invoicelayout');
const COMPANY_SCHEMA = { invoice_layout: v => { if (blank(v)) return ''; let o; try { o = typeof v === 'string' ? JSON.parse(v) : v; } catch { throw bad('The layout could not be read'); } return JSON.stringify(layoutClean(o)); }, name: S.str(200, true), address: S.str(1000), email: S.email, tax_id: S.str(60), invoice_prefix: S.str(20), next_invoice_number: S.int(1, 1e9), default_terms_days: S.int(0, 365),
  us_tax_label: S.str(40), us_tax_rate: S.num(0, 100), gb_tax_label: S.str(40), gb_tax_rate: S.num(0, 100), bank_USD: S.str(2000), bank_GBP: S.str(2000), bank_EUR: S.str(2000), invoice_footer: S.str(2000),
  accent: v => { if (!hexOk(v)) throw bad('Invalid colour'); return v; }, email_subject: S.str(300), email_body: S.str(5000), reminder_subject: S.str(300), reminder_body: S.str(5000),
  quote_prefix: S.str(20), next_quote_number: S.int(1, 1e9), credit_prefix: S.str(20), next_credit_number: S.int(1, 1e9), from_name: S.str(100), reply_to: S.email, reminders_on: S.bool, payment_url: S.url, payment_label: S.str(40), late_fee_on: S.bool, email_html: S.bool, late_fee_days: S.int(0, 365), late_fee_percent: S.num(0, 100), late_fee_label: S.str(60), terms_text: S.str(5000), require_terms: S.bool, notify_paid: S.bool, notify_viewed: S.bool,
  reminder_days: v => { const a = String(v).split(',').map(x => x.trim()).filter(Boolean); if (!a.length || a.length > 6 || a.some(x => !/^\d{1,3}$/.test(x))) throw bad('Reminder days must be numbers separated by commas, e.g. 3,10,20'); return [...new Set(a.map(Number))].sort((x, y) => x - y).join(','); } };
const hexOk = v => /^#[0-9a-fA-F]{6}$/.test(String(v));
const publicCompany = c => { const { logo, cal_token, ...rest } = c; return { ...rest, has_logo: !!logo }; };
api.get('/companies', wrap((req, res) => res.json(db.prepare('SELECT * FROM companies ORDER BY id').all().map(publicCompany))));
api.post('/companies', wrap((req, res) => {
  if (!String(req.body.name || '').trim()) throw bad('Company name required');
  const d = clean(req.body, COMPANY_SCHEMA), k = Object.keys(d);
  res.json({ id: db.prepare(`INSERT INTO companies (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...Object.values(d)).lastInsertRowid });
}));
api.put('/companies/:id', wrap((req, res) => {
  if (!db.prepare('SELECT 1 FROM companies WHERE id=?').get(+req.params.id)) throw bad('Not found', 404);
  const d = clean(req.body, COMPANY_SCHEMA), k = Object.keys(d);
  if (k.length) db.prepare(`UPDATE companies SET ${k.map(x => x + '=?').join(',')} WHERE id=?`).run(...Object.values(d), req.params.id);
  res.json({ ok: true });
}));
api.delete('/companies/:id', wrap((req, res) => {
  const id = +req.params.id;
  if (!db.prepare('SELECT 1 FROM companies WHERE id=?').get(id)) throw bad('Not found', 404);
  if (db.prepare('SELECT COUNT(*) n FROM companies').get().n < 2) throw bad('You need at least one company');
  if (['invoices', 'contacts', 'expenses', 'quotes'].some(t => db.prepare(`SELECT 1 FROM ${t} WHERE company_id=?`).get(id))) throw bad('This company has clients, invoices, quotes or expenses — move or remove them first');
  db.prepare('DELETE FROM companies WHERE id=?').run(id); db.prepare("DELETE FROM settings WHERE key LIKE ? ESCAPE '\\'").run(`mc${id}\\_%`); mailers.clear(); res.json({ ok: true });
}));
api.put('/companies/:id/logo', wrap((req, res) => {
  const m = String(req.body.data_url || '').match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw bad('Logo must be a PNG or JPEG');
  const buf = Buffer.from(m[2], 'base64');
  const okMagic = m[1] === 'image/png' ? buf.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) : buf.slice(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (!okMagic) throw bad('File is not a valid image');
  if (buf.length > 1.5e6) throw bad('Logo is too large (max 1.5 MB)');
  db.prepare('UPDATE companies SET logo=?, logo_mime=?, logo_v=? WHERE id=?').run(buf, m[1], Date.now(), req.params.id);
  res.json({ ok: true });
}));
api.delete('/companies/:id/logo', wrap((req, res) => { db.prepare('UPDATE companies SET logo=NULL, logo_mime=NULL, logo_v=? WHERE id=?').run(Date.now(), req.params.id); res.json({ ok: true }); }));
app.get('/logo/:id', (req, res) => {          // public: the logo appears on client-facing invoice pages
  const c = db.prepare('SELECT logo, logo_mime FROM companies WHERE id=?').get(req.params.id);
  if (!c || !c.logo) return res.status(404).end();
  res.set({ 'Content-Type': c.logo_mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(c.logo);
});

// ---------- calendar feed: a private .ics link you subscribe to in Google, Apple or Outlook ----------
const icsEsc = t => String(t ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsFold = l => { const out = []; let b = Buffer.from(l); while (b.length > 74) { let n = 74; while ((b[n] & 0xC0) === 0x80) n--; out.push(b.subarray(0, n).toString()); b = Buffer.concat([Buffer.from(' '), b.subarray(n)]); } out.push(b.toString()); return out.join('\r\n'); };
const icsDay = d => String(d).replace(/-/g, '');
const calOn = () => getSettings().cal_on === '1' && !!getSettings().cal_token;
function buildIcs(co = null) {      // co: a company id, or null for everything
  const ev = [], stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const add = (uid, date, summary, desc, path) => { if (!/^\d{4}-\d\d-\d\d$/.test(date || '')) return; const next = new Date(date + 'T00:00:00Z'); next.setUTCDate(next.getUTCDate() + 1);
    ev.push(['BEGIN:VEVENT', `UID:${uid}@crm`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${icsDay(date)}`, `DTEND;VALUE=DATE:${icsDay(next.toISOString().slice(0, 10))}`, `SUMMARY:${icsEsc(summary)}`, desc ? `DESCRIPTION:${icsEsc(desc)}` : '', `URL:${cfg.BASE_URL}/#${path}`, 'TRANSP:TRANSPARENT', 'END:VEVENT'].filter(Boolean)); };
  for (const r of taskRows(co, 'open', 1000)) add(`task-${r.id}`, r.due_date, `Follow up: ${r.text.slice(0, 80)}`, `${r.about}\n\n${r.text}`, r.href.replace(/^#/, ''));
  for (const d of db.prepare("SELECT id,title,next_step,next_step_date FROM deals WHERE stage IN ('new','contacted','meeting','proposal') AND next_step_date<>'' AND (? IS NULL OR company_id=?)").all(co, co)) add(`deal-${d.id}`, d.next_step_date, `Lead: ${d.next_step || d.title}`, d.title, `/deal/${d.id}`);
  for (const i of db.prepare("SELECT i.id,i.number,i.due_date,c.name,c.company FROM invoices i JOIN contacts c ON c.id=i.contact_id WHERE i.status='sent' AND i.due_date<>'' AND (? IS NULL OR i.company_id=?)").all(co, co)) add(`inv-${i.id}`, i.due_date, `Invoice ${i.number} due: ${i.company || i.name}`, '', `/invoice/${i.id}`);
  for (const q of db.prepare("SELECT q.id,q.number,q.valid_until,c.name,c.company FROM quotes q JOIN contacts c ON c.id=q.contact_id WHERE q.status='sent' AND q.valid_until<>'' AND (? IS NULL OR q.company_id=?)").all(co, co)) add(`quote-${q.id}`, q.valid_until, `Quote ${q.number} expires: ${q.company || q.name}`, '', `/quote/${q.id}`);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CRM//Follow-ups//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${co ? icsEsc((db.prepare('SELECT name FROM companies WHERE id=?').get(co) || {}).name || 'CRM') : 'CRM'} follow-ups`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H', ...ev.flat(), 'END:VCALENDAR'].map(icsFold).join('\r\n') + '\r\n';
}
const tokEq = (a, b) => a.length > 0 && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
app.get('/calendar/:t.ics', (req, res) => {
  const t = String(req.params.t || ''); let scope;
  if (calOn() && tokEq(t, String(getSettings().cal_token))) scope = null;
  else { const c = db.prepare("SELECT id, cal_token FROM companies WHERE cal_token<>''").all().find(c => tokEq(t, c.cal_token)); if (!c) return res.status(404).send('Not found'); scope = c.id; }
  res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=300', 'X-Robots-Tag': 'noindex' }).send(buildIcs(scope));
});
const calUrl = t => `${cfg.BASE_URL}/calendar/${t}.ics`;
api.get('/calendar/links', wrap((req, res) => {
  if (!actor.getStore()?.is_admin) throw bad('Admin only', 403);
  res.json({ all: calOn() ? calUrl(getSettings().cal_token) : '', companies: db.prepare('SELECT id,name,cal_token FROM companies ORDER BY id').all().map(c => ({ id: c.id, name: c.name, url: c.cal_token ? calUrl(c.cal_token) : '' })) });
}));
api.post('/calendar/set', wrap((req, res) => {        // { company_id | 'all', on?, renew? }
  if (!actor.getStore()?.is_admin) throw bad('Admin only', 403);
  const all = req.body.company_id === 'all', on = req.body.on === undefined ? undefined : !!S.bool(req.body.on);
  if (all) {
    if (on === false) setSetting('cal_on', '0'); else { setSetting('cal_on', '1'); if (!getSettings().cal_token || req.body.renew) setSetting('cal_token', token(24)); }
    return res.json({ url: calOn() ? calUrl(getSettings().cal_token) : '' });
  }
  const c = db.prepare('SELECT id FROM companies WHERE id=?').get(+req.body.company_id); if (!c) throw bad('Company not found', 404);
  if (on === false) db.prepare("UPDATE companies SET cal_token='' WHERE id=?").run(c.id);
  else db.prepare('UPDATE companies SET cal_token=? WHERE id=? AND (cal_token=\'\' OR ?)').run(token(24), c.id, req.body.renew ? 1 : 0);
  const t = db.prepare('SELECT cal_token FROM companies WHERE id=?').get(c.id).cal_token; res.json({ url: t ? calUrl(t) : '' });
}));

// ---------- settings ----------
// about this install: version, build and (for admins) where the data lives
const STARTED = Date.now();
api.get('/about', wrap((req, res) => {
  const me = authUser(req), out = { version: VERSION.version, build: VERSION.build, date: VERSION.date, node: process.version, uptime_s: Math.round((Date.now() - STARTED) / 1000) };
  if (me.is_admin) { out.data_dir = dataDir; try { out.db_bytes = fs.statSync(path.join(dataDir, 'crm.db')).size; } catch { } out.base_url = cfg.BASE_URL; }
  res.json(out);
}));

api.get('/settings', wrap((req, res) => { const s = getSettings(); delete s.admin_hash; delete s.cal_token; s.stripe_enabled = !!cfg.stripe; s.smtp_enabled = mailAvailable(); s.smtp_from = cfg.MAIL_FROM || ''; s.base_url = cfg.BASE_URL; for (const k of Object.keys(s)) if (k.startsWith('int_') || /^(mc\d+_|bkd_)/.test(k)) delete s[k]; res.json(s); }));
api.put('/settings', wrap((req, res) => {
  const b = req.body, out = {};
  if (b.base_currency !== undefined) out.base_currency = S.enm(...CURRENCIES)(b.base_currency);
  if (b.default_currency !== undefined) out.default_currency = S.enm(...CURRENCIES)(b.default_currency);
  if (b.default_locale !== undefined) out.default_locale = S.enm(...LOCALES)(b.default_locale);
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
  if (b.simple_mode !== undefined) out.simple_mode = S.bool(b.simple_mode) ? '1' : '0';
  if (b.backup_keep !== undefined) out.backup_keep = String(S.int(1, 3650)(b.backup_keep));
  if (b.timezone !== undefined) { try { new Intl.DateTimeFormat('en-US', { timeZone: b.timezone }); } catch { throw bad('Unknown timezone (use a name like America/Los_Angeles)'); } out.timezone = b.timezone; }
  if (b.fx !== undefined) {
    const fx = typeof b.fx === 'string' ? JSON.parse(b.fx) : b.fx, clean = {};
    for (const c of CURRENCIES) { const n = +fx?.[c]; if (!(n > 0 && n < 1e6)) throw bad(`Exchange rate for ${c} must be a positive number`); clean[c] = n; }
    out.fx = JSON.stringify(clean);
  }
  for (const [k, v] of Object.entries(out)) setSetting(k, v);
  cfg.tzCache.at = 0;
  res.json({ ok: true });
}));
api.post('/password', wrap((req, res) => {
  const me = authUser(req), row = db.prepare('SELECT * FROM users WHERE id=?').get(me.id);
  if (process.env.CRM_PASSWORD && me.id === cfg.ownerId) throw bad('The owner password is set by the CRM_PASSWORD environment variable');
  if (!bcrypt.compareSync(String(req.body.current || ''), row.password_hash)) throw bad('Current password is wrong', 401);
  if (String(req.body.next || '').length < 10) throw bad('Use at least 10 characters');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(req.body.next, 10), me.id);
  db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(me.id, sha256(cookie(req).sid || ''));   // sign out this person's other devices
  res.json({ ok: true });
}));

// ---------- my account: two-factor, sessions ----------
const myRow = req => db.prepare('SELECT * FROM users WHERE id=?').get(authUser(req).id);
api.get('/account', wrap((req, res) => {
  const u = myRow(req), cur = cookie(req).sid;
  res.json({ name: u.name, email: u.email, totp_enabled: !!u.totp_enabled, recovery_left: JSON.parse(u.recovery_codes || '[]').length,
    sessions: db.prepare('SELECT token,created,ip,ua,expires FROM sessions WHERE user_id=? AND expires>? ORDER BY created DESC').all(u.id, Date.now()).map(s => ({ id: s.token.slice(0, 16), created: s.created, ip: s.ip, ua: s.ua, current: !!cur && s.token === sha256(cur) })) });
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
api.post('/account/sessions/revoke-others', wrap((req, res) => { db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(authUser(req).id, sha256(cookie(req).sid || '')); res.json({ ok: true }); }));

// ---------- user & group administration ----------
const adminCount = (exceptUser = 0) => db.prepare('SELECT COUNT(*) n FROM users u JOIN user_groups g ON g.id=u.group_id WHERE g.is_admin=1 AND u.active=1 AND u.id<>?').get(exceptUser).n;
const userRow = id => db.prepare('SELECT u.*, g.is_admin FROM users u JOIN user_groups g ON g.id=u.group_id WHERE u.id=?').get(id);
const cleanLogin = v => { v = String(v ?? '').trim().toLowerCase(); if (!/^[^\s,;:<>"']{2,120}$/.test(v)) throw bad('Enter an email address (or a short username with no spaces)'); return v; };
const groupJson = g => ({ id: g.id, name: g.name, is_admin: !!g.is_admin, perms: permsOf(g), members: db.prepare('SELECT COUNT(*) n FROM users WHERE group_id=?').get(g.id).n });
api.get('/users', wrap((req, res) => res.json(db.prepare(`SELECT u.id,u.email,u.name,u.first_name,u.last_name,u.group_id,u.active,u.last_login,u.created_at,u.totp_enabled,g.name AS group_name,g.is_admin FROM users u JOIN user_groups g ON g.id=u.group_id ORDER BY u.name, u.email`).all().map(u => ({ ...u, is_admin: !!u.is_admin, owner: u.id === cfg.ownerId })))));
api.post('/users', wrap((req, res) => {
  const me = authUser(req), b = req.body, email = cleanLogin(b.email), group = db.prepare('SELECT * FROM user_groups WHERE id=?').get(+b.group_id);
  if (!group) throw bad('Choose a group');
  if (group.is_admin && !me.is_admin) throw bad('Only an administrator can create administrators', 403);
  if (String(b.password || '').length < 10) throw bad('Password must be at least 10 characters');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw bad('That email/username is already in use', 409);
  const np = {}; for (const k of ['first_name', 'last_name', 'name']) if (b[k] !== undefined) np[k] = S.str(k === 'name' ? 120 : 60)(b[k]) || ''; namePartsOf(np);
  if (!np.name) np.name = email;
  const id = db.prepare('INSERT INTO users (email,name,first_name,last_name,password_hash,group_id,active) VALUES (?,?,?,?,?,?,?)').run(email, np.name, np.first_name || '', np.last_name || '',  bcrypt.hashSync(b.password, 10), group.id, b.active === 0 || b.active === false ? 0 : 1).lastInsertRowid;
  res.json({ id });
}));
api.put('/users/:id', wrap((req, res) => {
  const me = authUser(req), u = userRow(+req.params.id), b = req.body;
  if (!u) throw bad('Not found', 404);
  if (u.is_admin && !me.is_admin) throw bad('Only an administrator can change an administrator', 403);
  const set = {};
  if (b.name !== undefined || b.first_name !== undefined || b.last_name !== undefined) { for (const k of ['first_name', 'last_name', 'name']) if (b[k] !== undefined) set[k] = S.str(k === 'name' ? 120 : 60)(b[k]) || ''; namePartsOf(set, u); if (!set.name) set.name = u.email; }
  if (b.email !== undefined) { set.email = cleanLogin(b.email); if (set.email !== u.email && db.prepare('SELECT 1 FROM users WHERE email=? AND id<>?').get(set.email, u.id)) throw bad('That email/username is already in use', 409); }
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
    if (process.env.CRM_PASSWORD && u.id === cfg.ownerId) throw bad('The owner password is set by the CRM_PASSWORD environment variable');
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

// ---------- billable expenses → invoice lines ----------
const needExpenses = req => { if (!can(authUser(req), 'expenses', 'view')) throw bad('You do not have access to expenses', 403); };
api.get('/invoices/:id/billable-expenses', wrap((req, res) => {
  needExpenses(req); const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  res.json(db.prepare('SELECT id,date,vendor,category,amount,currency,notes FROM expenses WHERE contact_id=? AND billable=1 AND invoice_id IS NULL AND currency=? ORDER BY date,id').all(inv.contact_id, inv.currency));
}));
api.post('/invoices/:id/expenses', wrap((req, res) => {
  needExpenses(req); const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  if (inv.status !== 'draft') throw bad('Expenses can only be added to a draft invoice');
  const ids = [...new Set((Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!ids.length || ids.length > 50) throw bad('Choose between 1 and 50 expenses');
  db.transaction(() => {
    let sort = db.prepare('SELECT COUNT(*) n FROM invoice_items WHERE invoice_id=?').get(inv.id).n;
    for (const id of ids) {
      const e = db.prepare('SELECT * FROM expenses WHERE id=? AND contact_id=? AND billable=1 AND invoice_id IS NULL AND currency=?').get(id, inv.contact_id, inv.currency);
      if (!e) throw bad('One of those expenses is no longer available to bill');
      db.prepare('INSERT INTO invoice_items (invoice_id,description,qty,unit_price,sort,expense_id) VALUES (?,?,?,?,?,?)').run(inv.id, [e.vendor || e.category, e.notes].filter(Boolean).join(' — ') + ` (${e.date})`, 1, e.amount, sort++, e.id);
      db.prepare('UPDATE expenses SET invoice_id=? WHERE id=?').run(inv.id, e.id);
    }
    logEvent(inv.id, 'expenses', `${ids.length} billable expense${ids.length === 1 ? '' : 's'} added`);
  })();
  res.json({ ok: true });
}));

// ---------- bulk actions on invoices ----------
api.post('/invoices/bulk', wrap(async (req, res) => {
  const ids = [...new Set((Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))], action = req.body.action;
  if (!ids.length) throw bad('Select at least one invoice');
  if (ids.length > 50) throw bad('Select up to 50 invoices at a time');
  if (!['email', 'mark_sent'].includes(action)) throw bad('Unknown action');
  if (action === 'email' && !mailAvailable()) throw bad('Email is not set up yet — add your SMTP details under Settings → Email');
  let sent = 0; const skipped = [];
  for (const id of ids) {
    const inv = getInvoiceBy('id', id); if (!inv) { skipped.push({ id, number: '#' + id, reason: 'Not found' }); continue; }
    const tag = { id, number: inv.number }, skip = reason => skipped.push({ ...tag, reason });
    if (inv.status === 'void') { skip('Void'); continue; }
    if (action === 'email' && !mailOk(inv.company_id)) { skip('Email is not set up for this company'); continue; }
    if (action === 'mark_sent') {
      if (inv.status !== 'draft') { skip('Not a draft'); continue; }
      db.prepare("UPDATE invoices SET status='sent' WHERE id=? AND status='draft'").run(id); logEvent(id, 'sent'); resync(id); sent++; continue;
    }
    if (inv.balance <= 0) { skip('Already paid'); continue; }
    const to = db.prepare('SELECT email FROM contacts WHERE id=?').get(inv.contact_id).email;
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { skip('Client has no email address'); continue; }
    try { await sendInvoiceEmail(inv, { to: [to] }); sent++; } catch (e) { skip(e.message); }
  }
  res.json({ sent, skipped });
}));

// ---------- automatic late fees ----------
const applyLateFee = db.transaction((inv, co) => {
  const want = Math.round(inv.balance * (+co.late_fee_percent) / 100);
  db.prepare('UPDATE invoices SET late_fee_applied=1 WHERE id=?').run(inv.id);
  if (want < 1) return 0;
  const t = +inv.tax_rate || 0, base = Math.max(1, Math.round(want / (1 + t / 100)));
  let best = base, bestErr = Infinity;                                    // pick the line amount whose effect on the total (after tax) is closest to the fee
  for (let L = Math.max(1, base - 3); L <= base + 3; L++) { const delta = L + rnd((inv.subtotal + L) * t / 100) - inv.tax, err = Math.abs(delta - want); if (err < bestErr) { best = L; bestErr = err; } }
  const n = db.prepare('SELECT COUNT(*) n FROM invoice_items WHERE invoice_id=?').get(inv.id).n;
  db.prepare('INSERT INTO invoice_items (invoice_id,description,qty,unit_price,sort) VALUES (?,?,?,?,?)').run(inv.id, `${co.late_fee_label || 'Late fee'} (${+co.late_fee_percent}%)`, 1, best, n);
  logEvent(inv.id, 'late_fee', `${money(best, inv.currency, inv.locale)} added (${+co.late_fee_percent}% of the balance, ${co.late_fee_days} days after the due date)`);
  return best;
});
function runLateFees() {
  let n = 0;
  for (const co of db.prepare('SELECT * FROM companies WHERE late_fee_on=1 AND late_fee_percent>0').all()) {
    const days = Math.max(0, +co.late_fee_days || 0);
    for (const inv of listInvoices("WHERE i.company_id=? AND i.status='sent' AND i.late_fee_applied=0 AND i.late_fee_off=0", co.id)) {
      if (inv.balance <= 0) continue;
      const overdue = Math.round((Date.parse(today()) - Date.parse(inv.due_date)) / 864e5);
      if (overdue > days) { applyLateFee(inv, co); n++; }
    }
  }
  return n;
}
api.get('/audit', wrap((req, res) => {           // administrators only (no permission rule → admin-only by default)
  const before = +req.query.before || 9e15, limit = Math.min(+req.query.limit || 100, 500), q = `%${String(req.query.q || '').replace(/[%_]/g, '')}%`;
  res.json(db.prepare('SELECT * FROM audit_log WHERE id<? AND (user_name LIKE ? OR action LIKE ? OR detail LIKE ?) ORDER BY id DESC LIMIT ?').all(before, q, q, q, limit));
}));
api.delete('/users/:id', wrap((req, res) => {
  const me = authUser(req), u = userRow(+req.params.id);
  if (!u) throw bad('Not found', 404);
  if (u.id === me.id) throw bad('You cannot delete your own account');
  if (u.is_admin && !me.is_admin) throw bad('Only an administrator can delete an administrator', 403);
  if (u.is_admin && u.active && adminCount(u.id) === 0) throw bad('There must always be at least one active administrator');
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id); db.prepare('DELETE FROM users WHERE id=?').run(u.id);
  res.json({ ok: true });
}));
const cleanPerms = p => {
  if (!p || typeof p !== 'object') throw bad('Permissions are required');
  const out = {}; for (const a of AREAS) { const v = p[a] ?? 'none'; if (!(v in LEVEL)) throw bad(`Invalid level for ${a}`); out[a] = v; } return out;
};
const needAdmin = req => { if (!authUser(req).is_admin) throw bad('Only an administrator can manage groups', 403); };
api.get('/groups', wrap((req, res) => res.json({ areas: AREAS, groups: db.prepare('SELECT * FROM user_groups ORDER BY is_admin DESC, name').all().map(groupJson) })));
api.post('/groups', wrap((req, res) => {
  needAdmin(req);
  const name = S.str(60, true)(req.body.name);
  if (db.prepare('SELECT 1 FROM user_groups WHERE name=?').get(name)) throw bad('A group with that name already exists', 409);
  res.json({ id: db.prepare('INSERT INTO user_groups (name,perms) VALUES (?,?)').run(name, JSON.stringify(cleanPerms(req.body.perms))).lastInsertRowid });
}));
api.put('/groups/:id', wrap((req, res) => {
  needAdmin(req);
  const g = db.prepare('SELECT * FROM user_groups WHERE id=?').get(+req.params.id); if (!g) throw bad('Not found', 404);
  if (g.is_admin) throw bad('The Administrators group always has full access and cannot be changed');
  const name = req.body.name !== undefined ? S.str(60, true)(req.body.name) : g.name;
  if (db.prepare('SELECT 1 FROM user_groups WHERE name=? AND id<>?').get(name, g.id)) throw bad('A group with that name already exists', 409);
  db.prepare('UPDATE user_groups SET name=?, perms=? WHERE id=?').run(name, req.body.perms ? JSON.stringify(cleanPerms(req.body.perms)) : g.perms, g.id);
  db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE group_id=?)').run(g.id);   // members pick up the new permissions at next sign-in
  res.json({ ok: true });
}));
api.delete('/groups/:id', wrap((req, res) => {
  needAdmin(req);
  const g = db.prepare('SELECT * FROM user_groups WHERE id=?').get(+req.params.id); if (!g) throw bad('Not found', 404);
  if (g.is_admin) throw bad('The Administrators group cannot be deleted');
  if (db.prepare('SELECT 1 FROM users WHERE group_id=?').get(g.id)) throw bad('Move this group\'s members to another group first');
  db.prepare('DELETE FROM user_groups WHERE id=?').run(g.id); res.json({ ok: true });
}));

// ---------- backups ----------
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'backups');
fs.mkdirSync(BACKUP_DIR, { recursive: true });
const backupName = /^crm-\d{8}-\d{6}\.db$/;
const listBackups = () => fs.readdirSync(BACKUP_DIR).filter(f => backupName.test(f)).sort().reverse()
  .map(f => ({ name: f, size: fs.statSync(path.join(BACKUP_DIR, f)).size, created: fs.statSync(path.join(BACKUP_DIR, f)).mtime.toISOString() }));
async function makeBackup() {
  const nameAt = d => `crm-${d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}.db`;
  let when = new Date(), file = nameAt(when);
  while (fs.existsSync(path.join(BACKUP_DIR, file))) { when = new Date(when.getTime() + 1000); file = nameAt(when); }     // never overwrite an existing backup
  await db.backup(path.join(BACKUP_DIR, file));            // consistent online snapshot
  const keep = Math.max(1, +getSettings().backup_keep || 30);
  for (const b of listBackups().slice(keep)) fs.unlinkSync(path.join(BACKUP_DIR, b.name));
  return file;
}
api.get('/backups', wrap((req, res) => res.json({ dir: BACKUP_DIR, backups: listBackups() })));
api.post('/backups', wrap(async (req, res) => res.json({ file: await makeBackup() })));
api.get('/backups/:name', wrap((req, res, next) => {
  if (req.params.name === 'drive') return next();            // the Google Drive backup settings are served further down
  if (!backupName.test(req.params.name) || !fs.existsSync(path.join(BACKUP_DIR, req.params.name))) throw bad('Not found', 404);
  res.download(path.join(BACKUP_DIR, req.params.name));
}));
// ---------- import data from an older copy (an uploaded crm.db, or one of this server's own backups) ----------
let importing = false;
const keyFrom = t => { t = String(t || '').trim(); if (!t) return null; return /^[0-9a-f]{64}$/i.test(t) ? Buffer.from(t, 'hex') : crypto.createHash('sha256').update(t).digest(); };
const IMPORT_TABLES = ['users', 'companies', 'organizations', 'contacts', 'projects', 'time_entries', 'quotes', 'invoices', 'payments', 'expenses', 'recurring', 'activities', 'deals', 'contact_points', 'saved_reports', 'report_schedules'];
const countTables = h => Object.fromEntries(IMPORT_TABLES.map(t => { try { return [t, h.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n]; } catch { return [t, null]; } }));
function openSource(file) {                                  // validate before anything is touched
  const fd = fs.openSync(file, 'r'), head = Buffer.alloc(16); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
  if (head.toString('latin1') !== 'SQLite format 3\0') throw bad('That is not a CRM database file. Choose the crm.db file from the old data folder, or one of its backups.');
  let h; try { h = new (require('better-sqlite3'))(file, { readonly: true, fileMustExist: true }); } catch (e) { throw bad('Could not open that file: ' + e.message); }
  try { if (h.pragma('quick_check', { simple: true }) !== 'ok') throw bad('That database file is damaged. Try a different backup.'); } catch (e) { h.close(); throw e.status ? e : bad('That database file is damaged.'); }
  const c = countTables(h); if (c.users === null || c.contacts === null || c.invoices === null) { h.close(); throw bad('That file does not look like a database from this CRM.'); }
  return { h, counts: c };
}
api.post('/data/import', express.raw({ type: 'application/octet-stream', limit: '250mb' }), wrap(async (req, res) => {
  const me = authUser(req), q = req.query, dry = q.dry === '1';
  if (importing) throw bad('An import is already running', 409);
  let file, cleanup = () => { };
  if (q.backup) {                                                    // restore one of this server's own backups
    if (!backupName.test(String(q.backup)) || !fs.existsSync(path.join(BACKUP_DIR, q.backup))) throw bad('That backup was not found', 404);
    file = path.join(dataDir, `import-${process.pid}-${Date.now()}.tmp`); fs.copyFileSync(path.join(BACKUP_DIR, q.backup), file); cleanup = () => fs.rmSync(file, { force: true });   // work on a copy, so pruning old backups can never remove it mid-restore
  } else {
    if (!Buffer.isBuffer(req.body) || req.body.length < 100) throw bad('Choose the old crm.db file first');
    file = path.join(dataDir, `import-${process.pid}-${Date.now()}.tmp`); fs.writeFileSync(file, req.body, { mode: 0o600 }); cleanup = () => fs.rmSync(file, { force: true });
  }
  let src;
  try {
    src = openSource(file);
    if (dry) return res.json({ ok: true, old: src.counts, current: countTables(db) });
    if (!bcrypt.compareSync(String(req.get('x-confirm-password') || ''), db.prepare('SELECT password_hash FROM users WHERE id=?').get(me.id).password_hash)) throw bad('Your password is not right', 403);
    importing = true; src.h.close(); src = null;
    const safety = await makeBackup();                              // snapshot of what is here now: it can be restored from the Backups list
    const oldKey = keyFrom(req.get('x-old-secret')), keys = [oldKey, SECRET_KEY].filter(Boolean);
    db.prepare('ATTACH DATABASE ? AS old').run(file);
    let dropped = [];
    try {
      db.pragma('foreign_keys = OFF');
      db.transaction(() => {
        const mainT = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name), oldT = new Set(db.prepare("SELECT name FROM old.sqlite_master WHERE type='table'").all().map(r => r.name));
        for (const t of mainT) {
          if (['sessions', 'audit_log'].includes(t) || !oldT.has(t)) continue;                       // sign-ins and this server's activity log stay as they are
          const have = db.prepare(`PRAGMA main.table_info(${t})`).all().map(c => c.name), had = new Set(db.prepare(`PRAGMA old.table_info(${t})`).all().map(c => c.name)), cols = have.filter(c => had.has(c));
          if (!cols.length) continue;
          db.exec(`DELETE FROM main.${t}`); db.exec(`INSERT INTO main.${t} (${cols.map(c => '"' + c + '"').join(',')}) SELECT ${cols.map(c => '"' + c + '"').join(',')} FROM old.${t}`);
        }
        for (const r of db.prepare("SELECT key,value FROM settings WHERE key LIKE 'int\\_%' ESCAPE '\\' AND value LIKE 'v1:%'").all()) {   // saved passwords/keys: re-lock them with this server's key
          let plain = ''; for (const k of keys) { plain = unsealWith(k, r.value); if (plain) break; }
          if (plain) db.prepare('UPDATE settings SET value=? WHERE key=?').run(seal(plain), r.key); else { db.prepare('DELETE FROM settings WHERE key=?').run(r.key); dropped.push(r.key.replace(/^int_/, '')); }
        }
        for (const t of ['deals', 'contact_points']) if (!oldT.has(t)) db.exec(`DELETE FROM ${t}`);                 // an older version without leads or extra phones: nothing from the current copy should be left pointing at replaced people
        if (!oldT.has('organizations')) db.exec('DELETE FROM organizations');                       // an older version without organizations: build them from the company names
        db.prepare('DELETE FROM sessions').run();
        db.exec('UPDATE contacts SET organization_id=NULL WHERE organization_id IS NOT NULL AND organization_id NOT IN (SELECT id FROM organizations)');
        upgradeParts(); upgradeNames(); groupOrganizations();
        if (db.pragma('foreign_key_check').length) throw bad('The old data has links that do not line up, so nothing was changed.');
      })();
    } finally { db.pragma('foreign_keys = ON'); try { db.exec('DETACH DATABASE old'); } catch { } }
    applyIntegrations();
    const after = countTables(db); audit('data_import', { user: me, detail: `from ${q.backup || 'upload'}: ${after.contacts} contacts, ${after.invoices} invoices; safety backup ${safety}`, status: 200, ip: req.ip });
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
    res.json({ ok: true, current: after, safety_backup: safety, secrets_dropped: [...new Set(dropped)], signout: true });
  } catch (e) { if (e.status) throw e; throw bad('Import failed and nothing was changed: ' + e.message, 500); }
  finally { importing = false; try { src && src.h.close(); } catch { } cleanup(); }
}));
// ---------- Google Drive backups: a full copy to your own Drive, and a readable copy of each company's data to that company's Drive ----------
const DRIVE_API = () => process.env.DRIVE_API_URL || 'https://www.googleapis.com/drive/v3', DRIVE_UP = () => process.env.DRIVE_UPLOAD_URL || 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file openid email';          // drive.file: the CRM can only see files and folders it created itself
const dKey = (t, k) => `bkd_${t}_${k}`, dGet = (t, k) => String(getSettings()[dKey(t, k)] || ''), dSecret = (t, k) => unseal(getSettings()[dKey(t, k)]);
const driveTargets = () => [{ id: 'all', name: 'Everything (full backup)' }, ...db.prepare('SELECT id,name FROM companies ORDER BY id').all().map(c => ({ id: String(c.id), name: c.name }))];
const driveTarget = t => { const x = driveTargets().find(y => y.id === String(t)); if (!x) throw bad('Backup target not found', 404); return x; };
const driveAdmin = () => { if (!actor.getStore()?.is_admin) throw bad('Only an administrator can change backup settings', 403); };
const driveBusy = new Set();
function driveView(x) {
  const ok = dGet(x.id, 'last_ok'), connected = !!dSecret(x.id, 'refresh') && !!dGet(x.id, 'email');
  return { id: x.id, name: x.name, client_id: dGet(x.id, 'client_id'), secret_set: !!dSecret(x.id, 'client_secret'), connected, email: connected ? dGet(x.id, 'email') : '', on: dGet(x.id, 'on') === '1',
    last_at: dGet(x.id, 'last_at'), last_ok: ok === '' ? null : ok === '1', last_msg: dGet(x.id, 'last_msg'), folder_url: dGet(x.id, 'folder') ? `https://drive.google.com/drive/folders/${dGet(x.id, 'folder')}` : '', busy: driveBusy.has(x.id) };
}
async function gfetch(url, opts = {}) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(120000) });
  if (!r.ok) { let m = ''; try { const j = await r.json(); m = (j.error && (j.error.message || j.error)) || j.error_description || ''; } catch { } const e = new Error(typeof m === 'string' && m ? m : `Google returned ${r.status}`); e.status = r.status; throw e; }
  return r;
}
const driveWhy = e => /invalid_grant|invalid_client|unauthorized_client|Token has been expired|revoked/i.test(e.message) || e.status === 401 ? 'Google no longer accepts the saved sign-in. Sign in again.'
  : e.status === 403 && /storageQuota|quota/i.test(e.message) ? 'That Google Drive is full.' : e.status === 403 ? 'Google refused access. Check that the Google Drive API is turned on for this Google app, then sign in again. (' + e.message.slice(0, 120) + ')'
  : /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|fetch failed|timeout/i.test(e.message + (e.cause ? e.cause.code : '')) ? 'Could not reach Google. Try again in a little while.' : e.message.slice(0, 200);
async function driveToken(t) {
  const r = await fetch(oauthTokenUrl('google', {}), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(20000),
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: dSecret(t, 'refresh'), client_id: dGet(t, 'client_id'), client_secret: dSecret(t, 'client_secret') }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw Object.assign(new Error(j.error_description || j.error || 'refused'), { status: r.status === 400 ? 401 : r.status });
  return j.access_token;
}
async function driveFolder(t, tok) {
  const H = { authorization: 'Bearer ' + tok }, have = dGet(t, 'folder');
  if (have) { try { const f = await (await gfetch(`${DRIVE_API()}/files/${encodeURIComponent(have)}?fields=id,trashed`, { headers: H })).json(); if (!f.trashed) return have; } catch (e) { if (e.status !== 404) throw e; } }
  const q = encodeURIComponent("name='CRM Backups' and mimeType='application/vnd.google-apps.folder' and trashed=false");
  let id = ((await (await gfetch(`${DRIVE_API()}/files?q=${q}&fields=files(id)&pageSize=1`, { headers: H })).json()).files || [])[0]?.id;
  if (!id) id = (await (await gfetch(`${DRIVE_API()}/files?fields=id`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'CRM Backups', mimeType: 'application/vnd.google-apps.folder' }) })).json()).id;
  setSetting(dKey(t, 'folder'), id); return id;
}
async function driveUpload(tok, folder, name, buf, mime) {
  const b = 'crm' + crypto.randomBytes(12).toString('hex');
  const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [folder] })}\r\n--${b}\r\nContent-Type: ${mime}\r\n\r\n`), buf, Buffer.from(`\r\n--${b}--`)]);
  return (await gfetch(`${DRIVE_UP()}/files?uploadType=multipart&fields=id,name,size`, { method: 'POST', headers: { authorization: 'Bearer ' + tok, 'content-type': `multipart/related; boundary=${b}` }, body })).json();
}
async function drivePrune(tok, folder, prefix, ext, keep) {          // keeps the newest `keep` backups this CRM made; older ones go to the Drive bin, and nothing else in the folder is touched
  const H = { authorization: 'Bearer ' + tok }, q = encodeURIComponent(`'${folder}' in parents and trashed=false`);
  const files = ((await (await gfetch(`${DRIVE_API()}/files?q=${q}&orderBy=createdTime%20desc&pageSize=1000&fields=files(id,name)`, { headers: H })).json()).files || []).filter(f => f.name.startsWith(prefix) && f.name.endsWith(ext));
  for (const f of files.slice(keep)) await gfetch(`${DRIVE_API()}/files/${encodeURIComponent(f.id)}?fields=id`, { method: 'PATCH', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
}
function companyExport(id) {       // everything that belongs to one company, as readable JSON. Shared organisations are included by name and address, but not their notes, which may mention other companies.
  const co = db.prepare('SELECT * FROM companies WHERE id=?').get(id); delete co.logo; delete co.cal_token;
  const mine = 'SELECT id FROM contacts WHERE company_id=?', inv = 'SELECT id FROM invoices WHERE company_id=?', qs = 'SELECT id FROM quotes WHERE company_id=?', prj = `SELECT id FROM projects WHERE contact_id IN (${mine})`, deals = 'SELECT id FROM deals WHERE company_id=?';
  const q = (sql, n = 1) => db.prepare(sql).all(...Array(n).fill(id));
  const data = {
    contacts: q('SELECT * FROM contacts WHERE company_id=?'),
    organizations: q(`SELECT * FROM organizations WHERE id IN (SELECT organization_id FROM contacts WHERE company_id=? AND organization_id IS NOT NULL)`),
    contact_points: q(`SELECT * FROM contact_points WHERE contact_id IN (${mine})`),
    projects: q(`SELECT * FROM projects WHERE id IN (${prj})`),
    time_entries: q(`SELECT * FROM time_entries WHERE project_id IN (${prj})`),
    deals: q('SELECT * FROM deals WHERE company_id=?'),
    activities: q(`SELECT * FROM activities WHERE contact_id IN (${mine}) OR project_id IN (${prj}) OR deal_id IN (${deals})`, 3),
    quotes: q('SELECT * FROM quotes WHERE company_id=?'),
    quote_items: q(`SELECT * FROM quote_items WHERE quote_id IN (${qs})`),
    invoices: q('SELECT * FROM invoices WHERE company_id=?'),
    invoice_items: q(`SELECT * FROM invoice_items WHERE invoice_id IN (${inv})`),
    payments: q(`SELECT * FROM payments WHERE invoice_id IN (${inv})`),
    invoice_events: q(`SELECT * FROM invoice_events WHERE invoice_id IN (${inv})`),
    expenses: q('SELECT * FROM expenses WHERE company_id=?'),
    recurring: q(`SELECT * FROM recurring WHERE contact_id IN (${mine})`),
  };
  const counts = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length]));
  return { app: 'CRM', kind: 'company-backup', version: 1, created_at: new Date().toISOString(), note: 'A readable copy of one company\'s data. Amounts are in minor units (cents or pence). To restore everything, use the full backup instead.', company: co, counts, data };
}
const slugOf = n => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'company';
async function runDriveBackup(t) {
  const x = driveTarget(t); t = x.id;
  if (!dSecret(t, 'refresh')) throw bad('Sign in with Google first');
  if (driveBusy.has(t)) throw bad('A backup is already running');
  driveBusy.add(t);
  try {
    const tok = await driveToken(t), folder = await driveFolder(t, tok), keep = Math.max(1, +getSettings().backup_keep || 30), stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    let name, buf, mime, prefix, ext;
    if (t === 'all') { const f = await makeBackup(); name = f.replace(/^crm-/, 'crm-full-'); buf = fs.readFileSync(path.join(BACKUP_DIR, f)); mime = 'application/vnd.sqlite3'; prefix = 'crm-full-'; ext = '.db'; }
    else { prefix = slugOf(x.name) + '-'; ext = '.json'; name = `${prefix}${stamp}.json`; buf = Buffer.from(JSON.stringify(companyExport(+t), null, 1)); mime = 'application/json'; }
    const up = await driveUpload(tok, folder, name, buf, mime);
    await drivePrune(tok, folder, prefix, ext, keep).catch(e => console.error('drive prune', e.message));
    for (const [k, v] of [['last_at', new Date().toISOString()], ['last_ok', '1'], ['last_msg', `${name} (${Math.max(1, Math.round(buf.length / 1024))} KB)`]]) setSetting(dKey(t, k), v);
    audit('drive_backup', { user: actor.getStore() || { name: 'scheduled' }, detail: `${t}: ${name}`, status: 200 });
    return { name: up.name || name, size: buf.length };
  } catch (e) {
    const msg = driveWhy(e); for (const [k, v] of [['last_at', new Date().toISOString()], ['last_ok', '0'], ['last_msg', msg]]) setSetting(dKey(t, k), v);
    throw bad('Backup to Google Drive failed. ' + msg, 502);
  } finally { driveBusy.delete(t); }
}
async function driveCallback(req, res, st) {
  const back = (k, v) => res.redirect(`/#/settings?${k}=${encodeURIComponent(String(v).slice(0, 200))}`), t = st.target, code = String(req.query.code || '');
  if (req.query.error) return back('drive_error', req.query.error_description || req.query.error);
  if (!code || !dSecret(t, 'client_secret')) return back('drive_error', 'The sign-in did not complete. Start again.');
  try {
    const r = await fetch(oauthTokenUrl('google', {}), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: `${cfg.BASE_URL}/oauth/callback`, client_id: dGet(t, 'client_id'), client_secret: dSecret(t, 'client_secret'), code_verifier: st.verifier }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error_description || j.error || 'Google refused the request');
    if (!j.refresh_token) throw new Error('Google did not allow ongoing access. Remove this app from your Google account\'s connected apps and try again.');
    let email = ''; try { const pl = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64url').toString()); email = String(pl.email || ''); } catch { }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Could not read the email address of the account you signed in with');
    setSetting(dKey(t, 'refresh'), seal(j.refresh_token)); setSetting(dKey(t, 'email'), email); setSetting(dKey(t, 'on'), '1'); setSetting(dKey(t, 'folder'), '');
    back('drive', email);
  } catch (e) { back('drive_error', e.message); }
}
api.get('/backups/drive', wrap((req, res) => { driveAdmin(); res.json({ redirect_uri: `${cfg.BASE_URL}/oauth/callback`, https: cfg.SECURE, keep: Math.max(1, +getSettings().backup_keep || 30), targets: driveTargets().map(driveView) }); }));
api.put('/backups/drive/:t', wrap((req, res) => {
  driveAdmin(); const x = driveTarget(req.params.t), t = x.id, b = req.body || {};
  if (b.client_id !== undefined) { const v = String(b.client_id).trim(); if (v.length > 300 || /\s/.test(v)) throw bad('That client ID is not valid'); if (v !== dGet(t, 'client_id')) { for (const k of ['refresh', 'email', 'folder']) setSetting(dKey(t, k), ''); } setSetting(dKey(t, 'client_id'), v); }
  if (b.reuse_from) { const f = driveTarget(b.reuse_from).id; if (!dSecret(f, 'client_secret')) throw bad('That target has no saved Google app'); setSetting(dKey(t, 'client_id'), dGet(f, 'client_id')); setSetting(dKey(t, 'client_secret'), seal(dSecret(f, 'client_secret'))); for (const k of ['refresh', 'email', 'folder']) setSetting(dKey(t, k), ''); }
  if (b.client_secret) { const v = String(b.client_secret).trim(); if (!/^[^\r\n\s]{1,500}$/.test(v)) throw bad('That client secret is not valid'); setSetting(dKey(t, 'client_secret'), seal(v)); }
  if (b.on !== undefined) setSetting(dKey(t, 'on'), S.bool(b.on) ? '1' : '0');
  res.json(driveView(x));
}));
api.post('/backups/drive/:t/oauth/start', wrap((req, res) => {
  driveAdmin(); const t = driveTarget(req.params.t).id;
  if (!dGet(t, 'client_id') || !dSecret(t, 'client_secret')) throw bad('Save the client ID and client secret first');
  for (const [k, v] of oauthStates) if (v.exp < Date.now()) oauthStates.delete(k);
  const state = crypto.randomBytes(24).toString('hex'), verifier = crypto.randomBytes(48).toString('base64url');
  oauthStates.set(state, { provider: 'google', purpose: 'drive', target: t, verifier, exp: Date.now() + 10 * 60e3 });
  const q = new URLSearchParams({ client_id: dGet(t, 'client_id'), redirect_uri: `${cfg.BASE_URL}/oauth/callback`, response_type: 'code', scope: DRIVE_SCOPE, state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...OAUTH.google.extra });
  res.json({ url: OAUTH.google.auth() + '?' + q });
}));
api.post('/backups/drive/:t/disconnect', wrap((req, res) => { driveAdmin(); const x = driveTarget(req.params.t); for (const k of ['refresh', 'email', 'folder', 'on', 'last_at', 'last_ok', 'last_msg']) setSetting(dKey(x.id, k), ''); res.json(driveView(x)); }));
api.post('/backups/drive/:t/run', wrap(async (req, res) => { driveAdmin(); const r = await runDriveBackup(req.params.t); res.json({ ...r, target: driveView(driveTarget(req.params.t)) }); }));
const driveDaily = async () => {
  for (const x of driveTargets()) {
    if (!dSecret(x.id, 'refresh') || dGet(x.id, 'on') !== '1' || driveBusy.has(x.id)) continue;
    const last = Date.parse(dGet(x.id, 'last_at')) || 0, failed = dGet(x.id, 'last_ok') === '0';
    if (Date.now() - last < (failed ? 6 : 23) * 3600e3) continue;          // once a day; after a failure, try again after six hours rather than every hour
    try { await runDriveBackup(x.id); } catch (e) { console.error('drive backup', x.name, e.message); }
  }
};
const dailyBackup = async () => { try { const b = listBackups()[0]; if (!b || Date.now() - Date.parse(b.created) > 23 * 3600e3) await makeBackup(); } catch (e) { console.error('backup failed', e); } };

// ---------- CSV export ----------
const csvCell = v => {
  v = v == null ? '' : String(v); if (/^[=+@\t\r]/.test(v) || /^-(?![\d.]+$)/.test(v)) v = "'" + v;   /* stop spreadsheet formula injection */
  return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const toCSV = rows => rows.length ? [Object.keys(rows[0]).join(','), ...rows.map(r => Object.values(r).map(csvCell).join(','))].join('\r\n') : '';
const EXPORTS = {
  organizations: () => db.prepare('SELECT id,name,website,phone,street,address2,city,region,postcode,country,tax_id,notes,created_at FROM organizations ORDER BY name').all(),
  contacts: () => db.prepare('SELECT id,(SELECT name FROM companies WHERE id=contacts.company_id) AS billed_by,name,first_name,last_name,job_title,company,email,phone,address,street,address2,city,region,postcode,country,currency,locale,tax_id,rate/100.0 AS hourly_rate,terms_days,status,notes,created_at FROM contacts').all(),
  projects: () => db.prepare(`SELECT p.id,c.name AS client,c.company,p.name,p.status,p.rate/100.0 AS hourly_rate,p.budget/100.0 AS budget,p.start_date,p.due_date,p.notes FROM projects p JOIN contacts c ON c.id=p.contact_id`).all(),
  time: () => db.prepare(`SELECT t.id,t.date,c.name AS client,c.company,p.name AS project,t.hours,t.rate/100.0 AS rate,t.description,i.number AS invoice FROM time_entries t JOIN projects p ON p.id=t.project_id JOIN contacts c ON c.id=p.contact_id LEFT JOIN invoices i ON i.id=t.billed_invoice_id ORDER BY t.date`).all(),
  invoices: () => listInvoices().map(i => ({ issued_by: i.issuer, number: i.number, client: i.contact_name, company: i.contact_company, issue_date: i.issue_date, due_date: i.due_date, status: i.display_status, currency: i.currency,
    subtotal: i.subtotal / 100, tax_label: i.tax_label, tax_rate: i.tax_rate, tax: i.tax / 100, total: i.total / 100, paid: i.paid / 100, balance: i.balance / 100, fx_rate_to_base: i.fx_rate })),
  invoice_lines: () => db.prepare(`SELECT (SELECT name FROM companies WHERE id=i.company_id) AS issued_by,i.number AS invoice,it.description,it.qty,it.unit_price/100.0 AS unit_price,line_amt(it.qty,it.unit_price)/100.0 AS amount FROM invoice_items it JOIN invoices i ON i.id=it.invoice_id ORDER BY i.id,it.sort`).all(),
  payments: () => db.prepare(`SELECT p.date,(SELECT name FROM companies WHERE id=i.company_id) AS issued_by,i.number AS invoice,c.name AS client,i.currency,p.amount/100.0 AS amount,p.method,p.reference FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN contacts c ON c.id=i.contact_id ORDER BY p.date`).all(),
  expenses: () => db.prepare(`SELECT e.date,(SELECT name FROM companies WHERE id=e.company_id) AS company,e.vendor,e.category,e.currency,e.amount/100.0 AS amount,e.notes FROM expenses e ORDER BY e.date`).all(),
  activities: () => db.prepare(`SELECT a.date,a.type,COALESCE(c.name,'') AS person,COALESCE(o.name,'') AS organization,COALESCE(p.name,'') AS project,COALESCE(d.title,'') AS lead,a.text,a.due_date,a.done,a.pinned,a.by FROM activities a LEFT JOIN contacts c ON c.id=a.contact_id LEFT JOIN organizations o ON o.id=a.organization_id LEFT JOIN projects p ON p.id=a.project_id LEFT JOIN deals d ON d.id=a.deal_id WHERE a.type<>'system' ORDER BY a.date`).all(),
  deals: () => db.prepare(`SELECT d.id,d.title,d.stage,COALESCE(c.first_name,d.lead_first_name) AS first_name,COALESCE(c.last_name,d.lead_last_name) AS last_name,COALESCE(c.name,d.lead_name) AS person,COALESCE(o.name,d.lead_company) AS organization,COALESCE(NULLIF(d.lead_email,''),c.email,'') AS email,d.lead_phone AS phone,d.value/100.0 AS value,d.currency,d.source,d.expected_close,d.next_step,d.next_step_date,d.lost_reason,d.created_at,d.closed_at FROM deals d LEFT JOIN contacts c ON c.id=d.contact_id LEFT JOIN organizations o ON o.id=d.organization_id ORDER BY d.id`).all(),
};
api.get('/export/invoices.csv', wrap((req, res) => {     // follows the same search and filters as the Invoices screen
  const rows = filterInvoices(invBase(req), req.query), items = db.prepare('SELECT invoice_id, description, details, qty, unit_price FROM invoice_items ORDER BY invoice_id, sort, id').all(), by = {};
  for (const it of items) (by[it.invoice_id] ??= []).push(`${it.description}${it.details ? ' — ' + it.details.replace(/\s+/g, ' ') : ''} (${+it.qty} x ${(it.unit_price / 100).toFixed(2)})`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="invoices-${today()}.csv"`);
  res.send('\ufeff' + toCSV(rows.map(i => ({ issued_by: i.issuer, number: i.number, client: i.contact_name, company: i.contact_company, issue_date: i.issue_date, due_date: i.due_date, status: i.display_status, currency: i.currency,
    subtotal: i.subtotal / 100, tax_label: i.tax_label, tax_rate: i.tax_rate, tax: i.tax / 100, total: i.total / 100, paid: i.paid / 100, balance: i.balance / 100, fx_rate_to_base: i.fx_rate, items: (by[i.id] || []).join('; ') }))));
}));
api.get('/export/:table.csv', wrap((req, res) => {
  const fn = EXPORTS[req.params.table]; if (!fn) throw bad('Unknown export', 404);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.table.replace(/[^\w-]/g, '')}-${today()}.csv"`);
  res.send('﻿' + toCSV(fn()));
}));

// ---------- PDF ----------
const PDFDocument = require('pdfkit');
const FONT_DIR = path.join(__dirname, 'fonts');
// Helvetica only covers Western European text; if a document contains anything else (Greek, Polish, ₹…) switch that whole PDF to the bundled DejaVu Sans
const needsUnicode = (...t) => /[^\x00-\xff\u2013\u2014\u2018\u2019\u201a\u201c\u201d\u201e\u2020\u2021\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]/.test(t.join(' '));
function setupFonts(doc, ...texts) {
  const F = { r: 'Helvetica', b: 'Helvetica-Bold' };
  if (needsUnicode(...texts) && fs.existsSync(path.join(FONT_DIR, 'DejaVuSans.ttf'))) {
    doc.registerFont('Sans', path.join(FONT_DIR, 'DejaVuSans.ttf')); doc.registerFont('Sans-Bold', path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'));
    F.r = 'Sans'; F.b = 'Sans-Bold';
  }
  return F;
}

// ---------- credit notes: reduce what a client owes on a sent invoice (a refund is recorded separately as a negative payment) ----------
function creditTotals(id) {
  const cn = db.prepare('SELECT tax_rate FROM credit_notes WHERE id=?').get(id) || { tax_rate: 0 };
  const subtotal = Math.round(db.prepare('SELECT COALESCE(SUM(line_amt(qty,unit_price)),0) s FROM credit_items WHERE credit_id=?').get(id).s);
  const tax = rnd(subtotal * cn.tax_rate / 100); return { subtotal, tax, total: subtotal + tax };
}
function nextCreditNumber(companyId) {
  const co = getCompany(companyId); let n = co.next_credit_number || 1, num;
  do { num = (co.credit_prefix || 'CN-') + n++; } while (db.prepare('SELECT 1 FROM credit_notes WHERE company_id=? AND number=?').get(co.id, num));
  db.prepare('UPDATE companies SET next_credit_number=? WHERE id=?').run(n, co.id); return num;
}
const creditOut = id => {
  const c = db.prepare('SELECT cn.*, i.number AS invoice_number, i.token AS invoice_token, ct.name AS contact_name, ct.company AS contact_company, ct.locale AS locale FROM credit_notes cn JOIN invoices i ON i.id=cn.invoice_id JOIN contacts ct ON ct.id=cn.contact_id WHERE cn.id=?').get(id);
  if (!c) return null;
  c.items = db.prepare('SELECT * FROM credit_items WHERE credit_id=? ORDER BY sort,id').all(id); Object.assign(c, creditTotals(id));
  c.refunded = db.prepare("SELECT COALESCE(-SUM(amount),0) r FROM payments WHERE invoice_id=? AND method='refund' AND reference LIKE ?").get(c.invoice_id, `refund-${id}-%`).r;
  return c;
};
api.post('/invoices/:id/credit-notes', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  if (!['sent', 'paid'].includes(inv.status)) throw bad('Credit notes can only be issued against a sent or paid invoice');
  const items = lineItems(req.body.items).filter(i => i.description.trim() || i.unit_price);
  if (!items.length) throw bad('Add at least one line to credit');
  if (items.some(i => !(i.qty > 0) || i.unit_price < 0)) throw bad('Quantities must be above zero and prices cannot be negative');
  const date = blank(req.body.date) ? today() : S.date()(req.body.date);
  const tax_rate = inv.tax_rate, sub = items.reduce((a, i) => a + lineAmt(i.qty, i.unit_price), 0), total = sub + rnd(sub * tax_rate / 100);
  if (total <= 0) throw bad('The credit must be more than zero');
  if (total > inv.total - inv.credited) throw bad(`That is more than can still be credited (${money(inv.total - inv.credited, inv.currency, inv.locale)})`);
  const id = db.transaction(() => {
    const r = db.prepare('INSERT INTO credit_notes (company_id,number,invoice_id,contact_id,date,currency,tax_rate,tax_label,reason,notes,token) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(inv.company_id, nextCreditNumber(inv.company_id), inv.id, inv.contact_id, date, inv.currency, tax_rate, inv.tax_label, S.str(500)(req.body.reason), S.str(5000)(req.body.notes), token(16));
    const ins = db.prepare('INSERT INTO credit_items (credit_id,description,details,qty,unit_price,sort) VALUES (?,?,?,?,?,?)');
    items.forEach((it, i) => ins.run(r.lastInsertRowid, it.description || 'Credit', it.details || '', it.qty, Math.round(it.unit_price), i));
    return r.lastInsertRowid;
  })();
  const cn = creditOut(id); logEvent(inv.id, 'credit', `${cn.number} for ${money(cn.total, inv.currency, inv.locale)}`); resync(inv.id);
  res.json({ id, number: cn.number });
}));
api.get('/credit-notes', wrap((req, res) => {
  const co = scope(req);
  res.json(db.prepare('SELECT id FROM credit_notes WHERE (? IS NULL OR company_id=?) ORDER BY date DESC, id DESC LIMIT 500').all(co, co).map(r => creditOut(r.id)).map(({ items, ...c }) => c));
}));
api.get('/credit-notes/:id', wrap((req, res) => { const c = creditOut(req.params.id); if (!c) throw bad('Not found', 404); res.json(c); }));
api.post('/credit-notes/:id/refund', wrap((req, res) => {
  const c = creditOut(req.params.id); if (!c) throw bad('Not found', 404);
  const inv = getInvoiceBy('id', c.invoice_id), owed = Math.max(0, -inv.balance), amount = Math.round(+req.body.amount);
  if (!(amount > 0)) throw bad('Enter the amount you are refunding');
  if (amount > owed) throw bad(`Only ${money(owed, inv.currency, inv.locale)} has been paid beyond what is now owed on ${inv.number}, so that is the most you can refund`);
  if (!blank(req.body.date) && !isoDate(req.body.date)) throw bad('Invalid date');
  db.prepare("INSERT INTO payments (invoice_id,date,amount,method,reference) VALUES (?,?,?,'refund',?)").run(inv.id, req.body.date || today(), -amount, `refund-${c.id}-${token(4)}`);
  logEvent(inv.id, 'refund', `${money(amount, inv.currency, inv.locale)} refunded (${c.number})`); resync(inv.id); res.json({ ok: true });
}));
api.delete('/credit-notes/:id', wrap((req, res) => {
  const c = creditOut(req.params.id); if (!c) throw bad('Not found', 404);
  if (c.refunded > 0) throw bad('Money has been refunded against this credit note, so it cannot be deleted');
  db.prepare('DELETE FROM credit_notes WHERE id=?').run(c.id); logEvent(c.invoice_id, 'credit_removed', c.number); resync(c.invoice_id); res.json({ ok: true });
}));
api.get('/credit-notes/:id/pdf', wrap((req, res) => { const c = creditOut(req.params.id); if (!c) throw bad('Not found', 404); sendInvoicePdf(res, creditAsDoc(c)); }));
function creditAsDoc(c) { return { ...c, kind: 'credit', issue_date: c.date, due_date: c.date, status: 'credit', display_status: 'credit', notes: [c.reason && 'Reason: ' + c.reason, c.notes].filter(Boolean).join('\n'), balance: 0, paid: 0 }; }
api.post('/credit-notes/:id/email', wrap(async (req, res) => {
  const c = creditOut(req.params.id); if (!c) throw bad('Not found', 404);
  if (!mailOk(c.company_id)) throw bad('Email is not set up for this company');
  const to = parseRecipients(req.body.to); if (!to.length) throw bad('Add an email address');
  const co = getCompany(c.company_id), first = firstOf(db.prepare('SELECT * FROM contacts WHERE id=?').get(c.contact_id)), amount = money(c.total, c.currency, c.locale);
  const subject = S.str(300)(req.body.subject) || `Credit note ${c.number} from ${co.name}`;
  const body = S.str(5000)(req.body.body) || `Hi ${first},\n\nPlease find credit note ${c.number} for ${amount} against invoice ${c.invoice_number}.\n\nThank you,\n${co.name}`;
  const buf = await new Promise((resolve, reject) => { const pt = new PassThrough(), ch = []; pt.on('data', x => ch.push(x)); pt.on('end', () => resolve(Buffer.concat(ch))); pt.on('error', reject); sendInvoicePdf(pt, creditAsDoc(c)); });
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to, subject, ...mailParts(co, body, '', ''), attachments: [{ filename: `${c.number}.pdf`, content: buf, contentType: 'application/pdf' }] }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  logEvent(c.invoice_id, 'emailed', `credit note ${c.number} to ${to.join(', ')}`); logSentEmail({ contact_id: c.contact_id, to, subject, text: body, attach: `${c.number}.pdf` });
  res.json({ ok: true });
}));

function sendInvoicePdf(res, inv) {
  const isQuote = inv.kind === 'quote', isCredit = inv.kind === 'credit';
  const co = getCompany(inv.company_id), LO = layoutOf(co, inv._layout), label = LO.titles[isQuote ? 'quote' : isCredit ? 'credit' : 'invoice'], L = inv.locale, cur = inv.currency;
  const acc = LO.style === 'minimal' ? '#1c2330' : hexOk(co.accent) ? co.accent : '#3b6cf6';
  const items = inv._items || db.prepare(`SELECT * FROM ${isQuote ? 'quote_items WHERE quote_id' : isCredit ? 'credit_items WHERE credit_id' : 'invoice_items WHERE invoice_id'}=? ORDER BY sort,id`).all(inv.id);
  const c = inv._billTo || billTo(inv.contact_id);
  const pays = inv._pays || (isQuote || isCredit ? [] : db.prepare('SELECT * FROM payments WHERE invoice_id=? ORDER BY date').all(inv.id));
  const doc = new PDFDocument({ size: LO.paper, layout: 'portrait', margin: 50, info: { Title: `${label} ${inv.number}`, Author: co.name } });
  const F = setupFonts(doc, co.name, co.address, co.invoice_footer, co.terms_text, co.late_fee_label, c.name, c.company, c.address, inv.notes, inv.tax_label, items.map(i => i.description + ' ' + (i.details || '')).join(' '), co['bank_' + cur]);
  if (res.setHeader) { res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${inv.number.replace(/[^\w.-]/g, '_')}.pdf"`); }
  doc.pipe(res);
  const W = doc.page.width - 100, R = 50 + W, INK = '#1c2330', SOFT = '#667085', HAIR = '#e6e9f0';
  const mix = (hex, t) => { const n = parseInt(hex.slice(1), 16); return '#' + [16, 8, 0].map(sh => Math.round(((n >> sh) & 255) * t + 255 * (1 - t)).toString(16).padStart(2, '0')).join(''); };
  const TINT = LO.style === 'minimal' ? '#f4f5f7' : mix(acc, 0.09), GAP = LO.density === 'compact' ? 4 : 9, OFF = doc.page.height - 842;
  const topBar = () => { if (LO.top_bar) doc.rect(0, 0, doc.page.width, 7).fill(acc); };
  topBar();
  // letterhead: logo or company name on the left, document type and number on the right
  let ly = 44;
  if (co.logo && LO.show_logo) { try { doc.image(co.logo, 50, 38, { fit: [180, 56] }); ly = 100; } catch (e) { console.error('logo render', e.message); } }
  if (ly === 44) { doc.font(F.b).fontSize(18).fillColor(INK).text(co.name, 50, 42, { width: 280 }); ly = doc.y + 4; }
  else doc.font(F.b).fontSize(10).fillColor(INK).text(co.name, 50, ly - 2, { width: 280 });
  if (LO.show_company_details) doc.font(F.r).fontSize(8.5).fillColor(SOFT).text([co.address, co.email, LO.show_company_tax_id && co.tax_id && 'Tax ID: ' + co.tax_id].filter(Boolean).join('\n'), 50, doc.y + 2, { width: 260, lineGap: 1.5 });
  const headEnd = doc.y;
  doc.font(F.b).fontSize(9).fillColor(acc).text(label.toUpperCase(), 330, 44, { width: R - 330, align: 'right', characterSpacing: 2 });
  doc.font(F.b).fontSize(22).fillColor(INK).text(inv.number, 330, 58, { width: R - 330, align: 'right' });
  if (!LO.show_status) { /* no stamp */ } else if (inv.display_status === 'paid') doc.font(F.b).fontSize(9).fillColor('#14703a').text('PAID', 330, 88, { width: R - 330, align: 'right', characterSpacing: 1.5 });
  else if (inv.display_status === 'overdue' && !isQuote && !isCredit) doc.font(F.b).fontSize(9).fillColor('#a01919').text('OVERDUE', 330, 88, { width: R - 330, align: 'right', characterSpacing: 1.5 });
  // facts row: who it is for, the dates, and the amount that matters
  let y = Math.max(headEnd, 104) + 18;
  doc.moveTo(50, y).lineTo(R, y).lineWidth(0.75).strokeColor(HAIR).stroke();
  y += 14;
  const fy = y, cap = (t, x, w, al) => doc.font(F.b).fontSize(7.5).fillColor(SOFT).text(t.toUpperCase(), x, fy, { width: w, align: al || 'left', characterSpacing: 1 });
  cap(isCredit ? 'Credited to' : LO.labels.billed_to, 50, 200);
  doc.font(F.b).fontSize(10.5).fillColor(INK).text(c.company || c.name, 50, fy + 13, { width: 200 });
  doc.font(F.r).fontSize(9).fillColor(SOFT);
  if (c.company) doc.text(c.name, { width: 200 });
  if (c.address) doc.text(c.address, { width: 200, lineGap: 1 });
  if (c.tax_id && LO.show_client_tax_id) doc.text('Tax ID: ' + c.tax_id, { width: 200 });
  const leftEnd = doc.y;
  cap(LO.labels.issued, 270, 80);
  doc.font(F.r).fontSize(10).fillColor(INK).text(fdate(inv.issue_date, L), 270, fy + 13, { width: 80 });
  if (isCredit) doc.font(F.r).fontSize(8.5).fillColor(SOFT).text('Against ' + inv.invoice_number, 270, fy + 28, { width: 110 });
  else { cap(isQuote ? 'Valid until' : LO.labels.due, 355, 80); doc.font(F.r).fontSize(10).fillColor(INK).text(fdate(inv.due_date, L), 355, fy + 13, { width: 80 }); }
  const amtLabel = isQuote ? LO.labels.total : isCredit ? 'Credit' : inv.balance > 0 ? 'Amount due' : LO.labels.total;
  const amtVal = isQuote || isCredit || inv.balance <= 0 ? inv.total : inv.balance;
  cap(amtLabel, 440, R - 440, 'right');
  doc.font(F.b).fontSize(15).fillColor(acc).text(money(amtVal, cur, L), 440, fy + 11, { width: R - 440, align: 'right' });
  y = Math.max(leftEnd, fy + 40) + 22;
  const hdr = () => {
    doc.roundedRect(50, y - 6, W, 22, 4).fill(TINT);
    doc.font(F.b).fontSize(7.5).fillColor(SOFT);
    doc.text(LO.labels.description.toUpperCase(), 60, y, { characterSpacing: 1 }); if (LO.show_qty) doc.text(LO.labels.qty.toUpperCase(), 330, y, { width: 40, align: 'right', characterSpacing: 1 }); if (LO.show_rate) doc.text(LO.labels.rate.toUpperCase(), 380, y, { width: 75, align: 'right', characterSpacing: 1 }); doc.text(LO.labels.amount.toUpperCase(), 465, y, { width: R - 475, align: 'right', characterSpacing: 1 });
    y += 24; doc.fillColor(INK).font(F.r).fontSize(10);
  };
  hdr();
  for (const it of items) {
    const DW = LO.show_qty || LO.show_rate ? 262 : 390, dt = LO.show_item_details ? String(it.details || '').trim() : '', h0 = doc.heightOfString(it.description, { width: DW });
    doc.fontSize(8.5); const hd = dt ? doc.heightOfString(dt, { width: DW }) + 2 : 0; doc.fontSize(10);
    const h = h0 + hd;
    if (y + h > 730 + OFF) { doc.addPage(); topBar(); y = 50; hdr(); }
    doc.font(F.r).fontSize(10).fillColor(INK).text(it.description, 60, y, { width: DW });
    if (dt) { doc.font(F.r).fontSize(8.5).fillColor(SOFT).text(dt, 60, y + h0 + 2, { width: DW }); }
    doc.font(F.r).fontSize(10).fillColor(INK); if (LO.show_qty) doc.text(String(+it.qty), 330, y, { width: 40, align: 'right' }); if (LO.show_rate) doc.text(money(it.unit_price, cur, L), 380, y, { width: 75, align: 'right' });
    doc.text(money(lineAmt(it.qty, it.unit_price), cur, L), 465, y, { width: R - 475, align: 'right' });
    y += Math.max(h, 12) + GAP;
    doc.moveTo(50, y - 4).lineTo(R, y - 4).lineWidth(0.5).strokeColor(HAIR).stroke();
  }
  if (y > 640 + OFF) { doc.addPage(); topBar(); y = 50; }
  y += 6;
  const line = (lab, val) => { doc.font(F.r).fontSize(10).fillColor(SOFT).text(lab, 330, y, { width: 110 }); doc.fillColor(INK).text(val, 440, y, { width: R - 450, align: 'right' }); y += 17; };
  line(LO.labels.subtotal, money(inv.subtotal, cur, L));
  if (inv.tax_rate) line(`${inv.tax_label} (${+inv.tax_rate}%)`, money(inv.tax, cur, L));
  const grand = (lab, val) => { y += 4; doc.roundedRect(320, y - 6, R - 320, 30, 5).fill(TINT); doc.font(F.b).fontSize(11).fillColor(INK).text(lab, 332, y + 2, { width: 100 }); doc.fillColor(acc).fontSize(13).text(val, 430, y + 1, { width: R - 442, align: 'right' }); y += 38; };
  if (isQuote || isCredit) grand(isCredit ? 'Total credited' : LO.labels.total, money(inv.total, cur, L));
  else {
    line(LO.labels.total, money(inv.total, cur, L));
    for (const p of pays) line(`Paid ${fdate(p.date, L)}`, '−' + money(p.amount, cur, L));
    grand(LO.labels.balance_due, money(inv.balance, cur, L));
  }
  // how to pay: one clear button, then the bank details
  const bank = (co['bank_' + cur] || '').trim();
  const btn = (text, url) => { if (y > 730 + OFF) { doc.addPage(); topBar(); y = 50; } doc.roundedRect(50, y, 170, 30, 6).fill(acc); doc.font(F.b).fontSize(10.5).fillColor('#fff').text(text, 50, y + 9, { width: 170, align: 'center', link: url }); doc.link(50, y, 170, 30, url); y += 44; };
  if (LO.show_pay_buttons && isQuote && ['sent', 'accepted'].includes(inv.status)) btn('View and respond online', `${cfg.BASE_URL}/quote/${inv.token}`);
  if (LO.show_pay_buttons && !isQuote && !isCredit && inv.balance > 0 && cfg.stripe && inv.status === 'sent') btn('Pay online by card', `${cfg.BASE_URL}/pay/${inv.token}`);
  if (LO.show_pay_buttons && !isQuote && !isCredit && inv.balance > 0 && inv.status === 'sent' && co.payment_url) btn(co.payment_label || 'Pay online', co.payment_url);
  if (LO.show_bank && !isQuote && inv.balance > 0 && bank) {
    const bh = doc.heightOfString(bank + `\nReference: ${inv.number}`, { width: W - 28 }) + 28;
    if (y + bh > 750 + OFF) { doc.addPage(); topBar(); y = 50; }
    doc.roundedRect(50, y, W, bh, 6).fill('#f6f8fb');
    doc.font(F.b).fontSize(9.5).fillColor(INK).text(`Pay by bank transfer (${cur})`, 64, y + 12, { width: W - 28 });
    doc.font(F.r).fontSize(9.5).fillColor(INK).text(bank + `\nReference: ${inv.number}`, 64, doc.y + 3, { width: W - 28 });
    y += bh + 14;
  }
  if (inv.notes && LO.show_notes) { doc.font(F.r).fontSize(9.5).fillColor(INK).text(inv.notes, 50, y, { width: W }); y = doc.y + 12; }
  if (LO.show_terms && !isQuote && !isCredit && co.terms_text) { doc.font(F.b).fontSize(8).fillColor(SOFT).text('TERMS', 50, y, { characterSpacing: 1 }); doc.font(F.r).fontSize(8.5).fillColor(SOFT).text(co.terms_text, 50, doc.y + 3, { width: W }); y = doc.y + 10; }
  const fy2 = Math.max(y + 12, 765 + OFF);
  doc.moveTo(50, fy2 - 8).lineTo(R, fy2 - 8).lineWidth(0.5).strokeColor(HAIR).stroke();
  doc.font(F.r).fontSize(8.5).fillColor(SOFT).text(LO.show_footer ? co.invoice_footer || '' : '', 50, fy2, { width: W, align: 'center' });
  doc.end();
}
api.get('/companies/:id/layout-preview.pdf', wrap((req, res) => {       // a sample invoice drawn with the layout being edited (or the saved one)
  const co = db.prepare('SELECT * FROM companies WHERE id=?').get(req.params.id); if (!co) throw bad('Not found', 404);
  let draft; if (req.query.l) { try { draft = JSON.parse(String(req.query.l).slice(0, 6000)); } catch { throw bad('The layout could not be read'); } }
  const items = [{ description: 'Website design', details: 'Homepage and three inner pages', qty: 1, unit_price: 240000 }, { description: 'Consulting', details: '', qty: 6.5, unit_price: 15000 }, { description: 'Hosting (annual)', details: 'Includes backups and SSL', qty: 1, unit_price: 18000 }];
  const subtotal = items.reduce((a, i) => a + lineAmt(i.qty, i.unit_price), 0), rate = 10, tax = rnd(subtotal * rate / 100), total = subtotal + tax;
  sendInvoicePdf(res, { kind: 'invoice', id: 0, number: `${co.invoice_prefix || 'INV-'}1001`, company_id: co.id, locale: 'en-US', currency: 'USD', issue_date: today(), due_date: today(), status: 'sent', display_status: 'sent', subtotal, tax_rate: rate, tax_label: 'Tax', tax, total, paid: 0, balance: total, notes: 'Sample invoice: this is how your layout looks.', token: 'preview',
    _layout: draft ? layoutClean(draft) : layoutOf(co), _items: items, _pays: [], _billTo: { name: 'Sample Client', company: 'Example Co', address: '12 Market Street\nSpringfield', tax_id: 'TAX-0000' } });
}));
app.get('/pay/:token/pdf', wrap((req, res) => {
  const inv = getInvoiceBy('token', req.params.token);
  if (!inv || inv.status === 'draft' && !authed(req)) return res.status(404).send('Invoice not found');
  sendInvoicePdf(res, inv);
}));
api.get('/invoices/:id/pdf', wrap((req, res) => { const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404); sendInvoicePdf(res, inv); }));


// ---------- email (SMTP) ----------
const TPL = {
  invoice_subject: 'Invoice {number} from {company}',
  invoice_body: 'Hi {first_name},\n\nHere is invoice {number} for {amount}, due {due}. The PDF is attached, and you can view it or pay online at the link below.\n\n{link}\n\nThank you,\n{company}',
  reminder_subject: 'Reminder: invoice {number} from {company}',
  reminder_body: 'Hi {first_name},\n\nA quick reminder that invoice {number} for {amount} was due on {due}. If you have already paid, thank you, and please ignore this note.\n\n{link}\n\nThank you,\n{company}',
};
// ---- styled HTML version of the emails (the plain-text version is always sent too, so every mail client can read it) ----
function emailHtml(co, body, link, label, facts) {
  const acc = hexOk(co.accent) ? co.accent : '#3b6cf6', e = esc;
  // the button carries the link, so a line that is only that link (and the sentence leading into it) is left out of the styled version; the plain-text version keeps it
  const lines = p => link ? p.split('\n').filter(l => l.trim() !== link).join('\n').trim() : p;
  // the button sits where the link was in the text; with no link in the text it goes after the message
  let placed = false;
  const parts = String(body).replace(/\r\n/g, '\n').split(/\n{2,}/).map(raw => { const t = raw.trim(), had = !!link && t.split('\n').some(l => l.trim() === link); return { had, p: lines(t) }; })
    .filter(x => x.had || (x.p && !(link && /:$/.test(x.p) && !x.p.includes('\n') && x.p.length < 90)));
  const para = parts.map(x => x.had && !x.p ? (placed = true, '@@BTN@@') : `<p style="margin:0 0 16px">${e(x.p).replace(/\n/g, '<br>').replace(/https?:\/\/[^\s<]+/g, u => `<a href="${u}" style="color:${acc}">${u}</a>`)}</p>`).join('');
  const logo = co.logo && cfg.SECURE ? `<img src="${e(cfg.BASE_URL)}/logo/${co.id}?v=${co.logo_v || 0}" alt="${e(co.name)}" style="max-height:44px;max-width:200px;display:block;border:0">` : `<span style="font:700 20px -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111">${e(co.name)}</span>`;
  const card = facts ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 22px;background:#f6f8fb;border-radius:12px"><tr><td style="padding:18px 20px;font:13px/1.4 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#667085">${e(facts.label)}<div style="font:700 28px/1.2 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${acc};margin-top:2px">${e(facts.amount)}</div></td><td align="right" style="padding:18px 20px;font:13px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#667085;vertical-align:top">${facts.rows.map(r => `${e(r[0])} <b style="color:#1c2330">${e(r[1])}</b>`).join('<br>')}</td></tr></table>` : '';
  const btn = link && label ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 22px"><tr><td style="background:${acc};border-radius:10px"><a href="${e(link)}" style="display:inline-block;padding:14px 30px;color:#fff;text-decoration:none;font-weight:600;font-size:16px">${e(label)}</a></td></tr></table>` : '';
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f3f5f8"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f8;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:14px;border:1px solid #e7eaf0;border-top:5px solid ${acc}"><tr><td style="padding:28px 32px 8px">${logo}</td></tr>
<tr><td style="padding:12px 32px 8px;font:15px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c2330">${card}${placed ? para.replace('@@BTN@@', btn) : para + btn}</td></tr>
<tr><td style="padding:16px 32px 26px;font:12.5px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#667;border-top:1px solid #eef1f6">${e(co.name)}${co.email ? ` · <a href="mailto:${e(co.email)}" style="color:#667">${e(co.email)}</a>` : ''}</td></tr></table></td></tr></table></body></html>`;
}
const mailParts = (co, text, link, label, facts) => ({ text, ...(co.email_html == null || +co.email_html ? { html: emailHtml(co, text, link, label, facts) } : {}) });
function fillTemplate(inv, kind) {
  const co = getCompany(inv.company_id), c = db.prepare('SELECT * FROM contacts WHERE id=?').get(inv.contact_id);
  const vars = { number: inv.number, company: co.name, first_name: firstOf(c), amount: money(inv.balance > 0 ? inv.balance : inv.total, inv.currency, inv.locale),
    due: fdate(inv.due_date, inv.locale), link: `${cfg.BASE_URL}/pay/${inv.token}` };
  const f = t => t.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
  const sk = kind + '_subject', bk = kind + '_body';
  return { to: c.email || '', subject: f(co[sk] || TPL[sk]), body: f(co[bk] || TPL[bk]) };
}
api.get('/invoices/:id/email-draft', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  res.json({ ...fillTemplate(inv, req.query.kind === 'reminder' ? 'reminder' : 'invoice'), enabled: mailOk(inv.company_id) });
}));
const pdfBuffer = inv => new Promise((resolve, reject) => {
  const pt = new PassThrough(), chunks = [];
  pt.on('data', c => chunks.push(c)); pt.on('end', () => resolve(Buffer.concat(chunks))); pt.on('error', reject);
  sendInvoicePdf(pt, inv);
});
async function sendInvoiceEmail(inv, { to, subject, body, kind = 'invoice' }) {
  const co = getCompany(inv.company_id);
  try {
    var subj = subject || fillTemplate(inv, kind).subject, txt = body || fillTemplate(inv, kind).body;
    await sendMail({ copy: true, co,
      replyTo: co.email || undefined, to,
      subject: subj, ...mailParts(co, txt, `${cfg.BASE_URL}/pay/${inv.token}`, inv.balance > 0 ? 'View and pay invoice' : 'View invoice', { label: inv.balance > 0 ? 'Amount due' : 'Total', amount: money(inv.balance > 0 ? inv.balance : inv.total, inv.currency, inv.locale), rows: [['Invoice', inv.number], ['Due', fdate(inv.due_date, inv.locale)]] }),
      attachments: [{ filename: `${inv.number}.pdf`, content: await pdfBuffer(inv), contentType: 'application/pdf' }, ...emailFiles('invoice', inv.id)],
    });
  } catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  logEvent(inv.id, 'emailed', `${kind} to ${to.join(', ')}`);
  logSentEmail({ contact_id: inv.contact_id, to, subject: subj, text: txt, attach: `${inv.number}.pdf` });
  if (kind === 'invoice' && inv.status === 'draft') { db.prepare("UPDATE invoices SET status='sent' WHERE id=?").run(inv.id); logEvent(inv.id, 'sent'); }
}
const parseRecipients = v => {
  const to = String(v || '').split(/[,;]\s*/).map(s => s.trim()).filter(Boolean);
  if (!to.length || to.length > 10 || to.some(a => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a))) throw bad('Enter a valid recipient email');
  return to;
};
api.post('/invoices/:id/email', wrap(async (req, res) => {
  const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  if (!mailOk(inv.company_id)) throw bad('Email is not set up for this company yet. Add it on the Companies page, or under Settings → Email');
  if (inv.status === 'void') throw bad('This invoice is void');
  await sendInvoiceEmail(inv, { to: parseRecipients(req.body.to), subject: String(req.body.subject || '').slice(0, 300), body: String(req.body.body || '').slice(0, 10000), kind: req.body.kind === 'reminder' ? 'reminder' : 'invoice' });
  res.json({ ok: true });
}));

// ---------- automatic overdue reminders ----------
let remindersBusy = false;
async function runReminders(force = false) {       // force = the user pressed "run now": skip the business-hours check
  if (!mailAvailable() || remindersBusy) return 0;
  const h = hourNow();
  if (!force && (h < 8 || h >= 18)) return 0;                       // only during business hours (business timezone)
  remindersBusy = true; let sent = 0;
  try {
    for (const co of db.prepare('SELECT * FROM companies WHERE reminders_on=1').all().filter(c => mailOk(c.id))) {
      const days = String(co.reminder_days || '').split(',').map(Number).filter(n => n >= 0);
      if (!days.length) continue;
      for (const inv of listInvoices("WHERE i.company_id=? AND i.status='sent' AND i.reminders_paused=0", co.id)) {
        if (inv.balance <= 0 || inv.due_date >= today()) continue;
        const overdue = Math.round((Date.parse(today()) - Date.parse(inv.due_date)) / 864e5);
        const n = db.prepare("SELECT COUNT(*) n FROM invoice_events WHERE invoice_id=? AND type='auto_reminder'").get(inv.id).n;
        if (n >= days.length || overdue < days[n]) continue;
        // never more than one reminder (manual or automatic) in 3 days, and no retry storm after a failure
        if (db.prepare("SELECT 1 FROM invoice_events WHERE invoice_id=? AND ((type='auto_reminder') OR (type='emailed' AND detail LIKE 'reminder%')) AND at > datetime('now','-3 days')").get(inv.id)) continue;
        if (db.prepare("SELECT 1 FROM invoice_events WHERE invoice_id=? AND type='warning' AND detail LIKE 'Auto reminder%' AND at > datetime('now','-1 day')").get(inv.id)) continue;
        const to = db.prepare('SELECT email FROM contacts WHERE id=?').get(inv.contact_id).email;
        if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) continue;
        try { await sendInvoiceEmail(inv, { to: [to], kind: 'reminder' }); logEvent(inv.id, 'auto_reminder', `#${n + 1} sent to ${to} (${overdue} days overdue)`); sent++; }
        catch (e) { logEvent(inv.id, 'warning', 'Auto reminder failed: ' + e.message); }
      }
    }
  } finally { remindersBusy = false; }
  return sent;
}
api.post('/reminders/run', wrap(async (req, res) => { if (!mailAvailable()) throw bad('Email is not configured'); res.json({ sent: await runReminders(true) }); }));

// ---------- saved items + smart suggestions for line-item descriptions ----------
api.get('/catalog', wrap((req, res) => res.json(db.prepare('SELECT * FROM catalog_items ORDER BY description').all())));
const catFields = (b, partial) => {
  const o = {}, take = (k, fn) => { if (!partial || k in b) o[k] = fn(b[k]); };
  take('description', S.str(300, true)); take('unit_price', S.int(-1e11, 1e11)); take('details', S.str(1000)); take('unit', S.str(30));
  take('kind', v => (v === 'product' ? 'product' : 'service')); take('active', v => (partial && blank(v) ? 1 : S.bool(v)));
  return o;
};
api.post('/catalog', wrap((req, res) => {            // also used by the ★ on an invoice line: an existing name just gets its price updated
  const b = { kind: 'service', active: 1, ...req.body }, o = catFields(b, false);
  const r = db.prepare(`INSERT INTO catalog_items (description, unit_price, details, unit, kind, active) VALUES (@description,@unit_price,@details,@unit,@kind,@active)
    ON CONFLICT(description) DO UPDATE SET unit_price=excluded.unit_price`).run(o);
  res.json({ ok: true, id: r.lastInsertRowid || db.prepare('SELECT id FROM catalog_items WHERE description=?').get(o.description).id });
}));
api.put('/catalog/:id', wrap((req, res) => {
  const row = db.prepare('SELECT * FROM catalog_items WHERE id=?').get(req.params.id); if (!row) throw bad('Not found', 404);
  const o = { ...row, ...catFields(req.body, true) };
  if (db.prepare('SELECT 1 FROM catalog_items WHERE description=? AND id<>?').get(o.description, row.id)) throw bad('Another item already has that name');
  db.prepare('UPDATE catalog_items SET description=@description, unit_price=@unit_price, details=@details, unit=@unit, kind=@kind, active=@active WHERE id=@id').run(o);
  res.json({ ok: true });
}));
api.delete('/catalog/:id', wrap((req, res) => { db.prepare('DELETE FROM catalog_items WHERE id=?').run(req.params.id); res.json({ ok: true }); }));
// ranked: saved items first, then this client's past lines (most recent price), then everything else by how often it's used
api.get('/item-suggestions', wrap((req, res) => {
  const cid = +req.query.contact_id || 0, out = new Map();
  const add = (d, p, source) => { const k = String(d).trim().toLowerCase(); if (k && !out.has(k)) out.set(k, { description: String(d).trim(), unit_price: p, source }); };
  for (const r of db.prepare('SELECT description, unit_price FROM catalog_items WHERE active=1 ORDER BY description').all()) add(r.description, r.unit_price, 'saved');
  const hist = `SELECT description, unit_price, COUNT(*) n, MAX(id) last FROM (
      SELECT ii.id, ii.description, ii.unit_price, i.contact_id FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id WHERE i.status<>'void'
      UNION ALL SELECT qi.id+1000000000, qi.description, qi.unit_price, q.contact_id FROM quote_items qi JOIN quotes q ON q.id=qi.quote_id) WHERE description<>''`;
  if (cid) for (const r of db.prepare(`${hist} AND contact_id=? GROUP BY lower(description) ORDER BY last DESC LIMIT 100`).all(cid)) add(r.description, r.unit_price, 'client');
  for (const r of db.prepare(`${hist} GROUP BY lower(description) ORDER BY n DESC, last DESC LIMIT 200`).all()) add(r.description, r.unit_price, 'history');
  res.json([...out.values()].slice(0, 300));
}));

// ---------- quotes / estimates ----------
const QUOTE_SQL = `SELECT q.*, c.name AS contact_name, c.company AS contact_company, c.locale AS locale,
  COALESCE((SELECT SUM(line_amt(qty,unit_price)) FROM quote_items WHERE quote_id=q.id),0) AS subtotal,
  (SELECT name FROM companies WHERE id=q.company_id) AS issuer,
  (SELECT number FROM invoices WHERE id=q.converted_invoice_id) AS invoice_number
  FROM quotes q JOIN contacts c ON c.id=q.contact_id`;
function decorateQuote(r) {
  if (!r) return r;
  r.kind = 'quote'; r.subtotal = Math.round(r.subtotal);
  r.tax = rnd(r.subtotal * r.tax_rate / 100); r.total = r.subtotal + r.tax;
  r.due_date = r.valid_until; r.balance = 0;
  r.display_status = r.status === 'sent' && r.valid_until < today() ? 'expired' : r.status;
  return r;
}
const getQuoteBy = (col, val) => decorateQuote(db.prepare(`${QUOTE_SQL} WHERE q.${col}=?`).get(val));
function nextQuoteNumber(companyId) {
  const co = getCompany(companyId);
  let n = co.next_quote_number || 1001, num;
  do { num = (co.quote_prefix || 'Q-') + n++; } while (db.prepare('SELECT 1 FROM quotes WHERE company_id=? AND number=?').get(co.id, num));
  db.prepare('UPDATE companies SET next_quote_number=? WHERE id=?').run(n, co.id);
  return num;
}
function setQuoteItems(quoteId, items) {
  db.prepare('DELETE FROM quote_items WHERE quote_id=?').run(quoteId);
  const ins = db.prepare('INSERT INTO quote_items (quote_id,description,qty,unit_price,sort,details) VALUES (?,?,?,?,?,?)');
  items.forEach((it, i) => ins.run(quoteId, it.description, it.qty, Math.round(it.unit_price), i, it.details || ''));
}
const QUOTE_FIELDS = { project_id: S.fk('projects', true), currency: S.enm(...CURRENCIES), issue_date: S.date(), valid_until: S.date(), tax_rate: S.num(0, 100), tax_label: S.str(40), notes: S.str(5000), internal_notes: S.str(5000), number: S.str(40, true) };
const createQuote = db.transaction(d => {
  const contact = db.prepare('SELECT * FROM contacts WHERE id=?').get(+d.contact_id);
  if (!contact) throw bad('Client not found');
  if (d.company_id && !db.prepare('SELECT 1 FROM companies WHERE id=?').get(+d.company_id)) throw bad('Company not found');
  const co = getCompany(d.company_id || contact.company_id), f = clean(d, QUOTE_FIELDS), items = lineItems(d.items || []), t = taxFor(contact, co);
  if (f.project_id && db.prepare('SELECT contact_id FROM projects WHERE id=?').get(f.project_id).contact_id !== contact.id) throw bad('That project belongs to a different client');
  const issue = f.issue_date || today(), until = f.valid_until || addDays(issue, 30);
  if (until < issue) throw bad('"Valid until" is before the issue date');
  const id = db.prepare(`INSERT INTO quotes (company_id,number,contact_id,project_id,currency,issue_date,valid_until,tax_rate,tax_label,notes,token) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(co.id, f.number || nextQuoteNumber(co.id), contact.id, f.project_id || null, f.currency || contact.currency, issue, until, f.tax_rate ?? t.tax_rate, f.tax_label ?? t.tax_label, f.notes || '', token()).lastInsertRowid;
  setQuoteItems(id, items);
  if (f.internal_notes) db.prepare('UPDATE quotes SET internal_notes=? WHERE id=?').run(f.internal_notes, id);
  return id;
});
api.get('/quotes', wrap((req, res) => {
  const co = scope(req), cid = +req.query.contact_id || null;
  res.json(db.prepare(`${QUOTE_SQL} WHERE (? IS NULL OR q.company_id=?) AND (? IS NULL OR q.contact_id=?) ORDER BY q.issue_date DESC, q.id DESC`).all(co, co, cid, cid).map(decorateQuote));
}));
api.get('/quotes/:id', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  q.items = db.prepare('SELECT * FROM quote_items WHERE quote_id=? ORDER BY sort,id').all(q.id);
  q.view_url = `${cfg.BASE_URL}/quote/${q.token}`;
  res.json(q);
}));
api.post('/quotes', wrap((req, res) => { const id = createQuote(req.body); linkDealQuote(req.body.deal_id, id); res.json({ id }); }));
api.put('/quotes/:id', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  if (q.converted_invoice_id) throw bad('This quote has been converted to an invoice and can no longer be edited');
  if (['accepted', 'declined'].includes(q.status)) throw bad('Reopen the quote (set it back to sent) before editing it');
  const f = clean(req.body, QUOTE_FIELDS), items = req.body.items !== undefined ? lineItems(req.body.items) : null;
  if (f.project_id && db.prepare('SELECT contact_id FROM projects WHERE id=?').get(f.project_id).contact_id !== q.contact_id) throw bad('That project belongs to a different client');
  if ((f.valid_until || q.valid_until) < (f.issue_date || q.issue_date)) throw bad('"Valid until" is before the issue date');
  try {
    db.transaction(() => {
      if (Object.keys(f).length) db.prepare(`UPDATE quotes SET ${Object.keys(f).map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(f), q.id);
      if (items) setQuoteItems(q.id, items);
    })();
  } catch (e) { if (/UNIQUE/.test(e.message)) throw bad('That quote number is already used by this company'); throw e; }
  res.json({ ok: true });
}));
api.post('/quotes/:id/status', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  const st = req.body.status;
  if (!['draft', 'sent', 'accepted', 'declined'].includes(st)) throw bad('Invalid status');
  if (q.converted_invoice_id && st !== 'accepted') throw bad('This quote has been converted to an invoice');
  db.prepare("UPDATE quotes SET status=?, sent_at=CASE WHEN ?='sent' AND sent_at IS NULL THEN datetime('now') ELSE sent_at END, responded_at=CASE WHEN ? IN ('accepted','declined') THEN datetime('now') ELSE NULL END WHERE id=?").run(st, st, st, q.id);
  if (st !== q.status) dealQuoteEvent(q.id, st);
  res.json({ ok: true });
}));
api.delete('/quotes/:id', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  if (q.converted_invoice_id) throw bad('This quote was converted to an invoice, so it is kept as a record');
  db.prepare('DELETE FROM quotes WHERE id=?').run(q.id); res.json({ ok: true });
}));
const planParts = (sub, plan) => {            // splits a quote's subtotal into the amounts of each invoice, with the last one taking the rounding
  if (!plan || !plan.type || plan.type === 'single') return null;
  if (plan.type === 'deposit') {
    const pct = Math.round(+plan.pct), days = Math.round(+plan.balance_days || 0);
    if (!(pct >= 1 && pct <= 99)) throw bad('The deposit must be between 1% and 99%'); if (!(days >= 0 && days <= 365)) throw bad('Balance days must be 0 to 365');
    const dep = Math.round(sub * pct / 100); return [{ label: `Deposit (${pct}%)`, amount: dep, offset: 0 }, { label: `Balance (${100 - pct}%)`, amount: sub - dep, offset: days }];
  }
  if (plan.type === 'installments') {
    const n = Math.round(+plan.count), every = Math.round(+plan.every_days || 30);
    if (!(n >= 2 && n <= 12)) throw bad('Choose 2 to 12 instalments'); if (!(every >= 7 && every <= 366)) throw bad('Instalments must be 7 to 366 days apart');
    const base = Math.floor(sub / n); return Array.from({ length: n }, (_, k) => ({ label: `Instalment ${k + 1} of ${n}`, amount: k === n - 1 ? sub - base * (n - 1) : base, offset: k * every }));
  }
  throw bad('Unknown payment plan');
};
function convertQuote(q, { create_project = false, plan = null } = {}) {
  const items = db.prepare('SELECT description,details,qty,unit_price FROM quote_items WHERE quote_id=? ORDER BY sort,id').all(q.id);
  const sub = Math.round(db.prepare('SELECT COALESCE(SUM(line_amt(qty,unit_price)),0) s FROM quote_items WHERE quote_id=?').get(q.id).s);
  const parts = planParts(sub, plan);
  return db.transaction(() => {
    let projectId = q.project_id;
    if (!projectId && create_project) {
      const c = billTo(q.contact_id);
      projectId = db.prepare("INSERT INTO projects (contact_id,name,status,rate,start_date) VALUES (?,?,'active',?,?)").run(q.contact_id, `Quote ${q.number}`, c.rate || 0, today()).lastInsertRowid;
    }
    const base = { contact_id: q.contact_id, company_id: q.company_id, project_id: projectId, currency: q.currency, tax_rate: q.tax_rate, tax_label: q.tax_label };
    const ids = [];
    if (!parts) ids.push(createInvoice({ ...base, notes: q.notes, items: items.map(i => ({ ...i, time_entry_ids: [] })) }));
    else {
      const summary = items.map(i => i.description).filter(Boolean).join('; ').slice(0, 1900);
      parts.forEach((p, k) => {
        const issue = addDays(today(), p.offset);
        const id = createInvoice({ ...base, issue_date: issue, notes: q.notes, items: [{ description: `${p.label}: quote ${q.number}`, details: summary, qty: 1, unit_price: p.amount, time_entry_ids: [] }] });
        db.prepare('UPDATE invoices SET plan_quote_id=?, plan_part=?, plan_parts=? WHERE id=?').run(q.id, k + 1, parts.length, id); ids.push(id);
      });
    }
    ids.forEach((id, k) => logEvent(id, 'created', `from quote ${q.number}${parts ? ` (part ${k + 1} of ${parts.length})` : ''}`));
    db.prepare("UPDATE quotes SET converted_invoice_id=?, project_id=?, status='accepted', responded_at=COALESCE(responded_at, datetime('now')) WHERE id=?").run(ids[0], projectId, q.id);
    return ids;
  })();
}
api.post('/quotes/:id/convert', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  if (q.converted_invoice_id) return res.status(409).json({ error: `Already converted to invoice ${q.invoice_number}`, invoice_id: q.converted_invoice_id });
  if (q.status === 'declined') throw bad('This quote was declined — set it back to sent or accepted first');
  const ids = convertQuote(q, { create_project: !!req.body.create_project, plan: req.body.plan });
  res.json({ id: ids[0], ids });
}));
api.get('/quotes/:id/pdf', wrap((req, res) => { const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404); sendInvoicePdf(res, q); }));
api.get('/quotes/:id/email-draft', wrap((req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  res.json({ ...fillQuoteTemplate(q), enabled: mailOk(q.company_id) });
}));
function fillQuoteTemplate(q) {
  const co = getCompany(q.company_id), c = db.prepare('SELECT * FROM contacts WHERE id=?').get(q.contact_id);
  const vars = { number: q.number, company: co.name, first_name: firstOf(c), amount: money(q.total, q.currency, q.locale), until: fdate(q.valid_until, q.locale), link: `${cfg.BASE_URL}/quote/${q.token}` };
  const f = t => t.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
  return { to: c.email || '', subject: f('Quote {number} from {company}'), body: f('Hi {first_name},\n\nThank you for the opportunity. Please find quote {number} for {amount}, valid until {until}.\n\nYou can review it and accept it online here:\n{link}\n\nThank you,\n{company}') };
}
const quotePdfBuffer = q => new Promise((resolve, reject) => { const pt = new PassThrough(), chunks = []; pt.on('data', c => chunks.push(c)); pt.on('end', () => resolve(Buffer.concat(chunks))); pt.on('error', reject); sendInvoicePdf(pt, q); });
api.post('/quotes/:id/email', wrap(async (req, res) => {
  const q = getQuoteBy('id', req.params.id); if (!q) throw bad('Not found', 404);
  if (!mailOk(q.company_id)) throw bad('Email is not set up for this company yet. Add it on the Companies page, or under Settings → Email');
  const to = parseRecipients(req.body.to), co = getCompany(q.company_id), d = fillQuoteTemplate(q);
  const subj = String(req.body.subject || '').slice(0, 300) || d.subject, txt = String(req.body.body || '').slice(0, 10000) || d.body;
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to,
    subject: subj, ...mailParts(co, txt, `${cfg.BASE_URL}/quote/${q.token}`, 'Review and accept quote', { label: 'Quote total', amount: money(q.total, q.currency, q.locale), rows: [['Quote', q.number], ['Valid until', fdate(q.due_date, q.locale)]] }),
    attachments: [{ filename: `${q.number}.pdf`, content: await quotePdfBuffer(q), contentType: 'application/pdf' }, ...emailFiles('quote', q.id)] }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  logSentEmail({ contact_id: q.contact_id, to, subject: subj, text: txt, attach: `${q.number}.pdf` });
  if (q.status === 'draft') db.prepare("UPDATE quotes SET status='sent', sent_at=datetime('now') WHERE id=?").run(q.id);
  res.json({ ok: true });
}));

// public quote page: the client reads it and accepts or declines
function renderQuotePage(q, { done, error, admin } = {}) {
  const co = getCompany(q.company_id), L = q.locale, cur = q.currency, acc = hexOk(co.accent) ? co.accent : '#3b6cf6';
  const items = db.prepare('SELECT * FROM quote_items WHERE quote_id=? ORDER BY sort,id').all(q.id);
  const c = billTo(q.contact_id);
  const badge = q.display_status.toUpperCase();
  const open = q.status === 'sent' && q.display_status !== 'expired';
  return `<!doctype html><html lang="${esc(L)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Quote ${esc(q.number)}</title>
<style>${pageCss(acc)}input,textarea{font:inherit;padding:9px;border:1px solid #cdd5e0;border-radius:8px;width:100%;box-sizing:border-box;margin:4px 0 10px}.decline{background:#fff;color:#a01919;border:1px solid #e3b3b3}.badge.ACCEPTED{background:#d6f5df;color:#14703a}.badge.DECLINED,.badge.EXPIRED{background:#fde0e0;color:#a01919}</style></head><body><div class="sheet">${admin ? `<p class="noprint" style="margin:0 0 14px"><a href="/#/quote/${q.id}">← Back to the CRM</a> <span class="muted">· this is what your client sees</span></p>` : ''}
${done === 'accepted' ? '<div class="note ok noprint">Thank you — the quote has been accepted and we have been notified.</div>' : ''}
${done === 'declined' ? '<div class="note warn noprint">The quote has been declined. Thank you for letting us know.</div>' : ''}
${error ? `<div class="note warn noprint">${esc(error)}</div>` : ''}
<div class="top"><div>${co.logo ? `<img src="/logo/${co.id}?v=${co.logo_v}" alt="${esc(co.name)}" style="max-height:70px;max-width:240px;display:block;margin-bottom:8px">` : `<h1>${esc(co.name)}</h1>`}<div class="muted" style="white-space:pre-line">${co.logo ? '<b>' + esc(co.name) + '</b>\n' : ''}${esc(co.address)}${co.email ? '\n' + esc(co.email) : ''}${co.tax_id ? '\nTax ID: ' + esc(co.tax_id) : ''}</div></div>
<div class="r"><h1>QUOTE</h1><div><b>${esc(q.number)}</b> <span class="badge ${badge}">${badge}</span></div><div class="muted">Issued ${esc(fdate(q.issue_date, L))}<br>Valid until ${esc(fdate(q.valid_until, L))}</div></div></div>
<div style="margin-top:26px"><div class="muted">Prepared for</div><b>${esc(c.company || c.name)}</b>${c.company ? '<br>' + esc(c.name) : ''}<div style="white-space:pre-line">${esc(c.address)}</div></div>
<table><thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead><tbody>
${items.map(i => `<tr><td>${esc(i.description)}${i.details ? `<div class="ldet">${esc(i.details).replace(/\n/g, '<br>')}</div>` : ''}</td><td class="r">${+i.qty}</td><td class="r">${money(i.unit_price, cur, L)}</td><td class="r">${money(lineAmt(i.qty, i.unit_price), cur, L)}</td></tr>`).join('')}</tbody></table>
<div class="tot"><div><span>Subtotal</span><span>${money(q.subtotal, cur, L)}</span></div>${q.tax_rate ? `<div><span>${esc(q.tax_label)} (${+q.tax_rate}%)</span><span>${money(q.tax, cur, L)}</span></div>` : ''}<div class="big"><span>Total</span><span>${money(q.total, cur, L)}</span></div></div>
${q.notes ? `<div class="box">${esc(q.notes)}</div>` : ''}
${open ? `<form method="post" action="/quote/${esc(q.token)}/respond" class="noprint box" style="white-space:normal"><b>Your response</b><br><label>Your name<input name="name" required maxlength="120" value="${esc(c.name)}"></label><label>Comments (optional)<textarea name="note" rows="2" maxlength="1000"></textarea></label>
<button class="pay" name="action" value="accept">Accept quote</button> <button class="pay decline" name="action" value="decline">Decline</button></form>` : ''}
${q.status === 'accepted' && q.response_name ? `<p class="muted">Accepted by ${esc(q.response_name)} on ${esc(fdate((q.responded_at || '').slice(0, 10), L))}.</p>` : ''}
${q.display_status === 'expired' ? '<p class="muted">This quote has expired — please contact us for an updated one.</p>' : ''}
<p class="muted" style="margin-top:28px">${esc(co.invoice_footer)}</p><p class="noprint"><a href="/quote/${esc(q.token)}/pdf" target="_blank">Download PDF</a>${c.portal_token ? ` &nbsp;·&nbsp; <a href="/portal/${esc(c.portal_token)}">All your invoices and quotes</a>` : ''}</p></div></body></html>`;
}
app.get('/quote/:token', wrap((req, res) => {
  const q = getQuoteBy('token', req.params.token);
  if (!q || (q.status === 'draft' && !authed(req))) return res.status(404).send('Quote not found');
  if (!authed(req) && !q.viewed_at) db.prepare("UPDATE quotes SET viewed_at=datetime('now') WHERE id=?").run(q.id);
  res.send(renderQuotePage(q, { done: req.query.done, admin: authed(req) }));
}));
app.get('/quote/:token/pdf', wrap((req, res) => {
  const q = getQuoteBy('token', req.params.token);
  if (!q || (q.status === 'draft' && !authed(req))) return res.status(404).send('Quote not found');
  sendInvoicePdf(res, q);
}));
app.post('/quote/:token/respond', express.urlencoded({ extended: false, limit: '20kb' }), wrap(async (req, res) => {
  const q = getQuoteBy('token', req.params.token);
  if (!q || q.status === 'draft') return res.status(404).send('Quote not found');
  const back = (x) => res.redirect(303, `/quote/${q.token}${x}`);
  if (q.status !== 'sent') return back('');                              // already answered
  if (q.display_status === 'expired') return res.status(409).send(renderQuotePage(q, { error: 'This quote has expired.' }));
  const action = req.body.action === 'accept' ? 'accepted' : req.body.action === 'decline' ? 'declined' : null;
  const name = String(req.body.name || '').trim().slice(0, 120), note = String(req.body.note || '').trim().slice(0, 1000);
  if (!action) return res.status(400).send('Bad request');
  if (!name) return res.status(400).send(renderQuotePage(q, { error: 'Please enter your name.' }));
  db.prepare("UPDATE quotes SET status=?, responded_at=datetime('now'), response_name=?, response_note=? WHERE id=? AND status='sent'").run(action, name, note, q.id);
  dealQuoteEvent(q.id, action);
  if (action === 'accepted' && getSettings().quote_accept_invoice === '1') {            // the client said yes: have the invoice(s) ready as drafts
    try { const pct = +getSettings().quote_accept_deposit || 0; convertQuote(getQuoteBy('id', q.id), { plan: pct ? { type: 'deposit', pct, balance_days: +getSettings().quote_accept_balance_days || 30 } : null }); } catch (e) { console.error('auto-invoice', e.message); }
  }
  const co = getCompany(q.company_id);
  if (mailOk(co.id) && co.email) sendMail({ co, to: co.email,
    subject: `Quote ${q.number} ${action} by ${name}`, text: `${name} has ${action === 'accepted' ? 'accepted' : 'declined'} quote ${q.number} (${money(q.total, q.currency, q.locale)}).\n${note ? '\nComment: ' + note + '\n' : ''}\n${cfg.BASE_URL}/#/quote/${q.id}` }).catch(e => console.error('quote notice', e.message));
  back('?done=' + action);
}));

// ---------- duplicate invoice ----------
api.post('/invoices/:id/duplicate', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  const items = db.prepare('SELECT description,details,qty,unit_price FROM invoice_items WHERE invoice_id=? ORDER BY sort,id').all(inv.id);
  res.json({ id: createInvoice({ contact_id: inv.contact_id, company_id: inv.company_id, project_id: inv.project_id, currency: inv.currency, tax_rate: inv.tax_rate, tax_label: inv.tax_label, notes: inv.notes, items }) });
}));

// ---------- client statement (PDF) ----------
function sendStatement(c, res) {
  const co = getCompany(c.company_id), L = c.locale, open = listInvoices('WHERE i.contact_id=?', c.id).filter(i => i.status === 'sent' && i.balance > 0).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const acc = hexOk(co.accent) ? co.accent : '#3b6cf6';
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Statement – ${c.company || c.name}`, Author: co.name } });
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="statement-${c.id}.pdf"`); doc.pipe(res);
  const F = setupFonts(doc, co.name, co.address, c.name, c.company, c.address, open.map(i => i.number).join(' '), co['bank_' + 'USD'], co['bank_GBP'], co['bank_EUR']);
  let y = 50;
  if (co.logo) { try { doc.image(co.logo, 50, 45, { fit: [170, 55] }); y = 108; } catch (e) { } }
  if (y === 50) { doc.font(F.b).fontSize(18).fillColor('#000').text(co.name, 50, 50); y = 76; }
  doc.font(F.r).fontSize(9).fillColor('#555').text([co.address, co.email].filter(Boolean).join('\n'), 50, y, { width: 250 });
  doc.fillColor(acc).font(F.b).fontSize(22).text('STATEMENT', 300, 50, { width: 245, align: 'right' });
  doc.fillColor('#555').font(F.r).fontSize(9).text(`As of ${fdate(today(), L)}`, 300, 78, { width: 245, align: 'right' });
  y = Math.max(doc.y, 120) + 24;
  doc.fillColor('#000').font(F.b).fontSize(12).text(c.company || c.name, 50, y); doc.font(F.r).fontSize(10); if (c.company) doc.text(c.name); if (c.address) doc.text(c.address);
  y = doc.y + 24;
  const head = () => { doc.font(F.b).fontSize(8).fillColor('#555'); doc.text('INVOICE', 50, y); doc.text('ISSUED', 150, y); doc.text('DUE', 235, y); doc.text('STATUS', 320, y); doc.text('TOTAL', 380, y, { width: 75, align: 'right' }); doc.text('BALANCE', 465, y, { width: 80, align: 'right' }); doc.moveTo(50, y + 13).lineTo(545, y + 13).lineWidth(1.5).strokeColor(acc).stroke().lineWidth(1); y += 20; doc.font(F.r).fontSize(10).fillColor('#000'); };
  head();
  const totals = {};
  if (!open.length) doc.text('No outstanding invoices — thank you.', 50, y);
  for (const i of open) {
    if (y > 740) { doc.addPage(); y = 50; head(); }
    doc.fillColor(i.display_status === 'overdue' ? '#a01919' : '#000');
    doc.text(i.number, 50, y); doc.text(fdate(i.issue_date, L), 150, y); doc.text(fdate(i.due_date, L), 235, y); doc.text(i.display_status === 'overdue' ? 'OVERDUE' : 'Open', 320, y);
    doc.text(money(i.total, i.currency, L), 380, y, { width: 75, align: 'right' }); doc.text(money(i.balance, i.currency, L), 465, y, { width: 80, align: 'right' });
    totals[i.currency] = (totals[i.currency] || 0) + i.balance; y += 18;
  }
  doc.fillColor('#000'); y += 10;
  for (const [cur, v] of Object.entries(totals)) { doc.font(F.b).fontSize(12).text(`Total due (${cur})`, 300, y, { width: 150 }).text(money(v, cur, L), 450, y, { width: 95, align: 'right' }); y += 20; }
  const banks = [...new Set(Object.keys(totals))].map(cur => (co['bank_' + cur] || '').trim() && `Pay by bank transfer (${cur})\n${co['bank_' + cur].trim()}`).filter(Boolean);
  if (banks.length) { y += 14; doc.font(F.r).fontSize(10); doc.text(banks.join('\n\n'), 50, y, { width: 300 }); }
  doc.end();
}
api.get('/contacts/:id/statement.pdf', wrap((req, res) => { const c = billTo(req.params.id); if (!c) throw bad('Not found', 404); sendStatement(c, res); }));

// ---------- expenses ----------
api.get('/expenses', wrap((req, res) => { const co = scope(req); res.json(db.prepare(`SELECT e.*, (SELECT name FROM companies WHERE id=e.company_id) AS issuer, (SELECT number FROM invoices WHERE id=e.invoice_id) AS invoice_number, (SELECT COALESCE(NULLIF(company,''),name) FROM contacts WHERE id=e.contact_id) AS client FROM expenses e WHERE (? IS NULL OR e.company_id=?) ORDER BY e.date DESC, e.id DESC LIMIT 1000`).all(co, co)); }));

// ---------- search ----------
api.get('/search', wrap((req, res) => {
  const q = `%${String(req.query.q || '').trim().replace(/[%_]/g, '')}%`, co = scope(req);
  if (q.length < 3) return res.json([]);
  const out = [], u = authUser(req);
  if (can(u, 'contacts')) for (const o of db.prepare('SELECT id,name,website FROM organizations WHERE name LIKE ? OR website LIKE ? LIMIT 4').all(q, q)) out.push({ type: 'Organization', label: o.name, sub: o.website || 'Organization', href: `#/organization/${o.id}` });
  if (can(u, 'contacts')) for (const c of db.prepare(`SELECT id,name,company,email FROM contacts WHERE (name LIKE ? OR company LIKE ? OR email LIKE ?) AND (? IS NULL OR company_id=?) LIMIT 6`).all(q, q, q, co, co)) out.push({ type: 'Contact', label: c.company || c.name, sub: c.email || c.name, href: `#/contact/${c.id}` });
  if (can(u, 'contacts')) for (const d of db.prepare(`SELECT id,title,stage,lead_name,lead_company FROM deals WHERE (title LIKE ? OR lead_name LIKE ? OR lead_company LIKE ? OR lead_email LIKE ?) AND (? IS NULL OR company_id IS NULL OR company_id=?) LIMIT 5`).all(q, q, q, q, co, co)) out.push({ type: 'Lead', label: d.title, sub: `${STAGE_LABEL[d.stage]} · ${d.lead_company || d.lead_name}`, href: `#/deal/${d.id}` });
  if (can(u, 'contacts')) for (const c of db.prepare(`SELECT DISTINCT c.id,c.name,c.company,cp.value FROM contact_points cp JOIN contacts c ON c.id=cp.contact_id WHERE cp.value LIKE ? AND (? IS NULL OR c.company_id=?) LIMIT 4`).all(q, co, co)) out.push({ type: 'Contact', label: c.company || c.name, sub: c.value, href: `#/contact/${c.id}` });
  if (can(u, 'projects')) for (const p of db.prepare(`SELECT p.id,p.name,c.company,c.name cname FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.name LIKE ? AND (? IS NULL OR c.company_id=?) LIMIT 6`).all(q, co, co)) out.push({ type: 'Project', label: p.name, sub: p.company || p.cname, href: `#/project/${p.id}` });
  if (can(u, 'invoices')) for (const i of db.prepare(`SELECT i.id,i.number,c.company,c.name cname FROM invoices i JOIN contacts c ON c.id=i.contact_id WHERE (i.number LIKE ? OR i.notes LIKE ?) AND (? IS NULL OR i.company_id=?) LIMIT 6`).all(q, q, co, co)) out.push({ type: 'Invoice', label: i.number, sub: i.company || i.cname, href: `#/invoice/${i.id}` });
  if (can(u, 'quotes')) for (const x of db.prepare(`SELECT q.id,q.number,c.company,c.name cname FROM quotes q JOIN contacts c ON c.id=q.contact_id WHERE (q.number LIKE ? OR q.notes LIKE ?) AND (? IS NULL OR q.company_id=?) LIMIT 4`).all(q, q, co, co)) out.push({ type: 'Quote', label: x.number, sub: x.company || x.cname, href: `#/quote/${x.id}` });
  if (can(u, 'expenses')) for (const x of db.prepare(`SELECT id,vendor,category,notes FROM expenses WHERE (vendor LIKE ? OR notes LIKE ?) AND (? IS NULL OR company_id=?) LIMIT 4`).all(q, q, co, co)) out.push({ type: 'Expense', label: x.vendor || x.category, sub: x.notes || x.category, href: `#/expenses?q=${encodeURIComponent(x.vendor || x.notes)}` });
  if (can(u, 'invoices') || can(u, 'quotes')) for (const x of db.prepare('SELECT id,description,details,unit_price FROM catalog_items WHERE description LIKE ? OR details LIKE ? LIMIT 4').all(q, q)) out.push({ type: 'Product', label: x.description, sub: x.details || 'Product or service', href: `#/products?q=${encodeURIComponent(x.description)}` });
  res.json(out);
}));


// ---------- CSV import: the browser reads the file and maps columns; this validates and saves the rows ----------
const IMPORT_MAX = 5000;
const IMPORT_FIELDS = {
  contacts: ['first_name', 'last_name', 'name', 'company', 'email', 'phone', 'job_title', 'street', 'address2', 'city', 'region', 'postcode', 'country', 'currency', 'tax_id', 'notes', 'status'],
  leads: ['lead_first_name', 'lead_last_name', 'lead_name', 'lead_company', 'lead_email', 'lead_phone', 'title', 'source', 'value', 'stage', 'note'],
  expenses: ['date', 'vendor', 'category', 'amount', 'currency', 'notes'],
};
function importDate(v, fmt) {
  v = String(v || '').trim(); if (!v) return '';
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); let y, mo, d;
  if (m) [y, mo, d] = [m[1], m[2], m[3]];
  else if ((m = v.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/))) { const [a, b] = [m[1], m[2]]; y = m[3].length === 2 ? '20' + m[3] : m[3]; [mo, d] = fmt === 'uk' ? [b, a] : [a, b]; }
  else throw bad(`"${v}" is not a date I can read`);
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!isoDate(iso)) throw bad(`"${v}" is not a real date`); return iso;
}
const importMoney = v => { const t = String(v ?? '').replace(/[^0-9.,\-]/g, '').replace(/,(?=\d{3}(\D|$))/g, ''); const n = parseFloat(t.replace(',', '.')); if (!Number.isFinite(n)) throw bad(`"${v}" is not an amount`); return Math.round(n * 100); };
api.post('/import/rows', wrap((req, res) => {
  const u = authUser(req), { type, rows, dry_run, date_format } = req.body || {};
  if (!IMPORT_FIELDS[type]) throw bad('Choose what you are importing');
  if (!can(u, type === 'expenses' ? 'expenses' : 'contacts', 'edit')) throw bad('You do not have permission to import this', 403);
  if (!Array.isArray(rows) || !rows.length) throw bad('The file has no rows');
  if (rows.length > IMPORT_MAX) throw bad(`Please import ${IMPORT_MAX} rows or fewer at a time`);
  const out = { created: 0, skipped: [], errors: [], total: rows.length }, seen = new Set(), co = scope(req);
  const key = (...p) => p.map(x => String(x || '').trim().toLowerCase()).join('|');
  const exists = {
    contacts: (r) => (r.email && db.prepare('SELECT 1 FROM contacts WHERE lower(email)=lower(?) UNION SELECT 1 FROM contact_points WHERE kind=\'email\' AND lower(value)=lower(?)').get(r.email, r.email))
      || (!r.email && r.name && db.prepare('SELECT 1 FROM contacts WHERE lower(name)=lower(?) AND lower(company)=lower(?)').get(r.name, r.company || '')),
    leads: (r) => r.lead_email && db.prepare('SELECT 1 FROM deals WHERE lower(lead_email)=lower(?)').get(r.lead_email),
    expenses: (r) => db.prepare('SELECT 1 FROM expenses WHERE date=? AND lower(vendor)=lower(?) AND amount=?').get(r.date, r.vendor || '', r.amount),
  }[type];
  const go = db.transaction(() => {
    rows.forEach((raw, i) => {
      const line = i + 2;                                 // row 1 of the file is the header
      try {
        const r = {}; for (const f of IMPORT_FIELDS[type]) { const v = raw[f]; if (v !== undefined && String(v).trim() !== '') r[f] = String(v).trim().slice(0, 10000); }
        let pts = Array.isArray(raw.points) ? raw.points.slice(0, 20).map(x => ({ kind: x?.kind === 'phone' ? 'phone' : 'email', label: String(x?.label || '').trim().slice(0, 30), value: String(x?.value || '').trim().slice(0, 200) })).filter(x => x.value) : [];
        if (type === 'contacts') pts = pts.filter(x => { if (x.kind !== 'email') return true; try { S.email(x.value); return true; } catch { return false; } }).filter(x => x.kind !== 'email' || x.value.toLowerCase() !== String(r.email || '').toLowerCase());   // an extra that is not a real email, or repeats the main one, is dropped
        if (type === 'contacts' && pts.length) r.points = pts;
        else if (type === 'leads' && pts.length) r.note = [r.note, ...pts.map(x => `${x.label || (x.kind === 'email' ? 'Email' : 'Phone')}: ${x.value}`)].filter(Boolean).join('\n');   // a lead holds one email and one phone, so the rest go into its note
        if (!Object.keys(r).length) return;               // blank line
        if (type === 'contacts') {
          if (!r.name && !r.first_name && !r.last_name) throw bad('No name');
          r.status = (r.status && contactStatuses().find(x => x.toLowerCase() === r.status.toLowerCase())) || 'client';
          if (r.country) r.country = countryCode(r.country);
          if (r.currency) r.currency = r.currency.toUpperCase(); if (r.currency && !CURRENCIES.includes(r.currency)) delete r.currency;
          if (co) r.company_id = co;
          r.name ||= [r.first_name, r.last_name].filter(Boolean).join(' ');
        } else if (type === 'leads') {
          if (!r.lead_name && !r.lead_first_name && !r.lead_last_name && !r.lead_company && !r.title) throw bad('No name, company or title');
          if (r.value) r.value = importMoney(r.value);
          if (r.stage) { const st = r.stage.toLowerCase(); r.stage = STAGES.includes(st) ? st : 'new'; }
        } else {
          r.date = importDate(r.date, date_format) || today(); if (!r.amount) throw bad('No amount'); r.amount = importMoney(r.amount);
          if (r.currency) { r.currency = r.currency.toUpperCase(); if (!CURRENCIES.includes(r.currency)) delete r.currency; }
        }
        const sig = type === 'contacts' ? key(r.email || r.name, r.company) : type === 'leads' ? key(r.lead_email || r.lead_name || r.lead_company || r.title) : key(r.date, r.vendor, r.amount);
        if (seen.has(sig) || exists(r)) { out.skipped.push({ line, reason: 'Already exists' }); return; }
        seen.add(sig);
        if (type === 'contacts') createRow('contacts', r); else if (type === 'leads') createDeal(r, co); else createRow('expenses', r);
        out.created++;
      } catch (e) { out.errors.push({ line, reason: e.message }); }
    });
    if (dry_run) throw Object.assign(new Error('dry-run'), { dry: true });
  });
  try { go(); } catch (e) { if (!e.dry) throw e; }
  if (!dry_run && out.created) audit('import', { user: u, detail: `${type}: ${out.created} rows`, status: 200, ip: req.ip });
  res.json(out);
}));


// ---------- file attachments (stored inside the database, so backups and restores always include them) ----------
const FILE_MAX = 15 * 1024 * 1024, FILE_AREA = { contact: 'contacts', organization: 'contacts', deal: 'contacts', project: 'projects', expense: 'expenses', invoice: 'invoices', quote: 'quotes' };
const FILE_TABLE = { contact: 'contacts', organization: 'organizations', deal: 'deals', project: 'projects', expense: 'expenses', invoice: 'invoices', quote: 'quotes' };
const fileAccess = (req, type, id, level) => {
  const area = FILE_AREA[type]; if (!area) throw bad('Unknown record type');
  if (!can(authUser(req), area, level)) throw bad('You do not have access to these files', 403);
  if (!db.prepare(`SELECT 1 FROM ${FILE_TABLE[type]} WHERE id=?`).get(id)) throw bad('That record no longer exists', 404);
};
const safeName = n => String(n || 'file').replace(/[\\/\0\r\n"<>:*?|]/g, '_').replace(/^\.+/, '').trim().slice(0, 150) || 'file';
api.get('/files', wrap((req, res) => {
  const type = String(req.query.type || ''), id = +req.query.id || 0; fileAccess(req, type, id, 'view');
  res.json(db.prepare('SELECT id,name,mime,size,attach_to_email,by,created_at FROM files WHERE owner_type=? AND owner_id=? ORDER BY id DESC').all(type, id));
}));
api.post('/files', express.raw({ type: () => true, limit: FILE_MAX + 1024 }), wrap((req, res) => {
  const type = String(req.query.type || ''), id = +req.query.id || 0; fileAccess(req, type, id, 'edit');
  const buf = req.body; if (!Buffer.isBuffer(buf) || !buf.length) throw bad('That file is empty');
  if (buf.length > FILE_MAX) throw bad(`Files can be up to ${FILE_MAX / 1048576} MB`, 413);
  if (db.prepare('SELECT COUNT(*) n FROM files WHERE owner_type=? AND owner_id=?').get(type, id).n >= 50) throw bad('That record already has 50 files');
  const name = safeName(req.query.name), r = db.prepare('INSERT INTO files (owner_type,owner_id,name,mime,size,by,data) VALUES (?,?,?,?,?,?,?)')
    .run(type, id, name, String(req.query.mime || '').slice(0, 100), buf.length, actor.getStore()?.name || '', buf);
  res.json({ id: r.lastInsertRowid, name, size: buf.length });
}));
// counts for list screens
api.get('/files/counts', wrap((req, res) => {
  const type = String(req.query.type || ''); if (!FILE_AREA[type]) throw bad('Unknown record type');
  if (!can(authUser(req), FILE_AREA[type], 'view')) throw bad('You do not have access to these files', 403);
  res.json(Object.fromEntries(db.prepare('SELECT owner_id, COUNT(*) n FROM files WHERE owner_type=? GROUP BY owner_id').all(type).map(r => [r.owner_id, r.n])));
}));
api.get('/files/:id', wrap((req, res) => {
  const f = db.prepare('SELECT * FROM files WHERE id=?').get(req.params.id); if (!f) throw bad('Not found', 404);
  fileAccess(req, f.owner_type, f.owner_id, 'view');
  res.setHeader('Content-Type', 'application/octet-stream'); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${f.name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.send(f.data);
}));
api.put('/files/:id', wrap((req, res) => {
  const f = db.prepare('SELECT * FROM files WHERE id=?').get(req.params.id); if (!f) throw bad('Not found', 404);
  fileAccess(req, f.owner_type, f.owner_id, 'edit');
  if ('attach_to_email' in req.body) db.prepare('UPDATE files SET attach_to_email=? WHERE id=?').run(S.bool(req.body.attach_to_email), f.id);
  if (req.body.name) db.prepare('UPDATE files SET name=? WHERE id=?').run(safeName(req.body.name), f.id);
  res.json({ ok: true });
}));
api.delete('/files/:id', wrap((req, res) => {
  const f = db.prepare('SELECT * FROM files WHERE id=?').get(req.params.id); if (!f) throw bad('Not found', 404);
  fileAccess(req, f.owner_type, f.owner_id, 'edit'); db.prepare('DELETE FROM files WHERE id=?').run(f.id); res.json({ ok: true });
}));
const emailFiles = (type, id) => db.prepare('SELECT name,mime,data FROM files WHERE owner_type=? AND owner_id=? AND attach_to_email=1 ORDER BY id').all(type, id).map(f => ({ filename: f.name, content: f.data, contentType: f.mime || 'application/octet-stream' }));


app.use('/api', api);
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req, res) => res.send('ok'));
app.use((err, req, res, next) => {              // anything that escapes (bad JSON, oversize bodies, …): a clean JSON answer, never a stack trace
  if (res.headersSent) return next(err);
  const status = err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status === 400 ? 'The request could not be read' : status === 413 ? 'That request is too large' : status < 500 ? 'Bad request' : 'Something went wrong' });
});

const pruneAudit = () => db.prepare("DELETE FROM audit_log WHERE at < datetime('now', ?)").run(`-${Math.max(30, +getSettings().audit_keep_days || 400)} days`);
setInterval(pruneAudit, 24 * 3600e3).unref();   // the activity log keeps 400 days unless Settings says otherwise
const safely = fn => () => Promise.resolve().then(fn).catch(e => console.error(e));
// one-time tidy of phone numbers already saved (a number that will not parse is left exactly as it was)
if (getSettings().phones_tidied !== '1') {
  db.transaction(() => {
    for (const [tbl, col, ccol] of [['contacts', 'phone', 'country'], ['organizations', 'phone', 'country'], ['deals', 'lead_phone', null]]) {
      for (const r of db.prepare(`SELECT id,${col} v${ccol ? `,${ccol} c` : ''} FROM ${tbl} WHERE TRIM(${col})<>''`).all()) { const n = fmtPhone(r.v, r.c); if (n !== r.v) db.prepare(`UPDATE ${tbl} SET ${col}=? WHERE id=?`).run(n, r.id); }
    }
    for (const r of db.prepare("SELECT id,value v,contact_id FROM contact_points WHERE kind='phone'").all()) { const n = fmtPhone(r.v, r.contact_id ? (db.prepare('SELECT country FROM contacts WHERE id=?').get(r.contact_id) || {}).country : ''); if (n !== r.v) db.prepare('UPDATE contact_points SET value=? WHERE id=?').run(n, r.id); }
    setSetting('phones_tidied', '1');
  })();
}
if (require.main === module) {            // background jobs only run in the real server, not under tests
  safely(runRecurring)(); safely(dailyBackup)(); setTimeout(safely(driveDaily), 20000);
  setInterval(safely(dailyBackup), 3600e3); setInterval(safely(driveDaily), 3600e3);
  setInterval(safely(runRecurring), 3 * 3600e3);
  setInterval(safely(runReminders), 3600e3); setInterval(safely(runReportSchedules), 15 * 60e3);
  safely(runLateFees)(); setInterval(safely(runLateFees), 3600e3);
}
if (require.main === module) app.listen(PORT, () => console.log(`CRM v${VERSION.version} (build ${VERSION.build}) running at ${cfg.BASE_URL}  (Stripe ${cfg.stripe ? 'enabled' : 'not configured'}, email ${cfg.mailer ? 'enabled' : 'not configured'})`));
app.runLateFees = runLateFees; app.explainMailError = explainMailError;
app.driveDaily = driveDaily;           // exposed so tests can run the scheduler's once-a-day check
app.runReportSchedules = runReportSchedules;   // exposed so tests can run the scheduler
module.exports = app;
