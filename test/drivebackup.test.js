const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http'), crypto = require('crypto');
const { boot } = require('./helpers');
let T, api, srv, app, A, B, challenge = '', nextEmail = 'me@owner.test', revoked = false, tokens = 0;
const files = new Map(); let seq = 0;
const live = () => [...files.values()].filter(f => !f.trashed);
const jwt = email => 'x.' + Buffer.from(JSON.stringify({ email })).toString('base64url') + '.y';
function drive(req, res, body) {
  const u = new URL(req.url, 'http://x'), json = (o, c = 200) => { res.statusCode = c; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
  if (!/^Bearer at-/.test(req.headers.authorization || '')) return json({ error: { message: 'Invalid Credentials' } }, 401);
  if (req.method === 'POST' && u.pathname === '/upload/drive/v3/files') {
    const b = Buffer.from('--' + /boundary=(.+)$/.exec(req.headers['content-type'])[1]);
    const p1 = body.indexOf(b), h1 = body.indexOf('\r\n\r\n', p1) + 4, p2 = body.indexOf(Buffer.from('\r\n' + b), h1), meta = JSON.parse(body.subarray(h1, p2).toString());
    const h2 = body.indexOf('\r\n\r\n', p2) + 4, end = body.lastIndexOf(Buffer.from('\r\n' + b + '--')), content = body.subarray(h2, end);
    const f = { id: 'f' + ++seq, name: meta.name, parents: meta.parents, trashed: false, content, created: seq }; files.set(f.id, f); return json({ id: f.id, name: f.name, size: String(content.length) });
  }
  if (u.pathname === '/drive/v3/files' && req.method === 'POST') { const m = JSON.parse(body.toString()); const f = { id: 'd' + ++seq, name: m.name, mime: m.mimeType, parents: [], trashed: false, created: seq }; files.set(f.id, f); return json({ id: f.id }); }
  if (u.pathname === '/drive/v3/files' && req.method === 'GET') {
    const q = u.searchParams.get('q') || '';
    if (/mimeType='application\/vnd.google-apps.folder'/.test(q)) return json({ files: live().filter(f => f.mime && f.name === 'CRM Backups').map(f => ({ id: f.id })) });
    const m = /'([^']+)' in parents/.exec(q); return json({ files: live().filter(f => m && (f.parents || []).includes(m[1])).sort((a, b) => b.created - a.created).map(f => ({ id: f.id, name: f.name })) });
  }
  const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
  if (m) { const f = files.get(decodeURIComponent(m[1])); if (!f) return json({ error: { message: 'File not found' } }, 404); if (req.method === 'PATCH') { Object.assign(f, JSON.parse(body.toString())); return json({ id: f.id }); } return json({ id: f.id, trashed: f.trashed }); }
  json({ error: { message: 'unhandled ' + req.method + ' ' + u.pathname } }, 404);
}
before(async () => {
  srv = http.createServer((req, res) => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => {
    const body = Buffer.concat(c);
    if (req.url === '/token') {
      const f = Object.fromEntries(new URLSearchParams(body.toString())); res.setHeader('content-type', 'application/json');
      if (f.grant_type === 'authorization_code') {
        const ok = f.code === 'good-code' && crypto.createHash('sha256').update(f.code_verifier || '').digest('base64url') === challenge && f.client_secret === 'cs-secret';
        if (!ok) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Code was not valid' })); }
        return res.end(JSON.stringify({ access_token: 'at-1', refresh_token: 'rt-' + nextEmail, id_token: jwt(nextEmail), expires_in: 3600 }));
      }
      if (f.grant_type === 'refresh_token') { if (revoked) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })); } tokens++; return res.end(JSON.stringify({ access_token: 'at-' + tokens, expires_in: 3600 })); }
      res.statusCode = 400; return res.end('{}');
    }
    drive(req, res, body);
  }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  Object.assign(process.env, { OAUTH_TOKEN_URL: base + '/token', DRIVE_API_URL: base + '/drive/v3', DRIVE_UPLOAD_URL: base + '/upload/drive/v3' });
  T = await boot({ smtp: false }); api = T.api; await T.login(); app = require('../server.js');
  A = (await api.get('/companies')).data[0].id; B = (await api.post('/companies', { name: 'Bee Co & Sons', email: 'hello@bco.test' })).data.id;
});
after(() => { T.close(); srv.close(); });
const connect = async (t, extra) => {
  assert.equal((await api.put(`/backups/drive/${t}`, extra)).status, 200);
  const s = await api.post(`/backups/drive/${t}/oauth/start`); assert.equal(s.status, 200, JSON.stringify(s.data));
  const u = new URL(s.data.url); challenge = u.searchParams.get('code_challenge');
  const r = await fetch(T.base + '/oauth/callback?' + new URLSearchParams({ state: u.searchParams.get('state'), code: 'good-code' }), { redirect: 'manual' });
  return { u, loc: r.headers.get('location') };
};
const view = async t => (await api.get('/backups/drive')).data.targets.find(x => x.id === String(t));

test('only administrators; targets are the full backup plus each company; secrets never come back', async () => {
  const g = (await api.get('/groups')).data.groups, admin = T.getCookie();
  await api.post('/users', { email: 'st3@example.com', name: 'S', password: 'a-long-test-password', group_id: g.find(x => x.name === 'Staff').id });
  const r = await T.call('POST', '/api/login', { email: 'st3@example.com', password: 'a-long-test-password' }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]);
  for (const [m, u, b] of [['get', '/backups/drive'], ['put', '/backups/drive/all', { client_id: 'x' }], ['post', '/backups/drive/all/oauth/start'], ['post', '/backups/drive/all/run'], ['post', '/backups/drive/all/disconnect']]) assert.ok([401, 403].includes((await api[m](u, b)).status), `${m} ${u}`);
  T.setCookie(admin);
  const d = (await api.get('/backups/drive')).data; assert.deepEqual(d.targets.map(x => x.id), ['all', String(A), String(B)]); assert.ok(d.targets.every(x => !x.connected && !x.on));
  assert.equal((await api.post('/backups/drive/all/oauth/start')).status, 400, 'credentials first'); assert.equal((await api.post('/backups/drive/all/run')).status, 400, 'sign in first');
  assert.equal((await api.put('/backups/drive/nope', { on: 1 })).status, 404);
  assert.equal((await api.put('/backups/drive/all', { client_id: 'bad id' })).status, 400);
});

test('full backup: Google sign-in with PKCE, folder created once, SQLite file uploaded, old copies trashed, other files untouched', async () => {
  const c = await connect('all', { client_id: 'cid-all.apps.googleusercontent.com', client_secret: 'cs-secret' });
  assert.equal(c.u.host, 'accounts.google.com'); assert.match(c.u.searchParams.get('scope'), /auth\/drive\.file/); assert.equal(c.u.searchParams.get('access_type'), 'offline'); assert.match(c.loc, /#\/settings\?drive=me%40owner\.test/);
  let v = await view('all'); assert.equal(v.connected, true); assert.equal(v.email, 'me@owner.test'); assert.equal(v.on, true); assert.equal(v.secret_set, true);
  const body = JSON.stringify([v, (await api.get('/settings')).data]); assert.ok(!/cs-secret|rt-me@owner|bkd_/.test(body));
  await api.put('/settings', { backup_keep: 2 });
  const r1 = await api.post('/backups/drive/all/run'); assert.equal(r1.status, 200, JSON.stringify(r1.data)); assert.match(r1.data.name, /^crm-full-\d{8}-\d{6}\.db$/);
  const folder = live().find(f => f.name === 'CRM Backups'); assert.ok(folder); const up = live().find(f => f.name === r1.data.name);
  assert.deepEqual(up.parents, [folder.id]); assert.equal(up.content.subarray(0, 15).toString('latin1'), 'SQLite format 3'); assert.ok(up.content.length > 20000);
  const other = { id: 'x' + ++seq, name: 'my-own-notes.txt', parents: [folder.id], trashed: false, content: Buffer.from('keep me'), created: 0 }; files.set(other.id, other);
  await api.post('/backups/drive/all/run'); await api.post('/backups/drive/all/run');
  assert.equal(live().filter(f => /^crm-full-.*\.db$/.test(f.name)).length, 2, 'only the newest two are kept'); assert.ok(files.get(other.id) && !files.get(other.id).trashed, 'unrelated files are never touched');
  assert.equal(live().filter(f => f.name === 'CRM Backups').length, 1, 'folder is reused'); assert.ok(files.get(up.id).trashed, 'the oldest went to the bin');
  v = await view('all'); assert.equal(v.last_ok, true); assert.match(v.last_msg, /crm-full-/); assert.match(v.folder_url, /drive\.google\.com\/drive\/folders\//);
  await api.put('/settings', { backup_keep: 30 });
});

test('a company backup holds only that company\'s data, in its own Drive, under its own account', async () => {
  const pa = (await api.post('/contacts', { company_id: A, name: 'Alice of A', email: 'alice@a.test' })).data.id, pb = (await api.post('/contacts', { company_id: B, name: 'Bob of B', email: 'bob@b.test' })).data.id;
  const org = (await api.post('/organizations', { name: 'Shared Org' })).data.id;
  await api.put('/contacts/' + pb, { organization_id: org }); await api.post('/activities', { organization_id: org, type: 'note', text: 'SECRET ABOUT COMPANY A' });
  await api.post('/activities', { contact_id: pb, type: 'note', text: 'note about bob' }); await api.post('/activities', { contact_id: pa, type: 'note', text: 'note about alice' });
  await api.post('/invoices', { contact_id: pb, items: [{ description: 'B work', qty: 1, unit_price: 12300 }] }); await api.post('/invoices', { contact_id: pa, items: [{ description: 'A work', qty: 1, unit_price: 999 }] });
  await api.post('/deals', { company_id: A, lead_name: 'A lead' }); await api.post('/deals', { company_id: B, lead_name: 'B lead' }); await api.post('/expenses', { company_id: A, vendor: 'A vendor', amount: 500, currency: 'USD' });
  nextEmail = 'accounts@bco.test';
  const c = await connect(String(B), { reuse_from: 'all' }); assert.match(c.loc, /drive=accounts%40bco\.test/);
  assert.equal((await view('all')).email, 'me@owner.test', 'the other target keeps its own account'); assert.equal((await view(B)).email, 'accounts@bco.test');
  const r = await api.post(`/backups/drive/${B}/run`); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.data.name, /^bee-co-sons-\d{8}-\d{6}\.json$/);
  const f = live().find(x => x.name === r.data.name), j = JSON.parse(f.content.toString()), txt = f.content.toString();
  assert.equal(j.kind, 'company-backup'); assert.equal(j.company.id, B); assert.equal(j.company.logo, undefined); assert.equal(j.company.cal_token, undefined);
  assert.deepEqual(j.data.contacts.map(x => x.name), ['Bob of B']); assert.equal(j.data.invoices.length, 1); assert.equal(j.data.invoice_items.length, 1); assert.equal(j.data.invoice_items[0].description, 'B work');
  assert.deepEqual(j.data.deals.map(x => x.lead_name), ['B lead']); assert.equal(j.data.expenses.length, 0); assert.deepEqual(j.data.organizations.map(x => x.name), ['Shared Org']);
  for (const s of ['Alice', 'A work', 'A lead', 'A vendor', 'note about alice', 'SECRET ABOUT COMPANY A', 'rt-me@owner', 'rt-accounts@', 'cs-secret']) assert.ok(!txt.includes(s), 'must not contain ' + s);
  assert.ok(txt.includes('note about bob')); assert.equal(j.counts.contacts, 1);
  assert.ok(!/"(bkd_|int_)/.test(txt), 'no Drive or integration settings');
  const a = JSON.parse((await (async () => { await api.put(`/backups/drive/${A}`, { reuse_from: 'all' }); nextEmail = 'me@owner.test'; await connect(String(A), {}); const rr = await api.post(`/backups/drive/${A}/run`); return live().find(x => x.name === rr.data.name).content.toString(); })()));
  assert.deepEqual(a.data.contacts.map(x => x.name), ['Alice of A']); assert.equal(a.data.expenses.length, 1); assert.ok(!JSON.stringify(a).includes('Bob'));
});

test('failures are explained and recorded, one target failing does not affect another, and the daily check respects its schedule', async () => {
  revoked = true; const r = await api.post('/backups/drive/all/run'); assert.equal(r.status, 502); assert.match(r.data.error, /Sign in again/i);
  let v = await view('all'); assert.equal(v.last_ok, false); assert.match(v.last_msg, /Sign in again/);
  revoked = false; assert.equal((await api.post(`/backups/drive/${B}/run`)).status, 200);
  const n = () => live().filter(f => /^crm-full-/.test(f.name)).length, before = n();
  await app.driveDaily(); assert.equal(n(), before, 'after a failure it waits six hours');
  const set = (k, v) => require('better-sqlite3')(require('path').join(T.dir, 'crm.db')).prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
  set('bkd_all_last_at', new Date(Date.now() - 7 * 3600e3).toISOString()); await app.driveDaily(); assert.equal(n(), before + 1, 'retried after six hours'); assert.equal((await view('all')).last_ok, true);
  await app.driveDaily(); assert.equal(n(), before + 1, 'only once a day when it works');
  await api.put('/backups/drive/all', { on: 0 }); set('bkd_all_last_at', new Date(Date.now() - 30 * 3600e3).toISOString()); await app.driveDaily(); assert.equal(n(), before + 1, 'switched off means no automatic backups');
  assert.equal((await api.post('/backups/drive/all/run')).status, 200, 'but "back up now" still works');
});

test('disconnect forgets the account and tokens; changing the Google app drops the old sign-in', async () => {
  assert.equal((await api.put(`/backups/drive/${B}`, { client_id: 'another-app' })).data.connected, false);
  const d = (await api.post('/backups/drive/all/disconnect')).data; assert.equal(d.connected, false); assert.equal(d.on, false); assert.equal(d.last_at, '');
  assert.equal((await api.post('/backups/drive/all/run')).status, 400);
});
