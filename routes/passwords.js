// Forgotten passwords, invitations and email checks. Each sends a one-time link to the person's sign-in email:
//   reset  — "Forgot password?" on the sign-in page, or "Send password reset link" in Users (valid 1 hour)
//   invite — a new user sets their own password (valid 7 days)
//   verify — confirms the sign-in email belongs to them (valid 7 days)
// Only a hash of each link is stored, links work once, and the forgot-password form answers the same whether or not the account exists.
module.exports = ctx => {
const { api, app, audit, authUser, bad, bcrypt, cfg, db, getSettings, mailOk, sendMail, sha256, token, wrap } = ctx;

const LIFE = { reset: 60 * 60e3, invite: 7 * 864e5, verify: 7 * 864e5 };
const isEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || ''));
const companyName = () => db.prepare('SELECT name FROM companies ORDER BY id LIMIT 1').get()?.name || getSettings().company_name || 'CRM';
// the mailbox system emails go out from: the shared connection, else the first company with its own
const mailCompany = () => mailOk(0) ? 0 : (db.prepare('SELECT id FROM companies ORDER BY id').all().find(c => mailOk(c.id))?.id ?? null);
const canMail = () => mailCompany() !== null;

function makeLink(u, kind) {
  db.prepare('DELETE FROM user_tokens WHERE expires<? OR (user_id=? AND kind=?)').run(Date.now(), u.id, kind);   // one live link of each kind per person
  const t = token(32);
  db.prepare('INSERT INTO user_tokens (hash,user_id,kind,email,expires) VALUES (?,?,?,?,?)').run(sha256(t), u.id, kind, u.email, Date.now() + LIFE[kind]);
  return `${cfg.BASE_URL}/#${kind === 'verify' ? 'verify' : 'reset'}=${t}`;      // after # so the link never reaches server logs
}
// looks a link up without using it; a link stops working if the person's email changed since it was sent
function lookup(t, kinds) {
  const row = db.prepare('SELECT * FROM user_tokens WHERE hash=?').get(sha256(String(t || '')));
  if (!row || row.expires < Date.now() || !kinds.includes(row.kind)) return null;
  const u = db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(row.user_id);
  return u && u.email === row.email ? { row, u } : null;
}

async function sendLink(u, kind) {
  if (!isEmail(u.email)) throw bad(`${u.email} is a username, not an email address, so a link can't be sent. Change their sign-in to an email first.`);
  const co = mailCompany(); if (co === null) throw bad('Email isn\'t set up yet, so the CRM can\'t send links. Set it up in Settings → Email & payments.');
  const url = makeLink(u, kind), name = companyName(), first = ctx.firstOf ? ctx.firstOf(u) : u.name;
  const T = {
    reset: [`Reset your ${name} CRM password`, 'Someone (hopefully you) asked to reset the password for your CRM account.', 'Choose a new password', 'The link works once and expires in 1 hour. If you didn\'t ask for this, ignore this email: your password stays the same.'],
    invite: [`You've been invited to the ${name} CRM`, `An account has been made for you. Your sign-in is ${u.email}.`, 'Set your password', 'The link works once and expires in 7 days.'],
    verify: [`Confirm your email for the ${name} CRM`, `Please confirm that ${u.email} is your email address. Password reset links are sent here.`, 'Confirm my email', 'The link expires in 7 days. If you don\'t have a CRM account, ignore this email.'],
  }[kind];
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const coRow = ctx.getCompany(co || db.prepare('SELECT id FROM companies ORDER BY id LIMIT 1').get().id);
  await sendMail({ co: coRow, to: u.email, subject: T[0],
    text: `Hi ${first},\n\n${T[1]}\n\n${T[2]}: ${url}\n\n${T[3]}\n`,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.5;color:#1d1d1b;max-width:520px">
<p>Hi ${esc(first)},</p><p>${esc(T[1])}</p>
<p style="margin:26px 0"><a href="${esc(url)}" style="background:#0a7a4f;color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600;display:inline-block">${esc(T[2])}</a></p>
<p style="color:#6b6b66;font-size:13px">${esc(T[3])}</p><p style="color:#6b6b66;font-size:12px;word-break:break-all">If the button doesn't work, copy this into your browser:<br>${esc(url)}</p></div>` });
  audit('link_sent', { user: { id: u.id, name: u.email }, detail: kind, status: 200 });
}
const checkPassword = p => { p = String(p || ''); if (p.length < 10) throw bad('Use at least 10 characters'); if (p.length > 200) throw bad('That password is too long'); return p; };

/* ---------- signed out: forgot password, set a new one, confirm an email ---------- */
const tries = new Map();                       // ip / email → recent request times
const limited = (k, n, ms) => { const now = Date.now(), r = (tries.get(k) || []).filter(t => now - t < ms); if (tries.size > 5000) tries.clear(); if (r.length >= n) return true; tries.set(k, [...r, now]); return false; };
app.post('/api/password/forgot', wrap(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!isEmail(email)) throw bad('Enter the email address you sign in with');
  if (limited('ip:' + req.ip, 10, 15 * 60e3)) throw bad('Too many requests. Try again in a few minutes.', 429);
  const u = db.prepare('SELECT * FROM users WHERE email=? AND active=1').get(email);
  if (u && !limited('e:' + email, 3, 60 * 60e3)) await sendLink(u, 'reset').catch(e => audit('link_failed', { user: { name: email }, detail: String(e.message).slice(0, 200), status: 500, ip: req.ip }));
  else if (!u) audit('reset_unknown', { user: { name: email }, status: 200, ip: req.ip });
  res.json({ ok: true });                      // the same answer either way, so the form can't be used to find out who has an account
}));
app.post('/api/password/check', wrap((req, res) => {          // the set-password page: is this link still good, and whose is it?
  const f = lookup(req.body?.token, ['reset', 'invite']);
  res.json(f ? { ok: true, email: f.u.email, name: f.u.name, invite: f.row.kind === 'invite', two_factor: !!f.u.totp_enabled } : { ok: false });
}));
app.post('/api/password/reset', wrap((req, res) => {
  if (limited('r:' + req.ip, 20, 15 * 60e3)) throw bad('Too many requests. Try again in a few minutes.', 429);
  const f = lookup(req.body?.token, ['reset', 'invite']);
  if (!f) throw bad('This link has expired or has already been used. Ask for a new one.', 410);
  const p = checkPassword(req.body.password);
  if (req.body.confirm !== undefined && req.body.confirm !== p) throw bad('The two passwords don\'t match');
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash=?, email_verified=1 WHERE id=?').run(bcrypt.hashSync(p, 10), f.u.id);   // opening the link proves the email is theirs
    db.prepare("DELETE FROM user_tokens WHERE user_id=? AND kind IN ('reset','invite')").run(f.u.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(f.u.id);                                                    // sign out everywhere
  })();
  audit(f.row.kind === 'invite' ? 'password_set' : 'password_reset', { user: { id: f.u.id, name: f.u.email }, status: 200, ip: req.ip });
  res.json({ ok: true, email: f.u.email, two_factor: !!f.u.totp_enabled });
}));
app.post('/api/verify-email', wrap((req, res) => {
  const f = lookup(req.body?.token, ['verify']);
  if (!f) throw bad('This link has expired or was for an older email address. Send a new one from your profile.', 410);
  db.prepare('UPDATE users SET email_verified=1 WHERE id=?').run(f.u.id); db.prepare("DELETE FROM user_tokens WHERE user_id=? AND kind='verify'").run(f.u.id);
  audit('email_verified', { user: { id: f.u.id, name: f.u.email }, status: 200, ip: req.ip });
  res.json({ ok: true, email: f.u.email });
}));

/* ---------- signed in: confirm my own email; administrators send links to others ---------- */
api.post('/account/verify-email', wrap(async (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(authUser(req).id);
  if (u.email_verified) return res.json({ ok: true, already: true });
  await sendLink(u, 'verify'); res.json({ ok: true, to: u.email });
}));
const target = (req) => { const me = authUser(req), u = db.prepare('SELECT u.*, g.is_admin FROM users u JOIN user_groups g ON g.id=u.group_id WHERE u.id=?').get(+req.params.id);
  if (!u) throw bad('Not found', 404); if (u.is_admin && !me.is_admin) throw bad('Only an administrator can change an administrator', 403); if (!u.active) throw bad('That account is turned off'); return u; };
api.post('/users/:id/send-reset', wrap(async (req, res) => { const u = target(req); await sendLink(u, u.last_login ? 'reset' : 'invite'); res.json({ ok: true, to: u.email }); }));
api.post('/users/:id/verify-email', wrap(async (req, res) => { const u = target(req); if (u.email_verified) return res.json({ ok: true, already: true }); await sendLink(u, 'verify'); res.json({ ok: true, to: u.email }); }));

Object.assign(ctx, { sendUserLink: sendLink, canMailLinks: canMail });
};
