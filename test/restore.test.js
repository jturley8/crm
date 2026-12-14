// Disaster drill: the server is gone and all you have is a backup file. Start a brand-new server from it and check nothing is missing or changed.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { boot } = require('./helpers');
let T, api, child;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); });
after(() => { T.close(); if (child) child.kill(); });

test('a backup restores into a working CRM with every figure intact', async () => {
  const c = (await api.post('/contacts', { name: 'Restore Client', email: 'r@x.test', currency: 'GBP', country: 'GB' })).data.id;
  const a = (await api.post('/invoices', { contact_id: c, status: 'sent', tax_rate: 20, items: [{ description: 'Audit', qty: 2.5, unit_price: 12345 }] })).data.id;
  const b = (await api.post('/invoices', { contact_id: c, status: 'sent', items: [{ description: 'Support', qty: 1, unit_price: 9900 }] })).data.id;
  await api.post('/payments/receive', { contact_id: c, currency: 'GBP', amount: 20000, keep_credit: true, allocations: [{ invoice_id: a, amount: 15000 }] });
  await api.post(`/invoices/${b}/apply-credit`);
  await api.put('/invoices/' + a, { items: [{ description: 'Audit', qty: 3, unit_price: 12345 }] });       // leaves a revision
  await api.post('/activities', { contact_id: c, type: 'call', text: 'Talked about renewal' });
  const snap = async (call) => ({ invs: (await call('/invoices?company=0')).map(i => [i.number, i.total, i.paid, i.balance, i.status]).sort(),
    credit: (await call('/payments/credit/' + c)).balances, revisions: (await call('/invoices/' + a)).revisions.length, notes: (await call('/activities?contact_id=' + c)).map(n => n.text).sort(), dash: (await call('/dashboard')).outstanding });
  const was = await snap(async u => (await api.get(u)).data);
  assert.equal(was.revisions, 1);

  const file = (await api.post('/backups')).data.file;
  const buf = Buffer.from(await (await T.raw('GET', '/api/backups/' + file)).arrayBuffer());
  assert.equal(buf.slice(0, 15).toString(), 'SQLite format 3');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crmrestore-')); fs.writeFileSync(path.join(dir, 'crm.db'), buf);     // a new machine: just the backup, no other files

  const port = 3990 + Math.floor(Math.random() * 9);
  child = spawn(process.execPath, [path.join(__dirname, '../server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, SMTP_HOST: '', BASE_URL: `http://127.0.0.1:${port}` }, stdio: 'pipe' });
  let log = ''; child.stdout.on('data', d => log += d); child.stderr.on('data', d => log += d);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100 && !(await fetch(base + '/healthz').then(r => r.ok).catch(() => false)); i++) await new Promise(r => setTimeout(r, 100));
  const lr = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: process.env.CRM_PASSWORD }) });
  assert.equal(lr.status, 200, 'sign in with the same password: ' + log);
  const cookie = lr.headers.get('set-cookie').split(';')[0];
  const now = await snap(async u => (await fetch(base + '/api' + u, { headers: { cookie } })).json());
  assert.deepEqual(now, was);
});
