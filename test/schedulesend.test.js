const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, app, db, cid;
let base;   // the CRM's own today (business time zone), not UTC: they differ in the evening
const day = n => { const t = new Date(base + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
before(async () => {
  T = await boot(); api = T.api; await T.login(); app = require('../server.js'); db = require('../db').db;
  base = (await api.get('/project-tasks/due')).data.today;
  cid = (await api.post('/contacts', { name: 'Later Client', email: 'later@example.com' })).data.id;
});
after(() => T.close());
const draft = async () => (await api.post('/invoices', { contact_id: cid, items: [{ description: 'Work', qty: 1, unit_price: 50000 }] })).data.id;

test('a draft can be scheduled, checked, and cancelled', async () => {
  const id = await draft();
  const mail = { to: 'later@example.com', subject: 'Your invoice', body: 'Hi, here it is.' };
  assert.equal((await api.post(`/invoices/${id}/schedule`, { ...mail, date: day(0) })).status, 400, 'not today or earlier');
  assert.equal((await api.post(`/invoices/${id}/schedule`, { ...mail, date: day(400) })).status, 400, 'within a year');
  assert.equal((await api.post(`/invoices/${id}/schedule`, { ...mail, to: 'nope', date: day(3) })).status, 400);
  assert.equal((await api.post(`/invoices/${id}/schedule`, { ...mail, date: day(3) })).status, 200);
  let inv = (await api.get('/invoices/' + id)).data; assert.equal(inv.send_on, day(3)); assert.equal(inv.status, 'draft');
  assert.ok(inv.events.some(e => e.type === 'scheduled'));
  assert.equal(await app.runScheduledSends(true), 0, 'not due yet');
  await api.del(`/invoices/${id}/schedule`); assert.equal((await api.get('/invoices/' + id)).data.send_on, '');
  await api.post(`/invoices/${id}/schedule`, { ...mail, date: day(3) }); await api.post(`/invoices/${id}/status`, { status: 'sent' });
  assert.equal((await api.get('/invoices/' + id)).data.send_on, '', 'sending it by hand cancels the schedule');
  assert.equal((await api.post(`/invoices/${id}/schedule`, { ...mail, date: day(3) })).status, 400, 'only drafts');
});

test('when due it is emailed as composed, dated that day with the same terms, and marked sent', async () => {
  const id = await draft();
  await api.post(`/invoices/${id}/schedule`, { to: 'later@example.com', subject: 'Scheduled one', body: 'Hello from the future', date: day(2) });
  db.prepare('UPDATE invoices SET send_on=?, issue_date=?, due_date=? WHERE id=?').run(day(-1), day(-5), day(25), id);   // as if two days have passed
  const n = T.smtp.messages.length;
  assert.equal(await app.runScheduledSends(true), 1);
  assert.equal(T.smtp.messages.length, n + 1); assert.match(T.smtp.messages[n].raw, /Subject: Scheduled one/); assert.match(T.smtp.messages[n].raw, /Hello from the future/);
  const inv = (await api.get('/invoices/' + id)).data;
  assert.equal(inv.status, 'sent'); assert.equal(inv.send_on, ''); assert.ok(inv.issue_date >= day(-1), 'dated the day it went out');
  assert.equal((Date.parse(inv.due_date) - Date.parse(inv.issue_date)) / 864e5, 30, 'same payment terms');
  assert.ok(inv.events.some(e => e.type === 'auto_sent'));
  assert.equal(await app.runScheduledSends(true), 0, 'only once');
});
