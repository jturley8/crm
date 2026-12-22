// When backups stop working, somebody has to be told: an email to the owner (once a day at most) and a line on the dashboard.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), http = require('http'), path = require('path');
const Database = require('better-sqlite3');
const { boot } = require('./helpers');
let T, api, app, db, g, mode = 'ok';
const mails = () => T.smtp.messages.filter(m => /Subject: CRM backup problem/.test(m.raw)), problems = async () => (await api.get('/dashboard')).data.backup_problems, settle = () => new Promise(r => setTimeout(r, 200));
const set = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v), ago = h => new Date(Date.now() - h * 3600e3).toISOString();
before(async () => {
  g = http.createServer((q, r) => { let n = 0; q.on('data', c => n += c.length); q.on('end', () => {
    const send = (s, o) => { r.writeHead(s, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); };
    if (mode === 'down') return send(503, { error: { message: 'Backend error' } }); if (mode === 'revoked') return send(400, { error: 'invalid_grant' });
    if (/token/.test(q.url)) return send(200, { access_token: 'x', id_token: 'a.' + Buffer.from('{"email":"me@x.test"}').toString('base64url') + '.c', refresh_token: 'r' });
    send(200, /^\/drive\/files\?q/.test(q.url) ? { files: [] } : { id: 'f1', name: 'n', size: n }); }); });
  await new Promise(r => g.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${g.address().port}`;
  T = await boot({ env: { OAUTH_TOKEN_URL: base + '/token', DRIVE_API_URL: base + '/drive', DRIVE_UPLOAD_URL: base + '/upload' } }); api = T.api; app = require('../server.js'); await T.login();
  db = new Database(path.join(T.dir, 'crm.db'));
  const co = (await api.get('/companies')).data[0]; await api.put('/companies/' + co.id, { email: 'owner@me.test' });
  await api.put('/backups/drive/all', { client_id: 'cid', client_secret: 'sec' });
  const u = (await api.post('/backups/drive/all/oauth/start')).data.url; await T.raw('GET', '/oauth/callback?code=c&state=' + new URL(u).searchParams.get('state'));
});
after(() => { db.close(); g.close(); T.close(); });

test('working backups say nothing', async () => {
  await app.driveDaily(); await app.dailyBackup(); await settle();
  assert.equal((await api.get('/backups/drive')).data.targets[0].last_ok, true); assert.deepEqual(await problems(), []); assert.equal(mails().length, 0);
});

test('one hiccup is retried quietly; the second in a row raises the alert, once a day, and success clears it', async () => {
  mode = 'down'; set('bkd_all_last_at', ago(24)); await app.driveDaily(); await settle(); assert.equal(mails().length, 0); assert.deepEqual(await problems(), []);
  set('bkd_all_last_at', ago(7)); await app.driveDaily(); await settle(); assert.equal(mails().length, 1); assert.match((await problems())[0].name, /Google Drive/); assert.match(mails()[0].raw, /Google returned 503/, 'the reason is readable');
  set('bkd_all_last_at', ago(7)); await app.driveDaily(); await settle(); assert.equal(mails().length, 1, 'not again the same day');
  mode = 'ok'; set('bkd_all_last_at', ago(7)); await app.driveDaily(); assert.deepEqual(await problems(), []);
});

test('a refused Google sign-in is reported the first time, and only on the dashboard of people who look after data', async () => {
  mode = 'revoked'; set('bkd_all_last_at', ago(24)); await app.driveDaily(); assert.match((await problems())[0].why, /Sign in again/);
  const grp = (await api.post('/groups', { name: 'Money only', perms: { invoices: 'view' } })).data.id;
  await api.post('/users', { name: 'Vi', email: 'vi@x.test', password: 'viewer-password-1', group_id: grp });
  const admin = T.getCookie(); const r = await T.call('POST', '/api/login', { email: 'vi@x.test', password: 'viewer-password-1' }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]);
  assert.deepEqual(await problems(), []); T.setCookie(admin); mode = 'ok'; set('bkd_all_last_at', ago(7)); await app.driveDaily();
});

test('the daily backup on the server failing is reported too', async () => {
  const dir = path.join(T.dir, 'backups'), was = mails().length; fs.rmSync(dir, { recursive: true }); fs.mkdirSync(dir);
  const real = Database.prototype.backup; Database.prototype.backup = async () => { throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' }); };
  try { await app.dailyBackup(); await app.dailyBackup(); } finally { Database.prototype.backup = real; }
  await settle(); assert.equal(mails().length, was + 1, 'one email, not one an hour'); assert.match((await problems())[0].why, /disk is full/);
  await app.dailyBackup(); assert.deepEqual(await problems(), []);
});

test('restoring a copy from before a feature existed leaves none of today\'s rows pointing at the wrong records', async () => {
  const c = (await api.post('/contacts', { name: 'Now Client', email: 'n@x.test' })).data.id, inv = (await api.post('/invoices', { contact_id: c, status: 'sent', items: [{ description: 'A', qty: 1, unit_price: 10000 }] })).data.id;
  const file = (await api.post('/backups')).data.file, p = path.join(T.dir, 'backups', file), old = new Database(p);
  old.pragma('foreign_keys = OFF'); for (const t of ['client_credit', 'hour_blocks', 'credit_items', 'credit_notes', 'files', 'watched_domains', 'do_not_contact']) old.exec('DROP TABLE ' + t);
  old.prepare("INSERT INTO settings (key,value) VALUES ('mail_queue',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify([{ id: inv, at: '2999-01-01' }])); old.close();
  await api.post('/payments/receive', { contact_id: c, amount: 4000, keep_credit: true }); await api.post('/hour-blocks', { contact_id: c, hours: 5, rate: 100 });
  assert.equal((await api.post(`/invoices/${inv}/credit-notes`, { items: [{ description: 'Off', qty: 1, unit_price: 1000 }] })).status, 200);
  db.prepare("INSERT INTO do_not_contact (email) VALUES ('no@x.test')").run();
  const r = await fetch(`${T.base}/api/data/import?backup=${file}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-crm-import': '1', 'x-confirm-password': 'correct-horse-battery', cookie: T.getCookie() } });
  assert.equal(r.status, 200, await r.clone().text());
  const n = t => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
  for (const t of ['client_credit', 'hour_blocks', 'credit_notes', 'credit_items']) assert.equal(n(t), 0, t);
  assert.equal(n('do_not_contact'), 1, 'people who asked not to be contacted stay on the list'); assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices WHERE id=?').get(inv).n, 1);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='mail_queue'").get().value, '[]', 'no old emails are sent');
});
