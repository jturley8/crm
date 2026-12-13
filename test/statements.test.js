const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, app, db, C, I1, I2, I3;
before(async () => {
  T = await boot(); api = T.api; await T.login(); app = require('../server.js'); db = require('../db').db;
  C = (await api.post('/contacts', { name: 'Sam Statement', company: 'Statement Co', email: 'sam@statement.test', currency: 'USD', country: 'US' })).data.id;
  const inv = (d, amt) => api.post('/invoices', { contact_id: C, issue_date: d, due_date: d, status: 'sent', items: [{ description: 'Work', qty: 1, unit_price: amt }] }).then(r => r.data.id);
  I1 = await inv('2026-10-20', 50000);                     // before the period: brought forward
  I2 = await inv('2026-11-03', 30000); I3 = await inv('2026-11-17', 20000);
  await api.post('/invoices', { contact_id: C, issue_date: '2026-11-10', items: [{ description: 'Draft', qty: 1, unit_price: 99900 }] });   // drafts never count
  await api.post(`/invoices/${I1}/payments`, { amount: 50000, date: '2026-11-05', method: 'bank' });
  await api.post(`/invoices/${I2}/payments`, { amount: 10000, date: '2026-11-20', method: 'card' });
  await api.post(`/invoices/${I2}/credit-notes`, { items: [{ description: 'Goodwill', qty: 1, unit_price: 5000 }], date: '2026-11-21' });
  await api.post(`/invoices/${I3}/payments`, { amount: 20000, date: '2026-12-02' });   // after the period
});
after(() => T.close());

test('a period statement: brought forward, running balance, carried forward', async () => {
  const s = (await api.get(`/contacts/${C}/statement?from=2026-11-01&to=2026-11-30`)).data;
  assert.equal(s.sections.length, 1);
  const x = s.sections[0];
  assert.equal(x.opening, 50000); assert.equal(x.lines, 5); assert.equal(x.invoiced, 50000); assert.equal(x.received, 65000);
  assert.equal(x.closing, 50000 + 30000 + 20000 - 50000 - 10000 - 5000);
  assert.match(s.subject, /Statement for/); assert.equal(s.email, 'sam@statement.test');
  const pdf = await T.raw('GET', `/api/contacts/${C}/statement.pdf?from=2026-11-01&to=2026-11-30`);
  assert.equal(pdf.status, 200); assert.match(pdf.headers.get('content-disposition'), /statement-Statement-Co-2026-11-01-to-2026-11-30\.pdf/);
  assert.equal((await T.raw('GET', `/api/contacts/${C}/statement.pdf`)).status, 200, 'today\'s open-items statement still works');
  assert.equal((await api.get(`/contacts/${C}/statement?from=2026-12-01&to=2026-11-01`)).status, 400);
});

test('emailing it, and the monthly send on the 1st', async () => {
  const n = T.smtp.messages.length, period = { from: '2026-11-01', to: '2026-11-30' };
  assert.equal((await api.post(`/contacts/${C}/statement/email`, { period, to: 'not an email' })).status, 400);
  assert.equal((await api.post(`/contacts/${C}/statement/email`, { period, to: 'sam@statement.test', subject: 'Your November statement', body: 'Attached.' })).status, 200);
  assert.equal(T.smtp.messages.length, n + 1); assert.match(T.smtp.messages[n].raw, /Your November statement/); assert.match(T.smtp.messages[n].raw, /application\/pdf/);
  // monthly: on for this client only
  assert.equal((await api.put(`/contacts/${C}/statement`, { monthly: true, to: 'ap@statement.test' })).status, 200);
  const quiet = (await api.post('/contacts', { name: 'Quiet', email: 'q@q.test' })).data.id;
  await api.put(`/contacts/${quiet}/statement`, { monthly: true });                  // nothing to say: no email
  const m = T.smtp.messages.length;
  await app.runMonthlyStatements(true);
  const mine = T.smtp.messages.slice(m);
  assert.equal(mine.length, 1); assert.match(mine[0].raw, /ap@statement\.test/);
  assert.equal(await app.runMonthlyStatements(true), 0, 'once a month');
  assert.equal(db.prepare('SELECT statement_sent FROM contacts WHERE id=?').get(quiet).statement_sent.length, 7, 'quiet clients are marked done too');
  const s = (await api.get(`/contacts/${C}/statement`)).data; assert.equal(s.monthly, true); assert.equal(s.email, 'ap@statement.test');
});
