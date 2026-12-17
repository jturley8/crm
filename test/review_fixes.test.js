// Fixes from a review: dashboard and sidebar agree on what's due; each company numbers invoices and quotes with its own prefix.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, C, TODAY;
const shift = n => { const d = new Date(TODAY + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysAgo = n => shift(-n), inDays = n => shift(n);   // relative to the server's own today (the business time zone)
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); C = (await api.post('/contacts', { name: 'Fay Follow', email: 'fay@f.test' })).data.id; TODAY = (await api.get('/tasks')).data.today; });
after(() => T.close());

test('the dashboard counts the follow-ups the sidebar badge counts: due today or late', async () => {
  for (const [text, due] of [['late', daysAgo(3)], ['today', daysAgo(0)], ['in two days', inDays(2)], ['in five days', inDays(5)], ['next month', inDays(30)]]) await api.post('/activities', { contact_id: C, type: 'task', text, due_date: due });
  for (let i = 0; i < 9; i++) await api.post('/activities', { contact_id: C, type: 'task', text: 'old ' + i, due_date: daysAgo(10 + i) });   // more than the panel shows
  const d = (await api.get('/dashboard')).data, b = (await api.get('/nav/badges')).data;
  assert.equal(d.followups_due, 11, 'late and today, not later this week, and not capped at the panel length');
  assert.equal(b.tasks, d.followups_due + d.project_tasks_due);
  assert.equal(d.tasks.length, 8, 'the panel still lists the next seven days');
});

test('a new company gets its own prefixes; an existing one can\'t take another\'s', async () => {
  const one = (await api.get('/companies')).data[0];
  assert.equal(one.invoice_prefix, 'INV-'); assert.deepEqual(one.prefix_clash, []);
  const r = (await api.post('/companies', { name: 'Box To Box', invoice_prefix: 'INV-' })).data;
  assert.deepEqual(r.prefixes_changed.map(x => [x.kind, x.was, x.now]), [['invoice', 'INV-', 'BTB-'], ['quote', 'Q-', 'QBTB-']]);
  const two = (await api.get('/companies')).data.find(c => c.id === r.id);
  assert.equal(two.invoice_prefix, 'BTB-'); assert.equal(two.quote_prefix, 'QBTB-');
  const no = await api.put('/companies/' + r.id, { invoice_prefix: 'inv-' });
  assert.equal(no.status, 400); assert.match(no.data.error, /already numbers its invoices with inv-\. Try BTB-/);
  assert.equal((await api.put('/companies/' + r.id, { invoice_prefix: 'BX-' })).status, 200);
  T.co2 = r.id;
});

test('an old shared prefix is flagged, not renumbered, and numbers never repeat across companies', async () => {
  const co1 = (await api.get('/companies')).data[0].id;
  const i1 = (await api.post('/invoices', { contact_id: C, company_id: co1, status: 'sent', items: [{ description: 'A', qty: 1, unit_price: 100 }] })).data.id;
  const n1 = (await api.get('/invoices/' + i1)).data.number;
  // a company set up before this check, sharing INV- (as an older install could have)
  const D = new (require('better-sqlite3'))(require('node:path').join(T.dir, require('node:fs').readdirSync(T.dir).find(n => /\.(db|sqlite)$/.test(n))));
  D.prepare("UPDATE companies SET invoice_prefix='INV-', next_invoice_number=(SELECT next_invoice_number FROM companies WHERE id=?) - 1 WHERE id=?").run(co1, T.co2); D.close();
  const two = (await api.get('/companies')).data.find(c => c.id === T.co2);
  assert.deepEqual(two.prefix_clash.map(x => [x.kind, x.prefix, x.suggest]), [['invoice', 'INV-', 'BTB-']]);
  assert.equal((await api.put('/companies/' + T.co2, { name: 'Box To Box', invoice_prefix: 'INV-' })).status, 200, 'saving other settings with the old prefix still works');
  const i2 = (await api.post('/invoices', { contact_id: C, company_id: T.co2, status: 'draft', items: [{ description: 'B', qty: 1, unit_price: 100 }] })).data.id;
  const n2 = (await api.get('/invoices/' + i2)).data.number;
  assert.notEqual(n2, n1, 'the next number skips one the other company used');
  const dup = await api.post('/invoices', { contact_id: C, company_id: T.co2, number: n1, items: [{ description: 'C', qty: 1, unit_price: 100 }] });
  assert.equal(dup.status, 400); assert.match(dup.data.error, /already an invoice number at/);
  assert.equal((await api.put('/invoices/' + i2, { number: n1.toLowerCase() })).status, 400, 'typed by hand on a draft too');
  assert.equal((await api.get('/invoices/' + i1)).data.number, n1, 'sent invoices keep their numbers');
});
