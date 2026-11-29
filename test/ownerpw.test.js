const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const ROOT = path.join(__dirname, '..');
// start the app against a data folder with a given CRM_PASSWORD, run some code, and report back
const run = (dir, env, code) => execFileSync(process.execPath, ['-e', `process.env.DATA_DIR=${JSON.stringify(dir)};process.env.CRM_PASSWORD=${JSON.stringify(env)};require('./server.js');const {db}=require('./db.js');const bcrypt=require('bcryptjs');const owner=()=>db.prepare('SELECT * FROM users ORDER BY id LIMIT 1').get();${code};db.pragma('wal_checkpoint(TRUNCATE)');process.exit(0)`], { cwd: ROOT, env: { ...process.env, PORT: '0' } }).toString().trim();

test('CRM_PASSWORD is the starting and recovery password; a password changed in the CRM survives restarts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crmpw-'));
  assert.equal(run(dir, 'first-password-1', `console.log(bcrypt.compareSync('first-password-1', owner().password_hash))`), 'true');
  run(dir, 'first-password-1', `db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync('chosen-in-crm-1',4), owner().id)`);   // owner changes it in the CRM
  assert.equal(run(dir, 'first-password-1', `console.log(bcrypt.compareSync('chosen-in-crm-1', owner().password_hash))`), 'true', 'same env value: their own password stands');
  assert.equal(run(dir, 'recovery-password-2', `console.log(bcrypt.compareSync('recovery-password-2', owner().password_hash))`), 'true', 'a new env value resets it');
});
