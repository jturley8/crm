// Regression tests for defects found in the November 2026 server audit.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, A, B;
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login();
  A = (await api.post('/contacts', { name: 'Audit A', country: 'US' })).data.id;
  B = (await api.post('/contacts', { name: 'Audit B', country: 'US' })).data.id;
});
after(() => T.close());
const inv = async (contact, extra = {}) => (await api.post('/invoices', { contact_id: contact, items: [{ description: 'Work', qty: 1, unit_price: 10000 }], ...extra })).data.id;

test('an invoice line cannot claim another client\'s time, or time already billed elsewhere', async () => {
  const pb = (await api.post('/projects', { contact_id: B, name: 'B project' })).data.id;
  const tb = (await api.post('/time_entries', { project_id: pb, hours: 2, description: 'B work' })).data.id;
  await inv(A, { items: [{ description: 'Sneaky', qty: 1, unit_price: 100, time_entry_ids: [tb] }] });
  assert.equal((await api.get('/time')).data.find(t => t.id === tb).billed_invoice_id, null, 'client A\'s invoice must not mark client B\'s time as billed');
  const pa = (await api.post('/projects', { contact_id: A, name: 'A project' })).data.id;
  const ta = (await api.post('/time_entries', { project_id: pa, hours: 1 })).data.id;
  const first = await inv(A, { items: [{ description: 'Real', qty: 1, unit_price: 100, time_entry_ids: [ta] }] });
  await inv(A, { items: [{ description: 'Again', qty: 1, unit_price: 100, time_entry_ids: [ta] }] });
  assert.equal((await api.get('/time')).data.find(t => t.id === ta).billed_invoice_id, first, 'already-billed time stays on its first invoice');
});

test('recurring_id cannot be set from the API', async () => {
  const id = await inv(A, { recurring_id: 999999 });
  assert.equal((await api.get('/invoices/' + id)).data.recurring_id, null);
});

test('a manual payment that reuses a reference is refused, not silently dropped', async () => {
  const i1 = await inv(A), i2 = await inv(B);
  for (const i of [i1, i2]) await api.post(`/invoices/${i}/status`, { status: 'sent' });
  assert.equal((await api.post(`/invoices/${i1}/payments`, { amount: 5000, method: 'check', reference: '1001' })).status, 200);
  const r = await api.post(`/invoices/${i2}/payments`, { amount: 5000, method: 'check', reference: '1001' });
  assert.equal(r.status, 409, 'the caller must be told');
  assert.match(r.data.error, /reference/i);
  assert.equal((await api.get('/invoices/' + i2)).data.paid, 0);
});

test('a CSV import is logged against the person who ran it', async () => {
  await api.post('/import/rows', { type: 'contacts', rows: [{ name: 'Imported Audit' }] });
  const log = (await api.get('/audit?limit=50')).data;
  const rows = Array.isArray(log) ? log : log.rows || log.entries || [];
  const e = rows.find(x => x.action === 'import');
  assert.ok(e, 'import is in the activity log'); assert.ok(e.user_name, 'with a user');
});

test('per-company email settings get their own permission rule (it used to be shadowed by the general companies rule)', () => {
  const app = require('../server.js'), r = app.ruleFor('/companies/1/mail');
  assert.deepEqual(r[1], ['settings']); assert.deepEqual(r[2], ['settings']);
  assert.deepEqual(app.ruleFor('/companies/1')[1], [], 'everyone may still read companies');
});

test('saved list views live in the account: validated, per person, size-limited', async () => {
  const v = { contacts: [{ name: 'Leads', hash: '#/contacts?tab=people&status=lead', mode: 'grid', density: 'compact', sort: { col: 'Name', dir: 'descending' } }, { name: 'Bad', hash: 'javascript:alert(1)' }], nope: [{ name: 'x', hash: '#/x' }] };
  const r = await api.put('/account/views', { views: v }); assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.data), ['contacts']); assert.equal(r.data.contacts.length, 1, 'a non-app link is dropped');
  assert.equal((await api.get('/account/views')).data.contacts[0].sort.dir, 'descending');
  assert.equal((await api.put('/account/views', { views: [] })).status, 400);
  const big = { contacts: Array.from({ length: 30 }, (_, i) => ({ name: 'v' + i, hash: '#/contacts?q=' + 'x'.repeat(990), cols: 'y'.repeat(2000) })) };
  assert.equal((await api.put('/account/views', { views: { ...big, invoices: big.contacts.map(x => ({ ...x, hash: '#/invoices?q=' + 'x'.repeat(990) })) } })).status, 400);
});

test('payments on a void invoice cannot be removed', async () => {
  const i = await inv(A); await api.post(`/invoices/${i}/status`, { status: 'sent' });
  await api.post(`/invoices/${i}/payments`, { amount: 2000, method: 'bank', reference: 'void-keep-1' });
  { const d = new (require('better-sqlite3'))(require('path').join(T.dir, 'crm.db')); d.prepare("UPDATE invoices SET status='void' WHERE id=?").run(i); d.close(); }      // voided before voiding a paid invoice was blocked
  const pid = (await api.get('/invoices/' + i)).data.payments[0].id;
  const r = await api.del('/payments/' + pid); assert.equal(r.status, 400); assert.match(r.data.error, /void/);
  assert.equal((await api.get('/invoices/' + i)).data.payments.length, 1);
});

test('products and services can have several rates, per currency, and they are offered on invoice lines', async () => {
  const id = (await api.post('/catalog', { description: 'Site visit', unit_price: 15000, rates: [{ label: 'Standard', currency: 'USD', unit_price: 15000 }, { label: 'After hours', currency: 'USD', unit_price: 22500 }, { label: 'Standard', currency: 'GBP', unit_price: 12000 }] })).data.id;
  let it = (await api.get('/catalog')).data.find(x => x.id === id);
  assert.equal(it.rates.length, 3); assert.equal(it.show_rate, 1);
  const sug = (await api.get('/item-suggestions')).data.find(x => x.description === 'Site visit'); assert.equal(sug.rates.length, 3);
  assert.equal((await api.put('/catalog/' + id, { rates: [{ label: 'A', currency: 'USD', unit_price: 1 }, { label: 'a', currency: 'USD', unit_price: 2 }] })).status, 400, 'same name twice in one currency');
  assert.equal((await api.put('/catalog/' + id, { rates: [{ label: 'A', currency: 'XYZ', unit_price: 1 }] })).status, 400, 'unknown currency');
  assert.equal((await api.put('/catalog/' + id, { rates: [{ label: '', unit_price: 1 }] })).status, 400, 'a rate needs a name');
  assert.equal((await api.put('/catalog/' + id, { rates: [{ label: 'Any', currency: '', unit_price: 9900 }], show_rate: 0 })).status, 200);
  it = (await api.get('/catalog')).data.find(x => x.id === id); assert.deepEqual(it.rates, [{ label: 'Any', currency: '', unit_price: 9900 }]); assert.equal(it.show_rate, 0);
  await api.post('/catalog', { description: 'Site visit', unit_price: 16000 });       // the ★ on a line updates the standard price only
  it = (await api.get('/catalog')).data.find(x => x.id === id); assert.equal(it.unit_price, 16000); assert.equal(it.rates.length, 1);
});

test('you can edit your own profile; changing your sign-in email needs your password', async () => {
  const r = await api.put('/account/profile', { first_name: 'Jason', last_name: 'Turley', phone: '+1 310 555 0100', job_title: 'Consultant' });
  assert.equal(r.status, 200); assert.equal(r.data.name, 'Jason Turley');
  assert.equal((await api.get('/account')).data.job_title, 'Consultant');
  assert.equal((await api.put('/account/profile', { email: 'jason@example.com' })).status, 401, 'no password');
  assert.equal((await api.put('/account/profile', { email: 'jason@example.com', current: 'wrong' })).status, 401);
  assert.equal((await api.put('/account/profile', { first_name: '', last_name: '' })).status, 400, 'a name is required');
  assert.equal((await api.put('/account/profile', { email: 'jason@nowhere', current: 'correct-horse-battery' })).status, 400, 'checked like contact emails');
  assert.equal((await api.put('/account/profile', { phone: '(310) 555-0123' })).data.phone, '+1 310 555 0123', 'tidied like contact phone numbers');
  const old = (await api.get('/account')).data.email;
  const ok = await api.put('/account/profile', { email: 'jason@example.com', current: 'correct-horse-battery' });
  assert.equal(ok.status, 200); assert.equal(ok.data.email, 'jason@example.com');
  assert.equal((await api.put('/account/profile', { email: old, current: 'correct-horse-battery' })).status, 200);
});

test('the app page fingerprints its scripts and styles so phones pick up new releases', async () => {
  const r = await T.raw('GET', '/'); assert.equal(r.headers.get('cache-control'), 'no-cache');
  const html = await r.text(); assert.match(html, /src="\/app\.js\?v=[0-9a-f]{10}"/); assert.match(html, /href="\/style\.css\?v=[0-9a-f]{10}"/);
  assert.doesNotMatch(html, /src="\/[\w.-]+\.js"/, 'every script is fingerprinted');
  assert.equal((await T.raw('GET', '/style.css?v=abc')).headers.get('cache-control'), 'no-cache');
});

test('the owner can change their own password even when CRM_PASSWORD is set', async () => {
  assert.ok(process.env.CRM_PASSWORD);
  const r = await api.post('/password', { current: 'correct-horse-battery', next: 'a-brand-new-password' }); assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await api.post('/password', { current: 'a-brand-new-password', next: 'correct-horse-battery' })).status, 200);
});

test('client pages credit BoxToBox.tech, and the credit can be hidden', async () => {
  const id = await inv(A), token = (await api.get('/invoices/' + id)).data.token;
  const page = async () => (await T.raw('GET', '/pay/' + token)).text();
  assert.match(await page(), /Powered by <a href="https:\/\/boxtobox\.tech"/);
  await api.put('/settings', { powered_by: 0 }); assert.doesNotMatch(await page(), /Powered by/);
  await api.put('/settings', { powered_by: 1 }); assert.match(await page(), /BoxToBox\.tech/);
  assert.match(await (await T.raw('GET', '/')).text(), /BoxToBox\.tech/);
});
