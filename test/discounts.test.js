const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
const { docTotals, lineNet } = require('../db');
let T, api, C;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); C = (await api.post('/contacts', { name: 'Disc Client', country: 'GB', currency: 'GBP' })).data.id; });
after(() => T.close());
const lines = [
  { description: 'Design', qty: 10, unit_price: 10000, disc_pct: 10 },       // 1000.00 − 10% = 900.00
  { description: 'Hosting', qty: 1, unit_price: 5000, disc_amt: 1000 },      // 50.00 − 10.00 = 40.00
  { description: 'Postage', qty: 1, unit_price: 2000, notax: true },         // 20.00, not taxed
];

test('line and document maths', () => {
  assert.equal(lineNet(2, 1000, 25, 0), 1500); assert.equal(lineNet(1, 1000, 0, 300), 700);
  assert.equal(lineNet(1, 1000, 0, 5000), 0, 'never below zero'); assert.equal(lineNet(1, -1000, 50, 0), -1000, 'credit lines are not discounted');
  const t = docTotals({ subtotal: 96000, taxable: 94000, discount_pct: 5, tax_rate: 20 });
  assert.deepEqual(t, { subtotal: 96000, discount: 4800, net: 91200, taxed: 89300, tax: 17860, total: 109060 });
  assert.equal(docTotals({ subtotal: 1000, discount_amt: 5000 }).discount, 1000, 'discount capped at the subtotal');
});

test('an invoice with line discounts, an untaxed line and a whole-invoice discount', async () => {
  const id = (await api.post('/invoices', { contact_id: C, tax_rate: 20, tax_label: 'VAT', discount_pct: 5, items: lines })).data.id;
  const inv = (await api.get('/invoices/' + id)).data;
  assert.equal(inv.subtotal, 96000); assert.equal(inv.discount, 4800); assert.equal(inv.tax, 17860); assert.equal(inv.total, 109060); assert.equal(inv.balance, 109060);
  assert.equal(inv.items[0].disc_pct, 10); assert.equal(inv.items[1].disc_amt, 1000); assert.equal(inv.items[2].notax, 1);
  // a fixed discount instead; editing keeps the line options
  await api.put('/invoices/' + id, { discount_pct: 0, discount_amt: 6000 });
  const e = (await api.get('/invoices/' + id)).data; assert.equal(e.discount, 6000); assert.equal(e.total, 96000 - 6000 + Math.round((94000 - Math.round(94000 * 6000 / 96000)) * 0.2));
  assert.equal((await api.post('/invoices', { contact_id: C, items: [{ description: 'x', qty: 1, unit_price: 100, disc_pct: 150 }] })).status, 400, 'percent over 100 refused');
  // the client page and PDF show the discount
  const page = await (await T.raw('GET', '/pay/' + e.token)).text(); assert.match(page, /Discount 10%/); assert.match(page, /No VAT/); assert.match(page, />Discount</);
  assert.equal((await T.raw('GET', `/api/invoices/${id}/pdf`)).status, 200);
  // duplicate keeps it all
  const d = (await api.get('/invoices/' + (await api.post(`/invoices/${id}/duplicate`)).data.id)).data; assert.equal(d.total, e.total);
  // crediting the whole invoice comes to its total
  await api.post(`/invoices/${id}/status`, { status: 'sent' });
  const cn = await api.post(`/invoices/${id}/credit-notes`, { items: [{ description: 'All', qty: 1, unit_price: 88125 }, { description: 'Postage', qty: 1, unit_price: 1875, notax: true }] });
  assert.equal(cn.status, 200, JSON.stringify(cn.data));
  assert.equal((await api.get('/invoices/' + id)).data.balance, 0);
});

test('quotes carry discounts and untaxed lines into the invoice and its payment plan', async () => {
  const qid = (await api.post('/quotes', { contact_id: C, tax_rate: 20, tax_label: 'VAT', discount_pct: 5, items: lines })).data.id;
  const q = (await api.get('/quotes/' + qid)).data; assert.equal(q.total, 109060);
  const one = (await api.post(`/quotes/${qid}/convert`, {})).data;
  assert.equal((await api.get('/invoices/' + one.id)).data.total, 109060);
  const q2 = (await api.post('/quotes', { contact_id: C, tax_rate: 20, tax_label: 'VAT', discount_pct: 5, items: lines })).data.id;
  const plan = (await api.post(`/quotes/${q2}/convert`, { plan: { type: 'deposit', pct: 50, balance_days: 30 } })).data;
  const parts = await Promise.all(plan.ids.map(async i => (await api.get('/invoices/' + i)).data));
  assert.equal(parts.reduce((n, p) => n + p.subtotal, 0), 91200, 'the parts add up to the discounted amount');
  assert.ok(Math.abs(parts.reduce((n, p) => n + p.tax, 0) - 17860) <= 1, 'and the tax to the quote\'s tax');
});

test('live preview draws the invoice as it stands in the editor, without saving', async () => {
  const id = (await api.post('/invoices', { contact_id: C, items: [{ description: 'Saved line', qty: 1, unit_price: 1000 }] })).data.id;
  const J = b => [JSON.stringify(b), { 'content-type': 'application/json' }];
  const r = await T.raw('POST', '/api/invoices/preview.pdf', ...J({ id, tax_rate: 20, discount_pct: 10, items: [{ description: 'Unsaved line', qty: 2, unit_price: 5000 }] }));
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /pdf/);
  assert.equal((await api.get('/invoices/' + id)).data.items[0].description, 'Saved line', 'nothing saved');
  assert.equal((await T.raw('POST', '/api/invoices/preview.pdf', ...J({ contact_id: C, items: [] }))).status, 200, 'a new invoice can be previewed too');
  assert.equal((await T.raw('POST', '/api/invoices/preview.pdf', ...J({ items: [] }))).status, 400);
});
