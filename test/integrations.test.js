const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const Database = require('better-sqlite3');
const { boot, startSmtp } = require('./helpers');
let T, api, sm, adminCk, contact;
const PASS = 'Sup3r-Secret-SMTP-pw', KEY = 'sk_test_abcdefghij1234', WH = 'whsec_abcdefghij5678';
before(async () => {
  T = await boot({ smtp: false, env: { SMTP_FROM: undefined, SMTP_HOST: undefined, SMTP_USER: undefined, STRIPE_SECRET_KEY: undefined, STRIPE_WEBHOOK_SECRET: undefined } });
  api = T.api; await T.login(); adminCk = T.getCookie(); sm = await startSmtp();
  contact = (await api.post('/contacts', { name: 'Pay Tester', email: 'pay@example.com', currency: 'USD' })).data.id;
});
after(() => { T.close(); sm.server.close(); });

test('fresh install: nothing configured, simple mode on, tests refuse until saved', async () => {
  const v = (await api.get('/integrations')).data; assert.equal(v.smtp_ready, false); assert.equal(v.stripe_key_set, false);
  const s = (await api.get('/settings')).data; assert.equal(s.simple_mode, '1'); assert.equal(s.smtp_enabled, false); assert.equal(s.stripe_enabled, false);
  assert.equal((await api.post('/integrations/test-email', { to: 'a@b.co' })).status, 400);
  assert.equal((await api.post('/integrations/stripe/test')).status, 400);
  assert.equal((await api.post('/integrations/stripe/webhook')).status, 400);
});

test('validation rejects junk', async () => {
  for (const b of [{ stripe_key: 'hello' }, { stripe_key: 'pk_live_abcdefghijkl' }, { stripe_webhook: 'abc' }, { smtp_host: 'bad host!' }, { smtp_port: '99999' }, { smtp_port: 'x' }, { smtp_from: 'not-an-email' }, { base_url: 'ftp://x.com' }, { base_url: 'nonsense' }, { smtp_pass: 'a\nb' }])
    assert.equal((await api.put('/integrations', b)).status, 400, JSON.stringify(b));
});

test('email: save in the app, send a test, secrets are encrypted at rest and never returned', async () => {
  const r = await api.put('/integrations', { smtp_host: '127.0.0.1', smtp_port: String(sm.port), smtp_user: '', smtp_from: 'billing@boxtobox.test', smtp_pass: PASS });
  assert.equal(r.status, 200); assert.equal(r.data.smtp_ready, true); assert.equal(r.data.smtp_pass_set, true); assert.equal(r.data.src.smtp_host, 'app');
  assert.ok(!JSON.stringify(r.data).includes(PASS));
  assert.equal((await api.get('/settings')).data.smtp_enabled, true);
  assert.ok(!JSON.stringify((await api.get('/settings')).data).includes(PASS) && !JSON.stringify((await api.get('/settings')).data).includes('int_'));
  assert.equal((await api.post('/integrations/test-email', { to: 'nobody' })).status, 400);
  assert.equal((await api.post('/integrations/test-email', { to: 'me@example.com' })).status, 200);
  assert.equal(sm.messages.length, 1); assert.match(sm.messages[0].from, /billing@boxtobox\.test/); assert.match(sm.messages[0].raw, /CRM test email/);
  // the stored value is ciphertext, and the key file is private
  const raw = new Database(path.join(T.dir, process.env.DB_FILE || fs.readdirSync(T.dir).find(f => f.endsWith('.db') || f.endsWith('.sqlite')) || 'crm.db'), { readonly: true });
  const row = raw.prepare("SELECT value FROM settings WHERE key='int_smtp_pass'").get().value; raw.close();
  assert.match(row, /^v1:/); assert.ok(!row.includes(PASS));
  assert.equal(fs.statSync(path.join(T.dir, '.secret')).mode & 0o077, 0, '.secret is owner-only');
});

test('a blank secret leaves the saved one alone; clear removes it', async () => {
  assert.equal((await api.put('/integrations', { smtp_pass: '', smtp_from: 'billing@boxtobox.test' })).data.smtp_pass_set, true);
  assert.equal((await api.put('/integrations', { clear: ['smtp_pass', 'bogus'] })).data.smtp_pass_set, false);
  await api.put('/integrations', { smtp_pass: PASS });
});

test('Stripe: key + webhook secret saved in the app drive the pay button and webhook verification', async () => {
  const r = await api.put('/integrations', { stripe_key: KEY, stripe_webhook: WH }); assert.equal(r.status, 200);
  assert.equal(r.data.stripe_key_set, true); assert.equal(r.data.stripe_key_hint, '…1234'); assert.equal(r.data.stripe_mode, 'test'); assert.equal(r.data.stripe_webhook_set, true);
  assert.ok(!JSON.stringify(r.data).includes(KEY) && !JSON.stringify(r.data).includes(WH));
  assert.equal((await api.get('/settings')).data.stripe_enabled, true);
  assert.equal((await api.post('/integrations/stripe/webhook')).status, 400, 'needs a public https address');
  const stripe = require('stripe')(KEY), payload = JSON.stringify({ id: 'evt_x', type: 'ping', data: { object: {} } });
  const post = secret => fetch(T.base + '/stripe/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret }) }, body: payload });
  assert.equal((await post(WH)).status, 200); assert.equal((await post('whsec_wrong1234567')).status, 400);
  const id = (await api.post('/invoices', { contact_id: contact, status: 'sent', items: [{ description: 'x', qty: 1, unit_price: 5000 }] })).data.id, tok = (await api.get('/invoices/' + id)).data.token;
  assert.match(await (await fetch(T.base + '/pay/' + tok)).text(), /by card or bank/);
  assert.equal((await api.put('/integrations', { clear: ['stripe_key'] })).data.stripe_key_set, false);
  assert.doesNotMatch(await (await fetch(T.base + '/pay/' + tok)).text(), /by card or bank/, 'clearing the key switches card payment off immediately');
});

test('public address: normalised, and drives the links used in emails', async () => {
  const r = await api.put('/integrations', { base_url: 'https://crm.boxtobox.test/' }); assert.equal(r.data.base_url, 'https://crm.boxtobox.test'); assert.equal(r.data.https, true); assert.equal(r.data.webhook_url, 'https://crm.boxtobox.test/stripe/webhook');
  const id = (await api.post('/invoices', { contact_id: contact, status: 'sent', items: [{ description: 'x', qty: 1, unit_price: 100 }] })).data.id;
  assert.match((await api.get(`/invoices/${id}/email-draft`)).data.body, /https:\/\/crm\.boxtobox\.test\/pay\//);
  await api.put('/integrations', { base_url: '' });
});

test('payment link: https only, shown on the public page for open invoices only, and in the PDF', async () => {
  for (const u of ['http://pay.example.com', 'javascript:alert(1)', 'pay.example.com', 'data:text/html,x']) assert.equal((await api.put('/companies/1', { payment_url: u })).status, 400, u);
  assert.equal((await api.put('/companies/1', { payment_url: 'https://paypal.me/boxtobox/', payment_label: 'Pay with PayPal' })).status, 200);
  const mk = async status => { const id = (await api.post('/invoices', { contact_id: contact, status, items: [{ description: 'x', qty: 1, unit_price: 5000 }] })).data.id; return (await api.get('/invoices/' + id)).data; };
  const sent = await mk('sent'), draft = await mk('draft');
  const html = await (await fetch(T.base + '/pay/' + sent.token)).text();
  assert.match(html, /href="https:\/\/paypal\.me\/boxtobox\/"[^>]*rel="noopener noreferrer"/); assert.match(html, /Pay with PayPal/);
  const dh = await fetch(T.base + '/pay/' + draft.token); assert.doesNotMatch(await dh.text(), /paypal\.me/);
  const pdf = await fetch(T.base + '/api/invoices/' + sent.id + '/pdf', { headers: { cookie: T.getCookie() } }); assert.equal(pdf.status, 200); assert.ok((await pdf.arrayBuffer()).byteLength > 1000);
  assert.equal((await api.put('/companies/1', { payment_url: '', payment_label: '' })).status, 200);
});

test('only administrators can see or change integrations; staff never see int_ keys', async () => {
  const g = (await api.get('/groups')).data.groups; const staff = g.find(x => x.name === 'Staff').id, book = g.find(x => x.name === 'Bookkeeper').id;
  await api.post('/users', { email: 'st@example.com', name: 'S', password: 'a-long-test-password', group_id: staff });
  await api.post('/users', { email: 'bk@example.com', name: 'B', password: 'a-long-test-password', group_id: book });
  for (const em of ['st@example.com', 'bk@example.com']) {
    const r = await T.call('POST', '/api/login', { email: em, password: 'a-long-test-password' }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]);
    for (const [m, u, b] of [['get', '/integrations'], ['put', '/integrations', { smtp_host: 'evil.example.com' }], ['post', '/integrations/test-email', { to: 'x@y.co' }], ['post', '/integrations/stripe/test'], ['post', '/integrations/stripe/webhook'], ['get', '/setup-status'], ['post', '/setup-status/dismiss']])
      assert.equal((await api[m](u, b)).status, 403, `${em} ${m} ${u}`);
    assert.ok(!Object.keys((await api.get('/settings')).data).some(k => k.startsWith('int_')));
  }
  T.setCookie(adminCk);
});

test('audit log never contains secrets', async () => {
  const text = JSON.stringify((await api.get('/audit?limit=500')).data);
  assert.ok(text.includes('/integrations')); for (const s of [PASS, KEY, WH]) assert.ok(!text.includes(s));
});

test('simple mode setting round-trips; setup checklist tracks progress and can be dismissed', async () => {
  assert.equal((await api.put('/settings', { simple_mode: 0 })).status, 200); assert.equal((await api.get('/settings')).data.simple_mode, '0');
  assert.equal((await api.put('/settings', { simple_mode: 1 })).status, 200); assert.equal((await api.get('/settings')).data.simple_mode, '1');
  let st = (await api.get('/setup-status')).data, by = Object.fromEntries(st.steps.map(s => [s.key, s.done]));
  assert.equal(by.email, true); assert.equal(by.client, true); assert.equal(by.invoice, true); assert.equal(by.pay, false); assert.equal(by.company, false);
  await api.put('/companies/1', { name: 'BoxToBox.tech', address: '1 Main St' }); await api.put('/companies/1', { payment_url: 'https://paypal.me/x' });
  by = Object.fromEntries((await api.get('/setup-status')).data.steps.map(s => [s.key, s.done])); assert.equal(by.company, true); assert.equal(by.pay, true);
  assert.equal(st.dismissed, false); await api.post('/setup-status/dismiss'); assert.equal((await api.get('/setup-status')).data.dismissed, true);
});

test('a lost encryption key is reported, not crashed on', async () => {
  const Database = require('better-sqlite3'), file = path.join(T.dir, 'crm.db'), d = new Database(file);
  d.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('int_smtp_pass','v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')").run(); d.close();
  const v = (await api.get('/integrations')).data; assert.deepEqual(v.lost, ['smtp_pass']); assert.equal(v.smtp_pass_set, false);
  await api.put('/integrations', { smtp_pass: PASS }); assert.deepEqual((await api.get('/integrations')).data.lost, []);
});

test('mail failures are explained in plain English and remembered for the Settings screen', async () => {
  const x = require('../server.js').explainMailError;
  const c = (msg, code, oauth) => x(Object.assign(new Error(msg), { code }), oauth);
  assert.match(c('Invalid login: 535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant'), /Authenticated SMTP/);
  assert.match(c('Invalid login: 535 5.7.8 Username and Password not accepted'), /username or password/);
  assert.match(c('Invalid login: 535 5.7.8 Username and Password not accepted', 'EAUTH', true), /sign in again/);
  assert.match(c("Can't create new access token for user", undefined, true), /sign in again/);
  assert.match(c('getaddrinfo ENOTFOUND smtp.nope.test', 'EDNS'), /could not be found/);
  assert.match(c('connect ECONNREFUSED 127.0.0.1:1', 'ECONNECTION'), /Could not connect/);
  assert.match(c('Mail command failed: 550 5.7.60 SMTP; Client does not have permissions to send as this sender'), /send from that address/);
  assert.match(c('534-5.7.9 Application-specific password required'), /app password/);
  assert.match(c('something generated separately odd'), /something generated separately odd/, 'unknown errors pass through untouched');
  // a real failure: nothing listens on that port
  await api.put('/integrations', { smtp_host: '127.0.0.1', smtp_port: '1', smtp_from: 'a@b.co', smtp_user: '' });
  const r = await api.post('/integrations/test-email', { to: 'me@example.com' });
  assert.equal(r.status, 400); assert.match(r.data.error, /Could not connect to the mail server/);
  const st = (await api.get('/integrations')).data; assert.equal(st.mail_status.ok, false); assert.match(st.mail_status.message, /Could not connect/); assert.equal(st.mail_mode, 'smtp');
  await api.put('/integrations', { smtp_host: '127.0.0.1', smtp_port: String(sm.port) });
  assert.equal((await api.post('/integrations/test-email', { to: 'me@example.com' })).status, 200);
  assert.equal((await api.get('/integrations')).data.mail_status.ok, true, 'success clears the warning');
});
