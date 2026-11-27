const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path');
const { boot } = require('./helpers');
const ROOT = path.join(__dirname, '..');
const OLDKEY = Buffer.from('cd'.repeat(32), 'hex'), STRANGER = Buffer.from('ef'.repeat(32), 'hex');
const sealWith = (key, t) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv), ct = Buffer.concat([c.update(t, 'utf8'), c.final()]); return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'); };
let T, api, adminCk, oldDb, badFkDb, notCrm, srcDir;
const build = (dir, code) => execFileSync(process.execPath, ['-e', `process.env.DATA_DIR=${JSON.stringify(dir)};process.env.CRM_PASSWORD='old-admin-password-1';const app=require('./server.js');const {db}=require('./db.js');${code};db.pragma('wal_checkpoint(TRUNCATE)');process.exit(0)`], { cwd: ROOT, env: { ...process.env, SMTP_HOST: '' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const post = (qs, body, headers = {}) => fetch(`${T.base}/api/data/import?${qs}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-crm-import': '1', cookie: T.getCookie(), ...headers }, body });
const contacts = async () => (await T.api.get('/contacts?company=0')).data.map(c => c.name).sort();
before(async () => {
  srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crmsrc-'));
  const mk = n => path.join(srcDir, n);
  fs.mkdirSync(mk('old')); fs.mkdirSync(mk('badfk')); fs.mkdirSync(mk('plain'));
  build(mk('old'), `const co=db.prepare("INSERT INTO companies (name) VALUES ('Old Co')").run().lastInsertRowid;
    const c=db.prepare("INSERT INTO contacts (name,company,email,company_id) VALUES ('Oldie','Acme','o@acme.com',?)").run(co).lastInsertRowid;
    db.prepare("INSERT INTO invoices (company_id,contact_id,number,token,issue_date,due_date,status,currency) VALUES (?,?,'OLD-1','tokold','2026-01-01','2026-01-31','sent','USD')").run(co,c);
    const set=(k,v)=>db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k,v);
    set('int_smtp_host','smtp.old.test'); set('int_smtp_pass',${JSON.stringify(sealWith(OLDKEY, 'old-smtp-password'))}); set('int_stripe_key',${JSON.stringify(sealWith(STRANGER, 'sk_test_unreadable123'))});
    db.exec("DROP INDEX IF EXISTS idx_contact_portal; ALTER TABLE contacts DROP COLUMN portal_token; ALTER TABLE invoices DROP COLUMN deposit; ALTER TABLE companies DROP COLUMN email_html;")`);
  build(mk('badfk'), `db.pragma('foreign_keys=OFF'); db.prepare("INSERT INTO contacts (name,company_id) VALUES ('Broken',1)").run();
    db.prepare("INSERT INTO invoices (company_id,contact_id,number,token,issue_date,due_date,status,currency) VALUES (1,99999,'BAD-1','tokbad','2026-01-01','2026-01-31','sent','USD')").run()`);
  oldDb = fs.readFileSync(mk('old/crm.db')); badFkDb = fs.readFileSync(mk('badfk/crm.db'));
  const Database = require('better-sqlite3'); const p = new Database(mk('plain/x.db')); p.exec('CREATE TABLE t (a)'); p.close(); notCrm = fs.readFileSync(mk('plain/x.db'));
  T = await boot({ smtp: false }); api = T.api; await T.login(); adminCk = T.getCookie();
  await api.post('/contacts', { name: 'Current One', email: 'c@x.co' }); await api.post('/contacts', { name: 'Current Two', email: 'd@x.co' });
});
after(() => { T.close(); fs.rmSync(srcDir, { recursive: true, force: true }); });

test('upload route refuses requests without the custom header (cross-site form posts cannot send it)', async () => {
  const r = await fetch(`${T.base}/api/data/import?dry=1`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', cookie: T.getCookie() }, body: oldDb }); assert.equal(r.status, 415);
  const f = await fetch(`${T.base}/api/data/import?dry=1`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-crm-import': '1', cookie: T.getCookie() }, body: 'a=b' }); assert.equal(f.status, 415);
});

test('administrators only', async () => {
  const g = (await api.get('/groups')).data.groups.find(x => !x.is_admin);
  await api.post('/users', { email: 'staff@x.co', name: 'S', password: 'a-long-test-password', group_id: g.id });
  const r = await T.call('POST', '/api/login', { email: 'staff@x.co', password: 'a-long-test-password' }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]);
  assert.equal((await post('dry=1', oldDb)).status, 403);
  T.setCookie(''); assert.equal((await post('dry=1', oldDb)).status, 401); T.setCookie(adminCk);
});

test('bad files are refused with a clear message, and a dry run changes nothing', async () => {
  for (const body of [Buffer.from('hello, this is not a database at all, just some text '.repeat(5)), notCrm, Buffer.alloc(10)]) { const r = await post('dry=1', body); assert.equal(r.status, 400); assert.ok((await r.json()).error); }
  const ok = await post('dry=1', oldDb); assert.equal(ok.status, 200); const j = await ok.json(); assert.equal(j.old.contacts, 1); assert.equal(j.current.contacts, 2);
  assert.deepEqual(await contacts(), ['Current One', 'Current Two']);
  assert.equal((await post('dry=1&backup=../../etc/passwd')).status, 404); assert.equal((await post('dry=1&backup=crm-20200101-000000.db')).status, 404);
});

test('wrong or missing password: nothing changes', async () => {
  assert.equal((await post('', oldDb)).status, 403); assert.equal((await post('', oldDb, { 'x-confirm-password': 'wrong' })).status, 403);
  assert.deepEqual(await contacts(), ['Current One', 'Current Two']);
});

test('inconsistent source rolls back completely', async () => {
  const r = await post('', badFkDb, { 'x-confirm-password': process.env.CRM_PASSWORD }); assert.equal(r.status, 400); assert.match((await r.json()).error, /nothing was changed/);
  assert.deepEqual(await contacts(), ['Current One', 'Current Two']);
  assert.equal((await api.post('/contacts', { name: 'Still works', email: 's@x.co' })).status, 200, 'database still writable after a failed import');
  assert.equal((await api.del('/contacts/' + (await api.get('/contacts?company=0')).data.find(c => c.name === 'Still works').id)).status, 200);
});

test('import replaces the data, upgrades old structure, re-locks secrets, signs everyone out, and can be undone', async () => {
  const r = await post('', oldDb, { 'x-confirm-password': process.env.CRM_PASSWORD, 'x-old-secret': 'cd'.repeat(32) }); const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j)); assert.equal(j.signout, true); assert.match(j.safety_backup, /^crm-\d{8}-\d{6}\.db$/); assert.deepEqual(j.secrets_dropped, ['stripe_key']);
  assert.match(r.headers.get('set-cookie'), /sid=;/);
  assert.equal((await api.get('/contacts?company=0')).status, 401, 'session ended');
  // sign in with the OLD admin password (users came with the data)
  const l = await T.call('POST', '/api/login', { email: 'admin', password: 'old-admin-password-1' }, { auth: false }); assert.equal(l.status, 200, JSON.stringify(l.data)); T.setCookie(l.headers.get('set-cookie').split(';')[0]);
  assert.deepEqual(await contacts(), ['Oldie']);
  const og = (await T.api.get('/organizations')).data; assert.equal(og.length, 1); assert.equal(og[0].name, 'Acme'); assert.equal(og[0].people, 1);   // grouped from the old company name
  const inv = (await api.get('/invoices')).data; assert.equal(inv.length, 1); assert.equal(inv[0].number, 'OLD-1'); assert.equal(+inv[0].deposit || 0, 0);
  const v = (await api.get('/integrations')).data; assert.equal(v.smtp_host, 'smtp.old.test'); assert.equal(v.smtp_pass_set, true, 'secret re-sealed with this server key'); assert.equal(v.stripe_key_set, false);
  assert.ok(!JSON.stringify(v).includes('old-smtp-password'));
  assert.ok((await api.get('/audit')).data.some(a => a.action === 'data_import' && /safety backup/.test(a.detail)), 'recorded in the activity log, which was kept');
  // undo: restore the safety backup made just before
  const back = await post(`backup=${j.safety_backup}`, undefined, { 'x-confirm-password': 'old-admin-password-1' }); assert.equal(back.status, 200, await back.text());
  const l2 = await T.call('POST', '/api/login', { email: 'admin', password: process.env.CRM_PASSWORD }, { auth: false }); assert.equal(l2.status, 200); T.setCookie(l2.headers.get('set-cookie').split(';')[0]);
  assert.deepEqual(await contacts(), ['Current One', 'Current Two'], 'previous data is back');
});
