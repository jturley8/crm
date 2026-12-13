const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, C, P, P2;
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login();
  C = (await api.post('/contacts', { name: 'Block Client', currency: 'USD', country: 'US' })).data.id;
  P = (await api.post('/projects', { contact_id: C, name: 'Support', rate: 10000 })).data.id;
  P2 = (await api.post('/projects', { contact_id: C, name: 'Other', rate: 10000 })).data.id;
});
after(() => T.close());
const log = (h, date = '2026-11-02', project_id = P) => api.post('/time_entries', { project_id, hours: h, date, description: 'Help' });
const unbilled = async pid => (await api.get('/projects')).data.find(p => p.id === pid).unbilled_hours;

test('buying a block makes a draft invoice and counts down logged time', async () => {
  await log(2, '2026-10-15');                          // before the block starts: stays billable
  const b = (await api.post('/hour-blocks', { contact_id: C, hours: 10, rate: 9000, start_date: '2026-11-01' })).data;
  assert.equal(b.hours, 10); assert.equal(b.used, 0); assert.ok(b.invoice_number);
  const inv = (await api.get('/invoices/' + b.invoice_id)).data; assert.equal(inv.status, 'draft'); assert.equal(inv.total, 90000);
  await log(3); await log(4, '2026-11-03', P2);
  let [blk] = (await api.get('/hour-blocks?contact_id=' + C)).data; assert.equal(blk.used, 7); assert.equal(blk.remaining, 3); assert.equal(blk.low, false);
  assert.equal(await unbilled(P), 2, 'only the October time is left to bill');
  await log(5, '2026-11-04');                          // 3 fit, 2 left over
  [blk] = (await api.get('/hour-blocks?contact_id=' + C)).data; assert.equal(blk.used, 10); assert.equal(blk.used_up, true); assert.equal(blk.low, true);
  assert.equal(await unbilled(P), 4, 'the 2 hours past the block are billable');
  assert.equal((await api.get('/hour-blocks?low=1')).data.length, 1);
  // a top-up picks up the leftover hours
  await api.post('/hour-blocks', { contact_id: C, hours: 5, rate: 9000, start_date: '2026-11-01' });
  assert.equal(await unbilled(P), 2);
});

test('editing covered time re-applies it; voiding the block invoice releases it', async () => {
  const c2 = (await api.post('/contacts', { name: 'Edit Client' })).data.id, p = (await api.post('/projects', { contact_id: c2, name: 'Work', rate: 5000 })).data.id;
  const b = (await api.post('/hour-blocks', { contact_id: c2, project_id: p, hours: 4 })).data;
  const tid = (await api.post('/time_entries', { project_id: p, hours: 3 })).data.id;
  assert.equal((await api.put('/time_entries/' + tid, { hours: 6 })).status, 200, 'covered time can still be edited');
  let [blk] = (await api.get('/hour-blocks?contact_id=' + c2)).data; assert.equal(blk.used, 4); assert.equal(await unbilled(p), 2);
  await api.post(`/invoices/${b.invoice_id}/status`, { status: 'sent' });
  assert.equal((await api.del('/hour-blocks/' + b.id)).status, 400, 'a sent block invoice has to be voided');
  await api.post(`/invoices/${b.invoice_id}/status`, { status: 'void' });
  [blk] = (await api.get('/hour-blocks?contact_id=' + c2)).data; assert.equal(blk.status, 'void'); assert.equal(blk.used, 0);
  assert.equal(await unbilled(p), 6, 'all the time is billable again');
  assert.equal((await api.post('/hour-blocks', { contact_id: c2, hours: 0 })).status, 400);
  const fx = (await api.post('/projects', { contact_id: c2, name: 'Fixed', billing: 'fixed', fixed_fee: 1000 })).data.id;
  assert.equal((await api.post('/hour-blocks', { contact_id: c2, project_id: fx, hours: 3 })).status, 400);
});
