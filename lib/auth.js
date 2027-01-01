// Users, groups, two-factor, sessions, API key, and the permission rules (RULES, deny by default)
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  actor, bcrypt, cfg, crypto, db, getSettings, setSetting, token
} = ctx;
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
  // CRM_PASSWORD is the owner's starting and recovery password: it's applied when it is first set or changed
  // (e.g. `fly secrets set CRM_PASSWORD=…` to get back in), otherwise the password the owner chose in the CRM stands
  const envPw = process.env.CRM_PASSWORD;
  if (envPw && !(s.owner_env_pw && bcrypt.compareSync(envPw, s.owner_env_pw))) {
    const h = bcrypt.hashSync(envPw, 10);
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(h, cfg.ownerId);
    setSetting('owner_env_pw', bcrypt.hashSync(envPw, 10));
  }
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
// how long a sign-in lasts: idle minutes (0 = never signs out for being idle) and days in all, whatever the use
const IDLE_CHOICES = [0, 15, 30, 60, 120, 240, 480, 720, 1440], DAY_CHOICES = [1, 7, 14, 30], IDLE_GRACE = 60e3, SEEN_EVERY = 30e3;
const setting1 = db.prepare('SELECT value FROM settings WHERE key=?').pluck();
const idleMinutes = () => { const v = setting1.get('idle_minutes'); return v !== undefined && IDLE_CHOICES.includes(+v) ? +v : 120; };
const sessionDays = () => { const v = +setting1.get('session_days'); return DAY_CHOICES.includes(v) ? v : 14; };
const idleSince = () => { const m = idleMinutes(); return m ? Date.now() - m * 60e3 - IDLE_GRACE : 0; };    // sign-ins last used before this have ended; the minute's grace covers the browser's own reporting (idle.js)
const authUser = req => {
  if (req._user !== undefined) return req._user;
  const t = cookie(req).sid; let u = null;
  if (!t && req.headers.authorization) { u = apiKeyUser(req); if (u) { if (!['GET', 'HEAD'].includes(req.method) || !API_PATHS.test(req.path)) { req._apiDenied = true; u = null; } return (req._user = u); } }
  if (t) {
    const r = db.prepare(`SELECT s.expires, s.seen, u.id, u.email, u.name, g.name AS group_name, g.is_admin, g.perms FROM sessions s JOIN users u ON u.id=s.user_id JOIN user_groups g ON g.id=u.group_id WHERE s.token=? AND u.active=1`).get(sha256(t));
    if (r && r.expires > Date.now() && r.seen < idleSince()) { req._idledOut = true; db.prepare('DELETE FROM sessions WHERE token=?').run(sha256(t)); }
    else if (r && r.expires > Date.now()) { if (Date.now() - r.seen > SEEN_EVERY) db.prepare('UPDATE sessions SET seen=? WHERE token=?').run(Date.now(), sha256(t)); u = { ...r, perms: permsOf(r), is_admin: !!r.is_admin, owner: r.id === cfg.ownerId }; }
  }
  return (req._user = u);
};
const authed = req => !!authUser(req);
const can = (u, area, level = 'view') => area.split('|').some(a => LEVEL[u.perms[a] || 'none'] >= LEVEL[level]);
const requireAuth = (req, res, next) => { const u = authUser(req); return u ? actor.run(u, next) : req._apiDenied ? res.status(403).json({ error: 'A read-only API key can only read client, project, invoice and report data' }) : res.status(401).json({ error: 'auth' }); };

// which permission area each API route needs (deny by default: unknown routes are admin-only)
const RULES = [   // [regex, areas needed to read, areas needed to write]   ('a|b' = either)
  [/^\/about$/, []],
  [/^\/assistant(\/|$)/, [], []],                     // any signed-in person; the route itself checks the assistant's access setting, and its tools go through these rules
  [/^\/emails$/, ['contacts']], [/^\/files(\/|$)/, [], []], [/^\/import\/rows$/, [], []], [/^\/nav\/badges$/, []],      // any signed-in person can see the version
  [/^\/(duplicates|contacts\/merge)$/, ['contacts'], ['contacts']],
  [/^\/contacts\/\d+\/statement(\.pdf|\/email)?$/, ['contacts', 'invoices'], ['contacts', 'invoices']],
  [/^\/contacts\/\d+\/portal(\/reset)?$/, ['contacts'], ['contacts']],
  [/^\/contacts\/(vcards\.vcf|\d+\/vcard\.vcf)$/, ['contacts']], [/^\/contacts\/\d+\/vcard\/email$/, ['contacts'], ['contacts']], [/^\/organizations\/\d+\/vcard\.vcf$/, ['contacts']], [/^\/organizations\/\d+\/vcard\/email$/, ['contacts'], ['contacts']],
  [/^\/organizations(\/\d+)?$/, ['contacts|invoices|quotes|projects|time|recurring|expenses'], ['contacts']],
  [/^\/contacts(\/\d+)?$/, ['contacts|invoices|quotes|projects|time|recurring|expenses'], ['contacts']],    // other screens need to pick a client
  [/^\/(contacts|activities)(\/|$)/, ['contacts']],
  [/^\/accounting\/(export|prefs)$/, ['invoices']],
  [/^\/hour-blocks(\/\d+)?$/, ['projects|time|invoices'], ['invoices']],
  [/^\/billing\/month-end$/, ['time', 'invoices'], ['time', 'invoices']],
  [/^\/projects\/\d+\/bill-(time|fixed)$/, ['projects', 'invoices'], ['projects', 'invoices']],
  [/^\/(project-templates|project-tasks)(\/|$)/, ['projects']],
  [/^\/projects(\/\d+)?$/, ['projects|invoices|quotes|time|recurring'], ['projects']],
  [/^\/projects(\/|$)/, ['projects']],
  [/^\/(time|time_entries)(\/|$)/, ['time']],
  [/^\/quotes\/\d+\/convert$/, ['quotes'], ['quotes', 'invoices']],
  [/^\/quotes(\/|$)/, ['quotes']],
  [/^\/(catalog|item-suggestions)(\/|$)/, ['invoices|quotes']],
  [/^\/(invoices|payments|reminders|credit-notes)(\/|$)/, ['invoices']],
  [/^\/expenses(\/|$)/, ['expenses']],
  [/^\/recurring(\/|$)/, ['recurring']], [/^\/deleted(\/|$)/, ['contacts|projects|time|expenses|quotes|invoices|recurring'], ['contacts|projects|time|expenses|quotes|invoices|recurring']],      // each item checks the area it came from
  [/^\/domains(\/|$)/, ['contacts'], ['contacts']],
  [/^\/find(\/|$)/, ['contacts|invoices|projects|time'], ['contacts|invoices|projects|time']],     // each search checks the kind of record it covers
  [/^\/reports\/(builder|schedules|sales-by-client|payments)(\/|$)/, ['reports', 'invoices']],
  [/^\/companies\/\d+\/layout-preview\.pdf$/, ['companies']],
  [/^\/companies\/email-wording$/, ['companies']],
  [/^\/reports(\/|$)/, ['reports']],
  [/^\/phone\/format$/, []],
  [/^\/api-key$/, ['settings'], ['settings']],
  [/^\/custom-fields$/, [], ['settings']],
  // each dropdown list is changed by the people whose screens use it (or anyone who edits settings)
  [/^\/lists\/(lead_sources|lost_reasons|job_titles|contact_statuses|(point|phone|email|address)_labels)(\/|$)/, [], ['contacts|settings']],
  [/^\/lists\/expense_categories(\/|$)/, [], ['expenses|settings']],
  [/^\/lists\/payment_methods(\/|$)/, [], ['invoices|settings']],
  [/^\/lists\/tax_labels(\/|$)/, [], ['invoices|quotes|settings']],
  [/^\/lists(\/|$)/, [], ['contacts|invoices|expenses|projects|settings']],
  [/^\/prospects\/settings$/, ['contacts'], ['settings']],     // the outreach template and booking link go out in every email: changing them is a settings job
  [/^\/(deals|tasks|prospects)(\/|$)/, ['contacts']],
  [/^\/email(-templates)?(\/|$)/, ['contacts']],
  [/^\/week$/, ['contacts|projects|invoices|quotes']],      // the route leaves out each part this person can't see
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

Object.assign(ctx, {
  RULES,
  AREAS, DUMMY_HASH, LEVEL, attempts, audit, authUser, authed, b32enc, can, cookie, hashCode, permit, permsOf, requireAuth, sha256, totpVerify,
  useRecovery, DAY_CHOICES, IDLE_CHOICES, idleMinutes, idleSince, sessionDays
});
};
