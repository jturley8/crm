const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http'), crypto = require('crypto');
const { boot, startSmtp } = require('./helpers');
let T, api, smB, smC, tok, A, B, C, challenge = '';
const jwt = email => 'x.' + Buffer.from(JSON.stringify({ email })).toString('base64url') + '.y';
before(async () => {
  smB = await startSmtp(); smC = await startSmtp();
  tok = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d); req.on('end', () => {
      const f = Object.fromEntries(new URLSearchParams(b)); res.setHeader('content-type', 'application/json');
      if (f.grant_type === 'authorization_code') {
        const ok = f.code === 'good-code' && crypto.createHash('sha256').update(f.code_verifier || '').digest('base64url') === challenge && f.client_secret === 'cs-secret';
        if (!ok) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Code was not valid' })); }
        return res.end(JSON.stringify({ access_token: 'at-1', refresh_token: 'rt-C', id_token: jwt('billing@cco.test'), expires_in: 3600 }));
      }
      if (f.grant_type === 'refresh_token') return res.end(JSON.stringify({ access_token: 'at-C', expires_in: 3600 }));
      res.statusCode = 400; res.end('{}');
    });
  });
  await new Promise(r => tok.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { OAUTH_TOKEN_URL: `http://127.0.0.1:${tok.address().port}/token`, OAUTH_SMTP_HOST: '127.0.0.1', OAUTH_SMTP_PORT: String(smC.port) });
  T = await boot(); api = T.api; await T.login();                   // the shared connection is the built-in fake server, sending as billing@example.com
  A = (await api.get('/companies')).data[0].id;
  B = (await api.post('/companies', { name: 'Bee Co', email: 'hello@bco.test' })).data.id;
  C = (await api.post('/companies', { name: 'Cee Co', email: 'hello@cco.test' })).data.id;
});
after(() => { T.close(); smB.server.close(); smC.server.close(); tok.close(); });
const person = async (company_id, name, email) => (await api.post('/contacts', { company_id, name, email })).data.id;

test('every company starts on the shared connection; only administrators can read or change a company connection', async () => {
  const v = (await api.get(`/companies/${B}/mail`)).data; assert.equal(v.own, false); assert.equal(v.ready, true); assert.equal(v.from, 'billing@example.com');
  const ck = T.getCookie(); T.setCookie('');
  assert.equal((await api.get(`/companies/${B}/mail`)).status, 401); assert.equal((await api.put(`/companies/${B}/mail`, { smtp_host: 'x.test' })).status, 401); T.setCookie(ck);
  assert.equal((await api.get('/companies/9999/mail')).status, 404);
  assert.equal((await api.put(`/companies/${B}/mail`, {})).status, 400, 'nothing to save');
});

test('validation of company mail fields', async () => {
  for (const bad of [{ smtp_host: 'bad host!' }, { smtp_port: '99999' }, { smtp_from: 'nope' }, { oauth_provider: 'yahoo' }, { oauth_tenant: 'bad tenant!' }, { smtp_pass: 'a\nb' }])
    assert.equal((await api.put(`/companies/${B}/mail`, bad)).status, 400, JSON.stringify(bad));
  assert.equal((await api.get(`/companies/${B}/mail`)).data.own, false, 'a rejected save changes nothing');
});

test('SMTP: a company with its own mailbox sends through it, as its own address, and nothing else does', async () => {
  const r = await api.put(`/companies/${B}/mail`, { smtp_host: '127.0.0.1', smtp_port: String(smB.port), smtp_user: 'b@bco.test', smtp_pass: 'pw-secret-B', smtp_from: 'billing@bco.test' });
  assert.equal(r.status, 200); assert.equal(r.data.own, true); assert.equal(r.data.mode, 'smtp'); assert.equal(r.data.smtp_pass_set, true); assert.equal(r.data.from, 'billing@bco.test');
  for (const body of [JSON.stringify(r.data), JSON.stringify((await api.get('/settings')).data), JSON.stringify((await api.get('/companies')).data)]) assert.ok(!body.includes('pw-secret-B') && !/mc\d+_/.test(body));
  assert.equal((await api.get(`/email/status?company_id=${B}`)).data.from, 'billing@bco.test');
  assert.equal((await api.get(`/email/status?company_id=${A}`)).data.from, 'billing@example.com');
  const t = await api.post(`/companies/${B}/mail/test`, { to: 'dest@x.test' }); assert.equal(t.status, 200, JSON.stringify(t.data));
  const m = smB.messages.at(-1); assert.match(m.from, /billing@bco\.test/); assert.match(m.raw, /Bee Co/); assert.match(Buffer.from(m.auth.split(/\s+/).pop(), 'base64').toString(), /pw-secret-B/);
  assert.equal((await api.post(`/companies/${B}/mail/test`, { to: 'bad' })).status, 400);
});

test('emails go out through the right company: personal, invoice, quote, and the BCC copy', async () => {
  const pa = await person(A, 'Alice A', 'alice@a.test'), pb = await person(B, 'Bob B', 'bob@b.test');
  const nShared = T.smtp.messages.length, nB = smB.messages.length;
  assert.equal((await api.post(`/contacts/${pa}/email`, { to: 'alice@a.test', subject: 'From A', body: 'hi' })).status, 200);
  assert.equal((await api.post(`/contacts/${pb}/email`, { to: 'bob@b.test', subject: 'From B', body: 'hi' })).status, 200);
  assert.equal(T.smtp.messages.length, nShared + 1); assert.equal(smB.messages.length, nB + 1);
  assert.match(T.smtp.messages.at(-1).from, /billing@example\.com/); assert.match(smB.messages.at(-1).from, /billing@bco\.test/);
  assert.match(smB.messages.at(-1).raw, /Subject: From B/); assert.match(smB.messages.at(-1).raw, /From: "?Bee Co"? <billing@bco\.test>/);
  assert.ok((await api.get('/contacts/' + pb)).data.activities.some(a => a.type === 'email' && /From B/.test(a.text)));
  const inv = (await api.post('/invoices', { contact_id: pb, items: [{ description: 'Work', qty: 1, unit_price: 10000 }] })).data;
  const n2 = smB.messages.length; const ir = await api.post(`/invoices/${inv.id}/email`, { to: 'bob@b.test' }); assert.equal(ir.status, 200, JSON.stringify(ir.data));
  assert.equal(smB.messages.length, n2 + 1); assert.match(smB.messages.at(-1).raw, /Content-Type: application\/pdf/i);
  assert.equal((await api.get(`/invoices/${inv.id}/email-draft`)).data.enabled, true);
  await api.put('/settings', { mail_copy_me: 1 }); const n3 = smB.messages.length, s3 = T.smtp.messages.length;
  await api.post(`/contacts/${pb}/email`, { to: 'bob@b.test', subject: 'Copy', body: 'x' });
  assert.ok(smB.messages.at(-1).to.some(l => /billing@bco\.test/.test(l)), 'BCC goes to the company address'); assert.equal(T.smtp.messages.length, s3);
  await api.put('/settings', { mail_copy_me: 0 }); assert.equal(smB.messages.length, n3 + 1);
});

test('Google sign-in for a company: PKCE flow, sealed token, XOAUTH2 send, returns to that company\'s page', async () => {
  assert.equal((await api.post(`/companies/${C}/mail/oauth/start`, { provider: 'google' })).status, 400, 'credentials first');
  assert.equal((await api.put(`/companies/${C}/mail`, { oauth_provider: 'google', oauth_client_id: 'cid-C.apps.googleusercontent.com', oauth_client_secret: 'cs-secret' })).status, 200);
  const s = await api.post(`/companies/${C}/mail/oauth/start`, { provider: 'google' }); assert.equal(s.status, 200);
  const u = new URL(s.data.url); challenge = u.searchParams.get('code_challenge'); assert.equal(u.host, 'accounts.google.com'); assert.equal(u.searchParams.get('client_id'), 'cid-C.apps.googleusercontent.com');
  const cb = qs => fetch(T.base + '/oauth/callback?' + qs, { redirect: 'manual' });
  assert.match((await cb('state=nope&code=good-code')).headers.get('location'), /mail_error=/);
  const r = await cb(`state=${u.searchParams.get('state')}&code=good-code`); assert.match(r.headers.get('location'), new RegExp(`#/company/${C}\\?mail=billing%40cco\\.test`));
  assert.match((await cb(`state=${u.searchParams.get('state')}&code=good-code`)).headers.get('location'), /mail_error=/, 'single use');
  const v = (await api.get(`/companies/${C}/mail`)).data; assert.equal(v.oauth_connected, true); assert.equal(v.oauth_email, 'billing@cco.test'); assert.equal(v.mode, 'google'); assert.equal(v.from, 'billing@cco.test');
  assert.ok(!JSON.stringify([v, (await api.get('/settings')).data]).includes('rt-C'));
  assert.equal((await api.post(`/companies/${C}/mail/test`, { to: 'd@x.test' })).status, 200);
  const m = smC.messages.at(-1); assert.match(m.auth, /XOAUTH2/); assert.match(Buffer.from(m.auth.split(/\s+/).pop(), 'base64').toString(), /user=billing@cco\.test[\s\S]*Bearer at-C/);
  assert.equal((await api.get(`/companies/${B}/mail`)).data.oauth_connected, false, 'other companies are untouched');
  assert.equal((await api.post(`/companies/${C}/mail/oauth/disconnect`)).data.oauth_connected, false);
});

test('a company with a broken connection fails safely: others keep working, errors are plain, no mail goes elsewhere', async () => {
  await api.put(`/companies/${B}/mail`, { smtp_port: '1' });             // nothing listens there
  const pb = await person(B, 'Bob 2', 'bob2@b.test'), sharedBefore = T.smtp.messages.length;
  const r = await api.post(`/contacts/${pb}/email`, { to: 'bob2@b.test', subject: 'x', body: 'y' });
  assert.equal(r.status, 502, JSON.stringify(r.data)); assert.match(r.data.error, /Could not connect|mail server/i);
  assert.equal(T.smtp.messages.length, sharedBefore, 'never falls back to another company\'s mailbox');
  assert.equal((await api.get(`/companies/${B}/mail`)).data.status.ok, false);
  const pa = await person(A, 'Alice 2', 'alice2@a.test'); assert.equal((await api.post(`/contacts/${pa}/email`, { to: 'alice2@a.test', subject: 'x', body: 'y' })).status, 200);
  await api.put(`/companies/${B}/mail`, { smtp_port: String(smB.port) });
});

test('"use the shared connection" removes the company mailbox and its secrets; deleting a company cleans up too', async () => {
  const r = (await api.put(`/companies/${B}/mail`, { use_shared: true })).data; assert.equal(r.own, false); assert.equal(r.from, 'billing@example.com');
  const pb = await person(B, 'Bob 3', 'bob3@b.test'), nB = smB.messages.length, nS = T.smtp.messages.length;
  await api.post(`/contacts/${pb}/email`, { to: 'bob3@b.test', subject: 'x', body: 'y' }); assert.equal(smB.messages.length, nB); assert.equal(T.smtp.messages.length, nS + 1);
  const D = (await api.post('/companies', { name: 'Dee Co' })).data.id;
  await api.put(`/companies/${D}/mail`, { smtp_host: '127.0.0.1', smtp_port: String(smB.port), smtp_from: 'd@d.test', smtp_pass: 'zzz' });
  assert.equal((await api.del(`/companies/${D}`)).status, 200);
  const db = require('better-sqlite3')(require('path').join(T.dir, 'crm.db'), { readonly: true });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE ? ESCAPE '\\'").get(`mc${D}\\_%`).n, 0, 'deleted company leaves no secrets');
  assert.ok(db.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'mc%'").get().n > 0, 'other companies keep theirs'); db.close();
});

test('only administrators can see or change company mail connections and calendar links', async () => {
  const admin = T.getCookie(), g = (await api.get('/groups')).data.groups;
  const who = [['Staff', 'st2@example.com'], ['Bookkeeper', 'bk2@example.com']];
  for (const [name, email] of who) assert.equal((await api.post('/users', { email, name, password: 'a-long-test-password', group_id: g.find(x => x.name === name).id })).status, 200);
  for (const [, email] of who) {
    const r = await T.call('POST', '/api/login', { email, password: 'a-long-test-password' }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]);
    for (const [m, u, b] of [['get', `/companies/${A}/mail`], ['put', `/companies/${A}/mail`, { smtp_host: 'evil.test' }], ['post', `/companies/${A}/mail/test`, { to: 'x@y.co' }], ['post', `/companies/${A}/mail/oauth/start`, { provider: 'google' }],
      ['post', `/companies/${A}/mail/oauth/disconnect`], ['get', '/calendar/links'], ['post', '/calendar/set', { company_id: 'all', on: 1 }]]) assert.equal((await api[m](u, b)).status, 403, `${email} ${m} ${u}`);
    assert.ok(!/mc\d+_|cal_token/.test(JSON.stringify((await api.get('/settings')).data)));
  }
  T.setCookie(admin);
});
