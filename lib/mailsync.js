// Email sync: reads the mailbox the CRM sends from (Google or Microsoft 365 sign-in connections) and logs every email to or from a
// contact on that person's page, like HubSpot's inbox logging. Inbox and Sent are checked every 15 minutes; the first run looks back 30 days.
// Only messages with a known contact are kept: the subject and the first few lines, never attachments. Nothing is written to the mailbox.
module.exports = ctx => {
const { db, getSettings, setSetting, today } = ctx;

try { db.exec("ALTER TABLE activities ADD COLUMN ext_id TEXT DEFAULT ''"); } catch { /* there */ }
try { db.exec("ALTER TABLE activities ADD COLUMN direction TEXT DEFAULT ''"); } catch { /* there */ }
db.exec("CREATE INDEX IF NOT EXISTS idx_act_ext ON activities(ext_id) WHERE ext_id<>''");

const IMAP = { google: { host: 'imap.gmail.com', scope: 'https://mail.google.com/' }, microsoft: { host: 'outlook.office365.com', scope: 'https://outlook.office.com/IMAP.AccessAsUser.All offline_access' } };
const LOOKBACK_DAYS = 30, MAX_PER_RUN = 500;
const norm = a => String(a || '').trim().toLowerCase();

// which mailboxes to read: the shared connection and each company's own, when they are a Google or Microsoft sign-in
function accounts() {
  const out = [], seen = new Set();
  for (const id of [0, ...db.prepare('SELECT id FROM companies ORDER BY id').all().map(r => r.id)]) {
    if (id && !ctx.ownMail(id)) continue;
    const c = ctx.mailConf(id || null);
    if (!c.oauth_provider || !IMAP[c.oauth_provider] || !c.oauth_refresh || !c.oauth_email || seen.has(norm(c.oauth_email))) continue;
    seen.add(norm(c.oauth_email)); out.push({ key: norm(c.oauth_email), company_id: id || null, c });
  }
  return out;
}

async function accessToken(c) {
  const body = new URLSearchParams({ client_id: c.oauth_client_id, client_secret: c.oauth_client_secret, refresh_token: c.oauth_refresh, grant_type: 'refresh_token', scope: IMAP[c.oauth_provider].scope });
  const r = await fetch(ctx.oauthTokenUrl(c.oauth_provider, c), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    const why = String(j.error_description || j.error || r.status);
    throw new Error(/scope|consent|AADSTS65001|invalid_grant/i.test(why) ? `Reading email needs permission. Reconnect ${c.oauth_provider === 'microsoft' ? 'Microsoft 365' : 'Google'} under Settings → Email to allow it.` : 'Could not sign in to read email: ' + why.slice(0, 160));
  }
  return j.access_token;
}

// email address → contact ids (main email and extra emails), and the addresses that are yours (never matched)
function directory() {
  const map = new Map(), add = (e, id) => { e = norm(e); if (!e || !e.includes('@')) return; if (!map.has(e)) map.set(e, new Set()); map.get(e).add(id); };
  for (const r of db.prepare("SELECT id, email FROM contacts WHERE email<>''").all()) add(r.email, r.id);
  for (const r of db.prepare("SELECT contact_id AS id, value FROM contact_points WHERE kind='email' AND contact_id IS NOT NULL").all()) add(r.value, r.id);
  const own = new Set([...db.prepare("SELECT email FROM companies WHERE email<>''").all().map(r => norm(r.email)), ...db.prepare("SELECT email FROM users WHERE email<>''").all().map(r => norm(r.email))]);
  return { map, own };
}

// log one message on each matching contact; returns how many notes were added
function logMessage(m, dir, mine) {
  const { map, own } = directory();
  own.add(norm(mine));
  const id = String(m.messageId || '').trim() || `${m.date}|${m.subject}|${(m.from || [])[0] || ''}`;
  const people = dir === 'in' ? (m.from || []) : [...(m.to || []), ...(m.cc || [])];
  const ids = new Set(); for (const a of people) { const e = norm(a); if (own.has(e)) continue; for (const c of map.get(e) || []) ids.add(c); }
  if (!ids.size) return 0;
  const text = `${dir === 'in' ? 'Received' : 'Sent'}: ${String(m.subject || '(no subject)').slice(0, 300)}${m.snippet ? '\n\n' + m.snippet : ''}`;
  const date = /^\d{4}-\d{2}-\d{2}/.test(m.date || '') ? m.date.slice(0, 10) : today();
  let n = 0;
  for (const cid of ids) {
    if (db.prepare('SELECT 1 FROM activities WHERE ext_id=? AND contact_id=?').get(id, cid)) continue;
    db.prepare("INSERT INTO activities (contact_id,type,text,date,by,ext_id,direction) VALUES (?,'email',?,?,?,?,?)").run(cid, text, date, 'Email sync', id, dir); n++;
  }
  return n;
}
const snippetOf = t => String(t || '').replace(/\r/g, '').split('\n').filter(l => !/^>/.test(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n')
  .split(/\n(?:On .{5,200}wrote:|-----Original Message-----|From: .+\nSent: )/)[0].trim().slice(0, 600);

async function syncAccount(a, state) {
  const { ImapFlow } = require('imapflow'), { simpleParser } = require('mailparser');
  const client = new ImapFlow({ host: process.env.MAILSYNC_IMAP_HOST || IMAP[a.c.oauth_provider].host, port: +process.env.MAILSYNC_IMAP_PORT || 993, secure: process.env.MAILSYNC_IMAP_PORT ? false : true,
    auth: { user: a.c.oauth_email, accessToken: await accessToken(a.c) }, logger: false, socketTimeout: 60000 });
  await client.connect();
  let logged = 0, seen = 0;
  try {
    const boxes = await client.list(), sent = boxes.find(b => b.specialUse === '\\Sent');
    for (const [name, path, dir] of [['inbox', 'INBOX', 'in'], ['sent', sent && sent.path, 'out']]) {
      if (!path) continue;
      const lock = await client.getMailboxLock(path);
      try {
        const box = client.mailbox, st = state[name] || {};
        const fresh = String(st.validity) !== String(box.uidValidity);
        const since = new Date(Date.now() - LOOKBACK_DAYS * 864e5);
        const uids = fresh ? await client.search({ since }, { uid: true }) : await client.search({ uid: `${(st.uid || 0) + 1}:*` }, { uid: true });
        const todo = (uids || []).filter(u => fresh || u > (st.uid || 0)).sort((x, y) => x - y).slice(-MAX_PER_RUN);
        let top = fresh ? 0 : st.uid || 0;
        for (const uid of todo) {
          const msg = await client.fetchOne(String(uid), { uid: true, envelope: true, source: { maxLength: 65536 } }, { uid: true });
          top = Math.max(top, uid); seen++; if (!msg) continue;
          const e = msg.envelope || {}, addr = l => (l || []).map(x => x.address).filter(Boolean);
          let snippet = '';
          if (msg.source) { try { const p = await simpleParser(msg.source, { skipHtmlToText: false, skipImageLinks: true }); snippet = snippetOf(p.text || ''); } catch { /* headers only */ } }
          logged += logMessage({ messageId: e.messageId, subject: e.subject, date: e.date ? new Date(e.date).toISOString() : '', from: addr(e.from), to: addr(e.to), cc: addr(e.cc), snippet }, dir, a.c.oauth_email);
        }
        state[name] = { validity: String(box.uidValidity), uid: Math.max(top, fresh ? (box.uidNext || 1) - 1 : top) };   // on a first run everything already there counts as seen
      } finally { lock.release(); }
    }
  } finally { await client.logout().catch(() => { }); }
  return { logged, seen };
}

let busy = false;
async function runMailSync(force = false) {
  const s = getSettings(); if (busy || (!force && s.mailsync_on !== '1')) return null;
  busy = true; const result = { at: new Date().toISOString(), accounts: [] };
  try {
    let state = {}; try { state = JSON.parse(s.mailsync_state || '{}'); } catch { state = {}; }
    for (const a of accounts()) {
      try { const r = await syncAccount(a, state[a.key] ||= {}); result.accounts.push({ email: a.c.oauth_email, ok: true, ...r }); }
      catch (e) { result.accounts.push({ email: a.c.oauth_email, ok: false, error: String(e.message || e).slice(0, 300) }); }
    }
    setSetting('mailsync_state', JSON.stringify(state));
    if (!result.accounts.length) result.note = 'No Google or Microsoft 365 sign-in connection to read from.';
    setSetting('mailsync_last', JSON.stringify(result));
  } finally { busy = false; }
  return result;
}

// settings: on / off, what was found last time, and "check now"
const status = () => { const s = getSettings(); let last = null; try { last = JSON.parse(s.mailsync_last || 'null'); } catch { last = null; }
  return { on: s.mailsync_on === '1', last, accounts: accounts().map(a => ({ email: a.c.oauth_email, provider: a.c.oauth_provider })) }; };
ctx.api.get('/mail-sync', ctx.wrap((req, res) => res.json(status())));
ctx.api.put('/mail-sync', ctx.wrap((req, res) => { setSetting('mailsync_on', req.body.on ? '1' : '0'); res.json(status()); if (req.body.on) runMailSync().catch(() => { }); }));
ctx.api.post('/mail-sync/run', ctx.wrap(async (req, res) => { await runMailSync(true); res.json(status()); }));

Object.assign(ctx, { mailDirectory: directory, mailSyncAccounts: accounts, mailSyncLog: logMessage, mailSnippet: snippetOf, runMailSync });
};
