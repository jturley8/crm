const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api;
before(async () => { T = await boot(); api = T.api; await T.login(); });
after(() => T.close());

test('adding someone who is already here is spotted by email, phone or name', async () => {
  const a = (await api.post('/contacts', { name: 'Dana Fox', company: 'Fox Ltd', email: 'Dana@Fox.test', phone: '+1 310 555 0142' })).data.id;
  const q = async qs => (await api.get('/contacts/similar?' + new URLSearchParams(qs))).data;
  assert.deepEqual((await q({ email: ' dana@fox.test' })).map(x => [x.id, x.why]), [[a, ['same email']]]);
  assert.deepEqual((await q({ phone: '(310) 555-0142' })).map(x => x.id), [a]);
  assert.deepEqual((await q({ name: 'dana  fox', company: 'Fox Ltd' })).map(x => x.id), [a]);
  assert.deepEqual(await q({ name: 'Dana Fox', company: 'Other Co' }), [], 'same name at a different company is a different person');
  assert.deepEqual(await q({ name: 'Someone Else', email: 'x@y.test' }), []);
});

test('archive hides nothing on the server and keeps history; the summary adds up', async () => {
  const c = (await api.post('/contacts', { name: 'Old Client', email: 'old@c.test', currency: 'USD' })).data.id;
  const i1 = (await api.post('/invoices', { contact_id: c, status: 'sent', issue_date: '2026-01-01', due_date: '2026-01-31', items: [{ description: 'A', qty: 1, unit_price: 10000 }] })).data.id;
  await api.post('/invoices', { contact_id: c, status: 'sent', issue_date: '2026-02-01', due_date: '2026-02-10', items: [{ description: 'B', qty: 1, unit_price: 5000 }] });
  await api.post('/payments/receive', { contact_id: c, amount: 10000, date: '2026-01-21', allocations: [{ invoice_id: i1, amount: 10000 }] });
  await api.post('/activities', { contact_id: c, type: 'call', text: 'Catch up', date: '2026-03-01' });
  await api.post('/activities', { contact_id: c, type: 'note', text: 'Chase the February invoice\nsecond line', due_date: '2099-01-01' });
  let s = (await api.get('/contacts/' + c)).data.summary;
  assert.deepEqual(s.money, [{ currency: 'USD', billed: 15000, received: 10000, outstanding: 5000, overdue: 5000, written_off: 0 }]);
  assert.equal(s.avg_days_to_pay, 20); assert.equal(s.paid_invoices, 1);
  assert.equal(s.next_follow_up.text, 'Chase the February invoice');
  assert.equal((await api.put('/contacts/' + c, { archived: 1 })).status, 200);
  const all = (await api.get('/contacts')).data; assert.equal(all.find(x => x.id === c).archived, 1, 'still listed with the flag, so old invoices can show the client');
  assert.equal((await api.get('/contacts/' + c)).data.invoices.length, 2);
});

test('a person whose saved data predates today\'s rules can still be edited', async () => {
  const id = (await api.post('/contacts', { name: 'Legacy Person', email: 'legacy@x.test' })).data.id;
  require('../db.js').db.prepare("UPDATE contacts SET status='Customer', notes=? WHERE id=?").run('n'.repeat(15000), id);   // as an older import could have left it
  const c = (await api.get('/contacts/' + id)).data;
  const r = await api.put('/contacts/' + id, { ...c, first_name: 'Renamed', last_name: 'Person' });   // the form sends everything back, old values included
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const after = (await api.get('/contacts/' + id)).data;
  assert.equal(after.name, 'Renamed Person'); assert.equal(after.status, 'Customer'); assert.equal(after.notes.length, 15000);
  assert.equal((await api.put('/contacts/' + id, { status: 'Nonsense' })).status, 400, 'a new value still has to be valid');
  assert.match((await api.del('/contacts/' + id)).data.error || 'deleted', /deleted|Archive/);
});
