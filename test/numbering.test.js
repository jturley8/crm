const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, C, CO;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); C = (await api.post('/contacts', { name: 'Num Client', country: 'US' })).data.id; CO = (await api.get('/companies')).data[0]; });
after(() => T.close());
const inv = b => api.post('/invoices', { contact_id: C, items: [{ description: 'Work', qty: 1, unit_price: 1000 }], ...b });
const quote = b => api.post('/quotes', { contact_id: C, items: [{ description: 'Work', qty: 1, unit_price: 1000 }], ...b });

test('numbers are padded to the company\'s number of digits (6 by default)', async () => {
  assert.equal(CO.number_digits, 6);
  await api.put('/companies/' + CO.id, { next_invoice_number: 1042, next_quote_number: 77 });
  const a = (await api.get('/invoices/' + (await inv()).data.id)).data; assert.equal(a.number, CO.invoice_prefix + '001042');
  const q = (await api.get('/quotes/' + (await quote()).data.id)).data; assert.equal(q.number, (CO.quote_prefix || 'Q-') + '000077');
  await api.put('/companies/' + CO.id, { number_digits: 0 });
  assert.equal((await api.get('/invoices/' + (await inv()).data.id)).data.number, CO.invoice_prefix + '1043', '0 = no padding');
  await api.put('/companies/' + CO.id, { number_digits: 8 });
  assert.equal((await api.get('/invoices/' + (await inv()).data.id)).data.number, CO.invoice_prefix + '00001044');
  assert.equal((await api.put('/companies/' + CO.id, { number_digits: 20 })).status, 400);
  await api.put('/companies/' + CO.id, { number_digits: 6 });
});

test('your own number on a new invoice; duplicates refused; the counter is not used up', async () => {
  const before = (await api.get('/companies')).data[0].next_invoice_number;
  const r = await inv({ number: 'FM-2019-0007' }); assert.equal(r.status, 200);
  assert.equal((await api.get('/invoices/' + r.data.id)).data.number, 'FM-2019-0007');
  assert.equal((await api.get('/companies')).data[0].next_invoice_number, before, 'counter untouched');
  const dup = await inv({ number: 'FM-2019-0007' }); assert.equal(dup.status, 400); assert.match(dup.data.error, /already used/);
  const qd = await quote({ number: 'QX-1' }); assert.equal(qd.status, 200); assert.equal((await quote({ number: 'QX-1' })).status, 400);
});

test('the number can be changed on a draft, with history; not once sent', async () => {
  const id = (await inv()).data.id, old = (await api.get('/invoices/' + id)).data.number;
  assert.equal((await api.put('/invoices/' + id, { number: 'CUSTOM-1' })).status, 200);
  const d = (await api.get('/invoices/' + id)).data; assert.equal(d.number, 'CUSTOM-1');
  assert.ok((d.events || []).some(e => e.type === 'number_changed' && e.detail === `${old} → CUSTOM-1`), JSON.stringify(d.events));
  assert.equal((await api.put('/invoices/' + id, { number: '  ' })).status, 400, 'a number is required');
  const other = (await inv()).data.id; assert.equal((await api.put('/invoices/' + other, { number: 'CUSTOM-1' })).status, 400, 'no duplicates');
  await api.post(`/invoices/${id}/status`, { status: 'sent' });
  assert.equal((await api.get('/invoices/' + id)).data.status, 'sent');
  const r = await api.put('/invoices/' + id, { number: 'CUSTOM-2' }); assert.equal(r.status, 400); assert.match(r.data.error, /draft/);
  assert.equal((await api.put('/invoices/' + id, { number: 'CUSTOM-1', notes: 'still editable' })).status, 200, 'sending the same number back is fine');
  const qid = (await quote()).data.id; assert.equal((await api.put('/quotes/' + qid, { number: 'Q-CUSTOM' })).status, 200);
  await api.post(`/quotes/${qid}/status`, { status: 'sent' }); assert.equal((await api.put('/quotes/' + qid, { number: 'Q-OTHER' })).status, 400);
});

test('a new company starts its invoices, quotes and credit notes at 1, even where the database was made with 1001', async () => {
  const id = (await api.post('/companies', { name: 'Starts At One' })).data.id, co = (await api.get('/companies')).data.find(c => c.id === id);
  assert.deepEqual([co.next_invoice_number, co.next_quote_number, co.next_credit_number], [1, 1, 1]);
  const own = (await api.post('/companies', { name: 'Carries On', next_invoice_number: 512 })).data.id; assert.equal((await api.get('/companies')).data.find(c => c.id === own).next_invoice_number, 512, 'a chosen number is kept');
});
