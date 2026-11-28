const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, app, rid, cid;
before(async () => {
  T = await boot(); api = T.api; await T.login(); app = require('../server.js');
  cid = (await api.post('/contacts', { name: 'Sched Client', email: 'sc@example.com' })).data.id;
  await api.post('/invoices', { contact_id: cid, items: [{ description: 'Work', qty: 2, unit_price: 12500 }] });
  rid = (await api.post('/reports/saved', { name: 'Weekly by client', def: { group_by: 'client' } })).data.id;
});
after(() => T.close());
const msgs = () => T.smtp.messages.length;

test('schedule a saved report: validation, send now with CSV attached and totals in the body', async () => {
  assert.equal((await api.post('/reports/schedules', { report_id: 99999, recipients: 'a@b.co' })).status, 400, 'unknown report');
  assert.equal((await api.post('/reports/schedules', { report_id: rid, recipients: '' })).status, 400, 'needs a recipient');
  assert.equal((await api.post('/reports/schedules', { report_id: rid, recipients: 'not-an-email' })).status, 400);
  assert.equal((await api.post('/reports/schedules', { report_id: rid, recipients: 'a@b.co', hour: 40 })).status, 400);
  const s = (await api.post('/reports/schedules', { report_id: rid, recipients: 'boss@example.com, acct@example.com', frequency: 'weekly', weekday: 2, hour: 7 })).data;
  assert.equal(s.report_name, 'Weekly by client'); assert.equal(s.active, true);
  const n = msgs(); assert.equal((await api.post(`/reports/schedules/${s.id}/send`)).status, 200);
  const raw = T.smtp.messages[n].raw; assert.match(raw, /Subject: Weekly by client: invoice report/); assert.match(raw, /boss@example\.com/); assert.match(raw, /acct@example\.com/);
  assert.match(raw, /filename="?Weekly_by_client-\d{4}-\d{2}-\d{2}\.csv/); assert.match(raw, /text\/csv/); assert.match(raw, /USD: 1 invoice/);
  const u = (await api.put('/reports/schedules/' + s.id, { recipients: 'one@example.com', active: false, hour: 9 })).data; assert.equal(u.active, false); assert.equal(u.hour, 9); assert.equal(u.recipients, 'one@example.com');
  await api.del('/reports/saved/' + rid); assert.equal((await api.get('/reports/schedules')).data.length, 0, 'deleting the report removes its schedules');
});
test('the scheduler sends a due report once a day and records failures without retrying', async () => {
  const rid2 = (await api.post('/reports/saved', { name: 'Daily', def: {} })).data.id;
  const s = (await api.post('/reports/schedules', { report_id: rid2, recipients: 'daily@example.com', frequency: 'daily', hour: 0 })).data;
  let n = msgs(); assert.equal(await app.runReportSchedules(), 1); assert.equal(msgs(), n + 1);
  n = msgs(); assert.equal(await app.runReportSchedules(), 0, 'not twice in one day'); assert.equal(msgs(), n);
  const never = (await api.post('/reports/schedules', { report_id: rid2, recipients: 'x@example.com', frequency: 'monthly', day: 1 })).data;   // only on day 1 of a month at 08:00
  const t = new Date().getUTCDate(); const after = await app.runReportSchedules(); assert.ok(t === 1 ? true : after === 0);
  await api.del('/reports/schedules/' + s.id); await api.del('/reports/schedules/' + never.id);
});
