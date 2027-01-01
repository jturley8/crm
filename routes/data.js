// Backups, restoring an older copy, Google Drive backups, CSV export
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  OAUTH, S, SECRET_KEY, actor, api, applyIntegrations, audit, authUser, bad, bcrypt, cfg, crypto, dataDir, db, express, filterInvoices, fs, getSettings,
  groupOrganizations, invBase, listInvoices, oauthStates, oauthTokenUrl, path, seal, setSetting, today, unseal, unsealWith, upgradeNames, upgradeParts,
  wrap, ROOT
} = ctx;
// ---------- backups ----------
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'backups');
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
const STANDALONE = ['sessions', 'audit_log', 'settings', 'user_groups', 'do_not_contact', 'catalog_items', 'project_templates', 'saved_reports', 'saved_finds', 'ai_usage'];
const keyFrom = t => { t = String(t || '').trim(); if (!t) return null; return /^[0-9a-f]{64}$/i.test(t) ? Buffer.from(t, 'hex') : crypto.createHash('sha256').update(t).digest(); };
const IMPORT_TABLES = ['users', 'companies', 'organizations', 'contacts', 'projects', 'project_tasks', 'time_entries', 'quotes', 'invoices', 'payments', 'expenses', 'recurring', 'activities', 'deals', 'contact_points', 'saved_reports', 'report_schedules', 'project_templates'];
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
        // a copy made before a feature existed has no table for it. Today's rows would be left pointing at the wrong people and invoices (client credit, prepaid hours, credit notes…),
        // so they are cleared like everything else; the safety backup just taken still has them. Lists that stand on their own, and people who asked not to be contacted, stay.
        for (const t of mainT) if (!oldT.has(t) && !STANDALONE.includes(t)) db.exec(`DELETE FROM main.${t}`);
        db.prepare('DELETE FROM sessions').run(); db.prepare('DELETE FROM user_tokens').run();
        for (const k of ['mail_sending', 'mail_queue']) setSetting(k, '[]');                        // emails that were on their way when the copy was made are not sent now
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
// ---------- start fresh: clear out what was entered while trying the CRM, keeping companies, settings, email and people who sign in ----------
const COUNT = (label, sql) => ({ label, sql });
const FRESH = {
  money: { label: 'Invoices, quotes and payments', needs: [], counts: [COUNT('invoice', 'invoices'), COUNT('quote', 'quotes'), COUNT('payment', 'payments'), COUNT('credit note', 'credit_notes'), COUNT('recurring invoice', 'recurring'), COUNT('prepaid hour block', 'hour_blocks')] },
  time: { label: 'Time and expenses', needs: [], counts: [COUNT('time entry', 'time_entries'), COUNT('expense', 'expenses')] },
  projects: { label: 'Projects and their tasks', needs: ['time'], counts: [COUNT('project', 'projects'), COUNT('task', 'project_tasks')] },          // logged time belongs to a project
  notes: { label: 'Notes, follow-ups and sent-email history', needs: [], counts: [COUNT('entry', 'activities')] },
  people: { label: 'Contacts, organizations, leads and prospects', needs: ['money', 'time', 'projects', 'notes'], counts: [COUNT('contact', 'contacts'), COUNT('organization', 'organizations'), COUNT('lead', 'deals'), COUNT('prospect', 'prospects')] },
};
const FRESH_SQL = {
  money: ['DELETE FROM client_credit', 'DELETE FROM hour_blocks', 'DELETE FROM recurring', 'DELETE FROM quotes', 'DELETE FROM invoices',            // items, payments, history and credit notes go with them
    'UPDATE time_entries SET billed_invoice_id=NULL, block_id=NULL'],                                                                            // time that is kept can be billed again
  time: ['DELETE FROM time_capture', 'UPDATE invoice_items SET expense_id=NULL', 'DELETE FROM time_entries', 'DELETE FROM expenses'],
  projects: ['UPDATE recurring SET project_id=NULL', 'UPDATE hour_blocks SET project_id=NULL', 'DELETE FROM projects'],
  notes: ['DELETE FROM activities'],
  people: ['DELETE FROM cal_upcoming', "DELETE FROM watched_domains WHERE source='auto'", 'DELETE FROM prospects', 'DELETE FROM deals', 'DELETE FROM contacts', 'DELETE FROM organizations'],      // do_not_contact stays: those people asked not to be emailed
};
const FILE_OWNERS = { contact: 'contacts', organization: 'organizations', deal: 'deals', project: 'projects', expense: 'expenses', invoice: 'invoices', quote: 'quotes' };
const freshAdmin = req => { if (!authUser(req)?.is_admin) throw bad('Only an administrator can do this', 403); };
api.get('/data/fresh', wrap((req, res) => {
  freshAdmin(req);
  res.json({ groups: Object.entries(FRESH).map(([key, g]) => ({ key, label: g.label, needs: g.needs, counts: g.counts.map(c => [c.label, db.prepare(`SELECT COUNT(*) n FROM ${c.sql}`).get().n]) })), keep: +getSettings().backup_keep || 30,
    companies: db.prepare("SELECT id, name, COALESCE(invoice_prefix,'') AS invoice_prefix, COALESCE(NULLIF(quote_prefix,''),'Q-') AS quote_prefix, COALESCE(NULLIF(credit_prefix,''),'CN-') AS credit_prefix, number_digits, next_invoice_number, next_quote_number, next_credit_number FROM companies ORDER BY id").all() });
}));
api.post('/data/fresh', wrap(async (req, res) => {
  freshAdmin(req); const me = authUser(req), b = req.body || {}, picked = new Set(Array.isArray(b.groups) ? b.groups : []);
  if (!picked.size || [...picked].some(g => !Object.hasOwn(FRESH, g))) throw bad('Choose what to clear');
  for (const g of picked) for (const n of FRESH[g].needs) if (!picked.has(n)) throw bad(`Clearing “${FRESH[g].label}” also clears “${FRESH[n].label}”. Tick that too.`);
  if (String(b.confirm || '').trim().toUpperCase() !== 'START FRESH') throw bad('Type START FRESH to confirm');
  const nums = []; if (picked.has('money')) for (const [id, n] of Object.entries(b.numbers || {})) {
    if (!db.prepare('SELECT 1 FROM companies WHERE id=?').get(+id)) throw bad('That company was not found', 404);
    for (const k of ['invoice', 'quote', 'credit']) if (n?.[k] !== undefined) nums.push([k, S.int(1, 1e9)(n[k]), +id]);
  }
  if (importing) throw bad('Data is being loaded or cleared already. Try again in a minute.', 409);
  if (ctx.mailActive) throw bad('An email is being sent. Try again in a minute.', 409);
  importing = true;
  try {
    const safety = await makeBackup(), total = () => Object.values(FRESH).flatMap(g => g.counts).reduce((n, c) => n + db.prepare(`SELECT COUNT(*) n FROM ${c.sql}`).get().n, 0), before = total();
    db.transaction(() => {
      for (const g of Object.keys(FRESH)) if (picked.has(g)) for (const sql of FRESH_SQL[g]) db.exec(sql);
      for (const [type, table] of Object.entries(FILE_OWNERS)) db.prepare(`DELETE FROM files WHERE owner_type=? AND owner_id NOT IN (SELECT id FROM ${table})`).run(type);
      db.exec('DELETE FROM trash');                                                             // nor does anything wait in Recently deleted
      if (picked.has('money')) setSetting('mail_queue', '[]');                                  // nothing waiting to go out is sent for an invoice that is gone
      for (const [k, n, id] of nums) db.prepare(`UPDATE companies SET next_${k}_number=? WHERE id=?`).run(n, id);
      if (db.pragma('foreign_key_check').length) throw bad('Some records are linked in a way that could not be cleared, so nothing was changed.');
    })();
    const cleared = before - total(); audit('start_fresh', { user: me, detail: `${[...picked].join(', ')}: ${cleared} records; backup ${safety}`, status: 200, ip: req.ip });
    res.json({ ok: true, cleared, backup: safety });
  } finally { importing = false; }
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
  if (!r.ok || !j.access_token) throw Object.assign(new Error(j.error_description || (typeof j.error === 'string' && j.error) || `Google returned ${r.status}`), { status: r.status === 400 ? 401 : r.status });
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
    project_tasks: q(`SELECT * FROM project_tasks WHERE project_id IN (${prj})`),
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
    hour_blocks: q(`SELECT * FROM hour_blocks WHERE contact_id IN (${mine})`),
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
    for (const [k, v] of [['last_at', new Date().toISOString()], ['last_ok', '1'], ['fails', ''], ['alerted', ''], ['last_msg', `${name} (${Math.max(1, Math.round(buf.length / 1024))} KB)`]]) setSetting(dKey(t, k), v);
    audit('drive_backup', { user: actor.getStore() || { name: 'scheduled' }, detail: `${t}: ${name}`, status: 200 });
    return { name: up.name || name, size: buf.length };
  } catch (e) {
    const msg = driveWhy(e); for (const [k, v] of [['last_at', new Date().toISOString()], ['last_ok', '0'], ['fails', String((+dGet(t, 'fails') || 0) + 1)], ['last_msg', msg]]) setSetting(dKey(t, k), v);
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
api.post('/backups/drive/:t/disconnect', wrap((req, res) => { driveAdmin(); const x = driveTarget(req.params.t); for (const k of ['refresh', 'email', 'folder', 'on', 'last_at', 'last_ok', 'last_msg', 'fails', 'alerted']) setSetting(dKey(x.id, k), ''); res.json(driveView(x)); }));
api.post('/backups/drive/:t/run', wrap(async (req, res) => { driveAdmin(); const r = await runDriveBackup(req.params.t); res.json({ ...r, target: driveView(driveTarget(req.params.t)) }); }));
// ---------- telling someone when backups stop working: an email to the owner (at most one a day for each backup), and a line on the dashboard ----------
const alertedAt = {};                                       // kept in memory too: a full disk can stop the note being saved, and must not cause an email every hour
function backupAlert(t, what, why) {
  const last = Math.max(alertedAt[t] || 0, Date.parse(dGet(t, 'alerted')) || 0); if (Date.now() - last < 23 * 3600e3) return;
  alertedAt[t] = Date.now();
  ctx.notifyOwner(ctx.getCompany(), 'CRM backup problem', `${what} did not work.\n\nReason: ${why}\n\nThe CRM will keep trying, and this email repeats once a day until it works. Check it under Settings, Data & backups:\n${cfg.BASE_URL}/#/settings/data`);
  try { setSetting(dKey(t, 'alerted'), new Date().toISOString()); } catch (e) { console.error('backup alert note', e.message); }
}
// a single hiccup reaching Google is retried quietly; a refused sign-in, a full Drive or a second failure in a row needs a person
const driveStuck = t => dGet(t, 'last_ok') === '0' && (+dGet(t, 'fails') >= 2 || /sign in again|is full/i.test(dGet(t, 'last_msg')));
let localFail = '';
function backupProblems() {
  const out = [], b = listBackups()[0];
  if (localFail) out.push({ name: 'Daily backup', why: localFail }); else if (b && Date.now() - Date.parse(b.created) > 50 * 3600e3) out.push({ name: 'Daily backup', why: 'The newest backup is more than two days old.' });
  for (const x of driveTargets()) if (dSecret(x.id, 'refresh') && dGet(x.id, 'on') === '1' && driveStuck(x.id)) out.push({ name: `Google Drive: ${x.name}`, why: dGet(x.id, 'last_msg') });
  return out;
}
const driveDaily = async () => {
  for (const x of driveTargets()) {
    if (!dSecret(x.id, 'refresh') || dGet(x.id, 'on') !== '1' || driveBusy.has(x.id)) continue;
    const last = Date.parse(dGet(x.id, 'last_at')) || 0, failed = dGet(x.id, 'last_ok') === '0';
    if (Date.now() - last < (failed ? 6 : 23) * 3600e3) continue;          // once a day; after a failure, try again after six hours rather than every hour
    try { await runDriveBackup(x.id); } catch (e) { console.error('drive backup', x.name, e.message); if (driveStuck(x.id)) backupAlert(x.id, `The Google Drive backup of ${x.name}`, dGet(x.id, 'last_msg')); }
  }
};
const dailyBackup = async () => { try { const b = listBackups()[0]; if (!b || Date.now() - Date.parse(b.created) > 23 * 3600e3) await makeBackup(); localFail = ''; } catch (e) {
  console.error('backup failed', e); localFail = /ENOSPC|disk is full|SQLITE_FULL/i.test(e.code + ' ' + e.message) ? 'The server\'s disk is full.' : String(e.message).slice(0, 200);
  backupAlert('local', 'The daily backup on the server', localFail); } };

// ---------- CSV export ----------
const csvCell = v => {
  v = v == null ? '' : String(v); if (/^[=+@\t\r]/.test(v) || /^-(?![\d.]+$)/.test(v)) v = "'" + v;   /* stop spreadsheet formula injection */
  return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const toCSV = rows => rows.length ? [Object.keys(rows[0]).join(','), ...rows.map(r => Object.values(r).map(csvCell).join(','))].join('\r\n') : '';
const EXPORTS = {
  organizations: () => db.prepare('SELECT id,name,website,phone,street,address2,city,region,postcode,country,tax_id,notes,created_at FROM organizations ORDER BY name').all(),
  contacts: () => db.prepare('SELECT id,(SELECT name FROM companies WHERE id=contacts.company_id) AS billed_by,name,first_name,last_name,job_title,company,email,phone,address,street,address2,city,region,postcode,country,currency,locale,tax_id,rate/100.0 AS hourly_rate,terms_days,status,notes,created_at FROM contacts').all(),
  projects: () => db.prepare(`SELECT p.id,c.name AS client,c.company,p.name,p.status,p.rate/100.0 AS hourly_rate,p.budget/100.0 AS budget,p.start_date,p.due_date,p.notes FROM projects p JOIN contacts c ON c.id=p.contact_id`).all().map(r => ({ ...r, notes: ctx.RT.plain(r.notes) })),
  time: () => db.prepare(`SELECT t.id,t.date,c.name AS client,c.company,p.name AS project,t.hours,t.rate/100.0 AS rate,t.description,i.number AS invoice FROM time_entries t JOIN projects p ON p.id=t.project_id JOIN contacts c ON c.id=p.contact_id LEFT JOIN invoices i ON i.id=t.billed_invoice_id ORDER BY t.date`).all(),
  invoices: () => listInvoices().map(i => ({ issued_by: i.issuer, number: i.number, client: i.contact_name, company: i.contact_company, issue_date: i.issue_date, due_date: i.due_date, status: i.display_status, currency: i.currency,
    subtotal: i.subtotal / 100, discount: i.discount / 100, tax_label: i.tax_label, tax_rate: i.tax_rate, tax: i.tax / 100, total: i.total / 100, paid: i.paid / 100, balance: i.balance / 100, fx_rate_to_base: i.fx_rate })),
  invoice_lines: () => db.prepare(`SELECT (SELECT name FROM companies WHERE id=i.company_id) AS issued_by,i.number AS invoice,it.line_date AS date,it.description,it.qty,it.unit_price/100.0 AS unit_price,line_net(it.qty,it.unit_price,it.disc_pct,it.disc_amt)/100.0 AS amount, it.disc_pct AS discount_pct, it.disc_amt/100.0 AS discount, it.notax AS not_taxed FROM invoice_items it JOIN invoices i ON i.id=it.invoice_id WHERE it.kind='' ORDER BY i.id,it.sort`).all(),
  quotes: () => db.prepare(`${ctx.QUOTE_SQL} ORDER BY q.issue_date, q.id`).all().map(ctx.decorateQuote).map(q => ({ issued_by: q.issuer, number: q.number, client: q.contact_name, company: q.contact_company, issue_date: q.issue_date, valid_until: q.valid_until, status: q.display_status, opened: String(q.viewed_at || '').slice(0, 10), currency: q.currency, subtotal: q.subtotal / 100, tax: q.tax / 100, total: q.total / 100, invoice: q.invoice_number || '' })),
  payments: () => db.prepare(`SELECT p.date,(SELECT name FROM companies WHERE id=i.company_id) AS issued_by,i.number AS invoice,c.name AS client,i.currency,p.amount/100.0 AS amount,p.method,p.reference FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN contacts c ON c.id=i.contact_id ORDER BY p.date`).all(),
  expenses: () => db.prepare(`SELECT e.date,(SELECT name FROM companies WHERE id=e.company_id) AS company,e.vendor,e.category,e.currency,e.amount/100.0 AS amount,e.notes FROM expenses e ORDER BY e.date`).all(),
  activities: () => db.prepare(`SELECT a.date,a.type,COALESCE(c.name,'') AS person,COALESCE(o.name,'') AS organization,COALESCE(p.name,'') AS project,COALESCE(d.title,'') AS lead,a.text,a.due_date,a.done,a.pinned,a.by FROM activities a LEFT JOIN contacts c ON c.id=a.contact_id LEFT JOIN organizations o ON o.id=a.organization_id LEFT JOIN projects p ON p.id=a.project_id LEFT JOIN deals d ON d.id=a.deal_id WHERE a.type<>'system' ORDER BY a.date`).all().map(r => ({ ...r, text: ctx.RT.plain(r.text) })),
  deals: () => db.prepare(`SELECT d.id,d.title,d.stage,COALESCE(c.first_name,d.lead_first_name) AS first_name,COALESCE(c.last_name,d.lead_last_name) AS last_name,COALESCE(c.name,d.lead_name) AS person,COALESCE(o.name,d.lead_company) AS organization,COALESCE(NULLIF(d.lead_email,''),c.email,'') AS email,d.lead_phone AS phone,d.value/100.0 AS value,d.currency,d.source,d.expected_close,d.next_step,d.next_step_date,d.lost_reason,d.created_at,d.closed_at FROM deals d LEFT JOIN contacts c ON c.id=d.contact_id LEFT JOIN organizations o ON o.id=d.organization_id ORDER BY d.id`).all(),
};
api.get('/export/invoices.csv', wrap((req, res) => {     // follows the same search and filters as the Invoices screen
  const rows = filterInvoices(invBase(req), req.query), items = db.prepare("SELECT invoice_id, description, details, qty, unit_price FROM invoice_items WHERE kind='' ORDER BY invoice_id, sort, id").all(), by = {};
  for (const it of items) (by[it.invoice_id] ??= []).push(`${it.description}${it.details ? ' — ' + ctx.RT.plain(it.details).replace(/\s+/g, ' ') : ''} (${+it.qty} x ${(it.unit_price / 100).toFixed(2)})`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="invoices-${today()}.csv"`);
  res.send('\ufeff' + toCSV(rows.map(i => ({ issued_by: i.issuer, number: i.number, client: i.contact_name, company: i.contact_company, issue_date: i.issue_date, due_date: i.due_date, status: i.display_status, currency: i.currency,
    subtotal: i.subtotal / 100, discount: i.discount / 100, tax_label: i.tax_label, tax_rate: i.tax_rate, tax: i.tax / 100, total: i.total / 100, paid: i.paid / 100, balance: i.balance / 100, fx_rate_to_base: i.fx_rate, items: (by[i.id] || []).join('; ') }))));
}));
api.get('/export/:table.csv', wrap((req, res) => {
  const fn = EXPORTS[req.params.table]; if (!fn) throw bad('Unknown export', 404);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.table.replace(/[^\w-]/g, '')}-${today()}.csv"`);
  res.send('﻿' + toCSV(fn()));
}));

Object.assign(ctx, {
  backupProblems, csvCell, dailyBackup, driveCallback, driveDaily, toCSV
});
};
