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
