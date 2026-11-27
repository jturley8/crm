const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot, daysAgo } = require('./helpers');
let T, api, co, c1, c2;
const wait = ms => new Promise(r => setTimeout(r, ms));
const mk = async (over = {}) => { const r = await api.post('/invoices', { contact_id: c1, status: 'sent', tax_rate: 0, items: [{ description: 'Work', qty: 1, unit_price: 10000 }], ...over }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.id; };
const inv = async id => (await api.get('/invoices/' + id)).data;
before(async () => {
  T = await boot({ stripe: true }); api = T.api; await T.login();
  co = (await api.get('/companies')).data[0].id;
  c1 = (await api.post('/contacts', { name: 'Ann', company: 'Ann <b>Ltd</b>', email: 'ann@example.com', currency: 'USD' })).data.id;
  c2 = (await api.post('/contacts', { name: 'Bob', email: 'bob@example.com', currency: 'USD' })).data.id;
});
after(() => T.close());

test('portal: off by default, token lifecycle, escaped content, drafts hidden', async () => {
  assert.equal((await api.get(`/contacts/${c1}/portal`)).data.enabled, false);
  const a = (await api.post(`/contacts/${c1}/portal`)).data; assert.ok(a.enabled && /\/portal\/[\w-]{16,}$/.test(a.url));
  assert.equal((await api.post(`/contacts/${c1}/portal`)).data.url, a.url, 'enabling twice keeps the link');
  const open = await mk(), draft = await mk({ status: 'draft' });
  const url = a.url.replace(/^https?:\/\/[^/]+/, T.base);
  const html = await (await fetch(url)).text();
  assert.match(html, /View and pay/); assert.match(html, /Ann &lt;b&gt;Ltd&lt;\/b&gt;/); assert.doesNotMatch(html, /<b>Ltd/);
  assert.ok(!html.includes((await inv(draft)).token), 'draft invoice not listed'); assert.ok(html.includes((await inv(open)).token));
  assert.equal((await fetch(url + '/statement.pdf')).headers.get('content-type'), 'application/pdf');
  const r = (await api.post(`/contacts/${c1}/portal/reset`)).data; assert.notEqual(r.url, a.url);
  assert.equal((await fetch(url)).status, 404, 'old link dead');
  assert.equal((await fetch(r.url.replace(/^https?:\/\/[^/]+/, T.base))).status, 200);
  await api.del(`/contacts/${c1}/portal`); assert.equal((await fetch(r.url.replace(/^https?:\/\/[^/]+/, T.base))).status, 404);
  assert.equal((await fetch(T.base + '/portal/nope')).status, 404);
  assert.equal((await api.post('/contacts/99999/portal')).status, 404);
});

test('portal requires a login to manage it', async () => {
  const ck = T.getCookie(); T.setCookie('');
  assert.equal((await api.get(`/contacts/${c1}/portal`)).status, 401); T.setCookie(ck);
});

test('deposit: validated, offered on pay page, amount decided server-side, terms enforced', async () => {
  assert.equal((await api.post('/invoices', { contact_id: c1, deposit: 20000, items: [{ description: 'x', qty: 1, unit_price: 10000 }] })).status, 400, 'deposit over total');
  await api.put('/companies/' + co, { terms_text: 'Pay within terms.', require_terms: 1 });
  const id = await mk({ deposit: 3000 }); const tok = (await inv(id)).token;
  const html = await (await fetch(`${T.base}/pay/${tok}`)).text();
  assert.match(html, /Pay within terms\./); assert.match(html, /Deposit/i); assert.match(html, /type="checkbox"/);
  const post = body => fetch(`${T.base}/pay/${tok}/checkout`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  assert.equal((await post('amount=deposit')).status, 400, 'terms not agreed');
  const r = await post('amount=deposit&agree=1&amount_minor=1'); assert.notEqual(r.status, 400);   // reaches Stripe (fake key) → not a validation error
  assert.ok(((await inv(id)).events || []).some(e => e.type === 'terms'));
  await api.put('/companies/' + co, { require_terms: 0 });
});

test('late fee: applies once, rounds with tax, respects waive flag and grace period', async () => {
  await api.put('/companies/' + co, { late_fee_on: 1, late_fee_days: 14, late_fee_percent: 5, late_fee_label: 'Late fee' });
  const fresh = await mk({ issue_date: daysAgo(30), due_date: daysAgo(10) });       // inside grace
  const late = await mk({ issue_date: daysAgo(60), due_date: daysAgo(30) });
  const waived = await mk({ issue_date: daysAgo(60), due_date: daysAgo(30), late_fee_off: 1 });
  const taxed = await mk({ issue_date: daysAgo(60), due_date: daysAgo(30), tax_rate: 20, items: [{ description: 'W', qty: 1, unit_price: 12345 }] });
  const paid = await mk({ issue_date: daysAgo(60), due_date: daysAgo(30) }); await api.post(`/invoices/${paid}/payments`, { amount: 10000, date: daysAgo(1), method: 'bank' });
  const draft = await mk({ status: 'draft', issue_date: daysAgo(60), due_date: daysAgo(30) });
  const n = T.app ? 0 : require('../server.js').runLateFees(); assert.equal(n, 2);
  const l = await inv(late); assert.equal(l.total, 10500); assert.match(l.items.at(-1).description, /Late fee \(5%\)/);
  const t = await inv(taxed); assert.ok(Math.abs((t.total - 14814) - Math.round(14814 * 0.05)) <= 1, 'fee ≈ 5% of balance incl. tax: ' + t.total);
  for (const id of [fresh, waived, paid, draft]) assert.equal((await inv(id)).items.length, 1);
  assert.equal(require('../server.js').runLateFees(), 0, 'idempotent');
  await api.put('/companies/' + co, { late_fee_on: 0 });
});

test('billable expenses: claim, release on void and on line removal, currency/client mismatch', async () => {
  const ex = async o => (await api.post('/expenses', { vendor: 'Train', amount: 4500, currency: 'USD', contact_id: c1, billable: 1, ...o })).data.id;
  const e1 = await ex(), e2 = await ex({ contact_id: c2 }), e3 = await ex({ currency: 'GBP' }), e4 = await ex({ billable: 0 });
  const id = await mk({ status: 'draft' });
  const avail = (await api.get(`/invoices/${id}/billable-expenses`)).data.map(e => e.id); assert.deepEqual(avail, [e1]);
  assert.equal((await api.post(`/invoices/${id}/expenses`, { ids: [e2] })).status, 400);
  assert.equal((await api.post(`/invoices/${id}/expenses`, { ids: [e3, e4] })).status, 400);
  assert.equal((await api.post(`/invoices/${id}/expenses`, { ids: [] })).status, 400);
  assert.equal((await api.post(`/invoices/${id}/expenses`, { ids: [e1] })).status, 200);
  let d = await inv(id); assert.equal(d.items.length, 2); assert.equal(d.total, 14500);
  assert.equal((await api.post(`/invoices/${id}/expenses`, { ids: [e1] })).status, 400, 'cannot claim twice');
  assert.equal((await api.get(`/invoices/${id}/billable-expenses`)).data.length, 0);
  // removing the line releases it
  await api.put('/invoices/' + id, { items: [d.items[0]].map(i => ({ description: i.description, qty: i.qty, unit_price: i.unit_price })) });
  assert.equal((await api.get(`/invoices/${id}/billable-expenses`)).data.length, 1);
  await api.post(`/invoices/${id}/expenses`, { ids: [e1] });
  await api.post(`/invoices/${id}/status`, { status: 'sent' });
  assert.equal((await api.post(`/invoices/${id}/expenses`, { ids: [e1] })).status, 400, 'only drafts');
  await api.post(`/invoices/${id}/status`, { status: 'void' });
  const again = await mk({ status: 'draft' }); assert.equal((await api.post(`/invoices/${again}/expenses`, { ids: [e1] })).status, 200, 'released by void');
});

test('bulk: mark sent and email with clear skip reasons', async () => {
  const noMail = (await api.post('/contacts', { name: 'No Mail', currency: 'USD' })).data.id;
  const a = await mk({ status: 'draft' }), b = await mk({ status: 'draft' }), v = await mk(); await api.post(`/invoices/${v}/status`, { status: 'void' }); const nm = await mk({ contact_id: noMail });
  let r = (await api.post('/invoices/bulk', { action: 'mark_sent', ids: [a, b, v] })).data;
  assert.equal(r.sent, 2); assert.equal(r.skipped.length, 1); assert.equal((await inv(a)).status, 'sent');
  const before = T.smtp.messages.length;
  r = (await api.post('/invoices/bulk', { action: 'email', ids: [a, nm, v, 999999] })).data;
  assert.equal(r.sent, 1); assert.equal(T.smtp.messages.length, before + 1);
  assert.deepEqual(r.skipped.map(s => s.reason).sort(), ['Client has no email address', 'Not found', 'Void']);
  assert.equal((await api.post('/invoices/bulk', { action: 'email', ids: [] })).status, 400);
  assert.equal((await api.post('/invoices/bulk', { action: 'nuke', ids: [a] })).status, 400);
  assert.equal((await api.post('/invoices/bulk', { action: 'email', ids: Array.from({ length: 51 }, (_, i) => i + 1) })).status, 400);
});

test('notifications: first view and verified payment email the company', async () => {
  await api.put('/companies/' + co, { email: 'owner@example.com', notify_paid: 1, notify_viewed: 1 });
  const id = await mk(), tok = (await inv(id)).token, m0 = T.smtp.messages.length;
  await fetch(`${T.base}/pay/${tok}`); await fetch(`${T.base}/pay/${tok}`); await wait(300);
  assert.equal(T.smtp.messages.length, m0 + 1, 'only the first view notifies');
  assert.match(T.smtp.messages.at(-1).raw, /owner@example\.com/);
  const stripe = require('stripe')('sk_test_123'), payload = JSON.stringify({ id: 'evt_n1', type: 'checkout.session.completed', data: { object: { id: 'cs_n1', payment_status: 'paid', amount_total: 10000, currency: 'usd', payment_intent: 'pi_n1', metadata: { invoice_id: String(id) } } } });
  const sig = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test' });
  assert.equal((await fetch(T.base + '/stripe/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sig }, body: payload })).status, 200);
  await wait(300); assert.match(T.smtp.messages.at(-1).raw, /Payment received/);
});

test('client pages: admin preview links back to the CRM, clients get portal links, nobody else sees the admin bar', async () => {
  const inv = (await api.post('/invoices', { contact_id: c1, status: 'sent', items: [{ description: 'x', qty: 1, unit_price: 100 }] })).data.id;
  const q = (await api.post('/quotes', { contact_id: c1, status: 'sent', items: [{ description: 'y', qty: 1, unit_price: 100 }] })).data.id;
  await api.post('/quotes/' + q + '/status', { status: 'sent' }); await api.post(`/contacts/${c1}/portal`);
  const itok = (await api.get('/invoices/' + inv)).data.token, qtok = (await api.get('/quotes/' + q)).data.token;
  const get = (u, cookie) => fetch(T.base + u, { headers: cookie ? { cookie } : {} }).then(r => r.text());
  assert.match(await get('/pay/' + itok, T.getCookie()), /Back to the CRM/);
  assert.match(await get('/quote/' + qtok, T.getCookie()), /Back to the CRM/);
  assert.doesNotMatch(await get('/pay/' + itok), /Back to the CRM/);
  assert.doesNotMatch(await get('/quote/' + qtok), /Back to the CRM/);
  assert.match(await get('/quote/' + qtok), /\/portal\//);
  assert.match(await get('/pay/' + itok), /\/portal\//);
});
