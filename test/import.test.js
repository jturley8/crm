const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const ROOT = path.join(__dirname, '..'), SCRIPT = path.join(ROOT, 'scripts', 'import-data.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crmimp-'));
const node = (code, dir) => execFileSync(process.execPath, ['-e', code], { env: { ...process.env, DATA_DIR: dir }, cwd: ROOT, encoding: 'utf8' });
const run = (args, dir) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, DATA_DIR: dir }, cwd: ROOT, encoding: 'utf8' });
let old, fresh;
before(() => {
  old = tmp(); fresh = tmp();
  // build an "older version": real data, then remove columns that newer versions added
  node(`const {db,setSetting}=require('./db.js');
    const co=db.prepare("INSERT INTO companies (name) VALUES ('Old Co')").run().lastInsertRowid;
    const c=db.prepare("INSERT INTO contacts (name,company,email,company_id) VALUES ('Ann','Acme','a@acme.com',?)").run(co).lastInsertRowid;
    db.prepare("INSERT INTO invoices (company_id,contact_id,number,token,issue_date,due_date,status,currency) VALUES (?,?,'INV-1','tok1','2026-01-01','2026-01-31','sent','USD')").run(co,c);
    setSetting('int_smtp_host','smtp.old.test');
    db.exec("DROP INDEX IF EXISTS idx_contact_portal; ALTER TABLE contacts DROP COLUMN portal_token; ALTER TABLE invoices DROP COLUMN deposit; ALTER TABLE companies DROP COLUMN email_html;");`, old);
  fs.writeFileSync(path.join(old, '.secret'), 'ab'.repeat(32), { mode: 0o600 });
});
after(() => { for (const d of [old, fresh]) fs.rmSync(d, { recursive: true, force: true }); });

test('refuses bad input without touching anything', () => {
  assert.notEqual(run([], fresh).status, 0);
  assert.match(run([path.join(os.tmpdir(), 'nope-' + Date.now())], fresh).stderr, /Not found/);
  const junk = tmp(); fs.writeFileSync(path.join(junk, 'crm.db'), 'this is not a database'); assert.notEqual(run([junk], fresh).status, 0); fs.rmSync(junk, { recursive: true });
  assert.match(run([old], old).stderr, /same folder/);
  assert.ok(!fs.existsSync(path.join(fresh, 'crm.db')));
});

test('dry run shows what is there and changes nothing', () => {
  const r = run([old, '--dry-run'], fresh); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /contacts\s+1/); assert.match(r.stdout, /Dry run/); assert.ok(!fs.existsSync(path.join(fresh, 'crm.db')));
});

test('import brings old data forward, upgrades its structure, keeps the key, and is idempotent', () => {
  const r = run([old], fresh); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /Imported/);
  assert.equal(fs.readFileSync(path.join(fresh, '.secret'), 'utf8'), 'ab'.repeat(32));
  const out = JSON.parse(node(`const {db,getSettings}=require('./db.js');
    const cols=t=>db.prepare('PRAGMA table_info('+t+')').all().map(c=>c.name);
    console.log(JSON.stringify({inv:db.prepare("SELECT number FROM invoices").all(), co:db.prepare("SELECT name FROM companies").all().map(x=>x.name), smtp:getSettings().int_smtp_host,
      newCols:[cols('invoices').includes('deposit'),cols('contacts').includes('portal_token'),cols('companies').includes('email_html')]}))`, fresh));
  assert.deepEqual(out.inv, [{ number: 'INV-1' }]); assert.ok(out.co.includes('Old Co')); assert.equal(out.smtp, 'smtp.old.test'); assert.deepEqual(out.newCols, [true, true, true], 'newer columns were added');
  assert.equal(JSON.stringify(fs.readdirSync(path.join(fresh, 'backups'))), '[]', 'nothing to back up on an empty target');
});

test('a copy that already has data is protected: needs --force, and is backed up first', () => {
  let r = run([old], fresh); assert.notEqual(r.status, 0); assert.match(r.stderr, /--force/);
  node(`const {db}=require('./db.js'); db.prepare("INSERT INTO contacts (name,email,company_id) VALUES ('Newer','n@x.co',1)").run()`, fresh);
  r = run([old, '--force'], fresh); assert.equal(r.status, 0, r.stdout + r.stderr);
  const bk = fs.readdirSync(path.join(fresh, 'backups')).filter(f => /^before-import-.*\.db$/.test(f)); assert.equal(bk.length, 1, 'previous data backed up');
  const n = node(`const {db}=require('./db.js'); console.log(db.prepare("SELECT COUNT(*) n FROM contacts").get().n)`, fresh).trim(); assert.equal(n, '1', 'replaced by the old data');
  const Database = require('better-sqlite3'); const b = new Database(path.join(fresh, 'backups', bk[0]), { readonly: true }); assert.equal(b.prepare("SELECT COUNT(*) n FROM contacts").get().n, 2, 'the backup holds what was replaced'); b.close();
});
