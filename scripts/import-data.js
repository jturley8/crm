#!/usr/bin/env node
// Copy the data from an older copy of this CRM into this one.
//   node scripts/import-data.js <old data folder, or an old crm.db file> [--force] [--dry-run]
// The target is DATA_DIR (default: ./data). Stop the app first. Your current data is backed up before anything is replaced.
const fs = require('fs'), path = require('path');
const Database = require('better-sqlite3');
const args = process.argv.slice(2), flag = f => args.includes(f), src0 = args.find(a => !a.startsWith('--'));
const die = m => { console.error('\n✖ ' + m + '\n'); process.exit(1); };
if (!src0 || flag('--help')) die('Usage: node scripts/import-data.js <old data folder or crm.db> [--force] [--dry-run]\n  --dry-run  show what would be copied, change nothing\n  --force    replace the data here even if this copy already has clients or invoices (it is backed up first)');

const srcPath = path.resolve(src0);
if (!fs.existsSync(srcPath)) die(`Not found: ${srcPath}`);
const srcFile = fs.statSync(srcPath).isDirectory() ? path.join(srcPath, 'crm.db') : srcPath;
if (!fs.existsSync(srcFile)) die(`No crm.db inside ${srcPath}. Point this at the old app's data folder.`);
const srcDir = path.dirname(srcFile);
const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data')), dstFile = path.join(dataDir, 'crm.db');
if (path.resolve(srcFile) === path.resolve(dstFile)) die('The old data and this copy are the same folder. Nothing to do.');

const TABLES = ['users', 'companies', 'contacts', 'projects', 'time_entries', 'quotes', 'invoices', 'payments', 'expenses', 'recurring', 'activities'];
const counts = d => Object.fromEntries(TABLES.map(t => { try { return [t, d.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n]; } catch { return [t, null]; } }));
const show = (title, c) => { console.log(title); for (const [t, n] of Object.entries(c)) if (n !== null) console.log('   ' + t.padEnd(14) + n); };

let src;
try { src = new Database(srcFile, { readonly: true, fileMustExist: true }); } catch (e) { die(`Cannot open ${srcFile}: ${e.message}`); }
try { const r = src.pragma('quick_check', { simple: true }); if (r !== 'ok') die(`The old database looks damaged (${r}). Restore it from a backup first.`); } catch (e) { die(`The old file is not a usable database: ${e.message}`); }
const sc = counts(src); if (sc.users === null || sc.contacts === null) die('That file does not look like a CRM database from this app.');
show(`Found in ${srcFile}:`, sc);

fs.mkdirSync(dataDir, { recursive: true });
let hasData = false;
if (fs.existsSync(dstFile)) {
  const dst = new Database(dstFile, { fileMustExist: true, timeout: 0 });
  try { dst.exec('BEGIN EXCLUSIVE'); dst.exec('ROLLBACK'); } catch (e) { dst.close(); die('This copy of the CRM is running or locked. Stop it first (close the terminal running npm start), then run this again.'); }
  const dc = counts(dst); dst.close();
  hasData = ['contacts', 'projects', 'invoices', 'quotes', 'expenses'].some(t => dc[t] > 0);
  if (hasData) show('This copy already contains:', dc);
}
if (flag('--dry-run')) { console.log('\nDry run: nothing was changed.' + (hasData ? ' Add --force to replace the data here.' : '')); process.exit(0); }
if (hasData && !flag('--force')) die('This copy already has data. Importing REPLACES it. Re-run with --force if that is what you want (it is backed up first).');

(async () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-'), bdir = path.join(dataDir, 'backups'); fs.mkdirSync(bdir, { recursive: true });
  if (fs.existsSync(dstFile)) {                                                    // keep what is here, consistent even if it was in WAL mode
    const cur = new Database(dstFile, { readonly: true }); const bk = path.join(bdir, `before-import-${stamp}.db`); await cur.backup(bk); cur.close();
    const sec = path.join(dataDir, '.secret'); if (fs.existsSync(sec)) fs.copyFileSync(sec, path.join(bdir, `before-import-${stamp}.secret`));
    console.log(`\n✔ Backed up the current data to ${bk}`);
  }
  const tmp = path.join(dataDir, `crm.db.import-${process.pid}`);
  await src.backup(tmp); src.close();                                              // a clean single-file copy, even if the old app is still running
  const chk = new Database(tmp); const ok = chk.pragma('integrity_check', { simple: true }); chk.close();
  if (ok !== 'ok') { fs.rmSync(tmp, { force: true }); die(`The copy failed its integrity check (${ok}). Nothing was changed.`); }
  for (const x of ['', '-wal', '-shm']) fs.rmSync(dstFile + x, { force: true });
  fs.renameSync(tmp, dstFile);
  const secSrc = path.join(srcDir, '.secret');                                     // the key that unlocks saved email / Stripe secrets
  if (fs.existsSync(secSrc)) { fs.copyFileSync(secSrc, path.join(dataDir, '.secret')); fs.chmodSync(path.join(dataDir, '.secret'), 0o600); console.log('✔ Copied the encryption key (.secret), so saved email and Stripe settings still work'); }
  else console.log('! No .secret file next to the old database. If it used SECRET_KEY, set the same value here; otherwise re-enter email/Stripe secrets under Settings.');
  process.env.DATA_DIR = dataDir;
  const db = require('../db.js');                                                  // opening it with this version brings the structure up to date
  const dbh = db.db || db;
  const fk = dbh.pragma('foreign_key_check'), qc = dbh.pragma('quick_check', { simple: true });
  dbh.prepare('DELETE FROM sessions').run();                                      // everyone signs in again on the new copy
  show('\n✔ Imported. This copy now contains:', counts(dbh));
  if (qc !== 'ok' || fk.length) console.log(`! Check: integrity ${qc}, ${fk.length} foreign-key problem(s). Your data was copied, but review it.`);
  console.log('\nStart the app as usual (npm start) and sign in with your old password.');
  process.exit(0);
})().catch(e => die(e.stack || e.message));
