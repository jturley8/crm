// A deploy stops the server. An email on its way must finish and be recorded; one that can't must never go out twice or be forgotten.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { startSmtp, daysAgo } = require('./helpers');
const PW = 'correct-horse-battery', wait = ms => new Promise(r => setTimeout(r, ms));
let sm, dir, srv, port = 4100 + Math.floor(Math.random() * 400), cookie;
const until = async (fn, what) => { for (let i = 0; i < 200; i++) { if (await fn()) return; await wait(50); } assert.fail('timed out: ' + what); };
async function start() {
  const p = ++port, base = `http://127.0.0.1:${p}`;
  const child = spawn(process.execPath, [path.join(__dirname, '../server.js')], { stdio: 'ignore', env: { ...process.env, PORT: String(p), DATA_DIR: dir, BASE_URL: base, CRM_PASSWORD: PW, SMTP_HOST: '127.0.0.1', SMTP_PORT: String(sm.port), SMTP_FROM: 'billing@example.com' } });
  const exited = new Promise(r => child.on('exit', (code, sig) => r({ code, sig })));
  await until(() => fetch(base + '/healthz').then(r => r.ok).catch(() => false), 'server start');
  const lr = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PW }) }); cookie = lr.headers.get('set-cookie').split(';')[0];
  srv = { child, exited, call: async (method, u, b) => (await fetch(base + '/api' + u, { method, headers: { cookie, 'content-type': 'application/json' }, body: b && JSON.stringify(b) })).json() };
}
const events = id => { const d = new Database(path.join(dir, 'crm.db'), { readonly: true }); try { return d.prepare('SELECT type, detail FROM invoice_events WHERE invoice_id=? ORDER BY id').all(id); } finally { d.close(); } };
const list = key => { const d = new Database(path.join(dir, 'crm.db'), { readonly: true }); try { return JSON.parse(d.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value || '[]'); } finally { d.close(); } };
const mailsTo = a => sm.messages.filter(m => (m.to || []).some(t => t.includes(a))).length;
const client = async n => (await srv.call('POST', '/contacts', { name: n, email: n + '@client.test' })).id;
const invoiceOf = async cid => (await srv.call('GET', '/invoices?company=0')).find(i => i.contact_id === cid);
before(async () => { sm = await startSmtp({ delay: 1200 }); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crmstop-')); await start(); });
after(() => { srv.child.kill('SIGKILL'); sm.server.close(); });

test('a deploy waits for the email in hand; the rest of the queue goes out after the restart, each once', async () => {
  const a = await client('anna'), b = await client('ben');
  for (const c of [a, b]) await srv.call('POST', '/recurring', { contact_id: c, description: 'Support', amount: 10000, interval: 'monthly', next_date: daysAgo(1), auto_send: 1 });
  srv.call('POST', '/recurring/run').catch(() => { });
  await until(() => mailsTo('@client.test') === 1, 'first email');
  const ia = await invoiceOf(a), ib = await invoiceOf(b), first = mailsTo('anna') ? ia : ib, second = first === ia ? ib : ia;
  srv.child.kill('SIGTERM');
  assert.deepEqual(await srv.exited, { code: 0, sig: null });
  assert.ok(events(first.id).some(e => e.type === 'emailed'), 'the email in hand was recorded');
  assert.equal(events(second.id).some(e => e.type === 'emailed'), false); assert.deepEqual(list('mail_queue').map(q => q.id), [second.id]);
  await start();
  await until(() => events(second.id).some(e => e.type === 'emailed'), 'second email after the restart');
  assert.equal(mailsTo('anna'), 1); assert.equal(mailsTo('ben'), 1); assert.deepEqual(list('mail_queue'), []); assert.deepEqual(list('mail_sending'), []);
});

test('killed outright mid-send: it is flagged for checking, not sent again', async () => {
  const c = await client('cara');
  const co = (await srv.call('GET', '/companies'))[0]; await srv.call('PUT', '/companies/' + co.id, { email: 'owner@me.test' });
  const id = (await srv.call('POST', '/invoices', { contact_id: c, items: [{ description: 'Work', qty: 1, unit_price: 5000 }] })).id;
  const db = new Database(path.join(dir, 'crm.db')); db.prepare("UPDATE invoices SET send_on='2020-01-01', send_mail=? WHERE id=?").run(JSON.stringify({ to: ['cara@client.test'] }), id); db.close();   // a scheduled send
  srv.call('POST', `/invoices/${id}/email`, { to: 'cara@client.test' }).catch(() => { });
  await until(() => mailsTo('cara') === 1, 'email under way');
  srv.child.kill('SIGKILL'); await srv.exited;
  assert.deepEqual(list('mail_sending'), [{ id, kind: 'invoice' }]);
  await start();
  await until(() => mailsTo('owner@me.test') === 1, 'owner told');
  await wait(500);
  const inv = await srv.call('GET', '/invoices/' + id);
  assert.equal(mailsTo('cara'), 1, 'not sent twice'); assert.equal(inv.send_on, '', 'the schedule is cleared'); assert.equal(inv.status, 'draft');
  assert.ok(events(id).some(e => e.type === 'warning' && /interrupted/.test(e.detail))); assert.deepEqual(list('mail_sending'), []);
  assert.equal((await srv.call('GET', '/settings')).mail_queue, undefined, 'bookkeeping stays on the server');
});
