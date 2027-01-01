const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, A, B, F, pa1, pa2, pb, pf;
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login();
  A = (await api.post('/contacts', { name: 'Alice', company: 'Acme', currency: 'USD', country: 'US' })).data.id;
  B = (await api.post('/contacts', { name: 'Bob', company: 'Bolt', currency: 'GBP', country: 'GB' })).data.id;
  F = (await api.post('/contacts', { name: 'Fay', company: 'Fixed Co', currency: 'USD', country: 'US' })).data.id;
  pa1 = (await api.post('/projects', { contact_id: A, name: 'Site' })).data.id;
  pa2 = (await api.post('/projects', { contact_id: A, name: 'Support' })).data.id;
  pb = (await api.post('/projects', { contact_id: B, name: 'Audit' })).data.id;
  pf = (await api.post('/projects', { contact_id: F, name: 'Fixed', billing: 'fixed', fixed_fee: 100000 })).data.id;
  const t = (project_id, date, hours, rate) => api.post('/time_entries', { project_id, date, hours, rate, description: 'Work' });
  await t(pa1, '2026-11-03', 2, 10000); await t(pa2, '2026-11-20', 1.5, 8000); await t(pa1, '2026-12-02', 4, 10000);
  await t(pb, '2026-11-10', 3, 9000); await t(pf, '2026-11-11', 5, 10000);
  await api.post('/expenses', { contact_id: A, billable: true, date: '2026-11-15', vendor: 'Parking', amount: 2500, currency: 'USD' });
  await api.post('/expenses', { contact_id: A, billable: true, date: '2026-11-16', vendor: 'Hotel', amount: 9000, currency: 'EUR' });   // other currency: left out
});
after(() => T.close());

test('month-end lists each client\'s unbilled time and expenses up to the date', async () => {
  const r = (await api.get('/billing/month-end?through=2026-11-30')).data;
  assert.equal(r.through, '2026-11-30');
  const names = r.clients.map(c => c.company); assert.deepEqual(names, ['Acme', 'Bolt'], 'fixed-fee client left out');
  const a = r.clients[0];
  assert.equal(a.hours, 3.5); assert.equal(a.time_total, 32000); assert.equal(a.expense_total, 2500); assert.equal(a.total, 34500);
  assert.equal(a.entries, 2, 'December time not included'); assert.equal(a.projects.length, 2);
  assert.equal((await api.get('/billing/month-end?through=nope')).status, 400);
});

test('creating drafts bills the time and expenses once, one invoice per client', async () => {
  assert.equal((await api.post('/billing/month-end', { through: '2026-11-30', contact_ids: [] })).status, 400);
  const out = (await api.post('/billing/month-end', { through: '2026-11-30', contact_ids: [A, B] })).data;
  assert.equal(out.ids.length, 2);
  const ia = (await api.get('/invoices/' + out.ids[0])).data, ib = (await api.get('/invoices/' + out.ids[1])).data;
  assert.equal(ia.status, 'draft'); assert.equal(ia.contact_id, A); assert.equal(ia.project_id, null, 'two projects: no single project');
  assert.equal(ia.items.length, 3); assert.equal(ia.subtotal, 34500);
  assert.ok(ia.items.some(i => /^Site/.test(i.description) && i.line_date === '2026-11-03'), 'project named when several');
  assert.equal(ib.project_id, pb); assert.equal(ib.currency, 'GBP'); assert.equal(ib.subtotal, 27000);
  const left = (await api.get('/billing/month-end?through=2026-11-30')).data.clients;
  assert.deepEqual(left, [], 'nothing left to bill');
  assert.equal((await api.post('/billing/month-end', { through: '2026-11-30', contact_ids: [A] })).status, 400);
  const dec = (await api.get('/billing/month-end?through=2026-12-31')).data.clients;
  assert.equal(dec.length, 1); assert.equal(dec[0].hours, 4);
  // voiding releases the time again
  await api.post(`/invoices/${out.ids[1]}/status`, { status: 'void' });
  assert.ok((await api.get('/billing/month-end?through=2026-11-30')).data.clients.some(c => c.contact_id === B));
});
